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

import { resolveRealPathStrict, tryResolveRealPath, type Persona, type StrictRealPathFs } from './config.ts'
import {
  CONFIG_DIR_LABEL_PREFIX,
  EFFORT_LABEL_KEY,
  MODEL_LABEL_KEY,
  configDirLabelValue,
  effortLabelValue,
  modelLabelValue,
  resolveClaudeConfigDir,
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
 * A persona's `config_dir` label value, or why there is none: the configured
 * directory and the errno code when it cannot be resolved to a real path.
 */
export function strictConfigDirLabel(
  configDir: string | undefined,
  home: string,
  fs: Partial<StrictRealPathFs> | undefined,
): { label: string } | { path: string; code: string } {
  const path = resolveClaudeConfigDir(configDir, home)
  const resolution = resolveRealPathStrict(path, fs)
  return resolution.resolved ? { label: configDirLabelValue(resolution.path, home) } : { path, code: resolution.code }
}

/**
 * Return the 12-hex hash of the real path of the effective claude_config_dir
 * (default `<home>/.claude`). After tilde expansion, `resolveRealPathStrict`
 * gives a symlink and its target the same label. For a directory yet to be
 * created it resolves the nearest existing ancestor and appends the rest.
 * If resolution fails, this helper throws `ConfigDirUnresolvableError`
 * and `compareRowToPersona` reports no verdict. Neither hashes a fallback
 * path.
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
  const result = strictConfigDirLabel(configDir, home, fs)
  if ('label' in result) return result.label
  throw new ConfigDirUnresolvableError(result.path, result.code)
}

/** Label-map key of the `config_dir=<hash>` label (`config_dir`). */
const CONFIG_DIR_LABEL_KEY = CONFIG_DIR_LABEL_PREFIX.slice(0, -1)

/** How an agent-director row compares with a persona. */
export interface RowPersonaComparison {
  /** The row carries the current tag prompt label. */
  tagPrompt: boolean
  /** The paths match, using the lexical path for each side that could not resolve. */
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
   * ladder never replace such a row on `cwd` grounds. A row whose `cwd`
   * resolves to an existing directory elsewhere is not deferred: it is a
   * `cwd` mismatch even while the working directory is missing, so a persona
   * never adopts a directory another persona may now own.
   */
  cwdCheckDeferred: boolean
  /**
   * The persona's effective claude_config_dir resolved to a real path (or to
   * the one it will have once created; `resolveRealPathStrict`). When it did
   * not, there is no `config_dir` verdict: `configDirMatches` and
   * `expectedConfigDirLabel` are undefined, and a caller keeps the row rather
   * than treat it as a mismatch.
   */
  configDirResolved: boolean
  /**
   * The row carries a `config_dir` label equal to `expectedConfigDirLabel`;
   * undefined (no verdict) when the directory is unresolvable. Check
   * `configDirResolved` before acting on it.
   */
  configDirMatches: boolean | undefined
  /** The row's `config_dir` label value; undefined when the label is absent. */
  configDirLabel: string | undefined
  /**
   * The `config_dir` label a spawn of the persona carries now
   * (`personaConfigDirLabelValue`); undefined when the directory is
   * unresolvable, since no label is ever derived from its lexical path.
   */
  expectedConfigDirLabel: string | undefined
  /**
   * The Start Values whose row label differs from the persona's value,
   * `model` before `effort`. The pending-row rule ignores Start Values.
   */
  startValuesDiffering: readonly StartLabelKey[]
}

/**
 * Compare an agent-director row with a persona for both resume decisions,
 * the start sweep and pending-row checks. The server supplies its spawn
 * home and the CLI supplies the OS home.
 *
 * - `cwdMatches`: compare real paths where available (a symlink to the
 *   working directory matches). A row with no `cwd` never matches.
 * - `workingDirectoryResolved`: the persona's working directory has a real
 *   path (`tryResolveRealPath`).
 * - `cwdCheckDeferred`: the working directory has no real path and the row's
 *   `cwd` has none either or equals the configured path lexically. The
 *   collision guard defers only a non-match in this case.
 * - `configDirResolved`: the persona's effective claude_config_dir has a real
 *   path (`resolveRealPathStrict`, no lexical fallback).
 * - `configDirMatches`: the row's `config_dir` label is present and equals
 *   `personaConfigDirLabelValue(persona.claude_config_dir, home, configDirFs)`,
 *   the value the spawn writes; undefined when the directory is unresolvable.
 * - `startValuesDiffering`: for `model` and `effort`, from `row.labels`
 *   only, the key differs when exactly one of the row's Start Label and the
 *   persona's value is present, or both are and the label is not the
 *   value's derivation (`modelLabelValue`, `effortLabelValue`; exact, so
 *   another spelling of the same model differs). A row with neither label
 *   (an earlier release's, or a persona's that set neither) differs on
 *   exactly the keys the persona sets.
 *
 * @param row          The row's `cwd` and `labels` (from `get` or `list`).
 * @param persona      The resolved persona.
 * @param home         Home directory for an unset claude_config_dir; defaults
 *   to the OS home, read at call time.
 * @param realpath     Realpath function; defaults to `fs.realpathSync`.
 * @param configDirFs  Realpath and lstat for the claude_config_dir; default
 *   `realpath` and the real `lstat`.
 */
export function compareRowToPersona(
  row: { cwd?: string; labels?: Record<string, string> },
  persona: Pick<Persona, 'working_directory' | 'claude_config_dir' | 'model' | 'effort'>,
  home: string = homedir(),
  realpath: (path: string) => string = realpathSync,
  configDirFs: Partial<StrictRealPathFs> = { realpath },
): RowPersonaComparison {
  const workingDirectory = tryResolveRealPath(persona.working_directory, realpath)
  const configuredLexical = resolvePath(persona.working_directory)
  const rowCwdReal = row.cwd ? tryResolveRealPath(row.cwd, realpath) : undefined
  const cwdMatches = !!row.cwd && (rowCwdReal ?? resolvePath(row.cwd)) === (workingDirectory ?? configuredLexical)
  const cwdCheckDeferred =
    workingDirectory === undefined &&
    (rowCwdReal === undefined || resolvePath(row.cwd!) === configuredLexical)
  const configDirLabel = row.labels?.[CONFIG_DIR_LABEL_KEY]
  const expected = strictConfigDirLabel(persona.claude_config_dir, home, configDirFs)
  const expectedConfigDirLabel = 'label' in expected ? expected.label : undefined
  return {
    tagPrompt: row.labels?.tag_prompt === '1',
    cwdMatches,
    workingDirectoryResolved: workingDirectory !== undefined,
    cwdCheckDeferred,
    configDirResolved: expectedConfigDirLabel !== undefined,
    configDirMatches:
      expectedConfigDirLabel === undefined ? undefined : configDirLabel !== undefined && configDirLabel === expectedConfigDirLabel,
    configDirLabel,
    expectedConfigDirLabel,
    startValuesDiffering: startValuesDifferingOf(row.labels, persona),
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
  if (!comparison.configDirResolved) return { kind: 'config-dir-unresolved' }
  if (input.retiredKeyRecorded) return { kind: 'retired-key' }
  if (!input.resumeEnabled) return { kind: 'resume-disabled' }
  if (!comparison.tagPrompt) return { kind: 'tag-prompt-missing' }
  if (!comparison.configDirMatches) return { kind: 'config-dir-mismatch' }
  if (input.ambiguityHold) return { kind: 'ambiguity-hold' }
  if (input.unreportedResumeFallback) return { kind: 'unreported-resume-fallback' }
  if (rowHasSessionId(input.row) && comparison.startValuesDiffering.length > 0) {
    return { kind: 'start-values-differ', differing: comparison.startValuesDiffering }
  }
  return undefined
}
