import { expect, expectTypeOf, test } from 'bun:test'
import { AGENT_PROFILES, CLAUDE_PROFILE, SUPPORTED_AGENTS, type SupportedAgent } from '../src/agent-profiles.ts'

test('Claude is the only registered Agent, with its existing launch identity and maintenance declarations', () => {
  expect(CLAUDE_PROFILE).toEqual({
    agent: 'claude',
    templateName: 'slack-channel-bot',
    maintenance: { retiredStopHookCleanup: true, memoryReadRule: true },
  })
  // Codex receipt compatibility does not register another supported Agent.
  expect(SUPPORTED_AGENTS).toEqual(['claude'])
  expect(AGENT_PROFILES.claude).toBe(CLAUDE_PROFILE)
  expect(Object.keys(AGENT_PROFILES)).toEqual([...SUPPORTED_AGENTS])
  expectTypeOf<SupportedAgent>().toEqualTypeOf<'claude'>()
})
