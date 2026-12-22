import { buildClaudeLaunchArgs, memoryReadAllowRuleForFolder, type ClaudeLaunchArgsInput } from './claude-launch-args.ts'
import { buildCodexAgentArgs, MCP_PERSONA_HEADER, selectDeveloperInstructionsText } from './codex-launch-args.ts'
import { BOT_MCP_URL_LABEL_PREFIX, botMcpUrlLabelValue } from './bot-mcp-url.ts'
import type { AgentDelivery, BusySendTiming } from './config.ts'
import type { GetResult, SpawnParams } from 'agent-director'

export const AGENT_DELIVERY_TEMPLATE_NAMES = {
  busy_send: 'slack-channel-bot',
  typed: 'slack-channel-bot-typed',
} as const

/** Shared by launch defaults and the explicit per-message covered send. */
export function busySendModeFor(timing: BusySendTiming): 'steer_turn' | 'wait_turn' {
  return timing === 'after_turn' ? 'wait_turn' : 'steer_turn'
}

export interface AgentDeliverySelection {
  agent_delivery?: AgentDelivery
  busy_send_timing?: BusySendTiming
}

export type AgentDeliveryLaunchParams = Pick<SpawnParams, 'delivery' | 'send_mode'> & { template: string }

export interface SpawnEnvironmentPolicy {
  managedChannel: boolean
  promptSuggestionsOff: boolean
  autoUpdaterOff: boolean
  feedbackSurveyOff: boolean
}

export interface LaunchOverridesContext extends ClaudeLaunchArgsInput {
  key: string
  mcpServerName: string
  mcpUrl: string
  personaPromptText?: string
  disableAskUser?: boolean
  extraEnv: Record<string, string>
}

export interface LaunchOverrides {
  agent_args: string[]
  extra_env: Record<string, string>
  allow?: string[]
  extraStartLabels: string[]
}

export interface DeliveryTranscriptRecord {
  kind: 'take-in' | 'other'
  text?: string
  uuid?: string
}

/** Agent-specific declarations and pure decisions. No I/O or lifecycle state. */
export interface AgentProfile {
  agent: string
  displayName: string
  instructionFileName: string
  /** Operator-run command, with agentFolder.environmentKey set to the selected Agent Folder, including its default. */
  signInCommand: string
  /** Fixed, unescaped notice text only; never echo an undocumented AD reason. */
  readinessReasonLine: (reason: GetResult['readiness_unavailable']) => string | undefined
  /** User skills folder relative to the postinstall home, independent of the Bot's Agent Folder. */
  userSkillsSubdir: string
  templateName: string
  deliverySettings: boolean
  supportsHandoffRestart: boolean
  templates: readonly { name: string; delivery?: AgentDelivery }[]
  deliveryLaunchParams: (selection: AgentDeliverySelection) => AgentDeliveryLaunchParams
  templatePermissions: { allowReply: boolean; deny: readonly string[] }
  spawnEnvironment: SpawnEnvironmentPolicy
  readsDisableAskUserAtSpawn: boolean
  prepareLaunchPromptText?: typeof selectDeveloperInstructionsText
  buildLaunchOverrides: (context: LaunchOverridesContext) => LaunchOverrides
  maintenance: { retiredStopHookCleanup: boolean; memoryReadRule: boolean }
  mcpUrlChangeStartsNewConversation: boolean
  instructionChangesRequireFreshConversation: boolean
  recoversOwnMcpSession: boolean
  mcpSessionIdentification: { kind: 'roots' } | { kind: 'header'; headerName: string }
  deliveryTranscript: {
    parseRecord: (value: unknown) => DeliveryTranscriptRecord
    canRefresh: boolean
  }
  agentFolder: {
    settingKey: string
    environmentKey: string
    defaultSubdir: string
    inheritTopLevel: boolean
    pathRule: 'absolute-or-tilde'
    alwaysSetEnvironment: boolean
  }
  modelRule: { accepts: (value: unknown) => value is string; reason: string }
  effortLevels: readonly string[]
}

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export const CODEX_EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] as const
export const MODEL_INVALID_REASON = 'model must be a non-empty string with no control characters when set.'

export const CODEX_READINESS_EXECUTABLE_UNAVAILABLE_LINE =
  "Readiness Reason: `executable_unavailable`. For a human: the Codex program could not be found; check the installation, PATH or agent-director's `[launch] codex_path`."
/** Legacy reason retained on Launches prepared by an older Agent Manager. */
export const CODEX_READINESS_VERSION_UNQUALIFIED_LINE =
  'Readiness Reason: `version_unqualified`. Codex version not supported.'
export const CODEX_READINESS_RESUME_GOAL_LINE =
  "Readiness Reason: `resume_goal`. For a human: open the Bot's pane, answer any resume-goal choice Codex shows, and give it a first prompt there. The provider or goal lookup can fail even when no choice appears on screen."
export const CODEX_READINESS_UNKNOWN_LINE = 'Readiness Reason: unknown.'

const modelRule = {
  accepts: (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && !/\p{Cc}/u.test(value),
  reason: MODEL_INVALID_REASON,
}

export const CLAUDE_PROFILE = {
  agent: 'claude',
  displayName: 'Claude',
  instructionFileName: 'CLAUDE.md',
  signInCommand: 'claude auth login',
  readinessReasonLine: (_reason: GetResult['readiness_unavailable']): undefined => undefined,
  userSkillsSubdir: '.claude/skills',
  templateName: 'slack-channel-bot',
  deliverySettings: true,
  supportsHandoffRestart: true,
  templates: [
    { name: AGENT_DELIVERY_TEMPLATE_NAMES.busy_send, delivery: 'busy_send' },
    { name: AGENT_DELIVERY_TEMPLATE_NAMES.typed, delivery: 'typed' },
  ],
  deliveryLaunchParams(selection: AgentDeliverySelection): AgentDeliveryLaunchParams {
    const delivery = selection.agent_delivery
    if (delivery === undefined) throw new Error('Launch requires validated Agent Delivery')
    return {
      template: AGENT_DELIVERY_TEMPLATE_NAMES[delivery], delivery,
      ...(delivery === 'busy_send' ? { send_mode: busySendModeFor(selection.busy_send_timing ?? 'next_step') } : {}),
    }
  },
  templatePermissions: { allowReply: true, deny: ['AskUserQuestion'] },
  spawnEnvironment: { managedChannel: true, promptSuggestionsOff: true, autoUpdaterOff: true, feedbackSurveyOff: true },
  readsDisableAskUserAtSpawn: false,
  prepareLaunchPromptText: undefined,
  buildLaunchOverrides(context: LaunchOverridesContext): LaunchOverrides {
    return {
      extra_env: context.extraEnv,
      agent_args: buildClaudeLaunchArgs(context),
      allow: [memoryReadAllowRuleForFolder(context.lexicalAgentFolder)],
      extraStartLabels: [],
    }
  },
  maintenance: { retiredStopHookCleanup: true, memoryReadRule: true },
  mcpUrlChangeStartsNewConversation: false,
  instructionChangesRequireFreshConversation: false,
  recoversOwnMcpSession: false,
  mcpSessionIdentification: { kind: 'roots' },
  deliveryTranscript: { parseRecord: parseClaudeTranscriptRecord, canRefresh: true },
  agentFolder: {
    settingKey: 'claude_config_dir', environmentKey: 'CLAUDE_CONFIG_DIR', defaultSubdir: '.claude',
    inheritTopLevel: true, pathRule: 'absolute-or-tilde', alwaysSetEnvironment: false,
  },
  modelRule,
  effortLevels: EFFORT_LEVELS,
} as const satisfies AgentProfile

export const CODEX_PROFILE = {
  agent: 'codex',
  displayName: 'Codex',
  instructionFileName: 'AGENTS.md',
  signInCommand: 'codex login',
  readinessReasonLine(reason: GetResult['readiness_unavailable']): string | undefined {
    if (reason === undefined) return undefined
    switch (reason) {
      case 'executable_unavailable': return CODEX_READINESS_EXECUTABLE_UNAVAILABLE_LINE
      case 'version_unqualified': return CODEX_READINESS_VERSION_UNQUALIFIED_LINE
      case 'resume_goal': return CODEX_READINESS_RESUME_GOAL_LINE
      default: return CODEX_READINESS_UNKNOWN_LINE
    }
  },
  userSkillsSubdir: '.agents/skills',
  templateName: 'slack-channel-bot-codex',
  deliverySettings: false,
  supportsHandoffRestart: false,
  templates: [{ name: 'slack-channel-bot-codex' }],
  deliveryLaunchParams(_selection: AgentDeliverySelection): AgentDeliveryLaunchParams {
    return { template: this.templateName }
  },
  templatePermissions: { allowReply: false, deny: [] },
  spawnEnvironment: { managedChannel: false, promptSuggestionsOff: false, autoUpdaterOff: false, feedbackSurveyOff: false },
  readsDisableAskUserAtSpawn: true,
  prepareLaunchPromptText: selectDeveloperInstructionsText,
  buildLaunchOverrides(context: LaunchOverridesContext): LaunchOverrides {
    if (context.personaPromptText === undefined) throw new Error('Launch requires prepared persona prompt text')
    return {
      agent_args: buildCodexAgentArgs({ ...context, personaPromptText: context.personaPromptText }),
      extra_env: context.extraEnv,
      extraStartLabels: this.mcpUrlChangeStartsNewConversation
        ? [`${BOT_MCP_URL_LABEL_PREFIX}${botMcpUrlLabelValue(context.mcpUrl)}`] : [],
    }
  },
  maintenance: { retiredStopHookCleanup: false, memoryReadRule: false },
  mcpUrlChangeStartsNewConversation: true,
  instructionChangesRequireFreshConversation: true,
  recoversOwnMcpSession: true,
  mcpSessionIdentification: { kind: 'header', headerName: MCP_PERSONA_HEADER },
  deliveryTranscript: { parseRecord: parseCodexTranscriptRecord, canRefresh: false },
  agentFolder: {
    settingKey: 'codex_home', environmentKey: 'CODEX_HOME', defaultSubdir: '.codex',
    inheritTopLevel: false, pathRule: 'absolute-or-tilde', alwaysSetEnvironment: true,
  },
  modelRule,
  effortLevels: CODEX_EFFORT_LEVELS,
} as const satisfies AgentProfile

export const AGENT_PROFILES = { [CLAUDE_PROFILE.agent]: CLAUDE_PROFILE, [CODEX_PROFILE.agent]: CODEX_PROFILE } as const
export type SupportedAgent = keyof typeof AGENT_PROFILES
export const SUPPORTED_AGENTS: readonly SupportedAgent[] = Object.keys(AGENT_PROFILES) as SupportedAgent[]

/** Request identity methods, independent of any Bot's configured or Running Agent. */
export function sessionIdentificationMethods(): readonly AgentProfile['mcpSessionIdentification'][] {
  return Object.values(AGENT_PROFILES).map(profile => profile.mcpSessionIdentification)
}

type Profiles = typeof AGENT_PROFILES
export type AgentFolderSetting = Profiles[SupportedAgent]['agentFolder']['settingKey']
export type AgentOnlySetting = AgentFolderSetting | 'agent_delivery' | 'busy_send_timing'

/** Each registered Agent carries only its own accepted settings, even structurally. */
export type SupportedPersonaAgentFields = {
  [Agent in SupportedAgent]: {
    agent: Agent
    model?: string
    effort?: Profiles[Agent]['effortLevels'][number]
  } & Partial<Record<Profiles[Agent]['agentFolder']['settingKey'], string>>
    & Partial<Record<Exclude<AgentFolderSetting, Profiles[Agent]['agentFolder']['settingKey']>, never>>
    & (Profiles[Agent]['deliverySettings'] extends true
      ? { agent_delivery: AgentDelivery; busy_send_timing?: BusySendTiming }
      : { agent_delivery?: never; busy_send_timing?: never })
}[SupportedAgent]

/** One ownership table, in profile declaration order, derived from the descriptors. */
export const AGENT_FOLDER_SETTINGS = [...new Set(Object.values(AGENT_PROFILES).map(profile => profile.agentFolder.settingKey))]
  .map(settingKey => ({
    settingKey,
    applicableAgents: SUPPORTED_AGENTS.filter(agent => AGENT_PROFILES[agent].agentFolder.settingKey === settingKey),
  }))

export const AGENT_ONLY_SETTINGS = [
  ...AGENT_FOLDER_SETTINGS,
  ...(['agent_delivery', 'busy_send_timing'] as const).map(settingKey => ({
    settingKey,
    applicableAgents: SUPPORTED_AGENTS.filter(agent => AGENT_PROFILES[agent].deliverySettings),
  })),
]

export function agentOnlySettingReason(settingKey: AgentOnlySetting, applicableAgents: readonly SupportedAgent[]): string {
  return `${settingKey} applies only to agent ${applicableAgents.map(agent => JSON.stringify(agent)).join(', ')}.`
}

/** Agent applicability is a profile decision; consumers supply only the table entry and selected Agent. */
export function agentOnlySettingApplies(setting: (typeof AGENT_ONLY_SETTINGS)[number], agent: SupportedAgent): boolean {
  return setting.applicableAgents.includes(agent)
}

export function effortInvalidReason(agent: SupportedAgent): string {
  return `effort is invalid. Allowed values are: ${agentProfileFor(agent).effortLevels.join(', ')}.`
}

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

// --- Row Agent reading and comparison.

/** {@link compareRowAgent}: the row names the configured Agent. */
export const ROW_AGENT_MATCH = 'match'
/** {@link compareRowAgent}: the row names another Agent, supported or not (an identifiable Row Agent). */
export const ROW_AGENT_DIFFERENT = 'different'
/** {@link compareRowAgent}: the row's `agent` is absent, not a string or empty, so it names no Agent. */
export const ROW_AGENT_UNREADABLE = 'unreadable'

/**
 * A row's `agent` field as read: a non-empty string is identifiable, and
 * names a Supported Agent (`supportedAgent`, the registry's own name) or one
 * this release does not support (no name is kept, so unsupported row text is
 * never carried); anything else is unreadable. No Agent is ever substituted.
 */
export type RowAgentReading =
  | { readonly identifiable: true; readonly supportedAgent: SupportedAgent }
  | { readonly identifiable: true; readonly supportedAgent: undefined }
  | { readonly identifiable: false }

/** Read a row's raw `agent` value (`RowAgentReading`). Pure; never throws. */
export function readRowAgent(rowAgent: unknown): RowAgentReading {
  if (typeof rowAgent !== 'string' || rowAgent === '') return { identifiable: false }
  return isSupportedAgent(rowAgent)
    ? { identifiable: true, supportedAgent: agentProfileFor(rowAgent).agent }
    : { identifiable: true, supportedAgent: undefined }
}

/** Running-session identity never falls back to the configured Agent. */
export function supportedRowAgentOf(value: unknown): SupportedAgent | undefined {
  const reading = readRowAgent(value)
  return reading.identifiable ? reading.supportedAgent : undefined
}

export function agentProfileForRow(value: unknown): AgentProfile | undefined {
  const agent = supportedRowAgentOf(value)
  return agent === undefined ? undefined : agentProfileFor(agent)
}

/**
 * How a row's Agent compares with a Bot's configured Agent. `configuredAgent`
 * is the registry's name for the configured Agent. A different row carries
 * `rowAgent` only when it names a Supported Agent; an identifiable but
 * unsupported one is marked `unsupported` and carries no name.
 */
export type RowAgentComparison =
  | { readonly kind: typeof ROW_AGENT_MATCH; readonly configuredAgent: SupportedAgent }
  | { readonly kind: typeof ROW_AGENT_DIFFERENT; readonly configuredAgent: SupportedAgent; readonly rowAgent: SupportedAgent; readonly unsupported: false }
  | { readonly kind: typeof ROW_AGENT_DIFFERENT; readonly configuredAgent: SupportedAgent; readonly rowAgent: undefined; readonly unsupported: true }
  | { readonly kind: typeof ROW_AGENT_UNREADABLE; readonly configuredAgent: SupportedAgent }

/**
 * Compare a row's raw `agent` value with the Bot's configured Agent: the
 * one place a Row Agent's membership and equality are decided. An
 * identifiable Row Agent equal to the configured one matches; any other
 * identifiable one differs, supported or not; an absent, non-string or empty
 * value is unreadable. Never infers an Agent from anything else. Pure;
 * never throws for a Supported Agent.
 */
export function compareRowAgent(rowAgent: unknown, configuredAgent: SupportedAgent): RowAgentComparison {
  const configured = agentProfileFor(configuredAgent).agent
  const reading = readRowAgent(rowAgent)
  if (!reading.identifiable) return { kind: ROW_AGENT_UNREADABLE, configuredAgent: configured }
  if (reading.supportedAgent === undefined) {
    return { kind: ROW_AGENT_DIFFERENT, configuredAgent: configured, rowAgent: undefined, unsupported: true }
  }
  if (reading.supportedAgent === configured) return { kind: ROW_AGENT_MATCH, configuredAgent: configured }
  return { kind: ROW_AGENT_DIFFERENT, configuredAgent: configured, rowAgent: reading.supportedAgent, unsupported: false }
}

/**
 * Whether two Row Agent comparisons give the same reading: the same kind
 * against the same configured Agent and, for two different ones, the same
 * validated Row Agent (two unsupported ones read alike, since neither keeps
 * a name). Pure; never throws.
 */
export function sameRowAgentComparison(a: RowAgentComparison, b: RowAgentComparison): boolean {
  if (a.kind !== b.kind || a.configuredAgent !== b.configuredAgent) return false
  return a.kind !== ROW_AGENT_DIFFERENT || b.kind !== ROW_AGENT_DIFFERENT || a.rowAgent === b.rowAgent
}

// --- Profile-owned receipt schemas.
const object = (v: unknown): Record<string, any> | undefined => typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, any> : undefined
function textBlocks(value: unknown, type: string): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  const blocks = value.filter(b => object(b)?.type === type && typeof b.text === 'string')
  return blocks.length ? blocks.map(b => b.text).join('') : undefined
}

function parseCodexTranscriptRecord(value: unknown): DeliveryTranscriptRecord {
  const e = object(value); if (!e) return { kind: 'other' }
  const uuid = typeof e.uuid === 'string' ? e.uuid : undefined
  const p = object(e.payload)
  if (e.type === 'response_item' && p?.type === 'message' && p.role === 'user') return { kind: 'take-in', text: textBlocks(p.content, 'input_text'), uuid }
  return { kind: 'other' }
}

function parseClaudeTranscriptRecord(value: unknown): DeliveryTranscriptRecord {
  const e = object(value); if (!e) return { kind: 'other' }
  const uuid = typeof e.uuid === 'string' ? e.uuid : undefined
  if (e.isSidechain === true || (e.origin !== undefined && e.origin?.kind !== 'human')) return { kind: 'other' }
  if (e.type === 'user' && !e.isMeta) return { kind: 'take-in', text: textBlocks(e.message?.content, 'text'), uuid }
  if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && (e.attachment.origin === undefined || e.attachment.origin?.kind === 'human')) return { kind: 'take-in', text: textBlocks(e.attachment.prompt, 'text'), uuid }
  return { kind: 'other' }
}
