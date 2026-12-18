# CLI Reference

The `claude-slack-channel-bots` binary exposes six subcommands.

## `claude-slack-channel-bots start`

Checks that `STATE_DIR/config.json` or `STATE_DIR/config.json.last-applied` exists, then starts the server in the background. If neither exists it exits 1 with `missing prerequisite: config.json not found at <path>, and no config.json.last-applied at <path>`. It reads no Slack token; the server checks the configuration and credentials.

The server checks agent-director's version and store ownership ([Startup errors](troubleshooting.md#startup-errors)), then listens using the last-applied record, or validates, records and applies `config.json` when no record exists ([Reload](reload.md#reload)). Only then does it write `STATE_DIR/server.pid`; conversation context is preserved when possible. Refused personas remain configured but are not brought up; an all-refused record still starts the server. See [Refused personas](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused).

`start` waits up to 30 seconds for that PID file. The outcomes are:

- **The server is up:** `start` prints `[slack] Server starting in background (PID 12345)` and exits 0.
- **The server exits during startup:** `start` exits 1. It prints `[slack] Server failed to start (exit code 1). From <path>/server.log:`, followed by the last lines (at most 20) the server wrote there, which carry the server's own reason.
- **The server is still starting after 30 seconds:** `start` exits 0 and leaves it running, printing `[slack] Server is still starting in the background (PID 12345) after 30s — its log is <path>/server.log`.

Startup failures exit 1: `[slack] Fatal: configuration error —` plus the loader's message ([Configuration rejections](../skills/debug-slack-channel-bots/SKILL.md#configuration-rejections)); `[slack] Fatal: last-applied record error —` plus its cause ([preserve the record and restore trustworthy evidence](../skills/debug-slack-channel-bots/SKILL.md#the-last-applied-record-cant-be-read-or-is-invalid)); `reload-record-write-failed` ([Troubleshooting](troubleshooting.md#troubleshooting)); or `[slack] Server is already running (PID <pid>). Exiting.`. Never delete the last-applied record to bypass a failure.

## `claude-slack-channel-bots stop`

Reads `STATE_DIR/server.pid` and sends `SIGTERM` to the process.

- **PID file missing:** prints `server is not running` and exits 0.
- **Stale PID file** (process no longer running): removes the PID file and `server.port`, prints `server is not running (removed stale PID file)`, exits 0.
- **Live process:** sends `SIGTERM`, polls for exit for up to `stop_timeout` seconds (default 30s), read from the last-applied record when there is one. Prints `[slack] Server stopped.` on clean exit. Escalates to `SIGKILL` if the process does not exit within `stop_timeout`, then prints `[slack] Server killed.` once it has exited. Either way, it removes the PID file and `server.port` (see [PID file](#pid-file)).

On `SIGTERM`, before closing connections, the server gives already-typed queued messages one shared window of up to three seconds to submit: at most one Enter per eligible draft, only when agent-director reports the bot waiting. It waits for no agent reply or whole turn; unsubmitted work stays queued for receipt checks and redelivery after restart.

The `stop_timeout` limit still applies. See [shutdown log lines](../skills/debug-slack-channel-bots/SKILL.md#typed-shutdown-settle).

Plain `stop` leaves the managed bots running — they are meant to survive a server restart. Pass `--stop-bots` to gracefully exit the bots too.

This follows `clean_restart --server`'s order. It runs the [precheck](#precheck-before-stopping-bots) first, and stops nothing if it fails. When it passes, the server is stopped first, so it can't relaunch a just-exited bot mid-teardown and lose that bot's `ended` row and history. Bot teardown then runs for every configured persona, including refused ones, in the last-applied record (or in `config.json` when there is no record), addressing its instance as `cscb_<key>`: pause the bot, conditionally only when agent-director reports it covered and not `pending` and supports the flag, with the compatibility path and bounded fallback described [below](#what-the-command-prints-when-a-bot-cant-be-stopped), poll until it exits (or up to `exit_timeout` seconds), then force-kill on timeout. Rows are never deleted, preserving each `session_id` for conversation resume. A successful conditional pause fences new hand-overs; plain pause, force-kill or a host restart can still lose a message recorded as delivered. See the [warning and delivery limits](../skills/debug-slack-channel-bots/SKILL.md#other-lines-you-may-see).

If a persona can't be stopped after a passed precheck, the command prints a line naming it, its session and why, ends with a line counting the personas it could not stop, and exits 1 rather than silently reporting a clean stop (see [What the command prints when a bot can't be stopped](#what-the-command-prints-when-a-bot-cant-be-stopped)). `stop --stop-bots` never starts the server: after a failure the server stays stopped, unlike [`clean_restart`](#when-clean_restart-cant-stop-a-bot). When every persona is stopped, one stopped with a *Process outlived kill* text included, it exits with the server stop's status.

`stop --stop-bots` makes no version check of its own. A client-admitted binary below CSCB's floors still reaches precheck and teardown. A version that lacks conditional-pause support, including an unknown or unparseable one, gets a plain initial pause, with no fallback warning or extra call; lack of the flag alone does not cause force-kill. This is how you stop bots before the switch-over (see the docs/migration.md section "Switching over to agent-director Phase 1"). On a binary below the client's own minimum, it stops only the server, leaves every bot and its row as it is, and exits 1 with the last line `stop --stop-bots: only the server was stopped; every worker and row was left as it is` (see ["The two CLI commands on an old binary"](../skills/debug-slack-channel-bots/SKILL.md#the-two-cli-commands-on-an-old-binary) in the debugging skill for its lines and how to tell whether the server is down).

A configuration that cannot be loaded, a bad record or a missing or pre-persona file included, is best-effort: it prints `[slack] stop --stop-bots: could not load config — skipping bot teardown:` with the cause, and no persona is checked. The command still connects to agent-director, with the default call timeout. Once the connection succeeds, the server is stopped and the teardown is skipped. A failed connection stops nothing (see [Precheck before stopping bots](#precheck-before-stopping-bots)); on an agent-director below the client's own minimum only the server is stopped, as described above.

## `claude-slack-channel-bots clean_restart`

```sh
claude-slack-channel-bots clean_restart --server
claude-slack-channel-bots clean_restart <bot name or key> [<bot name or key>…]
```

`--server` restarts the server and supported bots, for example after an upgrade, and a list restarts only supported named bots while the server keeps running ([Restarting named bots](#restarting-named-bots)); any other arguments, none included, print `Usage: claude-slack-channel-bots clean_restart --server, or claude-slack-channel-bots clean_restart <bot name or key> [<bot name or key>…]`, stop nothing and exit 2. **Run from a supported bot that it selects, it ends that bot's session and itself with it:** with `--server` nothing starts the server again (run it from a terminal); with a list naming that Bot, Codex can lose its relaunch request and depend on the [health-check fallback](../skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots), with no CLI result.

### `clean_restart --server`

Runs the [precheck](#precheck-before-stopping-bots), then stops the server, gracefully exits supported personas' sessions, and starts the server again. The server stop includes the [bounded submission window](#claude-slack-channel-bots-stop) before bot teardown.

For each supported persona in the last-applied record (or in `config.json` when there is no record), it pauses the persona's instance, `cscb_<key>`, through agent-director, using the shared [conditional/compatibility policy and bounded fallback](#what-the-command-prints-when-a-bot-cant-be-stopped), then waits until the instance has ended or is missing, or its row is gone. A bot that has not exited within `exit_timeout` seconds (default 120s) is force-killed. Teardown kills but never deletes each row, preserving its `session_id` so bots resume their conversation history on the next start. All selected personas are processed in parallel. After the server restarts, it decides for each supported persona whether to resume its conversation or start a fresh one.

`clean_restart` logs its progress to `STATE_DIR/clean_restart.log`. The lines that end it with an error (config load failure, agent-director initialization failure, a failed precheck, a persona it could not stop, the alert that the server was not started, start failure) are also printed to the terminal, and so is any *Process outlived kill* text from the teardown, even on a run that goes on to start the server.

`clean_restart` loads the last-applied record first, or `config.json` when there is no record, and takes `exit_timeout` from it. If it cannot (a record that can't be read or is invalid, or a missing or pre-persona file), it exits 1 with `[slack] clean_restart: failed to load config:` and the loader's error, and nothing is stopped.

For a bad record, the error is the one `start` prints: preserve the record and `config.json` and restore trustworthy evidence. `clean_restart` doesn't apply a pending `config.json` edit: the server comes back on the record.

A persona whose force-kill succeeds, or whose instance is found already ended, missing or gone, counts as stopped; so does one whose force-kill ends with a *Process outlived kill* text. When every selected supported persona is stopped, the server is started and the command exits with the start's status. When a persona can't be stopped, the command prints its line once every persona's teardown has finished, then starts the server only if agent-director answers, and exits 1 either way (see [When `clean_restart` can't stop a bot](#when-clean_restart-cant-stop-a-bot)).

Behavior by case:

- **No supported personas** (empty or all refused): no bot is torn down; the server is stopped and started. Refused personas are excluded from every precheck, probe, pause, kill and relaunch wait, leaving their sessions alone. The server-wide agent-director gate still applies.
- **A persona with no instance:** logs `[slack] teardownBots: no spawn row for persona "<name>" (key=<key>) — skipping` and continues. This message appears only when a persona genuinely has no instance, never when the command failed to reach agent-director.
- **Server already stopped:** `stop` reports `server is not running`; `start` then brings up a fresh server.
- **Server fails to start again:** `clean_restart` exits non-zero with `[slack] clean_restart: start failed with exit code <n>`; the reason is in `server.log`.

### What the command prints when a bot can't be stopped

Bot teardown uses conditional pause only when agent-director reports the bot covered and not `pending` and supports the flag, with bounded plain fallback. Uncovered, pending or unknown-coverage rows get a plain initial pause without a fallback warning. A shutdown underway is polled for exit or proven replacement before checked force-kill at `exit_timeout`; a completed pause under named restart never leads to force-kill. See the [debugging reference](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona) for the retry schedule, warning and delivery limits.

After all selected teardowns settle, failures are printed in configuration order, followed by a count, with exit 1. Rows are never deleted. Lines go to the terminal and `server.log`, each failed persona gets a `startup-errors.log` entry, and `clean_restart` also writes `clean_restart.log`; nothing posts to Slack. The [debugging reference](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona) holds every class, exact line, retry bound and remedy.

### When `clean_restart` can't stop a bot

After a failed teardown, `clean_restart --server` checks whether agent-director answers, up to 3 tries, 2 s apart. If it answers, the server starts and keeps supported personas' surviving instances. Otherwise the server stays stopped and the command records `clean-restart-not-restarted`; start it once agent-director answers.

Either outcome exits 1 and preserves all rows. A named restart leaves the server running and emits no server-not-started alert; `stop --stop-bots` always leaves the server stopped. See the [failure and recovery reference](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona).

### Restarting named bots

`clean_restart <bot>…` restarts only the supported personas it names, by name or key in the configuration the server runs (quote a name with spaces), each once, in configuration order. The server and other Bots keep running. After all teardowns are reported, the CLI requests relaunch once per Bot reported stopped, including Codex; failed teardowns receive none.

It needs a running server (`STATE_DIR/server.pid`) and a `session_restart_delay` other than `0` (the recorded value: after changing it from `0`, restart the server first). It runs the [precheck](#precheck-before-stopping-bots) over supported named personas and requires a PID-matching `STATE_DIR/server.port`. One acknowledgement per selected Bot, in configuration order with up to 30 s each, must arrive before any pause/kill; the CLI dials `127.0.0.1` directly, ignoring proxies, so the server must listen on `127.0.0.1` or `0.0.0.0`.

The pre-stop acknowledgement prevents the current launch's intentional stop from counting as a failed resume. It applies only to that launch, clears no existing [resume-outcome hold](../skills/debug-slack-channel-bots/SKILL.md#an-unobserved-connected-resume-outcome), and can leave at most one end per acknowledged Bot uncounted if the CLI dies.

The teardown never kills a Bot's next life. Relaunch requests and agent-director status checks then share up to 90 s, or `session_restart_delay` plus 30 s, whichever is longer. Each request uses up to 30 s within that wait; acknowledgement confirms scheduling, while agent-director confirms the Bot returned.

When a selected Bot uses Codex, a pre-teardown line warns about self-restart: if its own pause ends the CLI before requesting relaunch, recovery needs the next health tick (every 120 s by default) plus the applicable restart delay. Disabled health checks provide no fallback. A later `did not acknowledge the relaunch request for persona` line means scheduling is uncertain; the CLI still checks for relaunch. See the [exact lines and remedies](../skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots).

Each stopped Bot gets a terminal and `clean_restart.log` result: relaunched, or not seen relaunched within the wait. Exit is 0 only when every named Bot is supported and seen live again, otherwise 1. Unknown names, no running server or restart delay `0` stop nothing; a failed precheck or teardown prints the [same lines](#what-the-command-prints-when-a-bot-cant-be-stopped) as `--server`, without its server-not-started alert.

A missing/stale port record, refused or invalid pre-stop acknowledgement, connection error or timeout exits 1 with `[slack] clean_restart: the running server did not acknowledge the named restart; no bots were stopped`. No selected Bot is paused or killed. Check the running server and loopback listener, then retry; see the [named-restart diagnostics](../skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots).

A named refused persona prints its stored refusal to the terminal and `clean_restart.log`, stays untouched and makes the final exit 1 after supported peers finish. A refused-only selection initializes no agent-director client and makes no named operation. See [the refusal and its fix](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused).

## Precheck before stopping bots

Before stopping anything, the precheck verifies agent-director and the selected instances. `stop --stop-bots` includes every configured persona, refused ones included; `clean_restart` probes only its supported targets. An empty supported restart set needs no persona precheck:

1. It connects to agent-director. `clean_restart` makes the same version checks as the server's start. `stop --stop-bots` makes no version check of its own: any agent-director the client accepts passes, including the unsupported development placeholder `0.0.0-dev`. Ordinary 0.10.0/0.11.0 releases and 0.12.0 release candidates are refused by the client before teardown.
2. For each selected persona in the last-applied record (or in `config.json` when there is no record), it reads the persona's instance, `cscb_<key>`. A persona with no instance, or whose instance has finished, is skipped. A running instance has one line of its screen read.

A failed precheck prints one line per persona it could not check, naming its class (such as `CONFLICT`, `UNAVAILABLE` or `CONFIG`), then a closing line, and exits 1:

```text
clean_restart: precheck failed for persona "<name>" (key=<key>), session "slack_bot_<key>": <CLASS>: <description>
clean_restart: nothing was stopped
```

When the connection in step 1 fails, the command prints `[slack] <command>: agent-director initialization failed:` with the reason, then `<command>: nothing was stopped`. Nothing was stopped: the server and every bot keep running. Fix the cause, then run the command again. The debugging skill's ["A precheck failed: nothing was stopped"](../skills/debug-slack-channel-bots/SKILL.md#a-precheck-failed-nothing-was-stopped) has every class and its fix.

## `claude-slack-channel-bots credentials`

Writes one persona's credentials file from terminal input or piped standard input. The setup wizard gives you this line (see [Credentials files](configuration.md#credentials-files)):

```sh
claude-slack-channel-bots credentials <persona>
```

`<persona>` is its declared name or key; quote names with spaces for your shell. The command reads `STATE_DIR/config.json` as it stands, not the last-applied record, so a just-declared persona is found before any change is confirmed; it needs no running server or agent-director.

With piped input, send one value per line: `yes` only when the credentials file already exists, then the bot token, then the app-level token; anything except literal `yes` at the replacement prompt leaves the existing file untouched. On a terminal, an empty token answer asks again; with piped input, an empty or missing token line is an empty value and fails validation. Tokens are read bot first, then app-level, without terminal echo, and reach `curl` only on standard input; supply them locally through a private input source, never as command arguments or in chat.

It prints `Credentials file of persona "<name>" (key=<key>): <path>`, then runs the package's `scripts/write-credentials.sh` with `bash` for that path. The script checks both tokens locally (nonempty, `xoxb-` / `xapp-`, letters, digits and dashes), then with Slack `auth.test` and `apps.connections.open`, printing `bot_token: ok (auth.test)` and `app_token: ok (apps.connections.open)`, or the key and Slack's error code. Only when both pass, it writes JSON with `bot_token` and `app_token` in one replacement with mode 0600 and prints `Wrote <path> with mode 0600. bot_token and app_token both validated.`

Needs `bash` and `curl`; exit codes are `0` when written, `2` without exactly one persona (prints `Usage: claude-slack-channel-bots credentials <persona name or key>`), and `1` otherwise, with nothing written. A configuration that cannot be loaded prints `credentials: cannot read the personas in <path>:` followed by the loader's error; an unknown name or key prints `credentials: no persona in <path> has that name or key; declare it there first (declared: …)`, listing the declared personas; neither asks for a token. On a running server, a new or replaced credentials file waits for [confirmation](reload.md#reload) like a `config.json` edit; the wizard explains [token validation failures](../skills/setup-slack-channel-bots/SKILL.md#credentials-command).

## `claude-slack-channel-bots clear-latch`

Ends one persona's hold on the running server, whichever of these held it: a *Held: tmux session conflict*, *Held: unusable tmux session name* or *Held: launch start not recorded* notice, or the [unobserved connected-resume outcome notice](../skills/debug-slack-channel-bots/SKILL.md#an-unobserved-connected-resume-outcome) (see "How a hold ends" under [Troubleshooting](troubleshooting.md#troubleshooting)). A *Cannot launch* hold is not one of these: `clear-latch` does not end it and answers that the persona `was not latched` (see "A persona posts a *Cannot launch* notice" under [Troubleshooting](troubleshooting.md#troubleshooting)).

```sh
claude-slack-channel-bots clear-latch <persona>
```

`<persona>` is the persona's name or its key in the configuration the server runs; quote a name with spaces for your shell. Only that persona's hold is cleared.

Use it once a human has resolved the hold's cause through the "Operator actions" section of agent-director's README: it brings the persona back at once instead of at the server's own check every 2 minutes, and it ends a hold that check cannot clear, such as one on a description the server does not recognise. It is for a human only: no bot is offered it. No restart is needed. The connected-resume outcome hold has no automatic check: after review, explicitly clear it to retry the retained conversation.

When the persona was held, its destination gets one recovery notice, *Conflict cleared* or *Hold cleared*, and the server brings the persona up at once. If the cause is still there, the persona is held again, with one new notice. Ending a hold also resets resume recovery history and the persona's restart limit, so a held persona that had reached the limit is brought up too (see "A held persona at the restart limit" under "How a hold ends" in [Troubleshooting](troubleshooting.md#troubleshooting)). For a persona that is not held, `clear-latch` changes nothing, its restart limit included.

It prints one line on stderr without repeating the argument: `cleared the latch of persona "<name>" (key=<key>)` or `persona "<name>" (key=<key>) was not latched; nothing changed`, prefixed `clear-latch:`. Both exit 0; invalid usage exits 2, and no server, bad port record, unknown persona, refusal or a 30-second unconfirmed wait exits 1. A timed-out clear may still run: check the persona's latch in `server.log` before retrying. [Every output and remedy](../skills/debug-slack-channel-bots/SKILL.md#clearing-a-hold-by-hand-clear-latch).

It reaches the server at `127.0.0.1`, at the port the running server recorded in `server.port`, not at the `port` of `config.json`. It connects directly and ignores proxy environment variables such as `HTTP_PROXY`, so its argument never leaves the host. So the server's `bind` must be `127.0.0.1` (the default) or `0.0.0.0`.

On any other `bind` the command cannot reach the server. An ordinary reported-in observation can still clear a *Held: launch start not recorded* hold without that listener; see [how that hold clears](../skills/debug-slack-channel-bots/SKILL.md#a-persona-posts-a-held-launch-start-not-recorded-notice).

The connected-resume outcome hold stays held even after incidental live evidence. For other automatically checked latch kinds, a hold ends only by the server's own check every 2 minutes, by the persona's teardown (removing it, or a destructive change to it), or by a server restart, which drops every hold.

It needs no agent-director, reads no configuration file and writes or removes no file.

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

Using the same persona key in two servers is unsupported because they share instance IDs and tmux names. At startup each server installs all three shared templates, `slack-channel-bot`, `slack-channel-bot-typed` and `slack-channel-bot-codex`. The last server to start sets them for both servers. Confirming a reload leaves them unchanged. For independent templates, use separate Linux users with separate HOMEs.

Beside it, `STATE_DIR/server.port` records the server's process ID and the port it actually listens on. The server writes it once it is listening and removes it on shutdown.

A start that finds a stale PID file removes a stale `server.port` with it, and `stop` removes it with the PID file. `clear-latch`, `abandon-message` and named `clean_restart` read it to find the server, using it only when its process ID matches `server.pid`.
