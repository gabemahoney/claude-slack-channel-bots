/**
 * resume-blockers.ts — Row comparison and the two resume decisions shared by
 * the server and CLI. Only the comparison and label helpers resolve paths,
 * at call time. The decisions take observations and leave actions to callers.
 *
 * SPDX-License-Identifier: MIT
 */

import type { GetResult } from 'agent-director'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve as resolvePath } from 'node:path'

import { agentProfileFor, compareRowAgent, ROW_AGENT_MATCH, type RowAgentComparison, type SupportedPersonaAgentFields } from './agent-profiles.ts'
import { BOT_MCP_URL_LABEL_KEY, botMcpUrl, botMcpUrlLabelValue } from './bot-mcp-url.ts'
import { resolveRealPathStrict, tryResolveRealPath, type Persona, type PersonaConfig, type StrictRealPathFs } from './config.ts'
import {
  CONFIG_DIR_LABEL_PREFIX,
  EFFORT_LABEL_KEY,
  MODEL_LABEL_KEY,
  configDirLabelValue,
  effortLabelValue,
  modelLabelValue,
  resolveClaudeConfigDir,
  resolvePersonaAgentFolder,
  type StartLabelKey,
} from './persona-identity.ts'

/**
 * Thrown by `personaConfigDirLabelValue` for a claude_config_dir that cannot
 * be resolved to a real path: there is no lexical fallback, so
 * such a directory has no `config_dir` label. Carries the configured
 * directory (tilde-expanded, absolute) and the errno code; never a token.
 */
export class ConfigDirUnresolvableError extends Error {
  constructor(
    readonly path: string,
    readonly code: string,
  ) {
    super(`claude_config_dir ${JSON.stringify(path)} cannot be resolved to a real path (${code})`)
    this.name = 'ConfigDirUnresolvableError'
  }
}

/**
 * A `config_dir` label for a selected, absolute Agent Folder, or why there
 * is none. Uses the spawn's strict-realpath and label-hash derivation.
 */
export function strictConfigDirLabel(
  path: string,
  home: string,
  fs: Partial<StrictRealPathFs> | undefined,
): { label: string } | { path: string; code: string } {
  const resolution = resolveRealPathStrict(path, fs)
  return resolution.resolved ? { label: configDirLabelValue(resolution.path, home) } : { path, code: resolution.code }
}

/**
 * Value of a persona's `config_dir` label: the 12-hex hash of the REAL path
 * of its effective claude_config_dir. An absent
 * directory means `<home>/.claude`. The directory is tilde-expanded and
 * resolved against `home`, then real-pathed with `resolveRealPathStrict`, so
 * a symlink and its target give the same label, and a directory not created
 * yet gives the label of the real path it will have (its nearest existing
 * ancestor's real path plus the rest). There is no lexical fallback: a directory that cannot be resolved (a symlink on its path pointing
 * to nothing, an unmounted drive, a dropped mount) throws
 * `ConfigDirUnresolvableError`. `configDirLabelValue` alone hashes
 * lexically; this uses the same strict-realpath and hash derivation as
 * spawns and later label comparisons (the launch checks the directory first, `checkLaunchConfigDir`, and
 * `compareRowToPersona` reports it as unresolved rather than throwing).
 *
 * @param configDir  The persona's effective claude_config_dir, as configured.
 * @param home       Home directory; defaults to the OS home, read at call time.
 * @param fs         Realpath and lstat overrides; default the real file system.
 */
export function personaConfigDirLabelValue(
  configDir?: string,
  home: string = homedir(),
  fs?: Partial<StrictRealPathFs>,
): string {
  const result = strictConfigDirLabel(resolveClaudeConfigDir(configDir, home), home, fs)
  if ('label' in result) return result.label
  throw new ConfigDirUnresolvableError(result.path, result.code)
}

/** Label-map key of the `config_dir=<hash>` label (`config_dir`). */
const CONFIG_DIR_LABEL_KEY = CONFIG_DIR_LABEL_PREFIX.slice(0, -1)

/** How an agent-director row compares with a persona. */
export interface RowPersonaComparison {
  /** the current tag prompt and launch contract. */
  tagPrompt: boolean
  /** The row's `cwd` and the persona's working_directory have the same real path. */
  cwdMatches: boolean
  /**
   * The persona's working_directory resolved to a real path. When it did not
   * (missing, not searchable, a dangling symlink), `cwdMatches` is only the
   * lexical comparison.
   */
  workingDirectoryResolved: boolean
  /**
   * The `cwd` condition cannot be evaluated now: the persona's
   * working_directory has no real path AND the row's `cwd` has none either
   * (absent, missing, a dangling symlink's old target) or equals the
   * configured working_directory lexically. The start sweep and the collision
   * ladder never act on such a row on `cwd` grounds. A row whose `cwd`
   * resolves to an existing directory elsewhere is not deferred: it is a
   * `cwd` mismatch even while the working directory is missing, so a persona
   * never adopts a directory another persona may now own.
   */
  cwdCheckDeferred: boolean
  /**
   * The row's own `agent` against the persona's Agent, through the
   * profiles' comparison (`compareRowAgent`): `match`, `different` (an
   * identifiable Row Agent, supported or not) or `unreadable` (absent, not a
   * string, empty). The `config_dir`, Start Values and MCP URL comparisons
   * below are made only on `match`; otherwise each is inapplicable (no
   * verdict), never a match or a mismatch.
   */
  agentComparison: RowAgentComparison
  /**
   * The persona's Agent Folder resolved to a real path (or to
   * the one it will have once created; `resolveRealPathStrict`). When it did
   * not (false), there is no `config_dir` verdict: `configDirMatches` and
   * `expectedConfigDirLabel` are undefined, and a caller keeps the row rather
   * than treat it as a mismatch. Undefined when the comparison does not apply
   * (the Agents do not match), which is not a folder that failed to resolve.
   */
  configDirResolved: boolean | undefined
  /**
   * The row carries a `config_dir` label equal to `expectedConfigDirLabel`;
   * undefined (no verdict) when the directory is unresolvable or the
   * comparison does not apply. Check `configDirResolved` before acting on it.
   */
  configDirMatches: boolean | undefined
  /** The row's `config_dir` label value; undefined when the label is absent. */
  configDirLabel: string | undefined
  /**
   * The `config_dir` label a spawn of the persona carries now
   * (`personaConfigDirLabelValue`); undefined when the directory is
   * unresolvable or the comparison does not apply, since no label is ever
   * derived from its lexical path.
   */
  expectedConfigDirLabel: string | undefined
  /**
   * The Start Values whose row label differs from the persona's value,
   * `model` before `effort`; empty when none do; undefined when the
   * comparison does not apply (the Agents do not match). Read by the Resume
   * Decisions only, never by the pending-row rule.
   */
  startValuesDiffering: readonly StartLabelKey[] | undefined
  /**
   * The Bot MCP URL comparison applies: the Agents match and the matched
   * profile starts a new conversation on a Bot MCP URL change
   * (`mcpUrlChangeStartsNewConversation`). False for every other row.
   */
  mcpUrlApplies: boolean
  /**
   * Where it applies, whether the row's `mcp_url` label equals the label of
   * the Bot MCP URL the running server settings give
   * (`botMcpUrlLabelValue(botMcpUrl(...))`, as the spawn writes it): false
   * for a missing or different label. Undefined when it does not apply, and
   * when it applies but the caller gave no running settings: no verdict,
   * which never permits a resume (`mcpUrlDiffers`).
   */
  mcpUrlMatches: boolean | undefined
}

/**
 * The running server settings a Launch decision compares the Bot MCP URL
 * against: the bind address and port the server listens on now (the
 * configuration a launch at that site spawns with, start-time values kept
 * by `configInEffect`), never a confirmed edit not yet started.
 */
export type BotMcpUrlComparisonContext = Pick<PersonaConfig, 'bind' | 'port'>

/** What a reading showed of a row's Agent against the persona's (`RowAgentComparison`'s kind). */
export type RowAgentKind = RowAgentComparison['kind']

/**
 * Whether `comparison`'s Bot MCP URL keeps a resume from being made: the
 * comparison applies and the row's label was not shown to match (missing,
 * different, or not compared for want of running settings). Pure.
 */
export function mcpUrlDiffers(comparison: Pick<RowPersonaComparison, 'mcpUrlApplies' | 'mcpUrlMatches'>): boolean {
  return comparison.mcpUrlApplies && comparison.mcpUrlMatches !== true
}

/**
 * `compareRowToPersona`'s `cwd` facts alone (`cwdMatches`,
 * `workingDirectoryResolved`, `cwdCheckDeferred`, as described there), for a
 * guard that needs no other comparison. Side-effect free.
 */
export function compareRowCwd(
  row: { cwd?: string },
  persona: Pick<Persona, 'working_directory'>,
  realpath: (path: string) => string = realpathSync,
): Pick<RowPersonaComparison, 'cwdMatches' | 'workingDirectoryResolved' | 'cwdCheckDeferred'> {
  const workingDirectory = tryResolveRealPath(persona.working_directory, realpath)
  const configuredLexical = resolvePath(persona.working_directory)
  const rowCwdReal = row.cwd ? tryResolveRealPath(row.cwd, realpath) : undefined
  const cwdMatches = !!row.cwd && (rowCwdReal ?? resolvePath(row.cwd)) === (workingDirectory ?? configuredLexical)
  const cwdCheckDeferred =
    workingDirectory === undefined &&
    (rowCwdReal === undefined || resolvePath(row.cwd!) === configuredLexical)
  return { cwdMatches, workingDirectoryResolved: workingDirectory !== undefined, cwdCheckDeferred }
}

/**
 * Compare an agent-director row with a persona. The
 * one place a row's `cwd` is compared with a persona's working directory,
 * a row's `config_dir` label with the persona's current Agent Folder
 * and its Start Labels with the persona's `model` and
 * `effort`; the collision ladder's `cwd` guard, its pre-resume
 * `config_dir` and Start Values guards and the start sweep's `cwd`
 * condition all use it. Side-effect free.
 *
 * - `cwdMatches`: `resolveRealPath` on both sides (a symlink to the working
 *   directory matches). A row with no `cwd` never matches.
 * - `workingDirectoryResolved`: the persona's working directory has a real
 *   path (`tryResolveRealPath`).
 * - `cwdCheckDeferred`: the working directory has no real path and the row's
 *   `cwd` has none either or equals the configured path lexically. Callers
 *   skip the `cwd` condition for such a row rather than act on the lexical
 * comparison; a row whose `cwd` resolves to an existing
 *   directory is compared as usual and so mismatches.
 * - `agentComparison`: the row's own `agent` field against the persona's
 *   Agent (`compareRowAgent`), never inferred from labels, template,
 *   environment, transcript or the configured Agent. The four comparisons
 *   below are made only when it is `match`; otherwise each answers no
 *   verdict (`configDirResolved`, `configDirMatches`,
 *   `expectedConfigDirLabel`, `startValuesDiffering` and `mcpUrlMatches`
 *   undefined, `mcpUrlApplies` false), and nothing is resolved or hashed.
 * - `configDirResolved`: the persona's Agent Folder has a real
 * path (`resolveRealPathStrict`, no lexical fallback).
 * - `configDirMatches`: the row's `config_dir` label is present and equals
 *   the hash of the strict real path of `resolvePersonaAgentFolder(persona, home)`,
 *   the value the spawn writes; undefined when the directory is unresolvable.
 * - `startValuesDiffering`: for `model` and `effort`, from `row.labels`
 *   only, the key differs when exactly one of the row's Start Label and the
 *   persona's value is present, or both are and the label is not the
 *   value's derivation (`modelLabelValue`, `effortLabelValue`; exact, so
 *   another spelling of the same model differs). A row with neither label
 *   (an earlier release's, or a persona's that set neither) differs on
 *   exactly the keys the persona sets.
 * - `mcpUrlApplies` / `mcpUrlMatches`: for a profile that starts a new
 *   conversation on a Bot MCP URL change, the row's `mcp_url` label against
 *   `botMcpUrlLabelValue(botMcpUrl(urlContext))`, the label the spawn
 *   writes; a missing label differs. With no `urlContext` there is no verdict.
 *   A profile that does not compare it ignores an absent or stray label.
 *
 * @param row          The row's `cwd`, `labels` and `agent`: `cwd` comes from
 *   Full Row `get` enrichment; `labels` and `agent` are also Light Row `list`
 *   facts. Pass the `agent` as read, even when absent.
 * @param persona      The resolved persona.
 * @param home         Home directory for the Agent Folder default; defaults
 *   to the OS home, read at call time.
 * @param realpath     Realpath function; defaults to `fs.realpathSync`.
 * @param configDirFs  Realpath and lstat for the Agent Folder; default
 *   `realpath` and the real `lstat`.
 * @param urlContext   The running server settings a Launch decision compares
 *   the Bot MCP URL against (`BotMcpUrlComparisonContext`); absent for a
 *   caller that compares no URL (the start sweep, the pending-row cover).
 */
export function compareRowToPersona(
  row: { cwd?: string; labels?: Record<string, string>; agent: unknown },
  persona: Pick<Persona, 'working_directory'> & SupportedPersonaAgentFields,
  home: string = homedir(),
  realpath: (path: string) => string = realpathSync,
  configDirFs: Partial<StrictRealPathFs> = { realpath },
  urlContext?: BotMcpUrlComparisonContext,
): RowPersonaComparison {
  const { cwdMatches, workingDirectoryResolved, cwdCheckDeferred } = compareRowCwd(row, persona, realpath)
  const configDirLabel = row.labels?.[CONFIG_DIR_LABEL_KEY]
  const agentComparison = compareRowAgent(row.agent, persona.agent)
  const independent = {
    tagPrompt: row.labels?.tag_prompt === '1',
    cwdMatches,
    workingDirectoryResolved,
    cwdCheckDeferred,
    agentComparison,
    configDirLabel,
  }
  if (agentComparison.kind !== ROW_AGENT_MATCH) {
    return {
      ...independent,
      configDirResolved: undefined,
      configDirMatches: undefined,
      expectedConfigDirLabel: undefined,
      startValuesDiffering: undefined,
      mcpUrlApplies: false,
      mcpUrlMatches: undefined,
    }
  }
  const expected = strictConfigDirLabel(resolvePersonaAgentFolder(persona, home), home, configDirFs)
  const expectedConfigDirLabel = 'label' in expected ? expected.label : undefined
  const mcpUrlApplies = agentProfileFor(agentComparison.configuredAgent).mcpUrlChangeStartsNewConversation
  return {
    ...independent,
    configDirResolved: expectedConfigDirLabel !== undefined,
    configDirMatches:
      expectedConfigDirLabel === undefined ? undefined : configDirLabel !== undefined && configDirLabel === expectedConfigDirLabel,
    expectedConfigDirLabel,
    startValuesDiffering: startValuesDifferingOf(row.labels, persona),
    mcpUrlApplies,
    mcpUrlMatches: mcpUrlApplies && urlContext !== undefined
      ? row.labels?.[BOT_MCP_URL_LABEL_KEY] === botMcpUrlLabelValue(botMcpUrl(urlContext))
      : undefined,
  }
}

/** `compareRowToPersona`'s `startValuesDiffering`: the Start Label keys that differ, `model` before `effort`. Pure. */
export function startValuesDifferingOf(labels: Record<string, string> | undefined, persona: Pick<Persona, 'model' | 'effort'>): StartLabelKey[] {
  const differing: StartLabelKey[] = []
  if (startLabelDiffers(labels?.[MODEL_LABEL_KEY], persona.model, modelLabelValue)) differing.push(MODEL_LABEL_KEY)
  if (startLabelDiffers(labels?.[EFFORT_LABEL_KEY], persona.effort, effortLabelValue)) differing.push(EFFORT_LABEL_KEY)
  return differing
}

/** Whether a row's Start Label `label` differs from the persona's `value`: exactly one is present, or the label is not `derive(value)`. Pure. */
function startLabelDiffers(label: string | undefined, value: string | undefined, derive: (value: string) => string): boolean {
  if (label === undefined || value === undefined) return (label === undefined) !== (value === undefined)
  return label !== derive(value)
}

/** Whether a row read by `get` holds a conversation: its `session_id` is a non-empty string. Pure. */
export function rowHasSessionId(row: Pick<GetResult, 'session_id'>): boolean {
  return typeof row.session_id === 'string' && row.session_id !== ''
}

// ---------------------------------------------------------------------------
// First blocker at each decision point. The CLI omits server-held causes.
// ---------------------------------------------------------------------------

export type CollisionResumeBlocker =
  | { kind: 'tag-prompt-missing' }
  | { kind: 'cwd-deferred' }
  | { kind: 'cwd-mismatch' }
  | { kind: 'retired-key' }

/**
 * The collision guard runs before branching on row state. Lexically equal
 * unresolved paths set both cwdMatches and cwdCheckDeferred. They pass the
 * cwd guard, so a recorded retired key can still be the first blocker.
 */
export function findCollisionResumeBlocker(input: {
  comparison: RowPersonaComparison
  retiredKeyRecorded?: boolean
}): CollisionResumeBlocker | undefined {
  const { comparison } = input
  if (!comparison.tagPrompt) return { kind: 'tag-prompt-missing' }
  if (comparison.cwdCheckDeferred && !comparison.cwdMatches) return { kind: 'cwd-deferred' }
  if (!comparison.cwdMatches) return { kind: 'cwd-mismatch' }
  if (input.retiredKeyRecorded) return { kind: 'retired-key' }
  return undefined
}

export type ResumePointBlocker =
  | { kind: 'config-dir-unresolved' }
  | { kind: 'retired-key' }
  | { kind: 'resume-disabled' }
  | { kind: 'tag-prompt-missing' }
  | { kind: 'agent-unreadable' | 'agent-different' | 'mcp-url-mismatch' }
  | { kind: 'config-dir-mismatch' }
  | { kind: 'ambiguity-hold' }
  | { kind: 'unreported-resume-fallback' }
  | { kind: 'start-values-differ'; differing: readonly StartLabelKey[] }

/**
 * The resume point follows any find-missing sweep. A missing or empty
 * session_id skips only the Start Values check. There is no conversation
 * whose original model or effort needs to be preserved in that case.
 */
export function findResumePointBlocker(input: {
  comparison: RowPersonaComparison
  row: Pick<GetResult, 'session_id'>
  resumeEnabled: boolean
  retiredKeyRecorded?: boolean
  ambiguityHold?: boolean
  unreportedResumeFallback?: boolean
}): ResumePointBlocker | undefined {
  const { comparison } = input
  if (comparison.configDirResolved === false) return { kind: 'config-dir-unresolved' }
  if (input.retiredKeyRecorded) return { kind: 'retired-key' }
  if (!input.resumeEnabled) return { kind: 'resume-disabled' }
  if (!comparison.tagPrompt) return { kind: 'tag-prompt-missing' }
  if (comparison.agentComparison.kind === 'unreadable') return { kind: 'agent-unreadable' }
  if (comparison.agentComparison.kind === 'different') return { kind: 'agent-different' }
  if (!comparison.configDirMatches) return { kind: 'config-dir-mismatch' }
  if (input.ambiguityHold) return { kind: 'ambiguity-hold' }
  if (input.unreportedResumeFallback) return { kind: 'unreported-resume-fallback' }
  if (rowHasSessionId(input.row) && comparison.startValuesDiffering && comparison.startValuesDiffering.length > 0) {
    return { kind: 'start-values-differ', differing: comparison.startValuesDiffering }
  }
  if (mcpUrlDiffers(comparison)) return { kind: 'mcp-url-mismatch' }
  return undefined
}
