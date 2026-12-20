/** Shared strict/open configuration builders. Paths stay below the caller-owned temporary root. */
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  DEFAULT_AGENT_DIRECTOR_POLL_INTERVAL_MS,
  DEFAULT_ACK_REACTION,
  DEFAULT_QUEUED_ACK_REACTION,
  DEFAULT_REPLY_CHUNK_LIMIT,
  DEFAULT_REPLY_CHUNK_MODE,
  DM_DESTINATION,
  PERSONA_OWN_SETTING_KEYS,
  isSupportedPersona,
  parsePersonaConfigBytes,
  type ConfiguredPersona,
  type RefusedPersona,
  type ChannelEntry,
  type Persona,
  type PersonaConfig,
  type PersonaConfigInput,
  type PersonaInput,
} from '../../src/config.ts'
import { personaKey } from '../../src/persona-identity.ts'


const DEFAULT_NAME = 'test_bot'


const DEFAULT_CHANNEL_ID = 'C0TEST001'


const CONFIG_FILE_NAME = 'config.json'


function defaultPersonaPaths(name: unknown, baseDir: string): { credentials_file: string; working_directory: string } {
  const dir = join(baseDir, 'personas', personaKey(String(name)))
  return { credentials_file: join(dir, 'credentials.json'), working_directory: join(dir, 'work') }
}


export function makePersona(overrides: Partial<PersonaInput> = {}, baseDir: string = tmpdir()): PersonaInput {
  const name = overrides.name ?? DEFAULT_NAME
  return {
    name,
    agent_delivery: 'busy_send',
    ...defaultPersonaPaths(name, baseDir),
    channels: [{ id: DEFAULT_CHANNEL_ID, delivery: 'all' }],
    dm: { enabled: false },
    permission_prompts: DEFAULT_CHANNEL_ID,
    ...overrides,
  }
}


export function makePersonaConfigInput(
  overrides: Partial<PersonaConfigInput> = {},
  baseDir: string = tmpdir(),
): PersonaConfigInput {
  const persona = makePersona({}, baseDir)
  return { personas: [persona], ...overrides }
}


export type SupportedPersonaConfig = Omit<PersonaConfig, 'personas'> & { personas: Persona[] }

/** Fail at the fixture boundary when a test expecting a running Bot forgot its declaration. */
export function requireSupportedPersona(persona: ConfiguredPersona | undefined): Persona {
  if (!persona || !isSupportedPersona(persona)) throw new Error('fixture requires a supported persona')
  return persona
}

/** File-form entry: drop resolved metadata and keep only own prompt and reaction values.
 * The caller keeps the configuration's top-level defaults alongside it. */
export function personaInputOf(persona: Persona): PersonaInput {
  const { key, index, agentStatus, refusal, own_settings, ...input } = persona
  for (const setting of PERSONA_OWN_SETTING_KEYS) {
    if (!own_settings[setting]) delete input[setting]
  }
  return input
}

/** Deliberate refusal fixtures go through the real parser, including its safe diagnostic. */
export function refusedPersona(persona: Persona, declaration: 'missing' | 'invalid' = 'missing'): RefusedPersona {
  const { index, own_settings } = persona
  const { agent_delivery, ...raw } = personaInputOf(persona)
  const config = parsePersonaConfigBytes(JSON.stringify({
    ...Object.fromEntries(PERSONA_OWN_SETTING_KEYS.filter(key => !own_settings[key]).map(key => [key, persona[key]])),
    personas: [{
      ...raw,
      ...(declaration === 'invalid' ? { agent_delivery: null } : {}),
    }],
  }), 'refused fixture', persona.working_directory)
  const parsed = config.personas[0]!
  if (isSupportedPersona(parsed)) throw new Error('fixture requires a refused persona')
  return { ...parsed, index }
}

export function makePersonaConfig(overrides?: Partial<SupportedPersonaConfig>, baseDir?: string): SupportedPersonaConfig
export function makePersonaConfig(overrides: Partial<PersonaConfig>, baseDir?: string): PersonaConfig
export function makePersonaConfig(overrides: Partial<PersonaConfig> = {}, baseDir: string = tmpdir()): PersonaConfig {
  const input = makePersona({}, baseDir)
  const promptMode = overrides.system_prompt_mode ?? 'append'
  const persona: Persona = {
    agentStatus: 'supported',
    agent_delivery: input.agent_delivery,
    index: 0,
    name: input.name,
    key: personaKey(input.name),
    credentials_file: input.credentials_file,
    working_directory: input.working_directory,
    channels: input.channels ?? [],
    permission_prompts: input.permission_prompts,
    dm: { enabled: false },
    stop_hook_bootstrap: true,
    reaction_notices: true,
    ...(overrides.append_system_prompt_file !== undefined ? { append_system_prompt_file: overrides.append_system_prompt_file } : {}),
    system_prompt_mode: promptMode,
    queued_ack_reaction: overrides.queued_ack_reaction ?? DEFAULT_QUEUED_ACK_REACTION,
    ack_reaction: overrides.ack_reaction ?? DEFAULT_ACK_REACTION,
    own_settings: { append_system_prompt_file: false, system_prompt_mode: false, queued_ack_reaction: false, ack_reaction: false },
  }
  return {
    personas: [persona],
    bind: '127.0.0.1',
    port: 3100,
    session_restart_delay: 60,
    messages_waiting_grace_period: 120,
    health_check_interval: 120,
    exit_timeout: 120,
    stop_timeout: 30,
    mcp_config_path: join(baseDir, 'slack-mcp.json'),
    cozempic_prescription: 'standard',
    fresh_system_prompt: true,
    resume_enabled: true,
    stop_hook_bootstrap: true,
    agent_director_poll_interval_ms: DEFAULT_AGENT_DIRECTOR_POLL_INTERVAL_MS,
    agent_director_call_timeout_ms: DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
    cron_table_path: join(baseDir, 'crontab'),
    cron_log_path: join(baseDir, 'cron.log'),
    queued_ack_reaction: DEFAULT_QUEUED_ACK_REACTION,
    ack_reaction: DEFAULT_ACK_REACTION,
    reply_chunk_limit: DEFAULT_REPLY_CHUNK_LIMIT,
    reply_chunk_mode: DEFAULT_REPLY_CHUNK_MODE,
    channel_mode: 'strict',
    ...overrides,
    system_prompt_mode: promptMode,
  }
}


export type PersonaSpec = Partial<Omit<Persona, 'index'>>


export function makeMultiPersonaConfig(
  specs: PersonaSpec[],
  baseDir: string,
  overrides: Partial<Omit<PersonaConfig, 'personas'>> = {},
): SupportedPersonaConfig {
  const base = makePersonaConfig(overrides, baseDir)
  const personas: Persona[] = specs.map((spec, index) => {
    const name = spec.name ?? `${DEFAULT_NAME}_${index + 1}`
    const channels = spec.channels ?? [{ id: `C0TEST${String(index + 1).padStart(3, '0')}`, delivery: 'all' as const }]
    const permissionPrompts = 'permission_prompts' in spec ? spec.permission_prompts! : (channels[0]?.id ?? DM_DESTINATION)
    const claudeConfigDir = 'claude_config_dir' in spec ? spec.claude_config_dir : base.claude_config_dir
    const persona: Persona = {
      agentStatus: 'supported',
      agent_delivery: 'busy_send',
      index,
      name,
      key: personaKey(name),
      ...defaultPersonaPaths(name, baseDir),
      channels,
      permission_prompts: permissionPrompts,
      dm: { enabled: false },
      stop_hook_bootstrap: base.stop_hook_bootstrap,
      reaction_notices: true,
      ...spec,
      append_system_prompt_file: spec.append_system_prompt_file ?? base.append_system_prompt_file,
      system_prompt_mode: spec.system_prompt_mode ?? base.system_prompt_mode,
      queued_ack_reaction: spec.queued_ack_reaction ?? base.queued_ack_reaction ?? DEFAULT_QUEUED_ACK_REACTION,
      ack_reaction: spec.ack_reaction ?? base.ack_reaction ?? DEFAULT_ACK_REACTION,
      own_settings: spec.own_settings ?? {
        append_system_prompt_file: spec.append_system_prompt_file !== undefined,
        system_prompt_mode: spec.system_prompt_mode !== undefined,
        queued_ack_reaction: spec.queued_ack_reaction !== undefined,
        ack_reaction: spec.ack_reaction !== undefined,
      },
    }
    if (claudeConfigDir !== undefined) persona.claude_config_dir = claudeConfigDir
    else delete persona.claude_config_dir
    if (persona.append_system_prompt_file === undefined) delete persona.append_system_prompt_file
    return persona
  })
  for (const field of ['name', 'key'] as const) {
    const seen = new Set<string>()
    for (const p of personas) {
      if (seen.has(p[field])) throw new Error(`makeMultiPersonaConfig: duplicate persona ${field} ${JSON.stringify(p[field])}`)
      seen.add(p[field])
    }
  }
  return { ...base, personas }
}


export function makeStandInPersonaConfig(
  personas: Record<string, PersonaSpec>,
  baseDir: string,
  overrides: Partial<Omit<PersonaConfig, 'personas'>> = {},
): SupportedPersonaConfig {
  return makeMultiPersonaConfig(
    Object.entries(personas).map(([key, spec]): PersonaSpec => {
      // Launch fixtures use lowercase keys. Keep their Slack channel IDs
      // uppercase, including for legacy callers that supply the ID as the key.
      const id = key.toUpperCase()
      return {
        name: key,
        key,
        channels: [{ id, delivery: 'all' }], permission_prompts: id,
        ...spec,
      }
    }),
    baseDir,
    overrides,
  )
}


export function writeConfigFile(dir: string, input: unknown): string {
  const path = join(dir, CONFIG_FILE_NAME)
  writeFileSync(path, JSON.stringify(input, null, 2), 'utf-8')
  return path
}
