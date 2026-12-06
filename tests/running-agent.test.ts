import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CLAUDE_PROFILE, CODEX_PROFILE, SUPPORTED_AGENTS, agentProfileFor, type SupportedAgent } from '../src/agent-profiles.ts'
import { personaInstanceId } from '../src/persona-identity.ts'
import {
  _resetRunningAgents,
  forgetRunningAgent,
  observeRunningAgentRow,
  recordRunningAgentLaunch,
  runningAgentOf,
  runningAgentProfileOf,
  watchRunningAgentRows,
  type RunningAgent,
  type RunningAgentRowObservation,
} from '../src/running-agent.ts'
import { cannedGetResult } from './test-helpers/agent-director-stub.ts'
import { BOT_TOKEN_PREFIX, assertNoLeak, fakeToken } from './test-helpers/credentials.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { makeMultiPersonaConfig, refusePersona } from './test-helpers/persona-config.ts'

const CLAUDE = CLAUDE_PROFILE.agent
const CODEX = CODEX_PROFILE.agent
const key = 'running_primary'
const sibling = 'running_sibling'
let home: string

beforeEach(() => {
  _resetRunningAgents()
  home = mkdtempSync(join(tmpdir(), 'running-agent-test-'))
})
afterEach(() => {
  _resetRunningAgents()
  rmSync(home, { recursive: true, force: true })
})

function expectIdentity(personaKey: string, agent: RunningAgent): void {
  const actual = runningAgentOf(personaKey)
  const profile = runningAgentProfileOf(personaKey)
  assertNoLeak({ actual, profile })
  expect(actual).toBe(agent)
  expect(profile).toBe(agent === undefined ? undefined : agentProfileFor(agent))
}

/** A complete ordinary get result, never a status projection. */
function ownRow(agent: SupportedAgent, overrides: Partial<ReturnType<typeof cannedGetResult>> = {}) {
  return cannedGetResult({
    instance_id: personaInstanceId(key), agent, cwd: home,
    session_id: 'session-original', started_at: '2026-12-01T10:00:00Z',
    launch_started_at: '2026-12-01T10:01:00Z', ...overrides,
  })
}

type Notification = { row: RunningAgentRowObservation; predecessor: RunningAgentRowObservation | undefined }
function observations(personaKey = key) {
  const notifications: Notification[] = []
  const stop = watchRunningAgentRows(personaKey, (row, predecessor) => notifications.push({ row, predecessor }))
  return { notifications, stop }
}

describe('Running Agent identity', () => {
  test.each([...SUPPORTED_AGENTS])('starts unknown and publishes the actual %s launch independently per key', agent => {
    expectIdentity(key, undefined)
    expectIdentity(sibling, undefined)
    recordRunningAgentLaunch(key, agent)
    expectIdentity(key, agent)
    expectIdentity(sibling, undefined)
    recordRunningAgentLaunch(sibling, agent)
    recordRunningAgentLaunch(key, undefined)
    expectIdentity(key, undefined)
    expectIdentity(sibling, agent)
  })

  test.each([
    [CLAUDE, CODEX], [CODEX, CLAUDE],
  ] as const)('a %s row survives configuration changing to %s or becoming refused', (running, configured) => {
    const previous = makeMultiPersonaConfig([{ name: key, agent: running }], home)
    expect(previous.personas[0]!.key).toBe(key)
    // Configuration at server start supplies no row evidence.
    expectIdentity(key, undefined)
    recordRunningAgentLaunch(key, configured)
    observeRunningAgentRow(key, ownRow(running))
    expectIdentity(key, running)
    const confirmed = makeMultiPersonaConfig([{ name: key, agent: configured }], home)
    expect(confirmed.personas[0]!.key).toBe(key)
    expect(confirmed.personas[0]!.agent).toBe(configured)
    expectIdentity(key, running)
    const refused = refusePersona(confirmed.personas[0]!)
    expect(refused.key).toBe(key)
    expect(refused.agentStatus).toBe('refused')
    expectIdentity(refused.key, running)
    assertNoLeak({ previous, confirmed, refused })
    // Only the next actual launch switches the running identity.
    recordRunningAgentLaunch(key, configured)
    expectIdentity(key, configured)
  })

  test.each(SUPPORTED_AGENTS.flatMap(agent => ['ended', 'missing'].map(state => ({ agent, state }))))(
    'a $state row still identifies $agent until explicitly forgotten', ({ agent, state }) => {
      observeRunningAgentRow(key, ownRow(agent, { state }))
      observeRunningAgentRow(sibling, ownRow(agent, { instance_id: personaInstanceId(sibling) }))
      expectIdentity(key, agent)
      forgetRunningAgent(key)
      expectIdentity(key, undefined)
      expectIdentity(sibling, agent)
      // Forget is also the boundary for an absent row or a torn-down lifetime.
      forgetRunningAgent(key)
      observeRunningAgentRow(key, ownRow(agent, { session_id: 'session-next' }))
      expectIdentity(key, agent)
    },
  )

  test.each([
    ['another persona', personaInstanceId(sibling)],
    ['old-life instance', `${personaInstanceId(key)}_old`],
    ['missing instance', ''],
  ])('ignores %s even with matching service/persona labels', (_label, instance_id) => {
    recordRunningAgentLaunch(key, CLAUDE)
    const observed = observations()
    observeRunningAgentRow(key, ownRow(CODEX, { instance_id, labels: { service: 'cscb', persona: key } }))
    expectIdentity(key, CLAUDE)
    expectIdentity(sibling, undefined)
    expect(observed.notifications).toEqual([])
    // A foreign unreadable row must not clear an existing own identity either.
    observeRunningAgentRow(key, { ...ownRow(CODEX, { instance_id }), agent: undefined })
    expectIdentity(key, CLAUDE)
    expect(observed.notifications).toEqual([])
  })

  test.each<[string, unknown]>([
    ['unsupported', 'unsupported-running-agent'], ['absent', undefined], ['null', null],
    ['empty', ''], ['number', 7], ['object', { agent: CLAUDE }], ['unsafe text', fakeToken(BOT_TOKEN_PREFIX)],
  ])('an own row with %s Agent clears certainty and stores only normalized evidence', (_label, agent) => {
    recordRunningAgentLaunch(key, CLAUDE)
    const observed = observations()
    const row = { ...ownRow(CODEX), agent, labels: { ignored: fakeToken(BOT_TOKEN_PREFIX) } }
    observeRunningAgentRow(key, row)
    expectIdentity(key, undefined)
    expect(observed.notifications).toEqual([{
      row: {
        instance_id: personaInstanceId(key), agent: undefined, session_id: 'session-original',
        started_at: '2026-12-01T10:00:00Z', launch_started_at: '2026-12-01T10:01:00Z',
      },
      predecessor: undefined,
    }])
    const next = observations()
    observeRunningAgentRow(key, ownRow(CODEX))
    expectIdentity(key, CODEX)
    expect(next.notifications[0]!.predecessor).toEqual(observed.notifications[0]!.row)
    assertNoLeak({ observed: observed.notifications, next: next.notifications })
  })
})

describe('row observation snapshots', () => {
  test('copies incoming rows and keeps each observer predecessor fixed at registration', () => {
    const first = ownRow(CLAUDE)
    const firstSnapshot = {
      instance_id: first.instance_id, agent: CLAUDE, session_id: first.session_id,
      started_at: first.started_at, launch_started_at: first.launch_started_at,
    }
    observeRunningAgentRow(key, first)
    const observed = observations()
    Object.assign(first, { agent: CODEX, session_id: 'mutated', started_at: 'mutated', launch_started_at: 'mutated', instance_id: 'mutated' })
    expectIdentity(key, CLAUDE)

    const second = ownRow(CODEX, { session_id: 'session-second', launch_started_at: '2026-12-01T10:02:00Z' })
    const secondSnapshot = { ...firstSnapshot, agent: CODEX, session_id: second.session_id, launch_started_at: second.launch_started_at }
    observeRunningAgentRow(key, second)
    Object.assign(second, { agent: CLAUDE, session_id: 'mutated', started_at: 'mutated', launch_started_at: 'mutated', instance_id: 'mutated' })
    expectIdentity(key, CODEX)

    const later = observations()
    observeRunningAgentRow(key, ownRow(CLAUDE, { session_id: 'session-third' }))
    const thirdSnapshot = { ...firstSnapshot, session_id: 'session-third' }
    expect(observed.notifications).toEqual([
      { row: secondSnapshot, predecessor: firstSnapshot },
      { row: thirdSnapshot, predecessor: firstSnapshot },
    ])
    expect(later.notifications).toEqual([{ row: thirdSnapshot, predecessor: secondSnapshot }])
    expectIdentity(key, CLAUDE)
    assertNoLeak({ observed: observed.notifications, later: later.notifications })
  })

  test('duplicate publication keeps row evidence usable, and unsubscribing one observer leaves the others', () => {
    const row = ownRow(CODEX)
    const first = observations()
    const second = observations()
    // The shared wrapper and engine may publish the same successful get.
    observeRunningAgentRow(key, row)
    first.stop()
    first.stop()
    observeRunningAgentRow(key, { ...row })
    expectIdentity(key, CODEX)
    expect(first.notifications).toHaveLength(1)
    expect(second.notifications).toEqual([first.notifications[0]!, first.notifications[0]!])
    const next = observations()
    observeRunningAgentRow(key, ownRow(CLAUDE))
    expect(next.notifications[0]!.predecessor).toEqual(first.notifications[0]!.row)
    expectIdentity(key, CLAUDE)
    assertNoLeak({ first: first.notifications, second: second.notifications, next: next.notifications })
  })

  test.each<[string, () => void, RunningAgent]>([
    ['forget', () => forgetRunningAgent(key), undefined],
    ['reset', () => _resetRunningAgents(), undefined],
    ['known launch', () => recordRunningAgentLaunch(key, CODEX), CODEX],
    ['unknown launch', () => recordRunningAgentLaunch(key, undefined), undefined],
  ])('%s discards previous row provenance before a new observation', (_label, clear, expectedAgent) => {
    observeRunningAgentRow(key, ownRow(CLAUDE))
    clear()
    expectIdentity(key, expectedAgent)
    const observed = observations()
    observeRunningAgentRow(key, ownRow(CODEX, { session_id: 'session-next' }))
    expectIdentity(key, CODEX)
    expect(observed.notifications).toHaveLength(1)
    expect(observed.notifications[0]!.predecessor).toBeUndefined()
    expect(observed.notifications[0]!.row.session_id).toBe('session-next')
    assertNoLeak(observed.notifications)
  })

  test('reset removes previous-lifetime observers and identities for every key', () => {
    observeRunningAgentRow(key, ownRow(CLAUDE))
    recordRunningAgentLaunch(sibling, CODEX)
    const previous = observations()
    _resetRunningAgents()
    expectIdentity(key, undefined)
    expectIdentity(sibling, undefined)
    observeRunningAgentRow(key, ownRow(CODEX))
    expectIdentity(key, CODEX)
    expect(previous.notifications).toEqual([])
  })
})

test('fresh import and registry use need no configured home, client or timer and leave HOME empty', () => {
  const modulePath = resolve(import.meta.dir, '../src/running-agent.ts')
  const childHome = join(home, 'home')
  const scriptPath = join(home, 'import-probe.ts')
  mkdirSync(childHome)
  // Script mode installs the traps before the target import. Keep the probe
  // beside HOME so the empty-home assertion also detects helper leftovers.
  writeFileSync(scriptPath, `
    process.chdir(${JSON.stringify(childHome)});
    const timerCalls = [];
    for (const name of ['setTimeout', 'setInterval', 'setImmediate']) {
      globalThis[name] = () => { timerCalls.push(name); throw new Error('unexpected timer'); };
    }
    const registry = await import(${JSON.stringify(modulePath)});
    const identity = await import(${JSON.stringify(resolve(import.meta.dir, '../src/persona-identity.ts'))});
    const profiles = await import(${JSON.stringify(resolve(import.meta.dir, '../src/agent-profiles.ts'))});
    const key = ${JSON.stringify(key)};
    const unknown = registry.runningAgentOf(key) === undefined && registry.runningAgentProfileOf(key) === undefined;
    for (const agent of profiles.SUPPORTED_AGENTS) {
      registry.recordRunningAgentLaunch(key, agent);
      registry.observeRunningAgentRow(key, { instance_id: identity.personaInstanceId(key), agent });
      if (registry.runningAgentProfileOf(key) !== profiles.agentProfileFor(agent)) throw new Error('wrong identity');
      registry.forgetRunningAgent(key);
    }
    console.log(JSON.stringify({ unknown, forgotten: registry.runningAgentOf(key) === undefined, timerCalls }));
  `)
  const result = runInFakeHome({
    scriptPath,
    home: childHome,
    stateDir: join(childHome, 'state'),
    timeoutMs: 2_000,
    tools: [],
    env: { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  })
  expect(result.observedHomedir).toBe(childHome)
  assertNoLeak(result)
  expect(result.status).toBe(0)
  expect(result.stderr).toBe('')
  expect(JSON.parse(result.payloadStdout)).toEqual({ unknown: true, forgotten: true, timerCalls: [] })
  expect(readdirSync(childHome)).toEqual([])
})
