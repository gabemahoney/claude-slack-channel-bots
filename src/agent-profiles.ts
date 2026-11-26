/** Agent-specific declarations and pure decisions. No I/O or lifecycle state. */
interface AgentProfile {
  agent: string
  templateName: string
  maintenance: { retiredStopHookCleanup: boolean; memoryReadRule: boolean }
}

export const CLAUDE_PROFILE = {
  agent: 'claude',
  templateName: 'slack-channel-bot',
  maintenance: { retiredStopHookCleanup: true, memoryReadRule: true },
} as const satisfies AgentProfile

export const AGENT_PROFILES = { [CLAUDE_PROFILE.agent]: CLAUDE_PROFILE } as const
export type SupportedAgent = keyof typeof AGENT_PROFILES
export const SUPPORTED_AGENTS: readonly SupportedAgent[] = Object.keys(AGENT_PROFILES) as SupportedAgent[]

/** Keep Agent-keyed selection in the profile owner alongside membership. */
export function agentProfileFor(agent: SupportedAgent) {
  return AGENT_PROFILES[agent]
}

const supportedAgents: ReadonlySet<unknown> = new Set(SUPPORTED_AGENTS)

/** Case-sensitive membership; absence never supplies a configured Agent. */
export function isSupportedAgent(value: unknown): value is SupportedAgent {
  return supportedAgents.has(value)
}

export function sameAgentDeclaration(before: unknown, after: unknown): boolean {
  return before === after
}

// --- Receipt compatibility, separate from the supported profile registry.
// Existing Codex rows retain their receipt schema without enabling Codex Bots.
export type DeliveryAgent = typeof CLAUDE_PROFILE.agent | 'codex'

export function deliveryAgentOf(rowAgent: string): DeliveryAgent {
  return rowAgent === 'codex' ? 'codex' : CLAUDE_PROFILE.agent
}

export function canRefreshDeliveryTranscript(rowAgent: string): boolean {
  return rowAgent === CLAUDE_PROFILE.agent
}

export function replyReminderPreallowSatisfied(rowAgent: string, preallowed: string | undefined): boolean {
  return rowAgent !== CLAUDE_PROFILE.agent || preallowed === '1'
}

const object = (v: unknown): Record<string, any> | undefined => typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, any> : undefined
function textBlocks(value: unknown, type: string): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  const blocks = value.filter(b => object(b)?.type === type && typeof b.text === 'string')
  return blocks.length ? blocks.map(b => b.text).join('') : undefined
}

export function parseDeliveryTranscriptRecord(agent: DeliveryAgent, value: unknown): { text?: string; kind: string; uuid?: string } {
  const e = object(value); if (!e) return { kind: 'other' }
  const uuid = typeof e.uuid === 'string' ? e.uuid : undefined
  if (agent === 'codex') {
    const p = object(e.payload)
    if (e.type === 'response_item' && p?.type === 'message' && p.role === 'user') return { kind: 'take-in', text: textBlocks(p.content, 'input_text'), uuid }
    return { kind: 'other' }
  }
  if (e.isSidechain === true || (e.origin !== undefined && e.origin?.kind !== 'human')) return { kind: 'other' }
  if (e.type === 'user' && !e.isMeta) return { kind: 'take-in', text: textBlocks(e.message?.content, 'text'), uuid }
  if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && (e.attachment.origin === undefined || e.attachment.origin?.kind === 'human')) return { kind: 'take-in', text: textBlocks(e.attachment.prompt, 'text'), uuid }
  return { kind: 'other' }
}
