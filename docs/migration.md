# Moving between releases

Installation and rollback instructions; release changes are in [CHANGELOG.md](https://github.com/gabemahoney/claude-slack-channel-bots/blob/main/CHANGELOG.md).

Busy Send bots default to `"busy_send_timing": "next_step"`, including existing bots with no timing key. To keep receiving mid-turn messages only after the turn ends, set `"busy_send_timing": "after_turn"` on each Busy Send persona, confirm the [configuration change](reload.md), then start or resume it. Its Conversation is kept.

## Migration

For current installation, fresh hosts included, follow [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery): this CSCB and agent-director 0.21.2 install together, and CSCB's npm dependency is only the agent-director client. A host already running 0.19.5 skips bridge preparation but keeps the coordinated install checks in [Upgrading to agent selection](#upgrading-to-agent-selection). Only a host needing the 0.18.x schema preparation also follows [Upgrading from 0.18.x](#upgrading-from-018x).

**Existing Codex Bots after upgrading:** give each Bot a fresh spawn to get `--disable=mentions_v2`. Resume keeps its old launch arguments, so restarting alone can leave the flag unapplied.

Use the [documented fresh-Conversation procedure](../skills/debug-slack-channel-bots/SKILL.md#the-personas-own-file): set `resume_enabled` to `false` in `config.json`, confirm and wait for `reload-applied`, then run `claude-slack-channel-bots clean_restart --server` from a terminal. Every persona, including Claude personas, starts a fresh Conversation and loses its old conversation context. Set `resume_enabled` back to `true` and confirm afterward; it takes effect at the following server start, so relaunches before then still start fresh.

- A periodic `agent-director find-missing` sweep is optional for CSCB recovery; [switch-over step 11](#step-11-schedule-the-daily-expire) schedules one where the host has none, as the workers' user on their tmux socket. The host's sweep schedule can be a cron entry, systemd timer or loop script; as a cron entry:
  ```cron
  * * * * * $HOME/.config/agent-director/bin/agent-director find-missing
  ```
- Install `docs/logrotate-startup-errors.conf` as `/etc/logrotate.d/claude-slack-channel-bots`, replacing `USER` with the server's OS account; update an existing snippet to `~/.config/claude-slack-channel-bots/startup-errors.log`.
- Stop an old server before the first start that moves its state directory. Create nothing at the new location first. See [The state directory's location and its move at start](../skills/debug-slack-channel-bots/SKILL.md#the-state-directorys-location-and-its-move-at-start); with `SLACK_STATE_DIR` set, nothing moves.
- **Enable Reaction Notices on each receiving persona's existing app.** Add any missing `reaction_added` and `reaction_removed` bot events and the `mpim:read` bot scope, then reinstall the app, through [Update and reinstall an existing app](../skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app); never paste [the shipped manifest](../slack-app-manifest.yml) over the app's own ([do-not-paste warning](../skills/debug-slack-channel-bots/SKILL.md#the-message-archive-shows-channel-ids-re-install-each-app-to-gain-channelsread-and-groupsread)). Until then, that persona gets no notices for reactions by people or other apps; see [Reaction Notices](bots.md#reaction-notices).

Server notices and already-closed permission prompts posted before the upgrade have no server-post marker, so reactions on them can bring notices as if they were the persona's own replies. Still-open old permission prompts remain excluded, and server notices and permission prompts posted after the upgrade are recognised.

### Upgrading to agent selection

Before either route starts this release, stage the pair through [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery) step 1 and complete its steps 3–4. After the compatible old release performs the checked stop, verify that `agent-director version` reports exactly 0.21.2 in the launcher environment before callers restart. A 0.19.5 host skips bridge preparation.

Upgrade from 0.19.5 straight to this release and restart the server. A 0.19.4 host instead follows [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery), which installs this release.

Either way, this release reads the earlier release's applied record unchanged and refuses each Bot on its own for its missing `agent`. Then:

- Add `"agent": "claude"` to every Bot in `config.json` ([Personas (config.json)](configuration.md#personas-configjson)).
- Wait for and read the pending preview, then [confirm the change](reload.md#confirming-a-change).
- Verify successful application recorded every declaration. If a Bot is still refused, add its Agent (`"agent": "claude"`), then read the preview and confirm again; see [the refusal diagnostic and fix](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused).

For unchanged identities and compatible Claude history, this agent-only confirmation restores each Bot and keeps its session and Conversation. Restoration still requires valid credentials and ordinary bring-up checks, and an ended session needs resume enabled and compatible saved history; see [confirmation effects](reload.md#what-a-confirmation-applies). Saving or restarting alone does not apply an edit.

### Switching over to agent-director Phase 1

This retained runbook is only for the historical Phase 1/markerless transition, using the staged CSCB release compatible with that transition. Its 0.12.0 installer and fresh-once instructions do not install the current release. For current installation, including a prepared bridge host, follow [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery); eligible bridge Conversations are kept. The historical pair is [rolled back together](#rolling-back-the-switch-over).

- Every agent on the host, with every long-running agent-director process (`agent-director serve` included), is stopped before either binary change and started again after it. Each historical CSCB runs only with its compatible CLI: no bot server runs between step 3 and step 10, and no side-by-side install under another path is used.
- The switch-over log is your own record, kept wherever you choose until rollback is no longer wanted. Each step says what to record in it.
- Run every command as the workers' user (the user the bot server launches workers as), in the tmux environment step 1 pins.
- Steps marked "operator action" are done by a human on the host; nothing in CSCB does them.

#### Arrived here from a startup refusal?

The `ad-below-phase1-floor` and `ad-system-install-too-old` diagnostics retain this historical pointer; their refusal launched, killed and deleted nothing. Current hosts follow [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery), including launcher resolution, restoring a compatible previous CSCB for its checked stop and reconstructing missing saved files before restoration; only the historical transition uses [rollback step 8](#step-8-reinstall-the-previous-cscb) before historical step 1. If AD is already upgraded, verify that the launcher resolves the upgraded CLI and its `config_dir`, with no caller crossing the upgrade or copied-binary/template bypass; runtime re-check stops instead use [Found while the server was running](../skills/debug-slack-channel-bots/SKILL.md#found-while-the-server-was-running).

#### The publishing host

`/publish` requires a system-installed CLI admitted by the pinned client: 0.12.0 or later. A successful `bun run install-check` with a note does not admit server start. Fresh/publishing hosts and existing installations needing the current pair follow [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery), including its launcher-environment check; this block is not a direct-install shortcut.

#### Step 1: Check the host and stage the release

Do this beforehand, with the old CSCB running and still installed as the global package. Nothing goes down in this step.

1. **The go-ahead (operator action).** Confirm the go-ahead for the switch-over on this host, and record it in the switch-over log. The go-ahead is the approval for the switch-over. If there is no go-ahead, stop here, before anything goes down.

   The go-ahead is the operator's decision, and agent-director ships no install-gate file or record. agent-director's Phase 1 install gate is the set of CSCB fixes that must be in place on a host before Phase 1 is installed there. This release, installed together with agent-director Phase 1 as this runbook does, meets it.
2. **agent-director's version.** Run `agent-director version` in the bot server's launcher environment as the workers' user. Record its version and resolved path. Stage the released 0.12.0 installer and both binaries, and keep the prior install and flags for restoration. A host already on 0.12.0 or later needs no directory migration; verify its `config_dir` and client compatibility before restarting callers.
3. **The tmux socket (operator action).** Pin the tmux socket for the bot server's launcher, the host's sweep schedule and the workers. The sweep schedule is whatever runs `agent-director find-missing` on a schedule on your host: a cron entry, a systemd timer or a loop script. Run `tmux display-message -p '#{socket_path}'` from the bot server's launcher, the sweep schedule's environment and a worker's. Confirm that all three print the same path, that it is the pinned path (a `TMUX_TMPDIR` that names a missing path falls back silently to `/tmp`), and that the three share one HOME. A host with no sweep schedule checks the other two, and runs the one step 11 adds in the same environment. Record the result in the switch-over log.
4. **tmux.** Confirm tmux 3.2 or later, with `remain-on-exit` off.
5. **Claude Code.** Run `claude --version` in the bot server's launcher environment (the same user and `PATH` the server launches workers with), and confirm that the workers' Claude Code is 2.1.280 or later: CSCB's supported minimum and the version the fleet runs. On a Claude Code too old for exec-form hooks (older than 2.1.139), each hook prints nothing, agent-director records `ad.hook.ignored` with the reason `no_exec_form`, and every launch stays `pending`. If it is older than 2.1.280, stop here, before anything goes down. In the same environment, run `command -v claude` and confirm that it resolves to Claude Code's native binary or to a wrapper that `exec`s it. A launcher or shim that runs Claude Code as a child process makes agent-director ignore every hook, recording `ad.hook.ignored` with the reason `pid_mismatch`, and every launch stays `pending`; replace such a launcher now.
6. **agent-director's timing settings.** Before the AD directory move, read all nine keys of the `[tmux]` table of the existing installation’s `~/.agent-director/config.toml` (an explicit pre-upgrade path exception). If AD is already upgraded, use `~/.config/agent-director/config.toml` instead. A missing file, a missing key or `0` means the default (see [agent-director's timing settings](agent-director.md#agent-directors-timing-settings)). Also read that file’s `[pause] timeout_seconds` (30 s when the file or the key is missing). Record the effective values in the switch-over log. Confirm that the three windows, `pending_grace_seconds`, `stopping_window_seconds` and `starting_session_seconds`, are the values you intend and each is at or above its minimum: `starting_session_seconds` 60, `stopping_window_seconds` 30, and `pending_grace_seconds` the larger of 30 and ⌈(`create_timeout_ms` + `pipe_close_wait_ms`) / 1000⌉ + 20. A `pending_grace_seconds` above 540 s shortens agent-director's SessionStart wait to 540 s. In the same file, read `[defaults] expire_retention_days`: Phase 1 accepts 1 to 106751, and `0` or a missing key gives 31 days. A negative value or one above 106751 makes Phase 1 refuse its whole configuration with `ErrConfigMalformed`, from the install on: every store-backed verb, `serve` and the hooks. Correct such a value now, and record the effective value in the switch-over log.
7. **The call timeout.** Always computing from this host's values, confirm that the `agent_director_call_timeout_ms` the persona configuration will carry (staged below; `60000` when it leaves the setting out) exceeds the need: the largest ceiling among the verbs CSCB calls, plus the 15 s margin (15000 ms). Record the computed need in the switch-over log. With Q, A, C, W and E the host's `query_timeout_ms`, `action_timeout_ms`, `create_timeout_ms`, `pipe_close_wait_ms` and `kill_exit_wait_ms`, and B its `sweep_budget_seconds` in ms, the ceilings, in ms, are:
   - `kill`: the larger of 2Q + 2A + E + 4W and 3Q + 2A + 5W;
   - `read-pane`: 3Q + A + 4W;
   - `send-keys`: 3Q + 2A + 5W;
   - `pause`: 3Q + 2A + 5W, plus `[pause] timeout_seconds` (times 1000);
   - the launch row, `resume/spawn-with-reuse/plain-spawn` (`resume`, a spawn with reuse and a plain spawn): the larger of Q + C + 2A + 4W and 2Q + C + 3W;
   - `find-missing`: B + Q + W.

   `expire` is not among them: CSCB never calls it. [Sizing the agent-director call timeout](agent-director.md#sizing-the-agent-director-call-timeout) works through examples.
8. **Leftover sessions.** As the workers' user, on the pinned socket, compare `tmux ls` with `agent-director list` by discovering IDs first, then reading session details. On a current CLI, take `instance_id` values from the list, then run `agent-director get --instance-id <instance_id>` for each ID needing a `tmux_session_name` comparison; `list --tmux-session-name <name>` can select candidates without returning that field. A failed or vanished detail read leaves ownership unresolved: never treat it as proof that a session has no owner or authorization to end it. For a pre-0.12 CLI, use its old list fields and step 6's identifier branch instead. After successful detail comparisons, record in the switch-over log every `slack_bot_` session that no row names; steps 5 and 6 retain the human-only leftover actions.
9. **Stage the new release without installing it.** Choose its exact version, record it in the switch-over log and confirm that it is available to install. On an existing-persona host (0.11.0 or later), retain the current persona configuration and credentials files, persona keys, `working_directory`, `claude_config_dir`, `resume_enabled` and state paths; check the existing call timeout against item 7. Nothing is installed over the global package yet, so step 3 uses the old package's own stop command against its current files. The rest of this item applies only to a pre-persona host (0.10.x). Write the persona configuration, with `agent_director_call_timeout_ms`, in a separate file, never `config.json`, which the old CSCB reads. Prepare the Slack apps. Nothing is installed over the global package yet, so step 3's `stop --stop-bots` is the old version's own and reads the old, pre-persona `config.json` from the old state directory, `~/.claude/channels/slack`, where the old package keeps it. In the staged file, name each persona's `credentials_file` in that directory too, never under `~/.config/claude-slack-channel-bots` (step 7 says why). Steps 1, 2, 3, 5 and 6 of [Upgrading to personas](#upgrading-to-personas) belong here.
10. **Copies for rollback.** On an existing-persona host (0.11.0 or later), back up the current persona `config.json`, credentials files, crontable, `/interject` callers and state files, including `config.json.last-applied` and `retired-keys.json` when present, outside the state directory. Record their current paths for restoration. On a pre-persona host (0.10.x), keep copies of the pre-persona `config.json`, the crontable, the `/interject` callers (the host crontab's `curl` lines included), `access.json` and the Slack token environment variables the old CSCB uses. The old CSCB keeps `config.json`, the crontable and `access.json` in the old state directory, `~/.claude/channels/slack`: keep the copies outside it, because the first start in step 10 moves that directory. Record the old CSCB's exact version in the switch-over log beside them.
11. **The orchestrator prompt (operator action).** The shared orchestrator prompt's "ship now" wording may go out any time before the switch-over. The shared orchestrator prompt is the system prompt your orchestrator bots load, for example the file `append_system_prompt_file` names.

#### Step 2: Disable CSCB's autostart

Disable the host's autostart for CSCB until step 10 (operator action), and record it in the switch-over log.

#### Step 3: Stop the old CSCB with its bots

With the old CSCB still installed, run its own stop: `claude-slack-channel-bots stop --stop-bots`.

On an existing-persona host (0.11.0 or later), this is the old package's own stop command, reading its current persona configuration and state paths. On a pre-persona host (0.10.x), this is the old version's own `stop --stop-bots`, which reads the old, pre-persona `config.json` from the old state directory, `~/.claude/channels/slack`, where the old package keeps it, since nothing new is installed before step 7. An operator arriving from a startup refusal has first reinstalled the previous CSCB (see [Arrived here from a startup refusal?](#arrived-here-from-a-startup-refusal)), so this holds for them too. From here until step 10, no bot server runs.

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

Only if step 5 found a leftover with a row. End each such leftover now, with the still-installed previous binary. After the Phase 1 install, a row from before it has no launch token or recorded socket, so no session is ever its current launch's: Phase 1's `kill` fails closed on it, and not even agent-director's option for a finished row ends its session.

For each one:

1. Note the session's window ids, as in step 5.
2. With a pre-0.12 CLI, take `<id>` from the old `claude_instance_id` field returned by `agent-director list` (any extraction pipeline must read `.claude_instance_id`, not `.instance_id`), then run `agent-director kill --claude-instance-id <id>` and check its result; on an error, don't delete or respawn. These old names are an explicit migration exception while that CLI remains installed. If AD is already on 0.12.0 or later, use the returned `instance_id` and run `agent-director kill --instance-id <id>` and check its result; on an error, don't delete or respawn. Then make the gone check.
3. If the session or one of its windows remains, end the session with the exact-name `tmux kill-session -t =<name>`, and make the gone check again.
4. Run `agent-director find-missing` until the row reads `ended` or `missing`, for at most 5 minutes.

A leftover that cannot be ended this way means no Phase 1 install: take step 8's "no go" branch, and investigate the leftover with `agent-director list --tmux-session-name <name>`.

#### Step 7: Install the new CSCB without starting it

1. Install the staged package over the global install, without starting it; the autostart stays disabled from step 2: `bun install -g claude-slack-channel-bots@<the version recorded in step 1>`.
2. On an existing-persona host (0.11.0 or later), retain its current persona configuration and paths. On a pre-persona host (0.10.x), put the persona configuration in place as `config.json`, in the old state directory, `~/.claude/channels/slack`, which the new CLI keeps using until the new CSCB's first start.
3. On an existing-persona host, retain its credentials files and paths. On a pre-persona host (0.10.x), write each persona's credentials file with the new CLI (see [`claude-slack-channel-bots credentials`](cli.md#claude-slack-channel-bots-credentials)), into the same directory: each `credentials_file` in the staged configuration names a path there.
4. On an existing-persona host, retain the current crontable and `/interject` callers. On a pre-persona host (0.10.x), rewrite crontable targets and `/interject` callers to name personas, in the crontable in the same directory.
5. Run the new install check (see [Checking your agent-director install](agent-director.md#checking-your-agent-director-install)). An older CLI is refused by the 0.12.0 client minimum, retained by the installed 0.21.2 client; do not start CSCB until step 8 installs the required CLI.

On a pre-persona host (0.10.x), steps 4, 7 and 8 of [Upgrading to personas](#upgrading-to-personas) belong here. From this step the new CSCB is deployed but not started.

For a host whose state has not yet moved to the current directory, **steps 7 and 8, the call-timeout edit included, must not create `~/.config/claude-slack-channel-bots`.** The credentials command makes the directory of a `credentials_file` that is missing, so a path under `~/.config/claude-slack-channel-bots` creates it. The new CSCB's first start moves the old state directory to `~/.config/claude-slack-channel-bots` in one rename when that does not exist; when it exists, the start merges the old directory into it entry by entry, and a file that differs in the two is a conflict that leaves the old directory in place.

#### Step 8: Install agent-director Phase 1

1. **The go-ahead (operator action).** Confirm that the go-ahead for this host still stands, and record it in the switch-over log.

   **No go.** If there is no go-ahead, there is no Phase 1 install. Reinstall the previous CSCB, the version step 1 recorded, and restore its version-appropriate files at the paths saved in step 1. On an existing-persona host (0.11.0 or later), restore the persona configuration, credentials files, crontable, `/interject` callers and saved state, including `config.json.last-applied` and `retired-keys.json` when backed up. On a pre-persona host (0.10.x), restore the `config.json`, crontable, `/interject` callers, `access.json` and Slack token environment variables saved in step 1. Start it on the previous compatible CLI and re-enable its autostart (operator action). Every other agent this step already stopped is started again on the previous compatible CLI through its launcher (operator action). The runbook stops there.
2. **Stop every other agent (operator action).** Otherwise, before the install, disable everything that starts agents and stop every other agent on the host: orchestrators' workers, hand-started sessions and sessions with an `agent-director serve`. Stop every long-running AD process and every caller, including TypeScript clients, before the installer runs. Use the still-installed CLI's `kill` and `find-missing` to reconcile stopped agents, using step 6's version-specific identifiers and flags. Confirm with `agent-director list` that all rows are non-live (`ended` or `missing`), with a read-only `tmux ls` that no agent session is left, and with process checks that all workers, callers, serves and launchers are stopped. Record it in the switch-over log. An unresolved live row or a process that cannot be stopped means "no go": do not run the installer, delete rows or edit SQL to fake a terminal state. No agent may run across the upgrade; the installer enforces this with `ErrAgentsLive`.
3. **Back up the store and locate the original install.** Run from a shell agent-director did not start, in the directory the original installer ran in (or the same repository). Before the move, the default store is `~/.agent-director/state.db`. For an external `[store] db_path`, save `state.db`, `state.db-wal` and `state.db-shm` while all callers are stopped; the installer migrates an external store in place and rollback needs that copy. Keep the original installer flags and registrations in the switch-over log.
4. **Install released agent-director 0.12.0 with its own installer.** Follow [agent-director's installer instructions](https://github.com/gabemahoney/agent-director/blob/v0.12.0/skills/install-agent-director/SKILL.md). Do not copy binaries by hand or create templates in the new directory first. The installer moves `~/.agent-director` to `~/.config/agent-director`, keeps the original as `~/.agent-director.pre-move-<timestamp>`, migrates the store to schema 9, and migrates config and templates. Preserve that kept directory until rollback is no longer wanted. Fix any manual PATH, hook or MCP entries the installer reports, including entries under other Claude config directories; confirm `agent-director version` reports 0.12.0 or later and the new `config_dir`.
5. **Write the `[tmux]` values.** Right after the install, before the restarts that follow and so before the new CSCB starts, write any non-default `[tmux]` values you want into `~/.config/agent-director/config.toml`. A long-running agent-director process reads the file only when it starts.
6. **Restart callers (operator action).** Restart every `agent-director serve` process and every caller, including TypeScript clients. Compare process start times to confirm that none is older than the install. Record the version and that result in the switch-over log.
7. **Check the settings again.** Read the nine timing settings and `[pause] timeout_seconds` again as in step 1, and record the effective values. Confirm them and the call timeout as in step 1; if the need has grown, raise `agent_director_call_timeout_ms` in `config.json` before step 10, in the host's current configuration at its existing path (step 7's warning applies if the state directory has not yet moved). Confirm that `agent-director list` answers without `ErrConfigMalformed`.

#### Step 9: Start the other agents again

Every other agent on the host is started again through its launcher (operator action), which also starts its `serve` processes on the Phase 1 binary.

#### Step 10: Start the new CSCB

1. **The orchestrator prompt's worker cleanup (operator action).** Before the new CSCB starts, change worker cleanup in the shared orchestrator prompt, and in its source copy if you keep one, from row-delete cleanup to "kill, then leave the row". This change goes out in the same deploy as agent-director Phase 1. Kill-then-leave works on 0.10.0 too, so a rollback does not revert it.
2. **Start the new CSCB**, then re-enable the host's autostart for CSCB (operator action):

   On a host already running personas (0.11.0 or later), check each persona before starting: `agent-director get --instance-id cscb_<key>`.
   Record the row's state, labels and `session_id`. Keep the persona's key, `working_directory` and `claude_config_dir` unchanged, and confirm on the pinned tmux socket that no leftover session has the persona's session name. Record the results in the switch-over log.

   Start the server: `claude-slack-channel-bots start`.
   During this historical markerless transition only, each earlier-release bot starts a fresh conversation once, including bots already running personas (0.11.0 or later). Memory files are kept; the old conversation context is not retained. The replacement row carries `tag_prompt=1`. A row without the marker is never resumed or typed into. A live row read `working` or `check_permission` is left alone until eligible; one read `waiting`, `pending` or `ask_user` is replaced through the checked recovery path.

   On a host switching over from a pre-persona release (0.10.x), the first start has no last-applied record yet, so it checks `config.json`, records it and applies it; after that, edits wait until you apply them (see [Reload](reload.md#reload)). Each persona starts fresh once during this upgrade. Pre-persona rows are kept and never resumed.

   For this historical transition, check each replacement with the `agent-director get` command above: it must carry the marker and a new `session_id`. Record the result in the switch-over log. Later restarts resume the marked replacement when `resume_enabled` is enabled, the row is `ended` or `missing`, its current `session_id` is non-empty and `transcript_status: present`; check `server.log` for `spawnForPersona: attempting resume for …`. agent-director 0.12.0 resumes only the current session, with no older-transcript fallback. The prepared bridge-to-current upgrade below requires no replacement Conversation or new `session_id`.

   A host already using the current state directory keeps that path; with `SLACK_STATE_DIR` set, nothing moves. On a pre-persona host (0.10.x) still using the old default path, this start also moves the old state directory: `~/.claude/channels/slack` is renamed to `~/.config/claude-slack-channel-bots`, a symbolic link to it is left at the old name, and the server logs one `[slack] state-migrate: moved the state directory from …` line to `~/.config/claude-slack-channel-bots/server.log`. Edit `config.json` and the other state files through `~/.config/claude-slack-channel-bots` after it. An existing-persona host still using an earlier default state directory follows the state-directory move described in [Migration](#migration); keep its configuration and credentials paths intact.
3. **The post-install check (operator action).** Once every agent has been started again, use `agent-director list --state pending` to discover pending instance IDs. For each returned instance ID, run `agent-director get --instance-id <instance_id>` and check `launch_started_at` in that Full Row if it still reads `pending`. Record the result in the switch-over log.

   Before judging a still-pending row, wait for CSCB's [settle-qualified final reading](agent-director.md#agent-directors-timing-settings); a transient missing launch start is not a hold verdict.

   On the final qualified read of a still-pending row, a row without one is a human's to look at, and the persona whose row it is is held; an invalid launch start also counts as absent. Follow the human checks under "A persona posts a *Held: launch start not recorded* notice" in [Troubleshooting](troubleshooting.md#troubleshooting). Messages stay queued, and delivery resumes after the hold clears on a reported-in read (`waiting`, `working`, `ask_user` or `check_permission`), `ended`, `missing` or no row.

#### Step 11: Schedule the daily expire

Schedule a daily `agent-director expire` at the default retention, never `--older-than 0d`, as the workers' user in the tmux environment step 1 pinned (operator action). Add it to the host's sweep schedule, the one step 1's socket check names: whatever runs `agent-director find-missing` on a schedule on your host, such as a cron entry, a systemd timer or a loop script. Nothing on the host runs `expire` before this step. A host with no sweep schedule must add one now (operator action), as the workers' user in the tmux environment step 1 pinned, running both `agent-director find-missing` on a schedule ([Migration](#migration) shows it as a cron entry) and the daily `expire`.

The shared orchestrator prompt's "hold until after" wording goes out now (operator action).

### Rolling back the switch-over

This runbook takes the host back to the previous CSCB on its previous compatible agent-director, whether agent-director Phase 1 was installed by [Switching over to agent-director Phase 1](#switching-over-to-agent-director-phase-1) or some other way. Both binaries are rolled back together.

An earlier CSCB release without Reaction Notice support quarantines queued Reaction Notices; undelivered notices cannot be delivered by that release. This is separate from restoring agent-director's store below.

- Stop all callers before restoring the previous agent-director using the released way-back procedure in step 6: restore the retained old directory and any external store's pre-upgrade copy. Schema 9 has no SQL downgrade. Data written since the upgrade is lost; restart only callers compatible with the restored CLI, including the previous CSCB.
- The store is shared by every agent-director user on the host. Without stopping all callers first, a restore would drop the rows of other services' workers spawned since the switch-over, leaving them running with no row.
- Every agent on the host, with every long-running agent-director process (`agent-director serve` included), is stopped before the previous binary is restored and started again after it.
- Keep using the switch-over log. Each step says what to record in it.
- Run every command as the workers' user, in the tmux environment switch-over step 1 pinned.
- Steps marked "operator action" are done by a human on the host; nothing in CSCB does them. "Operator actions" is that section of agent-director's README.

#### Step 1: Disable CSCB's autostart for the rollback

Disable the host's autostart for CSCB until step 9 (operator action), and record it in the switch-over log.

#### Step 2: Remove the daily expire from the sweep schedule

Remove the daily `agent-director expire` run that switch-over step 11 added to the host's sweep schedule, the cron entry, systemd timer or loop script that runs it (operator action), and record it in the switch-over log. This comes before the previous binary is restored, because the older `expire` does not check tmux.

#### Step 3: Stop the new CSCB with its bots

Run `claude-slack-channel-bots stop --stop-bots`.

The command's failure lines are described in [Precheck before stopping bots](cli.md#precheck-before-stopping-bots) and [What the command prints when a bot can't be stopped](cli.md#what-the-command-prints-when-a-bot-cant-be-stopped).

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

1. Run `agent-director kill --instance-id <id>`, and check its result; on an error, don't delete or respawn.
2. A `kill` refused with CONFLICT ("not this launch's session") has met a leftover of an earlier launch: handle it as "Operator actions" describes.
3. If these kills keep failing, follow "Operator actions" for that worker, and record it in the switch-over log.

Nothing goes on to step 6 while such a worker runs, because every agent must be stopped before the previous binary is restored.

**When "Operator actions" cannot end it either**, the rollback stops here, with Phase 1 still installed, and the worker is taken to agent-director. So that the fleet does not stay down while agent-director investigates, start the new CSCB again, restore step 2's daily `expire` to the host's sweep schedule, and re-enable the host's autostart for CSCB (operator action). If that start is refused, the new CSCB stays stopped until agent-director has dealt with that worker; then follow the already-upgraded CLI check in [Arrived here from a startup refusal?](#arrived-here-from-a-startup-refusal).

#### Step 5: Check for leftover persona sessions

As the workers' user, on the socket switch-over step 1 pinned, run a read-only `tmux ls`, and confirm that no `slack_bot_<key>` session is left. Handle each leftover by whether it has a row and, if it has one, by that row's current state:

- **A leftover whose row is live:** end it with `agent-director kill --instance-id cscb_<key>`, and check its result; on an error, don't delete or respawn. When that `kill` is refused with "not this launch's session", handle it as "Operator actions" describes.
- **A finished row's own leftover session:** handle it as "Operator actions" describes.
- **An operator action refused inside the stopping window or the starting-session bound:** retry it once the longer of the two has passed. Read all nine timing settings again, as in switch-over step 1, for the two windows' values, and record them in the switch-over log. A plain `kill` never refuses for that reason.
- **A leftover with no row:** handle it as in [switch-over step 5](#step-5-check-for-leftover-sessions), against the previous CSCB's session names: `slack_bot_<key>` for an existing-persona release (0.11.0 or later); for a pre-persona release (0.10.x), the previous CSCB's session names (`slack_bot_<name>_<channel>` or `slack_bot_<channel ID>`) instead of the new personas'.

Check each result, then run `agent-director find-missing` and switch-over step 5's gone check again. Don't go on while a leftover remains. When rolling back to a pre-persona release (0.10.x), the previous CSCB's first start deletes every row without a `channel` label. This row-deletion warning does not apply when restoring an existing-persona release (0.11.0 or later).

#### Step 6: Stop every agent and restore the previous agent-director

1. **Stop every other agent (operator action).** Disable everything that starts agents. Before the previous binary is restored, stop every other agent on the host and every long-running agent-director process: orchestrators' workers, hand-started sessions and sessions with an `agent-director serve`. A `serve` runs inside its Claude session, so that session is stopped too. Stop every caller, including TypeScript clients, as well. Confirm as in [switch-over step 8](#step-8-install-agent-director-phase-1): `agent-director list` shows each stopped agent's row `ended` or `missing`, and a read-only `tmux ls` shows no agent session left. Record it in the switch-over log.

   The restore does not begin while any agent runs. Every row must be non-live and every worker, session, caller, serve and launcher stopped before restoration. An unresolved row means no go; do not delete rows or edit SQL to fake a terminal state. If one cannot be stopped, the rollback stops as step 4 says, and every agent this step stopped is started again on Phase 1 (operator action).
2. **Restore the previous agent-director** using [the released 0.12.0 way-back procedure](https://github.com/gabemahoney/agent-director/blob/v0.12.0/docs/operator-actions.md#going-back-to-the-previous-release). Set the new directory aside and restore the kept `~/.agent-director.pre-move-*` directory to `~/.agent-director`; restore any external store from its pre-upgrade copy. Restore registrations, hooks and paths with the previous release's own installer and its original flags, following that procedure. Schema 9 has no downgrade recipe: a binary swap or SQL column removal cannot roll it back. Data written since the upgrade is lost. Restart only callers compatible with the restored CLI.
3. **Start the other agents again (operator action).** Every other agent on the host is started again on the previous binary, which also starts its `serve` processes on it.

#### Step 7: Revert the orchestrator prompt's hold wording

Revert the shared orchestrator prompt's "hold until after" wording that switch-over step 11 put out (operator action). The worker cleanup switch-over step 10 changed to "kill, then leave the row" stays: keep the cleanup compatible with the restored CLI.

#### Step 8: Reinstall the previous CSCB

1. Move aside `config.json.last-applied` and `retired-keys.json` from the upgraded run (see [Files beside the config file](reload.md#files-beside-the-config-file)), which are in the host's current state directory after the new CSCB's first start. For rollback to an existing-persona release (0.11.0 or later), restore their switch-over step 1 copies along with the other saved state in item 3; do not discard the previous release's applied configuration or retired-key state.
2. Reinstall the previous CSCB, the version switch-over step 1 recorded, or else the version the host ran before, without starting it: `bun install -g claude-slack-channel-bots@<the previous version>`.
3. For rollback to an existing-persona release (0.11.0 or later), restore the saved persona configuration, credentials files, crontable, `/interject` callers and state files, including the last-applied and retired-key records when backed up, at the paths recorded in switch-over step 1. Keep the persona keys, `working_directory`, `claude_config_dir` and `resume_enabled` unchanged. For rollback to a pre-persona release (0.10.x), put back what switch-over step 1 saved: the pre-persona `config.json`, the crontable, the `/interject` callers (the host crontab's `curl` lines included), `access.json` and the Slack token environment variables. Put `config.json`, the crontable and `access.json` back in the old state directory, by its old name, `~/.claude/channels/slack`: after the new CSCB's first start that name is a symbolic link to `~/.config/claude-slack-channel-bots`, and the previous CSCB reads its files through the link. Leave the link in place, and do not make a directory at the old name.
4. The following manual conversion applies only when rolling back to a pre-persona release (0.10.x). Where switch-over step 1's copy of a file is missing, the operator rebuilds the pre-persona file by hand from the persona configuration, reversing the manual conversion in [Upgrading to personas](#upgrading-to-personas). No tooling does this: CSCB ships no conversion tooling in either direction.

#### Step 9: Start the previous CSCB

Start the previous CSCB, then re-enable the host's autostart for CSCB (operator action), and record it in the switch-over log: `claude-slack-channel-bots start`.

### Upgrading from 0.18.x

This is schema preparation only, hand-run while CSCB is stopped, before the bridge preparation in [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery). Use the [configuration reference](configuration.md#personas-configjson); no converter or compatibility reader chooses values for you.
1. **Stop all old writes.** Disable autostart and run the old package's `claude-slack-channel-bots stop --stop-bots`; verify it succeeds before installing the 0.19.4 bridge without starting it. Keep services and bots stopped through this schema preparation; the joint procedure controls subsequent starts.
2. **Preserve references outside the state directory.** Copy `config.json`, `config.json.last-applied`, `channel-delivery.json` and pending edits (`config.json.pending` or an edited, unconfirmed `config.json`), keeping their bytes and dates. These are manual references only: this release never reads `channel-delivery.json` and refuses removed configuration keys; see [Removed configuration keys](../skills/debug-slack-channel-bots/SKILL.md#removed-configuration-keys) for their replacements.
3. **Prepare one baseline by hand.** Start from the preserved applied configuration (`config.json.last-applied`) when present, otherwise the preserved `config.json`, retaining its unrelated settings and defaults; set aside the edited `config.json`'s unconfirmed differences as pending intent before reconciling channel choices below. Write the same complete current-format configuration to `config.json` and `config.json.last-applied`, before the first start; the latter is adopted as the applied baseline. Keep the reference copies untouched.
   - Choose `channel_mode: "strict"` or `"open"`, whatever the starting mode. For every channel in either old source (that configuration or the preserved reference `channel-delivery.json`), deliberately transfer its value into the persona's one shared `channels` list or retire it, including `off`; never infer writer order from file dates. A transferred non-off value is active in strict mode once membership is verified; explicit `off` stays silent. An unlisted, newly verified member gets `off` in strict or `mentions` in open. A value in another persona's destination channel applies as written there. See [saved and effective delivery](channel-modes.md#delivery-values-in-both-modes).
   - Choose one `permission_prompts` destination per persona when old destinations differ: everyone in the chosen channel sees its prompts and notices; a DM goes to `dm.contact`. A formerly implicit DM now needs explicit `permission_prompts: "dm"`, `dm.enabled: true` and `dm.contact`; a channel destination must be listed. See [Permission prompts in both modes](channel-modes.md#permission-prompts-in-both-modes).
   - Give every reference from an inactive, removed or renamed persona, or another app identity, an explicit disposition; nothing is inherited silently. You may choose `thread_hybrid` now, but the upgrade carries no Joined Threads.
   - Keep pending channel, mode, credential-location and unrelated edits separately for later review; starting confirms none of them. Leave queues in place: accepted work retains its original text, queued emoji and reminder facts.
4. **Finish or correct preparation before proceeding.** An interrupted pair, invalid value or destination, or removed key can refuse the start without changing the baseline or queues; the error identifies the invalid setting, and a removed-key error names its replacement. Correct both baseline files and retry. An unreadable old reference requires an explicit replacement choice. For damage after adoption, use [reviewed repair](../skills/debug-slack-channel-bots/SKILL.md#reload-shared-recovery), not another hand-written baseline; [destination failures](../skills/debug-slack-channel-bots/SKILL.md#persona-destination-failed) have their own checks.
5. **Update every existing app and reinstall once.** Add whichever of the `member_joined_channel` and `channel_left` bot events and the `channels:read` and `groups:read` scopes the app lacks, as `slack-app-manifest.yml` names them, without pasting that manifest over the app's own (see the [do-not-paste warning](../skills/debug-slack-channel-bots/SKILL.md#the-message-archive-shows-channel-ids-re-install-each-app-to-gain-channelsread-and-groupsread)); [Update and reinstall an existing app](../skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app) has the steps. Inspect the current app; once its persona runs, record that evidence and read back setup and inventory separately. A new manifest install needs no extra reinstall.
6. **Continue with bridge preparation and the coordinated install** in [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery); do not start current CSCB before that install completes. Startup membership catch-up finds changes while stopped and memberships neither old source held. A leave still absent at start is found; a leave and rejoin wholly during downtime, with no evidence of absence, is not reconstructed, so the channel keeps its value. Complete step 5's record and readback on the running persona.
7. **Restore wanted pending edits as ordinary edits**, read the new preview and confirm it. See [Editing the configuration](reload.md#editing-the-configuration) for pending intent and [Confirming a change](reload.md#confirming-a-change) for confirmation and retries.

### Upgrading to personas

For a pre-persona host needing the historical Phase 1 transition, do steps 1, 2, 3, 5 and 6 in the separate staged file at [switch-over step 1](#step-1-check-the-host-and-stage-the-release); do steps 4, 7 and 8 at [switch-over step 7](#step-7-install-the-new-cscb-without-starting-it). That historical transition starts fresh conversations while keeping memory files and removes the Claude Code version pin. It is preparation, not permission to start current CSCB on 0.12.0; continue through [Upgrading to per-Bot Agent Delivery](#upgrading-to-per-bot-agent-delivery).
1. **Rewrite `config.json` by hand.** A configuration from an earlier major version stops the server at start, with an error that names the offending setting and says the configuration must be converted to personas. Nothing is converted automatically and the file is not changed. Write a `personas` list as described in [Personas (config.json)](configuration.md#personas-configjson); the server-wide settings keep their names. The `debug-slack-channel-bots` skill covers this error under "Pre-persona configuration".
2. **Pick persona names whose keys don't start with one another.** The configuration check rejects such a pair. If your bots were named `team`, `team_admin`, …, don't name a persona `team` beside `team_admin`: give the shorter name a suffix, such as `team_main` (see [Persona name and key](configuration.md#persona-name-and-key)).
3. **Set the reply settings in `config.json`.** Choose top-level `queued_ack_reaction` and `ack_reaction`, or use their defaults after checking both emoji exist in the Slack workspace; custom emoji must exist before configuration. See [Acknowledgement reactions](server-settings.md#acknowledgement-reactions). If you had changed how replies are split, set `reply_chunk_limit` and `reply_chunk_mode` there too.
4. **Move the tokens into credentials files.** Tokens come only from each persona's credentials file. Create one [credentials file](configuration.md#credentials-files) per persona, then remove any token environment variables you exported for the previous version.
5. **Give each persona its own Slack app.** Your existing app can serve one persona; create another app for each additional persona using the [setup wizard's configuration-token path or manual fallback](../skills/setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install). Use [Update and reinstall an existing app](../skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app) to add the `im:write`, `channels:read` and `groups:read` bot scopes to the existing app and re-install it; the `debug-slack-channel-bots` skill has the steps under "A persona can't open a DM" and "The message archive shows channel IDs". Also follow [Migration](#migration) for the reaction events, `mpim:read` and reinstall.
6. **Decide who can reach each persona.** Choose strict or open mode, the shared `channels` list with explicit delivery values, one `permission_prompts` destination and `dm.enabled`. See [Delivery values](configuration.md#delivery-values), [Direct messages](configuration.md#direct-messages-dmenabled) and [Who can reach a persona in open mode](channel-modes.md#who-can-reach-a-persona-in-open-mode).
7. **Rewrite crontable lines to name personas.** A crontable target that names a channel matches no persona, and the line is logged `unknown-persona` each time it fires. Rewrite each target as a persona's name or key (see [Scheduled Prompts](scheduled-prompts.md#scheduled-prompts-cscb_cron)).
8. **Update `/interject` callers to send `persona`.** A request without `persona` is refused with 400, and a successful response holds only `ok` and `persona`. Change every script that calls `/interject`, including host crontab `curl` lines, to name a persona by name or key (see [Interject](bots.md#interject)).

### Upgrading to per-Bot Agent Delivery

Use Bun >=1.4.1 for this CSCB release's installation and server launcher; see [Prerequisites](../README.md#prerequisites).

1. **Install the 0.19.4 bridge first:** record the operator's go-ahead and exact current CSCB version; stage that package and the released AD `v0.21.2` installer/assets, verifying release identities and availability before downtime. Existing Bots also need published `claude-slack-channel-bots@0.19.4`; unavailable releases mean stop, with no RC/source substitute.
   - **Classify the host:** as the workers' user, check the bot launcher's HOME/PATH and preferred `$HOME/.config/agent-director/bin/agent-director`; run `agent-director version` only when its binary is found. Locate any existing installation, store or workers even without Bots, recording the resolved binary, `config_dir`, store and user/HOME/tmux identity; a missing command alone proves no fresh host.
   - **No existing Bots:** skip bridge preparation and continue at step 3; only when AD installation, state and workers are all absent is there no old-CLI reconciliation, store restore or migration to invent. A host with AD state/workers still needs step 3's existing-AD checks; resolve an absent compatible CLI before proceeding.
   - **Existing Bots:** complete only applicable [historical pre-persona/markerless](#switching-over-to-agent-director-phase-1) or [0.18.x schema preparation](#upgrading-from-018x), then disable autostart and use the still-installed compatible release's [`claude-slack-channel-bots stop --stop-bots`](cli.md#claude-slack-channel-bots-stop), checking success. Install with `bun install -g claude-slack-channel-bots@0.19.4` and run `claude-slack-channel-bots start` on its compatible AD, retaining persona keys, directories, resume settings, store and Conversations; relocate the files again if that start moves their state directory.
2. **Prepare every Claude Bot on the running bridge:** ask for each Bot's `"agent_delivery": "typed"` or `"agent_delivery": "busy_send"` and write only `config.json` using the [configuration choices](configuration.md#personas-configjson). Read the fresh preview, [confirm](reload.md#confirming-a-change), and verify `reload-applied` and every chosen value in `config.json.last-applied` before upgrading; never hand-edit an adopted applied record. This delivery-only confirmation keeps the bridge's Bot/session/Conversation unchanged; saving or restarting confirms nothing.
3. **Install this CSCB release and agent-director 0.21.2 together in one coordinated install step:** reconfirm the go-ahead and staged identities. Keep CSCB stopped between these changes. The following shutdown/backup checks apply only to installations, state or workers that exist:
   - **CSCB:** disable existing autostart; for Bots, use the still-installed bridge's `claude-slack-channel-bots stop --stop-bots` and check success (the compatible 0.19.5 release performs this stop when bridge preparation was skipped). Stop an existing server without Bots with plain `claude-slack-channel-bots stop`, restoring its compatible CLI first if absent; skip this only when neither CSCB installation nor server exists. Back up existing stopped config/applied state, keeping unconfirmed intent separately.
   - **Existing AD installation, state or workers, even without Bots:** disable agent launchers and sweep/expiry automation; stop all workers, callers and long-running AD processes, including TypeScript clients and `agent-director serve`, through the compatible installed release's checked stop/kill procedure. Run `agent-director find-missing` and `agent-director list` to verify all affected rows are `ended` or `missing`, and independently verify process exit and no agent sessions/windows on the recorded socket; non-live rows alone prove no exit. Unresolved rows, processes or sessions mean stop, without an installer, fabricated row, SQL edit or side-by-side bypass.
   - **Existing-install backup:** retain original flags/install directory, registrations, config/templates, installation and compatible store, including external SQLite DB/WAL/SHM files where present; keep each store with its own binary version. For a genuinely new AD install, choose the working directory and flags with the released installer; no original-install lookup or old-store backup is required.
   - **Install:** from a shell AD did not launch, follow [the released AD 0.21.2 installer](https://github.com/gabemahoney/agent-director/blob/v0.21.2/skills/install-agent-director/SKILL.md), including its applicable existing-install/store precautions; use its staged installer in the original directory/repository for an existing installation or the chosen directory for a new one. Replace the placeholders below with the recorded version/path and reviewed flags, omitting flags only as that installer directs; never copy a binary by hand.
     ```sh
     bash <absolute path to staged v0.21.2 install.sh> --from-release v0.21.2 <reviewed installer flags>
     bun install -g claude-slack-channel-bots@<exact current version recorded in step 1>
     ```
   - **Verify:** run `agent-director version` in the launcher environment; its resolved binary must report the staged 0.21.2 identity and intended `config_dir`; fix stale PATH/hook/MCP registrations using that installer. Recheck [settings and call timeout](agent-director.md#sizing-the-agent-director-call-timeout) under the recorded user/HOME/tmux identity, then restart only compatible callers and verify their process start identities postdate installation.
4. **Start and verify the Bots return with their Conversations:** before a first server start, complete [Quick Start](../README.md#quick-start) steps 2–4 once: verify the installed package's two postinstall files exist, configure personas with explicit delivery choices for Claude, explicit supported Agents on all entries, and no Claude delivery fields on Codex, and write credentials only through the operator's terminal command. Then run `claude-slack-channel-bots start`; check every expected Bot's applied choice and actual service, comparing eligible existing Bots' `session_id`/Conversation with the bridge record; this path requires no new Conversation for those Bots.
   - A missing choice refuses only that Bot: add its own choice, read/confirm the preview and follow [restoration](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused) and [reload effects](reload.md#what-a-confirmation-applies).
   - A host check alone proves no [covered-delivery compatibility](agent-director.md#delivery-and-reconnect-compatibility); enable intended autostart, launchers and compatible sweep/daily expiry only after choices, service and applicable Conversation continuity are verified.
   - After this upgrade, give existing Codex Bots the [fresh-spawn rollout](#migration) described in the Migration notes; resume alone retains their old launch arguments.

### Downgrading to an earlier release

Downgrade only to a target supporting the current queue format: after `submitted` and `submission-blocked` records have been used, an older incompatible CSCB is unsupported even after draining, with no migration or replay workaround ([compatibility](agent-director.md#delivery-and-reconnect-compatibility)); follow all four phases even if configuration already fits. A state directory containing `abandoned` records must not be used with an incompatible release: it quarantines the abandonment and re-offers the retained message the operator locally abandoned; draining or compaction cannot make this safe, so keep abandonment records and retained history intact. Earlier releases without Reaction Notice support quarantine queued notices, which cannot be delivered there.

1. **Stop sending and empty the queues:** while the current release runs, change every `thread_hybrid` channel to another delivery value and confirm; wait until every *Thread Memory not saved* or *Thread Memory unreadable* report has been followed by *Thread Memory recovered*; then restart once with `claude-slack-channel-bots clean_restart --server` to tidy the queues at start; wait until `server.log` shows every received item delivered or durably abandoned by the operator. Otherwise explicitly accept that remaining undelivered messages and Reaction Notices are lost on the earlier release. An item's `message-delivered` confirms delivery; `message-abandoned` confirms durable operator abandonment, not delivery; a reaction's `reaction-received` needs either outcome (delivery carries `source=reaction`) or `reaction-withdrawn`, which needs no delivered line.
2. **Disable resume on the current release:** set `resume_enabled` to `false` in `config.json`, [confirm the pending change](reload.md#confirming-a-change), and verify `config.json.last-applied` holds `resume_enabled: false`; keep the server running until applied.

   Then fix or remove each Bot without a supported `agent`. This release skips such a Bot's model/effort and delivery/timing checks, so it can keep values 0.19.5 rejects: an `effort` outside `low` to `max`, an empty `model`, or `busy_send_timing` without Busy Send. To fix one, set its `agent` to `"claude"` or `"codex"` and confirm, so this release checks its values.

   Before removing `agent`, save the supported current configuration with matching authority and operator inputs, keeping exact bytes and file presence: copy `config.json`, `config.json.last-applied`, `config.json.request`, `config.json.pending` and `config.json.apply` outside the state directory. This restoration snapshot must have explicit supported Agents, valid Claude delivery choices and applied `resume_enabled: false`.

   To go back to 0.19.5, the release before this one, make these edits to `config.json` in one change:
   - Stop and remove every Codex Bot entirely, its whole entry, because 0.19.5 cannot run Codex Bots.
   - Remove `agent` from every remaining Bot.
   - Remove `queued_ack_reaction`, `ack_reaction`, `append_system_prompt_file`, `system_prompt_mode` and `codex_home` from every remaining Bot that sets them, keeping the top-level settings. Also remove the top-level keys `box_admin_channel` and `messages_waiting_grace_period` if present, because 0.19.5 rejects both.
   - Nothing else changes: 0.19.5 accepts `agent_delivery` and `busy_send_timing`.

   Read the pending preview, confirm on the running current release, and verify the applied configuration no longer holds `agent`, a Codex Bot or any of those per-Bot keys before installing 0.19.5. Never hand-edit the adopted record or remove supported top-level defaults.

   Verify `config.json.last-applied` contains neither persona prompt key, neither persona reaction key nor either unsupported top-level key before an earlier loader reads either file. Leave supported top-level reaction defaults in place when removing persona overrides.

   The 0.19.5 queue reader can read records saved with the queued reaction Off. It may record its own queued emoji, which this release uses for cleanup after a later upgrade.

   The queue restrictions above still apply. Drain all pending work in phase 1 before removing any Bot or rolling back. Removed Codex Bots cannot deliver pending work on 0.19.5.

   For unchanged identities, the preview says this refuses each Bot on its own, keeps its session and Conversation, and leaves it out of service until the earlier release runs; phase 3 explicitly stops those sessions.

   To go back to 0.19.4 or earlier, make the 0.19.5 edits, then also the removal and precautions below.

   Remove `busy_send_timing` together with `agent_delivery` from every Bot in the same `config.json` edit; read the pending preview and confirm on this running timing-capable release. Verify `config.json.last-applied` no longer holds either key before an earlier loader reads either file.

   Releases 0.19.2 and earlier refuse a configuration or record containing `agent_delivery`; the 0.19.4 bridge already rejects `busy_send_timing`. Confirm removal on the bridge only for inputs it can already load, without timing; removal makes no unsupported downgrade safe.

   If the target release does not support `queued_ack_reaction`, remove it from `config.json`, confirm while the current server is running, and verify it is absent from `config.json.last-applied`. If the target release does not support `model` and `effort`, remove them from every persona that sets them, confirm while running and verify the applied record holds neither; these precautions replace no phase.
3. **Stop with the bots and roll back both releases:** disable autostart, run `claude-slack-channel-bots stop --stop-bots` and check success; roll back agent-director and CSCB together, never CSCB alone.
   - **Save references:** while stopped, preserve `config.json`/`config.json.last-applied` outside the state directory as a current-format starting baseline, separate from phase 2's supported snapshot. For 0.19.4 or earlier, before calling it bridge-loadable with neither `agent_delivery` nor `busy_send_timing`, verify every other field against the intended bridge; phase 2 removed delivery choices, so it is not delivery-ready. Keep wanted per-Bot timing preferences, `config.json.request`, `config.json.pending`, `config.json.apply` and unconfirmed config differences separately as intent, not confirmation authority.
   - **Restore AD:** [remove daily expire](#step-2-remove-the-daily-expire-from-the-sweep-schedule), [reconcile rows](#step-4-wait-for-the-new-rows-to-end), [check sessions](#step-5-check-for-leftover-persona-sessions) and apply the current installation's [existing-AD shutdown/backup checks](#upgrading-to-per-bot-agent-delivery), independently verifying process exit before restoration. Use the installed release's [operator procedure](https://github.com/gabemahoney/agent-director/blob/v0.21.1/docs/operator-actions.md#going-back-to-the-previous-release) to restore the earlier CSCB's compatible AD, registrations and matching store, preserving external DB/WAL/SHM copies and later-write-loss precautions; the historical 0.12.0 directory-move recipe applies only to that transition. Keep daily expire off until successful re-upgrade, and CSCB/autostart off until phase 4; these phases replace historical rollback steps 8/9.
   - **Prepare earlier CSCB:** install the earlier build, for example `bun install -g claude-slack-channel-bots@<version>`, then select the configuration for that target. For 0.19.5, carry forward phase 2's confirmed `config.json` and `config.json.last-applied` with `agent_delivery` and `busy_send_timing` intact. Only for an older target whose loader cannot use `channel_mode`, the shared list or `thread_hybrid`, use the [preserved upgrade references](#upgrading-from-018x), which contain no later changes, and validate old-reference copies; `channel-delivery.json` is stale and never read by current CSCB. In either case, validate copies with `resume_enabled: false` and phase 2's precautions using that release before restoring them as `config.json`/`config.json.last-applied`. Keep current request/pending/apply files out of the state directory and restore the earlier build's required Claude Code version pin before starting.
4. **Start the earlier release fresh with channels, then restore resume:** run `claude-slack-channel-bots start`; verify every bot starts a new conversation with that release’s channels launch and no configuration load error. Only then set `resume_enabled` back to its previous value and confirm the change. After the fresh start and resume confirmation succeed, re-enable CSCB's autostart (operator action).

The earlier release ignores Thread Memory and leaves its files alone; it delivers as ordinary messages replies still waiting for a thread decision, or decided since the queue was last tidied; it sets aside those decisions' records as unreadable and logs each in `server.log`, with no alert.

**To upgrade again:** preserve phase 2's supported snapshot as the restoration source for current CSCB, with exact authority and pending inputs; archive the earlier run's files while stopped and verify explicit supported Agents and applied `resume_enabled: false`. Re-upgrading from 0.19.5 is then the one-step upgrade in [Upgrading to agent selection](#upgrading-to-agent-selection). From 0.19.4 or earlier, stage the exact releases and obtain the go-ahead as in step 1 before downtime, disable automation and use the still-installed earlier release's checked `stop --stop-bots`, then apply [step 3's existing-AD shutdown/backup checks](#upgrading-to-per-bot-agent-delivery) to restore/verify bridge-compatible AD with its own store/registrations and install the 0.19.4 bridge against exact stopped baseline copies containing neither `agent_delivery` nor `busy_send_timing`; keep phase 3's pending intent aside without replaying a confirmation gesture.

On the running bridge, perform step 2's fresh per-Bot choices, config-only edits and preview/confirmation with `reload-applied`/applied-value verification, then steps 3–4's coordinated current install and service/Conversation checks before autostart/[daily expiry](#step-11-schedule-the-daily-expire). Only after that timing-capable release is serving, restore wanted `busy_send_timing` on Busy Send Bots in `config.json` through a fresh preview and confirmation; timing applies at the next fresh start or resume, keeping the Conversation. A Conversation phase 4 intentionally replaced is not recovered; review pending intent afresh afterward, and expect *Thread Memory changed while stopped* on upgrading again.

---

## Upgrading from pre-v0.6 (v0.5.x → v0.6.x)

1. **Remove old hook files.** Delete `~/.claude/hooks/permission-relay.sh` and `~/.claude/hooks/ask-relay.sh` if present; installation leaves them in place. The permission relay runs through agent-director.
2. **Remove stale hook entries.** In `~/.claude/settings.json`, remove only objects inside `hooks.PermissionRequest` whose `hooks[].command` ends in `permission-relay.sh`, or inside `hooks.PreToolUse` with `"matcher": "AskUserQuestion"` whose `hooks[].command` ends in `ask-relay.sh`.
