import { expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { refusePersona, supportedPersonaFor, refusedPersona, type PersonaSpec } from './test-helpers/persona-config.ts'
import { isSupportedPersona, type Persona, type PersonaConfig } from '../src/config.ts'
/**
 * persona-bringup.test.ts — The per-persona start procedure as
 * the server runs it, and the per-persona flush of held notices.
 *
 * Drives the real bring-up controller (`createPersonaBringUpController`, which
 * runs `persona-start.ts`'s steps 1–3) over the real connection manager, built
 * by the shared connection harness (`makeConnectionHarness` with `files: true`:
 * the stub client factory, a fake clock, each persona's credentials file and
 * working directory). Step 4 is the start pass (`startupSessionManager` with
 * the controller as `bringUp`) launching through the real `spawnForPersona`
 * over an agent-director stub client, and the controller's own launch after a
 * retry goes the same way, as server.ts wires it. Covers:
 *
 * - the order per persona: credentials check, working-directory
 *     check, Slack validation and connection, then the launch, which runs
 *     only once that persona's connection is up, with the tokens from its own
 *     file;
 *   - a Slack step that throws: broken with class `error`, one token-free
 *     line, not retried, no launch;
 *   - a credentials path that is not a regular file (directory, FIFO,
 * character device) is refused unread through the bring-up (the carry;
 *     `CredentialsFs.fstatFile`);
 *   - per-persona flush: A reaching up posts only A's held notices, through
 * A's client, once; B's are posted when B's retry brings it up (the
 * section 2 carry);
 *   - end to end, no agent-director call is made for A across a drop, a
 *     rejected, an abandoned and a refused reopen, with the real event router,
 * flush listener and bring-up controller wired to the manager (the
 *     carry);
 * - (section 0 B3: the directory-broken shape): a persona whose
 *     claude_config_dir is unresolvable (an injected EIO, or a symlink
 *     pointing to nothing) when its bring-up, or a directory retry, reaches
 *     the Slack step never connects; a launch that finds it unresolvable
 *     later makes no agent-director call and hands A to the controller's
 *     hold, wired as server.ts wires it, which closes A's connection (the
 *     manager's `stop`, once) and drops its MCP session once, keeping the
 *     row. A is retrying, re-checked on 5 s doubling to 300 s with no cap;
 *     once the directory resolves, one cleared line, then Slack with the held
 *     credentials, then one launch that resumes A's row (after the manager's
 *     `up` when Slack is unreachable then); the ladder's race fallback keeps
 *     the row; `cancel` leaves no timer; B is untouched. A confirmed
 *     credentials change during the hold opens nothing and A returns on the
 *     new tokens; a hold that starts during a change's reconnect ends that
 *     reconnect, unless Slack had refused A's own connection first (then it
 *     is skipped, broken, the old content held); a hold of a persona Slack
 *     had refused keeps it broken. A notice raised during the hold is held
 *     and posted once after the reconnect, through A's client, while B keeps
 *     delivering; the hold ends an open lost episode with its cleared line;
 *     a Slack launch queued behind the operation that holds A launches
 *     nothing, and the recovery's own launch runs once.
 *
 * The controller's claude_config_dir check defaults to `checkLaunchConfigDir`
 * over the stub spawn home (`<dir>/home`), so no case reads the OS home.
 *
 * Each bring-up outcome by cause (credentials missing, unreadable, invalid or
 * refused; directory missing or unusable; Slack unreachable), both causes at
 * once, and dry run are pinned in tests/persona-connections.test.ts
 * (`bring-up outcomes `); the start pool's bookkeeping in
 * tests/session-manager.test.ts.
 *
 * Isolation: every path lives under a `mkdtempSync` directory
 * removed in afterEach; `SLACK_STATE_DIR` points inside it, the spawn home is
 * a temp directory, and the token environment variables are set to fakes for
 * the whole file.
 *
 * SPDX-License-Identifier: MIT
 */

import { noticePost } from './test-helpers/server-post.ts'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { agentProfileFor, CODEX_PROFILE } from '../src/agent-profiles.ts'
import { createLaunchPromptPreparer } from '../src/bot-system-prompt.ts'
import { botMcpUrl, botMcpUrlLabelValue } from '../src/bot-mcp-url.ts'
import { getFailureCount } from '../src/backoff.ts'
import { decideSessionAdmission } from '../src/registry.ts'
import { getClient } from '../src/agent-director-client.ts'
import { _resetOutageState, initOutageState } from '../src/outage-state.ts'
import { DEFAULT_WORKING_DIRECTORY_FS, type PersonaBringUpFs } from '../src/persona-bringup.ts'
import {
  createNotUpSessionDropper,
  createPersonaBringUpController,
  configDirClearedContinuing,
  configDirClearedStillBroken,
  configDirHoldConnectionClosed,
  configDirResolvedAfter,
  configDirConnectionCloseFailedLine,
  configDirRetryFailedLine,
  configDirRetryStoppedLine,
  bringUpRetryLaunchingLine,
  bringUpRetryNotAppliedLine,
  bringUpRetryLaunchFailedLine,
  type PersonaBringUpController,
  type PersonaBringUpControllerDeps,
  type PersonaBringUpState,
  type CredentialsSwap,
} from '../src/persona-bringup-controller.ts'
import type { PersonaConnectionManager } from '../src/persona-connections.ts'
import { DEFAULT_CREDENTIALS_FS, credentialsDigest, readCredentialsFile } from '../src/persona-credentials.ts'
import {
  PERSONA_CONNECTION_LOST,
  PERSONA_CONNECTION_RESTORED,
  PERSONA_CREDENTIALS_CHANGE_FAILED,
  PERSONA_CREDENTIALS_REFUSED,
  formatCredentialsChangeFailed,
} from '../src/persona-diagnostics.ts'
import { createPersonaSerializer } from '../src/persona-serializer.ts'
import { PERSONA_RETRY_BASE_S } from '../src/persona-retry-schedule.ts'
import { createPersonaEventRouter } from '../src/persona-event-router.ts'
import { personaInstanceId, renderPersonaRef } from '../src/persona-identity.ts'
import { createPersonaNotifier, formatPersonaNotice, type PersonaNotifier } from '../src/persona-notifier.ts'
import {
  composePersonaStatusListeners,
  createPersonaClientLookup,
  createPersonaUpFlushListener,
  createPersonaUpPredicate,
  createPersonaRelaunchGate,
} from '../src/persona-start.ts'
import {
  _resetConfigDirFs,
  _setConfigDirFs,
  checkLaunchConfigDir,
  launchSession,
  setConfigDirUnresolvableHook,
  setSystemPromptPreparer,
  setSessionNotifier,
  setDeliveryPersonaLookup,
  spawnForPersona,
  startupSessionManager,
  type StartupSessionManagerResult,
} from '../src/session-manager.ts'
import {
  cannedGetResult,
  errInstanceIdCollision,
  installStubSpawnPath,
  resetStubSpawnPath,
  type StubSpawnPath,
} from './test-helpers/agent-director-stub.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import {
  APP_TOKEN_PREFIX,
  BOT_TOKEN_PREFIX,
  LEAK_SENTINEL,
  REDACTED_SENTINEL_TAIL,
  assertNoLeak,
  fakeToken,
  sentinelInMessage,
  writtenFile,
  writeCredentialsFile,
} from './test-helpers/credentials.ts'
import { makeConnectionHarness, type ConnectionHarness } from './test-helpers/persona-connection-harness.ts'
import {
  INITIAL_CREDENTIALS,
  makeChannelMessage,
  type StubSlack,
  type StubSlackOptions,
} from './test-helpers/slack-stub.ts'


// ---------------------------------------------------------------------------
// Fixture: personas A and B, each with its own directory and credentials file
// ---------------------------------------------------------------------------

/** Names that differ from their keys. */
const A_NAME = 'Alpha Desk'
const B_NAME = 'Beta Ops'

const ENV_KEYS = ['SLACK_STATE_DIR', 'SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN', 'SLACK_DRY_RUN'] as const

let dir: string
let savedEnv: Array<readonly [string, string | undefined]>
/** Set by `makeHarness`: the harness's config and its personas A and B. */
let cfg: PersonaConfig
let a: Persona
let b: Persona
/** Built by this test; cancelled and stopped in afterEach. */
let managers: PersonaConnectionManager[]
let controllers: PersonaBringUpController[]
/** Launches the controllers started after a retry; awaited in afterEach, before the stub client is removed. */
let retryLaunchesInFlight: Promise<unknown>[]
/** The launch path's agent-director stub and every call it received. */
let ad: StubSpawnPath
/** Everything written to console.error (the start pass's and spawn's lines). */
let consoleLines: string[]
const originalError = console.error

beforeEach(() => {
  savedEnv = ENV_KEYS.map((key) => [key, process.env[key]] as const)
  dir = mkdtempSync(join(tmpdir(), 'cscb-bringup-'))
  // Any startup-errors.log write lands in this test's own directory.
  process.env['SLACK_STATE_DIR'] = join(dir, 'state')
  // An accidental environment read would get these, not a real token, and fail the own-file checks.
  process.env['SLACK_BOT_TOKEN'] = fakeToken(BOT_TOKEN_PREFIX, 'env')
  process.env['SLACK_APP_TOKEN'] = fakeToken(APP_TOKEN_PREFIX, 'env')
  delete process.env['SLACK_DRY_RUN']
  managers = []
  controllers = []
  retryLaunchesInFlight = []
  consoleLines = []
  console.error = (...args: unknown[]) => void consoleLines.push(args.map(String).join(' '))

  // The launch (step 4) goes through the real spawnForPersona over a stub client.
  ad = installStubSpawnPath(join(dir, 'home'))
  setSessionNotifier(() => {})
  initOutageState({ getClient, notify: () => {} })
})

afterEach(async () => {
  setSystemPromptPreparer(undefined)
  for (const c of controllers) c.cancelAll()
  await Promise.allSettled(retryLaunchesInFlight)
  await Promise.all(managers.map((m) => m.stopAll()))
  console.error = originalError
  resetStubSpawnPath()
  setSessionNotifier(undefined)
  setDeliveryPersonaLookup(() => undefined)
  _resetOutageState()
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(dir, { recursive: true, force: true })
})

const startupErrorsLog = () => join(dir, 'state', 'startup-errors.log')

// ---------------------------------------------------------------------------
// Harness: the controller over the real manager, stub factory and fake clock
// ---------------------------------------------------------------------------

/** What the spawn recorder saw when step 4 reached agent-director for a persona. */
interface LaunchRecord {
  key: string
  state: string | undefined
  socketConnected: boolean
  authTests: number
}

interface HarnessOptions {
  codexA?: boolean
  isShuttingDown?: PersonaBringUpControllerDeps['isShuttingDown']
  /** Per-persona stub options (scripts); the leak marker is always on. */
  slack?: Partial<Record<'a' | 'b', StubSlackOptions>>
  /** Replaces the controller's step 3 (the harness's recording `bringUp` by default). */
  bringUp?: PersonaConnectionManager['bringUp']
  /** Each persona's claude_config_dir (none by default: both use `<home>/.claude`). */
  claudeConfigDirs?: Record<'a' | 'b', string>
  /**
   * Passed to the controller as is. Default: `checkLaunchConfigDir`, which
   * resolves against the spawn home `installStubSpawnPath` set (this test's
   * own `<dir>/home`), never the OS home's `.claude`.
   */
  checkConfigDir?: PersonaBringUpControllerDeps['checkConfigDir']
  /** Passed to the controller as is (none by default: each operation runs at once). */
  serialize?: PersonaBringUpControllerDeps['serialize']
  /** Passed to the controller as is. */
  onLeftUp?: PersonaBringUpControllerDeps['onLeftUp']
  /** Passed to the controller as is (none by default: every persona counts as applied). */
  appliedPersonas?: PersonaBringUpControllerDeps['appliedPersonas']
}

interface Harness {
  /** The shared connection harness (A and B with their files, the manager, stubs, fake clock). */
  conn: ConnectionHarness
  controller: PersonaBringUpController
  /** The manager's and the controller's lines, in order. */
  lines: string[]
  /** Step markers in the order they ran: `credentials:<key>`, `directory:<key>`, `slack:<key>`, `launch:<key>`. */
  order: string[]
  /** One record per spawn, in call order. */
  launches: LaunchRecord[]
  /** Keys the controller launched after a retry. */
  retryLaunches: string[]
  /** Keys the controller closed the connection of (`connections.stop`), in call order; each also appends `stop:<key>` to `order`. */
  stops: string[]
  /** Credentials file reads, by key. */
  reads: Map<string, number>
  /** Keys whose credentials file must never be read: a read fails the bring-up instead. */
  forbidReads: Set<string>
  /** Credentials-seam overrides consulted at call time. */
  fsOverride: Partial<PersonaBringUpFs>
  /** The persona key a credentials descriptor was opened for. */
  keyOfFd(fd: number): string | undefined
  /** The start pass as the server runs it (concurrency 1). */
  startPass(): Promise<StartupSessionManagerResult>
  /** Everything captured, for `assertNoLeak`. */
  captured(extra?: Record<string, unknown>): Record<string, unknown>
}

/**
 * Build A and B on `makeConnectionHarness` (files written, leak marker on),
 * the real controller over it with a recording file-system seam, and the
 * manager's status listener wired to the controller as server.ts wires it
 * (`h.conn.onStatus`; a test may compose more listeners in front). Sets
 * `cfg`, `a` and `b`. Tests arrange file-system failures after this.
 */
function makeHarness(opts: HarnessOptions = {}): Harness {
  const configDirs = opts.claudeConfigDirs
  const specs: PersonaSpec[] = configDirs
    ? [opts.codexA ? { name: A_NAME, agent: CODEX_PROFILE.agent, codex_home: configDirs.a } : { name: A_NAME, claude_config_dir: configDirs.a }, { name: B_NAME, claude_config_dir: configDirs.b }]
    : [{ name: A_NAME }, { name: B_NAME }]
  const conn = makeConnectionHarness(specs, dir, {
    files: true,
    stubOptions: { [A_NAME]: opts.slack?.a ?? {}, [B_NAME]: opts.slack?.b ?? {} },
  })
  cfg = conn.config!
  if (opts.codexA) {
    mkdirSync(join(dir, 'prompts'), { recursive: true })
    setSystemPromptPreparer(createLaunchPromptPreparer({ appliedConfig: () => cfg, stateDir: join(dir, 'prompts'), removeLegacyReplyHooks: () => {}, log: line => consoleLines.push(line) }))
  }
  setDeliveryPersonaLookup(key => (opts.appliedPersonas?.() ?? cfg.personas).filter(isSupportedPersona).find(p => p.key === key), () => cfg)
  ;[a, b] = conn.personas as [Persona, Persona]
  const { manager, lines, order } = conn
  managers.push(manager)
  const launches: LaunchRecord[] = []
  const retryLaunches: string[] = []
  const stops: string[] = []
  const reads = new Map<string, number>()
  const forbidReads = new Set<string>()
  const fsOverride: Partial<PersonaBringUpFs> = {}
  const fdKeys = new Map<number, string>()
  const keyOf = (path: string, field: 'credentials_file' | 'working_directory') =>
    conn.personas.find((p) => p[field] === path)?.key ?? path

  // Step 4 reaches agent-director: record the persona's connection as it stands then.
  const realSpawn = ad.client.spawn.bind(ad.client)
  ad.client.spawn = async (params) => {
    const key = (params.instance_id ?? '').replace(/^cscb_/, '')
    order.push(`launch:${key}`)
    const stub = conn.slack.persona(key)
    launches.push({
      key,
      state: manager.status(key)?.state,
      socketConnected: stub.sockets.some((s) => s.connected),
      authTests: stub.calls.authTest.length,
    })
    return realSpawn(params)
  }

  const controller = createPersonaBringUpController({
    connections: {
      bringUp: opts.bringUp ?? conn.connections.bringUp,
      status: (key) => manager.status(key),
      // A recording stand-in for the manager's `stop`, which it then runs with the same arguments.
      stop: (key, endReason) => {
        stops.push(key)
        order.push(`stop:${key}`)
        return manager.stop(key, endReason)
      },
    },
    dryRun: false,
    log: (line) => void lines.push(line),
    clock: conn.clock,
    fs: {
      openFile: (path) => {
        const key = keyOf(path, 'credentials_file')
        order.push(`credentials:${key}`)
        const fd = (fsOverride.openFile ?? DEFAULT_CREDENTIALS_FS.openFile)(path)
        fdKeys.set(fd, key)
        return fd
      },
      fstatFile: (fd) => (fsOverride.fstatFile ?? DEFAULT_CREDENTIALS_FS.fstatFile)(fd),
      readFileFd: (fd) => {
        const key = fdKeys.get(fd) ?? ''
        reads.set(key, (reads.get(key) ?? 0) + 1)
        if (forbidReads.has(key)) throw new Error('the credentials file must not be read')
        return (fsOverride.readFileFd ?? DEFAULT_CREDENTIALS_FS.readFileFd)(fd)
      },
      stat: (path) => {
        order.push(`directory:${keyOf(path, 'working_directory')}`)
        return (fsOverride.stat ?? DEFAULT_WORKING_DIRECTORY_FS.stat)(path)
      },
    },
    launch: (persona) => {
      retryLaunches.push(persona.key)
      const launched = spawnForPersona(persona, cfg, false)
      retryLaunchesInFlight.push(launched)
      return launched
    },
    checkConfigDir: opts.checkConfigDir ?? checkLaunchConfigDir,
    isShuttingDown: opts.isShuttingDown,
    ...(opts.serialize === undefined ? {} : { serialize: opts.serialize }),
    ...(opts.onLeftUp === undefined ? {} : { onLeftUp: opts.onLeftUp }),
    ...(opts.appliedPersonas === undefined ? {} : { appliedPersonas: opts.appliedPersonas }),
  })
  controllers.push(controller)
  conn.onStatus = (key, status) => controller.onConnectionStatus(key, status)

  return {
    conn,
    controller,
    lines,
    order,
    launches,
    retryLaunches,
    stops,
    reads,
    forbidReads,
    fsOverride,
    keyOfFd: (fd) => fdKeys.get(fd),
    startPass: () => startupSessionManager(cfg, { concurrency: 1, bringUp: controller }),
    captured: (extra = {}) => ({ lines, order, launches, consoleLines, bringUpCalls: conn.bringUpCalls,
      ...(opts.codexA ? { prompts: writtenFile(join(dir, 'prompts')) } : {}), ...extra }),
  }
}

/** The four step markers of a persona brought up and launched. */
const fullOrder = (key: string) => [`credentials:${key}`, `directory:${key}`, `slack:${key}`, `launch:${key}`]
const markersOf = (h: Harness, key: string) => h.order.filter((m) => m.endsWith(`:${key}`))

/** Rotate the real scratch file and register its independent Slack client. */
function rotateA(h: Harness, label: string, opts: StubSlackOptions = {}): { stub: StubSlack; digest: string } {
  const botToken = fakeToken(BOT_TOKEN_PREFIX, `${a.key}-${label}-bot`)
  const appToken = fakeToken(APP_TOKEN_PREFIX, `${a.key}-${label}-app`)
  const stub = h.conn.slack.addCredentials(a.key, label, { botToken, appToken }, { leakMarker: LEAK_SENTINEL, ...opts })
  writeCredentialsFile(dir, relative(dir, a.credentials_file), { bot_token: botToken, app_token: appToken })
  return { stub, digest: credentialsDigest(readCredentialsFile(a.credentials_file)) }
}

/** B went through every step and was launched once, after its connection was up. */
function expectBLaunched(h: Harness, result: StartupSessionManagerResult): void {
  expect(result.perPersona.find((p) => p.key === b.key)).toEqual({ key: b.key, action: 'spawned' })
  expect(markersOf(h, b.key)).toEqual(fullOrder(b.key))
  expect(h.launches.filter((l) => l.key === b.key)).toEqual([{ key: b.key, state: 'up', socketConnected: true, authTests: 1 }])
}

// ---------------------------------------------------------------------------
// the order of the steps
// ---------------------------------------------------------------------------

describe('start pass: order', () => {
  test('each persona passes its credentials, directory and Slack steps, then is launched once, only after its connection is up, with the tokens from its own file', async () => {
    const h = makeHarness()

    const result = await h.startPass()

    for (const persona of [a, b]) {
      expect(result.perPersona.find((p) => p.key === persona.key)).toEqual({ key: persona.key, action: 'spawned' })
      expect(markersOf(h, persona.key)).toEqual(fullOrder(persona.key))
      // At launch the persona's auth.test had run and its socket was open, its status up.
      expect(h.launches.filter((l) => l.key === persona.key)).toEqual([
        { key: persona.key, state: 'up', socketConnected: true, authTests: 1 },
      ])
      // The manager got the persona's tokens from its own file, read once; the clients were built with them.
      expect(h.reads.get(persona.key)).toBe(1)
      const own = h.conn.tokens(persona)
      const [validation] = h.conn.slack.buildsOf(persona.key, 'validation')
      const [socket] = h.conn.slack.buildsOf(persona.key, 'socket')
      expect(validation!.hasToken(own.botToken)).toBe(true)
      expect(validation!.hasToken(process.env['SLACK_BOT_TOKEN']!)).toBe(false)
      expect(socket!.hasToken(own.appToken)).toBe(true)
    }
    expect([...h.conn.bringUpCalls].sort((x, y) => x.key.localeCompare(y.key))).toEqual(
      [a.key, b.key].sort().map((key) => ({ key, gotTokens: true, ownTokens: true })),
    )
    expect(h.retryLaunches).toEqual([])
    assertNoLeak(h.captured({ result }))
  })
})

describe('configured agent refusals at startup and admission', () => {
  test.each([false, true])('all refused=%p: no local reads, clients, launch or retry; configured identities remain', async allRefused => {
    const h = makeHarness({ appliedPersonas: () => cfg.personas })
    cfg = { ...cfg, personas: [refusePersona(a), allRefused ? refusePersona(b, 'unsupported') : b] }
    h.forbidReads.add(a.key)
    if (allRefused) h.forbidReads.add(b.key)
    const result = await h.startPass()
    // Direct stale supported input cannot bypass the live configuration guard.
    await h.controller.bringUp(a, cfg.personas)
    await h.conn.clock.advance(3_600_000)
    expect(h.controller.isApplied(a.key)).toBe(true)
    expect(h.controller.isEligible(a.key)).toBe(false)
    expect(h.controller.isUp(a.key)).toBe(false)
    expect(markersOf(h, a.key)).toEqual([])
    expect(h.reads.has(a.key)).toBe(false)
    expect(h.conn.slack.buildsOf(a.key, 'validation')).toEqual([])
    expect(h.conn.slack.buildsOf(a.key, 'socket')).toEqual([])
    expect(h.stops).toEqual([])
    expect(h.retryLaunches).toEqual([])
    expect(h.conn.clock.pendingCount()).toBe(0)
    expect(decideSessionAdmission(a.working_directory, cfg.personas, { isPersonaUp: () => true, log: line => h.lines.push(line) }).kind).toBe('not-up')
    if (allRefused) {
      expect(h.order).toEqual([])
      expect(ad.callCount()).toBe(0)
      expect(h.controller.isUp(b.key)).toBe(false)
    } else {
      expectBLaunched(h, result)
      expect(decideSessionAdmission(b.working_directory, cfg.personas, { isPersonaUp: () => true }).kind).toBe('admitted')
    }
    assertNoLeak(h.captured({ result }))
  })

  test('live eligibility overrides stale successful connection and outcome facts', async () => {
    const h = makeHarness({ appliedPersonas: () => cfg.personas })
    await h.startPass()
    const up = createPersonaUpPredicate(h.conn.manager, h.controller)
    const relaunch = createPersonaRelaunchGate(h.conn.manager, line => h.lines.push(line), h.controller)
    expect(up(a.key)).toBe(true)
    cfg = { ...cfg, personas: [refusePersona(a), b] }
    expect(h.conn.manager.status(a.key)?.state).toBe('up')
    expect(h.controller.isApplied(a.key)).toBe(true)
    expect(up(a.key)).toBe(false)
    expect(relaunch(a.key)).toBe(false)
    expect(up(b.key)).toBe(true)
    expect(relaunch(b.key)).toBe(true)
    assertNoLeak(h.captured())
  })
})

// ---------------------------------------------------------------------------
// Step 3 throws (a programming error, not a Slack outcome)
// ---------------------------------------------------------------------------

describe('bring-up controller: a Slack step that throws', () => {
  test('A is broken with class error and one token-free line naming it; nothing is retried or launched', async () => {
    // The marker rides in the message the way a real leak would (inside a
    // token and a Socket Mode ticket URL), and bare in a property no line may read.
    const h = makeHarness({
      bringUp: async () => {
        throw Object.assign(
          new Error(`manager exploded (${sentinelInMessage('thrown')})`),
          { detail: LEAK_SENTINEL },
        )
      },
    })

    const summary = await h.controller.bringUp(a, cfg.personas)

    expect(summary).toEqual({
      outcome: 'broken',
      failures: [{ step: 'slack', class: 'error', cause: expect.stringMatching(/^Slack bring-up threw: /) }],
    })
    expect(h.controller.isUp(a.key)).toBe(false)
    const ref = renderPersonaRef(a.name, a.key)
    const threw = h.lines.filter((l) => l.includes('Slack bring-up threw'))
    expect(threw).toEqual([expect.stringContaining(`[slack] persona ${ref} not brought up: Slack bring-up threw: `)])
    // It names the error with its message, redacted; the leak check below proves nothing else of it is logged.
    expect(threw[0]).toContain(`Error message="manager exploded (${REDACTED_SENTINEL_TAIL})"`)
    expect(h.conn.clock.pendingCount()).toBe(0)
    await h.conn.clock.advance(3_600_000)
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(0)
    assertNoLeak(h.captured({ summary }))
  })
})

// ---------------------------------------------------------------------------
// Non-regular credentials files: refused before any read ( carry)
// ---------------------------------------------------------------------------

describe('start pass: a credentials path that is not a regular file is refused unread', () => {
  /** Arrange A's credentials path, run the start pass with A's reads forbidden, and check A was refused as unreadable without a read. */
  async function expectRefusedUnread(arrange: (h: Harness) => void): Promise<void> {
    const h = makeHarness()
    arrange(h)
    h.forbidReads.add(a.key)

    const result = await h.startPass()

    expect(result.perPersona.find((p) => p.key === a.key)).toEqual({
      key: a.key,
      action: 'not-brought-up',
      outcome: 'broken',
      failures: [{ step: 'credentials', class: 'persona-credentials-unreadable', cause: expect.any(String) }],
    })
    expect(h.reads.get(a.key) ?? 0).toBe(0)
    expect(markersOf(h, a.key)).toEqual([`credentials:${a.key}`, `directory:${a.key}`])
    expect(h.conn.slack.buildsOf(a.key)).toEqual([])
    expect(ad.spawnedIds()).toEqual([`cscb_${b.key}`])
    expect(existsSync(startupErrorsLog())).toBe(false)
    expectBLaunched(h, result)
    assertNoLeak(h.captured({ result }))
  }

  test.each<[string, (h: Harness) => void]>([
    ['a directory', () => {
      rmSync(a.credentials_file)
      mkdirSync(a.credentials_file)
    }],
    ['a character device (a symlink to /dev/zero)', () => {
      rmSync(a.credentials_file)
      symlinkSync('/dev/zero', a.credentials_file)
    }],
    ['a FIFO, as the injected fstatFile reports it', (h) => {
      h.fsOverride.fstatFile = (fd) =>
        h.keyOfFd(fd) === a.key ? { isFile: () => false, isDirectory: () => false } : DEFAULT_CREDENTIALS_FS.fstatFile(fd)
    }],
  ])('%s: A is broken as unreadable with no read and no Slack client; B is launched', async (_label, arrange) => {
    await expectRefusedUnread(arrange)
  })

  test.skipIf(!mkfifoAvailable())('a real FIFO (skipped where mkfifo is unavailable)', async () => {
    await expectRefusedUnread(() => {
      rmSync(a.credentials_file)
      makeFifo(a.credentials_file)
    })
  })
})

// ---------------------------------------------------------------------------
// Per-persona flush of held notices ( section 2 carry)
// ---------------------------------------------------------------------------

describe('held notices flush per persona when it is up', () => {
  test('A coming up posts only A\'s held notices, in order, once, through A\'s client; B\'s stay held until B\'s retry brings it up', async () => {
    // B's first auth.test cannot reach Slack; its retry 5 s later succeeds.
    const h = makeHarness({ slack: { b: { authTest: [{ kind: 'network' }] } } })
    const notifierLines: string[] = []
    const notifier = createPersonaNotifier({
      getPersona: (key) => supportedPersonaFor(cfg, key),
      clientFor: createPersonaClientLookup(h.conn.manager, () => cfg),
      getPersonaConfig: () => cfg,
      isDryRun: () => false,
      log: (line) => void notifierLines.push(line),
    })
    // server.ts's status listener: the flush, then the controller.
    h.conn.onStatus = composePersonaStatusListeners(
      createPersonaUpFlushListener(notifier),
      (key, status) => h.controller.onConnectionStatus(key, status),
    )
    const postsOf = (key: string) => h.conn.slack.persona(key).calls.postMessage
    const noticeTo = (persona: Persona, text: string) => noticePost(persona.permission_prompts!, formatPersonaNotice(persona, text))

    // Raised before any bring-up: every notice is held.
    await notifier.notify(a.key, 'first notice for A')
    await notifier.notify(b.key, 'only notice for B')
    await notifier.notify(a.key, 'second notice for A')
    expect(postsOf(a.key)).toEqual([])

    const result = await h.startPass()
    await h.conn.clock.flush()

    expect(result.perPersona.find((p) => p.key === a.key)).toEqual({ key: a.key, action: 'spawned' })
    expect(result.perPersona.find((p) => p.key === b.key)).toMatchObject({ action: 'not-brought-up', outcome: 'retrying' })
    expect(postsOf(a.key)).toEqual([noticeTo(a, 'first notice for A'), noticeTo(a, 'second notice for A')])
    expect(postsOf(b.key)).toEqual([])

    // A second transition of A to up (a drop and reopen) posts nothing again.
    h.conn.slack.persona(a.key).socket.drop()
    await h.conn.clock.flush()
    expect(h.conn.manager.status(a.key)?.state).toBe('up')
    expect(postsOf(a.key)).toHaveLength(2)

    // B's held notice was kept, and posts through B's client once B is up; the controller launches B.
    await h.conn.clock.advance(5_000)
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    expect(postsOf(b.key)).toEqual([noticeTo(b, 'only notice for B')])
    expect(postsOf(a.key)).toHaveLength(2)
    expect(h.retryLaunches).toEqual([b.key])
    assertNoLeak(h.captured({ result, notifierLines, posts: [postsOf(a.key), postsOf(b.key)] }))
  })
})

// ---------------------------------------------------------------------------
// End to end: no agent-director call for A across its connection trouble ( carry)
// ---------------------------------------------------------------------------

describe('end to end: A\'s connection trouble makes no agent-director call', () => {
  test('after the start pass launched A and B: a drop, a rejected reopen, an abandoned reopen and a refused reopen make zero agent-director calls and no launch; B keeps delivering', async () => {
    // The server's wiring: the real event router, and the real flush listener and controller as the status listener.
    const received: Array<{ key: string; text: unknown }> = []
    const h = makeHarness()
    const clientFor = createPersonaClientLookup(h.conn.manager, () => cfg)
    const notifier: PersonaNotifier = createPersonaNotifier({
      getPersona: (key) => supportedPersonaFor(cfg, key),
      clientFor,
      getPersonaConfig: () => cfg,
      isDryRun: () => false,
      log: (line) => void consoleLines.push(line),
    })
    h.conn.onEvent = createPersonaEventRouter({
      routing: {
        receive: async (event, ack, receiver) => {
          await ack()
          received.push({ key: receiver as string, text: (event as { text?: unknown } | undefined)?.text })
        },
        receiveReaction: async (_event, ack) => ack(),
      },
      clientFor,
      getPersona: (k) => supportedPersonaFor(cfg, k),
      log: (line) => void consoleLines.push(line),
    })
    h.conn.onStatus = composePersonaStatusListeners(
      createPersonaUpFlushListener(notifier),
      (key, status) => h.controller.onConnectionStatus(key, status),
    )
    initOutageState({ getClient, notify: (key, text) => void notifier.notify(key, text) })
    setSessionNotifier(notifier.notify)

    const result = await h.startPass()
    expect([...result.perPersona].sort((x, y) => x.key.localeCompare(y.key))).toEqual(
      [a.key, b.key].sort().map((key) => ({ key, action: 'spawned' })),
    )
    expect([...ad.spawnedIds()].sort()).toEqual([`cscb_${a.key}`, `cscb_${b.key}`].sort())
    const afterLaunch = ad.callCount()

    const stubA = h.conn.slack.persona(a.key)
    stubA.script.connect.push({ kind: 'network' }, { kind: 'never' }, { kind: 'platform', error: 'invalid_auth' })
    stubA.socket.drop()
    // Rejected at 0 s; the retry at 5 s hangs and is abandoned at 15 s; the retry at 25 s is refused.
    await h.conn.clock.advance(25_000)

    // A's broken outcome, its refused line and "no retry timer" are pinned in
    // tests/persona-connections.test.ts (later credentials failure).
    expect(h.conn.manager.status(a.key)).toMatchObject({ state: 'broken', phase: 'reopen' })
    expect(ad.callCount()).toBe(afterLaunch)
    expect(h.retryLaunches).toEqual([])
    // B keeps delivering, tagged with B, through the real router.
    await h.conn.slack.persona(b.key).socket.deliver(makeChannelMessage({ text: 'still here' }))
    expect(received).toEqual([{ key: b.key, text: 'still here' }])
    expect(ad.callCount()).toBe(afterLaunch)
    assertNoLeak(h.captured({ result }))
  })
})

// ---------------------------------------------------------------------------
// a claude_config_dir that cannot be resolved holds the persona
// retrying with no Slack connection, its row untouched, until it resolves
// (section 0 B3: the directory-broken shape)
// ---------------------------------------------------------------------------

describe('an unresolvable claude_config_dir holds the persona retrying with its Slack connection closed', () => {
  test.each(['claude_config_dir', 'codex_home'])('auxiliary folder diagnostics pin %s with safe errors', key => {
    const ref = '"Alpha" (key=alpha)'
    const error = Object.assign(new TypeError(sentinelInMessage('folder')), { code: 'EIO', data: LEAK_SENTINEL })
    expect(configDirClearedContinuing(key)).toBe(`cleared: ${key} resolves to a real path again; continuing the bring-up`)
    expect(configDirClearedStillBroken(key)).toBe(`cleared: ${key} resolves to a real path again; the persona stays broken until its credentials file is fixed and the change confirmed`)
    expect(configDirHoldConnectionClosed(key)).toBe(`the persona's Slack connection was closed while its ${key} cannot be resolved`)
    expect(bringUpRetryLaunchingLine(ref, configDirResolvedAfter(key))).toBe(`[slack] persona ${ref}: up after its ${key} resolved — launching`)
    const notApplied = bringUpRetryNotAppliedLine(ref, configDirResolvedAfter(key))
    const launchFailed = bringUpRetryLaunchFailedLine(ref, configDirResolvedAfter(key), error)
    expect(notApplied).toBe(`[slack] persona ${ref}: up after its ${key} resolved but no longer applied — not launching`)
    expect(launchFailed).toStartWith(`[slack] persona ${ref}: launch after its ${key} resolved failed: TypeError code=EIO message="${REDACTED_SENTINEL_TAIL}" at `)
    const close = configDirConnectionCloseFailedLine(ref, key, error), retry = configDirRetryFailedLine(ref, key, error)
    expect(close).toStartWith(`[slack] persona ${ref}: closing its Slack connection for its ${key} failed: TypeError code=EIO message="${REDACTED_SENTINEL_TAIL}" at `)
    expect(retry).toStartWith(`[slack] persona ${ref}: ${key} retry failed: TypeError code=EIO message="${REDACTED_SENTINEL_TAIL}" at `)
    const stopped = configDirRetryStoppedLine(ref, key)
    expect(stopped).toBe(`[slack] persona ${ref}: no longer applied — its ${key} retry stops`)
    assertNoLeak([close, retry, stopped, notApplied, launchFailed])
  })
  const CONFIG_DIR_CLASS = 'persona-config-dir-unresolvable'
  const DANGLING = 'ENOENT: a symlink on its path points to nothing'

  /** The "drive" A's claude_config_dir points to. */
  let aTarget: string
  /** A's claude_config_dir: a symlink onto `aTarget`. */
  let aDir: string
  /** Paths whose realpath fails with EIO (a dropped mount), read at call time. */
  let failing: Set<string>
  /** Realpath calls for A's claude_config_dir, through the launch path's seam. */
  let aResolutions: number
  /** Every `onLeftUp` call. */
  let leftUp: Array<{ key: string; state: PersonaBringUpState }>
  /** Keys whose registered MCP session the production dropper (wired to `onLeftUp`) dropped. */
  let dropped: string[]
  /** Every harness this block built, for the afterEach timer check. */
  let harnesses: Harness[]

  beforeEach(() => {
    aTarget = join(dir, 'mnt', 'a')
    mkdirSync(aTarget, { recursive: true })
    aDir = join(dir, 'claude-a')
    symlinkSync(aTarget, aDir)
    mkdirSync(join(dir, 'claude-b'))
    failing = new Set()
    aResolutions = 0
    leftUp = []
    dropped = []
    harnesses = []
    // The launch path's resolver (the pre-launch check, the spawn label, the
    // ladder's comparison) and, through checkLaunchConfigDir, the controller's
    // check before Slack and its re-check.
    _setConfigDirFs({
      realpath: (path) => {
        if (path === aDir) aResolutions++
        if (failing.has(path)) throw Object.assign(new Error('simulated I/O error'), { code: 'EIO' })
        return realpathSync(path)
      },
    })
  })

  afterEach(async () => {
    setConfigDirUnresolvableHook(undefined)
    _resetConfigDirFs()
    // No re-check timer (nor a Slack retry) outlives the test once everything is cancelled and stopped.
    for (const c of controllers) c.cancelAll()
    await Promise.allSettled(retryLaunchesInFlight)
    await Promise.all(managers.map((m) => m.stopAll()))
    for (const h of harnesses) expect(h.conn.clock.pendingCount()).toBe(0)
  })

  interface ConfigDirHarnessOptions {
    codexA?: boolean
    slack?: HarnessOptions['slack']
    appliedPersonas?: HarnessOptions['appliedPersonas']
    serialize?: HarnessOptions['serialize']
  }

  /** What `connections.bringUp` saw: the persona and how many lines were logged before it. */
  interface SlackStepRecord {
    key: string
    linesBefore: number
  }

  /**
   * The harness with A's and B's own config dirs, wired as server.ts wires the
   * hold: the session manager's hook is the controller's `holdForConfigDir`,
   * and `onLeftUp` runs the production session dropper over a recording
   * `drop`. `slackSteps` records each Slack step (step 3) as it starts.
   */
  function makeConfigDirHarness(opts: ConfigDirHarnessOptions = {}): Harness & { slackSteps: SlackStepRecord[] } {
    const slackSteps: SlackStepRecord[] = []
    const dropSession = createNotUpSessionDropper({
      drop: async (key) => {
        dropped.push(key)
        return true
      },
      log: (line) => void consoleLines.push(line),
    })
    let late: Harness | undefined
    const h = makeHarness({
      codexA: opts.codexA,
      slack: opts.slack,
      claudeConfigDirs: { a: aDir, b: join(dir, 'claude-b') },
      checkConfigDir: checkLaunchConfigDir,
      onLeftUp: (persona, state) => {
        leftUp.push({ key: persona.key, state })
        return dropSession(persona, state)
      },
      appliedPersonas: opts.appliedPersonas,
      serialize: opts.serialize,
      bringUp: (persona, tokens) => {
        slackSteps.push({ key: persona.key, linesBefore: late!.lines.length })
        return late!.conn.connections.bringUp(persona, tokens)
      },
    })
    late = h
    setConfigDirUnresolvableHook(h.controller.holdForConfigDir)
    harnesses.push(h)
    return Object.assign(h, { slackSteps })
  }

  // The one full pin of this class's cause sentence; other suites match its
  // class, persona and path prefix and its reason only.
  const settingKey = () => agentProfileFor(a.agent).agentFolder.settingKey
  const unresolvableCause = (reason: string) =>
    `${settingKey()} cannot be resolved to a real path (${reason}); its Slack connection is closed and its launch waits until it resolves`
  const configDirCause = (reason: string) => ({ step: 'claude-config-dir' as const, class: CONFIG_DIR_CLASS, cause: unresolvableCause(reason) })
  const heldState = (reason: string): PersonaBringUpState => ({ outcome: 'retrying', causes: { configDir: configDirCause(reason) } })
  const aPrefix = () => `[slack] ${CONFIG_DIR_CLASS}: personas[${a.index}] ${renderPersonaRef(a.name, a.key)} path=${JSON.stringify(aDir)}: `
  const unresolvableLine = (reason: string) => `${aPrefix()}${unresolvableCause(reason)}`
  const clearedLine = () => `${aPrefix()}${configDirClearedContinuing(settingKey())}`
  const upLine = () => bringUpRetryLaunchingLine(renderPersonaRef(a.name, a.key), configDirResolvedAfter(settingKey()))
  /** Every line of the class, from the controller and the launch path alike. */
  const classLines = (h: Harness) => [...h.lines, ...consoleLines].filter((l) => l.includes(CONFIG_DIR_CLASS))
  /** Whether any agent-director call named A's instance. */
  const adCalledForA = () => JSON.stringify(ad.calls).includes(JSON.stringify(personaInstanceId(a.key)))
  const upPredicate = (h: Harness) => createPersonaUpPredicate(h.conn.manager, h.controller)
  /** Whether any socket of A's (any credential set) is open. */
  const aSocketOpen = (h: Harness, ...more: StubSlack[]) =>
    [h.conn.slack.persona(a.key), ...more].some((stub) => stub.sockets.some((s) => s.connected))
  /** A's socket activity since `since`, as [event, credential set]. */
  const socketActivity = (h: Harness, since: number) =>
    h.conn.slack.activityOf(a.key).slice(since).filter((e) => e.kind === 'socket').map((e) => [e.event, e.credentials])
  const identityOf = (stub: StubSlack) => ({ botUserId: stub.identity.botUserId, botId: stub.identity.botId, teamId: stub.identity.teamId })
  const changeFailedLines = (h: Harness) => h.lines.filter((l) => l.includes(`${PERSONA_CREDENTIALS_CHANGE_FAILED}:`))
  const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  /** The controller's confirmed change of A against the applied set, over the real manager, recording its hooks. */
  function changeA(h: Harness, hookCalls: string[] = [], swaps: CredentialsSwap[] = []) {
    return h.controller.changeCredentials(a, cfg.personas, h.conn.manager, {
      beforeSwap: () => void hookCalls.push('beforeSwap'),
      onSwapped: (swap) => void swaps.push(swap),
    })
  }

  /** Record, per spawn of A, the identity A's connection has at that moment. */
  function recordIdentityAtLaunch(h: Harness): unknown[] {
    const seen: unknown[] = []
    const spawn = ad.client.spawn
    ad.client.spawn = async (params) => {
      if (params.instance_id === personaInstanceId(a.key)) seen.push(h.conn.manager.identity(a.key))
      return spawn(params)
    }
    return seen
  }

  /** A's row, launched at the start, has ended; the next spawn of A collides with it and `get` returns it. */
  function endARow(onGet: () => void = () => {}): void {
    // As A's spawn wrote it, its Bot MCP URL label included (a Claude row ignores it).
    const { labels } = cannedGetResult({}, a, join(dir, 'home'))
    const row = cannedGetResult({ state: 'ended', labels: { ...labels, mcp_url: botMcpUrlLabelValue(botMcpUrl(cfg)) } }, a, join(dir, 'home'))
    const spawn = ad.client.spawn
    ad.client.spawn = async (params) => {
      const spawned = await spawn(params)
      if (params.instance_id === personaInstanceId(a.key)) throw errInstanceIdCollision()
      return spawned
    }
    ad.client.get = async (params) => {
      ad.calls.getCalls.push(params)
      onGet()
      return row
    }
  }

  /** Start pass (A and B launched), then A's directory drops and a restart relaunches A. Returns the call count after the start. */
  async function startThenHoldA(h: Harness): Promise<number> {
    const result = await h.startPass()
    expect([...result.perPersona].sort((x, y) => x.key.localeCompare(y.key))).toEqual(
      [a.key, b.key].sort().map((key) => ({ key, action: 'spawned' })),
    )
    const afterStart = ad.callCount()
    failing.add(aDir)
    // The restart path's relaunch: skipped, which counts no failure toward the restart cap.
    expect(await launchSession(a.key, cfg)).toBe('skipped')
    return afterStart
  }

  test('Codex post-preparation strict failure reaches the installed hold without an AD call or counted failure', async () => {
    const h = makeConfigDirHarness({ codexA: true })
    await h.startPass()
    const before = ad.callCount()
    const prepare = createLaunchPromptPreparer({ appliedConfig: () => cfg, stateDir: join(dir, 'prompts'), removeLegacyReplyHooks: () => {}, log: line => consoleLines.push(line) })
    setSystemPromptPreparer(Object.assign((...args: Parameters<typeof prepare>) => { const result = prepare(...args); failing.add(aDir); return result }, { stateDir: join(dir, 'prompts') }))
    const result = await spawnForPersona(a, cfg)
    expect(result).toMatchObject({ key: a.key, action: 'deferred', deferredBy: { step: 'claude-config-dir', class: CONFIG_DIR_CLASS } })
    expect(ad.callCount()).toBe(before)
    expect(h.stops).toEqual([a.key])
    expect(dropped).toEqual([a.key])
    expect(upPredicate(h)(a.key)).toBe(false)
    expect(upPredicate(h)(b.key)).toBe(true)
    expect(aSocketOpen(h)).toBe(false)
    expect(classLines(h)).toEqual([unresolvableLine('EIO')])
    expect(consoleLines.join('\n')).not.toContain('prompt-write')
    expect(getFailureCount(a.key)).toBe(0)
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    assertNoLeak(h.captured({ result, dropped }))
  })

  // -------------------------------------------------------------------------
  // A hold that starts while A is up
  // -------------------------------------------------------------------------

  test.each([false, true])('hold while up: no agent-director call; A\'s connection is closed (stop, once) and its MCP session dropped once; its row is kept; A is retrying with the configDir cause; one line; B unchanged (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })

    const afterStart = await startThenHoldA(h)

    // The row and instance are kept: nothing reached agent-director.
    expect(ad.callCount()).toBe(afterStart)
    // The connection is closed: the manager's stop, for A only, and no socket of A's open.
    expect(h.stops).toEqual([a.key])
    expect(h.conn.manager.status(a.key)).toBeUndefined()
    expect(aSocketOpen(h)).toBe(false)
    expect(h.conn.clientFor(a.key)).toBeUndefined()
    // Left up once: its MCP session dropped once.
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    expect(h.controller.isUp(a.key)).toBe(false)
    expect(upPredicate(h)(a.key)).toBe(false)
    expect(leftUp).toEqual([{ key: a.key, state: heldState('EIO') }])
    expect(dropped).toEqual([a.key])
    expect(classLines(h)).toEqual([unresolvableLine('EIO')])
    // Its own re-check timer, at the first step of the schedule; nothing else pending (no Slack retry).
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])
    // B: still up and not stopped (its delivery during the hold is pinned in the notices case below).
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    expect(upPredicate(h)(b.key)).toBe(true)
    expect(h.conn.manager.status(b.key)?.state).toBe('up')
    assertNoLeak(h.captured({ leftUp, dropped }))
  })

  test('notices during the hold: a notice for A raised while held posts nothing; after the recovery reconnects A it is posted exactly once, through A\'s client to A\'s destination, and none on B\'s; an event on B during the hold arrives tagged with B', async () => {
    // The server's wiring: the real notifier, event router and flush listener, with the controller as the status listener.
    const received: Array<{ key: string; text: unknown }> = []
    const notifierLines: string[] = []
    const h = makeConfigDirHarness()
    const clientFor = createPersonaClientLookup(h.conn.manager, () => cfg)
    const notifier = createPersonaNotifier({
      getPersona: (key) => supportedPersonaFor(cfg, key),
      clientFor,
      getPersonaConfig: () => cfg,
      isDryRun: () => false,
      log: (line) => void notifierLines.push(line),
    })
    h.conn.onEvent = createPersonaEventRouter({
      routing: {
        receive: async (event, ack, receiver) => {
          await ack()
          received.push({ key: receiver as string, text: (event as { text?: unknown } | undefined)?.text })
        },
        receiveReaction: async (_event, ack) => ack(),
      },
      clientFor,
      getPersona: (k) => supportedPersonaFor(cfg, k),
      log: (line) => void consoleLines.push(line),
    })
    h.conn.onStatus = composePersonaStatusListeners(
      createPersonaUpFlushListener(notifier),
      (key, status) => h.controller.onConnectionStatus(key, status),
    )
    const postsOf = (key: string) => h.conn.slack.persona(key).calls.postMessage
    await startThenHoldA(h)
    expect(h.stops).toEqual([a.key])
    const cp = { aPosts: postsOf(a.key).length, bPosts: postsOf(b.key).length }

    await notifier.notify(a.key, 'a notice raised during the hold')

    // Held: A has no validated client while its connection is closed.
    expect(postsOf(a.key)).toHaveLength(cp.aPosts)
    // B still delivers during A's hold, tagged with B through the real router.
    await h.conn.slack.persona(b.key).socket.deliver(makeChannelMessage({ text: 'for B during the hold' }))
    expect(received).toEqual([{ key: b.key, text: 'for B during the hold' }])
    // A failed re-check at 5 s posts nothing either.
    await h.conn.clock.runNext()
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    expect(postsOf(a.key)).toHaveLength(cp.aPosts)

    failing.delete(aDir)
    await h.conn.clock.runNext()
    await Promise.all(retryLaunchesInFlight)

    // After the reconnect: once, on A's own client, to A's permission_prompts.
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.retryLaunches).toEqual([a.key])
    expect(postsOf(a.key).slice(cp.aPosts)).toEqual([
      noticePost(a.permission_prompts!, formatPersonaNotice(a, 'a notice raised during the hold')),
    ])
    expect(postsOf(b.key)).toHaveLength(cp.bPosts)
    // A later reconnect of A posts nothing again.
    h.conn.slack.persona(a.key).socket.drop()
    await h.conn.clock.flush()
    expect(h.conn.manager.status(a.key)?.state).toBe('up')
    expect(postsOf(a.key)).toHaveLength(cp.aPosts + 1)
    expect(postsOf(b.key)).toHaveLength(cp.bPosts)
    expect(received).toEqual([{ key: b.key, text: 'for B during the hold' }])
    assertNoLeak(h.captured({ leftUp, notifierLines, received, posts: [postsOf(a.key), postsOf(b.key)] }))
  })

  test.each([false, true])('a hold while A\'s lost connection is still reopening ends that episode with one cleared line naming the hold; the recovery connects on a fresh episode (no restored line), and a later drop opens and restores a new one (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    await h.startPass()
    const ref = renderPersonaRef(a.name, a.key)
    const lostPrefix = `[slack] ${PERSONA_CONNECTION_LOST}: personas[${a.index}] ${ref} path=${JSON.stringify(a.credentials_file)}: `
    /** A's Slack episode lines (lost, restored, unreachable, refused), in order. */
    const episodeLines = () =>
      h.lines.filter((l) => /^\[slack\] persona-(connection-lost|connection-restored|slack-unreachable|credentials-refused): /.test(l) && l.includes(ref))
    // A drops; its reopen cannot reach Slack, so its lost line stays open and a reopen retry is due at 5 s.
    const stubA = h.conn.slack.persona(a.key)
    stubA.script.connect.push({ kind: 'network' })
    stubA.socket.drop()
    await h.conn.clock.advance(0)
    expect(h.conn.manager.status(a.key)).toMatchObject({ state: 'retrying', phase: 'reopen' })
    expect(episodeLines()).toEqual([expect.stringMatching(new RegExp(`^${escapeRegExp(lostPrefix)}(?!cleared)`))])

    failing.add(aDir)
    expect(await launchSession(a.key, cfg)).toBe('skipped')

    const closed = `${lostPrefix}cleared: ${configDirHoldConnectionClosed(settingKey())}`
    expect(h.stops).toEqual([a.key])
    expect(episodeLines()).toEqual([episodeLines()[0]!, closed])
    // Only the re-check is pending: the reopen retry ended with the connection.
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])

    failing.delete(aDir)
    await h.conn.clock.runNext()
    await Promise.all(retryLaunchesInFlight)

    // The recovery's fresh connection has no episode: no restored or second cleared line.
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.retryLaunches).toEqual([a.key])
    expect(episodeLines()).toHaveLength(2)
    expect(episodeLines()[1]).toBe(closed)

    // A later drop is a new episode on the new connection: its lost line, then restored on the reopen.
    h.conn.slack.persona(a.key).socket.drop()
    await h.conn.clock.flush()
    expect(h.conn.manager.status(a.key)?.state).toBe('up')
    const later = episodeLines().slice(2)
    expect(later).toHaveLength(2)
    expect(later[0]!.startsWith(lostPrefix)).toBe(true)
    expect(later[0]).not.toContain('cleared')
    expect(later[1]!.startsWith(`[slack] ${PERSONA_CONNECTION_RESTORED}: personas[${a.index}] ${ref} `)).toBe(true)
    expect(h.retryLaunches).toEqual([a.key])
    assertNoLeak(h.captured({ leftUp }))
  })

  test.each([false, true])('retry: while unresolvable, A is re-checked on 5 s doubling to 300 s with no cap; nothing connects, launches, is called or logged (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    await startThenHoldA(h)
    const cp = {
      lines: h.lines.length,
      console: consoleLines.length,
      ad: ad.callCount(),
      resolutions: aResolutions,
      builds: h.conn.slack.buildsOf(a.key).length,
    }

    // A second restart attempt in the same episode: skipped, no new line, no second timer, no second stop.
    expect(await launchSession(a.key, cfg)).toBe('skipped')
    const delays: number[] = []
    for (let i = 0; i < 15; i++) {
      delays.push(h.conn.clock.pending()[0]!.delayMs)
      await h.conn.clock.runNext()
    }

    expect(delays).toEqual([5_000, 10_000, 20_000, 40_000, 80_000, 160_000, ...Array<number>(9).fill(300_000)])
    // One resolution for the restart attempt, then one per re-check: the directory really was checked each time.
    expect(aResolutions - cp.resolutions).toBe(16)
    // Still waiting after 15 failed re-checks: no cap.
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([300_000])
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    // No Slack step and no client built for A while it is held.
    expect(h.slackSteps.filter((s) => s.key === a.key)).toHaveLength(1)
    expect(h.conn.slack.buildsOf(a.key)).toHaveLength(cp.builds)
    expect(h.stops).toEqual([a.key])
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(cp.ad)
    expect(h.lines.slice(cp.lines)).toEqual([])
    expect(consoleLines.slice(cp.console)).toEqual([])
    expect(leftUp).toHaveLength(1)
    expect(dropped).toEqual([a.key])
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    assertNoLeak(h.captured({ leftUp }))
  })

  test.each([false, true])('recovery: once it resolves, one cleared line, then Slack with the held credentials (the file is not re-read), then one launch that resumes A\'s row (no kill, delete or fresh spawn); A is up again (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    await startThenHoldA(h)
    await h.conn.clock.runNext() // a failed re-check at 5 s
    endARow()
    // An edit of A's file during the hold that nobody confirmed: the return must not use it.
    rotateA(h, 'unconfirmed')
    const cp = {
      lines: h.lines.length,
      spawns: ad.calls.spawnCalls.length,
      order: h.order.length,
      slackSteps: h.slackSteps.length,
      bringUpCalls: h.conn.bringUpCalls.length,
      launches: h.launches.length,
      reads: h.reads.get(a.key),
    }

    failing.delete(aDir)
    await h.conn.clock.runNext()
    const launched = await Promise.all(retryLaunchesInFlight)

    // One cleared line, then the Slack step, then one launch, made while A was up on an open socket.
    expect(h.lines.slice(cp.lines)).toEqual([clearedLine(), upLine()])
    expect(h.slackSteps.slice(cp.slackSteps)).toEqual([{ key: a.key, linesBefore: cp.lines + 1 }])
    expect(h.order.slice(cp.order)).toEqual([`slack:${a.key}`, `launch:${a.key}`])
    expect(h.launches.slice(cp.launches)).toEqual([
      { key: a.key, state: 'up', socketConnected: true, authTests: expect.any(Number) },
    ])
    // With the held credentials: the file was not read again, and the tokens are the ones A started with.
    expect(h.reads.get(a.key)).toBe(cp.reads)
    expect(h.conn.bringUpCalls.slice(cp.bringUpCalls)).toEqual([{ key: a.key, gotTokens: true, ownTokens: true }])
    expect(h.conn.manager.identity(a.key)).toEqual(identityOf(h.conn.slack.persona(a.key)))
    // The launch resumed A's row.
    expect(h.retryLaunches).toEqual([a.key])
    expect(launched).toEqual([{ key: a.key, action: 'resumed' }])
    expect(ad.spawnedIds().slice(cp.spawns)).toEqual([personaInstanceId(a.key)])
    expect(ad.calls.getCalls).toEqual([{ instance_id: personaInstanceId(a.key) }])
    expect(ad.calls.resumeCalls).toEqual([{ instance_id: personaInstanceId(a.key), ...(codexA ? {} : { delivery: 'busy_send', send_mode: 'steer_turn' }) }])
    expect(ad.calls.killCalls).toEqual([])
    expect(ad.calls.deleteCalls).toEqual([])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(upPredicate(h)(a.key)).toBe(true)
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.stops).toEqual([a.key])
    expect(leftUp).toHaveLength(1)
    expect(h.conn.clock.pendingCount()).toBe(0)
    await h.conn.clock.advance(3_600_000)
    expect(h.retryLaunches).toEqual([a.key])
    expect(classLines(h)).toEqual([unresolvableLine('EIO'), clearedLine()])

    // A later drop is a new episode: one new line, its connection closed again, its schedule back at 5 s.
    failing.add(aDir)
    expect(await launchSession(a.key, cfg)).toBe('skipped')
    expect(classLines(h)).toEqual([unresolvableLine('EIO'), clearedLine(), unresolvableLine('EIO')])
    expect(h.stops).toEqual([a.key, a.key])
    expect(aSocketOpen(h)).toBe(false)
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])
    expect(leftUp.map((l) => l.key)).toEqual([a.key, a.key])
    expect(dropped).toEqual([a.key, a.key])
    assertNoLeak(h.captured({ leftUp, launched }))
  })

  test('recovery with Slack unreachable: A is Slack-retrying and nothing is launched; the launch waits for the manager\'s up, then runs once', async () => {
    const h = makeConfigDirHarness()
    await startThenHoldA(h)
    // A's next auth.test (its return) cannot reach Slack; the manager's retry 5 s later succeeds.
    h.conn.slack.persona(a.key).script.authTest.push({ kind: 'network' })
    const cp = { order: h.order.length, ad: ad.callCount() }

    failing.delete(aDir)
    await h.conn.clock.advance(5_000)
    await Promise.all(retryLaunchesInFlight)

    expect(classLines(h)).toEqual([unresolvableLine('EIO'), clearedLine()])
    expect(h.order.slice(cp.order)).toEqual([`slack:${a.key}`])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'retrying', causes: { slack: expect.objectContaining({ step: 'slack' }) } })
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(cp.ad)

    await h.conn.clock.advance(5_000)
    await Promise.all(retryLaunchesInFlight)

    expect(h.retryLaunches).toEqual([a.key])
    expect(h.order.slice(cp.order)).toEqual([`slack:${a.key}`, `launch:${a.key}`])
    expect(h.launches.filter((l) => l.key === a.key).at(-1)).toMatchObject({ state: 'up', socketConnected: true })
    expect(h.lines.filter((l) => l.startsWith(`[slack] persona ${renderPersonaRef(a.name, a.key)}: up after`))).toEqual([
      `[slack] persona ${renderPersonaRef(a.name, a.key)}: up after its bring-up retry (Slack) — launching`,
    ])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    await h.conn.clock.advance(3_600_000)
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    assertNoLeak(h.captured({ leftUp }))
  })

  test.each([false, true])('race fallback: the recovery launch\'s ladder finds the directory unresolvable again: the row is kept (no kill, delete, resume or fresh spawn), A is held again with its new connection closed; once it resolves the same row is resumed (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    await startThenHoldA(h)
    // The directory drops again between the re-check and the ladder's comparison of A's row.
    let dropAtGet = true
    endARow(() => {
      if (dropAtGet) failing.add(aDir)
    })
    const cp = { spawns: ad.calls.spawnCalls.length }

    failing.delete(aDir)
    await h.conn.clock.runNext()
    const [first] = await Promise.all(retryLaunchesInFlight)

    expect(first).toMatchObject({ key: a.key, action: 'deferred' })
    expect(ad.spawnedIds().slice(cp.spawns)).toEqual([personaInstanceId(a.key)])
    expect(ad.calls.resumeCalls).toEqual([])
    expect(ad.calls.killCalls).toEqual([])
    expect(ad.calls.deleteCalls).toEqual([])
    // Held again: the connection its return opened is closed, its session dropped again.
    expect(h.stops).toEqual([a.key, a.key])
    expect(aSocketOpen(h)).toBe(false)
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    expect(classLines(h)).toEqual([unresolvableLine('EIO'), clearedLine(), unresolvableLine('EIO')])
    expect(leftUp.map((l) => l.key)).toEqual([a.key, a.key])
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])

    dropAtGet = false
    failing.delete(aDir)
    await h.conn.clock.runNext()
    const launched = await Promise.all(retryLaunchesInFlight)

    expect(launched.at(-1)).toEqual({ key: a.key, action: 'resumed' })
    expect(ad.calls.resumeCalls).toEqual([{ instance_id: personaInstanceId(a.key), ...(codexA ? {} : { delivery: 'busy_send', send_mode: 'steer_turn' }) }])
    expect(ad.calls.killCalls).toEqual([])
    expect(ad.calls.deleteCalls).toEqual([])
    expect(h.retryLaunches).toEqual([a.key, a.key])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    assertNoLeak(h.captured({ leftUp, launched }))
  })

  test.each([false, true])('cancel: cancel(A) during the hold leaves no timer; nothing is re-checked, connected or launched afterwards (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    await startThenHoldA(h)
    const resolutions = aResolutions
    const slackSteps = h.slackSteps.length

    h.controller.cancel(a.key)

    expect(h.conn.clock.pendingCount()).toBe(0)
    failing.delete(aDir)
    await h.conn.clock.advance(3_600_000)
    expect(aResolutions).toBe(resolutions)
    expect(h.slackSteps).toHaveLength(slackSteps)
    expect(h.retryLaunches).toEqual([])
    expect(classLines(h)).toEqual([unresolvableLine('EIO')])
    assertNoLeak(h.captured({ leftUp }))
  })

  test.each([false, true])('A held, then dropped from the applied set: its next re-check probes nothing, schedules nothing and ends its retries with one line; A is never connected or launched; B unaffected (Codex=%s)', async codexA => {
    let applied: Persona[] | undefined
    const h = makeConfigDirHarness({ codexA, appliedPersonas: () => applied ?? cfg.personas })
    await startThenHoldA(h)
    const cp = { lines: h.lines.length, console: consoleLines.length, ad: ad.callCount(), resolutions: aResolutions, slackSteps: h.slackSteps.length }

    applied = [b]
    await h.conn.clock.advance(5_000)

    expect(aResolutions).toBe(cp.resolutions)
    expect(h.conn.clock.pendingCount()).toBe(0)
    expect(h.lines.slice(cp.lines)).toEqual([
      configDirRetryStoppedLine(renderPersonaRef(a.name, a.key), settingKey()),
    ])
    expect(consoleLines.slice(cp.console)).toEqual([])
    // Its directory resolving later changes nothing.
    failing.delete(aDir)
    await h.conn.clock.advance(3_600_000)
    expect(aResolutions).toBe(cp.resolutions)
    expect(h.slackSteps).toHaveLength(cp.slackSteps)
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(cp.ad)
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    expect(upPredicate(h)(b.key)).toBe(true)
    assertNoLeak(h.captured({ leftUp }))
  })

  test('hold while A retries its bring-up for Slack: the hold closes it, so no Slack retry runs while held; once the directory resolves A connects and is launched once, through its claude_config_dir return', async () => {
    // A's first auth.test cannot reach Slack: retrying at the start pass, its retry due at 5 s.
    const h = makeConfigDirHarness({ slack: { a: { authTest: [{ kind: 'network' }] } } })
    const started = await h.startPass()
    expect(started.perPersona.find((p) => p.key === a.key)).toMatchObject({ action: 'not-brought-up', outcome: 'retrying' })
    // Held at 1 s, so its re-checks (6 s, …) never share an instant with the Slack retry it cancelled.
    await h.conn.clock.advance(1_000)
    failing.add(aDir)
    expect(await launchSession(a.key, cfg)).toBe('skipped')
    const authTests = h.conn.slack.persona(a.key).calls.authTest.length

    expect(h.stops).toEqual([a.key])
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])
    // Never up: nothing to leave, no session to drop.
    expect(leftUp).toEqual([])
    expect(dropped).toEqual([])

    // 5 s: the Slack retry that was due does not run.
    await h.conn.clock.advance(4_000)
    expect(h.conn.slack.persona(a.key).calls.authTest).toHaveLength(authTests)
    expect(adCalledForA()).toBe(false)

    failing.delete(aDir)
    await h.conn.clock.advance(1_000)
    await Promise.all(retryLaunchesInFlight)

    expect(classLines(h)).toEqual([unresolvableLine('EIO'), clearedLine()])
    expect(h.retryLaunches).toEqual([a.key])
    expect(ad.spawnedIds()).toEqual([personaInstanceId(b.key), personaInstanceId(a.key)])
    expect(h.lines.filter((l) => l.startsWith(`[slack] persona ${renderPersonaRef(a.name, a.key)}: up after`))).toEqual([upLine()])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    await h.conn.clock.advance(3_600_000)
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    assertNoLeak(h.captured({ started, leftUp }))
  })

  test.each([false, true])('a Slack launch queued behind an operation that holds A does nothing when its turn comes, though the directory resolved by then: no spawn without a connection; the recovery\'s own launch runs once, after the reconnect (Codex=%s)', async codexA => {
    const serializer = createPersonaSerializer()
    // A's first auth.test cannot reach Slack: retrying at the start pass, its retry due at 5 s.
    const h = makeConfigDirHarness({ codexA, slack: { a: { authTest: [{ kind: 'network' }] } }, serialize: serializer.run })
    const started = await h.startPass()
    expect(started.perPersona.find((p) => p.key === a.key)).toMatchObject({ action: 'not-brought-up', outcome: 'retrying' })
    // An operation for A (a restart's relaunch) takes A's turn first and waits on a gate.
    let openGate!: () => void
    const gate = new Promise<void>((resolve) => (openGate = resolve))
    const ahead = serializer.run(a.key, async () => {
      await gate
      failing.add(aDir)
      const outcome = await launchSession(a.key, cfg)
      // The directory is back before the queued launch's turn; the hold's re-check has not run yet.
      failing.delete(aDir)
      return outcome
    })

    // 5 s: A's Slack retry succeeds, so its up queues the controller's launch behind the operation.
    await h.conn.clock.advance(5_000)
    expect(h.conn.manager.status(a.key)?.state).toBe('up')
    expect(h.retryLaunches).toEqual([])

    openGate()
    expect(await ahead).toBe('skipped')
    await serializer.whenIdle(a.key)
    await Promise.all(retryLaunchesInFlight)

    // The queued launch found A held with no connection: nothing launched, nothing reached agent-director.
    expect(h.stops).toEqual([a.key])
    expect(aSocketOpen(h)).toBe(false)
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    expect(h.retryLaunches).toEqual([])
    expect(adCalledForA()).toBe(false)
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])

    // The re-check: cleared, reconnected, then its own launch, once.
    await h.conn.clock.advance(5_000)
    await serializer.whenIdle(a.key)
    await Promise.all(retryLaunchesInFlight)

    expect(classLines(h)).toEqual([unresolvableLine('EIO'), clearedLine()])
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.launches.filter((l) => l.key === a.key)).toEqual([
      { key: a.key, state: 'up', socketConnected: true, authTests: expect.any(Number) },
    ])
    expect(h.lines.filter((l) => l.startsWith(`[slack] persona ${renderPersonaRef(a.name, a.key)}: up after`))).toEqual([upLine()])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    await h.conn.clock.advance(3_600_000)
    await serializer.whenIdle(a.key)
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    assertNoLeak(h.captured({ started, leftUp }))
  })

  test.each<[string, (h: Harness) => Promise<void>]>([
    ['never brought up', async () => {}],
    [
      'cancelled',
      async (h) => {
        await h.startPass()
        h.controller.cancel(a.key)
      },
    ],
  ])('holdForConfigDir for A %s returns false and holds nothing (no line, no timer, no stop); the launch path then logs the line itself on each attempt', async (_label, arrange) => {
    const h = makeConfigDirHarness()
    await arrange(h)
    failing.add(aDir)
    const failure = checkLaunchConfigDir(a)
    if (failure.ok) throw new Error('A\'s claude_config_dir should be unresolvable')
    const cp = { lines: h.lines.length, console: consoleLines.length, ad: ad.callCount() }

    expect(h.controller.holdForConfigDir(a, failure)).toBe(false)
    expect(h.lines.slice(cp.lines)).toEqual([])
    expect(h.conn.clock.pendingCount()).toBe(0)

    expect(await launchSession(a.key, cfg)).toBe('skipped')
    expect(await launchSession(a.key, cfg)).toBe('skipped')

    expect(consoleLines.slice(cp.console).filter((l) => l.includes(CONFIG_DIR_CLASS))).toEqual([unresolvableLine('EIO'), unresolvableLine('EIO')])
    expect(h.lines.slice(cp.lines)).toEqual([])
    expect(h.conn.clock.pendingCount()).toBe(0)
    expect(h.stops).toEqual([])
    expect(ad.callCount()).toBe(cp.ad)
    expect(h.controller.state(a.key)).toBeUndefined()
    assertNoLeak(h.captured({ leftUp }))
  })

  // -------------------------------------------------------------------------
  // Unresolvable before the Slack step: never connects
  // -------------------------------------------------------------------------

  test.each([false, true])('bring-up: A whose claude_config_dir is a symlink pointing to nothing never connects (no Slack step, no client) and is never launched; it ends retrying with this cause; B is launched; once the drive is back A connects, then is launched (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    rmSync(aTarget, { recursive: true })

    const result = await h.startPass()

    expect(result.perPersona.find((p) => p.key === a.key)).toEqual({
      key: a.key,
      action: 'not-brought-up',
      outcome: 'retrying',
      failures: [configDirCause(DANGLING)],
    })
    expectBLaunched(h, result)
    // Checked after its credentials and working directory, before any Slack step.
    expect(markersOf(h, a.key)).toEqual([`credentials:${a.key}`, `directory:${a.key}`])
    expect(h.slackSteps.filter((s) => s.key === a.key)).toEqual([])
    expect(h.conn.slack.buildsOf(a.key)).toEqual([])
    expect(h.conn.manager.status(a.key)).toBeUndefined()
    expect(h.stops).toEqual([])
    expect(ad.spawnedIds()).toEqual([personaInstanceId(b.key)])
    expect(adCalledForA()).toBe(false)
    expect(h.controller.state(a.key)).toEqual(heldState(DANGLING))
    expect(upPredicate(h)(a.key)).toBe(false)
    expect(leftUp).toEqual([])
    expect(classLines(h)).toEqual([unresolvableLine(DANGLING)])

    // Still dangling at the first re-check; the drive is back for the second.
    await h.conn.clock.advance(5_000)
    expect(h.retryLaunches).toEqual([])
    expect(h.conn.slack.buildsOf(a.key)).toEqual([])
    expect(adCalledForA()).toBe(false)
    mkdirSync(aTarget)
    await h.conn.clock.advance(10_000)
    await Promise.all(retryLaunchesInFlight)

    expect(markersOf(h, a.key)).toEqual(fullOrder(a.key))
    expect(h.conn.bringUpCalls.filter((c) => c.key === a.key)).toEqual([{ key: a.key, gotTokens: true, ownTokens: true }])
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.launches.filter((l) => l.key === a.key)).toEqual([{ key: a.key, state: 'up', socketConnected: true, authTests: 1 }])
    expect(ad.spawnedIds()).toEqual([personaInstanceId(b.key), personaInstanceId(a.key)])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(classLines(h)).toEqual([unresolvableLine(DANGLING), clearedLine()])
    expect(h.conn.clock.pendingCount()).toBe(0)
    assertNoLeak(h.captured({ result, leftUp }))
  })

  test.each([false, true])('directory retry: A with a missing working directory and a dangling claude_config_dir is checked for the latter only once its directory is back; held there with no connection; connects and is launched once both resolve (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    rmSync(a.working_directory, { recursive: true })
    rmSync(aTarget, { recursive: true })

    const result = await h.startPass()

    expect(result.perPersona.find((p) => p.key === a.key)).toMatchObject({ action: 'not-brought-up', outcome: 'retrying' })
    expect(h.controller.state(a.key)?.causes.directory).toBeDefined()
    expect(classLines(h)).toEqual([])

    // 5 s: the directory is back; the claude_config_dir check right after holds A before Slack.
    mkdirSync(a.working_directory)
    await h.conn.clock.advance(5_000)

    expect(h.controller.state(a.key)).toEqual(heldState(DANGLING))
    expect(classLines(h)).toEqual([unresolvableLine(DANGLING)])
    expect(h.slackSteps.filter((s) => s.key === a.key)).toEqual([])
    expect(h.conn.slack.buildsOf(a.key)).toEqual([])
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])

    mkdirSync(aTarget)
    await h.conn.clock.advance(5_000)
    await Promise.all(retryLaunchesInFlight)

    expect(markersOf(h, a.key)).toEqual([
      `credentials:${a.key}`,
      `directory:${a.key}`,
      `directory:${a.key}`,
      `slack:${a.key}`,
      `launch:${a.key}`,
    ])
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.lines.filter((l) => l.startsWith(`[slack] persona ${renderPersonaRef(a.name, a.key)}: up after`))).toEqual([upLine()])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(classLines(h)).toEqual([unresolvableLine(DANGLING), clearedLine()])
    expect(h.stops).toEqual([])
    assertNoLeak(h.captured({ result, leftUp }))
  })

  // -------------------------------------------------------------------------
  // A confirmed credentials change while A is held: A has no connection, so
  // it takes the new file and opens nothing; its return connects with it
  // -------------------------------------------------------------------------

  test.each<[string, StubSlackOptions['authTest'], boolean]>([
    ['held while up', undefined, false],
    ['held while retrying its bring-up for Slack', [{ kind: 'network' }], false],
    ['Codex held while up', undefined, true],
  ])('credentials change %s: retrying with no connection; nothing opens and no swap hook runs; the new file is held; A returns on the new tokens once the directory resolves', async (_label, authTest, codexA) => {
    const h = makeConfigDirHarness({ codexA, ...(authTest === undefined ? {} : { slack: { a: { authTest } } }) })
    await h.startPass()
    failing.add(aDir)
    expect(await launchSession(a.key, cfg)).toBe('skipped')
    expect(h.stops).toEqual([a.key])
    const cp = { activity: h.conn.slack.activityOf(a.key).length, slackSteps: h.slackSteps.length, bBuilds: h.conn.slack.buildsOf(b.key).length }
    const edited = rotateA(h, 'edited')
    const hookCalls: string[] = []
    const swaps: CredentialsSwap[] = []

    const result = await changeA(h, hookCalls, swaps)

    expect(result).toEqual({ kind: 'retrying', connection: 'none' })
    expect(hookCalls).toEqual([])
    expect(swaps).toEqual([])
    expect(h.controller.credentialsDigest(a.key)).toBe(edited.digest)
    // Up to the re-check at 5 s: nothing opened for A, not even a Slack retry.
    await h.conn.clock.advance(4_999)
    expect(h.conn.slack.activityOf(a.key).slice(cp.activity)).toEqual([])
    expect(h.slackSteps).toHaveLength(cp.slackSteps)
    expect(aSocketOpen(h, edited.stub)).toBe(false)
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    expect(changeFailedLines(h)).toEqual([])
    expect(h.retryLaunches).toEqual([])

    const identityAtLaunch = recordIdentityAtLaunch(h)
    failing.delete(aDir)
    await h.conn.clock.advance(1)
    await Promise.all(retryLaunchesInFlight)

    // It returned on the new tokens only: no client of the old set built again.
    expect(h.conn.slack.activityOf(a.key).slice(cp.activity).filter((e) => e.credentials === INITIAL_CREDENTIALS)).toEqual([])
    expect(h.conn.bringUpCalls.filter((c) => c.key === a.key).at(-1)).toEqual({ key: a.key, gotTokens: true, ownTokens: false })
    expect(h.conn.manager.identity(a.key)).toEqual(identityOf(edited.stub))
    expect(identityAtLaunch).toEqual([identityOf(edited.stub)])
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.controller.credentialsDigest(a.key)).toBe(edited.digest)
    expect(h.conn.slack.buildsOf(b.key)).toHaveLength(cp.bBuilds)
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.conn.clock.pendingCount()).toBe(0)
    assertNoLeak(h.captured({ result, swaps, hookCalls, leftUp }))
  })

  test('credentials change while held to a file Slack would refuse: taken with no Slack call; at the return Slack refuses it: A is broken by its credentials, not launched, not retried', async () => {
    const h = makeConfigDirHarness()
    const afterStart = await startThenHoldA(h)
    const cp = { activity: h.conn.slack.activityOf(a.key).length }
    const refused = rotateA(h, 'refused', { authTest: [{ kind: 'platform', error: 'invalid_auth' }] })

    const result = await changeA(h)

    expect(result).toEqual({ kind: 'retrying', connection: 'none' })
    expect(h.conn.slack.activityOf(a.key).slice(cp.activity)).toEqual([])
    expect(refused.stub.calls.authTest).toEqual([])

    failing.delete(aDir)
    await h.conn.clock.advance(5_000)
    await Promise.all(retryLaunchesInFlight)

    expect(refused.stub.calls.authTest).toHaveLength(1)
    const state = h.controller.state(a.key)
    expect(state?.outcome).toBe('broken')
    expect(state?.causes.slack?.class).toBe(PERSONA_CREDENTIALS_REFUSED)
    expect(h.lines.filter((l) => l.includes(`${PERSONA_CREDENTIALS_REFUSED}:`))).toHaveLength(1)
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(afterStart)
    expect(h.conn.clock.pendingCount()).toBe(0)
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    assertNoLeak(h.captured({ result, leftUp }))
  })

  test('credentials change while held to a missing file: failed with one change-failed line (it keeps its current credentials); A returns on its held tokens', async () => {
    const h = makeConfigDirHarness()
    await startThenHoldA(h)
    const oldDigest = h.controller.credentialsDigest(a.key)
    rmSync(a.credentials_file)

    const result = await changeA(h)

    if (result.kind !== 'failed') throw new Error(`expected a failed change, got ${result.kind}`)
    expect(changeFailedLines(h)).toEqual([
      formatCredentialsChangeFailed({ name: a.name, key: a.key, index: a.index, path: a.credentials_file, cause: result.cause, kept: 'content' }),
    ])
    expect(h.controller.credentialsDigest(a.key)).toBe(oldDigest)
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))

    failing.delete(aDir)
    await h.conn.clock.advance(5_000)
    await Promise.all(retryLaunchesInFlight)

    expect(h.conn.bringUpCalls.filter((c) => c.key === a.key).at(-1)).toEqual({ key: a.key, gotTokens: true, ownTokens: true })
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    assertNoLeak(h.captured({ result, leftUp }))
  })

  // Rows: the new file's auth.test script, and when the hold starts: during
  // the reconnect's first attempt (`never` answers; changeCredentials is still
  // pending), after it resolved retrying with the old connection kept, or
  // during its first attempt once Slack refused A's own connection (its
  // reopen: `invalid_auth`), so A is broken when the hold starts.
  test.each<[string, StubSlackOptions['authTest'], 'in-flight' | 'retrying' | 'in-flight, own connection refused']>([
    ['while its first attempt is in flight', [{ kind: 'never' }], 'in-flight'],
    ['while it is retrying (the old connection kept)', [{ kind: 'network' }], 'retrying'],
    ['while its first attempt is in flight and Slack has refused A\'s own connection', [{ kind: 'never' }], 'in-flight, own connection refused'],
  ])('a hold that starts during a confirmed change\'s reconnect %s closes the reconnect with the connection: no swap ever; A keeps the new file and returns on it, unless Slack refused it: then skipped, broken, the old content held', async (_label, authTest, when) => {
    const h = makeConfigDirHarness()
    await h.startPass()
    const cp = { activity: h.conn.slack.activityOf(a.key).length }
    const oldDigest = h.controller.credentialsDigest(a.key)
    const edited = rotateA(h, 'edited', { authTest })
    const hookCalls: string[] = []
    const swaps: CredentialsSwap[] = []

    const changing = changeA(h, hookCalls, swaps)
    if (when === 'retrying') expect(await changing).toEqual({ kind: 'retrying', connection: 'kept' })
    else await h.conn.clock.advance(0)
    if (when === 'in-flight, own connection refused') {
      const stubA = h.conn.slack.persona(a.key)
      stubA.script.connect.push({ kind: 'platform', error: 'invalid_auth' })
      stubA.socket.drop()
      await h.conn.clock.advance(0)
      expect(h.conn.manager.status(a.key)).toMatchObject({ state: 'broken', phase: 'reopen' })
    }
    failing.add(aDir)
    expect(await launchSession(a.key, cfg)).toBe('skipped')
    const result = await changing

    expect(h.stops).toEqual([a.key])
    expect(aSocketOpen(h, edited.stub)).toBe(false)
    if (when === 'in-flight, own connection refused') {
      // Slack's refusal is kept: the change is not taken, and stays pending for the recovery.
      expect(result).toEqual({ kind: 'skipped' })
      expect(h.controller.state(a.key)).toMatchObject({
        outcome: 'broken',
        causes: { slack: { class: PERSONA_CREDENTIALS_REFUSED }, configDir: configDirCause('EIO') },
      })
      expect(h.controller.credentialsDigest(a.key)).toBe(oldDigest)
      expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])
      failing.delete(aDir)
      await h.conn.clock.advance(5_000)
      await Promise.all(retryLaunchesInFlight)
      // It stays broken: no Slack step for the new file, no launch, no swap.
      expect(edited.stub.calls.authTest).toEqual([])
      expect(swaps).toEqual([])
      expect(hookCalls).toEqual([])
      expect(h.retryLaunches).toEqual([])
      expect(h.controller.state(a.key)?.outcome).toBe('broken')
      expect(h.controller.credentialsDigest(a.key)).toBe(oldDigest)
      expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
      expect(h.conn.clock.pendingCount()).toBe(0)
      assertNoLeak(h.captured({ result, swaps, hookCalls, leftUp }))
      return
    }
    expect(result).toEqual(when === 'in-flight' ? { kind: 'retrying', connection: 'none' } : { kind: 'retrying', connection: 'kept' })
    expect(h.controller.state(a.key)).toEqual(heldState('EIO'))
    expect(h.controller.credentialsDigest(a.key)).toBe(edited.digest)
    // Only the re-check is pending: the reconnect's retry ended with the connection.
    expect(h.conn.clock.pending().map((t) => t.delayMs)).toEqual([5_000])

    const identityAtLaunch = recordIdentityAtLaunch(h)
    failing.delete(aDir)
    await h.conn.clock.advance(5_000)
    await Promise.all(retryLaunchesInFlight)

    expect(swaps).toEqual([])
    expect(hookCalls).toEqual([])
    expect(socketActivity(h, cp.activity).filter(([event]) => event === 'connected')).toEqual([['connected', 'edited']])
    expect(h.conn.manager.identity(a.key)).toEqual(identityOf(edited.stub))
    expect(identityAtLaunch).toEqual([identityOf(edited.stub)])
    expect(h.retryLaunches).toEqual([a.key])
    expect(h.controller.state(a.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.controller.credentialsDigest(a.key)).toBe(edited.digest)
    expect(changeFailedLines(h)).toEqual([])
    expect(h.controller.state(b.key)).toEqual({ outcome: 'up', causes: {} })
    expect(h.conn.clock.pendingCount()).toBe(0)
    assertNoLeak(h.captured({ result, swaps, hookCalls, leftUp }))
  })

  test.each([false, true])('a hold on a persona Slack had refused keeps the refusal: its connection is closed, and once the directory resolves one "stays broken" cleared line; no Slack step, no launch (Codex=%s)', async codexA => {
    const h = makeConfigDirHarness({ codexA })
    await h.startPass()
    // A's reopen is refused: broken by its credentials, its instance left running.
    const stubA = h.conn.slack.persona(a.key)
    stubA.script.connect.push({ kind: 'platform', error: 'invalid_auth' })
    stubA.socket.drop()
    await h.conn.clock.flush()
    expect(h.conn.manager.status(a.key)).toMatchObject({ state: 'broken' })
    expect(leftUp.map((l) => l.key)).toEqual([a.key])
    const cp = { ad: ad.callCount(), slackSteps: h.slackSteps.length }

    failing.add(aDir)
    const failure = checkLaunchConfigDir(a)
    if (failure.ok) throw new Error('A\'s claude_config_dir should be unresolvable')
    expect(h.controller.holdForConfigDir(a, failure)).toBe(true)

    expect(h.stops).toEqual([a.key])
    expect(h.controller.state(a.key)).toMatchObject({
      outcome: 'broken',
      causes: { slack: { class: PERSONA_CREDENTIALS_REFUSED }, configDir: configDirCause('EIO') },
    })
    // Not up before the hold: not told again.
    expect(leftUp).toHaveLength(1)

    failing.delete(aDir)
    await h.conn.clock.advance(5_000)
    await Promise.all(retryLaunchesInFlight)

    expect(classLines(h)).toEqual([
      unresolvableLine('EIO'),
      expect.stringMatching(new RegExp(`^${escapeRegExp(aPrefix())}cleared: .*stays broken`)),
    ])
    expect(h.slackSteps).toHaveLength(cp.slackSteps)
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(cp.ad)
    expect(h.controller.state(a.key)).toMatchObject({ outcome: 'broken', causes: { slack: { class: PERSONA_CREDENTIALS_REFUSED } } })
    expect(h.controller.state(a.key)?.causes.configDir).toBeUndefined()
    expect(h.conn.clock.pendingCount()).toBe(0)
    assertNoLeak(h.captured({ leftUp }))
  })
})



describe('Agent refusal at the shared bring-up controller', () => {
  test('restoring a stale up entry stops it and rechecks local credentials and refuses invalid replacement tokens', async () => {
    const h = makeHarness({ appliedPersonas: () => cfg.personas })
    await h.startPass()
    const old = h.controller.credentialsDigest(a.key)
    const reads = h.reads.get(a.key)!
    cfg = { ...cfg, personas: [refusePersona(a), b] }
    // Publication may precede the serialized refusal turn. A return must not
    // mistake this old up cache or its tokens for confirmed current service.
    const bad = writeCredentialsFile(dir, relative(dir, a.credentials_file), { bot_token: undefined })
    expect(bad).toBe(a.credentials_file)
    cfg = { ...cfg, personas: [a, b] }
    const result = await h.controller.bringUp(a, cfg.personas, { returnFromRefusal: true })
    expect(result.outcome).toBe('broken')
    expect(h.controller.isUp(a.key)).toBe(false)
    expect(h.stops).toEqual([a.key])
    expect(h.reads.get(a.key)).toBe(reads + 1)
    expect(h.controller.credentialsDigest(a.key)).not.toBe(old)
    expect(h.controller.isUp(b.key)).toBe(true)
    expect(h.retryLaunches).toEqual([])
    assertNoLeak(h.captured({ result }))
  })

  test('refusal attempts the connection close and not-up drop independently even when the drop fails', async () => {
    const drops: string[] = []
    const h = makeHarness({
      appliedPersonas: () => cfg.personas,
      onLeftUp: p => { drops.push(p.key); throw new Error(sentinelInMessage('drop')) },
    })
    await h.startPass()
    const calls = ad.callCount()
    const refused = refusePersona(a)
    cfg = { ...cfg, personas: [refused, b] }
    await expectRejectionToThrow(h.controller.bringUp(refused, cfg.personas))
    expect(drops).toEqual([a.key])
    expect(h.stops).toEqual([a.key])
    expect(h.conn.manager.status(a.key)).toBeUndefined()
    expect(h.controller.isUp(a.key)).toBe(false)
    expect(h.controller.isUp(b.key)).toBe(true)
    expect(ad.callCount()).toBe(calls)
    assertNoLeak(h.captured())
  })
})



test.each(['refused-again', 'shutdown'] as const)('restoration rechecks %s after waiting for the stale connection to stop', async boundary => {
  let shuttingDown = false
  const h = makeHarness({ appliedPersonas: () => cfg.personas, isShuttingDown: () => shuttingDown })
  await h.startPass()
  const stop = h.conn.manager.stop.bind(h.conn.manager)
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  const held = spyOn(h.conn.manager, 'stop').mockImplementation(async (key, reason) => {
    await stop(key, reason); entered.resolve(); await gate.promise
  })
  const reads = h.reads.get(a.key)
  const restoring = h.controller.bringUp(a, cfg.personas, { returnFromRefusal: true })
  try {
    await entered.promise
    if (boundary === 'shutdown') shuttingDown = true
    else cfg = { ...cfg, personas: [refusePersona(a), b] }
  } finally { gate.resolve(); await restoring; held.mockRestore() }
  expect(h.reads.get(a.key)).toBe(reads)
  expect(h.conn.manager.status(a.key)).toBeUndefined()
  expect(h.retryLaunches).toEqual([])
  expect(h.controller.isUp(a.key)).toBe(false)
  assertNoLeak(h.captured())
})
test('initial refusal skips credentials, directory checks, Slack and launch while the peer starts', async () => {
  const h = makeHarness({ appliedPersonas: () => cfg.personas })
  cfg.personas[0] = refusedPersona(a)
  h.forbidReads.add(a.key)
  await h.startPass()
  expect(h.reads.get(a.key) ?? 0).toBe(0)
  expect(h.order.filter(step => step.endsWith(`:${a.key}`))).toEqual([])
  expect(h.conn.slack.persona(a.key).callLog).toEqual([])
  expect(h.launches.map(record => record.key)).toEqual([b.key])
  assertNoLeak(h.captured())
})

describe('return from Agent Delivery refusal uses fresh ordinary checks', () => {
  test.each(['up', 'broken', 'retrying'] as const)('restoration discards the cached %s outcome, tokens and retries before reading the current credentials once', async cached => {
    const authTest: StubSlackOptions['authTest'] = cached === 'broken' ? [{ kind: 'platform', error: 'invalid_auth' }]
      : cached === 'retrying' ? [{ kind: 'network' }] : undefined
    const h = makeHarness({ slack: { a: { authTest } }, appliedPersonas: () => cfg.personas })
    await h.controller.bringUp(a, cfg.personas)
    await h.controller.bringUp(b, cfg.personas)
    expect(h.controller.state(a.key)!.outcome).toBe(cached)
    const old = h.conn.slack.persona(a.key), peer = h.conn.slack.persona(b.key)
    const cp = { reads: h.reads.get(a.key)!, peerReads: h.reads.get(b.key), peerCalls: peer.callLog.length, oldCalls: old.callLog.length }
    const rotated = rotateA(h, 'restored')
    expect((await h.controller.bringUp(a, cfg.personas, { returnFromRefusal: true })).outcome).toBe('up')
    expect(h.reads.get(a.key)).toBe(cp.reads + 1)
    expect(h.controller.credentialsDigest(a.key)).toBe(rotated.digest)
    expect(rotated.stub.calls.authTest).toHaveLength(1)
    expect(rotated.stub.sockets.filter(s => s.connected)).toHaveLength(1)
    expect(old.sockets.some(s => s.connected)).toBe(false)
    expect(h.stops).toEqual([a.key])
    expect(h.reads.get(b.key)).toBe(cp.peerReads)
    expect(peer.callLog).toHaveLength(cp.peerCalls)
    const afterRestore = old.callLog.length
    expect(afterRestore).toBe(cp.oldCalls)
    await h.conn.clock.advance(PERSONA_RETRY_BASE_S * 1000)
    expect(old.callLog).toHaveLength(afterRestore)
    expect(rotated.stub.calls.authTest).toHaveLength(1)
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(0)
    expect(h.conn.clock.pendingCount()).toBe(0)
    assertNoLeak(h.captured())
  })

  test('a cached up outcome cannot bypass a new ordinary directory failure, and the peer remains connected', async () => {
    const h = makeHarness({ appliedPersonas: () => cfg.personas })
    await h.controller.bringUp(a, cfg.personas)
    await h.controller.bringUp(b, cfg.personas)
    const peer = h.conn.slack.persona(b.key), peerCalls = peer.callLog.length
    const rotated = rotateA(h, 'directory-fails')
    rmSync(a.working_directory, { recursive: true, force: true })
    expect((await h.controller.bringUp(a, cfg.personas, { returnFromRefusal: true })).outcome).toBe('retrying')
    expect(h.controller.state(a.key)!.causes.directory).toBeDefined()
    expect(rotated.stub.callLog).toEqual([])
    expect(peer.callLog).toHaveLength(peerCalls)
    expect(peer.sockets.some(s => s.connected)).toBe(true)
    expect(h.controller.state(b.key)!.outcome).toBe('up')
    expect(ad.callCount()).toBe(0)
    h.controller.cancel(a.key)
    expect(h.conn.clock.pendingCount()).toBe(0)
    assertNoLeak(h.captured())
  })

  test('a restored directory retry retains its caller lifetime and cannot connect or launch after it ends', async () => {
    let current = true
    const h = makeHarness({ appliedPersonas: () => cfg.personas })
    rmSync(a.working_directory, { recursive: true, force: true })
    await h.controller.bringUp(a, cfg.personas, { returnFromRefusal: true, current: () => current })
    expect(h.controller.state(a.key)!.outcome).toBe('retrying')
    expect(h.conn.clock.pending().map(t => t.delayMs)).toEqual([PERSONA_RETRY_BASE_S * 1000])
    mkdirSync(a.working_directory, { recursive: true })
    current = false
    const before = h.order.slice()
    await h.conn.clock.runNext()
    expect(h.order).toEqual(before)
    expect(h.conn.slack.persona(a.key).callLog).toEqual([])
    expect(h.retryLaunches).toEqual([])
    expect(ad.callCount()).toBe(0)
    expect(h.conn.clock.pendingCount()).toBe(0)
    assertNoLeak(h.captured())
  })
})
