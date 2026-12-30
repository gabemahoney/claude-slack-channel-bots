# Changelog

Release notes for `claude-slack-channel-bots`. The version number and date of each release are set by `/publish prepare` in the release commit.

---

## Unreleased

- Queue compaction now builds the replacement delivery-queue indexes in bounded slices before its durable rewrite and publishes them in one step after it succeeds. Another persona's inbound message is no longer held behind one long index rebuild (b.tki).

---

## 0.20.1 (2026-12-28)

- Fresh and reuse Codex launches now preapprove all six CSCB Slack tools: `reply`, `react`, `edit_message`, `fetch_messages`, `download_attachment` and `set_channel_delivery`. Server access checks remain in force. Claude's explicit launch grant remains reply-only; resumed conversations keep their saved permissions. See [Codex permissions](docs/bots.md#running-a-codex-persona).

- The maintained [downgrade procedure](docs/migration.md#downgrading-to-an-earlier-release) now selects AD 0.22.0's rollback instructions, including its versioned-install and stopped-writer restore paths.

- [Handoff Restart](docs/cli.md#handoff-restart) remains available to Claude Code personas when Codex personas share the server.

  A Codex persona’s own ID requests an ordinary restart. A different ID is refused before saving a request or stopping the bot. If a persona switches to Codex before relaunch, the server logs why it discarded the saved handoff and uses ordinary resume when eligible.

- The bundled agent-director client and CI runtime use `0.22.0`, the published stable Resume From Release (GitHub release `v0.22.0`, commit `26fb756b`). It supplies the Codex readiness contract for the supported Codex version. The client recognises native and legacy session-in-use refusals with the same recovery policy.

- Development only: `/ci-live` adds Claude-hosted and Codex-hosted Guided Setup paths for a new Codex Bot, with terminal-only credential/sign-in handoffs and required same-run pair evidence; native acceptance is pending. See [Guided Setup live checks](ci-live/README.md#run-the-guided-setup-pair).


- Development builds now use `cscb-ci-base:v23`, which pins Bun 1.4.4 along with the AD-gate template. The host-safety preload refuses `bun test` on Bun below 1.4.1 with exit 78 after its HOME check. [Unit tests](tests/README.md#running-the-unit-suite) support jq 1.6 or 1.7.x and Bash 5.1 or 5.2, with native-jq expectations matching the verified host version and naming the prerequisite for missing or unsupported jq (b.gkj).

- Development only: add the serving Codex integration gate, `test-78-fmk-real-codex-bot.sh`, covering channel/DM delivery, Slack tools, relay, edited instructions, queued Agent Switch, per-Bot reminders, recovery and N3; native qualification remains at the merge gate. See [Test 78](tests/README.md#serving-codex-bot-test-78).

- **Development only.** The combined `cscb-ci-base:v23` pairs Bun 1.4.4 with the [native Codex CLI `0.179.0` release](docker/README.md#what-the-base-holds), up from Codex `0.159.2` on v16. The build checks the published archive digest before extraction.

  CI verifies the selected executable and complete package, including `codex-code-mode-host`, and records the release identity in run evidence.

  When the tag is missing, `/ci` builds the base automatically through `scripts/ci-base-build.sh`. Follow the [missing-base prerequisites](docker/README.md#how-the-base-gets-the-release) and [pinned-release check](docker/README.md#pinned-agent-director-release-check).

  The native harness checks published agent-director `0.22.0` readiness before input and binds session and path evidence afterward. Fresh capture, transfer verification and final native qualification remain pending for Codex `0.179.0`. The [Codex gate and heavy AI](tests/README.md#codex-gate-and-heavy-ai) results for `0.166.0` cannot qualify this release.

- **Development only.** The v23 base uses the published agent-director runtime and client pins at `0.22.0` and bounded Ubuntu apt fail-over through [`docker/ubuntu-apt-install.sh`](docker/README.md#bounded-ubuntu-apt-builds) (b.jjf). Scheduler lane, heavy, Collab1 and AD gate contexts use the same helper.

  The TLA job image remains unchanged (follow-up b.4ix).

- **Claude and Codex personas are supported.** Codex Bots support Codex 0.179.0 or later. CSCB performs no runtime Codex version check and infers no version failure from a missing program, sign-in failure or `pending` row; agent-director 0.20.0 or later (release candidates included) is required for every serving host.

  The bundled client and CI runtime use published `agent-director@0.22.0` (see the CI base release identity), independently of that serving floor. The Phase 1 (0.12.0) and Agent Delivery (0.19.0) checks remain in place. Install this release and agent-director 0.22.0 together and verify that exact version in the launcher environment. See [configuration](docs/configuration.md#personas-configjson), [Running a Codex persona](docs/bots.md#running-a-codex-persona) and the [coordinated installation](docs/migration.md#upgrading-to-per-bot-agent-delivery).

  Stuck-launch notices now use fixed Readiness Reason lines: `executable_unavailable` says the Codex program could not be found and names human installation/launcher checks; `resume_goal` asks a human to answer any resume-goal choice and give a first prompt in the Bot's pane, warning that provider or goal lookup can fail with no visible choice. Legacy `version_unqualified` on a retained Launch says only "Codex version not supported", with no version prescription. An unknown value yields `Readiness Reason: unknown.` without echoing it; an absent reason or Claude row gets no reason line. See [Troubleshooting](docs/troubleshooting.md#troubleshooting) and the [full reason entries](skills/debug-slack-channel-bots/SKILL.md#a-persona-posts-a-launch-stuck-or-session-not-starting-notice).

  Resume preparation has two distinct Operator holds. `launch_adapter_unavailable` requires installation repair and checking the reported outcome/current row; a late refusal can need launch restoration. Only `goal_helper_cleanup_unverified` establishes that this attempt launched no Agent; a human must check for and remove surviving goal lookup helpers. Both keep the Conversation and queued work, with no automatic retry, kill, replacement or fresh Conversation. Follow the maintained [adapter recovery](skills/debug-slack-channel-bots/SKILL.md#symptom-the-launch-adapter-is-unavailable-on-resume) and [helper cleanup](skills/debug-slack-channel-bots/SKILL.md#symptom-goal-lookup-helper-cleanup-is-unverified-on-resume) before clearing the hold by hand through the usual recovery gates.

- Agent Delivery and `busy_send_timing` are Claude-only: Codex uses typed delivery and omits both keys. Boot installs three templates without `agent_args`; confirmed apply never refreshes them.

  Each Claude launch/resume supplies current delivery and Busy Send `send_mode`; Codex resume carries only its instance ID. See [launch construction](docs/architecture.md#server-managed-startup-event-1) and the [Agent](docs/migration.md#upgrading-to-agent-selection) and [Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) migration procedures.

- **Guided Setup from either Agent.** Run `setup-slack-channel-bots` from Claude Code or Codex; it asks each new Bot's selected Agent and covers Codex's `codex_home`, operator-run `codex login`, approval and sandbox settings. Tokens never enter chat; credentials stay in the operator's terminal. Installed-copy postinstall now links both `setup-slack-channel-bots` and `debug-slack-channel-bots` into `~/.claude/skills/` and `~/.agents/skills/`, preserving existing real files and directories. See [Guided Setup](skills/setup-slack-channel-bots/SKILL.md), [next-launch settings](docs/configuration.md#next-launch-settings) and [Running a Codex persona](docs/bots.md#running-a-codex-persona).

### Breaking changes

- Every serving client now requires agent-director 0.20.0 or later (0.20.0-rc.N included), even with only Claude Bots. A binary passing the older floors but below this one produces `ad-below-codex-bots-floor` at startup or a runtime stop; host checks still pass with a note. Follow the maintained [coordinated installation](docs/migration.md#upgrading-to-per-bot-agent-delivery) before starting; the exact client pin is `agent-director@0.22.0`.

- Every persona now requires `agent`; supported values are exact `"claude"` and `"codex"`. Upgrade from 0.20.0 directly without a bridge. Upgrade from 0.19.5 straight to this release; a 0.19.4 host follows [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery), which installs this release. Either way, this release refuses each Bot until you add `"agent": "claude"` to every Bot, read the preview and confirm, then verify successful application; follow [Upgrading to agent selection](docs/migration.md#upgrading-to-agent-selection).

  A missing or unsupported declaration refuses that persona alone while other personas run. The refused persona remains configured, its conversation and stored work are kept, and an all-refused configuration starts with none up.

  Each refusal is reported once per process start: one normal `persona-agent-refused` diagnostic in `server.log` and one `startup-errors.log` record. The record is also copied to stderr, so the daemon's `server.log` contains both lines; no Slack post is made. See [the diagnostic and fix](skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused).

- The maintained [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release) now saves a supported current restoration snapshot before Agent removal. For 0.20.0, first fix or remove each Bot without a supported `agent`, then discard all Codex Bot entries and delete `agent` and `codex_home` from the remaining Bots; confirm and verify both configuration files before installation. Keep its supported persona prompt/reaction keys, `box_admin_channel`, `messages_waiting_grace_period` and full current retired-key record (versions 1/2), which has no Codex-only shape. Phase 3 carries forward the target-specific confirmed configuration with delivery choices intact for 0.20.0 or 0.19.5; only older targets needing the earlier channel format use the preserved upgrade references. Only targets refusing version 2 need its move-aside/backup restoration and loss-of-later-retirements precaution. All compatibility restrictions, explicit bot stop and stopped restoration still apply; re-upgrade from 0.20.0 directly without a bridge.

  To go back to 0.19.5, first fix or remove each Bot without a supported `agent`, because this release skips its model/effort and delivery/timing checks. Next, remove every Codex Bot, then remove `agent`, `queued_ack_reaction`, `ack_reaction`, `append_system_prompt_file`, `system_prompt_mode` and `codex_home` from every remaining Bot.

  Also remove the top-level keys `box_admin_channel` and `messages_waiting_grace_period` if present, because 0.19.5 rejects both. Confirm on the running current release and verify both keys are absent from `config.json.last-applied` before installing 0.19.5. Unchanged Bots keep their sessions and Conversations but remain out of service until the earlier release runs.

  Going back to 0.19.4 or earlier also removes `agent_delivery` and `busy_send_timing`.

### Changed

- Covered Claude recovery now retains generated prompt bytes at startup and runtime, so a plain `stop` then `start` does not compose next-launch prompt settings or Operator Prompt File edits. Speculative plain spawns keep shared candidates private until a native call succeeds or leaves an uncertain outcome.

  An instance-ID collision restores the persona snapshot and current retained shared bytes; failures before native invocation, typed preflight refusals and other definite refusals discard the private shared candidate. Overlap coordination keeps newer genuine shared updates.

  A crash can leave persona bytes unrestored, private temporary cleanup unfinished or post-launch shared publication incomplete. Claude conversations whose saved launch arguments still name `bot-system-prompt.md` share one file: any persona's genuine Launch can advance the top-level text for all of them at their next covered recovery when saved options permit rereading. See [prompt timing](docs/reload.md#when-next-launch-and-server-wide-changes-take-effect) and [recovery limits](skills/debug-slack-channel-bots/SKILL.md#a-personas-prompt-file-cant-be-read-at-launch).

- Bot instructions are Agent-neutral, send questions through `reply`, and require no Recall. The changed Tag Description reaches a Claude Bot at its next Launch, keeping its Conversation where the existing prompt rules allow. See [Bot instructions](docs/bots.md#how-a-persona-receives-messages) and [prompt-change timing](docs/reload.md#when-next-launch-and-server-wide-changes-take-effect).

### Added

- A running Codex session recovers its own MCP session on its next MCP call after a stale-session refusal; eligible queued delivery continues without waiting for MCP. Consecutive disconnected health checks raise *Not connected* only after a confirmed delivery since its last admitted connection. See [Codex MCP recovery](skills/debug-slack-channel-bots/SKILL.md#codex-mcp-recovery).
- MCP sessions now identify their persona through an initial `X-CSCB-Persona` header, without roots or a GET-SSE stream, subject to the existing admission guards. Absent headers retain roots matching; later headers never rebind a session. Unknown checked keys and invalid headers each get a specific `Session refused` diagnostic, with invalid values never echoed. See [the messages and fixes](skills/debug-slack-channel-bots/SKILL.md#symptom-session-connects-but-has-no-persona).
- Permission prompts now show a Codex Bot's patch text and terminal input for `apply_patch` and `write_stdin` requests.
- **Codex personas.** `"agent": "codex"` is supported. Optional persona-only `codex_home` selects its Agent Folder; without it CSCB explicitly pins `CODEX_HOME` to the strict real path of `<home>/.codex`, unaffected by inherited `CODEX_HOME`. Codex accepts effort values `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` and `persistent`. The server-wide `claude_config_dir`, `mcp_config_path` and `fresh_system_prompt` defaults apply only to Claude personas; malformed settings still reject the whole file. See [Configuration](docs/configuration.md#next-launch-settings) and [Server settings](docs/server-settings.md#server-wide-settings).
  Codex launches preapprove `reply`, leaving other tool approvals and sandbox policy to Codex; `approval_policy = "on-request"` and `sandbox_mode = "workspace-write"` are recommended, while `approval_policy = "never"` gives no permission prompts. Launches disable the default-mode and asynchronous question features, goals, the startup update check and the rate-limit model nudge. Each actual spawn rereads agent-director's `disable_ask_user`; resume retains saved options. See [Running a Codex persona](docs/bots.md#running-a-codex-persona).
  CSCB Instructions travel inline as `developer_instructions` and change only at a fresh Conversation; cold resume replays the saved text but reloads Codex's own `AGENTS.md`. An encoded instruction argument above 131,072 UTF-8 bytes including its terminating NUL falls back to the Tag Description alone, both in the launch and its generated persona prompt file; the shared file keeps its ordinary content. See [instruction timing](docs/bots.md#instruction-edits-and-resume) and the [overflow diagnostic and fix](skills/debug-slack-channel-bots/SKILL.md#a-personas-prompt-file-cant-be-read-at-launch).
- **Agent switches and conversation history.** A confirmed switch from Claude to Codex or Codex to Claude keeps the running session until its next launch, with no lifecycle action at confirmation. That launch starts a new life and conversation; the earlier conversation is never resumed, even after switching back. Earlier history and records remain inspectable, and waiting work keeps its order for ordinary delivery. After confirmation, `clean_restart <bot>` applies the selected persona's switch immediately; without a pending switch it can resume the conversation. See [Reload's timing](docs/reload.md#when-next-launch-and-server-wide-changes-take-effect).
  Confirmed `port` or `bind` settings take effect at the next server start; if they change its MCP address, a Codex persona starts a fresh conversation at its next launch. An unchanged address does not force a reset, and a persona staying on Claude can resume subject to other launch settings and guards. For unexpected fresh starts or unreadable-Agent deferral, see [the diagnostics](skills/debug-slack-channel-bots/SKILL.md#other-lines-you-may-see).
- **Agent Folder checks and recovery.** Storage checks now use each persona's selected Agent Folder. An unresolvable `codex_home` holds only that persona under `persona-config-dir-unresolvable`, keeping its instance, Conversation and stored work. Repairing the same mount, symlink or access resumes ordinary recovery without configuration confirmation or a server restart; resume and readable history remain conditional. For a signed-out Codex account, run `codex login` in your terminal with `CODEX_HOME` explicitly set to that persona's folder, including the default `<launcher home>/.codex`. See [folder repair](skills/debug-slack-channel-bots/SKILL.md#persona-config-dir-unresolvable), [selected-folder sign-in](skills/debug-slack-channel-bots/SKILL.md#codex-executable-and-sign-in) and [troubleshooting](docs/troubleshooting.md).
- **Per-persona acknowledgement reactions.** Each persona can set `queued_ack_reaction` and `ack_reaction` independently or inherit either top-level value. A persona can set either stage to `false` to turn it off, but a top-level `false` is still rejected.

  Other personas keep their own reactions even on the same message. Turning both stages off preserves message delivery, Slack reply reminders, recovery and delivery notices. See [Acknowledgement reactions](docs/server-settings.md#acknowledgement-reactions).

  A confirmed change, own or inherited, takes effect at the persona's next launch or the next server start, whichever comes first. Confirmation keeps the running instance. The [pending-change preview](docs/reload.md#reading-the-preview) lists the personas affected by a top-level change.

  Before downgrading to 0.19.5 or earlier, drain the queues, remove the new persona keys, confirm and check `config.json.last-applied` (see [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release)). The runbook's queue-format and abandonment restrictions still apply.

- The 0.19.5 queue reader can read records saved with the queued reaction Off. It may record its own queued emoji, which this release uses for cleanup after a later upgrade. Drain pending work before rollback because removed Codex Bots cannot deliver it on 0.19.5.
- **Per-persona system prompt file and mode.** Each persona now has its own generated prompt file at launch. A persona entry may set its own `append_system_prompt_file` and `system_prompt_mode`; each falls back to the top-level value on its own, and a persona's own file replaces the server-wide one for that persona. A confirmed change to either key, own or inherited, now reaches Claude at its next launch subject to its resume exceptions, and Codex only at its next fresh Conversation, with the instance kept, where the top-level keys took effect at the next server start. The pending-change preview lists the personas a top-level change reaches, says when a resumed conversation gets the change, and warns, before confirmation, when a persona's own prompt file can't be read (see [Reading the preview](docs/reload.md#reading-the-preview)). See [Persona fields](docs/configuration.md#persona-fields).\
  For Claude with `fresh_system_prompt` set to `true`, a conversation from an earlier release whose saved launch arguments still name `bot-system-prompt.md` reads the Shared Prompt File on resume. Ordinary 0.20.0 persona-file launches already follow persona-file timing and saved snapshot rules. The Shared Prompt File contains the tag description plus the readable server-wide file when the applied top-level mode is `append`. The persona’s own settings take effect at its next fresh conversation.\
  With Claude’s `fresh_system_prompt` set to `false`, a resumed conversation keeps its prompt until the next fresh conversation.\
  Codex resumes with saved inline instructions until its next fresh conversation. Covered recovery retains generated bytes, subject to the shared-file exception above. To switch every persona now, set `resume_enabled` to `false`, preview and confirm the change, then verify the value in `config.json.last-applied`. From a terminal, run `claude-slack-channel-bots clean_restart --server` to start fresh conversations for all personas. Then restore `resume_enabled` to `true` and confirm the change for the next server start (see [server restart](docs/cli.md#clean_restart---server)).
  Each persona now gets its own generated prompt file, `bot-system-prompt.<key>.md` in the state directory: the tag description, then, with `system_prompt_mode` `append`, its own `append_system_prompt_file` or else the server-wide one, never both. `bot-system-prompt.md` stays as the shared prompt file and follows the confirmed top-level prompt keys. When a persona's own file can't be read, its generated prompt file holds the tag description only, never the server-wide file in its place; a Codex resume retains its saved instructions. The server logs a `[slack] system prompt: persona … append_system_prompt_file not readable` warning (see [A persona's prompt file can't be read at launch](skills/debug-slack-channel-bots/SKILL.md#a-personas-prompt-file-cant-be-read-at-launch)). Templates carry no launch arguments: each spawn passes its own. Claude names its persona prompt file in those arguments; Codex carries the prepared text inline, with the size fallback above.
  `resume_enabled` is a server-wide setting: once confirmed it is recorded, the running server keeps its current value, and the next server start uses the recorded one (see [What a confirmation applies](docs/reload.md#what-a-confirmation-applies)). `clean_restart --server` brings the server back on the recorded configuration, so its bring-up already runs with `resume_enabled` `false`; setting it back to `true` likewise takes effect at the following server start.
  Before downgrading to 0.19.5 or earlier, remove both keys from every persona entry, confirm and check `config.json.last-applied` (see [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release)).
- **Memory-read isolation for fresh Claude launches.** Each fresh or reuse Claude launch now pre-allows only the memory notes in the persona’s effective `claude_config_dir`. Previously, both shared templates granted access to the memory notes in every applied Claude config directory. If a template refresh failed, that template kept its previous rules while each launch still saved the persona’s own allowance. Reads across directories now go through the permission relay. Claude personas sharing a directory still share their notes. A confirmed `claude_config_dir` change no longer rewrites the agent-director template: the persona gets the new directory's rule at its next launch, and the server no longer logs the template refresh lines. See [Memory-directory reads](docs/bots.md#memory-directory-reads), which also gives the limit for a config directory through a symlink.
  A Claude instance launched by an earlier release keeps its saved rules when resumed; a plain `stop` and `start` doesn't replace its launch arguments. Each new fresh or reuse Claude launch saves its own scoped memory-read allowance and tool denial, retaining them on resume. Starting a fresh conversation applies these saved rules to an older instance; see [Memory-directory reads](docs/bots.md#memory-directory-reads).

- Codex Bot plain and reuse spawns now pass `--disable=mentions_v2` to prevent chat/task mention completion from consuming Enter on trailing `@` text. An operator must give each existing Codex Bot a fresh spawn to get the flag; resume keeps its saved launch arguments.

  The legacy file picker remains: matching paths or a stale selected row can still consume input (agent-director #159). See the [Codex Bot upgrade note](docs/migration.md#upgrading-to-per-bot-agent-delivery).

- Session and directory inspection now uses `list` for IDs/states and `get` for details, including the maintained [Phase 1 leftover-session comparison](docs/migration.md#step-1-check-the-host-and-stage-the-release). Failed or vanished detail reads leave session ownership unresolved.
- Native-permission warnings now use Agent-neutral wording. Relay fallback advice asks a human to check the session and allows for a Codex Escape leaving no dialog; see [permission recovery](skills/debug-slack-channel-bots/SKILL.md#agent-director-permission-recovery).
- Running sessions keep using their actual Agent's receipt rules through a pending Agent switch and server restart. Codex delivery confirmation uses agent-director's `jsonl_path`, including references published after sending, without searching for or rebuilding a transcript path.
- Configuration-driven replacement now rechecks a row that agent-director reports as live after a recovery check, including Claude Agent Folder and `model`/`effort` changes, before deciding whether to replace it. Bot MCP URL replacement uses the same safeguard.
- A launch wait with conflicting row readings, or readings whose order cannot be determined, now skips that launch. A later ordinary check retries without resuming or replacing from the conflicting evidence.
- Release operators: `/publish prepare` now runs `SR-2.8` before Phase 1 preflight and requires an unsandboxed shell with Docker daemon access. Prepare requires the pinned base to exist; `/ci` may still build an absent base. `BASE_RECORD_READ_FAILED` now names the image, operation and cause, with distinct Docker-unreachable and "base image absent; build it" recovery; see [the pinned-release check](docker/README.md#pinned-agent-director-release-check) (b.htp).

  The CI base moves to `cscb-ci-base:v23`; rebuild it on each host through the [base build procedure](docker/README.md#how-the-base-gets-the-release). See [the helper and bounds](docker/README.md#bounded-ubuntu-apt-builds) (b.2i5).

---

## 0.20.0 (2026-12-24)

- Final release of the 0.20.0 release-candidate series, with the same runtime behavior and agent-director client as 0.20.0-rc.5. See the detailed changes in [rc.1](#0200-rc1-2026-12-17), [rc.2](#0200-rc2-2026-12-17), [rc.3](#0200-rc3-2026-12-22) and [rc.5](#0200-rc5-2026-12-23).

- **Breaking:** `reply` requires an explicit `reply_in` choice; CSCB requires Bun >=1.4.1. [Handoff Restart](docs/cli.md#handoff-restart) can continue another agent's Conversation and introduces version 2 `retired-keys.json`. Before downgrading to an earlier format, follow [Rolling back with a Handoff Binding](docs/migration.md#rolling-back-with-a-handoff-binding) and [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release).

- Install this release with agent-director 0.22.0-rc.6, matching the bundled client and the tested release candidate. The 0.19.0 serving floor and 0.12.0 client install-check minimum are unchanged. Follow [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery).

### Fixed

- Corrected the client-upgrade history in the rc.5 and rc.3 notes: rc.5 follows client 0.22.0-rc.3; rc.3 follows client 0.21.1 (GitHub #44).

### Waived for this release

- Two during-build model checks of the CSCB handoff model did not finish: `handoff_continuity` (safety) and `handoff_work` (liveness), covering queued-message order and delivery across a handoff. Neither found a violation, but neither explored its whole graph. The User (Gabe) approved shipping with both rows open on 2026-12-21 at 23:49 PT. A p1 follow-up makes the model small enough to finish both.
- Busy-store error wording: when agent-director's store is busy during the launch-home or Source read, Resume From returns a detail-free `ErrInternal` instead of a retryable error, and CSCB reports the handoff outcome as unknown. The refusal happens before any write, so rerun the handoff. The User (Gabe) waived this wording for the release on 2026-12-21 at 18:48 PT. A p2 agent-director Bug fixes it after this release.

---

## 0.20.0-rc.5 (2026-12-23)

- Durable acceptances arriving across event-loop turns while an earlier commit is in flight now share subsequent group commits, preserving queue order and durability (b.1uo).

- The bundled agent-director client moves from 0.22.0-rc.3 to the published `agent-director@0.22.0-rc.6` (GitHub release `v0.22.0-rc.6`), for Resume From Release, and this CSCB release now installs together with agent-director 0.22.0-rc.6: [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) stages and runs the `v0.22.0-rc.6` installer. The 0.12.0 Phase 1 and 0.19.0 Agent Delivery serving floors are unchanged, so 0.19.0 stays the minimum for server start and Bot Launches. The new client keeps its 0.12.0 install-check minimum, as [switch-over step 7](docs/migration.md#step-7-install-the-new-cscb-without-starting-it) says.

  Development only: the `/ci` base is now `cscb-ci-base:v20` with agent-director runtime 0.22.0-rc.6 (commit `fa63abac`), so each host rebuilds the base on its next `/ci`; see [the pinned-release check](docker/README.md#pinned-agent-director-release-check).

### Fixed

- Startup refusals, runtime stops and install-check host notes now name agent-director 0.22.0-rc.6 as this CSCB release's install pair, independently of the unchanged 0.19.0 Agent Delivery floor. The client's install-check minimum stays 0.12.0 (see [switch-over step 7](docs/migration.md#step-7-install-the-new-cscb-without-starting-it)). Follow [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) (b.41e).

- Development only: the multipart real-agent check now uses a shorter, identical payload on Claude and Codex with the existing small tag cap. It still verifies exactly three parts and a byte-exact read-back; normal message sizing is unchanged. (b.w3o)


---

## 0.20.0-rc.3 (2026-12-22)

- With [Handoff Restart](docs/cli.md#handoff-restart), a persona can continue another agent's Conversation while keeping its own Slack and agent-director identities. Use `clean_restart <bot> --from-agent <agent id>`. The `--from-agent` option is for Claude Code Personas, the only Personas this release supports.

  An agent ID may start with `-`. Write an ID that is `--server` or `--from-agent`, or starts with `--from-agent=`, as `--from-agent=<agent id>`.

  The CLI and server check the request before the CLI stops the bot. The server saves the time-limited request to disk and can relaunch the persona in the other agent's Conversation within its window, even if the CLI exits. The CLI reports whether it saw the handoff complete.

  A server refusal prints its reason and saves nothing. If the server gives no clear answer, the CLI says the request may still be saved and asks you to read the Original AD's `get` and `clean_restart.log` before you retry or restart anything. Only a reply from an older server, which acknowledges the persona alone, still asks for `clean_restart --server`.

  If removing a used request fails, a restart before the server's next successful write can still use it within its window. See [Handoff writes in `server.log`](skills/debug-slack-channel-bots/SKILL.md#handoff-writes-in-serverlog) for each write failure and its next step.

  If the bot runs the command itself, stopping its session ends the CLI. Check `clean_restart.log` and the persona's original `agent-director get` record using the [handoff diagnostics](skills/debug-slack-channel-bots/SKILL.md#handoff-restart-results).

  Before rolling back: an older CSCB release refuses every version 2 `retired-keys.json`, including one with an empty `handoffs` section, with `retired-keys-unreadable`. With CSCB stopped, check the record's format with a projection such as `jq '.version'`, never a print, then move only a version 2 record out of the state directory and restore the compatible backup, or none if the host had no record at upgrade, as [Rolling back with a Handoff Binding](docs/migration.md#rolling-back-with-a-handoff-binding) and [downgrade phase 3](docs/migration.md#downgrading-to-an-earlier-release) say. The backup lacks retirements recorded since the upgrade, so a persona retired since then may resume its retired conversation.

- Restart/recovery and startup own-row reads now retry brief agent-director store contention within the same logical read, so a transient `ErrStoreBusy` no longer defers recovery by a full retry round or skips startup row reconciliation (b.kgd).

- Development only: integration Tests 0, 14 and 16 verify recovery marks through confirmed agent-director store evidence, with strict caller checks and recovery trail records corroborating when retained. Failed scenarios retain bounded, masked AD trail and original shim/completion evidence before scenario-root deletion (b.3mw).

- Permission verdicts and notices now retain each message copy's original tool and input section, including its truncation or short payload-rejection summary, replacing only the buttons or previous status. Requests first seen after relay fallback or a recorded decision include their request section without buttons; rejected posts retry with the short section plus notice. Messages whose request text was already erased by an earlier version are not repaired (b.v34).

- **Breaking:** Every `reply` call now requires `reply_in`: `"channel"` for the main conversation (including a DM), or `"thread"` with `thread_ts` naming the thread. Missing/invalid choices, unnamed threads and `"channel"` with `thread_ts` are refused before posting anything. Files follow that choice; with `"channel"`, they post top level instead of under the first text message. `message_id` never selects a place. Update custom bot prompts and tool callers; see [Tools](docs/bots.md#tools).

- *Messages waiting* now gives down bots and old-life or upgrade-replacement waits a 2-minute grace, so a short restart can finish without that notice. The server-wide `messages_waiting_grace_period` is in seconds, defaults to `120`, and accepts `0` for immediate notices. Confirmed changes take effect at the next server start. Latched, invalid-flags and failed-kill holds remain immediate; other alerts keep their timing. See [Messages waiting](skills/debug-slack-channel-bots/SKILL.md#messages-waiting) (b.a4n).

- After an unclean stop, *Thread Memory changed while stopped* goes only to `box_admin_channel` and `server.log`, once per affected persona; when unset or equal to the persona's own Notice Destination, it goes to the log only. The other, changed wording keeps its persona destination and log. See [server settings](docs/server-settings.md#server-wide-settings) (b.qr3).

- Resume now handles AD's `ErrSessionInUse` refusal with the uncounted `session-in-use` retry cause, preserving the persona's row, conversation and queue. It never kills or attaches to the holder or starts a replacement in response. Covered reconnect defers through its existing retry owner.

  This needs AD executing the session guard: older AD retains the duplicate-session defect; older CSCB paired with guarded AD remains non-destructive but covered reconnect can reach its deadline and report `automatic reconnect disabled`. This refusal handling needs no further client-pin or AD-floor change. See [compatibility](docs/agent-director.md#resume-of-a-session-another-row-records) and [recovery](skills/debug-slack-channel-bots/SKILL.md#resume-refused-because-another-row-records-the-session).

- **Breaking:** CSCB requires Bun >=1.4.1. Server start refuses an older runtime with `cscb-bun-version-too-old`; upgrade Bun in the server launcher environment before starting. On Bun 1.3.x, a Slack post can be resent and malformed Codex config TOML is accepted. See [Prerequisites](README.md#prerequisites) (b.gkj).

- Development: the host-safety preload refuses `bun test` on Bun below 1.4.1 with exit 78, after its HOME check. Unit tests support jq 1.6 or 1.7.x and Bash 5.1 or 5.2; native-jq expectations follow the verified host version and name the prerequisite for missing or unsupported jq.

  The CI base and the AD-gate template pin Bun 1.4.4. See [Running the unit suite](tests/README.md#running-the-unit-suite) (b.gkj).

- Release operators: the collab1 operator now records `unlaunched` until launch is attempted and gives fixed recovery reasons for failed uploads, orphan `collab1-upload/` directories and missing `collab1-state.json`. Preserve those attempts and use a new empty sibling output directory, then `merge --collab1-dir`, following the [scheduler lanes procedure](docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run). An uncertain `starting` attempt remains collection-only with `--resume`; a never-started refusal advises checking remote `launch.log` only if present before using the same sibling-directory recipe (b.qms).

- The bundled agent-director client moves from 0.21.1 to the published `agent-director@0.22.0-rc.3` (GitHub release `v0.22.0-rc.3`), for Resume From Release, and this CSCB release now installs together with agent-director 0.22.0-rc.3: [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) stages and runs the `v0.22.0-rc.3` installer. The 0.12.0 Phase 1 and 0.19.0 Agent Delivery serving floors are unchanged, so 0.19.0 stays the minimum for server start and Bot Launches. The new client keeps its 0.12.0 install-check minimum, as [switch-over step 7](docs/migration.md#step-7-install-the-new-cscb-without-starting-it) says.

  Development only: the `/ci` base is now `cscb-ci-base:v19` with agent-director runtime 0.22.0-rc.3 (commit `e420dd8e`), so each host rebuilds the base on its next `/ci`; see [the pinned-release check](docker/README.md#pinned-agent-director-release-check).

### Fixed

- Development only: the apt helper collects phase completion status once and refuses a raw wait status of 127 or an unaccountable completion with `CSCB-APT result=invalid reason=phase-wait-failed`, exit 2. Individual supervising waits withhold their diagnostics, and terminal cleanup discards outstanding shell job notifications while preserving phase output and real group verification.

  Forked child processes no longer run the helper's EXIT cleanup or act on the parent's phase group or status storage. Source analysis and a deterministic native experiment establish the fork-to-exec mechanism for the `wait_for: No record of process` warning; the candidate's native fork-gate result and new Bash 5.1.16 plain/loaded 300×2 regression proof remain required. See [the helper contract](docker/README.md#bounded-ubuntu-apt-builds) (b.zj9).

- Development only: Ubuntu apt builds can finish when every mirror is slow but a progressing download is projected to finish within its hard allowance. An `update` or download-only `install` phase can extend its soft share once, using apt acquisition status; the 540 s total, later mirrors' reserves, explicit caps and stall checks still apply.

  Share rotation keeps completed and partial indexes, and successful NodeSource setup keeps its indexes; every attempt still requires a strict refresh. The informational `CSCB-APT attempt=<n> phase=<update|install> result=share-extended source=apt-status eta=<s.cc> remaining=<s.cc>` line records an extension. See [the helper and bounds](docker/README.md#bounded-ubuntu-apt-builds) (b.ief).

- Development only: the apt helper gives a KILLed process group up to 5 s to exit before starting the next mirror, ending verification as soon as no live member remains. With default bounds and two or three mirrors, cleanup allowance `G=11 s` and reserve per later mirror `R=41 s` leave work edges at 499 s for two mirrors and 458 s for three.

  The conservative build total is now `2 × (540 + 11) + 572 = 1674 s`, leaving 126 s below the 1800 s build cap. See [termination and reserve bounds](docker/README.md#bounded-ubuntu-apt-builds) (b.wbu).

- Development only: Ubuntu apt builds rotate on failure, insufficient apt-file progress or a network phase's fair share of the remaining 540 s invocation budget. When reserves fit, network and local phases also preserve later mirrors' turns, including termination time; tiny override budgets retain total-budget precedence. Mirrors stopped only for their share or reserve are retried after the others. Progress sums positive byte deltas and recognizes completed-file changes, so apt's file cleanup does not erase active setup work (b.89g). Package downloads and local installation have separate bounds; the optional update/download/setup caps are unset by default.

  See [the helper and bounds](docker/README.md#bounded-ubuntu-apt-builds) (b.2i5).

- Startup cleanup and permission polling now skip another server's labelled rows in a shared agent-director store. Every fresh/reused launch carries `cscb_server`, derived from its real state directory; resumed rows keep their labels. Rows from earlier releases without that label enter startup cleanup only when their persona is configured here; unconfigured persona rows stay untouched and unrecorded as retired, with a `reconcileOrphans: skipping row` log line. Rows without either server or persona labels retain their existing cleanup. For two servers under one Linux user, use distinct real state directories and persona keys, and upgrade **every sharing server**: an older server still ignores ownership. Same-key instances and the shared templates remain unisolated; see the [supported layout and limits](docs/cli.md#pid-file) (b.agu).

- Reconnect now retries after the per-persona agent-director call budget clears, including Typed input, covered resume and a fresh replacement launch. A locally blocked call produces no false refusal or unconfirmed-recovery notice, and an accepted covered pause is kept for the resume retry (b.tz7).

- Startup refusals, runtime stops and install-check host notes now name agent-director 0.22.0-rc.3 as this CSCB release's install pair, independently of the unchanged 0.19.0 Agent Delivery floor. The client's install-check minimum stays 0.12.0 (see [switch-over step 7](docs/migration.md#step-7-install-the-new-cscb-without-starting-it)). Follow [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) (b.41e).

- Release operators: `/publish promote` now creates a GitHub release after pushing the tag, using the prepared commit's version section in `CHANGELOG.md` and an install-pair line from its pinned agent-director client. Final versions use `--latest`; prereleases use `--prerelease`; existing releases are skipped.

  Before any push or publish, promote requires `gh` on PATH, valid version/notes/pin metadata in the prepared commit and one supported github.com push destination for origin; release lookup/create explicitly target that repository. GitHub release failure exits 53 and preserves the manifest for an operator retry; tag-push recovery also reruns promote. See the [release process](CONTRIBUTING.md#what-happens-during-a-release) (b.41e).

- Busy Send now warns when a missing or unreadable current or recorded-send transcript, or invalid JSONL within the send window, blocks a previous Typed send. Without a valid read or a full receipt, the hold will not clear on its own. Check the bot terminal, resolve any draft and, if the same head is still stuck, follow [Held legacy input](docs/troubleshooting.md#held-legacy-input) to run `abandon-message` (b.ebb).

- Fixed Busy Send retaining a previous Typed send because of completed transcript damage entirely before its send window. Damage inside or straddling the window still holds the send; a full receipt still records delivery (b.8ss).

---

## 0.20.0-rc.2 (2026-12-17)

- Each persona now has its own generated prompt file at launch. It can override `append_system_prompt_file` and `system_prompt_mode` independently. Confirmed own and inherited changes keep the instance and apply at its next launch, subject to [resume timing](docs/reload.md#when-next-launch-and-server-wide-changes-take-effect).\
  With `fresh_system_prompt` set to `true`, a conversation started by an earlier release still reads the Shared Prompt File on resume. The Shared Prompt File contains the tag description plus the readable server-wide file when the applied top-level mode is `append`. The persona’s own settings take effect at its next fresh conversation.\
  With `fresh_system_prompt` set to `false`, a resumed conversation keeps its prompt until the next fresh conversation.\
  To switch every persona now, set `resume_enabled` to `false`, preview and confirm the change, then verify the value in `config.json.last-applied`. From a terminal, run `claude-slack-channel-bots clean_restart --server` to start fresh conversations for all personas. Then restore `resume_enabled` to `true` and confirm the change for the next server start (see [server restart](docs/cli.md#clean_restart---server)).

- Added *Handover held*: one alert after a covered `handover_in_progress` wait with pending Turn Start lasts more than about 15 minutes, and a clear line afterward. Notices name the persona, hold duration, held count and human restart remedy. Optional server-wide `box_admin_channel` adds a second destination; unset keeps only the persona destination. See [Handover held](docs/troubleshooting.md#handover-held) (b.j75).

### Fixed

- Typed delivery now reports `relay-fallen-back` or `relay-held` when agent-director refuses input behind a permission request, with a delivery-specific log instead of a misleading reconnect diagnostic. Messages stay queued with the existing retry backoff. Fallen-back permission notices direct a human to inspect and answer or record the answer through agent-director; answering outside agent-director alone can leave delivery held.

  See [Delivery stuck](docs/troubleshooting.md#delivery-stuck) and [permission recovery](skills/debug-slack-channel-bots/SKILL.md#agent-director-permission-recovery) (b.x8y).

- Busy Send now warns when a missing, unreadable or malformed current or recorded-send transcript blocks a previous Typed send. Without a valid read or a full receipt, the hold will not clear on its own. Check the bot terminal, resolve any draft and, if the same head is still stuck, follow [Held legacy input](docs/troubleshooting.md#held-legacy-input) to run `abandon-message` (b.ebb).

- Fixed a server freeze. When a covered reconnect reused a finished agent-director session while another launch for the same persona settled first, CSCB kept treating the persona as having a launch in flight forever: later launches made no agent-director call and a live-row launch could freeze the whole server. Each launch now releases only its own in-flight registration (b.ysn).

---

## 0.20.0-rc.1 (2026-12-17)

- Personas can set `queued_ack_reaction` and `ack_reaction` independently to a nonempty emoji name or JSON `false` (Off); omission inherits the matching top-level default. Confirmed own or inherited changes apply at the persona's next Launch or the next server start, whichever comes first, keeping the bot running and connected with its conversation at confirmation. Before downgrading to a loader without these persona keys, follow the [downgrade precaution](docs/migration.md#downgrading-to-an-earlier-release).

- After a downgrade to 0.19.5, the immediately preceding release, every message this release accepted stays deliverable and replays there, including messages accepted while their persona's queued reaction was Off; 0.19.5 may add its own queued reaction to those. After upgrading again, a queued reaction 0.19.5 recorded on a message counts as that message's own, so the usual cleanup removes it. This holds for 0.19.5 only and lifts none of the queue restrictions in the [downgrade precaution](docs/migration.md#downgrading-to-an-earlier-release).

- Release operators: the scheduler lanes' Codex part now runs on `gmahoney-test2` with that host's own login; `/ci` memory preflight falls back to the process's own cgroup when the namespace root has no `memory.max`; image builds also accept containerd manifest targets. Burst isolation now defaults to `exclusive-per-host`, pinning each exclusive batch to `gmahoney-test` or `gmahoney-test3`; unpinned modes remain explicit options. Use the operator entry and pinned SSH configuration described in [scheduler lanes](docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run) (b.r8k).

- Release operators: scheduler bursts now run only through the exclusive batch kits. `sched-lanes` runs `test-1`, all 17 bursts and `test-31` last in one 5-CPU job; selected timing work uses `sel-bursts`. Finish old seventeen-burst-job run directories with their original kit.

  The AD gate uses one exclusive 5-CPU timing batch per release/role through one invocation-wide slot, checks actual exclusivity and retains up to 1 GiB of output. Timing qualification requires a complete runner SHA-256 in `REVIEWED_TIMING_RUNNER_SHA256`; supporting another runner requires full review and a hash update. Its approximate shard-choice estimate now includes serialized timing work.

  The ACK limit remains 3,000 ms. See [scheduler lanes](docker/README.md#the-scheduler-lanes-lane-2b-and-the-heavy-run) and [the AD release gate](docker/README.md#the-ad-release-gate) (b.4uo).

- Fixed Busy Send holding a previous Typed send indefinitely because unrelated older transcripts had been removed or could no longer contain its receipt. Current and recorded-send transcripts remain required; a decided receipt records delivery or permits one covered resend. The `covered-legacy-held` log now distinguishes `receipt-incomplete` from `receipt-unavailable` and identifies incomplete candidates and reasons. See [Held legacy input](docs/troubleshooting.md#held-legacy-input) (b.ehq).

- Release operators: `/publish prepare` now runs `SR-2.8` before Phase 1 preflight and requires an unsandboxed shell with Docker daemon access. Prepare requires the pinned base to exist; `/ci` may still build an absent base. `BASE_RECORD_READ_FAILED` now names the image, operation and cause, with distinct Docker-unreachable and "base image absent; build it" recovery; see [the pinned-release check](docker/README.md#pinned-agent-director-release-check) (b.htp).

- The bundled agent-director client moves from 0.19.1 to the published `agent-director@0.21.1` (npm `latest`, GitHub release `v0.21.1`), and this CSCB release now installs together with agent-director 0.21.1: [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) stages and runs the `v0.21.1` installer. The 0.12.0 Phase 1 and 0.19.0 Agent Delivery serving floors are unchanged, so 0.19.0 stays the minimum for server start and Bot Launches. Development only: the `/ci` base is now `cscb-ci-base:v16` with agent-director runtime 0.21.1 (commit `d5a80380`), so each host rebuilds the base on its next `/ci`; see [the pinned-release check](docker/README.md#pinned-agent-director-release-check).

### Fixed

- Resumed conversations survive named restarts even when the connection-triggered agent-director read stays pending, is refused or arrives late. Named `clean_restart` now requires a PID-matching `server.port` and one server acknowledgement per selected bot before any stop. An acknowledgement during an outstanding resume reply applies only to that same resume on success; invalidation never exempts a later unrelated resume. Missing/refused/invalid acknowledgements or a 30-second timeout per bot stop nothing.
- Connected resumes that end without an observed live agent-director answer count as neither success nor failure and never authorize a fresh conversation. Two ambiguous ends, or two silent ends with unresolved ambiguity, hold automatic recovery with `resume-outcome-unobserved`, keeping the conversation. The hold has no automatic re-check; after review an operator uses `clear-latch` to reset both streaks and failures before retrying. Silent-only resumes keep the two-end fresh fallback and the five-failure restart cap is unchanged. See [resumed-launch recovery](skills/debug-slack-channel-bots/SKILL.md#a-personas-resumed-launch-ends-before-it-reports-in) (b.tht).

- Signal shutdown now gives already-typed queued messages one shared window of up to three seconds for a guarded Enter before connections close, including the server stop before `stop --stop-bots` and `clean_restart --server`. Unsubmitted work stays queued for receipt checks and redelivery after restart. The metadata-only `typed-shutdown-settle` lines report the attempt; shutdown waits for no whole turn (b.63q).

---

## 0.19.5 (2026-12-13)

- Install instructions now judge postinstall by `config.json` and `slack-mcp.json` on disk, tolerate harmless Bun trust refusals, and give a direct `bun run postinstall` fallback for every supported Bun version. Startup prerequisites also use this file check; see the [registry install runbook](docs/registry-install-runbook.md) and [current-install procedure](docs/migration.md#upgrading-to-per-bot-agent-delivery).

- Busy Send now defaults to receiving mid-turn messages at the next main-agent tool boundary. Set per-persona `busy_send_timing` to `"after_turn"` to keep turn-end delivery, or `"next_step"` for the default. Confirmed changes apply at the next fresh start or resume and keep the Conversation. See [configuration](docs/configuration.md) and [migration](docs/migration.md).

- Local `abandon-message` remains allowed for an eligible covered Busy Send item agent-director holds or whose admission is unknown. That copy may still arrive; CSCB will not retype it. Abandonment is durable, keeps text/history permanently and lets later work proceed under normal gates; it does not cancel agent-director's copy; see the [CLI limit](docs/cli.md#claude-slack-channel-bots-abandon-message-persona-ts) and [operator procedure](skills/debug-slack-channel-bots/SKILL.md#abandoning-a-stuck-head).
- Confirmed valid-to-valid `agent_delivery` changes take effect at the Bot's next Launch, with the running session kept until then and its Conversation kept. The preview names both values and the concrete `claude-slack-channel-bots clean_restart <bot>` command to apply it at once; a change back before Launch uses the value confirmed last. See [reload effects](docs/reload.md#what-a-confirmation-applies).
- **Breaking:** server start and Bot Launches require agent-director 0.19.0 or later. `ad-below-agent-delivery-floor` is fatal at start and stops the server on runtime re-check; install-check and publish preflight remain diagnostic, passing a client-admitted older binary with a note. This CSCB release and agent-director 0.19.0 install together in one coordinated install step: [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery).
- **Breaking:** every Claude Bot requires its own `agent_delivery`, either `"typed"` or `"busy_send"`, with no default or server-wide value. A missing or invalid value refuses only that Bot while other Bots run; the nonfatal `persona-agent-refused` diagnostic names it. Confirmed same-identity refusal closes Slack/MCP service while keeping its running session and Conversation; confirming a valid value restores service through ordinary checks with current credentials, then resumes queued work in order. A compatible matching Typed (uncovered) live session reconnects without Launch and keeps its worker; a covered live session uses [ordinary covered reconnect](docs/agent-director.md#delivery-and-reconnect-compatibility), keeping the same Conversation with one replacement worker. See [reload effects](docs/reload.md#what-a-confirmation-applies), the [refusal and remedy](skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused), and prepare with [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery).
- The bundled agent-director client moves from 0.18.8 to the published `agent-director@0.19.1` (npm `next`, GitHub pre-release `v0.19.1`); the 0.19.0 serving floor is unchanged. Development only: the `/ci` base is now `cscb-ci-base:v13` with agent-director runtime 0.19.1 (commit `67c534c1`), so each host rebuilds the base on its next `/ci`; see [the pinned-release check](docker/README.md#pinned-agent-director-release-check).
- Guided Setup asks each new Bot's Agent Delivery and lists existing Bots missing `agent_delivery`.
- Running Bots use their own Agent Delivery: `typed` types messages into the terminal; `busy_send` holds them for hand-over when ready. Every fresh, reused and resumed Launch states the Bot's current applied choice, including reconnects and `clean_restart`; changing only that choice does not select a fresh Conversation.

  Startup installs both `slack-channel-bot` and `slack-channel-bot-typed`, and memory-rule refresh addresses both. See [message delivery](docs/bots.md#how-a-persona-receives-messages) and [Launch construction](docs/architecture.md#server-managed-startup-event-1).
- `ErrDeliveryMissing` and `ErrDeliveryUnsupported` are non-transient launch failures with name-only diagnostics and the existing counted-failure recovery. See [missing delivery](skills/debug-slack-channel-bots/SKILL.md#errdeliverymissing) and [unsupported delivery](skills/debug-slack-channel-bots/SKILL.md#errdeliveryunsupported).
- Before going back, remove `busy_send_timing` together with `agent_delivery` from every Bot in one `config.json` edit, preview and confirm on the running timing-capable release; verify `config.json.last-applied` holds neither key before an earlier loader reads either file. The 0.19.4 bridge already rejects timing; 0.19.2 and earlier also reject delivery. Roll back agent-director and CSCB together, never CSCB alone; follow [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release) for the bridge-loadable baseline, timing-intent restoration and re-upgrade. Its queue-format restrictions and other precautions still apply.

### Fixed

- Development only: `cscb-ci-base:v13`, scheduler lane/heavy/Collab1 contexts and AD gate contexts use `docker/ubuntu-apt-install.sh` for bounded Ubuntu apt fail-over, with per-file mirror fallback, rotating priorities and interrupted-dpkg recovery. The base tag changes while runtime/client `0.19.1` identities stay unchanged; the TLA job image stays unchanged (follow-up b.4ix). See [the helper and bounds](docker/README.md#bounded-ubuntu-apt-builds) (b.jjf).
- Development/release operators: `/ci`, sched-lanes admission and `/publish prepare` now verify the exact pinned published agent-director release, allowing a GitHub pre-release and npm `next`. A newer AD release no longer blocks an older published pin; all integrity and cached-base checks remain required. See [the pinned-release check](docker/README.md#pinned-agent-director-release-check) (b.gwp).
- `stop --stop-bots` and both forms of `clean_restart` now use a fenced conditional pause only for a covered row that is not `pending`, when supported, with bounded plain fallback within the existing teardown time budget; only a covered waiting/turn-refusal plain fallback emits a warning, while uncovered, pending or unknown-coverage rows and older or unverified versions retain their silent plain initial pause, and an `agent_not_covered` fallback is silent. The `wait_turn_raced` info line now describes an unconfirmed hand-over, while delivery mapping and automatic resend behavior remain unchanged. A kill, agent crash/OOM, host restart or plain pause during hand-over can still lose a message CSCB records as delivered; see [teardown](docs/cli.md#what-the-command-prints-when-a-bot-cant-be-stopped) and [diagnostics](skills/debug-slack-channel-bots/SKILL.md#other-lines-you-may-see) (b.kik)
- Busy Send now hands queued items and parts to agent-director in order without waiting for earlier deliveries. Bursts arrive together at the next main-agent tool boundary (`next_step`) or turn end (`after_turn`), within agent-director's prompt-size limit. Typed keeps one item in flight. Lost replies, restarts and delivery switches retain per-item custody; an Order Break notice reports when a safely resent earlier message may arrive after later work. See [message delivery](docs/bots.md#how-a-persona-receives-messages) and [recovery](skills/debug-slack-channel-bots/SKILL.md#delivery-order-changed) (b.zww).
- A plain Typed send can enter Busy Send at the new Launch when both sessions are known, with no unknown outcome or retained input-custody block (SR-5.2). In the same conversation, once a later Launch is reported, CSCB records a full receipt as delivered or resends once if a complete readable transcript has no receipt. Its durable intent prevents a second resend after restart. CSCB holds the send only while its receipt is undecided or its outcome is unknown; it checks an undecided receipt again and recovers it itself when the read decides. Only an unknown outcome needs the Operator. A receipt can miss a late take-in by an old process, so this recovery can still duplicate a message (SR-5.6). See [Held legacy input](docs/troubleshooting.md#held-legacy-input). Abandonment can now select the first eligible unresolved Post Hold, excluding Memory Holds. For an item already handed to agent-director or whose admission is unknown, its notice says CSCB stopped delivering it and it may still arrive; text/history stay retained (b.zww, b.cy9).
- Every Typed or Busy Send head stalled for 300 seconds without delivery progress now raises one *Delivery stuck* notice naming the head's Slack timestamp and reason, including `turn_running`, preparation failures and safe error classes. Existing notices take precedence when they report that head first; later progress rearms reporting. A still-stalled head reports once more after a CSCB restart, with durable covered blocks repeating their blocked notice at the first check. See [Delivery stuck](docs/troubleshooting.md#delivery-stuck) (b.sj1).
- The held-legacy blocked notice names the Slack timestamp and points to [Held legacy input](docs/troubleshooting.md#held-legacy-input). It spells no operator-only command. For an undecided receipt it says CSCB keeps the queued message and checks it again; only an unknown outcome says CSCB will not resend automatically and needs the human terminal/draft check (b.sj1, b.cy9).
- Healthy launches and resumes no longer raise a false `Held: launch start not recorded` notice during agent-director's settle window. A reported-in row clears an existing hold immediately and wakes queued delivery; messages stay queued while held.

  The notice describes the confirmation and clear conditions without asserting an old-writer cause. The maintained [post-install check](docs/migration.md#step-10-start-the-new-cscb) explains the settle window.
- Latch re-checks continue when a hold begins during an automatic retry, so CSCB can recover the persona after the cause clears without a server restart. Accepted recovery timers and handoffs also continue after their initiating retry ends (b.8mu).
- An early tool call after native MCP re-initialization now waits up to 15 seconds for its own session to map, allowing the original reply to proceed when mapping completes within that wait. Successful reconnection cancels the pending restart timer, clearing stale restart-pending status while preserving failure history; unmatched sessions remain refused (b.a4b).
- Bots are now told to handle CSCB `<channel>` tags delivered inside agent-director hook output or a task notification as ordinary messages, even when Claude Code shows the delivery as a hook error. This covers messages reaching a covered Busy Send Bot; see [message delivery](docs/bots.md#how-a-persona-receives-messages).
- After one transient agent-director refusal that confirms no input started, CSCB retries a typed message in about 1 second instead of 5 seconds; repeated refusals retain the existing backoff (b.yqh).
- Development only: failed heavy real-agent scenarios now retain redacted server and agent-director shim logs plus queue and receipt-history journals before cleanup, so delivery refusals can be diagnosed (b.yqh).
- When a message's text preparation, such as a delayed Slack name lookup, finishes while delivery is already in progress, CSCB now types it at once instead of waiting about 1 extra second on agent-director 0.18.x (b.aaa).

---

## 0.19.4 (2026-12-06)

- The setup wizard now recommends creating and configuring each persona's Slack app with an app configuration token and the manifest APIs, and exporting/updating existing apps before a manual reinstall. Manual app creation remains available. The docs explain token powers, the 12-hour lifetime and refresh, and terminal-only private token files; no token goes into chat. See the [Slack app setup](skills/setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install) (b.m8j).

---

## 0.19.3 (2026-12-05)

- Optional per-Bot `agent_delivery` accepts `"typed"` and `"busy_send"` on 0.19.3, with no effect on the Bot or its running session; its Conversation is kept. The next release requires it on every Claude Bot and uses it from that Bot's first Launch there. Add the key, read the preview and confirm before upgrading: [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery).
- Before downgrading to 0.19.2 and earlier, remove `agent_delivery` from every Bot and confirm on 0.19.3; verify the applied record no longer holds it. The [maintained downgrade procedure](docs/migration.md#downgrading-to-an-earlier-release) adds this preparation; its queue-format restrictions still apply.

### Fixed

- CSCB now drops the starter's `CLAUDE_CONFIG_DIR`. To select a particular Claude account, set the persona or top-level `claude_config_dir` explicitly. See [Next-launch settings](docs/configuration.md#next-launch-settings) for the unchanged limits from existing tmux globals and saved agent-director rows.
- Covered reconnect now recognizes `exit_uncertain`, samples repeated pause refusals in `server.log` and raises one notice while keeping queued messages and retrying at up to 60-second spacing, without automatic kill. Disabled attempts count under startup `not reconnected`, without launch success, failure or `retrying`. For the restart remedy, use `clean_restart <bot>`; at `session_restart_delay: 0`, use `clean_restart --server` (server and all bots), since named restart stops nothing. See [causes, cadence and recovery](skills/debug-slack-channel-bots/SKILL.md#repeated-conditional-pause-refusals) (b.1w4).
- Covered delivery now recovers from an `unknown` lookup by repeating the identical caller/request pair and message, up to five dispatched repeats, waiting 5/10/20/40/60 seconds after each failed repeat completes. Transient readiness/read failures wait without spending the budget or posting a blocked notice. An uncovered row, unavailable fixed text or exhausted budget posts at most one no-automatic-resend notice per pair; this process then makes only 60-second lookup checks for that pair, even if coverage returns. Uncertain repeats never authorize a new request ID or legacy input (b.b7m).
- Covered personas can reconnect after a server restart or an agent-director delivery route loss by conditionally pausing and resuming the same conversation, including with `session_restart_delay: 0`. Recovery requires a matching busy-send client and agent-director 0.19.0 or later; the bundled 0.18.8 client keeps the persona-restart fallback. If resume has no current transcript, the same persona comes up fresh through the normal recovery path, with the usual diagnosis for a missing transcript. An uncertain resume gets one minute of reconciliation checks, then one unconfirmed-recovery notice and no further automatic reconnect attempts for that conversation; check `server.log` before restarting the persona. Held messages retain their original delivery identity until agent-director explicitly permits a new one after conversation replacement. New persona launches also retain their scoped tool permissions in saved arguments for resume (b.6hj).
- Messages sent through agent-director's covered busy-send path no longer wait an extra second after their text is prepared (b.9ty).
- A Slack API write that times out or fails in transit is no longer resent automatically, so a bot no longer double-posts when Slack answers slowly; rate-limit waits and read-only calls still retry. When a `reply` part's outcome is unknown, the tool sends no further parts and says the part may already be in Slack; check with `fetch_messages` before resending. A permission prompt whose post has an unknown outcome is still posted again, so it may appear twice; answering either copy resolves the request (b.sh3).
- A reconnect whose `/mcp reconnect` text was refused by the per-bot agent-director call budget is no longer counted as done, so the bot is no longer left cut off from Slack; the next attempt types the full command before Enter (b.6ik).

---

## 0.19.2 (2026-12-03)

### Fixed

- Refused delivery text calls now write a metadata-only `[slack] delivery:` outcome/class line for validated `not_started`, `ErrSpawnNotInteractive`, `ErrSpawnNotFound` and `ErrInvalidFlags`, once per kind per item/part episode. Messages stay queued and retry behavior is unchanged; Enter and reconnect handling are unchanged (b.2hb).
- `/ci` and release preparation now use the existing `gh` sign-in when GitHub refuses anonymous access, preserving strict latest/provenance validation. See [sign-in setup and failure recovery](docker/README.md#pinned-agent-director-release-check) (b.jgg).
- Reduced repeated work and event-loop stalls during bot assignments and writing reload review ticks by avoiding reparsing, cloning or revalidating retained attempts; idle ticks do no whole-authority work. Ordinary membership scan pages and inventory completion avoid repeated processing of unchanged personas and configuration; inventory completion without absence or recovery effects avoids copying unchanged membership data. Synchronous byte emission and durable whole-file writes still block the event loop in proportion to retained history (b.o83).
- An operator can now use `abandon-message` to stop delivery of one stuck head, keep its text and history, notify the sender and let later work proceed. This is a manual action with no automatic expiry or retry cap; check the bot's terminal for a leftover draft first. See the [CLI reference](docs/cli.md#claude-slack-channel-bots-abandon-message-persona-ts) and [recovery procedure](skills/debug-slack-channel-bots/SKILL.md#abandoning-a-stuck-head) (b.6cg).

  Once the state directory contains `abandoned` records, do not use it with a CSCB release that cannot read them: it quarantines the abandonment and re-offers the retained message. Draining or compaction does not make that downgrade safe; see [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release).
- Messages containing invisible Unicode characters, NFC composition sequences, paragraph separators or literal `<pasted_content>` text now escape those native-input rewrites before delivery, including sender/channel names, attachment filenames and other tag attributes, so an exact receipt can confirm them without repeated delivery blocking later messages (b.88t).
- test-23 no longer fails intermittently with "cscb_relabeltwo read 'missing at row_version 3' at its clearing event": each relabelled leg's store read is now taken after its last still-latched round and before the harness's events, so a missing mark from any `list` (CSCB's own included, from agent-director 0.18.0) cannot race it. Test-only (b.88t).
- test-39 no longer reports "Text fidelity case retyped" when agent-director refused a text send, typing nothing, and CSCB's retry typed it once: the no-retype audit excuses a send only inside its own attempt's journal `sent` and `refused` window, still requires exactly one typed send, and now also requires exactly one exact transcript take-in per part. Receipt audits time typing and check the delivery log against the typed send, not a refused one. The heavy leg's Codex recovery checks (no-retype, Enter and retype) count text calls by the same rule; the crash recovery check keeps the refusals observed before its queue restart, which startup compaction removes. Test-only (b.88t).
- test-37 no longer fails intermittently in two places. After each server restart it waits until the Slack stub records a socket for the persona opened since the stop and not closed before sending a DM, instead of the push being refused with `no-open-socket`. Its gate-held reconnect case (session lost while a delayed Enter holds the typing gate) now fails if `/mcp reconnect` is typed inside the hold. After the hold, besides CSCB typing the reconnect, it accepts the native client re-initializing its MCP session itself, in which case CSCB rightly types nothing, but only when the server log shows no CSCB reconnect in the window and the persona's new session connected after the hold and before the item's text, judging each log stamp as its whole millisecond against the harness's finer times. The other reconnect cases still require a typed reconnect. Test-only (b.88t).
- The `dialog-hold` notice no longer says a subagent's denied permission prompt always stays held until the bot ends. It now says a Codex subagent's does, and from agent-director 0.18 a Claude subagent's clears when that subagent stops; the [debugging skill](skills/debug-slack-channel-bots/SKILL.md) says the same (b.88t).
- Development only, caused by the agent-director 0.18.8 pin (b.bvq): test-101's dialog-hold leg now asserts agent-director 0.18's behaviour. The Deny is sent only once the subagent's request is past its recorded second, since agent-director's turn-end proof covers only requests created before the second its hook starts. After the denied Claude subagent settles, the denied request must be proven gone at turn end and the waiting row must hold no unproven request; the next DM must then be delivered with no `delivery-stuck` line. The kill and recovery leg now has a DM accepted while a pre-allowed `sleep` is running, kills, and requires that DM still durably open after the kill with the server stopped, so only recovery can deliver it. test-32 pre-allows the router's `react` and `edit_message` for its personas and tells them to call no other tool, so an unrequested acknowledgement cannot leave an unanswered permission prompt; reply stays allowed only by CSCB's launch pair. Its AC76 admission now names a persona at a prompt or otherwise not waiting or working as `ad-state:<state>` instead of `life-changed`, and on timeout records the persona's agent-director row, at most 20 requests per list with totals, read within 10 seconds and captured up to 1 MB (b.88t).
- Recorded uncertain agent-director input (`ErrSubmissionUnconfirmed`) pauses automatic input for the affected persona. A queue `submission-blocked` record with reason `ad-input-unconfirmed`, or an `ad-input-holds/<hash>.json` record at step `uncertain`, keeps custody across CSCB restarts; unreadable/invalid holds stay fail-closed. An observed fresh spawn with a new session or resume after AD reported `missing`/`ended` releases the hold into receipt-guarded recovery.

  A CSCB-only restart on the same live launch stays held. For manual recovery, stop CSCB, follow "Unresolved ordinary input" in the "Operator actions" section of agent-director's README, remove only the reviewed hold at its reported path, and restart. A persona agent never removes its own record; see [recovery, release evidence and the two notices](skills/debug-slack-channel-bots/SKILL.md#uncertain-input-and-retained-delivery).
- Ordinary in-flight work with no recorded AD uncertainty recovers after a crash between text and Enter or during retry: CSCB checks receipts and AD state first, then uses guarded recovery Enter and retype with backoff. Plain `text-intent`/`enter-intent` records are cleared at startup. If CSCB crashes after AD returns uncertainty but before its first durable write, the item can fall back to this receipt-guarded recovery, with a possible duplicate.

  Startup clears a delivered-item hold only with a surviving delivered part or matching retained reminder proof; once reminder proof expires after 24 hours and no part survives, the documented operator step is required. `<hold path>.released` and queue reasons `ad-input-launch-finished`/`ad-input-new-launch` preserve observed launch release, not delivery proof; retained queue recovery remains separate from manual control-hold removal (b.bvq).
- Development/release operators: `/ci` now FAILs stale AD runtime/client pins, digest mismatches, failed latest lookups and mismatched cached bases. `/publish prepare` freshly rechecks the same evidence after preflight, before any version change (`SR-2.8`, exit 16). There is no override, warning or offline path.

  Runtime/client pins are 0.18.8 in `cscb-ci-base:v11`; the host floor remains 0.12.0. The [maintained switch-over check](docs/migration.md#step-7-install-the-new-cscb-without-starting-it) now describes that independent client minimum; the frozen runbook copies are unchanged. Update verified pins and rebuild the base for drift, or restore lookup access and retry later; see [failure codes and recovery](docker/README.md#pinned-agent-director-release-check) (b.bvq).
- Bursts of first-time thread mentions share durable queue commits while replies in the same thread still wait for its join. Thread Memory maintenance yields between bounded writes and defers briefly during an acceptance backlog, and post-ack preparation leaves room for replies and hold resolutions. The AD release gate submits burst shards one at a time across releases and candidate/reference roles (b.gkw).
- Development only: burst-driver shards (test-44, 45, 48 and 51–64) now use `shard/server` (the CSCB server alone, 2 CPUs), `shard/driver` (0.9 CPU) and `shard/harness` (runner, scripts, Slack stub and persona stubs, 1 CPU). Each container gets 5 CPUs; the entrypoint refuses fewer than 4.9.

  Known cost: a full `/ci` run now admits 2 shards instead of 3 on the 12-CPU budget, increasing wall time. Ordinary shards and selective runs without burst-driver scripts are unchanged; see [admission](docker/README.md#admission-memory-disk-and-cpu) (b.gkw).
- A Slack Allow or Deny click that agent-director refuses with `ErrNoOpenPermissionRequest` is no longer dropped silently. CSCB logs one `ErrNoOpenPermissionRequest from decide` line and replaces the prompt's buttons with "*Permission* — click not applied: agent-director refused it (no open request it will answer); watch this prompt for its verdict or a pane notice", leaving the prompt tracked for its later verdict or pane fallback notice. On agent-director 0.18.0 to 0.18.7 this is what a background subagent's prompt shows once the main agent's turn has ended; see the [permission recovery entry](skills/debug-slack-channel-bots/SKILL.md#agent-director-permission-recovery) (b.ya4).
- Development only: the AD release gate's job image now holds the earlier-CSCB downgrade fixture the gated tag's `docker/Dockerfile.test.base` pins (0.18.0 for v0.19.x), so test-47 can run in the gate. `prepare.sh` packs it, fails unless it matches the tag's pinned SHA-256 and version, and records it as the manifest's `cscb_downgrade`; the image build installs it once as test-47 does and proves that install repeats with no network; see [The job image](docker/README.md#the-job-image). Test-47's case D turns reply reminders off (`stop_hook_bootstrap: false`), as test-29 does, because a reminder would take a manual receipt meant for a real item, more often on agent-director 0.18. Its drain's receipt evidence now goes to stderr, so a failed run's log names the open items. Test-19's missing-row check now bounds CSCB's mark call by the return time of the watch read that first saw the row missing, on every agent-director release; it used that read's start before 0.18.0, and its start plus one second from 0.18.0. The gate now submits each shard holding a burst-driver script (test-44, 45, 48 and 51–64) of a tag whose entrypoint splits the driver's CPU with `--cgroups writable` and that tag's own CI burst-shard CPUs (4 for v0.19.1, 3 for v0.19.0, from the tag's `scripts/ci-run.ts`, recorded as the manifest's `burst_driver`), so those scripts' `driver-cpu` verdict can pass; at v0.19.x every shard of a full gate holds one in practice, any other shard is submitted as before, and `report.md` and `verdict.json` show each shard's CPUs and cgroup setting (b.ya4).
- Development only: on agent-director 0.18 and later, the integration helper `ad_mark_caller` now prints every call that could have made a missing mark, not the latest one, since agent-director stamps the tick after it commits the mark; tests 14, 16, 17, 19, 21, 23 and 28 now require their check of the mark's caller to hold for every such call. Test-19's missing-row check drops calls started after the first missing read returned, and test-23's absent-pane check passes only when the mark was written before the round's status began or the status is the only call that could have made it (b.mve).

---

## 0.19.1 (2026-11-19)

### Fixed

- The startup sweep supports light agent-director `list` results by reading each applied persona's own `cscb_<key>` row with `get`, live or finished, and reading a stray only just before its kill when a directory hold needs it. Kept pre-persona rows are never named by a CSCB call; strays swept without holds get no `get`. Failed or incomplete reads keep live persona rows and record `orphan-cleanup-read-failed`; vanished rows are never killed. The client remains pinned to `agent-director@0.12.0` (b.e9v).
- CSCB removes inherited `AGENT_DIRECTOR_INSTANCE_ID` from its process and child environments, so launching or resuming personas does not parent them to the session that started CSCB. Ordinary host variables still pass through. Existing live rows are unchanged; their parent clears on the next resume or reuse (b.z5q).
- While agent-director `list` keeps failing, the permission poller logs `list failed` once per failure episode instead of every second, and logs `list recovered` once when `list` succeeds again. Starting or stopping the poller resets the episode (b.f3i).
- A membership revalidation cancelled by a persona's socket reopen stays log-only as `superseded`, with the normal retry, so a routine reconnect no longer posts a false membership warning and recovery pair. Genuine installation failures still report `installation-unverified` (b.7n7).
- The [switch-over post-install check](docs/migration.md#step-10-start-the-new-cscb) discovers pending IDs with agent-director `list` and reads each instance's launch start through `get`.

---

## 0.19.0 (2026-11-18)

### Breaking changes

- Follow the one manual procedure in [Upgrading from 0.18.x](docs/migration.md#upgrading-from-018x) before starting this release. `allow_invited_channels` and each persona's `invited` now cause load errors naming `channel_mode` and `permission_prompts` as their replacements, in both `config.json` and `config.json.last-applied`. There is no automatic conversion.
- `channel-delivery.json` is ignored. Keep it until rollback is no longer wanted, because the previous CSCB reads it; use the preserved copy only as a manual reference for the upgrade.
- Every existing Slack app needs one manifest update and reinstall, including the `member_joined_channel` and `channel_left` events and the `channels:read` and `groups:read` scopes. Record and read back verification for the current installation as [Update and reinstall an existing app](skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app) describes. New manifest installs need no extra reinstall; ordinary restarts need none.
- The destination loop guard is removed: a persona's delivery value applies as written in another persona's destination channel. Review [delivery values and loop warnings](docs/channel-modes.md#delivery-values-in-both-modes).
- A verified leave removes the channel entry, including an operator-assigned choice. A later newly verified join without a choice starts at `off` in strict or `mentions` in open; an intervening explicit future preference is preserved. After kicking and reinviting an app in strict mode, reassign a non-off choice to resume listening if the old choice was removed; see [Channel modes](docs/channel-modes.md#delivery-values-in-both-modes).
- Channel joins are recorded in both modes, including new strict entries at `off`; duplicate joins preserve choices. Strict listening now requires current verified membership as well as a non-off shared choice. Open-discovered Slack Connect memberships may already have `mentions` saved and become eligible in strict; review the [external-audience warning](docs/channel-modes.md#turning-open-mode-on-or-off) before switching.
- The new `off` delivery choice suppresses channel intake; ordinary strict channel tools refuse `off` entries. Configured permission prompt/notice posting remains a separate exception, and permission responses remain supported; see [Tools](docs/bots.md#tools) and [Permission prompts in both modes](docs/channel-modes.md#permission-prompts-in-both-modes).
- `set_channel_delivery` callers must now create and retain `attempt_id` before submission and supply `intent`: `assignment` for a fresh choice, `retry` with the original identifier/channel/value to read its outcome without assigning again. Fresh assignments are refused in strict mode; authorized retained historical readback remains distinct from a new write. See [Tools](docs/bots.md#tools).
- **Queue downgrade is unsupported.** Once a release with the new queue record kinds (`submitted` and `submission-blocked`) has run, going back to an older CSCB is unsupported. There is no queue migration or replay command. The maintained [downgrade runbook](docs/migration.md#downgrading-to-an-earlier-release) now restricts its phases to compatible queue formats.

### Shared channels and threads

- `channel_mode` selects `strict` (the default) or `open`, with four shared delivery values and one required `permission_prompts` destination per persona. `config.json.last-applied` is the sole shared authority; reviewed source bytes and pending edits remain distinct from applied choices. Configuration and previews have no size cap; credentials retain their independent limit.
- `config.json.request` supports explicit assignments, including same-value reassertion, revision, cancellation and refresh. Staging a request applies nothing; review the preview and perform the confirming rename as [Editing the configuration](docs/reload.md#editing-the-configuration) describes.
- The local `/membership-readiness` endpoint reads back membership inventory and app setup evidence; it does not apply configuration. See [Update and reinstall an existing app](skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app) for recording and reading back verification.
- `threads/<key>.jsonl` and `thread-memory-seal.json` are private Thread Memory state files containing no message text. Neither is a hand-edit control; see [Files beside the config file](docs/reload.md#files-beside-the-config-file).
- `thread_hybrid` receives @mentions and broadcasts, which join the persona to the thread at acceptance, and later replies in its Joined Threads with `via="thread"`. A confirmed post through CSCB also joins its thread. Joins survive restarts and mode switches with no expiry; changing away from `thread_hybrid`, a verified leave, or persona removal/replacement clears the affected joins. Joining sends no earlier messages. Use `fetch_messages` with `thread_ts`, following `cursor`, to read the whole thread. See [Threads in `thread_hybrid` channels](docs/channel-modes.md#threads-in-thread_hybrid-channels).
- New reports: `Thread Memory not saved`, `Thread Memory unreadable`, `Joins lost`, `Thread Memory changed while stopped` and `Thread Memory recovered`; see [Thread Memory reports and log lines](skills/debug-slack-channel-bots/SKILL.md#thread-memory-reports-and-log-lines). Shared-state reports are `Channel state unresolved`, `Channel membership evidence unresolved` and `Channel state recovered`; see [Shared channel state reports](skills/debug-slack-channel-bots/SKILL.md#shared-channel-state-reports).
- The tag description now says `via="thread" means a reply in a thread the bot is in.` Its BODY description says `BODY carries the Slack text with terminal normalization (empty for a Reaction Notice)` in place of “exactly as Slack sent it”.
- Before downgrading, change every `thread_hybrid` channel to another value and confirm, wait for Thread Memory recovery, then restart once to tidy queues before draining them. Restore the earlier configuration from preserved references while stopped, retaining the current files for upgrading again. See [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release).

### agent-director busy send

- **Delivery selects agent-director's busy-send path per instance.** `get.busy_send` selects confirmed busy send for covered instances and text/Enter with transcript receipts for uncovered ones. Covered holds and unknown outcomes keep messages queued without automatic replay. The client remains `agent-director@0.12.0` for now: covered delivery holds until a matching busy-send client is available. Covered reconnect is unavailable in this build; its notice asks a human to restart the persona. See [agent-director compatibility](docs/agent-director.md#delivery-and-reconnect-compatibility).
- **Candidate AD testing.** `/ci --ad-candidate-dist PATH` overlays a supplied binary and client inside its test image. Candidate runs are non-gate runs, even when all scripts run. `test-68-fmk-busy-send.sh` adds legacy transport and synthetic covered-custody checks; native busy-send proof still needs a matching candidate and real Claude. See [Busy-send integration and candidate AD](docs/testing-guide.md#busy-send-integration-and-candidate-ad).

### Reactions and process environments

- **New persona-only boolean `reaction_notices` defaults to `true` in both channel modes.** A confirmed change to `false` applies immediately in place, keeping the instance, and stops every new added or removed Reaction Notice to that persona, other bots' included. Already queued notices still arrive; the persona's own `react` still counts as its reply under the existing acknowledgement and reminder rules. See [Persona fields](docs/configuration.md#persona-fields), [What a confirmation applies](docs/reload.md#what-a-confirmation-applies) and [Reaction Notices](docs/bots.md#reaction-notices).
- **Reaction Notices report added and removed reactions on a persona's own `reply` text and file posts.** The notice identifies the reactor and reacted message, needs no reply and creates no acknowledgement reaction or reply reminder. See [Reaction Notices](docs/bots.md#reaction-notices).
- **Deliberate reactions between personas now bring Reaction Notices.** When another persona served by this CSCB server uses `react` on a persona's own `reply` post, the added notice identifies the reacting persona by name in `user` and bot user ID in `user_id`. These notices arrive even before the receiving app's reaction-event subscriptions and reinstall. The maintained [Migration guidance](docs/migration.md#migration) now spells out this exception; see [Reaction Notices](docs/bots.md#reaction-notices) for behavior.
- **Existing Slack apps need the reaction subscriptions and a reinstall.** `slack-app-manifest.yml` now includes the `reaction_added` and `reaction_removed` bot events and the `mpim:read` bot scope. Add all three to each receiving persona's app and reinstall it; before the event subscriptions are in place, it gets no notices for reactions by people or other apps. The scope enables group-DM recognition, not group-DM message delivery. The maintained [Migration guidance](docs/migration.md#migration) now covers this setup and the upgrade limit: older server notices and already-closed permission prompts have no server-post marker, so their reactions can bring notices. Still-open old prompts remain excluded, and new server notices and permission prompts are recognised.
- **Rollback guidance covers queued Reaction Notice quarantine.** An earlier CSCB release without Reaction Notice support quarantines queued notices, so undelivered Reaction Notices cannot be delivered there. The maintained [switch-over rollback](docs/migration.md#rolling-back-the-switch-over) and [downgrade runbook](docs/migration.md#downgrading-to-an-earlier-release) now state this consequence.
- **CSCB's Slack credentials stay out of child environments.** CSCB now strips its Slack credential variable names, including those Bun loads from `.env` files, before starting child processes or making agent-director calls, covering any tmux server those calls start. `_CLI_DAEMON_CHILD` is limited to the daemon startup handoff. Other host variables still pass through under the operator's environment policy. Existing tmux servers and sessions keep their stored environment. See [Environment Variables](docs/server-settings.md#environment-variables).
- **A reaction now answers a message.** When a bot answered a Slack message only with the `react` tool, its acknowledgement reaction stayed on the message and CSCB sent it a "you haven't replied" reminder. Now a persona's `react` on the message clears its acknowledgement as a `reply` with `message_id` does, a reaction before delivery suppresses later stages, and any `react` call suppresses the reminder. A reaction with the acknowledgement's own emoji stays. See [Acknowledgement reactions](docs/server-settings.md#acknowledgement-reactions) and [Slack reply reminders](docs/bots.md#slack-reply-reminders).

### Fixes

- **Channel names recover after a lookup failure.** A failed or timed-out channel-name lookup left later messages from that channel tagged with the channel ID in `channel_name` until the server restarted. Later messages now retry the lookup and use the name once it resolves. Successful names stay cached, messages already tagged with the ID keep it, and the two-second fallback is unchanged.
- **Deliveries no longer stall when the agent-director call budget fills.** Repeated readiness reads used up the per-persona agent-director calls needed to type a message and press Enter, so delivery could stall. CSCB now waits until the budget has room for the whole read-and-key step, and keeps the persona typing lease from the text to its Enter. The call limit is unchanged.
- **A failing logger no longer blocks a message's acknowledgement.** When writing a log line threw, an incoming Slack message could go unacknowledged and, on some paths, unstored. Logging failures are now ignored on the message path, so the message is still acknowledged and stored.
- **No false "check the server's disk" condition, and stricter queue records.** A queue record the delivery queue refused as invalid marked the persona's queue unwritable, as if storage had failed. Only a real storage failure does so now. Queue records whose kind fields hold a list instead of a single value are now rejected rather than replayed as live work.
- **Subagent permission prompts reach Slack when the main agent finishes quickly.** When a bot's main agent ended its turn within about a second of a subagent asking for permission, the prompt could fail to reach Slack. CSCB now finds a subagent's open permission request whatever state the bot is in, so the prompt is posted.

---

## 0.18.7 (2026-11-07)

- **Bots are told to skip terminal text nobody reads.** The tag description in `bot-system-prompt.md` and the MCP instructions now tell a bot to end each turn with no terminal text, or the shortest possible, unless a terminal reader needs it. Slack answers still go through `reply`. A running bot gets the new wording when it next restarts; with `fresh_system_prompt` off, a resumed bot keeps the old tag description until it starts a new conversation.
- **No false "transcript can't be read" notice after an old session's transcript is removed.** When a transcript from a persona's earlier session had been deleted, CSCB treated the whole transcript as unreadable and posted a *Delivery stuck* notice saying it kept offering the message, though each message was delivered once. A removed earlier-session transcript is now ignored; one that exists but can't be read still raises the notice. See [Delivery stuck](skills/debug-slack-channel-bots/SKILL.md#delivery-stuck-1).

---

## 0.18.6 (2026-11-03)

- **`reply` files arrive together, named, and reach mention-only personas.** A reply's files were each posted as a separate message with no text or mention, and all named `file.txt`. They now share one message, each under its own filename. With text, that message is threaded under the first text message (or goes in the given `thread_ts`) and repeats the text's `<@…>` mentions; a files-only reply posts just the files. See [Tools](docs/bots.md#tools).

---

## 0.18.5 (2026-11-03)

- **Per-persona `model` and `effort`.** A persona can set `model` (such as `opus`, `opus[1m]` or a full model ID) and `effort` (`low`, `medium`, `high`, `xhigh` or `max`) for its Claude instance, including over an organisation seat's defaults. An unset key is not passed; both keys are per persona only, and either at the top level is rejected. See [Next-launch settings](docs/configuration.md#next-launch-settings).
  - A confirmed change takes effect at the persona's next launch. Setting either key, or later changing or removing it (another spelling included), starts a fresh conversation unless the values then match those the conversation started with. The old conversation is kept, never deleted. Each decision to start fresh for this reason logs one `server.log` line containing `from what its conversation started with`; a retry logs again.
  - Before [downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release), remove both keys, confirm and check `config.json.last-applied` holds neither.

---

## 0.18.4 (2026-11-02)

- **Long messages no longer block a persona on a Mac.** Claude Code on macOS loses typed input sent as one large burst, so a message of about 1 KB or more could be retyped indefinitely while every later message waited. On a macOS host CSCB now types a long message as several parts of at most about 880 bytes each, tag included; long attachment lists, sender names and channel names in the tag are shortened sooner there, each ending in `…`. On other hosts typing is unchanged. A message queued before you upgrade can keep its larger parts and still be retyped; restarting does not split it again, and CSCB keeps offering it until the bot takes it in. See [A persona on a Mac keeps retyping a long message](skills/debug-slack-channel-bots/SKILL.md#symptom-a-persona-on-a-mac-keeps-retyping-a-long-message).

---

## 0.18.3 (2026-11-02)

- **`receive_all` no longer claims a persona is the only one reading a channel in full.** The MCP instructions and `skills/EXAMPLE_CLAUDE.md` now say no other persona on this server receives every message there. Delivery is unchanged. A `CLAUDE.md` made from the template keeps the old wording until you edit it.
- Cut-off message evidence now logs `message-partial-receipt` and qualifies the *Message not taken in* and *Delivery stuck* notices. The full message stays queued until a complete transcript receipt arrives; existing agent-director-guarded retries continue. This reports observed loss without repairing the transport or establishing its cause. See [partial receipt diagnostics](skills/debug-slack-channel-bots/SKILL.md#message-partial-receipt).

---

## 0.18.2 (2026-11-01)

- The Slack app manifest now grants `canvases:read`, `canvases:write` and `reactions:read` for personas to maintain status canvases and read the owner's reaction answers. Existing apps must have these scopes added and be re-installed to gain them; see [Credentials files](docs/configuration.md#credentials-files).
- **Storage warnings recover after a successful retry.** Saving the exact same Slack message and edit cancels a pending *Message not saved* warning, or edits a posted warning to *Message saved after retry* with no resend needed. If the edit fails, CSCB tries one correction in the original channel or DM.

  Each correction operation waits up to 10 seconds; tracking ends at persona teardown or server restart, and saving does not confirm agent delivery. See [delivery notices](skills/debug-slack-channel-bots/SKILL.md#delivery-notices) and the `message-not-saved` recovery diagnostics.

- **Destination DM opening has a 10-second bound.** A cancelled storage warning releases its DM wait without blocking later notices or permission prompts. Other posts sharing the open retain its original deadline; `conversations.open` timeout failures use the usual destination retry backoff. See [`persona-destination-failed`](skills/debug-slack-channel-bots/SKILL.md#persona-destination-failed).
- **agent-director 0.16 and 0.17.0: Displayed States are read as their raw states.** A bot those releases show as `needs_intelligence` is read as `check_permission` and one shown as `idle_screen` as `working`. Its permission prompts are relayed to Slack, and reconnects, restarts and recovery at start-up go ahead as for the raw state. On other agent-director releases CSCB reads the state as given. agent-director's `[state]` timeouts need no change for CSCB. See [agent-director's timing settings](docs/agent-director.md#agent-directors-timing-settings).
- **Breaking: `clean_restart` needs an argument.** A bare `claude-slack-channel-bots clean_restart` now stops nothing: it prints its usage line and exits 2. Update any script, alias or bot instruction that runs it:
  - `clean_restart --server` does what `clean_restart` did: it stops the server and every bot, then starts the server again. Run it from a terminal. Run from a bot's own session, it ends that session and dies before starting the server, leaving the server and every bot down.
  - New: `clean_restart <bot name or key> [<bot name or key>…]` restarts only the named bots. The server keeps running and relaunches each one. It needs a running server and a non-zero `session_restart_delay`, and prints one line per bot, relaunched or not seen relaunched. A bot can use it to restart other bots; a list naming the calling bot ends the command with that bot's session, and the server still relaunches it.

  See [`clean_restart`](docs/cli.md#claude-slack-channel-bots-clean_restart).

---

## 0.18.1 (2026-10-22)

- New Claude launches retain the exact Slack `reply` allowance on resume
  through saved `--allowedTools` arguments. Template updates do not retrofit
  existing agent-director rows or their saved arguments, even when
  `reply_tool_preallowed=1` is present. Ordinary fresh or reuse launches obtain
  the new pair; existing conversations and permission decisions remain under
  operator control, with deny rules, managed restrictions and other tool
  permissions unchanged.
- `/ci` starts ordinary scripts independently of the Codex login wait and
  releases the login lease after the login track's protected retirement
  checks. A full gate still requires both tracks. Resource reservations
  remain conservative; a shared/exclusive guard isolates test-32's native
  latency measurements from participating CI builds and scripts.
- `/ci --keep-going` retains failures and continues independent scripts
  after verified cleanup; fail-fast remains the default. Results preserve
  skip explanations in `notrunReason`. Uncertain final cleanup withholds
  normal completion and keeps the guard until host retirement.
- The runner and verdict reader now accept `CI_ANTHROPIC_*` directly on the
  host; native-name translation stays inside the disposable container.
  Timing assertions use correlated AD events, exact receipt progress and
  fresh connection evidence while retaining native requirements.

---

## 0.18.0 (2026-10-21)

- Slack acknowledgements now have two configurable, startup-only stages: `queued_ack_reaction` defaults to `beehive` after durable acceptance; `ack_reaction` now defaults to `spinthinking` after receipt-backed delivery. Queued is removed before delivered is added, and the first successful correlated reply clears the actual stage. Custom emoji must exist in the Slack workspace before configuration; `spinthinking` is custom. See [settings and retention limits](docs/server-settings.md#acknowledgement-reactions).

- **** delegate native workspace trust and transcript references to agent-director; remove archive-derived history-loss verdicts, dormant transcript cleanup, synthetic delivery launch identities and the readiness settle timer. Unconfirmed delivery follows AD state/session transitions while retaining guarded recovery.

### Slack reply reminders use agent-director state

Slack reply reminders now work for Claude and Codex. After a delivered Slack message, an observed agent-director `working` → `waiting` transition with no subsequent call to CSCB's own `reply` tool queues at most one reminder per delivery. Scheduled prompts and `/interject` do not arm reminders. CSCB no longer reads native transcripts or panes to decide whether to remind.

New Claude launches pre-allow the Slack `reply` tool, and template refreshes retain that permission. Older Claude conversations without the launch's `reply_tool_preallowed=1` label receive no new reminders, including after resume, so reminders cannot prompt those conversations to use an unapproved tool. Other tool permissions still use the existing relay.

The transcript-reading `stop-hooks/slack-reply-guard.sh` and per-persona `reply-guard/<key>` records are retired. At server start and before launches, CSCB removes matching CSCB-managed Stop-hook commands from configured bot directories, preserves unrelated settings, and never installs a hook or edits the operator's `~/.claude`. Missing or invalid settings are left untouched; a failed cleanup is retried at the next launch. Remove any remaining retired CSCB hook from a custom directory before using that directory with this release.

`stop_hook_bootstrap` remains a validated boolean compatibility setting: `false` opts a persona out. A confirmed reload now applies it immediately, including an inherited top-level default, without relaunching bots. Reminders require neither a configured Claude directory nor `jq`. A reply through another service may receive one harmless reminder. See [Slack reply reminders](docs/bots.md#slack-reply-reminders).

### Message text preservation

- **Inbound messages retain every own @mention and its following whitespace,** including quoted, repeated and mention-only text. Accepted text is stored as received before terminal tag formatting.
- **Replies split without losing whitespace.** Both `reply_chunk_mode` values preserve all supplied text, including blank lines and CRLF line endings; concatenating the posted texts in order reproduces the input exactly. `newline` keeps the split newline in the preceding message and now hard-splits oversized lines. `reply_chunk_limit` counts Unicode code points, so chunks stay within the limit without splitting surrogate pairs.

### Recovery waits for agent-director state

If agent-director reports `ErrSystemInstallDisappeared`, CSCB keeps the `ad-unreachable` outage and waits for a fresh agent-director observation before recovery. The error no longer triggers an agent-death relaunch or a preceding kill. Restart failure counts and the slow-recovery count and notice episode stay unchanged while the agent state is unknown.

- Live acceptance checks route agent input and restart faults through agent-director, with bounded state polling and confirmed kill results.

---

## 0.17.1 (2026-10-20)

### Agent-director owns delivery readiness

- Delivery, retries and reconnect text/Enter now wait for agent-director's `waiting` state and retain the existing connection, relay, marker and persona safeguards. Refused input stays queued under the existing backoff. CSCB no longer interprets native terminal screens or transcript idle/compaction markers to decide when to type.
- Unconfirmed sends receive a durable Enter-only recovery attempt, followed by a receipt wait before the complete message is offered again. Only an exact own-message transcript receipt confirms delivery; strict FIFO, durable queues and at-least-once behavior remain.
- Startup dialogs require agent-director pre-trust or a human answer. CSCB no longer presses Enter on folder-trust prompts. See [startup prompt troubleshooting](docs/troubleshooting.md).
- Disconnected bots held by a dialog reconcile through agent-director after a kill: `find-missing`, then resume once the row is finished. `ErrDialogMaybeOpen` keeps the bot held.
- Integration tests support Claude Code 2.1.304.

---

## 0.17.0 (2026-10-19)

### Earlier-release bots start a fresh conversation once (breaking)

Every earlier-release bot starts a fresh conversation once at upgrade, including existing personas. Memory files are kept; the old conversation context is not retained. Later restarts resume the marked replacement under the normal resume conditions. Follow the maintained [switch-over step 10](docs/migration.md#step-10-start-the-new-cscb) for the row checks and verification.

Every new conversation carries `tag_prompt=1` and loads the shared composed prompt, `bot-system-prompt.md`, with CSCB's tag description and the applicable operator text. CSCB regenerates it before every spawn, reuse and resume; a failed write blocks that launch until a retry succeeds. The launch uses one `--append-system-prompt-file` in every prompt mode.

### Queued terminal delivery

- **Durable, ordered, at-least-once delivery.** Every accepted Slack message, `/interject` request and scheduled fire is stored in `queue/<key>.jsonl`. Each persona has one item in flight, in strict FIFO order; an unconfirmed item is offered again and may appear more than once. Queued items never expire, including after persona removal.
- **`/interject` answers change.** HTTP 200 with `{ "ok": true, "persona": "<name>" }` confirms storage, including while the bot is down; HTTP 500 means storage failed. The two 503 responses are removed. Identical requests remain separate items.
- **agent-director 0.12.0 or later is required.** Bots launch without the channels flag; Claude Code no longer needs channels permission. Remove the Claude Code version pin after upgrading.
- **Scheduled prompts are queued directly by the server.** Each fire is independent, delivered in order and carries its fire time as `ts`; scheduling no longer depends on HTTP or `bind`. The cron log records `queued` or `queue-failed` and `queued=N failed=M` summaries; `delivered`, `no-session` and `http-error` outcomes are retired.
- **Delivery notices replace `Message lost`.** New notices are *Message not saved*, *Delivery stuck*, *Message not taken in*, *Messages waiting* and *Queue record unreadable*. *Not receiving messages* is retired. *Waiting on a prompt* and both *Not connected* variants now say the bot cannot reply or use its Slack tools until connected again, and messages are kept and delivered once connected. Startup prompts retain *Launch stuck* / *Session not starting*.
- **Downgrading needs a fresh launch.** Follow [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release): drain queues or accept undelivered loss, confirm `resume_enabled: false`, stop with bots, install the earlier build and restore its Claude Code pin, start fresh with channels, then restore and confirm resume.
- The maintained switch-over now starts every earlier-release bot fresh once, and the downgrade runbook follows this safety order. The frozen 0.11.0 switch-over and rollback copies remain as published; follow [Migration](docs/migration.md#migration).

---

## 0.16.1 (2026-10-14)

### Corrected worker prerequisites and upgrade resume guidance

- **Workers need Claude Code 2.1.280 or later.** The README and [switch-over pre-check](docs/migration.md#step-1-check-the-host-and-stage-the-release) now accept 2.1.280 with agent-director 0.12.0, correcting the erroneous 2.1.296 floor in the 0.16.0 notes below. The exec-form hooks cutoff is still 2.1.139. The live Slack test image pins 2.1.280 and advances to `cscb-ci-live:v1`, because 2.1.296 drops incoming Slack channel messages.
- **Existing personas resume across the upgrade.** [Switch-over step 10](docs/migration.md#step-10-start-the-new-cscb) now limits the once-only fresh start to pre-persona hosts (0.10.x). Hosts already running personas (0.11.0 or later) resume their conversations when the resume conditions hold. The runbooks now limit persona conversion and pre-persona rollback instructions to 0.10.x hosts; existing-persona upgrades preserve configuration, credentials and state paths, and back up and restore the last-applied and retired-key records for rollback. It adds the pre-start row and transcript checks and the post-start `server.log` resume check. agent-director 0.12.0 resumes only the current session and no longer falls back to an older transcript when the current one is missing. The frozen 0.11.0 runbook copies below remain unchanged; follow `docs/migration.md`.

---

## 0.16.0 (2026-10-14)

### Requires agent-director 0.12.0 (breaking)

CSCB now pins its agent-director client to exactly `agent-director@0.12.0` and needs the agent-director CLI at 0.12.0 or later on the host. agent-director 0.12.0 renamed fields and flags without aliases, requires every spawn to name its agent, and moved its directory, so this release does not run on an earlier CLI, and an earlier CSCB does not run on 0.12.0.

- **Upgrade: agent-director 0.12.0 goes on the host before this CSCB starts.** The 0.12.0 client refuses an older CLI (`ErrSystemInstallTooOld`): on agent-director 0.11.x this release's server refuses to start with `ad-system-install-too-old`, and its `stop --stop-bots` and `clean_restart` refuse before stopping anything. Follow [Switching over to agent-director Phase 1](docs/migration.md#switching-over-to-agent-director-phase-1) in `docs/migration.md`, as the workers' user, recording each step in the switch-over log. Its order:
  1. Check the host and stage the release ([step 1](docs/migration.md#step-1-check-the-host-and-stage-the-release)), and disable CSCB's autostart (step 2).
  2. Stop the old CSCB with its bots using the old CSCB's own `claude-slack-channel-bots stop --stop-bots` ([step 3](docs/migration.md#step-3-stop-the-old-cscb-with-its-bots)). Only the old CSCB can stop them, on the old CLI. Then wait for the old rows to end and deal with leftovers, still on the old CLI (steps 4 to 6).
  3. Install this CSCB without starting it: `bun install -g claude-slack-channel-bots@<version>` ([step 7](docs/migration.md#step-7-install-the-new-cscb-without-starting-it)). Its install check still fails here, on the old CLI; do not start CSCB until agent-director 0.12.0 is installed.
  4. Install agent-director 0.12.0 ([step 8](docs/migration.md#step-8-install-agent-director-phase-1)): stop every other agent on the host and every agent-director caller, `agent-director serve` and TypeScript clients included, and confirm with `agent-director list` that no row is live (the installer refuses while one is, with `ErrAgentsLive`). Back up the store, then install with [agent-director's own installer](https://github.com/gabemahoney/agent-director/blob/v0.12.0/skills/install-agent-director/SKILL.md), never by copying binaries, and confirm `agent-director version` reports 0.12.0 or later and the new `config_dir`.
  5. Start the other agents again (step 9), then start this CSCB with `claude-slack-channel-bots start` and re-enable its autostart ([step 10](docs/migration.md#step-10-start-the-new-cscb)).

  The copy of that runbook in the 0.11.0 entry below keeps its steps as they stood before agent-director 0.12.0 and does not cover it: use `docs/migration.md`.
- **agent-director's directory moves to `~/.config/agent-director`.** The 0.12.0 installer moves `~/.agent-director` there and keeps the original as `~/.agent-director.pre-move-<timestamp>`. Keep that directory until rollback is no longer wanted. CSCB now looks for the CLI at `$HOME/.config/agent-director/bin/agent-director` before `PATH`, reads the timing settings from `~/.config/agent-director/config.toml` and checks the ownership of `~/.config/agent-director/state.db`. A sweep schedule, script or prompt that names `~/.agent-director/bin/agent-director` must name `~/.config/agent-director/bin/agent-director`.
- **The renamed fields and flags.** CSCB uses agent-director 0.12.0's names throughout: `instance_id` (`--instance-id`) for `claude_instance_id`, `agent_args` for `claude_args` and `session_id` for `claude_session_id`. The commands in [Troubleshooting](docs/troubleshooting.md#troubleshooting), the `debug-slack-channel-bots` skill and the runbooks now pass `--instance-id`, as in `agent-director get --instance-id cscb_<key>`. Update any script or orchestrator prompt of yours that passes `--claude-instance-id` or reads `.claude_instance_id`: 0.12.0 refuses the old names.
- **Every spawn names its agent.** The `slack-channel-bot` template CSCB installs now carries `agent: "claude"`; a spawn without an agent fails in agent-director 0.12.0 with `ErrAgentMissing`. Nothing to do: the server rewrites the template at its start.
- **agent-director 0.12.0's own error classes are recognised.** `ErrInternal`, `ErrConfigMalformed`, `ErrSchemaMismatch`, `ErrSchemaMigrationRequired` and `ErrStoreOpen` now arrive as classes of their own and are classified as before: a malformed agent-director config still posts the *agent-director refuses its config file* notice, and an unusable recorded name is still held as one.
- **Workers need Claude Code 2.1.280 or later.** That is CSCB's supported minimum with agent-director 0.12.0. Check it with `claude --version` in the bot server's launcher environment before the upgrade. Exec-form hooks require Claude Code 2.1.139 or later; an older version has its hooks ignored and every launch stays `pending`.
- **A permission click shows Allowed or Denied only once agent-director confirms delivery.** Until then the prompt stays pending while CSCB polls for delivery or closure. A request that falls back to the tmux pane gets a notice without buttons: read the pane and follow the permission recovery entry linked from [Permission Relay](docs/bots.md#permission-relay); CSCB does not answer it.
- **A reused instance keeps its earlier sessions.** agent-director 0.12.0 keeps archived sessions in `prior_sessions` when an instance is reused. A fresh start uses a new current session, and CSCB never resumes an archived session as a fallback. A conversation left behind by `resume_enabled: false` or a changed `claude_config_dir` is now one of those prior sessions on the same instance.
- **Rolling back means rolling agent-director back too.** The previous CSCB runs only on agent-director 0.11.x. Follow [Rolling back the switch-over](docs/migration.md#rolling-back-the-switch-over): stop every agent and caller, then restore the kept `~/.agent-director.pre-move-*` directory with agent-director's own way-back procedure. agent-director's 0.12.0 store (schema 9) has no downgrade, so rows written since the upgrade are lost.
- **The publishing host needs agent-director 0.12.0 too.** `/publish` runs the same install check, so it refuses a host whose CLI is older (see [The publishing host](docs/migration.md#the-publishing-host)).

### For contributors: `/ci` gates on non-reclaimable memory

`/ci`'s admission check and memory watchdog now count the pod's non-reclaimable memory, the larger of `anon + shmem` and `active_anon + inactive_anon + unevictable` from `memory.stat`, instead of its working set. Reclaimable page cache no longer refuses a run or stops one, so a host with a large page cache admits `/ci` again. The ceiling (85% of the pod limit) and the stop line (0.5 GiB below it) are unchanged; the working set is still printed as a diagnostic. A missing or malformed memory counter refuses the run. The CI base image is now `cscb-ci-base:v7`, which carries agent-director 0.12.0; the first `/ci` run on a host builds it.

---

## 0.15.1 (2026-10-12)

### The state directory is renamed to `~/.config/claude-slack-channel-bots`

"cscb" is an acronym that could clash with another app, so the state directory's default is now named after the package: `~/.config/claude-slack-channel-bots`, or `$XDG_CONFIG_HOME/claude-slack-channel-bots` when `XDG_CONFIG_HOME` is an absolute path. It was `~/.config/cscb` in 0.14.0 and 0.15.0, and `~/.claude/channels/slack` before. `SLACK_STATE_DIR` still overrides it, and nothing moves while it is set. The crontable's default (`crontab`), the credentials files the setup wizard suggests and the startup-errors logrotate snippet follow the new name.

- **It takes effect at the next server start, which moves whatever the host has.** CSCB is not restarted for you: the move happens at the first start of this release, made by an operator. It moves `~/.config/cscb` first, then `~/.claude/channels/slack`, so each starting point ends in the new directory:
  - `~/.claude/channels/slack` only (0.13 and earlier): it is renamed to the new directory, and `~/.claude/channels/slack` becomes a symbolic link to it.
  - `~/.claude/channels/slack` and a partial `~/.config/cscb` holding the crontable and `prompts/` (0.14.0): `~/.config/cscb` is renamed to the new directory and becomes a link to it; then `~/.claude/channels/slack` is merged in and becomes a link.
  - A full `~/.config/cscb` with `~/.claude/channels/slack` a link to it (0.15.0): `~/.config/cscb` is renamed to the new directory and becomes a link to it, and `~/.claude/channels/slack` is repointed from `~/.config/cscb` to the new directory itself, so removing `~/.config/cscb` does not leave it dangling. Only the link chain the migration made is repointed: `~/.claude/channels/slack` a link to exactly `~/.config/cscb`, `~/.config/cscb` a link to exactly the new directory, and both reaching it; any other layout is yours and stays, with nothing logged. `server.log` gets one `[slack] state-migrate: … was a symbolic link to …, which is now a link to …; it is now a symbolic link to … itself …` line, or a `[slack] Warning: state-migrate: …could not be repointed …` line, with the `ln -sfn` that does it, if the repoint fails (the files are at the new directory, and the start goes on).
- **Stop the old server first.** If a server of an earlier release is still running on `~/.config/cscb` or `~/.claude/channels/slack`, the start refuses (exit 1) with a `[slack] state-migrate: a server is still running on the old state directory …` line, recorded as a `state-dir-migration` entry in the `startup-errors.log` of the directory the CLI uses before the move (normally the old directory that holds the configuration: `~/.claude/channels/slack` on a 0.14.0 host; the new directory when it already holds a `config.json` and no old server runs, if it exists, else the stopping step's old directory). Nothing has moved when it refuses. Run `claude-slack-channel-bots stop`, which finds the old directory, then `start`; `clean_restart` does both.
- **The merge rule is the one `~/.claude/channels/slack` already followed.** The newer location wins and nothing in the new directory is overwritten: an entry the new directory lacks moves in, the same file in both places is dropped, and a file that differs is a conflict. On a conflict the new directory's file is used, the old one is left untouched, the old directory stays a directory, and every start logs one `[slack] Warning: state-migrate: the state directory could not be moved completely …` line naming the file until you settle it. Compare the two, keep what you need in `~/.config/claude-slack-channel-bots`, remove the entry from the old directory, then restart: the next start finishes the move.
- **Each old name is left as a symbolic link to the new directory.** A bot started before the upgrade, a path in `config.json` and a script that names `~/.config/cscb` or `~/.claude/channels/slack` reach the same files, and a downgrade finds its files under the name it reads. A `credentials_file` that names `~/.config/cscb/…` keeps working through the link; the setup wizard suggests `~/.config/claude-slack-channel-bots/<key>-credentials.json` for a new persona.
- **The commands do not move anything.** `stop`, `clean_restart`, `credentials`, `clear-latch` and `postinstall` act on an old directory until the first start has moved it: the one whose `server.pid` names a running server, or else the one that holds the configuration while the new directory has no `config.json`. `~/.config/cscb` is checked before `~/.claude/channels/slack`. After the move they use the new directory.
- **The log lines for `~/.config/cscb` say the new location is named after the package.** `server.log` gets one `[slack] state-migrate: moved the state directory from … to …, its new default location, named after the package` line for a rename, or `the state directory's new default location is …, named after the package; moved …` for a merge. A failed step stops the start, loses nothing and gives its hand-fix, as for `~/.claude/channels/slack`; the line advises `SLACK_STATE_DIR=<old directory>` only when that directory holds a configuration (`config.json` or its last-applied record), not for 0.14.0's `~/.config/cscb` with only the crontable and `prompts/`.
- **A logrotate snippet you installed needs its path changed.** The copy of `docs/logrotate-startup-errors.conf` in `/etc/logrotate.d` names `/home/USER/.claude/channels/slack/startup-errors.log` or `/home/USER/.config/cscb/startup-errors.log`. Copy the shipped file again, or edit the path to `/home/USER/.config/claude-slack-channel-bots/startup-errors.log`.
- **The switch-over runbook names the new directory.** `docs/migration.md` states the move in its item on stopping the old server, and the startup-refusal block and steps 1, 7 and 10 of the switch-over runbook and step 8 of the rollback runbook name `~/.config/claude-slack-channel-bots` where they named `~/.config/cscb`. The copy in the 0.11.0 entry below is changed in place to match.

---

## 0.15.0 (2026-10-11)

### The README is now install and the happy path; the reference moved to `docs/`

The README keeps Quick Start, the prerequisites, a first configuration and the everyday commands. Everything else moved, under the same section titles, to pages under `docs/` that ship in the package: [Configuration](docs/configuration.md), [Server settings](docs/server-settings.md), [Channel modes](docs/channel-modes.md), [Reload](docs/reload.md), [CLI Reference](docs/cli.md), [What a bot can do](docs/bots.md), [Scheduled Prompts](docs/scheduled-prompts.md), [agent-director](docs/agent-director.md), [Troubleshooting](docs/troubleshooting.md) and [Migration](docs/migration.md).

- **The full troubleshooting entries, startup-error classes, CLI teardown failures and Slack Reply Guard internals are in the `debug-slack-channel-bots` skill.** `docs/troubleshooting.md` lists each symptom with its fix and links to its entry; the full `config.json` load-time rules are in the skill's "The load-time rules".
- **The switch-over and rollback runbooks are in `docs/migration.md`.** The startup gate's refusals, `bun run install-check`, the *agent-director unreachable* notice and the `agent_director_call_timeout_ms` warning now name `docs/migration.md` where they named the README, with the same section titles.
- **The crontable warning names `docs/scheduled-prompts.md`.** A line with no persona list is now logged with a pointer to the section "Crontable format" in `docs/scheduled-prompts.md`.

### The state directory moves out of `~/.claude`

Claude Code asks the user before every write under `~/.claude`, so an agent's change to `config.json`, `config.json.pending`, `channel-delivery.json` or the crontable stalled on a permission prompt. The state directory's default is now `~/.config/cscb`, or `$XDG_CONFIG_HOME/cscb` when `XDG_CONFIG_HOME` is an absolute path. Everything the server keeps there moves: `config.json` and its reload files, `server.log`, `startup-errors.log`, `server.pid`, `channel-delivery.json`, `retired-keys.json`, the crontable and `prompts/`, the reply-guard records and the permission trail. It was `~/.claude/channels/slack`.

- **It takes effect at the next server start.** CSCB is not restarted for you: the move happens at the first start of this release, made by an operator.
- **Stop the old server first.** If a server of the earlier release is still running on `~/.claude/channels/slack` (or on the directory that name links to), the start refuses (exit 1) with a `[slack] state-migrate: a server is still running on the old state directory …` line, also recorded as a `state-dir-migration` entry in `~/.claude/channels/slack/startup-errors.log`. Run `claude-slack-channel-bots stop`, which finds the old directory, then `start`; `clean_restart` does both. Nothing has moved when it refuses.
- **That start moves an existing state directory.** With `SLACK_STATE_DIR` unset, `~/.claude/channels/slack` is renamed to `~/.config/cscb` when that does not exist, and `~/.claude/channels/slack` becomes a symbolic link to it, so a bot started before the upgrade, a path in `config.json` or a script that names the old directory reaches the same files. `server.log` gets one `[slack] state-migrate: moved the state directory from …` line, and the server's log lines go to `~/.config/cscb/server.log` from then on. Later starts find the link and do nothing.
- **A host that already has `~/.config/cscb` is merged, not replaced.** A host that followed the setup wizard's suggestion, or got the crontable move of an earlier release, already has that directory (credentials files, the crontable and `prompts/`). Each entry of the old directory moves in unless the new directory holds one of that name: the same file under both names is dropped, a different one is a conflict, and a `prompts/` that the earlier release left linked back to the old directory moves into place. A link in the old directory that points at its own place in the new one (a `crontab` or `prompts` link of the earlier release whose target was since deleted) is dropped; any other link moves as it is when nothing is at its name in the new directory. A directory on another file system is copied to a temporary name and renamed into place. Old names are first swapped for links, so a writer using one never finds a gap. When everything has moved, `~/.claude/channels/slack` becomes the link. An upgrade through the switch-over runbook should not meet this case: the runbook creates nothing at `~/.config/cscb` before the first start, in step 10, which then moves the old directory whole.
- **Nothing is overwritten.** On a conflict (a `crontab` or `prompts/` that differs in the two directories, say) the file in `~/.config/cscb` is used, the old one stays where it is, `~/.claude/channels/slack` stays a directory holding it, and every start logs one `[slack] Warning: state-migrate: the state directory could not be moved completely …` line naming the entry until you settle it. Compare the two, keep what you need in `~/.config/cscb`, remove the entry from the old directory, then remove the old directory and run `ln -s ~/.config/cscb ~/.claude/channels/slack`, or restart: the next start finishes the move. Edit through the new path while the old name is still a directory: a program that saves a file through the old name by replacing it, as an editor or `sed -i` does, writes into the old directory, not `~/.config/cscb`. Once the old name is a link, a saved file lands in `~/.config/cscb` either way.
- **A failed move stops the start and loses nothing.** If a step fails (a read-only disk, permissions, a file in the way), the start exits 1 with a `[slack] state-migrate: could not move the state directory …` line, and the same text in `~/.claude/channels/slack/startup-errors.log`. What did not move is still in the old directory. Fix the cause and start again, or set `SLACK_STATE_DIR` to the old directory to keep it there. The line also gives a hand-fix: when `~/.config/cscb` does not exist, `mv ~/.claude/channels/slack ~/.config/cscb && ln -s ~/.config/cscb ~/.claude/channels/slack`; when it exists, `move each entry still in ~/.claude/channels/slack that is not in ~/.config/cscb by hand (mv ~/.claude/channels/slack/<name> ~/.config/cscb/<name>)`, because `mv` onto an existing directory would put the old one inside it.
- **The commands do not move anything.** `stop`, `clean_restart`, `credentials`, `clear-latch`, `start`'s own checks and `postinstall` use `~/.claude/channels/slack` after an upgrade, until the first start has moved it, when `~/.claude/channels/slack/server.pid` names a running server (whatever `~/.config/cscb` holds, so an agent's new `config.json` there does not hide the old server from `stop`), or when it holds the configuration (or a `server.pid`) and `~/.config/cscb` holds no `config.json`. They so find the old server and its configuration, and `postinstall` writes no empty `config.json` into the new folder. Once the start has moved it, they use `~/.config/cscb`.
- **An old name that is a link to another directory, or not a directory, is not moved.** If `~/.claude/channels/slack` is a symbolic link to a directory other than `~/.config/cscb`, nothing moves (unless a server is running on that directory: then the start refuses as above) and the start logs `[slack] Warning: state-migrate: … is a symbolic link to <dir>, not to ~/.config/cscb …`. The commands use that directory while it holds the configuration, but the server itself uses `~/.config/cscb` and refuses to start without a `config.json` there: set `SLACK_STATE_DIR=<dir>` to keep using that directory, or move its files into `~/.config/cscb`. A name that is a file gets the same warning, and the commands use `~/.config/cscb`.
- **Installs with `SLACK_STATE_DIR` set are unchanged.** The variable names the state directory outright: nothing moves, and the crontable's default stays `crontab` beside `config.json`. A `cron_table_path` you set is used as written. A `SLACK_STATE_DIR` that points under `~/.claude` still gets Claude Code's prompt before a write there: nothing moves it, so point it outside `~/.claude` and move the files yourself to stop the prompts.
- **The crontable and `prompts/` move with it.** The crontable's default is `crontab` in the state directory, so a crontable at the old `~/.claude/channels/slack/crontab` moves with the rest, and on a host that already has `~/.config/cscb/crontab` (the earlier release moved it there) the start only merges what is left. A bot spawned by an earlier release still names `~/.claude/channels/slack/crontab` in `CSCB_CRONTABLE_PATH` (a resume restores it), which resolves through the link to the live file. Relative prompt paths keep resolving. Such a bot's appends through the old path reach the live file through the link, but they are writes under `~/.claude` and may still prompt until the persona is next spawned rather than resumed. The start has no separate crontable move any more, so the earlier release's `[slack] cron-migrate:` lines are no longer written.
- **A downgrade keeps the files.** An earlier release reads `~/.claude/channels/slack`, which the link resolves to the moved files. Put restored files back by that name, and leave the link in place; the rollback runbook's step 8 says so.
- **A failed link is only a warning.** If the old name cannot be replaced by a link, the files are still at `~/.config/cscb`, the server uses them, and `[slack] Warning: state-migrate: the state directory is at … but … could not be replaced with a symbolic link` gives the `ln -s` that restores it.
- **A logrotate snippet you installed needs its path changed.** The copy of `docs/logrotate-startup-errors.conf` in `/etc/logrotate.d` names `/home/USER/.claude/channels/slack/startup-errors.log`. Copy the shipped file again, or edit the path to `/home/USER/.config/cscb/startup-errors.log`. After a conflict the old name is a per-file symbolic link, which logrotate refuses to rotate.

---

## 0.14.0 (2026-10-11)

### A restarted or resumed bot now loads the current system prompt

The new server-wide setting `fresh_system_prompt` defaults to `true`, which adds `--system-prompt-snapshot off` to every bot's launch arguments. A restarted or resumed bot then loads the current system prompt file and `CLAUDE.md` and keeps its conversation. See `fresh_system_prompt` under [Server-wide settings](docs/server-settings.md#server-wide-settings).

- **Give each existing bot one fresh start after installing.** A bot started before the upgrade keeps its old launch arguments on every resume, `clean_restart` included, until it starts a new conversation. That start loses the bot's conversation once.
- **On a Claude Code without `--system-prompt-snapshot`, set `fresh_system_prompt` to `false`.** The setting takes effect at the next server start.
- **Before downgrading, remove `fresh_system_prompt` from `config.json` and confirm the change.** An earlier release rejects the key.

---

## 0.13.0 (2026-10-10)

### Two new Slack bot scopes: `channels:read` and `groups:read`

`slack-app-manifest.yml` now asks for `channels:read` (public channels) and `groups:read` (private channels). The message archive (`message_archive_db`) needs them to look up a channel's name from its ID. Without them, Slack refuses the lookup with `missing_scope`, and the archive stores the channel ID where the name should be. Nothing is logged.

- **Add both scopes to each persona's Slack app, then re-install it.** An app created from an earlier manifest keeps its old scopes, and its bot token gains the new ones only at a re-install. At api.slack.com/apps, add `channels:read` and `groups:read` under OAuth & Permissions → Bot Token Scopes, or under `oauth_config.scopes.bot` in the app's own manifest. Then click **Reinstall to Workspace** under OAuth & Permissions. Pasting the shipped manifest over the app's own resets the app's name and bot display name. The `debug-slack-channel-bots` skill has the steps under "The message archive shows channel IDs".
- **Until then, the archive stores channel IDs.** Rows already written keep the ID; nothing rewrites them.
- **A running server may keep storing the ID for up to 24 hours.** It caches each channel's name for 24 hours, and a failed lookup is cached as the ID. A channel looked up before the re-install keeps getting its ID until those 24 hours pass, the server restarts, or the persona gets a new Slack client, which starts its lookups over (for example when a confirmed change to its credentials file reconnects it). A channel not looked up yet gets its name at once.

### The debugging skill link no longer points into a checkout

- **Only an installed package links the `debug-slack-channel-bots` skill.** postinstall now manages the links in `~/.claude/skills/` only when the package lies inside a `node_modules` directory with no `.git` entry at its root, as a global install does, and `CI` is not set. Before, a `bun install` in a repo checkout or git worktree pointed the link into that checkout, and the skill was gone for every Claude Code session on the host once the checkout was deleted.
- **An install from a checkout leaves `~/.claude/skills/` alone.** This includes [an install from a local worktree](CONTRIBUTING.md#installing-from-a-local-worktree) with `scripts/install-local.sh`. postinstall still writes the missing config files, and logs `skipped: <home>/.claude/skills (skill links left alone: <reason>)`.
- **To repair a link that points into a deleted checkout,** run `bun src/postinstall.ts` from the package directory of a global install of the published package (`~/.bun/install/global/node_modules/claude-slack-channel-bots`). It replaces the dangling link with one into that install.
- **Remove a dangling `~/.claude/skills/claude-slack-channels-config` link by hand.** An older checkout's postinstall may have left this link to the retired skill pointing into a checkout you have since deleted. postinstall removes that link only when it points into its own package, so the repair above leaves it. If `ls -l ~/.claude/skills/claude-slack-channels-config` shows a link into a deleted checkout, run `rm ~/.claude/skills/claude-slack-channels-config`.

### A clean exit relaunches in about 3 seconds

A persona whose session ends cleanly (an `agent-director pause`, which types `/exit`, or any other `/exit`) is now relaunched about 3 s after its session disconnects. Before, it waited the full `session_restart_delay` (60 s by default), and a message sent to it meanwhile was lost with a `restarting` notice.

- **A crash still waits the full delay.** A session agent-director reads `missing` (a crash or a kill), or has no row for, still waits `session_restart_delay`. Failed launches still back off, doubling up to 15 minutes, and stop after 5 in a row.
- **At most one fast relaunch per `session_restart_delay`.** A restart within that time of the persona's last fast relaunch waits the full delay, so a session that exits right after every launch is not relaunched every few seconds.
- **`session_restart_delay` set to `0` still turns auto-restart off,** clean exits included.
- **Three new `server.log` lines,** including: `[slack] Session for persona=<key> ended cleanly`, `[slack] Clean-exit check for persona=<key>` and `[slack] No clean-exit check for persona=<key>`. See "Session not restarting after crash" under [Troubleshooting](docs/troubleshooting.md#troubleshooting) in the README.

### A crontable line with no persona list is warned at load

A crontable line with no persona list is never delivered: all-bots delivery is not built. Before, the only sign was a `fanout-deferred` line in `cron.log` each time it fired.

- **Each load now warns about it.** At start and after each edit to the crontable, `cron.log` gets one `warn` line per such line, with `line=<n> prompt=<path> undeliverable:` and how to fix it. An unchanged crontable is not reloaded, so the warning is not repeated each minute.
- **The load lines now count them.** They read `scheduler started, N schedules loaded, M undeliverable (no persona list)` and `crontable reloaded, N schedules, M undeliverable (no persona list)`, with `M` written even when it is 0. Update anything that matches the whole old line.
- **Add a persona list to each line the warning names.** Run `grep undeliverable ~/.claude/channels/slack/cron.log` (the default `cron_log_path`) to list them. See [The cron log](docs/scheduled-prompts.md#the-cron-log).
- **Replace an old crontable header by hand.** The server never rewrites an existing crontable, so a crontable created by an earlier release keeps its header. A header from before 0.11.0 says that leaving out the target list reaches all bots. Replace its comment block with the header in [Crontable format](docs/scheduled-prompts.md#crontable-format).

### `cron_log_max_bytes` now caps the cron log

`cron_log_max_bytes` was accepted but did nothing: the cron log grew without limit whatever it said. It is now enforced.

- **With the key set, the oldest lines are dropped.** Once a line takes the cron log past `cron_log_max_bytes`, the server drops the log's oldest whole lines until it fits. The newest line is always kept. Nothing is rotated, so dropped lines are gone. See [The cron log](docs/scheduled-prompts.md#the-cron-log).
- **A log already over the cap is pruned when the next line is written to it.** If `config.json` sets the key and you want the older lines, copy `cron.log` before you start this release.
- **Without the key, nothing changes.** The log only grows, as before.
- **A mode set on `cron.log` by hand is not kept.** A prune writes the log as a new file with the default mode.
- **Don't rotate, move or delete `cron.log` yourself; set the key instead.** After a move or delete, the server keeps writing to the old file until that file passes the cap, then reopens `cron_log_path`. Without the key, it keeps writing to the old file until it restarts.
- **Each failed prune logs one `[slack] cron-log: prune failed` line in `server.log`**; the cron-log line itself is still written. The `debug-slack-channel-bots` skill has it under "Other lines you may see".

### A long permission prompt is cut to fit, and one failing prompt no longer stops the poll

- **A long tool input is cut.** A permission prompt's tool input is cut to fit Slack's 3000-character section limit and followed by `… (truncated, <shown> of <total> chars shown)`; another tool's JSON keeps its 500-character cap, now with the same marker. Before, a Bash command over about 3000 characters made Slack reject the prompt, and the server posted it and logged the failure again at every poll until the request closed. See [Permission Relay](docs/bots.md#permission-relay).
- **A prompt Slack rejects is not posted again.** When Slack rejects a prompt's message (`invalid_blocks`, `msg_too_long`, …), the next poll posts a short prompt in its place, naming the tool, with the same Allow and Deny buttons. If Slack rejects that too, nothing more is posted for the request. Each is logged once in `server.log` as a `[slack] permission-poller: chat.postMessage failed for <instance> token=<token>` line.
- **One failing prompt no longer stops the poll.** A failure on one request, one instance's row or one prompt's closing update is logged once, and the poll goes on with the rest. Before, it ended the poll at that point, skipping the rows after it and the check for closed requests, and logged an unhandled rejection at every poll while it lasted. The new `server.log` lines start `[slack] permission-poller: prompt for <instance>`, `[slack] permission-poller: spawn <instance> failed`, `[slack] permission-poller: closing prompt for <instance>` and `[slack] permission-poller: tick failed`. Each is a bug to report; the `debug-slack-channel-bots` skill has them under "Other lines you may see".

### The crontable moves out of `~/.claude`

Bots edit the crontable often, and Claude Code asks the user before every write under `~/.claude`, so each self-scheduled line cost a permission prompt. The crontable's default is now `~/.config/cscb/crontab`, or `$XDG_CONFIG_HOME/cscb/crontab` when `XDG_CONFIG_HOME` is an absolute path. On a host that followed the setup wizard's suggestion, `~/.config/cscb/` already holds the persona credentials files; the crontable, and the `prompts` directory when the move brings one, are added beside them. See [The crontable](docs/scheduled-prompts.md#the-crontable).

- **It takes effect at the next server start.** CSCB is not restarted for you: the new default and the move below happen at the first start of this release, made by an operator.
- **That start moves an existing crontable.** With `cron_table_path` absent and `SLACK_STATE_DIR` unset, a crontable at `~/.claude/channels/slack/crontab` is moved to `~/.config/cscb/crontab` with its lines unchanged, and the old path becomes a symbolic link to the new file. `server.log` gets one `[slack] cron-migrate: moved the crontable from …` line. Later starts find the old path linking to the new file and do nothing. If the old path is itself a symbolic link to a crontable elsewhere, the new path is linked to that file and the old link is left as it is.
- **Nothing is overwritten.** If a crontable is already at the new path, the server uses it and leaves the old file untouched, with one `[slack] Warning: cron-migrate: a crontable exists both at …` line. The old file's lines are not scheduled until you copy the ones you need into `~/.config/cscb/crontab` and replace the old file with a link: `ln -sfn ~/.config/cscb/crontab ~/.claude/channels/slack/crontab`.
- **The `prompts` directory moves with it.** Relative prompt paths still resolve against the crontable's own directory. When `~/.claude/channels/slack/prompts/` is a directory, the move takes it to `~/.config/cscb/prompts/` and leaves a symbolic link at its old name, with one `[slack] cron-migrate: moved …/prompts to …` line. So `prompts/<file>` lines, and paths naming the old directory, find the same files, and a bot writing a prompt file writes outside `~/.claude`. If the two directories are on different file systems, `~/.config/cscb/prompts` links to the old directory instead, with a `[slack] Warning: cron-migrate:` line, and prompt files written through it still land under `~/.claude`. If the old `prompts` is itself a symbolic link, the new name links to the same directory. Any other relative prompt path that named a file before the move and names none after it gets one `[slack] Warning: cron-migrate: crontable line <n>: …` line naming the absolute path to write in that line. The server never rewrites the line.
- **Running bots keep the old path until they are spawned again.** A resume restores the environment of the persona's last spawn, so a resumed session's `CSCB_CRONTABLE_PATH` still names `~/.claude/channels/slack/crontab`. The link sends its appends to the live file, but they are still writes under `~/.claude` and may still prompt, until the persona is next spawned rather than resumed.
- **Edit the old path only by appending.** An editor or `sed -i` that saves `~/.claude/channels/slack/crontab` by replacing the file also replaces the link with a separate file. That edit is not scheduled, and the next start reports both files. Edit `~/.config/cscb/crontab`, or append to either path with `>>`.
- **Installs with `SLACK_STATE_DIR` or `cron_table_path` set are unchanged.** With `SLACK_STATE_DIR` set, the default stays `crontab` beside `config.json` in that directory. A `cron_table_path` you set is used as written, whatever it names, `~/.config/cscb/crontab` included: nothing is created, moved or linked for it. To keep a default install's crontable where it is, set `cron_table_path` to `~/.claude/channels/slack/crontab` and confirm the change before the restart.
- **The cron log does not move.** `cron.log` stays beside `config.json`; `cron_log_path`'s default is unchanged.
- **A failed move changes nothing, and that start runs on the old crontable.** If the directory can't be created or the file can't be moved, the start keeps `~/.claude/channels/slack/crontab`: the scheduler reads it and the sessions it launches get it as `CSCB_CRONTABLE_PATH`, so every schedule keeps firing. One `[slack] Warning: cron-migrate:` line says why and what to do, and the next start tries again. When `~/.config/cscb/` is on another file system the move copies the file, and a line appended during the copy discards the copy, so no line is lost. On a file system there that takes no hard links, every start fails the move; move the file by hand as the line says, or set `cron_table_path`. Nothing in the move stops the start. The `debug-slack-channel-bots` skill lists every `cron-migrate:` line under "The crontable's location and its move at start".
- **A downgrade keeps the schedules.** An earlier release reads `~/.claude/channels/slack/crontab` and its `prompts/` beside it, which the links resolve to the moved files.

### A resume whose session never starts is no longer repeated forever

A persona whose transcript holds no conversation Claude Code can load (an empty file, one that isn't JSON, or one with only metadata lines) was resumed again about every 90 s, with no end and no notice. agent-director's resume checks only that the transcript file exists, and Claude Code exits before the session starts.

- **A resume counts only once its session starts.** A resume whose row reads `ended` or `missing`, or is gone, before the session reports in is a failed launch. A restart's resume counts toward the restart limit (5 in a row, then the `SpawnCapReached` notice); one made when the persona is brought up, at a start or for a confirmed change, does not, unless a restart joins it while it is still starting.
- **A restart stops once such a resume reaches the limit.** The failure is counted when the server reads the resume's row. A restart, a health check and the server's replacement of an old instance ask the limit again after their reads, so once a read takes the persona to it none of them kills, launches or schedules anything more for the persona. A resume that the server's own kill of the instance ends is not counted.
- **After 2 such resumes in a row, the persona starts fresh.** Its next launch is a reuse spawn of the same instance, without its conversation. Nothing is deleted: the transcript stays on disk, and the old conversation is kept as an earlier life of the instance. The fallback posts nothing to Slack.
- **New `server.log` lines,** including: one containing `its resumed launch ended before reporting in`, `[slack] Resumed launch failed for persona=<key>`, one containing `not resuming its transcript again`, `[slack] Restart for persona=<key> goes no further` with `the persona reached the restart cap while this restart ran`, `[slack] live-row-sequence: not launching <ref> — the persona reached the restart cap while its sequence ran`, and `[slack] counting the resumed launch of <ref> failed`, which is a bug to report. See "Session not restarting after crash" under [Troubleshooting](docs/troubleshooting.md#troubleshooting) in the README, and the debugging skill's section on a resumed launch that ends before it reports in.

---

## 0.12.0 (2026-10-07)

This release adds a second channel mode, fungible mode, beside the declarative mode of 0.11.x. It is not breaking: a 0.11.x configuration loads unchanged and runs in declarative mode.

### Two channel modes

The top-level setting `allow_invited_channels` picks the channel mode for every persona at once. See [Channel modes](docs/channel-modes.md#channel-modes) and [What each mode serves](docs/channel-modes.md#what-each-mode-serves).

- **Declarative mode** (`allow_invited_channels` absent or `false`, the default) serves channels as 0.11.1 does: each persona serves only the channels listed in its `channels`, each at its `delivery`.
- **Fungible mode** (`allow_invited_channels: true`):
  - `channels` and the top-level `permission_prompts` are not read;
  - each persona serves every public or private channel its Slack app is a member of that Slack marks as not externally shared;
  - a channel is served at `mentions` by default, and at `all` only when the persona's agent stored `all` for it with `set_channel_delivery` (see [Delivery values in both modes](docs/channel-modes.md#delivery-values-in-both-modes));
  - each stored choice persists in `channel-delivery.json` in the state directory, beside `config.json`;
  - the persona's permission prompts and notices go to its `invited.permission_prompts`, `"dm"` when it is absent (see [Permission prompts in both modes](docs/channel-modes.md#permission-prompts-in-both-modes));
  - Slack enforces channel membership for the persona's outbound calls.
- **The switch changes through a pending change and its confirmation,** with no restart, in either direction. See [Turning open mode on or off](docs/channel-modes.md#turning-open-mode-on-or-off).
- **Before turning fungible mode on,** read [Who can reach a persona in open mode](docs/channel-modes.md#who-can-reach-a-persona-in-open-mode): an invite then changes who can reach a persona's worker.

### Upgrading from 0.11.x

- **Upgrades stay declarative, with no migration.** A 0.11.x `config.json` loads unchanged, in declarative mode, and nothing rewrites it. Fungible mode begins only when you set `allow_invited_channels` to `true`.
- **No Slack change.** Neither mode needs a new Slack scope, a manifest change or a Slack app re-install.

### What the persona's agent sees

- **A new tool, `set_channel_delivery`,** with two inputs: `channel`, a channel ID, and `delivery`, `mentions` or `all`. In fungible mode it stores the persona's channel delivery for that channel. In declarative mode it is listed in every session and every call is refused.
- **One session instructions text** serves both modes.
- **Tool targets per mode, and Slack's refusals as tool errors,** are described in [Tools](docs/bots.md#tools), with its note on the permission prompt the new tool can raise.

### Downgrading to an earlier release

[Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release) is the maintained copy of this runbook.

Downgrade only to a target supporting the current queue format: after `submitted` and `submission-blocked` records have been used, an older incompatible CSCB is unsupported even after draining, with no migration or replay workaround ([compatibility](docs/agent-director.md#delivery-and-reconnect-compatibility)); follow all four phases even if configuration already fits. A state directory containing `abandoned` records must not be used with an incompatible release: it quarantines the abandonment and re-offers the retained message the operator locally abandoned; draining or compaction cannot make this safe, so keep abandonment records and retained history intact. Earlier releases without Reaction Notice support quarantine queued notices, which cannot be delivered there.

1. **Stop sending and empty the queues:** while the current release runs, change every `thread_hybrid` channel to another delivery value and confirm; wait until every *Thread Memory not saved* or *Thread Memory unreadable* report has been followed by *Thread Memory recovered*; then restart once with `claude-slack-channel-bots clean_restart --server` to tidy the queues at start; wait until `server.log` shows every received item delivered or durably abandoned by the operator. Otherwise explicitly accept that remaining undelivered messages and Reaction Notices are lost on the earlier release. An item's `message-delivered` confirms delivery; `message-abandoned` confirms durable operator abandonment, not delivery; a reaction's `reaction-received` needs either outcome (delivery carries `source=reaction`) or `reaction-withdrawn`, which needs no delivered line.
2. **Disable resume on the current release:** set `resume_enabled` to `false` in `config.json`, [confirm the pending change](docs/reload.md#confirming-a-change), and verify `config.json.last-applied` holds `resume_enabled: false`; keep the server running until applied.

   Then fix or remove each Bot without a supported `agent`. This release skips such a Bot's model/effort and delivery/timing checks, so it can keep values 0.20.0 and 0.19.5 reject: an `effort` outside `low` to `max`, an empty `model`, or `busy_send_timing` without Busy Send. To fix one, set its `agent` to `"claude"` or `"codex"` and confirm, so this release checks its values.

   - Before removing `agent`, save the supported current configuration with matching authority and operator inputs, keeping exact bytes and file presence: copy `config.json`, `config.json.last-applied`, `config.json.request`, `config.json.pending` and `config.json.apply` outside the state directory. This restoration snapshot must have explicit supported Agents, valid Claude delivery choices and applied `resume_enabled: false`.

   - For 0.20.0, discard each Codex Bot's whole entry and delete `agent` and `codex_home` from every remaining Bot in `config.json`. Keep `append_system_prompt_file`, `system_prompt_mode`, `queued_ack_reaction`, `ack_reaction`, `box_admin_channel`, `messages_waiting_grace_period`, `agent_delivery` and `busy_send_timing`. On the running current release, read the preview, confirm and verify `config.json` and `config.json.last-applied` contain no Agent declaration, Codex Bot or `codex_home` before installing 0.20.0; never hand-edit the adopted record.
   - To go back to 0.19.5, make these edits to `config.json` in one change. Stop and remove every Codex Bot entirely, its whole entry, because 0.19.5 cannot run Codex Bots. Remove `agent` from every remaining Bot.
   - Remove `queued_ack_reaction`, `ack_reaction`, `append_system_prompt_file`, `system_prompt_mode` and `codex_home` from every remaining Bot that sets them, keeping the top-level settings. Also remove the top-level keys `box_admin_channel` and `messages_waiting_grace_period` if present, because 0.19.5 rejects both. Nothing else changes: 0.19.5 accepts `agent_delivery` and `busy_send_timing`.
   - Read the pending preview, confirm on the running current release, and verify the applied configuration no longer holds `agent`, a Codex Bot or any of those per-Bot keys before installing 0.19.5. Never hand-edit the adopted record or remove supported top-level defaults, including reaction defaults. Verify `config.json.last-applied` contains neither persona prompt key, neither persona reaction key nor either unsupported top-level key before an earlier loader reads either file.

   - For unchanged identities, the preview says this refuses each Bot on its own, keeps its session and Conversation, and leaves it out of service until the earlier release runs; phase 3 explicitly stops those sessions.
   - Drain all pending work in phase 1 before removing any Bot or rolling back because 0.19.5 cannot deliver removed Codex Bots’ work. Subject to the queue restrictions above, 0.19.5 can read records saved with the queued reaction Off and may record its own queued emoji for cleanup by this release after a later upgrade.
   - To go back to 0.19.4 or earlier, include the following removal in the 0.19.5 edits. Remove `busy_send_timing` together with `agent_delivery` from every Bot in the same `config.json` edit. Read the pending preview and confirm on this running timing-capable release, then verify `config.json.last-applied` no longer holds either key before an earlier loader reads either file.
   - Releases 0.19.2 and earlier refuse a configuration or record containing `agent_delivery`, and the 0.19.4 bridge already rejects `busy_send_timing`. Confirm removal on the bridge only for inputs it can already load, without timing. Removal makes no unsupported downgrade safe.
   - If the target release does not support `queued_ack_reaction`, remove it from `config.json`, confirm while the current server is running, and verify it is absent from `config.json.last-applied`. If the target release does not support `model` and `effort`, remove them from every persona that sets them, confirm while running and verify the applied record holds neither; these precautions replace no phase.
3. **Stop with the bots and roll back both releases:** disable autostart, run `claude-slack-channel-bots stop --stop-bots` and check success; roll back agent-director and CSCB together, never CSCB alone.
   - **Save references:** while stopped, preserve `config.json`/`config.json.last-applied` outside the state directory as a current-format starting baseline, separate from phase 2's supported snapshot. For 0.19.4 or earlier, before calling it bridge-loadable with neither `agent_delivery` nor `busy_send_timing`, verify every other field against the intended bridge; phase 2 removed delivery choices, so it is not delivery-ready. Keep wanted per-Bot timing preferences, `config.json.request`, `config.json.pending`, `config.json.apply` and unconfirmed config differences separately as intent, not confirmation authority.
   - Read `retired-keys.json`'s format only through a projection such as `jq '.version' retired-keys.json`, never a print. For 0.20.0, retain the current record: its full version 1/2 retirement and handoff shapes are compatible, with no Agent declarations or Codex-only fields. For 0.19.5 or earlier, move a version 2 record outside the state directory, even one with an empty `handoffs` section, because that target refuses every version 2 record; leave a version 1 record in place.
   - **Shared sessions:** AD 0.21.1 and earlier have no live-session guard. Before restoring one, end or stop resuming either row of any pair that shares a session through Resume From, such as a handoff's persona and Successor. Otherwise an ordinary resume of each row can start two Claudes on the same Conversation without refusal.
   - **Restore AD:** [remove daily expire](#step-2-remove-the-daily-expire-from-the-sweep-schedule), [reconcile rows](#step-4-wait-for-the-new-rows-to-end), [check sessions](#step-5-check-for-leftover-persona-sessions) and apply the current installation's [existing-AD shutdown/backup checks](docs/migration.md#upgrading-to-per-bot-agent-delivery), independently verifying process exit before restoration. Use the installed AD 0.22.0 release's [operator procedure](https://github.com/gabemahoney/agent-director/blob/v0.22.0/docs/operator-actions.md#going-back-to-the-previous-release) to restore the earlier CSCB's compatible AD, registrations and matching store, preserving external DB/WAL/SHM copies and later-write-loss precautions. Compatible retained versions use its publication-only rollback; a pre-conversion restore requires its explicit non-purge teardown first. Never restore a DB or run an older installer over versioned-layout evidence; the historical 0.12.0 directory-move recipe applies only to that transition. Keep daily expire off until successful re-upgrade, and CSCB/autostart off until phase 4; these phases replace historical rollback steps 8/9.
   - **Prepare earlier CSCB:** install the earlier build with `bun install -g claude-slack-channel-bots@<version>`. For 0.20.0 or 0.19.5, retain phase 2’s target-specific confirmed `config.json` and `config.json.last-applied` with `agent_delivery` and `busy_send_timing` intact. Only if an older target cannot use `channel_mode`, the shared list or `thread_hybrid`, validate old-reference copies from the [preserved upgrade references](docs/migration.md#upgrading-from-018x), which contain no later changes.
   - `channel-delivery.json` is stale and never read by current CSCB. Validate the selected copies with `resume_enabled: false` and phase 2's precautions using that release before restoring them as `config.json`/`config.json.last-applied`. Keep current request/pending/apply files out of the state directory and restore the earlier build's required Claude Code version pin before starting.
   - Only for a target requiring its version 2 record moved aside, replace that record with the compatible `retired-keys.json` backup from [upgrade step 3](docs/migration.md#upgrading-to-per-bot-agent-delivery), restoring no file only if none existed at upgrade. The backup lacks later retirements, so a persona retired since upgrade may resume its retired conversation. If the backup is missing for a record that existed, stop and follow [record recovery](skills/debug-slack-channel-bots/SKILL.md#the-retired-key-record-cant-be-read-or-is-invalid) before starting CSCB.
4. **Start the earlier release fresh, then restore resume:** run `claude-slack-channel-bots start`; verify every bot starts a new conversation with no configuration load error. For 0.20.0 or 0.19.5, verify its MCP launch without `--channels`; require a channels launch only for a verified older target that uses it. Only then set `resume_enabled` back to its previous value and confirm the change. After the fresh start and resume confirmation succeed, re-enable CSCB's autostart (operator action).
   - 0.20.0 and 0.19.5 read retained Thread Memory journals and their seal even after `thread_hybrid` is removed. Only a verified older target without Thread Memory ignores it and leaves its files alone; that target delivers as ordinary messages replies still waiting for a thread decision, or decided since the queue was last tidied; it sets aside those decisions' records as unreadable and logs each in `server.log`, with no alert.

**To upgrade again:** preserve phase 2's supported snapshot as the restoration source for current CSCB, with exact authority and pending inputs; archive the earlier run's files while stopped and verify explicit supported Agents and applied `resume_enabled: false`. From 0.20.0, use the same direct route without a bridge. Re-upgrading from 0.19.5 is then the one-step upgrade in [Upgrading to agent selection](docs/migration.md#upgrading-to-agent-selection). From 0.19.4 or earlier, stage the exact releases and obtain the go-ahead as in step 1 before downtime, disable automation and use the still-installed earlier release's checked `stop --stop-bots`, then apply [step 3's existing-AD shutdown/backup checks](docs/migration.md#upgrading-to-per-bot-agent-delivery) to restore/verify bridge-compatible AD with its own store/registrations and install the 0.19.4 bridge against exact stopped baseline copies containing neither `agent_delivery` nor `busy_send_timing`; keep phase 3's pending intent aside without replaying a confirmation gesture.

On the running bridge, perform step 2's fresh per-Bot choices, config-only edits and preview/confirmation with `reload-applied`/applied-value verification, then steps 3–4's coordinated current install and service/Conversation checks before autostart/[daily expiry](#step-11-schedule-the-daily-expire). Only after that timing-capable release is serving, restore wanted `busy_send_timing` on Busy Send Bots in `config.json` through a fresh preview and confirmation; timing applies at the next fresh start or resume, keeping the Conversation. A Conversation phase 4 intentionally replaced is not recovered; review pending intent afresh afterward. After running a verified older target without Thread Memory, expect *Thread Memory changed while stopped* when the retained journal/seal evidence warrants it; neither a 0.20.0 nor a 0.19.5 round trip alone requires that report.

---

## 0.11.1 (2026-10-06)

- Docs: the switch-over runbook no longer refers to an agent-director install-gate record; the go-ahead is the operator's and is recorded in the switch-over log.

---

## 0.11.0 (2026-10-06)

This release replaces the single-bot setup with **personas**, and runs them on agent-director Phase 1. It is a breaking release: an existing install is converted by hand and switched over together with agent-director, by the runbook at the end of this entry, before the server starts again.

### Requires agent-director Phase 1

- **This release requires agent-director Phase 1 or later.** The server exits at startup on an older agent-director binary, with `ad-below-phase1-floor` or `ad-system-install-too-old` (see [Arrived here from a startup refusal?](#arrived-here-from-a-startup-refusal)).
- **No older CSCB may run on the Phase 1 binary.** This release and agent-director Phase 1 are installed together, by [Switching over to agent-director Phase 1](#switching-over-to-agent-director-phase-1), and rolled back together, by [Rolling back the switch-over](#rolling-back-the-switch-over).
- **Every agent on the host, with every long-running agent-director process, is stopped before either binary change and started again after it.** That holds for the Phase 1 install and for the rollback's restore of the previous binary.
- **CSCB changes no agent-director code.** It works with agent-director Phase 1 as agent-director ships it. See [Prerequisites](README.md#prerequisites).
- **Row deletion moves out of `agent-director`.** agent-director 0.11.0, its Phase 1 release, moves deleting a row and ending a finished row's session into its separate `agent-director-admin` binary. CSCB uses neither: it never deletes a row and never asks agent-director to act on a finished row. Where a case needs more than a checked `agent-director kill`, CSCB's notices point a human to the "Operator actions" section of agent-director's README. See [Destructive changes](docs/reload.md#destructive-changes).

### What's new

- **One server, several personas.** Each persona is its own Slack app with its own name and avatar, runs its own Claude instance in its own working directory, and serves the channels it lists. See [Personas (config.json)](docs/configuration.md#personas-configjson).
- **Per-channel delivery.** Each channel entry says whether the persona gets every message or only @mentions and broadcasts. Several personas can share a channel. See [Delivery values](docs/configuration.md#delivery-values) and [How a persona receives messages](docs/bots.md#how-a-persona-receives-messages).
- **Direct messages per persona.** A persona's DMs switch lets anyone in the workspace DM that persona's app, and lets it start a DM itself. Permission prompts and notices can go to a named contact by DM. See [Direct messages](docs/configuration.md#direct-messages-dmenabled) and [Permission prompts](docs/configuration.md#permission-prompts).
- **Credentials files.** Each persona's tokens live in its own file. The setup wizard's [credentials command](skills/setup-slack-channel-bots/SKILL.md#credentials-command), `claude-slack-channel-bots credentials <persona>`, writes it from your own terminal without echoing the tokens, once both pass a check with Slack. See [Credentials files](docs/configuration.md#credentials-files) and [`claude-slack-channel-bots credentials`](docs/cli.md#claude-slack-channel-bots-credentials).
- **Confirmed configuration changes.** Edits to `config.json` or a credentials file on a running server wait as a pending change with a preview, and apply only when you confirm them. Only the affected personas are torn down or reconnected. The preview warns when a persona couldn't come up: an added one, or one whose changed `claude_config_dir` can't be resolved. See [Reload](docs/reload.md#reload).
- **A broken persona doesn't stop the others.** A persona that can't come up (a missing working directory, a bad credentials file, a Slack app that can't connect) stays down on its own while the others serve, and nothing about it is posted to Slack. `server.log` names the cause; a persona that can't reach Slack logs the failure's message there, with URLs and tokens redacted. See [Troubleshooting](docs/troubleshooting.md#troubleshooting) and the `debug-slack-channel-bots` skill.
- **Scheduled prompts and `/interject` target personas** by name or key. See [Scheduled Prompts](docs/scheduled-prompts.md#scheduled-prompts-cscb_cron) and [Interject](docs/bots.md#interject).
- **`clear-latch` ends one persona's hold by hand.** `claude-slack-channel-bots clear-latch <persona>` ends a *Held: tmux session conflict*, *Held: unusable tmux session name* or *Held: launch start not recorded* hold on the running server, once a human has resolved its cause, with no restart. Ending a hold also clears that persona's restart limit, so a held persona that had reached the limit is brought up too. It reaches the server at `127.0.0.1`, so it needs a `bind` of `127.0.0.1` (the default) or `0.0.0.0`; on any other `bind` the command cannot reach the server. See [`claude-slack-channel-bots clear-latch`](docs/cli.md#claude-slack-channel-bots-clear-latch).
- **A clear by hand answers once it has run.** The clear runs as one piece of work for the persona, in turn with the server's other work for it: it waits behind a check of the persona's hold that is already running, and `clear-latch` answers `cleared` or `was not latched` only once the clear has run. When no answer comes within 30 s, it says the clear is queued and may still run; look for the persona's clear line in `server.log` before trying again. See [`claude-slack-channel-bots clear-latch`](docs/cli.md#claude-slack-channel-bots-clear-latch).
- **`server.port` beside `server.pid`.** The server records its process ID and the port it listens on in `server.port` once it is listening, and removes it on shutdown; `stop` removes it with the PID file, and `clear-latch` uses it to find the server. See [PID file](docs/cli.md#pid-file).
- **`agent_director_call_timeout_ms`.** A new server-wide setting (default `60000`) bounds each agent-director call CSCB makes, in the server and in `stop --stop-bots` and `clean_restart`. Once per start, `server.log` gets one warning line when it is at or below its need, computed from agent-director's timing settings; the server still starts. See [Sizing the agent-director call timeout](docs/agent-director.md#sizing-the-agent-director-call-timeout).
- **agent-director's timing settings are read, never set.** The server reads the nine `[tmux]` settings of `~/.agent-director/config.toml` with agent-director's own rule when it starts and every 120 s after that, and uses them for its own waits and alert thresholds; agent-director's own answers always decide. `server.log` gets one line with the nine values in effect at the first accepted read and whenever a read changes them. See [agent-director's timing settings](docs/agent-director.md#agent-directors-timing-settings).
- **The retired-key record.** `retired-keys.json`, beside `config.json`, holds the keys of retired personas, so a persona removed and added back later starts fresh. A record that can't be read stops the start with `retired-keys-unreadable`. See [Files beside the config file](docs/reload.md#files-beside-the-config-file) and [Startup errors](docs/troubleshooting.md#startup-errors).

### Breaking changes

- **Configuration is a list of personas.** A configuration from an earlier version is rejected at start, with an error naming the offending setting. Nothing is converted automatically. Write the persona configuration by hand as the staged file, which switch-over step 7 puts in place as `config.json`, as [Upgrading to personas](docs/migration.md#upgrading-to-personas) describes; see [Personas (config.json)](docs/configuration.md#personas-configjson) for its format.
- **No persona's key may start with another persona's key.** A configuration with such a pair, such as `dev` and `dev_2` or `team` and `team_admin`, is rejected: it stops a first start, and on a running server it is an `INVALID` pending change. The error names both personas and suggests a new name for the one with the shorter key, such as `team_main`. The reason: tmux matches a session target by prefix unless it is written with `=`, so a human's tmux command without `=` for one persona (for example `tmux attach -t slack_bot_dev`) could reach another persona's session. If you name the personas after the channels your bots served, check the names for such pairs. See [Persona name and key](docs/configuration.md#persona-name-and-key).
- **Tokens come only from credentials files.** Slack tokens are no longer read from environment variables. Create one credentials file per persona with the wizard's [credentials command](skills/setup-slack-channel-bots/SKILL.md#credentials-command) (`claude-slack-channel-bots credentials <persona>`). Switch-over step 1 keeps a copy of the Slack token environment variables the old CSCB uses, for rollback; remove them from the host's environment only after that, as [Upgrading to personas](docs/migration.md#upgrading-to-personas) says.
- **One Slack app per persona.** An existing app can serve one persona; create another app for each additional persona. Re-install the existing app from the current `slack-app-manifest.yml` so it gains the `im:write` scope.
- **The access-control file is retired.** Who can reach a persona is decided only by its `channels`, each channel's `delivery` and its `dm.enabled` switch. The allowlist and pairing flow are gone, and the server never reads the file. Keep `access.json` until rollback is no longer wanted, because the previous CSCB reads it. Set the acknowledgement reaction and reply splitting in `config.json` instead (see [Server-wide settings](docs/server-settings.md#server-wide-settings)).
- **Crontable lines that name channels no longer match.** Such a target matches no persona and is logged `unknown-persona` each time it fires. Rewrite each target as a persona's name or key.
- **Each bot starts fresh once.** Bot instances created before the upgrade are never resumed, so each persona starts once without its prior conversation. Their agent-director rows are kept, never deleted. The switch-over runbook stops the old bots and ends their leftover sessions before the new CSCB first starts (see [Switching over to agent-director Phase 1](#switching-over-to-agent-director-phase-1)); a start that still finds one running ends it with a checked kill and keeps its row.
- **`/interject` requests name a persona.** A request must carry `persona` (a persona's name or key). A body that names only a `channel` is refused with 400. A successful response is `{ "ok": true, "persona": "<name>" }`; it no longer holds `channel` or `cwd`. Update every script that calls `/interject`, including host crontab `curl` lines, to send `persona`. See [Interject](docs/bots.md#interject).

### Behaviour changes you will notice

- **Bot, integration and webhook posts are delivered.** The previous version dropped posts from bots and integrations (Slack's `bot_message` posts and posts with no user). They now reach a persona like any other message; a persona ignores only its own posts. A persona with `delivery: all` in an alerting channel wakes on every alert. Use `delivery: mentions` for such a channel if that is not what you want. See [How a persona receives messages](docs/bots.md#how-a-persona-receives-messages).
- **`@here` and `@channel` wake mention-only personas.** A persona with `delivery: mentions` receives broadcasts as well as its own @mentions. `@everyone` and user-group mentions still don't count. See [Delivery values](docs/configuration.md#delivery-values).
- **Lost messages are reported at the persona's destination.** A message that arrives while a persona's instance can't take it is still lost. The previous version replied in the conversation the message came from; now the persona posts one lost-message notice to its destination (its `permission_prompts` channel, or a DM with its contact), and nothing is posted where the message was sent. See [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A lost-message notice names more recovery states.** Besides the earlier ones, it can report `held for a human`, `cannot launch`, `kill failed`, `not answering` and `starting`; none of them starts a restart. `auto-restart disabled` now says that a persona the server is already retrying comes back when a retry succeeds, and that otherwise a server restart recovers it. See the recovery-state table under "Session not restarting after crash" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A bot killed mid-turn comes back on its own.** The previous version waited for such a bot's turn to settle, which never happened once its tmux session was gone. The server now finds the session gone through agent-director's `read-pane`, which answers that no pane of the bot's launch is there, and relaunches the persona, keeping its conversation, once agent-director has marked its row ended or missing. If agent-director is slow to mark the row, the server asks it to reconcile the row at each health check and posts one *Slow recovery* notice after the third check in a row that still finds the row live. A standalone `find-missing` sweep is no longer needed for this. The same goes for a bot that dies with a permission prompt or question open: agent-director keeps reporting it as waiting on the prompt, but the server checks the session through agent-director and relaunches it, at a start too, without posting *Waiting on a prompt*. See "Bot alive but silently unresponsive (MCP disconnected)" and "A persona posts a *Slow recovery* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A persona stuck on a stale `working` state reconnects.** agent-director can keep reporting a persona as `working` after its turn has ended. The previous version trusted that: a start waited 10 minutes for the turn to end, and the health check put off its reconnect for as long as the state said `working`, so the persona could stay disconnected until the server was restarted. The server now reads the persona's terminal and its conversation transcript. When for a minute the screen has stayed the same, with no busy spinner, API retry message or prompt, and the transcript has ended with a finished reply and not changed, the persona is reconnected, at a start and by the health check. A running turn, a stalled API retry included, is still never interrupted. See [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **Prompts are never typed into, and a persona that can't receive messages is reported.** The previous version could type its reconnect into a session waiting on a question or permission dialog, or, when agent-director couldn't report the session's state, into whatever the session showed. With `session_restart_delay` set to `0` it left a running but unreachable persona down silently. The health check's reconnect now types nothing in those cases. Three notices now say what is wrong and what to do; at most one of them is posted to the persona's destination until it is reachable again: *Waiting on a prompt*, *Not connected* and *Not receiving messages*. See [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A persona whose instance died just before its reconnect comes back at once.** When agent-director found a persona's instance gone in the moment between the server reading its state and typing its reconnect (after a reboot, for example, when several personas start together), the previous version posted a spawn-failure notice and left the persona down until its next restart attempt, so messages sent to it meanwhile were lost. The server now relaunches it straight away, at a start and in the health check. The health check also no longer posts a spawn-failure notice for an instance that is still starting.
- **One stuck persona no longer delays the others at start.** The previous version's start waited up to 10 minutes for a persona whose instance was mid-turn, holding a launch slot and holding back the health check and the check for pending changes for every persona. That launch now goes on in the background, and the start summary line has a `not reconnected` count. See "Reading the start summary" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **Persona sessions run with Claude Code's prompt suggestions off.** Every persona's Claude now launches with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false`. At the end of each turn, Claude Code writes a suggested next prompt in the background, and that background work is the likely cause of agent-director reporting an idle persona as `working`, which holds back its reconnect until the server can prove it idle. When you attach to a persona's tmux session (`tmux attach -t =slack_bot_<key>`), its input box shows no suggested prompt.

### Working through agent-director

- **The server reaches a session only through agent-director.** It starts no tmux process, deletes no agent-director row and never asks agent-director to act on finished rows. See [Destructive changes](docs/reload.md#destructive-changes).
- **The startup version gate.** At start the server refuses an agent-director binary below the client's own minimum (`ad-system-install-too-old`) or below CSCB's Phase 1 floor (`ad-below-phase1-floor`); it launches, kills and deletes nothing, and both classes point to the switch-over runbook's [Arrived here from a startup refusal?](#arrived-here-from-a-startup-refusal). See [Startup errors](docs/troubleshooting.md#startup-errors).
- **The 120 s runtime re-check.** While it runs, the server re-checks the agent-director binary every 120 s, whatever `health_check_interval` is, and stops on a binary that fails either check, leaving every bot running and posting nothing. That stop is not a switch-over case: its startup-errors entry names the debugging skill, which gives its own remedy under [Found while the server was running](skills/debug-slack-channel-bots/SKILL.md#found-while-the-server-was-running). A human checks the agent-director binary the server finds, then either puts agent-director Phase 1 back as that binary, with every agent on the host stopped before that binary change and started again after it, or rolls the host back by [Rolling back the switch-over](#rolling-back-the-switch-over); the old CSCB is never reinstalled onto the migrated store.
- **Install and startup texts point to the runbook.** The install check, the startup gate's agent-director messages, `/publish`'s agent-director check and the install skill no longer give their own advice for changing the host's agent-director or removing a file. They name the README section "Switching over to agent-director Phase 1", and for a host with no agent-director, or one below the agent-director client's minimum, its block [The publishing host](#the-publishing-host), except the startup gate's not-found refusal: it runs on a bot host, where the binary may only be missing from the bot server's launcher HOME or PATH, so it names the section's [step 1](#step-1-check-the-host-and-stage-the-release), whose check of agent-director's version as the workers' user in the bot server's launcher environment shows whether the launcher's HOME or PATH differs from the workers'; for the agent-director npm package they say to check the package installed with CSCB. A startup refusal leads to [Arrived here from a startup refusal?](#arrived-here-from-a-startup-refusal) instead of "start the server again".
- **The install check and `/publish` pass a pre-Phase-1 binary with a note.** `bun run install-check` and `/publish`'s preflight pass a binary the agent-director client accepts that is below CSCB's Phase 1 floor, with a note pointing to the switch-over runbook; the server still refuses it at start. See [Checking your agent-director install](docs/agent-director.md#checking-your-agent-director-install) and [The publishing host](#the-publishing-host).
- **The install skill names the pinned client, relays the note and states the coupling.** The `install-cscb` skill names the agent-director client CSCB pins, `agent-director@0.11.0`, which comes installed with CSCB, and runs no install or upgrade of the client or the binary. On a pass with the install check's `note:` line it relays the note as printed and says the server refuses to start on that binary until the switch-over. It states that this release and agent-director Phase 1 are installed, and rolled back, together, by [Switching over to agent-director Phase 1](#switching-over-to-agent-director-phase-1) and [Rolling back the switch-over](#rolling-back-the-switch-over). See [Installing the install-cscb skill](docs/agent-director.md#installing-the-install-cscb-skill).
- **The startup prompt is answered through agent-director.** After each launch the server watches the instance through agent-director while it starts and presses Enter only on Claude Code's folder-trust or development-channels prompt; it runs no tmux command for this. `server.log` records agent-director's own folder-trust report (`pre_trust`) for each launch. See "A persona's instance waits at a startup prompt" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A persona agent-director refuses is retried on its own.** When agent-director is unreachable or can't act right now, the server retries that persona at 30 s, then 60, 120 and 240 s more, then every 300 s, even with `session_restart_delay` and `health_check_interval` at `0`; a refusal never counts toward the restart limit, and a failed read of a persona's state is never taken as a dead worker. A launch that met a live row of the persona is retried the same way, and its log lines name the retry's cause `collision`. See "A persona is retried after agent-director refuses it" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **`agent-director` or tmux not answering for a persona is reported.** Its destination can get *Not answering*, *Still not answering* and *Answering again*, at most once each per episode. See "A persona posts a *Not answering*, *Still not answering* or *Answering again* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **tmux unavailable, or a re-bound tmux socket, is reported.** A persona for which agent-director can't use tmux gets *tmux unavailable*, or *tmux server changed* when its socket now reaches a different tmux server; the persona is retried on its own and nothing is killed or relaunched because of it. See "A persona posts a *tmux unavailable* or *tmux server changed* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **Slack notices give only a human's agent-director steps.** Every notice that names a command, or points to the "Operator actions" section of agent-director's README, says it is for a human only: no bot acts on it, including a persona that sees the post. The previous version's permission wedge warning told a human to kill the session through tmux and respawn it; it now names only `agent-director read-pane` and `agent-director kill`, whose result the human checks, after which the server brings the persona up again on its own. The *agent-director unreachable* notice now points to the README section "Switching over to agent-director Phase 1" instead of a reinstall. See "Bot appears dead / posts a "blocked on a native Claude Code permission prompt" warning" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **agent-director refusing its config file is an outage, not a failure.** Each persona it refuses gets one *agent-director refuses its config file* notice, and *All clear.* naming `ad-config-malformed` once a call for it reads agent-director's store again. See "A persona posts an *agent-director refuses its config file* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **An error the server can't classify is retried, not counted.** After it has lasted past the alert threshold the persona's destination gets one *Unclassified agent-director error* notice per episode. See "A persona posts an *Unclassified agent-director error* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A persona is held for a human.** A tmux session conflict, conflicting labels on the persona's own row, an unusable recorded session name or a `pending` row with no launch start holds the persona, with one *Held: tmux session conflict*, *Held: unusable tmux session name* or *Held: launch start not recorded* notice pointing to the "Operator actions" section of agent-director's README; the server attempts nothing else for it while it is held. The *Held: tmux session conflict* notice's read-only `agent-director list` command quotes the session name for the shell, and when the name cannot be shown safely the notice leaves that line out and says so. See "A persona posts a *Held: tmux session conflict* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **Every kill's result is checked.** A kill agent-director can't carry out right now is tried up to 3 times, 2 s apart, and nothing is launched over a worker that may still run. A failed kill posts one *Kill failed* notice per episode, and a process that outlived a kill one *Process outlived kill* notice. For a persona no longer in the configuration, or an old instance a persona waits on, nothing is posted: the server writes the notice's text to `server.log` and `startup-errors.log` as a `persona-kill-failed` or `persona-kill-survivor` entry. See "A persona posts a *Kill failed* or *Process outlived kill* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting) and [Startup errors](docs/troubleshooting.md#startup-errors); the `debug-slack-channel-bots` skill checks whether a session of the persona is there with the one-line `read-pane` check under [Listing instances](skills/debug-slack-channel-bots/SKILL.md#listing-instances), with its caveats.
- **An old running instance is replaced step by step.** When a persona must start a new conversation over an old instance that still runs, the server ends it with a checked kill, confirms it has ended, and only then brings the persona up on a new conversation on the same instance. See "Bots come back with no memory of the prior conversation after a reboot" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A fresh start reuses the persona's instance.** A persona that starts a new conversation does so on the same agent-director instance, its old conversation kept as an earlier life; no row is deleted to make room for it, and the conversation-memory warnings say the bot was brought up fresh by a reuse spawn of the same instance. See [What a confirmation applies](docs/reload.md#what-a-confirmation-applies) and [Startup errors](docs/troubleshooting.md#startup-errors).
- **A launch with rejected flags holds the persona.** When agent-director rejects the flags of a persona's launch (`ErrInvalidFlags`), the persona is held with one *Cannot launch* notice until the agent-director binary changes, the persona is removed or changed destructively, or the server restarts. See "A persona posts a *Cannot launch* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **Only proof that a session is gone ends a session agent-director still reads as running.** A refused reconnect, a finished row or a missing row never leads the server to end or replace a running instance. See "Bot alive but silently unresponsive (MCP disconnected)" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).

### Retired personas, launches and holds

- **A retired persona is never resumed.** A persona that is removed, renamed, or whose `name`, `credentials_file` or `working_directory` changes is retired: its session is ended with a checked kill, its row is kept until agent-director's `expire` removes it, and it is never resumed. A persona added back with the same key starts fresh on the same instance. See [Destructive changes](docs/reload.md#destructive-changes).
- **The start sweep keeps every row.** A server start's clean-up of old instances checks each kill and keeps every row, records the key of each persona it finds that is not in the applied configuration as retired, and holds a persona whose own listed row shows a conflict, ending none of its instances. See "Bots come back with no memory of the prior conversation after a reboot" in [Troubleshooting](docs/troubleshooting.md#troubleshooting) and `orphan-cleanup` under [Startup errors](docs/troubleshooting.md#startup-errors).
- **Five new counts in the start summary.** The summary line now ends with `latched`, `retrying`, `waiting on a live-row sequence`, `held on invalid flags` and `fresh as retired keys`; none of them is a failure. See "Reading the start summary" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **An old instance holds its working directory.** While an old instance that may still be running (a renamed, removed or destructively changed persona's, or a stale one a start could not end) is there, no session from its working directory registers, nothing is typed into it, and a persona there comes up once it has ended. See "A persona waits on an old instance in its working directory" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A launch that timed out or is still starting is left alone.** It is never launched over, killed or counted toward the restart limit; after a timed-out launch the startup prompt is still answered. An old or mismatched instance still starting is never typed into: it is replaced by the step-by-step sequence once agent-director's grace period has passed. See "A persona's instance is still starting" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A stuck launch is reported once.** From agent-director's grace period the server checks a launch whose session has not started; at the later of 5 minutes and `pending_grace_seconds` plus 60 s it posts *Launch stuck* for its own launch, which it ends and launches again once, keeping a resumed conversation, or *Session not starting*, with a human's remedies, for any other launch, a failed fresh launch included, which it never ends. No post calls an instance-id collision a bug. See "A persona posts a *Launch stuck* or *Session not starting* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).
- **A held persona is checked every 2 minutes.** The server's own check reads the persona's row once and makes at most one more call, whatever `health_check_interval` is, and ends the hold on its own once its cause is gone, with one *Conflict cleared* or *Hold cleared* notice. See "How a hold ends" under "A persona posts a *Held: tmux session conflict* notice" in [Troubleshooting](docs/troubleshooting.md#troubleshooting).

### Stopping and restarting the bots

- **A precheck runs before anything is stopped.** `stop --stop-bots` and `clean_restart` first check that agent-director answers and that each persona's instance can be read; on a failure nothing is stopped and the command exits 1. See [Precheck before stopping bots](docs/cli.md#precheck-before-stopping-bots).
- **`stop --stop-bots` works on an older agent-director.** On a binary the agent-director client accepts but below CSCB's Phase 1 floor it works as usual; on one below the client's own minimum only the server is stopped, and every bot is left as it is. See [`claude-slack-channel-bots stop`](docs/cli.md#claude-slack-channel-bots-stop).
- **The CLI teardown fails loudly by class.** It decides each pause and kill error by its class, never deletes a row or asks agent-director to act on finished rows, and prints one line per persona it could not stop, also written to `server.log` and `startup-errors.log` as `cli-teardown-failed`, `persona-kill-failed` or `persona-kill-survivor`. See [What the command prints when a bot can't be stopped](docs/cli.md#what-the-command-prints-when-a-bot-cant-be-stopped).
- **`stop --stop-bots` never restarts, and `clean_restart` never leaves the fleet down while agent-director answers.** After a failed teardown `clean_restart` starts the server when agent-director answers its check, and otherwise leaves it stopped and records `clean-restart-not-restarted`. See [When `clean_restart` can't stop a bot](docs/cli.md#when-clean_restart-cant-stop-a-bot).

### Switching over to agent-director Phase 1

The section [Switching over to agent-director Phase 1](docs/migration.md#switching-over-to-agent-director-phase-1) of docs/migration.md is the maintained copy of this runbook; this copy keeps the steps as they stood before agent-director 0.12.0 (last changed in 0.15.1), so its steps and words now differ from that section. Follow docs/migration.md to upgrade to a current release.

This release requires agent-director Phase 1, installed on the host together with it; CSCB changes no agent-director code. The two are installed together, by this runbook, and [rolled back together, by "Rolling back the switch-over"](#rolling-back-the-switch-over).

- Every agent on the host, with every long-running agent-director process (`agent-director serve` included), is stopped before either binary change and started again after it.
- The old CSCB never runs against Phase 1, and the new one never against 0.10.0: no bot server runs between step 3 and step 10, and no side-by-side install under another path is used.
- The switch-over log is your own record, kept wherever you choose until rollback is no longer wanted. Each step says what to record in it.
- Run every command as the workers' user (the user the bot server launches workers as), in the tmux environment step 1 pins.
- Steps marked "operator action" are done by a human on the host; nothing in CSCB does them.

#### Arrived here from a startup refusal?

Your new CSCB is installed and its server refused to start with `ad-below-phase1-floor` or `ad-system-install-too-old`. The refusal launched, killed and deleted nothing, and left your bots as they were.

This block covers only a refusal before agent-director Phase 1 is installed on the host, by step 8 or otherwise. Act in this order:

1. If `config.json` is in persona form and no pre-persona copy of it exists, neither step 1's copy nor one you kept elsewhere, stop here and change nothing: no reinstall, no start and no step 1. Rebuild the pre-persona `config.json` by hand, as [step 8 of "Rolling back the switch-over"](#step-8-reinstall-the-previous-cscb) says. Once you have rebuilt it, follow this block again from its start.
2. Otherwise, first rebuild by hand to their pre-persona form, as [step 8 of "Rolling back the switch-over"](#step-8-reinstall-the-previous-cscb) says, the crontable targets and `/interject` callers that the conversion to personas left in persona form where step 1's copy of them is missing. Then reinstall the previous CSCB, the version step 1 recorded or else the version the host ran before, with the pre-persona `config.json`, crontable, `/interject` callers, `access.json` and Slack token environment variables: from step 1's files, or a pre-persona copy of `config.json` you kept, where they exist, and otherwise from those still in place. Start it, re-enabling the host's autostart for CSCB if it was disabled, as step 8's "no go" branch does. Put the files back by the old state directory's name, `~/.claude/channels/slack`: a start of the new CSCB has already moved that directory to `~/.config/claude-slack-channel-bots` and left a symbolic link at the old name, which the previous CSCB reads through.
3. Then, if agent-director is not 0.10.0 (below 0.7.0 under `ad-system-install-too-old`; 0.7.0 to 0.9.x under `ad-below-phase1-floor`), bring it to 0.10.0 outside this runbook. This block gives no command for it.
4. Then start the runbook at [step 1](#step-1-check-the-host-and-stage-the-release). Step 3 is then the old CSCB's own stop.

**A refusal after Phase 1 was installed.** Installing agent-director Phase 1 migrates agent-director's store. A refusal at step 10, or at any later start of the new CSCB (an autostart, `clean_restart` or the restart in step 4 of "Rolling back the switch-over" included), on a host whose Phase 1 install was step 8's or agent-director's own install on a publishing host, means the server finds the wrong agent-director binary. For that refusal, and only for it:

1. Check the binary. The server finds `$HOME/.agent-director/bin/agent-director` first, then the first `agent-director` on `PATH`. Take the binary path the startup-errors entry names and run `<path> version`, as the workers' user in the bot server's launcher environment.
2. Then either put agent-director Phase 1 back as the binary the server finds, or [follow "Rolling back the switch-over", which starts the previous CSCB](#rolling-back-the-switch-over). To put it back, stop every agent on the host and every long-running agent-director process (`agent-director serve` included) before that binary change, and start them again after it. A human stops any CSCB bot still running through the item "Stopping a set of agents before a binary change" in the "Operator actions" section of agent-director's README. Once the server finds Phase 1, start the new CSCB as [step 10](#step-10-start-the-new-cscb) does.

Never reinstall the old CSCB onto the migrated store. At the restart in step 4 of "Rolling back the switch-over", an agent that could not be stopped still runs: put nothing back and don't follow the rollback again. The new CSCB stays stopped until agent-director has dealt with that agent (as [that step](#step-4-wait-for-the-new-rows-to-end) says), and then this branch applies.

**Phase 1 installed some other way.** A host where agent-director Phase 1 was installed in any other way outside this runbook is not a target of this runbook, the same way step 1 sends a host on any version but 0.10.0 outside it. [Follow "Rolling back the switch-over"](#rolling-back-the-switch-over) and the item "agent-director was installed outside the caller's switch-over" in the "Operator actions" section of agent-director's README. Don't put Phase 1 back and start the new CSCB.

**A stop by the runtime re-check** is not a switch-over case. See [Found while the server was running](skills/debug-slack-channel-bots/SKILL.md#found-while-the-server-was-running) in the debugging skill.

#### The publishing host

`/publish` checks that the publishing host has an agent-director binary the client accepts: 0.7.0, the client's minimum, or later. This runbook starts by staging a release that is already published, so the host that publishes it is covered here:

1. Publish from a host that already passes that check. This is the first choice.
2. A host with no agent-director installs agent-director's Phase 1 release by agent-director's own install, then publishes. It has no agents and nothing to back up.
3. A host below the client's minimum (0.7.0) publishes from another host, and is not a target of this runbook: it brings agent-director to 0.10.0 first, outside this runbook, since step 1 stops on any version but 0.10.0. This block gives no command for it.

A publishing host needs no operator go-ahead.

#### Step 1: Check the host and stage the release

Do this beforehand, with the old CSCB running and still installed as the global package. Nothing goes down in this step.

1. **The go-ahead (operator action).** Confirm the go-ahead for the switch-over on this host, and record it in the switch-over log. The go-ahead is the approval for the switch-over. If there is no go-ahead, stop here, before anything goes down.

   The go-ahead is the operator's decision, and agent-director ships no install-gate file or record. agent-director's Phase 1 install gate is the set of CSCB fixes that must be in place on a host before Phase 1 is installed there. This release, installed together with agent-director Phase 1 as this runbook does, meets it.
2. **agent-director's version.** Run `agent-director version` in the bot server's launcher environment, as the workers' user, the same as the Claude Code check below, and confirm that it shows 0.10.0, the only supported starting point. If it does not, stop here, before anything goes down. A host on an earlier version (below 0.7.0, or 0.7.0 to 0.9.x) first brings agent-director to 0.10.0, outside this runbook; this step names no command for it.
3. **The tmux socket (operator action).** Pin the tmux socket for the bot server's launcher, the host's sweep schedule and the workers. The sweep schedule is whatever runs `agent-director find-missing` on a schedule on your host: a cron entry, a systemd timer or a loop script. Run `tmux display-message -p '#{socket_path}'` from the bot server's launcher, the sweep schedule's environment and a worker's. Confirm that all three print the same path, that it is the pinned path (a `TMUX_TMPDIR` that names a missing path falls back silently to `/tmp`), and that the three share one HOME. A host with no sweep schedule checks the other two, and runs the one step 11 adds in the same environment. Record the result in the switch-over log.
4. **tmux.** Confirm tmux 3.2 or later, with `remain-on-exit` off.
5. **Claude Code.** Run `claude --version` in the bot server's launcher environment (the same user and `PATH` the server launches workers with), and confirm that the workers' Claude Code is 2.1.280 or later: the minimum agent-director states for its exec-form hooks, and the version the fleet runs. On a Claude Code too old for exec-form hooks (older than 2.1.139), each hook prints nothing, agent-director records `ad.hook.ignored` with the reason `no_exec_form`, and every launch stays `pending`. If it is older than 2.1.280, stop here, before anything goes down. In the same environment, run `command -v claude` and confirm that it resolves to Claude Code's native binary or to a wrapper that `exec`s it. A launcher or shim that runs Claude Code as a child process makes agent-director ignore every hook, recording `ad.hook.ignored` with the reason `pid_mismatch`, and every launch stays `pending`; replace such a launcher now.
6. **agent-director's timing settings.** Read all nine keys of the `[tmux]` table of `~/.agent-director/config.toml` (see [agent-director's timing settings](docs/agent-director.md#agent-directors-timing-settings); a missing file, a missing key or `0` means the default) and its `[pause] timeout_seconds` (30 s when the file or the key is missing). Record the effective values in the switch-over log. Confirm that the three windows, `pending_grace_seconds`, `stopping_window_seconds` and `starting_session_seconds`, are the values you intend and each is at or above its minimum: `starting_session_seconds` 60, `stopping_window_seconds` 30, and `pending_grace_seconds` the larger of 30 and ⌈(`create_timeout_ms` + `pipe_close_wait_ms`) / 1000⌉ + 20. A `pending_grace_seconds` above 540 s shortens agent-director's SessionStart wait to 540 s. In the same file, read `[defaults] expire_retention_days`: Phase 1 accepts 1 to 106751, and `0` or a missing key gives 31 days. A negative value or one above 106751 makes Phase 1 refuse its whole configuration with `ErrConfigMalformed`, from the install on: every store-backed verb, `serve` and the hooks. Correct such a value now, and record the effective value in the switch-over log.
7. **The call timeout.** Always computing from this host's values, confirm that the `agent_director_call_timeout_ms` the persona configuration will carry (staged below; `60000` when it leaves the setting out) exceeds the need: the largest ceiling among the verbs CSCB calls, plus the 15 s margin (15000 ms). Record the computed need in the switch-over log. With Q, A, C, W and E the host's `query_timeout_ms`, `action_timeout_ms`, `create_timeout_ms`, `pipe_close_wait_ms` and `kill_exit_wait_ms`, and B its `sweep_budget_seconds` in ms, the ceilings, in ms, are:
   - `kill`: the larger of 2Q + 2A + E + 4W and 3Q + 2A + 5W;
   - `read-pane`: 3Q + A + 4W;
   - `send-keys`: 3Q + 2A + 5W;
   - `pause`: 3Q + 2A + 5W, plus `[pause] timeout_seconds` (times 1000);
   - the launch row, `resume/spawn-with-reuse/plain-spawn` (`resume`, a spawn with reuse and a plain spawn): the larger of Q + C + 2A + 4W and 2Q + C + 3W;
   - `find-missing`: B + Q + W.

   `expire` is not among them: CSCB never calls it. [Sizing the agent-director call timeout](docs/agent-director.md#sizing-the-agent-director-call-timeout) works through examples.
8. **Leftover sessions.** As the workers' user, on the pinned socket, compare `tmux ls` with `agent-director list`, and record in the switch-over log every `slack_bot_` session that no row names.
9. **Stage the new release without installing it.** Choose its exact version, record it in the switch-over log and confirm that it is available to install. Write the persona configuration, with `agent_director_call_timeout_ms`, in a separate file, never `config.json`, which the old CSCB reads. Prepare the Slack apps. Nothing is installed over the global package yet, so step 3's `stop --stop-bots` is the old version's own and reads the old, pre-persona `config.json` from the old state directory, `~/.claude/channels/slack`, where the old package keeps it. In the staged file, name each persona's `credentials_file` in that directory too, never under `~/.config/claude-slack-channel-bots` (step 7 says why). Steps 1, 2, 3, 5 and 6 of [Upgrading to personas](docs/migration.md#upgrading-to-personas) belong here.
10. **Copies for rollback.** Keep copies of the pre-persona `config.json`, the crontable, the `/interject` callers (the host crontab's `curl` lines included), `access.json` and the Slack token environment variables the old CSCB uses. The old CSCB keeps `config.json`, the crontable and `access.json` in the old state directory, `~/.claude/channels/slack`: keep the copies outside it, because the first start in step 10 moves that directory. Record the old CSCB's exact version in the switch-over log beside them.
11. **The orchestrator prompt (operator action).** The shared orchestrator prompt's "ship now" wording may go out any time before the switch-over. The shared orchestrator prompt is the system prompt your orchestrator bots load, for example the file `append_system_prompt_file` names.

#### Step 2: Disable CSCB's autostart

Disable the host's autostart for CSCB until step 10 (operator action), and record it in the switch-over log.

#### Step 3: Stop the old CSCB with its bots

With the old CSCB still installed, run its own stop:

```sh
claude-slack-channel-bots stop --stop-bots
```

This is the old version's own `stop --stop-bots`, which reads the old, pre-persona `config.json` from the old state directory, `~/.claude/channels/slack`, where the old package keeps it, since nothing new is installed before step 7. An operator arriving from a startup refusal has first reinstalled the previous CSCB (see [Arrived here from a startup refusal?](#arrived-here-from-a-startup-refusal)), so this holds for them too. From here until step 10, no bot server runs.

#### Step 4: Wait for the old rows to end

Run `agent-director find-missing`, then wait at most 5 minutes for every `service=cscb` row to read `ended` or `missing`:

```sh
agent-director find-missing
agent-director list --label service=cscb
```

A row still live after that is handled in step 5.

#### Step 5: Check for leftover sessions

As the workers' user, on the socket pinned in step 1, run a read-only `tmux ls`. Look for any old `slack_bot_<name>_<channel>` or `slack_bot_<channel ID>` session, and any live old row. Handle each leftover by its kind:

- **A leftover with a row** (live or finished) is ended in step 6, before the Phase 1 install.
- **A leftover with no row, whose name cannot equal any new persona's `slack_bot_<key>`:** record it in the switch-over log and go on; agent-director matches session names exactly. You may end it later with the exact-name `tmux kill-session -t =<name>`.
- **A leftover with no row, whose name equals a new persona's `slack_bot_<key>`:** note its window ids with a read-only `tmux list-windows -t =<name>`, end it with the exact-name `tmux kill-session -t =<name>`, and make the gone check.

**The gone check**, as the workers' user on the pinned socket: a read-only `tmux ls` no longer shows the session, and a read-only `tmux list-windows -a` shows none of its windows in any other session. A grouped session or a linked window keeps the worker running after its session is ended.

#### Step 6: End the leftovers that have a row

Only if step 5 found a leftover with a row. End each such leftover now, with the still-installed 0.10.0 binary. After the Phase 1 install, a row from before it has no launch token or recorded socket, so no session is ever its current launch's: Phase 1's `kill` fails closed on it, and not even agent-director's option for a finished row ends its session.

For each one:

1. Note the session's window ids, as in step 5.
2. Run `agent-director kill --claude-instance-id <id>` and check its result; on an error, don't delete or respawn. Then make the gone check.
3. If the session or one of its windows remains, end the session with the exact-name `tmux kill-session -t =<name>`, and make the gone check again.
4. Run `agent-director find-missing` until the row reads `ended` or `missing`, for at most 5 minutes.

A leftover that cannot be ended this way means no Phase 1 install: take step 8's "no go" branch, and investigate the leftover with `agent-director list --tmux-session-name <name>`.

#### Step 7: Install the new CSCB without starting it

1. Install the staged package over the global install, without starting it; the autostart stays disabled from step 2:
   ```sh
   bun install -g claude-slack-channel-bots@<the version recorded in step 1>
   ```
2. Put the persona configuration in place as `config.json`, in the old state directory, `~/.claude/channels/slack`, which the new CLI keeps using until the new CSCB's first start.
3. Write each persona's credentials file with the new CLI (see [`claude-slack-channel-bots credentials`](docs/cli.md#claude-slack-channel-bots-credentials)), into the same directory: each `credentials_file` in the staged configuration names a path there.
4. Rewrite crontable targets and `/interject` callers to name personas, in the crontable in the same directory.
5. Run the new install check (see [Checking your agent-director install](docs/agent-director.md#checking-your-agent-director-install)). It passes on the still-installed 0.10.0, with its note.

Steps 4, 7 and 8 of [Upgrading to personas](docs/migration.md#upgrading-to-personas) belong here. From this step the new CSCB is deployed but not started.

**Steps 7 and 8, the call-timeout edit included, must not create `~/.config/claude-slack-channel-bots`.** The credentials command makes the directory of a `credentials_file` that is missing, so a path under `~/.config/claude-slack-channel-bots` creates it. The new CSCB's first start moves the old state directory to `~/.config/claude-slack-channel-bots` in one rename when that does not exist; when it exists, the start merges the old directory into it entry by entry, and a file that differs in the two is a conflict that leaves the old directory in place.

#### Step 8: Install agent-director Phase 1

1. **The go-ahead (operator action).** Confirm that the go-ahead for this host still stands, and record it in the switch-over log.

   **No go.** If there is no go-ahead, there is no Phase 1 install. Reinstall the previous CSCB, the version step 1 recorded, with the `config.json`, crontable, `/interject` callers, `access.json` and Slack token environment variables saved in step 1. Start it on 0.10.0 and re-enable its autostart (operator action). Every other agent this step already stopped is started again on 0.10.0 by its owner (operator action). The runbook stops there.
2. **Stop every other agent (operator action).** Otherwise, before the install, stop every other agent on the host: orchestrators' workers, hand-started sessions and sessions with an `agent-director serve`. Confirm with `agent-director list` that each stopped agent's row reads `ended` or `missing` (a row that 0.10.0 left stuck live for a dead agent is expected), and with a read-only `tmux ls` that no agent session is left. Record it in the switch-over log. An agent that cannot be stopped means "no go".
3. **Back up the store.** Back up `~/.agent-director/state.db` with an online-consistent copy, sqlite3's `.backup`, not a plain file copy, because the store runs in WAL mode:
   ```sh
   sqlite3 ~/.agent-director/state.db ".backup '<backup file>'"
   ```
   The backup is for disaster recovery only. It is not the rollback path.
4. **Install agent-director Phase 1.** Its schema migration adds thirteen columns and the one-row `store_meta` table, which holds the store's id. Confirm that `agent-director version` shows the Phase 1 version.
5. **Write the `[tmux]` values.** Right after the install, before the restarts that follow and so before the new CSCB starts, write any non-default `[tmux]` values you want into `~/.agent-director/config.toml`. A long-running agent-director process reads the file only when it starts.
6. **Restart `serve` (operator action).** Restart every `agent-director serve` process and every other long-running agent-director process still running. Compare process start times to confirm that none is older than the install. Record the version and that result in the switch-over log.
7. **Check the settings again.** Read the nine timing settings and `[pause] timeout_seconds` again as in step 1, and record the effective values. Confirm them and the call timeout as in step 1; if the need has grown, raise `agent_director_call_timeout_ms` in `config.json` before step 10, in the old state directory's copy (step 7's warning applies). Confirm that `agent-director list` answers without `ErrConfigMalformed`.

#### Step 9: Start the other agents again

Every other agent on the host is started again by its owner (operator action), which also starts its `serve` processes on the Phase 1 binary.

#### Step 10: Start the new CSCB

1. **The orchestrator prompt's worker cleanup (operator action).** Before the new CSCB starts, change worker cleanup in the shared orchestrator prompt, and in its source copy if you keep one, from row-delete cleanup to "kill, then leave the row". This change goes out in the same deploy as agent-director Phase 1. Kill-then-leave works on 0.10.0 too, so a rollback does not revert it.
2. **Start the new CSCB**, then re-enable the host's autostart for CSCB (operator action):
   ```sh
   claude-slack-channel-bots start
   ```
   The first start has no last-applied record yet, so it checks `config.json`, records it and applies it; after that, edits wait until you apply them (see [Reload](docs/reload.md#reload)). Each persona starts fresh once. Pre-persona rows are kept and never resumed.

   This start also moves the old state directory: `~/.claude/channels/slack` is renamed to `~/.config/claude-slack-channel-bots`, a symbolic link to it is left at the old name, and the server logs one `[slack] state-migrate: moved the state directory from …` line to `~/.config/claude-slack-channel-bots/server.log`. Edit `config.json` and the other state files through `~/.config/claude-slack-channel-bots` after it.
3. **The post-install check (operator action).** Once every agent has been started again, confirm that `agent-director list --state pending` shows a `launch_started_at` on every row. Record the result in the switch-over log. A row without one is a human's to look at, and the persona whose row it is is held (see "A persona posts a *Held: launch start not recorded* notice" and "How a hold ends" in [Troubleshooting](docs/troubleshooting.md#troubleshooting)).

#### Step 11: Schedule the daily expire

Schedule a daily `agent-director expire` at the default retention, never `--older-than 0d`, as the workers' user in the tmux environment step 1 pinned (operator action). Add it to the host's sweep schedule, the one step 1's socket check names: whatever runs `agent-director find-missing` on a schedule on your host, such as a cron entry, a systemd timer or a loop script. Nothing on the host runs `expire` before this step. A host with no sweep schedule must add one now (operator action), as the workers' user in the tmux environment step 1 pinned, running both `agent-director find-missing` on a schedule ([Migration](docs/migration.md#migration) shows it as a cron entry) and the daily `expire`.

The shared orchestrator prompt's "hold until after" wording goes out now (operator action).

### Rolling back the switch-over

The section [Rolling back the switch-over](docs/migration.md#rolling-back-the-switch-over) of docs/migration.md is the maintained copy of this runbook; this copy keeps the steps as they stood before agent-director 0.12.0 (last changed in 0.15.1), so its steps and words now differ from that section. Follow docs/migration.md to roll back a current release.

This runbook takes the host back to the previous CSCB on agent-director 0.10.0, whether agent-director Phase 1 was installed by [Switching over to agent-director Phase 1](#switching-over-to-agent-director-phase-1) or some other way. Both binaries are rolled back together.

- The previous agent-director is restored only with agent-director's emergency downgrade recipe, in step 6. Never restore `state.db` from the switch-over's backup: the store is shared by every agent-director user on the host, and a restore would drop the rows of other services' workers spawned since the switch-over, leaving them running with no row.
- Every agent on the host, with every long-running agent-director process (`agent-director serve` included), is stopped before the previous binary is restored and started again after it.
- Keep using the switch-over log. Each step says what to record in it.
- Run every command as the workers' user, in the tmux environment switch-over step 1 pinned.
- Steps marked "operator action" are done by a human on the host; nothing in CSCB does them. "Operator actions" is that section of agent-director's README.

#### Step 1: Disable CSCB's autostart for the rollback

Disable the host's autostart for CSCB until step 9 (operator action), and record it in the switch-over log.

#### Step 2: Remove the daily expire from the sweep schedule

Remove the daily `agent-director expire` run that switch-over step 11 added to the host's sweep schedule, the cron entry, systemd timer or loop script that runs it (operator action), and record it in the switch-over log. This comes before the previous binary is restored, because the older `expire` does not check tmux.

#### Step 3: Stop the new CSCB with its bots

```sh
claude-slack-channel-bots stop --stop-bots
```

The command's failure lines are described in [Precheck before stopping bots](docs/cli.md#precheck-before-stopping-bots) and [What the command prints when a bot can't be stopped](docs/cli.md#what-the-command-prints-when-a-bot-cant-be-stopped).

- **A persona in CONFLICT.** If the command exits non-zero naming a persona in CONFLICT, a human follows "Operator actions" for that persona's session, checks the result, and runs `stop --stop-bots` again.
- **When the bots can't be stopped.** If that session cannot be ended that way, or the command exits non-zero because agent-director does not answer or a call stays UNAVAILABLE after its retries, stop the server with plain `stop`, and record in the switch-over log each persona and session the failed command named:
  ```sh
  claude-slack-channel-bots stop
  ```

#### Step 4: Wait for the new rows to end

Run `agent-director find-missing`, then wait at most 5 minutes for every `service=cscb` row, the rows of retired persona keys included, to read `ended` or `missing`:

```sh
agent-director find-missing
agent-director list --label service=cscb
```

A row still live after that (for example a retired key whose kill failed, which `stop --stop-bots` does not cover) is ended by a human:

1. Run `agent-director kill --claude-instance-id <id>`, and check its result; on an error, don't delete or respawn.
2. A `kill` refused with CONFLICT ("not this launch's session") has met a leftover of an earlier launch: handle it as "Operator actions" describes.
3. If these kills keep failing, follow "Operator actions" for that worker, and record it in the switch-over log.

Nothing goes on to step 6 while such a worker runs, because every agent must be stopped before the previous binary is restored.

**When "Operator actions" cannot end it either**, the rollback stops here, with Phase 1 still installed, and the worker is taken to agent-director. So that the fleet does not stay down while agent-director investigates, start the new CSCB again, restore step 2's daily `expire` to the host's sweep schedule, and re-enable the host's autostart for CSCB (operator action). If that start is refused, the new CSCB stays stopped until agent-director has dealt with that worker; then follow "A refusal after Phase 1 was installed" in [Arrived here from a startup refusal?](#arrived-here-from-a-startup-refusal).

#### Step 5: Check for leftover persona sessions

As the workers' user, on the socket switch-over step 1 pinned, run a read-only `tmux ls`, and confirm that no `slack_bot_<key>` session is left. Handle each leftover by whether it has a row and, if it has one, by that row's current state:

- **A leftover whose row is live:** end it with `agent-director kill --claude-instance-id cscb_<key>`, and check its result; on an error, don't delete or respawn. When that `kill` is refused with "not this launch's session", handle it as "Operator actions" describes.
- **A finished row's own leftover session:** handle it as "Operator actions" describes.
- **An operator action refused inside the stopping window or the starting-session bound:** retry it once the longer of the two has passed. Read all nine timing settings again, as in switch-over step 1, for the two windows' values, and record them in the switch-over log. A plain `kill` never refuses for that reason.
- **A leftover with no row:** handle it as in [switch-over step 5](#step-5-check-for-leftover-sessions), against the previous CSCB's session names (`slack_bot_<name>_<channel>` or `slack_bot_<channel ID>`) instead of the new personas'.

Check each result, then run `agent-director find-missing` and switch-over step 5's gone check again. Don't go on while a leftover remains: the previous CSCB's first start deletes every row without a `channel` label.

#### Step 6: Stop every agent and restore the previous agent-director

1. **Stop every other agent (operator action).** Before the previous binary is restored, stop every other agent on the host and every long-running agent-director process: orchestrators' workers, hand-started sessions and sessions with an `agent-director serve`. A `serve` runs inside its Claude session, so that session is stopped too. Confirm as in [switch-over step 8](#step-8-install-agent-director-phase-1): `agent-director list` shows each stopped agent's row `ended` or `missing`, and a read-only `tmux ls` shows no agent session left. Record it in the switch-over log.

   The restore does not begin while any agent runs. If one cannot be stopped, the rollback stops as step 4 says, and every agent this step stopped is started again on Phase 1 by its owner (operator action).
2. **Restore the previous agent-director** with agent-director's emergency downgrade recipe, never from the switch-over's `state.db` backup. The recipe drops the thirteen columns the Phase 1 migration added and its `store_meta` table, which holds the store's id, and stamps schema version 4. It deletes no row or history entry, so the older binary shows every life's history again.

   A later Phase 1 install creates a new store id. A session labelled before the rollback would then read as another agent-director store's session, which agent-director never acts on: one more reason no agent may run across the restore.
3. **Start the other agents again (operator action).** Every other agent on the host is started again by its owner on the previous binary, which also starts its `serve` processes on it.

#### Step 7: Revert the orchestrator prompt's hold wording

Revert the shared orchestrator prompt's "hold until after" wording that switch-over step 11 put out (operator action). The worker cleanup switch-over step 10 changed to "kill, then leave the row" stays: it works on 0.10.0 too.

#### Step 8: Reinstall the previous CSCB

1. Move aside `config.json.last-applied` and `retired-keys.json` (see [Files beside the config file](docs/reload.md#files-beside-the-config-file)), which are in `~/.config/claude-slack-channel-bots` after the new CSCB's first start.
2. Reinstall the previous CSCB, the version switch-over step 1 recorded, or else the version the host ran before, without starting it:
   ```sh
   bun install -g claude-slack-channel-bots@<the previous version>
   ```
3. Put back what switch-over step 1 saved: the pre-persona `config.json`, the crontable, the `/interject` callers (the host crontab's `curl` lines included), `access.json` and the Slack token environment variables. Put `config.json`, the crontable and `access.json` back in the old state directory, by its old name, `~/.claude/channels/slack`: after the new CSCB's first start that name is a symbolic link to `~/.config/claude-slack-channel-bots`, and the previous CSCB reads its files through the link. Leave the link in place, and do not make a directory at the old name.
4. Where switch-over step 1's copy of a file is missing, the operator rebuilds the pre-persona file by hand from the persona configuration, reversing the manual conversion in [Upgrading to personas](docs/migration.md#upgrading-to-personas). No tooling does this: CSCB ships no conversion tooling in either direction.

#### Step 9: Start the previous CSCB

Start the previous CSCB, then re-enable the host's autostart for CSCB (operator action), and record it in the switch-over log:

```sh
claude-slack-channel-bots start
```
