import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetClientForTests, setClientForTests } from '../src/agent-director-client.ts'
import { CLAUDE_PROFILE, CODEX_PROFILE } from '../src/agent-profiles.ts'
import { MCP_PERSONA_HEADER } from '../src/codex-launch-args.ts'
import { createPersonaBringUpController, type PersonaBringUpController } from '../src/persona-bringup-controller.ts'
import { checkPersonaConfigDir } from '../src/persona-bringup.ts'
import { createPersonaUpPredicate } from '../src/persona-start.ts'
import { _resetRegistry, decideSessionAdmission, type SessionAdmission, type SessionAdmissionOptions } from '../src/registry.ts'
import { _resetRunningAgents, recordRunningAgentLaunch, runningAgentOf } from '../src/running-agent.ts'
import { captureMcpPersonaHeader, choosePendingSessionIdentity } from '../src/server.ts'
import { makeStubCallLog, makeStubClient, stubCallCount } from './test-helpers/agent-director-stub.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { makeMultiPersonaConfig, requireSupportedPersona } from './test-helpers/persona-config.ts'
import { makeConnectionHarness, type ConnectionHarness } from './test-helpers/persona-connection-harness.ts'

// These are Web Headers observations, not a registry validity/refusal matrix.
// In particular, a value's case and its exposed repetitions survive capture.
const observations: Array<{ label: string; values: string[]; captured: string | null }> = [
  { label: 'absent', values: [], captured: null },
  { label: 'present empty', values: [''], captured: '' },
  { label: 'whitespace normalized to empty', values: [' \t '], captured: '' },
  { label: 'valid key', values: ['alpha_7'], captured: 'alpha_7' },
  { label: 'surrounding whitespace normalized by Headers', values: [' \talpha_7\t '], captured: 'alpha_7' },
  { label: 'key case retained', values: ['Alpha_7'], captured: 'Alpha_7' },
  { label: 'malformed key', values: ['alpha/beta'], captured: 'alpha/beta' },
  { label: 'repeated equal values', values: ['alpha', 'alpha'], captured: 'alpha, alpha' },
  { label: 'repeated different values', values: ['alpha', 'beta'], captured: 'alpha, beta' },
  { label: 'single comma-containing value', values: ['alpha, beta'], captured: 'alpha, beta' },
]

const initializeBody = '{\n  "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}\n}\n'

for (const inputKind of ['Headers', 'Request'] as const) {
  describe(`${inputKind} identity capture and presence choice`, () => {
    test.each(observations)('$label', async ({ values, captured }) => {
      const headers = new Headers({ 'content-type': 'application/json', 'x-unrelated': 'unchanged' })
      // Exercise both case variants through actual Headers.append and Request.
      const name = inputKind === 'Headers' ? MCP_PERSONA_HEADER.toUpperCase() : MCP_PERSONA_HEADER.toLowerCase()
      for (const value of values) headers.append(name, value)
      const before = [...headers.entries()]
      const input = inputKind === 'Request'
        ? new Request('http://localhost/mcp', { method: 'POST', headers, body: initializeBody })
        : headers

      const observed = captureMcpPersonaHeader(input)
      const choice = choosePendingSessionIdentity(observed)
      assertNoLeak({ observed, choice })
      expect(observed).toBe(captured)
      expect(choice).toEqual(captured === null ? { kind: 'roots' } : { kind: 'header', value: captured })
      expect([...headers.entries()]).toEqual(before)
      if (input instanceof Request) {
        expect(input.bodyUsed).toBe(false)
        expect([...input.headers.entries()]).toEqual(before)
        expect(await input.text()).toBe(initializeBody)
      }
    })
  })
}

test.each([
  ['initialized notification', '{"jsonrpc":"2.0","method":"notifications/initialized"}\n'],
  ['invalid JSON', 'not JSON\n'],
])('capture does not validate or consume a %s body', async (_label, body) => {
  const request = new Request('http://localhost/mcp', {
    method: 'POST', headers: { [MCP_PERSONA_HEADER]: 'alpha' }, body,
  })
  expect(captureMcpPersonaHeader(request)).toBe('alpha')
  expect(request.bodyUsed).toBe(false)
  expect(await request.text()).toBe(body)
})

describe('admission identity remains independent of Running Agent', () => {
  let dir: string
  let h: ConnectionHarness
  let controller: PersonaBringUpController
  let options: SessionAdmissionOptions
  let calls: ReturnType<typeof makeStubCallLog>
  let lines: string[]
  let results: unknown[]
  let launches: string[]

  beforeEach(async () => {
    _resetRegistry()
    _resetRunningAgents()
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'session-admission-')))
    lines = []
    results = []
    launches = []
    calls = makeStubCallLog()
    setClientForTests(makeStubClient(calls) as unknown as Parameters<typeof setClientForTests>[0])
    h = makeConnectionHarness([
      { name: 'alpha', agent: CODEX_PROFILE.agent },
      { name: 'beta', agent: CLAUDE_PROFILE.agent },
    ], dir, { files: true })
    const home = join(dir, 'home')
    for (const profile of [CLAUDE_PROFILE, CODEX_PROFILE]) {
      mkdirSync(join(home, profile.agentFolder.defaultSubdir), { recursive: true })
    }
    controller = createPersonaBringUpController({
      connections: h.manager,
      dryRun: false,
      clock: h.clock,
      log: line => void lines.push(line),
      checkConfigDir: persona => checkPersonaConfigDir(persona, { home }),
      appliedPersonas: () => h.config!.personas,
      launch: async persona => { launches.push(persona.key) },
    })
    h.onStatus = (key, status) => controller.onConnectionStatus(key, status)
    options = { isPersonaUp: createPersonaUpPredicate(h.manager, controller), log: line => void lines.push(line) }
    for (const persona of h.personas) {
      results.push(await controller.bringUp(persona, h.personas))
      expect(options.isPersonaUp(persona.key)).toBe(true)
      // Evidence of an earlier legitimate launch, through its production owner.
      recordRunningAgentLaunch(persona.key, persona.agent)
      expect(runningAgentOf(persona.key)).toBe(persona.agent)
    }
    expect(stubCallCount(calls)).toBe(0)
  })

  afterEach(async () => {
    try {
      controller?.cancelAll()
      await h?.manager.stopAll()
      if (h) expect(h.clock.pendingCount()).toBe(0)
      expect(launches).toEqual([])
      expect(stubCallCount(calls)).toBe(0)
      assertNoLeak({ lines, results, calls, managerLines: h?.lines, statuses: h?.statuses })
    } finally {
      _resetRegistry()
      _resetRunningAgents()
      resetClientForTests()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test.each([
    { name: 'running Codex now configured Claude', key: 'alpha', method: 'header' },
    { name: 'running Claude now configured Codex', key: 'beta', method: 'roots' },
    { name: 'header also selects configured Codex with running Claude', key: 'beta', method: 'header' },
  ] as const)('$name: $method identity admits without changing either Running Agent', ({ key, method }) => {
    // Model only the confirmed configuration replacement, with no next launch.
    // Reload execution and HTTP/SSE routing have their own suites.
    h.config = makeMultiPersonaConfig([
      { name: 'alpha', agent: CLAUDE_PROFILE.agent },
      { name: 'beta', agent: CODEX_PROFILE.agent },
    ], dir)
    const selected = requireSupportedPersona(h.getPersona(key))
    expect(selected.agent).not.toBe(runningAgentOf(key))
    const runningBefore = h.personas.map(persona => runningAgentOf(persona.key))
    expect(runningBefore).toEqual([CODEX_PROFILE.agent, CLAUDE_PROFILE.agent])
    const timerCount = h.clock.pendingCount()
    const linesBefore = [...lines]
    const headers = new Headers()
    if (method === 'header') headers.set(MCP_PERSONA_HEADER, selected.key)
    const choice = choosePendingSessionIdentity(captureMcpPersonaHeader(new Request('http://localhost/mcp', { headers })))
    results.push(choice)
    expect(choice).toEqual(method === 'header' ? { kind: 'header', value: selected.key } : { kind: 'roots' })

    let admitted: SessionAdmission
    if (choice.kind === 'header') {
      // A different real configured root identifies the sibling. Only the
      // captured header is passed below; this is not an HTTP no-roots proof.
      const sibling = requireSupportedPersona(h.config.personas.find(persona => persona.key !== selected.key))
      const rootsControl = decideSessionAdmission({ kind: 'roots', rootsPath: sibling.working_directory }, h.config.personas, options)
      results.push(rootsControl)
      expect(rootsControl).toEqual({ kind: 'admitted', persona: sibling })
      admitted = decideSessionAdmission(choice, h.config.personas, options)
    } else {
      // The pure roots choice supplies no path: this case supplies its fixture
      // directory explicitly, without inventing a roots resolver or handler.
      admitted = decideSessionAdmission({ kind: 'roots', rootsPath: selected.working_directory }, h.config.personas, options)
    }
    results.push(admitted)
    assertNoLeak({ results, lines })
    expect(admitted).toEqual({ kind: 'admitted', persona: selected })
    expect(h.personas.map(persona => runningAgentOf(persona.key))).toEqual(runningBefore)
    expect(h.clock.pendingCount()).toBe(timerCount)
    expect(lines).toEqual(linesBefore)
    expect(stubCallCount(calls)).toBe(0)
  })

  test('after a restart reset, headers admit either configured Agent while Running Agent stays unknown', () => {
    _resetRunningAgents()
    const timerCount = h.clock.pendingCount()
    const linesBefore = [...lines]
    for (const persona of h.personas) {
      expect(runningAgentOf(persona.key)).toBeUndefined()
      const request = new Request('http://localhost/mcp', { headers: { [MCP_PERSONA_HEADER]: persona.key } })
      const choice = choosePendingSessionIdentity(captureMcpPersonaHeader(request))
      expect(choice).toEqual({ kind: 'header', value: persona.key })
      if (choice.kind !== 'header') throw new Error('present header did not choose header identity')
      const admitted = decideSessionAdmission(choice, h.config!.personas, options)
      results.push(choice, admitted)
      assertNoLeak({ results, lines })
      expect(admitted).toEqual({ kind: 'admitted', persona })
      expect(h.personas.map(p => runningAgentOf(p.key))).toEqual([undefined, undefined])
    }
    expect(h.clock.pendingCount()).toBe(timerCount)
    expect(lines).toEqual(linesBefore)
    expect(stubCallCount(calls)).toBe(0)
  })
})
