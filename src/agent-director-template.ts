/**
 * agent-director-template.ts — boot-time template install.
 *
 * Builds the `MakeTemplateParams` (`buildTemplateParams`) and calls
 * `client.makeTemplate({ ..., overwrite: true })`, giving us "ensure
 * post-state" semantics — every registered Agent's template exists with the
 * right contents after every boot, regardless of prior state. Claude's `allow`
 * holds only the reply rule; each Claude spawn passes its persona's one Memory-Read
 * Rule as its own `allow` (`deriveMemoryReadAllowRule`), so no launch
 * inherits another persona's rule from the template.
 *
 * Every plain and reuse spawn gets its arguments from its profile through
 * session-manager.ts `buildSpawnParams`, after that call's prompt preparation.
 * `buildPersonaAgentArgs` retains the public Claude argument-builder contract.
 *
 * Atomic replacement is the library's responsibility (sibling-tempfile +
 * rename(2), shipped in agent-director v0.4.3).
 *
 * On any rejection — `ErrTemplateMalformed`, `ErrTemplateNameUnsafe`, any
 * other `AgentDirectorError`, or a non-typed throw — either boot install
 * records a fatal startup error naming its Template and exits non-zero.
 * All installs must succeed before boot continues.
 *
 * Only the boot install writes the templates; a confirmed configuration
 * change never rewrites them. They carry no `agent_args`: every spawn passes
 * its own through the selected profile's launch builder.
 *
 * SPDX-License-Identifier: MIT
 */

import { MCP_SERVER_NAME } from './config.ts'
import { homedir } from 'node:os'
import type { MakeTemplateParams, MakeTemplateResult } from 'agent-director'

import {
  AgentDirectorError,
} from './agent-director-errors.ts'
import { getClient } from './agent-director-client.ts'
import { deliveryLaunchFailureNameOf } from './ad-error-class.ts'
import { CLAUDE_PROFILE, SUPPORTED_AGENTS, agentProfileFor, type AgentProfile } from './agent-profiles.ts'
import { buildClaudeLaunchArgs, memoryReadAllowRuleForFolder } from './claude-launch-args.ts'
export { MODEL_ARG_PREFIX, EFFORT_ARG_PREFIX } from './claude-launch-args.ts'
import { recordStartupError } from './startup-errors.ts'
import type { Persona, PersonaConfig } from './config.ts'
import { personaPromptFilePath, resolveClaudeConfigDir } from './persona-identity.ts'

// ---------------------------------------------------------------------------
// Injectable dependency surface
// ---------------------------------------------------------------------------

export interface TemplateInstallDeps {
  /** Hook that returns the live singleton Client. */
  getClient: () => unknown
  /** Startup-error sink (same shape as recordStartupError). */
  recordStartupError: typeof recordStartupError
  /** Process exit hook. */
  exit: (code: number) => never
}

const prodDeps: TemplateInstallDeps = {
  getClient: () => getClient(),
  recordStartupError,
  exit: (code) => process.exit(code),
}

function mergeDeps(overrides?: Partial<TemplateInstallDeps>): TemplateInstallDeps {
  return overrides ? { ...prodDeps, ...overrides } : prodDeps
}

// ---------------------------------------------------------------------------
// memory-read allow-rule derivation
// ---------------------------------------------------------------------------

/**
 * The one Memory-Read Rule of one persona: a Read allow rule for the
 * per-project memory subdirectory of its effective Claude config directory,
 * `Read(//<abs-config-dir>/projects/[STAR]/memory/[STARSTAR])`. Every Claude spawn
 * passes it as its own `allow` (`buildSpawnParams`, session-manager.ts), so
 * memory-note reads (which always require confirmation) never round-trip to
 * a human as a native TUI prompt — the prompt class that wedged the relay.
 *
 * The directory is the persona's effective `claude_config_dir` (per-persona,
 * else top-level — already resolved on the `Persona`), the one
 * buildSpawnParams exports as `CLAUDE_CONFIG_DIR`, else Claude Code's own
 * default `<home>/.claude` (`resolveClaudeConfigDir`), so a persona relying
 * on the default still gets its rule. Pure: it reads only `persona` and
 * `home`, so two personas with the same lexical directory get the same rule
 * and no other persona can change it.
 *
 * Built from the lexical absolute path, never a real path: Claude Code
 * applies an allow rule to a read through a symlink only when both the
 * requested and the resolved path match, so a persona whose config
 * directory goes through a symlink may still be asked to approve reads of
 * its own notes. No second rule is added for the resolved path.
 *
 * Syntax: `//` is Claude Code's absolute-path-from-filesystem-root anchor
 * for Read/Edit rules (a single leading `/` would instead anchor at the
 * settings source). `**` is a gitignore-style cross-directory glob.
 * Verified against https://code.claude.com/docs/en/permissions
 * ("//path — Absolute path from filesystem root", e.g.
 * `Read(//Users/alice/secrets/**)`).
 *
 * SECURITY — SCOPE IS DELIBERATELY NARROW. Do NOT widen this to the
 * config-dir ROOT (e.g. `Read(//<config-dir>/**)`). That root holds LIVE
 * CREDENTIALS: `settings.json` can carry an API gateway key as
 * ANTHROPIC_API_KEY, and `.claude.json` can carry credential-shaped
 * OAuth/token content, alongside history.jsonl, sessions/, shell-snapshots/
 * and backups/. Pre-allowing the root would silently turn "agent reads its
 * own notes" into "agent reads the API key with no prompt." The rule is
 * therefore scoped to the `projects/[STAR]/memory/[STARSTAR]` subdirectory —
 * which holds innocuous markdown notes — and NEVER the config-dir root.
 *
 * @param home  Home directory for `~` and the default: the one the launch's
 *   `config_dir` label uses.
 */
export function deriveMemoryReadAllowRule(persona: Pick<Persona, 'claude_config_dir'>, home: string): string {
  const dir = resolveClaudeConfigDir(persona.claude_config_dir, home)
  return memoryReadAllowRuleForFolder(dir)
}

// ---------------------------------------------------------------------------
// params builder
// ---------------------------------------------------------------------------

/** Reply reminders must not need a human to approve the Slack reply they request. */
export const REPLY_TOOL_ALLOW_RULE = `mcp__${MCP_SERVER_NAME}__reply`

/**
 * The `agent_args` every plain and reuse Claude spawn of persona `key` passes
 * (agent-director replaces the template's wholesale with a call's own):
 * MCP tools without channel arguments, the persona's own Persona Prompt File
 * (`personaPromptFilePath(stateDir, key)`), the durable reply pre-allow,
 * `--model=<value>` and `--effort=<level>` when set (each one argument), then
 * `--system-prompt-snapshot off` unless `fresh_system_prompt` is exactly
 * `false`; a configuration without the field gets the pair. It does not
 * depend on `system_prompt_mode` or on dry run. The persona's memory-read
 * rule and AskUserQuestion denial also live in these stored arguments so
 * they survive resume, which does not restore the permissions overlay.
 * Exported for direct testing.
 */
export function buildPersonaAgentArgs(
  key: string,
  config: Pick<PersonaConfig, 'mcp_config_path' | 'fresh_system_prompt'>,
  stateDir: string,
  startValues: { model?: string; effort?: string; claude_config_dir?: string } = {},
  home: string = homedir(),
): string[] {
  return buildClaudeLaunchArgs({
    mcpConfigPath: config.mcp_config_path,
    personaPromptPath: personaPromptFilePath(stateDir, key),
    lexicalAgentFolder: resolveClaudeConfigDir(startValues.claude_config_dir, home),
    replyToolAllowRule: REPLY_TOOL_ALLOW_RULE,
    freshSystemPrompt: config.fresh_system_prompt,
    model: startValues.model,
    effort: startValues.effort,
  })
}

/**
 * Build one profile-owned boot template. Exported for direct testing.
 *
 * Its `allow` holds only the reply rule: each spawn passes its persona's
 * Memory-Read Rule as its own `allow` (`deriveMemoryReadAllowRule`), so the
 * template, shared by every persona, pre-allows no persona's memory notes.
 * It carries no `agent_args`: every CSCB spawn passes its own
 * (`buildPersonaAgentArgs`), and agent-director replaces the template's
 * wholesale.
 */
export function buildTemplateParams(profile: AgentProfile = CLAUDE_PROFILE, variant = profile.templates[0]!): MakeTemplateParams {
  return {
    ...variant,
    relay_mode: 'on',
    label: ['service=cscb'],
    ...(profile.templatePermissions.deny.length ? { deny: [...profile.templatePermissions.deny] } : {}),
    ...(profile.templatePermissions.allowReply ? { allow: [REPLY_TOOL_ALLOW_RULE] } : {}),
    agent: profile.agent,
    overwrite: true,
    // `extra_env` is omitted: no installation-wide env-var source in today's
    // config schema. Per-persona CLAUDE_CONFIG_DIR and CSCB_CRONTABLE_PATH,
    // and CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false for every persona, are
    // supplied at spawn time via SpawnParams.extra_env (see
    // buildSpawnParams in session-manager.ts). agent-director
    // stores that env with the row at spawn, and a resume restores it.
  }
}

// ---------------------------------------------------------------------------
// installer
// ---------------------------------------------------------------------------

/**
 * The boot install's one-line detail of a rejected `makeTemplate`: a typed
 * agent-director error's name and description, else the thrown value's
 * message. It goes to the fatal startup error, not a Slack or
 * agent-director log line.
 */
function describeTemplateFailure(err: unknown): string {
  const deliveryFailure = deliveryLaunchFailureNameOf(err)
  if (deliveryFailure !== undefined) return deliveryFailure
  return err instanceof AgentDirectorError ? `${err.errName}: ${err.errDescription}` : untypedMessage(err)
}

/** The boot install's detail of an untyped throw: its message. */
function untypedMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Install every registered template at boot; any rejection is fatal.
 * Preserve the original first-template result after all installations succeed.
 */
export async function installSlackChannelBotTemplate(
  deps?: Partial<TemplateInstallDeps>,
): Promise<MakeTemplateResult> {
  const d = mergeDeps(deps)
  const client = d.getClient() as {
    makeTemplate: (p: MakeTemplateParams) => Promise<MakeTemplateResult>
  }
  let firstResult: MakeTemplateResult | undefined
  const templates = SUPPORTED_AGENTS.flatMap(agent => {
    const profile = agentProfileFor(agent)
    return profile.templates.map(variant => buildTemplateParams(profile, variant))
  })
  for (const params of templates) {
    try {
      const result = await client.makeTemplate(params)
      firstResult ??= result
    } catch (err) {
      d.recordStartupError(
        'ad-template-install',
        `Failed to install agent-director template '${params.name}'. Detail: ${describeTemplateFailure(err)}`,
      )
      d.exit(1)
      // unreachable; placates TS when exit() is mocked in tests
      return { path: '' }
    }
  }
  return firstResult!
}
