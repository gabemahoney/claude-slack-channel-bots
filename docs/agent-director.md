# agent-director

CSCB requires agent-director CLI 0.20.0 or later (0.20.0-rc.N included) for server start and Bot Launches, even with only Claude Bots. The agent-director version in [README Prerequisites](../README.md#prerequisites) matches the bundled client and installs together with this CSCB release: [Upgrading to per-Bot Agent Delivery](migration.md#upgrading-to-per-bot-agent-delivery). The published stable Resume From Release supplies readiness for the Supported Codex Version.

Resume From requires feature version `0.22.0`; the published stable release meets it.

Covered busy-send instances have additional compatibility limits below. Claude workers require Claude Code 2.1.280 or later.

Codex Bots support Codex 0.179.0 or later, installed and authenticated; CSCB performs no runtime Codex version check. Codex uses Typed delivery; see [Running a Codex persona](bots.md#running-a-codex-persona) for its Agent Folder and policies.

For plain spawn, finished-ID reuse (including an Agent Switch) and resume without a startup prompt, CSCB relies solely on agent-director to report `waiting` after observing readiness. Readiness has no Codex version pin; missing evidence can leave a row `pending` with or without a Readiness Reason. See [Troubleshooting](troubleshooting.md#troubleshooting) for diagnosis.

CSCB runs every bot through a system-wide [agent-director](https://github.com/gabemahoney/agent-director) installation.

Use `list` to discover instance IDs and states, then `get` for the selected instance's directory (`cwd`), session (`tmux_session_name`) and launch details (`launch_started_at`, `liveness_note`). See [Listing instances](../skills/debug-slack-channel-bots/SKILL.md#listing-instances) for diagnosis.

```sh
agent-director list --label service=cscb
agent-director get --instance-id <instance_id>
```

## Delivery and reconnect compatibility

CSCB chooses delivery per persona from agent-director's `get` result. Instances with `busy_send` absent or `not_covered` support delivery and automatic reconnect with the pinned client.

The pinned client also supports covered delivery when agent-director reports `busy_send: covered` and the persona is connected and ready for delivery. A successful install check does not establish covered-delivery support.

With a matching busy-send client and agent-director 0.19.0 or later (release candidates included), ordinary covered reconnect conditionally pauses the waiting persona and replaces its worker once, applying current Claude delivery and Busy Send timing. If the Agent still matches, the same Conversation resumes. A difference first found after the pause starts a new conversation on the configured Agent.

A switch visible before the pause leaves the running conversation untouched and the persona unconnected until its next Launch. Use `clean_restart <bot>` to apply it (`clean_restart --server` when `session_restart_delay` is 0). Startup recovery, restored service after a Claude Agent Delivery refusal and missing delivery route recovery also run with `session_restart_delay: 0`.

See [Troubleshooting](troubleshooting.md#troubleshooting) for recovery symptoms and [the debug skill](../skills/debug-slack-channel-bots/SKILL.md#a-personas-instance-runs-but-isnt-connected) for refusal notices, disabled reconnects and their remedies. The debug skill also explains [startup outcomes](../skills/debug-slack-channel-bots/SKILL.md#symptom-reading-the-start-summary) and [covered delivery holds](../skills/debug-slack-channel-bots/SKILL.md#covered-delivery-is-held-or-unconfirmed).

After `submitted` and `submission-blocked` records have been used, downgrading to a CSCB release that cannot read the current queue format is unsupported, even after draining. There is no queue migration or replay workaround. See [Downgrading to an earlier release](migration.md#downgrading-to-an-earlier-release) for compatible targets and the procedure.

A refused Bot keeps its identity and durable state and receives no persona-specific service reads. See [the start summary](../skills/debug-slack-channel-bots/SKILL.md#symptom-reading-the-start-summary) and [Agent Delivery refusal](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused); separately authorized teardown and old-life cleanup remain distinct.

### Handoff Restart

[Handoff Restart](cli.md#handoff-restart) requires agent-director **0.22.0 or later**, including `0.22.0-rc.N`. Passing the ordinary install and server checks alone does not establish support. See the CLI instructions for eligible Claude Code personas, source requirements and the restart procedure.

### Resume of a session another row records

| Version combination | Ordinary resume |
|---|---|
| This CSCB + AD executing the session guard | Dedicated refusal and eligible retry after the holder condition clears. |
| This CSCB + AD without the guard | Existing behavior; that AD still permits the duplicate-session resume. |
| Older CSCB + AD with the guard | AD refuses; CSCB remains non-destructive, but covered reconnect can reach its uncertain-outcome deadline and report `automatic reconnect disabled`. Clearing the holder later does not restart that exhausted recovery. |

The agent-director runtime executing resume enforces the guard, even when another version delegates to it. Ordinary refusal handling changes neither the client pin nor the version floors. For recovery, see [session holders](../skills/debug-slack-channel-bots/SKILL.md#resume-refused-because-another-row-records-the-session), [lost conversation history](../skills/debug-slack-channel-bots/SKILL.md#symptom-bots-come-back-with-no-memory-of-the-prior-conversation-after-a-reboot) and [tmux session conflicts](../skills/debug-slack-channel-bots/SKILL.md#a-persona-posts-a-held-tmux-session-conflict-notice).

---

## Checking your agent-director install

Run this check before starting the server.

```sh
bun run install-check
```

The script checks the system-installed binary against the installed client's own minimum (currently 0.12.0), then CSCB's three floors in order: Phase 1 (0.12.0), Agent Delivery (0.19.0), Codex Bots (0.20.0). The floors count release candidates and are independent of the exact client pin. `/publish`'s preflight makes the same decision:

- **Pass** — when the binary meets the client minimum and all three CSCB floors, the check exits 0 and reports its path and version. The `floor:` line gives the client minimum, while the server requires 0.20.0.
- **Pass with a note** — a client-admitted 0.19.1 binary passes earlier floors but falls below Codex Bots, so exit 0 adds a note with the version/path, required 0.20.0 (release candidates included), server refusal and upgrade-then-start remedy. Earlier floors take precedence, with an Agent Delivery note for 0.18.8 and Phase 1 for `0.0.0-dev`. Follow [the coordinated installation](migration.md#upgrading-to-per-bot-agent-delivery) before starting.
- **Fail** — the check exits non-zero with a class label and message on stderr. See [Install-check failures](../skills/debug-slack-channel-bots/SKILL.md#install-check-failures) for diagnosis and remedies.

The check never prompts, installs or fetches the skill, and neither it nor postinstall checks [CSCB's Bun minimum](../README.md#prerequisites). A pass with a note permits installation, but the server refuses that binary at start and stops if a runtime check finds it. See [Startup errors](troubleshooting.md#startup-errors) for floor refusals, which have separate labels.

---

## Installing the install-cscb skill

The `install-cscb` Claude skill walks through the shared install check and points to the [coordinated installation](migration.md#upgrading-to-per-bot-agent-delivery). For a note or failure, follow [Install-check failures](../skills/debug-slack-channel-bots/SKILL.md#install-check-failures).

`bun install` does not install the skill automatically. To install it manually, follow these steps.

1. **Fetch** `SKILL.md` from GitHub using the URL also shown in the startup gate’s `ad-system-install-*` error.

   ```text
   https://github.com/gabemahoney/claude-slack-channel-bots/blob/main/skills/install-cscb/SKILL.md
   ```

2. **Place** it at:

   ```text
   ~/.claude/skills/install-cscb/SKILL.md
   ```

3. **Invoke** the skill from Claude Code:

   ```text
   /install-cscb
   ```

The skill names the current joint installation, [downgrade procedure](migration.md#downgrading-to-an-earlier-release) and bundled client matching [README Prerequisites](../README.md#prerequisites). It repeats `bun run install-check` and relays its notes exactly; it installs or upgrades nothing. Read the [Handoff Binding precautions](migration.md#rolling-back-with-a-handoff-binding) before downgrading.

The npm package includes `skills/install-cscb/SKILL.md` in its `files` array. After `bun install`, you can skip the GitHub download and copy `node_modules/claude-slack-channel-bots/skills/install-cscb/SKILL.md`.

---

## agent-director's timing settings

agent-director keeps its timing settings in `~/.config/agent-director/config.toml`. CSCB reads the `[tmux]` values below, `[pause] timeout_seconds` and `[state] settle_ms`. They are agent-director's settings, not CSCB configuration: CSCB only reads them, from the file under the HOME the server runs in.

Set HOME to a nonempty absolute path: CSCB refuses to read settings through an unset, empty or relative HOME, and the agent-director installer and uninstaller exit 2 for those values.

The server reads the settings when it starts and every 120 s after that, whatever `health_check_interval` is (`0` included), so a change on the host is used within about 120 s (each read follows the binary re-check, which runs 120 s after the previous one ends and can take up to its 30 s time limit). For `[tmux]`, a missing file, a missing key or `0` means agent-director's default. At the first read it accepts, and at each later accepted read that changes any of them, the server writes one line to `server.log` with the nine `[tmux]` values in effect; a read that changes only `[pause] timeout_seconds` or `[state] settle_ms` writes none.

`[state] settle_ms` is a whole number from `0` to `60000` milliseconds; a missing file, table or key means `0`. An invalid value is unknown, so CSCB uses the documented maximum of 60000 ms. A refused settings read retains the last accepted settle value; before any accepted read it is unknown.

For its recovery and delivery checks, a persona's row reading `pending` without a valid launch start requires confirmation after this interval, measured from the first response; at zero the confirmation is immediate. Further state confirmations require agent-director's timestamp to show a recent raw-state change, with no new wait once more than 60000 ms has elapsed since the first response; only the final answer decides the hold. A resume with queued Held messages can stay pending longer while agent-director settles rapid state changes; see the [hold entry](../skills/debug-slack-channel-bots/SKILL.md#a-persona-posts-a-held-launch-start-not-recorded-notice) for the timing diagnostic and persistent-hold checks.

| Key | Default |
|---|---|
| `pending_grace_seconds` | `60` |
| `stopping_window_seconds` | `90` |
| `starting_session_seconds` | `300` |
| `sweep_budget_seconds` | `15` |
| `query_timeout_ms` | `1500` |
| `action_timeout_ms` | `2000` |
| `create_timeout_ms` | `5000` |
| `pipe_close_wait_ms` | `100` |
| `kill_exit_wait_ms` | `5000` |

`pending_grace_seconds` also sets the server's own waits on a persona's instance that is still starting, each counted from its launch's start: the server starts checking the instance with agent-director once `pending_grace_seconds` has passed, and posts the *Launch stuck* or *Session not starting* notice once the later of 5 minutes and `pending_grace_seconds` plus 60 s has passed (see "A persona's instance is still starting" and "A persona posts a *Launch stuck* or *Session not starting* notice" in [Troubleshooting](troubleshooting.md#troubleshooting)).

If the file can't be read or parsed, or a `[tmux]` value is one agent-director refuses (not a whole number, negative, above 2^63 − 1, or below its minimum), the server keeps the last `[tmux]` values it accepted (their defaults, if none yet) and writes one line to `server.log`. The `debug-slack-channel-bots` skill explains that line under "agent-director's timing settings". agent-director's own answers always decide; the server's reading of the file never overrides them.

### Sizing the agent-director call timeout

`agent_director_call_timeout_ms` (default `60000`, an integer in `[1000, 3_600_000]`; see [Server-wide settings](server-settings.md#server-wide-settings)) is how long CSCB waits on each agent-director call it makes for its personas:

- **The server** uses the value from the configuration its start runs: the last-applied record, else `config.json`.
- **`stop --stop-bots` and `clean_restart`** use the value from the last-applied record, else `config.json`. When `stop --stop-bots` can't read that configuration, it uses the default `60000`.

A timed-out verb may still run, so after a launch timeout CSCB checks the instance, confirms `pending` without a valid launch start after the settle interval and avoids duplicate launches (see [Troubleshooting](troubleshooting.md#troubleshooting)). Set the timeout greater than its **need**, the largest ceiling among the agent-director verbs CSCB calls, plus a 15 s margin (15000 ms for the store’s 10 s busy timeout and 5 s to start the CLI). The tables use these letters for the host’s `[tmux]` values.

| Letter | `[tmux]` key |
|---|---|
| Q | `query_timeout_ms` |
| A | `action_timeout_ms` |
| C | `create_timeout_ms` |
| W | `pipe_close_wait_ms` |
| E | `kill_exit_wait_ms` |
| B | `sweep_budget_seconds` (times 1000, in ms) |

| Verb | Ceiling (ms) | At agent-director's defaults |
|---|---|---|
| `kill` | the larger of 2Q + 2A + E + 4W and 3Q + 2A + 5W | 12.4 s |
| `read-pane` | 3Q + A + 4W | 6.9 s |
| `send-keys` | 3Q + 2A + 5W | 9 s |
| `pause` | 3Q + 2A + 5W, plus `[pause] timeout_seconds` (times 1000) | 39 s (9 s + 30 s) |
| `resume`, a spawn that reuses an instance, and a plain spawn | the larger of Q + C + 2A + 4W and 2Q + C + 3W | 10.9 s |
| `find-missing` | B + Q + W | 16.6 s |
| `expire` | B + Q + W | 16.6 s; CSCB never calls it, so it never sets the need |

At agent-director's defaults, `pause` sets the need: its 9 s plus 30 s is 39 s, plus 15 s is 54 s (54000 ms), below the default `60000`. Two more examples:

- `create_timeout_ms` 40000 (with `pending_grace_seconds` at 61, its minimum then): the launch ceiling that `resume`, a reuse and a plain spawn share is 45.9 s, so the need is 60.9 s (60900 ms), above the default, and the line names `resume/spawn-with-reuse/plain-spawn`. Raise the setting above it.
- `[pause] timeout_seconds` 60: `pause`'s ceiling is 69 s, so the need is 84 s (84000 ms).

`[pause] timeout_seconds` sets the `pause` wait in the same file, defaulting to 30 s when the file, table or key is missing. Positive whole numbers up to 2^63 − 1 apply as given. For any other value, including a `pause` entry that isn’t a table, the server reports the problem and counts `pause` without its wait.

At startup, the server warns in `server.log` if the timeout is too short or its need is unknown. The server still starts and no value changes; later settings changes are checked at the next start. See [The call timeout](../skills/debug-slack-channel-bots/SKILL.md#the-call-timeout) for warning lines and remedies.

For conversation-history recovery, see [Bots come back with no memory](../skills/debug-slack-channel-bots/SKILL.md#symptom-bots-come-back-with-no-memory-of-the-prior-conversation-after-a-reboot).
