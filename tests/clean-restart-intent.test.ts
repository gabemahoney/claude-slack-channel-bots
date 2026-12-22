import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import ts from 'typescript'
import {
  handleNamedRestart, dialNamedRestart, NAMED_RESTART_ROUTE, NAMED_RESTART_WAIT_MS,
  namedRestartAcknowledged, namedRestartIntentFailedLine, namedRestartNotAcknowledgedLine, parseHandoffAnswer,
  HANDOFF_RESTART_INVALID_SOURCE_REASON, HANDOFF_RESTART_VERSION_REASON,
  HANDOFF_RESTART_RESUME_DISABLED_REASON, HANDOFF_RESTART_RETIRED_KEY_REASON,
  HANDOFF_RESTART_UNREPORTED_REASON, HANDOFF_RESTART_WRITE_FAILED_REASON, type NamedRestartDeps,
} from '../src/clean-restart-intent.ts'
import type { ClearLatchDialAnswer } from '../src/clear-latch.ts'
import { getClient, resetClientForTests, setClientForTests } from '../src/agent-director-client.ts'
import { durableWriteFileSync, DurableWriteUnsyncedError } from '../src/atomic-write.ts'
import { cleanRestartRelaunchWaitMs, teardownBoundMs } from '../src/cli-teardown.ts'
import type { PersonaConfig } from '../src/config.ts'
import { createConflictLatch, LATCH_CASE_RESUME_OUTCOME_UNOBSERVED, latchRowStateRead, REFUSED_OPERATION_NONE } from '../src/conflict-latch.ts'
import { RESUME_FROM_MIN_VERSION } from '../src/covered-delivery.ts'
import { isHandoffBindingInWindow, type HandoffBinding } from '../src/handoff-binding.ts'
import { createHandoffOutcomeSink, HANDOFF_OUTCOME_LOG_FILE_NAME, handoffNotAppliedLine } from '../src/handoff-outcome.ts'
import {
  handleNamedRelaunch,
  dialNamedRelaunch,
  NAMED_RELAUNCH_ROUTE,
  NAMED_RESTART_CODEX_FALLBACK_LINE,
  namedRelaunchNotAcknowledgedLine,
} from '../src/clean-restart-intent.ts'
import { CODEX_PROFILE } from '../src/agent-profiles.ts'
import { personaInstanceId } from '../src/persona-identity.ts'
import { INTERJECT_BODY_CAP_BYTES } from '../src/interject.ts'
import { appendLogLine } from '../src/logging.ts'
import { describeThrownValue, MAX_LOGGED_MESSAGE_LENGTH } from '../src/persona-connection-errors.ts'
import {
  loadRetiredKeyStore, retiredKeysCannotPutHandoffLine, retiredKeysPath, RETIRED_KEY_CAUSE_REMOVED, RETIRED_KEYS_WRITE_FAILED, RETIRED_KEYS_WRITTEN,
} from '../src/retired-keys.ts'
import { _resetInFlightLaunches, _resetRetiredKeyStore, markResumeIntentionallyStopped, retiredKeyReadingOf, setConflictLatch, setRetiredKeyStore, unreportedResumeFallbackFor } from '../src/session-manager.ts'
import { makeStubCallLog, makeStubClient } from './test-helpers/agent-director-stub.ts'
import { DEV_PLACEHOLDER_VERSION, DEV_UNPARSEABLE_VERSION, OLD_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, sentinelInMessage, writtenFile } from './test-helpers/credentials.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { makeMultiPersonaConfig } from './test-helpers/persona-config.ts'
import { handoffBindingFor, handoffLines, readHandoffBindings, SAMPLE_RETIRED_AT, writeRetiredKeysRecord, type RetiredKeySeed } from './test-helpers/retired-keys.ts'
import { stripComments, balancedAfter, mainBody, onlyCallArguments, splitTopLevel, objectProperties, importSource } from './test-helpers/source-audit.ts'

const persona = { name: 'Alpha', key: 'alpha-key' }
const peer = { name: 'Beta', key: 'beta-key' }
const ACK_MS = Date.parse(SAMPLE_RETIRED_AT)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const serverSource = stripComments(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'))
const main = serverSource.slice(...mainBody(serverSource))
const productionDeps = splitTopLevel(onlyCallArguments(main, 'handleNamedRestart'))[2]!
const rigs: Array<{ dir: string; serverLog: string; logs: string[]; captures: unknown[]; clock: ReturnType<typeof createFakeClock> }> = []

function request(body: unknown = { persona: persona.key }, method = 'POST', headers?: HeadersInit): Request {
  return new Request(`http://localhost${NAMED_RESTART_ROUTE}`, {
    method, headers, ...(['GET', 'HEAD'].includes(method) ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
}
const handoffRequest = (fromAgent = 'source-agent', key = persona.key) => request({ persona: key, from_agent: fromAgent })

function requestId(body: Record<string, unknown>): string {
  expect(body.request_id).toMatch(UUID)
  return body.request_id as string
}

/** Real route dependencies, store and two-log sink. Only the clock, writer faults
 * and silent-history fact are injected; no server main(), AD process or timers. */
function rig(options: { empty?: boolean; retired?: Record<string, RetiredKeySeed> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'named-restart-'))
  const clock = createFakeClock({ start: ACK_MS })
  const initial = new Map([[peer.key, handoffBindingFor('peer', ACK_MS)]])
  if (!options.empty && !options.retired?.[persona.key]) initial.set(persona.key, handoffBindingFor('old', ACK_MS))
  writeRetiredKeysRecord(dir, options.retired ?? {}, initial)
  const calls = makeStubCallLog()
  const clientOptions = { ...calls, binaryVersion: RESUME_FROM_MIN_VERSION }
  const client = makeStubClient(clientOptions)
  setClientForTests(client as unknown as Parameters<typeof setClientForTests>[0])
  const logs: string[] = [], outcomes: string[] = [], failureLines: string[] = [], facts: string[] = []
  const captures: unknown[] = [], events: string[] = []
  const marks: Array<{ key: string; memory: HandoffBinding | undefined; disk: HandoffBinding | undefined }> = []
  const writes: Uint8Array[] = []
  const puts: Array<[string, HandoffBinding]> = [], removes: Array<[string, string]> = []
  const knobs = {
    writeFault: 'none' as 'none' | 'before-rename' | 'restored' | 'double-fault',
    markThrows: false, logThrows: false, appendThrows: false, fallback: false,
    onWrite: undefined as (() => void) | undefined,
  }
  const failure = Object.assign(new Error(sentinelInMessage('handler-fault')), { code: 'EIO' })
  const serverLog = join(dir, 'server.log')
  const log = (line: string) => {
    logs.push(line)
    appendLogLine(serverLog, line, clock.now())
    if (knobs.logThrows) throw failure
  }
  const loaded = loadRetiredKeyStore(dir, { log, now: clock.now, write: (path, bytes) => {
    writes.push(bytes.slice())
    events.push('write')
    if (knobs.writeFault === 'before-rename' || (knobs.writeFault === 'double-fault' && writes.length > 1)) throw failure
    durableWriteFileSync(path, bytes)
    knobs.onWrite?.()
    if (writes.length === 1 && (knobs.writeFault === 'restored' || knobs.writeFault === 'double-fault')) {
      throw new DurableWriteUnsyncedError(path, failure)
    }
  } })
  if (loaded.kind !== 'loaded') throw new Error('fixture store did not load')
  const store = loaded.store
  setRetiredKeyStore(store)
  const handoffStore: NamedRestartDeps['handoffStore'] = {
    handoffBinding: key => store.handoffBinding(key),
    putHandoffBinding: (key, binding) => {
      puts.push([key, binding])
      const result = store.putHandoffBinding(key, binding)
      events.push(`put:${key}:${binding.requestId}`)
      if (result.outcome === 'failed') failureLines.push(result.failureLine)
      return result
    },
    removeHandoffBinding: (key, id) => {
      removes.push([key, id])
      const result = store.removeHandoffBinding(key, id)
      if (result.outcome === 'failed') failureLines.push(result.failureLine)
      return result
    },
  }
  const sink = createHandoffOutcomeSink({ stateDir: dir, now: clock.now,
    append: (...args) => { if (knobs.appendThrows) throw failure; return appendLogLine(...args) },
    log: line => { outcomes.push(line); log(line) },
  })
  const bindings = {
    initial: makeMultiPersonaConfig([persona, peer], dir), getClient, retiredKeyReadingOf,
    markResumeIntentionallyStopped: (key: string) => {
      const memory = store.handoffBinding(key), disk = readHandoffBindings(dir)?.get(key)
      marks.push({ key, memory, disk })
      events.push(`mark:${key}:${memory?.requestId}`)
      if (knobs.markThrows) throw failure
      markResumeIntentionallyStopped(key)
    },
    unreportedResumeFallbackFor: (key: string) => knobs.fallback || unreportedResumeFallbackFor(key),
    retiredKeys: handoffStore, handoffOutcomeSink: sink, Date: { now: clock.now }, console: { error: log },
  }
  // Evaluate the real dependency expression; the source audit below pins every binding.
  const js = ts.transpile(`let personaConfig = initial; let shuttingDown = false;
    return { deps: ${productionDeps}, apply: next => { personaConfig = next }, shutdown: () => { shuttingDown = true } };`,
  { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.None })
  const wired = new Function(...Object.keys(bindings), js)(...Object.values(bindings)) as {
    deps: NamedRestartDeps; apply(next: PersonaConfig | null): void; shutdown(): void;
  }
  for (const name of ['getPersonaConfig', 'isShuttingDown', 'getBinaryVersion', 'getHandoffSettings', 'isRetiredKey', 'unreportedResumeFallbackFor'] as const) {
    const original = wired.deps[name] as (...args: unknown[]) => unknown
    Object.assign(wired.deps, { [name]: (...args: unknown[]) => { facts.push(name); return original(...args) } })
  }
  const run = {
    dir, clock, initial, calls, clientOptions, logs, outcomes, failureLines, facts, captures,
    marks, writes, puts, removes, events, knobs, failure, store, serverLog, ...wired,
    async answer(req: Request = request(), address: string | null | undefined = '127.0.0.1', overrides: Partial<NamedRestartDeps> = {}) {
      const before = structuredClone(calls)
      const response = await handleNamedRestart(req, address, { ...wired.deps, ...overrides })
      expect(calls).toEqual(before)
      const body = await response.clone().json() as Record<string, unknown>
      // Only a successful source echo is allowed to contain raw operator input.
      if (response.status === 200 && Object.hasOwn(body, 'from_agent')) {
        const { from_agent: permittedEcho, ...publicFields } = body
        captures.push(publicFields)
      } else captures.push(body)
      assertNoLeak({ captures, logs })
      return { response, body }
    },
  }
  rigs.push(run)
  return run
}

afterEach(() => {
  try {
    for (const h of rigs) {
      const files = [h.serverLog, join(h.dir, HANDOFF_OUTCOME_LOG_FILE_NAME)].filter(existsSync).map(writtenFile)
      assertNoLeak({ logs: h.logs, captures: h.captures, files })
      expect(h.clock.pendingCount()).toBe(0)
    }
  } finally {
    setConflictLatch(undefined)
    _resetInFlightLaunches()
    _resetRetiredKeyStore()
    resetClientForTests()
    for (const h of rigs.splice(0)) rmSync(h.dir, { recursive: true, force: true })
  }
})

function expectUntouched(h: ReturnType<typeof rig>, before: Uint8Array): void {
  expect(h.marks).toEqual([])
  expect(h.writes).toEqual([])
  expect(h.puts).toEqual([])
  expect(h.removes).toEqual([])
  expect(h.logs).toEqual([])
  expect(readFileSync(retiredKeysPath(h.dir))).toEqual(Buffer.from(before))
  for (const [key, binding] of h.initial) expect(h.store.handoffBinding(key)).toEqual(binding)
}

describe('named restart admission', () => {
  test.each([
    ['method before peer/body', 'GET', '203.0.113.1', '', 405, 'Method Not Allowed', []],
    ['actual peer before body', 'POST', '203.0.113.1', '{', 403, 'Forbidden', []],
    ['read before size/JSON', 'POST', '::1', 'reject', 400, 'Unreadable request body', []],
    ['size before JSON', 'POST', '127.0.0.1', '{'.repeat(INTERJECT_BODY_CAP_BYTES + 1), 400, 'Request body too large', []],
    ['JSON before key', 'POST', '127.0.0.1', '{', 400, 'Invalid JSON', []],
    ['key before membership/shutdown', 'POST', '127.0.0.1', { persona: '', from_agent: null }, 400, 'Missing or invalid persona key', []],
    ['membership before shutdown/source', 'POST', '127.0.0.1', { persona: persona.name, from_agent: null }, 404, 'Persona not found in the applied config', ['getPersonaConfig']],
    ['shutdown before source/version', 'POST', '127.0.0.1', { persona: persona.key, from_agent: null }, 503, 'Server is shutting down', ['getPersonaConfig', 'isShuttingDown']],
  ] as const)('%s wins overlapping failures and preserves all slots', async (_label, method, address, input, status, reason, facts) => {
    const h = rig()
    h.clientOptions.binaryVersion = OLD_AD_VERSION
    h.shutdown()
    const before = readFileSync(retiredKeysPath(h.dir))
    const req = request(input, method, { forwarded: 'for="[::1]"', 'x-forwarded-for': '127.0.0.1', 'x-real-ip': '127.0.0.1' })
    let reads = 0
    const realText = req.text.bind(req)
    req.text = async () => { reads++; if (input === 'reject') throw h.failure; return realText() }
    const { response, body } = await h.answer(req, address)
    expect(response.status).toBe(status)
    expect(body).toEqual({ error: reason })
    expect(reads).toBe(status === 405 || status === 403 ? 0 : 1)
    expect(h.facts).toEqual([...facts])
    expectUntouched(h, before)
  })

  test.each([null, false, 0, [], {}, '', ' ', 'ALPHA-KEY', ' alpha-key ', fakeToken(BOT_TOKEN_PREFIX, 'unknown')].map(value => [value] as const))(
    'only a nonempty exact applied key is admitted: %p', async key => {
      const h = rig()
      const before = readFileSync(retiredKeysPath(h.dir))
      const { response, body } = await h.answer(request({ persona: key, from_agent: 'source' }))
      const invalid = typeof key !== 'string' || key === ''
      expect(response.status).toBe(invalid ? 400 : 404)
      expect(body).toEqual({ error: invalid ? 'Missing or invalid persona key' : 'Persona not found in the applied config' })
      expectUntouched(h, before)
    },
  )

  test('no applied config refuses, even when the key was configured earlier', async () => {
    const h = rig()
    const before = readFileSync(retiredKeysPath(h.dir))
    h.apply(null)
    const { response, body } = await h.answer(handoffRequest())
    expect(response.status).toBe(404)
    expect(body).toEqual({ error: 'Persona not found in the applied config' })
    expectUntouched(h, before)
  })

  test('UTF-8 cap accepts exactly the cap and rejects one byte more before JSON', async () => {
    const h = rig()
    const prefix = JSON.stringify({ persona: persona.key, from_agent: 'source', padding: 'é' })
    const exact = prefix + ' '.repeat(INTERJECT_BODY_CAP_BYTES - Buffer.byteLength(prefix))
    expect(Buffer.byteLength(exact)).toBe(INTERJECT_BODY_CAP_BYTES)
    const before = readFileSync(retiredKeysPath(h.dir))
    const refused = await h.answer(request(exact + ' '))
    expect(refused.response.status).toBe(400)
    expect(refused.body).toEqual({ error: 'Request body too large' })
    expectUntouched(h, before)
    const accepted = await h.answer(request(exact), '::ffff:127.0.0.1')
    expect(accepted.response.status).toBe(200)
    expect(h.marks.map(mark => mark.key)).toEqual([persona.key])
  })

  test.each([null, false, 42, {}, [], ''].map(value => [value] as const))('present invalid source %p refuses before handoff facts', async source => {
    const h = rig()
    h.clientOptions.binaryVersion = OLD_AD_VERSION
    const before = readFileSync(retiredKeysPath(h.dir))
    const { response, body } = await h.answer(request({ persona: persona.key, from_agent: source }))
    expect(response.status).toBe(400)
    expect(body).toEqual({ error: HANDOFF_RESTART_INVALID_SOURCE_REASON })
    expect(h.facts).toEqual(['getPersonaConfig', 'isShuttingDown'])
    expectUntouched(h, before)
  })

  test.each([false, true])('a distinct Codex handoff refuses before saving or marking (empty slot=%s)', async empty => {
    const h = rig({ empty })
    h.apply(makeMultiPersonaConfig([{ ...persona, agent: CODEX_PROFILE.agent }, peer], h.dir))
    const before = readFileSync(retiredKeysPath(h.dir))
    const { response, body } = await h.answer(handoffRequest())
    expect(response.status).toBe(409)
    expect(body).toEqual({ error: 'Handoff Restart supports Claude Code personas only in this release' })
    expect(h.facts).toEqual(['getPersonaConfig', 'isShuttingDown'])
    expectUntouched(h, before)
    expect(h.store.handoffBinding(persona.key)).toEqual(h.initial.get(persona.key))
  })

  test('a Codex own-ID POST is ordinary and clears the old binding before marking the stop', async () => {
    const h = rig()
    h.apply(makeMultiPersonaConfig([{ ...persona, agent: CODEX_PROFILE.agent }, peer], h.dir))
    h.clientOptions.binaryVersion = OLD_AD_VERSION
    const { response, body } = await h.answer(handoffRequest(personaInstanceId(persona.key)))
    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, persona: persona.key })
    expect(h.facts).toEqual(['getPersonaConfig', 'isShuttingDown'])
    expect(h.puts).toEqual([])
    expect(h.removes).toEqual([[persona.key, h.initial.get(persona.key)!.requestId]])
    expect(h.marks).toEqual([{ key: persona.key, memory: undefined, disk: undefined }])
  })

  const [major, minor, patch] = RESUME_FROM_MIN_VERSION.split('.').map(Number) as [number, number, number]
  test.each([
    [RESUME_FROM_MIN_VERSION, true], [`${RESUME_FROM_MIN_VERSION}-rc.1`, true], [`${major}.${minor}.${patch + 1}`, true],
    [`${major}.${minor - 1}.999`, false], [DEV_PLACEHOLDER_VERSION, false], [DEV_UNPARSEABLE_VERSION, false],
  ] as const)('cached binary version %s: admitted=%s', async (version, admitted) => {
    const h = rig()
    h.clientOptions.binaryVersion = version
    const before = readFileSync(retiredKeysPath(h.dir))
    const { response, body } = await h.answer(handoffRequest())
    expect(response.status).toBe(admitted ? 200 : 409)
    if (!admitted) {
      expect(body).toEqual({ error: HANDOFF_RESTART_VERSION_REASON })
      expect(h.facts).toEqual(['getPersonaConfig', 'isShuttingDown', 'getBinaryVersion'])
      expectUntouched(h, before)
    } else expect(h.marks).toHaveLength(1)
  })

  test.each([
    ['version', false, false, true, true, HANDOFF_RESTART_VERSION_REASON, 1],
    ['disabled resume', true, false, true, true, HANDOFF_RESTART_RESUME_DISABLED_REASON, 2],
    ['unmarked retirement', true, true, false, true, HANDOFF_RESTART_RETIRED_KEY_REASON, 3],
    ['marked retirement', true, true, true, true, HANDOFF_RESTART_RETIRED_KEY_REASON, 3],
    ['silent fallback', true, true, null, true, HANDOFF_RESTART_UNREPORTED_REASON, 4],
  ] as const)('first memory cause is %s', async (_name, supported, resume, retiredMark, fallback, reason, checked) => {
    const h = rig({ retired: retiredMark === null ? {} : { [persona.key]: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: retiredMark } } })
    h.clientOptions.binaryVersion = supported ? RESUME_FROM_MIN_VERSION : OLD_AD_VERSION
    h.apply({ ...h.deps.getPersonaConfig() as PersonaConfig, resume_enabled: resume })
    h.facts.length = 0
    h.knobs.fallback = fallback
    const before = readFileSync(retiredKeysPath(h.dir))
    const { response, body } = await h.answer(handoffRequest(fakeToken(BOT_TOKEN_PREFIX, 'refused-source')))
    expect(response.status).toBe(409)
    expect(body).toEqual({ error: reason })
    expect(h.facts).toEqual(['getPersonaConfig', 'isShuttingDown', ...[
      'getBinaryVersion', 'getHandoffSettings', 'isRetiredKey', 'unreportedResumeFallbackFor',
    ].slice(0, checked)])
    expectUntouched(h, before)
  })

  test.each([false, true])('ordinary compatibility bypasses every handoff admission fact; mark throws=%s', async markThrows => {
    const h = rig()
    h.clientOptions.binaryVersion = OLD_AD_VERSION
    h.apply({ ...h.deps.getPersonaConfig() as PersonaConfig, resume_enabled: false })
    h.knobs.fallback = true
    h.knobs.markThrows = markThrows
    h.facts.length = 0
    const forbidden = () => { throw new Error('ordinary request queried a handoff admission fact') }
    const { response, body } = await h.answer(request(), '::1', {
      getBinaryVersion: forbidden, getHandoffSettings: forbidden, isRetiredKey: forbidden, unreportedResumeFallbackFor: forbidden,
    })
    expect(response.status).toBe(markThrows ? 500 : 200)
    expect(body).toEqual(markThrows ? { error: 'Internal Server Error' } : { ok: true, persona: persona.key })
    expect(h.facts).toEqual(['getPersonaConfig', 'isShuttingDown'])
    expect(h.marks).toEqual([{ key: persona.key, memory: undefined, disk: undefined }])
    expect(h.puts).toEqual([])
    expect(h.store.handoffBinding(peer.key)).toEqual(h.initial.get(peer.key))
    expect(h.logs).toHaveLength(markThrows ? 2 : 1)
  })

  test('a configured but disconnected persona with an ambiguity latch can be acknowledged without resetting the latch', async () => {
    const h = rig()
    const latch = createConflictLatch({ log: () => {} })
    latch.set(persona.key, { latchCase: LATCH_CASE_RESUME_OUTCOME_UNOBSERVED, refusedOperation: REFUSED_OPERATION_NONE, rowState: latchRowStateRead('ended') })
    setConflictLatch(latch)
    const before = latch.record(persona.key)
    const { response } = await h.answer(handoffRequest())
    expect(response.status).toBe(200)
    expect(latch.record(persona.key)).toEqual(before)
    expect(latch.isLatched(persona.key)).toBe(true)
    expect(h.marks.map(mark => mark.key)).toEqual([persona.key])
  })

  test('a recorded retirement, disabled resume and silent fallback do not refuse an ordinary ACK', async () => {
    const h = rig({ retired: { [persona.key]: { cause: RETIRED_KEY_CAUSE_REMOVED, mark: true } } })
    h.apply({ ...h.deps.getPersonaConfig() as PersonaConfig, resume_enabled: false })
    h.clientOptions.binaryVersion = OLD_AD_VERSION
    h.knobs.fallback = true
    h.facts.length = 0
    const { response, body } = await h.answer()
    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, persona: persona.key })
    expect(h.facts).toEqual(['getPersonaConfig', 'isShuttingDown'])
    expect(h.marks.map(mark => mark.key)).toEqual([persona.key])
    expect(retiredKeyReadingOf(persona.key).recorded).toBe(true)
    expect(h.writes).toEqual([])
    expect(h.logs).toEqual([])
  })
})

describe('named restart durable acknowledgement and discard composition', () => {
  // The CLI passes an ID that starts with '-' or equals a clean_restart flag as written.
  test.each([' source with spaces ', ' ', 'unknown-ad-row', 'row\nwith\rcontrols', fakeToken(BOT_TOKEN_PREFIX, 'source'),
    '-abc', '--server', '--from-agent', '--from-agent=x', '-a=b'])(
    'an arbitrary nonempty source is echoed and stored exactly without AD validation', async source => {
      const h = rig({ empty: true })
      const { response, body } = await h.answer(handoffRequest(source))
      expect(response.status).toBe(200)
      expect(body).toEqual({ ok: true, persona: persona.key, from_agent: source, request_id: expect.stringMatching(UUID) })
      const expected = { fromAgent: source, requestId: requestId(body), acknowledgedAt: new Date(h.clock.now()).toISOString(),
        windowMs: teardownBoundMs(h.deps.getHandoffSettings().exit_timeout, h.deps.getHandoffSettings().agent_director_call_timeout_ms)
          + cleanRestartRelaunchWaitMs(h.deps.getHandoffSettings().session_restart_delay) }
      expect(h.marks).toEqual([{ key: persona.key, memory: expected, disk: expected }])
      expect(readHandoffBindings(h.dir)?.get(persona.key)).toEqual(expected)
      expect(h.writes).toHaveLength(1)
      expect(h.logs).toEqual([])
      expect(h.removes).toEqual([])
      expect(h.store.handoffBinding(peer.key)).toEqual(h.initial.get(peer.key))
    },
  )

  test('each repeated request gets a fresh UUID and captures only its own effective bounds and wall time', async () => {
    const h = rig({ empty: true })
    const config = h.deps.getPersonaConfig() as PersonaConfig
    const firstSettings = { ...config, exit_timeout: 2, agent_director_call_timeout_ms: 1234, session_restart_delay: 3 }
    h.apply(firstSettings)
    const first = await h.answer(handoffRequest())
    const firstBinding = h.store.handoffBinding(persona.key)!
    await h.clock.advance(789)
    const nextSettings = { ...firstSettings, exit_timeout: 7, agent_director_call_timeout_ms: 4321, session_restart_delay: 11 }
    h.apply(nextSettings)
    expect(h.store.handoffBinding(persona.key)).toEqual(firstBinding)
    const second = await h.answer(handoffRequest())
    expect([first.response.status, second.response.status]).toEqual([200, 200])
    expect(first.body.request_id).toMatch(UUID)
    expect(second.body.request_id).toMatch(UUID)
    expect(second.body.request_id).not.toBe(first.body.request_id)
    for (const [index, settings, at] of [[0, firstSettings, ACK_MS], [1, nextSettings, ACK_MS + 789]] as const) {
      const expected = { fromAgent: 'source-agent', requestId: requestId(index === 0 ? first.body : second.body),
        acknowledgedAt: new Date(at).toISOString(), windowMs: teardownBoundMs(settings.exit_timeout, settings.agent_director_call_timeout_ms) + cleanRestartRelaunchWaitMs(settings.session_restart_delay) }
      expect(h.marks[index]).toEqual({ key: persona.key, memory: expected, disk: expected })
    }
    expect(h.writes).toHaveLength(2)
    expect(h.removes).toEqual([])
    expect(h.outcomes).toEqual([handoffNotAppliedLine(persona.key, firstBinding, 'replaced', h.clock.now())])
    expect(handoffLines(h.dir)).toEqual(h.outcomes)
  })

  // Each setting adds half a millisecond to a whole-ms window, so its saved
  // window is one millisecond more than the same window with whole settings.
  test.each([
    ['exit_timeout', { exit_timeout: 120.0005 }, (call: number, delay: number, _exit: number) =>
      teardownBoundMs(120, call) + cleanRestartRelaunchWaitMs(delay) + 1],
    ['session_restart_delay', { session_restart_delay: 61.0005 }, (call: number, _delay: number, exit: number) =>
      teardownBoundMs(exit, call) + cleanRestartRelaunchWaitMs(61) + 1],
  ] as const)('a fractional %s is acknowledged with a window rounded up once to a whole millisecond that reloads and expires there', async (_name, fraction, oracle) => {
    const h = rig({ empty: true })
    const config = h.deps.getPersonaConfig() as PersonaConfig
    const settings = { ...config, exit_timeout: 7, agent_director_call_timeout_ms: 1234, session_restart_delay: 11, ...fraction }
    h.apply(settings)
    const unrounded = teardownBoundMs(settings.exit_timeout, settings.agent_director_call_timeout_ms) + cleanRestartRelaunchWaitMs(settings.session_restart_delay)
    expect(Number.isInteger(unrounded)).toBe(false)
    const windowMs = oracle(settings.agent_director_call_timeout_ms, settings.session_restart_delay, settings.exit_timeout)
    expect(windowMs - unrounded).toBeGreaterThan(0)
    expect(windowMs - unrounded).toBeLessThan(1)

    const { response, body } = await h.answer(handoffRequest())
    expect(response.status).toBe(200)
    const expected = { fromAgent: 'source-agent', requestId: requestId(body), acknowledgedAt: new Date(ACK_MS).toISOString(), windowMs }
    expect(h.marks).toEqual([{ key: persona.key, memory: expected, disk: expected }])
    expect(h.failureLines).toEqual([])
    expect(h.logs).toEqual([])
    expect(readFileSync(retiredKeysPath(h.dir), 'utf8')).toContain(`"window_ms": ${windowMs}`)

    // The record's validator still refuses the unrounded window.
    expect(h.store.putHandoffBinding(peer.key, { ...expected, windowMs: unrounded })).toEqual({
      outcome: RETIRED_KEYS_WRITE_FAILED, failureLine: retiredKeysCannotPutHandoffLine(peer.key, JSON.stringify(retiredKeysPath(h.dir)), ': invalid binding'),
    })
    expect(readHandoffBindings(h.dir)?.get(persona.key)).toEqual(expected)

    // A restart reads the saved window back and judges it at whole milliseconds.
    // The peer's one-minute fixture binding is past its window at both ticks.
    const lastInWindow = ACK_MS + windowMs - 1
    expect([isHandoffBindingInWindow(expected, lastInWindow), isHandoffBindingInWindow(expected, lastInWindow + 1)]).toEqual([true, false])
    for (const [at, kept] of [[lastInWindow, true], [lastInWindow + 1, false]] as const) {
      const reloadLogs: string[] = []
      const reloaded = loadRetiredKeyStore(h.dir, { log: line => reloadLogs.push(line), now: () => at })
      if (reloaded.kind !== 'loaded') throw new Error('the saved record did not reload')
      expect(reloaded.store.handoffBinding(persona.key)).toEqual(expected)
      const startup = reloaded.store.discardHandoffBindingsAtStart(new Set([persona.key, peer.key]), at)
      expect(startup.outcome).toBe(RETIRED_KEYS_WRITTEN)
      expect(startup.discarded.filter(discard => discard.key === persona.key))
        .toEqual(kept ? [] : [{ key: persona.key, binding: expected, at, reason: 'past-window' }])
      expect(reloaded.store.handoffBinding(persona.key)).toEqual(kept ? expected : undefined)
      expect(readHandoffBindings(h.dir)?.get(persona.key)).toEqual(kept ? expected : undefined)
      expect(reloadLogs).toEqual([])
    }
  })

  test.each(['before-rename', 'restored', 'double-fault'] as const)('failed put (%s) refuses without marking or discarding the old binding', async fault => {
    const h = rig()
    const before = readFileSync(retiredKeysPath(h.dir))
    h.knobs.writeFault = fault
    h.knobs.logThrows = true
    const { response, body } = await h.answer(handoffRequest(sentinelInMessage('failed-put-source')))
    expect(response.status).toBe(500)
    expect(body).toEqual({ error: HANDOFF_RESTART_WRITE_FAILED_REASON })
    expect(parseHandoffAnswer({ status: response.status, body: JSON.stringify(body) }, persona.key, sentinelInMessage('failed-put-source')))
      .toEqual({ kind: 'refused', reason: HANDOFF_RESTART_WRITE_FAILED_REASON })
    expect(h.marks).toEqual([])
    expect(h.removes).toEqual([])
    expect(h.outcomes).toEqual([])
    expect(handoffLines(h.dir)).toEqual([])
    expect(h.failureLines).toHaveLength(1)
    expect(h.logs).toEqual(h.failureLines)
    expect(h.writes).toHaveLength(fault === 'before-rename' ? 1 : 2)
    for (const [key, old] of h.initial) expect(h.store.handoffBinding(key)).toEqual(old)
    if (fault === 'double-fault') {
      // The unsynced rename landed and restoring old bytes failed: disk B is
      // allowed while live memory still holds A (Epic's PM-4Y-2 decision).
      expect(readHandoffBindings(h.dir)?.get(persona.key)).toEqual(h.puts[0]![1])
      expect(h.failureLines[0]).toContain('putting the previous state back failed too')
    } else expect(readFileSync(retiredKeysPath(h.dir))).toEqual(before)
  })

  test.each([true, false])('mark failure after committed put preserves the new binding; previously empty=%s', async empty => {
    const h = rig({ empty })
    h.knobs.markThrows = true
    h.knobs.logThrows = true
    const { response, body } = await h.answer(handoffRequest())
    expect(response.status).toBe(500)
    expect(body).toEqual({ error: 'Internal Server Error' })
    expect(h.writes).toHaveLength(1)
    expect(h.puts).toHaveLength(1)
    expect(h.removes).toEqual([])
    const committed = h.puts[0]![1]
    expect(h.marks).toEqual([{ key: persona.key, memory: committed, disk: committed }])
    expect(h.store.handoffBinding(persona.key)).toEqual(committed)
    expect(readHandoffBindings(h.dir)?.get(persona.key)).toEqual(committed)
    const replacement = empty ? [] : [handoffNotAppliedLine(persona.key, h.initial.get(persona.key)!, 'replaced', h.clock.now())]
    expect(h.outcomes).toEqual(replacement)
    expect(handoffLines(h.dir)).toEqual(replacement)
    expect(h.logs).toEqual([...replacement, namedRestartIntentFailedLine(persona, describeThrownValue(h.failure))])
    // The request was saved, so the CLI reads this answer as uncertain, not as a refusal.
    expect(parseHandoffAnswer({ status: response.status, body: JSON.stringify(body) }, persona.key, 'source-agent')).toEqual({ kind: 'uncertain' })
  })

  test.each([
    ['replaced', 'fresh'], ['replaced', 'expired'], ['cleared', 'fresh'], ['cleared', 'future'],
  ] as const)('%s emits one OLD tuple to each sink (%s)', async (reason, age) => {
    const h = rig()
    const old = h.initial.get(persona.key)!
    if (age === 'expired') await h.clock.advance(old.windowMs + 123)
    if (age === 'future') h.deps.now = () => ACK_MS - 123
    const { response } = await h.answer(reason === 'replaced' ? handoffRequest() : request())
    expect(response.status).toBe(200)
    // The expected cause is selected independently, with a known in-window
    // timestamp so the builder cannot silently override a mistaken reason.
    const expected = handoffNotAppliedLine(persona.key, old, age === 'fresh' ? reason : 'past-window', ACK_MS)
    expect(h.outcomes).toEqual([expected])
    expect(h.logs).toEqual([expected])
    expect(handoffLines(h.dir)).toEqual([expected])
    expect(h.writes).toHaveLength(1)
    expect(h.removes).toEqual(reason === 'cleared' ? [[persona.key, old.requestId]] : [])
    expect(h.puts).toHaveLength(reason === 'replaced' ? 1 : 0)
    expect(h.store.handoffBinding(peer.key)).toEqual(h.initial.get(peer.key))
    expect(readHandoffBindings(h.dir)?.get(peer.key)).toEqual(h.initial.get(peer.key))
    expect(h.marks.map(mark => mark.key)).toEqual([persona.key])
    expect(readdirSync(h.dir).sort()).toEqual([basename(retiredKeysPath(h.dir)), HANDOFF_OUTCOME_LOG_FILE_NAME, 'server.log'].sort())
  })

  test('failed clear is held absent in this life, logs its failure once and still marks and answers normally', async () => {
    const h = rig()
    const before = readFileSync(retiredKeysPath(h.dir))
    h.knobs.writeFault = 'before-rename'
    const { response, body } = await h.answer()
    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, persona: persona.key })
    const old = h.initial.get(persona.key)!
    expect(h.removes).toEqual([[persona.key, old.requestId]])
    expect(h.store.handoffBinding(persona.key)).toBeUndefined()
    expect(readFileSync(retiredKeysPath(h.dir))).toEqual(before)
    expect(h.marks).toEqual([{ key: persona.key, memory: undefined, disk: old }])
    expect(h.failureLines).toHaveLength(1)
    const line = handoffNotAppliedLine(persona.key, old, 'cleared', h.clock.now())
    expect(h.logs).toEqual([...h.failureLines, line])
    expect(handoffLines(h.dir)).toEqual([line])
    // A second ordinary ACK sees the held absence, without another removal/outcome.
    expect((await h.answer()).response.status).toBe(200)
    expect(h.removes).toHaveLength(1)
    expect(h.logs).toEqual([...h.failureLines, line])
  })

  test.each(['absent', 'unchanged'] as const)('ordinary clear emits nothing for %s binding', async state => {
    const h = rig({ empty: state === 'absent' })
    if (state === 'unchanged') h.deps.handoffStore.removeHandoffBinding = (key, id) => {
      expect([key, id]).toEqual([persona.key, h.initial.get(persona.key)!.requestId])
      return { outcome: 'unchanged' }
    }
    const { response, body } = await h.answer()
    expect(response.status).toBe(200)
    expect(body).toEqual({ ok: true, persona: persona.key })
    expect(h.marks).toHaveLength(1)
    expect(h.writes).toEqual([])
    expect(h.logs).toEqual([])
    expect(handoffLines(h.dir)).toEqual([])
  })

  test('clear correlates the observed request but reports the tuple returned by removal', async () => {
    const h = rig()
    const old = h.initial.get(persona.key)!
    // An alternate returned value exposes accidentally logging the pre-read
    // or re-reading the slot after removal. Store correctness has its own suite.
    const returned = handoffBindingFor('removed-result', ACK_MS)
    const remove = h.deps.handoffStore.removeHandoffBinding
    h.deps.handoffStore.removeHandoffBinding = (key, id) => {
      const result = remove(key, id)
      expect(result.outcome).toBe('written')
      return { outcome: 'written', removed: returned }
    }
    expect((await h.answer()).response.status).toBe(200)
    expect(h.removes).toEqual([[persona.key, old.requestId]])
    const expected = handoffNotAppliedLine(persona.key, returned, 'cleared', h.clock.now())
    expect(h.outcomes).toEqual([expected])
    expect(handoffLines(h.dir)).toEqual([expected])
  })

  test('sink append failure cannot prevent mark or ACK; hostile sources remain safe in diagnostics', async () => {
    const h = rig({ empty: true })
    const hostile = `${sentinelInMessage('old-source')}\r\n${'界'.repeat(MAX_LOGGED_MESSAGE_LENGTH)}`
    expect((await h.answer(handoffRequest(hostile))).response.status).toBe(200)
    h.knobs.appendThrows = true
    h.knobs.logThrows = true
    const { response, body } = await h.answer(handoffRequest())
    expect(response.status).toBe(200)
    expect(body.from_agent).toBe('source-agent')
    expect(h.marks).toHaveLength(2)
    expect(h.outcomes).toHaveLength(1)
    expect(h.outcomes[0]).not.toMatch(/[\r\n]/)
    expect(h.outcomes[0]!.length).toBeLessThan(MAX_LOGGED_MESSAGE_LENGTH + 250)
    expect(handoffLines(h.dir)).toEqual([])
    expect(h.logs).toEqual(h.outcomes)
  })

  test.each([persona.key, peer.key])('completed bodies commit/mark synchronously and isolate slots (second key %s)', async secondKey => {
    const h = rig({ empty: true })
    const firstBody = Promise.withResolvers<string>(), secondBody = Promise.withResolvers<string>()
    const firstReq = handoffRequest(), secondReq = handoffRequest('source-agent', secondKey)
    firstReq.text = () => firstBody.promise
    secondReq.text = () => secondBody.promise
    const atWrite: Array<{ id: string; marked: string[] }> = []
    h.knobs.onWrite = () => {
      const id = h.puts.at(-1)![1].requestId
      queueMicrotask(() => atWrite.push({ id, marked: h.marks.map(mark => mark.memory!.requestId) }))
    }
    const first = h.answer(firstReq), second = h.answer(secondReq)
    expect(h.writes).toEqual([])
    firstBody.resolve(JSON.stringify({ persona: persona.key, from_agent: 'source-agent' }))
    secondBody.resolve(JSON.stringify({ persona: secondKey, from_agent: 'source-agent' }))
    const [a, b] = await Promise.all([first, second])
    expect([a.response.status, b.response.status]).toEqual([200, 200])
    expect(a.body.request_id).not.toBe(b.body.request_id)
    expect(h.events).toEqual([
      'write', `put:${persona.key}:${a.body.request_id}`, `mark:${persona.key}:${a.body.request_id}`,
      'write', `put:${secondKey}:${b.body.request_id}`, `mark:${secondKey}:${b.body.request_id}`,
    ])
    for (const observation of atWrite) expect(observation.marked).toContain(observation.id)
    expect(atWrite).toHaveLength(2)
    for (const mark of h.marks) expect(mark.disk).toEqual(mark.memory)
    expect(h.marks.map(mark => mark.key)).toEqual([persona.key, secondKey])
    expect(h.store.handoffBinding(secondKey)?.requestId).toBe(requestId(b.body))
    if (secondKey === persona.key) expect(h.store.handoffBinding(peer.key)).toEqual(h.initial.get(peer.key))
    else expect(h.store.handoffBinding(persona.key)?.requestId).toBe(requestId(a.body))
  })
})

describe('named restart operator notification', () => {
  test('the request deadline and texts are pinned', () => {
    expect(NAMED_RESTART_WAIT_MS).toBe(30_000)
    expect(NAMED_RESTART_ROUTE).toBe('/named-restart')
    expect(NAMED_RELAUNCH_ROUTE).toBe('/named-restart/relaunch')
    expect(NAMED_RESTART_CODEX_FALLBACK_LINE).toBe("[slack] clean_restart: if this CLI exits during its own Codex bot's pause, recovery relies on the next health check (every 120 s by default), then the restart delay; disabled health checks provide no fallback")
    expect(namedRelaunchNotAcknowledgedLine(persona)).toBe('[slack] clean_restart: the running server did not acknowledge the relaunch request for persona "Alpha" (key=alpha-key); without a relaunch request, a Codex bot relies on health checks and the restart delay')
    expect(namedRestartNotAcknowledgedLine()).toBe('[slack] clean_restart: the running server did not acknowledge the named restart; no bots were stopped')
  })
})

describe.each([
  [NAMED_RESTART_ROUTE, dialNamedRestart, handleNamedRestart],
  [NAMED_RELAUNCH_ROUTE, dialNamedRelaunch, handleNamedRelaunch],
] as const)('%s operator boundary', (route, dial, handle) => {
  const wrongPhase = () => { throw new Error('unexpected notification') }
  const actions = (notify: (key: string) => void) => ({
    ...rig({ empty: true }).deps,
    markIntentionallyStopped: route === NAMED_RESTART_ROUTE ? notify : wrongPhase,
    scheduleRestart: route === NAMED_RELAUNCH_ROUTE ? notify : wrongPhase,
  })

  test.each([
    ['GET', '127.0.0.1', '', 405],
    ['POST', '192.0.2.1', JSON.stringify({ persona: persona.key }), 403],
    ['POST', undefined, '{}', 403],
    ['POST', '127.0.0.1', 'x'.repeat(INTERJECT_BODY_CAP_BYTES + 1), 400],
    ['POST', '127.0.0.1', '{', 400],
    ['POST', '127.0.0.1', 'null', 400],
    ['POST', '127.0.0.1', '{"persona":""}', 400],
    ['POST', '127.0.0.1', '{"persona":123}', 400],
    ['POST', '127.0.0.1', JSON.stringify({ persona: persona.name }), 404],
    ['POST', '127.0.0.1', JSON.stringify({ persona: sentinelInMessage('unknown') }), 404],
  ] as const)('%s from %s with invalid target/body refuses (%i)', async (method, address, body, status) => {
    const marks: string[] = []
    const answer = await handle(new Request(`http://localhost${route}`, { method, headers: { 'X-Forwarded-For': '127.0.0.1' }, ...(method === 'POST' ? { body } : {}) }), address, {
      ...actions(key => { marks.push(key) }),
      getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false,

    })
    expect(answer.status).toBe(status)
    expect(marks).toEqual([])
    assertNoLeak(await answer.text())
  })

  test('an unreadable body cannot notify the server', async () => {
    const req = new Request('http://localhost', { method: 'POST', body: JSON.stringify({ persona: persona.key }) })
    await req.text()
    const result = await handle(req, '127.0.0.1', {
      ...actions(wrongPhase), getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false,
    })
    expect(result.status).toBe(400)
  })

  test.each([false, true])('shutdown=%s: acknowledgment follows notification and failures are redacted', async shuttingDown => {
    const failure = new Error(sentinelInMessage('mark'))
    const logs: string[] = []
    const answer = await handle(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ persona: persona.key }) }), '::1', {
      ...actions(() => { throw failure }),
      getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => shuttingDown,
 log: line => logs.push(line),
    })
    expect(answer.status).toBe(shuttingDown ? 503 : 500)
    expect(logs).toEqual(shuttingDown ? [] : [namedRestartIntentFailedLine(persona, describeThrownValue(failure))])
    assertNoLeak([logs, await answer.text()])
  })

  test('the real dial sends the exact key over loopback to the real handler', async () => {
    const marks: string[] = []
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (req, server) => {
      expect(new URL(req.url).pathname).toBe(route)
      return handle(req, server.requestIP(req)?.address, {
        ...actions(key => { marks.push(key) }), getPersonaConfig: () => ({ personas: [persona] }), isShuttingDown: () => false,
      })
    } })
    try {
      const answer = await dial(server.port!, persona.key)
      expect(JSON.parse(answer.body)).toEqual({ ok: true, persona: persona.key })
      expect(namedRestartAcknowledged(answer, persona.key)).toBe(true)
      expect(namedRestartAcknowledged(answer, 'other-key')).toBe(false)
      expect(marks).toEqual([persona.key])
      assertNoLeak(answer)
    } finally { await server.stop(true) }
  })
})

describe('production named restart bindings', () => {
  test('production listener and CLI bind the dedicated route and dial', async () => {
    const server = stripComments(readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'))
    const cli = stripComments(readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8'))
    const main = server.slice(...mainBody(server))
    const routeAt = main.indexOf('if (url.pathname === NAMED_RESTART_ROUTE)')
    expect(routeAt).toBeGreaterThanOrEqual(0)
    const route = main.slice(...balancedAfter(main, routeAt, '{', '}'))
    const handler = onlyCallArguments(route, 'handleNamedRestart')
    expect(onlyCallArguments(main, 'handleNamedRestart')).toBe(handler)
    const args = splitTopLevel(handler)
    expect(args.slice(0, 2)).toEqual(['req', 'server.requestIP(req)?.address'])
    const deps = objectProperties(args[2]!)
    expect([...deps]).toEqual([
      ['getPersonaConfig', '() => personaConfig'],
      ['isShuttingDown', '() => shuttingDown'],
      ['markIntentionallyStopped', 'markResumeIntentionallyStopped'],
      ['getBinaryVersion', '() => getClient().binaryVersion'],
      ['getHandoffSettings', '() => personaConfig!'],
      ['isRetiredKey', 'key => retiredKeyReadingOf(key).recorded'],
      ['unreportedResumeFallbackFor', 'unreportedResumeFallbackFor'],
      ['handoffStore', 'retiredKeys'],
      ['handoffOutcomeSink', 'handoffOutcomeSink'],
      ['now', 'Date.now'],
      ['log', 'line => console.error(line)'],
    ])
    expect(main).toContain('personaConfig = configInEffect(appliedConfig, config)')
    expect(main).toContain('const retiredKeys: RetiredKeyStore = retiredKeysStart.store')
    expect(onlyCallArguments(main, 'setRetiredKeyStore')).toBe('retiredKeys')
    expect([...objectProperties(onlyCallArguments(main, 'createHandoffOutcomeSink'))]).toEqual([
      ['stateDir', 'STATE_DIR'], ['log', 'line => console.error(line)'],
    ])
    expect(importSource(server, 'getClient')).toBe('./agent-director-client.ts')
    for (const name of ['markResumeIntentionallyStopped', 'retiredKeyReadingOf', 'unreportedResumeFallbackFor']) {
      expect(importSource(server, name)).toBe('./session-manager.ts')
    }
    const bindings = objectProperties(cli.slice(cli.indexOf('const realDeps: CliDeps =')))
    const dial = bindings.get('dialNamedRestart')
    expect(dial).toBeDefined()
    const relaunchAt = main.indexOf('if (url.pathname === NAMED_RELAUNCH_ROUTE)')
    expect(relaunchAt).toBeGreaterThanOrEqual(0)
    const relaunch = main.slice(...balancedAfter(main, relaunchAt, '{', '}'))
    const params = splitTopLevel(onlyCallArguments(relaunch, 'handleNamedRelaunch'), true)
    expect(params.slice(0, 2)).toEqual(['req', 'server.requestIP(req)?.address'])
    const post = objectProperties(params[2]!)
    expect(post.get('getPersonaConfig')).toBe(deps.get('getPersonaConfig'))
    expect(post.get('isShuttingDown')).toBe(deps.get('isShuttingDown'))
    // The applied working directory must reach the existing scheduler, including
    // for profiles that handle ordinary MCP disconnects themselves.
    const applied = { ...persona, agent: CODEX_PROFILE.agent, working_directory: '/work/current' }
    const scheduled: unknown[][] = []
    const depsForRelaunch = new Function('personaConfig', 'shuttingDown', 'getAppliedPersona', 'scheduleRestart',
      'return (' + params[2] + ')')({ personas: [applied] }, false,
      (key: string) => key === applied.key ? applied : undefined, (...args: unknown[]) => scheduled.push(args))
    const response = await handleNamedRelaunch(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ persona: applied.key }),
    }), '127.0.0.1', depsForRelaunch)
    expect(response.status).toBe(200)
    expect(scheduled).toEqual([[applied.key, applied.working_directory]])
    expect(onlyCallArguments(bindings.get('dialNamedRelaunch')!, 'dialNamedRelaunch')).toBe('port, key')
    expect(splitTopLevel(dial!.slice(...balancedAfter(dial!, 0, '(', ')')))).toEqual(['port', 'key', 'fromAgent'])
    expect(splitTopLevel(onlyCallArguments(dial!, 'dialNamedRestart'))).toEqual(['port', 'key', 'undefined', 'fromAgent'])
  })
})

describe('handoff acknowledgement', () => {
  const source = 'Source-A'
  const requestId = '7d235651-c4ab-45de-8f07-f7a38feeea40'
  const echo = { ok: true, persona: persona.key, from_agent: source, request_id: requestId }

  // Include malformed transport envelopes at the same untrusted boundary as the raw JSON.
  function parse(answer: unknown) {
    const result = parseHandoffAnswer(answer as ClearLatchDialAnswer, persona.key, source)
    assertNoLeak(result)
    return result
  }

  test.each(['8', '9', 'a', 'b'])('exact echo retains the UUIDv4 with variant digit %s', digit => {
    const id = `798a1768-4b24-4c05-${digit}f07-33e247d13049`
    const body = JSON.stringify({ ...echo, request_id: id, ignored: sentinelInMessage('extra') })
    expect(parse({ status: 200, body })).toEqual({ kind: 'accepted', requestId: id })
  })

  test.each([
    ['key-only', { ok: true, persona: persona.key }],
    ['key-only with an unknown field', { ok: true, persona: persona.key, ignored: sentinelInMessage('extra') }],
  ])('an older server’s %s acknowledgement authorizes only an ordinary restart and reads as legacy', (_label, fields) => {
    const answer = { status: 200, body: JSON.stringify(fields) }
    expect(namedRestartAcknowledged(answer, persona.key)).toBe(true)
    expect(parse(answer)).toEqual({ kind: 'legacy' })
  })

  // Only the exact legacy form reads as legacy; a near miss may come from a server that saved the request.
  test.each([
    ['false ok', { ok: false, persona: persona.key }],
    ['different key', { ok: true, persona: peer.key }],
    ['missing key', { ok: true }],
    ['source only', { ok: true, persona: persona.key, from_agent: source }],
    ['request ID only', { ok: true, persona: persona.key, request_id: requestId }],
    ['null source and request ID', { ok: true, persona: persona.key, from_agent: null, request_id: null }],
  ])('a key-only near miss (%s) is uncertain', (_label, fields) => {
    expect(parse({ status: 200, body: JSON.stringify(fields) })).toEqual({ kind: 'uncertain' })
  })

  // Change one field at a time. JSON.stringify drops properties whose value is undefined.
  test.each([
    ['missing ok', { ok: undefined }],
    ['false ok', { ok: false }],
    ['truthy ok', { ok: 'true' }],
    ['missing key', { persona: undefined }],
    ['non-string key', { persona: [persona.key] }],
    ['key with different case', { persona: persona.key.toUpperCase() }],
    ['padded key', { persona: persona.key + ' ' }],
    ['missing source', { from_agent: undefined }],
    ['non-string source', { from_agent: [source] }],
    ['source with different case', { from_agent: source.toLowerCase() }],
    ['padded source', { from_agent: ' ' + source }],
    ['missing request ID', { request_id: undefined }],
    ['non-string request ID', { request_id: [requestId] }],
    ['empty request ID', { request_id: '' }],
    ['short UUID', { request_id: requestId.slice(1) }],
    ['non-hex UUID', { request_id: 'g' + requestId.slice(1) }],
    ['wrong UUID version', { request_id: requestId.replace('-45de-', '-55de-') }],
    ['wrong UUID variant', { request_id: requestId.replace('-8f07-', '-cf07-') }],
    ['uppercase UUID', { request_id: requestId.toUpperCase() }],
    ['trailing text', { request_id: requestId + ' ' }],
  ] as const)('%s cannot authorize a handoff and is uncertain', (_label, change) => {
    expect(parse({ status: 200, body: JSON.stringify({ ...echo, ...change }) })).toEqual({ kind: 'uncertain' })
  })

  test.each([
    ['no answer', undefined],
    ['missing status', { body: JSON.stringify(echo) }],
    ['string status', { status: '200', body: JSON.stringify(echo) }],
    ['invalid refusal status', { status: '409', body: '{"error":"busy"}' }],
    ['other success status', { status: 201, body: JSON.stringify(echo) }],
    ['missing body', { status: 200 }],
    ['non-string body coercible to an echo', { status: 200, body: [JSON.stringify(echo)] }],
    ['broken JSON', { status: 200, body: '{' + sentinelInMessage('broken') }],
    ['null', { status: 200, body: 'null' }],
    ['array', { status: 200, body: JSON.stringify([echo]) }],
    ['primitive', { status: 200, body: 'true' }],
    ['error on 200', { status: 200, body: '{"error":"busy"}' }],
    ['non-JSON failure', { status: 503, body: 'unavailable' }],
    ['blank reason', { status: 409, body: '{"error":"  "}' }],
    ['non-string reason', { status: 409, body: '{"error":["busy"]}' }],
    ['JSON-RPC error object', { status: 404, body: '{"jsonrpc":"2.0","error":{"code":-32601,"message":"Not found"},"id":null}' }],
    ['unexpected failure after a save', { status: 500, body: '{"error":"Internal Server Error"}' }],
    ['any other 500 reason', { status: 500, body: '{"error":"busy"}' }],
  ] as const)('%s gives the uncertain result', (_label, answer) => {
    expect(parse(answer)).toEqual({ kind: 'uncertain' })
  })

  test('a non-200 refusal keeps its reason for rendering even alongside a complete echo', () => {
    const reason = 'another restart is pending'
    const body = JSON.stringify({ ...echo, error: reason, ignored: sentinelInMessage('extra') })
    expect(parse({ status: 409, body })).toEqual({ kind: 'refused', reason })
  })

  // The route's own refusals, each sent before anything is saved, keep their reasons.
  test.each([
    [400, 'Missing or invalid persona key'],
    [404, 'Persona not found in the applied config'],
    [409, HANDOFF_RESTART_RETIRED_KEY_REASON],
    [500, HANDOFF_RESTART_WRITE_FAILED_REASON],
    [503, 'Server is shutting down'],
  ] as const)('a %i refusal keeps its reason', (status, reason) => {
    expect(parse({ status, body: JSON.stringify({ error: reason }) })).toEqual({ kind: 'refused', reason })
  })
})
