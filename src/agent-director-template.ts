/**
 * agent-director-template.ts — boot-time template install, and its
 * apply-time refresh (step 5).
 *
 * Builds two `MakeTemplateParams` snapshots from the resolved PersonaConfig:
 * `slack-channel-bot` (Busy Send) and `slack-channel-bot-typed` (Typed).
 * Each `client.makeTemplate({ ..., overwrite: true })` ensures that named
 * Template has the right contents after boot, regardless of prior state.
 *
 * The start arguments come from one builder, `buildStartAgentArgs`, shared
 * with session-manager.ts `buildSpawnParams`. agent-director replaces a
 * template's `agent_args` wholesale with a call's own, and every plain and
 * reuse spawn passes its own: the same builder over the configuration in
 * effect since start, plus the persona's `model` and `effort` start
 * options. So the template's `agent_args` are not what launches use; they
 * keep their boot contents. Each spawn stores its own persona's memory rule.
 *
 * Atomic replacement is the library's responsibility (sibling-tempfile +
 * rename(2), shipped in agent-director v0.4.3).
 *
 * On any rejection — `ErrTemplateMalformed`, `ErrTemplateNameUnsafe`, any
 * other `AgentDirectorError`, or a non-typed throw — either boot install
 * records a fatal startup error naming its Template and exits non-zero.
 * Both installs must succeed before boot continues.
 *
 * The refresh (`refreshSlackChannelBotTemplate`) attempts both Templates
 * after a confirmed configuration change whose set of effective config
 * directories changed (the reload apply runs it only then, from the change
 * plan's `configDirsChanged`). Only the memory-read `allow` rules follow the
 * new persona set; every other field, the server-wide `agent_args`
 * included, comes from that Template's separately retained boot snapshot.
 * The pair is non-atomic: a rejection leaves that Template as last installed,
 * logs one nonfatal line and does not prevent the other refresh. Nothing
 * retries it. The result includes both outcomes and succeeds only if both do.
 *
 * SPDX-License-Identifier: MIT
 */

import * as fs from 'node:fs'
import { botSystemPromptPath } from './bot-system-prompt.ts'
import { AGENT_DELIVERY_VALUES, MCP_SERVER_NAME, resolveServerStateDir } from './config.ts'
import { homedir } from 'node:os'
import { posix as pathPosix } from 'node:path'
import type { DeliverySetting, MakeTemplateParams, MakeTemplateResult } from 'agent-director'

import {
  AgentDirectorError,
} from './agent-director-errors.ts'
import { getClient, AGENT_DELIVERY_TEMPLATE_NAMES } from './agent-director-client.ts'
import { recordStartupError } from './startup-errors.ts'
import type { AgentDelivery, PersonaConfig } from './config.ts'
import { effectiveClaudeConfigDirs, personaSystemPromptPath } from './persona-identity.ts'
import { describeLogMessage, describeThrownValue, isSafeIdentifier } from './persona-connection-errors.ts'
import { deliveryLaunchFailureNameOf } from './ad-error-class.ts'

// ---------------------------------------------------------------------------
// Injectable dependency surface
// ---------------------------------------------------------------------------

export interface TemplateInstallDeps {
  /** Hook that returns the live singleton Client. */
  getClient: () => unknown
  /** Legacy install dependency, retained for callers; composition owns file reads. */
  accessSync: (path: string, mode?: number) => void
  /** Hook for diagnostic stderr lines (single line, no trailing newline appended). */
  stderrWrite: (msg: string) => void
  /** Startup-error sink (same shape as recordStartupError). */
  recordStartupError: typeof recordStartupError
  /** Process exit hook. */
  exit: (code: number) => never
}

const prodDeps: TemplateInstallDeps = {
  getClient: () => getClient(),
  accessSync: (p, mode) => fs.accessSync(p, mode),
  stderrWrite: (msg) => {
    try {
      process.stderr.write(msg + '\n')
    } catch {
      // best-effort diagnostic; never escalate
    }
  },
  recordStartupError,
  exit: (code) => process.exit(code),
}

function mergeDeps(overrides?: Partial<TemplateInstallDeps>): TemplateInstallDeps {
  return overrides ? { ...prodDeps, ...overrides } : prodDeps
}

// ---------------------------------------------------------------------------
// F5 — memory-read allow-rule derivation
// ---------------------------------------------------------------------------

/**
 * F5 — derive the distinct effective Claude config directories across all
 * personas and emit one memory-subdir Read allow rule per dir (the emitted rule
 * is `Read(//<abs-config-dir>/projects/[STAR]/memory/[STARSTAR])`, scoped to
 * the per-project memory subdirectory only — see the security note at the call
 * site for why the config-dir root is deliberately excluded).
 *
 * Each persona contributes its effective `claude_config_dir` (per-persona,
 * else top-level — already resolved on the `Persona`), the directory
 * session-manager.ts buildSpawnParams exports as `CLAUDE_CONFIG_DIR` at spawn
 * time. When a persona has none, no `CLAUDE_CONFIG_DIR` override is exported;
 * CSCB's entries scrub the starter's selector. The expected default is
 * `~/.claude`; existing tmux globals and saved resume environments are not
 * changed by that scrub. The default must appear here (`resolveClaudeConfigDir`,
 * built from the home directory at call time, not hardcoded), or a subscription-seat persona
 * that relies on the default would get no rule.
 *
 * Persona config dirs are already tilde-expanded and absolute (config.ts), so
 * no `~` can leak into the emitted rule; the default is likewise absolute. The
 * emitted rule uses Claude Code's `//` absolute-path anchor.
 *
 * The set is de-duplicated and sorted, so N personas sharing one config dir
 * yield one rule.
 *
 * @param home  Home directory for the default; the OS home, read at call time.
 */
export function deriveMemoryReadAllowRules(personaConfig: { personas: readonly { claude_config_dir?: string }[] }, home: string = homedir()): string[] {
  // `effectiveClaudeConfigDirs` also carries the guard: a config with zero
  // personas still gets the default-dir rule, matching the spawn-time fallback
  // for any persona that would use the default.
  return effectiveClaudeConfigDirs(personaConfig.personas, home).map((dir) => {
    // `dir` is an absolute POSIX path (leading `/`). Claude Code's absolute
    // anchor is `//<abs-without-leading-slash>`, i.e. exactly two leading
    // slashes total — so join first, then strip the single leading slash and
    // re-prefix `//`.
    const abs = pathPosix.join(dir, 'projects/*/memory/**')
    return `Read(//${abs.replace(/^\/+/, '')})`
  })
}

// ---------------------------------------------------------------------------
// params builder
// ---------------------------------------------------------------------------

/** Reply reminders must not need a human to approve the Slack reply they request. */
export const REPLY_TOOL_ALLOW_RULE = `mcp__${MCP_SERVER_NAME}__reply`

/**
 * Prefix of the one start-argument element carrying a persona's `model`
 * (`--model=<value>`). The option and its value are one element, never
 * `--model` followed by a value element: agent-director's argument policy
 * splits each element at its first `=` and refuses (`ErrSpawnDeniedFlag`,
 * which CSCB classifies UNCLASSIFIED, so the persona would never launch) an
 * element named like a denied option even as another option's value. One
 * element always reads as `--model`, so a value that starts with `-` or
 * holds spaces or `=` is used only as the model; agent-director hands tmux
 * each element as one argument.
 */
export const MODEL_ARG_PREFIX = '--model='

/**
 * Prefix of the one start-argument element carrying a persona's `effort`
 * (`--effort=<level>`): one element, as for `MODEL_ARG_PREFIX`.
 */
export const EFFORT_ARG_PREFIX = '--effort='

/**
 * The start arguments every persona launch passes: the template's
 * `agent_args` (`buildTemplateParams`, with no start values) and every plain
 * and reuse spawn's own (`buildSpawnParams` in session-manager.ts, from the
 * configuration in effect since start and the persona's start values), so
 * the two share their options. The template carries all configured memory rules;
 * an individual spawn stores only its persona's rule. Exported for direct testing.
 *
 * MCP tools without channel arguments, and one mandatory appended prompt
 * file: the persona's for a spawn, the shared file for a boot template.
 *
 * Then `--model=<value>` when `startValues.model` is set and
 * `--effort=<level>` when `startValues.effort` is set, each one element
 * (`MODEL_ARG_PREFIX`, `EFFORT_ARG_PREFIX`) with the value exactly as given
 * (no trimming, quoting or escaping).
 *
 * Then appends `--system-prompt-snapshot off` unless
 * `fresh_system_prompt` is exactly `false`; a configuration without the field
 * gets the pair. It does not depend on `system_prompt_mode`, on the append
 * file probe or on dry run, and is always the last two elements.
 */
export function buildStartAgentArgs(
  config: Pick<PersonaConfig, 'mcp_config_path' | 'fresh_system_prompt' | 'personas'>,
  startValues?: { key: string; model?: string; effort?: string; claude_config_dir?: string },
): string[] {
  const agent_args: string[] = [
    '--mcp-config',
    config.mcp_config_path,
  ]

  const stateDir = resolveServerStateDir()
  agent_args.push('--append-system-prompt-file', startValues
    ? personaSystemPromptPath(stateDir, startValues.key)
    : botSystemPromptPath(stateDir))

  // AD preserves agent_args on resume, but not the template's permissions overlay.
  agent_args.push('--allowedTools', REPLY_TOOL_ALLOW_RULE, ...deriveMemoryReadAllowRules({ personas: startValues ? [startValues] : config.personas }))
  agent_args.push('--disallowedTools', 'AskUserQuestion')

  // the persona's start options, before the optional trailing pair.
  if (startValues?.model !== undefined) agent_args.push(`${MODEL_ARG_PREFIX}${startValues.model}`)
  if (startValues?.effort !== undefined) agent_args.push(`${EFFORT_ARG_PREFIX}${startValues.effort}`)

  // last, after the mandatory composed prompt, so a
  // resumed or restarted bot reloads the current system prompt file and
  // CLAUDE.md. Only a `fresh_system_prompt` of exactly `false` leaves it out.
  if (config.fresh_system_prompt !== false) {
    agent_args.push('--system-prompt-snapshot', 'off')
  }

  return agent_args
}

/**
 * Build the Busy Send parameters used as the shared basis for both named
 * Templates in `buildTemplatePairParams`. Exported for direct testing.
 *
 * `agent_args` are `buildStartAgentArgs(personaConfig)`, with no start
 * values. No CSCB spawn inherits them: every plain and reuse spawn passes
 * its own from the same builder (`buildSpawnParams` in session-manager.ts),
 * which agent-director stores on the row in place of the template's.
 */
export function buildTemplateParams(
  personaConfig: PersonaConfig,
  deps?: Partial<TemplateInstallDeps>,
): MakeTemplateParams {
  const agent_args = buildStartAgentArgs(personaConfig)

  return {
    name: AGENT_DELIVERY_TEMPLATE_NAMES.busy_send,
    delivery: 'busy_send',
    relay_mode: 'on',
    label: ['service=cscb'],
    deny: ['AskUserQuestion'],
    // Pre-allow Read of the per-project MEMORY subdirectory only, so
    // memory-note reads (which always require confirmation) never round-trip
    // to a human as a native TUI prompt — the prompt class that wedged the
    // relay in the contract. Both named Templates are installed at boot and
    // share these permissions, so each gets ONE rule per DISTINCT effective
    // config dir across all personas. F5 code-review fix: the
    // dirs are DERIVED from `personaConfig` (each persona carries its
    // effective `claude_config_dir`: per-persona, else top-level — see
    // src/config.ts) by `deriveMemoryReadAllowRules`, the same directory
    // session-manager.ts buildSpawnParams exports at spawn time (or Claude's
    // default `~/.claude` when a persona has none). The prior implementation's
    // claim that the config dir "is only known at spawn time" was factually
    // wrong; hardcoded home paths also failed on other hosts. All paths are
    // built from the home directory / already-absolute resolved config values,
    // so no `~` leaks into an emitted rule.
    //
    // Syntax: `//` is Claude Code's absolute-path-from-filesystem-root anchor
    // for Read/Edit rules (a single leading `/` would instead anchor at the
    // settings source). `**` is a gitignore-style cross-directory glob.
    // Verified against https://code.claude.com/docs/en/permissions
    // ("//path — Absolute path from filesystem root", e.g.
    // `Read(//Users/alice/secrets/**)`).
    //
    // SECURITY — SCOPE IS DELIBERATELY NARROW. Do NOT widen this to the
    // config-dir ROOT (e.g. `Read(//<config-dir>/**)`), which the ticket
    // originally proposed. That root holds LIVE CREDENTIALS: `settings.json`
    // can carry an API gateway key as ANTHROPIC_API_KEY, and `.claude.json`
    // can carry credential-shaped OAuth/token
    // content, alongside history.jsonl, sessions/, shell-snapshots/ and
    // backups/. Pre-allowing the root would silently turn "agent reads its own
    // notes" into "agent reads the API key with no prompt." Every derived rule
    // is therefore scoped to the `projects/*/memory/**` subdirectory — which
    // holds innocuous markdown notes — and NEVER the config-dir root.
    allow: [REPLY_TOOL_ALLOW_RULE, ...deriveMemoryReadAllowRules(personaConfig)],
    agent: 'claude',
    agent_args,
    overwrite: true,
    // `extra_env` is omitted: no installation-wide env-var source in today's
    // config schema. Per-persona CLAUDE_CONFIG_DIR and CSCB_CRONTABLE_PATH,
    // and CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false for every persona, are
    // supplied at spawn time via SpawnParams.extra_env (see
    // buildSpawnParams in session-manager.ts). agent-director
    // stores that env with the row at spawn, and a resume restores it.
  }
}

/** Both boot snapshots, constructed from the same start arguments and permissions. */
export type TemplateParamsByDelivery = Readonly<Record<AgentDelivery, MakeTemplateParams>>

export function buildTemplatePairParams(personaConfig: PersonaConfig): TemplateParamsByDelivery {
  const shared = buildTemplateParams(personaConfig)
  const forDelivery = (delivery: DeliverySetting): MakeTemplateParams => ({
    ...shared, name: AGENT_DELIVERY_TEMPLATE_NAMES[delivery], delivery,
  })
  return { busy_send: forDelivery('busy_send'), typed: forDelivery('typed') }
}

// ---------------------------------------------------------------------------
// installer
// ---------------------------------------------------------------------------

/** What the boot install wrote: agent-director's result and the params it installed. */
export interface InstalledTemplate extends MakeTemplateResult {
  /**
   * The params this Template's boot install passed to `makeTemplate`:
   * every apply-time refresh keeps its server-wide `agent_args`.
   */
  params: MakeTemplateParams
}

/** Both boot results and their separately retained parameter snapshots. */
export interface InstalledTemplates {
  templates: Readonly<Record<AgentDelivery, InstalledTemplate>>
}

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

/**
 * The refresh's one-line detail of a rejected `makeTemplate`, safe to log: a
 * typed agent-director error's `errName` when it passes `isSafeIdentifier`,
 * then its description as `message="…"` (`describeLogMessage`: through
 * `redactSlackLogText`, on one line, capped at `MAX_LOGGED_MESSAGE_LENGTH`
 * characters) when it has one; any other throw, or a typed error whose
 * `errName` fails the check, only through `describeThrownValue`, which
 * renders the message the same way. Never throws.
 */
function describeRefreshFailure(err: unknown): string {
  const deliveryFailure = deliveryLaunchFailureNameOf(err)
  if (deliveryFailure !== undefined) return deliveryFailure
  try {
    if (err instanceof AgentDirectorError && isSafeIdentifier(err.errName)) {
      const message = describeLogMessage(err.errDescription)
      return message === '' ? err.errName : `${err.errName} ${message}`
    }
  } catch {
    /* an unreadable typed error falls back to the describer */
  }
  return describeThrownValue(err)
}

/** The boot install's detail of an untyped throw: its message. */
function untypedMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Install `slack-channel-bot` (Busy Send) and `slack-channel-bot-typed`
 * (Typed) at boot. Either rejection is fatal and names the failed Template.
 * Resolves only after both installs succeed, retaining each result and its
 * own boot parameters for apply-time refresh. No pair rollback is attempted.
 */
export async function installSlackChannelBotTemplate(
  personaConfig: PersonaConfig,
  deps?: Partial<TemplateInstallDeps>,
): Promise<InstalledTemplates> {
  const d = mergeDeps(deps)
  const client = d.getClient() as {
    makeTemplate: (p: MakeTemplateParams) => Promise<MakeTemplateResult>
  }
  const snapshots = buildTemplatePairParams(personaConfig)
  const install = async (params: MakeTemplateParams): Promise<InstalledTemplate> => {
    try {
      return { ...(await client.makeTemplate(params)), params }
    } catch (err) {
      d.recordStartupError(
        'ad-template-install',
        `Failed to install agent-director template '${params.name}'. Detail: ${describeTemplateFailure(err)}`,
      )
      return d.exit(1)
    }
  }
  const busy_send = await install(snapshots.busy_send)
  const typed = await install(snapshots.typed)
  return { templates: { busy_send, typed } }
}

// ---------------------------------------------------------------------------
// step 5 — apply-time refresh
// ---------------------------------------------------------------------------

/** Dependencies of `refreshSlackChannelBotTemplate`. */
export interface TemplateRefreshDeps {
  /** Returns the agent-director client (production: the singleton `getClient`). */
  getClient: () => unknown
  /** Receives the refresh's one `[slack]` line (the server log). */
  log: (line: string) => void
  /** Home directory for the default config dir's rule; the OS home, read at call time, by default. */
  home?: string
}

/** How the paired, non-atomic refresh ended, with an outcome for each Template. */
export type TemplateRefreshResult =
  | { kind: 'refreshed'; templates: readonly TemplateRefreshOutcome[] }
  /** At least one refresh failed; any successful peer remains installed. */
  | { kind: 'failed'; templates: readonly TemplateRefreshOutcome[] }

export type TemplateRefreshOutcome =
  | { name: string; kind: 'refreshed'; path: string }
  | { name: string; kind: 'failed' }

/**
 * Refresh one named Template from its own retained boot snapshot during
 * apply step 5: `installed` with its memory-read `allow`
 * rules derived afresh from `applied`'s personas (`deriveMemoryReadAllowRules`,
 * the boot install's derivation, so the rule shape and its per-project
 * memory scope are the same, never a config-dir root). The reply-tool allow
 * rule is kept alongside them. Every other field is
 * `installed`'s: `agent_args` keeps the start-time MCP config and
 * system-prompt flags (the append file is not probed again), and `name`,
 * `label`, `deny` and `relay_mode` are unchanged. `applied`'s server-wide
 * values are not read. Always overwrites. The caller decides when to refresh
 * (the apply: when the change plan's `configDirsChanged`); this makes the
 * call every time it is asked.
 *
 * Never rejects and never exits: a rejection (a typed agent-director error
 * or any throw) logs one line and resolves `{ kind: 'failed' }`. The line
 * names a typed error by its `errName` (only when it passes
 * `isSafeIdentifier`) and its description as `message="…"` (URL-like and
 * token-like text redacted by `redactSlackLogText`, on one line, capped at
 * `MAX_LOGGED_MESSAGE_LENGTH` characters), and any other throw, or a typed error
 * with an unsafe `errName`, only through `describeThrownValue` (its type, a
 * safe `code`, its message through `redactSlackLogText` and its stack
 * frames), so a token in a message never reaches the log. No startup
 * error is recorded, nothing is posted and no persona's state is touched,
 * and nothing retries it. A success logs one line too.
 */
async function refreshOneTemplate(
  applied: PersonaConfig,
  installed: MakeTemplateParams,
  deps: TemplateRefreshDeps,
): Promise<{ kind: 'refreshed'; path: string } | { kind: 'failed' }> {
  const memoryRules = deriveMemoryReadAllowRules(applied, deps.home)
  const params: MakeTemplateParams = { ...installed, allow: [REPLY_TOOL_ALLOW_RULE, ...memoryRules], overwrite: true }
  const log = (line: string): void => {
    try {
      deps.log(line)
    } catch {
      /* a failing logger must not fail the refresh */
    }
  }
  try {
    const client = deps.getClient() as { makeTemplate: (p: MakeTemplateParams) => Promise<MakeTemplateResult> }
    const result = await client.makeTemplate(params)
    log(
      `[slack] template refresh: rewrote the agent-director template '${params.name}' with the memory-read rules ` +
        `of the applied config directories (${memoryRules.length} rule(s)); its other arguments are the start's`,
    )
    return { kind: 'refreshed', path: result.path }
  } catch (err) {
    log(
      `[slack] template refresh: refreshing the agent-director template '${params.name}' failed ` +
        `(${describeRefreshFailure(err)}); its memory-read rules stay as last installed until the config ` +
        `directories change again or the server restarts`,
    )
    return { kind: 'failed' }
  }
}

/**
 * Refresh both retained boot snapshots in order, even if one is refused.
 * Nonfatal and non-atomic: keep each outcome and report complete success
 * only when both succeed. A failed peer does not roll back a successful one.
 */
export async function refreshSlackChannelBotTemplate(
  applied: PersonaConfig,
  installed: TemplateParamsByDelivery,
  deps: TemplateRefreshDeps,
): Promise<TemplateRefreshResult> {
  const templates: TemplateRefreshOutcome[] = []
  for (const delivery of AGENT_DELIVERY_VALUES) {
    const params = installed[delivery]
    const result = await refreshOneTemplate(applied, params, deps)
    templates.push({ name: params.name, ...result })
  }
  if (templates.some(result => result.kind === 'failed')) return { kind: 'failed', templates }
  return { kind: 'refreshed', templates }
}
