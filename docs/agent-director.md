# agent-director

CSCB requires agent-director CLI 0.20.0 or later (0.20.0-rc.N included) for server start and Bot Launches, even with only Claude Bots; its exact bundled client pin is `agent-director@0.21.2`. This CSCB release and agent-director 0.21.2 install together; 0.21.2 supplies readiness for the Supported Codex Version. Follow [Upgrading to per-Bot Agent Delivery](migration.md#upgrading-to-per-bot-agent-delivery).

Covered busy-send instances have additional compatibility limits below. Claude workers require Claude Code 2.1.280 or later.

Codex Bots support Codex 0.179.0 or later, installed and authenticated; CSCB performs no runtime Codex version check. Codex uses Typed delivery; see [Running a Codex persona](bots.md#running-a-codex-persona) for its Agent Folder and policies.

For plain spawn, finished-ID reuse (including an Agent Switch) and resume without a startup prompt, CSCB relies solely on agent-director to report `waiting` after observing readiness. Readiness has no Codex version pin; missing evidence can leave a row `pending` with or without a Readiness Reason. See [Troubleshooting](troubleshooting.md#troubleshooting) for diagnosis.

CSCB runs every bot through [agent-director](https://github.com/gabemahoney/agent-director), installed system-wide. This page covers checking that install, the `install-cscb` skill that walks you through a failed check, and the agent-director settings CSCB reads.

Use `list` to discover instance IDs and states, then `get` for the selected instance's directory (`cwd`), session (`tmux_session_name`) and launch details (`launch_started_at`, `liveness_note`). See [Listing instances](../skills/debug-slack-channel-bots/SKILL.md#listing-instances) for diagnosis.

```sh
agent-director list --label service=cscb
agent-director get --instance-id <instance_id>
```

## Delivery and reconnect compatibility

CSCB chooses delivery per persona from agent-director's `get` result. Instances with `busy_send` absent or `not_covered` support delivery and automatic reconnect with the pinned client. The bundled `agent-director@0.21.2` client also supports covered delivery when agent-director reports `busy_send: covered` and the persona is connected and ready for delivery. A successful install check does not establish covered-delivery support.

With a matching busy-send client and agent-director 0.19.0 or later (release candidates included), covered reconnect conditionally pauses the waiting persona, then resumes with current applied Claude delivery and Busy Send timing, replacing its worker once and keeping the same Conversation when its Agent still matches the configured Agent. A switch already visible before the pause leaves the running conversation untouched and the persona unconnected until its next Launch; use `clean_restart <bot>` to apply it (`clean_restart --server` when `session_restart_delay` is 0). A difference first found after the pause starts a new conversation on the configured Agent. Startup recovery, restored service after a Claude Agent Delivery refusal and missing delivery route recovery also run with `session_restart_delay: 0`.

See [Troubleshooting](troubleshooting.md#troubleshooting) for recovery symptoms and [the debug skill](../skills/debug-slack-channel-bots/SKILL.md#a-personas-instance-runs-but-isnt-connected) for refusal notices, disabled reconnects and their remedies. The debug skill also explains [startup outcomes](../skills/debug-slack-channel-bots/SKILL.md#symptom-reading-the-start-summary) and [covered delivery holds](../skills/debug-slack-channel-bots/SKILL.md#covered-delivery-is-held-or-unconfirmed).

After `submitted` and `submission-blocked` records have been used, downgrading to a CSCB release that cannot read the current queue format is unsupported, even after draining. There is no queue migration or replay workaround. See [Downgrading to an earlier release](migration.md#downgrading-to-an-earlier-release) for compatible targets and the procedure.

A refused Bot keeps its identity and durable state and receives no persona-specific service reads. See [the start summary](../skills/debug-slack-channel-bots/SKILL.md#symptom-reading-the-start-summary) and [Agent Delivery refusal](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused); separately authorized teardown and old-life cleanup remain distinct.

### Resume of a session another row records

| Version combination | Result |
|---|---|
| This CSCB + AD executing the session guard | Dedicated refusal and eligible retry after the holder condition clears. |
| This CSCB + AD without the guard | Existing behavior; that AD still permits the duplicate-session resume. |
| Older CSCB + AD with the guard | AD refuses; CSCB remains non-destructive, but covered reconnect can reach its uncertain-outcome deadline and report `automatic reconnect disabled`. Clearing the holder later does not restart that exhausted recovery. |

The guard belongs to the AD runtime executing resume, including a retained delegate; this refusal handling needs no further client-pin or AD-floor change. See [the debug skill](../skills/debug-slack-channel-bots/SKILL.md#resume-refused-because-another-row-records-the-session) for logs and recovery.

---

## Checking your agent-director install

Before starting the server, you can confirm `agent-director` is installed system-wide at a version this CSCB release can be installed beside with:

```sh
bun run install-check
```

The script checks the system-installed binary against the installed client's own minimum (currently 0.12.0), then CSCB's three floors in order: Phase 1 (0.12.0), Agent Delivery (0.19.0), Codex Bots (0.20.0). The floors count release candidates and are independent of the exact client pin. `/publish`'s preflight makes the same decision:

- **Pass.** The binary meets the client minimum and all three CSCB floors. Exit 0; the block names the binary path and version. Its `floor:` line reports the client minimum, not the server's 0.20.0 requirement.
- **Pass with a note.** A client-admitted 0.19.1 binary passes the earlier floors but falls below Codex Bots. Exit 0 with the same block and a note naming the found version/path, required 0.20.0 (release candidates included), refused server start and upgrade-then-start remedy. Earlier notes retain precedence: ordinary 0.18.8 gets the Agent Delivery note; the development placeholder `0.0.0-dev` gets the Phase 1 note. None admits server start; follow [the coordinated installation](migration.md#upgrading-to-per-bot-agent-delivery).
- **Fail.** The script writes one of the class labels below, with its message, to stderr and exits non-zero:
  - `ad-system-install-not-found` — no agent-director on PATH or at the standard install path. The message retains ["The publishing host"](migration.md#the-publishing-host) under "Switching over to agent-director Phase 1"; that block now routes to the current joint procedure, including the fresh-host versus existing-launcher checks. The stderr also points at the install-cscb skill.
  - `ad-system-install-too-old` — the binary is below the agent-director client's own minimum. The message names both versions, the binary path and the retained "Switching over to agent-director Phase 1" title. Follow its onward [current-install route](migration.md#upgrading-to-per-bot-agent-delivery); the stderr points at the skill.
  - `ad-system-install-unreachable` — the binary's version cannot be read: AD discovered it but the probe could not invoke it, it reported a version that does not parse (reason `unparseable-version`), or the probe failed some other way (reason `other`). The message names the `.reason` value (`unknown` when the error carries no reason or one that is not a short lowercase word), or for another failure the error's name or type. The message says to diagnose with the install-cscb skill and names the docs/migration.md section "Switching over to agent-director Phase 1"; for another failure it names that section or says to file a bug. The stderr points at the skill.
  - `ad-version-floor-unreadable` — `dist/version-floor.json` is missing or malformed, or its `min_binary_version` is missing or is not a version. The message says to check the `agent-director` npm package installed with CSCB and names the docs/migration.md section "Switching over to agent-director Phase 1". The install-cscb skill cannot fix the package, so this case does NOT append the skill instructions block.

The check is diagnostic: it never prompts, installs or fetches the skill. It does not check [CSCB's Bun minimum](../README.md#prerequisites); neither does postinstall. A pass with a note permits installation beside that binary, but the server refuses it at start and stops if a runtime re-check finds it. See [Startup errors](troubleshooting.md#startup-errors); the floor refusals are not install-check failure labels.


---

## Installing the install-cscb skill

If `bun run install-check` passes with a note, or it or the startup gate reports an `ad-system-install-*` failure, the `install-cscb` Claude skill walks through the same shared check. Missing/too-old installs reach [Upgrading to per-Bot Agent Delivery](migration.md#upgrading-to-per-bot-agent-delivery); each of the eight `ErrSystemInstallUnreachable.reason` values has its own read-only diagnosis. A missing binary in a bot launcher's HOME/PATH does not prove a fresh host; locate the existing store and workers first.

The skill is not auto-installed by `bun install`; fetch it from CSCB's GitHub repo:

1. **Fetch** `SKILL.md` from:

   ```text
   https://github.com/gabemahoney/claude-slack-channel-bots/blob/main/skills/install-cscb/SKILL.md
   ```

   (The startup gate's `ad-system-install-*` error log line includes
   this URL automatically.)

2. **Place** it at:

   ```text
   ~/.claude/skills/install-cscb/SKILL.md
   ```

3. **Invoke** the skill from Claude Code:

   ```text
   /install-cscb
   ```

The skill names the current joint installation, [downgrade procedure](migration.md#downgrading-to-an-earlier-release) and bundled `agent-director@0.21.2` client. It repeats `bun run install-check` and relays its notes exactly; it installs or upgrades nothing.

The Codex Bots note for 0.19.1, the Agent Delivery note for 0.18.8 and the Phase 1 note for `0.0.0-dev` are successful diagnostic checks. None permits server start. Unknown note text stays visible for diagnosis.

Missing/too-old installs and unreadable client-floor metadata end the skill.
The first two follow the current joint procedure, including stopped-caller
and store precautions; unreadable metadata requires checking the bundled npm
package. The only looping remedy is `chmod +x` for `not-executable`;
other unreachable reasons end after their diagnosis and current-install
pointer (or the documented bug report). A host check proves no covered-delivery qualification.

The published CSCB npm tarball includes `skills/install-cscb/SKILL.md`
under its `files` array, so the skill source is also available via
`node_modules/claude-slack-channel-bots/skills/install-cscb/SKILL.md`
after `bun install`. The manual GitHub-fetch step above is for users
who haven't yet installed CSCB at all.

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

A call that runs past the timeout ends in an error while agent-director may still be carrying out the verb. When that call launches a persona, the server reads the persona's state, with a settle-time confirmation if pending without a valid launch start, and does not launch it again while that instance may still be starting (see "A persona's instance is still starting" in [Troubleshooting](troubleshooting.md#troubleshooting)). So the setting must be greater than its **need**: the largest ceiling among the agent-director verbs CSCB calls, plus a 15 s margin (15000 ms: the store's 10 s busy timeout and 5 s to start agent-director's CLI). Each ceiling is computed from the host's `[tmux]` values in the table above, with these letters:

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

`[pause] timeout_seconds` is `pause`'s wait, in the `[pause]` table of the same file. It is 30 s when the file, the table or the key is missing. A positive whole number is used as given. Any other value (`0`, a negative number, a number above 2^63 − 1, a value that isn't a whole number, or a `pause` that isn't a table) is not used: the need then counts `pause` without its wait, and the server reports it.

**The startup warning.** Once per start, right after the server reads agent-director's settings and before any persona is brought up, the server writes one line to `server.log` when the setting is at or below the need:

```text
[slack] agent-director settings: agent_director_call_timeout_ms is <value>, at or below its need of <need> ms (the <verb> ceiling plus the 15000 ms margin): a call can time out while its verb still acts; see the switch-over runbook in docs/migration.md, section "Switching over to agent-director Phase 1"
```

`<verb>` names the row whose ceiling sets the need: its verb, or `resume/spawn-with-reuse/plain-spawn` for the launch row those three share. When `[pause] timeout_seconds` holds a value that is not used, the line is this one instead, whatever the setting is:

```text
[slack] agent-director settings: agent_director_call_timeout_ms is <value>; its need is unknown: [pause] timeout_seconds holds <found>, a value that is not used, so pause's wait is not counted and the need without it is <need> ms; see the switch-over runbook in docs/migration.md, section "Switching over to agent-director Phase 1"
```

`<found>` is the number (for example `0`) or the kind of value, never the file's text. At agent-director's defaults, the default `60000` writes no line; a setting of `54000` writes the first line, naming `pause`.

Either way the server still starts, and no value changes. The check runs only at start: a later change to `config.toml` is checked at the next start.

To fix it, raise `agent_director_call_timeout_ms` in `config.json` above the need and confirm the change (see [Reload](reload.md#reload)). `stop --stop-bots` and `clean_restart` use the new value at once; the server uses it from its next start.

For the second line, give `[pause] timeout_seconds` a positive whole number, or remove it for the 30 s default; the next start checks the setting against the need that gives.

AD 0.12 keeps archived sessions in `prior_sessions` across same-agent reuse. A fresh spawn uses a new current session; archived sessions are available for inspection and are never resumed as a fallback. A launch with no recorded tmux server or pane can leave an abandoned session: AD reports it unavailable until the starting-session bound, then refuses it as an own-id conflict. CSCB latches that conflict for human review and retries only through the existing own-id recheck policy.

An unmessaged conversation created by same-agent reuse can report `transcript_status: rotated`: its current transcript has not been written, but earlier sessions remain inspectable. A resume with missing current-session paths then returns `ErrJsonlMissing`. `ErrJsonlNeverWritten` requires both an empty current recorded path and empty visible prior history. CSCB still diagnoses missing transcripts before reusing the row, reports uncertainty when evidence is insufficient, and never resumes an archived session as a fallback.
