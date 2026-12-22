# CLI Reference

## `claude-slack-channel-bots start`

Checks that `STATE_DIR/config.json` or `STATE_DIR/config.json.last-applied` exists, then starts the server in the background. If neither exists it exits 1 with `missing prerequisite: config.json not found at <path>, and no config.json.last-applied at <path>`. It reads no Slack token; the server checks the configuration and credentials.

The server checks agent-director's version and store ownership ([Startup errors](troubleshooting.md#startup-errors)), then listens using the last-applied record, or validates, records and applies `config.json` when no record exists ([Reload](reload.md#reload)). Only then does it write `STATE_DIR/server.pid`; conversation context is preserved when possible. The server starts even if all [configured personas are refused and stay down](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused).

`start` waits up to 30 seconds for that PID file. The outcomes are:

- **The server is up:** `start` prints `[slack] Server starting in background (PID 12345)` and exits 0.
- **The server exits during startup:** `start` exits 1. It prints `[slack] Server failed to start (exit code 1). From <path>/server.log:`, followed by the last lines (at most 20) the server wrote there, which carry the server's own reason.
- **The server is still starting after 30 seconds:** `start` exits 0 and leaves it running, printing `[slack] Server is still starting in the background (PID 12345) after 30s — its log is <path>/server.log`.

Startup failures exit 1: `[slack] Fatal: configuration error —` plus the loader's message ([Configuration rejections](../skills/debug-slack-channel-bots/SKILL.md#configuration-rejections)); `[slack] Fatal: last-applied record error —` plus its cause ([preserve the record and restore trustworthy evidence](../skills/debug-slack-channel-bots/SKILL.md#the-last-applied-record-cant-be-read-or-is-invalid)); `reload-record-write-failed` ([Troubleshooting](troubleshooting.md#troubleshooting)); or `[slack] Server is already running (PID <pid>). Exiting.`. Never delete the last-applied record to bypass a failure.

---

## `claude-slack-channel-bots stop`

- **Missing `STATE_DIR/server.pid`** — prints `server is not running` and exits 0.
- **Stale PID file** (process no longer running): removes the PID file and `server.port`, prints `server is not running (removed stale PID file)`, exits 0.
- **Live process** — sends `SIGTERM` and waits up to `stop_timeout` seconds (default 30s, from the last-applied record when available) before escalating to `SIGKILL`. Once the process exits, it prints `[slack] Server stopped.` or `[slack] Server killed.` and removes the [PID file](#pid-file) and `server.port`.

On `SIGTERM`, the server allows up to three seconds total within `stop_timeout` for [already-typed drafts](../skills/debug-slack-channel-bots/SKILL.md#typed-shutdown-settle) before closing connections. It sends at most one Enter per eligible draft, only when agent-director reports the bot waiting, and waits for no reply. Unsubmitted work stays queued for receipt checks and redelivery after restart.

Plain `stop` leaves bots running. With `--stop-bots`, a successful [precheck](#precheck-before-stopping-bots) lets the server shut down first so it can’t relaunch a bot and lose its `ended` row during [teardown](#what-the-command-prints-when-a-bot-cant-be-stopped). Teardown includes every configured persona, even refused ones, and preserves each row and `session_id` for resume.

- **Teardown result** — if any persona can’t stop, `stop --stop-bots` [reports failures](#what-the-command-prints-when-a-bot-cant-be-stopped), leaves the server stopped and exits 1. Otherwise it returns the server stop’s status, counting *Process outlived kill* as stopped.
- **Old binary** — `stop --stop-bots` makes no version check of its own, so a client-admitted binary can still [stop bots for switch-over](migration.md#switching-over-to-agent-director-phase-1). Below the [client minimum](../skills/debug-slack-channel-bots/SKILL.md#the-two-cli-commands-on-an-old-binary), it stops only the server and exits 1 with `stop --stop-bots: only the server was stopped; every worker and row was left as it is`.
- **Unreadable configuration** — a bad record, missing file or pre-persona configuration prints `[slack] stop --stop-bots: could not load config — skipping bot teardown:` with the cause. The command connects to agent-director with the default timeout and checks no persona. A connection failure stops nothing except in the old-binary case above, and success stops only the server.

---

## `claude-slack-channel-bots clean_restart`

```sh
claude-slack-channel-bots clean_restart --server
claude-slack-channel-bots clean_restart <bot name or key> [<bot name or key>…]
claude-slack-channel-bots clean_restart <bot> --from-agent <agent id>
```

Use `--server` alone or [name the bots](#restarting-named-bots), using the key for a name starting with `-` and [Handoff Restart](#handoff-restart) to switch one bot’s Conversation. Missing, empty or misplaced arguments and unknown flags print usage on stderr, stop nothing and exit 2. **Run from a terminal** because selecting the calling bot ends the CLI too, leaving `--server` stopped or a named Codex bot dependent on [health checks](../skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots) if its relaunch request is lost.

### `clean_restart --server`

After the [precheck](#precheck-before-stopping-bots), the server stops with its [bounded submission window](#claude-slack-channel-bots-stop). The CLI [stops all supported personas](#what-the-command-prints-when-a-bot-cant-be-stopped) in parallel, preserving each row and `session_id`. If every teardown succeeds, `clean_restart` returns the start’s exit status and the server decides which Conversations to resume or start fresh.

`clean_restart` logs its progress to `STATE_DIR/clean_restart.log`. The lines that end it with an error (config load failure, agent-director initialization failure, a failed precheck, a persona it could not stop, the alert that the server was not started, start failure) are also printed to the terminal, and so is any *Process outlived kill* text from the teardown, even on a run that goes on to start the server.

`clean_restart` reads `exit_timeout` from the last-applied record or, if absent, `config.json`, without applying pending edits. A load failure prints `[slack] clean_restart: failed to load config:` and the loader’s error, exits 1 and stops nothing. Preserve a bad record and `config.json` for [recovery](../skills/debug-slack-channel-bots/SKILL.md#the-last-applied-record-cant-be-read-or-is-invalid).

- **Stopped personas** include instances already ended, missing or gone and those whose force-kill succeeded or reported *Process outlived kill*. See [recovery after a failed teardown](#when-clean_restart-cant-stop-a-bot).
- **No supported personas** (empty or all refused): no bot is torn down; the server is stopped and started. Refused personas are excluded from every precheck, probe, pause, kill and relaunch wait, leaving their sessions alone. The server-wide agent-director gate still applies.
- **A persona with no instance:** logs `[slack] teardownBots: no spawn row for persona "<name>" (key=<key>) — skipping` and continues. This message appears only when a persona genuinely has no instance, never when the command failed to reach agent-director.
- **Server already stopped:** `stop` reports `server is not running`; `start` then brings up a fresh server.
- **Server fails to start again:** `clean_restart` exits non-zero with `[slack] clean_restart: start failed with exit code <n>`; the reason is in `server.log`.

### What the command prints when a bot can't be stopped

Teardown pauses a bot conditionally only when agent-director supports the flag and reports it covered and outside `pending`, with [bounded fallback](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona) to plain pause. Otherwise, including unknown versions or coverage, it uses plain pause without a fallback warning, extra call or force-kill for the missing flag alone. Only successful conditional pause fences new hand-overs, so a plain pause, force-kill or host restart can [lose a message marked delivered](../skills/debug-slack-channel-bots/SKILL.md#other-lines-you-may-see).

Teardown polls for exit or proven replacement before checked force-kill at `exit_timeout` (default 120s), except that a completed pause under named restart never leads to force-kill. After all attempts, the CLI prints [failures](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona) in configuration order with persona, session, reason and a total, then exits 1. It logs to `server.log` and `startup-errors.log` per failed persona, plus `clean_restart.log` for restarts, without posting to Slack.

### When `clean_restart` can't stop a bot

After a failed teardown, `clean_restart --server` checks whether agent-director answers, up to 3 tries, 2 s apart. If it answers, the server starts and keeps supported personas' surviving instances. Otherwise the server stays stopped and the command records `clean-restart-not-restarted`; start it once agent-director answers.

Either outcome exits 1 and preserves all rows. A named restart leaves the server running and emits no server-not-started alert; `stop --stop-bots` always leaves the server stopped. See the [failure and recovery reference](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona).

### Restarting named bots

`clean_restart <bot>…` restarts only the supported personas it names, by name or key in the configuration the server runs (quote a name with spaces), each once, in configuration order. The server and other Bots keep running. After all teardowns are reported, the CLI requests relaunch once per Bot reported stopped, including Codex; failed teardowns receive none.

It needs a running server (`STATE_DIR/server.pid`) and a `session_restart_delay` other than `0` (the recorded value: after changing it from `0`, restart the server first). It runs the [precheck](#precheck-before-stopping-bots) over supported named personas and requires a PID-matching `STATE_DIR/server.port`. One acknowledgement per selected Bot, in configuration order with up to 30 s each, must arrive before any pause/kill; the CLI dials `127.0.0.1` directly, ignoring proxies, so the server must listen on `127.0.0.1` or `0.0.0.0`.

The pre-stop acknowledgement prevents the current launch's intentional stop from counting as a failed resume. It applies only to that launch, clears no existing [resume-outcome hold](../skills/debug-slack-channel-bots/SKILL.md#an-unobserved-connected-resume-outcome), and can leave at most one end per acknowledged Bot uncounted if the CLI dies.

The teardown never kills a Bot's next life. Relaunch requests and agent-director status checks then share up to 90 s, or `session_restart_delay` plus 30 s, whichever is longer. Each request uses up to 30 s within that wait; acknowledgement confirms scheduling, while agent-director confirms the Bot returned.

- **Codex** — before teardown, the CLI warns that self-restart may end the CLI before it requests relaunch. Recovery then needs the next health tick (every 120 s by default) plus the restart delay, with no fallback if health checks are disabled. After `did not acknowledge the relaunch request for persona`, scheduling is uncertain and the CLI [still checks for relaunch](../skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots).
- **Ordinary restart** — each stopped Bot gets a terminal and `clean_restart.log` result: relaunched, or not seen relaunched within the wait. Exit is 0 only when every named Bot is supported and seen live again, otherwise 1. Unknown names, no running server or restart delay `0` stop nothing; a failed precheck or teardown prints the [same lines](#what-the-command-prints-when-a-bot-cant-be-stopped) as `--server`, without its server-not-started alert.
- **Ordinary restart refused before teardown** — a missing/stale port record, refused or invalid pre-stop acknowledgement, connection error or timeout exits 1 with `[slack] clean_restart: the running server did not acknowledge the named restart; no bots were stopped`. No selected Bot is paused or killed. Check the running server and loopback listener, then retry; see the [named-restart diagnostics](../skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots).
- **Refused persona** — the CLI prints its stored refusal to the terminal and `clean_restart.log`, skips that persona and exits 1 after supported peers finish. A refused-only selection initializes no agent-director client and makes no named operation. See [the refusal and its fix](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused).

#### Handoff Restart

With [agent-director (AD) handoff support](agent-director.md#handoff-restart), choose an independent agent as the **Successor**. The persona (the **Original**) continues the Successor’s Conversation with its own Slack and AD identities, configuration and stored prompt. Supplying the persona’s own ID (`cscb_<key>`) gives an ordinary named restart.

Handoff Restart supports Claude Code personas only in this release. A different ID for a Codex persona is refused before any save or stop. If the persona switches to Codex after the request was saved, the server logs why it dropped the request and resumes the persona’s own Conversation when eligible.

Choose a Claude Code Successor outside CSCB with a nonempty current-session transcript and the same AD store, working directory and [account folder](../skills/debug-slack-channel-bots/SKILL.md#server-handoff-outcomes) as the Original. Typed and Busy Send personas qualify with the default folder or an explicit `claude_config_dir`. AD checks compatibility at relaunch.

1. Keep `resume_enabled` on. After [confirming changes](reload.md#when-next-launch-and-server-wide-changes-take-effect), apply any waiting model, effort or account-folder change with an ordinary `clean_restart <bot>`.
2. Finish both agents’ turns, resolve permission prompts and stop typing. Parts of an in-flight message can reach both Conversations.
3. Quit only the Successor. If the Original exits early, run the handoff immediately because [automatic relaunch](server-settings.md#server-wide-settings) can deliver queued messages to its old Conversation first.
4. Run `claude-slack-channel-bots clean_restart <bot> --from-agent <agent id>` with one persona’s name or key and the Successor’s AD ID, never a Conversation ID. IDs may start with `-`. Use `--from-agent=<agent id>` for `--server`, `--from-agent` or IDs starting with `--from-agent=`.
5. Never resume the Successor afterwards. Only one row can use the Conversation at a time. Resuming the Successor after both stop can block the persona.

The [handoff result](../skills/debug-slack-channel-bots/SKILL.md#handoff-restart-results) replaces the ordinary relaunch line on the terminal and in `clean_restart.log`, with exit 0 only for a completed handoff and successful restart. [Pre-stop refusals](../skills/debug-slack-channel-bots/SKILL.md#handoff-restart-refusals) exit 1 and stop nothing. Failed adoption can leave the persona running its own Conversation.

If the CLI exits 1 without seeing completion or dies with the calling bot, check the Original’s AD `get` and `clean_restart.log` before retrying. An unconfirmed request may be saved, and a [saved handoff](../skills/debug-slack-channel-bots/SKILL.md#handoff-binding) survives a server stop within its original window. An `accepted` line alone cannot confirm the persona reported in.

---

## Precheck before stopping bots

Before stopping anything, both commands check agent-director and each selected `cscb_<key>` in the last-applied record (or `config.json` without a record). `stop --stop-bots` includes refused personas, while `clean_restart` checks only supported targets and skips persona checks if none qualify.

1. `clean_restart` checks the server’s version floors. `stop --stop-bots` accepts any binary the client admits, including `0.0.0-dev`. The client refuses ordinary 0.10.0/0.11.0 releases and 0.12.0 release candidates before teardown.
2. The precheck skips missing or finished instances and reads one screen line from each running instance.

A failed precheck exits 1 and stops nothing. It prints each affected persona, session, error class and description, or the agent-director initialization error if the connection failed, then `<command>: nothing was stopped`. See [precheck messages and fixes](../skills/debug-slack-channel-bots/SKILL.md#a-precheck-failed-nothing-was-stopped).

---

## `claude-slack-channel-bots credentials`

Writes one persona's credentials file from terminal input or piped standard input. The setup wizard gives you this line (see [Credentials files](configuration.md#credentials-files)):

```sh
claude-slack-channel-bots credentials <persona>
```

`<persona>` is its declared name or key; quote names with spaces for your shell. The command reads `STATE_DIR/config.json` as it stands, not the last-applied record, so a just-declared persona is found before any change is confirmed; it needs no running server or agent-director.

With piped input, send one value per line: `yes` only when the credentials file already exists, then the bot token, then the app-level token; anything except literal `yes` at the replacement prompt leaves the existing file untouched. On a terminal, an empty token answer asks again; with piped input, an empty or missing token line is an empty value and fails validation. Tokens are read bot first, then app-level, without terminal echo, and reach `curl` only on standard input; supply them locally through a private input source, never as command arguments or in chat.

It prints `Credentials file of persona "<name>" (key=<key>): <path>`, then runs the package's `scripts/write-credentials.sh` with `bash` for that path. The script checks both tokens locally (nonempty, `xoxb-` / `xapp-`, letters, digits and dashes), then with Slack `auth.test` and `apps.connections.open`, printing `bot_token: ok (auth.test)` and `app_token: ok (apps.connections.open)`, or the key and Slack's error code. Only when both pass, it writes JSON with `bot_token` and `app_token` in one replacement with mode 0600 and prints `Wrote <path> with mode 0600. bot_token and app_token both validated.`

Needs `bash` and `curl`; exit codes are `0` when written, `2` without exactly one persona (prints `Usage: claude-slack-channel-bots credentials <persona name or key>`), and `1` otherwise, with nothing written. A configuration that cannot be loaded prints `credentials: cannot read the personas in <path>:` followed by the loader's error; an unknown name or key prints `credentials: no persona in <path> has that name or key; declare it there first (declared: …)`, listing the declared personas; neither asks for a token. On a running server, a new or replaced credentials file waits for [confirmation](reload.md#reload) like a `config.json` edit; the wizard explains [token validation failures](../skills/setup-slack-channel-bots/SKILL.md#credentials-command).

---

## `claude-slack-channel-bots clear-latch`

Only a human operator should [clear a hold](../skills/debug-slack-channel-bots/SKILL.md#clearing-a-hold-by-hand-clear-latch), after resolving its cause. Use the persona's name or key on the running server and quote a name with spaces.
```sh
claude-slack-channel-bots clear-latch <persona>
```

**Manual resume holds** cover an [unobserved connected-resume outcome](../skills/debug-slack-channel-bots/SKILL.md#an-unobserved-connected-resume-outcome) and [launch preparation refusals involving the launch adapter or goal lookup helpers](../skills/debug-slack-channel-bots/SKILL.md#resume-refused-during-launch-preparation). These holds have no automatic check and stay in place even if the bot reports in. After following the remedy, explicitly clear the hold to start recovery for the retained conversation.

You can also clear *Held: tmux session conflict*, *Held: unusable tmux session name* and *Held: launch start not recorded* without waiting for the next check. A [*Cannot launch* hold](../skills/debug-slack-channel-bots/SKILL.md#a-persona-posts-a-cannot-launch-notice) stays in place and the command reports `was not latched`.

Clearing a latched persona posts *Conflict cleared* or *Hold cleared* and starts recovery; a successful reset clears resume recovery history and the restart limit. A reset failure is logged, and a refused recovery check, a new hold or running work can prevent an immediate retry or launch: check `server.log` for the recovery result, timer arm, re-arm or stop lines and latest hold notice (`case=` and `cause=`). For an unlatched persona nothing changes.

The command prints one line on stderr prefixed `clear-latch:` without repeating the argument. It exits 0 for `cleared the latch of persona "<name>" (key=<key>)` or `persona "<name>" (key=<key>) was not latched; nothing changed`.

Invalid usage exits 2. The command exits 1 for a missing server, a bad port record, an unknown persona, a refusal or a 30-second timeout. A timed-out clear may still run, so check `server.log` before retrying.

It reaches the server at `127.0.0.1` on the port recorded in `server.port`, ignoring proxies. The server's `bind` must be `127.0.0.1` (the default) or `0.0.0.0`. The CLI needs no agent-director, reads no configuration and changes no files.

With any other `bind`, the command cannot connect, but a [launch-start hold](../skills/debug-slack-channel-bots/SKILL.md#a-persona-posts-a-held-launch-start-not-recorded-notice) can still clear when the bot reports in. For other automatically checked cases, a hold ends only by the server's own check every 2 minutes, by the persona's teardown (removal or a destructive change), or by a server restart, which drops every hold.

---

## `claude-slack-channel-bots abandon-message <persona> <ts>`

Stops CSCB's delivery of the first eligible undelivered item for an up persona, keeping its text and history permanently and letting later work proceed under the normal delivery rules. This is an operator-only last resort; there is no automatic expiry or retry limit.

An unresolved Post Hold is eligible, even when the queue holds only unresolved thread holds; unresolved Memory Holds and withdrawn holds are ineligible. The command cannot pass an earlier eligible item to reach a Post Hold.

**Busy Send limit:** For each eligible item agent-director already holds or whose admission is unknown, that copy may still arrive after local abandonment, even after later work. CSCB will not retype it. The durable abandonment, retained text/history and normal progress of later work still apply; abandonment does not cancel agent-director's copy.

**Check the bot's terminal first** (`tmux attach -t =slack_bot_<key>`) and resolve any draft before proceeding. Abandonment cannot tell whether old text remains in its composer and does not clear it; a leftover draft can merge with the next message. See [stuck-head recovery](../skills/debug-slack-channel-bots/SKILL.md#abandoning-a-stuck-head).

```sh
claude-slack-channel-bots abandon-message <persona> <ts>
```

Use the running persona's name or key (quote names with spaces). Copy the item's `ts` from the [held legacy input](troubleshooting.md#held-legacy-input) notice or its `covered-legacy-held`, `message-not-taken-in`, `message-retyped` or `delivery-stuck` line in `server.log`.

For Slack, interject and cron items, pass only the timestamp with exactly six fractional digits. If edits share a timestamp, the current eligible head takes precedence over retained older revisions.

The server records the abandonment before confirming success, logs `message-abandoned`, and attempts a *Message not delivered* notice that says the text is kept. If agent-director may still hold the item, including when its admission is unknown, the notice says CSCB stopped delivering it and it may still arrive; otherwise, including when all covered submissions were definitively refused, it says the item was not delivered and an operator stopped its delivery.

Slack items get the notice in their original conversation/thread; interject/cron items use the persona's normal destination. Notice posting is best effort. An existing queued reaction stays; abandonment adds no delivered reaction or reply reminder.

A latched or held persona can be abandoned while up; the command does not clear its hold. One line goes to stderr naming the configured persona returned by the server on success; the persona argument is never echoed.

Exit codes: `0` once abandonment is durable; `2` for missing/extra/empty arguments or an invalid timestamp; `1` for refusal or an unconfirmed result. The line identifies successful abandonment or its refusal (unknown persona/item, persona down, delivered/already-abandoned/non-head item, or an operation in flight). Nothing is abandoned on refusal.

A 30-second timeout means the request may still run: check `message-abandoned` in `server.log` before retrying. Port/connection errors and unexpected HTTP statuses print a safe cause without the response body. [Exact outputs and recovery](../skills/debug-slack-channel-bots/SKILL.md#abandoning-a-stuck-head).

The CLI makes one direct request to `127.0.0.1` at the PID-matching recorded port, ignoring proxy settings; `bind` must be `127.0.0.1` or `0.0.0.0`. It reads no configuration file and changes no local file.

---

## PID file

The PID file is stored at `STATE_DIR/server.pid` (default: `~/.config/claude-slack-channel-bots/server.pid`). It is written on startup and removed on clean shutdown. A conflict check at startup prevents running two servers against the same state directory.

For two servers under one Linux user, give each a distinct `SLACK_STATE_DIR` (different real directories), port and `mcp_config_path`, and distinct persona keys across both configurations. Each state directory holds its server's PID, configuration, logs and durable state; startup cleanup and permission polling skip rows explicitly owned by another server.

Every server sharing the agent-director store must run a CSCB version with these ownership checks: an older server can still stop another server's bots. Startup cleanup considers a persona-labelled row without a server ownership label only when its persona is configured here; other persona rows without that label stay untouched and unrecorded as retired. Resuming a row keeps its labels; a fresh or reused launch supplies the server label.

Duplicate persona keys across servers are unsupported because they share instance IDs and tmux names. The last server to start installs the shared `slack-channel-bot`, `slack-channel-bot-typed` and `slack-channel-bot-codex` templates for both servers, and reload confirmation leaves them unchanged. For independent templates, use separate Linux users with separate HOMEs.

`STATE_DIR/server.port` records the server's process ID and the port it actually listens on. The server writes it once listening and removes it on shutdown, and `start` or `stop` removes it with a stale PID file. `clear-latch`, `abandon-message` and named `clean_restart` use it only when its PID matches `server.pid`.
