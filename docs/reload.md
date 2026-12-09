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

Zero personas and all-refused configurations are valid; the operator starts CSCB after reboot because it ships no boot mechanism. Every start reads current credentials for supported personas, including pending edits; refused personas stay configured without service credential reads. CLI stop/restart commands take timeouts and personas from the record when present, otherwise `config.json`. For a first-start `port`/`bind` failure, see [Troubleshooting](troubleshooting.md#troubleshooting).

## Editing the configuration

While the server runs, it checks `config.json` and each credentials file the file names about every 5 seconds. It applies nothing it finds. When either differs from what is applied, the server writes `config.json.pending` and logs the same preview once in `server.log`. The change waits for your confirmation (see [Confirming a change](#confirming-a-change)). Nothing about a pending change is posted to Slack.

- Restarting the server or rebooting the host doesn't apply a pending `config.json` edit: the start brings back the recorded personas, and the edit stays pending.
- A pending credentials-file change is the exception: every start reads supported personas' credentials files as they stand. Restoration also uses current files through ordinary checks. In dry run (`SLACK_DRY_RUN`), credentials files are not compared.
- Reverting the edit byte for byte clears the preview only if no explicit request remains. A whitespace difference stays pending as `no effective change`. Detected reversion never revives an earlier confirmation.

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

Missing or invalid [`agent_delivery`](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused) refuses only that persona; all-refused candidates are valid, but another whole-file violation still makes the preview `INVALID`. The preview describes configuration effects, not live agent-director state. This excerpt restores `planner` to `typed`, makes a valid-to-valid switch of `helpdesk` from `busy_send` to `typed`, refuses `reviewer` and removes `scribe`; unchanged identities keep their Conversations:

```text
claude-slack-channel-bots: pending configuration change (written by the server)
fingerprint: sha256:<64 hex digits>

A configuration change is pending; nothing has been applied. personas: 0 added, 1 removed, 0 destructively modified, 3 modified in place, 0 with changed credentials; server-wide settings: 0 changed.
DESTRUCTIVE: persona "scribe" (key=scribe) is removed: the persona will be retired: its session stopped and never resumed; 2 open queued items kept, delivered only if a persona with the same key is added again.
persona "planner" (key=planner): agent_delivery set to "typed": applied in place; it will be brought up when this change is confirmed; its Conversation is kept.
persona "reviewer" (key=reviewer): agent_delivery is invalid. Allowed values are: typed, busy_send. It will be refused and will not run until a valid agent_delivery is added; its session and Conversation are kept.
persona "helpdesk" (key=helpdesk): agent_delivery changed from "busy_send" to "typed": takes effect at its next Launch; the running session keeps its current Agent Delivery until then; its Conversation is kept; claude-slack-channel-bots clean_restart 'helpdesk' applies the change at once.
```

In the strict [Example](configuration.md#example), changing `channel_mode` to `open` and adding `planner`'s destination channel to `reviewer`'s `channels` at `mentions` previews like this:

```text
A configuration change is pending; nothing has been applied. personas: 0 added, 0 removed, 0 destructively modified, 1 modified in place, 0 with changed credentials; server-wide settings: 1 changed.
persona "reviewer" (key=reviewer): channels changed: applied in place immediately, instance kept.
server-wide setting channel_mode changed: turns open mode on, applied in place at once, from the next event, tool call, prompt and notice, for "planner" (key=planner), "reviewer" (key=reviewer), "helpdesk" (key=helpdesk).
```

The same valid value or refusal kind has no Agent Delivery effect, even when rejected raw values differ; rejected values are never shown. Missing-to-invalid or the reverse changes refusal information without service work. A `no effective change` preview can still list candidate refusals; informational lines add no lifecycle count or operation.

These excerpts show lifecycle effects; the full preview also includes `Operator intent generation=<n>; declared assignments=<n>. Requests change intent only; rename the reviewed pending file to the apply name to confirm.` Each `Channel persona=… channel=…` line distinguishes `saved`, `reviewed`, `saved order`, `membership`, `effective now` and `reviewed effective`: the [saved and effective choice](channel-modes.md#delivery-values-in-both-modes) now and once confirmed.

`declared` assignments and edited channel values are intentional writes; `copied` fields and mode-only confirmations are not, and saving a preference does not verify membership. `Explicit same-value assignment.` marks a deliberate same-value assignment that takes a new position only once applied, and `Deliberately overwrites the current saved choice.` marks intent replacing a newer choice. Choices outside intent remain: `Retained current choice; use an explicit off assignment to stop intake.`

Open-discovered Slack Connect memberships may already have `mentions` saved; with current verified membership, switching to strict can activate that choice without another listing step, and the preview says `The saved mentions choice becomes eligible in strict; the saved value is unchanged.` Existing `off` choices stay off. If the external audience is unwanted, review and confirm an explicit `off` assignment before switching (see [Turning open mode on or off](channel-modes.md#turning-open-mode-on-or-off)).

For the full line forms and every failure remedy, see the [debugging reference](../skills/debug-slack-channel-bots/SKILL.md#pending-changes). Paths in the preview are absolute: a `~` in `config.json` is shown expanded. In `server.log`, each preview line (everything after the `fingerprint:` line and the blank line) is prefixed `[slack] reload-preview:`, and the first one ends with where the preview is written: ` (preview in "<path of config.json.pending>")`.

| Line | Meaning |
|---|---|
| `DESTRUCTIVE: …` | The old identity is retired: its session is stopped and never resumed. A replacement is brought up fresh only when supported; a refused new entry remains unserved. |
| `… is added but cannot come up: …` | A supported new persona would fail its credentials or directory checks; every reason found is listed. See [causes and remedies](../skills/debug-slack-channel-bots/SKILL.md#pending-changes). |
| `credentials file "<path>" changed: …` | The persona's credentials file changed at the same path. The line names the persona and the path, never a token, and says what applying it does: a persona that is up opens a new connection, then closes the old one; a persona still retrying retries with the new content; a persona down because of its credentials `will be brought up`. |
| `claude_config_dir changed: …, which starts fresh (the conversation is not resumed)` | The persona's next launch uses the new config directory and starts a new conversation. The running instance is kept until then. |
| `model changed: …, which starts fresh (the conversation is not resumed) unless its model and effort then match the ones its conversation started with, …` (or `effort changed` or `model, effort changed`) | The persona's own `model` or `effort` changed. Its next launch uses the new values and starts a new conversation unless they then match the ones its conversation started with; the running instance is kept until then. The line names the changed keys, never a value. A persona whose `claude_config_dir` changes too gets both effects on its one line, each with its own clause, joined by `; `. |
| `server-wide setting channel_mode changed: turns <mode> mode on, applied in place at once, from the next event, tool call, prompt and notice, for …` | The switch. The line names the mode it turns on (`open` or `strict`) and every persona present in both configurations, or ends `; no persona is affected.` when there is none. It applies at once, with no restart, and every session is kept (see [Channel modes](channel-modes.md#channel-modes)). The inherited `stop_hook_bootstrap` default also applies immediately to reminder checks. |
| `server-wide setting … inherited by …` | A changed top-level default. The line lists the personas that inherit it. If none does, a `claude_config_dir` change says `no persona inherits it, so no instance is affected`; a `stop_hook_bootstrap` change says `no persona inherits the change, so no reply reminder is affected`. |
| `server-wide setting … changed: once applied, it is recorded and takes effect at the next server start after that.` | A setting such as `port`, `bind`, `queued_ack_reaction` or `ack_reaction`. It doesn't take effect until the server starts after the change is applied. Outstanding work keeps its original queued emoji; see [Acknowledgement reactions](server-settings.md#acknowledgement-reactions). |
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
| `agent_delivery` is added, removed or changed, with identity unchanged | When selecting Typed or removing delivery, also remove `busy_send_timing` in the same `config.json` edit before preview/confirmation. **Refusal:** once the whole file is valid, removing it or making it invalid closes only that Bot's Slack and drops its MCP service; no recovery, kill, pause, teardown or retirement, and the AD session keeps running. **Restoration:** adding a valid value and confirming starts ordinary bring-up with current credentials; a compatible matching Typed (uncovered) live session reconnects without Launch, keeping its worker; a covered live session uses [ordinary covered reconnect](agent-director.md#delivery-and-reconnect-compatibility), keeping the Conversation with one replacement worker. Otherwise ordinary Conversation-resume rules apply. **Valid-to-valid:** recorded for the next Launch, running session keeps its current Agent Delivery until then, Conversation kept; `claude-slack-channel-bots clean_restart <bot>` applies it at once. | Kept until the next launch |
| `busy_send_timing` | For Busy Send only; selecting Typed or removing delivery requires the [paired config-only edit](configuration.md#persona-fields) before preview/confirmation. Valid timing changes are recorded; the running session keeps its timing. Its next fresh start or resume uses the confirmed choice and keeps its Conversation. | Kept until the next launch |
| A credentials file's content changes (same path), such as a rotated token | Only that persona reconnects: the new connection opens, then the old one closes. If the new file can't be used or Slack refuses it, the old connection keeps running, `server.log` shows `persona-credentials-change-failed`, and the change stays pending. If Slack can't be reached, the old connection stays in use while the new one retries. A persona that is retrying (Slack unreachable, its working directory unusable, or held for its `claude_config_dir` by `persona-config-dir-unresolvable`) has no connection and retries with the new content. A persona down because of its credentials comes up on the confirmed change, with no restart; if its new file can't be used, it stays down with its usual line, such as `persona-credentials-invalid`, and nothing stays pending. | Kept |
| `claude_config_dir` changes (the persona's own or inherited) | Recorded. The persona's next launch uses it and starts a new conversation on the same instance when the directory changed: the conversation is not resumed, nothing is deleted, and the old transcript stays in the old directory. | Kept until the next launch |
| `model` or `effort` changes (the persona's own: added, removed or written differently, such as an alias for a full model ID) | Recorded. The persona's next launch uses the new values and starts a new conversation on the same instance unless the values then match the ones its conversation started with: nothing is deleted, and the old conversation is kept. | Kept until the next launch |
| `stop_hook_bootstrap` changes (the persona's own or inherited) | Applied in place, immediately: subsequent reminder checks use the confirmed value. | Kept |
| A persona is removed | Torn down: its session is ended, with the result checked and retried, and its agent-director row is kept as the old life until agent-director's `expire` removes it, never resumed. Its posted permission prompts stay in Slack, and clicking one has no effect. Until its old instance has ended, no persona is brought up in its working directory (see "A persona waits on an old instance in its working directory" in [Troubleshooting](troubleshooting.md#troubleshooting)). Previewed `DESTRUCTIVE:`. | Retired: never resumed |
| A persona's `credentials_file` path or `working_directory` changes | Torn down as a removal is (its row kept, never resumed), even if refused. A supported replacement is brought up fresh from its new entry on the same instance: a new conversation and a fresh credentials read. A refused replacement is recorded but unserved. Bring-up in the old working directory waits until its old instance has ended. Previewed `DESTRUCTIVE:`; see [Destructive changes](#destructive-changes). | Retired: never resumed |
| A persona's `name` changes | A key-changing rename is removal plus addition: the old identity is retired, even if refused, and the new entry is brought up fresh only when supported. A name change keeping the same key is a destructive replacement with the same rule. The old session is never resumed; work stays under its original key. Previewed `DESTRUCTIVE:`; a key-changing rename adds a separate `… is added` line. | Retired: never resumed |
| The switch `channel_mode` changes, selecting `strict` or `open` | Applied in place, at once: from the next event, tool call, prompt and notice, with no restart. Shared channel choices and the destination are preserved. | Kept |
| A server-wide setting changes, such as `port` | Recorded. The running server keeps its current value, and the next server start uses the recorded one. `channel_mode` and inherited `stop_hook_bootstrap` apply in place at once (see the switch's row above). `stop_timeout` and `exit_timeout` differ too: only the CLI uses them, and it takes them from the record at once, so the next `stop` or `clean_restart` uses them. `agent_director_call_timeout_ms` differs as well: the CLI takes it from the record at once, and the running server uses it from its next start. | Not affected |
| A persona is added | Recorded but unserved when refused. When supported, brought up as at start, including the storage check (`jsonl-non-persistent`, see [Startup errors](troubleshooting.md#startup-errors)). Bad credentials or directories log the usual lines without affecting running personas. | New session when supported; none while refused |

- **Unchanged personas.** An unchanged declaration and credentials leave service untouched. The normalized Agent Delivery no-ops described above can still display refusal information.
- **Several changes to one persona.** Removal, destructive path/name replacement and key-changing rename take precedence over service transitions. Otherwise each row applies: teardowns, in-place updates (including restoration), credentials reconnects, then other bring-ups. Restoration with changed credentials content uses that content in one bring-up; there is no former connection to retain or second reconnect.
- **Waiting work.** Refusal alone preserves identity, incarnation, channel choices, Thread Memory and input holds. Previously accepted work, `/interject` and cron work wait, including accepted-only disk work skipped at a refused start. Once ordinary bring-up succeeds, work resumes in queue order under existing [receipt and uncertain-input controls](../skills/debug-slack-channel-bots/SKILL.md#uncertain-input-and-retained-delivery); confirmation alone does not establish delivery.
- **Fixed on Slack's side.** A persona down because Slack refused its tokens, fixed in Slack (for example, its app re-installed) with the same tokens, has nothing pending. Re-save its credentials file with any byte change (a trailing newline is enough), wait for the pending change, then confirm it. The `debug-slack-channel-bots` skill (see [Troubleshooting](troubleshooting.md#troubleshooting)) has the details.

## When next-launch and server-wide changes take effect

The next-launch settings, `claude_config_dir`, `model`, `effort` and supported-to-supported `agent_delivery`, take effect at the persona's next Launch. A Launch starts or resumes the Bot through agent-director: after a crash or failed health check, at a named or server-wide `clean_restart`, at `stop --stop-bots` then `start`, or after a host reboot. A plain `stop` and `start` reconnects to a still-running uncovered session without Launch; covered recovery conditionally pauses and resumes with a matching client and agent-director 0.19.0 or later, so that resume uses the confirmed Agent Delivery.

Unsupported covered recovery requires a persona restart; see [Delivery and reconnect compatibility](agent-director.md#delivery-and-reconnect-compatibility). Server-wide settings take effect at the next server start, except `channel_mode` and the inherited `stop_hook_bootstrap` reminder setting: both take effect when the change is confirmed, and need no `clean_restart`. The CLI takes `stop_timeout`, `exit_timeout` and `agent_director_call_timeout_ms` from the record at once; see the table.

To apply a next-launch change sooner, wait for `reload-applied`, then run `claude-slack-channel-bots clean_restart <bot> [<bot>…]` for just those Bots, keeping the server running, or `claude-slack-channel-bots clean_restart --server` for all Bots. The server-wide command reads the Bot list from the record before stopping the server, so running it earlier can use the old record. Conversations resume for a delivery-only change; a changed `claude_config_dir`, or `model` or `effort` differing from what the Conversation started with, starts that persona fresh.

For Agent Delivery, the value confirmed last wins: a change and then a change back before Launch uses the restored value. Editing the file without confirming never overrides that value.

## Destructive changes

Removal/re-add, rename/back, a changed credentials location or working directory resets inherited choices, and the reset persona forgets all its threads (see [Starting over](channel-modes.md#starting-over)). These rules apply even when either identity is refused; service refusal/restoration alone does not reset them. Unchanged copied fields do not retain them; unassigned discovered entries start `off` in strict or `mentions` in open.

To retain a value deliberately, use the request above with the currently applied incarnation (or `null` for an absent key), the replacement's declaration and the desired value, even if unchanged. Its preview says `Deliberate assignment to the replacement; no old participation or membership is retained.` Equivalent paths, reconnect/relaunch, mode/value changes and same-location credential-content rotation do not independently reset preferences. A preference after verified leave is new future intent, not current membership or resurrection.

`DESTRUCTIVE:` lines in the preview name the personas the change retires when you confirm it (see the table above); read the preview before you rename it, as there is no undo. A retired persona's session is stopped and never resumed. Its queue is retained: add a persona with the same key to deliver its queued messages.

A persona removed and added again with the same key, or renamed and then renamed back, always starts a new conversation when supported, even with a server restart in between: its old conversation is never resumed. A replacement after a `credentials_file` path or `working_directory` change starts fresh the same way; a refused replacement waits unserved.

CSCB never deletes an agent-director row, and it checks the result of every kill it makes. A teardown ends the old session, checks the result, and keeps the row; a removed persona's row stays until agent-director's `expire` removes it, and is never resumed. A new session is never started over an old one whose kill failed; the kill's retries, the teardown's `server.log` line and which personas wait for the old instance to end are in [A persona was added or removed by a confirmed change](../skills/debug-slack-channel-bots/SKILL.md#a-persona-was-added-or-removed-by-a-confirmed-change).

Nothing about the teardown is posted to Slack. Every notice raised for the persona while it runs goes to `server.log` and `startup-errors.log` as a `persona-teardown-notice` entry; see `persona-teardown-notice` under [Startup errors](troubleshooting.md#startup-errors), and "A persona posts a *Kill failed* or *Process outlived kill* notice" in [Troubleshooting](troubleshooting.md#troubleshooting).

## Stale confirmations

A confirmation binds the reviewed mode, identity, choices and their order, destination, declared intent, current membership/leave evidence and detected config/credential content. Superseding any dependency invalidates the review, including detected content reversion, cancellation/redeclaration and restart. Matching bytes never restore that permission. An unreadable or malformed confirmation is also refused; see [diagnostics](../skills/debug-slack-channel-bots/SKILL.md#reload-stale-confirmation).

To fix it, wait for the server to write `config.json.pending` again (within about 5 seconds), read it and rename it again. A confirmation is used once. If the same content comes back later, for example after a revert and a redo, confirm it again.

## Size limit

`config.json`, `config.json.last-applied`, prepared configuration and pending previews have no size cap. Each credentials file retains its independent 64 KiB limit, as do agent-director settings. The retired-key record and queue files are also read in full. A large valid configuration or preview does not need splitting.

## No reload command

By design, no CLI subcommand, MCP tool or HTTP endpoint applies a change: the rename is the only way. Personas are Claude instances that read help output and tool lists, and a reload can remove a persona, so none of them advertises it; this isn't a security boundary, since a bot running as your user could rename the file itself, so only direct one to when you intend to.
