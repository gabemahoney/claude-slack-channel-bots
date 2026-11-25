# Reload

Saving `config.json` doesn't change what runs. The server runs the last configuration it applied, and it shows an edit as a pending change until you confirm it (see [Confirming a change](#confirming-a-change)).

## Files beside the config file

These files sit beside `config.json` (`~/.config/claude-slack-channel-bots/` by default, or `SLACK_STATE_DIR`). You write requests; the server writes previews and records. Never hand-edit a preview, confirmation or adopted authority.

| File | What it is |
|---|---|
| `config.json.last-applied` | The sole shared authority: an envelope holding the revision, applied configuration, reviewed source and exact reviewed bytes. It also records persona identity, incarnation and ordered channel choices. A replacement never inherits old choices. Never edit it by hand once a start has adopted it; the one exception is a baseline written by hand for an upgrade that has not yet started, corrected together with `config.json` as [Upgrading from 0.18.x](migration.md#upgrading-from-018x) says. For an unresolved write, preserve authority, prepared input and pending evidence; use [reviewed recovery](../skills/debug-slack-channel-bots/SKILL.md#reload-shared-recovery) to restore trustworthy evidence or explicitly replace lost state. |
| `config.json.pending` | A preview of what applying the edit would do, written by the server. It exists only while a change is pending. |
| `config.json.request` | Your explicit assignment, revision, cancellation, refresh or [restore/replace request](../skills/debug-slack-channel-bots/SKILL.md#reload-shared-recovery). It stages intent or recovery without activation; deleting this file does not cancel recorded intent. |
| `config.json.apply` | Your confirmation: the current pending file, renamed. Its durable outcome prevents reuse even if cleanup fails. Definite failure needs fresh review; unresolved durability needs retained-outcome recovery (see [Confirming a change](#confirming-a-change)). |
| `retired-keys.json` | The retired-key record: persona keys held as retired. A confirmed change records, before it becomes active, the key of each removed persona (a renamed persona's old key included) and of each persona whose `name`, `credentials_file` or `working_directory` changed. A server start records, before its clean-up of old instances ends any, the key of every agent-director instance labelled with a persona not in the applied configuration (see [Start rules](#start-rules)), so a persona added back with that key starts fresh; if that write fails, `server.log` says so and the keys stay retired until the server stops and are recorded at the next start. Only the server writes it. It is absent until a key is first recorded, and a key's entry goes once its persona's new session is running. If it can't be read, the server doesn't start; move it aside (see `retired-keys-unreadable` under [Startup errors](troubleshooting.md#startup-errors)). |
| `queue/<key>.jsonl` | The persona’s durable queue, holding message text until delivery and permanently after operator abandonment. Removing a persona retains its queue file; open work resumes only when the same key returns. |
| `threads/<key>.jsonl` and `thread-memory-seal.json` | Thread Memory: each persona's journal of the threads it is in, in its `thread_hybrid` channels, and one seal for all personas that lets a start tell whether a journal changed while CSCB was stopped. Neither holds message text. Never edit them by hand; for recovery see [Thread Memory reports](../skills/debug-slack-channel-bots/SKILL.md#thread-memory-reports-and-log-lines). |

## Start rules

| At start | What happens |
|---|---|
| A record exists | The server runs the record, not `config.json`. This includes the start after a host reboot. |
| No record on a fresh install | The server checks `config.json`, records it and applies it. If the file is missing or invalid, the server doesn't start and `server.log` says why. |
| The record can’t be read or is invalid | Runtime startup stays refused. Preserve authority and input; [reviewed recovery](../skills/debug-slack-channel-bots/SKILL.md#reload-shared-recovery) can stage a restore or explicit replacement without starting personas. |
| The record can't be written | The server doesn't start and logs `reload-record-write-failed`. |

Zero personas is valid; the operator starts CSCB after reboot because it ships no boot mechanism. Every start reads current credentials, including pending edits; CLI stop/restart commands take timeouts and personas from the record when present, otherwise `config.json`. For a first-start `port`/`bind` failure, see [Troubleshooting](troubleshooting.md#troubleshooting).

## Editing the configuration

While the server runs, it checks `config.json` and each credentials file the file names about every 5 seconds. It applies nothing it finds. When either differs from what is applied, the server writes `config.json.pending` and logs the same preview once in `server.log`. The change waits for your confirmation (see [Confirming a change](#confirming-a-change)). Nothing about a pending change is posted to Slack.

- Restarting the server or rebooting the host doesn't apply a pending `config.json` edit: the start brings back the recorded personas, and the edit stays pending.
- A pending credentials-file change is the exception: every start reads credentials files as they stand, so the next start applies it. In dry run (`SLACK_DRY_RUN`), credentials files are not compared.
- Reverting the edit byte for byte clears the preview only if no explicit request remains. A whitespace difference stays pending as `no effective change`. Detected reversion never revives an earlier confirmation.

To see what is pending:
```sh
cat ~/.config/claude-slack-channel-bots/config.json.pending
grep -E 'reload-(preview|invalid|nothing-pending)' ~/.config/claude-slack-channel-bots/server.log | tail
```

Confirmed operator assignments in both modes share the [successful durable application order](channel-modes.md#delivery-values-in-both-modes) with persona assignments. Persona writes, join defaults and verified-leave removals never rewrite `config.json`, so its delivery may differ from the saved choice even without pending byte changes; reasserting a value the file already shows needs an explicit assignment request, review and confirmation. For `planner`'s `C1234567890` choice, prepare its declaration in `config.json`, then write this request; it reads only the current generation and incarnation from the authority:

```sh
STATE="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
jq -n --slurpfile s "$STATE/config.json.last-applied" --slurpfile c "$STATE/config.json" '
  ($c[0].personas[] | select(.name == "planner")) as $p |
  {format:"cscb-review-request-v1", request_id:"planner-choice-1",
   intent_generation:($s[0].pendingIntent.operator.generation // 0), action:"request",
   assignments:[{key:"planner", channel:"C1234567890", delivery:"mentions",
     incarnation:($s[0].personas.planner.incarnation // null),
     declaration:($p | {name, credentials_file, working_directory})}]}
' > "$STATE/config.json.request.next"
mv "$STATE/config.json.request.next" "$STATE/config.json.request"
```

Use a fresh `request_id` for each deliberate operation: 1–128 ASCII letters, digits, `_` or `-`, beginning with a letter or digit. `intent_generation` is the current nonnegative integer in the authority (zero when absent), also shown in the preview. `incarnation` identifies the currently applied persona, or is `null` for an absent key; `declaration` identifies the intended name, credentials location and working directory in `config.json`. Each key/channel appears once; use exactly the fields shown. `delivery` accepts `off`, `mentions`, `all` or `thread_hybrid` in strict and open mode.

| Action in `config.json.request` | Required content and effect |
|---|---|
| `request` | The complete `assignments` array, with no outstanding request. Even byte-identical configuration can now have a pending preview. |
| `revise` | A fresh ID, current generation and the complete replacement `assignments` array. For example, change the example to `action:"revise"`, a fresh ID/current generation and `delivery:"off"`; omitted declarations are cancelled. |
| `refresh` | Only `format`, a fresh `request_id`, current `intent_generation` and `action:"refresh"`; omit `assignments`. Keeps the declaration set and reviews current facts. For generation 1: `{"format":"cscb-review-request-v1","request_id":"planner-refresh-2","intent_generation":1,"action":"refresh"}`. |
| `cancel` | The same four fields with `action:"cancel"`. Clears declared intent, preserving other pending configuration edits. After that refresh at generation 2: `{"format":"cscb-review-request-v1","request_id":"planner-cancel-3","intent_generation":2,"action":"cancel"}`. |

Each accepted operation advances the generation; wait for its `reload-request-recorded` line before the next operation. Recorded intent survives restart; replaying the same ID and payload creates no second assignment, and cancellation or consumption never frees an ID for reuse. Requests apply nothing: the separate [confirming rename](#confirming-a-change) does.

## Reading the preview

The header counts added, removed, destructively modified, modified-in-place and credentials-changed personas, plus changed server-wide settings (`channel_mode` included). Each affected persona and changed setting then has one line:

```
claude-slack-channel-bots: pending configuration change (written by the server)
fingerprint: sha256:<64 hex digits>

A configuration change is pending; nothing has been applied. personas: 1 added, 1 removed, 0 destructively modified, 1 modified in place, 1 with changed credentials; server-wide settings: 2 changed.
DESTRUCTIVE: persona "scribe" (key=scribe) is removed: the persona will be retired: its session stopped and never resumed; 2 open queued items kept, delivered only if a persona with the same key is added again.
persona "helper" (key=helper) is added but cannot come up: working directory does not exist.
persona "planner" (key=planner): channels changed: applied in place immediately, instance kept.
persona "reviewer" (key=reviewer): credentials file "/home/operator/.config/claude-slack-channel-bots/reviewer-credentials.json" changed: a new connection opens, then the old one closes, instance kept.
server-wide setting port changed: once applied, it is recorded and takes effect at the next server start after that.
server-wide setting claude_config_dir changed: inherited by "planner" (key=planner), "reviewer" (key=reviewer); takes effect at each one's next launch, which starts fresh (the conversation is not resumed), instance kept until then.
```

Made to the configuration in the strict [Example](configuration.md#example), a change that turns open mode on and adds `planner`’s destination channel to `reviewer`’s shared `channels` at `mentions` previews like this:

```
A configuration change is pending; nothing has been applied. personas: 0 added, 0 removed, 0 destructively modified, 1 modified in place, 0 with changed credentials; server-wide settings: 1 changed.
persona "reviewer" (key=reviewer): channels changed: applied in place immediately, instance kept.
server-wide setting channel_mode changed: turns open mode on, applied in place at once, from the next event, tool call, prompt and notice, for "planner" (key=planner), "reviewer" (key=reviewer), "helpdesk" (key=helpdesk).
```

These excerpts show lifecycle effects; the full preview also includes `Operator intent generation=<n>; declared assignments=<n>. Requests change intent only; rename the reviewed pending file to the apply name to confirm.` Each `Channel persona=… channel=…` line distinguishes `saved`, `reviewed`, `saved order`, `membership`, `effective now` and `reviewed effective`: the [saved and effective choice](channel-modes.md#delivery-values-in-both-modes) now and once confirmed.

`declared` assignments and edited channel values are intentional writes; `copied` fields and mode-only confirmations are not, and saving a preference does not verify membership. `Explicit same-value assignment.` marks a deliberate same-value assignment that takes a new position only once applied, and `Deliberately overwrites the current saved choice.` marks intent replacing a newer choice. Choices outside intent remain: `Retained current choice; use an explicit off assignment to stop intake.`

Open-discovered Slack Connect memberships may already have `mentions` saved; with current verified membership, switching to strict can activate that choice without another listing step, and the preview says `The saved mentions choice becomes eligible in strict; the saved value is unchanged.` Existing `off` choices stay off. If the external audience is unwanted, review and confirm an explicit `off` assignment before switching (see [Turning open mode on or off](channel-modes.md#turning-open-mode-on-or-off)).

Paths expand `~` to absolute paths. In `server.log`, preview lines after the fingerprint and blank line carry `[slack] reload-preview:`; the first ends ` (preview in "<path of config.json.pending>")`. See the debug skill's [Pending changes](../skills/debug-slack-channel-bots/SKILL.md#pending-changes) for line-level diagnostics, including `agent` changes.

| Line | Meaning |
|---|---|
| `DESTRUCTIVE: …` | Applying it retires that persona: its session is stopped and never resumed. A removed persona is retired. A persona whose `name`, `credentials_file` or `working_directory` changed is retired and brought up fresh. |
| `… is added but cannot come up: …` | The new persona would fail to come up, for the reasons given: its credentials file, its working directory, and its `claude_config_dir` (`claude_config_dir cannot be resolved to a real path (<errno>)`, for example a symlink on its path that points to nothing). Every reason found is listed. A `claude_config_dir` that doesn't exist yet but whose parent does is fine. |
| `credentials file "<path>" changed: …` | The persona's credentials file changed at the same path. The line names the persona and the path, never a token, and says what applying it does: a persona that is up opens a new connection, then closes the old one; a persona still retrying retries with the new content; a persona down because of its credentials `will be brought up`. |
| `credentials file "<path>" changed, but it cannot be used (<cause>): …` | The new content is missing, unreadable or invalid, for example `credentials file does not exist`. A persona that is up keeps its current connection, and a persona still retrying keeps retrying with its current content; confirming logs `persona-credentials-change-failed` in `server.log`, and the change stays pending. A persona down because of its credentials stays down, and confirming logs its usual credentials line and leaves nothing pending. Every start reads the file as it stands, so after a restart the persona is down until the file is fixed and the change confirmed. |
| `claude_config_dir changed: …, which starts fresh (the conversation is not resumed)` | The persona's next launch uses the new config directory and starts a new conversation. The running instance is kept until then. |
| `queued_ack_reaction changed: takes effect at its next launch or the next server start, whichever comes first, instance kept` (or `ack_reaction changed: …`, or both, `queued_ack_reaction, ack_reaction changed: …`) | The persona's own reaction changed, `false` included; the running instance is kept (see [What a confirmation applies](#what-a-confirmation-applies)). |
| `append_system_prompt_file changed: takes effect at its next launch, instance kept (a conversation started by an earlier release, or resumed with fresh_system_prompt false, gets it at its next fresh conversation)` (or `system_prompt_mode changed: …`, or both, `append_system_prompt_file, system_prompt_mode changed: …`) | The persona's own prompt setting changed: at its next launch it uses the new prompt settings, and the running instance is kept. A conversation started by an earlier release, or resumed with `fresh_system_prompt` `false`, gets the change only at its next fresh conversation. |
| `…; but at that launch it cannot come up: claude_config_dir cannot be resolved to a real path (<errno>)` | A warning after a changed `claude_config_dir`: the new directory can't be resolved, for example a symlink on its path points to nothing. On a changed top-level `claude_config_dir`, the warning names the inheriting personas it stops; on a `DESTRUCTIVE:` line that also changes the directory, it reads `but it cannot come up`. Confirming still applies the change: at the persona's next launch (at once, for a destructive change) it is held, its Slack connection closed, and it comes up once the directory resolves (`persona-config-dir-unresolvable` in `server.log`). Fix the directory, or the setting, before confirming. A directory that doesn't exist yet but whose parent does is fine. |
| `model changed: …, which starts fresh (the conversation is not resumed) unless its model and effort then match the ones its conversation started with, …` (or `effort changed` or `model, effort changed`) | The persona's own `model` or `effort` changed. Its next launch uses the new values and starts a new conversation unless they then match the ones its conversation started with; the running instance is kept until then. The line names the changed keys, never a value. A persona whose `claude_config_dir` changes too gets both effects on its one line, each with its own clause, joined by `; `. |
| `…; but at that launch its own append_system_prompt_file <predicate>, so its persona prompt file holds the tag description only` | A warning: the persona's own prompt file can't be read (for example `does not exist`). Confirming still applies the change, and the persona then launches with the tag description only. On a changed top-level `append_system_prompt_file` or `system_prompt_mode`, the warning names the inheriting personas it affects. Fix the file before confirming; [Pending changes](../skills/debug-slack-channel-bots/SKILL.md#pending-changes) in the debugging skill has every form. |
| `… could not be checked.` | The server couldn't check whether an added persona can come up, whether a changed `claude_config_dir` can be resolved, whether a persona's own `append_system_prompt_file` can be read, or whether a persona is down because of its credentials. `server.log` has a `reload: cannot check …` line; report it as a bug. |
| `server-wide setting channel_mode changed: turns <mode> mode on, applied in place at once, from the next event, tool call, prompt and notice, for …` | The switch. The line names the mode it turns on (`open` or `strict`) and every persona present in both configurations, or ends `; no persona is affected.` when there is none. It applies at once, with no restart, and every session is kept (see [Channel modes](channel-modes.md#channel-modes)). The inherited `stop_hook_bootstrap` default also applies immediately to reminder checks. |
| `server-wide setting … inherited by …` | A changed top-level default. The preview lists personas whose effective value equalled the old default before the edit and the new default afterward, even if the edit explicitly sets the new value on the persona. An unchanged overriding value (including a reaction set to `false`) is not listed. A `queued_ack_reaction` or `ack_reaction` change ends `takes effect at each one's next launch or the next server start, whichever comes first, instance kept.` An `append_system_prompt_file` or `system_prompt_mode` change ends `takes effect at each one's next launch, instance kept (a conversation started by an earlier release, of any persona, gets it at its next launch; one resumed with fresh_system_prompt false gets it at its next fresh conversation).` A conversation started by an earlier release reads the server's shared prompt file, so it gets the change at its next launch even when its persona sets its own prompt keys. When only `append_system_prompt_file` changed and the top-level `system_prompt_mode` being confirmed is `none`, the earlier-release part is left out, and in any change to `append_system_prompt_file` alone a persona whose mode is and stays `none` is not listed. If none inherits it, a `claude_config_dir`, `queued_ack_reaction` or `ack_reaction` change says `no persona inherits it, so no instance is affected`; a prompt-key change says `no persona inherits it; any conversation started by an earlier release gets it at its next launch, instance kept`, or `no persona inherits it, so no instance is affected` when the earlier-release part is left out; a `stop_hook_bootstrap` change says `no persona inherits the change, so no reply reminder is affected`. |
| `server-wide setting … changed: once applied, it is recorded and takes effect at the next server start after that.` | A setting such as `port` or `bind`. Never `append_system_prompt_file`, `system_prompt_mode`, `queued_ack_reaction` or `ack_reaction`, which have their own lines above. It doesn't take effect until the server starts after the change is applied. |
| `server-wide setting … changed: once applied, it is recorded, and the CLI takes it from the record from then on (the running server does not use it).` | `stop_timeout` or `exit_timeout`. Only the CLI uses them: once the change is applied, the next `stop` or `clean_restart` uses the new value, with no restart needed. |
| `server-wide setting … changed: once applied, it is recorded, the CLI takes it from the record from then on, and the running server uses it from its next start.` | `agent_director_call_timeout_ms`. Once the change is applied, the next `stop --stop-bots` or `clean_restart` uses the new value; the running server keeps its current value until it next starts. |
| `INVALID: <error> Nothing will be applied.` | The edited `config.json` is invalid or missing. Fix the file; nothing is applied until it is valid. `server.log` shows a `reload-invalid` line. |
| `… no effective change: …` | The edit changes nothing that runs (for example, whitespace, a default written out, or a source-only edit). |

## Confirming a change

To apply a pending change, rename `config.json.pending` to `config.json.apply` in the same directory, with the server running; you can direct an agent to do the rename:

```sh
cd "${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}" && mv config.json.pending config.json.apply
```

Read the full current preview first; after a stop, wait for recovery and current startup membership validation, then read and confirm the fresh preview. The next check, about 5 seconds later, revalidates its state and current membership; an earlier apply can delay the outcome by minutes. Never compute or copy a fingerprint into a confirmation.

The reviewed mode, channel choices and persona identities become durable and visible together. Only successful activation consumes its matching intent; unrelated pending input survives. Next-launch and most server-wide settings are recorded and take effect later; the switch `channel_mode` and reminder setting `stop_hook_bootstrap` (own or inherited) apply in place at once.

Each confirmation logs one of these lines in `server.log`:

```sh
grep -E 'reload-(applied|noop|invalid|stale-confirmation|record-write-failed|review-(outcome|recovery))' "${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}/server.log" | tail
```

| Line | Meaning |
|---|---|
| `[slack] reload-applied: applied the confirmed configuration change without a restart (personas: …); the last-applied record "<path>" now holds it` | The change is applied, and the authority’s applied configuration holds it. |
| `[slack] reload-noop: the confirmed configuration has no effective change, …` | Nothing that runs changed, as for whitespace or an explicit default. The application revision and exact reviewed source bytes are recorded without changing channel assignment values or order, and unrelated pending input is retained. |
| `[slack] reload-invalid: the confirmed configuration is invalid, so nothing is applied: <error>` | `config.json` was invalid or missing when you confirmed. The line carries the full error. Fix the file, then confirm the new preview. |
| `[slack] reload-stale-confirmation: the confirmation "<path>" …; nothing is applied` | See [Stale confirmations](#stale-confirmations). |
| `[slack] reload-record-write-failed: …; application <failed or unresolved>; …` | Preserve shared authority, prepared input, confirmation and pending evidence. Definite failure needs a fresh review after the cause is fixed. Unresolved durability needs recovery of the exact prepared transaction; do not submit a second assignment or assume either outcome. See [recovery diagnostics](../skills/debug-slack-channel-bots/SKILL.md#reload-record-write-failed). |
| `[slack] reload-review-outcome: <status>; this confirmation cannot assign again. …` | `superseded`, `attempted`, `rejected` or `consumed`: use the current preview. Cleanup is separate from durable consumption; a consumed copy cannot become a new no-op. |

## What a confirmation applies

| Change | Once confirmed | Live session |
|---|---|---|
| `channels`, `delivery`, `permission_prompts`, `dm.enabled`, `dm.contact` or `reaction_notices` changes | Applied in place from the next event or post. Explicit assignments, including the same value, take their position on successful durable application; see [ordering](channel-modes.md#delivery-values-in-both-modes). Copied fields, mode-only and unrelated edits do not reassign channels. Omission retains choices; assign `off` to stop intake. Leaving `thread_hybrid` forgets threads there (see [Starting over](channel-modes.md#starting-over)). A changed DM contact is used for the next prompt; `reaction_notices` changes keep the instance, session and connection. | Kept |
| `agent` declaration added or removed | Recorded in place; Bot, running session and Conversation kept, with no restart, relaunch or channel reassignment. Formatting or rewriting the same parsed value alone is no effective change. | Kept |
| A credentials file's content changes (same path), such as a rotated token | Only that persona reconnects: the new connection opens, then the old one closes. If the new file can't be used or Slack refuses it, the old connection keeps running, `server.log` shows `persona-credentials-change-failed`, and the change stays pending. If Slack can't be reached, the old connection stays in use while the new one retries. A persona that is retrying (Slack unreachable, its working directory unusable, or held for its `claude_config_dir` by `persona-config-dir-unresolvable`) has no connection and retries with the new content. A persona down because of its credentials comes up on the confirmed change, with no restart; if its new file can't be used, it stays down with its usual line, such as `persona-credentials-invalid`, and nothing stays pending. | Kept |
| `claude_config_dir` changes (the persona's own or inherited) | Recorded. The persona's next launch uses it and starts a new conversation on the same instance when the directory changed: the conversation is not resumed, nothing is deleted, and the old transcript stays in the old directory. From that launch the persona reads the new directory's memory notes without asking; no other persona's [memory-read rule](bots.md#memory-directory-reads) changes. | Kept until the next launch |
| `model` or `effort` changes (the persona's own: added, removed or written differently, such as an alias for a full model ID) | Recorded. The persona's next launch uses the new values and starts a new conversation on the same instance unless the values then match the ones its conversation started with: nothing is deleted, and the old conversation is kept. | Kept until the next launch |
| `queued_ack_reaction` or `ack_reaction` changes (the persona's own or inherited) | Recorded. The persona uses the new value from its next launch, or from the next server start if that comes first: the server, not the bot, adds the reactions. Outstanding work keeps its original queued reaction; see [Acknowledgement reactions](server-settings.md#acknowledgement-reactions). | Kept |
| `append_system_prompt_file` or `system_prompt_mode` changes (the persona's own or inherited) | Recorded. The persona's next launch uses its new prompt settings. Some conversations get the change later; the own and top-level prompt lines in [Reading the preview](#reading-the-preview) say which. | Kept |
| `stop_hook_bootstrap` changes (the persona's own or inherited) | Applied in place, immediately: subsequent reminder checks use the confirmed value. | Kept |
| A persona is removed | Torn down: its session is ended, with the result checked and retried, and its agent-director row is kept as the old life until agent-director's `expire` removes it, never resumed. Its posted permission prompts stay in Slack, and clicking one has no effect. Until its old instance has ended, no persona is brought up in its working directory (see "A persona waits on an old instance in its working directory" in [Troubleshooting](troubleshooting.md#troubleshooting)). Previewed `DESTRUCTIVE:`. | Retired: never resumed |
| A persona's `credentials_file` path or `working_directory` changes | Torn down as a removal is (its row kept, never resumed), then brought up fresh from its new entry on the same instance, with no restart: a new conversation, and the new credentials file is read. The new conversation starts only once the old instance has ended, and any other persona in the old working directory waits until then too (see "A persona waits on an old instance in its working directory" in [Troubleshooting](troubleshooting.md#troubleshooting)). Previewed `DESTRUCTIVE:`. See [Destructive changes](#destructive-changes). | Retired: never resumed |
| A persona's `name` changes | A removal plus an addition: the name sets the key. The old persona is torn down as a removal is (its row kept until agent-director's `expire` removes it, never resumed), and the new one is brought up fresh once the old one's instance has ended (see "A persona waits on an old instance in its working directory" in [Troubleshooting](troubleshooting.md#troubleshooting)). The removal half is previewed `DESTRUCTIVE:` (`DESTRUCTIVE: persona "<old name>" … is removed`), followed by an `… is added` line for the new name. | Retired: never resumed |
| The switch `channel_mode` changes, selecting `strict` or `open` | Applied in place, at once: from the next event, tool call, prompt and notice, with no restart. Shared channel choices and the destination are preserved. | Kept |
| A server-wide setting changes, such as `port` | Recorded. The running server keeps its current value, and the next server start uses the recorded one. Top-level next-launch settings, `append_system_prompt_file` and `system_prompt_mode` among them, act through each inheriting persona instead, as their rows above say. `channel_mode` and inherited `stop_hook_bootstrap` apply in place at once (see the switch's row above). `stop_timeout` and `exit_timeout` differ too: only the CLI uses them, and it takes them from the record at once, so the next `stop` or `clean_restart` uses them. `agent_director_call_timeout_ms` differs as well: the CLI takes it from the record at once, and the running server uses it from its next start. | Not affected |
| A persona is added | Brought up exactly as at start, including the storage check (`jsonl-non-persistent`, see [Startup errors](troubleshooting.md#startup-errors)). If its credentials file or working directory is bad, it logs the same lines as at start and never affects running personas. See "A persona doesn't come up or doesn't answer" in [Troubleshooting](troubleshooting.md#troubleshooting). | New session |

- **Inherited defaults.** A changed top-level `claude_config_dir`, `append_system_prompt_file` or `system_prompt_mode` takes effect at each inheriting persona's next launch. A changed top-level `queued_ack_reaction` or `ack_reaction` takes effect at each inheriting persona's next launch or the next server start, whichever comes first. A changed top-level `stop_hook_bootstrap` applies immediately to each inheriting persona. The preview groups changes by effective values as described in [Reading the preview](#reading-the-preview): explicitly setting the new default on a persona in the same edit can still appear as inheritance. An unchanged overriding value isn't affected by the changed default, except that a conversation started by an earlier release can get a top-level prompt-key change.
- **Unchanged personas.** A persona whose declaration and credentials are unchanged is not touched.
- **Several changes to one persona.** A `credentials_file` path or `working_directory` change wins: the persona is brought up fresh from its new entry, which carries its other changes with it. Otherwise each change applies as its row says. The order is teardowns, in-place updates, credentials reconnects, then bring-ups.
- **Fixed on Slack's side.** A persona down because Slack refused its tokens, fixed in Slack (for example, its app re-installed) with the same tokens, has nothing pending. Re-save its credentials file with any byte change (a trailing newline is enough), wait for the pending change, then confirm it. The `debug-slack-channel-bots` skill (see [Troubleshooting](troubleshooting.md#troubleshooting)) has the details.

## When next-launch and server-wide changes take effect

A persona's next launch happens when the bot dies (a crash or a failed health check), at `clean_restart --server`, or `clean_restart <bot>…` naming it, at `stop --stop-bots` then `start`, or after a host reboot. A plain `stop` and `start` attempts to reconnect to the running instance, which is not a launch; covered instances currently require a persona restart. `claude_config_dir`, `model` and `effort` take effect at that launch. `append_system_prompt_file` and `system_prompt_mode` (own or inherited) take effect at the persona's next launch, not at a server start, so a plain `stop` and `start` does not apply them. `queued_ack_reaction` and `ack_reaction` (own or inherited) take effect at the persona's next launch or the next server start, whichever comes first, so a plain `stop` and `start` also applies them. Other server-wide settings take effect at the next server start, except `channel_mode` and the inherited `stop_hook_bootstrap` reminder setting: both take effect when the change is confirmed, and need no `clean_restart`. The CLI takes `stop_timeout`, `exit_timeout` and `agent_director_call_timeout_ms` from the record at once; see the table.

To make them take effect sooner, wait for the `reload-applied` line, then run `claude-slack-channel-bots clean_restart --server` from a terminal. It reads the bot list from the record before it stops the server, so if you run it earlier it can work from the old record. The server comes back on the record, and every bot is relaunched. Conversations resume, except that a changed `claude_config_dir`, or a `model` or `effort` that differs from what its conversation started with, starts that persona fresh. For a next-launch change to some personas only, `claude-slack-channel-bots clean_restart <bot> [<bot>…]` relaunches just those bots, and the server keeps running. A conversation resumed with `fresh_system_prompt` `true` (the default) gets a prompt change at the relaunch; one resumed with `fresh_system_prompt` `false` gets it at its next fresh conversation. A conversation started by an earlier release gets a top-level prompt change at the relaunch, whatever its persona, unless the preview's top-level line leaves the earlier-release part out, but a persona's own change only at its next fresh conversation. For reaction changes alone, a plain `stop` and `start` is enough.

## Destructive changes

Removal/re-add, rename/back, a changed credentials location or working directory resets inherited choices, and the reset persona forgets all its threads (see [Starting over](channel-modes.md#starting-over)). Unchanged copied fields do not retain them; unassigned discovered entries start `off` in strict or `mentions` in open.

To retain a value deliberately, use the request above with the currently applied incarnation (or `null` for an absent key), the replacement's declaration and the desired value, even if unchanged. Its preview says `Deliberate assignment to the replacement; no old participation or membership is retained.` Equivalent paths, reconnect/relaunch, mode/value changes and same-location credential-content rotation do not independently reset preferences. A preference after verified leave is new future intent, not current membership or resurrection.

`DESTRUCTIVE:` lines in the preview name the personas the change retires when you confirm it (see the table above); read the preview before you rename it, as there is no undo. A retired persona's session is stopped and never resumed. Its queue is retained: add a persona with the same key to deliver its queued messages.

A persona removed and added again with the same key, or renamed and then renamed back, always starts a new conversation, even with a server restart in between: its old conversation is never resumed. A persona brought up from its new entry after a `credentials_file` path or `working_directory` change starts fresh the same way.

CSCB never deletes an agent-director row, and it checks the result of every kill it makes. A teardown ends the old session, checks the result, and keeps the row; a removed persona's row stays until agent-director's `expire` removes it, and is never resumed. A new session is never started over an old one whose kill failed; the kill's retries, the teardown's `server.log` line and which personas wait for the old instance to end are in [A persona was added or removed by a confirmed change](../skills/debug-slack-channel-bots/SKILL.md#a-persona-was-added-or-removed-by-a-confirmed-change).

Nothing about the teardown is posted to Slack. Every notice raised for the persona while it runs goes to `server.log` and `startup-errors.log` as a `persona-teardown-notice` entry; see `persona-teardown-notice` under [Startup errors](troubleshooting.md#startup-errors), and "A persona posts a *Kill failed* or *Process outlived kill* notice" in [Troubleshooting](troubleshooting.md#troubleshooting).

## Stale confirmations

A confirmation binds the reviewed mode, identity, choices and their order, destination, declared intent, current membership/leave evidence and detected config/credential content. Superseding any dependency invalidates the review, including detected content reversion, cancellation/redeclaration and restart. Matching bytes never restore that permission. An unreadable or malformed confirmation is also refused; see [diagnostics](../skills/debug-slack-channel-bots/SKILL.md#reload-stale-confirmation).

Wait for the new `config.json.pending` (within about 5 seconds), read it and rename it again. Confirmations are single-use; returning content after a revert needs a fresh confirmation.

## Size limit

`config.json`, `config.json.last-applied`, prepared configuration and pending previews have no size cap. Each credentials file retains its independent 64 KiB limit, as do agent-director settings. The retired-key record and queue files are also read in full. A large valid configuration or preview does not need splitting.

## No reload command

By design, no CLI subcommand, MCP tool or HTTP endpoint applies a change: the rename is the only way. Personas are Claude instances that read help output and tool lists, and a reload can remove a persona, so none of them advertises it; this isn't a security boundary, since a bot running as your user could rename the file itself, so only direct one to when you intend to.
