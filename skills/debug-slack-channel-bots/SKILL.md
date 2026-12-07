---
name: debug-slack-channel-bots
description: Diagnose a claude-slack-channel-bots persona that is silent, down or refused — find its server-log lines, match the class, and follow the fix for every persona failure, every config.json rejection, every last-applied record failure at start, and every pending configuration change and its confirmation, in strict and open channel mode, with the shared authority config.json.last-applied.
version: 1.0.0
license: MIT
user-invocable: true
argument-hint: "[persona name or key]"
allowed-tools: [Bash, Read, Grep]
---

# /debug-slack-channel-bots

Diagnose a persona of `claude-slack-channel-bots` (CSCB) that doesn't answer,
doesn't come up, or gets refused. Every persona failure is logged to the
server log with a class label. This skill says where that log is, how to find
one persona's lines, what each line means, and what the operator does about it.
It also covers every reason `config.json` is rejected at start, every
reason the last-applied record (`config.json.last-applied`) stops a start,
how to read and confirm a pending configuration change
(`config.json.pending`), both channel modes (`strict` and `open`, set by
`channel_mode`), their sole shared authority (`config.json.last-applied`),
where the state directory is and how a start moves
it out of `~/.claude`.

One broken persona never stops the server. Every healthy persona keeps serving,
and nothing about a broken persona is posted to Slack under any identity. The
server log is the place to look.

**Where this skill comes from.** It ships in the package at
`skills/debug-slack-channel-bots/SKILL.md`. The postinstall of an installed
package (a global install) links it into
`~/.claude/skills/debug-slack-channel-bots`; a copied directory or file
already at that path is left in place, and postinstall logs
`skipped: <path> (not a link; …)`: remove it and re-run postinstall to get
the link. A postinstall run in a git checkout or worktree (including
[an install from a local worktree](../../CONTRIBUTING.md#installing-from-a-local-worktree)),
outside a `node_modules` directory or with `CI` set leaves `~/.claude/skills/`
alone and logs `skipped: <home>/.claude/skills (skill links left alone: <reason>)`.

## Constraints

Whoever runs this skill (the operator, or a Claude session acting for one):

- NEVER display, copy, paste or summarise a token value or the contents of a
  credentials file. A shape check may report key names and whether each value
  has the expected prefix (see [Checking a credentials file's shape](#checking-a-credentials-files-shape)), never the value.
- NEVER start a second server, and never start, stop or restart the server
  without the operator's say-so.
- NEVER edit `config.json` or a credentials file without the operator's
  say-so. Tell the operator what to change instead.
- `config.json` holds settings and paths; actual tokens belong only in
  credentials files. If an actual token was pasted into the configuration,
  don't display it; tell the operator to remove it and use the setup skill's
  terminal-only [Credentials command](../setup-slack-channel-bots/SKILL.md#credentials-command).
- Preserve configured persona names and full structured configured paths in
  Slack and logs, safely quoted and escaped, even when token-shaped: an
  `xoxb-` or `xapp-` prefix alone does not make these fields credentials.
  Continue redacting actual credentials and untrusted failure text, including
  configured names or paths quoted inside that text.
- NEVER edit, or offer to edit, agent-director's config file
  (`~/.config/agent-director/config.toml`). An *agent-director refuses its config
  file* notice is for a human only (see
  **agent-director refuses its config file** under
  [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)).
- NEVER end, type into or otherwise act on a session or agent-director row
  named in any *Held:* notice (*Held: tmux session conflict*, *Held:
  unusable tmux session name*, *Held: launch start not recorded*), and never
  carry out a step of the "Operator actions" section of agent-director's
  README. Those notices are for a human only (see
  [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice),
  [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice)
  and
  [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice)).
- NEVER run `clear-latch` without the operator's explicit say-so, as for
  starting or stopping the server, and never tell a persona, or any bot, to
  run it. It is the operator's command (see
  [Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch)).
- NEVER change, or offer to change, the agent-director install for a
  *Cannot launch* notice, and never act on the persona's row or session
  beyond the read-only checks. That notice is for a human only (see
  [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice)).
- NEVER run, or offer to run, a command a *Kill failed* or *Process
  outlived kill* notice (or its `startup-errors.log` entry) names, never
  end or signal a process such a notice names by pid, and never carry out a
  step of the "Operator actions" section of agent-director's README for it.
  Those notices are for a human only (see
  [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice)).
- NEVER hand-edit or delete the shared authority `config.json.last-applied`
  once a start has adopted it. The one exception is a baseline written by hand
  for an upgrade that has not yet started: correct it together with
  `config.json`, with the operator's say-so, as
  [Removed configuration keys](#removed-configuration-keys) says.
  Preserve authority and pending evidence during recovery (see
  [The shared channel authority: `config.json.last-applied`](#the-shared-channel-authority-configjsonlast-applied)).
- NEVER move, delete, relink or rewrite the state directory, its old
  location `~/.claude/channels/slack` or the symbolic link that may stand
  there, or anything in them a `state-migrate:` line names, without the
  operator's say-so. Reading and listing them is fine (see
  [The state directory's location and its move at start](#the-state-directorys-location-and-its-move-at-start)).
- NEVER move, delete, relink or rewrite a crontable or its `prompts`
  directory, at its location or at the old path beside `config.json`, without
  the operator's say-so. Reading and listing them is fine (see
  [The crontable](../../docs/scheduled-prompts.md#the-crontable)).

---

## Triage

1. **Persona is silent.** First check [`persona-agent-refused`](#persona-agent-refused);
   a refused persona has no `persona-start` line. Otherwise find its key on that line for its name (see [Reading a persona line](#reading-a-persona-line)), then read
   its class lines and recovery notices. Accepted messages stay queued
   while its instance is unavailable. A successful `/interject` response
   means the message was stored; it does not confirm the instance took it in.
   See [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running)
   and [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected).
   **Silent only in a channel its app was invited to?** See
   [A persona is silent in a channel its app was invited to](#a-persona-is-silent-in-a-channel-its-app-was-invited-to).
   Read [membership readiness](#membership-setup-record-and-readback) to
   distinguish incomplete inventory from unknown or deficient app setup.
   **Answering every message in a channel, not only @mentions?** See
   [A persona receives every message in a channel](#a-persona-receives-every-message-in-a-channel).
   An `unclaimed-channel` line ending
   `to serve this channel, use strict mode with the channel listed` is
   the open-mode form: see its reasons under
   [`unclaimed-channel`](#unclaimed-channel).
2. **Pull every line for that key** from `server.log` (see
   [The server log](#the-server-log)).
3. **Match the class** of its refusal line, or the first failure line after its latest
   `persona-start` line, and follow its entry under
   [Persona diagnostic classes](#persona-diagnostic-classes).
4. **The server didn't start at all?** `start` printed a
   `Server failed to start` block. If it contains a
   `Fatal: configuration error` line, match the message under
   [Configuration rejections](#configuration-rejections). A
   `Fatal: last-applied record error` line or a `reload-record-write-failed`
   line is covered under [The last-applied record](#the-last-applied-record).
   A `[retired-keys-unreadable]` line is covered under
   [The retired-key record can't be read or is invalid](#the-retired-key-record-cant-be-read-or-is-invalid).
   A first start that failed binding its port, then failed the same way after
   `config.json` was fixed, is covered under
   [A first start that fails after recording](#a-first-start-that-fails-after-recording).
   Otherwise another
   start-time check failed, most often the agent-director startup gate
   (agent-director missing, too old or unreachable). Those failures are also
   recorded in `startup-errors.log`: read its latest lines and fix what they
   name. An agent-director binary refused as too old or below CSCB's Phase 1
   floor is covered under
   [The server refuses the agent-director binary at start](#the-server-refuses-the-agent-director-binary-at-start);
   for a missing or unreachable agent-director, the `install-cscb` skill
   diagnoses it and names the docs/migration.md section that installs it.
   **The server was running and has stopped?** Read the latest lines of
   `startup-errors.log`. One that says `found by a runtime re-check while the
   server was running` is covered under
   [Found while the server was running](#found-while-the-server-was-running).
5. **The persona's lines show `unavailable-retry`, `Session relaunch refused`, `Session kill for persona=… did not succeed` or `no spawn-failure notice; nothing more is called`?**
   agent-director refused it and the server retries it on its own. See
   [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).
   Lines with `kill try <n> of <max>` or `status read before kill try` are
   a kill being tried again: see
   [A kill that is tried again](#a-kill-that-is-tried-again).
   A persona that doesn't come back after the server replaced its old
   instance: its `[slack] live-row-sequence:` lines show each step and how
   the replacement ended; see the `live-row-sequence` rows under
   [Other lines you may see](#other-lines-you-may-see).
   A persona whose lines show `resumed` again and again with no answer, or
   a line containing `ended before reporting in`, is covered under
   [A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in).
   **No class line, but the persona still isn't served?** See
   [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running)
   and [Other lines you may see](#other-lines-you-may-see). A *Waiting on a
   prompt*, *Not connected* notice at its
   destination, or a row that reads `working` while the instance sits idle,
   is covered under
   [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected).
   A persona that is silent with a *Slow recovery* notice at its
   destination, or a `slow-recovery: persona=<key>` line, is covered under
   [A persona whose recovery is slow](#a-persona-whose-recovery-is-slow).
   A *Not answering*, *Still not answering* or *Answering again* notice is
   covered under
   [A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice).
   A persona that is silent with a *Held: tmux session conflict* notice at
   its destination, or a `conflict-latch: persona=<key>` line, is covered
   under
   [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice).
   A persona that is silent with a *Held: unusable tmux session name* notice
   at its destination, or a line containing `— UNUSABLE NAME:`, is covered
   under
   [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice).
   A persona that is silent with a *Held: launch start not recorded* notice
   at its destination, or a line containing
   `case=launch-start-not-recorded` or
   `its row reads pending with no launch start`, is covered under
   [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice).
   A persona that is silent with a *Cannot launch* notice at its
   destination, or an `invalid-flags-hold: persona=<key>` line or a line
   containing `held on ErrInvalidFlags`, is covered under
   [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice).
   A *Kill failed* or *Process outlived kill* notice at its destination, a
   `persona-episodes: persona=<key> kill-failure` line, or a
   `persona-kill-failed`, `persona-teardown-notice` or
   `persona-kill-survivor` entry (or an `orphan-cleanup` entry carrying `; kill-failure alert:`) in
   `startup-errors.log`, is covered under
   [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice).
   Any `persona-teardown-notice` entry (`raised during its teardown`), or a
   `persona-notifier: notice for … raised during its teardown` line, is a
   notice raised while a confirmed change tore a persona down, written
   instead of posted: see
   [A notice raised during a teardown](#a-notice-raised-during-a-teardown),
   then the inner notice's own section.
   A *tmux unavailable* or *tmux server changed* notice is covered under
   **tmux isn't available** in
   [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).
   An *agent-director refuses its config file* notice, or an
   `outage-state: ad-config-malformed` line, is covered under
   **agent-director refuses its config file** in the same section.
   An *Unclassified agent-director error* notice, a
   `persona-episodes: persona=<key> unclassified-error` line, or a
   `persona-unclassified-error` entry in `startup-errors.log`, is covered
   under **agent-director returns an error the server can't classify** in
   the same section.
6. **A `reply` to a user ID fails with `missing_scope`?** See
   [A persona can't open a DM](#a-persona-cant-open-a-dm-re-install-its-app-to-gain-imwrite).
   **Permission prompts or notices don't arrive?** Look for a
   [`persona-destination-failed`](#persona-destination-failed) line for the
   persona.
   **The message archive stores channel IDs where channel names should be?**
   See
   [The message archive shows channel IDs](#the-message-archive-shows-channel-ids-re-install-each-app-to-gain-channelsread-and-groupsread).
7. **A persona isn't reminded to reply in Slack, or is reminded after being
   opted out?** See
   [A persona isn't reminded to reply](#a-persona-isnt-reminded-to-reply-or-is-reminded-after-opting-out).
8. **An edit of `config.json` had no effect, `config.json.pending` exists, or
   `server.log` has `reload-preview` or `reload-invalid` lines?** The edit is
   pending, not applied. See [Pending changes](#pending-changes), and
   [Confirming a pending change](#confirming-a-pending-change) to apply it.
   Renamed `config.json.pending` to `config.json.apply` and nothing
   happened? See [I confirmed but nothing happened](#i-confirmed-but-nothing-happened).
9. **A persona was just added, removed or destructively modified by a confirmed change?** See
   [A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change).
   Its channels, destination or DM settings were changed? See
   [A persona's routing settings were changed by a confirmed change](#a-personas-routing-settings-were-changed-by-a-confirmed-change).
   `channel_mode` was changed between strict and open? It applies in place, with
   every session kept: see the switch under
   [Confirming a pending change](#confirming-a-pending-change), then
   [A persona is silent in a channel its app was invited to](#a-persona-is-silent-in-a-channel-its-app-was-invited-to)
   for a channel that isn't served as expected.
   A confirmed change to its credentials file didn't take? Look for a
   [`persona-credentials-change-failed`](#persona-credentials-change-failed)
   line. A persona broken by its credentials whose app was fixed on Slack's
   side, with nothing pending? See
   [Fixed on Slack's side, same tokens](#fixed-on-slacks-side-same-tokens).
10. **`stop --stop-bots` or `clean_restart` printed `nothing was stopped`
    and exited 1?** Its precheck failed and the server and every bot still
    run. See
    [A precheck failed: nothing was stopped](#a-precheck-failed-nothing-was-stopped).
    `stop --stop-bots` printed `only the server was stopped` and exited 1?
    The installed agent-director is too old for the client. See
    [The two CLI commands on an old binary](#the-two-cli-commands-on-an-old-binary).
    Printed `could not stop persona` and exited 1? That persona could not
    be stopped. After `stop --stop-bots` the server stays stopped; after
    `clean_restart --server` the server was started again if agent-director
    answered, and otherwise not (`clean-restart-not-restarted`); after
    `clean_restart <bot>…` the server kept running. See
    [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona).
    `clean_restart` printed `Usage:` and exited 2, or `clean_restart <bot>…`
    printed a line saying `nothing was stopped`, `not seen relaunched` or
    `not seen launched`? See
    [`clean_restart <bot>…`: the named bots](#clean_restart-bot-the-named-bots).
    The server and every bot are down after `clean_restart --server` was run
    from a bot? See
    [The server and every bot are down after `clean_restart --server` run from a bot](#symptom-the-server-and-every-bot-are-down-after-clean_restart---server-run-from-a-bot).
11. **The cause of a hold is fixed but the persona is still held, or
    `clear-latch` printed a line and exited non-zero?** See
    [Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch).
12. **The shared authority is unreadable or invalid?** See
    [The last-applied record can't be read or is invalid](#the-last-applied-record-cant-be-read-or-is-invalid).
    **An agent's `set_channel_delivery` call was refused or failed?** The
    refusals, in the order they are checked, and the failed write are under
    [`persona-channel-delivery-set`](#persona-channel-delivery-set).
13. **Scheduled prompts stopped firing, `server.log` has a `failed to create
    crontable` line, or you're not sure which crontable the server reads?** See
    [The crontable](../../docs/scheduled-prompts.md#the-crontable). A crontable left in the old
    `~/.claude/channels/slack` moves with the state directory (see
    [The state directory's location and its move at start](#the-state-directorys-location-and-its-move-at-start)).
14. **Old lines are missing from the cron log, or `server.log` has a
    `[slack] cron-log: prune failed` line?** With `cron_log_max_bytes` set,
    the server keeps the cron log within that many bytes by dropping its
    oldest lines, so old fires vanish from it by design. See the
    `cron-log: prune failed` row under
    [Other lines you may see](#other-lines-you-may-see).
    **New lines are missing after the cron log was rotated, moved or
    deleted?** The server keeps writing to the file it opened until that
    file passes the cap, then reopens `cron_log_path`: after a move the
    lines are in the moved file, after a delete they are lost. Without
    `cron_log_max_bytes`, the server writes to that file until the server
    restarts. Don't rotate the cron log yourself; set `cron_log_max_bytes`
    instead.
15. **`start` refuses after an upgrade, with a `state-migrate:` line or a
    `state-dir-migration` entry in `startup-errors.log`? The files are not
    where you expect, or `~/.claude/channels/slack` is now a symbolic
    link?** See
    [The state directory's location and its move at start](#the-state-directorys-location-and-its-move-at-start).

---

## The server log

The server writes everything, persona diagnostics included, to `server.log` in
its state directory: `$SLACK_STATE_DIR` when the server was started with it
set, otherwise `~/.config/claude-slack-channel-bots/` (`$XDG_CONFIG_HOME/claude-slack-channel-bots/` when the server's
`XDG_CONFIG_HOME` is an absolute path). Use the state directory the server
was started with, which may differ from your shell's. Releases up to 0.14.0
kept it in `~/.claude/channels/slack`, and 0.15.0 in `~/.config/cscb`; see
[The state directory's location and its move at start](#the-state-directorys-location-and-its-move-at-start).

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
ls -l "$STATE"/server.log*
```

- **Rotation.** When `server.log` reaches `CSCB_LOG_MAX_BYTES` (default
  10 MiB) it is renamed `server.log.1`, the old `.1` becomes `.2`, and so on.
  `CSCB_LOG_KEEP` generations are kept (default 5); the oldest is deleted.
  Generations are not compressed, so plain `grep` reads them. A persona's
  `persona-start` line from the last start may be in an older generation.
- **Line shape.** Every line starts with an ISO-8601 timestamp in brackets.
  Persona lines then carry the `[slack]` prefix.
- **Error detail.** A failure on a Slack or agent-director path (a `<error>`
  in the lines below) shows the error's class, a code such as `ENOENT` or an
  agent-director error name such as `ErrSpawnNotFound`, the error's message
  as `message="…"`, and stack frames. The message is on one line, cut at 300
  characters (ending in `…`), with URLs shown as `<redacted-url>` and
  token-like text as `<redacted-token>`. For an agent-director error the
  message is agent-director's own description, in the same form, in
  `server.log` and in the `spawn-failed`, `orphan-cleanup…`,
  `jsonl-diagnosis-inconclusive`
  records in `startup-errors.log`. The `Spawn failure:` notice at the
  persona's destination renders it differently, as
  ``Error: `<errName>` — <description>``: URLs and token-like text in the
  description are redacted as above and it is cut at 300 characters, but
  it is not quoted, not joined onto one line and gets no `…` mark. An error
  reading or parsing a credentials file is never quoted: its line states a
  fixed cause instead. The
  `agent-director initialization failed:` line of `stop --stop-bots` and
  `clean_restart` prints the startup gate's own message in full, and any
  other failure in the redacted form above, on one line: on the terminal
  (and in `clean_restart.log` for `clean_restart`). The
  `could not stop persona` lines of `stop --stop-bots` and `clean_restart`
  show agent-director's error name and description in the same redacted
  one-line form, and are also written to `server.log` and
  `startup-errors.log` (see
  [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona)). The `precheck failed for persona`
  lines of `stop --stop-bots` and `clean_restart` show agent-director's
  error name and its description in the redacted one-line form above, on
  the terminal (and in `clean_restart.log` for `clean_restart`); neither
  command writes them to `server.log` or `startup-errors.log` (see
  [A precheck failed: nothing was stopped](#a-precheck-failed-nothing-was-stopped)). The `[slack] Fatal:` line of a start that failed
  unexpectedly prints the raw error.
- **`startup-errors.log`** in the same directory is a separate file, never
  rotated by CSCB. Most entries are written at start: the agent-director
  startup gate, the retired-key record's refusal
  (`retired-keys-unreadable`), the state directory migration's stop
  (`state-dir-migration`, the one class written normally to an **old**
  directory's `startup-errors.log`, the one the CLI uses before the move; see
  [The state directory's location and its move at start](#the-state-directorys-location-and-its-move-at-start))
  and a few start-time warnings. Some are written while the
  server runs: the runtime version re-check's stop (see
  [Found while the server was running](#found-while-the-server-was-running))
  and `persona-unclassified-error`, the *Unclassified agent-director error*
  notice of a persona no longer in the applied configuration (see
  **agent-director returns an error the server can't classify** under
  [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)),
  the kill-failure notices with no Slack destination (`persona-kill-failed`,
  `persona-kill-survivor`; see
  [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice))
  and the notices raised during a persona teardown
  (`persona-teardown-notice`). `stop --stop-bots` and `clean_restart` write
  `cli-teardown-failed`, `persona-kill-failed` and `persona-kill-survivor`
  entries while the server is stopped (for `clean_restart <bot>…`, while
  it runs), and `clean_restart --server` also
  `clean-restart-not-restarted` (see
  [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona)).
  Each entry is also a line in `server.log`. The persona diagnostic classes
  below never go there, and no configuration or last-applied record refusal
  either.

All lines for one persona (replace `ops_bot` with the key):

```sh
grep -h -E '\(key=ops_bot\)|persona=ops_bot\b' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

All lines of one class, for every persona:

```sh
grep -h -F 'persona-directory-missing:' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

Recent bring-up starts, with each supported persona's name and key:

```sh
grep -h -F 'persona-start:' "$STATE"/server.log 2>/dev/null | tail -n 40
```

---

## Reading a persona line

A persona diagnostic line looks like this:

```text
[2026-01-01T00:00:00.000Z] [slack] persona-directory-missing: personas[1] "Ops Bot" (key=ops_bot_5e2526f3) path="/srv/bots/ops": working directory does not exist
```

| Part | Meaning |
|---|---|
| `persona-directory-missing` | The class label. Every diagnostic line has exactly one. |
| `personas[1]` | The persona's position in `config.json`'s `personas` array, counting from 0. |
| `"Ops Bot"` | The persona's name, JSON-quoted as configured. |
| `(key=ops_bot_5e2526f3)` | The persona's key, derived from its name. |
| `path="…"` | The file or directory the line is about: the credentials file for credentials and Slack classes, the working directory for directory classes, the selected Agent Folder for `persona-config-dir-unresolvable` (`claude_config_dir` for Claude, `codex_home` for Codex). Absent on `persona-start`, `unclaimed-channel` (in both channel modes), `persona-dm-dropped`, `persona-destination-failed`, `persona-open-channel` and `persona-channel-delivery-set`. |
| After `path="…": ` (or `(key=<key>): ` when there is no path) | The cause. It may itself contain `: `. A bad token is named only by its key (`bot_token`, `app_token`) and the rule it breaks, never by value. |

**The key.** A name of 1–40 characters using only `a-z`, `0-9` and `_` is its
own key. Any other name maps to a lower-cased, `_`-joined stem plus `_` and 8
hex digits. Don't derive it by hand: read it from the persona's
`persona-start` line or, for a refused persona, the
[`persona-agent-refused`](#persona-agent-refused) line, which includes its index and key. The key names everything
else about the persona:

| Where | Form |
|---|---|
| agent-director instance ID | `cscb_<key>` |
| tmux session | `slack_bot_<key>` |
| agent-director label | `persona=<key>` (with `service=cscb`) |
| Restart, relaunch and health-check lines | `persona=<key>` |

**Persona states.** Every bring-up ends in one of three outcomes:

| Outcome | Causes | Recovers on its own? |
|---|---|---|
| `up` | None | — |
| `broken` | Credentials missing, unreadable, invalid or refused by Slack | Membership-origin refusals can recover after Slack-side repair through [idle revalidation of already applied credentials](#membership-recovery-bounds); invalid/revoked credentials stay held while validation fails. Otherwise fix the credentials file, wait for the pending change and confirm it (see [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials)); no restart |
| `retrying` | Slack unreachable, working directory missing or unusable, or selected Agent Folder unresolvable | Yes, once the cause clears; no restart |

A persona that is not up posts nothing to Slack, and its instance, if one is
running, is kept but not served. Healthy personas are unaffected.

---

## Persona diagnostic classes

**Personas added at runtime.** When a confirmed change adds a supported persona,
the running server uses the same applicable bring-up diagnostics and fixes as
at startup. Startup reporting, including [`persona-agent-refused`](#persona-agent-refused),
is separate. Personas that were already running are not affected. See
[A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change).

Delivery diagnostics carry metadata only: the persona, source, conversation or sender,
timestamp, sender ID and the diagnostic's counts, paths or reason. They never carry
message text. For Slack replies delivered because the bot is in the thread,
`via=thread` follows `sender_id` in `message-received`, `message-delivered` and
related dispatch/retry diagnostics, including recovered work. Other delivery
reasons add no suffix. RAW event, injected-message and first actual Slack dispatch lines
retain their existing text excerpts; receipt confirmation has its own line.

The shared `message-delivered`, `message-retyped`, `message-not-taken-in`,
`message-partial-receipt` and `delivery-stuck` classes use `source=slack`,
`interject`, `cron` or `reaction`. For `reaction`, `chat_id` is the conversation,
`ts` is the reaction event's timestamp (not the reacted message's), and
`sender_id` is the reactor's user ID or bot ID. Reaction Notices get no
acknowledgement stage.

### `message-not-saved`

- **Line:** `[slack] message-not-saved: persona="<name>" (key=<key>) source=slack chat_id="<chat>" ts="<ts>" sender_id="<sender>" count=<n> path="<path>" code=<errno>`
- **Meaning:** The incoming message could not be durably stored on this attempt; it was not accepted. Every failure is counted, including Slack retries. A reaction that could not be saved shows `source=reaction chat_id="<chat>" ts="<event ts>" sender_id="<reactor>"`: the conversation, the reaction event's timestamp (not the reacted message's) and the reactor's ID.
- **Cause:** The queue directory or disk cannot be written.
- **Fix:** Check free space, mount availability and permissions on the named path. For a Slack message, follow **Message not saved** below; retry a failed injected message once storage works. A reaction gets no *Message not saved* warning and no *Message saved after retry* correction, because both concern Slack messages. A reaction from Slack was not acknowledged, so Slack sends it again a few times; it is lost only if no copy is saved before Slack stops resending. A reaction another persona's bot made with its `react` tool is not sent again: it is lost, and that persona logs [`reaction-handoff-failed`](#reaction-handoff-failed) with `reason=store-failed`. A [`reaction-received`](#reaction-received) line confirms a copy was saved, but logging is best effort, so a missing line alone does not prove the reaction was lost.

The same class also records attempts to correct a warning after the exact message
was saved:

```text
[slack] message-not-saved: persona="<name>" (key=<key>) chat_id="<chat>" ts="<ts>" edited_ts=<edit> recovery=<edit|correction> outcome=<success|failed|unknown>[ reason=<reason>]
```

`edited_ts` is `null` for an unedited message, otherwise its quoted edit timestamp.
`recovery=edit` updates the warning; `recovery=correction` posts the one fallback
in the same place. Both `outcome=failed` and `outcome=unknown` concern that Slack
operation: the message has already been saved, so neither is a reason to resend it.

Each operation waits up to 10 seconds for Slack's answer. For an edit,
`outcome=failed reason=timeout` means its wait expired; CSCB can still try the
one fallback correction. `reason=missing_message_ts` means no edit was possible
because the warning's response lacked its timestamp, so CSCB tries that fallback.

An issued correction post whose outcome is uncertain logs
`outcome=unknown reason=outcome_unknown`; if its bound expires, it logs
`outcome=unknown reason=timeout`. It may already be visible and is not retried.
Slack may still complete a timed-out edit or correction, so both can appear;
late answers cannot start another correction.

Other failure reasons are redacted Slack error descriptions. Check the original
destination and Slack connectivity/access if correction fails; CSCB does not retry
these operations.

Cancellation during persona teardown or server shutdown logs
no recovery outcome. See [Message saved after retry](#message-saved-after-retry).

### `message-received`

- **Line:** `[slack] message-received: persona="<name>" (key=<key>) source=<source> chat_id="<chat>" ts="<ts>" sender_id="<sender>"`
- **Meaning:** The item was durably stored. It remains queued until its transcript confirms delivery or an [operator durably abandons it](#abandoning-a-stuck-head); abandonment is not a delivery receipt. A failed sibling store can still withhold the aggregate Slack envelope acknowledgement.
- **Cause:** An incoming Slack message, injected message or scheduled fire was accepted. Injected sources show sender instead of chat_id.
- **Fix:** No action is needed. Accepted Slack work requests the persona's queued reaction in force: its own `queued_ack_reaction`, else the top-level one (default `beehive`), and none when that is `false`; find the corresponding message-delivered line to confirm take-in. See [Acknowledgement reaction missing or stuck](#symptom-acknowledgement-reaction-missing-or-stuck) if feedback is absent.

### `message-delivered`

- **Line:** `[slack] message-delivered: persona="<name>" (key=<key>) source=<source> chat_id="<chat>" ts="<ts>" sender_id="<sender>" at=<time> wait_ms=<ms>`
- **Meaning:** All parts have transcript receipts and the final delivery record is durable. The next item can proceed.
- **Cause:** The bot took in the typed message; a successful typing call alone does not produce this line.
- **Fix:** No action is needed. For Slack work, this persona removes its original queued reaction before adding its delivered reaction in force: its own `ack_reaction`, else the top-level one (default `spinthinking`), unless a tracked successful reply or reaction suppresses it. When that is `false`, nothing is added or removed at delivery, and any queued reaction showing stays until the persona's first successful reply or reaction. A failed queued removal can leave queued visible even after delivery; see [Acknowledgement reaction missing or stuck](#symptom-acknowledgement-reaction-missing-or-stuck).

### `message-abandoned`

- **Line:** `[slack] message-abandoned: persona="<name>" (key=<key>) source=<slack|reaction> chat_id="<chat>" ts="<ts>" sender_id="<sender>" at=<time>`. For interject/cron: `[slack] message-abandoned: persona="<name>" (key=<key>) source=<interject|cron> sender="<sender>" ts="<ts>" sender_id="<sender>" at=<time>`.
- **Meaning:** The operator stopped delivery of this item. Its text and history are kept permanently, but it is no longer queued for delivery.

  The configured persona name is preserved; other identity fields are sanitized. Thread-selected Slack items also carry `via=thread` after `sender_id`.
- **Cause:** An explicit operator abandonment was saved. This is not a delivery receipt or automatic expiry.
- **Fix:** No queue repair is needed. Later work proceeds under the usual delivery rules.

  The sender gets a best-effort [Message not delivered](#message-not-delivered) notice; an existing queued reaction stays and no delivered reaction is added. See [Abandoning a stuck head](#abandoning-a-stuck-head) for the operator procedure.

### `message-retyped`

- **Line:** `[slack] message-retyped: persona="<name>" (key=<key>) source=<source> chat_id="<chat>" ts="<ts>" sender_id="<sender>" retype_count=<n>`
- **Meaning:** CSCB offered the queued message again; it may reach the bot more than once.
- **Cause:** The transcript has not confirmed the earlier copy.
- **Fix:** Check **Message not taken in** and **Delivery stuck** below if it persists. Retries continue indefinitely; later messages wait behind it. For a long message on a Mac host, see [A persona on a Mac keeps retyping a long message](#symptom-a-persona-on-a-mac-keeps-retyping-a-long-message).

### `message-not-taken-in`

- **Line:** `[slack] message-not-taken-in: persona="<name>" (key=<key>) source=<source> chat_id="<chat>" ts="<ts>" sender_id="<sender>"`
- **Meaning:** The first unconfirmed retype triggered one notice for this item.
- **Cause:** The bot has not recorded the complete message in its transcript.
- **Fix:** Follow **Message not taken in** below. The once-per-item notice survives server restarts; the item is still queued.

### `message-partial-receipt`

- **Line:** `[slack] message-partial-receipt: persona="<name>" (key=<key>) source=<source> chat_id="<chat>" ts="<ts>" sender_id="<sender>" part=<n> expected_bytes=<n> received_bytes=<n> typed but cut off; full text remains queued`
- **Meaning:** A substantial, distinctive tail of the expected part appears in an eligible post-send transcript record. The full message remains queued, and later messages wait for complete confirmation or [durable operator abandonment](#abandoning-a-stuck-head). The byte counts exclude unwrapped transcript paste framing; the line includes no message text.
- **Cause:** The transcript contains evidence of cut-off input. This identifies neither the transport cause nor the bot's state; agent-director remains the state authority. Short or repetitive fragments and uncertain timing keep generic reporting, so absence of this line does not prove the text arrived whole.
- **Fix:** Follow the applicable [delivery notice](#delivery-notices); CSCB keeps the full text and uses its existing agent-director-guarded retries. This guard does not repair transport loss. Use `message-delivered` to confirm completion; no resend is needed merely because this line appears.

Repeated scans of the same fragment log once for that item and part. A server
restart may log the evidence again if it still qualifies; old or uncertain
evidence may no longer qualify after restart.

### `delivery-stuck`

- **Line:** `[slack] delivery-stuck: persona="<name>" (key=<key>) source=<source> chat_id="<chat>" ts="<ts>" sender_id="<sender>" reason=<reason> age_ms=<ms>`
- **Meaning:** The message CSCB is delivering has waited over five minutes in a reportable blocked state. That is usually the oldest waiting message; if an earlier held thread reply is released while a later message is already being delivered, it is that later message until it is confirmed or [durably abandoned by the operator](#abandoning-a-stuck-head) (see [Delivery notices](#delivery-notices)).
- **Cause:** The reason identifies the current obstacle to typing or confirming that message. `chat_id`, `ts`, `sender_id` and `age_ms` are all that message's.
- **Fix:** Follow the matching reason under **Delivery stuck** below. Nothing behind it skips ahead automatically; [operator abandonment](#abandoning-a-stuck-head) is the last resort for an undeliverable head.

### `queue-record-unreadable`

- **Line:** `[slack] queue-record-unreadable: persona="<name>" (key=<key>) line=<n> path="<quarantine path>"`
- **Meaning:** A journal record could not be read at startup; its bytes were preserved in quarantine.
- **Cause:** The queue file contains a damaged or invalid record.
- **Fix:** Keep the quarantine file and follow **Queue record unreadable** below. Readable accepted items keep their order and continue.

### `queue-unwritable`

- **Line:** `[slack] queue-unwritable: persona="<name>" (key=<key>) path="<path>" code=<errno>`
- **Meaning:** An append failed after acceptance. CSCB retains the item and types nothing further for this persona until the write succeeds.
- **Cause:** The queue file cannot be written or synced; one line reports each unwritable episode.
- **Fix:** Check the server disk and the named path permissions or mount. Restore writing; the queued work resumes without resending it.

### `queue-kept`

- **Line:** `[slack] queue-kept: persona="<name>" (key=<key>) count=<n>`
- **Meaning:** A removed or renamed persona still owns queued items under its old key.
- **Cause:** A configuration change removed that key while work was open.
- **Fix:** Restore the same persona key to deliver its retained queue. A different key does not inherit the items.

### `system-prompt-unwritable`

- **Line:** `[slack] system-prompt-unwritable: persona=<key> path="<path>" code=<errno>`
- **Meaning:** CSCB could not write the persona's prompt file (`bot-system-prompt.<key>.md`) or the shared prompt file (`bot-system-prompt.md`) in the state directory; `path=` names the one that failed. This persona is not launched, and its launch is retried. At server start the line names `server-start` in place of a persona and the shared prompt file; the start goes on, and each launch writes the file again.
- **Cause:** The state directory or its disk cannot be written.
- **Fix:** Check the file `path=` names, the state directory's permissions, mount and free space. Launch retries follow the existing backoff; other personas continue. See [A persona's prompt file can't be read at launch](#a-personas-prompt-file-cant-be-read-at-launch) for what the two files hold.

### `persona-thread-stamp-undecided`

- **Line:** `[slack] persona-thread-stamp-undecided: personas[<i>] "<name>" (key=<key>): channel=<channel>: <cause>`
- **Meaning:** Thread-dependent replies in this channel remain unacknowledged. Existing Joined Threads are retained but select nothing while the Channel Stamp is undecided; independent @mentions, Broadcasts, DMs and unaffected channels/personas can continue. The diagnostic goes to the server log only, once per persona/channel episode.
- **Cause:** The channel's shared state has an undecided Channel Stamp, including during a staged restoration whose other settings remain readable.
- **Fix:** Follow [reload-shared-recovery](#reload-shared-recovery) to review and apply the restoration. Finite Slack retries do not guarantee recovery of never-accepted events; check the app's event subscriptions and resend missing replies after recovery.

### `reaction-received`

- **Line:** `[slack] reaction-received: persona="<name>" (key=<key>) chat_id="<chat>" message_ts="<ts>" change=<added|removed> emoji="<emoji>" <user|bot_id>="<reactor>" seq=<n>`
- **Meaning:** Someone added (`change=added`) or removed (`change=removed`) the reaction `<emoji>` on one of this persona's messages in `<chat>`, and CSCB saved it for the persona (for a reaction from Slack, before acknowledging Slack's event). `message_ts` is the reacted message's timestamp, `user` the reactor's user ID (`bot_id` for a reactor with no user ID) and `seq` the reaction's place in the persona's queue. It is logged once, when the reaction is first saved: a copy Slack sends again, before or after a restart, logs nothing. Saved is not delivered. CSCB next reads the reacted message; then either the reaction waits its turn like any message, and its [`message-delivered`](#message-delivered) line shows `source=reaction chat_id="<chat>" ts="<event ts>" sender_id="<reactor>"`, or a [`reaction-withdrawn`](#reaction-withdrawn) line says why it is never delivered.
- **Cause:** A reaction to a message the persona's bot posted, by a person, by an app that is not a persona's, or by another persona's bot with its `react` tool, in a conversation the persona serves now. [`reaction-dropped`](#reaction-dropped) lists the reactions it doesn't take.
- **Fix:** No action is needed. A reaction gets no acknowledgement reaction and never prompts a reply reminder. A reaction that could not be saved logs no `reaction-received` line: it logs [`message-not-saved`](#message-not-saved) with `source=reaction`, the conversation as `chat_id`, the event's `ts` and the reactor as `sender_id`, and no *Message not saved* warning is posted. A reaction from Slack is not acknowledged, so Slack sends it again; one from another persona's `react` tool is not sent again, and that persona logs [`reaction-handoff-failed`](#reaction-handoff-failed) with `reason=store-failed`. Fix the storage as that entry says.

### `reaction-dropped`

- **Line:** `[slack] reaction-dropped: persona="<name>" (key=<key>) chat_id="<chat>" message_ts="<ts>" reason=<reason>[ refusal=<refusal>]`
- **Meaning:** A reaction to one of this persona's messages in `<chat>` was not saved and is never delivered to the persona's bot. `message_ts` is the reacted message's timestamp. Nothing sends it again: CSCB acknowledged Slack's event, and never resends a reaction from another persona's `react` tool. Nothing is posted to Slack. The persona's settings in effect when the reaction arrived decide it; a confirmed change applies from the next reaction.
- **Cause:** `reason` names the first check that failed. `no-reactor`: the event names neither a user ID nor a bot ID. `notices-off`: the persona's applied `reaction_notices` is `false`, so it takes no reaction, in any conversation, whether from Slack or from another persona's `react` tool. `dm-disabled`: the reaction is in a DM and the persona's `dm.enabled` is off. `unserved-conversation`: the persona does not serve the channel: in strict mode it is not one of the persona's `channels`; in either mode its choice there is `off`, missing or not trustworthy, or its membership of the channel is not verified. A group DM is always unserved, even when listed: the app's channel inventory never holds one (see [A reaction in a group DM brings no Reaction Notice](#symptom-a-reaction-in-a-group-dm-brings-no-reaction-notice)). `open-refused`: an open-mode channel refusal; `refusal` names the failed check: `channel-id-malformed` (the conversation ID is not a channel ID), `flag-missing` (the event's envelope has no `is_ext_shared_channel` flag), `flag-not-boolean` (that flag is neither true nor false) or `externally-shared` (the channel is shared with another organization). Four kinds of reaction are dropped with no line: one to a message that is not this persona's, an event that is not a reaction to a message, the persona's own reaction, and Slack's event for a reaction by the bot of any persona this server has connected since it started, a removed persona's included (a reaction another persona's bot makes with its `react` tool reaches this persona through CSCB instead; see [`reaction-received`](#reaction-received)).
- **Fix:** For `notices-off`, if the persona should get reaction notices, set its `reaction_notices` to `true` (or remove the key) and confirm the change; it applies in place (see [Confirming a pending change](#confirming-a-pending-change)). Only reactions arriving after the confirmation are affected, either way: reactions already saved before the setting went off are still delivered, and the ones dropped while it was off are not. For `dm-disabled`, if the persona should hear DMs, set `dm.enabled` to `true` and confirm the change (see [Confirming a pending change](#confirming-a-pending-change)). For `unserved-conversation`, if the persona should hear the channel, add it to the persona's `channels` and confirm the change (strict mode), or give it a choice other than `off` there; if its membership is not verified, see [`channel-membership-unresolved`](#channel-membership-unresolved). For `channel-id-malformed` and `externally-shared`, nothing: open mode never delivers those. For `no-reactor`, `flag-missing` and `flag-not-boolean`, nothing: Slack sent an incomplete event. Nothing resends a dropped reaction; a later reaction is decided afresh.
### `reaction-withdrawn`

- **Line:** `[slack] reaction-withdrawn: persona="<name>" (key=<key>) chat_id="<chat>" message_ts="<ts>" reason=<reason>[ failed_condition=<condition>]`
- **Meaning:** A reaction to a message in `<chat>` was saved for this persona but is never typed to its bot. The queue passes it, so the messages behind it go on. `message_ts` is the reacted message's timestamp. When several reasons apply, the line names only the first applicable reason: `server-post`, `conversation-unknown`, `group-dm`, then `open-refused` (an open-mode channel refusal). The decision is final, after a restart too, and it is logged once.
- **Cause:** `server-post`: the reacted message is a notice or permission prompt CSCB posted as the persona. `conversation-unknown`: the channel was in open mode and Slack's conversation lookup failed or timed out. `group-dm`: the conversation is a group DM, in either mode. A new reaction in a group DM is dropped before it is saved (see [`reaction-dropped`](#reaction-dropped)), so this withdrawal concerns only a reaction saved on stale or inconsistent conversation facts. `open-refused`: an open-mode channel refusal; `failed_condition` names the check that failed: `not-a-channel` (not a public or private channel), `externally-shared` (shared with another organization), or Slack's `not_in_channel` or `channel_not_found` when CSCB read the message. The mode is the one in effect when the reaction was saved, not the mode now.
- **Fix:** For `server-post` and `group-dm`, nothing: those reactions are never delivered. For `failed_condition=not-a-channel` or `externally-shared`, no action is needed: open mode never delivers those conversations. For `not_in_channel` or `channel_not_found`, invite the persona's app to the channel. For `conversation-unknown`, check the persona's Slack connection and that its app has the manifest's `channels:read`, `groups:read` and `mpim:read` scopes; re-install the app if it lacks one. Nothing resends a withdrawn reaction; a later reaction is decided afresh.

### `reaction-message-unknown`

- **Line:** `[slack] reaction-message-unknown: persona="<name>" (key=<key>) chat_id="<chat>" message_ts="<ts>"`
- **Meaning:** CSCB could not read the reacted message, so it took it for one of the bot's own replies and prepared the reaction notice without `thread_ts`: the bot is not told which thread the message is in. The notice then waits its turn like any message, so this line does not mean the bot has it; use [`message-delivered`](#message-delivered) to confirm that. Logged once, for this reaction only.
- **Cause:** Slack's message read failed, timed out or returned no message with that timestamp, for example after the message was deleted. In strict mode, Slack's `not_in_channel` or `channel_not_found` answer has the same effect. When a reason in `reaction-withdrawn` applies, that line is logged instead and nothing is delivered.
- **Fix:** No action is needed for an occasional line. If it repeats, check the persona's Slack connection and that its app has the manifest's `channels:history`, `groups:history` and `im:history` scopes, and is in the channel.

### `reaction-handoff-failed`

- **Line:** `[slack] reaction-handoff-failed: persona="<name>" (key=<key>)[ receiver="<name>" (key=<key>)] chat_id="<chat>" message_ts="<ts>" reason=<reason>`
- **Meaning:** This persona's bot reacted with its `react` tool to the message `message_ts` in `<chat>`, and the reaction worked, but CSCB could not pass it on to the persona whose bot posted that message (`receiver`, named once CSCB knew it). That persona gets no notice of this reaction, and CSCB does not try again. The reaction itself stays on the message in Slack, and the reacting bot's tool result was not affected.
- **Cause:** `reason` names the step that failed. `read-failed`: Slack refused or failed this persona's read of the message, or answered something CSCB could not use. `read-timeout`: the read took longer than 2 seconds. `message-missing`: Slack returned no message with that timestamp, for example after it was deleted. `store-failed`: the receiving persona could not save the reaction; the lines just before usually say why, for example [`message-not-saved`](#message-not-saved). `handoff-rejected` and `internal-failed`: an internal error.
- **Fix:** No action is needed for an occasional `read-failed` or `read-timeout`. If they repeat, check this persona's Slack connection and that its app has the manifest's `channels:history`, `groups:history` and `im:history` scopes. For `store-failed`, fix the storage as that entry says. For `handoff-rejected` and `internal-failed`, report it as a bug, with the persona's lines around it.

### `persona-agent-refused`

- **Line:** `[slack] persona-agent-refused: <message>`, where `<message>` is the full indexed refusal shown under [Persona entries](#persona-entries), including `Persona config validation error: personas[<i>] "<name>" (key=<key>): <reason>` with the safely rendered persona reference.
- **Meaning:** This persona remains configured but is not up. Startup reporting occurs once per refused persona per process start: one normal diagnostic and one non-fatal `startup-errors.log` record with the same full message. The record is also copied to stderr, so the daemon's `server.log` contains both the normal diagnostic and that copy.

  A confirmed supported-to-refused service change logs the same diagnostic after closing service, with no additional startup-error record. It posts nothing to Slack and does not repeat the diagnostic through bring-up retries. Other supported personas continue; an all-refused configuration starts with none up.
- **Cause:** The persona’s `agent` key is missing or its value is unsupported. This is separate from a credentials, directory or Slack failure; the refused persona never enters those bring-up checks.
- **Fix:** Declare exact `"agent": "claude"` or `"agent": "codex"` on that persona, then review and [confirm the pending change](#confirming-a-pending-change). Read the matching reason under [Persona entries](#persona-entries); do not kill its instance or delete its row to fix the declaration.

  With identity unchanged, refusal preserves its session, queued work, Thread Memory and saved channel choices; `/interject` and cron can still queue for it.

  Removing the entry, destructively editing its identity or changing its key follows ordinary retirement instead (see [Pending changes](#pending-changes)).

### `persona-start`

- **Line:** `[slack] persona-start: personas[<i>] "<name>" (key=<key>): bring-up starting`
- **Meaning:** One line per supported persona as its bring-up starts,
  including at server startup or when a confirmed change adds it or brings it
  up again after a credentials change (a persona broken by its credentials, after
  `broken by its credentials and its credentials file changed — bringing it
  up again`), before any other line about that bring-up. It's the
  name-to-key map for that bring-up. A refused persona has no bring-up and no
  `persona-start` line; its refusal line supplies the name-to-key map.
- **Fix:** None. If a persona has no `persona-start` line in the latest start,
  first check [`persona-agent-refused`](#persona-agent-refused), then
  it isn't in the configuration the server applied at that start, or the
  server didn't start at all (see [Configuration rejections](#configuration-rejections)
  and [The last-applied record](#the-last-applied-record)). When a
  last-applied record exists, a start runs the record, not `config.json`: a
  persona added to `config.json` since the record was written isn't brought up
  until the edit is confirmed (see
  [Confirming a pending change](#confirming-a-pending-change)).

### `persona-credentials-missing`

- **State:** `broken`. Doesn't recover on its own.
- **Cause text:** `credentials file does not exist`. The path in `path="…"`
  doesn't exist, or a directory on the way to it doesn't.
- **Fix:** Create the credentials file at that path, then confirm the
  pending change (see
  [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials)).
  Or correct the persona's `credentials_file` in `config.json` and confirm
  the edit: the persona is torn down and brought up fresh with the new path,
  with no restart (see
  [Confirming a pending change](#confirming-a-pending-change)); a plain restart without the confirmation doesn't apply it.
- **Added at runtime:** the same line, with the same fix, when a confirmed
  change adds this persona. Other personas are not affected.

### `persona-credentials-unreadable`

- **State:** `broken`. Doesn't recover on its own.
- **Cause text:** one of `credentials file is a directory`,
  `credentials file is not a regular file` (a FIFO, socket or device),
  `credentials file cannot be read: permission denied (<errno>)` (`EACCES` or `EPERM`),
  `credentials file cannot be read (<errno>)`, or
  `credentials file is larger than the 64 KiB limit` (the server never reads
  a file over 64 KiB; a real credentials file is far smaller, so the path
  names the wrong file).
- **Fix:** Make the path a regular file readable by the user the server runs
  as (the file should be mode 0600, owned by that user). Then confirm the
  pending change (see
  [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials)).
- **Added at runtime:** the same line, with the same fix, when a confirmed
  change adds this persona. Other personas are not affected.

### `persona-credentials-invalid`

- **State:** `broken`. Doesn't recover on its own.
- **Meaning:** The file was read but isn't a valid credentials file, or its
  real path is another persona's credentials file.
- **The required shape:** a JSON object with exactly two string keys,
  `bot_token` starting `xoxb-` and `app_token` starting `xapp-`, each with
  something after the prefix and no whitespace or control character anywhere
  (a trailing newline inside the string counts):

  ```json
  { "bot_token": "xoxb-…", "app_token": "xapp-…" }
  ```

- **Cause text:** `credentials file is invalid: ` then one or more of, joined
  by `; `: `not valid JSON`, `not a JSON object`, `<key> is missing`,
  `<key> must be a string`, `<key> contains whitespace or control characters`,
  `<key> must start with xoxb-` / `xapp-`, `<key> has nothing after xoxb-` /
  `xapp-`, `<n> unexpected key(s) (only bot_token and app_token are allowed)`.
  Or, for a shared file: `real path is also the credentials_file of "<name>"
  (key=<key>)`, with `(both resolve to "<path>")` when a symlink is involved.
  The shared case can't come from `config.json` validated at a start without
  a record: that check rejects two personas sharing a file (see
  [Across personas](#across-personas)). It appears at a start from the
  last-applied record, which doesn't run that check, or when a symlink changed
  after the configuration loaded. Each persona sharing the file gets this line
  and is `broken`; the other personas come up. A dry run reads no credentials
  file, so it never logs the shared case. Re-saving the shared file with
  different content shows a pending credentials change for each persona that
  shares it (the server hashes the file for this and takes no token from it),
  but that change can't bring either persona up while they still share the
  file. See [A credentials file shared by two personas](#a-credentials-file-shared-by-two-personas)
  for the fix.
- **Fix:** The operator rewrites the file in the shape above (mode 0600), then
  confirms the pending change (see
  [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials)).
  Use [Checking a credentials file's shape](#checking-a-credentials-files-shape) to
  confirm the fix without showing a token.
- **Added at runtime:** the same line, with the same fix, when a confirmed
  change adds this persona. Other personas are not affected.

### `persona-credentials-refused`

- **State:** `broken`. Logged by the connection manager, with the credentials
  file as `path`. A membership-origin refusal (Slack refusing the bot token on
  the membership inventory, or on `bots.info` at bring-up) has bounded idle
  revalidation of already applied credentials; other refusals keep the
  confirmed-change recovery below. See [Membership recovery bounds](#membership-recovery-bounds).
- **Meaning:** Slack answered and refused a token. Three checks can refuse:
  - `bot_token refused by auth.test: Slack error <code>` (at bring-up; also
    when the `bots.info` installation check that follows `auth.test` refuses
    the bot token)
  - `app_token refused by the Socket Mode open: Slack error <code>` (at
    bring-up, or when a running persona's connection is reopened)
  - `bot_token refused by a Web API call (<method>): Slack error <code>` (a
    running persona's call, such as `chat.postMessage` or the membership
    inventory's `users.conversations`, was refused)
- **Codes:** for `auth.test` and the Socket Mode open, any Slack error except
  the five transient ones listed under `persona-slack-unreachable`. The
  expected ones are `not_authed`, `invalid_auth`, `account_inactive`,
  `token_revoked`, `token_expired` and `not_allowed_token_type`. For `bots.info`
  and a Web API call, only `invalid_auth`, `token_revoked`, `account_inactive`
  and `not_authed`. Any other non-transient code there, such as
  `missing_scope` or `access_denied`, is that call's own failure and refuses
  no token: after `bots.info` at bring-up the persona comes up with its
  installation unverified, and on the membership inventory it stays up with
  reason `access` (see
  [`channel-membership-inventory-incomplete`](#channel-membership-inventory-incomplete)).
  A transient code is not a refusal either: on `bots.info` at bring-up the
  persona is `persona-slack-unreachable` and retries, as for `auth.test`, and
  on the membership inventory it is reason `transport`.
- **Fix:** Get a working token from the persona's Slack app and have the
  operator write it into the credentials file, in their own terminal, with
  `claude-slack-channel-bots credentials <persona>` (it asks for both tokens
  without echo and validates them with Slack first): for `bot_token`, the app's Bot
  User OAuth Token (re-install the app to the workspace if it was uninstalled
  or its token revoked); for `app_token`, an app-level token with the
  `connections:write` scope, with Socket Mode turned on. Then confirm the
  pending change (see
  [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials)).
  If the fix was made on Slack's side and the tokens didn't change (the app
  re-installed or re-enabled), nothing is pending: see
  [Fixed on Slack's side, same tokens](#fixed-on-slacks-side-same-tokens).
- **Added at runtime:** the same line, with the same fix, when a confirmed
  change adds this persona. Other personas are not affected.
- A refusal on a persona that was already running is covered under
  [A token was revoked while the persona was running](#a-token-was-revoked-while-the-persona-was-running).
- An Agent Folder hold closes an open refusal episode with its normal
  class/reference/credentials-path prefix and the cause
  `cleared: the persona's Slack connection was closed while its codex_home cannot be resolved`
  for Codex (`claude_config_dir` for Claude). This closes the connection
  episode; it does not repair refused credentials. See
  [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable).

### `persona-slack-unreachable`

- **State:** `retrying`. Recovers on its own; no operator action.
- **Meaning:** Slack couldn't be reached while checking a token, so the
  persona isn't treated as broken. Retried on its own timer: 5 s, doubling to
  a 300 s ceiling, with no limit on attempts. A rate-limit wait is never
  shorter than Slack asks for.
- **Cause text:** `Slack unreachable checking <bot_token|app_token> via
  <auth.test|the Socket Mode open>: ` then one of `network or request error`,
  `HTTP status <n>`, `HTTP error`, `rate limited` (with `, retry after <n> s`),
  `no answer within 10 s`, `WebSocket phase timed out after 10 s`,
  `socket closed before hello`, `no WebSocket URL returned`,
  `no bot user ID or bot ID returned`, `unrecognised failure`, or
  `Slack error <code>` for a transient code (`internal_error`, `fatal_error`,
  `service_unavailable`, `request_timeout`, `ratelimited`).
- **Error message:** when the failure carried one, the line that starts the
  episode ends with it after the cause, as `message="…"`, for example
  `network or request error message="A request error occurred: connect ECONNREFUSED …"`.
  It is redacted as on every other line that carries an error's message:
  URL-like text reads `<redacted-url>` and token-like text `<redacted-token>`,
  on one line, cut at 300 characters. The two 10 s timeouts, a socket closed
  before hello and a missing bot ID carry none, nor does the cleared line.
  Read it for the reason behind `network or request error` or
  `unrecognised failure` (DNS, a refused connection, a proxy).
- **Logged:** once when it starts, and once when it clears with the cause
  `cleared: Slack answered after being unreachable checking <key> via <check>`.
  Nothing per attempt. A hold for the persona's config directory ends it
  instead with the cause
  `cleared: the persona's Slack connection was closed while its claude_config_dir cannot be resolved`
  for Claude, or `cleared: the persona's Slack connection was closed while its codex_home cannot be resolved`
  for Codex, under the same class/reference/credentials-path prefix
  (see [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable)).
- **Recovery:** once Slack answers, the persona is launched from its retry
  (see `up after its bring-up retry` under
  [Other lines you may see](#other-lines-you-may-see)). If Slack answers
  with a refusal instead, the persona becomes `persona-credentials-refused`.
- **Fix:** None needed. If it never clears, check the host's network, DNS and
  proxy settings, and Slack's status page.
- **Added at runtime:** the same line, with the same fix, when a confirmed
  change adds this persona. Other personas are not affected.

### `persona-connection-lost`

- **State:** stays `up`. Recovers on its own.
- **Line cause:** `the Socket Mode connection closed; reopening`.
- **Meaning:** The persona's Socket Mode connection dropped without the server
  closing it. The server reopens it at once, then backs off 5 s doubling to
  300 s. Its Web API client keeps working in the meantime, and the persona's
  instance isn't touched.
- **Normal:** Slack refreshes Socket Mode connections routinely, every few
  hours. An occasional `persona-connection-lost` line followed within seconds
  by `persona-connection-restored` is expected and needs no action.
- **Flapping:** lost and restored lines that keep repeating, minutes apart or
  closer, are not Slack's routine refresh. The connection between the host and
  Slack is unstable (a proxy, firewall or NAT closing idle or long-lived
  connections, or a flaky network). The persona stays `up` and each reopen
  succeeds, but it hears nothing from Slack during each gap, so messages may
  arrive late or be missed. Check the host's network and proxy path to Slack.
- **Worth a look:** a lost line with no restored line for a long time (a
  network outage: the reopen keeps retrying, logging nothing more), or a lost
  line followed by `persona-credentials-refused` (see
  [A token was revoked while the persona was running](#a-token-was-revoked-while-the-persona-was-running)).
- **Other ends:** a lost line closed by one with the cause
  `cleared: the persona's Slack connection was closed while its claude_config_dir cannot be resolved`
  for Claude, or `cleared: the persona's Slack connection was closed while its codex_home cannot be resolved`
  for Codex, under the same class/reference/credentials-path prefix,
  means the persona was held for its Agent Folder; see
  [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable). A
  persona removed by a confirmed change, or a server shutdown, closes the
  connection with no further line, so a lost line then has no end.
- **Library reason:** shortly before the lost line there may be a
  `[slack] persona Socket Mode: personas[<i>] "<name>" (key=<key>): …` line
  from the Slack library, giving its reason:
  `A ping wasn't received from the server before the timeout of <n>ms!` (Slack
  sent no ping in time) or
  `A pong wasn't received from the server before the timeout of <n>ms!` (Slack
  didn't answer the client's pings). Either way the connection was judged dead,
  closed, and is reopened as above. `Failed to send ping to Slack` means the
  client couldn't send its ping (the error detail is not logged). An occasional
  one is harmless; frequent ones point at the network path to Slack or at
  Slack itself. The library's other output is deliberately not logged, since
  it can hold the connection's URL and ticket; the server logs connection
  failures itself.

### `persona-connection-restored`

- **State:** `up`.
- **Line cause:** `the Socket Mode connection is open again`.
- **Meaning:** A lost connection reopened. Closes a `persona-connection-lost`
  line. No action.

### `persona-directory-missing`

- **State:** `retrying`. Recovers on its own once the directory exists; no
  restart and no confirmation.
- **Cause text:** `working directory does not exist`.
- **Meaning:** At bring-up the persona's `working_directory` didn't exist. No
  Slack connection is opened for it. The directory is re-checked on the same
  schedule as Slack retries (5 s doubling to 300 s, no limit), outside the
  restart counter and cap, so waiting doesn't use up restarts.
- **Logged:** once when it starts. Failed re-checks log nothing, even if the
  class changes to `persona-directory-unusable`. Once the directory is usable,
  one line with the same class and the cause
  `cleared: working directory is usable again; continuing the bring-up`, then
  Slack validation and the launch.
- **Fix:** Create the directory (readable and searchable by the server's user).
  Or correct `working_directory` in `config.json` and confirm the edit: the
  persona is torn down and brought up fresh in the new directory, with no
  restart (see [Confirming a pending change](#confirming-a-pending-change)); a plain restart without the confirmation doesn't apply it.
- **Added at runtime:** the same line when a confirmed change adds this
  persona; it comes up on its own once the directory is usable. Other
  personas are not affected.
- If the persona also has a credentials cause, the cleared line ends
  `the persona stays broken until its credentials file is fixed and the change confirmed`
  instead. See [Both causes at once](#both-causes-at-once).

### `persona-directory-unusable`

- **State:** `retrying`. Same retry and logging as `persona-directory-missing`.
- **Cause text:** `working directory is not a directory`,
  `working directory is not readable (<errno>)`,
  `working directory is not searchable (<errno>)`,
  `working directory cannot be inspected (<errno>)`, or
  `real path is also the working_directory of "<name>" (key=<key>)`, with
  `(both resolve to "<path>")` when a symlink is involved.
- **Shared directory:** `config.json` validated at a start without a record
  rejects two personas sharing a directory (see [Across personas](#across-personas)).
  A start from the last-applied record doesn't run that check, so there (or
  after a symlink changed) each persona sharing the directory gets this line
  and keeps retrying; the other personas come up.
- **Fix:** Make the path a directory the server's user can read and search
  (`chmod u+rx`), or point the persona at its own directory (by changing the
  symlink, or by changing `working_directory` in `config.json` and confirming
  the edit, which tears the persona down and brings it up fresh with no
  restart, see [Confirming a pending change](#confirming-a-pending-change)). A fixed path comes up on the next re-check, within 300 s.
- **Added at runtime:** the same line when a confirmed change adds this
  persona; it comes up on its own once the directory is usable. Other
  personas are not affected.

### `persona-config-dir-unresolvable`

- **State:** `retrying`. Recovers on its own once the directory resolves; no
  restart and no confirmation.
- **Lines:**

  ```text
  [slack] persona-config-dir-unresolvable: personas[<i>] "<name>" (key=<key>) path="<dir>": claude_config_dir cannot be resolved to a real path (<reason>); its Slack connection is closed and its launch waits until it resolves
  [slack] persona-config-dir-unresolvable: personas[<i>] "<name>" (key=<key>) path="<expanded absolute Agent Folder>": codex_home cannot be resolved to a real path (<reason>); its Slack connection is closed and its launch waits until it resolves
  ```

  Name and path use JSON quoting. For a symlink that points to nothing, `(<reason>)` reads
  `(ENOENT: a symlink on its path points to nothing)`. `<dir>` is the
  persona's selected Agent Folder as an absolute path: Claude's own
  `claude_config_dir`, else the top-level one, else the launch home's `.claude`;
  Codex's own `codex_home`, else the launch home's `.codex`, with no inheritance.
  `<reason>` is a safe error code, such as
  `EIO`, `ENOTCONN`, `ESTALE`, `EACCES`, `ELOOP` or `ENOTDIR`, or `unknown`.
- **Meaning:** The persona's Agent Folder, which holds its login,
  settings and conversation history, can't be resolved to a real path.
  Usually it is a symlink onto a drive that isn't mounted, or a network or
  removable mount that dropped. The server checks it right before the
  persona connects to Slack (at a start, when a confirmed change adds or
  brings up the persona, and when a working-directory retry reaches Slack),
  and again at each launch (a restart, a retry, or the next launch after a
  confirmed Agent Folder change). For a persona a pending change
  adds, the preview already lists the same cause under `is added but cannot
  come up`, and for a pending change of its selected folder it warns `but at that launch it
  cannot come up` (see [Pending changes](#pending-changes)).
- **What the server does:**
  - The persona is not up and has no Slack connection: found before it
    connects, it never connects; found at a later launch, its Slack
    connection is closed. It receives no new Slack events; `/interject`
    still stores messages for it, its MCP session is dropped if it had one, and its
    permission prompts wait (see
    [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running)).
  - Its instance, agent-director row, Conversation and stored work are kept:
    no AD mutation, kill, delete or fresh spawn to bypass the hold.
  - Its notices are held, up to 20 (the oldest is dropped past that), and
    posted once it is up again.
  - The directory is re-checked on the persona's own timer, 5 s doubling to
    300 s with no limit, outside the restart counter and cap.
  - The start's transcript check skips the persona, so there is no
    lost-history notice for it.
  - A confirmed change to its credentials file content is taken while it is
    held: no connection opens, and it connects with the new content once
    the directory resolves.
- **Runtime lines:** logged once when it starts; failed re-checks log nothing. If a
  launch found it while the persona's Slack connection still had an open
  [`persona-connection-lost`](#persona-connection-lost),
  [`persona-slack-unreachable`](#persona-slack-unreachable) or
  [`persona-credentials-refused`](#persona-credentials-refused) line, that
  line is closed right after by one of the same class with the cause
  `cleared: the persona's Slack connection was closed while its claude_config_dir cannot be resolved`.
  For Codex the cause is
  `cleared: the persona's Slack connection was closed while its codex_home cannot be resolved`.
  This is an existing Slack/credentials episode's clear line with its normal
  class/reference/credentials-path prefix, not a new standalone diagnostic.
  The persona's return then connects afresh, so no restored line follows.
  A launch queued for the persona just before it was held does nothing when
  its turn comes; the return launches it instead. Once the
  path resolves, one line with the same class and the cause
  `cleared: claude_config_dir resolves to a real path again; continuing the bring-up`,
  then Slack validation and connection with its current credentials, then
  `[slack] persona "<name>" (key=<key>): up after its claude_config_dir resolved — launching`.
  For Codex the corresponding clear causes are
  `cleared: codex_home resolves to a real path again; continuing the bring-up`
  and `cleared: codex_home resolves to a real path again; the persona stays broken until its credentials file is fixed and the change confirmed`.
  Both use the original `persona-config-dir-unresolvable` indexed
  reference/path prefix. An episode's clear/close line keeps the setting key
  that opened it across a confirmed Agent switch; later checks use the
  currently applied Agent Folder.
  Recovery uses the ordinary resume/recovery rules for its retained row. If Slack is unreachable at that
  point, the persona becomes `persona-slack-unreachable` and launches once
  Slack answers. A persona Slack had refused when the hold started gets the
  cleared cause ending
  `the persona stays broken until its credentials file is fixed and the change confirmed`
  instead (see
  [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials)).
- **Fix:** Have the operator remount the drive, repair the selected path or symlink,
  correct its permissions, or confirm a corrected folder setting. Never delete
  history or substitute the lexical path for the strict real-path check. Once the
  same path resolves again, the next re-check, within 300 s, continues normal
  recovery with no confirmation and no restart. Reconnection and resume remain
  conditional on credentials, Slack and the retained session; resolving a path
  does not guarantee readable history. A setting correction needs review and
  confirmation. To
  check the path read only (these show the path, not the directory's
  contents):

  ```sh
  ls -ld "<dir>"; realpath -e "<dir>"
  ```

- **Not this error:** missing descendants beneath an ancestor that
  resolves. This check does not create an account folder or authenticate it.
  A dropped mount that leaves an empty mount point looks
  the same, so it doesn't log this line: remount it before the persona next
  launches.
- **Related lines:** the Codex examples below name `codex_home`; Claude has
  the identical sentences with `claude_config_dir`. `<safe error>` keeps the
  usual safe type/code and redacted message, never raw error properties.
  These are log lines, with no new class, startup-error entry or Slack notice.

  | Line | Meaning and cause | Fix |
  |---|---|---|
  | `[slack] persona "<name>" (key=<key>): up after its codex_home resolved — launching` | The hold cleared and Slack validation/connection succeeded; one recovery launch follows. | Nothing; ordinary recovery decides whether its Conversation can resume. |
  | `[slack] persona "<name>" (key=<key>): up after its codex_home resolved but no longer applied — not launching` | The persona stopped being applied before the queued launch ran. | Nothing if the confirmed removal was intended. |
  | `[slack] persona "<name>" (key=<key>): launch after its codex_home resolved failed: <safe error>` | Recovery reached the launch, which failed. | Follow the accompanying launch diagnostic; report a persistent internal failure. |
  | `[slack] persona "<name>" (key=<key>): closing its Slack connection for its codex_home failed: <safe error>` | An internal failure while closing the held persona's connection. | Report it with the surrounding lines; keep the hold and stored work. |
  | `[slack] persona "<name>" (key=<key>): codex_home retry failed: <safe error>` | An internal failure interrupted the folder retry. | Report it with the surrounding lines; use the folder repair above for an unresolved path. |
  | `[slack] persona "<name>" (key=<key>): no longer applied — its codex_home retry stops` | A confirmed removal ended this persona's retry. | Nothing if intended; no recovery launch follows. |
  | `[slack] spawnForPersona: holding "<name>" (key=<key>) for its codex_home failed: <safe error>` | The internal hold handler failed. The launch remains deferred. | Report it with the primary folder diagnostic; repair the folder as above. |
  | `[slack] spawnForPersona: "<name>" (key=<key>) codex_home could not be resolved during the launch — keeping its row; not launching` | Resolution changed during launch; no launch or row replacement follows. | Repair the folder as above and let the next check decide again. |
  | `[slack] killSession (restart adapter): persona=<key> codex_home cannot be resolved to a real path — not killing; its row is kept` | The compatibility restart adapter found the hold before any kill. | Repair the folder as above; do not kill merely to bypass it. |
  | `[slack] jsonl-persistence-check: "<name>" (key=<key>) codex_home="<folder>" cannot be resolved to a real path (<code>) — transcript not checked this pass` | The selected folder cannot resolve, so this pass skips its transcript check and makes no AD row read. | Repair the folder as above. The skip proves neither history loss nor availability. |

  A resolved-folder transcript pass reports only agent-director's
  `transcript_status`, `jsonl_path` and `prior_sessions` references. The
  `rotated` warning still means resume may be unavailable and prior-file
  readability is unverified. No native-storage search, deletion or transcript
  path recomputation follows; neither a reported path nor recovery guarantees
  persistence or resume. See also the [pending-row](#other-lines-you-may-see)
  and [latch re-check](#a-persona-posts-a-held-tmux-session-conflict-notice) lines.

### `channel-membership-unresolved`

- **Line:** `[slack] channel-membership-unresolved persona=<key> channel=<id>: <cause>. <action>`,
  without ` channel=<id>` when no single channel applies. `<action>` is
  `Authenticated reconciliation is required; elapsed time is not membership evidence.`,
  or for `shared-state-unreadable`
  `Restore readable, writable shared state; finite Slack retries cannot guarantee recovery of unsaved events.`,
  or for `history-unresolved`
  `Current inventory cannot establish this conflicting history; retain the hold for reviewed state recovery.`

The named persona/channel lacks trustworthy current membership. The causes are
`installation-unverified`, `current-membership-missing`, `eligibility-missing`,
`event-order-conflict`, `shared-state-unreadable` and `history-unresolved`.
`installation-unverified`
requires a verified installation of the current authenticated app (see its
[inventory reason](#channel-membership-inventory-incomplete)); `current-membership-missing` requires
responsive inventory after startup, a gap or a live observation. A received
join/leave is authenticated history, not current presence or absence by itself.
`eligibility-missing` needs valid channel type and sharing metadata;
`event-order-conflict` needs reconciliation beyond the conflicting observations.
`shared-state-unreadable` requires readable shared state before recovery. Once
a persona's scan has ended, the same missing evidence is also posted to its
destination as a
[*Channel membership evidence unresolved*](#membership-evidence-unresolved)
report.

`history-unresolved` means current inventory cannot establish historical order:
contradictory event IDs, ambiguous old history, or a missed absence crossing a
newer explicit choice. The hold preserves the original uncertainty and choice
across retry/restart; later absent or present scans and live events cannot
invent a leave, default or order. Retain it for reviewed state recovery; there
is no operator clear action here and no instruction to edit durable state.

Read [membership readiness](#membership-setup-record-and-readback) and the
inventory cause. Unaffected current positives and already accepted queues can
progress. Listing a channel, receiving a message, posting or waiting supplies
no missing authority. Dry run starts no membership clients/probes/retries and
grants no fresh channel-assignment authority.

### `channel-membership-storage-failed`

- **Line:** `[slack] channel-membership-storage-failed persona=<key> channel=<id>: event-not-durable. Restore readable, writable shared state; finite Slack retries cannot guarantee recovery of unsaved events.`

`event-not-durable` means the named channel's event or retained history obligation
could not be saved. Restore readable, writable shared state and free disk space;
read readiness again after the idle retry. A live event is acknowledged only
after its effect or all required recovery evidence is durable; if neither write
succeeds it stays unacknowledged. An in-run hold cannot guarantee crash recovery
of evidence that was never written. Accepted work remains queued.

### `channel-membership-inventory-incomplete`

- **Line:** `[slack] channel-membership-inventory-incomplete persona=<key>: pages=<n> positives=<n> reason=<reason> slack_error=<code> deadline_at=<ms> next_attempt_at=<ms> retry_after_seconds=<s>. Restore the named access or storage evidence; background retries continue. Accepted work remains queued.`
  `slack_error`, `deadline_at`, `next_attempt_at` and `retry_after_seconds`
  appear only when known.

The persona's current inventory is unverified, scanning or incomplete, never
an empty complete inventory. Read `pages`, `positives`, `reason`, optional
`slack_error`, `deadline_at`, `next_attempt_at` and `retry_after_seconds`; the
readback uses `problem`, `slackError`, `deadline`, `nextAttemptAt` and
`retryAfterSeconds`. Times ending in `At` and `deadline` are epoch milliseconds;
Retry-After is seconds.

A scan needs a verified installation first. `auth.test` identifies the bot;
when it gives no app ID, `bots.info` supplies it, which needs the `users:read`
bot scope.

The scan then reads `users.conversations` for public and private channels
(`channels:read` and `groups:read`) on the persona's current connection. Add
a missing scope with
[Update and reinstall an existing app](../setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app).
A complete inventory still verifies no subscriptions or reinstall (see
[membership readiness](#membership-setup-record-and-readback)).

A reason classifies the last failure, not the call that failed: an inventory
read, a retry's revalidation of the persona, or the refusal that broke it all
use the same reasons. Read it with the persona's own class lines since its
latest `persona-start` line (see [Triage](#triage)).

| Reason | Missing evidence and action |
|---|---|
| `none` | No classified failure yet; read `inventory.state` for unverified/scanning progress. |
| `deadline`, `transport`, `malformed-page` | No complete responsive pagination; `transport` includes Slack's transient errors and rate limits. Restore Slack/network service and let the bounded retry run. A short or empty page with a cursor is not completion. |
| `access` | A non-transient Slack refusal outside the four authentication codes, for example `missing_scope` or `access_denied`. On a persona that is up with a verified installation, `users.conversations` refused: restore the app's `channels:read`/`groups:read` scopes or workspace access through the linked update and reinstall, and the bounded retry reads the pages again on the same connection without revalidating it. On a persona that is broken, or whose installation is unverified, Slack refused its credentials check (`auth.test` or the Socket Mode open) instead: read `slack_error` and follow [`persona-credentials-refused`](#persona-credentials-refused). Record setup separately. |
| `installation-unverified` | The persona's current app installation is unverified. A socket reopen in flight is not this reason; its cancelled revalidation is `superseded`. For a persona that is up with no credentials line, `auth.test` accepted the bot token but `bots.info` was refused with a non-transient, non-authentication code, usually for a missing `users:read`, or described another bot. It stays up on its `auth.test` identity: DMs and already accepted queued work continue, while a channel message or mention whose membership is unresolved, and join and leave events, stay held and unacknowledged, and bot channel choices are not applied. An unverified installation grants no membership. Add `users:read` through the linked update and reinstall; each retry checks the installation again with the held credentials. |
| `authentication` | Slack refused a token (`invalid_auth`, `token_revoked`, `account_inactive` or `not_authed`): the bot token or the Socket Mode app token. The reason does not say which; use the key and check named on the credentials line when one is present. If the persona is broken, follow [`persona-credentials-refused`](#persona-credentials-refused): only a break on `users.conversations`, or on `bots.info` at bring-up, is also revalidated on its held credentials within [Membership recovery bounds](#membership-recovery-bounds); a refusal from posting or any other call recovers only through a confirmed change. If the persona is still up, a retry's revalidation was refused and the persona keeps its current connection; fix the token as that entry says. Invalid/revoked credentials stay held while validation fails. |
| `storage` | Restore shared-state readability/writability; no incomplete negative batch may remove choices. |
| `superseded`, `current-membership-missing` | The observation is obsolete or current evidence was invalidated, including a revalidation cancelled by the persona's own socket reopen (`superseded`); wait for the replacement reconciliation. A cancelled revalidation stays log-only and uses the normal retry. |
| `eligibility-missing`, `event-order-conflict`, `history-unresolved` | Follow [`channel-membership-unresolved`](#channel-membership-unresolved); current scans cannot solve unprovable history. |

Independent valid positive channels can progress before completion. A failed,
partial or expired scan cannot prove absence. Complete catch-up can establish
a still-visible leave, but a leave/rejoin wholly during downtime without
authoritative absence cannot be reconstructed, so that channel keeps its
value. Both outcomes apply to the first start after an upgrade too (see
[Upgrading from 0.18.x](../../docs/migration.md#upgrading-from-018x)).
Repeated absence cannot erase
a freshly reviewed future preference; a never-joined preference is not a leave.

### `channel-membership-inventory-complete`

- **Line:** `[slack] channel-membership-inventory-complete persona=<key>: pages=<n> positives=<n> reason=none. Inventory evidence is current; subscription/reinstall verification is separate.`

All available pages and the final shared-state write completed for the current
authenticated persona. No repair is needed for that inventory. Read setup
separately: completion does not verify subscriptions or reinstall completion.
A gap, identity change or new unresolved observation invalidates current
completeness; saved historical evidence alone does not restore it.

### `channel-membership-deadline`

- **Line:** none of its own. It shows as `reason=deadline` on the
  [`channel-membership-inventory-incomplete`](#channel-membership-inventory-incomplete)
  line.

A membership request, credential validation/open, or whole reconciliation
attempt expired. Inventory reports `reason=deadline`; this typed timeout code
is not a separate claim that a leave or repair occurred. Follow the next retry
in readiness and [Membership recovery bounds](#membership-recovery-bounds).
Expiry never authorizes discarding held history or accepted work.

### Membership recovery bounds

Membership requests have a **10000 ms end-to-end deadline**
(`MEMBERSHIP_REQUEST_TIMEOUT_MS`), covering queued
HTTP work; the membership client disables SDK retries, so SDK retry time cannot
extend it. Composite credential validation/socket open is bounded at **20000 ms**
(`MEMBERSHIP_VALIDATION_TIMEOUT_MS`),
and a whole reconciliation attempt at **120000 ms** (`MEMBERSHIP_ATTEMPT_TIMEOUT_MS`).
Inventory requests use
**200 channels per page** (`MEMBERSHIP_PAGE_LIMIT`) and follow every cursor,
including after empty pages.

Idle retries start with **5000 ms** (`MEMBERSHIP_RETRY_MIN_MS`), doubling
through 10000, 20000 and 40000
to a local ceiling of **60000 ms** (`MEMBERSHIP_RETRY_MAX_MS`). A longer Slack
`Retry-After` controls the
actual next start. Long waits are rearmed in chunks no larger than
**2147483647 ms** (`MEMBERSHIP_TIMER_MAX_MS`), never shortened into an early retry.

With responsive Slack and persistence after repair, recovery takes at most the
remaining in-flight deadline + next permitted retry wait (including Retry-After)
+ successful available-page scan/persistence work. For example, with 30000 ms
remaining, a 90-second Retry-After, validation/open taking at most 20000 ms and
two pages taking at most 10000 ms each, that is **160000 ms plus persistence**,
provided the successful attempt completes within its 120000 ms bound. This is
a conditional calculation, not a fixed total independent of pages/rate limits.

Membership repair runs while idle without a new message, reconnect request or
restart. Which repair applies depends on the persona's state and the call that
failed, not on the inventory reason alone.

When `users.conversations` refuses a persona that is up with a verified
installation, for any reason but authentication, the persona stays up. The
next permitted attempt reads the pages again on the same connection, without
revalidating it.

A persona that is up with an unverified installation, or broken by a
membership-origin refusal (Slack refusing its bot token on
`users.conversations`, or on `bots.info` at bring-up), is revalidated at each
attempt. The existing credential/client owner checks the already applied
credentials, the current authenticated installation and all persona admission
checks; pending credential edits are not adopted, and a failed check leaves the
persona as it was.

A persona broken by any other refusal, such as a posting call's, is not
revalidated: its scans report that refusal's reason, and it keeps the
confirmed-change recovery. This is not automatic recovery for every broken
persona.

Shutdown, the persona's teardown and a new persona incarnation cancel the
running attempt and its pending retry. A connection change cancels a running
inventory and schedules nothing itself while the connection reconnects; once
it is up or failed, a fresh attempt runs no sooner than
`MEMBERSHIP_RETRY_MIN_MS` after the cancel. A newer observation during the inventory cancels it and
schedules a fresh attempt no sooner than `MEMBERSHIP_RETRY_MIN_MS` later. A
cancelled or superseded result changes nothing. Elapsed time grants no membership.

### `channel-membership-setup-unknown`

- **Line:** `[slack] channel-membership-setup-unknown persona=<key>: missing=<subscriptions|none> unknown=<subscriptions|none> reinstall=<complete|incomplete|unknown> reason=<reason>. Check both required subscriptions and reinstall completion for the authenticated app; record the result through the local /membership-readiness operator interface.`
  ` reason=<reason>` appears only when a reason is known.
  `channel-membership-subscriptions-missing` and
  `channel-membership-reinstall-incomplete` use the same form and action;
  `channel-membership-setup-verified` ends
  `Manual evidence covers this installation; current inventory is reported separately.`

The persona has no complete manual evidence for its current installation.
`installation-unverified`, `shared-state-unreadable`, `manual-evidence-missing`
and `manual-evidence-incomplete` identify what is unavailable. Unknown does not
mean missing subscriptions. Read the current installation, restore any named
state/authentication problem, then [inspect and record setup](#membership-setup-record-and-readback).
Setup uncertainty does not invalidate independently trustworthy current positives.

### `channel-membership-subscriptions-missing`

- **Line:** `[slack] channel-membership-subscriptions-missing persona=<key>: missing=<subscriptions> unknown=<subscriptions|none> reinstall=<complete|incomplete|unknown>. Check both required subscriptions and reinstall completion for the authenticated app; record the result through the local /membership-readiness operator interface.`

Manual evidence says one or both required subscriptions are missing from this
persona's current app. Add the named `member_joined_channel` or `channel_left`
subscription and finish the required reinstall, then record and read back the
result. Check `reinstall` too: it can remain `incomplete` even when missing
subscriptions is the primary setup state. Inventory completion cannot repair it.

### `channel-membership-reinstall-incomplete`

- **Line:** `[slack] channel-membership-reinstall-incomplete persona=<key>: missing=none unknown=<subscriptions|none> reinstall=incomplete. Check both required subscriptions and reinstall completion for the authenticated app; record the result through the local /membership-readiness operator interface.`

The current app's manual record says reinstall is incomplete. Finish that app's
installation in Slack, then record the observed result and read it back. Neither
a successful scan nor a received event completes this setup evidence.

### `channel-membership-setup-verified`

- **Line:** `[slack] channel-membership-setup-verified persona=<key>: missing=none unknown=none reinstall=complete. Manual evidence covers this installation; current inventory is reported separately.`

The current authenticated installation has both subscriptions manually verified
and reinstall recorded complete. No redundant reinstall is needed on ordinary
restart. This says nothing about inventory completeness; check its separate
state. An old installation's record cannot verify a replacement app.

### `channel-membership-setup-recorded`

- **Line:** `[slack] channel-membership-setup-recorded persona=<key>: saved manual evidence for the authenticated current installation; inventory and saved choices are unchanged.`

Manual setup evidence was saved for the current authenticated installation.
Read back `setup.state`, both subscription values and `reinstall`: a saved
record can describe a deficiency or unknown state. Inventory and saved choices
are unchanged; this line alone does not mean setup is verified.

### Membership setup record and readback

Use local **POST `/membership-readiness`** on the running server. No CLI
subcommand, bot tool or new runtime credential is needed. Run the commands on
the server host, using its loopback listener; the actual peer address is
checked, and forwarded headers cannot make a remote request local. If `bind`
provides no loopback listener, resolve that listener configuration first.

1. Check that `server.port` belongs to the running PID, then read the persona
   (replace `ops_bot` with its applied key or name). Stop if any check fails:

   ```sh
   STATE_DIR="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
   CSCB_PID=$(cat "$STATE_DIR/server.pid") && kill -0 "$CSCB_PID" &&
   CSCB_PORT=$(jq -er --argjson pid "$CSCB_PID" 'select(.pid == $pid) | .port | select(type == "number" and floor == . and . >= 1 and . <= 65535)' "$STATE_DIR/server.port") &&
   curl --fail-with-body --silent --show-error "http://127.0.0.1:$CSCB_PORT/membership-readiness" \
     -H 'Content-Type: application/json' --data '{"action":"read","persona":"ops_bot"}' | jq .
   ```

2. Read `view.setup.installation`: `teamId`, `appId`, `botUserId`, `botId`.
   If it is absent, resolve `setup.reason` before recording. Inspect that exact
   app/workspace in Slack: both `member_joined_channel` and `channel_left` under
   Event Subscriptions, `channels:read`/`groups:read` bot scopes, and reinstall
   completion. New manifest installs include these; existing apps need missing
   subscriptions/scopes added and their one-time reinstall completed. Ordinary
   CSCB startup does not inspect or change Slack installation settings.
3. Record only what was checked. Replace the four ID placeholders below with
   the readback IDs. Each subscription accepts `verified`, `missing` or
   `unknown`; `reinstall` accepts `complete`, `incomplete` or `unknown`. Change
   the example values to record known deficiencies or uninspectable setup:

   ```sh
   curl --fail-with-body --silent --show-error "http://127.0.0.1:$CSCB_PORT/membership-readiness" \
     -H 'Content-Type: application/json' --data '{"action":"record","persona":"ops_bot","installation":{"teamId":"<team ID>","appId":"<app ID>","botUserId":"<bot user ID>","botId":"<bot ID>"},"subscriptions":{"member_joined_channel":"verified","channel_left":"verified"},"reinstall":"complete"}' | jq .
   ```

4. A successful write returns `kind: "recorded"`, `revision` and `view`.
   Repeat the read request: its response is `{ok:true,persona,view}`. Keep
   `view.inventory.state` (`unverified`, `scanning`, `incomplete`, `complete`)
   separate from `view.setup.state` (`verified`, `missing-subscriptions`,
   `incomplete-reinstall`, `unknown`). Setup also exposes `missingSubscriptions`,
   `unknownSubscriptions`, `reinstall` and, when present, `record` with the
   submitted evidence, `recordedAt` and `order`.

HTTP 400 means invalid input; 404 means no such applied persona; 409 means
unverified/mismatched installation or a superseded write; 503 means storage
failed. Read again after resolving the cause; never edit durable authority by
hand. Records survive restart for the same installation but cannot be borrowed
by another. Scans, silence, a single event and elapsed time verify neither
subscriptions nor reinstall. Dry run supplies no production installation
identity or record-write authority. Tokens stay in the existing terminal
credentials workflow, never these requests or chat.

### `unclaimed-channel`

- **State:** the persona is `up`; this is about a message, not the persona.
- **Two forms.** The line has one form per channel mode, the mode in force
  when the message arrived. Either way it is logged by the persona whose app
  received the message, one event logs at most one drop line, and the line
  has no `path` part.

**Strict mode** (`channel_mode` absent or `"strict"`):

- **Line:** `[slack] unclaimed-channel: personas[<i>] "<name>" (key=<key>): message in channel <id> not delivered: no applied persona lists this channel`
- **Meaning:** In strict mode, the persona's Slack app is a member of a
  channel that no persona lists in `channels`, so the message reached no one.
  Logged by each persona whose app received it. A channel that another
  applied persona lists logs nothing: that persona receives the message. An
  @mention of the persona in a group DM logs this line too (see **Group DMs**
  under [`persona-dm-dropped`](#persona-dm-dropped)).
- **Fix:** one of:
  - Add the channel to the right persona's `channels` in `config.json`. The
    edit becomes pending (see [Pending changes](#pending-changes)); once
    confirmed (see [Confirming a pending change](#confirming-a-pending-change))
    it applies in place, with no restart, and the persona keeps its instance
    and conversation.
  - In open mode too, explicitly assign a non-off shared channel choice in `config.json` and confirm it. Selecting open mode alone does not create a choice. Only public or private channels that are not externally shared can be served in open mode. A newly verified join without a choice creates `mentions`; an existing `off` choice stays off. Listening requires current eligible membership.
  - Remove the app from the channel.

  These channel choices are never for a group DM: a group DM is never served in either mode. If the ID is a group DM (someone @mentioned the persona in
  a multi-person DM), the line is expected: do not add that ID to any
  persona's `channels`, because that would deliver group-DM mentions to it.

**Open mode** (`channel_mode` is `"open"`):

- **Line:** `[slack] unclaimed-channel: personas[<i>] "<name>" (key=<key>): message in channel <id> not delivered in open mode: <reason>; to serve this channel, use strict mode with the channel listed`
- **Meaning:** In open mode, a `message` event the persona's app received
  was refused by the open path, so it reached no one. One line per
  refused `message` event, logged by the persona that received it, and no
  `persona-open-channel` line for it. An `app_mention` never logs this
  line in open mode: the `message` event carrying the same mention
  decides. For every reason but `the channel ID is malformed`, serving
  such a channel requires strict mode, a non-off saved choice and current
  verified membership; a group DM remains excluded. Open-discovered Slack
  Connect membership may already have `mentions` saved and become eligible
  on switching to strict without a new listing. Review the
  [preview and off-first warning](../../docs/channel-modes.md#turning-open-mode-on-or-off).
  Neither mode serves a malformed channel ID.
- **Reasons and fixes:** the conditions are checked in this order, and the
  first that fails is the reason:

  | `<reason>` | Meaning | Fix |
  |---|---|---|
  | `the conversation is not a public or private channel` | The event's `channel_type` is neither `channel` (public) nor `group` (private), or it is missing. A DM and a group DM never reach this check (see [`persona-dm-dropped`](#persona-dm-dropped)). | None in open mode. Serve it in strict mode, with the channel listed, or remove the app from the conversation. |
  | `the channel ID is malformed` | The channel ID isn't a `C…` or `G…` ID of capital letters and digits. | None: `config.json` can't list such an ID either, so neither mode serves it. If the line repeats, report it as a bug, with the line. |
  | `the event envelope carries no is_ext_shared_channel flag` | Slack's event envelope didn't say whether the channel is externally shared, so the server can't tell and doesn't serve it. | None in open mode. Strict mode requires a non-off saved choice and current verified membership; review the [switch warning](../../docs/channel-modes.md#turning-open-mode-on-or-off). |
  | `the event envelope's is_ext_shared_channel flag is not a boolean` | The envelope's flag is neither `true` nor `false`, so the server can't tell and doesn't serve it. | None in open mode. Strict mode requires a non-off saved choice and current verified membership; review the [switch warning](../../docs/channel-modes.md#turning-open-mode-on-or-off). |
  | `the channel is externally shared` | Slack marks the channel as externally shared (Slack Connect). Open mode never serves it. | Serve it only in strict mode, at a non-off saved choice, with current verified membership, or remove the app. Open discovery may already have saved `mentions`; review the [preview and off-first warning](../../docs/channel-modes.md#turning-open-mode-on-or-off) before switching. |

  Serving a channel in strict mode means turning open mode off for
  every persona (see
  [Channel modes](../../docs/channel-modes.md#channel-modes)); there is no per-channel
  exception.

### `persona-dm-dropped`

- **State:** the persona is `up`; this is about a message.
- **Line:** `[slack] persona-dm-dropped: personas[<i>] "<name>" (key=<key>): direct message in conversation <id> ts=<ts> dropped: dm.enabled is off for this persona`
- **Meaning:** Someone sent a direct message to the persona's Slack app while
  that persona's `dm.enabled` is off, so the message was not delivered. The
  line names the persona, the DM conversation, the message ts and
  `dm.enabled`, never the message text.
- **Fix:** Set `dm.enabled` to `true` for that persona in `config.json`. The
  edit becomes pending (see [Pending changes](#pending-changes)); once
  confirmed (see [Confirming a pending change](#confirming-a-pending-change))
  it applies in place, with no restart, and the persona keeps its instance and
  conversation. DMs sent before that aren't delivered later. Leaving it off
  is valid when the persona should ignore DMs; the line is then expected.
- **Group DMs:** a group DM (a direct message with more than one person) is
  never delivered, in either channel mode, and never logs
  `persona-dm-dropped`, whatever `dm.enabled` says. This is by design, not a
  fault; turning `dm.enabled` on, or turning open mode on, does not
  change it. What it logs:
  - a group-DM message that Slack marks with `channel_type` `mpim` logs the
    plain `[slack] persona "<name>" (key=<key>) dropped message from
    channel=<id> …: group-dm` line, in both modes;
  - an @mention of the persona in a group DM arrives as an `app_mention`
    event without `channel_type`. In strict mode it logs
    [`unclaimed-channel`](#unclaimed-channel). In open mode it logs no
    line of its own, only the server's
    `[slack] RAW app_mention event persona=<key>: …` intake line.

### `persona-open-channel`

- **State:** the persona is `up`; this is an audit line, not a failure.
- **Line:** `[slack] persona-open-channel: personas[<i>] "<name>" (key=<key>): hears <public|private> channel <id> in open mode, at channel delivery <off|mentions|all|thread_hybrid>`
- **Meaning:** The persona hears that channel in open mode. The line:
  - is logged only in open mode (`channel_mode` is `"open"`),
    never in strict mode;
  - is logged once per persona life and channel, on the first event from
    that channel that takes the persona's open path (a `message` event
    in a public or private channel that isn't externally shared), whether
    the message is delivered or not, and in addition to any drop line for
    that event. A message that doesn't mention the persona, or one queued
    because the persona has no live session, logs it too;
  - is logged by each persona for each channel: two personas in one channel
    log a line each, and one persona logs a line per channel;
  - is logged again for a persona torn down and brought back, and afresh
    after every server start. A confirmed change to `channel_mode`
    doesn't reset it;
  - goes only to `server.log`, and carries no message text, user ID or
    token.

  Hearing this event alone proves no current membership and grants no tool authority; check
  [membership readiness](#membership-setup-record-and-readback) for holds.
  The delivery shown is the one in force at that first event; a later
  change to it logs no second line of this class (a change made with
  `set_channel_delivery` logs a
  [`persona-channel-delivery-set`](#persona-channel-delivery-set) line).
- **Log rotation:** because the line is logged once per persona life and
  channel, log rotation can discard a channel's only audit line on a
  long-running server (see [The server log](#the-server-log)). After a
  restart, the first open-path event from each channel logs it again.
- **Cause:** The persona's Slack app is a member of that public or private
  channel, the channel isn’t externally shared, and `channel_mode` is `"open"`. The audit records hearing an event; listening still follows the shared applied choice.
- **Fix:** None when the persona is expected to hear the channel. To stop the
  persona hearing it, remove its app from the channel in Slack. To change the
  delivery shown, ask the persona in that channel: its agent calls
  `set_channel_delivery`, which logs a
  [`persona-channel-delivery-set`](#persona-channel-delivery-set) line. A newly verified join without a choice uses `mentions` in open mode; duplicate joins preserve explicit choices, including `off`. Without such a join or an assignment, delivery is `off`; an unreadable authority has no fallback choice (see [The last-applied record can't be read or is invalid](#the-last-applied-record-cant-be-read-or-is-invalid)). A persona
  that hears a channel but doesn't answer there is covered under
  [A persona is silent in a channel its app was invited to](#a-persona-is-silent-in-a-channel-its-app-was-invited-to).
- **Two personas at `all` in one channel:** don't. Each receives every
  message there, the other's posts included, so the two can keep answering
  each other with no human involved. Keep at most one at `all` (see
  [Delivery values in both modes](../../docs/channel-modes.md#delivery-values-in-both-modes)).

### `persona-channel-delivery-set`

- **State:** the persona is `up`; this is an audit line, not a failure.
- **Line:** `[slack] persona-channel-delivery-set: personas[<i>] "<name>" (key=<key>): delivery choice for channel <id> set from <none|off|mentions|all|thread_hybrid> to <off|mentions|all|thread_hybrid>, at channel delivery <off|mentions|all|thread_hybrid>`

  `from` is the stored choice before the application (`none` when absent),
  `to` is the newly saved choice, and `at channel delivery` is the persona's
  channel delivery there at that application, equal to the saved choice. The line has no `path` part.
- **Meaning:** A new logical attempt durably applied one channel choice. The line:
  - is logged once per new durable application, including a deliberate
    same-value assignment with a fresh identifier. Retaining an attempt or
    rejection, reading history, retrying and reopening do not log another
    application. Recovery that establishes the original durable application
    in the running server logs it once at its original position;
  - follows application-time checks of open mode (`channel_mode: "open"`),
    an active current persona/session and authenticated current eligible
    public/private membership with explicit non-external-sharing evidence.
    Strict mode and dry run cannot create assignments or attempt records;
  - goes only to `server.log`, in the `[slack]` stream: no
    `startup-errors.log` entry, and nothing is posted to Slack;
  - carries no attempt identifier, message text, user ID or token.

  The choice applies from the next event and persists with its attempt outcome
  in `config.json.last-applied`, without editing `config.json` or consuming
  pending operator intent. Both modes use that shared choice; changing modes
  preserves it. A replacement persona has a new incarnation and inherits
  neither the old choices nor access to the old attempt history.

- **Inputs:** Supply exactly `channel`, `delivery`, `attempt_id` and `intent`.
  The channel must be a valid public/private ID (`C…` or `G…`); delivery is
  `off`, `mentions`, `all` or `thread_hybrid`. Create and retain a nonempty,
  non-whitespace identifier before first submission.

  Each deliberate choice,
  including the same value, uses a fresh identifier and `intent: assignment`.
  After response loss, reconnect or restart, use `intent: retry` with the
  original identifier/channel/value. Same-binding duplicates under either
  intent refer to one attempt; retry never obtains a new assignment position.
- **Cause:** Someone asked the persona to change its listening choice.
  Current authenticated discovery can authorize a fresh assignment before any
  message arrives or the inventory finishes.

  Listing a channel, hearing a
  message, holding historical membership or a saved choice, and dry-run
  placeholders do not supply current membership. Unresolved membership still
  holds affected new assignments; see [membership recovery](#channel-membership-inventory-incomplete).
- **Fix:** None when the change was expected. To undo a known applied choice,
  request a deliberate new assignment with a fresh identifier, subject to
  current authorization. Other fixes are under
  [A persona receives every message in a channel](#a-persona-receives-every-message-in-a-channel).

- **Results and history:** Every result opens
  `Channel delivery for persona "<name>" (key=<key>), channel <id>: `. An
  applied result reads
  `newly applied at position <n>; original saved <value>, effective <value>.`,
  or `previously applied` in place of `newly applied` when it reports a
  retained application. A historical result adds `This history read made no new assignment.`

  An outcome reports both the saved choice and the effective delivery, which
  can differ (see [saved and effective delivery](../../docs/channel-modes.md#delivery-values-in-both-modes)).
  The current facts and mode follow separately, as
  `Current saved <value>, effective <value> in <strict|open> mode.`;
  a later operator choice is not overwritten. When current evidence is missing,
  removed, ineligible or untrustworthy, the result identifies what is unavailable
  rather than inventing an effective choice:
  `Current saved/effective facts are unavailable: <reason>.` or
  `Current saved <value>; effective delivery is unavailable: <reason>.`

  An authorized current session of the same incarnation may read this history
  in strict mode or dry run without writing. Inactive, stale, foreign or
  replacement sessions cannot retrieve the original incarnation's outcomes.

  The outcome clauses below omit the persona/channel prefix and separate
  current-facts suffix.

  | Attempt outcome | Outcome clause |
  |---|---|
  | Not-applied: membership | `this attempt did not apply and changed no choice: current eligible membership was not verified. Its retained outcome cannot be retried as a new assignment.` |
  | Not-applied: inactive session/persona | `this attempt did not apply and changed no choice: the session or persona became inactive. Its retained outcome cannot be retried as a new assignment.` |
  | Not-applied: strict mode | `this attempt did not apply and changed no choice: strict mode did not authorize an assignment. Its retained outcome cannot be retried as a new assignment.` |
  | Not-applied: dry run | `this attempt did not apply and changed no choice: dry run did not authorize an assignment. Its retained outcome cannot be retried as a new assignment.` |
  | Not-applied: write-failed | `this attempt did not apply and changed no choice: the application failed before durable activation. Its retained outcome cannot be retried as a new assignment.` |
  | Pending | `the retained attempt is pending; no duplicate application was made. Its outcome requires recovery.` |
  | Unresolved | `the durable outcome is unresolved; application or nonapplication cannot be established. Preserve the identifier and seek recovery; retry cannot create an assignment.` |

  Restoring eligibility does not
  turn that retained rejection into an assignment.

  **What to do with each:**
  - **No result** (the response was lost, or the session reconnected or
    restarted): call again with the same `attempt_id`, channel and value and
    `intent: retry`. It reports the retained outcome and makes no second
    application. A retry whose identifier has no retained history reports
    *unresolved* and creates nothing. A new identifier would make a new
    assignment instead.
  - **Pending:** the attempt is retained but its application is not yet
    settled. **Unresolved:** the shared state cannot show whether it applied.
    For both, preserve the identifier, then have the operator repair storage
    ([`reload-record-write-failed`](#reload-record-write-failed)) or use
    [reviewed repair](#reload-shared-recovery), and retry with the same
    identifier afterwards.
  - **Assert the same value again, cancel or revise a choice:** a deliberate
    same-value assignment uses a fresh identifier and `intent: assignment`. An
    operator's own channel choices, and cancelling or revising them before
    confirmation, follow [Editing the configuration](../../docs/reload.md#editing-the-configuration)
    and [Confirming a change](../../docs/reload.md#confirming-a-change).
- **Refusals:** No new assignment diagnostic is produced for input/access
  refusal, pending, not-applied or unresolved results. A rejected attempt may
  retain metadata; absence of a success line does not establish the outcome.
  Access and input validation precede history lookup; known attempts are
  resolved before fresh-assignment mode and dry-run checks.
  1. Session/access failures include:
     - `Tool "set_channel_delivery" refused: this session is not matched to a persona.`
     - `Tool "set_channel_delivery" refused: persona key=<key> is not an applied persona.`
     - `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): this request cannot access or change channel delivery.`
       (an attempt lookup that found the session inactive or the request invalid).
     An absent, retiring, down, disconnected, dropped or superseded session
     is refused even when its key remains in `config.json`. A later authorized
     session can read retained history only for its own current incarnation.
  2. Fresh assignment in strict mode:
     `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): strict mode is active, so new assignments are unavailable. A retained same-incarnation attempt can still be read without writing.`
     Fresh assignment in dry run:
     `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): dry run cannot create assignments or attempt records. Retained same-incarnation history can be read without writing.`
  3. Unavailable authority may give:
     `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): the shared channel authority "<path>" is not trustworthy, so the outcome is unresolved and no channel delivery can be stored. The operator must preserve the evidence and restore trustworthy shared state before retrying.`
     See [The last-applied record can't be read or is invalid](#the-last-applied-record-cant-be-read-or-is-invalid).
  4. A bad value:
     `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): delivery "<value>" is not "off" or "mentions" or "all" or "thread_hybrid".`
     A value that is missing, not a string, or anything but 1 to 48
     letters and underscores reads
     `… delivery is not "off" or "mentions" or "all" or "thread_hybrid" (the value given is not shown).`
  5. An invalid channel:
     `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): channel "<channel>" needs a valid public or private channel ID and authenticated current eligible membership for a new assignment.`
     A value that isn't 1 to 24 capital letters and digits reads
     `… the channel (the value given is not shown) needs a valid public or private channel ID and authenticated current eligible membership for a new assignment.`
     A syntactically valid channel still requires current eligible membership
     at application; a durably retained membership rejection reports not-applied.
  6. Missing/invalid attempt inputs or extra fields:
     `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): provide channel, delivery, a nonempty caller-retained attempt_id and intent "assignment" or "retry", with no extra fields. Input values are not shown.`
     A known identifier reused with different channel/value inputs gives
     `Tool "set_channel_delivery" refused for persona "<name>" (key=<key>): the identifier cannot be used for these inputs. No assignment was made; original inputs are not disclosed.`
- **Failed writes and application-time refusals:** Only durable evidence of
  nonapplication permits an unchanged-choice claim. The `write-failed` clause
  above describes a proven failure before durable activation, reported as
  `not-applied` only after that rejection is durably retained. Other retained
  application-time rejections use the corresponding outcome clauses above.

  Unknown, unreadable or inconsistent history, or a failure to retain the
  rejection, leaves the outcome unresolved and cannot prove either application
  or nonapplication. Retained pending evidence stays pending and requires
  recovery; it does not establish a rejection.

  Preserve the identifier, original channel/value, authority and prepared/pending
  evidence. Repair storage or restore trustworthy evidence before looking up
  that same attempt; neither elapsed time nor another call guarantees recovery.

  Do not replace the identifier to retry an uncertain write or replay it over a
  newer choice.
- **Input validation:** The MCP request has exactly the four inputs above,
  with no timestamp input. Supply valid inputs; changing the channel/value
  on a retained identifier is refused.

### `persona-destination-failed`

- **State:** the persona stays `up`; this is about its permission prompts,
  stuck-prompt warnings and server notices.
- **Lines:** one when the failure starts, one when it clears:
  - `[slack] persona-destination-failed: personas[<i>] "<name>" (key=<key>): <step> failed for destination=<dest> with error <code>; holding its permission prompts and notices and retrying with backoff`
  - `[slack] persona-destination-failed: personas[<i>] "<name>" (key=<key>): cleared: destination=<dest> accepts posts again (was <step> error <code>); delivering what was held`

  `<dest>` is a channel ID or `dm`:
  - **Both modes:** its required `permission_prompts` value. The lines above apply to both modes; there is no implicit destination.

  `<step>` is `conversations.open` (opening the DM with `dm.contact`,
  for `dm` only) or `chat.postMessage` (the post). For `missing_scope` on
  `conversations.open` the start line has
  ` — the Slack app lacks the im:write scope: re-install the app with im:write to grant it`
  after the code.
- **Meaning:** Slack definitely refused a post to the persona's destination,
  or opening its destination DM failed before any post. The server holds
  that persona's prompts and notices and retries them:
  - nothing more is tried for the persona until its next retry, 5 s after the
    failure, then doubling to one every 300 s, with no limit on attempts. A
    rate-limit wait is never shorter than Slack asks for;
  - server notices wait in order, at most 20 per persona (past that the
    oldest is dropped with a line; see
    [Other lines you may see](#other-lines-you-may-see)). Shared-state
    reports are held the same way, including when an affected channel is the
    destination (see
    [Shared channel state reports](#shared-channel-state-reports));
  - a permission request stays open in agent-director. Its prompt is posted
    at the first retry that succeeds, if the request is still open then;
  - the line is logged once per episode. Failed retries log nothing, except
    that when a confirmed change during the episode moved the destination
    (a change of `permission_prompts`), the first failure at a destination the
    episode hasn't named yet logs one more start line naming it. A mode switch preserves the destination.
  - a spawn-failure notice that fails at startup writes a `spawn-failure-post`
    record to `startup-errors.log` at its first failed attempt. The notice is
    still held, so the record can be followed by the `cleared:` line and the
    notice's delivery.

  An issued post with an unknown outcome does not open, clear or advance a
  destination-failure episode. Ordinary notices, including the stuck-prompt
  warning, are consumed without reposting because they may already be visible.
  Action prompts are the A2 exception: an unknown prompt is re-derived and may
  appear twice, because a lost prompt blocks a bot while a duplicate is a
  harmless second button on the same request. Answering either copy resolves
  that request; known copies repaint as answered or stale, while a copy whose
  timestamp is unknown becomes repaintable only when clicked.

  Buttons on valid prompts already posted keep working in their original conversation after off, destination change, verified removal or restart, subject to the existing persona/AD-token identity checks; stale clicks cannot change an existing verdict, and cross-persona clicks remain refused. Verdict updates are not held. A persona teardown stops further prompt updates; an already-forwarded click may still finish its agent-director decision, but its late completion cannot restore tracking or start another update. This exception grants no ordinary tool, membership or assignment authority. Accepted queues and other personas are unaffected.
- **Cause and fix, by the error the line names:**
  - `missing_scope` (the line names `im:write`): the persona's Slack app was
    installed before it had the `im:write` scope, so it can't open the DM with
    its contact. Follow
    [A persona can't open a DM](#a-persona-cant-open-a-dm-re-install-its-app-to-gain-imwrite).
    It covers the scope, the re-install and the check for a changed bot
    token. The server keeps retrying, so once the app has `im:write`, a later
    retry delivers what was held.
  - `not_in_channel`: the app is absent from its selected `permission_prompts` channel in either mode. An unchanged validated destination stays selected after verified leave, even with zero entries and DMs disabled; it does not recreate a choice or membership. Invite the app back (`/invite @<app name>`), or confirm a valid new destination; current verified rejoin uses the applied mode's new-entry default unless a fresh choice was explicitly assigned.
  - `timeout` with `conversations.open`: opening the destination DM did not
    answer within 10 seconds. Simultaneous posts sharing that open use the
    same deadline, even if one starts later. Check the host's connectivity
    to Slack; CSCB retries with the backoff above. Cancelling a storage
    warning releases its wait immediately without cancelling other posts
    waiting for the same DM. A late answer cannot post the cancelled warning.
  - Other definite post refusals, such as `channel_not_found` or
    `is_archived`, and pre-post DM-open failures (including network errors
    or timeouts) are held and retried the same way. Check that the channel
    the line names exists, isn't archived and has the persona's app in it
    (for `dm`, that `dm.contact` is a user in the workspace), that the
    persona's app is still installed, and that the server's host can reach
    Slack. DM opening has the 10-second bound above; a timed-out open may
    still finish at Slack, but CSCB does not post from that late answer.
  - To send the persona's prompts and notices somewhere else instead, change
    its destination setting in `config.json`: its required
    `permission_prompts` (in either mode, a channel listed in its `channels`
    whose app is in it, or `"dm"` with `dm.enabled` on and a `dm.contact`;
    there is no default), or its `dm.contact`. The edit becomes pending (see
    [Pending changes](#pending-changes)); once confirmed (see
    [Confirming a pending change](#confirming-a-pending-change)) it applies
    in place, with no restart, and the persona keeps its instance and
    conversation. What is held goes to the new destination at its next retry;
    prompts already posted stay where they are and can still be answered; a
    changed `dm.contact` gets a fresh DM at the next prompt or notice (see
    [A persona's routing settings were changed by a confirmed change](#a-personas-routing-settings-were-changed-by-a-confirmed-change)).
- **Recovery:** No server restart is needed. At the next retry (at most
  5 minutes after the fix) the held notices and any still-open prompt appear
  at the destination under the persona's name and avatar, and `server.log`
  has the `cleared:` line. With nothing held and no prompt pending, no retry
  runs: the `cleared:` line comes with the persona's next prompt or notice.
  A later failure starts a new episode with a new line. A server restart
  drops held notices and logs `persona-destination-hold: shutting down — <n>
  held notice(s) … dropped, not posted` (see
  [Other lines you may see](#other-lines-you-may-see)). A request still open
  after the restart has its prompt posted once the destination accepts posts.
- **Answering a held request:** it can still be answered in the persona's
  terminal. Once agent-director's relay window for the request elapses,
  Claude asks at the persona's tmux pane (`tmux attach -t =slack_bot_<key>`).
  A request answered there is closed, and no prompt is posted for it.
- **Not this class:** a post Slack refuses for the message itself
  (`invalid_blocks`, `msg_too_long`, `no_text`, …) holds nothing. For a
  prompt it logs
  `[slack] permission-poller: chat.postMessage failed for <instance> token=<token> …`
  once, and that message is not posted again: a short prompt naming the tool
  goes in its place (see
  [Other lines you may see](#other-lines-you-may-see)). For a notice it logs
  `[slack] persona-notifier: failed to post notice for <ref> to <id> …` once,
  and the notice is dropped. Report it as a bug, with the line.

### `persona-credentials-change-failed`

- **State:** unchanged. A persona that was `up` stays `up`; one that was
  `retrying` keeps retrying. One whose own connection Slack refused while the
  change was being tried (for example, its bot token was revoked meanwhile)
  stays `broken`.
- **Line:**
  `[slack] persona-credentials-change-failed: personas[<i>] "<name>" (key=<key>) path="<path>": the confirmed credentials change cannot be used: <cause>; the current connection stays in use, and the change stays pending`.
  For a persona that is retrying its bring-up, the end reads
  `it keeps retrying with its current credentials, and the change stays pending`.
  For a persona whose own connection was refused meanwhile, it reads
  `it stays broken by its credentials, and the change stays pending`.
- **Meaning:** The operator confirmed a change to the persona's credentials
  file (same path, new content), and the server couldn't use the new file.
  `<cause>` says why:
  - the file is missing, unreadable or invalid: the cause texts of
    [`persona-credentials-missing`](#persona-credentials-missing),
    [`persona-credentials-unreadable`](#persona-credentials-unreadable) and
    [`persona-credentials-invalid`](#persona-credentials-invalid);
  - its real path is another persona's credentials file:
    `real path is also the credentials_file of "<name>" (key=<key>)`;
  - Slack refused a new token: `bot_token refused by auth.test: Slack error <code>`
    or `app_token refused by the Socket Mode open: Slack error <code>` (see
    [`persona-credentials-refused`](#persona-credentials-refused) for the
    codes).
- **Effect:** Nothing about the persona changed. It keeps running on its old
  connection and old tokens (or stays `broken`, for the `stays broken`
  ending), and its instance and conversation are untouched.
  Other personas are not affected. The change stays pending, so
  `config.json.pending` is written again with the same
  `credentials file "<path>" changed …` line (see
  [Pending changes](#pending-changes)).
- **Also logged later:** when a confirmed change first found Slack
  unreachable and Slack then refuses the new token while the persona is still
  up on its old connection, this line is logged at that point, and the change
  is pending again. If the old connection was refused meanwhile, the later
  refusal is logged as [`persona-credentials-refused`](#persona-credentials-refused)
  instead, and the persona stays `broken`: fix the file and confirm again.
- **Fix:** Have the operator correct the credentials file: the shape under
  [`persona-credentials-invalid`](#persona-credentials-invalid) (check it with
  [Checking a credentials file's shape](#checking-a-credentials-files-shape)),
  or a working token as described under
  [`persona-credentials-refused`](#persona-credentials-refused). Each save
  regenerates `config.json.pending` within about 5 s. Wait for it, then
  confirm again (see [Confirming a pending change](#confirming-a-pending-change)).
  No restart is needed.
- **Not this class: Slack unreachable.** A confirmed change that can't reach
  Slack isn't a failure. The persona keeps its current connection while the
  new one retries on its own (5 s doubling to 300 s), and `server.log` has
  `[slack] persona "<name>" (key=<key>): its changed credentials cannot reach Slack yet; the new connection retries and the current one stays in use`
  plus a [`persona-slack-unreachable`](#persona-slack-unreachable) line for
  the new connection. Once Slack answers, the persona switches to the new
  connection with no further action, and the `reconnected …` line below is
  logged then. A persona whose own connection Slack refused meanwhile logs
  `[slack] persona "<name>" (key=<key>): its changed credentials cannot reach Slack yet; the new connection retries, and it stays broken by its credentials until that connection is in use`
  instead; it comes up again once the new connection is in use. If a later
  confirmed change replaces the retrying one, or the persona's connection is
  stopped, the new connection's `persona-slack-unreachable` line is closed by
  one ending `cleared: the new connection of its confirmed credentials change is no longer retried: …`
  with the reason.
- **When it works:** an up persona logs
  `[slack] persona "<name>" (key=<key>): reconnected with its changed credentials; its instance and MCP session are kept`;
  one whose own connection Slack had refused meanwhile logs
  `[slack] persona "<name>" (key=<key>): reconnected with its changed credentials and up again; its instance is kept`,
  then `up after its confirmed credentials change — launching`, and its kept
  instance registers again;
  a retrying one logs
  `[slack] persona "<name>" (key=<key>): it retries its bring-up with its changed credentials`.
  A persona held for its selected Agent Folder (`claude_config_dir` for Claude,
  `codex_home` for Codex)
  ([`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable)) is
  retrying with no connection: it takes the new content, opens no
  connection, and connects with it once the directory resolves.
- **When its state changed since the preview:** a persona the preview said
  would be reconnected, but that is broken by its credentials when the
  change is applied, logs
  `[slack] persona "<name>" (key=<key>): broken by its credentials now, so it is brought up again rather than reconnected`
  and is then brought up again (`broken by its credentials and its
  credentials file changed — bringing it up again`, a new `persona-start`
  line). A persona the preview said would be brought up, but that a pending
  reconnect of an earlier change has brought up since, logs
  `[slack] persona "<name>" (key=<key>): not brought up again — it is not broken by its credentials now, so its changed credentials are applied as a credentials change`,
  then the lines above for an up persona.
- **Not this class: a persona already broken by its credentials when the
  change is applied.** Its bad new file doesn't log this line. It is brought up again and logs its usual class
  line (`persona-credentials-invalid`, `-missing`, `-unreadable` or
  `-refused`), stays `broken`, and nothing is pending until the file
  changes again.

---

## Combined and related cases

### Both causes at once

A persona with a credentials cause and a directory cause is `broken`. Both
lines are logged at bring-up. The directory is still re-checked, and its
cleared line says the persona stays broken until its credentials file is fixed
and the change confirmed. Fix both: the directory, and the credentials file,
then confirm the pending change (see
[Confirming a pending change](#confirming-a-pending-change)); no restart is
needed.

### Recovering a persona broken by its credentials

A persona that is `broken` (`persona-credentials-missing`, `-unreadable`,
`-invalid` or `-refused`) can come up through a confirmed change to its
credentials file, with no restart. This applies at start, addition or runtime.
For a membership-origin refusal repaired on Slack's side, first use
[the idle recovery path](#fixed-on-slacks-side-same-tokens); it needs no file
byte change. Invalid/revoked credentials remain held while validation fails.

1. Have the operator correct the file: create it, fix its permissions, rewrite
   it in the required shape (see
   [`persona-credentials-invalid`](#persona-credentials-invalid)), or put a
   working token in it (see
   [`persona-credentials-refused`](#persona-credentials-refused)). Check it
   with [Checking a credentials file's shape](#checking-a-credentials-files-shape).
2. Within about 5 s `config.json.pending` appears with
   `…: credentials file "<path>" changed: it is broken by its credentials now, so it will be brought up.`
   (see [Pending changes](#pending-changes)).
3. With the operator's say-so, confirm it by the rename (see
   [Confirming a pending change](#confirming-a-pending-change)).
4. `server.log` shows
   `[slack] persona "<name>" (key=<key>): broken by its credentials and its credentials file changed — bringing it up again`,
   a new `persona-start` line, then
   `[slack] persona "<name>" (key=<key>): up at apply — launching`. The launch
   reaches the persona's kept instance, so it keeps its conversation history.

If the file still can't be used, or Slack refuses the new token, the persona
logs its usual class line again and stays `broken`, and nothing stays pending
until the file changes again. A server restart isn't needed: every start reads
credentials files as they stand, so a restart would also pick up the fixed
file, but it cuts off every persona and isn't the fix.

### Fixed on Slack's side, same tokens

A **membership-origin** refusal can recover after its cause is fixed in Slack,
using the already applied tokens. The existing credential/client
owner revalidates the current authenticated installation and all admission
checks while idle, within [Membership recovery bounds](#membership-recovery-bounds).
Read inventory status and its next attempt; no re-save, message or restart is
required. Pending credential-file bytes are not adopted, and invalid/revoked
tokens remain held while validation fails.

**Other credential refusals** retain confirmed-change recovery. If nothing is
pending after a Slack-side fix, have the operator re-save the credentials file
with a byte change that keeps it valid, for example a trailing newline, then confirm.
A newline after the closing `}` is enough; a newline inside a token's string
makes the file invalid. Then wait for `config.json.pending` and confirm it as in
[Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials).
If Slack still refuses the token, a new `persona-credentials-refused` line names
the cause, the persona stays `broken`, and nothing stays pending: the file's
new bytes are now the ones the server holds, so fix the app or the token and
save the file again.

### A credentials file shared by two personas

`config.json` validated at a start without a record, and every edit, reject two
personas whose `credentials_file` paths share a real path (see
[Across personas](#across-personas); the edit previews as `INVALID`). The two
cases where it still happens:

- **At a start from the last-applied record** (which doesn't run that check),
  each persona sharing the file is `broken` with
  [`persona-credentials-invalid`](#persona-credentials-invalid)
  (`real path is also the credentials_file of "<name>" (key=<key>)`), and the
  start goes on for the other personas.
- **At a confirmed change**, when a symlink changed after the preview so that a
  persona's credentials file now resolves to another applied persona's: a
  persona being brought up is `broken` with that same line, and a persona that
  is up logs
  [`persona-credentials-change-failed`](#persona-credentials-change-failed)
  with that cause and keeps its current connection.

**Fix after a start from the record.** Give one persona (say A) its own file:
change its `credentials_file` in `config.json`, or point its symlink
elsewhere. Changing the path in `config.json` and confirming is a destructive
change of A (`DESTRUCTIVE: … credentials_file changed to "<path>" …`): A is
torn down and brought up fresh from its new file. The other persona (B) stays
`broken`, because its own file didn't change. To bring B up, have the operator
re-save B's file with any byte change (see
[Fixed on Slack's side, same tokens](#fixed-on-slacks-side-same-tokens)) and
confirm its `credentials file "<path>" changed: it is broken by its credentials now, so it will be brought up.`
line. Both steps can go into one confirmation: edit `config.json`, re-save B's
file, wait until the preview shows both A's `DESTRUCTIVE:` line and B's
`credentials file` line, then confirm once. B's bring-up checks the file
against the configuration just applied, where A no longer shares it. They can
also be two confirmations, one after the other.

### A running persona's directory disappears later

This is not a bring-up retry. A persona that was up and whose working directory
is later removed follows the restart path: its launches fail, restarts back off
from `session_restart_delay` and stop after 5 consecutive failures (a
`SpawnCapReached` notice), and a *Working directory unreachable* notice is
posted to the persona's destination in either mode: its `permission_prompts`
channel, or its DM with `dm.contact` when that is `"dm"`.
Restore the directory; if
restarts were capped, restart the server.

### Checking a credentials file's shape

Reports key names and prefixes only, never a value. Needs `jq`.

```sh
CREDS=/path/to/credentials.json   # the path="…" from the persona's line
ls -lL "$CREDS"
jq -r '
def check($k; $p):
  if has($k) | not then "\($k): missing"
  elif (.[$k] | type) != "string" then "\($k): not a string"
  elif (.[$k] | test("[[:space:][:cntrl:]]")) then "\($k): contains whitespace or control characters"
  elif (.[$k] | startswith($p) | not) then "\($k): does not start with \($p)"
  elif (.[$k] | length) == ($p | length) then "\($k): nothing after \($p)"
  else "\($k): shape ok" end;
if type != "object" then "not a JSON object"
else check("bot_token"; "xoxb-"), check("app_token"; "xapp-"),
  "unexpected keys: \([keys[] | select(. != "bot_token" and . != "app_token")] | length)"
end' "$CREDS" 2>/dev/null || echo "not valid JSON, or unreadable"
```

Never `cat`, `head` or `jq .` a credentials file. A good shape doesn't prove
Slack accepts the token: `persona-credentials-refused` is Slack's answer.

---

## A persona is silent in a channel its app was invited to

The persona was invited to a channel, but a message there gets no answer.
A newly verified member without a choice starts `off` in strict or `mentions`
in open, using the mode at application; existing choices, especially `off`,
survive duplicate joins. Listening still requires a non-off applied choice.

Slack's join event for the app when invited (the app needs the
`member_joined_channel` subscription), or startup catch-up, can verify current
membership. The invitation request is not proof until qualifying evidence
arrives; listing a channel, hearing a message or posting alone is not evidence.
Check the mode, applied choice and [membership readiness](#membership-setup-record-and-readback).

**1. The mode in force.** The running server runs its last-applied record, so
read the switch there (the record holds no token):

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
jq '(.applied.channel_mode // "strict") == "open"' "$STATE/config.json.last-applied"
```

The command prints `true` for open mode and `false` for strict mode; an absent selector defaults to strict. An edit of
`config.json` that isn't confirmed yet changes nothing (see
[Pending changes](#pending-changes)).

**2. The persona's lines for that channel.** Replace `ops_bot` with the
persona's key and `C0123456789` with the channel ID:

```sh
grep -h -E '\(key=ops_bot\)|persona=ops_bot\b' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | grep -F 'C0123456789' | sort
```

Look for a [`persona-open-channel`](#persona-open-channel) line for the
channel (in open mode, logged by the first message from it that the
persona heard in its current life) and for the drop line, if any, logged at
the time of the silent message. A `[slack] RAW message event persona=<key>: …`
line shows that the message's event reached the persona's app at all.

Read [membership readiness](#membership-setup-record-and-readback) too. Current
inventory can be incomplete while independent valid positives progress;
setup can be unknown while current membership is trustworthy. Historical
membership or an old setup record does not establish either current state.

| Cause | Sign in the log | Fix |
|---|---|---|
| **Current membership is held** | `channel-membership-unresolved`, `channel-membership-storage-failed` or `channel-membership-inventory-incomplete`. | Follow the named cause and next retry in [membership diagnostics](#channel-membership-unresolved); partial scans cannot prove absence. Accepted work stays queued and unaffected positives progress. |
| **The applied choice is `off`** | The shared applied choice is `off`, including a strict-mode join default or an explicit opt-out. | Confirm a non-off choice if listening is wanted. A duplicate join or mode switch preserves `off`. |
| **Strict mode** | The strict [`unclaimed-channel`](#unclaimed-channel) line (`… not delivered: no applied persona lists this channel`). No line at all when another applied persona lists the channel: that persona receives it. A `not-mentioned` plain line when this persona lists it at `delivery: mentions`. | List the channel in this persona’s `channels` with a non-off `delivery` and confirm the change (see the Fix under [`unclaimed-channel`](#unclaimed-channel)). |
| **An externally shared channel** (open mode) | The open [`unclaimed-channel`](#unclaimed-channel) line with the reason `the channel is externally shared`, and no `persona-open-channel` line. The other four reasons of that line are covered there too. | Open mode never serves it. Strict mode requires a non-off saved choice and current verified membership. Open discovery may already have saved `mentions`; review the [preview and off-first warning](../../docs/channel-modes.md#turning-open-mode-on-or-off) before switching. |
| **A group DM** | In both modes, a plain `[slack] persona "<name>" (key=<key>) dropped message from channel=<id> …: group-dm` line. An @mention there logs `unclaimed-channel` in strict mode and no line of its own in open mode. | None: a group DM is never served, in either mode (see **Group DMs** under [`persona-dm-dropped`](#persona-dm-dropped)). Use a channel, or a DM with the persona. |
| **An edit that adds a mention** (open mode) | A plain `… dropped message from channel=<id> …: non-message` line for the edit. In open mode an @mention is delivered from its `message` event, and an edit arrives as an `app_mention` (which open mode never decides on) plus a `message_changed` event, which is never delivered. | Post another message that @mentions the persona. |
| **A message posted before the invite** | No line at all, not even a `RAW message event` line: Slack sends the app no event for a message posted before it joined the channel. | Post the message again. The persona can read earlier messages with `fetch_messages` when asked. |
| **The channel at `mentions`, and the message doesn't @mention the persona** (open mode) | A plain `… dropped message from channel=<id> …: not-mentioned` line. The channel's `persona-open-channel` line shows `at channel delivery mentions`. | @mention the persona, or ask it in that channel to switch the channel to `all` (it calls `set_channel_delivery`; see [`persona-channel-delivery-set`](#persona-channel-delivery-set)). |
| **The shared authority is unresolved** | A shared-authority error; further choice writes are refused. | Preserve authority and prepared evidence, then restore trustworthy shared state (see [The shared channel authority](#the-shared-channel-authority-configjsonlast-applied)). |
| **The persona isn't up, or its instance isn't taking messages** | A class line after its latest `persona-start` line, or an existing recovery notice at its destination. Accepted messages stay queued. | See [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running) and [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected). |

The troubleshooting entry **A persona is silent in a channel it was
invited to** (under [Troubleshooting](../../docs/troubleshooting.md#troubleshooting)) gives
the operator's short version, and
[Channel modes](../../docs/channel-modes.md#channel-modes) explains the two modes.

### A persona receives every message in a channel

The companion case: a persona answers, or receives, every message in a
channel, not only @mentions and broadcasts.

- **Open mode.** The persona's agent chose `all` for that channel with
  `set_channel_delivery`. Its sign is a
  [`persona-channel-delivery-set`](#persona-channel-delivery-set) line for
  the channel ending `to all, at channel delivery all`.
  The choice is kept across restarts, so the line can be in an older log
  generation, or rotated away: the channel's entry in
  [`config.json.last-applied`](#the-shared-channel-authority-configjsonlast-applied)
  then shows `"delivery": "all"`. Fixes, any one of:
  - ask the persona, in that channel or by DM, to switch the channel back to
    `mentions`;
  - remove the persona's app from the channel;
  - have the operator set the shared channel choice to `mentions` or `off` and confirm the change. A mode switch preserves the choice.
- **Strict mode.** The channel's entry in the persona's `channels` has
  `delivery: all`. Have the operator change it to `mentions` and confirm the
  change (see [Confirming a pending change](#confirming-a-pending-change)).

Two personas at `all` in one channel each receive the other's posts and can
keep answering each other: keep at most one at `all` (see
[Delivery values in both modes](../../docs/channel-modes.md#delivery-values-in-both-modes)).

---

## A persona is down but its instance is still running

A persona that isn't up (`broken` or `retrying`) keeps its agent-director row
and its running Claude instance, so its conversation history survives. While
it's down the server doesn't serve that instance:

This includes a confirmed Agent refusal with identity unchanged: Slack closes,
MCP drops with `broken: <full indexed refusal>` as its cause, and the running
instance stays. See [`persona-agent-refused`](#persona-agent-refused) for the
cause and declaration fix. This is service removal; deleting or replacing
the identity still retires its old life.

| What | Line or result |
|---|---|
| The instance's MCP registration is refused | `[slack] Session refused: persona "<name>" (key=<key>) is not up (<outcome>: <cause>) — not registered; its instance is kept and may register once the persona is up` |
| A registered session is dropped when the persona stops being up | `[slack] persona "<name>" (key=<key>): MCP session dropped — the persona is not up (<outcome>: <cause>); its instance and agent-director row are kept` |
| The permission poller skips its rows | `[slack] permission-poller: persona "<name>" (key=<key>) is not up — skipping its rows and holding its tracked prompts until it is up`, later `… is up again — polling its rows again` |
| `/interject` | HTTP 200 after durable storage for a configured persona, even while it is down. |
| Scheduled prompts | `queued` after durable storage, or `queue-failed` if storage fails. |
| Health check and restart don't relaunch it | `[slack] persona=<key>: not relaunched — its Slack connection is <state>; eligible again once it is up` (`<state>` is `not brought up`, `connecting`, `retrying its bring-up`, `broken` or `stopped`), or `… not relaunched — its bring-up has not succeeded; eligible again once it is up` |
| A restart is asked for | `[slack] Not scheduling restart for persona=<key> — the relaunch gate refused it (the persona is not up, or is no longer in the applied configuration)`, or, when the persona stopped being up while a restart was pending, `[slack] Skipping restart for persona=<key> — the persona is no longer up; its instance is left as it is`. Neither counts toward the restart cap. |
| Server notices for it are held | Posted once it's up. At most 20 are held; past that the oldest is dropped with `[slack] persona-notifier: more than 20 notices held for "<name>" (key=<key>) — oldest held notice dropped, not posted: <first line>` |

**Directory-broken rows at start.** When the working directory has no real
path, the start sweep keeps the persona's row instead of judging its `cwd`:
`[slack] reconcileOrphans: persona "<name>" (key=<key>) working_directory="<path>" cannot be resolved to a real path — keeping its rows; the cwd check is deferred to its launch`.
If a launch reaches that row while the directory is still missing, the launch
fails and the row is kept: `[slack] spawnForPersona: "<name>" (key=<key>) working_directory=<path> cannot be resolved to a real path — keeping its row (cwd=<cwd>, state=<state>); the launch fails and is retried by the restart path`.

**Once the persona is up**, its launch reaches the kept row through the
collision ladder (reconnect or resume). An uncovered live instance can reconnect; a covered live instance can require the persona-restart notice below.
Look for `Session connected: persona "<name>" (key=<key>)`.

**At every server start** instances that survived the previous server are
refused (`Session refused: …`) until their persona's bring-up finishes, even
for healthy personas. Uncovered instances then register again through the launch's reconnect
or, failing that, the health check: two consecutive ticks of
`health_check_interval` (120 s by default), then the restart delay
(`session_restart_delay`, 60 s by default), about 3–5 minutes with default
settings. Covered instances with a matching client and agent-director 0.19.0 or later conditionally pause and resume the same conversation at startup, even with restart delay zero. Other covered instances keep the persona-restart notice. With `session_restart_delay` 0 the health check reconnects nothing;
see [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected).
A few refused lines right after a start are
normal. If a refused instance keeps reconnecting in a loop while its persona is
down, report it as a bug, with the persona's lines.

---

## Delivery notices

Ordinary new notices go to the persona's destination under its Slack identity,
never to the conversation that sent the message merely because it was the source.
[Storage-warning recovery](#message-saved-after-retry) keeps the edit and its one
fallback in the warning's original channel or DM, even after a destination change
or DMs are turned off.

An explicit operator abandonment also attempts its
[*Message not delivered* notice](#message-not-delivered) in the original Slack
conversation/thread; interject/cron notices use the normal destination. These
notices carry no message text.

Accepted items never expire automatically: every source shares the
persona's strict FIFO queue, with one item in flight until all parts complete
unless the operator [abandons an undeliverable head](#abandoning-a-stuck-head).
A blocked head holds every later item.

Uncovered delivery reads receipts and agent-director state before guarded
recovery Enter or retype with backoff, including after an ordinary restart.
Recorded AD input uncertainty instead holds the attempt receipt-only until
receipt settlement or release. Covered delivery uses agent-director's hand-over
outcome; its unresolved custody does not permit replay.

### Uncertain input and retained delivery

`ErrSubmissionUnconfirmed` is an input outcome, not evidence the agent died.
CSCB reads agent-director's state before further action and does not count it
as a spawn failure or automatically kill/relaunch the persona because of it.

| Outcome in `server.log` | Meaning and next step |
|---|---|
| `not_started` | Validated no-input facts for this call only. CSCB reads AD and waits for its blocker to clear before a guarded retry. A refused Enter retains the preceding known text; it does not authorize retyping. |
| `partial_input_unconfirmed` | Text may have reached the agent; no automatic Enter was attempted. Automatic input stays held. |
| `submission_unconfirmed` | Enter may have been attempted; submission is unknown. Automatic input stays held. |
| `legacy_unconfirmed`, `unknown` | Legacy, missing, malformed or contradictory attempt facts cannot establish a safe retry. Automatic input stays held. |
| `gateway_refused` | The gateway discarded the submission. Explicit resubmission is required after the admission/capacity condition is resolved; there is no automatic retype. |

Outcome lines use `[slack] reconnect:` or `[slack] delivery:`
with `outcome`, `step`, `next` and, when available, validated AD `state`.
They contain metadata only, with no message/draft text or raw error details.
Only validated `not_started` says `no input attempted for this call`.
For a delivery text call, its line omits `state` rather than repeating a
state read before the refusal. These text refusals also have log-only lines:

| Line | Meaning, cause and next step |
|---|---|
| `[slack] delivery: <key> outcome=not_started step=text next=read-before-retry — no input attempted for this call; read AD before retry` | AD supplied validated no-input facts for this text call. Delivery is retained; CSCB reads AD before a guarded retry. |
| `[slack] delivery: <key> outcome=refused step=text next=read-before-retry class=STATE name=ErrSpawnNotInteractive — AD refused this text call; delivery retained for existing row recheck and guarded retry` | AD would not accept this text call as interactive. CSCB retains the item and rechecks AD before acting; the refusal itself gives no dead-session verdict. |
| `[slack] delivery: <key> outcome=refused step=text next=read-before-retry class=STATE name=ErrSpawnNotFound — AD refused this text call; delivery retained for existing row recheck and guarded retry` | AD refused the text call because its instance lookup failed. The item remains queued; the existing AD recheck and guarded retry decide what follows. |
| `[slack] delivery: <key> outcome=refused step=text next=version-recheck class=UNCLASSIFIED name=ErrInvalidFlags — AD refused this text call; delivery retained; existing version recheck and retry handling follow` | AD rejected the call's flags. CSCB logs before its one immediate version re-check, which may stop the server; otherwise existing retry handling continues with the item retained. See [Found while the server was running](#found-while-the-server-was-running). |

Here `<key>` is the persona key. All four lines contain metadata only: no
message, draft or raw error details. They are delivery-text diagnostics,
distinct from reconnect's [dead-session lines](#a-row-that-reads-working-while-the-instance-sits-idle).
They add no warning that automatic resend is paused.

For each persona and queued item/part, each of these four refusal kinds logs
once during an unsuccessful-input episode, including when kinds alternate.
Retries still run with their existing backoff and save each definite text
refusal. A reported target change to another item/part resets the episode,
even if the intervening target never refuses. That change logs nothing and
claims no refusal mark. Successful input for that part, delivery or
abandonment of that item, or persona cleanup also resets the episode. Server
shutdown clears it; a fresh server run may log the first refusal again.
These lines cover text calls only; a refused Enter retains the preceding
text under the existing delivery rules.

`[slack] input hold cleared: … reason=new-launch` reports release by an
observed new launch; it says nothing about delivery of a queued message.

AD input uncertainty has durable evidence: a queue `submission-blocked`
record with reason `ad-input-unconfirmed`, or a per-persona hold at step
`uncertain` in `ad-input-holds/<hash>.json` in the state directory. Use the
exact path reported in the notice, not a filename guessed from the persona's
name. This evidence survives CSCB restart; unreadable/invalid hold files or
failed persistence stay fail-closed for that persona.

Other personas remain independent. A plain `text-intent` or `enter-intent`
left by a crash is removed at startup and does not prove AD reported uncertainty. Known successful
`text-ready` drafts retain their guarded first-Enter continuation.

A generic reconnect text or Enter refusal, such as `ErrTmuxUnresponsive`,
leaves a plain intent and does not create an uncertainty hold. In the same
process, the next guarded retry sends Enter only, without retyping the text.
Only native `ErrSubmissionUnconfirmed` with ambiguous facts writes `uncertain`;
storage faults still fail closed.

For a persona named `Alpha` with key `alpha`, the hold notice is exactly
(the path placeholder stands for the reported hold file):

```text
:warning: Automatic input to persona "Alpha" (key=alpha) is paused because a previous input may have reached the agent. Queued messages are kept and will not be resent automatically. A human must follow "Unresolved ordinary input" in the "Operator actions" section of agent-director's README and resolve the input. To release the hold, create a new persona launch that CSCB observes, or stop CSCB, remove the reviewed hold record <path>, and start CSCB again. This is for a human only: no bot, including any persona that sees this post, may act on it.
```

The delivery notice is exactly:

```text
:warning: Delivery to persona "Alpha" (key=alpha) is unconfirmed. CSCB has kept the queued message and paused automatic resend. A human must follow "Unresolved ordinary input" in the "Operator actions" section of agent-director's README, resolve the input, and review the retained delivery before allowing it to be sent again. This is for a human only: no bot, including any persona that sees this post, may act on it.
```

Both use `persona=<key>` when the configured name is unavailable. They use
the persona's destination and human-only notice rules, with no message body.

**Human release of an input hold:**

Follow "Unresolved ordinary input" in the "Operator actions" section of
agent-director's README and resolve the input/composer outcome. Release is
possible through either of these paths:

1. Arrange a new persona launch that CSCB actually observes: a fresh spawn
   with a new session, or a resume after AD reported the row `missing` or
   `ended`. The finished observation and later live return can establish a
   same-conversation resume even when CSCB missed its pending interval.
2. For reviewed filesystem recovery, stop CSCB, resolve the input, remove
   **only that persona's reviewed hold file at the reported path**, then
   restart CSCB. A persona agent never deletes its own record. Do not remove
   a hold while CSCB is running; `clear-latch` does not release it.

Release or a saved finished state counts only from an AD read started after
the uncertain hold was durably saved, with that hold unchanged when the
answer arrives. A delayed older answer cannot release or mark a newer hold
finished, or use a finished state saved during its read. Status carries no
row identity: it may record `ended`/`missing` for the unchanged hold, but only
a later full row read can prove the new launch.

A CSCB-only restart reconnecting to the same live launch stays held. Ordinary
`waiting`/`working` or elapsed backoff does not release it. A corrupt or
unreadable hold has no usable prior binding: preserve it for review, repair
storage/permissions as needed and use reviewed filesystem recovery while
CSCB is stopped.

Do not assume a new launch clears invalid storage.

For delivery-specific holds, an observed new launch saves an exact-attempt
proof at `<hold path>.released` before removing the hold. The queue retains
`ad-input-launch-finished` and `ad-input-new-launch` bookkeeping reasons
alongside the original uncertainty. These files/records preserve launch
release across another CSCB restart; they do not confirm delivery.

Released bookkeeping history does not block covered delivery; unresolved
custody still does. Leave release evidence intact; malformed or unreadable proof grants no release,
and an older proof cannot release a different attempt.

**Retained queue custody:** a queued attempt with recorded AD uncertainty
stays saved, with no automatic text, Enter or editing keys while held.
An exact correlated durable receipt can settle its part.

An observed new launch releases its custody into normal receipt-guarded recovery; it does
not mark the message delivered. Removing the control hold alone does not
clear the queue's evidence: review retained queued delivery separately
before permitting resend.

Preserve unresolved records rather than asking the sender to duplicate an unknown outcome.

After a crash between a delivered append and hold cleanup, startup clears
the hold only from the exact held part's durable delivery or a matching
retained reply-reminder record. Reminder proof lasts 24 hours; if it expires
and the delivered item no longer survives, the hold stays for human recovery.

Item absence, refusal, withdrawal or pending/blocked queue durability never
clears it.

An ordinary in-flight send with no uncertainty evidence recovers after a
crash between text and Enter or during a retry episode: CSCB reads receipts
and AD state first, then uses guarded recovery Enter and retype with backoff.

If CSCB crashes after AD returns `ErrSubmissionUnconfirmed` but before the
first durable uncertainty write, that evidence can be lost and the item
falls back to this receipt-guarded recovery. This residual window can permit
a duplicate, but never authorizes a blind retype without those checks.

### Covered delivery is held or unconfirmed

A notice saying recovery is unconfirmed means an uncertain resume could not be
verified within one minute. The persona may already be connected and delivering;
CSCB stops automatic reconnect checks and further pause/resume attempts for that
conversation. Keep the queue and check `server.log` before restarting the persona;
later delivery-route results or another connection do not clear this stop.
Submitted messages keep their original delivery identity and are never replayed
merely because reconnect verification stopped.

Read the persona's own capability with:

```sh
agent-director get --instance-id cscb_<key>
```

Exactly `busy_send: covered` selects AD busy send; absent or `not_covered`
selects text/Enter with transcript receipts. Use `get`, not `status` or
`list`, for this distinction. An unresolved covered submission keeps its
original lookup identity even if a later instance is uncovered. Held messages
stay with the conversation across pause/resume; AD delivers them on the next
launch. CSCB keeps polling the same caller/request pair.

For configured persona name `Alpha` and key `alpha`, the warning is:

```text
:warning: Delivery to persona "Alpha" (key=alpha) is blocked or its hand-over is unconfirmed. CSCB has kept the queued message and will not resend it automatically. Check server.log before recovering the persona.
```

If the configured name is unavailable, the notice uses `persona=<key>`.

Keep the queue and inspect the persona's `server.log` lines before any recovery.
For an `unknown` lookup on a ready covered persona, CSCB first repeats the
same caller/request pair, target and exact text, up to five times per pair
per process. Only dispatched repeats count; local scheduling/client failures
spend no slot and produce no repeating info line. After each failed repeat
completes, uncertain replies and safe capacity/coverage refusals wait
5/10/20/40/60 seconds, then look up again before another repeat.
A found outcome is processed without repeating. Transient readiness failures
or unavailable fresh row reads wait 60 seconds without a blocked notice or
spending repeat authority; their connection/read diagnostics still apply.
An uncovered row or unavailable fixed text instead exhausts that pair's
repeat authority and posts the warning once, even if coverage later returns.
Reaching five dispatched repeats also exhausts the budget with one warning.
CSCB then only looks up the pair every 60 seconds, so a late outcome can
still complete delivery. A restart gives a fresh repeat budget, never
authority for a new request ID. A no-automatic-resend warning means no further
repeat of that pair in this process, with at most one such warning per pair.
There is no
unblock, migration or replay command for it; report a persistent block with
the relevant lines instead of deleting records or asking the sender to duplicate
a message whose outcome is unknown.

| Log text or AD outcome | Meaning and next step |
|---|---|
| `covered delivery requires AD E2 client getDelivery` | The bundled `agent-director@0.18.8` client cannot deliver to covered instances. Hold delivery until a matching client is supplied and validated; an already-submitted pair stays lookup-only after its no-resend warning, even after client restoration. See [Compatibility](../../docs/agent-director.md#delivery-and-reconnect-compatibility). |
| Non-Final `held`, `queued`, `sent_unconfirmed` | AD still owns the outcome. CSCB polls without a second send. |
| `route_unavailable: requesting conditional covered reconnect` | AD retains the message while CSCB requests conditional pause and resume, even with MCP connected. Busy refusals retry; successful recovery runs once for that held delivery. It is not death evidence and never authorizes resending. |
| `conditional pause refused (cause=<cause>, count=<n>); reconnect deferred; retry in <ms>ms; queued messages kept` | Reconnect keeps retrying after its fifth-refusal notice; it has no refusal exhaustion bound. This differs from the exhausted same-pair resends below. See [Repeated conditional-pause refusals](#repeated-conditional-pause-refusals). |
| `lookup-unknown: repeating the same pair (n/5)` | One info line per dispatched repeat, with the request ID and no text. Local pre-dispatch failures do not count. CSCB repeats only the original pair and bytes after a fresh lookup and covered capability check. Wait for recovery; do not duplicate the message. |
| `lookup-unknown: same-pair repeat limit reached; holding for operator` | Five repeats were used. One warning is posted; CSCB keeps the head and looks up every 60 seconds. Preserve the queue and report the lines if the hold persists. |
| `lookup-unknown: outcome unknown; automatic resend forbidden` | The row was read as uncovered, or fixed text is unavailable. CSCB posts the warning once, exhausts that pair's repeat authority for this process and looks up every 60 seconds. Coverage returning permits no more repeats; a late found outcome can still complete. |
| `lookup-retention_expired` | Lookup retention expired. CSCB keeps its existing warning and lookup-only checks every 60 seconds. |
| `cant_send:…: same-pair repeat refused; original outcome unknown` | A safe capacity/coverage refusal of a repeat consumes its budget and backs off. It does not prove that the original submission was refused and permits no new ID or raw-key fallback. |
| `cant_send:…`, `final-…`, or `CSCB bug: malformed covered …` | The attempt is retained as blocked. Report repair-required or malformed calls with the log lines; unchanged retries are disabled. |
| `unresolved legacy input` or `damaged-submission` | Previous input or submission identity is uncertain. Keep the journal and any quarantine file for investigation; do not replay it. |

Final `delivered_confirmed`, or Final `sent_unconfirmed` with
`handed_over_not_proven` / `wait_turn_raced`, completes CSCB's hand-over and
advances the queue after it is saved. This does not confirm a Slack reply.
Final `not_started` permits a new send only when AD explicitly says it is
safe with a new ID. Safe capacity refusals back off; other refusals block.

Covered reply reminders wait for AD's `delivery.awaiting_turn_start` to be
zero as well as the normal working-to-waiting observation. Missing data is
not zero. Once a release with `submitted` and `submission-blocked` queue
records has run, going back to an older CSCB is unsupported.

*Delivery stuck* and *Messages waiting* report on the message CSCB is
delivering, or will deliver next: the age they show, and the typing count in a
`not-taken-in` remedy, are that message's. Their count covers every accepted
message waiting; held thread replies are not counted until released, and a
released reply's age counts from its release.

The reported message is usually the oldest. But if an earlier held reply is
released while a later message is already being delivered, CSCB continues that
later message first, and the notices report it until it is confirmed or
[durably abandoned by the operator](#abandoning-a-stuck-head); the released
reply follows under the normal delivery gates.

### Message not saved

```text
:warning: *Message not saved* — a message from U0SENDER1 for Alpha could not be saved. Slack will send it again a few times; it is delivered if one copy is saved, otherwise it is lost and should be sent again. Further messages to this persona may fail the same way until storing works; server.log counts them. Check the server's disk.
```

- **Meaning:** The incoming message could not be saved on the reported attempt. Check for a [recovery correction](#message-saved-after-retry) or the matching `message-received` line before resending.
- **Cause:** The server could not store an incoming Slack message. If storing keeps failing for an hour, Slack may disable the app’s event subscriptions; restore storage and check the app’s event subscriptions in Slack. One notice covers the storage-failure episode, ending at the next successful store; server.log counts every failure.
- **Fix:** Check the server disk, mount and queue permissions. Slack retries a few times; ask the sender to resend if no copy was saved. Failed injected messages return a failure to their caller instead of posting this notice.

If the exact same message is saved for this persona before the warning is sent,
CSCB cancels the pending warning. Recovery must match the conversation, message
timestamp and edit timestamp: saving another message, another edit or another
persona's copy does not correct this warning. A message never saved keeps its
warning unchanged.

### Message saved after retry

```text
:white_check_mark: *Message saved after retry* — the message from U0SENDER1 for Alpha was saved after a retry. No resend is needed.
```

CSCB edits an already-posted *Message not saved* warning to this text once that
exact message is saved. If the edit fails, it tries one short correction in the
original channel or DM, using the Slack identity that posted the warning, even
if the persona's destination has changed or DMs have since been turned off. No
warning is deleted.

No resend is needed for that message. Saving it does not confirm or guarantee
delivery to the bot; `message-delivered` confirms take-in. The edit and fallback
are best effort; each waits up to 10 seconds for Slack's answer, with no further
correction retries. Their [recovery diagnostics](#message-not-saved) distinguish
failure to correct Slack from failure to save the message.

There is no deadline for a later exact-message recovery during tracking, but
tracking ends at persona teardown or server shutdown and is not restored after
a restart. A warning can therefore remain unchanged if recovery was not observed
before then or both correction attempts failed; requests already sent to Slack
may still complete after cancellation.

### Delivery stuck

```text
:warning: *Delivery stuck* — 2 message(s) for Alpha are waiting; the oldest has waited 5m. It doesn't take the message in: CSCB has typed it 3 times and keeps offering it. Attach with `tmux attach -t =slack_bot_alpha` to see why, or restart the persona's bot. This is for a human only: no bot, including any persona that sees this post, may act on it.
```

- **Meaning:** The reported message (see above) has waited over five minutes; its reason names the current obstruction.
- **Cause:** Typing or transcript confirmation is blocked. The notice is once per episode, ending when the reported message is delivered or [durably abandoned by the operator](#abandoning-a-stuck-head), or CSCB reports another one; another message's delivery doesn't end it.
- **Fix:** Use the matching fixed remedy below. These steps are for a human only; no bot, including a persona that sees the post, may act on them. CSCB keeps retrying and keeps the other messages waiting behind it.

With [partial receipt evidence](#message-partial-receipt), the notice adds
“The text arrived cut off; the full message is still queued.” before its reason
and remedy. Later evidence does not edit an already-posted generic notice.

The reason sentence and remedy are fixed; `<key>` is the persona key and the
example retype count is 3. These text/Enter remedies describe uncovered
delivery; for covered holds, follow [Covered delivery is held or unconfirmed](#covered-delivery-is-held-or-unconfirmed)
and the covered restart notice below. For a `not-taken-in` head that remains
undeliverable after the terminal check, the operator's last resort is
[`abandon-message`](#abandoning-a-stuck-head); this is not part of the notice text.

- `relay-off`: Its permission relay is off. Restart the persona's bot.
- `mcp`: It is not connected to this server over MCP. Type `/mcp reconnect slack-channel-router` in its terminal, or restart the persona's bot.
- `refused`: agent-director keeps refusing to type into it. Check its state with `agent-director get --instance-id cscb_<key>`.
- `transcript`: Its transcript can't be read, so CSCB can't confirm delivery and keeps offering the message. Check that the transcript exists and that the server's user can read it.
  This means the persona's current transcript, or an earlier session's that exists but can't be read; CSCB ignores a removed earlier-session transcript, because it can hold no new receipt.
- `queue-unwritable`: CSCB can't write its queue file, so it types nothing more for this persona until it can. Check the server's disk.
- `not-taken-in`: It doesn't take the message in: CSCB has typed it 3 times and keeps offering it. Attach with `tmux attach -t =slack_bot_<key>` to see why, or restart the persona's bot.
- `dialog-hold`: agent-director won't type into it until it can prove an answered permission prompt is gone. A Codex subagent's denied prompt stays held until the bot ends; from agent-director 0.18 a Claude subagent's clears when that subagent stops. Restart the persona's bot.

The notice is suppressed while the persona is not up, pending or held, during
an authoritative AD permission/working state, an outage, or an existing
prompt, not-connected, launch or native-prompt warning. Readiness and
notice causes come from AD state/refusals and queue age.

### Message not taken in

```text
:warning: *Message not taken in* — the message from U0SENDER1 for Alpha is still queued. CSCB keeps offering it (again at least every 15 minutes while it can type it) until the bot's transcript shows it. Later messages for this persona wait behind it. The bot may see it more than once.
```

- **Meaning:** The first unconfirmed retype of this item has occurred. For a Reaction Notice, the sender shown in the notice is the reactor's user ID or bot ID.
- **Cause:** The transcript still has no full receipt; the notice is recorded with the item so a server restart does not post it again.
- **Fix:** Check the bot terminal and transcript. CSCB keeps offering the message indefinitely, with spacing increasing to 15 minutes while typing is possible; do not assume the absence of a second notice means it was delivered. If that head cannot be delivered, the operator's last resort is [`abandon-message`](#abandoning-a-stuck-head).

With [partial receipt evidence](#message-partial-receipt), the notice adds
“The text arrived cut off; the full message is kept.” after its first sentence.
Later evidence does not edit an already-posted generic notice.

### Abandoning a stuck head

Only a human operator may stop delivery of an undeliverable head. First inspect
the bot's terminal with `tmux attach -t =slack_bot_<key>` and resolve any leftover
draft. CSCB cannot tell whether the old text is still in the composer, and
abandonment does not clear it; that draft could merge with the next message.

Copy the item's `ts` from its `message-not-taken-in`, `message-retyped` or
`delivery-stuck` line in `server.log`. This identifies Slack messages and
interject/cron items alike. Pass the timestamp alone, with six fractional digits:

```sh
claude-slack-channel-bots abandon-message <persona> <ts>
```

Use the running persona's name or key, quoting a name with spaces. It must be up;
a latch or hold alone does not forbid abandonment.

Only its lowest open item can be abandoned; unresolved thread holds cannot.
A Slack edit sharing an older revision's timestamp selects the current open head
when it matches.

Success exits 0 after saving the abandonment, logs [`message-abandoned`](#message-abandoned)
and attempts the notice below. The text and history remain permanently, the
queued reaction stays, and no delivered reaction or reply reminder is added.
Later work follows its normal gates; no hold is cleared.

The command prints one line on stderr without echoing its persona argument.
Successful output names the configured persona returned by the server.

| Line | Exit | Cause and action |
|---|---|---|
| `Usage: claude-slack-channel-bots abandon-message <persona name or key> <ts>` | `2` | Arguments are missing, extra, empty or have an invalid timestamp. Supply one persona and a timestamp with six fractional digits. |
| `abandon-message: abandoned message <seq> for persona "<name>" (key=<key>); its text is kept` | `0` | Abandonment is durable; no retry is needed. |
| `abandon-message: no server is running` | `1` | The PID file is absent, unreadable, malformed or stale. Check the server's status. |
| `abandon-message: the server did not answer: <cause>` | `1` | A port-record, connection or response failure prevented a recognized answer. Check the cause below and the running server. |
| `abandon-message: the server did not confirm within 30 s; the request may still run. Check the server log before trying again.` | `1` | No answer arrived within 30 seconds. Check for `message-abandoned` before retrying. |
| `abandon-message: no persona in the running configuration has that name or key` | `1` | No configured persona matches. Use the name or key from the running server's persona lines. |
| `abandon-message: the persona is not up; nothing abandoned` | `1` | The persona is down. Follow [Triage](#triage) for its cause. |
| `abandon-message: no queued message has that ts` | `1` | No retained item matches. Check the timestamp against the item's server-log line. |
| `abandon-message: the message was already delivered; nothing abandoned` | `1` | The matching item was delivered; there is nothing to abandon. |
| `abandon-message: the message is not the head; the head has ts <head_ts>` | `1` | Another open item precedes it. Inspect the reported head before deciding whether to abandon it. |
| `abandon-message: the message was already abandoned; nothing changed` | `1` | An earlier abandonment was durable. This invocation still exits 1; no retry is needed. |
| `abandon-message: a key operation is in flight; retry after it finishes` | `1` | Delivery or lifecycle work makes the operation busy. Retry after it finishes. |
| `[slack] abandon-message: the request failed: <description>` | `1` | An unexpected CLI failure; the description is sanitized. If the server logs this line during its request handling, the CLI reports `HTTP 500`; inspect that server-log entry. |

`<cause>` is `server.port is absent`, `server.port could not be read`,
`server.port is malformed`, `server.port holds a PID or port out of range`,
`server.port was written by another process`, a sanitized connection error such as
`Error: connect ECONNREFUSED 127.0.0.1:<port>`, or `HTTP <status>` for an unexpected
answer. No response body is printed. Check the running server's
[PID and port record](../../docs/cli.md#pid-file); its `bind` must be `127.0.0.1`
or `0.0.0.0` for the command's direct loopback request to reach it.

If the server did not confirm within 30 seconds, check `server.log` before retrying: the request
may still run. There is no automatic abandonment or retry cap.

### Message not delivered

```text
:warning: *Message not delivered* — the message from U0SENDER1 for Alpha was not delivered. An operator stopped its delivery; its text is kept.
```

- **Meaning:** The operator stopped this item's delivery; its text remains saved. The notice preserves the configured persona name.
- **Cause:** A durable abandonment, reported once. Slack messages get the notice in their original conversation (and thread, when threaded), under the persona's identity; interject/cron items get it at the persona's normal destination.
- **Fix:** Delivery has stopped. Check the sender's intent before sending new work. The notice is best effort: a failed Slack post does not undo abandonment, and the server log is the confirmation if the notice is absent.

### Messages waiting

```text
:warning: *Messages waiting* — 2 message(s) for Alpha are waiting; the oldest has waited 5m. The persona is down. The messages are kept and delivered once the persona is up.
```

- **Meaning:** The persona currently cannot take queued work.
- **Cause:** One of the states listed below holds; the notice is once per episode, until the reported message is delivered or [durably abandoned by the operator](#abandoning-a-stuck-head), or CSCB reports another one.
- **Fix:** Bring the persona back up or resolve the named hold. Restore the same key if it was removed; its accepted items remain queued. Resolving an item ends its reporting episode but does not clear an independent persona hold.

States: `down`, `down at its restart limit`, `down with automatic restarts off`, `latched`, `held on invalid flags`, `held after a failed kill`, `waiting on an old life`, `waiting for its upgrade replacement`.

The persona must be up for this notice; a live bot with automatic restarts off or
at the restart limit alone does not qualify.

### Queue record unreadable

```text
:warning: *Queue record unreadable* — 2 queued message(s) for Alpha could not be read at start and will not be delivered. Their bytes are kept in `/state/queue/quarantined.jsonl`. Ask the senders to send them again.
```

- **Meaning:** The named count of queued messages could not be reconstructed at startup and will not be delivered.
- **Cause:** Unreadable journal records were quarantined. The preserved bytes and one notice per persona per server start support investigation.
- **Fix:** Keep the named quarantine file and ask the senders to send those messages again. Readable accepted records remain queued; this is distinct from a disconnected bot retaining its queue.

---

## Thread Memory reports and log lines

A persona with a `thread_hybrid` channel keeps its Joined Threads in its own Thread Memory, `<state dir>/threads/<key>.jsonl`. One seal file, `<state dir>/thread-memory-seal.json`, covers all personas.

The five notice reports below go to the persona's notice destination and to `server.log`; the log-only entries post nothing and add no startup-errors entry. Each entry describes its frequency. Reports carry channel IDs, Thread Roots, message timestamps and paths, never message text or credential values; configured names and paths remain complete except for the *Joins lost* name excerpt described below, safely quoted and Slack-escaped in notices, while untrusted error descriptions are redacted, including paths quoted inside an error.

Compaction, seal-write and hold-resolution failures each log one onset per episode, suppress repeated retry lines, then log one corresponding recovery. Later healthy operations stay silent; recurrence opens a new episode. Changed error text, retry counts or `written_but_not_synced` do not open another episode.

Compaction and hold-resolution episodes are independent per persona; the shared seal's single series uses `persona=all` and survives any persona's teardown, including a persona whose key is `all`. Per-persona teardown silently ends its own episodes; shutdown closes ordinary reporting and late ordinary events remain silent, with the final seal-failure exception described below.

These reports are for the operator: the bot is told not to act on them, even when its notice destination is a channel it reads. During an outage, `off`, `mentions` and `all` channels keep their usual delivery behavior; DMs, other personas, already known Joined Threads, @mentions and Broadcasts keep flowing. The exception is an unparked [Post Hold](#thread-memory-unreadable): everything this persona saves after it waits behind it until Slack answers the bot's post or 3 seconds pass.

Failed saves (creation or append), reads and seal writes retry in the background without new traffic: 5 seconds (`THREAD_MEMORY_RETRY_MIN_MS`), then 10, 20, 40 and at most 60 seconds (`THREAD_MEMORY_RETRY_MAX_MS`) between attempts. A retry does not post a bot message again; teardown or removal cancels that persona's retries, lookups and upload-thread reads and silently ends its open episodes, and a later bring-up starts fresh ones.

A Slack lookup for Thread Memory (a reply's parent or a thread's history) has a 15-second end-to-end deadline per attempt (`THREAD_MEMORY_LOOKUP_DEADLINE_MS`), covering queued and in-flight HTTP work; the Web client makes no retries of its own, so nothing extends it. A failed attempt retries with the same spacing, waiting longer whenever Slack's `Retry-After` asks for more, even beyond 60 seconds; long waits are chained in timers of at most `MAX_TIMER_DELAY_MS` and never end early.

There is no overall bound: a lookup retries until Slack answers it or what it serves changes (the persona's connection or the channel's state), and an answer that arrives after that changes nothing. Shutdown cancels lookups as teardown and removal do.

Examples use persona `Alpha`, key `alpha`, channel `C0123` and an `EACCES` storage error. Notice blocks show the body; Slack posts normally prefix it with `Persona "Alpha" (key=alpha): `, and `&lt;state dir&gt;` displays as `<state dir>` in Slack. The overflow examples show the complete post so its prefix is included in the bound; log paths use JSON quotes without Slack escaping.

### `thread-memory-not-saved`

```text
:warning: *Thread Memory not saved* — "Alpha" (key=alpha); channels: C0123. Could not save "&lt;state dir&gt;/threads/alpha.jsonl" (journal-append): Error code=EACCES message="permission denied". Joins are kept and will be saved once storage works. Joins from the bot's own posts are lost if CSCB stops before they are saved. Check the file's permissions and storage. If CSCB also can't save this bot's incoming messages, Slack retries each a limited number of times and can turn off the app's events. Check the app's Event Subscriptions page in Slack for disabled events; after storage works, send missing messages again.
```

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-not-saved: persona=alpha channels=["C0123"] step=journal-append path="<state dir>/threads/alpha.jsonl" Error code=EACCES message="permission denied"; joins kept, saving retried; check permissions/storage. If CSCB also can't save this bot's incoming messages, Slack retries each a limited number of times and can turn off the app's events. Check the app's Event Subscriptions page in Slack for disabled events; after storage works, send missing messages again.
  ```

  A failure holding only a server notice's own join bookkeeping opens the outage with this log-only form:

  ```text
  [slack] thread-memory-not-saved: persona=alpha channels=["C0123"] step=journal-append path="<state dir>/threads/alpha.jsonl" Error code=EACCES message="permission denied"; notice's own join bookkeeping failed; no notice posted; joins kept, saving retried; check permissions/storage. If CSCB also can't save this bot's incoming messages, Slack retries each a limited number of times and can turn off the app's events. Check the app's Event Subscriptions page in Slack for disabled events; after storage works, send missing messages again.
  ```

- **Meaning:** Joins remain in memory, still select replies and will be saved when storage works. Joins from the bot's own posts kept only in memory are lost if CSCB stops before they are saved, as `THREAD_MEMORY_OWN_POST_LOSS_WARNING` says in the notice. The episode and [Thread Memory recovered](#thread-memory-recovered) wait until Thread Memory is readable and every retained fact, including own-post intents, outcomes and joins, is saved or otherwise settled.

  A failure holding only a server notice's own join bookkeeping posts nothing and joins the existing outage; if none is open, it opens silently with one log-only line, preventing a chain of notices. A later failure involving another post or an ordinary join posts *Thread Memory not saved* once, but an outage that posted no report ends with no *Thread Memory recovered*.

  A stuck-prompt warning's failure, a failure involving both notice and other bookkeeping, or a creation failure is reported normally.
- **Cause:** The first failed append or creation step opens the episode. The `step` field is `seal-entry`, `journal-header`, `journal-append` or `marker`; the line's `path` identifies the persona's journal, including when creation failed at the shared seal entry or created marker.
- **Fix:** Check the named path's disk, mount and permissions, and the state directory for a seal-entry or marker failure. A notice whose bookkeeping failed needs no resend: saving its facts is retried once storage works, without posting the notice again.

  A graceful stop records own-post joins still kept only in memory in the shutdown seal, including when the journal is unreadable or its creation is incomplete. The next start names them in [Joins lost](#thread-memory-joins-lost) if the entry with that list was saved successfully and the seal is readable and valid. A crash cannot record that list; when the outage remained silent, only the log-only line records the notice's lost join.

  No saved incoming message needs resending just because its join was not saved; if incoming messages also cannot be saved, Slack retries only a limited number of times and may disable events, so check the app's **Event Subscriptions** and follow [Message not saved](#message-not-saved).

### `thread-memory-unreadable`

```text
:warning: *Thread Memory unreadable* — "Alpha" (key=alpha); channels: C0123. Cannot read "&lt;state dir&gt;/threads/alpha.jsonl". Replies in this bot's threads are saved and wait until Thread Memory can be read. Joins from the bot's own posts are lost if CSCB stops before they are saved. If CSCB also can't save this bot's incoming messages, Slack retries each a limited number of times and can turn off the app's events. Check the app's Event Subscriptions page in Slack for disabled events; after storage works, send missing messages again. Fix the file's permissions or storage. To start this bot's Thread Memory empty, stop CSCB, move the journal aside and start CSCB again; a Thread Memory changed while stopped report follows, and Joins lost names waiting replies to send again.
```

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-unreadable: persona=alpha channels=["C0123"] path="<state dir>/threads/alpha.jsonl" Error code=EACCES message="permission denied"; replies saved and waiting; fix permissions/storage, or stop CSCB, move the journal aside and start again. If CSCB also can't save this bot's incoming messages, Slack retries each a limited number of times and can turn off the app's events. Check the app's Event Subscriptions page in Slack for disabled events; after storage works, send missing messages again.
  ```

  ```text
  [slack] thread-memory-unreadable: persona=alpha channels=["C0123"] path="" journal missing on retry; Thread Memory stays unknown until the next start; waiting replies remain saved
  ```

- **Meaning:** Thread Memory is unknown. Replies whose selection needs it are saved as Memory Holds and acknowledged, waiting for the read.

  A reply in a thread that one of the bot's still-pending own posts could put the bot in is saved and acknowledged as a Post Hold instead, and everything this persona saves later waits behind that Post Hold, while other personas keep flowing. The Post Hold is delivered once Slack confirms the post in that thread, after 3 seconds (`THREAD_REPLY_HOLD_MS`) without that answer, or when CSCB starts again or the persona is brought up again; if the post failed or went to another thread first, it is parked as a Memory Hold, waiting for the read while later messages pass it.

  Apart from that, known joins and the independent traffic listed above keep working. The first successful read judges pending joins, attempts to release or withdraw each Memory Hold, then saves joins kept meanwhile; a failed hold-resolution write retries separately, and the outage stays open until retained Thread Memory work is settled.

  The bot's own posts made while the journal is unreadable keep their joins only in memory; `THREAD_MEMORY_OWN_POST_LOSS_WARNING` warns that stopping before saving loses them. The first successful read does not end the episode or post *Thread Memory recovered* until those joins and their retained intents and outcomes are saved or otherwise settled.
- **Cause:** A journal read fails at start or bring-up. Reads retry in the background; if a retry finds the journal gone, the second line above is logged once, with `path=""`, and no second notice: read retries stop, Thread Memory stays unknown, nothing creates or appends that journal, and unresolved Memory Holds stay held until the next start.
- **Fix:** Restore the journal's permissions or storage. To start this persona's Thread Memory empty, stop CSCB, move the journal aside and start CSCB again; *Thread Memory changed while stopped* follows, and *Joins lost* names withdrawn waiting replies to send again. If incoming storage also fails, check the app's **Event Subscriptions** for disabled events and follow [Message not saved](#message-not-saved); do not move the journal while CSCB is running.

### `thread-memory-joins-lost`

Threads only:

```text
:warning: *Joins lost* — "Alpha" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot.
Thread: C0123 / 1700000000.000001.
```

Withdrawn messages only:

```text
:warning: *Joins lost* — "Alpha" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot.
Send again: C0123 / 1700000001.000001.
```

Quarantined lines with no readable thread identity:

```text
:warning: *Joins lost* — "Alpha" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot. 2 quarantined line(s) have no readable thread identity.
```

Threads, withdrawn messages and unreadable lines together:

```text
:warning: *Joins lost* — "Alpha" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot. 2 quarantined line(s) have no readable thread identity.
Thread: C0123 / 1700000000.000001.
Send again: C0123 / 1700000001.000001.
```

An own-post lookup naming two possible threads:

```text
:warning: *Joins lost* — "Alpha" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot.
Thread: C0123 / 1700000000.000001.
Thread: C0123 / 1700000000.000002.
```

An own-post lookup that cannot name a thread, including a permanent Slack refusal, or an upload-thread read Slack refused or answered unusably:

```text
:warning: *Joins lost* — "Alpha" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot.
The thread for a post by the bot in C0123 couldn't be found.
```

A complete overflow post for 120 thread entries retains 105 complete entries and counts the remaining 15:

```text
Persona "Alpha…" (key=alpha): :warning: *Joins lost* — "Alpha…" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot.
Thread: C0123 / 1700000000.000001.
Thread: C0123 / 1700000000.000002.
Thread: C0123 / 1700000000.000003.
Thread: C0123 / 1700000000.000004.
Thread: C0123 / 1700000000.000005.
Thread: C0123 / 1700000000.000006.
Thread: C0123 / 1700000000.000007.
Thread: C0123 / 1700000000.000008.
Thread: C0123 / 1700000000.000009.
Thread: C0123 / 1700000000.000010.
Thread: C0123 / 1700000000.000011.
Thread: C0123 / 1700000000.000012.
Thread: C0123 / 1700000000.000013.
Thread: C0123 / 1700000000.000014.
Thread: C0123 / 1700000000.000015.
Thread: C0123 / 1700000000.000016.
Thread: C0123 / 1700000000.000017.
Thread: C0123 / 1700000000.000018.
Thread: C0123 / 1700000000.000019.
Thread: C0123 / 1700000000.000020.
Thread: C0123 / 1700000000.000021.
Thread: C0123 / 1700000000.000022.
Thread: C0123 / 1700000000.000023.
Thread: C0123 / 1700000000.000024.
Thread: C0123 / 1700000000.000025.
Thread: C0123 / 1700000000.000026.
Thread: C0123 / 1700000000.000027.
Thread: C0123 / 1700000000.000028.
Thread: C0123 / 1700000000.000029.
Thread: C0123 / 1700000000.000030.
Thread: C0123 / 1700000000.000031.
Thread: C0123 / 1700000000.000032.
Thread: C0123 / 1700000000.000033.
Thread: C0123 / 1700000000.000034.
Thread: C0123 / 1700000000.000035.
Thread: C0123 / 1700000000.000036.
Thread: C0123 / 1700000000.000037.
Thread: C0123 / 1700000000.000038.
Thread: C0123 / 1700000000.000039.
Thread: C0123 / 1700000000.000040.
Thread: C0123 / 1700000000.000041.
Thread: C0123 / 1700000000.000042.
Thread: C0123 / 1700000000.000043.
Thread: C0123 / 1700000000.000044.
Thread: C0123 / 1700000000.000045.
Thread: C0123 / 1700000000.000046.
Thread: C0123 / 1700000000.000047.
Thread: C0123 / 1700000000.000048.
Thread: C0123 / 1700000000.000049.
Thread: C0123 / 1700000000.000050.
Thread: C0123 / 1700000000.000051.
Thread: C0123 / 1700000000.000052.
Thread: C0123 / 1700000000.000053.
Thread: C0123 / 1700000000.000054.
Thread: C0123 / 1700000000.000055.
Thread: C0123 / 1700000000.000056.
Thread: C0123 / 1700000000.000057.
Thread: C0123 / 1700000000.000058.
Thread: C0123 / 1700000000.000059.
Thread: C0123 / 1700000000.000060.
Thread: C0123 / 1700000000.000061.
Thread: C0123 / 1700000000.000062.
Thread: C0123 / 1700000000.000063.
Thread: C0123 / 1700000000.000064.
Thread: C0123 / 1700000000.000065.
Thread: C0123 / 1700000000.000066.
Thread: C0123 / 1700000000.000067.
Thread: C0123 / 1700000000.000068.
Thread: C0123 / 1700000000.000069.
Thread: C0123 / 1700000000.000070.
Thread: C0123 / 1700000000.000071.
Thread: C0123 / 1700000000.000072.
Thread: C0123 / 1700000000.000073.
Thread: C0123 / 1700000000.000074.
Thread: C0123 / 1700000000.000075.
Thread: C0123 / 1700000000.000076.
Thread: C0123 / 1700000000.000077.
Thread: C0123 / 1700000000.000078.
Thread: C0123 / 1700000000.000079.
Thread: C0123 / 1700000000.000080.
Thread: C0123 / 1700000000.000081.
Thread: C0123 / 1700000000.000082.
Thread: C0123 / 1700000000.000083.
Thread: C0123 / 1700000000.000084.
Thread: C0123 / 1700000000.000085.
Thread: C0123 / 1700000000.000086.
Thread: C0123 / 1700000000.000087.
Thread: C0123 / 1700000000.000088.
Thread: C0123 / 1700000000.000089.
Thread: C0123 / 1700000000.000090.
Thread: C0123 / 1700000000.000091.
Thread: C0123 / 1700000000.000092.
Thread: C0123 / 1700000000.000093.
Thread: C0123 / 1700000000.000094.
Thread: C0123 / 1700000000.000095.
Thread: C0123 / 1700000000.000096.
Thread: C0123 / 1700000000.000097.
Thread: C0123 / 1700000000.000098.
Thread: C0123 / 1700000000.000099.
Thread: C0123 / 1700000000.000100.
Thread: C0123 / 1700000000.000101.
Thread: C0123 / 1700000000.000102.
Thread: C0123 / 1700000000.000103.
Thread: C0123 / 1700000000.000104.
Thread: C0123 / 1700000000.000105.
15 more thread/message entry(s); see the server log for all identifiers.
```

For a configured name of 2,100 `A` characters, the complete post uses the same excerpt in prefix and body:

```text
Persona "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA…" (key=alpha): :warning: *Joins lost* — "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA…" (key=alpha) is no longer in the listed threads. A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot.
Thread: C0123 / 1700000000.000001.
```

- **Line:** The mixed example logs the full persona name and every identifier:

  ```text
  [slack] thread-memory-joins-lost: persona=alpha threads=[channel=C0123 root=1700000000.000001] messages=[channel=C0123 ts=1700000001.000001] unreadable_lines=2 bot no longer in these threads; a new @mention puts it back; send each listed message again if meant for the bot bot="Alpha" (key=alpha)
  ```

  A lookup with named threads logs:

  ```text
  [slack] thread-memory-joins-lost: persona=alpha threads=[] messages=[] unreadable_lines=0 own_posts=[channel=C0123 threads=["1700000000.000001","1700000000.000002"] cause=several] bot no longer in these threads; a new @mention puts it back; send each listed message again if meant for the bot bot="Alpha" (key=alpha)
  ```

  A permanent refusal with no named thread logs:

  ```text
  [slack] thread-memory-joins-lost: persona=alpha threads=[] messages=[] unreadable_lines=0 own_posts=[channel=C0123 threads=[] cause=not_in_channel] bot no longer in these threads; a new @mention puts it back; send each listed message again if meant for the bot bot="Alpha" (key=alpha)
  ```

- **Meaning:** Each loss is reported once: one read's quarantined lines, one resolution's durably withdrawn Memory Holds, one own-post lookup or upload-thread read that could not settle the bot's thread, or one persona's list of own-post joins kept only in memory at a graceful stop. A quarantine and the holds it causes can therefore produce two posts at one start; lost threads are treated as threads the bot is not in unless a readable or kept join names them. A reply that arrived while Thread Memory could be read and was held for the bot's own post isn't reported if it is withdrawn because that post failed or went to another thread: the bot isn't in that thread.

  A graceful stop records those own-post joins' channels and Thread Roots in the seal, including confirmed posts still waiting for a channel decision whose intents were never saved. When the journal is unreadable or its creation is incomplete, the entry stays running and marks the list as written at graceful shutdown; it certifies no store ID or last record number.

  If the entry with that list was saved successfully and the seal is readable and valid at the next start, the start names its list as one loss, using the threads-only notice and line above. A running entry also produces [Thread Memory changed while stopped](#thread-memory-changed-while-stopped) with the unclean-stop wording. A successful start write drops the list, so later starts do not name it again; a crash writes no shutdown list.

  An own-post lookup follows an own post whose outcome is unknown, because CSCB stopped before Slack's answer or before saving its join, or the call ended without an answer. CSCB reads the channel's or thread's history in the background to find it; each lost lookup is reported on its own.

  An upload-thread read follows a file the bot uploaded as a new channel message, which Slack confirmed: CSCB reads the channel's history for the bot's own message sharing that file, to learn which thread it started. When Slack refuses that read for good or answers it unusably, the upload was still made and only the bot's place in that file's thread is lost, so the post names the channel only.
- **Cause:** Unreadable journal lines other than an invalid final line, or waiting replies that cannot be matched to a join when Memory Holds are resolved. A lone torn final line is an append that was never saved and gets no *Joins lost* report; its incoming queue record recovers the join.

  A sealed loss means CSCB stopped gracefully before saving own-post joins whose intents were never saved. If that seal is unreadable or invalid at the next start, its list cannot name these joins; the seal is treated as having no entries, giving this persona [Thread Memory changed while stopped](#thread-memory-changed-while-stopped) instead.

  For an own-post lookup, `cause=several` means several of the bot's messages match; `cause=unmatched` means its messages are present but none matches. Otherwise Slack permanently refused the read, for example `channel_not_found`, `not_in_channel`, `is_archived` or `missing_scope`, refused credentials such as `invalid_auth`, or lost channel access; an unusable answer can instead give `rejected` or `malformed`. An upload-thread read is reported for every one of these answers, `rejected` and `malformed` included, and also for `thread_not_found` or `message_not_found`, because it reads no parent; it is never reported as `several` or `unmatched`.

  Transient failures, rate limits and attempt timeouts post nothing and retry as the lookup bounds above describe. A missing parent (`thread_not_found` or `message_not_found`), a stale Channel Stamp after leaving `thread_hybrid` or changing its shared identity, and a lookup's complete history with no remaining message of the bot's own close silently; a unique match joins silently.

  An upload whose own share message isn't in the history yet posts nothing and is read again from the first page with the same spacing and no limit, until the share appears in the history or as the bot's own message event, or the Channel Stamp goes stale. If CSCB stops or the persona is torn down first, the next start's or bring-up's own-post lookup settles it. Lookups and upload-thread reads wait while Thread Memory is unreadable, the connection is down or the Channel Stamp is undecided.
- **Fix:** A new @mention in a thread puts the bot back in it. Send each listed message again if it was meant for the bot, and use `server.log` for all identifiers when the post gives a count of the rest.

  A lost own-post join by itself needs no resend of the bot's post: `Send again` lists withdrawn incoming messages. For a permanent refusal with `not_in_channel`, invite the persona's app to the channel (`/invite @<app name>`, as in [`persona-destination-failed`](#persona-destination-failed)); for `channel_not_found`, check the channel still exists, then invite the app if it is private; for `is_archived`, unarchive the channel or remove its entry from the persona's `channels` and confirm the pending change (see [Confirming a pending change](#confirming-a-pending-change)). For other permanent refusals, follow the entries for [app scopes and installation](../setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install), [re-installation](#fixed-on-slacks-side-same-tokens) or [refused credentials](#persona-credentials-refused), according to the cause.

`THREAD_MEMORY_NOTICE_MAX_CHARS` is 4,000 characters for the complete Slack-escaped *Joins lost* post, prefix and any count footer included. It first uses the full name and all identifiers unchanged; only on overflow does it use the same first-64-character-plus-ellipsis name excerpt in prefix and body, without splitting a Unicode character or Slack escape, then recount after escaping.

If that still does not fit, it keeps complete identifier lines in order and replaces the rest with the exact omitted count and server-log pointer, retaining the fixed advice and unreadable-line count. Even a short name gets the ellipsis when this overflow form is needed, as `Alpha…` above shows; the configuration name is unchanged, and the uncapped log always keeps the full name and all identifiers.

### `thread-memory-changed-while-stopped`

Changed wording:

```text
:warning: *Thread Memory changed while stopped* — "Alpha" (key=alpha); channels: C0123. Some Joined Threads may be missing, or may be ones the bot should have forgotten. CSCB uses the Thread Memory it found. Check the threads the bot should be in; a new @mention puts it back in a thread.
```

Unclean wording:

```text
:warning: *Thread Memory changed while stopped* — "Alpha" (key=alpha); channels: C0123. CSCB has no clean-shutdown record for this bot's Thread Memory, so it can't tell whether Thread Memory changed. CSCB uses the Thread Memory it found. Check the threads the bot should be in; a new @mention puts it back in a thread.
```

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-changed-while-stopped: persona=alpha channels=["C0123"] case=journal-missing wording=changed Joined Threads may be missing or ones the bot should have forgotten; check threads, a new @mention puts the bot back
  ```

  ```text
  [slack] thread-memory-changed-while-stopped: persona=alpha channels=["C0123"] case=unclean-stop wording=unclean no clean-shutdown record for this bot's Thread Memory; cannot tell whether Thread Memory changed; check threads, a new @mention puts the bot back
  ```

- **Meaning:** CSCB uses the Thread Memory it found, but cannot guarantee that its Joined Threads match what should remain. This report appears at most once per persona per server run, whether detected at start or on the first successful read; a later matching observation does not post again.
- **Cause:** The first applicable case below supplies `case` and `wording`. The two line forms above differ only in those fields and the fixed explanation for changed versus unclean.
- **Fix:** Check the threads the bot should be in; a new @mention puts it back in a thread. Never delete Thread Memory files to clear the report.

| `case` | What was found | `wording` |
| --- | --- | --- |
| `unclean-stop` | The previous seal does not record a clean shutdown for this persona. | `unclean` |
| `journal-missing` | The seal names Thread Memory whose journal is missing or has no created store. | `changed` |
| `journal-changed` | The journal's store identity differs or its last record number is lower than the seal records. | `changed` |
| `entry-missing` | A journal is present but the seal has no entry for it. | `changed` |
| `hybrid-without-store` | A persona has a `thread_hybrid` channel, a seal existed, but neither its journal nor its seal entry is present. | `unclean` if a previous seal entry does not certify a clean shutdown; otherwise `changed` |
| `marker-without-store` | The saved created marker says Thread Memory existed, but its journal and seal entry are absent. | `changed` |
| `queue-changed` | After a recorded clean stop, the queue journal's identity or contents differ from what the seal saved. | `changed` |

A first successful read can reveal `journal-missing` or `journal-changed` that an unreadable journal concealed. A first start with no earlier store or seal does not report a change.

Restoring the entire state directory can go undetected when its Thread Memory journals, clean seal and queues remain mutually consistent and the restore preserves the file identities the seal checks. Copying a queue whose identity differs from the clean seal's record is detected even if its contents are unchanged.

### `thread-memory-recovered`

```text
:white_check_mark: *Thread Memory recovered* — "Alpha" (key=alpha); channels: C0123. Thread Memory can be read and every kept join is saved.
```

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-recovered: persona=alpha channels=["C0123"] Thread Memory readable; every kept join saved
  ```

- **Meaning:** Thread Memory is readable, its journal is not missing and every retained fact, including the bot's own-post intents, outcomes and joins, and every creation step is saved. If both not-saved and unreadable episodes are open, one recovered post and line close them together after the last outstanding work settles, provided at least one posted its report; healthy observations without an open outage and outages that posted no report produce no recovered post or line.
- **Cause:** A successful read or save, or a later decision about pending joins, settles the outage. A join still awaiting a channel decision keeps it open; current joins must be saved durably, while stale joins no longer needed by a held reply can be discarded, allowing recovery without an append. Background saving continues without new traffic after a pending decision becomes available, and that decision does not advance an existing retry deadline.
- **Fix:** No action is needed. This report confirms Thread Memory recovery, not that every held reply's separate queue resolution has been saved; a [holds-not-resolved](#thread-memory-holds-not-resolved) failure still needs its own storage fix.

### `thread-memory-quarantined`

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-quarantined: persona=alpha lines=2 invalid_final_lines=1 path="<state dir>/threads/alpha.unreadable-2026-10-30T00-00-00.000Z" invalid lines quarantined; an invalid final line has no Joins lost report
  ```

- **Meaning:** No notice is posted for this label. `lines` counts quarantined lines and `invalid_final_lines` counts invalid final lines; their original bytes are kept in `<state dir>/threads/<key>.unreadable-<UTC start time>`, with colons in the timestamp replaced by hyphens.
- **Cause:** A journal read found invalid records. Other damaged lines can separately cause *Joins lost*; a lone torn final line is an append that was never saved, so the incoming queue record recovers its join and no *Joins lost* is posted for that line.
- **Fix:** Keep the quarantine file for investigation and check the journal's disk and storage. Readable joins remain usable; follow [Joins lost](#thread-memory-joins-lost) for any separately reported losses.

### `thread-memory-compaction-failed`

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-compaction-failed: persona=alpha step=journal-rewrite path="<state dir>/threads/alpha.jsonl" Error code=EACCES message="permission denied"; compaction not confirmed; journal retained, retried at maintenance
  ```

- **Meaning:** Nothing is posted. `step=journal-rewrite` identifies a compaction that could not be confirmed; the journal is retained and compaction is retried at maintenance.
- **Cause:** Rewriting or durably saving the compacted journal failed. The failure does not clear known joins or wait on another persona; maintenance runs hourly (`QUEUE_COMPACT_INTERVAL_MS`).
- **Fix:** Check the named journal's disk, mount and permissions. Leave it in place for the next maintenance attempt; [`thread-memory-compaction-recovered`](#thread-memory-compaction-recovered) confirms recovery.

### `thread-memory-compaction-recovered`

- **Line:** One recovery line follows an open compaction-failure episode:

  ```text
  [slack] thread-memory-compaction-recovered: persona=alpha path="<state dir>/threads/alpha.jsonl" journal compaction confirmed
  ```

- **Meaning:** Journal compaction for this persona is confirmed. This metadata-only server-log line posts no Slack notice and adds no startup-errors entry.
- **Cause:** After [`thread-memory-compaction-failed`](#thread-memory-compaction-failed), a durable rewrite or a maintenance completion proved to leave the journal unchanged succeeded. A guard return, unreadable memory, dry run, cancellation or a seal-write result does not confirm compaction.
- **Fix:** No operator repair is needed for this recovery. Separate memory, seal or hold-resolution failures retain their own remedies; this is distinct from the [`Thread Memory recovered`](#thread-memory-recovered) notice.

### `thread-memory-removal-failed`

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-removal-failed: persona=alpha step=journal-unlink path="<state dir>/threads/alpha.jsonl" Error code=EACCES message="permission denied"; removal retried at next start
  ```

- **Meaning:** Nothing is posted. `step` names the unfinished removal: `journal-unlink`, `seal-entry` or `marker`; `path` identifies the persona's journal for all three steps. Remaining removal work is retried at the next start.
- **Cause:** Removal could not durably delete the journal, remove the shared seal entry or clear the saved created marker. The persona's retries are cancelled before removal.
- **Fix:** Restore permissions and storage for the named journal and state directory, then let the next start finish removal. Keep any remaining files in place; successful removal logs no line.

### `thread-memory-seal-unreadable`

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-seal-unreadable: persona=all path="<state dir>/thread-memory-seal.json" Error code=EACCES message="permission denied"; seal treated as having no entries
  ```

  ```text
  [slack] thread-memory-seal-unreadable: persona=all path="<state dir>/thread-memory-seal.json" Error message="Invalid Thread Memory seal"; seal treated as having no entries
  ```

- **Meaning:** Nothing is posted for this label. `persona=all` identifies the shared seal, whose unreadable or invalid contents count as having no entries; CSCB rebuilds its running entries after load and rewrites the seal when there is Thread Memory to record.
- **Cause:** The seal could not be read, parsed or validated. Separate *Thread Memory changed while stopped* reports may follow for personas whose earlier state cannot be verified.
- **Fix:** Check the named seal's disk, mount and permissions and preserve damaged bytes for investigation. Follow any separate changed-while-stopped report; a failed replacement write follows the next entry's retries.

### `thread-memory-seal-not-saved`

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-seal-not-saved: persona=all written_but_not_synced=false path="<state dir>/thread-memory-seal.json" Error code=EACCES message="permission denied"; seal write retried
  ```

  ```text
  [slack] thread-memory-seal-not-saved: persona=all written_but_not_synced=true path="<state dir>/thread-memory-seal.json" Error code=EACCES message="permission denied"; seal write retried
  ```

- **Meaning:** Nothing is posted for this label. `persona=all` identifies the shared seal; `written_but_not_synced=true` means the write happened but durability was not confirmed, which still counts as a failure.
- **Cause:** Writing or syncing the seal failed. One shared retry series uses the 5-to-60-second spacing above without stopping any persona's intake, delivery or independent Thread Memory retries; a new journal waiting for its seal entry keeps its joins in memory meanwhile.
- **Fix:** Check the named seal's disk, mount and permissions; [`thread-memory-seal-saved`](#thread-memory-seal-saved) confirms recovery. One final failed or unsynced shutdown write logs this line after ordinary episodes close, even if an earlier onset already logged. That final line promises no retry after exit, and the next start may report [*Thread Memory changed while stopped*](#thread-memory-changed-while-stopped) because clean-shutdown evidence was not saved.

### `thread-memory-seal-saved`

- **Line:** One recovery line follows the shared seal's open failure episode:

  ```text
  [slack] thread-memory-seal-saved: persona=all path="<state dir>/thread-memory-seal.json" seal write confirmed
  ```

- **Meaning:** The shared seal is durably saved. This metadata-only server-log line posts no Slack notice and adds no startup-errors entry; it covers the one seal shared by all personas.
- **Cause:** An actual durable seal write succeeded after [`thread-memory-seal-not-saved`](#thread-memory-seal-not-saved). A skipped request, cancellation or a write whose sync failed does not recover the episode; another persona's teardown cannot clear it.
- **Fix:** No operator repair is needed for this recovery. It does not certify journal compaction, hold resolution or the separate [`Thread Memory recovered`](#thread-memory-recovered) notice's readable-memory/every-kept-join-saved condition.

### `thread-memory-holds-not-resolved`

- **Line:** The log uses the following form (both forms where shown):

  ```text
  [slack] thread-memory-holds-not-resolved: persona=alpha step=resolution-append Error code=EACCES message="permission denied"; Memory Hold resolution not saved, retried
  ```

- **Meaning:** Nothing is posted. `step=resolution-append` means the decision to release or withdraw Memory Holds could not be saved in that persona's queue journal; those replies remain unresolved meanwhile.
- **Cause:** The resolution write failed. CSCB retries that persona's resolution without new traffic, with waits of 10, 30, 60, 120, 300 and then 900 seconds (`RETYPE_BACKOFF_MS`); this is separate from Thread Memory's read/save retry spacing.
- **Fix:** Check `<state dir>/queue/<key>.jsonl` and its disk, mount and permissions. [`thread-memory-holds-resolved`](#thread-memory-holds-resolved) confirms saved decisions; let them release eligible replies, and resend only messages a subsequent *Joins lost* report lists as withdrawn.

### `thread-memory-holds-resolved`

- **Line:** One recovery line follows this persona's open hold-resolution failure episode:

  ```text
  [slack] thread-memory-holds-resolved: persona=alpha step=resolution-append Memory Hold resolution saved
  ```

- **Meaning:** The requested Memory Hold decisions, including withdrawals, are durable. This metadata-only server-log line posts no Slack notice and adds no startup-errors entry; it does not certify preparation or delivery, or that every other hold is resolved.
- **Cause:** A nonempty requested batch completed durably after [`thread-memory-holds-not-resolved`](#thread-memory-holds-not-resolved), before released replies' preparation finishes. An empty or unknown pass, pending durability, cancellation or another operation's success cannot recover that episode.
- **Fix:** No operator repair is needed for this recovery. Follow any separate [release preparation failure](#memory-hold-release-preparation-failed); the [`Thread Memory recovered`](#thread-memory-recovered) notice has its own readable-memory/every-kept-join-saved meaning.

### Memory Hold release preparation failed

- **Line:** The same preparation-failure form used for live intake is logged once per failed callback, with safely described detail:

  ```text
  [slack] persona-routing: post-accept preparation failed<safe detail>
  ```

- **Meaning:** Preparation of a released reply threw or rejected after its hold decision was durable. This server-log-only error neither undoes resolution nor certifies delivery; other released replies and later resolutions continue independently.
- **Cause:** A release's preparation callback failed. The safe detail uses the live preparation error's classification and redaction; this error opens no hold-resolution retry or recovery episode and posts no notice or startup-errors entry of its own.
- **Fix:** Investigate the safely described preparation failure and check the reply's queue/delivery state before taking action. A separate [`thread-memory-holds-not-resolved`](#thread-memory-holds-not-resolved) needs its storage remedy; this line alone gives no automatic resend or preparation-retry instruction.

---

## Shared channel state reports

These reports cover a persona's channels in the one shared channel list, `config.json.last-applied`, and its verified channel membership. Each report goes to the persona's notice destination and to `server.log` as one `[slack]` line, once per episode.

A worse cause or evidence posts once more; channels found later join the open episode without another post or line. Staging a restoration inside either open episode logs its new case without another post.

A notice names at most 20 channels (`SHARED_STATE_NOTICE_MAX_CHANNELS`), then counts the rest; its line lists every channel in that report. Reports carry persona keys, channel IDs, paths and safe error codes, never message text or credentials. Examples use persona `Alpha`, key `alpha`, channel `C0123` and an `EACCES` suffix when present; notice blocks show the body, normally prefixed with `Persona "Alpha" (key=alpha): `, and `&lt;state dir&gt;` displays as `<state dir>` in Slack.

Affected undecidable intake stays held and unacknowledged. Unaffected channels and DMs, other personas and already accepted queues keep working; a staged repair lists membership readiness separately from Channel Stamp-dependent reply holds. Otherwise eligible @mentions, Broadcasts and other intake independent of those stamps continue. Reporting changes no hold, acknowledgement, write or recovery.

Slack retries an unacknowledged event only a limited number of times: a message never accepted may be lost and should be sent again; follow [Message not saved](#message-not-saved) to check the app's **Event Subscriptions** for disabled events.

When the notice destination channel is affected, including a whole-persona outage, the report still goes once through that destination's usual hold and its line is still written. Failed posts retry through the destination hold, which logs [`persona-destination-failed`](#persona-destination-failed); they create no second report or report about the notice. The report line is written even when the notice is muted.

Teardown and removal end open episodes silently; later bring-up starts fresh ones. A persona withheld from bring-up by an unfinished reviewed retirement logs at detection and receives its queued notice once it can post.

These failures post no additional report:

- A start refused for an unreadable, invalid or unwritable last-applied record: no persona is connected, and the refusal and [`reload-shared-recovery`](#reload-shared-recovery) preview already reach the operator.
- A definite failed or stale bot attempt or write, or a stale configuration apply, that leaves trustworthy state: its tool result or line already explains the outcome. A confirmed configuration apply that fails definitely instead posts *Configuration change not applied*; see [`reload-record-write-failed`](#reload-record-write-failed).
- A pending or unresolved `set_channel_delivery` attempt, or a strict-mode tool refusal: its tool result explains it. Untrustworthy state behind an unresolved attempt still produces *Channel state unresolved*.
- Membership evidence faults before the persona's scan run has ended, including conflicting history while the scan is running or only requested, and scan problems `transport` or `superseded`. Transport means Slack is unreachable, so the notice could not be posted either; a superseded scan supplies no current conclusion. Existing [`channel-membership-inventory-incomplete`](#channel-membership-inventory-incomplete) and related membership lines remain available.

### `shared-state-unresolved`

```text
:warning: *Channel state unresolved* — "Alpha" (key=alpha); channels: C0123. Shared channel authority: "&lt;state dir&gt;/config.json.last-applied" (EACCES). A shared-state write was renamed but not synced. CSCB finishes it at its next configuration checks once the state directory can be synced. Check the disk and filesystem. If the file changes meanwhile, existing recovery can still finish when the exact pending bytes return and synchronization succeeds. If that recovery cannot finish, use reviewed restoration, or explicit replacement when restoration is impossible, as the debugging skill's reload-shared-recovery entry describes, then restart. Messages there stay held. Other channels and personas, and already accepted queues, keep working. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

For `evidence-changed`, `retirement-unresolved` and channel-specific `not-saved`, the opening, held-message text and retry warning stay the same; the problem and action sentences are:

- `evidence-changed`: The file no longer holds what CSCB wrote, so CSCB won't guess. Preserve the evidence. Existing recovery can still finish without restarting when the exact pending bytes return and synchronization succeeds. If that recovery cannot finish, use reviewed restoration, or explicit replacement when restoration is impossible, as the debugging skill's reload-shared-recovery entry describes, then restart. Choices that cannot be restored are lost and must be set again.
- `retirement-unresolved`: A confirmed change's persona retirement could not be finished or undone. CSCB retries at each configuration check. Check the state directory's disk; the retirement must be recovered before affected intake resumes.
- `not-saved`: CSCB could not save membership evidence for these channels. It retries reconciliation in the background. Check the state directory's disk; retries cannot restore events Slack no longer sends.

When a scan ends with a storage failure and no unresolved channels can be enumerated, the `not-saved` inventory form lists known channels rather than claiming they are all held. This can follow a failed observation of a newly discovered channel or a failed inventory commit; verified usable channels continue, while only intake depending on missing membership evidence stays held and unacknowledged.

```text
:warning: *Channel state unresolved* — "Alpha" (key=alpha); membership inventory incomplete; known channels: C0123. Shared channel authority: "&lt;state dir&gt;/config.json.last-applied" (EACCES). CSCB could not save a complete membership inventory. It retries reconciliation in the background. Check the state directory's disk; retries cannot restore events Slack no longer sends. Verified usable channels keep working. Only intake depending on missing membership evidence stays held and unacknowledged. Recovery requires a complete membership inventory. Other channels and personas, and already accepted queues, keep working. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

A staged restoration lists channels with decided membership separately from channels whose membership is unresolved. These lists describe membership readiness only: decided membership can still be ineligible, and thread-dependent replies in `thread_hybrid` channels remain held and unacknowledged while their Channel Stamps are undecided. Otherwise eligible @mentions, Broadcasts and other stamp-independent intake continue:

```text
:warning: *Channel state unresolved* — "Alpha" (key=alpha); all its channels; repair pending. Shared channel authority: "&lt;state dir&gt;/config.json.last-applied" (EACCES). A reviewed restoration is staged. Restart CSCB to review and confirm it; staging alone does not complete the repair. Repair is pending for this persona. Membership decided: C0123. Membership unresolved (intake held): C0456. These lists describe membership readiness only. Thread-dependent replies in thread_hybrid channels stay held and unacknowledged while Channel Stamps are undecided. Otherwise eligible @mentions, Broadcasts and other intake independent of Channel Stamps continue. Other channels and personas, and already accepted queues, keep working. Only messages whose intake is held remain unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

With identical membership projections, the unresolved-membership list can be empty while thread-dependent replies remain held. The status sentences are:

```text
Repair is pending for this persona. Membership decided: C0123, C0456. Membership unresolved (intake held): none. These lists describe membership readiness only. Thread-dependent replies in thread_hybrid channels stay held and unacknowledged while Channel Stamps are undecided. Otherwise eligible @mentions, Broadcasts and other intake independent of Channel Stamps continue.
```

If DMs are held too, the unresolved-membership sentence ends `; DMs are held too.`. The decided and unresolved membership lists share the same 20-channel budget, reserving space for unresolved entries first. The staged form without a membership breakdown uses these problem and status sentences:

```text
A reviewed restoration is staged. Restart CSCB to review and confirm it; staging alone does not complete the repair. Messages in the affected channels stay held.
```

Every staged notice and log uses this intake-specific retry warning (`SHARED_STATE_STAGED_SLACK_RETRY_WARNING`), so it does not imply that continuing mentions or Broadcasts go unacknowledged:

```text
Only messages whose intake is held remain unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

Other scope examples replace only the opening sentence; the overflow example has 22 channels:

```text
:warning: *Channel state unresolved* — "Alpha" (key=alpha); channels: C0123, C0124, C0125, C0126, C0127, C0128, C0129, C0130, C0131, C0132, C0133, C0134, C0135, C0136, C0137, C0138, C0139, C0140, C0141, C0142 and 2 more.
```

```text
:warning: *Channel state unresolved* — "Alpha" (key=alpha); all its channels: C0123.
```

```text
:warning: *Channel state unresolved* — "Alpha" (key=alpha); channels: C0123; DMs also affected.
```

- **Line:** Each cause has its own action text. These are the channel-scoped forms, the inventory form and the staged membership-readiness form:

```text
[slack] shared-state-unresolved: persona=alpha cause=unsynced channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; finish the write at configuration checks; check disk/filesystem; if evidence changes, existing recovery can still finish when exact pending bytes return and sync succeeds; if recovery cannot finish, use reviewed restoration or explicit replacement and restart. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] shared-state-unresolved: persona=alpha cause=evidence-changed channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; preserve evidence; existing recovery can still finish without restarting when exact pending bytes return and sync succeeds; if recovery cannot finish, use reviewed restoration or explicit replacement and restart; unrestorable choices must be set again. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] shared-state-unresolved: persona=alpha cause=retirement-unresolved channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; retirement recovery retries at configuration checks; check the state directory disk. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] shared-state-unresolved: persona=alpha cause=not-saved channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; membership reconciliation retries in the background; check the state directory disk. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] shared-state-unresolved: persona=alpha cause=not-saved scope=inventory known_channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; complete membership inventory not saved; verified usable channels keep working; only intake depending on missing membership evidence stays held and unacknowledged; recovery requires a complete membership inventory; membership reconciliation retries in the background; check the state directory disk. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] shared-state-unresolved: persona=alpha cause=restoration-staged scope=all channels=["C0123","C0456"] repair_pending=true membership_decided=["C0123"] membership_held=["C0456"] path="<state dir>/config.json.last-applied" EACCES; restart to review and confirm staged restoration; channel lists describe membership readiness only; thread-dependent replies in thread_hybrid channels stay held and unacknowledged while Channel Stamps are undecided; otherwise eligible @mentions, Broadcasts and other intake independent of Channel Stamps continue. Only messages whose intake is held remain unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

  Whole-persona scope adds `scope=all` before `channels`, except the `not-saved` inventory form, which uses `scope=inventory known_channels=[...]`; affected DMs add `dm=true` after the channel list. Staging adds `repair_pending=true` and the complete `membership_decided` and `membership_held` lists. `membership_held=[]` means no listed channel has unresolved membership; it does not clear the separate hold on thread-dependent replies while Channel Stamps are undecided.

  The optional failure suffix follows the quoted path; without a failure, its following `; ` is omitted too.

- **Meaning:** The first affected channel, DM or whole-persona scope opens an episode at a write, configuration check, membership save or start check; a staged restoration opens a repair-pending episode even when its membership projections remain decided; thread-dependent replies still wait for decided Channel Stamps. The episode ends only after its cause clears, every channel it accumulated reads as decided, and its DM and whole-persona unresolved claims clear.

  The inventory form also waits for a complete scan, even if a retry makes every known channel usable. Its known-channel list does not establish that the inventory is complete or identify every held channel.
- **Cause:** `unsynced` means the write was renamed but its directory sync did not finish; `evidence-changed` means the file changed under that uncertain write. `restoration-staged` means reviewed restoration is waiting for restart review; `retirement-unresolved` means an interrupted reviewed retirement is held; `not-saved` means membership evidence could not be saved while the shared list remains readable, either an `event-not-durable` hold or an ended `storage` scan.

  Severity rises in this order: `not-saved`, `retirement-unresolved`, `unsynced`, `evidence-changed`, `restoration-staged`; staging inside an open episode is the log-only exception above. Equal or milder causes do not post again.
- **Fix:** For `unsynced`, check the named path's disk and filesystem; later configuration checks finish the exact write when the directory can sync.

  `evidence-changed` remains until existing recovery succeeds or restoration is staged; use [reviewed restoration or explicit replacement](#reload-shared-recovery) when exact recovery cannot finish, then restart, and set unrestorable choices again. Do not edit durable state by hand.

  For `restoration-staged`, restart to review and confirm; staging alone is not completion. For `retirement-unresolved`, check the state directory's disk while configuration checks retry retirement. For `not-saved`, check storage while background reconciliation retries; see [`channel-membership-storage-failed`](#channel-membership-storage-failed) and [`reload-record-write-failed`](#reload-record-write-failed).

  None of these repairs retrieves events Slack stopped retrying: send missing messages again and check **Event Subscriptions** as [Message not saved](#message-not-saved) describes.

### `membership-evidence-unresolved`

History gap (`absence-order`):

```text
:warning: *Channel membership evidence unresolved* — "Alpha" (key=alpha); channels: C0123. C0123: the bot was seen absent, but CSCB cannot tell whether that leave came before or after a choice confirmed meanwhile. Retries, reconciliation and time cannot settle this history; only reviewed recovery can, through an explicit absence replacement for the channel or reviewed restoration. Messages whose eligibility depends on this missing evidence stay held. Other channels and personas, and already accepted queues, keep working. Elapsed time does not establish missing evidence. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

For `event-history`, the per-channel evidence sentence is:

```text
C0123: a membership event conflicts with recorded history.
```

An ended scan with `deadline`:

```text
:warning: *Channel membership evidence unresolved* — "Alpha" (key=alpha); channels: C0123.  Slack's membership list could not be read in time. CSCB retries; if this continues, check Slack's status and the workspace size. Messages whose eligibility depends on this missing evidence stay held. Other channels and personas, and already accepted queues, keep working. Elapsed time does not establish missing evidence. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

Other ended-scan problems replace its problem and action sentences with the following text. The `access` example also shows the optional Slack reason and next-attempt time:

- `access`: The bot lacks a scope or channel access needed to read membership. Add the scope named in the debugging skill and reinstall; retries alone cannot fix it. Slack reason: missing_scope. Next attempt at: 1700000000000.
- `authentication`: Slack refused the bot's credentials. Fix the bot token through a confirmed configuration change; retries alone cannot fix it.
- `installation-unverified`: CSCB could not verify the app installation. Check the installation and its credentials; retries alone cannot fix it.
- `malformed-page`: Slack returned a membership page CSCB cannot read. CSCB retries; the incomplete page establishes no missing fact.
- `current-membership-missing`: A complete scan still left current membership undecided for these channels. CSCB retries; check the debugging skill's current-membership-missing entry.
- `eligibility-missing`: A complete scan still left channel eligibility undecided. CSCB retries; check the debugging skill's eligibility-missing entry.
- `event-order-conflict`: A complete scan still left membership event order undecided. CSCB retries; check the debugging skill's event-order-conflict entry.

- **Line:** History and ended-scan forms, including an optional safe Slack error and next-attempt time:

```text
[slack] membership-evidence-unresolved: persona=alpha cause=history channels=["C0123"] path="<state dir>/config.json.last-applied" missing_evidence=[C0123:absence-order] EACCES; history needs explicit absence replacement or reviewed restoration; retries and time cannot settle it. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] membership-evidence-unresolved: persona=alpha cause=history channels=["C0123"] path="<state dir>/config.json.last-applied" missing_evidence=[C0123:event-history] EACCES; history needs explicit absence replacement or reviewed restoration; retries and time cannot settle it. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] membership-evidence-unresolved: persona=alpha cause=scan-ended channels=["C0123"] path="<state dir>/config.json.last-applied" problem=deadline EACCES; background scans retry; restore the named access, authorization, installation or membership evidence; retries and time do not establish missing facts. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

```text
[slack] membership-evidence-unresolved: persona=alpha cause=scan-ended channels=["C0123"] path="<state dir>/config.json.last-applied" problem=access slack_error=missing_scope next_attempt_at=1700000000000 EACCES; background scans retry; restore the named access, authorization, installation or membership evidence; retries and time do not establish missing facts. Messages Slack sent to held channels while this lasted stay unacknowledged. Slack retries each only a limited number of times, so messages never accepted may be lost and should be sent again.
```

  Other scan problems replace the `problem` value above; their log action text is identical. A report can carry both `missing_evidence` and `problem`; it uses `cause=history` and the history action text.

  `missing_evidence` lists every channel and its evidence kind, uncapped; history gaps beyond the notice's displayed channels are counted with `And N more channel evidence gaps; see the server log.`. Whole-persona scope adds `scope=all`; the optional failure suffix follows the quoted path.

- **Meaning:** Once a scan has ended, missing history or an incomplete scan's missing or inaccessible evidence is reported. A request's initial `incomplete` status is not an ended scan. The episode stays open through retries and ends only when no `history-unresolved` channel remains, the latest scan is complete, and every accumulated channel has decided membership; a whole-persona claim also needs no unresolved channel remaining.
- **Cause:** History is `absence-order` when an observed absence cannot be ordered against a confirmed choice, or `event-history` when an event conflicts with recorded history. Scan problems name a deadline, inaccessible membership, refused credentials, an unverified installation, a malformed page, or current membership, eligibility or event order still missing after reading the list.

  Severity groups rise from `deadline`, `malformed-page`, `current-membership-missing`, `eligibility-missing` and `event-order-conflict`, to `access`, `authentication` and `installation-unverified`, then to either history kind. Same or lower severity stays in the open episode; a worse group posts once more only after the scan ends.
- **Fix:** Only reviewed recovery settles history: an explicit absence replacement for the channel or reviewed restoration; retries, reconciliation and time cannot. For scan problems follow the action above; `access`, `authentication` and `installation-unverified` need their named repair, not retries alone.

  See [`channel-membership-unresolved`](#channel-membership-unresolved), [`channel-membership-inventory-incomplete`](#channel-membership-inventory-incomplete) and [Membership recovery bounds](#membership-recovery-bounds) for scopes and repair limits. Elapsed time establishes no missing fact, and finite Slack retries can lose never-accepted messages; send missing messages again after repair and check **Event Subscriptions** via [Message not saved](#message-not-saved).

### `shared-state-recovered`

The `state` and `evidence` closing variants have the same notice body:

```text
:white_check_mark: *Channel state recovered* — "Alpha" (key=alpha); channels: C0123. The channel state and current membership for these channels are trustworthy again; held messages there are decided now. Slack retries are finite. Messages Slack stopped retrying meanwhile are not recovered; send missing messages again.
```

After an activated reviewed restoration or replacement (`repair`):

```text
:white_check_mark: *Channel state recovered* — "Alpha" (key=alpha); channels: C0123. The reviewed restoration or replacement is applied and this persona's current membership is verified. The channel state and current membership for these channels are trustworthy again; held messages there are decided now. Slack retries are finite. Messages Slack stopped retrying meanwhile are not recovered; send missing messages again.
```

- **Line:** The closing cause names the last episode, or reviewed repair:

```text
[slack] shared-state-recovered: persona=alpha cause=state closed=state channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; state and current membership trustworthy; held messages are decided now. Slack retries are finite; messages Slack stopped retrying are not recovered.
```

```text
[slack] shared-state-recovered: persona=alpha cause=evidence closed=evidence channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; state and current membership trustworthy; held messages are decided now. Slack retries are finite; messages Slack stopped retrying are not recovered.
```

```text
[slack] shared-state-recovered: persona=alpha cause=repair closed=repair channels=["C0123"] path="<state dir>/config.json.last-applied" EACCES; state and current membership trustworthy; held messages are decided now. Slack retries are finite; messages Slack stopped retrying are not recovered.
```

  Scope and optional failure fields follow the unresolved report's form; the closing channel list includes channels accumulated during the episode.

- **Meaning:** One recovered report follows the last open state/evidence episode's closure, under its recovered mark; an earlier-closing episode is silent. Without an onset report there is no ordinary recovery report. `state` means shared-state unresolved closed last; `evidence` means membership evidence closed last, including when both close together.
- **Cause:** Required state and membership became trustworthy. The `repair` variant is tracked only in the run whose start activated reviewed restoration or replacement; it needs a complete scan and decided channels, and may post without an onset. If that run restarts before membership is decided, the completion report is lost: the later start has only the existing `retained repair activation` log line, while any failure still open is reported as usual.
- **Fix:** No further repair is needed. Messages Slack stopped retrying meanwhile are not recovered: send missing messages again, and follow [Message not saved](#message-not-saved) to check **Event Subscriptions** for disabled events.

---

## A persona's instance runs but isn't connected

The persona is up and its Agent instance runs, but it is not connected.
The running Agent decides recovery, including after an unlaunched configured
switch and after a server restart.

For Codex, see [Codex MCP recovery](#codex-mcp-recovery).
An unknown running Agent authorizes no Agent-specific recovery or replacement
notice; ordinary agent-director row observations can resolve it. Configuration
and the MCP admission header do not identify the running Agent.

The following covered and uncovered CSCB recovery procedures apply to a
running Claude session. Accepted messages remain queued until connected.
Read `agent-director get --instance-id cscb_<key>` for `busy_send`.
When conditional covered recovery is unavailable, persona
`Alpha` (key `alpha`) gets the restart fallback:

```text
:warning: Persona "Alpha" (key=alpha) is not connected. Restart the persona with `claude-slack-channel-bots clean_restart alpha` to reconnect it. If `session_restart_delay` is 0, use `claude-slack-channel-bots clean_restart --server`. Queued messages are kept until it is connected again.
```

With a matching busy-send client and agent-director 0.19.0 or later (release
candidates included), CSCB reconnects by conditionally pausing a waiting
instance and resuming the same conversation. Busy or turn-pending refusals
retry later; no plain pause is attempted.

Startup recovery and a missing
agent-director delivery route recover this way even at
`session_restart_delay: 0`. Messages already held by agent-director keep
their original identity across resume and are not resent.

Covered recovery leaves a confirmed Agent Switch to the next Launch. If the
row already names a different Agent before the conditional pause, CSCB leaves
the running conversation untouched: no pause, resume, spawn or kill. It logs:

```text
[slack] reconnect: "Alpha" (key=alpha) agent switch from "claude" to "codex" waits for its next Launch (clean_restart alpha) — leaving the running conversation unchanged
```

For the running-Claude switch above, the restart notice is raised once,
and this recovery attempt ends without an automatic retry. The Bot stays
unconnected, with messages queued, until a real Launch applies the switch.

For that switch, run `claude-slack-channel-bots clean_restart <bot>` (name
or key), or `claude-slack-channel-bots clean_restart --server` at
`session_restart_delay: 0`. Plain `stop` then `start` keeps the waiting switch
and its running conversation.

An already-running Codex session instead follows [Codex MCP recovery](#codex-mcp-recovery).
An unsupported Row Agent permits no Agent-specific recovery or replacement notice.

An unreadable running Agent permits no MCP recovery or replacement notice;
an ordinary row observation must first identify it.

A matching pre-pause
Claude Agent proceeds through conditional recovery. After pause, a row now
identifying Codex or an unknown Agent skips MCP recovery without resuming it.

For a row still requiring CSCB recovery, the existing Agent and MCP-address
comparisons decide whether to resume or start a new conversation on the
configured Agent, logging the [Agent Fresh-Start Line](#other-lines-you-may-see)
for the latter; CSCB never resumes a row on the other Agent.

If resume instead reports `ErrNoSessionId`, `ErrJsonlNeverWritten` or
`ErrJsonlMissing`, nothing was launched: CSCB brings up the same persona fresh
on its existing instance id with its configured Agent. `ErrJsonlMissing` first runs the usual diagnosis
and posts its history-uncertainty warning only after the fresh launch succeeds;
the other two refusals have no history to lose. These definite refusals do not
enter the one-minute unconfirmed-recovery window or repeat that pause/resume.
If the fresh launch fails, ordinary launch recovery owns its retries: counted
failures retain backoff and stop at five consecutive failures with the existing
cap notice. A launch still pending is observed through its pending-only retry;
holds and latches retain their usual operator remedy. Reconnect adds no competing retry.
Held requests from the replaced conversation keep their lookup identity; only
agent-director's explicit safe-new-id result permits offering them anew.

The bundled 0.18.8 client cannot perform conditional covered reconnect.
Unsupported clients, malformed pause calls, or inconsistent coverage retain
the restart notice above and disable this reconnect attempt's automatic retry.
Follow that request with `claude-slack-channel-bots clean_restart <bot>`.
At `session_restart_delay: 0`, a named restart stops nothing: use
`claude-slack-channel-bots clean_restart --server`, which restarts the server
and all bots. See [CLI restart forms](../../docs/cli.md#claude-slack-channel-bots-clean_restart).

### Repeated conditional-pause refusals

Actual conditional-pause refusals are counted across startup and background
recovery, whether a queued delivery or the reconnect timer drives them.
After each refused attempt finishes, CSCB waits 5, 10, 20, 40, then 60 seconds;
later attempts keep that 60-second spacing while normal recovery gates permit.
The fifth refusal raises one notice at the persona's Notice Destination under
its Slack identity, keeping queued messages. It can occur even with MCP connected
when agent-director reports a missing delivery route.

The uncertainty variants (`pause_uncertain` or `exit_uncertain`) read:

```text
:warning: Persona "Alpha" (key=alpha) can't reconnect: agent-director hasn't confirmed its previous agent exited (cause=pause_uncertain), and retrying can't clear that; restart it. CSCB keeps retrying every 60 seconds and keeps queued messages.
```

The other notice variants are:

```text
:warning: Persona "Alpha" (key=alpha) can't reconnect: agent-director reported it busy or a turn pending (cause=not_waiting); if this persists, restart it. CSCB keeps retrying every 60 seconds and keeps queued messages.
:warning: Persona "Alpha" (key=alpha) can't reconnect: agent-director reported its previous pause still in progress (cause=pause_in_progress); if this persists, restart it. CSCB keeps retrying every 60 seconds and keeps queued messages.
:warning: Persona "Alpha" (key=alpha) can't reconnect: agent-director refused its conditional pause (cause=unknown); check server.log and, if this persists, restart it. CSCB keeps retrying every 60 seconds and keeps queued messages.
```

`turn_pending` uses the busy variant; `exit_uncertain` uses the uncertainty
variant. `agent_not_covered` uses the generic variant with that cause and
retains its coverage recheck/restart policy. Unrecognized native causes are
labelled `unknown`. When the name is unavailable, the reference is
`Persona persona=<key>`.

| Cause | Meaning and next step |
|---|---|
| `pause_uncertain`, `exit_uncertain` | AD has not confirmed the previous exit. This proves neither a running agent nor a completed exit; retrying cannot clear AD's standing pause uncertainty. Follow the restart remedy below. |
| `not_waiting`, `turn_pending` | AD reported a busy instance or pending turn. Allow it to settle; restart if it persists. |
| `pause_in_progress` | AD reported its previous pause still in progress. Allow it to settle; restart if it persists. Only a fresh finished instance in the same conversation permits continuation after an in-progress/uncertain pause. |
| `agent_not_covered` | AD refused covered pause. CSCB rechecks coverage; it does not gain permission to type into a covered instance. Follow any separate restart notice. |
| `unknown` | AD returned an unrecognized or malformed native pause-refusal cause. Check the surrounding log and report a persistent refusal; the label grants no automatic resume authority. |

**Restart remedy:** `restart it` means a human runs
`claude-slack-channel-bots clean_restart <bot>` (name or key).
On `session_restart_delay: 0` installs, named restart stops nothing; use
`claude-slack-channel-bots clean_restart --server`, which restarts the server
and all bots. Follow any failure reported by the command; neither the notice
nor another retry confirms exit, and the refusal bound triggers no automatic kill.

`server.log` samples the first refusal, then every fifth (5, 10, 15, …),
including the cumulative count. Example lines and transition variants:

```text
[slack] covered reconnect persona=alpha: conditional pause refused (cause=exit_uncertain, count=1); reconnect deferred; retry in 5000ms; queued messages kept
[slack] covered reconnect persona=alpha: conditional pause refused (cause=pause_uncertain, count=5); reconnect deferred; retry in 60000ms; queued messages kept
[slack] covered reconnect persona=alpha: refusal notice handed to persona notifier; refusals=5; automatic retries continue
[slack] covered reconnect persona=alpha: refusal notice muted by submitted teardown; refusals=5; automatic retries continue
[slack] covered reconnect persona=alpha: refusal episode cleared after 5 refusal(s); reason=message="conditional pause completed"
```

Handoff means the notifier owns delivery, not that Slack received the post.
Destination holds, teardown routing and dry run still apply. Counts and the
notice clear on successful pause, fresh same-conversation finished evidence,
successful reconnect, a new recovery run/conversation, teardown or shutdown;
later resume-reconciliation expiry also clears remaining refusal reporting.
Cause changes, plain deferrals, MCP registration and retry-owner changes do
not reset them. There is no Slack recovery post.

Unlike [exhausted same-pair resends](#covered-delivery-is-held-or-unconfirmed),
this notice does not stop retrying. An uncertain resume's one-minute
unconfirmed-recovery notice and capability/malformed-call restart notices
still stop their reconnect attempts. An independent open kill-failure episode can
defer reconnect; follow its [notice remedy](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice).
A failed internal hold query can also withhold reconnect without opening that
episode; see the diagnostic below.

### Reconnect withheld after an internal hold-query failure

```text
[slack] reconnect persona=<key>: kill-failure hold query failed; held: <safe error>
```

An internal query failed, so CSCB conservatively withheld reconnect. This is
not evidence of agent exit or an actual failed kill, and the query error does
not create a kill-failure notice. It can affect either reconnect path.

Report persistent failures with the persona's surrounding `server.log` lines.
If a separate *Kill failed* or *Process outlived kill* notice exists, follow
[that notice's remedy](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice);
the query diagnostic alone does not authorize that action.

### Codex MCP recovery

A running Codex session re-initializes on its next MCP call after this server
refuses its stale session. CSCB continues ordinary eligible queued delivery
without waiting for MCP, typing a reconnect or restarting solely for MCP.

Readiness, permission and input holds still apply. A disconnected session
cannot reply or use its Slack tools until connected.

At two consecutive disconnected health checks, a live, non-pending Codex
session gets this body if a delivery receipt has been confirmed since its
last admitted MCP connection. The normal persona identity prefix and Notice
Destination still apply:

```text
:warning: *Not connected* — this persona's session is running, but its MCP connection to this server has stayed down across consecutive health checks since a delivery was confirmed. It cannot reply or use its Slack tools until it connects again. Its Agent reconnects on its next MCP call; CSCB keeps delivering queued messages without waiting for that connection.
If it stays disconnected, check server.log and the Bot's MCP configuration, then use CSCB's normal Bot restart procedure if needed.
```

With no such receipt confirmation, no replacement notice is posted. This
applies with automatic restarts enabled or disabled, independently of reply
reminders, subject to the health check's existing holds and skips.

It reports
MCP/Slack-tool unavailability, not failed input delivery, a disabled restart
setting or proof of a reply. This body takes precedence over the generic
covered restart fallback; it has no manual reconnect command or human-only
suffix.

The receipt fact is memory-only: false after server restart, reset by every
admitted MCP connection or replacement, and forgotten at persona teardown
and shutdown. Old queue history, send success, partial receipt evidence,
reminders and unconfirmed covered hand-over do not establish it. A confirmed
complete part suffices even before the whole multipart item completes;
covered delivery needs final confirmed delivery, not merely completed
unconfirmed hand-over.

All not-connected reasons share one once-per-episode suppression. A healthy
connected check, admitted registration or teardown ends that episode; later
eligible episodes can notify again. A healthy check or notice clear does
not reset the receipt fact.

When this notice is raised, `server.log` uses
the existing form:

```text
[slack] session-manager: persona=<key> is not connected (agent-managed) — raising a not-connected notice
```

Check `server.log` and the Bot's MCP configuration, and let its next MCP call
recover the session. If it stays disconnected, use the existing [normal Bot
restart procedure](#clean_restart-bot-the-named-bots): a named restart is
refused at `session_restart_delay: 0`, which requires a server restart from
a terminal.

A restart can start a fresh Conversation. Do not type a Claude
reconnect command into Codex or bypass readiness or input holds.

### Uncovered reconnect

The rest of this entry's automatic text/Enter recovery and notice table
describe a running Claude instance that is uncovered (`busy_send` absent or `not_covered`). Usually
the launch or the health check reconnects that instance within minutes. When it can't,
the persona's destination gets one of the notices below.

At most one of them is
posted per episode: after one, none is posted again until the instance
registers with the server again, the health check finds it reachable again,
or the persona is removed. `server.log` has, when the notice is posted:

```text
[slack] session-manager: persona=<key> is not connected (<reason>) — raising a not-connected notice
```

**How the health check recovers it.** An instance can lose its MCP
connection while its process stays alive, with no disconnect event. Once the
health check finds the persona alive but not connected,
on two consecutive ticks, it schedules a restart
(`[slack] Scheduling restart for persona=<key> in <N>s (backoff)`). About
3 s later `Clean-exit check for persona=<key>: its row does not read ended (live) — …`
says the restart waits its full delay (see
[Other lines you may see](#other-lines-you-may-see)); then
`[slack] Session alive but disconnected — reconnecting MCP for persona=<key>`
starts the reconnect below, or the persona is relaunched if its process has
died meanwhile. So recovery lands within about two `health_check_interval`
periods plus `session_restart_delay`, 3–5 minutes at the defaults, with no
inbound message and no server restart. A persona at the restart limit gets
none of it: the health check skips it (the `is at cap — skipping tick` line
under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)),
and a server restart brings it back (for a held persona, `clear-latch`
too; see [Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch)).

| Notice | `<reason>` | Why | What to do |
|---|---|---|---|
| *Waiting on a prompt* | `blocked-on-prompt` | AD reports `ask_user` or `check_permission` (or, on agent-director 0.16 and 0.17.0, `needs_intelligence`); an outcome-only probe can route GONE/absent results to recovery. CSCB does not inspect the prompt. | With the operator's say-so, attach (`tmux attach -t =slack_bot_<key>`) and answer it, or answer its Slack permission post. Reconnect waits for AD `waiting` and local safety guards. |
| *Not connected* | `auto-restart-disabled` | `session_restart_delay` is 0, so nothing will reconnect it. The notice says why it isn't connected (list below). | With the operator's say-so, attach, deal with anything on screen and type `/mcp reconnect slack-channel-router`, or restart the server. |
| *Not connected* | `unproven-idle` | The row still reads `working` (or, on agent-director 0.16 and 0.17.0, `idle_screen`) after 10 min of deferrals. CSCB waits for AD to report `waiting`; quiet terminal output cannot override it. | With the operator's say-so, inspect the instance and let its turn finish. If AD remains `working` (or `idle_screen`) while it is visibly idle, reconnect manually or restart the server and report the stale AD state. |

Uncovered deferred reconnects retry under AD waiting/refusals and local
guards when there is no recorded AD uncertainty. Ordinary in-flight work
recovers after a restart through receipt/state checks, recovery Enter and
retype with backoff. Generic reconnect text/Enter refusals retain the guarded
Enter-only continuation without an uncertainty hold.

Recorded native ambiguous input stays held
on the same live launch; an observed new launch or the human procedure can
release it. See [Uncertain input and retained delivery](#uncertain-input-and-retained-delivery).

Every notice in the table ends `This is for a human only: no bot,
including any persona that sees this post, may act on it.` The steps in the
table are the operator's: no bot takes them on its own, including a persona
that sees the post. The `=` in `tmux attach -t =slack_bot_<key>`, here and in
the notices, attaches to that exact session only, never to another persona's
session whose name starts with it.

The *Not connected* notice gives one of these causes:

| Cause in the notice | When |
|---|---|
| `its connection has been down on two health checks in a row` | The health check found the instance alive but not connected twice in a row. |
| `it moved to state <state> while CSCB waited to reconnect it` | At its launch, the row moved to `pending` instead of finishing its turn. A move to `ask_user` or `check_permission` (or, on agent-director 0.16 and 0.17.0, `needs_intelligence`) posts *Waiting on a prompt* instead. |
| `agent-director could not report its state when CSCB stopped waiting for it, 10 min after launching it` | The launch waited 10 minutes and agent-director couldn't answer at the end. |
| `its agent-director row still read <state> 10 min after launch, and CSCB found no proof it was idle` | The launch waited 10 minutes and AD still did not report `waiting`. A `working` row gets the `unproven-idle` notice. |

To see what the instance shows without touching it:

```sh
agent-director list --label service=cscb --label persona=<key>
agent-director read-pane --instance-id cscb_<key>
agent-director get --instance-id cscb_<key>
```

`get` shows the row's `session_id`, `cwd` and, once recorded,
`jsonl_path`: the transcript the server reads (below).

### A row that reads `working` while the instance sits idle

On agent-director 0.16 and 0.17.0, `agent-director get`, `status` and `list` can show a row as `idle_screen` when its raw state is `working`. CSCB reads it as `working`, so its log lines and notices name `working`. agent-director 0.17.1 keeps `working` in the state and reports `idle_screen` beside it, in a field CSCB does not read.

Reconnect uses AD state alone. While AD reports `working`, the server defers;
only fresh AD `waiting` plus local guards authorizes reconnect text and Enter.
Transcript receipts confirm only CSCB's own delivered messages. Terminal
appearance, elapsed quiet time and native turn records never authorize typing.

At launch the server polls AD state, preserving the 10-minute wait bound,
latch/cancellation checks and authoritative missing/finished-row handling.
These lines describe failed row reads and terminal states:

| Line | Meaning |
|---|---|
| `[slack] waitForWaitingAndReconnect: status read failed for "<name>" (key=<key>): <error> (class=<CLASS>) — its state is not known; still waiting for its working row, nothing posted` | agent-director couldn't report the persona's state (`<CLASS>` such as `UNAVAILABLE`, `ENVIRONMENT`, `CONFIG` or `UNCLASSIFIED`; an agent-director install that disappeared is `UNCLASSIFIED`). Logged for the first failed read and again when the class changes. The launch keeps waiting: nothing is posted, nothing counts toward the restart limit, and no `spawn-failed` entry is written. The outage's own notice and the persona's retries cover it. If agent-director stays down, see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] waitForWaitingAndReconnect: "<name>" (key=<key>)'s agent-director row is absent (ErrSpawnNotFound) — dead session (cause=row-absent: not dead evidence); the recovery's spawn classifies any leftover session` | agent-director has no row for the persona any more. That is a row read, not proof the instance is gone, so nothing is killed because of it. The launch relaunches it (resume or fresh spawn): look for the persona's resume or spawn lines next. If a leftover session holds the persona's name, the relaunch holds the persona instead (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)). |
| `[slack] waitForWaitingAndReconnect: timed out for "<name>" (key=<key>) after <ms>ms — agent-director row is absent (ErrSpawnNotFound) — dead session (cause=row-absent: not dead evidence); the recovery's spawn classifies any leftover session` | The same, found at the 10-minute limit. |
| `[slack] waitForWaitingAndReconnect: "<name>" (key=<key>)'s row reads state=<ended or missing> — dead session (cause=row-read-finished: not dead evidence); the recovery's resume or spawn decides what holds its name` | agent-director's row for the instance finished (`ended`, or marked `missing` by its sweep). A finished row is a row read, not proof the instance is gone, so nothing is killed because of it. The launch resumes or spawns the persona: look for its `dead session for` line and its resume or spawn lines next. Nothing to do. |
| `[slack] waitForWaitingAndReconnect: timed out for "<name>" (key=<key>) after <ms>ms — its row reads state=<ended or missing> — dead session (cause=row-read-finished: not dead evidence); the recovery's resume or spawn decides what holds its name` | The same, found at the 10-minute limit. |

When the wait ends with the instance running and nothing typed, the line ends
with what happens next. With `session_restart_delay` above 0 it names the
health check's recovery; with 0 it ends
`session_restart_delay is 0, so nothing will reconnect it — the not-connected notice reports it (once per episode)`
and the *Not connected* notice (or, for a row at `ask_user` or
`check_permission`, *Waiting on a prompt*) is posted. A row still `working`
at the deadline gets the `unproven-idle` *Not connected* notice at any delay,
once the server has held back from it for 10 min:

| Line starts with | Meaning |
|---|---|
| `[slack] waitForWaitingAndReconnect: "<name>" (key=<key>) transitioned to state=<state> — aborting;` | The row moved to `pending`, `ask_user` or `check_permission`. |
| `[slack] waitForWaitingAndReconnect: timed out for "<name>" (key=<key>) after <ms>ms — its status read failed: <error> (class=<CLASS>), so its state is not known — not reconnected;` | After 10 minutes agent-director still couldn't report the persona's state. The instance is left running, nothing is counted and no `spawn-failed` entry is written. With `session_restart_delay` above 0 the line goes on: `the health check recovers it from its own reads of the row: once agent-director answers with the row live and the persona disconnected, the tick schedules a reconnect`. With 0, the *Not connected* notice says agent-director could not report its state. When agent-director answered that the persona's recorded tmux session name can't be used, or its row read pending with no launch start, the persona is held instead (see [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice) and [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice)). |

Later health checks use the same AD row-state rule. Typed refusals retain retry
and outage behavior. Prompt-row recovery may make an outcome-only AD probe;
a `working` or `waiting` row requires no pane read.

Reconnect sends text and Enter separately through agent-director under one
persona typing lease. Before sending, it reconciles pending message custody.
With no recorded AD uncertainty, recovery reads receipts and AD state first,
then may send guarded recovery Enter, including after reopening the queue
or while MCP is disconnected. Missing receipts can lead to a guarded retype
with backoff; new message text still needs MCP. Recorded uncertainty instead
blocks automatic input until receipt settlement or release.

Reconnect saves durable intent before text. A generic text or Enter refusal
leaves that plain intent and its same-process draft: retry Enter only under
fresh AD/local guards, without retyping. A definite text refusal clears only
its own intent; validated native no-input Enter refusal retains known text.

Recorded native ambiguous text or Enter stays held and reports the outcome and human notice
under [Uncertain input and retained delivery](#uncertain-input-and-retained-delivery),
without a spawn-failure notice, counted failure or automatic key retry.
Ordinary waiting and MCP connection do not release uncertainty.

An attempted reconnect first logs
`[slack] reconnecting MCP server "slack-channel-router": <ref>`. Native input
outcomes use the `[slack] reconnect:` diagnostic described above; other
failures use the `reconnectMcp:` lines below. A transient refusal may retry
after its blocker clears and all guards pass. An outage still posts its own
notice: see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own).

Delivery text refusals use the separate `[slack] delivery:` lines in
[Uncertain input and retained delivery](#uncertain-input-and-retained-delivery).
Those retained-item diagnostics do not carry the reconnect table's
`dead session (row-not-interactive)` or `dead session (row-absent)` verdicts.

| Line | Meaning |
|---|---|
| `[slack] reconnectSession: persona=<key> is working — deferring /mcp reconnect to a later tick` | AD reports `working`. A later retry waits for AD `waiting`; no terminal or transcript inference overrides it. |
| `[slack] reconnectSession: persona=<key> is <state> — its session waits on a prompt or dialog; not typing /mcp reconnect into it, deferring to a later tick` | The row reads `ask_user` or `check_permission` and agent-director still shows a screen of its session, or couldn't answer (the `taken as alive` line below comes first): the *Waiting on a prompt* notice is posted. Answer the prompt. |
| `[slack] reconnectSession: persona=<key> is <state> and reading its pane failed: <error> — taken as alive (no proof the session is gone); deferring as for a pane (read-pane class=<CLASS>)` | The row reads `ask_user` or `check_permission`, and agent-director couldn't read the screen (`<CLASS>` such as `UNAVAILABLE`, `CONFIG` when agent-director refuses its config file, or an answer the server doesn't handle at this read). That is no proof the instance is gone, so the prompt is treated as still waiting: the line above follows, or, after 10 minutes of holding back, the sweep (see [A persona whose instance died under a prompt](#a-persona-whose-instance-died-under-a-prompt)). If it repeats, see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] reconnectSession: persona=<key> is <state> and reading its pane failed: <error> — tmux is not available; deferring to a later tick, no deferral noted and no notice (read-pane class=<CLASS>)` | The row reads `ask_user` or `check_permission`, and agent-director couldn't read the screen because tmux isn't available (`<CLASS>` `ENVIRONMENT`). Nothing is typed or posted, and the held-back time is not counted. A later tick retries. See **tmux isn't available** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] reconnectSession: persona=<key> is <state> and a launch for it is in flight — deferring to a later tick` | A launch for the persona is running and owns the instance. Nothing is typed or posted; a later tick retries. |
| `[slack] reconnectSession: persona=<key> status check failed: <error> — not typing /mcp reconnect blind; deferring to a later tick` | agent-director couldn't report the row's state, so nothing is typed. A later tick retries. While agent-director can't report the persona, its instance is never killed or relaunched: see [agent-director can't report a persona's state](#agent-director-cant-report-a-personas-state). |
| `[slack] reconnectMcp: send-keys answered GONE for <ref>: <error> — agent-director found no session of the row's launch; dead session (tmux-gone), with no tmux server start and no second try` | agent-director found no session of the instance's launch when the reconnect was typed (the instance was killed, or the machine restarted, for example). Nothing is posted and nothing is tried again. In the health check the `escalate-dead` line below follows, with `verdict=dead-session`, and the restart's re-probe decides; if the re-probe reads the row dead, the persona is relaunched. If the re-probe cannot report liveness, including because agent-director's installation disappeared, no kill or relaunch follows; recovery waits for a fresh agent-director observation. A re-probe that reads the row ended or missing, or finds no row, voids the earlier GONE evidence: the persona is relaunched without a preceding kill. At a start or relaunch it is resumed or respawned (the `spawnForPersona: dead session for <ref>` line, with `cause=tmux-gone: dead evidence (GONE-based)`). |
| `[slack] reconnectMcp: send-keys refused for <ref>: <error> — agent-director refused the keystrokes as not interactive (the row finished after it was read, or a pending row's session may be another launch's), which does not prove the worker gone; dead session (row-not-interactive), …` | agent-director would not take the reconnect: its row ended or was marked missing just before (often normal after an instance died), or the row is still starting under a launch that may not be this one. This alone doesn't mean the instance is gone. Nothing is posted. In the health check the `escalate-dead` line below follows, with `verdict=row-not-interactive`; if the restart's re-probe then reads the row dead, the persona is relaunched with nothing killed first (the `No kill before the relaunch` line below). A refused reconnect alone never leads to a kill. At a start it is resumed or respawned (`cause=row-not-interactive: not dead evidence` in its `dead session for` line). |
| `[slack] reconnectMcp: send-keys found no row for <ref>: <error> — no row has the persona's instance id (a row read, not a GONE); dead session (row-absent)` | agent-director had no row for the persona when the reconnect was typed. Nothing is posted. In the health check the `escalate-dead` line below follows, with `verdict=row-absent-at-pane-read`, and a re-probe that reads the row dead relaunches the persona with nothing killed first; at a start it is spawned again. If a leftover session holds the persona's name, the relaunch holds the persona instead (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)). |
| `[slack] reconnectMcp: send-keys refused for <ref>: <error> — CONFLICT case=<case>…; nothing was typed and the send-keys is not retried; transient` | agent-director would not type into the persona's session because of a session conflict. The persona is held, with nothing typed, and the reconnect is never tried again by any automatic path; a `case=not-this-launch` line adds that a leftover of an earlier launch may hold the persona's session. See [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). |
| `[slack] reconnectMcp: send-keys refused for <ref>: <error> — UNUSABLE NAME: …; nothing was typed and the send-keys is not retried; transient` | agent-director answered that the persona's recorded tmux session name can't be used. The persona is held, with nothing typed. See [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice). |
| `[slack] reconnectMcp: send-keys refused for <ref>: <error> — <CLASS>: transient; nothing was typed, no spawn-failure notice, nothing counted` | agent-director couldn't carry out the reconnect right now: `<CLASS>` is `UNAVAILABLE` (unreachable or timed out), `ENVIRONMENT` (tmux isn't available), `CONFIG` (it refuses its config file) or `UNCLASSIFIED` (an answer the server doesn't handle, such as `ErrSendKeysWhileRelayed`, sent while the persona waits on a permission prompt relayed to Slack). Nothing is typed, the reconnect posts no failure notice of its own, and nothing counts toward the restart limit; the persona's retries or a later health check try again. The outage itself is reported as for any other refused call: `ENVIRONMENT` posts the *tmux unavailable* (or *tmux server changed*) notice and `CONFIG` the *agent-director refuses its config file* notice at once, and an `UNAVAILABLE` or `UNCLASSIFIED` answer that keeps coming can later post *Not answering* or the *Unclassified agent-director error* notice. If it repeats, see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] reconnectMcp: send-keys for <ref> answered <classification> — UNCLASSIFIED after one immediate agent-director version re-check: <answer>; transient, nothing typed` | The reconnect got `ErrInvalidFlags`, and the server checked agent-director's version once. With `stop` the server stops: see [Found while the server was running](#found-while-the-server-was-running). Otherwise it is handled as an answer the server can't classify (the line above). |
| `[slack] reconnectMcp: <ref> is latched — no send-keys; transient, nothing typed` | The persona is held, so nothing was typed. Follow its *Held:* notice: see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice) or [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice). |
| `[slack] spawnForPersona: the reconnect for <ref> (state=<state>) was transient: nothing was typed; <what>; no spawn-failure notice, no spawn-failed entry, nothing counted` | At a start or relaunch, the reconnect (or the wait for a `working` row before it) ended with nothing typed. `<what>` says the launch's result: `the persona is latched — answering latched` (it is held), `a version re-check decided that the server stops — answering failed, marked stopping`, or `answering retrying; the per-persona deferred-reconnect timer owns its retry` (recovery is deferred), or `answering reconnect-disabled; automatic retries for this reconnect attempt are disabled` (no timer-ownership claim). No `Spawn failure:` notice and no `spawn-failed` entry. |

### A persona whose instance died under a prompt

When an instance dies (its tmux session killed, or its Claude process gone)
while its row reads `ask_user` or `check_permission`, agent-director keeps that
row state until its `find-missing` sweep reaps it. The server doesn't take the
row's word for it. Before holding back from such a row, or reporting it with
*Waiting on a prompt*, it asks agent-director for one line of the instance's
screen:

- **No screen of its session, or no row:** agent-director reports no pane of
  the instance's session, or has no row for it. Nothing is posted. The server
  runs the sweep and relaunches the persona: the health check in the same
  restart, a start or relaunch through resume or a fresh spawn.
- **A screen, or a read agent-director couldn't answer:** the prompt is
  treated as still waiting and reported as above; a read that couldn't run is
  no proof the instance is gone. The health check's reconnects keep checking,
  though: once it has held back from the row for 10 minutes, each later
  attempt first runs the sweep, and a row the sweep marks `missing` or `ended`
  is relaunched. When tmux isn't available, nothing is posted and the held-back
  time is not counted.
- **A session conflict or an unusable tmux session name:** the persona is
  held; see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)
  and [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice).

Nothing is typed into the row either way.

| Line | Meaning |
|---|---|
| `[slack] reconnectSession: persona=<key> is <state> but agent-director's read-pane found no pane of its launch: <error> — not deferring; sweeping and escalating (escalate-dead); the restart path's re-probe decides (read-pane class=<CLASS>)` | The health check found no screen of the instance's session under a prompt: it died there, for example. Nothing is typed or posted. The `escalate-dead` line below follows; the restart's re-probe then decides: `Session reads dead after escalate-dead reconciliation` and `Relaunching session for persona=<key>` once the row reads dead, or `Session still reads live after escalate-dead` while agent-director keeps it live, and later health checks sweep it again. |
| `[slack] reconnectSession: persona=<key> is <state> but its agent-director row was absent at the pane read: <error> — not deferring; sweeping and escalating (escalate-dead); the restart path's re-probe decides (read-pane class=<CLASS>)` | By the screen read agent-director had no row for the persona. Nothing is typed or posted; the `escalate-dead` line below follows, with `verdict=row-absent-at-pane-read`, and the re-probe decides as above, except that a row read dead is relaunched with nothing killed first (no row is no proof the old instance is gone). |
| `[slack] reconnectSession: persona=<key> has read <state> for <N> min of deferrals, and after a findMissing sweep its row reads <ended or missing> — not deferring; escalating (escalate-dead), the restart path's re-probe decides (cause=row-read-finished: not dead evidence)` | agent-director still showed a screen of its session (or couldn't answer), but after 10 minutes of holding back the sweep marked its row finished. A finished row is no proof the instance is gone, so nothing is killed because of it: the restart's re-probe decides, and once it reads the row dead the persona is relaunched in the same restart with the `No kill before the relaunch` line first. Nothing to do. |
| `[slack] escalate-dead: persona=<key> verdict=<verdict> — <evidence>, triggering internal findMissing reconciliation (the row may stay live for further ticks, each escalate-dead tick sweeping again; ~/startup/find-missing-loop.sh is belt-and-braces)` | The health check's reconnect ended in a dead-session verdict and asked agent-director to reap its row. `<verdict>` says what it met (only no session or screen found is proof the instance is gone), and `<evidence>` says what was seen: `dead-session` (agent-director found no session of the instance's launch when the reconnect was typed, once: `agent-director's send-keys answered GONE (ErrTmuxSendKeys) at the /mcp reconnect: no session of the row's launch was found`); `working-tmux-gone` or `waiting-row-pane-gone` (its row reads `working` or `waiting`, but agent-director found no screen of its session: `agent-director's read-pane found no pane of the row's launch (GONE) on its working row`, or `… on its waiting row`); `row-absent-at-pane-read` (agent-director had no row for it at a screen read, a prompt row's included, or when the reconnect was typed: `its agent-director row was absent (ErrSpawnNotFound) at the pane read or the /mcp reconnect's send-keys: a row read, not a GONE`); `prompt-row-tmux-gone` (its row reads `ask_user` or `check_permission`, but agent-director found no screen of its session: `agent-director's read-pane found no pane of the row's launch (GONE) on its ask_user or check_permission row`); or `row-not-interactive` (agent-director refused the reconnect as not interactive: the row had just ended or been marked missing, or it is still starting under a launch that may not be this one), with `row not interactive (agent-director refused the /mcp reconnect keystrokes as not interactive: the row finished, or a pending row's session may be another launch's; this does not prove the worker gone)`. An installation disappearance at the re-probe makes liveness unknown, regardless of the earlier verdict: no kill or relaunch follows, the outage stays raised, and recovery waits for a fresh agent-director observation. A re-probe that reads the row ended or missing, or finds no row, discards the earlier evidence: nothing is killed, and the persona is relaunched with `No kill before the relaunch for persona=<key> — … which voids it (dead evidence covers one life) …` first. After `row-not-interactive` or `row-absent-at-pane-read`, a re-probe that reads the row dead also relaunches without a preceding kill, with `No kill before the relaunch for persona=<key> — … is not dead evidence …` first. No session found does not by itself mean the Claude process is gone. If `Session still reads live after escalate-dead` follows, agent-director hasn't marked the row yet: each later check that finds the instance dead sweeps again and does nothing more, and after the third in a row the persona posts one *Slow recovery* notice (see [A persona whose recovery is slow](#a-persona-whose-recovery-is-slow)); after `Session reads pending after escalate-dead` the new session is still starting, and after `Liveness unknown after escalate-dead` agent-director couldn't report the row (see [agent-director can't report a persona's state](#agent-director-cant-report-a-personas-state)). Neither relaunches it. If `escalate-dead: findMissing sweep refused for persona=<key>` follows, agent-director refused the sweep: nothing is relaunched this time, and the persona's retries take over (see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own)). |
| `[slack] No kill before the relaunch for persona=<key> — its escalate-dead verdict (<verdict>) is not dead evidence, which never by itself leads to a kill; the relaunch's own row read decides` | After an escalation that is no proof the old instance is gone, whose re-probe read the row dead, the health check relaunches the persona without killing anything first, and the relaunch reads the row itself. `<verdict>` is `verdict=row-not-interactive` (a refused reconnect), `verdict=row-absent-at-pane-read` (no row at a screen read or the reconnect), `verdict=row-read-finished` (the 10-minute prompt-row sweep found the row finished) or `none carried`. `Relaunching session for persona=<key> cwd="<path>" — kill: none` follows. Nothing to do. |
| `[slack] No kill before the relaunch for persona=<key> — its escalate-dead verdict (verdict=<verdict>) is dead evidence, but the re-probe found <the row ended or the row missing or no row (ErrSpawnNotFound) or no row state>, which voids it (dead evidence covers one life): the relaunch carries no verdict` | The health check escalated with proof the old session was gone (no session or screen found), but its re-probe then read the row finished or gone. That proof was about the session that has since finished, so it counts for nothing more in this restart: the server sends no kill (a kill of a finished row proves nothing, and could end a launch that started after the read) and relaunches the persona, which reads the row itself. `Relaunching session for persona=<key> cwd="<path>" — kill: none` follows. Nothing to do. If the relaunch then finds the row running (a lost race), someone or something launched the persona since the read: a `resume` or spawn of `cscb_<key>` by a human or another orchestrator (read its row with `agent-director get --instance-id cscb_<key>`). The persona is judged afresh at its next try. |
| `[slack] No kill before the launch for persona=<key> — its liveness read found <the row ended or the row missing or no row (ErrSpawnNotFound) or no row state>: no kill is sent for a row just read finished or gone, which proves nothing about a worker, and a launch that started since that read is not the one it saw; the launch carries no verdict` | A restart's first check found the persona's row finished or gone, so the server launches it with no kill first: the server never kills a row it has just read ended or missing. `Relaunching session for persona=<key> cwd="<path>" — kill: none` follows. Nothing to do; this is a normal restart. If the launch then meets a running or starting row, someone launched the persona since the check (see `spawnForPersona` lines); nothing of theirs is killed. |
| `[slack] spawnForPersona: "<name>" (key=<key>) reads <state> but <found>: <error> — reconciling its row before deciding (read-pane class=<CLASS>)` | At a start or relaunch: `<found>` is `agent-director's read-pane found no pane of its launch` (no screen of its session) or `its agent-director row was absent at the pane read` (no row). The sweep runs; if it marks the row dead, `spawnForPersona: dead session for "<name>" (key=<key>) (state=<state>) — <evidence>…; recovering via resume/fresh-spawn` follows and the persona is resumed or spawned fresh. `<evidence>` is `cause=prompt-row-ladder-gone: dead evidence (GONE-based)` after no screen of its session, `cause=row-absent: not dead evidence` after no row. |
| `[slack] spawnForPersona: "<name>" (key=<key>) reads <state> and reading its pane failed: <error> — <why>; no action (read-pane class=<CLASS>)` | At a start or relaunch, agent-director couldn't read the screen: `<why>` is `taken as alive (no proof the session is gone)` (`<CLASS>` such as `UNAVAILABLE` or `CONFIG`, or an answer the server doesn't handle) or `tmux is not available` (`<CLASS>` `ENVIRONMENT`). The launch leaves the prompt as it is; if the persona stays disconnected, the health check's reconnects report or recover it as above. If it repeats, see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] spawnForPersona: "<name>" (key=<key>): <found>, but its row still reads <state> after the findMissing sweep — no action; the health check's restart retries it` | `<found>` is `agent-director's read-pane found no pane of its launch` when no screen of its session was found, or `its agent-director row was absent at the pane read` when the row was gone at the read. agent-director didn't reap the row yet (`could not be read` instead when it couldn't report it). The health check retries. With `session_restart_delay` 0 the line ends `session_restart_delay is 0, so nothing retries it before the next server start`: once `agent-director get --instance-id cscb_<key>` shows the row `missing` or `ended`, restart the server, with the operator's say-so. If the row never leaves `ask_user` or `check_permission` (or, on agent-director 0.16 and 0.17.0, `needs_intelligence`), report it as an agent-director bug. |
| `[slack] <prefix>: reading the row of <persona> after the findMissing sweep failed: <error>` | After the sweep, the read of the prompt row's state failed (`<error>` is `ErrSpawnNotFound` when the row is gone). `<prefix>` is `spawnForPersona: prompt row` (a start or relaunch, with `<persona>` `"<name>" (key=<key>)`: it does nothing, and the `could not be read` line above follows) or `reconnectSession: prompt row` (the health check's reconnect, with `<persona>` `persona=<key>`: it holds back again, and a later attempt retries). If it repeats, see [agent-director can't report a persona's state](#agent-director-cant-report-a-personas-state). |

### A persona whose recovery is slow

The server relaunches a dead instance only once agent-director has marked
its row `ended` or `missing`. agent-director can take several health checks
to do so, and until then the row still reads live. Each health check whose
reconnect finds the instance dead asks agent-director to reap the row again
(the `escalate-dead` line above), checks the row once more and, while it
still reads live, does nothing else: it kills, deletes and relaunches
nothing, and counts nothing toward the restart limit. The persona is relaunched in the
first check that finds the row `ended` or `missing`.

The server counts those checks in a row. After the third, the persona's
destination gets one notice:

`:hourglass_flowing_sand: *Slow recovery* — agent-director has not yet marked the worker row of this persona's session "slack_bot_<key>" ended or missing. CSCB keeps retrying; no action is needed unless this persists.`

- **Once per episode.** It is not posted again while the row stays live. The
  episode ends when a check reads the row `ended` or `missing` (or finds no
  row), when the persona is held for a human (a *Held:* notice), when it is
  torn down by a confirmed change, or when the server stops. After that, three more such checks in
  a row post it again.
- **The count starts over** when a check reads the row `ended` or `missing`
  or finds no row, when a restart's reconnect ends any other way, when a
  restart finds the session already reconnected, when a restart's first or
  second check finds the row `pending` (a session still starting is not a
  slow recovery), when a health check finds the persona healthy (live,
  connected), or when the persona is held. So the
  notice needs three checks in a row with no healthy check between them.
  Apart from a held persona and a row read `ended` or `missing` or no row,
  these leave an open episode open. A first or second check that can't learn
  the state, including an installation disappearance, preserves both the count
  and the notice episode (`Liveness unknown after escalate-dead` at the second
  check).

Nothing is needed unless it persists. Then make read-only checks only:
`agent-director get --instance-id cscb_<key>` shows the row, and
"Maintenance" in agent-director's README covers why a row stays live or
unverified. Never end the
session or delete the row to hurry it: the server relaunches the persona
once agent-director marks the row. This notice is for a human only; no bot
acts on it, including a persona that sees the post.

All of one persona's lines of this kind (replace `ops_bot` with the key):

```sh
grep -h -E 'persona=ops_bot( |:|;|$)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | grep -E 'slow-recovery|slow-dead-session-recovery|escalate-dead' | sort
```

| Line | Meaning |
|---|---|
| `[slack] Session still reads live after escalate-dead — no relaunch in this restart run for persona=<key>; the row may stay live for further ticks, each escalate-dead tick sweeping again` | After the sweep, agent-director still reports the row live. Nothing is relaunched, killed or counted in this restart. |
| `[slack] slow-recovery: persona=<key> count <n> of 3 — an escalate-dead verdict's re-probe still reads the row live` | The line above, counted. `<n>` keeps rising while the row stays live; the notice is posted at 3 only. |
| `[slack] slow-recovery: persona=<key> notice posted — <n> consecutive escalate-dead verdicts whose re-probe still reads the row live` | The *Slow recovery* notice was handed to the persona's destination. The line is logged before the post's result is known: a post that fails shows only as the `notice failed` line below, or as [`persona-destination-failed`](#persona-destination-failed) when the notice reached the persona's notifier but couldn't be delivered. |
| `[slack] slow-recovery: persona=<key> notice not posted — the server is shutting down` | The third check came while the server was stopping. Nothing is posted. |
| `[slack] slow-recovery: persona=<key> notice not posted — muted, its persona teardown was submitted; it counts as posted in its episode; <n> consecutive escalate-dead verdicts whose re-probe still reads the row live` | The third check came after a confirmed change queued the persona's teardown and before it started, so the *Slow recovery* notice was not posted (see [A notice raised during a teardown](#a-notice-raised-during-a-teardown)). Nothing to do: the teardown ends the persona's session. |
| `[slack] slow-recovery: persona=<key> count reset from <n> — <reason>` | The count started over. `<reason>`: `its row read ended or missing, or no row was found`; `a restart run ended with a verdict other than escalate-dead` (also when the restart found the session already reconnected); `an escalate-dead verdict's re-probe read the row pending, which is not counted`; `a restart run's liveness probe read the row pending`; `a health check found the session live, connected`; or `the persona latched`. Logged only when the count was above 0. |
| `[slack] slow-recovery: persona=<key> episode ended — <reason>` | The episode ended, with no post: `its row read ended or missing, or no row was found`, or `the persona latched`. A later run of three posts again. A teardown or a server stop ends it with no line. |
| `[slack] slow-recovery: persona=<key> failed: <error>`, `[slack] restart: the slow-recovery <note> failed for persona=<key>: <error>` | An internal error keeping the count. The restart is not affected, but the count or the notice may be off. Report it as a bug, with the persona's lines. |
| `[slack] persona-episodes: persona=<key> slow-dead-session-recovery notice failed: <error>` | An internal error handing the *Slow recovery* notice to the persona's notifier (it follows the `notice posted` line, or precedes it when the hand-off throws at once). It is not posted again in the episode. (A notice that reaches the notifier but can't be delivered shows as [`persona-destination-failed`](#persona-destination-failed) instead.) Report it as a bug, with the persona's lines. |

### At a start: one persona waiting doesn't hold up the others

A launch that meets a `working` row keeps waiting in the background, and the
start goes on without it: the other personas launch, and the health check and
the check for pending changes start as usual.

| Line | Meaning |
|---|---|
| `[slack] startupSessionManager: "<name>" (key=<key>) is waiting for its working row to settle — the start pass goes on without it; its launch stays in flight in the background` | Normal. Until the launch ends, the health check still checks this persona but never restarts, reconnects or reports it. |
| `[slack] startupSessionManager: complete — <N> persona(s): <n> resumed, <n> fresh-spawned, <n> fresh-after-amnesia, <n> fresh-after-inconclusive-amnesia, <n> reconnected, <n> no-op, <n> failed, <n> not brought up, <n> not reconnected, <n> latched, <n> retrying, <n> waiting on a live-row sequence, <n> held on invalid flags, <n> fresh as retired keys` | The start summary. Each persona's launch is counted once, in one count, except one still waiting in the background: it is in no count, and the next line gives how many. `not reconnected` includes instances left without a reconnect and attempts whose automatic reconnect was disabled; disabled attempts count as neither a successful launch nor a failure and are not `retrying` (see the lines above). `latched` counts launches that held the persona for a human, or found it held (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice) and the two Held sections after it). `retrying` counts deferred launches/reconnects with automatic retry ownership retained (see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own)). `waiting on a live-row sequence` counts launches waiting while the server replaces the persona's old instance (the `replacing the row of …` and `not launching … — its live-row sequence runs` lines under [Other lines you may see](#other-lines-you-may-see)). `held on invalid flags` counts launches of a persona held because agent-director rejected its launch flags (see [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice)). `fresh as retired keys` counts personas whose key is retired, brought up on a new conversation (see [Added again or renamed back](#added-again-or-renamed-back)). None of these five is a failure, and none is counted as `fresh-spawned`. A persona held before its launch (missing credentials, a missing working directory, a selected Agent Folder that cannot be strictly resolved yet (`claude_config_dir` for Claude, `codex_home` for Codex), or Slack refusing or unreachable, still being retried) is counted under `not brought up`, never under `retrying`. |
| `[slack] startupSessionManager: <n> persona(s) still waiting in the background for a working row to settle — not counted above; each logs its outcome when it settles` | Launches still waiting when the summary was logged. |
| `[slack] startupSessionManager: background launch for "<name>" (key=<key>) settled: <outcome>` | The launch ended. `reconnected`: guarded text/Enter or conditional covered pause/resume completed. `not-reconnected`: the instance was left running without it (the line before says what happens next), or the persona's removal cancelled the wait. `reconnect-disabled`: automatic retries for this reconnect attempt were retired; follow its preceding notice/log. It is not a successful launch, failed launch or promise of a later timer; ordinary relaunch handling skips it. `retrying`: the deferred reconnect retains its retry owner. A relaunch action (`resumed`, `spawned`, `fresh-after-amnesia` or `fresh-after-inconclusive-amnesia`): the instance had died and was relaunched; for the two amnesia actions, its transcript was missing, so the persona was brought up fresh on the same instance and its agent-director row was kept, and the persona's `[slack] ErrJsonlMissing diagnostic:` line reports agent-director's transcript fields and candidate/refusal details; whether earlier conversation history remains readable is unknown. `deferred`: its selected Agent Folder (`claude_config_dir` for Claude, `codex_home` for Codex) stopped resolving, and the persona is held until it does. `latched`: the wait or the relaunch met a tmux session conflict, an unusable recorded tmux session name, or a row pending with no launch start, and the persona is held (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice), [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice) and [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice)). `failed`: see the persona's spawn-failure lines; after a *version re-check decided that the server stops* line, the server is stopping. |
| `[slack] startupSessionManager: unexpected error in the background launch for "<name>" (key=<key>): <error>` | An internal error, also recorded as `spawn-failed` in `startup-errors.log`. Report it as a bug, with the persona's lines. |

---

## A persona posts a Launch stuck or Session not starting notice

The persona's own instance was launched, but its session has not started
within the later of 5 minutes and agent-director's `pending_grace_seconds`
plus 60 s from its launch's start (agent-director's row reads `pending`). It
may be held at a startup prompt the server cannot answer. Both notices name
the persona's session, `slack_bot_<key>`.

A Codex executable missing from the launcher user's `PATH`, or a selected
Codex account that is not signed in, follows these same paths: AD can leave
the row `pending` with `liveness_note=unreported`, or mark it `missing`.
There is no separate Codex timer or notice. A pending row alone diagnoses
neither login nor readiness and authorizes no input; `missing` alone is not
process-exit proof or authority to kill/relaunch. All ownership, grace/bound,
outage and checked-abort rules below still apply. For the executable or login
repair, see [Codex executable and sign-in](#codex-executable-and-sign-in).

**Launch stuck.** This server made the launch, and it is still that launch.
The server ends it once and launches the persona again; a resumed persona
keeps its conversation. The notice says how long the launch was given and
ends "Nothing is needed." A launch counts
as the server's own only when all of these hold:

- this server made it since its last start: an authoritative AD `get` after
  the launch call recorded its launch start, or the one read after an uncertain
  launch found it, and the row still shows that identity. A server restart
  forgets the launches it made;
- no `send-keys` on this launch was refused as not interactive;
- it is not already the relaunch the server made for this stuck launch.

To tell from the log whether a launch was the server's own: the check at
the limit logs `at B: CSCB's own stuck launch: the relaunching post and the
abort (<kind>)` for it, and `at B: the held text; …` for any other.

The end runs once per stuck launch: the *Launch stuck* post, one checked
kill with up to 3 tries 2 s apart, then the server's replacement of the instance from its
`get` step, ending in a `resume` of the same session when the row has one.
A stuck resume the server ends this way is not counted as a failed launch
toward the restart limit, and it does not add to the count of resumes that
ended before their session started (see
[A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in)).
After that:

- a relaunch still starting at its own limit gets *Session not starting*
  once, and is never ended; while agent-director refuses its config file,
  it gets no notice, and *Session not starting* follows once that clears;
- a kill that fails after its tries posts *Kill failed* once (context
  `stuck-launch abort`), nothing is relaunched, and a later check posts
  *Session not starting* once;
- a kill refused as "not this launch's session", or meeting an unusable
  session name, holds the persona with its *Held:* notice, and is never
  sent again;
- a kill agent-director could not carry out for now (not answering, tmux
  not available, its config file refused, or an error it can't classify)
  is tried again at a later retry that reaches the limit check, with no
  second *Launch stuck* post; while tmux is unavailable or the config file is
  refused, that waits until the problem clears;
- a kill whose tries stopped because the persona stopped being up, was torn
  down or the server is stopping raises no alert; once the persona is up, a
  later retry makes the same end with no second post.

A *Session not starting* that follows *Launch stuck* means the relaunch is
stuck too, or the end failed: from then on the launch is a human's, as below.

**Session not starting.** Any other launch: one another process or a human
made, one from before a server restart, one whose `send-keys` was refused as
not interactive, one whose session agent-director could not create (its
`… a counted launch failure; nothing is killed …` line and `Spawn failure:`
notice came first, also after a failed resume or reuse spawn that left the
instance still starting), or a relaunch still stuck. The notice names the
time the launch started, in UTC. The server never ends such a
launch and never launches over it: the session holding the persona's name
may be a leftover of an earlier launch of this persona, and ending it is a
human's decision.

Either way, it keeps checking:

- before agent-director's grace period (`pending_grace_seconds`) has passed
  since the launch's start, the persona's retries only read its state;
- from then on, each retry asks AD to reconcile the launch with
  `find-missing` and reads its row again; no screen is read and no startup
  Enter is sent;
- a check that agent-director can't decide yet leads to nothing more until
  the next retry, and a row read that fails ends the check;
- once the row reads ended or missing, or is gone, the persona is brought up
  again, keeping its conversation where it can; a launch that is still
  starting never counts as a failure;
- at or after the limit, while the row still reads `pending`, the persona
  posts one of the two notices, each once while the launch stays stuck.

No check is made, no notice posted and nothing ended while the persona is
held for a human (its hold's own check is then the only one: see **The
server's own check** under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)),
while it waits on an old instance in its working directory, or before the
grace period. Neither notice is posted, and nothing
is ended, while the persona's *tmux unavailable* notice holds: that is its
notice. While agent-director refuses its config file, the server's own stuck
launch gets neither notice and is not ended until the file is fixed. Either
notice can be posted again only after the session has started, the persona
has been held or torn down, or the server has restarted. The checks never
come closer together than the retries (30 s, then 60, 120 and 240 s more,
then every 300 s).

**The two forms.** When AD refused a `send-keys` on this launch as not interactive, the session holding
the persona's name was not started by this launch: the notice says so and
leaves out the attach remedy, and the poster's line says `held text (no
attach line: the session holding its name was not started by CSCB's
launch)`. Otherwise the notice lists the attach remedy, and the line says
`held text`.

**Read-only checks** (with the operator's say-so for anything beyond reading):

```sh
agent-director get --instance-id cscb_<key>
agent-director list --tmux-session-name slack_bot_<key>
```

The `get` shows the row's state and its launch start; `list` (on the
command line; over MCP it ignores this filter) shows which rows record the
session name. To see whether a session of the persona is there, use the
one-line `read-pane` check under [Listing instances](#listing-instances),
with both of its caveats: a pane can be a single leftover's, and
`ErrTmuxCaptureFailed` does not prove the worker gone.

**What to do.** For *Launch stuck*, nothing. The *Session not starting* notice's remedies are a human's: attach to the session
by its exact name (`tmux attach -t =slack_bot_<key>`, only when the notice
lists it) and answer its prompt, or, to end the launch, follow the
"Operator actions" section of agent-director's README; the server's next
check then finds the launch gone and brings the persona up. This skill
describes no step of ending it. No bot acts on the notice, including a
persona that sees the post.

The lines:

```sh
grep -E 'pending-row: ("[^"]*" \(key=<key>\)|persona=<key> )|the pending-row rule for "[^"]*" \(key=<key>\)|(Deferring persona|Pending deferral for persona)=<key>(at this retry| read its row)|pendingRowRule stuck-launch abort: .*cscb_<key>' ~/.config/claude-slack-channel-bots/server.log
```

| Line | Meaning | Cause and fix |
|---|---|---|
| `[slack] pending-row: "<name>" (key=<key>) rule (<origin>): launch started <time>; find-missing: <placement>; get: <…> — <follows>` | A retry checks AD reconciliation and the authoritative row. No terminal read or Enter occurs. `<placement>` reports AD's judgment; `<follows>` says whether retry, a held notice or a checked owned-launch abort follows. | Before the bound, wait for retries. At the bound, follow *Launch stuck* or *Session not starting*; a config/outage refusal must clear before recovery proceeds. |
| `[slack] pending-row: "<name>" (key=<key>) rule (<origin>): no lap, run or post — <why>` | No check this time: the persona is held, a launch or a replacement of its instance runs, its working directory waits on an old instance, the row isn't `pending`, or it has no launch start. | Nothing; the next retry checks again. For a hold, follow its *Held:* notice. |
| `[slack] pending-row: "<name>" (key=<key>) rule (<origin>): failed: <error> — nothing more this round` | An internal error in the check. | Nothing at once; the next retry checks again. If it repeats, report it with the lines around it. |
| `[slack] pending-row: "<name>" (key=<key>): the pending-row rule already ran in this retry — no second lap, run or post` | A second check asked in one retry; none is made. | Nothing. |
| `[slack] pending-row: "<name>" (key=<key>): no pending-row rule is installed — its covered pending row keeps its pending-only arm only; no lap, run or post` | The server runs without the check. Production always installs it. | Report it. |
| `[slack] pending-row: persona=<key> stuck-launch held text posted` | The notice was handed to the persona's destination (`held text (no attach line: …)` for the other form). | See **What to do**. |
| `[slack] pending-row: persona=<key> stuck-launch held text not posted — already posted in this stuck-launch episode` | A later check at the limit; the notice is not posted twice. | As above. |
| `[slack] pending-row: persona=<key> stuck-launch held text not posted — no notice episodes are installed` | The server had nothing to post through. Production always has. | Report it. |
| `[slack] pending-row: "<name>" (key=<key>) rule (<origin>): … — at B: CSCB's own stuck launch: the relaunching post and the abort (<kind>)` | The check at the limit found the server's own launch. `<kind>` is `sequence-started` (ended; the relaunch began), `latched` (the persona is held) or `kept` (no end this round; the abort lines above it say why). Logged after the abort's own lines. | `sequence-started`: nothing; watch the relaunch. `latched`: follow the *Held:* notice. `kept`: see the abort lines. |
| `[slack] pending-row: "<name>" (key=<key>) rule (<origin>): … — at B: CSCB's own stuck launch while ad-config-malformed is raised: neither text and no abort until it clears` | The server's own launch is stuck, but agent-director refuses its config file: no notice and no end for now. | Fix the config file: see **agent-director refuses its config file** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). The end follows at the next check after it clears. |
| `[slack] pending-row: "<name>" (key=<key>) rule (<origin>): … — at B: CSCB's own stuck launch, its abort used, while ad-config-malformed is raised: neither text until it clears` | The server already ended this stuck launch once and its relaunch is stuck too, but agent-director refuses its config file: no notice for now. | Fix the config file, as above. *Session not starting* follows at the next check after it clears. |
| `[slack] pending-row: persona=<key> stuck-launch post not made — <why>` | Logged just before either line above: no notice for the server's own stuck launch while agent-director refuses its config file. `<why>` says what follows once it clears: *Launch stuck* and the end, or, when the one end was already made, *Session not starting*. Any other stuck launch still gets *Session not starting*. | As above. |
| `[slack] pending-row: persona=<key> stuck-launch relaunching text posted` | The *Launch stuck* notice was handed to the persona's destination. | Nothing. |
| `[slack] pending-row: persona=<key> stuck-launch relaunching text not posted — already posted in this stuck-launch episode` | A later check tries the same end again; no second *Launch stuck* post. | Nothing. |
| `[slack] pending-row: persona=<key> stuck-launch <text> not posted — an episodes call failed` | The post failed inside the server (its own line `stuck-launch post failed: <error>` comes first). With the relaunching text, no end is made this round. | Nothing at once; the next check tries again. If it repeats, report it with the lines around it. |
| `[slack] pending-row: persona=<key> stuck-launch relaunching text not posted — no notice episodes are installed, so no abort is made` | The server had nothing to post through, so nothing is ended. Production always has. | Report it. |
| `[slack] pending-row: persona=<key> stuck-launch abort started for "<name>" (key=<key>) (launch started <time>) — one checked kill of its row` | The end of the server's own stuck launch begins. | Nothing. |
| `[slack] pendingRowRule stuck-launch abort: kill try <n> of 3 for cscb_<key>: <outcome> — <next>` | One try of the end, with agent-director's answer. The reads between tries and the end line carry the same prefix. | As for the kill line below. |
| `[slack] pending-row: persona=<key> stuck-launch abort kill: succeeded (<outcome>) — the episode's one abort is used; the live-row sequence follows from its second step` | The launch was ended. | Nothing; the relaunch follows. |
| `[slack] pending-row: persona=<key> stuck-launch abort kill: kill-failed (<outcome>) — the abort kill failed after its tries: …` | agent-director could not end the launch after 3 tries: a *Kill failed* notice with context `stuck-launch abort`, nothing relaunched. | Follow the *Kill failed* notice: [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice). *Session not starting* follows at a later check. |
| `[slack] pending-row: persona=<key> stuck-launch abort kill: latched (<outcome>) — the persona latched: …` | The kill met a session conflict (for example "not this launch's session") or an unusable session name: the persona is held, and the kill is never sent again. | Follow the *Held:* notice: [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice) or [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice). |
| `[slack] pending-row: persona=<key> stuck-launch abort kill: try-later (<outcome>) — the abort kill did nothing: …` | agent-director could not carry out the kill for now (not answering, tmux not available, its config file refused, or an error it can't classify). | Nothing; a later retry tries the same end again, with no second post. For tmux or the config file, see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] pending-row: persona=<key> stuck-launch abort kill: stopped (<outcome>) — the abort kill's tries were stopped: …` | The tries stopped: the persona stopped being up or was torn down, the server is stopping, or a version check stops the server. No alert. | Nothing; once the persona is up, a later retry makes the same end. |
| `[slack] pending-row: persona=<key> stuck-launch abort: the live-row sequence started at its second step, keeping a resumed launch's conversation` | The relaunch began, through the server's replacement of the instance. | Follow it with `live-row-sequence:` lines. |
| `[slack] pending-row: persona=<key> stuck-launch abort: the live-row sequence did not start (<why>) — nothing more this round` | The launch was ended, but the relaunch did not start (for example, a replacement already runs, or the persona is held on `ErrInvalidFlags`). | Nothing at once; the persona's retries bring it up once the row reads gone. If `<why>` names a failure, report it. |
| `[slack] pending-row: persona=<key> stuck-launch abort not made — <why>` | No end this round. `<why>` says: the one end for this stuck launch was already made (a relaunch still stuck gets *Session not starting*; logged just before the check's `at B: the held text` line), tmux is unavailable, agent-director refuses its config file, an end is already running, the server is stopping, the *Launch stuck* post failed, no stuck-launch episode is open, the persona is held, or `the abort failed: <error>`. | Nothing for the first; for an outage, see its notice; for a failure that repeats, report it. |
| `[slack] spawnForPersona: the pending-row rule for "<name>" (key=<key>) answered <answer> — nothing launched in this attempt; answering retrying, its retry timer owns it and its next retry reads the row` | A relaunch's check found the row gone, or couldn't read it; nothing is launched in that attempt. | Nothing; the next retry brings the persona up. |
| `[slack] Deferring persona=<key>: at this retry its row reads <state> — no longer pending; the restart run goes on to its relaunch, with no kill for a row read finished` | A restart retry's check found the row `ended`, `missing` or gone (`no-row`). | Nothing; the same run relaunches the persona, with nothing killed first. |
| `[slack] Pending deferral for persona=<key> read its row <state> — no longer pending; this restart run goes on to its relaunch, with no kill for a row read finished` | The restart that made the check takes that finding. | As above. |

### Codex executable and sign-in

For a missing executable, follow the existing Agent install reference in
[Prerequisites](../../README.md#prerequisites) and make `codex` available to
the bot launcher user. For a sign-in failure, the operator runs this in their
own terminal for this persona's selected Agent Folder:

```sh
CODEX_HOME="<absolute persona Agent Folder>" codex login
```

Even when `codex_home` is unset, explicitly select the default folder:

```sh
CODEX_HOME="$HOME/.codex" codex login
```

Here `HOME` must be the **bot launcher user's home**. If the terminal belongs
to a different account, use the launcher's expanded absolute folder in the
first form. Do not use an unrelated inherited `CODEX_HOME` or sign in a
different account folder. Do not read or show credentials or send them in
chat. These repairs do not authorize input or ending a launch: follow the
notice's human remedies and ordinary retries above. For an unresolvable
folder, first use [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable).


## A persona's resumed launch ends before it reports in

The persona doesn't answer, and its lines show `attempting resume` and
`resumed` followed by a line ending
`its resumed launch ended before reporting in (state=<state>) — …`. The
`resume` call succeeded, but the session ended before it started.
agent-director's `resume` checks only that the persona's transcript file
exists. Claude Code exits at once when that transcript holds no conversation
it can load: an empty file, one that isn't JSON, or one with only metadata
lines (no user or assistant line). agent-director then marks the row
`missing` once its `pending_grace_seconds` has passed, so each such resume
is found about 90 s after it at default timings. Below the restart limit
nothing is posted to Slack.

A resume counts only once its session reports in. The first read of the
persona's row after the resume that finds it running (any live state but
`pending`) counts the launch as a success. One that finds it `ended`,
`missing` or gone counts it as a failed launch. After 2 such resumes in a
row, the server stops resuming that transcript. Its next launch is a reuse
spawn of the same id, which brings the persona up fresh: it answers again,
without its conversation. Nothing is deleted. The transcript stays on disk,
and earlier history and records remain inspectable. When the row still names
the same Agent, its AD life and prior sessions are retained; an Agent switch
starts a new life and never resumes the earlier conversation, even after
switching back. The reuse success line below states which history reading
was available.

- **The restart limit.** A resume made by a restart, a retry, the server's
  replacement of an old instance or a held persona's own check counts
  toward the restart limit; at the limit the `SpawnCapReached` notice
  follows, as for any failed launch. A resume made by the persona's bring-up
  (at a server start, for a confirmed change, or after a bring-up retry)
  counts toward the 2, but not toward the limit, unless a restart joins it
  while it is still starting: the restart then counts it.
- **Once the limit is reached.** A restart that reaches the limit this way
  goes no further: nothing more is killed or launched for the persona. The
  same holds for a health check and for the server's replacement of an old
  instance that started below the limit (their lines are in the table
  below). A replacement that started with the persona already at the limit
  still launches it.
- **The server's own kill of the instance.** When the server itself ends
  the persona's instance (its own stuck launch, the *Launch stuck* notice,
  see
  [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice);
  the kills of the server's replacement of an old
  instance; or the server's end of an old instance that is the persona's
  own), a resume it ends is not counted: the server ended it, so it is no
  failed launch. No read made while that kill runs counts it as failed, it logs no
  `ended before reporting in` line, and the count of 2 stays as it is. A
  kill that did not end the instance (it failed, or will be tried later)
  leaves the resume to be counted as usual by the next read that finds its
  row ended. The relaunch that follows resumes again and counts as any
  resume does.
- **Starting the count over.** A resume whose session reports in starts the
  count of 2 over, even if the session dies later. So does a fresh launch
  that succeeds, or the persona's teardown. A fallback reuse spawn that
  does not succeed leaves the count as it is, so the next launch is a reuse
  spawn again, never a resume.
- **Where it falls back.** Only the persona's own launch (a start, a
  restart, a retry) falls back. The server's replacement of an old instance
  (its `live-row-sequence:` lines) and a held persona's own check still
  resume; their resumes still count toward the 2.

To follow it for one persona:

```sh
grep -h -E '\(key=<key>\)|persona=<key>\b' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | grep -i -E 'resum|cap reached|restart cap|at cap' | sort
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] spawnForPersona: attempting resume for "<name>" (key=<key>)`, then `[slack] spawnForPersona: resumed "<name>" (key=<key>)` | The `resume` call succeeded. It is not counted until the persona's row is read after it. | Nothing yet. |
| `[slack] <site>: <read> for <ref>: its resumed launch ended before reporting in (state=<state>) — <n> resume(s) in a row ended so; at 2 the ladder makes a reuse spawn in place of a resume` | A read of the persona's row found that resume's row `ended`, `missing` or gone (`no-row`) before its session started. `<site>: <read>` names the read that found it, for example `isSessionAlive: status` (a health check's or a restart's), `unavailable-retry: retry row read` (a retry's) or `spawnForPersona: collision get` (the next launch's); `<ref>` is `"<name>" (key=<key>)` or `persona=<key>`. `<n>` is how many resumes in a row have ended so. | Check the transcript (**What to check**, below). At `<n>` 1 the next launch still resumes. |
| `[slack] Resumed launch failed for persona=<key>: its row ended before reporting in — counted` | That resume was counted as one failed launch toward the restart limit. At the limit, `[slack] Cap reached for persona=<key> — notifying and stopping restarts` and the `SpawnCapReached` notice follow. | As above. A persona at the limit stays down until the server restarts (see "Session not restarting after crash" in `docs/troubleshooting.md`). |
| `[slack] spawnForPersona: "<name>" (key=<key>): its last <n> resumes in a row ended before reporting in — not resuming its transcript again: a reuse spawn of the same id brings it up fresh, without its conversation; nothing is deleted` | The fallback. The reuse spawn's own lines follow, then the persona's session starts on a new conversation. Logged again before each try while a reuse spawn does not succeed. | Nothing for the persona. Check the transcript to find out why its resumes failed. |
| `[slack] Restart for persona=<key> goes no further <before its relaunch decision\|before its launch> — the persona reached the restart cap while this restart ran; nothing more is killed or launched for it` | A read during this restart counted a resume that ended before its session started, and that failed launch reached the restart limit. Nothing more is killed or launched; the `Cap reached` line and `SpawnCapReached` notice came first. | As for the counted line above. |
| `[slack] health-check: persona=<key> is at cap — skipping tick`, just after the persona's `isSessionAlive: status for persona=<key>: its resumed launch ended before reporting in …`, counted and `Cap reached` lines | The health check's own read counted the resume and reached the limit, so the check scheduled nothing. | As above. |
| `[slack] live-row-sequence: not launching "<name>" (key=<key>) — the persona reached the restart cap while its sequence ran; no agent-director call, nothing counted or armed; the sequence ends without its launch` | The server's replacement of an old instance started below the restart limit, and a read of the persona's row while it ran (often its own) counted the resume and reached the limit, so it launched nothing. Its end line says `not launched (…; capped)` and `no retry timer armed`. | As above. |
| `[slack] counting the resumed launch of persona=<key> failed: <failure>` | An internal error after that resume was counted at the restart limit: its `SpawnCapReached` notice failed. The failure is still counted, and the persona is still at the limit. | Report it as a bug, with the persona's lines. Restart the server to retry the persona. |

**What to check.** The persona's row names the transcript the resume
loaded. Read it, read-only, while the persona still resumes (after the first
`ended before reporting in` line):

```sh
agent-director get --instance-id cscb_<key>
```

Use its `jsonl_path` verbatim. When that is empty, the location is unknown;
inspect agent-director's `transcript_status` and `prior_sessions` references
instead of constructing a path. After a fresh replacement the current row
belongs to the new session. Prior-session references do not verify file
readability or prove that conversation history was preserved.

Check its shape without printing it: it holds the persona's conversation.

```sh
f=<path to the transcript>
wc -c < "$f"
jq empty "$f"
grep -c -E '"type": ?"(user|assistant)"' "$f"
```

- `wc -c` prints `0`: the file is empty.
- `jq empty` reports a parse error at line 1: the file isn't JSON lines. One
  bad last line after good ones is a write cut short by a crash, which
  Claude Code skips.
- `grep -c` prints `0`: the file holds metadata lines only, no conversation.

Any of these is a transcript Claude Code can't resume, so the fallback was
right; the conversation can't be brought back from it. Look for what left
it so, such as a full or failing disk, or a copy or restore of the config
directory. If the transcript parses and holds conversation lines, the
session ended for another reason. A Claude Code release that exits on
`--resume` is one: see "Session crashes on resume with "sandbox required but
unavailable"" in `docs/troubleshooting.md`. Otherwise report it, with
the persona's lines.

## A persona posts a Not answering notice

When agent-director refuses a call that acts on a persona's session
(starting, resuming or stopping its instance, reading its screen, or typing
into it) while the server is launching or recovering that persona, the
server records that the persona's session is not answering. This is about
that one persona, not an agent-director outage: no outage notice is posted
for it. The refused call is retried on its own (see
[agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)).
The record ends as soon as the session answers again: a call that acts on
its session succeeds or is told the session is gone, or a health check or
retry finds its instance running
with its session connected and receiving messages. After a launch that timed
out (see [A launch that timed out](#a-launch-that-timed-out)), it also ends
once an AD row read finds that launch's instance started. A `status`, `get` or
`list` failure alone (a call that only reads the persona's state) never
starts it, ends it or produces these notices, and neither does a failure to
stop the instance's session (the `kill-failed` cause), which posts a *Kill
failed* notice instead (see
[A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice)).

While the record holds, accepted messages remain queued. Existing retry
and restart-cap rules still apply; only an eligible disconnected Slack
message can trigger a human restart after it is stored and acknowledged.

While the record holds, the persona's destination can get up to three
notices, each naming the persona's session (`"slack_bot_<key>"`):

| Notice | When it is posted | What it means | What to do |
|---|---|---|---|
| *Not answering* | At the next health check after the first refusal, if the session still isn't answering after that check. With `health_check_interval` `0`, at the first retry at least 2 minutes after the first refusal (a retry skipped because a launch was running counts). A single refusal that clears before then posts nothing. Never posted once *Still not answering* has been posted for the episode. Only while the server is retrying: not posted while the persona's retries are stopped, for any reason, until a later refusal in the same episode starts them again; never again in the episode once the persona was torn down or removed from the configuration, or the server is stopping. A health check that restarts the retries on its own does not allow it. | agent-director or tmux isn't answering for the persona's session. The server keeps retrying. | Nothing yet. |
| *Still not answering* | Once the session has not answered for longer than the alert threshold: the longer of agent-director's `stopping_window_seconds` and `starting_session_seconds`, plus 60 s, from the values in effect (see [agent-director's timing settings](#agent-directors-timing-settings)). At agent-director's defaults that is 6 minutes, and the notice says `over 6 minutes`. It doesn't wait for *Not answering* first. Only while the server is retrying: if the persona's retries stop before it is posted, it is not posted; if a later refusal in the same episode starts the retries again, it is posted once the time since the first refusal is over the threshold (at once when it already is), unless the persona was removed or the server is stopping. | It has lasted long enough to need a human. The retries continue; the notice stops nothing, counts toward nothing and takes no destructive action. | The read-only checks below. |
| *Answering again* | When the record ends, only if *Not answering* or *Still not answering* was posted for it. | The persona reaches its session again. | Nothing. |

The usual order is *Not answering*, *Still not answering*, *Answering
again*. When *Still not answering* comes first (for example with
`health_check_interval` `0` and an alert threshold of 180 s, whose alert
falls before the first retry at least 2 minutes after the first refusal),
*Not answering* is skipped: the order is *Still not answering*, then
*Answering again*.

Each is posted at most once per episode: from the first refusal until the
record ends. After it ends, a new refusal starts a new episode, which posts
them again. Removing the persona or stopping the server ends the episode with
no notice. The notices and the record behind them never make the server kill,
delete or relaunch anything, and never count toward the restart limit; any
relaunch comes from the ordinary retries, which never start a second
instance over one that is running.

**After *Still not answering*: read-only checks only.** Check the host's
tmux server and agent-director without changing either:

```sh
agent-director version
agent-director get --instance-id cscb_<key>
agent-director list --label service=cscb --label persona=<key>
agent-director read-pane --instance-id cscb_<key> --n-lines 1
```

Run them as the user the workers run as, in the bot server's launcher
environment. The `read-pane` reaches the persona's tmux session through
agent-director: an answer in time shows that tmux answers, and
`ErrTmuxUnresponsive` or `ErrCallTimeout` shows it still doesn't. It never
shows whose a session is (see its caveats under
[Listing instances](#listing-instances)): ownership comes from
agent-director's row (the `get` and `list` above), so never act on a session
because of it.

A command that hangs or times out points at the host (its load, or the tmux
server). Never run a command that ends a session or deletes a row to clear
it: the fix is the host's, and once agent-director and tmux answer, the next
retry brings the persona back and *Answering again* follows.

All of one persona's lines of this kind (replace `ops_bot` with the key):

```sh
grep -h -E 'persona-episodes: persona=ops_bot tmux-unresponsive |unavailable-retry: persona=ops_bot (stopped|kept)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] persona-episodes: persona=<key> tmux-unresponsive started — <verb> failed: <error>` | agent-director refused `<verb>` for the persona while it was being launched or recovered: `spawn` or `resume` (starting its instance), `read-pane` (reading its screen), `send-keys` (typing into it) or `kill` (stopping an instance it had found running). `<error>` is the error (see [The server log](#the-server-log), Error detail), usually `ErrTmuxUnresponsive` or `ErrCallTimeout`: agent-director, or the terminal sessions it drives, didn't answer in time. Logged once, at the first refusal; later refusals while the session still isn't answering log nothing. No notice yet. | Nothing at first: the retries bring the persona back once agent-director answers. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive onset posted — still not answering at <where>, <s> s after its first refusal` | *Not answering* was posted. `<where>` is `a health tick` or, with `health_check_interval` `0`, `a retry`. | Nothing yet. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive alert posted — not answering for <s> s, over its alert threshold of <s> s` | *Still not answering* was posted; the second number is the alert threshold in effect. | The read-only checks above. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive onset not posted — its alert already posted` | *Not answering* was due, but *Still not answering* had already been posted in this episode, so it was skipped. Logged once per episode. | The read-only checks above. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive onset not posted — its retry timer stopped and no refusal has re-armed it` | *Not answering* was due, but the persona's retries had stopped (see the `unavailable-retry` `stopped` line before it) and no later refusal had started them again, so it was skipped. It can still be posted in this episode if a later refusal starts the retries again; after a `stopped` reason of `the persona was torn down`, `the persona is not in the applied configuration` or `the server is shutting down`, it never is. Logged once per episode. | Follow the `stopped` line's reason (see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)). |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive alert check cancelled — its retry timer stopped: <reason>` | The persona's retries stopped (`<reason>` matches the `unavailable-retry` `stopped` line) before *Still not answering* was due, so it will not be posted unless the retries start again. With `<reason>` `the persona was torn down`, `the persona is not in the applied configuration` or `the server is shutting down`, it never comes back in this episode, even when an earlier stop had already cancelled it (that later stop logs no second line). | Follow the `stopped` line's reason (see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)). |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive alert check armed again — a new refusal armed its retry timer again` | A new refusal restarted the retries in the same episode, so *Still not answering* is due again, timed from the first refusal. Never logged after the persona was torn down or removed from the configuration, or the server began shutting down, in this episode. | Nothing yet. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive ended — <reason>` | The persona's session answers again. `<reason>`: `a tmux-touching call succeeded or answered GONE` (a call on its session went through, or agent-director reported the session gone, which the recovery then handles), `a health tick found its row live and its session connected` or `a retry found its row live and its session connected` (the persona is being served), `after a launch timeout, this launch's row left pending for a live state` (a read found the timed-out launch's instance started; the `this launch's row left pending` line follows, see [A launch that timed out](#a-launch-that-timed-out)), or `the persona latched` (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice); no *Answering again* follows, and the retries were already stopped). Otherwise the retries then stop (`stopped — the tmux-unresponsive condition ended`), or go on when a `kept` line follows. When the end came during a retry and a later call in that same retry was refused again (a `tmux-unresponsive started` line follows), a new episode begins and the retries go on with no `stopped` line. When the call that went through launched the instance (`spawn` or `resume`), its new session may not have started yet, so the `kept — … its row last read pending` line follows and the next retry checks the instance. | Nothing. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive recovery posted` | *Answering again* was posted, right after the `ended` line. | Nothing. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive onset not posted — muted, its persona teardown was submitted; …`, `… alert not posted — muted, its persona teardown was submitted; …`, `… recovery not posted — muted, its persona teardown was submitted` | A confirmed change queued the persona's teardown, so the notice was not posted (it counts as posted). Once the teardown starts, such a notice goes to a `persona-teardown-notice` entry instead (see [A notice raised during a teardown](#a-notice-raised-during-a-teardown)). | Nothing. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive recovery not posted — a silent end (a CONFLICT answer ended it)` | The record ended, after *Not answering* or *Still not answering*, on an answer whose own notice follows, so *Answering again* was not posted. | Follow that notice. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive alert check not armed: <error>`, `… alert check failed: <error>`, `… alert check cancel failed: <error>`, `… onset check at a retry failed: <error>`, `[slack] persona-episodes: tmux-unresponsive onset check at a health tick failed: <error>`, `[slack] persona-episodes: persona=<key> tmux-unresponsive episode close step failed: <error>`, `[slack] health-check: the tick-end hook failed: <error>`, `[slack] health-check: the tick's start time could not be read: <error> — no tick-end hook this tick` | An internal error: a notice may be missing, but the retries go on unchanged. | Report it as a bug, with the persona's lines. |
| `[slack] persona-episodes: tmux-unresponsive health-check mode read failed: <error> — taken as on` | An internal error reading `health_check_interval`; the notice is timed as with the health check on. | Report it as a bug. |
| `[slack] health-check: the tick failed: <error>` | An internal error ended one health check early, outside any one persona's check (for example, reading the list of personas failed). The *Not answering* check at the end of that health check still runs, and the next health check runs as usual. | Nothing if it happens once. If it repeats, report it as a bug, with the lines around it. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive notice failed: <error>` | An internal error handing one of the three notices to the persona's notifier; it is not posted again in the episode. (A notice that reaches the notifier but can't be delivered shows as [`persona-destination-failed`](#persona-destination-failed) instead.) | Report it as a bug, with the persona's lines. |

---

## A persona posts a Held: tmux session conflict notice

The server met one of two things:

- agent-director refused to act on the persona's tmux session because of a
  session conflict (`ErrTmuxSessionConflict`), when the server launched or
  resumed the persona or brought it up fresh on its own instance id (a reuse
  spawn, after a resume that found no conversation), during an outcome-only
  prompt-row or teardown probe, during reconnect keys, or when the server
  killed the persona's old session before a restart's relaunch, or while it
  replaces the persona's old instance, or when it ended its own stuck launch
  (a `kill refused … CONFLICT` line from `killSession (restart adapter)`,
  `live-row-sequence` or `pendingRowRule stuck-launch abort`; see
  [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice)). A kill refused as
  "not this launch's session" on a live row means a session left over from
  an earlier launch holds the persona's session name and nothing was sent;
  the server never sends that kill again;
- agent-director had noted conflicting labels on the persona's own row
  (its liveness note `provenance_conflict`) when the server read that row:
  while launching the persona (the row read after the instance id was
  already taken, or before bringing up fresh a persona whose resume found
  its transcript missing),
  or while checking whether a session whose row reads `working` is really
  idle, or right after the server's own `find-missing` run listed the
  persona's row as unverified (the server then reads that row once), or when
  a server start listed its agent-director instances before its clean-up of
  old ones. This is the "Conflicting labels" case below.

A confirmed change's teardown of the persona (a removal, or the old half
of a destructive change) holds nothing: when its kill meets a session
conflict, nothing latches and nothing is posted. The conflict is written to
`server.log` and a `persona-teardown-notice` entry,
`agent-director kill of cscb_<key> refused at a try: outcome=not-killed class=CONFLICT …`
(or `refused at a status read between its tries`), and a *Held:* notice
that a launch still running raises during the teardown is written there too,
not posted (see
[A notice raised during a teardown](#a-notice-raised-during-a-teardown)).
The "What to do" below still applies to the session it names.

Only the persona's own row, for a persona in the configuration, counts.
agent-director's other liveness notes (such as `tmux_server_changed` or
`process_not_seen_session_present`), and any note on a row that is not one
of your personas' own, never hold a persona.

The persona is then held: the persona's destination gets one *Held: tmux
session conflict* notice naming the persona and its session, and the server
attempts nothing more for it but its own check every 2 minutes (see
**The server's own check** below).

A persona held at a start keeps its instances: that start's clean-up of old
instances ends none of them, neither its own nor any other carrying its
label, even one in another working directory or config directory (the
`latched from its own listed row` line below).

While the persona is held:

- startup dialogs await a human;
- its starting instance gets no *Session not starting* notice and no
  check with agent-director but the server's own check below (a
  `pending-row: … rule (<origin>): no lap, run or post — the persona is
  latched` line at most);
- it is not launched, resumed or reconnected, by the start, a bring-up, a
  restart or a retry, and no agent-director call is made for it, except by
  the server's own check below;
- a restart for it does nothing and counts nothing;
- its automatic retries stop; a retry armed later stops at its first try,
  with no agent-director call;
- the health check still reads it, but never restarts it, reconnects it or
  posts a notice for it;
- accepted messages remain queued, with no message-triggered restart while held;
- a *Not answering* record ends with no *Answering again*, and an
  *Unclassified agent-director error* episode ends with no notice;
- nothing is killed, deleted or counted toward the restart limit for it
  by the server on its own (a confirmed removal or destructive change still
  tears it down; see **How a hold clears**), and no `Spawn failure:` notice
  is posted.

Other personas are not affected.

**The server's own check.** Every 2 minutes, whatever
`health_check_interval` is (`0` included), the server checks each held
persona once: the first check 2 minutes after the hold began, each next one
2 minutes after the previous one finished. A check reads the persona's
agent-director row once, then makes at most one more call, the one the
hold's case allows, or none:

- *This row's own id*: a one-line look at the session's screen through
  agent-director, only for a refused resume or relaunch on the persona's
  row, and only once that row reads `ended` or `missing`; once a launch
  tried after such a look is refused again with this case, the looks stop
  for the rest of the hold, and each check that reads the row `ended` or
  `missing` tries the refused launch once more instead;
- *The agent's pane was not found*: the same one-line look (for a refused
  resume or relaunch, only once the row reads `ended` or `missing`);
- *Left over from an earlier life*, *No valid instance id*, *A different
  instance id*, *Another agent-director store*: a refused resume or
  relaunch tried once more, once the row reads `ended` or `missing`;
- a refused first launch (`refused=plain-spawn`, any case but the pane
  case): nothing while the row reads as running or still starting; on an
  `ended` or `missing` row one launch on that row; with no row, the launch
  tried once more;
- *Not this launch's session*: only the read, until the row reads `ended`
  or `missing` or is gone; then one relaunch (a resume when the row has a
  conversation, else a fresh launch on the row, or a first launch when no
  row is left). The refused kill or keystroke is never sent again;
- *Conflicting labels*: the read shows whether the labels are still noted;
  while they are, nothing. Otherwise: on a row still starting, a one-line
  look at its screen that types nothing; on a running row, one restart
  attempt, as for any persona; on an `ended` or `missing` row, the refused
  resume or relaunch tried once more (one restart attempt when the hold came
  from anything else);
- an unrecognised description, and the cases in the two *Held:* sections
  below: only the read.

Apart from that one restart attempt, a check never ends a session or types
into one while the persona stays held. An answer that tells the server
nothing (agent-director not answering or unable to act right now, tmux
unavailable, an error it can't classify, an instance id already in use)
keeps the hold and raises no other notice: no *Not answering*, *tmux
unavailable* or *Unclassified agent-director error* notice and no automatic
retries. agent-director refusing its config file keeps the hold and raises
that notice (see
[agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)).
A launch or restart attempt, or the look at a still-starting screen,
answered with another case, an unusable tmux session name, or a read that
finds a launch start not recorded, holds the persona again with one new
notice, and later checks follow the new hold; the same case again changes
nothing and posts nothing. A look at the screen that finds the problem gone
does not end the hold by itself: in the same check the server runs
agent-director's `find-missing` once, then tries the refused launch once
more (one restart attempt when the hold came from anything but a launch),
and that launch's answer decides. When that `find-missing` run fails
(agent-director not answering or unable to act right now, tmux unavailable,
agent-director refusing its config file, an error it can't classify),
nothing is tried in that check and nothing is posted; a refused config file
or unavailable tmux still raises its own notice.

The restart limit wins over the check. For a persona that has reached it (5
failed launches in a row, with its `SpawnCapReached` notice), the check makes
no launch and no restart attempt, and no `find-missing` run after a look at
the screen that finds the problem gone; it logs one `is at the restart cap`
line instead (see the table below). It still reads the row, and looks at the
screen when the case calls for it, so a hold that clears on that read still
clears; one that clears only when a launch or restart attempt is not refused
stays held. See **A held persona at the restart limit** below.

Each check logs one line, `[slack] conflict-latch: re-check of "<name>"
(key=<key>) — case=<case> step=<step> call=<call> answer=<answer>` (see the table
below). A check whose answer is `no-information` needs nothing from you: the
next check comes 2 minutes later.

**How a hold clears.** The hold clears on its own once its cause is gone,
found by the server's own check every 2 minutes; no restart is needed. After
a human follows the "Operator actions" section of agent-director's README,
the server notices within 2 minutes, or, on the operator's say-so, the hold
is cleared at once by hand (see
[Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch)),
which also ends a hold the check cannot clear. By the hold's case:

| Hold (`case=`) | What the check looks for | It clears when |
|---|---|---|
| Any but `not-this-launch` | The persona's row, at each check | The row is gone, or it reads running when the hold began on a row recorded `ended`, `missing`, `pending` or `no-row` (`state=` in the `latched` line); never while conflicting labels are still noted. A refused first launch or relaunch on the row (`refused=plain-spawn`, `refused=reuse-spawn`) whose row is gone is tried again instead. |
| `own-id`, `pane-not-found` | The one-line look at the screen | The look finds the problem gone, and the refused launch (or restart attempt) tried once more after one `find-missing` run is not refused. |
| `leftover`, `no-valid-id`, `different-id`, `another-store` | The refused resume or relaunch, tried again once the row reads `ended` or `missing` | That launch is not refused. |
| `refused=plain-spawn`, any case | The launch tried again (no row: as it was; `ended` or `missing`: a launch on that row) | That launch is not refused. |
| `not-this-launch` | The row reading `ended` or `missing`, or gone | The one relaunch is not refused; a running row never clears it. |
| `conflicting-labels` | The note on the row | The note is gone, and the look at a still-starting screen finds a screen or no session, or the restart attempt or launch is not refused. |
| `unusable-recorded-name` | The row | The row is gone; the persona comes up fresh. |
| `launch-start-not-recorded` | The row | The row reads running, `ended` or `missing`, or is gone. |
| `unrecognised`, `never-reported-in` | The row | Only as the first row says; otherwise only `clear-latch`, a removal, a destructive change or a server restart ends it. |

A launch or restart attempt is "not refused" when it succeeds or fails
outright (agent-director could not create its session, or the working
directory is missing); a failure is counted toward the restart limit with
its usual notice.

**What a clear posts.** One recovery notice per clear, to the persona's
destination: *Conflict cleared* for a tmux session conflict, *Hold cleared*
for an unusable tmux session name or a launch start not recorded. It says why
(the row is gone, the row reads a state, a retry was not refused, the row
finished and a relaunch was not refused, or it was cleared by hand) and closes with "CSCB is recovering
this persona again." Nothing is posted before a launch the check makes; only
its answer clears.

**What follows a clear.**

- Cleared by the check's read (row gone or running), by the look at a
  still-starting screen, or a launch start not recorded whose row reads
  `ended` or `missing`, or by hand (`clear-latch`): nothing was launched, so
  the persona is brought up at once, as a restart would. At the restart
  limit a clear by the check launches nothing, while a clear by hand also
  clears the limit and brings the persona up (**A held persona at the
  restart limit** below). After a clear by the
  read or by hand the server first runs
  `find-missing` once; if conflicting labels are still noted after it, the
  persona is held again with one new notice, and if that run fails nothing is
  launched then and the persona's automatic retries take over.
- Cleared by a launch or restart attempt the check made: that attempt's
  result stands; nothing is launched a second time.

**Held again.** A launch the check makes that meets the same case keeps the
hold and posts nothing; another case, or an unusable tmux session name,
holds the persona again with one new hold notice and no recovery notice. A
persona whose hold cleared and that later meets a problem again is held
again, with one new notice.

**The other ends.** The operator's `clear-latch` ends the hold, with one
recovery notice (see
[Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch)).
Removing the persona from the configuration (a
confirmed change) ends its hold, with no post. A destructive change (its
name, credentials file or working directory) also brings the persona up
unheld; it is held again, with one post to its destination, only if it meets
a conflict again: at its launch, or when the server later reads conflicting
labels on its own row. The hold is kept in the server's memory only, so a
server restart drops every hold; a persona whose conflict is still there is
held again, with one new post: by that start's listing, when conflicting
labels are still noted on its own row, or else at its next launch. For a session with no
valid label (`case=no-valid-id`) on a finished row, that launch's resume
finds no conversation and its reuse spawn of the same instance id meets the
session again (`refused=reuse-spawn`); nothing is deleted.

**A held persona at the restart limit.** The restart limit wins over the
hold. While the persona is held, its check makes only reads, and each check
that would have launched or made a restart attempt logs `[slack]
latch-recheck: "<name>" (key=<key>) is at the restart cap — no <call> in this
re-check; the persona stays latched (…)`, with the check line's `answer=`
`no-information (at-cap)` (or `probe-cleared (<kind>); no retry (at-cap)`
after a look at the screen).

When the operator ends the hold with `clear-latch`, the clear also clears
the persona's restart limit, before the bring-up that follows it: the
recovery notice is posted, `clear-latch` answers `cleared the latch of
persona "<name>" (key=<key>)`, and the persona is brought up at once: after
the `find-missing` run, its `latch-clear: … answered <outcome>` line shows
the bring-up (`launched` when it came up). Its count of failed launches
starts again from 0, so it reaches the limit again only after 5 more failed
launches in a row, with a new `SpawnCapReached` notice.

When the server's own check clears the hold, the limit still applies: the
recovery notice is posted, but the bring-up after the clear launches
nothing: `[slack] Restart retry skipped for persona=<key> — the persona is
at the restart cap; nothing killed or launched`, then the `latch-clear: …
answered capped` line (while other work for the persona is still running,
the skip line names that work and the answer is `in-flight`). Here the
notice's closing "CSCB is recovering this persona again." does not mean the
persona comes back. The persona stays down, unheld, and accepted messages remain queued
while the restart limit applies. `clear-latch` does not help then:
for a persona that is not held it changes nothing. The fix is the
operator's server restart (`claude-slack-channel-bots stop &&
claude-slack-channel-bots start`), which clears the limit and drops every
hold; a persona whose cause is still there is held again, with one new
notice. A destructive change to the persona also clears both.

**The clear line.** Each clear logs one line:

```text
[slack] conflict-latch: persona=<key> cleared — case=<case> session="<name>" reason="<reason>"; recovery notice posted
```

It means the hold ended for `<reason>` and the recovery notice was posted;
the check's own line shows `answer=cleared (…)` or, after a look at the
screen, `probe-cleared (…); …`. A clear by hand has `reason="cleared by
hand"` and no check line before it. The cause is whatever removed the problem,
usually a human following "Operator actions". Nothing to fix: watch the
`latch-clear:` lines that follow for the bring-up (table below). With
`recovery notice not posted (the notice episodes are closed)` the server was
shutting down. To see only the clears:

```sh
grep -h -E 'conflict-latch: persona=ops_bot cleared — |latch-clear: .*(\(key=ops_bot\)|persona=ops_bot[^_a-zA-Z0-9])|clear-latch: .*\(key=ops_bot\)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

**The notice.** It is posted once per hold, even when the persona already
has a *Waiting on a prompt* or *Not connected* notice. Its first line names
the session and the case. For a refused launch or resume, its next line
quotes agent-director's description (`agent-director said: "…"`), with
anything that looks like a token removed. For a hold set from conflicting
labels noted on the row, the session is the persona's own
(`slack_bot_<key>`) and there is no `agent-director said` line, since the
note carries no description. Then, for every case but one, a pointer to the "Operator
actions" section of agent-director's README; then the read-only `list`
check below; and last, that it is for a human only.

| Case | What it means | Notice carries |
|---|---|---|
| This row's own id | The persona's own session, or its worker process, still runs although agent-director has marked the persona finished; the worker may be hung. | The pointer |
| Left over from an earlier life | A session left over from an earlier launch of this persona holds the name, or still carries the persona's label under another name. | The pointer |
| Not this launch's session | A session left over from an earlier launch of this persona is there. | The pointer |
| No valid instance id | A session with no valid agent-director label holds the name. | The pointer |
| A different instance id | Another agent-director row's session holds the name. | That the session must not be ended; **no pointer** |
| The agent's pane was not found | The worker's recorded pane is gone or was replaced, or a leftover session has no pane agent-director can find. | The pointer |
| Conflicting labels | Two sessions carry the same launch's agent-director label, or an agent-director label value is set at tmux's server, global or global-window scope. | The pointer |
| Another agent-director store | A worker of another agent-director store sharing this tmux server holds the name. | That the session must not be ended, then the pointer |

A description the server does not recognise gets a general first line with
no case, and the pointer. The `case=` value in the log lines below is one of
`own-id`, `leftover`, `not-this-launch`, `no-valid-id`, `different-id`,
`pane-not-found`, `conflicting-labels`, `another-store`, `never-reported-in`
or `unrecognised` (the last two get the general first line).

**The fix is a human's.** For every case with a pointer, a human follows the
"Operator actions" section of agent-director's README for the session the
notice names. This skill describes no step of it and takes none; no bot acts
on the notice, including a persona that sees the post. Never act on the
named session, and never on one of the two sessions that must not be ended.

**Read-only checks only.** The notice's own check shows which agent-director
rows record the session name. Run it on the command line; over MCP, `list`
ignores this filter:

```sh
agent-director list --tmux-session-name '<name>'
```

The notice's line quotes the name for the shell (single quotes, each `'` in
it written `'\''`; a plain name reads
`agent-director list --tmux-session-name 'slack_bot_dev'`). When the name
holds a control character, a line or paragraph separator, or a backtick, or
when rendering it as the notice renders agent-director's text would change
it (a token-like part redacted, leading or trailing whitespace trimmed, a
name of whitespace alone included, or the name cut at the length cap), the
notice leaves the line out and says "The session name could not be shown
safely." instead: a command filtering on a changed name would list nothing.

**After a launch's plain spawn met the conflict** (`refused=plain-spawn` in
the `latched` line below), the persona's own row reads one of two ways, and
either is expected. Which one depends on where agent-director refused, not
on the `case=` word: `case=leftover` and `case=conflicting-labels` can come
from either place.

```sh
agent-director get --instance-id cscb_<key>
```

| What `get` shows | Why | What to do |
|---|---|---|
| No row (`ErrSpawnNotFound`) | agent-director's scan before the spawn refused (a session left over for the instance id, or conflicting labels at server, global or global-window scope) and wrote nothing. | As for the notice. |
| The row reads `ended` | The spawn wrote its row, then its tmux call met "duplicate session" (a session already holding the name that the scan did not count, with any case), and agent-director ended the new row at once. No hook of the session holding the name revives that row. Rarely it reads `pending` instead, when agent-director could not write the end. | As for the notice. The server launches nothing over the row while the persona is held. |

Either way the persona is held, nothing was killed or counted, and the
server takes no further step for it.

**Not a hold: a row `ended` after tmux could not answer.** A launch's plain
spawn that met a session holding the name, and then could not look that
session up because tmux did not answer (the refusal line names
`ErrTmuxUnresponsive` or `ErrTmuxNotAvailable`, and agent-director's
description says the new row was ended), also leaves the row `ended`. The
persona is not held and no *Held:* notice is posted; nothing is counted.
Its next try recovers it with no action: that launch finds the instance id
taken, reads the row `ended`, and (after a resume that finds no
conversation, when `resume_enabled` is on) brings the persona up on its own instance id (a
`reuseSpawnForPersona:` line), never with a second plain spawn. If tmux
stays unavailable, see **tmux isn't available** in
[agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).

All of one persona's hold lines (replace `ops_bot` with the key):

```sh
grep -h -E 'conflict-latch: (persona=ops_bot |re-check .*\(key=ops_bot\) )|latch-recheck: .*\(key=ops_bot\)|latch-clear: .*(\(key=ops_bot\)|persona=ops_bot[^_a-zA-Z0-9])|clear-latch: .*\(key=ops_bot\)|(\(key=ops_bot\)|persona=ops_bot): .*— CONFLICT: |(\(key=ops_bot\)|persona=ops_bot): (its row carries the liveness note provenance_conflict|applying the note rule failed)|\(key=ops_bot\) is latched — the wait ends|(\(key=ops_bot\)|persona=ops_bot) is latched after (the findMissing sweep|its )|reconnectSession: persona=ops_bot is (working|waiting|ask_user|check_permission) and is latched|\(key=ops_bot\) reads (ask_user|check_permission) and is latched|\(key=ops_bot\): forgetting its latch failed|\(key=ops_bot\) — .*latched \(case=|\(key=ops_bot\) (latched from its own listed row|is latched \(case=)|(Not scheduling|Skipping) restart for persona=ops_bot — the persona is latched|Session relaunch for persona=ops_bot ended latched|reconnectSession: persona=ops_bot is latched|unavailable-retry: persona=ops_bot (stopped.* — the persona is latched|the latched query failed)|persona-episodes: persona=ops_bot ((tmux-unresponsive|unclassified-error) ended — the persona latched|conflict notice failed)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] <site>: <step> refused for <persona>: <error> — CONFLICT: the persona latched; no spawn-failure notice; nothing more is called` | A launch step or a kill was refused with `ErrTmuxSessionConflict`. `<site>: <step>` is `spawnForPersona: <step>` (a launch step: `spawn`, `retry-spawn`, `resume` or `fresh spawn after ErrSpawnNotFound on resume`), with `<persona>` `"<name>" (key=<key>)`; or `reuseSpawnForPersona: reuse spawn` (bringing the persona up fresh on its own instance id: after a resume that found no conversation, or a replacement's launch), with `<persona>` `"<name>" (key=<key>)`; or `live-row-sequence: kill` (a kill while the server replaces the persona's old instance). The kill is not tried again. The launch or restart stops there: nothing is killed, deleted or launched after it. Logged once the persona is held, so it comes after the `latched` or `relatched` line below. | As for the notice. |
| `[slack] spawnForPersona: <step> refused for "<name>" (key=<key>): <error> — CONFLICT: the persona was latched elsewhere during the latch-time status read, so that latch stands; no spawn-failure notice; nothing more is called` | A launch step was refused with `ErrTmuxSessionConflict`, but by the time the one state read made right after it returned, the persona had already been held by another check (such as the health check). That hold stands, with its own notice; the conflict adds no hold and no notice. The launch stops there. | As for the notice the persona's destination has. |
| `[slack] <site>: pane read refused for persona=<key>: <error> — CONFLICT: <outcome>; nothing is typed and nothing more is called for it` | An outcome-only AD probe during prompt-row recovery or teardown was refused as a session conflict. The persona is held. Pane contents never reach CSCB policy. | As for the notice. |
| Any of the lines above ending `— CONFLICT: the persona is not in the applied configuration (case=<case> refused=<operation>), so nothing is latched or posted; …`, or of the `UNUSABLE NAME` lines (see [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice)) ending `— UNUSABLE NAME: the persona is not in the applied configuration (case=unusable-recorded-name refused=none), so nothing is latched or posted; …` | agent-director refused the call as for the line's other form, but the persona is no longer in the applied configuration: a launch or check begun before an apply removed the persona answered after it, and the persona's teardown had not yet begun its turn (or had finished). `<case>` and `<operation>` name the case and the refused operation the hold would have recorded. Nobody is held, no notice is posted and no startup-errors entry is written; the step stops there as for a hold. Once the removed persona's teardown has begun its turn, the same answer from a launch it waits for holds the persona as usual: the line ends as the hold's line does, its notice is written as one `persona-teardown-notice` entry (never posted), and the teardown drops the hold once that launch has settled. | Nothing. |
| `[slack] configured-persona query for <persona> failed: <error> — the latch entry latches as for a configured persona` | A CONFLICT or UNUSABLE NAME answer came in, and checking whether the persona is still in the applied configuration failed. The server holds the persona as it would a configured one, so the hold's own lines and notice follow. | Report it as a bug, with the persona's lines. If the persona is still configured, act on its notice. |
| `[slack] <site>: <what> for <persona>: its row carries the liveness note provenance_conflict (state=<state>) — the persona latched; nothing more is called for it` | agent-director has noted conflicting labels on the persona's own row, and the server read that row. `<site>: <what>` is `spawnForPersona: collision get` (a launch found the instance id taken and read its row) or `spawnForPersona: ErrJsonlMissing diagnosis get` (a resume's transcript was missing; no history diagnosis is reported, and nothing is launched), with `<persona>` `"<name>" (key=<key>)`; or `<prefix>: post-sweep get` (the server's `find-missing` run listed the persona's row as unverified, and the server read it once; `<prefix>` names the step that ran it, such as `escalate-dead`, `spawnForPersona: before resume`, `waitForWaitingAndReconnect`, `reconcileOrphans`, or `latch-clear`, the run right after a hold cleared, so the persona is held again with a new notice: see **How a hold clears** above), with `<persona>` `persona=<key>`; or `reconcileOrphans: start sweep list` (a server start listed its agent-director instances before its clean-up of old ones; the `latched from its own listed row` line follows), with `<persona>` `"<name>" (key=<key>)`. `<state>` is the state that read gave (for the start's listing, the state the row was listed in). Nothing more is called for the persona: the launch stops, or the wait or check ends. Logged once the persona is held, so it comes after the `latched` or `relatched` line below. With `the persona relatched` the hold now records this case and a new notice was posted; with `the persona was already latched with this case` nothing new is posted. | As for the notice. |
| `[slack] <site>: <what> for <persona>: its row carries the liveness note provenance_conflict, but persona=<key> is not a persona of the applied configuration — the note is not applied`, `[slack] <site>: <what> for <persona>: its row carries the liveness note provenance_conflict, but the row is not the persona's own (instance_id="<id>") — the note is not applied` | The note was read, but on a row that is not the own row of a persona in the configuration (for example, the persona was removed meanwhile). Nobody is held and nothing is posted; the server goes on as if the row had no note. | Nothing. |
| `[slack] <site>: <what> for <persona>: its row carries the liveness note "<note>", which latches no one — going on` | agent-director noted something else on the persona's row (for example `tmux_server_changed` or `process_not_seen_session_present`). Only conflicting labels hold a persona; the server goes on. Logged once per persona for a note: again only when the note changes, after a read showing no note or conflicting labels, or after the persona reconnects, is found healthy again or is removed. Not a hold line, so the grep above leaves it out. | Nothing. |
| `[slack] waitForWaitingAndReconnect: "<name>" (key=<key>) is latched — the wait ends; nothing more is called and nothing is typed` | A launch waiting on the persona's `working` row found the persona held (by the wait's own AD row read or another path meanwhile). The wait stops: nothing is typed and no *Not connected* notice is posted. | As for the notice. |
| `[slack] reconnectSession: persona=<key> is <state> and is latched — deferring; no deferral noted, no notice, nothing typed` | The health check's reconnect, about to read the screen of an `ask_user` or `check_permission` row, found the persona held: that read held it (a conflict or an unusable tmux session name), or it was already held and the screen was not read. Nothing is typed, no *Waiting on a prompt* notice is posted and the held-back time is not counted. | As for the notice. |
| `[slack] spawnForPersona: "<name>" (key=<key>) reads <state> and is latched — no action; nothing typed and nothing more is called for it` | A launch found an `ask_user` or `check_permission` row and the persona held: its screen read held it, it was already held and the screen was not read, or another check held it while the read was out. Nothing is swept, resumed, killed or launched. | As for the notice. |
| `[slack] <prefix>: after the findMissing sweep for <ref> — one get of each configured persona's own row in unverified_ids: persona=<key> <read\|latched\|absent\|refused (<failure>)\|skipped (latched)>, …` | The server's `find-missing` run listed these eligible personas' unprotected own rows as unverified, so it read each once, all at once, before going on, except a persona already held by a conflict; personas are listed in `unverified_ids` order. Refused personas and other protected or ineligible rows are excluded before reads and omitted from this summary; "configured" in the emitted line names only entries that passed those checks. Logged when at least one of your personas was read or skipped. `latched` means the read held that persona (conflicting labels noted on its row, its row pending with no launch start, or an unusable tmux session name; that read's line and the `latched` line come before this one); `read` means no hold; `absent` that the row is gone; `refused` that agent-director refused the read (with `<prefix>` `reconcileOrphans`, the start sweep, it can also be an unusable tmux session name, which holds nobody there: its `UNUSABLE NAME met in the start sweep` line comes first, see [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice)): for the persona whose step ran the sweep, that step stops (its `post-sweep get refused` line follows); for any other persona it changes nothing; `skipped (latched)` that the persona was already held, so its row was not read and no new notice was posted (it stays held; its step stops as for any hold). Rows that aren't your personas' own are never read. The grep above leaves it out; a `latched` persona's hold shows in its note line, which the grep keeps. | For `latched`, as for the notice; otherwise nothing. |
| `[slack] spawnForPersona: "<name>" (key=<key>) is latched after the findMissing sweep before resume — not resuming; nothing more is called for it` | A launch recovering a dead session ran `find-missing` first, and the persona was held by then (that run's read of its row, or another path meanwhile). Nothing is resumed, killed, deleted or launched. | As for the notice. |
| `[slack] <prefix>: <persona> is latched after the findMissing sweep — its row is not read; nothing more is called for it` | A persona whose row reads `ask_user` or `check_permission` had its `find-missing` run, and was held by then. `<prefix>` is `spawnForPersona: prompt row` (a launch: nothing is resumed or launched) or `reconnectSession: prompt row` (the health check's reconnect after 10 minutes of holding back: no *Waiting on a prompt* notice and no relaunch). | As for the notice. |
| `[slack] <site>: <persona> is latched after its <what> — nothing more is called for it` | A read of the persona's row came back and the persona was held by then: by another check while the read was out (such as the health check), or by that read itself (its own hold line comes first). `<site>: … <what>` is `spawnForPersona: … collision get` (the row read after the instance id was taken: nothing is spawned, killed, deleted, resumed or launched), `spawnForPersona: … ErrJsonlMissing diagnosis get` (the row read before bringing the persona up fresh after a missing transcript: no history diagnosis is reported, and nothing is launched), both with `<persona>` `"<name>" (key=<key>)`, or `<prefix>: … status read after the findMissing sweep` for a prompt row, `<prefix>` as in the line above (a launch does nothing more; the health check's reconnect posts no *Waiting on a prompt* notice and relaunches nothing). | As for the notice. |
| `[slack] <site>: <what> for <persona>: its row carries the liveness note provenance_conflict (state=<state>) — latching the persona failed: <error>; nothing more is called for it`, `[slack] <site>: <what> for <persona>: its row carries the liveness note provenance_conflict, but the configured-persona query failed: <error> — the note is not applied`, `[slack] <site>: <what> for <persona>: applying the note rule failed: <error>` | An internal error while applying the note. With `latching the persona failed`, that launch, wait or check still stopped, but the hold may not be recorded and the notice may be missing. With the other two, the note was not applied and nobody was held. | Report it as a bug, with the persona's lines. |
| `[slack] conflict-latch: persona=<key> latched — case=<case> session="<name>" refused=<operation> state=<state>[ message="<description>"]` | The persona is held. `<operation>` is the refused call (`plain-spawn`, `reuse-spawn` or `resume`), or `bring-up` for a hold set from conflicting labels noted on its row (`case=conflicting-labels`, `session="slack_bot_<key>"`, no ` message=`); `<state>` is the state the server last read for its row before that call, or, when it had read none (the first spawn), the state one read right after the refusal gives (`no-row` when there is no row, `unreadable` when it could not be read), or for a noted row the state that read gave; ` message="…"` is agent-director's description, redacted, when it gave one. The notice is posted right after. | As for the notice. |
| `[slack] conflict-latch: re-check of "<name>" (key=<key>) — case=<case> step=<step> call=<call> answer=<answer>` | The server's own check of the held persona, one line every 2 minutes. `step` is what its first read of the row decided: `step-2` (the usual case: the row was there and the check went on to decide from it), `spawn-retry` (no row, and the hold came from a refused launch: that launch is tried again), `finished-row-retry` (no row, for a *Not this launch's session* hold: the persona is relaunched on its instance), `clear-reported-in` or `clear-gone` (the read itself showed the problem gone), `no-information` (the read failed) or `not-decided` (the read itself held the persona for another reason, or it was no longer held). `call` is the one call it made after reading the row: `none`, `read-pane` (the one-line look at the screen), `read-pane-pending` (the look at a still-starting screen of a *Conflicting labels* hold), `plain-spawn`, `reuse-spawn` or `resume` (the refused launch tried once more, or its replacement), `restart-decision` (one restart attempt), `finished-row-retry` (a *Not this launch's session* hold's read found nothing to relaunch) or `finished-row-retry:<launch>`. `answer` is what came of it: `still-latched` (the problem is still there), `no-information` or `no-information (…)` (the answer told the server nothing: agent-director not answering, tmux unavailable, an unclassified error, an instance id in use; `no-information (at-cap)` when the check made no launch or restart attempt because the persona is at the restart limit; `no-information (not-up)`, `(held)` or `(sequence-waiting)` when the check tried no launch because the persona is not up, is held on `ErrInvalidFlags`, or its working directory is held for an old instance; `no-information (observer-failed)` when its restart attempt could not be made), `config (config)` (agent-director refuses its config file), `kept (…)` (a look at the screen gave an answer that changes nothing), `probe-cleared (<kind>); <what came of it>` (the look at the screen found the problem gone; `call` then reads `read-pane+none` (with `no retry (at-cap)` for a persona at the restart limit: no `find-missing` and no launch), `read-pane+find-missing` when the `find-missing` run failed, or `read-pane+find-missing+<launch>` for the launch tried after it, whose answer decides), `relatched (case=<case>)`, `relatched-by-read (case=<case>)` or `unusable-name: …` (held again for another reason, with one new notice), `cleared (…)` (the hold ended, with one recovery notice and its `cleared` line), `not-latched` or `not-applied`. | For `no-information`, nothing: the next check comes 2 minutes later. For `config`, see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). For a new hold, follow its notice. For `cleared`, nothing. Otherwise as for the notice. |
| `[slack] conflict-latch: persona=<key> cleared — case=<case> session="<name>" reason="<reason>"; recovery notice posted` | The hold ended, and its one recovery notice (*Conflict cleared* or *Hold cleared*) was posted with `<reason>`. With `recovery notice not posted (the notice episodes are closed)`, the server was shutting down. See **The clear line** above. | Nothing; follow the `latch-clear:` lines for the bring-up. |
| `[slack] latch-recheck: "<name>" (key=<key>)'s "this row's own id" single retry was refused again with that case — its probe is dropped for the rest of this episode` | The launch tried after a look at the screen met *This row's own id* again: the worker may still run although its session is gone, which the look cannot see. From now on each check that reads the row `ended` or `missing` tries the refused launch instead of looking. | As for the notice. |
| `[slack] latch-clear: "<name>" (key=<key>)'s retry at once after its latch cleared answered <outcome>` | After a clear that launched nothing, the persona was brought up at once; `<outcome>` is what that restart attempt did (for example `launched`, `already-connected`, `pending-deferred` when its row is still starting and its retries wait it out, or `capped` when the persona is at the restart limit, so nothing was launched and it stays down; after a clear by hand only when the reset of its restart limit failed, since that clear clears the limit first). | Nothing, unless `<outcome>` is a failure: then as for that failure's notice. For `capped`, see **A held persona at the restart limit** above. |
| `[slack] latch-clear: the bypassing find-missing after "<name>" (key=<key>)'s latch cleared was refused — no launch in this attempt; the persona is left to its retry timer` | The `find-missing` run after the clear failed, so nothing was launched then; the persona is no longer held, and its automatic retries bring it up. | See [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] latch-clear: "<name>" (key=<key>) is latched again after the bypassing find-missing that followed its clear — no retry` | The run after the clear still found conflicting labels on the persona's row: it is held again, with one new notice. | As for the new notice. |
| `[slack] latch-clear: "<name>" (key=<key>) is latched again before the run that follows its clear — nothing is called for it`, `[slack] latch-clear: persona=<key> is not in the applied configuration — no find-missing and no retry after its latch cleared` | The server's own check cleared the hold, and the persona was held again before the bring-up that check owed it ran (a clear by hand never logs this), or it was removed meanwhile: nothing was called. | For a new hold, as for its notice; otherwise nothing. |
| `[slack] clear-latch: persona "<name>" (key=<key>) was not latched; nothing changed` | A request to clear the persona's hold by hand reached the server, but the persona was not held: nothing was posted, called or changed, its restart limit included. A hold cleared by hand logs only the clear line above, with `reason="cleared by hand"`, posts the recovery notice and clears the persona's restart limit; the `latch-clear:` lines of its bring-up follow. | Nothing. |
| `[slack] clear-latch: no persona in the applied configuration has the requested name or key; nothing cleared` | A request to clear a hold by hand named no persona of the configuration the server runs (the name or key it gave is never logged). Nothing was cleared. | Check the persona's name or key against the configuration the server runs (the last-applied record when there is one), then ask again. |
| `[slack] clear-latch: the clear of persona "<name>" (key=<key>) failed: <error>`, `[slack] latch-clear: the clear of persona=<key> failed: <error> — nothing runs after it`, `[slack] latch-clear: the run after persona=<key>'s latch cleared failed: <error>` | An internal error in a clear by hand: the clear itself failed, so whether the persona is still held is unknown and nothing ran after it; or the bring-up after a clear that succeeded failed. | Report it as a bug, with the persona's lines. Look for its `conflict-latch: persona=<key> cleared` line to tell whether the hold ended. |
| `[slack] latch-clear: the reset of persona=<key>'s restart failure count after its clear by hand failed: <error>` | An internal error in a clear by hand: the hold ended, with its recovery notice, but the persona's restart limit may not have been cleared. The `find-missing` run and the bring-up still follow; for a persona at the limit the bring-up launches nothing (`answered capped`). | Report it as a bug, with the persona's lines. A server restart clears the limit; that is the operator's call. |
| `[slack] latch-clear: "<name>" (key=<key>)'s retry at once after its latch cleared failed: <error>`, `[slack] latch-clear: the run after persona=<key>'s latch cleared could not be run in its serializer turn: <error>`, `[slack] runRestartRetryInTurn: deps not initialized — skipping the retry for persona=<key>`, `[slack] conflict-latch: persona=<key> clear step failed (<step>): <error>` | An internal error after a clear: the bring-up may not have run, or a step of the clear (the record, the timer, the recovery post or the notice's end) failed. | Report it as a bug, with the persona's lines. |
| `[slack] latch-recheck: "<name>" (key=<key>)'s latch (refused=<operation>, case=<case>) matches no re-check row — its read only` | The hold's refused call and case leave the server's check nothing to try (for example a refused kill or screen read with a case that only a launch is retried for): each check only reads the row. | As for the notice. |
| `[slack] latch-recheck: the <what> of "<name>" (key=<key>) answered ErrInstanceIdCollision — no information: no get-then-act and nothing more is called; the persona stays latched`, `[slack] spawnForPersona: the <what> of "<name>" (key=<key>) ended in <form> inside its latch re-check — no information: no get, nothing more is called; the persona stays latched`, `[slack] unavailable-retry: persona=<key> not armed (<cause>) — inside its latch re-check, an answer gives no information` | The launch the check made got an answer that tells the server nothing (its instance id in use, agent-director not answering or timing out); the persona stays held, and no retry is started for it. | Nothing: the next check comes 2 minutes later. |
| `[slack] latch-recheck: a launch is in flight for "<name>" (key=<key>) — no <call> in this re-check`, `[slack] latch-recheck: "<name>" (key=<key>)'s claude_config_dir does not resolve — no <call> in this re-check; the persona stays latched`, `[slack] latch-recheck: "<name>" (key=<key>)'s codex_home does not resolve — no <call> in this re-check; the persona stays latched` | The check made no launch this time: another launch was still running for the persona, or its selected Agent Folder (`claude_config_dir` or `codex_home`) does not resolve to a real path. `<call>` retains the existing call rendering. | For the Agent Folder, see [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable); otherwise nothing. |
| `[slack] latch-recheck: "<name>" (key=<key>) is at the restart cap — no <call> in this re-check; the persona stays latched` | The check permits row/outcome reads but no automatic launch at the restart cap. Clear the hold by hand or restart the server to recover. |
| `[slack] latch-recheck: "<name>" (key=<key>) is not up — no <call> in this re-check; the persona stays latched` | The check made no launch this time: the persona is not up (its Slack connection is not serving, or its bring-up is broken or retrying). It stays held, and the next check, 2 minutes later, asks again. | See why the persona is not up (its bring-up lines); the hold is checked again once it is. |
| `[slack] latch-recheck: not launching "<name>" (key=<key>) — it is held on ErrInvalidFlags; no agent-director call (held)` | The check made no launch this time: the persona is also held because agent-director rejected its launch flags. It stays held by the conflict too, and the next check asks again. | See [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice) for that hold. |
| `[slack] latch-recheck: not launching "<name>" (key=<key>) — its working directory "<D>" is held for an old life that may still be running (…); waiting on it, its retry timer is not armed: it is latched, and its latch re-check retries it; no agent-director call (sequence-waiting)` | The check made no launch this time: an old instance may still be running in the persona's working directory. The server waits for it to end; no retry timer is started, since the check itself tries again 2 minutes later. | See [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance). |
| `[slack] conflict-latch: persona=<key> re-check timer could not be set: <error> — not armed`, `[slack] conflict-latch: persona=<key> re-check round failed: <error>`, `[slack] conflict-latch: persona=<key> forget observer failed: <error>`, `[slack] latch-recheck: the clear hand-off failed for "<name>" (key=<key>): <error>`, `[slack] latch-recheck: the run of the restart path's decision failed for "<name>" (key=<key>): <error>`, `[slack] latch-recheck: the latch's set observer could not be added for "<name>" (key=<key>)'s run of the restart path's decision: <error> — its permit could not be revoked, so no run is made; the persona stays latched` | An internal error in the server's own check: a held persona may get no further checks, or one check did nothing. The persona stays held. | Report it as a bug, with the persona's lines. |
| `[slack] conflict-latch: persona=<key> relatched — case=<case> (was <case>) session="<name>" refused=<operation> state=<state>[ message="<description>"]` | A held persona met a conflict of another case; the hold now records the new one, and a new notice is posted for it. The same case again logs nothing and posts nothing. | As for the notice. |
| `[slack] reconcileOrphans: "<name>" (key=<key>) latched from its own listed row instanceId=cscb_<key> (case=<case>) — its own row and every row labelled with it are left unkilled` | A server start's listing showed the persona's own row with conflicting labels (`case=conflicting-labels`) or pending with no launch start (`case=launch-start-not-recorded`), and the persona is held; its read line and the `latched` line come first. That start's clean-up ends none of the persona's instances, its own or any other carrying its label, whatever else is wrong with them, such as another working directory. After a restart this is how a hold whose cause is still there comes back, with one new notice. | As for the notice. |
| `[slack] reconcileOrphans: "<name>" (key=<key>) is latched (case=<case>) — its own row and every row labelled with it are left unkilled` | The persona was already held when the start's clean-up ran, so its instances are left as they are. | As for the notice. |
| `[slack] spawnForPersona: not launching "<name>" (key=<key>) — it is latched (case=<case>); no agent-director call` | A launch was asked for the held persona (the start, a bring-up, a restart or a retry) and skipped. | Nothing more: this is the hold working. |
| `[slack] Not scheduling restart for persona=<key> — the persona is latched; no timer armed` | A restart was asked for the held persona (for example by a dropped connection) and none was scheduled. A stored message's post-ack recovery check also requests no restart while the persona is held; the message stays queued. | Nothing more: this is the hold working. |
| `[slack] Skipping restart for persona=<key> — the persona is latched; no agent-director call, nothing recorded` | A restart already pending when the persona was held, or a retry, did nothing. | Nothing more. |
| `[slack] reconnectSession: persona=<key> is latched — not typing /mcp reconnect; nothing done` | A restart was about to reconnect the persona's session and found it held just before typing, so nothing was typed and nothing was killed or counted. | Nothing more: this is the hold working. |
| `[slack] Session relaunch for persona=<key> ended latched — not counted; nothing more is done for it` | A restart's relaunch met the conflict and the persona was held at it. Nothing counts toward the restart limit. | As for the notice. |
| `[slack] unavailable-retry: persona=<key> stopped[ (pending-only)] — the persona is latched` | The persona's automatic retries stopped because it is held. | Nothing more. |
| `[slack] persona-episodes: persona=<key> tmux-unresponsive ended — the persona latched`, `[slack] persona-episodes: persona=<key> unclassified-error ended — the persona latched` | The hold ended the persona's *Not answering* record or its *Unclassified agent-director error* episode, with no further notice for either. | Nothing more. |
| `[slack] conflict-latch: persona=<key> hold failed (<hold>): <error>`, `[slack] conflict-latch: persona=<key> set observer failed: <error>`, `[slack] persona-episodes: persona=<key> conflict notice failed: <error>` | An internal error while holding the persona: a retry may still run, a record may stay open, or the notice may be missing. | Report it as a bug, with the persona's lines. The persona is still held. |
| `[slack] spawnForPersona: <step> refused for "<name>" (key=<key>): <error> — CONFLICT: latching the persona failed: <error>; no spawn-failure notice; nothing more is called` | A launch step met the conflict but recording the hold failed (an internal error). That launch still stopped there, but the hold may not be recorded and the notice may be missing, so a later launch may try the persona again. | Report it as a bug, with the persona's lines. |
| `[slack] spawnForPersona: not launching "<name>" (key=<key>) — the latched query failed: <error> — taken as latched (case=unknown); no agent-director call`, `[slack] spawnForPersona: not launching "<name>" (key=<key>) — its latch record could not be read: <error> — taken as latched (case=unknown); no agent-director call`, `[slack] Not scheduling restart for persona=<key> — the persona is latched (the latched query failed: <error> — taken as latched); no timer armed`, `[slack] Skipping restart for persona=<key> — the persona is latched (the latched query failed: <error> — taken as latched); no agent-director call, nothing recorded`, `[slack] Session relaunch for persona=<key> ended latched (the latched query failed: <error> — taken as latched) — not counted; nothing more is done for it`, `[slack] reconnectSession: persona=<key> is latched (the latched query failed: <error> — taken as latched) — not typing /mcp reconnect; nothing done`, `[slack] unavailable-retry: persona=<key> the latched query failed: <error> — taken as latched; no agent-director call` | An internal error checking whether the persona is held. The server treats it as held: that launch, restart or retry did nothing, and a retry's timer stopped. A persona that was not really held is not launched again while the error lasts. A plain `not launching … — it is latched (case=unknown)` means the persona is held but its record could not be read. | Report it as a bug, with the persona's lines. |

---

## A persona posts a Held: unusable tmux session name notice

agent-director answered a call for the persona's own agent-director row
(`cscb_<key>`) that the tmux session name recorded on that row can't be
used: an internal error (`ErrInternal`) whose description names "the
recorded tmux session name". The server never records such a name on a
persona's own row, so agent-director's store was edited by hand. Any other
internal error is not this hold: it is an unclassified error (see
**agent-director returns an error the server can't classify** under
[agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)).

The server holds the persona when it meets that answer at:

- a launch step: any spawn or the resume of a launch (the reuse spawn that
  brings the persona up fresh on its own instance id included), or a kill
  the server makes while it replaces the persona's old instance (an
  `UNUSABLE NAME` line from `live-row-sequence: kill`);
- the end of the server's own stuck launch (an `UNUSABLE NAME` line from
  `pendingRowRule stuck-launch abort: kill`); nothing is relaunched;
- a read of the persona's row: the row read after the instance id was
  already taken, the row read before bringing up fresh a persona whose
  resume found its transcript missing, the AD row read during recovery, the
  row read right after the server's own `find-missing` run, the state reads
  of a launch waiting on a `working` row or on a prompt row, the state read
  of an automatic retry, the state reads of the health check and of a
  restart, the reconnect's state read, the one read made for a lost
  message and the state read of an ordinary pending-launch retry;
- an outcome-only AD probe of a prompt row or teardown target;

The row read right after the `find-missing` run of the start sweep (the
clean-up of old sessions at a server start) is the exception: there the
answer holds nobody and posts nothing. It is only logged (the `UNUSABLE NAME
met in the start sweep` line below), and the persona's launch goes on.
The kill of a confirmed change's teardown (or the read between its tries)
holds nobody either: nothing latches and nothing is posted, and the answer
is written to `server.log` and a `persona-teardown-notice` entry,
`agent-director kill of cscb_<key> refused at a try: outcome=not-killed class=UNUSABLE_NAME …`
(see
[A notice raised during a teardown](#a-notice-raised-during-a-teardown)).

The persona is then held: its destination gets one *Held: unusable tmux
session name* notice, and the server attempts nothing more for it.

While the persona is held:

- startup dialogs await a human;
- its starting instance gets no check with agent-director and no *Session
  not starting* notice (a `pending-row: … rule (<origin>): no lap, run or
  post — the persona is latched` line at most);
- it is not launched, resumed, reconnected or killed by the server on its
  own, nothing is typed into its session, and the server makes no tmux call
  for it;
- nothing is counted toward the restart limit for it, no `Spawn failure:`
  notice is posted and no `spawn-failed` entry is recorded;
- its automatic retries stop; a retry armed later stops at its first try;
- the health check still reads its state, but never restarts it,
  reconnects it or posts a notice for it; the server's own check (see
  **The server's own check** under
  [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice))
  reads its row every 2 minutes and makes no other call;
- accepted messages remain queued, with no message-triggered restart while held;
- a *Not answering* record ends with no *Answering again*, and an
  *Unclassified agent-director error* episode ends with no notice.

Other personas are not affected.

**How a hold clears.** The server's own check clears it once its read finds
the row gone (`ErrSpawnNotFound`: a human removed it), or running when the
hold began on a row recorded `ended`, `missing`, `pending` or `no-row`. The
persona's destination gets one *Hold cleared* notice, its `cleared` line is
logged with `reason="its agent-director row is gone"` (or `reads <state>`),
and the persona comes up fresh at once, after one `find-missing` run (its
`latch-clear:` lines), unless it is at the restart limit, when nothing is
launched (see **A held persona at the restart limit** under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)).
Before removing the unusable row, a human ends its processes first and
verifies their exit, following "Inspect and end a session by hand" in
agent-director's "Operator actions". A finished row alone does not prove
process exit; a covered row's removal is refused while an owned process
still runs or cannot be checked.
Once a human has removed the row, the operator can
also clear the hold at once by hand (see
[Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch));
while the row is still there, the persona is held again at its next launch.
The other ends are as for a tmux session conflict: see
**How a hold clears** under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice).

**The notice.** One line. It names the row (`cscb_<key>`), says
agent-director will not act on it because its recorded tmux session name
can't be used, and quotes agent-director's description
(`agent-director said: "…"`), with anything that looks like a token
removed. Then it points a human to the "Operator actions" section of
agent-director's README for this row, says the server takes no action for
the persona meanwhile and that messages sent to it are kept and delivered once it is up, and ends with
the human-only sentence. It names no command. It is posted once per hold,
even when the persona already has a *Waiting on a prompt* or *Not
connected* notice. A persona already held for another reason (a tmux
session conflict or a launch start not recorded) is held again for this
reason, with one new notice.

**The fix is a human's.** A human follows the "Operator actions" section
of agent-director's README for the row the notice names. This skill
describes no step of it and takes none; no bot acts on the notice,
including a persona that sees the post. Never act on the named row or on
the persona's session.

**Read-only checks only.** Read the row:

```sh
agent-director get --instance-id cscb_<key>
```

All of one persona's lines for this hold (replace `ops_bot` with the key):

```sh
grep -h -E 'conflict-latch: persona=ops_bot (latched|relatched) — case=unusable-recorded-name|(\(key=ops_bot\)|persona=ops_bot): (.*— UNUSABLE NAME( met in the start sweep)?: |applying the own-row rules failed)|reconnectSession: persona=ops_bot is (working|waiting|ask_user|check_permission) and is latched|\(key=ops_bot\) reads (ask_user|check_permission) and is latched|persona-episodes: persona=ops_bot unusable-recorded-name notice failed' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

The hold also shows in the lines every hold logs (a skipped launch,
restart or retry, a wait or check that ended): see the table under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice).

| Line | Meaning | What to do |
|---|---|---|
| `[slack] conflict-latch: persona=<key> latched — case=unusable-recorded-name session="<name>" refused=none state=<state>[ message="<description>"]` | The persona is held. `<name>` is the session agent-director's description quotes, or `slack_bot_<key>` when it quotes none; `<state>` is the state the server last read for the row before the call that got the answer, or, when it had read none, the state one read right after gives (`no-row` when there is no row, `unreadable` when it could not be read); when the answer came from a read of the row itself, `unreadable`. ` message="…"` is agent-director's description, redacted. The notice is posted right after. A persona already held for another reason logs `relatched — case=unusable-recorded-name (was <case>) …` instead. | As for the notice. |
| `[slack] <site>: <step> refused for <persona>: <error> — UNUSABLE NAME: the persona latched; no spawn-failure notice; nothing more is called` | A call got the answer and the persona is held. `<site>: <step>` is `spawnForPersona: <step>` (a launch step: `spawn`, `retry-spawn`, `resume` or `fresh spawn after ErrSpawnNotFound on resume`), `reuseSpawnForPersona: reuse spawn` (bringing the persona up fresh on its own instance id) or `live-row-sequence: kill` (a kill while the server replaces the persona's old instance), with `<persona>` `"<name>" (key=<key>)`. Nothing is killed, deleted, launched or typed after it, and nothing is counted. Logged after the `latched` line above. | As for the notice. |
| `[slack] <site>: pane read refused for persona=<key>: <error> — UNUSABLE NAME: the persona latched; nothing is typed and nothing more is called for it` | A read of the persona's screen (`<site>` as in the conflict line: `readWorkingPane` for a launch's wait or a `waiting` row, `reconnectSession` for a `working` row, `reconnectSession: prompt row` or `spawnForPersona: prompt row` for an `ask_user` or `check_permission` row) got the answer, and the persona is held. The wait ends or the check holds back; nothing is typed. A persona already held gets no screen read and no such line. Logged after the `latched` line above. | As for the notice. |
| `[slack] <site>: <what> for <persona>: <error> — UNUSABLE NAME: the persona latched; nothing more is called for it` | A read of the persona's row got the answer and the persona is held. `<site>: <what>` is `spawnForPersona: collision get`, `spawnForPersona: ErrJsonlMissing diagnosis get` (no history diagnosis is reported, and nothing is launched) or `spawnForPersona: latch-time status read`; `readPersonaTranscript: transcript get`; `<prefix>: post-sweep get` or `<prefix>: status read after the findMissing sweep` (`<prefix>` names the step that ran the `find-missing` run, as in the conflict section's table); `waitForWaitingAndReconnect: status read` or `waitForWaitingAndReconnect: timeout: status read` (a launch waiting on a `working` row: the wait ends, nothing typed); `unavailable-retry: retry row read` (the retries stop); `isSessionAlive: status` (the health check's, a restart's or an accepted-message recovery read: the restart stops, and post-ack message recovery starts no restart while held); `reconnectSession: status check` (nothing is typed); or `approvePreSessionDialogs: readiness status read` (a starting instance's own read: the server stops answering its startup prompts and types nothing). `<persona>` is `"<name>" (key=<key>)` or `persona=<key>`. | As for the notice. |
| The same three lines ending `— UNUSABLE NAME: the persona was already latched with this case; …` | The persona was already held for this reason, and a read or call got the same answer again. Nothing new is posted. The health check reads a held persona's state at every check; a read that gets the same answer logs an `isSessionAlive: status` line like this one, followed by `[slack] health-check: liveness unknown for persona=<key> — skipping it this tick; not read as dead`. A read that answers normally logs neither. | Nothing more: this is the hold working. |
| The same three lines ending `— UNUSABLE NAME: the persona relatched; …` | The persona was held for another reason and is now held for this one, with one new notice. | As for the notice. |
| `[slack] spawnForPersona: <step> refused for <persona>: <error> — UNUSABLE NAME: the latch-time status read latched the persona, so that latch stands; no spawn-failure notice; nothing more is called` | A launch step got the answer, and the one state read made right after it got the same answer, which held the persona already (its `spawnForPersona: latch-time status read` line comes first). One hold and one notice. | As for the notice. |
| `[slack] spawnForPersona: <step> refused for <persona>: <error> — UNUSABLE NAME: the persona was latched elsewhere during the latch-time status read, so that latch stands; no spawn-failure notice; nothing more is called` | A launch step got the answer, but by the time the one state read made right after it returned, the persona had already been held by another check (such as the health check). That hold stands, with its own notice; this answer adds no hold and no notice. | As for the notice the persona's destination has. |
| `[slack] reconcileOrphans: post-sweep get for persona=<key>: <error> — UNUSABLE NAME met in the start sweep: routed to the server log; nothing latches` | At a server start, the row read right after the start sweep's `find-missing` run got the answer. Nobody is held and nothing is posted; the sweep's `one get of each configured persona's own row` line shows the persona as `refused (<error>)`, and its launch goes on. If its launch meets the same answer, that holds the persona as above. | Read the row (below). If it shows the same, a human follows the "Operator actions" section of agent-director's README for it; no bot acts on it. |
| The three `UNUSABLE NAME` lines with `latching the persona failed: <error>` as the outcome, `[slack] persona-episodes: persona=<key> unusable-recorded-name notice failed: <error>`, `[slack] <site>: <what> for <persona>: applying the own-row rules failed: <error>` | An internal error while holding the persona or posting its notice: the step that met the answer still stopped, but the hold may not be recorded or the notice may be missing. | Report it as a bug, with the persona's lines. |

---

## A persona posts a Held: launch start not recorded notice

The persona's own agent-director row (`cscb_<key>`) reads `pending` but
records no launch start: the row shows none, or one that is not a valid
timestamp. Only an agent-director process older than the installed one, or
a hand edit of agent-director's store, writes such a row, and agent-director
acts on no session for it: it types nothing into it and never ends it.

The server holds the persona the first time it reads such a row for it,
at any read of the persona's row: a server start's listing of its
agent-director instances, before its clean-up of old ones (that start then
ends none of the persona's instances, its own or any other carrying its
label, even one in another working directory or config directory; after a
restart this is how the hold comes back, with one new notice), the row read after the instance id was
already taken, the row read before bringing up fresh a persona whose resume
found its transcript missing, an authoritative AD row read during recovery, the
row read right after the server's own `find-missing` run, the state reads
of a launch waiting on a `working` row or on a prompt row, the state read
of an automatic retry, the state reads of the health check and of a
restart, the reconnect's state read, the one read made for accepted-message recovery,
an ordinary pending-launch retry's row read, and the state read made right
after a launch step met a tmux session
conflict or an unusable tmux session name. It holds it whether or not the
server launched that row, a row whose working directory differs from the
persona's included. Only a persona in the applied configuration is held:
such a row under a key no persona uses holds nobody.

The persona is then held: its destination gets one *Held: launch start not
recorded* notice, and the server attempts nothing more for it.

While the persona is held:

- startup dialogs await a human;
- its starting instance gets no check with agent-director and no *Session
  not starting* notice (a `pending-row: … rule (<origin>): no lap, run or
  post — the persona is latched` line at most);
- it is not launched, resumed, reconnected or killed by the server on its
  own, and nothing is typed into its session;
- nothing is counted toward the restart limit for it, no `Spawn failure:`
  notice is posted and no `spawn-failed` entry is recorded;
- its automatic retries stop, and a retry armed later stops at its first
  try;
- the health check still reads its row, but never restarts it, reconnects
  it or posts a notice for it; the server's own check (see
  **The server's own check** under
  [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice))
  reads its row every 2 minutes and makes no other call;
- accepted messages remain queued, with no message-triggered restart while held;
- a *Not answering* record ends with no *Answering again*, and an
  *Unclassified agent-director error* episode ends with no notice.

Other personas are not affected.

**How a hold clears.** The server's own check clears it once its read finds
the row running, `ended` or `missing`, or gone (its line shows
`answer=cleared (…)`). The persona's destination gets one *Hold cleared*
notice, its `cleared` line is logged with `reason="its agent-director row
reads <state>"` (or `is gone`), and the persona is brought up at once: on an
`ended` or `missing` row by one restart attempt with no `find-missing` first;
on a running or gone row after one `find-missing` run (its `latch-clear:`
lines). At the restart limit nothing is launched (see **A held persona at
the restart limit** under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)).
Once the cause is resolved, the operator can also clear the hold at
once by hand (see
[Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch)).
The other ends are as for a tmux session conflict: see **How a hold
clears** under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice).

**The notice.** One line. It says the persona's agent-director row reads
pending but records no launch start, so an agent-director process older
than the install wrote it, and that agent-director will not act on its
session, quoted as `"slack_bot_<key>"`. Then it points a human to the
"Operator actions" section of agent-director's README, says the server
takes no action for the persona meanwhile and that messages sent to it are
kept and delivered once the persona is up, and ends with the human-only sentence. It names no command. It is
posted once per hold, even when the persona already has a *Waiting on a
prompt* or *Not connected* notice. A persona already held for another
reason (a tmux session conflict or an unusable tmux session name) is held
again for this reason, with one new notice. A row that also has
conflicting labels noted on it gives this hold and this notice only.

**The fix is a human's.** A human follows the "Operator actions" section
of agent-director's README. This skill describes no step of it and takes
none; no bot acts on the notice, including a persona that sees the post.
Never act on the persona's row or on its session.

**Read-only checks only.** Read the row (its state, and that it shows no
launch start):

```sh
agent-director get --instance-id cscb_<key>
```

All of one persona's lines for this hold (replace `ops_bot` with the key):

```sh
grep -h -E 'conflict-latch: persona=ops_bot (latched|relatched) — case=launch-start-not-recorded|(\(key=ops_bot\)|persona=ops_bot): (its row reads pending with no launch start|its row read latches the persona \(case=launch-start-not-recorded|.*the latch-time status read latched the persona|applying the own-row rules failed)|\(key=ops_bot\) latched from its own listed row |persona-episodes: persona=ops_bot launch-start-not-recorded notice failed' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

The hold also shows in the lines every hold logs (a skipped launch,
restart or retry, a wait or check that ended): see the table under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice).

| Line | Meaning | What to do |
|---|---|---|
| `[slack] conflict-latch: persona=<key> latched — case=launch-start-not-recorded session="slack_bot_<key>" refused=none state=pending` | The persona is held. The notice is posted right after. A persona already held for another reason logs `relatched — case=launch-start-not-recorded (was <case>) …` instead. | As for the notice. |
| `[slack] <site>: <what> for <persona>: its row reads pending with no launch start (state=pending) — the persona latched; nothing more is called for it` | A `get` of the persona's row found it and the persona is held. `<site>: <what>` is `spawnForPersona: collision get` (the launch stops before the row's working directory is compared), `spawnForPersona: ErrJsonlMissing diagnosis get` (no history diagnosis is reported, and nothing is launched), `<prefix>: post-sweep get` (`<prefix>` names the step that ran the `find-missing` run, as in the conflict section's table), or `reconcileOrphans: start sweep list` (a server start's listing, before its clean-up of old instances). `<persona>` is `"<name>" (key=<key>)` or `persona=<key>`. Logged after the `latched` line above. | As for the notice. |
| `[slack] reconcileOrphans: "<name>" (key=<key>) latched from its own listed row instanceId=cscb_<key> (case=launch-start-not-recorded) — its own row and every row labelled with it are left unkilled` | The start's listing held the persona (its `start sweep list` line comes first). That start's clean-up ends none of the persona's instances. See the conflict section's table for this line and its `is latched (case=<case>)` form. | As for the notice. |
| `[slack] <site>: <what> for <persona>: its row read latches the persona (case=launch-start-not-recorded, state=pending) — the persona latched; nothing more is called for it` | A state read of the persona's row found it and the persona is held. `<site>: <what>` is `spawnForPersona: latch-time status read`; `<prefix>: status read after the findMissing sweep`; `waitForWaitingAndReconnect: status read` or `waitForWaitingAndReconnect: timeout: status read` (a launch waiting on a `working` row: the wait ends, nothing typed); `unavailable-retry: retry row read` (the retries stop); `isSessionAlive: status` (the health check's, a restart's or an accepted-message recovery read: the restart stops, and post-ack message recovery starts no restart while held); `reconnectSession: status check` (nothing is typed); or `approvePreSessionDialogs: readiness status read` (a starting instance's own read: the server stops answering its startup prompts and types nothing). `<persona>` is `"<name>" (key=<key>)` or `persona=<key>`. | As for the notice. |
| The same two lines ending `— the persona was already latched with this case; …` | The persona was already held for this reason, and a read found the row unchanged. Nothing new is posted. While the row stays as it is, every health check reads it, logs an `isSessionAlive: status` line like this one, then `[slack] health-check: liveness unknown for persona=<key> — skipping it this tick; not read as dead`. | Nothing more: this is the hold working. |
| The same two lines ending `— the persona relatched; …` | The persona was held for another reason and is now held for this one, with one new notice. | As for the notice. |
| `[slack] spawnForPersona: <step> refused for <persona>: <error> — CONFLICT: the latch-time status read latched the persona, so that latch stands; no spawn-failure notice; nothing more is called`, or the same with `— UNUSABLE NAME:` and `` | A launch step met a tmux session conflict or an unusable tmux session name, and the one state read made right after it found the row pending with no launch start, which held the persona for that (its `spawnForPersona: latch-time status read` line comes first). One hold and one notice, *Held: launch start not recorded*. | As for the notice. |
| The two lines above with `latching the persona failed: <error>` as the outcome, `[slack] persona-episodes: persona=<key> launch-start-not-recorded notice failed: <error>`, `[slack] <site>: <what> for <persona>: applying the own-row rules failed: <error>` | An internal error while holding the persona or posting its notice: the step that read the row still stopped, but the hold may not be recorded or the notice may be missing. | Report it as a bug, with the persona's lines. |

---

## Clearing a hold by hand: `clear-latch`

The operator ends one persona's hold on the running server, whichever of
these held it (*Held: tmux session conflict*, *Held: unusable tmux session
name* or *Held: launch start not recorded*), with the command below. A
*Cannot launch* hold (`ErrInvalidFlags`) is not one of these: the command
does not end it and answers `was not latched`.

```sh
claude-slack-channel-bots clear-latch <persona>
```

`<persona>` is the persona's name or key in the configuration the server
runs; a name with spaces is quoted for the shell. Only that persona's hold is
cleared. It is run only on the operator's explicit say-so, never by a
persona (see [Constraints](#constraints)).

**When the operator uses it.** Once a human has resolved the hold's cause
through the "Operator actions" section of agent-director's README, to bring
the persona back at once instead of at the server's own check every 2
minutes, or for a hold that check cannot clear (`case=unrecognised` or
`case=never-reported-in` on a row that stays as it is). No restart is
needed.

**What a clear posts.** For a held persona: one recovery notice, *Conflict
cleared* or *Hold cleared*, closing with "CSCB is recovering this persona
again." The server logs the clear line with `reason="cleared by hand"`, then
runs `find-missing` once and brings the persona up at once; its
`latch-clear:` lines follow (see **What follows a clear** under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)).
A persona whose cause is still there is held again, with one new notice:
after that `find-missing` run when conflicting labels are still noted
(`is latched again after the bypassing find-missing`), or at the launch that
meets the problem again (a new `latched` line). Ending a hold also clears
the persona's restart limit, before the bring-up: a persona that had
reached it is brought up too, and its count of failed launches starts again
from 0 (see **A held persona at the restart limit** under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)).
An unheld persona gets nothing: no post, no call, no change to its restart
limit, and one `was not latched` line.

**How it reaches the server.** It reads `server.pid` as `stop` does, then
`server.port`, which the running server writes beside it, and uses that
record only when its PID is the running server's. It sends one request to
`127.0.0.1` at the recorded port, never to the `bind` or `port` of
`config.json` or the last-applied record, connecting directly whatever
proxy variable (`HTTP_PROXY` and the like) is set, and waits at most 30 s for the
answer. So it reaches only a server whose `bind` is `127.0.0.1` (the
default) or `0.0.0.0`. On any other `bind` a hold
ends only by the server's own check, by the persona's teardown (its removal
or a destructive change), or by a server restart, which drops every hold.
It reads no configuration file, needs no agent-director, and writes or
removes no file.

**Its lines.** Each run prints one line on stderr; none repeats the
argument.

| Line (exit code) | Meaning and cause | Fix |
|---|---|---|
| `Usage: claude-slack-channel-bots clear-latch <persona name or key>` (2) | It was not given exactly one non-empty argument: none, more than one (a name with spaces left unquoted), or an empty one. | Run it again with one persona name or key, quoted if it has spaces. |
| `clear-latch: no server is running` (1) | `server.pid` is absent, unreadable or names a process that is not running: no server runs against this state directory, so there is no hold to clear (a hold lives only in the running server's memory). | Check `SLACK_STATE_DIR` is the server's. Starting the server is the operator's call; a fresh start holds a persona again only if its cause is still there. |
| `clear-latch: the server did not answer: <cause>` (1) | The server could not be reached, so nothing was cleared, or the clear's result is unknown. `<cause>` says why: `server.port is absent`, `server.port could not be read`, `server.port is malformed`, `server.port holds a PID or port out of range` or `server.port was written by another process` (no request was made: the record is missing or not the running server's, for example after its write failed at start, or a server stopped between the check and the read); a connection error (the server stopped meanwhile, or its `bind` gives it no `127.0.0.1` listener); or `HTTP <status>`, an answer the command did not expect (`HTTP 500`: the clear failed inside the server). | Look for a `server.port: could not write` line (see [Other lines you may see](#other-lines-you-may-see)) and check the `bind` in the configuration the server runs. For `HTTP 500`, look for the `clear-latch: the clear of persona … failed` line and the persona's `cleared` line (grep below). Then, on the operator's say-so, run it again. |
| `clear-latch: the server did not confirm within 30 s; the clear is queued and may still run. Check this persona's latch in the server log before trying again.` (1) | No answer came back within 30 s, usually because other work for the persona was still running; the clear is queued behind it and may still run. | Run the grep below: a `cleared` line with `reason="cleared by hand"` means the hold ended. Try again only if the persona is still held. |
| `clear-latch: no persona in the running configuration has that name or key` (1) | No persona of the configuration the server runs (the last-applied record when there is one) has that name or key. Nothing changed. | Check the name or key against that configuration (see [Reading a persona line](#reading-a-persona-line)), then run it again. |
| `clear-latch: cleared the latch of persona "<name>" (key=<key>)` (0) | The persona was held, and the hold and its restart limit are cleared: its recovery notice is posted and it is being brought up. | Nothing; follow its `latch-clear:` lines. If it is held again, its cause is still there: follow the new notice. If the retry at once `answered capped`, the reset of its restart limit failed: see the `latch-clear: the reset of … failed` line in the table under [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). |
| `clear-latch: persona "<name>" (key=<key>) was not latched; nothing changed` (0) | The persona was not held, for example because the server's own check already cleared it. A *Cannot launch* hold also answers this, since the command does not end it. Its restart limit is unchanged: a persona at the limit that is not held stays down until the operator restarts the server or makes a destructive change to the persona. | Nothing; for a *Cannot launch* hold, follow that notice's section. For a persona at the restart limit, see **A held persona at the restart limit** under [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). |

To follow a clear by hand for one persona (`ops_bot` here), read-only:

```sh
grep -h -E 'conflict-latch: persona=ops_bot cleared — .*reason="cleared by hand"|latch-clear: .*(\(key=ops_bot\)|persona=ops_bot[^_a-zA-Z0-9])|clear-latch: .*\(key=ops_bot\)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

The server's own lines for a clear by hand (`clear-latch: … was not
latched`, `no persona in the applied configuration`, `the clear of persona …
failed`) are in the hold's table under
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice).

---

## A persona posts a Cannot launch notice

The host's agent-director rejected the flags of the persona's launch
(`ErrInvalidFlags`) when the server brought the persona up fresh on its own
agent-director row (a reuse spawn: after a finished row, after a resume that
found no conversation, or as the last step of replacing an old instance).
The installed agent-director may not match this CSCB release, so every
further launch would be rejected the same way.

Right after that answer the server checks the agent-director binary's
version once more. A binary below the required version stops the server
instead, with nothing posted (see
[Found while the server was running](#found-while-the-server-was-running)).
Otherwise (the check passed, could not run, or no check was running) the
persona is held: its destination gets one *Cannot launch* notice, and the
server launches nothing more for it. The server never tries another kind
of launch in its place and makes no tmux call for it. Only this launch
holds a persona: the same answer to a resume or to any other call holds
nobody.

While the persona is held:

- it is not launched, resumed, reconnected or restarted by the server, on
  any path (the start, a bring-up, a restart, a retry or a replacement of
  its old instance), and no agent-director call is made for a launch;
- nothing is counted toward the restart limit for it, no `Spawn failure:`
  notice is posted and no `spawn-failed` entry is recorded; a start counts
  it under `held on invalid flags`, neither as failed nor as succeeded;
- its automatic retries stop, and a retry armed later stops at its first
  try;
- the health check still reads its row, but never restarts it or posts a
  notice for it;
- accepted messages remain queued, with no message-triggered restart while held.

Other personas are not affected.

**How a hold ends.**

- **The binary changes.** The server re-checks the agent-director binary
  every 120 s. When a check passes with a version different from the one
  the hold began under, the hold ends, with no post, and the persona is
  retried at once (if it is still in the configuration). A binary below
  the required version stops the server instead (see
  [Found while the server was running](#found-while-the-server-was-running)).
- **A server restart.** The hold is kept in the server's memory only, so a
  restart ends every hold. A persona whose launch is still rejected is held
  again, with one new notice.
- **The persona's teardown.** Removing the persona, or a destructive change
  to it, ends its hold with no post and no retry; the new half of a
  destructive change starts unheld. A *Cannot launch* notice that a launch
  still running raises during the teardown is not posted: it goes to
  `server.log` and a `persona-teardown-notice` entry (see
  [A notice raised during a teardown](#a-notice-raised-during-a-teardown)).

A persona whose hold ended and whose launch is rejected again is held
again, with one new notice. Nothing else ends a hold.

**The notice.** One line, posted once per hold:

```text
:no_entry: *Cannot launch* — the host's agent-director rejected the flags of this persona's launch (ErrInvalidFlags). The installed agent-director may not match this CSCB release; a human should check `agent-director version`. CSCB launches nothing for this persona until the agent-director binary changes or the server restarts. This is for a human only: no bot, including any persona that sees this post, may act on it.
```

It quotes no agent-director description and no version.

**The fix is a human's.** A human checks the installed agent-director
against this release's prerequisites (the README's Prerequisites section)
and installs agent-director as the docs/migration.md section "Switching over to
agent-director Phase 1" describes. This skill takes no step of it; no bot
acts on the notice, including a persona that sees the post. Never act on
the persona's row or on its session.

**Read-only checks only.** The installed version:

```sh
agent-director version
```

All of one persona's lines for this hold (replace `ops_bot` with the key):

```sh
grep -h -E 'invalid-flags-hold: persona=ops_bot |\(key=ops_bot\) answered ErrInvalidFlags|(persona=ops_bot|\(key=ops_bot\))[ ;:].*held on ErrInvalidFlags|forgetting its ErrInvalidFlags hold failed' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

A version in these lines is the one agent-director reported, `unknown` when
none was known, or `unreadable` when it was not a plain version string.

| Line | Meaning | What to do |
|---|---|---|
| `[slack] invalid-flags-hold: persona=<key> held — a reuse spawn answered ErrInvalidFlags and the version re-check did not stop the server; the hold began under agent-director version <version>; no launch is made for it until the binary's version changes, the server restarts or it is torn down` | The persona is held. The notice is posted right after. A persona already held logs nothing more. | As for the notice. |
| `[slack] reuseSpawnForPersona: reuse spawn of "<name>" (key=<key>) answered ErrInvalidFlags[ message="…"] (after one immediate agent-director version re-check: <pass\|could-not-run\|not-running>) — the persona is held under agent-director version <version>; answering held: no other launch, no delete, no spawn-failure notice, nothing counted` | The launch that met the answer, logged right after the hold line above; the version check did not stop the server, so the persona is held. With `no ErrInvalidFlags hold is installed, so nothing is held` in place of the hold, seen only in tests and development runs. | As for the notice. |
| `[slack] spawnForPersona: not launching "<name>" (key=<key>) — it is held on ErrInvalidFlags; no agent-director call (held)` | A launch was asked for the held persona (the start, a bring-up, a restart or a retry) and skipped. `startLiveRowSequence` or `launchForLiveRowSequence` in place of `spawnForPersona`: a replacement of its old instance was not started, or its last step launched nothing (the replacement then ends with no retry timer armed). `latch-recheck` in its place: the persona is also held by a conflict, and that hold's own check launched nothing (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)). | Nothing more: this is the hold working. |
| `[slack] Not scheduling restart for persona=<key> — the persona is held on ErrInvalidFlags; no timer armed` | A restart was asked for the held persona (for example by a dropped connection) and none was scheduled. A stored message's post-ack recovery check also requests no restart during this hold; the message stays queued. | Nothing more: this is the hold working. |
| `[slack] Skipping restart for persona=<key> — the persona is held on ErrInvalidFlags; no agent-director call, nothing recorded` | A restart already pending when the persona was held, or a retry, did nothing. | Nothing more. |
| `[slack] Restart for persona=<key> goes no further <where> — the persona is held on ErrInvalidFlags; nothing more is called for it, nothing recorded` | A restart already running found the persona held (`<where>`: `after its liveness probe`, `after its escalate-dead reconnect`, `after its re-probe` or `before its relaunch decision`) and stopped there. | Nothing more. |
| `[slack] Session relaunch for persona=<key> ended held on ErrInvalidFlags — not counted; nothing more is done for it` | A restart's relaunch met the answer and the persona was held at it. Nothing counts toward the restart limit. | As for the notice. |
| `[slack] unavailable-retry: persona=<key> stopped[ (pending-only)] — the persona is held on ErrInvalidFlags` | The persona's automatic retries stopped because it is held. | Nothing more. |
| `[slack] invalid-flags-hold: persona=<key> hold ended — agent-director version <old> changed to <new>` | A version check found a binary of another version, and the hold ended, with no post. | Nothing; the lines below show its retry. |
| `[slack] invalid-flags-hold: persona=<key> retried at once after its hold ended`, then `[slack] invalid-flags-hold: persona=<key> retry after its hold ended answered <outcome>` | The persona was retried right after its hold ended. `<outcome>` is what the retry did (for example `launched`, or `held` when the new binary rejects its launch too and the persona is held again, with one new notice). | Nothing, unless it is held again: then as for the notice. |
| `[slack] invalid-flags-hold: persona=<key> not retried after its hold ended — it is not in the applied configuration` | The hold ended for a persona that is no longer configured, so nothing is retried. | Nothing. |
| `[slack] invalid-flags-hold: persona=<key> hold forgotten — it began under agent-director version <version>; nothing is posted or retried` | The persona was removed or destructively changed, or the server is stopping, so its hold ended with no post and no retry. | Nothing. |
| `[slack] spawnForPersona: not launching "<name>" (key=<key>) — it is held on ErrInvalidFlags; no agent-director call (held) (the held query failed: <error> — taken as held)`, the same ` (the held query failed: <error> — taken as held)` after `ErrInvalidFlags` in the restart lines, `[slack] unavailable-retry: persona=<key> the held query failed: <error> — taken as held; no agent-director call` | An internal error: the server could not tell whether the persona is held, so it treated it as held and launched nothing. | Report it as a bug, with the persona's lines. |
| `[slack] reuseSpawnForPersona: reuse spawn of … — holding the persona failed: <error>; answering held: …`, `[slack] invalid-flags-hold: persona=<key> <step> failed: <error>` (`<step>`: `set observer`, `end observer`, `retry timer stop`, `alert`, `ending its hold episode` or `its retry`), `[slack] invalid-flags-hold: ending the holds on a version change failed: <error>`, `[slack] persona teardown of "<name>" (key=<key>): forgetting its ErrInvalidFlags hold failed: <error>` | An internal error while holding the persona, posting its notice, ending its hold or retrying it: the hold may not be recorded, a retry may still run, the notice may be missing, or a hold may not have ended. | Report it as a bug, with the persona's lines. A server restart ends every hold. |

---

## A persona posts a Kill failed or Process outlived kill notice

When the server replaces a persona's running instance, it ends the old
worker through agent-director and checks the result. A kill of a row the server last read
as running is tried up to 3 times, 2 s apart (see
[A kill that is tried again](#a-kill-that-is-tried-again)). When
the tries are over, the server may post one of two notices to the persona's
destination:

- *Kill failed*: agent-director could not end the old worker after its
  tries (`ErrTmuxKillFailed` stood, or the tries failed in another way after
  agent-director had named a process that outlived an earlier try). The
  worker, or another process in its session, may still be running. The
  notice quotes agent-director's description (redacted, on one line, cut
  short), names a check and a next step for a human, warns that a
  `read-pane` answer may not prove the worker's state (the two caveats under
  [Listing instances](#listing-instances)), points to the "Operator
  actions" section of agent-director's README, and says its commands are
  for a human only.
  It also comes when the server replaces a persona's old instance that is
  still running (a launch that can't keep its row: `resume_enabled` is
  `false`, the working directory or config directory changed, or its
  `model` or `effort` differs from what its conversation started with; or a
  launch that found the persona's session gone while agent-director still
  read its row as running): its
  kills returned, but agent-director still listed the old instance's row as
  running after `find-missing` checks that judged it (the
  `live-row-sequence:` lines end `escalated: the row stayed live after
  runs that judged it; the kill-failure alert was raised`). That notice
  quotes no agent-director description: it has no "agent-director said"
  sentence. An old instance still starting, which agent-director did not
  judge, never leads to it: the server stops and retries the persona later
  (the `not judged` rows under [Other lines you may see](#other-lines-you-may-see)).
- *Process outlived kill*: agent-director ended the worker, but an earlier
  try had named a process of its session that outlived the kill. The
  notice names that process by pid, quotes agent-director's description,
  names no command and points to "Operator actions".

The end of the server's own stuck launch (see
[A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice))
is one more such kill, tried up to 3 times, and its notices carry the
context `stuck-launch abort`, as does the relaunch's replacement of the
instance. After its *Kill failed*, nothing is relaunched and the stuck
launch later gets *Session not starting* once.

**What the server does.**

- After *Kill failed*, the worker's agent-director row is kept and nothing
  is launched over it. The persona's retries run on their own (see
  [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)),
  nothing counts toward the restart limit, and no *Not answering* record
  starts for it. The notice ends `CSCB keeps retrying on its own and posts
  no second alert about this.` When the persona is held by then (a read
  between the tries held it, for example, or the last try met a tmux
  session conflict after an earlier try named a process that outlived the
  kill), it ends `This persona is held for a human (see its hold
  post); CSCB posts no second alert about this.` instead: the *Held:*
  notice goes to the same destination and nothing retries the persona.
- *Kill failed* is posted once per episode. The episode ends, with no
  post, when a read of the persona's row finds it `ended` or `missing`, or
  finds no row (so a persona that came back, its old row read as finished
  or gone, no longer reports `kill failed`); a later kill that succeeds while the row still reads running
  does not end it. So a later replacement in the same episode posts
  nothing, even when its kills succeed while the row stays running. The persona's removal or destructive change by
  a confirmed change, or a server restart, ends it too. While it lasts, accepted messages remain queued and no
  message-triggered restart is started.
- After *Process outlived kill*, the persona comes back as usual: the
  relaunch, or the replacement of its row, goes ahead. Nothing in
  the server checks that process again. The notice is posted once for each
  such kill, holds nothing and starts no episode, so it does not block
  message-triggered recovery afterwards. It ends `CSCB takes no further
  action on this process and posts no second alert about it.`
- A kill whose tries stopped because the persona was removed or stopped
  being up, or because the server is stopping, posts nothing: nothing
  retries that kill. One `not raised` line records it (below); for a
  persona already removed from the applied configuration, its
  `persona-kill-failed` entry is written instead (**Where it goes**). When
  an earlier try had named a process that outlived the kill, nothing else
  reports that process, so the *Kill failed* text is also written to
  `server.log` and `startup-errors.log` as
  `[<time>] [persona-kill-failed] persona=<key> (recovery): <text>`, with
  the log-only last sentence (**Where it goes**); still nothing is posted
  and no episode starts.

**Where it goes.**

- A persona in the applied configuration: its destination, as above.
- A persona no longer in the applied configuration (removed while its old
  worker was being killed): nothing is posted. `startup-errors.log` gets
  `[<time>] [persona-kill-failed] persona=<key> (recovery): <text>` for
  *Kill failed*, or `[<time>] [persona-kill-survivor] persona=<key>
  (recovery): <text>` for *Process outlived kill*, and `server.log` the
  same line. The text's last sentence is `CSCB retries this kill only while
  a persona waits on this worker (its own persona's next launch, or a
  persona in its working directory); until one does, nothing retries it.`
  or `CSCB does not retry this kill or check this process again.`
- The clean-up of old instances at a server start: nothing is posted, for
  any persona. A kill that did not succeed and whose tries call for *Kill
  failed* carries its text in its `orphan-cleanup` entry, after `;
  kill-failure alert: instanceId=<id> (start sweep): `. After a kill that
  succeeded once an earlier try named a surviving process, a
  `persona-kill-survivor` entry, `instanceId=<id> (start sweep): <text>`,
  names the instance. The row is kept either way: the start's clean-up
  never deletes a row.
- The kill of a confirmed change's teardown (a removed persona, or the old
  half of a destructive change), and any kill failure raised for the
  persona while that teardown runs: nothing is posted, at the old
  destination or the new half's, whether or not the persona is still in the
  configuration. `startup-errors.log` gets
  `[<time>] [persona-teardown-notice] persona "<name>" (key=<key>), raised during its teardown: <text>`
  for *Kill failed*, or the same with `[persona-kill-survivor]` for
  *Process outlived kill*, and `server.log` the same line, with the same
  last sentences as above. Nothing is held. The persona's row is kept either
  way (see
  [A notice raised during a teardown](#a-notice-raised-during-a-teardown)).
- The server's kill of an old instance it is ending in a persona's working
  directory (a removed, renamed or destructively changed persona's earlier
  instance, or one a start could not end): nothing is posted, for any
  persona. `startup-errors.log` gets
  `[<time>] [persona-kill-failed] <ref> (old-life wait): <text>` for *Kill
  failed*, or the same with `[persona-kill-survivor]` for *Process outlived
  kill*, `<ref>` being `persona=<old key>` or `instanceId=<id>`, and
  `server.log` the same line, with the log-only last sentences above. See
  [An old instance the server is ending](#an-old-instance-the-server-is-ending).
- The force-kill of `stop --stop-bots` or `clean_restart`: nothing is
  posted. The command prints the text, appends it to `server.log` and
  records it in `startup-errors.log`, led by
  `persona "<name>" (key=<key>) (CLI teardown, <command>): `. A *Kill
  failed* text follows the persona's `could not stop persona` line, and the
  two make one `persona-kill-failed` entry; it ends `The CLI does not retry
  this kill: once the worker is ended, run the command again.` A *Process
  outlived kill* text is one `persona-kill-survivor` entry, the persona
  counts as stopped, and it ends `This persona's teardown has finished;
  nothing in CSCB checks this process again.` (see
  [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona)).
- A kill whose tries were stopped (the persona was removed, torn down or
  stopped being up, the server is stopping, or the check of agent-director's
  version stops the server) raises neither notice, during a teardown too:
  one `not raised` line (below), and, for a persona removed during the
  tries, a `persona-kill-failed` entry carrying that line, with no notice
  text.

| Class | Cause | Fix |
|---|---|---|
| `persona-kill-failed` | A *Kill failed* notice for a persona no longer in the applied configuration, or for an old instance the server is ending (`(old-life wait)`); a `could not stop persona` line of `stop --stop-bots` or `clean_restart` followed by the *Kill failed* text (context `CLI teardown, <command>`); or, with no notice text, the `not raised` line of a kill whose tries were stopped for a persona removed during them, or of an old instance's kill stopped when the server stopped. | A human checks the worker the entry names, following the "Operator actions" section of agent-director's README. Nothing needs doing for the removed persona itself. |
| `persona-teardown-notice` | A notice raised for a persona while a confirmed change tore it down (a removed persona, or the old half of a destructive change), whether or not the persona is still in the configuration: here, a *Kill failed* notice. The row is kept. An entry worded `raised during its old-life wait` is a session conflict or an unusable session name met while the server ended an old instance (see [An old instance the server is ending](#an-old-instance-the-server-is-ending)). | As for `persona-kill-failed`; see [A notice raised during a teardown](#a-notice-raised-during-a-teardown). |
| `persona-kill-survivor` | A *Process outlived kill* notice with no Slack destination: a persona no longer in the applied configuration, a persona being torn down by a confirmed change, the clean-up's kill at a start, an old instance the server is ending, or the force-kill of `stop --stop-bots` or `clean_restart` (context `CLI teardown, <command>`; the persona counts as stopped). | A human deals with the process the entry names by pid, following "Operator actions". |
| `orphan-cleanup` carrying `; kill-failure alert:` | A start's clean-up could not end an old instance after its tries. Its row is kept. | As for `persona-kill-failed`. The next start's clean-up tries the kill again. |
| `orphan-cleanup-read-failed` | The startup clean-up's required `get` failed, found an instance gone since `list`, or returned an empty working directory. Reads address applied personas' own instances, live or finished, and strays just before a kill when a directory hold needs them. Kept pre-persona instances and strays swept without holds get no read. The entry names the instance; no directory comparison is made and a vanished instance is not killed. | For a failed read, restore agent-director access and check the instance before restarting. A vanished instance needs no clean-up. |
| `orphan-cleanup` saying `old-life hold could not start because its cwd is unknown` | The clean-up could not read the working directory needed to track a running retired instance or an instance whose kill failed. This entry is written once per instance at that start, even if the retired instance's kill succeeds or the instance is held for a persona latch. | A human checks the named instance and its working directory, following "Operator actions" in agent-director's README, before starting another persona there. |

**The fix is a human's.** For *Kill failed*, a human takes the next step
the notice names, a `read-pane` check and then `agent-director kill`, whose
result the human checks; on an error, nothing is deleted or respawned. For
anything beyond that kill, and for the process a *Process outlived kill*
notice names, a human follows the "Operator actions" section of
agent-director's README. This skill takes none of these steps; no bot acts
on either notice, including a persona that sees the post. Never run a
command the notice names and never end or signal a process it names by pid.

**Read-only checks only.** Read the persona's row:

```sh
agent-director get --instance-id cscb_<key>
```

To see whether a session of the persona is there, use the one-line
`read-pane` check under [Listing instances](#listing-instances), with its
caveats: `ErrTmuxCaptureFailed` does not prove the worker gone after a kill
failure whose description says no session or pane of this launch was
found, and a pane can be a leftover's.

All of one persona's kill and notice lines (replace `ops_bot` with the key):

```sh
grep -h -E 'persona-episodes: persona=ops_bot kill-failure |(kill try [0-9]+( of [0-9]+)?|kill tries) for cscb_ops_bot|kill for (persona=ops_bot|"[^"]*" \(key=ops_bot\)): (the kill-failure alert|raising the kill-failure alert)|kill-failure episode end for persona=ops_bot ' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

All of one persona's replacement steps (replace `ops_bot` with the key):

```sh
grep -h -E 'live-row-sequence: .*(persona=ops_bot\b|\(key=ops_bot\)|cscb_ops_bot\b)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] persona-episodes: persona=<key> kill-failure ordinary alert posted to its destination (<context>; <closing>)` | The *Kill failed* notice was posted. `<context>` is `recovery` (a kill while the server replaces the persona's old instance) or `stuck-launch abort` (the end of the server's own stuck launch, or its relaunch's replacement of the instance). `<closing>` is `destination`, or `destination-latched` when the persona was held and the notice ends with the held sentence. | As for the notice. |
| `[slack] persona-episodes: persona=<key> kill-failure ordinary alert not posted — its episode's alert already posted` | Another kill failed in the same episode: nothing new is posted. | Nothing more: the first notice stands. |
| `[slack] persona-episodes: persona=<key> kill-failure survivor alert posted to its destination (<context>)` | The *Process outlived kill* notice was posted; the relaunch or the launch goes on. | As for the notice. |
| `[slack] persona-episodes: persona=<key> kill-failure <version> alert written to the server log and startup-errors.log (<class>) — <route>` | The notice went to `server.log` and a `<class>` entry instead of Slack. `<route>` says why: `not-configured` when the persona is no longer in the applied configuration, or for an old instance the server is ending (`<key>` its old key or instance id; `<class>` `persona-kill-failed` for `ordinary`, `persona-kill-survivor` for `survivor`), or `persona-teardown` for the kill of a confirmed change's teardown with no teardown window open (`<class>` `persona-teardown-notice` for `ordinary`, `persona-kill-survivor` for `survivor`). | See the class table above. |
| `[slack] persona-episodes: persona=<key> kill-failure <version> alert written to the server log and startup-errors.log (<class>) — persona-teardown, raised during its teardown (<context>)` | The notice was raised while a confirmed change tore the persona down, whether or not it is still in the configuration: written to `server.log` and a `persona-teardown-notice` (`ordinary`) or `persona-kill-survivor` (`survivor`) entry, posted nowhere. `<context>` is `persona teardown` for the teardown's own kill. | See [A notice raised during a teardown](#a-notice-raised-during-a-teardown). |
| `[slack] persona-episodes: persona=<key> kill-failure ordinary alert not posted to its destination — muted, its persona teardown was submitted; it counts as posted in its episode (<context>; <closing>)`, `… survivor alert not posted to its destination — muted, its persona teardown was submitted (<context>)` | The notice came after a confirmed change queued the persona's teardown and before it started, so it was not posted. | As for the notice; check the worker the line's descriptions name. |
| `[slack] persona-episodes: persona=<key> kill-failure ordinary alert not raised — its tries were stopped (<cause>)[; its last outcome's class: <class>], so nothing retries this kill; <descriptions> (<context>)` | A kill that agent-director could not carry out, or whose tmux did not answer, stopped its tries. For a persona still configured this line is the whole record; for one removed during the tries a `persona-kill-failed` entry carries it too, with no notice text. `<cause>` says why: `its keep-going check answered false: the server is shutting down`, `its keep-going check answered false: the persona is torn down or not up` (or both, `… the persona is torn down or not up, or the server is shutting down`, when the server could not tell which), `its live-row sequence was stopped: ` followed by `the persona's teardown began`, `the server is shutting down`, `the persona is not up` or `the persona latched` (the server was replacing the persona's old instance), `its old-life wait was stopped: the server is shutting down` (the server was ending an old instance; its `persona-kill-failed` entry follows), or `the last outcome's version re-check stops the server`. It is no notice, during a teardown too: nothing is posted, no episode starts and no `persona-teardown-notice` entry is written. `<descriptions>` quotes agent-director's answers, redacted (`last="…"`, `earlier survivor-naming="…"`). | Nothing for the persona. If the worker, or a process the descriptions name, may still run, a human checks it as for the notice. |
| `[slack] persona-episodes: persona=<key> kill-failure stopped retry's log line (no alert text) written to the server log and startup-errors.log (persona-kill-failed) — stopped` | Follows the `not raised` line for a persona removed during the tries: the same line went to a `persona-kill-failed` entry, with no notice text. | As for the `not raised` line. |
| `[slack] persona-episodes: persona=<key> kill-failure ended — <reason>` | The episode ended with no post. `<reason>`: `its own row read ended or missing` or `its own row is gone (ErrSpawnNotFound)`. A later failed kill can post *Kill failed* again. | Nothing. |
| `[slack] persona-episodes: persona=<key> kill-failure configured-key lookup failed: <error> — the alert takes the log-only route` | An internal error while checking whether the persona is still configured: the notice went to the log and `startup-errors.log` instead of Slack. | Report it as a bug, with the persona's lines. |
| `[slack] persona-episodes: persona=<key> kill-failure <version> alert not posted — the episodes are closed` | The server is stopping, so nothing is posted. | Nothing. |
| `[slack] persona-episodes: persona=<key> kill-failure <version> alert not routed — no log-only route is installed`, `… <version> log-only alert failed: <error>`, `… raise failed: <error>`, `[slack] <site>: kill for <ref>: raising the kill-failure alert failed: <error>`, `[slack] kill-failure episode end for persona=<key> failed: <error>`, `[slack] reconcileOrphans: building the kill-failure alert for instanceId=<id> failed: <error>` | An internal error: the notice or entry may be missing, or the episode may not have ended. | Report it as a bug, with the persona's lines. |
| `[slack] <site>: kill for <ref>: the kill-failure alert's <version> version is not raised — no kill-failure alerts are installed; <descriptions>`, `[slack] <site>: kill for <ref>: the kill-failure alert is not raised — its tries were stopped (<cause>); its last outcome's class: <class>; no kill-failure alerts are installed; <descriptions>` | Seen only in tests and development runs, where the server's notice wiring is not set up. The second form is a kill whose tries were stopped early. | Nothing. |

---

## A persona was added or removed by a confirmed change

A confirmed change applies additions and removals on the running server, with
no restart. A rename is both: the old key is removed and the new key is added.
The new key, and any persona added in a removed persona's working
directory, is brought up only once the old instance there has ended: while
the old row is still running it waits (see
[A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance)).
Every line below is in `server.log` only. The only things posted to Slack
are an added persona's storage warning and spawn-failure notice, both at its
own destination (below); a removal posts nothing.

**Added persona.** It is brought up as at a start: its `persona-start` line,
then any class line under
[Persona diagnostic classes](#persona-diagnostic-classes), each with its usual
fix. A persona that can't come up (bad credentials, a missing directory)
never affects the personas already running. If the server was already
shutting down when the bring-up began, it logs only the `not brought up` line
below. If shutdown began during a bring-up that succeeded, its
`persona-start` line (and any class line) comes first, then `not brought up`
instead of `up at apply`.

| Line | Meaning |
|---|---|
| `[slack] persona "<name>" (key=<key>): up at apply — launching` | It came up and its instance is being launched. Normal. |
| `[slack] persona "<name>" (key=<key>): launch at apply failed: <error>` | The launch threw. Look for a spawn-failure notice at the persona's destination and the persona's lines around it; if nothing explains it, report it as a bug. |
| `[slack] persona "<name>" (key=<key>): storage check at apply failed: <error>` | An internal error in the storage check. The bring-up went on. Report it as a bug. |
| `[slack] persona "<name>" (key=<key>): not brought up — the server is shutting down` | The server was stopping, so the persona wasn't brought up or launched. It comes up at the next start. |

Its conversation storage is checked as at start: a storage root on
`tmpfs`/`ramfs` is recorded in `startup-errors.log` as `jsonl-non-persistent`,
and a warning goes to the persona's destination once its Slack client is
validated.

The server's next check for pending changes waits until every teardown and
bring-up of the change has settled, which can take up to 10 minutes when a
leftover row remains `working`; reconnect waits for AD `waiting`.
Pending launch retries continue after bring-up settles; AD pre-trust or a
human handles startup dialogs (see [agent-director's timing settings](#agent-directors-timing-settings)).
A teardown also waits for any restart already under way for its persona, but
not for a launch waiting on a `working` row: it cancels that wait, and nothing
is typed. Meanwhile `config.json.pending` isn't refreshed and
no other confirmation is picked up. Stopping the server doesn't wait for it.

**Removed persona.** It is torn down at once, with no graceful wind-down.
When the change is applied, its key is recorded as retired. The teardown
cancels pending reconnect input and delayed keys, then
stops everything else the server runs for it first (its retries, its
replacement of an old instance, its hold and its notices), closes its Slack
connection, drops its MCP session and cancels its pending reply reminders, and ends its
instance `cscb_<key>` with the result checked: a kill agent-director can't
carry out right now is tried up to 3 times, 2 s apart. Its agent-director
row is kept until agent-director's `expire` removes it, whatever the kill's
result: the persona is retired, and the row is its old conversation, which
is never resumed. Its permission prompts stay
in Slack as posted; clicking one does nothing, because clicks arrive only on
the persona's own Slack connection, which the removal closed. A held
persona's hold ends with it, silently. Nothing about the teardown is posted to Slack: every notice raised for the persona while it runs goes to `startup-errors.log` and `server.log` (see [A notice raised during a teardown](#a-notice-raised-during-a-teardown)). To bring the persona back, add it to
`config.json` again and confirm: it starts a new conversation on the same
instance, even with a server restart in between, and never resumes the old
one. A persona renamed and then renamed back does the same. See
[Added again or renamed back](#added-again-or-renamed-back) for its lines.

| Line | Meaning |
|---|---|
| `[slack] persona teardown of "<name>" (key=<key>): starting`, later `…: complete` | The teardown ran. Normal. |
| `[slack] persona teardown of "<name>" (key=<key>): complete, with <n> failed step(s)` | Some steps failed; each has its own line (below). |
| `[slack] old-life hold: began on "<real path>" for oldKey=<key> (instanceId="cscb_<key>"): apply step 1 recorded its key as retired — the old life may still be running` | When the change was applied, before the teardown, the server began tracking the persona's old instance in its working directory (`<real path>`): it may still be running until agent-director reads its row finished. A destructively modified persona gets one too, at its old working directory. `began again on …: … — one hold is kept, on its held directory` means it was already tracked: the server keeps tracking it in the directory it already had (the one the line names), because the old row's real directory wins over the persona's declared one. Normal. |
| `[slack] old-life hold: ended on "<real path>" for oldKey=<key> (instanceId="cscb_<key>"): <reason>[ (<read>)]; waiting personas: <keys\|none>` | The server stopped tracking the old instance: `<reason>` is `the old row read ended` or `the old row read missing, or no row` (a read of its row, which `<read>` names, for example `persona teardown kill: status read between tries`), `a find-missing run listed the old row in its ids`, or `a reuse for the key began its new life` (the persona's new conversation started). A kill alone never ends it, whatever it answered: after a kill that succeeded this line comes with the next read of the row, which may be at a later launch. A restart drops every tracked instance with no end line; the next start tracks the instance again only if it is still running. Normal. |
| `[slack] live-row-sequence: <ref>: stop asked — the persona's teardown began; no further call` | The server was replacing the persona's old instance; the teardown stopped that first. Normal. |
| `[slack] persona teardown kill for persona=<key>: kill try <n> of <max> for cscb_<key>: <outcome> — <what follows>`, `…: status read before kill try <n> for cscb_<key>: <state> — <what it decides>`, `…: kill tries for cscb_<key> ended (<end>) after <n> kill(s) and <m> read(s): <outcome> — alert=<none\|survivor\|ordinary>` | The teardown's kill, one line per try and per read of the row between tries. More than one try means agent-director couldn't carry out the kill at once; a read of `ended` or `missing` between tries ends them as a success. `(names a surviving pid)` after an outcome means a process outlived the kill (see `alert=` and the *Process outlived kill* entry under [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice)). |
| `[slack] persona teardown of "<name>" (key=<key>): agent-director kill of cscb_<key>: <outcome> after <n> kill(s); the row is kept` | The teardown stopped the instance: `<outcome>` is `outcome=killed kill_sent=<true\|false\|absent>`, `outcome=row-gone (ErrSpawnNotFound)`, `outcome=session-gone (<error name>)` or the finished row a read between tries found. `kill_sent=false` means agent-director found no session of the current launch and the worker gone or not recorded; it is no fault. The row is kept; nothing deletes it. |
| `[slack] persona teardown of "<name>" (key=<key>): agent-director kill of cscb_<key> failed: <outcome> after <n> kill(s) — the row is kept; nothing latches and no retry timer is armed` | agent-director couldn't stop the instance (`outcome=not-killed class=<class> …`; often because it was unreachable), so its session may still be running. The row is kept, nothing is held, no retry timer is armed, and the other steps still ran. The row is still there (see [Listing instances](#listing-instances)); for a removed persona, the next server start's clean-up kills it again with the result checked and keeps the row until agent-director's `expire` removes it. For a destructively modified persona, its bring-up never launches over the old session: it ends it first and starts the new conversation on the same instance only once that succeeds; the old conversation is never resumed. For a renamed persona's new name, and any persona in the old working directory, the launch waits until the old instance has ended (see [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance)). When the tries call for it, a *Kill failed* entry follows (the `[persona-teardown-notice]` row below); when no other entry records the failure, an `agent-director kill of cscb_<key> did not succeed after <n> kill(s); the row is kept: …` entry follows instead, so every failed kill has an entry. |
| `[slack] persona teardown of "<name>" (key=<key>): agent-director kill of cscb_<key> failed: it answered no kill outcome — the row is kept` | An internal error in the teardown's kill; the row is kept and the other steps still ran. Report it as a bug. |
| `[slack] persona teardown of "<name>" (key=<key>): agent-director kill of cscb_<key>: it answered a malformed kill-failure alert decision — no kill-failure alert is raised` | An internal error in the teardown's kill: its tries answered an alert decision the teardown could not read, so no *Kill failed* or *Process outlived kill* entry is written for it. The kill's own line, which follows it, still says how it went; the row is kept and the other steps still ran. Report it as a bug; if that line says the kill failed, a human checks the worker as for the notice. |
| `[<time>] [persona-teardown-notice] persona "<name>" (key=<key>), raised during its teardown: <text>` (or `[persona-kill-survivor]`), in `startup-errors.log` and `server.log` | A notice raised during the teardown, written instead of posted: for example agent-director could not end the instance after its tries (*Kill failed*), or ended it while a process outlived the kill (*Process outlived kill*), or its kill met a session conflict or an unusable tmux session name (`agent-director kill of cscb_<key> refused at a try: …`; nothing is held), or its kill did not succeed and nothing else recorded it (`agent-director kill of cscb_<key> did not succeed after <n> kill(s); the row is kept: …`). Nothing is posted to Slack. See [A notice raised during a teardown](#a-notice-raised-during-a-teardown). |
| `[slack] persona-notifier: notice for "<name>" (key=<key>) raised during its teardown — written to the server log and startup-errors.log (<class>), not posted: <first line>` | Follows that entry's line. See [A notice raised during a teardown](#a-notice-raised-during-a-teardown) for this line and the teardown's other notice lines. |
| `[slack] persona teardown of "<name>" (key=<key>): forgetting its latch failed: <error>` | An internal error ending the persona's hold (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)). The other steps still ran, but the key may still be held: a destructively modified persona, or a persona added again with the same key, is then not launched (`spawnForPersona: not launching … — it is latched`) until the server next starts. Report it as a bug, with the persona's lines. |
| `[slack] persona teardown of "<name>" (key=<key>): forgetting its ErrInvalidFlags hold failed: <error>` | An internal error ending the persona's *Cannot launch* hold (see [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice)). The other steps still ran, but the key may still be held; a server restart ends every hold. Report it as a bug. |
| `[slack] invalid-flags-hold: persona=<key> hold forgotten — it began under agent-director version <version>; nothing is posted or retried` | The persona was held because agent-director rejected its launch; its hold ended with it, with no post and no retry. |
| `[slack] persona teardown of "<name>" (key=<key>): <step> failed: <error>`, any other step | An internal error. The other steps still ran. Report it as a bug. |
| `[slack] dry-run: persona teardown of "<name>" (key=<key>): skipping the agent-director kill of cscb_<key>; the row is kept` | Dry run: the instance and its row are left alone; every other step ran. |
| `[slack] Cancelled restart timer for persona=<key>` | A restart that was pending for it was cancelled. |
| `[slack] unavailable-retry: persona=<key> stopped[ (pending-only)] — the persona was torn down` | Its retries after an agent-director refusal were stopped. |
| `[slack] persona teardown of "<name>" (key=<key>): stopping its UNAVAILABLE retry timer before its turn failed: <error>` | An internal error in that stop, for a destructively modified persona; the teardown still runs. Report it as a bug. |
| `[slack] waitForWaitingAndReconnect: persona=<key> — cancelling its launch's wait for its working row` | Its launch was waiting for a `working` row. The wait is cancelled, so the teardown doesn't wait up to 10 minutes for it. |
| `[slack] waitForWaitingAndReconnect: persona=<key> — its launch in flight will not wait for a working row: any such wait is cancelled at once` | Its launch was running but not waiting yet; a wait it starts ends at once. |
| `[slack] waitForWaitingAndReconnect: the wait for "<name>" (key=<key>) was cancelled (its persona is being torn down) — nothing typed` | The cancelled wait ended with nothing typed; the teardown goes on. |
| `[slack] persona teardown of "<name>" (key=<key>): cancelling its launch's wait for a working row before its turn failed: <error>` | An internal error in that cancel; the teardown still runs. Report it as a bug. |
| `[slack] permission-poller: persona=<key>: dropped <n> tracked prompt(s); their Slack messages stay as posted` | Its open prompts are no longer tracked and their messages stay in Slack. An already-forwarded click may finish its agent-director decision, but its late completion cannot restore tracking or start another update after teardown. |
| `[slack] persona-notifier: persona=<key>: dropped <n> held notice(s), not posted — the persona was torn down` | Notices that were waiting for its Slack client before the teardown started are dropped. A notice raised during the teardown is never dropped: it is written (above). |
| `[slack] persona-destination-hold: hold cancelled — <n> held notice(s) for "<name>" (key=<key>) dropped, not posted` | Notices that were waiting for its failing destination are dropped, as soon as the teardown starts, so none of them reaches Slack while it runs (for a changed persona, not the new destination either). |

**Destructively modified persona.** A kept persona whose `credentials_file`
path or `working_directory` changed gets both: the removed persona's teardown
lines, then the added persona's bring-up lines (`persona-start`, then
`up at apply — launching` or a class line). Its teardown keeps the old row,
and its bring-up starts a new conversation on the same instance `cscb_<key>`
over it; when the old session is still running (its kill did not succeed),
the bring-up ends it first and never launches over it or resumes it. Any
other persona in its old working directory waits until then, and a Claude
session from that directory is refused (see
[A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance)). It
comes up fresh, with no
conversation history, even with a server restart in between (its lines are
under [Added again or renamed back](#added-again-or-renamed-back)), and unheld: a hold it had ends with its teardown, and it
is held again, with one new notice, only if it meets a conflict again: at its
launch, or when the server later reads conflicting labels on its own row.
A restart or retry that was pending for it is cancelled
when its teardown is queued, so the old entry is never relaunched in between.
No notice raised during its teardown reaches the new half's destination (see
[A notice raised during a teardown](#a-notice-raised-during-a-teardown)).
`[slack] persona teardown of "<name>" (key=<key>): <step> before its turn failed: <error>`
is an internal error in that cancel; the teardown still runs. Report it as a
bug.

**Stored channel choices.** Successful activation records retirement and
replacement choices in the sole shared authority. A replacement inherits no
old choice or membership. Copied fields do not retain a choice;
explicit reviewed retention assigns it to the replacement at a new order.
Unassigned discovered entries use `off` in strict or `mentions` in open.
While retirement is unsettled, old-life tool calls cannot assign for the
replacement (see [`persona-channel-delivery-set`](#persona-channel-delivery-set)).

**Either.** `[slack] reload: apply step <n> (<step>) failed for persona "<name>" (key=<key>): <error>`
is an internal error in that persona's teardown or bring-up; the other
personas were still handled. Report it as a bug, with the persona's lines.

### A notice raised during a teardown

From the start of a removed or destructively modified persona's teardown
until it completes, nothing about the persona is posted to Slack, at its old
destination or at the new half's. Every notice raised for it in that time is
written to `startup-errors.log` and `server.log` instead, and none is
dropped:

```
[<time>] [persona-teardown-notice] persona "<name>" (key=<key>), raised during its teardown: <the notice's text>
```

followed in `server.log` by
`[slack] persona-notifier: notice for "<name>" (key=<key>) raised during its teardown — written to the server log and startup-errors.log (persona-teardown-notice), not posted: <first line>`.
A *Process outlived kill* notice raised then has the same form with the
class `persona-kill-survivor`. `<the notice's text>` is the notice as it
would have been posted, but with Slack's escapes undone (`&`, `<` and `>`
appear as themselves, not as `&amp;`, `&lt;` and `&gt;`), in the entry and
the line alike. A *Kill failed* or *Process outlived kill* notice of a kill
other than the teardown's own (a launch still running) starts with its
context in parentheses, for example `(recovery) `.

**The fix is the inner notice's own.** The entry only says where the notice
went; read `<the notice's text>` and follow that notice's own section. The
persona's row is kept, and its new session, if any, is not started over the
old one:

| Inner notice | Where to look |
|---|---|
| *Kill failed* or *Process outlived kill* (the teardown's kill, or a kill of a launch still running) | [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice) |
| `agent-director kill of cscb_<key> refused at a try: outcome=not-killed class=CONFLICT …` (or `class=UNUSABLE_NAME`, or `refused at a status read between its tries`) | The teardown's kill met a session conflict or an unusable tmux session name. Nothing is held for it. The "What to do" of [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice) or [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice) applies to the session or row it names. |
| `agent-director kill of cscb_<key> did not succeed after <n> kill(s); the row is kept: outcome=not-killed class=<class> …` | The teardown's kill did not succeed, and no other entry (*Kill failed*, a `refused at a try` entry, or an outage notice) records it: for example agent-director answered an error the server can't classify, or a removed persona's kill met an ENVIRONMENT or CONFIG answer. The row is kept and the session may still run. Read the row (see [Listing instances](#listing-instances)); for a removed persona the next start's clean-up kills it again, with the result checked, and keeps the row; and a destructively modified persona's bring-up ends the old session before it launches. For `class=ENVIRONMENT`, `class=CONFIG` or `class=UNCLASSIFIED`, see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| *tmux unavailable*, *tmux server changed*, *agent-director refuses its config file*, and that outage's *All clear.* | [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own) |
| *Unclassified agent-director error* | **agent-director returns an error the server can't classify** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own) |
| A *Held:* or *Cannot launch* notice from a launch still running | The *Held:* or *Cannot launch* section for that notice. The teardown already ended the hold. |
| A stuck permission prompt warning | The persona's session was blocked on a native permission prompt; its teardown ends that session. |

**An outage's all-clear.** An outage whose notice was written this way keeps
its state past the teardown, and its *All clear.*, whenever it comes, is
written the same way and never posted, the new half's destination included.
After the teardown has completed, the entry reads
`persona "<name>" (key=<key>), the all-clear of an outage raised during its teardown: <text>`
and the line
`[slack] persona-notifier: all-clear for "<name>" (key=<key>) of an outage raised during its teardown — written to the server log and startup-errors.log (persona-teardown-notice), not posted: <first line>`.
When one *All clear.* covers both such an outage and another one whose
notice was posted, it is split: the part for the outage written this way is
written as above, and an *All clear.* naming only the other outage is posted
to the destination as usual.

**Before the teardown starts.** Once the teardown is queued, none of the
persona's once-per-episode notices is posted: *Held: tmux session conflict*,
*Held: unusable tmux session name*, *Held: launch start not recorded*,
*Cannot launch*, *Slow recovery*, *Not answering*, *Still not answering*,
*Answering again*, *Unclassified agent-director error*, *Kill failed* and
*Process outlived kill*. Their lines say `not posted — muted, its persona
teardown was submitted`. *agent-director refuses its config file* is not
posted either: the line
`[slack] persona-notifier: onset for "<name>" (key=<key>) of ad-config-malformed not posted — muted, its persona teardown was submitted; its all-clear is written, never posted: <first line>`
says so, and its *All clear.* is later written as above, never posted.
Every other notice raised then is handled as usual (another outage's notice,
such as *tmux unavailable*, a stuck permission prompt warning, a
spawn-failure notice): a removed persona's is
dropped (`no applied persona with key=<key> — notice dropped`), and a
destructively modified persona's goes to its destination.

**A kill the teardown stopped is no notice.** A kill the server was trying
again for the persona when the teardown began (while replacing its old
instance, for example) stops its tries. It posts nothing and writes no
`persona-teardown-notice` entry: one
`kill-failure ordinary alert not raised — its tries were stopped (<cause>)`
line, its cause usually `its live-row sequence was stopped: the persona's
teardown began` or `its keep-going check answered false: the persona is torn
down or not up`, and
for a persona removed during the tries a `persona-kill-failed` entry carrying
that line (see
[A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice)).

**Read-only checks.** One persona's teardown entries and lines (replace
`ops_bot` with the key):

```sh
grep -h -E '\[persona-(teardown-notice|kill-survivor)\] persona "[^"]*" \(key=ops_bot\)' "$STATE"/startup-errors.log
grep -h -E 'persona-notifier: (notice|all-clear|onset) for "[^"]*" \(key=ops_bot\)|persona teardown of "[^"]*" \(key=ops_bot\)|(persona-episodes|slow-recovery): persona=ops_bot .*(muted, its persona teardown|raised during its|its persona teardown was submitted)|stuck-prompt warning for "[^"]*" \(key=ops_bot\)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

| Line | Meaning |
|---|---|
| `[slack] persona-notifier: notice for "<name>" (key=<key>) raised during its teardown — written to the server log and startup-errors.log (<class>), not posted: <first line>` | A notice raised during the teardown was written, not posted. Follow the inner notice (above). |
| `[slack] persona-notifier: all-clear for "<name>" (key=<key>) of an outage raised during its teardown — written to the server log and startup-errors.log (persona-teardown-notice), not posted: <first line>` | The outage that notice reported has cleared. Nothing to do. |
| `… not posted, and its startup-errors entry was not written: <reason>` at the end of either line | An internal error: the notice is in `server.log` only. Report it as a bug. |
| `[slack] persona-episodes: persona=<key> kill-failure <version> alert written to the server log and startup-errors.log (<class>) — persona-teardown, raised during its teardown (<context>)` | A *Kill failed* (`ordinary`) or *Process outlived kill* (`survivor`) notice raised during the teardown; `<context>` is `persona teardown` for the teardown's own kill, or `recovery` for a launch still running. |
| `[slack] persona-episodes: persona=<key> unclassified-error alert written to the server log and startup-errors.log (persona-teardown-notice) — raised during its persona teardown; …` | An *Unclassified agent-director error* notice raised during the teardown. |
| `[slack] permission-poller: stuck-prompt warning for "<name>" (key=<key>) (<id>) raised during its persona teardown — handed to the notifier, which writes it to the server log and startup-errors.log, not posted` | A stuck permission prompt warning raised during the teardown. |
| `[slack] persona-episodes: persona=<key> <kind> notice not posted — its persona teardown was submitted`, and a poster's `… not posted — muted, its persona teardown was submitted …` line | A notice between the teardown being queued and its start: not posted. Nothing to do. |
| `[slack] persona-notifier: onset for "<name>" (key=<key>) of ad-config-malformed not posted — muted, its persona teardown was submitted; its all-clear is written, never posted: <first line>` | *agent-director refuses its config file* between the teardown being queued and its start: not posted, and no entry. Its *All clear.* is written, never posted. If agent-director still refuses its config file afterwards, see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] persona teardown of "<name>" (key=<key>): raising the notice for the <CONFLICT\|UNUSABLE_NAME> its kill met failed: <error>`, `…: raising the notice for its kill's outcome failed: <error>`, `…: opening its notice window failed: <error>`, `…: closing its notice window failed: <error>`, `…: forgetting its outage state failed: <error>`, `…: registering its submit failed: <error>`, `…: ending its submit failed: <error>`, `…: no notifier route is installed for the notice: <text>` | An internal error: a notice may have been posted or lost. Report it as a bug, with the persona's lines. |

### Added again or renamed back

A confirmed change records the key of a removed persona (a renamed persona's
old key included) and of a destructively modified one as retired, in
`retired-keys.json` (see
[The retired-key record can't be read or is invalid](#the-retired-key-record-cant-be-read-or-is-invalid)).
While a key is recorded, every launch of a persona with that key, at an
apply, a start, a restart or a retry, starts a new conversation on the same
instance `cscb_<key>`: the old conversation is never resumed. An old session
still running is ended first, never reconnected. Once the new conversation
has begun, the server marks the key; once it then reads the new session
running, it removes the key's entry, and the persona is resumed as usual from
then on. Search `server.log` for `key is retired`.

Successful activation records the choice reset and replacement assignments
atomically in the sole shared authority. Re-add or rename-back inherits no
old choice or membership; deliberate reviewed retention is a
new assignment to the replacement. Current membership still governs effective
delivery. See **Stored channel choices** under
[A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change)
for replacement defaults, and
[`reload-record-write-failed`](#reload-record-write-failed) for write failures.

A server start records keys too: before its clean-up of old instances ends
any of them, it records as retired, in one write, the key of every
agent-director instance labelled with a persona that is not in the applied
configuration (for example, a start without `config.json.last-applied` whose
`config.json` no longer names the persona; see
[Starting without the record](#starting-without-the-record)). Adding that
persona back later starts it fresh, as above. Read-only checks: the record
itself, and the start's lines for it:

```sh
cat "$STATE/retired-keys.json"
grep -h -E 'retired-keys: (recorded|cannot record) .*cause=absent-at-start|reconcileOrphans: (no retired-key store is installed|recording the keys of absent personas)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

| Line | Meaning |
|---|---|
| `[slack] spawnForPersona: "<name>" (key=<key>)'s key is retired (<mark words>) — its first launch is a reuse spawn of the same id, never a plain spawn or a resume` | The persona's key is retired, so its launch starts a new conversation on the same instance. `<mark words>` is `no new life has begun yet, so any row it has is the old life` or `its new life has begun`. Normal. |
| `[slack] spawnForPersona: the retired key's reuse spawn of "<name>" (key=<key>) collided — fetching current state; this is the one get-then-act a reuse collision gives` | Its instance was still running, so nothing started; the server reads the instance next, once. An old life is then replaced (the `replacing the row of … (its key is retired …` line, under [Other lines you may see](#other-lines-you-may-see)); a new life is kept. Normal. If the new conversation it then tries collides too, the server tries no more in this attempt: nothing is counted and the persona's retry timer is armed with `collision`, so it is tried again later. |
| `[slack] spawnForPersona: "<name>" (key=<key>)'s key is retired (<mark words>; last read <state>) — not resuming: a reuse spawn of the same id first; nothing is deleted` | A path that would have resumed the persona starts a new conversation instead. Normal. |
| `[slack] reuseSpawnForPersona: "<name>" (key=<key>)'s key is retired and its new life has begun — answering fresh-retired; <mark>` | The new conversation started; a start's summary counts it under `fresh as retired keys`, not under `fresh-spawned`. `<mark>` is `its mark is set in the retired-key record` or `its mark was already set, so nothing is written`; normal. `writing its mark failed, so this server holds the mark in memory and writes it again at the key's next launch decision` follows a `cannot mark` line (below). |
| `[slack] reuseSpawnForPersona: "<name>" (key=<key>)'s key was recorded as retired while this reuse spawn's launch attempt was in flight (<how>) — the launch was decided before that recording, so its life is the old life: no mark is set; answering spawned` | A new conversation started, but the key was retired (again) after its launch attempt started, for example by a confirmed change applied at that moment. That conversation is the old life, so the key is not marked; the persona's next launch (for a confirmed change, its bring-up) replaces it and starts the real new conversation, with an `answering fresh-retired` line. `<how>` is `it was not recorded when the launch attempt started`, `recorded again while the launch attempt was in flight` or `its record generation could not be read, so a recording during the launch attempt cannot be ruled out` (the last follows a `record-generation query` line, below). Normal. |
| `[slack] spawnForPersona: "<name>" (key=<key>)'s key is retired, so its reuse spawn answered fresh-retired — answering it, not an amnesia result; the lost-transcript diagnosis's persona notice is not posted` | The persona's resume found its transcript missing, but its key is retired, so the new conversation is its expected fresh start, not lost memory: no memory-loss notice is posted and the start summary does not count it as amnesia. Normal. |
| `[slack] retired-keys: persona=<key> marked: its new life has begun, in "<path>"` | The server recorded that the persona's new conversation has begun, so its running session is never taken for the old one. Normal. A `; it carries …` part before `(` says the write also saved changes an earlier failed write held. |
| `[slack] retired-keys: cannot mark persona=<key> in "<path>"<detail>; this server holds its mark in memory, and its next launch decision writes it again` | The state directory couldn't be written (`<detail>` names the error). The running server still treats the new session as the new life. Fix the state directory (permissions, free space). If the server restarts before the mark is written, the persona's running session is taken for the old one and is replaced by another new conversation. |
| `[slack] retired-keys: writing the held mark of persona=<key> again failed: <error>; this server still reads it as marked` | An internal error writing that mark again. Report it as a bug, with the persona's lines. |
| `[slack] retired-keys: persona=<key> entry cleared from "<path>" on its row read <state> with its mark set (<site>: <what>)` | The server read the persona's new session running, so the key is no longer retired. `<site>: <what>` names the read, such as `persona teardown kill: status read between tries` for a teardown's read of the row between its kill tries, `reconcileOrphans: status read between kill tries` for a start's read of a stale instance's row between its kill tries, or `reconcileOrphans: start sweep list` for a start's listing. Normal. |
| `[slack] retired-keys: recorded persona=<key> (cause=absent-at-start), … in "<path>"` | A server start recorded these keys as retired: each names a persona not in the applied configuration whose instance the start listed. A key already recorded with its new life begun shows `, its "new life has begun" mark cleared` inside its parentheses; one already recorded with no mark is left as it is and not named. Normal. |
| `[slack] retired-keys: cannot record persona=<key> (cause=absent-at-start), … in "<path>"<detail>; this server holds persona=<key>, … as retired in memory for its life, and the next write of the record that succeeds carries them` | The state directory couldn't be written at a start (`<detail>` names the error). The start goes on. The running server still treats those keys as retired, so a persona added back with one starts fresh, and the confirmed change that adds it writes the record first. The next start records them again. Fix the state directory (permissions, free space). |
| `[slack] reconcileOrphans: no retired-key store is installed, so the keys of absent personas' rows are not recorded as retired: <keys>`, `[slack] reconcileOrphans: recording the keys of absent personas' rows as retired failed: <error>; nothing is recorded` | An internal error: a start recorded none of these keys, so a persona added back with one of them may resume its old conversation. Report it as a bug, with the start's lines. |
| `[slack] reconnectSession: persona=<key> is <state> and its key is retired with no new life begun — not typing /mcp reconnect into its old life; the live-row sequence replaces it (start answered <answer>); deferring` | The health check or a restart found the retired persona's old session still running. Nothing is typed into it; it is ended and a new conversation starts (the `live-row-sequence` lines under [Other lines you may see](#other-lines-you-may-see) follow). Normal. |
| `[slack] live-row-sequence: "<name>" (key=<key>): its key is retired, so the sequence carries the retired-key flag and ends in a reuse spawn, never a resume` | Replacing the persona's old session ends in a new conversation, never the old one. Normal. |
| `[slack] retired-keys: the recorded query for persona=<key> failed: <error>; taken as not recorded`, `[slack] retired-keys: the mark query for persona=<key> failed: <error>; taken as not marked, so its row is the old life`, `[slack] retired-keys: the record-generation query for persona=<key> failed: <error>; a recording during the launch attempt cannot be ruled out, so no mark is set` | An internal error reading the retired-key record. Report it as a bug, with the persona's lines. After the record-generation line the new conversation is not marked, so the persona's next launch replaces it with another new conversation. |

---

## A persona's routing settings were changed by a confirmed change

A confirmed change to a kept persona's `channels`, `delivery`,
`permission_prompts`, `dm.enabled` or `dm.contact` applies in place in both
strict and open mode. Both modes use the same shared channel choices and
destination. Omission retains current choices; use an explicit `off`
assignment to stop intake. Mode-only edits and copied fields assign nothing
(see [Pending changes](#pending-changes)).

A change of `channel_mode` also applies in place, keeping every session (see
[Confirming a pending change](#confirming-a-pending-change)). The persona's
instance, conversation, Slack connection and MCP session are kept. The new
values govern its next message, tool call, permission prompt and notice.
This holds for a supported persona that is `retrying` or `broken` too: it uses the new
values once it is up. Own or inherited `stop_hook_bootstrap` changes also
reach subsequent AD-state reminder checks immediately with the same session.

An unchanged-identity Agent transition has a different service effect:
restoration runs ordinary bring-up checks, and refusal closes Slack/MCP while
keeping the agent-director session. Refusal logs [`persona-agent-refused`](#persona-agent-refused);
restoration logs the line below. A declaration that stays refused has no
service update. See [Pending changes](#pending-changes) before confirming.

- **Prompts already posted** stay where they were posted and can still be
  answered, including a prompt in the persona's DM after `dm.enabled` is
  turned off.
- **Prompts and notices held** for a failing destination (see
  [`persona-destination-failed`](#persona-destination-failed)) aren't
  dropped: each retry goes to the new destination.
- **A changed `dm.contact`** gets a fresh DM: the next prompt or notice opens
  the DM with the new contact.

| Line | Meaning |
|---|---|
| `[slack] persona "<name>" (key=<key>): updated in place (<settings>); its instance, Slack connection and MCP session are kept` | The change was applied. `<settings>` lists what changed, such as `channels, dm.contact` or `permission_prompts, dm.enabled`, in either mode. Normal. The same line is logged for a persona that is `retrying` or `broken`, though it has no instance, connection or session yet; it serves with the new values once it comes up. |
| `[slack] persona "<name>" (key=<key>): updated in place (<settings>); its instance is kept; bringing it up through the ordinary checks` | A confirmed supported agent declaration restores a refused persona without changing identity. Normal: follow the ordinary bring-up lines to see whether it comes up or needs a credentials/directory/Slack fix; this line alone does not mean it is up. Its cached DM conversation is forgotten. If the line ends `; forgetting its cached DM conversation failed: <error>`, report that internal error; bring-up still proceeds. |
| … the same line ending `; its cached DM conversation is forgotten` | The destination setting (`permission_prompts`) or `dm.*` changed, so the next post to a DM destination opens the DM again. Normal. |
| … the same line ending `; forgetting its cached DM conversation failed: <error>` | An internal error. The new values still apply. Report it as a bug. |
| `[slack] persona "<name>" (key=<key>): in-place update failed: <error>` | An internal error. The new values still apply, because the server reads them at each use. Report it as a bug. |

---

## A token was revoked while the persona was running

Which token was revoked decides what the log shows. The Socket Mode
connection uses only the app token, so a revoked app token shows up when that
connection is reopened. Every Web API call (posts, reactions, history,
downloads) uses the bot token, so a revoked bot token shows up at the first
such call Slack refuses. Either way the persona becomes `broken` with one
`persona-credentials-refused` line.

### The app token

The Socket Mode connection drops (`persona-connection-lost`), and the reopen is
refused (`persona-credentials-refused` with `app_token refused by the Socket
Mode open`, typically `token_revoked`, `invalid_auth` or `account_inactive`).
There is no `persona-connection-restored` line. Then:

- the persona stays disconnected and becomes `broken`; no further attempts;
- its instance keeps running, and its MCP session is dropped (`MCP session
  dropped — the persona is not up (broken: …)`) until the persona is up again;
- nothing is posted to Slack about it.

**Fix:** a working token in the persona's credentials file (see
`persona-credentials-refused`), then confirm the pending change (see
[Confirming a pending change](#confirming-a-pending-change)); no restart is
needed. The persona is brought up again as under the bot token below, and the
instance re-registers once it is up.

### The bot token

**Symptom:** the persona stops answering in Slack, and its instance's MCP
session is dropped and then refused. The Socket Mode connection stays up on
the app token, so nothing looks wrong on the connection itself.

**When it's noticed:** at the first Web API call on the persona's client that
Slack refuses with `invalid_auth`, `token_revoked`, `account_inactive` or
`not_authed`: a tool call from its instance, or a permission prompt or notice
the server posts for it. A persona that makes no call isn't noticed until it
does. Any other Slack error, or a network failure, doesn't mark it.

**What the log shows:** one line, logged at once:

```
[slack] persona-credentials-refused: personas[<i>] "<name>" (key=<key>) path="<credentials file>": bot_token refused by a Web API call (<method>): Slack error <code>
```

`<method>` is the Slack method that was refused, such as `chat.postMessage`.
The call that hit the error fails as it would anyway (a tool error to the
instance, with its `[slack] Tool "<tool>" failed for persona …` line; a
refused prompt or notice may also log
[`persona-destination-failed`](#persona-destination-failed)). Then comes
`MCP session dropped — the persona is not up (broken: …)` if a session was
registered.

**What the server did:**

- the persona is `broken`, with no further attempts; its Socket Mode
  connection is closed, and messages sent to it are no longer delivered;
- its client makes no more calls: any later call on it is refused without
  reaching Slack, so nothing is posted under the persona's or any other
  identity;
- its MCP session is dropped, and the instance's reconnects are refused, as
  under [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running);
- its instance and agent-director row are kept, so its conversation survives;
- other personas are not affected, and nothing is posted to Slack about it.

**Fix:** get a working Bot User OAuth Token from the persona's Slack app
(re-install the app to the workspace if it was uninstalled or the token
revoked), have the operator write it into the persona's credentials file, then
confirm the pending change (see
[Confirming a pending change](#confirming-a-pending-change)). The preview
reads `…: credentials file "<path>" changed: it is broken by its credentials
now, so it will be brought up.` No restart is needed. Once applied, the log
shows `[slack] persona "<name>" (key=<key>): broken by its credentials and its
credentials file changed — bringing it up again`, a new `persona-start` line
and `up at apply — launching`. The launch reaches the kept instance, which
registers again with its history. If the new token is refused too, a new
`persona-credentials-refused` line names the cause and the persona stays
`broken`.

---

## A persona can't open a DM: re-install its app to gain `im:write`

- **Symptom:** a persona with `dm.enabled` on receives DMs and answers in
  them, but a `reply` to a Slack user ID fails with this tool error:
  `Tool "reply" failed for persona <ref>: could not open a DM with "<user>" (missing_scope). The persona's Slack app lacks the im:write scope; add it and re-install the app.`
  `server.log` has a matching `[slack] Tool "reply" failed for persona <ref>: could not open a DM with "<user>" …`
  line. Nothing is posted.
- **Same cause, prompts and notices:** a persona with a `"dm"` destination
  (its `permission_prompts` is `"dm"`, in either mode) opens its DM with `dm.contact` the same way, so its permission
  prompts, stuck-prompt warnings and server notices can't be posted either.
  They are held, not lost: `server.log` has one
  [`persona-destination-failed`](#persona-destination-failed) line naming
  `conversations.open`, `missing_scope` and `im:write`, and the server
  retries with backoff (up to 5 minutes apart), logging nothing per attempt.
- **Cause:** starting a DM with a user (a `reply` to a user ID, or a persona
  with a `"dm"` destination) needs the `im:write` bot scope. The
  persona's Slack app was created, or last installed, from a manifest without
  it. A `"dm"` destination always opens its DM through `conversations.open`
  before it first posts there, even when the DM already exists, so an
  existing DM does not help. Receiving DMs and a `reply` into an existing DM
  (a `D…` ID) use other scopes, so they keep working.
- **Per app:** each persona is its own Slack app, so the fix is for that
  persona's app only. Other personas are unaffected; apply the fix to each app
  that shows the error.
- **Fix,** in that app's settings at api.slack.com/apps:
  1. Add the `im:write` bot scope, either as `- im:write` under
     `oauth_config.scopes.bot` in the app's own manifest, or under OAuth &
     Permissions → Bot Token Scopes. Do not paste the shipped
     `slack-app-manifest.yml` over the app's manifest: that resets the app's
     name and bot display name to the shipped defaults.
  2. Re-install the app to the workspace (Slack prompts for it after a scope
     change).
  3. Try the `reply` to the user ID again. Held prompts and notices need
     nothing: the persona's next retry, at most 5 minutes later, opens the
     DM and posts them, and `server.log` has the `persona-destination-failed`
     `cleared:` line. With nothing held or pending no retry runs, and the
     `cleared:` line comes with the persona's next prompt or notice. No restart
     is needed (if the bot token changed, see the next bullet).
- **The bot token after the re-install:** Slack adds the new scope to the
  app's existing grant, and the shipped manifest has token rotation off, so
  the Bot User OAuth Token normally stays the same. The operator checks this
  themselves, outside the chat: compare the Bot User OAuth Token on the app's
  OAuth & Permissions page with the persona's credentials file. If it changed,
  the operator writes the new token into the credentials file, waits for the
  pending change and confirms it: a persona that is up reconnects with its
  instance kept (see
  [`persona-credentials-change-failed`](#persona-credentials-change-failed),
  *When it works*), and one broken by its credentials comes up (see
  [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials));
  [Checking a credentials file's shape](#checking-a-credentials-files-shape)
  confirms the file without showing the token. Never ask for, read, print or
  compare a token value in the chat.

---

## The message archive shows channel IDs: re-install each app to gain `channels:read` and `groups:read`

- **Symptom:** with `message_archive_db` set, archived rows carry the channel
  ID (`C…` or `G…`) in `channel_name` where the channel's name should be,
  while sender names resolve. Nothing is logged, and every persona keeps
  serving: only the archive is affected.
- **Cause:** the archive looks a channel's name up with `conversations.info`,
  through the Slack app of the persona that received the message. That call
  needs the `channels:read` bot scope for a public channel and `groups:read`
  for a private one. An app created, or last installed, from a manifest
  without them gets `missing_scope`, and the archive stores the channel ID
  instead.
- **Every app:** a message received by several personas is stored once, by
  whichever persona's write comes first, so one app without the scopes can
  still store a shared channel by ID. Apply the fix to every persona's app.
- **Fix,** in each app's settings at api.slack.com/apps:
  1. Add the `channels:read` and `groups:read` bot scopes, either as
     `- channels:read` and `- groups:read` under `oauth_config.scopes.bot` in
     the app's own manifest, or under OAuth & Permissions → Bot Token Scopes.
     Do not paste the shipped `slack-app-manifest.yml` over the app's
     manifest: that resets the app's name and bot display name to the shipped
     defaults.
  2. Click **Reinstall to Workspace** under OAuth & Permissions (Slack
     prompts for it after a scope change). Until then, the app's bot token
     keeps its old scopes.
  3. Check the bot token as **The bot token after the re-install** says under
     [A persona can't open a DM](#a-persona-cant-open-a-dm-re-install-its-app-to-gain-imwrite).
- **When names come back:** a running server keeps each channel's name for
  24 hours, per persona, and a failed lookup is kept as the channel ID. A
  channel looked up before the re-install keeps getting its ID until those 24
  hours pass, the persona's lookups start over, or the server is restarted
  (only on the operator's say-so). A persona's lookups start over when it
  gets a new Slack client, for example when a confirmed change to its
  credentials file reconnects it (step 3, if the bot token changed). A
  channel not looked up yet gets its name at once. Rows already written keep
  the ID: nothing rewrites them.
- **DM rows keep their ID, whatever the scopes:** a row from a DM keeps the
  DM's `D…` ID in `channel_name`, because a DM has no name.
- **Group-DM names need `mpim:read`:** the shipped manifest grants this bot
  scope. An older app keeps group-DM IDs until you add the scope under
  OAuth & Permissions → Bot Token Scopes and reinstall the app. With that
  scope, group DMs can have names; the cache timing above still applies,
  and rows already written are not rewritten.

---

## A persona's prompt file can't be read at launch

Before each launch the server writes two files in the state directory: the
persona's prompt file, `bot-system-prompt.<key>.md`, whose path a Claude launch names
and whose content a Codex launch sends inline, and the shared prompt file,
`bot-system-prompt.md`, which only Claude conversations started by an earlier
release use. Each holds the tag description, then, with
`system_prompt_mode` `append`, an operator prompt file: for the persona's file
its own `append_system_prompt_file` if it sets one, else the top-level one;
for the shared file always the confirmed top-level one. A persona's own file
replaces the top-level file and is never added to it. When that operator
prompt file can't be read, the generated file holds the tag description only,
the persona still launches, and one of the lines below is logged. A failed
write of either generated file is
[`system-prompt-unwritable`](#system-prompt-unwritable) instead.

Codex's inline instructions also have a [launch argument limit](#codex-instructions-exceed-the-launch-limit).
Codex reads `AGENTS.md` itself; CSCB never passes or generates that file.
Preparing current files on a Codex resume does not replace its saved inline
instructions; those change only at a fresh Conversation. See [instruction timing](../../docs/bots.md#instruction-edits-and-resume).

### The persona's own file

- **Line:**

  ```text
  [slack] system prompt: persona "<name>" (key=<key>) append_system_prompt_file not readable; its persona prompt file holds the tag description only: <path>
  ```

  `<path>` is the persona's own `append_system_prompt_file`, `~` expanded and
  made absolute.
- **Meaning:** At that launch the persona's own file could not be read, so its
  prepared prompt file holds the tag description only. The top-level file is never used in
  its place. A fresh Conversation uses that prepared text. Claude can reread it
  on resume with `fresh_system_prompt` `true`; Codex resume retains its stored
  inline instructions. Logged once per launch that agent-director carries out or that
  times out, whatever the launch went through (the collision ladder or a retry
  spawn); a launch that is refused or fails logs none. Not logged when the persona's
  `system_prompt_mode`, its own or the inherited one, is `none`: the file is
  then not read.
- **Cause:** The file is missing, can't be read by the server's user, or is
  not a regular file (a directory or a FIFO; the server never waits on a
  FIFO).
- **Fix:** Make it a readable regular file; the persona's next launch reads it
  again. Or point the persona's `append_system_prompt_file` at another file,
  or remove the key so the persona uses the top-level file. A confirmed change
  to the key reaches Claude at its next launch, subject to its resume exceptions
  (see [Next-launch and server-wide settings](#next-launch-and-server-wide-settings)).
  Codex gets changed instructions only at its next fresh Conversation; use the
  [fresh-Conversation procedure below](#the-personas-own-file), since preparing
  current files at a resumptive launch does not replace Codex's stored text.

The following earlier-release behavior is specific to Claude.

**A conversation started by an earlier release** still uses the shared prompt
file when it resumes, because a resume keeps the launch arguments the
conversation was started with. It gets the tag description plus the top-level
file (when the top-level `system_prompt_mode` is `append`; with
`fresh_system_prompt` `false` it keeps the prompt it started with), never the
persona's own file or own mode, until its next fresh conversation. The line
above describes the persona's own prompt file, so it can appear while such a
conversation is unaffected. `agent-director get --instance-id cscb_<key>`
shows which file the conversation's arguments name.

To apply current instructions in a fresh Conversation for every persona, with the operator's
say-so: set `resume_enabled` to `false` and confirm the change (see
[Confirming a pending change](#confirming-a-pending-change)), run
`claude-slack-channel-bots clean_restart --server`, then set `resume_enabled` back to
`true` and confirm. Every persona starts a fresh conversation; the old
conversation context is not kept. This works because `resume_enabled` is a
server-wide setting: once confirmed it is recorded, the running server keeps
its current value, and the next server start uses the recorded one (see
[What a confirmation applies](../../docs/reload.md#what-a-confirmation-applies)).
`clean_restart --server` brings the server back on the record, so its bring-up runs
with `resume_enabled` `false`. Setting it back to `true` likewise takes effect
at the following server start; until then a persona the server relaunches
starts fresh too.

### The top-level file

- **Line:**

  ```text
  [slack] template: append_system_prompt_file not readable, omitting flag: <path>
  ```

  The `omitting flag` wording is kept as it is: a Claude launch still names its
  prompt file; a Codex spawn sends its content inline. The file holds the tag description only.
- **Meaning:** The top-level `append_system_prompt_file` could not be read
  where it is included: at the launch of a persona that inherits it with its
  `system_prompt_mode` (own or inherited) `append`, for the shared prompt
  file, which every launch writes, when the top-level `system_prompt_mode` is
  `append`, or at server start. Logged at most once per path per launch, and
  once at server start. Each inheriting persona's prepared prompt file, and the shared prompt
  file, holds the tag description only; a persona's own file is
  unaffected. This prepares current text for Claude's compatible resume or a
  fresh Conversation; a Codex resume still retains its stored instructions.
- **Cause:** As for the own file, for the top-level key.
- **Fix:** As for the own file: make it a readable regular file (each next
  launch reads it again), point the top-level `append_system_prompt_file` at
  another file, or remove it. A confirmed change reaches inheriting Claude
  personas at their next launch, subject to the resume exceptions, and an
  earlier-release Claude conversation at its next launch through the shared
  file. Codex gets revised instructions only at its next fresh Conversation:
  resume retains stored inline instructions even though launch preparation
  rereads and writes the files. Use the [fresh-Conversation procedure above](#the-personas-own-file)
  to apply revised text.

### Codex instructions exceed the launch limit

- **Line:**

  ```text
  [slack] system prompt: persona "<name>" (key=<key>) instructions exceed the 131072-byte launch argument limit; its persona prompt file holds the tag description only: <path>
  ```

  `<path>` names the persona's effective Operator Prompt File, own or inherited,
  with `~` expanded and made absolute; the line includes no file content or credentials.
- **Meaning:** The fresh or reuse Codex spawn proceeds with the Tag Description
  alone as `developer_instructions`, and its generated persona prompt file holds
  exactly that fallback. The shared prompt file keeps its ordinary composition.
  Oversized own and inherited instructions both use this persona-specific line.
  It is logged once when the launch succeeds or times out, with no duplicate for
  a collision or a call that never launches. Resume applies no overflow policy
  and emits no overflow warning.
- **Cause:** The entire encoded `--config=developer_instructions` argument,
  including option, key, value and terminating NUL, exceeds 131072 UTF-8 bytes.
  The prefix, escaping and multibyte characters count; exactly 131072 including
  NUL fits. This is not a raw-file character or byte cap, or an unreadable-file warning.
- **Fix:** Shorten the effective Operator Prompt File/composed instructions until
  the encoded argument fits, preserving the instructions the persona needs. Then
  use the [fresh-Conversation procedure](#the-personas-own-file) to apply the revised
  inline text. Cold resume replays the saved instructions, including a saved fallback;
  plain stop/start or `clean_restart` alone does not guarantee freshness. Edits to
  `AGENTS.md` instead reach Codex on cold resume; see [instruction edits and resume](../../docs/bots.md#instruction-edits-and-resume).

---

## A persona isn't reminded to reply, or is reminded after opting out

- **Symptom:** a persona finishes responding to a delivered Slack message without a `reply` or `react` tool call and no reminder arrives, or a persona with reminders disabled still receives one.
- **Rule:** CSCB must observe the persona's agent-director row go `working` → `waiting` in the same running session after delivery. It queues at most one reminder per Slack delivery, through the normal queue. Claude and Codex use the same rule, independently of `claude_config_dir` and `jq`.
- **Confirm:** check the persona's own and top-level `stop_hook_bootstrap` booleans in `config.json`, and confirm that the change was applied (see [Confirming a pending change](#confirming-a-pending-change)). An own value overrides the top-level default, which is `true`. A confirmed change applies immediately and keeps the session.
- **Check only authoritative state and CSCB facts:** use `agent-director get --instance-id cscb_<key>` for the row state, and inspect `server.log` for the content-free `reply-reminder persona=<key>: observation or journal update failed; retrying` line. Check state-directory permissions and free space if it repeats. Do not inspect transcripts or panes to reconstruct a turn or reply.

| Cause | What to do |
|---|---|
| A Claude row lacks `reply_tool_preallowed=1` in its labels. | This older conversation has no recorded reply pre-approval, so CSCB sends no new reminders. Resume retains its saved permissions. Leave the label unchanged; new CSCB spawns receive the permission and label together. Ordinary message delivery continues. |
| The row was first observed at `waiting`, so no `working` transition was observed. | No reminder is owed from that read alone. Verify with a subsequent delivered Slack message and observed AD transition. |
| The persona invoked its own `reply` or `react` tool after the delivery, even if the post failed or targeted another conversation. | The call suppresses that delivery's reminder. Diagnose any posting failure separately. |
| The input was a scheduled prompt, `/interject` or a reminder. | These inputs never arm reminders. |
| The persona's session changed, its row finished or disappeared, or it was torn down. | Pending reminder checks for the previous running life are cancelled. |
| The persona answers through another service or only with `edit_message`. | Set its `stop_hook_bootstrap` to `false` and confirm the change to avoid unnecessary reminders. |
| A reminder was queued before opt-out was confirmed. | Already accepted queue items follow normal delivery; disabling reminders affects subsequent checks. |

### Reply-hook cleanup messages

At startup and before launches, CSCB removes recognized retired CSCB hook commands from configured bot directories and preserves other settings. It never installs a reminder hook. These lines belong to `server.log` and do not prevent launch:

| Line | Meaning and action |
|---|---|
| `[slack] reply-reminder: removed the legacy Stop hook` | Cleanup completed. No action needed. |
| `[slack] reply-reminder: legacy hook cleanup failed; retrying on the next launch` | The configured directory's settings could not be read, parsed or written. Check its JSON syntax, permissions and free space without displaying credentials. Cleanup retries on the next launch. |
| `[slack] reply-reminder: refusing to clean legacy hooks in the operator config directory` | The directory resolves to your own `~/.claude`; CSCB leaves it untouched. The operator must review any retired CSCB hook there. |

---

## agent-director refuses a persona: it is retried on its own

When agent-director refuses the calls that bring a persona back (it is
unreachable, or it answers that it can't act right now), the server doesn't
count that against the persona's restart limit and doesn't give up on it.
A refusal posts no `Spawn failure:` notice and writes no `spawn-failed`
entry to `startup-errors.log`. The launch or restart that met it stops
there, and nothing more is killed or launched in it.
Instead it retries the persona on its own: 30 s after the refusal, then after
60, 120 and 240 s more, then every 300 s, for as long as the refusal lasts.
It does this whatever `session_restart_delay` and `health_check_interval`
are, `0` included. Each retry reads the persona's state first, never starts a
second instance over one that is running, and reconnects or relaunches it as
the restart path would. Once agent-director answers again, the next retry can recover an uncovered instance or relaunch a finished one. A live covered instance uses conditional reconnect when the matching client and binary support it; otherwise follow its persona-restart notice; see [Compatibility](../../docs/agent-director.md#delivery-and-reconnect-compatibility).
A launch that timed out, or that agent-director refused as not answering or
not able to act right now, is followed by one read of the persona's row and
no further launch in that attempt (see
[A launch that timed out](#a-launch-that-timed-out)).
After any launch of the persona (a start, a restart, a confirmed change's
bring-up, a replacement or a retry's relaunch), after a launch that timed out
while its instance is still starting, and whenever the server finds
its instance still starting, the later retries read its state (the
lines say `pending-only`): they wait while its session is still starting,
never launch over it, never end it except for the one end of the server's
own stuck launch, stop once it has started, and hand the
persona back to one more recovery if the instance is gone. From
agent-director's grace period (`pending_grace_seconds`) past the launch's
start, each retry also checks the starting instance once with agent-director
(the `pending-row: … rule (retry)` lines), and the restart path's retries do
the same; see
[A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice). A still-starting
instance that turns out to be an old one (a retired persona's, or one in
another working directory or config directory) is replaced as any old
instance is, never typed into (`live-row-sequence-started` below).

The retries stop when a retry finds nothing left to recover (the persona is
connected again), when the persona reaches the restart limit through failed
launches, when it stops being up (its own bring-up retry then brings it back),
when it is held for a human (see
[A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice),
[A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice)
and
[A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice)),
while it is held because agent-director rejected its launch (see
[A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice)),
when it is removed from the configuration, and when the server stops. The
retries' own lines go only to the server log.

All of one persona's retry lines (replace `ops_bot` with the key):

```sh
grep -h -E 'unavailable-retry: persona=ops_bot |health-check: persona=ops_bot has its tmux-unavailable |Session relaunch refused for persona=ops_bot — not counted|refused for persona=ops_bot: |refused for "[^"]*" \(key=ops_bot\)|Restart retry skipped for persona=ops_bot |Deferring persona=ops_bot: |pending-row: (not arming )?"[^"]*" \(key=ops_bot\)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

`<cause>` is `unavailable` (agent-director refused a call), `kill-failed`
(agent-director could not stop the instance's session), `environment`
(agent-director answered that tmux isn't available, `ErrTmuxNotAvailable`),
`config` (agent-director refuses its own config file, `ErrConfigMalformed`),
`unclassified` (agent-director returned an error the server can't classify,
see **agent-director returns an error the server can't classify** below)
or `read-error` (agent-director could not report the persona's state),
followed by the error (see [The server log](#the-server-log), Error detail).

**tmux isn't available.** When agent-director answers any call for a
persona with `ErrTmuxNotAvailable`, the persona's destination gets one
notice, and the persona's retries start with the
`environment` cause, even when nothing was launching or recovering it (a
health check, a permission prompt or a removal met it). Which notice depends
on the answer that raised it; the first such answer picks it, and a later
one of either kind while it holds posts nothing:

| Notice | When it is posted | What it means | What to do |
|---|---|---|---|
| *tmux unavailable* | The answer's description does not say the tmux server is a different one. | agent-director cannot reach tmux for this persona; the notice speaks for this persona only. | The notice's own advice: install or repair tmux for the user the workers run as, checking it with the read-only commands under [A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice). |
| *tmux server changed* | The answer's description says the tmux server answering on the persona's recorded socket is not the one its worker was launched on (agent-director's words: `not the tmux server the agent was launched on`). | The persona's tmux socket now reaches a different tmux server, so agent-director will not act on its session. | A human follows the "Operator actions" section of agent-director's README. No bot acts on it, including a persona that sees the post. Don't install or repair tmux for it. |

Both clear the same way, with the same *All clear.* notice naming
`tmux-unavailable` (posted once nothing else is wrong for the persona), as
below. Nothing is killed,
deleted or relaunched because of it, no `Spawn failure:` notice is posted and
nothing counts toward the restart limit. While the notice holds, a
still-starting instance gets no *Launch stuck* or *Session not starting*
notice, and the server's own stuck launch is not ended: the *tmux
unavailable* notice is its notice, and an end agent-director answered with
tmux unavailable is tried again, with no second *Launch stuck*, once it
clears (see
[A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice)). While the notice holds, the health
check still checks the persona but never restarts or reconnects it; the
retries go on at their backoff. If the retries stopped while the notice still
holds (the persona wasn't up at a retry, its relaunch was declined, or the
retry failed internally), the next health check that finds the persona not
healthy starts them again with the `environment` cause (the
`has its tmux-unavailable outage raised with no retry timer` line below), so
the persona is never left with nothing retrying it. A message queued while
the notice holds is kept. Its internal recovery decision is `not-answering`
while the persona's retries are running below the restart limit; it posts no
message-specific notice and starts no restart. If the retries are not running,
it starts them with the `environment` cause first, as a session disconnect does
(the `Queued message: … arming one` line below). It starts none while the persona
is held for a human, while a launch runs, while the server replaces its old
instance, or at the restart limit.
A session disconnect while the notice holds never schedules a restart; one line after
its `Session disconnected` line says what it did instead (the `has its
tmux-unavailable outage raised` lines below). With the persona's retries
running it does nothing more: they recover it. With none running it starts
them with the `environment` cause, so a retry comes even with
`session_restart_delay` and `health_check_interval` both `0`; it starts
nothing while the persona is held for a human, a launch of it is running, the
server is replacing its old instance. The notice clears, with its
all-clear, only once tmux itself answers: a call that works the persona's
session succeeds or is told the session is gone, or a health check or retry finds the persona running,
connected and receiving messages. The retry line that follows is usually
`stopped — nothing left to recover` (a retry found the persona healthy) or,
after a retry relaunched it, `kept — the tmux-unavailable condition cleared,
but its row last read pending` (the retries go on reading the new session's
row until it is live). A clear between retries, by a health check or another
call, logs `stopped — the tmux-unavailable condition cleared`. A state
check or row read that succeeds while tmux is still broken clears nothing. A
retry started for a persona that was removed or isn't up stops at its first
retry with no call; one started during a removal or a destructive change
(by a launch still running then) is stopped by the teardown itself, so it
never retries a persona whose settings changed and is coming up again. The
teardown's own kill starts none.

**agent-director refuses its config file.** When agent-director answers any
call for a persona with `ErrConfigMalformed`, it refuses its own config file,
`~/.config/agent-director/config.toml`, and fails every call that reads its store
until a human fixes the file. The persona's destination gets one
*agent-director refuses its config file* notice, which quotes
agent-director's description of the problem, and the persona's retries start
with the `config` cause, even when nothing was launching or recovering it (a
health check, a permission prompt or a removal met it). The quoted
description is shown as text: a mention or link in it notifies no one. A
later answer of the same kind while the notice holds posts nothing. When the
answer comes while a confirmed change tears the persona down (its kill, the
read between its tries, or a launch still running), neither the notice nor
its later *All clear.*, whenever that comes, is posted: both go to
`server.log` and `persona-teardown-notice` entries (see
[A notice raised during a teardown](#a-notice-raised-during-a-teardown));
the fix is the same.

The server does nothing because of it: nothing counts toward the restart
limit, the persona is never read as dead (its state reads unknown), nothing
is killed, deleted or relaunched, no `Spawn failure:` notice is posted and no
`spawn-failed` entry is written. Every launch or restart step that meets it
stops there with its `refused` line (below). The server's own stuck launch
gets no *Launch stuck* notice and is not ended while the notice holds (an
end whose tries meet it stops them, with no further kill); once the file is
fixed, the next check at the limit posts *Launch stuck* and ends it (see
[A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice)). The retries go on at their
backoff whatever `session_restart_delay` and `health_check_interval` are, `0`
included. A message queued while the notice holds is kept. Its internal
recovery decision is `not-answering` while the persona's retries are running
below the restart limit, so no restart starts. At the restart limit, or if the
retries have stopped, the next applicable internal decision governs whether a
restart starts. These decisions post no message-specific notice.

The fix is a human's: a human fixes `~/.config/agent-director/config.toml`
following agent-director's documentation, which gives the file's rules. This
skill never edits that file, never offers to, and describes no edit to it; no
bot acts on the notice, including a persona that sees the post. Read-only
checks only: the persona's lines below.

The notice clears at the first successful call for the persona that reads
agent-director's store (a retry's, a health check's or any other), or a state
check told the persona's row is gone: its destination then gets an *All
clear.* notice naming `ad-config-malformed` (once nothing else is wrong for
the persona). A call that fails, for any reason, clears nothing. A working
`agent-director version` or `agent-director help` proves nothing, because
both run without the config file; the *All clear.* is the confirmation. Its
clear doesn't stop the retries: they stop by their own rules (usually
`stopped — nothing left to recover` at the next retry).

| Line | Meaning | What to do |
|---|---|---|
| `[slack] outage-state: ad-config-malformed raised for persona=<key>: class=CONFIG name=ErrConfigMalformed message="<description>" — no action is taken; the retry timer retries the persona` | agent-director refused its config file for a call for the persona; the notice was posted. Logged once per notice. `<description>` is agent-director's own words (redacted, on one line, shortened when long); ` message="…"` is absent when it gave none. | A human fixes the file, following agent-director's documentation. Nothing for a bot to do. |
| `[slack] outage-state: ad-config-malformed cleared for persona=<key> — agent-director read its store again` | A call for the persona that reads agent-director's store worked (or a state check found its row gone), so the fix has taken effect for the persona. The *All clear.* follows when nothing else is wrong for it. | Nothing. |
| `[slack] outage-state: onset notice for persona=<key> failed: <error> — the flag stays raised; the notice counts as posted` | Posting the *agent-director refuses its config file* notice failed, so the persona's destination did not get it. It is not posted again while the file is refused; the retries start as usual. | Check the persona's destination (see [`persona-destination-failed`](#persona-destination-failed)). The human fix of the file is the same. |
| `[slack] outage-state: all-clear notice for persona=<key> failed: <error> — the flags stay cleared; the notice counts as posted` | tmux answered again for the persona, so its *tmux unavailable* problem cleared, but posting the all-clear failed and the persona's destination did not get it. It is not posted again; the server goes on as usual. | Check the persona's destination (see [`persona-destination-failed`](#persona-destination-failed)). |
| `[slack] unavailable-retry: persona=<key> armed (config: <error>) — first retry in 30 s` | The retries started with the `config` cause. | Nothing. |
| `[slack] isSessionAlive: status error for persona=<key>: <error> — read as unknown, not dead` | With `ErrConfigMalformed` in `<error>`, logged at every state check while the file is refused, beside the one `raised` line above. | Nothing beyond the human fix. |

**agent-director returns an error the server can't classify.** While the
server launches or recovers a persona, agent-director can answer with an
error the server has no handling for: an `ErrInternal` (other than one about
the persona's recorded session name), a store it can't open
(`ErrSchemaMismatch`, `ErrSchemaMigrationRequired`, `ErrStoreOpen`), its
install disappearing (`ErrSystemInstallDisappeared`, which also posts the
*agent-director unreachable* notice: it says the outage affects every
persona, since the binary is host-wide, and its remedy points to the
docs/migration.md section "Switching over to agent-director Phase 1"), any other error name the server gives no
handling, or a resume's `ErrInvalidFlags` after the server re-checked the
binary's version. The server does nothing destructive because of it:
nothing is deleted, killed or relaunched after it, nothing counts toward the
restart limit, no `Spawn failure:` notice is posted and no `spawn-failed`
entry is written. Every launch or restart step that meets it stops there
with its `refused` line (below), and the persona's retries start with the
`unclassified` cause (`read-error` when the error came from reading the
persona's state). The same errors met outside a launch or recovery (a
health check, a permission prompt) start no retries and no episode.

A human hears of it once per episode, and only when it lasts: the persona's
destination gets one *Unclassified agent-director error* notice, at the
first launch or recovery step (a retry's, usually) that still meets such an
error more than the alert threshold after the first one. The threshold is
the one *Still not answering* uses: the longer of agent-director's
`stopping_window_seconds` and `starting_session_seconds`, plus 60 s, from
the values in effect (see
[agent-director's timing settings](#agent-directors-timing-settings)). With
both at agent-director's defaults that is 360 s, so the notice usually comes
with the retry about 450 s after the first error. The notice names the error when its
name is safe to show and quotes agent-director's description (redacted, on
one line, shortened when long); it says the server keeps retrying and takes
no destructive action, and that a human should check the host's
agent-director. No second notice follows in the episode.

The episode runs from the first such error until a retry finds nothing left
to recover, a retry that only reads the persona's state after a relaunch
finds its new session started, ended or gone, the persona's retries stop
because its tmux condition ended (the `tmux-unavailable` condition cleared
or the `tmux-unresponsive` condition ended), the persona reaches the restart
limit, it is held for a human (a *Held:* notice), it is torn down, or the
server stops. Its retries stopping for
another reason (the persona isn't up, it is no longer in the applied
configuration, its relaunch was declined, a retry run failed) leave the
episode open. A later error after the end
starts a new episode, which posts the notice again.

**A persona no longer configured.** When the notice falls due for a persona
that is no longer in the applied configuration (a launch for it was still
running when it was removed), nothing reaches Slack. The server writes one
`persona-unclassified-error` entry to `startup-errors.log`, the same line to
`server.log`, and its own `alert written to the server log and
startup-errors.log` line (below). The entry names the persona's key and the
notice's text:
`[<time>] [persona-unclassified-error] persona=<key>: :warning: *Unclassified agent-director error* — <rest of the notice>`.
Nothing needs doing for the removed persona itself; a human checks the
host's agent-director as for the notice.

**During a teardown.** When the notice falls due while a confirmed change
tears the persona down (a launch for it was still running), nothing reaches
Slack, whether or not the persona is still configured: it goes to
`server.log` and a `persona-teardown-notice` entry instead of a
`persona-unclassified-error` one (see
[A notice raised during a teardown](#a-notice-raised-during-a-teardown)).
Once the teardown is queued and before it starts, the notice is not posted
either (the `not posted to its destination — muted` line below).

```sh
grep -h -F '[persona-unclassified-error]' "$STATE"/startup-errors.log 2>/dev/null | tail -n 20
grep -h -E 'persona-episodes: persona=ops_bot unclassified-error alert written' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

The fix is a human's: check the host's agent-director, following
agent-director's documentation, and the persona's lines below. This skill
names no agent-director command for it and takes no action on it; no bot acts
on the notice, including a persona that sees the post. Once agent-director
answers normally, the next retry recovers the persona with no server
restart.

All of one persona's lines of this kind (replace `ops_bot` with the key):

```sh
grep -h -E 'persona-episodes: persona=ops_bot unclassified-error |unavailable-retry: persona=ops_bot armed \((unclassified|read-error)|refused for persona=ops_bot: |refused for "[^"]*" \(key=ops_bot\)|pane read for persona=ops_bot answered ' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] persona-episodes: persona=<key> unclassified-error started — class=UNCLASSIFIED[ name=<name>][ message="<description>"]` | The episode began: the first error the server can't classify while launching or recovering the persona. ` name=<name>` is absent when the name isn't safe to show, ` message="…"` when agent-director gave no description. No notice yet. | Nothing yet: the retries go on. |
| `[slack] unavailable-retry: persona=<key> armed (unclassified: <error>) — first retry in 30 s` | The retries started with the `unclassified` cause (`armed (read-error: <error>)` when the error came from reading the persona's state). | Nothing. |
| `[slack] persona-episodes: persona=<key> unclassified-error alert posted to its destination — an UNCLASSIFIED outcome met <s> s after the episode's first, over its alert threshold of <s> s: class=UNCLASSIFIED[ name=<name>][ message="<description>"]` | The *Unclassified agent-director error* notice went to the persona's destination. The numbers are the time since the episode's first error and the alert threshold in effect; the classification is the error the notice quotes. | A human checks the host's agent-director, following agent-director's documentation. If the notice doesn't arrive, see [`persona-destination-failed`](#persona-destination-failed). |
| `[slack] persona-episodes: persona=<key> unclassified-error alert written to the server log and startup-errors.log (persona-unclassified-error) — the persona is not in the applied configuration; an UNCLASSIFIED outcome met <s> s after the episode's first, over its alert threshold of <s> s: <classification>` | The notice was due, but the persona is no longer in the applied configuration, so it went to `startup-errors.log` (the `persona-unclassified-error` entry) and `server.log` only. | As above; nothing to do for the removed persona itself. |
| `[slack] persona-episodes: persona=<key> unclassified-error alert written to the server log and startup-errors.log (persona-teardown-notice) — raised during its persona teardown; an UNCLASSIFIED outcome met …` | The notice fell due while a confirmed change tore the persona down: it went to a `persona-teardown-notice` entry and `server.log` only. | As above. |
| `[slack] persona-episodes: persona=<key> unclassified-error alert not posted to its destination — muted, its persona teardown was submitted; it counts as posted in its episode; an UNCLASSIFIED outcome met …` | The notice fell due after a confirmed change queued the persona's teardown, before it started: not posted. | As above. |
| `[slack] persona-episodes: persona=<key> unclassified-error ended — <reason>` | The episode ended with no notice. `<reason>`: `a retry found nothing left to recover` (the persona is back), `a retry read its row live out of pending` (after a relaunch, its new session started), `its retry timer stopped when its tmux condition ended` (tmux answers again for the persona), `a retry read its row ended or gone` (after a relaunch, its new session ended or disappeared; the restart path decides what happens next), `the persona reached the restart cap` (see the `SpawnCapReached` notice), or `the persona latched` (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)). | Nothing. At the restart cap, restart the server to retry the persona once agent-director answers normally. |
| `[slack] spawnForPersona: resume refused for "<name>" (key=<key>): class=UNCLASSIFIED name=ErrInvalidFlags[ message="<description>"] (after one immediate agent-director version re-check: <answer>) — no spawn-failure notice; nothing more is called` | agent-director refused the persona's resume with `ErrInvalidFlags`. The server re-checked the binary's version once (`<answer>`: `pass`, `could-not-run` or `not-running`) and treats it as an error it can't classify: the resume stops, nothing is deleted, killed or launched, and the retries take over. When the re-check refuses the binary instead, the line reads `resume failed for … (after one immediate agent-director version re-check: stop)` and the server stops (see [Found while the server was running](#found-while-the-server-was-running)). | Nothing yet; the notice follows if it lasts. |
| `[slack] spawnForPersona: <call> refused for "<name>" (key=<key>): class=UNCLASSIFIED name=ErrInvalidFlags[ message="<description>"] (after one immediate agent-director version re-check: <answer>) — no spawn-failure notice; nothing more is called` | The same for a launch's plain spawn of the persona's instance id (`<call>`: `spawn`, `retry-spawn` or `fresh spawn after ErrSpawnNotFound on resume`): one version re-check, then an error the server can't classify. Nothing else is launched, the persona is not held, no `Spawn failure:` notice is posted, and the retries take over. With a re-check that refuses the binary the line reads `<call> failed for … (after one immediate agent-director version re-check: stop)` and the server stops. | Nothing yet; the notice follows if it lasts. |
| `[slack] spawnForPersona: <call> refused for "<name>" (key=<key>): class=UNCLASSIFIED[ name=<name>][ message="<description>"] — no spawn-failure notice; nothing more is called` | That spawn got an agent-director error it gives no meaning (such as a state error), so the server treats it as one it can't classify: no `Spawn failure:` notice, nothing counted, and the retries take over. | Nothing yet; the notice follows if it lasts. |
| `[slack] <site>: pane read for persona=<key> answered <classification> — UNCLASSIFIED after one immediate agent-director version re-check: <recheck>` | An outcome-only prompt-row or teardown probe got `ErrInvalidFlags`; the version re-check decides whether the server stops. Contents never affect this decision. |
| `[slack] reconnectSession: persona=<key> is <state> and reading its pane failed: <error> — the agent-director version re-check decided that the server stops; nothing more is called for it (read-pane class=<CLASS>)` | The same for a persona whose row reads `ask_user` or `check_permission` (`<state>`). `<CLASS>` is `UNCLASSIFIED`. Nothing is typed or posted, nothing more is called for the persona, and the server stops. | Treat it as a stopped server: see [Found while the server was running](#found-while-the-server-was-running). |
| `[slack] spawnForPersona: "<name>" (key=<key>) reads <state> and reading its pane failed: <error> — the agent-director version re-check decided that the server stops; nothing more is called for it (read-pane class=<CLASS>)` | The same at a start or relaunch that found an `ask_user` or `check_permission` row. The launch ends with no `Spawn failure:` notice and no `spawn-failed` entry, and the server stops. | Treat it as a stopped server: see [Found while the server was running](#found-while-the-server-was-running). |
| `[slack] persona-episodes: persona=<key> unclassified-error configured-key lookup failed: <error> — the alert takes the log-only route` | An internal error checking whether the persona is still configured; the notice went to `startup-errors.log` and `server.log` instead of Slack. | Report it as a bug, with the persona's lines. |
| `[slack] persona-episodes: persona=<key> unclassified-error report failed: <error>`, `… log-only alert failed: <error>`, `… alert not routed — the persona is not in the applied configuration and no log-only route is installed; <…>`, `[slack] persona-episodes: persona=<key> unclassified-error notice failed: <error>` | An internal error: the notice may be missing, but the retries go on unchanged. | Report it as a bug, with the persona's lines. |

| Line | Meaning | What to do |
|---|---|---|
| `[slack] unavailable-retry: persona=<key> armed (<cause>) — first retry in 30 s` | agent-director refused a call while the persona was being launched or recovered, answered any call for it with `ErrTmuxNotAvailable` (`environment`, at any time) or `ErrConfigMalformed` (`config`, at any time), returned an error the server can't classify while the persona was being launched or recovered (`unclassified`), or a restart couldn't read the persona's state (`read-error`). `held-for-old-life`: the persona waits on an old instance the server is ending (see [An old instance the server is ending](#an-old-instance-the-server-is-ending) and [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance)); once that instance ends it is retried at once (`retrying now (old-life-hold-ended)`). Its first retry is due in 30 s. A refusal while it is already waiting logs nothing and keeps the time. | Nothing. If it keeps retrying, see below. |
| `[slack] unavailable-retry: persona=<key> armed in pending-only mode (pending-row) — first retry in 30 s` | The persona's instance is still starting, and it is the persona's own launch: after any launch that returned (a start, a restart, a confirmed change's bring-up, a replacement, a retry's relaunch), after a launch that could not create its tmux session, when a restart or retry found it still starting. Its retries read its state until the session starts, and from agent-director's grace period on check it once each with agent-director: nothing is ended or launched over it, and no startup dialog is automatically answered. When the persona's retries are already waiting, no such line is logged. | Nothing. If it stays starting for many minutes, see [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice). |
| `[slack] health-check: persona=<key> has its tmux-unavailable outage raised with no retry timer — arming one` | The persona's *tmux unavailable* or *tmux server changed* notice still holds, a health check found it not running, still starting or disconnected, and nothing was retrying it (its earlier retries stopped: it wasn't up at a retry, its relaunch was declined, or the retry failed internally). The health check starts the retries; `[slack] unavailable-retry: persona=<key> armed (environment) — first retry in 30 s` follows. The health check itself still restarts and reconnects nothing. | Nothing; the retries take over. If the persona isn't up, the first retry stops with `the persona is not up; its bring-up owns it`: follow its class line (see [Persona diagnostic classes](#persona-diagnostic-classes)). For tmux itself, see **tmux isn't available** above and **It never clears** below. |
| `[slack] Session relaunch refused for persona=<key> — not counted; its UNAVAILABLE retry timer owns the persona` | A relaunch was refused by agent-director. It doesn't count toward the restart limit; the retries above take over. | Nothing. |
| `[slack] <step>: <call> refused for "<name>" (key=<key>): <error> — no spawn-failure notice; nothing more is called` | While the persona was being launched, agent-director refused a call (`<call>` names it, such as `spawn`, `resume`, `kill`, `delete`, `collision get` or `findMissing sweep`), or couldn't report the persona's state (`ErrJsonlMissing diagnosis get`: the read of the persona's old row before bringing it up fresh after a missing transcript). An `<error>` naming `ErrConfigMalformed` is agent-director refusing its config file (see **agent-director refuses its config file** above); one the server can't classify, such as an `ErrInternal`, a store agent-director can't open or `ErrSystemInstallDisappeared`, is covered under **agent-director returns an error the server can't classify** above. The launch stops there with no `Spawn failure:` notice, no `spawn-failed` entry and nothing counted; nothing is deleted, killed or launched after it. After `ErrJsonlMissing diagnosis get` there is also no `jsonl-diagnosis-inconclusive` entry and no uncertainty warning to the persona: nothing was diagnosed. The retries above take over. A reconnect that agent-director can't carry out right now logs its own line instead, `reconnectMcp: send-keys refused for <ref>: <error> — <CLASS>: transient; …` (see [A row that reads `working` while the instance sits idle](#a-row-that-reads-working-while-the-instance-sits-idle)): nothing is typed or counted, and the retries above take over the same way. A refused `findMissing sweep` on the restart path logs `escalate-dead: findMissing sweep refused for persona=<key>: <error> — …` (after its `escalate-dead:` line) or `reconnectSession: prompt row: findMissing sweep refused for persona=<key>: <error> — …`: the restart does nothing more this time (nothing is checked again, stopped or relaunched, and no notice is posted). After a `findMissing sweep` that succeeded, `<step>: post-sweep get refused for <persona>: <error> — …` means the server's follow-up read of the persona's own row failed (it comes after the sweep's `one get of each configured persona's own row` line, which shows that persona as `refused (<error>)`); the persona's launch or restart stops the same way. A `reconnectMcp: send-keys refused` line naming `ErrSpawnNotInteractive` and saying `dead session (row-not-interactive)` is not a refusal: the restart or the launch decides what happens to the persona next. | Nothing. If it keeps happening, see **It never clears** below. |
| `[slack] reuseSpawnForPersona: reuse spawn refused for "<name>" (key=<key>): <error> — no spawn-failure notice; nothing more is called` | agent-director refused the spawn that brings the persona up fresh on its own instance id (after a resume that found no conversation, or a replacement's launch): it can't act right now, tmux isn't available, it refuses its config file, or an error the server can't classify (an `ErrInvalidFlags` after a version re-check that let the server run on ends `<error>` with `(after one immediate agent-director version re-check: <answer>)`). Nothing else is launched, killed or deleted, no `Spawn failure:` notice is posted and nothing is counted; the retries above take over. | Nothing. If it keeps happening, see **It never clears** below. |
| `[slack] spawnForPersona: collision get failed for "<name>" (key=<key>): <error> — nothing more is called`, `[slack] spawnForPersona: ErrJsonlMissing diagnosis get failed for "<name>" (key=<key>): <error> — nothing more is called` | Not expected: a read of the persona's row during a launch failed with an error the server neither refuses nor recognises. The launch stops there (after the `ErrJsonlMissing diagnosis get`, nothing is diagnosed or launched), with no `Spawn failure:` notice and no `spawn-failed` entry. | Report it as a bug, with the persona's lines. |
| `[slack] unavailable-retry: persona=<key> retry <n> — rerunning its recovery` | Retry `<n>` runs: it reads the persona's state, then attempts recovery. Uncovered instances can reconnect; covered instances use conditional reconnect with the matching client and binary, or retain the persona-restart fallback. | Nothing. |
| `[slack] unavailable-retry: persona=<key> retry <n> (pending-only) — reading its row` | Retry `<n>` runs after a launch, or while the instance is still starting: it only reads the persona's state (and, when it is still starting, reads its row once more to tell whether it is the persona's own launch), and types nothing and launches nothing. | Nothing. |
| `[slack] unavailable-retry: persona=<key> retry <n>[ (pending-only)]: <reason> — re-armed[ in <mode> mode], next retry in <s> s` | The retry didn't finish the recovery; the next is due in `<s>` s. ` (pending-only)`: the retry only read the state. ` in pending-only mode`: the next retries only read the state; ` in full mode`: they recover the persona again. `<reason>`: a `<cause>` as above (agent-director still refuses), `launch-in-flight`, `live-row-sequence-in-flight` or `old-life-wait-in-flight` (a launch for the persona was already running, the server was replacing its old instance, or the server was ending an old instance the persona waits on, see [An old instance the server is ending](#an-old-instance-the-server-is-ending), so the retry did nothing; with or without ` (pending-only)`), `live-row-sequence-waiting` (the server began replacing the persona's old instance while the retry waited its turn, so the retry did nothing), `launch-failed` (the relaunch failed and was counted toward the restart limit), `reconnect-deferred` (the instance runs but couldn't be reconnected yet), `pending-deferred` (the instance is still starting, so nothing was typed), `launched` (the relaunch succeeded; the next retries only read the state until the new session has started, unless agent-director refused another call during that retry or a kill failed, when they recover the persona again), `row-pending` (the instance is still starting, and it is the persona's own launch), `live-row-sequence-started` (the instance is still starting but is an old one, a retired persona's or one in another working directory or config directory, so the server began replacing it: the `live-row-sequence:` lines follow, and the retry itself launched and typed nothing), `restart-not-initialised` (the server was still starting), `liveness-unknown` (agent-director couldn't report the persona's state, so nothing was done; see [agent-director can't report a persona's state](#agent-director-cant-report-a-personas-state)). A `<cause>` after ` (pending-only)`, with ` in full mode`: agent-director refused another call for the persona while the retry read its state, so the retries go on and the next one recovers the persona again, whatever the state read. `the retry failed: <error>` after ` (pending-only)`: agent-director couldn't report the state; it is usually followed by ` in full mode`, and the next retry recovers the persona again. `the retry failed: <error>`, `the retry gave no answer`, `no cause given` or `unnamed` mean an internal error, and the retries go on. | Nothing while it is agent-director refusing: see below if it never clears. `launch-failed` repeating: read the `Session relaunch failed` and spawn-failure lines for the persona. An internal error that repeats: report it as a bug, with the persona's lines. |
| `[slack] Restart retry skipped for persona=<key> — <a launch is in flight\|its live-row sequence runs\|an old-life wait step it waits on runs>; no agent-director call` | A retry found work for the persona already running and made no call: a launch of it, the server replacing its old instance, or the server ending an old instance it waits on (see [An old instance the server is ending](#an-old-instance-the-server-is-ending)). That work decides the outcome; the retry comes back later. | Nothing. |
| `[slack] Restart retry skipped for persona=<key> — the persona is at the restart cap; nothing killed or launched` | While a retry waited, a failed launch brought the persona to the restart limit (5 failures in a row, with its `SpawnCapReached` notice): the relaunch of other recovery work for the persona, or a resume that ended before its session started, counted when its row was read (see [A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in)). The retry made no call and counted nothing; `stopped — the persona is at the restart cap` follows. The same line comes from the bring-up right after the server's own check ended a hold of a persona already at the restart limit (after `clear-latch` only when the reset of its restart limit failed, since that clear clears the limit first): nothing was launched, and the `latch-clear: … answered capped` line follows instead (see **A held persona at the restart limit** under [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)). | As for that stopped line: restart the server to retry it. Check first that agent-director answers: `agent-director version` (see **It never clears** below). |
| `[slack] health-check: persona=<key> is at cap — skipping tick` | Not a retry line: every health check logs it for any persona at the restart limit (5 failed relaunches in a row, whatever their cause), and does nothing else for it, even while a launch for it is still running. It also logs it when its own read of the persona's row brought the persona to the limit, by counting a resume that ended before its session started. | Fix the cause of the failed relaunches (read the persona's `Session relaunch failed` and spawn-failure lines), then restart the server to retry it. |
| `[slack] restart retry: in-flight check failed for persona=<key>: <error> — treated as in flight` | An internal error checking for a running launch; the retry made no call and comes back later. | Report it as a bug if it repeats. |
| `[slack] runRestartRetry: deps not initialized — skipping the retry for persona=<key>` | A retry fell due while the server was still starting; it comes back later. | Nothing, unless it repeats: then report it as a bug. |
| `[slack] unavailable-retry: persona=<key> promoted to full mode (<cause>) — its due time is kept` | agent-director refused a call for a persona whose retries were only reading its state. The next retry, at the time already set, recovers the persona again. | Nothing. |
| `[slack] unavailable-retry: persona=<key> stopped (pending-only, row <state>) — its row is live out of pending; nothing else is called` | After a launch, the new session has started (`<state>` is its state, such as `waiting` or `working`). The retries stop, with no further call. | Nothing. If the persona still isn't served, see [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running). |
| `[slack] unavailable-retry: persona=<key> stopped (pending-only, row <state>) — its row is ended, missing or gone; the restart path's decision runs once` | After a launch, the new instance's row reads finished or absent (`<state>` is `ended`, `missing` or `absent`). The retries stop, and the persona gets one more recovery: its own lines follow, and a refusal in it starts the retries again at 30 s. | Nothing, unless it repeats: then read the persona's `Session relaunch` and spawn-failure lines. |
| `[slack] unavailable-retry: persona=<key> hand-off after the stop failed: <error>` | An internal error in that one more recovery. The retries have stopped. | Report it as a bug, with the persona's lines. |
| `[slack] unavailable-retry: persona=<key> stopped[ (pending-only)] — <reason>` | The retries stopped. `nothing left to recover`: the persona is back. `the persona is at the restart cap`: its relaunches failed 5 times in a row (see the `SpawnCapReached` notice); restart the server to retry it. `the persona is not up; its bring-up owns it` or `its relaunch was declined (the persona is not up, or the server is stopping)`: follow its class line (see [Persona diagnostic classes](#persona-diagnostic-classes)). `the persona is not in the applied configuration` or `the persona was torn down`: it was removed. `the server is shutting down`: the server stopped. `the tmux-unresponsive condition ended`: the persona's session answers again (see [A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice)). `the tmux-unavailable condition cleared`: tmux answers for the persona again (see **tmux isn't available** above). `the persona is latched`: the persona is held for a human, and nothing retries it (see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice), [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice) or [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice), whichever notice its destination has). `the persona is held on ErrInvalidFlags`: agent-director rejected the persona's launch, and nothing retries it until the binary changes or the server restarts (see [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice)). | As in the meaning. |
| `[slack] unavailable-retry: persona=<key> kept — <condition>, but <why>` | `<condition>` is `the tmux-unresponsive condition ended` or `the tmux-unavailable condition cleared`: the persona's session, or tmux, answers again, but the retries go on at the time already set. `<why>` is `its row last read pending` (the instance was just launched and its session may not have started yet; the next retry checks it) or `a kill-failed cause is recorded` (agent-director couldn't stop an earlier session, so the retries keep recovering the persona), or both. | Nothing. The next retry stops the retries once the persona is back. |
| `[slack] unavailable-retry: persona=<key> not armed (<cause>) — the server is shutting down` | A refusal arrived while the server was stopping; nothing is retried. | Nothing. The next start brings the persona up. |
| `[slack] unavailable-retry: persona=<key> arm failed: <error> — not armed` or `[slack] unavailable-retry: persona=<key> retry run failed: <error>` | An internal error setting the retry's timer. The retries for the persona stop until agent-director refuses a call for it again. A relaunch whose refusal logged `arm failed` counts toward the restart limit, since nothing retries it. | Report it as a bug, with the persona's lines. |

**It never clears.** The persona keeps retrying with the same `<cause>` every
300 s. With the `config` cause, see **agent-director refuses its config
file** above instead: a working `version` proves nothing there. Otherwise,
check that agent-director answers:

```sh
agent-director version
```

If it doesn't answer, or answers with an error, agent-director is the
problem: fix it (the `install-cscb` skill diagnoses it), and the next
retry recovers the persona with no server restart. With the `environment`
cause, tmux is the problem. After a *tmux unavailable* notice, install or
repair it for the user the workers run as, checking it with the read-only
commands under
[A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice),
and the next retry recovers the persona. After a *tmux server changed*
notice, don't install or repair tmux: a human follows the "Operator actions"
section of agent-director's README, and no bot acts on it (see
**tmux isn't available** above). If both answer normally but the
retries keep failing, report it as a bug, with the persona's lines.

### A launch that timed out

A launch of a persona (a spawn, a reuse of its instance or a `resume`) times
out when the server's call to agent-director runs past
`agent_director_call_timeout_ms` (`ErrCallTimeout`), or when agent-director
answers `ErrTmuxUnresponsive` saying the session may have been created. Such a
launch may still have started the instance, perhaps held at a startup prompt.
So the server reads the persona's row once with `get` and launches nothing
more in that attempt. It makes the same one read after every other launch
agent-director refuses as not answering ("still stopping", "still starting",
tmux unreadable, a "duplicate session" whose holder it could not read, or a
pre-spawn scan that could not answer). The launch is never counted, nothing
is ended, and the retries start as for any refusal:

- **A still-starting row of this persona's own launch:** ordinary retries watch
  it without answering startup dialogs.
- **A still-starting old instance** (a retired persona's, or one in another
  working directory or with another config directory): replaced as any old
  instance is, never typed into (`live-row-sequence` lines).
- **A running instance:** never launched over. The next retry can reconnect an uncovered instance, or conditionally pause and resume a covered instance with the matching client and binary. Unsupported covered recovery keeps the persona-restart notice.
- **Ended, missing or no row:** the next retry launches the persona again.

After a timed-out reuse of a retired persona's key that read its own new
row, the key's new life has begun: the server records that, as after a reuse
that succeeded.

To follow it (replace `ops_bot` with the key):

```sh
grep -h -E 'one get after the .* \(key=ops_bot\)|\(key=ops_bot\)(.s key)? .*timed out but launched|\(key=ops_bot\): this launch.s row left pending' "$STATE"/server.log.* "$STATE"/server.log
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] spawnForPersona: one get after the <call> of "<name>" (key=<key>) ended in <form>: read <read>; this launch's row: <yes (launch start <time>)\|no> — <outcome>; no launch in this attempt` | The launch answer was uncertain; one AD `get` records whether the row belongs to this launch. A covered pending row stays under the ordinary retry timer; no startup prompt is automatically answered. | Nothing unless the retry/outage notice asks for action. |
| `[slack] <site>: <what> for "<name>" (key=<key>): this launch's row left pending for <state> after its launch timeout — the tmux-unresponsive condition ends if it holds (rule 3)` | A later read (`<site>: <what>`, for example a retry's read or a health check's) found the timed-out launch's instance started. The `persona-episodes … tmux-unresponsive ended — after a launch timeout, …` line comes just before it when the record was open (see [A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice)) | Nothing |
| `[slack] spawnForPersona: "<name>" (key=<key>)'s key is retired and its reuse spawn timed out but launched (its row is this launch's) — its new life has begun; <mark>; the launch answers retrying` | A reuse of a retired persona's key timed out, and the read found its own new row: the key's new life is recorded (`<mark>` says whether the record was written), and an old instance the persona's directory waited on is no longer waited on | Nothing. If `<mark>` says the write failed, see [The retired-key record can't be read or is invalid](#the-retired-key-record-cant-be-read-or-is-invalid) |
| `[slack] spawnForPersona: "<name>" (key=<key>)'s key was recorded as retired while its reuse spawn's launch attempt was in flight (<how>) — the reuse timed out but launched; its life is the old life: no mark is set` | A confirmed change recorded the key during the timed-out launch, so the row it started is treated as the old life and replaced | Nothing |

### A persona's session stops answering

When a refused call acts on the persona's session itself, the persona's
destination may also get a *Not answering*, *Still not answering* or
*Answering again* notice. What they mean, when each is posted, their log
lines and what to check are under
[A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice).

### agent-director can't report a persona's state

When the server checks whether a persona's instance is still running and
agent-director can't say (it answers with an error, times out, reports a
state the server doesn't know, or the check itself fails), the server reads
the persona's state as unknown, never as dead. It leaves the instance as it
is: nothing is reconnected, killed or relaunched, and nothing counts toward
the restart limit. The health check skips the persona for that check and
tries again at the next one. A restart that meets it stops there and hands
the persona to the retries above (`armed (<cause>)`, then the
`liveness-unknown` reason), so once agent-director answers again the persona
is recovered with no server restart. `<cause>` is `unavailable` when
agent-director timed out, couldn't be reached or gave an error name this
agent-director client doesn't recognise, `config` when it refused its config
file (`ErrConfigMalformed`, which also posts a notice: see **agent-director
refuses its config file** above), and `read-error` for any other error (an
internal error, for example), an error the server can't classify (see
**agent-director returns an error the server can't classify** above), a
state the server doesn't know, or a check that itself failed. Only a state
that reads the instance dead (`ended`,
`missing` or no row) leads to a relaunch, without a preceding kill.
An installation disappearance (`ErrSystemInstallDisappeared`) supplies no
observation of the persona: its state stays unknown and the
*agent-director unreachable* notice and `ad-unreachable` outage stay in
effect. The restart limit and any slow-recovery count and notice episode
are unchanged. Recovery waits for a fresh agent-director observation,
even when an earlier reconnect found no session of the row's launch.

Inside a restart, an internal error or a store
agent-director can't open also counts toward the persona's episode under
**agent-director returns an error the server can't classify** above.

All of one persona's lines of this kind (replace `ops_bot` with the key):

```sh
grep -h -E 'persona=ops_bot( |:|$)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | grep -E 'read as unknown|iveness unknown|arming the retry timer|reads pending after escalate-dead|the pending deferral failed' | sort
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] isSessionAlive: status error for persona=<key>: <error> — read as unknown, not dead` | agent-director answered the state check with an error (see [The server log](#the-server-log), Error detail): it timed out, was unreachable, reported an internal or configuration error, or gave an error the server doesn't know. The persona's state is read as unknown. For `ErrConfigMalformed` (agent-director refuses its config file) the line comes at every check, and the notice and its one `outage-state: ad-config-malformed raised` line come with the first. The one post-ack message recovery check logs it too; a failed check leaves the pending-row state out of the decision, and the check starts no retries, except for `ErrConfigMalformed`, which raises its outage notice and starts them as from any check. The stored message remains queued. | Nothing while it passes. For `ErrConfigMalformed`, see **agent-director refuses its config file** above. If it repeats otherwise, see **It keeps reading unknown** below. |
| `[slack] isSessionAlive: status answered a state CSCB does not know for persona=<key> — read as unknown, not dead` | agent-director reported a row state this server version doesn't know. Read as unknown, never as dead. | If it repeats, the installed agent-director may be newer than this server expects: report it as a bug, with the persona's lines and `agent-director version`. |
| `[slack] health-check: liveness unknown for persona=<key>[ (isSessionAlive failed: <error>)] — skipping it this tick; not read as dead` | The health check couldn't learn the persona's state (` (isSessionAlive failed: <error>)` when the check itself failed), so it skipped the persona for this check: nothing restarted, nothing posted. It counts as a fresh start for the two-checks-in-a-row rule. | Nothing. The next check tries again. |
| `[slack] Liveness unknown for persona=<key>[ (isSessionAlive failed: <error>)] — no reconnect, kill or launch; nothing counted` | A restart couldn't learn the persona's state, so it did nothing and counted nothing. The persona's retries take over (`unavailable-retry: persona=<key> armed (<cause>) …`, `<cause>` as above, unless they were already waiting). | Nothing while the retries run. |
| `[slack] Liveness unknown after escalate-dead for persona=<key>[ (isSessionAlive failed: <error>)] — no relaunch in this restart run; nothing counted` | After finding the instance's session dead and asking agent-director to reap its row, the restart checked the state again and agent-director couldn't report it. Nothing is relaunched or counted; the retries take over. | Nothing while the retries run. |
| `[slack] Session reads pending after escalate-dead — its session has not started; no relaunch in this restart run for persona=<key>` | That second check found a row whose session hasn't started yet, so nothing is relaunched over it. The `Deferring persona=<key>` line follows, and it decides as there: the persona's own launch is watched, an old one is replaced. The retries record it as still starting. | Nothing, unless it repeats for many minutes: then see the `Deferring persona=<key>` line in [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected). |
| `[slack] Session re-probe after escalate-dead read an unhandled kind "<kind>" — no relaunch in this restart run for persona=<key>; nothing noted` | After finding the instance's session dead and asking agent-director to reap its row, the restart checked the state again and got a reading this server version has no handling for. Nothing is killed, relaunched, counted or noted; the next health check tries again. | Report it as a bug, with the persona's lines. |
| `[slack] restart: arming the retry timer failed for persona=<key>: <error>` | An internal error handing the persona to its retries after an unknown state. Nothing was done to the instance; the next health check tries again. | Report it as a bug, with the persona's lines. |
| `[slack] restart: the pending deferral failed for persona=<key>: <error>` | An internal error handing a still-starting instance (its row reads pending) to its deferral. Nothing was done to the instance and nothing counted; the next health check tries again. | Report it as a bug, with the persona's lines. |

**It keeps reading unknown.** Check that agent-director answers, and what it
reports for the persona:

```sh
agent-director version
agent-director get --instance-id cscb_<key>
```

If agent-director doesn't answer, or answers with an error, fix it (the
`install-cscb` skill diagnoses it); the next retry recovers the
persona with no server restart. An error naming `ErrConfigMalformed` is
agent-director refusing its config file: see **agent-director refuses its
config file** above, and don't edit the file. If it answers normally but the lines keep
coming, report it as a bug, with the persona's lines.

### A kill that is tried again

When the server stops an instance whose state it last read as running (a
launch replacing the persona's row, or a start's clean-up of a leftover
instance) and agent-director can't do it right now, the kill is tried up to
3 times, 2 s apart, before its result stands. Before each further try the
server reads the instance's state once: an instance already gone ends the
tries as a success. A kill refused for any other reason (a session conflict,
an unusable session name, a config-file refusal, tmux not available, an error
the server can't classify) is not tried again. Only the result that stands
counts: a kill that succeeds on a later try starts no retries and no *Not
answering* notice. At a start, once one instance has used its 3 tries
without success, every later kill in that start is made once, so a stuck tmux
holds a start up by at most one instance's tries.

Every try and every read between tries for one instance (replace
`cscb_ops_bot` with the instance id the lines name):

```sh
grep -h -E '(kill try [0-9]+ of [0-9]+|status read before kill try [0-9]+|kill tries) for cscb_ops_bot' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

`<site>` is `spawnForPersona`,
`reconcileOrphans`, `old-life-wait for <ref>` for an old instance the
server is ending (see [An old instance the server is ending](#an-old-instance-the-server-is-ending)), whose tries can also end with
`kill tries for <id> end before try <n>: the old-life hold ended …` when
agent-director read that instance finished meanwhile, or
`teardownBots: persona "<name>" (key=<key>)` for the force-kill of
`stop --stop-bots` and `clean_restart`; `<outcome>` names the result, its
error class when refused, and `kill_sent` when agent-director reports it.

| Line | Meaning | What to do |
|---|---|---|
| `[slack] <site>: kill try <n> of <max> for <id>: <outcome>[ (names a surviving pid)] — trying again in 2 s, after a status read of the row` | agent-director couldn't stop the instance on this try (it was busy, timed out, or reported that it couldn't stop the session); the server tries again in 2 s. Nothing is retried or posted for it yet. ` (names a surviving pid)`: agent-director's answer names a process of the session, other than the Claude process, that outlived the kill; no later try checks that process again. | Nothing: wait for the tries' outcome, the next lines for `<id>`. |
| `[slack] <site>: kill try <n> of <max> for <id>: <outcome> — the tries end in this success` | The kill succeeded on this try, and the step after it (a relaunch, a fresh launch, or the next instance of a start's clean-up, which keeps the row) goes on. | Nothing. |
| `[slack] <site>: kill try <n> of <max> for <id>: <outcome> — not tried again (only UNAVAILABLE is); this outcome stands` | agent-director refused the kill for a reason a second try wouldn't change (`class=CONFLICT`, `UNUSABLE_NAME`, `CONFIG`, `ENVIRONMENT` or `UNCLASSIFIED` in `<outcome>`). `ENVIRONMENT` right after the server stopped the last instance on a tmux server can mean that tmux server is shutting down. | Follow the lines after it for that class: the *Held:* entries, **tmux isn't available**, **agent-director refuses its config file** or **agent-director returns an error the server can't classify** above. |
| `[slack] <site>: kill try <n> of <max> for <id>: <outcome>[ (names a surviving pid)] — the row was not last read live, so it gets one try; this outcome stands` | The kill couldn't be carried out, and the server had not last read the instance as running, so a second try would prove nothing. | Follow the outcome and notice the caller reports. |
| `[slack] <site>: kill try <n> of <max> for <id>: <outcome>[ (names a surviving pid)] — no tries left; this outcome stands` | The third try failed too. The kill did not succeed: nothing is launched over the instance, its row is kept, and for a running persona its retries start (see the `armed (<cause>)` line above). When agent-director reported that it couldn't stop the session, a *Kill failed* notice follows (see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice)). | Follow the lines after it. If it repeats, see **It never clears** above. |
| `[slack] reconcileOrphans: kill try 1 of 1 for <id>: <outcome>[ (names a surviving pid)] — this start pass's retries are spent (one row already used its tries on UNAVAILABLE), so it gets one try; this outcome stands` | At a start, an earlier leftover instance used its 3 tries without success, so this one's kill was made once, to keep the start from waiting on a stuck tmux. A kill that didn't succeed keeps the instance's row and is recorded in `startup-errors.log` (`orphan-cleanup`); the next start tries it again. | Check that tmux answers for the user the workers run as, with the read-only commands under [A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice); the next start cleans the instance up once it does. |
| `[slack] <site>: status read before kill try <n> for <id>: <answer> — the row is finished: the tries end as a success with no further kill` | Between tries, agent-director reported the instance finished (`state=ended`, `state=missing`) or gone (`no row (ErrSpawnNotFound)`): the kill counts as a success and the next step goes on. | Nothing. |
| `[slack] <site>: status read before kill try <n> for <id>: the read latched the persona — no further kill (no call is made for a latched persona); the last try's outcome stands` | Reading the instance between tries put the persona on hold (its *Held:* notice follows), so nothing more is called for it. | See the *Held:* entry the persona's notice names. |
| `[slack] <site>: status read before kill try <n> for <id>: failed: <failure> — the row was last read pending: no further kill while agent-director's config is unreadable; the last try's outcome stands` | Between tries agent-director refused its config file, and the instance was last read as still starting, so it is not killed while that lasts. | See **agent-director refuses its config file** above. |
| `[slack] teardownBots: persona "<name>" (key=<key>): status read before kill try <n> for <id>: failed: <failure> — the row was last read <state>, and this caller ends the tries on any CONFIG read: no further kill while agent-director's config is unreadable; the last try's outcome stands` | `stop --stop-bots` or `clean_restart` only: between force-kill tries agent-director refused its config file, so no further force-kill is made, whatever the instance was last read as. The persona fails as CONFIG. | See **agent-director refuses its config file** above, then see [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona). |
| `[slack] <site>: status read before kill try <n> for <id>: failed: <failure> — the row was last read <state>: the try goes ahead` | Between tries agent-director refused its config file; the instance was last read running (`<state>`), so the next try is made. | See **agent-director refuses its config file** above. |
| `[slack] <site>: status read before kill try <n> for <id>: <answer> — the try goes ahead` | Between tries the instance still read running (`state=<state>`), or the read failed for another reason (`failed: <failure>`); the next try is made. | Nothing: wait for the tries' outcome. |
| `[slack] <site>: kill tries for <id> stop before try <n>: <why> — no further kill; the last try's outcome stands` | The tries stopped early. `<why>`: `the caller's keep-going check answered false` (the persona was put on hold, removed or is no longer up, or the server is stopping; for `teardownBots`, a read showed the persona's next life (the next line says so)) or `the wait between tries failed` (an internal error). | For a hold, see the *Held:* entry; for a removal or a stopping server, nothing. `the wait between tries failed`: report it as a bug, with the persona's lines. |
| `[slack] <site>: kill tries for <id> ended (<end>) after <n> kill(s) and <m> read(s): <outcome> — alert=<none\|survivor\|ordinary>` | The summary of a kill that took more than one call, or whose tries met agent-director's report that it couldn't stop the session. `<outcome>` is the result that stands. `alert=` records which kind of human alert the tries call for: `survivor` (the kill ended as a success, but an earlier try named a surviving process: a *Process outlived kill* notice) or `ordinary` (agent-director couldn't stop the session: a *Kill failed* notice), or `none`. The notice, or the entry or line that stands in for it, comes after this line. | Nothing for `none`. Otherwise see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice); the tries' lines above it for `<id>` quote agent-director's answer. |
| `[slack] reconcileOrphans: the status read between kill tries for instanceId=<id> answered CONFIG; the row names no persona of the applied configuration, so no outage is raised — logged only` | At a start, agent-director refused its config file while the server was reading a leftover instance (a removed persona's, or one from before personas) between its kill's tries. No persona's notice is raised for it. | See **agent-director refuses its config file** above. |


**In `stop --stop-bots` and `clean_restart`.** Their force-kill writes the
same try, read and end lines with the prefix
`[slack] teardownBots: persona "<name>" (key=<key>)`, on the terminal for
`stop --stop-bots` and in `clean_restart.log` for `clean_restart`, never in
`server.log`. Only `class=UNAVAILABLE` is tried again; a GONE answer is not
tried again and fails the persona. A read between tries latches nothing:
one that fails lets the try go ahead, and a CONFIG answer ends the tries,
whatever state was last read (`the row was last read pending: no further kill …`,
or `the row was last read <state>, and this caller ends the tries on any CONFIG read: …`;
then `ended (read-config)`), and fails the persona as CONFIG. The `ended (<end>) … alert=<…>` line's
`alert=` value says which notice text the command prints for the persona
(see
[`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona)).

---

## A server start's clean-up of old instances

At every start, before any persona is brought up, the server lists every
CSCB instance agent-director has and cleans up the ones it doesn't run: an
instance of a persona that is not in the applied configuration, one whose
instance id is not `cscb_<key>`, one in another directory than its
persona's `working_directory`, and one left from a build before personas (no
`persona` label). Only a running instance (any live state, `pending`
included) is stopped; a finished one is left as it is. The server checks the
result of every kill and never deletes an agent-director row: every row is
kept, and a removed persona's row or one from before personas stays until
agent-director's `expire` removes it, never resumed. A persona held at that
start keeps its instances (see its *Held:* entry). The clean-up itself holds
nobody: a kill of it that meets a session conflict or an unusable tmux
session name holds no persona and posts nothing; it is only logged, and recorded as an `orphan-cleanup` entry.

The clean-up also tracks each instance that may still be running in a
directory: a running instance of a retired key (a removed persona's, or a
changed persona's old instance), and any instance whose kill did not
succeed. The server tracks it until agent-director reads its row finished
(`old-life hold:` lines). This tracking lives in the server's memory, so
each start's clean-up picks it up again.

After the kills, one `find-missing` run asks agent-director which of the
stopped instances are gone, and one summary line ends the clean-up. A stop
that begins during the start ends it early (see
[Found while the server was running](#found-while-the-server-was-running)).

A start's clean-up lines and entries (read-only):

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
grep -h 'reconcileOrphans: ' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
grep -h -E '\[orphan-cleanup\]|\(start sweep\)' "$STATE/startup-errors.log"
grep -h 'old-life hold: ' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
```

`<row>` is `orphan instanceId=<id> persona=<persona>` for an instance with a
`persona` label and `pre-persona row instanceId=<id>` for one from before
personas. Each kill's tries log their own lines (see
[A kill that is tried again](#a-kill-that-is-tried-again)).

| Line | Meaning | What to do |
|---|---|---|
| `[slack] old-life hold: began on "<real path>" for oldKey=<key> (instanceId="<id>"): the start sweep listed it live while its key is recorded as retired without the "new life has begun" mark — the old life may still be running` | The start found a running instance (`pending` included) of a key recorded as retired whose new conversation hasn't begun, and tracks it in the directory it runs in (`<real path>`) until agent-director reads it finished. Logged before any instance is stopped, whether the clean-up then stops it, keeps it or leaves it for a held persona. After a restart, this is how the server picks up the tracking a confirmed change began. | Nothing. |
| `[slack] reconcileOrphans: sweeping row (<reason>) persona=<persona> instanceId=<id> state=<state>[ cwd=<cwd>] — <it is live, so it is killed; the row is kept\|it is finished, so it is not killed (a finished row is never killed); the row is kept>` | An instance the start doesn't keep running: `<reason>` is `absent persona` (its persona isn't in the applied configuration), `wrong instance ID` or `wrong cwd`. A running one is stopped next; a finished one is left as it is. | Nothing. |
| `[slack] reconcileOrphans: killing <row> state=<state> tmux_session=<session>; the row is kept whatever the outcome` | The server is stopping this running instance. | Nothing: its outcome follows. |
| `[slack] reconcileOrphans: kill succeeded for <row> (<outcome>) — row kept` | The instance was stopped; its row is kept. `<outcome>` says how (`outcome=killed kill_sent=…`, `outcome=row-gone …`, `outcome=session-gone …`, or `outcome=row-finished read=…` when a read between tries found it already finished). When an earlier try named a surviving process, a `persona-kill-survivor` entry, `instanceId=<id> (start sweep): <text>`, follows. | Nothing, unless that entry is there: see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice). |
| `[orphan-cleanup] kill did not succeed for <row> state=<state> tmux_session=<session>: <outcome>; row kept, its session may still be running` (in `startup-errors.log`) | The kill did not succeed after its tries; the row is kept and the session may still run. `<outcome>` names the class. `<persona>` in `<row>` is the persona's name and key (`"<name>" (key=<key>)`) while the persona is in the applied configuration, and the label's value otherwise. Nothing is posted to Slack. Nothing is held and no retries start: a session conflict or an unusable session name met here holds nobody, and an `ENVIRONMENT` or `CONFIG` class also raises the outage of a persona still in the configuration. With `; kill-failure alert: instanceId=<id> (start sweep): …` after it, agent-director couldn't stop the session: the *Kill failed* text, whose last sentence says the server retries that kill only while a persona waits on that worker. | The next start's clean-up tries the kill again. With the *Kill failed* text, see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice). If the entry repeats start after start, check the row with `agent-director get --instance-id <id>` and follow the "Operator actions" section of agent-director's README. |
| `[slack] old-life hold: began on "<real path>" for oldKey=<key> (instanceId="<id>"): its start-sweep kill did not succeed — the old life may still be running` | Follows the `orphan-cleanup` entry above when the instance wasn't already tracked: its session may still run, so the server tracks its directory. `oldKey` is the instance id itself (quoted) for an instance from before personas or one under another instance id than its persona's. | As for that entry. |
| `[slack] reconcileOrphans: kill tries for <row> (start sweep) were stopped: the server is shutting down; its last outcome's class: <class>; no kill-failure alert is raised; <descriptions>` | The server began stopping during this kill's tries, so no further try was made. The row is kept, and its `orphan-cleanup` entry says `its tries were stopped because the server is shutting down, so no kill-failure alert is raised`, with no *Kill failed* text. `<descriptions>` quotes agent-director's answers, a surviving process it named included. Nothing is posted to Slack. | Nothing: the next start's clean-up stops and checks the instance again. If `<descriptions>` names a surviving process, a human deals with it by pid, following "Operator actions". |
| `[slack] reconcileOrphans: kill tries for <row> (start sweep) were stopped: the version re-check decided that the server stops; row kept; the sweep makes no further call; its last outcome's class: <class>; no kill-failure alert is raised; <descriptions>` | A clean-up kill answered `ErrInvalidFlags`, the version re-check found a binary the server can't run with, and the server stops. The row is kept, its `orphan-cleanup` entry (its `<outcome>` showing `recheck=stop`) carries no *Kill failed* text, and no later instance is stopped. `<descriptions>` quotes agent-director's answers, an earlier try's surviving process included. This is the clean-up's only stop line: no `the server began shutting down — the sweep stops` line follows, only the summary. Nothing is posted to Slack. | See [Found while the server was running](#found-while-the-server-was-running). If `<descriptions>` names a surviving process, a human deals with it by pid, following "Operator actions". |
| `[slack] reconcileOrphans: the server began shutting down — the sweep stops: no further kill, status read, findMissing or get, and no further latch, record write or clear; what it did stands, and the rows it left unkilled count as kept` | The server began stopping while the clean-up ran (logged once, right before the summary, also when the `find-missing` run then failed or the stop came while personas' rows were read after it). It makes no further agent-director call and acts on no answer that comes in after it: no persona is held, no outage is raised and nothing is cleared. What it did stands, and every row is kept. Its summary line follows. | Nothing. For a stop by the version re-check, see [Found while the server was running](#found-while-the-server-was-running). |
| `[slack] reconcileOrphans: the <class> answer to the <call> for persona=<key> came after the sweep stopped — no outage is raised` | A clean-up kill (`<call>` `kill`) answered `ENVIRONMENT` or `CONFIG`, or the read between its tries (`<call>` `status read between kill tries`) answered `CONFIG`, after the clean-up had stopped, so the persona's tmux or config-file outage is not raised. | Nothing: the server is stopping. If the class repeats at the next start, it is raised then. |
| `[slack] reconcileOrphans: post-sweep get for persona=<key>: the get settled after its caller stopped — not acted on: no latch, clear or episode end` | The read of a persona's row after the `find-missing` run came back once the server had begun stopping, so nothing was done with it: the persona is not held and nothing is cleared. The reads' line shows `persona=<key> not acted on (its caller stopped)`. | Nothing. |
| `[slack] reconcileOrphans: raising the outage for persona=<key> failed: <error>` | An internal error raising a persona's tmux or config-file outage after a clean-up kill answered `ENVIRONMENT` or `CONFIG`; the row is kept and recorded all the same. | Report it as a bug. |
| `[slack] reconcileOrphans: findMissing sweep for the rows the start sweep killed — count=<n> ids=[…] unverified=<n> unverified_ids=[…]` | The `find-missing` run after the kills, over every instance the start tried to stop. | Nothing. |
| `[slack] reconcileOrphans: after the findMissing sweep for the rows the start sweep killed — no post-sweep get is made: its caller stopped` | The server began stopping during that run, so no persona's row is read after it. | Nothing. |
| `[slack] reconcileOrphans: findMissing after the kills of <n> row(s): missing=<n> [<ids>] still-live=<n> [<ids>] not-judged=<n> [<ids>] — a row that still reads live is killed again by the next start's sweep when it sweeps it; a not-judged row was pending and not judged by this run (retry later)` | Which stopped instances agent-director now reads as gone (`missing`), which still read running (`still-live`, stopped again by the next start), and which were still starting (`pending`) and not judged this time (`not-judged`, no fault: looked at again at the next start). | Nothing, unless the same rows stay `still-live` start after start: then check them with `agent-director get --instance-id <id>` and follow the "Operator actions" section of agent-director's README. |
| `[slack] reconcileOrphans: findMissing after the kills of <n> row(s) failed — each reads as it did, and a live one is killed again by the next start's sweep when it sweeps it` | The `find-missing` run failed (its own failure line comes first). The start goes on. | Nothing, unless it repeats: then check that agent-director answers (`agent-director version`). |
| `[slack] old-life hold: ended on "<real path>" for oldKey=<key> (instanceId="<id>"): <reason>[ (<read>)]; waiting personas: <keys\|none>` | The server stopped tracking an instance because agent-director reads it finished: the `find-missing` run listed it (`a find-missing run listed the old row in its ids`, read `reconcileOrphans: findMissing sweep`), or a read of its row found it `ended` or `missing` (`reconcileOrphans: start sweep list` for the start's listing, `reconcileOrphans: status read between kill tries` for a read between a kill's tries). A kill alone never ends it, whatever it answered, so an instance the kill stopped stays tracked until such a read. | Nothing. |
| `[slack] old-life hold: began again on "<real path>" for oldKey=<key> (instanceId="<id>"): <cause> — one hold is kept, on its held directory` | The server was already tracking this instance. It keeps one record of it, still in the directory it already had (the one the line names), with the new cause; a directory the persona declares does not move it, because the old row's real directory wins. Only a later read of the row showing another directory moves it. | Nothing. |
| `[slack] old-life hold: an end observer failed for instanceId="<id>": <error>`, `[slack] reconcileOrphans: beginning the old-life hold of instanceId=<id> failed: <error>`, `[slack] reload: beginning the old-life hold of <id> failed: <error>`, `[slack] old-life hold: noting the read of instanceId=<id> failed: <error>`, `[slack] old-life hold: ending the hold of persona=<key> for its new life failed: <error>`, `[slack] old-life hold: marking instanceId=<id> kill-failed failed: <error>` | An internal error tracking an old instance. The start, change or read went on. | Report it as a bug, with the lines around it. |
| `[slack] reconcileOrphans: summary — listed=<n> killed=<n> kept=<n> (kill-failed=<n>) recorded-as-retired=<n> left-unkilled-for-latch=<n>` | The clean-up's last line. `listed`: every instance it read. `killed`: instances it stopped. `kept`: instances left running or finished as they were (finished ones, ones the persona keeps, ones whose directory check waits for the persona's launch, kills that didn't succeed, and any left after a stop), `kill-failed` of them the kills that didn't succeed. `recorded-as-retired`: keys of personas no longer configured that it recorded as retired (see [Added again or renamed back](#added-again-or-renamed-back)). `left-unkilled-for-latch`: instances of held personas. | Nothing. With `kill-failed` above 0, read the `orphan-cleanup` entries. |

---

## An old instance the server is ending

An old instance may still run in a persona's working directory: a removed
or renamed persona's, the earlier instance of a persona changed
destructively, or one whose kill at a start did not succeed. The server
tracks it until agent-director reads it finished (`old-life hold:` lines,
see [A server start's clean-up of old instances](#a-server-starts-clean-up-of-old-instances)).
To end it, the server makes the same checked kills and `find-missing`
checks it uses when it replaces a persona's instance, on the old instance
only, and launches nothing in its place. These are its `old-life-wait` lines.
A persona waits on such an instance when its working directory is the one
tracked, or when the old instance is its own earlier one.

**What the server does.**

- Everything is reported under the old instance's name, `persona=<old key>`,
  or `instanceId=<id>` for an instance from before personas or under another
  instance id. Nothing about the old instance is posted to Slack: its
  entries and lines are in the logs only. A session conflict or an unusable
  session name met here holds nobody. There are two exceptions, both a
  waiting persona's own notice:
  - *tmux unavailable* and *agent-director refuses its config file*, which
    the server posts for each waiting persona when it meets them here;
  - when the old instance is a configured persona's own earlier one, a read
    of its row can hold that persona, with its *Held:* post, as any read of
    a persona's own row can.
- A kill whose tries end in a success with nothing ended (`kill_sent=false`)
  or that answers a session conflict ends nothing by itself: only
  agent-director reading the old instance finished ends the tracking.
- When a round ends with the old instance still tracked, each persona that
  waits on it, is not held and is up gets its retries (`armed (held-for-old-life)`), never counted
  toward the restart limit. A waiting persona that is held for a human, held
  because agent-director rejected its launch flags, or not up gets none, with
  one line saying which, and is not retried when the old instance ends. The old instance's own name never gets retries
  and is never launched.
- `tmux isn't available` or `agent-director refuses its config file` met
  here raises that notice for each persona waiting on the old instance. Each
  later call here that agent-director answers clears the *agent-director
  refuses its config file* notice for them. The *tmux unavailable* notice is
  not cleared here, because clearing it would stop the retries the waiting
  persona is held on; it clears through the persona's own calls once the
  old instance is no longer tracked.
- When the old instance is a configured persona's own earlier one and that
  persona is held, the server makes no kill and no call on it. If a read
  between kill tries holds that persona, the round ends there: the old
  instance stays tracked, the waiting personas get their retries, the
  round's entries are kept, and when the kill had failed it counts as a
  failed kill (`the hold is marked kill-failed`). If that persona is held
  between the kill's tries any other way, the tries stop: one line naming
  `its old-life wait was stopped: the persona whose own row it is latched`,
  and no `persona-kill-failed` entry (the persona's *Held:* notice is what
  to follow).
- When a server start's clean-up lists the old instance `pending` (still
  starting), the first round starts from that reading: while
  *agent-director refuses its config file* is raised, it makes no kill and
  no call, and the round ends `a CONFIG answer, or no kill of a row last
  read pending while agent-director refuses its config file`, the waiting
  personas getting their retries.
- Otherwise the kill keeps its tries until the server stops: a waiting
  persona being held (on another instance) or not being up never stops it.
  When agent-director reads the old instance finished while the kill is
  still being tried, the tries end as a success, and no further kill is
  made, even if the server has started tracking the same instance again
  meanwhile.
- The *Kill failed* text names the old instance's tmux session as
  agent-director last read it, else as a server start's clean-up listed it,
  else `slack_bot_<key>` for a persona's own earlier instance, else
  `"unknown"`.
- An error the server can't classify is reported once per tracked old
  instance, as for a persona: nothing for the first round that meets it, one
  `persona-unclassified-error` entry from the first round that still meets
  it past the alert threshold, and none after, until the old instance is no
  longer tracked.
- While one of these steps runs, a retry of a waiting persona makes no
  agent-director call (`old-life-wait-in-flight`), the health check makes no
  attempt for it. Messages queued for it are kept. Its *Messages waiting*
  state is `waiting on an old life`, or
  `held after a failed kill` once the old instance's kill has failed (the
  *Kill failed* text in its `persona-kill-failed` entry, or its teardown's or
  a start's clean-up's), until agent-director reads the old instance finished.
  The notice is posted only while the persona is up, and a higher-priority
  hold can name a different state; see [Messages waiting](#messages-waiting).

**Read-only checks.** Its lines, its entries and the old instance's row:

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
grep -h -E 'old-life-wait|old-life hold: |\(old-life form\)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
grep -h -E '\(old-life wait\)|raised during its old-life wait|\[persona-unclassified-error\] (persona|instanceId)=' "$STATE/startup-errors.log"
agent-director get --instance-id <id>
```

The steps' own lines are the replacement's, `[slack] live-row-sequence:
<ref>: …`, its start line reading `no launch (old-life form)` and
`alert context old-life wait` (see
[Other lines you may see](#other-lines-you-may-see)); the kill's tries are
headed `[slack] old-life-wait for <ref>` (see
[A kill that is tried again](#a-kill-that-is-tried-again)).

| Line | Meaning | What to do |
|---|---|---|
| `[slack] old-life-wait: <ref> (instanceId=<id>): ended — <what ended it>; <the hold goes on\|the hold is over\|nothing more>[; the hold is marked kill-failed]; waiting personas armed (held-for-old-life): <keys\|none>` | One round of the steps ended. `<what ended it>`: `the old row is finished` or `its hold ended while it ran (a success, as a finished read is)` (the old instance is gone; `the hold is over`); `stopped (a shutdown, or the teardown of the last persona waiting on its hold)` (`nothing more`); `the row's own persona is latched (a read of the row latched it, or it was latched already)` (the persona is held, see its *Held:* notice; `the hold is marked kill-failed` follows when its kill had failed); `the old key's kill failed (the ordinary kill-failure alert)` or `the old row stayed live after runs that judged it (the ordinary kill-failure alert)` (with `the hold is marked kill-failed`: a `persona-kill-failed` entry carries the *Kill failed* text); `a CONFLICT or an unusable recorded name was met; nothing latches`; `a run did not judge the pending old row; no alert` (it was still starting); `an UNAVAILABLE answer`, `an ENVIRONMENT answer (tmux-unavailable is raised for the waiting personas)`, `a CONFIG answer, or no kill of a row last read pending while agent-director refuses its config file` or `an UNCLASSIFIED answer`; `a get or a run failed` (a read or run failed for a reason other than those four answers, which name the failed call's answer instead) or `a dependency failed`. `<keys>`: the waiting personas whose retries were started. | Nothing while the hold goes on and agent-director answers. After `the hold is marked kill-failed`, see the `persona-kill-failed` entry below. `a dependency failed`: report it as a bug, with the lines around it. |
| `[slack] old-life-wait for <ref>: kill tries for <id> end <before try <n>\|after try <n>>: the old-life hold ended (another call read the old row finished) — the tries end as a success with no further kill or status read` | Another read found the old instance finished while its kill was being tried: no further kill, and no *Kill failed* text. A *Process outlived kill* entry follows when an earlier try named a surviving process. | Nothing, unless that entry is there. |
| `[slack] <site>: <persona> waits on the old-life wait running on its own row — its retry timer is armed (held-for-old-life) (sequence-waiting)` | A launch of the persona was asked for while the server is ending its own earlier instance: nothing was launched, its retries were started and, if it is still configured, it is retried once that instance ends (see [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance)). `… its retry timer could not be armed …` when they could not be; `… its retry timer is not armed: the step skips this persona, as the line before says …` when the persona is held, latched, not up or no longer configured (the line before it says which; nothing failed). | Nothing. |
| `[slack] old-life-wait: persona=<key>: not in the applied configuration — no retry timer armed` | The persona is no longer configured, so it gets no retries. | Nothing. |
| `[slack] old-life-wait: <get\|status read between kill tries> for <ref>: <error> — UNUSABLE NAME met in the old-life wait: routed to the server log; nothing latches` | agent-director could not use the recorded session name of the persona's own earlier instance. Nobody is held; a `persona-teardown-notice` entry follows. | As for that entry. |
| `[slack] old-life-wait: instanceId=<id>: no old-life hold is on it — no wait started`, `[slack] old-life-wait: instanceId=<id>: no sequence registry or wait bindings are installed — no wait started` | Nothing was started: the instance is no longer tracked, or the server was not set up yet. | Nothing; the second after startup: report it as a bug. |
| `[slack] old-life-wait: <ref>: raising the kill-failure alert failed: <error>`, `[slack] old-life-wait: raising the outage for persona=<key> failed: <error>`, `[slack] old-life-wait: persona=<key>: arming the retry timer failed: <error>`, `[slack] old-life-wait: the waiting personas of instanceId=<id> could not be read: <error> — none`, `[slack] old-life-wait: the end of the wait on instanceId=<id> could not be handled: <error>`, `[slack] old-life hold: stopping the wait on instanceId=<id> failed: <error>`, `[slack] old-life-wait: <ref>: the old-life wait never launches its old key — no launch` | An internal error. | Report it as a bug, with the lines around it. |
| `[slack] old-life-wait: <ref>: the kill-failure alert's <version> version is not raised — no kill-failure alerts are installed; …`, `[slack] old-life-wait: <ref>: no unclassified-error episodes are installed — the UNCLASSIFIED answer is not reported` | Seen only in tests and development runs. | Nothing. |

Its `startup-errors.log` entries (none is posted):

| Entry | Meaning | What to do |
|---|---|---|
| `[persona-kill-failed] <ref> (old-life wait): <text>` | The *Kill failed* text, with its log-only last sentence: agent-director could not end the old instance after its tries, or it still read running after `find-missing` checks that judged it. | A human checks the instance, following the "Operator actions" section of agent-director's README. |
| `[persona-kill-failed] <ref> (old-life wait): the kill-failure ordinary alert not raised — its tries were stopped (its old-life wait was stopped: the server is shutting down)…` (or `… (its old-life wait was stopped: the last persona waiting on its hold was torn down)…`) | The server stopped, or the last persona waiting on the old instance was removed or changed, while the old instance's kill was being tried; no *Kill failed* text. A stop by the latch of the persona whose own earlier instance it is writes no entry, only its server-log line (`… (its old-life wait was stopped: the persona whose own row it is latched)…`). `(its old-life wait was stopped)` with no cause after it is a stop the server has no name for: report it, with the lines around it. Its `descriptions` quote agent-director's answers, a surviving process included. | Nothing: the next start's clean-up picks the instance up again. If a surviving process is named, a human deals with it by pid, following "Operator actions". |
| `[persona-kill-survivor] <ref> (old-life wait): <text>` | The *Process outlived kill* text: the old instance ended, but an earlier try named a process of its session that outlived the kill. | A human deals with the process by pid, following "Operator actions". |
| `[persona-teardown-notice] <ref>, raised during its old-life wait: agent-director kill of <id> refused at a try: <outcome>` (or `… at a status read between its tries: …`, or `agent-director <get\|find-missing> for <id> refused: class=<CLASS> …`) | A session conflict or an unusable session name met while ending the old instance. Nobody is held. | If it repeats, check the instance with `agent-director get --instance-id <id>` and follow "Operator actions". |
| `[persona-unclassified-error] <ref>: <text>` | The *Unclassified agent-director error* text for an error met while ending the old instance, still met past the alert threshold; at most one while the instance is tracked. | See **agent-director returns an error the server can't classify** under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] persona-episodes: instanceId=<id> unclassified-error alert written to the server log and startup-errors.log (persona-unclassified-error) — the row is an old life the server is ending; <…>` | Logged right after that entry: the error was met while ending old instance `<id>`, so it is written, never posted, even when `<id>` is a configured persona's own earlier instance. The same episode's other lines start `[slack] persona-episodes: instanceId=<id> unclassified-error` too. | As for the entry above. |

### A persona waiting on an old instance

While an old instance may still run in a directory, the server brings no
persona up there, admits no Claude session from there and types nothing into
the old instance, so two workers never share one directory. A persona whose working directory it is waits: a renamed
persona's new name, a persona added in a removed persona's directory, or one
in the directory of an instance a start's clean-up could not stop. Its Slack
connection stays up; it is not launched and posts nothing about the wait.
Each launch or restart of it makes no agent-director call, starts the steps
above on the old instance if they aren't running, and starts its retries
(`armed (held-for-old-life)`), never counted toward the restart limit. A
persona already running when its directory became tracked is left running:
it is not reconnected, killed or relaunched until the old instance ends; a
still-starting instance of its own gets no check with agent-director and no
*Session not starting* notice meanwhile. It
comes up by itself once the server reads the old row ended or missing (after
a human acts, at its next retry); a renamed persona's new name then starts a
new conversation.

A persona whose own earlier instance is the old one (a start's clean-up
could not stop it) waits on it too: a launch refused while the server is
ending that instance, or a reconnect that would have typed into it, records
the persona as waiting. When the old instance ends, the other waiting
personas are retried at once, and this one as soon as the server has
stopped ending its instance, unless it was removed, held or stopped being
up meanwhile. If it
is removed while it is the last persona waiting, the server stops ending
the old instance.

A destructively changed persona whose own earlier instance is the old one is
not held back this way: its own replacement of the old instance ends it
first (see **Destructively modified persona** under
[A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change)).
A held persona (see its *Held:* entry, or its *Cannot launch* notice for
rejected launch flags) is not retried while it is held, and gets no retries
from the old instance's steps. Neither does a persona that is not up (its
Slack connection, credentials or working directory is not ready): its own
bring-up brings it up, and a restart of it ends before the old-instance
check, so it logs no `Skipping restart … held for an old life` line.

Messages queued for a waiting persona are kept. Its *Messages waiting*
state is `waiting on an old life`, or `held after a failed kill` once the old
instance's kill failed, unless a higher-priority hold applies. The notice is
posted only while the persona is up (see [Messages waiting](#messages-waiting)).
The message-triggered recovery decision posts no notice; any restart it
schedules does nothing while the persona waits. The persona comes up only once
the old instance has ended.

**Read-only checks.** Its lines, then the old instance's row (see
[Listing instances](#listing-instances)):

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
grep -h -E 'held for an old life|old-life hold: |old-life-wait|retrying now( \(pending-only\))? \(old-life-hold-ended\)' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
agent-director get --instance-id <id>
```

| Line | Meaning | What to do |
|---|---|---|
| `[slack] <site>: not launching <ref> — its working directory "<path>" is held for an old life that may still be running (instanceId="<id>": wait <what>[, …]); waiting on it, its retry timer is armed (held-for-old-life); no agent-director call (sequence-waiting)` | A launch of the persona (`<site>` `spawnForPersona`, `launchForLiveRowSequence` for a replacement's last step, `runRestartWork` for a restart, or `latch-recheck` for the check of a persona held by a conflict) was held back because the old instance `<id>` may still run in its directory. `<what>` is `started` (the steps above began on it), `running` or `already-running` (they were already running), or `closed`, `not-held` or `not-installed` (none started: the server is stopping, the instance stopped being tracked, or it wasn't set up yet). Its retries were started; `… its retry timer could not be armed …` when they weren't, `… its retry timer is not armed: the step skips this persona, as the line before says …` when the persona is held, latched, not up or no longer configured (the line before it says which; nothing failed), and `… its retry timer is not armed: it is latched, and its latch re-check retries it …` at `latch-recheck`, where the hold's own check tries again instead. At a start it is counted under `waiting on a live-row sequence`. | Nothing while the old instance's lines show it being ended. If its kill keeps failing (a `persona-kill-failed` entry above), a human follows the "Operator actions" section of agent-director's README for `<id>`; the persona then comes up with no restart. |
| `[slack] Skipping restart for persona=<key> — its working directory is held for an old life that may still be running; no agent-director call, nothing recorded (sequence-waiting)`, `[slack] Restart for persona=<key> goes no further <where> — its working directory is held for an old life that may still be running; nothing more is called for it, nothing recorded (sequence-waiting)` | A restart of the persona (a health check's, a retry's, or one accepted-message recovery started) did nothing: nothing was read, reconnected, killed or launched, and nothing counted. A running persona's worker is left as it is. With `(the old-life hook failed: <error> — taken as held)`, the server could not tell and held it to be safe. A restart while the server is stopping, or for a persona that is not up, ends before this check, so neither logs it. | Nothing. The `taken as held` form: report it as a bug. |
| `[slack] unavailable-retry: persona=<key> retry <n>: old-life-wait-in-flight — re-armed, next retry in <s> s` | A retry found the persona still waiting while the steps above ran; it retries later. | Nothing. |
| `[slack] reconnectMcp: <ref> — its own row instanceId="<id>" is held for an old life that may still be running: no send-keys; transient, nothing typed; its retry timer is armed (held-for-old-life)` (or `… its retry timer could not be armed …`, or `… its retry timer is not armed: the step skips this persona, as the line before says …` when the persona is held, latched, not up or no longer configured, the line before saying which) | A reconnect of the persona would have typed into its own earlier instance, which is the tracked old instance, so nothing was typed. If it is still configured, it waits on that instance and is retried once it ends. | Nothing. |
| `[slack] reconnectSession: persona=<key> is <state> and its own row is held for an old life — not typing /mcp reconnect into it; the live-row sequence replaces it (start answered <answer>); deferring` | The persona's own instance is a tracked old instance a start's clean-up could not stop (it ran in another directory), so a restart replaces it instead of reconnecting it. `already-running` means the steps above are running on it; the persona waits for them. | Nothing. |
| `[slack] old-life hold: ended for instanceId="<id>" — retrying its waiting personas at once: <keys\|none>[; once the stopped wait on its own row has settled: <keys>][; not retried: <key> (<why>)[, …]]` | The old instance ended; each waiting persona still configured, not held and up is retried at once (`not applied`: removed meanwhile; `latched`: held for a human; `held on ErrInvalidFlags`: held until its launch flags are fixed; `not up`: its Slack connection or bring-up is not up, and its bring-up brings it up; `its retry failed: <error>`: report it as a bug). A `retrying now (old-life-hold-ended)` line follows for each, then its launch. `once the stopped wait on its own row has settled` names a persona whose own earlier instance was the old one: it is retried once the server has stopped ending that instance (the next line). | Nothing. |
| `[slack] old-life hold: the stopped wait on instanceId="<id>" has settled — persona=<key> retried at once`, `[slack] old-life hold: the stopped wait on instanceId="<id>" has settled — persona=<key> not retried (<why>)` | The server has stopped ending the persona's own earlier instance, and the persona is retried (a `retrying now (old-life-hold-ended)` line follows), or not: `not applied` (removed meanwhile), `latched` (held for a human), `held on ErrInvalidFlags` or `not up`, as in the line above. | Nothing; for `latched`, follow its *Held:* notice; for `held on ErrInvalidFlags`, its *Cannot launch* notice; for `not up`, see [Persona diagnostic classes](#persona-diagnostic-classes). |
| `[slack] old-life-wait: persona=<key> torn down — forgotten as waiting on instanceId="<id>"; <what>` | A waiting persona was removed or changed. `the wait is stopped: no other persona waits on the hold` means the server stopped ending the old instance; the next persona that waits on it, or the next start, starts again. `the wait goes on: <keys> still wait on the hold` means it keeps going for them. | Nothing. |
| `[slack] old-life-wait: persona=<key>: latched — no retry timer armed` | A waiting persona is held for a human, so it gets no retries. | Follow its *Held:* notice. |
| `[slack] old-life-wait: persona=<key>: held on ErrInvalidFlags — no retry timer armed` | A waiting persona is held because agent-director rejected its launch flags, so it gets no retries, and it is not retried when the old instance ends. | Follow its *Cannot launch* notice. |
| `[slack] old-life-wait: persona=<key>: not up — no retry timer armed; its bring-up owns it` | A waiting persona is not up (its Slack connection, credentials or working directory is not ready), so the old-instance steps arm no retries for it, and it is not retried when the old instance ends; its own bring-up retries bring it up. | Follow its bring-up lines (see [Persona diagnostic classes](#persona-diagnostic-classes)). |
| `[slack] old-life hold: retrying the waiting personas of instanceId=<id> failed: <error>`, `[slack] old-life hold: retrying persona=<key> after the wait on instanceId=<id> settled failed: <error>`, `[slack] old-life-wait: persona=<key>: forgetting its old-life waits failed: <error>` | An internal error. | Report it as a bug, with the lines around it. |

---

## Other lines you may see

The Agent and Bot MCP URL fresh-start lines below are `server.log`
diagnostics, with no new Slack notice or `startup-errors.log` class. Each
appears once for the launch decision, before its normal replacement lines;
a reason first found at the final launch of a live-row sequence is logged
there, without repeating an earlier starter line. A held persona's check
that finds a live row and makes no launch call emits no fresh-start line.

Confirmation alone does not stop or launch a Bot. A finished row is replaced
on the same instance id; an eligible live replacement follows the checked
sequence described below. Queued work and its order are retained for ordinary
delivery, but a successful replacement does not prove delivery. See
[Reload's timing](../../docs/reload.md#when-next-launch-and-server-wide-changes-take-effect).

| Line | Meaning |
|---|---|
| `[slack] teardownBots: no spawn row for persona "<name>" (key=<key>) — skipping`, `[slack] teardownBots: persona "<name>" (key=<key>) already terminal (state=<state>) — skipping` | `stop --stop-bots` or `clean_restart` found no instance for the persona, or a finished one: it counts as stopped. On the terminal for `stop --stop-bots`, in `clean_restart.log` for `clean_restart`. Nothing. |
| `[slack] teardownBots: pause failed for persona "<name>" (key=<key>) — escalating to kill: <description>` | The pause was refused for a reason that leads on to the force-kill (the session already gone, the bot still launching, a pause timeout, agent-director not answering after 3 tries, or an answer the teardown gives no other meaning). Nothing: the force-kill's lines follow. |
| `[slack] teardownBots: persona "<name>" (key=<key>) exited cleanly in <ms>ms`, `[slack] teardownBots: persona "<name>" (key=<key>) force-killed after <ms>ms` | The persona was stopped, after its pause or by the force-kill (after a refused pause, or at `exit_timeout`; `clean_restart <bot>…` never force-kills after a successful pause). Nothing. |
| `[slack] teardownBots: kill failed for persona "<name>" (key=<key>): <description>` | The force-kill did not stop the persona; its `could not stop persona` line follows once every persona has finished. See [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona). |
| `[slack] <command>: could not append a line to server.log: <error>` | `stop --stop-bots` or `clean_restart` could not append one of its report lines to `server.log` (for example, the state directory isn't writable). For `stop --stop-bots` the line is on the terminal; for `clean_restart` it is in `clean_restart.log` only. The print, `startup-errors.log` and the exit status are unchanged. Check the state directory's permissions and free space. |
| `[slack] clean_restart: agent-director answer check: list try <n> of 3 failed: <CLASS>: <description>` (`clean_restart.log`) | `clean_restart --server` could not stop a persona and is checking that agent-director answers before it starts the server again; this try failed. After 3 failed tries the server is not started and `clean-restart-not-restarted` is recorded. See [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona). |
| `[slack] clean_restart: agent-director answers — starting server after the failed teardown` (`clean_restart.log`) | The check answered, so `clean_restart --server` starts the server even though a persona could not be stopped. Read `server.log` for the new start. |
| `[slack] clean_restart: restarting the named bots; the server keeps running and relaunches them` (`clean_restart.log`) | `clean_restart <bot>…` passed its checks and precheck and is stopping the named bots. Nothing. See [`clean_restart <bot>…`: the named bots](#clean_restart-bot-the-named-bots). |
| `[slack] teardownBots: persona "<name>" (key=<key>) reads live <ms>ms after a successful pause, which ended its old life — this is its next life; it is left running` (`clean_restart.log`) | `clean_restart <bot>…`: the pause ended the bot, and the running server has already relaunched it. The bot counts as stopped and is not killed. Nothing. |
| `[slack] teardownBots: persona "<name>" (key=<key>) reads a new launch start <ms>ms after the pause — its old life ended; its next life is left running` | A poll after the pause shows a launch other than the one before it: the old life ended and a new one was launched. The persona counts as stopped and is not killed. On the terminal for `stop --stop-bots`, in `clean_restart.log` for `clean_restart`. Nothing. |
| `[slack] teardownBots: persona "<name>" (key=<key>) reads a new launch start between kill tries — its old life ended; no further kill: its next life is left running` | Between force-kill tries, the persona's row shows a new launch: the old life ended, so no further kill is made. It follows the kill tries' own stop line ("the caller's keep-going check answered false…"). On the terminal for `stop --stop-bots`, in `clean_restart.log` for `clean_restart`. Nothing. |
| `[slack] clean_restart: done` (`clean_restart.log`) | The run finished: for `--server`, the server started; for `<bot>…`, every named bot was seen live again. Nothing. |
| `[slack] server.port: could not write <path>; clear-latch cannot reach this server until it restarts: <error>` | At start the server could not record its PID and port in `server.port` beside its PID file (for example, the state directory isn't writable or is full). The server runs normally, but a hold cannot be cleared by hand on it until it restarts. Check the state directory's permissions and free space; the record is written again at the next start. |
| `[<time>] [startup-errors] WARNING: could not write to <path>: <error>` (terminal) | The command could not record one of its entries in `startup-errors.log` at `<path>`. The print, `server.log` and the exit status are unchanged. Check the state directory's permissions and free space. |
| `[slack] cron-log: prune failed identity=<identity> outcome=<outcome> — the line is written, the log is not pruned: <description>` | With `cron_log_max_bytes` set, the server drops the cron log's oldest whole lines after each line that takes it past that many bytes. The newest line is always kept and nothing is rotated, so old lines missing from the cron log are expected. This line means one such prune failed. The cron-log line it names (`<identity>` is its schedule or `-`, `<outcome>` its outcome class or line kind) is in the log and nothing was lost, but the log stays over the cap until a later line prunes it. A prune writes a temporary file in the cron log's directory (the symlink target's, when `cron_log_path` is a symlink) and renames it over the log: check that directory's free space and that the server's user can create files in it. A changed `cron_log_max_bytes` takes effect at the next server start. |
| `[slack] persona "<name>" (key=<key>): up after its bring-up retry (directory\|Slack) — launching` | A retrying persona came up and is launched from its retry. Normal recovery. |
| `[slack] spawnForPersona: "<name>" (key=<key>) row cwd=<dir> differs from working_directory=<dir> (state=<state>) — replacing the row by a reuse spawn of the same id; nothing is deleted` | At a start or relaunch the persona's agent-director row was in another directory than its `working_directory`, so it can't be kept: the persona starts a new conversation on the same instance id, with earlier history and records still inspectable. The reuse success line below distinguishes a same-Agent life from an Agent switch. The `replacing the row of` line below follows. Nothing. |
| `[slack] spawnForPersona: resume_enabled=false for "<name>" (key=<key>) — not resuming; replacing its row by a reuse spawn of the same id` | `resume_enabled` is `false`, so the persona starts a new conversation on the same instance id instead of resuming. Earlier history and records stay inspectable; the reuse success line below describes the Agent reading. The `replacing the row of` line below follows. Nothing. |
| `[slack] spawnForPersona: "<name>" (key=<key>) config_dir label <missing\|changed> (<label absent\|was=<old>>, now=<new> for claude_config_dir=<dir>) — not resuming; replacing its row by a reuse spawn of the same id` | The row was launched with another `claude_config_dir` (or records none), and a resume would keep that old directory, so the persona starts a new conversation on the same instance. The old conversation stays in the old directory, with prior sessions retained in the same AD life; nothing is deleted. `<dir>` is `<default>` when none is set. The `replacing the row of` line below follows. Nothing, if the config directory change was meant. |
| `[slack] spawnForPersona: <ref> <keys> <differs\|differ> from what its conversation started with — not resuming; a fresh conversation starts and the old one is kept` | The persona starts a new conversation on the same instance because its `model` or `effort` differs from what its conversation started with; the old one is kept and nothing is deleted. `<ref>` is `"<name>" (key=<key>)`; `<keys>` is `model`, `effort` or `model and effort`, with `differs` for one key and `differ` for two. Keys only, never the value. Cause: a confirmed addition, removal or change (another spelling included), or a conversation started by an earlier release for a persona that sets either key; then the line names the keys it sets. Logged once each time a launch decides to start fresh for this reason, before the replacement's own lines (`replacing the row of` at the ladder); a retry or collision re-run logs it again. A successful fresh launch counts as `fresh-spawned` in the start summary, with no `startup-errors.log` entry, notice or Slack post. No such line for an empty session or any earlier reason to start fresh (a working-directory or config-directory mismatch, `resume_enabled` false, a retired key, the one fresh start after an upgrade, an Agent switch, or 2 resumes in a row that ended before the session started). Fix: nothing if meant; otherwise set the values back, confirm and relaunch. Once the fresh conversation has started, reverting also starts a new one; it does not restore the old conversation. |
| `[slack] spawnForPersona: "<name>" (key=<key>) agent changed from "<oldAgent>" to "<newAgent>" — not resuming; a fresh conversation starts and the earlier conversation is not resumed, even after switching back` | The row names a different Agent from the persona's confirmed selection. This applies in either switch direction at the next launch: a new conversation and life begin, while earlier history and records remain inspectable. `<oldAgent>` and `<newAgent>` are validated supported names. The replacement reason is `its agent differs from the persona's configured agent`. Nothing if intended; otherwise review the confirmed `agent`. Switching back cannot restore the earlier conversation. |
| `[slack] spawnForPersona: "<name>" (key=<key>) agent changed from an unsupported agent to "<newAgent>" — not resuming; a fresh conversation starts and the earlier conversation is not resumed, even after switching back` | A present row identifies another Agent that this release does not support. It is replaced on the configured supported Agent, with the same reason and history outcome as the switch above; the unsupported name is never printed. Review the confirmed `agent` and check the row with agent-director if unexpected. This is distinct from a missing row or a persona refused by configuration. |
| `[slack] spawnForPersona: "<name>" (key=<key>) its row's agent could not be read — not resuming or replacing it; the Bot waits for a reading that names its agent` | A present row has no Agent, an empty Agent or a value of the wrong type. This launch is deferred: the Bot stays down and its conversation is kept until a reading names its Agent. The line appears once per launch attempt, with no Slack notice, and never prints the unreadable value. Check `agent-director get --instance-id cscb_<key>` and report a defect: agent-director always records an Agent. Never repair its row/store by hand or delete history. A missing row or a refused persona has different handling. |
| `[slack] spawnForPersona: "<name>" (key=<key>) Bot MCP URL differs from what its conversation started with — not resuming; a fresh conversation starts and the old one is kept` | A matching Codex row has a missing or different Bot MCP URL label, including an older conversation without one. The replacement reason is `its Bot MCP URL label is missing or differs`; no URL or hash is printed. Matching Claude rows ignore absent or stray labels. The comparison uses the running endpoint: confirmed `port`/`bind` settings apply at the next server start, then the next launch compares that endpoint. Before that start the old endpoint still applies; an equal exact URL preserves the conversation subject to other settings and guards. Nothing if intended; otherwise review the confirmed server settings and [Reload's timing](../../docs/reload.md#when-next-launch-and-server-wide-changes-take-effect). An ordinary live reconnect is not an Agent-switch launch. |
| `[slack] pending-row: "<name>" (key=<key>)'s pending row is not covered (<reason>: <why>) — it goes through the live-row sequence, the conversation not kept (alert context recovery); no approver, nothing typed` | A row that is still starting (`pending`) is not the persona's current launch, so the server replaces it as an old instance, never typing into it: it ends it with a checked kill, then, while it still reads `pending`, waits until agent-director's grace period (`pending_grace_seconds`) has passed since that launch's start, confirms it has ended (one more checked kill if needed) and brings the persona up on a new conversation on the same instance (the `live-row-sequence:` lines below). `<reason>`: `cwd-mismatch` (`its cwd differs from the persona's working directory`: it was launched in another directory), `config-dir-mismatch` (`its config_dir label is missing or differs`: it was launched with another `claude_config_dir`, or records none) or `retired-key-old-life` (`its key is retired and no new life has begun yet, so the row is the old life`: see [Added again or renamed back](#added-again-or-renamed-back)). During a launch the `replacing the row of … a live row goes through the live-row sequence first …` line follows; after a restart's or a retry's check, the `pending-row: … live-row sequence start answered <answer>` line. Nothing. |
| `[slack] spawnForPersona: replacing the row of "<name>" (key=<key>) (<why>; last read <state>): a reuse spawn of the same id; nothing is deleted` | The row was finished (`<state>` `ended`, `missing` or `no-row`), so the persona is brought up on the same instance id at once (the `reuseSpawnForPersona:` lines follow). `<why>` is `tag_prompt marker missing`, `its cwd differs from the persona's working directory`, `resume_enabled is false`, `its agent differs from the persona's configured agent`, `its config_dir label is missing or differs`, `its model or effort differs from what its conversation started with` or `its Bot MCP URL label is missing or differs`. Nothing if intended; otherwise review the confirmed Agent and server settings. |
| `[slack] spawnForPersona: replacing the row of "<name>" (key=<key>) (<why>; last read <state>): a live row goes through the live-row sequence first, which ends in a reuse spawn of the same id; start answered <answer> — answering <sequence-waiting\|held>; no other call, nothing counted` | The row was still running (or starting, `pending`, or could not be read), so it is never launched over: the server began replacing the old instance step by step (the `live-row-sequence:` lines below, alert context `recovery`), ending in a new conversation on the same instance. `<why>` has the finished-replacement reasons above. For a persona whose key is retired (see [Added again or renamed back](#added-again-or-renamed-back)), the line reads `… the live-row sequence first (its key is retired), which ends …`, `<why>` starts `its key is retired and`, and it ends `)`. This launch makes no other call and counts nothing. `<answer>` is `started`, or `already-running`, `closed` (the server is stopping) or `not-installed`, each with its own line. `start answered held — answering held`: the persona is held because agent-director rejected its launch, so no replacement started (see [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice)). Nothing. A *Kill failed* notice can follow if the old instance can't be stopped (see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice)). |
| `[slack] spawnForPersona: the reuse spawn of "<name>" (key=<key>) collided with a live row — nothing launched; re-running get-then-act once` | Right after the reuse spawn's collision line (below): the instance id's row was live again, so nothing was launched; the launch reads the row once more and decides again. After a resume that found no conversation the line (and the one below) reads `the reuse spawn after its resume's no-transcript answer of "<name>" (key=<key>)`. Nothing. |
| `[slack] spawnForPersona: the reuse spawn of "<name>" (key=<key>) collided with a live row again, in the re-run of get-then-act — nothing launched; answering retrying, no spawn-failure notice, nothing counted; the retry timer is armed (cause=collision)` | It collided a second time. No notice and nothing counted; the persona's retries start (`[slack] unavailable-retry: persona=<key> armed (collision) — first retry in 30 s`, unless they were already waiting), and the next try reads the row again. `could not be armed` in place of `is armed` is seen only in tests and development runs. Nothing. |
| `[slack] spawnForPersona: the <call> of "<name>" (key=<key>) collided with a live row — nothing launched, no spawn-failure notice, nothing counted; re-running get-then-act once` | A spawn the launch made after finding no row (`<call>`: `retry-spawn`, or `fresh spawn after ErrSpawnNotFound on resume`) found the instance id's row live again, so nothing was launched; the launch reads the row once more and decides again. Nothing. |
| `[slack] spawnForPersona: the <call> of "<name>" (key=<key>) collided with a live row — nothing launched, no spawn-failure notice, nothing counted; this is the re-run of get-then-act it gave — answering retrying; the retry timer is armed (cause=collision)` | Such a spawn collided again in that second read's launch. No notice and nothing counted; the persona's retries start (`armed (collision)`), and the next try reads the row again. `could not be armed` in place of `is armed` is seen only in tests and development runs. Nothing. |
| `[slack] spawnForPersona: dead session for "<name>" (key=<key>) (state=<state>) — <evidence>[; the restart path carried in <evidence>]; the path <holds dead evidence or holds no dead evidence>; recovering via resume/fresh-spawn` | At a start or relaunch the persona's reconnect, or its wait for a `working` row, ended in a dead-session verdict (no session of its launch, a refused reconnect, no row, or a finished row), or a restart relaunch reached a finished row, and the persona is resumed or spawned fresh (a `find-missing` sweep runs first for a `waiting` or `working` row). `<evidence>` says what showed it, and whether that is proof the old instance is gone: `cause=tmux-gone: dead evidence (GONE-based)` (no session of the instance's launch) or `cause=prompt-row-ladder-gone: dead evidence (GONE-based)` (no screen under a prompt), against `cause=row-not-interactive`, `cause=row-absent` or `cause=row-read-finished`, each `: not dead evidence` (a refused reconnect, no row, a finished row), or `no cause carried: not dead evidence`. A restart relaunch adds what its health check escalated with. `the path holds no dead evidence: <what voided it>, which voids it` means the launch had proof of a gone session but has since read the row finished or gone (or the reconnect was refused as not interactive, for proof a restart carried in); the `dead evidence (…) is void` line below follows. Nothing is killed at this step either way. Nothing to do. |
| `[slack] spawnForPersona: "<name>" (key=<key>)'s dead evidence (<evidence>) is void for the rest of this attempt — <what voided it>; a later live reading of the row is a launch that evidence never saw, handled as on a path with no dead evidence` | The launch held proof that the persona's old session was gone (no session or screen found), then read the row finished or gone, or was told something that means the row's life has changed. That proof covered the session it was about, which has finished, so for the rest of this launch it counts for nothing: if the row then reads running, that is someone else's launch, and the server kills nothing of it (a lost race; the persona is tried again later). `<what voided it>` names it: `the collision get read the row <state>` or `… found no row (ErrSpawnNotFound)`, `the prompt-row ladder action's re-read after its find-missing run read the row <state>`, `the get of its own row after the path's find-missing run read the row <state>`, `the read behind its dead-session cause (cause=<cause>) …`, `the path's last read …`, `resume answered ErrSpawnNotFound: the row is gone`, `the reconnect's send-keys answered ErrSpawnNotInteractive (row-not-interactive): the row is finished, or pending under a launch the verdict never saw`, `the reuse spawn collided, and the re-run of get-then-act it gives carries no dead evidence`, or `the retired key's first launch is a reuse spawn that starts a new life, which the evidence never saw, so the get-then-act its collision enters carries no dead evidence`. One line per voided piece. Nothing to do. If a lost race follows and repeats, check for a `resume` or spawn of `cscb_<key>` made by a human or another orchestrator; the persona is judged afresh at each try. |
| `[slack] spawnForPersona: the joining call for "<name>" (key=<key>) carried an escalate-dead verdict (<evidence>) — dropped; it gets the launch in flight's result` | A restart relaunch found a launch of the persona already running (after `launch already in flight … joining it`): it takes that launch's result, and what its health check escalated with is not used. Nothing. |
| `[slack] spawnForPersona: attempting resume for "<name>" (key=<key>)`, then `[slack] spawnForPersona: resumed "<name>" (key=<key>)` | A launch resumes the persona's conversation, and the resume call succeeded; a `pre_trust` line follows. It counts as a success only once the persona's session reports in: a resume whose row ends first gets an `ended before reporting in` line, and 2 in a row are followed by a fresh launch (see [A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in)). When agent-director refuses the resume over a tmux session conflict, the persona is held instead: see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). Nothing. |
| `[slack] spawnForPersona: <error> on resume for "<name>" (key=<key>) — re-read: <re-read>; <evidence> — <outcome>` | agent-director said the instance can't be resumed (`ErrSpawnNotResumable`): its row was not finished when the resume ran. That alone never stops or replaces anything: the server read the row once more (`<re-read>`: `state=<state>`, `state=unreadable` when the state couldn't be read, `state=no-row`, `the read failed` or `the read latched the persona`). `<evidence>` is what the launch held about the old session, worded as in the `dead session for` line above. `<outcome>` says what followed: `the persona is latched: …` (follow the *Held:* entry the persona's notice names); `a launch in progress, not a failure: …` (the row is still starting, so nothing is counted or posted; the next line, `no action — state=pending` or a `not covered` line, says whether it is left alone or replaced); `the path holds dead evidence and the row is live: the live-row sequence, with the conversation kept (alert context recovery), ending in resume; start answered <answer> — …` (the session was proven gone but its row still reads one of the running states this server knows, other than `pending`, so the server ends the old instance step by step, then decides whether to resume under the current [next-launch settings](#next-launch-and-server-wide-settings); the `live-row-sequence:` lines follow); or `a lost race: nothing killed, deleted or launched; … the retry timer is armed (cause=spawn-not-resumable-lost-race)` (no proof the old session is gone, or proof a read of the row as finished or gone has voided (see the `dead evidence (…) is void` line), the row reads a state this server version doesn't know or couldn't read (whatever the proof), or the row finished or vanished meanwhile: nothing is stopped or launched, no notice is posted and nothing is counted; the persona's retries start, `armed (spawn-not-resumable-lost-race)`, and the next try reads the row again). Nothing; if the lost race repeats for a long time, see the persona's row (see [Listing instances](#listing-instances)). |
| `[slack] spawnForPersona: replacing the row of "<name>" (key=<key>) (<why>; last read <state>; <evidence>) — the path holds no dead evidence, so the row is read again first: re-read: <re-read> — <outcome>` | The persona's row had to be replaced (`<why>`: `tag_prompt marker missing`, `its cwd differs from the persona's working directory`, `resume_enabled is false`, `its agent differs from the persona's configured agent`, `its config_dir label is missing or differs`, `its model or effort differs from what its conversation started with` or `its Bot MCP URL label is missing or differs`) and was last read running, but nothing proved its old session gone (for example, agent-director refused the reconnect), so the server read the row again instead of acting on that read. `<outcome>`: `the row is finished: …` (a new conversation on the same instance follows, with the `replacing the row of` line above); `a launch in progress: …` (the row is still starting; the next line says whether it is left alone or replaced); `a lost race: …` (the row still runs, or reads a state this server version doesn't know or couldn't read: nothing is stopped or launched, and the persona's retries start, `armed (spawn-not-resumable-lost-race)`); `the read was refused: …` (agent-director didn't answer; the persona's retries start); `the persona is latched: …` (follow the *Held:* entry). Nothing. |
| `[slack] spawnForPersona: ErrSpawnNotFound on resume for "<name>" (key=<key>) — fresh-spawn: one plain spawn of the same id, which makes agent-director's pre-spawn scan; no spawn-failure notice for the ErrSpawnNotFound`, then `[slack] spawnForPersona: fresh-spawned (after ErrSpawnNotFound on resume) for "<name>" (key=<key>)` | agent-director had no row for the persona when it was resumed (it was removed or expired meanwhile), so the persona is launched fresh on the same instance id. No notice is posted for the missing row. If that launch meets a tmux session conflict, the persona is held: see [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). Nothing. The live-row sequence's resume logs the same line with `[slack] live-row-sequence:` in place of `[slack] spawnForPersona:`. |
| `[slack] pending-row: "<name>" (key=<key>)'s live-row sequence start answered <answer>; no other call, nothing counted` | After a restart's or a retry's check found an old instance still starting (the `is not covered` line above), the server began replacing it (`started`), or it was already being replaced (`already-running`); `held`, `closed` (the server is stopping) and `not-installed` start nothing. Nothing counts toward the restart limit. Nothing. |
| `[slack] pending-row: "<name>" (key=<key>)'s pending row is undecided (<reason>: <why>) — no approver, no sequence; its retry timer is armed in pending-only mode, and the next read decides again` | The instance is still starting, but the server can't tell yet whether it is the persona's own launch: `cwd-unresolved` (`its working_directory does not resolve to a real path now`) or `config-dir-unresolved` (`its claude_config_dir cannot be resolved now` for Claude, `its codex_home cannot be resolved now` for Codex). It is left alone and read again at the next retry. `its retry timer could not be armed` in its place: the persona is held. Check that the working directory, or the selected Agent Folder's drive or symlink, is there (see `persona-directory-*` and `persona-config-dir-unresolvable` in [Persona diagnostic classes](#persona-diagnostic-classes)). |
| `[slack] pending-row: "<name>" (key=<key>)'s pending row is undecided (config-dir-unresolved: its codex_home cannot be resolved now) — no approver, no sequence; its retry timer is armed in pending-only mode, and the next read decides again` | The Codex folder cannot resolve; ownership is undecided, so no input or replacement follows. Repair the folder as [the hold reference](#persona-config-dir-unresolvable) describes; the next retry reads again. |
| `[slack] pending-row: "<name>" (key=<key>)'s pending row is undecided (config-dir-unresolved: its codex_home cannot be resolved now) — no approver, no sequence; its retry timer could not be armed, and the next read decides again` | The same uncertainty, but the persona is held and no retry timer was armed. Follow its *Held:* remedy and the [folder repair](#persona-config-dir-unresolvable); report persistent internal failure. |
| `[slack] pending-row: "<name>" (key=<key>)'s pending row has no launch start — nothing armed, no sequence` | The persona's row reads starting but records no launch start: the persona is held. See [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice). |
| `[slack] pending-row: not arming "<name>" (key=<key>)'s retry timer for its pending row — the persona is latched` | The persona is held, so its still-starting instance is not watched; nothing retries it. Follow the *Held:* entry the persona's notice names. |
| `[slack] spawnForPersona: get after ErrSpawnNotResumable failed for "<name>" (key=<key>): <error> — nothing more is called`, `[slack] spawnForPersona: get before replacing failed for "<name>" (key=<key>): <error> — nothing more is called` | Not seen in practice: the server's read of the row failed in a way it doesn't classify. Nothing is stopped or launched; the persona is tried again later. Report it as a bug, with the persona's lines. |
| `[slack] spawnForPersona: <step> failed for "<name>" (key=<key>): <error> — a counted launch failure; nothing is killed and no spawn is made in its place` | A launch of the persona could not create its tmux session (`ErrTmuxSessionCreate`). `<step>` is `spawn` (the first spawn), `retry-spawn`, `resume` or `fresh spawn after ErrSpawnNotFound on resume`; a reuse spawn logs its own line (`reuseSpawnForPersona: reuse spawn failed …`, below). The server posts a `Spawn failure:` notice and writes a `spawn-failed` entry when this happens at a start. The failure counts toward the restart limit only when the launch is a restart's (logged next as `[slack] Session relaunch failed for persona=<key>`) or the live-row sequence's own launch (`[slack] Launch failed for persona=<key> — counted`); a start adds it only to the `failed` count of its `[slack] startupSessionManager: complete — …` line, and any other launch counts nothing. The launch also starts the persona's retries in pending-only mode, logged as `[slack] unavailable-retry: persona=<key> armed in pending-only mode (pending-row) — first retry in 30 s`, so the next try reads the persona's row first. When the persona's retries are already pending, no such line is logged: they keep their mode and their next try's time. The session holding the name is left running, and no other launch is made in its place. When the failed launch left the persona's instance still starting, that launch is never the server's own: the retries check it from `pending_grace_seconds`, never end it, post *Session not starting* once at the limit, and bring the persona up once agent-director marks it missing; see [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice). Nothing, unless that notice comes. |
| `[slack] spawnForPersona: <step> failed for "<name>" (key=<key>): <error>` | A launch step failed for another reason (`<step>` as in the row above). The server posts a `Spawn failure:` notice and, for a spawn at a start, writes a `spawn-failed` entry; the persona's next restart tries again. |
| `[slack] spawnForPersona: <error> on resume for "<name>" (key=<key>) — a reuse spawn of the same id follows; nothing is deleted` | agent-director had no conversation to resume (`ErrNoSessionId`, `ErrJsonlMissing` or `ErrJsonlNeverWritten`), so the persona is brought up fresh on the same instance id by a reuse spawn. Earlier history and records stay inspectable; the reuse success line describes the latest Agent reading available. After `ErrJsonlMissing` an `ErrJsonlMissing diagnostic:` line (below) comes first; then the reuse spawn's own line. Nothing. |
| `[slack] ErrJsonlMissing diagnostic: "<name>" (key=<key>) instance=cscb_<key>: resume threw ErrJsonlMissing and the persona is brought up fresh by a reuse spawn of the same instance, and its row is kept (its prior sessions retained in the same life), but diagnosis was INCONCLUSIVE — could not determine whether conversation history was lost because <reason>.` | agent-director could not resume the current transcript. This fixed diagnostic wording is not proof of a same-Agent life: the later reuse success line uses the Agent read during diagnosis, if available. The diagnostic reports only its recorded transcript fields and its candidate/refusal details; whether prior history remains readable is unknown. At start this records `jsonl-diagnosis-inconclusive`. A warning posts only after the fresh reuse succeeds; read failures or a held persona stop replacement through their normal handling. Inspect agent-director’s current and prior-session references. |
| `[slack] reuseSpawnForPersona: reuse-spawned "<name>" (key=<key>) instanceId=cscb_<key> — a fresh conversation on its own id; earlier history and records stay inspectable; an Agent switch starts a new life and never resumes the earlier conversation, even after switching back` | The persona was brought up fresh on its own instance id. This clause is used for a switch, an unreadable Agent or no Agent reading; it does not assert a switch was proven when the Agent was unread. Only a proven match uses `its Claude row retains its AD life and prior sessions` or `its Codex row retains its AD life and prior sessions`. With `the id had no row when last read (an ordinary fresh spawn), so no prior sessions are kept`, there was no row. An attempt that read nothing prefixes the history clause with that fact. The most recent deciding or diagnosis reading supplies the wording, without a new read just for logging. A nonempty `dropped_args` line follows, then any retired-key success line and the common launch/`pre_trust` report. Nothing. |
| `[slack] reuseSpawnForPersona: "<name>" (key=<key>) switching reuse dropped_args=<safe-json-array> — the switch starts fresh and resumes nothing` | A successful reuse returned the original argument tokens agent-director removed, including their owned values, in original argument order. The JSON array is redacted, single-line and capped; it is never a full argument, environment or credential dump. Logged once only for a nonempty result: no line for absent/empty `dropped_args`, a failure, a collision or a timeout with no result. Absence proves no policy fact. This diagnostic grants no recovery authority and proves no delivery. No manual argument replay is needed. |
| `[slack] reuseSpawnForPersona: <error> on the reuse spawn of "<name>" (key=<key>) — its row is live, so nothing was launched; no spawn-failure notice, nothing counted` | That spawn found the instance id's row live again (`ErrInstanceIdCollision`), so nothing was launched, nothing posted and nothing counted. The line after it says what follows: at a launch, the `collided with a live row` line above (the launch reads the row once more; a second collision ends it, and it is retried), or, at the live-row sequence's launch, its `live-row-sequence: the reuse spawn of … collided with a live row` line (below), and the replacement ends (`not launched (…; reuse-collision)`). Nothing. |
| `[slack] reuseSpawnForPersona: reuse spawn failed for "<name>" (key=<key>): <error> — a counted launch failure; nothing is killed and no spawn is made in its place` | That spawn could not create its tmux session (`ErrTmuxSessionCreate`). A `Spawn failure:` notice is posted, and at a start a `spawn-failed` entry (`reuse spawn failed for …`) is written. The failure counts toward the restart limit only when the launch is a restart's (logged next as `[slack] Session relaunch failed for persona=<key>`) or the live-row sequence's own launch (`[slack] Launch failed for persona=<key> — counted`); a start adds it only to the `failed` count of its `[slack] startupSessionManager: complete — …` line, and any other launch counts nothing. The persona's retries start in pending-only mode, so the next try reads the row first. Nothing is killed, and no other launch is made in its place; an instance it left still starting is waited out as for the `<step> failed … a counted launch failure` line above. |
| `[slack] spawnForPersona: <error> on the resume of "<name>" (key=<key>) — its row is live, so nothing was launched; no spawn-failure notice, nothing counted; answering retrying, the retry timer is armed (cause=collision), and that retry's run of the restart path's decision is the get-then-act` | Not seen in practice: agent-director answered a resume of the persona with an instance-id collision (`ErrInstanceIdCollision`), which it does not do today. Nothing was launched, posted or counted; the persona's retry reads the row and acts on it. `could not be armed` in place of `is armed`: the line came from outside a launch attempt, and the persona's next retry or restart decides. Nothing. |
| `[slack] reuseSpawnForPersona: reuse spawn failed for "<name>" (key=<key>): <classification> (after one immediate agent-director version re-check: stop); no other launch` | That spawn answered `ErrInvalidFlags` and the version re-check found a binary the server can't run with: the server stops. Nothing is posted or counted. See [Found while the server was running](#found-while-the-server-was-running). |
| `[slack] Launch failed for persona=<key> — counted` | The live-row sequence's own launch (its `resume` or reuse spawn) failed in a way that counts (`ErrTmuxSessionCreate`, or a working directory that can't be found or isn't a directory), so one failure was counted toward the restart limit. At the limit the `Cap reached` line and notice follow. Follow the launch's own failure line just before it. A `resume` whose session ended before it started is counted with its own line, `Resumed launch failed for persona=<key>` (see [A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in)). |
| `[slack] live-row-sequence: <ref>: started at step <n> for <id> (last read <state>; <form>; alert context <context>)` | The server began replacing the persona's old instance `<id>`, whose row it last read as `<state>`, step by step (the `live-row-sequence` rows below; `<ref>` names the persona, as `persona=<key>` or `"<name>" (key=<key>)`). `<n>` is `1` (it ends the old instance first) or `2` (that was done already). `<form>` is `ends in a launch` or `no launch (old-life form)`. `<context>` is what a *Kill failed* notice from it would name: `recovery` when a launch started it: because it found the persona's row still running but could not keep it (`resume_enabled` is `false`, the row's working directory or config directory differs, its `model` or `effort` differs from what its conversation started with, its Agent differs from the configured Agent, its Bot MCP URL label is missing or differs, or the persona's key is retired and the row is its old life; the `replacing the row of … a live row goes through the live-row sequence first` line comes just before), or because the persona's session was proven gone while agent-director still read its row as running and the resume was refused (the `spawnForPersona: … on resume for … the live-row sequence, with the conversation kept` line comes just before; this replacement keeps the persona's conversation unless its current [next-launch settings](#next-launch-and-server-wide-settings) require a fresh one); or `stuck-launch abort` at step `2`, when the server ended its own stuck launch and relaunches it (the `stuck-launch abort: the live-row sequence started at its second step` line comes just after; see [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice)). Nothing to do: the lines after it show each step, and one end line closes it. |
| `[slack] live-row-sequence: <ref>: step <1\|4> kill: <outcome> after <t> kill(s) and <r> read(s) (end=<end>; alert=<none\|survivor\|ordinary>)` | The replacement's kill of the old instance, after its tries (see [A kill that is tried again](#a-kill-that-is-tried-again)). A success goes on to the next step; any other `<outcome>` ends the replacement (the end line says how). `alert=` says which notice the tries call for. Nothing for a success. Otherwise follow the end line and any notice. |
| `[slack] live-row-sequence: <ref>: step <1\|4>: no kill — the row was last read pending and agent-director refuses its config file (ad-config-malformed)` | The old instance was still starting and agent-director refuses its config file, so the server does not end it: the replacement ends with no kill and the persona is retried later. See **agent-director refuses its config file** under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own); the retries go on once agent-director reads its config again. |
| `[slack] live-row-sequence: <ref>: step <2\|3\|4> get: <answer>` | One read of the old instance's row. `<answer>`: `state=<state>`; `no row (ErrSpawnNotFound)`; `failed: <failure>` (the read failed: the replacement ends and the persona is retried later; `<failure>` is `class=<class> name=<reportedName> message="…"`, as on the kill line, when agent-director's answer carries a name or a message (classes `UNCLASSIFIED`, `UNUSABLE_NAME` and `CONFIG`; `name=` or `message=` is left out when absent), else agent-director's error name and its message); or `the read latched the persona` (the read held the persona: its *Held:* notice follows and the replacement stops). After step 3 or 4, `state=ended`, `state=missing` or no row sends the sequence on to its launch (a row read, after the sequence's own kill, not by itself proof the old instance is gone). Nothing, unless it failed repeatedly (check that agent-director answers) or held the persona (follow its *Held:* entry). |
| `[slack] live-row-sequence: <ref>: step 2: waiting on the pending row until G past its launch start (launch start=<time>; G=<n> ms[; deadline=<time>])` | The old instance, or the server's own stuck launch it just ended, was still starting, so the server waits until agent-director's grace period G (`pending_grace_seconds`) has passed since its launch start before checking it. `G=beyond any wait (it never ends while so set)` when that setting is too large to wait out; `G=could not be read (the wait is armed again until it reads)` when the setting could not be read (see the next line). Nothing. If G is very large, see [agent-director's timing settings](#agent-directors-timing-settings). |
| `[slack] live-row-sequence: <ref>: step 2: G could not be read while arming the wait (<error>) — the wait is not ended; armed again in 5000 ms` | The server could not read G while starting that wait, so it does not wait any shorter: it tries again every 5 s until G reads. The line is written at the first failure, when the error changes, and otherwise at most once a minute, so a long outage logs about one line per minute. `<error>` is the error's name and message. Nothing if it stops. If it repeats, report it with the lines around it, and check the agent-director timing-settings line under [agent-director's timing settings](#agent-directors-timing-settings). |
| `[slack] live-row-sequence: <ref>: step 2: G has passed since the launch start — the runs begin` | The wait above is over; the checks begin. Nothing. |
| `[slack] live-row-sequence: <ref>: step 2: the pending row has no launch start — no wait` | The old instance's row reads starting but records no launch start (an old key's row), so the checks begin at once. Nothing. |
| `[slack] live-row-sequence: <ref>: step <3\|4> run <k> of 4: <placement>`, `<placement>` `marked missing (in ids)`, `judged and left live (in unverified_ids)` or `judged alive (in neither list; last read live, not pending)` | One `find-missing` check of the old instance, at most 4 per replacement, 5 s apart. agent-director judged the row: gone (`marked missing`), or still running. A `get` of the row follows each check. Nothing. |
| `[slack] live-row-sequence: <ref>: step <3\|4> run <k> of 4: not judged (a pending row in neither list) — the episode stops` | The old instance is still starting (inside agent-director's grace period, or its launch's worker is alive), and agent-director did not judge it. The replacement stops at once: no notice, no further kill, nothing counted toward the restart limit. The persona is retried on its own (`armed (sequence-not-judged)`, below). Nothing: the server retries on its own. |
| `[slack] live-row-sequence: <ref>: step <3\|4> run <k> of 4: run refused — the sequence ends without its launch` | agent-director refused the check (it can't act right now, tmux isn't available, it refuses its config file, or an error the server can't classify). The replacement ends with nothing launched and the persona is retried later; the refusal's own line and any notice come with it. Follow that refusal under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] live-row-sequence: <ref>: step <3\|4> run <k> of 4: the persona is latched after the run` | The check's read held the persona (its *Held:* notice follows); the replacement stops. Follow the *Held:* entry the persona's notice names. |
| `[slack] live-row-sequence: <ref>: step <3\|4> run <k> of 4: run failed — it judged nothing; the step goes on` | The check failed in another way (its `findMissing sweep failed` line has the reason). It counts as no judgement; the `get` and the next check go on. Nothing, unless every check fails (then the end line reads `no run judged it`). |
| `[slack] live-row-sequence: <ref>: step 6: <resume\|reuse> — <reason>` | The old instance is gone, and the server launches the persona again: `resume` keeps its conversation (`the row has a session id and the persona keeps its conversation`); `reuse` starts it fresh under the same instance id, with `<reason>` one of `the key is retired`, `the persona does not keep its conversation`, `there is no row`, `the row has no session id`, `the persona is not in the applied configuration`, `resume_enabled is false`, `the row's cwd differs from the persona's working directory`, `the row's config_dir label is missing or differs`, `the row's model or effort differs from the persona's`, `the row's agent differs from the persona's` or `the row's Bot MCP URL label is missing or differs`. The final row reading and current confirmed settings decide; an Agent or URL reason first found here has its fresh-start line before this line. Nothing if intended; otherwise review those settings. |
| `[slack] live-row-sequence: <ref>: launched (<resume\|reuse>; result=<result>) — runs=<n> kills=<n> judged=<n>; no cause armed by the sequence; the launch's success arms the pending-only watch (pending-row)` | The end line of a replacement whose launch succeeded: the new instance is watched while it starts, as after any launch (`unavailable-retry: persona=<key> armed in pending-only mode (pending-row) …`, unless the persona's retries were already waiting). `no retry timer armed` in its place: the launch reconnected or did nothing. Nothing. |
| `[slack] live-row-sequence: <ref>: the launch failed (<resume\|reuse>; result=<result>[, refused][, stopping]) — runs=<n> kills=<n> judged=<n>; <armed>` | The replacement's launch did not succeed (`<result>` `failed`, `deferred`, `latched` or `held`; `held`: see [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice)). Nothing more is called. `<armed>` is `the retry timer armed (sequence-ended-without-launch)`: the persona is retried later; `the retry timer armed by the launch (pending-only)`: the launch could not create its tmux session (`ErrTmuxSessionCreate`) and started the persona's retries itself, in pending-only mode; or `no retry timer armed` when the launch held the persona, the server is stopping, or the persona's teardown or the server's shutdown stopped the replacement. Follow the launch's own lines just before it. |
| `[slack] live-row-sequence: <ref>: not launched (<resume\|reuse\|none>; <why>) — runs=<n> kills=<n> judged=<n>; the retry timer armed (<cause>)` | No launch was made. `<why>`: `agent-unreadable` (with `none`: the row did not name its Agent, so its conversation is kept; follow the unreadable-Agent entry above), `not-resumable` (agent-director said the instance can't be resumed and the row was then not found starting; the line ends `the retry timer armed (spawn-not-resumable-lost-race)`), `not-resumable-pending` (the same, but the row was starting again), `not-applied` (the persona left the configuration), `reuse-collision` (the `reuse` launch found the instance id's row live again, so nothing was launched and nothing is counted; the line ends `the retry timer armed (collision)`), `stopped` (the persona was held, or its teardown or the server's shutdown began, while the launch waited for another launch of it; the line then ends `no retry timer armed`: follow the *Held:* entry if one was posted) or `capped` (the persona reached the restart limit while the replacement ran, after its `not launching … — the persona reached the restart cap while its sequence ran` line; the line ends `no retry timer armed`: see [A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in)). `<cause>` is `collision` for `reuse-collision`, `spawn-not-resumable-lost-race` for `not-resumable` and `sequence-ended-without-launch` otherwise; the line ends `no retry timer armed` instead when the persona is held. The persona's retries start, except for `stopped` and `capped`; for a persona no longer in the configuration they stop at their first retry, with no call. Nothing; for `capped`, restart the server to retry the persona once the cause of its failed launches is fixed. |
| `[slack] live-row-sequence: <ref>: the row is finished (no launch) — runs=<n> kills=<n> judged=<n>; no retry timer armed` | The no-launch form ended with the old instance's row finished. Nothing. |
| `[slack] live-row-sequence: <ref>: stopped at step <3\|4>: a run did not judge the pending row; no alert, no further kill, nothing counted — runs=<n> kills=<n> judged=<n>; the retry timer armed (sequence-not-judged)` | The end line after a `not judged` check (above): the old instance is still starting. The persona's retries start, followed by `[slack] unavailable-retry: persona=<key> armed (sequence-not-judged) — first retry in 30 s` (no line when they were already running). Nothing: the server retries on its own. |
| `[slack] live-row-sequence: <ref>: aborted at step <1\|4> by the kill's class <class>[ (the persona latched)] — runs=<n> kills=<n> judged=<n>; <armed>` | The kill did not succeed (`<class>`: `UNAVAILABLE`, `CONFLICT`, `UNUSABLE_NAME`, `CONFIG`, `ENVIRONMENT` or `UNCLASSIFIED`). Nothing is launched over the old instance. With ` (the persona latched)` the persona is held (its *Held:* notice follows) and nothing is retried; otherwise it is retried later. A *Kill failed* notice may come with it. Follow the *Held:* entry, or the *Kill failed* entry, the persona's notice names. |
| `[slack] live-row-sequence: <ref>: escalated: the row stayed live after runs that judged it; the kill-failure alert was raised — runs=<n> kills=<n> judged=<n>; the retry timer armed (sequence-ended-without-launch)` | agent-director still listed the old instance as running after both kills and checks that judged it. A *Kill failed* notice with no agent-director description goes to the destination, once per episode; nothing is launched over the old instance and the persona is retried later. See [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice). |
| `[slack] live-row-sequence: <ref>: ended: the row stayed live, but no run judged it; no alert — runs=<n> kills=<n> judged=0; the retry timer armed (sequence-ended-without-launch)` | The old instance still reads running, but none of the checks gave a judgement (each failed). No notice; nothing is launched and the persona is retried later. Nothing, unless it repeats: then look at the `findMissing sweep failed` lines for the persona. |
| `[slack] live-row-sequence: <ref>: ended at step <1\|4> with no kill (ad-config-malformed, row last read pending) — runs=<n> kills=<n> judged=<n>; the retry timer armed (sequence-ended-without-launch)` | The end line after the `no kill` line above. As for that line. |
| `[slack] live-row-sequence: <ref>: ended at step <2\|3\|4>: the get failed — runs=<n> kills=<n> judged=<n>; the retry timer armed (sequence-ended-without-launch)` | A read of the old instance's row failed (the `get: failed: …` line before it). Nothing is launched; the persona is retried later. Nothing, unless it repeats: then check that agent-director answers (`agent-director version`). |
| `[slack] live-row-sequence: <ref>: ended at step <3\|4>: the run was refused — runs=<n> kills=<n> judged=<n>; the retry timer armed (sequence-ended-without-launch)` | The end line after a `run refused` check (above). As for that line. |
| `[slack] live-row-sequence: <ref>: stopped: <why>; no further call — runs=<n> kills=<n> judged=<n>; no retry timer armed` | The replacement stopped with nothing more called. `<why>`: `the persona is latched` (it is held: follow its *Held:* entry), `the persona's teardown began` (it was removed or changed by a confirmed change), `the server is shutting down`, `the persona is not up or the server is stopping`, or `the old-life hold it serves ended` (the server was ending an old instance, `no launch (old-life form)`, and agent-director read it finished; see [An old instance the server is ending](#an-old-instance-the-server-is-ending)). Only for a hold: follow the *Held:* entry. Otherwise nothing. |
| `[slack] live-row-sequence: <ref>: the step <2\|3\|4> get answered after the sequence was stopped — its answer is dropped; no further call`; the same for `the step <3\|4> run` and `the step 6 launch` | A read, check or launch that was under way when the replacement stopped for the persona's teardown or the server's shutdown returned, after its own line; its answer is ignored and a `stopped:` end line with `no retry timer armed` follows. Nothing. |
| `[slack] live-row-sequence: <ref>: the step <1\|4> kill answered after the sequence was stopped — its answer is dropped; no further call` | Right after the `step <1\|4> kill:` line: the kill returned after the replacement stopped for a teardown or a shutdown. Its answer is ignored: the persona is not held over it, no *Kill failed* notice is posted and its retries are not started; a `stopped:` end line follows. Nothing. |
| `[slack] live-row-sequence: <ref>: the step <1\|4> kill's latch answered after the sequence was stopped — its answer is dropped; no further call` | The kill answered with a conflict or an unusable name, the server held the persona over it, and the replacement was stopped for a teardown or a shutdown while that ran. The *Held:* notice has gone out; no *Kill failed* notice follows, and a `stopped:` end line closes it. Follow the *Held:* entry the persona's notice names. |
| `[slack] live-row-sequence: <ref>: the failed step answered after the sequence was stopped — its answer is dropped; no further call` | Right after an `a step failed:` line (below), when the replacement had already stopped: nothing is retried and a `stopped:` end line follows. Report the failure as a bug, with the persona's lines. |
| `[slack] live-row-sequence: <ref>: a step failed: <error> — the sequence ends without its launch`, then `… ended: a dependency failed — …; the retry timer armed (sequence-ended-without-launch) …` | An internal error during the replacement. Nothing more is called and the persona is retried later; when the replacement had already stopped, the `failed step` line (above) and a `stopped:` end line come instead, and nothing is retried. Report it as a bug, with the persona's lines. |
| `[slack] live-row-sequence: a launch for <ref> is in flight — the sequence's launch waits for it to settle` | The replacement's launch waits for another launch of the persona to finish first, so the two never overlap. Nothing. |
| `[slack] live-row-sequence: not launching <ref> — <why> (case=<case>); no agent-director call` | The persona was held just before the replacement's launch, so nothing is launched (`<why>`: `it is latched`, or a failed check `— taken as latched`). Follow the *Held:* entry the persona's notice names. |
| `[slack] live-row-sequence: resuming <ref>`, then `[slack] live-row-sequence: resumed <ref>` | The replacement's launch resumes the persona's conversation, and the resume call succeeded. A `pre_trust` line follows. It counts once the persona's session reports in, as any resume does (see [A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in)). Nothing. |
| `[slack] live-row-sequence: <failure> on resume for <ref> — going on to a reuse spawn of the same id; nothing is deleted` | agent-director had no conversation to resume (`ErrNoSessionId`, `ErrJsonlMissing` or `ErrJsonlNeverWritten`), so the persona is brought up fresh on the same instance id; earlier history and records stay inspectable, as described by the reuse success line. After `ErrJsonlMissing` an `ErrJsonlMissing diagnostic:` line (below) comes first, and the end line's result is `fresh-after-amnesia` or `fresh-after-inconclusive-amnesia`. Nothing. |
| `[slack] live-row-sequence: <failure> on resume for <ref> — re-read: <re-read> — <outcome>` | The replacement's own resume was refused (`ErrSpawnNotResumable`); it never starts a second replacement. The server read the row once more (`<re-read>` as in the `spawnForPersona: … on resume for` line above) and ends the replacement without its launch: `the persona is latched: …` (follow the *Held:* entry), `a launch in progress: …` (the row is starting again; `not launched (resume; not-resumable-pending)` follows, and the persona's retries start, `armed (sequence-ended-without-launch)`) or `a lost race: …` (any other state, one this server version doesn't know or couldn't read included, or no row; `not launched (resume; not-resumable)` follows, and the retries start, `armed (spawn-not-resumable-lost-race)`). Nothing is stopped, launched or counted. Nothing, unless it repeats: then check the row with `agent-director get --instance-id cscb_<key>`. |
| `[slack] live-row-sequence: the reuse spawn of "<name>" (key=<key>) collided with a live row — no further launch, nothing counted; the sequence ends without its launch` | Right after the reuse spawn's collision line (`reuseSpawnForPersona: … its row is live, so nothing was launched`): the replacement's reuse spawn, or the reuse spawn after its resume found no conversation, found the instance id's row live again. Nothing more is launched and nothing is counted toward the restart limit; the end line `not launched (…; reuse-collision)` follows and the persona's retries start (`armed (collision)`), so the next try reads the row again. Nothing, unless it repeats: then check the row with `agent-director get --instance-id cscb_<key>`. |
| `[slack] live-row-sequence: the fresh spawn after ErrSpawnNotFound on resume of "<name>" (key=<key>) collided with a live row — nothing launched, no spawn-failure notice, nothing counted; the sequence ends without its launch, and the retry it arms runs get-then-act` | The replacement's resume found no row, and the spawn it made instead found the instance id's row live again. Nothing more is launched, posted or counted; the end line `not launched (…; spawn-collision)` follows and the persona's retries start (`armed (collision)`), and the next try reads the row and decides. Nothing, unless it repeats: then check the row with `agent-director get --instance-id cscb_<key>`. |
| `[slack] live-row-sequence: <ref>: step 6: the persona is not in the applied configuration — no launch` | The persona left the configuration during the replacement, so nothing is launched. Nothing. |
| `[slack] dry-run: skipping the live-row sequence's <resume\|reuse> for <ref>` | Dry run: nothing is launched. Nothing. |
| `[slack] live-row-sequence: counting the launch of <ref> failed: <error>` | An internal error recording the replacement's launch result toward the restart limit (a success, or a failure that counts): the launch itself stands, but the persona's restart-limit count may not reflect it. Report it as a bug, with the persona's lines. |
| `[slack] live-row-sequence: persona=<key>: arming the retry timer failed: <error>`, `[slack] live-row-sequence: <ref>: raising the kill-failure alert failed: <error>` | An internal error: the retries or the notice may be missing. Report it as a bug, with the persona's lines. |
| `[slack] live-row-sequence: <ref>: the kill-failure alert's ordinary version is not raised — no kill-failure alerts are installed` | Seen only in tests and development runs, where the server's notice wiring is not set up. Nothing. |
| `[slack] live-row-sequence: <ref>: not started for <id> — a sequence already runs for this persona or instance id; nothing more is started` | The server was asked to replace the persona's old instance `<id>`, or to end an old instance, while a replacement for the persona, or the steps ending that instance, were already running on it, so nothing new started; the running one carries on and its own lines show how it ends. Nothing. |
| `[slack] live-row-sequence: <ref>: not started for <id> — the server is shutting down; no sequence starts` | A replacement was asked for after the server began stopping, so none started. Nothing. |
| `[slack] live-row-sequence: <ref>: stop asked — <reason>; no further call` | The server stopped a running replacement: `<reason>` is `the persona is latched` (the persona is held: follow its *Held:* entry), `the persona's teardown began` (a confirmed change removed or changed the persona), `the server is shutting down` or `the old-life hold it serves ended` (agent-director read the old instance finished; see [An old instance the server is ending](#an-old-instance-the-server-is-ending)). The replacement makes no call after the one under way returns, and its `stopped:` end line follows. Nothing, unless it is a hold. |
| `[slack] live-row-sequence: not launching <ref> — the sequence was stopped (<reason>); no agent-director call` | The replacement's launch was waiting for another launch of the persona to finish when the replacement was stopped (`<reason>`: `latched`, `teardown` or `shutdown`), so nothing is launched. Nothing; for `latched`, follow the *Held:* entry the persona's notice names. |
| `[slack] spawnForPersona: not launching <ref> — its live-row sequence runs; no agent-director call (sequence-waiting)` | A launch of the persona (the start, a bring-up, a restart or a retry) was asked for while the server is replacing its old instance, so it made no call: the replacement decides the outcome, launching the persona itself or ending without a launch (its end line says which; the persona's retries start unless it was stopped). Nothing is counted toward the restart limit, and a retry comes back later. Nothing. |
| `[slack] Skipping restart for persona=<key> — its live-row sequence runs; no agent-director call, nothing recorded (sequence-waiting)` | A restart (a scheduled one, a retry, or one accepted-message recovery started) found the server replacing the persona's old instance, so it checked, killed and launched nothing; the replacement decides the outcome. With ` (the running query failed: <error> — taken as running)` after `runs`, an internal error made the server assume a replacement was running. Nothing; report the internal error as a bug if it repeats. |
| `[slack] Restart for persona=<key> goes no further <where> — its live-row sequence runs; nothing more is called for it, nothing recorded (sequence-waiting)` | A restart was under way when the server began replacing the persona's old instance (a launch found its row still running but could not keep it), so the restart stopped there: nothing more is checked, killed or launched, and the replacement decides the outcome. `<where>` is `after its liveness probe`, `after its escalate-dead reconnect`, `after its re-probe`, `before its relaunch decision`, `before its launch` or `after its launch`. A retry comes back later, its line naming `live-row-sequence-waiting`. Nothing. |
| `[slack] live-row-sequence: <ref>: no sequence registry is installed — nothing started` | Seen only in tests and development runs; a running server always has its registry. Report it as a bug if a running server logs it. |
| `[slack] stopping the live-row sequences on shutdown failed: <error>` | An internal error while the server was stopping; the shutdown went on. Report it as a bug if it repeats. |
| `[slack] unavailable-retry: persona=<key> armed (sequence-not-judged) — first retry in 30 s`, `… armed (sequence-ended-without-launch) — first retry in 30 s` | A replacement ended without launching the persona (not judged, or any other end above), so its retries start. Never counted toward the restart limit. Nothing: the server retries on its own. |
| `[slack] Relaunching session for persona=<key> cwd="<path>" — kill: none` | A restart relaunches the persona after agent-director reported its row ended, missing or absent. The launch checks the current row before acting. | Nothing. |
| `[slack] Session for persona=<key> ended cleanly (agent-director reads its row ended) — relaunching now instead of in <N>s` | The persona's session exited cleanly (a `/exit`, which `agent-director pause` sends), so its restart runs about 3 s after the disconnect instead of after `session_restart_delay`. `Relaunching session for persona=<key>` follows. Normal. |
| `[slack] Clean-exit check for persona=<key>: <why> — the full <N>s restart delay stands` | About 3 s after a restart was scheduled, the server checked whether the session had ended cleanly. It hadn't, so the restart waits its full delay. `<why>` is `its row does not read ended (<reading>)`, where `<reading>` is `dead: the row missing` (a crash or a kill), `dead: no row (ErrSpawnNotFound)`, `live` (the session still runs, as before a reconnect), `pending`, `unknown` or another dead reading; or what stopped the check before its read (`<gate> — no liveness read`: the persona latched, held on `ErrInvalidFlags` or not up, the server shutting down, `the persona's consecutive launch failure count is <n>` when a launch of the persona failed while the check waited, or `a restart work is already active for the persona` when a restart was already under way), or `the check failed: <error>`. Normal after a crash or before a reconnect. After an `agent-director pause`, a `live` reading means agent-director hadn't recorded the exit yet; the persona comes back at the full delay. |
| `[slack] No clean-exit check for persona=<key> — its last clean-exit relaunch ran <S>s ago, within session_restart_delay (<base>s); the full <N>s restart delay stands (the clean-exit loop guard: at most one clean-exit relaunch per session_restart_delay)` | A restart was scheduled less than `session_restart_delay` after the persona's last fast relaunch, so it gets no clean-exit check and waits its full delay. The line is logged before the server reads why the session ended, so it follows a crash as well as a clean exit. If it repeats, the session exits on its own soon after each launch: with the operator's say-so, attach (`tmux attach -t =slack_bot_<key>`) and watch what it does at start. |
| `[slack] persona Socket Mode: personas[<i>] "<name>" (key=<key>): <text>` | A connection-health line from the Slack library: a ping or pong timeout, or `Failed to send ping to Slack`. The connection is treated as dead and reopened. See [`persona-connection-lost`](#persona-connection-lost). |
| `[WARN]  web-api:WebClient …` (or `[INFO]`, `[ERROR]`) | The Slack library's own line for a persona's Web API client: a Slack response warning, a rate-limit wait, or a failed request. URLs show as `<redacted-url>` and token-like text as `<redacted-token>`. Nothing to do unless it repeats. |
| `[slack] Session connected: persona "<name>" (key=<key>) cwd="<path>"` | The persona's instance registered: it's being served. |
| `[slack] spawnForPersona: "<name>" (key=<key>) <spawn\|resume\|reuse spawn> pre_trust=<ok\|skipped\|failed> (logged only)` | AD reports its pre-trust result. CSCB never answers a folder-trust or other startup dialog. If a prompt remains, a human inspects and answers it; see [A persona's instance waits at a startup prompt](#symptom-a-personas-instance-waits-at-a-startup-prompt). |
| `[slack] spawnForPersona: "<name>" (key=<key>) <spawn\|resume\|reuse spawn> result carries no pre_trust: it came from an agent-director older than Phase 1 (logged only)` | Written once for every launch that succeeded, in place of the line above, when agent-director's answer did not report the folder trust at all. Cause: the agent-director binary that answered predates Phase 1. The launch goes on; if a folder-trust or other startup prompt remains, a human inspects and answers it. No action is needed for the line itself; check the installed agent-director version as in [The server refuses the agent-director binary at start](#the-server-refuses-the-agent-director-binary-at-start). |
| `[slack] Session disconnected[ (SSE abort)]: persona "<name>" (key=<key>) has its tmux-unavailable outage raised — no restart scheduled; its retry timer recovers it` | Follows the persona's `[slack] Session disconnected[ (SSE abort)]: persona "<name>" (key=<key>) cwd="<path>"` line (its instance's session closed). Its *tmux unavailable* or *tmux server changed* notice holds and its retries are running, so the disconnect scheduled no restart; the retries attempt recovery once tmux answers; an uncovered live instance can reconnect, while a covered one can still need a persona restart (see **tmux isn't available** under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own)). Nothing to do. |
| `[slack] Session disconnected[ (SSE abort)]: persona "<name>" (key=<key>) has its tmux-unavailable outage raised with no retry timer — no restart scheduled; arming one` | Follows the persona's `Session disconnected … cwd="<path>"` line. Its *tmux unavailable* or *tmux server changed* notice holds and nothing was retrying it (its earlier retries stopped: it wasn't up at a retry, its relaunch was declined, or the retry failed internally), so the disconnect scheduled no restart and started the retries with the `environment` cause instead; `[slack] unavailable-retry: persona=<key> armed (environment) — first retry in 30 s` follows. The retries come even with `session_restart_delay` and `health_check_interval` both `0`. Nothing to do; for tmux itself, see **tmux isn't available** under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] Session disconnected[ (SSE abort)]: persona "<name>" (key=<key>) has its tmux-unavailable outage raised and is latched — no restart scheduled, no retry timer armed` | Follows the persona's `Session disconnected … cwd="<path>"` line. Its *tmux unavailable* or *tmux server changed* notice holds and the persona is also held for a human, so the disconnect scheduled no restart and started no retries. Follow [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). |
| `[slack] Session disconnected[ (SSE abort)]: persona "<name>" (key=<key>) has its tmux-unavailable outage raised with work in flight — no restart scheduled, no retry timer armed` | Follows the persona's `Session disconnected … cwd="<path>"` line. Its *tmux unavailable* or *tmux server changed* notice holds and a launch of the persona is running, the server is replacing its old instance or ending an old instance the persona waits on, so the disconnect scheduled no restart and started no retries; the launch's own outcome decides what follows. Nothing to do. If the persona is still not back once the launch ends and nothing retries it, the next health check that finds it not healthy starts its retries, unless `health_check_interval` is `0` (the `health-check: … with no retry timer — arming one` line). |
| `[slack] Session disconnected[ (SSE abort)]: persona "<name>" (key=<key>) has its tmux-unavailable outage raised and no retry controller — no restart scheduled, no retry timer armed` | Follows the persona's `Session disconnected … cwd="<path>"` line. Its *tmux unavailable* or *tmux server changed* notice holds, but the disconnect came before the server had set up its retries during startup, so it scheduled no restart and started none. Nothing to do; the next health check that finds the persona not healthy starts its retries, unless `health_check_interval` is `0`. If it repeats after startup, report it as a bug, with the persona's lines. |
| `[slack] Session disconnected[ (SSE abort)]: persona "<name>" (key=<key>) cwd="<path>"`, then `[slack] Skipping restart — server is shutting down (persona=<key>)` | The persona's instance's session closed while the server was stopping (stopping the server closes every session). Nothing is restarted and no retries are started. Nothing to do. |
| `[slack] Queued message: persona=<key> has its tmux-unavailable outage raised with no retry timer — no restart scheduled; arming one` | After a Slack message was stored and acknowledged, recovery found that its *tmux unavailable* or *tmux server changed* notice holds and nothing was retrying it (its earlier retries stopped: it wasn't up at a retry, its relaunch was declined, or the retry failed internally), below the restart limit (at the limit nothing is started and this line is not logged). The accepted message stays queued; no message-triggered restart was started, and the retries were started with the `environment` cause instead; `[slack] unavailable-retry: persona=<key> armed (environment) — first retry in 30 s` follows. The retries come even with `session_restart_delay` and `health_check_interval` both `0`. Nothing to do; for tmux itself, see **tmux isn't available** under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `[slack] persona-routing: lost-message row read for persona "<name>" (key=<key>) failed — session-starting left out: …` | The one post-ack recovery read failed. The accepted item stays queued; the decision omits the pending-row state and still applies the existing restart guards. See the error detail in [The server log](#the-server-log). |
| `[slack] persona-routing: reaction store failed for persona="<name>" (key=<key>) — not acked, so Slack sends it again[ (reason=<code>)]: <description>` | An internal error: saving a reaction to one of this persona's messages threw, where a storage failure logs [`message-not-saved`](#message-not-saved) instead. The receiving persona is named, or shown as `persona=<key>` when its name is unknown; the reaction was not saved or acknowledged, so Slack sends it again, and a [`reaction-received`](#reaction-received) line shows a copy that was saved. Report it as a bug, with the persona's lines around it. |
| `[slack] persona-routing: error handling reaction event for persona="<name>" (key=<key>)[ (reason=<code>)]: <description>` | An internal error while taking a reaction from Slack, before it was saved. The line identifies the receiving persona, or `persona=<key>` when its name is unknown; CSCB acknowledged the event, so Slack does not send it again and the persona gets no notice of it. Report it as a bug, with the persona's lines around it. |
| `[slack] persona-routing: failed to ack reaction event for persona="<name>" (key=<key>)[ (reason=<code>)]: <description>` | CSCB could not acknowledge a reaction event to Slack, for example because the persona's Slack connection dropped; the receiving persona is named, or shown as `persona=<key>` when its name is unknown. Slack sends the event again; a reaction already saved is not saved twice and still reaches the persona, at the latest after the next server start. Nothing to do unless it repeats; then check the persona's Slack connection. |
| `[slack] persona-routing: post-accept reaction preparation failed for persona="<name>" (key=<key>)[ (reason=<code>)]: <description>` | Preparing a saved reaction for delivery failed on this try, from either Slack or another persona's bot using its `react` tool; the receiving persona is named, or shown as `persona=<key>` when its name is unknown. The reaction stays saved, and CSCB tries again on its own, after a restart too. Nothing to do unless it repeats; then check the state directory's free space and permissions, and if they are fine, report it as a bug, with the persona's lines around it. |
| `[slack] persona-routing: bot-tool reaction store failed for persona "<name>" (key=<key>)[ (reason=<code>)]: …`, `[slack] persona-routing: error handling bot-tool reaction for persona "<name>" (key=<key>)[ (reason=<code>)]: …` | An internal error while saving, or before saving, a reaction another persona's bot made with its `react` tool on one of this persona's messages. The reaction was not saved and, unlike a reaction from Slack, is not sent again, so this persona gets no notice of it. Report it as a bug, with the persona's lines around it. |
| `[slack] Session connected with CWD "<path>" — no matching persona` | A session without a persona header reported a directory that is no persona's `working_directory` (compared by real path, after `~` expansion with symlinks resolved, so a symlinked path to a persona's directory matches). It is not registered: the server disconnects it. A second admitted session for a persona replaces the first. Start the client from the persona's directory, or fix `working_directory`. |
| `[slack] Session refused: X-CSCB-Persona key="<validated key>" names no configured persona — not registered` | The header contains a checked key, JSON-quoted here, that names no configured persona. Inspect the launch's single `X-CSCB-Persona` setting and correct it to the exact configured persona key, then let the legitimate client initialize anew. This attempt logs once, without a roots-mismatch line; existing persona and sibling connections are kept. A configured but refused, not-up or held persona instead gets its specific refusal; see [Session connects but has no persona](#symptom-session-connects-but-has-no-persona). |
| `[slack] Session refused: X-CSCB-Persona is not a valid persona key — not registered` | The header is invalid, empty or repeated; repeated values exposed as comma-joined fail too. Its raw value is never echoed. Inspect the launch's one header setting, remove malformed or duplicate settings and use the exact configured persona key, then let the legitimate client initialize anew. There is no roots fallback or extra roots-mismatch line, and the refusal logs once for this attempt. |
| `[slack] Session refused: its working directory "<path>" is held for an old life that may still be running (instanceId="<id>"[, instanceId="<id>" …]) — registered as no persona's session until the hold ends` | The directory is held because an old instance (each `<id>`) may still run. Without a header this is the client's reported directory, checked before persona matching; with a configured persona header it is that persona's configured `working_directory`. The session is disconnected before supported/up checks. With `(the held-directory query failed: <error> — taken as held)` in place of the ids, the server could not tell and refused it to be safe: report that as a bug. Once agent-director reads the old instance finished, admission is decided as usual. Check the old instance read-only with `agent-director get --instance-id <id>`, and see [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance). |
| `[slack] persona-destination: <ref> has permission_prompts set to "dm" but dm.enabled is not true — no DM opened and nothing posted` (or `… dm.contact is not set …`; prompts use `[slack] permission-poller: <ref>`) | A DM destination requires enabled DMs and a contact in both modes. The loader rejects this state; report an unexpected runtime occurrence with the persona’s lines. |
| `[slack] permission-poller: chat.postMessage failed for <instance> token=<token> (the prompt's message was rejected; a short prompt naming the tool is posted instead) (reason=<code>): …` | Slack refused the prompt's message itself (`<code>` is `invalid_blocks`, `msg_too_long` or the like), not its destination, so nothing is held. That message is not posted again: at the next poll a short prompt goes to the destination in its place, naming the tool and reading `The tool input is not shown: Slack rejected the full prompt (<code>).`, with the usual Allow and Deny buttons, which work as on any prompt. Report it as a bug, with the line. |
| `[slack] permission-poller: chat.postMessage failed for <instance> token=<token> (the short prompt's message was rejected too; nothing more is posted for this request) (reason=<code>): …` | Slack refused the short prompt too. Nothing more is posted for the request. Once agent-director's relay window for it elapses, Claude asks at the persona's tmux pane (`tmux attach -t =slack_bot_<key>`), where it can be answered. Report it as a bug, with both lines. |
| `[slack] permission-poller: prompt for <instance> (request_token=<token>) failed — the tick goes on; a later tick tries it again unless it was posted: <description>`, `[slack] permission-poller: spawn <instance> failed — the tick goes on, its tracked prompts and stuck-prompt state kept as if not read this tick: <description>`, `[slack] permission-poller: closing prompt for <instance> token=<token> failed — kept for the next tick, the tick goes on: <description>`, `[slack] permission-poller: tick failed — the rest of it skipped: <description>` | An internal error in the permission poller, caught: on one request's prompt, on one instance's row, on one prompt's closing update, or (`tick failed`) elsewhere in one poll, whose rest was skipped. Everything else goes on (after `tick failed`, from the next poll), and later polls try again; each line is written once while the failure repeats, not at every poll. A request whose prompt never posts can still be answered at the persona's tmux pane once its relay window elapses. Report it as a bug, with the line. |
| `[slack] permission-poller: list failed: <description>`, `[slack] permission-poller: list recovered` | The poller could not list the personas' instances through agent-director. The failure is logged once while it repeats; polls keep trying, and the first successful list logs `list recovered` once. Permission prompts wait for a successful poll. If it stays failed, check agent-director using the failure's description. |
| `[slack] Tool "<tool>" failed for persona "<name>" (key=<key>) on channel "<channel>": <error>` (open mode) | In open mode a persona's tools may target any channel ID and Slack decides, so a call on a channel can fail at Slack. The agent gets `Tool "<tool>" failed for persona "<name>" (key=<key>) on channel "<channel>": Slack refused the call (<code>).`, or `…: the tool call failed.` when the failure has no Slack error code (a network or local failure). `not_in_channel`, or `channel_not_found` for a private channel, means the persona's app isn't in that channel: invite the app to it, or have the persona use a channel its app is in. A target that is neither a channel ID nor an allowed DM target is refused before any Slack call, with the tool error `Persona "<name>" (key=<key>) may not target "<target>": it is neither a channel ID nor an allowed DM target.` In strict mode an absent channel or a listed channel whose delivery choice is `off` is refused before any Slack call, with `Persona "<name>" (key=<key>) may not target "<target>": it is not one of the persona's channels with a non-off delivery choice in strict mode.` |
| `[slack] persona-destination-hold: more than 20 notices held for "<name>" (key=<key>) while its destination fails — oldest held notice dropped, not posted: <first line>` | The persona's destination has been failing for a while (see [`persona-destination-failed`](#persona-destination-failed)) and more than 20 notices are waiting. The oldest is dropped; the line shows its first line. Fix the destination. |
| `[slack] persona-destination-hold: persona=<key> is no longer applied — <n> held notice(s) dropped, not posted` | The persona was removed from the configuration while notices waited for its failing destination. They are dropped. Nothing to do. |
| `[slack] persona-destination-hold: shutting down — <n> held notice(s) for "<name>" (key=<key>) dropped, not posted` | The server stopped while the persona's destination was failing. Its held notices are lost; its still-open prompts are posted after the next start. Fix the destination (see [`persona-destination-failed`](#persona-destination-failed)). |
| `[slack] persona-destination-hold: hold cancelled — <n> held notice(s) for "<name>" (key=<key>) dropped, not posted` | The persona was removed by a confirmed change, and its held notices were dropped without being posted. Nothing to do. |
| `[slack] persona-destination-hold: persona or client lookup threw for persona=<key>: … — held notices wait and retry with backoff` | An internal error while retrying the persona's held notices. They keep waiting and are retried with backoff. Report it as a bug, with the persona's lines around it. |
| `[slack] Fatal: configuration error — …` | There was no last-applied record, and the server refused `config.json` and exited. See [Configuration rejections](#configuration-rejections). |
| `[slack] Fatal: last-applied record error — …` | The server couldn't read or validate its last-applied record and exited. See [The last-applied record can't be read or is invalid](#the-last-applied-record-cant-be-read-or-is-invalid). |
| `[<timestamp>] [retired-keys-unreadable] The retired-key record "<path>" …` | The server couldn't read, parse or validate its retired-key record and exited 1. See [The retired-key record can't be read or is invalid](#the-retired-key-record-cant-be-read-or-is-invalid). |
| `[slack] Starting from the shared channel authority "<path>" at revision <n>` | The applied authority revision used at startup, including a fresh install's initial revision. See [The last-applied record](#the-last-applied-record). |
| `[slack] agent-director version re-check: the runtime re-check could not run: <description>; the server keeps running and checks again at the next 120 s re-check` | The server's 120 s check of the agent-director binary couldn't run: the binary is missing, unreadable, unreachable, or didn't answer within 30 s. `<description>` says which (an error name such as `ErrSystemInstallUnreachable (reason <reason>, binary at <path>)`, or `no answer within the 30 s time limit`). Nothing changes: the server keeps running and checks again every 120 s. One line per run of failures: the first failure after start, or after a check that passed, logs it, and the failures after it log nothing until a check passes. Nothing goes to `startup-errors.log` or Slack. If the line keeps coming back, check that the agent-director binary is present and executable. If a later check finds a version the server refuses, the server stops as in [Found while the server was running](#found-while-the-server-was-running). |
| `[slack] agent-director settings: the [tmux] values in effect from "<path>": pending_grace_seconds <n> s, stopping_window_seconds <n> s, starting_session_seconds <n> s, sweep_budget_seconds <n> s, query_timeout_ms <n> ms, action_timeout_ms <n> ms, create_timeout_ms <n> ms, pipe_close_wait_ms <n> ms, kill_exit_wait_ms <n> ms` | The nine agent-director timing settings the server uses: written at its first accepted read of the settings file and whenever one of the nine changes. Nothing to do; see [agent-director's timing settings](#agent-directors-timing-settings). |
| `[slack] agent-director settings: the read of "<path>" was refused: <reason>; <kept> stay in effect until a read is accepted` | The server refused agent-director's timing settings file and keeps its last accepted values (`the defaults` at start). One line per run of refused reads. See [agent-director's timing settings](#agent-directors-timing-settings). |
| `[slack] agent-director settings: agent_director_call_timeout_ms is <value>, at or below its need of <need> ms (the <verb> ceiling plus the 15000 ms margin): a call can time out while its verb still acts; see the switch-over runbook in docs/migration.md, section "Switching over to agent-director Phase 1"` | Written once per start, before any persona is brought up. The call timeout is at or below the need that agent-director's timing settings give, so an agent-director call can end in an error while its verb still acts. The server still starts and no value changes. Fix: with the operator's say-so, raise the setting in `config.json` and confirm it. See [The call timeout](#the-call-timeout). |
| `[slack] agent-director settings: agent_director_call_timeout_ms is <value>; its need is unknown: [pause] timeout_seconds holds <found>, a value that is not used, so pause's wait is not counted and the need without it is <need> ms; see the switch-over runbook in docs/migration.md, section "Switching over to agent-director Phase 1"` | Written once per start, in place of the line above, whatever the setting is. `[pause] timeout_seconds` holds a value that is not used (see below), so `pause`'s wait, and so the need, can't be known. The server still starts and no value changes. Fix: the operator gives it a positive whole number, or removes it for the 30 s default, then checks the setting against the need. See [The call timeout](#the-call-timeout). |
| `… launch after its bring-up retry failed: …`, `… working-directory retry failed: …`, `… handling its change from up to <outcome> failed: …`, `persona … not brought up: Slack bring-up threw: …`, `persona <step> failed: personas[<i>] …`, `persona-destination-hold: retry of held notices failed for persona=<key>: …`, `persona-destination-hold: notice failure callback threw for persona=<key>: …`, `unhandled rejection (process keeps running): …` | An internal error. The server keeps running. Report it as a bug, with the persona's lines around it. |

---

## A precheck failed: nothing was stopped

`stop --stop-bots` and `clean_restart` check agent-director before they stop
anything: they connect to it, then, for each persona in the last-applied
record (else `config.json`), or each named bot for `clean_restart <bot>…`,
read its instance `cscb_<key>` and, when it is
running, one line of its screen. A persona with no instance or a finished
one is skipped. When the check fails, the command stops nothing and exits 1.

- **Lines:** one line per persona it could not check, in configuration
  order, then the closing line:

  ```text
  <command>: precheck failed for persona "<name>" (key=<key>), session "slack_bot_<key>": <CLASS>: <description>
  <command>: nothing was stopped
  ```

  `<command>` is `stop --stop-bots` or `clean_restart`. `<description>` is
  agent-director's error name and its description, redacted and on one line
  (see [The server log](#the-server-log)). When it could not connect to
  agent-director at all, there is no per-persona line: it prints
  `[slack] <command>: agent-director initialization failed: <failure>`,
  then `<command>: nothing was stopped`. For `clean_restart`, a binary the
  startup gate refuses fails here too; `stop --stop-bots` fails here only on
  a refusal other than the client's too-old one (see
  [The two CLI commands on an old binary](#the-two-cli-commands-on-an-old-binary)).
- **Where:** on the terminal. `clean_restart` also writes them to
  `clean_restart.log` in the state directory. Neither command writes them to
  `server.log` or `startup-errors.log`.
- **Effect:** nothing was stopped: the server and every bot keep running as
  before. The check latches nothing, posts no notice and writes no record.
  A conflicting-labels note on an instance fails nothing on its own. Every
  persona is checked, even after one fails. Each of its two calls per
  persona is tried up to 3 times, 2 s apart, each call bounded by
  `agent_director_call_timeout_ms`.
- **Fix:** fix the cause the class names, below, then, with the operator's
  say-so, run the command again.

| Class | Meaning | Cause | Fix |
|---|---|---|---|
| `CONFLICT` | agent-director refuses the persona's tmux session because of a session conflict. | A session left over from an earlier launch, or another session, holds the persona's session name. | As under [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). |
| `UNUSABLE_NAME` | The tmux session name recorded on the persona's row can't be used. | agent-director's store was edited by hand. | As under [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice). |
| `CONFIG` | agent-director refuses its config file. The description starts `agent-director refuses its config file ~/.config/agent-director/config.toml:`. Not retried. | `~/.config/agent-director/config.toml` is malformed. | As under **agent-director refuses its config file** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `ENVIRONMENT` | tmux can't be used for the persona. | tmux is missing or not usable on the host. | As under **tmux isn't available** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `UNAVAILABLE` | agent-director didn't answer after 3 tries, 2 s apart. | It is unreachable, it timed out, or it gave an error name this agent-director client doesn't recognise. | As under [agent-director can't report a persona's state](#agent-director-cant-report-a-personas-state); a call that keeps timing out may need a longer call timeout ([The call timeout](#the-call-timeout)). |
| `UNCLASSIFIED` | An answer the check doesn't handle. | An `ErrInternal` that isn't an unusable session name; a store agent-director can't open (`ErrSchemaMismatch`, `ErrSchemaMigrationRequired`, `ErrStoreOpen`); `ErrSystemInstallDisappeared`; any other error name agent-director reports; or an answer the check gives no meaning: a STATE name other than `ErrSpawnNotFound`, a LAUNCH FAILURE or a DIRECTORY answer, from either call, or a GONE answer to the `get`. A GONE answer to the `read-pane` passes the persona. | Report the line to the operator as written; take no action on it. |

A passed check doesn't prove that the session running under a persona's
name is that persona's own: the teardown that follows acts only on the
persona's own launch.

## `stop --stop-bots` or `clean_restart` could not stop a persona

`stop --stop-bots` explicitly includes refused configured personas and may stop their sessions. `clean_restart --server` skips them in persona prechecks, teardown and relaunch expectations, still restarting the server when all entries are refused. Named restart uses the [refused-target rule](#clean_restart-bot-the-named-bots).

After a passed precheck, `stop --stop-bots` and `clean_restart --server`
stop the server, then tear their selected personas down in parallel: pause, wait up
to `exit_timeout` for the bot to exit, then force-kill.
`clean_restart <bot>…` leaves the server running and tears down only the
named bots, with one difference: a bot whose pause succeeds is never
force-killed. A `pause_in_progress` refusal means shutdown is underway, not complete: the CLI polls the old launch to finished/absent or a proven replacement; an unchanged live launch reaches the checked kill at `exit_timeout`, even when it is 0 (see
[`clean_restart <bot>…`: the named bots](#clean_restart-bot-the-named-bots)).
Once every persona's teardown has finished, the command reports each
persona in configuration order.

- **Failure line:** one per persona it could not stop:

  ```text
  <command>: could not stop persona "<name>" (key=<key>), session "slack_bot_<key>": <CLASS>: <description>
  ```

  `<command>` is `stop --stop-bots` or `clean_restart`. `<description>` is
  agent-director's error name and its description, redacted and on one line
  (see [The server log](#the-server-log)); a CONFIG one starts
  `agent-director refuses its config file ~/.config/agent-director/config.toml: `.
  The line has no `[slack]` prefix.
- ***Kill failed* after it:** when the force-kill failed because
  agent-director could not end the worker, or failed in any way after an
  earlier try named a process that outlived the kill, the failure line is
  followed by the *Kill failed* text, led by
  `persona "<name>" (key=<key>) (CLI teardown, <command>): ` and ending
  `The CLI does not retry this kill: once the worker is ended, run the
  command again.` The worker may still be running.
- ***Process outlived kill*:** a persona whose force-kill ended as a
  success after an earlier try named a surviving process counts as stopped.
  It gets no failure line and is not counted; the *Process outlived kill*
  text is printed instead, led the same way and ending `This persona's
  teardown has finished; nothing in CSCB checks this process again.` It
  changes no exit status, and on `clean_restart --server` the server is
  started as usual.
- **Last line:** when at least one persona could not be stopped, after
  every persona's lines (for `clean_restart --server`, after the restart's
  outcome, below; for `clean_restart <bot>…`, after each stopped bot's
  relaunch line):

  ```text
  <command>: could not stop <N> persona(s); rows are never deleted, so running the command again is safe
  ```
- **Where:** every line is printed on the terminal (stderr) once;
  `clean_restart` also writes it to `clean_restart.log`. The failure lines
  and the two notice texts are also appended to `server.log` in the state
  directory (the command writes it, timestamped and rotated as the server
  does; the server is stopped, except under `clean_restart <bot>…`) and
  recorded in `startup-errors.log`, one entry per persona:
  `cli-teardown-failed` for a failure line alone,
  `persona-kill-failed` for a failure line and its *Kill failed* text (both
  on one line), `persona-kill-survivor` for a *Process outlived kill* text.
  The last line goes to neither file. A `server.log` write
  that fails prints one `[slack] <command>: could not append a line to
  server.log: …` line (on the terminal for `stop --stop-bots`, in
  `clean_restart.log` only for `clean_restart`); a `startup-errors.log`
  write that fails prints `[<time>] [startup-errors] WARNING: could not
  write to <path>: …` on the terminal (both under
  [Other lines you may see](#other-lines-you-may-see)). Neither changes the
  print, the other file or the exit status.
- **Effect:** both commands exit 1. `stop --stop-bots` never starts the
  server: it stays stopped. `clean_restart --server` then decides whether
  to start it (below). Under `clean_restart <bot>…` the server keeps
  running and relaunches the bots it can. Every row is kept. Nothing is
  posted to Slack, and the command itself holds or latches nothing.
- **Fix:** fix the cause the class names, below. When a *Kill failed* text
  follows the line, a human deals with the worker by following the
  "Operator actions" section of agent-director's README; this skill
  describes no step of it and takes none. Then, with the operator's say-so,
  run the command again.

| Class | Meaning | Cause | Fix |
|---|---|---|---|
| `UNAVAILABLE` | agent-director didn't answer, or couldn't act right now. A read of the instance fails at once; a force-kill fails after 3 tries, 2 s apart, with a read before each further try. | It is unreachable or timed out; or the force-kill could not end the worker (`ErrTmuxKillFailed`, with the *Kill failed* text after the line) or tmux did not answer (`ErrTmuxUnresponsive`); or it gave an error name this agent-director client doesn't recognise. | As under [agent-director can't report a persona's state](#agent-director-cant-report-a-personas-state); a call that keeps timing out may need a longer call timeout ([The call timeout](#the-call-timeout)). For a *Kill failed* text, see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice). |
| `CONFLICT` | agent-director refused the pause or the force-kill because of a tmux session conflict; no further force-kill follows. | A session left over from an earlier launch, or another session, holds the persona's session name. | As under [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice). The command holds nothing. |
| `UNUSABLE_NAME` | The tmux session name recorded on the persona's row can't be used. | agent-director's store was edited by hand. | As under [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice). The command holds nothing. |
| `CONFIG` | agent-director refuses its config file, at any step or at the read before a further force-kill. No further force-kill follows. | `~/.config/agent-director/config.toml` is malformed. | As under **agent-director refuses its config file** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `ENVIRONMENT` | tmux can't be used for the persona. | tmux is missing or not usable on the host. | As under **tmux isn't available** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own). |
| `GONE` | The force-kill answered that the persona's tmux session is already gone (`ErrTmuxSendKeys`, `ErrTmuxCaptureFailed`). A force-kill should not give this answer, so the command cannot confirm that the bot stopped. | Not known from the line. | Report the line to the operator as written; take no action on it. The one-line `read-pane` check under [Listing instances](#listing-instances), with its caveats, is read-only. |
| `UNCLASSIFIED` | An answer the teardown doesn't handle. | An `ErrInternal`; a store agent-director can't open (`ErrSchemaMismatch`, `ErrSchemaMigrationRequired`, `ErrStoreOpen`), never retried; any other error name agent-director reports. | Report the line to the operator as written; take no action on it. |
| `STATE`, `DIRECTORY`, `LAUNCH_FAILURE` | An answer to the force-kill, or to a read of the instance, that does not fit it. | Not known from the line. | Report the line to the operator as written; take no action on it. |

**How the pause and the force-kill decide.** Both commands share this one
bot teardown, and the other personas are still torn down when one fails.

- **A refused pause leads on to the force-kill**, the row kept, when the
  session is already gone; when agent-director keeps not answering (the
  pause is tried 3 times, 2 s apart); when the bot is still launching (its
  instance is `pending`, for example at a launch dialog; it stays `pending`
  until agent-director marks it `missing`, which the running server's checks
  do from `pending_grace_seconds` after its launch's start, see
  [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice));
  when the pause times out (agent-director waits up to its
  `[pause] timeout_seconds` for the bot to exit, and the default call timeout
  covers that wait, see [The call timeout](#the-call-timeout)); and for any
  reason not listed next.
- **A refused pause fails the persona at once**, with no force-kill, on a
  tmux session conflict (the session may not be the bot's own), an unusable
  recorded tmux session name (the command puts no hold on the persona; only
  the server does that), tmux unavailable, an agent-director internal
  error, or a refused config file (the error names
  `~/.config/agent-director/config.toml`).
- **The force-kill** (after an escalated pause, or when the exit wait expires)
  ends the bot's session and keeps its row. An underway shutdown first gets
  the bounded wait for exit or a proven replacement; if neither is established,
  `exit_timeout` leads to checked kill, with no polling wait at zero. Under
  `clean_restart <bot>…`, an actually completed pause never leads to force-kill.
  No force-kill ever removes a row. The persona counts as stopped when the force-kill
  succeeds (through an agent-director older than Phase 1, which only `stop --stop-bots` reaches,
  that is a plain success), when agent-director finds no instance for it,
  or when the read before a further try finds the instance ended, missing
  or gone (no further force-kill is made). If a force-kill answer names a
  process that outlived it and the tries later end in success, the persona
  counts as stopped, with a *Process outlived kill* text and no change to the
  exit status. If the tries end in failure, the persona fails; the failure
  text includes the earlier survivor description.
- **A force-kill is tried again** (up to 3 tries, 2 s apart, a read of the
  instance before each further try) when agent-director doesn't answer in
  time, answers that it could not end the worker or that tmux did not
  answer, or answers with an error name the client doesn't recognise. A read
  that fails for any reason but the config file lets the try go ahead. If
  the last try fails, the persona fails.
- **A force-kill fails the persona at once** on a tmux session conflict (a
  session left over from an earlier launch of the bot included; the error
  names the session), tmux unavailable, an unusable recorded session name,
  `GONE`, an internal error, an error about agent-director's store or
  another error that doesn't fit a force-kill, or a config-file refusal at a
  try or at the read before a further try. `GONE` differs from a refused
  pause, where the same answer leads on to the force-kill, and from a read
  that finds the instance gone, which counts as stopped.
- **A held persona is stopped too.** The server may be holding a persona for
  a human; `stop --stop-bots` and `clean_restart` still stop it, since
  running them is a human's deliberate action. For a bot whose launch has no
  recorded start, the force-kill ends no session.

**How long a teardown can take.** Personas are torn down in parallel. Each
persona's teardown takes at most the sum of the read of its instance, the
pause (up to 3 tries, 2 s apart), the wait for the bot to exit (up to
`exit_timeout` seconds, then one last read) and the force-kill (up to 3
tries, 2 s apart, with one read before each further try). Each
agent-director call takes at most `agent_director_call_timeout_ms` (see
[The call timeout](#the-call-timeout)).

Only some steps print lines of their own: the force-kill's try, read and
end lines (under [A kill that is tried again](#a-kill-that-is-tried-again))
and `[slack] teardownBots: pause failed for persona <ref> — escalating to
kill: …`. A failure line with no kill lines before it came from the state
read, the pause or the poll, which print nothing of their own. These lines
are on the terminal for `stop --stop-bots`, in `clean_restart.log` for
`clean_restart`.

**`clean_restart --server`'s restart after a failed teardown.** While
agent-director answers, a persona it could not stop never leaves every bot down. Once every persona's lines are out,
`clean_restart --server` checks that agent-director answers: one list of CSCB's
instances, up to 3 tries, 2 s apart, any error a failed try. Each failed
try writes one line to `clean_restart.log` only:

```text
[slack] clean_restart: agent-director answer check: list try <n> of 3 failed: <CLASS>: <description>
```

- **agent-director answered:** `clean_restart.log` shows
  `[slack] clean_restart: agent-director answers — starting server after the failed teardown`,
  then `[slack] clean_restart: starting server`, and the server is started
  as at any start. In `server.log`, look for the new start and each
  persona's own lines (`grep -F '(key=<key>)'`): its clean-up of old
  instances deletes no row, so every row is kept, the ones the command could
  not stop included; the new server keeps a configured persona's own
  instance that is still running, the one the command could not stop
  included, and brings up the others. When the start lists its instances,
  before its clean-up ends any of them, a persona whose own row has
  conflicting labels, or reads pending with no launch start, is held for a
  human, and that start ends none of its instances (see
  [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice));
  a persona whose launch meets a tmux session conflict is held (see
  [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)).
  A start that fails prints
  `[slack] clean_restart: start failed with exit code <n>` on the terminal
  and records no `clean-restart-not-restarted` entry; the reason is in
  `server.log`.
- **agent-director did not answer:** the server is not started, so nothing
  starts on top of bots the command could not reach. One alert for the run
  is printed, appended to `server.log` and recorded as one
  `clean-restart-not-restarted` entry (below). With more than one persona,
  each is named as `persona "<name>" (key=<key>), session
  "slack_bot_<key>": <CLASS>`, separated by `; `.

Either way the last line follows and the exit is 1. Rows are never deleted,
so running `clean_restart` again once the cause is fixed is safe. The check
adds at most 3 agent-director calls and two 2 s waits after the teardown.

Read-only checks:

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
grep -h -E 'could not stop persona|\(CLI teardown, ' "$STATE"/server.log.* "$STATE"/server.log 2>/dev/null | sort
grep -h -E '\[(cli-teardown-failed|persona-kill-failed|persona-kill-survivor|clean-restart-not-restarted)\]' "$STATE"/startup-errors.log
grep -h -E 'teardownBots|clean_restart' "$STATE"/clean_restart.log | tail -n 60
agent-director get --instance-id cscb_<key>
```

The classes only these commands write:

| Class | Cause | Fix |
|---|---|---|
| `cli-teardown-failed` | `stop --stop-bots` or `clean_restart` could not stop a persona, and no *Kill failed* text follows its line. The entry is the failure line. | Fix the cause its class names, above, then run the command again. |
| `clean-restart-not-restarted` | `clean_restart --server` could not stop at least one persona, and agent-director did not answer the check after the teardown, so the server was not started. One entry per run: `clean_restart: could not stop persona "<name>" (key=<key>), session "slack_bot_<key>": <CLASS>[; persona …]; agent-director did not answer, so the server was not started: start it once agent-director answers`, naming each persona it could not stop with its session and class. The server, and every bot the teardown did stop, stays down. | Confirm agent-director answers: `agent-director version`, and the list under [Listing instances](#listing-instances). Once it does, with the operator's say-so, start the server: `claude-slack-channel-bots start`. Each failed persona's own line says why it could not be stopped; fix that as above. |

The same commands' `persona-kill-failed` and `persona-kill-survivor` entries
are described under
[A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice).

## `clean_restart <bot>…`: the named bots

A named [refused persona](#persona-agent-refused) resolves as a configured target. After the ordinary target/server/restart-enabled checks, the command prints its full stored refusal to the terminal and `clean_restart.log`, touches no session for it and returns nonzero after supported peers finish. A refused-only list makes no agent-director client or named call. The teardown and relaunch waits below apply only to supported targets.

`clean_restart` needs one of two forms: `clean_restart --server` (stop the
server and every supported persona, then start the server) or
`clean_restart <bot name or key> [<bot name or key>…]` (restart only those
bots; the server keeps running and relaunches them). The list form, in
order: loads the configuration as `--server` does and finds each name (a
bot named twice counts once; configuration order); needs a running server
and a `session_restart_delay` other than `0`; connects to agent-director
and runs the precheck over the named supported personas only
([A precheck failed: nothing was stopped](#a-precheck-failed-nothing-was-stopped));
tears those supported personas down as under
[`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona);
then waits for each stopped bot to read live again. It never stops the
server, starts nothing, checks no answer and raises no
`clean-restart-not-restarted`.

- **Next life:** a successful bot pause can leave its row `ended` or `missing`, with its native session kept for resume. A `missing` row alone does not establish a successful pause. Once a bot's pause has ended it, a live row is the bot's
  next life, launched by the server: it counts as stopped and is never
  killed. A bot whose pause succeeds is never force-killed, whatever
  `exit_timeout` is. A `pause_in_progress` refusal instead waits for row evidence and can reach the checked kill at the bound. A row
  with a launch start other than the one read before the
  pause counts the same, at a poll or between force-kill tries; after `pause_in_progress`, the initial launch start must be known to prove replacement (both under
  [Other lines you may see](#other-lines-you-may-see)).
- **The wait:** up to 90 s, or `session_restart_delay` plus 30 s if that
  is longer. A bot that exits cleanly is relaunched about 3 s after its
  row reads `ended`. A force-killed bot, one relaunched within
  `session_restart_delay` of its last clean-exit relaunch, or one with
  launch failures on record comes back only after the full (backed-off)
  delay. A force-killed bot counts as relaunched only after a read of its
  row as finished or absent, then a live one, or a live read with a new
  launch start.
- **Where:** every line below but the first is on the terminal (stderr)
  and in `clean_restart.log`. The teardown's own lines go where they go
  under `--server`.
- **Exit:** `0` only when every named bot was seen live again; `2` for
  the usage line; `1` otherwise. After a bot that could not be stopped,
  the relaunch lines come first, then the `could not stop <N> persona(s)`
  last line.
- **Calling bot:** a list naming the bot it runs from ends the command with
  that bot's session. The server still relaunches the bot; nothing is
  printed about it. `--server` run from a bot is worse:
  [The server and every bot are down after `clean_restart --server` run from a bot](#symptom-the-server-and-every-bot-are-down-after-clean_restart---server-run-from-a-bot).

`<bot>` below is `persona "<name>" (key=<key>), session "slack_bot_<key>"`,
and `<s>` is the wait in seconds.

| Line | Meaning and cause | Fix |
|---|---|---|
| `Usage: claude-slack-channel-bots clean_restart --server, or claude-slack-channel-bots clean_restart <bot name or key> [<bot name or key>…]` (terminal only, exit 2) | No argument, `--server` with anything else, any other argument starting with `-`, or an empty argument. Nothing was loaded or stopped. | Run it again with one form. After an upgrade, from a terminal: `--server`. From a bot, name only other bots. |
| `clean_restart: argument <n> names no persona in the running configuration (declared: <personas>); nothing was stopped` (exit 1) | The `<n>`th argument is no persona's name or key in the configuration the server runs (the last-applied record, else `config.json`). It is never repeated, in case a token was typed there; `<personas>` is `none` when none is declared. | Use a name or key from the list; quote a name with spaces. |
| `clean_restart: no server is running, so nothing would relaunch the named bots; nothing was stopped. Run clean_restart --server from a terminal (not from a bot's session), or start, instead` (exit 1) | `STATE_DIR/server.pid` is absent or stale, read as `stop` reads it. | With the operator's say-so, `claude-slack-channel-bots start`, which brings up every bot, or `clean_restart --server` from a terminal. |
| `clean_restart: session_restart_delay is 0, so the server would not relaunch the named bots; nothing was stopped. Run clean_restart --server from a terminal (not from a bot's session) instead` (exit 1) | Auto-restart is off in the applied configuration, so a stopped bot would stay down. | With the operator's say-so, `clean_restart --server` from a terminal. For the list form later, set a non-zero `session_restart_delay`, confirm the change, and restart the server: the running server keeps the value it started with. |
| `clean_restart: <bot> was relaunched by the server` | The bot was stopped and its row reads live again. | Nothing. |
| `clean_restart: <bot> was stopped but not seen relaunched within <s> s; the server relaunches it on its own schedule: see server.log` (exit 1) | The bot was stopped, but its row did not read live within the wait: its relaunch waits the full, possibly backed-off, delay, or something holds it. | Read its lines in `server.log` (`grep -F '(key=<key>)'`): a hold or *Cannot launch* notice, a bring-up retry, or a launch failure. Follow that entry. Otherwise wait for the server's relaunch; don't start the bot by hand. If `session_restart_delay` was changed from `0` since the server started, the server won't relaunch it: restart the server (`clean_restart --server` from a terminal). This is a known limitation: the command reads the last-applied record, while the running server keeps its start-time value. |
| `clean_restart: <bot> was not running, so nothing was stopped; the server has launched it since` | The bot had no instance or a finished one, so the teardown stopped nothing, and it reads live now. | Nothing. |
| `clean_restart: <bot> was not running, so nothing was stopped, and was not seen launched within <s> s; the server launches it on its own schedule: see server.log` (exit 1) | As above, but not live within the wait. | As for `not seen relaunched`. |

Read-only checks:

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
grep -h -E 'teardownBots|clean_restart' "$STATE"/clean_restart.log | tail -n 60
grep -h -F '(key=<key>)' "$STATE"/server.log | tail -n 40
agent-director get --instance-id cscb_<key>
```

## The server refuses the agent-director binary at start

The startup gate reads the version of the system-installed `agent-director`
binary before anything else runs. A binary that is too old stops the start:
`start` prints its `Server failed to start` block, and the refusal is one
timestamped line in `startup-errors.log` and the same line in `server.log`:

```text
[<timestamp>] [<class>] <message>
```

Nothing was launched, killed or deleted, no persona was brought up, and
nothing was posted to Slack. Running agent-director instances are left as
they were. For both classes, this CSCB release and agent-director Phase 1
are installed together, through the docs/migration.md section "Switching over to
agent-director Phase 1": its `state.db` backup and restarts come with the
install. The section opens with the block
["Arrived here from a startup refusal?"](../../docs/migration.md#arrived-here-from-a-startup-refusal),
which says what a refused operator does, in order; tell the operator to
follow that block. A bot or this skill never changes the agent-director
install itself, and never starts the server on its own after a refusal. A
running server can stop on the same two classes; that stop is not a
switch-over case and has its own remedy, under
[Found while the server was running](#found-while-the-server-was-running).

Use the maintained [startup-refusal instructions](../../docs/migration.md#arrived-here-from-a-startup-refusal) for the prerequisite restoration and coordinated installation. On a host already running 0.12.0 or later, check the resolved CLI path, version and `config_dir` as that block directs. Do not repeat the switch-over steps here.

### `ad-below-phase1-floor`

The binary is below CSCB's Phase 1 floor. The line names the version found,
the version required (the Phase 1 release or later, its release candidates
included), the binary path, that the startup check found it, and the docs/migration.md
section "Switching over to agent-director Phase 1". It has no
install-skill block.

- **Cause:** the released client admits the unsupported development placeholder
  `0.0.0-dev` above any minimum, but CSCB's numeric 0.12.0 floor refuses it.
  This class remains reachable at startup, persona-client construction and
  runtime re-check. Ordinary 0.10.0/0.11.0 releases and 0.12.0 release
  candidates fail the client's 0.12.0 minimum first as
  `ad-system-install-too-old`. Older or malformed values resolved by an
  injected or stale client are defensive guard cases, not normal admission
  by the released client. A bare `dev` is refused by native resolution as
  `ad-system-install-unreachable` (reason `unparseable-version`).
- **Fix:** the operator follows the block "Arrived here from a startup
  refusal?" of the docs/migration.md section "Switching over to agent-director
  Phase 1" (above); the runbook's step 10 starts the new server. The block is
  ["Arrived here from a startup refusal?"](../../docs/migration.md#arrived-here-from-a-startup-refusal);
  the new CSCB is started only as
  [step 10](../../docs/migration.md#step-10-start-the-new-cscb) starts it.

### `ad-system-install-too-old`

The binary is below the agent-director client's own minimum. The line names
the version found, the version the client requires (its minimum, which the
client reports), that this CSCB release needs CSCB's Phase 1 floor or later
(release candidates included), the binary path, that this CSCB release and
agent-director Phase 1 are installed together, and the
docs/migration.md section "Switching over to agent-director Phase 1". It ends with the
install-skill block (the `install-cscb` skill's URL, target path and
command); that skill names the same section and runs nothing for this
class.

- **Cause:** the system-installed binary is older than the minimum that
  the npm `agent-director` client CSCB depends on accepts.
- **Fix:** the operator follows the block "Arrived here from a startup
  refusal?" of the docs/migration.md section "Switching over to agent-director
  Phase 1" (above); the runbook's step 10 starts the new server. The block is
  ["Arrived here from a startup refusal?"](../../docs/migration.md#arrived-here-from-a-startup-refusal);
  the new CSCB is started only as
  [step 10](../../docs/migration.md#step-10-start-the-new-cscb) starts it.

### Found while the server was running

A running server re-checks the agent-director binary every 120 s, on its own
timer: `health_check_interval` `0` turns off the health check, not this
re-check. A binary that fails either check above stops the server with a
non-zero exit. `startup-errors.log` and `server.log` get one line of the
same class, `ad-below-phase1-floor` or `ad-system-install-too-old`. It
names the versions and the binary path as at start, but says:

```text
found by a runtime re-check while the server was running, so the server stopped
```

in place of the floor entry's "found by the startup check" (for the too-old
entry, right after the binary path), and it points here instead of to the
docs/migration.md section or the install skill. The floor entry ends:

```text
Note: this CSCB release requires agent-director Phase 1 or later; see the debug skill (skills/debug-slack-channel-bots/SKILL.md), section "Found while the server was running", for what to do.
```

and the too-old entry ends:

```text
This CSCB release and agent-director Phase 1 are installed together; see the debug skill (skills/debug-slack-channel-bots/SKILL.md), section "Found while the server was running", for what to do.
```

with no install-skill block after it. `server.log` then shows
`[slack] Shutting down: the runtime version re-check refused the agent-director binary (see startup-errors.log)`
and, last, `[slack] Shutdown complete` (or, if the shutdown hung,
`[slack] Shutdown did not complete within 30 s — exiting with code 1`; a
shutdown that hung with nothing left open ends with neither line, still with
exit code 1).

- **Cause:** the agent-director binary the server finds is not the one the
  running server started with: it was swapped, while the server ran, for an
  older build or one that fails the check (such as a `0.0.0-dev`
  development build). The server finds
  `$HOME/.config/agent-director/bin/agent-director` first, then the first
  `agent-director` on `PATH`.
- **What the stop did not do:** the shutdown made no agent-director call. No
  bot was killed, paused or deleted, and every agent-director row is as it
  was: the bots keep running, but nothing serves them until the server is
  back. Nothing was posted to Slack.
- **A stop while the server was still starting:** the start's clean-up of
  old instances ends early. It makes no further agent-director call, what it
  already did stands, and it deletes no row. Its last `reconcileOrphans`
  line is its summary, after either its `the server began shutting down —
  the sweep stops` line or, when a clean-up kill's own re-check found the
  binary, that kill's `kill tries for <row> (start sweep) were stopped: the
  version re-check decided that the server stops; …` line, never both. An
  answer that comes in after the stop is not acted on: no persona is held,
  no outage is raised and nothing is cleared (see
  [A server start's clean-up of old instances](#a-server-starts-clean-up-of-old-instances)).
  No later start step runs, and no persona is brought up.
- **A stop while the start was launching personas:** no persona still
  waiting for its turn to launch is launched. Each logs
  `[slack] startupSessionManager: not launching "<name>" (key=<key>) — the server has begun shutting down; no agent-director call, counted in no summary count`
  and is counted in none of the start summary's counts, never as failed. A
  launch already under way is not interrupted.
- **Fix:** a human's. A bot or this skill never changes the agent-director
  install itself, and never starts the server without the operator's
  say-so.
  1. **Check the binary.** The server finds
     `$HOME/.config/agent-director/bin/agent-director` first, then the first
     `agent-director` on `PATH`. Take the binary path the startup-errors
     entry names and run `<path> version`, as the workers' user in the bot
     server's launcher environment.
  2. **Then either put agent-director Phase 1 back, or roll back.**
     - To put agent-director Phase 1 back as the binary the server finds:
       every agent on the host and every long-running agent-director
       process (`agent-director serve` included) is stopped before that
       binary change and started again after it. CSCB's own bots, which
       the stop left running, are stopped by a human through the item
       "Stopping a set of agents before a binary change" in the "Operator
       actions" section of agent-director's README; this skill names no
       command for it. Once the server finds Phase 1, start CSCB.
     - If the host is being rolled back, follow
       ["Rolling back the switch-over"](../../docs/migration.md#rolling-back-the-switch-over),
       which starts the previous CSCB.

  Installing agent-director Phase 1 migrated agent-director's store, so
  never reinstall the old CSCB onto it.
- **At the restart in step 4 of "Rolling back the switch-over":** an agent
  that could not be stopped still runs, so put nothing back and don't follow
  the rollback runbook again. The new CSCB stays stopped until
  agent-director has dealt with that agent (as rollback step 4 says); then
  this remedy applies.

### The two CLI commands on an old binary

`stop --stop-bots` and `clean_restart` connect to agent-director before they
stop anything. They treat the two classes differently:

| Binary | `stop --stop-bots` | `clean_restart` |
|---|---|---|
| Client-admitted development placeholder `0.0.0-dev`, below CSCB's numeric floor (`ad-below-phase1-floor` at start) | Works as usual: it makes no version check of its own, so the precheck and the teardown run through that binary and every bot is stopped. | Stops nothing: its connection runs the same checks as the server's start and fails (see [A precheck failed: nothing was stopped](#a-precheck-failed-nothing-was-stopped)). Exit 1. |
| Below the client's own minimum (`ad-system-install-too-old`) | Stops the server only, as below. Exit 1. | Stops nothing, as above. Exit 1. |

Only the client-admitted development placeholder can reach teardown below
CSCB's floor. On ordinary older releases or 0.12.0 release candidates,
`stop --stop-bots` stops only the server; end workers with the compatible
previous CLI as the coordinated switch-over runbook directs. Every row
must be non-live and every worker stopped before the installer runs.

`bun run install-check` passes the client-admitted development placeholder
`0.0.0-dev` below CSCB's Phase 1 floor only with a `note`: the version found and CSCB's floor (its
release candidates included), that the server refuses to start on it until
agent-director Phase 1 is installed, and the docs/migration.md section
["Switching over to agent-director Phase 1"](../../docs/migration.md#switching-over-to-agent-director-phase-1)
(see
[Checking your agent-director install](../../docs/agent-director.md#checking-your-agent-director-install)).
The note names no command. A binary that passes
with it is still refused at start as `ad-below-phase1-floor`. The operator
follows that section; this skill runs nothing for the note.

**`stop --stop-bots` on a binary the client refuses as too old.**

- **Lines** (terminal only):

  ```text
  [slack] stop --stop-bots: agent-director initialization failed: agent-director startup gate failed (ad-system-install-too-old): <too-old message>
  <the server stop's own lines>
  stop --stop-bots: only the server was stopped; every worker and row was left as it is
  ```

  The too-old message is the one described under
  [`ad-system-install-too-old`](#ad-system-install-too-old): it names the
  version found, the version required and the docs/migration.md section "Switching
  over to agent-director Phase 1".
- **Meaning:** no agent-director call could be made, so only the server was
  stopped. No bot was checked, paused or killed, and every bot and its
  agent-director row is as it was. The command exits 1 whatever the server
  stop did, and whether or not the configuration could be loaded. The server
  stop's lines tell whether the server is really down: `[slack] Server
  stopped.`, `[slack] Server killed.` or `server is not running` mean it is;
  `[slack] Warning: server did not die after SIGKILL.` means it is still
  running, though the last line still prints; `[slack] Could not read PID
  file: …` means the PID file could not be read, so the server's state is
  unknown.
- **Cause:** the system-installed binary is older than the minimum the
  agent-director client accepts.
- **Fix:** the operator follows the docs/migration.md section "Switching over to
  agent-director Phase 1". A bot or this skill never changes the
  agent-director install itself.

---

## agent-director's timing settings

agent-director keeps nine timing settings in the `[tmux]` table of
`~/.config/agent-director/config.toml`. The file is agent-director's; CSCB only
reads it, from the HOME the server process runs in (not a persona's
directory). The docs/agent-director.md section "agent-director's timing settings" lists the
nine keys and their defaults.

- **When the server reads it:** once at start, after the agent-director
  version check passes and the configuration is loaded, before any persona
  is brought up, then every 120 s with the binary re-check, whatever
  `health_check_interval` is (`0` included). Each read follows the binary
  re-check, and the next re-check starts 120 s after the previous one ends,
  so reads are 120 s plus the re-check's run time apart (up to its 30 s time
  limit when the binary doesn't answer). A change to the file is used within
  about 120 s, with no restart.
- **The default rule:** a missing file, a missing key or `0` means
  agent-director's default for that key. Other tables and keys are ignored,
  so a misspelt key leaves its default in force.
- **The values line:** the server's first accepted read (a missing file
  counts) writes the nine `[tmux]` values it uses to `server.log`, and so
  does each later accepted read that changes any of the nine:

  ```text
  [slack] agent-director settings: the [tmux] values in effect from "<path>": pending_grace_seconds <n> s, stopping_window_seconds <n> s, starting_session_seconds <n> s, sweep_budget_seconds <n> s, query_timeout_ms <n> ms, action_timeout_ms <n> ms, create_timeout_ms <n> ms, pipe_close_wait_ms <n> ms, kill_exit_wait_ms <n> ms
  ```

  Each `<n>` is the value in effect after the default rule, so a missing
  key or `0` shows its default. A read that changes nothing, a change of
  `[pause] timeout_seconds` alone and a refused read write no values line.
  Nothing goes to `startup-errors.log` or Slack. A refused read keeps the
  values in effect, so the last values line in `server.log` since the
  server started shows what it uses now.
- **A refused read.** The server refuses the whole file when:
  - the server can't find its home directory;
  - the file exists but can't be read (it's a directory or not a regular
    file, it's over the server's own 64 KiB limit, or a permission or I/O
    error), isn't valid UTF-8 (its bytes are never replaced) or isn't valid
    TOML;
  - `tmux` is there but isn't a table;
  - one of the nine keys holds a string, a float (`60.0` included: write
    whole numbers without a decimal point), or any other non-integer;
  - one of them is negative;
  - one of them is larger than 2^63 − 1 (9223372036854775807), the largest
    whole number agent-director can hold;
  - `starting_session_seconds` is below 60 or `stopping_window_seconds` is
    below 30 (after the default rule, so a missing key or `0` is checked as
    its default);
  - `pending_grace_seconds` is below its minimum, which depends on two other
    keys: take `create_timeout_ms` plus `pipe_close_wait_ms`, turn it into
    whole seconds (rounding up) and add 20; the minimum is that, or 30 if 30
    is larger. At the defaults it is 30. With `create_timeout_ms` 40000, it
    is 61, so the default 60 (from a missing key or `0`) is refused too.
- **What a refused read does:** nothing changes. The server keeps the values
  of the last read it accepted (the defaults, if it has accepted none since
  start) and writes one line to `server.log`, at the first refused read. The
  refused reads after it write nothing; the next accepted read ends the run,
  so a later refusal logs again. Nothing goes to `startup-errors.log` or
  Slack, and the server keeps running. The line:

  ```text
  [slack] agent-director settings: the read of "<path>" was refused: <reason>; <kept> stay in effect until a read is accepted
  ```

  `<path>` is the file the server read (`~/.config/agent-director/config.toml` when
  it couldn't find its home directory). `<kept>` is `the defaults` or `the
  values of the last accepted read`. `<reason>` names the first broken rule,
  in the key order of the table in `docs/agent-director.md`: for example
  `[tmux] stopping_window_seconds is 10, below its minimum of 30`,
  `[tmux] query_timeout_ms is not an integer (it is a string)`,
  `[tmux] action_timeout_ms is too large for agent-director`,
  `[tmux] pending_grace_seconds is missing, so its default 60 applies, below its minimum of 61, which create_timeout_ms 40000 and pipe_close_wait_ms 100 set`,
  `it is not valid TOML (at line <L>, column <C>)`,
  `it is not valid UTF-8`,
  `it cannot be read (<errno code, or "not a regular file">)` (or bare
  `it cannot be read` when the failure has no errno code),
  `it is larger than the 64 KiB limit` or
  `the home directory cannot be found`. It never quotes the file's text.
- **How to check:** start from the last values line in `server.log`: it
  shows the values in effect and the path read. Then read the file at
  `<path>` and compare the `[tmux]` table with the rules above. The reason names only the first broken rule, so
  check the others too.
- **Fix:** the operator's. This skill never edits the file. Once the file is
  fixed, the server picks it up within about 120 s, with no restart.
- **Who decides:** agent-director's own answers always decide. The server's
  reading of the file never overrides what agent-director does or reports.
- **What `pending_grace_seconds` sets on the server's side:** when ordinary
  retries begin reconciling a pending instance with AD, counted from its
  launch start. The held-launch bound is the later of 5 minutes and
  `pending_grace_seconds` plus 60 s. At the bound, the server reports
  *Session not starting*, or checks and aborts its own stuck launch once.
  Startup dialogs receive no automatic answer. Settings changes are read
  within about 120 s. See [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice).

### The call timeout

`agent_director_call_timeout_ms` in `config.json` (default 60000 ms) bounds
how long CSCB waits on each agent-director call it makes for a persona. A call
that runs past it ends in an error while agent-director may still be carrying
out the verb. A launch that times out this way is followed by one read of the
persona's row and is never launched over (see
[A launch that timed out](#a-launch-that-timed-out)). The server takes it from the configuration its start runs;
`stop --stop-bots` and `clean_restart` take it from the last-applied record
(else `config.json`), and `stop --stop-bots` uses the default when it can't
read that configuration.

- **When the server checks it:** once per start, right after it reads
  agent-director's settings and before any persona is brought up. It writes
  at most one of the two lines in
  [Other lines you may see](#other-lines-you-may-see), never refuses to start
  and changes no value. It doesn't check again until the next start.
- **How to check:** compare the setting in effect (the last-applied record's
  value, else `config.json`'s, else 60000) with the need. The need is the
  largest ceiling among the verbs CSCB calls, computed from the host's
  `[tmux]` values and, for `pause`, `[pause] timeout_seconds`, plus 15 s. The
  docs/agent-director.md section "Sizing the agent-director call timeout", under
  "agent-director's timing settings", has the formulas. At agent-director's defaults the need is
  54000 ms, set by `pause` (9 s plus its 30 s wait, plus 15 s). With
  `create_timeout_ms` 40000 (with `pending_grace_seconds` 61) it is 60900 ms,
  set by the launch ceiling that `resume`, a spawn with reuse and a plain
  spawn share (the line names `resume/spawn-with-reuse/plain-spawn`); with
  `[pause] timeout_seconds` 60 it is 84000 ms. The setting must be greater
  than the need.
- **`[pause] timeout_seconds` values that are not used:** `0`, a negative
  number, a number above 2^63 − 1, any value that isn't a whole number, or a
  `pause` that isn't a table. A missing file, table or key means 30 s. `<found>`
  in the line gives the number, or the kind of value, never the file's text.
- **Fix:** the operator's. With the operator's say-so, raise
  `agent_director_call_timeout_ms` in `config.json` above the need and confirm
  the change (see [Confirming a pending change](#confirming-a-pending-change)).
  `stop --stop-bots` and `clean_restart` use it at once; the server uses it at
  its next start or a `clean_restart --server`. For an unused
  `[pause] timeout_seconds`, the operator gives it a positive whole number
  or removes it. This skill
  never edits `config.toml`.

---

## Configuration rejections

`config.json` (in the state directory) is checked at a start only when there
is no last-applied record (`config.json.last-applied`, see
[The last-applied record](#the-last-applied-record)): a fresh install
without an authority. An existing authority must be preserved during recovery. Except for [missing or unsupported agent declarations](#persona-agent-refused), the
first violation stops the start before any persona is brought up: nothing
connects to Slack and nothing is launched. Credentials content and whether
directories exist are never checked here; those are bring-up checks with the
classes above.

An ordinary start runs the recorded applied configuration, so restarting does not apply a `config.json` edit. A refused start may read that file as separately preserved input for [reviewed recovery](#reload-shared-recovery).

The running server still
checks an edit (a missing `config.json` included), within about 5 s once a start's bring-up is done (see
[The last-applied record](#the-last-applied-record)). If the edit breaks a whole-file rule, it
writes the error as one `INVALID:` line to `config.json.pending` and logs it
once per new pending review under [`reload-invalid`](#reload-invalid) in
`server.log`; unchanged checks are quiet, and confirmation follows the
sequences in that entry. Nothing is applied.

The error is the same message
as in the tables below. To apply an
edit, confirm it (see [Confirming a pending change](#confirming-a-pending-change)).

```text
[slack] reload-invalid: the pending configuration is invalid and nothing will be applied: <loader error> (preview in "<path>/config.json.pending")
```

**Where a whole-file refusal shows.** The server logs one line to `server.log` and exits 1, and
`start` repeats the last lines of `server.log` on stderr under
`[slack] Server failed to start (exit code 1). From <path>:`. Nothing goes to
`startup-errors.log`.

```text
[slack] Fatal: configuration error — loadPersonaConfig: invalid persona config in "<path>/config.json": Persona config validation error: personas[1] "Ops Bot" (key=ops_bot_5e2526f3): permission_prompts is required: set it to "dm" or one of the persona's channel IDs.
```

Messages about one persona start `personas[<i>] "<name>" (key=<key>): `, or
just `personas[<i>]: ` when the name itself is the problem. A malformed value
(a bad channel ID, `dm.contact`, `permission_prompts` or
`channel_mode`) is never echoed, and neither is a rejected `model`, `effort`,
`reaction_notices`, persona `append_system_prompt_file`, `system_prompt_mode`,
`queued_ack_reaction` or `ack_reaction`, and
no message shows a `bot_token` or `app_token` value. Messages do quote
persona names (as written) and keys, channel IDs, the configuration file's path and, in the duplicate-path rules, the
persona paths. An unknown key's name is quoted only when it is a plain setting
name (letters and underscores, up to 48 characters); any other unknown key is
counted instead, since it could be a pasted token. A name with a digit, such
as `channels2`, is therefore not shown. After a refused start, fix the file
and start again. On a running server, fix the edit, read the fresh preview
and confirm it.

**Both modes validate the shared fields.** The candidate's `channel_mode`
is checked with the server-wide settings before any persona entry. Strict
and open mode both validate `channels`, `permission_prompts` and `dm`;
there is no unchecked section selected by a later switch. A pending edit is
validated before it can be confirmed. See the
[Load-time rules](../../docs/configuration.md#load-time-rules).

### The load-time rules

Before applying `config.json`, the server validates server-wide settings and all shared persona fields in both modes. `channel_mode` accepts only `strict` (the default) and `open`; other values are rejected. Keys from an earlier release are rejected and need a manual edit; see [Removed configuration keys](#removed-configuration-keys).

Missing or unsupported `agent` is the sole per-persona refusal: see [Persona entries](#persona-entries). Refused entries skip Agent-only applicability and model/effort checks; explicit paths and all other applicable rules still run and can reject the whole file, in record mode too. In both modes:

- A persona's name or key equals another persona's name or key.
- A persona's key starts with another persona's key (see [Persona name and key](../../docs/configuration.md#persona-name-and-key)).
- Two personas share a `working_directory` or a `credentials_file`, compared by real path, except for the [recorded-input recovery case below](#across-personas).
- A path or ID is malformed; a required field other than `agent` is missing; a key is unknown; or a non-agent value has the wrong type or allowed value.
- On a supported persona, an Agent-only key belongs to another Agent: `claude_config_dir` is Claude-only and `codex_home` Codex-only. Every other persona key is common.
- On a supported persona, a `model` is empty, only whitespace or holds a Unicode `Cc` control character, or an `effort` isn't in its Agent's case-sensitive list below. Both are persona-only, as is `codex_home`: at the top level they are unknown keys.
- A `channels` entry lacks `id` or an explicit `delivery` of `off`, `mentions`, `all` or `thread_hybrid`, or duplicates a channel.
- The required `permission_prompts` is invalid: it must name a listed channel (including `off`), an unchanged channel destination covered by the verified-removal exception below, or `dm` with `dm.enabled` set to `true` and `dm.contact`.

In a fresh configuration, or when submitting a new or changed channel destination in `config.json`, the destination must be listed in `channels` in both modes, including open; `delivery: "off"` is allowed. A Slack invitation does not replace that listing.

An already validated, unchanged destination may remain absent when the shared authority holds verified-removal evidence for the same persona incarnation. This includes zero channels with DMs disabled and an unrelated confirmed edit: neither re-adding the removed channel nor changing the destination is required. A replacement identity or recreated entry cannot inherit the old incarnation's removal evidence.

This is retained provenance, not an operator-supplied exception flag; only a confirmed destination change selects a different future audience.

### Before any persona is read

Server settings are validated first. A valid server-wide `claude_config_dir`, `mcp_config_path` or `fresh_system_prompt` never applies to or refuses a Codex persona, even when a Claude path is unusable: it causes no Codex check or warning. A malformed top-level value still rejects the whole file, even when every persona uses Codex. Correct the named setting; do not rely on its being unused.

| Message | Cause | Fix |
|---|---|---|
| `missing prerequisite: config.json not found at <path>, and no config.json.last-applied at <path>` (from `start`), or `The configuration file "<path>" does not exist. The server requires the configuration file to start.` | No `config.json` and no last-applied record in the state directory. | Run `bun src/postinstall.ts` from the installed package directory to create the skeleton, or create `config.json` by hand; `{"personas": []}` is the smallest valid file. Check that `SLACK_STATE_DIR` names the directory you populated. |
| `The configuration file "<path>" cannot be read (<errno>). …` | Permissions, or the path is a directory (`EISDIR`). `(not a regular file)` in place of the errno: the path is a FIFO, socket or device, which is never read. | Make it a readable regular file. |
| `loadPersonaConfig: malformed JSON in "<path>" at line <L>, column <C>.` | Not valid JSON. The line and column (from 1) point at the first character that breaks it; the file's content is never echoed. | Fix the syntax at that position. |
| `the configuration must be a JSON object, got <type>.` | Top level isn't an object. | Wrap it in `{ … }`. |
| A key belonging to the pre-persona shape | See [Pre-persona configuration](#pre-persona-configuration). | |
| `unknown top-level field(s) in config.json: "chanels".`, or `…: 1 field whose name is not shown (it is not a plain setting name, so it could be a pasted secret).`, or `…: "chanels", plus 2 fields whose names are not shown (they are not plain setting names, so they could be pasted secrets).` | A top-level key the server doesn't know (often a typo). Only names made of letters and underscores (up to 48 characters) are shown; any other name (one with a digit such as `channels2`, a dash, a dot, or a pasted token) is only counted. | Remove or correct it. For an unshown field, compare the file's top-level keys with the settings in `docs/configuration.md`. |
| `unknown top-level field(s) in config.json: "model".`, `… "effort".`, `… "codex_home".` or `… "reaction_notices".` | A persona-only key written at the top level. | Set it on each applicable persona and remove the top-level key; `codex_home` belongs only on Codex entries. |
| `claude_director_poll_interval_ms has been renamed to agent_director_poll_interval_ms …` | Old key name. | Rename it. |
| `personas is required: an array of persona entries, which may be empty.` / `personas must be an array, got <type>.` | Missing or wrong type. | Add `"personas": [ … ]`. |
| Server-wide type and range errors: `<key> must be a non-negative number.`, `<key> is invalid. Allowed values are: ….`, `<key> must be a boolean.`, `<key> must be a non-empty string when set.`, `<key> must be a string when set.`, `<key> must be a positive integer (>= 1) when set.`, `agent_director_poll_interval_ms must be a positive integer in [200, 3600000].`, `agent_director_call_timeout_ms must be a positive integer in [1000, 3600000].`, `cron_table_path must be a non-empty string.`, `cron_log_path must be a non-empty string.` | A server-wide setting has the wrong type or is out of range. A top-level `queued_ack_reaction` or `ack_reaction` of `false` is rejected with `<key> must be a non-empty string when set.`: only a persona entry can turn a reaction off. | Correct the named key. To turn a reaction off, set it to `false` on each persona that should have it off instead of at the top level. |
| `channel_mode is invalid. Allowed values are: strict, open.` | Unsupported channel mode. | Use `"strict"` or `"open"`; absence defaults to strict. |

### Persona entries

These rules apply in strict, open and record mode. On a supported persona, Agent-only applicability is checked after credentials and working-directory paths, immediately before own-folder parsing: a foreign key is rejected before its path is parsed. Then come the existing stop-hook, prompt and reaction checks, followed by model, effort, reaction notices and channel/DM/destination values. Shape/name checks still come first; cross-persona checks still come last.

Agent refusals use the same indexed wrapper, for example `Persona config validation error: personas[1] "Ops Bot" (key=ops_bot_5e2526f3): agent must name a supported agent: "claude", "codex".` The two reasons below follow that prefix directly, with no extra `agent:`. Validation is exact and case-sensitive in strict, open and record mode; rejected input is never echoed. Missing or unsupported `agent` refuses that persona alone at startup: it stays configured, other personas run, and an otherwise valid all-refused file starts with none up. Every other applicable rule still runs and can reject the whole file. See [`persona-agent-refused`](#persona-agent-refused).

| Message (after the persona prefix) | Mode | Cause | Fix |
|---|---|---|---|
| `personas[<i>] must be a JSON object, got <type>.` | both | An array element isn't an object. | Make it a persona object. |
| `unknown field(s) in the persona entry: "<key>".`, `… in dm: …`, each possibly with `1 field whose name is not shown …` or `plus <n> fields whose names are not shown …` | both | A key the schema doesn't have, at that level. As at the top level, only plain setting names are shown; others (a digit, as in `channels2`, a dash, a pasted token) are counted. `channels` and `permission_prompts` are shared persona fields; for a key from an earlier release, see [Removed configuration keys](#removed-configuration-keys). | Remove or correct it. For an unshown field, compare that entry's keys with the persona keys in `docs/configuration.md`. |
| `unknown field(s) in channels[<j>]: …`, with the same forms | both | A key a channel entry doesn't have. | Remove or correct it. |
| `name is required.` / `name must be a non-empty string.` | both | Missing or blank name. Any other name is accepted: there is no format rule. | Give the persona a name. |
| `credentials_file is required.` / `working_directory is required.` | both | Missing path. | Add it. |
| `<setting> must be an absolute path, "~" or a path starting with "~/".` | both | `credentials_file`, `working_directory`, `claude_config_dir` or `codex_home` is empty, relative or not a string. Explicit paths are checked even on refused personas. | Use a nonempty absolute path, `~` or `~/…`; tilde is expanded and the path made absolute. No account folder is created during validation. |
| `codex_home applies only to agent "codex".` | both | A supported Claude persona sets Codex's folder key, whatever its value. The whole file is rejected at the own-folder position, before path syntax. | Remove the foreign key or move it to the intended Codex persona. Review an [Agent switch](#pending-changes) before changing `agent`; do not switch just to silence this error. |
| `claude_config_dir applies only to agent "claude".` | both | A supported Codex persona sets Claude's folder key, whatever its value. The same whole-file rule and precedence apply. | Remove the foreign key or move it to the intended Claude persona. Codex uses its own `codex_home` or the launch home's `.codex`, with no Claude-default inheritance. |
| `stop_hook_bootstrap must be a boolean.` / `dm.enabled must be a boolean.` | both | Wrong type. | Use `true` or `false`. |
| `model must be a non-empty string with no control characters when set.` | both | On either supported Agent, `model` is empty or only whitespace, holds a Unicode `Cc` control character, or isn't a string (`null`, a number, a boolean, an array or an object). The value is never shown. `model`, then `effort`, then `reaction_notices` are checked after the prompt and acknowledgement-reaction keys and before the channel, `dm` and destination values, so this error comes ahead of an invalid channel ID or delivery, a non-boolean `dm.enabled` or a bad destination. Shape errors (a [removed configuration key](#removed-configuration-keys), an unknown key, `dm` not a JSON object, `channels` not an array, a `channels` entry not a JSON object) are reported first. | Use a model whose trimmed form is nonempty and has no Unicode `Cc` controls, or remove the key. Accepted text is passed as written, not trimmed; unknown names load but may fail at the selected Agent's first request. See [model recovery](#symptom-a-persona-seems-silent-after-its-model-was-set-or-changed). |
| `effort is invalid. Allowed values are: low, medium, high, xhigh, max.` | both | A supported Claude persona's `effort` is outside this case-sensitive list or isn't a string. The value is never shown. Checked right after `model`, with shape errors first. | Choose a listed value or remove the key to leave Claude's choice. |
| `effort is invalid. Allowed values are: none, minimal, low, medium, high, xhigh, max, ultra, persistent.` | both | A supported Codex persona's `effort` is outside this case-sensitive list or isn't a string. The same precedence and no-echo rule apply. | Choose a listed value or remove the key to leave Codex's choice. |
| `reaction_notices must be a boolean.` | both | The supplied persona value is a string, number, `null`, array or object. The rejected value is never shown. Checked after `effort` and before channel, DM and destination values; shape errors come first. | Use JSON `true` or `false`, or remove the persona key to restore the default `true`. |
| `agent is required: add "agent": "claude" or "agent": "codex". A persona started by an earlier release runs on Claude, so "agent": "claude" keeps its conversation.` | both | The entry has no `agent` key; there is no top-level form, inheritance or default. | Add `"agent": "claude"` or `"agent": "codex"` to this persona; use Claude to retain an earlier-release Claude conversation. |
| `agent must name a supported agent: "claude", "codex".` | both | A supplied value is unsupported: wrong case, a non-string or `null` included. Agent classification follows the other entry rules. | Set this persona’s `agent` to exact `"claude"` or `"codex"`. |
| `append_system_prompt_file must be a string when set.` | both | The persona's own prompt file is `null`, a number, a boolean, an object or an array. Any string loads, a relative one included, and is resolved as the top-level key is (`~` expanded, then made absolute). The value is never shown. Checked after `stop_hook_bootstrap` and before `system_prompt_mode`, the reaction keys and channel, DM and destination values; a malformed `dm` or `channels` shape is reported before it. | Use a path string, or remove the key to use the top-level file. |
| `system_prompt_mode is invalid. Allowed values are: append, none.` | both | The persona's own mode is anything but `"append"` or `"none"`, `null` included. The value is never shown. Checked after `append_system_prompt_file` and before the reaction keys and channel, DM and destination values. | Use `"append"` or `"none"`, or remove the key to use the top-level mode. |
| `queued_ack_reaction must be a non-empty string or false when set.` / `ack_reaction must be a non-empty string or false when set.` | both | The persona's own reaction is `true`, `null`, an empty or whitespace-only string, a number, an object or an array. The value is never shown. Checked after `system_prompt_mode` and before `model`, `effort`, `reaction_notices` and channel, DM and destination values, `queued_ack_reaction` first; a malformed `dm` or `channels` shape is reported before it. | Use an emoji name without colons that exists in the workspace, `false` to turn that reaction off for this persona, or remove the key to use the top-level value. |
| `dm must be a JSON object, got <type>.` | both | Wrong shape. | Fix the shape. |
| `channels must be an array, got <type>.` / `channels[<j>] must be a JSON object, got <type>.` | both | Wrong shape. | Fix the shape. |
| `channels[<j>].id is required.` / `channels[<j>].delivery is required.` | both | A channel entry lacks a key. | Every channel needs `id` and `delivery`. |
| `channels[<j>].id must be a Slack channel ID matching ^[CG][A-Z0-9]+$.` | both | Malformed channel ID (a name, a lower-case ID, a URL). | Use the channel ID, e.g. `C0123ABCD`. |
| `channels[<j>].delivery is invalid. Allowed values are: off, mentions, all, thread_hybrid.` | both | Bad delivery value. | Explicitly choose `off`, `mentions`, `all` or `thread_hybrid`. |
| `channel <id> is listed more than once (channels[<a>] and channels[<b>]).` | both | One persona lists a channel twice. | Keep one entry. (Several personas may list the same channel.) |
| `dm.contact must be a Slack user ID matching ^[UW][A-Z0-9]+$.` | both | Malformed `dm.contact`. | Use a user ID, e.g. `U0123ABCD`. |
| `permission_prompts is required: set it to "dm" or one of the persona's channel IDs.` | both | Missing. | Set it to a listed channel or `"dm"` with DMs enabled and a contact. |
| `permission_prompts must be "dm" or a Slack channel ID matching ^[CG][A-Z0-9]+$.` | both | Malformed value (a channel name, a lower-case ID, a non-string). Checked after `dm.contact`. | Use a listed channel ID or `"dm"` with DMs enabled and a contact. |
| `the persona has no channels and dm.enabled is not true, so it can receive no messages. Add a channel or set dm.enabled to true.` | both | Zero channels with DMs off, without verified-removal evidence for an already validated, unchanged destination in the same incarnation. Checked before the two destination rules below. | Without that evidence, add a channel or turn DMs on. The [verified-removal exception above](#the-load-time-rules) requires neither for an unrelated edit. |
| `permission_prompts names channel <id>, which is not in the persona's channels.` | both | The destination channel is unlisted and lacks the same-incarnation verified-removal evidence for an already validated, unchanged destination. | Unless the [verified-removal exception above](#the-load-time-rules) applies, add the channel to `channels` with an explicit delivery value (`off` is allowed), or pick one it lists. New or changed destinations and replacement identities cannot use old removal evidence. |
| `permission_prompts is "dm" but dm.contact is not set.` / `… but dm.enabled is not true.` / `… but dm.contact is not set and dm.enabled is not true.` | both | A `dm` destination needs DMs enabled and a contact. | Set `dm.contact` and `"dm": {"enabled": true, …}`, or use a listed channel. |

### Removed configuration keys

These keys belong to an earlier release's configuration. A start rejects them from `config.json` when there is no record, or from a hand-written `config.json.last-applied` that has not yet started, shown as `[slack] Fatal: last-applied record error — …` with the same message; a pending review rejects them too. Edit every file that holds them by hand: before the first start of an upgrade, both baseline files, as step 4 of [Upgrading from 0.18.x](../../docs/migration.md#upgrading-from-018x) says.

| Message | Cause | Replace with |
|---|---|---|
| `allow_invited_channels has been removed; use channel_mode.` | The top level of `config.json`, or of a hand-written `config.json.last-applied`, contains `allow_invited_channels`. | `channel_mode`: `"open"` where it was `true`, `"strict"` where it was `false` or absent. Remove `allow_invited_channels`. |
| `invited has been removed; use permission_prompts.` (after the persona prefix) | A persona entry in either file contains `invited`, whatever it holds. | The persona's one `permission_prompts`, which must meet [the destination rules](#the-load-time-rules): move `invited.permission_prompts` there. Where it was absent (the earlier `"dm"` default), set `"dm"` with `dm.enabled: true` and a `dm.contact`. A channel destination must be listed in `channels` with an explicit delivery (`off` is allowed). Then remove `invited`. |

"Declarative mode" is now strict mode and "fungible mode" is now open mode. `channel-delivery.json` is a preserved reference the current release does not read; the [upgrade procedure](../../docs/migration.md#upgrading-from-018x) keeps it for manual use when transferring channel choices.

### Across personas

Checked only after every entry is valid, in both channel modes, with the
same messages. The two shared-path rules below reject collisions in
`config.json` at a start without a record and in edited reload candidates.
At a start from the last-applied record, a shared path is instead a bring-up
failure of each persona involved
([`persona-directory-unusable`](#persona-directory-unusable) or
[`persona-credentials-invalid`](#persona-credentials-invalid)); other personas
come up. Only reload input byte-for-byte identical to the recorded source
retains this collision-recovery exception, for example during a
credentials-only review. Edited input must pass both shared-path checks.

| Message (after the later persona's prefix) | Cause | Fix |
|---|---|---|
| `name "<name>" is duplicated: personas[<j>] "<name>" (key=<key>) has the same name. Persona names and keys must be unique.` | Two personas share a name. | Rename one. |
| `key <key> is duplicated: … has the same key. …` | Two different names map to the same key. | Rename one so the keys differ. |
| `name "<name>" equals the key of personas[<j>] …. …` / `key <key> equals the name of personas[<j>] …. …` | One persona's name is another's key. | Rename one. |
| `key dev_2 starts with the key of personas[0] "dev" (key=dev). tmux matches a session target by prefix unless it is written with =, so a human's tmux command without = for one persona (for example tmux attach -t slack_bot_dev) could reach slack_bot_dev_2. No persona's key may start with another persona's key: rename one of the two so that neither key starts with the other. For example, rename personas[0] "dev" (key=dev) to "dev_main" (key=dev_main).` (for `dev`, then `dev_2`) / `key <key> is the start of the key of personas[<j>] …. …` (the longer key first) | One persona's key starts with another's: `dev` and `dev_2`, `team` and `team_admin`, or `dev` and `"Dev Bot"` (key `dev_bot_…`). tmux matches a session target by prefix unless it is written with `=`, so a human's tmux command without `=` for one persona (for example `tmux attach -t slack_bot_dev`) could reach another persona's session. Checked in the last-applied record too. | Rename one so that neither key starts with the other. The `For example` sentence, when there is one, is a name for the persona with the shorter key that fits every other persona: its key plus `_main` (`_main_2`, … when that is taken). Keys that only share a start, such as `dev_a` and `dev_b`, are fine. If the authority is invalid, preserve it and prepared input and restore trustworthy authority evidence; never delete it to promote the edit. |
| `working_directory "<path>" is also the working_directory of personas[<j>] …. Each persona needs its own working_directory.` | Two personas share a working directory. Compared by real path, so a symlink to another persona's directory counts; the message then shows both paths and `both resolve to "<real path>"`. | Give each persona its own directory. |
| `credentials_file "<path>" is also the credentials_file of personas[<j>] …. Each persona needs its own credentials_file.` | Two personas share a credentials file, compared by real path the same way. | One credentials file per persona (one Slack app per persona). |

---

## Pre-persona configuration

**Message:**

```text
"<key>" belongs to the pre-persona configuration shape, which is no longer accepted. The configuration must be converted to personas: rewrite it by hand as a "personas" array. Nothing is converted automatically and the file has not been changed.
```

- **Cause:** `config.json` still has a top-level `routes` (in any shape),
  `default_route` or `default_dm_session`. These are rejected before any other
  check.
- **Fix:** Rewrite the configuration by hand as a `personas` array and remove
  those keys. Nothing converts it for you, and the server never changes the
  file. Crontable lines that named channels must be rewritten to name personas
  too. Like every configuration rejection, this stops only a start without a
  last-applied record.

---

## The last-applied record

The server keeps the shared authority envelope, `config.json.last-applied`, beside `config.json` in the state directory. Its `applied` configuration determines what runs; its reviewed source and exact `sourceBytesBase64` remain distinct from later shared choices. Every
start runs the record when it exists and doesn't read `config.json` to decide
what runs, so saving `config.json`, restarting or rebooting doesn't change the
running configuration. Credentials files are the exception: every start reads
them as they stand, so a changed credentials file takes effect at the next
start.

Without an authority on a fresh install, `config.json` is checked and becomes the first durable applied revision. The CLI takes its settings and persona set from the record too, or
from `config.json` when there is none: `stop` (its `stop_timeout`),
`stop --stop-bots` and `clean_restart`. Never edit the record's contents once a start has adopted it; the one exception is a baseline written by hand for an upgrade that has not yet started, which you correct together with `config.json`, with the operator's say-so, as [Removed configuration keys](#removed-configuration-keys) says.

Each start logs which configuration it runs:

| Line | Meaning |
|---|---|
| `[slack] Starting from the shared channel authority "<path>" at revision <n>` | The start runs the authority's applied configuration at this revision. On a fresh install with no authority, validated `config.json` is first recorded as the initial source and applied state in the envelope. |

Once a start's bring-up is done, the running server checks `config.json`
every 5 s, and the credentials files it references too, unless the server
runs with `SLACK_DRY_RUN`. It applies nothing it finds. While an edit (or a
changed credentials file) is waiting, it keeps `config.json.pending` beside
`config.json`, and it deletes the file when nothing is waiting any more.
The file holds a preview of what applying the change would do, and the same
preview is logged once (see [Pending changes](#pending-changes)). To apply an
edit, confirm it (see [Confirming a pending change](#confirming-a-pending-change)). The
check writes only to the server log, never to Slack.

If the check can't keep that file in step, it logs one of these plain
`[slack] reload:` lines, with no class label. A failure that keeps repeating
is logged once, until a later check succeeds or what is waiting changes (an
edit made, changed again or reverted), and the check tries again every 5 s:

- `[slack] reload: cannot write the pending-change file "<pending path>" (<errno>); retrying at the next check`
- `[slack] reload: wrote the pending-change file "<pending path>" but could not sync its directory (<errno>); writing it again at the next check`
- `[slack] reload: cannot remove the pending-change file "<pending path>" (<errno>); retrying at the next check`
- `[slack] reload: detection check failed: <error>; checking again at the next tick`

One more line has no retry, because the file is already gone:

- `[slack] reload: removed the pending-change file "<pending path>" but could not sync its directory (<errno>); it may reappear after a crash, and the next start removes it`

The server counts that file as removed, and
[`reload-nothing-pending`](#reload-nothing-pending) follows (except for a
file placed by hand while nothing was waiting, which is removed silently). If a crash
brings the file back, the first check after the next start removes it.

The `(<errno>)` part appears only when the error has a code. The usual causes
are the ones under
[`reload-record-write-failed`](#reload-record-write-failed): the state
directory's permissions, free space or filesystem. Nothing running is
affected.

### Pending changes

`config.json.pending` sits beside `config.json` in the state directory. It
appears within about 5 s of saving `config.json`, or a credentials file that
`config.json` references, with content that differs from what is applied. It
says what applying the change would do. Explicit intent can keep it pending
even with unchanged configuration bytes. It is removed only when neither
input changes nor requested intent remain. Nothing in it is applied or sent to Slack.

**Requests.** Follow [Editing the configuration](../../docs/reload.md#editing-the-configuration)
for the exact `config.json.request` grammar. `request` declares assignments;
`revise` replaces the whole set; `refresh` retains it; `cancel` clears it.
Use a fresh ID and the current intent generation for each operation. Removing
the request file does not cancel durable intent. Replayed IDs do not create
new intent, even after cancellation, consumption or restart. None of these
operations changes applied values or the original `config.json` bytes.

- **Saving, restarting or rebooting applies nothing.** Every start runs the
  last-applied record, so a `config.json` edit stays pending across restarts
  and reboots. A pending credentials-file change is the exception: every start
  reads supported personas' credentials files as they stand, so the next start applies it.
- **Dry run.** With `SLACK_DRY_RUN` set, no credentials file is read: a
  changed credentials file never shows as pending, and an added persona's
  credentials file isn't checked.
- **When it's checked.** The first check runs once a start's bring-up is done,
  then every 5 s.
- **Applying it.** With the operator's say-so, rename `config.json.pending`
  to `config.json.apply`; the next check applies the change it describes,
  if its durable review and current membership still authorize it (see
  [Confirming a pending change](#confirming-a-pending-change)). The operator
  may direct an agent to do the rename. There is no reload command: no CLI
  subcommand, MCP tool or HTTP endpoint applies a change.

Read it, and compare the edit with the exact reviewed source:

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
cat "$STATE/config.json.pending"
diff <(jq -r .sourceBytesBase64 "$STATE/config.json.last-applied" | base64 -d) "$STATE/config.json"
```

The file holds no token or credentials content. It shows persona names,
paths, intent generation and channel choices, saved order, current membership
and effective delivery. `declared` and edited assignments differ from copied
fields; an explicit same-value assignment has a new application order.
Omitted current choices and automatic additions outside intent are retained;
use an explicit `off` assignment to stop intake. A replacement resets copied
preferences; deliberate retention assigns to the reviewed replacement and
inherits no old membership. The diff can
show anything in `config.json` (see [Constraints](#constraints)).

The first two lines are written by the server:
`claude-slack-channel-bots: pending configuration change (written by the server)`
and `fingerprint: sha256:<64 hex digits>`. The fingerprint identifies the
one durable review of the input, intent and current applied/membership facts;
nobody computes or types it. A superseded or spent review cannot assign again. After
a blank line comes the preview, one line per effect. Personas are named as
`persona "<name>" (key=<key>)`.

**Header.** The first preview line:

```text
A configuration change is pending; nothing has been applied. personas: <n> added, <n> removed, <n> destructively modified, <n> modified in place, <n> with changed credentials; server-wide settings: <n> changed.
```

`modified in place` counts personas with an in-place setting changed, or with
a next-launch setting changed on the persona's own entry. A persona that only
inherits a changed top-level default isn't counted there; the setting counts
under `server-wide settings`. A persona with both an in-place change and
changed credentials counts in both.
`channel_mode` counts under `server-wide settings`.

**Line order and kinds.** After the header: removals, destructive modifies,
additions, other changed personas (in `config.json` order), then server-wide settings, the switch's
line among them.

| Line | Meaning |
|---|---|
| `DESTRUCTIVE: persona "<name>" (key=<key>) is removed: the persona will be retired: its session stopped and never resumed; <n> open queued items kept, delivered only if a persona with the same key is added again.` | The persona is gone from `config.json`. At the confirmation it is retired: its session is stopped and never resumed. Accepted work stays under its original key; the count uses `item` when it is one. Renaming a persona changes its key, so a rename shows as this line for the old name plus an `is added` line for the new one. |
| `DESTRUCTIVE: persona "<name>" (key=<key>) working_directory changed to "<path>": the persona will be retired and brought up fresh: its session stopped and never resumed.` | Its `credentials_file` or `working_directory` (compared by real path) changed, or its `name` changed without changing its key (`name changed`). Several are joined by ` and `, e.g. `credentials_file changed to "<path>" and working_directory changed to "<path>"`. At the confirmation the persona is retired (its session stopped and never resumed) and brought up fresh: the instance is replaced and loses its session history. |
| `persona "<name>" (key=<key>) is added: it will be brought up and launched.` | A new supported persona. A refused new entry instead uses the refusal composite below and is not served. |
| `persona "<name>" (key=<key>) is added but cannot come up: <cause>; <cause>.` | A new persona whose bring-up would fail now. The causes, in this order, are the credentials and working-directory cause texts under [Persona diagnostic classes](#persona-diagnostic-classes) (for example `credentials file does not exist`, `credentials file is invalid: …`, `working directory does not exist`), then `claude_config_dir cannot be resolved to a real path (<errno>)` for Claude or `codex_home cannot be resolved to a real path (<errno>)` for Codex, or `(<errno>: a symlink on its path points to nothing)` for a dangling symlink (see [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable)). Every check runs, so one cause never hides another. A selected folder's missing descendants beneath a resolvable ancestor are not listed. Fix them before the change is applied. |
| `persona "<name>" (key=<key>): <settings> changed: applied in place immediately, instance kept.` | `<settings>` lists one or more of the in-place settings of the mode the edit's own `channel_mode` picks. In both modes: `channels` (a channel added or removed), `delivery`, `permission_prompts`, `dm.enabled` `dm.contact` and `stop_hook_bootstrap`, `reaction_notices`. Reordering channels isn't a change. A mode-only switch preserves the shared choices and destination. |
| `…: stop_hook_bootstrap changed: applied in place immediately, instance kept.` | The persona's own reminder setting changed. Subsequent checks use the confirmed value, keeping its running session. |
| `persona "alpha" (key=alpha): agent set to "claude": applied in place; it will be brought up when this change is confirmed; its conversation is kept if it runs on "claude" (every conversation started by an earlier release runs on "claude"); otherwise its next launch is an agent switch: it starts a new conversation on "claude", and the earlier conversation is not resumed, even after switching back.` | The missing or unsupported declaration is now supported, with identity unchanged. Review all effects, then confirm to restore service, or revert an unwanted edit. Ordinary local/Slack checks and retries still apply; reaching a compatible live session requires no launch. |
| `persona "alpha" (key=alpha): agent is required: add "agent": "claude" or "agent": "codex". A persona started by an earlier release runs on Claude, so "agent": "claude" keeps its conversation. It will not run until a supported agent is added; its session and conversation are kept.` | The candidate has no `agent` key. With identity unchanged, confirmation takes a running persona out of service while keeping its session. To restore service, add the supported declaration, review and confirm; to undo unwanted service removal, restore the declaration before confirming. |
| `persona "alpha" (key=alpha): agent must name a supported agent: "claude", "codex". It will not run until a supported agent is added; its session and conversation are kept.` | A supplied value is unsupported and is never echoed. Use the supported declaration, review and confirm to restore service, or revert the unwanted edit before confirming. The service effect is the same as for a missing key. |
| `persona "planner" (key=planner): agent changed from "claude" to "codex": takes effect at its next launch; its running session is kept until then; clean_restart planner applies it at once; that launch starts a new conversation on "codex", and the earlier conversation is not resumed, even after switching back.` | Both declarations are supported and identity is unchanged. Confirmation records the switch without a lifecycle action; the running persona stays until its next launch. Review the new-conversation effect before confirming. To apply it immediately afterward, run `claude-slack-channel-bots clean_restart planner`; no restart is needed merely to record it. The reverse switch uses the same wording with the Agent names reversed. This row shows the switch effect alone when the selected folder is unchanged; changing folders too includes its own earlier clause on that line. |
| `…: claude_config_dir changed: takes effect at its next launch, which starts fresh (the conversation is not resumed), instance kept until then.` | The persona's own `claude_config_dir` changed (by real path). The running instance is kept; its next launch uses the new directory and starts a new conversation. A reminder-setting change alongside it has its own immediate in-place effect. |
| `persona "helpdesk" (key=helpdesk): codex_home changed: takes effect at its next launch, which starts fresh (the conversation is not resumed), instance kept until then.` | The Codex persona's own selected folder changed. Confirmation records it; the running instance stays until its next launch starts fresh on that same instance. Aliases resolving to the same real path have no folder effect. There is no inherited or top-level `codex_home`. No action is needed to wait; after confirmation, `claude-slack-channel-bots clean_restart helpdesk` applies it immediately. |
| `…; but at that launch it cannot come up: codex_home cannot be resolved to a real path (<reason>)` | The new Codex folder cannot be strictly resolved. `<reason>` is the safe errno, `unknown`, or `ENOENT: a symlink on its path points to nothing`; see [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable). Confirmation still records the change; at the next launch its Slack connection is closed and its launch waits until the folder resolves. Repair the selected path, symlink or permissions, or correct the setting before confirming. A destructive change warns `; but it cannot come up: …` and takes effect at confirmation; an addition includes the same cause in `is added but cannot come up: …`. Missing descendants beneath a resolvable ancestor do not fail. |
| `…; whether it can come up at that launch could not be checked` | The local check itself failed, so the preview cannot judge the selected folder. Confirmation still records the edit; it is not proof that the folder is usable. Inspect the `reload: cannot check …` line and report the internal error. No ordinary-path fallback is used. |
| `…: claude_config_dir changed: …, instance kept until then; but at that launch it cannot come up: claude_config_dir cannot be resolved to a real path (<errno>).` | A warning: the new directory can't be resolved now, with the same check and wording as an added persona's (`(<errno>: a symlink on its path points to nothing)` for a dangling symlink). It is not a refusal: confirming applies the change, and at the persona's next launch it is held as [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable) (its Slack connection closed, its launch waiting) until the directory resolves. The same warning ends a changed top-level `claude_config_dir` line, naming the inheriting personas it stops (`; but at that launch "<name>" (key=<key>), … cannot come up: …`), and a `DESTRUCTIVE:` line whose persona's `claude_config_dir` changed too (`; but it cannot come up: …`; that persona is held when it is brought up at the confirmation). Fix the directory, or the setting, before confirming. If the check itself failed, the line ends `; whether it can come up at that launch could not be checked` (see the `cannot check` line below). |
| `…: model changed: takes effect at its next launch, which starts fresh (the conversation is not resumed) unless its model and effort then match the ones its conversation started with, instance kept until then.` (or `effort changed` or `model, effort changed`) | The persona's own `model` or `effort` changed: added, removed or written differently (compared as written, so an alias and a full model ID differ). The running instance is kept; its next launch uses the new values and starts a new conversation unless they then match the ones its conversation started with. The line names the keys, never a value, and carries no warning. A `DESTRUCTIVE:` or `is added` line carries no model or effort wording: that persona starts fresh with the new values. |
| `…: queued_ack_reaction changed: takes effect at its next launch or the next server start, whichever comes first, instance kept.` | The persona's own `queued_ack_reaction` changed, to or from `false` included; the same for `ack_reaction`, and both on one persona are one effect, `queued_ack_reaction, ack_reaction changed: …`. The running instance and conversation are kept; the persona uses the new value from its next launch or from the next server start, whichever comes first. |
| `…: append_system_prompt_file changed: takes effect at its next launch, instance kept (a conversation started by an earlier release, or resumed with fresh_system_prompt false, gets it at its next fresh conversation).` | The persona's own `append_system_prompt_file` (compared by real path) changed; the same for `system_prompt_mode`, and both on one persona are one effect, `append_system_prompt_file, system_prompt_mode changed: …`. The running instance is kept. Claude uses the shown next-launch clause; a Claude conversation started by an earlier release, or resumed with `fresh_system_prompt` `false`, gets the change only at its next fresh conversation. Codex instead says `takes effect at its next fresh conversation, instance kept`: resume replays its stored instructions, regardless of the Claude-only `fresh_system_prompt` flag. A persona whose mode is `none` before and after the edit is not listed for a change to its file alone. |
| `…: append_system_prompt_file changed: …, instance kept (…); but at that launch its own append_system_prompt_file <predicate>, so its persona prompt file holds the tag description only.` | A warning: the persona's own `append_system_prompt_file` can't be read now, with its `system_prompt_mode` (own or inherited) `append`, by the same check its launch makes. `<predicate>` is `does not exist`, `cannot be read (<errno>)` or `is not a regular file` (a directory or a FIFO; the check never waits on a FIFO). It is not a refusal: confirming records the change. At a fresh Conversation the new instructions contain the tag description only; Claude also rereads them on a compatible resume with `fresh_system_prompt` `true`, while Codex resume keeps its saved instructions. The launch logs the line under [The persona's own file](#the-personas-own-file) when the file is read. The same warning ends the persona's `DESTRUCTIVE:` line when its own file or mode changes too, and each form of its `is added` line. A changed top-level `append_system_prompt_file` or `system_prompt_mode` line ends with one warning per cause for the inheriting personas whose own file can't be read: `; but at that launch the own append_system_prompt_file of "<name>" (key=<key>), … <predicate>, so each one's persona prompt file holds the tag description only`. A persona whose mode stays `none` gets no warning. Fix the file (a readable regular file), point the persona's `append_system_prompt_file` at another file, or remove its own key, before confirming. If the check itself failed, the warning is `; whether its own append_system_prompt_file can be read at that launch could not be checked`, or on the top-level line `; whether the own append_system_prompt_file of "<name>" (key=<key>), … can be read at that launch could not be checked` (if a `cannot check` line was logged, see below). |
| `…: credentials file "<path>" changed: a new connection opens, then the old one closes, instance kept.` | The credentials file's content changed at the same path, and the persona is up. The line names the persona and the path, never a token. |
| `…: credentials file "<path>" changed: it has no connection yet, so it retries with the new content, instance kept.` | The same, for a persona still retrying its bring-up (Slack unreachable, its working directory unusable, or held for its selected Agent Folder (`claude_config_dir` for Claude, `codex_home` for Codex), see [`persona-config-dir-unresolvable`](#persona-config-dir-unresolvable)). |
| `…: credentials file "<path>" changed: it is broken by its credentials now, so it will be brought up.` | The same, for a persona that is broken by its credentials: its credentials file is missing, unreadable or invalid, or Slack refused its tokens ([`persona-credentials-refused`](#persona-credentials-refused)). |
| `…: credentials file "<path>" changed, but it cannot be used (<cause>): the current connection is kept, instance kept.` | The new content is missing, unreadable or invalid; `<cause>` is the credentials cause text, for example `credentials file does not exist` (never file content). The persona is up and keeps its current connection. Confirming it keeps the current connection, logs [`persona-credentials-change-failed`](#persona-credentials-change-failed), and leaves the change pending. A restart reads the file as it stands, so the persona would then be `broken`: fix the file. |
| `…: credentials file "<path>" changed, but it cannot be used (<cause>): it keeps retrying with its current content, instance kept.` | The same bad content, for a persona still retrying its bring-up. Confirmation keeps it retrying with its current content, logs [`persona-credentials-change-failed`](#persona-credentials-change-failed), and leaves the change pending. |
| `…: credentials file "<path>" changed, but it cannot be used (<cause>): it stays broken by its credentials.` | The same bad content, for a persona broken by its credentials. Confirmation logs its usual credentials diagnostic, leaves it broken and leaves nothing pending until the file changes again. Fix the file and confirm the new change; see [Recovering a persona broken by its credentials](#recovering-a-persona-broken-by-its-credentials). |
| `persona "<name>" (key=<key>) is added; whether it can come up could not be checked.` | A new persona whose credentials and working directory the check couldn't examine (see the `cannot check` line below). It isn't counted differently in the header. |
| `…: credentials file "<path>" changed; whether it is broken by its credentials now could not be checked.` | A credentials change whose persona's bring-up state couldn't be read (see the `cannot check` line below). With bad content it starts `credentials file "<path>" changed, but it cannot be used (<cause>);`. |
| `server-wide setting channel_mode changed: turns <open or strict> mode on, applied in place at once, from the next event, tool call, prompt and notice, for "<name>" (key=<key>), ….` | The channel-mode switch changed. Every persona present before and after the edit is named, in `config.json` order; with none, the line ends `; no persona is affected.` instead. It applies in place at the confirmation, with no restart and every session kept (see [Confirming a pending change](#confirming-a-pending-change)). Writing `"strict"` where the selector was absent is no effective change. Before turning open mode on, review each app's channels and past `unclaimed-channel` lines (see [Turning open mode on or off](../../docs/channel-modes.md#turning-open-mode-on-or-off)). |
| `server-wide setting <name> changed: once applied, it is recorded and takes effect at the next server start after that.` | A top-level setting such as `port` or `bind`. Never `append_system_prompt_file`, `system_prompt_mode`, `queued_ack_reaction` or `ack_reaction`, which have their own lines below. For a `port` or `bind` change that changes the Codex MCP address, supported edited Codex personas add `After that server start, the next launch of each of these personas starts a new conversation: "helpdesk" (key=helpdesk).` in the strict example. The comma-separated list follows configuration order, including added/restored Codex personas and excluding removed/refused entries; there is no suffix when none qualifies or the MCP address is unchanged, such as `127.0.0.1` ↔ `0.0.0.0` at the same port. Confirmation records the change without inspecting rows or touching sessions. Start the server on the confirmed settings when ready; each listed persona starts a new conversation at its next launch after that start. An unchanged MCP address does not force a fresh conversation. |
| `server-wide setting <name> changed: once applied, it is recorded, and the CLI takes it from the record from then on (the running server does not use it).` | `stop_timeout` or `exit_timeout`, which only the CLI uses. |
| `server-wide setting <name> changed: once applied, it is recorded, the CLI takes it from the record from then on, and the running server uses it from its next start.` | `agent_director_call_timeout_ms`, which both the CLI and the server use. |
| `server-wide setting stop_hook_bootstrap changed: inherited by "<name>" (key=<key>), …; once applied, reply reminders use it immediately.` | The listed personas inherit the changed reminder default; subsequent checks use it. |
| `server-wide setting claude_config_dir changed: inherited by "<name>" (key=<key>), …; takes effect at each one's next launch, which starts fresh (the conversation is not resumed), instance kept until then.` | The top-level `claude_config_dir` changed; only inheriting Claude personas are listed, never Codex or refused personas. In the strict example only `"planner" (key=planner)` inherits it. Confirmation records the change; each listed persona's next launch starts a new conversation. Wait for that launch or use a named `clean_restart` after confirmation. |
| `server-wide setting <name> changed: inherited by "<name>" (key=<key>), …; takes effect at each one's next launch, instance kept (a conversation started by an earlier release, of any persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation).` | The top-level `append_system_prompt_file` (compared by real path) or `system_prompt_mode` changed. Each listed persona inherits it, instance kept. Claude-only inheritors use the shown next-launch clause. Codex-only inheritors say `takes effect at each one's next fresh conversation, instance kept (a conversation started by an earlier release, of any persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation)`, because resume replays stored instructions while an earlier-release Claude conversation can still read the shared file, even when its persona overrides the changed key. Mixed inheritors say `for <Claude refs>: <Claude clause>; for <Codex refs>: takes effect at each one's next fresh conversation, instance kept`. A Claude conversation started by an earlier release, of any persona (one that sets its own prompt keys included), gets it at its next launch, since such a conversation uses the top-level prompt settings; one resumed with `fresh_system_prompt` `false` gets it at its next fresh conversation. `fresh_system_prompt` is Claude-only. The preview lists a persona when its effective value equals the old default before the edit and the new default afterward, even if it explicitly sets the new value in that edit; an unchanged overriding value is not listed. When only `append_system_prompt_file` changed and the top-level `system_prompt_mode` is `none` before and after the edit, the Claude clause becomes `takes effect at each one's next launch, instance kept (a conversation resumed with fresh_system_prompt false gets it at its next fresh conversation).` Codex keeps its fresh-Conversation timing and drops the earlier-release warning too. Such a change leaves what an earlier-release conversation uses the same. |
| `server-wide setting <name> changed: inherited by "<name>" (key=<key>), …; takes effect at each one's next launch or the next server start, whichever comes first, instance kept.` | The top-level `queued_ack_reaction` or `ack_reaction` changed. Each listed persona inherits it and uses the new value from its next launch or from the next server start, whichever comes first, keeping its instance and conversation. The preview uses the same effective-value rule as the prompt keys: equal to the old default before the edit and the new default afterward, even if the edit explicitly sets the new value on the persona. An unchanged overriding value, including `false`, is not listed. |
| `server-wide setting <name> changed: once applied, it is recorded; no persona inherits it; any conversation started by an earlier release gets it at its next launch, instance kept.` | The top-level `append_system_prompt_file` or `system_prompt_mode` changed, but no persona is listed for it. A Claude conversation started by an earlier release still uses the top-level prompt settings, so it can get the change at its next launch when its saved options permit rereading, if one exists. |
| `server-wide setting <name> changed: once applied, it is recorded; no persona inherits it, so no instance is affected.` | The top-level `claude_config_dir`, `queued_ack_reaction` or `ack_reaction` changed, but no persona's effective value follows the change from the old default to the new one. A top-level `append_system_prompt_file` change gets this line too when no persona is listed for it and the top-level `system_prompt_mode` is `none` before and after the edit. |
| `server-wide setting stop_hook_bootstrap changed: once applied, it is recorded; no persona inherits the change, so no reply reminder is affected.` | The top-level `stop_hook_bootstrap` changed, but no persona's effective reminder value follows the change from the old default to the new one. |

**Agent refusal and identity.** These previews use the configured declarations,
with no agent-director read or observation of the current conversation. Claude and
Codex are supported. The startup/CLI message deliberately retains its indexed
reference; see [`persona-agent-refused`](#persona-agent-refused) for that diagnostic.

With identity unchanged, refusal closes Slack and MCP without kill, pause,
teardown, retirement or recovery. Restoration uses current credentials once
through normal bring-up, so local failures or Slack retries can still keep it
down. A supported-to-supported switch only records next-launch effects at
confirmation and keeps the running persona. Saving alone does none of this.

Queues, Thread Memory and saved choices stay; accepted `/interject` and cron
work waits for restored service.

Every candidate refusal is explained once, even if unchanged, newly added,
all-refused or part of a `no effective change` preview. Informational refusal
lines add no count or action, and confirming an unchanged refused entry cannot
make it run.

Missing ↔ unsupported is one in-place agent change; same-kind
refused edits and same supported-value rewrites have no effective agent change.
Refusal alone never makes the preview `INVALID`; another validation error does.

Removal, destructive identity edits and key-changing renames follow ordinary
retirement even if either entry is refused. A rename removes the old key and
adds the new one; accepted work stays under its original key. Destructive
replacement resets identity/incarnation and choices.

A refused new identity is recorded but never served; its kept-session wording
does not preserve the retired old identity's conversation. Read both halves before confirming, or
revert the identity edit. For example:

```text
persona "alpha" (key=alpha) is added: agent must name a supported agent: "claude", "codex". It will not run until a supported agent is added; its session and conversation are kept.
DESTRUCTIVE: persona "alpha" (key=alpha) working_directory changed to "/srv/work/alpha2": the old identity will be retired: its session stopped and never resumed. The new identity is recorded: agent must name a supported agent: "claude", "codex". It will not run until a supported agent is added; its session and conversation are kept.
persona "alpha" (key=alpha): channels changed: applied in place immediately, instance kept. agent must name a supported agent: "claude", "codex". It will not run until a supported agent is added; its session and conversation are kept.
```

The missing-key composites use the missing-key reason from the table instead.
In a restoration combined with changed credentials, the credentials clause is
`credentials file "<path>" changed: the new content is used for bring-up`, or
`credentials file "<path>" changed: it cannot be used (<cause>)`; no separate
connection swap is promised. Fix an unusable file before confirming.

One persona's effects share one line, joined by `; `, for example
`persona "bravo" (key=bravo): channels changed: applied in place immediately, instance kept; credentials file "<path>" changed: a new connection opens, then the old one closes, instance kept.`
A persona's own next-launch effects come one per group, each with its
warning, if any: the selected `claude_config_dir` or `codex_home` and `model`/`effort` effects
first, then the prompt-key effect, then the reaction effect, then the Agent switch, for example
`persona "bravo" (key=bravo): claude_config_dir changed: takes effect at its next launch, which starts fresh (the conversation is not resumed), instance kept until then; ack_reaction changed: takes effect at its next launch or the next server start, whichever comes first, instance kept.`

**Invalid.** When the edit can't be applied, the preview is one line and
nothing else, and [`reload-invalid`](#reload-invalid) is logged:

```text
INVALID: <error> Nothing will be applied.
```

The error is a message from [Configuration rejections](#configuration-rejections),
or `the configuration file "<path>" does not exist.` or
`the configuration file "<path>" cannot be read (<errno>).`
Configuration, authority and preview reads have no size cap; credentials
and agent-director settings keep their independent 64 KiB limits.

**No effective change.** The bytes differ but nothing would change, for
example a whitespace or key-order edit, or a setting written out with its
default value:

```text
A configuration change is pending; nothing has been applied. no effective change: applying it would change no persona and no server-wide setting.
```

A source-only edit preserves assignment values and order. Confirming it advances the application revision, records the exact reviewed source bytes and logs
[`reload-noop`](#reload-noop).

**Logged once.** The same preview goes to `server.log` under
[`reload-preview`](#reload-preview) (or `reload-invalid`), once each time the
change differs from the one last logged, not at every check. The file can be
rewritten without a new log line: if an added persona's directory, or a
changed selected Agent Folder (`claude_config_dir` for Claude, `codex_home` for Codex), is created later, or a persona's own prompt file is fixed, its line in the file changes,
but the log keeps the old one. The file is the current preview. Confirmation
can refresh an invalid review and log its pending error again; see
[`reload-invalid`](#reload-invalid) for ordinary and restart sequences.

If the check can't gather a fact the preview needs, it logs one line, and the
preview says that fact `could not be checked` instead of guessing:
`[slack] reload: cannot check <what>: <error>; the preview says it could not be checked`.
`<what>` is `whether the added persona "<name>" (key=<key>) can come up`,
`the claude_config_dir of persona "<name>" (key=<key>)` or
`the codex_home of persona "<name>" (key=<key>)` (a changed Agent Folder),
`the bring-up state of persona "<name>" (key=<key>)` or
`the append_system_prompt_file "<path>"` (a persona's own). The line is logged once, and again
only after a check that gathered every fact. It is an internal error: report
it as a bug.

**Withdrawing a change.** Revert only the intended edits; preserve unrelated
pending input. Use `cancel` to clear declared assignments, or `revise` to keep
a smaller complete set. Reverting configuration alone does not cancel intent.
The authority is an envelope, not a configuration file: never copy it over
`config.json`. When input matches the reviewed source and no requested intent
remains, the next check removes the preview and logs
[`reload-nothing-pending`](#reload-nothing-pending). Detected reversion still
invalidates the earlier confirmation.

### Confirming a pending change

A running server applies a `config.json` edit only when its preview is
confirmed: with the operator's say-so, rename `config.json.pending` to
`config.json.apply` in the same state directory. The operator may do the
rename, or direct an agent (such as a Claude session running this skill) to
do it. No CLI subcommand, MCP tool or HTTP endpoint applies a change, by
design; saving, restarting and rebooting apply nothing.

1. Read the preview and diff `config.json` against the record's exact reviewed source (see
   [Pending changes](#pending-changes)). The confirmation applies every edit
   in `config.json` plus the matching declared intent; inspect both lifecycle
   and channel-review lines. Copied fields and mode-only edits are not channel
   assignments. If it reads `INVALID`, fix the input or stale declaration first.
2. Finish editing and requesting. Refresh when applied choices, identity,
   destination, intent or current membership/leave evidence changes. Detected
   configuration or credential changes also supersede the review, even when
   reverted. After a stop, use the fresh preview after recovery and current
   startup membership validation.
3. With the operator's say-so, rename the preview:

   ```sh
   STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
   mv "$STATE/config.json.pending" "$STATE/config.json.apply"
   ```

4. The next check revalidates the review, records its attempted outcome and
   applies the reviewed mode, list, identity and matching intent consumption
   durably together. Publication precedes teardown, in-place updates,
   reconnects and bring-ups. Cleanup follows successful
   activation; deleting a file is not proof of consumption. Definite failure
   preserves pending intent and needs fresh review. An uncertain write keeps
   exact transaction evidence for recovery, never a second assignment.
   Obsolete or spent reviews apply nothing; see
   [`reload-stale-confirmation`](#reload-stale-confirmation) and
   [`reload-review-outcome`](#reload-review-outcome).
5. Watch `server.log` for the outcome:

   ```sh
   grep -h -E 'reload-(applied|noop|invalid|stale-confirmation|record-write-failed|request-[a-z-]+|review-[a-z-]+)|reload: ' "$STATE"/server.log | tail
   ```

   [`reload-applied`](#reload-applied) (or [`reload-noop`](#reload-noop))
   is logged once every teardown, reconnect attempt and bring-up has
   settled, possibly minutes later; a persona that is `retrying` at that point isn't up yet. See
   [I confirmed but nothing happened](#i-confirmed-but-nothing-happened) for
   every other outcome.

What changes at once, with no restart:

- **Added and removed personas** (a rename is one of each), the preview's
  `is added` and `is removed` lines. See
  [A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change).
- **A kept persona's `credentials_file` path or `working_directory`**, the
  preview's `DESTRUCTIVE: … changed to "<path>" …` lines. The persona is torn
  down and brought up fresh from its new entry: its old session is ended,
  its agent-director row kept and its old conversation never resumed, it
  starts a new conversation on the same instance, and the new credentials
  file is read. When the old session could not be ended, the new
  conversation starts only once a later kill of it succeeds (the
  `agent-director kill of cscb_<key> failed` row there).
  See [A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change).
- **A kept persona's routing settings**, the preview's `… changed: applied in
  place immediately, instance kept` lines: in both modes `channels`, each channel’s `delivery`, `permission_prompts` and `dm.*`. See
  [A persona's routing settings were changed by a confirmed change](#a-personas-routing-settings-were-changed-by-a-confirmed-change).
- **A kept persona's credentials file content** (same path), the preview's
  `credentials file "<path>" changed …` lines. A persona that is up is
  reconnected: the new connection opens, then the old one closes, and its
  instance, MCP session and conversation are kept. A persona still retrying
  its bring-up retries with the new content. A persona broken by its
  credentials is brought up again, and its launch reaches its kept
  instance, so its conversation is kept. For a persona that is up or
  retrying, a new file that can't be used changes nothing and logs
  [`persona-credentials-change-failed`](#persona-credentials-change-failed);
  the change stays pending. A persona broken by its credentials whose new
  file can't be used is still brought up again: it logs its `persona-start`
  line and its usual class line (`persona-credentials-invalid`,
  `-missing`, `-unreadable` or `-refused`), stays broken, and nothing is
  pending until the file changes again.
- **The channel-mode switch `channel_mode`**, the preview's
  `server-wide setting channel_mode changed: turns … mode on …` line.
  It selects `strict` or `open` in place, from the next event, tool call,
  permission prompt and notice. A mode-only change preserves shared channel
  choices, their order and the destination in the sole authority; it assigns
  no channel and keeps every instance, conversation, Slack connection and
  MCP session. Current membership still gates delivery; an unassigned
  discovered entry uses `off` in strict or `mentions` in open. Already posted
  prompts stay answerable. See [Channel modes](../../docs/channel-modes.md#channel-modes).
- **`stop_hook_bootstrap`, own or inherited.** Subsequent AD-state reminder
  checks use the confirmed value immediately, including opt-out. The running
  session is kept; no relaunch is needed.

Next-launch and other server-wide settings are recorded and take effect later (see
[Next-launch and server-wide settings](#next-launch-and-server-wide-settings)).
Never delete the authority to apply an edit or recover a failed start.
Preserve it with prepared input and pending evidence, and restore trustworthy
authority when recovery is needed (see [Starting without the record](#starting-without-the-record)).

### Next-launch and server-wide settings

A confirmation records the changes below in `config.json.last-applied`.
The running instance, conversation and Slack connection are kept until the
listed action. `channel_mode` and `stop_hook_bootstrap` (own or inherited)
already apply in place at confirmation: the mode governs the next event,
tool call, prompt and notice, and the reminder setting governs subsequent
AD-state reminder checks with the same session. Neither waits for a server
start (see [Confirming a pending change](#confirming-a-pending-change)).

| Preview line | After the confirmation | To carry it out sooner |
|---|---|---|
| `claude_config_dir changed` (`takes effect at its next launch`, or a top-level setting `inherited by …`) | Recorded. It reaches each persona at its next launch: when the bot dies (a crash or a failed health check), at `clean_restart --server`, or `clean_restart <bot>…` naming it, at `stop --stop-bots` then `start`, or after a host reboot. A changed `claude_config_dir` makes that launch start a new conversation on the same instance; nothing is deleted, and the old conversation stays in the old directory. | Relaunch the bots: `claude-slack-channel-bots clean_restart <bot> [<bot>…]` for the personas it names, `claude-slack-channel-bots clean_restart --server` from a terminal, or `stop --stop-bots` then `start`. Each cuts off the relaunched bots' current turns. A plain restart reconnects running bots, which is not a launch. |
| `model changed`, `effort changed` or `model, effort changed` (`takes effect at its next launch, which starts fresh … unless its model and effort then match …`) | Recorded. It reaches the persona at its next launch, the same launches as the `claude_config_dir` row. That launch starts a new conversation on the same instance unless the values then match the ones its conversation started with; nothing is deleted, and the old conversation is kept. | The same relaunches as the `claude_config_dir` row. |
| `append_system_prompt_file changed` or `system_prompt_mode changed` (`takes effect at its next launch`, or a top-level setting `inherited by …`) | Recorded. For Claude, it reaches each persona at its next launch, the same launch events as for `claude_config_dir`, with its instance and conversation kept, subject to the resume exceptions in [Pending changes](#pending-changes). Codex gets it only at its next fresh Conversation; resume retains stored instructions. | For Claude, relaunch the bots: `claude-slack-channel-bots clean_restart --server`, or `stop --stop-bots` then `start`, subject to those exceptions. For Codex, use the [fresh-Conversation procedure](#the-personas-own-file); either relaunch command alone can resume the saved instructions. A plain restart is not a launch. |
| `queued_ack_reaction changed` or `ack_reaction changed` (`takes effect at its next launch or the next server start`, or a top-level setting `inherited by …`) | Recorded. The persona uses the new value from its next launch or from the next server start, whichever comes first, with its instance and conversation kept. | Restart the server: `claude-slack-channel-bots stop && claude-slack-channel-bots start`, which needs no relaunch, or `clean_restart --server`. |
| `server-wide setting <name> changed: once applied, it is recorded and takes effect at the next server start after that.` | Recorded. The running server keeps the value it started with. | Restart. |
| `server-wide setting <name> changed: once applied, it is recorded, and the CLI takes it from the record from then on (the running server does not use it).` | `stop_timeout` or `exit_timeout`. The next `stop` or `clean_restart` uses it. | Nothing. |
| `server-wide setting <name> changed: once applied, it is recorded, the CLI takes it from the record from then on, and the running server uses it from its next start.` | `agent_director_call_timeout_ms`. The next `stop --stop-bots` or `clean_restart` uses it; the running server keeps the value it started with. | Restart, or `clean_restart --server` from a terminal. |

Wait for `reload-applied`, then, with the operator's say-so, run
`claude-slack-channel-bots clean_restart --server` from a terminal, never
from a bot's own session (it would end that session and leave the server
down). It applies the server-start and launch settings above; prompt edits
follow each Agent's instruction timing. The server comes back on the record
and supported personas are relaunched, resuming each
conversation except where a changed `claude_config_dir`, or a `model` or
`effort` that differs from what its conversation started with, starts it fresh.
For Claude, a changed `append_system_prompt_file` or `system_prompt_mode` needs that relaunch,
or `stop --stop-bots` then `start`, subject to its resume exceptions in
[Pending changes](#pending-changes). Codex gets the edit only at its next fresh
Conversation; either command alone can resume its stored instructions. Use the
[fresh-Conversation procedure](#the-personas-own-file) for Codex, or for a Claude
conversation that retains its original instructions. When only next-launch settings of some personas changed,
`claude-slack-channel-bots clean_restart <bot> [<bot>…]` relaunches just
those, and the server keeps running; a bot running it names only other
bots. When
no next-launch setting changed,
`claude-slack-channel-bots stop && claude-slack-channel-bots start` is
enough, and bots keep running undisturbed. The record already holds the
change, so don't delete it.

**Memory-note reads.** Each fresh or reuse launch pre-allows the persona to
read the memory notes in its own config directory and no other; no line is
logged. The saved launch arguments retain this permission on resume; older
conversations keep the permissions they were launched with. A changed `claude_config_dir` takes effect at the persona's next launch.
Personas sharing a config directory read each other's notes without asking.
A persona asked to approve a read of its own notes is one of these:

- a conversation launched by an earlier release, which keeps its saved rules
  on resume; start it fresh to apply the current permissions;
- a config directory through a symlink (see
  [Memory-directory reads](../../docs/bots.md#memory-directory-reads)).

A prompt for another persona's notes is expected: deny it unless the
operator wants that read.

### I confirmed but nothing happened

Look in `server.log` for the lines logged after the rename (the `grep` in
[Confirming a pending change](#confirming-a-pending-change)):

| Line | Meaning |
|---|---|
| [`reload-applied`](#reload-applied) | The change was applied. Personas added, removed, destructively modified, changed in place or with a changed credentials file are handled (a credentials file that can't be used logs [`persona-credentials-change-failed`](#persona-credentials-change-failed) and stays pending); `channel_mode` and own/inherited `stop_hook_bootstrap` apply at once, in place; next-launch and other server-wide settings are recorded (see [Next-launch and server-wide settings](#next-launch-and-server-wide-settings)). A persona that isn't up has its own class line. |
| [`reload-noop`](#reload-noop) | A source-only edit changed no persona or server-wide setting. The authority records the exact reviewed source and new revision; channel choices and their order stay intact. |
| [`reload-invalid`](#reload-invalid), `the confirmed configuration is invalid, so nothing is applied` | A current review confirmed invalid input. Nothing is applied; the confirmation is used up and a refreshed pending-invalid line follows. Fix the file, then confirm the new preview. |
| [`reload-stale-confirmation`](#reload-stale-confirmation) | The confirmation is unreadable, malformed or does not match the current review, without a recorded outcome for its fingerprint. Nothing is applied; still-kept superseded reviews use `reload-review-outcome` below. |
| [`reload-record-write-failed`](#reload-record-write-failed) | A definite failure needs fresh review; unresolved durability needs exact recovery. Preserve prepared input and authority/retirement evidence. |
| [`reload-review-outcome`](#reload-review-outcome), [`reload-review-recovery`](#reload-review-recovery) | A spent review cannot assign again; interrupted noncommitted work keeps intent for fresh review after recovery. An old invalid confirmation found after restart logs `superseded`, followed by fresh pending-invalid, without the confirmed-invalid variant. |
| [`reload-request-invalid`](#reload-request-invalid), [`reload-request-recorded`](#reload-request-recorded), [`reload-request-storage`](#reload-request-storage) | Request validation, intent recording or storage outcome; no application. |
| `[slack] reload: cannot remove the confirmation "<apply path>" (<errno>); it was acted on once and is ignored until its content changes` | The confirmation was acted on once (one of the lines above), but the server couldn't delete it. Durable outcomes also prevent reuse after restart or content reversion. Fix the directory's permissions (or the read-only filesystem), then remove `config.json.apply` by hand. |
| `[slack] reload: apply step <n> (<step>) failed …`, `[slack] reload: updating the server's applied configuration failed: <error>` or `[slack] reload: the server's post-apply work failed: <error>` | An internal error during the apply, or just after its steps. Report it as a bug, with the lines around it. |

No line at all:

- **`config.json.apply` is still there.** The server isn't running, its
  first check after a start hasn't run yet (checks begin once the start's
  bring-up is done), or the file is in a different state directory from the
  server's (see [The server log](#the-server-log)). A confirmation left while
  the server is stopped is processed by the first check after the next start.
- **An earlier confirmed change is still settling.** The next check waits
  for every teardown and bring-up of it, which can take minutes (see
  [A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change)).
- **The file is gone and nothing new was logged.** It was a confirmation
  already acted on that couldn't be deleted (an earlier `cannot remove the
  confirmation` line): the server deletes it silently at a later check, once
  it can. Or it was removed by hand.

### Starting without the record

A fresh install with no authority validates `config.json` and durably records the first applied revision. This is not a recovery path for an existing authority: preserve an unreadable, invalid or unresolved adopted authority together with prepared input and pending evidence, and use [reviewed restore or explicit replacement](#reload-shared-recovery). A baseline written by hand for an upgrade that has not yet started is corrected instead, as [Removed configuration keys](#removed-configuration-keys) says. See [The last-applied record can't be read or is invalid](#the-last-applied-record-cant-be-read-or-is-invalid).

### A first start that fails after recording

A start without a record writes `config.json.last-applied` before the server
binds its port. If that start then fails, the record stays, and every later
start runs it. The usual case is the first start failing on the listening address:

- **Line:** `start` prints its `Server failed to start` block after the
  `Starting from the shared channel authority "<path>" at revision <n>` line, and the
  failure is a `[slack] Fatal:` line with the error from binding
  `bind`:`port` (for example, the port is already in use).
- **Trap:** Fixing `bind` or `port` in `config.json` and starting again
  changes nothing: the next start runs the record, which holds the failing
  values, and fails the same way.
- **Fix:** If the cause is outside the file (another process holds the port),
  free it and start again. Preserve any edited `config.json` for ordinary review after startup. A valid authority with an unusable listening setting is not damaged-state replacement input; the recovery procedure below cannot force that edit into effect.

### `reload-record-write-failed`


```text
:warning: *Configuration change not applied* — "Alpha" (key=alpha); could not write the shared channel authority at "&lt;state dir&gt;/config.json.last-applied" (EACCES). Nothing in the confirmed change was applied. This persona and every other persona keep running as before, and the change stays pending. Fix the cause, for example disk space or permissions, then review the pending change again and confirm it afresh; a failed confirmation is not reused.
```

The retired-key record variant:

```text
:warning: *Configuration change not applied* — "Alpha" (key=alpha); could not write the retired-key record (EACCES). Nothing in the confirmed change was applied. This persona and every other persona keep running as before, and the change stays pending. Fix the cause, for example disk space or permissions, then review the pending change again and confirm it afresh; a failed confirmation is not reused.
```

Each applied persona the confirmed change names receives this once per confirmed change, or every applied persona receives it when the change names none; it has no closing notice, including after a later successful apply.
Fix the cause, then review and confirm the pending change afresh; repeating the same failed confirmation posts nothing more.

- **Line:** `[slack] reload-record-write-failed: …` names the shared authority path and, when available, a safe filesystem error code. At startup no persona comes up. Confirmation distinguishes `application failed` from `application unresolved`.
- **Cause:** The authority or retired-key record could not be written durably; check permissions, free space and directory-sync support.
- **Definite failure:** Prior applied state and pending intent remain. The gesture is not silently retried. Fix the cause, read the fresh preview and confirm again; replaying an attempted/rejected review cannot assign.
- **Unresolved durability:** Preserve authority, prepared input, confirmation and retirement evidence. The serialized check can finish only the exact validated transaction already written, using its original order and publishing once. Changed or unreadable evidence stays unresolved; do not submit a replacement assignment or assume failure/success. Affected new work is held while independently trustworthy work and accepted queues can continue.
- **Reviewed repair:** If exact retained-transaction recovery cannot resolve the evidence, use [owned restoration or explicit replacement](#reload-shared-recovery); never infer a lost outcome.
- **Cleanup failure after commitment:** The consumed outcome remains authoritative even if `config.json.apply` cannot be removed. Fix the filesystem cause; do not repeat the assignment. Never delete the authority or promote unconfirmed input.

### `reload-shared-recovery`

This uses `config.json.request`, the existing preview and the confirming rename; there is no recovery subcommand. Preserve the authority, retirement evidence, request, confirmation, original `config.json` and accepted queues before repair. Never hand-edit the envelope or treat an older snapshot as trustworthy.

- **Owned restore:** while the process still holds its latest validated state, choose `restore` below. It retains that owner's order, identities, leave boundaries, attempt history and unrelated pending intent; no snapshot field is accepted. Wait for `restoration staged`, then stop and start the server to obtain the recovery preview; staging freezes ordinary mutations while unchanged trustworthy projections and accepted queues may continue.
- **Damaged start:** if no owner anchor remains, prepare `replacement-config.json` separately using the current configuration schema and deliberately chosen personas/channels. Keep `config.json` unchanged and choose `replace` below. Every replacement choice and lifetime is new: numeric continuity and recovery of lost preferences, leave or attempt history are not claimed, and lost attempt outcomes stay unresolved.

A restored or new choice that ends at `thread_hybrid` starts with its Joined Threads empty: its preview line ends `Joined Threads forgotten, not restored.`, and the persona joins each thread again as it would a new one (see [Threads in `thread_hybrid` channels](../../docs/channel-modes.md#threads-in-thread_hybrid-channels)).

For an initial repair, the following writes only a request, never the authority. Set `RECOVERY_ACTION` to `restore` for the still-running owner; `replace` reads the separately prepared replacement file.

The example hashes the exact current damaged bytes, regardless of apparent recovery fields inside them. Use the separate revision example below only for a known retained cold stage.

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
RECOVERY_ACTION=replace
python3 - "$STATE" "$RECOVERY_ACTION" <<'PYRECOVERY'
import base64, hashlib, json, os, pathlib, sys, uuid
state = pathlib.Path(sys.argv[1])
action = sys.argv[2]
assert action in ("restore", "replace")
evidence = (state / "config.json.last-applied").read_bytes()
evidence_hash = hashlib.sha256(evidence).hexdigest()
request = {"format": "cscb-review-request-v1", "request_id": uuid.uuid4().hex,
           "evidence_sha256": evidence_hash, "action": action}
if action == "replace":
    chosen = (state / "replacement-config.json").read_bytes()
    request["replacement_source_base64"] = base64.b64encode(chosen).decode("ascii")
path = state / "config.json.request.next"
with open(path, "w", encoding="utf-8") as output:
    os.chmod(path, 0o600)
    json.dump(request, output)
os.replace(path, state / "config.json.request")
PYRECOVERY
```

For damaged start, run `claude-slack-channel-bots start` to stage the request; runtime startup remains refused. Read the complete `config.json.pending`: it shows the boundary, local revision, intent generation, each new or restored choice and the loss/preservation clauses. Rename that exact preview as [Confirming a change](../../docs/reload.md#confirming-a-change) describes, then run `claude-slack-channel-bots start` again; activation consumes the review once through the same durable authority.

To deliberately revise an unactivated cold replacement, first obtain `review pending` from the procedure above and read its preview. Use this example only while that validated retained stage is unchanged; apparent fields in damaged JSON do not establish a stage.

Prepare the revised `replacement-config.json` separately, keeping the original evidence and prepared input. This reads the known stage's original evidence hash and generates a fresh request ID:

```sh
python3 - "$STATE" <<'PYREVISION'
import base64, hashlib, json, os, pathlib, sys, uuid
state = pathlib.Path(sys.argv[1])
retained = json.loads((state / "config.json.last-applied").read_bytes())["recovery"]
assert retained["phase"] == "review" and retained["request"]["action"] == "replace"
original = base64.b64decode(retained["evidenceBase64"], validate=True)
evidence_hash = hashlib.sha256(original).hexdigest()
assert evidence_hash == retained["request"]["evidence_sha256"]
chosen = (state / "replacement-config.json").read_bytes()
request = {"format": "cscb-review-request-v1", "request_id": uuid.uuid4().hex,
           "evidence_sha256": evidence_hash, "action": "replace",
           "replacement_source_base64": base64.b64encode(chosen).decode("ascii")}
path = state / "config.json.request.next"
with open(path, "w", encoding="utf-8") as output:
    os.chmod(path, 0o600)
    json.dump(request, output)
os.replace(path, state / "config.json.request")
PYREVISION
```

Run `start` again, read the fresh preview and confirm it by rename before the activating start. Invalid revisions do not activate the proposal, and a replacement cannot revise an owned restoration stage.

While the stage is retained, a revision that reuses its current or any earlier request ID is refused as `request unresolved`, even with that request's earlier bytes put back. Activation forgets the earlier IDs, so give every revision and every later repair a fresh ID.

To cancel an unactivated cold replacement, use the ordinary cancel grammar with the **current retained intent generation**, also shown in the preview (initially zero). This records cancellation without needing readable `config.json`; run `start` to process it:

```sh
jq -n --slurpfile s "$STATE/config.json.last-applied" --arg id "cancel-$(date +%s)-$RANDOM" '
  {format:"cscb-review-request-v1", request_id:$id,
   intent_generation:($s[0].pendingIntent.operator.generation // 0), action:"cancel"}
' > "$STATE/config.json.request.next"
mv "$STATE/config.json.request.next" "$STATE/config.json.request"
claude-slack-channel-bots start
```

Accepted cancellation advances the generation and retains its tombstone, original damaged evidence and prepared bytes; it does not activate the proposal. Replaying the same cancellation request cannot cancel a later proposal.

Rerunning this generator creates a new cancellation request for the current proposal. Old confirmations cannot revive a cancelled proposal; a later replacement requires a fresh ID and fresh review.

| Status after `[slack] reload-shared-recovery:` | Meaning and action |
|---|---|
| `unresolved` / `request refused` | No usable owner anchor or request binding. Preserve evidence, correct access and request fields, and choose only the applicable restore/replace path above. |
| `restoration staged` / `review pending` | The proposal is inert. Restart for the owned stage, read the current preview, confirm by rename and start again. |
| `request unresolved` | Input/request no longer binds the stage; an observed change revokes the old confirmation. Use the bound request or a fresh replacement ID and review the new pending file. |
| `proposal cancelled` | No configuration activated; the line gives the retained intent generation. A fresh replacement ID is required for another review. |
| `cancellation not recorded` / `revision not recorded` | A definite storage failure left the prior proposal inert. Preserve request/evidence and retry the operation when storage is trustworthy. |
| `stage unresolved` / `repair unresolved` | Preserve staged evidence and prepared input; correct the reported safe filesystem cause and restart to verify the retained stage. |
| `durability unresolved` | The operation may already be installed. Preserve authority, retirement evidence, request, confirmation and prepared input; restart to recover the retained outcome **before any new review**. This is not definite nonactivation or permission to reconfirm. |
| `confirmation not activated` | A definite failure or stale gesture; read the genuinely fresh pending preview after recovery before confirming again. |
| `durable repair activated` / `retained repair activation` | The repair is consumed once; the latter reports its retained order on a later start, without applying it again. Current authenticated membership is still required. Only in the run whose start activated the repair, each affected persona posts a [*Channel state recovered*](#shared-state-recovered) report with `cause=repair` once membership is verified; a later start has only the retained line, so don't wait for that report (see that entry). |

History is not current membership. Missing membership or eligibility evidence remains unresolved; independently provable work may progress, but a wholly unprovable authority cannot expose runtime configuration. Repair preserves accepted work under its original keys, content, context and FIFO; unrelated input remains for ordinary review.

The authority keeps the damaged state's exact bytes and the separately prepared input privately only until activation. Activation keeps just the request's ID, action and evidence hash, so the copies preserved before repair are the lasting ones. A request matching them left in place applies nothing.

Repair never retries an unknown or proven-not-applied assignment, and finite Slack retries cannot recover events never accepted. For a channel's unresolved absence order, the ordinary reviewed assignment may explicitly replace that conflict: its preview distinguishes retained history, the removal boundary and a new future preference, requiring fresh membership. It recovers no lost Joined Threads.

### `reload-request-invalid`

- **Line:** `[slack] reload-request-invalid: <invalid or stale>; intent generation=<n>. Applied configuration is unchanged. Preserve the request and input; use the current generation and target declaration for a fresh request.`
- **Fix:** Check the exact [request fields](../../docs/reload.md#editing-the-configuration), current generation/incarnation and intended declaration. Unknown fields, duplicate key/channel entries, obsolete targets or reuse of an ID for a different payload cannot partially change intent. Preserve unrelated input and submit a fresh ID; use `revise` when intent already exists.

### `reload-request-recorded`

- **Line:** `[slack] reload-request-recorded: <recorded or duplicate>; intent generation=<n>. Applied configuration is unchanged. Review the pending file before confirming.`
- **Meaning:** Intent only. The controller suppresses duplicate-request log repeats; a replay is never a fresh same-value assignment. Inspect the preview before the separate confirming rename.

### `reload-request-storage`

- **Line:** `[slack] reload-request-storage: <failed or unresolved>; intent generation=<n>. Applied configuration is unchanged. Preserve the request and input; use the current generation and target declaration for a fresh request.`
- **Fix:** Preserve both files and authority evidence. Resolve the storage cause and any uncertainty before reading the current generation and preparing fresh intent; do not assume an unresolved request was recorded or discarded.

### `reload-review-recovery`

- **Line:** `[slack] reload-review-recovery: <recovered or unresolved>; the interrupted confirmation did not activate.` `recovered` adds `Pending intent remains; a fresh review and confirmation are required.` `unresolved` adds `Preserve authority and retirement evidence; affected new work remains held until retirement recovery succeeds.`
- **Fix:** Preserve the named evidence and repair storage; do not remove retirement protection or resubmit old authorization. After recovery, use the fresh review with current membership. This line concerns interrupted noncommitted work, distinct from exact committed-transaction recovery above.
- `[slack] reload: recovered persona bring-up failed: <safe cause>` or `[slack] reload: recovered activation lifecycle failed: <safe cause>` reports a recovery lifecycle failure. Preserve surrounding diagnostic lines and report it; neither licenses a second assignment.

### `reload-review-outcome`

- **Line:** `[slack] reload-review-outcome: <superseded, attempted, rejected or consumed>; this confirmation cannot assign again. Review the current pending file for a new confirmation.`
- **Meaning:** Durable history spends the review independently of file cleanup. Replaying a consumed copy is not `reload-noop`; cancelled/redeclared intent or matching input bytes cannot revive it.
- **Kept outcomes:** CSCB keeps the review outcome it recorded last, plus any outcome an interrupted change or an active repair still needs, and this line appears only while that review's outcome is kept. A confirmation whose outcome is no longer kept is refused as stale instead ([`reload-stale-confirmation`](#reload-stale-confirmation)) and applies nothing. Either way a spent review never assigns again, including a consumed copy left at the apply path because cleanup failed.
- **Fix:** Read the current pending preview and confirm it afresh for any remaining work; never reuse the old confirmation.

### `reload-nothing-pending`

- **Line:** one of two variants:
  - `[slack] reload-nothing-pending: the configuration file and the credentials files it references match what is applied; no change is pending, and the pending-change file "<pending path>" is removed`,
    when that check removed `config.json.pending`;
  - `[slack] reload-nothing-pending: the configuration file and the credentials files it references match what is applied; no change is pending`,
    when there was no `config.json.pending` to remove (for example it was
    deleted by hand, or never written).
- **When:** once, when neither differing input nor requested intent remains,
  not at every check. It is logged only after `config.json.pending` is gone. Two cases:
  - an edit of `config.json` or of a credentials file was reverted, so the
    files match what is applied again;
  - the first check after a start removed a `config.json.pending` left over
    from before, which the start made obsolete: it read a changed credentials
    file, or `config.json` was put back to its reviewed source while the server
    was stopped. A restart never promotes an unconfirmed configuration edit.
- It is never logged at a clean start, where nothing was waiting and no
  leftover file was found. After a start, it is logged only if the first
  check actually removed a leftover file.
- **Meaning:** Nothing is waiting to be applied. Input matches the reviewed
  source and credentials, and no explicit request remains. Applied automatic
  choices can still differ from copied source fields; input is never rewritten.
- **Fix:** None. It is informational. If the removal failed, a plain
  `[slack] reload: cannot remove the pending-change file …` line comes
  first, and this line follows once a later check removes the file. If the
  file was removed but its directory could not be synced, the
  `[slack] reload: removed the pending-change file … but could not sync its directory …`
  line comes first and this line follows at once.

### `reload-preview`

- **Line:** every line of the preview in `config.json.pending`, each as
  `[slack] reload-preview: <preview line>`. The first is the header, and it
  ends with where the preview is written. This excerpt abbreviates the removal
  line: the log adds `; <n> open queued items kept, delivered only if a persona with the same key is added again`
  before its final period (`item` when the count is one):

  ```text
  [slack] reload-preview: A configuration change is pending; nothing has been applied. personas: 0 added, 1 removed, 0 destructively modified, 0 modified in place, 0 with changed credentials; server-wide settings: 0 changed. (preview in "<pending path>")
  [slack] reload-preview: DESTRUCTIVE: persona "<name>" (key=<key>) is removed: the persona will be retired: its session stopped and never resumed.
  ```

  The ` (preview in "<pending path>")` part is missing when the pending file
  couldn't be written (a plain `[slack] reload: cannot write the pending-change file …`
  line says why).
- **When:** once each time the pending change differs from the one last
  logged: an edit made, changed again, or a credentials file re-saved with
  new content. Also once at the first check after each start while a change
  is still pending. Not at every check, and not when the file is only
  rewritten.
- **Meaning:** Informational. Configuration or credentials content differs,
  or explicit assignment intent is pending even with unchanged bytes, and
  the candidate is valid. Nothing has been applied. Each line is explained under
  [Pending changes](#pending-changes).
- **Fix:** Review the preview (the file is the current one). To withdraw the
  change, revert only the intended edit and cancel or revise any declared
  assignments (see [Pending changes](#pending-changes)). To apply
  a `config.json` edit, see
  [Confirming a pending change](#confirming-a-pending-change).

### `reload-invalid`

- **Line:** one line, with the full error:

  ```text
  [slack] reload-invalid: the pending configuration is invalid and nothing will be applied: <error> (preview in "<pending path>")
  ```

  For example
  `… nothing will be applied: loadPersonaConfig: malformed JSON in "<config path>" at line 1, column 17. (preview in "<pending path>")`.
  The ` (preview in "<pending path>")` part is missing when the pending file
  couldn't be written. `config.json.pending` holds the one line
  `INVALID: <error> Nothing will be applied.`
- **When:** pending detection logs this line once for each new invalid
  review, including the first check after a start while invalid input is
  pending. Further unchanged checks are quiet. An invalid preview never
  emits `reload-preview`; confirmation processing has the sequences below.
- **Confirmed variant:** when a confirmation (`config.json.apply`) matches a
  current, unused review of an invalid candidate, it first logs:

  ```text
  [slack] reload-invalid: the confirmed configuration is invalid, so nothing is applied: <error>
  ```

  For example
  `… so nothing is applied: loadPersonaConfig: malformed JSON in "<config path>" at line 3, column 5.`
  On an ordinary confirmation check, this confirmed-invalid line is followed
  by a new pending-invalid line as the server writes a refreshed `INVALID`
  preview with a new review fingerprint. The earlier pending-time line was
  already logged when the original preview was written. Further unchanged
  checks emit neither line again.
- **After restart:** a confirmation of the prior invalid review is
  superseded. The first check logs [`reload-review-outcome`](#reload-review-outcome)
  with `superseded`, then the pending-invalid line for the fresh review and
  writes its `INVALID` preview. It does not log the confirmed-invalid variant;
  later unchanged checks stay quiet.
- **Cause:** the edited `config.json` fails to parse or validate (the
  `<error>` is a message from
  [Configuration rejections](#configuration-rejections); an unknown key whose
  name could be a pasted token is counted, not shown), or `config.json` is
  missing or can't be read while a record exists:
  `the configuration file "<config path>" does not exist.`,
  or `the configuration file "<config path>" cannot be read (<errno>).`
  Configuration, authority and preview reads have no size cap. Credentials
  and agent-director settings retain their independent 64 KiB limits.
- **Effect:** Nothing is applied. The server keeps running the last-applied
  record. A confirmation of an invalid candidate is used up: it applies
  nothing, and it isn't acted on again.
- **Fix:** Correct `config.json` at the position or rule the error names, or
  restore it (see withdrawing under [Pending changes](#pending-changes)).
  Within about 5 s the check writes the new preview, or removes the pending
  file and logs `reload-nothing-pending` if input matches the reviewed source
  and credentials and no explicit request remains.
  After the confirmed variant, the old confirmation can't be reused: read the
  new `config.json.pending` once the fix is in, then confirm it (see
  [Confirming a pending change](#confirming-a-pending-change)).

### `reload-applied`

- **Line:**

  ```text
  [slack] reload-applied: applied the confirmed configuration change without a restart (personas: 0 added, 1 removed, 0 destructively modified, 0 modified in place, 0 with changed credentials; server-wide settings: 0 changed); the last-applied record "<record path>" now holds it
  ```

  The counts are the ones in the preview's header.
- **When:** a current, unused confirmation (`config.json.apply`) passed
  revalidation and durably activated the reviewed change. Its matching intent
  consumption and outcome were committed with the applied mode, choices and
  identities before cleanup. The line follows the lifecycle work settling;
  cleanup failure cannot authorize a second assignment.
- **Meaning:** The `config.json.last-applied` envelope holds the exact reviewed
  source bytes separately from its applied configuration and ordered choices.
  The original `config.json` is untouched, and every later start runs the
  authority's applied state. `channel_mode` applies in place from the next
  event, tool call, prompt and notice; own or inherited `stop_hook_bootstrap`
  applies to subsequent AD-state reminder checks, retaining the session.
  Other settings keep the timing in
  [Next-launch and server-wide settings](#next-launch-and-server-wide-settings),
  including the CLI's immediate use of the recorded timeouts.
- **What happens to personas now:** the apply switches the persona set the
  server runs at once. Message delivery, the up check, the notifier and the
  permission poller read that set at each use. Then:
  - a removed persona (or the old key of a renamed one) is torn down: its
    Slack connection is closed and its instance killed; its agent-director
    row is kept until agent-director's `expire` removes it, but its key is
    retired, so its conversation is never resumed; its permission
    prompts stay in Slack as posted, and clicking one does nothing (see
    [A persona was added or removed by a confirmed change](#a-persona-was-added-or-removed-by-a-confirmed-change)).
    In the moment before its teardown it is already out of service:
    - each event it receives is dropped, with
      `[slack] persona-routing: no applied persona with key=<key> — event not delivered to it`;
    - `/interject` for it returns 404 (`Persona not found in the applied config`);
    - a new MCP session from its working directory matches no persona and
      is disconnected (`Session connected with CWD "<path>" — no matching persona`);
    - an MCP session of it that is still registered stays connected, but
      each tool call it makes fails with
      `Tool "<name>" refused: persona key=<key> is not an applied persona.`;
    - the permission poller skips its spawn
      (`spawn <id> names no applied persona (persona=<key>) — skipping`), and
      a notice for it is dropped
      (`persona-notifier: no applied persona with key=<key> — notice dropped`);
      once its teardown starts, and until it completes, a notice for it is
      not dropped: it goes to `server.log` and a `persona-teardown-notice`
      entry in `startup-errors.log` (see
      [A notice raised during a teardown](#a-notice-raised-during-a-teardown));
    - it is never restarted or relaunched again;
  - a kept persona's routing settings take effect at once, for the next
    message, notice or prompt: `channels` (each entry's `delivery` included)
    and `permission_prompts`, plus `dm.*`, in both modes;
  - a kept persona's own or inherited `stop_hook_bootstrap` change applies
    immediately to subsequent AD-state reminder checks, with the same session;
  - a kept persona's `reaction_notices` change applies immediately in place,
    in both modes, with the same session;
  - a kept persona's `claude_config_dir`, `model` or `effort` change takes effect at its next launch (a relaunch after the bot dies, a
    `clean_restart --server`, or `clean_restart <bot>…` naming it, `stop --stop-bots` then `start`, or a host reboot; a
    plain `stop` and `start` attempts reconnect of the existing conversation using its saved launch arguments), which launches the new
    declaration; until then its instance runs as launched. A changed
    `model` or `effort` makes that launch start a new conversation only when
    the values then differ from the ones its conversation started with;
  - a kept persona whose `credentials_file` path or `working_directory`
    changed is torn down, like a removed persona, then brought up fresh from
    its new entry, like an added one: its old instance is ended and its row
    kept, its old conversation is never resumed, it starts a new
    conversation on the same instance, and it reads the new credentials
    file;
  - an added persona is brought up and launched, as at a start (its
    `persona-start` line, then `up at apply — launching` or a class line);
  - a persona with a changed credentials file (same path) is reconnected
    with it when up (`reconnected with its changed credentials; its
    instance and MCP session are kept`), retries with it when retrying, and
    is brought up again when broken by its credentials. For a persona that
    is up or retrying, a new file that can't be used leaves it as it was and
    logs [`persona-credentials-change-failed`](#persona-credentials-change-failed),
    and that change stays pending (see [Pending changes](#pending-changes)).
    A persona broken by its credentials whose new file can't be used is
    brought up again anyway, logs its usual class line (for example
    `persona-credentials-invalid`) and stays broken; nothing is pending.

  The next start runs the authority's applied state and takes up settings
  that require a server start. `channel_mode` and own/inherited
  `stop_hook_bootstrap` are already in force (see
  [Next-launch and server-wide settings](#next-launch-and-server-wide-settings)); the record already holds the change, so don't delete it.
- **Fix:** None. If `config.json.pending` is written again after this line,
  something is still pending: see [Pending changes](#pending-changes). With
  nothing left pending, no `reload-nothing-pending` line follows; this line
  says what happened.

### `reload-noop`

- **Line:** `[slack] reload-noop: the confirmed configuration has no effective change, so no persona and no server-wide setting changed; the last-applied record "<record path>" was rewritten with it`
- **When:** A current, unused review confirms a source-only edit such as whitespace, key order or an explicit default (`channel_mode: "strict"` when already strict). A same-value explicit assignment is ordered and is not this case.
- **Meaning:** Exact reviewed source and the application revision are recorded without changing channel assignment values/order or live sessions. Matching intent is consumed together with the review; automatic choices and unrelated pending input are retained. A `claude_config_dir` spelling change for the same real directory does not relaunch the persona; its next spawn derives its memory-read rule from the newly recorded path.
- **Fix:** None. A consumed-copy replay applies nothing: it logs [`reload-review-outcome`](#reload-review-outcome) while that review's outcome is still kept, and [`reload-stale-confirmation`](#reload-stale-confirmation) once it is no longer kept.

### `reload-stale-confirmation`

- **Line:** `[slack] reload-stale-confirmation: the confirmation "<apply path>" <reason>; nothing is applied`. The reason describes a mismatch, unreadable/nonregular file or malformed fingerprint, never file contents.
- **Cause:** The review no longer binds current mode, identity, assignment order/choices, destination, intent, membership/leave evidence or detected configuration/credential content. A detected change followed by reversion still invalidates it; so do cancellation/redeclaration and a new start. A stopped confirmation is assessed against recovered state and current startup membership evidence, not historical membership.
- **Older copies:** A still-kept superseded, attempted, rejected or consumed review logs [`reload-review-outcome`](#reload-review-outcome). Matching bytes do not revive it. An incomplete save can produce a preview that the completed input supersedes; a hand-made fingerprint is not authorization.
- **Effect:** Nothing applies. Obsolete/malformed confirmations are removed when possible, and remaining pending work gets a current preview. Prepared configuration and pending intent survive.
- **Fix:** Finish the input/request, wait for the fresh preview (normally about 5 s), read it and rename it as [Confirming a pending change](#confirming-a-pending-change) describes. Use `refresh` when you need a new review of current facts; never compute or edit the fingerprint. Configuration and preview size have no cap; credentials keep their independent limit.
- **Cleanup:** `[slack] reload: cannot remove the confirmation "<apply path>" (<errno>); it was acted on once and is ignored until its content changes` means cleanup failed, not that a durable outcome is forgotten. The server retries deletion silently; fix permissions or the read-only filesystem. A successful unlink whose directory sync failed logs `[slack] reload: removed the confirmation "<apply path>" but could not sync its directory (<errno>); it may reappear after a crash`. Durable consumed outcomes reject even a reappearing copy. A valid confirmation is kept through activation; it is not deleted ahead of success.

### The last-applied record can't be read or is invalid

- **Line:** `[slack] Fatal: last-applied record error — <cause>` names `config.json.last-applied`; malformed JSON identifies only its position, never its contents.
- **Cause:** The shared authority is unreadable, is not a regular file, is malformed or fails schema/evidence validation.
- **Effect:** Startup refuses without falling back to `config.json`. Shared authority and configuration have no size cap; credentials and agent-director settings keep their independent 64 KiB limits. Neither writable storage, elapsed time, a queue acceptance nor a new mention proves missing state recovered, and no default listening choice supplies it.
- **Fix:** Preserve the authority, prepared input and pending evidence. Correct read/permission failures before requesting [reviewed recovery](#reload-shared-recovery); unreadable or nonregular evidence cannot be staged. Only the running owner can supply a restoration anchor; without one, explicitly review replacement choices and lost history. Never delete the record or import an older copy as authority.
- **A hand-written record that has never started:** when `<cause>` is a removed-key message from a record written by hand for an upgrade, correct both baseline files as [Removed configuration keys](#removed-configuration-keys) says. Reviewed repair is for an adopted authority. That start also logs `[slack] reload-shared-recovery: unresolved. No trustworthy authority anchor; …`, and the refusal ends "restore trustworthy authority evidence before starting again". For this record, correcting both baseline files is that restoration; it needs no request.

### The retired-key record can't be read or is invalid

The server keeps the persona keys it holds as retired in `retired-keys.json`,
in the state directory beside `config.json.last-applied`. Only the server
writes it; it is absent until a key is first recorded. Never edit it.

- **Line:** `[<timestamp>] [retired-keys-unreadable] The retired-key record "<path>" <problem>, so the server does not start: it never guesses which persona keys are retired. Moving the file aside (for example, renaming it) lets the server start, at the cost that the keys it held are no longer retired, so a persona whose key it held may resume the conversation of the life that was retired.`
  The same line is in `startup-errors.log` and `server.log`.
- **Cause:** `<problem>` is one of:
  - `cannot be read (<errno>)`: the server's user can't read the file, or the
    path is a directory (`EISDIR`); `(not a regular file)` means a FIFO,
    socket or device, which is never read;
  - `is not valid UTF-8`, or `is not valid JSON at line <L>, column <C>`: the
    file was edited or damaged;
  - `is invalid: …`: the JSON breaks a rule of the format (a missing or
    unknown field, a `version` other than 1, a cause or time it doesn't
    accept); an entry is named by its position in `keys`, never by its key.
- **Effect:** The server exits 1 before it records the configuration,
  writes its PID file, connects to Slack or launches anything. The start
  never guesses which keys are retired.
- **Fix:** If it can't be read, make it a readable regular file and start
  again; the record is kept. Otherwise, with the operator's say-so, move it
  aside and start:

  ```sh
  STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
  mv "$STATE/retired-keys.json" "$STATE/retired-keys.json.moved-aside"
  ```

- **Cost:** The keys the moved file held are no longer retired, so a persona
  whose key it held may resume the conversation of the life that was retired.
  Keep the moved file for the operator to read.

---

## The shared channel authority: `config.json.last-applied`

`config.json.last-applied` is the sole shared channel authority. Its envelope holds the revision, applied configuration, reviewed source and exact source bytes (`sourceBytesBase64`), persona identities and incarnations, and ordered channel choices. An uncertain or unresolved outcome requires preserving authority, prepared input and pending evidence.

Once a start has adopted it, use [reviewed recovery](#reload-shared-recovery); do not replace it with an unconfirmed configuration or an unproven snapshot. The one exception is a baseline written by hand for an upgrade that has not yet started: correct it together with `config.json`, with the operator's say-so, as [Removed configuration keys](#removed-configuration-keys) says.

## The state directory's location and its move at start

The state directory holds `config.json` and its reload files, `server.log`,
`startup-errors.log`, `server.pid`, the shared authority, the crontable
and the rest. The server uses, in order:

- `$SLACK_STATE_DIR`, when it is set and non-empty. A server started with it
  uses that directory and moves nothing.
- Otherwise `~/.config/claude-slack-channel-bots`, or `$XDG_CONFIG_HOME/claude-slack-channel-bots` when the server's
  `XDG_CONFIG_HOME` is an absolute path (an empty or relative one is
  ignored).

The folder is named after the package. Earlier releases used two other places,
and the first start of the current release moves each one to the new path:

- `~/.claude/channels/slack` (0.13 and earlier, and the state directory of
  0.14.0). Claude Code asks the user before every write there, so an agent's
  change to `config.json` stalled on a permission prompt.
- `~/.config/cscb` (`$XDG_CONFIG_HOME/cscb`): in 0.14.0 only the crontable and
  `prompts/`, in 0.15.0 the whole state directory, with
  `~/.claude/channels/slack` a symbolic link to it.

The start moves `~/.config/cscb` first, then `~/.claude/channels/slack`. A
directory with nothing at the new path is renamed to it whole. With a new
directory already there, each entry of the old directory moves into it unless
the new one holds a different file of the same name: then the new one wins and
the old one stays where it was. When everything has moved, the old name becomes
a symbolic link to the new directory, so a bot started before the upgrade, a
path in `config.json` or a script that still names the old directory reaches the
same files. Nothing at the new directory is overwritten. By starting point:

- Only `~/.claude/channels/slack` (0.13 and earlier): it is renamed to the new
  path and becomes a link to it.
- `~/.claude/channels/slack` plus a partial `~/.config/cscb` (0.14.0):
  `~/.config/cscb` is renamed to the new path and becomes a link to it. Then
  `~/.claude/channels/slack` is merged in (its `crontab` and `prompts` links
  into `~/.config/cscb` are redundant) and becomes a link to the new path.
- A full `~/.config/cscb` with `~/.claude/channels/slack` a link to it
  (0.15.0): `~/.config/cscb` is renamed to the new path and becomes a link to
  it. `~/.claude/channels/slack` is then repointed from `~/.config/cscb` to the
  new path itself, so removing `~/.config/cscb` does not leave it dangling. Only
  a link whose target is exactly `~/.config/cscb` is repointed; a link to
  anywhere else is the operator's and stays.

`SLACK_STATE_DIR` set means nothing moves. Running the start again changes
nothing.

The commands `start`, `stop`, `clean_restart`, `credentials`, `clear-latch` and
`postinstall` never move anything. Until the first start has moved the
directory they use an old one in two cases: when its `server.pid` is a
regular file naming a running process, whatever the new directory holds (an
agent may have written a `config.json` there since the upgrade, and `stop` must
still reach the old server); and when it is a directory holding
`config.json` (or a `server.pid`) and the new one holds no `config.json`.
`~/.config/cscb` is checked before `~/.claude/channels/slack`. An old name may
be a real directory or a link to another directory. Otherwise, and once the
move is done, they use the new path.

The start's log lines go to `server.log` in the new directory once the move
(or a pending merge) has happened; before that, and when nothing moved, they go
to the directory the command chose.

Each step a start takes is one `[slack] state-migrate:` line in `server.log`,
or one `[slack] Warning: state-migrate:` line when something is left for the
operator. Two outcomes stop the start (exit 1): an old server still running
on the old directory, and a step that failed. Each is printed, and recorded as
a `state-dir-migration` entry in the `startup-errors.log` of the directory the
CLI uses before the move. That is normally an old directory, the one that holds
the configuration or the running server's `server.pid`: on a 0.14.0 host
`~/.claude/channels/slack` (not the `~/.config/cscb` that holds only the
crontable and `prompts/`, even when the line names it), on a 0.15.0 host
`~/.config/cscb`. It is the new directory when that already holds a
`config.json` and no old server runs, for instance after a cross-file-system
merge copied `config.json` and then failed, or when an agent wrote one there.
The entry goes to that directory only if it exists; otherwise it goes to the
old directory of the step that stopped, so a stop never creates the new
directory. Nothing is lost when a start stops: what did not move is still in
the old directory.

Look, read-only, with the server's environment (it may differ from your
shell's; with a relative `XDG_CONFIG_HOME`, use `$HOME/.config`):

```sh
NEW="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
OLD="$HOME/.claude/channels/slack"
OLD2="${XDG_CONFIG_HOME:-$HOME/.config}/cscb"
ls -ld "$OLD" "$OLD2" "$NEW" 2>&1
grep -h -F 'state-migrate:' "$NEW"/server.log.* "$NEW"/server.log 2>/dev/null | sort
grep -F 'state-dir-migration' "$OLD"/startup-errors.log "$OLD2"/startup-errors.log "$NEW"/startup-errors.log 2>/dev/null | tail -n 5
```

After a move, `ls -ld` shows `$OLD2` as `cscb -> <new path>` if it exists
(it is absent on a host upgraded from 0.13 or earlier, or one that never had
it) and `$OLD` as a link that reaches `$NEW` (`channels/slack -> <new path>` on
every host; the repoint below makes it so on one that came from 0.15.0). If
either shows a real directory next to a populated `$NEW`, a conflict or a
failed step is left (the table below), or the old server is still running. In
the table, `<old>` is whichever of the two old directories the line names. The
two repoint rows quote `~/.claude/channels/slack` and `~/.config/cscb` for
readability; the server's lines show their absolute paths. The repoint is made
only for the chain the migration itself made: `~/.claude/channels/slack` is a
link to exactly `~/.config/cscb`, `~/.config/cscb` is a link to exactly the new
directory, and both reach it. Any other layout (a link of the operator's own, a
directory) is left as it is, with nothing done or logged.

| Line | Meaning | What to do |
|---|---|---|
| `[slack] state-migrate: moved the state directory from <old> to <new>, its new default location outside ~/.claude, where Claude Code does not ask before a write. <old> is now a symbolic link to it, …` | The start renamed the old directory to the new path whole. Later starts find the link and log nothing. | Nothing. |
| `[slack] state-migrate: the state directory's new default location is <new>, outside ~/.claude, where Claude Code does not ask before a write; moved "<name>", … from <old>. <old> is now a symbolic link to <new>, …` (or `nothing needed to move`) | The new directory already existed (on a 0.14.0 host, `~/.config/cscb` was renamed to it a moment before), so the entries it lacked were moved in from `~/.claude/channels/slack`, and that directory became a link. An entry the earlier release's cross-file-system fallback left as a link in `<new>` back to `<old>` (a `prompts/`, say) is moved over the link, not reported as a conflict. A link of the earlier release left in `<old>` that points at its own place in `<new>` (`crontab`, `prompts`, target since deleted) is dropped, not moved. | Nothing. |
| `[slack] state-migrate: moved the state directory from <old> to <new>, its new default location, named after the package. <old> is now a symbolic link to it, …` | The start renamed `~/.config/cscb` to the new path whole (a 0.15.0 state directory, or 0.14.0's crontable and `prompts/`). Later starts find the link and log nothing. | Nothing. |
| `[slack] state-migrate: the state directory's new default location is <new>, named after the package; moved "<name>", … from <old>. <old> is now a symbolic link to <new>, …` (or `nothing needed to move`) | The new directory already existed, so the entries it lacked were moved in from `~/.config/cscb`, and `~/.config/cscb` became a link. | Nothing. |
| `[slack] state-migrate: ~/.claude/channels/slack was a symbolic link to ~/.config/cscb, which is now a link to <new>; it is now a symbolic link to <new> itself, so removing ~/.config/cscb does not leave it dangling.` | A 0.15.0 host: `~/.claude/channels/slack` linked to `~/.config/cscb`, and the start repointed it straight at `<new>`. Later starts find the link already pointing there and log nothing. | Nothing. |
| `[slack] Warning: state-migrate: the state directory is at <new>, which is in use, but ~/.claude/channels/slack could not be repointed from ~/.config/cscb to it: <cause>. It still reaches <new> through ~/.config/cscb, so do not remove ~/.config/cscb until it is repointed (ln -sfn <new> ~/.claude/channels/slack). The server itself uses <new>.` | The data is at `<new>` and the server uses it, and `~/.claude/channels/slack` still reaches it through `~/.config/cscb`, but the repoint failed. The start went on and does not stop for it. | With the operator's say-so: run the `ln -sfn` the line gives (or fix the cause it names, such as permissions on `~/.claude/channels`, and restart). Until then `~/.config/cscb` must not be removed. |
| `[slack] Warning: state-migrate: the state directory could not be moved completely from <old> to its new default location <new>: "<name>" exists both in <old> and in <new> with different contents. Using <new>'s; <old>'s is left untouched. …` | A conflict: both directories hold a file of that name with different contents, usually a `crontab` or `prompts/` edited at one and created at the other. The start runs on `<new>`. The old directory stays a real directory holding the conflicting entries, and every start logs this line until it is settled. | With the operator's say-so: compare the two (`diff "<old>/<name>" "<new>/<name>"`), copy anything still wanted into `<new>`, remove the entry from `<old>`, then remove `<old>` and run `ln -s "<new>" "<old>"`, or restart: the next start finishes the move. Until then a program that rewrites a file through `<old>` (temporary file plus rename) writes into the old directory. |
| `[slack] Warning: state-migrate: the state directory could not be moved completely …: "<name>" could not be removed from <old>, or appeared in it during the move. …` | Everything is at `<new>`, but an entry could not be removed from `<old>` (permissions), or a file appeared there during the move. | With the operator's say-so: fix the cause or look at what appeared, then restart, or remove the leftovers and link `<old>` as the line says. |
| `[slack] Warning: state-migrate: <old>, the state directory's old default location, is a symbolic link to <target>, not to <new>. To keep using <target>, set SLACK_STATE_DIR=<target>. …` | The operator's own arrangement: the old name already links to another directory. Nothing moved. (If `<target>/server.pid` names a live process, the start refuses with the running-server line below instead, and logs no warning.) The CLI's checks use `<old>` (so `<target>`) while it holds the configuration, but the server itself runs on `<new>` and, finding no `config.json` there, refuses with its own message. | Have the operator choose: `SLACK_STATE_DIR=<target>` in the server's environment to keep that directory, or move its files into `<new>`. |
| `[slack] Warning: state-migrate: <old>, the state directory's old default location, is not a directory. Nothing was moved to <new>, …` | A file or another non-directory sits at the old path. Nothing moved, and the commands use `<new>`. | Have the operator look at what is at `<old>`. |
| `[slack] state-migrate: a server is still running on the old state directory <old> (PID <pid>). … Stop that server (claude-slack-channel-bots stop), then start again.` | `<old>/server.pid` (through the link, when `<old>` links to another directory) names a live process: a server of the old release is running. The start refused (exit 1), because moving its files from under it would split its state, and the check for a second server would not see its PID file at `<new>`. | Run `claude-slack-channel-bots stop` (it finds the old directory), confirm the old server is gone, then `start`. With the operator's say-so only. |
| `[slack] state-migrate: could not move the state directory from <old> to its new default location <new>: could not create <new> (<cause>)`, or `could not move "<name>" (<cause>)`, or `could not look at an entry (<cause>)`. `Nothing was lost: what did not move is still in <old>. …` | A step failed (permissions, a full disk, a read-only file system, a file in the way of `<new>`). The start refused (exit 1). Every step keeps the source until the destination is in place, so a start that stops is safe to repeat. | Have the operator fix the cause and start again. When `<old>` holds a `config.json` or `config.json.last-applied`, the line also offers `, or set SLACK_STATE_DIR=<old> to keep the old location`; it leaves that out when `<old>` holds neither, as 0.14.0's `~/.config/cscb` (the crontable and `prompts/` only) does, because the server would refuse to start on it. The line also gives a hand-fix that depends on `<new>`. With `<new>` absent: `move it by hand (mv <old> <new> && ln -s <new> <old>)`. With `<new>` present: `move each entry still in <old> that is not in <new> by hand (mv <old>/<name> <new>/<name>)`, because `mv "<old>" "<new>"` onto an existing directory would put the old one inside it. |
| `[slack] Warning: state-migrate: the state directory is at <new>, which is in use, but <old> could not be replaced with a symbolic link to it: <cause>. … To restore it, … run: ln -s <new> <old>` | The data is at `<new>` and the server uses it, but the old name is not a link: a session or script that names `<old>` does not reach it. A later start does not restore the link. | With the operator's say-so: make sure nothing is left at `<old>` (a directory there should hold nothing that is not at `<new>`), then run the `ln -s` the line gives. |

---

## Listing instances

Every CSCB instance carries the `service=cscb` label and its persona's
`persona=<key>` label; its instance ID is `cscb_<key>`. Repeated `--label`
filters must all match, so the second command lists one persona's row:

```sh
agent-director list --label service=cscb
agent-director list --label service=cscb --label persona=ops_bot_5e2526f3
```

Read the row's state with the persona's server-log lines:

| Row | Persona's lines | What it means |
|---|---|---|
| Live state (`working`, `waiting`, `pending`, `check_permission`, `ask_user`) | The persona is `broken` or `retrying` | Down persona with a live instance: kept, not served. Fix the persona's cause. Once it is up, an uncovered live instance can reconnect; a covered live instance can still require a persona restart. |
| Live state | The persona is up, `Session connected: …` | Healthy. |
| Live state | The persona is up, but no `Session connected` since the start | Waiting to re-register. For an uncovered instance the health check normally reconnects it within about 3–5 minutes with default settings. A covered instance uses conditional pause and resume with a matching client and agent-director 0.19.0 or later; unsupported clients keep the persona-restart notice. A `working` row waits for its turn to end, and AD prompt states or `session_restart_delay` 0 can post a notice: see [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected). |
| `ended`, `missing`, or no row | The persona is up | The instance reads dead. Restart and the health check relaunch it; look for `Scheduling restart for persona=<key>` and `Relaunching session`. An `ended` row (a clean exit, such as `agent-director pause`) is relaunched about 3 s after the disconnect (`ended cleanly … relaunching now`); a `missing` or absent row waits `session_restart_delay` (`Clean-exit check … the full <N>s restart delay stands`). |
| `ended`, `missing`, or no row | The persona is down | Nothing to serve; it's launched once the persona comes up. |
| `ended` or `missing` | `persona teardown of … agent-director kill of cscb_<key>: … the row is kept`, then `…: complete` | The persona was removed or destructively modified by a confirmed change: its instance was ended and its row kept as its old life. Its key is retired, so the row is never resumed. Expected. A removed persona's row is kept until agent-director's `expire` removes it; a server start's clean-up never deletes it. |
| No row | `persona teardown of … complete` | The persona was removed by a confirmed change and its row was already gone, or agent-director's `expire` has removed it since. Expected. |
| `ended` or `missing`, labelled with a persona that is no longer configured, or with no `persona` label | None (no persona has that key) | A finished instance of a removed persona, or one left from a build before personas. A server start's clean-up leaves it as it is: it is kept until agent-director's `expire` removes it, and it is never resumed. Expected. |
| Live state | `persona teardown of …: agent-director kill of cscb_<key> failed` | The teardown couldn't stop the instance, so it kept the row; its session may still be running. See [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice). For a removed persona, the next server start's clean-up kills it again, with the result checked, and keeps the row until `expire`; for a destructively modified one, its bring-up ends that session first and starts a new conversation on the same instance, never resuming the old one. |
| Any state | `key is retired`, and no `answering fresh-retired` since (a `was recorded as retired while this reuse spawn's launch attempt was in flight` line counts as none) | The persona's key is retired (added again, renamed back, or destructively modified) and this row is its old life: it is never resumed or reconnected, and the server replaces it with a new conversation on the same instance. See [Added again or renamed back](#added-again-or-renamed-back). |
| Live state, its `cwd` a waiting persona's working directory | That persona's `not launching … — its working directory "<path>" is held for an old life that may still be running (instanceId="<id>" …)`, with this row's id, and no `old-life hold: ended for instanceId="<id>"` since | The old instance the persona waits on: the server keeps ending it and brings the persona up once agent-director reads it finished. See [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance). If its kills keep failing, a human follows the "Operator actions" section of agent-director's README for it. |
| `pending` | The persona is up, `armed in pending-only mode (pending-row)` and no `stopped (pending-only, row …)` since | Its own launch, still starting: watched, never launched over, never ended except once at the limit when this server made the launch (*Launch stuck*), and never typed into while AD reports `pending`. Its retries check it from agent-director's grace period on and stop once it has started. If it stays `pending` for many minutes, see [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice). |
| `pending` | `pending-row: … is not covered (…)` for the persona | An old instance still starting: a retired persona's before its new conversation, or one launched in another working directory or config directory. It is never typed into: the server ends it with a checked kill, then, while it still reads `pending`, waits until agent-director's grace period has passed since its launch start, confirms it has ended (one more checked kill if needed) and brings the persona up on a new conversation on the same instance (`live-row-sequence:` lines). Expected. |
| Live state | `answering fresh-retired`, then no `entry cleared` line yet | The persona's new conversation: kept and served as any live row. The key's entry is removed once the server reads it running. |

To check whether a session of the persona is there, read one line of its
screen through agent-director:

```sh
agent-director read-pane --instance-id cscb_<key> --n-lines 1
```

- **A pane:** a session of the persona is there. It can be a single leftover
  of an earlier launch rather than the row's current launch; then `kill`
  answers CONFLICT, "not this launch's session" (see
  [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)).
- **`ErrTmuxCaptureFailed`:** no session of the row's current launch is
  there. That does not prove the worker gone after a kill failure whose
  description says no session or pane of this launch was found.

For a leftover's pane, or a worker that runs with no session or pane of its
launch, a human follows the "Operator actions" section of
agent-director's README. This skill describes no step of it.

## Startup errors (`startup-errors.log`)

Every class `startup-errors.log` can record, what it means and where its detail is. `docs/troubleshooting.md` gives the file's location and links here.

CSCB writes startup errors to `~/.config/claude-slack-channel-bots/startup-errors.log` (override the directory with `SLACK_STATE_DIR`) in addition to stderr. Each entry is a single timestamped line. The file is append-only and never rotated by CSCB — copy `docs/logrotate-startup-errors.conf` into `/etc/logrotate.d/` if you want host-level rotation.

The classes in the first list are fatal: the process exits non-zero. Two of them can also be written while the server runs (see "Found while the server was running" after the list). The later groups (persona launch and conversation memory) are non-fatal: they are recorded, and the start continues. Four non-fatal classes, `persona-unclassified-error`, `persona-kill-failed`, `persona-teardown-notice` and `persona-kill-survivor`, are written while the server runs; of them only `persona-kill-survivor` can also be written at start (see "Written while the server runs" below). `stop --stop-bots` and `clean_restart` write `cli-teardown-failed`, `persona-kill-failed` and `persona-kill-survivor` entries while the server is stopped (for `clean_restart <bot>…`, while it runs), and `clean_restart --server` also `clean-restart-not-restarted` (see "Written by `stop --stop-bots` and `clean_restart`" below).

Fatal classes you may see:

- `ad-system-install-not-found` — `Client.create()` could not locate an `agent-director` binary on PATH or at the standard install path. The startup gate runs on a bot host, where the binary may only be missing from the bot server's launcher HOME or PATH while agent-director's store and workers are live, so the log line does not point to the publishing-host block. It points to the docs/migration.md section "Switching over to agent-director Phase 1": its [step 1](../../docs/migration.md#step-1-check-the-host-and-stage-the-release) checks agent-director's version as the workers' user in the bot server's launcher environment, which shows whether this launcher's HOME or PATH differs from the workers'. The log line appends a manual-skill-install instructions block pointing at `skills/install-cscb/SKILL.md` (URL, target path under `~/.claude/skills/`, and invocation command `/install-cscb`).
- `ad-system-install-too-old` — the system-installed binary is below the agent-director client's own minimum; the line appends the install-skill block. See [`ad-system-install-too-old`](#ad-system-install-too-old).
- `ad-below-phase1-floor` — the released client admitted the unsupported development placeholder `0.0.0-dev`, which CSCB's numeric floor refuses (older/malformed resolved values are defensive injected/stale-client cases); the line appends no skill block. See [`ad-below-phase1-floor`](#ad-below-phase1-floor).
- `ad-system-install-unreachable` — agent-director was discovered but the probe could not execute it (e.g. permission bits, broken symlink, runtime crash). The log line surfaces AD's supplied `err.reason` value verbatim (one of `not-executable`, `not-a-regular-file`, `probe-timeout`, `probe-nonzero-exit`, `probe-killed-by-signal`, `unparseable-version`, `spawn-failed`, `other`), says to diagnose with the install-cscb skill, names the docs/migration.md section "Switching over to agent-director Phase 1" and appends the manual-skill-install instructions block.
- `ad-bun-version-too-old` — agent-director needs Bun `>= 1.0.21`. Upgrade Bun.
- `ad-client-construct` — `Client.create()` failed with an error other than the `ad-system-install-*` ones; the line gives its detail. Check the install with the `install-cscb` skill, then retry.
- `ad-shim-missing-get-permission` — the installed `agent-director` TS shim's `Client` does not expose `getPermission`. The npm-published package is out of sync with the system-installed binary. Check the agent-director npm package installed with CSCB; see the docs/migration.md section "Switching over to agent-director Phase 1".
- `ad-shim-catalog-incomplete` — the installed `agent-director` TS error catalog is missing one or more of `ErrInvalidFlags`, `ErrPermissionRequestNotFound`, `ErrAmbiguousRequest`, `ErrTmuxKillFailed`, `ErrTmuxUnresponsive`, `ErrTmuxSessionConflict`. The log line lists the missing names: errors with these names would arrive as `ErrUnknownErrorName` and be misclassified. Same remedy as `ad-shim-missing-get-permission`.
- `ad-shim-decide-drops-token` — the installed `agent-director` dist does not include `--request-token` in its bundled JS, meaning `buildDecide()` would resolve permission clicks against the wrong row. Same remedy as `ad-shim-missing-get-permission`.
- `ad-version-floor-unreadable` — `node_modules/agent-director/dist/version-floor.json` could not be read or parsed, or its `.min_binary_version` is missing or is not a version. This is a packaging defect: check the agent-director npm package installed with CSCB; see the docs/migration.md section "Switching over to agent-director Phase 1". Surfaced by `bun run install-check`; the startup gate itself does not emit this label (it relies on `Client.create()`, which fails differently when the AD package is corrupt).
- `ad-same-user` — `~/.config/agent-director/state.db` is owned by a different UID than the CSCB process. Run the server as the user that owns `~/.config/agent-director/state.db`; never remove or recreate the file. See the docs/migration.md section "Switching over to agent-director Phase 1".
- `ad-same-user-stat` — Non-ENOENT stat error on the state DB (permissions, I/O). Investigate the file before re-launching.
- `ad-template-install` — rejection of any supported Agent's boot template stops server startup nonzero. The detail is `Failed to install agent-director template '<template>'. Detail: <error>`, where `<template>` is `slack-channel-bot` or `slack-channel-bot-codex`; it names the failed template and agent-director's error name/description (or the failure message). Fix the reported template/agent-director failure before retrying server start.
- `retired-keys-unreadable` — the retired-key record, `retired-keys.json`, exists but can't be read, parsed or validated, so the server doesn't start. See [The retired-key record can't be read or is invalid](#the-retired-key-record-cant-be-read-or-is-invalid).
- `state-dir-migration` — the start's move of the state directory out of `~/.claude/channels/slack` and `~/.config/cscb` (see [Migration](../../docs/migration.md#migration)) refused to go on: a server of the earlier release is still running on the old directory, or a step of the move failed. Unlike every other class, this entry is written to the `startup-errors.log` of the directory the CLI uses before the move: normally the old directory that holds the configuration or the running server (`~/.claude/channels/slack/startup-errors.log` on a 0.14.0 host, `~/.config/cscb/startup-errors.log` on a 0.15.0 one), or the new directory when that already holds a `config.json` and no old server runs (it must exist, else the stopping step's old directory is used), and the same text goes to stderr. Nothing is lost: what did not move is still in the old directory. Each line and its fix is in [The state directory's location and its move at start](#the-state-directorys-location-and-its-move-at-start).

**Found while the server was running.** `ad-system-install-too-old` and `ad-below-phase1-floor` can also be written by the runtime re-check of the agent-director binary, which then stops the server. This stop is not a switch-over case: see [Found while the server was running](#found-while-the-server-was-running).

Reply reminder observation and migration-cleanup failures are server-log lines only. See [A persona isn't reminded to reply, or is reminded after opting out](#a-persona-isnt-reminded-to-reply-or-is-reminded-after-opting-out).

The following classes are **non-fatal** failures while preparing or launching personas at server start. A line for a failed agent-director call ends with agent-director's error name and, when it gives one, its description as `message="…"`, on one line, with token-like text redacted and long text cut short. At a later launch, the same failures are `server.log` lines only; the persona classes written while the server runs are listed under "Written while the server runs" below.

- `persona-agent-refused` — a missing or unsupported persona agent declaration; one non-fatal entry per refused persona per process start, with no Slack post. See [`persona-agent-refused`](#persona-agent-refused).
- `ad-same-user-unenforced` — the platform gives no process user ID, so the check that `~/.config/agent-director/state.db` belongs to the CSCB user is skipped. Run CSCB on a supported platform (see [Supported platforms](../../README.md#supported-platforms-inherited-from-agent-director)).
- `spawn-failed` — launching or resuming a persona's instance failed; the line names the persona and the step. The server keeps running; see "Session not restarting after crash" in [Symptom reference](#symptom-reference) for how restarts are retried. An instance the failed launch left still starting is waited out and never ended; see "A persona's instance is still starting" in [Symptom reference](#symptom-reference). A refusal by agent-director writes no entry: see [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).
- `spawn-failure-post` — posting a `Spawn failure:` notice to a persona's destination failed. The notice is held and retried; see "A permission prompt or notice doesn't arrive" in [Symptom reference](#symptom-reference).
- `orphan-cleanup-list-failed` — the server couldn't list its agent-director instances to clean up stale ones (see "Bots come back with no memory" in [Symptom reference](#symptom-reference)). At this start the server ends no stale instance, records no persona as retired and holds no persona from the listing; the start goes on.
- `orphan-cleanup` — at a start, the kill of an old instance did not succeed after its tries; the row is kept and its session may still run. See the `[orphan-cleanup]` row under [A server start's clean-up of old instances](#a-server-starts-clean-up-of-old-instances).

**Written by `stop --stop-bots` and `clean_restart`,** while the server is stopped (for `clean_restart <bot>…`, while it runs), one entry per persona the teardown could not stop or stopped with a *Process outlived kill* text, and for `clean_restart --server` one more when it did not start the server. See [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona):

- `cli-teardown-failed` — a persona the command could not stop, with no *Kill failed* text after its line.
- `persona-kill-failed` and `persona-kill-survivor` — with the context `CLI teardown, <command>`; see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice).
- `clean-restart-not-restarted` — `clean_restart --server` could not stop a persona and agent-director did not answer, so the server was not started.

**Written while the server runs.** Only `persona-kill-survivor` is also written at start:

- `persona-unclassified-error` — the *Unclassified agent-director error* notice of a persona no longer in the applied configuration; see **A persona no longer configured** under [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).
- `persona-kill-failed` and `persona-kill-survivor` — the *Kill failed* and *Process outlived kill* notices with no Slack destination; see [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice) and [An old instance the server is ending](#an-old-instance-the-server-is-ending).
- `persona-teardown-notice` — a notice raised for a persona while a confirmed change tears it down, written instead of posted; see [A notice raised during a teardown](#a-notice-raised-during-a-teardown).

The following classes are **non-fatal warnings** about storage or unverified
transcript availability. They never exit the process or block startup.
The safeguard runs before resume and reports configured-directory mounts and
agent-director's references. The resume diagnostic reports a current transcript
that agent-director could not resume; it does not establish history loss.

- `jsonl-non-persistent` — a selected lexical Agent Folder (`claude_config_dir` for Claude, `codex_home` for Codex, with its applicable default) is on `tmpfs` or `ramfs`. Data on that mount will not survive reboot. The affected personas receive a warning; transcript storage on other mounts remains unverified. Move the configured directory to persistent storage.
- `jsonl-persistence-check-warning` — the selected lexical Agent Folder's filesystem type could not be determined. No Slack post is made. Investigate its mount before relying on persistence.
- `jsonl-transcript-reference-warning` — agent-director reports `transcript_status=rotated`: no current recorded transcript, with retained prior-session history. A warning posts to the affected persona. Resume may be unavailable; inspect agent-director's session references and verify the files remain readable.
- `jsonl-diagnosis-inconclusive` — resume threw `ErrJsonlMissing`; whether prior conversation history was preserved remains unknown. The entry quotes agent-director's transcript fields and candidate/refusal details, with no locally constructed candidates or Slack-traffic inference. A successful fresh reuse posts an uncertainty warning and counts as `fresh-after-inconclusive-amnesia`; failed reuse posts no diagnosis notice. A failed diagnostic row read or a persona held during that read stops replacement through normal refusal/latch handling, without a diagnosis entry or warning.

## Symptom reference

The full entry for each symptom `docs/troubleshooting.md` lists, in the same order and under the same title. The sections above explain each log line in more detail.

### Symptom: A channel request or confirmation is refused

Check current intent and the fresh preview: [request diagnostics](#reload-request-invalid) explain invalid or stale requests, and [confirmation outcomes](#reload-review-outcome) explain why a spent review cannot assign again. Prepare a fresh request or confirmation against the current intent rather than replaying the old one.

For uncertain writes, preserve input, authority, prepared confirmation and retirement evidence; see [write recovery](#reload-record-write-failed). [Reviewed recovery](#reload-shared-recovery) distinguishes inert proposals, cancellation, installed uncertainty and retained activation. Follow its preservation and review steps rather than inferring whether an assignment succeeded; see the separate [Channel state recovered](#symptom-a-persona-posts-a-channel-state-recovered-notice) entry for activation and Joined Threads behavior.

### Symptom: A persona posts a *Configuration change not applied* notice

A definite failed confirmed apply changes nothing: prior applied state and the pending change remain. Fix permissions, free space or directory-sync support, read the fresh preview and confirm afresh; the old confirmation is not reused. See [`reload-record-write-failed`](#reload-record-write-failed).

An unresolved write may already be installed. Preserve authority, prepared input, confirmation and retirement evidence, then restart to recover the exact transaction; use [reviewed recovery](#reload-shared-recovery) only if that cannot resolve it. Do not treat uncertainty as a definite failure or submit a replacement assignment.

### Symptom: Installation fails or launches stay pending

Install Bun before installing CSCB: its install and start scripts require
Bun, including when the package is installed through npm. An npm install
without Bun fails during postinstall.

If a global Bun install created no skeleton configuration, run
`bun pm -g untrusted` to check the package, then
`bun pm -g trust claude-slack-channel-bots` in the operator's terminal.
Bun blocks untrusted lifecycle scripts; trusting the package runs
postinstall. Keep `-g`: without it, a command outside a project can report
`No package.json was found`. See [config.json not found](#symptom-configjson-not-found)
for the state directory and skeleton recovery.

Workers require Claude Code 2.1.280 or later. Versions older than 2.1.139
ignore exec-form hooks and leave launches `pending`. The worker's `claude`
on `PATH` must be the native binary or a wrapper that `exec`s it. A shim
that launches Claude Code as a child process causes agent-director to
ignore hooks with `ad.hook.ignored`, reason `pid_mismatch`, leaving the row
`pending`. Check the installed version and launcher before retrying.

For Codex, a missing executable or signed-out selected account can leave AD
`pending`/`unreported` or `missing`; use [Codex executable and sign-in](#codex-executable-and-sign-in),
then follow the existing stuck-launch/restart rules rather than inferring readiness.

An unsupported host can cause agent-director installation or execution to
fail. CSCB then reports an `ad-system-install-*` startup error to stderr
and `startup-errors.log`. Check the [supported platforms](../../README.md#supported-platforms-inherited-from-agent-director),
then follow [Startup errors](#startup-errors-startup-errorslog) and
[Checking your agent-director install](../../docs/agent-director.md#checking-your-agent-director-install).

### Symptom: config.json not found

No `config.json` and no last-applied record. See the `missing prerequisite: config.json not found …` row under [Before any persona is read](#before-any-persona-is-read); with a record, a missing `config.json` is a pending change that is invalid (see [Configuration rejections](#configuration-rejections)).

### Symptom: The server won't start: last-applied record error

For a removed-key message from a hand-written record that has never started, correct both baseline files as [Removed configuration keys](#removed-configuration-keys) says; reviewed repair is for an adopted authority. Otherwise see [The last-applied record can't be read or is invalid](#the-last-applied-record-cant-be-read-or-is-invalid), then [`reload-shared-recovery`](#reload-shared-recovery): a repaired choice ending at `thread_hybrid` starts with no Joined Threads, and once membership is verified in the run whose start activated the repair, the persona posts *Channel state recovered* (a later start doesn't).

### Symptom: The server won't start: `reload-record-write-failed`

A definite failure applied nothing: fix the directory's permissions, free space or sync support and start again. An unresolved write may already be installed: preserve the authority and prepared input, restart to recover it, and use [reviewed repair](#reload-shared-recovery) only when that cannot resolve it. See [`reload-record-write-failed`](#reload-record-write-failed).

### Symptom: A start or pending review rejects a removed configuration key

The key belongs to an earlier release's configuration; edit `config.json` by hand to use its replacement, and before the first start after an upgrade also `config.json.last-applied`. See [Removed configuration keys](#removed-configuration-keys).

### Symptom: A fix to config.json is ignored after a failed first start

See [A first start that fails after recording](#a-first-start-that-fails-after-recording).

### Symptom: Session connects but has no persona

Match the refusal in `server.log` to the exact rows under [Other lines you may see](#other-lines-you-may-see):

- `X-CSCB-Persona key="<validated key>" names no configured persona`: the checked header key is unknown. Correct the launch's single header setting to the exact configured persona key and let the legitimate client initialize anew.
- `X-CSCB-Persona is not a valid persona key`: the value is invalid, empty or repeated, and is never echoed. Remove malformed or duplicate settings and use one exact configured key before the client initializes anew. A present header takes precedence over any reported roots and never falls back to them; changing a header on an existing or pending session does not change its identity.
- `Session connected with CWD "<path>" — no matching persona`: the client supplied no header and its reported directory matches no persona. Start it in the right directory or fix `working_directory`.
- `Session refused: its working directory … is held`: follow [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance). For a header session, that directory is the selected persona's configured directory.
- `Session refused: persona … is not up`: follow [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running); for a missing or unsupported Agent declaration, follow [`persona-agent-refused`](#persona-agent-refused). A configured key takes these specific refusal paths, rather than the unknown-key line.

Header matching works regardless of the configured or Running Agent, including a switch waiting for its next launch and unknown Running Agent after server restart; it does not set Running Agent. A refused new connection leaves existing persona and sibling connections intact. Two personas sharing a working directory or credentials file: see [Across personas](#across-personas), [`persona-directory-unusable`](#persona-directory-unusable) and [A credentials file shared by two personas](#a-credentials-file-shared-by-two-personas).

### Symptom: A persona is refused because its agent is missing or unsupported

Set its required `agent` to exact `"claude"` or `"codex"`. See [`persona-agent-refused`](#persona-agent-refused) for the full diagnostic and preserved state; this persona has no `persona-start` line.

### Symptom: A persona doesn't come up or doesn't answer

First check for [`persona-agent-refused`](#persona-agent-refused), which has no `persona-start` line. Follow its declaration fix; the bring-up diagnostics below apply to supported personas.

See [Triage](#triage), [Reading a persona line](#reading-a-persona-line), the [persona diagnostic classes](#persona-diagnostic-classes) and [A persona is down but its instance is still running](#a-persona-is-down-but-its-instance-is-still-running).
For Codex, repair an [unresolvable Agent Folder](#persona-config-dir-unresolvable),
or check the [executable and selected-folder sign-in](#codex-executable-and-sign-in).
If it went silent after a `model` change, see [the model-error entry](#symptom-a-persona-seems-silent-after-its-model-was-set-or-changed).

### Symptom: A persona seems silent after its `model` was set or changed

CSCB accepts any `model` name it can pass. If the selected Agent does not know the name, the persona launches but its requests fail with that Agent's model error. With the operator's say-so, attach to its session (`tmux attach -t =slack_bot_<key>`) to read the error.

1. Correct the name, or remove `model`, in `config.json`.
2. [Confirm the change](../../docs/reload.md#reload) and wait for `reload-applied`.
3. With the operator's say-so, run `claude-slack-channel-bots clean_restart <bot>` to relaunch the persona on a fresh conversation; run it from a terminal or another bot's session.

### Symptom: A persona ignores its own prompt file or answers without its operator instructions

See [A persona's prompt file can't be read at launch](#a-personas-prompt-file-cant-be-read-at-launch) for unreadable files and earlier Claude conversations using the shared file; see [Codex instructions exceed the launch limit](#codex-instructions-exceed-the-launch-limit) for the inline fallback. A Codex resume retains saved inline instructions; [instruction timing](../../docs/bots.md#instruction-edits-and-resume) distinguishes that from `AGENTS.md` edits.

### Symptom: Acknowledgement reaction missing or stuck

**Custom emoji must exist in the Slack workspace before you configure them.**
`spinthinking` is custom. Check both selected names in each persona's workspace;
the defaults are queued `beehive` and delivered `spinthinking`. A confirmed
change to either setting reaches a persona at its next launch or the next
server start, whichever comes first, so a message accepted since
`reload-applied` that still gets the old reaction means the persona has had
neither yet; a message accepted before keeps its original queued reaction. See
[Acknowledgement reactions](../../docs/server-settings.md#acknowledgement-reactions).

Check the persona's own entry too: its `queued_ack_reaction` or `ack_reaction`
replaces the top-level value for that persona, and `false` there turns that
stage off. With its `ack_reaction` `false`, the queued reaction stays after
delivery until the persona's first reply removes it; that is expected. A message
accepted while the persona's queued reaction was `false` never gets one, also
after a restart or a later change. Other personas, even on the same message,
show their own reactions.

Slack reaction failures do not block message delivery or reply content. Failed
queued removal keeps the delivered stage from being added beside it, so use
`message-delivered` to confirm delivery rather than the visible emoji. The
persona's own correlated `reply`, or its `react` on the message, clears its
stage. A failed cleanup can also leave a reaction behind; there is no
guaranteed reaction retry loop.

Outstanding work retains its original queued name across restart/config changes.
Recovery and a persona becoming up after reconnect or re-add can restore queued
feedback with that name; they do not repeat its received log in the same server
run. Early reply or reaction suppression lasts 24 hours and pending/completed tracking 30 days
in memory; restart loses reply suppression, so an already answered retained
message can acquire a reaction again.

### Symptom: A Reaction Notice has no thread timestamp

- **Symptom:** A notice has no `thread_ts`. An ordinary unthreaded message also omits it, so omission alone proves no lookup failure.
- **Cause:** If reading the reacted message fails, times out or finds no message, and the item is not withdrawn, CSCB treats it as the persona's reply-tool post and fixes the notice without `thread_ts`. See [`reaction-message-unknown`](#reaction-message-unknown).
- **Action:** Match that safe `server.log` line to the persona, conversation and reacted message. Check app membership, the manifest's read scopes and Slack read availability; use [`message-delivered`](#message-delivered) to confirm delivery. A later successful read affects new or not-yet-fixed work; it does not repair an already fixed notice. Do not infer a thread or server-notice origin from the emoji.

### Symptom: A reaction in a group DM brings no Reaction Notice

- **Symptom:** A reaction on this persona's post in a group DM brings no notice, even when the group DM is listed in the persona's strict-mode `channels`.
- **Cause:** Group DMs are never served. The app's channel inventory holds only public and private channels, so CSCB has no verified membership in a group DM, and the reaction logs [`reaction-dropped`](#reaction-dropped) with `reason=unserved-conversation` in both strict and open mode. Listing the conversation does not change this; ordinary group-DM messages never deliver either.
- **Action:** None for the drop: use a channel the persona serves. A listed group DM serves nothing, so remove it from the persona's `channels` and [confirm the change](../../docs/reload.md#reload). Rarely, a reaction saved on stale or inconsistent conversation facts reaches preparation: a successful conversation lookup withdraws it ([`reaction-withdrawn`](#reaction-withdrawn) with `reason=group-dm`), but in strict mode it is kept and delivered while that lookup fails or times out, with no line marking it (`conversation-unknown` is logged only in open mode). For that case, check the app has `mpim:read`, reinstall it if needed and restore Slack lookup availability.

### Symptom: No Reaction Notices for reactions by people or other apps

- **Symptom:** Adding or removing a reaction on this persona's own reply-tool text or file post brings no notice.
- **Cause:** Its app may lack the `reaction_added` and `reaction_removed` bot event subscriptions. The manifest also requires the `mpim:read` bot scope for recognising group DMs; its absence alone does not prove all reaction events are absent.
- **Action:** Verify both bot events and the scopes against [the manifest](../../slack-app-manifest.yml), then reinstall the receiving persona's existing app as [Migration](../../docs/migration.md#migration) describes. Test an eligible reaction in a conversation it serves. Follow [`reaction-received`](#reaction-received), [`reaction-dropped`](#reaction-dropped) and [`reaction-withdrawn`](#reaction-withdrawn) to distinguish saved work from exclusions.

### Symptom: A persona's instance waits at a startup prompt

AD pre-trust handles workspace trust before launch. CSCB never answers startup dialogs automatically. With the operator's say-so, inspect `agent-director get --instance-id cscb_<key>` and `agent-director read-pane --instance-id cscb_<key>`, then attach (`tmux attach -t =slack_bot_<key>`) to answer a prompt. Pending launches retain ordinary retries and their grace/bound; see [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice).

### Symptom: A persona's instance is still starting

Normal for a short time after every launch: a start, a restart, a resume, a confirmed change's bring-up, a replacement of an old instance, or a retry's relaunch. What the retries do with it, and the *Launch stuck* and *Session not starting* notices at its time limit: [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice). After a launch that timed out or was refused: [A launch that timed out](#a-launch-that-timed-out). An old instance still starting: the `live-row-sequence` and `pending-row … is not covered` rows under [Other lines you may see](#other-lines-you-may-see). To follow it for one persona:

```sh
grep -E 'unavailable-retry: persona=<key> |Deferring persona=<key>: |pending-row: (not arming )?"[^"]*" \(key=<key>\)|pending-row: persona=<key> ' ~/.config/claude-slack-channel-bots/server.log
```

### Symptom: A persona doesn't receive messages in a channel or DM

See [A persona is silent in a channel its app was invited to](#a-persona-is-silent-in-a-channel-its-app-was-invited-to) (the mode in force, a pending edit, `delivery` or channel delivery). A `thread_hybrid` channel delivers the persona's @mentions and `@here` / `@channel` Broadcasts anywhere in the channel, plus replies in threads the bot is in; other channel messages and replies don't reach it (see [Threads in `thread_hybrid` channels](../../docs/channel-modes.md#threads-in-thread_hybrid-channels)). For DMs, see [`persona-dm-dropped`](#persona-dm-dropped) and [A persona can't open a DM](#a-persona-cant-open-a-dm-re-install-its-app-to-gain-imwrite). A persona that is down: [Triage](#triage).

### Symptom: A persona is silent in a channel it was invited to

See [A persona is silent in a channel its app was invited to](#a-persona-is-silent-in-a-channel-its-app-was-invited-to).

### Symptom: Membership inventory or app setup is unresolved

Read [membership readiness](#membership-setup-record-and-readback) to separate inventory completeness from current-app subscription/reinstall evidence; for app setup, follow [Update and reinstall an existing app](../setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app). Follow the named [inventory reason](#channel-membership-inventory-incomplete) and [recovery bounds](#membership-recovery-bounds); retain unprovable history as [`channel-membership-unresolved`](#channel-membership-unresolved) describes.

### Symptom: A persona receives every message in a channel

See [A persona receives every message in a channel](#a-persona-receives-every-message-in-a-channel).

### Symptom: A bot's channel delivery change has no result, or a pending or unresolved outcome

Retry with the same `attempt_id`, channel and value and `intent: retry`, never a new identifier; for pending or unresolved, preserve the identifier and repair storage or use reviewed repair first. See **What to do with each** under [`persona-channel-delivery-set`](#persona-channel-delivery-set).

### Symptom: File attachment fails after a long wait

Each upload request attempt has a 30 s timeout. Rate-limit waits can make the
total wait longer; a timeout, transport error or non-429 HTTP error does not trigger an
automatic resend of the upload.

If `reply` reports an unknown outcome, the unconfirmed upload may already be in
Slack. It stops remaining parts, reports the confirmed messages/files and advises
checking with `fetch_messages` before resending. Check first; for another attempt,
consider smaller files or splitting a large attachment.

### Symptom: Messages in a channel no persona is configured into are not delivered

See [`unclaimed-channel`](#unclaimed-channel).

### Symptom: Permission relay not working

Check that the persona's Slack app has interactivity enabled (Interactivity & Shortcuts → toggle on). Verify the bot is in `check_permission` state (on agent-director 0.16 and 0.17.0 an unanswered prompt shows as `needs_intelligence` once its timeout passes) via `agent-director list --state check_permission,needs_intelligence --label service=cscb` (operator CLI). Inspect `server.log` for `permission-poller:` lines — skipped-tick WARNs at 5+ consecutive skips signal that the poll interval is too tight; increase `agent_director_poll_interval_ms` in `config.json` and apply the change (see [Reload](../../docs/reload.md#reload)); this setting takes effect at the next server start.

### Symptom: A permission prompt or notice doesn't arrive

See [`persona-destination-failed`](#persona-destination-failed).

### Symptom: A permission click shows *click not applied*

agent-director refused the click with `ErrNoOpenPermissionRequest` and took no verdict. See [agent-director permission recovery](#agent-director-permission-recovery).

### Symptom: Bot appears dead / posts a "blocked on a native Claude Code permission prompt" warning

The bot is wedged in `check_permission` on a native Claude Code TUI prompt that never reached Slack (a permission decision AD recorded but could not deliver). The bot stops responding, and after ~90 s the poller posts a one-shot warning naming the persona to the persona's destination (a channel or a DM with its contact). To recover, see the native prompt with `agent-director read-pane --instance-id <id>`, then end the session with `agent-director kill --instance-id <id>` and check the result; on an error, don't delete or respawn: follow the "Operator actions" section of agent-director's README. Once the kill has ended the session, the server brings the persona up again on its own. Do **not** use `send-keys` — agent-director hard-rejects it while the spawn is in this relayed permission state. These commands are for a human only: no bot runs them, including a persona that sees the post. The warning fires once per wedge episode; the detector re-arms if the bot later wedges again. While a confirmed change tears the persona down, see [A notice raised during a teardown](#a-notice-raised-during-a-teardown).

### Symptom: Session not restarting after crash

The persona's launches keep failing and it stays down. Auto-restart backs off exponentially on repeated launch failures — the delay doubles from `session_restart_delay` (default 60s) on each consecutive failure, up to a 15-minute ceiling. After 5 consecutive failures the persona hits a cap: a `SpawnCapReached` notice naming the persona is posted to the persona's destination (a channel or a DM with its contact, per its required `permission_prompts` in both modes) and automatic restarts stop. A launch that agent-director refuses is not counted: see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own).

A Codex executable/login failure uses the same AD pending/unreported, missing
and restart handling. Repair the [executable or selected-folder sign-in](#codex-executable-and-sign-in);
a pending row alone does not diagnose login, and missing is not proof of exit
or permission to kill/relaunch. For an [Agent Folder hold](#persona-config-dir-unresolvable),
repair the folder; its uncapped retries do not consume this restart limit.

A clean exit (`/exit`, which `agent-director pause` sends) is relaunched about 3 s after the disconnect instead of after `session_restart_delay`, at most once per `session_restart_delay`; `grep -i 'clean-exit check' ~/.config/claude-slack-channel-bots/server.log` shows the check and its loop guard (the `Clean-exit check` and `No clean-exit check` lines under [Other lines you may see](#other-lines-you-may-see)). There is no such check while the persona's last launch failed, so failed launches still back off and cap; nothing is logged for that.

A resume counts only once its session starts, and after 2 resumes in a row that end first the persona comes up fresh: see [A persona's resumed launch ends before it reports in](#a-personas-resumed-launch-ends-before-it-reports-in). A restart relaunches without a preceding kill after agent-director reports a finished or absent row; the `No kill before …` lines are under [A persona whose instance died under a prompt](#a-persona-whose-instance-died-under-a-prompt). Accepted messages remain queued while the persona recovers.

**At the cap,** accepted messages are retained in the queue until the persona recovers; the restart limit never discards them. A capped persona (or any persona when auto-restart is disabled via `session_restart_delay: 0`) does **not** recover on an inbound message — firing another launch there would only burn a spawn attempt against a persona that cannot come up — and the health check skips it. A capped persona that is also held for a human gets no launch from the hold's own check either; `clear-latch` ends its hold, clears its restart limit and brings it up (see **A held persona at the restart limit** under [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice)). To clear the cap of a persona that is not held and retry, restart the server with `claude-slack-channel-bots stop && claude-slack-channel-bots start`; the failure counter is in-process and cleared on restart, giving each persona a fresh attempt. To disable auto-restart entirely, set `session_restart_delay` to `0` in `config.json` and apply the change (see [Reload](../../docs/reload.md#reload)); it takes effect at the next server start.

### Symptom: A persona is retried after agent-director refuses it

A persona stays down or silent while agent-director refuses the server's calls for it (it is unreachable, or answers that it can't act right now). The server retries it on its own, never counting it toward the restart limit, and the next retry after agent-director answers again attempts recovery (a live covered instance can still need a persona restart): see [agent-director refuses a persona: it is retried on its own](#agent-director-refuses-a-persona-it-is-retried-on-its-own) for the schedule, its lines, when the retries stop, the notices an outage posts, and **It never clears**.

### Symptom: A persona waits on an old instance in its working directory

A persona stays silent and is not brought up, with no post about it, while an old instance may still be running in its working directory: after a confirmed removal, rename, or `working_directory` or `credentials_file` path change, or after a server start whose clean-up could not end a stale instance (a retired persona's, for example). It comes up by itself once agent-director reads the old instance ended or missing: see [A persona waiting on an old instance](#a-persona-waiting-on-an-old-instance) and [An old instance the server is ending](#an-old-instance-the-server-is-ending).

### Symptom: Bot alive but silently unresponsive (MCP disconnected)

A bot's process runs but it cannot reply or use Slack tools while MCP is disconnected. For a running Codex session, eligible queued delivery continues and its next MCP call recovers the session.

A *Not connected* notice saying “since a delivery was confirmed” needs the receipt and consecutive-health-check conditions in [Codex MCP recovery](#codex-mcp-recovery); check `server.log` and its MCP configuration, then follow that entry's restart remedy if needed. A running Claude session retains queued work until connected: uncovered instances normally reconnect within 3–5 minutes, while covered instances need conditional pause/resume support or the persona restart the notice requests.

See [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected), [stale AD state](#a-row-that-reads-working-while-the-instance-sits-idle) and [slow recovery](#a-persona-whose-recovery-is-slow).

### Symptom: Automatic input is paused or delivery is unconfirmed

Follow [Uncertain input and retained delivery](#uncertain-input-and-retained-delivery).
A human resolves the input and releases only the reviewed hold; queued delivery
still needs separate review before resend.

### Symptom: Delivery is blocked or its hand-over is unconfirmed

CSCB has retained a covered submission whose outcome is unknown or needs repair.
Read the persona's `server.log` lines and keep the queue; do not resend uncertain
work. The pinned client also holds covered delivery until a matching client is
available. See [Covered delivery is held or unconfirmed](#covered-delivery-is-held-or-unconfirmed).

### Symptom: A persona can't reconnect: conditional pause refused

Check the cause and use the notice's restart remedy; CSCB retains queued
messages and keeps retrying after one fifth-refusal notice. See
[Repeated conditional-pause refusals](#repeated-conditional-pause-refusals).

### Symptom: Recovery is unconfirmed

The uncertain resume's verification window has ended. The persona may already
be connected; keep the queue and inspect `server.log` before restarting it.
See [Covered delivery is held or unconfirmed](#covered-delivery-is-held-or-unconfirmed)
for the automatic reconnect stop and retained delivery identities.

### Symptom: Reading the start summary

Each server start logs one `[slack] startupSessionManager: complete — …` summary line in `server.log`. What each count means, and which counts are no failure: [At a start: one persona waiting doesn't hold up the others](#at-a-start-one-persona-waiting-doesnt-hold-up-the-others).

### Symptom: Delivery notices or delivery diagnostic lines

Check the matching notice or diagnostic under [Delivery notices](#delivery-notices)
and [Persona diagnostic classes](#persona-diagnostic-classes). Storage failures need
a disk check; stuck delivery needs the notice's remedy; waiting messages need the
persona's hold or down state resolved.

Accepted items remain queued in order
unless the operator [abandons an undeliverable head](#abandoning-a-stuck-head).
*Message not delivered* reports that explicit action.

### Symptom: One stuck message blocks every later message

Check the bot's terminal and resolve any leftover draft before changing delivery.
If the head cannot be delivered, follow [Abandoning a stuck head](#abandoning-a-stuck-head).
The operator can stop that one item's delivery while keeping its text and history;
later work still follows the persona's normal delivery gates.

### Symptom: A persona on a Mac keeps retyping a long message

Claude Code on macOS loses typed input sent as one large burst, so on a macOS host CSCB types a long message as several parts of at most about 880 bytes each, tag included; on other hosts a part can reach about 1,900 bytes. On a Mac, long attachment lists, sender names and channel names in the tag are shortened sooner, each ending in `…`; the channel ID and the attachment count are kept whole.

CSCB sets a message's parts once, shortly after it is queued, and never changes them; restarting the bot or the server does not split it again. A message queued before an upgrade can therefore keep its larger parts, go on logging `message-retyped` and raise a *Message not taken in* or *Delivery stuck* notice while later messages wait behind it.

CSCB keeps offering it until the bot takes it in or an operator abandons it. [Delivery notices](#delivery-notices) explains the terminal check and [last-resort abandonment](#abandoning-a-stuck-head).

### Symptom: A persona posts a *Thread Memory not saved* notice

Check the named path's disk, mount and permissions; saving retries in the background and nothing needs resending. See [`thread-memory-not-saved`](#thread-memory-not-saved).

### Symptom: A persona posts a *Thread Memory unreadable* notice

Restore the journal's permissions or storage; to start its Thread Memory empty, stop CSCB first. See [`thread-memory-unreadable`](#thread-memory-unreadable).

### Symptom: A persona posts a *Joins lost* notice

A new @mention in a thread puts the bot back in it; send each listed message again if it was meant for the bot. See [`thread-memory-joins-lost`](#thread-memory-joins-lost).

### Symptom: A persona posts a *Thread Memory changed while stopped* notice

Check the threads the bot should be in; a new @mention puts it back in a thread. Never delete Thread Memory files to clear it. See [`thread-memory-changed-while-stopped`](#thread-memory-changed-while-stopped).

### Symptom: A persona posts a *Thread Memory recovered* notice

No action is needed; a separate holds-not-resolved line still needs its own storage fix. See [`thread-memory-recovered`](#thread-memory-recovered).

### Symptom: A Thread Memory line in server.log with no notice

For `thread-memory-quarantined`, `-compaction-failed`, `-removal-failed`, `-seal-unreadable`, `-seal-not-saved` or `-holds-not-resolved`, follow the named entry's storage remedy and preserve its files. See the entries from [`thread-memory-quarantined`](#thread-memory-quarantined) on, under [Thread Memory reports and log lines](#thread-memory-reports-and-log-lines).

The healthy [`thread-memory-compaction-recovered`](#thread-memory-compaction-recovered), [`thread-memory-seal-saved`](#thread-memory-seal-saved) and [`thread-memory-holds-resolved`](#thread-memory-holds-resolved) lines need no operator repair. A [Memory Hold release preparation failure](#memory-hold-release-preparation-failed) has its own preparation remedy; its hold decision is already durable.

### Symptom: A persona posts a *Channel state unresolved* notice

Follow the cause's action: check the state directory's disk, or restart to review a staged restoration; use [reviewed repair](#reload-shared-recovery) when exact recovery cannot finish. See [`shared-state-unresolved`](#shared-state-unresolved).

### Symptom: A persona posts a *Channel membership evidence unresolved* notice

Only reviewed recovery settles a history gap; for a scan problem, make the named repair (scope, credentials or installation) and let the retries run. See [`membership-evidence-unresolved`](#membership-evidence-unresolved).

### Symptom: A persona posts a *Channel state recovered* notice

No further repair is needed; send again any message Slack stopped retrying meanwhile. See [`shared-state-recovered`](#shared-state-recovered).

### Symptom: A persona posts a *Waiting on a prompt* or *Not connected* notice

For a running Codex session, *Not connected* with “since a delivery was confirmed” reports disconnected MCP/Slack tools after confirmed input and consecutive health checks; eligible queued delivery continues. Check `server.log` and its MCP configuration; the [Codex MCP recovery](#codex-mcp-recovery) entry has the exact body and normal restart remedy. Claude notices retain their prompt-handling, conditional recovery and restart procedures under [A persona's instance runs but isn't connected](#a-personas-instance-runs-but-isnt-connected).

### Symptom: A persona posts a *Not answering*, *Still not answering* or *Answering again* notice

agent-director or tmux is not answering for this one persona's session, and the server keeps retrying it. When each notice is posted, the read-only checks after *Still not answering*, and the lines to follow: [A persona posts a Not answering notice](#a-persona-posts-a-not-answering-notice).

### Symptom: A persona posts a *Slow recovery* notice

The persona is silent, and its destination has a *Slow recovery* notice: its session is gone, but agent-director still reads its row live, so the server can't relaunch it yet. Nothing is needed unless it persists: see [A persona whose recovery is slow](#a-persona-whose-recovery-is-slow).

### Symptom: A persona posts a *Launch stuck* or *Session not starting* notice

The persona is silent, and its destination has a *Launch stuck* or *Session not starting* notice naming its session, `slack_bot_<key>`: its launch has not started within the later of 5 minutes and `pending_grace_seconds` plus 60 s. See [A persona posts a Launch stuck or Session not starting notice](#a-persona-posts-a-launch-stuck-or-session-not-starting-notice).

### Symptom: A persona posts a *tmux unavailable* or *tmux server changed* notice

agent-director answered a call for the persona that it can't use tmux for it. *tmux unavailable*: install or repair tmux; *tmux server changed*: a human follows the "Operator actions" section of agent-director's README. The server retries the persona on its own; see **tmux isn't available** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).

### Symptom: A persona posts a *Held: tmux session conflict* notice

The persona is silent and held for a human: agent-director refused to act on its tmux session because of a session conflict, or noted conflicting labels on its own row. A human follows the "Operator actions" section of agent-director's README for the session the notice names; the hold clears on its own within 2 minutes, or at once with `clear-latch`. See [A persona posts a Held: tmux session conflict notice](#a-persona-posts-a-held-tmux-session-conflict-notice) and [Clearing a hold by hand: `clear-latch`](#clearing-a-hold-by-hand-clear-latch).

### Symptom: A persona posts a *Held: unusable tmux session name* notice

The persona is silent and held for a human: the tmux session name recorded on its agent-director row, `cscb_<key>`, can't be used, so agent-director's store was edited by hand. A human follows the "Operator actions" section of agent-director's README for that row. See [A persona posts a Held: unusable tmux session name notice](#a-persona-posts-a-held-unusable-tmux-session-name-notice).

### Symptom: A persona posts a *Held: launch start not recorded* notice

The persona is silent and held for a human: its agent-director row, `cscb_<key>`, reads pending but records no launch start, which only an older agent-director or a hand edit of its store writes. A human follows the "Operator actions" section of agent-director's README. See [A persona posts a Held: launch start not recorded notice](#a-persona-posts-a-held-launch-start-not-recorded-notice).

### Symptom: A persona posts a *Cannot launch* notice

The persona is silent: the host's agent-director rejected the flags of its launch (`ErrInvalidFlags`), so the installed agent-director may not match this CSCB release. A human checks `agent-director version` against the [Prerequisites](../../README.md#prerequisites). See [A persona posts a Cannot launch notice](#a-persona-posts-a-cannot-launch-notice).

### Symptom: A persona posts a *Kill failed* or *Process outlived kill* notice

The server could not end the persona's old worker (*Kill failed*), or ended it but a process of its session outlived the kill (*Process outlived kill*). For *Kill failed*, a human checks the worker with `read-pane`, then ends it with `agent-director kill` and checks the result; on an error, don't delete or respawn. For anything more, a human follows the "Operator actions" section of agent-director's README. See [A persona posts a Kill failed or Process outlived kill notice](#a-persona-posts-a-kill-failed-or-process-outlived-kill-notice).

### Symptom: A persona posts an *agent-director refuses its config file* notice

agent-director refuses `~/.config/agent-director/config.toml`, so it fails every call that reads its store; the persona stays down or silent. A human fixes the file following agent-director's documentation; the *All clear.* confirms it. See **agent-director refuses its config file** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).

### Symptom: A persona posts an *Unclassified agent-director error* notice

agent-director has kept returning an error the server can't classify while launching or recovering the persona. The server keeps retrying it; a human checks the host's agent-director. See **agent-director returns an error the server can't classify** in [agent-director refuses a persona](#agent-director-refuses-a-persona-it-is-retried-on-its-own).

### Symptom: Session stuck during clean_restart

A bot that does not exit within `exit_timeout` after its pause is force-killed, its row kept; a force-kill that still fails fails that persona, and `clean_restart` exits 1. Under `clean_restart <bot>…`, a bot whose pause succeeds is never force-killed; a `pause_in_progress` refusal still polls and can reach the checked kill at `exit_timeout` without proof the old launch ended. See [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona).

### Symptom: `clean_restart` or `stop --stop-bots` exits non-zero with `nothing was stopped`

The precheck failed, so the server and every bot keep running. Fix the cause each `precheck failed for persona` line names, then re-run the command. See [A precheck failed: nothing was stopped](#a-precheck-failed-nothing-was-stopped). For `clean_restart <bot>…`, a line naming an argument, no running server or `session_restart_delay is 0` is one line saying `nothing was stopped`: see [`clean_restart <bot>…`: the named bots](#clean_restart-bot-the-named-bots).

### Symptom: `clean_restart` exits 2 with `Usage:`

`clean_restart` was run with no argument, `--server` beside anything else, another argument starting with `-`, or an empty argument. Nothing was loaded or stopped. Run it again as `clean_restart --server` (the server and every supported persona, from a terminal) or `clean_restart <bot name or key> [<bot name or key>…]` (only those bots; the server keeps running). See [`clean_restart <bot>…`: the named bots](#clean_restart-bot-the-named-bots).

### Symptom: The server and every bot are down after `clean_restart --server` run from a bot

`clean_restart --server` stops the server first, then ends every supported persona’s session, the one it runs in included, and so the command itself, before it can start the server again. `clean_restart.log` ends with `[slack] clean_restart: stopping server` and `teardownBots` lines, with no `[slack] clean_restart: starting server`, and `server.pid` is absent or stale. Fix: with the operator's say-so, start the server from a terminal, `claude-slack-channel-bots start`; it brings supported personas back, subject to the fresh-start rules in [Next-launch and server-wide settings](#next-launch-and-server-wide-settings). To restart from a bot, run `clean_restart <bot>…` naming only other bots; a bot that names itself is relaunched by the server, but the command can't report on it.

### Symptom: `clean_restart <bot>…` says a bot was `not seen relaunched`

The bot was stopped, but its row did not read live within the wait, and the command exits 1. The server relaunches it on its own schedule, after the full, possibly backed-off, `session_restart_delay`. Read the bot's lines in `server.log` (`grep -F '(key=<key>)'`) for a hold or *Cannot launch* notice, a bring-up retry or a launch failure, and follow that entry. Otherwise wait for the relaunch; don't start the bot by hand. If `session_restart_delay` was changed from `0` since the server started, the server won't relaunch it: restart the server (`clean_restart --server` from a terminal). This is a known limitation: the command reads the last-applied record, while the running server keeps its start-time value. See [`clean_restart <bot>…`: the named bots](#clean_restart-bot-the-named-bots).

### Symptom: `stop --stop-bots` exits non-zero with `only the server was stopped`

The installed agent-director is below the agent-director client's own minimum, so only the server was stopped. See [The two CLI commands on an old binary](#the-two-cli-commands-on-an-old-binary), then follow the docs/migration.md section "Switching over to agent-director Phase 1".

### Symptom: `clean_restart` or `stop --stop-bots` exits non-zero with `could not stop`

At least one persona could not be stopped after a passed precheck; the command fails loudly rather than reporting a clean stop. Each `could not stop persona` line names the persona, its session and the class. See [`stop --stop-bots` or `clean_restart` could not stop a persona](#stop---stop-bots-or-clean_restart-could-not-stop-a-persona).

### Symptom: Bots come back with no memory of the prior conversation after a reboot

With `resume_enabled: true`, a bot whose host rebooted (or pod resumed) should return with its conversation history. The agent-director version is not the cause: the server starts only on agent-director Phase 1, since the startup gate refuses any binary below it (`ad-system-install-too-old` or `ad-below-phase1-floor`, see [Startup errors](#startup-errors-startup-errorslog)). `bun run install-check` passes a binary below Phase 1 only with its note that the server will not start on it (see [Checking your agent-director install](../../docs/agent-director.md#checking-your-agent-director-install)). A bot that comes back amnesiac on a running server started a new conversation for one of the reasons below, which the log names.

A bot also starts a new conversation, by design, when its session no longer matches the applied configuration. A config edit takes effect only once it is applied (see [Reload](../../docs/reload.md#reload)); a restart or reboot alone runs the last-applied record. When a change to a persona's `working_directory` is applied, the persona is torn down and brought up fresh, once its old instance has ended (see "A persona waits on an old instance in its working directory" above). When a change to a persona's effective `claude_config_dir` (its own or the top-level default) is applied, the bot starts a new conversation the next time it would be resumed (see [When next-launch and server-wide changes take effect](../../docs/reload.md#when-next-launch-and-server-wide-changes-take-effect)); a bot that keeps running keeps its old config directory until then. A persona whose `model` or `effort` differs from what its conversation started with starts a new conversation on the same instance at its next launch; this includes setting either key over a conversation from an earlier release. Nothing is deleted. A bot whose instance no longer matches its working directory or config directory, or whose `resume_enabled` is false, starts a new conversation on the same instance id. Earlier history and records remain inspectable; the same AD life is retained only for a proven same-Agent reuse. A confirmed Agent switch in either direction starts a new life at the next launch and never resumes the earlier conversation, even after switching back. A matching Codex row also starts fresh if its Bot MCP URL label is missing or differs from the running endpoint; a confirmed `port` or `bind` change affects that endpoint only after the next server start, and an equal exact URL does not force a reset. Matching Claude rows ignore that label. See the exact Agent and URL lines in [Other lines you may see](#other-lines-you-may-see). An unreadable Agent field instead defers the launch with the conversation kept; a missing row and a refused persona are separate cases. A bot that is still running is first ended, with each kill checked, before the new conversation starts; one that is still starting is never typed into: it is ended with a checked kill, and the new conversation starts only once agent-director's grace period has passed since its launch start (see "A persona's instance is still starting" above). A persona retired by a confirmed change (removed and added again with the same key, renamed back, or brought up from its new entry after a `credentials_file` path or `working_directory` change) starts a new conversation on the same instance, restarts included, and its old conversation is never resumed. So does a persona whose instance a server start found while the persona was not in the applied configuration (for example, after `config.json.last-applied` was deleted) and that is added back later: that start recorded its key as retired. After upgrading from an earlier release, each bot also starts one new conversation once, with memory files kept: a bot instance from before the upgrade is never resumed (see [Step 10: Start the new CSCB](../../docs/migration.md#step-10-start-the-new-cscb)). A bot whose last 2 resumes ended before its session started also starts fresh: its transcript holds no conversation Claude Code can load (see "Session not restarting after crash" above). The log names the reason: search `server.log` for `sweeping row`, `pre-persona row`, `replacing the row`, `not resuming; replacing its row`, `key is retired`, `from what its conversation started with`, `agent changed from`, `its row's agent could not be read` or `not resuming its transcript again`.

### Symptom: Session crashes on resume with "sandbox required but unavailable"

This is a known regression in certain Claude Code releases (e.g. v2.1.120) where `--resume` triggers a sandbox check that fails in headless environments. Set `resume_enabled: false` in `config.json`, apply the change and restart the server (`resume_enabled` takes effect at the next start; see [Reload](../../docs/reload.md#reload)) to disable `--resume` entirely — the bot will always start a fresh Claude session instead of resuming a prior conversation, both on startup and on runtime auto-restart:

```json
{
  "personas": [ ... ],
  "resume_enabled": false
}
```

## agent-director permission recovery

A recorded Slack verdict is complete only when agent-director confirms delivery. If delivery is `not_confirmed`, leave the prompt pending and inspect `agent-director get-permission --request-token <token>`; CSCB keeps polling until delivery or closure. A pane fallback notice has no Slack buttons.

CSCB does not automatically answer a fallen-back permission dialog. Read it with `agent-director read-pane --instance-id <id>`. To answer through agent-director, follow [the released permission relay contract](https://github.com/gabemahoney/agent-director/blob/v0.12.0/docs/caller-contract.md#permission-relay): use `send-keys` with `--request-token`, `--as`, one `--key` and `--expect-pane-sha256` from the current pane. If a human already answered outside agent-director, use `record-pane-answer` with that token, verdict and pane hash instead. Ordinary `send-keys` and `pause` remain held until the request is proven gone; a recorded verdict or pane-answer acknowledgement alone does not clear that hold.

A prompt whose buttons were replaced with "*Permission* — click not applied: agent-director refused it (no open request it will answer); watch this prompt for its verdict or a pane notice" was clicked, and agent-director refused the click with `ErrNoOpenPermissionRequest`: it took no verdict. `server.log` has one line for it: `[slack] permission-click: ErrNoOpenPermissionRequest from decide for <id> (request_token=<token>) — agent-director refused it (no open request it will answer); the click was not applied: <description>`, where `<description>` is agent-director's reason. Don't answer that request at the pane on this refusal's account; agent-director advises against it. CSCB keeps the prompt tracked, so the next poll still shows its verdict when it closes, or the pane fallback notice above if it falls back. On agent-director 0.18.0 to 0.18.7 a background subagent's prompt gets this refusal once the main agent's turn has ended, though agent-director still lists the request; it then waits for its pane fallback. Report that case to agent-director (issue #51) with the line.
