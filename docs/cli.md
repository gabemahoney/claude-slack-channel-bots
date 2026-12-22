# CLI Reference

## `claude-slack-channel-bots start`

`start` needs `STATE_DIR/config.json` or `STATE_DIR/config.json.last-applied`. If both are missing it prints the two paths and exits 1. Otherwise it starts the server in the background, leaving configuration and credential checks to the server.

The server checks agent-director's version and store ownership ([Startup errors](troubleshooting.md#startup-errors)), then listens using the last-applied record, or validates, records and applies `config.json` when no record exists ([Reload](reload.md#reload)). Only then does it write `STATE_DIR/server.pid`; conversation context is preserved when possible. Refused personas remain configured but are not brought up; an all-refused record still starts the server. See [Refused personas](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused).

The command waits up to 30 seconds for the PID file. It prints the PID and exits 0 when the server is up or still starting at the deadline. In the latter case, check the reported `server.log` path for the eventual outcome.

If the server exits during startup, `start` prints its exit code and up to 20 lines from that run's log, then exits 1. Check for another running server, [configuration errors](../skills/debug-slack-channel-bots/SKILL.md#configuration-rejections) or [record errors](../skills/debug-slack-channel-bots/SKILL.md#the-last-applied-record-cant-be-read-or-is-invalid). Never delete the last-applied record to bypass a failure.

---

## `claude-slack-channel-bots stop`

Reads `STATE_DIR/server.pid` and sends `SIGTERM` to the process. Plain `stop` leaves the managed bots running so they survive a server restart; pass `--stop-bots` to exit them gracefully too.

- **PID file missing:** prints `server is not running` and exits 0.
- **Stale PID file** (process no longer running): removes the PID file and `server.port`, prints `server is not running (removed stale PID file)`, exits 0.
- **Live process:** sends `SIGTERM`, polls for exit for up to `stop_timeout` seconds (default 30s), read from the last-applied record when there is one. Prints `[slack] Server stopped.` on clean exit. Escalates to `SIGKILL` if the process does not exit within `stop_timeout`, then prints `[slack] Server killed.` once it has exited. Either way, it removes the PID file and `server.port` (see [PID file](#pid-file)).

On `SIGTERM`, the server gives already-typed queued messages a [shared submission window](../skills/debug-slack-channel-bots/SKILL.md#typed-shutdown-settle) of up to three seconds within `stop_timeout`. It sends at most one Enter per eligible draft when agent-director reports the bot waiting. It waits for no reply and keeps unsubmitted work queued for receipt checks and redelivery.

After the [precheck](#precheck-before-stopping-bots), `stop --stop-bots` stops the server first to prevent relaunch during teardown. It then [stops every configured persona](#what-the-command-prints-when-a-bot-cant-be-stopped), including refused ones, preserving rows and session IDs. A successful conditional pause fences new hand-overs, but plain pause, force-kill or a host restart can still lose a message recorded as delivered.

The server stays stopped even if a bot cannot be stopped. In that case the command reports the failures and exits 1. Otherwise it returns the server stop's status, even with a *Process outlived kill* warning.

Use `stop --stop-bots` before [switching over to agent-director Phase 1](migration.md#switching-over-to-agent-director-phase-1). It accepts any version the client admits and uses plain pause if conditional support is absent or unknown. [Below the client's minimum](../skills/debug-slack-channel-bots/SKILL.md#the-two-cli-commands-on-an-old-binary), it stops only the server, says every worker and row was left alone and exits 1.

A configuration that cannot be loaded, a bad record or a missing or pre-persona file included, is best-effort: it prints `[slack] stop --stop-bots: could not load config — skipping bot teardown:` with the cause, and no persona is checked. The command still connects to agent-director, with the default call timeout. Once the connection succeeds, the server is stopped and the teardown is skipped. A failed connection stops nothing (see [Precheck before stopping bots](#precheck-before-stopping-bots)); on an agent-director below the client's own minimum only the server is stopped, as described above.

---

## `claude-slack-channel-bots clean_restart`

```sh
claude-slack-channel-bots clean_restart --server
claude-slack-channel-bots clean_restart <bot name or key> [<bot name or key>…]
claude-slack-channel-bots clean_restart <bot> --from-agent <agent id>
```

Use `--server` alone or [name the bots to restart](#restarting-named-bots). Missing, empty or misplaced arguments and unknown flags print usage on stderr, stop nothing and exit 2. Use the key for a name starting with `-`.

**Run `--server` from a separate terminal.** If the command stops the bot running it, the CLI ends with that session before it can restart the server. For a named restart, the server stays up and handles relaunch independently.

All forms use the last-applied record, falling back to `config.json` only when there is no record. Pending edits do not apply. Progress goes to `STATE_DIR/clean_restart.log`, and errors and *Process outlived kill* warnings also appear on the terminal.

If loading fails, the command prints the cause and exits 1 before stopping anything. Preserve both files for [record recovery](../skills/debug-slack-channel-bots/SKILL.md#the-last-applied-record-cant-be-read-or-is-invalid).

### `clean_restart --server`

Runs the [precheck](#precheck-before-stopping-bots), stops the server with its [bounded submission window](#claude-slack-channel-bots-stop), then [stops supported personas](#what-the-command-prints-when-a-bot-cant-be-stopped) in parallel. It waits up to `exit_timeout` seconds (default 120) before force-kill and preserves session IDs for resume. Refused personas stay untouched.

A missing or finished instance counts as stopped, as does a successful force-kill even with a survivor warning. For [failed stops](#when-clean_restart-cant-stop-a-bot), the server restart depends on agent-director.

When all stops succeed, the command starts the server even if it was down or there are no supported personas, and returns the start's status. The server decides which conversations to resume. For a failed start, check the reported exit code and `server.log`.

### What the command prints when a bot can't be stopped

Bot teardown uses conditional pause only when agent-director reports the bot covered and not `pending` and supports the flag, with bounded plain fallback. Uncovered, pending or unknown-coverage rows get a plain initial pause without a fallback warning. A shutdown underway is polled for exit or proven replacement before checked force-kill at `exit_timeout`; a completed pause under named restart never leads to force-kill. See the [debugging reference](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona) for the retry schedule, warning and delivery limits.

After all selected teardowns settle, failures are printed in configuration order, followed by a count, with exit 1. Rows are never deleted. Lines go to the terminal and `server.log`, each failed persona gets a `startup-errors.log` entry, and `clean_restart` also writes `clean_restart.log`; nothing posts to Slack. The [debugging reference](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona) holds every class, exact line, retry bound and remedy.

### When `clean_restart` can't stop a bot

After a failed teardown, `clean_restart --server` checks whether agent-director answers, up to 3 tries, 2 s apart. If it answers, the server starts and keeps supported personas' surviving instances. Otherwise the server stays stopped and the command records `clean-restart-not-restarted`; start it once agent-director answers.

Either outcome exits 1 and preserves all rows. A named restart leaves the server running and emits no server-not-started alert; `stop --stop-bots` always leaves the server stopped. See the [failure and recovery reference](../skills/debug-slack-channel-bots/SKILL.md#stop---stop-bots-or-clean_restart-could-not-stop-a-persona).

### Restarting named bots

`clean_restart <bot>…` selects bots by name or key in the running configuration, each once in configuration order. Quote names with spaces. The server stays up to relaunch the selected bots.

The command stops nothing and exits 1 for an unknown target, no running server or `session_restart_delay: 0`. Restart the server after changing the delay from zero. A [refused persona](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused) stays untouched and makes the exit 1, but supported peers still restart.

After the [precheck](#precheck-before-stopping-bots), the CLI needs a PID-matching `server.port` and the server's acknowledgement for every supported target before stopping any. It connects directly to `127.0.0.1`, ignoring proxies, with 30 seconds per bot in configuration order. The server must listen on `127.0.0.1` or `0.0.0.0`.

A missing acknowledgement stops nothing and exits 1. Acknowledgement exempts only the current launch's intentional stop from resume failure counting, even if the CLI dies, and leaves any [resume-outcome hold](../skills/debug-slack-channel-bots/SKILL.md#an-unobserved-connected-resume-outcome) in place. The CLI protects each bot's next launch during [teardown](#what-the-command-prints-when-a-bot-cant-be-stopped), then waits for stopped bots to return, up to 90 s or `session_restart_delay` plus 30 s, whichever is longer.

An ordinary named restart reports each stopped bot's relaunch or missed deadline on the terminal and in `clean_restart.log`. It exits 0 only if every named bot is supported, stopped successfully and seen live again. See [named restart diagnostics](../skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots).

#### Handoff Restart

`--from-agent` is for Claude Code Personas, the only Personas this release supports. Choose one persona by name or key and give the [agent-director](agent-director.md#handoff-restart) (AD) ID of an independent agent, the **Successor**, not a Conversation ID. An ID may start with `-`; write one that is `--server`, `--from-agent` or starts with `--from-agent=` as `--from-agent=<agent id>`.

The persona keeps its Slack identity, configuration and AD identity (the **Original**). It continues the Successor's Conversation using the Original's stored prompt, without importing the Successor's settings or prompt arguments. Supplying the persona's own ID (`cscb_<key>`) gives an ordinary named restart.

The Successor must be a Claude Code agent outside CSCB in the Original's AD store, with the same working directory and account folder, and a current session whose transcript exists and isn't empty. Typed and Busy Send personas qualify alike, including one without `claude_config_dir`, which uses the default [account folder](agent-director.md#handoff-restart). AD checks these only at relaunch and refuses an account folder that differs or that it can't establish; the persona then resumes its own Conversation instead.

1. After [confirming changes](reload.md#when-next-launch-and-server-wide-changes-take-effect), apply any waiting model, effort or account-folder change with an ordinary `clean_restart <bot>`. Keep `resume_enabled` on.
2. Quiet both agents. Finish any turns, resolve open permission prompts and stop typing into either session.
3. Quit only the Successor. Leave the Original for the command to stop.
4. Run `claude-slack-channel-bots clean_restart <bot> --from-agent <agent id>` with the Successor's ID.
5. Never resume the Successor afterwards. AD refuses while the persona runs that Conversation. Once both stop, resuming the Successor can block the persona until the Successor quits.

If the Original exits early, run the handoff immediately. [Automatic relaunch](server-settings.md#server-wide-settings) can deliver queued messages to its old Conversation first. Work in flight has the usual named restart limits, so parts of one split message can reach both Conversations.

[Refusals before teardown](../skills/debug-slack-channel-bots/SKILL.md#handoff-restart-refusals) stop nothing and exit 1. A server refusal gives its reason and means nothing was saved; only an older server's reply asks for `clean_restart --server`. If the server doesn't confirm the request, it may still be saved for a relaunch within its window, so read the Original AD's `get` and `clean_restart.log` before you retry or restart anything.

The [handoff result](../skills/debug-slack-channel-bots/SKILL.md#handoff-restart-results) replaces the ordinary relaunch line on the terminal and in `clean_restart.log`, with exit 0 only for a completed handoff and a successful named restart. If the CLI did not see completion, it exits 1 even though a slow relaunch can finish later. A server stop before relaunch preserves an unused [handoff](../skills/debug-slack-channel-bots/SKILL.md#handoff-binding), which the next start can use only within its original window.

Stopping the calling persona ends the CLI before it can report. In that case, or if the CLI was killed, check `clean_restart.log` for a server outcome and [inspect the Original AD's `get`](../skills/debug-slack-channel-bots/SKILL.md#handoff-restart-results) for state, current `session_id` and, if needed, `prior_sessions`. Logging is best effort, and even `accepted` alone cannot confirm that the persona reported in.

---

## Precheck before stopping bots

Before `stop --stop-bots` or `clean_restart` stops anything, it checks that agent-director answers and that each selected persona's instance can be read:

1. It connects to agent-director. `clean_restart` makes the same version checks as the server's start. `stop --stop-bots` makes no version check of its own: any agent-director the client accepts passes, including the unsupported development placeholder `0.0.0-dev`. Ordinary 0.10.0/0.11.0 releases and 0.12.0 release candidates are refused by the client before teardown.
2. Selection comes from the last-applied record (else `config.json`): all configured personas for `stop --stop-bots`, supported personas for `clean_restart --server`, supported named personas for named restart. For each selected persona it reads the persona's instance, `cscb_<key>`. A persona with no instance, or whose instance has finished, is skipped. A running instance has one line of its screen read.

A connection failure prints the initialization error, while a failed persona check names each affected persona and error class. Either ends with `nothing was stopped` and exit 1. [Fix the cause](../skills/debug-slack-channel-bots/SKILL.md#a-precheck-failed-nothing-was-stopped) before retrying.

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

Ends one persona's hold on the running server, whichever of these held it: a *Held: tmux session conflict*, *Held: unusable tmux session name* or *Held: launch start not recorded* notice, or the [unobserved connected-resume outcome notice](../skills/debug-slack-channel-bots/SKILL.md#an-unobserved-connected-resume-outcome) (see "How a hold ends" under [Troubleshooting](troubleshooting.md#troubleshooting)). A *Cannot launch* hold is not one of these: `clear-latch` does not end it and answers that the persona `was not latched` (see "A persona posts a *Cannot launch* notice" under [Troubleshooting](troubleshooting.md#troubleshooting)).

```sh
claude-slack-channel-bots clear-latch <persona>
```

`<persona>` is the persona's name or its key in the configuration the server runs; quote a name with spaces for your shell. Only that persona's hold is cleared. It needs no agent-director, reads no configuration file and writes or removes no file.

Use it once a human has resolved the hold's cause through the "Operator actions" section of agent-director's README: it brings the persona back at once instead of at the server's own check every 2 minutes, and it ends a hold that check cannot clear, such as one on a description the server does not recognise. It is for a human only: no bot is offered it. No restart is needed. The connected-resume outcome hold has no automatic check: after review, explicitly clear it to retry the retained conversation.

When the persona was held, its destination gets one recovery notice, *Conflict cleared* or *Hold cleared*, and the server brings the persona up at once. If the cause is still there, the persona is held again, with one new notice. Ending a hold also resets resume recovery history and the persona's restart limit, so a held persona that had reached the limit is brought up too (see "A held persona at the restart limit" under "How a hold ends" in [Troubleshooting](troubleshooting.md#troubleshooting)). For a persona that is not held, `clear-latch` changes nothing, its restart limit included.

It prints one line on stderr without repeating the argument: `cleared the latch of persona "<name>" (key=<key>)` or `persona "<name>" (key=<key>) was not latched; nothing changed`, prefixed `clear-latch:`. Both exit 0; invalid usage exits 2, and no server, bad port record, unknown persona, refusal or a 30-second unconfirmed wait exits 1. A timed-out clear may still run: check the persona's latch in `server.log` before retrying. [Every output and remedy](../skills/debug-slack-channel-bots/SKILL.md#clearing-a-hold-by-hand-clear-latch).

It reaches the server at `127.0.0.1`, at the port the running server recorded in `server.port`, not at the `port` of `config.json`. It connects directly and ignores proxy environment variables such as `HTTP_PROXY`, so its argument never leaves the host. So the server's `bind` must be `127.0.0.1` (the default) or `0.0.0.0`.

On any other `bind` the command cannot reach the server. An ordinary reported-in observation can still clear a *Held: launch start not recorded* hold without that listener; see [how that hold clears](../skills/debug-slack-channel-bots/SKILL.md#a-persona-posts-a-held-launch-start-not-recorded-notice).

The connected-resume outcome hold stays held even after incidental live evidence. For other automatically checked latch kinds, a hold ends only by the server's own check every 2 minutes, by the persona's teardown (removing it, or a destructive change to it), or by a server restart, which drops every hold.

---

## `claude-slack-channel-bots abandon-message <persona> <ts>`

Stops CSCB's delivery of the first eligible undelivered item for an up persona, keeping its text and history permanently and letting later work proceed under the normal delivery rules. This is an operator-only last resort; there is no automatic expiry or retry limit.

An unresolved Post Hold is eligible, even when the queue holds only unresolved thread holds; unresolved Memory Holds and withdrawn holds are ineligible. The command cannot pass an earlier eligible item to reach a Post Hold.

**Busy Send limit:** For each eligible item agent-director already holds or whose admission is unknown, that copy may still arrive after local abandonment, even after later work. CSCB will not retype it. The durable abandonment, retained text/history and normal progress of later work still apply; abandonment does not cancel agent-director's copy.

**Check the bot's terminal first** (`tmux attach -t =slack_bot_<key>`) and resolve any draft before proceeding. Abandonment cannot tell whether old text remains in its composer and does not clear it; a leftover draft can merge with the next message. See [stuck-head recovery](../skills/debug-slack-channel-bots/SKILL.md#abandoning-a-stuck-head).

```sh
claude-slack-channel-bots abandon-message <persona> <ts>
```

Use the running persona's name or key (quote names with spaces). Copy the item's `ts` from the [held legacy input](troubleshooting.md#held-legacy-input) notice or its `covered-legacy-held`, `message-not-taken-in`, `message-retyped` or `delivery-stuck` line in `server.log`. For Slack, interject and cron items, pass only the timestamp with exactly six fractional digits; if edits share a timestamp, the current eligible head takes precedence over retained older revisions.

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

Using the same persona key in two servers is unsupported: instance IDs and tmux names are shared. The `slack-channel-bot` and `slack-channel-bot-typed` templates are also shared, with the last startup or refresh winning; separate state directories do not isolate template settings. Use separate Linux users with separate HOMEs when independent templates are needed.

Beside it, `STATE_DIR/server.port` records the server's process ID and the port it actually listens on; the server writes it once it is listening and removes it on shutdown. A start that finds a stale PID file removes a stale `server.port` with it, and `stop` removes it with the PID file. `clear-latch`, `abandon-message` and named `clean_restart` read it to find the server, using it only when its process ID matches `server.pid`.
