import { CODEX_BOTS_REQUIRED_PHRASE, CODEX_BOTS_UPGRADE_INSTRUCTION, buildBelowCodexBotsFloorMessage, FOUND_BY_RUNTIME_RECHECK } from '../src/ad-version-gate.ts'
import { AD_BELOW_CODEX_BOTS_FLOOR } from '../src/install-check-labels.ts'
import { RESUME_FROM_MIN_VERSION } from '../src/covered-delivery.ts'
import { INSTALL_PAIR_AD_VERSION, PRE_CODEX_BOTS_AD_VERSION, ROLLBACK_INSTALL_PAIR_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { CI_AD_RUNTIME_VERSION } from './test-helpers/ci-agent-director-versions.ts'
import { CLAUDE_PROFILE, CODEX_PROFILE, SUPPORTED_AGENTS, CODEX_READINESS_EXECUTABLE_UNAVAILABLE_LINE, CODEX_READINESS_VERSION_UNQUALIFIED_LINE, CODEX_READINESS_RESUME_GOAL_LINE, CODEX_READINESS_UNKNOWN_LINE, agentProfileFor } from '../src/agent-profiles.ts'
import { AGENT_DELIVERY_TEMPLATE_NAMES, DEFAULT_STORE_PATH } from '../src/agent-director-client.ts'
import { RESUME_REFUSALS } from './test-helpers/recovery-harness.ts'
import { RESUME_CAUSE_LAUNCH_ADAPTER_UNAVAILABLE, deliveryLaunchFailureNameOf, AD_ERROR_CLASS_CONFLICT, AD_ERROR_CLASS_UNAVAILABLE } from '../src/ad-error-class.ts'
import { errDeliveryMissing, errDeliveryUnsupported, errTmuxKillFailed, KILL_FAILED_DESCRIPTIONS, STUB_SURVIVOR_PIDS } from './test-helpers/agent-director-stub.ts'
import { deliveryResultSamples, deliveryCurrentSamples } from './test-helpers/shared-channels.ts'
import * as recoveryClauses from '../src/reload-preview-clauses.ts'
import { CHANNEL_TARGET_STATE_UNRESOLVED, channelDeliveryChannelRefusal, channelDeliveryDeclarativeRefusal, channelDeliveryUnreadableRefusal, channelDeliveryValueRefusal, FUNGIBLE_TARGET_REFUSAL, MCP_INSTRUCTIONS, MCP_INSTRUCTIONS_MAX_CHARS, SESSION_TOOL_DEFINITIONS, STRICT_TARGET_REFUSAL, THREAD_HYBRID_GLOSS, personaNotAppliedRefusal, sessionNotMatchedRefusal, SET_CHANNEL_DELIVERY_CHANNEL_DESCRIPTION, SET_CHANNEL_DELIVERY_DELIVERY_DESCRIPTION, SET_CHANNEL_DELIVERY_DESCRIPTION, SET_CHANNEL_DELIVERY_ATTEMPT_DESCRIPTION, SET_CHANNEL_DELIVERY_INTENT_DESCRIPTION, channelDeliveryAttemptInputRefusal, channelDeliveryDryRunRefusal, channelDeliveryAttemptResultText, channelDeliveryCurrentFactsText } from '../src/registry.ts'
import { REPLY_REMINDER_TEXT } from '../src/reply-reminder.ts'
/**
 * shipped-docs.test.ts — the shipped-description audit: what
 * the package ships to the operator and to bot instances describes personas
 * and nothing else. It backs the `shipped-docs` rows for
 * and.
 *
 * "The README" below names the user docs (`USER_DOC_FILES`): the README and
 * the `docs/` pages that took its reference sections (configuration, reload,
 * CLI, bots, scheduled prompts, agent-director, troubleshooting, and
 * `docs/migration.md`, which holds both runbooks). Each check reads its
 * section from the page that holds it; the row checks read the pages as one
 * text (`userDocsText`), and every link check reads each page on its own.
 *
 * Covers:
 * - the Slack app manifest: `im:write` and the pinned
 *   scopes and events, and its comments;
 * - the README's modify-semantics table, held against the
 *   change plan's exported classes in src/reload-plan.ts, the switch's row
 *   and the recorded row among them, each "Kept", and the server-wide row
 * naming the switch as its exception, the new
 *   rows self-checked on edited copies;
 * - the README persona reference: its key tables
 *   list exactly the loader's keys, and its two complete examples, one per
 *   channel mode, load through the real loader and are complete for their
 *   mode;
 * - the README's pointers to the setup wizard;
 * - the shipped-text audit over `SHIPPED_TEXTS` (the README, every
 *   file under `skills/`, the whole manifest, the setup wizard's packaged
 *   credentials script, the MCP instructions read
 *   through `MCP_INSTRUCTIONS` exported by src/registry.ts, the Slack Reply
 *   Guard's reminder text, the crontable template header, and
 *   `set_channel_delivery`'s texts read through their src/registry.ts
 *   exports, each builder rendered with fixed samples in each of its forms,
 * with a membership case built from the module's exports): no
 * first-@mention claim, and no term of `FORBIDDEN_TERMS` (the
 *   pre-persona shape, the token environment variables and command-line
 *   tokens, the access-control file, the retired name-rule wording, the
 *   destination loop guard, the removed channel-mode configuration). The
 *   exemptions (`AUDIT_EXCEPTIONS`) are exactly four: the debugging skill's
 *   pre-persona entry; one entry per README runbook section, each exempting
 *   `access.json` only, and only inside "Switching over to agent-director
 *   Phase 1" (which saves the previous CSCB's file) or "Rolling back the
 *   switch-over" (which restores it); and the debugging skill's
 *   `### Removed configuration keys` entry, which may name the removed
 *   switch, the per-persona `invited` key and the old mode names to quote
 *   each removed-key error with what replaces it.
 *   Every other term stays banned inside those sections, the token
 *   variables' names included; a missing heading fails the audit;
 * - the README's receiving section: its table's row for each
 *   `via` value shows that value, and both injected kinds' rows show none;
 * - the MCP instructions carry no reload wording;
 * - the MCP instructions and the Reply Guard's reminder text name no
 * spelling of `clear-latch`; the README and the
 *   skills may, for the operator;
 * - the two agent-director refusal classes, `ad-below-phase1-floor` and
 * `ad-system-install-too-old`: the debugging skill has an
 *   entry per label inside its refusal section and README "Startup errors" a
 *   line per label, each naming the switch-over runbook section by its title;
 *   neither the refusal section nor a README line carries an upgrade form
 *   (tests/test-helpers/upgrade-forms.ts, self-checked here; the runtime-stop
 *   remedy's `agent-director serve` span removed first, ruling C-1,
 *); exactly one
 *   README heading, under `## Migration`, carries the title the refusals
 * name (replacing no-link case), and every link into that section
 *   from the README and the two skills resolves;
 * - the switch-over runbook, README "Switching over to agent-director
 * Phase 1" (the -gate and design notes): its steps
 *   1–11 read in order by the shared step reader (`runbookSteps`,
 *   tests/test-helpers/runbooks.ts), one named case per
 * element over each carrier (`SWITCH_OVER_CARRIERS`: the README
 *   section and the CHANGELOG release entry's copy), the
 *   negative and order checks, the "Arrived here from a startup refusal?"
 *   block's ordered elements and branches, the publishing-host block, the
 *   sections the runbook replaced or kept, and the reader's self-checks.
 *   Values CSCB defines are imported; agent-director vocabulary CSCB defines
 *   nowhere sits in `AD_VOCABULARY`, each row citing its source;
 * - the rollback runbook, README "Rolling back the switch-over" (
 * ; design A3): exactly one `###` heading under `## Migration`,
 *   after the switch-over section; its steps 1–9 read in order by the same
 * step reader, one named case element over each carrier
 *   (`ROLLBACK_CARRIERS`, the same two), the order rows (steps 6, 8 and 9), the cross-step
 *   rows ("Operator actions" named by title; no `tmux kill-session` and no
 * finished-row option are whole-file checks), step 8's
 *   no-conversion-tool check, and ruling C-2: the
 *   switch-over refusal block's pointers to the rollback runbook and its
 *   step 8 are links that resolve, as are the runbooks' other links and the
 *   registry-install runbook's scope note links to both sections.
 * - `OPERATOR_TEXTS` (seven operator texts: the README, the
 *   debugging, install and setup skills, docs/architecture.md,
 * docs/engineering-guide.md and CHANGELOG.md), read for checks:
 *   no "Upgrade steps" heading or link and no "checks its tmux session first"
 *   in any of them; the CHANGELOG release entry (the 0.11.0 entry, found by
 *   its version and publish date, never by its place; it alone holds the
 *   runbook copies) and its elements, one case each
 *   (exactly one unreleased entry, first; the breaking note's parts; the
 *   retired access file kept until rollback is no longer wanted and never
 *   deleted; the relaunch through agent-director; the dropped tmux-commands
 *   note; the prefix-key reason without the old agent-director version; the
 * fresh-once note's runbook pointer), each self-checked against
 * wording; the names the design-note entries introduce, through their `src/`
 *   exports; the two runbook copies, which join `SWITCH_OVER_CARRIERS` and
 *   `ROLLBACK_CARRIERS`, name the README as the maintained copy and match it
 * word for word; and every CHANGELOG link resolves (design A3).
 * - (contract A-19): no operator text, the CHANGELOG read as its
 *   release entry, nor any other shipped skill file or the registry-install
 *   runbook names an agent-director install-gate record (or any gate
 *   record), go line or post-install check line for the operator to read or
 *   write (only step 1's "agent-director ships no install-gate file or
 *   record" passes); self-checked on 0.11.0's runbook wording and on new
 *   forms, a denial by any other "no" among them.
 * - checks, also read through `OPERATOR_TEXTS`: no operator text
 *   quotes a sentence of the *Kill failed* or *Process outlived kill* alert
 * but its title and closing sentences (the note; both versions rendered
 *   from src/kill-failure-alert.ts with the stub's descriptions, one case per
 *   text and sentence); the README's and the debugging skill's
 *   `auto-restart disabled` lost-message text keeps not saying the persona
 * will not restart on its own (the note); each self-checked. The
 * note's raw-command advice is checked over every operator text with
 * checks, below.
 * - checks, also read through `OPERATOR_TEXTS`:
 * - the prefix-key reason sentence, built by
 *     `prefixRelatedKeysReason` in its operator-text form, in each carrier's
 *     section (README "Persona name and key", the debugging skill's "Across
 *     personas", the wizard's name step, the engineering guide's
 *     "Configuration", the architecture doc's "Persona config"; the
 *     CHANGELOG's note through its `RELEASE_ENTRY_CHECKS` row); the debugging
 *     skill quotes the validation text the loader renders for `dev` then
 *     `dev_2`; the example `tmux attach -t slack_bot_dev` stands in no
 *     operator text outside those two spans (`PREFIX_KEY_REASON_SPANS`, one
 * file-local list citing and exception); and no
 *     operator text says CSCB or agent-director targets a session by prefix
 *     or passes a bare name (`PREFIX_TARGETING_CLAIMS`);
 * - the -gate, and notes over the README: each install-check and
 * startup-error entry this section rewrote names the runbook section (the
 *     install check's not-found entry its publishing-host block, by a link
 *     that resolves; the startup gate's not-found entry, which runs on a bot
 *     host, switch-over step 1 by a link that resolves, and no
 *     publishing-host block) and carries no upgrade or re-install form; the catalog entry's
 *     `ErrUnknownErrorName` clause; the state-DB owner entry runs the server
 *     as the owner and never removes the file; the "Bots come back with no
 *     memory" paragraph and the `resume_enabled` row name no pre-floor
 * version; "Preflight gates" counts its gates and lists with
 *     `AD_VERSION_CHECK_FAIL_EXIT_CODE` (scripts/ad-version-check.ts) and the
 *     below-floor note; no operator text advises re-installing
 *     agent-director (`UPGRADE_FORMS`' re-install row, whose self-checks sit
 * with the other rows' under). Each self-checked against the
 * wording the section replaced.
 * - checks over docs/architecture.md and docs/engineering-guide.md,
 * read through `OPERATOR_TEXTS` (
 * the passage and presence checks term checks cannot express):
 *   - both docs: no tmux call made by the server (a raw session, pane or
 *     server sub-command, `tmux send-keys`, an affirmed raw or direct tmux
 *     call; `SERVER_TMUX_CALLS`, `AFFIRMED_TMUX_CALLS`), no row delete
 *     described as live (`ROW_DELETE_CLAIMS`; a claim passes only when a
 *     negation governs its verb, `negationGoverns`), no dead-state streak, no
 *     incident write-up, and no word of the source audit's
 *     `delete-helper`, `finished-row-option` or `removed-identifier` rules
 *     (`SOURCE_WORD_RULES`, tests/test-helpers/source-audit.ts), the two
 * delete-helper lists (`DELETE_HELPER_LISTS`) excepted; none of
 *     the old raw-tmux guidance (its heading, a link to it, the known gap);
 *     every link resolves;
 * - the engineering guide: section states the rule, links
 *     Source Invariants and names the source audit; agent-director's labels
 *     (`AD_VOCABULARY`) only inside it; the Layering section's two rules and
 *     its link to it; the Start Sweep's pre-persona-row rule says the kill is
 *     checked and the row kept;
 * - the architecture doc: one passage topic
 * (`OPERATOR_TOPICS`), each found by the `src/` exports it names
 *     (imported, `exportName`). Each self-checked against the old wording or
 *     a synthetic text.
 * - checks, read through `OPERATOR_TEXTS` (
 * and through the term checks):
 * - over all seven texts, each hit with file and line: none of
 * `FORBIDDEN_OPERATOR_TERMS` (`has-session`, `tmux-kill`, `agent-director delete`,
 *     `find-missing --timeout`, `include-finished` and `include_finished`,
 *     `kill-pane`, `kill-server`, the retired `[slack] template refresh:`
 *     line (SR-8.2), and the retired route wording: the unpublished
 *     optional-Agent bridge, the two-bridge warning and a straight upgrade
 *     from 0.19.4), wrapped or in any case; `tmux kill-session`
 *     only in switch-over steps 5 and 6 of the two runbook carriers (the
 *     steps' lines cross-checked against `runbookSteps`; `-t =` through the
 *     allow-list); no `tmux attach -t` without `=` outside
 *     `PREFIX_KEY_REASON_SPANS`; no `agent-director kill` with a positional id
 * and no kill-and-respawn advice (`RAW_COMMAND_FORMS`, the note's two
 *     forms the other checks do not name); every tmux command on the
 *     layering rule's allow-list (`TMUX_ALLOWED_FORMS`: the exact-target
 *     attach, the runbooks' read-only `tmux ls`, `tmux list-windows -a` or
 *     `-t =`, `tmux display-message -p`, and `tmux kill-session -t =`), found
 *     by tmux's command names (`TMUX_COMMAND_NAMES`, citing tmux(1)); no
 *     pane, `read-pane` answer or GONE taken as proof a worker is gone
 * (a negation passes only when it governs the claim's verb);
 *     every `agent-director kill --instance-id` (the id after a space
 *     or `=`) named with its result checked, and in the README and the
 *     CHANGELOG with "on an error, don't delete or respawn" (also a row per
 *     runbook step), and no fenced block running `agent-director kill`; the
 *     debugging skill's one-line `read-pane` check, both caveats and the
 *     pointer;
 * - over the README, a row per prerequisite and per section
 * (`README_NOTICE_ROWS`), each notice's symptom by its `src/`-rendered
 *     title, read in the debugging-skill section its `### Symptom:` entry
 * links (`viaSymptom`), each class under "Startup errors",
 *     the cron line (`AD_VOCABULARY`'s `findMissingCron`), the refusal items
 *     and the runtime-stop paragraph, switch-over steps 1 and 7 linking
 *     "Upgrading to personas" in both carriers;
 * - over the debugging skill, a row per section
 * (`DEBUG_SKILL_NOTICE_ROWS`), each class in its section, the
 *     refusal entries, and the runtime-stop remedy's elements
 *     (`RUNTIME_STOP_REMEDY_ROWS`), with no `command -v agent-director` and no
 *     upgrade form once ruling C-1's one span (`RUNBOOK_COMMAND_SPANS`) is
 *     removed. The settings values line and the runtime entry's pointer are
 *     pinned to src output in their own suites (tests/ad-settings.test.ts,
 *     tests/ad-version-gate.test.ts) and by the runtime-stop heading check here.
 *   Each self-checked: every row's items cut one by one from the document
 *   itself (`withItemCut`, only where the row's passage reads them) with the
 * row's real check run on the edited document, and the rows and
 * Test lines name reverted to the old wording.
 * - check of tests/README.md, with
 *   tests/integration/ listed read-only: the README names every `test-*.sh`
 *   there and no `test-<n>-<name>.sh` that is not there; no passage about
 *   the start sweep says it deletes, removes or loses a row
 *   (`SWEEP_DELETE_CLAIMS`, read through `affirmedClaims`); its Test 10
 *   passage says the sweep kills live rows, deletes none and records absent
 *   personas' keys as retired, so the rows stay. Each self-checked on
 *   in-memory copies, the old Test 10 passage among them. tests/README.md is
 *   no shipped description: `SHIPPED_TEXTS` does not hold it.
 * - README checks, beside
 * key-table, example and in-place-row cases above:
 * - the headings added, each exactly once where it was placed
 *     (`README_DEO_PLACEMENTS`): `## Channel modes` the last section of
 *     `# Configuration`, right before `# Reload`, with its four subsections in order, the security
 *     subsection inside "How a persona receives messages", and
 *     "Downgrading to an earlier release" a `###` of its own right after
 *     "Upgrading to personas";
 *   - one row per element (`README_DEO_ROWS`, read by `docRowProblems`):
 * the two modes; the server-wide exception, the field marks,
 *     the declarative-scoped sections and "Load-time rules" per mode
 * ; the receiving rows per mode, the @mention rule and the
 * security statement; the introduction,
 *     "Personas (config.json)" and "Tools" per mode, the tools' rows, both
 * known residuals, the prompt note and the archive reason;
 *     the `channel-delivery.json` row, "Size limit", the preview's lines
 *     and rows, "Confirming a change" and the switch's take-effect exception
 * ; the troubleshooting entries and the downgrade steps.
 * Setting names come from `src/` or typed names, preview
 *     lines from `modeSwitchLine` (built when the row
 *     runs), labels from their exports; the switch's line is read in its
 *     second carrier too, the setup wizard's step on how a change takes
 *     effect (`WIZARD_SWITCH_LINE_ROW`);
 *   - the declarative-scoped sections' pointers resolve into `## Channel
 *     modes`; the tools table lists exactly six tools; the fungible-mode
 *     preview example is `renderPreviewLines` of the change it describes,
 *     loaded through the real loader in a `mkdtempSync` directory; the
 *     downgrade steps stand in order; in every user doc and CONTRIBUTING.md,
 *     every same-file link resolves to its own heading and every repository
 *     link to an existing file and heading.
 *   Each self-checked: every row item cut (`withItemCut`), each heading
 *   renamed, removed and moved, each pointer unlinked and its target
 *   renamed, the `set_channel_delivery` row removed, duplicated and renamed,
 *   a third residual bullet added, two downgrade steps swapped, all on
 *   in-memory copies.
 * CHANGELOG.md and docs/ are not shipped descriptions: the forbidden-term
 * audit still reads only `SHIPPED_TEXTS`, which holds neither. Besides the
 * two docs read through `OPERATOR_TEXTS`, the one docs/ file read is
 * docs/registry-install-runbook.md, for its links and check.
 *
 * Reads repo files resolved from this file's location, so the working
 * directory doesn't matter. The two writers are the complete-example load
 * and the fungible-mode preview example's case: each writes configurations
 * into its own `mkdtempSync` directory, removed after the test, and passes
 * that directory's `home` to the loader, which reads no credentials file. No
 * real HOME, no server, no CLI.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join, relative, resolve } from 'path'
import { spawnSync } from 'node:child_process'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

import { AD_VERSION_CHECK_FAIL_EXIT_CODE, SR25_NOTE_PREFIX, SR25_PREFIX } from '../scripts/ad-version-check.ts'
import { AGENT_DELIVERY_RUNBOOK_SPAN, withoutAgentDeliveryRunbookSpan } from './test-helpers/ad-version-entries.ts'
import {
  AD_CALL_TIMEOUT_NEED_MARGIN_MS,
  AD_CEILING_VERBS,
  AD_LAUNCH_BOUND_GRACE_ADDEND_SECONDS,
  AD_LAUNCH_CEILING_VERBS,
  AD_PAUSE_TABLE,
  AD_PAUSE_TIMEOUT_KEY,
  AD_SETTING_MINIMUMS,
  AD_SETTINGS_RELATIVE_PATH,
  AD_TMUX_KEYS,
  AD_TMUX_TABLE,
  adCallTimeoutNeed,
  buildAdCallTimeoutWarningLine,
  DEFAULT_AD_SETTINGS,
  DEFAULT_AD_SETTINGS_IN_EFFECT,
  DIALOG_READY_TIMEOUT_MS,
  type AdTmuxKey
} from '../src/ad-settings.ts'
import { CODEX_BOTS_FLOOR_VERSION, AGENT_DELIVERY_FLOOR_VERSION, AGENT_DELIVERY_INSTALL_INSTRUCTION, AGENT_DELIVERY_RUNBOOK_DOC, AGENT_DELIVERY_RUNBOOK_SECTION_TITLE, AGENT_DELIVERY_REQUIRED_PHRASE, AD_VERSION_RECHECK_INTERVAL_MS, DEBUG_SKILL_PATH, DEBUG_SKILL_RUNTIME_STOP_SECTION_TITLE, PHASE1_FLOOR_VERSION, PHASE1_RUNBOOK_DOC, PHASE1_RUNBOOK_SECTION_TITLE, PUBLISHING_HOST_BLOCK_HEADING } from '../src/ad-version-gate.ts'
import { CHANNEL_DELIVERY_FILE_NAME, SET_CHANNEL_DELIVERY_TOOL } from '../src/channel-delivery.ts'
import { MEMBERSHIP_READINESS_ROUTE, MEMBERSHIP_REQUIRED_SUBSCRIPTIONS } from '../src/channel-membership-readiness.ts'
import { BOT_SYSTEM_PROMPT_FILENAME, OPERATOR_PROMPT_FILE_NOT_REGULAR, personaPromptFileUnreadableLine, serverWidePromptFileUnreadableLine } from '../src/bot-system-prompt.ts'
import {
  CLEAR_LATCH_COMMAND,
  CLEAR_LATCH_DIAL_HOST,
  SERVER_PORT_FILE_NAME
} from '../src/clear-latch.ts'
import {
  CLEAN_RESTART_NOT_RESTARTED_LABEL,
  CLI_COMMAND_CLEAN_RESTART,
  CLI_COMMAND_STOP_BOTS,
  CLI_TEARDOWN_FAILED_LABEL
} from '../src/cli-teardown.ts'
import {
  missingPersonaAgentReason,
  unsupportedPersonaAgentReason,
  isSupportedPersona,
  AGENT_DELIVERY_VALUES,
  parsePersonaConfigBytes,
  buildAgentDeliveryMissingReason,
  buildAgentDeliveryInvalidReason,
  CHANNEL_ENTRY_KEYS,
  CONFIG_FILE_NAME,
  configReadFailurePredicate,
  DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  DELIVERY_MODES,
  DM_DESTINATION,
  loadPersonaConfig,
  MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS,
  PERSONA_DM_KEYS,
  PERSONA_ENTRY_KEYS,
  PERSONA_OWN_SETTING_KEYS,
  PERSONA_TOP_LEVEL_KEYS,
  prefixRelatedKeysReason,
  resolvePersonaConfig,
  SERVER_PATH_SETTINGS,
  type ChannelMode,
  type PersonaConfig
} from '../src/config.ts'
import {
  CONFLICT_NOTICE_FIRST_LINE_HEAD,
  LATCH_RECHECK_INTERVAL_MS,
  LAUNCH_START_NOTICE_HEAD,
  UNUSABLE_NAME_NOTICE_HEAD
} from '../src/conflict-latch.ts'
import { CRONTABLE_TEMPLATE_HEADER } from '../src/cron-bootstrap.ts'
import { DELIVERY_STUCK_AFTER_MS, THREAD_REPLY_HOLD_MS } from '../src/delivery-constants.ts'
import { QUEUE_COMPACT_INTERVAL_MS, parseQueueRecord, type WithdrawnRecord } from '../src/delivery-queue.ts'
import { REACTION_LOGGED_DROP_REASONS, buildReactionDroppedLine } from '../src/reaction-intake-diagnostics.ts'
import { buildReactionWithdrawnLine } from '../src/reaction-preparation-diagnostics.ts'
import type { Via } from '../src/delivery-decision.ts'
import {
  buildMessageNotSavedNotice,
  buildMessageNotTakenInNotice, buildMessagesWaitingNotice,
  buildQueueRecordUnreadableNotice,
  deliveryAge,
  deliveryStuckRemedy,
  MESSAGES_WAITING_STATES,
  type DeliveryStuckReason
} from '../src/delivery-notices.ts'
import {
  AD_BELOW_AGENT_DELIVERY_FLOOR,
  AD_BELOW_PHASE1_FLOOR,
  AD_SHIM_CATALOG_INCOMPLETE,
  AD_SYSTEM_INSTALL_NOT_FOUND,
  AD_SYSTEM_INSTALL_TOO_OLD,
  AD_SYSTEM_INSTALL_UNREACHABLE,
  AD_VERSION_FLOOR_UNREADABLE,
  CLIENT_PACKAGE_REMEDY,
  PUBLISHING_HOST_BLOCK_POINTER,
} from '../src/install-check.ts'
import { INVALID_FLAGS_HOLD_ALERT_TEXT } from '../src/invalid-flags-hold.ts'
import {
  KILL_FAILURE_CLOSING_CLI_TEARDOWN,
  KILL_FAILURE_CLOSING_DESTINATION,
  KILL_FAILURE_CLOSING_DESTINATION_LATCHED,
  KILL_FAILURE_CLOSING_LOG_ONLY,
  KILL_FAILURE_VERSION_ORDINARY,
  KILL_FAILURE_VERSION_SURVIVOR,
  killFailureAlertText,
  killFailureClosingSentence,
  killFailureSurvivorPidList,
  PERSONA_KILL_FAILED_LABEL,
  PERSONA_KILL_SURVIVOR_LABEL,
  PERSONA_TEARDOWN_NOTICE_LABEL,
  type KillFailureAlertContent,
  type KillFailureAlertVersion,
  type KillFailureClosing,
} from '../src/kill-failure-alert.ts'
import { ONSET_TEMPLATES, tmuxServerChangedOnset } from '../src/outage-state.ts'
import { THREAD_MEMORY_LOOKUP_METHODS, type ThreadMemoryLookupMethod } from '../src/thread-memory.ts'
import { STUCK_LAUNCH_HELD_HEAD, STUCK_LAUNCH_RELAUNCHING_HEAD, stuckLaunchRelaunchingText } from '../src/pending-row.ts'
import { renderLogMessageText } from '../src/persona-connection-errors.ts'
import {
  buildDeliveryDiagnostic, SYSTEM_PROMPT_UNWRITABLE,
  channelDeliverySetCause,
  FUNGIBLE_REFUSAL_TEXTS,
  NO_STORED_CHOICE,
  PERSONA_CHANNEL_DELIVERY_SET,
  PERSONA_OPEN_CHANNEL,
  PERSONA_DIAGNOSTIC_CLASSES,
  PERSONA_AGENT_REFUSED,
  formatPersonaDiagnostic,
  openChannelCause,
  UNCLAIMED_CHANNEL,
  UNCLAIMED_REASON_CHANNEL_ID_MALFORMED,
  UNCLAIMED_REASON_EXTERNALLY_SHARED,
} from '../src/persona-diagnostics.ts'
import {
  PERSONA_EPISODE_KIND_AD_CONFIG_MALFORMED,
  PERSONA_UNCLASSIFIED_ERROR_LABEL,
  TMUX_UNRESPONSIVE_ONSET_FLOOR_MS,
  tmuxUnresponsiveAlertText,
  tmuxUnresponsiveOnsetText,
  tmuxUnresponsiveRecoveryText,
  unclassifiedErrorAlertText
} from '../src/persona-episodes.ts'
import {
  PERSONA_INSTANCE_ID_PREFIX,
  PERSONA_PROMPT_FILE_PREFIX,
  PERSONA_PROMPT_FILE_SUFFIX,
  PERSONA_TMUX_SESSION_PREFIX,
  personaInstanceId,
  personaKey,
  personaTmuxSessionName,
  renderPersonaRef,
  SERVICE_LABEL,
} from '../src/persona-identity.ts'
import * as registryExports from '../src/registry.ts'
import { TAG_DESCRIPTION } from '../src/tag-description.ts'
import {
  buildThreadMemoryNotSavedNotice, buildThreadMemoryUnreadableNotice,
  buildThreadMemoryJoinsLostNotice, buildThreadMemoryChangedWhileStoppedNotice,
  buildThreadMemoryRecoveredNotice,
} from '../src/thread-memory-reports.ts'
import {
  buildSharedStateUnresolvedNotice, buildMembershipEvidenceUnresolvedNotice,
  buildSharedStateRecoveredNotice,
} from '../src/shared-state-reports.ts'
import { APPLY_FILE_SUFFIX, PENDING_FILE_SUFFIX, LAST_APPLIED_FILE_SUFFIX, RELOAD_RECORD_WRITE_FAILED } from '../src/reload.ts'
import { REVIEW_REQUEST_SUFFIX } from '../src/reload-request.ts'
import { RELOAD_NOOP } from '../src/reload-apply.ts'
import {
  agentDeliveryChangeClause,
  buildChangePlan,
  restoredAgentClause,
  REFUSED_AGENT_KEPT_CLAUSE,
  DESTRUCTIVE_PREFIX,
  DESTRUCTIVE_SETTINGS,
  FACT_UNKNOWN,
  IN_PLACE_SETTINGS,
  inheritedPromptFileWarnings,
  INVALID_PREFIX,
  MODE_SWITCH_SETTING,
  modeSwitchLine,
  NEXT_LAUNCH_SETTINGS,
  nextLaunchClause,
  NO_EFFECTIVE_CHANGE,
  ownPromptFileWarning,
  PENDING_PREVIEW_TITLE,
  PROMPT_NO_INHERITOR_CLAUSE,
  renderPreview,
  renderPreviewLines,
  type InheritingPersonaRef,
  type NextLaunchSetting,
  type ValidChangePlan,
} from '../src/reload-plan.ts'
import { composePendingFile, PENDING_FINGERPRINT_PREFIX } from '../src/reload-fingerprint.ts'
import { checkPersonaWorkingDirectory } from '../src/persona-bringup.ts'
import {
  RETIRED_KEYS_FILE_NAME,
  RETIRED_KEYS_UNREADABLE_LABEL
} from '../src/retired-keys.ts'
import { LATCHING_LIVENESS_NOTE } from '../src/row-read-rules.ts'
import { JSONL_DIAGNOSIS_INCONCLUSIVE_ENTRY_CLASS, startupSummaryEnding } from '../src/session-manager.ts'
import { slowRecoveryText } from '../src/slow-recovery.ts'
import {
  UNAVAILABLE_RETRY_BASE_S,
  UNAVAILABLE_RETRY_CAUSE_COLLISION,
  UNAVAILABLE_RETRY_CEILING_S
} from '../src/unavailable-retry.ts'
import { CLIENT_MIN_VERSION, HISTORICAL_PHASE1_CLAUDE_CODE_VERSION, MIN_CLAUDE_CODE_VERSION, OLD_AD_VERSION, PRE_AGENT_DELIVERY_AD_VERSION } from './test-helpers/agent-director-versions.ts'
import { CLEAR_LATCH_TERMS, clearLatchTermsIn } from './test-helpers/clear-latch-terms.ts'
import { ABANDON_MESSAGE_TERMS, abandonMessageTermsIn } from './test-helpers/abandon-message-terms.ts'
import { humanOnlySentencesIn } from './test-helpers/conflict-cases.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import {
  classHeading,
  findSection,
  flat,
  headingAnchors,
  headings,
  headingSlug,
  requiredSection,
  sectionRange,
  splitFences,
  type Heading,
  type HeadingMatch,
} from './test-helpers/markdown.ts'
import { makePersona } from './test-helpers/persona-config.ts'
import { RELOAD_TERMS } from './test-helpers/reload-terms.ts'
import {
  REFUSAL_BLOCK_HEADING,
  ROLLBACK_RUNBOOK_SECTION_TITLE,
  runbookSteps,
  stepHeadingPrefix,
  stepNumberOf,
} from './test-helpers/runbooks.ts'
import { DELETE_HELPERS, REMOVED_IDENTIFIERS, SOURCE_WORD_RULES, type SourceWordRule } from './test-helpers/source-audit.ts'
import { UPGRADE_FORMS } from './test-helpers/upgrade-forms.ts'
import * as release0195 from './fixtures/release-0.19.5/loader/config.ts'

const REPO_ROOT = resolve(import.meta.dir, '..')

// Historical contract fixtures belong to CHANGELOG and migration assertions.
// Compose retired spellings here so current examples do not scatter them;
// their exact runtime values still protect normalization and negative checks.
const HISTORICAL_AD_INSTANCE_FIELD = ['claude', 'instance', 'id'].join('_')
const HISTORICAL_AD_INSTANCE_FLAG = '--' + ['claude', 'instance', 'id'].join('-')
const HISTORICAL_AD_DIRECTORY = ['.', 'agent-director'].join('')

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf-8')
}

/**
 * The user docs (docs/user-docs-guide.md): the README and the pages under
 * `docs/` that took its reference sections. Each check that once read a README
 * section reads it from the page that now holds it.
 */
const CONFIGURATION_DOC = 'docs/configuration.md'
const SERVER_SETTINGS_DOC = 'docs/server-settings.md'
const CHANNEL_MODES_DOC = 'docs/channel-modes.md'
const RELOAD_DOC = 'docs/reload.md'
const CLI_DOC = 'docs/cli.md'
const BOTS_DOC = 'docs/bots.md'
const SCHEDULED_PROMPTS_DOC = 'docs/scheduled-prompts.md'
const AGENT_DIRECTOR_DOC = 'docs/agent-director.md'
const TROUBLESHOOTING_DOC = 'docs/troubleshooting.md'
/** The page holding both runbooks under `## Migration` (`PHASE1_RUNBOOK_DOC`). */
const RUNBOOK_DOC = PHASE1_RUNBOOK_DOC
const USER_DOC_FILES = [
  'README.md',
  CONFIGURATION_DOC,
  SERVER_SETTINGS_DOC,
  CHANNEL_MODES_DOC,
  RELOAD_DOC,
  CLI_DOC,
  BOTS_DOC,
  SCHEDULED_PROMPTS_DOC,
  AGENT_DIRECTOR_DOC,
  TROUBLESHOOTING_DOC,
  RUNBOOK_DOC,
] as const
/** CONTRIBUTING.md took the README's contributor sections (local install, release process). */
const CONTRIBUTING_FILE = 'CONTRIBUTING.md'

/**
 * The name the user docs go by in a failure that reads them as one text
 * (`userDocsText`): the checks written over the README's sections, which
 * moved to the pages above, find each section there by its heading.
 */
const USER_DOCS_NAME = 'the user docs'

/** A link target from user doc `from` to the repository file `to`, as `from` writes it: `(#<anchor>)` within `from`, else `(<relative path>#<anchor>)`. */
const docLink = (from: string, to: string, anchor: string) => `(${from === to ? '' : relative(dirname(from), to)}#${anchor})`

/** `RUNBOOK_DOC` as a link from a page under `docs/` writes it (`migration.md`). */
const RUNBOOK_FROM_DOCS = relative('docs', RUNBOOK_DOC)

/** A quote may open a YAML scalar only at its start: line start or after `:`, `-`, `[`, `{`, `,`. */
function opensQuotedScalar(before: string): boolean {
  const prev = before.trimEnd()
  return prev === '' || /[:\-[{,]$/.test(prev)
}

/**
 * The text of every YAML comment (full-line `#` comments and inline ` # …`
 * tails), joined with spaces so a phrase wrapped across comment lines still
 * matches a `\s+`-separated pattern.
 *
 * A `#` inside a quoted scalar (which may span lines) or inside a block scalar
 * (`|` / `>`) body is value text, not a comment, and is skipped.
 */
function yamlComments(text: string): string {
  const comments: string[] = []
  let quote: '"' | "'" | null = null
  let blockParentIndent: number | null = null
  for (const line of text.split('\n')) {
    const indent = line.length - line.trimStart().length
    if (blockParentIndent !== null) {
      if (line.trim() === '' || indent > blockParentIndent) continue
      blockParentIndent = null
    }
    let content = line
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (quote === '"') {
        if (ch === '\\') i++
        else if (ch === '"') quote = null
      } else if (quote === "'") {
        if (ch === "'" && line[i + 1] === "'") i++
        else if (ch === "'") quote = null
      } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        comments.push(line.slice(i + 1))
        content = line.slice(0, i)
        break
      } else if ((ch === '"' || ch === "'") && opensQuotedScalar(line.slice(0, i))) {
        quote = ch
      }
    }
    if (quote === null && /(?:^|[:-])\s*[|>][-+1-9]*\s*$/.test(content)) {
      blockParentIndent = indent
    }
  }
  return comments.join(' ')
}

describe('slack-app-manifest.yml', () => {
  const text = readRepoFile('slack-app-manifest.yml')
  const manifest = Bun.YAML.parse(text) as {
    features: { app_home: Record<string, unknown> }
    oauth_config: { scopes: { bot: string[] } }
    settings: { event_subscriptions: { bot_events: string[] } }
  }
  const comments = yamlComments(text)

  test('the bot scopes include im:write', () => {
    expect(manifest.oauth_config.scopes.bot).toContain('im:write')
  })

  test('the bot scopes include channels:read and groups:read, so conversations.info resolves a channel name', () => {
    expect(manifest.oauth_config.scopes.bot).toEqual(expect.arrayContaining(['channels:read', 'groups:read']))
  })

  test('the bot scopes include lists:read and lists:write, so a bot can use the shared Slack List', () => {
    expect(manifest.oauth_config.scopes.bot).toEqual(expect.arrayContaining(['lists:read', 'lists:write']))
  })

  test('the configuration reference names lists:read and lists:write and the re-install', () => {
    const readme = readRepoFile(CONFIGURATION_DOC)
    expect(readme).toContain('`lists:read` and `lists:write` bot scopes')
    expect(readme).toMatch(/earlier manifest must have both scopes added and be re-installed/)
  })

  // Scope presence is covered by the pinned list and provisioning tests.
  // Keep each migration promise with its own permission, so the Lists note
  // cannot accidentally satisfy the new scopes' operator guidance.
  const housekeepingGuidance = [
    ['canvases:read', [
      '`canvases:read`', '`canvases:write`',
      /(?:persona|bot)[^.]*read[^.]*maintain[^.]*status canvases/i,
      /CSCB itself makes no canvas call/i,
    ]],
    ['reactions:read', [
      '`reactions:read`',
      /(?:persona|bot)[^.]*read[^.]*owner['’]s reaction answers/i,
      '`reactions.get`',
    ]],
  ] as const
  const migrationGuidance = [
    /(?:earlier|existing)[^.]*app|app[^.]*earlier/i,
    /(?:scope|`canvases:write`|`reactions:read`)[^.]*added[^.]*re-?install/i,
    /until then[^]*fail[^]*`missing_scope`/i,
  ] as const
  const header = text.match(/^(?:#[^\n]*\n|\s*\n)*/)?.[0].replace(/^# ?/gm, '') ?? ''
  const scopeParagraph = (document: string, scope: string): string =>
    flat(document.split(/\n\s*\n/).find(paragraph => paragraph.includes(`\`${scope}\``)) ?? '')

  for (const [scope, required] of housekeepingGuidance) {
    test.each([
      ['manifest header', () => header],
      ['configuration reference', () => operatorText(CONFIGURATION_DOC)],
    ] as const)(`%s explains ${scope} persona use and existing-app migration`, (_carrier, read) => {
      expect(lacking(scopeParagraph(read(), scope), [...required, ...migrationGuidance])).toEqual([])
    })

    test(`sensitivity: ${scope} guidance rejects each omitted obligation`, () => {
      const paragraph = scopeParagraph(header, scope)
      const obligations = [...required, ...migrationGuidance]
      expect(lacking(paragraph, obligations)).toEqual([])
      for (const item of obligations) {
        const pattern = typeof item === 'string' ? new RegExp(escapeRegExp(item), 'g') : new RegExp(item.source, `${item.flags}g`)
        const edited = paragraph.replace(pattern, '')
        expect(edited).not.toBe(paragraph)
        expect(lacking(edited, obligations).length).toBeGreaterThan(0)
      }
    })
  }

  test('housekeeping header guidance follows the Lists paragraph', () => {
    const lists = header.indexOf('`lists:read`')
    expect(lists).toBeGreaterThanOrEqual(0)
    for (const [scope] of housekeepingGuidance) {
      expect(header.indexOf(`\`${scope}\``)).toBeGreaterThan(lists)
    }
  })

  // b.n3k: the reaction paragraph carries its own migration, so an earlier
  // paragraph's re-install note cannot stand in for it.
  const reactionGuidance = [
    '`reaction_added`', '`reaction_removed`', '`mpim:read`',
    /`mpim:read`[^.]*(?:recogni[sz]e|identify|look)[^.]*group DM/i,
    migrationGuidance[0],
    /(?=[^.]*`reaction_added`)(?=[^.]*`reaction_removed`)(?=[^.]*`mpim:read`)[^.]*\badded\b[^.]*re-?install/i,
  ] as const

  test('manifest header explains the reaction events, mpim:read and existing-app re-install', () => {
    expect(lacking(scopeParagraph(header, 'mpim:read'), reactionGuidance)).toEqual([])
  })

  test('sensitivity: reaction guidance rejects each omitted obligation, despite other paragraphs\' re-install notes', () => {
    const paragraphs = header.split(/\n\s*\n/)
    const index = paragraphs.findIndex(paragraph => paragraph.includes('`mpim:read`'))
    const paragraph = flat(paragraphs[index] ?? '')
    expect(lacking(paragraph, reactionGuidance)).toEqual([])
    for (const item of reactionGuidance) {
      const pattern = typeof item === 'string' ? new RegExp(escapeRegExp(item), 'g') : new RegExp(item.source, `${item.flags}g`)
      const edited = paragraph.replace(pattern, '')
      expect(edited).not.toBe(paragraph)
      const editedHeader = paragraphs.map((p, i) => (i === index ? edited : p)).join('\n\n')
      expect(editedHeader.replace(edited, '')).toMatch(/added[^.]*re-?install/i)
      expect(lacking(scopeParagraph(editedHeader, 'mpim:read'), reactionGuidance).length).toBeGreaterThan(0)
    }
  })

  test('message.im stays subscribed and message.mpim is not (group DMs unsubscribed)', () => {
    const events = manifest.settings.event_subscriptions.bot_events
    expect(events).toContain('message.im')
    expect(events).not.toContain('message.mpim')
  })

  test('the bot scopes are exactly the pinned list (none dropped, none added)', () => {
    expect([...manifest.oauth_config.scopes.bot].sort()).toEqual(
      [
        'app_mentions:read',
        'canvases:read',
        'canvases:write',
        'channels:history',
        'channels:read',
        'chat:write',
        'files:read',
        'files:write',
        'groups:history',
        'groups:read',
        'im:history',
        'im:write',
        'lists:read',
        'lists:write',
        'mpim:read',
        'reactions:read',
        'reactions:write',
        'users:read',
      ].sort(),
    )
  })

  // Thread Memory's lookups use scopes the manifest already grants.
  test('every scope a Thread Memory lookup method needs is already a bot scope', () => {
    const bot = manifest.oauth_config.scopes.bot
    const METHOD_SCOPES: Record<ThreadMemoryLookupMethod, readonly string[]> = {
      'conversations.replies': ['channels:history', 'groups:history'],
      'conversations.history': ['channels:history', 'groups:history'],
    }
    expect(Object.keys(METHOD_SCOPES).sort()).toEqual([...THREAD_MEMORY_LOOKUP_METHODS].sort())
    expect(Object.values(METHOD_SCOPES).flat().filter((scope) => !bot.includes(scope))).toEqual([])
  })

  test('the bot events are exactly the pinned list (none dropped, none added)', () => {
    expect([...manifest.settings.event_subscriptions.bot_events].sort()).toEqual(
      ['app_mention', 'message.channels', 'message.groups', 'message.im', 'member_joined_channel', 'channel_left', 'reaction_added', 'reaction_removed'].sort(),
    )
  })

  test('the Messages tab is on and writable, so a user can DM the persona', () => {
    expect(manifest.features.app_home.messages_tab_enabled).toBe(true)
    expect(manifest.features.app_home.messages_tab_read_only_enabled).toBe(false)
  })

  test.each([
    ['SLACK_APP_TOKEN', /SLACK_APP_TOKEN/],
    ['SLACK_BOT_TOKEN', /SLACK_BOT_TOKEN/],
    ['an environment variable', /environment\s+variable|\benv\s+var/i],
  ])('no comment names %s', (_label, pattern) => {
    expect(comments).not.toMatch(pattern)
  })

  test.each([
    ['one app per persona', /one\s+app\s+per\s+persona/i],
    ['the credentials_file setting', /\bcredentials_file\b/],
    ['the bot_token key', /\bbot_token\b/],
    ['the app_token key', /\bapp_token\b/],
    ['im:write', /\bim:write\b/],
    ['channels:read', /\bchannels:read\b/],
    ['groups:read', /\bgroups:read\b/],
    ['re-installing existing apps', /\bre-?install/i],
    ['the Reinstall to Workspace button', /Reinstall\s+to\s+Workspace/],
  ])('the comments name %s', (_label, pattern) => {
    expect(comments).toMatch(pattern)
  })
})

/** `findSection`, with '' when the heading is absent. */
function markdownSection(text: string, heading: string): string {
  return findSection(text, heading) ?? ''
}

/** The cells of one Markdown table row, trimmed; `\|` stays in its cell. */
function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim())
}

/** The first pipe table in `section`: its header cells and body rows (the `|---|` line skipped). */
function firstTable(section: string): { header: string[]; rows: string[][] } {
  const lines = section.split('\n')
  const first = lines.findIndex((line) => line.trimStart().startsWith('|'))
  if (first < 0) return { header: [], rows: [] }
  const block: string[] = []
  for (const line of lines.slice(first)) {
    if (!line.trimStart().startsWith('|')) break
    block.push(line)
  }
  const [header, , ...rows] = block.map(tableCells)
  return { header, rows }
}

/** The backtick code spans in a cell, without the backticks. */
function codeSpans(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1])
}

/** The persona configuration reference heading (in `CONFIGURATION_DOC`) and its complete-example heading, DOC-1's interface. */
const PERSONAS_HEADING = '## Personas (config.json)'
const README_EXAMPLE_HEADING = '## A first configuration'
const EXAMPLE_HEADING = '### Example'
/** The heading of the second complete example, in open mode, a section of `CHANNEL_MODES_DOC`. */
const OPEN_MODE_EXAMPLE_HEADING = '## Example in open mode'

/**
 * The persona-entry key holding the fungible section: read
 * only in fungible mode, so the declarative example need not carry it.
 */
const REMOVED_SECTION_KEY = 'invited'

/** The fungible section's key naming the persona's destination, `invited.permission_prompts`. */
const INVITED_DESTINATION_KEY = 'permission_prompts' satisfies (typeof PERSONA_ENTRY_KEYS)[number]

/** Where a section nested in the persona reference comes from, for `requiredSection` failures. */
const IN_PERSONAS = `${CONFIGURATION_DOC}, under "${PERSONAS_HEADING}",`

/** The persona configuration reference in `text` (`CONFIGURATION_DOC`), throwing when its heading is missing. */
function personasSection(text: string): string {
  return requiredSection(text, PERSONAS_HEADING, CONFIGURATION_DOC)
}

/**
 * A complete example's text: the one fenced block, tagged `json`, directly
 * under `heading`: `### Example` inside `## Personas (config.json)` of
 * `configuration` (`CONFIGURATION_DOC`), or `## Example in open mode` in
 * `CHANNEL_MODES_DOC`. Throws naming what is missing, and on any other count
 * or tag, so the load case never passes vacuously or on some other JSON block.
 */
function completeExample(configuration: string, heading: string = EXAMPLE_HEADING): string {
  const example =
    heading === README_EXAMPLE_HEADING
      ? requiredSection(readRepoFile('README.md'), heading, 'README.md')
      : heading === OPEN_MODE_EXAMPLE_HEADING
      ? requiredSection(readRepoFile(CHANNEL_MODES_DOC), heading, CHANNEL_MODES_DOC)
      : requiredSection(personasSection(configuration), heading, IN_PERSONAS)
  const { blocks } = splitFences(example)
  if (blocks.length !== 1 || blocks[0].info !== 'json') {
    const found = blocks.map((b) => `\`\`\`${b.info}`).join(', ') || 'none'
    throw new Error(`"${heading}" must hold exactly one fenced json block; found: ${found}`)
  }
  return blocks[0].body
}

/** The three server-wide settings moved into config.json by the persona format (not exported). */
const MOVED_SERVER_SETTINGS = ['ack_reaction', 'reply_chunk_limit', 'reply_chunk_mode']

/** The reaction keys: the next-launch settings that also take effect at the next server start. */
const REACTION_SETTINGS = ['queued_ack_reaction', 'ack_reaction'] as const satisfies readonly NextLaunchSetting[]

/**
 * The reaction keys' timing as the pages word it, from their own-line clause
 * (`nextLaunchClause`): "next launch or the next server start, whichever comes
 * first". Throws when the keys' clauses differ or the clause has another shape,
 * so a reworded clause fails the rows that read it.
 */
function reactionTiming(): string {
  const [clause, ...others] = REACTION_SETTINGS.map((setting) => nextLaunchClause(setting, 'own'))
  if (others.some((other) => other !== clause)) throw new Error(`the reaction keys' own clauses differ: ${[clause, ...others].join(' | ')}`)
  const timing = /^takes effect at its (.+), instance kept$/.exec(clause)?.[1]
  if (timing === undefined || !/^next launch or the next server start, /.test(timing)) {
    throw new Error(`nextLaunchClause renders no next-launch-or-server-start timing for the reaction keys: ${clause}`)
  }
  return timing
}

/** `reactionTiming` up to its first comma: "next launch or the next server start". */
function reactionTimingCore(): string {
  return reactionTiming().split(', ')[0]
}

/** Both reaction keys named (`… and …` or `… or …`), then `timing`, in one sentence (no `.` or `;` between). */
function reactionKeysTiming(timing: string): RegExp {
  const [queued, delivered] = REACTION_SETTINGS.map((setting) => escapeRegExp(code(setting)))
  return new RegExp(`${queued} (?:and|or) ${delivered}[^.;]*?${escapeRegExp(timing)}`, 'i')
}

/** The prompt keys: the next-launch settings whose change, own or inherited, takes effect at the next launch only. */
const PROMPT_SETTINGS = ['append_system_prompt_file', 'system_prompt_mode'] as const satisfies readonly NextLaunchSetting[]

/** The next-launch settings the pages' timing scans read, in `NEXT_LAUNCH_SETTINGS` order: the prompt keys, then the reaction keys. */
const TIMED_SETTINGS = [...PROMPT_SETTINGS, ...REACTION_SETTINGS] as const

/**
 * The prompt keys' timing as the pages word it, from their own-line clause
 * (`nextLaunchClause`): "next launch". Throws when the keys' clauses differ,
 * the clause has another shape, or its timing names a server start, so a
 * reworded clause fails the rows that read it.
 */
function promptTiming(): string {
  const [clause, ...others] = PROMPT_SETTINGS.map((setting) => nextLaunchClause(setting, 'own'))
  if (others.some((other) => other !== clause)) throw new Error(`the prompt keys' own clauses differ: ${[clause, ...others].join(' | ')}`)
  const timing = /^takes effect at its (.+?), instance kept\b/.exec(clause)?.[1]
  if (timing === undefined || /server start/.test(timing)) {
    throw new Error(`nextLaunchClause renders no next-launch-only timing for the prompt keys: ${clause}`)
  }
  return timing
}

/**
 * Both prompt keys named (`… and …` or `… or …`), then `promptTiming`, in one
 * sentence (no `.` or `;` between), not followed by the reaction keys' "or
 * the next server start".
 */
function promptKeysTiming(): RegExp {
  const [file, mode] = PROMPT_SETTINGS.map((setting) => escapeRegExp(code(setting)))
  return new RegExp(`${file} (?:and|or) ${mode}[^.;]*?\\b${escapeRegExp(promptTiming())}\\b(?! or the next server start)`, 'i')
}

/**
 * The reference's key tables: each heading with the keys its table must list,
 * one code span per row in the first column, built from the loader's exported
 * key sets: the persona-entry keys (the `dm`
 * sub-keys written `dm.<key>`, the `invited` sub-keys `invited.<key>` alike)
 * and the channel-entry keys, each a `###` under
 * `## Personas (config.json)` in `CONFIGURATION_DOC`; and the
 * top-level keys but `personas` (`allow_invited_channels`
 * among them), the `## Server-wide settings` table of `SERVER_SETTINGS_DOC`.
 */
const KEY_TABLES: [heading: string, keys: readonly string[]][] = [
  ['Persona fields', PERSONA_ENTRY_KEYS.flatMap((key) => {
    if (key === 'dm') return PERSONA_DM_KEYS.map((sub) => `dm.${sub}`)
    return [key]
  })],
  ['Channel entries', CHANNEL_ENTRY_KEYS],
  ['Server-wide settings', PERSONA_TOP_LEVEL_KEYS.filter((key) => key !== 'personas')],
]

/** The setup wizard: its skill name, its skill file and the heading of its credentials command. */
const WIZARD_NAME = 'setup-slack-channel-bots'
const WIZARD_FILE = `skills/${WIZARD_NAME}/SKILL.md`
const WIZARD_CREDENTIALS_HEADING = 'Credentials command'
/** The script the wizard's credentials command runs (`claude-slack-channel-bots credentials`), shipped in the package. */
const CREDENTIALS_SCRIPT = 'scripts/write-credentials.sh'

/** Parsed Markdown links/images, including references; code is excluded by the parser. Split destinations after parsing titles, angle delimiters and balanced/escaped parentheses. */
function markdownLinks(text: string): { target: string; path: string; anchor: string }[] {
  // render()'s href/src metadata retains Markdown escapes and entities. html()
  // resolves both and URI-escapes attribute delimiters; only & needs HTML decoding.
  // Disable raw HTML so only the renderer can emit these exact link/image tags.
  const html = Bun.markdown.html(text, { noHtmlBlocks: true, noHtmlSpans: true })
  const decode = (value: string) => value.replace(/(?:%[\da-f]{2})+/gi, encoded => {
    try { return decodeURIComponent(encoded) } catch { return encoded }
  })
  return [...html.matchAll(/<(?:a href|img src)="([^"]*)"/g)].map(([, attribute]) => {
    const target = attribute.replaceAll('&amp;', '&')
    const hash = target.indexOf('#')
    return hash < 0
      ? { target, path: decode(target), anchor: '' }
      : { target, path: decode(target.slice(0, hash)), anchor: decode(target.slice(hash + 1)) }
  })
}

describe('README.md', () => {
  const readme = readRepoFile('README.md')
  const configuration = readRepoFile(CONFIGURATION_DOC)
  const reloadDoc = readRepoFile(RELOAD_DOC)

  /**
   * the README's modify-semantics table, "What a
   * confirmation applies" in the Reload section. Each expected row is found by
   * the setting names in its Change cell (or a keyword where it names none),
   * and pinned by its Live session cell and whether its Once confirmed cell
   * carries `DESTRUCTIVE:`. Wording is not pinned.
   * removal and destructive rows read "Retired: never resumed". As
   * amended by the switch's row and the recorded row, each
   * "Kept", and the server-wide row naming the switch as its exception; the
   * new rows are self-checked on edited copies.
   */
  describe('What a confirmation applies (rows)', () => {
    const reload = markdownSection(reloadDoc, '# Reload')
    const table = firstTable(markdownSection(reload, '## What a confirmation applies'))

    type Row = { change: string; confirmed: string; session: string }
    const rows: Row[] = table.rows.map(([change, confirmed, session]) => ({ change, confirmed, session }))

    /** The table's rows in `text` (the README, or an edited copy of it). */
    const rowsOf = (text: string): Row[] =>
      firstTable(markdownSection(markdownSection(text, '# Reload'), '## What a confirmation applies')).rows.map(([change, confirmed, session]) => ({ change, confirmed, session }))

    /** How the README row of a change is found, and the effect it must state. */
    type Expected = { label: string; find: (row: Row) => boolean; session: string; destructive: boolean }

    /** `expected`'s problems over `all`: not exactly one row, or the row's Live session or `DESTRUCTIVE:` not as expected. */
    function rowProblems(all: readonly Row[], expected: Expected): string[] {
      const matches = all.filter(expected.find)
      if (matches.length !== 1) return [`${matches.length} rows, expected 1`]
      const [row] = matches
      return [
        ...(row.session === expected.session ? [] : [`Live session "${row.session}", expected "${expected.session}"`]),
        ...(row.confirmed.includes(DESTRUCTIVE_PREFIX) === expected.destructive ? [] : [`${DESTRUCTIVE_PREFIX} ${expected.destructive ? 'missing' : 'present'}`]),
      ]
    }

    const naming = (...settings: readonly string[]) => (row: Row) =>
      settings.every((s) => codeSpans(row.change).includes(s))

    /** Next-launch settings keep the instance; reactions also take effect at server start. */
    const NEXT_LAUNCH_SESSION: Record<NextLaunchSetting, string> = {
      claude_config_dir: 'Kept until the next launch',
      codex_home: 'Kept until the next launch',
      agent: 'Kept until the next launch',
      model: 'Kept until the next launch',
      effort: 'Kept until the next launch',
      append_system_prompt_file: 'Kept',
      system_prompt_mode: 'Kept',
      queued_ack_reaction: 'Kept',
      ack_reaction: 'Kept',
      agent_delivery: 'Kept until the next launch',
      busy_send_timing: 'Kept until the next launch',
    }

    /**
     * A removal or a destructive modify retires the persona: its session is
     * stopped and never resumed.
     */
    const RETIRED_SESSION = 'Retired: never resumed'

    /** The server-wide row: a server-wide setting, found by "server-wide" in its Change cell. */
    const SERVER_WIDE_ROW: Expected = {
      label: 'a server-wide setting',
      find: (row) => /server-wide/i.test(row.change),
      session: 'Not affected',
      destructive: false,
    }

    /** The switch's row, found by the switch named in its Change cell. */
    const SWITCH_ROW: Expected = { label: `the switch ${MODE_SWITCH_SETTING}`, find: naming(MODE_SWITCH_SETTING), session: 'Kept', destructive: false }

    /** Shared review also covers same-value assignments, with no ordinary in-place diff. */
    const SHARED_REVIEW_ROW: Expected = { label: 'reviewed channel assignments', find: naming('channels'), session: 'Kept', destructive: false }

    const agentSwitchRow = (row: Row) => naming('agent')(row) && /switch/i.test(row.change)
    const AGENT_ROW: Expected = { label: 'agent declaration', find: row => naming('agent')(row) && !agentSwitchRow(row), session: 'Kept', destructive: false }
    const AGENT_DELIVERY_ROW: Expected = { label: 'agent_delivery declaration', find: naming('agent_delivery'), session: NEXT_LAUNCH_SESSION.agent_delivery, destructive: false }

    /**
     * One entry per change kind and shared review the plan classifies,
     * the settings expanded from the plan's exported classes. A new kind in the
     * plan fails the typecheck here until it has a README row; a new setting in
     * a class needs its name in that class's row. The plan reports the
     * switch (`MODE_SWITCH_SETTING`) among the server-wide settings, so the
     * switch's row is a second `settings` entry, found by the switch named in
     * its Change cell; the server-wide row names the switch only in its Once
     * confirmed cell, as its exception, so each finder matches one row.
     */
    const EXPECTED: Record<
      Exclude<keyof ValidChangePlan, 'valid' | 'noEffectiveChange' | 'unchanged'>,
      Expected[]
    > = {
      sharedReview: [SHARED_REVIEW_ROW],
      // Informational refusals share this setting's row, including a no-op;
      // removal/destructive/addition rows still own their identity effects.
      refused: [AGENT_DELIVERY_ROW],
      inPlace: [
        { label: IN_PLACE_SETTINGS.filter(s => s !== 'stop_hook_bootstrap').join(', '), find: naming(...IN_PLACE_SETTINGS.filter(s => s !== 'stop_hook_bootstrap')), session: 'Kept', destructive: false },
        { label: 'stop_hook_bootstrap', find: naming('stop_hook_bootstrap'), session: 'Kept', destructive: false },
        AGENT_ROW,
        AGENT_DELIVERY_ROW,
      ],
      credentials: [
        {
          label: 'credentials file content, same path',
          find: (row) => /credentials file/i.test(row.change) && /same path/i.test(row.change),
          session: 'Kept',
          destructive: false,
        },
      ],
      nextLaunch: NEXT_LAUNCH_SETTINGS.map((setting) => ({
        label: setting,
        find: setting === 'agent' ? agentSwitchRow : naming(setting),
        session: NEXT_LAUNCH_SESSION[setting],
        destructive: false,
      })),
      removed: [
        {
          label: 'a persona is removed',
          find: (row) => /\bremoved\b/i.test(row.change) && codeSpans(row.change).length === 0,
          session: RETIRED_SESSION,
          destructive: true,
        },
      ],
      destructive: DESTRUCTIVE_SETTINGS.map((setting) => ({
        label: setting,
        find: naming(setting),
        session: RETIRED_SESSION,
        destructive: true,
      })),
      settings: [SERVER_WIDE_ROW, SWITCH_ROW],
      added: [
        {
          label: 'a persona is added',
          find: (row) => /\badded\b/i.test(row.change) && codeSpans(row.change).length === 0,
          session: 'New session when supported; none while refused',
          destructive: false,
        },
      ],
    }

    test('the table sits in the Reload section with the Change | Once confirmed | Live session columns', () => {
      expect(reload).not.toBe('')
      expect(table.header).toEqual(['Change', 'Once confirmed', 'Live session'])
      for (const row of table.rows) expect(row).toHaveLength(3)
    })

    test.each(Object.values(EXPECTED).flat().map((e) => [e.label, e] as const))(
      'row for %s: exactly one row, with its Live session effect and DESTRUCTIVE: only if destructive',
      (_label, expected) => {
        expect(rowProblems(rows, expected)).toEqual([])
      },
    )

    test('the server-wide row names a real top-level setting, such as port', () => {
      const row = rows.find(SERVER_WIDE_ROW.find)
      if (!row) throw new Error('no server-wide row in the table')
      const named = codeSpans(row.change)
      expect(named).toContain('port')
      for (const setting of named) expect(PERSONA_TOP_LEVEL_KEYS).toContain(setting)
    })

    /** The server-wide row's problems in `all`: its Once confirmed cell keeps the next server start and names the switch as its exception. */
    function serverWideExceptionProblems(all: readonly Row[]): string[] {
      const row = all.find(SERVER_WIDE_ROW.find)
      if (row === undefined) return ['no server-wide row']
      return [
        ...(/\bnext server start\b/.test(row.confirmed) ? [] : ['Once confirmed names no next server start']),
        ...(codeSpans(row.confirmed).includes(MODE_SWITCH_SETTING) ? [] : [`Once confirmed names no \`${MODE_SWITCH_SETTING}\``]),
        ...(codeSpans(row.confirmed).includes('stop_hook_bootstrap') ? [] : ['Once confirmed names no `stop_hook_bootstrap`']),
        ...(/apply in place at once/i.test(row.confirmed) ? [] : ['Once confirmed names no immediate application']),
      ]
    }

    test(`the server-wide row keeps "next server start" and names \`${MODE_SWITCH_SETTING}\` as its exception in its Once confirmed cell`, () => {
      expect(serverWideExceptionProblems(rows)).toEqual([])
    })

    /**
     * The reaction keys' timing in `all`: their one row's Once confirmed cell
     * names both halves of `reactionTimingCore` (the next launch, the next
     * server start), and the server-wide (server-start) row names neither key
     * in any cell.
     */
    function reactionTimingProblems(all: readonly Row[]): string[] {
      const halves = reactionTimingCore().split(' or the ')
      if (halves.length !== 2) throw new Error(`the reaction keys' timing "${reactionTimingCore()}" is not "<one> or the <other>"`)
      const reaction = all.filter(naming(...REACTION_SETTINGS))
      const serverWide = all.find(SERVER_WIDE_ROW.find)
      return [
        ...(reaction.length !== 1
          ? [`${reaction.length} rows name ${REACTION_SETTINGS.join(' and ')}, expected 1`]
          : halves.flatMap((half) => (new RegExp(`\\b${escapeRegExp(half)}\\b`).test(reaction[0].confirmed) ? [] : [`the reaction row names no ${half}`]))),
        ...(serverWide === undefined
          ? ['no server-wide row']
          : REACTION_SETTINGS.filter((s) => [serverWide.change, serverWide.confirmed].some((cell) => codeSpans(cell).includes(s))).map((s) => `the server-wide row names \`${s}\``)),
      ]
    }

    test(`the ${REACTION_SETTINGS.join(' and ')} row takes effect at the next launch or the next server start, and the server-wide row names neither key`, () => {
      expect(reactionTimingProblems(rows)).toEqual([])
    })

    /**
     * The prompt keys' timing in `all`: their one row's Once confirmed cell
     * names the next launch and no server start; the server-wide
     * (server-start) row names neither key in its Change cell, its Once
     * confirmed cell has a sentence naming both keys that says they act
     * through each inheriting persona, and each sentence there naming one
     * says so, with no server start.
     */
    function promptTimingProblems(all: readonly Row[]): string[] {
      const prompt = all.filter(naming(...PROMPT_SETTINGS))
      const serverWide = all.find(SERVER_WIDE_ROW.find)
      const namesPromptKey = (setting: string) => (sentence: string) => codeSpans(sentence).includes(setting)
      const throughInheritors = (sentence: string) => /\bthrough each inheriting persona\b/.test(sentence)
      return [
        ...(prompt.length !== 1
          ? [`${prompt.length} rows name ${PROMPT_SETTINGS.join(' and ')}, expected 1`]
          : [
              ...(new RegExp(`\\b${escapeRegExp(promptTiming())}\\b`).test(prompt[0].confirmed) ? [] : [`the prompt row names no ${promptTiming()}`]),
              ...(/\bserver start\b/.test(prompt[0].confirmed) ? ['the prompt row names a server start'] : []),
            ]),
        ...(serverWide === undefined
          ? ['no server-wide row']
          : [
              ...PROMPT_SETTINGS.flatMap((s) => [
                ...(codeSpans(serverWide.change).includes(s) ? [`the server-wide row's Change cell names \`${s}\``] : []),
                ...(sentencesOf(serverWide.confirmed)
                  .filter(namesPromptKey(s))
                  .some((sentence) => !throughInheritors(sentence) || /\bserver start\b/.test(sentence))
                  ? [`the server-wide row gives \`${s}\` a timing other than through each inheriting persona`]
                  : []),
              ]),
              ...(sentencesOf(serverWide.confirmed).some((sentence) => PROMPT_SETTINGS.every((s) => namesPromptKey(s)(sentence)) && throughInheritors(sentence))
                ? []
                : ['the server-wide row has no Once confirmed sentence giving both prompt keys through each inheriting persona']),
            ]),
      ]
    }

    test(`the ${PROMPT_SETTINGS.join(' and ')} row takes effect at the next launch only, and the server-wide row gives neither key a server start`, () => {
      expect(promptTimingProblems(rows)).toEqual([])
    })

    /**
     * Self-checks on edited copies of the reload guide: the switch and shared
     * review rows each fail when removed, duplicated, given a different live
     * session effect or marked `DESTRUCTIVE:`. Each server-wide exception
     * obligation also fails independently when cut from its row.
     */
    describe('self-checks, on edited copies', () => {
      const NEW_ROWS: ReadonlyArray<readonly [label: string, expected: () => Expected]> = [
        [SWITCH_ROW.label, () => SWITCH_ROW],
        [SHARED_REVIEW_ROW.label, () => SHARED_REVIEW_ROW],
        [AGENT_ROW.label, () => AGENT_ROW],
        [AGENT_DELIVERY_ROW.label, () => AGENT_DELIVERY_ROW],
        ...PERSONA_OWN_SETTING_KEYS.map(label => [label, () => {
          const matches = EXPECTED.nextLaunch.filter(row => row.label === label)
          expect(matches).toHaveLength(1)
          return matches[0]!
        }] as const),
      ]

      /** `text` with `edit` applied to the raw line of the one table row `expected` finds; an edit to '' removes the line. */
      function withRowEdited(text: string, expected: Expected, edit: (line: string) => string): string {
        const lines = text.split('\n')
        const range = sectionRange(text, '## What a confirmation applies')
        if (range === undefined) throw new Error(`${RELOAD_DOC} has no heading "## What a confirmation applies"`)
        const at = lines.flatMap((line, i) => {
          if (i <= range.start || i >= range.end || !line.startsWith('| ')) return []
          const [change, confirmed, session] = tableCells(line)
          return expected.find({ change, confirmed, session }) ? [i] : []
        })
        if (at.length !== 1) throw new Error(`${at.length} ${RELOAD_DOC} lines hold the row for ${expected.label}`)
        const replaced = edit(lines[at[0]])
        return [...lines.slice(0, at[0]), ...(replaced === '' ? [] : replaced.split('\n')), ...lines.slice(at[0] + 1)].join('\n')
      }

      const EDITS: readonly [how: string, edit: (line: string) => string][] = [
        ['removed', () => ''],
        ['duplicated', (line) => `${line}\n${line}`],
        ['with its Live session changed', (line) => line.replace(/\| Kept(?: until the next launch)? \|$/, '| Not affected |')],
        [`with ${DESTRUCTIVE_PREFIX} in its Once confirmed cell`, (line) => line.replace(/^(\|[^|]+\| )/, `$1Previewed ${DESTRUCTIVE_PREFIX} `)],
      ]

      test.each(NEW_ROWS.flatMap(([label, expected]) => EDITS.map(([how, edit]) => [label, how, expected, edit] as const)))(
        'the row for %s, %s, fails its case',
        (_label, _how, getExpected, edit) => {
          const expected = getExpected()
          const edited = withRowEdited(reloadDoc, expected, edit)
          expect(edited).not.toBe(reloadDoc)
          expect(rowProblems(rowsOf(edited), expected)).not.toEqual([])
        },
      )

      test.each([
        [`\`${MODE_SWITCH_SETTING}\``, (line: string) => line.replaceAll(`\`${MODE_SWITCH_SETTING}\``, 'the switch'), `Once confirmed names no \`${MODE_SWITCH_SETTING}\``],
        ['"next server start"', (line: string) => line.replaceAll('next server start', 'next start'), 'Once confirmed names no next server start'],
        ['`stop_hook_bootstrap`', (line: string) => line.replaceAll('`stop_hook_bootstrap`', 'the reminder setting'), 'Once confirmed names no `stop_hook_bootstrap`'],
        ['"apply in place at once"', (line: string) => line.replaceAll('apply in place at once', 'apply later'), 'Once confirmed names no immediate application'],
      ] as const)('the server-wide row with %s cut fails the exception case on that leg alone', (_cut, edit, problem) => {
        const edited = withRowEdited(reloadDoc, SERVER_WIDE_ROW, edit)
        expect(edited).not.toBe(reloadDoc)
        expect(serverWideExceptionProblems(rowsOf(edited))).toEqual([problem])
      })

      /** The prompt and reaction keys' expected rows (one table row serves each pair). */
      const REACTION_ROWS = EXPECTED.nextLaunch.filter((e) => (REACTION_SETTINGS as readonly string[]).includes(e.label))
      const PROMPT_ROWS = EXPECTED.nextLaunch.filter((e) => (PROMPT_SETTINGS as readonly string[]).includes(e.label))

      test.each([...PROMPT_ROWS, ...REACTION_ROWS].flatMap((expected) => [
        ...EDITS,
        [`with its Live session "${NEXT_LAUNCH_SESSION.claude_config_dir}"`, (line: string) => line.replace(/\| Kept \|$/, `| ${NEXT_LAUNCH_SESSION.claude_config_dir} |`)] as const,
      ].map(([how, edit]) => [expected.label, how, expected, edit] as const)))(
        'the row for %s, %s, fails its case',
        (_label, _how, expected, edit) => {
          const edited = withRowEdited(reloadDoc, expected, edit)
          expect(edited).not.toBe(reloadDoc)
          expect(rowProblems(rowsOf(edited), expected)).not.toEqual([])
        },
      )

      const [firstReaction, secondReaction] = REACTION_SETTINGS
      test.each([
        ['the reaction row with its next launch dropped', REACTION_ROWS[0], (line: string) => line.replaceAll('next launch', 'next server start'), ['the reaction row names no next launch']],
        ['the reaction row with its next server start dropped', REACTION_ROWS[0], (line: string) => line.replaceAll('next server start', 'next restart'), ['the reaction row names no next server start']],
        [`the server-wide row naming \`${firstReaction}\` in its Change cell`, SERVER_WIDE_ROW, (line: string) => line.replace(/^\| ([^|]*?) \|/, `| $1, or \`${firstReaction}\` |`), [`the server-wide row names \`${firstReaction}\``]],
        [
          'the server-wide row naming both reaction keys in its Once confirmed cell',
          SERVER_WIDE_ROW,
          (line: string) => line.replace(/^(\|[^|]+\| )/, `$1\`${firstReaction}\` and \`${secondReaction}\` too. `),
          [`the server-wide row names \`${firstReaction}\``, `the server-wide row names \`${secondReaction}\``],
        ],
      ] as const)('%s fails the reaction-timing case', (_how, expected, edit, problems) => {
        const edited = withRowEdited(reloadDoc, expected, edit)
        expect(edited).not.toBe(reloadDoc)
        expect(reactionTimingProblems(rowsOf(edited))).toEqual([...problems])
      })

      const [promptFile, promptMode] = PROMPT_SETTINGS
      test.each([
        ['the prompt row with its next launch dropped', PROMPT_ROWS[0], (line: string) => line.replaceAll('next launch', 'next start'), ['the prompt row names no next launch']],
        ['the prompt row given the next server start too', PROMPT_ROWS[0], (line: string) => line.replace('next launch', 'next launch or the next server start'), ['the prompt row names a server start']],
        [`the server-wide row naming \`${promptFile}\` in its Change cell`, SERVER_WIDE_ROW, (line: string) => line.replace(/^\| ([^|]*?) \|/, `| $1, or \`${promptFile}\` |`), [`the server-wide row's Change cell names \`${promptFile}\``]],
        [
          'the server-wide row giving both prompt keys the next server start in its Once confirmed cell',
          SERVER_WIDE_ROW,
          (line: string) => line.replace(/^(\|[^|]+\| )/, `$1\`${promptFile}\` and \`${promptMode}\` take effect at the next server start. `),
          [`the server-wide row gives \`${promptFile}\` a timing other than through each inheriting persona`, `the server-wide row gives \`${promptMode}\` a timing other than through each inheriting persona`],
        ],
        [
          'the server-wide row with the prompt keys no longer acting through each inheriting persona',
          SERVER_WIDE_ROW,
          (line: string) => line.replace('act through each inheriting persona instead', 'wait for the next server start too'),
          [
            `the server-wide row gives \`${promptFile}\` a timing other than through each inheriting persona`,
            `the server-wide row gives \`${promptMode}\` a timing other than through each inheriting persona`,
            'the server-wide row has no Once confirmed sentence giving both prompt keys through each inheriting persona',
          ],
        ],
        [
          'the server-wide row with its through-each-inheriting-persona sentence removed',
          SERVER_WIDE_ROW,
          (line: string) => line.replace(/ [^.|]*\bthrough each inheriting persona\b[^.|]*\./, ''),
          ['the server-wide row has no Once confirmed sentence giving both prompt keys through each inheriting persona'],
        ],
      ] as const)('%s fails the prompt-timing case', (_how, expected, edit, problems) => {
        const edited = withRowEdited(reloadDoc, expected, edit)
        expect(edited).not.toBe(reloadDoc)
        expect(promptTimingProblems(rowsOf(edited))).toEqual([...problems])
      })
    })
  })

  /**
   * the README persona reference. Its
   * key tables list exactly the keys the loader accepts, and each of its two
   * complete examples (declarative mode under `### Example` in the persona
   * reference, fungible mode under `## Example in fungible mode` in
   * `CHANNEL_MODES_DOC`) loads through the server's loader
   * and is complete for its own mode.
   */
  describe('persona configuration reference', () => {
    /** The section holding the `heading` key table: the server-wide table in `SERVER_SETTINGS_DOC`, the others in the persona reference. */
    const keyTableSection = (heading: string): string =>
      heading === 'Server-wide settings'
        ? requiredSection(readRepoFile(SERVER_SETTINGS_DOC), `## ${heading}`, SERVER_SETTINGS_DOC)
        : requiredSection(personasSection(configuration), `### ${heading}`, IN_PERSONAS)

    test.each(KEY_TABLES)('the "%s" table lists exactly the loader\'s keys, one code span per row', (heading, keys) => {
      const table = firstTable(keyTableSection(heading))
      expect(table.header[0]).toBe('Field')
      const firstCells = table.rows.map(([cell]) => cell)
      expect(firstCells.filter((cell) => !/^`[^`]+`$/.test(cell))).toEqual([])
      expect(firstCells.map((cell) => cell.slice(1, -1)).sort()).toEqual([...keys].sort())
    })

    /**
     * Each complete example, written byte for byte into a temp dir and loaded
     * through the server's loader (default loader options, temp home). The
     * loader reads no credentials file (
     * in each channel mode), so none is written.
     */
    describe('complete examples through the real loader', () => {
      let dir: string

      beforeEach(() => {
        dir = realpathSync(mkdtempSync(join(tmpdir(), 'shipped-docs-')))
      })

      afterEach(() => {
        rmSync(dir, { recursive: true, force: true })
      })

      type RawPersona = Record<string, unknown> & { dm?: Record<string, unknown>; invited?: Record<string, unknown> }
      type Example = { raw: { personas: RawPersona[] } & Record<string, unknown>; home: string; config: PersonaConfig }

      /**
       * Write the complete example under `heading` as
       * `<dir>/state/config.json` and load it with `<dir>/home` as the home.
       * Returns its parsed value, the home and the loaded config. The example,
       * the config and any load error are leak-checked; a load error is
       * rethrown with its message.
       */
      function loadExample(heading: string = EXAMPLE_HEADING, edit: (text: string) => string = text => text): Example {
        const text = edit(completeExample(configuration, heading))
        assertNoLeak(text, 'example')
        let raw: Example['raw']
        try {
          raw = JSON.parse(text)
        } catch {
          throw new Error(`the "${heading}" json block is not strict JSON`)
        }
        if (!Array.isArray(raw.personas)) throw new Error(`the "${heading}" json block has no personas array`)
        const home = join(dir, 'home')
        const state = join(dir, 'state')
        mkdirSync(home)
        mkdirSync(state)
        const configPath = join(state, 'config.json')
        writeFileSync(configPath, text)
        let config: PersonaConfig
        try {
          config = loadPersonaConfig(configPath, home)
        } catch (error) {
          assertNoLeak(error, 'load error')
          throw new Error(`the complete example under "${heading}" does not load: ${error instanceof Error ? error.message : String(error)}`)
        }
        assertNoLeak(config, 'loaded config')
        return { raw, home, config }
      }

      const EXAMPLE_HEADINGS = [README_EXAMPLE_HEADING, EXAMPLE_HEADING, OPEN_MODE_EXAMPLE_HEADING]

      /** A successful parse can contain refusals, so completeness checks both representations. */
      function bridgeExampleProblems(raw: Example['raw'], config: PersonaConfig): number[] {
        return raw.personas.flatMap((p, i) => SUPPORTED_AGENTS.some(agent => agent === p.agent) && isSupportedPersona(config.personas[i]!) ? [] : [i])
      }

      test.each(EXAMPLE_HEADINGS)('every Bot in complete example "%s" explicitly declares a supported Agent', heading => {
        const { raw, config } = loadExample(heading)
        expect(bridgeExampleProblems(raw, config)).toEqual([])
        expect(raw.personas.map(p => p.agent)).toEqual(config.personas.map(p => p.agent))
        // A declaration only on the first Bot must not satisfy completeness.
        for (let i = 0; i < raw.personas.length; i++) {
          const edited = structuredClone(raw)
          delete edited.personas[i]!.agent
          expect(bridgeExampleProblems(edited, config)).toContain(i)
        }
      })

      test.each(EXAMPLE_HEADINGS.flatMap(heading => ['missing', 'unsupported'].map(kind => ({ heading, kind }))))('a planted $kind Agent makes example "$heading" incomplete even though loading succeeds', ({ heading, kind }) => {
        const { raw, config } = loadExample(heading, text => {
          const raw = JSON.parse(text)
          if (kind === 'missing') delete raw.personas[raw.personas.length - 1].agent
          else raw.personas[raw.personas.length - 1].agent = 'unknown'
          return JSON.stringify(raw)
        })
        const index = raw.personas.length - 1
        expect(config.personas[index]!.agentStatus).toBe('refused')
        expect(bridgeExampleProblems(raw, config)).toContain(index)
      })

      test.each(EXAMPLE_HEADINGS.flatMap(heading => [false, true].map(explicit => ({ heading, explicit }))))('a planted Codex Bot in "$heading" is complete (own folder=$explicit)', ({ heading, explicit }) => {
        const { raw, config, home } = loadExample(heading, text => {
          const raw = JSON.parse(text)
          const bot = raw.personas[raw.personas.length - 1]
          bot.agent = CODEX_PROFILE.agent
          delete bot.agent_delivery
          delete bot.busy_send_timing
          delete bot.claude_config_dir
          if (explicit) bot.codex_home = '~/codex-account'
          else delete bot.codex_home
          return JSON.stringify(raw)
        })
        expect(bridgeExampleProblems(raw, config)).toEqual([])
        expect(config.personas.every(isSupportedPersona)).toBe(true)
        expect(config.personas.at(-1)!.codex_home).toBe(explicit ? join(home, 'codex-account') : undefined)
        expect(config.personas.at(-1)!.claude_config_dir).toBeUndefined()
        expect(pathsOutside(config)).toEqual([])
      })

      // The downgrade target's schema is the frozen 0.19.5 loader under
      // tests/fixtures/release-0.19.5, whose bytes release-0195-compat.test.ts
      // pins by hash. Nothing here reads git tags or history.
      /** The per-Bot keys phase 2's 0.19.5 clause must remove: each key this release accepts on a Bot entry that 0.19.5 lacks, `agent` aside. */
      const KEYS_0195_LACKS: readonly string[] = PERSONA_ENTRY_KEYS
        .filter(key => key !== 'agent' && !(release0195.PERSONA_ENTRY_KEYS as readonly string[]).includes(key))

      /** `raw` after the 0.19.5 clause: every Codex Bot's whole entry gone, then `agent` and `keys` gone from every remaining Bot; all else kept. */
      function applyDowngradeTo0195(raw: Example['raw'], keys: readonly string[]): Example['raw'] {
        const removed = new Set(['agent', ...keys])
        const changed = structuredClone(raw)
        changed.personas = changed.personas.filter(persona => persona.agent !== CODEX_PROFILE.agent)
        for (const persona of changed.personas) for (const key of removed) delete persona[key]
        // Every remaining Bot and every other field survives, including top-level settings.
        expect(changed).toEqual({ ...raw, personas: raw.personas.filter(persona => persona.agent !== CODEX_PROFILE.agent).map(persona =>
          Object.fromEntries(Object.entries(persona).filter(([key]) => !removed.has(key)))) })
        return changed
      }

      /** `raw` loaded by the frozen 0.19.5 loader with `home` and an empty environment; the input, the result and any rejection are leak-checked. */
      function loadUnder0195(raw: Example['raw'], home: string, source: string): release0195.PersonaConfig {
        let config: release0195.PersonaConfig
        try {
          config = release0195.parsePersonaConfigBytes(JSON.stringify(raw), source, join(dir, 'state'), { home, env: {} })
        } catch (error) {
          assertNoLeak([raw, error])
          throw error
        }
        assertNoLeak([raw, config])
        return config
      }

      test.each(EXAMPLE_HEADINGS)('phase 2 0.19.5 clause turns the complete example under "%s" into a file the frozen 0.19.5 loader serves, while this release holds each Bot', heading => {
        const { raw, home } = loadExample(heading)
        const before = structuredClone(raw)
        const clause = downgradeTo0195Clause(operatorText(RUNBOOK_DOC))
        // The clause names exactly the per-Bot keys 0.19.5 lacks, `codex_home` among them.
        expect(KEYS_0195_LACKS).toContain('codex_home')
        expect([...clause.keys].sort()).toEqual([...KEYS_0195_LACKS].sort())
        const changed = applyDowngradeTo0195(raw, clause.keys)
        expect(raw).toEqual(before)
        expect(changed.personas.length).toBeGreaterThan(0)
        const config = loadUnder0195(changed, home, `documented 0.19.5 downgrade of "${heading}"`)
        // Nothing else needs removing: 0.19.5 serves every remaining Bot, with its delivery kept.
        expect(config.personas.map(release0195.isSupportedPersona)).toEqual(changed.personas.map(() => true))
        expect(config.personas.map(persona => (persona as { agent_delivery?: unknown }).agent_delivery)).toEqual(changed.personas.map(persona => persona.agent_delivery))
        // Confirmed on the running current release, the edit loads and holds every Bot for its missing agent until 0.19.5 runs.
        const here = parsePersonaConfigBytes(JSON.stringify(changed), `documented 0.19.5 downgrade of "${heading}" on this release`, join(dir, 'state'), { home, env: {} })
        assertNoLeak([changed, here])
        expect(here.personas.map(isSupportedPersona)).toEqual(changed.personas.map(() => false))
      })

      test('phase 2 gives the 0.19.5 clause, then one pointer that leaves the delivery/timing removal and older precautions to 0.19.4 or earlier', () => {
        const text = operatorText(RUNBOOK_DOC)
        const clause = downgradeTo0195Clause(text)
        expect(clause.codexBots).toMatch(/\bremove every Codex Bot entirely\b/i)
        expect(clause.keysInstruction).toMatch(/\bkeep(?:ing)?\b[^.]*\btop-level\b/i)
        expect(clause.verify).toMatch(/\bconfirm\b/i)
        expect(clause.pointer).toMatch(/\b0\.19\.5\b/)
        const sentences = downgradeStepSentences(text, 2)
        const pointerAt = sentences.indexOf(clause.pointer)
        for (const part of Object.keys(DOWNGRADE_0195_PARTS) as DowngradeTo0195Part[]) {
          if (part !== 'pointer') expect([part, sentences.indexOf(clause[part]) < pointerAt]).toEqual([part, true])
        }
        // Before the older-target pointer, only the published 0.20.0 and 0.19.5 branches are admitted.
        expect(sentences.slice(0, pointerAt).flatMap(sentence => sentence.match(/\b\d+\.\d+\.\d+\b/g) ?? []).filter(version => !['0.20.0', '0.19.5'].includes(version))).toEqual([])
        // The existing delivery/timing removal and the target-release precautions come after it, for 0.19.4 or earlier only.
        expect(sentences.findIndex(sentence => sentence.includes(downgradeRemovalInstruction(text)))).toBeGreaterThan(pointerAt)
        const older = sentences.flatMap((sentence, i) => /\bthe target release\b|\bReleases 0\.19\.2 and earlier\b|\bthe 0\.19\.4 bridge\b/i.test(sentence) ? [i] : [])
        expect(older.length).toBeGreaterThan(0)
        expect(older.filter(i => i < pointerAt)).toEqual([])
        expect(downgradeStep(2)(text)).toMatch(/If the target release does not support `model` and `effort`, remove them from every persona that sets them/i)
      })

      test('mutation: keeping `agent`, or any key the complete example sets that 0.19.5 lacks, makes the frozen 0.19.5 loader reject the documented edit', () => {
        const { raw, home } = loadExample()
        const remaining = raw.personas.filter(persona => persona.agent !== CODEX_PROFILE.agent)
        // The example needs every step: a Codex Bot to drop and `agent` on every other Bot.
        expect(remaining.length).toBeGreaterThan(0)
        expect(remaining.length).toBeLessThan(raw.personas.length)
        expect(remaining.every(persona => Object.hasOwn(persona, 'agent'))).toBe(true)
        expect(remaining.some(persona => persona.agent_delivery === 'busy_send' && Object.hasOwn(persona, 'busy_send_timing'))).toBe(true)
        expect(() => loadUnder0195(raw, home, 'complete example')).toThrow()
        const clause = downgradeTo0195Clause(operatorText(RUNBOOK_DOC))
        const withAgent = applyDowngradeTo0195(raw, clause.keys)
        withAgent.personas.forEach((persona, i) => { persona.agent = remaining[i]!.agent })
        expect(() => loadUnder0195(withAgent, home, 'downgrade keeping agent')).toThrow('unknown field(s) in the persona entry: "agent"')
        const setKeys = clause.keys.filter(key => remaining.some(persona => Object.hasOwn(persona, key)))
        expect(setKeys.length).toBeGreaterThan(0)
        for (const key of setKeys) {
          expect(() => loadUnder0195(applyDowngradeTo0195(raw, clause.keys.filter(other => other !== key)), home, `downgrade keeping ${key}`))
            .toThrow(`unknown field(s) in the persona entry: "${key}"`)
        }
      })

      /** Complete examples prepare every Bot; ordinary omission is tested in config.test.ts. */
      const unpreparedBots = (personas: RawPersona[], parsed: PersonaConfig) => personas.flatMap((p, i) =>
        isSupportedPersona(parsed.personas[i]!) && (p.agent === CLAUDE_PROFILE.agent
          ? Object.hasOwn(p, 'agent_delivery') && AGENT_DELIVERY_VALUES.includes(p.agent_delivery as (typeof AGENT_DELIVERY_VALUES)[number])
          : p.agent === CODEX_PROFILE.agent && !Object.hasOwn(p, 'agent_delivery') && !Object.hasOwn(p, 'busy_send_timing')) ? [] : [i])

      test.each(EXAMPLE_HEADINGS)('every Bot in complete example "%s" declares Claude delivery and omits Claude-only keys on Codex', heading => {
        const { raw, config } = loadExample(heading)
        expect(unpreparedBots(raw.personas, config)).toEqual([])
        expect(raw.personas.map(p => p.agent_delivery)).toEqual(config.personas.map(p => p.agent_delivery))
        for (let i = 0; i < raw.personas.length; i++) {
          if (raw.personas[i]!.agent === CODEX_PROFILE.agent) {
            for (const [field, value] of [['agent_delivery', 'typed'], ['busy_send_timing', 'next_step'], ['agent_delivery', null], ['busy_send_timing', null]] as const) {
              const edited = structuredClone(raw.personas)
              edited[i]![field] = value
              expect(unpreparedBots(edited, config)).toEqual([i])
              expect(() => parsePersonaConfigBytes(JSON.stringify({ ...raw, personas: edited }), 'mutated Codex example', dir, { home: join(dir, 'home') }))
                .toThrow(`${field} applies only to agent "claude".`)
            }
            continue
          }
          for (const invalid of [undefined, null]) {
            const edited = structuredClone(raw.personas)
            if (invalid === undefined) delete edited[i]!.agent_delivery
            else edited[i]!.agent_delivery = invalid
            // A delivery-specific field is itself invalid on a refused entry.
            // Prove that whole-file rule, then isolate the declaration refusal.
            if (Object.hasOwn(edited[i]!, 'busy_send_timing')) {
              expect(() => parsePersonaConfigBytes(JSON.stringify({ ...raw, personas: edited }), 'mutated example', dir, { home: join(dir, 'home') }))
                .toThrow('busy_send_timing is valid only when agent_delivery is "busy_send".')
              delete edited[i]!.busy_send_timing
            }
            const parsed = parsePersonaConfigBytes(JSON.stringify({ ...raw, personas: edited }), 'mutated example', dir, { home: join(dir, 'home') })
            expect(parsed.personas[i]!.agentStatus).toBe('refused')
            expect(unpreparedBots(edited, parsed)).toEqual([i])
          }
        }
      })

      test.each(EXAMPLE_HEADINGS)('the example under "%s" loads with no error, one resolved persona per entry, in order', (heading) => {
        const { raw, config } = loadExample(heading)
        expect(raw.personas.length).toBeGreaterThanOrEqual(1)
        expect(config.personas.map((p) => p.name)).toEqual(raw.personas.map((p) => p.name as string))
      })

      /** Each resolved path of `config` (every persona's, its Effective prompt file included, and the server's) outside the temp dir. */
      const pathsOutside = (config: PersonaConfig): string[] =>
        [
          ...config.personas.flatMap((p) => [p.credentials_file, p.working_directory, p.claude_config_dir, p.codex_home, p.append_system_prompt_file]),
          ...SERVER_PATH_SETTINGS.map((setting) => config[setting]),
        ].filter((path): path is string => path !== undefined && !path.startsWith(`${dir}/`))

      test.each(EXAMPLE_HEADINGS)('every path in the example under "%s" resolves under the injected temp home or the temp config dir', (heading) => {
        expect(pathsOutside(loadExample(heading).config)).toEqual([])
      })

      test('a planted Codex account outside the injected home fails the path containment check', () => {
        const outside = '/var/tmp/example-codex-account'
        const { config } = loadExample(EXAMPLE_HEADING, text => {
          const raw = JSON.parse(text)
          Object.assign(raw.personas[0], { agent: CODEX_PROFILE.agent, codex_home: outside })
          delete raw.personas[0].claude_config_dir
          delete raw.personas[0].agent_delivery
          delete raw.personas[0].busy_send_timing
          return JSON.stringify(raw)
        })
        expect(pathsOutside(config)).toEqual([outside])
      })

      test.each([
        ['an absolute path outside the temp dir', '/var/tmp/reviewer-prompt.md', '/var/tmp/reviewer-prompt.md'],
        ['a relative path, resolved against the working directory', 'reviewer-prompt.md', resolve('reviewer-prompt.md')],
      ])("self-check: the declarative example with a persona's own append_system_prompt_file set to %s fails the path case", (_how, own, resolved) => {
        const raw = JSON.parse(completeExample(configuration)) as { personas: Record<string, unknown>[] }
        const owners = raw.personas.filter((p) => typeof p.append_system_prompt_file === 'string')
        expect(owners).toHaveLength(1)
        owners[0].append_system_prompt_file = own
        expect(pathsOutside(loadExample(EXAMPLE_HEADING, () => JSON.stringify(raw)).config)).toEqual([resolved])
      })

      /**
       * The declarative example (`### Example`): declarative mode, every key
       * declarative mode reads, and the declarative shapes below. The
       * fungible section is not required.
       */
      const COMPLETENESS: [label: string, check: (example: Example) => void][] = [
        ['the switch absent or false (declarative mode)', ({ raw }) => {
          expect([undefined, 'strict'] as unknown[]).toContainEqual(raw[MODE_SWITCH_SETTING])
        }],
        ['every persona-entry key declarative mode reads', ({ raw }) => {
          const read = PERSONA_ENTRY_KEYS
          expect(read.filter((key) => !raw.personas.some((p) => key in p))).toEqual([])
        }],
        ['every dm key', ({ raw }) => {
          expect(PERSONA_DM_KEYS.filter((key) => !raw.personas.some((p) => p.dm !== undefined && key in p.dm))).toEqual([])
        }],
        ['both channel deliveries', ({ config }) => {
          const deliveries = config.personas.flatMap((p) => p.channels.map((c) => c.delivery))
          expect([...new Set(deliveries)].sort()).toEqual([...DELIVERY_MODES].sort())
        }],
        ['a "dm" destination and a channel destination', ({ config }) => {
          const kinds = config.personas.map((p) => (p.permission_prompts === DM_DESTINATION ? 'dm' : 'channel'))
          expect([...new Set(kinds)].sort()).toEqual(['channel', 'dm'])
        }],
        ['a DM-only persona', ({ config }) => {
          const shapes = config.personas.map((p) => ({ name: p.name, channels: p.channels.length, dm: p.dm.enabled }))
          expect(shapes).toContainEqual(expect.objectContaining({ channels: 0, dm: true }))
        }],
        ['a channel shared by two personas', ({ config }) => {
          const ids = config.personas.flatMap((p) => p.channels.map((c) => c.id))
          expect(ids).not.toEqual([...new Set(ids)])
        }],
        ['the moved server-wide settings', ({ raw }) => {
          expect(MOVED_SERVER_SETTINGS.filter((key) => !(key in raw))).toEqual([])
        }],
        // Examples keep each config directory isolated from the temp home's default Claude directory.
        ['no claude_config_dir is <home>/.claude', ({ home, config }) => {
          const dirs = [['top level', config.claude_config_dir], ...config.personas.map((p) => [p.name, p.claude_config_dir])]
          expect(dirs.filter(([, configDir]) => configDir === join(home, '.claude'))).toEqual([])
        }],
      ]

      test.each(COMPLETENESS)('the example is complete: %s', (_label, check) => {
        check(loadExample())
      })

      /**
       * The fungible example (`## Example in fungible mode`
       *): the switch on, a persona with DMs off and a channel
       * fungible destination, another whose destination is `"dm"` by default
       * (no `invited.permission_prompts` written), and every key of the
       * fungible section.
       */
      const FUNGIBLE_COMPLETENESS: [label: string, check: (example: Example) => void][] = [
        ['the switch true (fungible mode)', ({ raw }) => {
          expect(raw[MODE_SWITCH_SETTING]).toBe('open')
        }],
        ['a persona with DMs off and a channel fungible destination', ({ config }) => {
          const shapes = config.personas.map((p) => ({
            dm: p.dm.enabled,
            channelDestination: p.permission_prompts !== undefined && p.permission_prompts !== DM_DESTINATION,
          }))
          expect(shapes).toContainEqual({ dm: false, channelDestination: true })
        }],
        ['a persona with an explicitly written DM destination', ({ raw, config }) => {
          expect(config.personas.some((p, i) => p.permission_prompts === DM_DESTINATION && raw.personas[i]!.permission_prompts === DM_DESTINATION)).toBe(true)
        }],
        ['shared fields are present and removed keys never occur', ({ raw }) => {
          expect(raw.personas.every(p => 'permission_prompts' in p && !(REMOVED_SECTION_KEY in p))).toBe(true)
          expect(raw).not.toHaveProperty('allow_invited_channels')
        }],
      ]

      test.each(FUNGIBLE_COMPLETENESS)('the fungible-mode example is complete: %s', (_label, check) => {
        check(loadExample(OPEN_MODE_EXAMPLE_HEADING))
      })
    })
  })

  /**
   * The README points to the setup wizard: the Quick Start links to its skill
   * file, and `#### Credentials files` names it and links to its credentials
   * command. Every link into `skills/` must land on a real file and heading.
   */
  describe('setup wizard pointer', () => {
    function credentialsFiles(): string {
      return requiredSection(personasSection(configuration), '### Credentials files', IN_PERSONAS)
    }

    test('the Quick Start links to the wizard skill file', () => {
      const quickStart = requiredSection(readme, '## Quick Start', 'README.md')
      expect(markdownLinks(quickStart).map((link) => link.path)).toContain(WIZARD_FILE)
    })

    test(`"### Credentials files" names the wizard, ${WIZARD_NAME}, outside any link target`, () => {
      const prose = splitFences(credentialsFiles()).prose.replace(/\]\([^)]*\)/g, ']')
      expect(prose).toMatch(new RegExp(`\\b${WIZARD_NAME}\\b`))
    })

    test(`"### Credentials files" links to the wizard's "## ${WIZARD_CREDENTIALS_HEADING}" heading`, () => {
      const targets = markdownLinks(credentialsFiles()).map((link) => link.target)
      // That the heading exists in the wizard is the links-into-skills/ case below.
      expect(targets).toContain(`../${WIZARD_FILE}#${headingSlug(WIZARD_CREDENTIALS_HEADING)}`)
    })

    test.each([...USER_DOC_FILES])('every %s link into skills/ names an existing file and, with an anchor, one of its headings', (doc) => {
      const dir = dirname(resolve(REPO_ROOT, doc))
      const links = markdownLinks(readRepoFile(doc)).filter((link) => relative(REPO_ROOT, resolve(dir, link.path)).startsWith('skills/') && link.path !== '')
      const broken = links
        .filter((link) => {
          const file = resolve(dir, link.path)
          if (!existsSync(file) || !statSync(file).isFile()) return true
          return link.anchor !== '' && !headingAnchors(readFileSync(file, 'utf-8')).includes(link.anchor)
        })
        .map((link) => link.target)
      expect(broken).toEqual([])
    })

    test('the README and the configuration reference link into skills/', () => {
      for (const doc of ['README.md', CONFIGURATION_DOC]) {
        const dir = dirname(resolve(REPO_ROOT, doc))
        expect(markdownLinks(readRepoFile(doc)).filter((link) => link.path !== '' && relative(REPO_ROOT, resolve(dir, link.path)).startsWith('skills/')).length).toBeGreaterThan(0)
      }
    })
  })
})

/** Every file under `skills/`, repo-relative and sorted, so a skill added later is audited too. */
function shippedSkillFiles(): string[] {
  return (readdirSync(resolve(REPO_ROOT, 'skills'), { recursive: true }) as string[])
    .map((rel) => join('skills', rel))
    .filter((rel) => statSync(resolve(REPO_ROOT, rel)).isFile())
    .sort()
}

/**
 * The MCP instruction text: `MCP_INSTRUCTIONS` as src/registry.ts exports it,
 * the exact string every session server sends as its `instructions` (never
 * the source file's text: its comments and identifiers aren't shipped). Throws
 * when it is empty, so the audit never passes on nothing.
 */
function mcpInstructionsText(): string {
  if (MCP_INSTRUCTIONS.trim() === '') throw new Error('src/registry.ts exports an empty MCP_INSTRUCTIONS')
  return MCP_INSTRUCTIONS
}

/** The name the MCP instructions go by in the audit's failures and case titles. */
const MCP_INSTRUCTIONS_NAME = 'MCP instructions (src/registry.ts MCP_INSTRUCTIONS)'

/** The reminder text sent through the delivery queue to a persona. */
const REPLY_REMINDER_FILE = 'src/reply-reminder.ts'
function replyReminderText(): string {
  if (REPLY_REMINDER_TEXT.trim() === '') throw new Error('empty reply reminder')
  return REPLY_REMINDER_TEXT
}

/** The crontable header the server writes for a new crontable, as src/cron-bootstrap.ts exports it. */
function crontableHeaderText(): string {
  if (CRONTABLE_TEMPLATE_HEADER.trim() === '') throw new Error('src/cron-bootstrap.ts exports an empty CRONTABLE_TEMPLATE_HEADER')
  return CRONTABLE_TEMPLATE_HEADER
}

/**
 * The fixed sample arguments `set_channel_delivery`'s text builders are
 * rendered with: a persona from `makePersona` (its key from
 * `personaKey`), a channel ID, a stored-choice file path, and one value and
 * one channel each builder echoes and one each does not show. No token, no `LEAK_SENTINEL`, no banned term. Built at its first
 * call, when a case runs, so a `makePersona` change fails only the cases that
 * read it.
 */
const toolTextSample = lazy(() => {
  const persona = makePersona()
  const name = String(persona.name)
  return {
    name,
    key: personaKey(name),
    channel: 'C0TOOLTEXT1',
    path: join('/srv/cscb-state', CHANNEL_DELIVERY_FILE_NAME),
    echoedValue: 'everything',
    hiddenValue: 42,
    hiddenChannel: 'not a channel ID',
  }
})

/**
 * `set_channel_delivery`'s shipped texts, each read through its export in src/registry.ts:
 * [export name, form ('' for a text with one form), text]. The listing texts
 * as exported; each builder rendered with `toolTextSample()`, the value and
 * channel refusals in their echoed and their not-shown forms, the result in
 * its plain form; and the two resolution refusals
 * every tool shares, named for this tool. Each
 * text is rendered when its case runs.
 */
const SET_CHANNEL_DELIVERY_TEXTS: readonly [exportName: string, form: string, text: () => string][] = (() => {
  const s = toolTextSample
  return [
    ['SET_CHANNEL_DELIVERY_DESCRIPTION', '', () => SET_CHANNEL_DELIVERY_DESCRIPTION],
    ['SET_CHANNEL_DELIVERY_ATTEMPT_DESCRIPTION', '', () => SET_CHANNEL_DELIVERY_ATTEMPT_DESCRIPTION],
    ['SET_CHANNEL_DELIVERY_INTENT_DESCRIPTION', '', () => SET_CHANNEL_DELIVERY_INTENT_DESCRIPTION],
    [channelDeliveryAttemptInputRefusal.name, '', () => channelDeliveryAttemptInputRefusal(s().name, s().key)],
    [channelDeliveryDryRunRefusal.name, '', () => channelDeliveryDryRunRefusal(s().name, s().key)],
    ...deliveryResultSamples().map(({ form, result, current }): [string, string, () => string] => [channelDeliveryAttemptResultText.name, form, () => channelDeliveryAttemptResultText(s().name, s().key, s().channel, result, current)]),
    ...deliveryCurrentSamples().map(({ form, current }): [string, string, () => string] => [channelDeliveryCurrentFactsText.name, form, () => channelDeliveryCurrentFactsText(current)]),
    ['SET_CHANNEL_DELIVERY_CHANNEL_DESCRIPTION', '', () => SET_CHANNEL_DELIVERY_CHANNEL_DESCRIPTION],
    ['SET_CHANNEL_DELIVERY_DELIVERY_DESCRIPTION', '', () => SET_CHANNEL_DELIVERY_DELIVERY_DESCRIPTION],
    [channelDeliveryDeclarativeRefusal.name, '', () => channelDeliveryDeclarativeRefusal(s().name, s().key)],
    [channelDeliveryUnreadableRefusal.name, '', () => channelDeliveryUnreadableRefusal(s().name, s().key, s().path)],
    [channelDeliveryValueRefusal.name, 'echoed', () => channelDeliveryValueRefusal(s().name, s().key, s().echoedValue)],
    [channelDeliveryValueRefusal.name, 'not shown', () => channelDeliveryValueRefusal(s().name, s().key, s().hiddenValue)],
    [channelDeliveryChannelRefusal.name, 'echoed', () => channelDeliveryChannelRefusal(s().name, s().key, s().channel)],
    [channelDeliveryChannelRefusal.name, 'not shown', () => channelDeliveryChannelRefusal(s().name, s().key, s().hiddenChannel)],
    [sessionNotMatchedRefusal.name, '', () => sessionNotMatchedRefusal(SET_CHANNEL_DELIVERY_TOOL)],
    [personaNotAppliedRefusal.name, '', () => personaNotAppliedRefusal(SET_CHANNEL_DELIVERY_TOOL, s().key)],
  ]
})()

/** A `SET_CHANNEL_DELIVERY_TEXTS` entry's name in failures and case titles: the tool, the export, its form, and its file. */
function toolTextName(exportName: string, form: string): string {
  return `${SET_CHANNEL_DELIVERY_TOOL} ${exportName}${form === '' ? '' : ` (${form})`} (src/registry.ts)`
}

/** A `SET_CHANNEL_DELIVERY_TEXTS` entry as a `SHIPPED_TEXTS` entry, throwing when its text is empty, so the audit never passes on nothing. */
function toolTextEntry([exportName, form, text]: (typeof SET_CHANNEL_DELIVERY_TEXTS)[number]): [string, () => string] {
  const entryName = toolTextName(exportName, form)
  return [entryName, () => {
    const value = text()
    if (value.trim() === '') throw new Error(`${entryName} is empty`)
    return value
  }]
}

/**
 * The general shipped-text inventory: [name in failures, text].
 * `set_channel_delivery`'s texts are read through their exports
 * (`SET_CHANNEL_DELIVERY_TEXTS`). The scoped Bot-text audit below reads every
 * whole tool definition through `SESSION_TOOL_DEFINITIONS`, the same array
 * the server offers, including nested input descriptions.
 */
const SHIPPED_TEXTS: [name: string, read: () => string][] = [
  ...[...USER_DOC_FILES, CONTRIBUTING_FILE].map((file): [string, () => string] => [file, () => readRepoFile(file)]),
  ...shippedSkillFiles().map((rel): [string, () => string] => [rel, () => readRepoFile(rel)]),
  ['slack-app-manifest.yml', () => readRepoFile('slack-app-manifest.yml')],
  [CREDENTIALS_SCRIPT, () => readRepoFile(CREDENTIALS_SCRIPT)],
  [MCP_INSTRUCTIONS_NAME, mcpInstructionsText],
  [`${REPLY_REMINDER_FILE} (reminder text)`, replyReminderText],
  ['CRONTABLE_TEMPLATE_HEADER (src/cron-bootstrap.ts)', crontableHeaderText],
  ...SET_CHANNEL_DELIVERY_TEXTS.map(toolTextEntry),
  ...Object.entries(recoveryClauses).filter(([name]) => /^(RECOVERY_|REVIEW_ABSENCE_REPLACEMENT$)/.test(name))
    .map(([name, value]): [string, () => string] => [`${name} (src/reload-preview-clauses.ts)`, () => String(value)]),
  ['CHANNEL_TARGET_STATE_UNRESOLVED (src/registry.ts)', () => CHANNEL_TARGET_STATE_UNRESOLVED],
]

const DEBUG_SKILL_FILE = 'skills/debug-slack-channel-bots/SKILL.md'
const INSTALL_SKILL_FILE = 'skills/install-cscb/SKILL.md'
const CHANGELOG_FILE = 'CHANGELOG.md'

/**
 * operator texts, [name, text], read from the repository:
 * the user docs (the README and its `docs/` pages), CONTRIBUTING.md, the
 * debugging, install and setup skills, the architecture doc, the engineering
 * guide and the CHANGELOG. checks (the CHANGELOG release entry, at
 * the end of this file) read their texts through this list. It is not
 * `SHIPPED_TEXTS`: the forbidden-term audit reads only that list, which holds
 * the user docs but neither the CHANGELOG nor the internal `docs/` guides.
 */
const OPERATOR_TEXTS: [name: string, read: () => string][] = [
  ...USER_DOC_FILES,
  CONTRIBUTING_FILE,
  DEBUG_SKILL_FILE,
  INSTALL_SKILL_FILE,
  WIZARD_FILE,
  'docs/architecture.md',
  'docs/engineering-guide.md',
  CHANGELOG_FILE,
].map((file): [string, () => string] => [file, () => readRepoFile(file)])

/**
 * The user docs, `USER_DOC_FILES` in order, as one text. Each page opens with
 * its `#` title, so a section read from it never runs into the next page; a
 * same-file link is checked in its own page, never in this text.
 */
function userDocsText(): string {
  return USER_DOC_FILES.map((doc) => operatorText(doc)).join('\n')
}

/** The name the user docs and the debugging skill go by when read as one text (`referenceText`). */
const REFERENCE_NAME = 'the user docs and the debugging skill'

/**
 * The user docs (`userDocsText`) followed by the debugging skill, as one
 * text. The user docs keep the common case and point to the skill for the
 * detail: the startup-error list (`SKILL_STARTUP_ERRORS_HEADING`), each
 * troubleshooting entry in full (`SYMPTOM_REFERENCE_HEADING`) and the
 * load-time rules (`SKILL_LOAD_TIME_RULES_HEADING`) live in the skill, so a
 * check on one of those passages reads it there, with its links as the skill
 * writes them (`../../docs/…`). The user docs come first, so a heading both
 * hold is found in the user docs.
 */
function referenceText(): string {
  return `${userDocsText()}\n${operatorText(DEBUG_SKILL_FILE)}`
}

/** One operator text by its name; throws naming a name `OPERATOR_TEXTS` lacks. */
function operatorText(name: string): string {
  const entry = OPERATOR_TEXTS.find(([text]) => text === name)
  if (entry === undefined) throw new Error(`OPERATOR_TEXTS has no text "${name}"`)
  return entry[1]()
}

/** A shipped file's text: through `operatorText` when `OPERATOR_TEXTS` holds it, else read from the repository (a shipped file that is no operator text, such as skills/EXAMPLE_CLAUDE.md). */
function docText(file: string): string {
  return OPERATOR_TEXTS.some(([name]) => name === file) ? operatorText(file) : readRepoFile(file)
}

/**
 * the claim that a first @mention activates (wakes, unlocks)
 * event delivery in a channel, in the forms the README and the wizard once
 * shipped ("Slack may not deliver messages until the bot is @mentioned for
 * the first time … the first @mention activates event delivery"). Matched
 * case-insensitively across line breaks. "Until … @mention" counts only next
 * to a deliver, send or event word, and activation only with an activation
 * verb (not the generic "starts" or "enables"), so the receiving section's
 * legitimate @mention and delivery wording matches none of them; the control
 * table below pins both sides.
 */
const FIRST_MENTION_CLAIM: [label: string, pattern: RegExp][] = [
  ['a first @mention', /\bfirst\s+@?mention/gi],
  ['@mentioned for the first time', /@?mention(?:ed|s|ing)?\b[^.]{0,40}?\bfirst\s+time\b/gi],
  ['activating delivery', /\b(?:activat|wak|unlock)\w*\s+(?:the\s+)?(?:\w+\s+)?(?:event\s+)?delivery\b|\btrigger\w*\s+(?:the\s+)?(?:\w+\s+)?event\s+delivery\b/gi],
  [
    'no delivery until @mentioned',
    /\b(?:deliver|send|sent|event)\w*\b[^.]{0,40}?\buntil\b[^.]{0,40}?@?mention(?:ed|s)?\b|\buntil\b[^.]{0,40}?@?mention(?:ed|s)?\b[^.]{0,40}?\b(?:deliver|send|sent|event)\w*/gi,
  ],
]

/** Each match of `terms` in `text`, as `<label>: <matched text>`. */
function termsIn(text: string, terms: readonly [label: string, pattern: RegExp][]): string[] {
  return terms.flatMap(([label, pattern]) => [...text.matchAll(pattern)].map((m) => `${label}: ${m[0]}`))
}

describe(`shipped text audit (README, skills, manifest, MCP instructions, ${SET_CHANNEL_DELIVERY_TOOL}'s texts)`, () => {
  test(`the audit covers every skill file, the wizard's ${WIZARD_FILE} included`, () => {
    expect(SHIPPED_TEXTS.map(([name]) => name)).toContain(WIZARD_FILE)
  })

  test.each(SHIPPED_TEXTS)('%s does not claim a first @mention activates event delivery', (_name, read) => {
    expect(termsIn(read(), FIRST_MENTION_CLAIM)).toEqual([])
  })

  /** Controls for the matcher: the historical claim and its variants match; ordinary @mention and delivery wording doesn't. */
  test.each([
    ['Slack may not deliver messages until the bot is @mentioned for the first time.', true],
    ['This is a Slack Socket Mode behavior — the first @mention activates event delivery for that channel.', true],
    ['@mention the bot once to activate delivery.', true],
    ['Until you @mention the bot, it gets no events.', true],
    ['A persona waits until it is @mentioned, then replies.', false],
    ['The server enables event delivery for every configured channel.', false],
  ] as const)('the first-@mention matcher on %p: matches is %p', (sentence, claim) => {
    expect(termsIn(sentence, FIRST_MENTION_CLAIM).length > 0).toBe(claim)
  })
})

// ---------------------------------------------------------------------------
// the forbidden-term audit
// ---------------------------------------------------------------------------

/** One forbidden term: its label in case titles and failures, and its pattern (flag `g`, so every occurrence is found). */
type Term = readonly [label: string, pattern: RegExp]

/** A group of forbidden terms: what they stand for, the behaviour the group enforces (in a comment), and the terms. */
interface TermGroup {
  name: string
  terms: readonly Term[]
}

/**
 * forbidden terms: the one list the audit checks every shipped text
 * against. The first-@mention claim is `FIRST_MENTION_CLAIM` above, checked
 * by its own case; reload wording is `RELOAD_TERMS` (tests/test-helpers/
 * reload-terms.ts), checked in the MCP instructions only (lets the README and the skills describe the
 * gesture).
 *
 * Matching rules:
 * - Key, file and variable names match as whole words (`\b…\b`), as written,
 *   so `default_route` doesn't match inside a longer key.
 * - The pre-persona shape is banned as nouns, not the verb:
 *   `routes` only as a config key (`` `routes` ``, `"routes"`, `routes:`),
 *   and route-keyed noun phrases ("per-route", "a/each/the route",
 *   "route's", "routed channel", "route map"). "The server routes each Slack
 *   event to every persona" and the MCP server name `slack-channel-router`
 *   never match. `"cwd"` counts only inside a channel-keyed map
 *   (`"C…": { … "cwd": … }`), so pasted agent-director output with a `cwd`
 *   field is not a hit.
 * - The access-control file's camelCase fields are matched case-sensitively,
 *   so the persona settings `ack_reaction`, `reply_chunk_limit` and
 *   `reply_chunk_mode` never match `ackReaction`, `textChunkLimit` or
 *   `chunkMode`.
 * - Wording is matched case-insensitively, with `\s+` between words so a
 *   phrase wrapped across lines still matches.
 * - A bearer token on a curl command line matches every header flag form
 *   (`-H "…"`, `--header "…"`, `--header=…`, unquoted); the wizard's curl
 *   config line `header = "Authorization: Bearer %s"` is not a flag.
 * - The retired name rule matches only tied to a name ("a name that looks
 *   like a Slack token"); the redaction wording "a value that looks like a
 *   Slack token" is not a hit.
 * - Token environment variables are banned by name and by export form, not
 * by the phrase "token environment variables": the current rule prescribes
 *   that phrase for the README upgrade entry ("remove any token environment
 *   variables you exported for the previous version"), so banning it would
 *   need a second exemption; a name or an export is what would tell an
 *   operator to set one.
 * - The removed per-persona key `invited` matches only as a key (a code span
 *   holding exactly `invited`, `"invited":`, an `invited:` line, and the
 *   removed-key error's `invited has been removed`); "an app invited to a
 *   channel" never matches. Retired diagnostic labels have their own group,
 *   with no scoped exemption. "declarative" matches
 *   only in the old mode and section phrases ("declarative mode",
 *   "declarative-mode", "declarative and fungible mode", "declarative
 *   section"); `fungible` matches in any use, including former log values.
 */
const FORBIDDEN_TERMS: readonly TermGroup[] = [
  {
    name: 'accepted-message loss during MCP disconnection',
    terms: [
      // Match an affirmed message-loss clause, rather than any sentence that
      // happens to mention both disconnection and loss. In particular, a
      // downgrade/storage/corruption condition is not an MCP-loss condition.
      ['MCP-disconnection message loss', (() => {
        const messages = String.raw`(?<!\bno\s)(?<!\bno\saccepted\s)(?<!\bno\squeued\s)(?<!\bno\sundelivered\s)\bmessages?(?:\s+(?:sent|received)(?:\s+to\s+it)?)?`
        const disconnected = String.raw`(?:(?:its|the|their)\s+)?(?:MCP\s+(?:connection\s+)?)?(?:(?:bot|persona|instance)\s+)?(?:is\s+|stays\s+|remains\s+)?(?:disconnect\w*|not\s+connected|isn[\x27’]t\s+connected|down)(?:\s+over\s+MCP)?`
        const lost = String.raw`(?:are|is|will\s+be|get|gets)\s+(?:lost|dropped|discarded)\b(?!\s+(?:after|because|due\s+to|if)\s+[^.!?;]*\b(?:stor(?:age|ing|ed)|corrupt\w*|downgrad\w*|conversation|transcript)\b)`
        return new RegExp(String.raw`${messages}\s+(?:while|when|during)\s+${disconnected}\s+${lost}|(?:^|[.!?]\s+)(?:(?:while|when|during)\s+${disconnected},?\s+|(?:it|the\s+bot|the\s+persona)\s+(?:is\s+)?${disconnected},?\s+so\s+)${messages}\s+${lost}`, 'gi')
      })()],
    ],
  },
  {
    name: 'the retired stream notice',
    terms: [['Not receiving messages', /\bnot\s+receiving\s+messages\b/gi]],
  },
  {
    name: 'the pre-persona shape',
    terms: [
      ['routes', /`routes`|"routes"|\broutes:/g],
      ['default_route', /\bdefault_route\b/g],
      ['default_dm_session', /\bdefault_dm_session\b/g],
      ['per-route', /\bper[- ]route\b/gi],
      ['a/each/the route', /\b(?:a|each|the)\s+route\b/gi],
      ["route's", /\broute['’]s\b/gi],
      ['routing config', /\brouting\s+config(?:uration)?\b/gi],
      ['routed channel', /\brouted\s+channels?\b/gi],
      ['route map', /\broute\s+maps?\b/gi],
      ['a "cwd" in a channel-keyed map', /"C[A-Z0-9]+"\s*:\s*\{[^}]*"cwd"\s*:/g],
    ],
  },
  {
    name: 'the token environment variables',
    terms: [
      ['SLACK_BOT_TOKEN', /\bSLACK_BOT_TOKEN\b/g],
      ['SLACK_APP_TOKEN', /\bSLACK_APP_TOKEN\b/g],
      ['an export of a token variable', /\bexport\s+\w*TOKEN\w*=/gi],
      ['`export` lines for a shell profile', /`export`\s+lines\b/gi],
    ],
  },
  {
    name: 'a token on a command line',
    terms: [['a bearer token in a curl header flag', /(?:-H|--header)[\s=]+["']?Authorization:\s*Bearer\b/gi]],
  },
  {
    name: 'the access-control file and its model',
    terms: [
      ['access.json', /\baccess\.json\b/gi],
      ['SLACK_ACCESS_MODE', /\bSLACK_ACCESS_MODE\b/g],
      ['/slack-channel:access', /\bslack-channel:access\b/gi],
      ['claude-slack-channels-config', /\bclaude-slack-channels-config\b/gi],
      ['dmPolicy', /\bdmPolicy\b/g],
      ['allowFrom', /\ballowFrom\b/g],
      ['requireMention', /\brequireMention\b/g],
      ['ackReaction', /\backReaction\b/g],
      ['textChunkLimit', /\btextChunkLimit\b/g],
      ['chunkMode', /\bchunkMode\b/g],
      ['access-control wording', /\baccess[- ]control\b/gi],
      ['allowlist wording', /\ballow[- ]?list(?:s|ed|ing)?\b/gi],
      ['pairing wording', /\bpairing\b/gi],
    ],
  },
  {
    name: 'the retired persona-name rule',
    terms: [['a name that "looks like a Slack token"', /\bnames?\b[^.]{0,40}\blooks?\s+like\s+an?\s+(?:Slack\s+)?token\b/gi]],
  },
  {
    // A persona's `delivery` applies as written in another persona's
    // destination channel: nothing holds it there. The clean-exit loop guard
    // (session_restart_delay) is another mechanism and stays unflagged.
    name: 'the destination loop guard',
    terms: [
      ['an open-mode or destination loop guard', /\b(?:open(?:-|\s+)mode|open|fungible|destination)\s+loop(?:-|\s+)guards?\b/gi],
      ['loop-guarded', /\bloop(?:-|\s+)guarded\b/gi],
      ['loop-guard checks', /\bloop(?:-|\s+)guard\s+checks?\b/gi],
      ['after the loop guard', /\bafter\s+the\s+loop(?:-|\s+)guard\b/gi],
      ['the loop guard holding a value', /\bloop(?:-|\s+)guard\s+holds?\b/gi],
      ['a value held at `mentions`', /\bheld\s+at\s+`mentions`/gi],
    ],
  },
  {
    // Strict and open mode take `channel_mode` and one shared list; the
    // removed switch, the removed per-persona `invited` key and the old mode
    // names appear only where an upgrading operator reads the removed-key
    // errors. Plain-prose "invited" and bare
    // "declarative" stay legal.
    name: 'the removed channel-mode configuration',
    terms: [
      ['allow_invited_channels', /\ballow_invited_channels\b/g],
      ['invited.permission_prompts', /\binvited\.permission_prompts\b/g],
      ['invited as a configuration key', /`invited`|"invited"\s*:|^[ \t-]*invited:|\binvited\s+has\s+been\s+removed\b/gm],
      ['fungible', /\bfungible\b/gi],
      ['declarative mode or section', /\bdeclarative(?:-|\s+)(?:(?:and|or)\s+fungible(?:-|\s+))?(?:modes?|sections?)\b/gi],
    ],
  },
  {
    // Current log and queue values use open-mode vocabulary, even inside
    // guidance that may quote removed configuration keys and mode names.
    name: 'retired diagnostic labels',
    terms: [
      ['fungible-refused', /\bfungible-refused\b/gi],
      ['persona-invited-channel', /\bpersona-invited-channel\b/gi],
    ],
  },
]

/**
 * One exemption: `terms` may appear in `file` only inside the section under
 * `heading` (bounded at the next heading of its level or higher). There are
 * four, in `AUDIT_EXCEPTIONS`: the pre-persona entry, the two runbook entries
 * and the removed configuration keys entry.
 */
interface AuditException {
  file: string
  heading: string
  terms: readonly string[]
  reason: string
}

/**
 * The first exemption: the debugging skill's entry may
 * name the three pre-persona keys to say they are rejected. Any other term
 * inside that section, and those keys anywhere else, still fail. When the
 * heading is missing the audit throws for that file; it never exempts the
 * whole file.
 */
const DELIVERY_WORDING_EXCEPTION: AuditException = {
  file: 'skills/debug-slack-channel-bots/SKILL.md',
  heading: '## Pre-persona configuration',
  terms: ['routes', 'default_route', 'default_dm_session'],
  reason: 'rejection entry: names the keys only to say they are rejected',
}

/**
 * The switch-over runbook's exemption: the runbook
 * section, in `RUNBOOK_DOC`, may name `access.json` among the previous CSCB's files it saves and
 * restores. Every other term stays banned there, the token variables' names
 * included, and `access.json` stays banned everywhere else. A missing heading
 * throws, as for the entry. The rollback section has its own entry,
 * below.
 */
const SWITCH_OVER_EXCEPTION: AuditException = {
  file: RUNBOOK_DOC,
  heading: `### ${PHASE1_RUNBOOK_SECTION_TITLE}`,
  terms: ['access.json'],
  reason: "the switch-over runbook saves and restores the previous CSCB's access.json",
}

/** The rollback section's heading as `RUNBOOK_DOC` writes it: a `###` under `## Migration`, after the switch-over section. */
const ROLLBACK_HEADING = `### ${ROLLBACK_RUNBOOK_SECTION_TITLE}`

/**
 * The rollback runbook's exemption: the runbook
 * section, in `RUNBOOK_DOC`, may name `access.json` among the files its step 8 restores. As for
 * the switch-over entry: every other term stays banned there, the token
 * variables' names included, `access.json` stays banned everywhere else, and
 * a missing heading throws.
 */
const ROLLBACK_EXCEPTION: AuditException = {
  file: RUNBOOK_DOC,
  heading: ROLLBACK_HEADING,
  terms: ['access.json'],
  reason: "the rollback runbook's step 8 restores the previous CSCB's access.json",
}

/** The two runbook entries: one per runbook section in `RUNBOOK_DOC`, each exempting only `access.json`. */
const RUNBOOK_EXCEPTIONS: readonly AuditException[] = [SWITCH_OVER_EXCEPTION, ROLLBACK_EXCEPTION]

/** The removed channel-mode configuration group, by its name in `FORBIDDEN_TERMS`. */
const REMOVED_CHANNEL_MODE_GROUP = 'the removed channel-mode configuration'

/** The removed channel-mode configuration's terms. Throws if the group is gone. */
function removedChannelModeTerms(): readonly Term[] {
  const group = FORBIDDEN_TERMS.find((g) => g.name === REMOVED_CHANNEL_MODE_GROUP)
  if (group === undefined) throw new Error(`FORBIDDEN_TERMS has no group "${REMOVED_CHANNEL_MODE_GROUP}"`)
  return group.terms
}

/**
 * The fourth exemption: the debugging skill's `### Removed configuration keys`
 * entry, under `## Configuration rejections`, may name the removed
 * channel-mode configuration (the switch, the per-persona `invited` key and
 * the old mode names) to quote each removed-key error with what replaces the
 * key. Every other term stays banned inside it, and those names stay banned
 * everywhere else. A missing heading throws, as for the other entries.
 */
const REMOVED_KEYS_EXCEPTION: AuditException = {
  file: DEBUG_SKILL_FILE,
  heading: '### Removed configuration keys',
  terms: removedChannelModeTerms().map(([label]) => label),
  reason: "an upgrading operator's removed-key errors, each quoted with what replaces the key",
}

const AUDIT_EXCEPTIONS: readonly AuditException[] = [DELIVERY_WORDING_EXCEPTION, ...RUNBOOK_EXCEPTIONS, REMOVED_KEYS_EXCEPTION]

/** A forbidden term found in a text: its file, 1-based line, term label, matched text and whole line. */
interface TermHit {
  file: string
  line: number
  term: string
  match: string
  text: string
}

/** A hit as a failure line: `<file>:<line>: <term> ("<match>") in: <line>`. */
function formatHit(hit: TermHit): string {
  return `${hit.file}:${hit.line}: ${hit.term} ("${hit.match}") in: ${hit.text}`
}

/** Every occurrence of `terms` in `text`, with the line each starts on. Pure. */
function findTerms(file: string, text: string, terms: readonly Term[]): TermHit[] {
  return findTermsAt(file, text, terms).map(({ hit }) => hit)
}

/** `findTerms`, with each hit's offset in `text`, for a check that leaves some spans of the text out. Pure. */
function findTermsAt(file: string, text: string, terms: readonly Term[]): { hit: TermHit; index: number }[] {
  const lines = text.split('\n')
  return terms.flatMap(([term, pattern]) =>
    [...text.matchAll(pattern)].map((m) => {
      const index = m.index ?? 0
      const line = text.slice(0, index).split('\n').length
      return { index, hit: { file, line, term, match: flat(m[0]), text: lines[line - 1].trim() } }
    }),
  )
}

/**
 * `file`'s hits of `terms`, split into `hits` (failures) and `allowed` (inside
 * an exemption of `exceptions` for that file). Throws when an exemption's
 * heading is missing from `text`. Pure.
 */
function auditText(
  file: string,
  text: string,
  terms: readonly Term[],
  exceptions: readonly AuditException[] = AUDIT_EXCEPTIONS,
): { hits: TermHit[]; allowed: TermHit[] } {
  const ranges = exceptions
    .filter((exception) => exception.file === file)
    .map((exception) => {
      const range = sectionRange(text, exception.heading)
      if (range === undefined) {
        throw new Error(`${file} has no heading "${exception.heading}" (${exception.reason}); nothing in it is exempted`)
      }
      // 0-based [start, end) to 1-based lines, heading line included.
      return { terms: exception.terms, first: range.start + 1, last: range.end }
    })
  const exempt = (hit: TermHit) =>
    ranges.some((r) => r.terms.includes(hit.term) && hit.line >= r.first && hit.line <= r.last)
  const found = findTerms(file, text, terms)
  return { hits: found.filter((hit) => !exempt(hit)), allowed: found.filter(exempt) }
}

/** Every forbidden term, across the groups. */
const ALL_FORBIDDEN_TERMS: readonly Term[] = FORBIDDEN_TERMS.flatMap((group) => group.terms)

/**
 * SR-5.5/5.6's Bot-text scope only; unrelated operator/history text keeps its
 * existing audit. Setup's instruction-file steps use the same profile-derived
 * phrase coverage as the other Bot texts.
 */
interface BotText {
  name: string
  read: () => string
  instructionFiles: boolean
}
const BOT_TEMPLATE_FILE = 'skills/EXAMPLE_CLAUDE.md'
const TAG_DESCRIPTION_NAME = 'TAG_DESCRIPTION (src/tag-description.ts)'
const sessionToolTextName = (name: string): string => `session tool ${name} (src/registry.ts)`
const BOT_TEXTS: readonly BotText[] = [
  { name: MCP_INSTRUCTIONS_NAME, read: mcpInstructionsText, instructionFiles: true },
  ...SESSION_TOOL_DEFINITIONS.map(tool => ({
    name: sessionToolTextName(tool.name), read: () => JSON.stringify(tool), instructionFiles: true,
  })),
  { name: TAG_DESCRIPTION_NAME, read: () => TAG_DESCRIPTION, instructionFiles: true },
  { name: REPLY_REMINDER_FILE, read: replyReminderText, instructionFiles: true },
  { name: BOT_TEMPLATE_FILE, read: () => readRepoFile(BOT_TEMPLATE_FILE), instructionFiles: true },
  { name: WIZARD_FILE, read: () => operatorText(WIZARD_FILE), instructionFiles: true },
]
// One term declaration, case-insensitive, with no exemptions in this scope.
const BOT_FORBIDDEN_TERMS: readonly Term[] = [['recall', /recall/gi]]
const INSTRUCTION_PROFILES = SUPPORTED_AGENTS.map(agentProfileFor)
const instructionFilePair = (profile: (typeof INSTRUCTION_PROFILES)[number]): string =>
  `\`${profile.instructionFileName}\` for ${profile.displayName}`
const AGENT_INSTRUCTION_PHRASE = `your Agent Instruction File (${INSTRUCTION_PROFILES.map(instructionFilePair).join(', ')})`

/** Any file reference requires all profile pairs; the template Role always does. */
function instructionFileProblems(name: string, text: string): string[] {
  const passage = flat(text)
  const namesFile = INSTRUCTION_PROFILES.some(profile => passage.toLowerCase().includes(profile.instructionFileName.toLowerCase()))
    || /agent instruction file/i.test(passage)
  const problems = namesFile && !passage.includes(AGENT_INSTRUCTION_PHRASE)
    ? [`${name}: missing ${AGENT_INSTRUCTION_PHRASE}`] : []
  if (name === BOT_TEMPLATE_FILE && !flat(requiredSection(text, '# Role', name)).includes(AGENT_INSTRUCTION_PHRASE)) {
    problems.push(`${name} # Role: missing ${AGENT_INSTRUCTION_PHRASE}`)
  }
  return problems
}

describe('scoped Bot texts', () => {
  test('the nonempty inventory covers every required carrier and every offered tool definition', () => {
    expect(BOT_TEXTS.map(({ name }) => name)).toEqual([
      MCP_INSTRUCTIONS_NAME, ...SESSION_TOOL_DEFINITIONS.map(tool => sessionToolTextName(tool.name)),
      TAG_DESCRIPTION_NAME, REPLY_REMINDER_FILE, BOT_TEMPLATE_FILE, WIZARD_FILE,
    ])
    expect(SESSION_TOOL_DEFINITIONS.length).toBeGreaterThan(0)
    expect(new Set(BOT_TEXTS.map(({ name }) => name)).size).toBe(BOT_TEXTS.length)
    expect(BOT_TEXTS.filter(text => text.instructionFiles).map(({ name }) => name)).toEqual(
      BOT_TEXTS.map(({ name }) => name),
    )
  })

  test.each([...BOT_TEXTS])('$name contains no forbidden Bot term', ({ name, read }) => {
    const text = read()
    expect(text.trim().length).toBeGreaterThan(0)
    expect(auditText(name, text, BOT_FORBIDDEN_TERMS, []).hits.map(formatHit)).toEqual([])
  })

  test.each(BOT_TEXTS.flatMap(carrier => ['recall', 'rEcAlL'].map(planted => ({ ...carrier, planted }))))(
    '$name rejects planted $planted with the carrier and term identified',
    ({ name, read, planted }) => {
      const hits = auditText(name, `${read()}\n${planted}`, BOT_FORBIDDEN_TERMS, []).hits
      expect(hits.map(({ file, term, match }) => ({ file, term, match }))).toEqual([
        { file: name, term: BOT_FORBIDDEN_TERMS[0][0], match: planted },
      ])
    },
  )

  test('a planted nested tool-parameter description is audited as part of its whole definition', () => {
    const tool = SESSION_TOOL_DEFINITIONS.find(tool => Object.keys(tool.inputSchema.properties ?? {}).length > 0)!
    const property = Object.keys(tool.inputSchema.properties!)[0]
    const original = tool.inputSchema.properties![property] as Record<string, unknown>
    const planted = {
      ...tool,
      inputSchema: { ...tool.inputSchema, properties: {
        ...tool.inputSchema.properties, [property]: { ...original, description: 'Use rEcAlL here.' },
      } },
    }
    const name = sessionToolTextName(tool.name)
    expect(auditText(name, JSON.stringify(planted), BOT_FORBIDDEN_TERMS, []).hits.map(({ file, term }) => ({ file, term }))).toEqual([
      { file: name, term: BOT_FORBIDDEN_TERMS[0][0] },
    ])
  })

  test.each(BOT_TEXTS.filter(text => text.instructionFiles))('$name covers all profile instruction files whenever it names one', ({ name, read }) => {
    expect(instructionFileProblems(name, read())).toEqual([])
  })

  test('the template Role accepts the complete profile-derived phrase across Markdown wraps, including its comment', () => {
    const text = readRepoFile(BOT_TEMPLATE_FILE)
    expect(instructionFileProblems(BOT_TEMPLATE_FILE, text)).toEqual([])
    expect(instructionFileProblems(BOT_TEMPLATE_FILE, text.replace(AGENT_INSTRUCTION_PHRASE, AGENT_INSTRUCTION_PHRASE.replaceAll(', ', ',\n     ')))).toEqual([])
  })

  test.each(INSTRUCTION_PROFILES)('the template Role rejects an omitted $displayName file/Agent pair', profile => {
    const text = readRepoFile(BOT_TEMPLATE_FILE).replace(instructionFilePair(profile), '')
    expect(instructionFileProblems(BOT_TEMPLATE_FILE, text)).toContain(`${BOT_TEMPLATE_FILE} # Role: missing ${AGENT_INSTRUCTION_PHRASE}`)
  })

  test('deleting every instruction-file reference cannot evade the template Role obligation', () => {
    const text = readRepoFile(BOT_TEMPLATE_FILE).replace(AGENT_INSTRUCTION_PHRASE, 'the local instructions')
    expect(instructionFileProblems(BOT_TEMPLATE_FILE, text)).toEqual([
      `${BOT_TEMPLATE_FILE} # Role: missing ${AGENT_INSTRUCTION_PHRASE}`,
    ])
  })

  test.each<[string, () => string]>([
    [TAG_DESCRIPTION_NAME, () => TAG_DESCRIPTION],
    [REPLY_REMINDER_FILE, replyReminderText],
    [BOT_TEMPLATE_FILE, () => requiredSection(readRepoFile(BOT_TEMPLATE_FILE), '# Communication', BOT_TEMPLATE_FILE)],
  ])('%s directs questions to reply, never the terminal', (_name, read) => {
    expect(flat(read())).toMatch(/questions (?:with|through) (?:the )?`?reply`?/)
    expect(flat(read())).toMatch(/never (?:ask people questions )?at the terminal/i)
  })
})

describe('runtime diagnostic vocabulary uses the shipped-text audit', () => {
  const subject = { name: 'Alpha', key: 'alpha', chat_id: 'C123', message_ts: '1.000001' }
  const withdrawn = {
    v: 1, kind: 'withdrawn', seq: 1, at: 1000,
    reason: 'open-refused', failed_condition: 'externally-shared',
  } satisfies WithdrawnRecord
  const samples: readonly [string, () => string, string, string][] = [
    ['logged drop reason inventory', () => JSON.stringify(REACTION_LOGGED_DROP_REASONS), withdrawn.reason, 'fungible-refused'],
    ['reaction drop line', () => buildReactionDroppedLine(subject, {
      reason: withdrawn.reason, chat_id: subject.chat_id,
      message_ts: subject.message_ts, refusal: 'externally-shared',
    }), withdrawn.reason, 'fungible-refused'],
    ['reaction withdrawal line', () => buildReactionWithdrawnLine(subject, withdrawn.reason, withdrawn.failed_condition), withdrawn.reason, 'fungible-refused'],
    ['serialized withdrawal record', () => JSON.stringify(withdrawn), withdrawn.reason, 'fungible-refused'],
    ['persona class inventory', () => JSON.stringify(PERSONA_DIAGNOSTIC_CLASSES), PERSONA_OPEN_CHANNEL, 'persona-invited-channel'],
    ['first-heard persona line', () => formatPersonaDiagnostic({
      class: PERSONA_OPEN_CHANNEL, name: subject.name, key: subject.key, index: 0,
      cause: openChannelCause(subject.chat_id, 'public', 'mentions'),
    }), PERSONA_OPEN_CHANNEL, 'persona-invited-channel'],
  ]

  test('the withdrawal sample is a current production-format queue record', () => {
    expect(parseQueueRecord(JSON.stringify(withdrawn))).toEqual(withdrawn)
    expect(parseQueueRecord(JSON.stringify({ ...withdrawn, reason: 'fungible-refused' }))).toBeUndefined()
    expect(REACTION_LOGGED_DROP_REASONS).toContain(withdrawn.reason)
    expect(PERSONA_DIAGNOSTIC_CLASSES).toContain(PERSONA_OPEN_CHANNEL)
  })

  test.each(samples)('%s passes now and fails if its retired value returns', (name, read, current, retired) => {
    const text = read()
    assertNoLeak(text, name)
    expect(text).toContain(current)
    expect(auditText(name, text, ALL_FORBIDDEN_TERMS).hits.map(formatHit)).toEqual([])
    const reverted = text.replaceAll(current, retired)
    expect(reverted).not.toBe(text)
    expect(auditText(name, reverted, ALL_FORBIDDEN_TERMS).hits.map(hit => hit.term)).toContain(retired)
  })

  test.each(['fungible-refused', 'persona-invited-channel'])('%s stays forbidden inside every sanctioned exemption', retired => {
    for (const exception of AUDIT_EXCEPTIONS) {
      const text = operatorText(exception.file)
      const edited = text.replace(exception.heading, `${exception.heading}\n\n${code(retired)}`)
      expect(edited).not.toBe(text)
      expect(auditText(exception.file, edited, ALL_FORBIDDEN_TERMS).hits.map(hit => hit.term)).toContain(retired)
    }
  })
})

/** A group's term labels, for case titles. */
function termLabels(group: TermGroup): string {
  return group.terms.map(([label]) => label).join(', ')
}

describe(`forbidden-term audit (README, skills, manifest, MCP instructions, ${SET_CHANNEL_DELIVERY_TOOL}'s texts)`, () => {
  test('the audit reads skills/EXAMPLE_CLAUDE.md', () => {
    expect(SHIPPED_TEXTS.map(([name]) => name)).toContain('skills/EXAMPLE_CLAUDE.md')
  })

  /**
   * the audit reads every `set_channel_delivery` text
   * src/registry.ts exports (its listing texts, `SET_CHANNEL_DELIVERY_*`
   * `DESCRIPTION`; its builders, `channelDelivery…Refusal` and
   * `channelDelivery…Text`), found among the module's exports, so a text
   * added later is read too; the two shared resolution refusals; and both
   * forms of each builder that has two. The expected names are built from
   * the module, never from `SET_CHANNEL_DELIVERY_TEXTS`, so dropping an entry
   * fails here.
   */
  test(`the audit reads each of ${SET_CHANNEL_DELIVERY_TOOL}'s exported texts, each form of each two-form builder`, () => {
    const TWO_FORMS: Record<string, readonly string[]> = {
      [channelDeliveryValueRefusal.name]: ['echoed', 'not shown'],
      [channelDeliveryChannelRefusal.name]: ['echoed', 'not shown'],
      [channelDeliveryAttemptResultText.name]: deliveryResultSamples().map(sample => sample.form),
      [channelDeliveryCurrentFactsText.name]: deliveryCurrentSamples().map(sample => sample.form),
    }
    const exported = Object.keys(registryExports).filter((name) => /^(?:SET_CHANNEL_DELIVERY_\w*DESCRIPTION|channelDelivery\w+(?:Refusal|Text))$/.test(name))
    expect(exported.length).toBeGreaterThanOrEqual(10)
    const expected = [...exported, sessionNotMatchedRefusal.name, personaNotAppliedRefusal.name]
      .flatMap((name) => (TWO_FORMS[name] ?? ['']).map((form) => toolTextName(name, form)))
    const read = SHIPPED_TEXTS.map(([name]) => name)
    expect(expected.filter((name) => !read.includes(name))).toEqual([])
  })

  test('attempt outcome inventory keeps every status and rejection and current restrictions', () => {
    expect(deliveryResultSamples().map(sample => sample.form)).toEqual([
      'new', 'historical', 'not-applied-membership', 'not-applied-inactive', 'not-applied-strict',
      'not-applied-dry-run', 'not-applied-write-failed', 'pending', 'unresolved', 'binding-conflict', 'invalid', 'inactive',
    ])
    const current = deliveryCurrentSamples()
    expect(new Set(current.map(sample => sample.form)).size).toBe(30)
  })

  test('the shipped-text audit includes each actual recovery clause and strict unreadable-state refusal', () => {
    const names = Object.keys(recoveryClauses).filter(name => /^(RECOVERY_|REVIEW_ABSENCE_REPLACEMENT$)/.test(name))
    expect(names.sort()).toEqual(['RECOVERY_CURRENT_MEMBERSHIP', 'RECOVERY_LOSS', 'RECOVERY_PRESERVATION', 'RECOVERY_RESTORE', 'RECOVERY_THREADS_FORGOTTEN', 'REVIEW_ABSENCE_REPLACEMENT'])
    for (const name of [...names.map(name => `${name} (src/reload-preview-clauses.ts)`), 'CHANNEL_TARGET_STATE_UNRESOLVED (src/registry.ts)']) {
      const entry = SHIPPED_TEXTS.find(([label]) => label === name)
      expect(entry).toBeDefined(); expect(entry![1]().trim().length).toBeGreaterThan(30)
    }
  })

  test(`each two-form ${SET_CHANNEL_DELIVERY_TOOL} builder is read in both forms: the echoed form names the sample, the not-shown one does not`, () => {
    const text = (exportName: string, form: string) => SET_CHANNEL_DELIVERY_TEXTS.find(([n, f]) => n === exportName && f === form)![2]()
    const sample = toolTextSample()
    expect(text(channelDeliveryValueRefusal.name, 'echoed')).toContain(JSON.stringify(sample.echoedValue))
    expect(text(channelDeliveryValueRefusal.name, 'not shown')).not.toContain(String(sample.hiddenValue))
    expect(text(channelDeliveryChannelRefusal.name, 'echoed')).toContain(JSON.stringify(sample.channel))
    expect(text(channelDeliveryChannelRefusal.name, 'not shown')).not.toContain(sample.hiddenChannel)
  })

  test(`the audit reads ${CREDENTIALS_SCRIPT}, whose prompts and messages the operator sees`, () => {
    expect(SHIPPED_TEXTS.map(([name]) => name)).toContain(CREDENTIALS_SCRIPT)
  })

  const cases = SHIPPED_TEXTS.flatMap(([name, read]) =>
    FORBIDDEN_TERMS.map((group) => [name, group.name, termLabels(group), read, group] as const),
  )

  test.each(cases)('%s: none of %s: %s', (name, _group, _labels, read, group) => {
    expect(auditText(name, read(), group.terms).hits.map(formatHit)).toEqual([])
  })

  test(`the only allowed hit: ${DELIVERY_WORDING_EXCEPTION.terms.join(', ')} in ${DELIVERY_WORDING_EXCEPTION.file} under "${DELIVERY_WORDING_EXCEPTION.heading}"; with the exemption off, they appear nowhere else in shipped text`, () => {
    const keys = ALL_FORBIDDEN_TERMS.filter(([label]) => DELIVERY_WORDING_EXCEPTION.terms.includes(label))
    expect(keys.map(([label]) => label)).toEqual([...DELIVERY_WORDING_EXCEPTION.terms])
    const hits = SHIPPED_TEXTS.flatMap(([name, read]) => auditText(name, read(), keys, []).hits)
    const range = sectionRange(readRepoFile(DELIVERY_WORDING_EXCEPTION.file), DELIVERY_WORDING_EXCEPTION.heading)
    if (range === undefined) throw new Error(`${DELIVERY_WORDING_EXCEPTION.file} has no heading "${DELIVERY_WORDING_EXCEPTION.heading}"`)
    const inside = (hit: TermHit) => hit.file === DELIVERY_WORDING_EXCEPTION.file && hit.line > range.start && hit.line <= range.end
    expect(hits.filter((hit) => !inside(hit)).map(formatHit)).toEqual([])
    expect([...new Set(hits.map((hit) => hit.term))].sort()).toEqual([...DELIVERY_WORDING_EXCEPTION.terms].sort())
  })

  test(`the exemptions are exactly four: the pre-persona entry, the two runbook entries, each exempting only access.json in ${RUNBOOK_DOC}, and the removed configuration keys entry`, () => {
    expect(AUDIT_EXCEPTIONS.map((e) => [e.file, e.heading, [...e.terms]])).toEqual([
      [DELIVERY_WORDING_EXCEPTION.file, DELIVERY_WORDING_EXCEPTION.heading, [...DELIVERY_WORDING_EXCEPTION.terms]],
      [RUNBOOK_DOC, `### ${PHASE1_RUNBOOK_SECTION_TITLE}`, ['access.json']],
      [RUNBOOK_DOC, `### ${ROLLBACK_RUNBOOK_SECTION_TITLE}`, ['access.json']],
      [
        DEBUG_SKILL_FILE,
        '### Removed configuration keys',
        ['allow_invited_channels', 'invited.permission_prompts', 'invited as a configuration key', 'fungible', 'declarative mode or section'],
      ],
    ])
  })

  /** The removed keys' labels in the removed channel-mode configuration group; the old mode names are the group's other labels. */
  const REMOVED_KEY_LABELS = ['allow_invited_channels', 'invited.permission_prompts', 'invited as a configuration key']

  test(`the only allowed hit: the removed channel-mode configuration in ${REMOVED_KEYS_EXCEPTION.file} under "${REMOVED_KEYS_EXCEPTION.heading}"; with the exemptions off, it appears nowhere else in shipped text, and every removed key is named there`, () => {
    const terms = removedChannelModeTerms()
    expect(terms.map(([label]) => label)).toEqual([...REMOVED_KEYS_EXCEPTION.terms])
    const range = sectionRange(operatorText(REMOVED_KEYS_EXCEPTION.file), REMOVED_KEYS_EXCEPTION.heading)
    if (range === undefined) throw new Error(`${REMOVED_KEYS_EXCEPTION.file} has no heading "${REMOVED_KEYS_EXCEPTION.heading}"`)
    const inside = (hit: TermHit) => hit.file === REMOVED_KEYS_EXCEPTION.file && hit.line > range.start && hit.line <= range.end
    const hits = SHIPPED_TEXTS.flatMap(([name, read]) => auditText(name, read(), terms, []).hits)
    expect(hits.filter((hit) => !inside(hit)).map(formatHit)).toEqual([])
    const named = new Set(hits.filter(inside).map((hit) => hit.term))
    expect(REMOVED_KEY_LABELS.filter((label) => !named.has(label))).toEqual([])
    expect([...named].filter((label) => !REMOVED_KEYS_EXCEPTION.terms.includes(label))).toEqual([])
  })

  /**
   * Each removed-key error as the loader renders it (`resolvePersonaConfig`,
   * pure, no file read), after the persona prefix for a persona entry's key:
   * a valid configuration with the removed key added, rejected. Throws
   * unless the loader rejects it.
   */
  const removedKeyErrors = lazy((): [key: string, message: string][] => {
    const base = join(tmpdir(), 'cscb-shipped-docs-removed-keys')
    const persona = makePersona({}, base)
    const key = personaKey(String(persona.name))
    const rejection = (raw: unknown, lead: string): string => {
      let message: string | undefined
      try {
        resolvePersonaConfig(raw, base, base)
      } catch (err) {
        assertNoLeak(err, 'removed-key rejection')
        message = err instanceof Error ? err.message : undefined
      }
      const at = message?.indexOf(lead) ?? -1
      if (message === undefined || at < 0) throw new Error(`the loader did not reject the removed key with a message after "${lead}": ${message}`)
      return message.slice(at + lead.length)
    }
    resolvePersonaConfig({ personas: [persona] }, base, base)
    return [
      ['allow_invited_channels', rejection({ allow_invited_channels: true, personas: [persona] }, ': ')],
      ['invited', rejection({ personas: [{ ...persona, invited: { permission_prompts: DM_DESTINATION } }] }, `(key=${key}): `)],
    ]
  })

  test(`the removed configuration keys entry quotes each removed-key error as the loader renders it, names channel_mode and permission_prompts as the replacements, and holds no ### heading`, () => {
    const text = operatorText(REMOVED_KEYS_EXCEPTION.file)
    const section = requiredSection(text, REMOVED_KEYS_EXCEPTION.heading, REMOVED_KEYS_EXCEPTION.file)
    const entry = flat(section)
    for (const [, message] of removedKeyErrors()) expect(entry).toContain(code(message))
    expect(entry).toContain(code(MODE_SWITCH_SETTING))
    expect(entry).toContain(code(PROMPTS_KEY))
    expect(headings(section).map((h) => h.title)).toEqual([])
  })

  test(`the only allowed hits: access.json in ${RUNBOOK_DOC} under "${SWITCH_OVER_EXCEPTION.heading}" and under "${ROLLBACK_EXCEPTION.heading}"; with the exemptions off, it appears nowhere else in shipped text, and both exemptions are used`, () => {
    const terms = ALL_FORBIDDEN_TERMS.filter(([label]) => label === 'access.json')
    expect(terms.map(([label]) => label)).toEqual(['access.json'])
    const runbooks = operatorText(RUNBOOK_DOC)
    const ranges = RUNBOOK_EXCEPTIONS.map((exception) => {
      const range = sectionRange(runbooks, exception.heading)
      if (range === undefined) throw new Error(`${RUNBOOK_DOC} has no heading "${exception.heading}"`)
      return range
    })
    const inside = (hit: TermHit) => hit.file === RUNBOOK_DOC && ranges.some((range) => hit.line > range.start && hit.line <= range.end)
    const hits = SHIPPED_TEXTS.flatMap(([name, read]) => auditText(name, read(), terms, []).hits)
    expect(hits.filter((hit) => !inside(hit)).map(formatHit)).toEqual([])
    expect(auditText(RUNBOOK_DOC, runbooks, terms).hits.map(formatHit)).toEqual([])
    // Each runbook entry, alone, allows at least one hit: neither exemption is idle.
    expect(RUNBOOK_EXCEPTIONS.map((exception) => [exception.heading, auditText(RUNBOOK_DOC, runbooks, terms, [exception]).allowed.length > 0])).toEqual(
      RUNBOOK_EXCEPTIONS.map((exception) => [exception.heading, true]),
    )
  })

  test(`the entry names the three keys, says they are rejected and that the configuration must be rewritten as personas`, () => {
    const entry = flat(requiredSection(readRepoFile(DELIVERY_WORDING_EXCEPTION.file), DELIVERY_WORDING_EXCEPTION.heading, DELIVERY_WORDING_EXCEPTION.file))
    for (const key of DELIVERY_WORDING_EXCEPTION.terms) expect(entry).toContain(`\`${key}\``)
    expect(entry).toMatch(/\brejected\b/i)
    expect(entry).toMatch(/\brewrit\w*\b[^.]*\bpersonas\b/i)
  })

  /**
   * Shipped wording that is deliberately not a hit, each tied to its file and
   * the reason no term matches it. Not exemptions: each line is scanned like
   * any other; these cases pin that the term list leaves them alone. A
   * RegExp names a line whose text is read from the file.
   */
  const NOT_HITS_BY_DESIGN: [file: string, snippet: string | RegExp, reason: string][] = [
    [DELIVERY_WORDING_EXCEPTION.file, "## A persona's routing settings were changed by a confirmed change", "A persona's channel and DM settings"],
    [DELIVERY_WORDING_EXCEPTION.file, '#a-personas-routing-settings-were-changed-by-a-confirmed-change', "That heading's anchor"],
    [DELIVERY_WORDING_EXCEPTION.file, '`[slack] persona-routing: ', "The server's real log prefix"],
    [DELIVERY_WORDING_EXCEPTION.file, 'routinely', 'whole words: "routine" is not "routes"'],
    [DELIVERY_WORDING_EXCEPTION.file, /^\| `\[slack\] No clean-exit check for persona=.*\(the clean-exit loop guard: .*$/m, "the clean-exit loop guard's log line row: not the destination loop guard"],
    [DELIVERY_WORDING_EXCEPTION.file, /^A clean exit \(`\/exit`.*shows the check and its loop guard.*$/m, "the clean-exit paragraph: its loop guard is the clean-exit check's"],
    [RUNBOOK_DOC, 'remove any token environment variables you exported for the previous version', "Upgrade wording: variables are banned by name and export form"],
    [SERVER_SETTINGS_DOC, 'slack-channel-router', 'the MCP server name; no route term matches it'],
    [CREDENTIALS_SCRIPT, 'header = "Authorization: Bearer %s"', "the credentials script's curl config line, read from curl's stdin, not a command-line argument"],
    [WIZARD_FILE, /^allowed-tools:.*$/m, 'skill frontmatter: a tool list, not an allowlist'],
    [DEBUG_SKILL_FILE, `### ${code(PERSONA_OPEN_CHANNEL)}`, 'the current open-path class label'],
    [DEBUG_SKILL_FILE, '`open-refused`', 'the current open-path refusal reason'],
    [DEBUG_SKILL_FILE, '## A persona is silent in a channel its app was invited to', 'plain-prose "invited": a Slack invitation, not the removed key'],
    [RUNBOOK_DOC, /^.*this release never reads `channel-delivery\.json`.*$/m, 'the upgrade keeps channel-delivery.json as a preserved reference; the file name is not banned'],
  ]

  test.each(NOT_HITS_BY_DESIGN)('%s: %p is not a hit (%s)', (file, snippet, _reason) => {
    const text = readRepoFile(file)
    const line = typeof snippet === 'string' ? (text.includes(snippet) ? snippet : undefined) : snippet.exec(text)?.[0]
    if (line === undefined) throw new Error(`${file} no longer contains ${String(snippet)}`)
    expect(findTerms(file, line, ALL_FORBIDDEN_TERMS).map(formatHit)).toEqual([])
  })
})

/**
 * Self-checks for the scanner and the four exemptions, on in-memory text
 * only: each term is flagged; the pre-persona entry covers only its three
 * keys, each runbook entry only `access.json`, and the removed configuration
 * keys entry only the removed channel-mode configuration, each only inside
 * its section; and persona wording is left alone.
 */
describe('forbidden-term scanner self-checks', () => {
  /** One sample per term, so a term added to the list needs a sample here. */
  const SAMPLES: Record<string, string> = {
    'MCP-disconnection message loss': 'Messages sent while its MCP connection is down are lost.',
    'Not receiving messages': 'A persona posts a *Not receiving messages* notice.',
    routes: 'Set `routes` to a map of channels.',
    default_route: 'Set `default_route` to a channel.',
    default_dm_session: 'Set `default_dm_session`.',
    'per-route': 'Each per-route working directory.',
    'a/each/the route': 'Each route has a cwd.',
    "route's": "The route's session starts on demand.",
    'routing config': 'Edit the routing\n  config in the file.',
    'routed channel': 'Each routed channel has a session.',
    'route map': 'The route map lists channels.',
    'a "cwd" in a channel-keyed map': '{ "C0000": { "cwd": "~/work" } }',
    SLACK_BOT_TOKEN: 'Set SLACK_BOT_TOKEN in your shell.',
    SLACK_APP_TOKEN: 'Set SLACK_APP_TOKEN in your shell.',
    'an export of a token variable': 'export MY_TOKEN="<bot token>"',
    '`export` lines for a shell profile': 'Add the `export`\nlines to your shell profile.',
    'a bearer token in a curl header flag': 'curl -H "Authorization: Bearer <bot token>" https://slack.com/api/auth.test',
    'access.json': 'Edit access.json by hand.',
    SLACK_ACCESS_MODE: 'Set SLACK_ACCESS_MODE to static.',
    '/slack-channel:access': 'Run /slack-channel:access to pair.',
    'claude-slack-channels-config': 'Run the claude-slack-channels-config skill to add a channel.',
    dmPolicy: 'Set "dmPolicy" to open.',
    allowFrom: 'Add the user to allowFrom.',
    requireMention: 'Set requireMention for the channel.',
    ackReaction: 'Set ackReaction to eyes.',
    textChunkLimit: 'Set textChunkLimit to 4000.',
    chunkMode: 'Set chunkMode to newline.',
    'access-control wording': 'The Access Control file decides who may DM.',
    'allowlist wording': 'Add the user to the allow-list.',
    'pairing wording': 'Pairing codes expire after an hour.',
    'a name that "looks like a Slack token"': 'A name that looks like a Slack\ntoken is rejected.',
    'an open-mode or destination loop guard': 'The open-mode loop guard keeps a persona out of the other\'s destination.',
    'loop-guarded': 'Departed or loop-guarded saved-all siblings do not count.',
    'loop-guard checks': 'after current membership, eligibility and loop-guard checks',
    'after the loop guard': 'at channel delivery mentions after the loop guard',
    'the loop guard holding a value': 'The loop guard holds a saved `thread_hybrid` there.',
    'a value held at `mentions`': 'In another persona\'s destination, a channel is held at `mentions`.',
    allow_invited_channels: 'Set allow_invited_channels to true.',
    'invited.permission_prompts': 'Set `invited.permission_prompts` to "dm".',
    'invited as a configuration key': 'Move the `invited` section into the persona entry.',
    fungible: 'In fungible mode a persona serves every channel.',
    'declarative mode or section': 'In declarative mode a persona serves its listed channels.',
    'fungible-refused': 'reason=fungible-refused',
    'persona-invited-channel': '### `persona-invited-channel`',
  }

  /**
   * More must-flag samples for the terms the current rule narrowed: each form of
   * the `routes` key, each route-keyed noun phrase, and each curl header
   * flag form.
   */
  test.each([
    ['routes', '`routes` in backticks', 'Remove `routes` from config.json.'],
    ['routes', 'a quoted "routes" key', '{ "routes": { "C0000": {} } }'],
    ['routes', 'a routes: key', 'routes:\n  C0000: {}'],
    ['a/each/the route', '"a route"', 'Add a route for the new channel.'],
    ['a/each/the route', '"the route"', 'The route for that channel is missing.'],
    ['a "cwd" in a channel-keyed map', 'a multi-line channel map', '{\n  "C0ABC123": {\n    "name": "x",\n    "cwd": "~/work"\n  }\n}'],
    ['a bearer token in a curl header flag', '--header "…"', 'curl --header "Authorization: Bearer <bot token>" https://slack.com/api/auth.test'],
    ['a bearer token in a curl header flag', 'unquoted -H', 'curl -H Authorization:Bearer\\ <bot token> https://slack.com/api/auth.test'],
    ['a bearer token in a curl header flag', '--header=…', "curl --header='Authorization: Bearer <bot token>' https://slack.com/api/auth.test"],
    ['an open-mode or destination loop guard', '"the open loop guard"', 'Off suppresses mentions before the open loop guard.'],
    ['an open-mode or destination loop guard', '"the destination loop guard"', 'The destination loop guard applies to every other persona.'],
    ['the loop guard holding a value', 'a wrapped "holds"', 'The loop\nguard holds the channel at mentions.'],
    ['a name that "looks like a Slack token"', 'plural names', 'Persona names that look like a token are rejected.'],
    ['invited as a configuration key', 'a quoted "invited" key', '{ "invited": { "permission_prompts": "dm" } }'],
    ['invited as a configuration key', 'an invited: key', 'personas:\n  - invited:\n      permission_prompts: dm'],
    ['invited as a configuration key', 'the removed-key error', 'The start fails with invited has been removed; use permission_prompts.'],
    ['fungible', 'bare "fungible"', 'fungible'],
    ['fungible', '"Fungible"', 'Fungible'],
    ['fungible', '"fungible mode"', 'Use fungible mode.'],
    ['fungible', '"fungible-mode"', 'Use fungible-mode.'],
    ['fungible', '"a fungible destination"', 'Use a fungible destination.'],
    ['fungible', '"fungible destination"', "The persona's fungible destination is its DM."],
    ['fungible', 'the exact former log value', 'reason=fungible-refused'],
    ['fungible-refused', 'a code span', '`fungible-refused`'],
    ['persona-invited-channel', 'a diagnostic line', '[slack] persona-invited-channel: personas[0] "Alpha" (key=alpha): hears a channel'],
    ['persona-invited-channel', 'a case-changed class label', 'PERSONA-INVITED-CHANNEL'],
    ['fungible', 'a longer token starting with the log value', 'reason=fungible-refused-mode'],
    ['fungible', 'a longer word starting with the log value', 'reason=fungible-refusedly'],
    ['fungible', 'a token with a prefix before the log value', 'reason=legacy-fungible-refused'],
    ['fungible', 'a case-changed log value', 'reason=Fungible-Refused'],
    ['fungible', 'a log value with a case-changed suffix', 'reason=fungible-Refused'],
    ['fungible', 'a stale "fungible-mode" anchor', 'See [who can reach it](channel-modes.md#who-can-reach-a-persona-in-fungible-mode).'],
    ['declarative mode or section', 'a wrapped "declarative mode"', 'Switch back to declarative\nmode first.'],
    ['declarative mode or section', '"declarative-mode"', 'The declarative-mode example lists every channel.'],
    ['declarative mode or section', 'the plural', 'Both declarative modes are gone.'],
    ['declarative mode or section', '"declarative section"', 'Edit the declarative section of the persona.'],
    ['declarative mode or section', '"declarative and fungible mode"', 'It works in declarative and fungible mode.'],
    ['declarative mode or section', '"declarative or fungible mode"', 'In declarative or fungible mode alike.'],
  ] as const)('%s is flagged in %s', (label, _form, text) => {
    expect(findTerms('sample', text, ALL_FORBIDDEN_TERMS).map((hit) => hit.term)).toContain(label)
  })

  test('every term has a sample', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(ALL_FORBIDDEN_TERMS.map(([label]) => label).sort())
  })

  test.each(FORBIDDEN_TERMS.flatMap((group) => group.terms.map(([label]) => [group.name, label] as const)))(
    '%s: the term %s is flagged in its sample',
    (_group, label) => {
      expect(findTerms('sample', SAMPLES[label], ALL_FORBIDDEN_TERMS).map((hit) => hit.term)).toContain(label)
    },
  )

  test.each([
    ['the moved persona settings', '`ack_reaction`, `reply_chunk_limit` and `reply_chunk_mode` are server-wide settings.'],
    ['the MCP server name', 'Tags carry source="slack-channel-router".'],
    ['"routine" and "routinely"', 'Slack refreshes connections routinely; a routine refresh needs no action.'],
    ['routing settings and the log prefix', "## A persona's routing settings\n`[slack] persona-routing: lost-message notice`"],
    ['persona channel and DM wording', 'Each persona lists its `channels`, each with a `delivery`, and a per-persona `dm.enabled` switch.'],
    ['frontmatter tool list', 'allowed-tools: [Read, Write, Edit, Bash, Glob]'],
    ["upgrade wording", 'Remove any token environment variables you exported for the previous version.'],
    ['a non-token environment variable', 'Your persona key is in the `CSCB_PERSONA` environment variable. export CSCB_CRON_DIR=~/cron'],
    ['the curl config header line', `  h='header = "Authorization: Bearer %s"\\n'`],
    ['a token-like name, as the README now words it', 'a token-like name is redacted there too'],
    ['"routes" as a verb', 'The server routes each Slack event to every persona that receives it.'],
    ['pasted agent-director `cwd` output', '{\n  "instance_id": "cscb_alpha",\n  "cwd": "/home/me/work",\n  "label": { "service": "cscb" }\n}'],
    ['the redaction wording, not the name rule', 'A config error never echoes a value that looks like a Slack token.'],
    ['the curl config header line, unindented', 'header = "Authorization: Bearer %s"'],
    ['unsaved-message loss', buildMessageNotSavedNotice('Alpha', 'U0SENDER1')],
    ['storage failure before acceptance', 'Messages that cannot be stored are lost after Slack stops retrying.'],
    ['corrupt queue records', 'An unreadable queued record is kept aside and will not be delivered.'],
    ['explicit downgrade loss', 'Drain the queue before downgrading, or accept that undelivered messages are lost.'],
    ['MCP wait without loss', 'Messages sent while MCP is down are kept; they are not lost.'],
    ['unreadable-record non-delivery', buildQueueRecordUnreadableNotice('Alpha', 2, '/state/queue/quarantined.jsonl')],
    ['conversation history loss', 'The transcript is missing; conversation history was lost.'],
    ['the clean-exit loop guard', 'the full 120s restart delay stands (the clean-exit loop guard: at most one clean-exit relaunch per session_restart_delay)'],
    ['the clean-exit check and its loop guard', 'A clean exit is relaunched about 3 s later; server.log shows the check and its loop guard.'],
    ['a persona held at a startup prompt', 'The persona is held at a startup prompt until the operator answers it.'],
    ['a choice that applies as written', "Each persona's `delivery` applies as written in a channel where another persona posts its permission prompts and notices."],
    ['plain-prose "invited"', 'A persona is silent in a channel its app was invited to: an app invited to a channel needs it listed.'],
    ['the current open-path label', `### ${code(PERSONA_OPEN_CHANNEL)}\n[slack] ${PERSONA_OPEN_CHANNEL}: …`],
    ['channel-delivery.json as a preserved reference', '`channel-delivery.json` is a preserved reference the current release does not read.'],
    ['channel_mode with its values', 'Set `channel_mode` to `"strict"` or `"open"`; absence defaults to strict.'],
    ['strict and open mode', 'In strict mode a persona serves its listed channels; in open mode, every eligible channel.'],
    ['bare "declarative"', 'The configuration is declarative: each persona lists its channels in the shared list.'],
    ['the current server log value', 'reason=open-refused and `open-refused`'],
  ])('%s is not flagged', (_label, text) => {
    expect(findTerms('sample', text, ALL_FORBIDDEN_TERMS).map(formatHit)).toEqual([])
  })

  const FILE = DELIVERY_WORDING_EXCEPTION.file
  /** A synthetic debugging skill: the section (with a subsection) between two other sections, then the removed configuration keys heading, which the skill's file must hold. */
  const skill = (earlier: string, entry: string, later: string) =>
    [
      '# Debugging', //                                  l.1
      '## Earlier', //                                   l.2
      earlier, //                                        l.3
      DELIVERY_WORDING_EXCEPTION.heading, //                       l.4
      entry, //                                          l.5
      '### Detail', //                                   l.6
      'Still inside: `default_route` is rejected.', //   l.7
      '## Later', //                                     l.8
      later, //                                          l.9
      REMOVED_KEYS_EXCEPTION.heading, //                 l.10
    ].join('\n')
  const ENTRY = '`routes`, `default_route` and `default_dm_session` are rejected.'

  test('inside the section, including its subsections, the three keys are allowed, not hits', () => {
    const { hits, allowed } = auditText(FILE, skill('-', ENTRY, '-'), ALL_FORBIDDEN_TERMS)
    expect(hits).toEqual([])
    expect(allowed.map((hit) => `${hit.line}: ${hit.term}`)).toEqual(['5: routes', '5: default_route', '7: default_route', '5: default_dm_session'])
  })

  test.each([
    ['just after the section', skill('-', ENTRY, 'Set `default_route`.'), `${FILE}:9: default_route`],
    ['just before the section', skill('Set `default_dm_session`.', ENTRY, '-'), `${FILE}:3: default_dm_session`],
  ])('a pre-persona key %s is a hit, with file and line', (_where, text, expected) => {
    const hits = auditText(FILE, text, ALL_FORBIDDEN_TERMS).hits.map(formatHit)
    expect(hits).toHaveLength(1)
    expect(hits[0].startsWith(expected)).toBe(true)
  })

  test('the same section in another skill exempts nothing', () => {
    const other = 'skills/other-skill/SKILL.md'
    const { hits, allowed } = auditText(other, skill('-', ENTRY, '-'), ALL_FORBIDDEN_TERMS)
    expect(allowed).toEqual([])
    expect(hits.map((hit) => `${hit.file}:${hit.line}: ${hit.term}`).sort()).toEqual(
      [`${other}:5: routes`, `${other}:5: default_route`, `${other}:7: default_route`, `${other}:5: default_dm_session`].sort(),
    )
  })

  test.each([
    ['a token variable', 'Unset SLACK_BOT_TOKEN too.', 'SLACK_BOT_TOKEN'],
    ['the access-control file', 'Delete access.json too.', 'access.json'],
    ['route-keyed wording', 'Each per-route setting is gone.', 'per-route'],
  ])('%s inside the section is a hit', (_label, line, term) => {
    const { hits } = auditText(FILE, skill('-', `${ENTRY}\n${line}`, '-'), ALL_FORBIDDEN_TERMS)
    expect(hits.map((hit) => `${hit.line}: ${hit.term}`)).toEqual([`6: ${term}`])
  })

  test.each([
    ['removed', (text: string) => text.replace(`${DELIVERY_WORDING_EXCEPTION.heading}\n`, '')],
    ['renamed', (text: string) => text.replace(DELIVERY_WORDING_EXCEPTION.heading, '## Legacy configuration')],
    ['moved to another level', (text: string) => text.replace(DELIVERY_WORDING_EXCEPTION.heading, `#${DELIVERY_WORDING_EXCEPTION.heading}`)],
  ])('with the heading %s, the audit fails naming it and exempts nothing', (_how, edit) => {
    expect(() => auditText(FILE, edit(skill('-', ENTRY, '-')), ALL_FORBIDDEN_TERMS)).toThrow(
      `${FILE} has no heading "${DELIVERY_WORDING_EXCEPTION.heading}"`,
    )
  })

  /** The two runbook exemptions, on a synthetic runbook page. */
  describe('the two runbook exemptions', () => {
    const README = RUNBOOK_DOC
    const SAVE = 'Keep a copy of `access.json`.'
    const RESTORE = 'Put back `access.json`.'
    type Parts = { earlier: string; inSwitchOver: string; between: string; inRollback: string; later: string; other: string }
    const EMPTY: Parts = { earlier: '-', inSwitchOver: '-', between: '-', inRollback: '-', later: '-', other: '-' }
    /**
     * A synthetic README: the switch-over section and the rollback section,
     * each with a step subsection, a section between them, one after them,
     * then another `##` section. Line numbers hold while each part is one line.
     */
    const readme = (parts: Partial<Parts>) => {
      const p = { ...EMPTY, ...parts }
      return [
        '# CSCB', //                                                  l.1
        '## Migration', //                                            l.2
        p.earlier, //                                                 l.3
        SWITCH_OVER_EXCEPTION.heading, //                             l.4
        p.inSwitchOver, //                                            l.5
        `#### ${stepHeadingPrefix(1)}Check the host`, //              l.6
        SAVE, //                                                      l.7
        '### Between the runbooks', //                                l.8
        p.between, //                                                 l.9
        ROLLBACK_EXCEPTION.heading, //                                l.10
        p.inRollback, //                                              l.11
        `#### ${stepHeadingPrefix(8)}Reinstall the previous CSCB`, // l.12
        RESTORE, //                                                   l.13
        '### Upgrading to personas', //                               l.14
        p.later, //                                                   l.15
        '## Troubleshooting',//                                      l.16
        p.other, //                                                   l.17
      ].join('\n')
    }

    test('inside either section, including its subsections, access.json is allowed, not a hit', () => {
      const { hits, allowed } = auditText(README, readme({ inSwitchOver: SAVE, inRollback: RESTORE }), ALL_FORBIDDEN_TERMS)
      expect(hits).toEqual([])
      expect(allowed.map((hit) => `${hit.line}: ${hit.term}`)).toEqual(['5: access.json', '7: access.json', '11: access.json', '13: access.json'])
    })

    test.each([
      ['just before the switch-over section', { earlier: SAVE }, `${README}:3: access.json`],
      ['between the two sections', { between: SAVE }, `${README}:9: access.json`],
      ['just after the rollback section', { later: RESTORE }, `${README}:15: access.json`],
      ['in another section', { other: RESTORE }, `${README}:17: access.json`],
    ] as const)('access.json %s is a hit, with file and line', (_where, parts, expected) => {
      const hits = auditText(README, readme(parts), ALL_FORBIDDEN_TERMS).hits.map(formatHit)
      expect(hits).toHaveLength(1)
      expect(hits[0].startsWith(expected)).toBe(true)
    })

    const OTHER_TERMS = [
      ['a token variable', 'Unset SLACK_APP_TOKEN too.', 'SLACK_APP_TOKEN'],
      ['the other token variable', 'Set SLACK_BOT_TOKEN again.', 'SLACK_BOT_TOKEN'],
      ['an export of a token variable', 'export MY_TOKEN="<bot token>"', 'an export of a token variable'],
      ['access-control wording', 'It holds the access control list.', 'access-control wording'],
      ['a pre-persona key', 'Put `default_route` back.', 'default_route'],
    ] as const

    /** Each section with the synthetic README carrying `line` just inside it, and the line number `line` lands on. */
    const WITH_LINE_INSIDE: [section: string, build: (line: string) => string, lineNumber: number][] = [
      ['switch-over', (line) => readme({ inSwitchOver: `${SAVE}\n${line}`, inRollback: RESTORE }), 6],
      ['rollback', (line) => readme({ inSwitchOver: SAVE, inRollback: `${RESTORE}\n${line}` }), 12],
    ]

    test.each(WITH_LINE_INSIDE.flatMap(([section, build, lineNumber]) => OTHER_TERMS.map(([label, line, term]) => [label, section, build(line), `${lineNumber}: ${term}`] as const)))(
      '%s inside the %s section is a hit',
      (_label, _section, text, expected) => {
        expect(auditText(README, text, ALL_FORBIDDEN_TERMS).hits.map((hit) => `${hit.line}: ${hit.term}`)).toEqual([expected])
      },
    )

    test('the same headings in a skill exempt nothing', () => {
      const other = 'skills/other-skill/SKILL.md'
      const { hits, allowed } = auditText(other, readme({ inSwitchOver: SAVE, inRollback: RESTORE }), ALL_FORBIDDEN_TERMS)
      expect(allowed).toEqual([])
      expect(hits.map((hit) => `${hit.file}:${hit.line}: ${hit.term}`)).toEqual(
        [5, 7, 11, 13].map((line) => `${other}:${line}: access.json`),
      )
    })

    test.each(
      RUNBOOK_EXCEPTIONS.flatMap(({ heading }) => [
        ['removed', heading, (text: string) => text.replace(`${heading}\n`, '')],
        ['renamed', heading, (text: string) => text.replace(heading, '### A runbook')],
        ['moved to another level', heading, (text: string) => text.replace(heading, `#${heading}`)],
      ] as const),
    )('with the heading %s (%s), the audit fails naming it and exempts nothing', (_how, heading, edit) => {
      const edited = edit(readme({ inSwitchOver: SAVE, inRollback: RESTORE }))
      expect(edited).not.toBe(readme({ inSwitchOver: SAVE, inRollback: RESTORE }))
      expect(() => auditText(README, edited, ALL_FORBIDDEN_TERMS)).toThrow(`${README} has no heading "${heading}"`)
    })
  })

  /** The removed configuration keys exemption, on a synthetic debugging skill. */
  describe('the removed configuration keys exemption', () => {
    const HEADING = REMOVED_KEYS_EXCEPTION.heading
    const NAMES = 'Remove `allow_invited_channels`; "fungible mode" is now open mode.'
    /**
     * A synthetic debugging skill: the entry between two `###` siblings under
     * one `##` section, with a `####` subsection, then another `##` section.
     * Line numbers hold while each part is one line.
     */
    const skill = (before: string, entry: string, after: string) =>
      [
        '# Debugging', //                               l.1
        '## Configuration rejections', //               l.2
        '### Persona entries', //                       l.3
        before, //                                      l.4
        HEADING, //                                     l.5
        entry, //                                       l.6
        '#### Detail', //                               l.7
        'Move `invited.permission_prompts` too.', //    l.8
        '### Across personas', //                       l.9
        after, //                                       l.10
        '## Pre-persona configuration', //              l.11
      ].join('\n')

    test('inside the section, including its subsections, the removed names are allowed, not hits', () => {
      const { hits, allowed } = auditText(DEBUG_SKILL_FILE, skill('-', NAMES, '-'), ALL_FORBIDDEN_TERMS)
      expect(hits).toEqual([])
      expect(allowed.map((hit) => `${hit.line}: ${hit.term}`)).toEqual(['6: allow_invited_channels', '8: invited.permission_prompts', '6: fungible'])
    })

    test.each([
      ['just before the section', skill(NAMES, NAMES, '-'), 4],
      ['just after its next ### sibling', skill('-', NAMES, NAMES), 10],
    ])('a removed name %s is a hit, with file and line', (_where, text, line) => {
      expect(auditText(DEBUG_SKILL_FILE, text, ALL_FORBIDDEN_TERMS).hits.map(formatHit).map((hit) => hit.slice(0, hit.indexOf(' ('))).sort()).toEqual(
        [`${DEBUG_SKILL_FILE}:${line}: allow_invited_channels`, `${DEBUG_SKILL_FILE}:${line}: fungible`],
      )
    })

    test('the same section in another skill exempts nothing', () => {
      const other = 'skills/other-skill/SKILL.md'
      const { hits, allowed } = auditText(other, skill('-', NAMES, '-'), ALL_FORBIDDEN_TERMS)
      expect(allowed).toEqual([])
      expect(hits.map((hit) => `${hit.file}:${hit.line}: ${hit.term}`)).toEqual(
        [`${other}:6: allow_invited_channels`, `${other}:8: invited.permission_prompts`, `${other}:6: fungible`],
      )
    })

    test.each([
      ['a token variable', 'Unset SLACK_BOT_TOKEN too.', 'SLACK_BOT_TOKEN'],
      ['the access-control file', 'Delete access.json too.', 'access.json'],
      ['a pre-persona key', 'Remove `default_route` too.', 'default_route'],
    ])('%s inside the section is a hit', (_label, line, term) => {
      const { hits } = auditText(DEBUG_SKILL_FILE, skill('-', `${NAMES}\n${line}`, '-'), ALL_FORBIDDEN_TERMS)
      expect(hits.map((hit) => `${hit.line}: ${hit.term}`)).toEqual([`7: ${term}`])
    })

    test.each([
      ['removed', (text: string) => text.replace(`${HEADING}\n`, '')],
      ['renamed', (text: string) => text.replace(HEADING, '### Old configuration keys')],
      ['moved to another level', (text: string) => text.replace(HEADING, `#${HEADING}`)],
    ])('with the heading %s, the audit fails naming it and exempts nothing', (_how, edit) => {
      const edited = edit(skill('-', NAMES, '-'))
      expect(edited).not.toBe(skill('-', NAMES, '-'))
      expect(() => auditText(DEBUG_SKILL_FILE, edited, ALL_FORBIDDEN_TERMS)).toThrow(`${DEBUG_SKILL_FILE} has no heading "${HEADING}"`)
    })
  })
})

// ---------------------------------------------------------------------------
// the README's receiving section
// ---------------------------------------------------------------------------

/**
 * Every `via` value, with the README row that delivers it.
 * src/delivery-decision.ts exports only `type Via`, no runtime list, so the
 * list is written out here; typing it `Record<Via, …>` fails the typecheck
 * when a value is added to or removed from `Via` until this list follows.
 */
const VIA_ROWS: Record<Via, string> = {
  dm: 'Direct message',
  mention: 'Direct @mention',
  broadcast: '`@here` / `@channel` broadcast',
  thread: 'Reply in a thread the bot is in',
  receive_all_shared: 'Every message, shared channel',
  receive_all: 'Every message, this persona alone',
}
const VIA_VALUES = Object.keys(VIA_ROWS) as Via[]

const RECEIVING_HEADING = '## How a persona receives messages'

/** The two injected kinds' rows in the receiving table: they carry no `via`. */
const INJECTED_ROWS = ['Scheduled prompt', '`/interject` message']

/** Every pipe table in `section`, each as its header cells and body rows (the `|---|` line skipped). */
function pipeTables(section: string): { header: string[]; rows: string[][] }[] {
  const tables: { header: string[]; rows: string[][] }[] = []
  let block: string[] = []
  for (const line of [...section.split('\n'), '']) {
    if (line.trimStart().startsWith('|')) {
      block.push(line)
      continue
    }
    if (block.length > 0) {
      const [header, , ...rows] = block.map(tableCells)
      tables.push({ header, rows })
      block = []
    }
  }
  return tables
}

describe(`${BOTS_DOC} "${RECEIVING_HEADING}"`, () => {
  const bots = readRepoFile(BOTS_DOC)
  const section = () => requiredSection(bots, RECEIVING_HEADING, BOTS_DOC)

  /**
   * The section's table of the ways a message reaches a persona: the one
   * table whose first column is `Kind` and that has a `` `via` `` column.
   * Throws naming what is missing, so the row cases never pass on nothing.
   */
  function kindsTable(): { viaColumn: number; rows: string[][] } {
    const tables = pipeTables(section()).filter((t) => t.header[0] === 'Kind' && t.header.includes('`via`'))
    if (tables.length !== 1) {
      throw new Error(`${BOTS_DOC} "${RECEIVING_HEADING}" must hold one table with a Kind column and a \`via\` column; found ${tables.length}`)
    }
    return { viaColumn: tables[0].header.indexOf('`via`'), rows: tables[0].rows }
  }

  /** The `via` cell of the one row whose Kind cell is `label`; throws when there is no such row or more than one. */
  function viaCell(label: string): string {
    const { viaColumn, rows } = kindsTable()
    const matches = rows.filter((row) => row[0] === label)
    if (matches.length !== 1) throw new Error(`${BOTS_DOC} "${RECEIVING_HEADING}": ${matches.length} rows of kind "${label}", expected 1`)
    return matches[0][viaColumn] ?? ''
  }

  test.each(VIA_VALUES.map((via) => [via, VIA_ROWS[via]] as const))(
    'the table row for `%s` (%s) shows exactly that via value as a code span',
    (via, label) => {
      expect(codeSpans(viaCell(label))).toEqual([via])
    },
  )

  test.each(INJECTED_ROWS)('the injected kind %s has a table row showing no via value', (label) => {
    expect(codeSpans(viaCell(label))).toEqual([])
  })

  test('the table contains each delivery reason and injected kind exactly once', () => {
    const { viaColumn, rows } = kindsTable()
    // The Reaction Notice row's `reaction` is a tag value outside the message `Via` union.
    expect(rows.map(row => row[0]).sort()).toEqual([...Object.values(VIA_ROWS), ...INJECTED_ROWS, 'Reaction Notice'].sort())
    expect(rows.flatMap(row => codeSpans(row[viaColumn] ?? '')).sort()).toEqual([...VIA_VALUES, 'reaction'].sort())
  })

  test('the receiving explanation includes thread precedence and no obsolete denial of thread following', () => {
    const text = flat(section())
    const precedence = text.match(/The first applicable `via` wins[^.]+/)?.[0] ?? ''
    expect(codeSpans(precedence)).toEqual(['via', ...VIA_VALUES])
    expect(text).not.toMatch(/(?:do(?:es)? not|never|no) (?:add |support )?thread following/i)
  })

  test.each([
    ['the scheduled prompt', /\bscheduled\s+prompt\b/i],
    ['the `/interject` message', /`\/interject`\s+message\b/i],
    ['that injected messages carry no `via`', /\bno\s+`via`/i],
  ])('names %s', (_label, pattern) => {
    expect(flat(section())).toMatch(pattern)
  })

  test('no "Messages a bot receives" heading remains in any user doc', () => {
    expect(USER_DOC_FILES.flatMap((doc) => headings(readRepoFile(doc)).filter((h) => /messages a bot receives/i.test(h.title)).map((h) => `${doc}: ${h.text}`))).toEqual([])
  })
})

/** A thread reason describes a thread this bot is in, without an audience promise. */
function threadAudienceProblems(text: string): string[] {
  const checks: Array<[string, RegExp]> = [
    ['whole-channel audience', /(?:every|all) messages? (?:in|from) (?:the|this) channel|(?:whole|entire) channel/i],
    ['exclusive audience', /(?:only|just) (?:you|this persona) (?:receiv|participat|follow)|(?:exclusive|sole) (?:recipient|audience|participant)/i],
  ]
  return checks.filter(([, pattern]) => pattern.test(text)).map(([label]) => label)
}

describe('exported thread reason wording', () => {
  test.each([
    ['MCP instructions', (): string => MCP_INSTRUCTIONS],
    ['tag description', (): string => TAG_DESCRIPTION],
    ['persona example', (): string => readRepoFile('skills/EXAMPLE_CLAUDE.md')],
    ['reply reference', (): string => operatorText('docs/bots.md')],
  ] as const)('%s requires choosing a reply place and explains both values', (_name, read) => {
    const text = read()
    for (const term of ['reply_in', 'channel', 'thread', 'thread_ts', 'DM', 'files']) expect(text).toContain(term)
    expect(text).not.toMatch(/thread_ts when it has one|thread_ts` when it arrived|in `?thread_ts`? if given|otherwise in a thread under the first text message/)
  })

  const surfaces = [['MCP instructions', MCP_INSTRUCTIONS], ['tag description', TAG_DESCRIPTION]] as const
  const meaning = /a reply in a thread the bot is in/i

  test.each(surfaces)('%s explains a reply in a thread the bot is in without promising a channel or exclusive audience', (_name, text) => {
    const clause = text.match(/(?:thread =|via="thread" means)\s*([^\n]*?)(?=;\s*\w+ =|\n|$)/)?.[1] ?? ''
    expect(clause).toMatch(meaning)
    expect(threadAudienceProblems(clause)).toEqual([])
  })

  test('the MCP instruction budget still holds', () => {
    expect(MCP_INSTRUCTIONS.length).toBeLessThanOrEqual(MCP_INSTRUCTIONS_MAX_CHARS)
  })

  test('the MCP instructions explain the thread delivery choice with the exported gloss', () => {
    expect(MCP_INSTRUCTIONS).toContain(`thread_hybrid ${THREAD_HYBRID_GLOSS}`)
    expect(SET_CHANNEL_DELIVERY_DELIVERY_DESCRIPTION).toContain(`"thread_hybrid" ${THREAD_HYBRID_GLOSS}`)
  })

  test.each([
    ['all messages in the channel', 'whole-channel audience'],
    ['the entire channel', 'whole-channel audience'],
    ['only this persona receives it', 'exclusive audience'],
    ['just you participate', 'exclusive audience'],
    ['an exclusive recipient', 'exclusive audience'],
  ])('the audience audit rejects %s even beside the thread explanation', (claim, problem) => {
    expect(threadAudienceProblems(`A reply in a thread the bot is in; ${claim}.`)).toEqual([problem])
  })

  test('the thread meaning is required, not just a thread label or the former participation wording', () => {
    expect('thread = an unmentioned reply').not.toMatch(meaning)
    expect('thread = a reply delivered because another persona participates in that thread').not.toMatch(meaning)
  })

  test.each(surfaces)('%s rejects reverting to the former participation wording', (_name, text) => {
    expect(text).toMatch(meaning)
    const reverted = text.replace(meaning, 'a reply delivered because this persona participates in that thread')
    expect(reverted).not.toBe(text)
    expect(reverted).not.toMatch(meaning)
  })

  test('the receiving row retains Slack attributes and reminder eligibility without an audience promise', () => {
    const row = kindRowOf('thread')(referenceText())
    expect(tableCells(row).slice(2)).toEqual(['Slack attributes', '`thread`', 'Yes'])
    expect(threadAudienceProblems(row)).toEqual([])
  })

  /** Wording of following a thread by participation, paused and resumed by a delivery change. */
  const PARTICIPATION_WORDING = /\b(?:participat|paus|resum)\w*/gi

  test('the receiving row names no participation, pause or resume', () => {
    expect(kindRowOf('thread')(referenceText()).match(PARTICIPATION_WORDING)).toBeNull()
  })

  test.each([
    'It participates once it accepts a direct @mention.',
    '`mentions` or `all` pauses following.',
    '`thread_hybrid` resumes it.',
  ])('self-check: the receiving row with "%s" added fails the participation check', (sentence) => {
    const text = referenceText()
    const edited = withLineEdited(text, (line) => line.startsWith(`| ${VIA_ROWS.thread} |`), (line) => line.replace(' A thread\'s channel message', ` ${sentence} A thread's channel message`))
    expect(kindRowOf('thread')(edited).match(PARTICIPATION_WORDING)).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// (shipped-docs leg): no reload wording in the MCP instructions
// ---------------------------------------------------------------------------

// `RELOAD_TERMS` (tests/test-helpers/reload-terms.ts) is the list the CLI and
// MCP tool-list cases use too. The README and the skills may describe the
// gesture and are not checked.
describe('the MCP instructions carry no reload wording', () => {
  test.each(RELOAD_TERMS.map((term) => [String(term), term] as const))('%s is absent', (_label, term) => {
    const text = mcpInstructionsText()
    expect(typeof term === 'string' ? text.includes(term) : term.test(text)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// (shipped-docs leg): clear-latch is not offered to a bot
// ---------------------------------------------------------------------------

// `CLEAR_LATCH_TERMS` (tests/test-helpers/clear-latch-terms.ts) is the list the
// tool-list and notice-text cases use too. The command is the operator's: the
// README and the debugging skill describe it, so they are not read here and the
// command is not one of `FORBIDDEN_TERMS`; the manifest, the crontable header
// and the CLI usage text are not read either.
describe('the MCP instructions and the Reply Guard reminder do not name operator commands', () => {
  const BOT_FACING_TEXTS: [name: string, read: () => string][] = [
    [MCP_INSTRUCTIONS_NAME, mcpInstructionsText],
    [`${REPLY_REMINDER_FILE} (reminder text)`, replyReminderText],
  ]

  test.each(BOT_FACING_TEXTS.flatMap(([name, read]) => CLEAR_LATCH_TERMS.map((term) => [name, term, read] as const)))(
    '%s: %s is absent',
    (_name, term, read) => {
      expect(clearLatchTermsIn(read()).filter((found) => found === term)).toEqual([])
    },
  )
  test.each(BOT_FACING_TEXTS.flatMap(([name, read]) => ABANDON_MESSAGE_TERMS.map(term => [name, term, read] as const)))(
    '%s: %s is absent', (_name, term, read) => {
      expect(abandonMessageTermsIn(read()).filter(found => found === term)).toEqual([])
    },
  )
  test.each(BOT_FACING_TEXTS.flatMap(([name, read]) => ABANDON_MESSAGE_TERMS.map(term => [name, term, read] as const)))(
    '%s: planted %s is detected regardless of letter case', (_name, term, read) => {
      expect(abandonMessageTermsIn(`${read()} ${term.toUpperCase()}`)).toContain(term)
    },
  )
})

// ---------------------------------------------------------------------------
// The agent-director refusal classes point to the switch-over runbook
// ---------------------------------------------------------------------------

/** The older Phase 1/client-minimum classes retain their own recovery runbook. */
const PHASE1_REFUSAL_LABELS: string[] = [AD_BELOW_PHASE1_FLOOR, AD_SYSTEM_INSTALL_TOO_OLD]
const REFUSAL_LABELS: string[] = [...PHASE1_REFUSAL_LABELS, AD_BELOW_AGENT_DELIVERY_FLOOR]

/** Main Agent rulings 1 and 2: exact references, only in the new class and its runtime subsection. */
const AGENT_DELIVERY_DOC_LINK = `[${AGENT_DELIVERY_RUNBOOK_SECTION_TITLE}]${docLink(DEBUG_SKILL_FILE, AGENT_DELIVERY_RUNBOOK_DOC, headingSlug(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE))}`
const AGENT_DELIVERY_DOC_REFERENCES = [AGENT_DELIVERY_RUNBOOK_SPAN, AGENT_DELIVERY_DOC_LINK] as const

function withoutAgentDeliveryDocReferences(text: string): string {
  return withoutAgentDeliveryRunbookSpan(text).replace(AGENT_DELIVERY_DOC_LINK, '')
}

/** The debugging skill's list of every `startup-errors.log` class, which docs/troubleshooting.md's short "Startup errors" section points to. */
const SKILL_STARTUP_ERRORS_HEADING = '## Startup errors (`startup-errors.log`)'

/** The debugging skill's section holding each docs/troubleshooting.md entry in full, one `### Symptom: <title>` each. */
const SYMPTOM_REFERENCE_HEADING = '## Symptom reference'
const SYMPTOM_PREFIX = '### Symptom: '

/** The debugging skill's full load-time rules, under "## Configuration rejections"; docs/configuration.md keeps a summary. */
const SKILL_LOAD_TIME_RULES_HEADING = '### The load-time rules'

/** A link from the debugging skill to the runbook doc, as the skill writes it (`../../docs/migration.md`). */
const SKILL_RUNBOOK_LINK = relative(dirname('skills/debug-slack-channel-bots/SKILL.md'), PHASE1_RUNBOOK_DOC)

/** The debugging skill's section holding the refusal entries, which its triage points to. */
const REFUSAL_SECTION_TITLE = 'The server refuses the agent-director binary at start'

/**
 * The list item in `section` that opens with the label as a code span
 * (`- \`label\` — …`), with any indented continuation lines, whitespace
 * collapsed. Throws naming the label unless exactly one item opens with it.
 */
function labelItem(section: string, label: string, where: string): string {
  const lines = section.split('\n')
  const starts = lines.flatMap((line, i) => (line.startsWith(`- \`${label}\``) ? [i] : []))
  if (starts.length !== 1) throw new Error(`${where}: ${starts.length} list items open with \`${label}\`, expected 1`)
  const item = [lines[starts[0]]]
  for (const line of lines.slice(starts[0] + 1)) {
    if (!/^\s+\S/.test(line)) break
    item.push(line)
  }
  return flat(item.join('\n'))
}

/** The debugging skill's section for a stop by the runtime re-check, under the refusal section. */
const RUNTIME_STOP_HEADING = '### Found while the server was running'

/** `RUNBOOK_COMMAND_SPANS`' key for the debugging skill's runtime-stop remedy. */
const RUNTIME_STOP_REMEDY = "the debugging skill's runtime-stop remedy"

/**
 * Ruling C-1: the backticked agent-director
 * command lines an operator text may carry where `UPGRADE_FORMS` applies,
 * each removed exactly (that span, as written) before the forms are applied;
 * any other backticked agent-director command line there still fails. No
 * pattern is narrowed. The runbook's refusal block and the debugging skill's
 * runtime-stop remedy (under `RUNTIME_STOP_HEADING`, and only there) name the
 * process `agent-director serve` among those stopped around the binary change
 * (HO C15); step 1's version item runs
 * `agent-director version`.
 */
const RUNBOOK_COMMAND_SPANS: Record<'refusal block' | "step 1's version item" | typeof RUNTIME_STOP_REMEDY, string> = {
  'refusal block': code('agent-director serve'),
  "step 1's version item": code('agent-director version'),
  [RUNTIME_STOP_REMEDY]: code('agent-director serve'),
}

/**
 * The debugging skill's refusal section, flattened, with ruling C-1's span
 * removed from its `RUNTIME_STOP_HEADING` subsection only: the text
 * `UPGRADE_FORMS` is applied to. Throws naming a missing section or
 * subsection.
 */
/** Only a complete new-class runtime diagnostic authorizes its own upgrade sentence. */
function withoutCodexRuntimeAdvice(text: string): string {
  const found = buildBelowCodexBotsFloorMessage({ foundVersion: PRE_CODEX_BOTS_AD_VERSION, binaryPath: '/test/bin/agent-director' }, FOUND_BY_RUNTIME_RECHECK)
  return flat(text).replace(flat(found), flat(found).replace(CODEX_BOTS_UPGRADE_INSTRUCTION, ''))
}
function withoutCodexStartupAdvice(text: string): string {
  const range = sectionRange(text, classHeading(AD_BELOW_CODEX_BOTS_FLOOR))
  if (!range) return text
  const lines = text.split('\n')
  // Only one exact sentence is admitted; duplicates or near-misses remain visible.
  const body = lines.slice(range.start, range.end).join('\n').replace(CODEX_BOTS_UPGRADE_INSTRUCTION, '')
  return [...lines.slice(0, range.start), body, ...lines.slice(range.end)].join('\n')
}

function refusalSectionForUpgradeForms(skill: string): string {
  const section = requiredSection(skill, `## ${REFUSAL_SECTION_TITLE}`, DEBUG_SKILL_FILE)
  const range = sectionRange(section, RUNTIME_STOP_HEADING)
  if (range === undefined) throw new Error(`${DEBUG_SKILL_FILE}, under "## ${REFUSAL_SECTION_TITLE}", has no heading "${RUNTIME_STOP_HEADING}"`)
  const lines = section.split('\n')
  const remedy = withoutCodexRuntimeAdvice(withoutAgentDeliveryDocReferences(withoutAllowedSpan(flat(lines.slice(range.start, range.end).join('\n')), RUNTIME_STOP_REMEDY)))
  const body = withoutCodexStartupAdvice([...lines.slice(0, range.start), remedy, ...lines.slice(range.end)].join('\n'))
  const entry = sectionRange(body, classHeading(AD_BELOW_AGENT_DELIVERY_FLOOR))
  if (entry === undefined) return flat(body)
  const parts = body.split('\n')
  return flat([...parts.slice(0, entry.start), withoutAgentDeliveryDocReferences(parts.slice(entry.start, entry.end).join('\n')), ...parts.slice(entry.end)].join('\n'))
}

/** The label of `UPGRADE_FORMS`' re-install row (ruling); throws when the helper has no such row. */
const REINSTALL_FORM: string = (() => {
  const row = UPGRADE_FORMS.find(([label]) => /\bre-install\b/i.test(label))
  if (row === undefined) throw new Error('UPGRADE_FORMS has no re-install row')
  return row[0]
})()

describe('the agent-director refusal classes name their recovery sections', () => {
  const debugSkill = operatorText(DEBUG_SKILL_FILE)
  const runbooks = operatorText(RUNBOOK_DOC)
  const runbookAnchor = headingSlug(PHASE1_RUNBOOK_SECTION_TITLE)
  const debugEntry = (label: string) => flat(requiredSection(debugSkill, classHeading(label), DEBUG_SKILL_FILE))
  const readmeItem = (label: string) =>
    labelItem(requiredSection(debugSkill, SKILL_STARTUP_ERRORS_HEADING, DEBUG_SKILL_FILE), label, `${DEBUG_SKILL_FILE} "${SKILL_STARTUP_ERRORS_HEADING}"`)

  describe(DEBUG_SKILL_FILE, () => {
    test.each(REFUSAL_LABELS)('has a `###` entry headed by `%s`', (label) => {
      expect(headings(debugSkill).filter((h) => classHeading(label).test(h.text))).toHaveLength(1)
    })

    test.each(REFUSAL_LABELS)('the `%s` entry sits under the refusal section', (label) => {
      const parent = sectionRange(debugSkill, `## ${REFUSAL_SECTION_TITLE}`)
      const entry = sectionRange(debugSkill, classHeading(label))
      expect(parent).toBeDefined()
      expect(entry).toBeDefined()
      expect(entry!.start).toBeGreaterThan(parent!.start)
      expect(entry!.end).toBeLessThanOrEqual(parent!.end)
    })

    test.each(REFUSAL_LABELS)('the `%s` entry names the runbook section by its title', (label) => {
      expect(debugEntry(label)).toContain(label === AD_BELOW_AGENT_DELIVERY_FLOOR ? AGENT_DELIVERY_RUNBOOK_SECTION_TITLE : PHASE1_RUNBOOK_SECTION_TITLE)
    })

    test.each(UPGRADE_FORMS.map(([form, pattern]) => [form, pattern] as const))(
      `the refusal section carries no %s, once the runtime-stop remedy's ${RUNBOOK_COMMAND_SPANS[RUNTIME_STOP_REMEDY]} span is removed (ruling C-1)`,
      (_form, pattern) => {
        expect(refusalSectionForUpgradeForms(debugSkill)).not.toMatch(pattern)
      },
    )

    describe(`self-checks (ruling C-1): the ${RUNBOOK_COMMAND_SPANS[RUNTIME_STOP_REMEDY]} span is removed only inside "${RUNTIME_STOP_HEADING}"`, () => {
      /** A synthetic debugging skill: the refusal section, a class entry, then the runtime-stop subsection. */
      const skill = (entry: string, remedy: string) =>
        [`## ${REFUSAL_SECTION_TITLE}`, 'Intro.', `### \`${AD_BELOW_PHASE1_FLOOR}\``, entry, RUNTIME_STOP_HEADING, remedy, '## Later', 'Out.'].join('\n')
      const SPAN = RUNBOOK_COMMAND_SPANS[RUNTIME_STOP_REMEDY]
      test.each([
        ['the span in the remedy only', skill('Fix: follow the block.', `Stop every process (${SPAN} included).`), []],
        ['the span in the class entry', skill(`Fix: restart ${SPAN}.`, 'Stop everything.'), ['backticked agent-director command line']],
        ['another backticked agent-director command in the remedy', skill('Fix: follow the block.', `Stop every process (${SPAN} included), then run \`agent-director upgrade\`.`), ['backticked agent-director command line', 'upgrade wording']],
        ['the span with arguments in the remedy', skill('Fix: follow the block.', `Restart ${code('agent-director serve --port 1')}.`), ['backticked agent-director command line']],
      ] as const)('%s', (_label, text, forms) => {
        expect(upgradeFormsIn(refusalSectionForUpgradeForms(text)).sort()).toEqual([...forms].sort())
      })

      test(`a skill with no "${RUNTIME_STOP_HEADING}" heading throws naming it`, () => {
        expect(() => refusalSectionForUpgradeForms(`## ${REFUSAL_SECTION_TITLE}\nIntro.\n`)).toThrow(RUNTIME_STOP_HEADING)
      })
    })

    test('the triage points to the refusal section by an anchor that resolves', () => {
      const anchor = headingSlug(REFUSAL_SECTION_TITLE)
      expect(markdownLinks(debugSkill).filter((link) => link.path === '').map((link) => link.anchor)).toContain(anchor)
      expect(headingAnchors(debugSkill)).toContain(anchor)
    })
  })

  describe(`${DEBUG_SKILL_FILE} "${SKILL_STARTUP_ERRORS_HEADING}"`, () => {
    // Each refusal's facts live once, in its `###` entry; the list's line links it.
    test.each(REFUSAL_LABELS)('the `%s` line links its entry, which names the runbook section by its title', (label) => {
      expect(readmeItem(label)).toContain(`(#${headingSlug(code(label))})`)
      expect(debugEntry(label)).toContain(label === AD_BELOW_AGENT_DELIVERY_FLOOR ? AGENT_DELIVERY_RUNBOOK_SECTION_TITLE : PHASE1_RUNBOOK_SECTION_TITLE)
    })

    test.each(REFUSAL_LABELS.flatMap((label) => UPGRADE_FORMS.map(([form, pattern]) => [label, form, pattern] as const)))(
      'the `%s` line and its entry carry no %s',
      (label, _form, pattern) => {
        expect(readmeItem(label)).not.toMatch(pattern)
        expect(label === AD_BELOW_AGENT_DELIVERY_FLOOR ? withoutAgentDeliveryDocReferences(debugEntry(label)) : debugEntry(label)).not.toMatch(pattern)
      },
    )
  })

  // gate: the section the refusals name exists once, under
  // `## Migration`, and every link into it resolves.
  test(`exactly one heading of the user docs carries the title every refusal names, a \`###\` under \`## Migration\` in ${RUNBOOK_DOC}`, () => {
    expect(runbookTitleProblems(runbooks)).toEqual([])
    expect(USER_DOC_FILES.filter((doc) => doc !== RUNBOOK_DOC && headings(readRepoFile(doc)).some((h) => h.title === PHASE1_RUNBOOK_SECTION_TITLE))).toEqual([])
  })

  test(`every link from the user docs, ${CONTRIBUTING_FILE}, ${DEBUG_SKILL_FILE} and ${INSTALL_SKILL_FILE} into the runbook section resolves to a heading in it`, () => {
    const texts: [string, string][] = [...USER_DOC_FILES, CONTRIBUTING_FILE, DEBUG_SKILL_FILE, INSTALL_SKILL_FILE].map((file): [string, string] => [file, operatorText(file)])
    const { checked, broken } = runbookLinkProblems(runbooks, texts)
    expect(broken).toEqual([])
    expect(checked).toContain(`${RUNBOOK_DOC} -> #${runbookAnchor}`)
    expect(checked).toContain(`README.md -> #${headingSlug(MIGRATION_HEADING.slice(3))}`)
  })

  test.each([
    ['renamed', (text: string) => text.replace(`### ${PHASE1_RUNBOOK_SECTION_TITLE}\n`, '### Switching over\n')],
    ['re-levelled', (text: string) => text.replace(`### ${PHASE1_RUNBOOK_SECTION_TITLE}\n`, `#### ${PHASE1_RUNBOOK_SECTION_TITLE}\n`)],
  ])('self-check: with the runbook heading %s, the title case and the link case both fail', (_how, edit) => {
    const edited = edit(runbooks)
    expect(edited).not.toBe(runbooks)
    expect(runbookTitleProblems(edited)).not.toEqual([])
    expect(runbookLinkProblems(edited, [[RUNBOOK_DOC, edited]]).broken).toContain(`${RUNBOOK_DOC} -> #${runbookAnchor}`)
  })

  test.each(UPGRADE_FORMS)('self-check: the %s pattern matches its synthetic string', (_form, pattern, sample) => {
    expect(flat(sample)).toMatch(pattern)
  })

  test('self-check: no pattern matches the runbook pointer itself', () => {
    const pointer = flat(`Follow the ${RUNBOOK_DOC} section "${PHASE1_RUNBOOK_SECTION_TITLE}" from its block "${REFUSAL_BLOCK_HEADING}"; the new CSCB is started only as step 10 starts it.`)
    expect(UPGRADE_FORMS.filter(([, pattern]) => pattern.test(pointer)).map(([form]) => form)).toEqual([])
  })

  // The re-install row ( ruling, HO C8): it flags each
  // re-install advice the install and startup texts gave, and neither the
  // remedies that replaced them nor re-installing a Slack app or CSCB.
  test.each([
    'Reinstall agent-director from npm and retry.',
    'Diagnose with the install-cscb skill or re-install agent-director.',
    "Run: reinstall a matching 'agent-director' version.",
    'check or reinstall the `agent-director` npm package',
    'Re-install agent-director as the correct user or remove the mismatched file.',
  ])('self-check: the re-install row flags the old advice "%s"', (text) => {
    expect(upgradeFormsIn(flat(text))).toContain(REINSTALL_FORM)
  })

  test.each([
    ['the client-package remedy', CLIENT_PACKAGE_REMEDY],
    ['the publishing-host pointer', PUBLISHING_HOST_BLOCK_POINTER],
    ['re-installing a Slack app', 'Re-install the app to the workspace, then restart agent-director.'],
    ['reinstalling CSCB', 'reinstall CSCB from the version step 1 recorded'],
  ])('self-check: the re-install row does not flag %s', (_name, text) => {
    expect(upgradeFormsIn(flat(text))).not.toContain(REINSTALL_FORM)
  })

  test('self-check: a startup-errors item missing its label fails naming the label', () => {
    expect(() => labelItem('- `other-class` — text', AD_BELOW_PHASE1_FLOOR, 'fixture')).toThrow(`0 list items open with \`${AD_BELOW_PHASE1_FLOOR}\``)
  })

  test('self-check: a startup-errors item takes its indented continuation lines and stops at the next item', () => {
    const fixture = `- \`${AD_BELOW_PHASE1_FLOOR}\` — first\n  second\n- \`next\` — third`
    expect(labelItem(fixture, AD_BELOW_PHASE1_FLOOR, 'fixture')).toBe(`- \`${AD_BELOW_PHASE1_FLOOR}\` — first second`)
  })
})

describe('the runtime re-check\'s pointer names a debug skill section that exists', () => {
  test(`${DEBUG_SKILL_PATH} has exactly one heading titled "${DEBUG_SKILL_RUNTIME_STOP_SECTION_TITLE}"`, () => {
    const titles = headings(readRepoFile(DEBUG_SKILL_PATH)).map((h) => h.title)
    expect(titles.filter((title) => title === DEBUG_SKILL_RUNTIME_STOP_SECTION_TITLE)).toHaveLength(1)
  })
})

/** The section of `RUNBOOK_DOC` the runbooks sit under. */
const MIGRATION_HEADING = '## Migration'

/** The switch-over section's heading as `RUNBOOK_DOC` writes it: a `###` under `## Migration`. */
const SWITCH_OVER_HEADING = `### ${PHASE1_RUNBOOK_SECTION_TITLE}`

/** The README section the switch-over runbook replaced: no user-doc heading carries it and no link reaches it. */
const GONE_TITLE = 'First start on a host with running bots'

/**
 * What is wrong with the `RUNBOOK_DOC` heading the refusals name ( gate,
 *): exactly one heading carries `PHASE1_RUNBOOK_SECTION_TITLE`,
 * at `###`, inside `## Migration`. Pure; `[]` when all holds.
 */
function runbookTitleProblems(readme: string): string[] {
  const titled = headings(readme).filter((h) => h.title === PHASE1_RUNBOOK_SECTION_TITLE)
  if (titled.length !== 1) return [`${titled.length} ${RUNBOOK_DOC} headings are titled "${PHASE1_RUNBOOK_SECTION_TITLE}", expected 1`]
  const [heading] = titled
  const problems: string[] = []
  if (heading.text !== SWITCH_OVER_HEADING) problems.push(`"${heading.text}" is not "${SWITCH_OVER_HEADING}"`)
  const migration = sectionRange(readme, MIGRATION_HEADING)
  if (migration === undefined || heading.line <= migration.start || heading.line >= migration.end) {
    problems.push(`"${heading.text}" is not under "${MIGRATION_HEADING}"`)
  }
  return problems
}

/**
 * Every link from `texts` into the switch-over section, as `<file> -> #<anchor>`
 * (`checked`), and those that resolve to no heading inside the section in
 * `RUNBOOK_DOC` (`broken`). A link from `RUNBOOK_DOC` counts by its same-file
 * anchor, any other file's by a path that resolves, from that file's
 * directory, to `RUNBOOK_DOC`. A link is into the section when its anchor is
 * the section's or a block's slug, the anchor of a heading inside the
 * section, or a `step-<n>-…` anchor that resolves nowhere in `RUNBOOK_DOC` (a
 * step anchor that resolves outside the section, such as the rollback's, is
 * not counted), or, from another file, `#migration`, the section the runbooks
 * sit under. Pure.
 */
function runbookLinkProblems(readme: string, texts: readonly [file: string, text: string][]): { checked: string[]; broken: string[] } {
  const range = sectionRange(readme, SWITCH_OVER_HEADING)
  const all = headings(readme)
  const anchors = headingAnchors(readme)
  const inside = range === undefined ? [] : anchors.filter((_, i) => all[i].line >= range.start && all[i].line < range.end)
  const named = [PHASE1_RUNBOOK_SECTION_TITLE, REFUSAL_BLOCK_HEADING, PUBLISHING_HOST_BLOCK_HEADING].map(headingSlug)
  const into = (anchor: string) =>
    named.includes(anchor) || inside.includes(anchor) || (/^step-\d+-/.test(anchor) && !anchors.includes(anchor))
  const migrationAnchor = headingSlug(MIGRATION_HEADING.slice(3))
  const toRunbookDoc = (file: string, path: string) =>
    file === RUNBOOK_DOC ? path === '' : path !== '' && relative(REPO_ROOT, resolve(REPO_ROOT, dirname(file), path)) === RUNBOOK_DOC
  const links = texts.flatMap(([file, text]) =>
    markdownLinks(text)
      .filter((link) => toRunbookDoc(file, link.path) && (into(link.anchor) || (file !== RUNBOOK_DOC && link.anchor === migrationAnchor)))
      .map((link) => ({
        name: `${file} -> #${link.anchor}`,
        resolves: inside.includes(link.anchor) || (link.anchor === migrationAnchor && anchors.includes(migrationAnchor)),
      })),
  )
  return { checked: links.map((l) => l.name), broken: links.filter((l) => !l.resolves).map((l) => l.name) }
}

// ---------------------------------------------------------------------------
// The switch-over runbook (the -gate and design notes)
// ---------------------------------------------------------------------------

/** `value` with every RegExp metacharacter escaped, so a pattern built around it matches it literally. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A short phrase, matched literally and case-insensitively in flattened text. */
function ci(phrase: string): RegExp {
  return new RegExp(escapeRegExp(phrase), 'i')
}

/** `text` as a Markdown code span. */
function code(text: string): string {
  return `\`${text}\``
}

/** The memoised answer of `build`, built at its first call (when a case runs, never at collection). */
function lazy<T>(build: () => T): () => T {
  let built: { value: T } | undefined
  return () => (built ??= { value: build() }).value
}

/** agent-director's home install path, which the client looks at first: the `homeBinary` and `findMissingCron` rows' common part. */
const AD_HOME_BINARY = '$HOME/.config/agent-director/bin/agent-director'

/**
 * agent-director vocabulary the operator texts name and CSCB defines nowhere,
 * each row citing its source (HO: agent-director's handoff notes; agent-director contract: its
 * contract). Everything CSCB defines (versions, settings keys, defaults, minimums,
 * the margin, the verbs, the store path, titles, labels) is imported instead.
 * `ceiling <name>` rows are agent-director contract ceiling formulas as the runbook
 * lists them, one per ceiling CSCB calls.
 */
const AD_VOCABULARY: Record<string, { text: string; source: string }> = {
  homeBinary: { text: AD_HOME_BINARY, source: "agent-director's client discovery: its home install, found before the first `agent-director` on PATH" },
  findMissingCron: { text: `* * * * * ${AD_HOME_BINARY} find-missing`, source: "HO C19; the README Migration section's cron line, with no flags, run as the workers' user on their tmux socket (C7)" },
  stoppingSetItem: { text: '"Stopping a set of agents before a binary change"', source: 'HO rev 27: the "Operator actions" item a human follows to stop a set of agents, CSCB\'s bots included' },
  tmuxMinimum: { text: '3.2', source: 'HO rev 17: tmux 3.2 or later step 1' },
  remainOnExit: { text: code('remain-on-exit'), source: 'HO rev 17: kept off step 1' },
  baseIndex: { text: 'base-index', source: 'HO rev 17: agent-director depends on it not at all step 1 names it not' },
  paneBaseIndex: { text: 'pane-base-index', source: 'HO rev 17step 1 names it not' },
  hookIgnored: { text: code('ad.hook.ignored'), source: 'HO rev 24, rev 31: the event of a hook on a Claude Code too old for exec-form hooks' },
  noExecForm: { text: code('no_exec_form'), source: "HO rev 24, rev 31: that event's reason" },
  sessionStartCapSeconds: { text: '540', source: "HO rev 25; A-33: the cap on agent-director's SessionStart wait, in seconds" },
  waitMinutes: { text: '5', source: 'steps 4 and 6step 4: the waits for a row to read `ended` or `missing`, in minutes' },
  operatorActions: { text: '"Operator actions"', source: "HO rev 27; A-2, A-26: the section of agent-director's README a human follows steps 3 to 5" },
  notThisLaunch: { text: "not this launch's session", source: "HO §2steps 4 and 5: a `kill`'s CONFLICT on a leftover of an earlier launch" },
  downgradeRecipe: { text: 'emergency downgrade recipe', source: "HO C15; ADA question 8step 6: the only way the previous agent-director is restored" },
  downgradeSchemaVersion: { text: '4', source: 'HO C15; ADA question 8step 6: the schema version the recipe stamps' },
  sqliteBackup: { text: code('.backup'), source: "HO C15step 8: sqlite3's online-consistent copy of the WAL-mode store" },
  migrationColumns: { text: 'thirteen', source: "HO rev 15: the columns Phase 1's schema migration adds (and the downgrade recipe drops step 6)" },
  storeMeta: { text: code('store_meta'), source: "HO rev 15, rev 19: the one-row table holding the store's id" },
  configMalformed: { text: code('ErrConfigMalformed'), source: "HO §1; ADSRD agent-director's answer to a malformed settings file" },
  ownerLabel: { text: code('@ad_owner'), source: "HO rev 15; the session label by which agent-director proves a session is a row's" },
  paneLabel: { text: code('@ad_pane'), source: 'HO rev 17; the per-pane label' },
  unknownErrorName: { text: code('ErrUnknownErrorName'), source: "agent-director's client: the error a name outside its catalog arrives as (`ad-shim-catalog-incomplete`)" },
  expireAll: { text: code('--older-than 0d'), source: 'HO C6step 11: never used' },
  'ceiling kill': { text: 'the larger of 2Q + 2A + E + 4W and 3Q + 2A + 5W', source: 'ADSRD' },
  'ceiling read-pane': { text: '3Q + A + 4W', source: 'ADSRD' },
  'ceiling send-keys': { text: '3Q + 2A + 5W', source: 'ADSRD' },
  'ceiling pause': { text: `3Q + 2A + 5W, plus ${code(`[${AD_PAUSE_TABLE}] ${AD_PAUSE_TIMEOUT_KEY}`)} (times 1000)`, source: 'ADSRD with its configured wait' },
  [`ceiling ${AD_LAUNCH_CEILING_VERBS.join('/')}`]: { text: 'the larger of Q + C + 2A + 4W and 2Q + C + 3W', source: 'ADSRD the launch row' },
  'ceiling find-missing': { text: 'B + Q + W', source: 'ADSRD the sweep row' },
}

/** One vocabulary row's text; throws naming a key the table lacks. */
function vocab(key: string): string {
  const row = AD_VOCABULARY[key]
  if (row === undefined) throw new Error(`AD_VOCABULARY has no row "${key}"`)
  return row.text
}

/** Each ceiling CSCB calls, as the runbook names it: the launch row's three verbs as one name (AD_LAUNCH_CEILING_VERBS). */
const CSCB_CEILINGS: readonly string[] = [
  ...new Set(
    AD_CEILING_VERBS.filter((v) => v.cscbCalls).map((v) => (AD_LAUNCH_CEILING_VERBS.includes(v.verb) ? AD_LAUNCH_CEILING_VERBS.join('/') : v.verb)),
  ),
]

/** The verbs of the ceiling table CSCB never calls (`expire`). */
const UNCALLED_VERBS: readonly string[] = AD_CEILING_VERBS.filter((v) => !v.cscbCalls).map((v) => v.verb)

/** The three windows step 1 confirms. */
const AD_WINDOWS: readonly AdTmuxKey[] = ['pending_grace_seconds', 'stopping_window_seconds', 'starting_session_seconds']

/** The switch-over runbook's step count (steps 1 to 11). */
const SWITCH_OVER_STEP_COUNT = 11

/** A runbook as one carrier holds it: its section body, its frame, its steps and its blocks' heading level. */
interface RunbookCarrier {
  /** The carrier's name in failures: the file and the section heading. */
  name: string
  /** The section's body, heading line excluded. */
  section: string
  /** The section's text before its first subsection, flattened. */
  frame: string
  /** Step n's text at index n - 1, flattened. */
  steps: string[]
  /** The anchor of step n's heading at index n - 1. */
  stepAnchors: string[]
  /** The level of the section's blocks and steps, one below its heading. */
  blockLevel: number
}

/**
 * A runbook carrier read from `text` under `heading` (a section whose steps
 * sit one level below it), through the shared step reader (`runbookSteps`,
 * `tests/test-helpers/runbooks.ts`) at that level with `count` steps, each
 * step's text flattened with `flat`. Every carrier (the switch-over and
 * rollback sections of `RUNBOOK_DOC` and their CHANGELOG copies) is read here. Throws as
 * the reader does, naming the carrier and the step.
 */
function readRunbookCarrier(file: string, text: string, heading: string, count: number): RunbookCarrier {
  const name = `${file} "${heading}"`
  const section = requiredSection(text, heading, file)
  const blockLevel = heading.indexOf(' ') + 1
  const lines = section.split('\n')
  const first = headings(section)[0]
  const steps = runbookSteps(section, { count, level: blockLevel, name })
  return {
    name,
    section,
    frame: flat(lines.slice(0, first === undefined ? lines.length : first.line).join('\n')).trim(),
    steps: steps.map((step) => flat(step.text).trim()),
    stepAnchors: steps.map((step) => headingSlug(step.title)),
    blockLevel,
  }
}

/**
 * Every carrier of the switch-over runbook: its name and its reader. The
 * `RUNBOOK_DOC` section, and the CHANGELOG release entry's copy (
 * design A3), read through `OPERATOR_TEXTS` from the entry only.
 */
// The historical release entry keeps the old directory and flag spellings.
// Normalize only those spellings for the legacy content checks; current release
// safety is checked independently below against the maintained migration page.
function historicalRunbookText(text: string): string {
  return text.replaceAll(HISTORICAL_AD_INSTANCE_FLAG, '--instance-id')
    .replaceAll(`~/${HISTORICAL_AD_DIRECTORY}/`, '~/.config/agent-director/')
    .replaceAll(`$HOME/${HISTORICAL_AD_DIRECTORY}/`, '$HOME/.config/agent-director/')
}

const SWITCH_OVER_CARRIERS: [name: string, read: () => RunbookCarrier][] = [
  [CHANGELOG_FILE, lazy(() => readRunbookCarrier(CHANGELOG_FILE, historicalRunbookText(releaseEntry(operatorText(CHANGELOG_FILE))), SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT))],
]

/** The numbered items with a bold lead (`1. **Lead.** …`) in a step's flattened text, each running to the next. */
function stepItems(stepText: string): { lead: string; text: string }[] {
  const starts = [...stepText.matchAll(/(?:^|\s)\d+\. \*\*([^*]+)\*\*/g)]
  return starts.map((m, k) => ({ lead: m[1], text: stepText.slice(m.index!, starts[k + 1]?.index ?? stepText.length).trim() }))
}

/**
 * The text an element row names: `frame`, `step <n>`, or `step <n> › <lead>`
 * for the one item of step n whose bold lead starts with `<lead>`
 * (case-insensitive). Throws naming the carrier, the step and the lead.
 */
function textAt(carrier: RunbookCarrier, where: string): string {
  if (where === 'frame') return carrier.frame
  const m = /^step (\d+)(?: › (.+))?$/.exec(where)
  if (m === null) throw new Error(`no such place in a runbook: ${where}`)
  const step = carrier.steps[Number(m[1]) - 1]
  if (step === undefined) throw new Error(`${carrier.name}: no step ${m[1]}`)
  if (m[2] === undefined) return step
  const lead = m[2].toLowerCase()
  const items = stepItems(step).filter((item) => item.lead.toLowerCase().startsWith(lead))
  if (items.length !== 1) throw new Error(`${carrier.name}, step ${m[1]}: ${items.length} items lead with "${m[2]}", expected 1`)
  return items[0].text
}

/** A required item: a code span, imported value or literal (as written), a case-insensitive phrase pattern, or a value read from the carrier. */
type Item = string | RegExp | ((carrier: RunbookCarrier) => string)

/** Each of `required` that `text` lacks, as text for the failure. */
function missingItems(carrier: RunbookCarrier, text: string, required: readonly Item[]): string[] {
  return required
    .map((item) => (typeof item === 'function' ? item(carrier) : item))
    .filter((item) => (typeof item === 'string' ? !text.includes(item) : !item.test(text)))
    .map(String)
}

/** A link to step n's heading in the carrier, as Markdown writes its target. */
const stepLink = (n: number) => (carrier: RunbookCarrier) => `(#${carrier.stepAnchors[n - 1]})`

/** The `RUNBOOK_DOC` section that keeps the conversion steps the switch-over's steps 1 and 7 point to. */
const UPGRADING_TITLE = 'Upgrading to personas'

/**
 * A link to the `RUNBOOK_DOC` heading titled `title` as the carrier writes
 * it: a same-file anchor in `RUNBOOK_DOC`, `docs/migration.md#…` in the
 * CHANGELOG copy.
 */
const readmeLink = (title: string) => (carrier: RunbookCarrier) => `(${carrier.name.startsWith(`${CHANGELOG_FILE} `) ? RUNBOOK_DOC : ''}#${headingSlug(title)})`

/**
 * The opening of a link to the repository file `file` (repo-relative) as the
 * carrier writes it: relative to `RUNBOOK_DOC`'s directory in `RUNBOOK_DOC`,
 * repo-relative in the CHANGELOG copy.
 */
const repoLink = (file: string) => (carrier: RunbookCarrier) =>
  `(${carrier.name.startsWith(`${CHANGELOG_FILE} `) ? file : relative(dirname(RUNBOOK_DOC), file)}#`

/** A link to `UPGRADING_TITLE`'s `RUNBOOK_DOC` heading as the carrier writes it. */
const upgradingLink = readmeLink(UPGRADING_TITLE)

/**
 * words for a kill a runbook step tells a human to run: its result
 * checked, and nothing deleted or respawned on an error (switch-over step 6,
 * rollback steps 4 and 5; the README's advice to kill leftover workers).
 */
const KILL_CAVEAT = "check its result; on an error, don't delete or respawn"

/** `(operator action)`, the marker of each operator-only action (Runbook Markdown contract). */
const OPERATOR_ACTION = '(operator action)'

/**
 * One row element: where it sits (`frame`, `step <n>` or
 * `step <n> › <item lead>`), the element, and the items its text must hold.
 * The `operator action` rows mark each operator-only action names
 * (C6, C7, C15, the go-ahead of steps 1 and 8 (A-19), the §6 prompt, the
 * host's autostart for CSCB) at its step.
 */
// Versions recorded by the historical release; they do not track current floors.
const HISTORICAL_RUNBOOK_AD = '0.10.0'
const HISTORICAL_RUNBOOK_CLIENT_MIN = '0.7.0'
const HISTORICAL_RUNBOOK_FLOOR = '0.11.0'
const HISTORICAL_RUNBOOK_CLAUDE = HISTORICAL_PHASE1_CLAUDE_CODE_VERSION

const SWITCH_OVER_ELEMENTS: [where: string, element: string, required: readonly Item[]][] = [
  // The section-level statements.
  ['frame', "the sentence: Phase 1 is installed together with this release, which changes no agent-director code, and both roll back together", [
    ci('requires agent-director Phase 1, installed on the host together with it; CSCB changes no agent-director code'),
    `rolled back together, by "${ROLLBACK_RUNBOOK_SECTION_TITLE}"`,
  ]],
  ['frame', `the old CSCB never runs against Phase 1 and the new one never against ${HISTORICAL_RUNBOOK_AD}`, [
    ci('the old CSCB never runs against Phase 1'),
    ci(`the new one never against ${HISTORICAL_RUNBOOK_AD}`),
  ]],
  ['frame', 'no bot server runs between step 3 and step 10', [ci('no bot server runs between step 3 and step 10')]],
  ['frame', 'no side-by-side install under another path is used', [ci('no side-by-side install under another path')]],
  ['frame', 'every agent and long-running agent-director process is stopped before each binary change and started after it (C15)', [
    ci(`every agent on the host, with every long-running agent-director process (${code('agent-director serve')} included), is stopped before either binary change and started again after it`),
  ]],
  ['frame', "the switch-over log is the operator's own record, and each step says what to record", [
    ci('the switch-over log is your own record'),
    ci('each step says what to record in it'),
  ]],
  ['frame', "commands run as the workers' user in the tmux environment step 1 pins", [
    ci("run every command as the workers' user"),
    ci('in the tmux environment step 1 pins'),
  ]],
  ['frame', 'operator-only actions are marked "operator action"', [ci('steps marked "operator action" are done by a human on the host')]],

  // Step 1, beforehand.
  ['step 1', 'beforehand, with the old CSCB running and still installed as the global package', [
    ci('beforehand, with the old CSCB running and still installed as the global package'),
  ]],
  ['step 1 › The go-ahead', "the operator's go-ahead for the switch-over on this host, the approval, confirmed and recorded in the switch-over log; with none, stop before anything goes down (A-19)", [
    ci('confirm the go-ahead for the switch-over on this host, and record it in the switch-over log'),
    ci('the go-ahead is the approval for the switch-over'),
    ci('if there is no go-ahead, stop here, before anything goes down'),
  ]],
  ['step 1 › The go-ahead', 'operator action: the go-ahead (C15; A-19)', [OPERATOR_ACTION]],
  ['step 1 › The go-ahead', "the go-ahead is the operator's decision and agent-director ships no install-gate file or record; the install gate is the CSCB fixes Phase 1 needs on a host, which this release installed with Phase 1 meets (A-19)", [
    ci("the go-ahead is the operator's decision, and agent-director ships no install-gate file or record"),
    ci("agent-director's Phase 1 install gate is the set of CSCB fixes that must be in place on a host before Phase 1 is installed there"),
    ci('this release, installed together with agent-director Phase 1 as this runbook does, meets it'),
  ]],
  ["step 1 › agent-director's version", `\`agent-director version\` in the launcher environment as the workers' user shows ${HISTORICAL_RUNBOOK_AD}, the only supported starting point; stop before anything goes down; no command for an earlier version`, [
    code('agent-director version'),
    ci("in the bot server's launcher environment"),
    ci("as the workers' user"),
    ci(`shows ${HISTORICAL_RUNBOOK_AD}, the only supported starting point`),
    ci('stop here, before anything goes down'),
    ci(`below ${HISTORICAL_RUNBOOK_CLIENT_MIN}`),
    ci(`brings agent-director to ${HISTORICAL_RUNBOOK_AD}, outside this runbook`),
    ci('names no command for it'),
  ]],
  ['step 1 › The tmux socket', "the tmux socket pinned for the launcher, the host's sweep schedule and the workers, checked from all three, one HOME, recorded", [
    ci("pin the tmux socket for the bot server's launcher, the host's sweep schedule and the workers"),
    code("tmux display-message -p '#{socket_path}'"),
    ci("from the bot server's launcher, the sweep schedule's environment and a worker's"),
    ci('all three print the same path'),
    ci('it is the pinned path'),
    `${code('TMUX_TMPDIR')} that names a missing path falls back silently to ${code('/tmp')}`,
    ci('the three share one HOME'),
    ci('record the result in the switch-over log'),
  ]],
  ['step 1 › The tmux socket', "the host's sweep schedule named generically: whatever runs agent-director find-missing on a schedule, a cron entry, a systemd timer or a loop script", [
    ci('the sweep schedule is whatever runs `agent-director find-missing` on a schedule on your host: a cron entry, a systemd timer or a loop script'),
  ]],
  ['step 1 › The tmux socket', 'a host with no sweep schedule checks the other two and runs the one step 11 adds in the same environment', [
    ci('a host with no sweep schedule checks the other two, and runs the one step 11 adds in the same environment'),
  ]],
  ['step 1 › The tmux socket', 'operator action: pinning the tmux socket (C7)', [OPERATOR_ACTION]],
  ['step 1 › tmux', `tmux ${vocab('tmuxMinimum')} or later with remain-on-exit off`, [
    ci(`tmux ${vocab('tmuxMinimum')} or later`),
    `${vocab('remainOnExit')} off`,
  ]],
  ['step 1 › Claude Code', `\`claude --version\` in the launcher environment, ${HISTORICAL_RUNBOOK_CLAUDE} or later (${HISTORICAL_RUNBOOK_CLAUDE}), the agent-director minimum and the fleet's version; stop before anything goes down`, [
    code('claude --version'),
    ci("in the bot server's launcher environment"),
    ci('the same user and `PATH` the server launches workers with'),
    `${HISTORICAL_RUNBOOK_CLAUDE} or later`,
    ci('the minimum agent-director states for its exec-form hooks'),
    ci('the version the fleet runs'),
    ci(`older than ${HISTORICAL_RUNBOOK_CLAUDE}, stop here, before anything goes down`),
  ]],
  ['step 1 › Claude Code', 'a Claude Code too old for exec-form hooks: ad.hook.ignored with no_exec_form, every launch pending', [
    ci('too old for exec-form hooks'),
    `${vocab('hookIgnored')} with the reason ${vocab('noExecForm')}`,
    ci('every launch stays `pending`'),
  ]],
  ["step 1 › agent-director's timing settings", `all nine [${AD_TMUX_TABLE}] keys of ~/${AD_SETTINGS_RELATIVE_PATH} and [${AD_PAUSE_TABLE}] ${AD_PAUSE_TIMEOUT_KEY} (its default), effective values recorded`, [
    ci('all nine keys of the'),
    code(`[${AD_TMUX_TABLE}]`),
    code(`~/${AD_SETTINGS_RELATIVE_PATH}`),
    ci('a missing file, a missing key or `0` means the default'),
    `${code(`[${AD_PAUSE_TABLE}] ${AD_PAUSE_TIMEOUT_KEY}`)} (${DEFAULT_AD_SETTINGS.pause.timeout_seconds} s when the file or the key is missing)`,
    ci('record the effective values in the switch-over log'),
  ]],
  ['step 1', `the nine [${AD_TMUX_TABLE}] keys are each named`, AD_TMUX_KEYS.map(code)],
  ["step 1 › agent-director's timing settings", 'the three windows are the intended values, each at or above its minimum', [
    ci('the three windows'),
    ...AD_WINDOWS.map(code),
    ci('are the values you intend'),
    ci('at or above its minimum'),
    `${code('starting_session_seconds')} ${AD_SETTING_MINIMUMS.starting_session_seconds}`,
    `${code('stopping_window_seconds')} ${AD_SETTING_MINIMUMS.stopping_window_seconds}`,
    `the larger of ${AD_SETTING_MINIMUMS.pending_grace_seconds.floor} and`,
    `/ 1000⌉ + ${AD_SETTING_MINIMUMS.pending_grace_seconds.addend}`,
  ]],
  ["step 1 › agent-director's timing settings", `a pending_grace_seconds above ${vocab('sessionStartCapSeconds')} s shortens the SessionStart wait to ${vocab('sessionStartCapSeconds')} s`, [
    ci(`${code('pending_grace_seconds')} above ${vocab('sessionStartCapSeconds')} s shortens agent-director's SessionStart wait to ${vocab('sessionStartCapSeconds')} s`),
  ]],
  ['step 1 › The call timeout', `the staged agent_director_call_timeout_ms (${DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS} when left out) exceeds the largest ceiling CSCB calls plus the margin, from the host's values; the need recorded`, [
    ci("always computing from this host's values"),
    code('agent_director_call_timeout_ms'),
    `${code(String(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS))} when it leaves the setting out`,
    ci('the largest ceiling among the verbs CSCB calls'),
    `plus the ${AD_CALL_TIMEOUT_NEED_MARGIN_MS / 1000n} s margin (${AD_CALL_TIMEOUT_NEED_MARGIN_MS} ms)`,
    ci('record the computed need in the switch-over log'),
  ]],
  ['step 1 › The call timeout', "the ceiling formulas, one per ceiling CSCB calls, pause's with its wait", CSCB_CEILINGS.map(
    (name) => new RegExp(`${escapeRegExp(code(name))}[^:;]*: ${escapeRegExp(vocab(`ceiling ${name}`))}[;.]`),
  )],
  ['step 1 › The call timeout', "the formulas' letters name the host's settings", [
    ci("with Q, A, C, W and E the host's"),
    ...(['query_timeout_ms', 'action_timeout_ms', 'create_timeout_ms', 'pipe_close_wait_ms', 'kill_exit_wait_ms', 'sweep_budget_seconds'] satisfies AdTmuxKey[]).map(code),
  ]],
  ['step 1 › The call timeout', 'the verbs CSCB never calls set no ceiling', UNCALLED_VERBS.map((verb) => ci(`${code(verb)} is not among them`))],
  ['step 1 › Leftover sessions', "tmux ls against agent-director list, as the workers' user on the pinned socket; every slack_bot_ session no row names recorded", [
    ci("as the workers' user, on the pinned socket"),
    `compare ${code('tmux ls')} with ${code('agent-director list')}`,
    ci('record in the switch-over log every `slack_bot_` session that no row names'),
  ]],
  ['step 1 › Stage the new release', "the release staged, not installed: its exact version recorded; the persona configuration in a separate file; the Slack apps; step 3's stop is the old version's own", [
    ci('choose its exact version, record it in the switch-over log'),
    ci('available to install'),
    ci('persona configuration, with `agent_director_call_timeout_ms`, in a separate file, never `config.json`, which the old CSCB reads'),
    ci('prepare the Slack apps'),
    ci(`nothing is installed over the global package yet, so step 3's ${code(CLI_COMMAND_STOP_BOTS)} is the old version's own and reads the old, pre-persona \`config.json\``),
  ]],
  ['step 1 › Copies for rollback', "copies of the pre-persona config.json, the crontable, the /interject callers, access.json and the Slack token environment variables", [
    ci('keep copies of the pre-persona `config.json`, the crontable, the `/interject` callers'),
    ci("the host crontab's `curl` lines included"),
    code('access.json'),
    ci('the Slack token environment variables the old CSCB uses'),
  ]],
  ['step 1 › Copies for rollback', "the old CSCB's exact version recorded in the switch-over log", [ci("record the old CSCB's exact version in the switch-over log")]],
  ['step 1 › The orchestrator prompt', 'the shared orchestrator prompt\'s §6 "ship now" wording may go out any time before', [
    ci('the shared orchestrator prompt\'s "ship now" wording may go out any time before'),
  ]],
  ['step 1 › The orchestrator prompt', 'the shared orchestrator prompt named generically, at its first use: the system prompt the orchestrator bots load, for example the append_system_prompt_file file', [
    ci(`the shared orchestrator prompt is the system prompt your orchestrator bots load, for example the file ${code('append_system_prompt_file' satisfies (typeof SERVER_PATH_SETTINGS)[number])} names`),
  ]],
  ['step 1 › The orchestrator prompt', 'operator action: the §6 "ship now" wording', [OPERATOR_ACTION]],
  ['step 1', `the conversion steps kept in "${UPGRADING_TITLE}" are linked`, [upgradingLink]],

  // Steps 2 to 11.
  ['step 2', "the host's autostart for CSCB disabled until step 10", [ci("disable the host's autostart for CSCB until step 10")]],
  ['step 2', "operator action: disabling the host's autostart for CSCB", [ci(`autostart for CSCB until step 10 ${OPERATOR_ACTION}`)]],
  ['step 3', `the old CSCB's own ${CLI_COMMAND_STOP_BOTS}, reading the old, pre-persona config.json`, [
    `claude-slack-channel-bots ${CLI_COMMAND_STOP_BOTS}`,
    ci(`the old version's own ${code(CLI_COMMAND_STOP_BOTS)}, which reads the old, pre-persona \`config.json\``),
    ci('nothing new is installed before step 7'),
  ]],
  ['step 3', 'an operator arriving from a startup refusal has first reinstalled the previous CSCB', [
    ci('an operator arriving from a startup refusal has first reinstalled the previous CSCB'),
    `(#${headingSlug(REFUSAL_BLOCK_HEADING)})`,
  ]],
  ['step 4', `agent-director find-missing, then at most ${vocab('waitMinutes')} minutes for every service=cscb row to read ended or missing`, [
    code('agent-director find-missing'),
    ci(`wait at most ${vocab('waitMinutes')} minutes for every \`service=cscb\` row to read \`ended\` or \`missing\``),
  ]],
  ['step 5', "a read-only tmux ls as the workers' user on the pinned socket, for old sessions and live old rows (C17)", [
    ci("as the workers' user, on the socket pinned in step 1, run a read-only `tmux ls`"),
    code('slack_bot_<name>_<channel>'),
    code('slack_bot_<channel ID>'),
    ci('any live old row'),
  ]],
  ['step 5', 'a leftover with a row is ended in step 6, before the Phase 1 install', [/a leftover with a row\W+\(live or finished\) is ended in step 6, before the Phase 1 install/i]],
  ['step 5', "a leftover with no row whose name cannot equal a persona's slack_bot_<key> is recorded and the switch-over goes on", [
    /a leftover with no row, whose name cannot equal any new persona's `slack_bot_<key>`/i,
    ci('record it in the switch-over log and go on'),
    ci('agent-director matches session names exactly'),
    ci('you may end it later with the exact-name `tmux kill-session -t =<name>`'),
  ]],
  ['step 5', "a leftover with no row whose name equals a persona's slack_bot_<key>: windows noted, ended by exact name, the gone check", [
    /a leftover with no row, whose name equals a new persona's `slack_bot_<key>`/i,
    ci('note its window ids with a read-only `tmux list-windows -t =<name>`'),
    ci('end it with the exact-name `tmux kill-session -t =<name>`'),
    ci('make the gone check'),
  ]],
  ['step 5', 'the gone check: tmux ls without the session and tmux list-windows -a without its windows', [
    /the gone check\W+as the workers' user on the pinned socket/i,
    ci('a read-only `tmux ls` no longer shows the session'),
    ci('a read-only `tmux list-windows -a` shows none of its windows in any other session'),
    ci('a grouped session or a linked window keeps the worker running'),
  ]],
  ['step 6', `only for a leftover with a row, ended with the still-installed ${HISTORICAL_RUNBOOK_AD} binary, with the reason (no flag named)`, [
    ci('only if step 5 found a leftover with a row'),
    ci(`with the still-installed ${HISTORICAL_RUNBOOK_AD} binary`),
    ci('no launch token or recorded socket'),
    ci("Phase 1's `kill` fails closed on it"),
    ci("not even agent-director's option for a finished row ends its session"),
  ]],
  ['step 6', 'kill by instance id, the gone check, the exact-name kill if anything remains, find-missing until ended or missing', [
    ci("note the session's window ids"),
    code('agent-director kill --instance-id <id>'),
    ci('then make the gone check'),
    ci('if the session or one of its windows remains, end the session with the exact-name `tmux kill-session -t =<name>`, and make the gone check again'),
    ci(`\`agent-director find-missing\` until the row reads \`ended\` or \`missing\`, for at most ${vocab('waitMinutes')} minutes`),
  ]],
  ['step 6', "the kill's result is checked, and on an error nothing is deleted or respawned", [
    ci(`${code('agent-director kill --instance-id <id>')} and ${KILL_CAVEAT}`),
  ]],
  ['step 6', 'a leftover that cannot be ended means no Phase 1 install: step 8\'s "no go", investigated by session name', [
    ci('a leftover that cannot be ended this way means no Phase 1 install'),
    ci('step 8\'s "no go" branch'),
    code('agent-director list --tmux-session-name <name>'),
  ]],
  ['step 7', 'the staged package installed over the global install without starting it; autostart still disabled', [
    ci('install the staged package over the global install, without starting it'),
    ci('the autostart stays disabled from step 2'),
  ]],
  ['step 7', 'the persona configuration in place, credentials files written, crontable targets and /interject callers rewritten', [
    ci('put the persona configuration in place as `config.json`'),
    ci("write each persona's credentials file with the new CLI"),
    ci('rewrite crontable targets and `/interject` callers to name personas'),
  ]],
  ['step 7', `the new install check passes on the still-installed ${HISTORICAL_RUNBOOK_AD} with its note`, [
    ci('install check'),
    ci(`passes on the still-installed ${HISTORICAL_RUNBOOK_AD}, with its note`),
  ]],
  ['step 7', 'from this step the new CSCB is deployed but not started', [ci('from this step the new CSCB is deployed but not started')]],
  ['step 7', `the conversion steps kept in "${UPGRADING_TITLE}" are linked`, [upgradingLink]],
  ['step 8 › The go-ahead', "the go-ahead for this host confirmed as still standing, and recorded in the switch-over log (A-19)", [
    ci('confirm that the go-ahead for this host still stands, and record it in the switch-over log'),
  ]],
  ['step 8 › The go-ahead', 'operator action: confirming the go-ahead (A-19)', [OPERATOR_ACTION]],
  ['step 8', `"no go": no Phase 1 install; the previous CSCB back with step 1's files, started on ${HISTORICAL_RUNBOOK_AD}, autostart re-enabled, the stopped agents started again; the runbook stops`, [
    ci('if there is no go-ahead, there is no Phase 1 install'),
    ci('with the `config.json`, crontable, `/interject` callers, `access.json` and Slack token environment variables saved in step 1'),
    ci(`start it on ${HISTORICAL_RUNBOOK_AD} and re-enable its autostart`),
    ci(`every other agent this step already stopped is started again on ${HISTORICAL_RUNBOOK_AD} by its owner`),
    ci('the runbook stops there'),
  ]],
  ['step 8', '"no go" reinstalls the previous CSCB at the version step 1 recorded', [ci('reinstall the previous CSCB, the version step 1 recorded')]],
  ['step 8', 'operator action: the agents "no go" stopped are started again by their owners (C15)', [ci(`started again on ${HISTORICAL_RUNBOOK_AD} by its owner ${OPERATOR_ACTION}`)]],
  ['step 8', `operator action: "no go" starting the previous CSCB on ${HISTORICAL_RUNBOOK_AD} and re-enabling its autostart`, [ci(`start it on ${HISTORICAL_RUNBOOK_AD} and re-enable its autostart ${OPERATOR_ACTION}`)]],
  ['step 8', 'every other agent stopped before the install, checked with agent-director list and tmux ls and recorded; one that cannot be stopped means "no go"', [
    ci('before the install, stop every other agent on the host'),
    ci("orchestrators' workers, hand-started sessions and sessions with an `agent-director serve`"),
    ci("confirm with `agent-director list` that each stopped agent's row reads `ended` or `missing`"),
    ci(`a row that ${HISTORICAL_RUNBOOK_AD} left stuck live for a dead agent is expected`),
    ci('a read-only `tmux ls` that no agent session is left'),
    ci('record it in the switch-over log'),
    ci('an agent that cannot be stopped means "no go"'),
  ]],
  ['step 8 › Stop every other agent', 'operator action: stopping every other agent before the install (C15)', [OPERATOR_ACTION]],
  ['step 8', `the store backed up with sqlite3's ${vocab('sqliteBackup')}, for disaster recovery only, not the rollback path`, [
    code(DEFAULT_STORE_PATH),
    ci('online-consistent copy'),
    ci(`sqlite3's ${vocab('sqliteBackup')}`),
    ci('not a plain file copy, because the store runs in WAL mode'),
    ci('for disaster recovery only'),
    ci('not the rollback path'),
  ]],
  ['step 8', `agent-director Phase 1 installed: ${vocab('migrationColumns')} columns and ${vocab('storeMeta')}; agent-director version shows the Phase 1 version`, [
    ci(`schema migration adds ${vocab('migrationColumns')} columns and the one-row ${vocab('storeMeta')} table, which holds the store's id`),
    ci('confirm that `agent-director version` shows the Phase 1 version'),
  ]],
  ['step 8', `non-default [${AD_TMUX_TABLE}] values written right after the install, before the restarts and the new CSCB's start`, [
    ci('right after the install, before the restarts that follow and so before the new CSCB starts'),
    ci(`write any non-default ${code(`[${AD_TMUX_TABLE}]`)} values you want into ${code(`~/${AD_SETTINGS_RELATIVE_PATH}`)}`),
    ci('a long-running agent-director process reads the file only when it starts'),
  ]],
  ['step 8', 'every agent-director serve and other long-running process restarted, none older than the install, recorded', [
    ci('restart every `agent-director serve` process and every other long-running agent-director process still running'),
    ci('compare process start times to confirm that none is older than the install'),
    ci('record the version and that result in the switch-over log'),
  ]],
  ['step 8 › Restart `serve`', 'operator action: restarting serve and the other long-running processes (C15)', [OPERATOR_ACTION]],
  ['step 8', `the settings read and confirmed again, the call timeout raised if the need grew, agent-director list without ${vocab('configMalformed')}`, [
    ci(`read the nine timing settings and ${code(`[${AD_PAUSE_TABLE}] ${AD_PAUSE_TIMEOUT_KEY}`)} again as in step 1`),
    ci('record the effective values'),
    ci('confirm them and the call timeout as in step 1'),
    ci('raise `agent_director_call_timeout_ms` in `config.json` before step 10'),
    ci(`confirm that \`agent-director list\` answers without ${vocab('configMalformed')}`),
  ]],
  ['step 9', 'every other agent started again by its owner, its serve processes on the Phase 1 binary', [
    ci('every other agent on the host is started again by its owner'),
    ci('which also starts its `serve` processes on the Phase 1 binary'),
  ]],
  ['step 9', 'operator action: the other agents started again by their owners (C15)', [ci(`started again by its owner ${OPERATOR_ACTION}`)]],
  ['step 10 › The orchestrator prompt', 'the shared orchestrator prompt, and its source copy if one is kept, change worker cleanup to "kill, then leave the row" before the new CSCB starts', [
    ci('change worker cleanup in the shared orchestrator prompt, and in its source copy if you keep one, from row-delete cleanup to "kill, then leave the row"'),
    ci('before the new CSCB starts'),
    ci('in the same deploy as agent-director Phase 1'),
    ci(`kill-then-leave works on ${HISTORICAL_RUNBOOK_AD} too, so a rollback does not revert it`),
  ]],
  ['step 10 › The orchestrator prompt', "operator action: the orchestrator prompt's worker cleanup", [OPERATOR_ACTION]],
  ['step 10 › Start the new CSCB', "the new CSCB started, then the host's autostart for CSCB re-enabled", [
    'claude-slack-channel-bots start',
    ci("then re-enable the host's autostart for CSCB"),
  ]],
  ['step 10 › Start the new CSCB', "operator action: re-enabling the host's autostart for CSCB", [ci(`autostart for CSCB ${OPERATOR_ACTION}`)]],
  ['step 10', 'each persona starts fresh once; pre-persona rows are kept and never resumed', [
    ci('each persona starts fresh once'),
    ci('pre-persona rows are kept and never resumed'),
  ]],
  ['step 10 › The post-install check', 'once every agent is started again, every pending row shows launch_started_at; the result recorded in the switch-over log only (A-19); a row without one held', [
    ci('once every agent has been started again'),
    code('agent-director list --state pending'),
    ci('shows a `launch_started_at` on every row'),
    // The full stop: the record goes to the switch-over log and nowhere else.
    ci('record the result in the switch-over log.'),
    ci("a row without one is a human's to look at"),
    ci('the persona whose row it is is held'),
  ]],
  ['step 10 › The post-install check', 'operator action: the post-install check (C15)', [OPERATOR_ACTION]],
  ['step 11', `a daily agent-director expire at the default retention, never ${vocab('expireAll')}, as the workers' user in the pinned tmux environment`, [
    ci(`schedule a daily \`agent-director expire\` at the default retention, never ${vocab('expireAll')}`),
    ci("as the workers' user in the tmux environment step 1 pinned"),
  ]],
  ['step 11', 'operator action: scheduling the daily expire (C6)', [ci(`step 1 pinned ${OPERATOR_ACTION}`)]],
  ['step 11', "the daily expire goes into the host's sweep schedule, the one step 1's socket check names: whatever runs agent-director find-missing on a schedule", [
    ci("add it to the host's sweep schedule, the one step 1's socket check names: whatever runs `agent-director find-missing` on a schedule on your host, such as a cron entry, a systemd timer or a loop script"),
    ci('nothing on the host runs `expire` before this step'),
  ]],
  ['step 11', "a host with no sweep schedule adds one now (operator action), as the workers' user in the pinned tmux environment, running both find-missing on a schedule (Migration, linked, shows it as a cron entry) and the daily expire (the User's ruling)", [
    ci("a host with no sweep schedule must add one now (operator action), as the workers' user in the tmux environment step 1 pinned, running both `agent-director find-missing` on a schedule"),
    (carrier) => `([Migration]${readmeLink(MIGRATION_HEADING.slice('## '.length))(carrier)} shows it as a cron entry) and the daily \`expire\`.`,
  ]],
  ['step 11', 'the shared orchestrator prompt\'s §6 "hold until after" wording goes out then', [ci('the shared orchestrator prompt\'s "hold until after" wording goes out now')]],
  ['step 11', 'operator action: the §6 "hold until after" wording', [ci(`goes out now ${OPERATOR_ACTION}`)]],
]

/** One carrier's place, for the cases that run over every carrier. */
const overCarriers = <T extends readonly unknown[]>(rows: readonly T[]) =>
  SWITCH_OVER_CARRIERS.flatMap(([name, read]) => rows.map((row) => [name, ...row, read] as const))

/** `text` without the one command span ruling C-1 allows in `where`. */
function withoutAllowedSpan(text: string, where: keyof typeof RUNBOOK_COMMAND_SPANS): string {
  return text.split(RUNBOOK_COMMAND_SPANS[where]).join('')
}

/** The labels of the `UPGRADE_FORMS` rows that match `text`. */
function upgradeFormsIn(text: string): string[] {
  return UPGRADE_FORMS.filter(([, pattern]) => pattern.test(text)).map(([label]) => label)
}

/** The refusal block's raw text, under the helper's heading one level below the section. */
function refusalBlock(carrier: RunbookCarrier): string {
  return requiredSection(carrier.section, `${'#'.repeat(carrier.blockLevel)} ${REFUSAL_BLOCK_HEADING}`, carrier.name)
}

/** The publishing-host block's flattened text, under the helper's heading one level below the section. */
function publishingHostBlock(carrier: RunbookCarrier): string {
  return flat(requiredSection(carrier.section, `${'#'.repeat(carrier.blockLevel)} ${PUBLISHING_HOST_BLOCK_HEADING}`, carrier.name)).trim()
}

/** A block's parts, raw: the text before its first bold-led paragraph, then each paragraph led by `**…**` with what follows it. */
function blockParts(block: string): string[] {
  const parts: string[][] = [[]]
  for (const line of block.split('\n')) {
    if (line.startsWith('**')) parts.push([])
    parts[parts.length - 1].push(line)
  }
  return parts.map((lines) => lines.join('\n'))
}

/** The one part of the refusal block, flattened, that matches `anchor`; throws naming the carrier unless exactly one does. */
function refusalPart(carrier: RunbookCarrier, anchor: RegExp): string {
  const parts = blockParts(refusalBlock(carrier)).map((part) => flat(part).trim()).filter((part) => anchor.test(part))
  if (parts.length !== 1) throw new Error(`${carrier.name}, "${REFUSAL_BLOCK_HEADING}": ${parts.length} parts match ${String(anchor)}, expected 1`)
  return parts[0]
}

/** The numbered items (`1. …`, with indented continuation lines) of the refusal block's first part, the ordered list, flattened. */
function refusalOrderItems(carrier: RunbookCarrier): { n: number; text: string }[] {
  const items: { n: number; lines: string[] }[] = []
  for (const line of blockParts(refusalBlock(carrier))[0].split('\n')) {
    const start = /^(\d+)\. /.exec(line)
    if (start !== null) items.push({ n: Number(start[1]), lines: [line] })
    else if (items.length > 0 && /^\s+\S/.test(line)) items[items.length - 1].lines.push(line)
  }
  return items.map(({ n, lines }) => ({ n, text: flat(lines.join('\n')).trim() }))
}

/**
 * The refusal block's ordered elements (design A3), each with the
 * pattern that finds its list item and the items it must hold. The block acts
 * in this order, so the four are items 1 to 4 of its list.
 */
const REFUSAL_ORDER: [element: string, anchor: RegExp, required: readonly Item[]][] = [
  ["a persona-form config.json with no pre-persona copy: a stop that changes nothing, rollback step 8's rebuild, then the block again from its start", ci('`config.json` is in persona form'), [
    ci("no pre-persona copy of it exists, neither step 1's copy nor one you kept elsewhere"),
    ci('stop here and change nothing'),
    ci('no reinstall, no start and no step 1'),
    `step 8 of "${ROLLBACK_RUNBOOK_SECTION_TITLE}"`,
    ci('follow this block again from its start'),
  ]],
  ["otherwise: the crontable targets and /interject callers rebuilt by hand, then the previous CSCB reinstalled from step 1's files and started, autostart re-enabled", ci('first rebuild by hand'), [
    `step 8 of "${ROLLBACK_RUNBOOK_SECTION_TITLE}"`,
    ci("the crontable targets and `/interject` callers that the conversion to personas left in persona form where step 1's copy of them is missing"),
    ci('reinstall the previous CSCB, the version step 1 recorded or else the version the host ran before'),
    ci('`access.json` and Slack token environment variables'),
    ci("from step 1's files, or a pre-persona copy of `config.json` you kept, where they exist, and otherwise from those still in place"),
    ci("re-enabling the host's autostart for CSCB if it was disabled"),
  ]],
  [`then, under either class, agent-director brought to ${HISTORICAL_RUNBOOK_AD} outside the runbook, with no command`, ci(`if agent-director is not ${HISTORICAL_RUNBOOK_AD}`), [
    `below ${HISTORICAL_RUNBOOK_CLIENT_MIN} under ${code(AD_SYSTEM_INSTALL_TOO_OLD)}`,
    ci(`under ${code(AD_BELOW_PHASE1_FLOOR)}`),
    ci(`bring it to ${HISTORICAL_RUNBOOK_AD} outside this runbook`),
    ci('gives no command for it'),
  ]],
  ['then the runbook from step 1, by a link to its heading', ci('start the runbook at'), [stepLink(1)]],
]

/** The refusal block's branches and pointers after its ordered list (hatch A3), each found by the part it sits in. */
const REFUSAL_BRANCHES: [element: string, part: RegExp, required: readonly Item[]][] = [
  ["a refusal after Phase 1 was installed: at step 10 or any later start of the new CSCB, on a host whose Phase 1 install was step 8's or a publishing host's own, and only it", ci('a refusal at step 10'), [
    ci('installing agent-director Phase 1 migrates agent-director\'s store'),
    ci('a refusal at step 10, or at any later start of the new CSCB'),
    `an autostart, ${code(CLI_COMMAND_CLEAN_RESTART)} or the restart in step 4 of "${ROLLBACK_RUNBOOK_SECTION_TITLE}" included`,
    ci("whose Phase 1 install was step 8's or agent-director's own install on a publishing host"),
    ci('the server finds the wrong agent-director binary'),
    ci('for that refusal, and only for it'),
  ]],
  ["the binary check: the lookup order, then `<path> version` on the startup-errors entry's path, as the workers' user in the launcher environment", ci('a refusal at step 10'), [
    `${code(vocab('homeBinary'))} first, then the first ${code('agent-director')} on ${code('PATH')}`,
    ci('the binary path the startup-errors entry names'),
    code('<path> version'),
    ci("as the workers' user in the bot server's launcher environment"),
  ]],
  ['put Phase 1 back, with every agent and long-running process stopped around the change and CSCB bots stopped through "Operator actions", then start the new CSCB as step 10 does; or follow the rollback', ci('a refusal at step 10'), [
    ci('put agent-director Phase 1 back as the binary the server finds'),
    `follow "${ROLLBACK_RUNBOOK_SECTION_TITLE}", which starts the previous CSCB`,
    ci(`stop every agent on the host and every long-running agent-director process (${code('agent-director serve')} included) before that binary change, and start them again after it`),
    vocab('stoppingSetItem'),
    `${vocab('operatorActions')} section of agent-director's README`,
    ci('once the server finds Phase 1, start the new CSCB as'),
    stepLink(10),
  ]],
  ['the old CSCB is never reinstalled onto the migrated store', ci('a refusal at step 10'), [ci('never reinstall the old CSCB onto the migrated store')]],
  ["at rollback step 4's restart with an agent still running: nothing put back, no rollback rerun, the new CSCB stopped until agent-director has dealt with it", ci('a refusal at step 10'), [
    ci(`at the restart in step 4 of "${ROLLBACK_RUNBOOK_SECTION_TITLE}", an agent that could not be stopped still runs`),
    ci('put nothing back'),
    ci("don't follow the rollback again"),
    ci('the new CSCB stays stopped until agent-director has dealt with that agent'),
    ci('then this branch applies'),
  ]],
  ['Phase 1 installed any other way outside the runbook: not a target; the rollback runbook and "Operator actions"', ci('installed in any other way outside this runbook'), [
    ci('installed in any other way outside this runbook is not a target of this runbook'),
    ci(`follow "${ROLLBACK_RUNBOOK_SECTION_TITLE}"`),
    '"agent-director was installed outside the caller\'s switch-over"',
    vocab('operatorActions'),
  ]],
  ['a stop by the runtime re-check: not a switch-over case; the debugging skill instead', ci('runtime re-check'), [
    ci('not a switch-over case'),
    repoLink(DEBUG_SKILL_FILE),
  ]],
]

/** The publishing-host block's elements (the hatch note; hatch A3). */
const PUBLISHING_HOST_ELEMENTS: [element: string, required: readonly Item[]][] = [
  [`/publish needs an agent-director binary the client accepts (${HISTORICAL_RUNBOOK_CLIENT_MIN} or later)`, [
    ci('`/publish` checks that the publishing host has an agent-director binary the client accepts'),
    ci(`${HISTORICAL_RUNBOOK_CLIENT_MIN}, the client's minimum, or later`),
  ]],
  ['publish from a host that already passes that check', [ci('publish from a host that already passes that check')]],
  ["a host with no agent-director installs Phase 1 by agent-director's own install, then publishes", [
    ci("a host with no agent-director installs agent-director's Phase 1 release by agent-director's own install, then publishes"),
    ci('no agents and nothing to back up'),
  ]],
  [`a host below the client's minimum publishes from another host, is not a target, and brings agent-director to ${HISTORICAL_RUNBOOK_AD} first outside the runbook, with no command`, [
    ci(`a host below the client's minimum (${HISTORICAL_RUNBOOK_CLIENT_MIN}) publishes from another host`),
    ci('is not a target of this runbook'),
    ci(`brings agent-director to ${HISTORICAL_RUNBOOK_AD} first, outside this runbook, since step 1 stops on any version but ${HISTORICAL_RUNBOOK_AD}`),
    ci('gives no command for it'),
  ]],
  ['a publishing host needs no operator go-ahead', [ci('a publishing host needs no operator go-ahead')]],
]

/** The step reader's helper, loaded in the `/ci` image from `/tests`, which holds `tests/` without `src/` or the repo's `node_modules`. */
const RUNBOOKS_HELPER = 'tests/test-helpers/runbooks.ts'

/** The directory every file on `RUNBOOKS_HELPER`'s load path must sit in. */
const IMAGE_SAFE_HELPERS_DIR = 'tests/test-helpers/'

/** Each module specifier `text` imports or re-exports: `import … from`, `export … from`, a bare `import '…'`, `import('…')` and `require('…')`. */
function moduleSpecifiers(text: string): string[] {
  const forms = /^\s*(?:import|export)\b[^'";()`]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]/gm
  return [...text.matchAll(forms)].map((m) => m[1] ?? m[2] ?? m[3])
}

/**
 * The files on `entry`'s load path (repo-relative, `entry` first, in the order
 * reached) and its problems: an import of anything but a relative file
 * inside `IMAGE_SAFE_HELPERS_DIR` (`src/`, `agent-director`, a `node:` or
 * other package), and any use of `Bun.`, `process.` or `Deno.`, through
 * which a module reads or writes. `read` gives a file's text. Pure.
 */
function helperLoadPath(entry: string, read: (relPath: string) => string): { files: string[]; problems: string[] } {
  const files = [entry]
  const problems: string[] = []
  for (let k = 0; k < files.length; k++) {
    const file = files[k]
    const text = read(file)
    for (const use of text.match(/\b(?:Bun|process|Deno)\./g) ?? []) problems.push(`${file} uses ${use}`)
    for (const spec of moduleSpecifiers(text)) {
      const target = spec.startsWith('.') ? join(dirname(file), spec) : undefined
      if (target === undefined || !target.startsWith(IMAGE_SAFE_HELPERS_DIR)) problems.push(`${file} imports "${spec}", outside ${IMAGE_SAFE_HELPERS_DIR}`)
      else if (!files.includes(target)) files.push(target)
    }
  }
  return { files, problems }
}

describe(`the switch-over runbook, "${PHASE1_RUNBOOK_SECTION_TITLE}"`, () => {
  describe(`the step reader's load path, from ${RUNBOOKS_HELPER} (ruling Q13; the /ci image's /tests)`, () => {
    test(`${RUNBOOKS_HELPER} and everything it imports sit in ${IMAGE_SAFE_HELPERS_DIR}, import nothing from src/, agent-director or any package, and read and write nothing`, () => {
      expect(helperLoadPath(RUNBOOKS_HELPER, readRepoFile)).toEqual({ files: [RUNBOOKS_HELPER, 'tests/test-helpers/markdown.ts'], problems: [] })
    })

    test.each([
      ['a re-export from src/', `export { PUBLISHING_HOST_BLOCK_HEADING } from '../../src/ad-version-gate.ts'\n`, `${RUNBOOKS_HELPER} imports "../../src/ad-version-gate.ts", outside ${IMAGE_SAFE_HELPERS_DIR}`],
      ['an agent-director import', `import type { UnreachableReason } from 'agent-director'\n`, `${RUNBOOKS_HELPER} imports "agent-director", outside ${IMAGE_SAFE_HELPERS_DIR}`],
      ['a multi-line import from a node: module', `import {\n  readFileSync,\n} from 'node:fs'\n`, `${RUNBOOKS_HELPER} imports "node:fs", outside ${IMAGE_SAFE_HELPERS_DIR}`],
      ['a file read through Bun', `const text = await Bun.file('x').text()\n`, `${RUNBOOKS_HELPER} uses Bun.`],
    ])('self-check: with %s added to the helper, the load-path check names it', (_how, line, problem) => {
      const read = (relPath: string) => (relPath === RUNBOOKS_HELPER ? line : '') + readRepoFile(relPath)
      expect(helperLoadPath(RUNBOOKS_HELPER, read).problems).toEqual([problem])
    })

    test('self-check: a src/ import in a file the helper imports is named with that file', () => {
      const markdown = 'tests/test-helpers/markdown.ts'
      const read = (relPath: string) => (relPath === markdown ? `import { flat } from '../../src/text.ts'\n` : '') + readRepoFile(relPath)
      expect(helperLoadPath(RUNBOOKS_HELPER, read).problems).toEqual([`${markdown} imports "../../src/text.ts", outside ${IMAGE_SAFE_HELPERS_DIR}`])
    })
  })

  describe('the step reader (self-checks, in memory)', () => {
    const section = (...numbers: number[]) => numbers.map((n) => `#### ${stepHeadingPrefix(n)}Do ${n}\nBody ${n}.`).join('\n')

    test('steps 1 to n in order are read by number, each without its heading line', () => {
      expect(runbookSteps(section(1, 2, 3), { count: 3, level: 4, name: 'fixture' })).toEqual([
        { number: 1, title: `${stepHeadingPrefix(1)}Do 1`, line: 0, text: 'Body 1.' },
        { number: 2, title: `${stepHeadingPrefix(2)}Do 2`, line: 2, text: 'Body 2.' },
        { number: 3, title: `${stepHeadingPrefix(3)}Do 3`, line: 4, text: 'Body 3.' },
      ])
    })

    test.each([
      ['missing', section(1, 3), 3, 'fixture: step 2 is missing'],
      ['duplicated', section(1, 2, 2, 3), 3, 'fixture: step 2 appears 2 times'],
      ['out of order', section(1, 3, 2), 3, 'fixture: step 3 is out of order'],
      ['beyond the count', section(1, 2, 3, 4), 3, 'fixture: step 4 is beyond the expected 3 steps'],
      ['at another level', section(1, 2).replace('#### Step 2', '##### Step 2'), 2, 'fixture: step 2 is missing'],
    ])('a step %s throws naming the step', (_how, text, count, message) => {
      expect(() => runbookSteps(text, { count, level: 4, name: 'fixture' })).toThrow(message)
    })

    test("a step's text keeps its lower headings and stops at the next heading of its level or higher", () => {
      const text = `#### ${stepHeadingPrefix(1)}A\none\n##### Detail\ninner\n#### Other block\nafter\n#### ${stepHeadingPrefix(2)}B\ntwo\n### Next section\nout`
      expect(runbookSteps(text, { count: 2, level: 4, name: 'fixture' }).map((step) => step.text)).toEqual(['one\n##### Detail\ninner', 'two'])
    })

    test("with no level given, steps are read at the section's shallowest heading level, its blocks' level", () => {
      const text = `Frame.\n#### A block\nblock\n${section(1, 2)}\n##### ${stepHeadingPrefix(3)}Nested\nnested`
      expect(runbookSteps(text, { count: 2 }).map((step) => step.number)).toEqual([1, 2])
      expect(() => runbookSteps(text.replace('#### A block', '### A block'), { count: 2 })).toThrow('step 1 is missing (no "### Step 1: …" heading)')
    })

    test('with no count given, the highest step number is the count, and a gap below it still throws naming the step', () => {
      expect(runbookSteps(section(1, 2, 3, 4)).map((step) => step.number)).toEqual([1, 2, 3, 4])
      expect(() => runbookSteps(section(1, 2, 4))).toThrow('step 3 is missing')
      expect(() => runbookSteps(section(2, 1))).toThrow('step 2 is out of order')
    })

    test.each([
      ['no heading at all', 'Only prose.', 'step 1 is missing (no "Step 1: …" heading)'],
      ['no step heading', '#### A block\nblock', 'step 1 is missing (no "#### Step 1: …" heading)'],
      ['a step 0', section(0, 1), 'step 0 is not a step number (steps start at 1)'],
    ])('a section with %s throws naming the step, with no name before it when none is given', (_how, text, message) => {
      expect(() => runbookSteps(text)).toThrow(new Error(message))
    })

    test.each(Array.from({ length: SWITCH_OVER_STEP_COUNT }, (_, i) => i + 1))("the helper's step form reads back step %d", (n) => {
      expect(stepNumberOf(`${stepHeadingPrefix(n)}Title`)).toBe(n)
    })

    test.each([REFUSAL_BLOCK_HEADING, PUBLISHING_HOST_BLOCK_HEADING, 'Step 1 Title', 'Step 01: Title', 'Steps 1: Title', 'Step 1: ', 'Step one: Title'])(
      "the helper's step form rejects %p",
      (title) => {
        expect(stepNumberOf(title)).toBeUndefined()
      },
    )
  })

  test('the vocabulary table has a ceiling formula for exactly the ceilings CSCB calls', () => {
    const rows = Object.keys(AD_VOCABULARY).filter((key) => key.startsWith('ceiling ')).map((key) => key.slice('ceiling '.length))
    expect(rows.sort()).toEqual([...CSCB_CEILINGS].sort())
  })

  test.each(overCarriers(SWITCH_OVER_ELEMENTS))('%s, %s: %s', (carrierName, where, element, required, read) => {
    const carrier = read()
    expect({ carrier: carrierName, where, element, missing: missingItems(carrier, textAt(carrier, where), required) }).toEqual({
      carrier: carrierName,
      where,
      element,
      missing: [],
    })
  })

  test('the maintained post-install check discovers pending IDs with list and reads launch_started_at with get', () => {
    const carrier = readRunbookCarrier(RUNBOOK_DOC, operatorText(RUNBOOK_DOC), SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)
    const text = textAt(carrier, 'step 10 › The post-install check')
    const required = [
      code('agent-director list --state pending'),
      ci('to discover pending instance IDs'),
      ci('for each returned instance ID'),
      code('agent-director get --instance-id <instance_id>'),
      ci('check `launch_started_at` in that Full Row if it still reads `pending`'),
    ]
    expect(missingItems(carrier, text, required)).toEqual([])
    const old = text.replace(code('agent-director get --instance-id <instance_id>'), code('agent-director list --state pending'))
    expect(missingItems(carrier, old, required)).toEqual([code('agent-director get --instance-id <instance_id>')])
  })

  describe('negative and order checks', () => {
    test.each(overCarriers([[vocab('baseIndex')], [vocab('paneBaseIndex')]] as const))('%s: step 1 does not name %s', (_name, term, read) => {
      expect(read().steps[0]).not.toContain(term)
    })

    test.each(SWITCH_OVER_CARRIERS)("%s: step 1's version check comes right after the go-ahead item, before anything else", (_name, read) => {
      const items = stepItems(read().steps[0])
      expect(items.findIndex((item) => item.text.includes('Confirm the go-ahead for the switch-over on this host'))).toBe(0)
      expect(items.findIndex((item) => item.text.includes(code('agent-director version')))).toBe(1)
    })

    test.each(overCarriers(UPGRADE_FORMS.map(([label, pattern]) => [label, pattern] as const)))(
      "%s: step 1's version item carries no %s once its `agent-director version` span is removed (ruling C-1)",
      (_name, _label, pattern, read) => {
        expect(withoutAllowedSpan(textAt(read(), "step 1 › agent-director's version"), "step 1's version item")).not.toMatch(pattern)
      },
    )

    test.each(SWITCH_OVER_CARRIERS)('%s: step 8 confirms the go-ahead, stops the agents, backs up, installs, writes [tmux] and restarts serve, in that order', (_name, read) => {
      const step = read().steps[7]
      const order = [
        ci('confirm that the go-ahead for this host still stands'),
        ci('stop every other agent on the host'),
        ci(vocab('sqliteBackup')),
        ci('schema migration adds'),
        ci(`write any non-default ${code(`[${AD_TMUX_TABLE}]`)} values`),
        ci('restart every `agent-director serve` process'),
      ].map((pattern) => step.search(pattern))
      expect(order.filter((at) => at < 0)).toEqual([])
      expect(order).toEqual([...order].sort((a, b) => a - b))
    })

    test.each(SWITCH_OVER_CARRIERS)('%s: step 10 changes the orchestrator prompt, starts the new CSCB, then re-enables the autostart, in that order', (_name, read) => {
      const step = read().steps[9]
      const order = [ci('"kill, then leave the row"'), ci('start the new CSCB'), ci("re-enable the host's autostart for CSCB")].map((pattern) => step.search(pattern))
      expect(order.filter((at) => at < 0)).toEqual([])
      expect(order).toEqual([...order].sort((a, b) => a - b))
    })

    // placement of `tmux kill-session` (steps 5 and 6 only, always
    // `-t =`) and its terms (include-finished, agent-director delete) are
    // checked over the whole of each carrier file by whole-file
    // cases: `killSessionsOutsideSteps`, the step-reader count case,
    // `offListTmuxCommands` and `FORBIDDEN_OPERATOR_TERMS`.
  })

  describe(`the "${REFUSAL_BLOCK_HEADING}" block (gate; hatch A3)`, () => {
    test.each(SWITCH_OVER_CARRIERS)("%s: the helper's heading is the section's first subsection, one level below it, before step 1", (_name, read) => {
      const carrier = read()
      const [first] = headings(carrier.section)
      expect(first?.text).toBe(`${'#'.repeat(carrier.blockLevel)} ${REFUSAL_BLOCK_HEADING}`)
    })

    test.each(overCarriers(PHASE1_REFUSAL_LABELS.map((label) => [label] as const)))('%s: the block names %s as a code span', (_name, label, read) => {
      expect(flat(refusalBlock(read()))).toContain(code(label))
    })

    test.each(SWITCH_OVER_CARRIERS)('%s: the block covers only a refusal before Phase 1 is installed, by step 8 or otherwise', (_name, read) => {
      expect(flat(blockParts(refusalBlock(read()))[0])).toMatch(ci('covers only a refusal before agent-director Phase 1 is installed on the host, by step 8 or otherwise'))
    })

    test.each(overCarriers(REFUSAL_ORDER))('%s, in order: %s', (_name, element, anchor, required, read) => {
      const carrier = read()
      const items = refusalOrderItems(carrier).filter((item) => anchor.test(item.text))
      if (items.length !== 1) throw new Error(`${carrier.name}: ${items.length} items of the ordered list match ${String(anchor)}, expected 1`)
      expect({ element, missing: missingItems(carrier, items[0].text, required) }).toEqual({ element, missing: [] })
    })

    test.each(SWITCH_OVER_CARRIERS)('%s: the ordered elements are items 1 to 4 of the list, in that order', (_name, read) => {
      const items = refusalOrderItems(read())
      expect(REFUSAL_ORDER.map(([, anchor]) => items.filter((item) => anchor.test(item.text)).map((item) => item.n))).toEqual([[1], [2], [3], [4]])
    })

    test.each(overCarriers(REFUSAL_BRANCHES))('%s: %s', (_name, element, part, required, read) => {
      const carrier = read()
      expect({ element, missing: missingItems(carrier, refusalPart(carrier, part), required) }).toEqual({ element, missing: [] })
    })

    test.each(SWITCH_OVER_CARRIERS)('%s: the after-install branch names no `command -v agent-director`', (_name, read) => {
      expect(flat(refusalBlock(read()))).not.toMatch(/command -v agent-director/)
    })

    test.each(SWITCH_OVER_CARRIERS)('%s: a host whose Phase 1 came some other way is offered no "put Phase 1 back and start"', (_name, read) => {
      const carrier = read()
      const part = refusalPart(carrier, ci('installed in any other way outside this runbook'))
      const offers = [...part.matchAll(/put (?:agent-director )?Phase 1 back/gi)].filter((m) => !/\b(?:don't|do not|never|no)\s+$/i.test(part.slice(0, m.index)))
      expect(offers.map((m) => m[0])).toEqual([])
      expect(part).not.toContain(stepLink(10)(carrier))
    })

    test.each(overCarriers(UPGRADE_FORMS.map(([label, pattern]) => [label, pattern] as const)))(
      '%s: the block carries no %s once its `agent-director serve` span is removed (ruling C-1)',
      (_name, _label, pattern, read) => {
        expect(withoutAllowedSpan(flat(refusalBlock(read())), 'refusal block')).not.toMatch(pattern)
      },
    )

    test.each([
      ['another backticked agent-director command', `Stop it (${RUNBOOK_COMMAND_SPANS['refusal block']} included), then run \`agent-director stop-all\`.`, ['backticked agent-director command line']],
      ['the allowed span with arguments', `Restart ${code('agent-director serve --port 1')}.`, ['backticked agent-director command line']],
      ['only the allowed span', `Stop every process (${RUNBOOK_COMMAND_SPANS['refusal block']} included).`, []],
    ])('self-check (ruling C-1): a synthetic block with %s', (_label, block, forms) => {
      expect(upgradeFormsIn(withoutAllowedSpan(block, 'refusal block'))).toEqual(forms)
    })

    test(`self-check (ruling C-1): another agent-director command in step 1's version item still fails`, () => {
      const item = `Run ${RUNBOOK_COMMAND_SPANS["step 1's version item"]}; if it is older, run \`agent-director install --phase1\`.`
      expect(upgradeFormsIn(withoutAllowedSpan(item, "step 1's version item"))).toEqual(['backticked agent-director command line'])
    })
  })

  describe(`the "${PUBLISHING_HOST_BLOCK_HEADING}" block (hatch note)`, () => {
    test.each(overCarriers(PUBLISHING_HOST_ELEMENTS))('%s: %s', (_name, element, required, read) => {
      const carrier = read()
      expect({ element, missing: missingItems(carrier, publishingHostBlock(carrier), required) }).toEqual({ element, missing: [] })
    })

    test.each(overCarriers(UPGRADE_FORMS.map(([label, pattern]) => [label, pattern] as const)))('%s: the block carries no %s', (_name, _label, pattern, read) => {
      expect(publishingHostBlock(read())).not.toMatch(pattern)
    })
  })

  describe(`${RUNBOOK_DOC}: the links and the sections the runbook replaced or kept`, () => {
    const readme = operatorText(RUNBOOK_DOC)
    const migration = () => requiredSection(readme, MIGRATION_HEADING, RUNBOOK_DOC)
    const readmeCarrier = () => readRunbookCarrier(RUNBOOK_DOC, readme, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)

    test('the runtime-stop pointer links a heading inside the debugging skill\'s refusal section', () => {
      const skill = operatorText(DEBUG_SKILL_FILE)
      const part = refusalPart(readmeCarrier(), ci('runtime re-check'))
      const anchors = markdownLinks(part).filter((link) => link.path === relative(dirname(RUNBOOK_DOC), DEBUG_SKILL_FILE)).map((link) => link.anchor)
      expect(anchors).toHaveLength(1)
      const index = headingAnchors(skill).indexOf(anchors[0])
      const parent = sectionRange(skill, `## ${REFUSAL_SECTION_TITLE}`)
      expect(index).toBeGreaterThanOrEqual(0)
      expect(parent).toBeDefined()
      const line = headings(skill)[index].line
      expect(line > parent!.start && line < parent!.end).toBe(true)
    })

    test(`no user-doc heading is "${GONE_TITLE}"`, () => {
      expect(USER_DOC_FILES.flatMap((doc) => headings(readRepoFile(doc)).filter((h) => h.title === GONE_TITLE).map((h) => `${doc}: ${h.text}`))).toEqual([])
    })

    test.each([...USER_DOC_FILES, ...shippedSkillFiles().filter((file) => file.endsWith('.md'))])(`%s links nowhere to "${GONE_TITLE}"`, (file) => {
      const anchor = headingSlug(GONE_TITLE)
      expect(markdownLinks(docText(file)).filter((link) => link.anchor === anchor).map((link) => link.target)).toEqual([])
    })

    const UPGRADING_HEADING = `### ${UPGRADING_TITLE}`
    const upgrading = () => flat(requiredSection(migration(), UPGRADING_HEADING, `${RUNBOOK_DOC}, under "${MIGRATION_HEADING}",`))

    test.each([
      ['config.json rewritten by hand', ci('rewrite `config.json` by hand')],
      ['persona names whose keys do not start with one another', ci("pick persona names whose keys don't start with one another")],
      ['the reply settings', ci('set the reply settings in `config.json`')],
      ['the tokens moved into credentials files', ci('move the tokens into credentials files')],
      ['a Slack app per persona', ci('give each persona its own Slack app')],
      ['who can reach each persona', ci('decide who can reach each persona')],
      ['crontable lines naming personas', ci('rewrite crontable lines to name personas')],
      ['/interject callers sending persona', ci('update `/interject` callers to send `persona`')],
    ])(`"${UPGRADING_HEADING}" keeps its conversion step: %s`, (_label, pattern) => {
      expect(upgrading()).toMatch(pattern)
    })

    test(`"${UPGRADING_HEADING}" assigns preparation to the staged file and placement to the switch-over runbook`, () => {
      expect(linkTexts(upgrading())).toContain('do steps 1, 2, 3, 5 and 6 in the separate staged file at switch-over step 1')
      expect(linkTexts(upgrading())).toContain('do steps 4, 7 and 8 at switch-over step 7')
      // Placement still belongs to the linked runbook, whose steps are audited above.
      expect(upgrading()).toContain('historical Phase 1 transition')
      expect(upgrading()).toContain(`not permission to start current CSCB on ${PHASE1_FLOOR_VERSION}`)
      expect(upgrading()).toContain('(#upgrading-to-per-bot-agent-delivery)')
      expect(flat(readmeCarrier().steps[6])).toContain('config.json')
    })

    test.each([1, 7])(`"${UPGRADING_HEADING}" links switch-over step %d`, (n) => {
      expect(markdownLinks(upgrading()).map((link) => link.anchor)).toContain(readmeCarrier().stepAnchors[n - 1])
    })

    test.each([CLI_COMMAND_STOP_BOTS, 'claude-slack-channel-bots start'])(`"${UPGRADING_HEADING}" no longer holds %s`, (command) => {
      expect(upgrading()).not.toContain(command)
    })
  })
})

// ---------------------------------------------------------------------------
// The rollback runbook (design A3; ruling C-2)
// ---------------------------------------------------------------------------

/** The rollback runbook's step count (steps 1 to 9). */
const ROLLBACK_STEP_COUNT = 9

/** Every carrier of the rollback runbook: its name and its reader. The `RUNBOOK_DOC` section and the CHANGELOG release entry's copy, as for `SWITCH_OVER_CARRIERS`. */
const ROLLBACK_CARRIERS: [name: string, read: () => RunbookCarrier][] = [
  [CHANGELOG_FILE, lazy(() => readRunbookCarrier(CHANGELOG_FILE, historicalRunbookText(releaseEntry(operatorText(CHANGELOG_FILE))), ROLLBACK_HEADING, ROLLBACK_STEP_COUNT))],
]

/** One rollback carrier's place, for the cases that run over every carrier. */
const overRollbackCarriers = <T extends readonly unknown[]>(rows: readonly T[]) =>
  ROLLBACK_CARRIERS.flatMap(([name, read]) => rows.map((row) => [name, ...row, read] as const))

/** A count as the runbooks write it, in words; throws for a count it lacks, so a changed count fails naming it. */
function countWord(n: number): string {
  const words: Record<number, string> = { 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine' }
  const word = words[n]
  if (word === undefined) throw new Error(`countWord has no word for ${n}`)
  return word
}

/** The old CSCB's tmux session names, which the previous CSCB uses again after the rollback (step 5). */
const OLD_SESSION_NAMES = [`${PERSONA_TMUX_SESSION_PREFIX}<name>_<channel>`, `${PERSONA_TMUX_SESSION_PREFIX}<channel ID>`]

/**
 * One row element: where it sits (`frame`, `step <n>` or
 * `step <n> › <item lead>`), the element, and the items its text must hold.
 * The `operator action` rows mark each operator-only action at its step.
 * Links are checked only in `RUNBOOK_DOC` (ruling C-2, below), so the rows hold
 * for a copy whose links differ.
 */
const ROLLBACK_ELEMENTS: [where: string, element: string, required: readonly Item[]][] = [
  // The section-level statements.
  ['frame', `back to the previous CSCB on agent-director ${HISTORICAL_RUNBOOK_AD}; both binaries rolled back together`, [
    ci(`back to the previous CSCB on agent-director ${HISTORICAL_RUNBOOK_AD}`),
    ci('both binaries are rolled back together'),
  ]],
  ['frame', `the previous agent-director is restored only with agent-director's ${vocab('downgradeRecipe')}, never state.db from the switch-over backup`, [
    ci(`the previous agent-director is restored only with agent-director's ${vocab('downgradeRecipe')}, in step 6`),
    ci("never restore `state.db` from the switch-over's backup"),
  ]],
  ['frame', "the reason: the store is shared, and a restore drops other services' rows, leaving their workers running with no row", [
    ci('the store is shared by every agent-director user on the host'),
    ci("a restore would drop the rows of other services' workers spawned since the switch-over, leaving them running with no row"),
  ]],
  ['frame', 'every agent and long-running agent-director process stopped before the previous binary is restored and started again after it (C15)', [
    ci(`every agent on the host, with every long-running agent-director process (${code('agent-director serve')} included), is stopped before the previous binary is restored and started again after it`),
  ]],
  ['frame', 'the switch-over log kept in use; each step says what to record', [ci('keep using the switch-over log'), ci('each step says what to record in it')]],
  ['frame', "commands run as the workers' user in the tmux environment switch-over step 1 pinned", [
    ci("run every command as the workers' user, in the tmux environment switch-over step 1 pinned"),
  ]],
  ['frame', 'operator-only actions are marked "operator action"', [ci('steps marked "operator action" are done by a human on the host')]],
  ['frame', `${vocab('operatorActions')} is that section of agent-director's README`, [ci(`${vocab('operatorActions')} is that section of agent-director's README`)]],

  // Steps 1 and 2.
  ['step 1', "the host's autostart for CSCB disabled until step 9, recorded", [
    ci("disable the host's autostart for CSCB until step 9"),
    ci('record it in the switch-over log'),
  ]],
  ['step 1', "operator action: disabling the host's autostart for CSCB", [ci(`until step 9 ${OPERATOR_ACTION}`)]],
  ['step 2', "the daily agent-director expire switch-over step 11 added removed from the host's sweep schedule, whatever runs it, recorded", [
    ci("remove the daily `agent-director expire` run that switch-over step 11 added to the host's sweep schedule, the cron entry, systemd timer or loop script that runs it"),
    ci('record it in the switch-over log'),
  ]],
  ['step 2', 'before the previous binary is restored, because the older expire does not check tmux', [
    ci('before the previous binary is restored, because the older `expire` does not check tmux'),
  ]],
  ['step 2', 'operator action: removing the daily expire', [ci(`loop script that runs it ${OPERATOR_ACTION}`)]],

  // Step 3.
  ['step 3', `the new CSCB stopped with ${CLI_COMMAND_STOP_BOTS}, whose failure lines the CLI Reference describes`, [
    `claude-slack-channel-bots ${CLI_COMMAND_STOP_BOTS}`,
    ci("the command's failure lines are described in"),
    'Precheck before stopping bots',
    "What the command prints when a bot can't be stopped",
  ]],
  ['step 3', `a persona in ${AD_ERROR_CLASS_CONFLICT}: a human follows ${vocab('operatorActions')} for its session, checks the result and runs ${CLI_COMMAND_STOP_BOTS} again`, [
    `naming a persona in ${AD_ERROR_CLASS_CONFLICT}`,
    ci(`a human follows ${vocab('operatorActions')} for that persona's session, checks the result, and runs ${code(CLI_COMMAND_STOP_BOTS)} again`),
  ]],
  ['step 3', `that session not ended, agent-director not answering or a call ${AD_ERROR_CLASS_UNAVAILABLE} after its retries: plain stop, each persona and session recorded`, [
    ci('if that session cannot be ended that way'),
    ci('the command exits non-zero because agent-director does not answer'),
    `a call stays ${AD_ERROR_CLASS_UNAVAILABLE} after its retries`,
    ci('stop the server with plain `stop`'),
    'claude-slack-channel-bots stop ```',
    ci('record in the switch-over log each persona and session the failed command named'),
  ]],

  // Step 4.
  ['step 4', `agent-director find-missing, then at most ${vocab('waitMinutes')} minutes for every ${SERVICE_LABEL} row, retired keys' rows included, to read ended or missing`, [
    code('agent-director find-missing'),
    ci(`wait at most ${vocab('waitMinutes')} minutes for every \`${SERVICE_LABEL}\` row, the rows of retired persona keys included, to read \`ended\` or \`missing\``),
  ]],
  ['step 4', `a row still live (a retired key whose kill failed, which ${CLI_COMMAND_STOP_BOTS} does not cover) is ended by a human with agent-director kill, its result checked`, [
    ci(`a row still live after that (for example a retired key whose kill failed, which ${code(CLI_COMMAND_STOP_BOTS)} does not cover) is ended by a human`),
    ci('run `agent-director kill --instance-id <id>`, and check its result'),
  ]],
  ['step 4', "the kill's result is checked, and on an error nothing is deleted or respawned", [
    ci(`${code('agent-director kill --instance-id <id>')}, and ${KILL_CAVEAT}`),
  ]],
  ['step 4', `a kill refused with ${AD_ERROR_CLASS_CONFLICT} ("${vocab('notThisLaunch')}") meets a leftover of an earlier launch, handled as ${vocab('operatorActions')} describes`, [
    `refused with ${AD_ERROR_CLASS_CONFLICT} ("${vocab('notThisLaunch')}")`,
    ci('has met a leftover of an earlier launch'),
    ci(`handle it as ${vocab('operatorActions')} describes`),
  ]],
  ['step 4', `kills that keep failing: ${vocab('operatorActions')} for that worker, recorded`, [
    ci(`if these kills keep failing, follow ${vocab('operatorActions')} for that worker, and record it in the switch-over log`),
  ]],
  ['step 4', 'nothing goes on to step 6 while such a worker runs, because every agent must be stopped before the restore (ADA question 9)', [
    ci('nothing goes on to step 6 while such a worker runs, because every agent must be stopped before the previous binary is restored'),
  ]],
  ['step 4', `a worker ${vocab('operatorActions')} cannot end: the rollback stops with Phase 1 installed and the worker goes to agent-director`, [
    ci(`when ${vocab('operatorActions')} cannot end it either`),
    ci('the rollback stops here, with Phase 1 still installed, and the worker is taken to agent-director'),
  ]],
  ['step 4', "then the new CSCB started again, step 2's expire restored and the autostart re-enabled, so the fleet does not stay down", [
    ci('so that the fleet does not stay down while agent-director investigates'),
    ci('start the new CSCB again'),
    ci("restore step 2's daily `expire` to the host's sweep schedule"),
    ci("re-enable the host's autostart for CSCB"),
  ]],
  ['step 4', "operator action: the new CSCB's restart, the expire and the autostart", [ci(`autostart for CSCB ${OPERATOR_ACTION}`)]],
  ['step 4', `a refused restart: the new CSCB stays stopped until agent-director has dealt with the worker, then the refusal block's after-install branch`, [
    ci('if that start is refused, the new CSCB stays stopped until agent-director has dealt with that worker'),
    ci('then follow "A refusal after Phase 1 was installed"'),
    REFUSAL_BLOCK_HEADING,
  ]],

  // Step 5.
  ['step 5', `a read-only tmux ls, as the workers' user on the pinned socket, confirms no ${PERSONA_TMUX_SESSION_PREFIX}<key> session is left`, [
    ci("as the workers' user, on the socket switch-over step 1 pinned, run a read-only `tmux ls`"),
    ci(`confirm that no ${code(`${PERSONA_TMUX_SESSION_PREFIX}<key>`)} session is left`),
    ci("handle each leftover by whether it has a row and, if it has one, by that row's current state"),
  ]],
  ['step 5', `a live row's leftover: agent-director kill of ${PERSONA_INSTANCE_ID_PREFIX}<key>; refused with "${vocab('notThisLaunch')}", ${vocab('operatorActions')}`, [
    ci('a leftover whose row is live'),
    code(`agent-director kill --instance-id ${PERSONA_INSTANCE_ID_PREFIX}<key>`),
    ci(`when that \`kill\` is refused with "${vocab('notThisLaunch')}", handle it as ${vocab('operatorActions')} describes`),
  ]],
  ['step 5', "the live row's kill: its result checked, and on an error nothing deleted or respawned", [
    ci(`${code(`agent-director kill --instance-id ${PERSONA_INSTANCE_ID_PREFIX}<key>`)}, and ${KILL_CAVEAT}`),
  ]],
  ['step 5', `a finished row's own leftover session: as ${vocab('operatorActions')} describes`, [
    new RegExp(`a finished row's own leftover session\\W+handle it as ${escapeRegExp(vocab('operatorActions'))} describes`, 'i'),
  ]],
  ['step 5', 'an operator action refused inside the stopping window or starting-session bound: retried once the longer has passed, the nine settings read again and recorded; a plain kill never refuses so', [
    ci('an operator action refused inside the stopping window or the starting-session bound'),
    ci('retry it once the longer of the two has passed'),
    () => `all ${countWord(AD_TMUX_KEYS.length)} timing settings again, as in switch-over step 1`,
    ci('record them in the switch-over log'),
    ci('a plain `kill` never refuses for that reason'),
  ]],
  ['step 5', "a leftover with no row: as in switch-over step 5, against the previous CSCB's session names", [
    ci('a leftover with no row'),
    ci('switch-over step 5'),
    ci("against the previous CSCB's session names"),
    ...OLD_SESSION_NAMES.map(code),
  ]],
  ['step 5', "each result checked, then find-missing and switch-over step 5's gone check again", [
    ci("check each result, then run `agent-director find-missing` and switch-over step 5's gone check again"),
  ]],
  ['step 5', "no going on while a leftover remains: the previous CSCB's first start deletes every row without a channel label", [
    ci("don't go on while a leftover remains"),
    ci("the previous CSCB's first start deletes every row without a `channel` label"),
  ]],

  // Step 6.
  ['step 6 › Stop every other agent', "every other agent and long-running agent-director process stopped before the restore: workers, hand-started sessions, serve sessions, whose Claude session is stopped too (HO C15; ADA question 9)", [
    ci('before the previous binary is restored, stop every other agent on the host and every long-running agent-director process'),
    ci("orchestrators' workers, hand-started sessions and sessions with an `agent-director serve`"),
    ci('a `serve` runs inside its Claude session, so that session is stopped too'),
  ]],
  ['step 6 › Stop every other agent', 'operator action: stopping every other agent (C15)', [OPERATOR_ACTION]],
  ['step 6 › Stop every other agent', 'confirmed as in switch-over step 8: agent-director list, a read-only tmux ls, recorded', [
    ci('confirm as in'),
    ci('switch-over step 8'),
    ci("`agent-director list` shows each stopped agent's row `ended` or `missing`"),
    ci('a read-only `tmux ls` shows no agent session left'),
    ci('record it in the switch-over log'),
  ]],
  ['step 6 › Stop every other agent', 'no restore while any agent runs; one that cannot be stopped stops the rollback as step 4 says, and the stopped agents start again on Phase 1', [
    ci('the restore does not begin while any agent runs'),
    ci('if one cannot be stopped, the rollback stops as step 4 says'),
    ci('every agent this step stopped is started again on Phase 1 by its owner'),
  ]],
  ['step 6 › Stop every other agent', 'operator action: the stopped agents started again on Phase 1 by their owners', [ci(`started again on Phase 1 by its owner ${OPERATOR_ACTION}`)]],
  ['step 6 › Restore the previous agent-director', `restored with agent-director's ${vocab('downgradeRecipe')}, never from the switch-over's state.db backup`, [
    ci(`with agent-director's ${vocab('downgradeRecipe')}, never from the switch-over's \`state.db\` backup`),
  ]],
  ['step 6 › Restore the previous agent-director', `the recipe drops the ${vocab('migrationColumns')} columns and the ${vocab('storeMeta')} table holding the store's id (HO rev 15, rev 19)`, [
    ci(`drops the ${vocab('migrationColumns')} columns the Phase 1 migration added and its ${vocab('storeMeta')} table, which holds the store's id`),
  ]],
  ['step 6 › Restore the previous agent-director', `the recipe stamps schema version ${vocab('downgradeSchemaVersion')} and deletes no row or history entry; the older binary shows every life's history again`, [
    ci(`stamps schema version ${vocab('downgradeSchemaVersion')}`),
    ci("it deletes no row or history entry, so the older binary shows every life's history again"),
  ]],
  ['step 6 › Restore the previous agent-director', "a later Phase 1 install creates a new store id: an earlier-labelled session reads as another store's, one more reason no agent runs across the restore (HO rev 15)", [
    ci('a later Phase 1 install creates a new store id'),
    ci("a session labelled before the rollback would then read as another agent-director store's session, which agent-director never acts on"),
    ci('one more reason no agent may run across the restore'),
  ]],
  ['step 6 › Start the other agents again', 'every other agent started again by its owner on the previous binary, its serve processes on it', [
    ci('every other agent on the host is started again by its owner on the previous binary, which also starts its `serve` processes on it'),
  ]],
  ['step 6 › Start the other agents again', 'operator action: the other agents started again (C15)', [OPERATOR_ACTION]],

  // Steps 7 to 9.
  ['step 7', 'the shared orchestrator prompt\'s §6 "hold until after" wording reverted', [ci('revert the shared orchestrator prompt\'s "hold until after" wording that switch-over step 11 put out')]],
  ['step 7', 'operator action: reverting the "hold until after" wording', [ci(`put out ${OPERATOR_ACTION}`)]],
  ['step 7', `the "kill, then leave the row" cleanup stays: it works on ${HISTORICAL_RUNBOOK_AD} too (reconcile note)`, [
    ci('the worker cleanup switch-over step 10 changed to "kill, then leave the row" stays'),
    ci(`it works on ${HISTORICAL_RUNBOOK_AD} too`),
  ]],
  ['step 8', `${CONFIG_FILE_NAME}${LAST_APPLIED_FILE_SUFFIX} and ${RETIRED_KEYS_FILE_NAME} moved aside`, [
    ci(`move aside ${code(`${CONFIG_FILE_NAME}${LAST_APPLIED_FILE_SUFFIX}`)} and ${code(RETIRED_KEYS_FILE_NAME)}`),
  ]],
  ['step 8', 'the previous CSCB reinstalled: the version switch-over step 1 recorded, or else the version the host ran before (hatch A3)', [
    ci('reinstall the previous CSCB, the version switch-over step 1 recorded, or else the version the host ran before'),
    'bun install -g claude-slack-channel-bots@<the previous version>',
  ]],
  ['step 8', "switch-over step 1's files put back: the pre-persona config.json, crontable, /interject callers, access.json and the Slack token environment variables", [
    ci('put back what switch-over step 1 saved'),
    ci(`the pre-persona ${code(CONFIG_FILE_NAME)}, the crontable, the \`/interject\` callers`),
    ci("the host crontab's `curl` lines included"),
    code('access.json'),
    ci('the Slack token environment variables'),
  ]],
  ['step 8', "a file whose switch-over step 1 copy is missing is rebuilt by hand from the persona configuration, reversing the manual conversion (hatch A3)", [
    ci("where switch-over step 1's copy of a file is missing, the operator rebuilds the pre-persona file by hand from the persona configuration"),
    ci('reversing the manual conversion'),
  ]],
  ['step 8', 'no tooling for the rebuild: none ships in either direction (hatch A3)', [
    ci('no tooling does this'),
    ci('ships no conversion tooling in either direction'),
  ]],
  ['step 9', "the previous CSCB started, then the host's autostart for CSCB re-enabled, recorded", [
    ci("start the previous CSCB, then re-enable the host's autostart for CSCB"),
    'claude-slack-channel-bots start',
    ci('record it in the switch-over log'),
  ]],
  ['step 9', "operator action: re-enabling the host's autostart for CSCB", [ci(`autostart for CSCB ${OPERATOR_ACTION}`)]],
]

/** The steps that send a human beyond `agent-director kill`, each naming agent-director's "Operator actions" by title. */
const OPERATOR_ACTIONS_STEPS: readonly number[] = [3, 4, 5]

/** True when `path`, read repo-relative (the CHANGELOG copy) or relative to `RUNBOOK_DOC`'s directory, names a user doc. */
function isUserDocPath(path: string): boolean {
  const docs = USER_DOC_FILES as readonly string[]
  return docs.includes(path) || docs.includes(join(dirname(RUNBOOK_DOC), path))
}

/**
 * What in a rollback step-8 text names a tool or command for the rebuild by
 * hand (design A3): a fenced block other than the previous CSCB's reinstall, a
 * code span naming a script or a CSCB subcommand, a link to a file, or
 * conversion wording tied to a tool, script or command. A link to a heading
 * of a user doc (the CHANGELOG copy's form of a same-file link,
 * or a link to the user doc that now holds a section the README once held) is
 * not a file. Takes the flattened step text. Pure; `[]`
 * when none.
 */
function conversionToolsIn(stepText: string): string[] {
  const REINSTALL = /^bun install -g claude-slack-channel-bots@<[^>]+>$/
  const blocks = [...stepText.matchAll(/```\w*\s(.*?)\s?```/g)].map((m) => m[1].trim())
  const prose = stepText.replace(/```\w*\s.*?\s?```/g, ' ')
  return [
    ...blocks.filter((body) => !REINSTALL.test(body)).map((body) => `fenced block: ${body}`),
    ...[...prose.matchAll(/`[^`]*(?:\.(?:sh|ts|js|py)\b|claude-slack-channel-bots\s+\w)[^`]*`/g)].map((m) => `code span: ${m[0]}`),
    ...markdownLinks(prose)
      .filter((link) => link.path !== '' && !(isUserDocPath(link.path) && link.anchor !== ''))
      .map((link) => `link to a file: ${link.target}`),
    ...[...prose.matchAll(/\b(?:conver\w*|migrat\w*)\b[^.]*\b(?:tool|script|command|subcommand)s?\b|\b(?:tool|script|command|subcommand)s?\b[^.]*\bconver\w*/gi)].map((m) => `wording: ${m[0]}`),
  ]
}

/** The heading of `readme` (a user doc) `anchor` resolves to, as GitHub assigns anchors; undefined when none does. */
function headingAt(readme: string, anchor: string): Heading | undefined {
  const index = headingAnchors(readme).indexOf(anchor)
  return index < 0 ? undefined : headings(readme)[index]
}

/** The inline links in `text`, each with its link text and its target split as `markdownLinks` splits it. */
function linksWithText(text: string): { text: string; path: string; anchor: string; target: string }[] {
  return [...text.matchAll(/\[([^\]]*)\]\(([^)\s]+)\)/g)].map(([, linkText, target]) => ({ text: linkText, ...markdownLinks(`[link](${target})`)[0] }))
}

/**
 * What is wrong with the rollback section's heading: exactly
 * one heading carries `ROLLBACK_RUNBOOK_SECTION_TITLE`, at `###`, inside
 * `## Migration`, after the switch-over section ends. Pure; `[]` when all holds.
 */
function rollbackTitleProblems(readme: string): string[] {
  const titled = headings(readme).filter((h) => h.title === ROLLBACK_RUNBOOK_SECTION_TITLE)
  if (titled.length !== 1) return [`${titled.length} ${RUNBOOK_DOC} headings are titled "${ROLLBACK_RUNBOOK_SECTION_TITLE}", expected 1`]
  const [heading] = titled
  const problems: string[] = []
  if (heading.text !== ROLLBACK_HEADING) problems.push(`"${heading.text}" is not "${ROLLBACK_HEADING}"`)
  const migration = sectionRange(readme, MIGRATION_HEADING)
  if (migration === undefined || heading.line <= migration.start || heading.line >= migration.end) {
    problems.push(`"${heading.text}" is not under "${MIGRATION_HEADING}"`)
  }
  const switchOver = sectionRange(readme, SWITCH_OVER_HEADING)
  if (switchOver === undefined || heading.line < switchOver.end) problems.push(`"${heading.text}" is not after "${SWITCH_OVER_HEADING}"`)
  return problems
}

/**
 * Ruling C-2 (design A3): the switch-over runbook's pointers to the rollback
 * runbook are links that resolve. Each pointer phrase, wherever it is
 * written, must be the text of a link resolving to its target: the frame's
 * "rolled back together, by "<title>"" and the refusal block's
 * "follow "<title>"" to the rollback heading, and the refusal block's
 * "step 8 of "<title>"" to rollback step 8; each must be written at least
 * once. The refusal block also links rollback step 4, whose restart it names.
 * Pure; `[]` when all holds.
 */
function rollbackPointerProblems(readme: string): string[] {
  const rollback = sectionRange(readme, ROLLBACK_HEADING)
  if (rollback === undefined) return [`${RUNBOOK_DOC} has no heading "${ROLLBACK_HEADING}"`]
  const switchOver = requiredSection(readme, SWITCH_OVER_HEADING, RUNBOOK_DOC)
  const lines = switchOver.split('\n')
  const first = headings(switchOver)[0]
  const frame = flat(lines.slice(0, first === undefined ? lines.length : first.line).join('\n'))
  const block = flat(requiredSection(switchOver, `#### ${REFUSAL_BLOCK_HEADING}`, `${RUNBOOK_DOC}, under "${SWITCH_OVER_HEADING}",`))
  const isSection = (h: Heading) => h.text === ROLLBACK_HEADING
  const isStep = (n: number) => (h: Heading) => h.line > rollback.start && h.line < rollback.end && h.level === 4 && stepNumberOf(h.title) === n
  const title = escapeRegExp(`"${ROLLBACK_RUNBOOK_SECTION_TITLE}"`)
  const pointers: [where: string, text: string, phrase: RegExp, target: string, resolves: (h: Heading) => boolean][] = [
    ['the switch-over frame', frame, new RegExp(`rolled back together, by ${title}`, 'gi'), 'the rollback section', isSection],
    [`"${REFUSAL_BLOCK_HEADING}"`, block, new RegExp(`follow ${title}`, 'gi'), 'the rollback section', isSection],
    [`"${REFUSAL_BLOCK_HEADING}"`, block, new RegExp(`step 8 of ${title}`, 'gi'), 'rollback step 8', isStep(8)],
  ]
  const problems: string[] = []
  for (const [where, text, phrase, target, resolves] of pointers) {
    const written = [...text.matchAll(phrase)].length
    const linked = linksWithText(text)
      .filter((link) => link.path === '')
      .filter((link) => {
        const h = headingAt(readme, link.anchor)
        return h !== undefined && resolves(h)
      })
      .reduce((n, link) => n + [...link.text.matchAll(phrase)].length, 0)
    if (written === 0) problems.push(`${where} never writes ${String(phrase)}`)
    else if (linked !== written) problems.push(`${where}: ${written - linked} of ${written} pointers ${String(phrase)} are not links resolving to ${target}`)
  }
  const step4 = linksWithText(block).filter((link) => {
    const h = link.path === '' ? headingAt(readme, link.anchor) : undefined
    return h !== undefined && isStep(4)(h)
  })
  if (step4.length === 0) problems.push(`"${REFUSAL_BLOCK_HEADING}" has no link resolving to rollback step 4`)
  return problems
}

describe(`the rollback runbook, "${ROLLBACK_RUNBOOK_SECTION_TITLE}"`, () => {
  const readme = operatorText(RUNBOOK_DOC)

  test(`exactly one ${RUNBOOK_DOC} heading carries the rollback title, a \`###\` under \`## Migration\`, after the switch-over section`, () => {
    expect(rollbackTitleProblems(readme)).toEqual([])
  })

  test.each([
    ['re-levelled', (text: string) => text.replace(`${ROLLBACK_HEADING}\n`, `#${ROLLBACK_HEADING}\n`), 'is not "'],
    ['duplicated', (text: string) => `${text}\n${ROLLBACK_HEADING}\n`, `2 ${RUNBOOK_DOC} headings`],
    ['placed before the switch-over section', (text: string) => text.replace(`${ROLLBACK_HEADING}\n`, '').replace(`${SWITCH_OVER_HEADING}\n`, `${ROLLBACK_HEADING}\n\n${SWITCH_OVER_HEADING}\n`), 'is not after'],
  ])('self-check: with the rollback heading %s, the title case fails', (_how, edit, problem) => {
    const edited = edit(readme)
    expect(edited).not.toBe(readme)
    expect(rollbackTitleProblems(edited).join('\n')).toContain(problem)
  })

  test.each(ROLLBACK_CARRIERS)(`%s: the section reads as steps 1 to ${ROLLBACK_STEP_COUNT}, in order, one heading level below it`, (_name, read) => {
    expect(read().steps).toHaveLength(ROLLBACK_STEP_COUNT)
  })

  describe('the step reader on the rollback section (self-checks, on edited runbook text)', () => {
    const start = readme.indexOf(`${ROLLBACK_HEADING}\n`)
    /** `RUNBOOK_DOC` with `edit` applied to the rollback section and what follows it only. */
    const inRollback = (edit: (rest: string) => string) => readme.slice(0, start) + edit(readme.slice(start))
    const step = (n: number) => `#### ${stepHeadingPrefix(n)}`
    test.each([
      ['missing', inRollback((rest) => rest.replace(step(7), '#### Then: ')), 'step 7 is missing'],
      ['duplicated', inRollback((rest) => rest.replace(step(8), step(7))), 'step 7 appears 2 times'],
      ['out of order', inRollback((rest) => rest.replace(step(7), '#### SWAP: ').replace(step(8), step(7)).replace('#### SWAP: ', step(8))), 'step 8 is out of order'],
      ['beyond the count', inRollback((rest) => rest.replace(step(9), `${step(10)}Extra\n\n${step(9)}`)), 'step 10 is beyond the expected 9 steps'],
    ])('a rollback step %s fails naming the rollback section and the step', (_how, text, message) => {
      expect(start).toBeGreaterThan(0)
      expect(() => readRunbookCarrier(RUNBOOK_DOC, text, ROLLBACK_HEADING, ROLLBACK_STEP_COUNT)).toThrow(`${RUNBOOK_DOC} "${ROLLBACK_HEADING}": ${message}`)
    })
  })

  test.each(overRollbackCarriers(ROLLBACK_ELEMENTS))('%s, rollback %s: %s', (carrierName, where, element, required, read) => {
    const carrier = read()
    expect({ carrier: carrierName, runbook: 'rollback', where, element, missing: missingItems(carrier, textAt(carrier, where), required) }).toEqual({
      carrier: carrierName,
      runbook: 'rollback',
      where,
      element,
      missing: [],
    })
  })

  describe('order rows', () => {
    const ORDERS: [step: number, label: string, order: RegExp[]][] = [
      [6, "step 6 stops every other agent and confirms it, then restores with the recipe, then starts the agents again on the previous binary", [
        ci('stop every other agent on the host'),
        ci("shows each stopped agent's row"),
        ci('restore the previous agent-director'),
        ci(vocab('downgradeRecipe')),
        ci('started again by its owner on the previous binary'),
      ]],
      [8, 'step 8 moves the last-applied record and the retired keys aside, then reinstalls the previous CSCB, then puts back the saved files', [
        ci('move aside'),
        ci('reinstall the previous CSCB'),
        ci('bun install -g claude-slack-channel-bots@'),
        ci('put back what switch-over step 1 saved'),
      ]],
      [9, "step 9 starts the previous CSCB, then re-enables the host's autostart for CSCB", [ci('start the previous CSCB'), ci("re-enable the host's autostart for CSCB")]],
    ]

    test.each(overRollbackCarriers(ORDERS))('%s, step %d: %s, in that order', (_name, n, _label, order, read) => {
      const text = read().steps[n - 1]
      const at = order.map((pattern) => text.search(pattern))
      expect(order.filter((_, i) => at[i] < 0).map(String)).toEqual([])
      expect(at).toEqual([...at].sort((a, b) => a - b))
    })
  })

  describe('cross-step rows', () => {
    // No `tmux kill-session`, include-finished, include_finished or
    // agent-director delete in the section: whole-file cases
    // (`killSessionsOutsideSteps`, `FORBIDDEN_OPERATOR_TERMS`) check every carrier file.

    test.each(overRollbackCarriers(OPERATOR_ACTIONS_STEPS.map((n) => [n] as const)))(
      `%s: step %d, which sends a human beyond \`agent-director kill\`, names ${vocab('operatorActions')} by title`,
      (_name, n, read) => {
        expect(read().steps[n - 1]).toContain(vocab('operatorActions'))
      },
    )

    test.each(overRollbackCarriers(UPGRADE_FORMS.map(([label, pattern]) => [label, pattern] as const)))(
      "%s: step 6's restore item carries no %s: the recipe is agent-director's, named, never spelled out",
      (_name, _label, pattern, read) => {
        expect(textAt(read(), 'step 6 › Restore the previous agent-director')).not.toMatch(pattern)
      },
    )

    test.each(ROLLBACK_CARRIERS)('%s: step 8 names no conversion tool or command for the rebuild by hand (hatch A3)', (_name, read) => {
      expect(conversionToolsIn(read().steps[7])).toEqual([])
    })

    test.each([
      ['a CSCB subcommand', 'Rebuild it with `claude-slack-channel-bots unpersona`.', 'code span'],
      ['a script', 'Run `scripts/unpersona.sh` on the file.', 'code span'],
      ['a fenced command', 'Rebuild it: ```sh cscb-convert config.json ```', 'fenced block'],
      ['a link to a file', 'See [the helper](tools/rebuild.ts).', 'link to a file'],
      ['conversion wording tied to a tool', 'Run the conversion tool on the persona configuration.', 'wording'],
    ])('self-check (hatch A3): a step 8 naming %s is flagged', (_label, text, kind) => {
      expect(conversionToolsIn(flat(`Reinstall: \`\`\`sh bun install -g claude-slack-channel-bots@<v> \`\`\` ${text}`)).map((found) => found.split(':')[0])).toEqual([kind])
    })

    test.each([
      ['a same-file heading link', '(see [Upgrading to personas](#upgrading-to-personas))', []],
      [`a ${RUNBOOK_DOC} heading link, the CHANGELOG copy's form of it`, `(see [Upgrading to personas](${RUNBOOK_DOC}#upgrading-to-personas))`, []],
      [`a link to ${RUNBOOK_DOC} itself`, `(see [the migration page](${RUNBOOK_DOC}))`, ['link to a file']],
    ] as const)('self-check (hatch A3): a step 8 with %s', (_label, text, kinds) => {
      expect(conversionToolsIn(flat(`Rebuild it by hand ${text}.`)).map((found) => found.split(':')[0])).toEqual([...kinds])
    })
  })

  describe(`historical runbook: ruling C-2 and the runbooks' links`, () => {
    const readme = asReadmeText(releaseEntry(operatorText(CHANGELOG_FILE)))
    test("the switch-over runbook's pointers to the rollback runbook and its step 8 are links that resolve (ruling C-2; hatch A3)", () => {
      expect(rollbackPointerProblems(readme)).toEqual([])
    })

    test.each([
      ['rollback step 8 renamed', (text: string) => text.replace(`#### ${stepHeadingPrefix(8)}Reinstall`, `#### ${stepHeadingPrefix(8)}Put back`), 'rollback step 8'],
      ['a step 8 pointer unlinked', (text: string) => text.replace(/\[(step 8 of "[^"]+")\]\(#[^)]+\)/, '$1'), '1 of 2 pointers'],
      ['the frame pointer unlinked', (text: string) => text.replace(/\[(rolled back together, by "[^"]+")\]\(#[^)]+\)/, '$1'), 'the switch-over frame'],
    ])('self-check (ruling C-2): with %s, the pointer case fails', (_how, edit, problem) => {
      const edited = edit(readme)
      expect(edited).not.toBe(readme)
      expect(rollbackPointerProblems(edited).join('\n')).toContain(problem)
    })

    test.each([SWITCH_OVER_HEADING, ROLLBACK_HEADING])(`every same-file link in "%s" resolves to a ${RUNBOOK_DOC} heading`, (heading) => {
      const section = requiredSection(readme, heading, RUNBOOK_DOC)
      const anchors = headingAnchors(operatorText(RUNBOOK_DOC))
      const links = linksWithText(section).filter((link) => link.path === '')
      expect(links.length).toBeGreaterThan(0)
      expect(links.filter((link) => !anchors.includes(link.anchor)).map((link) => link.target)).toEqual([])
    })

    test('each "switch-over step <n>" link in the rollback section resolves to that step of the switch-over section', () => {
      const switchOver = sectionRange(readme, SWITCH_OVER_HEADING)
      if (switchOver === undefined) throw new Error(`${RUNBOOK_DOC} has no heading "${SWITCH_OVER_HEADING}"`)
      const links = linksWithText(requiredSection(readme, ROLLBACK_HEADING, RUNBOOK_DOC)).filter((link) => link.path === '' && /^switch-over step \d+$/i.test(link.text))
      expect(links.length).toBeGreaterThan(0)
      const wrong = links.filter((link) => {
        const h = headingAt(readme, link.anchor)
        return h === undefined || h.line <= switchOver.start || h.line >= switchOver.end || stepNumberOf(h.title) !== Number(/\d+$/.exec(link.text)![0])
      })
      expect(wrong.map((link) => `[${link.text}](${link.target})`)).toEqual([])
    })

    test('docs/registry-install-runbook.md links both runbook sections, and the links resolve', () => {
      const anchors = markdownLinks(readRepoFile('docs/registry-install-runbook.md'))
        .filter((link) => resolve(REPO_ROOT, 'docs', link.path) === resolve(REPO_ROOT, RUNBOOK_DOC))
        .map((link) => link.anchor)
      for (const heading of [SWITCH_OVER_HEADING, ROLLBACK_HEADING]) {
        const anchor = headingSlug(heading.slice('### '.length))
        expect(anchors).toContain(anchor)
        expect(headingAt(readme, anchor)?.text).toBe(heading)
      }
    })
  })
})

/**
 * Paths that exist on one host only, which neither runbook names in either
 * carrier, nor the Migration section of `RUNBOOK_DOC`: the steps name
 * the host's sweep schedule and the shared orchestrator prompt generically
 * instead. Read over those sections only: elsewhere the user docs quote a
 * server log line naming the sweep script, and `team_admin` is an example
 * persona name.
 */
const HOST_SPECIFIC_PATHS = ['find-missing-loop.sh', '~/startup/', 'team_admin/cscb_system_prompt.md', '~/.claude/channels/slack/system-prompt.md', '~/.config/cscb/system-prompt.md', '~/.config/claude-slack-channel-bots/system-prompt.md'] as const

/** The `HOST_SPECIFIC_PATHS` a text names. Pure. */
const hostPathsIn = (section: string) => HOST_SPECIFIC_PATHS.filter((path) => section.includes(path))

/** Each runbook section in each carrier, by name: the switch-over's, then the rollback's. */
const RUNBOOK_SECTIONS: [name: string, read: () => string][] = [
  ...SWITCH_OVER_CARRIERS.map(([name, read]): [string, () => string] => [`${name}, switch-over`, () => read().section]),
  ...ROLLBACK_CARRIERS.map(([name, read]): [string, () => string] => [`${name}, rollback`, () => read().section]),
]

describe('the runbooks name no host-specific path', () => {
  test.each([
    ...RUNBOOK_SECTIONS,
    [`${RUNBOOK_DOC} "${MIGRATION_HEADING}" (to the next \`##\`, both runbooks included)`, () => requiredSection(operatorText(RUNBOOK_DOC), MIGRATION_HEADING, RUNBOOK_DOC)],
  ] satisfies [string, () => string][])(`%s: the text, its headings included, names none of ${HOST_SPECIFIC_PATHS.join(', ')}`, (_name, read) => {
    expect(hostPathsIn(read())).toEqual([])
  })

  test.each(RUNBOOK_SECTIONS)('%s: the section never calls the shared orchestrator prompt the "orchestrator system prompt"', (_name, read) => {
    expect(flat(read())).not.toMatch(ci('orchestrator system prompt'))
  })

  test('self-check: the runbooks with the host-specific wording put back in steps 10 and 11 and rollback steps 2 and 4 is reported in both runbooks', () => {
    const edited = operatorText(RUNBOOK_DOC)
      .replace(', and in its source copy if you keep one,', ', `~/.claude/channels/slack/system-prompt.md`, `~/.config/cscb/system-prompt.md`, `~/.config/claude-slack-channel-bots/system-prompt.md`, and its source copy, `~/projects/team_admin/cscb_system_prompt.md`,')
      .replace("Add it to the host's sweep schedule, the one", "Add it to the host's sweep loop, `~/startup/find-missing-loop.sh`, the script")
      .replace("added to the host's sweep schedule, the cron entry, systemd timer or loop script that runs it", "added to the host's sweep loop, `~/startup/find-missing-loop.sh`")
      .replace("restore step 2's daily `expire` to the host's sweep schedule", "restore step 2's daily `expire` in `~/startup/find-missing-loop.sh`")
    const switchOver = readRunbookCarrier(RUNBOOK_DOC, edited, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)
    const rollback = readRunbookCarrier(RUNBOOK_DOC, edited, ROLLBACK_HEADING, ROLLBACK_STEP_COUNT)
    expect({ switchOver: hostPathsIn(switchOver.section), rollback: hostPathsIn(rollback.section) }).toEqual({
      switchOver: [...HOST_SPECIFIC_PATHS],
      rollback: ['find-missing-loop.sh', '~/startup/'],
    })
    expect(hostPathsIn(textAt(rollback, 'step 2'))).toEqual(['find-missing-loop.sh', '~/startup/'])
    expect(hostPathsIn(textAt(rollback, 'step 4'))).toEqual(['find-missing-loop.sh', '~/startup/'])
  })
})

// ---------------------------------------------------------------------------
// The CHANGELOG release entry (design A3), read through OPERATOR_TEXTS
// ---------------------------------------------------------------------------

/**
 * The release that introduced the switch-over and rollback runbooks. Its CHANGELOG entry, the release entry, carries the two runbook
 * copies and the release notes checks. A later runbook change is
 * made in that copy in place, and the file's first, unreleased entry says
 * what changed (the doc-writing guide's "Release notes (CHANGELOG.md)").
 */
const RUNBOOK_RELEASE_VERSION = '0.11.0'

/** A published release's `##` heading title: its version, then its publish date (`0.11.0 (2026-10-06)`). */
function publishedTitle(version: string): RegExp {
  return new RegExp(`^${escapeRegExp(version)} \\(\\d{4}-\\d{2}-\\d{2}\\)$`)
}

/**
 * The 0-based line range `[start, end)` of the CHANGELOG's release entry,
 * found by its version, never by its place in the file: the one `##` section
 * titled `RUNBOOK_RELEASE_VERSION` and its publish date. Throws unless
 * exactly one `##` heading is.
 */
function releaseEntryRange(changelog: string): { start: number; end: number } {
  const title = publishedTitle(RUNBOOK_RELEASE_VERSION)
  const found = headings(changelog).filter((h) => h.level === 2 && title.test(h.title))
  if (found.length !== 1) {
    throw new Error(`${CHANGELOG_FILE} has ${found.length} \`##\` entries titled ${RUNBOOK_RELEASE_VERSION} and its publish date, expected 1`)
  }
  return sectionRange(changelog, found[0].text)!
}

/** The CHANGELOG's release entry (`releaseEntryRange`): its body, heading line excluded. */
function releaseEntry(changelog: string): string {
  const { start, end } = releaseEntryRange(changelog)
  return changelog.split('\n').slice(start + 1, end).join('\n')
}

/** The release entry's notes: the entry without its two runbook copies, so a note is never found in a runbook's words. */
function releaseNotes(changelog: string): string {
  const entry = releaseEntry(changelog)
  const ranges = [SWITCH_OVER_HEADING, ROLLBACK_HEADING].flatMap((heading) => sectionRange(entry, heading) ?? [])
  return entry
    .split('\n')
    .filter((_, i) => !ranges.some((range) => i >= range.start && i < range.end))
    .join('\n')
}

/** `text` with each inline link replaced by its link text. */
function linkTexts(text: string): string {
  return text.replace(/\[([^\]]*)\]\([^)\s]+\)/g, '$1')
}

/**
 * `text`'s units, flattened: each heading, list item (with its continuation
 * lines) and paragraph. A unit that ends with a colon is read together with
 * the one it introduces (a list item or a fenced command), so an instruction
 * and its command are one unit. Pure.
 */
function textUnits(text: string): string[] {
  const units: string[][] = []
  let open = false
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      open = false
      continue
    }
    const heading = /^#{1,6}\s/.test(line)
    if (!open || heading || /^\s*(?:[-*]|\d+\.)\s/.test(line)) units.push([line])
    else units[units.length - 1].push(line)
    open = !heading
  }
  return units
    .map((lines) => flat(lines.join('\n')).trim())
    .reduce<string[]>((out, unit) => {
      if (out.length > 0 && out[out.length - 1].endsWith(':')) out[out.length - 1] += ` ${unit}`
      else out.push(unit)
      return out
    }, [])
}

/** Each of `required` that `text` lacks, as a problem line. */
function lacking(text: string, required: readonly (string | RegExp)[]): string[] {
  return required.filter((item) => (typeof item === 'string' ? !text.includes(item) : !item.test(text))).map((item) => `lacks ${String(item)}`)
}

/** `check`'s problems on the one release-note unit matching `anchor`, or a problem naming the anchor unless exactly one unit does. */
function noteUnitProblems(changelog: string, anchor: RegExp, check: (unit: string) => string[]): string[] {
  const units = textUnits(releaseNotes(changelog)).filter((unit) => anchor.test(unit))
  if (units.length !== 1) return [`${units.length} release-note units match ${String(anchor)}, expected 1`]
  return check(units[0])
}

/** The heading title of the contract dropped section (replaced by the switch-over runbook). */
const UPGRADE_STEPS_TITLE = 'Upgrade steps'

/** Each heading titled `UPGRADE_STEPS_TITLE` in `text`, and each link to its anchor. Pure. */
function upgradeStepsProblems(text: string): string[] {
  return [
    ...headings(text).filter((h) => h.title.toLowerCase() === UPGRADE_STEPS_TITLE.toLowerCase()).map((h) => `heading "${h.text}"`),
    ...markdownLinks(text).filter((link) => link.anchor === headingSlug(UPGRADE_STEPS_TITLE)).map((link) => `link (${link.target})`),
  ]
}

/** wording for the prompt-open relaunch, which replaces with a check through agent-director. */
const TMUX_FIRST = ci('checks its tmux session first')

/** Each "checks its tmux session first" in `text`, flattened. Pure. */
function tmuxFirstProblems(text: string): string[] {
  return [...flat(text).matchAll(new RegExp(TMUX_FIRST.source, 'gi'))].map((m) => m[0])
}

/** A word that tells the reader to delete a file. */
const DELETE_WORDS = /\b(?:delet\w*|remov\w*|rm|eras\w*|discard\w*)\b/i

/** breaking note, one row per part, each found in the release notes' text with links read as their text. */
const BREAKING_NOTE: [part: string, pattern: RegExp][] = [
  ['this release requires agent-director Phase 1 or later', ci('requires agent-director Phase 1 or later')],
  ['it exits at startup on an older binary', ci('exits at startup on an older agent-director binary')],
  ['no older CSCB may run on the Phase 1 binary', ci('no older CSCB may run on the Phase 1 binary')],
  ['the two are installed, and rolled back, together', /\binstalled together\b[^.]*\brolled back together\b/i],
  ['every agent and long-running agent-director process is stopped before either binary change and started again after it (HO C15; ADA question 9)', ci(
    'every agent on the host, with every long-running agent-director process, is stopped before either binary change and started again after it',
  )],
]

/** An agent-director version named in prose ("agent-director <version>"), its version captured; a sentence's closing full stop is not taken. */
const AD_NAMED_VERSION = /\bagent-director v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g

/** The release entry's row-deletion note: the one note naming agent-director's admin binary. */
const ROW_DELETION_ELEMENT = 'the row-deletion note names `agent-director-admin`, and the agent-director version it names is the Phase 1 floor'

/**
 * The upgrade routes (Task t2.1yd.7f.ob `## Decisions`: the Q2 answer and the
 * 0.19.4 route): operators run only published releases and the optional-Agent
 * bridge was never published, so only a 0.19.5 host upgrades in one step,
 * straight to this release; a 0.19.4 host follows Upgrading to per-Bot Agent
 * Delivery, which installs this release. The CHANGELOG note, the upgrade
 * procedure and the setup skill each name both routes, the 0.19.4 one as a
 * link to that procedure from the carrier (`agentDeliveryRoute`), and no
 * operator text sends a 0.19.4 host straight here (`STRAIGHT_FROM_0194`, a
 * `FORBIDDEN_OPERATOR_TERMS` term, so each hit is reported by file and line).
 */
const ONE_STEP_AGENT_UPGRADE = /\bfrom 0\.19\.5 straight to this release\b/i
const agentDeliveryRoute = (runbook: string) => new RegExp(
  String.raw`\b0\.19\.4\b[^.]*\[Upgrading to per-Bot Agent Delivery\]\(${escapeRegExp(runbook)}#upgrading-to-per-bot-agent-delivery\)`, 'i')
const STRAIGHT_FROM_0194: Term = ['from 0.19.4 straight', /\b(?:from\s+0\.19\.4|0\.19\.5\s+or\s+0\.19\.4|0\.19\.4\s+or\s+0\.19\.5)\s+straight\b/gi]
const AGENT_SELECTION_LINK = `(${RUNBOOK_DOC}#upgrading-to-agent-selection)`
/** The unpublished bridge's release note, which no CHANGELOG entry carries. */
const UNPUBLISHED_BRIDGE_RELEASE_ELEMENT = 'no release note describes the unpublished optional-Agent bridge'
const UNPUBLISHED_BRIDGE_RELEASE_HEADING = '### Agent declaration compatibility'

/** Note identity is independent of its tested prose and shared migration link.
 * Multiple releases can contain the same subsection title; retain every one. */
function releaseSubsections(changelog: string, title: string): string[] {
  return headings(changelog).filter(h => h.text === title).map(h =>
    requiredSection(changelog.split('\n').slice(h.line).join('\n'), title, CHANGELOG_FILE))
}

function unpublishedBridgeReleaseProblems(changelog: string): string[] {
  const entries = releaseSubsections(changelog, UNPUBLISHED_BRIDGE_RELEASE_HEADING)
  return entries.length === 0 ? [] : [`${entries.length} "${UNPUBLISHED_BRIDGE_RELEASE_HEADING}" note(s) describe the unpublished bridge`]
}

const REQUIRED_AGENT_RELEASE_ELEMENT = 'required Agent note leads with both upgrade routes and links the maintained procedure'
const REQUIRED_AGENT_RELEASE_ITEMS = [
  /requires `agent`/i, /exact `"claude"`/i, /refuses that persona alone/i,
  /other personas run/i, /conversation and stored work are kept/i,
  ONE_STEP_AGENT_UPGRADE, agentDeliveryRoute(RUNBOOK_DOC),
  /add `"agent": "claude"` to every Bot/i, /read[^.]*preview/i, /confirm/i,
  `[Upgrading to agent selection]${AGENT_SELECTION_LINK}`,
]
/** `section`'s top-level `- ` list items, each with its indented continuation paragraphs, flattened. Pure. */
function listItemsOf(section: string): string[] {
  const items: string[][] = []
  let current: string[] | undefined
  for (const line of section.split('\n')) {
    if (line.startsWith('- ')) items.push(current = [line])
    else if (current && (line.trim() === '' || /^[ \t]/.test(line))) current.push(line)
    else current = undefined
  }
  return items.map(lines => flat(lines.join('\n')).trim())
}
/** The one Breaking changes note, in any release, whose first words match `lead`, read with its continuation paragraphs; throws unless exactly one does. */
function breakingChangesNote(changelog: string, lead: RegExp, what: string): string {
  const notes = releaseSubsections(changelog, '### Breaking changes').flatMap(listItemsOf).filter(note => lead.test(note))
  if (notes.length !== 1) throw new Error(`expected one ${what} note, found ${notes.length}`)
  return notes[0]
}
function requiredAgentReleaseEntry(changelog: string): string {
  return breakingChangesNote(changelog, /^- Every persona now\b/, 'required Agent')
}
function requiredAgentReleaseProblems(changelog: string): string[] {
  const missing = docRowProblems(requiredAgentReleaseEntry, REQUIRED_AGENT_RELEASE_ITEMS, changelog)
  if (missing.length) return missing
  return orderedTextProblems(requiredAgentReleaseEntry(changelog), [
    ONE_STEP_AGENT_UPGRADE, agentDeliveryRoute(RUNBOOK_DOC), /add `"agent": "claude"` to every Bot/i,
    /read[^.]*preview/i, /confirm/i,
  ])
}

/**
 * The release note on the maintained downgrade (the held-Bot precondition,
 * Task t2.1yd.7f.ob `## Decisions`): going back to 0.19.5 first fixes or
 * removes each Bot without a supported `agent`, because this release skips
 * that Bot's value checks, and only then makes the 0.19.5 edits.
 */
const DOWNGRADE_RELEASE_ELEMENT = 'downgrade note fixes or removes each Bot without a supported `agent` before the 0.19.5 edits'
const HELD_BOT_PRECONDITION = /\bfix or remove each Bot without a supported `agent`/i
const DOWNGRADE_RELEASE_ORDER = [
  /\bto go back to 0\.19\.5\b/i, HELD_BOT_PRECONDITION, /\bremove every Codex Bot\b/i,
  /\bremove `agent`/i, /\bconfirm on the running current release\b/i,
]
function downgradeReleaseNote(changelog: string): string {
  return breakingChangesNote(changelog, /^- The maintained \[Downgrading to an earlier release\]\(/, 'maintained downgrade')
}
function downgradeReleaseProblems(changelog: string): string[] {
  const missing = docRowProblems(downgradeReleaseNote, [...DOWNGRADE_RELEASE_ORDER, `(${RUNBOOK_DOC}#downgrading-to-an-earlier-release)`], changelog)
  return missing.length ? missing : orderedTextProblems(downgradeReleaseNote(changelog), DOWNGRADE_RELEASE_ORDER)
}

const AGENT_DELIVERY_RELEASE_ELEMENT = 'Agent Delivery bridge release note describes optional preparation and downgrade'
const AGENT_DELIVERY_RELEASE_LINK = `(${RUNBOOK_DOC}#upgrading-to-per-bot-agent-delivery)`
const AGENT_DELIVERY_RELEASE_ITEMS = [
  code('agent_delivery'), ...AGENT_DELIVERY_VALUES.map(value => code(JSON.stringify(value))), /optional/i,
  /no effect/i, /running session/i, /Conversation(?: is)? kept/i,
  /next release requires[^.]*every Claude Bot/i, /first Launch/i,
  /add/i, /preview/i, /confirm/i, /0\.19\.2 and earlier/i, /remove/i,
  AGENT_DELIVERY_RELEASE_LINK, `(${RUNBOOK_DOC}#downgrading-to-an-earlier-release)`,
]

/** Published bridge identity is its version; before cutting it, its dated preparation note identifies Unreleased. */
function agentDeliveryReleaseEntry(changelog: string): string {
  const entries = headings(changelog).filter(h => h.level === 2)
    .filter(h => /^0\.19\.3\b/.test(h.title) || (/^Unreleased\b/.test(h.title)
      && /on 0\.19\.3/.test(requiredSection(changelog, h.text, CHANGELOG_FILE))))
    .map(h => requiredSection(changelog, h.text, CHANGELOG_FILE))
  if (entries.length !== 1) throw new Error(`expected one Agent Delivery bridge release entry, found ${entries.length}`)
  return flat(entries[0])
}

const AGENT_DELIVERY_CURRENT_RELEASE_ELEMENT = 'required Agent Delivery release coordinates installation and rollback'
const AGENT_DELIVERY_JOINT_INSTALL = ci(`this CSCB release and agent-director ${AGENT_DELIVERY_FLOOR_VERSION} install together in one coordinated install step`)
const AGENT_DELIVERY_JOINT_ROLLBACK = /roll back agent-director and CSCB together, never CSCB alone/i
// Related obligations stay within the scoped passage while allowing short
// prose insertions, e.g. "together in one edit" and "ordinary preview".
const DOC_SAME_EDIT = /\b(?:same|one)\b[\w\s`.-]{0,32}\bedit\b/i
const DOC_BEFORE_PREVIEW = /before.{0,24}preview\/confirmation/i
const AGENT_DELIVERY_CURRENT_RELEASE_ITEMS = [
  AGENT_DELIVERY_JOINT_INSTALL, AGENT_DELIVERY_RELEASE_LINK,
  /remove.{0,32}`busy_send_timing`.{0,32}`agent_delivery`.{0,24}every Bot/i, /`config\.json`(?:\s+[\w-]+){0,2}\s+edit\b/i, DOC_SAME_EDIT,
  /preview.{0,24}confirm.{0,32}running.{0,24}timing-capable release/i,
  /verify `config\.json\.last-applied`.{0,32}neither key/i, /before.{0,24}earlier loader.{0,24}either file/i,
  /0\.19\.4 bridge already rejects timing/i, /0\.19\.2 and earlier also reject delivery/i,
  AGENT_DELIVERY_JOINT_ROLLBACK,
  `(${RUNBOOK_DOC}#downgrading-to-an-earlier-release)`,
]

/** Its required-field declaration survives release preparation and an empty new Unreleased. */
function agentDeliveryCurrentReleaseEntry(changelog: string): string {
  const entries = headings(changelog).filter(h => h.level === 2)
    .map(h => requiredSection(changelog, h.text, CHANGELOG_FILE))
    .filter(text => text.includes('- **Breaking:** every Claude Bot requires its own `agent_delivery`'))
  if (entries.length !== 1) throw new Error(`expected one required Agent Delivery release entry, found ${entries.length}`)
  return flat(entries[0])
}

const PROMPT_RELEASE_ELEMENT = 'persona prompt keys and confirmed next-launch timing appear together'
const PROMPT_RELEASE_ITEMS = [
  code('append_system_prompt_file'), code('system_prompt_mode'), /\bpersonas?\b/i, /\bconfirm/i,
  /\bown\b/i, /\binherit/i, /next launch/i, /\(docs\/reload\.md(?:#[\w-]+)?\)/,
]

const PROMPT_UPGRADE_ELEMENT = 'per-persona launch files, earlier conversations and the ordered fresh-start procedure'
const PROMPT_UPGRADE_ITEMS = [
  /(?:each persona|per.persona|persona.s own)[^.]*prompt file[^.]*launch|launch[^.]*prompt file[^.]*each persona/i,
  /`fresh_system_prompt`[^.]*\btrue\b[^.]*earlier release(?:[^.`]|`[^`]*`)*shared prompt file/i,
  /shared prompt file[^.]*tag description[^.]*readable[^.]*(?:server-wide|top-level)[^.]*file/i,
  /(?:applied|confirmed) (?:top-level|server-wide) mode/i,
  /(?:own|override)[^.]*next fresh conversation/i,
  /\bfalse\b[^.]*(?:keep|retain)[^.]*prompt[^.]*fresh conversation/i,
  /`resume_enabled`[^.]*\bfalse\b[^.]*preview[^.]*confirm[^.]+(?:check|verify)[^.]*`config\.json\.last-applied`/i,
  /`config\.json\.last-applied`.*`claude-slack-channel-bots clean_restart --server`[^.]*fresh conversations/i,
  /clean_restart --server`.*(?:restore|re-enable|set back)[^.]*`resume_enabled`[^.]*confirm[^.]*(?:server start|restart the server)/i,
]

const PROMPT_RELEASE_NOTE_IDENTITY = '- **Per-persona system prompt file and mode.**'

/** Follow the unique revised feature note through publication, never a historical substitute. */
function promptReleaseNote(text: string): string {
  const notes = textUnits(text).filter(unit => unit.startsWith(PROMPT_RELEASE_NOTE_IDENTITY))
  if (notes.length !== 1) throw new Error(`expected one revised persona prompt release note, found ${notes.length}`)
  return notes[0]!
}

/**
 * One row element of the release entry: its name and its check,
 * which returns the CHANGELOG text's problems (`[]` when the element holds).
 * Each check is self-checked below on the CHANGELOG with that element reverted
 * to wording, or, for an element lacked, broken.
 */
const GUIDED_SETUP_RELEASE_ELEMENT = 'Guided Setup and both user skill targets for every profile'
const GUIDED_SETUP_RELEASE_ITEMS: readonly DocItem[] = [
  /Guided Setup|setup wizard/i, /chosen Agent|selected Agent/i,
  ...INSTRUCTION_PROFILES.map(profile => profile.displayName),
  'setup-slack-channel-bots', 'debug-slack-channel-bots',
  ...[...new Set(INSTRUCTION_PROFILES.map(profile => profile.userSkillsSubdir))],
  /never[^.]*tokens?|tokens?[^.]*never/i,
]
const GUIDED_SETUP_RELEASE_EXAMPLE = '# Changelog\n\n## Unreleased\n\n' +
  '- **Guided Setup from either Agent.** Guided Setup configures the selected Agent from ' + INSTRUCTION_PROFILES.map(p => p.displayName).join(', ') +
  '. Both setup-slack-channel-bots and debug-slack-channel-bots are linked into ' +
  [...new Set(INSTRUCTION_PROFILES.map(p => p.userSkillsSubdir))].join(', ') + '. Tokens never enter the chat.\n'
function guidedSetupReleaseEntry(text: string): string {
  const notes = textUnits(text).filter(unit => unit.startsWith('- **Guided Setup from either Agent.**'))
  if (notes.length !== 1) throw new Error(`expected one Guided Setup release note, found ${notes.length}`)
  return flat(notes[0]!.slice('- **Guided Setup from either Agent.**'.length))
}

// Product support only: independent of CI/native provenance and AD's release pins.
const CODEX_PRODUCT_MINIMUM_TEXT = 'Codex 0.179.0 or later'
const CODEX_PRODUCT_SUPPORT = new RegExp(`Codex Bots support (?:\\*\\*)?${escapeRegExp(CODEX_PRODUCT_MINIMUM_TEXT)}\\b`, 'i')
const CODEX_SUPPORT_CLAUSE = new RegExp(`support ${escapeRegExp(CODEX_PRODUCT_MINIMUM_TEXT)}`, 'i')
const NO_RUNTIME_CODEX_CHECK = /\b(?:checks? no runtime Codex version|(?:no|without) (?:normalization or )?runtime Codex version check|(?:does not|never) check(?:s)? (?:the )?runtime Codex version)\b/i
const NO_INFERRED_CODEX_VERSION = readinessGroup(/\binfers no version failure from /, [
  /a missing program/, /(?:a )?sign-in failure/,
  /(?:a )?(?:row (?:remaining|that remains) `pending`|`pending` row)/,
], /(?=[,.;!?]|$)/)

/** The A/B feature bullet with its continuation paragraphs, even after publication. */
function codexSupportReleaseNote(text: string): string {
  const lead = '- **Claude and Codex personas are supported.**'
  const entries = headings(text).filter(h => h.level === 2)
    .map(h => requiredSection(text, h.text, CHANGELOG_FILE))
  const notes = entries.flatMap(entry => {
    const lines = splitFences(entry).prose.split('\n')
    return lines.flatMap((line, start) => {
      if (!line.startsWith(lead)) return []
      const next = lines.findIndex((line, i) => i > start && /^\S/.test(line))
      return [lines.slice(start, next < 0 ? lines.length : next).join('\n')]
    })
  })
  if (notes.length !== 1) throw new Error(`expected one Codex A/B support note, found ${notes.length}`)
  return notes[0]!
}

const codexReleasePart = (lead: string) => (text: string): string => {
  const units = textUnits(codexSupportReleaseNote(text)).filter(unit => unit.startsWith(lead))
  if (units.length !== 1) throw new Error(`expected one Codex A/B release paragraph: ${lead}`)
  return units[0]!
}
const CODEX_RELEASE_ROWS: readonly DocRow[] = [
  ['Codex A/B support minimum and no runtime diagnosis', codexReleasePart('- **Claude and Codex personas are supported.**'), [
    CODEX_PRODUCT_SUPPORT, NO_RUNTIME_CODEX_CHECK, NO_INFERRED_CODEX_VERSION,
  ]],
  ['Codex A/B current, legacy, unknown and absent readiness reasons', codexReleasePart('Stuck-launch notices'), [
    readinessClause(/`executable_unavailable`/, /human installation\/launcher checks/),
    readinessClause(/`resume_goal`/, /a human to answer any resume-goal choice/),
    readinessClause(/`resume_goal`/, /first prompt in the Bot.s pane/),
    /provider or goal lookup can fail with no visible choice/i,
    readinessClause(/Legacy `version_unqualified` on a retained Launch/, /no version prescription/),
    () => CODEX_READINESS_VERSION_UNQUALIFIED_LINE.split('. ')[1]!.replace(/\.$/, ''),
    () => CODEX_READINESS_UNKNOWN_LINE,
    /An unknown value yields[^.]*unknown\.\x60 without echoing it/i,
    readinessGroup(/an /, [/absent reason/, /Claude row/], / gets no reason line\b/),
  ]],
  ['Codex A/B distinct manual resume holds keep the Conversation and queue', codexReleasePart('Resume preparation'), [
    /two distinct Operator holds/i,
    ...RESUME_REFUSALS.map(([cause]) => code(cause)),
    readinessClause(/`launch_adapter_unavailable`/, /requires installation repair and checking the reported outcome\/current row/),
    /a late refusal can need launch restoration/i,
    /Only `goal_helper_cleanup_unverified` establishes that this attempt launched no Agent/i,
    /a human must check for and remove surviving goal lookup helpers/i,
    readinessGroup(/Both keep the /, [/Conversation/, /queued work/], /(?=[,.;!?]|$)/),
    readinessGroup(/no automatic /, [/retry/, /kill/, /replacement/, /fresh Conversation/], /(?=[,.;!?]|$)/),
    /before clearing the hold by hand through the usual recovery gates/i,
    ...RESUME_REFUSALS.map(([cause]) => () => docLink(CHANGELOG_FILE, DEBUG_SKILL_FILE, headingSlug(`Symptom: ${
      cause === RESUME_CAUSE_LAUNCH_ADAPTER_UNAVAILABLE ? 'The launch adapter is unavailable on resume' : 'Goal lookup helper cleanup is unverified on resume'
    }`))),
  ]],
]
const CODEX_RELEASE_REVERSALS: readonly (readonly [row: number, pattern: RegExp, replacement: string])[] = [
  [0, CODEX_SUPPORT_CLAUSE, 'support only a historical Codex build'],
  [0, /no runtime Codex version check/, 'a mandatory runtime Codex version check'],
  [0, /infers no version failure/, 'infers a version failure'],
  [1, /Legacy `version_unqualified` on a retained Launch/, 'Current `version_unqualified` on every Launch'],
  [1, /no visible choice/, 'a required visible choice'],
  [1, /without echoing it/, 'while echoing it'],
  [1, /an absent reason or Claude row gets no reason line/, 'an absent reason gets no reason line but a Claude row gets one'],
  [2, /checking the reported outcome\/current row/, 'ignoring the reported outcome/current row'],
  [2, /a late refusal can need launch restoration/, 'a late refusal never needs launch restoration'],
  [2, /Only `goal_helper_cleanup_unverified` establishes/, '`launch_adapter_unavailable` also establishes'],
  [2, /Both keep the Conversation and queued work/, 'Both keep the Conversation but discard queued work'],
  [2, /no automatic retry, kill, replacement or fresh Conversation/, 'no automatic kill, but automatic retry, replacement or fresh Conversation'],
  [2, /before clearing the hold by hand through the usual recovery gates/, 'after automatically clearing the hold and bypassing the usual recovery gates'],
]
const RELEASE_ENTRY_CHECKS: [element: string, problems: (changelog: string) => string[]][] = [
  ['exactly one unreleased entry, the first `##` entry in the file', (changelog) => {
    const entries = headings(changelog).filter((h) => h.level === 2)
    const unreleased = entries.filter((h) => /\bunreleased\b/i.test(h.title))
    return [
      ...(unreleased.length === 1 ? [] : [`${unreleased.length} unreleased \`##\` entries, expected 1`]),
      ...(entries.length > 0 && unreleased.includes(entries[0]) ? [] : [`the first \`##\` entry, "${entries[0]?.text}", is not an unreleased one`]),
    ]
  }],
  [UNPUBLISHED_BRIDGE_RELEASE_ELEMENT, unpublishedBridgeReleaseProblems],
  [REQUIRED_AGENT_RELEASE_ELEMENT, requiredAgentReleaseProblems],
  [DOWNGRADE_RELEASE_ELEMENT, downgradeReleaseProblems],
  [GUIDED_SETUP_RELEASE_ELEMENT, text => docRowProblems(guidedSetupReleaseEntry, GUIDED_SETUP_RELEASE_ITEMS, text)],
  ...CODEX_RELEASE_ROWS.map(([element, passage, items]): [string, (text: string) => string[]] =>
    [element, text => docRowProblems(passage, items, text)]),
  [AGENT_DELIVERY_RELEASE_ELEMENT, changelog => docRowProblems(agentDeliveryReleaseEntry, AGENT_DELIVERY_RELEASE_ITEMS, changelog)],
  [PROMPT_RELEASE_ELEMENT, text => docRowProblems(promptReleaseNote, PROMPT_RELEASE_ITEMS, text)],
  [PROMPT_UPGRADE_ELEMENT, text => docRowProblems(promptReleaseNote, PROMPT_UPGRADE_ITEMS, text)],
  [AGENT_DELIVERY_CURRENT_RELEASE_ELEMENT, changelog => docRowProblems(agentDeliveryCurrentReleaseEntry, AGENT_DELIVERY_CURRENT_RELEASE_ITEMS, changelog)],
  ...BREAKING_NOTE.map(([part, pattern]): [string, (changelog: string) => string[]] => [
    `the breaking note: ${part}`,
    (changelog) => lacking(flat(linkTexts(releaseNotes(changelog))), [pattern]),
  ]),
  ['`access.json` is kept until rollback is no longer wanted, because the previous CSCB reads it', (changelog) =>
    lacking(flat(releaseNotes(changelog)), [ci('keep `access.json` until rollback is no longer wanted, because the previous CSCB reads it')])],
  ['nothing in the file tells the reader to delete `access.json`', (changelog) =>
    textUnits(changelog).filter((unit) => /\baccess\.json\b/.test(unit) && DELETE_WORDS.test(unit)).map((unit) => `a delete instruction: ${unit}`)],
  ['the prompt-open relaunch note says the server checks the session through agent-director', (changelog) =>
    noteUnitProblems(changelog, ci('prompt or question open'), (unit) => lacking(unit, [ci('checks the session through agent-director')]))],
  [`the note "The server's own tmux commands act only on a bot's own session" is gone`, (changelog) =>
    [...flat(changelog).matchAll(/the server's own tmux commands/gi)].map((m) => `the dropped note is back: ${m[0]}`)],
  [`the prefix-key note's reason is sentence and does not name agent-director ${HISTORICAL_RUNBOOK_AD}`, (changelog) =>
    noteUnitProblems(changelog, ci("may start with another persona's key"), (unit) => [
      // DOCS_PREFIX_KEY_REASON: from the loader's builder, with other checks below.
      ...lacking(unit, [DOCS_PREFIX_KEY_REASON]),
      ...(unit.includes('0.10.0') ? [`names ${HISTORICAL_RUNBOOK_AD}: ${unit}`] : []),
    ])],
  ['the fresh-once note stays, its rows kept and never resumed, pointing to the switch-over runbook', (changelog) =>
    noteUnitProblems(changelog, ci('starts fresh once'), (unit) => [
      ...lacking(unit, [/\brows? (?:are|is) kept\b/i, ci('never resumed')]),
      ...(linksWithText(unit).some((link) => link.anchor === headingSlug(PHASE1_RUNBOOK_SECTION_TITLE) && (link.path === '' || link.path === 'README.md'))
        ? []
        : [`no link to "${PHASE1_RUNBOOK_SECTION_TITLE}"`]),
    ])],
  [ROW_DELETION_ELEMENT, (changelog) =>
    noteUnitProblems(changelog, ci(code('agent-director-admin')), (unit) => {
      const versions = [...unit.matchAll(AD_NAMED_VERSION)].map((m) => m[1])
      return [
        ...(versions.length > 0 ? [] : ['names no agent-director version']),
        ...versions.filter((v) => v !== HISTORICAL_RUNBOOK_FLOOR).map((v) => `names agent-director ${v}, not the Phase 1 floor ${HISTORICAL_RUNBOOK_FLOOR}`),
      ]
    })],
]

/** One release-entry check by its element; throws naming an element the table lacks. */
function releaseCheck(element: string): (changelog: string) => string[] {
  const row = RELEASE_ENTRY_CHECKS.find(([name]) => name === element)
  if (row === undefined) throw new Error(`RELEASE_ENTRY_CHECKS has no element "${element}"`)
  return row[1]
}

/**
 * The names the design-note entries introduce (the section's ruling: only these
 * are pinned, each through the `src/` export that defines it, no sentence
 * pinned), with the component and source of each.
 */
const HATCH_NOTE_NAMES: [name: string, source: string][] = [
  [CLEAR_LATCH_COMMAND, 'src/clear-latch.ts CLEAR_LATCH_COMMAND'],
  [SERVER_PORT_FILE_NAME, 'src/clear-latch.ts SERVER_PORT_FILE_NAME'],
  [CLI_TEARDOWN_FAILED_LABEL, 'src/cli-teardown.ts CLI_TEARDOWN_FAILED_LABEL'],
  [PERSONA_KILL_FAILED_LABEL, 'src/kill-failure-alert.ts PERSONA_KILL_FAILED_LABEL'],
  [PERSONA_KILL_SURVIVOR_LABEL, 'src/kill-failure-alert.ts PERSONA_KILL_SURVIVOR_LABEL'],
  [CLEAN_RESTART_NOT_RESTARTED_LABEL, 'src/cli-teardown.ts CLEAN_RESTART_NOT_RESTARTED_LABEL'],
  ...startSummaryCountLabels().map((label): [string, string] => [label, 'src/session-manager.ts startupSummaryEnding']),
  [UNAVAILABLE_RETRY_CAUSE_COLLISION, "src/unavailable-retry.ts UNAVAILABLE_RETRY_CAUSE_COLLISION (the retry cause's rename)"],
]

/**
 * The start summary's five counts added, as src/session-manager.ts's
 * `startupSummaryEnding` writes them: each count given its own number, then
 * its label read after that number. Throws naming a count it can't find.
 */
function startSummaryCountLabels(): string[] {
  const numbered = { failed: 1, notBroughtUp: 2, notReconnected: 3, latched: 4, retrying: 5, sequenceWaiting: 6, held: 7, freshRetired: 8 }
  const parts = startupSummaryEnding(numbered).split(', ')
  return (['latched', 'retrying', 'sequenceWaiting', 'held', 'freshRetired'] as const).map((key) => {
    const part = parts.find((p) => p.startsWith(`${numbered[key]} `))
    if (part === undefined) throw new Error(`startupSummaryEnding wrote no "${numbered[key]} …" part for ${key}`)
    return part.slice(`${numbered[key]} `.length)
  })
}

/** Prose inline/reference links from `text` (fences excluded) that resolve nowhere: a same-file anchor `text` lacks, or a file (relative to `file`'s directory) or its heading that does not exist. */
function brokenRepoLinks(file: string, text: string, packageEntries?: readonly string[], files = {
  exists: (path: string) => existsSync(path),
  read: (path: string) => readFileSync(path, 'utf-8'),
}): { checked: number; broken: string[] } {
  const own = headingAnchors(text)
  const prose = splitFences(text).prose
  // Classify the parsed, HTML-unescaped URI before percent decoding (target),
  // retaining decoded path/anchor only for filesystem and heading resolution.
  const links = markdownLinks(prose).filter((link) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(link.target))
  const broken = links.flatMap((link) => {
    if (link.path === '') return own.includes(link.anchor) ? [] : [`${file} -> ${link.target} (no such heading in ${file})`]
    const target = resolve(REPO_ROOT, dirname(file), link.path)
    if (packageEntries && !packageIncludes(relative(REPO_ROOT, target), packageEntries)) {
      return [`${file} -> ${link.target} (not shipped by package.json files)`]
    }
    if (!files.exists(target)) return [`${file} -> ${link.target} (no such file)`]
    if (link.anchor === '') return []
    return headingAnchors(files.read(target)).includes(link.anchor) ? [] : [`${file} -> ${link.target} (no such heading in ${link.path})`]
  })
  return { checked: links.length, broken }
}

/** The manifest's inclusive patterns/directories minus every explicit exclusion. */
function packageIncludes(file: string, entries: readonly string[]): boolean {
  const matches = (entry: string) => {
    const pattern = entry.replace(/\/$/, '')
    return new Bun.Glob(pattern).match(file) || new Bun.Glob(`${pattern}/**`).match(file)
  }
  return !file.startsWith('../') && entries.some(entry => !entry.startsWith('!') && matches(entry))
    && !entries.some(entry => entry.startsWith('!') && matches(entry.slice(1)))
}

/** Discover the packaged Markdown carriers, including future docs/skills entries. */
function packagedMarkdownFiles(entries: readonly string[]): string[] {
  return [...new Set(entries.filter(entry => /^(?:README\.md$|docs\/|skills\/)/.test(entry)).flatMap(entry => {
    const path = resolve(REPO_ROOT, entry)
    const pattern = existsSync(path) && statSync(path).isDirectory() ? `${entry.replace(/\/$/, '')}/**/*` : entry
    return [...new Bun.Glob(pattern).scanSync({ cwd: REPO_ROOT, onlyFiles: true })]
  }))].filter(file => file.endsWith('.md') && packageIncludes(file, entries)).sort()
}

/** The package audit shares the repository resolver, including its fence/reference handling. */
function brokenPackageLinks(file: string, text: string, entries: readonly string[], files?: Parameters<typeof brokenRepoLinks>[3]): { checked: number; broken: string[] } {
  return brokenRepoLinks(file, text, entries, files)
}

/** Each part of a runbook section (its text before the first subsection, then each subsection by heading), flattened, for a word-for-word comparison. */
function sectionChunks(section: string): { heading: string; text: string }[] {
  const lines = section.split('\n')
  const hs = headings(section)
  return [-1, ...hs.map((h) => h.line)].map((start, k) => ({
    heading: k === 0 ? '(before the first subsection)' : hs[k - 1].text,
    text: flat(lines.slice(start + 1, k < hs.length ? hs[k].line : lines.length).join('\n')).trim(),
  }))
}

/** The line of a CHANGELOG runbook copy that names the `RUNBOOK_DOC` section as the maintained copy. */
const MAINTAINED_COPY = ci('is the maintained copy of this runbook')

/**
 * A CHANGELOG runbook copy as `RUNBOOK_DOC` writes it: its maintained-copy
 * line dropped, each `docs/migration.md#` link read as a same-file link, and
 * each other repository link, repo-relative in the CHANGELOG, read relative
 * to `RUNBOOK_DOC`'s directory.
 */
function asReadmeText(section: string): string {
  return section
    .split('\n')
    .filter((line) => !MAINTAINED_COPY.test(line))
    .join('\n')
    .replace(/\]\(([^)\s#]+)(#[^)\s]*)?\)/g, (whole, path: string, anchor: string | undefined) => {
      if (/^[a-z]+:/i.test(path)) return whole
      if (path === RUNBOOK_DOC) return `](${anchor ?? ''})`
      return `](${relative(dirname(RUNBOOK_DOC), path)}${anchor ?? ''})`
    })
}

/** The two runbooks the release entry copies: each section's title and heading. */
const RUNBOOK_COPIES: [title: string, heading: string][] = [
  [PHASE1_RUNBOOK_SECTION_TITLE, SWITCH_OVER_HEADING],
  [ROLLBACK_RUNBOOK_SECTION_TITLE, ROLLBACK_HEADING],
]

describe('the CHANGELOG release entry, read through OPERATOR_TEXTS (list)', () => {
  const changelog = () => operatorText(CHANGELOG_FILE)

  describe('OPERATOR_TEXTS', () => {
    test("holds exactly operator texts, the README's sections now spread over the user docs and CONTRIBUTING.md, each read from the repository", () => {
      expect(OPERATOR_TEXTS.map(([name]) => name)).toEqual([
        'README.md',
        'docs/configuration.md',
        'docs/server-settings.md',
        'docs/channel-modes.md',
        'docs/reload.md',
        'docs/cli.md',
        'docs/bots.md',
        'docs/scheduled-prompts.md',
        'docs/agent-director.md',
        'docs/troubleshooting.md',
        'docs/migration.md',
        'CONTRIBUTING.md',
        'skills/debug-slack-channel-bots/SKILL.md',
        'skills/install-cscb/SKILL.md',
        'skills/setup-slack-channel-bots/SKILL.md',
        'docs/architecture.md',
        'docs/engineering-guide.md',
        'CHANGELOG.md',
      ])
      expect(OPERATOR_TEXTS.filter(([, read]) => read().trim() === '').map(([name]) => name)).toEqual([])
    })

    test('SHIPPED_TEXTS, which the forbidden-term audit reads, holds every user doc and CONTRIBUTING.md, and neither the CHANGELOG nor an internal docs/ guide', () => {
      const names = SHIPPED_TEXTS.map(([name]) => name)
      expect([...USER_DOC_FILES, CONTRIBUTING_FILE].filter((doc) => !names.includes(doc))).toEqual([])
      expect(names.filter((name) => name === CHANGELOG_FILE || (name.startsWith('docs/') && !(USER_DOC_FILES as readonly string[]).includes(name)))).toEqual([])
    })

    test.each(OPERATOR_TEXTS)(`%s: no heading titled "${UPGRADE_STEPS_TITLE}" and no link to its anchor`, (_name, read) => {
      expect(upgradeStepsProblems(read())).toEqual([])
    })

    test.each(OPERATOR_TEXTS)('%s: no "checks its tmux session first"', (_name, read) => {
      expect(tmuxFirstProblems(read())).toEqual([])
    })

    test.each([
      ['a heading', `### ${UPGRADE_STEPS_TITLE}\n\nTake these steps in order.`, upgradeStepsProblems, [`heading "### ${UPGRADE_STEPS_TITLE}"`]],
      ['a link to its anchor', `Stop the old bots (step 1 of [${UPGRADE_STEPS_TITLE}](#${headingSlug(UPGRADE_STEPS_TITLE)})).`, upgradeStepsProblems, [`link (#${headingSlug(UPGRADE_STEPS_TITLE)})`]],
      ['the relaunch wording, wrapped', 'but the server checks its tmux\nsession first and relaunches it', tmuxFirstProblems, ['checks its tmux session first']],
    ] as const)("self-check: %s is reported", (_label, text, problems, expected) => {
      expect(problems(text)).toEqual([...expected])
    })
  })

  describe('the release entry', () => {
    test.each(RELEASE_ENTRY_CHECKS)('%s', (element, problems) => {
      expect({ element, problems: problems(changelog()) }).toEqual({ element, problems: [] })
    })

    const promptNoteReverts: [how: string, count: number, edit: (text: string, note: string) => string][] = [
      ['the entire revised note removed', 0, (text, note) => text.replace(rawLiteral(note), '')],
      ['the revised identity and obligations removed', 0, (text, note) => text.replace(rawLiteral(note), () =>
        note.replace(PROMPT_RELEASE_NOTE_IDENTITY, '- **Prompt settings.**')
          .replaceAll(code('system_prompt_mode'), 'omitted')
          .replaceAll(code('fresh_system_prompt'), 'omitted'))],
      ['a duplicate complete revised note', 2, (text, note) =>
        text.replace(rawLiteral(note), () => `${note}\n\n${note}`)],
      ['an incomplete revised identity under another heading', 2, text =>
        `${text}\n## Duplicate prompt context\n\n${PROMPT_RELEASE_NOTE_IDENTITY} Incomplete duplicate.\n`],
    ]
    test.each(promptNoteReverts.flatMap(([how, count, edit]) =>
      [PROMPT_RELEASE_ELEMENT, PROMPT_UPGRADE_ELEMENT].map(element => [element, how, count, edit] as const),
    ))('self-check: "%s" rejects %s despite complete historical prompt text', (element, _how, count, edit) => {
      const text = changelog()
      // Explicitly historical: this complete rc.2 note must never satisfy the revised-note rows.
      const historical = textUnits(requiredSection(text, /^## 0\.20\.0-rc\.2 \(/, CHANGELOG_FILE))
        .filter(unit => unit.startsWith('- Each persona now has its own generated prompt file at launch.'))
      expect(historical).toHaveLength(1)
      expect(lacking(historical[0]!, [...PROMPT_RELEASE_ITEMS, ...PROMPT_UPGRADE_ITEMS])).toEqual([])
      expect(releaseCheck(element)(text)).toEqual([])
      const edited = edit(text, promptReleaseNote(text))
      expect(edited).not.toBe(text)
      expect(textUnits(edited)).toContain(historical[0]!)
      expect(releaseCheck(element)(edited)).toEqual([
        `expected one revised persona prompt release note, found ${count}`,
      ])
    })

    test.each([PROMPT_RELEASE_ELEMENT, PROMPT_UPGRADE_ELEMENT])(
      'self-check: "%s" follows the revised prompt note through publication and an empty Unreleased', element => {
        const text = changelog()
        const published = text.replace(/^## Unreleased\b.*$/m, '## Unreleased\n\n## Published prompt release')
        expect(published).not.toBe(text)
        expect(promptReleaseNote(published)).toBe(promptReleaseNote(text))
        expect(releaseCheck(element)(published)).toEqual([])
      },
    )

    const breakingNote = (text: string) => text.replace(/^### Requires agent-director Phase 1\n[\s\S]*?(?=^### )/m, '')
    const REVERTS: [element: string, how: string, edit: (text: string) => string][] = [
      [RELEASE_ENTRY_CHECKS[0][0], 'an earlier release entry placed first', (text) => text.replace(/^## /m, '## 1.0.0\n\nAn earlier release.\n\n## ')],
      [RELEASE_ENTRY_CHECKS[0][0], 'a second unreleased entry', (text) => `${text}\n## Unreleased (patch)\n\nMore.\n`],
      [RELEASE_ENTRY_CHECKS[0][0], 'the unreleased entry published, none left', (text) => text.replace(/^## Unreleased\b.*$/m, '## 0.11.1 (2026-10-07)')],
      [UNPUBLISHED_BRIDGE_RELEASE_ELEMENT, 'the unpublished bridge note back', text =>
        text.replace(/^### Breaking changes$/m, `${UNPUBLISHED_BRIDGE_RELEASE_HEADING}\n\nThe preparation bridge made \`agent\` optional.\n\n### Breaking changes`)],
      [REQUIRED_AGENT_RELEASE_ELEMENT, 'the required declaration removed', text =>
        withItemCut(text, requiredAgentReleaseEntry, /requires `agent`/i)],
      [DOWNGRADE_RELEASE_ELEMENT, 'the held-Bot precondition removed', text =>
        withItemCut(text, downgradeReleaseNote, HELD_BOT_PRECONDITION)],
      [DOWNGRADE_RELEASE_ELEMENT, 'the held-Bot precondition moved after the 0.19.5 edits', text => {
        // Swap it with the confirmation, inside the note only, so every word stays.
        const start = text.indexOf('- The maintained [Downgrading to an earlier release]('), end = text.indexOf('\n### ', start)
        const note = text.slice(start, end)
        const [held, confirm] = [HELD_BOT_PRECONDITION, /\bconfirm on the running current release\b/i].map(p => note.match(p)![0])
        return text.slice(0, start) + note.replace(held, 'SWAP_NOTE_PART').replace(confirm, held).replace('SWAP_NOTE_PART', confirm) + text.slice(end)
      }],
      ...GUIDED_SETUP_RELEASE_ITEMS.map((item): [string, string, (text: string) => string] => [
        GUIDED_SETUP_RELEASE_ELEMENT, `Guided Setup note lacking ${String(item)}`, text =>
          withItemCut(text, guidedSetupReleaseEntry, resolveItem(item)),
      ]),
      ...CODEX_RELEASE_ROWS.flatMap(([element, passage, items]) => items.map((item): [string, string, (text: string) => string] => [
        element, `A/B note lacking ${String(item)}`, text => withItemCut(text, passage, resolveItem(item)),
      ])),
      ...CODEX_RELEASE_REVERSALS.map(([row, pattern, replacement]): [string, string, (text: string) => string] => {
        const [element, passage] = CODEX_RELEASE_ROWS[row]!
        return [element, `A/B policy reversed: ${String(pattern)}`, text => {
          expect(releaseCheck(element)(text)).toEqual([])
          const edited = withPassageReplaced(text, passage, pattern, replacement)
          expect(edited).not.toBe(text)
          expect(releaseCheck(element)(edited).length).toBeGreaterThan(0)
          // Keeping the complete original note elsewhere cannot rescue its maintained paragraph.
          return `${edited}\n## Context for sensitivity control\n\n${passage(text)}\n`
        }]
      }),
      ...AGENT_DELIVERY_RELEASE_ITEMS.map((item): [string, string, (text: string) => string] => [
        AGENT_DELIVERY_RELEASE_ELEMENT, `bridge note lacking ${String(item)}`, text =>
          item === AGENT_DELIVERY_RELEASE_LINK
            ? text.replaceAll(AGENT_DELIVERY_RELEASE_LINK, '(bridge-procedure-removed)')
            : withItemCut(text, agentDeliveryReleaseEntry, item),
      ]),
      ...AGENT_DELIVERY_CURRENT_RELEASE_ITEMS.map((item): [string, string, (text: string) => string] => [
        AGENT_DELIVERY_CURRENT_RELEASE_ELEMENT, `current note lacking ${String(item)}`,
        text => withItemCut(text, agentDeliveryCurrentReleaseEntry, item),
      ]),
      ...PROMPT_RELEASE_ITEMS.map((item): [string, string, (text: string) => string] => [
        PROMPT_RELEASE_ELEMENT, `prompt note lacking ${String(item)}`,
        text => {
          const note = promptReleaseNote(text)
          expect(lacking(note, PROMPT_RELEASE_ITEMS)).toEqual([])
          const cut = note.replace(new RegExp(typeof item === 'string' ? escapeRegExp(item) : item.source, 'gi'), 'omitted')
          expect(cut).not.toBe(note)
          return text.replace(rawLiteral(note), () => cut)
        },
      ]),
      ...PROMPT_UPGRADE_ITEMS.map((item): [string, string, (text: string) => string] => [
        PROMPT_UPGRADE_ELEMENT, `upgrade note lacking ${String(item)}`,
        text => withItemCut(text, promptReleaseNote, item),
      ]),
      ...BREAKING_NOTE.map(([part]): [string, string, (text: string) => string] => [`the breaking note: ${part}`, "the breaking note dropped, as in the contract entry", breakingNote]),
      ['`access.json` is kept until rollback is no longer wanted, because the previous CSCB reads it', 'the keep sentence dropped', (text) =>
        text.replace(/ Keep `access\.json` until rollback is no longer wanted, because the previous CSCB reads it\./, '')],
      ['nothing in the file tells the reader to delete `access.json`', "upgrade note back", (text) =>
        `${text}\n### Upgrade note: leftover \`access.json\`\n\nAn upgraded host keeps any existing \`access.json\` in the state directory. The server never reads it, so it is an ignored file. Delete it by hand once the personas are running:\n\n\`\`\`sh\nrm "\${SLACK_STATE_DIR:-$HOME/.claude/channels/slack}/access.json"\n\`\`\`\n`],
      ['the prompt-open relaunch note says the server checks the session through agent-director', "tmux-first wording", (text) =>
        text.replace('checks the session through agent-director', 'checks its tmux session first')],
      [RELEASE_ENTRY_CHECKS.find(([e]) => e.startsWith('the note "'))![0], "note back", (text) =>
        text.replace(/^- \*\*One stuck persona/m, "- **The server's own tmux commands act only on a bot's own session.** When the server ends a bot's leftover tmux session before a relaunch, it now names the session exactly.\n- **One stuck persona")],
      [RELEASE_ENTRY_CHECKS.find(([e]) => e.startsWith("the prefix-key note's"))![0], "reason", (text) =>
        text.replace(/The reason: [^\n]*?could reach another persona's session\./, `agent-director ${HISTORICAL_RUNBOOK_AD} finds a persona's tmux session by a name that also matches the start of a longer one, so with such a pair it could read, type into or end the other persona's session.`)],
      [RELEASE_ENTRY_CHECKS.find(([e]) => e.startsWith("the prefix-key note's"))![0], 'the reason sentence dropped, no version named', (text) =>
        text.replace(/ The reason: [^\n]*?could reach another persona's session\./, '')],
      ['the fresh-once note stays, its rows kept and never resumed, pointing to the switch-over runbook', "pointer to the upgrade steps", (text) =>
        text.replace(/(starts fresh once\.[^\n]*?)\(see \[[^\]]*\]\([^)]*\)\)/i, `$1(step 1 of [${UPGRADE_STEPS_TITLE}](#${headingSlug(UPGRADE_STEPS_TITLE)}))`)],
      [ROW_DELETION_ELEMENT, 'another agent-director version named', (text) =>
        text.replace(`agent-director ${HISTORICAL_RUNBOOK_FLOOR}, its Phase 1 release`, `agent-director ${HISTORICAL_RUNBOOK_AD}, its Phase 1 release`)],
      [ROW_DELETION_ELEMENT, 'a release candidate of the floor named', (text) =>
        text.replace(`agent-director ${HISTORICAL_RUNBOOK_FLOOR}, its Phase 1 release`, `agent-director ${HISTORICAL_RUNBOOK_FLOOR}-rc.1, its Phase 1 release`)],
      [ROW_DELETION_ELEMENT, 'no version named', (text) =>
        text.replace(`agent-director ${HISTORICAL_RUNBOOK_FLOOR}, its Phase 1 release`, "agent-director's Phase 1 release")],
      [ROW_DELETION_ELEMENT, '`agent-director-admin` dropped', (text) =>
        text.replace('its separate `agent-director-admin` binary', 'a separate binary')],
    ]

    test('Guided Setup follows its unique feature note after publication leaves Unreleased empty', () => {
      const published = GUIDED_SETUP_RELEASE_EXAMPLE.replace('## Unreleased\n\n', '## Unreleased\n\n---\n\n## 0.20.1 (2026-12-28)\n\n')
      expect(releaseCheck(GUIDED_SETUP_RELEASE_ELEMENT)(GUIDED_SETUP_RELEASE_EXAMPLE)).toEqual([])
      expect(releaseCheck(GUIDED_SETUP_RELEASE_ELEMENT)(published)).toEqual([])
      expect(guidedSetupReleaseEntry(published)).toBe(guidedSetupReleaseEntry(GUIDED_SETUP_RELEASE_EXAMPLE))
      expect(releaseCheck(GUIDED_SETUP_RELEASE_ELEMENT)('# Changelog\n\n## Unreleased\n\n')).not.toEqual([])
      const missing = published.replace('- **Guided Setup from either Agent.**', '- **Another feature.**')
      expect(releaseCheck(GUIDED_SETUP_RELEASE_ELEMENT)(missing)).not.toEqual([])
      const duplicate = published + '\n\n## 0.19.0 (2026-01-01)\n\n- **Guided Setup from either Agent.** ' + guidedSetupReleaseEntry(published) + '\n'
      expect(releaseCheck(GUIDED_SETUP_RELEASE_ELEMENT)(duplicate)).not.toEqual([])
    })

    test.each(REVERTS)('self-check: "%s" fails with %s', (element, _how, edit) => {
      const text = element === GUIDED_SETUP_RELEASE_ELEMENT ? GUIDED_SETUP_RELEASE_EXAMPLE : changelog()
      if (element === GUIDED_SETUP_RELEASE_ELEMENT) expect(releaseCheck(element)(text)).toEqual([])
      const edited = edit(text)
      expect(edited).not.toBe(text)
      expect(releaseCheck(element)(edited)).not.toEqual([])
    })

    test.each(HATCH_NOTE_NAMES)('the release notes name %s as a code span (%s)', (name) => {
      expect(flat(releaseNotes(changelog()))).toContain(code(name))
    })
  })

  describe(`the runbook copies (hatch A3: the ${RUNBOOK_DOC} section is the maintained copy)`, () => {
    test.each(RUNBOOK_COPIES)(`the copy of "%s" sits in the ${RUNBOOK_RELEASE_VERSION} entry, the release that introduced it, and nowhere else in the file`, (_title, heading) => {
      const text = changelog()
      const { start, end } = releaseEntryRange(text)
      expect(headings(text).filter((h) => h.text === heading).map((h) => h.line > start && h.line < end)).toEqual([true])
    })

    test('self-check: the release entry is found by its version and publish date, not by its place', () => {
      const text = changelog()
      expect(releaseEntry(text.replace(/^## /m, '## 0.12.0 (2026-11-01)\n\nA later release.\n\n## '))).toBe(releaseEntry(text))
      const undated = text.replace(new RegExp(`^## ${escapeRegExp(RUNBOOK_RELEASE_VERSION)} \\(.*$`, 'm'), `## ${RUNBOOK_RELEASE_VERSION}`)
      expect(undated).not.toBe(text)
      expect(() => releaseEntry(undated)).toThrow(
        `${CHANGELOG_FILE} has 0 \`##\` entries titled ${RUNBOOK_RELEASE_VERSION} and its publish date, expected 1`,
      )
      expect(() => releaseEntry(`${text}\n## ${RUNBOOK_RELEASE_VERSION} (2026-10-07)\n\nAgain.\n`)).toThrow(
        `${CHANGELOG_FILE} has 2 \`##\` entries titled ${RUNBOOK_RELEASE_VERSION} and its publish date, expected 1`,
      )
    })

    test.each(RUNBOOK_COPIES)(`the copy of "%s" names the ${RUNBOOK_DOC} section as the maintained copy, by a link that resolves`, (title, heading) => {
      const units = textUnits(requiredSection(releaseEntry(changelog()), heading, CHANGELOG_FILE)).filter((unit) => MAINTAINED_COPY.test(unit))
      expect(units).toHaveLength(1)
      const anchor = headingSlug(title)
      expect(linksWithText(units[0]).filter((link) => link.path === RUNBOOK_DOC && link.anchor === anchor).map((link) => link.target)).toEqual([`${RUNBOOK_DOC}#${anchor}`])
      expect(headingAt(operatorText(RUNBOOK_DOC), anchor)?.text).toBe(heading)
    })

    test.each(RUNBOOK_COPIES)('the historical copy of "%s" remains distinct from the maintained released-0.12 runbook', (_title, heading) => {
      const current = requiredSection(operatorText(RUNBOOK_DOC), heading, RUNBOOK_DOC)
      const historical = asReadmeText(requiredSection(releaseEntry(changelog()), heading, CHANGELOG_FILE))
      expect(sectionChunks(historical)).not.toEqual(sectionChunks(current))
      expect(historical).toContain('0.10.0')
    })

    // The audit reads only SHIPPED_TEXTS, so the runbooks' token-variable check does not reach the CHANGELOG's.
    test.each(RUNBOOK_COPIES)('the copy of "%s" names no Slack token environment variable (the runbooks never name one)', (_title, heading) => {
      const group = FORBIDDEN_TERMS.find((g) => g.name === 'the token environment variables')
      if (group === undefined) throw new Error('FORBIDDEN_TERMS has no group "the token environment variables"')
      const section = requiredSection(releaseEntry(changelog()), heading, CHANGELOG_FILE)
      expect(findTerms(CHANGELOG_FILE, section, group.terms).map(formatHit)).toEqual([])
      expect(flat(section)).toMatch(ci('the Slack token environment variables'))
    })
  })

  describe('links', () => {
    test(`every link in ${CHANGELOG_FILE} resolves: a same-file anchor to a heading in it, a README.md or other repository link to an existing file and heading`, () => {
      const { checked, broken } = brokenRepoLinks(CHANGELOG_FILE, changelog())
      expect(broken).toEqual([])
      expect(checked).toBeGreaterThan(0)
    })

    test.each([
      [`a link to the removed "${GONE_TITLE}"`, `See [${GONE_TITLE}](README.md#${headingSlug(GONE_TITLE)}).`, `${CHANGELOG_FILE} -> README.md#${headingSlug(GONE_TITLE)} (no such heading in README.md)`],
      ['a same-file anchor with no heading', `See [${UPGRADE_STEPS_TITLE}](#${headingSlug(UPGRADE_STEPS_TITLE)}).`, `${CHANGELOG_FILE} -> #${headingSlug(UPGRADE_STEPS_TITLE)} (no such heading in ${CHANGELOG_FILE})`],
      ['a missing file', 'See [the notes](docs/no-such-file.md).', `${CHANGELOG_FILE} -> docs/no-such-file.md (no such file)`],
    ])('self-check: %s fails naming the link', (_label, text, problem) => {
      expect(brokenRepoLinks(CHANGELOG_FILE, text).broken).toEqual([problem])
    })
  })
})

// ---------------------------------------------------------------------------
// no operator text sends the operator to an agent-director
// install-gate record. agent-director ships none (contract A-19); the go-ahead is
// the operator's, recorded in the switch-over log.
// ---------------------------------------------------------------------------

/**
 * An agent-director install-gate file, record, line, entry or log (the install
 * gate's own one too), or a gate record by any other name, matched across a
 * line wrap. An operator text names one only in step 1's denial, which
 * `SHIPS_NO_DENIAL` passes.
 */
const INSTALL_GATE_ARTIFACT: Term = [
  'an install-gate file, record, line or entry, or a gate record',
  /\b(?:install[-\s]gate(?:['’]s)?\s+(?:files?|records?|lines?|entr(?:y|ies)|logs?)|gate(?:['’]s)?\s+records?)\b/gi,
]

/**
 * Step 1's sanctioned denial, "agent-director ships no install-gate file or
 * record", as the text right before an `INSTALL_GATE_ARTIFACT` hit (across a
 * line wrap). Only a hit it ends right before passes; one after any other
 * "no" ("has no", "there is no") is reported.
 */
const SHIPS_NO_DENIAL = /\bagent-director\s+ships\s+no\s+$/i

/**
 * The lines 0.11.0's runbook had the operator read from and write to that
 * record: this host's dated go line (steps 1 and 8, the publishing host) and
 * its dated post-install check line (step 10). No operator text names either,
 * denied or not.
 */
const INSTALL_GATE_LINES: readonly Term[] = [
  ['a go line', /\bgo[-\s]lines?\b/gi],
  ['a post-install check line', /\bpost-install\s+check\s+lines?\b/gi],
]

/** Each `INSTALL_GATE_ARTIFACT` hit in `text` (the text `file`) not right after `SHIPS_NO_DENIAL`, then each `INSTALL_GATE_LINES` hit. Pure. */
function installGateHits(file: string, text: string): TermHit[] {
  const denied = (index: number) => SHIPS_NO_DENIAL.test(text.slice(Math.max(0, index - 64), index))
  return [
    ...findTermsAt(file, text, [INSTALL_GATE_ARTIFACT]).filter(({ index }) => !denied(index)),
    ...findTermsAt(file, text, INSTALL_GATE_LINES),
  ].map(({ hit }) => hit)
}

/** `text` with every line outside `range` blanked, so a check reads only that range and still names each hit by its line in the file. */
function onlyLines(text: string, range: { start: number; end: number }): string {
  return text
    .split('\n')
    .map((line, i) => (i >= range.start && i < range.end ? line : ''))
    .join('\n')
}

/**
 * The texts an operator reads for the switch-over, [name, text]: every
 * operator text (`OPERATOR_TEXTS`), the CHANGELOG read as its release entry
 * only (the runbook copies and their release's notes; a later entry may say
 * what changed), every other shipped skill file, and the registry-install
 * runbook, which a publishing host follows.
 */
const SWITCH_OVER_OPERATOR_TEXTS: [name: string, read: () => string][] = [
  ...OPERATOR_TEXTS.map(([name, read]): [string, () => string] =>
    name === CHANGELOG_FILE
      ? [`${CHANGELOG_FILE} (its ${RUNBOOK_RELEASE_VERSION} entry)`, () => {
          const text = read()
          return onlyLines(text, releaseEntryRange(text))
        }]
      : [name, read]),
  ...shippedSkillFiles()
    .filter((file) => !OPERATOR_TEXTS.some(([name]) => name === file))
    .map((file): [string, () => string] => [file, () => readRepoFile(file)]),
  ['docs/registry-install-runbook.md', () => readRepoFile('docs/registry-install-runbook.md')],
]

describe('no operator text sends the operator to an agent-director install-gate record (contract A-19)', () => {
  test.each(SWITCH_OVER_OPERATOR_TEXTS)('%s: names no install-gate record, go line or post-install check line for the operator to read or write', (name, read) => {
    expect(installGateHits(name, read()).map(formatHit)).toEqual([])
  })

  // 0.11.0's runbook wording, which these cases report.
  test.each([
    [
      "step 1's go-line item",
      "1. **The go line.** Confirm that agent-director's Phase 1 install-gate record has this host's dated go line. It is written before the Phase 1 install and is the approval for the switch-over. If it does not, stop here, before anything goes down. This runbook never writes the go line.",
      ['install-gate record', 'go line', 'go line', 'go line'],
    ],
    ["step 8's go-line item", "1. **The go line.** Confirm that the install-gate record has this host's dated go line.", ['install-gate record', 'go line', 'go line']],
    [
      "step 10's post-install record",
      "Record the result in the switch-over log, and as this host's dated post-install check line in agent-director's install-gate record.",
      ['install-gate record', 'post-install check line'],
    ],
    ["the publishing host's go line", 'A publishing host needs no install-gate go line.', ['go line']],
    ['a record named across a line wrap', "Record it in agent-director's install-gate\n   record.", ['install-gate record']],
    ['an install-gate file to check', "Check the install-gate file for this host's entry.", ['install-gate file']],
    // After a "no" that is not step 1's denial, and by other names.
    ['a missing record entry to stop on', 'If this host has no install-gate record entry, stop here, before anything goes down.', ['install-gate record']],
    ['a missing entry that stops the install', 'If there is no install-gate entry for this host, there is no Phase 1 install.', ['install-gate entry']],
    ["agent-director's gate record to check", "Check agent-director's gate record for this host.", ['gate record']],
    ["the install gate's record to confirm", "Confirm the install gate's record has this host's approval.", ["install gate's record"]],
  ])("self-check: 0.11.0's or a new form, %s, is reported", (_label, text, matches) => {
    expect(installGateHits(USER_DOCS_NAME, text).map((hit) => hit.match)).toEqual(matches)
  })

  test.each([
    ['as written', "The go-ahead is the operator's decision, and agent-director ships no install-gate file or record. agent-director's Phase 1 install gate is the set of CSCB fixes that must be in place on a host before Phase 1 is installed there."],
    ['across a line wrap', "The go-ahead is the operator's decision, and agent-director ships\n   no install-gate file or record."],
  ])("self-check: step 1's statement that agent-director ships no install-gate file or record passes, %s", (_label, statement) => {
    expect(installGateHits(USER_DOCS_NAME, statement)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// the kill-failure alerts' sentences (the note) and the README's
// and debugging skill's `auto-restart disabled` lines (the note), read
// through OPERATOR_TEXTS; the note's raw-command forms are
// ---------------------------------------------------------------------------

/** The persona the rendered alerts concern. */
const ALERT_KEY = 'alpha'

/** Each version's closings: the survivor version has no latched one. */
const ALERT_CLOSINGS: Readonly<Record<KillFailureAlertVersion, readonly KillFailureClosing[]>> = Object.freeze({
  [KILL_FAILURE_VERSION_ORDINARY]: [
    KILL_FAILURE_CLOSING_DESTINATION,
    KILL_FAILURE_CLOSING_DESTINATION_LATCHED,
    KILL_FAILURE_CLOSING_CLI_TEARDOWN,
    KILL_FAILURE_CLOSING_LOG_ONLY,
  ],
  [KILL_FAILURE_VERSION_SURVIVOR]: [KILL_FAILURE_CLOSING_DESTINATION, KILL_FAILURE_CLOSING_CLI_TEARDOWN, KILL_FAILURE_CLOSING_LOG_ONLY],
})

/** An alert's title: the emoji and bold name it opens with (`:rotating_light: *Kill failed*`). File-local. */
const ALERT_TITLE = /^:[a-z_]+: \*[^*]+\*/

/** The fewest words a checked sentence part has: a shorter one ("and check its result.") is common wording, not a quote. */
const MIN_QUOTE_WORDS = 5

/** One rendering of an alert: what it says, and the values in its text that vary (session, instance id, quoted descriptions, pids). */
interface AlertRendering {
  readonly content: KillFailureAlertContent
  readonly variables: readonly string[]
}

/**
 * Both versions rendered with the stub's descriptions: the ordinary version
 * with no description, with each `ErrTmuxKillFailed` description, and with
 * the last failure's and an earlier survivor-naming one; the survivor version
 * quoting its survivor-naming description.
 */
function killFailureAlertRenderings(): AlertRendering[] {
  const session = personaTmuxSessionName(ALERT_KEY)
  const instanceId = personaInstanceId(ALERT_KEY)
  const description = (d: (typeof KILL_FAILED_DESCRIPTIONS)[number]) => errTmuxKillFailed(session, d, STUB_SURVIVOR_PIDS).errDescription ?? ''
  const survivorDescription = description('pane-process-survived')
  const ordinary = (quotes?: { lastKillFailedDescription?: string; earlierSurvivorDescription?: string }): AlertRendering => ({
    content: { version: KILL_FAILURE_VERSION_ORDINARY, session, instanceId, ...(quotes === undefined ? {} : { quotes }) },
    variables: [session, instanceId, ...Object.values(quotes ?? {}).map((quote) => renderLogMessageText(quote))],
  })
  return [
    ordinary(),
    ...KILL_FAILED_DESCRIPTIONS.map((d) => ordinary({ lastKillFailedDescription: description(d) })),
    ordinary({ lastKillFailedDescription: description('outlived-exit-wait'), earlierSurvivorDescription: survivorDescription }),
    {
      content: { version: KILL_FAILURE_VERSION_SURVIVOR, session, survivorDescription },
      variables: [session, renderLogMessageText(survivorDescription), killFailureSurvivorPidList(survivorDescription)],
    },
  ]
}

/**
 * The sentence parts of an alert's `text` that an operator text may not
 * quote: `text` with its title, its closing sentences and the human-only
 * sentence taken out, cut at each varying value and split into sentences (at
 * `.` or `;`), each part of at least `MIN_QUOTE_WORDS` words (a word holds a
 * letter, so a lone quote mark or backtick is none).
 */
function quotableAlertParts(text: string, version: KillFailureAlertVersion, variables: readonly string[]): string[] {
  let rest = text.replace(ALERT_TITLE, '\n')
  // human-only sentence (the shared pattern): every notice that
  // names a command or "Operator actions" carries it, so it is
  // sentence, not the alert's, and the engineering guide states it as the rule.
  for (const sentence of humanOnlySentencesIn(rest)) rest = rest.split(sentence).join('\n')
  for (const closing of ALERT_CLOSINGS[version]) rest = rest.split(killFailureClosingSentence(version, closing)).join('\n')
  for (const value of [...variables].filter((v) => v !== '').sort((a, b) => b.length - a.length)) rest = rest.split(value).join('\n')
  return rest
    .split(/\n|(?<=[.;])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.split(/\s+/).filter((word) => /[a-z]/i.test(word)).length >= MIN_QUOTE_WORDS)
}

/** Every [version, sentence part] of both alerts, over every rendering, closing and form, each once. */
const KILL_ALERT_PARTS: readonly (readonly [version: KillFailureAlertVersion, part: string])[] = (() => {
  const seen = new Set<string>()
  const parts: [KillFailureAlertVersion, string][] = []
  for (const { content, variables } of killFailureAlertRenderings()) {
    for (const closing of ALERT_CLOSINGS[content.version]) {
      for (const forSlack of [false, true]) {
        for (const part of quotableAlertParts(killFailureAlertText(content, closing, forSlack), content.version, variables)) {
          const key = `${content.version}\n${part}`
          if (!seen.has(key)) {
            seen.add(key)
            parts.push([content.version, part])
          }
        }
      }
    }
  }
  return parts
})()

/**
 * A run this many words long of an alert sentence is a quote of it, even
 * with the words around it changed (a sentence restated with "GONE" for
 * `ErrTmuxCaptureFailed` still quotes it). Shorter runs are wording a
 * passage may share with the alert because both repeat agent-director's
 * description ("no session or pane of this launch was found"), as the
 * debugging skill's own `read-pane` caveats do.
 */
const QUOTE_RUN_WORDS = 15

/** `text` for comparing words: lower case, Markdown's backticks and emphasis dropped, one space apart, padded with a space. */
function quoteComparable(text: string): string {
  return ` ${text.toLowerCase().replace(/[`*]/g, '').split(/\s+/).filter((word) => word !== '').join(' ')} `
}

/**
 * Whether `comparable` (from `quoteComparable`) quotes `part`: the whole
 * part (its edges may be cut at a varying value, so it is matched as is), or
 * any run of `QUOTE_RUN_WORDS` of its words, matched as whole words.
 */
function quotesAlertPart(comparable: string, part: string): boolean {
  const words = quoteComparable(part).trim().split(' ')
  if (comparable.includes(words.join(' '))) return true
  return Array.from({ length: Math.max(0, words.length - QUOTE_RUN_WORDS + 1) }, (_, i) => words.slice(i, i + QUOTE_RUN_WORDS)).some((run) =>
    comparable.includes(` ${run.join(' ')} `),
  )
}

/** Each alert sentence part `text` quotes (across line breaks and Markdown marks), as `<version>: <part>`. */
function alertPartsQuotedIn(text: string): string[] {
  const comparable = quoteComparable(text)
  return KILL_ALERT_PARTS.filter(([, part]) => quotesAlertPart(comparable, part)).map(([version, part]) => `${version}: ${part}`)
}

/** Each operator text, made comparable once. */
const COMPARABLE_OPERATOR_TEXTS = new Map(OPERATOR_TEXTS.map(([name, read]) => [name, lazy(() => quoteComparable(read()))] as const))

describe(': operator texts quote the Kill failed and Process outlived kill alerts only by title and closing sentence', () => {
  test.each(OPERATOR_TEXTS.flatMap(([name]) => KILL_ALERT_PARTS.map(([version, part]) => [name, version, part] as const)))(
    '%s does not quote the %s alert sentence "%s"',
    (name, _version, part) => {
      expect(quotesAlertPart(COMPARABLE_OPERATOR_TEXTS.get(name)!(), part)).toBe(false)
    },
  )

  test('both versions give sentences to check, apart from their titles and closings', () => {
    for (const version of [KILL_FAILURE_VERSION_ORDINARY, KILL_FAILURE_VERSION_SURVIVOR]) {
      expect({ version, parts: KILL_ALERT_PARTS.filter(([v]) => v === version).length >= 3 }).toEqual({ version, parts: true })
    }
  })

  test.each(KILL_ALERT_PARTS.map(([version, part]) => [version, part] as const))('self-check: a text quoting the %s alert sentence "%s", wrapped, is reported', (version, part) => {
    const wrapped = `An operator text.\nThe alert says: ${part.replace(' ', '\n')} And more.`
    expect(alertPartsQuotedIn(wrapped)).toContain(`${version}: ${part}`)
  })

  test(`self-check: a sentence restated with a word changed is reported while ${QUOTE_RUN_WORDS} of its words run unchanged, and not with one fewer`, () => {
    const [version, part] = [...KILL_ALERT_PARTS].sort(([, a], [, b]) => b.length - a.length)[0]!
    const words = part.split(' ')
    expect(words.length).toBeGreaterThan(QUOTE_RUN_WORDS)
    const restated = ['Restated:', ...words.slice(1, QUOTE_RUN_WORDS + 1), 'CHANGED'].join(' ')
    expect(alertPartsQuotedIn(restated)).toContain(`${version}: ${part}`)
    const shorter = ['Restated:', ...words.slice(1, QUOTE_RUN_WORDS), 'CHANGED'].join(' ')
    expect(alertPartsQuotedIn(shorter)).not.toContain(`${version}: ${part}`)
  })

  test('self-check: a text quoting a whole alert is reported for each of its sentences; its title, closing and human-only sentences alone are not', () => {
    for (const { content, variables } of killFailureAlertRenderings()) {
      for (const closing of ALERT_CLOSINGS[content.version]) {
        const text = killFailureAlertText(content, closing, false)
        const parts = quotableAlertParts(text, content.version, variables)
        expect(alertPartsQuotedIn(text)).toEqual(expect.arrayContaining(parts.map((part) => `${content.version}: ${part}`)))
        const allowed = [ALERT_TITLE.exec(text)?.[0] ?? '', killFailureClosingSentence(content.version, closing), ...humanOnlySentencesIn(text)]
        expect(allowed.filter((sentence) => sentence === '')).toEqual([])
        expect(alertPartsQuotedIn(allowed.join(' '))).toEqual([])
      }
    }
  })
})

// ---------------------------------------------------------------------------
// the prefix-key rule's reason, read through
// OPERATOR_TEXTS
// ---------------------------------------------------------------------------

/** The prefix-related pair the reason's example and the debugging skill's quoted message use: the shorter persona first. */
const PREFIX_PAIR = ['dev', 'dev_2'] as const

/**
 * reason sentence as the operator texts state it, from the
 * loader's own builder: the example session is the shorter persona's, what it
 * could reach is "another persona's session", and `=` and the example command
 * are code spans.
 */
const DOCS_PREFIX_KEY_REASON = prefixRelatedKeysReason(personaTmuxSessionName(PREFIX_PAIR[0]), "another persona's session", code)

/**
 * The validation text for `PREFIX_PAIR` in array order, after the later
 * persona's prefix, as the loader renders it (`resolvePersonaConfig`, which
 * runs `describePrefixRelatedKeys`; pure, no file read): the message the
 * debugging skill quotes. Throws unless the loader rejects the pair with it.
 */
const renderedPrefixKeyMessage = lazy((): string => {
  const base = join(tmpdir(), 'cscb-shipped-docs-prefix-pair')
  const raw = { personas: PREFIX_PAIR.map((name) => makePersona({ name }, base)) }
  let message: string | undefined
  try {
    resolvePersonaConfig(raw, base, base, { record: true })
  } catch (err) {
    assertNoLeak(err, 'prefix-pair rejection')
    message = err instanceof Error ? err.message : undefined
  }
  const lead = `(key=${PREFIX_PAIR[1]}): `
  const at = message?.indexOf(lead) ?? -1
  if (message === undefined || at < 0) throw new Error(`the loader did not reject ${PREFIX_PAIR.join(' then ')} with a persona-entry message: ${message}`)
  return message.slice(at + lead.length)
})

/**
 * The spans an operator text may carry a `tmux attach -t` without `=` in
 * (one exception), file-local and built from the
 * src builders, never written out: the reason sentence in the operator
 * texts' form, and the validation text rendered for `PREFIX_PAIR`, which the
 * debugging skill quotes (literal exception, the section's ruling).
 * Each is removed, as written, from the flattened text before a check looks
 * for the example or an attach without `=`; nothing else is.
 */
const PREFIX_KEY_REASON_SPANS: readonly [label: string, span: () => string][] = [
  ['the reason sentence in the operator texts', () => DOCS_PREFIX_KEY_REASON],
  [`the validation text rendered for ${PREFIX_PAIR.join(' then ')}, which the debugging skill quotes (literal exception)`, renderedPrefixKeyMessage],
]

/** `text`, whitespace collapsed, with each `PREFIX_KEY_REASON_SPANS` span removed. */
function withoutPrefixKeyReason(text: string): string {
  return PREFIX_KEY_REASON_SPANS.reduce((rest, [, span]) => rest.split(span()).join(' '), flat(text))
}

/** The reason's example command, `tmux attach -t slack_bot_dev`, wherever it stands, code span or not; a longer session name is not it. */
const PREFIX_KEY_EXAMPLE = new RegExp(`\\btmux attach(?:-session)?\\s+-t\\s+${escapeRegExp(personaTmuxSessionName(PREFIX_PAIR[0]))}(?![\\w-])`, 'g')

/**
 * The carriers of the reason (the section's ruling): each text and the
 * section that states it, found by title. The CHANGELOG's note is a row of
 * `RELEASE_ENTRY_CHECKS`.
 */
const PREFIX_KEY_REASON_CARRIERS: readonly [file: string, heading: HeadingMatch][] = [
  [CONFIGURATION_DOC, '### Persona name and key'],
  [DEBUG_SKILL_FILE, '### Across personas'],
  [WIZARD_FILE, /^#### .*\bName$/],
  ['docs/engineering-guide.md', '## Configuration'],
  ['docs/architecture.md', '### Persona config'],
]

/** One carrier's section of `text`, flattened; throws naming the file and heading when there is none. */
function reasonCarrierSection(file: string, heading: HeadingMatch, text: string = operatorText(file)): string {
  return flat(requiredSection(text, heading, file))
}

/**
 * The claim bars (file-local): that CSCB or agent-director targets,
 * finds or passes a tmux session by prefix or by a bare name. A sentence here
 * runs to a full stop followed by whitespace, so a version's dots stay inside
 * it. Each with a synthetic string it must match and wording.
 */
const SAME_SENTENCE = '(?:[^.]|\\.(?=\\S))'
const PREFIX_TARGETING_CLAIMS: readonly [label: string, pattern: RegExp, sample: string][] = [
  [
    'a session name passed to tmux bare',
    new RegExp(`\\b(?:agent-director|CSCB|the server)\\b${SAME_SENTENCE}{0,160}?\\b(?:pass(?:es|ed)?|hand(?:s|ed)?)\\b${SAME_SENTENCE}{0,80}?\\b(?:to tmux bare|a bare (?:session )?name)\\b`, 'gi'),
    `agent-director ${OLD_AD_VERSION}'s verbs (read-pane, send-keys, kill) pass \`slack_bot_<key>\` to tmux bare`,
  ],
  [
    "agent-director's or CSCB's tmux calls prefix-match",
    new RegExp(`\\b(?:agent-director|CSCB|the server)\\b${SAME_SENTENCE}{0,80}?\\bprefix-match\\w*`, 'gi'),
    "Known gap: agent-director's own tmux calls still prefix-match.",
  ],
  [
    'agent-director or CSCB finds a session by a name that matches a longer one',
    new RegExp(`\\b(?:agent-director|CSCB|the server)\\b${SAME_SENTENCE}{0,160}?\\b(?:by (?:its )?(?:prefix|start)|matches the start of)`, 'gi'),
    `agent-director ${OLD_AD_VERSION} finds a persona's tmux session by a name that also matches the start of a longer one`,
  ],
]

describe("the prefix-key rule's reason is in every carrier, and its example stands nowhere else", () => {
  test.each(PREFIX_KEY_REASON_CARRIERS)('%s, under %s, states the reason sentence', (file, heading) => {
    expect(reasonCarrierSection(file, heading)).toContain(DOCS_PREFIX_KEY_REASON)
  })

  test(`${DEBUG_SKILL_FILE}, under "### Across personas", quotes the validation text rendered for ${PREFIX_PAIR.join(' then ')}`, () => {
    expect(reasonCarrierSection(DEBUG_SKILL_FILE, '### Across personas')).toContain(code(renderedPrefixKeyMessage()))
  })

  test.each(OPERATOR_TEXTS)(`%s: the example \`tmux attach -t ${personaTmuxSessionName(PREFIX_PAIR[0])}\` stands only inside the reason sentence`, (_name, read) => {
    expect(withoutPrefixKeyReason(read()).match(PREFIX_KEY_EXAMPLE) ?? []).toEqual([])
  })

  test.each(OPERATOR_TEXTS)('%s: no text says CSCB or agent-director targets a tmux session by prefix or by a bare name', (_name, read) => {
    expect(termsIn(flat(read()), PREFIX_TARGETING_CLAIMS.map(([label, pattern]) => [label, pattern] as const))).toEqual([])
  })

  describe('self-checks', () => {
    test("the rendered message carries the reason for the pair's two session names, and both spans hold the example", () => {
      expect(renderedPrefixKeyMessage()).toContain(prefixRelatedKeysReason(personaTmuxSessionName(PREFIX_PAIR[0]), personaTmuxSessionName(PREFIX_PAIR[1])))
      for (const [label, span] of PREFIX_KEY_REASON_SPANS) expect({ label, examples: span().match(PREFIX_KEY_EXAMPLE)?.length }).toEqual({ label, examples: 1 })
    })

    test.each(PREFIX_KEY_REASON_CARRIERS)("%s fails with the reason reverted to wording", (file, heading) => {
      const text = operatorText(file)
      // As written, so wrapped across lines in the wizard.
      const asWritten = new RegExp(escapeRegExp(DOCS_PREFIX_KEY_REASON).replace(/ /g, '\\s+'))
      const edited = text.replace(asWritten, `agent-director ${OLD_AD_VERSION} finds a persona's tmux session by a name that also matches the start of a longer one.`)
      expect(edited).not.toBe(text)
      expect(reasonCarrierSection(file, heading, edited)).not.toContain(DOCS_PREFIX_KEY_REASON)
      expect(termsIn(flat(edited), PREFIX_TARGETING_CLAIMS.map(([label, pattern]) => [label, pattern] as const))).not.toEqual([])
    })

    test('the example outside the reason sentence is reported, wrapped or not; the exact target and a longer session are not', () => {
      const session = personaTmuxSessionName(PREFIX_PAIR[0])
      expect(withoutPrefixKeyReason(`${DOCS_PREFIX_KEY_REASON} Attach with \`tmux attach -t\n${session}\`.`).match(PREFIX_KEY_EXAMPLE)).toHaveLength(1)
      expect(withoutPrefixKeyReason(`tmux attach -t ${session} (for example)`).match(PREFIX_KEY_EXAMPLE)).toHaveLength(1)
      expect(withoutPrefixKeyReason(`\`tmux attach -t =${session}\` and \`tmux attach -t ${personaTmuxSessionName(PREFIX_PAIR[1])}\``).match(PREFIX_KEY_EXAMPLE)).toBeNull()
    })

    test.each(PREFIX_TARGETING_CLAIMS)('the %s pattern matches its synthetic string', (_label, pattern, sample) => {
      expect(flat(sample).match(pattern)).not.toBeNull()
    })

    test("no claim pattern flags the reason, the rendered message or the engineering guide's exact-target wording", () => {
      const fine = [
        DOCS_PREFIX_KEY_REASON,
        renderedPrefixKeyMessage(),
        'Build the target with `tmuxExactSessionTarget` (`src/persona-identity.ts`, `=<name>`, used only for the operator\'s `attach` command); never pass a bare name. Why: tmux resolves a bare name by prefix when no session has that exact name.',
        'it is about a human\'s command, never about how CSCB or agent-director reach a session.',
      ].join('\n')
      expect(termsIn(flat(fine), PREFIX_TARGETING_CLAIMS.map(([label, pattern]) => [label, pattern] as const))).toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------
// the README's install and startup texts point to the runbook and
// name no install, re-install or removal (the -gate, and design notes;
//), read through OPERATOR_TEXTS
// ---------------------------------------------------------------------------

const INSTALL_CHECK_HEADING = '## Install-check failures'
const PREFLIGHT_GATES_HEADING = '### Preflight gates'
const TROUBLESHOOTING_HEADING = '# Troubleshooting'

/** The script runs in `/publish`'s preflight. */
const AD_VERSION_CHECK_SCRIPT = 'scripts/ad-version-check.ts'

/** The README's list item for `label` under `heading`, a nested item (`  - \`label\``) read as a top-level one. */
function readmeLabelItem(heading: string, label: string, readme: string): string {
  const section = requiredSection(readme, heading, REFERENCE_NAME).replace(/^ {2}(?=- `)/gm, '')
  return labelItem(section, label, `${REFERENCE_NAME} "${heading}"`)
}

/**
 * The debug skill's install-check and startup-error entries each name the
 * switch-over runbook section by title. The host check's not-found entry
 * retains the publishing-host pointer; the startup gate's
 * not-found entry runs on a bot host, so it names the section's step 1, never
 * that block (the code-review fix; `startupNotFoundItemProblems`).
 */
const README_REMEDY_ITEMS: readonly [heading: string, label: string, required: readonly string[]][] = [
  [INSTALL_CHECK_HEADING, AD_SYSTEM_INSTALL_NOT_FOUND, [PHASE1_RUNBOOK_SECTION_TITLE, `"${PUBLISHING_HOST_BLOCK_HEADING}"`]],
  [INSTALL_CHECK_HEADING, AD_SYSTEM_INSTALL_TOO_OLD, [PHASE1_RUNBOOK_SECTION_TITLE, '(../../docs/migration.md#upgrading-to-per-bot-agent-delivery)']],
  [INSTALL_CHECK_HEADING, AD_SYSTEM_INSTALL_UNREACHABLE, [PHASE1_RUNBOOK_SECTION_TITLE]],
  [INSTALL_CHECK_HEADING, AD_VERSION_FLOOR_UNREADABLE, [PHASE1_RUNBOOK_SECTION_TITLE]],
  [SKILL_STARTUP_ERRORS_HEADING, AD_SYSTEM_INSTALL_NOT_FOUND, [PHASE1_RUNBOOK_SECTION_TITLE]],
  [SKILL_STARTUP_ERRORS_HEADING, AD_SYSTEM_INSTALL_UNREACHABLE, [PHASE1_RUNBOOK_SECTION_TITLE]],
  [SKILL_STARTUP_ERRORS_HEADING, AD_VERSION_FLOOR_UNREADABLE, [PHASE1_RUNBOOK_SECTION_TITLE]],
  [SKILL_STARTUP_ERRORS_HEADING, AD_SHIM_CATALOG_INCOMPLETE, [vocab('unknownErrorName'), 'be misclassified']],
]

/** A remedy item's problems: what it lacks and each upgrade form it carries (the re-install row included). */
function remedyItemProblems(heading: string, label: string, required: readonly string[], readme: string = referenceText()): string[] {
  const item = readmeLabelItem(heading, label, readme)
  // Audit the visible remedy; Markdown anchors are independently required/resolved.
  return [...lacking(item, required), ...upgradeFormsIn(linkTexts(item))]
}

/**
 * README "Startup errors"' `ad-system-install-not-found` item (the startup
 * gate's; the code-review fix): it runs on a bot host, so it links the
 * switch-over section's step 1, whose version check shows whether the
 * launcher's HOME or PATH differs from the workers', and the link resolves to
 * that step's heading in the section; it names no publishing-host block, by
 * its quoted heading or a link to it.
 */
function startupNotFoundItemProblems(readme: string = referenceText()): string[] {
  const item = readmeLabelItem(SKILL_STARTUP_ERRORS_HEADING, AD_SYSTEM_INSTALL_NOT_FOUND, readme)
  const carrier = readRunbookCarrier(USER_DOCS_NAME, readme, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)
  const step1 = headingAt(readme, carrier.stepAnchors[0])
  const runbook = sectionRange(readme, SWITCH_OVER_HEADING)
  const blockNames = [
    `"${PUBLISHING_HOST_BLOCK_HEADING}"`,
    `(#${headingSlug(PUBLISHING_HOST_BLOCK_HEADING)})`,
    `(${RUNBOOK_FROM_DOCS}#${headingSlug(PUBLISHING_HOST_BLOCK_HEADING)})`,
    `(${SKILL_RUNBOOK_LINK}#${headingSlug(PUBLISHING_HOST_BLOCK_HEADING)})`,
  ]
  return [
    ...lacking(item, [`(${SKILL_RUNBOOK_LINK}#${carrier.stepAnchors[0]})`]),
    ...(step1 !== undefined && stepNumberOf(step1.title) === 1 && runbook !== undefined && step1.line > runbook.start && step1.line < runbook.end
      ? []
      : [`#${carrier.stepAnchors[0]} resolves to no step 1 heading inside "${SWITCH_OVER_HEADING}"`]),
    ...blockNames.filter((name) => item.includes(name)).map((name) => `names the publishing-host block: ${name}`),
  ]
}

/** The `ad-same-user` ruling's own words, the one removal an install or startup text may name (as in tests/dependency-check.test.ts). */
const NEVER_REMOVE_THE_FILE = 'never remove or recreate the file'

/**
 * The README "Startup errors" item for a state DB owned by another user (the
 * `ad-same-user` entry; src/agent-director-startup.ts exports no constant for
 * that label, so the item is found by what it says): the one class item that
 * names `DEFAULT_STORE_PATH` as owned by a different UID. Throws unless
 * exactly one does.
 */
function sameUserItem(readme: string): string {
  const lines = requiredSection(readme, SKILL_STARTUP_ERRORS_HEADING, REFERENCE_NAME).split('\n')
  const items = lines
    .flatMap((line, i) => (line.startsWith('- `') ? [i] : []))
    .map((start) => {
      const end = lines.findIndex((line, i) => i > start && !/^\s+\S/.test(line))
      return flat(lines.slice(start, end < 0 ? undefined : end).join('\n'))
    })
    .filter((item) => item.includes(`${code(DEFAULT_STORE_PATH)} is owned by a different UID`))
  if (items.length !== 1) throw new Error(`${REFERENCE_NAME} "${SKILL_STARTUP_ERRORS_HEADING}": ${items.length} class items say ${DEFAULT_STORE_PATH} is owned by a different UID, expected 1`)
  return items[0]
}

/** The same-user item's problems (the -gate ruling): run as the file's owner, the runbook section, no re-install and no removal but the ruling's own words. */
function sameUserProblems(readme: string = referenceText()): string[] {
  const item = sameUserItem(readme)
  const rest = item.split(NEVER_REMOVE_THE_FILE).join('')
  return [
    ...lacking(item, [`the user that owns ${code(DEFAULT_STORE_PATH)}`, NEVER_REMOVE_THE_FILE, PHASE1_RUNBOOK_SECTION_TITLE]),
    ...upgradeFormsIn(item),
    ...[DELETE_WORDS, /\brecreat\w*/i].filter((pattern) => pattern.test(rest)).map((pattern) => `a removal: ${rest.match(pattern)?.[0]}`),
  ]
}

/**
 * The historical versions the self-checks put back into an in-memory doc
 * (file-local; none is a version CSCB checks against, so none sits in
 * tests/test-helpers/agent-director-versions.ts), each citing where it stood.
 */
const HISTORICAL_VERSIONS = {
  /** agent-director requirement for reboot recovery, "≥ 0.8.0", in README "Bots come back with no memory" and the `resume_enabled` row (removed by the hatch note). */
  resumeRecoveryMinimum: '0.8.0',
  /** agent-director series that passed the old install check, written `0.7.x`, in the same Troubleshooting paragraph (the hatch note). */
  oldInstallCheckSeries: '0.7.x',
  /** The Claude Code minimum for agent-director's exec-form hooks, which README prerequisites named before RN-9 (HO rev 31) raised it to `MIN_CLAUDE_CODE_VERSION`. */
  execFormHooksClaudeCode: '2.1.139',
  /** The zombie agent-director release README "Note on agent-director versions" named (removed by ). */
  zombieRelease: 'v0.4.1',
} as const

/** A version written in prose (`0.8.0`, `0.7.x`). */
const ANY_VERSION = /\b\d+\.\d+\.(?:\d+|x)\b/g

/** An agent-director version requirement in a table row or paragraph ("`agent-director` ≥ 0.8.0"). */
const AD_VERSION_CLAIM = /\bagent-director`?[^.|]{0,40}?\d+\.\d+\.\d+/g

/**
 * The README Troubleshooting paragraph "Bots come back with no memory …" (the
 * design note): it names the below-floor refusal and no version (
 * "≥ 0.8.0" and install check's `0.7.0` floor are gone), and the
 * `resume_enabled` row names no agent-director version.
 */
function noMemoryProblems(readme: string = referenceText()): string[] {
  const units = troubleshootingEntries(readme).filter((entry) => entry.title.startsWith('**Bots come back with no memory')).map((entry) => `${entry.title} ${entry.text}`)
  if (units.length !== 1) return [`${units.length} troubleshooting entries open with "Bots come back with no memory", expected 1`]
  const rows = readme.split('\n').filter((line) => line.startsWith('| `resume_enabled` |'))
  return [
    ...lacking(units[0], [code(AD_BELOW_PHASE1_FLOOR)]),
    ...[...units[0].matchAll(ANY_VERSION)].map((m) => `the paragraph names version ${m[0]}`),
    ...(rows.length === 1 ? [...rows[0].matchAll(AD_VERSION_CLAIM)].map((m) => `the resume_enabled row: ${m[0]}`) : [`${rows.length} resume_enabled rows, expected 1`]),
  ]
}

/**
 * README "Preflight gates" (the design note): the count its
 * lead names matches its numbered gates, and exactly one gate runs
 * `scripts/ad-version-check.ts`, naming its exit (`AD_VERSION_CHECK_FAIL_EXIT_CODE`
 * and its value), its `(preflight)` line and the below-floor note's
 * prefix, the runbook section and its publishing-host block, with no upgrade
 * form.
 */
function preflightGateProblems(readme: string = operatorText(CONTRIBUTING_FILE)): string[] {
  const section = requiredSection(readme, PREFLIGHT_GATES_HEADING, CONTRIBUTING_FILE)
  const gates = section.split('\n').filter((line) => /^\d+\. /.test(line))
  const lead = /\benforces (\w+) fail-fast gates\b/.exec(flat(section))?.[1]
  const sr25 = gates.filter((gate) => gate.includes(code(AD_VERSION_CHECK_SCRIPT))).map(flat)
  return [
    ...(lead === countWord(gates.length) ? [] : [`the lead names ${lead} gates, the list has ${gates.length}`]),
    ...gates.flatMap((gate, i) => (gate.startsWith(`${i + 1}. `) ? [] : [`gate ${i + 1} is numbered "${gate.slice(0, 4)}"`])),
    ...(sr25.length === 1
      ? [
        ...lacking(sr25[0], [
          `exit ${AD_VERSION_CHECK_FAIL_EXIT_CODE}`,
          code('AD_VERSION_CHECK_FAIL_EXIT_CODE'),
          code(SR25_PREFIX),
          code(SR25_NOTE_PREFIX),
          PHASE1_RUNBOOK_SECTION_TITLE,
          `"${PUBLISHING_HOST_BLOCK_HEADING}"`,
          ci('the server will not start on it'),
        ]),
        ...upgradeFormsIn(sr25[0]),
      ]
      : [`${sr25.length} gates name ${code(AD_VERSION_CHECK_SCRIPT)}, expected 1`]),
  ]
}

describe("install and startup remedies point to the runbook and name no install, re-install or removal", () => {
  test.each(README_REMEDY_ITEMS)('README.md "%s": the `%s` item names %p and carries no upgrade or re-install form', (heading, label, required) => {
    expect(remedyItemProblems(heading, label, required)).toEqual([])
  })

  test(`"${INSTALL_CHECK_HEADING.replace(/^#+ /, '')}": the not-found item's "${PUBLISHING_HOST_BLOCK_HEADING}" link resolves to that block's heading in the switch-over section`, () => {
    const readme = referenceText()
    const anchor = headingSlug(PUBLISHING_HOST_BLOCK_HEADING)
    expect(readmeLabelItem(INSTALL_CHECK_HEADING, AD_SYSTEM_INSTALL_NOT_FOUND, readme)).toContain(`(${SKILL_RUNBOOK_LINK}#${anchor})`)
    expect(headingAt(readme, anchor)?.title).toBe(PUBLISHING_HOST_BLOCK_HEADING)
    const block = sectionRange(readme, new RegExp(`^#+ ${escapeRegExp(PUBLISHING_HOST_BLOCK_HEADING)}$`))
    const runbook = sectionRange(readme, SWITCH_OVER_HEADING)
    expect(block !== undefined && runbook !== undefined && block.start > runbook.start && block.end <= runbook.end).toBe(true)
  })

  test(`"${SKILL_STARTUP_ERRORS_HEADING.slice('## '.length)}": the startup gate's not-found item links switch-over step 1, which resolves, and names no "${PUBLISHING_HOST_BLOCK_HEADING}" block (it runs on a bot host)`, () => {
    expect(startupNotFoundItemProblems()).toEqual([])
  })

  test(`the ${SKILL_STARTUP_ERRORS_HEADING.slice(3)} item for a state DB owned by another user: run as its owner, never remove or recreate it, the runbook section, no re-install`, () => {
    expect(sameUserProblems()).toEqual([])
  })

  test('the Troubleshooting "Bots come back with no memory" paragraph and the `resume_enabled` row name no pre-floor agent-director version', () => {
    expect(noMemoryProblems()).toEqual([])
  })

  test(`"${PREFLIGHT_GATES_HEADING.slice(4)}" lists (${AD_VERSION_CHECK_SCRIPT}, exit ${AD_VERSION_CHECK_FAIL_EXIT_CODE}, the below-floor note) and counts its gates`, () => {
    expect(existsSync(resolve(REPO_ROOT, AD_VERSION_CHECK_SCRIPT))).toBe(true)
    expect(preflightGateProblems()).toEqual([])
  })

  test.each(OPERATOR_TEXTS)("%s: no text advises re-installing agent-director (UPGRADE_FORMS' re-install row, HO C8)", (_name, read) => {
    expect(upgradeFormsIn(flat(read())).filter((form) => form === REINSTALL_FORM)).toEqual([])
  })

  describe('self-checks (each edits the in-memory operator reference)', () => {
    const readme = () => referenceText()

    test.each([
      [INSTALL_CHECK_HEADING, AD_SYSTEM_INSTALL_NOT_FOUND, 'Install AD and retry.', /The message retains [^\n]*?existing-launcher checks\./],
      [INSTALL_CHECK_HEADING, AD_VERSION_FLOOR_UNREADABLE, 'The remediation is to check or reinstall the `agent-director` npm package.', /The message says to check the `agent-director` npm package [^\n]*?Phase 1"\./],
      [SKILL_STARTUP_ERRORS_HEADING, AD_SYSTEM_INSTALL_UNREACHABLE, 'Diagnose with the install-cscb skill or re-install agent-director.', /says to diagnose with the install-cscb skill, names the docs\/migration\.md section "[^"]*"/],
      [SKILL_STARTUP_ERRORS_HEADING, AD_SHIM_CATALOG_INCOMPLETE, 'Envelopes with these names would surface as the base AgentDirectorError.', /errors with these names would arrive as `ErrUnknownErrorName` and be misclassified/],
    ] as const)('README.md "%s": the `%s` item fails with "%s"', (heading, label, old, current) => {
      const text = readme()
      const edited = text.replace(current, old)
      expect(edited).not.toBe(text)
      const required = README_REMEDY_ITEMS.find(([h, l]) => h === heading && l === label)![2]
      expect(remedyItemProblems(heading, label, required, edited)).not.toEqual([])
    })

    test(`the startup gate's not-found item fails with the publishing-host pointer back, and with its step 1 link dropped or broken`, () => {
      const text = readme()
      const current = /(^- `ad-system-install-not-found` — `Client\.create\(\)`[^\n]*?)The startup gate runs on a bot host,[^\n]*?differs from the workers'\./m
      const blockLink = `["${PUBLISHING_HOST_BLOCK_HEADING}"](${SKILL_RUNBOOK_LINK}#${headingSlug(PUBLISHING_HOST_BLOCK_HEADING)})`
      const old = text.replace(current, `$1The message points to the block ${blockLink} in the ${RUNBOOK_DOC} section "${PHASE1_RUNBOOK_SECTION_TITLE}", which covers a host with no agent-director.`)
      expect(old).not.toBe(text)
      expect(startupNotFoundItemProblems(old)).toEqual(expect.arrayContaining([`names the publishing-host block: "${PUBLISHING_HOST_BLOCK_HEADING}"`, `lacks (${SKILL_RUNBOOK_LINK}#${readRunbookCarrier(USER_DOCS_NAME, text, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT).stepAnchors[0]})`]))
      const step1 = readRunbookCarrier(USER_DOCS_NAME, text, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT).stepAnchors[0]
      const lines = text.split('\n')
      const at = lines.findIndex((line) => line.startsWith(`- \`${AD_SYSTEM_INSTALL_NOT_FOUND}\` — \`Client.create()\``))
      expect(at).toBeGreaterThanOrEqual(0)
      const broken = [...lines.slice(0, at), lines[at].replaceAll(`(${SKILL_RUNBOOK_LINK}#${step1})`, `(${SKILL_RUNBOOK_LINK}#no-such-step)`), ...lines.slice(at + 1)].join('\n')
      expect(startupNotFoundItemProblems(broken)).toEqual([`lacks (${SKILL_RUNBOOK_LINK}#${step1})`])
      // A heading of the same title before the runbook takes the anchor, so the link no longer reaches step 1.
      const shadowed = `## ${headingAt(text, step1)?.title}\n\n${text}`
      expect(startupNotFoundItemProblems(shadowed)).toEqual([`#${step1} resolves to no step 1 heading inside "${SWITCH_OVER_HEADING}"`])
    })

    test('the same-user item fails with "Reinstall agent-director as the correct user or remove the mismatched file."', () => {
      const text = readme()
      const edited = text.replace(/Run the server as the user that owns [^\n]*?Phase 1"\./, 'Reinstall agent-director as the correct user or remove the mismatched file.')
      expect(edited).not.toBe(text)
      expect(sameUserProblems(edited)).toEqual(expect.arrayContaining([REINSTALL_FORM, 'a removal: remove']))
    })

    test("the Troubleshooting paragraph fails with version advice back", () => {
      const text = readme()
      const edited = text.replace(/(### Symptom: Bots come back with no memory[^\n]*\n\n)[^\n]*/, `$1If it comes back amnesiac, confirm the system-installed \`agent-director\` is **≥ ${HISTORICAL_VERSIONS.resumeRecoveryMinimum}** (\`agent-director version\`). Its client floor is \`${CLIENT_MIN_VERSION}\`, so install-check passes on a \`${HISTORICAL_VERSIONS.oldInstallCheckSeries}\` binary.`)
      expect(edited).not.toBe(text)
      expect(noMemoryProblems(edited)).not.toEqual([])
    })

    test(`the resume_enabled row fails with its "≥ ${HISTORICAL_VERSIONS.resumeRecoveryMinimum}" requirement back`, () => {
      const text = readme()
      const edited = text.replace(/^(\| `resume_enabled` \|[^\n]*?)( \|)$/m, `$1 Requires a system-installed \`agent-director\` ≥ ${HISTORICAL_VERSIONS.resumeRecoveryMinimum} for reboot recovery.$2`)
      expect(edited).not.toBe(text)
      expect(noMemoryProblems(edited)).toEqual([`the resume_enabled row: agent-director\` ≥ ${HISTORICAL_VERSIONS.resumeRecoveryMinimum}`])
    })

    test('"Preflight gates" fails as the six-gate list without', () => {
      const text = operatorText(CONTRIBUTING_FILE)
      const edited = text
        .replace(/^6\. \*\*The host's agent-director[^\n]*\n/m, '')
        .replace('enforces seven fail-fast gates', 'enforces six fail-fast gates')
        .replace(/^7\. \*\*`\/ci`/m, '6. **`/ci`')
      expect(edited).not.toBe(text)
      expect(preflightGateProblems(edited)).toEqual([`0 gates name ${code(AD_VERSION_CHECK_SCRIPT)}, expected 1`])
    })

    test('"Preflight gates" fails when the lead\'s count and the list disagree', () => {
      const text = operatorText(CONTRIBUTING_FILE)
      const edited = text.replace('enforces seven fail-fast gates', 'enforces six fail-fast gates')
      expect(edited).not.toBe(text)
      expect(preflightGateProblems(edited)).not.toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------
// the architecture doc and the engineering guide match the build
// read through OPERATOR_TEXTS.
// term checks over every operator text are not here; these are the
// passage and presence checks the terms cannot express.
// ---------------------------------------------------------------------------

const ARCHITECTURE_FILE = 'docs/architecture.md'
const ENGINEERING_GUIDE_FILE = 'docs/engineering-guide.md'

// Project instructions must be usable without a host workflow installation.
describe('generic project guides', () => {
  test.each([
    'AGENTS.md', 'CLAUDE.md', CONTRIBUTING_FILE, ENGINEERING_GUIDE_FILE,
    'docs/build-commands.md', 'docs/testing-guide.md', 'docs/test-review-guide.md',
    'docs/doc-writing-guide.md', 'docs/user-docs-guide.md',
  ])('%s contains no host workflow names, pointers or ownership instructions', (file) => {
    expect(readRepoFile(file)).not.toMatch(/apiary|guide:|Managing Intelligence|Guidance Documents?|Round Feedback Epic|write-plan|write-epic|develop-epic|fix-bug|define-bug|idea-review|teardown-worktree|`release`/i)
  })

  test.each(['AGENTS.md', 'CLAUDE.md'])('%s retains the cardinal rules and plain guide location', (file) => {
    const text = readRepoFile(file)
    expect(text).toContain('**CSCB relies on agent-director for agent state.**')
    expect(text).toContain("**CSCB does not write code that parses an agent's TUI.**")
    expect(text.split('\n')).toContain('Project guides live in docs/.')
  })
})

/** The two texts and describe. */
const DESIGN_DOCS: readonly string[] = [ARCHITECTURE_FILE, ENGINEERING_GUIDE_FILE]

/** The one source audit both docs point to for the rules they state. */
const SOURCE_AUDIT_FILE = 'tests/fmk-source-audit.test.ts'

/**
 * An imported binding's name as a code span, bare or called (`` `name` ``,
 * `` `name()` ``, `` `name(key, …)` ``), read from the binding (`{ name }`),
 * so a rename in `src/` fails the typecheck and no name is typed.
 */
function exportName(binding: Record<string, unknown>): RegExp {
  const names = Object.keys(binding)
  if (names.length !== 1) throw new Error(`exportName takes one binding, got ${names.length}`)
  return new RegExp(`\`${escapeRegExp(names[0])}(?:\\([^\`]*\\))?\``)
}

/** `text` without the section under `heading` (heading line included); throws naming `file` when there is no such heading. */
function outsideSection(text: string, heading: HeadingMatch, file: string): string {
  const range = sectionRange(text, heading)
  if (range === undefined) throw new Error(`${file} has no heading ${typeof heading === 'string' ? `"${heading}"` : `matching ${String(heading)}`}`)
  return text
    .split('\n')
    .filter((_, i) => i < range.start || i >= range.end)
    .join('\n')
}

/** A negation right before a verb, at most one word between ("does not prove", "never deletes", "doesn't ever call", "neither … nor resumes"), or "no" right before it ("is no proof", "makes no raw tmux call", "no longer deletes"). */
const NEGATED_VERB = /(?:\b(?:not|never|cannot|nor|neither|without)|n't)\s+(?:[\w`'-]+\s+)?$|\bno\s+(?:longer\s+)?$/i

/** A clause negated from its start, which governs its verb: a negated subject ("No path calls tmux", "Nothing deletes a row", "Neither path …") or a negated imperative ("Never follow it with … a raw tmux call", "Don't …"). */
const NEGATED_SUBJECT = /^\s*(?:no|nothing|none|neither|never|don't|do not)\b/i

/** A verb whose object is negated: "proves nothing", "deletes no row". */
const NEGATED_OBJECT = /^\s*(?:nothing|no rows?)\b/i

/**
 * Whether a negation governs the verb a claim stands on: `before` is the
 * claim's clause up to the verb, `after` the text after it. A negation
 * elsewhere in the clause ("After no reply, the teardown deletes its row";
 * "means no pane is left, so the worker is gone") does not.
 */
function negationGoverns(before: string, after: string): boolean {
  return NEGATED_VERB.test(before) || NEGATED_SUBJECT.test(before) || NEGATED_OBJECT.test(after)
}

/** A clause's end: `.`, `;` or `:`, any closing emphasis, bracket or quote (`.**`, `.)`), then whitespace. */
const CLAUSE_END = /[.;:][*_)"'`]*\s/g

/** The clause of `unit` before offset `at`: from the last `CLAUSE_END` before it (a bold lead's `.** ` included). */
function clauseBefore(unit: string, at: number): string {
  const before = unit.slice(0, at)
  const ends = [...before.matchAll(CLAUSE_END)]
  const last = ends.at(-1)
  return last === undefined ? before : before.slice((last.index ?? 0) + last[0].length - 1)
}

/**
 * Each match of `claims` in `text`'s units (`textUnits`), its verb the
 * match's start, that no negation governs (`negationGoverns`), as
 * `<label>: <matched text>`: "No path in `src/` calls tmux directly", "The
 * sweep never deletes a row" and "makes no raw tmux call" pass; "Four paths
 * still call tmux directly" and "After no reply, the teardown deletes its
 * row" do not.
 */
function affirmedClaims(text: string, claims: readonly [label: string, pattern: RegExp][]): string[] {
  return textUnits(text).flatMap((unit) =>
    claims.flatMap(([label, pattern]) =>
      [...unit.matchAll(pattern)]
        .filter((m) => !negationGoverns(clauseBefore(unit, m.index ?? 0), unit.slice((m.index ?? 0) + m[0].length)))
        .map((m) => `${label}: ${m[0]}`),
    ),
  )
}

/**
 * A tmux call made by the server (neither doc describes
 * one), file-local: a raw tmux sub-command that ends, probes, starts, reads
 * or types into a session, pane or server, named with or without `tmux`
 * (agent-director's own verb `send-keys` counts only after `tmux`), and an
 * affirmed raw or direct tmux call. A human's `tmux attach -t =…` and a
 * read-only `tmux ls` are no such call.
 */
const SERVER_TMUX_CALLS: readonly [label: string, pattern: RegExp][] = [
  [
    'a tmux sub-command that ends, probes, starts, reads or types into a session',
    /\b(?:capture-pane|kill-session|kill-server|kill-pane|kill-window|has-session|new-session|start-server|respawn-pane|respawn-window|rename-session|set-option|show-options|set-environment|show-environment)\b/gi,
  ],
  ['tmux send-keys', /\btmux\s+send-keys\b/gi],
]

/** The affirmed forms of a server tmux call (`affirmedClaims`): "raw tmux calls", "calls tmux directly". */
const AFFIRMED_TMUX_CALLS: readonly [label: string, pattern: RegExp][] = [
  ['a raw tmux call', /\braw\s+`?tmux\b/gi],
  ['a direct tmux call', /\bcalls?\s+`?tmux`?\s+directly\b/gi],
]

/**
 * A row delete described as live (the delete-then-spawn, start
 * sweep and persona teardown deletes are gone), file-local,
 * read through `affirmedClaims`.
 */
const ROW_DELETE_CLAIMS: readonly [label: string, pattern: RegExp][] = [
  ['a delete-then-spawn', /\bdelete-then-spawn\b/gi],
  ['a kill or pause, then a delete', /\b(?:kill|kills|killed|killing|pause|pauses|paused)\b[^.;]{0,80}?\band\s+(?:then\s+)?delet\w*/gi],
  ['a row deleted', /\bdelet(?:e|es|ed|ing)\s+(?:the|its|a|each|every|that|this|one)\s+(?:[\w`<>-]+\s+){0,3}?rows?\b/gi],
  ['a delete attempted', /\b(?:attempts?|tries|makes?|calls?|runs?|issues?)\s+(?:the\s+|a\s+|its\s+|one\s+)?`?delete\b/gi],
]

/** The approver's dead-state streak, file-local, named at all; its constant is a `REMOVED_IDENTIFIERS` entry. */
const DEAD_STATE_STREAK_CLAIMS: readonly [label: string, pattern: RegExp][] = [
  ["the approver's dead-state streak", /\bdead-state streak\b|\b(?:polls|laps|reads) in a row\b[^.]{0,60}?\bdead\b/gi],
]

/** A pointer to an incident write-up: history, not the current rule (the docs describe only the current design). */
const HISTORY_POINTERS: readonly [label: string, pattern: RegExp][] = [['an incident write-up', /\bincident-[\w.-]+/gi]]

/** The source audit's word rules both docs keep too: the row-delete helpers, the finished-row option and the removed identifiers. */
const DOC_WORD_RULES: readonly SourceWordRule[] = ['delete-helper', 'finished-row-option', 'removed-identifier']

/** One source audit word rule's pattern; throws naming a rule `SOURCE_WORD_RULES` lacks. */
function sourceWordRule(rule: SourceWordRule): RegExp {
  const row = SOURCE_WORD_RULES.find(([name]) => name === rule)
  if (row === undefined) throw new Error(`SOURCE_WORD_RULES has no rule "${rule}"`)
  return row[1]
}

const SECURITY_MODEL_HEADING = '## Security Model'
const SOURCE_INVARIANTS_HEADING = '## Source Invariants'

/**
 * The two passages that list the row-delete helpers on purpose, so a reader
 * knows which names must never come back (the engineering
 * guide's Source Invariants): each [file, section heading, the list item's
 * lead]. Each item, and only it, is left out before `DOC_WORD_RULES`' row
 * `delete-helper` reads its doc.
 */
const DELETE_HELPER_LISTS: readonly [file: string, heading: string, lead: string][] = [
  [ARCHITECTURE_FILE, SECURITY_MODEL_HEADING, '- no agent-director row is ever deleted:'],
  [ENGINEERING_GUIDE_FILE, SOURCE_INVARIANTS_HEADING, '- **Write no row-delete helper**'],
]

/** `text` (the doc `file`) without the one item of each `DELETE_HELPER_LISTS` entry for it; throws unless each entry finds exactly one item. */
function withoutDeleteHelperLists(file: string, text: string): string {
  return DELETE_HELPER_LISTS.filter(([listFile]) => listFile === file).reduce((rest, [, heading, lead]) => {
    const items = textUnits(requiredSection(rest, heading, file)).filter((unit) => unit.startsWith(lead))
    if (items.length !== 1) throw new Error(`${file} "${heading}": ${items.length} items open with "${lead}", expected 1`)
    const lines = rest.split('\n')
    const at = lines.findIndex((line) => line.trimStart().startsWith(lead))
    return [...lines.slice(0, at), ...lines.slice(at + 1)].join('\n')
  }, text)
}

/** Each source-audit word in `text` (the doc `file`), the `DELETE_HELPER_LISTS` items left out, as `<rule>: <word>`. */
function sourceWordsIn(file: string, text: string): string[] {
  const rest = withoutDeleteHelperLists(file, text)
  return DOC_WORD_RULES.flatMap((rule) => [...rest.matchAll(sourceWordRule(rule))].map((m) => `${rule}: ${m[0]}`))
}

/** Everything both docs must not describe as live or name: each problem as `<label>: <matched text>`. */
function staleDesignProblems(file: string, text: string): string[] {
  const flatText = withoutPrefixKeyReason(text)
  return [
    ...termsIn(flatText, SERVER_TMUX_CALLS),
    ...affirmedClaims(text, AFFIRMED_TMUX_CALLS),
    ...affirmedClaims(text, ROW_DELETE_CLAIMS),
    ...termsIn(flatText, DEAD_STATE_STREAK_CLAIMS),
    ...termsIn(flatText, HISTORY_POINTERS),
    ...sourceWordsIn(file, text),
  ]
}

// the engineering guide's rule

/** section of the engineering guide (file-local, citing): its heading and its rule sentence. */
const AD_SESSION_BOUNDARY_HEADING = '## The Server Reaches a Session Only Through agent-director'
const AD_SESSION_BOUNDARY_RULE = `The server starts no tmux process and reaches a session only through agent-director, and never touches agent-director's ${vocab('ownerLabel')} label or its per-pane ${vocab('paneLabel')} label`

/** The section the old raw-tmux guidance stood under, replaced by the contract rule. */
const OLD_RAW_TMUX_TITLE = 'Raw tmux Calls'

/** The old raw-tmux guidance's passages, file-local: its known-gap bullet and its bullet's reason that persona keys can prefix one another. */
const OLD_RAW_TMUX_GUIDANCE: readonly [label: string, pattern: RegExp][] = [
  ['the known-gap passage', /\bknown gap\b/gi],
  ['the old raw-tmux reason', /\bcan prefix one another\b/gi],
]

/** The old raw-tmux guidance in `text`: a heading titled `OLD_RAW_TMUX_TITLE`, a link to its anchor, or one of its passages. */
function oldRawTmuxGuidance(text: string): string[] {
  return [
    ...headings(text).filter((h) => h.title.toLowerCase() === OLD_RAW_TMUX_TITLE.toLowerCase()).map((h) => `heading "${h.text}"`),
    ...markdownLinks(text).filter((link) => link.anchor === headingSlug(OLD_RAW_TMUX_TITLE)).map((link) => `link (${link.target})`),
    ...termsIn(flat(text), OLD_RAW_TMUX_GUIDANCE),
  ]
}

/** What section lacks: the rule sentence, a link to Source Invariants that resolves, and the source audit by its path. */
function troubleshootingSectionProblems(guide: string): string[] {
  const section = flat(requiredSection(guide, AD_SESSION_BOUNDARY_HEADING, ENGINEERING_GUIDE_FILE))
  const invariants = headingSlug(SOURCE_INVARIANTS_HEADING.slice('## '.length))
  return [
    ...lacking(section, [AD_SESSION_BOUNDARY_RULE, code(SOURCE_AUDIT_FILE), `](#${invariants})`]),
    ...(headingAnchors(guide).includes(invariants) ? [] : [`no heading "${SOURCE_INVARIANTS_HEADING}" for the link`]),
  ]
}

/** Each mention of agent-director's labels (the source audit's `ad-label` rule) in the engineering guide outside section. */
function labelsOutsideRule(guide: string): string[] {
  return [...outsideSection(guide, AD_SESSION_BOUNDARY_HEADING, ENGINEERING_GUIDE_FILE).matchAll(sourceWordRule('ad-label'))].map((m) => m[0])
}

/** The engineering guide's Layering section and its two rules (the section's hatch note: CSCB never touches tmux and never replicates agent-director). */
const LAYERING_HEADING = '## Layering: agent-director Owns tmux'
const LAYERING_RULES: readonly string[] = ['- **CSCB never touches tmux.**', '- **CSCB never replicates agent-director functionality.**']

/** What the Layering section lacks: each rule as a list item, and a link to section. */
function layeringProblems(guide: string): string[] {
  const units = textUnits(requiredSection(guide, LAYERING_HEADING, ENGINEERING_GUIDE_FILE))
  return [
    ...LAYERING_RULES.filter((rule) => !units.some((unit) => unit.startsWith(rule))).map((rule) => `no item "${rule}"`),
    ...(units.some((unit) => unit.includes(`](#${headingSlug(AD_SESSION_BOUNDARY_HEADING.slice('## '.length))})`)) ? [] : [`no link to "${AD_SESSION_BOUNDARY_HEADING}"`]),
  ]
}

const START_SWEEP_HEADING = '## The Start Sweep'

/** The Start Sweep's pre-persona-row rule: the one sentence that says what a pre-persona row's kill is; it says the kill is checked and the row kept, and names no delete. */
function prePersonaRuleProblems(guide: string): string[] {
  const sentences = flat(requiredSection(guide, START_SWEEP_HEADING, ENGINEERING_GUIDE_FILE))
    .split(/(?<=\.)\s+/)
    .filter((sentence) => /\bA pre-persona row\b.*?\bkilled\b/.test(sentence))
  if (sentences.length !== 1) return [`${sentences.length} Start Sweep sentences say what a pre-persona row's kill is, expected 1`]
  return [...lacking(sentences[0], [/\bchecked\b/, /\bkept\b/]), ...(/\bdelet\w*/i.test(sentences[0]) ? [`a delete: ${sentences[0]}`] : [])]
}

// one passage per topic of the architecture doc

/** Where a topic's passage stands in the architecture doc, and how it is read (flattened). */
interface Passage {
  where: string
  read: (doc: string) => string
}

/** The section under `heading`. */
function sectionPassage(heading: HeadingMatch): Passage {
  return { where: `under ${typeof heading === 'string' ? `"${heading}"` : String(heading)}`, read: (doc) => flat(requiredSection(doc, heading, ARCHITECTURE_FILE)) }
}

/** The one unit (`textUnits`) under `heading` that opens with `lead`. */
function itemPassage(heading: HeadingMatch, lead: string): Passage {
  return {
    where: `the unit "${lead}" under ${typeof heading === 'string' ? `"${heading}"` : String(heading)}`,
    read: (doc) => {
      const units = textUnits(requiredSection(doc, heading, ARCHITECTURE_FILE)).filter((unit) => unit.startsWith(lead))
      if (units.length !== 1) throw new Error(`${ARCHITECTURE_FILE} ${String(heading)}: ${units.length} units open with "${lead}", expected 1`)
      return units[0]
    },
  }
}

/**
 * topics (file-local, citing; the titles are the
 * architecture doc's, built from a `src/` constant where one names them):
 * each topic's passage and what it must name, every name an imported `src/`
 * export or value (`exportName`), or agent-director's vocabulary
 * (`AD_VOCABULARY`).
 */

/** One topic's problems on `doc`: its passage missing, or each name it lacks. */
function topicProblems(passage: Passage, names: readonly (string | RegExp)[], doc: string): string[] {
  let text: string
  try {
    text = passage.read(doc)
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)]
  }
  return lacking(text, names)
}

/** Each problem's label: the text before its first `: `. */
function problemLabels(problems: readonly string[]): string[] {
  return problems.map((problem) => problem.split(': ')[0])
}

/** `text` with `paragraph` appended as a paragraph of its own. */
function withParagraph(text: string, paragraph: string): string {
  return `${text}\n\n${paragraph}\n`
}

describe('the architecture doc and the engineering guide match the build', () => {
  describe('both docs, read through OPERATOR_TEXTS', () => {
    test.each(DESIGN_DOCS.map((file) => [file] as const))(
      '%s describes no tmux call made by the server, no live row delete, no dead-state streak and no incident write-up, and names no row-delete helper, finished-row option or removed identifier',
      (file) => {
        expect(staleDesignProblems(file, operatorText(file))).toEqual([])
      },
    )

    test.each(DESIGN_DOCS.map((file) => [file] as const))(`%s carries none of the old raw-tmux guidance (a "${OLD_RAW_TMUX_TITLE}" heading or link, the known gap)`, (file) => {
      expect(oldRawTmuxGuidance(operatorText(file))).toEqual([])
    })

    test.each(DESIGN_DOCS.map((file) => [file] as const))('%s: every link resolves (a same-file anchor to a heading in it, a relative link to a file and its heading)', (file) => {
      const { checked, broken } = brokenRepoLinks(file, operatorText(file))
      expect(broken).toEqual([])
      expect(checked).toBeGreaterThan(0)
    })
  })

  describe(`${ENGINEERING_GUIDE_FILE}`, () => {
    const guide = () => operatorText(ENGINEERING_GUIDE_FILE)

    test(`"${AD_SESSION_BOUNDARY_HEADING}" states rule, links Source Invariants and names ${SOURCE_AUDIT_FILE}`, () => {
      expect(troubleshootingSectionProblems(guide())).toEqual([])
      expect(existsSync(resolve(REPO_ROOT, SOURCE_AUDIT_FILE))).toBe(true)
    })

    test(`agent-director's labels (${vocab('ownerLabel')}, ${vocab('paneLabel')}) are named only inside "${AD_SESSION_BOUNDARY_HEADING}"`, () => {
      expect(labelsOutsideRule(guide())).toEqual([])
      expect(lacking(flat(requiredSection(guide(), AD_SESSION_BOUNDARY_HEADING, ENGINEERING_GUIDE_FILE)), [vocab('ownerLabel'), vocab('paneLabel')])).toEqual([])
    })

    test(`"${LAYERING_HEADING}" keeps both rules (CSCB never touches tmux; CSCB never replicates agent-director) and links "${AD_SESSION_BOUNDARY_HEADING}"`, () => {
      expect(layeringProblems(guide())).toEqual([])
    })

    test(`"${START_SWEEP_HEADING}": the pre-persona-row rule says the kill is checked and the row kept`, () => {
      expect(prePersonaRuleProblems(guide())).toEqual([])
    })
  })

  describe('self-checks (each puts old wording back into an in-memory doc, or uses a synthetic text)', () => {
    const arch = () => operatorText(ARCHITECTURE_FILE)
    const guide = () => operatorText(ENGINEERING_GUIDE_FILE)

    test.each([
      [
        'the raw-tmux passage',
        "- **Raw tmux calls address one session exactly.** Four paths still call tmux directly: the self-heal kill (`kill-session`), the approver's pane read and Enter for an `ended`/`missing` row (`capture-pane`, `send-keys`), the liveness probe (`has-session`) and the reconnect's `start-server`.",
        ['a tmux sub-command that ends, probes, starts, reads or types into a session', 'a raw tmux call', 'a direct tmux call'],
      ],
      ['the raw kill example', 'A bot killed mid-turn (e.g. `tmux kill-session` on its session) leaves its AD row at `working`.', ['a tmux sub-command that ends, probes, starts, reads or types into a session']],
      [
        "the approver's raw pane read and Enter",
        'For those states the loop reads the pane with raw `tmux capture-pane -p -t =slack_bot_<key>:` and sends Enter with raw `tmux send-keys -t =slack_bot_<key>: Enter`.',
        ['a tmux sub-command that ends, probes, starts, reads or types into a session', 'tmux send-keys', 'a raw tmux call'],
      ],
      ["the approver's dead-state streak", 'An `ended`/`missing` row with no needle for 20 polls in a row counts as a dead spawn.', ["the approver's dead-state streak"]],
      ['the delete-then-spawn chain', "- the kill and delete of the collision ladder's delete-then-spawn chains, all through `unusableNameAt`.", ['a delete-then-spawn']],
      ["the persona teardown's delete", 'Persona teardown acts on one removed or destructively modified persona while the server keeps running, kills its bot without waiting and deletes its row.', ['a kill or pause, then a delete']],
      ["the destructive modify's delete", '**Fresh.** The teardown kills `cscb_<key>` and deletes its agent-director row, so the launch in step 6 finds no row and spawns a new instance.', ['a kill or pause, then a delete', 'a row deleted']],
      ["the start sweep's delete", 'A failed kill of a swept row still attempts the delete.', ['a delete attempted']],
      ["the ladder's config_dir delete", "A changed directory has a different `config_dir` label, so the ladder's `config_dir` guard deletes the row and spawns fresh.", ['a row deleted']],
      ['an incident write-up', 'The rule follows the outage (see `incident-2026-09-18-clean_restart.md`).', ['an incident write-up']],
      ['the finished-row request field', 'Every kill passes `include_finished: true`.', ['finished-row-option']],
      ['the finished-row CLI flag', 'Run `agent-director kill --include-finished`.', ['finished-row-option']],
    ] as const)('%s, put back into each doc, is reported', (_label, paragraph, expected) => {
      for (const file of DESIGN_DOCS) {
        expect({ file, labels: problemLabels(staleDesignProblems(file, withParagraph(operatorText(file), paragraph))) }).toEqual({ file, labels: expect.arrayContaining([...expected]) })
      }
    })

    test('the current wording is not reported: a negated tmux call or delete, a deleted row as the reason, the exact attach, a read-only listing', () => {
      const fine = [
        'No path in `src/` calls tmux directly and no `src/` file starts a process whose command is `tmux`.',
        '- **The server starts no tmux process; its one target is exact.** No path in `src/` calls tmux directly.',
        'Never follow it with a kill of the session, a raw tmux call or a spawn retried in its place.',
        'The server makes no raw tmux call: no raw tmux path is left in `src/`.',
        'No persona teardown deletes a row, and no delete-then-spawn site is left.',
        'Why: a deleted row whose kill may have failed leaves a live session with nothing to find it by.',
        'The sweep kills only rows listed live, keeps every row it lists and makes no `delete` call on any path.',
        `Attach with \`tmux attach -t =${personaTmuxSessionName(ALERT_KEY)}\`; list sessions with \`tmux ls\`.`,
      ].join('\n\n')
      expect(staleDesignProblems('(synthetic)', fine)).toEqual([])
    })

    test.each([
      ...DELETE_HELPERS.map((name) => ['delete-helper', name] as const),
      ...REMOVED_IDENTIFIERS.map((name) => ['removed-identifier', name] as const),
    ])('the source audit word %s %s, named outside the two delete-helper lists, is reported in each doc', (rule, name) => {
      for (const file of DESIGN_DOCS) {
        expect({ file, problems: sourceWordsIn(file, withParagraph(operatorText(file), `It calls \`${name}\`.`)) }).toEqual({ file, problems: [`${rule}: ${name}`] })
      }
    })

    test.each(DELETE_HELPER_LISTS)('%s: the delete-helper list under "%s" (%s) is one item that names a helper, and is the part left out', (file, heading, lead) => {
      const text = operatorText(file)
      const item = textUnits(requiredSection(text, heading, file)).find((unit) => unit.startsWith(lead))
      expect(item === undefined ? [] : DELETE_HELPERS.filter((name) => new RegExp(`\\b${name}\\b`).test(item)).length).toBeGreaterThan(0)
      expect([...text.matchAll(sourceWordRule('delete-helper'))].length).toBeGreaterThan(0)
      expect(sourceWordsIn(file, text)).toEqual([])
    })

    test(`the old "${OLD_RAW_TMUX_TITLE}" section put back in place of the contract fails each engineering-guide case`, () => {
      const text = guide()
      const range = sectionRange(text, AD_SESSION_BOUNDARY_HEADING)!
      const lines = text.split('\n')
      const old = [
        `## ${OLD_RAW_TMUX_TITLE}`,
        '',
        'The server makes no raw tmux call: no raw tmux path is left in `src/`.',
        '',
        '- **Address a session exactly in an operator command.** Build the target with `tmuxExactSessionTarget`; never pass a bare name. Why: tmux resolves a bare name by prefix, and persona keys can prefix one another.',
        "- **Known gap: agent-director's own tmux calls still prefix-match.** Until the version, claim exactness only for the operator's `attach` target.",
        '',
      ]
      const edited = [...lines.slice(0, range.start), ...old, ...lines.slice(range.end)]
        .join('\n')
        .replace(`](#${headingSlug(AD_SESSION_BOUNDARY_HEADING.slice('## '.length))})`, `](#${headingSlug(OLD_RAW_TMUX_TITLE)})`)
      expect(edited).not.toBe(text)
      expect(oldRawTmuxGuidance(edited)).toEqual([
        `heading "## ${OLD_RAW_TMUX_TITLE}"`,
        `link (#${headingSlug(OLD_RAW_TMUX_TITLE)})`,
        'the known-gap passage: Known gap',
        'the old raw-tmux reason: can prefix one another',
      ])
      expect(() => troubleshootingSectionProblems(edited)).toThrow(AD_SESSION_BOUNDARY_HEADING)
      expect(layeringProblems(edited)).toEqual([`no link to "${AD_SESSION_BOUNDARY_HEADING}"`])
    })

    test("rule sentence reverted to the old raw-tmux intro is reported", () => {
      const text = guide()
      const edited = text.replace(AD_SESSION_BOUNDARY_RULE, 'The server makes no raw tmux call')
      expect(edited).not.toBe(text)
      expect(troubleshootingSectionProblems(edited)).toEqual([`lacks ${AD_SESSION_BOUNDARY_RULE}`])
    })

    test(`a label named in "${SOURCE_INVARIANTS_HEADING}", as the ad-label bullet once did, is reported`, () => {
      const text = guide()
      const edited = text.replace(/^(- \*\*Never name agent-director's labels\*\*[^\n]*)/m, `$1 Never write ${vocab('ownerLabel')} or ${vocab('paneLabel')}.`)
      expect(edited).not.toBe(text)
      expect(labelsOutsideRule(edited)).toHaveLength(2)
    })

    test.each(LAYERING_RULES.map((rule) => [rule] as const))(`"${LAYERING_HEADING}" without the rule %s is reported`, (rule) => {
      const text = guide()
      const edited = text.replace(new RegExp(`^${escapeRegExp(rule)}[^\\n]*\\n`, 'm'), '')
      expect(edited).not.toBe(text)
      expect(layeringProblems(edited)).toEqual([`no item "${rule}"`])
    })

    test.each([
      ['the kill unchecked and the row deleted', 'A pre-persona row is killed when live, then deleted.', ['lacks /\\bchecked\\b/', 'lacks /\\bkept\\b/', 'a delete']],
      ['the kill unchecked', 'A pre-persona row is killed when live, and kept.', ['lacks /\\bchecked\\b/']],
    ] as const)("the Start Sweep's pre-persona-row rule with %s is reported", (_label, sentence, expected) => {
      const text = guide()
      const edited = text.replace(/A pre-persona row is killed when live[^.]*\./, sentence)
      expect(edited).not.toBe(text)
      expect(prePersonaRuleProblems(edited).map((problem) => problem.split(': ')[0])).toEqual([...expected])
    })

    test('a topic whose heading or item is gone is one problem, not a throw', () => {
      expect(topicProblems(sectionPassage('### No such section'), [], arch())).toEqual([`${ARCHITECTURE_FILE} has no heading "### No such section"`])
      expect(topicProblems(itemPassage(SECURITY_MODEL_HEADING, '- **No such item**'), [], arch())).toHaveLength(1)
    })

    test("AD_VOCABULARY's label rows are what the source audit's ad-label rule finds", () => {
      expect([...`${vocab('ownerLabel')} ${vocab('paneLabel')}`.matchAll(sourceWordRule('ad-label'))]).toHaveLength(2)
    })

    test('a broken relative link from docs/ is reported, a resolving one is not', () => {
      const readmeAnchor = headingSlug('Quick Start')
      expect(brokenRepoLinks(ARCHITECTURE_FILE, `See [the README](../README.md#${readmeAnchor}) and [gone](../README.md#no-such-heading).`).broken).toEqual([
        `${ARCHITECTURE_FILE} -> ../README.md#no-such-heading (no such heading in ../README.md)`,
      ])
    })
  })
})

// ---------------------------------------------------------------------------
// term and placement checks over every operator text, the
// layering rule's tmux allow-list, and README and
// debugging-skill sections (and
// through the term checks), read through OPERATOR_TEXTS
// ---------------------------------------------------------------------------

/**
 * terms (file-local, citing Test line and the section's
 * design notes): `has-session`, `tmux-kill`, `agent-director delete`,
 * `find-missing --timeout`, the finished-row option in both spellings
 * (`include_finished` beside `include-finished`, the orchestrator's design
 * note), tmux's two other raw kills, `kill-pane` and `kill-server`
 * (`tmux kill-session` is placed by its own case), the retired
 * `[slack] template refresh:` line (SR-8.2), and the retired route wording
 * (Task t2.1yd.7f.ob `## Decisions`: the Q2 answer and the 0.19.4 route):
 * only the 0.19.4 Agent Delivery bridge was published, so no operator text
 * names the unpublished optional-Agent bridge or the two-bridge warning, and
 * no operator text sends a 0.19.4 host straight to this release
 * (`STRAIGHT_FROM_0194`). The published bridge's own wording, such as "the
 * 0.19.4 bridge", "bridge-loadable" or "bridge-compatible AD", and the decided
 * routes stay legal (`CURRENT_ROUTE_WORDING`, pinned "not flagged" below).
 * Case-insensitive, a space matching any whitespace, so a term wrapped across
 * lines is found.
 */
const FORBIDDEN_OPERATOR_TERMS: readonly Term[] = [
  ['has-session', /\bhas-session\b/gi],
  ['tmux-kill', /\btmux-kill\b/gi],
  ['agent-director delete', /\bagent-director\s+delete\b/gi],
  ['find-missing --timeout', /\bfind-missing\s+--timeout\b/gi],
  ['include-finished', /\binclude-finished\b/gi],
  ['include_finished', /\binclude_finished\b/gi],
  ['kill-pane', /\bkill-pane\b/gi],
  ['kill-server', /\bkill-server\b/gi],
  ['[slack] template refresh:', /\[slack\]\s+template\s+refresh:/gi],
  // The retired route wording; `RETIRED_ROUTE_SAMPLES` holds each term's shipped sentence.
  STRAIGHT_FROM_0194,
  ['optional-agent bridge', /\boptional(?:\s+|.)agent\s+bridge\b/gi],
  ['preparation bridge', /\bpreparation\s+bridge\b/gi],
  ['bridge 0.19.x', /\bbridge\s+0\.19\.x\b/gi],
  ['separate published delivery bridge', /\bseparate\s+published\s+delivery\s+bridge\b/gi],
  ['both schemas', /\bboth\s+schemas\b/gi],
  ['combined bridge or migration', /\bcombined\s+(?:bridge|migration)\b/gi],
  ['bridge/order', /\bbridge\/order\b/gi],
  ['incompatible bridge', /\bincompatible\s+bridge\b/gi],
  ['bridge-compatible copies', /\bbridge-compatible\s+copies\b/gi],
]
/** Each retired route term in a sentence an operator text once shipped (the term's positive control). */
const RETIRED_ROUTE_SAMPLES: readonly (readonly [label: string, shipped: string])[] = [
  [STRAIGHT_FROM_0194[0], 'Upgrade from 0.19.5 or 0.19.4 straight to this release, then add `"agent": "claude"` to every Bot.'],
  [STRAIGHT_FROM_0194[0], 'Upgrade from 0.19.4 or 0.19.5 straight to this release.'],
  ['optional-agent bridge', 'On the optional-agent bridge 0.19.x release, add `"agent": "claude"` to every Bot.'],
  ['preparation bridge', 'The preparation bridge made `agent` optional and accepted only exact `"claude"`.'],
  ['bridge 0.19.x', 'A bridge 0.19.x target needs no Agent edit.'],
  ['separate published delivery bridge', 'This does not establish compatibility with the separate published delivery bridge.'],
  ['both schemas', 'Neither procedure establishes that one bridge accepts both schemas.'],
  ['combined bridge or migration', 'A combined migration needs a verified compatible bridge first.'],
  ['bridge/order', 'First resolve the requirement for a verified bridge/order.'],
  ['incompatible bridge', 'Do not feed that snapshot to an incompatible bridge.'],
  ['bridge-compatible copies', 'The following delivery-bridge sequence applies only to verified bridge-compatible copies.'],
]
/** The published 0.19.4 bridge's own wording and the decided routes, which no term may flag (the negative control). */
const CURRENT_ROUTE_WORDING = 'Install the 0.19.4 bridge. On the running bridge, perform the fresh per-Bot choices. ' +
  'Restore/verify bridge-compatible AD with its own store/registrations. The snapshot is bridge-loadable. ' +
  'Confirm removal on the bridge only for inputs it can already load; the following delivery-bridge sequence follows. ' +
  'Upgrade from 0.19.5 straight to this release; a 0.19.4 host follows Upgrading to per-Bot Agent Delivery, which installs this release.'

/**
 * The raw-command advice the note removed that own checks do
 * not name (file-local): an `agent-director kill` with a positional id rather
 * than `--instance-id` (a log line's "`agent-director kill of …`" is
 * no command), and kill-and-respawn advice, checked over every operator text.
 * The note's other forms are this section's own checks: `has-session`,
 * `tmux-kill` and `kill-server` (`FORBIDDEN_OPERATOR_TERMS`), an attach target without
 * `=` (`unexactAttaches`) and `tmux kill-session` (`killSessionsOutsideSteps`).
 * A space matches any whitespace, so a wrapped form is found in raw text.
 */
const RAW_COMMAND_FORMS: readonly Term[] = [
  ['`agent-director kill` without --instance-id', /`agent-director\s+kill\s+(?!--instance-id\b|of\b)[^`]*`/g],
  ['kill-and-respawn advice', /\bkill(?:s|ed|ing)?\s*(?:and|\+|\/)\s*respawn\w*/gi],
]

/** Only the version-qualified pre-upgrade migration command may use the old flag. */
function migrationKillAuditText(file: string, text: string): string {
  if (file !== RUNBOOK_DOC) return text
  return text.replace(/^[^\n]*With a pre-0\.12 CLI[^\n]*$/gm, (line) => {
    if (!line.includes(`old \`${HISTORICAL_AD_INSTANCE_FIELD}\` field returned by \`agent-director list\``)
      || !line.includes('explicit migration exception while that CLI remains installed')
      || !line.includes('If AD is already on 0.12.0 or later')
      || !line.includes('`agent-director kill --instance-id <id>`')) return line
    return line.replace(`\`agent-director kill ${HISTORICAL_AD_INSTANCE_FLAG} <id>\``, '`agent-director kill --instance-id <id>`')
  })
}

/** Each [start, end) offset of `span` in `text`, a space in it matching any whitespace. Pure. */
function spanOffsets(text: string, span: string): [start: number, end: number][] {
  return [...text.matchAll(new RegExp(escapeRegExp(span.trim()).replace(/ /g, '\\s+'), 'g'))].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length])
}

/** `findTermsAt`'s hits of `terms` in `text` that start inside no occurrence of `spans`. Pure. */
function hitsOutsideSpans(file: string, text: string, terms: readonly Term[], spans: readonly string[]): { hit: TermHit; index: number }[] {
  const offsets = spans.flatMap((span) => spanOffsets(text, span))
  return findTermsAt(file, text, terms).filter(({ index }) => !offsets.some(([start, end]) => index >= start && index < end))
}

/** The prefix-key reason's spans (`PREFIX_KEY_REASON_SPANS`), built: the one place an operator text may show an attach without `=`. */
function prefixKeyReasonSpans(): string[] {
  return PREFIX_KEY_REASON_SPANS.map(([, span]) => span())
}

/** A raw tmux session kill, wrapped or not allows it only in switch-over steps 5 and 6, with `=`. */
const KILL_SESSION: Term = ['tmux kill-session', /\btmux\s+kill-session\b/gi]

/** The switch-over steps lets name `tmux kill-session -t =<name>` (steps 5 and 6). */
const KILL_SESSION_STEPS: readonly number[] = [5, 6]

/** The files that carry the switch-over runbook (`SWITCH_OVER_CARRIERS`' names). */
const SWITCH_OVER_CARRIER_FILES: readonly string[] = [RUNBOOK_DOC, CHANGELOG_FILE]

/**
 * The 0-based [start, end) line ranges, in `text` (a carrier's whole file),
 * of switch-over `steps`: each step's heading line to the end of its text, as
 * the shared step reader (`runbookSteps`) reads the file's first
 * `SWITCH_OVER_HEADING` section (the README's, or the CHANGELOG release
 * entry's copy, the only one in the file) with all `SWITCH_OVER_STEP_COUNT`
 * steps. Throws naming the file when the section is missing, and the file,
 * the section and the step as the reader does.
 */
function switchOverStepRanges(file: string, text: string, steps: readonly number[]): { start: number; end: number }[] {
  const section = sectionRange(text, SWITCH_OVER_HEADING)
  if (section === undefined) throw new Error(`${file} has no heading "${SWITCH_OVER_HEADING}"`)
  const body = text.split('\n').slice(section.start + 1, section.end).join('\n')
  const read = runbookSteps(body, { count: SWITCH_OVER_STEP_COUNT, level: SWITCH_OVER_HEADING.indexOf(' ') + 1, name: `${file} "${SWITCH_OVER_HEADING}"` })
  return steps.map((n) => {
    const start = section.start + 1 + read[n - 1].line
    return { start, end: start + 1 + read[n - 1].text.split('\n').length }
  })
}

/** Each `tmux kill-session` in `text` (the operator text `file`) outside switch-over steps 5 and 6, which only the runbook's carriers hold. Pure. */
function killSessionsOutsideSteps(file: string, text: string): TermHit[] {
  const ranges = SWITCH_OVER_CARRIER_FILES.includes(file) ? switchOverStepRanges(file, text, KILL_SESSION_STEPS) : []
  return findTerms(file, text, [KILL_SESSION]).filter((hit) => !ranges.some((range) => hit.line > range.start && hit.line <= range.end))
}

/** A `tmux attach -t` (or `attach-session -t`) target without `=` (the note), wrapped, for the raw text of every operator text. */
const UNEXACT_ATTACH: Term = ['a tmux attach target without =', /\btmux\s+attach(?:-session)?\s+-t\s*(?!=)[^\s`]+/g]

/** Each `tmux attach -t` (or `attach-session -t`) without `=` in `text`, outside `spans` (the prefix-key reason's, by default). Pure. */
function unexactAttaches(file: string, text: string, spans: readonly string[] = prefixKeyReasonSpans()): string[] {
  return hitsOutsideSpans(file, text, [UNEXACT_ATTACH], spans).map(({ hit }) => formatHit(hit))
}

/**
 * tmux's commands (file-local; tmux(1), COMMANDS, tmux 3.2 and later): each
 * command's name and its documented alias. A fact of tmux, which neither CSCB
 * nor agent-director defines, so it sits here rather than in `AD_VOCABULARY`.
 * A word after `tmux` that is none of these ("tmux session", "tmux server
 * changed") is prose, not a command.
 */
const TMUX_COMMAND_NAMES: readonly string[] = [
  'attach-session', 'attach', 'bind-key', 'bind', 'break-pane', 'breakp', 'capture-pane', 'capturep', 'choose-buffer', 'choose-client',
  'choose-tree', 'clear-history', 'clearhist', 'clear-prompt-history', 'clearphist', 'clock-mode', 'command-prompt', 'confirm-before',
  'confirm', 'copy-mode', 'customize-mode', 'delete-buffer', 'deleteb', 'detach-client', 'detach', 'display-menu', 'menu',
  'display-message', 'display', 'display-panes', 'displayp', 'display-popup', 'popup', 'find-window', 'findw', 'has-session', 'has',
  'if-shell', 'if', 'join-pane', 'joinp', 'kill-pane', 'killp', 'kill-server', 'kill-session', 'kill-window', 'killw', 'last-pane',
  'lastp', 'last-window', 'last', 'link-window', 'linkw', 'list-buffers', 'lsb', 'list-clients', 'lsc', 'list-commands', 'lscm',
  'list-keys', 'lsk', 'list-panes', 'lsp', 'list-sessions', 'ls', 'list-windows', 'lsw', 'load-buffer', 'loadb', 'lock-client',
  'lockc', 'lock-server', 'lock', 'lock-session', 'locks', 'move-pane', 'movep', 'move-window', 'movew', 'new-session', 'new',
  'new-window', 'neww', 'next-layout', 'nextl', 'next-window', 'next', 'paste-buffer', 'pasteb', 'pipe-pane', 'pipep',
  'previous-layout', 'prevl', 'previous-window', 'prev', 'refresh-client', 'refresh', 'rename-session', 'rename', 'rename-window',
  'renamew', 'resize-pane', 'resizep', 'resize-window', 'resizew', 'respawn-pane', 'respawnp', 'respawn-window', 'respawnw',
  'rotate-window', 'rotatew', 'run-shell', 'run', 'save-buffer', 'saveb', 'select-layout', 'selectl', 'select-pane', 'selectp',
  'select-window', 'selectw', 'send-keys', 'send', 'send-prefix', 'server-access', 'set-buffer', 'setb', 'set-environment', 'setenv',
  'set-hook', 'set-option', 'set', 'set-window-option', 'setw', 'show-buffer', 'showb', 'show-environment', 'showenv', 'show-hooks',
  'show-messages', 'showmsgs', 'show-options', 'show', 'show-prompt-history', 'showphist', 'show-window-options', 'showw',
  'source-file', 'source', 'split-window', 'splitw', 'start-server', 'start', 'suspend-client', 'suspendc', 'swap-pane', 'swapp',
  'swap-window', 'swapw', 'switch-client', 'switchc', 'unbind-key', 'unbind', 'unlink-window', 'unlinkw', 'wait-for', 'wait',
]

/** A tmux command in a text: `tmux`, any global flags (`-L <name>`, `-S <path>`), then one of `TMUX_COMMAND_NAMES` as a whole word, wrapped or not. */
const TMUX_COMMAND: RegExp = new RegExp(
  `\\btmux(?:\\s+-[A-Za-z0-9]+(?:\\s+(?!-)[^\\s\`]+)?)*?\\s+(?:${[...TMUX_COMMAND_NAMES].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})(?![\\w-])`,
  'gi',
)

/**
 * The layering rule's allow-list (the section's ruling, citing the engineering
 * guide's "CSCB never touches tmux"; file-local): the tmux commands an
 * operator text may name, each a human's read-only or exact-target command.
 * The exact-target attach; the runbooks' read-only `tmux ls`,
 * `tmux list-windows -a` or `-t =<name>` and `tmux display-message -p`
 * (steps 1 and 5); and the exact-name `tmux kill-session -t =` of
 * switch-over steps 5 and 6, whose placement its own case checks. Each form
 * is matched against a command's text from `tmux` on, flattened; a command
 * matching none, global flags included, is off the list.
 */
const TMUX_ALLOWED_FORMS: readonly [form: string, pattern: RegExp][] = [
  ['`tmux attach -t =<name>`', /^tmux\s+attach(?:-session)?\s+-t\s*=/i],
  ['`tmux ls`, read-only (steps 1 and 5)', /^tmux\s+ls(?![\w-])/i],
  ['`tmux list-windows -a` or `-t =<name>`, read-only (step 5)', /^tmux\s+list-windows\s+(?:-a(?![\w-])|-t\s*=)/i],
  ['`tmux display-message -p …`, read-only (step 1)', /^tmux\s+display-message\s+-p(?![\w-])/i],
  ['`tmux kill-session -t =<name>` (switch-over steps 5 and 6 only)', /^tmux\s+kill-session\s+-t\s*=/i],
]

/** Each tmux command in `text` that no `TMUX_ALLOWED_FORMS` form allows, outside `spans` (the prefix-key reason's, by default), with file and line. Pure. */
function offListTmuxCommands(file: string, text: string, spans: readonly string[] = prefixKeyReasonSpans()): string[] {
  return hitsOutsideSpans(file, text, [['a tmux command off the allow-list', TMUX_COMMAND]], spans)
    .filter(({ index }) => {
      const command = flat(text.slice(index, index + 200))
      return !TMUX_ALLOWED_FORMS.some(([, form]) => form.test(command))
    })
    .map(({ hit }) => formatHit(hit))
}

/**
 * claim (file-local, citing and): that a pane, a
 * `read-pane` answer or a GONE (`ErrTmuxCaptureFailed`) proves, shows or
 * means a worker gone. Its groups: the `subject` up to the verb, the `verb`,
 * and the `object` up to the gone word, which holds no negated verb of its
 * own (so a later "does not prove … gone" is read with its own verb). A match
 * whose verb a negation governs (`negationGoverns`: "does not prove the
 * worker gone", "proves nothing … gone") is the caveat, not the claim; a
 * negation elsewhere ("means no pane is left, so the worker is gone") is not.
 */
const GONE_AS_PROOF: readonly [label: string, pattern: RegExp][] = [
  [
    'a pane, a read-pane answer or a GONE taken as proof the worker is gone',
    /\b(?<subject>(?:GONE|ErrTmuxCaptureFailed|panes?|read-pane)\b[^.;:]{0,80}?)\b(?<verb>proves?|proof|confirms?|shows?|means?)\b(?<object>(?:(?!\b(?:not|never|cannot)\b|n't\b)[^.;:]){0,60}?)\b(?:gone|dead|exited|not running)\b/g,
  ],
]

/** Each affirmed `GONE_AS_PROOF` claim in `text`'s units, as `<label>: <matched text>`. Pure. */
function goneAsProofClaims(text: string): string[] {
  return textUnits(text).flatMap((unit) =>
    GONE_AS_PROOF.flatMap(([label, pattern]) =>
      [...unit.matchAll(pattern)]
        .filter((m) => !negationGoverns(`${clauseBefore(unit, m.index ?? 0)}${m.groups?.subject ?? ''}`, m.groups?.object ?? ''))
        .map((m) => `${label}: ${m[0]}`),
    ),
  )
}

/** An instruction to kill a row's worker: the backticked `agent-director kill --instance-id …`, the id after a space or `=` (a log line's `agent-director kill of …` is no instruction). */
const KILL_INSTRUCTION = /`agent-director kill --instance-id[=\s][^`]*`/g

/** A fenced command line that runs `agent-director kill`, in any form: a fenced block carries no sentence that checks its result. */
const FENCED_KILL = /^\s*(?:\$\s+)?(?:\S*\/)?agent-director\s+kill\b/m

/** an `agent-director kill` named with its result checked. */
const CHECKS_THE_RESULT = /\bcheck(?:s|ed|ing)? (?:the|its) result\b/i

/** the README's advice to kill a leftover worker adds "check the result; on an error, don't delete or respawn". */
const CHECKS_AND_DOES_NOT_DELETE = /\bchecks? (?:the|its) result; on an error, don't delete or respawn\b/i

/** The rest of the sentence of flattened `text` from offset `at`: up to its next full stop followed by whitespace, or the end. */
function sentenceAfter(text: string, at: number): string {
  const rest = text.slice(at)
  const end = rest.search(/\.(?:\s|$)/)
  return end < 0 ? rest : rest.slice(0, end)
}

/** Each `KILL_INSTRUCTION` in `text` whose sentence does not match `rule`, with that sentence, and each fenced block that runs `agent-director kill` (`FENCED_KILL`). Pure. */
function killAdviceProblems(text: string, rule: RegExp): string[] {
  const flatText = flat(text)
  return [
    ...[...flatText.matchAll(KILL_INSTRUCTION)]
      .map((m) => `${m[0]}${sentenceAfter(flatText, (m.index ?? 0) + m[0].length)}`)
      .filter((sentence) => !rule.test(sentence)),
    ...splitFences(text).blocks.filter((block) => FENCED_KILL.test(block.body)).map((block) => `a fenced \`agent-director kill\`: ${flat(block.body).trim()}`),
  ]
}

/** A notice's title: the words between its first pair of `*`. Throws on a text with none. */
function noticeTitle(text: string): string {
  const m = /\*([^*]+)\*/.exec(text)
  if (m === null) throw new Error(`no *title* in: ${text.slice(0, 80)}`)
  return m[1]
}

/**
 * The Slack notices README "Troubleshooting" gives an entry each (
 * the retry timer's, `tmux-unresponsive`'s, the kill-failure alert's two
 * versions, the other new notices, the five Thread Memory reports and the
 * three shared-state reports), each title rendered by the `src/` builder or
 * head that posts it.
 */
const TROUBLESHOOTING_NOTICES: readonly [source: string, title: () => string][] = [
  ['tmuxUnresponsiveOnsetText', () => noticeTitle(tmuxUnresponsiveOnsetText(ALERT_KEY))],
  ['tmuxUnresponsiveAlertText', () => noticeTitle(tmuxUnresponsiveAlertText(ALERT_KEY, TMUX_UNRESPONSIVE_ONSET_FLOOR_MS))],
  ['tmuxUnresponsiveRecoveryText', () => noticeTitle(tmuxUnresponsiveRecoveryText(ALERT_KEY))],
  ['slowRecoveryText', () => noticeTitle(slowRecoveryText(ALERT_KEY))],
  ['STUCK_LAUNCH_RELAUNCHING_HEAD', () => noticeTitle(STUCK_LAUNCH_RELAUNCHING_HEAD)],
  ['STUCK_LAUNCH_HELD_HEAD', () => noticeTitle(STUCK_LAUNCH_HELD_HEAD)],
  ["ONSET_TEMPLATES['tmux-unavailable']", () => noticeTitle(ONSET_TEMPLATES['tmux-unavailable']())],
  ['tmuxServerChangedOnset', () => noticeTitle(tmuxServerChangedOnset())],
  ['CONFLICT_NOTICE_FIRST_LINE_HEAD', () => noticeTitle(CONFLICT_NOTICE_FIRST_LINE_HEAD)],
  ['UNUSABLE_NAME_NOTICE_HEAD', () => noticeTitle(UNUSABLE_NAME_NOTICE_HEAD)],
  ['LAUNCH_START_NOTICE_HEAD', () => noticeTitle(LAUNCH_START_NOTICE_HEAD)],
  ['INVALID_FLAGS_HOLD_ALERT_TEXT', () => noticeTitle(INVALID_FLAGS_HOLD_ALERT_TEXT)],
  ...killFailureAlertRenderings()
    .filter(({ content }, i, all) => all.findIndex((r) => r.content.version === content.version) === i)
    .map(({ content }): [string, () => string] => [`killFailureAlertText (${content.version})`, () => noticeTitle(killFailureAlertText(content, KILL_FAILURE_CLOSING_DESTINATION, true))]),
  ["ONSET_TEMPLATES['ad-config-malformed']", () => noticeTitle(ONSET_TEMPLATES['ad-config-malformed']())],
  ['unclassifiedErrorAlertText', () => noticeTitle(unclassifiedErrorAlertText({ reportedName: undefined, message: '' }))],
  ['buildThreadMemoryNotSavedNotice', () => memoryNotSavedTitle()],
  ['buildThreadMemoryUnreadableNotice', () => memoryUnreadableTitle()],
  ['buildThreadMemoryJoinsLostNotice', () => joinsLostTitle()],
  ['buildThreadMemoryChangedWhileStoppedNotice', () => memoryChangedTitle()],
  ['buildThreadMemoryRecoveredNotice', () => memoryRecoveredTitle()],
  ['buildSharedStateUnresolvedNotice', () => sharedStateUnresolvedTitle()],
  ['buildMembershipEvidenceUnresolvedNotice', () => membershipEvidenceUnresolvedTitle()],
  ['buildSharedStateRecoveredNotice', () => sharedStateRecoveredTitle()],
]

/**
 * The troubleshooting entries in full: each `### Symptom: <title>` under the
 * debugging skill's `SYMPTOM_REFERENCE_HEADING` in `text` (`referenceText`),
 * its title written as docs/troubleshooting.md's index writes it
 * (`**<title>**`) and its text up to the next, flattened. Pure.
 */
function troubleshootingEntries(text: string): { title: string; text: string }[] {
  const entries: { title: string; lines: string[] }[] = []
  for (const line of requiredSection(text, SYMPTOM_REFERENCE_HEADING, REFERENCE_NAME).split('\n')) {
    if (line.startsWith(SYMPTOM_PREFIX)) entries.push({ title: `**${line.slice(SYMPTOM_PREFIX.length).trim()}**`, lines: [] })
    else entries.at(-1)?.lines.push(line)
  }
  return entries.map(({ title, lines }) => ({ title, text: flat(lines.join('\n')).trim() }))
}

/** The one Troubleshooting entry whose title holds `titlePart`, its title and text flattened; throws unless exactly one does. */
function troubleshootingEntry(readme: string, titlePart: string): string {
  const entries = troubleshootingEntries(readme).filter((entry) => entry.title.includes(titlePart))
  if (entries.length !== 1) throw new Error(`${REFERENCE_NAME} "${SYMPTOM_REFERENCE_HEADING}": ${entries.length} entries' titles hold "${titlePart}", expected 1`)
  return `${entries[0].title} ${entries[0].text}`
}

/** A section of `file`'s text under `heading`, flattened (a row's passage). */
const sectionOf = (file: string, heading: HeadingMatch) => (text: string) => flat(requiredSection(text, heading, file))

/** The one prose unit (`textUnits`, fences excluded) of `file`'s section under `heading` that opens with `lead`, link targets dropped unless `links` (a row's passage). */
const unitOf = (file: string, heading: HeadingMatch, lead: string, links = false) => (text: string) => {
  const units = textUnits(splitFences(requiredSection(text, heading, file)).prose).filter((unit) => unit.startsWith(lead))
  if (units.length !== 1) throw new Error(`${file} ${String(heading)}: ${units.length} units open with "${lead}", expected 1`)
  return links ? units[0] : linkTexts(units[0])
}

/**
 * An item a row's passage must hold: a literal, a pattern, or a thunk that
 * builds one when the row runs (a quote rendered by a `src/` builder), so a
 * builder whose wording changes fails only its own row, never the whole file
 * at collection.
 */
type DocItem = string | RegExp | (() => string | RegExp)

/** One row: an element, the passage of its text it sits in, and the items the passage must hold. */
type DocRow = readonly [element: string, passage: (text: string) => string, required: readonly DocItem[]]

/** `item` as a literal or pattern: a thunk's answer, else `item` itself. Throws what the thunk throws. */
function resolveItem(item: DocItem): string | RegExp {
  return typeof item === 'function' ? item() : item
}

/** A row's problems on `text`: its passage missing, each item that cannot be built (its error), or each item it lacks. */
function docRowProblems(passage: (text: string) => string, required: readonly DocItem[], text: string): string[] {
  const unbuilt: string[] = []
  const items = required.flatMap((item) => {
    try {
      return [resolveItem(item)]
    } catch (err) {
      unbuilt.push(err instanceof Error ? err.message : String(err))
      return []
    }
  })
  let found: string
  try {
    found = passage(text)
  } catch (err) {
    return [...unbuilt, err instanceof Error ? err.message : String(err)]
  }
  return [...unbuilt, ...lacking(found, items)]
}

/** Guided Setup additions use the existing operator inventory and row controls.
 * These source-sensitive rows intentionally fail until doc Subtask .aq lands. */
const guidedSetupItemJ = (text: string): string => {
  const section = requiredSection(text, '## Adding an Agent', ARCHITECTURE_FILE)
  const rows = firstTable(section).rows.filter(([fact]) => /\(j\)/.test(fact))
  if (rows.length !== 1) throw new Error('Adding an Agent requires exactly one item (j)')
  return flat(rows[0].join(' '))
}
const GUIDED_SETUP_DOC_ROWS: readonly (readonly [file: string, row: DocRow])[] = [
  ['README.md', ['Quick Start runs Guided Setup from each hosting Agent', sectionOf('README.md', '## Quick Start'), [
    ...INSTRUCTION_PROFILES.map(profile => profile.displayName),
    '/setup-slack-channel-bots', '$setup-slack-channel-bots',
    ...[...new Set(INSTRUCTION_PROFILES.map(profile => profile.userSkillsSubdir))],
  ]]],
  ['README.md', ['the debugging skill has both hosting-Agent invocations', text => {
    const units = textUnits(text).filter(unit => /debug-slack-channel-bots/.test(unit) && /diagnos/i.test(unit))
    if (units.length !== 1) throw new Error('expected one debugging-skill diagnosis paragraph')
    return flat(units[0])
  }, [...INSTRUCTION_PROFILES.map(profile => profile.displayName), '/debug-slack-channel-bots', '$debug-slack-channel-bots']]],
  [ARCHITECTURE_FILE, ['Adding an Agent item (j) owns setup sign-in and user skill facts', guidedSetupItemJ, [
    'signInCommand', 'userSkillsSubdir', /sign.in/i, /user skills/i,
    'src/agent-profiles.ts', 'src/postinstall.ts',
  ]]],
  [ARCHITECTURE_FILE, ['profile display and instruction-file facts remain documented', sectionOf(ARCHITECTURE_FILE, '## Adding an Agent'), [
    'displayName', 'instructionFileName',
  ]]],
  [ARCHITECTURE_FILE, ['postinstall links both skills to each distinct profile target', text => {
    const lines = requiredSection(text, '## Module Map', ARCHITECTURE_FILE).split('\n')
    const entry = /^\s*[│\s]*[├└]── /u
    const starts = lines.flatMap((line, i) => /^\s*[│\s]*[├└]── postinstall\.ts\b/u.test(line) ? [i] : [])
    if (starts.length !== 1) throw new Error('expected one postinstall.ts module-map entry')
    const start = starts[0]
    const next = lines.findIndex((line, i) => i > start && entry.test(line))
    return flat(lines.slice(start, next < 0 ? lines.length : next).join('\n'))
  }, ['setup-slack-channel-bots', 'debug-slack-channel-bots', 'userSkillsSubdir',
    ...[...new Set(INSTRUCTION_PROFILES.map(profile => profile.userSkillsSubdir))],
    /installed cop/i, /distinct/i, /real (?:director|file)|foreign entr/i,
  ]]],
]
const GUIDED_SETUP_DOC_EXAMPLES = new Map([
  ['README.md', '# CSCB\n## Quick Start\n' + INSTRUCTION_PROFILES.map(p => p.displayName).join(', ') +
    ': /setup-slack-channel-bots and $setup-slack-channel-bots. User skills: ' +
    [...new Set(INSTRUCTION_PROFILES.map(p => p.userSkillsSubdir))].join(', ') +
    '.\n\nThe debug-slack-channel-bots skill diagnoses problems: ' + INSTRUCTION_PROFILES.map(p => p.displayName).join(', ') +
    ' use /debug-slack-channel-bots or $debug-slack-channel-bots.\n'],
  [ARCHITECTURE_FILE, '# Architecture\n## Module Map\n' +
    '├── postinstall.ts links setup-slack-channel-bots and debug-slack-channel-bots for an installed copy into distinct userSkillsSubdir targets: ' +
    [...new Set(INSTRUCTION_PROFILES.map(p => p.userSkillsSubdir))].join(', ') + '; preserves a real directory or file.\n' +
    '## Adding an Agent\nDocument displayName and instructionFileName.\n\n' +
    '| Required fact | Exact profile field | Reader |\n|---|---|---|\n' +
    '| (j) Guided Setup sign-in and user skills | signInCommand, userSkillsSubdir in src/agent-profiles.ts | src/postinstall.ts |\n'],
])

describe('profile-driven Guided Setup operator descriptions', () => {
  test.each(GUIDED_SETUP_DOC_ROWS.map(([file, [element, passage, items]]) => ({ file, element, passage, items })))('$file: $element', ({ file, element, passage, items }) => {
    expect({ element, problems: docRowProblems(passage, items, operatorText(file)) }).toEqual({ element, problems: [] })
  })
  test.each(GUIDED_SETUP_DOC_ROWS.flatMap(([file, [element, passage, items]]) => items.map(item =>
    ({ file, element, passage, items, item }))))('sensitivity: $file $element cannot lose $item', ({ file, passage, items, item }) => {
    const original = GUIDED_SETUP_DOC_EXAMPLES.get(file)!
    // Prove the same row passes before planting, never accept a pre-existing failure.
    expect(docRowProblems(passage, items, original)).toEqual([])
    const edited = withItemCut(original, passage, resolveItem(item))
    expect(edited).not.toBe(original)
    expect(docRowProblems(passage, items, edited)).toContain(`lacks ${String(resolveItem(item))}`)
  })
  test.each(INSTRUCTION_PROFILES)('Setup instruction phrase rejects a missing $displayName pair', profile => {
    const original = AGENT_INSTRUCTION_PHRASE
    expect(instructionFileProblems(WIZARD_FILE, original)).toEqual([])
    expect(flat(original)).toContain(AGENT_INSTRUCTION_PHRASE)
    const edited = original.replace(instructionFilePair(profile), 'omitted pair')
    expect(edited).not.toBe(original)
    expect(instructionFileProblems(WIZARD_FILE, edited)).toContain(`${WIZARD_FILE}: missing ${AGENT_INSTRUCTION_PHRASE}`)
  })
})

/** What a cut leaves in place of a letter or digit: a character no item holds. */
const CUT_MARK = '¤'

/** What may stand between two words of an item in a doc's raw text: the end of an inline link's text (`](target)`), whitespace (a wrap), the start of a link (`[`). */
const RAW_GAP = String.raw`(?:\]\([^)\s]*\))?\s+\[?`

/** `source` (a RegExp's) over raw Markdown: word wraps, plus indented procedure continuations for a flattened line span. */
function rawGapSource(source: string): string {
  let out = ''
  let inClass = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '\\') {
      out += source.slice(i, i + 2)
      i++
    } else if (c === ' ') {
      out += inClass ? String.raw`\s` : RAW_GAP
    } else {
      if (c === '[') inClass = true
      else if (c === ']') inClass = false
      out += c
    }
  }
  // A flattened step's line span can cross its indented paragraphs, but never
  // a new unindented step or prose paragraph. Assertion patterns stay intact.
  return out.replaceAll('[^\\n]', String.raw`(?:[^\n]|\n(?:[ \t]*\n)*[ \t]+)`)
}

/**
 * `doc` with `item` cut from its row's passage, for a self-check that runs
 * the row's real check on an edited document. Each occurrence of `item` in
 * `doc`'s raw text is found as the passage reads it (`rawGapSource`: a wrapped
 * item, or one whose word closes an inline link, which `unitOf` reads as its
 * text); only the occurrences the passage reads are cut: cutting the one
 * occurrence changes the passage, which is still found (an occurrence the
 * passage is found by, such as its heading, is left). Each is cut by its last
 * letter or digit becoming `CUT_MARK`, so the text around it stays. Throws
 * when the passage reads no occurrence. Pure.
 */
function withItemCut(doc: string, passage: (text: string) => string, item: string | RegExp): string {
  const source = typeof item === 'string' ? escapeRegExp(item) : item.source
  const flags = typeof item === 'string' ? 'g' : `${item.flags.replace('g', '')}g`
  const pattern = new RegExp(rawGapSource(source), flags)
  const cut = (text: string, m: RegExpMatchArray): string => {
    const last = m[0].search(/[\p{L}\p{N}](?=[^\p{L}\p{N}]*$)/u)
    if (last < 0) throw new Error(`${String(item)} holds no letter or digit to cut`)
    const at = (m.index ?? 0) + last
    return `${text.slice(0, at)}${CUT_MARK}${text.slice(at + 1)}`
  }
  const original = passage(doc)
  const readsIt = (m: RegExpMatchArray): boolean => {
    try {
      return passage(cut(doc, m)) !== original
    } catch {
      return false
    }
  }
  const inPassage = [...doc.matchAll(pattern)].filter(readsIt)
  if (inPassage.length === 0) throw new Error(`the passage reads no occurrence of ${String(item)} in the document as written`)
  return inPassage.reduce((text, m) => cut(text, m), doc)
}

/** Replace an actual raw occurrence read by this row; never mutate the shared tree. */
function withPassageReplaced(doc: string, passage: (text: string) => string, pattern: RegExp, replacement: string): string {
  const original = passage(doc)
  for (const match of doc.matchAll(new RegExp(rawGapSource(pattern.source), 'gi'))) {
    const at = match.index!
    const edited = doc.slice(0, at) + replacement + doc.slice(at + match[0].length)
    try {
      if (passage(edited) !== original) return edited
    } catch {
      return edited // Reversing a passage's identifying claim may remove the passage itself.
    }
  }
  throw new Error(`no real passage edit for ${String(pattern)}`)
}

/**
 * A symptom whose facts live once, in the debugging skill's section under
 * `heading` (a row's passage): throws unless exactly one `### Symptom:` entry
 * holds `titlePart` in its title and that entry links the section's anchor,
 * then reads the section, flattened. So a row keeps its tie to the
 * troubleshooting index and reads each fact where it lives.
 */
const viaSymptom = (titlePart: string | (() => string), heading: string) => (text: string) => {
  const part = typeof titlePart === 'string' ? titlePart : titlePart()
  const entry = troubleshootingEntry(text, part)
  const anchor = `(#${headingSlug(heading.replace(/^#+ /, ''))})`
  if (!entry.includes(anchor)) throw new Error(`${REFERENCE_NAME} "${SYMPTOM_REFERENCE_HEADING}": the entry "${part}" does not link ${anchor}`)
  return sectionOf(REFERENCE_NAME, heading)(text)
}

/** The debugging skill's sections the symptoms point to. */
const SILENT_INVITED_SKILL_HEADING = '## A persona is silent in a channel its app was invited to'
const RECEIVES_EVERYTHING_SKILL_HEADING = '### A persona receives every message in a channel'
const UNCLAIMED_SKILL_HEADING = `### ${code(UNCLAIMED_CHANNEL)}`

/** The debugging skill's sections the symptom rows read (each symptom entry links its own). */
const HELD_CONFLICT_SKILL_HEADING = '## A persona posts a Held: tmux session conflict notice'
const HELD_UNUSABLE_SKILL_HEADING = '## A persona posts a Held: unusable tmux session name notice'
const HELD_LAUNCH_START_SKILL_HEADING = '## A persona posts a Held: launch start not recorded notice'
const LAUNCH_STUCK_SKILL_HEADING = '## A persona posts a Launch stuck or Session not starting notice'
const AD_REFUSES_SKILL_HEADING = '## agent-director refuses a persona: it is retried on its own'
const NOT_ANSWERING_SKILL_HEADING = '## A persona posts a Not answering notice'

const RESUME_REFUSAL_HEADING = '## Resume refused during launch preparation'
const RESUME_LATCH_SECTION = '#### Session conflict latch'
const RESUME_CLASS_SECTION = '### Agent-director error classes'
const resumeRows: (readonly [string, DocRow])[] = [
  [DEBUG_SKILL_FILE, ['manual recovery and disclosure', sectionOf(DEBUG_SKILL_FILE, RESUME_REFUSAL_HEADING), [
    /only a human operator may follow/i, /leave the installation, helpers and hold alone/i,
    /native `ErrInternal` on `resume`/, /by `errDetails.cause` alone, without reading the error description/,
    /posted once for that persona.s hold/, /keeps the persona.s row and counts no launch failure/,
    /no automatic re-check, retry, kill, replacement or fresh start/i,
    /forced resumes and both direct and forced reuse stay blocked until the operator clears/i,
    /operator must resolve the cause before .?clearing the hold by hand/i,
  ]]],
  [DEBUG_SKILL_FILE, ['ordinary retry exceptions', unitOf(DEBUG_SKILL_FILE, AD_REFUSES_SKILL_HEADING,
    "**agent-director returns an error the server can't classify."), [
    /`ErrInternal` follows the unclassified retry rules unless it signals one of the two resume preparation refusals or an unusable recorded session name/i,
    /missing, malformed or unknown cause details leave the usual handling/i,
  ]]],
  [TROUBLESHOOTING_DOC, ['manual exceptions to automatic retry',
    unitOf(TROUBLESHOOTING_DOC, TROUBLESHOOTING_HEADING, '**A persona posts an *Unclassified agent-director error* notice**'), [
      /retries unclassified errors automatically/i, /launch adapter and goal lookup helper holds above require an Operator/i,
    ]]],
  [ARCHITECTURE_FILE, ['native identity, fallback and safe diagnostic', sectionOf(ARCHITECTURE_FILE, RESUME_CLASS_SECTION), [
    /native `ErrInternal` with `verb` equal to `resume` and a non-array object in `errDetails`/,
    /before reading any description, it checks `errDetails.cause` for an exact match/i,
    /missing, malformed, unreadable or unknown details and other verbs keep the usual/i,
    /`ErrInternal` outside the resume preparation and unusable-name cases/,
    /renders only `ErrInternal cause=<cause>`/, /no supplied description or other details reach/i,
  ]]],
  [ARCHITECTURE_FILE, ['forced dispatch and blocked retry', sectionOf(ARCHITECTURE_FILE, '### Forced-launch seam lines'), [
    /refusal adds no latch-time read/i, /`called: true`, `counted: false`, `latched: true`/,
    /retains only `name: ErrInternal`, `errorClass: STATE` and the validated cause/,
    /both forced entries[^.]*`called: false` and no error or AD call/,
  ]]],
  [ARCHITECTURE_FILE, ['manual hold and call budget', sectionOf(ARCHITECTURE_FILE, RESUME_LATCH_SECTION), [
    /no AD calls, including no latch-time `status` read/i, /preserves the row, Conversation and queued work/i,
    /Operator alone checks and removes helpers/i, /cannot bypass a manual resume hold/i,
  ]]],
]
for (const [cause, latchCase, build] of RESUME_REFUSALS) {
  const adapter = cause === RESUME_CAUSE_LAUNCH_ADAPTER_UNAVAILABLE
  const title = adapter ? 'The launch adapter is unavailable on resume' : 'Goal lookup helper cleanup is unverified on resume'
  const remedy = adapter ? [
    /correct the Agent Manager installation so (?:its|the) launch adapter is available/i,
    /check the reported outcome and current row before/i, /a late refusal can require launch restoration/i,
  ] : [/check for and remove any surviving goal lookup helpers before/i, /attempt launched no Agent/i]
  // Keep each remedy in its own index entry or table row. Adjacent entries
  // share a Markdown paragraph, and only the cleanup case proves no launch.
  const singleRow = (file: string, heading: string, lead: string) => (text: string) => {
    const rows = requiredSection(text, heading, file).split('\n').filter(line => line.startsWith(lead))
    if (rows.length !== 1) throw new Error(`expected one ${cause} row in ${file}`)
    return flat(rows[0]!)
  }
  resumeRows.push(
    [DEBUG_SKILL_FILE, [`symptom ${cause}`, sectionOf(DEBUG_SKILL_FILE, `### Symptom: ${title}`), [
      code(cause), `(#${headingSlug(RESUME_REFUSAL_HEADING.slice(3))})`,
    ]]],
    [DEBUG_SKILL_FILE, [cause, viaSymptom(title, RESUME_REFUSAL_HEADING), [
      () => `**${code('cause=' + cause)}** (${code('case=' + latchCase)}) > ${build()}`,
    ]]],
    [TROUBLESHOOTING_DOC, [cause, singleRow(TROUBLESHOOTING_DOC, TROUBLESHOOTING_HEADING, `**${title}**`), [
      /holds the Bot and keeps its Conversation and queued work/i, /the Operator must/i,
      /before clearing the hold by hand to retry/i, ...remedy,
      docLink(TROUBLESHOOTING_DOC, DEBUG_SKILL_FILE, headingSlug(`Symptom: ${title}`)),
    ]]],
    [ARCHITECTURE_FILE, [cause, singleRow(ARCHITECTURE_FILE, RESUME_LATCH_SECTION, `| ${code(cause)} |`), [
      code(latchCase), code(build.name), ...remedy,
    ]]],
  )
}

describe('resume preparation shipped guidance', () => {
  test.each(resumeRows.map(([file, [element, passage, items]]) => ({ file, element, passage, items })))(
    '$file $element preserves each obligation and detects omissions', ({ file, element, passage, items }) => {
      const original = operatorText(file)
      expect(docRowProblems(passage, items, original)).toEqual([])
      for (const item of items) {
        const required = resolveItem(item)
        const edited = withItemCut(original, passage, required)
        expect(docRowProblems(passage, items, edited)).toContain(`lacks ${String(required)}`)
      }
      if (element === RESUME_CAUSE_LAUNCH_ADAPTER_UNAVAILABLE && file !== DEBUG_SKILL_FILE)
        expect(passage(original)).not.toMatch(/launched no Agent|no Agent (?:was )?launched/i)
    },
  )
})

/** A notice title from `TROUBLESHOOTING_NOTICES` by its source. */
function troubleshootingNoticeTitle(source: string): () => string {
  const row = TROUBLESHOOTING_NOTICES.find(([name]) => name === source)
  if (row === undefined) throw new Error(`TROUBLESHOOTING_NOTICES has no source "${source}"`)
  return row[1]
}

/** A number written as the README writes a range bound: thousands joined by `_` (`3_600_000`). */
function underscored(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '_')
}

/**
 * The startup call-timeout warning in the debug catalogue: the line
 * `buildAdCallTimeoutWarningLine` renders at the defaults for a value one
 * below the need, with the value, the need and the ceiling's name replaced by
 * the catalogue's placeholders `<value>`, `<need>` and `<verb>`. Throws when a
 * placeholder's place is not found, so a reworded line fails naming it.
 */
function callTimeoutWarningTemplate(): string {
  const { needMs } = adCallTimeoutNeed(DEFAULT_AD_SETTINGS_IN_EFFECT)
  const value = Number(needMs - 1n)
  const line = buildAdCallTimeoutWarningLine(value, DEFAULT_AD_SETTINGS_IN_EFFECT)
  if (line === undefined) throw new Error(`buildAdCallTimeoutWarningLine renders no line for ${value}, one below the need of ${needMs} ms`)
  const places: [from: RegExp, to: string][] = [
    [new RegExp(` is ${value},`), ' is <value>,'],
    [new RegExp(` of ${needMs} ms `), ' of <need> ms '],
    [/\(the \S+ ceiling /, '(the <verb> ceiling '],
  ]
  return places.reduce((text, [from, to]) => {
    if (!from.test(text)) throw new Error(`the call-timeout warning has no ${String(from)}: ${line}`)
    return text.replace(from, to)
  }, line)
}

/** The README's clear-latch CLI entry heading. */
const CLEAR_LATCH_CLI_HEADING = `## \`claude-slack-channel-bots ${CLEAR_LATCH_COMMAND}\``

/** The all-interfaces `bind`, the other value through which `clear-latch` reaches the server; the loopback one is `CLEAR_LATCH_DIAL_HOST`. */
const ALL_INTERFACES_BIND = '0.0.0.0'
const CALL_TIMEOUT_SIZING_HEADING = '### Sizing the agent-director call timeout'

/** The README's timing-settings section. */
const TIMING_SETTINGS_HEADING = "## agent-director's timing settings"

/** The README's prerequisites section. */
const PREREQUISITES_HEADING = '## Prerequisites'

/** The re-check interval in the words the docs use: "every 2 minutes" (`LATCH_RECHECK_INTERVAL_MS`). */
const LATCH_RECHECK_WORDS = `every ${LATCH_RECHECK_INTERVAL_MS / 60_000} minutes`

/**
 * README rows: the prerequisites, one row per item;
 * then one row per section names. Values CSCB defines are imported;
 * agent-director's from `AD_VOCABULARY`. Each row is self-checked below: each
 * item cut from its passage is reported, and the rows Test line
 * names fail on the README with that item reverted.
 */
const README_NOTICE_ROWS: readonly DocRow[] = [
  // The prerequisites.
  [`prerequisites: Claude Code ${MIN_CLAUDE_CODE_VERSION} or later for the workers (MIN_CLAUDE_CODE_VERSION), CSCB's supported minimum and the fleet's version`, unitOf(USER_DOCS_NAME, PREREQUISITES_HEADING, '- [Claude Code]'), [
    `Claude Code ${MIN_CLAUDE_CODE_VERSION} or later for the workers`,
    ci('installed and authenticated'),
    ci("CSCB's supported minimum"),
    ci('the version the fleet runs'),
  ]],
  ['prerequisites: agent-director Codex Bots floor or later, installed system-wide', unitOf(USER_DOCS_NAME, PREREQUISITES_HEADING, '- [`agent-director`]'), [
    ci(`\`agent-director\` ${CODEX_BOTS_FLOOR_VERSION} or later`),
    ci('installed system-wide'),
    ci(`install agent-director ${INSTALL_PAIR_AD_VERSION} with this release`),
  ]],
  ['migration: historical Phase 1 is scoped away from the current pair and keeps its rollback', unitOf(RUNBOOK_DOC, SWITCH_OVER_HEADING, 'This retained runbook'), [
    ci('only for the historical Phase 1/markerless transition'),
    ci(`Its ${PHASE1_FLOOR_VERSION} installer and fresh-once instructions do not install the current release`),
    ci('eligible bridge Conversations are kept'), ci('rolled back together'),
    ci('follow Upgrading to per-Bot Agent Delivery'),
  ]],
  ['migration: every agent and long-running agent-director process stopped before either binary change and started again after it (HO C15; ADA question 9)', sectionOf(RUNBOOK_DOC, MIGRATION_HEADING), [
    ci(`every agent on the host, with every long-running agent-director process (${code('agent-director serve')} included), is stopped before either binary change and started again after it`),
    ci(`every agent on the host, with every long-running agent-director process (${code('agent-director serve')} included), is stopped before the previous binary is restored and started again after it`),
  ]],
  [`prerequisites: tmux ${vocab('tmuxMinimum')} or later, with remain-on-exit off (HO rev 17)`, unitOf(USER_DOCS_NAME, PREREQUISITES_HEADING, '- [tmux]'), [
    ci(`tmux ${vocab('tmuxMinimum')} or later, with ${vocab('remainOnExit')} off`),
  ]],
  ['prerequisites: agent-director depends on neither base-index nor pane-base-index (HO rev 17)', unitOf(USER_DOCS_NAME, PREREQUISITES_HEADING, '- [tmux]'), [
    ci(`agent-director does not depend on tmux's ${code(vocab('baseIndex'))} or ${code(vocab('paneBaseIndex'))}`),
  ]],

  // Migration, beside the runbooks.
  ["Migration: the find-missing job runs as the workers' user on the pinned tmux socket", sectionOf(RUNBOOK_DOC, /^#### .*Schedule the daily expire$/), [
    ci("as the workers' user in the tmux environment step 1 pinned"),
    ci('running both `agent-director find-missing` on a schedule'),
  ]],
  ["Migration: a host that follows the switch-over runbook runs a periodic sweep, which switch-over step 11 (linked) adds where the host has none; it runs as a cron entry, a systemd timer or a loop script, the runbook's sweep schedule", sectionOf(USER_DOCS_NAME, MIGRATION_HEADING), [
    ci('sweep is optional for CSCB recovery'),
    '[switch-over step 11](#step-11-schedule-the-daily-expire) schedules one where the host has none',
    ci("The host's sweep schedule can be a cron entry, systemd timer or loop script"),
  ]],

  // Destructive changes: the retired persona, no delete, checked kills.
  ['Destructive changes: a removed, renamed or destructively modified persona is retired, never resumed, and a re-add starts fresh', sectionOf(USER_DOCS_NAME, '## Destructive changes'), [
    ci("a retired persona's session is stopped and never resumed"),
    ci('a persona removed and added again with the same key, or renamed and then renamed back, always starts a new conversation'),
  ]],
  ["Destructive changes: CSCB never deletes a row and checks every kill; a removed persona's row is kept until expire", sectionOf(USER_DOCS_NAME, '## Destructive changes'), [
    ci('CSCB never deletes an agent-director row, and it checks the result of every kill it makes'),
    ci("a removed persona's row stays until agent-director's `expire` removes it, and is never resumed"),
  ]],

  // The latch.
  [`the *${troubleshootingNoticeTitle('CONFLICT_NOTICE_FIRST_LINE_HEAD')()}* entry: a CONFLICT and conflicting labels latch the persona`, viaSymptom(() => `*${troubleshootingNoticeTitle('CONFLICT_NOTICE_FIRST_LINE_HEAD')()}*`, HELD_CONFLICT_SKILL_HEADING), [
    ci('a session conflict'),
    ci("conflicting labels on the persona's own row"),
  ]],
  [`the *${troubleshootingNoticeTitle('CONFLICT_NOTICE_FIRST_LINE_HEAD')()}* entry: the re-check ${LATCH_RECHECK_WORDS}, how a hold ends, clear-latch, and "Operator actions" for a human only`, viaSymptom(() => `*${troubleshootingNoticeTitle('CONFLICT_NOTICE_FIRST_LINE_HEAD')()}*`, HELD_CONFLICT_SKILL_HEADING), [
    ci(`**The server's own check.** ${LATCH_RECHECK_WORDS}`),
    ci('**How a hold clears.**'),
    docLink(DEBUG_SKILL_FILE, DEBUG_SKILL_FILE, headingSlug(`Clearing a hold by hand: ${code(CLEAR_LATCH_COMMAND)}`)),
    vocab('operatorActions'),
    ci('for a human only'),
  ]],
  [`the *${troubleshootingNoticeTitle('UNUSABLE_NAME_NOTICE_HEAD')()}* entry: an unusable recorded name latches`, viaSymptom(() => `*${troubleshootingNoticeTitle('UNUSABLE_NAME_NOTICE_HEAD')()}*`, HELD_UNUSABLE_SKILL_HEADING), [
    ci("its recorded tmux session name can't be used"),
    vocab('operatorActions'),
  ]],
  [`the *${troubleshootingNoticeTitle('LAUNCH_START_NOTICE_HEAD')()}* entry: a pending row with no launch start latches`, viaSymptom(() => `*${troubleshootingNoticeTitle('LAUNCH_START_NOTICE_HEAD')()}*`, HELD_LAUNCH_START_SKILL_HEADING), [
    ci('reads pending but records no launch start'),
    vocab('operatorActions'),
  ]],

  // A pending launch and the stuck-launch post.
  ["\"A persona's instance is still starting\": a pending launch is never launched over, its retries check it after agent-director's grace period", viaSymptom("**A persona's instance is still starting**", LAUNCH_STUCK_SKILL_HEADING), [
    code('pending_grace_seconds'),
    ci("before agent-director's grace period (`pending_grace_seconds`) has passed since the launch's start, the persona's retries only read its state"),
    ci('never ends such a launch and never launches over it'),
    ci('a launch that is still starting never counts as a failure'),
  ]],
  [`the *${troubleshootingNoticeTitle('STUCK_LAUNCH_RELAUNCHING_HEAD')()}* or *${troubleshootingNoticeTitle('STUCK_LAUNCH_HELD_HEAD')()}* entry: the later of 5 minutes and pending_grace_seconds plus 60 s`, viaSymptom(() => `*${troubleshootingNoticeTitle('STUCK_LAUNCH_RELAUNCHING_HEAD')()}*`, LAUNCH_STUCK_SKILL_HEADING), [
    `*${troubleshootingNoticeTitle('STUCK_LAUNCH_HELD_HEAD')()}*`,
    ci(`the later of ${DIALOG_READY_TIMEOUT_MS / 60_000} minutes and agent-director's \`pending_grace_seconds\` plus ${AD_LAUNCH_BOUND_GRACE_ADDEND_SECONDS} s`),
  ]],

  // agent-director's timing settings.
  [`timing settings: the nine [${AD_TMUX_TABLE}] keys of ~/${AD_SETTINGS_RELATIVE_PATH}, read at start and every ${AD_VERSION_RECHECK_INTERVAL_MS / 1000} s with agent-director's rule; agent-director's answers decide`, sectionOf(USER_DOCS_NAME, TIMING_SETTINGS_HEADING), [
    code(`[${AD_TMUX_TABLE}]`),
    code(`~/${AD_SETTINGS_RELATIVE_PATH}`),
    ...AD_TMUX_KEYS.map(code),
    ci(`when it starts and every ${AD_VERSION_RECHECK_INTERVAL_MS / 1000} s after that`),
    ci("a missing file, a missing key or `0` means agent-director's default"),
    ci("agent-director's own answers always decide"),
  ]],
  ['timing settings: each key\'s default as src/ad-settings.ts holds it', sectionOf(USER_DOCS_NAME, TIMING_SETTINGS_HEADING), AD_TMUX_KEYS.map((key) => `| ${code(key)} | ${code(String(DEFAULT_AD_SETTINGS.tmux[key]))} |`)],

  // The ad-config-malformed outage.
  [`the *${troubleshootingNoticeTitle("ONSET_TEMPLATES['ad-config-malformed']")()}* entry (${PERSONA_EPISODE_KIND_AD_CONFIG_MALFORMED}): CSCB acts on nothing and retries`, viaSymptom(() => `*${troubleshootingNoticeTitle("ONSET_TEMPLATES['ad-config-malformed']")()}*`, AD_REFUSES_SKILL_HEADING), [
    code(`~/${AD_SETTINGS_RELATIVE_PATH}`),
    ci('Nothing is killed, deleted or relaunched because of it'),
    ci("the persona's retries start with the `config` cause"),
  ]],

  // The call timeout, under "Configuration".
  [`Server-wide settings: agent_director_call_timeout_ms, default ${DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS}, range [${MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS}, ${MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS}]`, (readme) => readme.split('\n').find((line) => line.startsWith(`| ${code('agent_director_call_timeout_ms')} |`)) ?? '', [
    `| number | ${code(String(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS))} |`,
    `[${MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS}, ${underscored(MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS)}]`,
    docLink(SERVER_SETTINGS_DOC, AGENT_DIRECTOR_DOC, headingSlug(CALL_TIMEOUT_SIZING_HEADING.replace(/^#+ /, ''))),
  ]],

  // The fresh system prompt switch, under "Configuration".
  ['Server-wide settings: fresh_system_prompt, a boolean defaulting to true, the flag pair, the next-start rule, the Claude Code version and the new-conversation note', (readme) => readme.split('\n').find((line) => line.startsWith(`| ${code('fresh_system_prompt')} |`)) ?? '', [
    `| boolean | ${code('true')} |`,
    code('--system-prompt-snapshot off'),
    ci('takes effect at the next server start'),
    MIN_CLAUDE_CODE_VERSION,
    ci('a change reaches a bot only when it next starts a new conversation'),
  ]],
  [`call timeout: its default ${DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS}, its range, and the need: the largest ceiling CSCB calls plus the ${AD_CALL_TIMEOUT_NEED_MARGIN_MS / 1000n} s margin`, sectionOf(USER_DOCS_NAME, CALL_TIMEOUT_SIZING_HEADING), [
    `${code('agent_director_call_timeout_ms')} (default ${code(String(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS))}, an integer in ${code(`[${MIN_AGENT_DIRECTOR_CALL_TIMEOUT_MS}, ${underscored(MAX_AGENT_DIRECTOR_CALL_TIMEOUT_MS)}]`)}`,
    ci('the largest ceiling among the agent-director verbs CSCB calls'),
    ci(`plus a ${AD_CALL_TIMEOUT_NEED_MARGIN_MS / 1000n} s margin (${AD_CALL_TIMEOUT_NEED_MARGIN_MS} ms`),
  ]],
  ['call timeout: the ceilings\' formulas, one table row per ceiling CSCB calls (ADSRD)', sectionOf(USER_DOCS_NAME, CALL_TIMEOUT_SIZING_HEADING),
    CSCB_CEILINGS.map((name) => `| ${vocab(`ceiling ${name}`)} |`)],
  ['call timeout: the startup warning points to the debug remedy and changes no value', sectionOf(USER_DOCS_NAME, CALL_TIMEOUT_SIZING_HEADING), [
    code('server.log'), ci('The server still starts and no value changes'),
    '(../skills/debug-slack-channel-bots/SKILL.md#the-call-timeout)',
  ]],

  // clear-latch under "CLI Reference".
  [`clear-latch: it reaches the server at ${CLEAR_LATCH_DIAL_HOST}, so bind is ${CLEAR_LATCH_DIAL_HOST} or ${ALL_INTERFACES_BIND}`, sectionOf(USER_DOCS_NAME, CLEAR_LATCH_CLI_HEADING), [
    `It reaches the server at ${code(CLEAR_LATCH_DIAL_HOST)}`,
    `${code(CLEAR_LATCH_DIAL_HOST)} (the default) or ${code(ALL_INTERFACES_BIND)}`,
  ]],
  ['clear-latch: on any other bind, a hold ends only by the re-check, the teardown or a server restart, which drops every hold', sectionOf(USER_DOCS_NAME, CLEAR_LATCH_CLI_HEADING), [
    ci(`a hold ends only by the server's own check ${LATCH_RECHECK_WORDS}`),
    ci("by the persona's teardown"),
    ci('or by a server restart, which drops every hold'),
  ]],

  // The retry timer.
  ['"A persona is retried after agent-director refuses it": the retry timer\'s schedule, whatever session_restart_delay and health_check_interval are, never toward the restart limit', viaSymptom('**A persona is retried after agent-director refuses it**', AD_REFUSES_SKILL_HEADING), [
    ci(`${UNAVAILABLE_RETRY_BASE_S} s after the refusal`),
    ci(`then every ${UNAVAILABLE_RETRY_CEILING_S} s`),
    ci('whatever `session_restart_delay` and `health_check_interval` are, `0` included'),
    ci("the server doesn't count that against the persona's restart limit"),
  ]],

  // The files and the PID file.
  [`Files beside the config file: ${RETIRED_KEYS_FILE_NAME}`, sectionOf(USER_DOCS_NAME, '## Files beside the config file'), [`| ${code(RETIRED_KEYS_FILE_NAME)} | The retired-key record`]],
  [`PID file: ${SERVER_PORT_FILE_NAME}`, sectionOf(USER_DOCS_NAME, '## PID file'), [ci(`${code(`STATE_DIR/${SERVER_PORT_FILE_NAME}`)} records the server's process ID and the port it actually listens on`)]],

  // The permission wedge.
  ['the permission-wedge entry names agent-director read-pane and kill, the kill with its result checked and nothing deleted or respawned, for a human only', (readme) => troubleshootingEntry(readme, '**Bot appears dead / posts a "blocked on a native permission prompt" warning**'), [
    code('agent-director read-pane --instance-id <id>'),
    `${code('agent-director kill --instance-id <id>')} and check the result; on an error, don't delete or respawn`,
    vocab('operatorActions'),
    ci('for a human only'),
  ]],

  // The *Still not answering* read-only check .
  [`the *${troubleshootingNoticeTitle('tmuxUnresponsiveAlertText')()}* check: the one-line read-pane through agent-director, its caveats in the debugging skill`, viaSymptom(() => `*${troubleshootingNoticeTitle('tmuxUnresponsiveOnsetText')()}*`, NOT_ANSWERING_SKILL_HEADING), [
    `agent-director read-pane --instance-id ${PERSONA_INSTANCE_ID_PREFIX}<key> --n-lines 1`,
    docLink(DEBUG_SKILL_FILE, DEBUG_SKILL_FILE, headingSlug('Listing instances')),
    ci("ownership comes from agent-director's row"),
    ci('so never act on a session because of it'),
  ]],
]

/** The element of the one `README_NOTICE_ROWS` row that starts with `prefix`; throws unless exactly one does. */
function readmeRow(prefix: string): string {
  const rows = README_NOTICE_ROWS.filter(([element]) => element.startsWith(prefix))
  if (rows.length !== 1) throw new Error(`${rows.length} README_NOTICE_ROWS rows start with "${prefix}", expected 1`)
  return rows[0][0]
}

/** The README rows Test line names, each with an edit reverting one of its items, and the row it must fail. */
const README_REVERTS: readonly [row: string, how: string, edit: (readme: string) => string][] = [
  [readmeRow('prerequisites: Claude Code'), `the Claude Code line without ${MIN_CLAUDE_CODE_VERSION} (line)`, (readme) =>
    readme.replace(/^- \[Claude Code\]\(([^)]+)\) [^\n]*$/m, '- [Claude Code]($1) installed and authenticated')],
  [readmeRow('prerequisites: Claude Code'), 'an older Claude Code version', (readme) =>
    readme.replace(`) ${MIN_CLAUDE_CODE_VERSION} or later for the workers`, `) ${HISTORICAL_VERSIONS.execFormHooksClaudeCode} or later for the workers`)],
  [readmeRow('migration: every agent'), 'the C15 sentence dropped', (readme) => readme.replace(/^- Every agent on the host, with every long-running agent-director process [^\n]*?before either binary change and started again after it\./m, '')],
  [readmeRow('prerequisites: tmux'), 'the tmux line dropped', (readme) => readme.replace(/^- \[tmux\][^\n]*\n/m, '')],
  ...[
    [CLEAR_LATCH_DIAL_HOST, code(ALL_INTERFACES_BIND)],
    [ALL_INTERFACES_BIND, `${code(CLEAR_LATCH_DIAL_HOST)} (the default)`],
  ].map(([bind, left]): [string, string, (readme: string) => string] => [
    readmeRow('clear-latch: it reaches'),
    `the bind value ${bind} dropped`,
    (readme) => readme.replace(`must be ${code(CLEAR_LATCH_DIAL_HOST)} (the default) or ${code(ALL_INTERFACES_BIND)}`, `must be ${left}`),
  ]),
  [readmeRow('clear-latch: on any other bind'), 'the restart fallback dropped', (readme) =>
    readme.replace(', or by a server restart, which drops every hold.', '.')],
  [readmeRow('Server-wide settings: agent_director_call_timeout_ms'), 'another default', (readme) =>
    readme.replace(`| ${code('agent_director_call_timeout_ms')} | number | ${code(String(DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS))} |`, `| ${code('agent_director_call_timeout_ms')} | number | ${code('30000')} |`)],
  [readmeRow('call timeout: its default'), 'the margin dropped', (readme) =>
    readme.replace(/, plus a \d+ s margin \([^)]*\)/, '')],
  [readmeRow("call timeout: the ceilings' formulas"), `${CSCB_CEILINGS[0]}'s formula changed`, (readme) =>
    readme.replace(`| ${vocab(`ceiling ${CSCB_CEILINGS[0]}`)} |`, '| 2Q + 2A |')],
]

/** The classes (`startup-errors.log`), each as `src/` exports it; README "Startup errors" lists each, and the debugging skill describes each. */
const STARTUP_ERROR_CLASSES: readonly string[] = [
  AD_BELOW_AGENT_DELIVERY_FLOOR,
  AD_BELOW_PHASE1_FLOOR,
  PERSONA_KILL_FAILED_LABEL,
  PERSONA_KILL_SURVIVOR_LABEL,
  PERSONA_TEARDOWN_NOTICE_LABEL,
  PERSONA_UNCLASSIFIED_ERROR_LABEL,
  CLI_TEARDOWN_FAILED_LABEL,
  CLEAN_RESTART_NOT_RESTARTED_LABEL,
  RETIRED_KEYS_UNREADABLE_LABEL,
]

/** Whether README "Startup errors" has a list item opening with `label` as a code span, alone or among other labels (`- \`a\` and \`b\` — …`). */
function readmeListsClass(readme: string, label: string): boolean {
  const section = requiredSection(readme, SKILL_STARTUP_ERRORS_HEADING, REFERENCE_NAME)
  return new RegExp(`^\\s*- (?:\`[^\`]+\`(?:,| and| or)\\s+)*\`${escapeRegExp(label)}\``, 'm').test(section)
}

/** The debugging skill's section on a persona the two CLI teardown commands could not stop, its heading built from their names in src/cli-teardown.ts. */
const CLI_TEARDOWN_SECTION_HEADING = `## ${code(CLI_COMMAND_STOP_BOTS)} or ${code(CLI_COMMAND_CLEAN_RESTART)} could not stop a persona`

/** The debugging skill's section describing each class (file-local; an entry per class with its cause and fix). */
const DEBUG_SKILL_CLASS_SECTIONS: Readonly<Record<string, HeadingMatch>> = {
  [AD_BELOW_AGENT_DELIVERY_FLOOR]: classHeading(AD_BELOW_AGENT_DELIVERY_FLOOR),
  [AD_BELOW_PHASE1_FLOOR]: classHeading(AD_BELOW_PHASE1_FLOOR),
  [PERSONA_KILL_FAILED_LABEL]: '## A persona posts a Kill failed or Process outlived kill notice',
  [PERSONA_KILL_SURVIVOR_LABEL]: '## A persona posts a Kill failed or Process outlived kill notice',
  [PERSONA_TEARDOWN_NOTICE_LABEL]: '## A persona was added or removed by a confirmed change',
  [PERSONA_UNCLASSIFIED_ERROR_LABEL]: '## agent-director refuses a persona: it is retried on its own',
  [CLI_TEARDOWN_FAILED_LABEL]: CLI_TEARDOWN_SECTION_HEADING,
  [CLEAN_RESTART_NOT_RESTARTED_LABEL]: CLI_TEARDOWN_SECTION_HEADING,
  [RETIRED_KEYS_UNREADABLE_LABEL]: "### The retired-key record can't be read or is invalid",
}

/**
 * Whether the debugging skill's section for `label` (`DEBUG_SKILL_CLASS_SECTIONS`),
 * its heading included, names the class: as a code span, or as a
 * `startup-errors.log` entry's `[label]`. False when the section is missing.
 */
function debugClassSectionNames(skill: string, label: string): boolean {
  const heading = DEBUG_SKILL_CLASS_SECTIONS[label]
  const range = heading === undefined ? undefined : sectionRange(skill, heading)
  if (range === undefined) return false
  const text = flat(skill.split('\n').slice(range.start, range.end).join('\n'))
  return text.includes(code(label)) || text.includes(`[${label}]`)
}

/** The refusal entries' old ending, which the "Arrived here from a startup refusal?" block replaced (-gate note). */
const START_AGAIN = ci('start the server again')

/**
 * A refusal's problems: its line in the skill's startup-error list links its
 * `###` entry, and the entry names the refusal block by a link that resolves
 * and step 10 by its link, and says no "start the server again".
 */
function readmeRefusalItemProblems(label: string, readme: string): string[] {
  if (label === AD_BELOW_AGENT_DELIVERY_FLOOR) return agentDeliveryEntryProblems(readme)
  const line = readmeLabelItem(SKILL_STARTUP_ERRORS_HEADING, label, readme)
  const item = flat(requiredSection(readme, classHeading(label), REFERENCE_NAME))
  const entryLink = `(#${headingSlug(code(label))})`
  const carrier = readRunbookCarrier(USER_DOCS_NAME, readme, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)
  return [
    ...lacking(item, [`["${REFUSAL_BLOCK_HEADING}"]${docLink(DEBUG_SKILL_FILE, RUNBOOK_DOC, headingSlug(REFUSAL_BLOCK_HEADING))}`, docLink(DEBUG_SKILL_FILE, RUNBOOK_DOC, carrier.stepAnchors[9])]),
    ...(START_AGAIN.test(item) ? [`says "start the server again": ${item}`] : []),
    ...(line.includes(entryLink) ? [] : [`its startup-error line does not link ${entryLink}`]),
    ...(headingAt(readme, headingSlug(REFUSAL_BLOCK_HEADING))?.title === REFUSAL_BLOCK_HEADING ? [] : [`no heading "${REFUSAL_BLOCK_HEADING}" for the link`]),
  ]
}

/** New floor remedies point to the joint install section; Phase 1 keeps its frozen runbook. */
function agentDeliveryEntryProblems(text: string): string[] {
  const range = sectionRange(text, classHeading(AD_BELOW_AGENT_DELIVERY_FLOOR))
  if (!range) return ['missing Agent Delivery refusal entry']
  const entry = flat(text.split('\n').slice(range.start, range.end).join('\n'))
  const line = readmeLabelItem(SKILL_STARTUP_ERRORS_HEADING, AD_BELOW_AGENT_DELIVERY_FLOOR, text)
  const link = docLink(DEBUG_SKILL_FILE, AGENT_DELIVERY_RUNBOOK_DOC, headingSlug(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE))
  return [
    ...lacking(entry, [AGENT_DELIVERY_REQUIRED_PHRASE, AGENT_DELIVERY_INSTALL_INSTRUCTION, link, ci('runtime stop'), `(#${headingSlug(DEBUG_SKILL_RUNTIME_STOP_SECTION_TITLE)})`, ci('no Bot')]),
    ...AGENT_DELIVERY_DOC_REFERENCES.flatMap(reference => entry.split(reference).length === 2 ? [] : [`expected exactly one joint install reference: ${reference}`]),
    ...(line.includes(`(#${headingSlug(code(AD_BELOW_AGENT_DELIVERY_FLOOR))})`) ? [] : ['missing refusal-entry link']),
    ...upgradeFormsIn(withoutAgentDeliveryDocReferences(entry)),
    ...(START_AGAIN.test(entry) ? ['says "start the server again"'] : []),
  ]
}

describe('Agent Delivery refusal documentation audit controls (Main Agent rulings 1 and 2)', () => {
  const link = AGENT_DELIVERY_DOC_LINK
  const entry = [
    SKILL_STARTUP_ERRORS_HEADING,
    `- ${code(AD_BELOW_AGENT_DELIVERY_FLOOR)} — [details](#${headingSlug(code(AD_BELOW_AGENT_DELIVERY_FLOOR))})`,
    `## ${REFUSAL_SECTION_TITLE}`,
    `### ${code(AD_BELOW_AGENT_DELIVERY_FLOOR)}`,
    `${AGENT_DELIVERY_REQUIRED_PHRASE}. ${AGENT_DELIVERY_INSTALL_INSTRUCTION}`,
    `${link}. A startup launches no Bot. For a runtime stop, see [runtime](#${headingSlug(DEBUG_SKILL_RUNTIME_STOP_SECTION_TITLE)}).`,
    RUNTIME_STOP_HEADING, 'The older Phase 1 remedy.',
  ].join('\n')

  test('only the new class entry permits the exact named-section span, exactly once', () => {
    expect(agentDeliveryEntryProblems(entry)).toEqual([])
    expect(upgradeFormsIn(refusalSectionForUpgradeForms(entry))).toEqual([])
    const elsewhere = entry.replace(RUNTIME_STOP_HEADING, `### ${code(AD_BELOW_PHASE1_FLOOR)}\nSee ${AGENT_DELIVERY_RUNBOOK_SPAN}.\n${RUNTIME_STOP_HEADING}`)
    expect(upgradeFormsIn(refusalSectionForUpgradeForms(elsewhere))).toContain('upgrade wording')
  })

  test.each([
    ['new class entry', () => requiredSection(operatorText(DEBUG_SKILL_FILE), classHeading(AD_BELOW_AGENT_DELIVERY_FLOOR), DEBUG_SKILL_FILE)],
    ['runtime subsection quoting the new message', () => runtimeStopSection(operatorText(DEBUG_SKILL_FILE))],
  ] as const)('%s: both exact reference forms occur once, so neither allowance is stale', (_name, read) => {
    for (const reference of AGENT_DELIVERY_DOC_REFERENCES) expect(flat(read()).split(reference)).toHaveLength(2)
  })

  test('the exact Markdown link moved into an older class entry stays forbidden', () => {
    const moved = entry.replace(link, '').replace(RUNTIME_STOP_HEADING, `### ${code(AD_BELOW_PHASE1_FLOOR)}\n${link}\n${RUNTIME_STOP_HEADING}`)
    expect(agentDeliveryEntryProblems(moved)).not.toEqual([])
    expect(upgradeFormsIn(refusalSectionForUpgradeForms(moved))).toContain('upgrade wording')
  })

  test.each([
    ['advice outside the references', (text: string) => `${text} Upgrade agent-director and retry.`],
    ['a changed link label', (text: string) => text.replace(link, link.replace(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE, AGENT_DELIVERY_RUNBOOK_SECTION_TITLE.replace(/\S+$/, 'Changed')))],
    ['a changed link anchor', (text: string) => text.replace(link, link.replace(headingSlug(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE), headingSlug(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE).replace(/[^-]+$/, 'changed')))],
  ] as const)('runtime subsection: %s remains forbidden', (_name, mutate) => {
    const runtime = runtimeStopSection(operatorText(DEBUG_SKILL_FILE))
    const edited = mutate(runtime)
    expect(edited).not.toBe(runtime)
    const skill = `## ${REFUSAL_SECTION_TITLE}\n${RUNTIME_STOP_HEADING}\n${edited}`
    expect(runtimeStopProblems(skill)).toContain('upgrade wording')
  })

  test.each([
    ['missing class', (text: string) => text.replace(`### ${code(AD_BELOW_AGENT_DELIVERY_FLOOR)}`, '### Other')],
    ['missing section link', (text: string) => text.replace(link, '')],
    ['one word changed in the span', (text: string) => text.replace('per-Bot', 'per-Agent')],
    ['upgrade advice outside the span', (text: string) => text.replace(RUNTIME_STOP_HEADING, `Upgrade agent-director and retry.\n${RUNTIME_STOP_HEADING}`)],
    ['duplicate span', (text: string) => text.replace(RUNTIME_STOP_HEADING, `${AGENT_DELIVERY_RUNBOOK_SPAN}.\n${RUNTIME_STOP_HEADING}`)],
    ['one word changed in the link label', (text: string) => text.replace(link, link.replace(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE, AGENT_DELIVERY_RUNBOOK_SECTION_TITLE.replace(/\S+$/, 'Changed')))],
    ['one word changed in the link anchor', (text: string) => text.replace(link, link.replace(headingSlug(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE), headingSlug(AGENT_DELIVERY_RUNBOOK_SECTION_TITLE).replace(/[^-]+$/, 'changed')))],
    ['duplicate Markdown reference', (text: string) => text.replace(link, link + link)],
  ] as const)('%s is rejected', (_name, mutate) => {
    const edited = mutate(entry)
    expect(edited).not.toBe(entry)
    expect(agentDeliveryEntryProblems(edited)).not.toEqual([])
  })
})

/** README "Startup errors"' paragraph on a stop by the runtime re-check: its one unit opening "**Found while the server was running.**". */
function readmeRuntimeParagraph(readme: string): string {
  const units = textUnits(requiredSection(readme, SKILL_STARTUP_ERRORS_HEADING, REFERENCE_NAME)).filter((unit) => unit.startsWith(`**${RUNTIME_STOP_HEADING.slice('### '.length)}.**`))
  if (units.length !== 1) throw new Error(`${REFERENCE_NAME} "${SKILL_STARTUP_ERRORS_HEADING}": ${units.length} units open with the runtime-stop lead, expected 1`)
  return units[0]
}

/** The README runtime paragraph's problems: it links the debugging skill's runtime-stop section, which resolves inside the refusal section, says it is not a switch-over case, and no "start the server again". */
function readmeRuntimeParagraphProblems(readme: string, skill: string = operatorText(DEBUG_SKILL_FILE)): string[] {
  const paragraph = readmeRuntimeParagraph(readme)
  const anchor = headingSlug(RUNTIME_STOP_HEADING.slice('### '.length))
  // The paragraph sits in the debugging skill, so its link to the skill's own section is a same-file link.
  const linked = markdownLinks(paragraph).filter((link) => link.path === '' && link.anchor === anchor)
  const index = headingAnchors(skill).indexOf(anchor)
  const parent = sectionRange(skill, `## ${REFUSAL_SECTION_TITLE}`)
  const line = index < 0 ? -1 : headings(skill)[index].line
  return [
    ...(linked.length === 1 ? [] : [`${linked.length} links to ${DEBUG_SKILL_FILE}#${anchor}, expected 1`]),
    ...(parent !== undefined && line > parent.start && line < parent.end ? [] : [`${DEBUG_SKILL_FILE}#${anchor} resolves to no heading inside "## ${REFUSAL_SECTION_TITLE}"`]),
    ...lacking(paragraph, [ci('not a switch-over case')]),
    ...(START_AGAIN.test(paragraph) ? ['says "start the server again"'] : []),
  ]
}

/** The debugging skill's runtime-stop section, flattened (`RUNTIME_STOP_HEADING`, under the refusal section). */
function runtimeStopSection(skill: string): string {
  return flat(requiredSection(requiredSection(skill, `## ${REFUSAL_SECTION_TITLE}`, DEBUG_SKILL_FILE), RUNTIME_STOP_HEADING, `${DEBUG_SKILL_FILE}, under "## ${REFUSAL_SECTION_TITLE}",`))
}

/**
 * runtime-stop remedy (its Test line; design A3), one row per
 * element, each found in the debugging skill's `RUNTIME_STOP_HEADING` section.
 */
const RUNTIME_STOP_REMEDY_ROWS: readonly [element: string, required: readonly (string | RegExp)[]][] = [
  ['the binary the server finds is not the one the running server started with', [ci('the agent-director binary the server finds is not the one the running server started with')]],
  ['the lookup order: the home binary first, then the first agent-director on PATH', [`${code(vocab('homeBinary'))} first, then the first ${code('agent-director')} on ${code('PATH')}`]],
  ["`<path> version` on the binary path the startup-errors entry names, as the workers' user in the bot server's launcher environment", [
    ci('take the binary path the startup-errors entry names'),
    code('<path> version'),
    ci("as the workers' user in the bot server's launcher environment"),
  ]],
  ['compatible binary for older Phase 1/client-minimum classes, with every agent and long-running process stopped around the change', [
    ci('For the older Phase 1/client-minimum classes, restore a compatible binary or roll back'),
    ci(`The serving binary must also meet this release's ${AGENT_DELIVERY_FLOOR_VERSION} Agent Delivery floor`),
    ci('To restore the compatible agent-director binary the server finds'),
    ci(`every agent on the host and every long-running agent-director process (${code('agent-director serve')} included) is stopped before that binary change and started again after it`),
  ]],
  [`CSCB's own bots stopped by a human through "Operator actions" item ${vocab('stoppingSetItem')}, no command named (HO rev 27; hatch A3)`, [
    ci("CSCB's own bots, which the stop left running, are stopped by a human"),
    vocab('stoppingSetItem'),
    `${vocab('operatorActions')} section of agent-director's README`,
    ci('names no command for it'),
  ]],
  ['once the server finds a binary meeting all three floors, CSCB is started', [ci('once the server finds a binary meeting all three CSCB floors, start CSCB')]],
  [`or the rollback runbook, "${ROLLBACK_RUNBOOK_SECTION_TITLE}", which starts the previous CSCB`, [
    `["${ROLLBACK_RUNBOOK_SECTION_TITLE}"](../../${RUNBOOK_DOC}#${headingSlug(ROLLBACK_RUNBOOK_SECTION_TITLE)})`,
    ci('which starts the previous CSCB'),
  ]],
  ['the old CSCB is never reinstalled onto the migrated store', [ci("installing agent-director Phase 1 migrated agent-director's store, so never reinstall the old CSCB onto it")]],
  ["at rollback step 4's restart, an agent that could not be stopped still runs: nothing put back, no rollback rerun, the new CSCB stopped until agent-director has dealt with it, then this remedy", [
    ci(`the restart in step 4 of "${ROLLBACK_RUNBOOK_SECTION_TITLE}"`),
    ci('an agent that could not be stopped still runs, so put nothing back'),
    ci("don't follow the rollback runbook again"),
    ci('the new CSCB stays stopped until agent-director has dealt with that agent'),
    ci('then this remedy applies'),
  ]],
  ['a bot or this skill never changes the agent-director install, and never starts the server without the operator\'s say-so', [
    ci('a bot or this skill never changes the agent-director install itself'),
  ]],
]

/** The forms the runtime-stop remedy must not carry (hatch A3): a `command -v agent-director`; `UPGRADE_FORMS` apply through ruling C-1's span list. */
const COMMAND_V = /\bcommand -v agent-director\b/

/** The runtime-stop remedy's problems: its rows' missing items, a `command -v agent-director`, and the upgrade forms once ruling C-1's span is removed. */
function runtimeStopProblems(skill: string): string[] {
  const text = runtimeStopSection(skill)
  return [
    ...RUNTIME_STOP_REMEDY_ROWS.flatMap(([element, required]) => lacking(text, required).map((item) => `${element}: ${item}`)),
    ...(COMMAND_V.test(text) ? ['names `command -v agent-director`'] : []),
    ...upgradeFormsIn(withoutCodexRuntimeAdvice(withoutAgentDeliveryDocReferences(withoutAllowedSpan(text, RUNTIME_STOP_REMEDY)))),
  ]
}

/** The debugging skill's refusal entries' Fix lines (the -gate note): the refusal block by title, step 10, no "start the server again". */
function debugRefusalEntryProblems(label: string, skill: string): string[] {
  if (label === AD_BELOW_AGENT_DELIVERY_FLOOR) return agentDeliveryEntryProblems(skill)
  const entry = flat(requiredSection(skill, classHeading(label), DEBUG_SKILL_FILE))
  return [
    ...lacking(entry, [`the block "${flat(REFUSAL_BLOCK_HEADING)}" of the ${RUNBOOK_DOC} section "${PHASE1_RUNBOOK_SECTION_TITLE}"`, ci("the runbook's step 10 starts the new server")]),
    ...(START_AGAIN.test(entry) ? [`says "start the server again": ${entry}`] : []),
  ]
}

/** The one-line `read-pane` check gives the debugging skill, as its fenced block holds it. */
const READ_PANE_CHECK = `agent-director read-pane --instance-id ${PERSONA_INSTANCE_ID_PREFIX}<key> --n-lines 1`

/**
 * debugging-skill rows, one per section it names: each
 * passage and its items; titles rendered from `src/`, labels imported.
 */
const DEBUG_SKILL_NOTICE_ROWS: readonly DocRow[] = [
  ['call timeout: the exact startup warning remains in the debug log catalogue', sectionOf(DEBUG_SKILL_FILE, '## Other lines you may see'), [
    callTimeoutWarningTemplate(),
  ]],
  ['pending prompt changes distinguish earlier conversations on own and inherited lines', sectionOf(DEBUG_SKILL_FILE, '### Pending changes'), [
    () => nextLaunchClause('append_system_prompt_file', 'own'),
    () => nextLaunchClause('system_prompt_mode', 'top-level'),
    () => nextLaunchClause('append_system_prompt_file', 'top-level', true),
  ]],
  ['retired persona: a removed persona\'s row is kept until expire and never resumed', sectionOf(DEBUG_SKILL_FILE, '## A persona was added or removed by a confirmed change'), [
    ci("its agent-director row is kept until agent-director's `expire` removes it"),
    ci('which is never resumed'),
  ]],
  ['retired persona: a key added again or renamed back starts a new conversation, the old one never resumed', sectionOf(DEBUG_SKILL_FILE, '### Added again or renamed back'), [
    code(RETIRED_KEYS_FILE_NAME),
    ci('starts a new conversation on the same instance'),
    ci('the old conversation is never resumed'),
  ]],
  ["no delete: a server start's clean-up never deletes a row; the teardown table keeps the row", sectionOf(DEBUG_SKILL_FILE, '## Listing instances'), [
    ci("a server start's clean-up never deletes it"),
    ci('the row is kept'),
  ]],
  [`latch: the hold's cases (case=…), the conflicting-labels note (${LATCHING_LIVENESS_NOTE}), the re-check ${LATCH_RECHECK_WORDS}, and "Operator actions" for a human only`, sectionOf(DEBUG_SKILL_FILE, '## A persona posts a Held: tmux session conflict notice'), [
    code(LATCHING_LIVENESS_NOTE),
    ci(LATCH_RECHECK_WORDS),
    vocab('operatorActions'),
    ci('for a human only'),
  ]],
  [`clear-latch: it reaches the server at ${CLEAR_LATCH_DIAL_HOST}, so bind is ${CLEAR_LATCH_DIAL_HOST} or ${ALL_INTERFACES_BIND}; otherwise the re-check, the teardown or a restart`, sectionOf(DEBUG_SKILL_FILE, '## Clearing a hold by hand: `clear-latch`'), [
    `${code(CLEAR_LATCH_DIAL_HOST)} (the default) or ${code(ALL_INTERFACES_BIND)}`,
    ci("a hold ends only by the server's own check"),
    ci("by the persona's teardown"),
    ci('or by a server restart, which drops every hold'),
  ]],
  ['Constraints: clear-latch runs only on the operator\'s say-so, never by a bot', sectionOf(DEBUG_SKILL_FILE, '## Constraints'), [
    ci(`NEVER run ${code(CLEAR_LATCH_COMMAND)} without the operator's explicit say-so`),
    ci('never tell a persona, or any bot, to run it'),
  ]],
  // The section is found by both titles in its heading; its items are read in its body only, so the heading's "Launch stuck" never answers for `launch`.
  [`stuck launch: the *${troubleshootingNoticeTitle('STUCK_LAUNCH_RELAUNCHING_HEAD')()}* and *${troubleshootingNoticeTitle('STUCK_LAUNCH_HELD_HEAD')()}* post`, (skill) =>
    sectionOf(DEBUG_SKILL_FILE, `## A persona posts a ${troubleshootingNoticeTitle('STUCK_LAUNCH_RELAUNCHING_HEAD')()} or ${troubleshootingNoticeTitle('STUCK_LAUNCH_HELD_HEAD')()} notice`)(skill), [code('pending'), ci('launch')]],
  [`timing settings: the [${AD_TMUX_TABLE}] table of ~/${AD_SETTINGS_RELATIVE_PATH}, read at start and every ${AD_VERSION_RECHECK_INTERVAL_MS / 1000} s`, sectionOf(DEBUG_SKILL_FILE, "## agent-director's timing settings"), [
    code(`[${AD_TMUX_TABLE}]`),
    code(`~/${AD_SETTINGS_RELATIVE_PATH}`),
    ci(`every ${AD_VERSION_RECHECK_INTERVAL_MS / 1000} s`),
  ]],
  [`the ${PERSONA_EPISODE_KIND_AD_CONFIG_MALFORMED} outage: *${troubleshootingNoticeTitle("ONSET_TEMPLATES['ad-config-malformed']")()}*`, sectionOf(DEBUG_SKILL_FILE, '## agent-director refuses a persona: it is retried on its own'), [
    `**${troubleshootingNoticeTitle("ONSET_TEMPLATES['ad-config-malformed']")()}**`,
    code(PERSONA_EPISODE_KIND_AD_CONFIG_MALFORMED),
  ]],
  [`precheck: ${CLI_COMMAND_STOP_BOTS} and ${CLI_COMMAND_CLEAN_RESTART} check agent-director first; a failed check stops nothing and exits 1`, sectionOf(DEBUG_SKILL_FILE, '## A precheck failed: nothing was stopped'), [
    ci('check agent-director before they stop anything'),
    ci('when the check fails, the command stops nothing and exits 1'),
    `<command>: precheck failed for persona "<name>" (key=<key>), session "${PERSONA_TMUX_SESSION_PREFIX}<key>": <CLASS>: <description>`,
  ]],
  ['old binary: the two CLI commands on a binary below the floor or the client\'s minimum', sectionOf(DEBUG_SKILL_FILE, '### The two CLI commands on an old binary'), [
    code(AD_BELOW_PHASE1_FLOOR),
    code(AD_SYSTEM_INSTALL_TOO_OLD),
    PHASE1_RUNBOOK_SECTION_TITLE,
  ]],
  [`CLI teardown: ${CLI_TEARDOWN_FAILED_LABEL} and ${CLEAN_RESTART_NOT_RESTARTED_LABEL}`, sectionOf(DEBUG_SKILL_FILE, CLI_TEARDOWN_SECTION_HEADING), [
    code(CLI_TEARDOWN_FAILED_LABEL),
    code(CLEAN_RESTART_NOT_RESTARTED_LABEL),
  ]],
  [`the refusal section points to the runbook's "${REFUSAL_BLOCK_HEADING}" block by a link`, sectionOf(DEBUG_SKILL_FILE, `## ${REFUSAL_SECTION_TITLE}`), [
    `["${REFUSAL_BLOCK_HEADING}"](../../${RUNBOOK_DOC}#${headingSlug(REFUSAL_BLOCK_HEADING)})`,
    ci('never starts the server on its own after a refusal'),
  ]],
  [`the install check's below-floor notes distinguish the Phase 1 runbook and Agent Delivery release`, (skill) =>
    textUnits(skill).filter((unit) => /\binstall[- ]check\b/i.test(unit) && /\bnote\b/i.test(unit)).join(' '), [
    /\binstall[- ]check\b/i,
    /\bnote\b/i,
    PHASE1_RUNBOOK_SECTION_TITLE,
    code(AD_BELOW_AGENT_DELIVERY_FLOOR),
    ci(AGENT_DELIVERY_FLOOR_VERSION),
  ]],
  [`the ${troubleshootingNoticeTitle('tmuxUnresponsiveOnsetText')()} check: the one-line read-pane, with its caveats under "Listing instances"`, sectionOf(DEBUG_SKILL_FILE, '## A persona posts a Not answering notice'), [
    READ_PANE_CHECK,
    `(#${headingSlug('Listing instances')})`,
  ]],
]

/** The debugging skill's "Listing instances" read-pane check's problems (the note): the fenced command, both caveats and the pointer. */
function readPaneCheckProblems(skill: string): string[] {
  const raw = requiredSection(skill, '## Listing instances', DEBUG_SKILL_FILE)
  const text = flat(raw)
  return [
    ...(splitFences(raw).blocks.some((block) => block.body.trim() === READ_PANE_CHECK) ? [] : [`no fenced block holding only \`${READ_PANE_CHECK}\``]),
    ...lacking(text, [
      ci('**A pane:** a session of the persona is there'),
      ci('it can be a single leftover of an earlier launch'),
      `answers ${AD_ERROR_CLASS_CONFLICT}, "${vocab('notThisLaunch')}"`,
      `**${code('ErrTmuxCaptureFailed')}:** no session of the row's current launch is there`,
      ci('that does not prove the worker gone after a kill failure whose description says no session or pane of this launch was found'),
      `the ${vocab('operatorActions')} section of agent-director's README`,
    ]),
  ]
}

describe('over every operator text (through it)', () => {
  test.each(OPERATOR_TEXTS.flatMap(([name, read]) => FORBIDDEN_OPERATOR_TERMS.map(([label, pattern]) => [name, label, pattern, read] as const)))(
    '%s: no %s',
    (name, label, pattern, read) => {
      expect(findTerms(name, read(), [[label, pattern]]).map(formatHit)).toEqual([])
    },
  )

  test.each(OPERATOR_TEXTS)('%s: `tmux kill-session` stands only in switch-over steps 5 and 6', (name, read) => {
    expect(killSessionsOutsideSteps(name, read()).map(formatHit)).toEqual([])
  })

  test.each(SWITCH_OVER_CARRIERS)(`%s: every \`tmux kill-session\` in the file is one the step reader reads in steps 5 and 6`, (name, read) => {
    const text = operatorText(name)
    const inSteps = KILL_SESSION_STEPS.map((n) => [...read().steps[n - 1].matchAll(/tmux kill-session/g)].length).reduce((a, b) => a + b, 0)
    expect(inSteps).toBeGreaterThan(0)
    expect(findTerms(name, text, [KILL_SESSION])).toHaveLength(inSteps)
  })

  test.each(OPERATOR_TEXTS)('%s: every `tmux attach -t` is written with `=`, apart from the prefix-key reason sentence', (name, read) => {
    expect(unexactAttaches(name, read())).toEqual([])
  })

  test.each(OPERATOR_TEXTS)("%s: every tmux command it names is on the layering rule's allow-list", (name, read) => {
    expect(offListTmuxCommands(name, read())).toEqual([])
  })

  test.each(OPERATOR_TEXTS)('%s: no pane, read-pane answer or GONE is taken as proof a worker is gone', (_name, read) => {
    expect(goneAsProofClaims(read())).toEqual([])
  })

  test.each(OPERATOR_TEXTS)('%s: every `agent-director kill --instance-id` it names is followed by checking its result, and no fenced block runs `agent-director kill`', (_name, read) => {
    expect(killAdviceProblems(_name === CHANGELOG_FILE ? historicalRunbookText(read()) : read(), CHECKS_THE_RESULT)).toEqual([])
  })

  test.each(OPERATOR_TEXTS)('%s: no `agent-director kill` with a positional id and no kill-and-respawn advice', (name, read) => {
    expect(findTerms(name, name === CHANGELOG_FILE ? historicalRunbookText(read()) : migrationKillAuditText(name, read()), RAW_COMMAND_FORMS).map(formatHit)).toEqual([])
  })

  test.each([USER_DOCS_NAME, CHANGELOG_FILE])("%s: every kill advice adds \"check the result; on an error, don't delete or respawn\"", (name) => {
    const text = name === USER_DOCS_NAME ? userDocsText() : historicalRunbookText(operatorText(name))
    expect([...flat(text).matchAll(KILL_INSTRUCTION)].length).toBeGreaterThan(0)
    expect(killAdviceProblems(text, CHECKS_AND_DOES_NOT_DELETE)).toEqual([])
  })

  test(`${DEBUG_SKILL_FILE}: "Listing instances" carries the one-line read-pane check, both caveats and the "Operator actions" pointer`, () => {
    expect(readPaneCheckProblems(operatorText(DEBUG_SKILL_FILE))).toEqual([])
  })

  describe('self-checks (synthetic texts, or an operator text with the old wording put back)', () => {
    test.each(FORBIDDEN_OPERATOR_TERMS.map(([label]) => [label] as const))('%s, wrapped and in other letter case, is reported with file and line', (label) => {
      const sample = `Line one.\nThen ${label.toUpperCase().replace(' ', '\n  ')} here.`
      expect(findTerms('sample.md', sample, FORBIDDEN_OPERATOR_TERMS).map((hit) => `${hit.file}:${hit.line}: ${hit.term}`)).toEqual([`sample.md:2: ${label}`])
    })

    test('each term of the old wording is reported: the has-session check, the cron flag, the finished-row option, a row delete', () => {
      const old = [
        'timeout 10 tmux has-session -t =slack_bot_<key>',
        '* * * * * /usr/local/bin/agent-director find-missing --timeout 30s',
        'Run `agent-director kill --include-finished` for a finished row.',
        'Every kill passes `include_finished: true`.',
        'then `agent-director delete --instance-id <id>`',
        'end it with tmux-kill and respawn it',
      ].join('\n')
      expect(findTerms('old.md', old, FORBIDDEN_OPERATOR_TERMS).map((hit) => `${hit.line}: ${hit.term}`).sort()).toEqual(
        ['1: has-session', '2: find-missing --timeout', '3: include-finished', '4: include_finished', '5: agent-director delete', '6: tmux-kill'].sort(),
      )
    })

    test('the published 0.19.4 bridge\'s wording and the decided routes are not flagged, as written or wrapped', () => {
      for (const text of [CURRENT_ROUTE_WORDING, CURRENT_ROUTE_WORDING.replaceAll(' ', '\n   ')]) {
        expect(findTerms('current.md', text, FORBIDDEN_OPERATOR_TERMS).map(formatHit)).toEqual([])
      }
    })

    test.each(RETIRED_ROUTE_SAMPLES)('%s is reported with file and line in "%s", as written and wrapped, and the legal wording before it is not', (label, shipped) => {
      const term = FORBIDDEN_OPERATOR_TERMS.find(([name]) => name === label)
      expect(term).toBeDefined()
      const at = shipped.search(term![1])
      expect(at).toBeGreaterThanOrEqual(0)
      // The sentence starts on line 3, after the legal wording and a blank line; wrapped, each space starts a line.
      const wrappedLine = 3 + shipped.slice(0, at).split(' ').length - 1
      for (const [sentence, line] of [[shipped, 3], [shipped.replaceAll(' ', '\n   '), wrappedLine]] as const) {
        const hits = findTerms('old.md', `${CURRENT_ROUTE_WORDING}\n\n${sentence}`, FORBIDDEN_OPERATOR_TERMS)
        expect(hits.filter((hit) => hit.term === label).map((hit) => `${hit.file}:${hit.line}: ${hit.term}`)).toEqual([`old.md:${line}: ${label}`])
        expect(hits.filter((hit) => hit.line < 3).map(formatHit)).toEqual([])
      }
    })

    /** A synthetic runbook carrier: the switch-over section with all its steps, only steps 4 to 6 with a body, then another section. */
    const carrierText = (step4: string, step5: string, step6: string, after: string) =>
      [
        '# Doc', //                                            l.1
        SWITCH_OVER_HEADING, //                                l.2
        `#### ${stepHeadingPrefix(1)}Check`, //                l.3
        `#### ${stepHeadingPrefix(2)}Stage`, //                l.4
        `#### ${stepHeadingPrefix(3)}Stop`, //                 l.5
        `#### ${stepHeadingPrefix(4)}Wait`, //                 l.6
        step4, //                                              l.7
        `#### ${stepHeadingPrefix(5)}Check`, //                l.8
        step5, //                                              l.9
        `#### ${stepHeadingPrefix(6)}End`, //                  l.10
        step6, //                                              l.11
        ...Array.from({ length: SWITCH_OVER_STEP_COUNT - 6 }, (_, k) => `#### ${stepHeadingPrefix(k + 7)}Later`), // l.12 to l.16
        '## Troubleshooting',//                               l.17
        after, //                                              l.18
      ].join('\n')
    const KILL = 'end it with `tmux kill-session -t =<name>`'

    test.each([
      ['in steps 5 and 6 of a carrier', RUNBOOK_DOC, carrierText('-', KILL, KILL, '-'), []],
      ['in step 4 of a carrier', RUNBOOK_DOC, carrierText(KILL, KILL, '-', '-'), [`${RUNBOOK_DOC}:7: tmux kill-session`]],
      ['after the runbook in a carrier', CHANGELOG_FILE, carrierText('-', KILL, '-', `Or ${KILL.replace(' kill', '\nkill')}.`), [`${CHANGELOG_FILE}:18: tmux kill-session`]],
      ['in a text that is no carrier, steps 5 and 6 included', DEBUG_SKILL_FILE, carrierText('-', KILL, KILL, '-'), [`${DEBUG_SKILL_FILE}:9: tmux kill-session`, `${DEBUG_SKILL_FILE}:11: tmux kill-session`]],
    ] as const)('`tmux kill-session` %s', (_where, file, text, expected) => {
      expect(killSessionsOutsideSteps(file, text).map((hit) => `${hit.file}:${hit.line}: ${hit.term}`)).toEqual([...expected])
    })

    test('a carrier with no switch-over section, or no step 6, throws naming the file', () => {
      expect(() => killSessionsOutsideSteps(RUNBOOK_DOC, '# Doc\nNo runbook.')).toThrow(`${RUNBOOK_DOC} has no heading "${SWITCH_OVER_HEADING}"`)
      expect(() => killSessionsOutsideSteps(RUNBOOK_DOC, carrierText('-', '-', '-', '-').replace(`${stepHeadingPrefix(6)}`, 'Then: '))).toThrow(`${RUNBOOK_DOC} "${SWITCH_OVER_HEADING}": step 6 is missing`)
    })

    test('an attach without `=` is reported with file and line, wrapped or not; the exact target and the reason sentence are not', () => {
      const session = personaTmuxSessionName(ALERT_KEY)
      const text = [
        `Attach with \`tmux attach -t =${session}\`.`, //            l.1
        `Or with \`tmux attach -t ${session}\`.`, //                  l.2
        `Or with \`tmux\nattach-session -t ${session}\`.`, //         l.3-4
        DOCS_PREFIX_KEY_REASON, //                                   l.5
      ].join('\n')
      expect(unexactAttaches('sample.md', text).map((hit) => hit.split(' (')[0])).toEqual(['sample.md:2: a tmux attach target without =', 'sample.md:3: a tmux attach target without ='])
      expect(unexactAttaches('sample.md', DOCS_PREFIX_KEY_REASON, [])).toHaveLength(1)
    })

    test.each([
      ['the exact-target attach', `\`tmux attach -t =${personaTmuxSessionName(ALERT_KEY)}\``],
      ['a read-only tmux ls', 'run a read-only `tmux ls`'],
      ['the window list, all sessions', '`tmux list-windows -a`'],
      ['the window list, one exact target', '`tmux list-windows -t =<name>`'],
      ['the socket check', "`tmux display-message -p '#{socket_path}'`"],
      ['the exact-name kill (placed by its own case)', '`tmux kill-session -t =<name>`'],
      ['prose naming tmux', 'the tmux session conflict; a tmux server changed notice; tmux is not available; the tmux socket'],
      ['flags and labels with tmux in them', '`--tmux-session-name <name>`, `tmux-unresponsive`, `TMUX_TMPDIR`'],
    ])("the allow-list passes %s", (_label, text) => {
      expect(offListTmuxCommands('sample.md', text, [])).toEqual([])
    })

    test.each([
      ['the debugging skill\'s old liveness check', 'timeout 10 tmux list-sessions'],
      ['a session probe', '`tmux has-session -t =slack_bot_alpha`'],
      ['a server kill', 'run `tmux kill-server`'],
      ['a kill behind a global flag', '`tmux -L other kill-session -t =slack_bot_alpha`'],
      ['a session kill without =', '`tmux kill-session -t slack_bot_alpha`'],
      ['a window list without =', '`tmux list-windows -t slack_bot_alpha`'],
      ['a pane read', '`tmux capture-pane -p -t =slack_bot_alpha:`'],
      ['typing into a session, wrapped', 'press Enter with `tmux\nsend-keys -t =slack_bot_alpha: Enter`'],
      ['an attach without =', '`tmux attach -t slack_bot_alpha`'],
      ['a new session', '`tmux new -s slack_bot_alpha`'],
    ])('the allow-list reports %s', (_label, text) => {
      expect(offListTmuxCommands('sample.md', text, [])).toHaveLength(1)
    })

    test('the finder reads every allowed form in the README, so the allow-list case is not vacuous', () => {
      const readme = userDocsText()
      const commands = findTermsAt(USER_DOCS_NAME, readme, [['a tmux command', TMUX_COMMAND]]).map(({ index }) => flat(readme.slice(index, index + 200)))
      expect(TMUX_ALLOWED_FORMS.filter(([, form]) => !commands.some((command) => form.test(command))).map(([label]) => label)).toEqual([])
    })

    test("the debugging skill fails the allow-list with its old liveness check put back", () => {
      const skill = operatorText(DEBUG_SKILL_FILE)
      const edited = skill.replace(READ_PANE_CHECK, 'timeout 10 tmux list-sessions')
      expect(edited).not.toBe(skill)
      expect(offListTmuxCommands(DEBUG_SKILL_FILE, edited).map((hit) => hit.split(': ')[1])).toEqual(['a tmux command off the allow-list ("tmux list-sessions") in'])
    })

    test.each([
      'A GONE from `read-pane` proves the worker is gone.',
      '`ErrTmuxCaptureFailed` means the worker is dead.',
      'If the pane is missing, that shows the worker has gone: a read-pane answer of ErrTmuxCaptureFailed confirms it is gone.',
      'A GONE from read-pane means no pane is left, so the worker is gone.',
      'A pane read that fails, and no other check, shows the worker is gone.',
    ])('the claim %p is reported', (text) => {
      expect(goneAsProofClaims(text)).not.toEqual([])
    })

    test("the debugging skill's caveats and the alert's wording are not reported", () => {
      const fine = [
        '`ErrTmuxCaptureFailed`: no session of the row\'s current launch is there. That does not prove the worker gone after a kill failure whose description says no session or pane of this launch was found.',
        'A pane read can show a leftover\'s pane, and a failed read does not prove the worker gone.',
        'A GONE says that agent-director found no session or pane of the row\'s launch; it does not prove the worker\'s process gone.',
        'A pane proves nothing.',
        'A pane proves nothing about whether the worker is gone.',
        'No pane read shows the worker gone.',
      ].join('\n\n')
      expect(goneAsProofClaims(fine)).toEqual([])
    })

    test.each([
      ['an unchecked kill', 'Then run `agent-director kill --instance-id <id>`. Respawn it after.', CHECKS_THE_RESULT],
      ['an unchecked kill with the id after `=`', 'Then run `agent-director kill --instance-id=<id>`. Respawn it after.', CHECKS_THE_RESULT],
      ['a checked kill without the delete-or-respawn caveat', 'Run `agent-director kill --instance-id <id>` and check the result.', CHECKS_AND_DOES_NOT_DELETE],
      ['a fenced kill, its result checked in the sentence before', 'Run this, then check the result; on an error, don\'t delete or respawn:\n\n```sh\nagent-director kill --instance-id <id>\n```\n', CHECKS_AND_DOES_NOT_DELETE],
      ['a fenced positional kill by path', '```sh\n$HOME/.config/agent-director/bin/agent-director kill cscb_alpha\n```\n', CHECKS_THE_RESULT],
    ] as const)('kill advice: %s is reported', (_label, text, rule) => {
      expect(killAdviceProblems(text, rule)).toHaveLength(1)
    })

    test('kill advice: a log line naming a kill is no instruction, and a fenced block running another verb is not reported', () => {
      expect(killAdviceProblems('`agent-director kill of cscb_alpha refused at a try: outcome=not-killed class=CONFLICT …`', CHECKS_THE_RESULT)).toEqual([])
      expect(killAdviceProblems(`\`\`\`sh\n${READ_PANE_CHECK}\n\`\`\`\n\n\`\`\`cron\n${vocab('findMissingCron')}\n\`\`\`\n`, CHECKS_THE_RESULT)).toEqual([])
    })

    test.each([
      [`ends it with \`agent-director kill ${personaInstanceId(ALERT_KEY)}\``, '`agent-director kill` without --instance-id'],
      ['run `agent-director kill <id>`', '`agent-director kill` without --instance-id'],
      ['run `agent-director\n  kill <id>`', '`agent-director kill` without --instance-id'],
      ['(`agent-director kill` / tmux-kill + respawn)', 'kill-and-respawn advice'],
      ['then kill and\nrespawn the session', 'kill-and-respawn advice'],
    ] as const)('the kill advice: %p is reported as %s', (text, label) => {
      expect(findTerms('sample.md', text, RAW_COMMAND_FORMS).map((hit) => hit.term)).toEqual([label])
    })

    test('the note: the checked kill, a kill log line, a bare `agent-director kill` and "don\'t delete or respawn" are not reported', () => {
      const fine = [
        `run \`agent-director kill --instance-id ${personaInstanceId(ALERT_KEY)}\` and check the result; on an error, don't delete or respawn`,
        `run \`agent-director kill --instance-id=${personaInstanceId(ALERT_KEY)}\` and check the result`,
        `\`agent-director kill of ${personaInstanceId(ALERT_KEY)} refused at a try: outcome=not-killed class=CONFLICT …\``,
        'then `agent-director kill`, whose result the human checks; on an error, nothing is deleted or respawned',
      ].join('\n')
      expect(findTerms('sample.md', fine, RAW_COMMAND_FORMS)).toEqual([])
    })

    test("the prefix-key reason's spans are the attaches without = left out, and any other attach without = is still reported", () => {
      const session = personaTmuxSessionName(PREFIX_PAIR[0])
      const spans = prefixKeyReasonSpans()
      expect(spans.map((span) => unexactAttaches('sample.md', span, []).length)).toEqual(spans.map(() => 1))
      expect(unexactAttaches('sample.md', spans.join('\n'))).toEqual([])
      const others = [
        `Attach with \`tmux attach -t ${session}\`.`,
        DOCS_PREFIX_KEY_REASON.replace(code(`tmux attach -t ${session}`), code(`tmux attach -t ${personaTmuxSessionName(PREFIX_PAIR[1])}`)),
        renderedPrefixKeyMessage().replace('could reach', 'reaches'),
      ]
      for (const other of others) {
        expect({ other, reported: unexactAttaches('sample.md', [...spans, other].join('\n')).length }).toEqual({ other, reported: 1 })
      }
    })

    test("the README's runbook kills fail their rows with the delete-or-respawn caveat dropped, in each step", () => {
      const readme = userDocsText()
      const edited = readme.replaceAll(`; on an error, don't delete or respawn`, '')
      expect(edited).not.toBe(readme)
      const switchOver = readRunbookCarrier(USER_DOCS_NAME, edited, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)
      const rollback = readRunbookCarrier(USER_DOCS_NAME, edited, ROLLBACK_HEADING, ROLLBACK_STEP_COUNT)
      const caveatRows = <T extends readonly [string, string, readonly Item[]]>(rows: readonly T[]) => rows.filter(([, element]) => element.includes('deleted or respawned'))
      const failing = [
        ...caveatRows(SWITCH_OVER_ELEMENTS).filter(([where, , required]) => missingItems(switchOver, textAt(switchOver, where), required).length > 0).map(([where]) => `switch-over ${where}`),
        ...caveatRows(ROLLBACK_ELEMENTS).filter(([where, , required]) => missingItems(rollback, textAt(rollback, where), required).length > 0).map(([where]) => `rollback ${where}`),
      ]
      expect(failing).toEqual(['switch-over step 6', 'rollback step 4', 'rollback step 5'])
      expect(killAdviceProblems(edited, CHECKS_AND_DOES_NOT_DELETE).length).toBeGreaterThanOrEqual(3)
    })

    test.each([1, 7])(`the README's switch-over step %d fails its "${UPGRADING_TITLE}" row with the link dropped`, (n) => {
      const readme = userDocsText()
      const anchor = `#${headingSlug(UPGRADING_TITLE)}`
      const step = sectionRange(readme, new RegExp(`^#### ${escapeRegExp(stepHeadingPrefix(n))}`))!
      const lines = readme.split('\n')
      const edited = [...lines.slice(0, step.start), ...lines.slice(step.start, step.end).map((line) => line.replaceAll(`](${anchor})`, '](#no-such-heading)')), ...lines.slice(step.end)].join('\n')
      expect(edited).not.toBe(readme)
      const carrier = readRunbookCarrier(USER_DOCS_NAME, edited, SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)
      expect(missingItems(carrier, carrier.steps[n - 1], [upgradingLink])).toEqual([`(${anchor})`])
    })

    test(`the "Listing instances" read-pane check fails without its fenced command, either caveat or the pointer`, () => {
      const skill = operatorText(DEBUG_SKILL_FILE)
      const edits: [string, string][] = [
        [`\`\`\`sh\n${READ_PANE_CHECK}\n\`\`\``, `\`\`\`sh\nagent-director read-pane --instance-id ${PERSONA_INSTANCE_ID_PREFIX}<key>\n\`\`\``],
        ['- **A pane:** a session of the persona is there.', '- **A pane:** the worker runs.'],
        ['description says no session or pane of this launch was found.', 'description says so.'],
      ]
      for (const [from, to] of edits) {
        const edited = skill.replace(from, to)
        expect({ from, changed: edited !== skill }).toEqual({ from, changed: true })
        expect({ from, problems: readPaneCheckProblems(edited).length > 0 }).toEqual({ from, problems: true })
      }
    })
  })
})

/** The title of the contract README version note, which removes. */
const VERSION_NOTE_TITLE = 'Note on agent-director versions'

/** The README's version note, put back: a problem when the README names its title anywhere. */
function versionNoteProblems(readme: string): string[] {
  return ci(VERSION_NOTE_TITLE).test(readme) ? [`names "${VERSION_NOTE_TITLE}"`] : []
}

/**
 * The prerequisites' base-index sentences (HO rev 17): at least one
 * names `base-index`, and each that does says agent-director does not depend
 * on it.
 */
function prerequisiteBaseIndexProblems(readme: string): string[] {
  const sentences = flat(requiredSection(readme, PREREQUISITES_HEADING, USER_DOCS_NAME))
    .split(/(?<=\.)\s+/)
    .filter((sentence) => sentence.includes(vocab('baseIndex')))
  return [
    ...(sentences.length === 0 ? [`no prerequisites sentence names ${vocab('baseIndex')}`] : []),
    ...sentences.filter((sentence) => !/\bdoes not depend\b/.test(sentence)).map((sentence) => `names ${vocab('baseIndex')} without "does not depend": ${sentence}`),
  ]
}

/** The old system path of the agent-director binary, which no cron line or other README text names (C19). */
const OLD_SYSTEM_BINARY_PATH = '/usr/local/bin/agent-director'

/**
 * Migration's cron line (C7, C19): the `cron` blocks of the
 * section's preamble are exactly `AD_VOCABULARY`'s `findMissingCron`, and the
 * README names the old system binary path nowhere.
 */
function migrationCronProblems(readme: string): string[] {
  const migration = requiredSection(readme, MIGRATION_HEADING, USER_DOCS_NAME)
  const preamble = migration.split('\n').slice(0, headings(migration)[0]?.line).join('\n')
  const lines = splitFences(preamble).blocks.filter((block) => block.info === 'cron').map((block) => block.body.trim())
  return [
    ...(lines.length === 1 && lines[0] === vocab('findMissingCron') ? [] : [`the cron blocks hold ${JSON.stringify(lines)}, expected ["${vocab('findMissingCron')}"]`]),
    ...(readme.includes(OLD_SYSTEM_BINARY_PATH) ? [`names ${OLD_SYSTEM_BINARY_PATH}`] : []),
  ]
}

/**
 * docs/troubleshooting.md is the index of the debugging skill's symptom
 * reference: each bold title on the page names one `### Symptom: <title>`
 * entry and links it, and each entry has its title on the page, so neither
 * side can gain or lose an entry alone. Returns each problem. Pure.
 */
function troubleshootingIndexProblems(index: string, skill: string): string[] {
  const titles = [...requiredSection(index, TROUBLESHOOTING_HEADING, TROUBLESHOOTING_DOC)
    .matchAll(/^\*\*(.+?)\*\*(?=\s|$)/gm)].map((match) => match[1])
  const entries = troubleshootingEntries(skill).map((entry) => entry.title.slice(2, -2))
  const skillLink = relative(dirname(TROUBLESHOOTING_DOC), DEBUG_SKILL_FILE)
  const links = markdownLinks(index).filter((link) => link.path === skillLink).map((link) => link.anchor)
  return [
    ...titles.filter((title) => !entries.includes(title)).map((title) => `the index names "${title}", which has no symptom entry`),
    ...entries.filter((title) => !titles.includes(title)).map((title) => `the symptom entry "${title}" is not on the index`),
    ...entries.filter((title) => !links.includes(headingSlug(`Symptom: ${title}`))).map((title) => `the index does not link the symptom entry "${title}"`),
  ]
}

describe(`${TROUBLESHOOTING_DOC} indexes the debugging skill's "${SYMPTOM_REFERENCE_HEADING.slice(3)}"`, () => {
  test('each bold title names one symptom entry and links it, and each symptom entry is on the page', () => {
    expect(troubleshootingEntries(operatorText(DEBUG_SKILL_FILE)).length).toBeGreaterThan(30)
    expect(troubleshootingIndexProblems(operatorText(TROUBLESHOOTING_DOC), operatorText(DEBUG_SKILL_FILE))).toEqual([])
  })

  test('self-check: an entry added to the skill alone, or a title dropped from the page, is reported', () => {
    const index = operatorText(TROUBLESHOOTING_DOC)
    const skill = operatorText(DEBUG_SKILL_FILE)
    const standaloneTitles = index.replace(/^(\*\*.+?\*\*)[ \t]+/gm, '$1\n')
    expect(troubleshootingIndexProblems(standaloneTitles, skill)).toEqual([])
    const added = skill.replace(SYMPTOM_REFERENCE_HEADING, `${SYMPTOM_REFERENCE_HEADING}\n\n${SYMPTOM_PREFIX}A new symptom\n\nText.\n`)
    expect(troubleshootingIndexProblems(index, added)).toEqual(['the symptom entry "A new symptom" is not on the index', 'the index does not link the symptom entry "A new symptom"'])
    const dropped = index.replace(/^\*\*config\.json not found\*\*(?=\s|$)/m, '')
    expect(dropped).not.toBe(index)
    expect(troubleshootingIndexProblems(dropped, skill)).toEqual(['the symptom entry "config.json not found" is not on the index'])
  })
})

describe('the user docs describe the build', () => {
  const readme = () => referenceText()

  test.each(README_NOTICE_ROWS)('%s', (element, passage, required) => {
    expect({ element, problems: docRowProblems(passage, required, readme()) }).toEqual({ element, problems: [] })
  })

  test.each(TROUBLESHOOTING_NOTICES)('"Troubleshooting" has one entry titled by the *%s* notice\'s title, as src/ renders it', (_source, title) => {
    const entries = troubleshootingEntries(readme()).filter((entry) => entry.title.includes(`*${title()}*`))
    expect(entries.map((entry) => entry.title)).toHaveLength(1)
  })

  test.each(STARTUP_ERROR_CLASSES.map((label) => [label] as const))(`"${SKILL_STARTUP_ERRORS_HEADING}" lists the class %s`, (label) => {
    expect(readmeListsClass(readme(), label)).toBe(true)
  })

  test('the prerequisites name base-index and pane-base-index only to say agent-director does not depend on them', () => {
    expect(prerequisiteBaseIndexProblems(readme())).toEqual([])
  })

  test(`the version note ("${VERSION_NOTE_TITLE}") is gone`, () => {
    expect(versionNoteProblems(readme())).toEqual([])
  })

  test(`Migration's cron line is, "${vocab('findMissingCron')}", and no other agent-director path or flag (C19)`, () => {
    expect(migrationCronProblems(readme())).toEqual([])
  })

  test.each(REFUSAL_LABELS)(`"${SKILL_STARTUP_ERRORS_HEADING}": the \`%s\` item points to the "${REFUSAL_BLOCK_HEADING}" block and step 10, never "start the server again"`, (label) => {
    expect(readmeRefusalItemProblems(label, readme())).toEqual([])
  })

  test(`"${SKILL_STARTUP_ERRORS_HEADING}": the runtime-stop paragraph links the debugging skill's "${RUNTIME_STOP_HEADING.slice('### '.length)}" (hatch A3)`, () => {
    expect(readmeRuntimeParagraphProblems(readme())).toEqual([])
  })

  test(`"${CALL_TIMEOUT_SIZING_HEADING.replace(/^#+ /, '')}" sits under "${TIMING_SETTINGS_HEADING}" in ${AGENT_DIRECTOR_DOC}, which the configuration reference's Server-wide settings row links`, () => {
    const doc = operatorText(AGENT_DIRECTOR_DOC)
    const configuration = sectionRange(doc, TIMING_SETTINGS_HEADING)
    const sizing = sectionRange(doc, CALL_TIMEOUT_SIZING_HEADING)
    expect(configuration !== undefined && sizing !== undefined && sizing.start > configuration.start && sizing.end <= configuration.end).toBe(true)
  })

  test('"Destructive changes" says neither that a teardown deletes a row nor that a bring-up may resume it', () => {
    const section = requiredSection(readme(), '## Destructive changes', USER_DOCS_NAME)
    expect(affirmedClaims(section, ROW_DELETE_CLAIMS)).toEqual([])
    expect(affirmedClaims(section, [['a resume', /\bresum\w*/gi]])).toEqual([])
  })

  describe('self-checks', () => {
    test.each(README_NOTICE_ROWS)('%s: each of its items, cut from its maintained documentation passage, is reported by the row', (element, passage, required) => {
      for (const item of required.map(resolveItem)) {
        const edited = withItemCut(readme(), passage, item)
        expect({ element, item: String(item), reported: docRowProblems(passage, required, edited).includes(`lacks ${String(item)}`) }).toEqual({ element, item: String(item), reported: true })
      }
    })

    test.each(README_REVERTS)('"%s" fails with %s', (row, _how, edit) => {
      const text = readme()
      const edited = edit(text)
      expect(edited).not.toBe(text)
      const [, passage, required] = README_NOTICE_ROWS.find(([element]) => element === row)!
      expect(docRowProblems(passage, required, edited)).not.toEqual([])
    })

    test("the version note put back is reported", () => {
      const text = readme()
      const edited = text.replace(INSTALL_CHECK_HEADING, `> **${VERSION_NOTE_TITLE}.** ${HISTORICAL_VERSIONS.zombieRelease} is a zombie release.\n\n${INSTALL_CHECK_HEADING}`)
      expect(edited).not.toBe(text)
      expect(versionNoteProblems(edited)).toHaveLength(1)
    })

    test('a base-index requirement in the prerequisites is reported, and so are prerequisites that no longer name base-index', () => {
      const text = readme()
      const edited = text.replace(/(^- \[tmux\][^\n]*)$/m, `$1 Set ${code(vocab('baseIndex'))} to 1.`)
      expect(edited).not.toBe(text)
      expect(prerequisiteBaseIndexProblems(edited)).toEqual([`names ${vocab('baseIndex')} without "does not depend": Set ${code(vocab('baseIndex'))} to 1.`])
      const dropped = text.replace(/ agent-director does not depend on tmux's [^\n]*?\./, '')
      expect(dropped).not.toBe(text)
      expect(prerequisiteBaseIndexProblems(dropped)).toEqual([`no prerequisites sentence names ${vocab('baseIndex')}`])
    })

    test("Migration's old cron line is reported, by the cron case and by the contract term", () => {
      const text = readme()
      const edited = text.replace(vocab('findMissingCron'), `* * * * * ${OLD_SYSTEM_BINARY_PATH} find-missing --timeout 30s`)
      expect(edited).not.toBe(text)
      expect(migrationCronProblems(edited)).toHaveLength(2)
      expect(findTerms(USER_DOCS_NAME, edited, FORBIDDEN_OPERATOR_TERMS).map((hit) => hit.term)).toEqual(['find-missing --timeout'])
    })

    test.each(PHASE1_REFUSAL_LABELS)('the `%s` item fails with "then start the server again" back', (label) => {
      const text = readme()
      // Put the old ending back inside this class's entry alone.
      const range = sectionRange(text, classHeading(label))
      if (range === undefined) throw new Error(`no entry for \`${label}\``)
      const lines = text.split('\n')
      const entry = lines.slice(range.start, range.end).join('\n')
      const restored = entry.replace("(above); the runbook's step 10 starts the new server.", '(above), then start the server again.')
      const edited = [...lines.slice(0, range.start), restored, ...lines.slice(range.end)].join('\n')
      expect(edited).not.toBe(text)
      expect(readmeRefusalItemProblems(label, edited)).not.toEqual([])
    })

    test('the runtime-stop paragraph fails with its old ending back', () => {
      const text = readme()
      const edited = text.replace(/(\*\*Found while the server was running\.\*\*[^\n]*?)This stop is not a switch-over case:[^\n]*/, `$1Follow the ${RUNBOOK_DOC} section "${PHASE1_RUNBOOK_SECTION_TITLE}", then start the server again.`)
      expect(edited).not.toBe(text)
      expect(readmeRuntimeParagraphProblems(edited)).toEqual(expect.arrayContaining([`0 links to ${DEBUG_SKILL_FILE}#${headingSlug(RUNTIME_STOP_HEADING.slice('### '.length))}, expected 1`, 'says "start the server again"']))
    })

    test('the runtime-stop paragraph fails when the debugging skill\'s section is renamed', () => {
      const skill = operatorText(DEBUG_SKILL_FILE).replace(RUNTIME_STOP_HEADING, '### A stop while running')
      expect(readmeRuntimeParagraphProblems(readme(), skill).join('\n')).toContain('resolves to no heading')
    })

    test('a notice title renamed in "Troubleshooting" is no longer found', () => {
      const [, title] = TROUBLESHOOTING_NOTICES[0]
      const edited = readme().replace(`${SYMPTOM_PREFIX}A persona posts a *${title()}*`, `${SYMPTOM_PREFIX}A persona posts a *Unreachable*`)
      expect(edited).not.toBe(readme())
      expect(troubleshootingEntries(edited).filter((entry) => entry.title.includes(`*${title()}*`))).toHaveLength(0)
    })

    test('a resumed or deleted row in "Destructive changes" is reported, a negation that does not govern the verb included', () => {
      expect(affirmedClaims('A bring-up may resume the old conversation.', [['a resume', /\bresum\w*/gi]])).toHaveLength(1)
      expect(affirmedClaims('The teardown kills the bot and deletes its row.', ROW_DELETE_CLAIMS)).not.toEqual([])
      expect(affirmedClaims('After no reply, the teardown deletes its row.', ROW_DELETE_CLAIMS)).toEqual(['a row deleted: deletes its row'])
      expect(affirmedClaims('With no other row live, a bring-up resumes the old conversation.', [['a resume', /\bresum\w*/gi]])).toHaveLength(1)
    })

    test('a negation that governs the verb is the caveat: before it, as its subject, or as its object', () => {
      const fine = [
        'The teardown never deletes its row.',
        "It doesn't delete the row, and it never resumes.",
        'No teardown deletes a row.',
        'The teardown kills the bot and deletes nothing.',
        'A bring-up is no longer resumed.',
      ].join('\n\n')
      expect(affirmedClaims(fine, [...ROW_DELETE_CLAIMS, ['a resume', /\bresum\w*/gi]])).toEqual([])
    })
  })
})

describe('the debugging skill describes the build', () => {
  const skill = () => operatorText(DEBUG_SKILL_FILE)

  test.each(DEBUG_SKILL_NOTICE_ROWS)('%s', (element, passage, required) => {
    expect({ element, problems: docRowProblems(passage, required, skill()) }).toEqual({ element, problems: [] })
  })

  test.each(STARTUP_ERROR_CLASSES.map((label) => [label, String(DEBUG_SKILL_CLASS_SECTIONS[label])] as const))('the class %s is described in its section, %s', (label) => {
    expect(debugClassSectionNames(skill(), label)).toBe(true)
  })

  test('self-check: a class named nowhere in its section, heading included, is reported', () => {
    expect(debugClassSectionNames(`### \`${AD_BELOW_PHASE1_FLOOR}\`\nThe binary is below the floor.\n`, AD_BELOW_PHASE1_FLOOR)).toBe(true)
    const retired = String(DEBUG_SKILL_CLASS_SECTIONS[RETIRED_KEYS_UNREADABLE_LABEL])
    expect(debugClassSectionNames(`${retired}\nThe record can't be read.\n`, RETIRED_KEYS_UNREADABLE_LABEL)).toBe(false)
    expect(debugClassSectionNames(`${retired}\n\`[${RETIRED_KEYS_UNREADABLE_LABEL}] …\`\n`, RETIRED_KEYS_UNREADABLE_LABEL)).toBe(true)
    expect(debugClassSectionNames(`## Other\n\`${RETIRED_KEYS_UNREADABLE_LABEL}\`\n`, RETIRED_KEYS_UNREADABLE_LABEL)).toBe(false)
  })

  test.each(REFUSAL_LABELS)(`the \`%s\` entry's fix follows the "${REFUSAL_BLOCK_HEADING}" block and the runbook's step 10, never "start the server again"`, (label) => {
    expect(debugRefusalEntryProblems(label, skill())).toEqual([])
  })

  test(`the refusal section names no "start the server again"`, () => {
    expect(flat(requiredSection(skill(), `## ${REFUSAL_SECTION_TITLE}`, DEBUG_SKILL_FILE))).not.toMatch(START_AGAIN)
  })

  test.each(RUNTIME_STOP_REMEDY_ROWS)(`"${RUNTIME_STOP_HEADING.slice('### '.length)}": %s (hatch A3)`, (element, required) => {
    expect({ element, missing: lacking(runtimeStopSection(skill()), required) }).toEqual({ element, missing: [] })
  })

  test(`"${RUNTIME_STOP_HEADING.slice('### '.length)}" names no \`command -v agent-director\` and, once ruling C-1's span is removed, no upgrade or install command`, () => {
    expect(runtimeStopProblems(skill())).toEqual([])
  })

  test(`the rollback link of "${RUNTIME_STOP_HEADING.slice('### '.length)}" resolves to ${RUNBOOK_DOC}'s "${ROLLBACK_HEADING}"`, () => {
    const links = markdownLinks(runtimeStopSection(skill())).filter((link) => link.path === `../../${RUNBOOK_DOC}`)
    expect(links.length).toBeGreaterThan(0)
    expect(links.map((link) => headingAt(operatorText(RUNBOOK_DOC), link.anchor)?.text)).toEqual([`### ${AGENT_DELIVERY_RUNBOOK_SECTION_TITLE}`, ROLLBACK_HEADING])
  })

  describe('self-checks', () => {
    test.each(DEBUG_SKILL_NOTICE_ROWS)('%s: each of its items, cut from its passage in the skill, is reported by the row', (element, passage, required) => {
      for (const item of required.map(resolveItem)) {
        const edited = withItemCut(skill(), passage, item)
        expect({ element, item: String(item), reported: docRowProblems(passage, required, edited).includes(`lacks ${String(item)}`) }).toEqual({ element, item: String(item), reported: true })
      }
    })

    test.each(RUNTIME_STOP_REMEDY_ROWS.flatMap(([element, required]) => required.map((item) => [element, String(item), item] as const)))(
      'the remedy "%s" with its item %s cut in the skill is reported by runtimeStopProblems',
      (element, label, item) => {
        const edited = withItemCut(skill(), runtimeStopSection, item)
        expect(runtimeStopProblems(edited)).toContain(`${element}: lacks ${label}`)
      },
    )

    test.each([
      ['`command -v agent-director`', 'Find it with `command -v agent-director`.', 'names `command -v agent-director`'],
      ['another backticked agent-director command line', 'Then run `agent-director stop-all`.', 'backticked agent-director command line'],
      ['an upgrade command', 'Or upgrade it with `install.sh`.', 'upgrade wording'],
    ])('the remedy with %s added is reported', (_label, sentence, problem) => {
      const fakeSkill = `## ${REFUSAL_SECTION_TITLE}\n\n${RUNTIME_STOP_HEADING}\n\n${runtimeStopSection(skill())} ${sentence}\n`
      expect(runtimeStopProblems(fakeSkill)).toContain(problem)
    })

    test.each(PHASE1_REFUSAL_LABELS)('the `%s` entry fails with its old fix back', (label) => {
      const text = skill()
      const entryStart = text.indexOf(`### \`${label}\``)
      const fix = new RegExp(
        escapeRegExp(`- **Fix:** the operator follows the block "${REFUSAL_BLOCK_HEADING}" of the ${RUNBOOK_DOC} section "${PHASE1_RUNBOOK_SECTION_TITLE}" (above); the runbook's step 10 starts the new server.`).replace(/ /g, '\\s+'),
      )
      const rest = text.slice(entryStart).replace(fix, `- **Fix:** the operator follows the ${RUNBOOK_DOC} section "${PHASE1_RUNBOOK_SECTION_TITLE}", then starts the server again.`)
      const edited = text.slice(0, entryStart) + rest
      expect(edited).not.toBe(text)
      expect(debugRefusalEntryProblems(label, edited)).not.toEqual([])
    })
  })
})

// ---------------------------------------------------------------------------
// tests/README.md names the integration scripts and keeps the start
// sweep's rows. Each later scenario component names its script
// there, and this block enforces it. tests/README.md is no shipped
// description, so the forbidden-term audit does not read it.
// ---------------------------------------------------------------------------

const TESTS_README_FILE = 'tests/README.md'
const INTEGRATION_DIR = 'tests/integration'
const REAL_AGENT_DIR = 'tests/real-agent'

/** Every `test-*.sh` file name in tests/integration/, listed read-only, sorted. */
function integrationScripts(): string[] {
  return readdirSync(resolve(REPO_ROOT, INTEGRATION_DIR))
    .filter((name) => /^test-.*\.sh$/.test(name))
    .sort()
}

/** Existing integration and heavy real-agent scripts that the README may name. */
function existingScenarioScripts(): string[] {
  const heavyScripts = readdirSync(resolve(REPO_ROOT, REAL_AGENT_DIR))
    .filter((name) => /^test-.*\.sh$/.test(name))
  return [...integrationScripts(), ...heavyScripts].sort()
}

/** Whether `text` names the file `name` as a whole name: not inside a longer name, a path ending in it (`tests/integration/<name>`) included. */
function namesFile(text: string, name: string): boolean {
  return new RegExp(`(?<![\\w.-])${escapeRegExp(name)}(?![\\w-]|\\.\\w)`).test(text)
}

/** Each of `scripts` that `readme` does not name. */
function unnamedScripts(readme: string, scripts: readonly string[]): string[] {
  return scripts.filter((name) => !namesFile(readme, name))
}

/** A `test-<n>-<name>.sh` file name, a number then a name; the `test-N-<short-name>.sh` template is none. */
const SCRIPT_FILE_NAME = /(?<![\w.-])test-\d+-[\w-]+\.sh(?![\w-]|\.\w)/g

/** Each `test-<n>-<name>.sh` `readme` names that is not one of `scripts` (a removed script), once, in order. */
function removedScriptsNamed(readme: string, scripts: readonly string[]): string[] {
  return [...new Set(readme.match(SCRIPT_FILE_NAME) ?? [])].filter((name) => !scripts.includes(name))
}

/** A text unit about the server's start sweep. */
const NAMES_SWEEP = /\bsweep\b|\breconcileOrphans\b/i

/**
 * A start sweep that loses rows (it deletes none, so the rows
 * earlier scripts leave stay), file-local, read through `affirmedClaims`, so
 * a negation that governs the verb passes ("never deletes a row", "does not
 * delete", "No row is deleted"). Any delete verb counts, a backticked
 * `delete` included, unless its object is negated ("deletes no row",
 * "deletes none"); `ROW_DELETE_CLAIMS` needs a determiner before "row" and
 * reads "kills … and deletes none" as a delete, so it is not reused here.
 */
const SWEEP_DELETE_CLAIMS: readonly [label: string, pattern: RegExp][] = [
  ['a delete', /`?\bdelet(?:e|es|ed|ing)\b`?(?!\s+(?:no|none|nothing)\b)/gi],
  ['a row removed', /\bremov(?:e|es|ed|ing)\s+(?:the|its|their|a|each|every|all|that|this|one)\s+(?:[^\s.;]+\s+){0,3}?rows?\b/gi],
  ['a row gone or removed', /\brows?\b[^.;]{0,80}?\b(?:is|are|was|were)\s+(?:then\s+)?(?:gone|removed)\b/gi],
]

/** Each `SWEEP_DELETE_CLAIMS` match no negation governs, in the text units of `readme` that name the start sweep, as `<label>: <matched text>`. */
function sweepDeleteClaims(readme: string): string[] {
  return textUnits(readme)
    .filter((unit) => NAMES_SWEEP.test(unit))
    .flatMap((unit) => affirmedClaims(unit, SWEEP_DELETE_CLAIMS))
}

/** Test 10 passage, element by element: [element, pattern over the flattened passage]. */
const TEST_10_SWEEP_ELEMENTS: readonly [element: string, pattern: RegExp][] = [
  ['the sweep kills live rows', /\bkills\b[^.;]*?\blive\b/i],
  ['it deletes none', /\b(?:deletes\s+(?:no\s+rows?|none|nothing)|never\s+deletes|does\s+not\s+delete)\b/i],
  ["it records absent personas' keys as retired", /\brecords\b(?=[^.;]*\bkeys?\b)(?=[^.;]*\babsent\b)(?=[^.;]*\bretired\b)/i],
  ['the rows earlier scripts leave stay', /\brows?\b[^.;]*?\bstays?\b/i],
]

/** Whether a text unit or paragraph is the Test 10 passage: it names Test 10 and the start sweep. */
function isTest10Passage(text: string): boolean {
  return /\bTest 10\b/.test(text) && NAMES_SWEEP.test(text)
}

/** Each `TEST_10_SWEEP_ELEMENTS` element the Test 10 passage of `readme` lacks; one problem unless exactly one unit is that passage. */
function test10PassageProblems(readme: string): string[] {
  const passages = textUnits(readme).filter(isTest10Passage)
  if (passages.length !== 1) return [`${passages.length} passages name Test 10 and the start sweep, expected 1`]
  return TEST_10_SWEEP_ELEMENTS.filter(([, pattern]) => !pattern.test(passages[0])).map(([element]) => `lacks: ${element}`)
}

/** `readme` with its one Test 10 paragraph replaced by `passage`, in memory; throws unless exactly one paragraph is that passage. */
function withTest10Passage(readme: string, passage: string): string {
  const paragraphs = readme.split('\n\n')
  const at = paragraphs.map((p, i) => (isTest10Passage(p) ? i : -1)).filter((i) => i >= 0)
  if (at.length !== 1) throw new Error(`${TESTS_README_FILE}: ${at.length} paragraphs name Test 10 and the start sweep, expected 1`)
  return [...paragraphs.slice(0, at[0]), passage, ...paragraphs.slice(at[0] + 1)].join('\n\n')
}

/** The Test 10 passage the README carried before the sweep killed and deleted rows, and the rows were gone. */
const OLD_TEST_10_PASSAGE = `Test 10's live start runs the server's start sweep (\`reconcileOrphans\`,
\`src/session-manager.ts\`), which kills and deletes every \`service=cscb\`
agent-director row whose persona is not in Test 10's own config (and any row
with a foreign instance ID or another working directory; a row with no
persona label is killed when live and kept). Every persona row an earlier
script left behind is gone after Test 10's start, and Test 12's live start
does the same to Test 10's rows; that is acceptable only because the
container is ephemeral and the scripts run one at a time. The sweep reaches
only the shared store: an fmk script's rows are in its own store, which no
other script's start sees.`

describe(`${TESTS_README_FILE} names every integration script and keeps the start sweep's rows`, () => {
  const readme = () => readRepoFile(TESTS_README_FILE)

  test(`every ${INTEGRATION_DIR}/test-*.sh on disk is named in ${TESTS_README_FILE}`, () => {
    const scripts = integrationScripts()
    expect(scripts).not.toEqual([])
    expect(unnamedScripts(readme(), scripts)).toEqual([])
  })

  test(`every test-<n>-<name>.sh ${TESTS_README_FILE} names exists in ${INTEGRATION_DIR} or ${REAL_AGENT_DIR} (no removed script)`, () => {
    expect(removedScriptsNamed(readme(), existingScenarioScripts())).toEqual([])
  })

  test(`no passage of ${TESTS_README_FILE} about the start sweep says it deletes, removes or loses a row`, () => {
    expect(textUnits(readme()).some((unit) => NAMES_SWEEP.test(unit))).toBe(true)
    expect(sweepDeleteClaims(readme())).toEqual([])
  })

  test("the Test 10 passage says the sweep kills live rows, deletes none and records absent personas' keys as retired, so the rows stay", () => {
    expect(test10PassageProblems(readme())).toEqual([])
  })

  test(`the forbidden-term audit does not read ${TESTS_README_FILE}`, () => {
    expect(SHIPPED_TEXTS.map(([name]) => name)).not.toContain(TESTS_README_FILE)
  })

  describe('self-checks, on in-memory copies', () => {
    test('a script on disk the README does not name is reported', () => {
      expect(unnamedScripts(readme(), [...integrationScripts(), 'test-29-fmk-unnamed-scenario.sh'])).toEqual(['test-29-fmk-unnamed-scenario.sh'])
    })

    test('a script named only inside a longer name is not named', () => {
      expect(unnamedScripts('Runs `xtest-1-install-startup.sh` and `test-1-install-startup.sh.bak`.', ['test-1-install-startup.sh'])).toEqual(['test-1-install-startup.sh'])
      expect(unnamedScripts('Runs `tests/integration/test-1-install-startup.sh`.', ['test-1-install-startup.sh'])).toEqual([])
    })

    test('a removed script the README names is reported, added to the README or gone from disk', () => {
      const scripts = existingScenarioScripts()
      const added = `${readme()}\n\`test-11-exact-tmux-targets.sh\` checks the exact tmux targets.\n`
      expect(removedScriptsNamed(added, scripts)).toEqual(['test-11-exact-tmux-targets.sh'])
      expect(removedScriptsNamed(readme(), scripts.filter((name) => name !== 'test-12-bot-hook-absoluteness.sh'))).toEqual(['test-12-bot-hook-absoluteness.sh'])
    })

    test('an existing heavy script is recognized, and removing it from the inventory is reported', () => {
      const name = 'test-101-fmk-real-busy.sh'
      const scripts = existingScenarioScripts()
      expect(scripts).toContain(name)
      expect(namesFile(readme(), name)).toBe(true)
      expect(removedScriptsNamed(`Run \`${REAL_AGENT_DIR}/${name}\`.`, scripts)).toEqual([])
      expect(removedScriptsNamed(readme(), scripts.filter((script) => script !== name))).toEqual([name])
    })

    test('a heavy script whose whole name is missing from the README is reported', () => {
      const name = 'test-101-fmk-real-busy.sh'
      const edited = readme().replaceAll(name, `${name}.bak`)
      expect(unnamedScripts(edited, [name])).toEqual([name])
    })

    test('the new-script template test-N-<short-name>.sh names no script', () => {
      expect(removedScriptsNamed('Add `tests/integration/test-N-<short-name>.sh`, or `test-N-fmk-<short-name>`.', [])).toEqual([])
    })

    test.each([
      ['the old Test 10 passage', OLD_TEST_10_PASSAGE],
      ['kills and deletes', "Test 10's start sweep kills and deletes each live row whose persona is absent."],
      ['deletes the rows', "Test 10's start sweep deletes the rows of absent personas."],
      ['and deleted', "Test 10's start sweep kills each live stray and deleted its row."],
      ['a passive delete', "Test 10's start sweep kills each live stray, and its row is deleted."],
      ['a delete after the kill', "Test 10's start sweep kills each live stray, then deletes it."],
      ['a `delete` call', "Test 10's start sweep calls `delete` on each absent persona's row."],
      ['removes the row', "Test 10's start sweep removes each absent persona's row."],
      ['rows gone', "Every row an earlier script left behind is gone after Test 10's start sweep."],
    ])('the Test 10 passage saying the sweep loses rows (%s) is reported', (_label, passage) => {
      expect(sweepDeleteClaims(withTest10Passage(readme(), passage))).not.toEqual([])
    })

    test.each([
      ['deletes none', "Test 10's start sweep kills each live stray, deletes none and records each absent persona's key as retired; the rows earlier scripts leave stay."],
      ['deletes no row', "Test 10's start sweep kills live strays and deletes no row."],
      ['never deletes', "Test 10's start sweep never deletes a row: it kills live strays and records absent personas' keys as retired."],
      ['does not delete', "Test 10's start sweep does not delete a row."],
      ['no row is deleted', "Test 10's start sweep kills live strays. No row is deleted."],
      ['no `delete` call', "Test 10's start sweep makes no `delete` call."],
    ])('the Test 10 passage saying the sweep keeps rows (%s) is not reported', (_label, passage) => {
      expect(sweepDeleteClaims(withTest10Passage(readme(), passage))).toEqual([])
    })

    test('the old Test 10 passage lacks every element', () => {
      expect(test10PassageProblems(withTest10Passage(readme(), OLD_TEST_10_PASSAGE))).toEqual(TEST_10_SWEEP_ELEMENTS.map(([element]) => `lacks: ${element}`))
    })

    test.each([
      ['the sweep kills live rows', "Test 10's start sweep deletes no row and records the key of every row whose persona is absent as retired, so every row stays."],
      ['it deletes none', "Test 10's start sweep kills each live stray and records the key of every row whose persona is absent as retired, so every row stays."],
      ["it records absent personas' keys as retired", "Test 10's start sweep kills each live stray and deletes no row, so every row stays."],
      ['the rows earlier scripts leave stay', "Test 10's start sweep kills each live stray, deletes no row and records the key of every row whose persona is absent as retired."],
    ])('a Test 10 passage without "%s" is reported', (element, passage) => {
      expect(test10PassageProblems(withTest10Passage(readme(), passage))).toEqual([`lacks: ${element}`])
    })

    test('a README with no Test 10 passage, or two, is reported', () => {
      expect(test10PassageProblems(withTest10Passage(readme(), 'Test 12 starts live.'))).toEqual(['0 passages name Test 10 and the start sweep, expected 1'])
      const twice = `${readme()}\n\nTest 10's start sweep kills live strays.\n`
      expect(test10PassageProblems(twice)).toEqual(['2 passages name Test 10 and the start sweep, expected 1'])
    })
  })
})

// ---------------------------------------------------------------------------
// the README describes both channel modes. cases above pin the key tables, both
// complete examples and the in-place row; these pin the rest.
// ---------------------------------------------------------------------------

/** The channel-modes page (`CHANNEL_MODES_DOC`), the page after the server settings. */
const CHANNEL_MODES_HEADING = '# Channel modes'
const SERVER_SETTINGS_HEADING = '# Server settings'
const WHAT_EACH_MODE_SERVES_HEADING = '## What each mode serves'
/** The security subsection, read before turning open mode on, so right after what each mode serves. */
const WHO_CAN_REACH_HEADING = '## Who can reach a persona in open mode'
const TURNING_OPEN_MODE_HEADING = '## Turning open mode on or off'
const DELIVERY_VALUES_HEADING = '## Delivery values in both modes'
const THREADS_HEADING = '## Threads in `thread_hybrid` channels'
const PROMPTS_IN_BOTH_MODES_HEADING = '## Permission prompts in both modes'
/** The page's sections, in order: what each mode serves, the security section, the switch, the delivery values, threads, prompts and the open-mode example. */
const CHANNEL_MODES_SUBSECTIONS = [WHAT_EACH_MODE_SERVES_HEADING, WHO_CAN_REACH_HEADING, TURNING_OPEN_MODE_HEADING, DELIVERY_VALUES_HEADING, THREADS_HEADING, PROMPTS_IN_BOTH_MODES_HEADING, OPEN_MODE_EXAMPLE_HEADING] as const
/** The threads section's own sections, in order. */
const THREADS_SUBSECTIONS = ['### Joining a thread', '### Staying in a thread', '### Starting over'] as const
/** The upgrade guidance's broader link to configuration rejections. */
const CONFIGURATION_REJECTIONS_LINK = `[Configuration rejections](${relative('docs', DEBUG_SKILL_FILE)}#configuration-rejections)`
/** The removed-key explanation links directly to the skill's replacement guidance. */
const REMOVED_CONFIGURATION_KEYS_LINK = `[Removed configuration keys](${relative('docs', DEBUG_SKILL_FILE)}#${headingSlug(REMOVED_KEYS_EXCEPTION.heading.replace(/^#+ /, ''))})`

/** The downgrade section, under `## Migration` right after "Upgrading to personas". */
const DOWNGRADE_HEADING = '### Downgrading to an earlier release'

/** Other README headings the rows read. */
const RELOAD_HEADING = '# Reload'
const TOOLS_HEADING = '## Tools'
const README_TITLE_HEADING = '# Claude Slack Channel Bots'

/** A heading's anchor, `(#<slug>)`, as a same-file link target. */
function anchorLink(heading: string): string {
  return `(#${headingSlug(heading.replace(/^#+ /, ''))})`
}

/**
 * Setting names, values and defaults the rows name, each tied to the
 * loader's exported sets by `satisfies` (a rename fails the typecheck) or
 * imported; the switch is `MODE_SWITCH_SETTING` (src/reload-plan.ts).
 */
const CHANNELS_KEY = 'channels' satisfies (typeof PERSONA_ENTRY_KEYS)[number]
const PROMPTS_KEY = 'permission_prompts' satisfies (typeof PERSONA_ENTRY_KEYS)[number]
const DM_KEY = 'dm' satisfies (typeof PERSONA_ENTRY_KEYS)[number]
const DELIVERY_KEY = 'delivery' satisfies (typeof CHANNEL_ENTRY_KEYS)[number]
const DM_CONTACT = `${DM_KEY}.${'contact' satisfies (typeof PERSONA_DM_KEYS)[number]}`
const DM_ENABLED = `${DM_KEY}.${'enabled' satisfies (typeof PERSONA_DM_KEYS)[number]}`
const INVITED_DESTINATION = `${REMOVED_SECTION_KEY}.${INVITED_DESTINATION_KEY}`
const MENTIONS = 'mentions' satisfies (typeof DELIVERY_MODES)[number]
const ALL = 'all' satisfies (typeof DELIVERY_MODES)[number]
const OFF = 'off' satisfies (typeof DELIVERY_MODES)[number]
const THREAD_HYBRID = 'thread_hybrid' satisfies (typeof DELIVERY_MODES)[number]
const THREAD_VIA = 'thread' satisfies Via
const RESUME_KEY = 'resume_enabled' satisfies (typeof PERSONA_TOP_LEVEL_KEYS)[number]
const QUEUED_ACK_KEY = 'queued_ack_reaction' satisfies (typeof PERSONA_TOP_LEVEL_KEYS)[number]
// Retired names have no public source constant; the current authority is CHANNEL_DELIVERY_FILE_NAME.
const LEGACY_DELIVERY_FILE = 'channel-delivery.json'
const REMOVED_MODE_KEY = 'allow_invited_channels'
const UPGRADE_HEADING = '### Upgrading from 0.18.x'
const AGENT_DELIVERY_UPGRADE_HEADING = '### Upgrading to per-Bot Agent Delivery'
const UPGRADE_ANCHOR = headingSlug(UPGRADE_HEADING.replace(/^#+ /, ''))
const REINSTALL_ANCHOR = headingSlug('Update and reinstall an existing app')
const CONFIG_REVIEW_FILES = [CONFIG_FILE_NAME, CHANNEL_DELIVERY_FILE_NAME,
  ...[REVIEW_REQUEST_SUFFIX, PENDING_FILE_SUFFIX, APPLY_FILE_SUFFIX].map(suffix => CONFIG_FILE_NAME + suffix)]
const memoryNotSavedTitle = () => noticeTitle(buildThreadMemoryNotSavedNotice('persona', [], '/memory', 'write', 'unavailable'))
const memoryUnreadableTitle = () => noticeTitle(buildThreadMemoryUnreadableNotice('persona', [], '/memory'))
const memoryRecoveredTitle = () => noticeTitle(buildThreadMemoryRecoveredNotice('persona', []))
const memoryChangedTitle = () => noticeTitle(buildThreadMemoryChangedWhileStoppedNotice('persona', [], 'unclean'))
const joinsLostTitle = () => noticeTitle(buildThreadMemoryJoinsLostNotice({ name: 'persona', key: 'persona' }, { threads: [], messages: [] }).text)
const sharedStateUnresolvedTitle = () => noticeTitle(buildSharedStateUnresolvedNotice('persona', { channels: [] }, 'unsynced', '/authority'))
const membershipEvidenceUnresolvedTitle = () => noticeTitle(buildMembershipEvidenceUnresolvedNotice('persona', { channels: [] }, { problem: 'deadline' }))
const sharedStateRecoveredTitle = () => noticeTitle(buildSharedStateRecoveredNotice('persona', { channels: [] }, 'repair'))
const RECEIVE_ALL_SHARED = 'receive_all_shared' satisfies Via
/** `"dm"`, as the README writes the destination value in a code span. */
const DM_VALUE = code(JSON.stringify(DM_DESTINATION))
const SWITCH = code(MODE_SWITCH_SETTING)
const TOOL = code(SET_CHANNEL_DELIVERY_TOOL)
const INVALID = code(INVALID_PREFIX.replace(/:$/, ''))

/** The five tools that take a target; with `set_channel_delivery`, the tools table's six rows. */
const TARGETING_TOOLS = ['reply', 'react', 'edit_message', 'fetch_messages', 'download_attachment'] as const

/** A README section's flattened text (a row's passage). */
const readmeSection = (heading: HeadingMatch) => sectionOf(USER_DOCS_NAME, heading)

/** The body between the README title and its first section, also used for in-memory edits. */
function readmeIntroductionBody(text: string): string {
  const body = requiredSection(text, README_TITLE_HEADING, USER_DOCS_NAME)
  const firstSection = headings(body)[0]
  return body.split('\n').slice(0, firstSection?.line).join('\n')
}

/** Only introductory prose, regardless of paragraph breaks; later sections cannot supply missing facts. */
const readmeIntroduction = (text: string) => flat(splitFences(readmeIntroductionBody(text)).prose)

/** `text` with its README introduction split into a paragraph per sentence and wrapped at every space outside code spans: formatting only. */
const wrappedIntroduction = (text: string) => {
  const body = readmeIntroductionBody(text)
  const wrapped = body.replace(/\. /g, '.\n\n').split('`').map((part, i) => (i % 2 === 1 ? part : part.replace(/ /g, '\n'))).join('`')
  return text.replace(body, () => wrapped)
}

/** `literal` found in raw Markdown however it is wrapped (`rawGapSource`), for in-memory edits of a flattened passage. */
const rawLiteral = (literal: string) => new RegExp(rawGapSource(escapeRegExp(literal)))

/** The one line of the README section under `heading` that opens a table row with `| <prefix>`; throws unless exactly one does (a row's passage). */
const tableRowOf = (heading: HeadingMatch, prefix: string) => (text: string) => {
  const rows = requiredSection(text, heading, USER_DOCS_NAME).split('\n').filter((line) => line.startsWith(`| ${prefix}`))
  if (rows.length !== 1) throw new Error(`${USER_DOCS_NAME} ${String(heading)}: ${rows.length} table rows open with "| ${prefix}", expected 1`)
  return rows[0]
}

/** The receiving table's row of `via` (its Kind cell `VIA_ROWS[via]`) (a row's passage). */
const kindRowOf = (via: Via) => tableRowOf(RECEIVING_HEADING, `${VIA_ROWS[via]} |`)

/** The tools table's row of `tool` (a row's passage). */
const toolRowOf = (tool: string) => tableRowOf(TOOLS_HEADING, `${code(tool)} |`)

/** Numbered downgrade steps with their indented continuations, flattened and with link targets dropped. */
function downgradeSteps(readme: string): string[] {
  const steps: string[][] = []
  let current: string[] | undefined
  for (const line of requiredSection(readme, DOWNGRADE_HEADING, USER_DOCS_NAME).split('\n')) {
    if (/^\d+\. /.test(line)) {
      current = [line]; steps.push(current)
    } else if (current) {
      if (line.trim() === '' || /^[ \t]/.test(line)) current.push(line)
      else current = undefined
    }
  }
  return steps.map(lines => linkTexts(flat(lines.join('\n')).trim()))
}

/** The re-upgrade paragraph, optionally split immediately before its bridge actions; link targets dropped unless `links`. */
function downgradeReupgrade(text: string, links = false): string {
  const paragraphs = requiredSection(text, DOWNGRADE_HEADING, USER_DOCS_NAME).trim().split(/\n\s*\n/)
  const starts = paragraphs.flatMap((p, i) => p.startsWith('**To upgrade again:**') ? [i] : [])
  if (starts.length !== 1) throw new Error('downgrade has no unique re-upgrade passage')
  const start = starts[0]
  const continuation = paragraphs[start + 1]
  const passage = flat([paragraphs[start], ...(continuation?.startsWith('On the running bridge,') ? [continuation] : [])].join('\n\n'))
  return links ? passage : linkTexts(passage)
}

/** Downgrade step `n` (a row's passage); throws when the `n`th numbered step is missing or not numbered `n`. */
const downgradeStep = (n: number) => (readme: string) => {
  const step = downgradeSteps(readme)[n - 1]
  if (step === undefined || !step.startsWith(`${n}. `)) throw new Error(`${USER_DOCS_NAME} "${DOWNGRADE_HEADING}": no step ${n} in place`)
  return step
}

/** Downgrade step `n`'s sentences (its numbered line and indented continuations), with link targets dropped. */
function downgradeStepSentences(text: string, n: number): string[] {
  const lines = requiredSection(text, DOWNGRADE_HEADING, USER_DOCS_NAME).split('\n')
  const start = lines.findIndex(line => line.startsWith(`${n}. `))
  if (start === -1) throw new Error(`${USER_DOCS_NAME} "${DOWNGRADE_HEADING}": no step ${n} in place`)
  const end = lines.findIndex((line, i) => i > start && line.trim() !== '' && !/^[ \t]/.test(line))
  return sentencesOf(lines.slice(start, end === -1 ? undefined : end).join('\n')).map(linkTexts)
}

/**
 * Phase 2's one removal of `agent_delivery` with `busy_send_timing`: the
 * existing delivery/timing removal, which only a target of 0.19.4 or earlier
 * needs. Read sentence by sentence, so it never runs into the 0.19.5 clause.
 */
function downgradeRemovalInstruction(text: string): string {
  const matches = downgradeStepSentences(text, 2)
    .flatMap(sentence => [...sentence.matchAll(/\bRemove\s+[^;]+?\bfrom every (?:Claude )?Bot\b[^;]*(?:;|$)/gi)].map(match => match[0]))
    .filter(instruction => codeSpans(instruction.split(/\bfrom every (?:(?:Claude )?Bot|persona entry)\b/i)[0]).includes('agent_delivery'))
  if (matches.length !== 1) throw new Error(`expected one phase 2 persona-removal instruction for agent_delivery, found ${matches.length}`)
  return matches[0]!
}

/**
 * The parts of phase 2's clause for going back to 0.19.5, the release before
 * this one (the Managing Intelligence's Q2 answer and its codex_home ruling,
 * Task t2.1yd.7f.ob `## Decisions`): what each says and the pattern that
 * finds it. Each part is the one phase 2 sentence its pattern matches.
 */
const DOWNGRADE_0195_PARTS = {
  target: ['names 0.19.5 as the release to go back to', /\bto go back to 0\.19\.5\b/i],
  codexBots: ['removes every Codex Bot', /\bremove every Codex Bot\b/i],
  agent: ['removes `agent` from every remaining Bot', /\bremove `agent` from every remaining Bot\b/i],
  keysInstruction: ['removes the per-Bot keys 0.19.5 lacks from every remaining Bot', /\bremove ((?:`[^`]+`(?:,? and |, ))+`[^`]+`) from every remaining Bot\b/i],
  kept: ['says 0.19.5 accepts `agent_delivery` and `busy_send_timing`', /\b0\.19\.5 accepts `agent_delivery` and `busy_send_timing`/i],
  verify: ['verifies the applied configuration no longer holds `agent` before installing 0.19.5', /\bverify the applied configuration no longer holds `agent`.*\bbefore installing 0\.19\.5\b/i],
  pointer: ['names 0.19.4 or earlier', /\b0\.19\.4 or earlier\b/i],
} as const satisfies Record<string, readonly [string, RegExp]>
type DowngradeTo0195Part = keyof typeof DOWNGRADE_0195_PARTS
type DowngradeTo0195Clause = Record<DowngradeTo0195Part, string> & { keys: string[] }

/** Phase 2's 0.19.5 clause, each part its one sentence, and the per-Bot keys it names; throws when a part is missing or repeated. */
function downgradeTo0195Clause(text: string): DowngradeTo0195Clause {
  const sentences = downgradeStepSentences(text, 2)
  const parts = Object.fromEntries(Object.entries(DOWNGRADE_0195_PARTS).map(([part, [what, pattern]]) => {
    const found = sentences.filter(sentence => pattern.test(sentence))
    if (found.length !== 1) throw new Error(`expected one phase 2 sentence that ${what}, found ${found.length}`)
    return [part, found[0]!]
  })) as Record<DowngradeTo0195Part, string>
  return { ...parts, keys: codeSpans(parts.keysInstruction.match(DOWNGRADE_0195_PARTS.keysInstruction[1])![1]!) }
}

/** A numbered procedure step, including nested bullets and continuation lines. */
const upgradeStep = (n: number) => (text: string): string => {
  const steps = requiredSection(text, UPGRADE_HEADING, RUNBOOK_DOC).split(/\n(?=\d+\. )/).slice(1)
  const step = steps[n - 1]
  if (step === undefined || !step.startsWith(`${n}. `)) throw new Error(`upgrade has no step ${n} in place`)
  return flat(step)
}

const UPGRADE_ROWS: readonly DocRow[] = [
  ['Upgrade: stop old writes before installing or preparing', upgradeStep(1), [
    ci('Disable autostart'), code(`claude-slack-channel-bots ${CLI_COMMAND_STOP_BOTS}`), ci("old package's"),
    ci('verify it succeeds before installing'), ci('without starting it'), ci('Keep services and bots stopped'),
  ]],
  ['Upgrade: preserve old files and pending intent as manual references', upgradeStep(2), [
    ci('outside the state directory'), ...[CONFIG_FILE_NAME, CHANNEL_DELIVERY_FILE_NAME, LEGACY_DELIVERY_FILE, CONFIG_FILE_NAME + PENDING_FILE_SUFFIX].map(code),
    ci('edited, unconfirmed'), ci('keeping their bytes and dates'), ci('manual references only'),
    ci(`this release never reads ${code(LEGACY_DELIVERY_FILE)}`), ci('refuses removed configuration keys'),
    REMOVED_CONFIGURATION_KEYS_LINK,
  ]],
  ['Upgrade: prepare both baseline files before the first start', upgradeStep(3), [
    ci('Start from the preserved applied configuration'),
    ci(`(${code(CHANNEL_DELIVERY_FILE_NAME)}) when present, otherwise the preserved ${code(CONFIG_FILE_NAME)}`),
    ci('retaining its unrelated settings and defaults'),
    ci('same complete current-format configuration'), code(CONFIG_FILE_NAME), code(CHANNEL_DELIVERY_FILE_NAME),
    ci('before the first start'), ci('adopted as the applied baseline'), ci('Keep the reference copies untouched'),
  ]],
  ['Upgrade: choose the mode and transfer or retire every old choice deliberately', upgradeStep(3), [
    code(`${MODE_SWITCH_SETTING}: "strict"`), code('"open"'), ci('whatever the starting mode'),
    ci('For every channel in either old source'), ci('deliberately transfer its value'),
    ci(`that configuration or the preserved reference ${code(LEGACY_DELIVERY_FILE)}`),
    ci(`one shared ${code(CHANNELS_KEY)} list or retire it, including ${code(OFF)}`),
    ci('never infer writer order from file dates'), ci('active in strict mode once membership is verified'),
    ci(`explicit ${code(OFF)} stays silent`),
  ]],
  ['Upgrade: join defaults and another persona destination keep their meaning', upgradeStep(3), [
    ci('unlisted, newly verified member'), ci(`${code(OFF)} in strict or ${code(MENTIONS)} in open`),
    ci("another persona's destination channel applies as written"),
  ]],
  ['Upgrade: choose one explicit permission destination', upgradeStep(3), [
    ci(`one ${code(PROMPTS_KEY)} destination per persona when old destinations differ`),
    ci('everyone in the chosen channel sees its prompts and notices'), code(DM_CONTACT),
    ci('formerly implicit DM now needs explicit'), code(`${PROMPTS_KEY}: "${DM_DESTINATION}"`),
    code(`${DM_ENABLED}: true`), ci('a channel destination must be listed'),
  ]],
  ['Upgrade: resolve inactive identities and start with no joined threads', upgradeStep(3), [
    ci('every reference from an inactive, removed or renamed persona, or another app identity'),
    ci('an explicit disposition'), ci('nothing is inherited silently'), code(THREAD_HYBRID), ci('upgrade carries no Joined Threads'),
  ]],
  ['Upgrade: pending edits stay separate and queues retain accepted facts', upgradeStep(3), [
    ci(`set aside the edited ${code(CONFIG_FILE_NAME)}'s unconfirmed differences as pending intent before reconciling channel choices`),
    ci('pending channel, mode, credential-location and unrelated edits separately for later review'),
    ci('starting confirms none of them'), ci('Leave queues in place'), ci('original text, queued emoji and reminder facts'),
  ]],
  ['Upgrade: refuse and correct invalid or interrupted preparation without changing state', upgradeStep(4), [
    ci('interrupted pair'), ci('invalid value or destination'), ci('removed key can refuse the start'),
    ci('without changing the baseline or queues'), ci('error identifies the invalid setting'),
    ci('removed-key error names its replacement'), ci('Correct both baseline files and retry'),
    ci('unreadable old reference requires an explicit replacement choice'),
  ]],
  ['Upgrade: update and reinstall each existing app once with recorded verification', upgradeStep(5), [
    ci('every existing app and reinstall once'), code('slack-app-manifest.yml'), ...MEMBERSHIP_REQUIRED_SUBSCRIPTIONS.map(code),
    `(${relative('docs', WIZARD_FILE)}#${REINSTALL_ANCHOR})`, ci('Inspect the current app'),
    ci('once its persona runs, record that evidence'), ci('read back setup and inventory separately'),
    ci('new manifest install needs no extra reinstall'),
  ]],
  ['Upgrade: startup catches up membership with both downtime outcomes', upgradeStep(6), [
    ci('Continue with bridge preparation and the coordinated install'), '(#upgrading-to-per-bot-agent-delivery)',
    ci('do not start current CSCB before that install completes'), ci('Startup membership catch-up'), ci('changes while stopped and memberships neither old source held'),
    ci('A leave still absent at start is found'), ci('a leave and rejoin wholly during downtime'),
    ci('with no evidence of absence, is not reconstructed'), ci('channel keeps its value'),
    ci('record and readback on the running persona'),
  ]],
  ['Upgrade: restore pending edits through ordinary preview and confirmation', upgradeStep(7), [
    ci('Restore wanted pending edits as ordinary edits'), ci('read the new preview and confirm it'),
    '(reload.md#editing-the-configuration)', '(reload.md#confirming-a-change)',
  ]],
]

/** Four ordered phases retain the current files and restore the earlier baseline. */
const R55_DOWNGRADE_ROWS: readonly DocRow[] = [
  ['Downgrading: step 1 stops intake and drains received items, or explicitly accepts loss', downgradeStep(1), [
    ci(`change every ${code(THREAD_HYBRID)} channel to another delivery value and confirm`),
    () => ci(`wait until every *${memoryNotSavedTitle()}* or *${memoryUnreadableTitle()}* report has been followed by *${memoryRecoveredTitle()}*`),
    ci(`then restart once with ${code(`claude-slack-channel-bots ${CLI_COMMAND_CLEAN_RESTART} --server`)} to tidy the queues at start`),
    /stop sending/i, /server\.log/, /every received (?:item|message)[^.]*delivered/i,
    /(?:accept|accepting)[^.]*undelivered messages[^.]*lost/i,
  ]],
  ['Downgrading: step 2 disables resume and confirms the last-applied configuration on this release', downgradeStep(2), [
    /(?:this|current) release/i, /`resume_enabled`[^.]*`false`/, /confirm/i, /last-applied/,
    /Remove.{0,32}`busy_send_timing`.{0,32}`agent_delivery`.{0,24}every Bot/i, /`config\.json`(?:\s+[\w-]+){0,2}\s+edit\b/i, DOC_SAME_EDIT,
    /pending.{0,24}preview/i, /confirm.{0,32}running.{0,24}timing-capable release/i,
    /Verify `config\.json\.last-applied`.{0,24}no longer.{0,24}either key/i, /before.{0,24}earlier loader.{0,24}either file/i,
    /Remove.{0,200}preview.{0,32}confirm.{0,80}Verify `config\.json\.last-applied`.{0,80}before.{0,24}earlier loader.{0,24}either file/i,
    /Confirm.{0,24}removal.{0,24}bridge.{0,24}only.{0,24}inputs.{0,24}already load/i, /bridge.{0,80}without timing/i,
  ]],
  ['Downgrading: remove persona prompt overrides, confirm and check the applied record before rollback', downgradeStep(2), [
    /Remove[^;]*`append_system_prompt_file`[^;]*from every (?:(?:remaining|Claude) )?Bot/i,
    /Remove[^;]*`system_prompt_mode`[^;]*from every (?:(?:remaining|Claude) )?Bot/i,
    /from every (?:Claude )?Bot[^.]*`config\.json` edit[.;] read the pending (?:ordinary )?preview and confirm on this running/i,
    /verify `config\.json\.last-applied` contains neither persona prompt key\b/i,
    /never hand.edit/i, /(?:do not|never)[^.]*remove[^.]*top.level defaults/i,
  ]],
  ['Downgrading: step 3 stops bots before installing the earlier build and restoring its Claude pin', downgradeStep(3), [
    ci('disable autostart'), ci('check success'), /stop --stop-bots/,
    /install[^.]*(?:earlier|older|previous) build/i, /restore[^.]*Claude Code[^.]*pin/i,
    /stop --stop-bots[\s\S]*?install the earlier build[\s\S]*?restore the earlier build's required Claude Code version pin/i,
  ]],
  ['Downgrading: step 3 saves current files before restoring AD and installing the earlier build', downgradeStep(3), [
    ci('while stopped, preserve'), code(CONFIG_FILE_NAME), code(CHANNEL_DELIVERY_FILE_NAME),
    ci('outside the state directory as a current-format starting baseline'),
    ci('phase 2 removed delivery choices, so it is not delivery-ready'),
    /bridge-loadable.{0,24}neither `agent_delivery`.{0,24}`busy_send_timing`/i,
    /Keep.{0,32}per-Bot timing preferences/i, /timing preferences.{0,200}separately.{0,24}intent, not confirmation authority/i,
    code(CONFIG_FILE_NAME + REVIEW_REQUEST_SUFFIX), code(CONFIG_FILE_NAME + PENDING_FILE_SUFFIX), code(CONFIG_FILE_NAME + APPLY_FILE_SUFFIX),
    ci('unconfirmed config differences separately as intent, not confirmation authority'),
    /while stopped, preserve[\s\S]*?Restore AD:[\s\S]*?restore the earlier CSCB's compatible AD[\s\S]*?install the earlier build/i,
  ]],
  ['Downgrading: step 3 restores the earlier compatible AD and store with all callers stopped', downgradeStep(3), [
    ci('remove daily expire'), ci('reconcile rows'), ci('check sessions'),
    ci("apply the current installation's existing-AD shutdown/backup checks"),
    ci('independently verifying process exit before restoration'),
    ci("restore the earlier CSCB's compatible AD, registrations and matching store"),
    ci('preserving external DB/WAL/SHM copies and later-write-loss precautions'),
    ci(`the historical ${PHASE1_FLOOR_VERSION} directory-move recipe applies only to that transition`),
    ci('Keep daily expire off until successful re-upgrade'),
  ]],
  ['Downgrading: step 3 delegates only applicable AD shutdown/backup and restoration', readmeSection(DOWNGRADE_HEADING), [
    '](#step-2-remove-the-daily-expire-from-the-sweep-schedule)',
    '](#step-4-wait-for-the-new-rows-to-end)',
    '](#step-5-check-for-leftover-persona-sessions)',
    '](#upgrading-to-per-bot-agent-delivery)',
    `](https://github.com/gabemahoney/agent-director/blob/v${INSTALL_PAIR_AD_VERSION}/docs/operator-actions.md#going-back-to-the-previous-release)`,
  ]],
  ['Downgrading: step 3 excludes the runbook CSCB steps and keeps startup in phase 4', downgradeStep(3), [
    ci('CSCB/autostart off until phase 4'), ci('these phases replace historical rollback steps 8/9'),
  ]],
  ['Downgrading: step 3 installs and validates the earlier resume-disabled baseline', downgradeStep(3), [
    ci('install the earlier build'), ci('validate old-reference copies'),
    code(`${RESUME_KEY}: false`), ci("phase 2's precautions"),
    ci('using that release before restoring them as'), code(CONFIG_FILE_NAME), code(CHANNEL_DELIVERY_FILE_NAME),
    ci('Keep current request/pending/apply files out of the state directory'),
  ]],
  ['Downgrading: step 3 requires bridge confirmation before current CSCB may serve', downgradeReupgrade, [
    ci("On the running bridge, perform step 2's fresh per-Bot choices, config-only edits and preview/confirmation"),
    ci('then steps 3–4'), ci('coordinated current install'),
  ]],
  ['Downgrading: step 4 starts fresh with the target launch before restoring and confirming resume', downgradeStep(4), [
    /start[^.]*(?:earlier|older|previous) release/i, /(?:new|fresh) conversation/i, /channels/,
    ci('For 0.20.0 or 0.19.5, verify its MCP launch without `--channels`'),
    ci('require a channels launch only for a verified older target that uses it'),
    /no configuration load error[\s\S]*Only then set `resume_enabled`[\s\S]*confirm the change[\s\S]*After the fresh start and resume confirmation succeed, re-enable CSCB's autostart/i,
    /`resume_enabled`[^.]*(?:back|`true`)[^.]*confirm/i,
    ci("After the fresh start and resume confirmation succeed, re-enable CSCB's autostart (operator action)"),
  ]],
  ['Downgrading: re-upgrade verifies AD before current CSCB and restores automation after startup', downgradeReupgrade, [
    ci("disable automation and use the still-installed earlier release's checked `stop --stop-bots`"),
    ci("then apply step 3's existing-AD shutdown/backup checks"),
    ci('to restore/verify bridge-compatible AD with its own store/registrations'),
    ci('install the 0.19.4 bridge against exact stopped baseline copies'),
    ci("keep phase 3's pending intent aside without replaying a confirmation gesture"),
    ci("On the running bridge, perform step 2's fresh per-Bot choices, config-only edits and preview/confirmation"),
    ci('`reload-applied`/applied-value verification'),
    /restore\/verify bridge-compatible AD[\s\S]*?install the 0\.19\.4 bridge[\s\S]*?On the running bridge[\s\S]*?preview\/confirmation with `reload-applied`\/applied-value verification, then steps 3–4's coordinated current install/i,
    /service\/Conversation checks before autostart\/\[?daily expiry/i,
    /baseline copies.{0,32}neither `agent_delivery`.{0,24}`busy_send_timing`/i,
    /coordinated current install.{0,80}service\/Conversation checks.{0,160}Only after.{0,24}timing-capable release.{0,24}serving.{0,32}restore/i,
    /restore.{0,24}`busy_send_timing`.{0,24}Busy Send Bots/i,
    /`busy_send_timing`.{0,80}`config\.json`.{0,40}fresh.{0,24}preview.{0,24}confirmation/i,
    /timing.{0,24}next fresh start or resume/i, /resume.{0,24}keeping.{0,16}Conversation/i,
    ci('A Conversation phase 4 intentionally replaced is not recovered'),
  ]],
  ['Downgrading: re-upgrade reschedules daily expire through switch-over step 11', readmeSection(DOWNGRADE_HEADING), [
    '](#step-11-schedule-the-daily-expire)',
  ]],
]

const DOWNGRADE_STATE_ROWS: readonly DocRow[] = [
  ['Downgrading: restore the earlier format from preserved upgrade references', readmeSection(DOWNGRADE_HEADING), [
    ci(`cannot use ${code(MODE_SWITCH_SETTING)}, the shared list or ${code(THREAD_HYBRID)}`),
    ci('old-reference copies'), `(#${UPGRADE_ANCHOR})`, ci('which contain no later changes'),
    ci(`${code(LEGACY_DELIVERY_FILE)} is stale and never read by current CSCB`),
  ]],
  ['Downgrading: keep current files and restore validated old copies while stopped', downgradeStep(3), [
    ci('while stopped, preserve'), code(CONFIG_FILE_NAME), code(CHANNEL_DELIVERY_FILE_NAME),
    ci('outside the state directory as a current-format starting baseline'),
    ci('phase 2 removed delivery choices, so it is not delivery-ready'),
    code(CONFIG_FILE_NAME + REVIEW_REQUEST_SUFFIX), code(CONFIG_FILE_NAME + PENDING_FILE_SUFFIX), code(CONFIG_FILE_NAME + APPLY_FILE_SUFFIX),
    ci('unconfirmed config differences separately as intent, not confirmation authority'),
    ci('validate old-reference copies'), code(`${RESUME_KEY}: false`), ci("phase 2's precautions"),
    ci('using that release before restoring them as'), ci('Keep current request/pending/apply files out of the state directory'),
  ]],
  ['Downgrading: keep the queued reaction precaution for targets without it', readmeSection(DOWNGRADE_HEADING), [
    ci(`If the target release does not support ${code(QUEUED_ACK_KEY)}, remove it from ${code(CONFIG_FILE_NAME)}`),
    ci(`confirm while the current server is running, and verify it is absent from ${code(CHANNEL_DELIVERY_FILE_NAME)}`),
  ]],
  ['Downgrading: only verified targets without Thread Memory leave files and deliver waiting replies as ordinary messages', readmeSection(DOWNGRADE_HEADING), [
    ci('0.20.0 and 0.19.5 read retained Thread Memory journals and their seal even after `thread_hybrid` is removed'),
    ci('Only a verified older target without Thread Memory ignores it and leaves its files alone'),
    ci('delivers as ordinary messages replies still waiting for a thread decision'),
    ci('or decided since the queue was last tidied'),
    ci("sets aside those decisions' records as unreadable"), ci('logs each in `server.log`, with no alert'),
  ]],
  ['Downgrading: upgrading again restores current inputs and reports changed memory when evidenced', readmeSection(DOWNGRADE_HEADING), [
    ci("keep phase 3's pending intent aside without replaying a confirmation gesture"),
    ci('review pending intent afresh afterward'),
    () => ci(`After running a verified older target without Thread Memory, expect *${memoryChangedTitle()}* when the retained journal/seal evidence warrants it`),
    ci('neither a 0.20.0 nor a 0.19.5 round trip alone requires that report'),
  ]],
]

/** The troubleshooting entries names, by their titles. */
const SILENT_INVITED_TITLE = 'A persona is silent in a channel it was invited to'
const RECEIVES_EVERYTHING_TITLE = 'A persona receives every message in a channel'
const UNCLAIMED_ENTRY_TITLE = 'Messages in a channel no persona is configured into are not delivered'

/** The sample persona the preview lines are rendered with: `toolTextSample()`'s name and key (from `makePersona`). */
function previewSample(): { name: string; key: string } {
  const { name, key } = toolTextSample()
  return { name, key }
}

/**
 * The switch's preview line as README "Reading the preview" and the wizard's
 * Step 10 quote it: `modeSwitchLine` rendered for `mode`
 * with one persona, the mode replaced by `<mode>` and the persona list by
 * `…`. Each carrier's row reads the quote of each direction, so a carrier's
 * one quote stands for both only while both directions give the same text.
 * Called when a row runs; throws when the line renders no mode or list.
 */
function switchLineQuote(mode: ChannelMode): string {
  const line = modeSwitchLine(mode, [previewSample()])
  const at = line.lastIndexOf(', for ')
  if (at < 0 || !line.includes(` turns ${mode} mode on`)) throw new Error(`modeSwitchLine renders no mode or persona list: ${line}`)
  return `${line.slice(0, at).replace(` turns ${mode} mode on`, ' turns <mode> mode on')}, for …`
}

/**
 * The `persona-channel-delivery-set` cause as the channel-modes page quotes
 * it: `channelDeliverySetCause` with the channel as `<channel>`, the earlier
 * choice as every value it can name and the new one as `<value>`.
 */
function deliverySetCauseQuote(): string {
  type Value = (typeof DELIVERY_MODES)[number]
  const before = `<${[NO_STORED_CHOICE, ...DELIVERY_MODES].join('|')}>` as Value
  return channelDeliverySetCause('<channel>', before, '<value>' as Value, '<value>' as Value)
}

/** The ending of the switch's line when no persona is in both configurations (`modeSwitchLine` with none), from its last `;`. */
function switchLineNoPersonaEnding(): string {
  const line = modeSwitchLine('open', [])
  return line.slice(line.lastIndexOf(';'))
}

/** What a change plan holds besides `valid`: the effects a preview renders. */
type PreviewParts = Partial<Omit<ValidChangePlan, 'valid'>>

/** The valid change plan of exactly `parts`' effects: every other list empty, a change in effect. */
function previewPlan(parts: PreviewParts): ValidChangePlan {
  return {
    valid: true,
    refused: [],
    added: [],
    removed: [],
    destructive: [],
    inPlace: [],
    credentials: [],
    nextLaunch: [],
    unchanged: [],
    settings: [],
    noEffectiveChange: false,
    ...parts,
  }
}

/** The one line `renderPreviewLines` renders for `parts` after its header. Throws unless it renders exactly one. */
function previewLineOf(parts: PreviewParts): string {
  const lines = renderPreviewLines(previewPlan(parts))
  if (lines.length !== 2) throw new Error(`renderPreviewLines renders ${lines.length - 1} lines after its header, not 1: ${lines.join(' | ')}`)
  return lines[1]!
}

/** The debugging skill's placeholder persona, as its preview quotes name it (`"<name>" (key=<key>)`). */
const PLACEHOLDER_PERSONA: InheritingPersonaRef = { name: '<name>', key: '<key>', index: 0 }

/** The skill's placeholder persona list: the placeholder persona's ref, then `…`. */
function placeholderRefs(): string {
  return `${renderPersonaRef(PLACEHOLDER_PERSONA.name, PLACEHOLDER_PERSONA.key)}, …`
}

/**
 * What `renderPreviewLines` says after the inheritor list of a top-level
 * `setting` change that `inheritedBy` inherit, without its final `.`. Throws
 * unless the line is `server-wide setting <setting> changed: inherited by <refs>; …`.
 */
function inheritedClause(setting: NextLaunchSetting, inheritedBy: readonly InheritingPersonaRef[]): string {
  const line = previewLineOf({ settings: [{ name: setting, inheritedBy: [...inheritedBy] }] })
  const head = `server-wide setting ${setting} changed: inherited by ${inheritedBy.map((p) => renderPersonaRef(p.name, p.key)).join(', ')}; `
  if (!line.startsWith(head) || !line.endsWith('.')) throw new Error(`renderPreviewLines renders no inherited ${setting} line: ${line}`)
  return line.slice(head.length, -1)
}

/**
 * A top-level `setting` change's line for Claude inheritors as the debugging
 * skill's `### Pending changes` table quotes it: `renderPreviewLines`'s line,
 * the setting as `<name>` and the inheritors as the placeholder list.
 */
function inheritedLineQuote(setting: NextLaunchSetting): string {
  return `server-wide setting <name> changed: inherited by ${placeholderRefs()}; ${inheritedClause(setting, [PLACEHOLDER_PERSONA])}.`
}

/**
 * The mixed-inheritor clause of a top-level prompt-key change as the skill
 * quotes it: `renderPreviewLines`'s clause for one Claude and one Codex
 * inheritor, its Claude part as `for <Claude refs>: <Claude clause>` and the
 * Codex refs as `<Codex refs>`. Throws unless the builder gives the Claude
 * inheritor its Claude-only clause first.
 */
function mixedPromptClauseQuote(): string {
  const claude: InheritingPersonaRef = { name: '<a>', key: '<a>', index: 0 }
  const codex: InheritingPersonaRef = { name: '<b>', key: '<b>', index: 1, promptRequiresFreshConversation: true }
  const mixed = inheritedClause(PROMPT_SETTINGS[0], [claude, codex])
  const head = `for ${renderPersonaRef(claude.name, claude.key)}: ${inheritedClause(PROMPT_SETTINGS[0], [claude])}; for ${renderPersonaRef(codex.name, codex.key)}: `
  if (!mixed.startsWith(head)) throw new Error(`renderPreviewLines renders no Claude-then-Codex clause: ${mixed}`)
  return `for <Claude refs>: <Claude clause>; for <Codex refs>: ${mixed.slice(head.length)}`
}

/** A top-level `setting` change no persona inherits, as the skill quotes it: `renderPreviewLines`'s line, the setting as `<name>`. */
function noInheritorLineQuote(setting: NextLaunchSetting): string {
  const line = previewLineOf({ settings: [{ name: setting, inheritedBy: [] }] })
  const head = `server-wide setting ${setting} changed: `
  if (!line.startsWith(head)) throw new Error(`renderPreviewLines renders no ${setting} line: ${line}`)
  return `server-wide setting <name> changed: ${line.slice(head.length)}`
}

/**
 * The switch's line as the debugging skill's `### Pending changes` table
 * quotes it: `modeSwitchLine` for the placeholder persona, the mode as
 * `<open or strict>` and the list as the placeholder list. Throws unless both
 * directions give the same text, so the one quote stands for both.
 */
function switchReferenceQuote(): string {
  const ref = renderPersonaRef(PLACEHOLDER_PERSONA.name, PLACEHOLDER_PERSONA.key)
  const [open, strict] = (['open', 'strict'] as const).map((mode) => {
    const line = modeSwitchLine(mode, [{ name: PLACEHOLDER_PERSONA.name, key: PLACEHOLDER_PERSONA.key }])
    const ending = `, for ${ref}.`
    if (!line.endsWith(ending) || !line.includes(` turns ${mode} mode on`)) throw new Error(`modeSwitchLine renders no ${mode} mode or persona list: ${line}`)
    return `${line.slice(0, -ending.length).replace(` turns ${mode} mode on`, ' turns <open or strict> mode on')}, for ${placeholderRefs()}.`
  })
  if (open !== strict) throw new Error(`modeSwitchLine words the two directions differently: ${open} | ${strict}`)
  return open!
}

/** An added persona whose check failed, as the skill quotes it: `renderPreviewLines`'s line for the placeholder persona. */
function addedCannotCheckQuote(): string {
  return previewLineOf({ added: [{ ...PLACEHOLDER_PERSONA, cannotComeUp: undefined }] })
}

/** A credentials change whose bring-up state could not be read, as the skill quotes it: `renderPreviewLines`'s line after the persona, as `…: `. */
function credentialsCannotCheckQuote(): string {
  const line = previewLineOf({ credentials: [{ ...PLACEHOLDER_PERSONA, path: '<path>', credentialsBroken: undefined }] })
  const head = `persona ${renderPersonaRef(PLACEHOLDER_PERSONA.name, PLACEHOLDER_PERSONA.key)}: `
  if (!line.startsWith(head)) throw new Error(`renderPreviewLines renders no credentials line for the placeholder persona: ${line}`)
  return `…: ${line.slice(head.length)}`
}

/** The ending of a persona's `claude_config_dir` line whose check failed (`renderPreviewLines`'s), from its last `; `, without its final `.`. */
function folderCannotCheckEnding(): string {
  const line = previewLineOf({ nextLaunch: [{ ...PLACEHOLDER_PERSONA, own: ['claude_config_dir'], inherited: [], configDirUnresolvable: FACT_UNKNOWN }] })
  const at = line.lastIndexOf('; ')
  if (at < 0 || !line.endsWith('.')) throw new Error(`renderPreviewLines renders no claude_config_dir ending: ${line}`)
  return line.slice(at, -1)
}

/**
 * The debugging skill's `### Pending changes` table row (a row's passage)
 * whose quoted line starts with `quote()` up to the first `upTo` after
 * `after`: enough of the line to tell its row from its neighbours', so the
 * rest of the quote stays the row's to check. Throws when the quote has no
 * `upTo` after `after`.
 */
function quotedPreviewRowOf(quote: () => string, after: string, upTo: string): (text: string) => string {
  return (text) => {
    const line = quote()
    const from = line.indexOf(after)
    const at = from < 0 ? -1 : line.indexOf(upTo, from + after.length)
    if (at < 0) throw new Error(`the preview quote has no "${upTo}" after "${after}": ${line}`)
    return tableRowOf('### Pending changes', `\`${line.slice(0, at + upTo.length)}`)(text)
  }
}

/**
 * The reaction keys' timing, in the user docs and the debugging skill: a
 * confirmed change, own or inherited, takes effect at the persona's next
 * launch or the next server start, whichever comes first (`reactionTiming`),
 * and the preview lines that say so are `nextLaunchClause`'s. Rows of
 * `README_DEO_ROWS`, so each item is self-checked there.
 */
const REACTION_TIMING_ROWS: readonly DocRow[] = [
  ["Reading the preview: a persona's own reaction line, as nextLaunchClause renders it, for each reaction key", readmeSection('## Reading the preview'), [
    () => `\`${REACTION_SETTINGS[0]} changed: ${nextLaunchClause(REACTION_SETTINGS[0], 'own')}`,
    `\`${REACTION_SETTINGS[1]} changed: `,
  ]],
  ["debugging skill, Pending changes: a top-level reaction change's inherited line, as renderPreviewLines renders it, names both keys", quotedPreviewRowOf(() => inheritedLineQuote(REACTION_SETTINGS[0]), '…; ', ' or'), [
    () => code(inheritedLineQuote(REACTION_SETTINGS[0])),
    ...REACTION_SETTINGS.map(code),
  ]],
  ['What a confirmation applies: the Inherited defaults bullet gives the reaction keys their next-launch-or-server-start timing', unitOf(USER_DOCS_NAME, '## What a confirmation applies', '- **Inherited defaults.**'), [
    () => reactionKeysTiming(reactionTiming()),
  ]],
  ['When next-launch and server-wide changes take effect: the reaction keys take effect at the next launch or the next server start, whichever comes first', unitOf(USER_DOCS_NAME, '## When next-launch and server-wide changes take effect', "A persona's next launch happens"), [
    () => reactionKeysTiming(reactionTiming()),
  ]],
  ['Next-launch settings: the reaction keys are next-launch settings, taking effect at the next launch or the next server start', readmeSection('### Next-launch settings'), [
    ...REACTION_SETTINGS.map(code),
    () => ci(reactionTiming()),
  ]],
  ['Acknowledgement reactions: a confirmed change takes effect at the next launch or the next server start, whichever comes first', readmeSection('### Acknowledgement reactions'), [
    () => ci(reactionTiming()),
  ]],
  ['Troubleshooting: the acknowledgement-reaction entry checks the change has reached the persona at its next launch or the next server start', unitOf(USER_DOCS_NAME, '# Troubleshooting', '**Acknowledgement reaction missing or stuck**'), [
    () => ci(reactionTimingCore()),
  ]],
  ["debugging skill, the acknowledgement-reaction symptom: a confirmed change reaches a persona at its next launch or the next server start", sectionOf(REFERENCE_NAME, '### Symptom: Acknowledgement reaction missing or stuck'), [
    () => ci(reactionTiming()),
  ]],
  ["debugging skill, Pending changes: the own and inherited reaction lines, and a persona's claude_config_dir effect before its reaction effect, as nextLaunchClause renders them", sectionOf(REFERENCE_NAME, '### Pending changes'), [
    () => code(`…: ${REACTION_SETTINGS[0]} changed: ${nextLaunchClause(REACTION_SETTINGS[0], 'own')}.`),
    () => `; ${nextLaunchClause(REACTION_SETTINGS[0], 'top-level')}.\``,
    () => `claude_config_dir changed: ${nextLaunchClause('claude_config_dir', 'own')}; ${REACTION_SETTINGS[1]} changed: ${nextLaunchClause(REACTION_SETTINGS[1], 'own')}.\``,
  ]],
  ['debugging skill, Next-launch and server-wide settings: the reaction row takes effect at the next launch or the next server start, whichever comes first', tableRowOf('### Next-launch and server-wide settings', `${code(`${REACTION_SETTINGS[0]} changed`)} `), [
    code(`${REACTION_SETTINGS[1]} changed`),
    () => code(`takes effect at its ${reactionTimingCore()}`),
    () => ci(reactionTiming().slice(reactionTimingCore().length + ', '.length)),
  ]],
]

/**
 * The prompt keys' timing, in the user docs and the debugging skill: a
 * confirmed change, own or inherited, takes effect at the persona's next
 * launch, instance kept (`promptTiming`), and the preview lines that say so
 * are `nextLaunchClause`'s, the no-inheritor line `PROMPT_NO_INHERITOR_CLAUSE`.
 * Rows of `README_DEO_ROWS`, so each item is self-checked there.
 */
const PROMPT_TIMING_ROWS: readonly DocRow[] = [
  ["Reading the preview: a persona's own prompt-key line, as nextLaunchClause renders it, for each prompt key and both", readmeSection('## Reading the preview'), [
    () => `\`${PROMPT_SETTINGS[0]} changed: ${nextLaunchClause(PROMPT_SETTINGS[0], 'own')}\``,
    `\`${PROMPT_SETTINGS[1]} changed: …\``,
    `\`${PROMPT_SETTINGS.join(', ')} changed: …\``,
  ]],
  ["debugging skill, Pending changes: a top-level prompt-key change's inherited line, as renderPreviewLines renders it for Claude inheritors, names both keys and quotes the Codex-only and mixed clauses as it renders them", quotedPreviewRowOf(() => inheritedLineQuote(PROMPT_SETTINGS[0]), '…; ', ' ('), [
    () => code(inheritedLineQuote(PROMPT_SETTINGS[0])),
    ...PROMPT_SETTINGS.map(code),
    () => code(inheritedClause(PROMPT_SETTINGS[0], [{ ...PLACEHOLDER_PERSONA, promptRequiresFreshConversation: true }])),
    () => code(mixedPromptClauseQuote()),
  ]],
  ["debugging skill, Pending changes: a top-level prompt-key change no persona inherits, as renderPreviewLines renders it with PROMPT_NO_INHERITOR_CLAUSE, names both keys", quotedPreviewRowOf(() => noInheritorLineQuote(PROMPT_SETTINGS[0]), 'recorded; ', ';'), [
    () => {
      const quote = noInheritorLineQuote(PROMPT_SETTINGS[0])
      if (!quote.includes(PROMPT_NO_INHERITOR_CLAUSE)) throw new Error(`the no-inheritor line does not hold PROMPT_NO_INHERITOR_CLAUSE: ${quote}`)
      return code(quote)
    },
    ...PROMPT_SETTINGS.map(code),
  ]],
  ["Reading the preview: the inherited-default row summarizes the change, names Claude's claude_config_dir and links the effects table and the full catalogue of its variants", tableRowOf('## Reading the preview', `${code('server-wide setting … inherited by …')} |`), [
    ci('A changed top-level default, listing the affected inheritors'),
    ci('`claude_config_dir` applies only to Claude'),
    ci('Own overrides remain unchanged'),
    ci('Prompt and reaction timing follows'),
    '[the effects table](#what-a-confirmation-applies)',
    '[full preview catalogue](../skills/debug-slack-channel-bots/SKILL.md#pending-changes)',
    ci('for Claude-only, Codex-only, mixed and no-inheritor variants, including the saved shared-file warning'),
  ]],
  ['What a confirmation applies: the Inherited defaults bullet gives the top-level prompt keys their next-launch timing', unitOf(USER_DOCS_NAME, '## What a confirmation applies', '- **Inherited defaults.**'), [
    () => promptKeysTiming(),
  ]],
  ['When next-launch and server-wide changes take effect: the prompt keys take effect at the next launch, which a plain stop and start is not', unitOf(USER_DOCS_NAME, '## When next-launch and server-wide changes take effect', "A persona's next launch happens"), [
    () => promptKeysTiming(),
    ci('so a plain `stop` and `start` does not apply them'),
  ]],
  ['Next-launch settings: the prompt keys are next-launch settings, own or inherited, taking effect at the next launch', readmeSection('### Next-launch settings'), [
    () => promptKeysTiming(),
    ci('own or inherited'),
  ]],
  ["Server-wide settings: the opening paragraph's exceptions give the top-level prompt keys each inheriting persona's next launch", unitOf(USER_DOCS_NAME, '## Server-wide settings', 'These top-level fields apply to the whole server.'), [
    () => promptKeysTiming(),
  ]],
  ["debugging skill, Pending changes: the own and top-level prompt-key lines, the omission form and the no-inheritor line, as their builders render them, and the prompt-key effect between the claude_config_dir and reaction effects", sectionOf(REFERENCE_NAME, '### Pending changes'), [
    () => code(`…: ${PROMPT_SETTINGS[0]} changed: ${nextLaunchClause(PROMPT_SETTINGS[0], 'own')}.`),
    code(`${PROMPT_SETTINGS.join(', ')} changed: …`),
    () => `inherited by "<name>" (key=<key>), …; ${nextLaunchClause(PROMPT_SETTINGS[0], 'top-level')}.\``,
    () => code(`${nextLaunchClause(PROMPT_SETTINGS[0], 'top-level', true)}.`),
    () => `recorded; ${PROMPT_NO_INHERITOR_CLAUSE}.\``,
    ci('first, then the prompt-key effect, then the reaction effect'),
  ]],
  ['debugging skill, Next-launch and server-wide settings: the prompt-key row takes effect at the next launch, carried out sooner by a relaunch', tableRowOf('### Next-launch and server-wide settings', `${code(`${PROMPT_SETTINGS[0]} changed`)} `), [
    code(`${PROMPT_SETTINGS[1]} changed`),
    () => code(`takes effect at its ${promptTiming()}`),
    () => ci(`It reaches each persona at its ${promptTiming()}`),
    ci('Relaunch the bots'),
  ]],
  ['debugging skill, prompt changes can wait for launch or target named bots without restarting the server', unitOf(REFERENCE_NAME, '### Next-launch and server-wide settings', 'Wait for `reload-applied`', true), [
    ci(`${code(PROMPT_SETTINGS[0])} or ${code(PROMPT_SETTINGS[1])}, wait for the next eligible launch`),
    ci('`claude-slack-channel-bots clean_restart <bot> [<bot>…]` from a terminal to relaunch only the affected bots'),
    ci('The server keeps running'),
    '(../../docs/reload.md#when-next-launch-and-server-wide-changes-take-effect)',
    '(#the-personas-own-file)',
  ]],
  ['debugging skill, relaunch all bots from a terminal', unitOf(REFERENCE_NAME, '### Next-launch and server-wide settings', 'To relaunch all bots'), [
    ci('`claude-slack-channel-bots clean_restart --server` from a terminal'),
    ci("Never run it from a bot's session"),
  ]],
  ['debugging skill, a plain server stop leaves bots running', unitOf(REFERENCE_NAME, '### Next-launch and server-wide settings', 'For changes only to reactions'), [
    ci('settings that take effect at server start'),
    ci('`claude-slack-channel-bots stop && claude-slack-channel-bots start`. Bots keep running through a plain server stop'),
  ]],
  ['Codex instruction timing: configuration distinguishes Claude launch timing from Codex resume', readmeSection('### Next-launch settings'), [
    ci('Claude at its next launch'),
    ci('Codex receives changed instructions only at its next fresh Conversation'),
    ci('resume retains its stored instructions'),
    '(../skills/debug-slack-channel-bots/SKILL.md#the-personas-own-file)',
  ]],
  ['Codex instruction timing: server defaults retain stored instructions on resume', sectionOf(USER_DOCS_NAME, '## Server-wide settings'), [
    ci('reach inheriting Claude personas at their next launch'),
    ci('Codex only at its next fresh Conversation'),
    ci('A Codex resume retains its stored instructions'),
    '(../skills/debug-slack-channel-bots/SKILL.md#the-personas-own-file)',
  ]],
  ['Codex instruction timing: troubleshooting distinguishes prompt preparation from resume', text => flat(boldEntry(requiredSection(text, TROUBLESHOOTING_HEADING, USER_DOCS_NAME), '**A persona ignores its own prompt file or answers without its operator instructions**', USER_DOCS_NAME)), [
    ci('Claude reads the updated instructions at its next launch subject to its resume exceptions'),
    ci('Codex resume retains stored instructions'),
    '(../skills/debug-slack-channel-bots/SKILL.md#the-personas-own-file)',
  ]],
  ["Codex instruction timing: the own-file fix requires a fresh Conversation", sectionOf(REFERENCE_NAME, "### The persona's own file"), [
    ci('the key reaches Claude at its next launch'),
    ci('Codex gets changed instructions only at its next fresh Conversation'),
    ci("does not replace Codex's stored text"),
    '(#the-personas-own-file)',
  ]],
  ['Codex instruction timing: the top-level fix requires a fresh Conversation', sectionOf(REFERENCE_NAME, '### The top-level file'), [
    ci('reaches inheriting Claude personas at their next launch'),
    ci('Codex gets revised instructions only at its next fresh Conversation'),
    ci('resume retains stored inline instructions even though launch preparation rereads and writes the files'),
    '(#the-personas-own-file)',
  ]],
  ['Codex instruction timing: restart advice directs retained instructions to the fresh-Conversation procedure', sectionOf(REFERENCE_NAME, '### Next-launch and server-wide settings'), [
    ci('For Claude, it reaches each persona at its next launch'),
    ci('Codex gets the edit only at its next fresh Conversation'),
    ci("Editing only an Operator Prompt File's content needs no confirmation and follows the same timing"),
    ci('Both forms of `clean_restart` can resume its stored instructions'),
    '(#the-personas-own-file)',
  ]],
  ['Codex instruction timing: the debug preview keeps the earlier-release warning with only Codex inheritors', sectionOf(REFERENCE_NAME, '### Pending changes'), [
    code("takes effect at each one's next fresh conversation, instance kept (a conversation started by an earlier release, of any persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation)"),
  ]],
]

/** The debugging skill's section on the launch-time prompt-file warnings. */
const PROMPT_FILE_WARNING_HEADING = "## A persona's prompt file can't be read at launch"

/** One `###` entry of `PROMPT_FILE_WARNING_HEADING`'s section, flattened (a row's passage). */
const promptFileWarningEntry = (title: string) => (text: string) =>
  flat(requiredSection(requiredSection(text, PROMPT_FILE_WARNING_HEADING, REFERENCE_NAME), `### ${title}`, `${REFERENCE_NAME}, under "${PROMPT_FILE_WARNING_HEADING}",`))

/**
 * The launch-time prompt-file warnings in the debugging skill: each line
 * quoted as its builder renders it, with the skill's placeholders, the two
 * generated files named from their exported names, and the note that a
 * conversation started by an earlier release still uses the shared prompt
 * file. Rows of `README_DEO_ROWS`, so each item is self-checked there.
 */
const PROMPT_FILE_WARNING_ROWS: readonly DocRow[] = [
  [`${DEBUG_SKILL_FILE} "${PROMPT_FILE_WARNING_HEADING}": the persona's prompt file and the shared prompt file, as named in the state directory`, sectionOf(REFERENCE_NAME, PROMPT_FILE_WARNING_HEADING), [
    code(`${PERSONA_PROMPT_FILE_PREFIX}<key>${PERSONA_PROMPT_FILE_SUFFIX}`),
    code(BOT_SYSTEM_PROMPT_FILENAME),
  ]],
  [`${DEBUG_SKILL_FILE} "### The persona's own file": the line as personaPromptFileUnreadableLine renders it, the top-level file never used in its place`, promptFileWarningEntry("The persona's own file"), [
    () => personaPromptFileUnreadableLine('<name>', '<key>', '<path>'),
    ci('The top-level file is never used in its place'),
  ]],
  [`${DEBUG_SKILL_FILE} "### The persona's own file": a conversation started by an earlier release still uses the shared prompt file until its next fresh conversation`, promptFileWarningEntry("The persona's own file"), [
    ci('**A conversation started by an earlier release** still uses the shared prompt file'),
    ci("never the persona's own file or own mode, until its next fresh conversation"),
  ]],
  [`${DEBUG_SKILL_FILE} "### The top-level file": the line as serverWidePromptFileUnreadableLine renders it`, promptFileWarningEntry('The top-level file'), [
    () => serverWidePromptFileUnreadableLine('<path>'),
  ]],
]

/**
 * `inheritedPromptFileWarnings` for one inheriting persona with `problem`, its
 * ref the skill's placeholder list (`"<name>" (key=<key>), …`), as the skill
 * quotes the top-level form. Throws when the builder renders no ref.
 */
function inheritedPromptFileQuote(problem: string): string {
  const ref = renderPersonaRef('<name>', '<key>')
  const warning = inheritedPromptFileWarnings([{ name: '<name>', key: '<key>', ownPromptFileProblem: problem }])
  if (!warning.includes(ref)) throw new Error(`inheritedPromptFileWarnings renders no ${ref}: ${warning}`)
  return warning.replace(ref, `${ref}, …`)
}

/**
 * The preview warning for a persona's own Operator Prompt File that cannot be
 * read at its next launch: the debugging skill's `### Pending changes` row
 * quotes the own form, its could-not-be-checked form and the inherited
 * top-level forms as `ownPromptFileWarning` and `inheritedPromptFileWarnings`
 * render them, the predicates as the launch's check words them, and names
 * both prompt keys; the same section quotes every could-not-be-checked form
 * as its builder renders it. `docs/reload.md` keeps no copy of these lines:
 * it links the skill's exact preview lines. Rows of `README_DEO_ROWS`, so
 * each item is self-checked there.
 */
const PROMPT_FILE_PREVIEW_WARNING_ROWS: readonly DocRow[] = [
  ["debugging skill, Pending changes: the own prompt-file warning row quotes the own, could-not-be-checked and inherited top-level forms as ownPromptFileWarning and inheritedPromptFileWarnings render them, each predicate, and both prompt keys", tableRowOf('### Pending changes', `\`…: ${PROMPT_SETTINGS[0]} changed: …, instance kept (…);`), [
    () => `${ownPromptFileWarning('<predicate>')}.\``,
    () => code(ownPromptFileWarning(FACT_UNKNOWN)),
    () => code(inheritedPromptFileQuote('<predicate>')),
    () => code(inheritedPromptFileQuote(FACT_UNKNOWN)),
    () => code(configReadFailurePredicate('ENOENT')),
    () => code(configReadFailurePredicate('<errno>')),
    code(OPERATOR_PROMPT_FILE_NOT_REGULAR),
    ...PROMPT_SETTINGS.map(code),
  ]],
  ["debugging skill, Pending changes: each could-not-be-checked form, the own append_system_prompt_file one included, as renderPreviewLines and ownPromptFileWarning render it", sectionOf(REFERENCE_NAME, '### Pending changes'), [
    () => code(addedCannotCheckQuote()),
    () => code(credentialsCannotCheckQuote()),
    () => code(`…${folderCannotCheckEnding()}`),
    () => code(ownPromptFileWarning(FACT_UNKNOWN)),
  ]],
  ["Reading the preview: the user page's preview lines point to the debugging skill's exact preview lines", readmeSection('## Reading the preview'), [
    '[exact preview lines](../skills/debug-slack-channel-bots/SKILL.md#pending-changes)',
  ]],
]

/**
 * The README rows of the contract that cases do not read
 * (`DocRow`, read by `docRowProblems`; each item self-checked by
 * `withItemCut`): one row per element, its passage the narrowest section,
 * unit, table row or entry that holds it. Setting names come from `src/` or
 * the typed names above; preview lines from their builders, as `DocItem`
 * thunks built when the row runs; labels from their exports.
 */
const README_DEO_ROWS: readonly DocRow[] = [
["Channel modes: strict and open share configured choices", readmeSection(WHAT_EACH_MODE_SERVES_HEADING), [ci("`channel_mode`"), ci("`strict`"), ci("`open`"), ci("default")]],
["Channel modes: one shared list and destination", readmeSection(WHAT_EACH_MODE_SERVES_HEADING), [ci("shared"), ci("`channels`"), ci("`permission_prompts`"), ci("both modes")]],
// Foundation : channelAvailability requires current eligible membership;
// shared-channels applies join defaults only to a verified member with no choice.
['Channel modes: current verified membership and join defaults', readmeSection(WHAT_EACH_MODE_SERVES_HEADING), [
    ci('Listening requires current verified membership'),
    ci("learned from Slack's join event for the app when invited (the app needs the `member_joined_channel` subscription), or from startup catch-up"),
    ci('An invitation request is not proof until qualifying evidence arrives'),
    ci('listing a channel, hearing a message or posting alone is not evidence'),
    ci('A newly verified member without a choice starts at `off` in strict or `mentions` in open, using the mode when the join is applied'),
    ci('Duplicate joins and mode switches preserve choices, including `off`'),
  ]],
['Channel modes: changing mode preserves applied channel choices', readmeSection(TURNING_OPEN_MODE_HEADING), [
    ci('Mode changes preserve every applied `delivery` choice and the shared destination'),
    ci('Strict mode uses the same shared channel choices and destination'),
    ci('The mode switch preserves them, including choices made while open mode was active'),
    ci('Slack Connect memberships discovered in open mode already have `mentions` saved when no prior choice existed'),
    ci('with current verified membership, switching to strict can activate that choice without another manual listing step'),
    ci('Existing `off` choices stay off'),
    `[Reading the preview](${relative('docs', RELOAD_DOC)}#reading-the-preview)`,
    ci('If that external audience is unwanted, review and confirm an explicit `off` assignment **before switching to strict**'),
  ]],
[`Channel modes: before turning it on, the operator reviews each app's channels and past ${UNCLAIMED_CHANNEL} lines`, readmeSection(TURNING_OPEN_MODE_HEADING), [
    ci("Before you turn it on, review each persona's app's channel memberships in Slack, private channels included"),
    ci(`Past ${code(UNCLAIMED_CHANNEL)} lines in ${code('server.log')} show channels`),
    `grep ${UNCLAIMED_CHANNEL} ~/.config/claude-slack-channel-bots/server.log*`,
  ]],
["Channel modes: a removed key rejects configuration with replacement guidance", readmeSection(WHAT_EACH_MODE_SERVES_HEADING), [
    ci('A configuration still holding a removed key is rejected with an error naming its replacement'),
    REMOVED_CONFIGURATION_KEYS_LINK,
  ]],
["Channel modes: switching through pending confirmation", readmeSection(TURNING_OPEN_MODE_HEADING), [ci("confirmed"), ci("preview"), ci("no restart"), ci("`strict`"), ci("`open`")]],
['Channel modes: four persistent listening choices with missing choices unresolved', readmeSection(DELIVERY_VALUES_HEADING), [
    ci('In both modes, the shared choices are `off`, `mentions`, `all` and `thread_hybrid`'),
    ci('A missing or unreadable assignment holds affected intake; it is not a saved `off` choice'),
    ci("A newly verified member gets the mode's join default described above, preserving any existing choice"),
    ci('Applied choices live in `config.json.last-applied` across server restarts and persona relaunches'),
    ci('A mode switch preserves them'),
    ci('A removed, renamed or replaced persona never inherits its previous incarnation’s choices'),
    ci(`**Saved and effective choice.** A persona's saved choice is the ${code(DELIVERY_KEY)} value of its entry in the shared list`),
    ci("Its effective choice is what applies to the next message: the saved value while its app is a verified, eligible member and the shared state is readable"),
    ci('the saved value stays as it is'),
  ]],
// decideDelivery checks current channelAvailability and the all choice for each sibling.
[`Channel modes: ${RECEIVE_ALL_SHARED} requires current eligible effective-all siblings`, readmeSection(DELIVERY_VALUES_HEADING), [
    ci(`**${code(RECEIVE_ALL_SHARED)} requires effective eligibility.**`),
    ci('In either mode, a non-mention/non-broadcast message uses this reason only when this persona and another currently eligible member have effective `all` in the channel'),
    ci('A saved-all choice alone does not count: departed or unverified personas cannot supply it'),
    ci('a persona on `thread_hybrid` never counts'),
    ci('otherwise the reason is `receive_all`'),
  ]],
[`Channel modes: a persona's ${code(DELIVERY_KEY)} applies as written in another persona's destination`, readmeSection(DELIVERY_VALUES_HEADING), [
    ci(`**Notice Destinations.** Each persona's ${code(DELIVERY_KEY)} applies as written in a channel where another persona posts its permission prompts and notices`),
  ]],
['Channel modes: the on-purpose example, a second persona hearing the first persona\'s destination to review its prompts', readmeSection(DELIVERY_VALUES_HEADING), [
    ci(`Use this on purpose: with ${code('planner')}'s ${code(PROMPTS_KEY)} set to a channel where ${code('reviewer')}'s entry is ${code(ALL)}, ${code('reviewer')} sees each of ${code('planner')}'s prompts and notices there and can review them`),
  ]],
['Channel modes: the loop warning for two personas hearing each other in a destination, thread_hybrid channels included', readmeSection(DELIVERY_VALUES_HEADING), [
    ci('**Two personas hearing each other there can answer each other in a loop.**'),
    ci("This includes `thread_hybrid` channels, because a persona's own prompts and notices put it in their threads"),
    ci(`To avoid it, keep one of them at ${code(MENTIONS)}, or give the other persona a different destination`),
  ]],
[`Channel modes: the warning against two personas at ${ALL} in one channel or in one thread`, readmeSection(DELIVERY_VALUES_HEADING), [
    ci(`**Don't keep two personas at ${code(ALL)} in one channel.**`),
    ci('the two can keep answering each other with no human involved'),
    ci('Two personas in one thread they are both in can keep answering each other the same way'),
    ci(`If one should listen to everything, keep the other at ${code(MENTIONS)}`),
  ]],
["Channel modes: required shared destination", readmeSection(PROMPTS_IN_BOTH_MODES_HEADING), [ci("`permission_prompts`"), ci("required"), ci("both modes"), ci("`dm`"), ci("listed")]],
  // the configuration sections cases do not read ( S3).
  [`Server-wide settings: the opening paragraph names ${MODE_SWITCH_SETTING} and the reminder default as applying immediately, and the reaction keys at each inheriting persona's next launch or the next server start`, unitOf(USER_DOCS_NAME, '## Server-wide settings', 'These top-level fields apply'), [
    ci('Confirmed changes take effect at the next server start, with exceptions'),
    ci(`${SWITCH} applies in place at once`),
    ci('`stop_hook_bootstrap` applies immediately to each inheriting persona'),
    () => reactionKeysTiming(reactionTiming()),
  ]],
["Persona fields: shared channel choices", tableRowOf('### Persona fields', `${code(CHANNELS_KEY)} |`), [ci("both modes")]],
["Persona fields: required shared destination", tableRowOf('### Persona fields', `${code(PROMPTS_KEY)} |`), [ci("both modes"), ci("required")]],
["Channel entries: shared in both modes", readmeSection('### Channel entries'), [ci("both modes")]],
["Delivery values: four shared values", readmeSection('### Delivery values'), [ci("both modes"), ci("`off`"), ci("`mentions`"), ci("`all`"), ci("`thread_hybrid`")]],
["Permission prompts: required in both modes", readmeSection('### Permission prompts'), [ci("both modes"), ci("required")]],
["Load-time rules: channel_mode accepts only strict and open", sectionOf(REFERENCE_NAME, SKILL_LOAD_TIME_RULES_HEADING), [ci("`channel_mode`"), ci("`strict`"), ci("`open`"), ci("rejected")]],
["Load-time rules: explicit DM destination requires enabled and contact", sectionOf(REFERENCE_NAME, SKILL_LOAD_TIME_RULES_HEADING), [ci("`permission_prompts`"), ci("`dm`"), ci("`dm.enabled`"), ci("`dm.contact`")]],
["Load-time rules: a listed channel destination is allowed including off", sectionOf(REFERENCE_NAME, SKILL_LOAD_TIME_RULES_HEADING), [ci("listed"), ci("including `off`"), ci("both modes")]],
['Load-time rules: the cross-persona rules apply in both modes', sectionOf(REFERENCE_NAME, SKILL_LOAD_TIME_RULES_HEADING), [
    ci("In both modes: - A persona's name or key equals another persona's name or key. - A persona's key starts with another persona's key"),
    ci(`Two personas share a ${code('working_directory' satisfies (typeof PERSONA_ENTRY_KEYS)[number])} or a ${code('credentials_file' satisfies (typeof PERSONA_ENTRY_KEYS)[number])}, compared by real path`),
  ]],
["Load-time rules: shared fields are validated regardless of mode", sectionOf(REFERENCE_NAME, SKILL_LOAD_TIME_RULES_HEADING), [ci("both modes"), ci("`channels`"), ci("`permission_prompts`"), ci("invalid")]],
...(['mention', 'broadcast'] as const).map((via): DocRow => [`receiving: the ${via} row, scoped per mode`, kindRowOf(via), [
    ci(`In strict mode: in a channel listed in ${via === 'mention' ? 'its' : "the persona's"} ${code(CHANNELS_KEY)}`),
    ci('In open mode: in a public or private channel its app is in that is not externally shared, with a non-off applied channel choice'),
  ]]),
['receiving: current verified eligibility in both modes', unitOf(USER_DOCS_NAME, RECEIVING_HEADING, 'For every channel message and thread reply,'), [
    ci('both modes require current verified eligible membership and a trustworthy non-off choice'),
    ci('open also requires a public/private channel with explicit non-external-sharing evidence'),
    ci('Off suppresses mentions and broadcasts'),
    ci('unresolved facts withhold affected acknowledgement while independent recipients and accepted work can progress'),
  ]],
[`receiving: the ${RECEIVE_ALL_SHARED} row requires current eligible effective-all siblings`, kindRowOf(RECEIVE_ALL_SHARED), [
    ci('Neither a direct mention nor a broadcast, with effective `all` for this persona and another currently eligible persona in the same channel'),
    ci(`Only another persona whose saved choice is ${code(ALL)} counts; departed, unverified or off ones do not`),
    ci('and a persona on `thread_hybrid` never does'),
  ]],
['receiving: the receive_all row, scoped per mode', kindRowOf('receive_all'), [
    ci(`In strict mode: in a channel listed in its ${code(CHANNELS_KEY)} with ${code(`${DELIVERY_KEY}: ${ALL}`)}, when no other persona is currently eligible and effectively all there`),
    ci(`In open mode: in a public or private channel its app is in that is not externally shared, where its applied choice is ${code(ALL)}, when no other persona in the applied configuration has a choice of ${code(ALL)} for that channel after current membership and eligibility checks`),
  ]],
['receiving: a reply in a thread this persona is in, under effective thread_hybrid', text => tableCells(kindRowOf('thread')(text))[1] ?? '', [
    /Neither a direct mention nor a broadcast: a reply in a thread this persona is in/i,
    /effective `thread_hybrid`/i,
    /current verified eligible membership/i,
    /In open mode the channel must also be a public or private channel its app is in that is not externally shared/i,
    /A thread's channel message never arrives this way/i,
    `[Threads in \`thread_hybrid\` channels](${relative('docs', CHANNEL_MODES_DOC)}${anchorLink(THREADS_HEADING).slice(1, -1)})`,
  ]],
['receiving: in open mode an @mention is delivered from its message event', unitOf(USER_DOCS_NAME, RECEIVING_HEADING, '- **In open mode, an @mention is delivered from its'), [
    ci(`**In open mode, an @mention is delivered from its ${code('message')} event.**`),
    ci(`the ${code('app_mention')} event decides nothing and the ${code('message')} event carrying the same mention decides`),
  ]],
['receiving: "Anyone in the workspace can reach a persona", in both modes', unitOf(USER_DOCS_NAME, RECEIVING_HEADING, '- **Anyone in the workspace can reach a persona,**'), [
    ci('**Anyone in the workspace can reach a persona,** in both modes'),
    ci(`in strict mode in its listed channels, by each channel's ${code(DELIVERY_KEY)}`),
    ci('in open mode in every channel its app is invited to that it serves, by its choice there'),
    ci(`in both modes by DM when its ${code(DM_ENABLED)} is ${code('true')}`),
  ]],
["security: an invite changes a persona's audience", readmeSection(WHO_CAN_REACH_HEADING), [
    ci("Each persona's Agent runs with tool access on the host"),
    ci("**Assignments change a persona's audience.**"),
  ]],
['security: any member can point a worker at any channel they are in, private channels included, which the operator may not see', readmeSection(WHO_CAN_REACH_HEADING), [
    ci("A channel invitation and an applied listening choice can expose a persona's worker to new people"),
    ci('This includes private channels, which the operator may not be able to see'),
  ]],
['security: anyone who can reach the persona can set any eligible channel it is in to any value, one they are not in included, and open-mode choices persist into strict mode', readmeSection(WHO_CAN_REACH_HEADING), [
    ci('**Anyone who can reach the persona can change what it hears in a channel.** In any channel it serves, or by DM, anyone can ask the persona to set any eligible channel it is a member of to any value, including a channel they are not in'),
    ci(`At ${code(ALL)}, every message in that channel then reaches the worker`),
    ci('**Open-mode choices persist into strict mode.** A choice a persona sets in open mode stays in force when strict mode is turned on'),
    ci('so a non-off choice can start delivery in a channel that was `off`'),
  ]],
['security: fetch_messages reads every channel the app is in, so content can be carried between channels', readmeSection(WHO_CAN_REACH_HEADING), [
    ci(`**${code('fetch_messages' satisfies (typeof TARGETING_TOOLS)[number])} reads every channel the app is in.**`),
    ci('so content can be carried from one channel to another'),
  ]],
['security: Slack Connect channels are never served in open mode', readmeSection(WHO_CAN_REACH_HEADING), [
    ci('**Slack Connect channels are never served in open mode.**'),
    ci('They can be served only in strict mode, at a non-off choice, with current verified membership'),
    ci('Open discovery saves `mentions` when no choice exists; switching to strict can activate it without another listing step'),
    `[preview and off-first warning]${anchorLink(TURNING_OPEN_MODE_HEADING)}`,
  ]],
["security: an Enterprise Grid channel is served when Slack marks it not externally shared, so every sharing workspace's members can reach the persona", readmeSection(WHO_CAN_REACH_HEADING), [
    ci("**Enterprise Grid: Slack's flag decides.**"),
    ci('can be served when Slack marks it as not externally shared, and then members of every workspace sharing it can reach the persona'),
  ]],
[`security: the audit lines ${PERSONA_OPEN_CHANNEL} and ${PERSONA_CHANNEL_DELIVERY_SET}`, readmeSection(WHO_CAN_REACH_HEADING), [
    ci(`The audit lines in ${code('server.log')} are ${code(PERSONA_OPEN_CHANNEL)}, logged the first time a persona hears a channel in open mode`),
    () => ci(`and ${code(PERSONA_CHANNEL_DELIVERY_SET)}, logged for each choice a ${TOOL} call newly applies, as ${code(deliverySetCauseQuote())}`),
  ]],
["security: log rotation can discard a channel's only audit line, and a restart logs every heard channel again", readmeSection(WHO_CAN_REACH_HEADING), [
    ci("log rotation can discard a channel's only audit line"),
    ci('After a restart, the first event from each channel a persona hears in open mode logs its line again'),
  ]],
['introduction: both supported Agents', readmeIntroduction, [
    ci('personas running on Claude Code or Codex'),
  ]],
['introduction: a persona has its own identity and worker', readmeIntroduction, [
    ci('Each persona has its own Slack app and identity'), ci('Agent instance'), ci('working directory'),
  ]],
['introduction: direct messages require enabled DMs', readmeIntroduction, [
    ci(`With ${code(`${DM_ENABLED}: true`)}, it can also receive direct messages`),
  ]],
['introduction: persona definition and conditional DMs precede channel choices', readmeIntroduction, [
    /own Slack app and identity.*?Agent instance.*?working directory.*?With `dm\.enabled: true`, it can also receive direct messages.*?saved delivery choice/is,
  ]],
['introduction: useful Configuration and Channel modes navigation', readmeIntroduction, [
    `[Configuration](${CONFIGURATION_DOC})`, `[Channel modes](${CHANNEL_MODES_DOC})`,
  ]],
['introduction: the channels a persona serves, per mode', readmeIntroduction, [
    ci('in both modes, its non-off applied channel choices determine listening'),
  ]],
["introduction: what a persona's tool calls may target, per mode", readmeIntroduction, [
    ci("Each persona's tool calls act as that persona"),
    ci('in strict mode only in its configured non-off channels'),
    ci('in open mode in any channel ID it names, where the call goes to Slack, which decides'),
  ]],
['Personas (config.json): the channels a persona serves, in both modes, with Tools for what its tools may target', unitOf(USER_DOCS_NAME, PERSONAS_HEADING, 'Each bot is a **persona**'), [
    ci('In both modes, listening follows the shared applied channel choices'),
    ci('and Tools for what its tools may target'),
  ]],
['Tools: in strict mode a refused target sends nothing to Slack', unitOf(REFERENCE_NAME, '### Symptom: A Slack tool refuses its target', 'In strict mode,'), [
    ci("a tool call with any other target, a channel the persona isn't configured into included, is refused with a tool error naming the persona and the target, and nothing is sent to Slack"),
  ]],
["Tools: in open mode a target that is no channel ID or allowed DM target is refused before any Slack call (FUNGIBLE_TARGET_REFUSAL), and Slack's refusal of any other reaches the persona", unitOf(REFERENCE_NAME, '### Symptom: A Slack tool refuses its target', 'In open mode,'), [
    ci(`a target that ${FUNGIBLE_TARGET_REFUSAL.replace(/^it /, '').replace(/\.$/, '')} is refused before any Slack call, with a tool error naming the persona and the target`),
    ci('Any other channel target goes to Slack, which decides'),
    ci(`for example ${code('not_in_channel')} for a channel the persona's app is not in, reaches the persona as a tool error naming the persona, the channel and Slack's error code`),
  ]],
...TARGETING_TOOLS.map((tool): DocRow => [`Tools: the ${tool} row states its targets in each mode`, toolRowOf(tool), [
    ci(tool === 'reply' ? "in strict mode one of the persona's configured non-off channels; in open mode any channel ID" : 'a configured non-off channel in strict mode; any channel ID in open mode'),
  ]]),
["Tools: set_channel_delivery updates one shared authority", toolRowOf(SET_CHANNEL_DELIVERY_TOOL), [ci("`off`"), ci("`mentions`"), ci("`all`"), ci("`thread_hybrid`"), ci("open mode"), ci("strict mode"), ci("config.json.last-applied"), ci("no Slack call"), ci("`attempt_id`"), ci("`intent`"), ci("retry"), ci("history"), ci("membership")]],
["Tools: set_channel_delivery links a persona's saved and effective choice and who may ask for one", toolRowOf(SET_CHANNEL_DELIVERY_TOOL), [
    `[saved and effective choice](${relative('docs', CHANNEL_MODES_DOC)}${anchorLink(DELIVERY_VALUES_HEADING).slice(1, -1)})`,
    `[${WHO_CAN_REACH_HEADING.replace(/^## /, '')}](${relative('docs', CHANNEL_MODES_DOC)}${anchorLink(WHO_CAN_REACH_HEADING).slice(1, -1)})`,
  ]],
["Tools: fetch_messages reads a whole thread in a thread_hybrid channel a page at a time, with cursor and next_cursor, and otherwise returns an oldest-first array, ignoring cursor", toolRowOf('fetch_messages' satisfies (typeof TARGETING_TOOLS)[number]), [
    ci("With `thread_ts` in a channel where the persona's saved choice is `thread_hybrid`, it returns `{ messages, next_cursor }`"),
    ci('one page of the thread, the first starting with its channel message, and `next_cursor` while more remain'),
    ci('pass it back as `cursor` for the next page'),
    ci('Otherwise it returns an oldest-first JSON array and ignores `cursor`'),
    ci('`limit` defaults to 20, at most 100'),
  ]],
['Tools: the known residual in an externally shared channel the app is in ', readmeSection(TOOLS_HEADING), [
    ci("CSCB makes no Slack call to learn whether a channel holds the persona's app, is externally shared or is a group DM"),
    ci('So in open mode it refuses no post, read, reaction or edit in an externally shared channel that the app belongs to'),
  ]],
['Tools: the known residual in a group DM the app is in, where Slack refuses reads ', readmeSection(TOOLS_HEADING), [
    ci('The same holds in a group DM the app belongs to, except that Slack refuses reads there'),
    ci(`the app has no ${code('mpim:history')} scope`),
  ]],
[`Tools: the permission-prompt note for ${SET_CHANNEL_DELIVERY_TOOL}`, readmeSection(TOOLS_HEADING), [
    ci("On a host whose Claude Code permission settings don't allow the server's tools as a group"),
    ci(`the first ${TOOL} call raises a permission prompt, in either mode`),
  ]],
["Files beside the config file: sole shared authority envelope", tableRowOf('## Files beside the config file', `${code(CHANNEL_DELIVERY_FILE_NAME)} |`), [ci("shared authority"), ci("revision"), ci("applied configuration"), ci("source"), ci("Never edit it by hand")]],
["Shared authority: preserve uncertain outcome evidence", tableRowOf('## Files beside the config file', `${code(CHANNEL_DELIVERY_FILE_NAME)} |`), [ci("preserve"), ci("trustworthy"), ci("unresolved")]],
["Shared authority: replacement never inherits choices", tableRowOf('## Files beside the config file', `${code(CHANNEL_DELIVERY_FILE_NAME)} |`), [ci("identity"), ci("incarnation"), ci("never inherits")]],
["Size limit: configuration and shared state remain uncapped", readmeSection('## Size limit'), [ci("config.json.last-applied"), ci("no size cap"), ci("credentials"), ci("64 KiB")]],
["Reading the preview: mode and effective channel changes", readmeSection('## Reading the preview'), [ci("`channel_mode`"), ci("server-wide settings"), ci("no effective change")]],
["Reading the preview: the switch's line, as modeSwitchLine renders it in each direction, and its row", readmeSection('## Reading the preview'), [
    () => `| ${code(switchLineQuote('open'))} |`,
    () => `| ${code(switchLineQuote('strict'))} |`,
    () => ci(`ends ${code(switchLineNoPersonaEnding())} when there is none`),
    ci('It applies at once, with no restart, and every session is kept'),
    ci('The inherited `stop_hook_bootstrap` default also applies immediately to reminder checks'),
  ]],
  ["debugging skill, Pending changes: the switch's line, as modeSwitchLine renders it in either direction, names every persona in both configurations in config.json order, or ends with no persona affected", quotedPreviewRowOf(switchReferenceQuote, 'changed: ', ','), [
    () => code(switchReferenceQuote()),
    () => code(switchLineNoPersonaEnding()),
    ci('Every persona present before and after the edit is named, in `config.json` order'),
  ]],
  [`Confirming a change: the switch is the exception to "recorded and take effect later"`, readmeSection('## Confirming a change'), [
    ci(`Next-launch and most server-wide settings are recorded and take effect later; the switch ${SWITCH} and reminder setting ` + code('stop_hook_bootstrap') + ` (own or inherited) apply in place at once`),
  ]],
["Confirming a change: shared-authority failures retain evidence", tableRowOf('## Confirming a change', `\`[slack] ${RELOAD_RECORD_WRITE_FAILED}:`), [ci("shared"), ci("preserve"), ci("pending")]],
  ['When next-launch and server-wide changes take effect: the switch takes effect once confirmed, with no restart', readmeSection('## When next-launch and server-wide changes take effect'), [
    ci(`Server-wide settings take effect at the next server start, except ${SWITCH} and the inherited ` + code('stop_hook_bootstrap') + ` reminder setting: both take effect when the change is confirmed, and need no ${code(CLI_COMMAND_CLEAN_RESTART)}`),
  ]],
[`"${SILENT_INVITED_TITLE}": strict mode, explicit shared choice`, viaSymptom(`**${SILENT_INVITED_TITLE}**`, SILENT_INVITED_SKILL_HEADING), [
    ci(`The command prints ${code('true')} for open mode and ${code('false')} for strict mode`),
    ci('not delivered: no applied persona lists this channel'),
    ci(`List the channel in this persona’s ${code(CHANNELS_KEY)} with a non-off ${code('delivery')} and confirm the change`),
  ]],
[`"${SILENT_INVITED_TITLE}": an externally shared channel`, viaSymptom(`**${SILENT_INVITED_TITLE}**`, SILENT_INVITED_SKILL_HEADING), [
    ci('**An externally shared channel** (open mode)'),
    ci(`with the reason ${code(UNCLAIMED_REASON_EXTERNALLY_SHARED)}`),
    ci('Open mode never serves it. Strict mode requires a non-off saved choice and current verified membership'),
    ci('Open discovery may already have saved `mentions`'),
    `[preview and off-first warning](${relative(dirname(DEBUG_SKILL_FILE), CHANNEL_MODES_DOC)}${anchorLink(TURNING_OPEN_MODE_HEADING).slice(1, -1)})`,
    ci('before switching'),
  ]],
[`"${SILENT_INVITED_TITLE}": a group DM`, viaSymptom(`**${SILENT_INVITED_TITLE}**`, SILENT_INVITED_SKILL_HEADING), [
    ci('a group DM is never served, in either mode'),
  ]],
[`"${SILENT_INVITED_TITLE}": an edit that adds a mention`, viaSymptom(`**${SILENT_INVITED_TITLE}**`, SILENT_INVITED_SKILL_HEADING), [
    ci(`In open mode an @mention is delivered from its ${code('message')} event`),
    ci('Post another message that @mentions the persona'),
  ]],
[`"${SILENT_INVITED_TITLE}": a message posted before the invite`, viaSymptom(`**${SILENT_INVITED_TITLE}**`, SILENT_INVITED_SKILL_HEADING), [
    ci('Slack sends the app no event for a message posted before it joined the channel'),
  ]],
[`"${RECEIVES_EVERYTHING_TITLE}": an agent chose ${ALL}`, viaSymptom(`**${RECEIVES_EVERYTHING_TITLE}**`, RECEIVES_EVERYTHING_SKILL_HEADING), [
    ci(`The persona's agent chose ${code(ALL)} for that channel with ${TOOL}`),
    ci(`Its sign is a [${code(PERSONA_CHANNEL_DELIVERY_SET)}](#${PERSONA_CHANNEL_DELIVERY_SET}) line`),
  ]],
[`"${RECEIVES_EVERYTHING_TITLE}": ask the persona to switch back`, viaSymptom(`**${RECEIVES_EVERYTHING_TITLE}**`, RECEIVES_EVERYTHING_SKILL_HEADING), [
    ci(`ask the persona, in that channel or by DM, to switch the channel back to ${code(MENTIONS)}`),
  ]],
[`"${RECEIVES_EVERYTHING_TITLE}": remove the app from the channel`, viaSymptom(`**${RECEIVES_EVERYTHING_TITLE}**`, RECEIVES_EVERYTHING_SKILL_HEADING), [
    ci("remove the persona's app from the channel"),
  ]],
[`"${RECEIVES_EVERYTHING_TITLE}": confirm an explicit shared choice`, viaSymptom(`**${RECEIVES_EVERYTHING_TITLE}**`, RECEIVES_EVERYTHING_SKILL_HEADING), [
    ci('have the operator set the shared channel choice to `mentions` or `off` and confirm the change'),
    ci('A mode switch preserves the choice'),
  ]],
[`"${UNCLAIMED_ENTRY_TITLE}": the ${UNCLAIMED_CHANNEL} fix in strict mode, explicit shared choice in open mode too, never for a group DM`, viaSymptom(`**${UNCLAIMED_ENTRY_TITLE}**`, UNCLAIMED_SKILL_HEADING), [
    ci(`In strict mode, the persona's Slack app is a member of a channel that no persona lists in ${code(CHANNELS_KEY)}`),
    ci(`Add the channel to the right persona's ${code(CHANNELS_KEY)} in ${code(CONFIG_FILE_NAME)}`),
    ci('In open mode too, explicitly assign a non-off shared channel choice in `config.json` and confirm it'),
    ci('Selecting open mode alone does not create a choice'),
    ci('Only public or private channels that are not externally shared can be served in open mode'),
    ci('a group DM is never served in either mode'),
  ]],
[`"${UNCLAIMED_ENTRY_TITLE}": the ${UNCLAIMED_CHANNEL} fix in open mode, each reason (FUNGIBLE_REFUSAL_TEXTS); strict mode needs a non-off saved choice and current verified membership; malformed IDs and group DMs remain excluded`, viaSymptom(`**${UNCLAIMED_ENTRY_TITLE}**`, UNCLAIMED_SKILL_HEADING), [
    ci("In open mode, a `message` event the persona's app received was refused by the open path"),
    // Each reason as a row of the reasons table, its first cell.
    ...Object.values(FUNGIBLE_REFUSAL_TEXTS).map((reason) => ci(`| ${code(reason)} |`)),
    ci(`For every reason but ${code(UNCLAIMED_REASON_CHANNEL_ID_MALFORMED)}, serving such a channel requires strict mode, a non-off saved choice and current verified membership; a group DM remains excluded`),
    ci('Open-discovered Slack Connect membership may already have `mentions` saved and become eligible on switching to strict without a new listing'),
    // Keep each corrected remedy in its own table cell: another reason's fix cannot satisfy it.
    ...(['flag-missing', 'flag-not-boolean', 'externally-shared'] as const).map(reason => new RegExp(
      String.raw`\| ${escapeRegExp(code(FUNGIBLE_REFUSAL_TEXTS[reason]))} \|[^|]*\| [^|]*strict mode[^|]*non-off saved choice[^|]*current verified membership[^|]*\[[^\]]*warning\]\(${escapeRegExp(relative(dirname(DEBUG_SKILL_FILE), CHANNEL_MODES_DOC) + anchorLink(TURNING_OPEN_MODE_HEADING).slice(1, -1))}\)`,
      'i',
    )),
    `[preview and off-first warning](${relative(dirname(DEBUG_SKILL_FILE), CHANNEL_MODES_DOC)}${anchorLink(TURNING_OPEN_MODE_HEADING).slice(1, -1)})`,
    ci('Neither mode serves a malformed channel ID'),
    ci(`${code(CONFIG_FILE_NAME)} can't list such an ID either, so neither mode serves it`),
  ]],
...UPGRADE_ROWS,
...R55_DOWNGRADE_ROWS,
...DOWNGRADE_STATE_ROWS,
  ...REACTION_TIMING_ROWS,
  ...PROMPT_TIMING_ROWS,
  ...PROMPT_FILE_WARNING_ROWS,
  ...PROMPT_FILE_PREVIEW_WARNING_ROWS,
]

/** The setup wizard's step on how a change takes effect, found by its title, whatever its number. */
const WIZARD_TAKES_EFFECT_HEADING = /^### Step \d+ — How the change takes effect$/

/**
 * The switch's preview line in its second carrier, the setup wizard's step on
 * how a change takes effect: the step quotes the line as
 * README "Reading the preview" does, so it is read against `modeSwitchLine`
 * in each direction (`switchLineQuote`) as the README's row is. Read here, so
 * the wizard's own suite renders no builder.
 */
const WIZARD_SWITCH_LINE_ROW: DocRow = [
  `${WIZARD_FILE}: the switch's line, as modeSwitchLine renders it in each direction`,
  sectionOf(WIZARD_FILE, WIZARD_TAKES_EFFECT_HEADING),
  [() => code(switchLineQuote('open')), () => code(switchLineQuote('strict'))],
]

describe('shipped tool guidance quotes the current exported wording', () => {
  const rows: readonly [file: string, row: DocRow][] = [
    [WIZARD_FILE, ['the setup channel choice has its thread gloss',
      sectionOf(WIZARD_FILE, /^#### (?:\d+(?:\.\d+)*\s+)?Channels$/),
      [() => `${code('thread_hybrid')} ${THREAD_HYBRID_GLOSS}`],
    ]],
    [DEBUG_SKILL_FILE, ['the ordinary-tool refusal explains absent and off choices in strict mode',
      text => {
        const section = requiredSection(text, '## Other lines you may see', DEBUG_SKILL_FILE)
        const rows = section.split('\n').filter(line => line.startsWith('| `[slack] Tool "<tool>" failed'))
        if (rows.length !== 1) throw new Error(`expected one ordinary-tool failure row, found ${rows.length}`)
        return flat(rows[0])
      },
      [() => code(`Persona "<name>" (key=<key>) may not target "<target>": ${STRICT_TARGET_REFUSAL}`),
        ci('an absent channel or a listed channel whose delivery choice is `off` is refused before any Slack call')],
    ]],
  ]

  test.each(rows)('%s: %s', (file, [element, passage, required]) => {
    expect({ element, problems: docRowProblems(passage, required, operatorText(file)) }).toEqual({ element, problems: [] })
  })

  test.each(rows)('self-check: %s loses each exact wording obligation when cut or reworded', (file, [, passage, required]) => {
    const text = operatorText(file)
    for (const item of required.map(resolveItem)) {
      const cut = withItemCut(text, passage, item)
      expect(docRowProblems(passage, [item], cut).length).toBeGreaterThan(0)
    }
    const current = file === WIZARD_FILE ? THREAD_HYBRID_GLOSS : STRICT_TARGET_REFUSAL
    const former = file === WIZARD_FILE ? '(every message)' : "it is not one of the persona's configured channels."
    const reverted = text.replaceAll(current, former)
    expect(reverted).not.toBe(text)
    expect(docRowProblems(passage, required, reverted).length).toBeGreaterThan(0)
  })
})

/** Where a README heading must stand: exactly once, inside `parent`, right after `previous` (the nearest heading at its level or above), and after a line matching `after`. */
interface Placement {
  heading: string
  parent?: string
  previous?: string
  next?: string
  after?: RegExp
}

/** `p`'s problems in `readme`; `[]` when the heading stands where `p` says. Pure. */
function placementProblems(readme: string, p: Placement): string[] {
  const all = headings(readme)
  const found = all.filter((h) => h.text === p.heading)
  if (found.length !== 1) return [`${found.length} headings "${p.heading}", expected 1`]
  const [h] = found
  const i = all.indexOf(h)
  const problems: string[] = []
  if (p.parent !== undefined) {
    const range = sectionRange(readme, p.parent)
    if (range === undefined || h.line <= range.start || h.line >= range.end) problems.push(`not inside "${p.parent}"`)
  }
  const previous = all.slice(0, i).reverse().find((o) => o.level <= h.level)
  if (p.previous !== undefined && previous?.text !== p.previous) problems.push(`after "${previous?.text}", expected right after "${p.previous}"`)
  const next = all.slice(i + 1).find((o) => o.level <= h.level)
  if (p.next !== undefined && next?.text !== p.next) problems.push(`before "${next?.text}", expected right before "${p.next}"`)
  if (p.after !== undefined) {
    const at = readme.split('\n').findIndex((line) => p.after!.test(line))
    if (at < 0 || at > h.line) problems.push(`not after a line matching ${String(p.after)}`)
  }
  return problems
}

/**
 * The headings and add, where the user docs
 * place them: `# Channel modes`, its own page (`CHANNEL_MODES_DOC`), between
 * the server settings and Reload in the docs' order, with its sections in
 * order inside it (the security section right after "What each mode serves",
 * the three thread sections in order under the threads section, the
 * open-mode example last), and the downgrade section a `###` of its
 * own (the "Upgrading to personas" cases read that section alone) right after
 * "Upgrading to personas".
 */
const README_DEO_PLACEMENTS: readonly Placement[] = [
  { heading: CHANNEL_MODES_HEADING, previous: SERVER_SETTINGS_HEADING, next: RELOAD_HEADING },
  ...CHANNEL_MODES_SUBSECTIONS.map((heading, i): Placement => ({
    heading,
    parent: CHANNEL_MODES_HEADING,
    previous: i === 0 ? CHANNEL_MODES_HEADING : CHANNEL_MODES_SUBSECTIONS[i - 1],
  })),
  ...THREADS_SUBSECTIONS.map((heading, i): Placement => ({
    heading,
    parent: THREADS_HEADING,
    previous: i === 0 ? THREADS_HEADING : THREADS_SUBSECTIONS[i - 1],
  })),
  { heading: UPGRADE_HEADING, parent: MIGRATION_HEADING, previous: ROLLBACK_HEADING, next: `### ${UPGRADING_TITLE}` },
  { heading: AGENT_DELIVERY_UPGRADE_HEADING, parent: MIGRATION_HEADING, previous: `### ${UPGRADING_TITLE}`, next: DOWNGRADE_HEADING },
  { heading: DOWNGRADE_HEADING, parent: MIGRATION_HEADING, previous: AGENT_DELIVERY_UPGRADE_HEADING },
]

/** Each configuration section on the shared list and destination, and the channel-modes page's section each of its pointers must link. */
const CONFIGURATION_POINTERS: readonly [section: string, target: string][] = [
  ['### Channel entries', WHAT_EACH_MODE_SERVES_HEADING],
  ['### Delivery values', DELIVERY_VALUES_HEADING],
  ['### Delivery values', THREADS_HEADING],
  ['### Permission prompts', PROMPTS_IN_BOTH_MODES_HEADING],
]

/** The pointer path from the persona reference to the channel-modes page, as `CONFIGURATION_DOC` writes it (`channel-modes.md`). */
const CHANNEL_MODES_FROM_CONFIGURATION = relative(dirname(CONFIGURATION_DOC), CHANNEL_MODES_DOC)

/** The pointer from `section` (in `CONFIGURATION_DOC`) to `target`'s problems: no link to its anchor on the channel-modes page, or the anchor resolving to no heading, another heading, or one outside `# Channel modes`. Pure. */
function pointerProblems(readme: string, section: string, target: string): string[] {
  const anchor = anchorLink(target).slice(2, -1)
  const problems = markdownLinks(requiredSection(readme, section, USER_DOCS_NAME)).some((link) => link.path === CHANNEL_MODES_FROM_CONFIGURATION && link.anchor === anchor) ? [] : [`no link to #${anchor}`]
  const heading = headingAt(readme, anchor)
  if (heading?.text !== target) problems.push(`#${anchor} resolves to ${heading === undefined ? 'no heading' : `"${heading.text}"`}`)
  const modes = sectionRange(readme, CHANNEL_MODES_HEADING)
  if (heading !== undefined && (modes === undefined || heading.line <= modes.start || heading.line >= modes.end)) problems.push(`#${anchor} is not inside "${CHANNEL_MODES_HEADING}"`)
  return problems
}

/** Every same-file link in the README's prose whose anchor names no README heading. Pure. */
function brokenReadmeAnchors(readme: string): string[] {
  const anchors = headingAnchors(readme)
  return markdownLinks(splitFences(readme).prose).filter((link) => link.path === '' && link.anchor !== '' && !anchors.includes(link.anchor)).map((link) => link.target)
}

/** `readme` with the section under `heading` (its heading line to the end of its range) cut and appended at the end. */
function withSectionMovedToEnd(readme: string, heading: string): string {
  const range = sectionRange(readme, heading)
  if (range === undefined) throw new Error(`${USER_DOCS_NAME} has no heading "${heading}"`)
  const lines = readme.split('\n')
  return [...lines.slice(0, range.start), ...lines.slice(range.end), '', ...lines.slice(range.start, range.end)].join('\n')
}

/** `readme` with each line `edit` matches replaced; throws when none does. */
function withLineEdited(readme: string, match: (line: string) => boolean, edit: (line: string) => string): string {
  const lines = readme.split('\n')
  if (!lines.some(match)) throw new Error('no line to edit')
  return lines.map((line) => (match(line) ? edit(line) : line)).join('\n')
}

/** The setup wizard's server-wide settings step, found by its title, whatever its number. */
const WIZARD_SERVER_WIDE_HEADING = /^### Step \d+ — Server-wide settings \(optional\)$/

/** The setup wizard's server-wide settings step: a confirmed reaction change reaches each persona at its next launch or the next server start. */
const WIZARD_REACTION_TIMING_ROW: DocRow = [
  `${WIZARD_FILE}: a confirmed reaction change reaches each persona at its next launch or the next server start, whichever comes first`,
  sectionOf(WIZARD_FILE, WIZARD_SERVER_WIDE_HEADING),
  [() => ci(reactionTiming())],
]

/**
 * The setup wizard's step on how a change takes effect: a confirmed prompt-key
 * change reaches each persona it affects at its next launch, and a relaunch
 * carries it out sooner.
 */
const WIZARD_PROMPT_TIMING_ROW: DocRow = [
  `${WIZARD_FILE}: a confirmed prompt-key change reaches each persona it affects at its next launch, carried out sooner by clean_restart`,
  unitOf(WIZARD_FILE, WIZARD_TAKES_EFFECT_HEADING, 'A change to most other server-wide settings'),
  [() => promptKeysTiming(), ci('To carry it out sooner'), 'claude-slack-channel-bots clean_restart'],
]

/** The setup wizard's timing rows, each read against the wizard and self-checked. */
const WIZARD_TIMING_ROWS: readonly DocRow[] = [WIZARD_REACTION_TIMING_ROW, WIZARD_PROMPT_TIMING_ROW]

/** The setup wizard's system prompt step, found by its title, whatever its number. */
const WIZARD_SYSTEM_PROMPT_HEADING = /^### Step \d+ — System prompt for the personas$/

/** The pages that state the prompt and reaction keys' timing, each read by the server-start-only scan. */
const REACTION_TIMING_PAGES = [RELOAD_DOC, SERVER_SETTINGS_DOC, CONFIGURATION_DOC, TROUBLESHOOTING_DOC, DEBUG_SKILL_FILE, WIZARD_FILE] as const
type ReactionTimingPage = (typeof REACTION_TIMING_PAGES)[number]

/** The troubleshooting page's acknowledgement-reaction entry: its bold title line. */
const TROUBLESHOOTING_REACTION_ENTRY = '**Acknowledgement reaction missing or stuck**'

/**
 * The entry of `file` titled by the bold line `title`: that line and its body,
 * the paragraph after it (blank lines between skipped) up to the next blank
 * line. Throws unless exactly one line is `title`, or when no body line
 * follows it before a heading, another bold title or the end.
 */
function boldEntry(text: string, title: string, file: string): string {
  const lines = text.split('\n')
  const at = lines.flatMap((line, i) => (line === title ? [i] : []))
  if (at.length !== 1) throw new Error(`${file}: ${at.length} lines read "${title}", expected 1`)
  const start = lines.findIndex((line, i) => i > at[0] && line.trim() !== '')
  if (start < 0 || /^#{1,6}\s/.test(lines[start].trim()) || /^\*\*[^*]+\*\*$/.test(lines[start].trim())) throw new Error(`${file}: "${title}" has no body`)
  const end = lines.findIndex((line, i) => i > start && line.trim() === '')
  return [title, ...lines.slice(start, end < 0 ? lines.length : end)].join('\n')
}

/**
 * Each page's passages about the reaction keys or the prompt keys alone, where
 * no sentence may give a server start as its only timing: server-settings'
 * `### Acknowledgement reactions`, the troubleshooting entry, the debugging
 * skill's symptom, the wizard's server-wide step and its system prompt step.
 */
const REACTION_PASSAGES: Record<ReactionTimingPage, readonly ((text: string) => string)[]> = {
  [RELOAD_DOC]: [],
  [SERVER_SETTINGS_DOC]: [(text) => requiredSection(text, '### Acknowledgement reactions', SERVER_SETTINGS_DOC)],
  [CONFIGURATION_DOC]: [],
  [TROUBLESHOOTING_DOC]: [(text) => boldEntry(text, TROUBLESHOOTING_REACTION_ENTRY, TROUBLESHOOTING_DOC)],
  [DEBUG_SKILL_FILE]: [(text) => requiredSection(text, '### Symptom: Acknowledgement reaction missing or stuck', DEBUG_SKILL_FILE)],
  [WIZARD_FILE]: [
    (text) => requiredSection(text, WIZARD_SERVER_WIDE_HEADING, WIZARD_FILE),
    (text) => requiredSection(text, WIZARD_SYSTEM_PROMPT_HEADING, WIZARD_FILE),
  ],
}

/** A sentence break: after `.`, `!` or `?` and a space ("e.g." and "i.e." excepted). */
const SENTENCE_BREAK = /(?<=[.!?])(?<!\b(?:e\.g|i\.e)\.)\s+/

/** `paragraph`'s sentences, split at `SENTENCE_BREAK` only outside backtick code spans. Pure. */
function splitSentences(paragraph: string): string[] {
  const sentences = ['']
  for (const [token] of paragraph.matchAll(/`[^`]*`|[^`]+|`/g)) {
    const [first, ...rest] = token.startsWith('`') ? [token] : token.split(SENTENCE_BREAK)
    sentences[sentences.length - 1] += first
    sentences.push(...rest)
  }
  return sentences.map((sentence) => sentence.trim())
}

/**
 * `text`'s sentences outside fenced code, flattened: a heading, a line wholly
 * in bold and each table cell stand alone, a list item opens a new paragraph,
 * and a paragraph splits after `.`, `!` or `?` and a space ("e.g." and "i.e."
 * excepted), never inside a code span. Pure.
 */
function sentencesOf(text: string): string[] {
  const units: string[][] = []
  let open = false
  for (const line of splitFences(text).prose.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') {
      open = false
      continue
    }
    if (trimmed.startsWith('|')) {
      units.push(...tableCells(trimmed).map((cell) => [cell]))
      open = false
      continue
    }
    const alone = /^#{1,6}\s/.test(trimmed) || /^\*\*[^*]+\*\*$/.test(trimmed)
    if (!open || alone || /^(?:[-*]|\d+\.)\s/.test(trimmed)) units.push([line])
    else units[units.length - 1].push(line)
    open = !alone
  }
  return units.flatMap((lines) => splitSentences(flat(lines.join('\n')))).filter((sentence) => sentence !== '')
}

/** A server start given as a sentence's timing. */
const SERVER_START_TIMING: readonly RegExp[] = [
  /\b(?:take|takes|took|taking) effect (?:only )?(?:at|on) (?:the )?(?:next )?server (?:start(?:up)?|restart)\b/i,
  /\b(?:apply|applies|applied) (?:only )?at (?:the )?(?:next )?server start(?:up)?\b/i,
  /\brequires? a server (?:start|restart)\b/i,
]

/** `sentence` gives a server start as its timing and no next launch. */
const serverStartOnly = (sentence: string): boolean => SERVER_START_TIMING.some((timing) => timing.test(sentence)) && !/\bnext launch\b/i.test(sentence)

/** Each group of `TIMED_SETTINGS` and the phrase that names the whole group. */
const TIMED_GROUPS: readonly [settings: readonly NextLaunchSetting[], phrase: RegExp][] = [
  [PROMPT_SETTINGS, /\bprompt (?:keys|settings)\b/i],
  [REACTION_SETTINGS, /\breaction (?:keys|settings)\b/i],
]

/**
 * The sentences of `page` (its text `text`) that give the prompt or reaction
 * keys a server start as their only timing, each flattened, once: anywhere,
 * one that names a key of `TIMED_SETTINGS` and is server-start-only, or one
 * saying "every server-wide setting but …" that leaves a group out (names
 * neither both its keys nor the group, "the prompt keys" or "the reaction
 * keys"); in the page's passages about those keys, any server-start-only
 * sentence. Pure.
 */
function serverStartOnlyClaims(page: ReactionTimingPage, text: string): string[] {
  const namesKey = (sentence: string) => TIMED_SETTINGS.some((setting) => codeSpans(sentence).includes(setting))
  const namesGroups = (sentence: string) => TIMED_GROUPS.every(([settings, phrase]) => settings.every((setting) => codeSpans(sentence).includes(setting)) || phrase.test(sentence))
  const anywhere = sentencesOf(text).filter((sentence) =>
    (namesKey(sentence) && serverStartOnly(sentence)) || (/\bevery server-wide setting but\b/i.test(sentence) && !namesGroups(sentence)))
  const inPassages = REACTION_PASSAGES[page].flatMap((passage) => sentencesOf(passage(text))).filter(serverStartOnly)
  return [...new Set([...anywhere, ...inPassages])]
}

/** `text` with `sentence` as new lines right after its one line equal to `line`; throws unless exactly one is. */
function withSentenceAfter(text: string, line: string | RegExp, sentence: string): string {
  const lines = text.split('\n')
  const at = lines.flatMap((l, i) => ((typeof line === 'string' ? l === line : line.test(l)) ? [i] : []))
  if (at.length !== 1) throw new Error(`${at.length} lines match ${String(line)}, expected 1`)
  return [...lines.slice(0, at[0] + 1), ...sentence.split('\n'), ...lines.slice(at[0] + 1)].join('\n')
}

/** The preview line of a setting that takes effect at the next server start after the apply. */
const SERVER_START_PREVIEW_LINE = /takes effect at the next server start after that\./

/** The preview table of each page that explains the preview's lines. */
const PREVIEW_TABLES: readonly [file: string, table: (doc: string) => { rows: string[][] }][] = [
  [RELOAD_DOC, (doc) => firstTable(markdownSection(markdownSection(doc, '# Reload'), '## Reading the preview'))],
  [DEBUG_SKILL_FILE, (doc) => firstTable(requiredSection(doc, '### Pending changes', DEBUG_SKILL_FILE))],
]

/**
 * The prompt and reaction keys (`TIMED_SETTINGS`) named, outside a sentence
 * opening "Never", in the preview table's row of the line that takes effect
 * at the next server start after the apply (`SERVER_START_PREVIEW_LINE`), or
 * a problem unless exactly one row quotes that line. Pure.
 */
function serverStartPreviewRowProblems(table: (doc: string) => { rows: string[][] }, doc: string): string[] {
  const rows = table(doc).rows.filter(([line]) => SERVER_START_PREVIEW_LINE.test(line))
  if (rows.length !== 1) return [`${rows.length} preview rows quote the next-server-start line, expected 1`]
  const outsideNever = rows[0].flatMap(sentencesOf).filter((sentence) => !/^Never\b/.test(sentence))
  return TIMED_SETTINGS.filter((setting) => outsideNever.some((sentence) => codeSpans(sentence).includes(setting))).map((setting) => `the next-server-start row names \`${setting}\` outside "Never"`)
}

describe('the prompt keys take effect at the next launch, the reaction keys at the next launch or the next server start, whichever comes first', () => {
  const previewRowNamed = (settings: readonly string[]) => settings.map((setting) => `the next-server-start row names \`${setting}\` outside "Never"`)
  const isPreviewRow = (line: string) => line.startsWith('| ') && SERVER_START_PREVIEW_LINE.test(line)

  test.each(PREVIEW_TABLES)('%s: the preview row of the next-server-start line names the prompt and reaction keys only under "Never"', (file, table) => {
    expect(serverStartPreviewRowProblems(table, operatorText(file))).toEqual([])
  })

  test.each(PREVIEW_TABLES.flatMap(([file, table]) => [PROMPT_SETTINGS, REACTION_SETTINGS].map((settings) => [file, settings.join(' and '), table, settings] as const)))(
    `self-check: %s with %s put back in that row's examples fails the case`,
    (file, _names, table, settings) => {
      const edited = withLineEdited(operatorText(file), isPreviewRow, (line) => line.replace(/ \|$/, ` Also ${settings.map(code).join(' or ')}. |`))
      expect(serverStartPreviewRowProblems(table, edited)).toEqual(previewRowNamed(settings))
    },
  )

  test(`self-check: ${DEBUG_SKILL_FILE} with that row's "Never" sentence reworded fails the case`, () => {
    const table = PREVIEW_TABLES.find(([file]) => file === DEBUG_SKILL_FILE)![1]
    const doc = operatorText(DEBUG_SKILL_FILE)
    const edited = withLineEdited(doc, (line) => isPreviewRow(line) && line.includes(`Never ${code(TIMED_SETTINGS[0])}`), (line) => line.replace('Never ', 'Like '))
    expect(edited).not.toBe(doc)
    expect(serverStartPreviewRowProblems(table, edited)).toEqual(previewRowNamed(TIMED_SETTINGS))
  })

  test.each([...REACTION_TIMING_PAGES])('%s gives the prompt and reaction keys no server start as their only timing', (page) => {
    expect(serverStartOnlyClaims(page, operatorText(page))).toEqual([])
  })

  test.each([
    [SERVER_SETTINGS_DOC, 'Both settings take effect only at server startup after a [confirmed change](reload.md#what-a-confirmation-applies).', '### Acknowledgement reactions'],
    [DEBUG_SKILL_FILE, 'Both settings\nrequire a server start after a confirmed change.', '### Symptom: Acknowledgement reaction missing or stuck'],
    [WIZARD_FILE, 'Both settings require a server start after confirmation.', WIZARD_SERVER_WIDE_HEADING],
    [TROUBLESHOOTING_DOC, 'Check that the confirmed settings took effect at server start.', TROUBLESHOOTING_REACTION_ENTRY],
    [DEBUG_SKILL_FILE, 'Like every server-wide setting but the switch `allow_invited_channels`, which applies at once, it takes effect at the next server start.', '### Symptom: Permission relay not working'],
    [SERVER_SETTINGS_DOC, '`ack_reaction` takes effect at the next server start.', '## Server-wide settings'],
    [DEBUG_SKILL_FILE, 'Its refusal reads `the file is not readable. To fix: move it` and `ack_reaction` takes effect at the next server start.', '### Symptom: Permission relay not working'],
    [SERVER_SETTINGS_DOC, '`system_prompt_mode` takes effect at the next server start.', '## Server-wide settings'],
    [CONFIGURATION_DOC, 'A confirmed `append_system_prompt_file` change takes effect only at the next server start.', '### Next-launch settings'],
    [RELOAD_DOC, 'A changed top-level `append_system_prompt_file` or `system_prompt_mode` requires a server restart.', '## When next-launch and server-wide changes take effect'],
    [DEBUG_SKILL_FILE, 'Like every server-wide setting but the switch, `stop_hook_bootstrap` and the reaction keys, it takes effect at the next server start.', '### Symptom: Permission relay not working'],
    [DEBUG_SKILL_FILE, 'Like every server-wide setting but the switch, `stop_hook_bootstrap` and the prompt keys, it takes effect at the next server start.', '### Symptom: Permission relay not working'],
    [WIZARD_FILE, 'Both settings apply at the next server start.', WIZARD_SYSTEM_PROMPT_HEADING],
    [WIZARD_FILE, '`append_system_prompt_file` and `system_prompt_mode` apply at the next server start.', WIZARD_TAKES_EFFECT_HEADING],
  ] as const)('self-check: %s with "%s" put in its own section fails the scan on that sentence', (page, sentence, after) => {
    const text = operatorText(page)
    const before = serverStartOnlyClaims(page, text)
    const added = serverStartOnlyClaims(page, withSentenceAfter(text, after, sentence)).filter((claim) => !before.includes(claim))
    expect(added).toEqual([flat(sentence)])
  })

  test.each([
    [SERVER_SETTINGS_DOC, 'A changed `port` takes effect only at the next server start.', '## Server-wide settings'],
    [SERVER_SETTINGS_DOC, '`CSCB_AD_VERBOSE` requires a server start after you change it.', '## Environment Variables'],
    [TROUBLESHOOTING_DOC, 'Check that the confirmed `port` took effect at server start.', /^\*\*A fix to config\.json is ignored after a failed first start\*\*/],
    [DEBUG_SKILL_FILE, 'Like every server-wide setting but the switch, `stop_hook_bootstrap`, the prompt keys and the reaction keys, it takes effect at the next server start.', '### Symptom: Permission relay not working'],
    [SERVER_SETTINGS_DOC, 'A changed `fresh_system_prompt` takes effect at the next server start.', '## Server-wide settings'],
  ] as const)('self-check: %s with the true sentence "%s" put in a section of another setting passes the scan', (page, sentence, after) => {
    const text = operatorText(page)
    expect(serverStartOnlyClaims(page, withSentenceAfter(text, after, sentence))).toEqual(serverStartOnlyClaims(page, text))
  })

  test(`self-check: ${TROUBLESHOOTING_DOC} with a blank line after the reaction entry's title still yields its body, and a title with no body throws`, () => {
    const text = operatorText(TROUBLESHOOTING_DOC)
    const entry = boldEntry(text, TROUBLESHOOTING_REACTION_ENTRY, TROUBLESHOOTING_DOC)
    expect(entry.split('\n').length).toBeGreaterThan(1)
    expect(boldEntry(withSentenceAfter(text, TROUBLESHOOTING_REACTION_ENTRY, ''), TROUBLESHOOTING_REACTION_ENTRY, TROUBLESHOOTING_DOC)).toBe(entry)
    expect(() => boldEntry(withSentenceAfter(text, TROUBLESHOOTING_REACTION_ENTRY, '\n**Another entry**'), TROUBLESHOOTING_REACTION_ENTRY, TROUBLESHOOTING_DOC)).toThrow('has no body')
    expect(() => boldEntry(`${TROUBLESHOOTING_REACTION_ENTRY}\n\n`, TROUBLESHOOTING_REACTION_ENTRY, TROUBLESHOOTING_DOC)).toThrow('has no body')
  })

  test('self-check: a fenced block and a code span holding ". " split no sentence', () => {
    expect(sentencesOf('Run this:\n```\nfirst. Second\n```\n\nIt reads `a. b` and `c`. Next one.')).toEqual(['Run this:', 'It reads `a. b` and `c`.', 'Next one.'])
  })

  describe(`the prompt and reaction timing in ${WIZARD_FILE}`, () => {
    const wizard = () => operatorText(WIZARD_FILE)

    test.each(WIZARD_TIMING_ROWS)('%s', (_element, passage, required) => {
      expect(docRowProblems(passage, required, wizard())).toEqual([])
    })

    test.each(WIZARD_TIMING_ROWS)('self-check: %s: each item cut from the step is reported by the row', (_element, passage, required) => {
      for (const item of required.map(resolveItem)) {
        const edited = withItemCut(wizard(), passage, item)
        expect(docRowProblems(passage, required, edited)).toContain(`lacks ${String(item)}`)
      }
    })

    test('self-check: the prompt keys given the reaction keys\' "or the next server start" in that step fail the prompt row', () => {
      const [, passage, required] = WIZARD_PROMPT_TIMING_ROW
      const edited = wizard().replace("at that persona's next launch, its instance kept", "at that persona's next launch or the next server start, its instance kept")
      expect(edited).not.toBe(wizard())
      expect(docRowProblems(passage, required, edited)).toEqual([`lacks ${String(promptKeysTiming())}`])
    })
  })
})

describe('the README describes both channel modes', () => {
  const readme = () => referenceText()

  describe('headings', () => {
    test.each(README_DEO_PLACEMENTS.map((p) => [p.heading, p] as const))('"%s" appears once, in its placed section', (_heading, placement) => {
      expect(placementProblems(readme(), placement)).toEqual([])
    })

    test.each(README_DEO_PLACEMENTS.flatMap((p) => [
      ['renamed', p, (text: string) => withLineEdited(text, (line) => line === p.heading, (line) => `${line} again`)],
      ['removed', p, (text: string) => withLineEdited(text, (line) => line === p.heading, () => '')],
      ['moved', p, (text: string) => withSectionMovedToEnd(text, p.heading)],
    ] as const).map(([how, p, edit]) => [p.heading, how, p, edit] as const))('self-check: "%s" %s, on an edited copy, fails its case', (_heading, _how, placement, edit) => {
      const edited = edit(readme())
      expect(edited).not.toBe(readme())
      expect(placementProblems(edited, placement)).not.toEqual([])
    })
  })

  describe('rows', () => {
    test.each(README_DEO_ROWS)('%s', (element, passage, required) => {
      expect({ element, problems: docRowProblems(passage, required, readme()) }).toEqual({ element, problems: [] })
    })

    test.each(README_DEO_ROWS)('self-check: %s: each of its items, cut from its passage in the README, is reported by the row', (element, passage, required) => {
      expect({ element, problems: docRowProblems(passage, required, readme()) }).toEqual({ element, problems: [] })
      for (const item of required.map(resolveItem)) {
        const edited = withItemCut(readme(), passage, item)
        expect(passage(edited)).not.toBe(passage(readme()))
        expect({ element, item: String(item), reported: docRowProblems(passage, required, edited).includes(`lacks ${String(item)}`) }).toEqual({ element, item: String(item), reported: true })
      }
    })

    test.each([
      ['a persona has its own identity and worker', 'own Slack app and identity', 'shared Slack app and identity'],
      ['a persona has its own identity and worker', 'Agent instance', 'shared terminal'],
      ['a persona has its own identity and worker', 'working directory', 'workspace label'],
      ['direct messages require enabled DMs', 'With `dm.enabled: true`,', 'With `dm.enabled: false`,'],
      ['direct messages require enabled DMs', 'With `dm.enabled: true`, it can also', 'It can always'],
      ['the channels a persona serves, per mode', 'non-off applied channel choices', 'off applied channel choices'],
      ["what a persona's tool calls may target, per mode", 'in strict mode only in its configured non-off channels', 'in strict mode in any channel'],
      ["what a persona's tool calls may target, per mode", 'where the call goes to Slack, which decides', 'where CSCB decides without calling Slack'],
    ])('self-check: introduction: %s rejects reversed "%s"', (label, original, reversal) => {
      const row = README_DEO_ROWS.find(([name]) => name === `introduction: ${label}`)
      if (row === undefined) throw new Error(`no introduction row for ${label}`)
      const [, passage, required] = row
      for (const text of [readme(), wrappedIntroduction(readme())]) {
        expect(docRowProblems(passage, required, text)).toEqual([])
        const edited = text.replace(rawLiteral(original), () => reversal)
        expect(passage(edited)).not.toBe(passage(text))
        expect(docRowProblems(passage, required, edited).length).toBeGreaterThan(0)
      }
    })

    test.each(['Claude Code', 'Codex'])('self-check: introduction rejects a %s-only introduction', (agent) => {
      const row = README_DEO_ROWS.find(([name]) => name === 'introduction: both supported Agents')
      if (row === undefined) throw new Error('no introduction supported Agents row')
      const [, passage, required] = row
      for (const text of [readme(), wrappedIntroduction(readme())]) {
        expect(docRowProblems(passage, required, text)).toEqual([])
        const edited = text.replace(rawLiteral('Claude Code or Codex'), () => agent)
        expect(passage(edited)).not.toBe(passage(text))
        expect(docRowProblems(passage, required, edited)).toEqual([`lacks ${String(resolveItem(required[0]!))}`])
        // All persona, DM and channel facts remain: only Agent support was lost.
        for (const [, otherPassage, otherRequired] of README_DEO_ROWS.filter(([name]) => name.startsWith('introduction:') && name !== row[0])) {
          expect(docRowProblems(otherPassage, otherRequired, edited)).toEqual([])
        }
      }
    })

    test.each([
      'Each persona has its own Slack app and identity, Agent instance and working directory.',
      'With `dm.enabled: true`, it can also receive direct messages.',
    ])('self-check: introduction rejects "%s" moved after channel choices', (sentence) => {
      const row = README_DEO_ROWS.find(([name]) => name === 'introduction: persona definition and conditional DMs precede channel choices')
      if (row === undefined) throw new Error('no introduction ordering row')
      const [, passage, required] = row
      for (const text of [readme(), wrappedIntroduction(readme())]) {
        expect(docRowProblems(passage, required, text)).toEqual([])
        const intro = passage(text)
        const body = readmeIntroductionBody(text)
        const found = body.match(rawLiteral(sentence))
        if (found === null) throw new Error(`introduction lacks ${sentence}`)
        const edited = text.replace(body, () => `${body.replace(found[0], () => '')}\n${found[0]}\n`)
        expect(passage(edited)).not.toBe(intro)
        expect(docRowProblems(passage, required, edited).length).toBeGreaterThan(0)
        // Identity and DM facts remain present: only their teaching order was reversed.
        for (const [, otherPassage, otherRequired] of README_DEO_ROWS.filter(([name]) => name.startsWith('introduction:') && name !== row[0])) {
          expect(docRowProblems(otherPassage, otherRequired, edited)).toEqual([])
        }
      }
    })

    test('introduction permits paragraph splitting and wrapping, but facts below its first section cannot satisfy it', () => {
      const text = readme()
      const intro = readmeIntroduction(text)
      const body = readmeIntroductionBody(text)
      const wrapped = wrappedIntroduction(text)
      const relocated = text.replace(body, '\n').replace('## Quick Start', `## Quick Start\n\n${body}`)
      expect(readmeIntroduction(wrapped)).toBe(intro)
      expect(readmeIntroduction(relocated)).not.toBe(intro)
      for (const [, passage, required] of README_DEO_ROWS.filter(([name]) => name.startsWith('introduction:'))) {
        expect(docRowProblems(passage, required, text)).toEqual([])
        expect(docRowProblems(passage, required, wrapped)).toEqual([])
        expect(docRowProblems(passage, required, relocated).length).toBeGreaterThan(0)
      }
    })

    test.each([
      ['changing mode preserves applied channel choices', 'Mode changes preserve', 'Mode changes discard'],
      ['changing mode preserves applied channel choices', 'including choices made while open mode was active', 'except choices made while open mode was active'],
      ['four persistent listening choices with missing choices unresolved', 'A missing or unreadable assignment holds affected intake; it is not a saved `off` choice', 'A missing or unreadable assignment defaults to `off`'],
      ['four persistent listening choices with missing choices unresolved', 'A mode switch preserves them', 'A mode switch resets them'],
      ['four persistent listening choices with missing choices unresolved', 'never inherits its previous incarnation’s choices', 'inherits its previous incarnation’s choices'],
    ])('self-check: Channel modes: %s rejects omission or reversal of "%s"', (label, original, reversal) => {
      const element = `Channel modes: ${label}`
      const row = README_DEO_ROWS.find(([name]) => name === element)
      if (row === undefined) throw new Error(`no README row for ${element}`)
      const [, passage, required] = row
      const text = readme()
      expect(docRowProblems(passage, required, text)).toEqual([])
      for (const replacement of ['', reversal]) {
        const edited = text.replace(original, replacement)
        expect(edited).not.toBe(text)
        expect(passage(edited)).not.toBe(passage(text))
        expect(docRowProblems(passage, required, edited).length).toBeGreaterThan(0)
      }
    })

    test.each(([
      ['Channel modes: current verified membership and join defaults', [
        ['requires current verified membership', 'requires historical membership'],
        ["learned from Slack's join event for the app when invited", "learned only from a complete inventory, never from an invitation"],
        ['the app needs the `member_joined_channel` subscription', 'the app needs no join-event subscription'],
        ['or from startup catch-up', 'never from startup catch-up'],
        ['An invitation request is not proof until qualifying evidence arrives', 'An invitation request alone is proof'],
        ['listing a channel, hearing a message or posting alone is not evidence', 'listing a channel, hearing a message or posting alone is evidence'],
        ['starts at `off` in strict or `mentions` in open', 'starts at `mentions` in strict or `off` in open'],
        ['using the mode when the join is applied', 'using the mode when the invitation is requested'],
        ['Duplicate joins and mode switches preserve choices, including `off`', 'Duplicate joins and mode switches reset choices, including `off`'],
      ]],
      ['Channel modes: four persistent listening choices with missing choices unresolved', [
        ['holds affected intake', 'drops affected intake'],
        ['it is not a saved `off` choice', 'it is a saved `off` choice'],
        ["A newly verified member gets the mode's join default described above, preserving any existing choice", "Any missing assignment gets the mode's join default, resetting any existing choice"],
      ]],
      ['Channel modes: changing mode preserves applied channel choices', [
        ['when no prior choice existed', 'even when an off choice existed'],
        ['with current verified membership, switching to strict can activate that choice without another manual listing step', 'switching to strict requires another manual listing step'],
        ['Existing `off` choices stay off', 'Existing `off` choices become mentions'],
        ['review and confirm an explicit `off` assignment **before switching to strict**', 'assign off after switching to strict'],
      ]],
      [`Channel modes: ${RECEIVE_ALL_SHARED} requires current eligible effective-all siblings`, [
        ['this persona and another currently eligible member have effective `all`', 'this persona alone has saved `all`'],
        ['currently eligible member', 'historically listed member'],
        ['have effective `all`', 'have saved `all`'],
        ['A saved-all choice alone does not count', 'A saved-all choice alone counts'],
        ['departed or unverified personas cannot supply it', 'departed or unverified personas can supply it'],
        ['a persona on `thread_hybrid` never counts', 'a persona on `thread_hybrid` counts too'],
        ['otherwise the reason is `receive_all`', 'otherwise the reason is `receive_all_shared`'],
      ]],
      ['Channel modes: four persistent listening choices with missing choices unresolved', [
        ["A persona's saved choice is the `delivery` value", "A persona's saved choice is its effective choice"],
        ['the saved value stays as it is', 'the saved value is reset to `off`'],
      ]],
      ['Channel modes: a removed key rejects configuration with replacement guidance', [
        ['A configuration still holding a removed key is rejected with an error naming its replacement', 'A configuration from an earlier release is rejected at load until it is prepared by hand; a manual edit is required'],
        ['is rejected with an error naming its replacement', 'is accepted without naming its replacement'],
        [REMOVED_CONFIGURATION_KEYS_LINK, CONFIGURATION_REJECTIONS_LINK],
      ]],
      ['security: Slack Connect channels are never served in open mode', [
        ['**Slack Connect channels are never served in open mode.**', '**Slack Connect channels are never served.**'],
        ['only in strict mode, at a non-off choice, with current verified membership', 'in either mode, even at off or without current verified membership'],
        ['Open discovery saves `mentions` when no choice exists', 'Open discovery resets every choice to `mentions`'],
        ['switching to strict can activate it without another listing step', 'switching to strict requires another listing step'],
        [`[preview and off-first warning]${anchorLink(TURNING_OPEN_MODE_HEADING)}`, 'preview and off-first warning'],
      ]],
      [`"${SILENT_INVITED_TITLE}": an externally shared channel`, [
        ['Open mode never serves it', 'Open mode serves it'],
        ['Strict mode requires a non-off saved choice and current verified membership', 'Serve it in strict mode, with the channel listed'],
        ['Open discovery may already have saved `mentions`', 'Open discovery requires a new listing'],
        [`[preview and off-first warning](${relative(dirname(DEBUG_SKILL_FILE), CHANNEL_MODES_DOC)}${anchorLink(TURNING_OPEN_MODE_HEADING).slice(1, -1)})`, 'preview and off-first warning'],
      ]],
      [`"${UNCLAIMED_ENTRY_TITLE}": the ${UNCLAIMED_CHANNEL} fix in open mode, each reason (FUNGIBLE_REFUSAL_TEXTS); strict mode needs a non-off saved choice and current verified membership; malformed IDs and group DMs remain excluded`, [
        ['requires strict mode, a non-off saved choice', 'requires strict mode, with the channel listed'],
        ['current verified membership', 'historical membership'],
        ['a group DM remains excluded', 'a group DM is eligible'],
        ['on switching to strict without a new listing', 'only after a new listing'],
        [`[preview and off-first warning](${relative(dirname(DEBUG_SKILL_FILE), CHANNEL_MODES_DOC)}${anchorLink(TURNING_OPEN_MODE_HEADING).slice(1, -1)})`, 'preview and off-first warning'],
      ]],
      [`Channel modes: a persona's ${code(DELIVERY_KEY)} applies as written in another persona's destination`, [
        ['applies as written in a channel where another persona posts', 'is held at `mentions` in a channel where another persona posts'],
      ]],
      ['Channel modes: the on-purpose example, a second persona hearing the first persona\'s destination to review its prompts', [
        ["`reviewer`'s entry is `all`", "`reviewer`'s entry is `off`"],
        ["`reviewer` sees each of `planner`'s prompts and notices there", "`reviewer` never sees `planner`'s prompts and notices there"],
      ]],
      ['Channel modes: the loop warning for two personas hearing each other in a destination, thread_hybrid channels included', [
        ['can answer each other in a loop', 'never answer each other'],
        ['This includes `thread_hybrid` channels', 'This excludes `thread_hybrid` channels'],
        ['keep one of them at `mentions`', 'keep both of them at `all`'],
      ]],
      [`Channel modes: the warning against two personas at ${ALL} in one channel or in one thread`, [
        ['Two personas in one thread they are both in can keep answering each other the same way', 'Two personas in one thread never answer each other'],
      ]],
      ['security: anyone who can reach the persona can set any eligible channel it is in to any value, one they are not in included, and open-mode choices persist into strict mode', [
        ['to any value, including a channel they are not in', 'to `all`, only in a channel they are in'],
        ['stays in force when strict mode is turned on', 'is discarded when strict mode is turned on'],
      ]],
      ['receiving: current verified eligibility in both modes', [
        ['current verified eligible membership', 'listed or historical membership'],
        ['a trustworthy non-off choice', 'a missing choice defaulting to off'],
        ['explicit non-external-sharing evidence', 'unknown external-sharing evidence'],
        ['Off suppresses mentions and broadcasts', 'Off enables mentions and broadcasts'],
        ['unresolved facts withhold affected acknowledgement while independent recipients and accepted work can progress', 'unresolved facts acknowledge a drop and block independent recipients and accepted work'],
      ]],
      [`receiving: the ${RECEIVE_ALL_SHARED} row requires current eligible effective-all siblings`, [
        ['Neither a direct mention nor a broadcast, with effective `all`', 'A direct mention or broadcast, with saved `all`'],
        ['this persona and another currently eligible persona in the same channel', 'this persona alone or another historical persona in a different channel'],
        ['another currently eligible persona', 'another historically listed persona'],
        ['departed, unverified or off ones do not', 'departed, unverified or off ones count too'],
        ['a persona on `thread_hybrid` never does', 'a persona on `thread_hybrid` counts too'],
      ]],
      ['receiving: the receive_all row, scoped per mode', [
        ['no other persona is currently eligible and effectively all there', 'no other persona has a saved-all entry there'],
        ['after current membership and eligibility checks', 'whether or not that app remains in the channel'],
      ]],
      ['receiving: a reply in a thread this persona is in, under effective thread_hybrid', [
        ['a reply in a thread this persona is in', 'any reply in the channel'],
        ["A thread's channel message never arrives this way", "A thread's channel message also arrives this way"],
      ]],
    ] as const).flatMap(([element, mutations]) => mutations.map(([original, reversal]) => [element, original, reversal] as const)))(
      'self-check: %s rejects omission or reversal of "%s"', (element, original, reversal) => {
        const row = README_DEO_ROWS.find(([name]) => name === element)
        if (row === undefined) throw new Error(`no README row for ${element}`)
        const [, passage, required] = row
        const text = readme()
        expect(docRowProblems(passage, required, text)).toEqual([])
        for (const replacement of ['', reversal]) {
          const edited = text.replaceAll(original, replacement)
          expect(edited).not.toBe(text)
          expect(passage(edited)).not.toBe(passage(text))
          expect(docRowProblems(passage, required, edited).length).toBeGreaterThan(0)
        }
      },
    )

    test('self-check: an item whose builder throws fails its own row with the error, and the row still reads its other items', () => {
      const passage = readmeSection('## Reading the preview')
      const broken = () => {
        throw new Error('modeSwitchLine renders no mode or persona list')
      }
      expect(docRowProblems(passage, [broken, ci('no such phrase anywhere')], readme())).toEqual([
        'modeSwitchLine renders no mode or persona list',
        `lacks ${String(ci('no such phrase anywhere'))}`,
      ])
    })
  })

  describe('pointers from the configuration sections', () => {
    test.each(CONFIGURATION_POINTERS)('"%s" links "%s", and the link resolves', (section, target) => {
      expect(pointerProblems(readme(), section, target)).toEqual([])
    })

    test.each(CONFIGURATION_POINTERS)('self-check: "%s" with its link to "%s" dropped, or that heading renamed, fails', (section, target) => {
      const anchor = anchorLink(target).slice(2, -1)
      const unlinked = readme().replaceAll(`](${CHANNEL_MODES_FROM_CONFIGURATION}#${anchor})`, ']')
      expect(unlinked).not.toBe(readme())
      expect(pointerProblems(unlinked, section, target)).toEqual([`no link to #${anchor}`])
      const renamed = withLineEdited(readme(), (line) => line === target, (line) => `${line} again`)
      expect(pointerProblems(renamed, section, target)).toEqual([`#${anchor} resolves to no heading`])
    })
  })

  describe(`the tools table`, () => {
    const toolsTable = (text: string) => firstTable(requiredSection(text, TOOLS_HEADING, USER_DOCS_NAME))

    test(`its first column lists exactly six tools: ${TARGETING_TOOLS.join(', ')} and ${SET_CHANNEL_DELIVERY_TOOL}`, () => {
      const { header, rows } = toolsTable(readme())
      expect(header[0]).toBe('Tool')
      expect(rows.map(([tool]) => tool).sort()).toEqual([...TARGETING_TOOLS, SET_CHANNEL_DELIVERY_TOOL].map(code).sort())
    })

    test(`self-check: the ${SET_CHANNEL_DELIVERY_TOOL} row removed, duplicated, or the tool renamed in src/, fails its row`, () => {
      const passage = toolRowOf(SET_CHANNEL_DELIVERY_TOOL)
      const isRow = (line: string) => line.startsWith(`| ${TOOL} |`)
      const removed = withLineEdited(readme(), isRow, () => '')
      const duplicated = withLineEdited(readme(), isRow, (line) => `${line}\n${line}`)
      expect(() => passage(removed)).toThrow('0 table rows')
      expect(() => passage(duplicated)).toThrow('2 table rows')
      expect(() => toolRowOf(`${SET_CHANNEL_DELIVERY_TOOL}_renamed`)(readme())).toThrow('0 table rows')
      expect(toolsTable(removed).rows.map(([tool]) => tool)).not.toContain(TOOL)
    })

    test('self-check: a third residual bullet fails no case: the residual rows and the six-tool case still pass', () => {
      const edited = withLineEdited(
        readme(),
        (line) => line.startsWith('- The same holds in a group DM the app belongs to'),
        (line) => `${line}\n- Slack accepts a reaction in a channel the app is not in.`,
      )
      const residualRows = README_DEO_ROWS.filter(([element]) => element.startsWith('Tools: the known residual') || element.startsWith('Tools: the permission-prompt note'))
      expect(residualRows).toHaveLength(3)
      expect(residualRows.flatMap(([, passage, required]) => docRowProblems(passage, required, edited))).toEqual([])
      expect(toolsTable(edited).rows).toHaveLength(TARGETING_TOOLS.length + 1)
    })
  })

  describe('"Reading the preview": the lines it quotes are the builders\'', () => {
    describe(`the switch's line in its second carrier, ${WIZARD_FILE}`, () => {
      const wizard = () => operatorText(WIZARD_FILE)
      const [element, passage, required] = WIZARD_SWITCH_LINE_ROW

      test(element, () => {
        expect(docRowProblems(passage, required, wizard())).toEqual([])
      })

      test('self-check: the quote cut from the step, or reworded, is reported by the row', () => {
        for (const item of required.map(resolveItem)) {
          const edited = withItemCut(wizard(), passage, item)
          expect(docRowProblems(passage, required, edited)).toContain(`lacks ${String(item)}`)
        }
        const reworded = wizard().replace('applied in place at once, from the next event,', 'applied at once, from the next event,')
        expect(reworded).not.toBe(wizard())
        expect(docRowProblems(passage, required, reworded)).not.toEqual([])
      })

      test('self-check: the step found by its title, so its heading renamed is reported', () => {
        const renamed = withLineEdited(wizard(), (line) => WIZARD_TAKES_EFFECT_HEADING.test(line), (line) => `${line} again`)
        expect(docRowProblems(passage, required, renamed)).toEqual([`${WIZARD_FILE} has no heading matching ${String(WIZARD_TAKES_EFFECT_HEADING)}`])
        const renumbered = withLineEdited(wizard(), (line) => WIZARD_TAKES_EFFECT_HEADING.test(line), (line) => line.replace(/Step \d+/, 'Step 12'))
        expect(docRowProblems(passage, required, renumbered)).toEqual([])
      })
    })

    test(`every example's header line opens with PENDING_PREVIEW_TITLE`, () => {
      const blocks = splitFences(requiredSection(readme(), '## Reading the preview', USER_DOCS_NAME)).blocks
      expect(blocks.length).toBeGreaterThanOrEqual(1)
      for (const block of blocks) expect(block.body.split('\n').filter((line) => line.startsWith(PENDING_PREVIEW_TITLE))).toHaveLength(1)
    })

    describe('the preview examples through their builders and the real loader', () => {
      let dir: string

      beforeEach(() => {
        dir = realpathSync(mkdtempSync(join(tmpdir(), 'shipped-docs-preview-')))
      })

      afterEach(() => {
        rmSync(dir, { recursive: true, force: true })
      })

      /**
       * The page's example pending file is `composePendingFile` of
       * `renderPreview` for the effects its lines show, its fingerprint the
       * page's `<64 hex digits>` placeholder: `scribe` removed with 2 open
       * queued items; `helper` added with a working directory that does not
       * exist (the cause `checkPersonaWorkingDirectory` gives a path never
       * created in this test's temp dir); `planner`'s `channels` changed;
       * `reviewer`'s credentials content changed while it is up; `port`
       * changed with the Codex `helpdesk`'s MCP address; the top-level
       * `claude_config_dir` inherited by `planner` alone. So every line, the
       * header's counts included, is the builders' for that change.
       */
      test('the example pending file is composePendingFile of renderPreview for the effects it shows, its header counts included', () => {
        const helper = { index: 3, name: 'helper', key: 'helper' }
        const check = checkPersonaWorkingDirectory({ ...helper, working_directory: join(dir, 'helper') }, { others: [] })
        if (check.ok) throw new Error('a working directory this test never created exists')
        const plan = previewPlan({
          removed: [{ name: 'scribe', key: 'scribe', index: 3, queueOpenCount: 2 }],
          added: [{ ...helper, cannotComeUp: [{ step: 'working-directory', cause: check.cause }] }],
          inPlace: [{ name: 'planner', key: 'planner', index: 0, settings: ['channels'] }],
          credentials: [{ name: 'reviewer', key: 'reviewer', index: 1, path: '/home/operator/.config/claude-slack-channel-bots/reviewer-credentials.json', credentialsBroken: false, retrying: false }],
          settings: [
            { name: 'port', mcpUrlChangedFor: [{ name: 'helpdesk', key: 'helpdesk', index: 2 }] },
            { name: 'claude_config_dir', inheritedBy: [{ name: 'planner', key: 'planner', index: 0 }] },
          ],
        })
        const zeros = '0'.repeat(64)
        const composed = composePendingFile(zeros, renderPreview(plan))
        expect(composed).toContain(`${PENDING_FINGERPRINT_PREFIX}${zeros}`)
        const expected = composed.replace(`${PENDING_FINGERPRINT_PREFIX}${zeros}`, `${PENDING_FINGERPRINT_PREFIX}<64 hex digits>`)
        const fileHeader = expected.split('\n')[0]!
        const files = splitFences(requiredSection(readme(), '## Reading the preview', USER_DOCS_NAME)).blocks.filter((block) => block.body.startsWith(fileHeader))
        expect(files).toHaveLength(1)
        expect(files[0].body.trimEnd().split('\n')).toEqual(expected.trimEnd().split('\n'))
      })

      /**
       * The switch's line the debugging skill quotes is the one the real
       * loader's plan renders: the declarative `#### Example`, loaded in a
       * temp dir, switched to open mode with `reviewer`'s `channels` edited
       * too (so the switch's line is one of several). The rendered
       * `channel_mode` line names every persona present in both
       * configurations, in `config.json` order, and, generalized to the
       * skill's placeholders (`<open or strict>`, the placeholder list), it
       * is the skill's quote.
       */
      test("the switch's line through the real loader names every persona in both configurations in config.json order and is the debugging skill's quote", () => {
        const home = join(dir, 'home')
        mkdirSync(home)
        const load = (name: string, raw: unknown): PersonaConfig => {
          const path = join(dir, name)
          writeFileSync(path, JSON.stringify(raw))
          return loadPersonaConfig(path, home)
        }
        const example = JSON.parse(completeExample(readme())) as { personas: Record<string, unknown>[] } & Record<string, unknown>
        const applied = load('applied.json', example)
        const candidate = structuredClone(example)
        candidate[MODE_SWITCH_SETTING] = 'open'
        const byName = (name: string) => {
          const persona = candidate.personas.find((p) => p.name === name)
          if (persona === undefined) throw new Error(`the declarative Example has no persona "${name}"`)
          return persona
        }
        const planner = byName('planner')
        const reviewer = byName('reviewer')
        reviewer[CHANNELS_KEY] = [...(reviewer[CHANNELS_KEY] as unknown[]), { id: planner[PROMPTS_KEY], [DELIVERY_KEY]: MENTIONS }]
        const next = load('candidate.json', candidate)
        const plan = buildChangePlan(applied, { kind: 'valid', config: next }, { realPath: (path) => path })
        assertNoLeak(plan, 'preview plan')
        const lines = renderPreviewLines(plan)
        const switchLines = lines.filter((line) => line.startsWith(`server-wide setting ${MODE_SWITCH_SETTING} changed: `))
        expect(switchLines).toHaveLength(1)
        expect(lines.length).toBeGreaterThan(2)
        const inBoth = next.personas.filter((p) => applied.personas.some((a) => a.key === p.key))
        expect(inBoth.length).toBeGreaterThanOrEqual(2)
        const rawOrder = example.personas.map((p) => p.name as string)
        expect(inBoth.map((p) => p.name)).toEqual(rawOrder.filter((name) => inBoth.some((p) => p.name === name)))
        const ending = `, for ${inBoth.map((p) => renderPersonaRef(p.name, p.key)).join(', ')}.`
        expect(switchLines[0].endsWith(ending)).toBe(true)
        expect(switchLines[0]).toContain(' turns open mode on')
        const general = `${switchLines[0].slice(0, -ending.length).replace(' turns open mode on', ' turns <open or strict> mode on')}, for ${placeholderRefs()}.`
        expect(general).toBe(switchReferenceQuote())
        expect(sectionOf(REFERENCE_NAME, '### Pending changes')(readme())).toContain(code(general))
      })
    })
  })

  describe('troubleshooting entries', () => {
    test.each([SILENT_INVITED_TITLE, RECEIVES_EVERYTHING_TITLE, UNCLAIMED_ENTRY_TITLE])('self-check: a second entry titled "%s" fails its rows', (title) => {
      const edited = withLineEdited(readme(), (line) => line.trim() === `${SYMPTOM_PREFIX}${title}`, (line) => `${line}\n\n${line}`)
      const rows = README_DEO_ROWS.filter(([element]) => element.startsWith(`"${title}"`))
      expect(rows.length).toBeGreaterThan(0)
      for (const [element, passage, required] of rows) {
        expect({ element, problems: docRowProblems(passage, required, edited) }).toEqual({
          element,
          problems: [`${REFERENCE_NAME} "${SYMPTOM_REFERENCE_HEADING}": 2 entries' titles hold "**${title}**", expected 1`],
        })
      }
    })
  })

  /**
   * The downgrade steps. Each step's row (`downgradeStep(n)`)
   * already requires step n's own lead in the nth place, so the order is read
   * there; this case adds only that there are exactly four steps.
   */
  describe('downgrade steps (R55)', () => {
    /** The numbers of the downgrade steps, in order, comma-separated. */
    const stepNumbers = (text: string) => downgradeSteps(text).map((step) => /^\d+/.exec(step)![0]).join(',')

    test.each(['', 'Procedure introduction.\n\n'])('downgrade step reader retains continuations within step and section boundaries: %p', introduction => {
      const text = DOWNGRADE_HEADING + '\n' + introduction +
        '1. First phase.\n   First continuation.\n\n' +
        '2. Second phase.\n\n   Read the [preview](reload.md#reading-the-preview).\n' +
        '   - Nested precaution.\n   1. Nested numbered precaution.\n\n   Confirm the change.\n' +
        '3. Third phase.\n   Stop before installation.\n' +
        '4. Fourth phase.\n\n   Last continuation.\n' +
        '### Another procedure\n1. This phase is outside the downgrade.'
      expect(downgradeSteps(text)).toEqual([
        '1. First phase. First continuation.',
        '2. Second phase. Read the preview. - Nested precaution. 1. Nested numbered precaution. Confirm the change.',
        '3. Third phase. Stop before installation.',
        '4. Fourth phase. Last continuation.',
      ])
      expect(downgradeStep(4)(text.split('\n### Another procedure')[0])).toBe('4. Fourth phase. Last continuation.')
      expect(() => downgradeStep(5)(text)).toThrow('no step 5 in place')
      expect(() => downgradeStep(2)(text.replace('\n2. Second phase.', '\n3. Second phase.'))).toThrow('no step 2 in place')
    })

    test('paragraph-aware downgrade steps keep only their indented continuations', () => {
      const text = `${DOWNGRADE_HEADING}\n
1. First step.
   Wrapped continuation.

   Indented [paragraph](#target).
2. Next step.

Unindented prose.
   Its indented continuation is not a step continuation.
3. Last step.
   End of section.
## Outside the downgrade section
4. Outside step.
`
      expect(downgradeSteps(text)).toEqual([
        '1. First step. Wrapped continuation. Indented paragraph.', '2. Next step.', '3. Last step. End of section.',
      ])
      const span = new RegExp(rawGapSource('head[^\\n]*?tail'))
      expect(span.test('head\n\n   tail')).toBe(true)
      expect(span.test('head\n   tail')).toBe(true)
      expect(span.test('head\n\ntail')).toBe(false)
      expect(span.test('head\n2. tail')).toBe(false)
    })

    const carriers = [RUNBOOK_DOC, CHANGELOG_FILE] as const
    const downgradeCarrier = (file: typeof carriers[number]) => file === CHANGELOG_FILE ? asReadmeText(operatorText(file)) : operatorText(file)
    const continuationRows = [...R55_DOWNGRADE_ROWS, ...DOWNGRADE_STATE_ROWS].filter(([label]) =>
      label.startsWith('Downgrading: step 3 ') && !label.includes('delegates') && !label.includes('requires bridge')
      || label === 'Downgrading: keep current files and restore validated old copies while stopped')
    test.each(carriers.flatMap(file => continuationRows.map(row => [file, row[0], row] as const)))
    ('paragraph-aware step 3 still rejects an obligation cut from a continuation in %s: %s', (file, _label, [element, passage, required]) => {
      expect(continuationRows).toHaveLength(6)
      const original = downgradeCarrier(file), lines = original.split('\n')
      // Step 3's first line, whatever follows its "Stop with the bots" title opening.
      const firsts = lines.filter(line => /^3\. \*\*Stop with the bots\b/.test(line))
      expect(firsts).toHaveLength(1)
      const first = firsts[0]!
      const item = required.map(resolveItem).find(item => lacking(linkTexts(flat(first)), [item]).length > 0)!
      expect(item).toBeDefined()
      expect({ element, problems: docRowProblems(passage, required, original) }).toEqual({ element, problems: [] })
      const edited = withItemCut(original, passage, item), changed = edited.split('\n').flatMap((line, i) => line !== lines[i] ? [lines[i]] : [])
      expect(changed.length).toBeGreaterThan(0)
      expect(changed.every(line => line.startsWith('   '))).toBe(true)
      expect(docRowProblems(passage, [item], edited)).toContain(`lacks ${String(item)}`)
    })

    test.each(carriers.flatMap(file => ['swapped-paragraphs', 'sentence-outside-passage', 'extra-paragraph'].map(mode => [file, mode] as const)))
    ('paragraph-aware re-upgrade retains order and passage scope in %s: %s', (file, mode) => {
      const original = downgradeCarrier(file).replace(' On the running bridge,', '\n\nOn the running bridge,'), row = R55_DOWNGRADE_ROWS.find(([label]) => label === 'Downgrading: re-upgrade verifies AD before current CSCB and restores automation after startup')!
      const first = original.match(/^\*\*To upgrade again:\*\*[^\n]*$/m)![0]
      const second = original.match(/^On the running bridge,[^\n]*$/m)![0]
      let edited: string
      if (mode === 'swapped-paragraphs') edited = original.replace(first + '\n\n' + second, second + '\n\n' + first)
      else if (mode === 'extra-paragraph') edited = original.replace(first + '\n\n' + second, first + '\n\nUnrelated paragraph.\n\n' + second)
      else {
        const sentence = first.match(/install the 0\.19\.4 bridge[^\n]*?baseline copies[^;]*;/)![0]
        const section = requiredSection(original, DOWNGRADE_HEADING, file)
        edited = original.replace(section, section.replace(sentence, '').replace(/^4\. /m, sentence + '\n\n4. '))
        expect(requiredSection(edited, DOWNGRADE_HEADING, file)).toContain(sentence)
      }
      expect(edited).not.toBe(original)
      expect(docRowProblems(row[1], row[2], original)).toEqual([])
      expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
    })

    test('"Downgrading to an earlier release" has exactly four numbered steps, 1 to 4', () => {
      expect(stepNumbers(readme())).toBe('1,2,3,4')
    })

    test('self-check: a fifth step added fails the step-count case', () => {
      const edited = withLineEdited(readme(), (line) => line.startsWith('4. '), (line) => `${line}\n5. **Delete the stored-choice file.**`)
      expect(stepNumbers(edited)).toBe('1,2,3,4,5')
    })

    test('self-check: steps 1 and 2 swapped, numbers kept, fail the rows of steps 1 and 2', () => {
      const firstTwoStepRows = [1, 2].map((n) => {
        const row = README_DEO_ROWS.find(([element]) => element.startsWith(`Downgrading: step ${n} `))
        if (row === undefined) throw new Error(`README_DEO_ROWS has no row for downgrade step ${n}`)
        return row
      })
      const lines = readme().split('\n')
      const range = sectionRange(readme(), DOWNGRADE_HEADING)!
      const at = lines.flatMap((line, i) => (i > range.start && i < range.end && /^\d+\. /.test(line) ? [i] : []))
      const [first, second] = [lines[at[0]], lines[at[1]]]
      lines[at[0]] = `1. ${second.slice(3)}`
      lines[at[1]] = `2. ${first.slice(3)}`
      const swapped = lines.join('\n')
      expect(stepNumbers(swapped)).toBe('1,2,3,4')
      for (const [element, passage, required] of firstTwoStepRows) {
        expect({ element, failed: docRowProblems(passage, required, swapped).length > 0 }).toEqual({ element, failed: true })
      }
    })
  })

  describe('same-file and cross-page links of the user docs', () => {
    const packageEntries: string[] = JSON.parse(readRepoFile('package.json')).files
    const packaged = packagedMarkdownFiles(packageEntries)
    test('package link inventory includes every user page and shipped skill Markdown file', () => {
      expect(packageEntries.length).toBeGreaterThan(0)
      expect(packaged).toEqual([...USER_DOC_FILES, ...shippedSkillFiles().filter(file => file.endsWith('.md'))].sort())
    })
    test.each([
      ['unshipped architecture', 'README.md', `[old life](docs/architecture.md#the-old-life-hold)`, packageEntries, 'not shipped'],
      ['double-quoted inline title', 'README.md', '[old life](docs/architecture.md#the-old-life-hold "Old-life hold")', packageEntries, 'not shipped'],
      ['single-quoted inline title', 'README.md', "[old life](docs/architecture.md#the-old-life-hold 'Old-life hold')", packageEntries, 'not shipped'],
      ['CommonMark escaped-quote inline title', 'README.md', String.raw`[old life](docs/architecture.md#the-old-life-hold "Old \"hold\"")`, packageEntries, 'not shipped'],
      ['CommonMark line-wrapped inline title', 'README.md', '[old life](docs/architecture.md#the-old-life-hold "Old\nhold")', packageEntries, 'not shipped'],
      ['CommonMark parenthesized inline title', 'README.md', '[old life](docs/architecture.md#the-old-life-hold (Old hold))', packageEntries, 'not shipped'],
      ['unshipped release notes', 'README.md', '[releases](CHANGELOG.md)', packageEntries, 'not shipped'],
      ['unshipped contributor page', DEBUG_SKILL_FILE, '[contribute](../../CONTRIBUTING.md)', packageEntries, 'not shipped'],
      ['missing file', 'README.md', '[missing](docs/no-such-page.md)', [...packageEntries, 'docs/no-such-page.md'], 'no such file'],
      ['missing heading', 'README.md', `[missing](${BOTS_DOC}#no-such-heading)`, packageEntries, 'no such heading'],
      ['excluded target', 'README.md', `[bots](${BOTS_DOC})`, [...packageEntries, `!${BOTS_DOC}`], 'not shipped'],
      ['reference link', 'README.md', '[details][old]\n\n[old]: docs/architecture.md#the-old-life-hold', packageEntries, 'not shipped'],
    ] as const)('packaged links sensitivity: %s fails after an in-memory edit', (_label, file, added, entries, problem) => {
      const text = operatorText(file)
      expect(brokenPackageLinks(file, text, packageEntries).broken).toEqual([])
      const edited = `${text}\n\n${added}\n`
      expect(edited).not.toBe(text)
      expect(brokenPackageLinks(file, edited, entries).broken).toEqual(expect.arrayContaining([expect.stringContaining(problem)]))
    })
    test.each([
      ['docs%3Amissing.md', true],
      ['%2F%2Fmissing.md', true],
      ['https%3A-not-a-scheme.md', true],
      ['https://example.com/', false],
    ] as const)('encoded relative vs external links: %s retains its URI classification', (destination, isRelative) => {
      const file = 'README.md'
      const text = operatorText(file)
      const edited = `${text}\n\n[link](${destination})\n`
      expect(edited).not.toBe(text)
      // Both audits share classification; only the package audit requires shipment.
      for (const entries of [packageEntries, undefined]) {
        const baseline = brokenRepoLinks(file, text, entries)
        expect(baseline.broken).toEqual([])
        const problem = entries ? 'not shipped by package.json files' : 'no such file'
        expect(brokenRepoLinks(file, edited, entries)).toEqual({
          checked: baseline.checked + (isRelative ? 1 : 0),
          broken: isRelative ? [`${file} -> ${destination} (${problem})`] : [],
        })
      }
    })
    test.each(['', ' "Codex setup"'])('CommonMark angle destination resolves with optional title %s', title => {
      const text = operatorText('README.md')
      const baseline = brokenPackageLinks('README.md', text, packageEntries)
      expect(baseline.broken).toEqual([])
      const edited = `${text}\n\n[bot](<${BOTS_DOC}#running-a-codex-persona>${title})\n`
      expect(edited).not.toBe(text)
      expect(brokenPackageLinks('README.md', edited, packageEntries)).toEqual({ checked: baseline.checked + 1, broken: [] })
    })
    test.each(['docs/bots(Codex).md', String.raw`docs/bots\(Codex\).md`, 'docs/bots&#40;Codex&#41;.md'])('CommonMark balanced/escaped/entity destination resolves through a virtual file: %s', destination => {
      // No fixture on disk: the real resolver gets one virtual file and otherwise reads the repository.
      const virtualFile = 'docs/bots(Codex).md'
      const virtualPath = resolve(REPO_ROOT, virtualFile)
      const entries = [...packageEntries, virtualFile]
      const files = {
        exists: (path: string) => path === virtualPath || existsSync(path),
        read: (path: string) => path === virtualPath ? '# Setup\n' : readFileSync(path, 'utf-8'),
      }
      const text = operatorText('README.md')
      const baseline = brokenPackageLinks('README.md', text, entries, files)
      expect(baseline.broken).toEqual([])
      const edited = `${text}\n\n[bot](${destination}#setup "Codex setup")\n`
      expect(edited).not.toBe(text)
      expect(brokenPackageLinks('README.md', edited, entries, files)).toEqual({ checked: baseline.checked + 1, broken: [] })
      // Count and success cannot hide a lost fragment or a skipped package check.
      const missingAnchor = edited.replace('#setup "Codex setup"', '#missing "Codex setup"')
      expect(missingAnchor).not.toBe(edited)
      expect(brokenPackageLinks('README.md', missingAnchor, entries, files).broken)
        .toEqual([`README.md -> ${virtualFile}#missing (no such heading in ${virtualFile})`])
      expect(brokenPackageLinks('README.md', edited, [...entries, `!${virtualFile}`], files).broken)
        .toEqual([`README.md -> ${virtualFile}#setup (not shipped by package.json files)`])
    })
    test('packaged links recognize valid titled inline destinations and ignore fenced titles/references', () => {
      const text = operatorText('README.md')
      const edited = text + `\n[bot](${BOTS_DOC}#running-a-codex-persona "Codex setup")\n[own](#prerequisites 'Prerequisites')\n` +
        "```md\n[bad](not-shipped.md \"example\")\n[bad]: missing.md\n```\n" +
        '`[bad](not-shipped.md "inline example")`\n\n' +
        `[bot][codex-setup]\n\n[codex-setup]: <${BOTS_DOC}#running-a-codex-persona> (Codex setup)\n`
      expect(edited).not.toBe(text)
      const baseline = brokenPackageLinks('README.md', text, packageEntries)
      expect(baseline.broken).toEqual([])
      expect(brokenPackageLinks('README.md', edited, packageEntries)).toEqual({ checked: baseline.checked + 3, broken: [] })
    })
    test('packaged links tolerate shipped directories, external links and fenced examples', () => {
      const text = operatorText('README.md')
      const added = `\n[bot](${BOTS_DOC}#running-a-codex-persona)\n[site](https://example.invalid/a)\n[cdn](//example.invalid/a)\n\`\`\`md\n[example](not-shipped.md)\n\`\`\`\n`
      const edited = text + added
      expect(edited).not.toBe(text)
      const result = brokenPackageLinks('README.md', edited, ['docs/', ...packageEntries])
      expect(result.broken).toEqual([])
      expect(result.checked).toBe(brokenPackageLinks('README.md', text, packageEntries).checked + 1)
    })
    test('the user docs hold same-file links, so the case above is not vacuous', () => {
      const links = USER_DOC_FILES.flatMap((doc) => markdownLinks(splitFences(operatorText(doc)).prose).filter((link) => link.path === '' && link.anchor !== ''))
      expect(links.length).toBeGreaterThan(25)
    })

    test.each([...new Set([...packaged, ...USER_DOC_FILES, CONTRIBUTING_FILE])])('every repository link in %s resolves, and packaged destinations ship', (file) => {
      const text = OPERATOR_TEXTS.some(([name]) => name === file) ? operatorText(file)
        : SHIPPED_TEXTS.find(([name]) => name === file)![1]()
      expect(text.trim().length).toBeGreaterThan(0)
      const { checked, broken } = brokenRepoLinks(file, text, packaged.includes(file) ? packageEntries : undefined)
      expect(broken).toEqual([])
      if (file !== 'skills/EXAMPLE_CLAUDE.md') expect(checked).toBeGreaterThan(0)
    })

    test('self-check: a linked heading renamed is reported, in its own page and from another page', () => {
      const channelModes = operatorText(CHANNEL_MODES_DOC)
      const edited = withLineEdited(channelModes, (line) => line === WHO_CAN_REACH_HEADING, (line) => `${line} again`)
      expect(brokenReadmeAnchors(edited)).toContain(`#${headingSlug(WHO_CAN_REACH_HEADING.replace(/^#+ /, ''))}`)
      expect(brokenRepoLinks('README.md', `See [modes](${CONFIGURATION_DOC}#no-such-heading).`).broken).toEqual([
        `README.md -> ${CONFIGURATION_DOC}#no-such-heading (no such heading in ${CONFIGURATION_DOC})`,
      ])
    })
  })
})

/** only: the shipped failure catalogue, separate from broad doc migration. */
describe('shipped delivery and MCP guidance', () => {
  const skill = () => operatorText(DEBUG_SKILL_FILE)
  const delivery = () => requiredSection(skill(), '## Delivery notices', DEBUG_SKILL_FILE)
  const mcp = () => flat(requiredSection(skill(), "## A persona's instance runs but isn't connected", DEBUG_SKILL_FILE))
  // Check each fixed fragment independently: persona, sender, counts, age and
  // quarantine path are examples, not a contract on the documentation's sample.
  const noticeRows = [
    ['Message not saved', () => buildMessageNotSavedNotice('PLACEHOLDER_PERSONA', 'PLACEHOLDER_SENDER')],
    ['Message not taken in', () => buildMessageNotTakenInNotice('PLACEHOLDER_PERSONA', 'PLACEHOLDER_SENDER')],
    ['Messages waiting', () => buildMessagesWaitingNotice('PLACEHOLDER_PERSONA', 2, DELIVERY_STUCK_AFTER_MS, 'down')],
    ['Queue record unreadable', () => buildQueueRecordUnreadableNotice('PLACEHOLDER_PERSONA', 2, 'PLACEHOLDER_PATH')],
  ] as const
  test.each(noticeRows)('%s has its fixed notice guidance and an actionable explanation in the debugging skill', (title, render) => {
    const section = requiredSection(delivery(), `### ${title}`, DEBUG_SKILL_FILE)
    const text = render()
    assertNoLeak(text)
    const fragments = text.replace(/\b2 (?=(?:queued )?message\(s\))/g, 'PLACEHOLDER_COUNT').replace(deliveryAge(DELIVERY_STUCK_AFTER_MS), 'PLACEHOLDER_AGE').split(/PLACEHOLDER_[A-Z]+/).map(flat).filter(Boolean)
    for (const fragment of fragments) expect(flat(section)).toContain(fragment)
    expect(['Meaning', 'Cause', 'Fix'].filter(part => !new RegExp(`^- \\*\\*${part}:\\*\\*\\s+\\S`, 'm').test(section))).toEqual([])
  })
  test.each(['relay-off', 'mcp', 'refused', 'transcript', 'queue-unwritable', 'not-taken-in', 'dialog-hold', 'covered-held'] as const)(
    'Delivery stuck documents the fixed %s remedy', (reason: DeliveryStuckReason | 'covered-held') => {
      const section = requiredSection(delivery(), '### Delivery stuck', DEBUG_SKILL_FILE)
      // Keep the regression red on missing documentation before the new API lands.
      // Existing remedies retain their original three-argument call and checks.
      if (reason === 'covered-held') expect(section).toContain('`covered-held`')
      const rendered = reason === 'covered-held'
        ? Reflect.apply(deliveryStuckRemedy, undefined, [reason, '<key>', 3, 'readiness_unknown'])
        : deliveryStuckRemedy(reason, '<key>', 3)
      expect(typeof rendered).toBe('string')
      assertNoLeak(rendered)
      const remedy = rendered.replace(/(?<=typed it )3(?= times)/, 'PLACEHOLDER_COUNT')
      for (const fragment of remedy.split('PLACEHOLDER_COUNT').map(flat).filter(Boolean)) expect(flat(section)).toContain(fragment)
    },
  )
  test.each([...MESSAGES_WAITING_STATES])('Messages waiting includes the state %s', state => {
    expect(requiredSection(delivery(), '### Messages waiting', DEBUG_SKILL_FILE)).toContain(state)
  })
  test('Messages waiting documents its startup grace, immediate holds and zero opt-out', () => {
    const section = requiredSection(delivery(), '### Messages waiting', DEBUG_SKILL_FILE)
    for (const text of ['messages_waiting_grace_period', '120 seconds', '2 minutes', '`0`', 'server restart', 'latched', 'held on invalid flags', 'held after a failed kill']) expect(section.toLowerCase()).toContain(text.toLowerCase())
    expect(readRepoFile(SERVER_SETTINGS_DOC)).toContain('| `messages_waiting_grace_period` | number | `120` |')
    expect(skill()).toContain('messages_waiting_grace_period must be a finite non-negative number.')
  })

  test('MCP guidance keeps accepted messages while disconnected and omits stream recovery', () => {
    expect(mcp()).not.toMatch(/messages?[^.]*\b(?:are|is|will be)\s+lost\b/i)
    expect(mcp()).not.toMatch(/\b(?:message\s+stream|stream\s+gone|streamless)\b/i)
  })
})

// maintained release instructions and historical release notes have
// different contracts. These checks protect the released installer path.
describe('released agent-director 0.12 migration instructions', () => {
  const migration = () => operatorText(RUNBOOK_DOC)
  const upgrade = () => readRunbookCarrier(RUNBOOK_DOC, migration(), SWITCH_OVER_HEADING, SWITCH_OVER_STEP_COUNT)
  const rollback = () => readRunbookCarrier(RUNBOOK_DOC, migration(), ROLLBACK_HEADING, ROLLBACK_STEP_COUNT)
  const workerReleaseNotes = requiredSection(operatorText(CHANGELOG_FILE), /^## 0\.16\.0 \(/, CHANGELOG_FILE)

  // Only the historical markerless transition starts fresh once; marked rows resume later.
  const resumeRequirements = [
    'During this historical markerless transition only, each earlier-release bot starts a fresh conversation once',
    'Memory files are kept',
    '`tag_prompt=1`',
    'A row without the marker is never resumed',
    '`working` or `check_permission`',
    '`waiting`, `pending` or `ask_user`',
    'Later restarts resume the marked replacement',
    'agent-director get --instance-id cscb_<key>',
    `agent-director ${PHASE1_FLOOR_VERSION} resumes only the current session, with no older-transcript fallback.`,
    'The prepared bridge-to-current upgrade below requires no replacement Conversation or new `session_id`.',
  ]
  const resumeGuidanceProblems = (step: string) => resumeRequirements.filter((phrase) => !flat(step).includes(phrase))
  const workerFloorProblems = (passage: string) => [
    `${MIN_CLAUDE_CODE_VERSION} or later`,
  ].filter((phrase) => !passage.includes(phrase))
  const workerHookProblems = (passage: string) => [
    HISTORICAL_VERSIONS.execFormHooksClaudeCode, 'exec-form hooks', '`pending`',
  ].filter((phrase) => !flat(passage).toLowerCase().includes(phrase))

  test('the supported Claude Code floor agrees across worker prerequisites, migration and released notes', () => {
    const passages = [
      userDocsText().split('\n').find((line) => line.startsWith('- [Claude Code]')) ?? '',
      textAt(upgrade(), 'step 1 › Claude Code'),
      workerReleaseNotes,
    ]
    for (const passage of passages) {
      expect(workerFloorProblems(passage)).toEqual([])
      expect(passage).not.toContain('2.1.296 or later')
      const oldFloor = passage.replaceAll(MIN_CLAUDE_CODE_VERSION, '2.1.296')
      expect(workerFloorProblems(oldFloor)).toContain(`${MIN_CLAUDE_CODE_VERSION} or later`)
    }
  })

  test('the exec-form hook cutoff and pending-launch diagnosis remain in migration, released notes and the debugging skill', () => {
    const passages = [
      textAt(upgrade(), 'step 1 › Claude Code'),
      workerReleaseNotes,
      requiredSection(operatorText(DEBUG_SKILL_FILE), '### Symptom: Installation fails or launches stay pending', DEBUG_SKILL_FILE),
    ]
    for (const passage of passages) {
      expect(workerHookProblems(passage)).toEqual([])
      for (const phrase of [HISTORICAL_VERSIONS.execFormHooksClaudeCode, 'exec-form hooks', '`pending`']) {
        expect(workerHookProblems(flat(passage).toLowerCase().replaceAll(phrase, ''))).toContain(phrase)
      }
    }
  })

  test('step 10 documents the one-time tag-prompt upgrade and later marked resume', () => {
    expect(resumeGuidanceProblems(textAt(upgrade(), 'step 10'))).toEqual([])
  })

  test.each(resumeRequirements)('self-check: step 10 loses its resume guarantee when %s is removed', (phrase) => {
    const step = flat(textAt(upgrade(), 'step 10'))
    expect(step).toContain(phrase)
    expect(resumeGuidanceProblems(step.replace(phrase, ''))).toContain(phrase)
  })

  test('the former unqualified fresh-once advice fails the existing-persona resume requirements', () => {
    const oldAdvice = 'Each persona starts fresh once. Pre-persona rows are kept and never resumed.'
    expect(resumeGuidanceProblems(oldAdvice)).toContain(resumeRequirements[2])
  })

  test('existing-persona upgrades retain their files and rollback restores applied and retired state', () => {
    const checks = [
      [textAt(upgrade(), 'step 1'), 'retain the current persona configuration and credentials files',
        '`config.json.last-applied` and `retired-keys.json` when present'],
      [textAt(upgrade(), 'step 7'), 'retain its current persona configuration and paths',
        'retain its credentials files and paths', 'For a host whose state has not yet moved'],
      [textAt(upgrade(), 'step 10'), 'A host already using the current state directory keeps that path',
        'with `SLACK_STATE_DIR` set, nothing moves'],
      [textAt(rollback(), 'step 5'), 'This row-deletion warning does not apply when restoring an existing-persona release (0.11.0 or later)'],
      [textAt(rollback(), 'step 8'), 'restore their switch-over step 1 copies',
        "do not discard the previous release's applied configuration or retired-key state",
        'at the paths recorded in switch-over step 1'],
    ]
    for (const [passage, ...phrases] of checks) {
      for (const phrase of phrases) expect(flat(passage)).toContain(phrase)
    }
  })

  // v0.16.1 shipped the corrections, so they sit in that release's entry (the Unreleased entry holds only what comes after it).
  test('the 0.16.1 release notes record both the worker-floor correction and existing-persona resume correction', () => {
    const released = readFileSync(join(REPO_ROOT, 'CHANGELOG.md'), 'utf-8').split(/^## 0\.16\.1 \(/m)[1]?.split('\n## ')[0] ?? ''
    expect(released).not.toBe('')
    for (const phrase of [`Workers need Claude Code ${MIN_CLAUDE_CODE_VERSION} or later`,
      'pre-persona hosts (0.10.x)', 'Hosts already running personas (0.11.0 or later)',
      'pre-start row and transcript checks', 'post-start `server.log` resume check',
      'resumes only the current session', 'no longer falls back to an older transcript when the current one is missing']) {
      expect(released).toContain(phrase)
    }
  })

  // Only the maintained runbook follows Light Rows; frozen carriers keep their original checks.
  const lightLeftoverRequirements = [
    ci("as the workers' user, on the pinned socket"),
    ci('discovering IDs first, then reading session details'),
    ci('take `instance_id` values from the list'),
    code('agent-director get --instance-id <instance_id>'),
    ci('for each ID needing a `tmux_session_name` comparison'),
    ci('`list --tmux-session-name <name>` can select candidates without returning that field'),
    ci('A failed or vanished detail read leaves ownership unresolved'),
    ci('never treat it as proof that a session has no owner or authorization to end it'),
    ci("For a pre-0.12 CLI, use its old list fields and step 6's identifier branch instead"),
    ci('After successful detail comparisons'),
    ci('record in the switch-over log every `slack_bot_` session that no row names'),
    ci('steps 5 and 6 retain the human-only leftover actions'),
  ]

  test.each(lightLeftoverRequirements)('current leftover-session guidance fails when %s is omitted', requirement => {
    const passage = textAt(upgrade(), 'step 1 › Leftover sessions')
    expect(missingItems(upgrade(), passage, [requirement])).toEqual([])
    const match = typeof requirement === 'string' ? requirement : requirement.exec(passage)?.[0]
    expect(match).toBeDefined()
    expect(missingItems(upgrade(), passage.replace(match!, ''), [requirement])).toHaveLength(1)
  })

  // Retain every still-applicable safety/content row from the former shared
  // runbook matrix. Replaced version/install/restore instructions are covered
  // by the release-specific tests below, rather than asserted as history.
  test.each(SWITCH_OVER_ELEMENTS.filter(([where, element]) =>
    where !== 'step 8'
    && !(where === 'frame' && element.startsWith('the old CSCB never runs'))
    && where !== "step 1 › agent-director's version"
    && !(where === 'step 6' && element.startsWith('only for a leftover'))
    && !(where === 'step 7' && element.startsWith('the new install check passes'))
    && !where.startsWith('step 8 ›')
  ))('current switch-over %s: %s', (where, element, required) => {
    // The frozen carrier retains its original attribution. The maintained
    // runbook uses the launcher; step 1 still pins its user, PATH and HOME.
    const currentRequired = (where === 'frame' && element.startsWith('the sentence: Phase 1')
      ? [ci('only for the historical Phase 1/markerless transition'), ci(`Its ${PHASE1_FLOOR_VERSION} installer and fresh-once instructions do not install the current release`), ci('eligible bridge Conversations are kept'), ci('rolled back together'), '(#upgrading-to-per-bot-agent-delivery)']
      : where === 'step 1 › Leftover sessions' ? lightLeftoverRequirements : required).map((item) => typeof item === 'string'
      ? item.replaceAll(HISTORICAL_RUNBOOK_CLAUDE, MIN_CLAUDE_CODE_VERSION).replace('the minimum agent-director states for its exec-form hooks', "CSCB's supported minimum")
      : item instanceof RegExp ? new RegExp(item.source.replaceAll(HISTORICAL_RUNBOOK_CLAUDE.replaceAll('.', '\\.'), MIN_CLAUDE_CODE_VERSION.replaceAll('.', '\\.')).replace('the minimum agent-director states for its exec-form hooks', "CSCB's supported minimum").replace('by its owner', 'through its launcher').replace('shows a `launch_started_at` on every row', 'check `launch_started_at` in that Full Row if it still reads `pending`'), item.flags) : item)
    expect({ element, missing: missingItems(upgrade(), textAt(upgrade(), where), currentRequired) }).toEqual({ element, missing: [] })
  })

  test.each(ROLLBACK_ELEMENTS.filter(([where, element]) =>
    !where.startsWith('step 6 › Restore the previous agent-director')
    && !(where === 'frame' && (element.startsWith('back to the previous CSCB') || element.startsWith('the previous agent-director is restored')))
    && !(where === 'step 7' && element.startsWith('the "kill, then leave the row" cleanup stays'))
  ))('current rollback %s: %s', (where, element, required) => {
    const currentRequired = element.startsWith('a refused restart:') ? [
      ci('if that start is refused, the new CSCB stays stopped until agent-director has dealt with that worker'),
      ci('then follow the already-upgraded CLI check'),
      '(#arrived-here-from-a-startup-refusal)',
    ] : required.map(item => where.startsWith('step 6 ›') && item instanceof RegExp
      ? new RegExp(item.source.replace(' by its owner', ''), item.flags) : item)
    if (where === 'step 6 › Stop every other agent' && element.startsWith('no restore while')) {
      currentRequired.push(ci('Every row must be non-live'), ci('every worker, session, caller, serve and launcher stopped before restoration'), ci('An unresolved row means no go'))
    }
    expect({ element, missing: missingItems(rollback(), textAt(rollback(), where), currentRequired) }).toEqual({ element, missing: [] })
  })

  test('old kill flag is exempt only in the explicit pre-upgrade version context', () => {
    const text = migration()
    expect(findTerms(RUNBOOK_DOC, migrationKillAuditText(RUNBOOK_DOC, text), RAW_COMMAND_FORMS)).toEqual([])
    for (const edited of [text + `\nRun \`agent-director kill ${HISTORICAL_AD_INSTANCE_FLAG} <id>\` now.`,
      text.replace('With a pre-0.12 CLI', 'With the current CLI'),
      text.replace('explicit migration exception while that CLI remains installed', 'ordinary runtime advice')]) {
      expect(findTerms(RUNBOOK_DOC, migrationKillAuditText(RUNBOOK_DOC, edited), RAW_COMMAND_FORMS).length).toBeGreaterThan(0)
    }
    expect(migrationKillAuditText('README.md', text)).toBe(text)
    const step = textAt(upgrade(), 'step 6')
    expect(step).toContain(`old \`${HISTORICAL_AD_INSTANCE_FIELD}\` field returned by \`agent-director list\``)
    expect(step).toContain(`\`.${HISTORICAL_AD_INSTANCE_FIELD}\`, not \`.instance_id\``)
    expect(step).toContain('use the returned `instance_id`')
    expect(textAt(upgrade(), 'step 1')).toContain(`~/${HISTORICAL_AD_DIRECTORY}/config.toml`)
    expect(textAt(upgrade(), 'step 1')).toContain('If AD is already upgraded, use `~/.config/agent-director/config.toml` instead')
    expect(flat(refusalBlock(upgrade()))).toMatch(/(?:An already-upgraded CLI must resolve correctly with its intended|If AD is already upgraded, verify that the launcher resolves the upgraded CLI and its) `config_dir`/)
  })

  test('both package and host CLI require the released client floor, including publish and startup refusal', () => {
    expect(flat(migration())).toContain('this CSCB and the agent-director version in [README Prerequisites](../README.md#prerequisites) install together')
    expect(textAt(upgrade(), 'step 7')).toContain('An older CLI is refused by the 0.12.0 client')
    expect(flat(refusalBlock(upgrade()))).toContain('Current hosts follow')
    expect(flat(refusalBlock(upgrade()))).toContain('only the historical transition uses')
    expect(flat(publishingHostBlock(upgrade()))).toContain('0.12.0 or later')
  })

  test('callers are stopped before directory/schema migration with the released installer; kept layout and external copies support restoration', () => {
    const step = textAt(upgrade(), 'step 8')
    const items = stepItems(step)
    expect(items.map(({ lead }) => lead)).toEqual([
      'The go-ahead (operator action).', 'Stop every other agent (operator action).',
      'Back up the store and locate the original install.',
      'Install released agent-director 0.12.0 with its own installer.',
      'Write the `[tmux]` values.', 'Restart callers (operator action).', 'Check the settings again.',
    ])
    for (const phrase of ['state.db-wal', 'state.db-shm', 'all callers are stopped', 'original installer flags',
      `~/${HISTORICAL_AD_DIRECTORY}.pre-move-<timestamp>`, '~/.config/agent-director', 'schema 9', 'migrates config and templates',
      'Do not copy binaries by hand or create templates', 'including TypeScript clients', 'none is older than the install']) {
      expect(step).toContain(phrase)
    }
    expect(step).toContain('github.com/gabemahoney/agent-director/blob/v0.12.0/skills/install-agent-director/SKILL.md')
  })

  test('rollback uses kept installation and external store copies, original installer flags and compatible callers, with no SQL downgrade', () => {
    const step = textAt(rollback(), 'step 6')
    for (const phrase of ['Stop every other agent', 'every long-running agent-director process',
      `~/${HISTORICAL_AD_DIRECTORY}.pre-move-*`, 'external store from its pre-upgrade copy', "previous release's own installer and its original flags",
      'Schema 9 has no downgrade recipe', 'SQL column removal cannot roll it back', 'Data written since the upgrade is lost',
      'Restart only callers compatible with the restored CLI']) expect(step).toContain(phrase)
    expect(step).toContain('blob/v0.12.0/docs/operator-actions.md#going-back-to-the-previous-release')
    expect(rollback().frame).not.toContain('emergency downgrade recipe')
    expect(rollback().frame).not.toMatch(/Never restore `state.db`/)
    expect(step).not.toMatch(/stamps schema version 4|drops the thirteen columns/)
  })
})

// shipped in 0.17.0; Unreleased holds later changes.
const QUEUED_DELIVERY_RELEASE_HEADING = '## 0.17.0 (2026-10-19)'
test('0.17.0 records fresh conversations, retained memory and the typed launch contract', () => {
  const released = requiredSection(operatorText(CHANGELOG_FILE), QUEUED_DELIVERY_RELEASE_HEADING, CHANGELOG_FILE)
  for (const term of ['fresh conversation', 'memory', 'tag_prompt', 'bot-system-prompt.md']) expect(released.toLowerCase()).toContain(term)
})

const OBSOLETE_SLACK_REDELIVERY = /(?:deduplicat\w*|redeliver\w*|key)[^.]*(?:10|ten)[ -]minutes?|(?:deduplicat\w*|redeliver\w*|key)[^.]*(?:clear\w*|reset\w*|forgotten|forget\w*)[^.]*restart/i

/** How often maintenance compacts a queue, as the privacy paragraph words `QUEUE_COMPACT_INTERVAL_MS`. */
const COMPACTION_CADENCE = QUEUE_COMPACT_INTERVAL_MS === 60 * 60 * 1000 ? 'about hourly' : `about every ${QUEUE_COMPACT_INTERVAL_MS / 60_000} minutes`

/** The longest a reply racing the persona's own post waits for that post's answer, in seconds. */
const POST_HOLD_SECONDS = THREAD_REPLY_HOLD_MS / 1000

/**
 * The R44 receiving-order row's element (the bots page's summary), which its
 * reversal cases look up: arrival order across sources, Typed single-flight
 * apart from Busy Send's in-order hand-off, and the two holds in brief, linking
 * the debugging skill's full hold reference (`POST_HOLD_ROW`).
 */
const RECEIVING_ORDER_ROW = `arrival order across sources; Typed Bots keep one item in flight until it is confirmed delivered, while Busy Send Bots hand items to agent-director in order without waiting for earlier deliveries; no age cutoff; a Post Hold blocks later items for up to ${POST_HOLD_SECONDS} seconds and a Memory Hold lets them pass; each decision is saved before release; Post Holds release on restart and Memory Holds survive until Thread Memory can be read; the debugging skill holds the full hold reference`

/** The R44 hold-reference row's element (the debugging skill's `thread-memory-unreadable` entry), which its reversal cases look up. */
const POST_HOLD_ROW = `debugging skill: a reply racing the persona's own pending post blocks later items for up to ${POST_HOLD_SECONDS} seconds, then is released or withdrawn, and with unreadable memory is parked as a Memory Hold that lets later items pass; each decision is saved, failed saves retried, before the reply moves on; a restart releases an unresolved Post Hold, saved or not, while a Memory Hold survives it until Thread Memory can be read`

/** The R44 privacy row's element, which its reversal cases look up. */
const PRIVACY_ROW = `privacy: undelivered and removed-persona text persists, delivered text is removed when the queue is compacted, at each start and ${COMPACTION_CADENCE}, and a message that joined a thread is kept until Thread Memory has saved that join or no longer needs it`

const PROMPT_TIMING_ITEMS = [
  /`append_system_prompt_file` (?:or|and) `system_prompt_mode`(?: changes)?, own or inherited,[^.]*apply at (?:the persona's |the )?next launch/i,
  /shared-file Claude conversation gets top-level changes at its next launch\b[^.]* and own changes at its next fresh conversation/i,
  /fresh_system_prompt[^.]*false[^.]*fresh conversation/i,
]
const PROMPT_TIMING_EDITS = [
  ['own or inherited', 'own only'],
  ['top-level changes at its next launch', 'top-level changes at its next fresh conversation'],
  ['own changes at its next fresh conversation', 'own changes at its next launch'],
] as const

const PROMPT_SELECTION = 'the tag always survives and a persona’s own file replaces the inherited obedience instructions'
const PROMPT_OWN = /(?:a |each )?persona (?:can |may )?(?:set|choose|use|name|select)s? its own (?:operator |prompt )?file/i
const PROMPT_INHERIT = /otherwise[,]? (?:it |the persona )?inherits? the (?:server-wide|top-level|default) (?:prompt )?file/i
const PROMPT_REPLACE = /(?:own|persona.s) (?:prompt )?file replaces (?:the |its )?(?:default|shared|top-level|server-wide) (?:prompt )?file/i
const OBSOLETE_UNIVERSAL_FILE = /(?:one|same|single|shared) file[^.]*every persona|file (?:is )?(?:shared by|appended to) every persona/i
const EXAMPLE_CLAUDE = 'skills/EXAMPLE_CLAUDE.md'
const PROMPT_SETUP = /^### Step \d+ — System prompt for the personas$/
const OWN_WARNING = personaPromptFileUnreadableLine('<name>', '<key>', '<path>')
const WRITE_FAILURE = buildDeliveryDiagnostic(SYSTEM_PROMPT_UNWRITABLE, '<key>', 'path="<path>" code=<errno>')

/** Operator guidance with in-memory omissions. Marker and fixed notice rows stay above. */
const QUEUED_DOC_ROWS: readonly (readonly [file: string, heading: HeadingMatch | undefined, element: string, required: readonly (string | RegExp)[], example: string])[] = [
  [CONFIGURATION_DOC, '### Next-launch settings', 'own and inherited prompt timing', PROMPT_TIMING_ITEMS,
    'Confirmed changes to `append_system_prompt_file` or `system_prompt_mode`, own or inherited, apply at the next launch. A shared-file Claude conversation gets top-level changes at its next launch and own changes at its next fresh conversation. With `fresh_system_prompt` false wait for a fresh conversation.'],
  [SERVER_SETTINGS_DOC, '## Server-wide settings', PROMPT_SELECTION, [
    /tag description[^.]*always/i, /`system_prompt_mode`/, /`none`/,
    PROMPT_OWN, PROMPT_INHERIT, PROMPT_REPLACE, /(?:whom|whose)[^.]*(?:obey|follow)/i,
  ], 'The tag description is always carried, with `system_prompt_mode` `none` included. Each persona can choose its own file. Otherwise it inherits the server-wide file. An own file replaces the server-wide file. Say whom to obey.'],
  [SERVER_SETTINGS_DOC, '## Server-wide settings', 'both prompt defaults have persona overrides', [
    /\| `append_system_prompt_file` \|[^|\n]*\|[^|\n]*\|[^|\n]*persona can override the file\b/i,
    /\| `system_prompt_mode` \|[^|\n]*\|[^|\n]*\|[^|\n]*persona can override the mode\b/i,
    /(?:prompt (?:defaults|keys|settings)|`system_prompt_mode`)[^.;]*next launch/i,
  ], 'Prompt defaults apply at each inheriting persona’s next Launch.\n| `append_system_prompt_file` | string | absent | Each persona can override the file. |\n| `system_prompt_mode` | string | append | Each persona can override the mode. |'],
  [RELOAD_DOC, '## Reading the preview', 'prompt changes and nonblocking file warnings', [
    'append_system_prompt_file', 'system_prompt_mode', /own[^.]*prompt/i, /(?:prompt|system_prompt_mode)[^.]*inherited by/i,
    /warning[^.]*?(?:can (?:still )?confirm|allows? confirmation|(?:does not|doesn't|doesn’t) (?:block|prevent) confirmation)/i,
    /`none`[^.]*no warning/i,
  ], 'An own append_system_prompt_file or system_prompt_mode change and a default inherited by others. A warning allows confirmation. Mode `none` gives no warning.'],
  [RELOAD_DOC, '## When next-launch and server-wide changes take effect', 'prompt exceptions for resumed conversations', PROMPT_TIMING_ITEMS,
    'Confirmed `append_system_prompt_file` and `system_prompt_mode` changes, own or inherited, apply at the next launch. A shared-file Claude conversation gets top-level changes at its next launch, even on a persona with overrides, and own changes at its next fresh conversation. With `fresh_system_prompt` false wait for the next fresh conversation.'],
  [DEBUG_SKILL_FILE, '### Persona entries', 'prompt rejections give the exact safe rules and remedies', [
    'append_system_prompt_file must be a string when set.', 'system_prompt_mode is invalid. Allowed values are: append, none.',
    /rejected (?:values|data)[^.]*never echoed/i,
    /append_system_prompt_file must be a string when set\.[^|]*\|[^|]*\|[^|]*\|[^|]*(?:omit|remove|inherit)/i,
    /system_prompt_mode is invalid\.[^|]*\|[^|]*\|[^|]*\|[^|]*(?:omit|remove|inherit)/i,
  ], 'Rejected values are never echoed.\nappend_system_prompt_file must be a string when set. | both | Wrong type | Supply a string or omit the key.\nsystem_prompt_mode is invalid. Allowed values are: append, none. | both | Invalid mode | Choose a mode or omit it to inherit.'],
  [DEBUG_SKILL_FILE, '### Pending changes', 'own and grouped prompt warnings, unknown checks and remedies', [
    'but at that launch its own append_system_prompt_file', 'so its persona prompt file holds the tag description only',
    'whether its own append_system_prompt_file can be read at that launch could not be checked',
    'the own append_system_prompt_file of', "so each one's persona prompt file holds the tag description only",
    /(?:group|grouped)[^.]*cause/i, /(?:added[^.]*destructive|destructive[^.]*added)/i,
    /(?:fix|check|correct)[^.]*path/i, /no persona inherits it; any conversation started by an earlier release gets it at its next launch, instance kept/,
  ], "but at that launch its own append_system_prompt_file does not exist, so its persona prompt file holds the tag description only. whether its own append_system_prompt_file can be read at that launch could not be checked. Warnings for the own append_system_prompt_file of inheritors are grouped by cause, so each one's persona prompt file holds the tag description only. Check the path on added and destructive lines too. no persona inherits it; any conversation started by an earlier release gets it at its next launch, instance kept."],
  [DEBUG_SKILL_FILE, '### Unreadable persona prompt file', 'own prompt warning, no fallback, suppression and earlier conversations', [
    '**Line:** ' + code(OWN_WARNING), '**Meaning:**', '**Cause:**', '**Fix:**',
    /(?:no fallback|(?:does not|never) fall[s]? back) to the (?:server-wide|shared|top-level) file/i,
    /`none`[^.]*(?:neither reads|does not read|no read)[^.]*(?:nor (?:logs|warns)|or (?:log|warn)|no warning)/i,
    /(?:once|one warning) per launch[^.]*collision/i,
    /earlier release[^.]*still (?:reads|uses) the shared prompt file/i,
  ], '**Line:** ' + code(OWN_WARNING) + ' **Meaning:** No fallback to the server-wide file. `none` neither reads nor warns. One warning per launch, even after a collision. A conversation started by an earlier release still uses the Shared Prompt File. **Cause:** Unreadable file. **Fix:** Check permissions.'],
  [DEBUG_SKILL_FILE, '### ' + code(SYSTEM_PROMPT_UNWRITABLE), 'either failed output blocks launch despite stale bytes and is retried', [
    '**Line:** ' + code(WRITE_FAILURE), /`?path`?[^.]*persona prompt file[^.]*or[^.]*shared prompt file/i,
    /(?:either|failed write)[^.]*(?:blocks|prevents)[^.]*launch[^.]*even if[^.]*readable/i, /(?:launch|CSCB) retr(?:ies|y)/i,
  ], '**Line:** ' + code(WRITE_FAILURE) + ' `path` can name the Persona Prompt File or the Shared Prompt File. Either failure blocks launch even if the old file is readable. Launch retries follow backoff.'],
  [WIZARD_FILE, PROMPT_SETUP, 'an own file replaces the shared default and can hold role instructions', [
    PROMPT_REPLACE, /(?:shared|server-wide) default/i, /(?:own file[^.]*role|role[^.]*own file)/i, '`CLAUDE.md`',
  ], 'An own file replaces the server-wide file. Use a shared default or put role instructions in an own file. Project instructions go in `CLAUDE.md`.'],
  [EXAMPLE_CLAUDE, '# Role', 'the Role comment addresses just the file’s users and permits a persona-specific file', [
    /<!--(?:(?!-->).)*personas (?:that|who) (?:use|share) this file/i, /<!--(?:(?!-->).)*(?:persona-specific|own) (?:prompt )?file/i,
  ], '<!-- Describe the personas that use this file. A persona can use its own file. -->'],
  [WIZARD_FILE, PROMPT_SETUP, 'prompt setup allows persona overrides', [
    /(?:per.persona|persona[^.]*override|persona[^.]*own)/i, /(?:confirm|next launch)/i,
  ], 'Each persona can override the defaults. Confirm a settings change on a running server.'],
  [WIZARD_FILE, WIZARD_TAKES_EFFECT_HEADING, 'prompt config needs confirmation but a content edit alone has no reload', [
    '`append_system_prompt_file`', '`system_prompt_mode`', /confirm[^.]*prompt[^.]*next launch|prompt[^.]*confirm[^.]*next launch/i,
    /fresh_system_prompt[^.]*true/i, /false[^.]*fresh conversation/i,
    /content[^.]*no pending/i, /content[^.]*?(?:no|without) [^.]*`reload-applied`/i,
    /(?:no |without |do(?:es)? not (?:need|require) )(?:`[^`]*?)?clean_restart --server/i,
  ], 'Confirmed `append_system_prompt_file` and `system_prompt_mode` changes apply at next Launch with `fresh_system_prompt` true. With false wait for a fresh conversation. Content alone makes no pending change and no `reload-applied` line. No `clean_restart --server` is required.'],
  [WIZARD_FILE, /^### Step \d+ — Summary$/, 'summary separates prompt content from pending edits', [
    /content[^.]*no (?:pending|`reload-applied`)/i, /next launch/i,
  ], 'Prompt file content alone creates no pending change. It is read at the next Launch.'],
  [BOTS_DOC, RECEIVING_HEADING, 'CSCB types the tag; channel names and split parts are explained', [
    /CSCB[^.]*typ\w*[^.]*tag/i, '`channel_name`', /(?:name[^.]*without `#`|without `#`[^.]*name)/i,
    /`dm`/, /channel ID[^.]*(?:lookup|looked up|name)/i, /`part`[^.]*`k\/n`/,
  ], 'CSCB types one tag. `channel_name` is the name without `#`, `dm` for DMs, or the channel ID if the name lookup fails. `part` is `k/n`.'],
  [BOTS_DOC, RECEIVING_HEADING, 'sender identity lets the shared prompt define whose instructions to follow; answers and questions use reply, with both instruction files named', [
    /sender[^.]*ID/i, /prompt[^.]*(?:whose|whom|obey|instructions to follow)/i, /(?:answer|repl)\w*[^.]*`reply`/i,
    AGENT_INSTRUCTION_PHRASE.replace(/^your /, ''), /questions[^.]*`reply`[^.]*never at (?:its|the) terminal/i,
  ], "Each message carries its sender's ID. The prompt defines whose instructions to follow. Use " + AGENT_INSTRUCTION_PHRASE + ". Bots answer and ask people questions through `reply`, never at the terminal."],
  [BOTS_DOC, RECEIVING_HEADING, 'received means stored, delivered means transcript-confirmed; an unconfirmed message may repeat', [
    /received[^.]*(?:stored|storage|queue)/i, /delivered[^.]*transcript/i, /at.least.once/i,
    /(?:unconfirmed|can(?:not|'t) confirm)[^.]*offer\w* again/i, /(?:more than once|duplicate)/i,
  ], 'Received means durably stored in the queue. Delivered means confirmed in the transcript. Delivery is at-least-once: an unconfirmed message is offered again and may arrive more than once.'],
  [BOTS_DOC, RECEIVING_HEADING, 'Slack redelivery adds no second queue item across server restarts, unlike an unconfirmed reoffer', [
    /Slack redeliver\w*[^.]*(?:no second (?:queue |queued )?item|never add\w* (?:a )?second (?:queue |queued )?item)/i,
    /redeliver\w*[^.]*across server restarts/i,
    /key[^.]*at least 24 hours after intake/i,
    /paired channel @mention adds no second item/i,
  ], 'Slack redeliveries add no second queue item across server restarts. Each accepted message keeps its key for at least 24 hours after intake; the paired channel @mention adds no second item.'],
  [BOTS_DOC, RECEIVING_HEADING, RECEIVING_ORDER_ROW, [
    /(?:Slack[^.]*interject[^.]*scheduled|every source)[^.]*in arrival order/i,
    /Typed Bots keep one item in flight until it is confirmed delivered/i,
    /Busy Send Bots hand queued items to agent-director in order without waiting for earlier deliveries/i,
    /(?:no age cutoff|never expires|no expiry)/i,
    new RegExp(String.raw`Thread replies can wait for the persona['’]s pending post \(a Post Hold, blocking later items for up to ${POST_HOLD_SECONDS} seconds\)`, 'i'),
    /or unreadable Thread Memory \(a Memory Hold, letting later items pass\)/i,
    /Each decision is saved before release/i,
    /Post Holds release on restart, while Memory Holds survive until Thread Memory can be read/i,
    '(../skills/debug-slack-channel-bots/SKILL.md#thread-memory-unreadable)',
  ], `Each persona queues Slack messages, Reaction Notices, \`/interject\` and scheduled prompts in arrival order. Typed Bots keep one item in flight until it is confirmed delivered. Busy Send Bots hand queued items to agent-director in order without waiting for earlier deliveries.

Queued work has no age cutoff or automatic expiry. Thread replies can wait for the persona's pending post (a Post Hold, blocking later items for up to ${POST_HOLD_SECONDS} seconds) or unreadable Thread Memory (a Memory Hold, letting later items pass). Each decision is saved before release; Post Holds release on restart, while Memory Holds survive until Thread Memory can be read; see [hold resolution and recovery](../skills/debug-slack-channel-bots/SKILL.md#thread-memory-unreadable).`],
  [DEBUG_SKILL_FILE, '### `thread-memory-unreadable`', POST_HOLD_ROW, [
    new RegExp(String.raw`a reply racing the persona['’]s own pending post waits for that post['’]s answer, blocking later items for up to ${POST_HOLD_SECONDS} seconds`, 'i'),
    /the pending post may be in that thread or a new channel message that started it/i,
    new RegExp(`The reply is released when a post lands in that thread or the ${POST_HOLD_SECONDS} seconds pass`, 'i'),
    /withdrawn, never delivered, if every post landed elsewhere or failed/i,
    /With unreadable memory it waits as described below instead/i,
    /Each release or withdrawal decision must be saved before the reply moves on, with failed saves retried/i,
    /A restart releases an unresolved Post Hold, including one whose decision was not saved/i,
    /A Memory Hold lets later items pass and survives a restart until Thread Memory can be read; it is delivered only if the persona turns out to be in that thread/i,
    /Replies whose selection needs it are saved as Memory Holds and acknowledged, waiting for the read/i,
    /everything this persona saves later waits behind that Post Hold/i,
    new RegExp(String.raw`after ${POST_HOLD_SECONDS} seconds \(${code('THREAD_REPLY_HOLD_MS')}\) without that answer, or when CSCB starts again or the persona is brought up again`, 'i'),
    /if the post failed or went to another thread first, it is parked as a Memory Hold, waiting for the read while later messages pass it/i,
  ], `With readable Thread Memory, a reply racing the persona's own pending post waits for that post's answer, blocking later items for up to ${POST_HOLD_SECONDS} seconds; the pending post may be in that thread or a new channel message that started it. The reply is released when a post lands in that thread or the ${POST_HOLD_SECONDS} seconds pass, and withdrawn, never delivered, if every post landed elsewhere or failed. With unreadable memory it waits as described below instead.

Each release or withdrawal decision must be saved before the reply moves on, with failed saves retried. A restart releases an unresolved Post Hold, including one whose decision was not saved. A Memory Hold lets later items pass and survives a restart until Thread Memory can be read; it is delivered only if the persona turns out to be in that thread.

- **Meaning:** Thread Memory is unknown. Replies whose selection needs it are saved as Memory Holds and acknowledged, waiting for the read.

  A reply in a thread that one of the bot's still-pending own posts could put the bot in is saved and acknowledged as a Post Hold instead, and everything this persona saves later waits behind that Post Hold, while other personas keep flowing. The Post Hold is delivered once Slack confirms the post in that thread, after ${POST_HOLD_SECONDS} seconds (${code('THREAD_REPLY_HOLD_MS')}) without that answer, or when CSCB starts again or the persona is brought up again; if the post failed or went to another thread first, it is parked as a Memory Hold, waiting for the read while later messages pass it.`],
  [BOTS_DOC, RECEIVING_HEADING, 'MCP disconnection holds messages for delivery once connected', [
    /messages[^.]*wait[^.]*MCP|MCP[^.]*messages[^.]*wait/i, /deliver\w*[^.]*once[^.]*connected/i,
  ], 'Messages wait while disconnected over MCP and are delivered once connected.'],
  [BOTS_DOC, '## Interject', 'each request is independent, even when sender and text repeat', [
    /each[^.]*request[^.]*(?:own|independent|separate)/i, /(?:same|identical)[^.]*sender[^.]*text/i, /never (?:merged|deduplicated)/i,
  ], 'Each request is its own item, even with the same sender and text. Requests are never merged.'],
  [BOTS_DOC, '## Interject', 'HTTP success acknowledges storage', [
    /200/, /(?:durable storage|durably stored)/i, /(?:not delivery|not a delivery)/i,
  ], 'After durable storage, 200 acknowledges storage, not delivery.'],
  [DEBUG_SKILL_FILE, '### Symptom: /interject returns an HTTP error', 'HTTP storage failure is 500 and unknown applied persona is 404', [
    /\| 500 \|/, 'Message not stored', /\| 404 \|[^\n]*applied configuration/,
  ], '| 500 | Message not stored |\n| 404 | No persona in the applied configuration |'],
  [BOTS_DOC, '## Slack reply reminders', 'reminders use AD state and own reply or react calls for both agents, at most once per Slack delivery', [
    /agent-director row/i, /working[^.]*waiting/i, /no [`]?reply[`]? or [`]?react[`]? tool call since that delivery/i,
    /at most one reminder per delivered Slack message/i, /Claude and Codex/i, 'stop_hook_bootstrap',
  ], 'The agent-director row goes working to waiting, with no reply or react tool call since that delivery. There is at most one reminder per delivered Slack message. Claude and Codex use stop_hook_bootstrap.'],
  [SERVER_SETTINGS_DOC, '## Server-wide settings', 'bind keeps clear-latch loopback and scheduled queueing independent of HTTP', [
    /`bind`[^|\n]*\|[^\n]*clear-latch/, /clear-latch[^.]*loopback/i,
    /(?:scheduled|cron)[^.]*(?:directly|in.process)[^.]*queue/i,
    /(?:scheduled|cron)[^.]*(?:independent of|does not (?:use|need)|no)[^.]*(?:HTTP|loopback)/i,
  ], '| `bind` | string | loopback for clear-latch |\nclear-latch needs loopback. Scheduled prompts directly queue. Cron does not need HTTP.'],
  [SERVER_SETTINGS_DOC, '## Server-wide settings', 'dropped MCP reconnects on a Slack message; zero leaves messages waiting', [
    /Slack message[^.]*reconnect/i, /(?:`0`|zero)[^.]*(?:no reconnect|disabl\w*[^.]*reconnect)/i,
    /messages[^.]*wait[^.]*(?:reconnect|restart)/i,
  ], 'A Slack message triggers reconnect. At `0` no reconnect is made. Messages wait until reconnection or restart.'],
  [SERVER_SETTINGS_DOC, '## Server-wide settings', 'an unreadable prompt file warns and links to debugging', [
    /\| `append_system_prompt_file` \|[^|]*\|[^|]*\|[^|]*(?:unreadable|cannot (?:be )?read|not readable)[^|]*warn/i,
    /\| `append_system_prompt_file` \|[^|]*\|[^|]*\|[^|]*\]\([^)]*debug-slack-channel-bots[^)]*\)/i,
  ], '| `append_system_prompt_file` | string | absent | An unreadable file warns. See [debug](../skills/debug-slack-channel-bots/SKILL.md). |'],
  [SERVER_SETTINGS_DOC, '## Server-wide settings', "tag instructions always survive prompt mode and the server-wide file supplies obedience instructions to each persona without its own", [
    /tag description[^.]*always/i, /`system_prompt_mode`/, /`none`/,
    /file[^.]*every persona without its own/i, /persona's own `append_system_prompt_file` replaces it for that persona/i,
    /(?:whom|whose)[^.]*(?:obey|follow)/i,
  ], "The tag description is always carried, with `system_prompt_mode` `none` included. The file serves every persona without its own and defines whom to obey. A persona's own `append_system_prompt_file` replaces it for that persona."],
  [SERVER_SETTINGS_DOC, '## Server-wide settings', 'acknowledgement waits for the whole transcript receipt, an early reply or reaction suppresses it, and a held thread reply gets its queued reaction only once released', [
    /`ack_reaction`[^\n]*transcript[^\n]*whole message/i, /reply or reaction before delivery[^.]*suppress/i,
    /held thread reply gets its queued reaction only once released/i,
  ], '| `ack_reaction` | Its transcript confirms the whole message first; a reply or reaction before delivery suppresses the later reaction. |\nA held thread reply gets its queued reaction only once released.'],
  [SERVER_SETTINGS_DOC, "# Server settings", PRIVACY_ROW, [
    /undelivered[^.]*(?:kept|retain)[^.]*(?:until delivered|until delivery)/i,
    /removed persona[^.]*queue/i, /delivered text is (?:removed|deleted) when the queue is compacted/i,
    new RegExp(`compacted, at each start and ${COMPACTION_CADENCE}`, 'i'),
    /delivered message that joined the persona to a thread is kept until Thread Memory has saved that join or no longer needs it/i,
    /then removed at the next compaction/i,
  ], `Undelivered text is kept until delivered. A removed persona's queue is retained too. Delivered text is removed when the queue is compacted, at each start and ${COMPACTION_CADENCE}. A delivered message that joined the persona to a thread is kept until Thread Memory has saved that join or no longer needs it, then removed at the next compaction.`],
  [SERVER_SETTINGS_DOC, "# Server settings", 'privacy: native transcript/history and message-bearing server log remain', [
    /transcript/i, /prompt history/i, /Claude Code[^.]*config directory/i,
    /server\.log[^.]*message text/i, /received.event/, /dispatch/, '/interject',
  ], "Typed text stays in the native transcript and prompt history, in Claude Code's config directory. server.log holds message text in received-event, dispatch and /interject lines."],
  [CONFIGURATION_DOC, '### Permission prompts', 'destinations use Message not saved and mutual storage-failure notices end after one each per episode', [
    /Message not saved/, /one[^.]*(?:each|per persona)[^.]*episode/i,
  ], 'Message not saved notices stop after one each per episode.'],
  [CHANNEL_MODES_DOC, PROMPTS_IN_BOTH_MODES_HEADING, "a persona's destination receives the current storage-failure notice, and a validated destination stays selected after the persona's verified leave, creating no membership or choice", [
    'Message not saved',
    /validated unchanged channel destination stays selected after a verified leave of that channel by the same persona incarnation/i,
    /even with zero entries and DMs off/i,
    /does not recreate membership or a choice/i,
  ], 'The destination receives Message not saved notices. A validated unchanged channel destination stays selected after a verified leave of that channel by the same persona incarnation, even with zero entries and DMs off; it does not recreate membership or a choice.'],
  [RELOAD_DOC, '## Reading the preview', 'a removed persona line includes the exact retained-queue clause', [
    /DESTRUCTIVE:[^.]*removed[^.]*\d+ open queued items? kept/, /delivered only if a persona with the same key is added again/,
  ], 'DESTRUCTIVE: persona "scribe" is removed: 2 open queued items kept, delivered only if a persona with the same key is added again.'],
  [RELOAD_DOC, '## Files beside the config file', 'queue path and retained message text are in the state-file reference', [
    /queue\/(?:<key>|<persona.key>)\.jsonl/, /message text/i,
  ], '| `queue/<key>.jsonl` | Durable queue with message text |'],
  [RELOAD_DOC, '## Destructive changes', 'removal keeps the queue and same-key restoration resumes delivery', [
    /queue[^.]*(?:kept|retain)/i, /same key[^.]*deliver/i,
  ], 'The queue is kept when a persona is removed. Add a persona with the same key to deliver its messages.'],
  [RELOAD_DOC, '## Size limit', 'the queue is read in full without the config-file cap', [
    /queue[^.]*(?:read in full|no size cap)/i,
  ], 'The queue is read in full with no size cap.'],
  [SCHEDULED_PROMPTS_DOC, '## Delivery semantics', 'accepted fires are independent FIFO items with the fire timestamp; stopped-server misses are distinct', [
    /(?:each|every) accepted fire[^.]*(?:own|independent|separate)/i, /(?:in order|FIFO|first.in.first.out)/i,
    /`ts`[^.]*fire|fire[^.]*`ts`/i, /(?:missed fires|while the server is down)/i,
  ], 'Each accepted fire is its own item, delivered in order; `ts` is the fire time. Missed fires while the server is down are not replayed.'],
  [SCHEDULED_PROMPTS_DOC, '## The cron log', 'queue outcomes describe storage and the summary counts queued/failed', [
    /\| `queued` \|[^\n]*stor/i, /\| `queue-failed` \|[^\n]*stor/i, '`queued=N failed=M`',
  ], '| `queued` | stored |\n| `queue-failed` | storing failed |\nSummary: `queued=N failed=M`.'],
  [SCHEDULED_PROMPTS_DOC, '## How fires appear', 'the server queues fires directly rather than posting HTTP requests', [
    /server[^.]*(?:directly[^.]*queue|queue[^.]*itself)/i,
  ], 'The server directly queues each fire.'],
  [DEBUG_SKILL_FILE, '### Message not saved', 'an hour of failed storage can disable Slack event subscriptions', [
    /(?:hour|60 minutes)/i, /Slack[^.]*(?:disable|switch off)[^.]*event subscriptions/i,
  ], 'After an hour of failed storage, Slack may disable event subscriptions.'],
  [DEBUG_SKILL_FILE, '## Symptom reference', 'the restart-limit entry retains accepted messages', [
    /(?:at the cap|restart limit)[^.]*messages[^.]*(?:kept|queue|retain)/i,
  ], 'At the cap, accepted messages are kept in the queue.'],
  [DEBUG_SKILL_FILE, '### Symptom: A persona\'s instance waits at a startup prompt', 'an unanswered startup prompt has the launch notices', [
    'Launch stuck', 'Session not starting',
  ], 'An unanswered startup prompt is reported by Launch stuck or Session not starting.'],
  [DEBUG_SKILL_FILE, '### Symptom: Bots come back with no memory of the prior conversation after a reboot', 'upgrade replaces earlier-release conversations once, keeping memory', [
    /upgrade[^.]*(?:one|once)[^.]*(?:new|fresh) conversation|(?:new|fresh) conversation[^.]*once[^.]*upgrade/i, /memory files[^.]*kept/i,
  ], 'At upgrade, each bot gets one fresh conversation. Memory files are kept.'],
  [DEBUG_SKILL_FILE, '## Persona diagnostic classes', 'delivery diagnostics explain storage, receipt, retype and unreadable records without text', [
    '`message-received`', '`message-delivered`', '`message-retyped`', '`message-not-taken-in`', '`queue-record-unreadable`',
    /metadata only/i, /never carry message text/i, /transcript[^.]*confirm/i, /quarantine/i,
  ], '`message-received`, `message-delivered`, `message-retyped`, `message-not-taken-in`, `queue-record-unreadable` carry metadata only; they never carry message text. The transcript confirms delivery; unreadable bytes stay in quarantine.'],
  [RUNBOOK_DOC, '### Upgrading to personas', 'upgrade permits removing the Claude Code pin', [
    /(?:remove|drop)[^.]*Claude Code[^.]*pin/i,
  ], 'After upgrading, remove the Claude Code version pin.'],
  [CHANGELOG_FILE, QUEUED_DELIVERY_RELEASE_HEADING, 'remaining breaking changes, durable delivery and downgrade instructions are released together', [
    '/interject', /agent-director[^.]*0\.12\.0/, /channels[^.]*flag/i,
    /durable/i, /(?:strict[^.]*order|ordered|FIFO)/i, /at.least.once/i,
    /scheduled[^.]*queue/i, 'queued', 'queue-failed', 'queued=N failed=M', '`bind`',
    'Not receiving messages', 'Message not saved', 'Delivery stuck', 'Message not taken in', 'Messages waiting', 'Queue record unreadable',
    /(?:remove|drop)[^.]*Claude Code[^.]*pin/i, 'docs/migration.md#downgrading-to-an-earlier-release',
  ], '/interject answers change; agent-director 0.12.0 is required. No channels launch flag. Durable ordered at-least-once delivery. Scheduled fires queue: queued, queue-failed, queued=N failed=M, independent of `bind`. Not receiving messages retired. Message not saved; Delivery stuck; Message not taken in; Messages waiting; Queue record unreadable. Remove the Claude Code pin. Follow docs/migration.md#downgrading-to-an-earlier-release.'],
]

describe('R44: queued-delivery documentation', () => {
  test.each(QUEUED_DOC_ROWS)('%s: %s — %s', (file, heading, element, required) => {
    const passage = heading === undefined ? flat : sectionOf(file, heading)
    expect({ file, element, missing: docRowProblems(passage, required, docText(file)) }).toEqual({ file, element, missing: [] })
  })

  // These controls remain runnable before the documentation pass: representative
  // prose is mutated in memory, never by changing a shipped file on disk.
  test.each(QUEUED_DOC_ROWS)('sensitivity: %s %s — %s', (file, heading, _element, required, example) => {
    const passage = heading === undefined ? flat : sectionOf(file, heading)
    const title = heading instanceof RegExp ? headings(docText(file)).find(h => heading.test(h.text))?.text : heading
    const text = `${title ?? '# Example'}\n\n${example}`
    expect(docRowProblems(passage, required, text)).toEqual([])
    for (const item of required) {
      const pattern = typeof item === 'string' ? new RegExp(escapeRegExp(item), 'g') : new RegExp(item.source, `${item.flags.replace('g', '')}g`)
      const edited = text.replace(pattern, '')
      expect(edited).not.toBe(text)
      expect(docRowProblems(passage, [item], edited).length).toBeGreaterThan(0)
    }
  })

  test.each([
    [BOTS_DOC, RECEIVING_ORDER_ROW, [
      ['in arrival order', 'in any order'],
      ['Typed Bots keep one item in flight until it is confirmed delivered', 'Typed Bots hand queued items on without waiting for earlier deliveries'],
      ['Busy Send Bots hand queued items to agent-director in order without waiting for earlier deliveries', 'Busy Send Bots keep one item in flight until it is confirmed delivered'],
      ['no age cutoff or automatic expiry', 'an age cutoff and automatic expiry'],
      [`up to ${POST_HOLD_SECONDS} seconds)`, `up to ${POST_HOLD_SECONDS * 10} seconds)`],
      ['a Post Hold, blocking later items', 'a Post Hold, letting later items pass'],
      ['a Memory Hold, letting later items pass', 'a Memory Hold, blocking later items'],
      ['saved before release', 'saved after release'],
      ['Post Holds release on restart', 'Post Holds survive a restart'],
      ['Memory Holds survive until Thread Memory can be read', 'Memory Holds release on restart'],
    ]],
    [DEBUG_SKILL_FILE, POST_HOLD_ROW, [
      [`for up to ${POST_HOLD_SECONDS} seconds;`, `for up to ${POST_HOLD_SECONDS * 10} seconds;`],
      ["waits for that post's answer, blocking later items", "waits for that post's answer, letting later items pass"],
      ['The reply is released when', 'The reply is withdrawn when'],
      ['withdrawn, never delivered, if every post', 'delivered anyway if every post'],
      ['it waits as described below instead', 'it is withdrawn instead'],
      ['saved before the reply moves on', 'saved after the reply moves on'],
      ['with failed saves retried', 'with failed saves dropped'],
      ['A restart releases an unresolved Post Hold', 'A restart keeps an unresolved Post Hold'],
      ['including one whose decision was not saved', 'except one whose decision was not saved'],
      ['A Memory Hold lets later items pass', 'A Memory Hold blocks every later item'],
      ['and survives a restart until Thread Memory can be read', ', and a restart releases it'],
      ['delivered only if the persona turns out to be in that thread', 'delivered even if the persona is not in that thread'],
      ['waits behind that Post Hold', 'passes that Post Hold'],
      [`after ${POST_HOLD_SECONDS} seconds (`, `after ${POST_HOLD_SECONDS * 10} seconds (`],
      ['or when CSCB starts again or the persona is brought up again', 'but never when CSCB starts again'],
      ['it is parked as a Memory Hold, waiting for the read while later messages pass it', 'it is withdrawn, never delivered'],
    ]],
    [SERVER_SETTINGS_DOC, PRIVACY_ROW, [
      ['has saved that join or no longer needs it', 'has saved that join'],
      ['then removed at the next compaction', 'then kept for good'],
    ]],
  ] as const)('self-check: %s — %s rejects omission or reversal of each held fact', (file, element, mutations) => {
    const row = QUEUED_DOC_ROWS.find((r) => r[2] === element)
    if (row === undefined) throw new Error(`no R44 row for ${element}`)
    const [, heading, , required] = row
    const passage = sectionOf(file, heading!)
    const text = operatorText(file)
    expect(docRowProblems(passage, required, text)).toEqual([])
    for (const [original, reversal] of mutations) {
      for (const replacement of ['', reversal]) {
        const edited = text.replaceAll(original, replacement)
        expect({ original, replacement, changed: edited !== text }).toEqual({ original, replacement, changed: true })
        expect({ original, replacement, failing: docRowProblems(passage, required, edited).length > 0 }).toEqual({ original, replacement, failing: true })
      }
    }
  })

  test('the interject error table has exactly the supported responses and no session-unavailable answer', () => {
    const section = requiredSection(operatorText(DEBUG_SKILL_FILE), '### Symptom: /interject returns an HTTP error', DEBUG_SKILL_FILE)
    expect(firstTable(section).rows.map(row => Number(row[0])).sort((a, b) => a - b)).toEqual([400, 403, 404, 405, 413, 500])
    const lines = section.split('\n')
    const lastRow = lines.map((line) => line.startsWith('|')).lastIndexOf(true)
    expect(lastRow).toBeGreaterThan(0)
    const edited = [...lines.slice(0, lastRow + 1), '| 503 | No session |', ...lines.slice(lastRow + 1)].join('\n')
    expect(firstTable(edited).rows.map(row => Number(row[0]))).toContain(503)
  })

  test.each([
    [SERVER_SETTINGS_DOC, '## Server-wide settings', OBSOLETE_UNIVERSAL_FILE],
    [SERVER_SETTINGS_DOC, '## Server-wide settings', /(?:missing|unreadable) file[^.]*silently skipped/i],
    [BOTS_DOC, RECEIVING_HEADING, /use the shared prompt file to say whose/i],
    [EXAMPLE_CLAUDE, '# Role', OBSOLETE_UNIVERSAL_FILE],
    [WIZARD_FILE, PROMPT_SETUP, OBSOLETE_UNIVERSAL_FILE],
    [SCHEDULED_PROMPTS_DOC, '## The cron log', /`(?:delivered|no-session|http-error)`/i],
    [BOTS_DOC, '## Interject', /(?:scheduler|scheduled prompt)[^.]*POST/i],
    [DEBUG_SKILL_FILE, "### Symptom: A persona's instance waits at a startup prompt", /development.channels/i],
    [CONFIGURATION_DOC, '### Permission prompts', /(?:keep posting|until either instance takes messages)/i],
    [BOTS_DOC, RECEIVING_HEADING, OBSOLETE_SLACK_REDELIVERY],
  ] as const)('%s %s drops its obsolete delivery advice', (file, heading, obsolete) => {
    expect(requiredSection(docText(file), heading, file)).not.toMatch(obsolete)
  })

  test.each([
    ['can choose its own file', 'cannot choose its own file'],
    ['Otherwise it inherits the server-wide file', 'Otherwise it receives nothing'],
    ['own file replaces the server-wide file', 'own file stacks with the server-wide file'],
  ])('sensitivity: the prompt row rejects reversing “%s”', (fact, reversal) => {
    const [, , , required, example] = QUEUED_DOC_ROWS.find(row => row[2] === PROMPT_SELECTION)!
    const changed = example.replace(fact, reversal)
    expect(docRowProblems(flat, required, changed)).not.toEqual([])
  })

  test.each(['One file serves every persona.', 'The file is shared by every persona.'])(
    'sensitivity: a universal file claim still fails alongside valid selection advice: %s', claim => {
      const [, , , , example] = QUEUED_DOC_ROWS.find(row => row[2] === PROMPT_SELECTION)!
      expect(example).not.toMatch(OBSOLETE_UNIVERSAL_FILE)
      expect(example + ' ' + claim).toMatch(OBSOLETE_UNIVERSAL_FILE)
    },
  )

  test.each([
    'Slack redelivery adds no second queue item for only 10 minutes; keys are then forgotten.',
    'Slack redeliveries add no second queue item, but deduplication is reset on restart.',
  ])('sensitivity: the receiving contract rejects obsolete deduplication qualifications: %s', advice => {
    const original = operatorText(BOTS_DOC)
    const edited = original.replace(RECEIVING_HEADING, `${RECEIVING_HEADING}\n\n${advice}`)
    expect(edited).not.toBe(original)
    expect(requiredSection(edited, RECEIVING_HEADING, BOTS_DOC)).toMatch(OBSOLETE_SLACK_REDELIVERY)
  })
})

describe('MCP-loss wording sensitivity', () => {
  test.each([
    'Messages sent while its MCP connection is down are lost.',
    'Messages received when the bot is disconnected are dropped.',
    'It is not connected over MCP, so messages are lost.',
    'While disconnected, messages sent to it will be discarded.',
    'Messages sent while MCP is down\nare lost.',
    'Messages sent while MCP is down are not lost. Messages sent while MCP is down are lost.',
    'Messages sent while MCP is down are lost because it is disconnected.',
    'Messages received during MCP disconnection are dropped.',
  ])('the existing forbidden-term audit rejects %s', text => {
    expect(findTerms('sample', text, ALL_FORBIDDEN_TERMS).map(hit => hit.term)).toContain('MCP-disconnection message loss')
  })
  test.each([
    'No messages sent while its MCP connection is down are lost.',
    'No accepted messages sent while MCP is down are lost.',
    'No undelivered messages sent while MCP is down are lost.',
    'Messages sent while MCP is down are never lost.',
    'Messages sent while MCP is down are not lost.',
    'After downgrading while MCP is disconnected, undelivered messages are lost.',
    'Messages that cannot be stored while MCP is down are lost after Slack stops retrying.',
    'Messages sent while MCP is down are lost because storage fails before acceptance.',
    'Messages sent while MCP is down are lost after downgrading.',
    'While disconnected, corrupt queued messages are lost from delivery; unreadable bytes remain in quarantine.',
    'While disconnected, messages sent to it are lost due to queue corruption.',
    'While MCP is disconnected, conversation history is lost if its transcript is deleted.',
  ])('the existing forbidden-term audit preserves qualified or negated loss: %s', text => {
    expect(findTerms('sample', text, ALL_FORBIDDEN_TERMS)).toEqual([])
  })
})

/** Exact lines for narrow executable controls, with no new shell parser. */
const downgradeLines = (...lines: string[]) => new RegExp('^' + lines.map(escapeRegExp).join('\n') + '$', 'm')
const AGENT_REMOVAL_OPERATIONS: readonly (readonly [string, RegExp])[] = [
  ['supported completed confirmation before the restore snapshot', /^wait_until 30 '[^']+' confirmation_settled supported$/m],
  ['supported restore point saved before removal', /^snapshot_current_downgrade$/m],
  ['live session captured before removal', /^capture_live_downgrade_session "\$\{EVIDENCE\}\/before-agent-removal\.json" \|\| fail /m],
  ['refusal window opens', downgradeLines('REFUSAL_MARK="$(ad_shim_mark)"')],
  ['Agent removed from every actual editable persona', downgradeLines('jq \'.personas |= map(del(.agent))\' "$' + '{SLACK_STATE_DIR}/config.json" | write_config')],
  ['removal preview awaited', /^wait_for_file "\$\{SLACK_STATE_DIR\}\/config\.json\.pending" 30 'agent removal preview absent'$/m],
  ['removal preview saved for review', downgradeLines('cp -- "$' + '{SLACK_STATE_DIR}/config.json.pending" "$' + '{EVIDENCE}/agent-removal.preview"')],
  ['removal preview read for the production refusal clause', /^bun -e 'const fs = await import\("node:fs"\); const \{ REFUSED_AGENT_KEPT_CLAUSE \} = await import\(process\.argv\[1\]\); if \(!fs\.readFileSync\(process\.argv\[2\], "utf8"\)\.includes\(REFUSED_AGENT_KEPT_CLAUSE\)\) process\.exit\(1\)' \\\n    "\$\{CSCB_PKG_DIR\}\/src\/reload-preview-clauses\.ts" "\$\{EVIDENCE\}\/agent-removal\.preview" \|\| fail /m],
  ['Agent removal confirmed by the real gesture', /^mv "\$\{SLACK_STATE_DIR\}\/config\.json\.pending" "\$\{SLACK_STATE_DIR\}\/config\.json\.apply"$/m],
  ['Agentless confirmation settles', /^wait_until 30 '[^']+' confirmation_settled missing$/m],
  ['Agentless source and applied declarations observed with resume=false', /^current_agents_are missing \|\| fail /m],
  ['live session captured after refusal', /^capture_live_downgrade_session "\$\{EVIDENCE\}\/after-agent-removal\.json" \|\| fail /m],
  ['refusal kept exactly the original live instance and session', /^cmp -s -- "\$\{EVIDENCE\}\/before-agent-removal\.json" "\$\{EVIDENCE\}\/after-agent-removal\.json" \|\| fail /m],
  ['refusal window closes', downgradeLines('REFUSAL_END="$(ad_shim_mark)"')],
  ['refusal made no CSCB stop, replacement or key call', downgradeLines(
    'for verb in kill pause spawn resume send-keys; do',
    '    [[ "$(cscb_ad_count_between "$' + '{REFUSAL_MARK}" "$' + '{REFUSAL_END}" "$' + '{verb}")" == 0 ]] || fail "refusal made a CSCB $' + '{verb} call"',
    'done')],
]

/** Ordered executable evidence, deliberately excluding comments and status text. */
const DOWNGRADE_OPERATIONS: readonly (readonly [label: string, pattern: RegExp])[] = [
  [`native ${MIN_CLAUDE_CODE_VERSION} selected before either start`, new RegExp(`^real_prepare ${escapeRegExp(MIN_CLAUDE_CODE_VERSION)}$`, 'm')],
  ['current release starts', /^start_server --live$/m],
  // The downgrade's first phase: retire thread_hybrid and let Thread Memory recover, before the queues are emptied.
  ['every thread_hybrid channel is changed to another value', /^jq -c '\.channels \|= map\(if \.delivery == "thread_hybrid" then \.delivery = "all" else \. end\)' "\$\{REAL_PERSONAS\}" > "\$\{SCENARIO_ROOT\}\/real-personas\.next"\nmv "\$\{SCENARIO_ROOT\}\/real-personas\.next" "\$\{REAL_PERSONAS\}"\nreal_write_config$/m],
  ['the thread_hybrid change is confirmed', /^mv .*config\.json\.pending" .*config\.json\.apply"$/m],
  ['no thread_hybrid channel is applied before continuing', /^wait_until \d+ '[^']*' no_thread_hybrid_applied$/m],
  ['every Thread Memory outage report is followed by recovered', /^wait_until \d+ '[^']*' thread_memory_recovered$/m],
  ['the current release stops for the tidying restart', /^stop_server$/m],
  ['the current release starts again and tidies its queue', /^start_server --live$/m],
  ['the tidied queue is read after the restart', /^wait_until \d+ '[^']*' queue_tidied$/m],
  ['every received item is delivered', /^queue_all_delivered \|\| fail 'downgrade requires every received item delivered'$/m],
  ['resume is disabled on the current release', /^real_write_config '\{"resume_enabled":false\}'$/m],
  ['disable-resume change is confirmed', /^mv .*config\.json\.pending" .*config\.json\.apply"$/m],
  ['last-applied false is observed before stopping', /^wait_until .*configuration_applied_is "\$\{SLACK_STATE_DIR\}\/config\.json" "\$\{SLACK_STATE_DIR\}\/config\.json\.last-applied" resume_enabled false$/m],
  ['reviewed bytes and applied configuration are verified before stopping', /^configuration_record_matches "\$\{SLACK_STATE_DIR\}\/config\.json" "\$\{SLACK_STATE_DIR\}\/config\.json\.last-applied" applied \\\n    \|\| fail 'disable-resume confirmation did not preserve reviewed bytes and applied configuration'$/m],
  ...AGENT_REMOVAL_OPERATIONS,
  ['server and bots stop', /^stop_server --stop-bots$/m],
  ['refused session ends only after explicit stop', /^wait_until 30 '[^']+' downgrade_session_finished$/m],
  ['explicit stop pauses or kills the exact refused instance', /^downgrade_stop_addressed \|\| fail 'explicit stop made no CSCB pause or kill for the refused instance'$/m],
  ['previous tarball is selected', /^PREVIOUS="\/opt\/claude-slack-channel-bots-0\.18\.0\/claude-slack-channel-bots-0\.18\.0\.tgz"$/m],
  ['previous tarball is bound to the installed package manifest', /^printf '\{"private":true,"dependencies":\{"claude-slack-channel-bots":"file:%s"\}\}\\n' "\$\{PREVIOUS\}" > "\$\{INSTALL\}\/package\.json"$/m],
  ['previous package is installed', /^\(cd "\$\{INSTALL\}" && bun install --ignore-scripts .*\)$/m],
  ['joint rollback stops callers and installs AD 0.18.8 with its own store', /^joint_ad_rollback$/m],
  ['CLI changes to the installed previous build, keeping the current CLI', /^CURRENT_CLI="\$\{SCENARIO_CLI\}"\nSCENARIO_CLI="\$\{INSTALL\}\/node_modules\/\.bin\/claude-slack-channel-bots"$/m],
  ['previous release starts', /^joint_ad_start_historical$/m],
  ['previous bot finishes launching', /^real_wait_launch "\$\{REAL_KEY\}"$/m],
  ['fresh start is asserted rather than resume', /^\[\[ .*cscb_ad_count_between .* resume\).* == 0 \]\] \|\| fail /m],
  // 0.18.0 has no development-channels flag; its route is its own template.
  ['the shared complete-line reader and %q decoder are loaded', /^const \{ readShimLog, shimWords \} = await import\(receipts\)$/m],
  ["the previous release's own router name is loaded", /^const \{ loadPersonaConfig, MCP_SERVER_NAME \} = await import\(configTs\)$/m],
  ['the previous release builds its own template parameters', /^const params = buildTemplateParams\(loadPersonaConfig\(config, home\)\)$/m],
  ["the previous template's MCP config names the router", /^const routed = params\.agent_args\[0\] === "--mcp-config" && typeof MCP_SERVER_NAME === "string" && MCP_SERVER_NAME !== ""\n  && Object\.hasOwn\(JSON\.parse\(fs\.readFileSync\(params\.agent_args\[1\], "utf8"\)\)\.mcpServers \?\? \{\}, MCP_SERVER_NAME\)$/m],
  ['actual previous launch templates are read from complete shim lines', /^const calls = readShimLog\(log\)\.split\("\\n"\)\.slice\(Number\(mark\)\)\.filter\(l => l\.startsWith\("call\\t"\)\)\n  \.map\(l => shimWords\(l\.split\("\\t"\)\.slice\(5\)\.join\("\\t"\)\)\)\.filter\(w => w\.includes\("make-template"\)\)$/m],
  ['a template flag is read only when it occurs exactly once', /^const only = \(w, flag\) => w\.indexOf\(flag\) >= 0 && w\.indexOf\(flag\) === w\.lastIndexOf\(flag\) \? w\[w\.indexOf\(flag\) \+ 1\] : undefined$/m],
  ['every --agent-args value is read in order', /^const agentArgs = w => w\.flatMap\(\(word, i\) => word === "--agent-args" \? \[w\[i \+ 1\]\] : \[\]\)$/m],
  ['previous launch is its own template contract without the channels flag or router', /^const ok = routed && params\.name === "slack-channel-bot" && params\.relay_mode === "on" && calls\.length > 0 && calls\.every\(w =>\n  only\(w, "--name"\) === params\.name && only\(w, "--relay-mode"\) === params\.relay_mode\n  && JSON\.stringify\(agentArgs\(w\)\) === JSON\.stringify\(params\.agent_args\)\n  && !w\.includes\("--dangerously-load-development-channels"\) && !w\.includes\("server:slack-channel-router"\)\)\nprocess\.exit\(ok \? 0 : 1\)' \\$/m],
  ['the contract reads the shim log since OLD_MARK and the previous package, and fails', /^    "\$\{SCENARIO_AD_SHIM_LOG\}" "\$\{OLD_MARK\}" "\$\{SCENARIO_FIXTURES\}\/transcript-receipts\.ts" \\\n    "\$\{EARLIER_PKG\}\/src\/config\.ts" "\$\{EARLIER_PKG\}\/src\/agent-director-template\.ts" "\$\{SLACK_STATE_DIR\}\/config\.json" "\$\{HOME\}" \\\n    \|\| fail '[^']+'$/m],
  ['previous release load errors fail', /^! grep -Ei 'failed to load config\|invalid persona config\|load error' /m],
  ['resume is restored after fresh startup', /^jq '\.resume_enabled = true' .*\| write_config$/m],
  ['restore-resume change is confirmed', /^mv .*config\.json\.pending" .*config\.json\.apply"$/m],
  ['last-applied true is observed', /^wait_until .*jq -e '\.resume_enabled == true' .*config\.json\.last-applied"$/m],
  ['the stopped current-format authority is restored', /^restore_stopped_downgrade$/m],
  ['restored current Bots retain supported Agents and resume=false', /^current_agents_are supported \|\| fail /m],
  ['candidate AD is restored with its own store before current CSCB starts', /^joint_ad_restore$/m],
  ['CLI changes back to the current build before upgrading again', /^SCENARIO_CLI="\$\{CURRENT_CLI\}"$/m],
  ['current release starts again after the downgrade', /^start_server --live$/m],
  ['restored current bot actually launches and connects', /^real_wait_launch "\$\{REAL_KEY\}"$/m],
]

function downgradeExecutableText(text: string): string {
  return text.split('\n').filter(line => !/^\s*(?:#|echo\b|printf\s+['"]recorded:)/.test(line)).join('\n')
}

const DOWNGRADE_HELPER_OPERATIONS: readonly (readonly [helper: string, label: string, pattern: RegExp])[] = [
  ['prepare_stopped_downgrade', 'reuse the earlier restore snapshot, never overwrite it', /if \[\[ -z "\$\{DOWNGRADE_SNAPSHOT:-\}" \]\]; then snapshot_current_downgrade; fi/],
  ['snapshot_current_downgrade', 'refuse overwriting a saved snapshot', /\[\[ -z "\$\{DOWNGRADE_SNAPSHOT:-\}" \]\] \|\| fail /],
  ['snapshot_current_downgrade', 'save exact bytes of every operator input', /for name in config\.json config\.json\.last-applied config\.json\.request config\.json\.pending config\.json\.apply; do\n        if \[\[ -e "\$\{SLACK_STATE_DIR\}\/\$\{name\}" \]\]; then/],
  ['snapshot_current_downgrade', 'copy each present input', /cp -p -- "\$\{SLACK_STATE_DIR\}\/\$\{name\}" "\$\{DOWNGRADE_SNAPSHOT\}\/\$\{name\}"/],
  ['snapshot_current_downgrade', 'verify snapshot bytes at a coherent point', /cmp -s -- "\$\{SLACK_STATE_DIR\}\/\$\{name\}" "\$\{DOWNGRADE_SNAPSHOT\}\/\$\{name\}" \|\| fail /],
  ['snapshot_current_downgrade', 'verify absent inputs stayed absent during snapshot', /\[\[ ! -e "\$\{SLACK_STATE_DIR\}\/\$\{name\}" \]\] \|\| fail /],
  ['current_agents_are', 'validate production applied authority and reviewed bytes', /configuration_record_matches "\$\{SLACK_STATE_DIR\}\/config\.json" "\$\{SLACK_STATE_DIR\}\/config\.json\.last-applied" applied \|\| return 1/],
  ['current_agents_are', 'check every declaration, a nonempty Bot set and own Agent absence', /def declarations: \.personas \| length > 0 and all\(\.\[\];\n        if \$state == "supported" then has\("agent"\) and \.agent == "claude" else has\("agent"\) \| not end\);/],
  ['current_agents_are', 'check editable, reviewed and applied declarations together', /\(\$config\[0\] \| declarations\) and \(\.source \| declarations\) and \(\.applied \| declarations\)/],
  ['current_agents_are', 'retain disabled resume in source and authority', /and \$config\[0\]\.resume_enabled == false and \.applied\.resume_enabled == false/],
  ['confirmation_settled', 'wait until pending and apply have been consumed', /\[\[ ! -e "\$\{SLACK_STATE_DIR\}\/config\.json\.pending" && ! -e "\$\{SLACK_STATE_DIR\}\/config\.json\.apply" \]\] \|\| return 1/],
  ['confirmation_settled', 'observe the requested Agent state', /current_agents_are "\$1"/],
  ['capture_live_downgrade_session', 'read the exact instance through harness AD', /real_ad get --instance-id "\$\{DOWNGRADE_INSTANCE\}"/],
  ['capture_live_downgrade_session', 'require a live exact row with a meaningful session', /select\(\.instance_id == \$id and \(\.state == "waiting" or \.state == "working"\)\n        and \(\.session_id \| type == "string" and length > 0\)\)/],
  ['capture_live_downgrade_session', 'compare both instance and session identity', /\| \{instance_id, session_id\}/],
  ['downgrade_session_finished', 'explicit stop finishes the exact refused row', /\.instance_id == \$id and \(\.state == "ended" or \.state == "missing"\)/],
  ['downgrade_stop_addressed', 'accept either graceful pause or timeout kill', /for verb in pause kill; do/],
  ['downgrade_stop_addressed', 'select only CSCB calls after refusal ended', /cscb_ad_calls_between "\$\{REFUSAL_END\}" - "\$\{verb\}" "--instance-id \$\{DOWNGRADE_INSTANCE\}"/],
  ['downgrade_stop_addressed', 'require the exact decoded instance argument', /"\$\{_L_ARGS\[i\]\}" == --instance-id && "\$\{_L_ARGS\[i\+1\]-\}" == "\$\{DOWNGRADE_INSTANCE\}"/],
]
function downgradeHelperBody(text: string, name: string): string {
  return text.split(name + '() {')[1]?.split('\n}')[0] ?? ''
}
function downgradeOperationProblems(script: string): string[] {
  const executable = downgradeExecutableText(script)
  let after = 0
  return [...DOWNGRADE_OPERATIONS.flatMap(([label, pattern]) => {
    const found = pattern.exec(executable.slice(after))
    if (found === null) return [`missing or out of order: ${label}`]
    after += found.index + found[0].length
    return []
  }), ...DOWNGRADE_HELPER_OPERATIONS.filter(([name, , pattern]) =>
    !pattern.test(downgradeHelperBody(executable, name))).map(([, label]) => 'missing helper operation: ' + label)]
}

describe('R55: documented downgrade matches the executed safety barriers', () => {
  const script = () => readRepoFile('tests/integration/test-40-fmk-real-downgrade.sh')
  const helper = () => downgradeExecutableText(readRepoFile('tests/integration/lib/real-scenario.sh'))

  test('test-40 performs the four safety phases in order', () => {
    expect(downgradeOperationProblems(script())).toEqual([])
    expect(downgradeOperationProblems(downgradeExecutableText(script()))).toEqual([])
  })

  test.each([
    ['graceful pause', 'pause --instance-id refused', 10, 0],
    ['timeout kill', 'kill --instance-id refused', 10, 0],
    ['same prefix', 'pause --instance-id refused_other', 10, 1],
    ['foreign instance', 'kill --instance-id other', 10, 1],
    ['wrong verb', 'get --instance-id refused', 10, 1],
    ['non-CSCB caller', 'pause --instance-id refused', 11, 1],
    ['only before refusal end', '', 10, 1],
  ] as const)('explicit-stop shim evidence: %s', (_name, words, parent, status) => {
    const root = mkdtempSync(join(tmpdir(), 'downgrade-stop-'))
    const scenario = readRepoFile('tests/integration/lib/scenario.sh')
    // Only extracted reader declarations run, against synthetic shim records.
    // The sole process-role seam recognizes our fake CSCB parent, never /proc.
    const names = ['_scenario_to_us', '_scenario_split_line', '_scenario_eval_words', '_scenario_decode_words',
      '_scenario_ad_verb', '_scenario_read_log', '_scenario_cscb_ad_scan', 'cscb_ad_calls', '_scenario_ad_window', 'cscb_ad_calls_between']
    const declarations = names.map(name => {
      const body = scenario.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0]
      if (!body) throw new Error('Missing shell function ' + name)
      return body
    }).join('\n')
    const call = (args: string, ppid = 10) => `call\t1.000000\t20\t${ppid}\tbun\t${args}\n`
    writeFileSync(join(root, 'shim.log'), call('kill --instance-id refused') + (words ? call(words, parent) : ''))
    try {
      const child = spawnSync('bash', ['-eu', '-c', [
        declarations, 'downgrade_stop_addressed() {' + downgradeHelperBody(script(), 'downgrade_stop_addressed') + '\n}',
        'SCENARIO_ROOT=$1 SCENARIO_AD_SHIM_LOG=$1/shim.log REFUSAL_END=1 DOWNGRADE_INSTANCE=refused',
        'require_ci_image() { :; }', 'require_scenario_home() { :; }', '_scenario_query_prep() { :; }',
        '_scenario_role_at() { [[ $1 == 10 ]]; }',
        'ad_shim_mark() { local rows=(); mapfile -t rows < "$SCENARIO_AD_SHIM_LOG"; printf "%s\\n" "${#rows[@]}"; }',
        'fail() { printf "%s\\n" "$1" >&2; exit 1; }', '_scenario_shim_diagnostic() { :; }',
        'downgrade_stop_addressed',
      ].join('\n'), 'control', root], {
        encoding: 'utf8', timeout: 5000, env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir', 'mktemp', 'sed'] }),
      })
      expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
      expect(child.stderr).toBe(''); expect(child.status).toBe(status)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  const documentedPhases = `### Downgrading to an earlier release

Downgrade only to a target supporting the current queue format: after \`submitted\` and \`submission-blocked\` records have been used, an older incompatible CSCB is unsupported even after draining, with no migration or replay workaround ([compatibility](agent-director.md#delivery-and-reconnect-compatibility)); follow all four phases even if configuration already fits. A state directory containing \`abandoned\` records must not be used with an incompatible release: it quarantines the abandonment and re-offers the retained message the operator locally abandoned; draining or compaction cannot make this safe, so keep abandonment records and retained history intact. Earlier releases without Reaction Notice support quarantine queued notices, which cannot be delivered there.

1. **Stop sending and empty the queues:** while the current release runs, change every \`thread_hybrid\` channel to another delivery value and confirm; wait until every *Thread Memory not saved* or *Thread Memory unreadable* report has been followed by *Thread Memory recovered*; then restart once with \`claude-slack-channel-bots clean_restart --server\` to tidy the queues at start; wait until \`server.log\` shows every received item delivered or durably abandoned by the operator. Otherwise explicitly accept that remaining undelivered messages and Reaction Notices are lost on the earlier release. An item's \`message-delivered\` confirms delivery; \`message-abandoned\` confirms durable operator abandonment, not delivery; a reaction's \`reaction-received\` needs either outcome (delivery carries \`source=reaction\`) or \`reaction-withdrawn\`, which needs no delivered line.
2. **Disable resume on the current release:** set \`resume_enabled\` to \`false\` in \`config.json\`, [confirm the pending change](reload.md#confirming-a-change), and verify \`config.json.last-applied\` holds \`resume_enabled: false\`; keep the server running until applied. Remove \`append_system_prompt_file\` and \`system_prompt_mode\`, and remove \`busy_send_timing\` together with \`agent_delivery\` from every Bot in the same \`config.json\` edit; read the pending preview and confirm on this running timing-capable release. Verify \`config.json.last-applied\` no longer holds either key before an earlier loader reads either file. Releases 0.19.2 and earlier refuse a configuration or record containing \`agent_delivery\`; the 0.19.4 bridge already rejects \`busy_send_timing\`. Confirm removal on the bridge only for inputs it can already load, without timing; removal makes no unsupported downgrade safe.

   Never hand-edit an adopted applied record or remove supported top-level defaults. Verify \`config.json.last-applied\` contains neither persona prompt key. If the target release does not support \`queued_ack_reaction\`, remove it from \`config.json\`, confirm while the current server is running, and verify it is absent from \`config.json.last-applied\`. If the target release does not support \`model\` and \`effort\`, remove them from every persona that sets them, confirm while running and verify the applied record holds neither; these precautions replace no phase.
3. **Stop with the bots and roll back both releases:** disable autostart, run \`claude-slack-channel-bots stop --stop-bots\` and check success; roll back agent-director and CSCB together, never CSCB alone.

   - **Save references:** while stopped, preserve \`config.json\`/\`config.json.last-applied\` outside the state directory as a current-format starting baseline (bridge-loadable, with neither \`agent_delivery\` nor \`busy_send_timing\`); phase 2 removed delivery choices, so it is not delivery-ready. Keep wanted per-Bot timing preferences, \`config.json.request\`, \`config.json.pending\`, \`config.json.apply\` and unconfirmed config differences separately as intent, not confirmation authority.
   - **Restore AD:** [remove daily expire](#step-2-remove-the-daily-expire-from-the-sweep-schedule), [reconcile rows](#step-4-wait-for-the-new-rows-to-end), [check sessions](#step-5-check-for-leftover-persona-sessions) and apply the current installation's [existing-AD shutdown/backup checks](#upgrading-to-per-bot-agent-delivery), independently verifying process exit before restoration. Use the installed release's [operator procedure](https://github.com/gabemahoney/agent-director/blob/v${INSTALL_PAIR_AD_VERSION}/docs/operator-actions.md#going-back-to-the-previous-release) to restore the earlier CSCB's compatible AD, registrations and matching store, preserving external DB/WAL/SHM copies and later-write-loss precautions; the historical ${PHASE1_FLOOR_VERSION} directory-move recipe applies only to that transition. Keep daily expire off until successful re-upgrade, and CSCB/autostart off until phase 4; these phases replace historical rollback steps 8/9.
   - **Prepare earlier CSCB:** install the earlier build, for example \`bun install -g claude-slack-channel-bots@<version>\`, then validate old-reference copies with \`resume_enabled: false\` and phase 2's precautions using that release before restoring them as \`config.json\`/\`config.json.last-applied\`. An earlier loader cannot use \`channel_mode\`, the shared list or \`thread_hybrid\`: use the [preserved upgrade references](#upgrading-from-018x), which contain no later changes; \`channel-delivery.json\` is stale and never read by current CSCB. Keep current request/pending/apply files out of the state directory and restore the earlier build's required Claude Code version pin before starting.
4. **Start the earlier release fresh, then restore resume:** run \`claude-slack-channel-bots start\`; verify every bot starts a new conversation with no configuration load error. For 0.20.0 or 0.19.5, verify its MCP launch without \`--channels\`; require a channels launch only for a verified older target that uses it. Only then set \`resume_enabled\` back to its previous value and confirm the change. After the fresh start and resume confirmation succeed, re-enable CSCB's autostart (operator action).

The earlier release ignores Thread Memory and leaves its files alone; it delivers as ordinary messages replies still waiting for a thread decision, or decided since the queue was last tidied; it sets aside those decisions' records as unreadable and logs each in \`server.log\`, with no alert.

**To upgrade again:** stage the exact releases and obtain the go-ahead as in step 1 before downtime, disable automation and use the still-installed earlier release's checked \`stop --stop-bots\`, then apply [step 3's existing-AD shutdown/backup checks](#upgrading-to-per-bot-agent-delivery) to restore/verify bridge-compatible AD with its own store/registrations and install the 0.19.4 bridge against exact stopped baseline copies containing neither \`agent_delivery\` nor \`busy_send_timing\`; keep phase 3's pending intent aside without replaying a confirmation gesture. On the running bridge, perform step 2's fresh per-Bot choices, config-only edits and preview/confirmation with \`reload-applied\`/applied-value verification, then steps 3–4's coordinated current install and service/Conversation checks before autostart/[daily expiry](#step-11-schedule-the-daily-expire). Only after that timing-capable release is serving, restore wanted \`busy_send_timing\` on Busy Send Bots in \`config.json\` through a fresh preview and confirmation; timing applies at the next fresh start or resume, keeping the Conversation. A Conversation phase 4 intentionally replaced is not recovered; review pending intent afresh afterward, and expect *Thread Memory changed while stopped* on upgrading again.
`
  test.each(R55_DOWNGRADE_ROWS)('sensitivity: %s loses each safety obligation when omitted', (_element, passage, required) => {
    // Text rows read link labels through downgradeStep; mutate that same
    // spelling. The explicit target row keeps raw Markdown for its cuts.
    const fixture = required.some(item => typeof item === 'string' && item.startsWith('](#'))
      ? documentedPhases : linkTexts(documentedPhases)
    expect(docRowProblems(passage, required, fixture)).toEqual([])
    for (const item of required.map(resolveItem)) {
      const pattern = typeof item === 'string' ? new RegExp(escapeRegExp(item), 'g') : new RegExp(item.source, `${item.flags.replace('g', '')}g`)
      const edited = fixture.replace(pattern, '')
      expect(edited).not.toBe(fixture)
      expect(docRowProblems(passage, [item], edited).length).toBeGreaterThan(0)
    }
  })

  test.each(['now contains both persona prompt keys', 'still contains one persona prompt key'])(
    'phase 2 rejects an applied record that %s', reversal => {
      const row = R55_DOWNGRADE_ROWS.find(([label]) => label.startsWith('Downgrading: remove persona prompt overrides'))!
      const edited = documentedPhases.replace('contains neither persona prompt key', reversal)
      expect(edited).not.toBe(documentedPhases)
      expect(docRowProblems(row[1], row[2], documentedPhases)).toEqual([])
      expect(docRowProblems(row[1], row[2], edited)).toHaveLength(1)
    },
  )

  test.each([
    ['AD restore before saving current files', 'save', 'ad'],
    ['install before restoring AD', 'ad', 'install'],
  ] as const)('sensitivity: phase 3 rejects %s with all obligation text retained', (_label, earlier, later) => {
    const clauses = {
      save: documentedPhases.match(/\*\*Save references:\*\*[^\n]*$/m)![0],
      ad: documentedPhases.match(/\*\*Restore AD:\*\*[^\n]*$/m)![0],
      install: documentedPhases.match(/\*\*Prepare earlier CSCB:\*\*[^\n]*$/m)![0],
    }
    const edited = documentedPhases.replace(clauses[earlier], 'SWAP_PHASE3_CLAUSE')
      .replace(clauses[later], clauses[earlier]).replace('SWAP_PHASE3_CLAUSE', clauses[later])
    expect(edited).not.toBe(documentedPhases)
    for (const clause of Object.values(clauses)) expect(edited).toContain(clause)
    const row = R55_DOWNGRADE_ROWS.find(([label]) => label === 'Downgrading: step 3 saves current files before restoring AD and installing the earlier build')!
    expect(docRowProblems(row[1], row[2], documentedPhases)).toEqual([])
    expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
  })

  test.each([
    ['current install before bridge confirmation', /preview\/confirmation/i, /then steps 3–4's coordinated current install/i],
    ['bridge install before AD restoration', /restore\/verify bridge-compatible AD with its own store\/registrations/i, /install the 0\.19\.4 bridge against exact stopped baseline copies/i],
    ['current install before applied verification', /`reload-applied`\/applied-value verification/i, /then steps 3–4's coordinated current install/i],
  ] as const)('sensitivity: re-upgrade rejects %s with all obligation text retained', (_label, earlier, later) => {
    const fixture = linkTexts(documentedPhases)
    const clauses = [fixture.match(earlier)![0], fixture.match(later)![0]]
    const edited = fixture.replace(clauses[0], 'SWAP_REUPGRADE_CLAUSE').replace(clauses[1], clauses[0]).replace('SWAP_REUPGRADE_CLAUSE', clauses[1])
    expect(edited).not.toBe(fixture)
    for (const clause of clauses) expect(edited).toContain(clause)
    const row = R55_DOWNGRADE_ROWS.find(([label]) => label === 'Downgrading: re-upgrade verifies AD before current CSCB and restores automation after startup')!
    expect(docRowProblems(row[1], row[2], fixture)).toEqual([])
    expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
  })

  test.each(DOWNGRADE_OPERATIONS)('sensitivity: removing the executable %s fails even when its words survive in a comment', (_label, pattern) => {
    // Repeated operations (start, mv, launch) must all remain real operations.
    const edited = script().replace(new RegExp(pattern.source, `${pattern.flags}g`), match => `# ${match}`)
    expect(edited).not.toBe(script())
    expect(downgradeOperationProblems(edited).length).toBeGreaterThan(0)
  })
  test.each(DOWNGRADE_HELPER_OPERATIONS)('sensitivity: %s cannot lose %s or retain it only in comments', (name, label, pattern) => {
    const text = script()
    const body = downgradeHelperBody(text, name)
    expect(body).toMatch(pattern)
    for (const replace of ['', '\n' + body.match(pattern)![0].split('\n').map(line => '# ' + line).join('\n') + '\n']) {
      const edited = text.replace(body, body.replace(pattern, replace))
      expect(downgradeOperationProblems(edited)).toContain('missing helper operation: ' + label)
    }
  })
  test('sensitivity: Agent removal and confirmation cannot move after stop or installation', () => {
    const text = script()
    const start = text.indexOf('\nREFUSAL_MARK=')
    const end = text.indexOf('\nREFUSAL_END=', start)
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
    const phase = text.slice(start, end)
    for (const boundary of [/^stop_server --stop-bots$/m, /^\(cd "\$\{INSTALL\}".*$/m]) {
      const edited = text.replace(phase, '').replace(boundary, line => line + phase)
      expect(downgradeOperationProblems(edited).length).toBeGreaterThan(0)
    }
  })
  test.each([false, true])('extracted snapshot preserves supported bytes and input absence through an agentless downgrade: inputs=%s', present => {
    const root = mkdtempSync(join(tmpdir(), 'downgrade-restore-'))
    const state = join(root, 'state'), reference = join(root, 'reference')
    mkdirSync(state); mkdirSync(reference)
    const names = ['config.json', 'config.json.last-applied', 'config.json.request', 'config.json.pending', 'config.json.apply']
    const originals = names.map((name, index) => index < 2 || present ? Buffer.from('supported current ' + name + '\n') : undefined)
    for (const [i, name] of names.entries()) if (originals[i]) writeFileSync(join(state, name), originals[i]!)
    for (const name of names.slice(0, 2)) writeFileSync(join(reference, name), 'old reference\n')
    const source = script()
    const functions = source.slice(source.indexOf('prepare_stopped_downgrade()'), source.indexOf('real_prepare ' + MIN_CLAUDE_CODE_VERSION))
    try {
      const result = spawnSync('bash', ['-eu', '-c', [
        'SCENARIO_ROOT=$1 SLACK_STATE_DIR=$1/state OLD_REFERENCE=$1/reference EARLIER_PKG=$1',
        'fail() { echo "$*" >&2; exit 1; }',
        'server_pid() { :; }',
        'queue_all_delivered() { return 0; }',
        'bun() { [[ $1 == -e ]]; }', // only the old-loader boundary, exercised separately in reload-fixtures
        'configuration_applied_is() { cmp -s "$1.last-applied" "$' + '{DOWNGRADE_SNAPSHOT}/config.json.last-applied"; }',
        functions,
        'snapshot_current_downgrade',
        'for name in config.json config.json.last-applied config.json.request config.json.pending config.json.apply; do printf "agentless %s\\n" "$name" > "$SLACK_STATE_DIR/$name"; done',
        'prepare_stopped_downgrade',
        'for name in config.json config.json.last-applied config.json.request config.json.pending config.json.apply; do printf "old-run %s\\n" "$name" > "$SLACK_STATE_DIR/$name"; done',
        'restore_stopped_downgrade',
      ].join('\n'), 'fixture', root], {
        encoding: 'utf8', timeout: 5000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir', 'cp', 'cmp', 'mv'] }),
      })
      assertNoLeak(result)
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
      const snapshot = join(root, 'current-format-before-downgrade')
      const read = (path: string) => existsSync(path) ? readFileSync(path) : undefined
      for (const [i, name] of names.entries()) {
        expect(read(join(state, name))).toEqual(originals[i])
        expect(read(join(snapshot, name))).toEqual(originals[i])
        expect(read(join(snapshot, 'old-run', name))).toEqual(Buffer.from('old-run ' + name + '\n'))
        if (i >= 2) expect(read(join(snapshot, name + '.withheld'))).toEqual(Buffer.from('agentless ' + name + '\n'))
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each([
    ['waiting', 'cscb_alpha', 'session-alpha', 0],
    ['working', 'cscb_alpha', 'session-alpha', 0],
    ['ended', 'cscb_alpha', 'session-alpha', 1],
    ['missing', 'cscb_alpha', 'session-alpha', 1],
    ['waiting', 'cscb_bravo', 'session-alpha', 1],
    ['waiting', 'cscb_alpha', '', 1],
    ['waiting', 'cscb_alpha', null, 1],
  ] as const)('extracted AD evidence requires a live exact session: %s %s %s', (state, instance_id, session_id, status) => {
    const root = mkdtempSync(join(tmpdir(), 'downgrade-session-'))
    const row = join(root, 'row.json'), out = join(root, 'projection.json')
    writeFileSync(row, JSON.stringify({ state, instance_id, session_id }))
    const body = downgradeHelperBody(script(), 'capture_live_downgrade_session')
    try {
      const result = spawnSync('bash', ['-euo', 'pipefail', '-c', [
        'DOWNGRADE_INSTANCE=cscb_alpha ROW=$1',
        'real_ad() { cat "$ROW"; }', // canned AD response only; never invoke a native binary
        'capture_live_downgrade_session() {' + body + '\n}',
        'capture_live_downgrade_session "$2"',
      ].join('\n'), 'fixture', row, out], {
        encoding: 'utf8', timeout: 5000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'cat', 'jq'] }),
      })
      assertNoLeak(result)
      expect(result.status === 0).toBe(status === 0)
      if (status === 0) expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ instance_id, session_id })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test.each([
    ['missing everywhere', 'missing', [{ name: 'alpha' }, { name: 'bravo' }], undefined, false, true],
    ['supported everywhere', 'supported', [{ name: 'alpha', agent: 'claude' }], undefined, false, true],
    ['one Bot still declares Agent', 'missing', [{ name: 'alpha' }, { name: 'bravo', agent: 'claude' }], undefined, false, false],
    ['a present null is not missing', 'missing', [{ name: 'alpha', agent: null }], undefined, false, false],
    ['no Bots is not evidence', 'missing', [], undefined, false, false],
    ['editable changed but authority did not', 'missing', [{ name: 'alpha' }], [{ name: 'alpha', agent: 'claude' }], false, false],
    ['supported restoration lost Agent', 'supported', [{ name: 'alpha' }], undefined, false, false],
    ['restoration turned resume back on', 'supported', [{ name: 'alpha', agent: 'claude' }], undefined, true, false],
  ] as const)('extracted declaration check: %s', (_label, wanted, personas, appliedPersonas, resume, passes) => {
    const root = mkdtempSync(join(tmpdir(), 'downgrade-declarations-'))
    const config = { personas, resume_enabled: resume }
    writeFileSync(join(root, 'config.json'), JSON.stringify(config))
    writeFileSync(join(root, 'config.json.last-applied'), JSON.stringify({
      source: config, applied: { ...config, personas: appliedPersonas ?? personas },
    }))
    const body = downgradeHelperBody(script(), 'current_agents_are')
    try {
      // Exercise just the jq projection; the production-reader binding and
      // its fail-closed return are independently pinned above.
      const result = spawnSync('bash', ['-euo', 'pipefail', '-c', [
        'SLACK_STATE_DIR=$1',
        'configuration_record_matches() { return 0; }',
        'current_agents_are() {' + body + '\n}',
        'current_agents_are "$2"',
      ].join('\n'), 'fixture', root, wanted], {
        encoding: 'utf8', timeout: 5000,
        env: hostSafeChildEnv(root, { tools: ['bash', 'jq'] }),
      })
      assertNoLeak(result)
      expect(result.status === 0).toBe(passes)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  test('sensitivity: changing only the old reference, stopping during refusal, or restoring agentless input fails', () => {
    const text = script()
    const edits = [
      text.replace(AGENT_REMOVAL_OPERATIONS[4][1], 'write_old_reference "$' + '{OLD_REFERENCE}"'),
      text.replace('for verb in kill pause spawn resume send-keys;', 'for verb in get status;'),
      text.replace('else has("agent") | not end', 'else true end'),
      text.replace('current_agents_are supported || fail', 'current_agents_are missing || fail'),
      text.replace('if [[ -z "$' + '{DOWNGRADE_SNAPSHOT:-}" ]]; then snapshot_current_downgrade; fi', 'snapshot_current_downgrade'),
    ]
    for (const edited of edits) {
      expect(edited).not.toBe(text)
      expect(downgradeOperationProblems(edited).length).toBeGreaterThan(0)
    }
  })

  test.each([
    ['deleted', (_line: string): string => ''],
    ['wrong manifest target', (line: string): string => line.replace('${INSTALL}/package.json', '${SCENARIO_ROOT}/package.json')],
    ['wrong package dependency', (line: string): string => line.replace('"${PREVIOUS}"', '"${CURRENT}"')],
  ] as const)('sensitivity: the previous package binding cannot be %s', (_how, edit) => {
    const label = 'previous tarball is bound to the installed package manifest'
    const pattern = DOWNGRADE_OPERATIONS.find(([name]) => name === label)![1]
    const original = script()
    const edited = original.replace(pattern, edit)
    expect(edited).not.toBe(original)
    expect(downgradeOperationProblems(edited)).toContain(`missing or out of order: ${label}`)
  })

  test('sensitivity: installation before stopping and restoring resume before old startup both fail', () => {
    const text = script()
    const stop = text.match(/^stop_server --stop-bots$/m)![0]
    const install = text.match(/^\(cd .*bun install.*$/m)![0]
    const restore = text.match(/^jq '\.resume_enabled = true'.*$/m)![0]
    const cli = text.match(/^SCENARIO_CLI=.*$/m)![0]
    for (const [earlier, later] of [[stop, install], [cli, restore]]) {
      const swapped = text.replace(earlier, 'SWAP_OPERATION').replace(later, earlier).replace('SWAP_OPERATION', later)
      expect(downgradeOperationProblems(swapped).length).toBeGreaterThan(0)
    }
  })

  test.each([
    ['joint rollback before installing the previous package', '(cd "${INSTALL}" && bun install', 'joint_ad_rollback'],
    ['joint rollback after switching to the previous CLI', 'joint_ad_rollback', 'CURRENT_CLI="${SCENARIO_CLI}"'],
    ['joint rollback after the previous startup', 'joint_ad_rollback', 'joint_ad_start_historical'],
    ['candidate restore before restoring current authority', 'restore_stopped_downgrade', 'joint_ad_restore'],
    ['candidate restore after switching back to the current CLI', 'joint_ad_restore', 'SCENARIO_CLI="${CURRENT_CLI}"'],
    ['candidate restore after the current startup', 'joint_ad_restore', 'start_server --live'],
  ])('sensitivity: %s fails the ordered operations', (_label, earlier, later) => {
    const original = script()
    // Select whole executable lines. lastIndexOf chooses the final current
    // startup, rather than one of the earlier start/tidy operations.
    const start = original.indexOf(`\n${earlier}`) + 1
    const end = original.lastIndexOf(`\n${later}`) + 1
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start)
    const firstEnd = original.indexOf('\n', start), lastEnd = original.indexOf('\n', end)
    const first = original.slice(start, firstEnd), last = original.slice(end, lastEnd)
    const edited = original.slice(0, start) + last + original.slice(firstEnd, end) + first + original.slice(lastEnd)
    expect(edited).not.toBe(original)
    expect(downgradeOperationProblems(original)).toEqual([])
    expect(downgradeOperationProblems(edited).length).toBeGreaterThan(0)
  })

  // real_prepare selects the actual executable once during setup. It does not
  // reinstall a pin after the old package: joint rollback writes that selected
  // executable into the historical AD's separate launch config.
  const nativeSelection = [
    /^\s*REAL_CLAUDE_VERSION="\$\{1:-/m,
    /^\s*REAL_CLAUDE="\/opt\/claude-code\/\$\{REAL_CLAUDE_VERSION\}\/claude"$/m,
    /^\s*actual="\$\("\$\{REAL_CLAUDE\}" --version\)" \|\| fail /m,
    /^\s*\[\[ "\$\{actual%% \*\}" == "\$\{REAL_CLAUDE_VERSION\}" \]\] \|\| fail /m,
    /^\s*python3 - "\$\{HOME\}" "\$\{SCENARIO_AD_ROOT\}\/config\.toml" "\$\{REAL_CLAUDE\}" "\$\{REAL_CLAUDE_VERSION\}"/m,
    /^p\.write_text\(old \+ '\\n\[launch\]\\nclaude_path = ' \+ json\.dumps\(native\) \+ '\\n'\)$/m,
  ]
  test('real_prepare binds and checks the selected native executable in AD config; test-40 keeps that selection', () => {
    const prepare = helper().split('real_prepare() {')[1]?.split('\n}\n')[0] ?? ''
    expect(lacking(prepare, nativeSelection)).toEqual([])
    const executable = downgradeExecutableText(script())
    expect(executable.match(/^real_prepare\b.*$/gm)).toEqual([`real_prepare ${MIN_CLAUDE_CODE_VERSION}`])
    expect(executable).not.toMatch(/^(?:REAL_CLAUDE(?:_VERSION)?=|.*claude_path\s*=)/m)
  })
  test.each(nativeSelection)('sensitivity: native version selection cannot lose executable %s', pattern => {
    const prepare = helper().split('real_prepare() {')[1]?.split('\n}\n')[0] ?? ''
    expect(lacking(prepare, nativeSelection)).toEqual([])
    const edited = prepare.replace(pattern, '')
    expect(edited).not.toBe(prepare)
    expect(lacking(edited, [pattern])).toHaveLength(1)
  })

  test('schema restoration uses preserved references without an install-and-resume shortcut', () => {
    for (const [element, passage, required] of DOWNGRADE_STATE_ROWS) {
      expect({ element, problems: docRowProblems(passage, required, operatorText(RUNBOOK_DOC)) }).toEqual({ element, problems: [] })
    }
    const text = flat(requiredSection(operatorText(RUNBOOK_DOC), DOWNGRADE_HEADING, RUNBOOK_DOC))
    expect(text).not.toMatch(/An earlier release's loader rejects/)
    expect(text).not.toMatch(/never held either key[^.]*install the older build and restart/i)
    const step4 = downgradeStep(4)(operatorText(RUNBOOK_DOC))
    expect(step4).toMatch(/start[^.]*(?:fresh|new conversation)[\s\S]*resume_enabled[\s\S]*confirm/i)
    expect(step4).not.toContain(LEGACY_DELIVERY_FILE)
  })

  test('the maintained downgrade copy matches word for word, with only its intro and relative links normalised', () => {
    const changelog = operatorText(CHANGELOG_FILE)
    const entry = requiredSection(changelog, /^## 0\.12\.0 \(\d{4}-\d{2}-\d{2}\)$/, CHANGELOG_FILE)
    const copy = requiredSection(entry, DOWNGRADE_HEADING, CHANGELOG_FILE)
    const intro = copy.split('\n').filter(line => MAINTAINED_COPY.test(line))
    expect(intro).toHaveLength(1)
    expect(intro[0]).toContain('(docs/migration.md#downgrading-to-an-earlier-release)')
    const current = requiredSection(operatorText(RUNBOOK_DOC), DOWNGRADE_HEADING, RUNBOOK_DOC)
    expect(asReadmeText(copy).trim()).toBe(current.trim())
    expect(asReadmeText(copy.replace('1. ', '1. Changed instruction. ')).trim()).not.toBe(current.trim())
    expect(asReadmeText(copy.replace('2. ', '2.\n3. ')).trim()).not.toBe(current.trim())
  })
})

// The membership setup record's narrow operator contract: the terms its documentation names.
const MEMBERSHIP_RECORD_TERMS = [MEMBERSHIP_READINESS_ROUTE, ...MEMBERSHIP_REQUIRED_SUBSCRIPTIONS,
  'installation', 'teamId', 'appId', 'botUserId', 'botId', 'subscriptions', 'reinstall', 'record', 'read']
function membershipRecordMissing(text: string): string[] {
  return MEMBERSHIP_RECORD_TERMS.filter(term => !new RegExp(`(?<![A-Za-z0-9_-])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`).test(text))
}
test('membership readiness: shipped guidance exposes the app-bound manual record and readback fields', () => {
  const text = `${userDocsText()}\n${operatorText(DEBUG_SKILL_FILE)}`
  expect(membershipRecordMissing(text)).toEqual([])
})
test.each(MEMBERSHIP_RECORD_TERMS)('membership readiness manual record check detects omitted %s', term => {
  const example = MEMBERSHIP_RECORD_TERMS.join('\n')
  expect(membershipRecordMissing(example)).toEqual([])
  expect(membershipRecordMissing(MEMBERSHIP_RECORD_TERMS.filter(value => value !== term).join('\n'))).toContain(term)
})

/** Find the shared-channel release by its content, so publishing can rename its heading. */
function sharedReleaseEntry(changelog: string): string {
  const entries = headings(changelog).filter(h => h.level === 2)
    .map(h => requiredSection(changelog, h.text, CHANGELOG_FILE))
    .filter(entry => headings(entry).some(h => h.text === '### Shared channels and threads'))
  if (entries.length !== 1) throw new Error(`expected one shared-channel release entry, found ${entries.length}`)
  return entries[0]
}

const SHARED_RELEASE_ROWS: readonly DocRow[] = [
  ['removed keys fail at load and name their replacements', sharedReleaseEntry, [
    code(REMOVED_MODE_KEY), code(REMOVED_SECTION_KEY), ci('cause load errors naming'),
    code(MODE_SWITCH_SETTING), code(PROMPTS_KEY), ci('as their replacements'),
    code(CONFIG_FILE_NAME), code(CHANNEL_DELIVERY_FILE_NAME), ci('no automatic conversion'),
    `(${RUNBOOK_DOC}#${UPGRADE_ANCHOR})`,
  ]],
  ['the old delivery file is ignored and retained for rollback', sharedReleaseEntry, [
    ci(`${code(LEGACY_DELIVERY_FILE)} is ignored`),
    ci('Keep it until rollback is no longer wanted, because the previous CSCB reads it'),
    ci('preserved copy only as a manual reference'),
  ]],
  ['existing apps need one manifest update and reinstall with current verification', sharedReleaseEntry, [
    ci('Every existing Slack app needs one manifest update and reinstall'),
    ...MEMBERSHIP_REQUIRED_SUBSCRIPTIONS.map(code),
    ci('Record and read back verification for the current installation'),
    `(${WIZARD_FILE}#${REINSTALL_ANCHOR})`,
    ci('New manifest installs need no extra reinstall; ordinary restarts need none'),
  ]],
  ['the removed destination guard leaves choices effective as written', sharedReleaseEntry, [
    ci('destination loop guard is removed'), ci("delivery value applies as written in another persona's destination channel"),
  ]],
  // These public controls have independent release-note obligations.
  ['thread delivery and whole-thread reading name their public controls', sharedReleaseEntry, [
    code(THREAD_HYBRID), code(`via="${THREAD_VIA}"`), code('fetch_messages'), code('thread_ts'), code('cursor'), ci('read the whole thread'),
  ]],
  ['thread memory and shared-state reports name the source titles', sharedReleaseEntry, [
    ...[memoryNotSavedTitle, memoryUnreadableTitle, memoryChangedTitle, memoryRecoveredTitle, joinsLostTitle,
      sharedStateUnresolvedTitle, membershipEvidenceUnresolvedTitle, sharedStateRecoveredTitle,
    ].map(title => () => code(title())),
  ]],
  ['tag descriptions quote the changed source lines', sharedReleaseEntry, [
    () => {
      const line = TAG_DESCRIPTION.split('\n').find(line => line.startsWith(`- via="${THREAD_VIA}"`))
      if (!line) throw new Error('tag description has no thread line')
      return code(line.slice(2))
    },
    () => {
      const line = TAG_DESCRIPTION.match(/BODY carries [^:]+/)
      if (!line) throw new Error('tag description has no BODY clause')
      return code(line[0])
    },
  ]],
  ['downgrade actions precede draining and keep both configurations', sharedReleaseEntry, [
    ci(`change every ${code(THREAD_HYBRID)} channel to another value and confirm`),
    ci('wait for Thread Memory recovery'), ci('then restart once to tidy queues before draining them'),
    ci('Restore the earlier configuration from preserved references while stopped'),
    ci('retaining the current files for upgrading again'), `(${RUNBOOK_DOC}#${headingSlug(DOWNGRADE_HEADING.slice(4))})`,
  ]],
]

/** These passages read README.md itself; other pages cannot satisfy a pointer. */
const README_UPGRADE_ROWS: readonly DocRow[] = [
  ['prerequisites link the manual upgrade for existing installations', sectionOf('README.md', PREREQUISITES_HEADING), [
    ci('for the coordinated installation'), `(${RUNBOOK_DOC}#${headingSlug(AGENT_DELIVERY_UPGRADE_HEADING.slice(4))})`, ci('Only hosts needing 0.18.x schema preparation'), `(${RUNBOOK_DOC}#${UPGRADE_ANCHOR})`,
  ]],
  ['the wizard pointer requires one existing-app update and reinstall', sectionOf('README.md', '## Quick Start'), [
    ci('An existing app needs one manifest update and reinstall'), `(${WIZARD_FILE}#${REINSTALL_ANCHOR})`,
    ci('current-app verification and readback'),
  ]],
  ['the Migration table row names the manual upgrade and rollback', tableRowOf('## Documentation', '[Migration]'), [
    ci('Install this release over an earlier one'), ci('manual upgrade'), `(${RUNBOOK_DOC}#${UPGRADE_ANCHOR})`, ci('roll it back'),
  ]],
  ['the Channel modes table row names both modes and the shared list', tableRowOf('## Documentation', '[Channel modes]'), [
    '(docs/channel-modes.md)', ci('strict or open mode'), ci('one shared channel list'), ci('who can reach a persona in open mode'),
  ]],
  ['the first configuration names every delivery value', unitOf('README.md', '## A first configuration', `- ${code(CHANNELS_KEY)}`), [
    ci('shared list in both modes'), ...DELIVERY_MODES.map(code),
  ]],
]

function orderedTextProblems(text: string, items: readonly RegExp[]): string[] {
  let after = 0
  return items.flatMap(item => {
    const match = item.exec(text.slice(after))
    if (!match) return [`missing or out of order: ${String(item)}`]
    after += match.index + match[0].length
    return []
  })
}

const DOWNGRADE_PRE_DRAIN = [
  ci(`change every ${code(THREAD_HYBRID)} channel to another delivery value and confirm`),
  ci(`wait until every *${memoryNotSavedTitle()}* or *${memoryUnreadableTitle()}* report has been followed by *${memoryRecoveredTitle()}*`),
  ci(`then restart once with ${code(`claude-slack-channel-bots ${CLI_COMMAND_CLEAN_RESTART} --server`)}`),
  ci('every received item delivered'),
]

function legacyDeliveryReferenceProblems(text: string): string[] {
  return textUnits(text).filter(unit => unit.includes(LEGACY_DELIVERY_FILE)
    && !/(?:preserved|stale) reference|(?:this|current) release (?:never reads|does(?:n't| not) read)|is stale and never read by current CSCB/i.test(unit))
}

describe('the manual upgrade and release guidance', () => {
  test.each([
    ['prepare both baseline files', 'Start from the preserved applied configuration', 'Start from the edited configuration'],
    ['prepare both baseline files', `when present, otherwise the preserved ${code(CONFIG_FILE_NAME)}`, 'even when absent'],
    ['prepare both baseline files', 'retaining its unrelated settings and defaults', 'resetting its unrelated settings and defaults'],
    ['choose the mode and transfer', `that configuration or the preserved reference ${code(LEGACY_DELIVERY_FILE)}`, `the edited configuration or the preserved reference ${code(LEGACY_DELIVERY_FILE)}`],
    ['pending edits stay separate', `set aside the edited ${code(CONFIG_FILE_NAME)}'s unconfirmed differences as pending intent before reconciling channel choices`, `apply the edited ${code(CONFIG_FILE_NAME)}'s unconfirmed differences while reconciling channel choices`],
  ])('self-check: upgrade %s rejects reversed baseline or pending intent', (prefix, from, to) => {
    const row = UPGRADE_ROWS.find(([element]) => element.startsWith(`Upgrade: ${prefix}`))!
    const text = operatorText(RUNBOOK_DOC)
    const edited = text.replace(from, to)
    expect(edited).not.toBe(text)
    expect(row[1](edited)).toContain(to)
    expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
  })

  test('the upgrade has exactly seven ordered preparation, verification and start steps', () => {
    const text = operatorText(RUNBOOK_DOC)
    const numbers = requiredSection(text, UPGRADE_HEADING, RUNBOOK_DOC).match(/^\d+(?=\. )/gm)
    expect(numbers).toEqual(['1', '2', '3', '4', '5', '6', '7'])
    for (const [, passage, required] of UPGRADE_ROWS) expect(docRowProblems(passage, required, text)).toEqual([])
  })

  test.each([1, 2, 3, 4, 5, 6])('self-check: swapping upgrade steps %s and its successor fails their rows', n => {
    const text = operatorText(RUNBOOK_DOC)
    const body = requiredSection(text, UPGRADE_HEADING, RUNBOOK_DOC)
    const parts = body.split(/\n(?=\d+\. )/)
    const next = parts[n + 1]
    parts[n + 1] = parts[n].replace(/^\d+\./, `${n + 1}.`)
    parts[n] = next.replace(/^\d+\./, `${n}.`)
    const edited = text.replace(body, parts.join('\n'))
    expect(edited).not.toBe(text)
    expect(UPGRADE_ROWS.flatMap(([, passage, required]) => docRowProblems(passage, required, edited)).length).toBeGreaterThan(0)
  })

  test('downgrade changes delivery, waits for recovery and restarts before draining', () => {
    expect(orderedTextProblems(downgradeStep(1)(operatorText(RUNBOOK_DOC)), DOWNGRADE_PRE_DRAIN)).toEqual([])
  })
  test.each([0, 1, 2])('self-check: moving pre-drain action %s after its successor fails', i => {
    const text = downgradeStep(1)(operatorText(RUNBOOK_DOC))
    const action = text.match(DOWNGRADE_PRE_DRAIN[i])![0]
    const edited = text.replace(action, '') + ` ${action}`
    expect(orderedTextProblems(edited, DOWNGRADE_PRE_DRAIN).length).toBeGreaterThan(0)
  })

  for (const [file, rows] of [['README.md', README_UPGRADE_ROWS], [CHANGELOG_FILE, SHARED_RELEASE_ROWS]] as const) {
    describe(file, () => {
      test.each(rows)('%s', (element, passage, required) => {
        expect({ element, problems: docRowProblems(passage, required, operatorText(file)) }).toEqual({ element, problems: [] })
      })
      test.each(rows)('self-check: %s fails for every omitted item', (element, passage, required) => {
        const text = operatorText(file)
        for (const item of required.map(resolveItem)) {
          const edited = withItemCut(text, passage, item)
          expect({ element, item: String(item), problems: docRowProblems(passage, [item], edited) })
            .toEqual({ element, item: String(item), problems: [`lacks ${String(item)}`] })
        }
      })
    })
  }

  const SHARED_RELEASE_REVERTS = [
    ['removed keys fail', 'cause load errors naming', 'are accepted alongside'],
    ['the old delivery file', 'is ignored', 'is the active store'],
    ['existing apps need', 'needs one manifest update and reinstall', 'needs no manifest update or reinstall'],
    ['the removed destination guard', 'destination loop guard is removed', 'destination loop guard still suppresses delivery'],
    ['thread delivery', code('fetch_messages'), code('reply')],
    ['thread memory and shared-state reports', code(memoryRecoveredTitle()), code('Storage works')],
    ['tag descriptions', 'BODY carries the Slack text with terminal normalization', 'BODY carries the text exactly as Slack sent it'],
    ['downgrade actions', 'then restart once to tidy queues before draining them', 'drain queues without restarting'],
  ] as const
  test.each(SHARED_RELEASE_REVERTS)('self-check: %s rejects reverted release wording', (prefix, from, to) => {
    const row = SHARED_RELEASE_ROWS.find(([element]) => element.startsWith(prefix))!
    const text = operatorText(CHANGELOG_FILE)
    const entry = sharedReleaseEntry(text)
    const edited = text.replace(entry, entry.replace(from, to))
    expect(edited).not.toBe(text)
    expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
  })

  test('publishing the shared-channel entry and inserting an empty Unreleased keeps every release check', () => {
    const text = operatorText(CHANGELOG_FILE)
    const published = text.replace(/^## Unreleased$/m, '## Unreleased\n\n## 1.0.0 (2026-11-08)')
    expect(published).not.toBe(text)
    for (const [element, passage, required] of SHARED_RELEASE_ROWS) {
      expect({ element, problems: docRowProblems(passage, required, published) }).toEqual({ element, problems: [] })
    }
  })

  const deleteInstructions = (text: string) => textUnits(text).filter(unit => unit.includes(LEGACY_DELIVERY_FILE) && DELETE_WORDS.test(unit))
  test('nothing in the changelog tells the reader to delete the old delivery file', () => {
    expect(deleteInstructions(operatorText(CHANGELOG_FILE))).toEqual([])
  })
  test.each(['Delete', 'Remove', 'Erase', 'Discard', 'rm'])('self-check: %s of the old delivery file is caught outside the release entry', action => {
    expect(deleteInstructions(`${operatorText(CHANGELOG_FILE)}\n\n${action} ${code(LEGACY_DELIVERY_FILE)}.`)).toHaveLength(1)
  })

  test.each([RUNBOOK_DOC, 'README.md'])('%s treats the old delivery file only as a reference', file => {
    expect(legacyDeliveryReferenceProblems(operatorText(file))).toEqual([])
  })
  test.each([RUNBOOK_DOC, 'README.md'])('self-check: %s cannot describe the old delivery file as a current store', file => {
    const text = `${operatorText(file)}\n\n${code(LEGACY_DELIVERY_FILE)} is the current delivery store.`
    expect(legacyDeliveryReferenceProblems(text)).toHaveLength(1)
  })
})

// The maintained upgrade is one step from 0.19.5 (ONE_STEP_AGENT_UPGRADE); a 0.19.4 host
// follows the per-Bot Agent Delivery procedure (agentDeliveryRoute). Either way, this release
// reads the earlier applied record unchanged and refuses each Bot for its missing `agent` until
// the operator declares it (release-0195-compat.test.ts proves the load).
const AGENT_UPGRADE_HEADING = '### Upgrading to agent selection'
const AGENT_UPGRADE_ITEMS = [
  ONE_STEP_AGENT_UPGRADE, /restart[^.]*server/i, agentDeliveryRoute(''), /refuses each Bot/i,
  code('"agent": "claude"'), /every Bot/i, code(CONFIG_FILE_NAME), /preview/i,
  /confirm/i, /record/i, /keeps its session and Conversation/i,
  /unchanged identit/i, /compatible Claude/i,
  /saving or restarting alone does not (?:confirm|apply)/i,
  '(reload.md#confirming-a-change)', '(configuration.md#personas-configjson)',
]
// Phase 2's 0.19.5 clause (DOWNGRADE_0195_PARTS) as the facts and order this row needs,
// after the held-Bot precondition and its fix (Task t2.1yd.7f.ob `## Decisions`).
const HELD_BOT_FIX = /\bset its `agent` to `"claude"` or `"codex"` and confirm\b/i
const AGENT_DOWNGRADE_ITEMS = [
  HELD_BOT_PRECONDITION, HELD_BOT_FIX,
  /\bto go back to 0\.19\.5\b/i, /remove every Codex Bot entirely/i,
  /remove `agent` from every remaining Bot/i, /confirm on the running current release/i,
  /verif[^.]*applied[^.]*no longer[^.]*`agent`/i,
  /refuses each Bot on its own/i, /keeps its session and Conversation/i,
  /out of service until the earlier release runs/i,
  /never hand.edit the adopted record/i,
  /before removing `agent`, save the supported current configuration/i,
  /matching authority and operator inputs/i, /exact bytes and file presence/i,
]
// Minimal prose for independent omission/order controls, apart from the shipped wording.
const AGENT_UPGRADE_ROUTES = 'Upgrade from 0.19.5 straight to this release and restart the server. ' +
  'A 0.19.4 host instead follows [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery), which installs this release. '
const AGENT_UPGRADE_EXAMPLE = AGENT_UPGRADE_HEADING + '\n\n' + AGENT_UPGRADE_ROUTES +
  'Either way, it reads the earlier release\'s applied record unchanged and refuses each Bot on its own for its missing `agent`. ' +
  'Add `"agent": "claude"` to every Bot in `config.json` (see [Personas](configuration.md#personas-configjson)). ' +
  'Read the pending preview. Confirm using [Confirming a change](reload.md#confirming-a-change). Verify successful application recorded every declaration. ' +
  'If a Bot is still refused, add its Agent and confirm the change. ' +
  'For unchanged identities and compatible Claude history, restoration keeps its session and Conversation. Saving or restarting alone does not apply an edit.'
const AGENT_DOWNGRADE_EXAMPLE = DOWNGRADE_HEADING + '\n\n1. Drain.\n2. ' +
  'First fix or remove each Bot without a supported `agent`: set its `agent` to `"claude"` or `"codex"` and confirm. ' +
  'Before removing `agent`, save the supported current configuration with matching authority and operator inputs, keeping exact bytes and file presence. ' +
  'To go back to 0.19.5, remove every Codex Bot entirely, remove `agent` from every remaining Bot, confirm on the running current release, ' +
  'and verify the applied configuration no longer holds `agent` before installing 0.19.5. ' +
  'This refuses each Bot on its own, keeps its session and Conversation, and takes it out of service until the earlier release runs. ' +
  'Never hand-edit the adopted record.\n3. Stop and install.\n4. Start fresh.\n'

const AGENT_UPGRADE_ELEMENT = 'the one-step upgrade from 0.19.5 restarts onto this release, a 0.19.4 host links the Agent Delivery procedure, then every Bot is declared and confirmed'
const AGENT_DOWNGRADE_ELEMENT = 'the downgrade to 0.19.5 first fixes or removes each Bot without a supported `agent`, then removes Codex Bots and `agent` and confirms on current'
const AGENT_REUPGRADE_ELEMENT = 'the re-upgrade from 0.19.5 is the linked one-step upgrade, and only 0.19.4 or earlier takes the bridge'
/** The re-upgrade route by starting release (the re-upgrade line, Task t2.1yd.7f.ob `## Decisions`), read with link targets. */
const REUPGRADE_FROM_0195 = /\bfrom 0\.19\.5\b[^.]*\bone-step upgrade\b[^.]*\[Upgrading to agent selection\]\(#upgrading-to-agent-selection\)/i
const REUPGRADE_FROM_0194 = /\bfrom 0\.19\.4 or earlier\b[^.]*\binstall the 0\.19\.4 bridge\b/i

/** Positive content associations only. Negative/preservation predicates use readinessGroup or a direct governed phrase. */
function readinessClause(a: RegExp, b: RegExp): RegExp {
  return new RegExp(`(?:${a.source})[^.;!?]*?(?:${b.source})|(?:${b.source})[^.;!?]*?(?:${a.source})`, 'i')
}

/** A complete noun list under one predicate. Only named members/connectors may occur inside it; order is free. */
function readinessGroup(prefix: RegExp, members: readonly RegExp[], suffix: RegExp): RegExp {
  const member = `(?:${members.map(item => `(?:${item.source})`).join('|')})`
  const separator = '(?:, (?:and |or )?| (?:and|or) |/)'
  const allMembers = members.map(item =>
    `(?=(?:${member}${separator})*(?:${item.source})(?=${separator}|(?:${suffix.source})))`).join('')
  return new RegExp(`(?:${prefix.source})${allMembers}${member}(?:${separator}${member})*(?:${suffix.source})`, 'i')
}

const NO_CHOICE = /\b(?:no choice|without (?:a |any )?choice)\b/i
const GOAL_LOOKUP = /\b(?:provider(?: or goal|\/goal)?|goal) lookup\b/i
const NO_REASON_ECHO = readinessGroup(/\bno raw (?:value|input) or (?:an? )?excerpt reaches /,
  [/Slack/, /(?:the )?server log/], /(?=[,.;!?]|$)/)
const NO_REASON_ECHO_ARCHITECTURE = readinessGroup(/\b(?:without echoing input or an excerpt|never echoes raw values or excerpts) to /,
  [/Slack/, /logs/], /(?=[,.;!?]|$)/)
const NO_PENDING_INPUT = readinessGroup(/\b(?:sends? no|never sends?|does not send) /,
  [/first prompt/, /`allow_pending`/], /(?=[,.;!?]|$)/)
const NO_READ_FALLBACK = readinessGroup(/\b(?:use |uses )?no /,
  [/Light list row/, /cache/, /extra call/], /(?=[.;!?]|$)/)
const NO_LAUNCH_AUTHORITY = readinessGroup(/\bno /,
  [/input/, /abort/, /relaunch/], / authority(?: is (?:added|granted))?(?=[,.;!?]|$)/)
const PRESERVED_REMEDIES = readinessGroup(/\b(?:does not bypass|preserves?|retains?) (?:the )?/,
  [/ownership checks/, /attach suppression/], /(?: below)?(?=[.;!?]|$)/)
const PRESERVED_RECOVERY = readinessGroup(/\b/,
  [/grace\/bound/, /(?:the )?one owned-launch abort/, /human-only remedies/, /attach suppression/, /episode endings/],
  / (?:(?:stay|remain|are) )?(?:unchanged|preserved)\b/)
const NO_AGENT_REASON_LINE = readinessGroup(/\b/,
  [/Claude/, /(?:an? )?unknown Row Agent/], / (?:supplies?|adds?|renders?) (?:none|no line)\b/)
const NO_REASON_OR_CLAUDE_LINE = readinessGroup(/\b/,
  [/(?:(?:an?|the) )?absent reason/, /Claude row/], / (?:adds?|renders?|produces?) no line\b/)

/** Compare the builder's two branches to obtain only the reasonless closing, with no copied runtime quotation. */
function reasonlessRelaunchEnding(): string {
  const key = 'readiness-doc-contract'
  const reasonless = stuckLaunchRelaunchingText(key, DIALOG_READY_TIMEOUT_MS)
  const reasonBearingHead = stuckLaunchRelaunchingText(key, DIALOG_READY_TIMEOUT_MS, {
    agent: CODEX_PROFILE.agent, readiness_unavailable: 'resume_goal',
  }).split('\n')[0]!
  if (!reasonless.startsWith(reasonBearingHead)) throw new Error('relaunch notice branches no longer share their explanation')
  return reasonless.slice(reasonBearingHead.length).trim()
}

const REQUIRED_AD_CAPABILITIES = '### Required agent-director capabilities'
/** Select a capability cell by its fact, keeping Cursor's evidence separate. */
const readinessCapability = (cell: 0 | 1 | 2) => (text: string): string => {
  const rows = firstTable(splitFences(requiredSection(text, REQUIRED_AD_CAPABILITIES, ARCHITECTURE_FILE)).prose).rows
    .filter(([fact]) => /Authoritative prompt-free first-input readiness/.test(fact))
  if (rows.length !== 1) throw new Error('expected one first-input readiness capability row')
  return flat(rows[0]![cell]!)
}
const CODEX_SUPPORT_ROWS: readonly (readonly [string, DocRow])[] = [
  [AGENT_DIRECTOR_DOC, ['current published release supplies Codex readiness', unitOf(AGENT_DIRECTOR_DOC, '# agent-director', 'CSCB requires', true), [
    /The published stable Resume From Release supplies readiness for the Supported Codex Version\./i,
    docLink(AGENT_DIRECTOR_DOC, 'README.md', 'prerequisites'),
    docLink(AGENT_DIRECTOR_DOC, RUNBOOK_DOC, 'upgrading-to-per-bot-agent-delivery'),
  ]]],
  [AGENT_DIRECTOR_DOC, ['published release meets the Resume From feature floor', unitOf(AGENT_DIRECTOR_DOC, '# agent-director', 'Resume From requires'), [
    `Resume From requires feature version ${code(RESUME_FROM_MIN_VERSION)}`,
    /the published stable release meets it\./i,
  ]]],
  ['README.md', ['Codex product support in Prerequisites', unitOf('README.md', '## Prerequisites', '- Codex Bots support', true), [
    CODEX_PRODUCT_SUPPORT, NO_RUNTIME_CODEX_CHECK, /installed and authenticated/i,
    docLink('README.md', BOTS_DOC, 'running-a-codex-persona'),
  ]]],
  [AGENT_DIRECTOR_DOC, ['Codex product support in agent-director introduction', unitOf(AGENT_DIRECTOR_DOC, '# agent-director', 'Codex Bots support', true), [
    CODEX_PRODUCT_SUPPORT, NO_RUNTIME_CODEX_CHECK, /installed and authenticated/i,
    /Codex uses Typed delivery/i, docLink(AGENT_DIRECTOR_DOC, BOTS_DOC, 'running-a-codex-persona'),
  ]]],
  [AGENT_DIRECTOR_DOC, ['AD alone observes readiness after every prompt-free Launch', unitOf(AGENT_DIRECTOR_DOC, '# agent-director', 'For plain spawn,'), [
    /plain spawn, finished-ID reuse \(including an Agent Switch\) and resume without a startup prompt/i,
    /CSCB relies solely on agent-director to report `waiting` after observing readiness/i,
    /Readiness has no Codex version pin/i,
    /missing evidence can leave a row `pending` with or without a Readiness Reason/i,
  ]]],
  [ARCHITECTURE_FILE, ['readiness assessment provenance is distinct from five baseline capabilities', unitOf(ARCHITECTURE_FILE, REQUIRED_AD_CAPABILITIES, 'Before supporting an Agent,'), [
    /establish all six requirements/i,
    `Five assessments retain the **${CODEX_BOTS_FLOOR_VERSION} baseline**`,
    /readiness assessment uses \*\*b\.xdb at `60a1df54`\*\*, not that release.s contract/i,
    /Source\/capability inspection establishes no native acceptance/i,
  ]]],
  [ARCHITECTURE_FILE, ['readiness capability requires prompt-free input and machine-readable exclusions', readinessCapability(0), [
    /Authoritative prompt-free first-input readiness after every Launch, with machine-readable reasons for known monitoring exclusions/i,
  ]]],
  [ARCHITECTURE_FILE, ['Codex readiness evidence belongs to b.xdb and all Launch forms', readinessCapability(1), [
    /\*\*b\.xdb, `60a1df54`:\*\*/,
    /For prompt-free Codex plain spawn, finished-ID reuse \(including an Agent Switch\) and resume/i,
    /AD alone reports `waiting` after observing current-launch readiness/i,
    /Readiness has no Codex version pin/i,
    /known exclusions use optional open-string `readiness_unavailable`/i,
  ]]],
  [ARCHITECTURE_FILE, ['Cursor readiness and exclusion policy remain evidence gaps', readinessCapability(2), [
    /Latest-session load can stay `pending` until a real first prompt/i,
    /readiness after every Launch remains a \*\*gap\*\*/i,
    /machine-readable known-exclusion policy needs explicit Cursor evidence/i,
    /Codex.s reason policy proves nothing for Cursor/i,
  ]]],
  [ARCHITECTURE_FILE, ['current exclusions and absent evidence supply no version diagnosis', unitOf(ARCHITECTURE_FILE, REQUIRED_AD_CAPABILITIES, 'For pending Codex under b.xdb,'), [
    /current exclusions are `executable_unavailable` \(no program resolved\) and `resume_goal`/i,
    /Only retained Launches prepared by older AD can carry legacy `version_unqualified`/i,
    /a Launch prepared under b\.xdb never produces it/i,
    /optional open string can be unknown or absent/i,
    /missing readiness evidence can leave `pending` with or without a reason/i,
    /Absence proves neither readiness nor a version diagnosis/i,
  ]]],
  [ARCHITECTURE_FILE, ['unavailable readiness grants no workaround authority', unitOf(ARCHITECTURE_FILE, REQUIRED_AD_CAPABILITIES, 'Item (k) owns', true), [
    /CSCB adds no bootstrap prompt, `allow_pending`, screen parsing, state call or special grace/i,
    /changes no recovery authority to work around unavailable readiness/i,
  ]]],
  [TROUBLESHOOTING_DOC, ['Codex installation summary uses the supported executable and launcher selection',
    unitOf(TROUBLESHOOTING_DOC, TROUBLESHOOTING_HEADING, '**Installation fails or launches stay pending**', true), [
      /a human checks/i, CODEX_PRODUCT_MINIMUM_TEXT, /launcher-user `PATH` or `\[launch\] codex_path`/i,
      /selected-folder sign-in/i, docLink(TROUBLESHOOTING_DOC, DEBUG_SKILL_FILE, 'codex-executable-and-sign-in'),
    ]]],
]

/** These exclusions concern this capability only, never historical native fixtures. */
function readinessEvidenceProblems(text: string): string[] {
  const section = requiredSection(text, REQUIRED_AD_CAPABILITIES, ARCHITECTURE_FILE)
  const exclusion = unitOf(ARCHITECTURE_FILE, REQUIRED_AD_CAPABILITIES, 'For pending Codex under b.xdb,')(text)
  const evidence = `${readinessCapability(1)(text)} ${exclusion}`
  return [
    ...[...evidence.matchAll(/\bCodex(?: version)?\s+`?\d+\.\d+\.\d+\b/gi)].map(match => `readiness pins ${match[0]}`),
    ...[...section.matchAll(/`version_unqualified`[^.;]*\b(?:precedence|before)\b[^.;]*`resume_goal`/gi)]
      .map(() => 'obsolete version-before-goal precedence'),
  ]
}

const AGENT_DOC_ROWS: readonly (readonly [file: string, row: DocRow])[] = [
  ...CODEX_SUPPORT_ROWS,
  [DEBUG_SKILL_FILE, [
    'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
    sectionOf(DEBUG_SKILL_FILE, LAUNCH_STUCK_SKILL_HEADING),
    [
      CODEX_READINESS_EXECUTABLE_UNAVAILABLE_LINE, CODEX_READINESS_VERSION_UNQUALIFIED_LINE,
      CODEX_READINESS_RESUME_GOAL_LINE, CODEX_READINESS_UNKNOWN_LINE,
      readinessClause(/\bcurrent\b/, /`executable_unavailable`/), readinessClause(/\bcurrent\b/, /`resume_goal`/),
      readinessClause(/`version_unqualified`/, /\blegacy\b/),
      readinessClause(/only a retained Launch/, /older Agent Manager/),
      /prescrib\w* no version|no version is prescribed/i,
      /does not diagnose a missing program|is not a missing-program diagnosis/i,
      /absent reason (?:adds?|renders?|produces?) no line|no line is (?:added|rendered) for an absent reason/i,
      NO_AGENT_REASON_LINE,
      /including an? empty string, (?:produces?|renders?) only the fixed unknown line|empty strings? (?:produce|render)s? only the fixed unknown line/i,
      NO_REASON_ECHO,
      /No trimming or case conversion|neither trimming nor case conversion/i,
      /no input authority|no authority to send input/i,
      /sends no first prompt|never sends a first prompt/i,
      NO_PENDING_INPUT,
      /reads no screen|no screen is read/i, /no Codex-specific timer/i,
    ],
  ]],
  [TROUBLESHOOTING_DOC, [
    'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
    unitOf(TROUBLESHOOTING_DOC, TROUBLESHOOTING_HEADING, '**A persona posts a *Launch stuck* or *Session not starting* notice**', true),
    [
      () => code(codeSpans(CODEX_READINESS_VERSION_UNQUALIFIED_LINE)[0]!),
      () => CODEX_READINESS_VERSION_UNQUALIFIED_LINE.split('. ')[1]!.replace(/\.$/, ''),
      readinessClause(/`version_unqualified`/, /\blegacy\b/), readinessClause(/`version_unqualified`/, /retained Launch/),
      /prescrib\w* no version|no version is prescribed/i,
      () => code(codeSpans(CODEX_READINESS_EXECUTABLE_UNAVAILABLE_LINE)[0]!),
      readinessClause(/`executable_unavailable`/, /\bcurrent\b/),
      readinessClause(/`executable_unavailable`/, /\binstallation\b/),
      readinessClause(/`executable_unavailable`/, /`PATH`/), readinessClause(/`executable_unavailable`/, /`\[launch\] codex_path`/),
      () => code(codeSpans(CODEX_READINESS_RESUME_GOAL_LINE)[0]!),
      readinessClause(/`resume_goal`/, /\bhuman\b/), readinessClause(/`resume_goal`/, /(?:displayed|resume-goal) choice/),
      readinessClause(/`resume_goal`/, /first prompt/), readinessClause(/`resume_goal`/, /Bot.s pane/),
      readinessClause(GOAL_LOOKUP, /(?:may|can) fail/), readinessClause(GOAL_LOOKUP, NO_CHOICE),
      NO_RUNTIME_CODEX_CHECK, readinessClause(/older Codex/, /no version-specific notice/),
      readinessClause(/Launch stuck/, /relaunches automatically|automatic relaunch/),
      /no human action only when reasonless|only (?:its |the )?reasonless (?:form )?(?:needs|requires) no human action/i,
      /checked owner\/session (?:steps|remedies)/i, /attach only if the notice (?:permits|lists|allows)/i,
      /human-only|for a human only/i,
      docLink(TROUBLESHOOTING_DOC, DEBUG_SKILL_FILE, headingSlug(`Symptom: ${LAUNCH_STUCK_SKILL_HEADING.slice('## '.length)}`)),
      docLink(TROUBLESHOOTING_DOC, DEBUG_SKILL_FILE, 'codex-executable-and-sign-in'),
    ],
  ]],
  [DEBUG_SKILL_FILE, ['Readiness Reason: grace, bound and human-only instructions remain unchanged', sectionOf(DEBUG_SKILL_FILE, LAUNCH_STUCK_SKILL_HEADING), [
    `the later of ${DIALOG_READY_TIMEOUT_MS / 60_000} minutes`, code('pending_grace_seconds'),
    `plus ${AD_LAUNCH_BOUND_GRACE_ADDEND_SECONDS} s`,
    /no screen is read|reads no screen/i, /no startup Enter is sent|sends no startup Enter/i,
    /for a human only|remedies are a human.s/i, /never launches over it/i,
    /server (?:made|started) it since its last start/i, /row still (?:shows|reports) (?:the same|that) identity/i,
    /server restart forgets? (?:the )?launches|launches are forgotten (?:on|after) (?:a )?server restart/i,
    /no `send-keys` (?:on|for) this launch (?:was|is) refused as not interactive/i,
    /not already (?:the |a )?relaunch/i, /(?:end|abort) (?:runs |happens |occurs )?once per stuck launch/i,
    () => readinessClause(/no Readiness Reason|reasonless/, new RegExp(escapeRegExp(`"${reasonlessRelaunchEnding()}"`))),
    /(?:With a reason it|a reason-bearing notice) (?:keeps|retains) the (?:automatic )?(?:abort\/relaunch|automatic relaunch) explanation/i,
    PRESERVED_REMEDIES,
  ]]],
  [DEBUG_SKILL_FILE, ['Readiness Reason: missing executable and selected-folder sign-in fixes', text => flat(splitFences(requiredSection(text, '### Codex executable and sign-in', DEBUG_SKILL_FILE)).prose), [
    CODEX_PRODUCT_SUPPORT, /Install a supported release if Codex is absent/i, NO_INFERRED_CODEX_VERSION,
    () => code(codeSpans(CODEX_READINESS_EXECUTABLE_UNAVAILABLE_LINE)[0]!),
    readinessClause(/missing executable|`executable_unavailable`/, /\binstallation\b/),
    readinessClause(/\binstallation\b/, /`PATH`/), code('[launch] codex_path'),
    NO_RUNTIME_CODEX_CHECK, readinessClause(/older Codex/, /no version-specific notice/),
    /legacy reason/i,
    /bot launcher user/i, readinessClause(/explicitly (?:select|set)/, /default folder/),
    /(?:Do not|never) use an unrelated inherited `CODEX_HOME`/i,
    /operator runs this in their own terminal for this persona.s selected Agent Folder/i,
    /`HOME` must be the \*\*bot launcher user.s home\*\*/i,
    /Do not read or show credentials or send them in chat/i,
    docLink(DEBUG_SKILL_FILE, 'README.md', 'prerequisites'),
    docLink(DEBUG_SKILL_FILE, DEBUG_SKILL_FILE, 'persona-config-dir-unresolvable'),
  ]]],
  [DEBUG_SKILL_FILE, ['Readiness Reason: explicit selected and default-folder login commands', text => {
    const { blocks } = splitFences(requiredSection(text, '### Codex executable and sign-in', DEBUG_SKILL_FILE))
    if (blocks.length !== 2 || blocks.some(block => block.info !== 'sh')) throw new Error('expected two sh login examples')
    return flat(blocks.map(block => block.body).join('\n'))
  }, [
    `${CODEX_PROFILE.agentFolder.environmentKey}="<absolute persona Agent Folder>" ${CODEX_PROFILE.signInCommand}`,
    `${CODEX_PROFILE.agentFolder.environmentKey}="$HOME/${CODEX_PROFILE.agentFolder.defaultSubdir}" ${CODEX_PROFILE.signInCommand}`,
  ]]],
  [TROUBLESHOOTING_DOC, ['Readiness Reason: sign-in selects the Bot Agent Folder',
    unitOf(TROUBLESHOOTING_DOC, TROUBLESHOOTING_HEADING, 'For Codex,', true), [
    code(CODEX_PROFILE.signInCommand), code(CODEX_PROFILE.agentFolder.environmentKey), /explicitly set/i, /persona.s folder/i,
    /including the default/i,
    /a human repairs/i, new RegExp(escapeRegExp(CODEX_PRODUCT_MINIMUM_TEXT + ' available to the launcher user through `PATH` or `[launch] codex_path`'), 'i'),
    /runs `codex login` in their terminal/i,
    `<launcher home>/${CODEX_PROFILE.agentFolder.defaultSubdir}`,
    docLink(TROUBLESHOOTING_DOC, DEBUG_SKILL_FILE, 'codex-executable-and-sign-in'),
  ]]],
  [ARCHITECTURE_FILE, ['Adding an Agent item (k) owns Readiness Reason fixes in the profile', text => {
    const section = requiredSection(text, '## Adding an Agent', ARCHITECTURE_FILE)
    const rows = firstTable(section).rows.filter(([fact]) => /\(k\)/.test(fact))
    if (rows.length !== 1) throw new Error('Adding an Agent requires exactly one item (k)')
    return flat(rows[0].join(' '))
  }, [
    'readinessReasonLine', 'src/agent-profiles.ts', /Readiness Reason/i, /fix/i, /unknown/i,
    readinessClause(/post-sweep/, /full `get`/), readinessClause(/observation/, /Running Agent/),
    readinessClause(/Agent Switch/, /pending (?:its )?next Launch/), /after server restart/i,
    /no configured-Agent fallback|never falls back to the configured Agent/i,
    NO_READ_FALLBACK,
    () => code(codeSpans(CODEX_READINESS_EXECUTABLE_UNAVAILABLE_LINE)[0]!),
    readinessClause(/\bcurrent\b/, /`executable_unavailable`/),
    readinessClause(/`executable_unavailable`/, /\binstallation\b/),
    readinessClause(/`executable_unavailable`/, /`PATH`/), readinessClause(/`executable_unavailable`/, /`\[launch\] codex_path`/),
    () => code(codeSpans(CODEX_READINESS_RESUME_GOAL_LINE)[0]!),
    readinessClause(/\bcurrent\b/, /`resume_goal`/),
    readinessClause(/`resume_goal`/, /Bot.s pane/), readinessClause(/`resume_goal`/, /displayed resume-goal choice/),
    readinessClause(/`resume_goal`/, /first prompt/),
    readinessClause(GOAL_LOOKUP, /(?:may|can) fail/), readinessClause(GOAL_LOOKUP, NO_CHOICE),
    readinessClause(/`version_unqualified`/, /\blegacy\b/), readinessClause(/`version_unqualified`/, /retained Launch/),
    () => CODEX_READINESS_VERSION_UNQUALIFIED_LINE.split('. ')[1]!.replace(/\.$/, ''),
    /prescrib\w* no version|no version is prescribed/i,
    NO_REASON_OR_CLAUDE_LINE,
    /including empty, (?:renders?|produces?) only|empty values? (?:render|produce)s? only/i, CODEX_READINESS_UNKNOWN_LINE,
    NO_REASON_ECHO_ARCHITECTURE, NO_RUNTIME_CODEX_CHECK,
    /no normalization|without normalization/i,
    PRESERVED_RECOVERY, NO_LAUNCH_AUTHORITY,
  ]]],
  [CONFIGURATION_DOC, ['required supported declaration and per-persona refusal', sectionOf(CONFIGURATION_DOC, '## Personas (config.json)'), [
    code('agent'), /required/i, code('"claude"'), /supported/i,
    /refus/i, /other (?:Bots|personas)/i,
    '(migration.md#upgrading-to-agent-selection)',
  ]]],
  [RUNBOOK_DOC, [AGENT_UPGRADE_ELEMENT, sectionOf(RUNBOOK_DOC, AGENT_UPGRADE_HEADING), [
    ...AGENT_UPGRADE_ITEMS,
  ]]],
  [RUNBOOK_DOC, [AGENT_DOWNGRADE_ELEMENT, downgradeStep(2), [
    ...AGENT_DOWNGRADE_ITEMS,
  ]]],
  [RUNBOOK_DOC, [AGENT_REUPGRADE_ELEMENT, text => downgradeReupgrade(text, true), [
    REUPGRADE_FROM_0195, REUPGRADE_FROM_0194,
  ]]],
  [RELOAD_DOC, ['unchanged-identity agent edits restore or refuse service with the Conversation kept', text => {
    const table = firstTable(requiredSection(text, '## What a confirmation applies', RELOAD_DOC))
    const rows = table.rows.filter(([change]) => codeSpans(change).includes('agent') && !/switch/i.test(change))
    if (rows.length !== 1) throw new Error(`expected one agent declaration effect row, found ${rows.length}`)
    return flat(rows[0].join(' '))
  }, [/supported/i, /refus/i, /in.place/i, /identity/i, /Conversation/i, /kept/i]]],
  [ARCHITECTURE_FILE, ['required Agent schema preserves refusals and shares record validation', sectionOf(ARCHITECTURE_FILE, '### Persona config'), [
    code('agent'), /required/i, /claude/, /refus/i, /record/i,
  ]]],
  [DEBUG_SKILL_FILE, ['Agent refusal quotes its owner and explains the remedy', sectionOf(DEBUG_SKILL_FILE, '### Persona entries'), [
    missingPersonaAgentReason(), unsupportedPersonaAgentReason(), /case.sensitive/i, /startup/i,
    /never echoed|never echoes|does not echo/i,
  ]]],
  [RELOAD_DOC, ['refused identity changes use ordinary removal and replacement rules', sectionOf(RELOAD_DOC, '## What a confirmation applies'), [
    /refus/i, /identity/i, /remov/i, /destructive/i, /retir/i,
  ]]],
  [ARCHITECTURE_FILE, ['Agent in-place class distinguishes restored and refused service', text => {
    const table = firstTable(requiredSection(text, '#### The change plan', ARCHITECTURE_FILE))
    const row = table.rows.find(([name]) => name === 'Modified in place')
    if (!row) throw new Error('missing modified-in-place class')
    return flat(row.join(' '))
  }, [code('agent'), /supported/i, /refus/i, /bring.up/i, /kept/i]]],
  [ARCHITECTURE_FILE, ['Agent transition metadata reaches the shared serialized controller', sectionOf(ARCHITECTURE_FILE, '### Reload Detection Tick'), [
    code('agentChange'), code('returnFromRefusal'), code('suspendService'), /serializ/i,
  ]]],
  [DEBUG_SKILL_FILE, ['Agent service previews quote their owners with cause and action', sectionOf(DEBUG_SKILL_FILE, '### Pending changes'), [
    `${restoredAgentClause(CLAUDE_PROFILE.agent, CLAUDE_PROFILE.agent)}.`,
    `${REFUSED_AGENT_KEPT_CLAUSE}.`, missingPersonaAgentReason(), unsupportedPersonaAgentReason(),
    /identity/i, /retir/i, /confirm/i, /undo|revert/i,
  ]]],
]

const AGENT_UPGRADE_ORDER = [
  ONE_STEP_AGENT_UPGRADE,
  /restart[^.]*server/i,
  agentDeliveryRoute(''),
  /refuses each Bot/i,
  /add[^.]*"agent"\s*:\s*"claude"[^.]*every Bot/i,
  /read[^.]*preview/i,
  /\b(?:confirm|apply the change)\b/i,
  /verif[^.]*successful[^.]*record/i,
  /still refused[^.]*add[^.]*Agent[^.]*confirm/i,
]
const AGENT_DOWNGRADE_ORDER = [
  HELD_BOT_PRECONDITION,
  /before removing `agent`, save the supported current configuration/i,
  /remove every Codex Bot entirely/i,
  /remove `agent` from every remaining Bot/i, /confirm on the running current release/i,
  /verif[^.]*applied[^.]*no longer[^.]*`agent`/i, /before installing 0\.19\.5/i,
]

describe('required Agent documentation after the one-step upgrade decision', () => {
  // A minimal current note keeps these controls independent of the doc pass, its refusal
  // facts in a continuation paragraph as shipped; the shipped-note check is below.
  const NOTE_ROUTES = 'Upgrade from 0.19.5 straight to this release; a 0.19.4 host follows [Upgrading to per-Bot Agent Delivery]' + AGENT_DELIVERY_RELEASE_LINK + '. '
  const requiredNoteItem = '- Every persona now requires `agent`; exact `"claude"` is supported. ' + NOTE_ROUTES +
    'Then add `"agent": "claude"` to every Bot, read the preview and confirm. [Upgrading to agent selection]' + AGENT_SELECTION_LINK + '.\n\n' +
    '  A missing or unsupported declaration refuses that persona alone while other personas run; its conversation and stored work are kept.\n'
  const requiredNote = () => '# Changelog\n\n## Unreleased\n\n### Breaking changes\n\n' + requiredNoteItem
  const bridgeNote = `${UNPUBLISHED_BRIDGE_RELEASE_HEADING}\n\nThe preparation bridge made \`agent\` optional and accepted only exact \`"claude"\`.\n`
  test('the required note check and the bridge-note absence survive publication', () => {
    const original = requiredNote()
    const published = original.replace('## Unreleased', '## Unreleased\n\n## Published current release')
    for (const doc of [original, published]) {
      expect(releaseCheck(REQUIRED_AGENT_RELEASE_ELEMENT)(doc)).toEqual([])
      expect(releaseCheck(UNPUBLISHED_BRIDGE_RELEASE_ELEMENT)(doc)).toEqual([])
      expect(RELEASE_ENTRY_CHECKS[0][1](doc)).toEqual([])
    }
  })
  test.each([
    ['the Unreleased entry', (doc: string) => doc.replace('### Breaking changes', `${bridgeNote}\n### Breaking changes`)],
    ['a published entry', (doc: string) => `${doc}\n## 0.19.5\n\n${bridgeNote}`],
  ] as const)('sensitivity: an unpublished bridge note in %s is reported while the required note stays valid', (_where, add) => {
    const edited = add(requiredNote())
    expect(edited).not.toBe(requiredNote())
    expect(releaseCheck(UNPUBLISHED_BRIDGE_RELEASE_ELEMENT)(edited).length).toBeGreaterThan(0)
    expect(releaseCheck(REQUIRED_AGENT_RELEASE_ELEMENT)(edited)).toEqual([])
  })
  test('sensitivity: the required note loses each obligation', () => {
    const text = requiredNote()
    for (const item of REQUIRED_AGENT_RELEASE_ITEMS) {
      const edited = withItemCut(text, requiredAgentReleaseEntry, item)
      expect(requiredAgentReleaseEntry(edited)).not.toBe(requiredAgentReleaseEntry(text)) // identity survived the cut
      expect({ item: String(item), rejected: releaseCheck(REQUIRED_AGENT_RELEASE_ELEMENT)(edited).length > 0 })
        .toEqual({ item: String(item), rejected: true })
    }
  })
  test('sensitivity: a missing or repeated required note is reported', () => {
    const text = requiredNote()
    expect(requiredAgentReleaseEntry(text)).toContain('refuses that persona alone') // continuation paragraph read
    for (const edited of [text.replace(requiredNoteItem, ''), `${text}\n\n## Duplicate carrier\n\n### Breaking changes\n\n${requiredNoteItem}`]) {
      expect(edited).not.toBe(text)
      expect(releaseCheck(REQUIRED_AGENT_RELEASE_ELEMENT)(edited).length).toBeGreaterThan(0)
    }
  })
  test('sensitivity: the required note rejects a missing or late route, a wrong value or confirmation order', () => {
    const text = requiredNote()
    for (const edited of [
      withItemCut(text, requiredAgentReleaseEntry, ONE_STEP_AGENT_UPGRADE),
      withItemCut(text, requiredAgentReleaseEntry, agentDeliveryRoute(RUNBOOK_DOC)),
      text.replace(NOTE_ROUTES, '').replace('and confirm. ', `and confirm. ${NOTE_ROUTES}`),
      text.replace('read the preview and confirm', 'confirm and read the preview'),
      text.replace('add `"agent": "claude"` to every Bot', 'add `"agent": "unsupported"` to every Bot'),
    ]) {
      expect(edited).not.toBe(text)
      expect(releaseCheck(REQUIRED_AGENT_RELEASE_ELEMENT)(edited).length).toBeGreaterThan(0)
      expect(releaseCheck(UNPUBLISHED_BRIDGE_RELEASE_ELEMENT)(edited)).toEqual([])
    }
  })
  // The 0.19.4 route decision: each carrier's route pins reject the retired combined
  // route, and the central operator-term audit (`STRAIGHT_FROM_0194` in
  // `FORBIDDEN_OPERATOR_TERMS`) names it by file and line (the setup skill's own route
  // check is in setup-wizard-skill.test.ts).
  test.each([
    ['the required CHANGELOG note', CHANGELOG_FILE, requiredNote(), NOTE_ROUTES, 'Upgrade from 0.19.5 or 0.19.4 straight to this release. ',
      (doc: string) => releaseCheck(REQUIRED_AGENT_RELEASE_ELEMENT)(doc)],
    ['the upgrade procedure', RUNBOOK_DOC, AGENT_UPGRADE_EXAMPLE, AGENT_UPGRADE_ROUTES, 'Upgrade from 0.19.5 or 0.19.4 straight to this release and restart the server. ',
      (doc: string) => [...docRowProblems(sectionOf(RUNBOOK_DOC, AGENT_UPGRADE_HEADING), AGENT_UPGRADE_ITEMS, doc),
        ...orderedTextProblems(sectionOf(RUNBOOK_DOC, AGENT_UPGRADE_HEADING)(doc), AGENT_UPGRADE_ORDER)]],
  ] as const)('sensitivity: %s rejects the retired straight upgrade from 0.19.4', (_carrier, file, text, decided, retired, problems) => {
    expect(problems(text)).toEqual([])
    expect(findTerms(file, text, FORBIDDEN_OPERATOR_TERMS).map(formatHit)).toEqual([])
    const edited = text.replace(decided, retired)
    expect(edited).not.toBe(text)
    expect(problems(edited).length).toBeGreaterThan(0)
    const line = edited.slice(0, edited.indexOf(retired)).split('\n').length
    expect(findTerms(file, edited, FORBIDDEN_OPERATOR_TERMS).map((hit) => `${hit.file}:${hit.line}: ${hit.term}`))
      .toEqual([`${file}:${line}: ${STRAIGHT_FROM_0194[0]}`])
  })
  const cases = AGENT_DOC_ROWS.map(([file, [element, passage, required]]) => [file, element, passage, required] as const)
  test('Codex A/B release obligations survive publishing and an empty new Unreleased', () => {
    const text = operatorText(CHANGELOG_FILE)
    const published = text.replace(/^## Unreleased\b.*$/m, '## Unreleased\n\n## Published support release')
    expect(published).not.toBe(text)
    for (const [element] of CODEX_RELEASE_ROWS) expect(releaseCheck(element)(published)).toEqual([])
  })
  test('readiness has no Codex version pin or obsolete reason precedence', () => {
    expect(readinessEvidenceProblems(operatorText(ARCHITECTURE_FILE))).toEqual([])
  })
  test('readiness audit leaves historical native provenance and unrelated pins legal', () => {
    const text = operatorText(ARCHITECTURE_FILE)
    const edited = `${text}\n## Historical native fixture\n\nCodex 0.166.0 measured this fixture; AD client ${CI_AD_RUNTIME_VERSION}.\n`
    expect(edited).not.toBe(text)
    expect(readinessEvidenceProblems(edited)).toEqual([])
  })
  test.each([
    'Readiness requires Codex 0.166.0.',
    '`version_unqualified` takes precedence over `resume_goal`.',
  ])('readiness sensitivity rejects an added obsolete claim: %s', claim => {
    const text = operatorText(ARCHITECTURE_FILE)
    const edited = text.replace('For pending Codex under b.xdb,', `For pending Codex under b.xdb, ${claim} `)
    expect(edited).not.toBe(text)
    expect(readinessEvidenceProblems(edited).length).toBeGreaterThan(0)
  })

  // Use the real selected paragraph/table, retaining its correct wording only in a fence.
  const proseFenceRows = [...CODEX_SUPPORT_ROWS, ...AGENT_DOC_ROWS.filter(([, [name]]) =>
    name === 'Readiness Reason: missing executable and selected-folder sign-in fixes' ||
    name === 'Readiness Reason: sign-in selects the Bot Agent Folder')]
  const fenceTarget = (file: string, passage: (text: string) => string, text: string): string => {
    if (file === DEBUG_SKILL_FILE) return requiredSection(text, '### Codex executable and sign-in', file)
    const selected = passage(text)
    const raw = text.split(/\n\s*\n/).find(unit => flat(unit).includes(selected) || linkTexts(flat(unit)).includes(selected))
    if (!raw) throw new Error(`no actual paragraph/table for ${file}: ${selected}`)
    return raw
  }
  const fenced = (raw: string): string => `\n~~~~md\n\n${raw}\n\n~~~~\n`
  test.each(proseFenceRows.map(([file, [name, passage, items]]) => [file, name, passage, items] as const))('fenced Codex prose cannot satisfy %s: %s', (file, _name, passage, items) => {
    const text = operatorText(file)
    expect(docRowProblems(passage, items, text)).toEqual([])
    const raw = fenceTarget(file, passage, text)
    const edited = text.replace(raw, () => fenced(raw))
    expect(edited).not.toBe(text)
    expect(docRowProblems(passage, items, edited).length).toBeGreaterThan(0)
  })
  test.each([
    ['README.md', 'Codex product support in Prerequisites', /Codex Bots support/, 'Codex Bots reject'],
    [AGENT_DIRECTOR_DOC, 'AD alone observes readiness after every prompt-free Launch', /For plain spawn,/, 'After a bootstrap prompt,'],
    [ARCHITECTURE_FILE, 'Codex readiness evidence belongs to b.xdb and all Launch forms', /AD alone reports/, 'CSCB alone reports'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: missing executable and selected-folder sign-in fixes', /infers no version failure/, 'infers a version failure'],
  ] as const)('fenced correct policy cannot rescue a live reversal: %s: %s', (file, element, pattern, replacement) => {
    const [, passage, items] = AGENT_DOC_ROWS.find(([name, [title]]) => name === file && title === element)![1]
    const text = operatorText(file)
    expect(docRowProblems(passage, items, text)).toEqual([])
    const raw = fenceTarget(file, passage, text)
    const reversed = raw.replace(pattern, replacement)
    expect(reversed).not.toBe(raw)
    const edited = text.replace(raw, () => `${fenced(raw)}\n${reversed}\n`)
    expect(edited).not.toBe(text)
    expect(docRowProblems(passage, items, edited).length).toBeGreaterThan(0)
  })

  test.each([
    ['README.md', 'Codex product support in Prerequisites', CODEX_SUPPORT_CLAUSE, 'support only a historical Codex build'],
    ['README.md', 'Codex product support in Prerequisites', /no runtime Codex version check/, 'a runtime Codex version check'],
    [AGENT_DIRECTOR_DOC, 'Codex product support in agent-director introduction', CODEX_SUPPORT_CLAUSE, 'support only a historical Codex build'],
    [AGENT_DIRECTOR_DOC, 'Codex product support in agent-director introduction', /no runtime Codex version check/, 'a runtime Codex version check'],
    [AGENT_DIRECTOR_DOC, 'AD alone observes readiness after every prompt-free Launch', /without a startup prompt/, 'with a required startup prompt'],
    [AGENT_DIRECTOR_DOC, 'AD alone observes readiness after every prompt-free Launch', /finished-ID reuse \(including an Agent Switch\)/, 'finished-ID reuse except an Agent Switch'],
    [AGENT_DIRECTOR_DOC, 'AD alone observes readiness after every prompt-free Launch', /solely on agent-director/, 'on CSCB screen parsing and agent-director'],
    [AGENT_DIRECTOR_DOC, 'AD alone observes readiness after every prompt-free Launch', /after observing readiness/, 'before observing readiness'],
    [AGENT_DIRECTOR_DOC, 'AD alone observes readiness after every prompt-free Launch', /no Codex version pin/, 'a fixed Codex version pin'],
    [AGENT_DIRECTOR_DOC, 'AD alone observes readiness after every prompt-free Launch', /with or without a Readiness Reason/, 'only with a Readiness Reason'],
    [ARCHITECTURE_FILE, 'readiness assessment provenance is distinct from five baseline capabilities', /readiness assessment uses \*\*b\.xdb at `60a1df54`\*\*, not that release.s contract/, 'readiness assessment uses that baseline release contract, with b.xdb at `60a1df54` mentioned separately'],
    [ARCHITECTURE_FILE, 'readiness assessment provenance is distinct from five baseline capabilities', /establishes no native acceptance/, 'establishes native acceptance'],
    [ARCHITECTURE_FILE, 'readiness capability requires prompt-free input and machine-readable exclusions', /machine-readable reasons/, 'human-readable reasons'],
    [ARCHITECTURE_FILE, 'Codex readiness evidence belongs to b.xdb and all Launch forms', /and resume/, 'except resume'],
    [ARCHITECTURE_FILE, 'Codex readiness evidence belongs to b.xdb and all Launch forms', /AD alone reports/, 'CSCB reports'],
    [ARCHITECTURE_FILE, 'Cursor readiness and exclusion policy remain evidence gaps', /after every Launch remains a \*\*gap\*\*/, 'after every Launch is guaranteed'],
    [ARCHITECTURE_FILE, 'Cursor readiness and exclusion policy remain evidence gaps', /known-exclusion policy needs explicit Cursor evidence/, 'known-exclusion policy is supplied by Codex evidence'],
    [ARCHITECTURE_FILE, 'current exclusions and absent evidence supply no version diagnosis', /current exclusions are/, 'legacy exclusions are'],
    [ARCHITECTURE_FILE, 'current exclusions and absent evidence supply no version diagnosis', /under b\.xdb never produces it/, 'under b.xdb now produces it'],
    [ARCHITECTURE_FILE, 'current exclusions and absent evidence supply no version diagnosis', /Absence proves neither readiness nor a version diagnosis/, 'Absence proves readiness and a version diagnosis'],
    [ARCHITECTURE_FILE, 'unavailable readiness grants no workaround authority', /adds no bootstrap prompt, `allow_pending`, screen parsing, state call or special grace/, 'adds no bootstrap prompt, but adds `allow_pending`, screen parsing, a state call and special grace'],
    [ARCHITECTURE_FILE, 'unavailable readiness grants no workaround authority', /changes no recovery authority/, 'changes recovery authority'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: missing executable and selected-folder sign-in fixes', /infers no version failure/, 'infers a version failure'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: missing executable and selected-folder sign-in fixes', /operator runs this in their own terminal/, 'Agent automatically runs this in its terminal'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: explicit selected and default-folder login commands', /CODEX_HOME="<absolute persona Agent Folder>" codex login/, 'CODEX_HOME="<unrelated inherited folder>" codex login'],
    [TROUBLESHOOTING_DOC, 'Readiness Reason: sign-in selects the Bot Agent Folder', /runs `codex login` in their terminal/, 'automatically runs `codex login` in the Bot pane'],
    [TROUBLESHOOTING_DOC, 'Readiness Reason: sign-in selects the Bot Agent Folder', /including the default `<launcher home>\/\.codex`/, 'excluding the default `<launcher home>/.codex`'],
  ] as const)('Codex contract reversal: %s: %s: %s', (file, element, pattern, replacement) => {
    const [, passage, items] = AGENT_DOC_ROWS.find(([name, [title]]) => name === file && title === element)![1]
    const text = operatorText(file)
    expect(docRowProblems(passage, items, text)).toEqual([])
    const edited = withPassageReplaced(text, passage, pattern, replacement)
    expect(edited).not.toBe(text)
    expect(docRowProblems(passage, items, edited).length).toBeGreaterThan(0)
    const elsewhere = `${edited}\n# Context outside the maintained passage\n\n${passage(text)}\n`
    expect(docRowProblems(passage, items, elsewhere).length).toBeGreaterThan(0)
  })
  test.each(cases)('%s: %s', (file, element, passage, required) => {
    expect({ element, problems: docRowProblems(passage, required, operatorText(file)) })
      .toEqual({ element, problems: [] })
  })

  test.each(cases)('sensitivity: %s: %s loses each omitted obligation', (file, element, passage, required) => {
    const text = element === AGENT_UPGRADE_ELEMENT ? AGENT_UPGRADE_EXAMPLE
      : element === AGENT_DOWNGRADE_ELEMENT ? AGENT_DOWNGRADE_EXAMPLE : operatorText(file)
    expect(docRowProblems(passage, required, text)).toEqual([])
    for (const item of required.map(resolveItem)) {
      const edited = withItemCut(text, passage, item)
      expect(edited).not.toBe(text)
      expect({ element, item: String(item), rejected: docRowProblems(passage, [item], edited).length > 0 })
        .toEqual({ element, item: String(item), rejected: true })
    }
  })

  test.each([
    [DEBUG_SKILL_FILE, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      readinessClause(/`version_unqualified`/, /\blegacy\b/), /\blegacy\b/i, 'current'],
    [TROUBLESHOOTING_DOC, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      readinessClause(/`version_unqualified`/, /\blegacy\b/), /\blegacy\b/i, 'current'],
    [TROUBLESHOOTING_DOC, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      readinessClause(GOAL_LOOKUP, NO_CHOICE), NO_CHOICE, 'a required visible choice'],
    [TROUBLESHOOTING_DOC, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      NO_RUNTIME_CODEX_CHECK, /\bno\b/i, 'every'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: missing executable and selected-folder sign-in fixes',
      NO_RUNTIME_CODEX_CHECK, /\bno\b/i, 'every'],
    [ARCHITECTURE_FILE, 'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      readinessClause(GOAL_LOOKUP, NO_CHOICE), NO_CHOICE, 'a required visible choice'],
    [ARCHITECTURE_FILE, 'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      NO_RUNTIME_CODEX_CHECK, /\bno\b/i, 'mandatory'],
  ] as const)('sensitivity: %s rejects reversing %s: %s', (file, element, scope, polarity, replacement) => {
    const [, passage, required] = AGENT_DOC_ROWS.find(([name, [title]]) => name === file && title === element)![1]
    const text = operatorText(file)
    expect(docRowProblems(passage, required, text)).toEqual([])
    const edited = text.replace(new RegExp(rawGapSource(scope.source), 'gi'), clause => clause.replace(polarity, replacement))
    expect(edited).not.toBe(text)
    expect(passage(edited)).not.toBe(passage(text))
    expect(docRowProblems(passage, required, edited).length).toBeGreaterThan(0)
  })

  test.each([
    [TROUBLESHOOTING_DOC, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      /Older Codex[^.]*runtime Codex version\./i,
      'CSCB does not check the runtime Codex version, so older Codex may get no version-specific notice.'],
    [ARCHITECTURE_FILE, 'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      /grace\/bound[^.]*stay unchanged/i,
      'human-only remedies, episode endings, grace/bound, attach suppression and the one owned-launch abort remain preserved'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      /The current reasons[^.]*\./i,
      '`resume_goal` and `executable_unavailable` are the current reasons.'],
    [ARCHITECTURE_FILE, 'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      /no input[^.;]*relaunch authority is added/i,
      'no relaunch, input or abort authority is added, but the notice wording can change'],
  ] as const)('positive rewording: %s: %s tolerates reordered policy clauses', (file, element, pattern, replacement) => {
    const [, passage, required] = AGENT_DOC_ROWS.find(([name, [title]]) => name === file && title === element)![1]
    const text = operatorText(file)
    const edited = text.replace(new RegExp(rawGapSource(pattern.source), 'i'), () => replacement)
    expect(edited).not.toBe(text)
    expect(passage(edited)).not.toBe(passage(text))
    expect(docRowProblems(passage, required, edited)).toEqual([])
  })

  test.each(([
    ...['input', 'abort', 'relaunch'].map(authority => [ARCHITECTURE_FILE,
      'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      /no input[^.;]*relaunch authority(?: is added)?/i, `adds no ${authority} authority`, `only ${authority} authority denied`] as const),
    [DEBUG_SKILL_FILE, 'Readiness Reason: grace, bound and human-only instructions remain unchanged',
      /does not bypass[^.;]*attach suppression below/i,
      'preserves the ownership checks but bypasses attach suppression below', 'second remedy bypassed'],
    [ARCHITECTURE_FILE, 'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      /grace\/bound[^.;]*stay unchanged/i,
      'grace/bound unchanged, the one owned-launch abort is removed, human-only remedies, attach suppression and episode endings stay unchanged', 'owned abort removed'],
    [ARCHITECTURE_FILE, 'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      /use no Light list row[^.;]*extra call/i,
      'use no Light list row, but use a cache and an extra call', 'cache and extra call allowed'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      /CSCB sends no first prompt or `allow_pending`/i,
      'CSCB sends no first prompt but uses `allow_pending`', 'allow_pending allowed'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      /no raw value or excerpt reaches Slack or the server log/i,
      'no raw value or excerpt reaches Slack, but it reaches the server log', 'reason reaches server log'],
    [DEBUG_SKILL_FILE, 'Readiness Reason: every profile-owned fix stays in the stuck-launch entry',
      /Claude or an unknown Row Agent supplies none/i,
      'Claude supplies none, but an unknown Row Agent supplies a reason line', 'unknown Agent gains a reason line'],
    [ARCHITECTURE_FILE, 'Adding an Agent item (k) owns Readiness Reason fixes in the profile',
      /An absent reason or Claude row adds no line/i,
      'An absent reason adds no line, but a Claude row adds a line', 'Claude gains a reason line'],
  ] as const).map(([file, element, pattern, replacement, label]) => ({ file, element, pattern, replacement, label })))(
    'policy predicate counterexample: $label', ({ file, element, pattern, replacement }) => {
    const [, passage, required] = AGENT_DOC_ROWS.find(([name, [title]]) => name === file && title === element)![1]
    const text = operatorText(file)
    expect(docRowProblems(passage, required, text)).toEqual([])
    const edited = text.replace(new RegExp(rawGapSource(pattern.source), 'i'), () => replacement)
    expect(edited).not.toBe(text)
    expect(passage(edited)).not.toBe(passage(text))
    expect(docRowProblems(passage, required, edited).length).toBeGreaterThan(0)
  })

  test('the source-derived reasonless check rejects an obsolete reasonless ending in memory', () => {
    const [, passage, required] = AGENT_DOC_ROWS.find(([, [title]]) => title === 'Readiness Reason: grace, bound and human-only instructions remain unchanged')![1]
    const text = operatorText(DEBUG_SKILL_FILE)
    expect(docRowProblems(passage, required, text)).toEqual([])
    const quotedEnding = `"${reasonlessRelaunchEnding()}"`
    const edited = text.replace(rawLiteral(quotedEnding), () => '"Obsolete closing for this probe."')
    expect(passage(edited)).not.toBe(passage(text))
    const sourceRule = required.find(item => typeof item === 'function')!
    expect(docRowProblems(passage, required, edited)).toContain(`lacks ${String(resolveItem(sourceRule))}`)
  })

  test('the shipped required note links the maintained procedure and survives publishing, with no bridge note', () => {
    const text = operatorText(CHANGELOG_FILE)
    const published = text.replace(/^## Unreleased\b.*$/m, '## Unreleased\n\n## 1.0.0 (2026-11-22)')
    expect(published).not.toBe(text)
    for (const doc of [text, published]) {
      expect(requiredAgentReleaseEntry(doc)).toContain(AGENT_SELECTION_LINK)
      expect(releaseCheck(REQUIRED_AGENT_RELEASE_ELEMENT)(doc)).toEqual([])
      expect(releaseCheck(UNPUBLISHED_BRIDGE_RELEASE_ELEMENT)(doc)).toEqual([])
      expect(RELEASE_ENTRY_CHECKS[0][1](doc)).toEqual([])
    }
  })

  test('the upgrade orders the one-step upgrade AND restart, the 0.19.4 route, the refusal, then declaration, confirmation and refused recovery', () => {
    const section = sectionOf(RUNBOOK_DOC, AGENT_UPGRADE_HEADING)(operatorText(RUNBOOK_DOC))
    expect(orderedTextProblems(section, AGENT_UPGRADE_ORDER)).toEqual([])
    expect(section).not.toMatch(/on this running bridge|onto the next release/i)
  })

  // The maintained downgrade and its CHANGELOG 0.12.0 copy (read as RUNBOOK_DOC writes it).
  const carrierText = (file: string) => file === CHANGELOG_FILE ? asReadmeText(operatorText(file)) : operatorText(file)
  const agentRow = (element: string) => AGENT_DOC_ROWS.find(([, [name]]) => name === element)![1]

  test.each([RUNBOOK_DOC, CHANGELOG_FILE])('%s: the downgrade to 0.19.5 fixes or removes each held Bot before the snapshot and the edits, and rejects that precondition missing or later', file => {
    const text = carrierText(file), [, passage, required] = agentRow(AGENT_DOWNGRADE_ELEMENT)
    expect(docRowProblems(passage, required, text)).toEqual([])
    expect(orderedTextProblems(downgradeStep(2)(text), AGENT_DOWNGRADE_ORDER)).toEqual([])
    // Move phase 2's precondition paragraph whole, so every word stays in phase 2.
    const body = requiredSection(text, DOWNGRADE_HEADING, file), paragraphs = body.split('\n\n')
    const held = paragraphs.filter(p => HELD_BOT_PRECONDITION.test(flat(p)))
    expect(held).toHaveLength(1)
    const rest = paragraphs.filter(p => p !== held[0])
    const after = (pattern: RegExp) => {
      const i = rest.findIndex(p => pattern.test(flat(p)))
      expect(i).toBeGreaterThan(-1)
      return [...rest.slice(0, i + 1), held[0], ...rest.slice(i + 1)]
    }
    const mutations = {
      missing: rest,
      'after the snapshot': after(/\bbefore removing `agent`, save the supported current configuration\b/i),
      'after the 0.19.5 edits': after(/\bverify the applied configuration no longer holds `agent`/i),
    }
    for (const [mode, edited] of Object.entries(mutations)) {
      const doc = text.replace(body, () => edited.join('\n\n'))
      expect(doc).not.toBe(text)
      const row = docRowProblems(passage, required, doc)
      const misordered = orderedTextProblems(downgradeStep(2)(doc), AGENT_DOWNGRADE_ORDER).length > 0
      if (mode === 'missing') expect(row).toContain(`lacks ${String(HELD_BOT_PRECONDITION)}`)
      else expect({ mode, row, misordered }).toEqual({ mode, row: [], misordered: true })
    }
  })

  test.each([RUNBOOK_DOC, CHANGELOG_FILE])('%s: the re-upgrade from 0.19.5 is the linked one-step upgrade, and rejects it sent to the Agent Delivery procedure or a bridge widened to 0.19.5', file => {
    const text = carrierText(file), [, passage, required] = agentRow(AGENT_REUPGRADE_ELEMENT)
    expect(docRowProblems(passage, required, text)).toEqual([])
    const oneStep = passage(text).match(REUPGRADE_FROM_0195)![0], bridge = passage(text).match(REUPGRADE_FROM_0194)![0]
    for (const [found, edited] of [
      [oneStep, oneStep.replace('[Upgrading to agent selection](#upgrading-to-agent-selection)', '[Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery)')],
      [bridge, bridge.replace(/\b0\.19\.4 or earlier\b/i, '0.19.5 or earlier')],
    ]) {
      const doc = text.replace(rawLiteral(found), () => edited)
      expect(edited).not.toBe(found)
      expect(doc).not.toBe(text)
      expect(docRowProblems(passage, required, doc).length).toBeGreaterThan(0)
    }
  })

  test('downgrade step reader rejects a phase-2 continuation fact omitted or moved into phase 3', () => {
    const text = operatorText(RUNBOOK_DOC)
    const row = AGENT_DOC_ROWS.find(([, [element]]) => element === AGENT_DOWNGRADE_ELEMENT)![1]
    const [, passage, required] = row
    const fact = 'confirm on the running current release'
    expect(docRowProblems(passage, required, text)).toEqual([])
    expect(orderedTextProblems(downgradeStep(2)(text), AGENT_DOWNGRADE_ORDER)).toEqual([])
    const body = requiredSection(text, DOWNGRADE_HEADING, RUNBOOK_DOC)
    const omitted = body.replace(rawLiteral(fact), '')
    expect(omitted).not.toBe(body)
    const moved = omitted.replace(/\n3\. /, '\n3. ' + fact + '. ')
    expect(downgradeStep(3)(text.replace(body, moved))).toContain(fact)
    for (const edited of [omitted, moved]) {
      const doc = text.replace(body, edited)
      expect(downgradeStep(2)(doc)).not.toContain(fact)
      expect(docRowProblems(passage, required, doc)).toContain('lacks /confirm on the running current release/i')
      expect(orderedTextProblems(downgradeStep(2)(doc), AGENT_DOWNGRADE_ORDER))
        .toContain('missing or out of order: /confirm on the running current release/i')
    }
  })

  test.each([
    ['upgrade', AGENT_UPGRADE_EXAMPLE, AGENT_UPGRADE_ORDER],
    ['downgrade', AGENT_DOWNGRADE_EXAMPLE, AGENT_DOWNGRADE_ORDER],
  ] as const)('sensitivity: %s rejects every omitted action and each adjacent reversal', (_label, example, order) => {
    const text = flat(example)
    expect(orderedTextProblems(text, order)).toEqual([])
    for (const [i, item] of order.entries()) {
      const action = text.match(item)![0]
      expect(orderedTextProblems(text.replace(action, ''), order).length).toBeGreaterThan(0)
      if (i === order.length - 1) continue
      const next = text.match(order[i + 1])![0]
      const swapped = text.replace(action, 'SWAP_ACTION').replace(next, action).replace('SWAP_ACTION', next)
      expect(orderedTextProblems(swapped, order).length).toBeGreaterThan(0)
    }
  })
})

// Required-key docs retain the bridge preparation and completed migration path.
// Existing key tables, example loaders and term scans stay intact.
const COMPLETE_EXAMPLE_FILES = ['README.md', CONFIGURATION_DOC, CHANNEL_MODES_DOC,
  ...readdirSync(join(import.meta.dir, '..', 'testplans')).filter(name => name.endsWith('.md')).map(name => `testplans/${name}`)]
test.each(COMPLETE_EXAMPLE_FILES)('%s complete JSON examples declare supported Bots', file => {
  const root = mkdtempSync(join(tmpdir(), 'required-delivery-examples-'))
  try {
    for (const block of splitFences(readRepoFile(file)).blocks.filter(b => b.info === 'json')) {
      let raw: { personas?: Array<Record<string, unknown>> }
      try { raw = JSON.parse(block.body) } catch { continue } // Non-executable excerpts remain prose.
      if (!Array.isArray(raw.personas) || !raw.personas.every(p => typeof p.name === 'string' && typeof p.credentials_file === 'string' && typeof p.working_directory === 'string')) continue
      const config = parsePersonaConfigBytes(block.body, file, root, { home: root })
      expect(raw.personas.map(p => Object.hasOwn(p, 'agent_delivery'))).toEqual(raw.personas.map(p => p.agent === CLAUDE_PROFILE.agent))
      expect(raw.personas.filter(p => p.agent === CODEX_PROFILE.agent).map(p => Object.hasOwn(p, 'busy_send_timing'))).toEqual(raw.personas.filter(p => p.agent === CODEX_PROFILE.agent).map(() => false))
      expect(config.personas.every(isSupportedPersona)).toBe(true)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

/** Whole numbered current-install step, including fenced commands and continued paragraphs. */
const agentDeliveryUpgradeStep = (n: number) => (text: string): string => {
  const steps = requiredSection(text, AGENT_DELIVERY_UPGRADE_HEADING, RUNBOOK_DOC).split(/\n(?=\d+\. )/).filter(p => /^\d+\. /.test(p))
  if (!steps[n - 1]?.startsWith(`${n}. `)) throw new Error(`current install has no step ${n} in place`)
  return flat(steps[n - 1])
}

const AGENT_DELIVERY_STOP = code(`claude-slack-channel-bots ${CLI_COMMAND_STOP_BOTS}`)
const AGENT_DELIVERY_STOP_ROWS: readonly DocRow[] = [
  ['bridge installation checks shutdown using the older still-installed release', agentDeliveryUpgradeStep(1), [
    ci('Existing Bots'), ci("use the still-installed compatible release's"),
    AGENT_DELIVERY_STOP, ci('checking success'), ci('Install with `bun install -g claude-slack-channel-bots@0.19.4`'),
  ]],
  ['joint installation checks shutdown using the still-installed bridge after confirmation', agentDeliveryUpgradeStep(3), [
    ci('disable existing autostart'), ci("use the still-installed bridge's"),
    AGENT_DELIVERY_STOP, ci('check success'), ci('bash <absolute path to staged AD install.sh>'), ci('bun install -g claude-slack-channel-bots@<exact current version recorded in step 1>'),
  ]],
]

const WIZARD_STATE_DIRECTORY_HEADING = /^### .*\bState directory and config\.json$/
const WIZARD_SERVER_STATE_HEADING = /^### .*\bDetect the server state$/
const WIZARD_AGENT_DELIVERY_HEADING = /^#### .*\bAgent Delivery$/

const AGENT_DELIVERY_DOC_ROWS: readonly (readonly [file: string, row: DocRow])[] = [
  ...AGENT_DELIVERY_STOP_ROWS.map(row => [RUNBOOK_DOC, row] as const),
  [CONFIGURATION_DOC, ['delivery field row refers Typed and removal edits to paired timing guidance', tableRowOf('### Persona fields', code('agent_delivery')), [
    /Typed.{0,32}remov\w*.{0,24}declaration/i, /remov\w*.{0,16}timing/i, DOC_SAME_EDIT, /see below/i,
  ]]],
  [CONFIGURATION_DOC, ['timing field row refers Typed and removal edits to paired timing guidance', tableRowOf('### Persona fields', code('busy_send_timing')), [
    /Only with `agent_delivery: "busy_send"`/i, /Remove.{0,24}Typed switch/i, /Typed switch.{0,24}delivery removal/i, /see below/i,
  ]]],
  [CONFIGURATION_DOC, ['timing guidance pairs config-only edits before confirmation and qualifies Bot refusal', text => {
    const units = textUnits(requiredSection(text, '### Persona fields', CONFIGURATION_DOC)).filter(unit => /^For a Busy Send bot,/i.test(unit))
    if (units.length !== 1) throw new Error('expected one Busy Send timing guidance paragraph')
    return flat(units[0])
  }, [
    /Change only `config\.json`/i,
    /Typed.{0,32}remov\w*.{0,24}`agent_delivery`/i, /remov\w*.{0,24}`busy_send_timing`/i, DOC_SAME_EDIT, DOC_BEFORE_PREVIEW,
    /whole file.{0,24}valid.{0,32}missing delivery.{0,24}refuses only that Bot/i,
    /next Launch.{0,24}fresh start or resume/i, /keeping.{0,16}Conversation/i,
    '(reload.md#what-a-confirmation-applies)',
  ]]],
  [RELOAD_DOC, ['timing effect row points paired edits to the configuration reference', tableRowOf('## What a confirmation applies', code('busy_send_timing')), [
    /Busy Send only/i, /Typed.{0,32}remov\w*.{0,24}delivery/i, /requires/i,
    '(configuration.md#persona-fields)', DOC_BEFORE_PREVIEW,
    /next fresh start or resume[^.]*keeps its Conversation/i,
  ]]],
  [WIZARD_FILE, ['inventory Typed repair removes timing in the same config edit', sectionOf(WIZARD_FILE, WIZARD_STATE_DIRECTORY_HEADING), [
    /Typed.{0,32}remov\w*.{0,24}`busy_send_timing`/is, /`config\.json`(?:\s+[\w-]+){0,2}\s+edit\b/i, DOC_SAME_EDIT, DOC_BEFORE_PREVIEW,
    '(../../docs/configuration.md#persona-fields)',
  ]]],
  [WIZARD_FILE, ['current Typed repair removes timing before confirmation', sectionOf(WIZARD_FILE, WIZARD_SERVER_STATE_HEADING), [
    /write only `config\.json`/i, /Typed repair.{0,32}remov\w*.{0,24}`busy_send_timing`/is, DOC_SAME_EDIT, DOC_BEFORE_PREVIEW,
  ]]],
  [WIZARD_FILE, ['delivery choice pairs Typed or deliberate removal with timing removal', sectionOf(WIZARD_FILE, WIZARD_AGENT_DELIVERY_HEADING), [
    /Typed.{0,32}remov\w*.{0,32}delivery declaration/i, /remov\w*.{0,24}`busy_send_timing`/i, /config-only edit/i, DOC_SAME_EDIT, DOC_BEFORE_PREVIEW,
    '(../../docs/configuration.md#persona-fields)',
  ]]],
  [DEBUG_SKILL_FILE, ['same-identity guidance pairs timing removal before confirmation', text => {
    const units = textUnits(requiredSection(text, '## A persona was added or removed by a confirmed change', DEBUG_SKILL_FILE))
      .filter(unit => unit.startsWith('**Same-identity refusal and restoration.**'))
    if (units.length !== 1) throw new Error('expected one same-identity refusal paragraph')
    return flat(units[0])
  }, [
    DOC_BEFORE_PREVIEW, /Typed.{0,40}invalidating `agent_delivery`/i, /Typed.{0,24}(?:removing|removal)/i, /remov\w*.{0,24}`busy_send_timing`/i, /`config\.json`(?:\s+[\w-]+){0,2}\s+edit\b/i, DOC_SAME_EDIT,
    '(../../docs/configuration.md#persona-fields)', /otherwise the whole file is invalid/i,
  ]]],
  [DEBUG_SKILL_FILE, ['same-identity restoration retains the Typed paired-removal qualification', text => {
    const units = textUnits(requiredSection(text, '## A persona was added or removed by a confirmed change', DEBUG_SKILL_FILE))
      .filter(unit => unit.startsWith('Add `"agent_delivery": "typed"`'))
    if (units.length !== 1) throw new Error('expected one same-identity restoration paragraph')
    return flat(units[0])
  }, [/in `config\.json`/i, /paired timing removal.{0,24}Typed/i]]],
  [CONFIGURATION_DOC, ['required declaration, accepted values and per-Bot refusal', sectionOf(CONFIGURATION_DOC, '## Personas (config.json)'), [
    code('agent_delivery'), ...AGENT_DELIVERY_VALUES.map(value => code(JSON.stringify(value))),
    /required/i, /missing|omit/i, /refus/i, /other Bots|other personas|healthy/i,
    '(migration.md#upgrading-to-per-bot-agent-delivery)',
  ]]],
  [RUNBOOK_DOC, ['bridge preparation and coordinated upgrade keep Conversations and restore only the refused Bot', sectionOf(RUNBOOK_DOC, AGENT_DELIVERY_UPGRADE_HEADING), [
    /Install the 0\.19\.4 bridge first/i,
    code(`"agent_delivery": "${AGENT_DELIVERY_VALUES[0]}"`), /every Claude Bot/i,
    code(CONFIG_FILE_NAME), /read[^.]*preview/i, /confirm/i, /before[^.]*upgrad/i,
    /This delivery-only confirmation keeps the bridge's Bot\/session\/Conversation unchanged/i,
    /verify `reload-applied` and every chosen value in `config\.json\.last-applied`/i,
    ci('Install this CSCB release and the agent-director version in [README Prerequisites](../README.md#prerequisites) together in one coordinated install step'),
    /Start and verify the Bots return with their Conversations/i,
    /A missing choice refuses only that Bot/i,
    /add its own choice, read\/confirm the preview/i,
    /every expected Bot's applied choice and actual service/i,
    /comparing eligible existing Bots' `session_id`\/Conversation with the saved pre-upgrade record for the classified host \(the bridge record only after bridge preparation\)/i,
    '(configuration.md#personas-configjson)', '(agent-director.md#sizing-the-agent-director-call-timeout)',
    '(../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused)',
    '(reload.md#what-a-confirmation-applies)',
    /saving or restarting confirms nothing/i,
    '(reload.md#confirming-a-change)',
  ]]],
  [RUNBOOK_DOC, ['downgrade distinguishes earlier loader limits before joint rollback', sectionOf(RUNBOOK_DOC, DOWNGRADE_HEADING), [
    /0\.19\.2 and earlier/i, /refuse[^.]*configuration[^.]*record/i,
    /containing `agent_delivery`/i, /0\.19\.4 bridge already rejects `busy_send_timing`/i,
    AGENT_DELIVERY_JOINT_ROLLBACK,
  ]]],
  [RELOAD_DOC, ['agent_delivery distinguishes restoration, refusal and valid-to-valid next-Launch changes with its Conversation kept', text => {
    const table = firstTable(requiredSection(text, '## What a confirmation applies', RELOAD_DOC))
    const rows = table.rows.filter(([change]) => codeSpans(change).includes('agent_delivery'))
    if (rows.length !== 1) throw new Error(`expected one agent_delivery effect row, found ${rows.length}`)
    return flat(rows[0].join(' '))
  }, [
    /Typed.{0,32}remov\w*.{0,24}delivery/i, /remov\w*.{0,24}`busy_send_timing`/i, /`config\.json`(?:\s+[\w-]+){0,2}\s+edit\b/i, DOC_SAME_EDIT, DOC_BEFORE_PREVIEW,
    /once the whole file is valid/i,
    /refus/i, /brought up|bring.up/i, /confirm/i, /valid.to.valid/i, /next Launch/i, code('claude-slack-channel-bots clean_restart <bot>'), /Conversation(?: is)? kept/i,
  ]]],
  [RELOAD_DOC, ['preview shows refusals and the valid-to-valid next-Launch effect', sectionOf(RELOAD_DOC, '## Reading the preview'), [
    code('agent_delivery'), agentDeliveryChangeClause('busy_send', 'typed', "'helpdesk'"), /valid.to.valid/i,
    /refus/i, /no effective change/i, /all.refused/i, /INVALID/,
    /Conversation(?: is)? kept/i, /retir/i,
    '(../skills/debug-slack-channel-bots/SKILL.md#pending-changes)',
  ]]],
  [ARCHITECTURE_FILE, ['required schema preserves refused entries in the record', sectionOf(ARCHITECTURE_FILE, '### Persona config'), [
    code('agent_delivery'), /required/i, /refus/i, ...AGENT_DELIVERY_VALUES.map(value => code(JSON.stringify(value))),
    /absence|absent|omitted/i, /record/i,
  ]]],
  [ARCHITECTURE_FILE, ['normalized service transitions remain in place while valid-to-valid edits are next-Launch only', sectionOf(ARCHITECTURE_FILE, '#### The change plan'), [
    code('agent_delivery'), /in.place/i, /valid.to.valid/i, /next.launch/i, code('NextLaunchPersonaChange.agentDelivery'), /validated/i,
    /refus/i, /bring.up|brought up/i, /same[^.]*no effective change/i,
    /informational/i, /retir/i,
  ]]],
  [DEBUG_SKILL_FILE, ['per-Bot refusal quotes both safe reasons and explains the remedy', sectionOf(DEBUG_SKILL_FILE, '### Persona entries'), [
    buildAgentDeliveryMissingReason(), buildAgentDeliveryInvalidReason(), /case.sensitive/i, /startup/i,
    PERSONA_AGENT_REFUSED, /never echoed|never echoes|does not echo/i, /refus/i,
    /Typed.{0,24}remove timing/i, /config-only edit/i, DOC_SAME_EDIT,
    '(../../docs/configuration.md#persona-fields)',
  ]]],
  [DEBUG_SKILL_FILE, ['refusal and restoration previews quote their owners alongside the next-Launch delivery clause', sectionOf(DEBUG_SKILL_FILE, '### Pending changes'), [
    `${agentDeliveryChangeClause('<before>', '<after>', "'<name>'")}.`, /valid.to.valid/i, /confirm/i, /undo|revert/i,
    recoveryClauses.restoredAgentDeliveryClause('<value>'),
    recoveryClauses.REFUSED_AGENT_CLAUSE, recoveryClauses.REFUSED_AGENT_KEPT_CLAUSE,
    /no effective change/i, /retir/i,
  ]]],
]

const AGENT_DELIVERY_PREPARE_ORDER = [
  /Install the 0\.19\.4 bridge first/i,
  /ask for each Bot's[^.]*"agent_delivery"\s*:\s*"typed"/i,
  /read[^.]*preview/i,
  /\bconfirm\b/i,
  /verify `reload-applied`/i,
  ci('Install this CSCB release and the agent-director version in [README Prerequisites](../README.md#prerequisites) together in one coordinated install step'),
  /Start and verify the Bots return with their Conversations/i,
]

describe('required Agent Delivery and retained bridge documentation', () => {
  test.each(['missing', 'ambiguous'] as const)('phase 2 agent_delivery removal extraction refuses %s instructions', mode => {
    const text = operatorText(RUNBOOK_DOC), instruction = downgradeRemovalInstruction(text)
    const edited = text.replace(rawLiteral(instruction), mode === 'missing' ? '' : `${instruction} ${instruction}`)
    expect(edited).not.toBe(text)
    expect(() => downgradeRemovalInstruction(edited)).toThrow('expected one phase 2 persona-removal instruction for agent_delivery')
  })

  /** A model phase 2 holding the 0.19.5 clause, its pointer and the older targets' removal, one sentence per paragraph, to check the extractors without the shipped wording. */
  const MODEL_0195_PHASE_2 = [
    '2. **Disable resume on the current release:** set `resume_enabled` to `false` and confirm.',
    'To go back to 0.19.5, the release before this one, make these edits to `config.json` in one change.',
    'Stop and remove every Codex Bot entirely, its whole entry.',
    'Remove `agent` from every remaining Bot.',
    'Remove `queued_ack_reaction`, `ack_reaction`, `append_system_prompt_file`, `system_prompt_mode` and `codex_home` from every remaining Bot that sets them, keeping the top-level settings.',
    'Nothing else changes: 0.19.5 accepts `agent_delivery` and `busy_send_timing`.',
    'Read the pending preview, confirm on the running current release, and verify the applied configuration no longer holds `agent`, a Codex Bot or any of those keys before installing 0.19.5.',
    'To go back to 0.19.4 or earlier, make the 0.19.5 edits, then also the removal below.',
    'Remove `busy_send_timing` together with `agent_delivery` from every Bot in the same `config.json` edit; read the pending preview and confirm.',
  ]
  const modelDowngrade = (sentences: readonly string[]) => `${DOWNGRADE_HEADING}\n\n1. **Stop sending:** wait.\n${sentences.join('\n\n   ')}\n3. **Stop:** stop.\n`

  test('self-check: the 0.19.5 clause and delivery/timing extractors read a model phase 2 sentence by sentence', () => {
    const clause = downgradeTo0195Clause(modelDowngrade(MODEL_0195_PHASE_2))
    expect(clause.keys).toEqual(['queued_ack_reaction', 'ack_reaction', 'append_system_prompt_file', 'system_prompt_mode', 'codex_home'])
    expect(Object.keys(DOWNGRADE_0195_PARTS).map(part => MODEL_0195_PHASE_2.indexOf(clause[part as DowngradeTo0195Part]))).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(downgradeRemovalInstruction(modelDowngrade(MODEL_0195_PHASE_2))).toBe('Remove `busy_send_timing` together with `agent_delivery` from every Bot in the same `config.json` edit;')
  })

  test.each((Object.keys(DOWNGRADE_0195_PARTS) as DowngradeTo0195Part[]).flatMap(part => (['missing', 'repeated'] as const).map(mode => ({ part, mode }))))('phase 2 0.19.5 clause extraction refuses a $mode $part sentence', ({ part, mode }) => {
    const [what, pattern] = DOWNGRADE_0195_PARTS[part]
    const matching = MODEL_0195_PHASE_2.filter(sentence => pattern.test(sentence))
    expect(matching).toHaveLength(1)
    const edited = MODEL_0195_PHASE_2.flatMap(sentence => sentence !== matching[0] ? [sentence] : mode === 'missing' ? [] : [sentence, sentence])
    expect(() => downgradeTo0195Clause(modelDowngrade(edited))).toThrow(`expected one phase 2 sentence that ${what}, found ${mode === 'missing' ? 0 : 2}`)
  })

  test.each([RUNBOOK_DOC, CHANGELOG_FILE])('%s keeps both applied absences and restores timing only after current service', file => {
    const original = file === CHANGELOG_FILE ? asReadmeText(operatorText(file)) : operatorText(file)
    const row = R55_DOWNGRADE_ROWS.find(([label]) => label.startsWith('Downgrading: step 2 '))!
    for (const retained of ['agent_delivery', 'busy_send_timing']) {
      const edited = original.replace('no longer holds either key', `no longer holds only \`${retained}\``)
      expect(edited).not.toBe(original)
      expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
    }
    const upgradeRow = R55_DOWNGRADE_ROWS.find(([label]) => label.startsWith('Downgrading: re-upgrade verifies AD'))!
    const restoration = downgradeReupgrade(original).match(/Only after that timing-capable release is serving,[^;]+;/)![0]
    const early = original.replace(restoration, '').replace('On the running bridge,', `${restoration} On the running bridge,`)
    expect(early).not.toBe(original)
    expect(early).toContain(restoration)
    expect(docRowProblems(upgradeRow[1], upgradeRow[2], early).length).toBeGreaterThan(0)

    // Prose additions and wrapping do not change the removal or safety contract.
    const phase2 = original.match(/^2\. \*\*Disable resume[^\n]*$/m)![0]
    const wrapped = original.replace(phase2, phase2.replace(/; /g, ';\n   ').replace('Remove ', 'For this downgrade. Remove '))
    expect(downgradeRemovalInstruction(wrapped)).toBe(downgradeRemovalInstruction(original))
    expect(docRowProblems(row[1], row[2], wrapped)).toEqual([])
    const reworded = wrapped.replace('in the same `config.json` edit', 'together in one `config.json` edit')
      .replace('pending preview', 'pending ordinary preview')
    expect(reworded).not.toBe(wrapped)
    expect(codeSpans(downgradeRemovalInstruction(reworded))).toEqual(codeSpans(downgradeRemovalInstruction(original)))
    expect(docRowProblems(row[1], row[2], reworded)).toEqual([])
  })

  const cases = AGENT_DELIVERY_DOC_ROWS.map(([file, [element, passage, required]]) => [file, element, passage, required] as const)
  test.each([
    ['inventory Typed repair removes timing in the same config edit', WIZARD_STATE_DIRECTORY_HEADING, 3],
    ['current Typed repair removes timing before confirmation', WIZARD_SERVER_STATE_HEADING, 3],
    ['delivery choice pairs Typed or deliberate removal with timing removal', WIZARD_AGENT_DELIVERY_HEADING, 4],
  ] as const)('self-check: %s — renumber passes, title rename fails', (element, heading, level) => {
    const rows = cases.filter(([file, label]) => file === WIZARD_FILE && label === element)
    expect(rows).toHaveLength(1)
    const [, , passage, required] = rows[0]
    const original = operatorText(WIZARD_FILE)
    expect(headings(original).filter(h => heading.test(h.text)).map(h => h.level)).toEqual([level])
    const renumbered = withLineEdited(original, line => heading.test(line), line => line.replace(/\d+/g, '99'))
    expect(renumbered).not.toBe(original)
    expect(docRowProblems(passage, required, renumbered)).toEqual([])
    const renamed = withLineEdited(original, line => heading.test(line), line => `${line} again`)
    expect(renamed).not.toBe(original)
    expect(docRowProblems(passage, required, renamed)).toEqual([`${WIZARD_FILE} has no heading matching ${String(heading)}`])
  })

  test('paired-edit passages accept wording insertions within their obligations', () => {
    const changed: string[] = []
    for (const [file, element, passage, required] of cases.filter(([file]) => file !== RUNBOOK_DOC)) {
      const original = passage(operatorText(file))
      const reworded = original.replace(/\bin (?:the|that) same /g, 'together in one ')
        .replace(/before preview\/confirmation/gi, 'before ordinary preview/confirmation')
      if (reworded === original) continue
      changed.push(element)
      expect({ element, problems: docRowProblems(() => reworded, required, '') }).toEqual({ element, problems: [] })
    }
    expect(changed.length).toBeGreaterThanOrEqual(9)
    const release = agentDeliveryCurrentReleaseEntry(operatorText(CHANGELOG_FILE))
    expect(lacking(release.replace('preview and confirm', 'preview and then confirm'), AGENT_DELIVERY_CURRENT_RELEASE_ITEMS)).toEqual([])
  })

  test.each(cases)('%s: %s (with omission sensitivity)', (file, element, passage, required) => {
    const text = operatorText(file)
    expect({ element, problems: docRowProblems(passage, required, text) }).toEqual({ element, problems: [] })
    for (const item of required.map(resolveItem)) {
      const edited = withItemCut(text, passage, item)
      expect({ element, item: String(item), rejected: docRowProblems(passage, [item], edited).length > 0 })
        .toEqual({ element, item: String(item), rejected: true })
    }
  })

  test('upgrade orders bridge, preparation, applied verification, joint install and return', () => {
    const section = sectionOf(RUNBOOK_DOC, AGENT_DELIVERY_UPGRADE_HEADING)(operatorText(RUNBOOK_DOC))
    expect(orderedTextProblems(section, AGENT_DELIVERY_PREPARE_ORDER)).toEqual([])
    for (const pattern of AGENT_DELIVERY_PREPARE_ORDER.slice(0, -1)) {
      const action = section.match(pattern)!
      expect(action).not.toBeNull()
      const at = action.index!
      const edited = section.slice(0, at) + section.slice(at + action[0].length) + ` ${action[0]}`
      expect(orderedTextProblems(edited, AGENT_DELIVERY_PREPARE_ORDER).length).toBeGreaterThan(0)
    }
  })

  test.each(AGENT_DELIVERY_STOP_ROWS)('%s: stop and success check precede installation (with reorder sensitivity)', (element, passage) => {
    const text = passage(operatorText(RUNBOOK_DOC))
    const order = element.startsWith('bridge installation')
      ? [ci("use the still-installed compatible release's"), ci(AGENT_DELIVERY_STOP), ci('checking success'), ci('bun install -g claude-slack-channel-bots@0.19.4')]
      : [ci("use the still-installed bridge's"), ci(AGENT_DELIVERY_STOP), ci('check success'), ci('bash <absolute path to staged AD install.sh>'), ci('bun install -g claude-slack-channel-bots@<exact current version recorded in step 1>')]
    expect(orderedTextProblems(text, order)).toEqual([])
    for (const pattern of order.slice(0, -1)) {
      const action = text.match(pattern)!
      expect(action).not.toBeNull()
      const at = action.index!
      const edited = text.slice(0, at) + text.slice(at + action[0].length) + ` ${action[0]}`
      expect(orderedTextProblems(edited, order).length).toBeGreaterThan(0)
    }
  })

  test.each([
    ['split installation', (version: string) => `Install this CSCB release first. Then install agent-director ${version}.`],
    ['reversed installation', (version: string) => `Install agent-director ${version} first. Then install this CSCB release.`],
  ])('migration and release reject %s', (_label, replacement) => {
    for (const [file, passage, item] of [
      [RUNBOOK_DOC, sectionOf(RUNBOOK_DOC, AGENT_DELIVERY_UPGRADE_HEADING), AGENT_DELIVERY_PREPARE_ORDER[5]],
      [CHANGELOG_FILE, agentDeliveryCurrentReleaseEntry, AGENT_DELIVERY_JOINT_INSTALL],
    ] as const) {
      const text = operatorText(file)
      const edited = text.replace(item, replacement(file === RUNBOOK_DOC ? CI_AD_RUNTIME_VERSION : AGENT_DELIVERY_FLOOR_VERSION))
      expect(edited).not.toBe(text)
      expect(docRowProblems(passage, [item], edited).length).toBeGreaterThan(0)
    }
  })

  test.each([
    ['bridge context omitted', RUNBOOK_DOC, downgradeStep(2), /Confirm.{0,24}removal.{0,24}bridge.{0,24}only.{0,24}inputs.{0,24}already load/i, 'Confirm removal on the bridge'],
    ['current context omitted', RUNBOOK_DOC, downgradeStep(2), /confirm.{0,32}running.{0,24}timing-capable release/i, 'confirm on the bridge'],
    ['current context omitted from release', CHANGELOG_FILE, agentDeliveryCurrentReleaseEntry, /preview.{0,24}confirm.{0,32}running.{0,24}timing-capable release/i, 'confirm on the bridge'],
    ...[RUNBOOK_DOC, CHANGELOG_FILE].map(file => ['CSCB-only rollback', file, file === RUNBOOK_DOC ? sectionOf(RUNBOOK_DOC, DOWNGRADE_HEADING) : agentDeliveryCurrentReleaseEntry, AGENT_DELIVERY_JOINT_ROLLBACK, 'roll back CSCB alone'] as const),
  ] as const)('migration and release reject %s in %s', (_label, file, passage, item, replacement) => {
    const text = operatorText(file)
    const edited = text.replace(item, replacement)
    expect(edited).not.toBe(text)
    expect(docRowProblems(passage, [item], edited).length).toBeGreaterThan(0)
  })

  test('published bridge and current entries sharing the upgrade link retain independent contracts', () => {
    const text = operatorText(CHANGELOG_FILE)
    const audit = (layout: string) => {
      expect(docRowProblems(agentDeliveryReleaseEntry, AGENT_DELIVERY_RELEASE_ITEMS, layout)).toEqual([])
      expect(docRowProblems(agentDeliveryCurrentReleaseEntry, AGENT_DELIVERY_CURRENT_RELEASE_ITEMS, layout)).toEqual([])
    }
    const layoutsFrom = (source: string) => {
      // Extract real note units from their audited entries. Rebuild controlled
      // layouts from bodies, never insert another heading into source history.
      const entries = headings(source).filter(h => h.level === 2)
        .map(h => requiredSection(source, h.text, CHANGELOG_FILE))
      const note = (entry: (text: string) => string, pattern: RegExp): string => {
        const body = entries.find(body => flat(body) === entry(source))!
        const notes = textUnits(body).filter(unit => pattern.test(unit))
        expect(notes).toHaveLength(1)
        return notes[0]
      }
      const optional = note(agentDeliveryReleaseEntry, /^- Optional per-Bot `agent_delivery`/)
      const downgrade = /remove[^\n]*`agent_delivery`[^\n]*\(docs\/migration\.md#downgrading-to-an-earlier-release\)/i
      const bridgeNotes = [optional, note(agentDeliveryReleaseEntry, downgrade)].join('\n\n')
      const currentNotes = [
        note(agentDeliveryCurrentReleaseEntry, AGENT_DELIVERY_JOINT_INSTALL),
        note(agentDeliveryCurrentReleaseEntry, /^- \*\*Breaking:\*\* every Claude Bot requires/),
        note(agentDeliveryCurrentReleaseEntry, downgrade),
      ].join('\n\n')
      const bridge = `## 0.19.3 (2026-12-06)\n\n${bridgeNotes}\n`
      return {
        combined: `## Unreleased\n\n${currentNotes}\n\n${optional}\n`,
        separate: `## Unreleased\n\n${currentNotes}\n\n${bridge}`,
        published: `## Unreleased\n\n## 0.19.4 (2026-12-07)\n\n${currentNotes}\n\n${bridge}`,
        wrongBridge: `## Unreleased\n\n${currentNotes}\n\n## 0.19.3 (2026-12-06)\n\n${currentNotes}\n`,
      }
    }
    // Audit the untouched file too: normalization must not hide a real defect.
    audit(text)
    const initial = layoutsFrom(text)
    // Re-run the same construction with each modeled source, including sources
    // which already have a bridge heading or an empty first Unreleased.
    for (const source of [text, initial.combined, initial.separate, initial.published]) {
      const { combined, separate, published, wrongBridge } = layoutsFrom(source)
      for (const layout of [combined, separate, published]) audit(layout)
      expect(docRowProblems(agentDeliveryReleaseEntry, AGENT_DELIVERY_RELEASE_ITEMS, wrongBridge).length).toBeGreaterThan(0)
      expect(docRowProblems(agentDeliveryCurrentReleaseEntry, AGENT_DELIVERY_RELEASE_ITEMS, published).length).toBeGreaterThan(0)
      expect(() => agentDeliveryReleaseEntry(`${published}\n## 0.19.3 (duplicate)\n\nMore notes.\n`))
        .toThrow('expected one Agent Delivery bridge release entry, found 2')
    }
  })
})


// Runtime obligations after the bridge. Values and diagnostic names use their
// production exports; the independent literal Template oracle is launch-contract.
const DELIVERY_FAILURE_DOC_NAMES = [errDeliveryMissing(), errDeliveryUnsupported()].map(error => deliveryLaunchFailureNameOf(error)!)
const templateAssociation = (value: (typeof AGENT_DELIVERY_VALUES)[number]): RegExp =>
  new RegExp(`${RegExp.escape(code(AGENT_DELIVERY_TEMPLATE_NAMES[value]))}[^\\n.]*${RegExp.escape(code(value))}`)
const deliveryMeaning = (value: (typeof AGENT_DELIVERY_VALUES)[number]): RegExp =>
  new RegExp(`${RegExp.escape(code(value))}[^\\n.]*${value === 'typed' ? '(?:typ(?:ed|es|ing)[^\\n.]*terminal|terminal[^\\n.]*typ(?:ed|es|ing))' : 'busy send'}`, 'i')
// Keep the relationships within a sentence, rather than letting independent
// names elsewhere in the startup section supply a missing obligation.
const LAUNCH_DELIVERY_SOURCE = /\b(?:every|each|all)(?=[^.]*\bspawn\b)(?=[^.]*\breuse\b)(?=[^.]*\bresume\b)[^.]*\b(?:reads?|selects?|states?|supplies|takes?)\b[^.]*`delivery`[^.]*\bfrom\b(?=[^.]*`agent_delivery`)(?=[^.]*current applied)(?=[^.]*\b(?:Bot|persona)\b)(?=[^.]*\bentry\b)[^.]*/i
const LAUNCH_DELIVERY_AT_CALL = /\breads?[^.]*live applied[^.]*inside (?:the )?client callback|\bat (?:the )?call(?: time)?[^.]*\b(?:reads?|selects?|resolves?)\b[^.]*applied|\b(?:reads?|selects?|resolves?)\b[^.]*applied[^.]*\bat (?:the )?call(?: time)?/i
const LAUNCH_DELIVERY_DOC_ROW: DocRow = ['every launch selects current Claude delivery and Busy Send timing without confirmation defaults',
  text => {
    const section = requiredSection(text, '### Server-Managed Startup (Event 1)', ARCHITECTURE_FILE)
    if (!textUnits(section).some(unit => lacking(unit, [LAUNCH_DELIVERY_SOURCE, LAUNCH_DELIVERY_AT_CALL]).length === 0)) {
      throw new Error('launch delivery must be selected from the current applied Bot entry at call time in the same passage')
    }
    if (/neither Launches nor Templates carry `send_mode`|Launches and Templates omit `send_mode`/i.test(flat(section))) {
      throw new Error('Claude Busy Send launches must supply send_mode; only templates omit it')
    }
    return flat(section)
  }, [
    /Busy Send[^.]*`send_mode`[^.]*`next_step`[^.]*absent[^.]*`steer_turn`[^.]*`after_turn`[^.]*`wait_turn`/i,
    ...['confirmed_delivery', 'confirm_from_transcripts'].map(field => new RegExp(
      `(?:^|[.])(?=[^.]*\\b(?:Launches|calls)\\b)(?=[^.]*\\bTemplates\\b)[^.]*(?:\\bomit\\w*|\\bnever (?:carry|include|send)|\\bneither Launches nor Templates carry)[^.]*${RegExp.escape(code(field))}`, 'i')),
  ]]
const BOOT_TEMPLATE_DOC_ROW: DocRow = ['three boot-only templates fail startup on rejection and are never refreshed by apply',
  text => {
    const startup = requiredSection(text, '### Server-Managed Startup (Event 1)', ARCHITECTURE_FILE)
    const step = startup.match(/^3\. \*\*template install\*\*[^\n]+/m)
    if (!step || /^### Template refresh/m.test(text)) throw new Error('expected boot-only template installation without an apply refresh step')
    const permissions = requiredSection(text, '#### Template and launch permissions', ARCHITECTURE_FILE)
    return flat(step[0] + '\n' + permissions.split(/\n\s*\n/).map(p => p.trim()).find(p => p.startsWith('Boot installs ')))
  }, [
    ...AGENT_DELIVERY_VALUES.map(templateAssociation),
    /`slack-channel-bot-codex` \(Codex, no delivery\)/,
    /after all three installs succeed/i,
    /Any rejection records fatal `ad-template-install`/i,
    /names the failed template and stops startup nonzero before later writes or any Bot launch/i,
    /None carries `agent_args`, memory rules, timing\/defaults or persona environment/i,
    /is never repeated by reload/i,
    /three templates are boot-only; an apply never refreshes them/i,
  ]]
const DELIVERY_FAILURE_DOC_ROWS = ['docs/troubleshooting.md', DEBUG_SKILL_FILE].flatMap(file =>
  DELIVERY_FAILURE_DOC_NAMES.map(name => [file, name, [
    `${name} is a non-transient launch failure with name-only diagnostics`,
    // The debug entry has its own heading; the index has one prose unit per
    // error. Neither may borrow classification/safety from a different entry.
    file === DEBUG_SKILL_FILE ? sectionOf(file, `### ${name}`) : (text: string) => {
      const units = textUnits(text).filter(unit => codeSpans(unit).includes(name))
      if (units.length !== 1) throw new Error(`${file}: expected one ${name} entry, found ${units.length}`)
      return units[0]!
    },
    [/launch failures?/i, /(?:name.only|name and no value|without (?:the )?(?:rejected )?value)/i, /non.transient|not transient/i],
  ] satisfies DocRow] as const))
const RUNTIME_DELIVERY_DOC_ROWS: readonly (readonly [file: string, row: DocRow])[] = [
  [ARCHITECTURE_FILE, ['both named Templates have their own delivery value', sectionOf(ARCHITECTURE_FILE, '### Server-Managed Startup (Event 1)'),
    AGENT_DELIVERY_VALUES.map(templateAssociation)]],
  [ARCHITECTURE_FILE, LAUNCH_DELIVERY_DOC_ROW],
  [ARCHITECTURE_FILE, BOOT_TEMPLATE_DOC_ROW],
  ['docs/bots.md', ['Typed and Busy Send describe how the Bot receives messages', sectionOf('docs/bots.md', '## How a persona receives messages'),
    AGENT_DELIVERY_VALUES.map(deliveryMeaning)]],
  ...DELIVERY_FAILURE_DOC_ROWS.map(([file, , row]) => [file, row] as const),
]

describe('Agent Delivery launch documentation', () => {
  test.each(RUNTIME_DELIVERY_DOC_ROWS.map(([file, [element, passage, required]]) => [file, element, passage, required] as const))('%s: %s', (file, element, passage, required) => {
    expect({ element, problems: docRowProblems(passage, required, operatorText(file)) }).toEqual({ element, problems: [] })
  })

  test.each([...AGENT_DELIVERY_VALUES])('%s Template association rejects omission and the opposite delivery', value => {
    const other = AGENT_DELIVERY_VALUES.find(candidate => candidate !== value)!
    const correct = `${code(AGENT_DELIVERY_TEMPLATE_NAMES[value])} with delivery ${code(value)}`
    expect(lacking(correct, [templateAssociation(value)])).toEqual([])
    expect(lacking(correct.replace(code(value), ''), [templateAssociation(value)])).toHaveLength(1)
    expect(lacking(correct.replace(code(value), code(other)), [templateAssociation(value)])).toHaveLength(1)
  })

  test.each([...AGENT_DELIVERY_VALUES])('%s meaning rejects omission and swapped values', value => {
    const other = AGENT_DELIVERY_VALUES.find(candidate => candidate !== value)!
    const correct = `${code(value)} ${value === 'typed' ? 'types messages into the terminal' : 'uses busy send'}`
    expect(lacking(correct, [deliveryMeaning(value)])).toEqual([])
    expect(lacking(correct.replace(code(value), code(other)), [deliveryMeaning(value)])).toHaveLength(1)
    expect(lacking(code(value), [deliveryMeaning(value)])).toHaveLength(1)
  })

  const launchClauses = [
    'Every actual Claude spawn, reuse and resume states `delivery` from that Bot\'s supported entry\'s `agent_delivery` in the current applied configuration.',
    'The selector reads the live applied-persona lookup inside the client callback, after intervening awaits.',
    'Busy Send also selects `send_mode` (`next_step` or absent → `steer_turn`, `after_turn` → `wait_turn`).',
    'Launches and Templates omit `confirmed_delivery` and `confirm_from_transcripts` Agent Defaults.',
  ]
  const launchText = (clauses: readonly string[]) => `### Server-Managed Startup (Event 1)\n\n${clauses.join(' ')}\n\nVocabulary: ${['delivery', 'agent_delivery', 'send_mode', 'confirmed_delivery', 'confirm_from_transcripts'].map(code).join(', ')}; current applied, call, spawn, resume, reuse.`
  test('launch row accepts call-time selection and rejects each omitted obligation with names retained', () => {
    const [, passage, required] = LAUNCH_DELIVERY_DOC_ROW
    for (const clauses of [launchClauses, [
      'At call time, each resume, spawn and reuse reads `delivery` from the current applied Bot entry\'s `agent_delivery`.',
      launchClauses[2]!,
      'Launches and Templates never carry `confirmed_delivery` or `confirm_from_transcripts`.',
    ]]) expect(docRowProblems(passage, required, launchText(clauses))).toEqual([])
    const omissions = [
      ['current applied selection', launchClauses.slice(1)],
      ['call-time lookup', launchClauses.filter((_, i) => i !== 1)],
      ...['send_mode', 'confirmed_delivery', 'confirm_from_transcripts'].map(field => [
        `omitted ${field}`, launchClauses.map(clause => clause.replace(code(field), 'another field')),
      ] as const),
    ] as const
    for (const [obligation, clauses] of omissions) {
      expect({ obligation, problems: docRowProblems(passage, required, launchText(clauses)).length > 0 }).toEqual({ obligation, problems: true })
    }
    for (const contradiction of [
      'Launches and Templates omit `send_mode`.',
      'Neither Launches nor Templates carry `send_mode`.',
    ]) expect(docRowProblems(passage, required, launchText([...launchClauses, contradiction])).length).toBeGreaterThan(0)
    const unrelatedTiming = `${launchText(launchClauses.filter((_, i) => i !== 1))}\n\nAn unrelated path reads the live applied settings inside the client callback.`
    expect(docRowProblems(passage, required, unrelatedTiming).length).toBeGreaterThan(0)
    expect(docRowProblems(passage, required, launchText(['Current applied `agent_delivery`; `delivery` call, resume, reuse; `send_mode`, `confirmed_delivery`, `confirm_from_transcripts`.'])).length).toBeGreaterThan(0)
  })

  const bootClauses = [
    '3. **template install** — `slack-channel-bot` (Claude, delivery `busy_send`), `slack-channel-bot-typed` (Claude, delivery `typed`), then `slack-channel-bot-codex` (Codex, no delivery).',
    'None carries `agent_args`, memory rules, timing/defaults or persona environment.',
    'The installer returns the first result only after all three installs succeed.',
    'Any rejection records fatal `ad-template-install`, names the failed template and stops startup nonzero before later writes or any Bot launch.',
    'This bootstrap is never repeated by reload.',
  ]
  const bootOnly = 'Boot installs all three. These three templates are boot-only; an apply never refreshes them.'
  const bootText = (clauses: readonly string[], boundary = bootOnly) => `### Server-Managed Startup (Event 1)\n\n${clauses.join(' ')}\n\n#### Template and launch permissions\n\n${boundary}\n\nVocabulary: ${bootClauses.join(' ')} ${bootOnly}`
  test('boot row rejects omitted templates, weakened startup failures and any apply refresh with names retained', () => {
    const [, passage, required] = BOOT_TEMPLATE_DOC_ROW
    expect(docRowProblems(passage, required, bootText(bootClauses))).toEqual([])
    for (const [obligation, from, to] of [
      ['Busy Send template', '`slack-channel-bot`', '`other-template`'],
      ['Typed template', '`slack-channel-bot-typed`', '`other-template`'],
      ['Codex template', '`slack-channel-bot-codex`', '`other-template`'],
      ['Codex delivery omission', 'Codex, no delivery', 'Codex, delivery typed'],
      ['boot field omissions', 'None carries', 'Each carries'],
      ['three successes', 'all three installs', 'the first install'],
      ['fatal rejection', 'Any rejection records fatal', 'A rejection records non-fatal'],
      ['failure stops later work', 'stops startup nonzero before later writes or any Bot launch', 'continues startup and Bot launches'],
      ['no reload install', 'is never repeated by reload', 'is repeated by reload'],
    ]) {
      const text = bootText(bootClauses.map(clause => clause.replace(from!, to!)))
      expect({ obligation, problems: docRowProblems(passage, required, text).length > 0 }).toEqual({ obligation, problems: true })
    }
    for (const boundary of ['', bootOnly.replace('never refreshes', 'refreshes')]) {
      expect(docRowProblems(passage, required, bootText(bootClauses, boundary)).length).toBeGreaterThan(0)
    }
    expect(docRowProblems(passage, required, bootText(bootClauses) + '\n### Template refresh (step 5 )\nApply writes templates.').length).toBeGreaterThan(0)
  })

  test.each(DELIVERY_FAILURE_DOC_ROWS)('%s: %s entry cannot borrow classification or safety from unrelated errors', (file, name, [, passage, required]) => {
    const entry = `${code(name)}: non-transient launch failure with name-only diagnostics.`
    const wrap = (body: string) => file === DEBUG_SKILL_FILE
      ? `## Other lines you may see\n\n### ${name}\n\n${body}\n\n### UnrelatedError\n\nNon-transient launch failure with name-only diagnostics.`
      : `${body}\n\n${code('UnrelatedError')}: non-transient launch failure with name-only diagnostics.`
    expect(docRowProblems(passage, required, wrap(entry))).toEqual([])
    for (const obligation of ['non-transient', 'launch failure', 'name-only']) {
      expect({ obligation, problems: docRowProblems(passage, required, wrap(entry.replace(obligation, 'unspecified'))).length > 0 })
        .toEqual({ obligation, problems: true })
    }
    const missing = file === DEBUG_SKILL_FILE ? wrap(entry).replace(`### ${name}`, '### MissingEntry') : wrap(entry.replace(code(name), code('MissingEntry')))
    expect(docRowProblems(passage, required, missing).length).toBeGreaterThan(0)
  })
})

// Round-1 upgrade-path regressions: the current installer is complete here;
// agent-director.md supplies settings/checks, and Phase 1 remains historical.
const CURRENT_INSTALL_ROWS: readonly DocRow[] = [
  ['stage released artifacts and distinguish new hosts from missing launcher paths', agentDeliveryUpgradeStep(1), [
    ci("operator's go-ahead and exact current CSCB version"), '(../README.md#prerequisites)', code('claude-slack-channel-bots@0.19.4'),
    ci('verifying release identities and availability before downtime'), ci('unavailable releases mean stop, with no RC/source substitute'),
    ci("as the workers' user, check the bot launcher's HOME/PATH"), code('$HOME/.config/agent-director/bin/agent-director'),
    ci('run `agent-director version` only when its binary is found'),
    ci('Locate any existing installation, store or workers even without Bots'), ci('resolved binary'), code('config_dir'),
    ci('store and user/HOME/tmux identity'), ci('a missing command alone proves no fresh host'),
    ci('No existing Bots'), ci('skip bridge preparation and continue at step 3'),
    ci('only when AD installation, state and workers are all absent is there no old-CLI reconciliation, store restore or migration to invent'),
    ci("A host with AD state/workers still needs step 3's existing-AD checks"), ci('resolve an absent compatible CLI before proceeding'),
  ]],
  ['bridge preparation restores every explicit choice through fresh confirmation', agentDeliveryUpgradeStep(2), [
    ci('Prepare every Claude Bot on the running bridge'), ci("ask for each Bot's"),
    ...AGENT_DELIVERY_VALUES.map(value => code(`"agent_delivery": "${value}"`)),
    ci('write only `config.json`'), ci('Read the fresh preview'), '(reload.md#confirming-a-change)',
    ci('verify `reload-applied` and every chosen value in `config.json.last-applied`'),
    ci('never hand-edit an adopted applied record'), ci("This delivery-only confirmation keeps the bridge's Bot/session/Conversation unchanged"),
    ci('saving or restarting confirms nothing'),
  ]],
  ['shutdown and backups cover existing state even when there are no Bots', agentDeliveryUpgradeStep(3), [
    ci('shutdown/backup checks apply only to installations, state or workers that exist'),
    ci('disable existing autostart'), ci("use the still-installed bridge's"), ci('check success'),
    ci('Stop an existing server without Bots with plain `claude-slack-channel-bots stop`'), ci('restoring its compatible CLI first if absent'), ci('skip this only when neither CSCB installation nor server exists'),
    ci('Back up existing stopped config/applied state, keeping unconfirmed intent separately'),
    ci('Existing AD installation, state or workers, even without Bots'), ci('disable agent launchers and sweep/expiry automation'),
    ci('stop all workers, callers and long-running AD processes, including TypeScript clients'), code('agent-director serve'),
    ci("compatible installed release's checked stop/kill procedure"), code('agent-director find-missing'), code('agent-director list'), code('ended'), code('missing'),
    ci('independently verify process exit and no agent sessions/windows on the recorded socket'), ci('non-live rows alone prove no exit'),
    ci('Unresolved rows, processes or sessions mean stop'), ci('without an installer, fabricated row, SQL edit or side-by-side bypass'),
    ci('retain original flags/install directory, registrations, config/templates, installation and compatible store'),
    ci('external SQLite DB/WAL/SHM files'), ci('keep each store with its own binary version'),
    ci('For a genuinely new AD install, choose the working directory and flags with the released installer'),
    ci('no original-install lookup or old-store backup is required'),
  ]],
  ['install the pair here and verify the launcher before restarting compatible callers', agentDeliveryUpgradeStep(3), [
    code('https://github.com/gabemahoney/agent-director/blob/<AD release tag>/skills/install-agent-director/SKILL.md'), '(../README.md#prerequisites)', ci('replace `<AD release tag>` with `v` followed by that version'),
    ci('from a shell AD did not launch'), ci('applicable existing-install/store precautions'),
    ci('original directory/repository for an existing installation or the chosen directory for a new one'),
    ci('reviewed flags, omitting flags only as that installer directs'), ci('never copy a binary by hand'),
    ci('bash <absolute path to staged AD install.sh> --from-release <AD release tag> <reviewed installer flags>'),
    ci('bun install -g claude-slack-channel-bots@<exact current version recorded in step 1>'),
    ci('Keep CSCB stopped between these changes'),
    ci('its resolved binary must report the staged agent-director version from [README Prerequisites](../README.md#prerequisites) and intended'), code('config_dir'),
    ci('fix stale PATH/hook/MCP registrations using that installer'), '(agent-director.md#sizing-the-agent-director-call-timeout)',
    ci('recorded user/HOME/tmux identity'), ci('restart only compatible callers'), ci('process start identities postdate installation'),
  ]],
  ['first setup and Bot service precede enabling automation', agentDeliveryUpgradeStep(4), [
    ci('before a first server start'), '(../README.md#quick-start)', ci('steps 2–4 once'),
    ci("verify the installed package's two postinstall files exist"), ci('configure personas with explicit delivery choices'),
    ci("write credentials only through the operator's terminal command"),
    ci('Then run `claude-slack-channel-bots start`'), ci("every expected Bot's applied choice and actual service"),
    ci("comparing eligible existing Bots' `session_id`/Conversation with the saved pre-upgrade record for the classified host (the bridge record only after bridge preparation)"), ci('this path requires no new Conversation for those Bots'),
    ci('A missing choice refuses only that Bot'), ci('add its own choice, read/confirm the preview'),
    ci('A host check alone proves no'), ci('enable intended autostart, launchers and compatible sweep/daily expiry only after choices, service and applicable Conversation continuity are verified'),
  ]],
]

const CURRENT_INSTALL_ORDER = [
  /verifying release identities and availability before downtime/i,
  /use the still-installed compatible release's/i, /checking success/i,
  /bun install -g claude-slack-channel-bots@0\.19\.4/i,
  /Prepare every Claude Bot on the running bridge/i,
  /Read the fresh preview/i, /\[confirm\]/i, /verify `reload-applied`/i,
  /use the still-installed bridge's/i, /check success/i,
  /stop all workers, callers and long-running AD processes/i,
  /independently verify process exit/i, /retain original flags\/install directory/i,
  ci('bash <absolute path to staged AD install.sh> --from-release <AD release tag>'),
  /bun install -g claude-slack-channel-bots@<exact current version recorded in step 1>/i,
  ci('its resolved binary must report the staged agent-director version from [README Prerequisites](../README.md#prerequisites)'),
  /restart only compatible callers/i, /before a first server start/i,
  /verify the installed package's two postinstall files exist/i, /configure personas with explicit delivery choices/i,
  /write credentials only through the operator's terminal command/i,
  /Then run `claude-slack-channel-bots start`/i,
  /check every expected Bot's applied choice and actual service/i,
  /enable intended autostart, launchers and compatible sweep\/daily expiry only after choices, service and applicable Conversation continuity are verified/i,
]

function currentInstallProblems(text: string): string[] {
  const section = requiredSection(text, AGENT_DELIVERY_UPGRADE_HEADING, RUNBOOK_DOC)
  const installer = agentDeliveryUpgradeStep(3)(text)
  return [
    ...CURRENT_INSTALL_ROWS.flatMap(([, passage, items]) => docRowProblems(passage, items, text)),
    ...orderedTextProblems(section, CURRENT_INSTALL_ORDER),
    ...markdownLinks(installer).filter(link => link.path === 'agent-director.md' && link.anchor !== headingSlug(CALL_TIMEOUT_SIZING_HEADING.replace(/^#+ /, '')))
      .map(link => `installation delegated to ${link.target}`),
    ...(/(?:starts? (?:a )?fresh|new session_id|Conversation (?:is )?(?:lost|not (?:kept|retained)))/i.test(section) ? ['current install loses Conversation'] : []),
  ]
}

describe('round-1 current installation and re-upgrade safety', () => {
  test.each(CURRENT_INSTALL_ROWS)('%s, including omission sensitivity', (element, passage, items) => {
    const original = operatorText(RUNBOOK_DOC)
    expect({ element, problems: docRowProblems(passage, items, original) }).toEqual({ element, problems: [] })
    for (const item of items.map(resolveItem)) {
      const edited = withItemCut(original, passage, item)
      expect(docRowProblems(passage, [item], edited).length).toBeGreaterThan(0)
    }
  })

  test('all four current steps run in order, with every preparation and shutdown barrier before installation', () => {
    const original = operatorText(RUNBOOK_DOC)
    expect(currentInstallProblems(original)).toEqual([])
    const section = requiredSection(original, AGENT_DELIVERY_UPGRADE_HEADING, RUNBOOK_DOC)
    expect(section.match(/^\d+(?=\. )/gm)).toEqual(['1', '2', '3', '4'])
    for (let i = 0; i < CURRENT_INSTALL_ORDER.length - 1; i++) {
      const earlier = section.match(CURRENT_INSTALL_ORDER[i])![0]
      const later = section.match(CURRENT_INSTALL_ORDER[i + 1])![0]
      const swapped = section.replace(earlier, 'SWAP_INSTALL_ACTION').replace(later, earlier).replace('SWAP_INSTALL_ACTION', later)
      expect(swapped).not.toBe(section)
      expect(orderedTextProblems(swapped, CURRENT_INSTALL_ORDER).length).toBeGreaterThan(0)
    }
  })

  test.each([
    ['delegate to the settings page', 'Follow [agent-director](agent-director.md) to install the pair.'],
    ['delegate to historical Phase 1', 'Follow [Phase 1](#switching-over-to-agent-director-phase-1) to install the pair.'],
    [`replace the current install with ${PHASE1_FLOOR_VERSION}`, `Install agent-director ${PHASE1_FLOOR_VERSION} and start current CSCB.`],
  ])('current installation rejects %s', (_label, replacement) => {
    const original = operatorText(RUNBOOK_DOC)
    const section = requiredSection(original, AGENT_DELIVERY_UPGRADE_HEADING, RUNBOOK_DOC)
    const rawStep = section.split(/\n(?=\d+\. )/).find(p => p.startsWith('3. '))!
    const edited = original.replace(rawStep, `3. ${replacement}\n`)
    expect(edited).not.toBe(original)
    expect(currentInstallProblems(edited).length).toBeGreaterThan(0)
  })

  test.each([PHASE1_FLOOR_VERSION, PRE_AGENT_DELIVERY_AD_VERSION, AGENT_DELIVERY_FLOOR_VERSION, PRE_CODEX_BOTS_AD_VERSION, CODEX_BOTS_FLOOR_VERSION])('current installer cannot regress from its release pin to %s', version => {
    const original = operatorText(RUNBOOK_DOC)
    const section = requiredSection(original, AGENT_DELIVERY_UPGRADE_HEADING, RUNBOOK_DOC)
    const edited = original.replace(section, section.replaceAll('[README Prerequisites](../README.md#prerequisites)', version))
    expect(edited).not.toBe(original)
    expect(currentInstallProblems(edited).length).toBeGreaterThan(0)
  })

  test.each([
    ['installer loses context', 3, 'Keep CSCB stopped between these changes', 'The Conversation is lost. Keep CSCB stopped between these changes'],
    ['startup demands a new Conversation', 4, 'this path requires no new Conversation for those Bots', 'every Bot starts a fresh Conversation; its current Conversation is lost'],
  ] as const)('current installation rejects %s', (_label, n, before, after) => {
    const original = operatorText(RUNBOOK_DOC)
    const section = requiredSection(original, AGENT_DELIVERY_UPGRADE_HEADING, RUNBOOK_DOC)
    expect(agentDeliveryUpgradeStep(n)(original)).toContain(before)
    const edited = original.replace(section, section.replace(before, after))
    expect(edited).not.toBe(original)
    expect(currentInstallProblems(edited).length).toBeGreaterThan(0)
  })

  test.each([RUNBOOK_DOC, CHANGELOG_FILE])('%s rejects the old direct-start round trip and early automation', file => {
    const original = file === CHANGELOG_FILE ? asReadmeText(operatorText(file)) : operatorText(file)
    const section = requiredSection(original, DOWNGRADE_HEADING, file)
    const start = section.indexOf('**To upgrade again:**')
    expect(start).toBeGreaterThan(0)
    const directStart = 'Before upgrading again, stop with the bots and restore the saved current configuration, applied baseline and pending inputs; after restoring and verifying the newer agent-director with its own store as above, start the current CSCB. Once it is running, re-enable CSCB\'s autostart (operator action) and schedule the daily expire again following switch-over step 11.'
    const row = R55_DOWNGRADE_ROWS.find(([label]) => label.startsWith('Downgrading: re-upgrade verifies AD'))!
    expect(docRowProblems(row[1], row[2], original)).toEqual([])
    const edited = original.replace(section, section.slice(0, start) + directStart)
    expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
    const barrier = 'service/Conversation checks before autostart/[daily expiry](#step-11-schedule-the-daily-expire)'
    expect(section).toContain(barrier)
    const early = original.replace(barrier, "restoring autostart and daily expiry before service/Conversation checks")
    expect(docRowProblems(row[1], row[2], early).length).toBeGreaterThan(0)
  })

  test('install-check remedy links cannot mask visible upgrade or re-install instructions', () => {
    const text = referenceText()
    const item = readmeLabelItem(INSTALL_CHECK_HEADING, AD_SYSTEM_INSTALL_TOO_OLD, text)
    const required = README_REMEDY_ITEMS.find(([heading, label]) => heading === INSTALL_CHECK_HEADING && label === AD_SYSTEM_INSTALL_TOO_OLD)![2]
    for (const advice of ['Upgrade agent-director now.', 'Re-install agent-director.', '`bun install -g agent-director`']) {
      const edited = text.replace(item, `${item} ${advice}`)
      expect(edited).not.toBe(text)
      expect(remedyItemProblems(INSTALL_CHECK_HEADING, AD_SYSTEM_INSTALL_TOO_OLD, required, edited).length).toBeGreaterThan(0)
    }
  })

  test.each([RUNBOOK_DOC, CHANGELOG_FILE])('%s rejects the earlier release as current rollback authority', file => {
    const text = file === CHANGELOG_FILE ? asReadmeText(operatorText(file)) : operatorText(file)
    const row = R55_DOWNGRADE_ROWS.find(([label]) => label.startsWith('Downgrading: step 3 delegates'))!
    const current = `/blob/v${INSTALL_PAIR_AD_VERSION}/docs/operator-actions.md#going-back-to-the-previous-release`
    const stale = `/blob/v${ROLLBACK_INSTALL_PAIR_AD_VERSION}/docs/operator-actions.md#going-back-to-the-previous-release`
    expect(current).not.toBe(stale)
    expect(docRowProblems(row[1], row[2], text)).toEqual([])
    const section = requiredSection(text, DOWNGRADE_HEADING, file)
    expect(section).toContain(current)
    const edited = text.replace(section, section.replace(current, stale))
    expect(edited).not.toBe(text)
    expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
  })

  test('operator settings link to diagnostic detail and keep transcript internals out of timeout sizing', () => {
    const page = operatorText(AGENT_DIRECTOR_DOC)
    const debug = operatorText(DEBUG_SKILL_FILE)
    const diagnosticTokens = [
      AD_SYSTEM_INSTALL_NOT_FOUND, AD_SYSTEM_INSTALL_TOO_OLD,
      AD_SYSTEM_INSTALL_UNREACHABLE, AD_VERSION_FLOOR_UNREADABLE,
      callTimeoutWarningTemplate(),
      'prior_sessions', 'transcript_status', 'ErrJsonlMissing', 'ErrJsonlNeverWritten',
    ]
    const misplaced = (text: string) => diagnosticTokens.filter(token => text.includes(token))
    expect(misplaced(page)).toEqual([])
    for (const token of diagnosticTokens) {
      expect(debug).toContain(token)
      expect(misplaced(`${page}\n${token}`)).toContain(token)
    }
    for (const anchor of ['install-check-failures', 'the-call-timeout']) {
      const target = `../skills/debug-slack-channel-bots/SKILL.md#${anchor}`
      expect(markdownLinks(page).map(link => link.target)).toContain(target)
      expect(markdownLinks(operatorText('docs/troubleshooting.md')).map(link => link.target)).toContain(target)
      expect(headingAt(debug, anchor)).toBeDefined()
    }
  })

  test('agent-director user guidance keeps refused Bots outside service reads', () => {
    const text = operatorText(AGENT_DIRECTOR_DOC)
    const guarantee = ci('A refused Bot keeps its identity and durable state and receives no persona-specific service reads')
    expect(flat(text)).toMatch(guarantee)
    expect(markdownLinks(text).map(link => link.target)).toContain('../skills/debug-slack-channel-bots/SKILL.md#symptom-reading-the-start-summary')
    const old = text.replace(guarantee, "Startup reads every applied persona's instance, including refused Bots.")
    expect(old).not.toBe(text)
    expect(flat(old)).not.toMatch(guarantee)
    expect(flat(text)).not.toMatch(/(?:startup|at start)[^.]*reads? every applied persona/i)
  })
})

// DR-7 covers the named documentation passages, including every formerly
// transient status. These remain proof instructions, never runtime verdicts.
const TEST_GUIDE_FILE = 'docs/testing-guide.md'
const RC_EVIDENCE_ROWS: readonly (readonly [file: string, row: DocRow])[] = [
  [TEST_GUIDE_FILE, ['scheduler qualification', sectionOf(TEST_GUIDE_FILE, '### Real-agent evidence and heavy runner'), [
    ci("must retain each invocation's identity, verdict and evidence"), ci('Retain code/package identity, candidate runtime/client versions and hashes'),
    ci('native executable/version'), ci('location per invocation on Epic Progress'),
    ci('native scenario assertions and all evidence/cleanup outcomes'), ci('cleanup failures remain fatal'), ci('durations require retained measurements'),
  ]]],
  [TEST_GUIDE_FILE, ['reconnect confirmation', unitOf(TEST_GUIDE_FILE, '### Launch and upgrade fixtures', "Test 21 waits for C/E's new MCP connections"), [
    ci('The frozen-RC native run must confirm these boundaries'), ci('code/package, runtime/client and native identities'), ci('per-invocation verdict and evidence location with the gate records'),
  ]]],
  [TESTS_README_FILE, ['revised scripts', sectionOf(TESTS_README_FILE, '## Pinned AD release and uncertain-input coverage'), [
    ci("The frozen-RC run must prove the revised scripts' assertions"), ci("each invocation's code/package, runtime/client and native identities, verdict and evidence location"),
    ci('Published-client FULL gate, which remains outstanding until its own evidence exists'),
  ]]],
  [TESTS_README_FILE, ['native heavy assertions', sectionOf(TESTS_README_FILE, '#### Heavy inventory and invocation'), [
    ci('The frozen-RC run must prove these native delivery and intake assertions'), ci('code/package, runtime/client and native identities'), ci("each invocation's verdict/evidence location with the gate records"),
  ]]],
  [TESTS_README_FILE, ['displayed-state versions', sectionOf(TESTS_README_FILE, '### Version-specific displayed-state coverage (b.iy3)'), [
    ci('must prove both displayed-state paths'), ci('code/package identity'), ci('client and each selected runtime'), ci('version/commit/digest'), ci("each invocation's verdict and evidence location with the gate records"),
  ]]],
  [TESTS_README_FILE, ['native diagnostics', sectionOf(TESTS_README_FILE, '### Delivery-specific regression fixtures'), [
    ci('The frozen-RC native run must prove the unchanged barriers'), ci('code/package, runtime/client and native identities'), ci('per-invocation verdicts and evidence locations'), ci('durations only from those retained measurements'),
  ]]],
  [TESTS_README_FILE, ['historical refusal', sectionOf(TESTS_README_FILE, '#### Scenario 8: test-20'), [
    ci('The published-release run must prove this refusal and parent-runtime restoration'), ci('code/package, current runtime/client'), ci('historical binary/admin/installer identities'), ci('per-invocation verdict and evidence location in the gate records'),
  ]]],
]

const RC_PENDING_STATUS = /(?:pending (?:RC qualification|(?:the )?(?:targeted |frozen )?RC(?: run| proof)?)|RC (?:results are|execution is) pending|native confirmation remains pending|qualification[^.]*remains? pending)/i

describe('DR-7 stable qualification evidence instructions', () => {
  test.each(RC_EVIDENCE_ROWS.map(([file, [element, passage, items]]) => [file, element, passage, items] as const))
  ('%s: %s retains proof and evidence obligations with omission controls', (file, element, passage, items) => {
    const text = readRepoFile(file)
    expect({ element, problems: docRowProblems(passage, items, text) }).toEqual({ element, problems: [] })
    expect(passage(text)).not.toMatch(RC_PENDING_STATUS)
    for (const item of items.map(resolveItem)) {
      expect(docRowProblems(passage, [item], withItemCut(text, passage, item)).length).toBeGreaterThan(0)
    }
    // Appending a stale claim to the selected passage must be detected too.
    expect(`${passage(text)} RC results are pending.`).toMatch(RC_PENDING_STATUS)
  })
  test.each(['pending RC qualification', 'RC results are pending.', 'Native confirmation remains pending.',
    'Qualification of the revised scripts remains pending the targeted RC run.', 'RC execution is pending.',
    'These scripts specify pending RC proof.', 'Native qualification and new/changed-script duration measurements remain pending the targeted RC run.',
    'Qualification is pending the frozen RC.'])('rejects former status: %s', text => {
    expect(text).toMatch(RC_PENDING_STATUS)
  })
})

describe('fresh-host installation entry and return', () => {
  const rows: readonly DocRow[] = [
    ['Quick Start installs the staged pair once and returns before first start', sectionOf('README.md', '## Quick Start'), [
      ci('Install the exact current pair'), ci('follow steps 1–3'),
      '(docs/migration.md#upgrading-to-per-bot-agent-delivery)', ci('using its no-Bots branch'),
      ci('Return here at step 2 before the first server start'), ci('no second package installation is needed'),
      ci("once the postinstall file check, configuration, every Claude persona's explicit Agent Delivery choice and terminal-only credentials are complete"),
      ci('continue at step 4'), ci('for the first start and service checks'),
    ]],
  ]
  test.each(rows)('%s, with omission sensitivity', (_element, passage, items) => {
    const text = operatorText('README.md')
    expect(docRowProblems(passage, items, text)).toEqual([])
    for (const item of items.map(resolveItem)) expect(docRowProblems(passage, [item], withItemCut(text, passage, item)).length).toBeGreaterThan(0)
    expect(passage(text)).not.toMatch(/bun install -g claude-slack-channel-bots(?:\s|`)/)
  })
  // Agent Delivery is Claude-only (Decision 3): a Codex Bot uses Typed and has no
  // choice to make, so the start condition naming every persona is a reversal.
  test("the start condition asks only each Claude persona for an Agent Delivery choice, so naming every persona is reported", () => {
    const [, passage, items] = rows[0]!
    const text = operatorText('README.md')
    const edited = text.replace("every Claude persona's explicit Agent Delivery choice", "every persona's explicit Agent Delivery choice")
    expect(edited).not.toBe(text)
    expect(docRowProblems(passage, items, edited).length).toBeGreaterThan(0)
  })
  test('postinstall file check and persona setup precede the return to current-install startup', () => {
    const text = requiredSection(operatorText('README.md'), '## Quick Start', 'README.md')
    const order = [/Install the exact current pair/, /Ensure the postinstall files exist/, /Run the setup skill/, /Or create your personas by hand/, /Start and verify/, /continue at step 4/]
    expect(orderedTextProblems(text, order)).toEqual([])
    for (let i = 0; i < order.length - 1; i++) {
      const earlier = text.match(order[i])![0], later = text.match(order[i + 1])![0]
      const swapped = text.replace(earlier, 'SWAP_FRESH_ACTION').replace(later, earlier).replace('SWAP_FRESH_ACTION', later)
      expect(orderedTextProblems(swapped, order).length).toBeGreaterThan(0)
    }
  })
})


describe('Codex Bots refusal documentation contract', () => {
  const parts = { foundVersion: PRE_CODEX_BOTS_AD_VERSION, binaryPath: '/test/bin/agent-director' }
  const startup = buildBelowCodexBotsFloorMessage(parts)
  const runtime = buildBelowCodexBotsFloorMessage(parts, FOUND_BY_RUNTIME_RECHECK)
  const synthetic = [
    `## ${REFUSAL_SECTION_TITLE}`, `### ${code(AD_BELOW_CODEX_BOTS_FLOOR)}`,
    startup, RUNTIME_STOP_HEADING, runtime,
  ].join('\n')
  test('both exact authorized forms pass the advice scan', () => {
    expect(upgradeFormsIn(refusalSectionForUpgradeForms(synthetic))).toEqual([])
  })
  test.each([
    ['older class', (text: string) => text.replace(`### ${code(AD_BELOW_CODEX_BOTS_FLOOR)}`, `### ${code(AD_BELOW_PHASE1_FLOOR)}`)],
    ['duplicate advice', (text: string) => text.replace(startup, `${startup} ${CODEX_BOTS_UPGRADE_INSTRUCTION}`)],
    ['near-miss advice', (text: string) => text.replace(CODEX_BOTS_UPGRADE_INSTRUCTION, CODEX_BOTS_UPGRADE_INSTRUCTION.replace('again.', 'immediately.'))],
    ['unlabelled runtime advice', (text: string) => text.replace(runtime, CODEX_BOTS_UPGRADE_INSTRUCTION)],
    ['runtime message in older entry', (text: string) => text.replace(RUNTIME_STOP_HEADING, `### ${code(AD_BELOW_PHASE1_FLOOR)}`).concat(`\n${RUNTIME_STOP_HEADING}\nNo advice.`)],
  ] as const)('%s remains forbidden', (_label, mutate) => {
    expect(upgradeFormsIn(refusalSectionForUpgradeForms(mutate(synthetic)))).toContain('upgrade wording')
  })
  test('the shipped debugging skill documents both new forms and links its class', () => {
    const skill = operatorText(DEBUG_SKILL_FILE)
    const entry = flat(requiredSection(skill, classHeading(AD_BELOW_CODEX_BOTS_FLOOR), DEBUG_SKILL_FILE))
    expect(entry).toContain(startup)
    expect(entry).toContain(CODEX_BOTS_REQUIRED_PHRASE)
    expect(flat(runtimeStopSection(skill))).toContain(runtime)
    const item = readmeLabelItem(SKILL_STARTUP_ERRORS_HEADING, AD_BELOW_CODEX_BOTS_FLOOR, skill)
    expect(item).toContain(`(#${headingSlug(code(AD_BELOW_CODEX_BOTS_FLOOR))})`)
    expect(upgradeFormsIn(refusalSectionForUpgradeForms(skill))).toEqual([])
  })
})

// These are documentation contracts for existing behavior, not new runtime rules.
const INPUT_AND_RESULT_DOC_CONTRACTS: Array<[string, string, string, RegExp[]]> = [
  ['b.e1u', 'docs/cli.md', '## `claude-slack-channel-bots credentials`', [
    /piped standard input/i, /one value per line: `yes` only when the credentials file already exists, then the bot token, then the app-level token/i,
    /On a terminal, an empty token answer asks again/i, /with piped input, an empty or missing token line is an empty value and fails validation/i,
  ]],
  ['b.1pn', 'docs/bots.md', '## Tools', [
    /relative paths resolve from the server's working directory, not the persona's/i,
    /state directory[^.]*only inside `inbox\/`/i, /credentials files[^.]*applied or current configuration[^.]*symlinks/i,
  ]],
  ['b.1pn', 'docs/troubleshooting.md', '# Troubleshooting', [
    /\*\*Reply refuses a file path\*\*/, /Only files in inbox\/ are sendable\./, /it is a persona credentials file\./,
    /#symptom-reply-refuses-a-file-path/,
  ]],
  ['b.1pn', 'skills/debug-slack-channel-bots/SKILL.md', '### Symptom: Reply refuses a file path', [
    /Blocked: cannot send files from state directory \(<state dir>\)\. Only files in inbox\/ are sendable\./,
    /Blocked: cannot send <path> — it is a persona credentials file\./,
    /lexical[^.]*resolved/i, /symlink/i, /before any Slack call[^.]*nothing is sent/i,
    /reply text was already posted/i, /none of the[^.]*file\(s\) were uploaded/i,
  ]],
  ['b.y2q', 'docs/bots.md', '## Tools', [
    /`ts`, `user`, `user_id`, `text`, `thread_ts` and `files`/,
    /display name, real name, Slack username or ID, in that order/i, /`unknown` if there is no user/i,
    /`user_id` is omitted without a user/i, /`thread_ts` is omitted when absent/i,
    /`files` is a list of `\{ name, mimetype, size \}` and is omitted when absent/i,
    /parent message, which counts toward `limit`/i, /including in a DM[^.]*first `limit` thread entries[^.]*no cursor or indication of further replies/i,
  ]],
]

describe('documented input and result contracts', () => {
  test.each(INPUT_AND_RESULT_DOC_CONTRACTS)('%s: %s %s', (_bug, file, heading, obligations) => {
    const passage = requiredSection(operatorText(file), heading, file)
    const section = flat(file === BOTS_DOC ? passage.split('\n').find(line => line.startsWith(_bug === 'b.1pn' ? '| `reply` |' : '| `fetch_messages` |')) ?? '' : passage)
    for (const obligation of obligations) expect(section).toMatch(obligation)
  })

  test.each(INPUT_AND_RESULT_DOC_CONTRACTS)('%s: %s omission controls', (_bug, file, heading, obligations) => {
    const passage = requiredSection(operatorText(file), heading, file)
    const section = flat(file === BOTS_DOC ? passage.split('\n').find(line => line.startsWith(_bug === 'b.1pn' ? '| `reply` |' : '| `fetch_messages` |')) ?? '' : passage)
    for (const obligation of obligations) {
      expect(section).toMatch(obligation)
      const cut = section.replace(new RegExp(obligation.source, obligation.flags + 'g'), '')
      expect(cut).not.toBe(section)
      expect(cut).not.toMatch(obligation)
    }
  })

  function strictGroupDmFix(text: string): string {
    return flat(requiredSection(text, '### `unclaimed-channel`', DEBUG_SKILL_FILE).split('**Open mode**')[0]!)
  }
  const groupDmNoDelivery = /even when listed[^.]*\.[\s\S]*listing it does not enable delivery of messages or @mentions/i
  test('b.xv9: listing a group DM cannot enable message or mention delivery', () => {
    expect(strictGroupDmFix(operatorText(DEBUG_SKILL_FILE))).toMatch(groupDmNoDelivery)
  })
  test('b.xv9: restoring the contradictory clause fails the contract', () => {
    const current = strictGroupDmFix(operatorText(DEBUG_SKILL_FILE))
    expect(current).toMatch(groupDmNoDelivery)
    const restored = current.replace('listing it does not enable delivery of messages or @mentions', 'that would deliver group-DM mentions to it')
    expect(restored).not.toBe(current)
    expect(restored).not.toMatch(groupDmNoDelivery)
  })
})

describe('published 0.20.0 migration and saved shared-file population', () => {
  const rows: readonly DocRow[] = [
    ['published predecessor bypasses the bridge, with its own checked stop', unitOf(RUNBOOK_DOC, AGENT_DELIVERY_UPGRADE_HEADING, '- **0.20.0 or 0.19.5 Bots:**'), [
      'skip bridge installation and step 2', 'retain their confirmed delivery choices',
      "use the installed compatible package for step 3's checked stop",
    ]],
    ['0.20.0 rollback removes only unsupported declarations and Codex entries', unitOf(RUNBOOK_DOC, DOWNGRADE_HEADING, '- For 0.20.0,'), [
      "discard each Codex Bot's whole entry", 'delete `agent` and `codex_home`',
      'Keep `append_system_prompt_file`, `system_prompt_mode`, `queued_ack_reaction`, `ack_reaction`, `box_admin_channel`, `messages_waiting_grace_period`, `agent_delivery` and `busy_send_timing`',
      /running current release[^.]*preview[^.]*confirm[^.]*verify `config\.json` and `config\.json\.last-applied`/i,
      'before installing 0.20.0', 'never hand-edit the adopted record',
    ]],
    ['0.20.0 retains full compatible retirement and handoff contents', unitOf(RUNBOOK_DOC, DOWNGRADE_HEADING, "- Read `retired-keys.json`'s format"), [
      "only through a projection", 'For 0.20.0, retain the current record',
      'full version 1/2 retirement and handoff shapes are compatible', 'no Agent declarations or Codex-only fields',
      /For 0\.19\.5 or earlier, move a version 2 record[^.]*empty `handoffs`[^.]*target refuses every version 2 record/i,
      'leave a version 1 record in place',
    ]],
    ['backup replacement and retirement-loss warning apply only to an incompatible target', unitOf(RUNBOOK_DOC, DOWNGRADE_HEADING, '- Only for a target requiring'), [
      'version 2 record moved aside', 'compatible `retired-keys.json` backup',
      'restoring no file only if none existed at upgrade', 'backup lacks later retirements',
      'If the backup is missing for a record that existed, stop',
    ]],
  ]
  for (const file of [RUNBOOK_DOC, CHANGELOG_FILE]) {
    const current = () => file === CHANGELOG_FILE ? asReadmeText(operatorText(file)) : operatorText(file)
    for (const [name, passage, items] of rows) {
      // The upgrade is maintained only in migration; the rollback has a
      // separately selected, word-for-word CHANGELOG copy.
      if (file === CHANGELOG_FILE && name.startsWith('published predecessor')) continue
      test(`${file}: ${name}, with omission and fenced-only controls`, () => {
        const text = current()
        expect(docRowProblems(passage, items, text)).toEqual([])
        const selected = passage(text)
        const section = requiredSection(text, name.startsWith('published predecessor') ? AGENT_DELIVERY_UPGRADE_HEADING : DOWNGRADE_HEADING, file)
        for (const item of items) {
          const pattern = resolveItem(item)
          const found = typeof pattern === 'string' ? pattern : selected.match(pattern)?.[0]
          expect(typeof found).toBe('string')
          const omitted = section.replace(rawLiteral(found!), '')
          expect(omitted).not.toBe(section)
          const edited = text.replace(section, () => omitted)
          expect(passage(edited)).not.toBe(selected)
          expect(docRowProblems(passage, items, edited).length).toBeGreaterThan(0)
        }
        const fenced = text.replace(section, '\n```text\n' + section + '\n```\n')
        expect(docRowProblems(passage, items, fenced).length).toBeGreaterThan(0)
        const elsewhere = text.replace(section, '') + '\n# Unrelated reference\n' + section
        expect(docRowProblems(passage, items, elsewhere).length).toBeGreaterThan(0)
      })
    }
  }

  const timingHeading = '## When next-launch and server-wide changes take effect'
  const population = unitOf(RELOAD_DOC, timingHeading, 'Shared-file Claude conversations are those', true)
  const populationItems = [
    'saved launch arguments still name `bot-system-prompt.md`, regardless of release age',
    'including ordinary 0.20.0 launches', 'ordinary persona-file timing and saved snapshot rules',
    /`fresh_system_prompt` true[^.]*top-level changes at its next launch[^.]*own changes at its next fresh conversation/i,
    'next covered recovery', 'when saved options permit rereading',
  ]
  test('canonical timing identifies the saved path, preserves snapshot limits and rejects each missing fact', () => {
    const text = operatorText(RELOAD_DOC), selected = population(text)
    const section = requiredSection(text, timingHeading, RELOAD_DOC)
    expect(docRowProblems(population, populationItems, text)).toEqual([])
    for (const item of populationItems) {
      const found = typeof item === 'string' ? item : selected.match(item)![0]
      const omitted = section.replace(rawLiteral(found), '')
      expect(omitted).not.toBe(section)
      const edited = text.replace(section, () => omitted)
      expect(population(edited)).not.toBe(selected)
      expect(docRowProblems(population, populationItems, edited).length).toBeGreaterThan(0)
    }
    expect(docRowProblems(population, populationItems, text.replace(section, '\n```text\n' + section + '\n```')).length).toBeGreaterThan(0)
    expect(docRowProblems(population, populationItems, text.replace(section, '') + '\n# Unrelated reference\n' + section).length).toBeGreaterThan(0)
  })
  test('troubleshooting links canonical timing while retaining Codex fresh-conversation instructions', () => {
    const text = operatorText(TROUBLESHOOTING_DOC)
    const entry = boldEntry(text, '**A persona ignores its own prompt file or answers without its operator instructions**', TROUBLESHOOTING_DOC)
    expect(entry).toContain('(reload.md#when-next-launch-and-server-wide-changes-take-effect)')
    expect(entry).toContain('Codex resume retains stored instructions')
    expect(entry).toContain('Codex needs a [fresh Conversation]')
    expect(entry).not.toMatch(/conversation started by an earlier release/)
  })
  test('the uniquely selected current prompt note scopes earlier-release wording to saved shared-file arguments', () => {
    const text = operatorText(CHANGELOG_FILE)
    const pattern = /earlier release whose saved launch arguments still name `bot-system-prompt\.md` reads the Shared Prompt File/i
    expect(promptReleaseNote(text)).toMatch(pattern)
    const edited = text.replace('earlier release whose saved launch arguments still name `bot-system-prompt.md` ', 'earlier release ')
    expect(edited).not.toBe(text)
    expect(promptReleaseNote(edited)).not.toMatch(pattern)
  })
})

describe('target-qualified rollback postconditions', () => {
  const rows: readonly DocRow[] = [
    ['fresh launch follows the verified target before resume and autostart', text => downgradeStep(4)(splitFences(text).prose), [
      'For 0.20.0 or 0.19.5, verify its MCP launch without `--channels`',
      'require a channels launch only for a verified older target that uses it',
      /no configuration load error[\s\S]*Only then set `resume_enabled`[\s\S]*confirm the change[\s\S]*After the fresh start and resume confirmation succeed, re-enable CSCB's autostart/i,
    ]],
    ['retained Thread Memory is read by supported targets and ignored only without support', text => downgradeStep(4)(splitFences(text).prose), [
      '0.20.0 and 0.19.5 read retained Thread Memory journals and their seal even after `thread_hybrid` is removed',
      'Only a verified older target without Thread Memory ignores it and leaves its files alone',
      'that target delivers as ordinary messages replies still waiting for a thread decision',
      'or decided since the queue was last tidied',
      "it sets aside those decisions' records as unreadable and logs each in `server.log`, with no alert",
    ]],
    ['re-upgrade report depends on the older path and retained evidence', text => downgradeReupgrade(splitFences(text).prose), [
      'After running a verified older target without Thread Memory, expect *Thread Memory changed while stopped* when the retained journal/seal evidence warrants it',
      'neither a 0.20.0 nor a 0.19.5 round trip alone requires that report',
    ]],
  ]
  for (const file of [RUNBOOK_DOC, CHANGELOG_FILE]) {
    const current = () => file === CHANGELOG_FILE ? asReadmeText(operatorText(file)) : operatorText(file)
    for (const [label, passage, required] of rows) {
      test(`${file}: ${label}, including omission, fenced-only and wrong-section controls`, () => {
        const text = current(), section = requiredSection(text, DOWNGRADE_HEADING, file)
        expect(docRowProblems(passage, required, text)).toEqual([])
        for (const item of required.map(resolveItem)) {
          const edited = withItemCut(text, passage, item)
          expect(edited).not.toBe(text)
          expect(docRowProblems(passage, [item], edited).length).toBeGreaterThan(0)
        }
        const fenced = text.replace(section, '\n```text\n' + section + '\n```\n')
        expect(docRowProblems(passage, required, fenced).length).toBeGreaterThan(0)
        const elsewhere = text.replace(section, '') + '\n# Unrelated reference\n' + section
        expect(docRowProblems(passage, required, elsewhere).length).toBeGreaterThan(0)
      })
    }
    test(`${file}: universal predecessor claims fail even when the conditional facts survive elsewhere`, () => {
      const text = current()
      for (const [row, before, after] of [
        [rows[0]!, 'For 0.20.0 or 0.19.5, verify its MCP launch without `--channels`; require a channels launch only for a verified older target that uses it.', 'Every earlier release must use its channels launch.'],
        [rows[1]!, 'Only a verified older target without Thread Memory ignores it and leaves its files alone', 'The earlier release ignores Thread Memory and leaves its files alone'],
        [rows[2]!, 'After running a verified older target without Thread Memory, expect *Thread Memory changed while stopped* when the retained journal/seal evidence warrants it', 'expect *Thread Memory changed while stopped* on upgrading again'],
      ] as const) {
        const edited = text.replace(before, after) + '\n# Unrelated reference\n' + before
        expect(edited).not.toBe(text)
        expect(docRowProblems(row[1], row[2], edited).length).toBeGreaterThan(0)
      }
    })
    test(`${file}: resume confirmation cannot move before the checked fresh start`, () => {
      const text = current(), phase = downgradeStep(4)(text)
      const start = 'no configuration load error'
      const resume = 'Only then set `resume_enabled` back to its previous value and confirm the change'
      expect(phase).toContain(start)
      expect(phase).toContain(resume)
      const swapped = text.replace(start, 'SWAP_START_CHECK').replace(resume, start).replace('SWAP_START_CHECK', resume)
      expect(swapped).not.toBe(text)
      expect(docRowProblems(rows[0]![1], rows[0]![2], swapped).length).toBeGreaterThan(0)
    })
  }
})
