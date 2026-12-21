# Server settings

The top-level `config.json` settings that apply to the whole server, the environment variables CSCB reads, and `slack-mcp.json`. Each persona's own settings are in [Configuration](configuration.md); how a change is applied is in [Reload](reload.md).

## Server-wide settings

These top-level fields apply to the whole server. Confirmed changes take effect at the next server start, with exceptions: `channel_mode` applies in place at once; `claude_config_dir` and the prompt defaults apply at each inheriting persona's next launch; reaction defaults apply at each inheriting persona's next Launch or the next server start, whichever comes first; `stop_hook_bootstrap` applies immediately to each inheriting persona; and the CLI reads `stop_timeout`, `exit_timeout` and `agent_director_call_timeout_ms` from the confirmed record at once. See [Reload](reload.md#reload).

| Field | Type | Default | Description |
|---|---|---|---|
| `bind` | string | `"127.0.0.1"` | Interface the HTTP server binds to. Use `"0.0.0.0"` to expose on all interfaces. Scheduled prompts directly enter the queue and need no HTTP or loopback. [`clear-latch`](cli.md#claude-slack-channel-bots-clear-latch) still needs loopback (the default, or `0.0.0.0`). |
| `port` | number | `3100` | Port the HTTP server listens on. |
| `session_restart_delay` | number | `60` | Seconds to wait before auto-restarting a session that crashed or disappeared. Clean exits normally relaunch about 3 s after disconnect, at most once per configured delay. A Slack message triggers reconnect after an MCP disconnect for an uncovered instance; covered startup reconnect and recovery of a missing delivery route use conditional pause and resume with a matching client and agent-director 0.19.0 or later. Set to `0` to disable automatic restarts and the health check's and message-triggered reconnects (covered startup and missing-route recovery still run); messages then wait until reconnect or restart, and `clean_restart <bot>…` refuses to run. Agent-director refusal retries still run. Must be non-negative. For recovery notices and timing, see [Troubleshooting](troubleshooting.md#troubleshooting). |
| `health_check_interval` | number | `120` | Seconds between periodic liveness polls. Set to `0` to disable; the retries of a persona agent-director refused still run. Must be non-negative. |
| `messages_waiting_grace_period` | number | `120` | Seconds before the first *Messages waiting* notice for a down bot, an old-life wait or an upgrade-replacement wait. `0` posts at once. Must be finite and non-negative; server-wide only. A server restart starts a fresh grace, regardless of message age. Confirmed changes take effect at the next server start. See [Messages waiting](../skills/debug-slack-channel-bots/SKILL.md#messages-waiting) for immediate operator holds and recovery. |
| `box_admin_channel` | string | — | Optional Slack channel ID (`C…` or `G…`). Receives an additional long handover hold alert and clear line, and the unclean-stop *Thread Memory changed while stopped* notice exclusively, under each affected persona's identity. Invite each persona's app there. Handover keeps its persona-destination copy when unset or identical; the unclean-stop report goes only to `server.log` in those cases. The other, changed wording keeps its persona destination and log. Confirmed changes take effect at the next server start. See [Handover held](troubleshooting.md#handover-held) and [Thread Memory reports](troubleshooting.md#troubleshooting). |
| `exit_timeout` | number | `120` | Seconds to wait for a managed Claude Code session to exit gracefully during `clean_restart --server` or `stop --stop-bots` before force-killing it through agent-director. For `clean_restart <bot>…`, a completed pause never leads to force-kill. A shutdown reported as underway waits for exit or a proven replacement; if neither is established by this timeout, the CLI attempts a checked force-kill. At `0`, an underway shutdown gets no polling wait before that attempt. |
| `stop_timeout` | number | `30` | Seconds to wait for the server process to exit after `SIGTERM` before escalating to `SIGKILL`. |
| `mcp_config_path` | string | `~/.claude/slack-mcp.json` | Path to the MCP config file passed to Claude Code when launching managed sessions. |
| `append_system_prompt_file` | string | — | Each persona can name its own file. Otherwise it inherits the server-wide file, if set. Its own file replaces the server-wide file, so say whose instructions to follow there (see the [template](../skills/EXAMPLE_CLAUDE.md)). Each [persona can override the file](configuration.md#persona-fields) independently of the mode. If CSCB cannot read a file it needs, it logs a [warning](../skills/debug-slack-channel-bots/SKILL.md#unreadable-persona-prompt-file). |
| `system_prompt_mode` | string | `"append"` | Each persona can override the mode independently of the file. See [Persona fields](configuration.md#persona-fields). `"append"` adds the operator file to `CLAUDE.md` instructions. `"none"` ignores the file even if set. CSCB’s tag description is always carried, including in `none` mode. Use `"none"` when the project's `CLAUDE.md` already contains everything the bot needs. |
| `fresh_system_prompt` | boolean | `true` | When `true` (default), every bot launches with `--system-prompt-snapshot off`, so a restarted or resumed bot loads the current system prompt file and `CLAUDE.md` and keeps its conversation, whatever `system_prompt_mode` is. When `false`, the flag is omitted. A change takes effect at the next server start. Needs a Claude Code that has `--system-prompt-snapshot` (confirmed on 2.1.280); on an older one set it to `false`. A bot keeps the launch arguments it was started with on every resume, so a change reaches a bot only when it next starts a new conversation; a `clean_restart` that resumes conversations does not apply it to those bots. |
| `cozempic_prescription` | string | `"standard"` | Accepted compatibility setting; has no runtime effect. Valid values: `gentle`, `standard`, `aggressive`. |
| `message_archive_db` | string | — | Path to a SQLite DB where every inbound Slack message is archived in real time. Parent directories are created if missing; schema is initialized on first open. Compatible with the `archive-messages.py` backfill script — both can write concurrently. Channel names are looked up through the receiving persona's Slack app using the shipped manifest's `channels:read`, `groups:read` and, for group DMs, `mpim:read` bot scopes. An older app needs the missing scopes added and a reinstall; see [The message archive shows channel IDs](../skills/debug-slack-channel-bots/SKILL.md#the-message-archive-shows-channel-ids-re-install-each-app-to-gain-channelsread-and-groupsread) for lookup/cache timing and existing rows. A DM's rows keep its `D…` ID whatever the scopes, as a DM has no name. Feature is disabled when absent; `server.log` keeps message text either way (see [Message text and privacy](#message-text-and-privacy)). |
| `claude_config_dir` | string | — | Default Claude on-disk config directory for every persona. When a persona has one (its own or this default), its session launches with `CLAUDE_CONFIG_DIR='<resolved-path>'` so the bot authenticates against a specific account. `~` is expanded and the path is resolved to absolute. A persona's own `claude_config_dir` overrides this value. When neither is set, Claude's own defaults apply (`~/.claude` and `~/.claude.json`), independently of the shell starting CSCB; see [Next-launch settings](configuration.md#next-launch-settings) for the existing tmux-global and saved-row limits. Must be non-empty when set. |
| `resume_enabled` | boolean | `true` | When `true` (default), startup and runtime recovery attempt to resume the bot's stored conversation, including after a host reboot or pod resume. When `false`, they start a new conversation on the same instance instead; its agent-director life and prior sessions are retained. For failed-resume recovery, see [Troubleshooting](troubleshooting.md#troubleshooting). |
| `agent_director_poll_interval_ms` | number | `1000` | Poll interval (ms) for the agent-director permission relay tick. Must be a positive integer in `[200, 3_600_000]`. For configuration errors, see [Troubleshooting](troubleshooting.md#troubleshooting). |
| `agent_director_call_timeout_ms` | number | `60000` | How long (ms) CSCB waits on each agent-director call it makes for its personas, in the server and in `stop --stop-bots` and `clean_restart`. Must be an integer in `[1000, 3_600_000]`; out-of-range values are rejected at load. It should be greater than the need that agent-director's timing settings give; see [Sizing the agent-director call timeout](agent-director.md#sizing-the-agent-director-call-timeout). |
| `stop_hook_bootstrap` | boolean | `true` | Default for every persona: whether it gets [Slack reply reminders](bots.md#slack-reply-reminders). A persona's own boolean overrides this value. Confirmed changes apply immediately to inheriting personas and keep their running sessions. Non-boolean values are rejected at load. |
| `cron_table_path` | string | `~/.config/claude-slack-channel-bots/crontab` | Path to the crontable for the built-in cron scheduler (`cscb_cron`). When absent, it is `crontab` in the state directory, beside `config.json`: `~/.config/claude-slack-channel-bots/crontab` by default, outside `~/.claude`, so a bot's edit is not a write under `~/.claude`, which Claude Code asks the user to approve. A path you set is used as written, with `~` expanded like other path keys: the server never creates its directory or moves a crontable to it. The resolved path is exported into every managed session as `CSCB_CRONTABLE_PATH` so bots can find the crontable and self-schedule (see [Scheduled Prompts](scheduled-prompts.md#scheduled-prompts-cscb_cron)). Must be a non-empty string when set. |
| `cron_log_path` | string | `<config dir>/cron.log` | Path to the `cscb_cron` log file. Defaults to `cron.log` in the directory of the loaded `config.json`, wherever the crontable is. `~` is expanded like other path keys. Must be a non-empty string when set. |
| `cron_log_max_bytes` | number | — | Size cap in bytes for the cron log. Once a line takes the log past the cap, the server drops its oldest whole lines until it fits. The newest line is always kept, even when it alone is larger than the cap. Nothing is rotated or archived, so dropped lines are gone. Absent means no cap: the log only grows. Must be a positive integer when set. |
| `queued_ack_reaction` | string | `"beehive"` | Default emoji name, without colons, added under each receiving persona's own Slack identity after durable acceptance, including while its bot is busy or down. Must be nonempty; a persona's own `queued_ack_reaction` overrides it with a name or `false` (Off). See [Acknowledgement reactions](#acknowledgement-reactions). |
| `ack_reaction` | string | `"spinthinking"` | Default emoji name, without colons, replacing the queued reaction after durable delivery of all parts: Typed transcript receipts confirm the whole message; Busy Send uses each part's own completing agent-director result. Must be nonempty; a persona's own `ack_reaction` overrides it with a name or `false` (Off). `spinthinking` is custom; see below. |
| `reply_chunk_limit` | number | `4000` | Maximum Unicode code points per posted message: the `reply` tool splits longer text into several messages without splitting a surrogate pair. Must be a positive integer. |
| `reply_chunk_mode` | `"length"` \| `"newline"` | `"newline"` | How the `reply` tool splits text longer than `reply_chunk_limit`. `length`: hard split at the limit. `newline`: prefer the last newline within the limit, keeping that newline in the preceding message; hard split a line that exceeds the limit. Both modes preserve all whitespace: concatenating the posted texts in order reproduces the supplied text exactly. |
| `channel_mode` | `"strict"` or `"open"` | `"strict"` | Selects the channel mode; a confirmed change applies in place, at once. Shared channel choices and the destination are retained. See [Channel modes](channel-modes.md). |

---

### Acknowledgement reactions

**Custom emoji must exist in the Slack workspace before you configure them.** Check each enabled name in its persona's workspace; `spinthinking` is custom.

Top-level defaults are queued `beehive` and delivered `spinthinking`, accepting nonempty strings only (`false`, blank strings and `null` are invalid). Each [persona field](configuration.md#persona-fields) independently overrides its default with a name or JSON `false` (Off). A persona without its own key inherits the top-level value, including one you changed from the built-in default.

CSCB removes the queued reaction before adding the delivered reaction. Operator abandonment leaves an existing queued reaction in place and adds no delivered reaction. Setting both names alike keeps one reaction through both stages; dropped messages, injected messages and Reaction Notices get neither, and a held thread reply gets its queued reaction only once released.

The first successful `reply` text post or file upload carrying the original `message_id`, or that persona's successful `react` on the message, clears that persona's actual stage without delaying the tool. A `react` with the stage's own emoji keeps that reaction.

With a persona's queued reaction Off, nothing is added at storage, and an enabled delivered reaction still appears at delivery. With its delivered reaction Off, nothing is added at delivery, and any queued reaction, including one first restored after delivery, stays until that reply or reaction clears it. With both Off only this feedback stops: delivery, reply reminders, lost-message recovery and delivery notices work as usual.

Own and inherited reaction changes take effect after [confirmation](reload.md#what-a-confirmation-applies) at the persona's next Launch or the next server start, whichever comes first. Confirmation keeps the bot running and connected with its conversation. Outstanding work keeps the queued name or Off it was accepted with through holds, restarts and setting changes, including when queued feedback is restored after reconnect; its delivered stage uses the setting in force at delivery.

A reply or reaction before delivery suppresses later stages: early answers are remembered for 24 hours and pending/completed reaction tracking lasts 30 days in memory. Restart loses reply suppression, so already answered retained work can acquire a reaction again. For missing or lingering reactions, see [Troubleshooting](troubleshooting.md#troubleshooting).

---

## Environment Variables

Runtime options are read from environment variables. None of them is required. Slack tokens come only from each persona's credentials file (see [Credentials files](configuration.md#credentials-files)). Set runtime options in your shell profile; Bun can also load `.env` files from the working directory.

CSCB removes its own Slack credential variables (names matching `SLACK_*TOKEN` or `SLACK_*SECRET`, case-insensitively) from child environments, including agent-director calls and any tmux server they start. The same rule covers variables Bun loads from `.env` files.

CSCB also always removes inherited `AGENT_DIRECTOR_INSTANCE_ID` and `CLAUDE_CONFIG_DIR` from its own process and child environments: launches and resumes do not parent personas to the session that started CSCB, and new launches get no Claude directory from that starter. A persona's configured `claude_config_dir` still selects its folder; [Next-launch settings](configuration.md#next-launch-settings) describes the existing tmux-global and saved-row limits.

Its internal daemon marker goes only to the daemon child and is removed after its startup check. Apart from these exclusions and the marker rule, ordinary host environment variables pass through; the operator controls which host secrets their shells and bots receive.

| Variable | Description |
|---|---|
| `SLACK_STATE_DIR` | Override the directory where `config.json` and runtime state are stored. Defaults to `~/.config/claude-slack-channel-bots` (see `XDG_CONFIG_HOME` below), outside `~/.claude`, where Claude Code asks the user before every write. The crontable defaults to `crontab` in this directory (see `cron_table_path` under [Server-wide settings](#server-wide-settings)). |
| `XDG_CONFIG_HOME` | The standard XDG configuration directory. With `SLACK_STATE_DIR` unset and `XDG_CONFIG_HOME` an absolute path, the state directory, and the crontable in it, is `$XDG_CONFIG_HOME/claude-slack-channel-bots` instead of `~/.config/claude-slack-channel-bots`. An empty or relative value is ignored. |
| `SLACK_DRY_RUN` | Set to `1` (or `true` / `yes`) to start the server without Slack. No credentials file is read and no Slack call is made. Each persona runs with a placeholder identity (`U000DRY_<key>`), and MCP tool calls (`reply`, `react`, etc.) and server notices are logged instead of sent. |
| `CSCB_LOG_MAX_BYTES` | Rotate `server.log` / `clean_restart.log` when the active file reaches this many bytes. Defaults to `10485760` (10 MiB). Values `<= 0` or non-numeric are ignored. |
| `CSCB_LOG_KEEP` | Number of rotated generations to retain (`server.log.1` … `server.log.N`). Defaults to `5`. Set to `0` to keep none (the log is truncated instead of rolled). Values `< 0` or non-numeric are ignored. |
| `CSCB_AD_VERBOSE` | Set to a truthy value (`1`, `true`, `yes`, `on`) to restore the agent-director library's per-poll `SubprocessClient: <verb> ok` success dumps in `server.log`. Off by default — these routine dumps are dropped so the log stays readable. Failures and warnings from agent-director always pass through regardless of this flag. Read once at server startup, so it takes effect on server restart. |
| `CSCB_HTTP_VERBOSE` | Set to a truthy value (`1`, `true`, `yes`, `on`) to restore the per-request MCP access line (`HTTP <method> <path> session=…`) in `server.log`. Off by default — the `/mcp` endpoint is hit on every client poll and SSE open, so these routine lines are dropped to keep the log readable. Session connect/disconnect, sessions with no matching persona, and errors are logged unconditionally regardless of this flag. Checked per request, so it takes effect without a restart. |

---

## MCP Server Config (slack-mcp.json)

Claude Code sessions need a config file pointing at the MCP server. A skeleton is created by postinstall at `~/.claude/slack-mcp.json`.

```json
{
  "mcpServers": {
    "slack-channel-router": {
      "type": "http",
      "url": "http://127.0.0.1:3100/mcp"
    }
  }
}
```

If you change `port` or `bind` in `config.json`, the confirmed change takes effect only at the next start (see [Reload](reload.md#reload)), so update the `url` here to match at that restart. The server-managed session launcher uses `mcp_config_path` from the applied configuration to locate this file.

---

## Message text and privacy

Undelivered message text is kept until delivery, including a removed persona’s queue. A locally abandoned item leaves CSCB's delivery queue but keeps its text and history permanently; compaction does not remove it.

For a covered Busy Send Bot whose head agent-director holds or whose admission is unknown, that copy may still arrive once in the agent; CSCB will not retype it. See the [local abandonment limit](cli.md#claude-slack-channel-bots-abandon-message-persona-ts).

Delivered text is removed when the queue is compacted, at each start and about hourly. A delivered message that joined the persona to a thread is kept until Thread Memory has saved that join or no longer needs it, then removed at the next compaction.

Typed Slack text also remains in the agent’s native transcript and prompt history file; Claude Code keeps these in its config directory.

`server.log` keeps message text regardless of `message_archive_db`. For every `message` or `app_mention` event a persona's Slack app receives, its received-event line (`[slack] RAW message event persona=<key>:` or `[slack] RAW app_mention event persona=<key>:`) keeps the first 300 characters of the event JSON, which can include message text, the sender's user ID and the channel ID. This happens before CSCB decides whether to deliver it: messages in unclaimed channels, channels with `delivery: "off"`, and DMs received while `dm.enabled` is `false` are logged too, once per receiving persona.

The `dispatch` and `/interject` lines keep up to 80 characters of message text. Rotated copies (`server.log.1`, etc.) retain those contents until rotation discards them; see [Server log rotation](troubleshooting.md#server-log-rotation). Protect the state and Claude Code config directories and any log copies accordingly.
