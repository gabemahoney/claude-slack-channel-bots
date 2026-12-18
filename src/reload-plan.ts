import { BUSY_SEND_TIMING_CHANGE_CLAUSE } from './reload-preview-clauses.ts'
/**
 * reload-plan.ts — The structured change plan and the pending-change preview
 *
 *
 * `buildChangePlan` classifies a candidate configuration against the applied
 * one, persona by persona and setting by setting, in the terms of the
 * table: added, removed, destructively modified, modified in place, changed
 * credentials, next-launch changes (own or inherited) and unchanged, plus the
 * changed server-wide settings. Both channel modes use the same list and
 * destination; a change of the switch has a line of its own
 * (`modeSwitchLine`). The reload detection tick builds it every
 * pass, and a confirmed apply (`reload-apply.ts`) acts on the plan that pass
 * built from the confirmed bytes, never a second diff, so what is applied is
 * what was previewed.
 *
 * The preview is rendered from the plan, never from a second diff:
 * - `renderPreview` / `renderPreviewLines`: the body of `config.json.pending`.
 * A header with the counts (`changePlanCounts`,
 *   `renderChangePlanCounts`, reused by the `reload-applied` line), then one
 *   line per affected persona and changed setting; removals and destructive
 *   modifies start with `DESTRUCTIVE:` and say the persona will be retired:
 *   its session stopped and never resumed, and a destructive modify's brought
 * up fresh (`removedLine`, `destructiveLine`). An invalid
 *   candidate renders one `INVALID` line, a plan with no effect `no effective
 *   change`;
 * - `renderPreviewLogLines`: the same lines, each classed `reload-preview`
 * (one class label per line);
 * - `renderInvalidLogLine`: the one `reload-invalid` line of an invalid
 *   candidate.
 *
 * Pure: nothing here reads or writes a file, calls Slack or
 * agent-director, arms a timer, logs or holds state, and nothing runs at
 * import. Every fact that needs I/O (real paths, credentials digests and
 * local validity, the bring-up state, whether an added persona can come up,
 * whether a persona's own Operator Prompt File can be read) is passed in by
 * the caller. The same plan always renders the same text.
 * The plan and every output hold persona keys and names, paths and setting
 * names and validated Agent Delivery values only: never a token,
 * credentials content or a digest.
 *
 * SPDX-License-Identifier: MIT
 */

import { queueRetentionClause } from './reload-preview-clauses.ts'
import { botMcpUrl } from './bot-mcp-url.ts'
import { AGENT_FOLDER_SETTINGS, CLAUDE_PROFILE, agentProfileFor, sameAgentDeclaration, type SupportedAgent } from './agent-profiles.ts'
import { agentSwitchClause, AGENT_FOLDER_NEXT_LAUNCH_CLAUSE, mcpUrlChangeClause } from './reload-preview-clauses.ts'
export { agentSwitchClause, AGENT_FOLDER_NEXT_LAUNCH_CLAUSE, mcpUrlChangeClause } from './reload-preview-clauses.ts'
import { restoredAgentClause, REFUSED_AGENT_KEPT_CLAUSE } from './reload-preview-clauses.ts'
import { agentDeliveryChangeClause, restoredAgentDeliveryClause, REFUSED_AGENT_CLAUSE, REFUSED_AGENT_DELIVERY_KEPT_CLAUSE } from './reload-preview-clauses.ts'
export { agentDeliveryChangeClause } from './reload-preview-clauses.ts'
import { REVIEW_OMISSION_CLAUSE, REVIEW_FUTURE_CLAUSE, REVIEW_RESET_CLAUSE, REVIEW_RETENTION_CLAUSE, REVIEW_ABSENCE_REPLACEMENT } from './reload-preview-clauses.ts'
import type { ReviewedChannelEffect } from './shared-channels.ts'
import type { MembershipReading } from './channel-membership.ts'
import { reviewIntentLine } from './reload-request.ts'
import {
  channelModeOf,
  configReadFailurePredicate,
  PERSONA_TOP_LEVEL_KEYS,
  SERVER_PATH_SETTINGS,
  type ChannelMode,
  isSupportedPersona,
  isRefusedPersona,
  buildPersonaRefusalReason,
  type AgentDelivery,
  type RefusedPersona,
  type ConfiguredPersona,
  type PersonaFields,
  type Persona,
  type PersonaConfig,
} from './config.ts'
import { isCredentialsBroken, type PersonaBringUpState } from './persona-bringup-controller.ts'
import type { CredentialsDigest } from './persona-credentials.ts'
import { escapeCause } from './persona-diagnostics.ts'
import { renderPersonaRef } from './persona-identity.ts'
import { shellQuoteSessionName } from './conflict-latch.ts'
import { DESTRUCTIVE_PREFIX, DESTRUCTIVE_RETIRED_CLAUSE, REMOVED_RETIRED_CLAUSE } from './reload-preview-clauses.ts'

// ---------------------------------------------------------------------------
// Diagnostic classes; listed in `RELOAD_DIAGNOSTIC_CLASSES`
// ---------------------------------------------------------------------------

/**
 * The pending-change preview of a valid candidate, logged once per change of
 * the pending state: every line of the preview carries this class.
 */
export const RELOAD_PREVIEW = 'reload-preview'

/**
 * A pending candidate that is invalid (it fails validation, or the
 * configuration file is missing or unreadable while a record exists): one
 * line with the full validation error, logged once per change of the pending
 * state. Nothing will be applied.
 */
export const RELOAD_INVALID = 'reload-invalid'

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** What a confirmed apply would apply: the configuration file as it stands. */
export type ChangePlanCandidate =
  /** Valid in default mode (full real-path checks). */
  | { kind: 'valid'; config: PersonaConfig }
  /**
   * Fails validation; `error` is the loader's full message (a parse error
   * with its line and column), which echoes no rejected value and no key
   * name that could be a token.
   */
  | { kind: 'invalid'; error: string }
  /** The configuration file at `path` is missing or cannot be read while a record exists. */
  | { kind: 'unreadable'; path: string; missing: boolean; code: string | undefined }

/**
 * A fact the caller tried to gather and could not (its query or check threw):
 * the plan records it as not known, and the preview says it could not be
 * checked rather than claiming either answer.
 */
export const FACT_UNKNOWN = 'unknown'

/** The marker of a fact that could not be gathered. */
export type FactUnknown = typeof FACT_UNKNOWN

/**
 * Why an added persona cannot come up: one failed local bring-up check (
 * steps 1 and 2, and the claude_config_dir check its bring-up runs
 * before step 3).
 */
export interface AddedPersonaCause {
  step: 'credentials' | 'working-directory' | 'claude-config-dir'
  /** The step's cause, as its check words it: token-free, never file content. */
  cause: string
}

/**
 * The facts `buildChangePlan` needs that depend on I/O, gathered by the
 * caller. Every lookup is pure from the plan's side and may be called any
 * number of times.
 */
export interface ChangePlanFacts {
  sharedReview?: { generation: number; channels: ReviewedChannelEffect[] }
  membership?(key: string, channel: string, mode: ChannelMode): MembershipReading
  /** External open-item fact; this planner performs no queue I/O. */
  queueOpenCount?(key: string): number
  /**
   * The comparison form of a configured path (production:
   * `resolveRealPath`): the only source of path identity. Consulted only to
   * compare two paths written differently; two equal strings are the same
   * path.
   */
  realPath(path: string): string
  /** Selected Agent Folder's strict real path; never an ordinary-path lexical fallback. */
  agentFolderRealPath?(persona: Persona): string | FactUnknown
  /** Strict comparison of folder declarations, including server-wide defaults. */
  strictRealPath?(path: string): string | FactUnknown
  /**
   * Dry run: no credentials file is read, and
   * credentials never count as changed. Default false.
   */
  dryRun?: boolean
  /**
   * The digest or marker of the credentials file at `path` as it stands
   * (`credentialsDigest`), by the path as the configuration names it
   * (absolute, tilde-expanded); undefined when it was not read.
   */
  currentCredentialsDigest?(path: string): CredentialsDigest | undefined
  /**
   * The digest or marker held for an applied persona: what its bring-up
   * connected with, is retrying with or broke with; undefined when nothing is
   * held.
   */
  heldCredentialsDigest?(key: string): CredentialsDigest | undefined
  /**
   * Why the credentials file at `path`, as it stands, is not locally valid
   * (missing, unreadable, or bad shape or prefix), worded as the credentials
   * check words it (production: `credentialsReadProblem` over the bytes the
   * pass already read); undefined when it is valid or was not read. Consulted
   * only for a credentials-changed persona. Token-free: never file content.
   */
  credentialsProblem?(path: string): string | undefined
  /**
   * An applied persona's current bring-up state (its outcome and causes);
   * undefined for a persona the controller does not know (not broken);
   * `FACT_UNKNOWN` when the state could not be queried.
   */
  bringUpState?(key: string): Pick<PersonaBringUpState, 'outcome' | 'causes'> | FactUnknown | undefined
  /**
   * For each added persona, by key, the causes that stop it coming up
   * (credentials first), or `FACT_UNKNOWN` when they could not be checked. An
   * added persona absent here, or with no causes, is taken to come up.
   */
  addedCannotComeUp?: ReadonlyMap<string, readonly AddedPersonaCause[] | FactUnknown>
  /**
   * Why a candidate persona's effective claude_config_dir cannot be resolved
   * to a real path, as the claude_config_dir check its bring-up and launch
   * run words it (its `problem`; production: `checkConfigDir`, the
   * one the added-persona check uses); undefined when it resolves, a
   * directory not created yet under a resolvable ancestor included;
   * `FACT_UNKNOWN` when it could not be checked. Consulted only for a persona
   * present in both configurations whose effective claude_config_dir changed
   * (its own, or through the top-level default it inherits; a destructive
   * modify included). Absent: nothing is known to stop them.
   */
  configDirProblem?(persona: Persona): string | FactUnknown | undefined
  /**
   * Why the Operator Prompt File at `path` (absolute, as the candidate
   * persona names it) cannot be read at a launch, as the launch's opener
   * decides it (its problem; production: `operatorPromptFileProblem`, a
   * `configReadFailurePredicate` predicate or `is not a regular file`);
   * undefined when it is readable; `FACT_UNKNOWN` when it could not be
   * checked. Consulted only for a candidate persona whose Effective
   * `system_prompt_mode` is `append` and whose file is its own (by its own
   * flag), when a prompt key of its next launch changed (own or inherited),
   * its file or Effective mode changed alongside a destructive modify, or it
   * is added. Absent: nothing is known to stop it.
   */
  operatorPromptFileProblem?(path: string): string | FactUnknown | undefined
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** A persona in a plan: its key, its name and its position in the configuration it comes from. */
export interface ChangePlanPersonaRef {
  key: string
  name: string
  /** Its index in the candidate's `personas` (the applied set's for a removed persona). */
  index: number
}

/**
 * The settings whose change retires a persona:
 * its session is stopped and never resumed, its key recorded as retired at
 * apply step 1, and it is brought up fresh. In the order they are
 * reported.
 */
export const DESTRUCTIVE_SETTINGS = ['name', 'credentials_file', 'working_directory'] as const

/** A setting whose change retires the persona and brings it up fresh. */
export type DestructiveSetting = (typeof DESTRUCTIVE_SETTINGS)[number]

/**
 * The settings applied in place, immediately,
 * in the order they are reported. Both modes use the same channel list,
 * destination, DM, reply reminder, Reaction Notice and agent settings.
 */
export const IN_PLACE_SETTINGS = [
  'channels',
  'delivery',
  'permission_prompts',
  'dm.enabled',
  'dm.contact',
  'stop_hook_bootstrap',
  'reaction_notices',
] as const

/** An ordinary setting applied in place. */
type OrdinaryInPlaceSetting = (typeof IN_PLACE_SETTINGS)[number]

/** Service transitions retain their setting name; supported delivery changes are next-launch only. */
export type InPlaceSetting = OrdinaryInPlaceSetting | 'agent' | 'agent_delivery'

/** The server-wide setting that picks the channel mode; it has a preview line of its own. */
export const MODE_SWITCH_SETTING = 'channel_mode'

/**
 * The settings that take effect at the persona's next launch (reactions at
 * its next launch or server start, whichever comes first), in report order.
 * `model` and `effort` are persona-only. The remaining settings inherit
 * top-level defaults and take effect for each inheriting persona at its next
 * launch, without requiring a server restart.
 */
export const NEXT_LAUNCH_SETTINGS = [
  'claude_config_dir',
  'codex_home',
  'model',
  'effort',
  'append_system_prompt_file',
  'system_prompt_mode',
  'queued_ack_reaction',
  'ack_reaction',
  'agent',
  'agent_delivery',
  'busy_send_timing',
] as const

/** A setting that takes effect at the persona's next launch. */
export type NextLaunchSetting = (typeof NEXT_LAUNCH_SETTINGS)[number]

/**
 * The next-launch settings in `PERSONA_TOP_LEVEL_KEYS`: the top-level
 * settings a persona inherits when its entry omits them.
 */
export const INHERITED_DEFAULTS = [
  'claude_config_dir',
  'append_system_prompt_file',
  'system_prompt_mode',
  'queued_ack_reaction',
  'ack_reaction',
] as const satisfies readonly NextLaunchSetting[]

/** A next-launch setting with a top-level value a persona can inherit. */
export type InheritedDefault = (typeof INHERITED_DEFAULTS)[number]

/** Whether `name` is a next-launch setting with a top-level value. */
export function isInheritedDefault(name: string): name is InheritedDefault {
  return (INHERITED_DEFAULTS as readonly string[]).includes(name)
}

/** An added persona. */
export interface AddedPersonaChange extends ChangePlanPersonaRef {
  /**
   * Why it cannot come up, credentials first; empty when nothing known stops
   * it; undefined when whether it can come up could not be checked.
   */
  cannotComeUp: AddedPersonaCause[] | undefined
  /** See `OwnPromptFileProblem`. */
  ownPromptFileProblem?: OwnPromptFileProblem
}

/**
 * Why a persona whose effective claude_config_dir changed cannot come up with
 * the new one: the claude_config_dir check's problem (`ChangePlanFacts.configDirProblem`),
 * or `FACT_UNKNOWN` when it could not be checked. Absent when the directory
 * did not change or resolves.
 */
export type ConfigDirUnresolvable = string | FactUnknown

/**
 * Why a consulted persona's own Operator Prompt File cannot be read at its
 * next launch, so its Persona Prompt File holds the Tag Description only: the
 * opener's problem (`ChangePlanFacts.operatorPromptFileProblem`), or
 * `FACT_UNKNOWN` when it could not be checked. Absent when the plan did not
 * consult the persona or the file is readable.
 */
export type OwnPromptFileProblem = string | FactUnknown

/**
 * A persona whose `name`, `credentials_file` or `working_directory` (by real
 * path) changed: retired (its key recorded at apply step 1, its session
 * stopped and never resumed), then brought up fresh.
 */
export interface DestructivePersonaChange extends ChangePlanPersonaRef {
  /** Informational old-side refusal; identity retirement still takes precedence. */
  previousRefusal?: RefusedPersonaChange
  /** The changed settings, in `DESTRUCTIVE_SETTINGS` order. */
  settings: DestructiveSetting[]
  /** The candidate's `credentials_file`. */
  credentials_file: string
  /** The candidate's `working_directory`. */
  working_directory: string
  /**
   * Its effective claude_config_dir changed too (by real path) and cannot be
   * resolved, or could not be checked: the bring-up at apply holds it.
   */
  configDirUnresolvable?: ConfigDirUnresolvable
  /** Its own prompt file or Effective mode changed too; see `OwnPromptFileProblem`. */
  ownPromptFileProblem?: OwnPromptFileProblem
}

/** A persona with settings applied in place. */
export interface InPlacePersonaChange extends ChangePlanPersonaRef {
  /** The changed settings, in `IN_PLACE_SETTINGS` order. */
  settings: InPlaceSetting[]
  /** Identity-unchanged service transition, classified once with the settings. */
  agentChange?: AgentServiceChange
}

export type AgentServiceChange =
  | { kind: 'bring-up'; agent: SupportedAgent; agentDelivery?: AgentDelivery }
  | { kind: 'refuse' }
  | { kind: 'refusal-changed' }

/** Informational only: never an additional change or lifecycle action. */
export interface RefusedPersonaChange extends ChangePlanPersonaRef {
  reason: RefusedPersona['refusal']['reason']
  /** The config owner's safe reason sentences, without the indexed reference. */
  reasonText: string
}

/** A persona whose credentials file, at the same path, has changed content. */
export interface CredentialsPersonaChange extends ChangePlanPersonaRef {
  /** The credentials file, as the candidate names it. */
  path: string
  /**
   * The persona is currently broken by its credentials: it is brought up at
   * apply rather than reconnected (step 5). Undefined when its
   * bring-up state could not be queried.
   */
  credentialsBroken: boolean | undefined
  /**
   * The persona is retrying its bring-up (Slack-unreachable,
   * directory-broken, or held for its claude_config_dir), or its
   * first Slack attempt is in flight: it has no connection and retries with
   * the new content, or, when the new content is not locally
   * valid, with its current content. Undefined when its bring-up state could
   * not be queried.
   */
  retrying?: boolean
  /**
   * Why the new content is not locally valid (the file is missing, unreadable
   * or locally invalid), as the credentials check words it; undefined when it
   * is valid. For a persona that is up, applying it keeps the current
   * connection and logs `persona-credentials-change-failed`; a
   * credentials-broken persona stays broken. Token-free.
   */
  problem?: string
}

/** A persona whose next launch changes. */
export interface NextLaunchPersonaChange extends ChangePlanPersonaRef {
  agentSwitch?: { before: SupportedAgent; after: SupportedAgent }
  /** Profile fact for a changed prompt: resume retains the conversation's instructions. */
  promptRequiresFreshConversation?: true
  /** Both values come from supported entries, never from rejected input. */
  agentDelivery?: { before?: AgentDelivery; after?: AgentDelivery }
  /**
   * Settings the persona's own entry changed, in `NEXT_LAUNCH_SETTINGS`
   * order; changed `model`, `effort` and supported `agent_delivery` are always here.
   */
  own: NextLaunchSetting[]
  /**
   * Settings that changed through the top-level default it inherits, in
   * `NEXT_LAUNCH_SETTINGS` order: only `INHERITED_DEFAULTS`.
   */
  inherited: NextLaunchSetting[]
  /**
   * Its claude_config_dir changed (own or inherited) to one that cannot be
   * resolved, or could not be checked: at its next launch it is held (its
   * Slack connection closed, its launch waiting until the directory
   * resolves) instead of coming up.
   */
  configDirUnresolvable?: ConfigDirUnresolvable
  /**
   * `append_system_prompt_file` or `system_prompt_mode` changed (own or
   * inherited); see `OwnPromptFileProblem`.
   */
  ownPromptFileProblem?: OwnPromptFileProblem
}

/**
 * A persona an inherited next-launch default (`NEXT_LAUNCH_SETTINGS`) reaches
 * (one whose Effective value followed the top-level change): its reference,
 * for `claude_config_dir` whether the new directory stops it, and for
 * `append_system_prompt_file` and `system_prompt_mode` whether its own
 * prompt file cannot be read.
 */
export interface InheritingPersonaRef extends ChangePlanPersonaRef {
  /** See `NextLaunchPersonaChange.promptRequiresFreshConversation`; only for the prompt keys. */
  promptRequiresFreshConversation?: true
  /** See `NextLaunchPersonaChange.configDirUnresolvable`; only for `claude_config_dir`. */
  configDirUnresolvable?: ConfigDirUnresolvable
  /** See `NextLaunchPersonaChange.ownPromptFileProblem`; only for the prompt keys. */
  ownPromptFileProblem?: OwnPromptFileProblem
}

/** A changed server-wide setting, compared by resolved value (paths by real path). */
export interface ServerSettingChange {
  /** Configured profiles whose next launch needs a new conversation after a port/bind change. */
  mcpUrlChangedFor?: ChangePlanPersonaRef[]
  /** The top-level key. */
  name: string
  /**
   * For inherited defaults (the `NEXT_LAUNCH_SETTINGS` and
   * `stop_hook_bootstrap`): the personas, present in both configurations and
   * not destructively modified, whose Effective value changes through it, in
   * candidate order; a persona that sets its own value is not listed, nor,
   * for `append_system_prompt_file`, one whose Effective
   * `system_prompt_mode` is `none` before and after. Absent for any other
   * setting.
   */
  inheritedBy?: InheritingPersonaRef[]
  /**
   * For `append_system_prompt_file` only: `true` when the candidate's
   * top-level `system_prompt_mode` is `none` and did not change, so the
   * shared prompt file a conversation started by an earlier release reads
   * holds no Operator Prompt File before or after and the change cannot
   * reach one. Absent otherwise, every other prompt-key change included,
   * even one that leaves the shared file's content the same (a file that
   * stays unreadable, a mode change to `none` with no top-level file): the
   * plan holds no fact about the file's content.
   */
  earlierReleaseUnaffected?: true
  /**
   * For the switch (`channel_mode`) only: the
   * channel mode the change turns on. Absent for any other setting.
   */
  mode?: ChannelMode
  /**
   * For the switch only: every persona present in both configurations, in
   * candidate order, each of which the mode turned on applies to in place.
   * Absent for any other setting.
   */
  personas?: ChangePlanPersonaRef[]
}

/** The plan of a valid candidate. */
export interface ValidChangePlan {
  /** Safe, deterministic facts from the same authority merge used at apply. */
  sharedReview?: { generation: number; channels: ReviewedChannelView[] }
  valid: true
  /** Every candidate refusal, in candidate order, including unchanged entries. */
  refused: RefusedPersonaChange[]
  /** Candidate personas whose key the applied set lacks, in candidate order. */
  added: AddedPersonaChange[]
  /** Applied personas whose key the candidate lacks, in applied order. */
  removed: Array<ChangePlanPersonaRef & { queueOpenCount?: number; previousRefusal?: RefusedPersonaChange }>
  /** In candidate order; never also in `inPlace`, `credentials` or `nextLaunch`. */
  destructive: DestructivePersonaChange[]
  /** In candidate order. */
  inPlace: InPlacePersonaChange[]
  /** In candidate order. Never set in dry run or when nothing is held. */
  credentials: CredentialsPersonaChange[]
  /** In candidate order. */
  nextLaunch: NextLaunchPersonaChange[]
  /** Candidate personas present in both with nothing changed, in candidate order. */
  unchanged: ChangePlanPersonaRef[]
  /** In the fixed order of the top-level keys. */
  settings: ServerSettingChange[]
  /**
   * True exactly when every persona is unchanged and no server-wide setting
   * changed.
   */
  noEffectiveChange: boolean
}

/** The plan of an invalid candidate: nothing will be applied. */
export interface InvalidChangePlan {
  valid: false
  candidate: Exclude<ChangePlanCandidate, { kind: 'valid' }>
  /** The full validation error, or the sentence saying the configuration file is missing or unreadable. */
  error: string
}

/** The structured change plan. */
export type ChangePlan = ValidChangePlan | InvalidChangePlan

export interface ReviewedChannelView extends ReviewedChannelEffect {
  membership: MembershipReading
  currentEffective: string
  effective: string
  activatesInStrict: boolean
}
export function reviewedChannelViews(applied: PersonaConfig, next: PersonaConfig, facts: ChangePlanFacts): ReviewedChannelView[] {
  return (facts.sharedReview?.channels ?? []).map(effect => {
    const membership: MembershipReading = effect.replacement ? { kind: 'unresolved', reason: 'current-membership-missing' } :
      facts.membership?.(effect.key, effect.channel, next.channel_mode) ?? { kind: 'unresolved', reason: 'current-membership-missing' }
    const effective = effect.reviewed === undefined ? 'unlisted' : effect.reviewed === 'off' ? 'off' :
      membership.kind === 'eligible' ? effect.reviewed : membership.kind === 'ineligible' ? `inactive (${membership.reason})` : `unverified (${membership.reason})`
    const before = facts.membership?.(effect.key, effect.channel, applied.channel_mode)
    const currentEffective = effect.saved === undefined ? 'unlisted' : effect.saved === 'off' ? 'off' :
      before?.kind === 'eligible' ? effect.saved : before?.kind === 'ineligible' ? `inactive (${before.reason})` : 'unverified'
    return { ...effect, membership, effective, currentEffective,
      activatesInStrict: applied.channel_mode === 'open' && next.channel_mode === 'strict' &&
        effect.reviewed === 'mentions' && membership.kind === 'eligible' && before?.kind === 'ineligible' && before.reason === 'external-sharing' }
  }).sort((a, b) => a.key.localeCompare(b.key) || a.channel.localeCompare(b.channel) || a.kind.localeCompare(b.kind))
}
export function reviewedChannelLine(channel: ReviewedChannelView): string {
  const { key, kind, saved, reviewed, replacement, membership, effective } = channel
  const intent = kind === 'declared' || kind === 'edited'
  const clauses = kind === 'reset' || (replacement && !intent) ? REVIEW_RESET_CLAUSE : replacement && intent ? REVIEW_RETENTION_CLAUSE :
    intent && membership.kind !== 'eligible' ? REVIEW_FUTURE_CLAUSE : kind === 'omitted' || kind === 'automatic' ? REVIEW_OMISSION_CLAUSE : ''
  const overwrite = intent && saved !== undefined && saved !== reviewed ? ' Deliberately overwrites the current saved choice.' : ''
  const sameValue = intent && (replacement ? channel.inherited : saved) === reviewed ? ' Explicit same-value assignment.' : ''
  return `Channel persona=${key} channel=${channel.channel}: ${kind}; saved=${saved ?? 'none'}; reviewed=${reviewed ?? 'none'}; ` +
    `saved order=${channel.previousOrder ?? 'none'}; membership=${membership.kind}; effective now=${channel.currentEffective}; reviewed effective=${effective}.${overwrite}${sameValue}${clauses ? ` ${clauses}` : ''}` +
    (channel.activatesInStrict ? ' The saved mentions choice becomes eligible in strict; the saved value is unchanged.' : '') +
    (channel.absenceReplacement ? ` ${REVIEW_ABSENCE_REPLACEMENT}` : '')
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

/** The server-wide settings, in the fixed order they are reported. */
const SERVER_SETTINGS: readonly string[] = PERSONA_TOP_LEVEL_KEYS.filter((key) => key !== 'personas')

/** The server-wide settings that hold a path: compared by real path. */
const SERVER_PATH_SETTING_SET: ReadonlySet<string> = new Set<string>(SERVER_PATH_SETTINGS)

function refOf(persona: PersonaFields): ChangePlanPersonaRef {
  return { key: persona.key, name: persona.name, index: persona.index }
}

function refusalOf(persona: RefusedPersona): RefusedPersonaChange {
  return { ...refOf(persona), reason: persona.refusal.reason, reasonText: buildPersonaRefusalReason(persona.refusal.reason) }
}

/**
 * The candidate personas whose key the applied set lacks, in candidate order.
 * Pure. These are the personas `buildChangePlan` classifies as added, so a
 * caller gathers the facts about them (`ChangePlanFacts.addedCannotComeUp`)
 * without building the plan first.
 */
export function addedPersonas(applied: PersonaConfig, candidate: PersonaConfig): ConfiguredPersona[] {
  const appliedKeys = new Set(applied.personas.map((p) => p.key))
  return candidate.personas.filter((p) => !appliedKeys.has(p.key))
}

/** The sentence an invalid candidate reports. */
function invalidCandidateError(candidate: Exclude<ChangePlanCandidate, { kind: 'valid' }>): string {
  if (candidate.kind === 'invalid') return candidate.error
  // `missing` decides "does not exist" even when the code alone would not.
  const what = candidate.missing ? 'does not exist' : configReadFailurePredicate(candidate.code)
  return `the configuration file ${JSON.stringify(candidate.path)} ${what}.`
}

/** Path identity through `facts.realPath`: equal strings, or equal comparison forms; an absent path equals only an absent one. */
function samePathWith(facts: ChangePlanFacts): (a: string | undefined, b: string | undefined) => boolean {
  return (a, b) => a === b || (a !== undefined && b !== undefined && facts.realPath(a) === facts.realPath(b))
}

function sameFolderPathWith(facts: ChangePlanFacts): (a: unknown, b: unknown) => boolean {
  return (a, b) => {
    if (a === b) return true
    if (typeof a !== 'string' || typeof b !== 'string') return false
    const left = facts.strictRealPath?.(a)
    const right = facts.strictRealPath?.(b)
    return left !== undefined && right !== undefined && left !== FACT_UNKNOWN && right !== FACT_UNKNOWN && left === right
  }
}

/** Shared channel, destination, DM, reminder, Reaction Notice and Agent settings apply in place in either mode. */
function personaSectionChanges(before: ConfiguredPersona, after: ConfiguredPersona): InPlaceSetting[] {
  const was = new Map(before.channels.map((c) => [c.id, c.delivery]))
  const now = new Map(after.channels.map((c) => [c.id, c.delivery]))
  const changed: Record<OrdinaryInPlaceSetting, boolean> = {
    channels: was.size !== now.size || [...now.keys()].some((id) => !was.has(id)),
    delivery: [...now].some(([id, delivery]) => was.has(id) && was.get(id) !== delivery),
    permission_prompts: before.permission_prompts !== after.permission_prompts,
    'dm.enabled': before.dm.enabled !== after.dm.enabled,
    'dm.contact': before.dm.contact !== after.dm.contact,
    stop_hook_bootstrap: before.stop_hook_bootstrap !== after.stop_hook_bootstrap,
    reaction_notices: before.reaction_notices !== after.reaction_notices,
  }
  const settings: InPlaceSetting[] = IN_PLACE_SETTINGS.filter((setting) => changed[setting])
  return settings
}

/** No selected folder exists for a refusal. Only strict facts can equate different declarations. */
function sameAgentFolder(before: ConfiguredPersona, after: ConfiguredPersona, facts: ChangePlanFacts): boolean {
  if (!isSupportedPersona(before) || !isSupportedPersona(after)) return !isSupportedPersona(before) && !isSupportedPersona(after)
  const oldKey = agentProfileFor(before.agent).agentFolder.settingKey
  const newKey = agentProfileFor(after.agent).agentFolder.settingKey
  if (oldKey === newKey && before[oldKey] === after[newKey]) return true
  const oldPath = facts.agentFolderRealPath?.(before)
  const newPath = facts.agentFolderRealPath?.(after)
  return oldPath !== undefined && newPath !== undefined && oldPath !== FACT_UNKNOWN && newPath !== FACT_UNKNOWN && oldPath === newPath
}

/** Refusal structure is normalized by config; rejected values never reach the plan. */
function agentServiceChange(before: ConfiguredPersona, after: ConfiguredPersona): AgentServiceChange | undefined {
  if (isSupportedPersona(after)) {
    if (!isRefusedPersona(before)) return undefined
    const restoredDelivery = before.refusal.reason === 'agent_delivery_missing' || before.refusal.reason === 'agent_delivery_invalid'
    return { kind: 'bring-up', agent: after.agent,
      ...(restoredDelivery && after.agent_delivery !== undefined ? { agentDelivery: after.agent_delivery } : {}),
    }
  }
  if (isSupportedPersona(before)) return { kind: 'refuse' }
  return before.refusal.reason !== after.refusal.reason ? { kind: 'refusal-changed' } : undefined
}

function serviceChangeSetting(before: ConfiguredPersona, after: ConfiguredPersona): 'agent' | 'agent_delivery' {
  const reason = isRefusedPersona(after) ? after.refusal.reason : isRefusedPersona(before) ? before.refusal.reason : undefined
  return reason === 'agent_delivery_missing' || reason === 'agent_delivery_invalid' ? 'agent_delivery' : 'agent'
}

/** Two values of one server-wide setting are equal (paths by real path, anything else by JSON value). */
function sameSetting(name: string, a: unknown, b: unknown, samePath: ReturnType<typeof samePathWith>): boolean {
  if (SERVER_PATH_SETTING_SET.has(name)) {
    return samePath(typeof a === 'string' ? a : undefined, typeof b === 'string' ? b : undefined)
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

/** A top-level setting's resolved value. */
function settingOf(config: PersonaConfig, name: string): unknown {
  return (config as unknown as Record<string, unknown>)[name]
}

/**
 * The own and inherited next-launch changes of a persona present in both
 * configurations. A change counts as inherited when the top-level default
 * changed and the persona's value followed it: equal to the applied default
 * before and to the candidate default after. Any other change is its own, and
 * so is every change of a setting outside `INHERITED_DEFAULTS` (`model`,
 * `effort`), which has no top-level value.
 * A changed `append_system_prompt_file` is not a change for a persona whose
 * Effective `system_prompt_mode` is `none` before and after: no prompt file
 * is used either way.
 */
function nextLaunchChanges(
  before: ConfiguredPersona,
  after: ConfiguredPersona,
  applied: PersonaConfig,
  candidate: PersonaConfig,
  samePath: ReturnType<typeof samePathWith>,
  facts: ChangePlanFacts,
): Pick<NextLaunchPersonaChange, 'own' | 'inherited' | 'agentDelivery'> {
  const own: NextLaunchSetting[] = []
  const inherited: NextLaunchSetting[] = []
  let agentDelivery: NextLaunchPersonaChange['agentDelivery']
  const promptOffThroughout = before.system_prompt_mode === 'none' && after.system_prompt_mode === 'none'
  for (const setting of NEXT_LAUNCH_SETTINGS) {
    if (setting === 'agent_delivery') {
      if (isSupportedPersona(before) && isSupportedPersona(after) && before.agent_delivery !== after.agent_delivery) {
        own.push(setting)
        agentDelivery = { before: before.agent_delivery, after: after.agent_delivery }
      }
      continue
    }
    if (setting === 'busy_send_timing') {
      if (isSupportedPersona(before) && isSupportedPersona(after) &&
          (!sameAgentDeclaration(before.agent, after.agent) ? before.busy_send_timing !== after.busy_send_timing :
            (before.busy_send_timing ?? 'next_step') !== (after.busy_send_timing ?? 'next_step'))) own.push(setting)
      continue
    }

    if (setting === 'agent') {
      if (isSupportedPersona(before) && isSupportedPersona(after) && !sameAgentDeclaration(before.agent, after.agent)) own.push(setting)
      continue
    }
    if (AGENT_FOLDER_SETTINGS.some(({ settingKey }) => settingKey === setting)) {
      if (!isSupportedPersona(before) || !isSupportedPersona(after)) continue
      const folder = agentProfileFor(after.agent).agentFolder
      if (folder.settingKey !== setting || sameAgentFolder(before, after, facts)) continue
      const oldFolder = agentProfileFor(before.agent).agentFolder
      const sameFolderPath = sameFolderPathWith(facts)
      const followsDefault = folder.inheritTopLevel && oldFolder.inheritTopLevel && oldFolder.settingKey === setting &&
        !sameFolderPath(settingOf(applied, setting), settingOf(candidate, setting)) &&
        sameFolderPath(before[setting], settingOf(applied, setting)) && sameFolderPath(after[setting], settingOf(candidate, setting))
      ;(followsDefault ? inherited : own).push(setting)
      continue
    }
    if (setting === 'append_system_prompt_file' && promptOffThroughout) continue
    const same = (a: unknown, b: unknown): boolean => sameSetting(setting, a, b, samePath)
    if (same(before[setting], after[setting])) continue
    if (!isInheritedDefault(setting)) {
      own.push(setting)
      continue
    }
    const topBefore = settingOf(applied, setting)
    const topAfter = settingOf(candidate, setting)
    const followsDefault = !same(topBefore, topAfter) && same(before[setting], topBefore) && same(after[setting], topAfter)
    ;(followsDefault ? inherited : own).push(setting)
  }
  return { own, inherited, ...(agentDelivery ? { agentDelivery } : {}) }
}

/** The next-launch settings whose change reaches a persona's Operator Prompt File. */
const PROMPT_SETTINGS: readonly NextLaunchSetting[] = ['append_system_prompt_file', 'system_prompt_mode']

/**
 * The consultation rule of `ChangePlanFacts.operatorPromptFileProblem`: when
 * the place asking has a reason to (`reason`: a prompt key of its next launch
 * changed, its file or mode changed alongside a destructive modify, or it is
 * added) and the candidate persona's Effective `system_prompt_mode` is
 * `append` with an Effective `append_system_prompt_file` its own entry sets
 * (by its own flag, even when the plan lists it as inheriting), the fact's
 * answer; otherwise undefined, without asking. So no other persona's file is
 * opened, and a change leaving the mode `none` is never asked.
 */
function ownPromptFileProblem(persona: ConfiguredPersona, reason: boolean, facts: ChangePlanFacts): OwnPromptFileProblem | undefined {
  if (!reason || persona.system_prompt_mode !== 'append' || !persona.own_settings.append_system_prompt_file) return undefined
  const file = persona.append_system_prompt_file
  if (file === undefined) return undefined
  try {
    return facts.operatorPromptFileProblem ? facts.operatorPromptFileProblem(file) : FACT_UNKNOWN
  } catch {
    return FACT_UNKNOWN
  }
}

/**
 * Whether the persona's credentials content changed at the same path: its
 * current digest differs from the one held for it. Never in dry run, and
 * never when nothing is held or the file was not read.
 */
function credentialsChanged(key: string, path: string, facts: ChangePlanFacts): boolean {
  if (facts.dryRun === true) return false
  const held = facts.heldCredentialsDigest?.(key)
  if (held === undefined) return false
  const current = facts.currentCredentialsDigest?.(path)
  return current !== undefined && current !== held
}

/**
 * Whether a persona's current bring-up state is credentials-broken; the bring-up controller's rule, which the apply's step bodies and
 * operations use too. Such a persona is brought up at apply rather than
 * reconnected (step 5).
 */
export { isCredentialsBroken }

/**
 * Classify `candidate` against the `applied` configuration. Pure: reads no file, calls no Slack or
 * agent-director API, arms no timer and logs nothing; every I/O-derived fact
 * comes from `facts`.
 *
 * Personas are matched by key, so a `name` change that changes the key is a
 * removal of the old key and an addition of the new one. For a persona
 * present in both:
 * - destructively modified: its `name` (same key), `credentials_file` or
 *   `working_directory` (by real path) changed, so the confirmation retires
 * it and brings it up fresh. It is not also listed as
 *   modified in place, credentials-changed or next-launch: the new half reads
 *   everything fresh;
 * - modified in place: `channels` (the set of IDs), a kept channel's
 *   `delivery`, `permission_prompts`, `dm.enabled`, `dm.contact` or
 *   `stop_hook_bootstrap`, `reaction_notices` or the `agent`
 *   declaration changed. The same fields apply in both modes;
 * - credentials changed: same `credentials_file` by real path, and the
 *   current digest or marker differs from the held one (never in dry run or
 *   with nothing held). May come with in-place changes;
 * - next launch: a `NEXT_LAUNCH_SETTINGS` value (`claude_config_dir` and
 *   `append_system_prompt_file` by real path, `system_prompt_mode`,
 *   `queued_ack_reaction` and `ack_reaction` by JSON value, Off included)
 *   changed, marked own or inherited (see `nextLaunchChanges`; a changed
 *   file is no change for a persona whose mode stays `none`); `model` and
 *   `effort` (as written) are always own;
 * - otherwise unchanged.
 *
 * A persona whose effective `claude_config_dir` changed (a next-launch change,
 * own or inherited, or alongside a destructive modify) carries
 * `configDirUnresolvable` when `facts.configDirProblem` says the new directory
 * cannot be resolved, or could not be checked: the preview warns about it
 * as it does for an added persona that cannot come up. The change
 * is still applied as previewed.
 *
 * Server-wide settings are compared by resolved value, paths by real path. A
 * changed `claude_config_dir` lists the personas
 * that inherit the change. A changed `channel_mode` (absent and
 * `strict` are the same value) carries the mode it turns on and every persona
 * present in both configurations. `noEffectiveChange` holds
 * when nothing but unchanged personas remains: a whitespace or key-order
 * edit or a key added with its default value.
 * A candidate persona whose Effective `system_prompt_mode` is `append` with
 * its own `append_system_prompt_file` carries `ownPromptFileProblem` when
 * `facts.operatorPromptFileProblem` says that file cannot be read, or could
 * not be checked, and the plan consulted it: a next-launch change of a
 * prompt key (own or inherited; an inheriting ref of a prompt-key setting
 * copies it), a destructive modify whose Effective file (by real path) or
 * mode differs from the applied one, or an addition. No other persona is
 * asked. It is a preview warning only: it never makes the plan invalid and
 * changes no count, apply input or `noEffectiveChange`.
 *
 * Server-wide settings are compared by resolved value, paths by real path. A
 * changed `NEXT_LAUNCH_SETTINGS` key lists the personas that inherit the
 * change; a changed `append_system_prompt_file` carries
 * `earlierReleaseUnaffected` when the candidate's top-level
 * `system_prompt_mode` is `none` and unchanged. A changed
 * `allow_invited_channels` (absent and `false` are the same value) carries
 * the mode it turns on and every persona present in both configurations.
 * `noEffectiveChange` holds when nothing but unchanged personas remains: a
 * whitespace or key-order edit, a key added with its default value, or
 * recorded changes only.
 *
 * A fact the caller could not gather (`FACT_UNKNOWN`) is carried as unknown:
 * an added persona's `cannotComeUp`, or a credentials change's
 * `credentialsBroken` and `retrying`, is undefined.
 */
export function buildChangePlan(applied: PersonaConfig, candidate: ChangePlanCandidate, facts: ChangePlanFacts): ChangePlan {
  if (candidate.kind !== 'valid') {
    return { valid: false, candidate, error: invalidCandidateError(candidate) }
  }

  const next = candidate.config
  const samePath = samePathWith(facts)
  const appliedByKey = new Map(applied.personas.map((p) => [p.key, p]))
  const nextKeys = new Set(next.personas.map((p) => p.key))
  // Both modes use the same fields; the switch has its own in-place line.
  const mode = channelModeOf(next)

  const plan: ValidChangePlan = {
    valid: true,
    refused: [],
    added: [],
    removed: applied.personas.filter((p) => !nextKeys.has(p.key)).map(p => ({
      ...refOf(p), queueOpenCount: facts.queueOpenCount?.(p.key) ?? 0,
      ...(isRefusedPersona(p) ? { previousRefusal: refusalOf(p) } : {}),
    })),
    destructive: [],
    inPlace: [],
    credentials: [],
    nextLaunch: [],
    unchanged: [],
    settings: [],
    noEffectiveChange: false,
    ...(facts.sharedReview ? { sharedReview: { generation: facts.sharedReview.generation, channels: reviewedChannelViews(applied, next, facts) } } : {}),
  }

  for (const persona of next.personas) {
    const ref = refOf(persona)
    if (isRefusedPersona(persona)) plan.refused.push(refusalOf(persona))
    const before = appliedByKey.get(persona.key)
    if (before === undefined) {
      const causes = facts.addedCannotComeUp?.get(persona.key) ?? []
      const change: AddedPersonaChange = { ...ref, cannotComeUp: causes === FACT_UNKNOWN ? undefined : [...causes] }
      const promptProblem = ownPromptFileProblem(persona, true, facts)
      if (promptProblem !== undefined) change.ownPromptFileProblem = promptProblem
      plan.added.push(change)
      continue
    }
    const destructive = DESTRUCTIVE_SETTINGS.filter((setting) =>
      setting === 'name' ? before.name !== persona.name : !samePath(before[setting], persona[setting]),
    )
    if (destructive.length > 0) {
      const change: DestructivePersonaChange = {
        ...ref,
        ...(isRefusedPersona(before) ? { previousRefusal: refusalOf(before) } : {}),
        settings: destructive,
        credentials_file: persona.credentials_file,
        working_directory: persona.working_directory,
      }
      if (!sameAgentFolder(before, persona, facts)) {
        const unresolvable = isSupportedPersona(persona) ? facts.configDirProblem?.(persona) : undefined
        if (unresolvable !== undefined) change.configDirUnresolvable = unresolvable
      }
      const promptChanged =
        !samePath(before.append_system_prompt_file, persona.append_system_prompt_file) ||
        before.system_prompt_mode !== persona.system_prompt_mode
      const promptProblem = ownPromptFileProblem(persona, promptChanged, facts)
      if (promptProblem !== undefined) change.ownPromptFileProblem = promptProblem
      plan.destructive.push(change)
      continue
    }
    let changed = false
    const settings: InPlaceSetting[] = personaSectionChanges(before, persona)
    const agentChange = agentServiceChange(before, persona)
    if (agentChange) settings.push(serviceChangeSetting(before, persona))
    if (settings.length > 0) {
      plan.inPlace.push({ ...ref, settings, ...(agentChange ? { agentChange } : {}) })
      changed = true
    }
    if (isSupportedPersona(persona) && credentialsChanged(persona.key, persona.credentials_file, facts)) {
      const state = facts.bringUpState?.(persona.key)
      const known = state !== FACT_UNKNOWN
      const credentialsBroken = known ? isCredentialsBroken(state) : undefined
      // An undefined outcome: its first Slack attempt is in flight, so it has
      // no connection yet.
      const outcome = known ? state?.outcome : undefined
      const retrying = known ? state !== undefined && (outcome === 'retrying' || outcome === undefined) : undefined
      const problem = facts.credentialsProblem?.(persona.credentials_file)
      plan.credentials.push({ ...ref, path: persona.credentials_file, credentialsBroken, retrying, problem })
      changed = true
    }
    const nextLaunch = nextLaunchChanges(before, persona, applied, next, samePath, facts)
    if (nextLaunch.own.length > 0 || nextLaunch.inherited.length > 0) {
      const change: NextLaunchPersonaChange = { ...ref, ...nextLaunch }
      if (nextLaunch.own.includes('agent') && isSupportedPersona(before) && isSupportedPersona(persona)) {
        change.agentSwitch = { before: before.agent, after: persona.agent }
      }
      const changedSettings = [...nextLaunch.own, ...nextLaunch.inherited]
      if (AGENT_FOLDER_SETTINGS.some(({ settingKey }) => changedSettings.includes(settingKey))) {
        const unresolvable = isSupportedPersona(persona) ? facts.configDirProblem?.(persona) : undefined
        if (unresolvable !== undefined) change.configDirUnresolvable = unresolvable
      }
      const promptChanged = changedSettings.some((setting) => PROMPT_SETTINGS.includes(setting))
      if (promptChanged && isSupportedPersona(persona) && agentProfileFor(persona.agent).instructionChangesRequireFreshConversation) {
        change.promptRequiresFreshConversation = true
      }
      const promptProblem = ownPromptFileProblem(persona, promptChanged, facts)
      if (promptProblem !== undefined) change.ownPromptFileProblem = promptProblem
      plan.nextLaunch.push(change)
      changed = true
    }
    if (!changed) plan.unchanged.push(ref)
  }

  for (const name of SERVER_SETTINGS) {
    const same = AGENT_FOLDER_SETTINGS.some(({ settingKey }) => settingKey === name)
      ? sameFolderPathWith(facts)(settingOf(applied, name), settingOf(next, name))
      : sameSetting(name, settingOf(applied, name), settingOf(next, name), samePath)
    if (same) continue
    if (name === MODE_SWITCH_SETTING) {
      // the mode turned on applies in place to every persona
      // present in both configurations.
      const personas = next.personas.filter((p) => appliedByKey.has(p.key)).map(refOf)
      plan.settings.push({ name, mode, personas })
      continue
    }
    if (name === 'stop_hook_bootstrap') {
      const inheritedBy = next.personas.filter(persona => {
        const before = appliedByKey.get(persona.key)
        return before && before.stop_hook_bootstrap === applied.stop_hook_bootstrap
          && persona.stop_hook_bootstrap === next.stop_hook_bootstrap
          && before.stop_hook_bootstrap !== persona.stop_hook_bootstrap
      }).map(refOf)
      plan.settings.push({ name, inheritedBy })
      continue
    }
    if (!isInheritedDefault(name)) {
      const mcpUrlChangedFor = (name === 'port' || name === 'bind') && botMcpUrl(applied) !== botMcpUrl(next)
        ? next.personas.filter(isSupportedPersona).filter(p => agentProfileFor(p.agent).mcpUrlChangeStartsNewConversation).map(refOf)
        : undefined
      plan.settings.push({ name, ...(mcpUrlChangedFor?.length ? { mcpUrlChangedFor } : {}) })
      continue
    }
    const inheritedBy = plan.nextLaunch
      .filter((p) => (p.inherited as readonly string[]).includes(name))
      .map(({ key, name: personaName, index, configDirUnresolvable, ownPromptFileProblem, promptRequiresFreshConversation }): InheritingPersonaRef => {
        const inheriting: InheritingPersonaRef = { key, name: personaName, index }
        if (name === 'claude_config_dir' && configDirUnresolvable !== undefined) {
          inheriting.configDirUnresolvable = configDirUnresolvable
        }
        if (PROMPT_SETTINGS.includes(name) && ownPromptFileProblem !== undefined) {
          inheriting.ownPromptFileProblem = ownPromptFileProblem
        }
        if (PROMPT_SETTINGS.includes(name) && promptRequiresFreshConversation) {
          inheriting.promptRequiresFreshConversation = true
        }
        return inheriting
      })
    const change: ServerSettingChange = { name, inheritedBy }
    if (
      name === 'append_system_prompt_file' &&
      next.system_prompt_mode === 'none' &&
      applied.system_prompt_mode === next.system_prompt_mode
    ) {
      change.earlierReleaseUnaffected = true
    }
    plan.settings.push(change)
  }

  plan.noEffectiveChange =
    plan.added.length === 0 &&
    plan.removed.length === 0 &&
    plan.destructive.length === 0 &&
    plan.inPlace.length === 0 &&
    plan.credentials.length === 0 &&
    plan.nextLaunch.length === 0 &&
    plan.settings.length === 0 &&
    !plan.sharedReview?.channels.some(channel => channel.kind === 'declared' || channel.kind === 'edited')
  return plan
}

// ---------------------------------------------------------------------------
// Counts (the preview header's terms, reused by the `reload-applied` line)
// ---------------------------------------------------------------------------

/** The preview header's counts. */
export interface ChangePlanCounts {
  added: number
  removed: number
  /** Destructively modified personas. */
  destructive: number
  /**
   * Personas modified in place: with an in-place setting or an own
   * next-launch setting changed. A change inherited from a top-level default
   * counts under `settings` only.
   */
  inPlace: number
  /** Personas whose credentials content changed. */
  credentials: number
  /** Changed server-wide settings, an inherited default included (once). */
  settings: number
}

/** The counts of a valid plan. A persona both modified in place and credentials-changed counts in both. Pure. */
export function changePlanCounts(plan: ValidChangePlan): ChangePlanCounts {
  const inPlaceKeys = new Set([
    ...plan.inPlace.map((p) => p.key),
    ...plan.nextLaunch.filter((p) => p.own.length > 0).map((p) => p.key),
  ])
  return {
    added: plan.added.length,
    removed: plan.removed.length,
    destructive: plan.destructive.length,
    inPlace: inPlaceKeys.size,
    credentials: plan.credentials.length,
    settings: plan.settings.length,
  }
}

/**
 * The counts in the preview header's terms, every term always present:
 * `personas: 1 added, 1 removed, 0 destructively modified, 2 modified in
 * place, 1 with changed credentials; server-wide settings: 1 changed`. Pure.
 */
export function renderChangePlanCounts(counts: ChangePlanCounts): string {
  return (
    `personas: ${counts.added} added, ${counts.removed} removed, ${counts.destructive} destructively modified, ` +
    `${counts.inPlace} modified in place, ${counts.credentials} with changed credentials; ` +
    `server-wide settings: ${counts.settings} changed`
  )
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------

/** Start of the header of a valid candidate's preview. */
export const PENDING_PREVIEW_TITLE = 'A configuration change is pending; nothing has been applied.'

/** The text of a plan with no effect. */
export const NO_EFFECTIVE_CHANGE = 'no effective change'

/**
 * The retiring lines' prefix and clauses live in the
 * import-free `reload-preview-clauses.ts`, so the /ci-live checks can build
 * their expected lines from them; re-exported here unchanged.
 */
export { DESTRUCTIVE_PREFIX, DESTRUCTIVE_RETIRED_CLAUSE, REMOVED_RETIRED_CLAUSE }
export { restoredAgentClause, REFUSED_AGENT_KEPT_CLAUSE }
export { restoredAgentDeliveryClause, REFUSED_AGENT_CLAUSE }

/** Start of an invalid candidate's preview. */
export const INVALID_PREFIX = 'INVALID:'

/** End of an invalid candidate's preview. */
const NOTHING_WILL_BE_APPLIED = 'Nothing will be applied.'

function personaRef(p: Pick<ChangePlanPersonaRef, 'name' | 'key'>): string {
  return `persona ${renderPersonaRef(p.name, p.key)}`
}

/** Complete unescaped line; only renderPreviewLines applies escaping. */
export function restoredAgentLine(p: ChangePlanPersonaRef, agent: SupportedAgent): string {
  return `${personaRef(p)}: ${restoredAgentClause(agent, CLAUDE_PROFILE.agent)}.`
}

/** Complete unescaped lines; only renderPreviewLines applies escaping. */
export function restoredAgentDeliveryLine(p: ChangePlanPersonaRef, value: AgentDelivery): string {
  return `${personaRef(p)}: ${restoredAgentDeliveryClause(value)}; ${restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent)}.`
}

function refusedAgentExplanation(p: RefusedPersonaChange, kept = true, warning = ''): string {
  const delivery = p.reason === 'agent_delivery_missing' || p.reason === 'agent_delivery_invalid'
  const clause = delivery ? (kept ? REFUSED_AGENT_DELIVERY_KEPT_CLAUSE : REFUSED_AGENT_CLAUSE) :
    (kept ? REFUSED_AGENT_KEPT_CLAUSE : 'It will not run until a supported agent is added')
  return `${p.reasonText} ${clause}${warning}.`
}

export function refusedAgentLine(p: RefusedPersonaChange): string {
  return `${personaRef(p)}: ${refusedAgentExplanation(p)}`
}

export function previousRefusalLine(p: RefusedPersonaChange, identity: 'removed' | 'old'): string {
  return `${personaRef(p)}: the ${identity} identity was refused: ${p.reasonText}`
}

/**
 * A removal's preview line: `DESTRUCTIVE: persona "<name>"
 * (key=<key>) is removed: the persona will be retired: its session stopped
 * and never resumed.` Pure; unescaped (`renderPreviewLines` escapes).
 */
export function removedLine(p: ChangePlanPersonaRef & { queueOpenCount?: number }): string {
  return `${DESTRUCTIVE_PREFIX} ${personaRef(p)} is removed: ${REMOVED_RETIRED_CLAUSE}; ${queueRetentionClause(p.queueOpenCount ?? 0)}.`
}

/**
 * The warning for a changed claude_config_dir that cannot be resolved, worded
 * like an added persona's (`is added but cannot come up: <cause>`), starting
 * `; `: `; but <when> it cannot come up: <problem>`, or `; whether it can
 * come up <when> could not be checked`. Empty when nothing stops it.
 */
function configDirWarning(unresolvable: ConfigDirUnresolvable | undefined, when: string): string {
  if (unresolvable === undefined) return ''
  const at = when === '' ? '' : ` ${when}`
  if (unresolvable === FACT_UNKNOWN) return `; whether it can come up${at} could not be checked`
  return `; but${at} it cannot come up: ${unresolvable}`
}

/**
 * The warning for a persona's own Operator Prompt File that cannot be read at
 * its next launch, starting `; `: `; but at that launch its own
 * append_system_prompt_file <problem>, so its persona prompt file holds the
 * tag description only`, or `; whether its own append_system_prompt_file can
 * be read at that launch could not be checked` for `FACT_UNKNOWN`. Empty for
 * undefined. The one builder of this warning on a persona's own, destructive
 * and added lines, so tests build their expected lines from it. Pure.
 */
export function ownPromptFileWarning(problem: OwnPromptFileProblem | undefined): string {
  if (problem === undefined) return ''
  if (problem === FACT_UNKNOWN) return '; whether its own append_system_prompt_file can be read at that launch could not be checked'
  return `; but at that launch its own append_system_prompt_file ${problem}, so its persona prompt file holds the tag description only`
}

/**
 * The inheriting personas carrying a problem `pick` gives, grouped by it:
 * each distinct problem with its personas, then those whose fact could not
 * be checked, every list in candidate order and rendered as
 * `renderPersonaRef` renders a persona.
 */
function groupInheritingByProblem<T extends Pick<ChangePlanPersonaRef, 'name' | 'key'>>(
  inheritedBy: readonly T[],
  pick: (p: T) => string | FactUnknown | undefined,
): { byProblem: Array<[string, string[]]>; unknown: string[] } {
  const byProblem = new Map<string, string[]>()
  const unknown: string[] = []
  for (const p of inheritedBy) {
    const problem = pick(p)
    if (problem === undefined) continue
    const ref = renderPersonaRef(p.name, p.key)
    if (problem === FACT_UNKNOWN) unknown.push(ref)
    else byProblem.set(problem, [...(byProblem.get(problem) ?? []), ref])
  }
  return { byProblem: [...byProblem], unknown }
}

/**
 * The warnings of a changed top-level `append_system_prompt_file` or
 * `system_prompt_mode` for the inheriting personas whose own prompt file
 * cannot be read, each starting `; `: `; but at that launch the own
 * append_system_prompt_file of <personas> <problem>, so each one's persona
 * prompt file holds the tag description only` for each distinct problem,
 * then `; whether the own append_system_prompt_file of <personas> can be
 * read at that launch could not be checked`, grouped as
 * `inheritedConfigDirWarnings` groups. Empty when none carries a problem.
 * The one builder of these warnings, so tests build their expected lines
 * from it. Pure.
 */
export function inheritedPromptFileWarnings(
  inheritedBy: readonly Pick<InheritingPersonaRef, 'name' | 'key' | 'ownPromptFileProblem'>[],
): string {
  const { byProblem, unknown } = groupInheritingByProblem(inheritedBy, (p) => p.ownPromptFileProblem)
  const warnings = byProblem.map(
    ([problem, refs]) =>
      `; but at that launch the own append_system_prompt_file of ${refs.join(', ')} ${problem}, ` +
      "so each one's persona prompt file holds the tag description only",
  )
  if (unknown.length > 0) {
    warnings.push(`; whether the own append_system_prompt_file of ${unknown.join(', ')} can be read at that launch could not be checked`)
  }
  return warnings.join('')
}

/**
 * A destructive modify's preview line: `DESTRUCTIVE: persona
 * "<name>" (key=<key>) <what changed>: the persona will be retired and
 * brought up fresh: its session stopped and never resumed<warnings>.`, where
 * `<what changed>` is each changed setting in `DESTRUCTIVE_SETTINGS` order
 * (`name changed`, `<setting> changed to "<path>"`) joined by ` and `, and
 * `<warnings>` the claude_config_dir warning (`configDirWarning`), then the
 * own prompt file warning (`ownPromptFileWarning`), each empty when nothing
 * stops it. Pure; unescaped (`renderPreviewLines` escapes).
 */
export function destructiveLine(p: DestructivePersonaChange, refused?: RefusedPersonaChange): string {
  const what = p.settings.map((setting) =>
    setting === 'name' ? 'name changed' : `${setting} changed to ${JSON.stringify(p[setting])}`,
  )
  if (refused) {
    return `${DESTRUCTIVE_PREFIX} ${personaRef(p)} ${what.join(' and ')}: the old identity will be retired: its session stopped and never resumed. ` +
      `The new identity is recorded: ${refusedAgentExplanation(refused, false, ownPromptFileWarning(p.ownPromptFileProblem))}`
  }
  return (
    `${DESTRUCTIVE_PREFIX} ${personaRef(p)} ${what.join(' and ')}: ${DESTRUCTIVE_RETIRED_CLAUSE}` +
    `${configDirWarning(p.configDirUnresolvable, '')}${ownPromptFileWarning(p.ownPromptFileProblem)}.`
  )
}

/** An addition's preview line, each of its three forms ending with the own prompt file warning (`ownPromptFileWarning`). */
function addedLine(p: AddedPersonaChange, refused?: RefusedPersonaChange): string {
  if (refused) return `${personaRef(p)} is added: ${refusedAgentExplanation(refused, false, ownPromptFileWarning(p.ownPromptFileProblem))}`
  const warning = ownPromptFileWarning(p.ownPromptFileProblem)
  if (p.cannotComeUp === undefined) return `${personaRef(p)} is added; whether it can come up could not be checked${warning}.`
  if (p.cannotComeUp.length === 0) return `${personaRef(p)} is added: it will be brought up and launched${warning}.`
  return `${personaRef(p)} is added but cannot come up: ${p.cannotComeUp.map((c) => c.cause).join('; ')}${warning}.`
}

/**
 * Which line a next-launch clause is on: a persona's own line (`its`) or a
 * top-level setting's line for the personas inheriting it (`each one's`).
 */
export type NextLaunchLine = 'own' | 'top-level'

/** The clause groups of the `NEXT_LAUNCH_SETTINGS`: each setting's effect is worded by its group. */
type NextLaunchClauseGroup = 'claude_config_dir' | 'model_effort' | 'prompt' | 'reactions' | 'agent' | 'agent_delivery' | 'busy_send_timing'

/** The one clause group of each next-launch setting. */
const NEXT_LAUNCH_CLAUSE_GROUP = {
  claude_config_dir: 'claude_config_dir',
  codex_home: 'claude_config_dir',
  model: 'model_effort',
  effort: 'model_effort',
  append_system_prompt_file: 'prompt',
  system_prompt_mode: 'prompt',
  queued_ack_reaction: 'reactions',
  ack_reaction: 'reactions',
  agent: 'agent',
  agent_delivery: 'agent_delivery',
  busy_send_timing: 'busy_send_timing',
} as const satisfies Record<NextLaunchSetting, NextLaunchClauseGroup>

/** The clause groups of the inherited defaults: the only groups with a top-level line. */
type TopLevelClauseGroup = (typeof NEXT_LAUNCH_CLAUSE_GROUP)[InheritedDefault]

function nextLaunchWhose(line: NextLaunchLine): string {
  return line === 'own' ? 'its' : "each one's"
}

/** Shared-file timing still depends on the conversation's saved snapshot option. */
const EARLIER_RELEASE_PROMPT_TIMING =
  'a conversation started by an earlier release, of any persona, gets it at its next launch; ' +
  'one resumed with fresh_system_prompt false gets it at its next fresh conversation'

/**
 * Each group's clause. A changed `claude_config_dir` (compared by real path,
 * and the session label is a hash of that real path) makes the next launch
 * fresh, so the conversation is not resumed. The reactions are added by the
 * server, not the instance, so a server start applies them too. The prompt
 * keys reach a conversation only when it starts fresh or its profile allows
 * instructions to be reread on resume. For that profile, a conversation
 * resumed with fresh_system_prompt false keeps its
 * snapshot, and one started by an earlier release reads the shared prompt
 * file, which holds the top-level values, so on a top-level line it gets the
 * change at its next launch. `earlierReleaseUnaffected` (top-level line only)
 * leaves that part out.
 */
const NEXT_LAUNCH_CLAUSES: {
  [G in Exclude<NextLaunchClauseGroup, 'agent_delivery'>]: (line: G extends TopLevelClauseGroup ? NextLaunchLine : 'own', earlierReleaseUnaffected: boolean, promptRequiresFreshConversation?: boolean) => string
} = {
  claude_config_dir: (line) => line === 'own' ? AGENT_FOLDER_NEXT_LAUNCH_CLAUSE :
    `takes effect at ${nextLaunchWhose(line)} next launch, which starts fresh (the conversation is not resumed), instance kept until then`,
  agent: () => 'takes effect at its next launch, instance kept until then',
  prompt: (line, earlierReleaseUnaffected, requiresFreshConversation) => {
    if (requiresFreshConversation) return `takes effect at ${nextLaunchWhose(line)} next fresh conversation, instance kept`
    const head = `takes effect at ${nextLaunchWhose(line)} next launch, instance kept`
    if (line === 'own') {
      return `${head} (a conversation started by an earlier release, or resumed with fresh_system_prompt false, gets it at its next fresh conversation)`
    }
    if (earlierReleaseUnaffected) {
      return `${head} (a conversation resumed with fresh_system_prompt false gets it at its next fresh conversation)`
    }
    return `${head} (${EARLIER_RELEASE_PROMPT_TIMING})`
  },
  reactions: (line) =>
    `takes effect at ${nextLaunchWhose(line)} next launch or the next server start, whichever comes first, instance kept`,
  busy_send_timing: () => BUSY_SEND_TIMING_CHANGE_CLAUSE,
  model_effort: () =>
    'takes effect at its next launch, which starts fresh (the conversation is not resumed) unless its model and ' +
    'effort then match the ones its conversation started with, instance kept until then',
}

/**
 * The directory/model/effort clause on `line`, as the preview words
 * it: the one builder of these clauses, so tests build their expected lines
 * from it. Only an inherited default has a top-level form.
 * `earlierReleaseUnaffected` selects the top-level prompt-key form without
 * the earlier-release part; it changes no other clause. Pure.
 */
export function nextLaunchClause(setting: InheritedDefault, line: NextLaunchLine, earlierReleaseUnaffected?: boolean): string
export function nextLaunchClause(setting: Exclude<NextLaunchSetting, 'agent_delivery'>, line: 'own', earlierReleaseUnaffected?: boolean): string
export function nextLaunchClause(setting: Exclude<NextLaunchSetting, 'agent_delivery'>, line: NextLaunchLine, earlierReleaseUnaffected = false): string {
  if (isInheritedDefault(setting)) return NEXT_LAUNCH_CLAUSES[NEXT_LAUNCH_CLAUSE_GROUP[setting]](line, earlierReleaseUnaffected)
  if (line !== 'own') throw new Error(`${setting} has no top-level next-launch clause`)
  return NEXT_LAUNCH_CLAUSES[NEXT_LAUNCH_CLAUSE_GROUP[setting]](line, earlierReleaseUnaffected)
}

/**
 * What a top-level prompt-key line says when no persona inherits the change
 * and a conversation started by an earlier release may still get it: the plan
 * cannot know whether one exists.
 */
export const PROMPT_NO_INHERITOR_CLAUSE =
  'no persona inherits it; any conversation started by an earlier release gets it at its next launch, instance kept'

/** What a top-level next-launch line says when no persona inherits the change and nothing else can get it. */
const NO_INSTANCE_AFFECTED_CLAUSE = 'no persona inherits it, so no instance is affected'

/**
 * A persona's own next-launch settings, split by clause group: one entry per
 * group, groups in `NEXT_LAUNCH_SETTINGS` order of their first setting, each
 * group's settings in that order.
 */
function nextLaunchGroups(
  settings: readonly NextLaunchSetting[],
): Array<{ group: NextLaunchClauseGroup; settings: NextLaunchSetting[] }> {
  const groups = new Map<NextLaunchClauseGroup, NextLaunchSetting[]>()
  for (const setting of NEXT_LAUNCH_SETTINGS) {
    if (!settings.includes(setting)) continue
    const group = NEXT_LAUNCH_CLAUSE_GROUP[setting]
    groups.set(group, [...(groups.get(group) ?? []), setting])
  }
  return [...groups].map(([group, members]) => ({ group, settings: members }))
}

/**
 * A credentials change's effect (credentials row), by the
 * persona's bring-up state and whether the new content is locally valid.
 */
function credentialsEffect(c: CredentialsPersonaChange): string {
  const changed = `credentials file ${JSON.stringify(c.path)} changed`
  const unusable = c.problem === undefined ? undefined : `${changed}, but it cannot be used (${c.problem})`
  if (c.credentialsBroken === undefined || c.retrying === undefined) {
    return `${unusable ?? changed}; whether it is broken by its credentials now could not be checked`
  }
  if (c.credentialsBroken) {
    return unusable === undefined
      ? `${changed}: it is broken by its credentials now, so it will be brought up`
      : `${unusable}: it stays broken by its credentials`
  }
  if (c.retrying) {
    return unusable === undefined
      ? `${changed}: it has no connection yet, so it retries with the new content, instance kept`
      : `${unusable}: it keeps retrying with its current content, instance kept`
  }
  return unusable === undefined
    ? `${changed}: a new connection opens, then the old one closes, instance kept`
    : `${unusable}: the current connection is kept, instance kept`
}

/**
 * One persona's non-destructive effects, or undefined when it has none with a
 * line of its own. Its own `claude_config_dir` clause carries the
 * claude_config_dir warning (`configDirWarning`), and its own prompt-key
 * clause the own prompt file warning (`ownPromptFileWarning`).
 */
function modifiedLine(
  ref: ChangePlanPersonaRef,
  inPlace: InPlacePersonaChange | undefined,
  nextLaunch: NextLaunchPersonaChange | undefined,
  credentials: CredentialsPersonaChange | undefined,
  refused: RefusedPersonaChange | undefined,
): string | undefined {
  const effects: string[] = []
  if (inPlace !== undefined) {
    const settings = inPlace.settings.filter((setting) => setting !== 'agent' && setting !== 'agent_delivery')
    if (settings.length > 0) effects.push(`${settings.join(', ')} changed: applied in place immediately, instance kept`)
    if (inPlace.agentChange?.kind === 'bring-up') {
      if (inPlace.agentChange.agentDelivery !== undefined) effects.push(restoredAgentDeliveryClause(inPlace.agentChange.agentDelivery))
      effects.push(restoredAgentClause(inPlace.agentChange.agent, CLAUDE_PROFILE.agent))
    }
  }
  if (nextLaunch !== undefined) {
    for (const { group, settings } of nextLaunchGroups(nextLaunch.own)) {
      if (group === 'agent') {
        if (nextLaunch.agentSwitch) effects.push(agentSwitchClause(nextLaunch.agentSwitch.before, nextLaunch.agentSwitch.after, ref.key))
        continue
      }
      if (group === 'agent_delivery') {
        const values = nextLaunch.agentDelivery!
        // Names beginning with '-' are CLI flags; escaped names would target
        // different bytes. Keys are always safe, unambiguous CLI operands.
        const quotedName = !ref.name.startsWith('-') && escapeCause(ref.name) === ref.name
          ? shellQuoteSessionName(ref.name) : null
        effects.push(agentDeliveryChangeClause(values.before, values.after, quotedName ?? ref.key, nextLaunch.agentSwitch !== undefined))
        continue
      }
      if (group === 'busy_send_timing' && nextLaunch.agentSwitch) {
        effects.push('busy_send_timing changed: takes effect with the agent switch')
        continue
      }
      const warning =
        group === 'claude_config_dir'
          ? configDirWarning(nextLaunch.configDirUnresolvable, 'at that launch')
          : group === 'prompt'
            ? ownPromptFileWarning(nextLaunch.ownPromptFileProblem)
            : ''
      effects.push(`${settings.join(', ')} changed: ${NEXT_LAUNCH_CLAUSES[group]('own', false, nextLaunch.promptRequiresFreshConversation)}${warning}`)
    }
  }
  if (credentials !== undefined) {
    effects.push(inPlace?.agentChange?.kind === 'bring-up'
      ? `credentials file ${JSON.stringify(credentials.path)} changed: ${credentials.problem === undefined
        ? 'the new content is used for bring-up'
        : `it cannot be used (${credentials.problem})`}`
      : credentialsEffect(credentials))
  }
  if (effects.length === 0) return refused ? refusedAgentLine(refused) : undefined
  return `${personaRef(ref)}: ${effects.join('; ')}.${refused ? ` ${refusedAgentExplanation(refused)}` : ''}`
}

/**
 * The server-wide settings only the CLI uses (`stop` and `clean_restart`),
 * which it takes from the last-applied record: they take
 * effect for the CLI as soon as an apply rewrites the record, not at the next
 * server start. The running server does not use them.
 */
const CLI_RECORD_SETTINGS: ReadonlySet<string> = new Set<string>(['stop_timeout', 'exit_timeout'])

/**
 * The server-wide settings both the CLI and the running server use
 * the CLI takes a change from the last-applied record as
 * soon as an apply rewrites it, as it takes `exit_timeout`, and the running
 * server uses it from its next start.
 */
const CLI_RECORD_AND_SERVER_START_SETTINGS: ReadonlySet<string> = new Set<string>([
  'agent_director_call_timeout_ms',
])

/**
 * The switch's preview line: a change of
 * `channel_mode` turns `mode` on for every persona, in place at
 * once:
 *
 *   server-wide setting channel_mode changed: turns open mode
 *   on, applied in place at once, from the next event, tool call, prompt and
 *   notice, for "alpha" (key=alpha), "bravo" (key=bravo).
 *
 * The line says nothing of instances: a persona the same change modifies
 * destructively has its own line saying so.
 *
 * or, when no persona is present in both configurations, `…, prompt and
 * notice; no persona is affected.` `personas` are the personas present in
 * both configurations, in candidate order. The one builder of this line: the
 * preview renders it through this, and tests and scenario texts build it
 * here. Pure; unescaped (`renderPreviewLines` escapes).
 */
export function modeSwitchLine(
  mode: ChannelMode,
  personas: readonly Pick<ChangePlanPersonaRef, 'name' | 'key'>[],
): string {
  const head =
    `server-wide setting ${MODE_SWITCH_SETTING} changed: turns ${mode} mode on, applied in place at once, ` +
    'from the next event, tool call, prompt and notice'
  if (personas.length === 0) return `${head}; no persona is affected.`
  return `${head}, for ${personas.map((p) => renderPersonaRef(p.name, p.key)).join(', ')}.`
}

/**
 * A changed server-wide setting's preview line, worded by who uses the
 * setting: the switch (`modeSwitchLine`), only the CLI
 * (`CLI_RECORD_SETTINGS`), both the CLI and the running server
 * (`CLI_RECORD_AND_SERVER_START_SETTINGS`), or only the server (every other
 * setting: from the next server start or, for an inherited next-launch
 * default, at each inheriting persona's next launch, the reaction keys at its
 * next launch or the next server start, whichever comes first, worded by
 * `nextLaunchClause`). A next-launch default no persona inherits affects no
 * instance, except a prompt key's, which a conversation started by an
 * earlier release may still get (`PROMPT_NO_INHERITOR_CLAUSE`) unless the
 * change is `earlierReleaseUnaffected`. After the clause, a
 * `claude_config_dir` line carries `inheritedConfigDirWarnings`, and an
 * `append_system_prompt_file` or `system_prompt_mode` line
 * `inheritedPromptFileWarnings`. Pure.
 */
function settingLine(s: ServerSettingChange): string {
  if (s.name === MODE_SWITCH_SETTING && s.mode !== undefined) return modeSwitchLine(s.mode, s.personas ?? [])
  const prefix = `server-wide setting ${s.name} changed:`
  const recorded = 'once applied, it is recorded'
  if (s.name === 'stop_hook_bootstrap') {
    if (!s.inheritedBy?.length) return `${prefix} ${recorded}; no persona inherits the change, so no reply reminder is affected.`
    const who = s.inheritedBy.map(p => renderPersonaRef(p.name, p.key)).join(', ')
    return `${prefix} inherited by ${who}; once applied, reply reminders use it immediately.`
  }
  if (CLI_RECORD_SETTINGS.has(s.name)) {
    return `${prefix} ${recorded}, and the CLI takes it from the record from then on (the running server does not use it).`
  }
  if (CLI_RECORD_AND_SERVER_START_SETTINGS.has(s.name)) {
    return `${prefix} ${recorded}, the CLI takes it from the record from then on, and the running server uses it from its next start.`
  }
  if (s.inheritedBy === undefined || !isInheritedDefault(s.name)) {
    const mcpClause = mcpUrlChangeClause((s.mcpUrlChangedFor ?? []).map(p => renderPersonaRef(p.name, p.key)))
    return `${prefix} ${recorded} and takes effect at the next server start after that.${mcpClause ? ` ${mcpClause}` : ''}`
  }
  const earlierReleaseUnaffected = s.earlierReleaseUnaffected === true
  if (s.inheritedBy.length === 0) {
    const reachesEarlierRelease = NEXT_LAUNCH_CLAUSE_GROUP[s.name] === 'prompt' && !earlierReleaseUnaffected
    return `${prefix} ${recorded}; ${reachesEarlierRelease ? PROMPT_NO_INHERITOR_CLAUSE : NO_INSTANCE_AFFECTED_CLAUSE}.`
  }
  const who = s.inheritedBy.map((p) => renderPersonaRef(p.name, p.key)).join(', ')
  const warnings =
    NEXT_LAUNCH_CLAUSE_GROUP[s.name] === 'prompt'
      ? inheritedPromptFileWarnings(s.inheritedBy)
      : s.name === 'claude_config_dir' ? inheritedConfigDirWarnings(s.inheritedBy) : ''
  const clause = NEXT_LAUNCH_CLAUSE_GROUP[s.name] === 'prompt'
    ? inheritedPromptClause(s.inheritedBy, earlierReleaseUnaffected)
    : nextLaunchClause(s.name, 'top-level', earlierReleaseUnaffected)
  return `${prefix} inherited by ${who}; ${clause}${warnings}.`
}

/** Keep the earlier-release effect independent of current inheritors; name groups when their timings differ. */
function inheritedPromptClause(inheritedBy: readonly InheritingPersonaRef[], earlierReleaseUnaffected: boolean): string {
  const atLaunch = inheritedBy.filter(p => !p.promptRequiresFreshConversation)
  const atFreshConversation = inheritedBy.filter(p => p.promptRequiresFreshConversation)
  if (atFreshConversation.length === 0) return NEXT_LAUNCH_CLAUSES.prompt('top-level', earlierReleaseUnaffected)
  if (atLaunch.length === 0) {
    const clause = NEXT_LAUNCH_CLAUSES.prompt('top-level', earlierReleaseUnaffected, true)
    return earlierReleaseUnaffected ? clause :
      `${clause} (${EARLIER_RELEASE_PROMPT_TIMING})`
  }
  return [atLaunch, atFreshConversation].map(group =>
    `for ${group.map(p => renderPersonaRef(p.name, p.key)).join(', ')}: ` +
    NEXT_LAUNCH_CLAUSES.prompt('top-level', earlierReleaseUnaffected, group[0]!.promptRequiresFreshConversation),
  ).join('; ')
}

/**
 * The warnings of a changed top-level `claude_config_dir` for the inheriting
 * personas it stops, each starting `; `: `; but at that launch <personas>
 * cannot come up: <problem>` for each distinct problem, then `; whether
 * <personas> can come up at that launch could not be checked`. Personas are
 * listed in candidate order. Empty when it stops none.
 */
function inheritedConfigDirWarnings(inheritedBy: readonly InheritingPersonaRef[]): string {
  const { byProblem, unknown } = groupInheritingByProblem(inheritedBy, (p) => p.configDirUnresolvable)
  const warnings = byProblem.map(([problem, refs]) => `; but at that launch ${refs.join(', ')} cannot come up: ${problem}`)
  if (unknown.length > 0) warnings.push(`; whether ${unknown.join(', ')} can come up at that launch could not be checked`)
  return warnings.join('')
}

/**
 * The preview's lines, each on one
 * line (control characters escaped). An invalid plan: one `INVALID:` line
 * with the full error and `Nothing will be applied.`, with no counts and no
 * persona lines. A plan with no effect: the title and `no effective change`.
 * Otherwise the header (the title and the counts), then the removals, the destructive modifies,
 * the additions, the other affected personas in candidate order (one line
 * each, stating every effect), then the changed server-wide settings, the
 * switch's line (`modeSwitchLine`) among them.
 * Personas are named by their JSON-quoted name and key, credentials files by
 * path; no token, credentials content, setting value or digest. Pure and
 * deterministic.
 */
export function renderPreviewLines(plan: ChangePlan): string[] {
  if (!plan.valid) return [escapeCause(`${INVALID_PREFIX} ${plan.error} ${NOTHING_WILL_BE_APPLIED}`)]
  const sharedLines = plan.sharedReview ? [
    reviewIntentLine(plan.sharedReview.generation, plan.sharedReview.channels.filter(channel => channel.kind === 'declared').length),
    ...plan.sharedReview.channels.map(reviewedChannelLine),
  ] : []
  if (plan.noEffectiveChange) {
    return [
      `${PENDING_PREVIEW_TITLE} ${NO_EFFECTIVE_CHANGE}: applying it would change no persona and no server-wide setting.`,
      ...plan.refused.map(refusedAgentLine),
      ...sharedLines,
    ].map(escapeCause)
  }
  const lines = [`${PENDING_PREVIEW_TITLE} ${renderChangePlanCounts(changePlanCounts(plan))}.`]
  const refusedByKey = new Map(plan.refused.map(p => [p.key, p]))
  for (const p of plan.removed) {
    lines.push(removedLine(p))
    if (p.previousRefusal) lines.push(previousRefusalLine(p.previousRefusal, 'removed'))
  }
  for (const p of plan.destructive) {
    lines.push(destructiveLine(p, refusedByKey.get(p.key)))
    if (p.previousRefusal && !refusedByKey.has(p.key)) lines.push(previousRefusalLine(p.previousRefusal, 'old'))
  }
  lines.push(...plan.added.map(p => addedLine(p, refusedByKey.get(p.key))))

  const inPlaceByKey = new Map(plan.inPlace.map((p) => [p.key, p]))
  const nextLaunchByKey = new Map(plan.nextLaunch.map((p) => [p.key, p]))
  const credentialsByKey = new Map(plan.credentials.map((p) => [p.key, p]))
  const modified = new Map<string, ChangePlanPersonaRef>()
  for (const p of [...plan.inPlace, ...plan.nextLaunch, ...plan.credentials]) modified.set(p.key, p)
  const separateLines = new Set([...plan.added, ...plan.destructive].map(p => p.key))
  for (const p of plan.refused) if (!separateLines.has(p.key)) modified.set(p.key, p)
  const inCandidateOrder = [...modified.values()].sort((a, b) => a.index - b.index)
  for (const ref of inCandidateOrder) {
    const line = modifiedLine(ref, inPlaceByKey.get(ref.key), nextLaunchByKey.get(ref.key), credentialsByKey.get(ref.key), refusedByKey.get(ref.key))
    if (line !== undefined) lines.push(line)
  }

  lines.push(...plan.settings.map(settingLine))
  lines.push(...sharedLines)
  return lines.map(escapeCause)
}

/** The preview text: `renderPreviewLines` joined by newlines, the body of `config.json.pending`. Pure. */
export function renderPreview(plan: ChangePlan): string {
  return renderPreviewLines(plan).join('\n')
}

// ---------------------------------------------------------------------------
// Log form (one class label per line)
// ---------------------------------------------------------------------------

/** ` (preview in "<path>")`, or nothing when there is no pending file to point at. */
function previewFileSuffix(pendingFile: string | undefined): string {
  return pendingFile === undefined ? '' : ` (preview in ${JSON.stringify(pendingFile)})`
}

/**
 * The server-log form of a valid plan's preview: every line of
 * `renderPreviewLines`, each as `[slack] reload-preview: <line>`. The first
 * (the header) ends ` (preview in "<pendingFile>")` when `pendingFile` is
 * given; omit it when the pending file could not be written. Pure.
 */
export function renderPreviewLogLines(plan: ValidChangePlan, pendingFile?: string): string[] {
  return renderPreviewLines(plan).map(
    (line, i) => `[slack] ${RELOAD_PREVIEW}: ${line}${i === 0 ? previewFileSuffix(pendingFile) : ''}`,
  )
}

/**
 * The one server-log line of an invalid plan, classed `reload-invalid`, with
 * the full validation error (or the missing or unreadable configuration
 * file); ends ` (preview in "<pendingFile>")` when `pendingFile` is given.
 * Pure.
 */
export function renderInvalidLogLine(plan: InvalidChangePlan, pendingFile?: string): string {
  return (
    `[slack] ${RELOAD_INVALID}: the pending configuration is invalid and nothing will be applied: ` +
    `${escapeCause(plan.error)}${previewFileSuffix(pendingFile)}`
  )
}
