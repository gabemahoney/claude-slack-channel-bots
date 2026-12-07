import { expect, expectTypeOf, test } from 'bun:test'
import { AGENT_ONLY_SETTINGS, AGENT_PROFILES, CLAUDE_PROFILE, CODEX_PROFILE, CODEX_EFFORT_LEVELS, EFFORT_LEVELS, MODEL_INVALID_REASON, ROW_AGENT_DIFFERENT, ROW_AGENT_MATCH, ROW_AGENT_UNREADABLE, SUPPORTED_AGENTS, agentProfileFor, agentProfileForRow, compareRowAgent, isSupportedAgent, sameRowAgentComparison, sessionIdentificationMethods, supportedRowAgentOf, type RowAgentComparison, type SupportedAgent } from '../src/agent-profiles.ts'
import { MCP_PERSONA_HEADER } from '../src/codex-launch-args.ts'
import type { Persona, PersonaInput, RefusedPersona } from '../src/config.ts'
import { BOT_TOKEN_PREFIX, assertNoLeak, fakeToken } from './test-helpers/credentials.ts'

const CLAUDE = CLAUDE_PROFILE.agent
const CODEX = CODEX_PROFILE.agent
/** An identifiable Row Agent this release does not support; it must never be carried or printed. */
const UNSUPPORTED_ROW_AGENT = 'cursor-ROWAGENT-SENTINEL-7f3a'

test('registered Agents retain their launch identities and profile declarations', () => {
  expect(CLAUDE_PROFILE).toEqual({
    agent: 'claude',
    displayName: 'Claude',
    instructionFileName: 'CLAUDE.md',
    templateName: 'slack-channel-bot',
    templatePermissions: { allowReply: true, deny: ['AskUserQuestion'] },
    spawnEnvironment: { managedChannel: true, promptSuggestionsOff: true, autoUpdaterOff: true, feedbackSurveyOff: true },
    readsDisableAskUserAtSpawn: false,
    prepareLaunchPromptText: undefined,
    buildLaunchOverrides: expect.any(Function),
    maintenance: { retiredStopHookCleanup: true, memoryReadRule: true },
    mcpUrlChangeStartsNewConversation: false,
    instructionChangesRequireFreshConversation: false,
    recoversOwnMcpSession: false,
    mcpSessionIdentification: { kind: 'roots' },
    deliveryTranscript: { parseRecord: expect.any(Function), canRefresh: true },
    agentFolder: {
      settingKey: 'claude_config_dir', environmentKey: 'CLAUDE_CONFIG_DIR', defaultSubdir: '.claude',
      inheritTopLevel: true, pathRule: 'absolute-or-tilde', alwaysSetEnvironment: false,
    },
    modelRule: { accepts: expect.any(Function), reason: MODEL_INVALID_REASON },
    effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  })
  expect(CODEX_PROFILE).toEqual({
    agent: 'codex',
    displayName: 'Codex',
    instructionFileName: 'AGENTS.md',
    templateName: 'slack-channel-bot-codex',
    templatePermissions: { allowReply: false, deny: [] },
    spawnEnvironment: { managedChannel: false, promptSuggestionsOff: false, autoUpdaterOff: false, feedbackSurveyOff: false },
    readsDisableAskUserAtSpawn: true,
    prepareLaunchPromptText: expect.any(Function),
    buildLaunchOverrides: expect.any(Function),
    maintenance: { retiredStopHookCleanup: false, memoryReadRule: false },
    mcpUrlChangeStartsNewConversation: true,
    instructionChangesRequireFreshConversation: true,
    recoversOwnMcpSession: true,
    mcpSessionIdentification: { kind: 'header', headerName: MCP_PERSONA_HEADER },
    deliveryTranscript: { parseRecord: expect.any(Function), canRefresh: false },
    agentFolder: {
      settingKey: 'codex_home', environmentKey: 'CODEX_HOME', defaultSubdir: '.codex',
      inheritTopLevel: false, pathRule: 'absolute-or-tilde', alwaysSetEnvironment: true,
    },
    modelRule: { accepts: expect.any(Function), reason: MODEL_INVALID_REASON },
    effortLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  })
  expect(SUPPORTED_AGENTS).toEqual(['claude', 'codex'])
  expect(AGENT_PROFILES.claude).toBe(CLAUDE_PROFILE)
  expect(AGENT_PROFILES.codex).toBe(CODEX_PROFILE)
  expect(Object.keys(AGENT_PROFILES)).toEqual([...SUPPORTED_AGENTS])
  expectTypeOf<SupportedAgent>().toEqualTypeOf<'claude' | 'codex'>()
  expect(CODEX_PROFILE.effortLevels).toBe(CODEX_EFFORT_LEVELS)
  expect(CLAUDE_PROFILE.effortLevels).toBe(EFFORT_LEVELS)
  expect(AGENT_ONLY_SETTINGS).toEqual([
    { settingKey: 'claude_config_dir', applicableAgents: [CLAUDE_PROFILE.agent] },
    { settingKey: 'codex_home', applicableAgents: [CODEX_PROFILE.agent] },
  ])
  for (const agent of SUPPORTED_AGENTS) {
    expect(agentProfileFor(agent)).toBe(AGENT_PROFILES[agent])
    expect(isSupportedAgent(agent)).toBe(true)
  }
  for (const value of [undefined, null, 'unknown', 'Codex', 'CLAUDE', {}, 1]) expect(isSupportedAgent(value)).toBe(false)
})

test('session identification exposes every registered profile method without selecting an Agent', () => {
  const methods = sessionIdentificationMethods()
  expect(methods).toEqual([
    { kind: 'roots' },
    { kind: 'header', headerName: MCP_PERSONA_HEADER },
  ])
  expect(methods).toEqual(Object.values(AGENT_PROFILES).map(profile => profile.mcpSessionIdentification))
})

test('input and resolved types retain Agent-specific folders and efforts; refused fields stay unknown', () => {
  type Codex = Extract<Persona, { agent: 'codex' }>
  type Claude = Extract<Persona, { agent: 'claude' }>
  type CodexInput = Extract<PersonaInput, { agent: 'codex' }>
  type ClaudeInput = Extract<PersonaInput, { agent: 'claude' }>
  expectTypeOf<Codex['codex_home']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<CodexInput['codex_home']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<Claude['claude_config_dir']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<ClaudeInput['claude_config_dir']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<Codex['claude_config_dir']>().toEqualTypeOf<undefined>()
  expectTypeOf<CodexInput['claude_config_dir']>().toEqualTypeOf<undefined>()
  expectTypeOf<Claude['codex_home']>().toEqualTypeOf<undefined>()
  expectTypeOf<ClaudeInput['codex_home']>().toEqualTypeOf<undefined>()
  expectTypeOf<Codex['effort']>().toEqualTypeOf<typeof CODEX_EFFORT_LEVELS[number] | undefined>()
  expectTypeOf<CodexInput['effort']>().toEqualTypeOf<Codex['effort']>()
  expectTypeOf<Claude['effort']>().toEqualTypeOf<typeof EFFORT_LEVELS[number] | undefined>()
  expectTypeOf<ClaudeInput['effort']>().toEqualTypeOf<Claude['effort']>()
  expectTypeOf<Persona['model']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<PersonaInput['model']>().toEqualTypeOf<string | undefined>()
  expectTypeOf<RefusedPersona['model']>().toEqualTypeOf<unknown>()
  expectTypeOf<RefusedPersona['effort']>().toEqualTypeOf<unknown>()
})

test('Row Agent comparison: kinds are pinned once', () => {
  expect([ROW_AGENT_MATCH, ROW_AGENT_DIFFERENT, ROW_AGENT_UNREADABLE]).toEqual(['match', 'different', 'unreadable'])
})

// One row per boundary class: both supported Agents match themselves, both
// switch directions differ with the validated old Agent, an identifiable
// unsupported name (and a near-miss spelling) differs without carrying its
// text, and absent, non-string and empty values are unreadable.
test.each<[string, unknown, SupportedAgent, RowAgentComparison]>([
  ['Claude row, Claude Bot', CLAUDE, CLAUDE, { kind: ROW_AGENT_MATCH, configuredAgent: CLAUDE }],
  ['Codex row, Codex Bot', CODEX, CODEX, { kind: ROW_AGENT_MATCH, configuredAgent: CODEX }],
  ['Claude row, Codex Bot', CLAUDE, CODEX, { kind: ROW_AGENT_DIFFERENT, configuredAgent: CODEX, rowAgent: CLAUDE, unsupported: false }],
  ['Codex row, Claude Bot', CODEX, CLAUDE, { kind: ROW_AGENT_DIFFERENT, configuredAgent: CLAUDE, rowAgent: CODEX, unsupported: false }],
  ['unsupported row, Claude Bot', UNSUPPORTED_ROW_AGENT, CLAUDE, { kind: ROW_AGENT_DIFFERENT, configuredAgent: CLAUDE, rowAgent: undefined, unsupported: true }],
  ['near-miss spelling, Codex Bot', CODEX.toUpperCase(), CODEX, { kind: ROW_AGENT_DIFFERENT, configuredAgent: CODEX, rowAgent: undefined, unsupported: true }],
  ['absent agent', undefined, CLAUDE, { kind: ROW_AGENT_UNREADABLE, configuredAgent: CLAUDE }],
  ['null agent', null, CODEX, { kind: ROW_AGENT_UNREADABLE, configuredAgent: CODEX }],
  ['numeric agent', 7, CLAUDE, { kind: ROW_AGENT_UNREADABLE, configuredAgent: CLAUDE }],
  ['object agent', { agent: CLAUDE }, CLAUDE, { kind: ROW_AGENT_UNREADABLE, configuredAgent: CLAUDE }],
  ['empty agent', '', CODEX, { kind: ROW_AGENT_UNREADABLE, configuredAgent: CODEX }],
  ['unsafe unsupported agent', fakeToken(BOT_TOKEN_PREFIX), CLAUDE, { kind: ROW_AGENT_DIFFERENT, configuredAgent: CLAUDE, rowAgent: undefined, unsupported: true }],
])('compareRowAgent: %s', (_name, rowAgent, configured, expected) => {
  const result = compareRowAgent(rowAgent, configured)
  expect(result).toEqual(expected)
  // the configured name is the registry's own; a supported old Agent is too.
  expect(result.configuredAgent).toBe(agentProfileFor(configured).agent)
  if (result.kind === ROW_AGENT_DIFFERENT && !result.unsupported) expect(result.rowAgent).toBe(agentProfileFor(result.rowAgent).agent)
  // no row value is carried unless it names a Supported Agent.
  if (typeof rowAgent === 'string' && rowAgent !== '' && !isSupportedAgent(rowAgent)) expect(JSON.stringify(result)).not.toContain(rowAgent)
  // The running-session lookup uses the validated row, including while the
  // configured Agent differs. Unreadable/unsupported rows have no profile.
  const expectedAgent = expected.kind === ROW_AGENT_MATCH ? expected.configuredAgent
    : expected.kind === ROW_AGENT_DIFFERENT && !expected.unsupported ? expected.rowAgent : undefined
  const supported = supportedRowAgentOf(rowAgent)
  const profile = agentProfileForRow(rowAgent)
  expect(supported).toBe(expectedAgent)
  expect(profile).toBe(expectedAgent === undefined ? undefined : AGENT_PROFILES[expectedAgent])
  assertNoLeak({ result, supported, profile })
})

// R3-CR1: two readings of a row read alike only with the same kind, against
// the same configured Agent and, for two differences, the same validated
// Row Agent; two unsupported Agents read alike (neither keeps a name).
test.each<[string, RowAgentComparison, RowAgentComparison, boolean]>([
  ['the same match', compareRowAgent(CLAUDE, CLAUDE), compareRowAgent(CLAUDE, CLAUDE), true],
  ['the same kind against different configured Agents', compareRowAgent(CLAUDE, CLAUDE), compareRowAgent(CODEX, CODEX), false],
  ['the same supported difference', compareRowAgent(CODEX, CLAUDE), compareRowAgent(CODEX, CLAUDE), true],
  ['two different supported Row Agents (each against the other configured Agent)', compareRowAgent(CODEX, CLAUDE), compareRowAgent(CLAUDE, CODEX), false],
  ['an unsupported and a supported difference', compareRowAgent(UNSUPPORTED_ROW_AGENT, CODEX), compareRowAgent(CLAUDE, CODEX), false],
  ['two unsupported differences', compareRowAgent(UNSUPPORTED_ROW_AGENT, CLAUDE), compareRowAgent('another-unsupported', CLAUDE), true],
  ['unreadable against unreadable', compareRowAgent(undefined, CODEX), compareRowAgent('', CODEX), true],
  ['unreadable against a match', compareRowAgent(undefined, CLAUDE), compareRowAgent(CLAUDE, CLAUDE), false],
  ['a match against a difference', compareRowAgent(CODEX, CODEX), compareRowAgent(CLAUDE, CODEX), false],
])('sameRowAgentComparison: %s', (_label, a, b, same) => {
  expect([sameRowAgentComparison(a, b), sameRowAgentComparison(b, a)]).toEqual([same, same])
})

test('Row Agent comparison and profile lookup never substitute a supported Agent', () => {
  expect(supportedRowAgentOf(UNSUPPORTED_ROW_AGENT)).toBeUndefined()
  expect(agentProfileForRow(UNSUPPORTED_ROW_AGENT)).toBeUndefined()
  // resume authority: the same row is a difference, never a Claude match.
  expect(compareRowAgent(UNSUPPORTED_ROW_AGENT, CLAUDE).kind).toBe(ROW_AGENT_DIFFERENT)
  type Different = Extract<RowAgentComparison, { kind: typeof ROW_AGENT_DIFFERENT }>
  expectTypeOf<Extract<Different, { unsupported: false }>['rowAgent']>().toEqualTypeOf<SupportedAgent>()
  expectTypeOf<Extract<Different, { unsupported: true }>['rowAgent']>().toEqualTypeOf<undefined>()
  expectTypeOf<RowAgentComparison['configuredAgent']>().toEqualTypeOf<SupportedAgent>()
})
