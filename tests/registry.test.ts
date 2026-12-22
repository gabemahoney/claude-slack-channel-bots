import { refusePersona, supportedPersonaFor, refusedPersona, makePersona, makeMultiPersonaConfig, makeStandInPersonaConfig, writeConfigFile, type PersonaSpec } from './test-helpers/persona-config.ts'
import { _assignFixture, fixtureThreadHybridSince, makeSharedAuthority } from './test-helpers/shared-channels.ts'
import { createChannelDeliveryStore } from '../src/channel-delivery.ts'
import { longLivedWebClientOptions } from '../src/persona-slack-clients.ts'
import { durableWriteFileSync, DurableWriteUnsyncedError } from '../src/atomic-write.ts'
import { CHANNEL_TARGET_STATE_UNRESOLVED, closePendingSession, decideSessionAdmission, dropPersonaSession, sessionHeldRefusalLine, sessionHeaderUnmatchedLine, type SessionAdmission, type SessionAdmissionIdentity, type SessionAdmissionOptions, registerSession, unregisterSession, unregisterByMcpSessionId, getSessionByPersona, registerMcpSessionId, resolveTransportForRequest, createPendingSession, getPendingSession, removePendingSession, getAllPendingSessions, createSessionServer, matchPersonaByRootsPath, checkPersonaTarget, FUNGIBLE_TARGET_REFUSAL, STRICT_TARGET_REFUSAL, THREAD_HYBRID_GLOSS, SET_CHANNEL_DELIVERY_DESCRIPTION, SET_CHANNEL_DELIVERY_DELIVERY_DESCRIPTION, isSlackHostedFileUrl, MCP_INSTRUCTIONS, MCP_INSTRUCTIONS_MAX_CHARS, SESSION_TOOL_DEFINITIONS, FETCH_MESSAGES_DESCRIPTION, FETCH_MESSAGES_CURSOR_DESCRIPTION, fetchMessagesCursorRefusal, SET_CHANNEL_DELIVERY_TOOL, slackRefusalToolErrorText, replyPartialFailureText, OWN_POST_UPLOAD_REFUSED, type PersonaTargetAction, type PersonaTargetCheck, _resetRegistry, type ReactClaimContext, type SessionEntry, type SessionToolDeps, completePendingSessionMapping, refusePendingSessionMapping } from '../src/registry.ts'
/**
 * registry.test.ts — Persona-keyed MCP session registry, not-up session
 * admission and drop, and persona-scoped Slack tools (
 * wiring instructions part).
 *
 * Tools are driven through the real MCP server (`createSessionServer`) with an
 * in-memory MCP client. Each persona has its own `makeStubSlack` client, so a
 * case can show which persona's client a call landed on. Every path is under
 * the test's own `mkdtempSync` directory; no token literal appears here.
 * The not-up block brings personas up through the real
 * bring-up controller on the real connection manager (stub Slack, fake clock)
 * and drives the real admission decision, up predicate and session drop.
 * Its held-directory block installs a real
 * old-life hold set in the session manager and gives the admission its
 * production held-directory query (`oldLifeHeldDirectory`): a session from a
 * held directory is refused as held, whichever persona names it, with one
 * line naming the directory and every held id, before any persona is
 * matched; a throwing query refuses as held.
 * The tool-list block also holds no tool definition
 * and not the instructions a session receives name `clear-latch`.
 * Per channel mode: the harness's
 * mode seam (`h.mode`, read by `h.modeDeps.getChannelMode` at each call) and
 * an open-mode persona (`applyOpenAlpha`) drive the posting scope per
 * mode, directly and through the MCP server, dry run included; the mode read
 * at each call; Slack's refusals as tool errors in open mode; the
 * strict channel-list scope bypassed in open mode, through the real loader
 * too; and one instructions text in both modes. `h.deps` binds no mode
 * reader, so every case that opens a session on it runs in strict mode.
 * The reply tool's ack removal uses the replying persona's Delivered Reaction
 * In Force (each case resets the module), never the server-wide value every
 * `getReplySettings` here returns beside the chunk settings.
 * The global `fetch` is stubbed for every test (it throws unless a test sets
 * `h.fetchHandler`), so no test reaches the network, and every tool result
 * and log line is leak-checked in `afterEach`.
 *
 * SPDX-License-Identifier: MIT
 */

import { expectNoMetadata } from './test-helpers/server-post.ts'
import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import {
  channelModeOf,
  DEFAULT_REPLY_CHUNK_LIMIT,
  DEFAULT_REPLY_CHUNK_MODE,
  loadPersonaConfig,
  MCP_SERVER_NAME,
  type ChannelEntry,
  type ChannelMode,
  type ConfiguredPersona,
  type Persona,
  type PersonaReaction,
  type ReplySettings,
} from '../src/config.ts'
import { _resetReactionsInForce, reactionsInForceOf, recordReactionsInForce } from '../src/persona-reactions.ts'
import { assertSendable } from '../src/lib.ts'
import { PERSONA_KEY_MAX_LENGTH, personaInstanceId, renderPersonaRef } from '../src/persona-identity.ts'
import { describeThrownValue } from '../src/persona-connection-errors.ts'
import {
  createOldLifeHoldSet,
  OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1,
  OLD_LIFE_HOLD_END_READ_ENDED,
  type OldLifeHold,
  type OldLifeHoldSet,
} from '../src/retired-keys.ts'
import { _resetOldLifeHolds, oldLifeHeldDirectory, setOldLifeHolds } from '../src/session-manager.ts'
import {
  createNotUpSessionDropper,
  createPersonaBringUpController,
  describePersonaNotUp,
  type PersonaBringUpController,
} from '../src/persona-bringup-controller.ts'
import { checkPersonaConfigDir } from '../src/persona-bringup.ts'
import { createPersonaUpPredicate } from '../src/persona-start.ts'
import { REPLY_CHOICE_REFUSAL, REPLY_THREAD_REFUSAL, REPLY_CHANNEL_REFUSAL } from '../src/registry.ts'
import { trackAck, consumeAck, claimReactAnswer, _resetAckTracker, addDeliveryAck } from '../src/ack-tracker.ts'
import type { BotToolReactionInput, BotToolReactionIntakeResult } from '../src/persona-routing.ts'
import { buildReactionHandoffFailedLine, type ReactionHandoffFailureReason } from '../src/react-handoff.ts'
import { NAME_LOOKUP_TIMEOUT_MS } from '../src/tag-wrapper.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { makeReactHandoffFixture, drainReactHandoff, type ReactHandoffFixture } from './test-helpers/react-handoff.ts'
import { observeFileCompletions, withFileCompletions } from '../src/file-upload-observation.ts'
import { holdOwnPostReady, makeRecordingOwnPostObserver, makeOwnPostHarness, type OwnPostHarness } from './test-helpers/own-post.ts'
import type { DurableIoSettle } from './test-helpers/durable-io.ts'
import { threadFsControls, threadPath } from './test-helpers/thread-memory.ts'
import { watchWebClientAuth } from '../src/persona-web-api-watch.ts'
import { createOwnPostObserver, type OwnPostObserver } from '../src/own-post.ts'
import { metadataRetryDelay } from '../src/thread-memory.ts'
import { THREAD_MEMORY_LOOKUP_DEADLINE_MS } from '../src/delivery-constants.ts'
import {
  asWebClient,
  slackAbortError,
  makeDeferredWebApiCall,
  makeOwnFileShare,
  makePagedThread,
  makeStubSlack,
  slackFileId,
  slackPlatformError,
  openedDm,
  stubOpenedDmId,
  type SettledWebApiOutcome,
  type StubSlack,
  type StubSlackOptions,
  type StubSlackScript,
  type StubWebCall,
  type StubWebMethod,
  type PagedMessageSpec,
  type WebApiOutcome,
} from './test-helpers/slack-stub.ts'
import { makeConnectionHarness, type ConnectionHarness } from './test-helpers/persona-connection-harness.ts'
import {
  APP_TOKEN_PREFIX,
  BOT_TOKEN_PREFIX,
  LEAK_SENTINEL,
  REDACTED_SENTINEL_TAIL,
  assertNoLeak,
  fakeToken,
  sentinelInMessage,
  writeCredentialsFile,
  writtenFile,
} from './test-helpers/credentials.ts'
import { reloadTermsIn } from './test-helpers/reload-terms.ts'
import { clearLatchTermsIn } from './test-helpers/clear-latch-terms.ts'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * Minimal stub for WebStandardStreamableHTTPServerTransport. `closeCalls`
 * counts `close()`; `onClose` runs inside it, to observe the registry then.
 */
function makeTransport(sessionId?: string, onClose?: () => void): any {
  const transport = {
    sessionId,
    closeCalls: 0,
    handleRequest: () => {},
    close: async () => {
      transport.closeCalls++
      onClose?.()
    },
  }
  return transport
}

/** What an HTTP request carrying MCP session ID `id` is routed to. */
function routed(id: string) {
  return resolveTransportForRequest(new Request('http://localhost/mcp', { headers: { 'mcp-session-id': id } }))
}

/** Minimal stub for MCP Server. */
function makeServer(): any {
  return { connect: async () => {}, notification: () => {} }
}

/** A pending-session entry stub, as server.ts builds before roots are known. */
function makePendingStub(): SessionEntry {
  return { cwd: '', personaKey: '', transport: makeTransport(), server: makeServer(), connected: false, peerPort: 0 }
}

const A_ALL = 'C0ALPHA01'
const A_MENTIONS = 'C0ALPHA02'
const B_CHANNEL = 'C0BETA001'
const UNCONFIGURED = 'C0NOPE001'
const MSG_TS = '1700000000.000100'

type ToolName = 'reply' | 'react' | 'edit_message' | 'fetch_messages' | 'download_attachment'
type ToolResult = { isError?: boolean; content: Array<{ type: string; text: string }> }

/** Arguments for each tool aimed at `target`. */
const TOOL_ARGS: Record<ToolName, (target: string) => Record<string, unknown>> = {
  reply: (t) => ({ chat_id: t, text: 'hello', reply_in: 'channel' }),
  react: (t) => ({ chat_id: t, message_id: MSG_TS, emoji: 'thumbsup' }),
  edit_message: (t) => ({ chat_id: t, message_id: MSG_TS, text: 'edited' }),
  fetch_messages: (t) => ({ channel: t }),
  download_attachment: (t) => ({ chat_id: t, message_id: MSG_TS }),
}

/** The capture array each tool's first Slack call lands in. */
const TOOL_CAPTURE: Record<ToolName, keyof StubSlack['calls']> = {
  reply: 'postMessage',
  react: 'reactionsAdd',
  edit_message: 'update',
  fetch_messages: 'conversationsHistory',
  download_attachment: 'conversationsReplies',
}

const TOOLS = Object.keys(TOOL_ARGS) as ToolName[]

/** Every Slack call recorded on a stub, across all capture arrays. */
function slackCallCount(stub: StubSlack): number {
  return Object.values(stub.calls).reduce((n, list) => n + list.length, 0)
}

interface Harness {
  dir: string
  stateDir: string
  inboxDir: string
  credentialsFile: string
  /** Persona A: 'Alpha Bot', channels A_ALL (all) and A_MENTIONS (mentions). */
  alpha: Persona
  /** Persona B: 'Beta Bot', channel B_CHANNEL. */
  beta: Persona
  /** The persona lookup behind `deps.getPersona`; edit between calls. */
  personas: Map<string, Persona>
  /** Per-persona stubs behind `deps.clientFor`; edit between calls. */
  clients: Map<string, StubSlack>
  alphaToken: string
  /** The session tool deps; no channel-mode reader is bound, so strict mode. */
  deps: SessionToolDeps
  /** The channel mode `modeDeps.getChannelMode` returns at each call; set it between calls. */
  mode: ChannelMode
  /** `deps` with a channel-mode reader bound to `mode`. */
  modeDeps: SessionToolDeps
  /** console.error lines captured during the test. */
  lines: string[]
  /** Every tool result returned through `openSession`; leak-checked in `afterEach`. */
  results: ToolResult[]
  /** Every `fetch` call made during the test (the global `fetch` is stubbed for every test). */
  fetches: FetchCall[]
  /** Answers each stubbed `fetch`; throws by default, so no test can reach the network. */
  fetchHandler: (url: string) => Response | Promise<Response>
}

/** One stubbed `fetch` call: its URL, `Authorization` header and `redirect` mode. */
interface FetchCall {
  url: string
  auth: string | null
  redirect: RequestRedirect | undefined
}

const realFetch = globalThis.fetch

let h: Harness
let openClients: Client[] = []
let savedDryRun: string | undefined
let consoleSpy: ReturnType<typeof spyOn> | undefined
/** Only authority records created by the fetch_messages reader, never credential fixtures. */
let fetchAuthorityFiles: string[] = []

/** The server-wide reply chunking settings: the config's defaults. */
const REPLY_SETTINGS: ReplySettings = {
  reply_chunk_limit: DEFAULT_REPLY_CHUNK_LIMIT,
  reply_chunk_mode: DEFAULT_REPLY_CHUNK_MODE,
}

/** The Delivered Reaction both harness personas set as their own Effective `ack_reaction`. */
const PERSONA_ACK = 'eyes'

/**
 * Server-wide reaction values no persona uses. Every `getReplySettings` in
 * this file returns them beside the chunk settings, so a reply that took its
 * reaction from the server-wide settings would remove this name.
 */
const SERVER_WIDE_ACK = 'hourglass'
const SERVER_WIDE_REACTIONS = { queued_ack_reaction: SERVER_WIDE_ACK, ack_reaction: SERVER_WIDE_ACK }

/** `settings` as `getReplySettings` returns it, with `SERVER_WIDE_REACTIONS` beside them. */
function withServerWideReactions(settings: ReplySettings): ReplySettings {
  return { ...settings, ...SERVER_WIDE_REACTIONS } as ReplySettings
}

/** The harness's session tool deps with `overrides` applied over `REPLY_SETTINGS`. */
function depsWithReplySettings(overrides: Partial<ReplySettings>): SessionToolDeps {
  const settings = withServerWideReactions({ ...REPLY_SETTINGS, ...overrides })
  return { ...h.deps, getReplySettings: () => settings }
}

/**
 * The bring-up controller's claude_config_dir check against a scratch home
 * `<base>/home` holding a real `.claude`, so no bring-up here depends on the
 * process home (a dangling `$HOME/.claude` would hold every persona).
 */
function configDirCheckUnder(base: string): (persona: Persona) => ReturnType<typeof checkPersonaConfigDir> {
  const home = join(base, 'home')
  mkdirSync(join(home, '.claude'), { recursive: true })
  return (persona) => checkPersonaConfigDir(persona, { home })
}

function makeHarness(): Harness {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'registry-test-')))
  const config = makeMultiPersonaConfig(
    [
      { name: 'Alpha Bot', channels: [{ id: A_ALL, delivery: 'all' }, { id: A_MENTIONS, delivery: 'mentions' }], ack_reaction: PERSONA_ACK },
      { name: 'Beta Bot', channels: [{ id: B_CHANNEL, delivery: 'all' }], ack_reaction: PERSONA_ACK },
    ],
    dir,
    SERVER_WIDE_REACTIONS,
  )
  const [alpha, beta] = config.personas as [Persona, Persona]
  for (const p of config.personas) mkdirSync(p.working_directory, { recursive: true })
  const stateDir = join(dir, 'state')
  const inboxDir = join(stateDir, 'inbox')
  mkdirSync(inboxDir, { recursive: true })
  const credentialsFile = writeCredentialsFile(dir, 'alpha-credentials.json')
  const alphaToken = fakeToken(BOT_TOKEN_PREFIX, 'alpha')
  const personas = new Map(config.personas.map((p) => [p.key, p]))
  const clients = new Map<string, StubSlack>([
    [alpha.key, makeStubSlack({ token: alphaToken, leakMarker: LEAK_SENTINEL })],
    [beta.key, makeStubSlack({ token: fakeToken(BOT_TOKEN_PREFIX, 'beta'), leakMarker: LEAK_SENTINEL })],
  ])
  const deps: SessionToolDeps = {
    assertSendable: (p) => assertSendable(p, stateDir, inboxDir, [credentialsFile]),
    getReplySettings: () => withServerWideReactions(REPLY_SETTINGS),
    getPersona: (key) => personas.get(key),
    reactionsInForce: key => reactionsInForceOf(key, personas.get(key)),
    clientFor: (key) => {
      const stub = clients.get(key)
      return stub ? asWebClient(stub.web) : undefined
    },
    inboxDir,
    resolveUserName: async (_key, userId) => userId,
    consumeAck,
    serverPort: 0,
  }
  const harness: Harness = {
    dir, stateDir, inboxDir, credentialsFile, alpha, beta, personas, clients, alphaToken, deps,
    mode: 'strict',
    modeDeps: { ...deps, getChannelMode: () => harness.mode },
    lines: [],
    results: [],
    fetches: [],
    fetchHandler: () => {
      throw new Error('unexpected fetch in registry.test.ts')
    },
  }
  return harness
}

/** Open an in-memory MCP client on a session server built over `entry`. */
async function openSession(entry: SessionEntry, deps: SessionToolDeps = h.deps) {
  const server = createSessionServer(entry, deps)
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} })
  await client.connect(clientTransport)
  openClients.push(client)
  return {
    client,
    server,
    transport: serverTransport,
    call: async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as ToolResult
      h.results.push(result)
      return result
    },
  }
}

/** Register persona `p`'s session and open a client on it. */
function openPersonaSession(p: Persona) {
  return openSession(registerSession(p.working_directory, p.key, makeTransport(), makeServer()))
}

function stubOf(p: Persona): StubSlack {
  return h.clients.get(p.key)!
}

function totalSlackCalls(): number {
  return [...h.clients.values()].reduce((n, s) => n + slackCallCount(s), 0)
}

/** Why `checkPersonaTarget` refuses a target. */
const WHY = {
  channel: STRICT_TARGET_REFUSAL,
  dmsOff: 'DMs are off for this persona (dm.enabled is false).',
  userId: 'this tool needs a conversation ID (a channel ID or a D… DM conversation ID), not a user ID.',
} as const

function refusal(p: Persona, target: string, why: string = WHY.channel): string {
  return `Persona ${renderPersonaRef(p.name, p.key)} may not target ${JSON.stringify(target)}: ${why}`
}

/** Every Web API method called on any persona's stub, in call order per stub. */
function allCallLogs(): Record<string, StubWebMethod[]> {
  return Object.fromEntries([...h.clients].map(([key, stub]) => [key, stub.callLog.map((c) => c.method)]))
}

/** No persona's stub saw any Web API call. */
function expectNoSlackCall(): void {
  expect(allCallLogs()).toEqual(Object.fromEntries([...h.clients.keys()].map((key) => [key, []])))
}

/**
 * Apply `p` with its DMs switch set to `on` (and any other overrides, `dm`
 * fields such as `contact` included) as the persona `getPersona` returns now.
 */
function applyPersona(p: Persona, on: boolean, overrides: Partial<Pick<Persona, 'channels' | 'dm' | 'permission_prompts' | 'ack_reaction'>> = {}): Persona {
  const applied: Persona = { ...p, ...overrides, dm: { ...p.dm, ...overrides.dm, enabled: on } }
  h.personas.set(p.key, applied)
  return applied
}

/**
 * Alpha Bot as the loader resolves it in open mode, with its DMs switch
 * set to `on` and an explicit `permission_prompts` destination, shared by
 * both modes. `spec` sets further fields; listed channels remain in the
 * fixture while open-mode posting accepts eligible unlisted targets too.
 * Applied as the persona `getPersona` returns at the next call, under
 * Alpha's key, so its tools land on Alpha's stub.
 */
function applyOpenAlpha(on: boolean, spec: PersonaSpec = {}): Persona {
  const config = makeMultiPersonaConfig(
    [{ name: h.alpha.name, permission_prompts: A_ALL, ...spec, dm: { enabled: on } }],
    h.dir,
    { channel_mode: 'open' },
  )
  const persona = config.personas[0]!
  expect(persona.key).toBe(h.alpha.key)
  h.personas.set(persona.key, persona)
  return persona
}

/** Register persona `p`'s session and open a client on it whose deps read the mode seam (`h.mode`). */
function openModeSession(p: Persona) {
  return openSession(registerSession(p.working_directory, p.key, makeTransport(), makeServer()), h.modeDeps)
}

beforeEach(() => {
  _resetRegistry()
  _resetAckTracker()
  _resetReactionsInForce()
  savedDryRun = process.env['SLACK_DRY_RUN']
  delete process.env['SLACK_DRY_RUN']
  h = makeHarness()
  consoleSpy = spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    h.lines.push(args.map(String).join(' '))
  })
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    h.fetches.push({ url, auth: new Headers(init?.headers).get('Authorization'), redirect: init?.redirect })
    return h.fetchHandler(url)
  }) as typeof fetch
})

afterEach(async () => {
  for (const c of openClients) await c.close()
  openClients = []
  consoleSpy?.mockRestore()
  if (savedDryRun === undefined) delete process.env['SLACK_DRY_RUN']
  else process.env['SLACK_DRY_RUN'] = savedDryRun
  globalThis.fetch = realFetch
  try {
    assertNoLeak({ lines: h.lines, results: h.results,
      authorities: fetchAuthorityFiles.map(path => writtenFile(path)),
    }, 'registry.test afterEach')
  } finally {
    fetchAuthorityFiles = []
    rmSync(h.dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// Registry CRUD, keyed by persona
// ---------------------------------------------------------------------------

describe('registerSession / unregisterSession / getSessionByPersona', () => {
  test('registers a session under its persona key', () => {
    const entry = registerSession('/tmp/a', 'persona_a', makeTransport(), makeServer())

    expect(entry.cwd).toBe('/tmp/a')
    expect(entry.personaKey).toBe('persona_a')
    expect(entry.connected).toBe(true)
    expect(getSessionByPersona('persona_a')).toBe(entry)
  })

  test('re-registering the same persona replaces the session and marks the old one disconnected', () => {
    const first = registerSession('/tmp/a', 'persona_a', makeTransport(), makeServer())
    const second = registerSession('/tmp/b', 'persona_a', makeTransport(), makeServer())

    expect(second).not.toBe(first)
    expect(getSessionByPersona('persona_a')).toBe(second)
    expect(first.connected).toBe(false)
  })

  test('re-registration after unregister yields a connected session', () => {
    registerSession('/tmp/a', 'persona_a', makeTransport(), makeServer())
    unregisterSession('persona_a')

    expect(registerSession('/tmp/a', 'persona_a', makeTransport(), makeServer()).connected).toBe(true)
  })

  test('unregisterSession removes the session; unknown keys are a no-op', () => {
    registerSession('/tmp/a', 'persona_a', makeTransport(), makeServer())
    unregisterSession('persona_a')

    expect(getSessionByPersona('persona_a')).toBeUndefined()
    expect(() => unregisterSession('nonexistent')).not.toThrow()
  })

  test('getSessionByPersona misses an unregistered key', () => {
    expect(getSessionByPersona('persona_unknown')).toBeUndefined()
  })

  test('stale close: closing the replaced MCP session leaves the newer session registered and connected', () => {
    registerSession('/tmp/a', 'persona_a', makeTransport('mcp-old'), makeServer())
    registerMcpSessionId('mcp-old', 'persona_a')
    const newer = registerSession('/tmp/a', 'persona_a', makeTransport('mcp-new'), makeServer())
    registerMcpSessionId('mcp-new', 'persona_a')

    expect(unregisterByMcpSessionId('mcp-old')).toBeUndefined()

    expect(getSessionByPersona('persona_a')).toBe(newer)
    expect(newer.connected).toBe(true)
    expect(resolveTransportForRequest(new Request('http://localhost/mcp', { headers: { 'mcp-session-id': 'mcp-new' } }))).toBe(newer)
  })

  test('closing the current MCP session unregisters it and returns the persona key', () => {
    const entry = registerSession('/tmp/a', 'persona_a', makeTransport('mcp-1'), makeServer())
    registerMcpSessionId('mcp-1', 'persona_a')

    expect(unregisterByMcpSessionId('mcp-1')).toBe('persona_a')
    expect(entry.connected).toBe(false)
    expect(getSessionByPersona('persona_a')).toBeUndefined()
  })
})

describe('regression — persona-keyed isolation', () => {
  test('two personas sharing a cwd keep distinct live sessions', () => {
    const a = registerSession('/tmp/shared', 'persona_a', makeTransport(), makeServer())
    const b = registerSession('/tmp/shared', 'persona_b', makeTransport(), makeServer())

    expect(getSessionByPersona('persona_a')).toBe(a)
    expect(getSessionByPersona('persona_b')).toBe(b)
    expect(a.connected).toBe(true)
    expect(b.connected).toBe(true)
  })

  test('an unregistered key does not find a session that shares its cwd', () => {
    registerSession('/tmp/shared', 'persona_real', makeTransport(), makeServer())

    expect(getSessionByPersona('persona_hijacker')).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// resolveTransportForRequest
// ---------------------------------------------------------------------------

describe('resolveTransportForRequest', () => {
  const req = (id?: string) => new Request('http://localhost/mcp', { headers: id ? { 'mcp-session-id': id } : {} })

  test('init request (no Mcp-Session-Id) → null; unknown ID → undefined', () => {
    expect(resolveTransportForRequest(req())).toBeNull()
    expect(resolveTransportForRequest(req('unknown-uuid'))).toBeUndefined()
  })

  test('known ID → the registered entry; disconnected → undefined', () => {
    const entry = registerSession('/tmp/a', 'persona_a', makeTransport(), makeServer())
    registerMcpSessionId('uuid-1', 'persona_a')

    expect(resolveTransportForRequest(req('uuid-1'))).toBe(entry)
    entry.connected = false
    expect(resolveTransportForRequest(req('uuid-1'))).toBeUndefined()
  })

  test('pending ID → the pending entry; after promotion → the registered entry', () => {
    const pending = createPendingSession('pend-1', makeTransport(), makeServer())
    expect(resolveTransportForRequest(req('pend-1'))).toBe(pending)

    const entry = registerSession('/tmp/p', 'persona_p', 'pend-1')
    registerMcpSessionId('pend-1', 'persona_p')
    expect(resolveTransportForRequest(req('pend-1'))).toBe(entry)
  })
})

// ---------------------------------------------------------------------------
// Pending sessions and promotion
// ---------------------------------------------------------------------------

describe('pending sessions', () => {
  /** The pending gate observes the same SDK transport that handles the call. */
  async function openPendingSession(id: string) {
    const stub = makePendingStub()
    const session = await openSession(stub)
    stub.transport = Object.assign(session.transport, { sessionId: id }) as any
    stub.server = session.server
    stub.connected = true
    const pending = createPendingSession(id, stub.transport, stub.server, stub)
    return { ...session, stub, pending }
  }

  test('create / get / remove / list / reset', () => {
    const transport = makeTransport()
    const server = makeServer()
    const entry = createPendingSession('pid-1', transport, server)
    createPendingSession('pid-2', makeTransport(), makeServer())

    expect(entry.transport).toBe(transport)
    expect(entry.server).toBe(server)
    expect(typeof entry.createdAt).toBe('number')
    expect(getPendingSession('pid-1')).toBe(entry)
    expect(getPendingSession('no-such-id')).toBeUndefined()
    expect(getAllPendingSessions().map((e) => e.pendingId).sort()).toEqual(['pid-1', 'pid-2'])

    removePendingSession('pid-1')
    expect(getPendingSession('pid-1')).toBeUndefined()
    expect(() => removePendingSession('nonexistent')).not.toThrow()

    _resetRegistry()
    expect(getAllPendingSessions()).toEqual([])
  })

  test.each<[string, boolean]>([
    ['resolves', false],
    ['rejects (the failure is ignored)', true],
  ])("closePendingSession removes the pending entry, then stops the keep-alive, then closes the transport, whose close %s; the other pending session and a persona's registered session are untouched", async (_label, closeRejects) => {
    const steps: string[] = []
    const transport = {
      close: async () => {
        steps.push('close')
        if (closeRejects) throw new Error('close failed')
      },
    }
    createPendingSession('pid-closed', transport as any, makeServer())
    const other = createPendingSession('pid-other', makeTransport(), makeServer())
    const registeredA = registerSession(h.alpha.working_directory, h.alpha.key, makeTransport('mcp-alpha'), makeServer())

    await closePendingSession('pid-closed', transport, {
      removePending: (id) => {
        steps.push(`removePending ${id}`)
        removePendingSession(id)
      },
      stopKeepAlive: (t) => void steps.push(t === transport ? 'stopKeepAlive' : 'stopKeepAlive (another transport)'),
    })

    expect(steps).toEqual(['removePending pid-closed', 'stopKeepAlive', 'close'])
    expect(getPendingSession('pid-closed')).toBeUndefined()
    expect(getPendingSession('pid-other')).toBe(other)
    expect(getSessionByPersona(h.alpha.key)).toBe(registeredA)
    expect(registeredA.connected).toBe(true)
  })

  test('stub-less promotion creates a fresh entry under the persona key and removes the pending entry', () => {
    const transport = makeTransport()
    const server = makeServer()
    createPendingSession('stubless', transport, server)

    const entry = registerSession('/tmp/sl', 'persona_sl', 'stubless')

    expect(entry).toEqual({ cwd: '/tmp/sl', personaKey: 'persona_sl', transport, server, connected: true, peerPort: 0 })
    expect(getSessionByPersona('persona_sl')).toBe(entry)
    expect(getPendingSession('stubless')).toBeUndefined()
  })

  test('promotion throws for an unknown pending ID', () => {
    expect(() => registerSession('/tmp/bad', 'persona_bad', 'nonexistent-pending-id')).toThrow()
  })

  test('promotion mutates the pending stub in place and sets the persona key', () => {
    const stub = makePendingStub()
    createPendingSession('pid-stub', makeTransport(), makeServer(), stub)

    const entry = registerSession(h.alpha.working_directory, h.alpha.key, 'pid-stub')

    expect(entry).toBe(stub)
    expect(stub.personaKey).toBe(h.alpha.key)
    expect(stub.cwd).toBe(h.alpha.working_directory)
    expect(stub.connected).toBe(true)
  })

  test('a server built on a pending stub holds the original tool call until mapping completes, then uses the promoted persona client once', async () => {
    const session = await openPendingSession('pid-live')
    const original = session.call('reply', TOOL_ARGS.reply(A_ALL))
    let settled = false
    void original.then(() => { settled = true }, () => { settled = true })
    try {
      await session.client.ping()
      expect(settled).toBe(false)
      expect(totalSlackCalls()).toBe(0)

      const entry = registerSession(h.alpha.working_directory, h.alpha.key, session.pending.pendingId)
      // Promotion alone must not release a held call before HTTP routing and
      // the rest of the initialization commit have completed.
      await session.client.ping()
      expect(settled).toBe(false)
      expect(totalSlackCalls()).toBe(0)
      registerMcpSessionId(session.pending.pendingId, h.alpha.key)
      expect(completePendingSessionMapping(session.pending, entry)).toBe(true)

      const result = await original
      expect(result.isError).toBeUndefined()
      expect(stubOf(h.alpha).calls.postMessage).toHaveLength(1)
      expect(slackCallCount(stubOf(h.beta))).toBe(0)
    } finally {
      refusePendingSessionMapping(session.pending)
      await original
    }
  })

  test('a terminally unmatched pending session refuses the original call with the exact text and no Slack effect', async () => {
    const session = await openPendingSession('pid-unmatched')
    const original = session.call('reply', TOOL_ARGS.reply(A_ALL))
    let settled = false
    void original.then(() => { settled = true }, () => { settled = true })
    try {
      await session.client.ping()
      expect(settled).toBe(false)
      expect(totalSlackCalls()).toBe(0)
      refusePendingSessionMapping(session.pending)
      const result = await original
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([{ type: 'text', text: 'Tool "reply" refused: this session is not matched to a persona.' }])
      expect(totalSlackCalls()).toBe(0)
    } finally {
      refusePendingSessionMapping(session.pending)
      await original
    }
  })

  test('stand-in persona (key = channel ID) promoted from a pending stub replies to its channel', async () => {
    const standIn = makeStandInPersonaConfig({ C0STAND01: {} }, h.dir).personas[0]!
    h.personas.set(standIn.key, standIn)
    h.clients.set(standIn.key, makeStubSlack({ token: fakeToken(BOT_TOKEN_PREFIX, 'standin') }))
    const session = await openPendingSession('pid-standin')
    const original = session.call('reply', TOOL_ARGS.reply('C0STAND01'))
    let settled = false
    void original.then(() => { settled = true }, () => { settled = true })
    try {
      await session.client.ping()
      expect(settled).toBe(false)
      expect(totalSlackCalls()).toBe(0)
      const entry = registerSession(standIn.working_directory, standIn.key, session.pending.pendingId)
      registerMcpSessionId(session.pending.pendingId, standIn.key)
      expect(completePendingSessionMapping(session.pending, entry)).toBe(true)

      const result = await original
      expect(result.isError).toBeUndefined()
      expect(h.clients.get('C0STAND01')!.calls.postMessage.map((c) => c.channel)).toEqual(['C0STAND01'])
      expect(slackCallCount(stubOf(h.alpha))).toBe(0)
      expect(slackCallCount(stubOf(h.beta))).toBe(0)
    } finally {
      refusePendingSessionMapping(session.pending)
      await original
    }
  })
})

// ---------------------------------------------------------------------------
// Roots cwd → persona matching (real path)
// ---------------------------------------------------------------------------

describe('matchPersonaByRootsPath', () => {
  /** Personas A and B with real dirs, C with a nonexistent one; returns the roots path for a case. */
  function setup() {
    const missing = join(h.dir, 'missing-wd')
    const personaC: Persona = { ...h.beta, index: 2, name: 'Gamma Bot', key: 'gamma_bot', working_directory: missing }
    const personas = [h.alpha, h.beta, personaC]
    mkdirSync(join(h.alpha.working_directory, 'child'))
    symlinkSync(h.alpha.working_directory, join(h.dir, 'alpha-link'))
    mkdirSync(join(h.dir, 'unconfigured'))
    return { personas, missing, personaC }
  }

  test.each<[string, (s: ReturnType<typeof setup>) => string, 'alpha' | 'beta' | 'gamma' | 'none']>([
    ['the exact working directory', () => h.alpha.working_directory, 'alpha'],
    ['a symlink to the working directory', () => join(h.dir, 'alpha-link'), 'alpha'],
    ['a symlink with a trailing slash', () => `${join(h.dir, 'alpha-link')}/`, 'alpha'],
    ['a symlinked path with a `..` segment', () => `${join(h.dir, 'alpha-link')}/child/..`, 'alpha'],
    ['a nonexistent path, compared lexically', (s) => join(s.missing, 'sub', '..'), 'gamma'],
    ["another persona's working directory", () => h.beta.working_directory, 'beta'],
    ['an unconfigured directory', () => join(h.dir, 'unconfigured'), 'none'],
  ])('%s', (_label, rootsPath, expected) => {
    const s = setup()
    const logs: string[] = []
    const matched = matchPersonaByRootsPath(rootsPath(s), s.personas, { log: (l) => logs.push(l) })
    const want = { alpha: h.alpha, beta: h.beta, gamma: s.personaC, none: undefined }[expected]

    expect(matched?.key).toBe(want?.key)
    expect(logs).toEqual([])
  })

  test('two personas sharing one real path (one via a symlink) match nothing and log exactly one line', () => {
    const link = join(h.dir, 'alpha-link')
    symlinkSync(h.alpha.working_directory, link)
    const twin: Persona = { ...h.beta, working_directory: link }
    const logs: string[] = []

    const matched = matchPersonaByRootsPath(h.alpha.working_directory, [h.alpha, twin], { log: (l) => logs.push(l) })

    expect(matched).toBeUndefined()
    expect(logs).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Not-up personas: admission and session drop
//
// The admission decision and the drop run through their real imports. The
// refusal of a registration is checked here with a stubbed up query and cause;
// the other cases use the server's composition: the real bring-up controller on
// the real connection manager (stub Slack, fake clock), `createPersonaUpPredicate`
// over both as the up query (its truth table is in
// tests/persona-relaunch-gate.test.ts), `describePersonaNotUp` of the controller's state for
// the refusal line, and `createNotUpSessionDropper` over `dropPersonaSession` as
// the controller's `onLeftUp`. Each not-up cause through the real start pass, and
// a running persona's reopen (refused, in flight, retrying or succeeding), are in
// tests/persona-connections.test.ts (`bring-up outcomes `). What
// handleInitialized does with a refusal is `closePendingSession` (tested in
// `pending sessions` above); server.ts's call of it is pinned in
// tests/server-startup-wiring.test.ts.
// ---------------------------------------------------------------------------

describe('not-up personas: MCP session admission and drop', () => {
  interface Started {
    c: ConnectionHarness
    alpha: Persona
    beta: Persona
    controller: PersonaBringUpController
    /** Keys the controller launched after a retry. */
    launches: string[]
    /** `decideSessionAdmission` as handleInitialized calls it. */
    admit: (rootsPath: string) => SessionAdmission
  }

  interface StartOptions {
    dryRun?: boolean
    stubOptions?: Readonly<Record<string, StubSlackOptions>>
    /** Breaks Alpha Bot after its files are written and before any bring-up. */
    breakAlpha?: (alpha: Persona) => void
  }

  let started: Started[] = []

  afterEach(async () => {
    for (const s of started) s.controller.cancelAll()
    await Promise.all(started.map((s) => s.c.manager.stopAll()))
    for (const s of started) {
      expect(s.c.clock.pendingCount()).toBe(0)
      assertNoLeak({ managerLines: s.c.lines }, 'registry.test not-up harness')
    }
    started = []
  })

  /** Alpha Bot and Beta Bot brought up (steps 1–3) through the server's wiring; see the block comment. */
  async function start(opts: StartOptions = {}): Promise<Started> {
    const c = makeConnectionHarness([{ name: 'Alpha Bot' }, { name: 'Beta Bot' }], join(h.dir, 'bring-up'), {
      files: true,
      dryRun: opts.dryRun,
      stubOptions: opts.stubOptions,
    })
    const [alpha, beta] = c.personas as [Persona, Persona]
    opts.breakAlpha?.(alpha)
    const log = (line: string) => void h.lines.push(line)
    const launches: string[] = []
    const controller = createPersonaBringUpController({
      connections: c.manager,
      dryRun: opts.dryRun ?? false,
      log,
      clock: c.clock,
      checkConfigDir: configDirCheckUnder(join(h.dir, 'bring-up')),
      launch: async (persona) => void launches.push(persona.key),
      onLeftUp: createNotUpSessionDropper({ drop: dropPersonaSession, log }),
    })
    c.onStatus = (key, status) => controller.onConnectionStatus(key, status)
    const isPersonaUp = createPersonaUpPredicate(c.manager, controller)
    const admit = (rootsPath: string) =>
      decideSessionAdmission(rootsPath, c.personas, {
        isPersonaUp,
        describeNotUp: (key) => describePersonaNotUp(controller.state(key)),
        log,
      })
    const s: Started = { c, alpha, beta, controller, launches, admit }
    started.push(s)
    for (const persona of c.personas) await controller.bringUp(persona, c.personas)
    return s
  }

  /** A pending session with a stub entry, as initPendingSession creates it. */
  function pendingFor(id: string) {
    const stub = makePendingStub()
    const transport = makeTransport(id)
    const pending = createPendingSession(id, transport, makeServer(), stub)
    return { pending, stub, transport }
  }

  /** handleInitialized's admitted branch: promote the pending session and map its MCP session ID. */
  function promote(p: Persona, pendingId: string): SessionEntry {
    const entry = registerSession(realpathSync(p.working_directory), p.key, pendingId)
    registerMcpSessionId(pendingId, p.key)
    return entry
  }

  /** A registered session for `p` under MCP session ID `id`. */
  function registered(p: Persona, id: string, onClose?: () => void): SessionEntry {
    const entry = registerSession(p.working_directory, p.key, makeTransport(id, onClose), makeServer())
    registerMcpSessionId(id, p.key)
    return entry
  }

  function refusedLine(p: ConfiguredPersona, why: string): string {
    return `[slack] Session refused: persona ${renderPersonaRef(p.name, p.key)} is not up (${why}) — not registered; its instance is kept and may register once the persona is up`
  }

  const rmDir = (a: Persona) => rmSync(a.working_directory, { recursive: true, force: true })

  test('a refused declaration cannot replace its registered session even when the up query is stale', () => {
    const existing = registered(h.alpha, 'mcp-alpha-old')
    const { pending, stub } = pendingFor('mcp-alpha-new')
    const refused = refusedPersona(h.alpha)
    const lines: string[] = []
    const options = { isPersonaUp: () => true, describeNotUp: () => 'stale up', log: (line: string) => void lines.push(line) }
    expect(decideSessionAdmission(h.alpha.working_directory, [refused, h.beta], options)).toEqual({ kind: 'not-up', persona: refused })
    expect(getSessionByPersona(h.alpha.key)).toBe(existing)
    expect(existing.connected).toBe(true)
    expect(routed('mcp-alpha-old')).toBe(existing)
    expect(routed('mcp-alpha-new')).toBe(pending)
    expect(stub.personaKey).toBe('')
    expect(decideSessionAdmission(h.beta.working_directory, [refused, h.beta], options)).toEqual({ kind: 'admitted', persona: h.beta })
  })

  test("a not-up persona's session is refused with exactly one line naming it and its cause; its older registered session is kept and the pending one is neither promoted nor mapped; an up persona is admitted with no line", () => {
    const existing = registered(h.alpha, 'mcp-alpha-old')
    const { pending, stub, transport } = pendingFor('mcp-alpha-new')
    const lines: string[] = []
    const decide = (p: Persona) =>
      decideSessionAdmission(p.working_directory, [h.alpha, h.beta], {
        isPersonaUp: (key) => key === h.beta.key,
        describeNotUp: (key) => `broken: the cause for ${key}`,
        log: (line) => void lines.push(line),
      })

    expect(decide(h.alpha)).toEqual({ kind: 'not-up', persona: h.alpha })
    expect(lines).toEqual([refusedLine(h.alpha, `broken: the cause for ${h.alpha.key}`)])
    // The decision acts on nothing: the older session stays registered and
    // routed, and the refused one is neither promoted nor mapped.
    expect(getSessionByPersona(h.alpha.key)).toBe(existing)
    expect(existing.connected).toBe(true)
    expect(existing.transport).not.toBe(transport)
    expect((existing.transport as any).closeCalls).toBe(0)
    expect(routed('mcp-alpha-old')).toBe(existing)
    expect(routed('mcp-alpha-new')).toBe(pending)
    expect(stub.personaKey).toBe('')

    expect(decide(h.beta)).toEqual({ kind: 'admitted', persona: h.beta })
    expect(lines).toHaveLength(1)
    assertNoLeak({ lines })
  })

  test('a persona still serving on its connection whose bring-up outcome is unknown to the controller (cancelled) is refused', async () => {
    const s = await start()
    s.controller.cancel(s.alpha.key)
    expect(s.c.manager.status(s.alpha.key)?.state).toBe('up')
    const linesBefore = h.lines.length

    expect(s.admit(s.alpha.working_directory)).toEqual({ kind: 'not-up', persona: s.alpha })
    expect(h.lines.slice(linesBefore)).toEqual([refusedLine(s.alpha, 'its bring-up has not run')])
    expect(s.admit(s.beta.working_directory)).toEqual({ kind: 'admitted', persona: s.beta })
  })

  test('directory-broken: a roots path under the missing working directory cannot be resolved; it maps to that persona only, is refused and nothing throws', async () => {
    const s = await start({ breakAlpha: rmDir })
    const wd = s.alpha.working_directory

    for (const rootsPath of [wd, `${wd}/`, join(wd, 'gone', '..')]) {
      let admission: SessionAdmission | undefined
      expect(() => {
        admission = s.admit(rootsPath)
      }).not.toThrow()
      expect(admission).toEqual({ kind: 'not-up', persona: s.alpha })
    }
    expect(getSessionByPersona(s.alpha.key)).toBeUndefined()
    expect(getSessionByPersona(s.beta.key)).toBeUndefined()
  })

  test('a healthy persona beside a not-up one is admitted, promoted in place and replaced by a newer session exactly as before', async () => {
    const s = await start({ breakAlpha: (a) => rmSync(a.credentials_file) })
    const first = pendingFor('mcp-beta-1')
    expect(s.admit(s.beta.working_directory)).toEqual({ kind: 'admitted', persona: s.beta })
    expect(promote(s.beta, 'mcp-beta-1')).toBe(first.stub)

    const second = pendingFor('mcp-beta-2')
    expect(s.admit(s.beta.working_directory)).toEqual({ kind: 'admitted', persona: s.beta })
    expect(promote(s.beta, 'mcp-beta-2')).toBe(second.stub)

    expect(getSessionByPersona(s.beta.key)).toBe(second.stub)
    expect(first.stub.connected).toBe(false)
    expect(unregisterByMcpSessionId('mcp-beta-1')).toBeUndefined()
    expect(routed('mcp-beta-2')).toBe(second.stub)
    expect(getSessionByPersona(s.alpha.key)).toBeUndefined()
  })

  // The directory-broken counterpart (with the surviving row reused) is in
  // tests/persona-connections.test.ts's surviving-instance cases.
  test('a persona refused while Slack is unreachable comes up on its own retry timer once Slack answers, and its next registration is admitted, with no restart', async () => {
    const s = await start({ stubOptions: { 'Alpha Bot': { authTest: [{ kind: 'network' }] } } })
    expect(s.admit(s.alpha.working_directory).kind).toBe('not-up')

    await s.c.clock.advance(5_000)

    expect(s.controller.state(s.alpha.key)?.outcome).toBe('up')
    expect(s.launches).toEqual([s.alpha.key])
    const { stub } = pendingFor('mcp-alpha')
    expect(s.admit(s.alpha.working_directory)).toEqual({ kind: 'admitted', persona: s.alpha })
    expect(promote(s.alpha, 'mcp-alpha')).toBe(stub)
    expect(routed('mcp-alpha')).toBe(stub)
  })

  test('dry run: an up persona is admitted and a directory-broken one is refused', async () => {
    const s = await start({ dryRun: true, breakAlpha: rmDir })

    expect(s.admit(s.alpha.working_directory)).toEqual({ kind: 'not-up', persona: s.alpha })
    expect(s.admit(s.beta.working_directory)).toEqual({ kind: 'admitted', persona: s.beta })
  })

  // -------------------------------------------------------------------------
  // dropPersonaSession and the controller's leaving-up notification
  // -------------------------------------------------------------------------

  test("dropPersonaSession removes A's entry and every MCP session ID mapped to A before closing A's transport, so the close finds nothing to restart; B is untouched", async () => {
    const atClose: unknown[] = []
    registered(h.alpha, 'mcp-alpha-old')
    const a = registered(h.alpha, 'mcp-alpha', () => {
      // What onsessionclosed and the SSE abort would see at this moment.
      atClose.push(getSessionByPersona(h.alpha.key), routed('mcp-alpha'), a.connected, unregisterByMcpSessionId('mcp-alpha'))
    })
    const b = registered(h.beta, 'mcp-beta')

    expect(await dropPersonaSession(h.alpha.key)).toBe(true)

    expect(atClose).toEqual([undefined, undefined, false, undefined])
    expect((a.transport as any).closeCalls).toBe(1)
    expect(getSessionByPersona(h.alpha.key)).toBeUndefined()
    expect(routed('mcp-alpha-old')).toBeUndefined()
    expect(getSessionByPersona(h.beta.key)).toBe(b)
    expect(b.connected).toBe(true)
    expect((b.transport as any).closeCalls).toBe(0)
    expect(routed('mcp-beta')).toBe(b)
  })

  test('dropPersonaSession for a persona with no registered session does nothing and resolves false', async () => {
    const b = registered(h.beta, 'mcp-beta')

    expect(await dropPersonaSession(h.alpha.key)).toBe(false)

    expect(getSessionByPersona(h.beta.key)).toBe(b)
    expect(b.connected).toBe(true)
    expect((b.transport as any).closeCalls).toBe(0)
    expect(routed('mcp-beta')).toBe(b)
  })

  test("after A's session is dropped, a new session from A's working directory is refused while A is not up and admitted once the up query reports A up", async () => {
    registered(h.alpha, 'mcp-alpha')
    await dropPersonaSession(h.alpha.key)
    let up = false
    const decide = () => decideSessionAdmission(h.alpha.working_directory, [h.alpha, h.beta], { isPersonaUp: () => up })

    expect(decide()).toEqual({ kind: 'not-up', persona: h.alpha })
    // Without describeNotUp or log: the line has no cause and goes to console.error.
    expect(h.lines.filter((l) => l.startsWith('[slack] Session refused'))).toEqual([
      `[slack] Session refused: persona ${renderPersonaRef(h.alpha.name, h.alpha.key)} is not up — not registered; its instance is kept and may register once the persona is up`,
    ])
    up = true
    expect(decide()).toEqual({ kind: 'admitted', persona: h.alpha })
  })

  test('a persona that stops being up with no registered session drops nothing and logs no drop line', async () => {
    const s = await start()
    const b = registered(s.beta, 'mcp-beta')
    s.c.stub(s.alpha).script.connect.push({ kind: 'platform', error: 'token_revoked' })

    s.c.stub(s.alpha).socket.drop()
    await s.c.clock.flush()

    expect(s.controller.state(s.alpha.key)?.outcome).toBe('broken')
    expect(h.lines.filter((l) => l.includes('MCP session dropped'))).toEqual([])
    expect(getSessionByPersona(s.beta.key)).toBe(b)
    expect((b.transport as any).closeCalls).toBe(0)
  })

  describe('header identity: registry decisions and diagnostics', () => {
    test.each([
      { agent: 'claude', up: true, refusal: undefined },
      { agent: 'codex', up: true, refusal: undefined },
      { agent: 'claude', up: false, refusal: undefined },
      { agent: 'codex', up: false, refusal: undefined },
      { agent: 'claude', up: true, refusal: 'missing' },
      { agent: 'codex', up: true, refusal: 'unsupported' },
    ] as const)('exact key: agent=$agent, up=$up, refusal=$refusal; the selected outcome keeps both registered sessions and the pending entry untouched', ({ agent, up, refusal }) => {
      const supported = makeMultiPersonaConfig([{ name: h.alpha.name, agent }], h.dir).personas[0]!
      const selected = refusal ? refusePersona(supported, refusal) : supported
      const personas = [h.beta, selected] // The healthy sibling is deliberately first.
      const existing = registered(h.alpha, 'mcp-header-old')
      const sibling = registered(h.beta, 'mcp-header-sibling')
      const { pending, stub, transport } = pendingFor('mcp-header-new')
      const asked: string[] = []
      const why = selected.refusal?.message ?? 'bring-up cancelled'
      const decide = (value: string) => decideSessionAdmission({ kind: 'header', value }, personas, {
        heldDirectory: (directory) => { asked.push(`hold:${directory}`); return undefined },
        isPersonaUp: (key) => { asked.push(`up:${key}`); return key === h.beta.key || up },
        describeNotUp: () => why,
      })
      const linesBefore = h.lines.length
      const admission = decide(selected.key)

      if (!refusal && up) expect(admission).toEqual({ kind: 'admitted', persona: supported })
      else expect(admission).toEqual({ kind: 'not-up', persona: selected })
      expect(h.lines.slice(linesBefore)).toEqual(!refusal && up ? [] : [refusedLine(selected, why)])
      expect(asked).toEqual([
        `hold:${realpathSync(selected.working_directory)}`,
        ...(!refusal ? [`up:${selected.key}`] : []),
      ])

      const linesAfterSelected = h.lines.length
      asked.length = 0
      const siblingAdmission = decide(h.beta.key)
      expect(siblingAdmission).toEqual({ kind: 'admitted', persona: h.beta })
      expect(asked).toEqual([`hold:${realpathSync(h.beta.working_directory)}`, `up:${h.beta.key}`])
      expect(h.lines).toHaveLength(linesAfterSelected)
      expect(getSessionByPersona(selected.key)).toBe(existing)
      expect(getSessionByPersona(h.beta.key)).toBe(sibling)
      expect(routed('mcp-header-old')).toBe(existing)
      expect(routed('mcp-header-sibling')).toBe(sibling)
      expect(routed('mcp-header-new')).toBe(pending)
      expect(stub.personaKey).toBe('')
      expect(stub.connected).toBe(false)
      expect(transport.closeCalls).toBe(0)
      for (const entry of [existing, sibling]) {
        expect(entry.connected).toBe(true)
        expect((entry.transport as any).closeCalls).toBe(0)
      }
      expectNoSlackCall()
      expect(h.fetches).toEqual([])
      assertNoLeak({ admission, siblingAdmission, lines: h.lines })
    })

    test('pins both unmatched-header diagnostic variants', () => {
      const unknown = sessionHeaderUnmatchedLine('not_configured_9')
      const invalid = sessionHeaderUnmatchedLine('')
      expect(unknown).toBe('[slack] Session refused: X-CSCB-Persona key="not_configured_9" names no configured persona — not registered')
      expect(invalid).toBe('[slack] Session refused: X-CSCB-Persona is not a valid persona key — not registered')
      assertNoLeak({ unknown, invalid })
    })

    // These are already captured values. Native HTTP normalization and presence
    // selection belong to session-admission.test.ts, not this decision matrix.
    test.each<{ label: string; value: () => string; validKey?: boolean }>([
      { label: 'empty, including normalized whitespace-only', value: () => '' },
      { label: 'raw whitespace at the exported boundary', value: () => ' \t ' },
      { label: 'known key in the wrong case', value: () => h.alpha.key.toUpperCase() },
      { label: 'known key with surrounding whitespace', value: () => ` ${h.alpha.key} ` },
      { label: 'non-key punctuation', value: () => 'alpha-bot' },
      { label: 'a healthy sibling roots path', value: () => h.beta.working_directory },
      { label: 'repeated equal values', value: () => `${h.alpha.key}, ${h.alpha.key}` },
      { label: 'repeated different values', value: () => `${h.alpha.key}, ${h.beta.key}` },
      { label: 'comma without separator whitespace', value: () => `${h.alpha.key},${h.beta.key}` },
      { label: 'valid unknown key', value: () => 'not_configured_9', validKey: true },
      { label: 'known key is only a prefix', value: () => `${h.alpha.key}_other`, validKey: true },
      { label: 'maximum-length unknown key', value: () => 'q'.repeat(PERSONA_KEY_MAX_LENGTH), validKey: true },
      { label: 'overlong key', value: () => 'q'.repeat(PERSONA_KEY_MAX_LENGTH + 1) },
      { label: 'known key followed by newline', value: () => `${h.alpha.key}\n` },
      { label: 'quotes and control characters', value: () => `${h.alpha.key}\r\n"\\\u0000${LEAK_SENTINEL}` },
      { label: 'bot-token-shaped value', value: () => fakeToken(BOT_TOKEN_PREFIX, 'header') },
      { label: 'embedded app-token-shaped value', value: () => `${h.alpha.key}: ${fakeToken(APP_TOKEN_PREFIX, 'header')}` },
    ])('$label: builder independently validates; decision emits it once without directory, hold, up or sibling selection', ({ value, validKey }) => {
      const raw = value()
      const built = sessionHeaderUnmatchedLine(raw)
      if (validKey) expect(built).toContain(`key=${JSON.stringify(raw)} names no configured persona`)
      else expect(built).toBe(sessionHeaderUnmatchedLine(''))
      expect(built).not.toMatch(/[\r\n\u0000]/)
      const asked: string[] = []
      const existing = registered(h.beta, 'mcp-header-sibling')
      const { pending, stub } = pendingFor('mcp-header-unmatched')
      const linesBefore = h.lines.length
      const admission = decideSessionAdmission({ kind: 'header', value: raw }, [h.alpha, h.beta], {
        realpath: (path) => { asked.push(`realpath:${path}`); return realpathSync(path) },
        heldDirectory: (directory) => { asked.push(`hold:${directory}`); return undefined },
        isPersonaUp: (key) => { asked.push(`up:${key}`); return true },
        describeNotUp: (key) => { asked.push(`cause:${key}`); return 'not up' },
      })

      expect(admission).toEqual({ kind: 'unmatched' })
      expect(asked).toEqual([])
      expect(h.lines.slice(linesBefore)).toEqual([built])
      expect(getSessionByPersona(h.alpha.key)).toBeUndefined()
      expect(getSessionByPersona(h.beta.key)).toBe(existing)
      expect(routed('mcp-header-sibling')).toBe(existing)
      expect(routed('mcp-header-unmatched')).toBe(pending)
      expect(stub.personaKey).toBe('')
      expect(stub.connected).toBe(false)
      expect((existing.transport as any).closeCalls).toBe(0)
      expectNoSlackCall()
      expect(h.fetches).toEqual([])
      assertNoLeak({ built, admission, lines: h.lines })
    })
  })

  // -------------------------------------------------------------------------
  // A directory held for an old life (bullet 1)
  //
  // As main() wires it: one real hold set (`createOldLifeHoldSet`) installed
  // in the session manager (`setOldLifeHolds`), whose held-directory query
  // (`oldLifeHeldDirectory`) handleInitialized gives `decideSessionAdmission`
  // beside the real up predicate. Holds are begun on the set directly, as
  // apply step 1 and the start sweep begin them; how they begin and end is
  // tests/old-life-wait.test.ts's.
  // -------------------------------------------------------------------------

  describe('a session opened from a directory held for an old life is registered as no persona\'s, whichever persona names it', () => {
    let holds: OldLifeHoldSet

    beforeEach(() => {
      holds = createOldLifeHoldSet({ log: (line) => void h.lines.push(line) })
      setOldLifeHolds(holds)
    })

    afterEach(() => {
      _resetOldLifeHolds()
    })

    /** Begin a hold on `instanceId` (old key `oldKey`) at `directory`, as apply step 1 does. */
    function hold(instanceId: string, oldKey: string, directory: string): OldLifeHold {
      return holds.begin({ instanceId, oldKey, directory, cause: OLD_LIFE_HOLD_CAUSE_APPLY_STEP_1 })
    }

    /** What the admission logged and answered, with the production query (or `heldDirectory`). */
    function admitHeld(
      s: Started,
      identity: string | SessionAdmissionIdentity,
      heldDirectory: SessionAdmissionOptions['heldDirectory'] = oldLifeHeldDirectory,
      personas: readonly ConfiguredPersona[] = s.c.personas,
    ): { admission: SessionAdmission; lines: string[]; upAsked: string[] } {
      const lines: string[] = []
      const upAsked: string[] = []
      const isPersonaUp = createPersonaUpPredicate(s.c.manager, s.controller)
      const admission = decideSessionAdmission(identity, personas, {
        isPersonaUp: (key) => {
          upAsked.push(key)
          return isPersonaUp(key)
        },
        describeNotUp: (key) => describePersonaNotUp(s.controller.state(key)),
        log: (line) => void lines.push(line),
        heldDirectory,
      })
      h.lines.push(...lines)
      return { admission, lines, upAsked }
    }

    test.each([
      { label: 'up Bot through its configured symlink', state: 'up', location: 'symlink' },
      { label: 'not-up Bot', state: 'not-up', location: 'existing' },
      { label: 'not-up Bot with a missing configured directory', state: 'not-up', location: 'missing' },
      { label: 'Refused Bot with a stale up connection', state: 'refused', location: 'existing' },
    ] as const)('header selects $label: only its configured directory is held, before supported/up; the clear sibling stays usable', async ({ state, location }) => {
      const s = await start(state === 'not-up'
        ? { breakAlpha: location === 'missing' ? rmDir : (a) => rmSync(a.credentials_file) }
        : {})
      const directory = s.alpha.working_directory
      let configured = directory
      if (location === 'symlink') {
        configured = join(h.dir, 'header-configured-link')
        symlinkSync(directory, configured)
      } else if (location === 'missing') {
        expect(existsSync(directory)).toBe(false)
        configured = `${directory}/gone/../`
      }
      const supported: Persona = { ...s.alpha, working_directory: configured }
      const selected = state === 'refused' ? refusePersona(supported) : supported
      const personas = [s.beta, selected]
      const id = personaInstanceId('retired_header_bot')
      hold(id, 'retired_header_bot', directory)
      const asked: string[] = []
      const query = (path: string) => { asked.push(path); return oldLifeHeldDirectory(path) }
      const timersBefore = s.c.clock.pendingCount()
      const launchesBefore = [...s.launches]
      const result = admitHeld(s, { kind: 'header', value: selected.key }, query, personas)

      expect(asked).toEqual([directory])
      expect(result).toEqual({
        admission: { kind: 'held', directory, instanceIds: [id] },
        lines: [sessionHeldRefusalLine(directory, [id])],
        upAsked: [],
      })
      asked.length = 0
      const sibling = admitHeld(s, { kind: 'header', value: s.beta.key }, query, personas)
      expect(asked).toEqual([s.beta.working_directory])
      expect(sibling).toEqual({ admission: { kind: 'admitted', persona: s.beta }, lines: [], upAsked: [s.beta.key] })

      holds.end(id, OLD_LIFE_HOLD_END_READ_ENDED)
      asked.length = 0
      const released = admitHeld(s, { kind: 'header', value: selected.key }, query, personas)
      expect(asked).toEqual([directory])
      if (state === 'up') {
        expect(released.admission).toEqual({ kind: 'admitted', persona: supported })
        expect(released.lines).toEqual([])
      } else {
        expect(released.admission).toEqual({ kind: 'not-up', persona: selected })
        expect(released.lines).toEqual([refusedLine(selected, describePersonaNotUp(s.controller.state(selected.key)))])
      }
      expect(released.upAsked).toEqual(state === 'refused' ? [] : [selected.key])
      expect(getSessionByPersona(selected.key)).toBeUndefined()
      expect(getSessionByPersona(s.beta.key)).toBeUndefined()
      expect(s.c.clock.pendingCount()).toBe(timersBefore)
      expect(s.launches).toEqual(launchesBefore)
      assertNoLeak({ result, sibling, released, lines: h.lines })
    })

    test.each([false, true])('header hold-query failure precedes supported/up (Refused=%s), is safely described, and leaves the clear sibling usable', async (refused) => {
      const s = await start()
      const selected = refused ? refusePersona(s.alpha) : s.alpha
      const failure = Object.assign(new Error(`hold lookup failed (${sentinelInMessage('header-hold')})`), {
        code: 'EIO', data: { private: LEAK_SENTINEL },
      })
      const asked: string[] = []
      const result = admitHeld(s, { kind: 'header', value: selected.key }, (path) => {
        asked.push(path)
        throw failure
      }, [s.beta, selected])
      expect(asked).toEqual([s.alpha.working_directory])
      expect(result).toEqual({
        admission: { kind: 'held', directory: s.alpha.working_directory, instanceIds: [] },
        lines: [sessionHeldRefusalLine(s.alpha.working_directory, [], describeThrownValue(failure))],
        upAsked: [],
      })
      expect(result.lines[0]).toContain(`message="hold lookup failed (${REDACTED_SENTINEL_TAIL})"`)
      const sibling = admitHeld(s, { kind: 'header', value: s.beta.key })
      expect(sibling).toEqual({ admission: { kind: 'admitted', persona: s.beta }, lines: [], upAsked: [s.beta.key] })
      assertNoLeak({ result, sibling, lines: h.lines })
    })

    /** The answer and the one line for a session from `directory`, held for `ids`. */
    function heldOutcome(directory: string, ids: readonly string[]): { admission: SessionAdmission; lines: string[] } {
      const real = realpathSync(directory)
      return { admission: { kind: 'held', directory: real, instanceIds: ids }, lines: [sessionHeldRefusalLine(real, ids)] }
    }

    /** The beta persona, in another directory and up, is still admitted with no line. */
    function expectBetaAdmitted(s: Started): void {
      const beta = admitHeld(s, s.beta.working_directory)
      expect(beta.admission).toEqual({ kind: 'admitted', persona: s.beta })
      expect(beta.lines).toEqual([])
    }

    test.each<{ label: string; up: boolean; held: (s: Started) => { id: string; oldKey: string; directory: string } }>([
      {
        label: "the old key's own persona, up, names D",
        up: true,
        held: (s) => ({ id: personaInstanceId(s.alpha.key), oldKey: s.alpha.key, directory: s.alpha.working_directory }),
      },
      {
        label: "the old key's own persona, not up (broken), names D",
        up: false,
        held: (s) => ({ id: personaInstanceId(s.alpha.key), oldKey: s.alpha.key, directory: s.alpha.working_directory }),
      },
      {
        label: 'a different persona, up, now names D (the old key is a retired one)',
        up: true,
        held: (s) => ({ id: personaInstanceId('retired_bot'), oldKey: 'retired_bot', directory: s.alpha.working_directory }),
      },
      {
        label: 'no persona names D',
        up: true,
        held: () => {
          const directory = join(h.dir, 'unconfigured-held')
          mkdirSync(directory)
          return { id: personaInstanceId('retired_bot'), oldKey: 'retired_bot', directory }
        },
      },
    ])('$label: refused as held with exactly one line naming D by its real path and the old instance id; no persona is asked whether it is up; beta, up in its own directory, is still admitted', async ({ up, held }) => {
      const s = await start(up ? {} : { breakAlpha: (a) => rmSync(a.credentials_file) })
      expect(s.controller.state(s.alpha.key)?.outcome).toBe(up ? 'up' : 'broken')
      const { id, oldKey, directory } = held(s)
      hold(id, oldKey, directory)

      const result = admitHeld(s, directory)

      expect({ admission: result.admission, lines: result.lines }).toEqual(heldOutcome(directory, [id]))
      expect(result.lines[0]).toContain(JSON.stringify(realpathSync(directory)))
      expect(result.lines[0]).toContain(JSON.stringify(id))
      // The held check comes before any persona is matched or asked whether it is up.
      expect(result.upAsked).toEqual([])
      expect(getSessionByPersona(s.alpha.key)).toBeUndefined()
      expectBetaAdmitted(s)
    })

    test('two holds on D (two old instance ids) refuse it with one line naming both ids, in begin order', async () => {
      const s = await start()
      const ids = [personaInstanceId(s.alpha.key), personaInstanceId('retired_bot')]
      hold(ids[0]!, s.alpha.key, s.alpha.working_directory)
      hold(ids[1]!, 'retired_bot', s.alpha.working_directory)

      const result = admitHeld(s, s.alpha.working_directory)

      expect({ admission: result.admission, lines: result.lines }).toEqual(heldOutcome(s.alpha.working_directory, ids))
      for (const id of ids) expect(result.lines[0]).toContain(JSON.stringify(id))
      expectBetaAdmitted(s)
    })

    test('D reached through a symlink, and a hold begun through a symlink with the session from D itself: both refused as held, naming D by its real path', async () => {
      const s = await start()
      const link = join(h.dir, 'alpha-link')
      symlinkSync(s.alpha.working_directory, link)
      const id = personaInstanceId(s.alpha.key)
      hold(id, s.alpha.key, s.alpha.working_directory)

      for (const rootsPath of [link, `${link}/`, join(link, 'child-gone', '..')]) {
        const result = admitHeld(s, rootsPath)
        expect({ admission: result.admission, lines: result.lines }).toEqual(heldOutcome(s.alpha.working_directory, [id]))
      }

      holds.end(id, OLD_LIFE_HOLD_END_READ_ENDED)
      const other = personaInstanceId('retired_bot')
      hold(other, 'retired_bot', link)
      const result = admitHeld(s, s.alpha.working_directory)
      expect({ admission: result.admission, lines: result.lines }).toEqual(heldOutcome(s.alpha.working_directory, [other]))
      expectBetaAdmitted(s)
    })

    test('a missing D compares by its lexical path: a session from it, with or without a trailing slash or a `..` segment, is refused as held, never as not up, and nothing throws', async () => {
      const s = await start({ breakAlpha: rmDir })
      const wd = s.alpha.working_directory
      expect(existsSync(wd)).toBe(false)
      const id = personaInstanceId(s.alpha.key)
      hold(id, s.alpha.key, wd)

      for (const rootsPath of [wd, `${wd}/`, join(wd, 'gone', '..')]) {
        let result: ReturnType<typeof admitHeld> | undefined
        expect(() => {
          result = admitHeld(s, rootsPath)
        }).not.toThrow()
        expect(result!.admission).toEqual({ kind: 'held', directory: wd, instanceIds: [id] })
        expect(result!.lines).toEqual([sessionHeldRefusalLine(wd, [id])])
      }
      expectBetaAdmitted(s)
    })

    test.each<{ label: string; up: boolean }>([
      { label: 'an up persona naming D is admitted with no line', up: true },
      { label: "a persona naming D that is not up is refused with today's not-up line", up: false },
    ])('once the hold ends, a session from D is decided as before: $label', async ({ up }) => {
      const s = await start(up ? {} : { breakAlpha: (a) => rmSync(a.credentials_file) })
      const id = personaInstanceId(s.alpha.key)
      hold(id, s.alpha.key, s.alpha.working_directory)
      expect(admitHeld(s, s.alpha.working_directory).admission.kind).toBe('held')

      holds.end(id, OLD_LIFE_HOLD_END_READ_ENDED)
      const result = admitHeld(s, s.alpha.working_directory)

      if (up) {
        expect(result.admission).toEqual({ kind: 'admitted', persona: s.alpha })
        expect(result.lines).toEqual([])
      } else {
        expect(result.admission).toEqual({ kind: 'not-up', persona: s.alpha })
        expect(result.lines).toEqual([refusedLine(s.alpha, describePersonaNotUp(s.controller.state(s.alpha.key)))])
      }
    })

    test('the held check comes before persona matching: two personas sharing D match nothing and the matcher would log a line, but a hold on D answers held with the one refusal line only', async () => {
      const s = await start()
      const link = join(h.dir, 'alpha-twin-link')
      symlinkSync(s.alpha.working_directory, link)
      const twin: Persona = { ...s.beta, working_directory: link }
      const personas = [s.alpha, twin]
      const id = personaInstanceId('retired_bot')
      const decide = () => {
        const lines: string[] = []
        const admission = decideSessionAdmission(s.alpha.working_directory, personas, {
          isPersonaUp: () => true,
          log: (line) => void lines.push(line),
          heldDirectory: oldLifeHeldDirectory,
        })
        h.lines.push(...lines)
        return { admission, lines }
      }
      // Not held yet: the matcher's ambiguity, one line of its own.
      const before = decide()
      expect(before.admission).toEqual({ kind: 'unmatched' })
      expect(before.lines).toHaveLength(1)

      hold(id, 'retired_bot', s.alpha.working_directory)

      expect(decide()).toEqual(heldOutcome(s.alpha.working_directory, [id]))
    })

    test('a held-directory query that throws refuses the session as held (fail safe), at its real path with no id, in one line naming what it threw; an up persona is not admitted', async () => {
      const s = await start()
      const failure = new Error('hold set unreadable')
      const result = admitHeld(s, s.alpha.working_directory, () => {
        throw failure
      })

      const real = realpathSync(s.alpha.working_directory)
      expect(result.admission).toEqual({ kind: 'held', directory: real, instanceIds: [] })
      expect(result.lines).toEqual([sessionHeldRefusalLine(real, [], describeThrownValue(failure))])
      expect(result.upAsked).toEqual([])
      expect(getSessionByPersona(s.alpha.key)).toBeUndefined()
    })

    test('the query is asked with the roots real path; an answer of undefined, or one naming no id, is not held, and the persona is decided as before', async () => {
      const s = await start()
      const link = join(h.dir, 'alpha-link')
      symlinkSync(s.alpha.working_directory, link)
      const asked: string[] = []
      const answers = [undefined, { directory: s.alpha.working_directory, instanceIds: [] }]
      for (const answer of answers) {
        const result = admitHeld(s, link, (path) => {
          asked.push(path)
          return answer
        })
        expect(result.admission).toEqual({ kind: 'admitted', persona: s.alpha })
        expect(result.lines).toEqual([])
      }
      expect(asked).toEqual([realpathSync(s.alpha.working_directory), realpathSync(s.alpha.working_directory)])
    })

    test('with no held-directory query given, a hold changes nothing: the decisions are as before', async () => {
      const s = await start({ breakAlpha: (a) => rmSync(a.credentials_file) })
      hold(personaInstanceId(s.alpha.key), s.alpha.key, s.alpha.working_directory)
      hold(personaInstanceId('retired_bot'), 'retired_bot', s.beta.working_directory)
      const linesBefore = h.lines.length

      expect(s.admit(s.alpha.working_directory)).toEqual({ kind: 'not-up', persona: s.alpha })
      expect(s.admit(s.beta.working_directory)).toEqual({ kind: 'admitted', persona: s.beta })
      expect(h.lines.slice(linesBefore)).toEqual([refusedLine(s.alpha, describePersonaNotUp(s.controller.state(s.alpha.key)))])
    })
  })
})

// ---------------------------------------------------------------------------
// Posting scope
// ---------------------------------------------------------------------------

describe('checkPersonaTarget', () => {
  const D = 'D0DIRECT1'
  const U = 'U0USER001'
  const W = 'W0USER002'
  /** An allowed target's kind, or the reason for its refusal. */
  type Expected = 'channel' | 'dm' | 'user' | { why: string }

  test('pins the strict channel refusal', () => {
    expect(STRICT_TARGET_REFUSAL).toBe("it is not one of the persona's channels with a non-off delivery choice in strict mode.")
  })

  function expectedCheck(persona: Persona, target: string, expected: Expected): PersonaTargetCheck {
    return typeof expected === 'string'
      ? { allowed: true, kind: expected }
      : { allowed: false, message: refusal(persona, target, expected.why) }
  }

  // Persona A (channels A_ALL and A_MENTIONS) with its DMs switch at `dms`.
  // A refusal names A and the target (the full message, so the reason is pinned too).
  test.each<[string, string, boolean, PersonaTargetAction, Expected]>([
    ['a configured `all` channel, DMs off', A_ALL, false, 'act', 'channel'],
    ['a configured `mentions` channel, DMs on', A_MENTIONS, true, 'post', 'channel'],
    ["another persona's channel, DMs on", B_CHANNEL, true, 'post', { why: WHY.channel }],
    ['an unconfigured channel, DMs off', UNCONFIGURED, false, 'post', { why: WHY.channel }],
    ['an unconfigured channel, DMs on', UNCONFIGURED, true, 'act', { why: WHY.channel }],
    ['a D… conversation, DMs on, post', D, true, 'post', 'dm'],
    ['a D… conversation, DMs on, act', D, true, 'act', 'dm'],
    ['a D… conversation, DMs off, post', D, false, 'post', { why: WHY.dmsOff }],
    ['a D… conversation, DMs off, act', D, false, 'act', { why: WHY.dmsOff }],
    ['a U… user ID, DMs on, post (open the DM first)', U, true, 'post', 'user'],
    ['a W… user ID, DMs on, post (open the DM first)', W, true, 'post', 'user'],
    ['a U… user ID, DMs off, post', U, false, 'post', { why: WHY.dmsOff }],
    ['a U… user ID, DMs on, act', U, true, 'act', { why: WHY.userId }],
    // DMs off, a user ID gets the DMs-off reason on every tool (never steered to a D… that is refused too).
    ['a W… user ID, DMs off, act', W, false, 'act', { why: WHY.dmsOff }],
    // A comma-separated user list would open a group DM; the anchored user-ID pattern refuses it.
    ['a comma-separated user list, DMs on, post', 'U0USER001,U0USER003', true, 'post', { why: WHY.channel }],
    ['a D… ID with trailing junk, DMs on', 'D0DIRECT1,C0NOPE001', true, 'act', { why: WHY.channel }],
    ['a G… group DM, DMs on', 'G0GROUP01', true, 'post', { why: WHY.channel }],
    ['a lower-case d… ID, DMs on', 'd0direct1', true, 'post', { why: WHY.channel }],
    ['an empty value, DMs on', '', true, 'post', { why: WHY.channel }],
  ])('%s', (_label, target, dms, action, expected) => {
    const persona = applyPersona(h.alpha, dms)

    const check = checkPersonaTarget(persona, target, action)

    expect(check).toEqual(expectedCheck(persona, target, expected))
  })
})

describe('tool posting scope (through the MCP server)', () => {
  test.each(TOOLS.flatMap((tool) => [A_ALL, A_MENTIONS].map((target) => [tool, target] as const)))(
    "%s to A's channel %s passes and lands on A's client only",
    async (tool, target) => {
      const session = await openPersonaSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](target))

      expect(result.isError).toBeUndefined()
      const captured = stubOf(h.alpha).calls[TOOL_CAPTURE[tool]] as Array<{ channel?: string }>
      expect(captured.map((c) => c.channel)).toEqual([target])
      expectNoMetadata(captured)
      expect(slackCallCount(stubOf(h.beta))).toBe(0)
    },
  )

  // DM targets (D…, U…, W…) are in `DM targets` below. The DMs switch does not widen the channel scope.
  test.each(
    TOOLS.flatMap((tool) =>
      [A_ALL, B_CHANNEL, UNCONFIGURED, 'G0GROUP01'].flatMap((target) => (['off', 'on'] as const).map((dms) => [tool, target, dms] as const)),
    ),
  )(
    '%s to %s with DMs %s is refused with a tool error naming persona and target, and no Slack call',
    async (tool, target, dms) => {
      applyPersona(h.alpha, dms === 'on', target === A_ALL ? { channels: [{ id: A_ALL, delivery: 'off' }] } : {})
      const session = await openPersonaSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](target))

      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toBe(refusal(h.alpha, target))
      if (tool === 'fetch_messages') {
        expect(await session.call(tool, { ...TOOL_ARGS[tool](target), thread_ts: MSG_TS, cursor: 'unused-cursor' })).toEqual(result)
      }
      expectNoSlackCall()
    },
  )

  test('reply posts carry no username or icon override', async () => {
    const session = await openPersonaSession(h.alpha)

    await session.call('reply', { reply_in: 'thread', chat_id: A_ALL, text: 'hi', thread_ts: MSG_TS })

    expect(stubOf(h.alpha).calls.postMessage).toEqual([
      { channel: A_ALL, text: 'hi', thread_ts: MSG_TS, unfurl_links: false, unfurl_media: false },
    ])
    expect(Object.keys(stubOf(h.alpha).calls.postMessage[0]!)).toEqual(
      expect.not.arrayContaining(['username', 'icon_emoji', 'icon_url']),
    )
    expectNoMetadata(stubOf(h.alpha).calls.postMessage)
  })
})

// ---------------------------------------------------------------------------
// DM targets, gated by the persona's DMs switch
// ---------------------------------------------------------------------------

describe('reply reminder tool facts', () => {
  test.each((['reply', 'react'] as const).flatMap(tool => (['success', 'Slack failure', 'target refusal', 'dry run'] as const).map(outcome => [outcome, tool] as const)))('%s: %s records its own persona before scope validation or Slack outcome', async (outcome, tool) => {
    const keys: string[] = []
    const deps = { ...h.deps, onReplyCall: async (key: string) => {
      expect(totalSlackCalls()).toBe(0)
      keys.push(key)
    } }
    if (outcome === 'Slack failure') stubOf(h.alpha).script[tool === 'reply' ? 'post' : 'reactionsAdd'].push({ kind: 'platform', error: 'not_in_channel' })
    if (outcome === 'dry run') process.env['SLACK_DRY_RUN'] = '1'
    const entry = registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer())
    const session = await openSession(entry, deps)
    const result = await session.call(tool, TOOL_ARGS[tool](outcome === 'target refusal' ? B_CHANNEL : A_ALL))
    expect(keys).toEqual([h.alpha.key])
    expect(result.isError === true).toBe(outcome === 'Slack failure' || outcome === 'target refusal')
    expect(slackCallCount(stubOf(h.beta))).toBe(0)
    if (outcome === 'target refusal' || outcome === 'dry run') expectNoSlackCall()
  })

  test('a reply waits for its durable fact before posting, while tools other than react create no reply fact', async () => {
    let release!: () => void
    let entered!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const durable = new Promise<void>(resolve => { release = resolve })
    const keys: string[] = []
    const entry = registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer())
    const session = await openSession(entry, { ...h.deps, onReplyCall: async key => { keys.push(key); entered(); await durable } })
    const replying = session.call('reply', TOOL_ARGS.reply(A_ALL))
    await started
    expectNoSlackCall()
    release()
    expect((await replying).isError).toBeUndefined()
    expect(stubOf(h.alpha).calls.postMessage).toHaveLength(1)
    await session.call('edit_message', TOOL_ARGS.edit_message(A_ALL))
    expect(keys).toEqual([h.alpha.key])
  })

  test('an unmatched or removed persona creates no reply fact', async () => {
    const keys: string[] = [], deps = { ...h.deps, onReplyCall: (key: string) => { keys.push(key) } }
    const pending = await openSession(makePendingStub(), deps)
    expect((await pending.call('reply', TOOL_ARGS.reply(A_ALL))).isError).toBe(true)
    const entry = registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer())
    const session = await openSession(entry, deps)
    h.personas.delete(h.alpha.key)
    expect((await session.call('reply', TOOL_ARGS.reply(A_ALL))).isError).toBe(true)
    expect(keys).toEqual([])
    expectNoSlackCall()
  })
})

describe('DM targets (through the MCP server)', () => {
  const D = 'D0DIRECT1'
  const U = 'U0USER001'
  const W = 'W0USER002'
  /** The persona's operator contact (`dm.contact`). */
  const OPERATOR = 'U0OPER001'
  /** The conversation a scripted `conversations.open` returns. */
  const OPENED = 'D0OPENED1'
  const ACT_TOOLS = TOOLS.filter((t) => t !== 'reply')
  const ref = () => renderPersonaRef(h.alpha.name, h.alpha.key)

  // With DMs off every D…/U…/W… target on every tool gets the DMs-off reason,
  // the operator's own contact ID included.
  test.each(TOOLS.flatMap((tool) => [D, OPERATOR, W].map((target) => [tool, target, WHY.dmsOff] as const)))(
    'DMs off, %s to %s is refused with a tool error naming persona and target, and no Slack call on any client',
    async (tool, target, why) => {
      const persona = applyPersona(h.alpha, false, { dm: { enabled: false, contact: OPERATOR } })
      expect(persona.dm).toEqual({ enabled: false, contact: OPERATOR })
      const session = await openPersonaSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](target))

      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toBe(refusal(h.alpha, target, why))
      if (tool === 'fetch_messages') {
        expect(await session.call(tool, { ...TOOL_ARGS[tool](target), thread_ts: MSG_TS, cursor: 'unused-cursor' })).toEqual(result)
      }
      expectNoSlackCall()
    },
  )

  test("DMs on, a reply in the delivered DM posts there through the persona's own client and removes its ack there", async () => {
    applyPersona(h.alpha, true)
    trackAck(h.alpha.key, D, MSG_TS)
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: D, text: 'hi', message_id: MSG_TS })

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toStartWith(`Sent 1 message(s) to ${D} [ts: `)
    expect(stubOf(h.alpha).callLog).toEqual([
      { method: 'chat.postMessage', args: { channel: D, text: 'hi', thread_ts: undefined, unfurl_links: false, unfurl_media: false } },
      { method: 'reactions.remove', args: { channel: D, timestamp: MSG_TS, name: 'eyes' } },
    ])
    expect(stubOf(h.beta).callLog).toEqual([])
  })

  // Alpha's ack is tracked on the opened conversation in both rows; only the row
  // that passes message_id removes it, there, after the post.
  test.each<[string, string, Record<string, unknown>, StubWebCall[]]>([
    [U, 'no message_id', {}, []],
    [
      W,
      'with message_id, removing the ack in the opened DM',
      { message_id: MSG_TS },
      [{ method: 'reactions.remove', args: { channel: OPENED, timestamp: MSG_TS, name: 'eyes' } }],
    ],
  ])(
    "DMs on, a reply to user %s (%s) opens the DM on the persona's own client, then posts to the returned conversation",
    async (user, _label, extraArgs, afterPost) => {
      applyPersona(h.alpha, true)
      stubOf(h.alpha).script.open.push(openedDm(OPENED))
      trackAck(h.alpha.key, OPENED, MSG_TS)
      const session = await openPersonaSession(h.alpha)

      const result = await session.call('reply', { reply_in: 'channel', chat_id: user, text: 'hello there', ...extraArgs })

      expect(result.isError).toBeUndefined()
      expect(result.content[0]!.text).toStartWith(`Sent 1 message(s) to ${OPENED} (the DM with ${user}) [ts: `)
      // The persona's own Web client's log (the one `clientFor` hands the tools).
      expect(stubOf(h.alpha).web.callLog).toEqual([
        { method: 'conversations.open', args: { users: user } },
        {
          method: 'chat.postMessage',
          args: { channel: OPENED, text: 'hello there', thread_ts: undefined, unfurl_links: false, unfurl_media: false },
        },
        ...afterPost,
      ])
      expect(stubOf(h.beta).callLog).toEqual([])
    },
  )

  test('a multi-chunk reply with a file to a user ID opens the DM once and sends every chunk there, then the file in the main conversation', async () => {
    applyPersona(h.alpha, true)
    stubOf(h.alpha).script.open.push(openedDm(OPENED))
    const file = join(h.inboxDir, 'out.txt')
    writeFileSync(file, 'data')
    const deps = depsWithReplySettings({ reply_chunk_limit: 5 })
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), deps)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: U, text: 'one\ntwo\nthree', files: [file] })

    expect(result.isError).toBeUndefined()
    const log = stubOf(h.alpha).callLog
    expect(log.map((c) => c.method)).toEqual(['conversations.open', 'chat.postMessage', 'chat.postMessage', 'chat.postMessage', 'filesUploadV2'])
    expect(stubOf(h.alpha).calls.postMessage.map((c) => [c.channel, (c as { text?: string }).text])).toEqual([[OPENED, 'one\n'], [OPENED, 'two\n'], [OPENED, 'three']])
    expect(stubOf(h.alpha).calls.filesUploadV2).toEqual([
      { channel_id: OPENED, file_uploads: [{ file, filename: 'out.txt' }] },
    ] as any)
    // Every chunk and the upload are Tool Posts.
    expectNoMetadata(stubOf(h.alpha).calls.postMessage)
    expectNoMetadata(stubOf(h.alpha).calls.filesUploadV2)
    expect(stubOf(h.beta).callLog).toEqual([])
  })

  test.each(ACT_TOOLS)("DMs on, %s on a D… conversation passes the scope check and acts there through the persona's client", async (tool) => {
    applyPersona(h.alpha, true)
    const session = await openPersonaSession(h.alpha)

    const result = await session.call(tool, TOOL_ARGS[tool](D))

    expect(result.isError).toBeUndefined()
    const captured = stubOf(h.alpha).calls[TOOL_CAPTURE[tool]] as Array<{ channel?: string }>
    expect(captured.map((c) => c.channel)).toEqual([D])
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).not.toContain('conversations.open')
    expect(stubOf(h.beta).callLog).toEqual([])
  })

  test.each(ACT_TOOLS)(
    'DMs on, %s given a user ID is refused with a tool error and no Slack call (no conversations.open)',
    async (tool) => {
      applyPersona(h.alpha, true)
      const session = await openPersonaSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](U))

      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toBe(refusal(h.alpha, U, WHY.userId))
      expectNoSlackCall()
    },
  )

  test.each<[string, WebApiOutcome[], string]>([
    [
      'missing_scope (the im:write re-install hint)',
      [{ kind: 'platform', error: 'missing_scope' }],
      " (missing_scope). The persona's Slack app lacks the im:write scope; add it and re-install the app.",
    ],
    ['user_not_found', [{ kind: 'platform', error: 'user_not_found' }], ' (user_not_found).'],
    ['an answer with no conversation ID', [{ kind: 'ok', result: { channel: { id: '' } } }], ' (Slack returned no conversation ID).'],
  ])('DMs on, a reply to a user ID whose conversations.open fails with %s → tool error, nothing posted, token-safe', async (_label, open, tail) => {
    applyPersona(h.alpha, true)
    stubOf(h.alpha).script.open.push(...open)
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: U, text: 'hello' })

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(`Tool "reply" failed for persona ${ref()}: could not open a DM with "${U}"${tail}`)
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['conversations.open'])
    expect(stubOf(h.beta).callLog).toEqual([])
    assertNoLeak({ result, lines: h.lines })
  })

  test('DMs on, a reply to a user ID whose post fails after the open → tool error naming the user and the opened conversation, no retry, token-safe', async () => {
    applyPersona(h.alpha, true)
    stubOf(h.alpha).script.open.push(openedDm(OPENED))
    stubOf(h.alpha).script.post.push({ kind: 'platform', error: 'not_in_channel' })
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', TOOL_ARGS.reply(U))

    const failedFor = `Tool "reply" failed for persona ${ref()} on DM target "${U}" (conversation ${OPENED})`
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(`${failedFor}: the tool call failed (not_in_channel).`)
    expect(h.lines.filter((l) => l.startsWith(`[slack] ${failedFor}: `))).toHaveLength(1)
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['conversations.open', 'chat.postMessage'])
    expect(stubOf(h.beta).callLog).toEqual([])
    assertNoLeak({ result, lines: h.lines })
  })

  test('DMs on, a reply to a user ID with a refused file (state directory, outside the inbox) → tool error before any Slack call (no conversations.open)', async () => {
    applyPersona(h.alpha, true)
    const file = join(h.stateDir, 'state.json')
    writeFileSync(file, '{}')
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: U, text: 'hello', files: [file] })

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(
      `Blocked: cannot send files from state directory (${h.stateDir}). Only files in inbox/ are sendable.`,
    )
    expectNoSlackCall()
  })

  test('DMs on, two replies to the same user open the DM twice (no cache) and post each time to the opened conversation', async () => {
    applyPersona(h.alpha, true)
    const session = await openPersonaSession(h.alpha)

    const first = await session.call('reply', TOOL_ARGS.reply(U))
    const second = await session.call('reply', TOOL_ARGS.reply(U))

    expect([first.isError, second.isError]).toEqual([undefined, undefined])
    expect(stubOf(h.alpha).callLog.map((c) => [c.method, c.args])).toEqual([
      ['conversations.open', { users: U }],
      ['chat.postMessage', expect.objectContaining({ channel: stubOpenedDmId(U) })],
      ['conversations.open', { users: U }],
      ['chat.postMessage', expect.objectContaining({ channel: stubOpenedDmId(U) })],
    ])
  })

  test('DMs on, a D… conversation Slack refuses (channel_not_found) → tool error naming the DM target, with no open fallback or retry', async () => {
    applyPersona(h.alpha, true)
    stubOf(h.alpha).script.post.push({ kind: 'platform', error: 'channel_not_found' })
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', TOOL_ARGS.reply(D))

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(
      `Tool "reply" failed for persona ${ref()} on DM target "${D}": the tool call failed (channel_not_found).`,
    )
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['chat.postMessage'])
    assertNoLeak({ result, lines: h.lines })
  })

  test('(registry leg): a zero-channel persona with DMs on answers its DM in place and is refused on any channel', async () => {
    const persona = applyPersona(h.alpha, true, { channels: [], permission_prompts: 'dm', dm: { enabled: true, contact: OPERATOR } })
    expect(persona.dm).toEqual({ enabled: true, contact: OPERATOR })
    const session = await openPersonaSession(h.alpha)

    const inDm = await session.call('reply', TOOL_ARGS.reply(D))
    const refused = await Promise.all([A_ALL, B_CHANNEL].map((c) => session.call('reply', TOOL_ARGS.reply(c))))

    expect(inDm.isError).toBeUndefined()
    expect(refused.map((r) => [r.isError, r.content[0]!.text])).toEqual([
      [true, refusal(h.alpha, A_ALL)],
      [true, refusal(h.alpha, B_CHANNEL)],
    ])
    expect(stubOf(h.alpha).callLog.map((c) => [c.method, (c.args as { channel?: string }).channel])).toEqual([['chat.postMessage', D]])
    expect(stubOf(h.beta).callLog).toEqual([])
  })

  test("dm.enabled is read at call time: turning A's DMs off between two replies to the same user refuses the second", async () => {
    applyPersona(h.alpha, true)
    const session = await openPersonaSession(h.alpha)
    const first = await session.call('reply', TOOL_ARGS.reply(U))

    applyPersona(h.alpha, false)
    const second = await session.call('reply', TOOL_ARGS.reply(U))

    expect(first.isError).toBeUndefined()
    expect(second.isError).toBe(true)
    expect(second.content[0]!.text).toBe(refusal(h.alpha, U, WHY.dmsOff))
    expect(stubOf(h.alpha).callLog.map((c) => [c.method, (c.args as { channel?: string }).channel])).toEqual([
      ['conversations.open', undefined],
      ['chat.postMessage', stubOpenedDmId(U)],
    ])
  })
})

describe('dry run (SLACK_DRY_RUN=1)', () => {
  beforeEach(() => {
    process.env['SLACK_DRY_RUN'] = '1'
  })

  test.each(TOOLS)('%s to a configured channel returns the dry-run result with no Slack call', async (tool) => {
    const session = await openPersonaSession(h.alpha)

    const result = await session.call(tool, TOOL_ARGS[tool](A_ALL))

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toStartWith('[dry-run]')
    expect(totalSlackCalls()).toBe(0)
  })

  test.each(['D0DIRECT1', 'U0USER001'])('DMs off, a reply to %s is still refused (scope runs before dry run)', async (target) => {
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', TOOL_ARGS.reply(target))

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(refusal(h.alpha, target, WHY.dmsOff))
    expectNoSlackCall()
  })

  test.each([
    ['D0DIRECT1', '[dry-run] Would send message to D0DIRECT1'],
    ['U0USER001', '[dry-run] Would open a DM with U0USER001 and send message there'],
  ])('DMs on, a reply to %s returns the dry-run result and makes no Slack call (no conversations.open)', async (target, text) => {
    applyPersona(h.alpha, true)
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', TOOL_ARGS.reply(target))

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toBe(text)
    expectNoSlackCall()
  })

  test.each(TOOLS.flatMap(tool => [UNCONFIGURED, A_ALL].map(target => [tool, target] as const)))('%s to absent/off channel %s is still refused (scope runs before dry run)', async (tool, target) => {
    if (target === A_ALL) applyPersona(h.alpha, false, { channels: [{ id: A_ALL, delivery: 'off' }] })
    const session = await openPersonaSession(h.alpha)

    const result = await session.call(tool, TOOL_ARGS[tool](target))

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(refusal(h.alpha, target))
    expectNoSlackCall()
  })
})

// ---------------------------------------------------------------------------
// Posting scope per channel mode
//
// The mode comes through the harness's mode seam: `h.modeDeps` reads `h.mode`
// at each call. The target-refusal describes above open their sessions on `h.deps`,
// which binds no reader, and make three-argument `checkPersonaTarget` calls:
// they stay the proof for an absent mode.
// ---------------------------------------------------------------------------

const DM_CONV = 'D0DIRECT1'
const USER_U = 'U0USER001'
const USER_W = 'W0USER002'
const GROUP_DM = 'G0GROUP01'
const MALFORMED_ID = 'X0NOTANID'
/** The conversation a scripted `conversations.open` returns. */
const OPENED_DM = 'D0OPENED1'

/** An allowed target's kind, or the reason for its refusal. */
type ScopeExpected = 'channel' | 'dm' | 'user' | { why: string }

/** One target of the per-mode table, with its outcome for each DMs setting and action. */
interface ScopeRow {
  label: string
  target: string
  expected: (dms: boolean, action: PersonaTargetAction) => ScopeExpected
  /** A DM target (`D…` or a user ID): its outcome is the strict-mode one in open mode too. */
  dmTarget?: boolean
}

/** A `D…` conversation's outcome, the same in both modes. */
const dmConversationOutcome = (dms: boolean): ScopeExpected => (dms ? 'dm' : { why: WHY.dmsOff })

/** A user ID's outcome, the same in both modes. */
const userIdOutcome = (dms: boolean, action: PersonaTargetAction): ScopeExpected =>
  !dms ? { why: WHY.dmsOff } : action === 'post' ? 'user' : { why: WHY.userId }

const notListed = (): ScopeExpected => ({ why: WHY.channel })
const neitherChannelNorDm = (): ScopeExpected => ({ why: FUNGIBLE_TARGET_REFUSAL })
const anyChannel = (): ScopeExpected => 'channel'

/** six targets, decided by Alpha Bot's listed channels in strict mode. */
const STRICT_SCOPE_ROWS: readonly ScopeRow[] = [
  { label: 'a listed channel', target: A_ALL, expected: anyChannel },
  { label: 'an unlisted C… channel', target: UNCONFIGURED, expected: notListed },
  { label: 'a G… ID', target: GROUP_DM, expected: notListed },
  { label: 'a malformed ID', target: MALFORMED_ID, expected: notListed },
  { label: 'a D… conversation', target: DM_CONV, expected: dmConversationOutcome, dmTarget: true },
  { label: 'a U… user ID', target: USER_U, expected: userIdOutcome, dmTarget: true },
]

/** Targets open mode refuses as neither a channel ID nor an allowed DM target. */
const OPEN_OTHER_TARGETS: ReadonlyArray<readonly [label: string, target: string]> = [
  ['a malformed ID', MALFORMED_ID],
  ['an empty value', ''],
  ['a lower-case ID', 'c0nope001'],
  ['a comma-separated list', `${UNCONFIGURED},${B_CHANNEL}`],
  ['a D… ID with trailing text', `${DM_CONV},${UNCONFIGURED}`],
]

/** six targets plus a `W…` user ID and the other refused shapes, in open mode. */
const OPEN_SCOPE_ROWS: readonly ScopeRow[] = [
  { label: 'a listed channel', target: A_ALL, expected: anyChannel },
  { label: 'an unlisted C… channel', target: UNCONFIGURED, expected: anyChannel },
  { label: 'a G… ID', target: GROUP_DM, expected: anyChannel },
  { label: 'a D… conversation', target: DM_CONV, expected: dmConversationOutcome, dmTarget: true },
  { label: 'a U… user ID', target: USER_U, expected: userIdOutcome, dmTarget: true },
  { label: 'a W… user ID', target: USER_W, expected: userIdOutcome, dmTarget: true },
  ...OPEN_OTHER_TARGETS.map(([label, target]): ScopeRow => ({ label, target, expected: neitherChannelNorDm })),
]

/** Each row × DMs off and on × `post` and `act`, in `mode`. */
function scopeCases(mode: ChannelMode, rows: readonly ScopeRow[]) {
  return rows.flatMap((row) =>
    [false, true].flatMap((dms) =>
      (['post', 'act'] as const).map((action) => ({ ...row, mode, dms, dmsLabel: dms ? 'on' : 'off', action })),
    ),
  )
}

/** The check `checkPersonaTarget` gives `persona` for `target` when the expected outcome is `expected`. */
function scopeCheck(persona: Persona, target: string, expected: ScopeExpected): PersonaTargetCheck {
  return typeof expected === 'string'
    ? { allowed: true, kind: expected }
    : { allowed: false, message: refusal(persona, target, expected.why) }
}

// the table over mode × target × dm.enabled ×
// action. Alpha Bot lists A_ALL and A_MENTIONS in both modes, so an open-mode
// row's outcome shows the persona's list is not what decides there. Every
// refusal is checked by its full message.
describe('checkPersonaTarget per channel mode', () => {
  test.each([...scopeCases('strict', STRICT_SCOPE_ROWS), ...scopeCases('open', OPEN_SCOPE_ROWS)])(
    '$mode: $label, DMs $dmsLabel, $action',
    ({ mode, target, dms, action, expected, dmTarget }) => {
      const persona = applyPersona(h.alpha, dms)

      const check = checkPersonaTarget(persona, target, action, mode)

      expect(check).toEqual(scopeCheck(persona, target, expected(dms, action)))
      if (dmTarget && mode === 'open') expect(check).toEqual(checkPersonaTarget(persona, target, action, 'strict'))
    },
  )

  // gives the open-mode refusal's content, not its text: it says
  // the target is neither a channel ID nor an allowed DM target. `refusal`
  // pins the persona and the target around it.
  test('the open-mode refusal says the target is neither a channel ID nor an allowed DM target', () => {
    expect(FUNGIBLE_TARGET_REFUSAL).toContain('neither a channel ID')
    expect(FUNGIBLE_TARGET_REFUSAL).toContain('nor an allowed DM target')
  })
})

// the five Slack tools of an open-mode
// persona, through the MCP server.
describe('tool posting scope in open mode (through the MCP server)', () => {
  const ACT_TOOLS = TOOLS.filter((t) => t !== 'reply')

  beforeEach(() => {
    h.mode = 'open'
  })

  test.each(TOOLS.flatMap((tool) => [UNCONFIGURED, GROUP_DM].map((target) => [tool, target] as const)))(
    "%s to the unlisted %s passes and lands on the persona's own client only",
    async (tool, target) => {
      applyOpenAlpha(false)
      const session = await openModeSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](target))

      expect(result.isError).toBeUndefined()
      const captured = stubOf(h.alpha).calls[TOOL_CAPTURE[tool]] as Array<{ channel?: string }>
      expect(captured.map((c) => c.channel)).toEqual([target])
      expect(stubOf(h.alpha).callLog).toHaveLength(1)
      expect(stubOf(h.beta).callLog).toEqual([])
    },
  )

  test.each([
    ...TOOLS.flatMap((tool) =>
      OPEN_OTHER_TARGETS.map(([label, target]) => ({ tool, label, target, dms: true, why: FUNGIBLE_TARGET_REFUSAL as string })),
    ),
    ...TOOLS.flatMap((tool) => [
      { tool, label: 'a D… conversation, DMs off', target: DM_CONV, dms: false, why: WHY.dmsOff as string },
      { tool, label: 'a U… user ID, DMs off', target: USER_U, dms: false, why: WHY.dmsOff as string },
    ]),
    ...ACT_TOOLS.map((tool) => ({ tool, label: 'a W… user ID, DMs on', target: USER_W, dms: true, why: WHY.userId as string })),
  ])('$tool to $label is refused with a tool error naming persona and target, and no Slack call on any stub', async ({ tool, target, dms, why }) => {
    const persona = applyOpenAlpha(dms)
    const session = await openModeSession(h.alpha)

    const result = await session.call(tool, TOOL_ARGS[tool](target))

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(refusal(persona, target, why))
    expectNoSlackCall()
  })

  test("a reply to a user ID with DMs on opens the DM on the persona's own client, then posts to the opened conversation", async () => {
    applyOpenAlpha(true)
    stubOf(h.alpha).script.open.push(openedDm(OPENED_DM))
    const session = await openModeSession(h.alpha)

    const result = await session.call('reply', TOOL_ARGS.reply(USER_U))

    expect(result.isError).toBeUndefined()
    expect(stubOf(h.alpha).callLog).toEqual([
      { method: 'conversations.open', args: { users: USER_U } },
      { method: 'chat.postMessage', args: expect.objectContaining({ channel: OPENED_DM }) },
    ])
    expect(stubOf(h.beta).callLog).toEqual([])
  })
})

// the mode is read at each call, with
// the persona, and an absent reader is strict mode.
describe('the channel mode at each call', () => {
  test('flipping the mode between calls to the same unlisted channel flips the outcome', async () => {
    const session = await openModeSession(h.alpha)
    const outcomes: Array<[boolean | undefined, string]> = []
    for (const mode of ['strict', 'open', 'strict'] as const) {
      h.mode = mode
      const result = await session.call('reply', TOOL_ARGS.reply(UNCONFIGURED))
      outcomes.push([result.isError, result.isError ? result.content[0]!.text : ''])
    }

    expect(outcomes).toEqual([
      [true, refusal(h.alpha, UNCONFIGURED)],
      [undefined, ''],
      [true, refusal(h.alpha, UNCONFIGURED)],
    ])
    expect(stubOf(h.alpha).calls.postMessage.map((c) => c.channel)).toEqual([UNCONFIGURED])
  })

  test('a deps object with no mode reader decides as strict mode, even for a persona in the open-mode fixture shape', async () => {
    const persona = applyOpenAlpha(true)
    h.mode = 'open'
    expect(h.deps.getChannelMode).toBeUndefined()
    const session = await openPersonaSession(h.alpha)

    const results = []
    for (const target of [UNCONFIGURED, A_ALL, MALFORMED_ID]) results.push(await session.call('reply', TOOL_ARGS.reply(target)))

    expect(results.map((r) => [r.isError, r.content[0]!.text])).toEqual([
      [true, refusal(persona, UNCONFIGURED, WHY.channel)],
      [true, refusal(persona, A_ALL, WHY.channel)],
      [true, refusal(persona, MALFORMED_ID, WHY.channel)],
    ])
    expectNoSlackCall()
  })
})

// the scope check runs before the dry-run
// branch in open mode too.
describe('dry run in open mode (SLACK_DRY_RUN=1)', () => {
  beforeEach(() => {
    process.env['SLACK_DRY_RUN'] = '1'
    h.mode = 'open'
  })

  test.each(TOOLS)('%s to an unlisted channel returns the dry-run result with no Slack call', async (tool) => {
    applyOpenAlpha(false)
    const session = await openModeSession(h.alpha)

    const result = await session.call(tool, TOOL_ARGS[tool](UNCONFIGURED))

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toStartWith('[dry-run]')
    expectNoSlackCall()
  })

  test.each(TOOLS.flatMap((tool) => OPEN_OTHER_TARGETS.map(([label, target]) => [tool, label, target] as const)))(
    '%s to %s gets the open-mode refusal, not the dry-run result, and no Slack call',
    async (tool, _label, target) => {
      const persona = applyOpenAlpha(true)
      const session = await openModeSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](target))

      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toBe(refusal(persona, target, FUNGIBLE_TARGET_REFUSAL))
      expectNoSlackCall()
    },
  )
})

describe('shared configuration on the outbound path', () => {
  test.each(['strict', 'open'] as const)('%s loads the same valid list and rejects malformed shared values', mode => {
    const home = join(h.dir, 'home')
    mkdirSync(home, { recursive: true })
    const clean = makePersona({ name: h.alpha.name }, h.dir)
    const load = (label: string, persona: unknown) => {
      const dir = join(h.dir, mode + label)
      mkdirSync(dir)
      return loadPersonaConfig(writeConfigFile(dir, { channel_mode: mode, personas: [persona] }), home)
    }
    const resolved = load('valid', clean).personas[0]!
    expect(resolved.channels).toEqual(clean.channels!)
    expect(resolved.permission_prompts).toBe(clean.permission_prompts!)
    for (const [label, change] of [
      ['channels', { channels: [{ id: A_ALL, delivery: 'sometimes' }] }],
      ['destination', { permission_prompts: 42 }],
      ['removed', { invited: { permission_prompts: 'dm' } }],
    ] as const) expect(() => load(label, { ...clean, ...change })).toThrow()
  })

  test('open mode permits an unlisted valid channel without permitting malformed or disabled DM targets', async () => {
    const persona = applyOpenAlpha(false)
    h.mode = 'open'
    const session = await openModeSession(persona)
    const allowed = await session.call('reply', TOOL_ARGS.reply(UNCONFIGURED))
    expect(allowed.isError).toBeUndefined()
    for (const target of [DM_CONV, MALFORMED_ID]) {
      const before = stubOf(persona).calls.postMessage.length
      expect((await session.call('reply', TOOL_ARGS.reply(target))).isError).toBe(true)
      expect(stubOf(persona).calls.postMessage).toHaveLength(before)
    }
    h.mode = 'strict'
    const strict = await session.call('reply', TOOL_ARGS.reply(UNCONFIGURED))
    expect(strict.isError).toBe(true)
    expect(strict.content[0]!.text).toContain(UNCONFIGURED)
  })
})

// ---------------------------------------------------------------------------
// Call-time resolution and refusals
// ---------------------------------------------------------------------------

describe('call-time resolution', () => {
  test.each(TOOLS.flatMap(tool => (['strict', 'open'] as const).map(mode => [tool, mode] as const)))(
    '%s in %s mode observes an affected-only unsynced choice through the same MCP session', async (tool, mode) => {
      const input = { channel_mode: mode, personas: [h.alpha, h.beta].map(p => ({
        name: p.name, credentials_file: p.credentials_file, working_directory: p.working_directory,
        channels: p.channels, permission_prompts: p.permission_prompts, dm: p.dm, agent_delivery: p.agent_delivery,
      })) }
      const authority = makeSharedAuthority(h.stateDir, input, { write: (path, bytes) => {
        durableWriteFileSync(path, bytes)
        throw new DurableWriteUnsyncedError(path, { code: 'EIO' })
      } })
      const choices = createChannelDeliveryStore(authority)
      h.mode = mode
      const deps = { ...h.modeDeps, getChannelDelivery: () => choices }
      const entry = registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer())
      entry.personaIncarnation = authority.incarnation(h.alpha.key)
      const session = await openSession(entry, deps)
      expect((await session.call(tool, TOOL_ARGS[tool](A_ALL))).isError).toBeUndefined()
      const callsBefore = totalSlackCalls(), fetchesBefore = h.fetches.length
      expect(_assignFixture(authority, h.alpha.key, authority.incarnation(h.alpha.key)!, A_ALL, 'off', authority.revision, fixtureThreadHybridSince(authority.snapshot())).kind).toBe('unresolved')
      expect(choices.readableFor(h.alpha.key, A_ALL)).toBe(false)
      expect(choices.readableFor(h.alpha.key, A_MENTIONS)).toBe(true)
      expect(choices.readableFor(h.beta.key, B_CHANNEL)).toBe(true)
      for (const dryRun of [false, true]) {
        if (dryRun) process.env['SLACK_DRY_RUN'] = '1'
        const result = await session.call(tool, TOOL_ARGS[tool](A_ALL))
        if (mode === 'strict') {
          expect(result.isError).toBe(true)
          expect(result.content[0]!.text).toBe(CHANNEL_TARGET_STATE_UNRESOLVED)
          if (tool === 'fetch_messages') {
            expect(await session.call(tool, { channel: A_ALL, thread_ts: MSG_TS, cursor: 'unused-cursor' })).toEqual(result)
          }
          expect(totalSlackCalls()).toBe(callsBefore); expect(h.fetches).toHaveLength(fetchesBefore)
        } else {
          expect(result.isError).toBeUndefined()
          if (dryRun) expect(result.content[0]!.text).toStartWith('[dry-run]')
        }
      }
      delete process.env['SLACK_DRY_RUN']
      // Unchanged choice and sibling remain usable despite the same uncertain
      // authority revision. This also guards against a global outage shortcut.
      expect((await session.call(tool, TOOL_ARGS[tool](A_MENTIONS))).isError).toBeUndefined()
      const siblingEntry = registerSession(h.beta.working_directory, h.beta.key, makeTransport(), makeServer())
      siblingEntry.personaIncarnation = authority.incarnation(h.beta.key)
      const sibling = await openSession(siblingEntry, deps)
      expect((await sibling.call(tool, TOOL_ARGS[tool](B_CHANNEL))).isError).toBeUndefined()
      expect(stubOf(h.beta).calls[TOOL_CAPTURE[tool]]).toHaveLength(1)
    },
  )

  test("swapping A's client between calls sends the second call through the new client", async () => {
    const session = await openPersonaSession(h.alpha)
    const first = stubOf(h.alpha)
    await session.call('reply', TOOL_ARGS.reply(A_ALL))

    const replacement = makeStubSlack({ token: fakeToken(BOT_TOKEN_PREFIX, 'alpha-2') })
    h.clients.set(h.alpha.key, replacement)
    await session.call('reply', TOOL_ARGS.reply(A_ALL))

    expect(first.calls.postMessage).toHaveLength(1)
    expect(replacement.calls.postMessage).toHaveLength(1)
  })

  test("changing A's channel list between calls to the same target changes the outcome", async () => {
    const session = await openPersonaSession(h.alpha)
    expect((await session.call('reply', TOOL_ARGS.reply(A_MENTIONS))).isError).toBeUndefined()

    h.personas.set(h.alpha.key, { ...h.alpha, channels: [{ id: A_ALL, delivery: 'all' }] })
    const second = await session.call('reply', TOOL_ARGS.reply(A_MENTIONS))

    expect(second.isError).toBe(true)
    expect(second.content[0]!.text).toBe(refusal(h.alpha, A_MENTIONS))
    expect(stubOf(h.alpha).calls.postMessage).toHaveLength(1)
  })

  test.each<[string, () => void, (p: Persona) => string]>([
    [
      'the persona lookup no longer returns the key',
      () => h.personas.delete(h.alpha.key),
      (p) => `Tool "reply" refused: persona key=${p.key} is not an applied persona.`,
    ],
    [
      'clientFor returns nothing for the persona',
      () => h.clients.delete(h.alpha.key),
      (p) => `Tool "reply" refused: the Slack client for persona ${renderPersonaRef(p.name, p.key)} is not available.`,
    ],
  ])('%s → tool error and no Slack call', async (_label, breakIt, message) => {
    const alphaStub = stubOf(h.alpha)
    const session = await openPersonaSession(h.alpha)
    breakIt()

    const result = await session.call('reply', TOOL_ARGS.reply(A_ALL))

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(message(h.alpha))
    expect(slackCallCount(alphaStub) + totalSlackCalls()).toBe(0)
  })

  test('download_attachment with no bot token on the client → tool error and no Slack call', async () => {
    h.clients.set(h.alpha.key, makeStubSlack({ token: '' }))
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('download_attachment', TOOL_ARGS.download_attachment(A_ALL))

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(
      `Tool "download_attachment" refused: the Slack bot token for persona ${renderPersonaRef(h.alpha.name, h.alpha.key)} is not available.`,
    )
    expect(totalSlackCalls()).toBe(0)
  })
})

describe('Slack call failures', () => {
  test.each<[ToolName, 'post' | 'history' | 'replies', { kind: 'platform'; error: string } | { kind: 'network' }, string]>([
    ['reply', 'post', { kind: 'platform', error: 'not_in_channel' }, ' (not_in_channel)'],
    ['reply', 'post', { kind: 'network' }, ''],
    ['fetch_messages', 'history', { kind: 'platform', error: 'channel_not_found' }, ' (channel_not_found)'],
    ['download_attachment', 'replies', { kind: 'platform', error: 'missing_scope' }, ' (missing_scope)'],
  ])('%s with a failing %s (%o) → token-safe tool error', async (tool, queue, outcome, reason) => {
    stubOf(h.alpha).script[queue].push(outcome)
    const session = await openPersonaSession(h.alpha)

    const result = await session.call(tool, TOOL_ARGS[tool](A_ALL))

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(
      tool === 'reply' && outcome.kind === 'network'
        ? `Tool "reply" stopped because the Slack outcome is unknown: text part 1 of 1 may already be in Slack. Confirmed: 0 of 1 message(s) to ${A_ALL}. No remaining parts were sent. Check with fetch_messages before resending.`
        : `Tool "${tool}" failed for persona ${renderPersonaRef(h.alpha.name, h.alpha.key)}: the tool call failed${reason}.`,
    )
    assertNoLeak({ result, lines: h.lines })
  })
})

// in open mode Slack enforces membership, so
// its refusal of a call on a channel target reaches the persona as a tool
// error naming the tool, the persona, the channel and Slack's code, built by
// `slackRefusalToolErrorText`. DM targets in either mode, and strict
// mode, keep the strict-mode text (pinned by "Slack call failures" and "DM targets"
// above, whose sessions bind no mode reader). Every scripted failure carries
// the leak marker (Alpha's stub is built with it).
describe("Slack's refusals as tool errors in open mode", () => {
  /** The stub's script queue each tool's one Slack call takes. */
  const TOOL_QUEUE: Record<ToolName, keyof StubSlackScript> = {
    reply: 'post',
    react: 'reactionsAdd',
    edit_message: 'update',
    fetch_messages: 'history',
    download_attachment: 'replies',
  }
  const CODES = ['not_in_channel', 'channel_not_found'] as const

  /** The error the Slack library throws for `outcome`, from a throwaway stub carrying the leak marker. */
  async function libraryError(outcome: WebApiOutcome): Promise<Error & { original?: { code?: string } }> {
    const probe = makeStubSlack({ token: fakeToken(BOT_TOKEN_PREFIX, 'probe'), leakMarker: LEAK_SENTINEL, post: [outcome] })
    return probe.web.chat.postMessage({ channel: UNCONFIGURED, text: 'probe' }).then(
      () => {
        throw new Error('the probe call was expected to fail')
      },
      (err: unknown) => err as Error,
    )
  }

  /** The library's own message text, before the leak marker's suffix. */
  function libraryText(err: Error): string {
    const cut = err.message.indexOf(' (')
    return cut === -1 ? err.message : err.message.slice(0, cut)
  }

  /** The `[slack]` lines naming `channel`; each must hold the thrown message only redacted. */
  function linesNaming(channel: string): string[] {
    return h.lines.filter((l) => l.startsWith('[slack] ') && l.includes(JSON.stringify(channel)))
  }

  beforeEach(() => {
    h.mode = 'open'
  })

  test.each(TOOLS.flatMap((tool) => CODES.map((code) => [tool, code] as const)))(
    '%s on an unlisted channel Slack refuses with %s → the builder\'s tool error naming the persona, the channel and the code; token-safe',
    async (tool, code) => {
      const persona = applyOpenAlpha(false)
      const outcome: WebApiOutcome = { kind: 'platform', error: code }
      stubOf(h.alpha).script[TOOL_QUEUE[tool]].push(outcome)
      const session = await openModeSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](UNCONFIGURED))

      const text = result.content[0]!.text
      expect(result.isError).toBe(true)
      expect(text).toBe(slackRefusalToolErrorText(tool, persona, UNCONFIGURED, code))
      for (const element of [renderPersonaRef(persona.name, persona.key), UNCONFIGURED, code]) expect(text).toContain(element)
      expect(text).not.toContain(libraryText(await libraryError(outcome)))
      expect(stubOf(h.alpha).callLog).toHaveLength(1)
      expect(stubOf(h.beta).callLog).toEqual([])
      const logged = linesNaming(UNCONFIGURED)
      expect(logged).toHaveLength(1)
      expect(logged[0]).toContain(code)
      expect(logged[0]).toContain(REDACTED_SENTINEL_TAIL)
      assertNoLeak({ result, lines: h.lines })
    },
  )

  test.each(TOOLS)(
    '%s on an unlisted channel whose call fails with no platform code (network) → the builder\'s no-code form, naming the persona and the channel and no code',
    async (tool) => {
      const persona = applyOpenAlpha(false)
      const outcome: WebApiOutcome = { kind: 'network' }
      stubOf(h.alpha).script[TOOL_QUEUE[tool]].push(outcome)
      const session = await openModeSession(h.alpha)

      const result = await session.call(tool, TOOL_ARGS[tool](UNCONFIGURED))

      const text = result.content[0]!.text
      const thrown = await libraryError(outcome)
      expect(result.isError).toBe(true)
      if (tool === 'reply') {
        expect(result).toEqual({ isError: true, content: [{ type: 'text', text:
          `Tool "reply" stopped because the Slack outcome is unknown: text part 1 of 1 may already be in Slack. Confirmed: 0 of 1 message(s) to ${UNCONFIGURED}. No remaining parts were sent. Check with fetch_messages before resending.` }] })
        expect(stubOf(h.alpha).calls.postMessage).toHaveLength(1)
        expect(stubOf(h.beta).callLog).toEqual([])
        assertNoLeak({ result, lines: h.lines })
        return
      }
      expect(text).toBe(slackRefusalToolErrorText(tool, persona, UNCONFIGURED, undefined))
      for (const element of [renderPersonaRef(persona.name, persona.key), UNCONFIGURED]) expect(text).toContain(element)
      expect(text).not.toContain(libraryText(thrown))
      expect(thrown.original?.code).toBeString()
      expect(text).not.toContain(thrown.original!.code!)
      const logged = linesNaming(UNCONFIGURED)
      expect(logged).toHaveLength(1)
      // The safe head of the thrown value's description: its type and the library's code.
      const safeHead = describeThrownValue(thrown).split(' message=')[0]!
      const libraryCode = (thrown as { code?: unknown }).code
      expect(libraryCode).toBeString()
      expect(safeHead).toStartWith(thrown.constructor.name)
      expect(safeHead).toContain(`code=${libraryCode}`)
      expect(logged[0]).toContain(safeHead)
      expect(logged[0]).toContain(REDACTED_SENTINEL_TAIL)
      assertNoLeak({ result, lines: h.lines })
    },
  )

  /**
   * A reply to `target` from Alpha's session over `deps`, with `open` and a
   * failing post scripted on its stub: its result and the lead (up to the
   * thrown value's description) of each `[slack]` line it logged.
   */
  async function failedReply(deps: SessionToolDeps, target: string, open: WebApiOutcome[]) {
    stubOf(h.alpha).script.open.push(...open)
    stubOf(h.alpha).script.post.push({ kind: 'platform', error: 'not_in_channel' })
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), deps)
    const linesBefore = h.lines.length
    const result = await session.call('reply', TOOL_ARGS.reply(target))
    const leads = h.lines
      .slice(linesBefore)
      .filter((l) => l.startsWith('[slack] '))
      .map((l) => l.slice(0, l.indexOf(': ')))
    return { result, leads }
  }

  test.each<[string, string, WebApiOutcome[]]>([
    ['a user ID whose post fails after the open', USER_U, [openedDm(OPENED_DM)]],
    ['a D… conversation', DM_CONV, []],
  ])('a reply to %s fails with the DM failure text a session with no mode reader gets', async (_label, target, open) => {
    const persona = applyOpenAlpha(true)

    const unbound = await failedReply(h.deps, target, open)
    const openResult = await failedReply(h.modeDeps, target, open)

    expect(openResult.result.isError).toBe(true)
    expect(openResult.leads).toHaveLength(1)
    expect(openResult).toEqual(unbound)
    expect(openResult.result.content[0]!.text).not.toBe(slackRefusalToolErrorText('reply', persona, target, 'not_in_channel'))
    expect(openResult.result.content[0]!.text).toContain(JSON.stringify(target))
    assertNoLeak({ unbound, openResult })
  })

  test.each(TOOLS)(
    "strict mode with the reader bound: %s on a listed channel Slack refuses keeps the text a session with no mode reader gets",
    async (tool) => {
      h.mode = 'strict'
      const run = async (deps: SessionToolDeps) => {
        stubOf(h.alpha).script[TOOL_QUEUE[tool]].push({ kind: 'platform', error: 'not_in_channel' })
        const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), deps)
        return session.call(tool, TOOL_ARGS[tool](A_ALL))
      }

      const unbound = await run(h.deps)
      const bound = await run(h.modeDeps)

      expect(bound.isError).toBe(true)
      expect(bound).toEqual(unbound)
      expect(bound.content[0]!.text).not.toBe(slackRefusalToolErrorText(tool, h.alpha, A_ALL, 'not_in_channel'))
      assertNoLeak({ unbound, bound })
    },
  )
})

// ---------------------------------------------------------------------------
// download_attachment: the bearer token goes only to https://files.slack.com
// ---------------------------------------------------------------------------

describe('isSlackHostedFileUrl', () => {
  test.each<[string, unknown, boolean]>([
    ['an https files.slack.com URL', 'https://files.slack.com/files-pri/T0-F0/a.txt', true],
    ['one with a query string', 'https://files.slack.com/files-pri/T0-F0/a.txt?pub_secret=x', true],
    ['an upper-case host', 'https://FILES.SLACK.COM/a.txt', true],
    ['the explicit default port', 'https://files.slack.com:443/a.txt', true],
    ['http:', 'http://files.slack.com/a.txt', false],
    ['a lookalike host (suffix)', 'https://files.slack.com.evil.example/a.txt', false],
    ['a lookalike host (prefix)', 'https://evilfiles.slack.com/a.txt', false],
    ['another Slack host', 'https://slack.com/a.txt', false],
    ['a third-party host naming files.slack.com in its path', 'https://evil.example/files.slack.com/a.txt', false],
    ['a non-default port', 'https://files.slack.com:8443/a.txt', false],
    ['userinfo (user and password)', 'https://u:p@files.slack.com/a.txt', false],
    ['userinfo (user only)', 'https://u@files.slack.com/a.txt', false],
    ['no scheme (unparseable)', 'files.slack.com/a.txt', false],
    ['free text (unparseable)', 'not a url', false],
    ['an empty string', '', false],
    ['undefined', undefined, false],
    ['null', null, false],
    ['a number', 42, false],
    ['a URL object', new URL('https://files.slack.com/a.txt'), false],
  ])('%s → %p', (_label, url, expected) => {
    expect(isSlackHostedFileUrl(url)).toBe(expected)
  })
})

describe('download_attachment', () => {
  const FILES = 'https://files.slack.com'
  /** A query string on every fixture URL; it must never reach a result or a log. */
  const QUERY = `?pub_secret=${LEAK_SENTINEL}`

  const outPath = (name: string) => join(h.inboxDir, `1700000000_000100_${name}`)
  const slackFile = (id: string, name: string) => ({ id, name, url_private_download: `${FILES}/files-pri/T0-${id}/${name}${QUERY}` })
  const redirect = (location?: string) => new Response(null, { status: 302, headers: location ? { Location: location } : {} })
  const ref = () => renderPersonaRef(h.alpha.name, h.alpha.key)
  const notHosted = (label: string) =>
    `Tool "download_attachment" refused: file ${label} is not hosted by Slack, so persona ${ref()}'s bot token is not sent for it (only https://files.slack.com is trusted).`
  const redirectRefusal = (label: string, why: string) =>
    `Tool "download_attachment" refused: file ${label} ${why}; persona ${ref()}'s bot token is only sent to https://files.slack.com.`
  const OFFSITE = 'redirected away from https://files.slack.com, so it is not hosted by Slack'

  /** Script the message's files on A's stub and call download_attachment on A's session. */
  async function download(files: Array<Record<string, unknown>>) {
    stubOf(h.alpha).script.replies.push({ kind: 'ok', result: { messages: [{ ts: MSG_TS, files }] } })
    const session = await openPersonaSession(h.alpha)
    return session.call('download_attachment', TOOL_ARGS.download_attachment(A_ALL))
  }

  /** Every fetch went to https://files.slack.com with A's bearer token and manual redirects. */
  function expectTokenOnlySentToSlackFiles() {
    for (const f of h.fetches) {
      expect(new URL(f.url).origin).toBe(FILES)
      expect(f.auth === `Bearer ${h.alphaToken}`).toBe(true)
      expect(f.redirect).toBe('manual')
    }
  }

  function expectNoUrlQuery(result: ToolResult) {
    expect(JSON.stringify({ result, lines: h.lines })).not.toContain('pub_secret')
  }

  test("sends A's bot token as the bearer to files.slack.com and writes only into the inbox", async () => {
    h.fetchHandler = () => new Response('file-body')

    const result = await download([slackFile('F0FILE001', 'report.txt')])

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toBe(`Downloaded 1 file(s):\n${outPath('report.txt')}`)
    expect(h.fetches.map((f) => f.url)).toEqual([`${FILES}/files-pri/T0-F0FILE001/report.txt${QUERY}`])
    expectTokenOnlySentToSlackFiles()
    expect(readFileSync(outPath('report.txt'), 'utf-8')).toBe('file-body')
    expect(readdirSync(h.inboxDir)).toEqual(['1700000000_000100_report.txt'])
    expect(slackCallCount(stubOf(h.beta))).toBe(0)
    expectNoUrlQuery(result)
    assertNoLeak({ result, lines: h.lines, inbox: writtenFile(h.inboxDir) })
  })

  test.each<[string, Array<Record<string, unknown>>, string]>([
    ['an is_external file on a files.slack.com URL', [{ ...slackFile('F0EXT0001', 'e.txt'), is_external: true }], 'F0EXT0001'],
    ["a mode: 'external' file on a files.slack.com URL", [{ ...slackFile('F0EXT0002', 'e.txt'), mode: 'external' }], 'F0EXT0002'],
    ['an external file with no URL', [{ id: 'F0EXT0003', name: 'e.txt', is_external: true }], 'F0EXT0003'],
    ['a third-party url_private', [{ id: 'F0EXT0004', name: 'x.txt', url_private: `https://example.com/x.txt${QUERY}` }], 'F0EXT0004'],
    [
      'a third-party URL (malformed file ID → labelled by position)',
      [{ id: 'not/an id', name: 'x.txt', url_private_download: `https://example.com/x.txt${QUERY}` }],
      '#1',
    ],
    [
      'a Slack-hosted file followed by a lookalike-host url_private',
      [slackFile('F0FILE001', 'a.txt'), { name: 'b.txt', url_private: `https://files.slack.com.evil.example/b.txt${QUERY}` }],
      '#2',
    ],
  ])('%s → the whole call is refused before any fetch', async (_label, files, label) => {
    h.fetchHandler = () => new Response('file-body')

    const result = await download(files)

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(notHosted(label))
    expect(h.fetches).toEqual([])
    expect(readdirSync(h.inboxDir)).toEqual([])
    expectNoUrlQuery(result)
  })

  test('a same-origin redirect is followed with the token and the file is downloaded', async () => {
    h.fetchHandler = (url) =>
      url.includes('/download/') ? new Response('file-body') : redirect('/files-pri/T0-F0FILE001/download/report.txt')

    const result = await download([slackFile('F0FILE001', 'report.txt')])

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toBe(`Downloaded 1 file(s):\n${outPath('report.txt')}`)
    expect(h.fetches.map((f) => f.url)).toEqual([
      `${FILES}/files-pri/T0-F0FILE001/report.txt${QUERY}`,
      `${FILES}/files-pri/T0-F0FILE001/download/report.txt`,
    ])
    expectTokenOnlySentToSlackFiles()
    expect(readFileSync(outPath('report.txt'), 'utf-8')).toBe('file-body')
    expectNoUrlQuery(result)
  })

  test.each([
    ['another host', 'https://evil.example/report.txt'],
    ['a lookalike host', 'https://files.slack.com.evil.example/report.txt'],
    ['http: on the Slack host', 'http://files.slack.com/report.txt'],
    ['a non-default port on the Slack host', 'https://files.slack.com:8443/report.txt'],
    ['a protocol-relative URL on another host', '//evil.example/x'],
  ])('a redirect to %s is refused and never fetched', async (_label, location) => {
    h.fetchHandler = () => redirect(location)

    const result = await download([slackFile('F0FILE001', 'report.txt')])

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(redirectRefusal('F0FILE001', OFFSITE))
    expect(h.fetches.map((f) => f.url)).toEqual([`${FILES}/files-pri/T0-F0FILE001/report.txt${QUERY}`])
    expectTokenOnlySentToSlackFiles()
    expect(readdirSync(h.inboxDir)).toEqual([])
    expectNoUrlQuery(result)
  })

  test.each([
    [3, true],
    [4, false],
  ])('%p same-origin redirects → downloaded=%p, after exactly 4 fetches', async (hops, downloaded) => {
    h.fetchHandler = (url) => {
      const n = Number(new URL(url).pathname.split('/').pop())
      return n < hops ? redirect(`/hop/${n + 1}`) : new Response('file-body')
    }

    const result = await download([{ id: 'F0FILE001', name: 'report.txt', url_private_download: `${FILES}/hop/0${QUERY}` }])

    expect(h.fetches).toHaveLength(4)
    expectTokenOnlySentToSlackFiles()
    if (downloaded) {
      expect(result.isError).toBeUndefined()
      expect(result.content[0]!.text).toBe(`Downloaded 1 file(s):\n${outPath('report.txt')}`)
    } else {
      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toBe(redirectRefusal('F0FILE001', 'redirected more than 3 times'))
      expect(readdirSync(h.inboxDir)).toEqual([])
    }
    expectNoUrlQuery(result)
  })

  test.each<[string, (url: string) => Response, string[]]>([
    ['a 302 with no Location', () => redirect(), [`${FILES}/files-pri/T0-F0FILE001/report.txt${QUERY}`]],
    [
      'a 404 on the first request',
      () => new Response('not found', { status: 404 }),
      [`${FILES}/files-pri/T0-F0FILE001/report.txt${QUERY}`],
    ],
    [
      'a same-origin 302 that then returns 404',
      (url) =>
        url.includes('/download/')
          ? new Response('not found', { status: 404 })
          : redirect('/files-pri/T0-F0FILE001/download/report.txt'),
      [`${FILES}/files-pri/T0-F0FILE001/report.txt${QUERY}`, `${FILES}/files-pri/T0-F0FILE001/download/report.txt`],
    ],
  ])('%s skips the file → "Failed to download any files."', async (_label, handler, fetched) => {
    h.fetchHandler = handler

    const result = await download([slackFile('F0FILE001', 'report.txt')])

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toBe('Failed to download any files.')
    expect(h.fetches.map((f) => f.url)).toEqual(fetched)
    expectTokenOnlySentToSlackFiles()
    expect(readdirSync(h.inboxDir)).toEqual([])
    expectNoUrlQuery(result)
  })

  test('a redirect refusal after an earlier file was written lists the already-downloaded path', async () => {
    h.fetchHandler = (url) => (url.includes('/b.txt') ? redirect('https://evil.example/b.txt') : new Response('a-body'))

    const result = await download([slackFile('F0FILE001', 'a.txt'), slackFile('F0FILE002', 'b.txt')])

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(
      `${redirectRefusal('F0FILE002', OFFSITE)} Already downloaded before this refusal:\n${outPath('a.txt')}`,
    )
    expect(h.fetches.map((f) => f.url)).toEqual([
      `${FILES}/files-pri/T0-F0FILE001/a.txt${QUERY}`,
      `${FILES}/files-pri/T0-F0FILE002/b.txt${QUERY}`,
    ])
    expectTokenOnlySentToSlackFiles()
    expect(readFileSync(outPath('a.txt'), 'utf-8')).toBe('a-body')
    expect(readdirSync(h.inboxDir)).toEqual(['1700000000_000100_a.txt'])
    expectNoUrlQuery(result)
  })

  test('a non-Slack failure (fetch network error) → the generic "tool call failed" wording, token-safe; the log line keeps the message redacted', async () => {
    // The leak sentinel sits inside a fake token and a URL: the log line keeps
    // the message redacted, the tool result never quotes it.
    h.fetchHandler = () => {
      throw new TypeError(`fetch failed (${sentinelInMessage('fetch')})`)
    }

    const result = await download([slackFile('F0FILE001', 'report.txt')])

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(`Tool "download_attachment" failed for persona ${ref()}: the tool call failed.`)
    expect(h.fetches).toHaveLength(1)
    expect(readdirSync(h.inboxDir)).toEqual([])
    expectNoUrlQuery(result)
    expect(h.lines.filter((l) => l.includes(`TypeError message="fetch failed (${REDACTED_SENTINEL_TAIL})"`))).toHaveLength(1)
    assertNoLeak({ result, lines: h.lines })
  })
})

// ---------------------------------------------------------------------------
// fetch_messages: persona-keyed user names, history and thread replies
// ---------------------------------------------------------------------------

describe('fetch_messages', () => {
  /** Real shared authority; fixture choices use the durable transaction helper. */
  async function reader(mode: ChannelMode = 'strict', options: StubSlackOptions = {}) {
    const input = { channel_mode: mode, personas: [h.alpha, h.beta].map(p => ({
      name: p.name, credentials_file: p.credentials_file, working_directory: p.working_directory,
      channels: p.channels, permission_prompts: p.permission_prompts, dm: p.dm, agent_delivery: p.agent_delivery,
    })) }
    let failWrite = false
    const authority = makeSharedAuthority(h.stateDir, input, { write: (path, bytes) => {
      durableWriteFileSync(path, bytes)
      if (failWrite) throw new DurableWriteUnsyncedError(path, { code: 'EIO' })
    } })
    fetchAuthorityFiles.push(authority.path)
    const choices = createChannelDeliveryStore(authority)
    let storeAvailable = true
    const mint = fixtureThreadHybridSince(authority.snapshot())
    const _fixtureChoice = (delivery: ChannelEntry['delivery']) => _assignFixture(authority,
      h.alpha.key, authority.incarnation(h.alpha.key)!, A_ALL, delivery, authority.revision, mint,
    )
    expect(_fixtureChoice('thread_hybrid').kind).toBe('applied')
    const stub = makeStubSlack({ token: h.alphaToken, leakMarker: LEAK_SENTINEL, ...options })
    h.clients.set(h.alpha.key, stub)
    const web = stub.createWebClient(h.alphaToken, longLivedWebClientOptions())
    const resolved: Array<[string, string]> = []
    h.mode = mode
    const deps: SessionToolDeps = { ...h.modeDeps, getChannelDelivery: () => storeAvailable ? choices : undefined,
      clientFor: key => key === h.alpha.key ? asWebClient(web) : h.deps.clientFor(key),
      resolveUserName: async (key, user) => { resolved.push([key, user]); return `name-${user}` },
    }
    const entry = registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer())
    entry.personaIncarnation = authority.incarnation(h.alpha.key)
    const session = await openSession(entry, deps)
    return { session, stub, resolved, choices, _fixtureChoice, withoutStore: () => { storeAvailable = false }, makeUnreadable: () => {
      failWrite = true
      expect(_fixtureChoice('off').kind).toBe('unresolved')
      expect(choices.readableFor(h.alpha.key, A_ALL)).toBe(false)
    } }
  }

  function formatted(thread: ReturnType<typeof makePagedThread>) {
    return thread.messages.map(m => ({ ts: m.ts, user: `name-${m.user}`, user_id: m.user,
      text: m.text, thread_ts: m.thread_ts,
      files: m.files.map(({ name, mimetype, size }) => ({ name, mimetype, size })),
    }))
  }

  test.each([false, true].flatMap(repeatRoot => [
    { label: 'default', limit: undefined, effective: 20 },
    { label: 'explicit', limit: 7, effective: 7 },
    { label: 'minimum', limit: 1, effective: 1 },
    { label: 'two', limit: 2, effective: 2 },
    { label: 'maximum', limit: 100, effective: 100 },
    { label: 'capped', limit: 150, effective: 100 },
  ].map(row => ({ ...row, repeatRoot }))))(
    'whole thread, repeated root=$repeatRoot, $label limit: every reply and cursor survives',
    async ({ repeatRoot, limit, effective }) => {
      const thread = makePagedThread(107, { repeatRoot })
      const { session, stub, resolved } = await reader('strict', { repliesResponder: thread.respond })
      const collected: unknown[] = []
      let cursor: string | undefined
      for (let page = 0; page < 2 * thread.messages.length; page++) {
        const result = await session.call('fetch_messages', { channel: A_ALL, thread_ts: thread.rootTs,
          ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) })
        expect(result.isError).toBeUndefined()
        expect(result.content).toEqual([{ type: 'text', text: expect.any(String) }])
        const body = JSON.parse(result.content[0]!.text)
        expect(Object.keys(body).sort()).toEqual(body.next_cursor ? ['messages', 'next_cursor'] : ['messages'])
        expect(body.messages.length).toBeLessThanOrEqual(effective)
        if (page === 0) expect(body.messages[0].ts).toBe(thread.rootTs)
        else expect(body.messages.some((m: { ts: string }) => m.ts === thread.rootTs)).toBe(false)
        const slackPage = thread.responses[page]!
        expect(body.next_cursor).toBe(slackPage.response_metadata?.next_cursor || undefined)
        expect(stub.calls.conversationsReplies[page]).toEqual({ channel: A_ALL, ts: thread.rootTs, limit: effective,
          ...(cursor === undefined ? {} : { cursor }) })
        collected.push(...body.messages)
        cursor = body.next_cursor
        if (!cursor) break
      }
      expect(cursor).toBeUndefined()
      expect(collected).toEqual(formatted(thread))
      expect(resolved).toEqual(thread.messages.map(m => [h.alpha.key, m.user]))
      expect(stub.callLog.map(c => c.method)).toEqual(thread.responses.map(() => 'conversations.replies'))
      expect(stubOf(h.beta).callLog).toEqual([])
    },
  )

  test.each([false, true])('short pages with repeated root=%s wait for a held later page and continue even after a root-only page', async repeatRoot => {
    const thread = makePagedThread(8, { repeatRoot, pageSizes: [2, 1, 2] })
    const held = makeDeferredWebApiCall(), reached = Promise.withResolvers<void>()
    const { session } = await reader('open', { repliesResponder: args => {
      if (args.cursor && thread.responses.length === 1) { reached.resolve(); return held.outcome }
      return thread.respond(args)
    } })
    const collected: unknown[] = []
    let cursor: string | undefined
    const lengths: number[] = []
    do {
      expect(lengths.length).toBeLessThan(10)
      let settled = false
      const pending = session.call('fetch_messages', { channel: A_ALL, thread_ts: thread.rootTs,
        ...(cursor ? { cursor } : {}) }).then(result => { settled = true; return result })
      if (lengths.length === 1) {
        try {
          await Promise.race([reached.promise, pending])
          expect(settled).toBe(false)
        } finally {
          held.settle(thread.respond({ channel: A_ALL, ts: thread.rootTs, cursor }))
          await pending
        }
      }
      const result = await pending
      expect(result.isError).toBeUndefined()
      const body = JSON.parse(result.content[0]!.text)
      lengths.push(body.messages.length)
      collected.push(...body.messages)
      expect(body.next_cursor).toBe(thread.responses.at(-1)!.response_metadata?.next_cursor || undefined)
      cursor = body.next_cursor
      if (lengths.length <= 3) expect(typeof cursor).toBe('string')
    } while (cursor)
    expect(lengths.slice(0, 3)).toEqual(repeatRoot ? [2, 0, 1] : [2, 1, 2])
    expect(collected).toEqual(formatted(thread))
  })

  test.each(['empty', 'absent'] as const)('one page, %s Slack final cursor; absent and empty input both use the original request', async finalCursor => {
    const thread = makePagedThread(3, { finalCursor })
    const { session, stub } = await reader('strict', { repliesResponder: thread.respond })
    for (const extra of [{}, { cursor: '' }]) {
      const result = await session.call('fetch_messages', { channel: A_ALL, thread_ts: thread.rootTs, ...extra })
      expect(result.isError).toBeUndefined()
      expect(JSON.parse(result.content[0]!.text)).toEqual({ messages: formatted(thread) })
    }
    expect(stub.calls.conversationsReplies).toEqual(Array(2).fill({ channel: A_ALL, ts: thread.rootTs, limit: 20 }))
  })

  // Extend the old history/replies table with every non-paged scope. Comparing
  // both calls preserves strict-mode refusals as well as successful bare arrays.
  test.each((['strict', 'open'] as const).flatMap(mode =>
    (['off', 'mentions', 'all', 'DM', 'history', 'missing', 'no store', 'unreadable', 'changed'] as const)
      .map(scope => ({ mode, scope }))))('$mode / $scope ignores cursor and preserves legacy calls/results', async ({ mode, scope }) => {
    const thread = makePagedThread(3)
    const { session, stub, resolved, _fixtureChoice, withoutStore, makeUnreadable } = await reader(mode, { repliesResponder: thread.respond })
    let channel = A_ALL
    let queue: 'history' | 'replies' = 'replies'
    let cursor: unknown = { ignored: 'non-string-legacy-cursor' }
    if (scope === 'changed') {
      const first = await session.call('fetch_messages', { channel, thread_ts: thread.rootTs, limit: 1 })
      cursor = JSON.parse(first.content[0]!.text).next_cursor
      expect(typeof cursor).toBe('string')
      expect(_fixtureChoice('mentions').kind).toBe('applied')
    } else if (scope === 'off' || scope === 'mentions' || scope === 'all') expect(_fixtureChoice(scope).kind).toBe('applied')
    else if (scope === 'DM') { applyPersona(h.alpha, true); channel = 'D0DIRECT1' }
    else if (scope === 'history') queue = 'history'
    else if (scope === 'missing') channel = UNCONFIGURED
    else if (scope === 'unreadable') makeUnreadable()
    else if (scope === 'no store') withoutStore()
    const args = { channel, ...(queue === 'replies' ? { thread_ts: thread.rootTs } : {}) }
    const callStart = stub.callLog.length
    const resolutionStart = resolved.length
    stub.script[queue].push(thread.legacyOutcome(queue), thread.legacyOutcome(queue))
    const original = await session.call('fetch_messages', args)
    const withCursor = await session.call('fetch_messages', { ...args, cursor })
    expect(withCursor).toEqual(original)
    if (mode === 'strict' && ['missing', 'unreadable'].includes(scope)) {
      expect(original.isError).toBe(true)
      expect(stub.callLog.length).toBe(callStart)
    } else {
      expect(original.isError).toBeUndefined()
      expect(JSON.parse(original.content[0]!.text)).toEqual(formatted(thread))
      expect(stub.callLog.slice(callStart)).toEqual(Array(2).fill({ method: `conversations.${queue}`,
        args: { channel, limit: 20, ...(queue === 'replies' ? { ts: thread.rootTs } : {}) } }))
      expect(resolved.slice(resolutionStart)).toEqual(Array(2).fill(thread.messages.map(m => [h.alpha.key, m.user])).flat())
    }
  })

  test.each((['strict', 'open'] as const).flatMap(mode =>
    (['off', 'mentions', 'all'] as const).map(delivery => ({ mode, delivery }))))(
    '$mode / $delivery long legacy thread stops at the first page despite Slack continuation', async ({ mode, delivery }) => {
      const thread = makePagedThread(107)
      const { session, stub, _fixtureChoice, resolved } = await reader(mode, { repliesResponder: thread.respond })
      expect(_fixtureChoice(delivery).kind).toBe('applied')
      const args = { channel: A_ALL, thread_ts: thread.rootTs }
      const original = await session.call('fetch_messages', args)
      expect(original.isError).toBeUndefined()
      expect(JSON.parse(original.content[0]!.text)).toEqual(formatted(thread).slice(0, 20))
      expect(stub.calls.conversationsReplies).toEqual([{ channel: A_ALL, ts: thread.rootTs, limit: 20 }])
      const cursor = thread.responses[0]!.response_metadata!.next_cursor
      expect(typeof cursor).toBe('string')
      expect(cursor!.length).toBeGreaterThan(0)

      const withCursor = await session.call('fetch_messages', { ...args, cursor })
      expect(withCursor).toEqual(original)
      expect(stub.callLog).toEqual(Array(2).fill({ method: 'conversations.replies',
        args: { channel: A_ALL, ts: thread.rootTs, limit: 20 } }))
      expect(thread.responses).toHaveLength(2)
      expect(thread.responses[1]!.response_metadata!.next_cursor).toBe(cursor)
      expect(resolved).toEqual(Array(2).fill(thread.messages.slice(0, 20).map(m => [h.alpha.key, m.user])).flat())
    },
  )

  test.each(['strict', 'open'] as const)('%s invalid_cursor preserves mode-specific errors and logs without disclosing the cursor or error payload', async mode => {
    const cursor = 'private-cursor-never-echo-this'
    const { session, stub } = await reader(mode, { replies: [{ kind: 'platform', error: 'invalid_cursor' }] })
    const result = await session.call('fetch_messages', { channel: A_ALL, thread_ts: MSG_TS, cursor })
    const failedFor = `Tool "fetch_messages" failed for persona ${renderPersonaRef(h.alpha.name, h.alpha.key)}`
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: mode === 'open'
      ? slackRefusalToolErrorText('fetch_messages', h.alpha, A_ALL, 'invalid_cursor')
      : `${failedFor}: the tool call failed (invalid_cursor).` }] })
    const logPrefix = `[slack] ${failedFor}${mode === 'open' ? ` on channel ${JSON.stringify(A_ALL)}` : ''}: `
    // Stack frames vary by call site; pin the diagnostic before its stack.
    expect(h.lines.filter(line => line.startsWith(`[slack] ${failedFor}`)).map(line => line.split(' at ')[0])).toEqual([
      logPrefix + describeThrownValue(slackPlatformError('invalid_cursor', undefined, LEAK_SENTINEL)).split(' at ')[0],
    ])
    expect(JSON.stringify({ result, lines: h.lines })).not.toContain(cursor)
    expect(stub.calls.conversationsReplies).toEqual([{ channel: A_ALL, ts: MSG_TS, limit: 20, cursor }])
    expect(stub.options.web.at(-1)!.options!.attachOriginalToWebAPIRequestError).toBe(false)
    assertNoLeak({ result, lines: h.lines })
  })

  test.each([123, null, { value: LEAK_SENTINEL }, [LEAK_SENTINEL]].map(cursor => ({ cursor })))('non-string cursor %# is refused without echo or Slack call', async ({ cursor }) => {
    const { session } = await reader()
    const result = await session.call('fetch_messages', { channel: A_ALL, thread_ts: MSG_TS, cursor })
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: fetchMessagesCursorRefusal() }] })
    expectNoSlackCall()
    assertNoLeak({ result, lines: h.lines })
  })

  test.each(['strict', 'open'] as const)('%s dry-run in thread_hybrid ignores cursor before any Slack call', async mode => {
    const { session } = await reader(mode)
    process.env['SLACK_DRY_RUN'] = '1'
    const original = await session.call('fetch_messages', { channel: A_ALL, thread_ts: MSG_TS })
    const paged = await session.call('fetch_messages', { channel: A_ALL, thread_ts: MSG_TS, cursor: 'unused' })
    expect(paged).toEqual(original)
    expect(paged.content[0]!.text).toBe(`[dry-run] Would fetch messages from ${A_ALL}`)
    expectNoSlackCall()
  })
})

// ---------------------------------------------------------------------------
// reply: file guard wiring and uploads
// ---------------------------------------------------------------------------

describe('reply explicit place', () => {
  test('pins the three actionable input refusals', () => {
    expect(REPLY_CHOICE_REFUSAL).toBe('Choose reply_in="channel" or reply_in="thread" with thread_ts. Nothing was posted.')
    expect(REPLY_THREAD_REFUSAL).toBe('For reply_in="thread", provide thread_ts to name the thread. Nothing was posted.')
    expect(REPLY_CHANNEL_REFUSAL).toBe('For reply_in="channel", omit thread_ts; for a thread, use reply_in="thread" with thread_ts. Nothing was posted.')
  })

  const invalid: Array<[string, Record<string, unknown>, string]> = [
    ['omitted choice', {}, REPLY_CHOICE_REFUSAL],
    ['thread_ts alone', { thread_ts: MSG_TS }, REPLY_CHOICE_REFUSAL],
    ['message_id alone', { message_id: MSG_TS }, REPLY_CHOICE_REFUSAL],
    ...[null, false, 1, '', 'main', 'CHANNEL', {}, []].map(value =>
      [`invalid choice ${JSON.stringify(value)}`, { reply_in: value }, REPLY_CHOICE_REFUSAL] as [string, Record<string, unknown>, string]),
    ...[undefined, null, '', ' \n\t', 1, {}].map(value =>
      [`unnamed thread ${JSON.stringify(value)}`, { reply_in: 'thread', ...(value === undefined ? {} : { thread_ts: value }) }, REPLY_THREAD_REFUSAL] as [string, Record<string, unknown>, string]),
    ...[MSG_TS, '', null].map(value =>
      [`channel with thread_ts ${JSON.stringify(value)}`, { reply_in: 'channel', thread_ts: value }, REPLY_CHANNEL_REFUSAL] as [string, Record<string, unknown>, string]),
  ]
  test.each(invalid)('%s refuses before any Slack/file work or acknowledgement cleanup', async (_label, args, refusal) => {
    let fileChecks = 0
    const own = makeRecordingOwnPostObserver()
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), {
      ...h.deps, ownPosts: own.observer,
      assertSendable: () => { fileChecks++; throw new Error('must not reach file guard') },
    })
    const result = await session.call('reply', { chat_id: A_ALL, text: 'answer', files: [h.credentialsFile], message_id: MSG_TS, ...args })
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: refusal }] })
    expect(totalSlackCalls()).toBe(0)
    expect(fileChecks).toBe(0)
    expect(own.calls).toEqual([])
    // A refused call did not consume the acknowledgement.
    expect((await session.call('reply', { chat_id: A_ALL, text: 'answer', reply_in: 'channel', message_id: MSG_TS })).isError).toBeUndefined()
    expect(stubOf(h.alpha).calls.reactionsRemove).toHaveLength(1)
    assertNoLeak({ result, lines: h.lines })
  })

  test.each(['strict', 'open'] as const)('%s: channel, DM and user targets refuse a missing choice before dry run or DM open', async mode => {
    h.mode = mode
    applyPersona(h.alpha, true)
    const session = await openModeSession(h.alpha)
    for (const dryRun of [false, true]) {
      if (dryRun) process.env['SLACK_DRY_RUN'] = '1'
      for (const chat_id of [A_ALL, 'D0DIRECT1', 'U0USER001', 'W0USER001']) {
        for (const text of ['', 'answer']) {
          const result = await session.call('reply', { chat_id, text, files: [h.credentialsFile], message_id: MSG_TS })
          expect(result).toEqual({ isError: true, content: [{ type: 'text', text: REPLY_CHOICE_REFUSAL }] })
        }
      }
    }
    expect(totalSlackCalls()).toBe(0)
  })

  test.each(['D0DIRECT1', 'U0USER001', 'W0USER001'])('an explicit thread for %s posts every part in that DM thread', async chat_id => {
    applyPersona(h.alpha, true)
    stubOf(h.alpha).script.open.push(openedDm('D0OPENED1'))
    const session = await openWithSettings(h.alpha, { reply_chunk_limit: 5 })
    const result = await session.call('reply', { chat_id, reply_in: 'thread', thread_ts: MSG_TS, text: 'one\ntwo', files: writeReplyFiles('one.txt') })
    expect(result.isError).toBeUndefined()
    const target = chat_id.startsWith('D') ? chat_id : 'D0OPENED1'
    expect(stubOf(h.alpha).calls.postMessage.map(p => [p.channel, p.thread_ts])).toEqual([[target, MSG_TS], [target, MSG_TS]])
    expect(stubOf(h.alpha).calls.filesUploadV2).toEqual([{ channel_id: target, thread_ts: MSG_TS, file_uploads: fileUploads('one.txt') }] as any)
    expect(stubOf(h.alpha).calls.conversationsOpen).toHaveLength(chat_id.startsWith('D') ? 0 : 1)
  })
})

describe('reply files', () => {
  test('a credentials file is refused before any Slack call', async () => {
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [h.credentialsFile] })

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(`Blocked: cannot send ${h.credentialsFile} — it is a persona credentials file.`)
    expect(totalSlackCalls()).toBe(0)
    assertNoLeak({ result, lines: h.lines })
  })

  // Each row asserts the explicitly chosen file target and repeated mentions.
  test.each<[string, Record<string, unknown>, Partial<ReplySettings>, number, (posted: (string | undefined)[]) => Record<string, unknown>]>([
    [
      'explicit channel text with a mention: files top level, the mention repeated',
      { text: '<@U0OMNI001> here is the plan' },
      {},
      1,
      () => ({ initial_comment: '<@U0OMNI001>' }),
    ],
    [
      "the caller's thread_ts, text with a mention and a broadcast: in that thread, only the user mention repeated",
      { reply_in: 'thread', text: '<@U0OMNI001> <!here> two files', thread_ts: MSG_TS },
      {},
      1,
      () => ({ thread_ts: MSG_TS, initial_comment: '<@U0OMNI001>' }),
    ],
    [
      'explicit channel multi-chunk text: files top level, every distinct mention once, in order',
      { text: 'hi <@U0BBB>\n<@U0AAA> and <@U0BBB>\nlast <@U0CCC|carol>' },
      { reply_chunk_limit: 30, reply_chunk_mode: 'newline' },
      3,
      () => ({ initial_comment: '<@U0BBB> <@U0AAA> <@U0CCC|carol>' }),
    ],
  ])('%s; every file goes in one upload under its own name', async (_label, args, settings, chunks, target) => {
    const files = writeReplyFiles('plan.md', 'shot.png')
    const posted = recordPostedTs(h.alpha)
    const session = await openWithSettings(h.alpha, settings)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, files, ...args })

    expect(result.isError).toBeUndefined()
    expect(posted).toHaveLength(chunks)
    expect(new Set(posted).size).toBe(chunks)
    expect(result.content[0]!.text).toBe(`Sent ${chunks} message(s) + 2 file(s) to ${A_ALL} [ts: ${posted.at(-1)}]`)
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual([...Array(chunks).fill('chat.postMessage'), 'filesUploadV2'])
    expect(stubOf(h.alpha).calls.filesUploadV2).toEqual([{ channel_id: A_ALL, file_uploads: fileUploads('plan.md', 'shot.png'), ...target(posted) }] as any)
    expect(slackCallCount(stubOf(h.beta))).toBe(0)
    for (const file of files) expect(existsSync(file)).toBe(true)
  })

  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['the channel', {}, {}],
    ["the caller's thread", { reply_in: 'thread', thread_ts: MSG_TS }, { thread_ts: MSG_TS }],
  ])('a files-only reply (text "") posts no message and uploads every file in one call to %s', async (_label, args, target) => {
    const files = writeReplyFiles('plan.md', 'shot.png')
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files, ...args })

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toBe(`Sent 0 message(s) + 2 file(s) to ${A_ALL}`)
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['filesUploadV2'])
    expect(stubOf(h.alpha).calls.filesUploadV2).toEqual([{ channel_id: A_ALL, file_uploads: fileUploads('plan.md', 'shot.png'), ...target }] as any)
  })

  test('when Slack returns no ts for the first chunk, the files go unthreaded, not under a later chunk', async () => {
    const files = writeReplyFiles('plan.md')
    stubOf(h.alpha).script.post.push({ kind: 'ok', result: { ts: undefined } })
    const posted = recordPostedTs(h.alpha)
    const session = await openWithSettings(h.alpha, { reply_chunk_limit: 5, reply_chunk_mode: 'newline' })

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'one\ntwo', files })

    expect(result.isError).toBeUndefined()
    expect(posted).toEqual([undefined, expect.any(String)])
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['chat.postMessage', 'chat.postMessage', 'filesUploadV2'])
    expect(stubOf(h.alpha).calls.filesUploadV2).toEqual([{ channel_id: A_ALL, file_uploads: fileUploads('plan.md') }] as any)
  })

  test('a files-only reply clears its tracked ack after the upload succeeds', async () => {
    const files = writeReplyFiles('plan.md')
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files, message_id: MSG_TS })

    expect(result.isError).toBeUndefined()
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['filesUploadV2', 'reactions.remove'])
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([{ channel: A_ALL, timestamp: MSG_TS, name: 'eyes' }])
  })

  test('a files-only reply whose upload fails is a token-safe tool error and keeps its ack', async () => {
    const files = writeReplyFiles('plan.md')
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    stubOf(h.alpha).script.upload.push({ kind: 'platform', error: 'not_in_channel' })
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files, message_id: MSG_TS })

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(
      `Tool "reply" failed for persona ${renderPersonaRef(h.alpha.name, h.alpha.key)}: the tool call failed (not_in_channel).`,
    )
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['filesUploadV2'])
    assertNoLeak({ result, lines: h.lines })
  })

  test('a symlink re-pointed at a credentials file while the text posts is refused at the recheck, and no file is uploaded', async () => {
    const { plain, link, repoint } = recheckFiles()
    const stub = stubOf(h.alpha)
    const post = stub.web.chat.postMessage
    stub.web.chat.postMessage = (async (args: Parameters<typeof post>[0]) => {
      repoint()
      return post(args)
    }) as typeof post
    const posted = recordPostedTs(h.alpha)
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [plain, link] })

    expect(result.isError).toBe(true)
    expect(posted).toEqual([expect.any(String)])
    expect(result.content[0]!.text).toBe(
      `Blocked: cannot send ${link} — it is a persona credentials file. ` +
        `The reply text was already posted (1 message(s) to ${A_ALL} [ts: ${posted[0]}]); ` +
        'none of the 2 file(s) were uploaded.',
    )
    expect(stub.calls.postMessage).toHaveLength(1)
    expect(stub.calls.filesUploadV2).toEqual([])
    assertNoLeak({ result, lines: h.lines })
  })

  // No text posts on a files-only reply, so the link is re-pointed when the
  // recheck (its second check) reaches it.
  test('a files-only reply whose recheck refuses a file uploads nothing and keeps its ack', async () => {
    const { plain, link, repoint } = recheckFiles()
    let linkChecks = 0
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), {
      ...h.deps,
      assertSendable: (p) => {
        if (p === link && ++linkChecks === 2) repoint()
        h.deps.assertSendable(p)
      },
    })

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files: [plain, link], message_id: MSG_TS })

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(
      `Blocked: cannot send ${link} — it is a persona credentials file. None of the 2 file(s) were uploaded.`,
    )
    expect(linkChecks).toBe(2)
    expect(stubOf(h.alpha).callLog).toEqual([])
    assertNoLeak({ result, lines: h.lines })
  })
})

/** Write each named file, with its own name as content, into the inbox; returns the paths. */
function writeReplyFiles(...names: string[]): string[] {
  return names.map((name) => {
    const path = join(h.inboxDir, name)
    writeFileSync(path, name)
    return path
  })
}

/**
 * The recheck cases' inbox files: `plain`, and `link`, a symlink to a benign
 * inbox file until `repoint()` re-points it at the persona credentials file.
 */
function recheckFiles(): { plain: string; link: string; repoint(): void } {
  const [plain, benign] = writeReplyFiles('out.txt', 'benign.txt')
  const link = join(h.inboxDir, 'link.txt')
  symlinkSync(benign!, link)
  return {
    plain: plain!,
    link,
    repoint: () => {
      rmSync(link)
      symlinkSync(h.credentialsFile, link)
    },
  }
}

/** The `file_uploads` entries the one upload carries for the inbox files `names`. */
function fileUploads(...names: string[]) {
  return names.map((name) => ({ file: join(h.inboxDir, name), filename: name }))
}

/** Record the ts of every `chat.postMessage` persona `p`'s client answers, in order (undefined when it has none). */
function recordPostedTs(p: Persona): (string | undefined)[] {
  const stub = stubOf(p)
  const post = stub.web.chat.postMessage
  const posted: (string | undefined)[] = []
  stub.web.chat.postMessage = (async (args: Parameters<typeof post>[0]) => {
    const res = await post(args)
    posted.push(res.ts)
    return res
  }) as typeof post
  return posted
}

// ---------------------------------------------------------------------------
// reply files: each nested upload completion observed on the persona's client
// ---------------------------------------------------------------------------

type OwnPostRecording = ReturnType<typeof makeRecordingOwnPostObserver>

function expectOwnPostPairs(recording: OwnPostRecording, count: number) {
  const starts = recording.calls.filter(c => c.kind === 'start')
  const ends = recording.calls.filter(c => c.kind === 'end')
  expect(starts).toHaveLength(count)
  expect(ends).toHaveLength(count)
  expect(new Set(starts.map(c => c.operation)).size).toBe(count)
  for (const start of starts) {
    expect(start.operation).toBeDefined()
    expect(ends.filter(c => c.operation === start.operation)).toHaveLength(1)
  }
}

function fileEndAnswers(recording: OwnPostRecording) {
  const operations = recording.calls.filter(c => c.kind === 'start' && c.surface === 'file').map(c => c.operation)
  return recording.calls.filter(c => c.kind === 'end' && operations.includes(c.operation)).map(c => c.kind === 'end' && c.answer)
}

/** A `files.completeUploadExternal` answer for `id`, shared as a new root at `share` when given. */
const completion = (id: string, channel = A_ALL, share?: string): SettledWebApiOutcome =>
  ({ kind: 'ok', result: { files: [{ id, ...(share ? { shares: { public: { [channel]: [{ ts: share }] } } } : {}) }] } })

describe('reply files: nested upload completions observed on the real client', () => {
  const TEXT_TS = '1700000000.000300'
  const SHARE_TS = '1700000000.000301'

  /** The session deps with `ownPosts`, each persona's client handed out as the connection manager does: observed on the raw client, then wrapped by the auth watch. */
  function observedDeps(ownPosts: OwnPostObserver, observed = true): SessionToolDeps {
    if (observed) for (const stub of h.clients.values()) observeFileCompletions(stub.web)
    return {
      ...h.deps, ownPosts,
      clientFor: (key) => {
        const stub = h.clients.get(key)
        return stub ? asWebClient(watchWebClientAuth(stub.web, () => {})) : undefined
      },
    }
  }
  const openWith = (p: Persona, deps: SessionToolDeps) => openSession(registerSession(p.working_directory, p.key, makeTransport(), makeServer()), deps)
  function inboxFile(name: string): string {
    const file = join(h.inboxDir, name)
    writeFileSync(file, name)
    return file
  }
  async function settleMicrotasks(done: () => boolean): Promise<void> {
    for (let i = 0; i < 50 && !done(); i++) await new Promise((resolve) => setImmediate(resolve))
    expect(done()).toBe(true)
  }

  test.each([false, true])('b.sh3 one nested upload confirmed before an unknown aggregate, text=%s, keeps its file fact and stops', async text => {
    const recording = makeRecordingOwnPostObserver(), stub = stubOf(h.alpha)
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    stub.script.post.push({ kind: 'ok', result: { ts: TEXT_TS } })
    stub.uploadGroups.push(2)
    stub.script.completeUpload.push(completion('F0DONE0001', A_ALL, SHARE_TS), { kind: 'http', status: 500 })
    const session = await openWith(h.alpha, observedDeps(recording.observer))
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: text ? 'here' : '', files: [inboxFile('one.txt'), inboxFile('two.txt')], message_id: MSG_TS })
    expect(fileEndAnswers(recording)).toEqual([
      { kind: 'confirmed', channel: A_ALL, file: 'F0DONE0001' }, { kind: 'no-answer' },
    ])
    expectOwnPostPairs(recording, text ? 3 : 2)
    expect([stub.calls.postMessage.length, stub.calls.filesUploadV2.length, stub.calls.completeUploadExternal.length]).toEqual([text ? 1 : 0, 1, 2])
    expect(stub.calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text:
      `Tool "reply" stopped because the Slack outcome is unknown: the unconfirmed file upload may already be in Slack. Confirmed: ${text ? '1 of 1' : '0 of 0'} message(s) to ${A_ALL}${text ? ` [ts: ${TEXT_TS}]` : ''}; 1 of 2 file(s) uploaded. No remaining parts were sent. Check with fetch_messages before resending.` }] })
  })

  test('b.sh3 all nested completions confirmed before aggregate rejection retain successful reply', async () => {
    const recording = makeRecordingOwnPostObserver(), stub = stubOf(h.alpha)
    stub.script.post.push({ kind: 'ok', result: { ts: TEXT_TS } })
    stub.uploadGroups.push(2)
    stub.script.completeUpload.push(completion('F0DONE0001'), completion('F0DONE0002'))
    const original = stub.web.filesUploadV2
    stub.web.filesUploadV2 = (async (...args: Parameters<typeof original>) => {
      await Reflect.apply(original, stub.web, args)
      throw new Error('opaque aggregate rejection after confirmation')
    }) as typeof original
    const session = await openWith(h.alpha, observedDeps(recording.observer))
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [inboxFile('one.txt'), inboxFile('two.txt')] })
    expect(fileEndAnswers(recording)).toEqual([
      { kind: 'confirmed', channel: A_ALL, file: 'F0DONE0001' },
      { kind: 'confirmed', channel: A_ALL, file: 'F0DONE0002' },
    ])
    expectOwnPostPairs(recording, 3)
    expect([stub.calls.postMessage.length, stub.calls.filesUploadV2.length, stub.calls.completeUploadExternal.length]).toEqual([1, 1, 2])
    expect(result).toEqual({ content: [{ type: 'text', text: `Sent 1 message(s) + 2 file(s) to ${A_ALL} [ts: ${TEXT_TS}]` }] })
  })

  test('a group completed before its aggregate rejected keeps its one confirmation, counts as uploaded and clears the ack once; the other group\'s failure reports the partial post and nothing is posted or completed again', async () => {
    const recording = makeRecordingOwnPostObserver()
    const ownPosts = recording.observer
    const stub = stubOf(h.alpha)
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    stub.script.post.push({ kind: 'ok', result: { ts: TEXT_TS } })
    stub.uploadGroups.push(2)
    stub.script.completeUpload.push(completion('F0DONE0001', A_ALL, SHARE_TS), { kind: 'platform', error: 'file_upload_failed' })
    const session = await openWith(h.alpha, observedDeps(ownPosts))

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [inboxFile('one.txt'), inboxFile('two.txt')], message_id: MSG_TS })

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent: 1, total: 1, lastTs: TEXT_TS, uploaded: 1, files: 2 }, 'file_upload_failed'))
    expect(fileEndAnswers(recording)).toEqual([
      { kind: 'confirmed', channel: A_ALL, file: 'F0DONE0001' },
      { kind: 'failed', code: 'file_upload_failed' },
    ])
    expectOwnPostPairs(recording, 3)
    expect([stub.calls.postMessage.length, stub.calls.filesUploadV2.length, stub.calls.completeUploadExternal.length]).toEqual([1, 1, 2])
    expect(stub.calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(slackCallCount(stubOf(h.beta))).toBe(0)
    assertNoLeak({ result, lines: h.lines })
  })

  test('a completion arriving after its aggregate rejected cannot end the operation twice', async () => {
    const recording = makeRecordingOwnPostObserver()
    const ownPosts = recording.observer
    const stub = stubOf(h.alpha), late = makeDeferredWebApiCall()
    stub.script.post.push({ kind: 'ok', result: { ts: TEXT_TS } })
    stub.uploadGroups.push(2)
    stub.script.completeUpload.push(late.outcome, { kind: 'platform', error: 'internal_error' })
    const session = await openWith(h.alpha, observedDeps(ownPosts))

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [inboxFile('one.txt')] })

    expect(result.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent: 1, total: 1, lastTs: TEXT_TS, uploaded: 0, files: 1 }, 'internal_error'))
    expect(fileEndAnswers(recording)).toEqual([{ kind: 'failed', code: 'internal_error' }])
    late.settle(completion('F0LATE0001'))
    await settleMicrotasks(() => stub.calls.completeUploadExternal.length === 2)
    await new Promise(resolve => setImmediate(resolve))
    expect(fileEndAnswers(recording)).toEqual([{ kind: 'failed', code: 'internal_error' }])
    expectOwnPostPairs(recording, 2)
    expect(stub.calls.filesUploadV2).toHaveLength(1)
    assertNoLeak({ result, lines: h.lines })
  })

  test.each([['observed on the client', true], ['a client built without the observation (the aggregate fallback)', false]] as const)(
    'one completed upload is confirmed exactly once: %s', async (_name, observed) => {
      const recording = makeRecordingOwnPostObserver()
      const ownPosts = recording.observer
      const stub = stubOf(h.alpha)
      stub.script.post.push({ kind: 'ok', result: { ts: TEXT_TS } })
      const session = await openWith(h.alpha, observedDeps(ownPosts, observed))

      const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [inboxFile('one.txt')] })

      expect(result.content[0]!.text).toBe(`Sent 1 message(s) + 1 file(s) to ${A_ALL} [ts: ${TEXT_TS}]`)
      expect(fileEndAnswers(recording)).toEqual([{ kind: 'confirmed', channel: A_ALL, file: 'F0STUB0001' }])
      expectOwnPostPairs(recording, 2)
      expect(stub.calls.completeUploadExternal).toEqual([{ files: [{ id: 'F0STUB0001' }], channel_id: A_ALL }] as any)
    })

  test('concurrent uploads of one persona and of two personas each end with only their own completion, settled in reverse order', async () => {
    const recording = makeRecordingOwnPostObserver()
    const ownPosts = recording.observer
    const deps = observedDeps(ownPosts)
    const alpha = stubOf(h.alpha), beta = stubOf(h.beta)
    const alphaDone = [makeDeferredWebApiCall(), makeDeferredWebApiCall()], betaDone = makeDeferredWebApiCall()
    alpha.script.completeUpload.push(alphaDone[0]!.outcome, alphaDone[1]!.outcome)
    beta.script.completeUpload.push(betaDone.outcome)
    const alphaSession = await openWith(h.alpha, deps), betaSession = await openWith(h.beta, deps)
    const fileFor: Record<string, string> = { [A_ALL]: 'F0ALLFILE1', [A_MENTIONS]: 'F0MENFILE1', [B_CHANNEL]: 'F0BETFILE1' }

    const replies = [
      alphaSession.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'one', files: [inboxFile('one.txt')] }),
      alphaSession.call('reply', { reply_in: 'channel', chat_id: A_MENTIONS, text: 'two', files: [inboxFile('two.txt')] }),
      betaSession.call('reply', { reply_in: 'channel', chat_id: B_CHANNEL, text: 'three', files: [inboxFile('three.txt')] }),
    ]
    await settleMicrotasks(() => alpha.calls.completeUploadExternal.length === 2 && beta.calls.completeUploadExternal.length === 1)
    const channelOf = (stub: StubSlack, i: number) => (stub.calls.completeUploadExternal[i] as { channel_id: string }).channel_id
    betaDone.settle(completion(fileFor[B_CHANNEL]!, B_CHANNEL))
    alphaDone[1]!.settle(completion(fileFor[channelOf(alpha, 1)]!, channelOf(alpha, 1)))
    alphaDone[0]!.settle(completion(fileFor[channelOf(alpha, 0)]!, channelOf(alpha, 0)))
    for (const result of await Promise.all(replies)) expect(result.isError).toBeUndefined()

    expect(recording.calls.filter(c => c.kind === 'start').filter(c => c.surface === 'file').map(start => {
      const end = recording.calls.find(c => c.kind === 'end' && c.operation === start.operation)
      return [start.key, start.target.channel, end?.kind === 'end' ? end.answer : undefined]
    }).sort()).toEqual([
      [h.alpha.key, A_ALL, { kind: 'confirmed' as const, channel: A_ALL, file: fileFor[A_ALL] }],
      [h.alpha.key, A_MENTIONS, { kind: 'confirmed' as const, channel: A_MENTIONS, file: fileFor[A_MENTIONS] }],
      [h.beta.key, B_CHANNEL, { kind: 'confirmed' as const, channel: B_CHANNEL, file: fileFor[B_CHANNEL] }],
    ].sort())
    expectOwnPostPairs(recording, 6)
  })

  test('a completion made outside any bound upload reaches no upload\'s listener, even while one is in flight', async () => {
    const recording = makeRecordingOwnPostObserver()
    const ownPosts = recording.observer
    const stub = stubOf(h.alpha), inside = makeDeferredWebApiCall()
    stub.script.completeUpload.push(inside.outcome)
    const session = await openWith(h.alpha, observedDeps(ownPosts))

    const reply = session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [inboxFile('one.txt')] })
    await settleMicrotasks(() => stub.calls.completeUploadExternal.length === 1)
    expect(await stub.web.files.completeUploadExternal({ files: [{ id: 'F0OUTSIDE1' }], channel_id: A_ALL })).toMatchObject({ ok: true, files: [{ id: 'F0OUTSIDE1' }] })
    inside.settle(completion('F0INSIDE01'))
    expect((await reply).isError).toBeUndefined()

    expect(fileEndAnswers(recording)).toEqual([{ kind: 'confirmed', channel: A_ALL, file: 'F0INSIDE01' }])
    expectOwnPostPairs(recording, 2)
  })

  test('observing a client twice wraps its completion once; a bound upload hears each resolved completion once and a rejected one not at all, with the caller\'s results unchanged', async () => {
    const stub = makeStubSlack({ leakMarker: LEAK_SENTINEL })
    const client = stub.web
    observeFileCompletions(client)
    const wrapped = client.files.completeUploadExternal
    observeFileCompletions(client)
    expect(client.files.completeUploadExternal).toBe(wrapped)
    const heard: unknown[] = []
    const upload = () => client.filesUploadV2({ channel_id: A_ALL, file: Buffer.from('data'), filename: 'data.txt' })

    const result = await withFileCompletions((response) => heard.push(response), upload)
    expect(heard).toEqual([{ ok: true, files: [{ id: 'F0STUB0001' }] }])
    expect(result).toEqual({ ok: true, files: heard } as any)

    stub.script.completeUpload.push({ kind: 'platform', error: 'internal_error' })
    const rejected = await withFileCompletions((response) => heard.push(response), upload).catch((err: unknown) => err)
    expect(rejected).toMatchObject({ code: 'slack_webapi_platform_error', data: { error: 'internal_error' } })
    expect(heard).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// reply without an own-post observer
// ---------------------------------------------------------------------------

describe('reply without an own-post observer', () => {
  const PARTS = ['QZPART01', 'QZPART02', 'QZPART03']
  const partTs = (n: number) => `1700000000.${String(n).padStart(6, '0')}`

  test.each([2, 3])('a failure at text chunk %i of 3 reports the confirmed prefix, posts no part twice and logs one operator line without the reply\'s text', async (failing) => {
    const logged: string[] = []
    const stub = stubOf(h.alpha)
    for (let i = 1; i < failing; i++) stub.script.post.push({ kind: 'ok' })
    stub.script.post.push({ kind: 'platform', error: 'channel_not_found' })
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), {
      ...depsWithReplySettings({ reply_chunk_mode: 'length', reply_chunk_limit: 8 }), log: (line) => void logged.push(line),
    })

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: PARTS.join('') })

    const sent = failing - 1
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent, total: 3, lastTs: partTs(sent), uploaded: 0, files: 0 }, 'channel_not_found'))
    expect(stub.calls.postMessage.map((c) => ('text' in c ? c.text : undefined))).toEqual(PARTS.slice(0, failing))
    expect(logged).toHaveLength(1)
    expect(logged[0]!.startsWith(`[slack] Tool "reply" stopped after a partial post for persona ${renderPersonaRef(h.alpha.name, h.alpha.key)}: sent=${sent}/3 uploaded=0/0: `)).toBe(true)
    expect(logged[0]).toContain('channel_not_found')
    for (const part of PARTS) expect(logged[0]).not.toContain(part)
    expect(h.lines.filter((l) => l.includes('partial post'))).toEqual([])
    assertNoLeak({ result, lines: logged })
  })

  test('a reply with text and a file posts each part once, reports success, clears its ack and logs nothing', async () => {
    const stub = stubOf(h.alpha)
    observeFileCompletions(stub.web)
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const file = join(h.inboxDir, 'one.txt')
    writeFileSync(file, 'one')
    const consumedAt: Array<{ posts: number; uploads: number }> = []
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), {
      ...h.deps,
      consumeAck: (key, channel, ts, remove) => {
        consumedAt.push({ posts: stub.calls.postMessage.length, uploads: stub.calls.filesUploadV2.length })
        return remove ? consumeAck(key, channel, ts, remove) : consumeAck(key, channel, ts)
      },
      clientFor: (key) => {
        const s = h.clients.get(key)
        return s ? asWebClient(watchWebClientAuth(s.web, () => {})) : undefined
      },
    })

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [file], message_id: MSG_TS })

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toBe(`Sent 1 message(s) + 1 file(s) to ${A_ALL} [ts: ${partTs(1)}]`)
    expect([stub.calls.postMessage.length, stub.calls.filesUploadV2.length, stub.calls.completeUploadExternal.length]).toEqual([1, 1, 1])
    expect(stub.calls.reactionsRemove).toEqual([REMOVE_EYES])
    // The text's own success clears the ack, before the upload starts.
    expect(consumedAt).toEqual([{ posts: 1, uploads: 0 }])
    expect(slackCallCount(stubOf(h.beta))).toBe(0)
    expect(h.lines).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Per-call own-post observation through the real reply tool
// ---------------------------------------------------------------------------

function openReply(deps: SessionToolDeps = h.deps, persona = h.alpha) {
  return openSession(registerSession(persona.working_directory, persona.key, makeTransport(), makeServer()), deps)
}

function replyFile(name = 'one.txt', content = name) {
  const path = join(h.inboxDir, name)
  writeFileSync(path, content)
  return path
}

/** Keep the delivered reaction's original name even though reply settings now say eyes. */
async function captureReplyAck(stub: StubSlack, key: string) {
  const args = { channel: A_ALL, timestamp: MSG_TS, name: 'hourglass' }
  await addDeliveryAck(key, A_ALL, MSG_TS,
    () => stub.web.reactions.add(args), () => stub.web.reactions.remove(args))
}

/** Drain the in-memory MCP transport, without a wall-clock delay. Disk waits on `io` are awaited, not counted. */
async function replyReached(done: () => boolean, io?: DurableIoSettle) {
  for (let i = 0; i < 50 && !done();) {
    if (io?.busy()) { await io.next(); continue }
    await new Promise(resolve => setImmediate(resolve)); i++
  }
  expect(done()).toBe(true)
}

describe('reply own-post call boundaries', () => {
  test.each((['strict', 'open', 'DM'] as const).flatMap(mode => [0, 1].map(sent => ({ mode, sent }))))(
    'b.sh3 $mode: unknown text after $sent confirmed parts stops all later parts and reports uncertainty', async ({ mode, sent }) => {
      if (mode === 'DM') applyPersona(h.alpha, true)
      if (mode === 'open') { h.mode = 'open'; applyOpenAlpha(false, { ack_reaction: h.alpha.ack_reaction }) }
      const target = mode === 'DM' ? 'U0USER001' : mode === 'open' ? UNCONFIGURED : A_ALL
      const channel = mode === 'DM' ? stubOpenedDmId(target) : target
      const where = mode === 'DM' ? `${channel} (the DM with ${target})` : channel
      const stub = stubOf(h.alpha), recording = makeRecordingOwnPostObserver()
      const textTs = '1700000000.000001'
      trackAck(h.alpha.key, channel, MSG_TS)
      const consumed: unknown[][] = []
      const deps = depsWithReplySettings({ reply_chunk_mode: 'length', reply_chunk_limit: 3 })
      const session = await openReply({ ...deps, ownPosts: recording.observer,
        ...(mode === 'open' ? { getChannelMode: () => h.mode } : {}),
        consumeAck: (...args) => { consumed.push(args); return args[3] ? consumeAck(args[0], args[1], args[2], args[3], args[4]) : consumeAck(args[0], args[1], args[2]) },
      })
      if (sent) stub.script.post.push({ kind: 'ok', result: { ts: textTs } })
      stub.script.post.push(sent ? { kind: 'http', status: 503 } : { kind: 'network' })
      const files = [replyFile('one.bin'), replyFile('two.bin')]
      const result = await session.call('reply', { reply_in: 'channel', chat_id: target, text: 'aaabbbccc', files, message_id: MSG_TS })
      expect(stub.calls.postMessage.map(call => [call.channel, 'text' in call ? call.text : undefined])).toEqual(['aaa', 'bbb'].slice(0, sent + 1).map(text => [channel, text]))
      expect(stub.calls.filesUploadV2).toEqual([])
      expect(stub.calls.conversationsHistory).toEqual([])
      expect(stub.calls.conversationsReplies).toEqual([])
      expect(stub.calls.reactionsRemove).toEqual(sent ? [{ channel, timestamp: MSG_TS, name: 'eyes' }] : [])
      expect(consumed).toHaveLength(sent)
      expect(recording.calls.filter(c => c.kind === 'end').map(c => c.answer)).toEqual([
        ...(sent ? [{ kind: 'confirmed' as const, channel, ts: textTs }] : []), { kind: 'no-answer' as const },
      ])
      expectOwnPostPairs(recording, sent + 1)
      expect(stubOf(h.beta).callLog).toEqual([])
      expect(result).toEqual({ isError: true, content: [{ type: 'text', text:
        `Tool "reply" stopped because the Slack outcome is unknown: text part ${sent + 1} of 3 may already be in Slack. Confirmed: ${sent} of 3 message(s) to ${where}${sent ? ` [ts: ${textTs}]` : ''}; 0 of 2 file(s) uploaded. No remaining parts were sent. Check with fetch_messages before resending.` }] })
      assertNoLeak({ result, lines: h.lines })
    },
  )

  test.each([false, true])('b.sh3 unknown aggregate upload after text=%s preserves only confirmed text and consumes no extra ack', async text => {
    const stub = stubOf(h.alpha), recording = makeRecordingOwnPostObserver()
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    stub.script.upload.push({ kind: 'timeout' })
    const consumed: unknown[][] = []
    const session = await openReply({ ...h.deps, ownPosts: recording.observer,
      consumeAck: (...args) => { consumed.push(args); return args[3] ? consumeAck(args[0], args[1], args[2], args[3], args[4]) : consumeAck(args[0], args[1], args[2]) },
    })
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: text ? 'here' : '', files: [replyFile()], message_id: MSG_TS })
    expect(stub.calls.postMessage).toHaveLength(text ? 1 : 0)
    expect(stub.calls.filesUploadV2).toHaveLength(1)
    expect(consumed).toHaveLength(text ? 1 : 0)
    expect(stub.calls.reactionsRemove).toEqual(text ? [REMOVE_EYES] : [])
    expect(fileEndAnswers(recording)).toEqual([{ kind: 'no-answer' }])
    expectOwnPostPairs(recording, text ? 2 : 1)
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text:
      `Tool "reply" stopped because the Slack outcome is unknown: the unconfirmed file upload may already be in Slack. Confirmed: ${text ? '1 of 1' : '0 of 0'} message(s) to ${A_ALL}${text ? ' [ts: 1700000000.000001]' : ''}; 0 of 1 file(s) uploaded. No remaining parts were sent. Check with fetch_messages before resending.` }] })
  })

  test('b.sh3 exact unknown-result builder examples', async () => {
    // Resolve only inside this test so an absent new export cannot hide the
    // behavioral baseline regressions above.
    const { replyOutcomeUnknownText } = await import('../src/registry.ts')
    expect(replyOutcomeUnknownText({ where: 'C0TARGET', sent: 0, total: 2, uploaded: 0, files: 0 }, { kind: 'text', index: 1 })).toBe(
      'Tool "reply" stopped because the Slack outcome is unknown: text part 1 of 2 may already be in Slack. Confirmed: 0 of 2 message(s) to C0TARGET. No remaining parts were sent. Check with fetch_messages before resending.')
    expect(replyOutcomeUnknownText({ where: 'C0TARGET', sent: 1, total: 3, lastTs: '1700000000.000001', uploaded: 0, files: 2 }, { kind: 'text', index: 2 })).toBe(
      'Tool "reply" stopped because the Slack outcome is unknown: text part 2 of 3 may already be in Slack. Confirmed: 1 of 3 message(s) to C0TARGET [ts: 1700000000.000001]; 0 of 2 file(s) uploaded. No remaining parts were sent. Check with fetch_messages before resending.')
    expect(replyOutcomeUnknownText({ where: 'C0TARGET', sent: 1, total: 1, lastTs: '1700000000.000001', uploaded: 1, files: 2 }, { kind: 'upload' })).toBe(
      'Tool "reply" stopped because the Slack outcome is unknown: the unconfirmed file upload may already be in Slack. Confirmed: 1 of 1 message(s) to C0TARGET [ts: 1700000000.000001]; 1 of 2 file(s) uploaded. No remaining parts were sent. Check with fetch_messages before resending.')
  })

  test.each(['channel', 'opened DM'] as const)('%s: three chunks and two files have independent operations, exact content and ready gates', async targetKind => {
    const stub = stubOf(h.alpha), gates = Array.from({ length: 5 }, holdOwnPostReady)
    const recording = makeRecordingOwnPostObserver(gates.map(gate => ({ ready: gate.ready })))
    const files = [replyFile('one.bin', 'é'), replyFile('two.bin', 'three')]
    const target = targetKind === 'channel' ? A_ALL : 'U0USER001'
    const channel = targetKind === 'channel' ? A_ALL : stubOpenedDmId(target)
    if (targetKind === 'opened DM') applyPersona(h.alpha, true)
    trackAck(h.alpha.key, channel, MSG_TS)
    const atAck: string[][] = []
    const session = await openReply({
      ...depsWithReplySettings({ reply_chunk_mode: 'length', reply_chunk_limit: 3 }), ownPosts: recording.observer,
      consumeAck: (...args) => { atAck.push(recording.calls.map(c => c.kind)); return args[3] ? consumeAck(args[0], args[1], args[2], args[3]) : consumeAck(args[0], args[1], args[2]) },
    })
    const pending = session.call('reply', { reply_in: 'thread', chat_id: target, text: 'aaabbbccc', thread_ts: MSG_TS, message_id: MSG_TS, files })
    try {
      for (let i = 0; i < gates.length; i++) {
        await replyReached(() => recording.calls.filter(c => c.kind === 'start').length === i + 1)
        // Each chunk ends before the next starts; the files' operations all start before their one upload.
        const ended = Math.min(i, 3)
        expect(recording.calls.map(c => c.kind)).toEqual([...Array.from({ length: ended }, () => ['start', 'end'] as const).flat(), ...Array.from({ length: i + 1 - ended }, () => 'start' as const)])
        expect(stub.calls.postMessage.length + stub.calls.filesUploadV2.length).toBe(ended)
        gates[i]!.resolve()
      }
      const result = await pending
      expect(result.isError).toBeUndefined()
      expectOwnPostPairs(recording, 5)
      expect(recording.calls.filter(c => c.kind === 'start').map(({ key, surface, target, content }) => ({ key, surface, target, content }))).toEqual([
        ...['aaa', 'bbb', 'ccc'].map(text => ({ key: h.alpha.key, surface: 'text' as const, target: { channel, parent: MSG_TS }, content: { kind: 'text' as const, text } })),
        ...([['one.bin', 2], ['two.bin', 5]] as const).map(([name, size]) => ({ key: h.alpha.key, surface: 'file' as const, target: { channel, parent: MSG_TS }, content: { kind: 'file' as const, name, size } })),
      ])
      expect(stub.calls.postMessage).toEqual(['aaa', 'bbb', 'ccc'].map(text => ({ channel, text, thread_ts: MSG_TS, unfurl_links: false, unfurl_media: false })))
      expect(stub.calls.filesUploadV2).toEqual([{ channel_id: channel, file_uploads: fileUploads('one.bin', 'two.bin'), thread_ts: MSG_TS }] as any)
      expect(recording.calls.filter(c => c.kind === 'end').map(c => c.answer)).toEqual([
        ...[1, 2, 3].map(n => ({ kind: 'confirmed' as const, channel, ts: `1700000000.00000${n}` })),
        ...[1, 2].map(n => ({ kind: 'confirmed' as const, channel, file: `F0STUB000${n}` })),
      ])
      expect(atAck).toEqual([['start', 'end']])
      expect(stub.calls.reactionsRemove).toEqual([{ channel, timestamp: MSG_TS, name: 'eyes' }])
    } finally { for (const gate of gates) gate.resolve(); await pending }
  })

  test('the upload guard rechecks after ready and ends a refused operation before returning the existing refusal', async () => {
    const gate = holdOwnPostReady(), recording = makeRecordingOwnPostObserver([{}, { ready: gate.ready }])
    const file = replyFile(), checked: number[] = [], stub = stubOf(h.alpha)
    let refuse = false
    const session = await openReply({ ...h.deps, ownPosts: recording.observer, assertSendable(path) {
      checked.push(stub.calls.filesUploadV2.length)
      h.deps.assertSendable(path)
      if (refuse) throw new Error('file is no longer sendable')
    } })
    const pending = session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'here', files: [file] })
    try {
      await replyReached(() => recording.calls.length === 3)
      expect(checked).toEqual([0])
      expect(stub.calls.filesUploadV2).toHaveLength(0)
      refuse = true; gate.resolve()
      const result = await pending
      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toBe(`file is no longer sendable The reply text was already posted (1 message(s) to ${A_ALL} [ts: 1700000000.000001]); none of the 1 file(s) were uploaded.`)
      expect(checked).toEqual([0, 0])
      expect(fileEndAnswers(recording)).toEqual([{ kind: 'failed', code: OWN_POST_UPLOAD_REFUSED }])
      expectOwnPostPairs(recording, 2)
      expect(stub.calls.filesUploadV2).toHaveLength(0)
    } finally { gate.resolve(); await pending }
  })

  test.each([
    ['platform', { kind: 'platform', error: 'not_in_channel' }, { kind: 'failed', code: 'not_in_channel' }],
    ['request', { kind: 'network' }, { kind: 'no-answer' }],
    ['abort', { kind: 'reject', value: slackAbortError() }, { kind: 'no-answer' }],
    ['missing timestamp', { kind: 'ok', result: { ts: undefined } }, { kind: 'no-answer' }],
  ] as const)('a text %s answer ends once before returning', async (_label, outcome, answer) => {
    const recording = makeRecordingOwnPostObserver(), stub = stubOf(h.alpha)
    stub.script.post.push(outcome)
    const session = await openReply({ ...h.deps, ownPosts: recording.observer })
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL })
    expect(recording.calls.filter(c => c.kind === 'end').map(c => c.answer)).toEqual([answer])
    expectOwnPostPairs(recording, 1)
    expect(stub.calls.postMessage).toHaveLength(1)
    expect(result.isError).toBe(outcome.kind === 'ok' ? undefined : true)
  })

  test.each([
    ['platform', { kind: 'platform', error: 'file_upload_failed' }, { kind: 'failed', code: 'file_upload_failed' }],
    ['request', { kind: 'network' }, { kind: 'no-answer' }],
    ['abort', { kind: 'reject', value: slackAbortError() }, { kind: 'no-answer' }],
    ['missing file', { kind: 'ok', result: { files: [] } }, { kind: 'no-answer' }],
  ] as const)('an upload %s answer ends its operation once', async (_label, outcome, answer) => {
    const recording = makeRecordingOwnPostObserver(), stub = stubOf(h.alpha)
    stub.script.upload.push(outcome)
    const session = await openReply({ ...h.deps, ownPosts: recording.observer })
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files: [replyFile()] })
    expect(fileEndAnswers(recording)).toEqual([answer])
    expectOwnPostPairs(recording, 1)
    expect(stub.calls.filesUploadV2).toHaveLength(1)
    expect(result.isError).toBe(outcome.kind === 'ok' ? undefined : true)
  })
})

describe('reply bookkeeping faults preserve posting and reaction cleanup', () => {
  const faults = ['no observer', 'owner start throws', 'owner end throws', 'start throws', 'end throws', 'undefined operation', 'ready rejects'] as const
  function observer(fault: typeof faults[number]): OwnPostObserver | undefined {
    const error = new Error(sentinelInMessage('bookkeeping'))
    if (fault === 'no observer') return undefined
    if (fault === 'owner start throws' || fault === 'owner end throws') {
      const recording = makeRecordingOwnPostObserver()
      return createOwnPostObserver(() => ({
        startOperation: (...args) => { if (fault === 'owner start throws') throw error; return recording.observer.start(...args) },
        endOperation() { throw error },
      }))
    }
    const step = fault === 'start throws' ? { throwStart: error }
      : fault === 'end throws' ? { throwEnd: error }
      : fault === 'undefined operation' ? { start: 'undefined' as const }
      : { ready: Promise.reject(error).catch(() => { throw error }) }
    // Rejections are handled at creation as well as by the surface's await.
    if (step.ready) void step.ready.catch(() => {})
    return makeRecordingOwnPostObserver(Array.from({ length: 5 }, () => step)).observer
  }

  test.each([...faults])('%s: three chunks and two files still post once and clear the ack on the first success', async fault => {
    const stub = stubOf(h.alpha), atAck: Array<[number, number]> = []
    await captureReplyAck(stub, h.alpha.key)
    const session = await openReply({ ...depsWithReplySettings({ reply_chunk_mode: 'length', reply_chunk_limit: 4 }), ownPosts: observer(fault),
      consumeAck: (...args) => { atAck.push([stub.calls.postMessage.length, stub.calls.filesUploadV2.length]); return args[3] ? consumeAck(args[0], args[1], args[2], args[3]) : consumeAck(args[0], args[1], args[2]) },
    })
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'aaaabbbbcccc', files: [replyFile(), replyFile('two.txt')], message_id: MSG_TS })
    expect(result).toEqual({ content: [{ type: 'text', text: `Sent 3 message(s) + 2 file(s) to ${A_ALL} [ts: 1700000000.000003]` }] })
    expect(stub.calls.postMessage.map(c => 'text' in c ? c.text : undefined)).toEqual(['aaaa', 'bbbb', 'cccc'])
    expect(stub.calls.filesUploadV2).toHaveLength(1)
    expect(atAck).toEqual([[1, 0]])
    expect(stub.calls.reactionsRemove).toEqual([{ ...REMOVE_EYES, name: 'hourglass' }])
    expect(h.lines).toEqual([])
  })

  test.each([...faults])('%s: a later upload failure keeps completed parts and the first text success clears the ack', async fault => {
    const stub = stubOf(h.alpha)
    observeFileCompletions(stub.web)
    stub.uploadGroups.push(2)
    stub.script.completeUpload.push({ kind: 'ok' }, { kind: 'platform', error: 'file_upload_failed' })
    await captureReplyAck(stub, h.alpha.key)
    const session = await openReply({ ...h.deps, ownPosts: observer(fault) })
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL, files: [replyFile(), replyFile('two.txt')], message_id: MSG_TS })
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent: 1, total: 1, lastTs: '1700000000.000001', uploaded: 1, files: 2 }, 'file_upload_failed'))
    expect(stub.calls.postMessage).toHaveLength(1)
    expect(stub.calls.filesUploadV2).toHaveLength(1)
    expect(stub.calls.reactionsRemove).toEqual([{ ...REMOVE_EYES, name: 'hourglass' }])
    expect(h.lines).toHaveLength(1)
    expect(h.lines[0]).toContain('sent=1/1 uploaded=1/2:')
    expect(h.lines[0]).toContain('file_upload_failed')
    assertNoLeak({ result, lines: h.lines })
  })

  test.each([...faults])('%s: a later text failure preserves the partial result, log and ack cleanup', async fault => {
    const stub = stubOf(h.alpha)
    stub.script.post.push({ kind: 'ok' }, { kind: 'platform', error: 'channel_not_found' })
    await captureReplyAck(stub, h.alpha.key)
    const session = await openReply({ ...depsWithReplySettings({ reply_chunk_mode: 'length', reply_chunk_limit: LEAK_SENTINEL.length }), ownPosts: observer(fault) })
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL.repeat(3), files: [replyFile()], message_id: MSG_TS })
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent: 1, total: 3, lastTs: '1700000000.000001', uploaded: 0, files: 1 }, 'channel_not_found'))
    expect(stub.calls.postMessage.map(c => 'text' in c ? c.text : undefined)).toEqual([LEAK_SENTINEL, LEAK_SENTINEL])
    expect(stub.calls.filesUploadV2).toHaveLength(0)
    expect(stub.calls.reactionsRemove).toEqual([{ ...REMOVE_EYES, name: 'hourglass' }])
    expect(h.lines).toHaveLength(1)
    expect(h.lines[0]).toContain('sent=1/3 uploaded=0/1:')
    expect(h.lines[0]).toContain('channel_not_found')
    assertNoLeak({ result, lines: h.lines })
  })
})

// ---------------------------------------------------------------------------
// Reply joins through the server's real owner composition
// ---------------------------------------------------------------------------

describe('reply joins through real Thread Memory', () => {
  beforeEach(() => mkdirSync(join(h.dir, 'owner')))
  const ROOT = '1700000100.000001', PARENT = '1700000100.000002', OTHER = '1700000100.000003'
  const options = { membership: { channels: [{ id: A_ALL, delivery: 'thread_hybrid' as const }] } }

  async function openOwner(owner: OwnPostHarness, key = 'alpha', overrides: Partial<SessionToolDeps> = {}) {
    const persona = owner.sources.persona(key)!, stub = owner.members.h.stub(owner.members.h.p(key))
    observeFileCompletions(stub.web)
    const entry = registerSession(persona.working_directory, key, makeTransport(), makeServer(), owner.authority.incarnation(key))
    const session = await openSession(entry, {
      ...h.deps, getPersona: key => supportedPersonaFor(owner.authority.config(), key), getChannelMode: () => channelModeOf(owner.authority.config()),
      getChannelDelivery: () => owner.choices, readChannelMembership: owner.members.membership.read,
      clientFor: owner.members.h.clientFor, ownPosts: owner.observer, ...overrides,
    })
    return { session, stub }
  }

  const registrations = (owner: OwnPostHarness) => owner.events.filter(event => event.type === 'registered')
  const outcomes = (owner: OwnPostHarness, key = 'alpha') => owner.records(key).filter(record => record.kind === 'post-outcome')
  async function finish(owner: OwnPostHarness) {
    try { assertNoLeak({ results: h.results, lines: h.lines, owner: owner.captured() }) } finally { await owner.close() }
    expect(owner.clock.pendingCount()).toBe(0)
  }

  // Uploads as new channel messages: the server's lookup runner over the same owner.
  const FILE = slackFileId(1), SHARE = '1700000100.000004', LATER = '1700000100.000005'
  const lookupOptions = { ...options, lookups: true }
  const historyCalls = (stub: StubSlack) => stub.callLog.filter(call => call.method === 'conversations.history')
  /** Each confirmed decision's thread and join, in order: the text's, then the upload's. */
  const confirmations = (owner: OwnPostHarness) => owner.events.filter(e => e.type === 'decided' && e.outcome?.kind === 'confirmed')
    .map(e => [e.outcome!.thread, e.outcome!.joined])
  /** P's own share of FILE at `ts` in `channel`, with the sentinel in its file name and text. */
  const ownShare = (stub: StubSlack, ts: string, channel = A_ALL) =>
    makeOwnFileShare({ identity: stub.identity, channel, ts, fileIds: [FILE], name: `${LEAK_SENTINEL}.txt`, text: LEAK_SENTINEL })
  /** A_ALL's history: the reply's text at ROOT, then P's own share of FILE at each of `shares`. */
  function history(stub: StubSlack, ...shares: string[]) {
    stub.responders.history = makePagedThread(1 + shares.length, { rootTs: ROOT, channel: A_ALL, identity: stub.identity,
      message: (i): PagedMessageSpec => i === 0 ? { ts: ROOT, author: 'own-user', placement: 'channel', text: LEAK_SENTINEL, file: false }
        : { ts: shares[i - 1], author: 'own-user', placement: 'channel', fileIds: [FILE], file: { name: `${LEAK_SENTINEL}.txt`, size: LEAK_SENTINEL.length } },
    }).respondHistory
  }
  /** The observer, delivering P's own share Event the moment an upload confirms, before the runner's next turn. */
  const shareAtCompletion = (owner: OwnPostHarness, stub: StubSlack): OwnPostObserver => ({ start: owner.observer.start,
    end(operation, answer) {
      owner.observer.end(operation, answer)
      if (answer.kind === 'confirmed' && answer.file) owner.lookups!.ownMessage('alpha', ownShare(stub, SHARE))
    } })
  const sent = (files: number, ts: string) => ({ content: [{ type: 'text', text: `Sent 1 message(s) + ${files} file(s) to ${A_ALL} [ts: ${ts}]` }] })

  test('three top-level chunks join three roots in memory and on reopen; each has its own saved intent and outcome', async () => {
    let owner = await makeOwnPostHarness(join(h.dir, 'owner'), options)
    try {
      const { session, stub } = await openOwner(owner, 'alpha', { getReplySettings: () => ({ ...REPLY_SETTINGS, reply_chunk_mode: 'length', reply_chunk_limit: LEAK_SENTINEL.length }) })
      const roots = [ROOT, PARENT, OTHER]
      stub.script.post.push(...roots.map(ts => ({ kind: 'ok' as const, result: { ts } })))
      const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL.repeat(3) })
      expect(result.isError).toBeUndefined()
      expect(stub.calls.postMessage.map(c => 'text' in c ? c.text : undefined)).toEqual(Array(3).fill(LEAK_SENTINEL))
      for (const root of roots) expect(owner.view('alpha', A_ALL, root)).toBe('joined')
      await owner.flush()
      const ids = registrations(owner).map(e => e.operationId)
      expect(new Set(ids).size).toBe(3)
      expect(owner.records().filter(r => r.kind === 'post-intent').map(r => r.operationId)).toEqual(ids)
      expect(outcomes(owner).map(r => [r.operationId, r.outcome])).toEqual(ids.map(id => [id, 'joined']))
      owner = await owner.reopen()
      for (const root of roots) expect(owner.view('alpha', A_ALL, root)).toBe('joined')
      expect(owner.records().filter(r => r.kind === 'join').map(r => r.root).sort()).toEqual([...roots].sort())
    } finally { await finish(owner) }
  })

  test.each(['mapped parent', 'Slack thread takes precedence', 'parent upload'] as const)('%s joins the real root; a subsequent reply there writes no new intent', async kind => {
    let owner = await makeOwnPostHarness(join(h.dir, 'owner'), options)
    try {
      await owner.storeSlack('alpha', { channel: A_ALL, ts: PARENT, key: { chat_id: A_ALL, ts: PARENT }, thread_ts: ROOT })
      const { session, stub } = await openOwner(owner)
      const first = makeDeferredWebApiCall()
      stub.script.post.push(first.outcome)
      const isFile = kind === 'parent upload'
      const pending = session.call('reply', { reply_in: 'thread', chat_id: A_ALL, text: LEAK_SENTINEL, thread_ts: PARENT, ...(isFile ? { files: [replyFile()] } : {}) })
      await replyReached(() => stub.calls.postMessage.length === 1, owner.io.durable)
      expect(owner.read.pendingOwnPosts('alpha', A_ALL)).toMatchObject([{ root: ROOT }])
      // Let the text have no answer so the file, rather than the text, establishes the join.
      first.settle({ kind: 'ok', result: isFile ? { ts: undefined } : { ts: OTHER, ...(kind === 'Slack thread takes precedence' ? { message: { thread_ts: OTHER } } : {}) } })
      expect((await pending).isError).toBeUndefined()
      const expected = kind === 'Slack thread takes precedence' ? OTHER : ROOT
      expect(owner.view('alpha', A_ALL, expected)).toBe('joined')
      expect(owner.view('alpha', A_ALL, PARENT)).toBe('not-joined')
      await owner.flush()
      const before = owner.records(), eventCount = registrations(owner).length
      expect((await session.call('reply', { reply_in: 'thread', chat_id: A_ALL, text: 'again', thread_ts: expected })).isError).toBeUndefined()
      await owner.flush()
      expect(owner.records()).toEqual(before)
      expect(registrations(owner)).toHaveLength(eventCount)
      expect(outcomes(owner).map(r => r.outcome)).toEqual(['joined'])
      owner = await owner.reopen()
      expect(owner.view('alpha', A_ALL, expected)).toBe('joined')
    } finally { await finish(owner) }
  })

  // An explicit channel choice uploads as a new channel message, with or without text.
  test('a new-message upload remains pending for its thread even when completion shares name a root', async () => {
    const owner = await makeOwnPostHarness(join(h.dir, 'owner'), options)
    try {
      const { session, stub } = await openOwner(owner)
      stub.script.completeUpload.push({ kind: 'ok', result: { files: [{ id: 'F0AWAIT001', shares: { public: { [A_ALL]: [{ ts: OTHER, thread_ts: PARENT }] } } }] } })
      expect((await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files: [replyFile()] })).isError).toBeUndefined()
      expect(stub.calls.postMessage).toHaveLength(0)
      expect(owner.view('alpha', A_ALL, OTHER)).toBe('not-joined')
      expect(owner.view('alpha', A_ALL, PARENT)).toBe('not-joined')
      expect(owner.read.pendingOwnPosts('alpha', A_ALL)).toMatchObject([{ state: 'awaiting-thread' }])
      expect(owner.owner.awaitingUploads('alpha', A_ALL)).toMatchObject([{ file: 'F0AWAIT001' }])
      await owner.flush()
      expect(registrations(owner)).toHaveLength(1)
      expect(outcomes(owner)).toEqual([])
      expect(owner.memory.unresolvedIntents('alpha')).toHaveLength(1)
    } finally { await finish(owner) }
  })

  test.each(['Event', 'history'] as const)('a new-message upload joins its own share\'s ts once, learnt by %s, never a completion share\'s root', async source => {
    let owner = await makeOwnPostHarness(join(h.dir, 'owner'), lookupOptions)
    try {
      const stub = owner.members.h.stub(owner.members.h.p('alpha'))
      const { session } = await openOwner(owner, 'alpha', source === 'Event' ? { ownPosts: shareAtCompletion(owner, stub) } : {})
      stub.script.completeUpload.push(completion(FILE, A_ALL, OTHER))
      history(stub) // no share yet
      const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files: [replyFile('one.txt', LEAK_SENTINEL)] })
      expect(result).toEqual({ content: [{ type: 'text', text: `Sent 0 message(s) + 1 file(s) to ${A_ALL}` }] })
      if (source === 'history') {
        // A complete read without the share learns nothing; the next read, once the share is listed, does.
        await replyReached(() => historyCalls(stub).length === 1)
        await owner.flush()
        expect(owner.view('alpha', A_ALL, SHARE)).toBe('not-joined')
        expect(owner.owner.awaitingUploads('alpha', A_ALL)).toMatchObject([{ file: FILE }])
        history(stub, SHARE)
        await owner.clock.advance(metadataRetryDelay(1))
      }
      await owner.flush()
      expect(owner.owner.awaitingUploads('alpha')).toEqual([])
      expect(confirmations(owner)).toEqual([[SHARE, true]])
      expect(owner.view('alpha', A_ALL, SHARE)).toBe('joined')
      for (const ts of [OTHER, LATER]) expect(owner.view('alpha', A_ALL, ts)).toBe('not-joined')
      // A later share Event, and later time, change nothing.
      owner.lookups!.ownMessage('alpha', ownShare(stub, LATER))
      await owner.clock.advance(metadataRetryDelay(2))
      await owner.flush()
      expect(historyCalls(stub)).toHaveLength(source === 'Event' ? 0 : 2)
      expect(confirmations(owner)).toEqual([[SHARE, true]])
      expect(owner.view('alpha', A_ALL, LATER)).toBe('not-joined')
      expect(stub.calls.postMessage).toHaveLength(0)
      expect(stub.calls.filesUploadV2).toHaveLength(1)
      expect(outcomes(owner).map(r => r.outcome)).toEqual(['joined'])
      expect(owner.memory.unresolvedIntents('alpha')).toEqual([])
      owner = await owner.reopen()
      expect(owner.view('alpha', A_ALL, SHARE)).toBe('joined')
      expect(owner.records().filter(r => r.kind === 'join').map(r => r.root)).toEqual([SHARE])
    } finally { await finish(owner) }
  })

  test('a parent-bound upload joins its parent\'s Thread Root and reads no history, even when completion shares name another root', async () => {
    let owner = await makeOwnPostHarness(join(h.dir, 'owner'), lookupOptions)
    try {
      await owner.storeSlack('alpha', { channel: A_ALL, ts: PARENT, key: { chat_id: A_ALL, ts: PARENT }, thread_ts: ROOT })
      const { session, stub } = await openOwner(owner)
      // The text has no answer, so the file, rather than the text, establishes the join.
      stub.script.post.push({ kind: 'ok', result: { ts: undefined } })
      stub.script.completeUpload.push(completion(FILE, A_ALL, OTHER))
      history(stub, SHARE) // even a listed share of the file is never read
      const result = await session.call('reply', { reply_in: 'thread', chat_id: A_ALL, text: LEAK_SENTINEL, thread_ts: PARENT, files: [replyFile('one.txt', LEAK_SENTINEL)] })
      expect(result.isError).toBeUndefined()
      await owner.clock.advance(metadataRetryDelay(2))
      await owner.flush()
      expect(historyCalls(stub)).toEqual([])
      expect(owner.owner.awaitingUploads('alpha')).toEqual([])
      expect(confirmations(owner)).toEqual([[ROOT, true]])
      expect(owner.view('alpha', A_ALL, ROOT)).toBe('joined')
      for (const ts of [PARENT, OTHER, SHARE]) expect(owner.view('alpha', A_ALL, ts)).toBe('not-joined')
      owner = await owner.reopen()
      expect(owner.view('alpha', A_ALL, ROOT)).toBe('joined')
      expect(owner.records().filter(r => r.kind === 'join').map(r => r.root)).toEqual([ROOT])
    } finally { await finish(owner) }
  })

  test('an explicit channel reply joins its text root and separately discovers its top-level file share', async () => {
    let owner = await makeOwnPostHarness(join(h.dir, 'owner'), lookupOptions)
    try {
      const { session, stub } = await openOwner(owner)
      stub.script.post.push({ kind: 'ok', result: { ts: ROOT } })
      stub.script.completeUpload.push(completion(FILE, A_ALL, OTHER))
      history(stub, SHARE)
      const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL, files: [replyFile('one.txt', LEAK_SENTINEL)] })
      expect(result).toEqual(sent(1, ROOT))
      expect(stub.calls.filesUploadV2).toEqual([{ channel_id: A_ALL, file_uploads: fileUploads('one.txt') }] as any)
      await owner.clock.advance(metadataRetryDelay(2))
      await owner.flush()
      expect(historyCalls(stub)).toHaveLength(1)
      expect(owner.owner.awaitingUploads('alpha')).toEqual([])
      expect(registrations(owner)).toHaveLength(2)
      expect(confirmations(owner)).toEqual([[ROOT, true], [SHARE, true]])
      expect(owner.view('alpha', A_ALL, ROOT)).toBe('joined')
      expect(owner.view('alpha', A_ALL, SHARE)).toBe('joined')
      expect(owner.view('alpha', A_ALL, OTHER)).toBe('not-joined')
      owner = await owner.reopen()
      expect(owner.records().filter(r => r.kind === 'join').map(r => r.root)).toEqual([ROOT, SHARE])
    } finally { await finish(owner) }
  })

  test('a refused later chunk records none and leaves earlier roots joined after reopening', async () => {
    let owner = await makeOwnPostHarness(join(h.dir, 'owner'), options)
    try {
      const { session, stub } = await openOwner(owner, 'alpha', { getReplySettings: () => ({ ...REPLY_SETTINGS, reply_chunk_mode: 'length', reply_chunk_limit: LEAK_SENTINEL.length }) })
      stub.script.post.push({ kind: 'ok', result: { ts: ROOT } }, { kind: 'platform', error: 'not_in_channel' })
      await captureReplyAck(stub, 'alpha')
      const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL.repeat(3), message_id: MSG_TS })
      expect(result.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent: 1, total: 3, lastTs: ROOT, uploaded: 0, files: 0 }, 'not_in_channel'))
      expect(stub.calls.postMessage).toHaveLength(2)
      expect(stub.calls.reactionsRemove).toEqual([{ ...REMOVE_EYES, name: 'hourglass' }])
      expect(owner.view('alpha', A_ALL, ROOT)).toBe('joined')
      expect(owner.view('alpha', A_ALL, OTHER)).toBe('not-joined')
      await owner.flush()
      expect(outcomes(owner).map(r => r.outcome)).toEqual(['joined', 'none'])
      owner = await owner.reopen()
      expect(owner.view('alpha', A_ALL, ROOT)).toBe('joined')
      expect(owner.records().filter(r => r.kind === 'join').map(r => r.root)).toEqual([ROOT])
    } finally { await finish(owner) }
  })

  test.each(['off', 'DM', 'dry-run', 'edit_message', 'fetch_messages'] as const)('%s registers no own post, reads no upload thread and writes no Thread Memory records', async action => {
    const owner = await makeOwnPostHarness(join(h.dir, 'owner'), {
      membership: { mode: 'open', channels: [{ id: A_ALL, delivery: 'off' }] },
      memory: { dryRun: action === 'dry-run' }, lookups: true,
    })
    try {
      // Activating thread_hybrid may create its header; the tool must write nothing thereafter.
      if (action !== 'off' && action !== 'DM') expect(owner.threads.choose('thread_hybrid', 'alpha', A_ALL).kind).toBe('applied')
      const recording = makeRecordingOwnPostObserver()
      const { session, stub } = await openOwner(owner, 'alpha', { ownPosts: {
        start(...args) { recording.observer.start(...args); return owner.observer.start(...args) },
        end: owner.observer.end,
      } })
      await owner.flush()
      const before = owner.records()
      owner.io.reset()
      if (action === 'dry-run') process.env['SLACK_DRY_RUN'] = '1'
      const target = action === 'DM' ? 'D0DIRECT1' : A_ALL
      const tool = action === 'edit_message' || action === 'fetch_messages' ? action : 'reply'
      const posts = action === 'off' || action === 'DM'
      if (posts) stub.script.completeUpload.push(completion(FILE, target))
      // A dry run builds no lookup runner, as the server does.
      expect(owner.lookups === undefined).toBe(action === 'dry-run')
      const args = tool === 'reply' ? { ...TOOL_ARGS.reply(target), files: [replyFile('one.txt', LEAK_SENTINEL)] } : TOOL_ARGS[tool](target)
      const result = await session.call(tool, args)
      expect(result.isError).toBeUndefined()
      expect(recording.calls).toHaveLength(posts ? 2 : 0)
      expect(stub.calls.postMessage).toHaveLength(posts ? 1 : 0)
      expect(stub.calls.filesUploadV2).toHaveLength(posts ? 1 : 0)
      // P's own share of the upload resolves nothing here either.
      if (posts) owner.lookups!.ownMessage('alpha', ownShare(stub, SHARE, target))
      await owner.clock.advance(metadataRetryDelay(1))
      expect(historyCalls(stub)).toHaveLength(tool === 'fetch_messages' ? 1 : 0)
      expect(registrations(owner)).toEqual([])
      expect(owner.read.pendingOwnPosts('alpha', target)).toEqual([])
      expect(owner.owner.awaitingUploads('alpha')).toEqual([])
      await owner.flush()
      expect(owner.records()).toEqual(before)
      expect(owner.io.writes()).toEqual([])
      if (before.length === 0) expect(existsSync(threadPath(owner.stateDir))).toBe(false)
      for (const ts of [ROOT, SHARE]) expect(owner.view('alpha', target, ts)).not.toBe('joined')
    } finally { await finish(owner) }
  })

  test('two personas sharing the same bot identity join only the roots their own replies create', async () => {
    let owner = await makeOwnPostHarness(join(h.dir, 'owner'), { ...options, membership: { ...options.membership, names: ['alpha', 'beta'] }, start: false })
    try {
      const a = owner.members.h.stub(owner.members.h.p('alpha')), b = owner.members.h.stub(owner.members.h.p('beta'))
      Object.assign(b.identity, a.identity)
      b.script.botsInfo.push({ kind: 'ok', result: { bot: { id: a.identity.botId, user_id: a.identity.botUserId, app_id: a.identity.appId, deleted: false } } })
      await owner.start()
      expect(owner.members.h.identityFor('alpha')).toEqual(owner.members.h.identityFor('beta'))
      const alpha = await openOwner(owner), beta = await openOwner(owner, 'beta')
      a.script.post.push({ kind: 'ok', result: { ts: ROOT } }); b.script.post.push({ kind: 'ok', result: { ts: OTHER } })
      for (const result of await Promise.all([alpha.session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL }), beta.session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'beta' })])) expect(result.isError).toBeUndefined()
      const check = () => {
        expect(owner.view('alpha', A_ALL, ROOT)).toBe('joined'); expect(owner.view('alpha', A_ALL, OTHER)).toBe('not-joined')
        expect(owner.view('beta', A_ALL, OTHER)).toBe('joined'); expect(owner.view('beta', A_ALL, ROOT)).toBe('not-joined')
      }
      check(); await owner.flush()
      expect(outcomes(owner)).toHaveLength(1); expect(outcomes(owner, 'beta')).toHaveLength(1)
      owner = await owner.reopen(); check()
    } finally { await finish(owner) }
  })

  test.each(['intent', 'outcome', 'unreadable'] as const)('%s failure cannot stop or repeat chunks/uploads, change the result, or delay reaction cleanup', async failure => {
    const dir = join(h.dir, 'owner')
    let owner = await makeOwnPostHarness(dir, options)
    try {
      if (failure === 'unreadable') {
        await owner.close()
        const io = threadFsControls(dir); io.fail('readFileSync')
        owner = await makeOwnPostHarness(dir, { membership: { ...options.membership, reopen: true }, memory: { reopen: true, fs: io } })
        expect(owner.memory.store('alpha')?.readable).toBe(false)
      } else if (failure === 'intent') owner.io.fail('writeSync')
      const readyFlags: boolean[] = []
      const { session, stub } = await openOwner(owner, 'alpha', {
        getReplySettings: () => ({ ...REPLY_SETTINGS, reply_chunk_mode: 'length', reply_chunk_limit: LEAK_SENTINEL.length }),
        ownPosts: { start(...args) { const start = owner.observer.start(...args); readyFlags.push(!!start?.ready); return start }, end: owner.observer.end },
      })
      const held = makeDeferredWebApiCall()
      stub.script.post.push(held.outcome, { kind: 'ok', result: { ts: OTHER } })
      await captureReplyAck(stub, 'alpha')
      const pending = session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL.repeat(2), files: [replyFile(), replyFile('two.txt')], message_id: MSG_TS })
      await replyReached(() => stub.calls.postMessage.length === 1, owner.io.durable)
      if (failure === 'outcome') owner.io.fail('writeSync')
      held.settle({ kind: 'ok', result: { ts: ROOT } })
      const result = await pending
      expect(result).toEqual({ content: [{ type: 'text', text: `Sent 2 message(s) + 2 file(s) to ${A_ALL} [ts: ${OTHER}]` }] })
      expect(stub.calls.postMessage.map(c => 'text' in c ? c.text : undefined)).toEqual([LEAK_SENTINEL, LEAK_SENTINEL])
      expect(stub.calls.filesUploadV2).toHaveLength(1)
      expect(stub.calls.reactionsRemove).toEqual([{ ...REMOVE_EYES, name: 'hourglass' }])
      expect(owner.view('alpha', A_ALL, ROOT)).toBe('joined')
      expect(owner.view('alpha', A_ALL, OTHER)).toBe('joined')
      // The explicit channel choice registers both text chunks and both top-level files.
      expect(registrations(owner)).toHaveLength(4)
      if (failure === 'unreadable') expect(readyFlags).toEqual([false, false, false, false])
      await owner.flush()
      expect(owner.threads.events.some(e => e.type === (failure === 'unreadable' ? 'read-failed' : 'append-failed'))).toBe(true)
      expect(h.lines).toEqual([])
      stub.script.post.push({ kind: 'ok', result: { ts: PARENT } }, { kind: 'platform', error: 'not_in_channel' })
      const partial = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: LEAK_SENTINEL.repeat(3), files: [replyFile('later.txt')] })
      expect(partial.isError).toBe(true)
      expect(partial.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent: 1, total: 3, lastTs: PARENT, uploaded: 0, files: 1 }, 'not_in_channel'))
      expect(stub.calls.postMessage).toHaveLength(4)
      expect(stub.calls.filesUploadV2).toHaveLength(1)
      expect(owner.view('alpha', A_ALL, PARENT)).toBe('joined')
      expect(h.lines).toHaveLength(1)
      expect(h.lines[0]).toContain('sent=1/3 uploaded=0/1:')
      expect(h.lines[0]).toContain('not_in_channel')
    } finally { await finish(owner) }
  })

  test.each(['hung', 'failing', 'appends failing'] as const)('upload read %s: every part posts once; the result, partial-failure text and ack cleanup are unchanged', async fault => {
    const owner = await makeOwnPostHarness(join(h.dir, 'owner'), lookupOptions)
    try {
      const { session, stub } = await openOwner(owner)
      stub.uploadGroups.push(2)
      stub.script.completeUpload.push(completion(FILE), { kind: 'platform', error: 'file_upload_failed' })
      if (fault === 'hung') stub.script.history.push({ kind: 'never' })
      else if (fault === 'failing') stub.script.history.push({ kind: 'platform', error: 'channel_not_found' })
      else { history(stub, SHARE); owner.io.fail('writeSync') }
      await captureReplyAck(stub, 'alpha')
      // Files only, so the upload is a new channel message whose thread is read.
      const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: '', files: [replyFile('one.txt', LEAK_SENTINEL), replyFile('two.txt')], message_id: MSG_TS })
      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toBe(replyPartialFailureText({ where: A_ALL, sent: 0, total: 0, uploaded: 1, files: 2 }, 'file_upload_failed'))
      // Past a hung attempt's deadline and its retry.
      await owner.clock.advance(THREAD_MEMORY_LOOKUP_DEADLINE_MS + metadataRetryDelay(1))
      await owner.flush()
      expect(stub.calls.postMessage).toHaveLength(0)
      expect(stub.calls.filesUploadV2).toHaveLength(1)
      expect(stub.calls.reactionsRemove).toEqual([{ ...REMOVE_EYES, name: 'hourglass' }])
      expect(h.lines).toHaveLength(1)
      expect(h.lines[0]).toContain('sent=0/0 uploaded=1/2:')
      expect(h.lines[0]).toContain('file_upload_failed')
      expect(historyCalls(stub)).toHaveLength(fault === 'hung' ? 2 : 1)
      expect(owner.owner.awaitingUploads('alpha')).toHaveLength(fault === 'hung' ? 1 : 0)
      expect(owner.view('alpha', A_ALL, SHARE)).toBe(fault === 'appends failing' ? 'joined' : 'not-joined')
      expect(owner.lookups!.events).toMatchObject(fault === 'failing' ? [{ kind: 'joins-lost', key: 'alpha', channel: A_ALL, threads: [] }] : [])
      if (fault === 'appends failing') {
        expect(owner.threads.events.some(e => e.type === 'append-failed')).toBe(true)
        expect(confirmations(owner)).toEqual([[SHARE, true]])
      }
    } finally { await finish(owner) }
  })
})

// ---------------------------------------------------------------------------
// Ack reaction removal
// ---------------------------------------------------------------------------

/** Register persona `p`'s session and open a client on it over `overrides` of `REPLY_SETTINGS`. */
function openWithSettings(p: Persona, overrides: Partial<ReplySettings> = {}) {
  return openSession(registerSession(p.working_directory, p.key, makeTransport(), makeServer()), depsWithReplySettings(overrides))
}

/** Beta Bot also lists A_ALL, so both personas may reply in one shared channel (). */
function shareAlphaChannelWithBeta(): void {
  applyPersona(h.beta, h.beta.dm.enabled, { channels: [...h.beta.channels, { id: A_ALL, delivery: 'all' }] })
}

/** The one `reactions.remove` a reply to MSG_TS in A_ALL makes, with the harness personas' `PERSONA_ACK`. */
const REMOVE_EYES = { channel: A_ALL, timestamp: MSG_TS, name: PERSONA_ACK }

/** Apply Alpha Bot with its Effective Delivered Reaction `ack`, as `getPersona` returns it now. */
function applyAlphaAck(ack: PersonaReaction): void {
  applyPersona(h.alpha, h.alpha.dm.enabled, { ack_reaction: ack })
}

/** Record Alpha Bot's Reactions In Force with Delivered Reaction `ack`, as its last Launch Call would. */
function recordAlphaAck(ack: PersonaReaction): void {
  recordReactionsInForce({ key: h.alpha.key, queued_ack_reaction: 'beehive', ack_reaction: ack })
}

// The reaction name is the replying persona's Delivered Reaction In Force:
// its recorded Reactions In Force, else the applied persona's Effective
// `ack_reaction`; never the server-wide `SERVER_WIDE_ACK` that every
// `getReplySettings` here also returns. The tracker is keyed by
// (persona, conversation, ts): a reply consumes only its own
// persona's entry and removes the reaction through its own client.
describe('reply — ack reaction removal', () => {
  test.each<[string, () => void, string]>([
    ['its applied Effective ack_reaction, no record', () => {}, PERSONA_ACK],
    ['another applied Effective ack_reaction, no record', () => applyAlphaAck('white_check_mark'), 'white_check_mark'],
    ['its recorded Reactions In Force over a differing applied value', () => recordAlphaAck('tada'), 'tada'],
    ['a recorded emoji over an applied Off', () => { recordAlphaAck('tada'); applyAlphaAck(false) }, 'tada'],
  ])("a tracked ack is removed once, by the persona's own Delivered Reaction In Force (%s), through the persona's client; a second reply does not remove it again", async (_label, arrange, name) => {
    arrange()
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const session = await openWithSettings(h.alpha)

    await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'first', message_id: MSG_TS })
    await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'second', message_id: MSG_TS })

    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([{ channel: A_ALL, timestamp: MSG_TS, name }])
    expect(slackCallCount(stubOf(h.beta))).toBe(0)
  })

  test('a failing reactions.remove does not fail the reply', async () => {
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    stubOf(h.alpha).web.reactions.remove = async () => {
      throw new Error('reaction_not_found')
    }
    const session = await openPersonaSession(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'hi', message_id: MSG_TS })

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toStartWith('Sent 1 message(s)')
  })

  // Each row tracks an entry for Alpha Bot, so a reply that ignored the
  // message, the missing message_id or the persona's Delivered Reaction Off
  // would remove it (an Off removed by name would call Slack with `false`;
  // one read from the server-wide settings would remove `SERVER_WIDE_ACK`).
  test.each<[string, string, () => void, Record<string, unknown>]>([
    ['an ack tracked for another message only', '1700000000.000999', () => {}, { chat_id: A_ALL, text: 'hi', message_id: MSG_TS }],
    ['reply without message_id', MSG_TS, () => {}, { chat_id: A_ALL, text: 'hi' }],
    ["the persona's applied Delivered Reaction Off, no record", MSG_TS, () => applyAlphaAck(false), { chat_id: A_ALL, text: 'hi', message_id: MSG_TS }],
    ["the persona's recorded Delivered Reaction Off over an applied emoji", MSG_TS, () => recordAlphaAck(false), { chat_id: A_ALL, text: 'hi', message_id: MSG_TS }],
  ])('%s → the reply posts and no reactions.remove call', async (_label, trackedTs, arrange, args) => {
    arrange()
    trackAck(h.alpha.key, A_ALL, trackedTs)
    const session = await openWithSettings(h.alpha)

    const result = await session.call('reply', { reply_in: 'channel', ...args })

    expect(result.isError).toBeUndefined()
    expect(stubOf(h.alpha).calls.postMessage).toHaveLength(1)
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([])
    expect(stubOf(h.alpha).callLog.map((c) => c.method)).toEqual(['chat.postMessage'])
    expect(stubOf(h.beta).callLog).toEqual([])
  })

  test("with the persona's Delivered Reaction Off the reply still consumes its tracked entry: a later reply after the reaction comes back On removes nothing", async () => {
    applyAlphaAck(false)
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const session = await openWithSettings(h.alpha)

    await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'first', message_id: MSG_TS })
    applyAlphaAck(PERSONA_ACK)
    await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'second', message_id: MSG_TS })

    expect(stubOf(h.alpha).calls.postMessage).toHaveLength(2)
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([])
  })

  test("two personas tracking one message: A's reply removes only A's reaction, through A's client, then B's reply removes only B's, through B's", async () => {
    shareAlphaChannelWithBeta()
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    trackAck(h.beta.key, A_ALL, MSG_TS)
    const alpha = await openWithSettings(h.alpha)
    const beta = await openWithSettings(h.beta)

    await alpha.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'from alpha', message_id: MSG_TS })

    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(stubOf(h.beta).calls.reactionsRemove).toEqual([])

    await beta.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'from beta', message_id: MSG_TS })

    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(stubOf(h.beta).calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(stubOf(h.beta).calls.postMessage.map((c) => c.channel)).toEqual([A_ALL])
  })

  // Alpha's Delivered Reaction is applied, Beta's recorded; each differs from
  // the other and from `SERVER_WIDE_ACK`, so a reply that used another
  // persona's or the server-wide name would show it.
  test("two personas with different Delivered Reactions tracking one message: each reply removes only its own persona's name, through its own client", async () => {
    shareAlphaChannelWithBeta()
    applyAlphaAck('white_check_mark')
    recordReactionsInForce({ key: h.beta.key, queued_ack_reaction: 'beehive', ack_reaction: 'tada' })
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    trackAck(h.beta.key, A_ALL, MSG_TS)
    const alpha = await openWithSettings(h.alpha)
    const beta = await openWithSettings(h.beta)

    await alpha.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'from alpha', message_id: MSG_TS })
    await beta.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'from beta', message_id: MSG_TS })

    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([{ channel: A_ALL, timestamp: MSG_TS, name: 'white_check_mark' }])
    expect(stubOf(h.beta).calls.reactionsRemove).toEqual([{ channel: A_ALL, timestamp: MSG_TS, name: 'tada' }])
  })

  test("a reply whose message_id only another persona tracked removes nothing on any client; that persona's own reply still removes it", async () => {
    shareAlphaChannelWithBeta()
    trackAck(h.beta.key, A_ALL, MSG_TS)
    const alpha = await openWithSettings(h.alpha)
    const beta = await openWithSettings(h.beta)

    const result = await alpha.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'from alpha', message_id: MSG_TS })

    expect(result.isError).toBeUndefined()
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([])
    expect(stubOf(h.beta).callLog).toEqual([])

    await beta.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'from beta', message_id: MSG_TS })

    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([])
    expect(stubOf(h.beta).calls.reactionsRemove).toEqual([REMOVE_EYES])
  })

  // Beta Bot also tracks the message, so a reply that removed per chunk would
  // show a second removal even if it consumed another persona's entry.
  test('a multi-chunk reply cancels the tracked message_id at first success and removes its own reaction exactly once', async () => {
    shareAlphaChannelWithBeta()
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    trackAck(h.beta.key, A_ALL, MSG_TS)
    const consumed: { key: string; channel: string; ts: string; posts: number }[] = []
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), {
      ...depsWithReplySettings({ reply_chunk_limit: 5 }),
      consumeAck: (key, channel, ts, remove) => {
        consumed.push({ key, channel, ts, posts: stubOf(h.alpha).calls.postMessage.length })
        return remove ? consumeAck(key, channel, ts, remove) : consumeAck(key, channel, ts)
      },
    })

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'one\ntwo\nthree', message_id: MSG_TS })

    expect(result.content[0]!.text).toStartWith(`Sent 3 message(s) to ${A_ALL}`)
    expect(consumed).toEqual([{ key: h.alpha.key, channel: A_ALL, ts: MSG_TS, posts: 1 }])
    expect(stubOf(h.alpha).calls.postMessage.map(c => 'text' in c ? c.text : undefined)).toEqual(['one\n', 'two\n', 'three'])
    const methods = stubOf(h.alpha).callLog.map(c => c.method)
    expect(methods.indexOf('reactions.remove')).toBeGreaterThan(methods.indexOf('chat.postMessage'))
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(stubOf(h.beta).callLog).toEqual([])
  })
})

// A react on the triggering message answers it like a correlated reply.
describe('react — ack reaction removal', () => {
  test("a react removes only its own persona's tracked ack, once, through its own client", async () => {
    shareAlphaChannelWithBeta()
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    trackAck(h.beta.key, A_ALL, MSG_TS)
    const alpha = await openWithSettings(h.alpha)

    expect((await alpha.call('react', TOOL_ARGS.react(A_ALL))).isError).toBeUndefined()
    await alpha.call('react', { ...TOOL_ARGS.react(A_ALL), emoji: 'tada' })

    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(stubOf(h.beta).callLog).toEqual([])
    expect(consumeAck(h.beta.key, A_ALL, MSG_TS)).toBe(true)
  })

  test.each(['Slack failure', 'dry run'] as const)('a react ending in %s consumes nothing', async outcome => {
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    if (outcome === 'Slack failure') stubOf(h.alpha).script.reactionsAdd.push({ kind: 'platform', error: 'invalid_name' })
    else process.env['SLACK_DRY_RUN'] = '1'
    const session = await openWithSettings(h.alpha)

    const result = await session.call('react', TOOL_ARGS.react(A_ALL))

    expect(result.isError === true).toBe(outcome === 'Slack failure')
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([])
    expect(consumeAck(h.alpha.key, A_ALL, MSG_TS)).toBe(true)
  })

  test("a react with the ack's own emoji succeeds on already_reacted and keeps that reaction", async () => {
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    stubOf(h.alpha).script.reactionsAdd.push({ kind: 'platform', error: 'already_reacted' })
    const session = await openWithSettings(h.alpha)

    const result = await session.call('react', { ...TOOL_ARGS.react(A_ALL), emoji: 'eyes' })

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toBe(`Reacted :eyes: to ${MSG_TS}`)
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([])
    expect(consumeAck(h.alpha.key, A_ALL, MSG_TS)).toBe(false)
  })
})

// SR-6.1/SR-6.4: a successful react claims its answer through the ack
// tracker. Only the first answer for the message and emoji, with the bot user
// ID read with the client before the add, reaches onReactClaimed. With the
// real react hand-off bound to it (`makeWorker`), the winning call's result
// returns before the detached read (SR-6.2, SR-6.5), the read runs on the
// captured client, and a losing, failed, refused or dry-run call reads nothing.
describe('react — the first-answer claim and onReactClaimed', () => {
  const BOT_USER = 'U0ALPHABOT'
  const REACTED = { content: [{ type: 'text', text: `Reacted :thumbsup: to ${MSG_TS}` }] }
  const ANSWER: Record<'ok' | 'already_reacted', SettledWebApiOutcome> = {
    ok: { kind: 'ok' },
    already_reacted: { kind: 'platform', error: 'already_reacted' },
  }

  /** Yield promise turns, never time, until `condition` holds; fails after a bound. */
  async function turnsUntil(condition: () => boolean): Promise<void> {
    const clock = createFakeClock()
    for (let round = 0; round < 20 && !condition(); round++) await clock.flush()
    expect(condition()).toBe(true)
  }

  /**
   * Alpha's session with its confirmed bot user ID and a recording
   * onReactClaimed (`told`) that passes each claim on to `worker`, then `over`.
   */
  async function claimSession(over: Partial<SessionToolDeps> = {}, worker?: HandoffWorker) {
    const told: ReactClaimContext[] = []
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), {
      ...h.deps, getBotUserId: () => BOT_USER, onReactClaimed: (claim) => { told.push(claim); worker?.handoff.onReactClaimed(claim) }, ...over,
    })
    return { ...session, told }
  }

  const BETA_BOT = 'U0BETABOT'
  /** Virtual time when the winning react's answer is observed, and the event ts Beta's intake must get for it. */
  const OBSERVED_MS = 1700000000123
  const OBSERVED_TS = '1700000000.123000'
  /** Content the read passes over and a raw error carries; no line may hold one. */
  const MARKERS = { body: 'reacted-body-marker', error: 'raw-error-marker' }
  /** The reacted message as Alpha's read returns it: Beta's Tool Post, its text beside its author. */
  const BETA_POST: SettledWebApiOutcome = { kind: 'ok', result: { messages: [{ type: 'message', ts: MSG_TS, user: BETA_BOT, text: `${MARKERS.body} ${LEAK_SENTINEL}` }] } }

  type HandoffWorker = ReactHandoffFixture
  const workers: HandoffWorker[] = []

  /**
   * The real react hand-off over the harness, as main builds it: the applied
   * personas (`h.personas`) and confirmed bot users read at each use, a fake
   * clock, a recording intake for A and its lines on console.error.
   */
  function makeWorker(): HandoffWorker {
    const worker = makeReactHandoffFixture({
      getAppliedPersonas: () => [...h.personas.values()],
      identities: new Map([[h.alpha.key, BOT_USER], [h.beta.key, BETA_BOT]]),
      clock: createFakeClock({ start: OBSERVED_MS }),
      log: line => console.error(line),
    })
    workers.push(worker)
    return worker
  }

  afterEach(async () => {
    for (const w of workers.splice(0)) await drainReactHandoff(w)
    for (const marker of Object.values(MARKERS)) expect(h.lines.join('\n')).not.toContain(marker)
  })

  /** What Beta's intake gets for Alpha's winning react, written out. */
  const handedToBeta = (): { key: string; input: BotToolReactionInput } => ({
    key: h.beta.key,
    input: {
      change: 'added', reactorUserId: BOT_USER, reactorPersonaName: 'Alpha Bot', emoji: 'thumbsup',
      channel: A_ALL, messageTs: MSG_TS, eventTs: OBSERVED_TS, messageAuthorUserId: BETA_BOT,
    },
  })

  /** Every message read on any persona's client. */
  const reads = () => [...h.clients.values()].flatMap((stub) => stub.calls.conversationsReplies)

  test.each(
    ([['already_reacted', 'already_reacted'], ['ok', 'already_reacted'], ['already_reacted', 'ok']] as const)
      .flatMap(([first, second]) => (['first', 'second'] as const).map((add) => [first, second, add] as const)),
  )('overlapping reacts answered %s, then %s (the %s add answering first): only the first answer to arrive reaches onReactClaimed', async (first, second, add) => {
    const stub = stubOf(h.alpha)
    const adds = [makeDeferredWebApiCall(), makeDeferredWebApiCall()]
    for (const held of adds) stub.script.reactionsAdd.push(held.outcome)
    const { call, told } = await claimSession()
    // What onReactClaimed had seen when each call returned, in completion order.
    const done: { told: number; result: ToolResult }[] = []
    const calls = [0, 1].map(() => call('react', TOOL_ARGS.react(A_ALL)).then((result) => { done.push({ told: told.length, result }) }))
    try {
      await turnsUntil(() => stub.calls.reactionsAdd.length === 2)
      expect({ told: told.length, done: done.length }).toEqual({ told: 0, done: 0 })
      const [answersFirst, answersSecond] = add === 'first' ? [adds[0]!, adds[1]!] : [adds[1]!, adds[0]!]
      answersFirst.settle(ANSWER[first])
      await turnsUntil(() => done.length === 1)
      answersSecond.settle(ANSWER[second])
      await Promise.all(calls)
    } finally {
      for (const held of adds) if (!held.settled) held.settle()
      await Promise.allSettled(calls)
    }
    expect(done).toEqual([{ told: 1, result: REACTED }, { told: 1, result: REACTED }])
    expect(told.map(({ persona, client, ...rest }) => rest)).toEqual([{ botUserId: BOT_USER, chatId: A_ALL, messageId: MSG_TS, emoji: 'thumbsup' }])
    expect(told[0]!.persona).toBe(h.alpha)
    expect(told[0]!.client).toBe(asWebClient(stub.web))
    expect(stubOf(h.beta).callLog).toEqual([])
  })

  test("an injected claim is asked once per successful react with the persona's key, target and emoji; its false answer reaches onReactClaimed before any promise turn, its true answer never does, so the losing react's hand-off reads nothing", async () => {
    const events: string[] = [], asked: Parameters<typeof claimReactAnswer>[] = [], told: ReactClaimContext[] = []
    const w = makeWorker()
    stubOf(h.alpha).script.replies.push(BETA_POST)
    const { call } = await claimSession({
      consumeAck: (key, channel, ts, remove, kept) => {
        events.push('consumeAck')
        return remove ? consumeAck(key, channel, ts, remove, kept) : consumeAck(key, channel, ts)
      },
      claimReactAnswer: (...args) => {
        asked.push(args)
        const held = claimReactAnswer(...args)
        events.push(`claim:${held}`)
        queueMicrotask(() => events.push('turn'))
        return held
      },
      onReactClaimed: (claim) => { events.push('claimed'); told.push(claim); w.handoff.onReactClaimed(claim) },
    })

    expect(await call('react', TOOL_ARGS.react(A_ALL))).toEqual(REACTED)
    expect(await call('react', TOOL_ARGS.react(A_ALL))).toEqual(REACTED)
    await w.clock.advance(1)
    await turnsUntil(() => w.intakes.length > 0)
    await w.clock.advance(NAME_LOOKUP_TIMEOUT_MS)

    expect(events).toEqual(['claim:false', 'claimed', 'turn', 'claim:true', 'turn'])
    expect(asked.map((args) => args.slice(0, 4))).toEqual([0, 1].map(() => [h.alpha.key, A_ALL, MSG_TS, 'thumbsup']))
    expect(asked.map((args) => typeof args[4])).toEqual(['function', 'function'])
    expect(told).toHaveLength(1)
    expect(stubOf(h.beta).callLog).toEqual([])
    expect({ reads: reads().length, intakes: w.intakes }).toEqual({ reads: 1, intakes: [handedToBeta()] })
  })

  test("clientFor and getBotUserId are read together after onReplyCall, before the add; a client and bot user ID swapped while the add is held never reach the winning context or its hand-off's read and intake", async () => {
    const events: string[] = [], told: ReactClaimContext[] = []
    const key = h.alpha.key, original = stubOf(h.alpha), add = original.web.reactions.add
    original.web.reactions.add = (args) => { events.push('reactions.add'); return add(args) }
    const held = makeDeferredWebApiCall()
    original.script.reactionsAdd.push(held.outcome)
    original.script.replies.push(BETA_POST)
    const w = makeWorker()
    let botUser = BOT_USER
    const { call } = await claimSession({
      onReplyCall: async () => { events.push('onReplyCall') },
      clientFor: (k) => { events.push(`clientFor:${k}`); queueMicrotask(() => events.push('turn')); return h.deps.clientFor(k) },
      getBotUserId: (k) => { events.push(`getBotUserId:${k}`); return botUser },
      onReactClaimed: (claim) => { told.push(claim); w.handoff.onReactClaimed(claim) },
    })

    const reacting = call('react', TOOL_ARGS.react(A_ALL))
    try {
      await turnsUntil(() => original.calls.reactionsAdd.length === 1)
      expect(events.slice(0, 3)).toEqual(['onReplyCall', `clientFor:${key}`, `getBotUserId:${key}`])
      expect(events.indexOf('reactions.add')).toBeGreaterThan(2)
      const replacement = makeStubSlack({ token: fakeToken(BOT_TOKEN_PREFIX, 'alpha-2'), leakMarker: LEAK_SENTINEL })
      h.clients.set(key, replacement)
      botUser = 'U0SWAPPED'
      w.identities.set(key, botUser)
      held.settle()
      expect(await reacting).toEqual(REACTED)
      await w.clock.advance(1)
      await turnsUntil(() => w.intakes.length > 0)
      expect(replacement.callLog).toEqual([])
    } finally {
      if (!held.settled) held.settle()
      await Promise.allSettled([reacting])
      await w.handoff.stop()
    }
    expect(told).toHaveLength(1)
    expect(told[0]!.client).toBe(asWebClient(original.web))
    expect(told[0]!.botUserId).toBe(BOT_USER)
    expect(events.filter((e) => /^(clientFor|getBotUserId):/.test(e))).toEqual([`clientFor:${key}`, `getBotUserId:${key}`])
    // The hand-off read on the client and reacted as the bot user captured with the claim.
    expect(original.callLog.map((c) => c.method)).toEqual(['reactions.add', 'conversations.replies'])
    expect(original.calls.conversationsReplies.map(({ channel, ts }) => ({ channel, ts }))).toEqual([{ channel: A_ALL, ts: MSG_TS }])
    expect(w.intakes).toEqual([handedToBeta()])
  })

  test.each<[string, Pick<SessionToolDeps, 'getBotUserId'>]>([
    ['no getBotUserId', {}],
    ['getBotUserId answering undefined', { getBotUserId: () => undefined }],
    ['getBotUserId answering an empty ID', { getBotUserId: () => '' }],
  ])('%s: a successful react still makes its one real claim, returns its result, records its reply call and removes its ack, and tells onReactClaimed nothing, so its hand-off reads nothing', async (_label, identity) => {
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const asked: boolean[] = [], replyCalls: string[] = [], told: ReactClaimContext[] = []
    const w = makeWorker()
    const session = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), {
      ...h.deps, ...identity,
      onReplyCall: (key) => { replyCalls.push(key) },
      claimReactAnswer: (...args) => { const held = claimReactAnswer(...args); asked.push(held); return held },
      onReactClaimed: (claim) => { told.push(claim); w.handoff.onReactClaimed(claim) },
    })

    expect(await session.call('react', TOOL_ARGS.react(A_ALL))).toEqual(REACTED)
    await turnsUntil(() => stubOf(h.alpha).calls.reactionsRemove.length > 0)
    const fired = await w.clock.advance(NAME_LOOKUP_TIMEOUT_MS)

    expect({ asked, replyCalls, told, removed: stubOf(h.alpha).calls.reactionsRemove, fired, reads: reads(), intakes: w.intakes })
      .toEqual({ asked: [false], replyCalls: [h.alpha.key], told: [], removed: [REMOVE_EYES], fired: 0, reads: [], intakes: [] })
    expect(claimReactAnswer(h.alpha.key, A_ALL, MSG_TS, 'thumbsup')).toBe(true)
  })

  test.each(['Slack failure', 'scope refusal', 'dry run'] as const)('a react ending in %s makes no claim, tells onReactClaimed nothing and its hand-off reads nothing', async (outcome) => {
    const asked: Parameters<typeof claimReactAnswer>[] = []
    if (outcome === 'Slack failure') stubOf(h.alpha).script.reactionsAdd.push({ kind: 'platform', error: 'invalid_name' })
    if (outcome === 'dry run') process.env['SLACK_DRY_RUN'] = '1'
    const target = outcome === 'scope refusal' ? B_CHANNEL : A_ALL
    const w = makeWorker()
    const { call, told } = await claimSession({ claimReactAnswer: (...args) => { asked.push(args); return claimReactAnswer(...args) } }, w)

    const result = await call('react', TOOL_ARGS.react(target))
    const fired = await w.clock.advance(NAME_LOOKUP_TIMEOUT_MS)

    expect(result.isError === true).toBe(outcome !== 'dry run')
    expect({ asked, told, fired, reads: reads(), intakes: w.intakes }).toEqual({ asked: [], told: [], fired: 0, reads: [], intakes: [] })
    expect(claimReactAnswer(h.alpha.key, target, MSG_TS, 'thumbsup')).toBe(false)
  })

  test('a react with no onReactClaimed still records its answer: the same react afterwards with the callback is not first, another emoji is', async () => {
    const plain = await openSession(registerSession(h.alpha.working_directory, h.alpha.key, makeTransport(), makeServer()), { ...h.deps, getBotUserId: () => BOT_USER })
    expect(await plain.call('react', TOOL_ARGS.react(A_ALL))).toEqual(REACTED)
    const { call, told } = await claimSession()

    expect(await call('react', TOOL_ARGS.react(A_ALL))).toEqual(REACTED)
    expect(told).toEqual([])
    expect((await call('react', { ...TOOL_ARGS.react(A_ALL), emoji: 'tada' })).isError).toBeUndefined()
    expect(told.map((claim) => claim.emoji)).toEqual(['tada'])
  })

  test.each<[string, Partial<SessionToolDeps>]>([
    ['onReactClaimed throws', { onReactClaimed: () => { throw new Error('hand-off failed') } }],
    ['the claim throws', { claimReactAnswer: () => { throw new Error('claim failed') } }],
  ])('%s: the react returns its exact success result and no first answer is invented', async (_label, over) => {
    const { call, told } = await claimSession(over)

    expect(await call('react', TOOL_ARGS.react(A_ALL))).toEqual(REACTED)
    expect(told).toEqual([])
  })

  test('a held legacy ack removal delays neither onReactClaimed nor the result, and its later failure changes neither', async () => {
    trackAck(h.alpha.key, A_ALL, MSG_TS)
    const removal = makeDeferredWebApiCall()
    stubOf(h.alpha).script.reactionsRemove.push(removal.outcome)
    let removalWork: Promise<unknown> | undefined
    const claims: boolean[] = []
    const removals: string[] = []
    const { call, told } = await claimSession({
      claimReactAnswer: (key, channel, ts, emoji, remove) => {
        const held = claimReactAnswer(key, channel, ts, emoji, async () => {
          removalWork = remove!()
          try { await removalWork } catch (error) {
            removals.push('failed')
            throw error
          }
        })
        claims.push(held)
        return held
      },
    })

    try {
      const result = await call('react', TOOL_ARGS.react(A_ALL))
      expect(result).toEqual(REACTED)
      expect(told).toHaveLength(1)
      await turnsUntil(() => stubOf(h.alpha).calls.reactionsRemove.length > 0)
      expect(removal.settled).toBe(false)
      removal.settle({ kind: 'platform', error: 'internal_error' })
      await turnsUntil(() => removals.length === 1)
    } finally {
      if (!removal.settled) removal.settle()
      await Promise.allSettled([removalWork])
    }
    expect({ claims, removals, results: h.results }).toEqual({ claims: [false], removals: ['failed'], results: [REACTED] })
    expect(told).toHaveLength(1)
    expect(told[0]!.client).toBe(asWebClient(stubOf(h.alpha).web))
    expect(stubOf(h.alpha).calls.reactionsRemove).toEqual([REMOVE_EYES])
    expect(allCallLogs()).toEqual({ [h.alpha.key]: ['reactions.add', 'reactions.remove'], [h.beta.key]: [] })
  })

  test("with the real hand-off bound, the winning react's exact result returns before its read is due; the read then runs on Alpha's captured client, and Beta, not subscribed to the conversation, gets the whole bot-tool input while the result stays as returned", async () => {
    const w = makeWorker()
    const stub = stubOf(h.alpha)
    const read = makeDeferredWebApiCall()
    stub.script.replies.push(read.outcome)
    w.releases.push(() => { if (!read.settled) read.settle() })
    let answerIntake: (result: BotToolReactionIntakeResult) => void = () => {}
    w.answer = () => new Promise((resolve) => { answerIntake = resolve })
    w.releases.push(() => answerIntake({ status: 'stored', seq: 1 }))
    const { call } = await claimSession({ onReactClaimed: w.handoff.onReactClaimed })

    const result = await call('react', TOOL_ARGS.react(A_ALL))
    expect(result).toEqual(REACTED)
    expect(w.clock.pending().map((t) => t.delayMs)).toEqual([0])
    expect({ calls: allCallLogs(), intakes: w.intakes }).toEqual({ calls: { [h.alpha.key]: ['reactions.add'], [h.beta.key]: [] }, intakes: [] })

    await w.clock.advance(1)
    expect(stub.calls.conversationsReplies.map(({ channel, ts }) => ({ channel, ts }))).toEqual([{ channel: A_ALL, ts: MSG_TS }])
    expect(w.intakes).toEqual([])
    read.settle(BETA_POST)
    await turnsUntil(() => w.intakes.length > 0)
    expect(w.intakes).toEqual([handedToBeta()])
    expect(h.beta.channels.map((c) => c.id)).not.toContain(A_ALL)
    expect(h.results).toEqual([REACTED])

    answerIntake({ status: 'stored', seq: 1 })
    await w.handoff.stop()
    expect(result).toEqual(REACTED)
    expect({ results: h.results, lines: h.lines, calls: allCallLogs() })
      .toEqual({ results: [REACTED], lines: [], calls: { [h.alpha.key]: ['reactions.add', 'conversations.replies'], [h.beta.key]: [] } })
  })

  test.each<[string, ReactionHandoffFailureReason]>([
    ["Alpha's read of the reacted message is rejected", 'read-failed'],
    ["Beta's intake rejects the hand-off", 'handoff-rejected'],
  ])("%s: the successful react's result is unchanged, one content-free line names the failure, no notice is posted and nothing retries", async (_label, reason) => {
    const w = makeWorker()
    const raw = new Error(`${MARKERS.error} ${LEAK_SENTINEL}`)
    const readFails = reason === 'read-failed'
    stubOf(h.alpha).script.replies.push(readFails ? { kind: 'reject', value: raw } : BETA_POST)
    w.answer = () => Promise.reject(raw)
    const { call } = await claimSession({ onReactClaimed: w.handoff.onReactClaimed })

    const result = await call('react', TOOL_ARGS.react(A_ALL))
    await w.clock.advance(1)
    await turnsUntil(() => h.lines.length > 0)
    await w.clock.advance(NAME_LOOKUP_TIMEOUT_MS * 2)

    expect({ result, results: h.results }).toEqual({ result: REACTED, results: [REACTED] })
    expect(h.lines).toEqual([buildReactionHandoffFailedLine({
      reactor: { key: h.alpha.key, name: h.alpha.name },
      ...(readFails ? {} : { receiver: { key: h.beta.key, name: h.beta.name } }),
      chat_id: A_ALL, message_ts: MSG_TS, reason,
    })])
    expect(w.intakes).toEqual(readFails ? [] : [handedToBeta()])
    expect(allCallLogs()).toEqual({ [h.alpha.key]: ['reactions.add', 'conversations.replies'], [h.beta.key]: [] })
    expect(w.clock.pendingCount()).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Reply chunking by the server-wide settings
// ---------------------------------------------------------------------------

const LINE_A = 'a'.repeat(1999)
const LINE_B = 'b'.repeat(1999)
const LINE_C = 'c'.repeat(1999)
/** 25 characters on four lines. */
const PHONETIC = 'alpha\nbravo\ncharlie\ndelta'

// `reply_chunk_limit` and `reply_chunk_mode` come from the server-wide settings
// `{}` keeps the harness's, which are the config's
// defaults (4000, `newline`). `chunkText`'s own edge cases are in server.test.ts.
describe('reply — chunking by the server-wide settings', () => {
  test.each<[string, Partial<ReplySettings>, string, string[]]>([
    ['no chunk settings, 5999 characters on three lines: retain split newline', {}, `${LINE_A}\n${LINE_B}\n${LINE_C}`, [`${LINE_A}\n${LINE_B}\n`, LINE_C]],
    ['no chunk settings, exactly 4000 characters: one post', {}, `${LINE_A}\n${'b'.repeat(2000)}`, [`${LINE_A}\n${'b'.repeat(2000)}`]],
    ['length, limit 12: split at exactly 12 characters', { reply_chunk_mode: 'length', reply_chunk_limit: 12 }, PHONETIC, ['alpha\nbravo\n', 'charlie\ndelt', 'a']],
    ['newline, limit 12: retain newlines and keep fitting lines together', { reply_chunk_mode: 'newline', reply_chunk_limit: 12 }, PHONETIC, ['alpha\nbravo\n', 'charlie\n', 'delta']],
    ['newline, limit 4: hard-split an oversized line', { reply_chunk_mode: 'newline', reply_chunk_limit: 4 }, 'abcdefgh\n ', ['abcd', 'efgh', '\n ']],
    ['newline, limit 4: keep CRLF bytes', { reply_chunk_mode: 'newline', reply_chunk_limit: 4 }, 'a\r\nb\r\n', ['a\r\n', 'b\r\n']],
    ['newline, limit 3: keep whitespace-only chunks', { reply_chunk_mode: 'newline', reply_chunk_limit: 3 }, ' \n\n \t\r\n ', [' \n\n', ' \t\r', '\n ']],
    ['length, limit 2: count Unicode code points', { reply_chunk_mode: 'length', reply_chunk_limit: 2 }, 'a😀b🦊c', ['a😀', 'b🦊', 'c']],
    ['newline, limit 2: keep Unicode and newline boundaries', { reply_chunk_mode: 'newline', reply_chunk_limit: 2 }, '😀\n🦊🚀\n ', ['😀\n', '🦊🚀', '\n ']],
    ['length, limit 1: never split a surrogate pair', { reply_chunk_mode: 'length', reply_chunk_limit: 1 }, '😀🦊', ['😀', '🦊']],
    ['newline, limit 1: never split a surrogate pair', { reply_chunk_mode: 'newline', reply_chunk_limit: 1 }, '😀🦊', ['😀', '🦊']],
  ])('%s', async (_label, overrides, text, expected) => {
    const { reply_chunk_limit: limit } = { ...REPLY_SETTINGS, ...overrides }
    const session = await openWithSettings(h.alpha, overrides)

    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text })

    expect(result.isError).toBeUndefined()
    expect(result.content[0]!.text).toStartWith(`Sent ${expected.length} message(s) to ${A_ALL}`)
    const posts = stubOf(h.alpha).calls.postMessage as Array<{ channel: string; text: string }>
    expect(posts.map((p) => p.text)).toEqual(expected)
    expect(posts.map((p) => p.channel)).toEqual(expected.map(() => A_ALL))
    expect(posts.filter((p) => Array.from(p.text).length > limit)).toEqual([])
    expect(posts.map((p) => p.text).join('')).toBe(text)
    expect(posts.flatMap((p) => Array.from(p.text))).toEqual(Array.from(text))
    expect(stubOf(h.beta).callLog).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Tool list and MCP instructions
// ---------------------------------------------------------------------------

describe('tool list and instructions', () => {
  test('reply advertises a required explicit choice and conditional thread timestamp without a default', async () => {
    const { client } = await openPersonaSession(h.alpha)
    const tool = (await client.listTools()).tools.find(t => t.name === 'reply')!
    const properties = tool.inputSchema.properties as Record<string, any>
    expect(tool.inputSchema.required).toEqual(['chat_id', 'text', 'reply_in'])
    expect(properties.reply_in.enum).toEqual(['channel', 'thread'])
    expect(Object.hasOwn(properties.reply_in, 'default')).toBe(false)
    expect(properties.thread_ts.description).toContain('required for reply_in="thread"')
    expect(properties.thread_ts.description).toContain('omit for reply_in="channel"')
    expect(properties.files.description).toContain('with or without text')
    expect(properties.message_id.description).toContain('never chooses a place')
  })

  test('b.1pn: offered reply files description explains protected paths', async () => {
    const { client } = await openPersonaSession(h.alpha)
    const { tools } = await client.listTools()
    const description = (tools.find(t => t.name === 'reply')!.inputSchema.properties!.files as { description: string }).description
    expect(description).toContain("relative paths resolve from the server's working directory")
    expect(description).toContain('State-directory files outside inbox/')
    expect(description).toContain('persona credentials files named by the applied or current configuration')
    expect(description).toContain('including through symlinks')
  })
  test('b.y2q: offered history description explains fields and unpaged thread bounds', async () => {
    const { client } = await openPersonaSession(h.alpha)
    const { tools } = await client.listTools()
    const description = tools.find(t => t.name === 'fetch_messages')!.description!
    for (const phrase of ['ts, user, user_id, text, thread_ts and files', 'name, mimetype and size', 'Absent fields are omitted', 'parent, which counts toward limit', 'including in a DM', 'no continuation indicator', 'ignoring cursor', 'unknown without a user']) expect(description).toContain(phrase)
  })
  // six tools, the five Slack tools with their inputs and
  // `set_channel_delivery` with `channel` and `delivery`, both required.
  test('lists exactly the six tools with their inputs and required inputs unchanged; no tool name, description or input schema text carries reload wording', async () => {
    const { client } = await openPersonaSession(h.alpha)

    const { tools } = await client.listTools()

    expect(
      Object.fromEntries(
        tools.map((t) => [t.name, { properties: Object.keys(t.inputSchema.properties ?? {}), required: t.inputSchema.required }]),
      ),
    ).toEqual({
      reply: { properties: ['chat_id', 'text', 'reply_in', 'thread_ts', 'files', 'message_id'], required: ['chat_id', 'text', 'reply_in'] },
      react: { properties: ['chat_id', 'message_id', 'emoji'], required: ['chat_id', 'message_id', 'emoji'] },
      edit_message: { properties: ['chat_id', 'message_id', 'text'], required: ['chat_id', 'message_id', 'text'] },
      fetch_messages: { properties: ['channel', 'limit', 'thread_ts', 'cursor'], required: ['channel'] },
      download_attachment: { properties: ['chat_id', 'message_id'], required: ['chat_id', 'message_id'] },
      [SET_CHANNEL_DELIVERY_TOOL]: { properties: ['channel', 'delivery', 'attempt_id', 'intent'], required: ['channel', 'delivery', 'attempt_id', 'intent'] },
    })
    expect(tools).toEqual(SESSION_TOOL_DEFINITIONS)
    expect(tools.find(t => t.name === 'reply')!.description).toContain('Ask people questions through this reply tool, never at the terminal.')
    const fetch = tools.find(t => t.name === 'fetch_messages')!
    expect(fetch.description).toBe(FETCH_MESSAGES_DESCRIPTION)
    expect(fetch.inputSchema.properties!.cursor).toEqual({ type: 'string', description: FETCH_MESSAGES_CURSOR_DESCRIPTION })
    for (const word of ['array', 'messages', 'next_cursor', 'cursor', 'thread_hybrid']) expect(fetch.description).toContain(word)
    // the whole tool definition (name, description, every schema
    // property name and description), so a reload tool or hint can't slip in.
    expect(Object.fromEntries(tools.map((t) => [t.name, reloadTermsIn(JSON.stringify(t))]))).toEqual(
      Object.fromEntries(tools.map((t) => [t.name, []])),
    )
  })

  // the clear-latch command is the operator's alone. The
  // whole serialized definition of every tool (name, description, every schema
  // property name and description) and the instructions the session receives
  // carry no spelling of it (tests/test-helpers/clear-latch-terms.ts); a
  // failure names the tool, or the instructions, and the terms found.
  test('no tool definition and not the instructions the session receives name clear-latch in any spelling', async () => {
    const { client } = await openPersonaSession(h.alpha)

    const { tools } = await client.listTools()
    const instructions = client.getInstructions()

    expect(tools.length).toBeGreaterThan(0)
    expect(typeof instructions).toBe('string')
    // b.6cg: the second operator-only command is absent from complete tool
    // schemas and runtime instructions too, including camel/snake spellings.
    expect(JSON.stringify({ tools, instructions })).not.toMatch(/abandon[-_ ]?message/i)
    expect({
      tools: Object.fromEntries(tools.map((t) => [t.name, clearLatchTermsIn(JSON.stringify(t))])),
      instructions: clearLatchTermsIn(instructions ?? ''),
    }).toEqual({
      tools: Object.fromEntries(tools.map((t) => [t.name, []])),
      instructions: [],
    })
  })

  test.each(['reload', 'apply_config'])(
    'calling a `%s` tool is refused as unknown, with no Slack call and nothing leaked',
    async (name) => {
      const { client } = await openPersonaSession(h.alpha)

      const outcome = await client.callTool({ name, arguments: { chat_id: A_ALL } }).then(
        (result) => ({ result: result as ToolResult, error: undefined as unknown }),
        (error: unknown) => ({ result: undefined, error }),
      )

      // The unknown-tool refusal itself, as a tool error or a protocol
      // not-found error; any other tool error (a hidden tool refusing) fails.
      if (outcome.error === undefined) {
        expect(outcome.result?.isError).toBe(true)
        expect(outcome.result?.content.map((c) => c.text)).toEqual([expect.stringMatching(/unknown tool/i)])
      } else {
        expect(String(outcome.error)).toMatch(/unknown tool|not found/i)
      }
      expectNoSlackCall()
      expect(h.fetches).toEqual([])
      assertNoLeak({ outcome, lines: h.lines })
    },
  )

  // The content audit (reload wording; forbidden terms) reads
  // MCP_INSTRUCTIONS in shipped-docs.test.ts; this pins that a session sends
  // exactly that string, so the audit reads what instances receive.
  test('a session sends exactly MCP_INSTRUCTIONS as its instructions', async () => {
    const { client } = await openPersonaSession(h.alpha)

    expect(client.getInstructions()).toBe(MCP_INSTRUCTIONS)
  })

  test('Thread Memory and Joins lost notices in the notice destination are for the operator, not the bot to act on', () => {
    expect(MCP_INSTRUCTIONS.split('\n').filter(line => line.startsWith('Thread Memory'))).toEqual([
      'Thread Memory notices (including Joins lost) in your notice destination are for the operator; do not act on them.',
    ])
  })

  // negotiated tools only; the system prompt owns full tag semantics.
  test('the compact contract retains all contract points in order and every tool/via value under its cap', async () => {
    const { client } = await openPersonaSession(h.alpha)
    expect(client.getServerCapabilities()).toEqual({ tools: {} })
    expect(MCP_INSTRUCTIONS_MAX_CHARS).toBe(2048)
    expect(MCP_INSTRUCTIONS.length).toBeLessThanOrEqual(MCP_INSTRUCTIONS_MAX_CHARS)
    const points = [
      'The sender reads Slack', 'Messages arrive as the <channel> tag described in the system prompt',
      'via:', '<@ID>', 'attachment_count', 'In strict mode', SET_CHANNEL_DELIVERY_TOOL,
      'Thread Memory notices', 'With DMs on', 'To remove the ack reaction', 'reply accepts files',
    ]
    expect(MCP_INSTRUCTIONS.split('\n')).toHaveLength(points.length)
    let last = -1
    for (const point of points) {
      const at = MCP_INSTRUCTIONS.indexOf(point)
      expect(at).toBeGreaterThan(last)
      last = at
    }
    for (const token of ['channel_name', 'part', 'chat_id', 'thread_ts', 'reply', 'download_attachment', SET_CHANNEL_DELIVERY_TOOL, 'react', 'edit_message', 'fetch_messages', 'files']) expect(MCP_INSTRUCTIONS).toContain(token)
    const via = MCP_INSTRUCTIONS.split('\n').find(line => line.startsWith('via:'))!
    for (const value of ['dm', 'mention', 'broadcast', 'receive_all_shared', 'receive_all', 'thread']) expect(via).toMatch(new RegExp(`\\b${value} =`))
    expect(via).toContain('thread = a reply in a thread the bot is in')
    expect(MCP_INSTRUCTIONS).not.toMatch(/participat|followed[ -]thread/i)
    expect(via.split(';').find(reason => reason.trim().startsWith('thread ='))).not.toMatch(/whole.channel|exclusive|only (?:you|this persona)/i)
    expect(MCP_INSTRUCTIONS).toMatch(/<@ID> mentions a Slack user or persona/)
    expect(MCP_INSTRUCTIONS.split('\n')[0]).toBe('The sender reads Slack. Answer and ask questions with reply. Supply chat_id and choose reply_in="channel" (DMs too) or reply_in="thread" with thread_ts. Files follow that choice. End turns silently unless a terminal reader needs text.')
    expect(MCP_INSTRUCTIONS).toMatch(/user ID \(U\.\.\. or W\.\.\.\) as chat_id/)
    expect(MCP_INSTRUCTIONS).toContain('With DMs off you have no DM target. Any other target is refused.')
    expect(MCP_INSTRUCTIONS).toContain('To remove the ack reaction, include message_id (the triggering message ts) in reply, or react to that message.')
    const lastLine = MCP_INSTRUCTIONS.split('\n').at(-1)!
    expect(lastLine).toMatch(/fetch_messages.*thread_hybrid.*next_cursor.*cursor.*whole thread/)
    expect(MCP_INSTRUCTIONS).not.toContain('conversations.history')
    expect(MCP_INSTRUCTIONS).not.toContain('source=')
    assertNoLeak(MCP_INSTRUCTIONS)
  })

  test('the advertised delivery tool and parameter name every choice and explain thread_hybrid replies', async () => {
    const { client } = await openPersonaSession(h.alpha)
    const { tools } = await client.listTools()
    const tool = tools.find(t => t.name === SET_CHANNEL_DELIVERY_TOOL)!
    expect(tool).toBeDefined()
    const delivery = tool.inputSchema.properties!.delivery as { description: string }
    expect(tool.description).toBe(SET_CHANNEL_DELIVERY_DESCRIPTION)
    expect(delivery.description).toBe(SET_CHANNEL_DELIVERY_DELIVERY_DESCRIPTION)
    for (const description of [tool.description, delivery.description]) {
      expect(typeof description).toBe('string')
      for (const value of ['off', 'mentions', 'all', 'thread_hybrid']) {
        expect(description).toMatch(new RegExp(`\\b${value}\\b`))
      }
      expect(description).not.toMatch(/participat|followed[ -]thread/i)
    }
    expect(SET_CHANNEL_DELIVERY_DELIVERY_DESCRIPTION).toContain(`"thread_hybrid" ${THREAD_HYBRID_GLOSS}`)
  })

  // CSCB knows only the personas on this server, so receive_all claims no more.
  test('the via line scopes receive_all to personas on this server', async () => {
    const { client } = await openPersonaSession(h.alpha)
    const via = client.getInstructions()!.split('\n').find(line => line.startsWith('via:'))!
    const clause = 'receive_all = a channel where you, and no other persona on this server, receive every message.'
    const at = via.search(/\breceive_all =/)

    expect(via.slice(at, at + clause.length)).toBe(clause)
    expect(via).not.toContain('only you')
  })
})

// one instructions text for every session, in
// both channel modes, so its elements are checked once, on that text. Key
// phrases only, each within one line, and the tool named through
// SET_CHANNEL_DELIVERY_TOOL. The DM text is the DM cases' above; the tool
// list, the clear-latch check and the content audits are elsewhere.
describe('session instructions in both channel modes', () => {
  test('pins the shared thread_hybrid gloss', () => {
    expect(THREAD_HYBRID_GLOSS).toBe('(@mentions, broadcasts and replies in threads the bot is in)')
  })
  /** `text` matched literally inside a pattern. */
  const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  /** The instructions a session for Alpha Bot receives when opened with the mode seam at `mode`. */
  async function instructionsIn(mode: ChannelMode): Promise<string | undefined> {
    h.mode = mode
    if (mode === 'open') applyOpenAlpha(false)
    else h.personas.set(h.alpha.key, h.alpha)
    const { client } = await openModeSession(h.alpha)
    return client.getInstructions()
  }

  test('a session opened in open mode and one opened in strict mode each receive exactly MCP_INSTRUCTIONS', async () => {
    const openInstructions = await instructionsIn('open')
    const strictInstructions = await instructionsIn('strict')

    expect(openInstructions).toBe(MCP_INSTRUCTIONS)
    expect(strictInstructions).toBe(MCP_INSTRUCTIONS)
    expect(openInstructions).toBe(strictInstructions!)
  })

  test('the text describes both channel modes and all listening choices when someone asks', () => {
    expect(MCP_INSTRUCTIONS).toContain('In strict mode you may act in your configured non-off channels.')
    expect(MCP_INSTRUCTIONS).toContain('In open mode Slack enforces channel access.')
    expect(MCP_INSTRUCTIONS).toMatch(new RegExp(`${literal(SET_CHANNEL_DELIVERY_TOOL)} sets listening to off, mentions[^\n]*all[^\n]*thread_hybrid`))
    expect(MCP_INSTRUCTIONS).toContain(`thread_hybrid ${THREAD_HYBRID_GLOSS}`)
    expect(MCP_INSTRUCTIONS).toContain('Use when asked in that channel; new assignments need open mode.')
    expect(MCP_INSTRUCTIONS).toContain('Retain attempt_id before submission; fresh assignments use fresh IDs. Retry keeps ID/channel/value and only reads history.')
  })
})

// registry records only successful replies, using the resolved target.
describe('reply before delivery', () => {
  test.each([A_ALL, USER_U])('successful reply to %s suppresses only the calling persona in the resolved conversation', async target => {
    applyPersona(h.alpha, true)
    if (target === USER_U) stubOf(h.alpha).script.open.push(openedDm(OPENED_DM))
    const session = await openWithSettings(h.alpha)
    const result = await session.call('reply', { reply_in: 'channel', chat_id: target, text: 'early', message_id: MSG_TS })
    expect(result.isError).toBeUndefined()
    const channel = target === USER_U ? OPENED_DM : A_ALL
    const adds: string[] = []
    for (const [key, conversation] of [[h.alpha.key, channel], [h.beta.key, channel], [h.alpha.key, 'C0OTHER01']]) {
      await addDeliveryAck(key!, conversation!, MSG_TS, async () => { adds.push(key! + ':' + conversation) }, async () => {})
    }
    expect(adds).toEqual([h.beta.key + ':' + channel, h.alpha.key + ':C0OTHER01'])
    expect(stubOf(h.alpha).calls.postMessage).toMatchObject([{ channel }])
    expect(stubOf(h.beta).calls.postMessage).toEqual([])
    assertNoLeak({ result, lines: h.lines })
  })
  test('failed reply cannot suppress the later delivery reaction', async () => {
    stubOf(h.alpha).web.chat.postMessage = async () => { throw new Error('Slack refused') }
    const session = await openWithSettings(h.alpha)
    const result = await session.call('reply', { reply_in: 'channel', chat_id: A_ALL, text: 'early', message_id: MSG_TS })
    expect(result.isError).toBe(true)
    let added = false
    await addDeliveryAck(h.alpha.key, A_ALL, MSG_TS, async () => { added = true }, async () => {})
    expect(added).toBe(true)
    expect(stubOf(h.beta).calls.postMessage).toEqual([])
    assertNoLeak({ result, lines: h.lines })
  })
})
