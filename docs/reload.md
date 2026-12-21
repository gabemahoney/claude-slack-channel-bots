# Reload

Saving `config.json` doesn't change what runs. The server runs the last configuration it applied, and it shows an edit as a pending change until you confirm it (see [Confirming a change](#confirming-a-change)).

## Files beside the config file

These files sit beside `config.json` (`~/.config/claude-slack-channel-bots/` by default, or `SLACK_STATE_DIR`). You write requests; the server writes previews and records. Never hand-edit a preview, confirmation or adopted authority.

| File | What it is |
|---|---|
| `config.json.last-applied` | The sole shared authority: an envelope holding the revision, applied configuration, reviewed source and exact reviewed bytes. It also records persona identity, incarnation and ordered channel choices. A replacement never inherits old choices. Never edit it by hand once a start has adopted it; the one exception is a baseline written by hand for an upgrade that has not yet started, corrected together with `config.json` as [Upgrading from 0.18.x](migration.md#upgrading-from-018x) says. For an unresolved write, preserve authority, prepared input and pending evidence; use [reviewed recovery](../skills/debug-slack-channel-bots/SKILL.md#reload-shared-recovery) to restore trustworthy evidence or explicitly replace lost state. |
| `config.json.pending` | A preview of what applying the edit would do, written by the server. It exists only while a change is pending. |
| `config.json.request` | Your explicit assignment, revision, cancellation, refresh or [restore/replace request](../skills/debug-slack-channel-bots/SKILL.md#reload-shared-recovery). It stages intent or recovery without activation; deleting this file does not cancel recorded intent. |
| `config.json.apply` | Your confirmation, made by renaming the current pending file. Its recorded outcome prevents reuse even if cleanup fails. See [Confirming a change](#confirming-a-change). |
| `retired-keys.json` | The retired-key record lists persona keys that must start fresh ([diagnostics](../skills/debug-slack-channel-bots/SKILL.md#the-retired-key-record-cant-be-read-or-is-invalid)). Only the server writes it, adding a retired-key entry before removal, replacement or startup cleanup of an absent persona’s [verified instance](cli.md#pid-file) and clearing that entry once the new session runs. The file also preserves pending [Handoff Bindings across stops](migration.md#rolling-back-with-a-handoff-binding). |
| `queue/<key>.jsonl` | The persona’s durable queue, holding message text until delivery and permanently after operator abandonment. Removing a persona retains its queue file; open work resumes only when the same key returns. |
| `threads/<key>.jsonl` and `thread-memory-seal.json` | Thread Memory: each persona's journal of the threads it is in, in its `thread_hybrid` channels, and one seal for all personas that lets a start tell whether a journal changed while CSCB was stopped. Neither holds message text. Never edit them by hand; for recovery see [Thread Memory reports](../skills/debug-slack-channel-bots/SKILL.md#thread-memory-reports-and-log-lines). |

---

## Start rules

- On a fresh install without a record, the server checks `config.json`, records it and applies it. Later starts use the record, even after a reboot. Zero personas and all-refused configurations are valid.
- Start CSCB yourself after reboot. Each start reads current credentials for supported personas only. CLI stop/restart commands take timeouts and personas from the record when present, otherwise from `config.json`.
- If the server won’t start, check `server.log` for [record errors](../skills/debug-slack-channel-bots/SKILL.md#the-last-applied-record-cant-be-read-or-is-invalid) or [write failures](../skills/debug-slack-channel-bots/SKILL.md#reload-record-write-failed). See [Troubleshooting](troubleshooting.md#troubleshooting) for first-start `port` or `bind` failures.

---

## Editing the configuration

About every 5 seconds, the running server checks `config.json` and its named credentials files without applying changes. The server writes differences to `config.json.pending` and logs the [same preview](../skills/debug-slack-channel-bots/SKILL.md#pending-changes) once in `server.log` before [confirmation](#confirming-a-change). Pending changes are never posted to Slack.

- A pending credentials-file change is the exception: every start reads supported personas' credentials files as they stand. Restoration also uses current files through ordinary checks. In dry run (`SLACK_DRY_RUN`), credentials files are not compared.
- Reverting the edit byte for byte clears the preview only if no explicit request remains. A whitespace difference stays pending as `no effective change`. Detected reversion never revives an earlier confirmation.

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

---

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

The full preview also includes `Operator intent generation=<n>; declared assignments=<n>. Requests change intent only; rename the reviewed pending file to the apply name to confirm.` Channel lines compare the [saved and effective choice](channel-modes.md#delivery-values-in-both-modes), including their current/reviewed values, order and membership.

`declared` assignments and edited channel values are intentional writes; `copied` fields and mode-only confirmations are not, and saving a preference does not verify membership. `Explicit same-value assignment.` marks a deliberate same-value assignment that takes a new position only once applied, and `Deliberately overwrites the current saved choice.` marks intent replacing a newer choice. Choices outside intent remain: `Retained current choice; use an explicit off assignment to stop intake.`

| Line | Meaning |
|---|---|
| `DESTRUCTIVE: …` | The old identity is retired: its session is stopped and never resumed. A replacement is brought up fresh only when supported; a refused new entry remains unserved. |
| `… is added but cannot come up: …` | A supported new persona would fail its credentials or directory checks; every reason found is listed. See [causes and remedies](../skills/debug-slack-channel-bots/SKILL.md#pending-changes). |
| `credentials file "<path>" changed: …` | The file changed at the same path. The line names the persona and path, never a token, and shows whether to expect a reconnect, retry or bring-up. See [credentials previews](../skills/debug-slack-channel-bots/SKILL.md#pending-changes). |
| `claude_config_dir changed: …, which starts fresh (the conversation is not resumed)` | The persona's next launch uses the new config directory and starts a new conversation. The running instance is kept until then. |
| `model changed: …, which starts fresh (the conversation is not resumed) unless its model and effort then match the ones its conversation started with, …` (or `effort changed` or `model, effort changed`) | The persona's own `model` or `effort` changed. Its next launch uses the new values and starts a new conversation unless they then match the ones its conversation started with; the running instance is kept until then. The line names the changed keys, never a value. A persona whose `claude_config_dir` changes too gets both effects on its one line, each with its own clause, joined by `; `. |
| `server-wide setting channel_mode changed: turns <mode> mode on, applied in place at once, from the next event, tool call, prompt and notice, for …` | The switch. The line names the mode it turns on (`open` or `strict`) and every persona present in both configurations, or ends `; no persona is affected.` when there is none. It applies at once, with no restart, and every session is kept (see [Channel modes](channel-modes.md#channel-modes)). The inherited `stop_hook_bootstrap` default also applies immediately to reminder checks. |
| `…: append_system_prompt_file changed: …` (also `system_prompt_mode` or both) | An own prompt change keeps the instance. Both keys share one next-launch clause. |
| `server-wide setting system_prompt_mode changed: inherited by …` (also `append_system_prompt_file`) | A prompt default lists affected personas. Even with `no persona inherits it`, a conversation started by an earlier release can use it at its next launch. The preview omits that earlier-release note only when the top-level file changes and the top-level mode stays `none`. With no inheritors the line then says `no persona inherits it, so no instance is affected`. |
| `…: queued_ack_reaction changed: takes effect at its next launch or the next server start, whichever comes first, instance kept.` (also `ack_reaction` or both keys) | An own reaction change, including Off or a return to inheritance. The two keys share one clause; confirmation keeps the instance and conversation. |
| `server-wide setting queued_ack_reaction changed: inherited by …; takes effect at each one's next launch or the next server start, whichever comes first, instance kept.` (also `ack_reaction`) | A changed default lists only personas whose effective reaction follows that change. With none: `once applied, it is recorded; no persona inherits it, so no instance is affected.` |
| `server-wide setting … inherited by …` | Other changed defaults: `claude_config_dir` takes effect at each inheritor's next launch; `stop_hook_bootstrap` immediately. With none, the directory line says `no persona inherits it, so no instance is affected`; the reminder line says `no persona inherits the change, so no reply reminder is affected`. |
| `server-wide setting … changed: once applied, it is recorded …` | Settings such as `port` and `bind` wait for the next server start. The CLI uses confirmed timeouts immediately. See [timing](#when-next-launch-and-server-wide-changes-take-effect). |
| `INVALID` | Nothing will be applied. See [invalid previews](../skills/debug-slack-channel-bots/SKILL.md#reload-invalid). |
| `… no effective change: …` | The edit changes nothing that runs (for example, whitespace, a default written out, or a source-only edit). |

- Mixed next-launch changes have one clause per group, joined by `; ` in directory, model/effort, Agent Delivery, timing, prompt and reaction order. Directory warnings stay on the directory clause.
- A warning about an unreadable or unchecked own prompt file does not block confirmation. Mode `none` gives no warning. See [prompt file warnings](../skills/debug-slack-channel-bots/SKILL.md#pending-changes).

---

## Confirming a change

To apply a pending change, rename `config.json.pending` to `config.json.apply` in the same directory, with the server running; you can direct an agent to do the rename:

```sh
cd "${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}" && mv config.json.pending config.json.apply
```

Read the full current preview first; after a stop, wait for recovery and current startup membership validation, then read and confirm the fresh preview. The next check, about 5 seconds later, revalidates its state and current membership; an earlier apply can delay the outcome by minutes. Never compute or copy a fingerprint into a confirmation.

The reviewed mode, channel choices and persona identities become durable and visible together. Only successful activation consumes its matching intent; unrelated pending input survives. Next-launch and most server-wide settings are recorded and take effect later; the switch `channel_mode` and reminder setting `stop_hook_bootstrap` (own or inherited) apply in place at once.

| `server.log` line ([all confirmation results](../skills/debug-slack-channel-bots/SKILL.md#i-confirmed-but-nothing-happened)) | Meaning |
|---|---|
| `[slack] reload-applied: applied the confirmed configuration change without a restart (personas: …); the last-applied record "<path>" now holds it` | The change is applied, and the authority’s applied configuration holds it. |
| `[slack] reload-noop: the confirmed configuration has no effective change, …` | Nothing that runs changed, as for whitespace or an explicit default. The application revision and exact reviewed source bytes are recorded without changing channel assignment values or order, and unrelated pending input is retained. |
| `[slack] reload-record-write-failed: …` | Preserve shared authority, prepared input, confirmation and pending evidence. Follow [recovery instructions](../skills/debug-slack-channel-bots/SKILL.md#reload-record-write-failed) before taking further action. |

---

## What a confirmation applies

| Change | Once confirmed | Live session |
|---|---|---|
| `channels`, `delivery`, `permission_prompts`, `dm.enabled`, `dm.contact` or `reaction_notices` changes | Applied in place from the next event or post. Explicit assignments, including the same value, take their position on successful durable application; see [ordering](channel-modes.md#delivery-values-in-both-modes). Copied fields, mode-only and unrelated edits do not reassign channels. Omission retains choices; assign `off` to stop intake. Leaving `thread_hybrid` forgets threads there (see [Starting over](channel-modes.md#starting-over)). A changed DM contact is used for the next prompt; `reaction_notices` changes keep the instance, session and connection. | Kept |
| `agent_delivery` is added, removed or changed, with identity unchanged | When selecting Typed or removing delivery, also remove `busy_send_timing` in the same `config.json` edit before preview/confirmation. **Refusal:** once the whole file is valid, removing it or making it invalid closes only that Bot's Slack and drops its MCP service; no recovery, kill, pause, teardown or retirement, and the AD session keeps running. **Restoration:** adding a valid value and confirming starts ordinary bring-up with current credentials; a compatible matching Typed (uncovered) live session reconnects without Launch, keeping its worker; a covered live session uses [ordinary covered reconnect](agent-director.md#delivery-and-reconnect-compatibility), keeping the Conversation with one replacement worker. Otherwise ordinary Conversation-resume rules apply. **Valid-to-valid:** recorded for the next Launch, running session keeps its current Agent Delivery until then, Conversation kept; `claude-slack-channel-bots clean_restart <bot>` applies it at once. | Kept until the next launch |
| `busy_send_timing` | For Busy Send only; selecting Typed or removing delivery requires the [paired config-only edit](configuration.md#persona-fields) before preview/confirmation. Valid timing changes are recorded; the running session keeps its timing. Its next fresh start or resume uses the confirmed choice and keeps its Conversation. | Kept until the next launch |
| A credentials file's content changes (same path), such as a rotated token | A connected persona opens its new connection before closing the old one. Other personas are unaffected. See [rotation failures](../skills/debug-slack-channel-bots/SKILL.md#persona-credentials-change-failed) and [bringing a persona back up](../skills/debug-slack-channel-bots/SKILL.md#recovering-a-persona-broken-by-its-credentials). | Kept |
| `claude_config_dir` changes (the persona's own or inherited) | Recorded. The persona's next launch uses it and starts a new conversation on the same instance when the directory changed: the conversation is not resumed, nothing is deleted, and the old transcript stays in the old directory. | Kept until the next launch |
| `model` or `effort` changes (the persona's own: added, removed or written differently, such as an alias for a full model ID) | Recorded. The persona's next launch uses the new values and starts a new conversation on the same instance unless the values then match the ones its conversation started with: nothing is deleted, and the old conversation is kept. | Kept until the next launch |
| `stop_hook_bootstrap` changes (the persona's own or inherited) | Applied in place, immediately: subsequent reminder checks use the confirmed value. | Kept |
| `append_system_prompt_file` or `system_prompt_mode` changes (own or inherited) | Recorded for the next launch. Confirmation alone leaves the instance, conversation and connection running, with no restart or reconnect. | Kept |
| `queued_ack_reaction` or `ack_reaction` changes (the persona's own or inherited) | Recorded for the persona's next Launch or the next server start, whichever comes first. Confirmation keeps the bot running and connected with its conversation. A server restart applies the confirmed reactions even when reconnect needs no Launch. | Kept |
| A persona is removed | Torn down: its session is ended, with the result checked and retried, and its agent-director row is kept as the old life until agent-director's `expire` removes it, never resumed. Its posted permission prompts stay in Slack, and clicking one has no effect. Until its old instance has ended, no persona is brought up in its working directory (see "A persona waits on an old instance in its working directory" in [Troubleshooting](troubleshooting.md#troubleshooting)). Previewed `DESTRUCTIVE:`. | Retired: never resumed |
| A persona's `credentials_file` path or `working_directory` changes | Torn down as a removal is (its row kept, never resumed), even if refused. A supported replacement is brought up fresh from its new entry on the same instance: a new conversation and a fresh credentials read. A refused replacement is recorded but unserved. Bring-up in the old working directory waits until its old instance has ended. Previewed `DESTRUCTIVE:`; see [Destructive changes](#destructive-changes). | Retired: never resumed |
| A persona's `name` changes | A key-changing rename is removal plus addition: the old identity is retired, even if refused, and the new entry is brought up fresh only when supported. A name change keeping the same key is a destructive replacement with the same rule. The old session is never resumed; work stays under its original key. Previewed `DESTRUCTIVE:`; a key-changing rename adds a separate `… is added` line. | Retired: never resumed |
| The switch `channel_mode` changes, selecting `strict` or `open` | Applied in place, at once: from the next event, tool call, prompt and notice, with no restart. Shared channel choices and the destination are preserved. | Kept |
| A server-wide setting changes, such as `port` | Recorded. The running server keeps its current value, and the next server start uses the recorded one. Exceptions: `channel_mode` and inherited `stop_hook_bootstrap` apply in place at once; inherited `claude_config_dir` applies at the next launch; prompt and reaction defaults follow their respective rows above. `stop_timeout` and `exit_timeout` differ too: only the CLI uses them, and it takes them from the record at once, so the next `stop` or `clean_restart` uses them. `agent_director_call_timeout_ms` differs as well: the CLI takes it from the record at once, and the running server uses it from its next start. | Not affected |
| A persona is added | Recorded but unserved when refused. When supported, brought up as at start, including the storage check (`jsonl-non-persistent`, see [Startup errors](troubleshooting.md#startup-errors)). Bad credentials or directories log the usual lines without affecting running personas. | New session when supported; none while refused |

- **Inherited defaults.** Each prompt key and reaction inherits independently unless overridden, including a reaction set to Off. The preview skips unchanged effective values and file-only changes for personas staying in `none` mode. A file path spelled differently but resolving to the same real path counts as unchanged.
- **Several changes to one persona.** Removal, destructive path/name replacement and key-changing rename take precedence over service transitions. Otherwise each row applies: teardowns, in-place updates (including restoration), credentials reconnects, then other bring-ups. Restoration with changed credentials content uses that content in one bring-up; there is no former connection to retain or second reconnect.
- **Waiting work.** Refusal alone preserves identity, incarnation, channel choices, Thread Memory and input holds. Previously accepted work, `/interject` and cron work wait, including accepted-only disk work skipped at a refused start. Once ordinary bring-up succeeds, work resumes in queue order under existing [receipt and uncertain-input controls](../skills/debug-slack-channel-bots/SKILL.md#uncertain-input-and-retained-delivery); confirmation alone does not establish delivery.

---

## When next-launch and server-wide changes take effect

The next-launch settings `claude_config_dir`, `model`, `effort`, `busy_send_timing` and supported-to-supported `agent_delivery` take effect at the persona's next Launch. A Launch starts or resumes the Bot through agent-director: after a crash or failed health check, at a named or server-wide `clean_restart`, at `stop --stop-bots` then `start`, or after a host reboot. A plain `stop` and `start` reconnects to a still-running uncovered session without Launch; covered recovery conditionally pauses and resumes with a matching client and agent-director 0.19.0 or later, so that resume uses the confirmed Agent Delivery.
- Confirmed `append_system_prompt_file` and `system_prompt_mode` changes, own or inherited, apply at the next launch. A conversation started by an earlier release gets top-level changes at its next launch, even on a persona with overrides, and own changes at its next fresh conversation. A resume with `fresh_system_prompt` set to `false` defers either change to the next fresh conversation.
- The reaction settings `queued_ack_reaction` and `ack_reaction`, own or inherited, additionally take effect at the next server start if it comes before that persona's next Launch. Confirmation keeps bots running and connected with their conversations; a plain server restart applies the confirmed values even with no Launch.
- Other server-wide settings take effect at the next server start, except `channel_mode` and the inherited `stop_hook_bootstrap` reminder setting: both take effect when the change is confirmed, and need no `clean_restart`. The CLI takes `stop_timeout`, `exit_timeout` and `agent_director_call_timeout_ms` from the record at once; see the table.
- Unsupported covered recovery requires a persona restart. See [Delivery and reconnect compatibility](agent-director.md#delivery-and-reconnect-compatibility). For Agent Delivery, the last confirmed value wins, including a change back before Launch. Unconfirmed edits have no effect.
- To bring a launch forward, wait for `reload-applied`, then run `claude-slack-channel-bots clean_restart <bot> [<bot>…]` for just those Bots, keeping the server running, or `claude-slack-channel-bots clean_restart --server` for all Bots. The server-wide command reads the Bot list from the record before stopping the server, so running it earlier can use the old record. Conversations resume for a delivery-only change; a changed `claude_config_dir`, or `model` or `effort` differing from what the Conversation started with, starts that persona fresh.

---

## Destructive changes

Removal/re-add, rename/back, a changed credentials location or working directory resets inherited choices, and the reset persona forgets all its threads (see [Starting over](channel-modes.md#starting-over)). These rules apply even when either identity is refused; service refusal/restoration alone does not reset them. Unchanged copied fields do not retain them; unassigned discovered entries start `off` in strict or `mentions` in open.

To retain a choice deliberately, [request an assignment](#editing-the-configuration) for the replacement's current incarnation (or `null` when absent), declaration and desired value, even if unchanged. Its preview says `Deliberate assignment to the replacement; no old participation or membership is retained.` Equivalent paths, reconnect/relaunch, mode/value changes and same-location credential rotation do not reset preferences; a preference after verified leave is new future intent.

`DESTRUCTIVE:` lines retire the named personas when confirmed; read them before renaming the preview, as there is no undo. A retired persona's session is stopped and never resumed. Its queue is retained: add a persona with the same key to deliver its queued messages.

A persona removed and added again with the same key, or renamed and then renamed back, always starts a new conversation when supported, even across server restarts. Replacement path/name effects and refused replacements follow the table above.

CSCB never deletes an agent-director row, and it checks the result of every kill it makes; a removed persona's row stays until agent-director's `expire` removes it, and is never resumed. A failed kill prevents a new session over the old one; see [teardown recovery](../skills/debug-slack-channel-bots/SKILL.md#a-persona-was-added-or-removed-by-a-confirmed-change).

Nothing about the teardown is posted to Slack. Persona teardown notices go only to `server.log` and `startup-errors.log` as `persona-teardown-notice`; [Startup errors](troubleshooting.md#startup-errors) links the full diagnostics.

---

## Stale confirmations

Each confirmation is good for one review only. A change to a reviewed value or membership can invalidate it even if the original contents return. See [stale confirmations](../skills/debug-slack-channel-bots/SKILL.md#reload-stale-confirmation) and [recorded outcomes](../skills/debug-slack-channel-bots/SKILL.md#reload-review-outcome).

---

## Size limit

`config.json`, `config.json.last-applied`, prepared configuration and pending previews have no size cap. Each credentials file retains its independent 64 KiB limit, as do agent-director settings. The retired-key record and queue files are also read in full.

---

## No reload command

By design, no CLI subcommand, MCP tool or HTTP endpoint applies a change: the rename is the only way. Personas are Claude instances that read help output and tool lists, and a reload can remove a persona, so none of them advertises it; this isn't a security boundary, since a bot running as your user could rename the file itself, so only direct one to when you intend to.
