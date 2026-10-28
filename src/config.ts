/**
 * config.ts — The persona configuration loader and validator for the Slack
 * Channel Router.
 *
 * The loader (`loadPersonaConfig` / `resolvePersonaConfig`) reads the persona
 * shape of a `personas` array plus the server-wide settings
 * It rejects the pre-persona shape before any other check
 * with the conversion message and never writes or converts
 * the file. Errors name the setting and the rule and never echo a rejected
 * value, and name an unknown key only when it is a plain setting name
 * (`describeUnknownKeys`), so a pasted token never reaches an error
 *
 *
 * The server-wide switch `allow_invited_channels` picks the channel mode of
 * every persona (`channelModeOf`): declarative mode (absent or
 * `false`) reads each persona's `channels` and top-level
 * `permission_prompts`; fungible mode (`true`) reads its `invited` section
 * instead. A configuration's entries are validated by the mode its own
 * switch picks, and the section not in force is never parsed.
 *
 * The configuration file is `config.json` in the state directory, at the path
 * `resolveServerConfigPath` returns. Which configuration a
 * start runs (the last-applied record or this file) is decided by the reload
 * controller (`src/reload.ts`), which validates the bytes it read through
 * `parsePersonaConfigBytes`; a record is validated in record mode, where a
 * real-path collision is left to the bring-up.
 *
 * Pure functions (expandTilde, resolvePersonaConfig, parsePersonaConfigBytes,
 * resolveRealPath, resolveRealPathStrict) are side-effect-free and importable
 * by tests without performing any I/O; importing this module
 * touches no file and reads no environment variable. resolvePersonaConfig,
 * resolveRealPath and resolveRealPathStrict resolve real paths but never open, read, create or write a file. The I/O wrapper (loadPersonaConfig) reads the JSON file once and
 * delegates to them.
 *
 * SPDX-License-Identifier: MIT
 */

import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { basename, dirname, isAbsolute, join, resolve } from 'path'

import { jsonSyntaxErrorOffset, positionAt } from './json-position.ts'
import {
  expandTilde as expandTildeWith,
  personaKey,
  personaTmuxSessionName,
  renderPersonaRef,
} from './persona-identity.ts'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The environment variable that overrides the server's state directory. */
export const STATE_DIR_ENV = 'SLACK_STATE_DIR'

/** The configuration file's name inside the state directory. */
export const CONFIG_FILE_NAME = 'config.json'

/**
 * The XDG Base Directory variable naming the user's configuration directory
 * (`~/.config` when unset). The default state directory, and with it the
 * default crontable, sits under it.
 */
export const XDG_CONFIG_HOME_ENV = 'XDG_CONFIG_HOME'

/**
 * CSCB's own directory under the XDG configuration directory: the default state directory. Named after the package; releases 0.14.0 and 0.15.0 used `cscb`, an acronym that could clash with another
 * app (`LEGACY_XDG_DIR_NAME` in `state-dir-migration.ts`).
 */
export const CSCB_XDG_DIR_NAME = 'claude-slack-channel-bots'

/** The crontable's file name, in its default directory and beside `config.json` alike. */
export const CRON_TABLE_FILE_NAME = 'crontab'

/** The cron log's file name beside `config.json` (`cron_log_path`'s default). */
export const CRON_LOG_FILE_NAME = 'cron.log'

export const MCP_SERVER_NAME = 'slack-channel-router'
export const ALLOWED_PRESCRIPTIONS = ['gentle', 'standard', 'aggressive']
export const ALLOWED_SYSTEM_PROMPT_MODES = ['append', 'none']

/** Default agent-director poll interval, milliseconds. */
export const DEFAULT_AGENT_DIRECTOR_POLL_INTERVAL_MS = 1000

/** Inclusive lower bound on agent_director_poll_interval_ms. */
export const MIN_AGENT_DIRECTOR_POLL_INTERVAL_MS = 200

/** Inclusive upper bound on agent_director_poll_interval_ms. */
export const MAX_AGENT_DIRECTOR_POLL_INTERVAL_MS = 3_600_000

/**
 * Default agent-director call timeout, milliseconds: the
 * `callTimeoutMs` of every agent-director client CSCB builds for persona calls.
 */
export const DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS = 60_000

/** Inclusive lower bound on agent_director_call_timeout_ms. */
export const MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS = 1000

/** Inclusive upper bound on agent_director_call_timeout_ms. */
export const MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS = 3_600_000

/**
 * The top-level key of the test-only timer override block. It is not
 * one of `PERSONA_TOP_LEVEL_KEYS` (it is an undocumented test hook, off by
 * default), but the loader accepts it. See `src/test-timer-overrides.ts`.
 */
export const TEST_TIMER_OVERRIDES_KEY = 'test_timer_overrides'
export const TEST_MCP_DROP_ENDPOINT_KEY = 'test_mcp_drop_endpoint'

/** The keys of the test-only timer override block, each optional; milliseconds when the name ends `_ms`, seconds when it ends `_s`. */
export const TEST_TIMER_OVERRIDE_KEYS = [
  'latch_recheck_interval_ms',
  'ad_version_recheck_interval_ms',
  'dialog_ready_timeout_ms',
  'delivery_stuck_after_ms',
  'unavailable_retry_base_s',
  'unavailable_retry_ceiling_s',
] as const

/** A key of the test-only timer override block. */
export type TestTimerOverrideKey = (typeof TEST_TIMER_OVERRIDE_KEYS)[number]

/** The test-only timer override block as written and as validated: every key optional. */
export type TestTimerOverrides = { [K in TestTimerOverrideKey]?: number }

/** Inclusive upper bound on a test timer override given in milliseconds (one hour). */
export const MAX_TEST_TIMER_OVERRIDE_MS = 3_600_000

/** Inclusive upper bound on a test timer override given in seconds (one hour). */
export const MAX_TEST_TIMER_OVERRIDE_S = 3600

/**
 * The top-level keys of the pre-persona shape that the loader rejects with
 * the conversion message before any other check, in the order
 * they are looked for.
 */
export const PRE_PERSONA_KEYS = ['routes', 'default_route', 'default_dm_session'] as const

/**
 * Server-wide top-level keys: the settings the
 * persona shape kept from the pre-persona shape, and `allow_invited_channels`,
 * the switch that picks the channel mode for every persona.
 */
const SHARED_TOP_LEVEL_KEYS = [
  'bind',
  'port',
  'session_restart_delay',
  'health_check_interval',
  'exit_timeout',
  'stop_timeout',
  'mcp_config_path',
  'append_system_prompt_file',
  'cozempic_prescription',
  'system_prompt_mode',
  'fresh_system_prompt',
  'message_archive_db',
  'claude_config_dir',
  'resume_enabled',
  'agent_director_poll_interval_ms',
  'agent_director_call_timeout_ms',
  'stop_hook_bootstrap',
  'cron_table_path',
  'cron_log_path',
  'cron_log_max_bytes',
  'allow_invited_channels',
] as const

/**
 * The server-wide settings that hold a path, in the order of the top-level
 * keys: the ones `resolveServerPaths` expands, and the ones a reload compares
 * by real path.
 */
export const SERVER_PATH_SETTINGS = [
  'mcp_config_path',
  'append_system_prompt_file',
  'message_archive_db',
  'claude_config_dir',
  'cron_table_path',
  'cron_log_path',
] as const

/** A server-wide setting that holds a path. */
export type ServerPathSetting = (typeof SERVER_PATH_SETTINGS)[number]

/**
 * The pre-rename name of `agent_director_poll_interval_ms`: rejected with a
 * message naming the new name, never accepted as an alias.
 */
const RENAMED_POLL_INTERVAL_KEY = 'claude_director_poll_interval_ms'

// ---------------------------------------------------------------------------
// Persona schema constants
// ---------------------------------------------------------------------------

/** Default `reply_chunk_limit`: today's reply-tool default. */
export const DEFAULT_REPLY_CHUNK_LIMIT = 4000

export const DEFAULT_QUEUED_ACK_REACTION = 'beehive'
export const DEFAULT_ACK_REACTION = 'spinthinking'

/** Allowed `reply_chunk_mode` values. */
export const REPLY_CHUNK_MODES = ['length', 'newline'] as const

/** Default `reply_chunk_mode`: today's reply-tool default. */
export const DEFAULT_REPLY_CHUNK_MODE: ReplyChunkMode = 'newline'

/** Top-level keys that only the persona shape accepts. */
const PERSONA_ONLY_SERVER_KEYS = ['queued_ack_reaction', 'ack_reaction', 'reply_chunk_limit', 'reply_chunk_mode'] as const

/**
 * Every top-level key the persona shape accepts:
 * `personas`, the shared server-wide keys and the persona-only ones.
 */
export const PERSONA_TOP_LEVEL_KEYS: readonly string[] = [
  'personas',
  ...SHARED_TOP_LEVEL_KEYS,
  ...PERSONA_ONLY_SERVER_KEYS,
]

/**
 * Keys allowed in a persona entry. `invited` is
 * a known key in both channel modes, as `channels` and `permission_prompts`
 * are; which of them is read depends on the mode (`channelModeOf`).
 */
export const PERSONA_ENTRY_KEYS: readonly (keyof PersonaInput)[] = [
  'name',
  'credentials_file',
  'working_directory',
  'channels',
  'dm',
  'permission_prompts',
  'invited',
  'claude_config_dir',
  'stop_hook_bootstrap',
  'append_system_prompt_file',
  'system_prompt_mode',
  'queued_ack_reaction',
  'ack_reaction',
]

/**
 * The persona-entry keys that fall back to a top-level default and whose
 * origin the resolved `Persona` records in `own_settings`: own when the
 * persona's entry sets the key (whatever the value, one equal to the
 * top-level value included), else inherited. In check order.
 * `claude_config_dir` and `stop_hook_bootstrap` also inherit a top-level
 * value but are not recorded here.
 */
export const PERSONA_OWN_SETTING_KEYS = [
  'append_system_prompt_file',
  'system_prompt_mode',
  'queued_ack_reaction',
  'ack_reaction',
] as const

/** A persona-entry key whose own-or-inherited origin `Persona.own_settings` records. */
export type PersonaOwnSettingKey = (typeof PERSONA_OWN_SETTING_KEYS)[number]

/** The persona-entry acknowledgement reaction keys. */
type PersonaReactionKey = Extract<PersonaOwnSettingKey, 'queued_ack_reaction' | 'ack_reaction'>

/** Keys allowed in a persona's `dm` object. */
export const PERSONA_DM_KEYS: readonly (keyof PersonaDmInput)[] = ['enabled', 'contact']

/**
 * Keys allowed in a persona's `invited` object, the fungible section
 * Read only in fungible mode.
 */
export const PERSONA_INVITED_KEYS: readonly (keyof PersonaInvitedInput)[] = ['permission_prompts']

/**
 * The two channel modes, picked for every persona by the
 * `allow_invited_channels` switch: `declarative` when it is absent or
 * `false` (each persona serves its listed `channels`, with its top-level
 * `permission_prompts` as its destination), `fungible` when it is `true`
 * (each persona's `invited` section is in force).
 */
export const CHANNEL_MODES = ['declarative', 'fungible'] as const

/** A channel mode. Read through `channelModeOf`. */
export type ChannelMode = (typeof CHANNEL_MODES)[number]

/** Keys allowed in a channel entry; both are required. */
export const CHANNEL_ENTRY_KEYS: readonly (keyof ChannelEntryInput)[] = ['id', 'delivery']

/** Allowed channel `delivery` values. */
export const DELIVERY_MODES = ['all', 'mentions'] as const

/** The `permission_prompts` value that sends prompts and notices by DM to `dm.contact`. */
export const DM_DESTINATION = 'dm'

/** Channel IDs in channel entries and `permission_prompts`. */
export const CHANNEL_ID_RE = /^[CG][A-Z0-9]+$/

/** `dm.contact` Slack user IDs. */
export const DM_CONTACT_RE = /^[UW][A-Z0-9]+$/

/** Prefix of every error the persona loader's validation raises. */
const PERSONA_ERROR_PREFIX = 'Persona config validation error: '

/**
 * The conversion message for a pre-persona key found in a
 * configuration: names the key and says the configuration must be rewritten
 * as personas, and that nothing is converted automatically.
 */
export function prePersonaConversionMessage(key: string): string {
  return (
    `${JSON.stringify(key)} belongs to the pre-persona configuration shape, which is no longer accepted. ` +
    'The configuration must be converted to personas: rewrite it by hand as a "personas" array. ' +
    'Nothing is converted automatically and the file has not been changed.'
  )
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Server-wide settings as parsed from disk. All fields may be
 * absent.
 */
export interface ServerSettingsInput {
  bind?: string
  port?: number
  session_restart_delay?: number
  health_check_interval?: number
  exit_timeout?: number
  stop_timeout?: number
  mcp_config_path?: string
  append_system_prompt_file?: string
  cozempic_prescription?: string
  system_prompt_mode?: string
  /**
   * Whether bots launch with `--system-prompt-snapshot off`, so a resumed or
   * restarted bot reloads the current system prompt file and `CLAUDE.md`
   * Absent means `true`; must be a boolean. Server-wide only: a
   * persona entry cannot set it. A change takes effect at the next start.
   */
  fresh_system_prompt?: boolean
  /** Optional path to a SQLite DB where every inbound Slack message will be archived. */
  message_archive_db?: string
  /**
   * Top-level Claude on-disk config directory for personas that do not
   * specify their own `claude_config_dir`. When set, managed sessions launch
   * with `CLAUDE_CONFIG_DIR=<path>`. When omitted, Claude's own default
   * applies. `~` is expanded and the path is resolved to absolute.
   */
  claude_config_dir?: string
  /**
   * When false, disables --resume on startup so bots always launch fresh.
   * Defaults to true. Set to false to work around `--resume` regressions
   * (e.g. Claude Code v2.1.120 "sandbox required but unavailable").
   */
  resume_enabled?: boolean
  /**
   * Legacy name for the AD-state reply reminder opt-out. Defaults to true when
   * absent at the top level. A persona entry may override it; a persona that
   * does not inherits this value (`Persona.stop_hook_bootstrap`).
   */
  stop_hook_bootstrap?: boolean
  /**
   * Poll interval (ms) for the permission-relay tick. Must be a
   * positive integer in the closed range [200, 3_600_000]; defaults to 1000.
   * Replaces the old `claude_director_poll_interval_ms` field — the old name
   * is rejected explicitly at startup.
   */
  agent_director_poll_interval_ms?: number
  /**
   * Timeout (ms) of each agent-director call CSCB makes for a persona
   * the `callTimeoutMs` of the server's and the CLI's
   * persona clients. Must be a positive integer in the closed range
   * [1000, 3_600_000]; defaults to 60000. Server-wide only: a persona entry
   * cannot set it.
   */
  agent_director_call_timeout_ms?: number
  /**
   * Path to the cscb_cron crontable file (PD-5). Optional: when omitted,
   * defaults to `resolveDefaultCronTablePath`: with
   * `SLACK_STATE_DIR` unset, `$XDG_CONFIG_HOME/claude-slack-channel-bots/crontab`
   * (`~/.config/claude-slack-channel-bots/crontab`), outside `~/.claude`; with it set,
   * `<config dir>/crontab`, where `<config dir>` is the directory of the
   * config file actually loaded. `~` is expanded and the path resolved to
   * absolute. Config carries only this pointer, never schedules.
   */
  cron_table_path?: string
  /**
   * Path to the cscb_cron log file (PD-5). Optional: when omitted,
   * defaults to `<config dir>/cron.log`. `~` is expanded and the path resolved
   * to absolute.
   */
  cron_log_path?: string
  /**
   * Maximum size in bytes of the cron log before pruning (PD-5). Optional
   * with NO default: absent means pruning is disabled. When set, must be a
   * positive integer (finite, integer, >= 1) — no upper bound.
   */
  cron_log_max_bytes?: number
  /**
   * The channel-mode switch: `true` turns fungible mode on for
   * every persona; absent or `false` is declarative mode. Must be a boolean.
   */
  allow_invited_channels?: boolean
}

/**
 * Validated, fully-resolved server-wide settings with all defaults applied
 *
 */
export interface ServerSettings {
  bind: string
  port: number
  session_restart_delay: number
  health_check_interval: number
  exit_timeout: number
  stop_timeout: number
  mcp_config_path: string
  append_system_prompt_file?: string
  cozempic_prescription: string
  system_prompt_mode: string
  /**
   * Whether bots launch with `--system-prompt-snapshot off`.
   * Defaults to true when absent; read by the template builder.
   */
  fresh_system_prompt: boolean
  /** Absolute path to SQLite archive DB. Undefined disables the feature. */
  message_archive_db?: string
  claude_config_dir?: string
  /** When false, --resume is skipped on startup and bots always launch fresh. Defaults to true. */
  resume_enabled: boolean
  /**
   * Resolved reply reminder flag (the legacy setting name is retained). Defaults to true
   * when absent at the top level. The effective value for a persona is
   * `Persona.stop_hook_bootstrap`: its own value, else this one.
   */
  stop_hook_bootstrap: boolean
  /** Poll interval (ms) for the permission-relay tick. */
  agent_director_poll_interval_ms: number
  /** Timeout (ms) of each agent-director persona call. */
  agent_director_call_timeout_ms: number
  /**
   * Absolute path to the cscb_cron crontable file (PD-5). Always present:
   * defaults to `resolveDefaultCronTablePath` when omitted from input.
   */
  cron_table_path: string
  /**
   * Absolute path to the cscb_cron log file (PD-5). Always present:
   * defaults to `<config dir>/cron.log` when omitted from input.
   */
  cron_log_path: string
  /**
   * Maximum size in bytes of the cron log before pruning (PD-5). Optional
   * with no default: undefined means pruning is disabled.
   */
  cron_log_max_bytes?: number
  /**
   * The channel-mode switch. Defaults to false (declarative
   * mode); absent and `false` resolve alike. Read through `channelModeOf`.
   */
  allow_invited_channels: boolean
  /**
   * Test-only timer overrides: present only when the file has the
   * block. Read once at server start (`installTestTimerOverrides`); a
   * reload never applies a change of it live.
   */
  test_timer_overrides?: TestTimerOverrides
  /** test-only, captured at startup and never applied by reload. */
  test_mcp_drop_endpoint?: boolean
}

// ---------------------------------------------------------------------------
// Persona configuration types
// ---------------------------------------------------------------------------

/** Channel `delivery`: `all` delivers every message, `mentions` only those that mention the persona. */
export type DeliveryMode = (typeof DELIVERY_MODES)[number]

/** How a long reply is split into chunks. */
export type ReplyChunkMode = (typeof REPLY_CHUNK_MODES)[number]

/** A channel entry as written in the file. Both keys are required. */
export interface ChannelEntryInput {
  /** Slack channel ID matching `CHANNEL_ID_RE`. */
  id: string
  delivery: DeliveryMode
}

/** A persona's acknowledgement reaction: an emoji name, or `false` for Off. */
export type PersonaReaction = string | false

/** A persona's `dm` object as written in the file. */
export interface PersonaDmInput {
  /** The DMs switch. Defaults to false. */
  enabled?: boolean
  /** Slack user ID (`DM_CONTACT_RE`) that receives prompts and notices when the persona's destination is `dm`. */
  contact?: string
}

/** A persona's `invited` object as written in the file: the fungible section. */
export interface PersonaInvitedInput {
  /**
   * The persona's destination in fungible mode: `dm` or a Slack channel ID
   * (`CHANNEL_ID_RE`). Defaults to `dm`.
   */
  permission_prompts?: string
}

/** A persona entry as written in the file. */
export interface PersonaInput {
  /** Persona identity: a non-empty string with no format rule. */
  name: string
  /** Path to the persona's credentials file: absolute, `~` or `~/…`. */
  credentials_file: string
  /** The instance's working directory: absolute, `~` or `~/…`. */
  working_directory: string
  /** Declarative mode: channels the persona is in. Defaults to none. Not read in fungible mode. */
  channels?: ChannelEntryInput[]
  dm?: PersonaDmInput
  /**
   * Declarative mode: destination of prompts and notices, `dm` or one of the
   * persona's channel IDs; required in declarative mode. Not read in fungible
   * mode.
   */
  permission_prompts?: string
  /** Fungible mode: the fungible section. Not read in declarative mode. */
  invited?: PersonaInvitedInput
  /** Per-persona Claude config dir: absolute, `~` or `~/…`. Defaults to the top-level value. */
  claude_config_dir?: string
  /** Per-persona reply reminder flag (legacy setting name). Defaults to the top-level value. */
  stop_hook_bootstrap?: boolean
  /**
   * The persona's own Operator Prompt File, replacing the server-wide one for
   * this persona. Any string; `~` is expanded and the path made absolute as
   * for the top-level key. Defaults to the top-level value.
   */
  append_system_prompt_file?: string
  /** The persona's own system prompt mode, `append` or `none`. Defaults to the top-level value. */
  system_prompt_mode?: string
  /**
   * The persona's own emoji for durably queued Slack messages; `false` turns
   * the reaction off for this persona. Defaults to the top-level value.
   */
  queued_ack_reaction?: PersonaReaction
  /**
   * The persona's own emoji for receipt-confirmed delivery; `false` turns the
   * reaction off for this persona. Defaults to the top-level value.
   */
  ack_reaction?: PersonaReaction
}

/** The persona configuration file as parsed from disk. */
export interface PersonaConfigInput extends ServerSettingsInput {
  /** Required; may be empty. */
  personas: PersonaInput[]
  /** Emoji for durably queued Slack messages. Defaults to `beehive`. */
  queued_ack_reaction?: string
  /** Emoji for receipt-confirmed delivery. Defaults to `spinthinking`. */
  ack_reaction?: string
  /** Largest reply chunk, in characters. Positive integer; defaults to 4000. */
  reply_chunk_limit?: number
  /** How replies are split. Defaults to `newline`. */
  reply_chunk_mode?: ReplyChunkMode
}

/** A resolved channel entry. */
export interface ChannelEntry {
  id: string
  delivery: DeliveryMode
}

/** A resolved `dm` object. */
export interface PersonaDm {
  enabled: boolean
  contact?: string
}

/**
 * The JSON values of a persona entry's `channels`, `permission_prompts` and
 * `invited` as written, each undefined when absent. Never
 * validated or resolved: only the reload plan reads them, to tell whether a
 * section changed.
 */
export interface PersonaSections {
  channels: unknown
  permission_prompts: unknown
  invited: unknown
}

/** A resolved persona with defaults applied and settings inherited. */
export interface Persona {
  /** Position of the entry in the file's `personas` array, for `personas[i]` in diagnostics. */
  index: number
  name: string
  /** Persona key derived from `name`. */
  key: string
  /** Absolute, tilde-expanded path. Not checked for existence at load time. */
  credentials_file: string
  /** Absolute, tilde-expanded path. Not checked for existence at load time. */
  working_directory: string
  /** Declarative mode: empty when the file lists none. Fungible mode: always empty, never parsed. */
  channels: ChannelEntry[]
  dm: PersonaDm
  /**
   * Declarative mode: `dm` or one of `channels`' IDs. Fungible mode:
   * undefined, never parsed. Read for a destination only through the one
   * destination rule (`personaDestinationOf`).
   */
  permission_prompts: string | undefined
  /**
   * Fungible mode: the resolved `invited.permission_prompts`, `dm` when it is
   * absent. Declarative mode: undefined. Read for a
   * destination only through the one destination rule.
   */
  fungible_destination: string | undefined
  /** The three section keys as written, in both modes; read only by the reload plan. */
  sections: PersonaSections
  /**
   * Effective Claude config dir: the per-persona value, else the top-level
   * value, else absent (Claude's own default applies). Absolute.
   */
  claude_config_dir?: string
  /** Effective reply reminder flag: the per-persona value, else the top-level value. */
  stop_hook_bootstrap: boolean
  /**
   * Effective Operator Prompt File: the per-persona value, else the top-level
   * value, else absent. Absolute.
   */
  append_system_prompt_file?: string
  /** Effective system prompt mode: the per-persona value, else the top-level value. */
  system_prompt_mode: string
  /** Effective queued reaction: the per-persona value (an emoji name or Off), else the top-level value. */
  queued_ack_reaction: PersonaReaction
  /** Effective delivered reaction: the per-persona value (an emoji name or Off), else the top-level value. */
  ack_reaction: PersonaReaction
  /** For each `PERSONA_OWN_SETTING_KEYS` key, `true` exactly when the persona's entry sets it. */
  own_settings: Readonly<Record<PersonaOwnSettingKey, boolean>>
}

/** Validated, fully-resolved persona configuration. */
export interface PersonaConfig extends ServerSettings {
  /** In file order. */
  personas: Persona[]
  /**
   * The acknowledgement reactions' top-level defaults, with defaults applied:
   * each persona inherits them where its entry sets none (`Persona`).
   */
  queued_ack_reaction?: string
  ack_reaction?: string
  reply_chunk_limit: number
  reply_chunk_mode: ReplyChunkMode
}

/**
 * Server-wide reply chunking settings. They take effect at server start. The
 * acknowledgement reactions are not here: each persona's come from its
 * Reactions In Force (`reactions-in-force.ts`).
 */
export type ReplySettings = Pick<PersonaConfig, 'reply_chunk_limit' | 'reply_chunk_mode'>

/**
 * The server-wide reply chunking settings of `config`: exactly
 * `reply_chunk_limit` and `reply_chunk_mode`. With no configuration (before
 * the server's start resolves): the default chunking. Pure; does not mutate
 * the input.
 */
export function replySettingsOf(config: PersonaConfig | null | undefined): ReplySettings {
  return {
    reply_chunk_limit: config?.reply_chunk_limit ?? DEFAULT_REPLY_CHUNK_LIMIT,
    reply_chunk_mode: config?.reply_chunk_mode ?? DEFAULT_REPLY_CHUNK_MODE,
  }
}

/**
 * The agent-director call timeout of `config`, in
 * milliseconds. With no configuration (one that could not be read, or before
 * the server's start resolves): the default. Pure; does not mutate the input.
 */
export function agentDirectorCallTimeoutMsOf(config: ServerSettings | null | undefined): number {
  return config?.agent_director_call_timeout_ms ?? DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS
}

/**
 * The channel mode of `config`: `fungible` when its
 * `allow_invited_channels` is `true`, else `declarative`. With no
 * configuration (before the server's start resolves): `declarative`. Every
 * consumer of the mode reads it through this, from the configuration in
 * effect when it acts (the reload plan also from the candidate), never from
 * a copy taken earlier. Pure; does not mutate the input.
 */
export function channelModeOf(config: Pick<ServerSettings, 'allow_invited_channels'> | null | undefined): ChannelMode {
  return config?.allow_invited_channels === true ? 'fungible' : 'declarative'
}

// ---------------------------------------------------------------------------
// Pure functions
// ---------------------------------------------------------------------------

/** The raw test-only timer override block of a parsed input, unvalidated; typed as validated because `validateTestTimerOverrides` runs before any use. */
function testTimerOverridesOf(input: ServerSettingsInput): TestTimerOverrides | undefined {
  return (input as { test_timer_overrides?: TestTimerOverrides }).test_timer_overrides
}

/**
 * Fill in the defaults of the server-wide settings. Paths are returned as given (defaults unexpanded, except
 * the cron paths, which are absolute: the crontable's is `cronTableDefault`,
 * and the cron log's is under `configDir`); `resolveServerPaths` expands
 * them. Does not mutate the input.
 */
function applyServerDefaults(input: ServerSettingsInput, configDir: string, cronTableDefault: string): ServerSettings {
  return {
    bind: input.bind ?? '127.0.0.1',
    port: input.port ?? 3100,
    session_restart_delay: input.session_restart_delay ?? 60,
    health_check_interval: input.health_check_interval ?? 120,
    exit_timeout: input.exit_timeout ?? 120,
    stop_timeout: input.stop_timeout ?? 30,
    mcp_config_path: input.mcp_config_path ?? '~/.claude/slack-mcp.json',
    append_system_prompt_file: input.append_system_prompt_file,
    cozempic_prescription: input.cozempic_prescription ?? 'standard',
    system_prompt_mode: input.system_prompt_mode ?? 'append',
    // only an absent key takes the default: any other value,
    // `null` included, is kept so the key's boolean rule rejects it.
    fresh_system_prompt: input.fresh_system_prompt === undefined ? true : input.fresh_system_prompt,
    message_archive_db: input.message_archive_db,
    claude_config_dir: input.claude_config_dir,
    resume_enabled: input.resume_enabled ?? true,
    stop_hook_bootstrap: input.stop_hook_bootstrap ?? true,
    agent_director_poll_interval_ms:
      input.agent_director_poll_interval_ms ?? DEFAULT_AGENT_DIRECTOR_POLL_INTERVAL_MS,
    agent_director_call_timeout_ms:
      input.agent_director_call_timeout_ms ?? DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
    cron_table_path: input.cron_table_path ?? cronTableDefault,
    cron_log_path: input.cron_log_path ?? resolve(configDir, CRON_LOG_FILE_NAME),
    cron_log_max_bytes: input.cron_log_max_bytes,
    // Only an absent switch takes the default: any other value, `null`
    // included, is kept so the switch's boolean rule rejects it.
    allow_invited_channels: input.allow_invited_channels === undefined ? false : input.allow_invited_channels,
    // present only when the file has the block (any value, `null`
    // included, is kept so its rule rejects it). Not a documented key, so it
    // is not in `ServerSettingsInput`.
    ...(testTimerOverridesOf(input) === undefined ? {} : { test_timer_overrides: testTimerOverridesOf(input) }),
    ...((input as { test_mcp_drop_endpoint?: boolean }).test_mcp_drop_endpoint === undefined ? {} : {
      test_mcp_drop_endpoint: (input as { test_mcp_drop_endpoint?: boolean }).test_mcp_drop_endpoint,
    }),
  }
}

/**
 * Replaces a leading ~ in a path string with the current user's home directory.
 * Paths without a leading ~ are returned unchanged. Delegates to the one tilde
 * rule in `persona-identity.ts` (imported here as `expandTildeWith`, which
 * also takes an injected home directory).
 */
export function expandTilde(path: string): string {
  return expandTildeWith(path)
}

// ---------------------------------------------------------------------------
// Real-path comparison, shared with later bring-up checks
// ---------------------------------------------------------------------------

/**
 * The comparison form of a configured path: its real path
 * when `realpath` succeeds, otherwise its lexical `path.resolve`. Any realpath
 * failure (missing path or ancestor, permission error, symlink loop) falls
 * back to the lexical form, so this never throws for a string path. Two paths
 * name the same file or directory when their comparison forms are `===`.
 *
 * Resolves only: it never opens, reads or creates anything and does not
 * require the path to exist. The input must already be tilde-expanded; `~`
 * is not expanded here.
 *
 * @param path      The path to compare, already tilde-expanded.
 * @param realpath  Realpath function; defaults to `fs.realpathSync`, looked up
 *   at call time. Tests inject one to simulate file-system behaviour.
 */
export function resolveRealPath(path: string, realpath: (path: string) => string = realpathSync): string {
  return tryResolveRealPath(path, realpath) ?? resolve(path)
}

/**
 * The real path of `path`, or undefined when realpath fails (a missing path
 * or ancestor, a permission error, a symlink loop): `resolveRealPath` without
 * its lexical fallback, for a check that must know the path could not be
 * resolved (a directory-broken persona's rows are not compared
 * by `cwd`). Never throws for a string path; the input must already be
 * tilde-expanded.
 *
 * @param path      The path to resolve, already tilde-expanded.
 * @param realpath  Realpath function; defaults to `fs.realpathSync`, looked up
 *   at call time.
 */
export function tryResolveRealPath(
  path: string,
  realpath: (path: string) => string = realpathSync,
): string | undefined {
  try {
    return realpath(path)
  } catch {
    return undefined
  }
}

/** The file-system operations `resolveRealPathStrict` performs; tests inject them. */
export interface StrictRealPathFs {
  /** Resolve a path's real path. Throws an errno-style error (with `code`) on failure. */
  realpath(path: string): string
  /** Stat a path without following a final symlink. Throws an errno-style error on failure. */
  lstat(path: string): { isSymbolicLink(): boolean }
}

/** The real file system, looked up at call time. */
const DEFAULT_STRICT_REAL_PATH_FS: StrictRealPathFs = {
  realpath: (path) => realpathSync(path),
  lstat: (path) => lstatSync(path),
}

/**
 * What `resolveRealPathStrict` found: a real path, or none, with the errno
 * code of the failure (`unknown` when the failure carried no echo-safe code)
 * and whether the path's first missing component is a symlink that points to
 * nothing.
 */
export type StrictRealPathResult =
  | { resolved: true; path: string }
  | { resolved: false; code: string; danglingSymlink: boolean }

/** An echo-safe errno code (`EIO`, `ENOTCONN`, …). */
const STRICT_ERRNO_CODE_RE = /^E[A-Z0-9]+$/

/** The errno code of a thrown value, or undefined when it has none. */
function thrownErrnoCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** The unresolvable result for a thrown value; its code only when echo-safe. */
function unresolvableFrom(err: unknown): StrictRealPathResult {
  const code = thrownErrnoCode(err)
  return { resolved: false, code: code !== undefined && STRICT_ERRNO_CODE_RE.test(code) ? code : 'unknown', danglingSymlink: false }
}

/**
 * The real path of `path` with no lexical fallback, for a
 * directory that exists or is still to be created, such as a persona's
 * effective claude_config_dir:
 *
 * - it resolves: its real path;
 * - it does not exist yet: realpath fails with `ENOENT` for it and each
 *   ancestor up to the nearest one that resolves, and the first missing
 *   component under that ancestor does not exist either (`lstat` fails with
 *   `ENOENT`). The result is that ancestor's real path joined with the
 *   remaining components: the path the directory will have once created
 *   (Claude Code creates its config directory at first launch). With no
 *   symlink on the path it equals the lexical `path.resolve` form;
 * - otherwise it is unresolvable: the first missing component exists (a
 *   symlink that points to nothing, `danglingSymlink`), or realpath or
 *   `lstat` failed with any code other than `ENOENT` (`EIO`, `ENOTCONN`,
 *   `ESTALE`, `EACCES`, `ELOOP`, `ENOTDIR`, …), or no ancestor resolves.
 *
 * Never returns the lexical form of a path that failed for another reason,
 * and never throws for a string path. Resolves only: opens, reads and creates
 * nothing. A dropped mount that leaves an empty mount point is
 * indistinguishable from a directory not created yet. The input must already
 * be tilde-expanded; a relative path is made absolute with `path.resolve`.
 *
 * @param path  The path to resolve, already tilde-expanded.
 * @param fs    File-system overrides; unset operations use the real file
 *   system, looked up at call time.
 */
export function resolveRealPathStrict(path: string, fs?: Partial<StrictRealPathFs>): StrictRealPathResult {
  const { realpath, lstat } = { ...DEFAULT_STRICT_REAL_PATH_FS, ...fs }
  let ancestor = resolve(path)
  const missing: string[] = []
  for (;;) {
    let real: string
    try {
      real = realpath(ancestor)
    } catch (err) {
      const parent = dirname(ancestor)
      if (thrownErrnoCode(err) !== 'ENOENT' || parent === ancestor) return unresolvableFrom(err)
      missing.unshift(basename(ancestor))
      ancestor = parent
      continue
    }
    if (missing.length === 0) return { resolved: true, path: real }
    let isSymlink: boolean
    try {
      isSymlink = lstat(join(real, missing[0]!)).isSymbolicLink()
    } catch (err) {
      if (thrownErrnoCode(err) === 'ENOENT') return { resolved: true, path: join(real, ...missing) }
      return unresolvableFrom(err)
    }
    // The component exists but has no real path: a symlink that points to
    // nothing (or, in a race, something created since realpath failed; the
    // caller's next attempt resolves it).
    return { resolved: false, code: 'ENOENT', danglingSymlink: isSymlink }
  }
}

// ---------------------------------------------------------------------------
// Credentials files protected by the file guard
// ---------------------------------------------------------------------------

/**
 * The persona credentials files that `assertSendable` must refuse: every applied persona's `credentials_file`, plus every string
 * `personas[i].credentials_file` named by the configuration file currently at
 * `configPath`, tilde-expanded under `home` and made absolute.
 *
 * The current file is read tolerantly and not validated, so a file with an
 * invalid edit still protects the paths it names. It is read through
 * `readPersonaConfigBytes`, so a path that is not a regular file (a FIFO or a
 * device) is never read. It reads without the 64 KiB cap (`uncapped`, as the
 * retired-key record's start read and the stored-choice file's start read do,
 *): a configuration file larger than `MAX_RELOAD_FILE_BYTES`
 * still protects the paths it names, so the cap never shrinks what the guard
 * refuses. An unreadable or non-regular file, unparseable JSON, or a file
 * without a `personas` array contributes nothing; this never throws. The
 * file's contents never appear in the result beyond
 * the paths themselves. Callers compare the returned paths by
 * `resolveRealPath`.
 *
 * @param appliedPersonas  The applied personas; their `credentials_file` is
 *   already absolute and tilde-expanded.
 * @param configPath       Path to the configuration file; `~` is expanded under `home`.
 * @param home             Home directory for every `~`; defaults to the OS home,
 *   read at call time and only when a path needs it.
 * @param fs               File-system overrides for reading the configuration
 *   file (`PersonaConfigFs`); unset operations use the real file system.
 */
export function credentialsFilesToProtect(
  appliedPersonas: readonly Persona[],
  configPath: string,
  home?: string,
  fs?: Partial<PersonaConfigFs>,
): string[] {
  const paths = appliedPersonas.map((p) => p.credentials_file)
  let bytes: Buffer
  try {
    bytes = readPersonaConfigBytes(resolve(expandTildeWith(configPath, home)), fs, { uncapped: true })
  } catch {
    return paths
  }
  return [...paths, ...referencedCredentialsPaths(bytes, home)]
}

/**
 * Every string `personas[i].credentials_file` named by the configuration
 * `bytes`, in declaration order (duplicates kept), tilde-expanded under
 * `home` and made absolute, as the persona loader expands persona paths.
 *
 * Tolerant and never throws: the bytes are parsed but not validated, so a
 * file that fails other validation still yields the paths it names, and
 * unparseable JSON, a value that is not an object, or a missing or non-array
 * `personas` yields none; a parse error is discarded, never reported. Pure:
 * reads no file. Only the paths leave it, never other content. The one
 * extraction of referenced credentials paths: the file guard
 * (`credentialsFilesToProtect`) and the reload detection tick's fingerprint
 * both use it.
 *
 * @param bytes  The configuration's bytes, or its text.
 * @param home   Home directory for every `~`; defaults to the OS home, read at
 *   call time and only when a path needs it.
 */
export function referencedCredentialsPaths(bytes: Uint8Array | string, home?: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf-8'))
  } catch {
    return []
  }
  const personas = typeof parsed === 'object' && parsed !== null
    ? (parsed as Record<string, unknown>)['personas']
    : undefined
  if (!Array.isArray(personas)) return []
  const paths: string[] = []
  for (const entry of personas) {
    const file = typeof entry === 'object' && entry !== null
      ? (entry as Record<string, unknown>)['credentials_file']
      : undefined
    if (typeof file === 'string' && file !== '') paths.push(resolve(expandTildeWith(file, home)))
  }
  return paths
}

// ---------------------------------------------------------------------------
// Server-wide rules
// ---------------------------------------------------------------------------

/**
 * How a validation rule words its error: the prefix it starts with. No rule
 * echoes a rejected value, and an unknown key's name is echoed only when it
 * is a plain setting name (`describeUnknownKeys`), so a token pasted into
 * any setting or as a key name cannot reach an error.
 */
interface RuleStyle {
  prefix: string
}

const PERSONA_RULE_STYLE: RuleStyle = { prefix: PERSONA_ERROR_PREFIX }

function ruleError(style: RuleStyle, message: string): Error {
  return new Error(`${style.prefix}${message}`)
}

function checkNonNegative(value: number, key: string, style: RuleStyle): void {
  if (value < 0) throw ruleError(style, `${key} must be a non-negative number.`)
}

function checkAllowedValue(value: unknown, key: string, allowed: readonly string[], style: RuleStyle): void {
  if (allowed.includes(value as string)) return
  throw ruleError(style, `${key} is invalid. Allowed values are: ${allowed.join(', ')}.`)
}

/** A string that is non-empty after trimming. */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** Absent, or a string that is non-empty after trimming. */
function checkOptionalNonEmptyString(value: unknown, key: string, style: RuleStyle): void {
  if (value !== undefined && !isNonEmptyString(value)) {
    throw ruleError(style, `${key} must be a non-empty string when set.`)
  }
}

function checkNonEmptyString(value: unknown, key: string, style: RuleStyle): void {
  if (!isNonEmptyString(value)) throw ruleError(style, `${key} must be a non-empty string.`)
}

function checkBoolean(value: unknown, key: string, style: RuleStyle): void {
  if (typeof value !== 'boolean') {
    throw ruleError(style, `${key} must be a boolean.`)
  }
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 1
}

/** Absent, or a positive integer (finite, integer, >= 1) with no upper bound. */
function checkOptionalPositiveInteger(value: unknown, key: string, style: RuleStyle): void {
  if (value === undefined || isPositiveInteger(value)) return
  throw ruleError(style, `${key} must be a positive integer (>= 1) when set.`)
}

/**
 * The server-wide rules that come first: the non-negative timings and the two
 * enumerated modes.
 */
function validateServerTimingsAndModes(config: ServerSettings, style: RuleStyle): void {
  checkNonNegative(config.session_restart_delay, 'session_restart_delay', style)
  checkNonNegative(config.health_check_interval, 'health_check_interval', style)
  checkNonNegative(config.exit_timeout, 'exit_timeout', style)
  checkNonNegative(config.stop_timeout, 'stop_timeout', style)
  checkAllowedValue(config.cozempic_prescription, 'cozempic_prescription', ALLOWED_PRESCRIPTIONS, style)
  checkAllowedValue(config.system_prompt_mode, 'system_prompt_mode', ALLOWED_SYSTEM_PROMPT_MODES, style)
}

/** A positive integer in the closed range [`min`, `max`]; the message names the range, never the value. */
function checkPositiveIntegerInRange(value: unknown, key: string, min: number, max: number, style: RuleStyle): void {
  if (isPositiveInteger(value) && value >= min && value <= max) return
  throw ruleError(style, `${key} must be a positive integer in [${min}, ${max}].`)
}

/**
 * The test-only timer override block: absent, or an object whose
 * keys are among `TEST_TIMER_OVERRIDE_KEYS`, each a positive integer (at most
 * an hour: `MAX_TEST_TIMER_OVERRIDE_MS`, `MAX_TEST_TIMER_OVERRIDE_S`). The two
 * retry values are given together, the ceiling not below the base. Messages
 * name the key and the rule, never the value.
 */
function validateTestTimerOverrides(value: unknown, style: RuleStyle): void {
  if (value === undefined) return
  const where = TEST_TIMER_OVERRIDES_KEY
  if (!isJsonObject(value)) throw ruleError(style, `${where} must be an object when set, got ${jsonTypeName(value)}.`)
  const allowed: readonly string[] = TEST_TIMER_OVERRIDE_KEYS
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) {
    throw ruleError(style, `unknown field(s) in ${where}: ${describeUnknownKeys(unknown)} (known: ${allowed.join(', ')}).`)
  }
  for (const key of TEST_TIMER_OVERRIDE_KEYS) {
    const max = key.endsWith('_ms') ? MAX_TEST_TIMER_OVERRIDE_MS : MAX_TEST_TIMER_OVERRIDE_S
    if (value[key] !== undefined) checkPositiveIntegerInRange(value[key], `${where}.${key}`, 1, max, style)
  }
  const base = value['unavailable_retry_base_s']
  const ceiling = value['unavailable_retry_ceiling_s']
  if ((base === undefined) !== (ceiling === undefined)) {
    throw ruleError(style, `${where}.unavailable_retry_base_s and ${where}.unavailable_retry_ceiling_s must be set together.`)
  }
  if (typeof base === 'number' && typeof ceiling === 'number' && ceiling < base) {
    throw ruleError(style, `${where}.unavailable_retry_ceiling_s must not be below ${where}.unavailable_retry_base_s.`)
  }
}

/**
 * The server-wide rules that come last: the poll interval range
 * [200, 3_600_000], the call timeout range [1000, 3_600_000]
 * and the PD-5 cron settings (absent `cron_log_max_bytes` disables
 * pruning).
 */
function validateServerPollAndCron(config: ServerSettings, style: RuleStyle): void {
  checkPositiveIntegerInRange(
    config.agent_director_poll_interval_ms,
    'agent_director_poll_interval_ms',
    MIN_AGENT_DIRECTOR_POLL_INTERVAL_MS,
    MAX_AGENT_DIRECTOR_POLL_INTERVAL_MS,
    style,
  )
  checkPositiveIntegerInRange(
    config.agent_director_call_timeout_ms,
    'agent_director_call_timeout_ms',
    MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
    MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
    style,
  )
  checkNonEmptyString(config.cron_table_path, 'cron_table_path', style)
  checkNonEmptyString(config.cron_log_path, 'cron_log_path', style)
  checkOptionalPositiveInteger(config.cron_log_max_bytes, 'cron_log_max_bytes', style)
}

/**
 * Today's resolution of the server-wide path settings: `~` expanded and the
 * result made absolute with `path.resolve`. Empty or whitespace
 * `claude_config_dir` and cron paths are kept verbatim so validation rejects
 * them. Defaults from `applyServerDefaults` resolve the same way. Resolves
 * exactly the `SERVER_PATH_SETTINGS` (the `satisfies` keeps the two in step).
 *
 * @param home  Home directory for `~`; the OS home, read only when needed, if omitted.
 */
function resolveServerPaths(settings: ServerSettings, home?: string): Pick<ServerSettings, ServerPathSetting> {
  const expand = (path: string): string => resolveServerPath(path, home)
  const expandUnlessBlank = (path: string): string => (path.trim() === '' ? path : expand(path))
  const resolved = {
    mcp_config_path: expand(settings.mcp_config_path),
    append_system_prompt_file:
      settings.append_system_prompt_file !== undefined ? expand(settings.append_system_prompt_file) : undefined,
    message_archive_db:
      settings.message_archive_db !== undefined ? expand(settings.message_archive_db) : undefined,
    claude_config_dir:
      settings.claude_config_dir !== undefined ? expandUnlessBlank(settings.claude_config_dir) : undefined,
    cron_table_path:
      typeof settings.cron_table_path === 'string'
        ? expandUnlessBlank(settings.cron_table_path)
        : settings.cron_table_path,
    cron_log_path:
      typeof settings.cron_log_path === 'string'
        ? expandUnlessBlank(settings.cron_log_path)
        : settings.cron_log_path,
  } satisfies Record<ServerPathSetting, unknown>
  return resolved
}

/**
 * The top-level path resolution: `~` expanded under `home`, then made
 * absolute with `path.resolve`. The one resolution for the top-level paths
 * and a persona's own `append_system_prompt_file`; they must not diverge.
 */
function resolveServerPath(path: string, home?: string): string {
  return resolve(expandTildeWith(path, home))
}

/**
 * Reject top-level keys outside `known`, naming only the keys that
 * are safe to echo (`describeUnknownKeys`) and never a value. The
 * pre-rename `claude_director_poll_interval_ms` gets a targeted message naming
 * its new name.
 *
 * Operates on the raw parsed object so we can see fields that would otherwise
 * be dropped by structural casting.
 */
function rejectUnknownTopLevelKeys(
  parsed: Record<string, unknown>,
  known: ReadonlySet<string>,
  style: RuleStyle,
): void {
  const unknown: string[] = []
  for (const key of Object.keys(parsed)) {
    if (known.has(key)) continue
    if (key === RENAMED_POLL_INTERVAL_KEY) {
      throw ruleError(
        style,
        `${RENAMED_POLL_INTERVAL_KEY} has been renamed to agent_director_poll_interval_ms. Rename the field in config.json — the old name is not accepted as an alias.`,
      )
    }
    unknown.push(key)
  }
  if (unknown.length > 0) {
    throw ruleError(style, `unknown top-level field(s) in config.json: ${describeUnknownKeys(unknown)}.`)
  }
}

/**
 * An unknown key name the loader may echo: ASCII letters and underscores
 * only, at most 48 characters, as every setting name is. Anything else (a
 * digit, a dash, a dot, a space, a longer name) is not echoed: a token or
 * other secret pasted as a key name would otherwise reach the start's log,
 * `config.json.pending` and the reload log lines. Letters
 * only, so a hex or base64 secret, a Slack token (`xoxb-…`) and a
 * `ghp_…`-style token all fail it, while a typo such as `chanels` passes.
 */
export const ECHOABLE_KEY_NAME_RE = /^[A-Za-z_]{1,48}$/

/**
 * Unknown key names for an error, echoing only the names that pass
 * `ECHOABLE_KEY_NAME_RE` (JSON-quoted, comma-separated, in order); the rest
 * are counted, never shown:
 *   `"chanels", "extra"`
 *   `"chanels", plus 1 field whose name is not shown (it is not a plain setting name, so it could be a pasted secret)`
 *   `2 fields whose names are not shown (they are not plain setting names, so they could be pasted secrets)`
 */
export function describeUnknownKeys(keys: readonly string[]): string {
  const shown = keys.filter((k) => ECHOABLE_KEY_NAME_RE.test(k)).map((k) => JSON.stringify(k))
  const hidden = keys.length - shown.length
  if (hidden === 0) return shown.join(', ')
  const count =
    hidden === 1
      ? '1 field whose name is not shown (it is not a plain setting name, so it could be a pasted secret)'
      : `${hidden} fields whose names are not shown (they are not plain setting names, so they could be pasted secrets)`
  return shown.length === 0 ? count : `${shown.join(', ')}, plus ${count}`
}

// ---------------------------------------------------------------------------
// Persona loader: server-wide settings
// ---------------------------------------------------------------------------

/** Lookup form of PERSONA_TOP_LEVEL_KEYS. */
const PERSONA_TOP_LEVEL_KEY_SET: ReadonlySet<string> = new Set([...PERSONA_TOP_LEVEL_KEYS, TEST_TIMER_OVERRIDES_KEY, TEST_MCP_DROP_ENDPOINT_KEY])

/**
 * Top-level path settings that today's resolution expands without a type
 * check (a non-string there would crash rather than be rejected), so the
 * persona loader checks their type first.
 */
const UNCHECKED_TOP_LEVEL_PATH_KEYS = [
  'mcp_config_path',
  'append_system_prompt_file',
  'message_archive_db',
  'claude_config_dir',
] as const

/** The rule text for a path key, top-level or a persona's own, set to a non-string. */
function mustBeStringWhenSet(key: string): string {
  return `${key} must be a string when set.`
}

/** The resolved persona configuration without its personas. */
type PersonaServerSettings = Omit<PersonaConfig, 'personas'>

/**
 * Default, resolve and validate the server-wide settings of a persona-shape
 * object with today's rules: top-level paths keep today's
 * resolution (not the persona path rule), with `~` expanded under `home`;
 * the crontable's default is `resolveDefaultCronTablePath` over `configDir`,
 * `home` and `env`, and the cron log's sits under `configDir`.
 * Adds the persona-only `queued_ack_reaction`, `ack_reaction`, `reply_chunk_limit` and
 * `reply_chunk_mode`. Errors name the key and the rule, never the rejected
 * value.
 */
function resolvePersonaServerSettings(
  parsed: Record<string, unknown>,
  configDir: string,
  home: string,
  env: NodeJS.ProcessEnv,
): PersonaServerSettings {
  for (const key of UNCHECKED_TOP_LEVEL_PATH_KEYS) {
    const value = parsed[key]
    if (value !== undefined && typeof value !== 'string') {
      throw ruleError(PERSONA_RULE_STYLE, mustBeStringWhenSet(key))
    }
  }
  const input = parsed as Partial<PersonaConfigInput>
  const withDefaults = applyServerDefaults(input, configDir, resolveDefaultCronTablePath(configDir, home, env))
  const settings: PersonaServerSettings = {
    ...withDefaults,
    ...resolveServerPaths(withDefaults, home),
    queued_ack_reaction: input.queued_ack_reaction === undefined ? DEFAULT_QUEUED_ACK_REACTION : input.queued_ack_reaction,
    ack_reaction: input.ack_reaction === undefined ? DEFAULT_ACK_REACTION : input.ack_reaction,
    reply_chunk_limit: input.reply_chunk_limit ?? DEFAULT_REPLY_CHUNK_LIMIT,
    reply_chunk_mode: input.reply_chunk_mode ?? DEFAULT_REPLY_CHUNK_MODE,
  }
  validatePersonaServerSettings(settings)
  return settings
}

/**
 * The server-wide rules in their fixed order, then the persona-only keys,
 * then the channel-mode switch: a boolean, `null` included
 * among the rejected values; its error names the setting and never the
 * value. All of them run before any persona entry is parsed, in either
 * mode, since the switch decides how the entries are read.
 */
function validatePersonaServerSettings(settings: PersonaServerSettings): void {
  const style = PERSONA_RULE_STYLE
  validateServerTimingsAndModes(settings, style)
  checkOptionalNonEmptyString(settings.claude_config_dir, 'claude_config_dir', style)
  checkBoolean(settings.stop_hook_bootstrap, 'stop_hook_bootstrap', style)
  checkBoolean(settings.fresh_system_prompt, 'fresh_system_prompt', style) //
  validateServerPollAndCron(settings, style)
  checkOptionalNonEmptyString(settings.queued_ack_reaction, 'queued_ack_reaction', style)
  checkOptionalNonEmptyString(settings.ack_reaction, 'ack_reaction', style)
  checkOptionalPositiveInteger(settings.reply_chunk_limit, 'reply_chunk_limit', style)
  checkAllowedValue(settings.reply_chunk_mode, 'reply_chunk_mode', REPLY_CHUNK_MODES, style)
  checkBoolean(settings.allow_invited_channels, 'allow_invited_channels', style)
  validateTestTimerOverrides(settings.test_timer_overrides, style)
  if (settings.test_mcp_drop_endpoint !== undefined) checkBoolean(settings.test_mcp_drop_endpoint, TEST_MCP_DROP_ENDPOINT_KEY, style)
}

// ---------------------------------------------------------------------------
// Persona loader: persona and channel entries
// ---------------------------------------------------------------------------

/** Top-level values a persona inherits when its entry omits them. */
interface InheritedPersonaSettings {
  claude_config_dir?: string
  stop_hook_bootstrap: boolean
  /** Already resolved to absolute. */
  append_system_prompt_file?: string
  system_prompt_mode: string
  queued_ack_reaction: string
  ack_reaction: string
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** JSON type name of a value, for shape errors that must not echo the value itself. */
function jsonTypeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * Error style for one persona entry. Every message starts with `personas[i]`
 * and, when the name is a non-empty string, the persona reference of the contract
 * (JSON-quoted name with its key), and never echoes a rejected value.
 * Any non-empty name is rendered as written (no format rule).
 */
function personaEntryStyle(name: unknown, index: number): RuleStyle {
  const ref = isNonEmptyString(name) ? ` ${renderPersonaRef(name)}` : ''
  return { prefix: `${PERSONA_ERROR_PREFIX}personas[${index}]${ref}: ` }
}

function rejectUnknownEntryKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  style: RuleStyle,
): void {
  const unknown = Object.keys(obj).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) throw ruleError(style, `unknown field(s) in ${where}: ${describeUnknownKeys(unknown)}.`)
}

/**
 * Stage 1 of an entry: unknown keys of the entry and the shape of the `dm`
 * object, then the section in force. Declarative
 * mode: the shape of the `channels` array and its entries, as
 * and give it; `invited` is not looked at. Fungible mode: the shape of
 * the `invited` object; `channels` is not looked at. Unknown keys are
 * rejected at every level checked (key names only, and only those safe to
 * echo: `describeUnknownKeys`).
 */
function checkPersonaEntryShape(entry: Record<string, unknown>, mode: ChannelMode, style: RuleStyle): void {
  rejectUnknownEntryKeys(entry, PERSONA_ENTRY_KEYS, 'the persona entry', style)
  const dm = entry['dm']
  if (dm !== undefined) {
    if (!isJsonObject(dm)) throw ruleError(style, `dm must be a JSON object, got ${jsonTypeName(dm)}.`)
    rejectUnknownEntryKeys(dm, PERSONA_DM_KEYS, 'dm', style)
  }
  if (mode === 'fungible') {
    const invited = entry['invited']
    if (invited === undefined) return
    if (!isJsonObject(invited)) throw ruleError(style, `invited must be a JSON object, got ${jsonTypeName(invited)}.`)
    rejectUnknownEntryKeys(invited, PERSONA_INVITED_KEYS, 'invited', style)
    return
  }
  const channels = entry['channels']
  if (channels === undefined) return
  if (!Array.isArray(channels)) {
    throw ruleError(style, `channels must be an array, got ${jsonTypeName(channels)}.`)
  }
  channels.forEach((channel: unknown, j) => {
    if (!isJsonObject(channel)) {
      throw ruleError(style, `channels[${j}] must be a JSON object, got ${jsonTypeName(channel)}.`)
    }
    rejectUnknownEntryKeys(channel, CHANNEL_ENTRY_KEYS, `channels[${j}]`, style)
  })
}

/**
 * The persona path rule: a string that is absolute, exactly
 * `~`, or starts with `~/`. Returns it tilde-expanded under `home` and made
 * absolute. No file-system access.
 */
function parsePersonaPath(value: unknown, setting: string, home: string, style: RuleStyle): string {
  if (typeof value !== 'string' || !(isAbsolute(value) || value === '~' || value.startsWith('~/'))) {
    throw ruleError(style, `${setting} must be an absolute path, "~" or a path starting with "~/".`)
  }
  return resolve(expandTildeWith(value, home))
}

function requirePersonaPath(entry: Record<string, unknown>, setting: string, home: string, style: RuleStyle): string {
  if (entry[setting] === undefined) throw ruleError(style, `${setting} is required.`)
  return parsePersonaPath(entry[setting], setting, home, style)
}

/** Channel entries: shapes already checked in stage 1. */
function parseChannels(channels: Record<string, unknown>[], style: RuleStyle): ChannelEntry[] {
  const firstIndexById = new Map<string, number>()
  return channels.map((channel, j) => {
    const { id, delivery } = channel
    if (id === undefined) throw ruleError(style, `channels[${j}].id is required.`)
    if (typeof id !== 'string' || !CHANNEL_ID_RE.test(id)) {
      throw ruleError(style, `channels[${j}].id must be a Slack channel ID matching ${CHANNEL_ID_RE.source}.`)
    }
    if (delivery === undefined) throw ruleError(style, `channels[${j}].delivery is required.`)
    checkAllowedValue(delivery, `channels[${j}].delivery`, DELIVERY_MODES, style)
    const first = firstIndexById.get(id)
    if (first !== undefined) {
      throw ruleError(style, `channel ${id} is listed more than once (channels[${first}] and channels[${j}]).`)
    }
    firstIndexById.set(id, j)
    return { id, delivery: delivery as DeliveryMode }
  })
}

/** A persona's own reaction: absent, a non-empty string, or `false` (Off). */
function checkPersonaReaction(value: unknown, key: PersonaReactionKey, style: RuleStyle): void {
  if (value === undefined || value === false || isNonEmptyString(value)) return
  throw ruleError(style, `${key} must be a non-empty string or false when set.`)
}

/** Which `PERSONA_OWN_SETTING_KEYS` keys the entry sets. */
function ownSettingsOf(entry: Record<string, unknown>): Record<PersonaOwnSettingKey, boolean> {
  const own = {} as Record<PersonaOwnSettingKey, boolean>
  for (const key of PERSONA_OWN_SETTING_KEYS) own[key] = entry[key] !== undefined
  return own
}

/** The `dm` object: shape already checked in stage 1. */
function parseDm(dm: Record<string, unknown> | undefined, style: RuleStyle): PersonaDm {
  const enabled = dm?.['enabled']
  const contact = dm?.['contact']
  if (enabled !== undefined) checkBoolean(enabled, 'dm.enabled', style)
  if (contact === undefined) return { enabled: enabled === true }
  if (typeof contact !== 'string' || !DM_CONTACT_RE.test(contact)) {
    throw ruleError(style, `dm.contact must be a Slack user ID matching ${DM_CONTACT_RE.source}.`)
  }
  return { enabled: enabled === true, contact }
}

function parsePermissionPrompts(value: unknown, style: RuleStyle): string {
  if (value === undefined) {
    throw ruleError(style, `permission_prompts is required: set it to "${DM_DESTINATION}" or one of the persona's channel IDs.`)
  }
  if (value === DM_DESTINATION || (typeof value === 'string' && CHANNEL_ID_RE.test(value))) return value
  throw ruleError(style, `permission_prompts must be "${DM_DESTINATION}" or a Slack channel ID matching ${CHANNEL_ID_RE.source}.`)
}

/** The setting that names a persona's destination in fungible mode. */
const INVITED_PERMISSION_PROMPTS = 'invited.permission_prompts'

/**
 * The fungible destination: `invited.permission_prompts`,
 * `dm` or a Slack channel ID, or `dm` when `invited` or its key is absent.
 * The shape of `invited` is already checked in stage 1.
 */
function parseFungibleDestination(invited: Record<string, unknown> | undefined, style: RuleStyle): string {
  const value = invited?.['permission_prompts']
  if (value === undefined) return DM_DESTINATION
  if (value === DM_DESTINATION || (typeof value === 'string' && CHANNEL_ID_RE.test(value))) return value
  throw ruleError(
    style,
    `${INVITED_PERMISSION_PROMPTS} must be "${DM_DESTINATION}" or a Slack channel ID matching ${CHANNEL_ID_RE.source}.`,
  )
}

/**
 * Stage 3 of an entry in fungible mode: the fungible destination rule
 * A `dm` destination, written or by default, needs
 * `dm.contact` set and `dm.enabled` true; the error names
 * `invited.permission_prompts`, says whether `dm` is its default, and names
 * each missing setting (both when both are missing). A channel destination
 * needs no listing and no DMs, and no rule asks for a way to receive.
 */
function checkFungibleDestination(destination: string, written: boolean, dm: PersonaDm, style: RuleStyle): void {
  if (destination !== DM_DESTINATION) return
  const problems: string[] = []
  if (dm.contact === undefined) problems.push('dm.contact is not set')
  if (!dm.enabled) problems.push('dm.enabled is not true')
  if (problems.length === 0) return
  const what = written
    ? `${INVITED_PERMISSION_PROMPTS} is "${DM_DESTINATION}"`
    : `${INVITED_PERMISSION_PROMPTS} is not set, so it is "${DM_DESTINATION}" by default,`
  throw ruleError(style, `${what} but ${problems.join(' and ')}.`)
}

/**
 * Stage 3 of an entry in declarative mode: the cross-setting rules of the contract
 * Zero channels
 * with DMs off comes first: every destination would otherwise fail one of the
 * later rules, so could never be reported. Then a channel destination
 * not among `channels`, then a `dm` destination without `dm.contact` or with
 * `dm.enabled` not true (both named when both are wrong). Values named here
 * (channel IDs) have already passed their format rule.
 */
function checkPersonaCrossSettings(
  { destination, channels, dm }: { destination: string; channels: readonly ChannelEntry[]; dm: PersonaDm },
  style: RuleStyle,
): void {
  if (channels.length === 0 && !dm.enabled) {
    throw ruleError(
      style,
      'the persona has no channels and dm.enabled is not true, so it can receive no messages. Add a channel or set dm.enabled to true.',
    )
  }
  if (destination !== DM_DESTINATION && !channels.some((channel) => channel.id === destination)) {
    throw ruleError(style, `permission_prompts names channel ${destination}, which is not in the persona's channels.`)
  }
  if (destination === DM_DESTINATION) {
    const problems: string[] = []
    if (dm.contact === undefined) problems.push('dm.contact is not set')
    if (!dm.enabled) problems.push('dm.enabled is not true')
    if (problems.length > 0) {
      throw ruleError(style, `permission_prompts is "${DM_DESTINATION}" but ${problems.join(' and ')}.`)
    }
  }
}

/**
 * The section in force of one persona entry, parsed and checked by the
 * channel mode: the resolved `channels`,
 * `permission_prompts` and `fungible_destination`. The section not in force
 * is never looked at.
 */
type ResolvedSection = Pick<Persona, 'channels' | 'permission_prompts' | 'fungible_destination'>

/**
 * Parse, default and validate one persona entry by the channel mode `mode`
 * (and the per-entry rules of the contract, as
 * and give them per mode), throwing on the first violation.
 *
 * Check order, so "first violation" is reproducible. Declarative mode
 *
 *   0. the entry is a JSON object;
 *   1. shape and unknown keys: persona entry, `dm`, `channels` and each
 *      channel entry (stage 1);
 *   2. types and formats, in this order: `name` (required, a non-empty
 *      string), `credentials_file`,
 *      `working_directory`, `claude_config_dir`, `stop_hook_bootstrap`,
 *      `append_system_prompt_file`, `system_prompt_mode`,
 *      `queued_ack_reaction`, `ack_reaction`,
 *      `channels` (in array order: `id`, `delivery`, duplicate ID), `dm.enabled`,
 *      `dm.contact`, `permission_prompts` (required);
 *   3. cross-setting rules (see `checkPersonaCrossSettings`): zero channels
 *      with `dm.enabled` not true, then a destination channel not among
 *      `channels`, then a `dm` destination without `dm.contact` / with
 *      `dm.enabled` not true.
 * `invited` is neither checked nor read, whatever its type or content.
 *
 * Fungible mode:
 *   0. the entry is a JSON object;
 *   1. shape and unknown keys: persona entry, `dm` and `invited` (stage 1);
 *   2. types and formats, in this order: `name`, `credentials_file`,
 *      `working_directory`, `claude_config_dir`, `stop_hook_bootstrap`,
 *      `append_system_prompt_file`, `system_prompt_mode`,
 *      `queued_ack_reaction`, `ack_reaction`,
 *      `dm.enabled`, `dm.contact`, `invited.permission_prompts`;
 *   3. the fungible destination rule (see `checkFungibleDestination`).
 * `channels` and the top-level `permission_prompts` are neither checked nor
 * read, whatever their type or content: the resolved `channels` is empty and
 * `permission_prompts` undefined.
 *
 * In both modes `sections` holds the three section keys as written.
 *
 * Errors name `personas[i]` and, when the name is a non-empty string, the
 * persona reference, plus the setting's key path; they never echo a rejected
 * value.
 * Pure: no file-system access, and the OS home is never read (`home` is given).
 */
function parsePersonaEntry(
  raw: unknown,
  index: number,
  inherited: InheritedPersonaSettings,
  mode: ChannelMode,
  home: string,
): Persona {
  if (!isJsonObject(raw)) {
    throw ruleError(PERSONA_RULE_STYLE, `personas[${index}] must be a JSON object, got ${jsonTypeName(raw)}.`)
  }
  const style = personaEntryStyle(raw['name'], index)
  checkPersonaEntryShape(raw, mode, style)

  const name = raw['name']
  if (name === undefined) throw ruleError(style, 'name is required.')
  if (!isNonEmptyString(name)) throw ruleError(style, 'name must be a non-empty string.')
  const credentials_file = requirePersonaPath(raw, 'credentials_file', home, style)
  const working_directory = requirePersonaPath(raw, 'working_directory', home, style)
  const ownConfigDir = raw['claude_config_dir']
  const claude_config_dir =
    ownConfigDir !== undefined
      ? parsePersonaPath(ownConfigDir, 'claude_config_dir', home, style)
      : inherited.claude_config_dir
  const ownStopHook = raw['stop_hook_bootstrap']
  if (ownStopHook !== undefined) checkBoolean(ownStopHook, 'stop_hook_bootstrap', style)
  const ownPromptFile = raw['append_system_prompt_file']
  if (ownPromptFile !== undefined && typeof ownPromptFile !== 'string') {
    throw ruleError(style, mustBeStringWhenSet('append_system_prompt_file'))
  }
  const append_system_prompt_file =
    ownPromptFile !== undefined ? resolveServerPath(ownPromptFile, home) : inherited.append_system_prompt_file
  const ownPromptMode = raw['system_prompt_mode']
  if (ownPromptMode !== undefined) {
    checkAllowedValue(ownPromptMode, 'system_prompt_mode', ALLOWED_SYSTEM_PROMPT_MODES, style)
  }
  const ownQueuedAck = raw['queued_ack_reaction']
  checkPersonaReaction(ownQueuedAck, 'queued_ack_reaction', style)
  const ownAck = raw['ack_reaction']
  checkPersonaReaction(ownAck, 'ack_reaction', style)
  let section: ResolvedSection
  let dm: PersonaDm
  if (mode === 'fungible') {
    dm = parseDm(raw['dm'] as Record<string, unknown> | undefined, style)
    const invited = raw['invited'] as Record<string, unknown> | undefined
    const fungible_destination = parseFungibleDestination(invited, style)
    checkFungibleDestination(fungible_destination, invited?.['permission_prompts'] !== undefined, dm, style)
    section = { channels: [], permission_prompts: undefined, fungible_destination }
  } else {
    const channels = parseChannels((raw['channels'] as Record<string, unknown>[] | undefined) ?? [], style)
    dm = parseDm(raw['dm'] as Record<string, unknown> | undefined, style)
    const permission_prompts = parsePermissionPrompts(raw['permission_prompts'], style)
    checkPersonaCrossSettings({ destination: permission_prompts, channels, dm }, style)
    section = { channels, permission_prompts, fungible_destination: undefined }
  }

  return {
    index,
    name,
    key: personaKey(name),
    credentials_file,
    working_directory,
    channels: section.channels,
    dm,
    permission_prompts: section.permission_prompts,
    fungible_destination: section.fungible_destination,
    sections: {
      channels: raw['channels'],
      permission_prompts: raw['permission_prompts'],
      invited: raw['invited'],
    },
    ...(claude_config_dir !== undefined ? { claude_config_dir } : {}),
    stop_hook_bootstrap: (ownStopHook as boolean | undefined) ?? inherited.stop_hook_bootstrap,
    ...(append_system_prompt_file !== undefined ? { append_system_prompt_file } : {}),
    system_prompt_mode: (ownPromptMode as string | undefined) ?? inherited.system_prompt_mode,
    queued_ack_reaction: (ownQueuedAck as PersonaReaction | undefined) ?? inherited.queued_ack_reaction,
    ack_reaction: (ownAck as PersonaReaction | undefined) ?? inherited.ack_reaction,
    own_settings: ownSettingsOf(raw),
  }
}

// ---------------------------------------------------------------------------
// Persona loader: cross-persona rules
// ---------------------------------------------------------------------------

/** `personas[i]` plus the persona reference, naming the other persona in a cross-persona error. */
function renderIndexedPersonaRef(persona: Persona): string {
  return `personas[${persona.index}] ${renderPersonaRef(persona.name, persona.key)}`
}

const UNIQUE_NAMES_HINT = 'Persona names and keys must be unique.'

/**
 * How `later`'s name or key collides with `earlier`'s, as the error text
 * after the later persona's prefix, or undefined when they do not collide.
 * Compared by exact string equality. Names are JSON-quoted; keys are bare
 * (they are drawn from `a-z0-9_` only).
 */
function describeNameKeyCollision(earlier: Persona, later: Persona): string | undefined {
  const other = renderIndexedPersonaRef(earlier)
  if (later.name === earlier.name) {
    return `name ${JSON.stringify(later.name)} is duplicated: ${other} has the same name. ${UNIQUE_NAMES_HINT}`
  }
  if (later.key === earlier.key) {
    return `key ${later.key} is duplicated: ${other} has the same key. ${UNIQUE_NAMES_HINT}`
  }
  if (later.name === earlier.key) {
    return `name ${JSON.stringify(later.name)} equals the key of ${other}. ${UNIQUE_NAMES_HINT}`
  }
  if (later.key === earlier.name) {
    return `key ${later.key} equals the name of ${other}. ${UNIQUE_NAMES_HINT}`
  }
  return undefined
}

/**
 * first row: no persona's name or key may equal
 * another persona's name or key. A persona whose own name is its own key
 * does not collide with itself.
 *
 * Order: personas are scanned in array order; the first one whose name or
 * key equals an earlier persona's name or key is reported, against the
 * earliest such persona. Within a pair, a shared name is reported first, then
 * a shared key, then the later name equal to the earlier key, then the later
 * key equal to the earlier name. No file-system access.
 */
function checkUniqueNamesAndKeys(personas: readonly Persona[]): void {
  personas.forEach((later, j) => {
    for (const earlier of personas.slice(0, j)) {
      const collision = describeNameKeyCollision(earlier, later)
      if (collision !== undefined) throw ruleError(personaEntryStyle(later.name, later.index), collision)
    }
  })
}

/**
 * Whether two persona keys are prefix-related: one starts with the other,
 * equal keys included. Every name derived from a key is a fixed prefix
 * followed by the key (the tmux session `slack_bot_<key>`, the agent-director
 * instance ID `cscb_<key>`, the `persona=<key>` label), so two derived names
 * of one kind are prefix-related exactly when their keys are. Pure.
 */
export function personaKeysPrefixRelated(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a)
}

/** What `suggestNonPrefixingName` appends to a key; later tries number it (`_main_2`, `_main_3`, …). */
const NON_PREFIXING_NAME_SUFFIX = '_main'

/** The last number `suggestNonPrefixingName` tries (`<key>_main_99`). */
const NON_PREFIXING_NAME_LAST_TRY = 99

/**
 * A new name for the persona whose key is `key` that passes both cross-persona
 * key rules against `others`: its key (`personaKey`) is prefix-related to no
 * key in `others`, the name equals no key there and its key no name there.
 * The first of `<key>_main`, `<key>_main_2`, …, `<key>_main_99` that fits, or
 * undefined when none does. None does when a key in `others` is the start of
 * every candidate: a proper prefix of `key` (`d` for `dev`), or `key`
 * followed by the start of `_main` (`dev_`, `dev_m`, …, `dev_main`). A
 * candidate of up to 40 characters is its own key. Pure.
 *
 * @param key     The key of the persona to rename: the shorter of a
 *   prefix-related pair.
 * @param others  Every other persona's name and key, without that persona.
 */
export function suggestNonPrefixingName(
  key: string,
  others: readonly { name: string; key: string }[],
): string | undefined {
  for (let n = 1; n <= NON_PREFIXING_NAME_LAST_TRY; n++) {
    const name = n === 1 ? `${key}${NON_PREFIXING_NAME_SUFFIX}` : `${key}${NON_PREFIXING_NAME_SUFFIX}_${n}`
    const nameKey = personaKey(name)
    const fits = others.every(
      (other) => !personaKeysPrefixRelated(nameKey, other.key) && name !== other.key && nameKey !== other.name,
    )
    if (fits) return name
  }
  return undefined
}

const PREFIX_RELATED_KEYS_HINT =
  "No persona's key may start with another persona's key: rename one of the two so that neither key starts with the other."

/**
 * The prefix-related key rule's reason sentence: tmux
 * matches a session target by prefix unless it is written with `=`, so a
 * human's tmux command without `=` for one persona could reach another
 * persona's session. The one source of that sentence: the validation text
 * ({@link describePrefixRelatedKeys}) passes the shorter key's session name
 * and the longer key's session name; the operator docs' form passes
 * `slack_bot_dev` and "another persona's session", with `code` wrapping each
 * code span (`=` and the example command) in backticks. It is about a
 * human's command only, never about how CSCB or agent-director reach a
 * session. Pure.
 *
 * @param exampleSession  The session name in the example command
 *   (`tmux attach -t <exampleSession>`).
 * @param reaches  What that command could reach: the longer key's session
 *   name, or a description of it.
 * @param code  Formats a code span; default: the text unchanged.
 */
export function prefixRelatedKeysReason(
  exampleSession: string,
  reaches: string,
  code: (text: string) => string = (text) => text,
): string {
  return (
    `tmux matches a session target by prefix unless it is written with ${code('=')}, ` +
    `so a human's tmux command without ${code('=')} for one persona ` +
    `(for example ${code(`tmux attach -t ${exampleSession}`)}) could reach ${reaches}.`
  )
}

/**
 * The error text, after the later persona's prefix, for two personas whose
 * keys are prefix-related (and not equal: the unique-key rule runs first).
 * Names the earlier persona, says which key starts with which, gives the
 * rule's reason ({@link prefixRelatedKeysReason}, with the shorter key's
 * session name as the example and the longer key's as what it could reach),
 * and suggests a new name for the persona with the shorter key when
 * `suggestNonPrefixingName` finds one against every other persona in
 * `personas`.
 */
function describePrefixRelatedKeys(earlier: Persona, later: Persona, personas: readonly Persona[]): string {
  const other = renderIndexedPersonaRef(earlier)
  const laterIsLonger = later.key.startsWith(earlier.key)
  const [shorter, longer] = laterIsLonger ? [earlier, later] : [later, earlier]
  const relation = laterIsLonger
    ? `key ${later.key} starts with the key of ${other}.`
    : `key ${later.key} is the start of the key of ${other}.`
  const why = prefixRelatedKeysReason(personaTmuxSessionName(shorter.key), personaTmuxSessionName(longer.key))
  const suggestion = suggestNonPrefixingName(shorter.key, personas.filter((p) => p !== shorter))
  const example =
    suggestion === undefined
      ? ''
      : ` For example, rename ${renderIndexedPersonaRef(shorter)} to ${renderPersonaRef(suggestion)}.`
  return `${relation} ${why} ${PREFIX_RELATED_KEYS_HINT}${example}`
}

/**
 * No persona's key may be a prefix of another persona's key (
 * follow-up; reason, {@link prefixRelatedKeysReason}).
 * tmux matches a session target by prefix unless it is written with `=`, so
 * with keys `dev` and `dev_2` a human's `tmux attach -t slack_bot_dev`
 * could reach `slack_bot_dev_2`. The instance IDs (`cscb_<key>`) stand in
 * the same relation, so this one rule covers them too.
 *
 * Order: personas are scanned in array order; the first one whose key is
 * prefix-related to an earlier persona's key is reported, against the
 * earliest such persona. Runs after `checkUniqueNamesAndKeys`, so equal keys
 * keep that rule's message. Runs in record mode too: the relation depends on
 * the names alone, so unlike a shared path it can't arise between an apply
 * and a start, and a record that has it (written before this rule) stops the
 * start like any invalid record. No file-system access.
 */
function checkPrefixRelatedKeys(personas: readonly Persona[]): void {
  personas.forEach((later, j) => {
    for (const earlier of personas.slice(0, j)) {
      if (!personaKeysPrefixRelated(earlier.key, later.key)) continue
      throw ruleError(personaEntryStyle(later.name, later.index), describePrefixRelatedKeys(earlier, later, personas))
    }
  })
}

/** The per-persona paths that no two personas may share, in the order they are checked. */
const UNIQUE_PERSONA_PATH_SETTINGS = ['working_directory', 'credentials_file'] as const

type UniquePersonaPathSetting = (typeof UNIQUE_PERSONA_PATH_SETTINGS)[number]

/**
 * Reject the first persona whose `setting` has the same comparison form
 * (`resolveRealPath`) as an earlier persona's, against the earliest such
 * persona. Persona paths are stored tilde-expanded and `path.resolve`d
 * (`parsePersonaPath`), so `~/x` against its absolute form, a trailing slash
 * or `..` already yield the same string and get the short message. Only when
 * the two stored paths differ, which only a symlink can cause, does the error
 * show both and the shared real path. Paths are the one value these errors
 * echo: they have already passed the persona path rule.
 */
function rejectSharedRealPath(personas: readonly Persona[], setting: UniquePersonaPathSetting): void {
  const firstByRealPath = new Map<string, Persona>()
  for (const persona of personas) {
    const path = persona[setting]
    const realPath = resolveRealPath(path)
    const earlier = firstByRealPath.get(realPath)
    if (earlier === undefined) {
      firstByRealPath.set(realPath, persona)
      continue
    }
    const other = renderIndexedPersonaRef(earlier)
    const why =
      earlier[setting] === path
        ? `${setting} ${JSON.stringify(path)} is also the ${setting} of ${other}.`
        : `${setting} ${JSON.stringify(path)} is also the ${setting} of ${other}: its ${setting} ` +
          `${JSON.stringify(earlier[setting])} and this one both resolve to ${JSON.stringify(realPath)}.`
    throw ruleError(personaEntryStyle(persona.name, persona.index), `${why} Each persona needs its own ${setting}.`)
  }
}

/**
 * The real-path collision step: no two personas may share a
 * `working_directory`, then no two may share a `credentials_file`, each
 * compared by real path with a lexical fallback (`resolveRealPath`), so a
 * symlink to another persona's path, or `~/x` against its absolute form, is a
 * duplicate. Per setting, personas are scanned in array order and the first
 * collision is reported against the earliest persona sharing the path. One
 * persona's working directory against another's credentials file, or a
 * persona's own two paths, is not a collision.
 *
 * Resolves paths only: never requires them to exist and never opens, reads,
 * creates or writes a file. Kept as its own step so a start from the record
 * can treat these collisions differently without restructuring the loader.
 */
function checkRealPathCollisions(personas: readonly Persona[]): void {
  for (const setting of UNIQUE_PERSONA_PATH_SETTINGS) rejectSharedRealPath(personas, setting)
}

/** How `resolvePersonaConfig` validates. */
export interface ResolvePersonaConfigOptions {
  /**
   * Record mode (record-start part): validate a start's
   * `config.json.last-applied`. Skips only the real-path collision step
   * (step 9): at a start from the record, two personas sharing a
   * `working_directory` or a `credentials_file` are a bring-up failure of each
   * persona involved, not a validation error. Every other rule runs
   * unchanged. Default false.
   */
  record?: boolean
  /**
   * The environment the crontable's default reads `SLACK_STATE_DIR` and
   * `XDG_CONFIG_HOME` from (`resolveDefaultCronTablePath`).
   * Defaults to `process.env`, read at call time only.
   */
  env?: NodeJS.ProcessEnv
}

// ---------------------------------------------------------------------------
// Persona loader: entry point
// ---------------------------------------------------------------------------

/**
 * Resolve an already-parsed persona configuration: apply defaults, expand
 * paths and validate, throwing on the first violation. It resolves persona
 * paths to real paths for the collision rules (step 9) but never opens, reads,
 * creates or writes a file and never requires a path to exist, so the reload
 * path can validate pending content with it.
 *
 * Check order:
 *   1. the value is a JSON object;
 * 2. `routes` (any value), `default_route` or
 *      `default_dm_session` present → the conversion message, before any
 *      other check;
 *   3. unknown top-level keys (key names only, and only plain setting names:
 * `describeUnknownKeys`; the rename message);
 *   4. `personas` present and an array (it may be empty);
 * 5. server-wide settings defaulted and validated, the `allow_invited_channels` switch among them;
 *   6. each persona entry in array order, by the rules of the channel mode
 *      this configuration's own switch picks (see `parsePersonaEntry`;
 * to), inheriting the resolved top-level
 *      `claude_config_dir`, `stop_hook_bootstrap`, `append_system_prompt_file`,
 *      `system_prompt_mode`, `queued_ack_reaction` and `ack_reaction` where
 *      the entry does not set its own;
 * 7. the cross-persona name/key rule (see
 *      `checkUniqueNamesAndKeys`): no name or key equal to another persona's
 *      name or key;
 * 8. the prefix-related key rule (follow-up, see
 *      `checkPrefixRelatedKeys`): no key that starts with another persona's
 *      key;
 * 9. the real-path collision step (see
 *      `checkRealPathCollisions`): no shared `working_directory`, then no
 *      shared `credentials_file`, compared by `resolveRealPath`. Skipped in
 *      record mode (`options.record`).
 *
 * Steps 7 to 9 run only after every entry has parsed, so a per-entry
 * violation anywhere is reported before any cross-persona one. They apply
 * unchanged in both channel modes. Cross-persona errors echo
 * each name involved as written.
 *
 * Every candidate (a start's configuration or record, a reload tick's
 * pending configuration) is validated here by the mode its own switch picks,
 * never by the mode of the configuration in effect.
 *
 * @param raw        The parsed JSON value of the configuration file.
 * @param configDir  Directory of the configuration file; the cron log's default sits under it, and
 *   the crontable's when `SLACK_STATE_DIR` is set (`resolveDefaultCronTablePath`).
 * @param home       Home directory for every `~` (persona and top-level paths and the
 *   `mcp_config_path` default) and for the crontable's default. Defaults to the OS home,
 *   read at call time only.
 * @param options    Record mode and the environment; see `ResolvePersonaConfigOptions`.
 */
export function resolvePersonaConfig(
  raw: unknown,
  configDir: string,
  home: string = homedir(),
  options: ResolvePersonaConfigOptions = {},
): PersonaConfig {
  const style = PERSONA_RULE_STYLE
  if (!isJsonObject(raw)) {
    throw ruleError(style, `the configuration must be a JSON object, got ${jsonTypeName(raw)}.`)
  }
  for (const key of PRE_PERSONA_KEYS) {
    if (Object.hasOwn(raw, key)) throw ruleError(style, prePersonaConversionMessage(key))
  }
  rejectUnknownTopLevelKeys(raw, PERSONA_TOP_LEVEL_KEY_SET, style)

  const entries = raw['personas']
  if (entries === undefined) {
    throw ruleError(style, 'personas is required: an array of persona entries, which may be empty.')
  }
  if (!Array.isArray(entries)) {
    throw ruleError(style, `personas must be an array, got ${jsonTypeName(entries)}.`)
  }

  const settings = resolvePersonaServerSettings(raw, configDir, home, options.env ?? process.env)
  const inherited: InheritedPersonaSettings = {
    claude_config_dir: settings.claude_config_dir,
    stop_hook_bootstrap: settings.stop_hook_bootstrap,
    append_system_prompt_file: settings.append_system_prompt_file,
    system_prompt_mode: settings.system_prompt_mode,
    queued_ack_reaction: settings.queued_ack_reaction ?? DEFAULT_QUEUED_ACK_REACTION,
    ack_reaction: settings.ack_reaction ?? DEFAULT_ACK_REACTION,
  }
  const mode = channelModeOf(settings)
  const personas = entries.map((entry: unknown, index) => parsePersonaEntry(entry, index, inherited, mode, home))

  // Cross-persona rules, only once every entry has parsed so
  // per-entry violations are reported first.
  checkUniqueNamesAndKeys(personas)
  checkPrefixRelatedKeys(personas)
  if (options.record !== true) checkRealPathCollisions(personas)

  return { ...settings, personas }
}

// ---------------------------------------------------------------------------
// Server paths
// ---------------------------------------------------------------------------

/**
 * The server's state directory, the one definition of the default: `SLACK_STATE_DIR` (made absolute) when it is set and non-empty,
 * otherwise `<XDG config dir>/claude-slack-channel-bots` (`resolveXdgConfigHome`), so
 * `~/.config/claude-slack-channel-bots` unless `XDG_CONFIG_HOME` names another directory.
 * `config.json`, its `.pending`, `.apply` and `.last-applied` files,
 * `channel-delivery.json`, the logs, the PID file and the crontable all live
 * here. The default sits outside `~/.claude` because
 * Claude Code asks the user before every write under `.claude`, which stalled
 * every unattended configuration change by an agent. Releases up to 0.13
 * kept it in the `slack` directory under `~/.claude/channels`, and 0.14.0 and
 * 0.15.0 in `<XDG config dir>/cscb`;
 * `src/state-dir-migration.ts` moves an existing one at the server's start
 * and leaves a symbolic link at each old name. The variable and the home
 * directory are read at call time, never at import.
 *
 * Pure: touches no file. A command that runs before the server's first start
 * on the new default must not use it as is (it would find an empty folder
 * while the real configuration is still in the old directory); those use
 * `resolveCliStateDir` in `src/state-dir-migration.ts`.
 *
 * @param home  Home directory; defaults to the OS home, read only when needed.
 * @param env   Environment to read `SLACK_STATE_DIR` and `XDG_CONFIG_HOME` from; defaults to `process.env`.
 */
export function resolveServerStateDir(home?: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env[STATE_DIR_ENV]
  if (fromEnv) return resolve(fromEnv)
  return join(resolveXdgConfigHome(home, env), CSCB_XDG_DIR_NAME)
}

/** Whether `SLACK_STATE_DIR` moves the state directory: set and non-empty, as `resolveServerStateDir` reads it. */
export function isStateDirOverridden(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[STATE_DIR_ENV])
}

/**
 * The user's XDG configuration directory: `XDG_CONFIG_HOME` when it is an
 * absolute path, otherwise `<home>/.config`. An empty or relative value is
 * ignored, as the XDG Base Directory specification says. Read at call time.
 *
 * @param home  Home directory; defaults to the OS home, read only when needed.
 * @param env   Environment to read `XDG_CONFIG_HOME` from; defaults to `process.env`.
 */
export function resolveXdgConfigHome(home?: string, env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env[XDG_CONFIG_HOME_ENV]
  if (fromEnv !== undefined && isAbsolute(fromEnv)) return resolve(fromEnv)
  return join(home ?? homedir(), '.config')
}

/**
 * The crontable's default path, used when `cron_table_path` is absent. The one definition of the default, used by the loader.
 *
 * - `SLACK_STATE_DIR` unset (a default install): `<XDG config dir>/claude-slack-channel-bots/crontab`
 *   (`resolveXdgConfigHome`), so `~/.config/claude-slack-channel-bots/crontab` unless
 *   `XDG_CONFIG_HOME` names another directory: the default state directory
 *   (`resolveServerStateDir`), outside `~/.claude`, which Claude Code asks
 *   the user about before every write.
 * - `SLACK_STATE_DIR` set: `<config dir>/crontab`, beside the loaded
 *   `config.json`, in the state directory. The variable isolates an install (a
 *   second server, a test or CI run), so its schedules stay with the rest of
 *   its state and never share the per-user default.
 *
 * Touches no file; reads `process.env` only when `env` is absent and the OS
 * home only when `home` is absent and needed.
 *
 * @param configDir  Directory of the configuration file.
 * @param home       Home directory; defaults to the OS home, read only when needed.
 * @param env        Environment to read `SLACK_STATE_DIR` and `XDG_CONFIG_HOME` from;
 *   defaults to `process.env`.
 */
export function resolveDefaultCronTablePath(
  configDir: string,
  home?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (isStateDirOverridden(env)) return resolve(configDir, CRON_TABLE_FILE_NAME)
  return resolve(resolveServerStateDir(home, env), CRON_TABLE_FILE_NAME)
}

/**
 * The configuration file the server loads: `config.json` in
 * the state directory (`resolveServerStateDir`). With `SLACK_STATE_DIR` unset
 * this is `~/.config/claude-slack-channel-bots/config.json`. The one definition of the
 * location: the server and the CLI both use it. Computed at call time.
 *
 * @param home  Home directory; defaults to the OS home, read only when needed.
 * @param env   Environment to read `SLACK_STATE_DIR` from; defaults to `process.env`.
 */
export function resolveServerConfigPath(home?: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveServerStateDir(home, env), CONFIG_FILE_NAME)
}

// ---------------------------------------------------------------------------
// I/O wrappers
// ---------------------------------------------------------------------------

/**
 * `PersonaConfigReadError.code` for a path that exists but is not a regular
 * file (a FIFO, socket or device, after following symlinks). Not an errno
 * code: worded so that the start's "cannot be read (<code>)" reads as the
 * reason.
 */
export const CONFIG_NOT_REGULAR_FILE_CODE = 'not a regular file'

/**
 * The largest file the shared readers read, in bytes (64 KiB): the persona
 * configuration file, the last-applied record, `config.json.pending` and
 * `config.json.apply` (`readPersonaConfigBytes`), and a credentials file
 * (`readCredentialsFile` in `persona-credentials.ts`). A larger file is
 * refused as unreadable and never read past `MAX_RELOAD_FILE_BYTES + 1`
 * bytes. No legitimate capped file comes near it; the cap bounds the memory
 * and hashing work a file grown by mistake could cost. Applied in the readers
 * rather than by one caller, so the start, the bring-up and the reload tick
 * see the same outcome (and the same credentials digest marker) for one file.
 * Three reads are exempt (`readPersonaConfigBytes` with `uncapped`): the
 * file guard's read of the configuration file (`credentialsFilesToProtect`);
 * the start's read of the retired-key record (`loadRetiredKeyStore` in
 * `retired-keys.ts`), a file only the server writes that can legitimately
 * grow past the cap, read once at start and never hashed or compared; and
 * the start's read of the stored-choice file (`loadChannelDeliveryStore` in
 * `src/channel-delivery.ts`), likewise written only by the
 * server, read once at start, and parsed only, never hashed or compared.
 */
export const MAX_RELOAD_FILE_BYTES = 64 * 1024

/** `MAX_RELOAD_FILE_BYTES` as worded in messages: `64 KiB`. */
export const MAX_RELOAD_FILE_SIZE_TEXT = `${MAX_RELOAD_FILE_BYTES / 1024} KiB`

/**
 * The code of a read refused because the file is larger than
 * `MAX_RELOAD_FILE_BYTES` (`PersonaConfigReadError.code`). An errno name, so
 * it passes the safe-code check wherever a code is echoed; messages word it
 * as "larger than the 64 KiB limit" rather than echoing the bare code.
 */
export const FILE_TOO_LARGE_CODE = 'EFBIG'

/**
 * Read at most `maxBytes` bytes from the start of the file behind an open
 * descriptor, stopping at end of file. Never reads more than `maxBytes`, so a
 * file that is larger (or grows while it is read) costs at most that much.
 * Returns a buffer of exactly the bytes read. Throws an errno-style error
 * (with `code`) on failure. The real-fs bounded read of both shared readers;
 * `maxBytes` defaults to one byte more than the readers' limit. A `maxBytes`
 * of `Infinity` is an unbounded read: the whole file, to end of file
 * (`readPersonaConfigBytes` with `uncapped`).
 */
export function readFdAtMost(fd: number, maxBytes: number = MAX_RELOAD_FILE_BYTES + 1): Buffer {
  if (maxBytes === Infinity) return readFileSync(fd)
  const scratch = Buffer.alloc(maxBytes)
  let filled = 0
  while (filled < maxBytes) {
    const n = readSync(fd, scratch, filled, maxBytes - filled, filled)
    if (n === 0) break
    filled += n
  }
  return Buffer.from(scratch.subarray(0, filled))
}

/**
 * `readPersonaConfigBytes` could not read the file (missing, unreadable, a
 * directory, not a regular file, larger than the limit, …). The message names
 * the path; `code` is the errno code when the read error carried a safe one
 * (`EISDIR` for a directory), `FILE_TOO_LARGE_CODE` for a file larger than
 * `MAX_RELOAD_FILE_BYTES`, or `CONFIG_NOT_REGULAR_FILE_CODE` for a FIFO,
 * socket or device.
 */
export class PersonaConfigReadError extends Error {
  readonly code: string | undefined

  constructor(message: string, code: string | undefined) {
    super(message)
    this.name = 'PersonaConfigReadError'
    this.code = code
  }
}

/**
 * The file-system calls `readPersonaConfigBytes` makes. The real file system
 * (`DEFAULT_PERSONA_CONFIG_FS`) is the default; callers may override any
 * subset. Tests use it to simulate a FIFO or a device (`fstatFile` reporting
 * neither a file nor a directory) or a failing open or read (throw an
 * errno-style error with `code`) without creating one.
 */
export interface PersonaConfigFs {
  /**
   * Open the path read-only and non-blocking (`O_RDONLY | O_NONBLOCK`,
   * following symlinks), so opening a FIFO never waits for a writer. Returns
   * the descriptor. Throws an errno-style error (with `code`) on failure.
   */
  openFile(path: string): number
  /**
   * Stat an open descriptor. `size` is the file's size in bytes; the reader
   * refuses a file larger than `MAX_RELOAD_FILE_BYTES` before reading it. An
   * override may omit `size`: the bounded read (`readFileFd`) enforces the
   * limit either way. Throws an errno-style error (with `code`) on failure.
   */
  fstatFile(fd: number): { isFile(): boolean; isDirectory(): boolean; size?: number }
  /**
   * Read at most `maxBytes` bytes from the start of the file behind an open
   * descriptor (`readFdAtMost`). The reader asks for one byte more than the
   * limit, so it can tell a file over the limit (even one that grew after the
   * stat) and never reads the rest. An override that returns more than
   * `maxBytes` bytes is still refused as over the limit. `maxBytes` defaults
   * to `MAX_RELOAD_FILE_BYTES + 1`, so a caller that omits it still gets a
   * bounded read. An uncapped read (`ReadPersonaConfigBytesOptions.uncapped`)
   * passes `Infinity`: read the whole file. Throws an errno-style error (with
   * `code`) on failure.
   */
  readFileFd(fd: number, maxBytes?: number): Buffer
  /** Close a descriptor opened by `openFile`. A failure is ignored. */
  closeFile(fd: number): void
}

/** How `readPersonaConfigBytes` reads. */
export interface ReadPersonaConfigBytesOptions {
  /**
   * Read the whole file, with no `MAX_RELOAD_FILE_BYTES` cap. Queue journals also read in full. Only three configuration reads
   * set it: the file guard's read (`credentialsFilesToProtect`), the
   * start's read of the retired-key record (`loadRetiredKeyStore`), and the
   * start's read of the stored-choice file (`loadChannelDeliveryStore` in
   * `src/channel-delivery.ts`); every other caller is capped.
   * Stat-first applies all the same: a directory or a non-regular file is
   * refused and never read.
   */
  uncapped?: boolean
}

/** The real file system for `readPersonaConfigBytes`, looked up at call time. */
export const DEFAULT_PERSONA_CONFIG_FS: PersonaConfigFs = {
  openFile: (path) => openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK),
  fstatFile: (fd) => fstatSync(fd),
  readFileFd: (fd, maxBytes) => readFdAtMost(fd, maxBytes),
  closeFile: (fd) => closeSync(fd),
}

/** How `parsePersonaConfigBytes` resolves and validates. */
export interface ParsePersonaConfigBytesOptions extends ResolvePersonaConfigOptions {
  /** Home directory for every `~`; defaults to the OS home, read at call time only. */
  home?: string
}

/**
 * The malformed-JSON error for `text`: names `source` and where the text
 * first stops being JSON, and echoes none of it.
 */
function malformedJsonMessage(text: string, source: string): string {
  const offset = jsonSyntaxErrorOffset(text)
  // `JSON.parse` failed, so the scan finds an offset; without one (never
  // expected) the message names no position rather than a wrong one.
  if (offset === undefined) return `loadPersonaConfig: malformed JSON in "${source}".`
  const { line, column } = positionAt(text, offset)
  return `loadPersonaConfig: malformed JSON in "${source}" at line ${line}, column ${column}.`
}

/**
 * Parse and validate a persona configuration from the exact bytes (or text)
 * that were read, so the bytes that get recorded or applied are the bytes
 * that were checked. The one JSON-parse path of the persona
 * loader: `loadPersonaConfig` reads a file and delegates here, and the
 * start's record and configuration file are validated here from bytes read
 * once.
 *
 * Errors name `source` (the file the bytes came from):
 * - malformed JSON: `loadPersonaConfig: malformed JSON in "<source>" at line
 *   <L>, column <C>.`, a 1-based position of the first invalid character and
 *   none of the parser's text, which can quote file content such as a pasted
 * token;
 * - any validation failure: `loadPersonaConfig: invalid persona config in
 *   "<source>": <cause>` (see `resolvePersonaConfig`).
 *
 * Bytes are decoded as UTF-8 exactly as `readFileSync(path, 'utf-8')` does
 * (a byte order mark is kept, and rejected by the parser). Free of side
 * effects: never reads, writes or creates a file, and never reads a
 * credentials file.
 *
 * @param bytes      The configuration's bytes, or its text.
 * @param source     The path to name in errors; used only as a label.
 * @param configDir  Directory of the configuration file; the cron path defaults derive from it
 *   (`resolvePersonaConfig`).
 * @param options    `home` for `~`, record mode and the environment (`ResolvePersonaConfigOptions`).
 */
export function parsePersonaConfigBytes(
  bytes: Uint8Array | string,
  source: string,
  configDir: string,
  options: ParsePersonaConfigBytesOptions = {},
): PersonaConfig {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf-8')

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(malformedJsonMessage(text, source))
  }

  try {
    return resolvePersonaConfig(parsed, configDir, options.home, { record: options.record, env: options.env })
  } catch (err) {
    const cause = err instanceof Error ? err.message : String(err)
    throw new Error(`loadPersonaConfig: invalid persona config in "${source}": ${cause}`)
  }
}

/**
 * Read a persona configuration file's bytes once. A read failure is a
 * `PersonaConfigReadError` naming the path, with the errno code when the
 * error carried a safe one.
 *
 * Stat-first, as `checkPersonaCredentials` reads a credentials file: the file
 * is opened once, read-only and non-blocking, its descriptor is stat'ed, and
 * only a regular file is read, through the same descriptor (so the file
 * checked is the file read). A directory fails with `EISDIR`; any other
 * non-regular file (a FIFO, socket or device, after following symlinks) fails
 * with `CONFIG_NOT_REGULAR_FILE_CODE` and is never read: a FIFO would block
 * the read forever and a device such as `/dev/zero` would never end.
 *
 * Size cap: a regular file larger than `MAX_RELOAD_FILE_BYTES` (64 KiB) fails
 * with `FILE_TOO_LARGE_CODE`, worded "larger than the 64 KiB limit" and
 * carrying no file content. It is refused on the stat's size before any read,
 * and the read itself is bounded (at most `MAX_RELOAD_FILE_BYTES + 1` bytes),
 * so a file that grows after the stat, or a stat that under-reports, is still
 * refused and never read in full.
 *
 * The exception is `options.uncapped`, which reads the whole file with no size
 * limit (stat-first applies). Three reads set it: the file guard
 * (`credentialsFilesToProtect`), which must never protect fewer credentials
 * files because the configuration file grew past the cap; the start's read
 * of the retired-key record (`loadRetiredKeyStore` in `retired-keys.ts`), a
 * file only the server writes, which grows with every retired key until a
 * clear or a restore removes it, is read once at start and is never hashed or
 * compared, so a record past the cap is still one the server wrote and must
 * not stop the start; and the start's read of the stored-choice file
 * (`loadChannelDeliveryStore` in `src/channel-delivery.ts`),
 * which only the server writes, which is read once at start, and whose bytes
 * are parsed only, never hashed or compared. Every other caller (the start's
 * configuration file, the last-applied record, the pending and apply files,
 * the reload tick) is capped.
 *
 * @param configPath  Absolute path of the file.
 * @param fs          File-system overrides; unset operations use `DEFAULT_PERSONA_CONFIG_FS`.
 * @param options `uncapped` for the file guard's, the retired-key record's and the stored-choice file's reads only.
 */
export function readPersonaConfigBytes(
  configPath: string,
  fs?: Partial<PersonaConfigFs>,
  options: ReadPersonaConfigBytesOptions = {},
): Buffer {
  const io: PersonaConfigFs = { ...DEFAULT_PERSONA_CONFIG_FS, ...fs }
  const failure = (cause: string, code: string | undefined) =>
    new PersonaConfigReadError(`loadPersonaConfig: cannot read persona config at "${configPath}": ${cause}`, code)
  const errnoFailure = (err: unknown) => failure(err instanceof Error ? err.message : String(err), readErrnoCode(err))
  const tooLarge = () => failure(`it is larger than the ${MAX_RELOAD_FILE_SIZE_TEXT} limit`, FILE_TOO_LARGE_CODE)

  let fd: number
  try {
    fd = io.openFile(configPath)
  } catch (err) {
    throw errnoFailure(err)
  }
  try {
    let stats: ReturnType<PersonaConfigFs['fstatFile']>
    try {
      stats = io.fstatFile(fd)
    } catch (err) {
      throw errnoFailure(err)
    }
    if (stats.isDirectory()) throw failure('it is a directory', 'EISDIR')
    if (!stats.isFile()) throw failure(`it is ${CONFIG_NOT_REGULAR_FILE_CODE}`, CONFIG_NOT_REGULAR_FILE_CODE)
    const uncapped = options.uncapped === true
    if (!uncapped && typeof stats.size === 'number' && stats.size > MAX_RELOAD_FILE_BYTES) throw tooLarge()
    let bytes: Buffer
    try {
      bytes = io.readFileFd(fd, uncapped ? Infinity : MAX_RELOAD_FILE_BYTES + 1)
    } catch (err) {
      throw errnoFailure(err)
    }
    if (!uncapped && bytes.length > MAX_RELOAD_FILE_BYTES) throw tooLarge()
    return bytes
  } finally {
    try {
      io.closeFile(fd)
    } catch {
      // Nothing to report: the descriptor is gone either way.
    }
  }
}

/**
 * Reads a persona configuration file once, parses it and returns the
 * validated PersonaConfig (`parsePersonaConfigBytes` in default mode, over the
 * bytes read). Read, parse and validation failures are rethrown naming the
 * path; a read failure is a `PersonaConfigReadError`.
 *
 * Read-only: the file is opened for reading only and
 * nothing is ever written, renamed, created or converted. A malformed-JSON
 * error gives the line and column and omits the parser's detail, which can
 * quote file content such as a pasted token.
 *
 * @param path  Path to the configuration file; `~` is expanded under `home`.
 * @param home  Home directory for every `~`; defaults to the OS home, read at call time only.
 */
export function loadPersonaConfig(path: string, home?: string): PersonaConfig {
  const configPath = resolve(expandTildeWith(path, home))
  return parsePersonaConfigBytes(readPersonaConfigBytes(configPath), configPath, dirname(configPath), { home })
}

/** errno codes meaning the configuration file does not exist (ENOTDIR: an ancestor is not a directory). */
const MISSING_CONFIG_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR'])

/** Whether a read error's errno code means the file does not exist. */
export function isMissingConfigCode(code: string | undefined): boolean {
  return code !== undefined && MISSING_CONFIG_CODES.has(code)
}

/**
 * What is wrong with a file `readPersonaConfigBytes` could not read, as the
 * predicate after the file's name: `does not exist`, `is larger than the 64
 * KiB limit` (`FILE_TOO_LARGE_CODE`), or `cannot be read` with the code in
 * parentheses when there is one. Carries no file content. The one wording of
 * a read failure for the start, the reload tick's invalid candidate and any
 * other message that names a configuration, record, pending or apply file.
 */
export function configReadFailurePredicate(code: string | undefined): string {
  if (isMissingConfigCode(code)) return 'does not exist'
  if (code === FILE_TOO_LARGE_CODE) return `is larger than the ${MAX_RELOAD_FILE_SIZE_TEXT} limit`
  return `cannot be read${code !== undefined ? ` (${code})` : ''}`
}

/**
 * The start's message for a configuration file it cannot read:
 * names the path, says whether it does not exist, is larger than the 64 KiB
 * limit or cannot be read (with the errno code), and that the server requires
 * the configuration file to start.
 */
export function configFileReadFailureMessage(configPath: string, code: string | undefined): string {
  return `The configuration file "${configPath}" ${configReadFailurePredicate(code)}. The server requires the configuration file to start.`
}

/** An errno code that is safe to echo: `E` plus upper-case letters and digits. */
const SAFE_ERRNO_CODE_RE = /^E[A-Z0-9]+$/

/** The `code` of an errno-style error when it is a safe errno identifier. */
export function readErrnoCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const code = (err as { code?: unknown }).code
  return typeof code === 'string' && SAFE_ERRNO_CODE_RE.test(code) ? code : undefined
}
