/**
 * persona-identity.ts — Persona key rule and the identifiers derived from it.
 *
 * A persona is addressed everywhere by its key. This module
 * owns the key rule, the persona-reference rendering used by logs, previews
 * and errors, the name-or-key target resolver used
 * by `/interject` and the crontable, and the pure derivations of every
 * agent-director and tmux identifier a persona gets: instance
 * ID, tmux session name, labels (including the `config_dir` label and the
 * `model` and `effort` Start Labels), the spawn-environment values and the
 * Persona Prompt File's path.
 *
 * Pure module: no module-scope side effects, no file-system
 * or environment access, and nothing reads the home directory at import.
 * Only tilde expansion (`expandTilde`, the one tilde rule, which `config.ts`
 * delegates to) and the `config_dir` derivations consult a home directory,
 * which callers may inject; the OS home is read at call time only when none
 * is given.
 * Must not import `config.ts` (the persona config loader imports this
 * module), the server, the session manager or the agent-director client.
 *
 * SPDX-License-Identifier: MIT
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { agentProfileFor, CLAUDE_PROFILE, type AgentProfile, type SpawnEnvironmentPolicy, type SupportedPersonaAgentFields } from './agent-profiles.ts'

// ---------------------------------------------------------------------------
// Persona key constants
// ---------------------------------------------------------------------------

/** Longest name that is its own key, and the length a normalised stem is truncated to. */
export const PERSONA_KEY_MAX_STEM_LENGTH = 40

/** Number of lowercase hex digits of SHA-256 appended to a normalised key. */
export const PERSONA_KEY_SUFFIX_LENGTH = 8

/** Longest possible key: a full stem, `_`, and the hex suffix (49). */
export const PERSONA_KEY_MAX_LENGTH = PERSONA_KEY_MAX_STEM_LENGTH + 1 + PERSONA_KEY_SUFFIX_LENGTH

/** A name matching this pattern is its own key. */
export const PERSONA_KEY_IN_FORM_RE: RegExp = new RegExp(`^[a-z0-9_]{1,${PERSONA_KEY_MAX_STEM_LENGTH}}$`)

/**
 * Every persona key matches this pattern, hashed keys included (up to
 * `PERSONA_KEY_MAX_LENGTH`). Validate a key with it before using it in a path;
 * `PERSONA_KEY_IN_FORM_RE` only says whether a name is its own key.
 */
export const PERSONA_KEY_RE: RegExp = new RegExp(`^[a-z0-9_]{1,${PERSONA_KEY_MAX_LENGTH}}$`)

// ---------------------------------------------------------------------------
// Derived-identifier constants
// ---------------------------------------------------------------------------

/** Prefix of every persona's agent-director `instance_id`; the `cscb_` anchor of `PERMISSION_ACTION_ID_RE`. */
export const PERSONA_INSTANCE_ID_PREFIX = 'cscb_'

/** Prefix of every persona's tmux session name. */
export const PERSONA_TMUX_SESSION_PREFIX = 'slack_bot_'

/** Label marking an agent-director row as belonging to CSCB. */
export const SERVICE_LABEL = 'service=cscb'

/** Label-map key identifying the CSCB server's canonical state directory. */
export const CSCB_SERVER_LABEL_KEY = 'cscb_server'

/** Length of the state-directory hash, independent of persona config labels. */
const CSCB_SERVER_HASH_LENGTH = 12

/** Label-map key of the label carrying the persona key (`persona`). */
export const PERSONA_LABEL_KEY = 'persona'

/** Prefix of the label carrying the persona key. */
export const PERSONA_LABEL_PREFIX = `${PERSONA_LABEL_KEY}=`

/** Prefix of the label carrying the hashed effective claude_config_dir. */
export const CONFIG_DIR_LABEL_PREFIX = 'config_dir='

/** Number of lowercase hex digits of SHA-256 used as the `config_dir` label value. */
export const CONFIG_DIR_HASH_LENGTH = 12

/** Directory, relative to the home directory, that an unconfigured claude_config_dir resolves to. */
export const DEFAULT_CLAUDE_CONFIG_SUBDIR = '.claude'

/** Label-map key of the Start Label carrying the hashed `model` a conversation started with (`model`). */
export const MODEL_LABEL_KEY = 'model'

/** Prefix of the Start Label carrying the hashed `model`. */
export const MODEL_LABEL_PREFIX = `${MODEL_LABEL_KEY}=`

/** Label-map key of the Start Label carrying the `effort` a conversation started with (`effort`). */
export const EFFORT_LABEL_KEY = 'effort'

/** Prefix of the Start Label carrying the `effort`. */
export const EFFORT_LABEL_PREFIX = `${EFFORT_LABEL_KEY}=`

/** A Start Label's key: `model` or `effort`, which are also the persona keys whose values they record. */
export type StartLabelKey = typeof MODEL_LABEL_KEY | typeof EFFORT_LABEL_KEY

/** File-name prefix of every Persona Prompt File (`bot-system-prompt.<key>.md`). */
export const PERSONA_PROMPT_FILE_PREFIX = 'bot-system-prompt.'

/** File-name suffix of every Persona Prompt File. */
export const PERSONA_PROMPT_FILE_SUFFIX = '.md'

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/** Hash an already canonical absolute state-directory path, without filesystem access. */
export function cscbServerLabelValue(canonicalStateDir: string): string {
  return sha256Hex(canonicalStateDir).slice(0, CSCB_SERVER_HASH_LENGTH)
}

// ---------------------------------------------------------------------------
// Tilde expansion (the one tilde rule; `config.ts` delegates here)
// ---------------------------------------------------------------------------

/**
 * Replace a leading `~` in a path with a home directory. Only exactly `~` or
 * a leading `~/` is expanded; any other `~` form (`~user`, a `~` later in the
 * path) is returned unchanged, as is a path without one.
 *
 * @param path  The path to expand.
 * @param home  Home directory to substitute. When omitted, the OS home is read
 *   at call time, and only if the path needs it.
 */
export function expandTilde(path: string, home?: string): string {
  if (path === '~') return home ?? homedir()
  if (path.startsWith('~/')) return (home ?? homedir()) + path.slice(1)
  return path
}

// ---------------------------------------------------------------------------
// Persona key and reference rendering
// ---------------------------------------------------------------------------

/**
 * Derive a persona's key from its name.
 *
 * A name of 1–40 characters drawn only from `a-z`, `0-9` and `_` is returned
 * unchanged. Any other name is lower-cased, each run of characters outside
 * `a-z0-9_` is replaced by one `_`, leading and trailing `_` are trimmed, the
 * result is truncated to 40 characters, and `_` plus the first 8 hex digits
 * of the SHA-256 of the original UTF-8 name is appended. When nothing remains
 * after trimming, the key is the 8 hex digits alone. The stem is not trimmed
 * again after truncation, so a truncation ending in `_` yields `__` before
 * the suffix.
 *
 * Never throws and never validates: rejecting an empty name is the loader's job.
 */
export function personaKey(name: string): string {
  if (PERSONA_KEY_IN_FORM_RE.test(name)) return name
  const suffix = sha256Hex(name).slice(0, PERSONA_KEY_SUFFIX_LENGTH)
  const stem = name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, PERSONA_KEY_MAX_STEM_LENGTH)
  return stem === '' ? suffix : `${stem}_${suffix}`
}

/**
 * Render a persona reference for logs, previews and errors: the name JSON-quoted, with the key beside it.
 *
 * Format: `<JSON.stringify(name)> (key=<key>)`, e.g. `"Ops Bot" (key=ops_bot_1a2b3c4d)`.
 * JSON quoting makes quotes, backslashes, newlines and control characters safe.
 * Pass `key` when it is already known; otherwise it is derived from `name`.
 */
export function renderPersonaRef(name: string, key: string = personaKey(name)): string {
  return `${JSON.stringify(name)} (key=${key})`
}

/**
 * Resolve a persona target — a persona name or key, as written in an
 * `/interject` body or a crontable target list — to
 * the persona whose name or key equals it exactly (case-sensitive, no
 * trimming). Returns undefined for a null or absent config and for a target
 * that matches no persona.
 *
 * The match is unambiguous for a loaded config: the loader rejects any
 * persona whose name or key equals another persona's name or key. Generic over the persona shape so this module needs no import of
 * the config loader.
 */
export function resolvePersonaTarget<P extends { name: string; key: string }>(
  config: { personas: readonly P[] } | null | undefined,
  target: string,
): P | undefined {
  return config?.personas.find((p) => p.name === target || p.key === target)
}

// ---------------------------------------------------------------------------
// Derived identifiers
// ---------------------------------------------------------------------------


/** agent-director `instance_id` for a persona key: `cscb_<key>`. */
export function personaInstanceId(key: string): string {
  return `${PERSONA_INSTANCE_ID_PREFIX}${key}`
}

/** tmux session name for a persona key: `slack_bot_<key>`. */
export function personaTmuxSessionName(key: string): string {
  return `${PERSONA_TMUX_SESSION_PREFIX}${key}`
}

/**
 * A persona's Persona Prompt File: `<stateDir>/bot-system-prompt.<key>.md`,
 * the generated prompt file every plain and reuse spawn of the persona names.
 * Depends only on the key, so every launch of the persona names the same
 * path. Throws an `Error` when `key` does not match `PERSONA_KEY_RE`, so no
 * other value becomes part of the path. Reads neither the file system nor
 * the environment: the caller passes the state directory.
 */
export function personaPromptFilePath(stateDir: string, key: string): string {
  if (typeof key !== 'string' || !PERSONA_KEY_RE.test(key)) throw new Error('Invalid persona key for system prompt')
  return join(stateDir, `${PERSONA_PROMPT_FILE_PREFIX}${key}${PERSONA_PROMPT_FILE_SUFFIX}`)
}

/**
 * `<session>` in a notice about persona `key`: its tmux
 * session name in double quotes, `"slack_bot_<key>"`. The one rendering the
 * `tmux-unresponsive` notices and the stuck-launch post share.
 */
export function quotedPersonaSessionName(key: string): string {
  return `"${personaTmuxSessionName(key)}"`
}

/**
 * tmux resolves a bare `-t <name>` to the session with that exact name when
 * there is one, and otherwise to the one session whose name starts with it.
 * Persona keys can prefix one another (`dev`, `dev_2`), so a bare
 * `slack_bot_dev` reaches `slack_bot_dev_2` whenever `slack_bot_dev` is gone:
 * an operator's `attach` would reach the neighbour's bot. A `=` prefix accepts only
 * the exact name. Verified against tmux 3.2a, the version in the
 * `/ci` image.
 *
 * Every `attach` command a notice gives an operator (the not-connected
 * notices, the stuck-launch post's held text) names its session target as
 * `=<name>`.
 */
export function tmuxExactSessionTarget(sessionName: string): string {
  return `=${sessionName}`
}

/**
 * Resolve the effective claude_config_dir lexically.
 *
 * An absent (or empty) `configDir` means neither the persona nor the top level
 * configures one, and resolves to `<home>/.claude`. Otherwise the value is
 * tilde-expanded against `home` and made absolute with `path.resolve` (a
 * relative value resolves against the process working directory).
 * No file-system access: symlinks are not followed and existence is not
 * checked. A caller that needs real-path semantics passes an
 * already real-pathed directory.
 *
 * @param home  Home directory for `~` and the default; defaults to the OS
 *   home directory, read at call time. Tests pass a temp directory.
 */
export function resolveClaudeConfigDir(configDir?: string, home: string = homedir()): string {
  if (!configDir) return resolve(home, DEFAULT_CLAUDE_CONFIG_SUBDIR)
  return resolve(expandTilde(configDir, home))
}

/** Select the Agent Folder lexically; account-identity callers must resolve it strictly. */
export function resolvePersonaAgentFolder(persona: SupportedPersonaAgentFields, home: string = homedir()): string {
  const folder = agentProfileFor(persona.agent).agentFolder
  const configured = persona[folder.settingKey]
  return configured === undefined ? resolve(home, folder.defaultSubdir) : resolve(expandTilde(configured, home))
}

/**
 * Value of the `config_dir` label: the first 12 lowercase hex digits of the
 * SHA-256 of the resolved effective claude_config_dir.
 *
 * Hashes exactly the path returned by `resolveClaudeConfigDir(configDir, home)`
 * (lexical tilde expansion plus `path.resolve`); it never reads the file
 * system. So `~`, `~/x` and their absolute forms under the same `home` give
 * the same value, and an absent directory equals an explicit `<home>/.claude`.
 */
export function configDirLabelValue(configDir?: string, home: string = homedir()): string {
  return sha256Hex(resolveClaudeConfigDir(configDir, home)).slice(0, CONFIG_DIR_HASH_LENGTH)
}

/**
 * Full agent-director label list for a persona:
 * `service=cscb`, `persona=<key>`, `config_dir=<configDirLabelValue>`.
 * `configDir` and `home` are as for `configDirLabelValue`.
 */
export function personaLabels(key: string, configDir?: string, home: string = homedir()): string[] {
  return [
    SERVICE_LABEL,
    `${PERSONA_LABEL_PREFIX}${key}`,
    `${CONFIG_DIR_LABEL_PREFIX}${configDirLabelValue(configDir, home)}`,
  ]
}

/**
 * Value of the `model` Start Label: the full 64-digit lowercase hex SHA-256
 * of the model's UTF-8 bytes, exactly as written (no trimming, case folding
 * or truncation). Hashed so no model value reaches a label, `agent-director
 * list` output or the agent's environment, where agent-director exports
 * labels; kept whole because values compare exactly as written.
 */
export function modelLabelValue(model: string): string {
  return sha256Hex(model)
}

/**
 * Value of the `effort` Start Label: the level unchanged. One function, so
 * the spawn and the row comparison derive the value in the same place.
 */
export function effortLabelValue(effort: string): string {
  return effort
}

/**
 * The Start Labels for a persona's start values: `model=<modelLabelValue>`
 * when `model` is set, then `effort=<effortLabelValue>` when `effort` is set.
 * Empty when neither is set. Generic over the persona shape so this module
 * needs no import of the config loader.
 */
export function startValueLabels(values: { model?: string; effort?: string }): string[] {
  const labels: string[] = []
  if (values.model !== undefined) labels.push(`${MODEL_LABEL_PREFIX}${modelLabelValue(values.model)}`)
  if (values.effort !== undefined) labels.push(`${EFFORT_LABEL_PREFIX}${effortLabelValue(values.effort)}`)
  return labels
}

/**
 * Claude Code's prompt suggestions, switched off in every persona session
 * The one place the variable and its value are written.
 *
 * Why: at the end of each turn Claude Code starts a background fork that
 * writes a suggested next prompt. The fork inherits the session, runs the
 * parent's PreToolUse hooks and is then denied, so agent-director records a
 * PreToolUse from an idle persona and flips its row from `waiting` to
 * `working`. The stale-`working` recovery still handles such
 * rows; this removes their most likely source, so it is needed less often.
 * An operator attached to the persona's tmux session sees no suggested
 * prompt.
 *
 * Claude Code (2.1.280) reads the variable before its server-side flag and
 * the `promptSuggestionEnabled` setting: `false` (like `0`, `no`, `off`)
 * turns suggestions off and the end-of-turn fork is never started.
 *
 * A frozen literal: no config field or caller input feeds it, and
 * `personaSpawnEnv` spreads it last, so no other entry can replace its value.
 * It holds no secret, so it is safe wherever the spawn environment shows.
 */
export const PROMPT_SUGGESTION_OFF_ENV: Readonly<{ CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false' }> = Object.freeze({
  CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
})

/** Fixed launch controls, restored from the row on resume. */
export const AUTOUPDATER_OFF_ENV = Object.freeze({ DISABLE_AUTOUPDATER: '1' as const })
export const FEEDBACK_SURVEY_OFF_ENV = Object.freeze({ CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1' as const })

/** Inputs to `personaSpawnEnv`. */
interface PersonaSpawnEnvBase {
  /** Persona key (not the name). */
  key: string
  /** Resolved crontable path, passed through as `CSCB_CRONTABLE_PATH`. */
  crontablePath: string
}

export type PersonaSpawnEnvInput = PersonaSpawnEnvBase & (
  | { claudeConfigDir?: string; agentFolder?: never; spawnEnvironment?: never }
  | {
    agentFolder: AgentProfile['agentFolder']
    spawnEnvironment: SpawnEnvironmentPolicy
    configuredAgentFolder?: string
    /** Strictly resolved by the launch boundary, never a lexical fallback. */
    realAgentFolder: string
  }
)

/**
 * The sole explicit environment constructor. Shared identity and crontable
 * values are always present. The profile selects its folder variable and
 * fixed unattended controls; an always-set folder uses the supplied strict
 * real path. The legacy input retains the original environment and order.
 * Resume restores the environment agent-director stored at spawn.
 * Existing tmux globals may supply an omitted selector; explicit spawn overrides
 * never carry HOME or secrets.
 */
export function personaSpawnEnv(input: PersonaSpawnEnvInput): Record<string, string> {
  const folder = input.agentFolder ?? CLAUDE_PROFILE.agentFolder
  const policy = input.spawnEnvironment ?? CLAUDE_PROFILE.spawnEnvironment
  const directory = input.agentFolder
    ? (folder.alwaysSetEnvironment ? input.realAgentFolder : input.configuredAgentFolder)
    : input.claudeConfigDir
  return {
    ...(directory ? { [folder.environmentKey]: directory } : {}),
    CSCB_PERSONA: input.key,
    ...(policy.managedChannel ? { CLAUDE_MANAGED_CHANNEL: input.key } : {}),
    CSCB_CRONTABLE_PATH: input.crontablePath,
    ...(policy.promptSuggestionsOff ? PROMPT_SUGGESTION_OFF_ENV : {}),
    ...(policy.autoUpdaterOff ? AUTOUPDATER_OFF_ENV : {}),
    ...(policy.feedbackSurveyOff ? FEEDBACK_SURVEY_OFF_ENV : {}),
  }
}
