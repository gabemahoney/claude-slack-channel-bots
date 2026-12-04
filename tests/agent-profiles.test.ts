import { expect, expectTypeOf, test } from 'bun:test'
import { AGENT_ONLY_SETTINGS, AGENT_PROFILES, CLAUDE_PROFILE, CODEX_PROFILE, CODEX_EFFORT_LEVELS, EFFORT_LEVELS, MODEL_INVALID_REASON, SUPPORTED_AGENTS, agentProfileFor, isSupportedAgent, type SupportedAgent } from '../src/agent-profiles.ts'
import type { Persona, PersonaInput, RefusedPersona } from '../src/config.ts'

test('registered Agents retain their launch identities and profile declarations', () => {
  expect(CLAUDE_PROFILE).toEqual({
    agent: 'claude',
    templateName: 'slack-channel-bot',
    templatePermissions: { allowReply: true, deny: ['AskUserQuestion'] },
    spawnEnvironment: { managedChannel: true, promptSuggestionsOff: true, autoUpdaterOff: true, feedbackSurveyOff: true },
    readsDisableAskUserAtSpawn: false,
    prepareLaunchPromptText: undefined,
    buildLaunchOverrides: expect.any(Function),
    maintenance: { retiredStopHookCleanup: true, memoryReadRule: true },
    mcpUrlChangeStartsNewConversation: false,
    agentFolder: {
      settingKey: 'claude_config_dir', environmentKey: 'CLAUDE_CONFIG_DIR', defaultSubdir: '.claude',
      inheritTopLevel: true, pathRule: 'absolute-or-tilde', alwaysSetEnvironment: false,
    },
    modelRule: { accepts: expect.any(Function), reason: MODEL_INVALID_REASON },
    effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  })
  expect(CODEX_PROFILE).toEqual({
    agent: 'codex',
    templateName: 'slack-channel-bot-codex',
    templatePermissions: { allowReply: false, deny: [] },
    spawnEnvironment: { managedChannel: false, promptSuggestionsOff: false, autoUpdaterOff: false, feedbackSurveyOff: false },
    readsDisableAskUserAtSpawn: true,
    prepareLaunchPromptText: expect.any(Function),
    buildLaunchOverrides: expect.any(Function),
    maintenance: { retiredStopHookCleanup: false, memoryReadRule: false },
    mcpUrlChangeStartsNewConversation: true,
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
