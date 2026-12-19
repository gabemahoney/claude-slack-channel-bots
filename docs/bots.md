# What a bot can do

## Tools

| Tool | Description |
|---|---|
| `reply` | Send a message to a channel (in strict mode one of the persona's configured non-off channels; in open mode any channel ID) or, when the persona's `dm.enabled` is `true`, to a DM conversation ID (`D…`) or a Slack user ID (`U…`/`W…`). A user ID opens a DM with that user and posts there as the persona; the result names the DM conversation ID to use for later calls. Every reply requires `reply_in`: `"channel"` for the main conversation (including a DM), or `"thread"` with `thread_ts` naming the thread. Choose deliberately. Missing or invalid choices, an unnamed thread, and `"channel"` with `thread_ts` are refused before anything is posted, files included. `message_id` never selects a place. Splits long text by `reply_chunk_limit` and `reply_chunk_mode`. Use absolute file paths; relative paths resolve from the server's working directory, not the persona's. Files under the state directory are sendable only inside `inbox/`; persona credentials files named by the applied or current configuration are never sendable, including through symlinks (see [file-path refusals](troubleshooting.md#troubleshooting)). Attached `files` are posted together in one message, each under its own filename. That message follows `reply_in`: top level for `"channel"`, or in the named thread for `"thread"`, and repeats the text's `<@…>` mentions so a persona that receives only mentions gets the files. Only direct `<@…>` mentions are repeated, not `@here`, `@channel` or user-group mentions. With empty text, only the files are posted at the same explicitly chosen place. With `message_id` (the message being answered), its first successful text post or file upload clears this persona's actual queued or delivered [acknowledgement reaction](server-settings.md#acknowledgement-reactions), without waiting for cleanup before continuing the reply. |
| `react` | Add an emoji reaction to a Slack message in a channel (a configured non-off channel in strict mode; any channel ID in open mode) or, with `dm.enabled` `true`, a DM conversation (`D…`). A reaction on the message being answered clears this persona's [acknowledgement reaction](server-settings.md#acknowledgement-reactions), as a correlated `reply` does. |
| `edit_message` | Edit a previously sent message (bot's own messages only) in a channel (a configured non-off channel in strict mode; any channel ID in open mode) or, with `dm.enabled` `true`, a DM conversation (`D…`). |
| `fetch_messages` | Fetch message history from a channel (a configured non-off channel in strict mode; any channel ID in open mode), a DM conversation (`D…`, with `dm.enabled` `true`) or a thread in either. With `thread_ts` in a channel where the persona's saved choice is `thread_hybrid`, it returns `{ messages, next_cursor }`: one page of the thread, the first starting with its channel message, and `next_cursor` while more remain; pass it back as `cursor` for the next page. Otherwise it returns an oldest-first JSON array and ignores `cursor`. `limit` defaults to 20, at most 100. Each message has `ts`, `user`, `user_id`, `text`, `thread_ts` and `files` when available: `user` is the author's display name, real name, Slack username or ID, in that order, or `unknown` if there is no user; `user_id` is omitted without a user. `thread_ts` is omitted when absent; `files` is a list of `{ name, mimetype, size }` and is omitted when absent. No other Slack message fields are returned. A thread read starts with its parent message, which counts toward `limit`. Outside a `thread_hybrid` channel, including in a DM, it returns only the first `limit` thread entries with no cursor or indication of further replies. Without `thread_ts`, it returns the most recent page of history, oldest first, also without continuation information. |
| `download_attachment` | Download attachments from a Slack message in a channel (a configured non-off channel in strict mode; any channel ID in open mode) or, with `dm.enabled` `true`, a DM conversation (`D…`). Saves files to `STATE_DIR/inbox/`. Returns local file paths. Only files hosted by Slack are downloaded; external files are refused. |
| `set_channel_delivery` | Set one shared channel choice in `config.json.last-applied`. Required inputs: `channel` (public/private channel ID), `delivery` (`off`, `mentions`, `all` or `thread_hybrid`), nonempty caller-retained `attempt_id`, and `intent` (`assignment` or `retry`); no extra fields. New assignments require open mode and authenticated current eligible membership. An authorized current session of the same persona incarnation can read retained history in strict mode or dry run. It makes no Slack call. Its result names the persona's [saved and effective choice](channel-modes.md#delivery-values-in-both-modes); who may ask for one is in [Who can reach a persona in open mode](channel-modes.md#who-can-reach-a-persona-in-open-mode). |

Create and retain `attempt_id` before first submission, keeping it across response loss, reconnect and restart. Each deliberate assignment, including the same value, uses a fresh identifier and `intent: assignment`. A retry keeps the identifier, channel and value with `intent: retry`; a repeat under either intent reads the original outcome without assigning again.

A fresh write needs an active current persona session and verified public or private membership with explicit non-external-sharing evidence, rechecked at application. Current discovery before traffic can suffice; listed or heard channels, historical membership and dry-run placeholders cannot authorize it. Stale, foreign or replacement sessions cannot read another incarnation's history.

A successful durable application shares the [order of confirmed operator assignments](channel-modes.md#delivery-values-in-both-modes): the later success wins. It gets one assignment position and one `persona-channel-delivery-set` log line, without editing `config.json` or consuming pending operator intent. Its retained result separates the original saved/effective choice and restrictions from current facts, which may reflect a later choice or be unavailable; history never overwrites that later choice.

Pending, proven not-applied and unresolved outcomes differ, and an unknown retry cannot write or prove the state unchanged; see [tool outcomes and recovery](../skills/debug-slack-channel-bots/SKILL.md#persona-channel-delivery-set). On a host whose Claude Code permission settings don't allow the server's tools as a group (an allow rule such as `mcp__slack-channel-router`, rather than one rule per tool such as `mcp__slack-channel-router__reply`), the first `set_channel_delivery` call raises a permission prompt, in either mode (see [Permission Relay](#permission-relay)).

The following target rules apply to the five Slack tools. Only `reply` takes a user ID; the other four need a channel or DM conversation ID. When `dm.enabled` ([Persona fields](configuration.md#persona-fields)) is `false`, the persona has no DM target in either mode: no tool can post in, read or open a DM.

- **In strict mode,** a tool call with any other target, a channel the persona isn't configured into included, is refused with a tool error naming the persona and the target, and nothing is sent to Slack. Configured scope means a current non-off shared entry; off, removed and unresolved targets are refused before Slack.
- **In open mode,** a target that is neither a channel ID nor an allowed DM target is refused before any Slack call, with a tool error naming the persona and the target. Any other channel target goes to Slack, which decides: Slack's refusal, for example `not_in_channel` for a channel the persona's app is not in, reaches the persona as a tool error naming the persona, the channel and Slack's error code.

Known limits of the open-mode targets:

- For a tool call, CSCB makes no Slack call to learn whether a channel holds the persona's app, is externally shared or is a group DM. So in open mode it refuses no post, read, reaction or edit in an externally shared channel that the app belongs to, although open mode never delivers a message from such a channel.
- The same holds in a group DM the app belongs to, except that Slack refuses reads there: the app has no `mpim:history` scope.
- In open mode, `edit_message` on the persona's own earlier post in a channel its Slack app is not in, for example after the app was removed from the channel, is sent to Slack, and Slack accepts it.

---

## Interject

POST to `/interject` to store a message for a configured persona from localhost. The message is queued only for the named persona, including while it is down. Each request is an independent queued item, even with identical sender and text; requests are never merged or deduplicated. Only requests from `127.0.0.1` or `::1` are accepted — external callers are rejected with 403. The bot sees it as described in [How a persona receives messages](#how-a-persona-receives-messages); this input never arms a Slack reply reminder.

An injected message carries no Slack conversation; say in its text where to post any Slack reply. For recurring prompts, prefer the built-in [Scheduled Prompts](scheduled-prompts.md#scheduled-prompts-cscb_cron) to a host `cron` job calling this endpoint.

```sh
curl -X POST http://localhost:<port>/interject -H "Content-Type: application/json" -d '{"persona": "planner", "message": "Hello from a script", "sender": "my-cron-job"}'
```

Required fields: `persona` (the persona's name or key) and `message` (the text to inject); optional `sender` labels it and defaults to `interject`, and a bot can address itself with its `CSCB_PERSONA` environment variable. After durable storage it returns HTTP 200 with `{ "ok": true, "persona": "planner" }`, where `persona` is the target persona's name even when the request named it by key; this acknowledges storage, not delivery.

### Error conditions

| Status | Meaning |
|---|---|
| 400 | Invalid JSON, or a missing, empty or non-string `persona` or `message`. |
| 403 | Request did not originate from localhost. |
| 404 | No persona in the applied configuration has that name or key. |
| 405 | Must use POST method. |
| 413 | Request body exceeds 32KB. |
| 500 | The message could not be stored (`Message not stored`). |

---

## Permission Relay

When Claude Code requires tool approval, the permission relay surfaces an interactive Slack message with **Allow** and **Deny** buttons instead of blocking the TUI. It runs through agent-director: there are **no hook scripts to install**.

1. When a bot's Claude Code asks for a tool permission, agent-director holds the request, and CSCB picks it up within `agent_director_poll_interval_ms` (default 1000 ms).
2. CSCB posts the prompt as the persona that owns the bot, to its destination: its destination channel (its required `permission_prompts` in both modes), or, for a `"dm"` destination, a DM from the persona's app to its `dm.contact`. The server opens that DM if none exists yet, so a DM-only persona's first prompt is delivered too. Each persona follows its own setting.
3. The operator clicks Allow / Deny in Slack, in the channel or the DM; the buttons work the same in both. CSCB passes the decision through agent-director. It shows Allowed or Denied only after delivery is confirmed. When delivery is not yet confirmed, the message stays pending while CSCB polls for delivery or closure. When agent-director refuses the click because it has no open request it will answer, the buttons are replaced with "*Permission* — click not applied: agent-director refused it (no open request it will answer); watch this prompt for its verdict or a pane notice"; see the [permission recovery entry](../skills/debug-slack-channel-bots/SKILL.md#agent-director-permission-recovery).
4. A request whose relay falls back gets a notice without Slack buttons, directing a human to inspect and answer it or record its outside answer through agent-director. Follow the [permission recovery entry](../skills/debug-slack-channel-bots/SKILL.md#agent-director-permission-recovery); CSCB does neither automatically.
5. If a prompt closes for any reason other than a Slack click, the next check replaces the buttons with the verdict: "⏱ *Permission* — Timed out", "🪦 *Permission* — Session ended", "*Permission* — Allowed", "*Permission* — Denied by operator", or "*Permission* — Denied (closed)" when the reason is unknown.

The prompt names the tool and shows its input: Bash's command, Edit's or Write's file path, or for any other tool the input as JSON, up to 500 characters. An input too long for Slack's 3000-character limit on a message section is cut to fit and followed by `… (truncated, <shown> of <total> chars shown)`; the rest is not shown in Slack.

While a persona is not up (broken or retrying), its instance keeps running but its permission prompts are not posted and its already-posted prompts are left as they are. They appear, or get their verdict, on the first poll after the persona comes up.

When a destination stays selected after the persona leaves its channel is in [Permission prompts in both modes](channel-modes.md#permission-prompts-in-both-modes). Posted valid prompts remain answerable in their original conversation after off, destination changes or restart; stale or cross-persona responses are refused. Unavailable posts use the bounded [destination failure handling](../skills/debug-slack-channel-bots/SKILL.md#persona-destination-failed).

### Slack app prerequisites

Each persona's Slack app must have **interactivity enabled** with **Socket Mode** as the delivery method. This is included automatically for an app created from `slack-app-manifest.yml`. For an existing app, use the coding agent's [manifest export/update path](../skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app); the manual fallback is **Interactivity & Shortcuts** → toggle **Interactivity** on and enable **Socket Mode**. No Request URL is needed; Socket Mode delivers interaction payloads over the existing socket.

### AskUserQuestion

For fresh or reuse Claude launches, the agent-director template denies `AskUserQuestion` (`deny: ['AskUserQuestion']`). Bots respond to operator questions via the Slack `reply` MCP tool instead. There is no `ask-relay.sh` hook and no `/ask` HTTP endpoint.

Fresh or reuse Claude launches also save the exact `mcp__slack-channel-router__reply` allowance, the persona's own memory-read allowance and the `AskUserQuestion` denial in their launch arguments, which agent-director resume keeps. A conversation launched before an upgrade or configuration change keeps the arguments it saved then; resume does not retrofit them. Deny rules and managed restrictions still take priority, independently configured permission rules still apply, and other tool approvals follow the existing permission relay.

### Memory-directory reads

On fresh or reuse Claude launches, the shared templates pre-allow each persona to read the persistent-memory directories of every persona in the applied configuration without a prompt, subject to deny rules and managed restrictions. One `Read(//<config-dir>/projects/*/memory/**)` rule is derived per distinct Claude config directory across your personas (a persona's own `claude_config_dir`, the top-level `claude_config_dir`, or the `~/.claude` default). The rules follow the applied personas: when a confirmed change alters the set of config directories, the server rewrites them.

If that rewrite fails, `server.log` shows a `template refresh: … failed` line and the affected template keeps its previous rules until the directories change again or the server restarts. Fresh or reuse launches still save their own persona's memory-read allowance; reading another persona's memory notes in a newly added config directory may need permission, depending on independently configured rules, with deny rules and managed restrictions still taking priority. The rule is scoped to `projects/*/memory/**` only — never the config-dir root, which holds live credentials — so it never pre-authorizes credential reads.

---

## How a persona receives messages

CSCB delivers stored messages and [Reaction Notices](#reaction-notices) in a `<channel source="slack-channel-router" …>` tag. Each Slack message carries its sender’s ID, so use the persona’s own prompt file or the inherited file to say whose instructions to follow. Bots answer messages through `reply` and need not answer Reaction Notices.

The running Bot's Agent Delivery is **Typed** (`typed`), where CSCB types the tagged text into the terminal as a person would, or **Busy Send** (`busy_send`), which uses busy send to hold messages and hand them over when the Bot is ready. A covered Busy Send Bot can receive tagged messages inside agent-director hook output or a task notification; Claude Code may show this as a hook error, with a heading such as `[agent-director: message 1 of 2]`. When the contents are CSCB `<channel>` tags, the bot is told to handle them as ordinary messages. Typed is needed where Busy Send is refused, such as InferenceHub/Bedrock. See the [`agent_delivery` field reference](configuration.md#persona-fields); it is separate from each channel entry's `delivery`, which selects which messages reach the persona.

A confirmed change between the two values begins at the Bot's next Launch, when CSCB starts or resumes it through agent-director; the current Launch keeps its value until then. The last confirmed choice wins, including a change back before Launch, and the Bot keeps its Conversation. After `reload-applied`, `claude-slack-channel-bots clean_restart <bot>` applies a delivery-only change at once; see [reload timing](reload.md#when-next-launch-and-server-wide-changes-take-effect).

A message from Slack carries a `via` attribute that says how it reached the persona; an injected message (a scheduled prompt or an `/interject` message) carries no `via`. Its free-form `user` label, even one starting with `cscb-cron:`, cannot make it look like a Slack message. Which channels a persona serves, and at which delivery, depends on the channel mode (see [Channel modes](channel-modes.md#channel-modes)).

A received item is durably stored. For Typed, delivered means its complete text is confirmed in the bot's transcript; Busy Send uses each part's own agent-director hand-over result, and neither establishes whether the bot is idle or has replied. Delivery is at-least-once: an unconfirmed item may be offered again, so the bot may see it more than once.

Each persona queues Slack messages, Reaction Notices, `/interject` and scheduled prompts in arrival order. Typed Bots keep one item in flight until it is confirmed delivered. Busy Send Bots hand queued items to agent-director in order without waiting for earlier deliveries: a burst sent during a turn arrives together at the next main-agent tool boundary, or at turn end with `after_turn`, within agent-director's prompt-size limit ([timing and delays](configuration.md#persona-fields)).

Reaction Notice exclusion and withdrawal apply before submission; they cannot recall an item agent-director already holds. Local operator abandonment keeps the item's text and attempts a *Message not delivered* notice; any queued reaction stays, with no delivered reaction or reply reminder. If agent-director may still hold the item, including when its admission is unknown, the notice says CSCB stopped delivering it and it may still arrive, and CSCB will not retype it ([local abandonment limit](cli.md#claude-slack-channel-bots-abandon-message-persona-ts)).

There is no age cutoff or automatic expiry; a thread reply can be held first, and gets its queued reaction only once released:

- **A reply racing the persona's own post** waits while one of its posts is pending, either in that thread or as a new channel message that may have started it. It waits up to 3 seconds for the post's answer, and everything behind it waits too. It is released when a post lands in that thread or the 3 seconds pass, and withdrawn, never delivered, when every post landed elsewhere or failed.
- **A reply in a thread whose Thread Memory can't be read** waits while later items pass it, and is delivered only if the persona turns out to be in that thread. A racing reply waits this way instead of being withdrawn when its thread can't be read.

Each decision is saved before the affected reply moves on, and a failed save is retried. An unresolved Post Hold blocks every later item, and a restart releases it, including one whose decision wasn't saved yet. A Memory Hold lets later items pass and survives a restart until Thread Memory can be read (see [Thread Memory unreadable](../skills/debug-slack-channel-bots/SKILL.md#thread-memory-unreadable)).

Typed delivery and its terminal reconnect wait until agent-director reports the bot is `waiting`; a refused key operation leaves the item queued for a later try. In either mode, messages and Reaction Notices wait while MCP is disconnected, trigger the configured reconnect, and are delivered once connected again.

Ordinary Slack messages get the persona's queued reaction after durable storage, then its delivered reaction in place of it once the whole message is confirmed; each persona sets its own names or turns either one Off, and otherwise inherits the top-level defaults (`beehive` and `spinthinking` unless changed). The persona's first successful `reply` or `react` answering the message clears whichever is showing, so with the delivered reaction Off the queued one stays until then; with both Off, delivery, reply reminders, lost-message recovery and delivery notices work as usual. See [Acknowledgement reactions](server-settings.md#acknowledgement-reactions) for the settings, the custom-emoji prerequisite and tracking limits; Reaction Notices get neither reaction.

An ordinary message from Slack carries these tag attributes:

| Attribute | Value |
|---|---|
| `chat_id` | The channel ID, or the DM conversation ID (`D…`) for a direct message. |
| `channel_name` | Channel name without `#`; `dm` for a DM; channel ID if the name cannot be resolved. |
| `part` | `k/n` for part k of n when a long message is split. |
| `message_id`, `ts` | The message's Slack timestamp, for example `1789936743.069939`. |
| `user` | The author's Slack display name, falling back to real name, then Slack username, then user ID. For a post by a bot or integration without a user: the post's username, else its bot profile name, else its bot ID. |
| `user_id` | The author's Slack user ID. |
| `bot_id` | The author's bot ID, in place of `user_id`, for a post without a user. |
| `via` | How the message reached the persona (see the next table). |
| `thread_ts` | The thread's timestamp, for a thread reply. |
| `attachment_count`, `attachments` | The number of attached files and each file's name, type and size, when files are attached. |

A long `attachments` or `user` value can be cut short, ending in `…`; on a macOS host this happens sooner, and a long `channel_name` can be cut too. `chat_id` and `attachment_count` are always whole.

For every channel message and thread reply, both modes require current verified eligible membership and a trustworthy non-off choice; open also requires a public/private channel with explicit non-external-sharing evidence. Off suppresses mentions and broadcasts; unresolved facts withhold affected acknowledgement while independent recipients and accepted work can progress. Reasons below prefer a direct mention, then a broadcast, then, under effective `thread_hybrid`, a reply in a thread the persona is in, then effective `all`.

| Kind | How it reaches the persona | Tag attributes | `via` | Reminder |
|---|---|---|---|---|
| Direct message | A DM to the persona's own Slack app, when its `dm.enabled` is `true`, whatever the text mentions. With `dm.enabled` `false` the server drops it and logs one `persona-dm-dropped` line. A group DM is never delivered, even when listed. | Slack attributes; `chat_id` is the DM conversation ID | `dm` | Yes |
| Direct @mention | A message that @mentions the persona. In strict mode: in a channel listed in its `channels`, with any current non-off choice and verified eligible membership. In open mode: in a public or private channel its app is in that is not externally shared, with a non-off applied channel choice and current verified membership. | Slack attributes | `mention` | Yes |
| `@here` / `@channel` broadcast | A message using `@here` or `@channel` without a direct mention of this persona. In strict mode: in a channel listed in the persona's `channels`, with any current non-off choice and verified eligible membership. In open mode: in a public or private channel its app is in that is not externally shared, with a non-off applied channel choice and current verified membership; `@everyone` and user-group mentions are not broadcasts. | Slack attributes | `broadcast` | Yes |
| Reply in a thread the bot is in | Neither a direct mention nor a broadcast: a reply in a thread this persona is in, with effective `thread_hybrid` for it in the channel and current verified eligible membership. In open mode the channel must also be a public or private channel its app is in that is not externally shared. How a persona joins, stays in and forgets a thread is in [Threads in `thread_hybrid` channels](channel-modes.md#threads-in-thread_hybrid-channels). A thread's channel message never arrives this way. | Slack attributes | `thread` | Yes |
| Every message, shared channel | Neither a direct mention nor a broadcast, with effective `all` for this persona and another currently eligible persona in the same channel. Only another persona whose saved choice is `all` counts; departed, unverified or off ones do not, and a persona on `thread_hybrid` never does. | Slack attributes | `receive_all_shared` | Yes |
| Every message, this persona alone | Neither a direct mention nor a broadcast. In strict mode: in a channel listed in its `channels` with `delivery: all`, when no other persona is currently eligible and effectively all there. In open mode: in a public or private channel its app is in that is not externally shared, where its applied choice is `all`, when no other persona in the applied configuration has a choice of `all` for that channel after current membership and eligibility checks. | Slack attributes | `receive_all` | Yes |
| Scheduled prompt | A crontable line naming the persona fires, and the scheduler queues it for that persona only (see [Scheduled Prompts](scheduled-prompts.md#scheduled-prompts-cscb_cron)). | Only `user` = `cscb-cron:<prompt file name without its extension>` (`cscb-cron:standup` for `standup.md`) and `ts` = the fire time in seconds, with six decimals. No `chat_id`, `message_id` or `via`. | none | Never |
| `/interject` message | A localhost POST to `/interject` addressed by `persona` (see [Interject](#interject)); it reaches only that persona. | Only `user` = the request's `sender` (default `interject`) and `ts`, as for a scheduled prompt. No `chat_id`, `message_id` or `via`. | none | Never |
| Reaction Notice | An added or removed reaction on this persona's own reply-tool post; see [Reaction Notices](#reaction-notices). | Reactor and reacted-message attributes below; empty BODY | `reaction` | Never |

A "Yes" in the Reminder column means [Slack reply reminders](#slack-reply-reminders) are eligible for that delivery when enabled for the persona.

- **The first applicable `via` wins,** for ordinary Slack messages, in the order `dm`, `mention`, `broadcast`, `thread`, `receive_all_shared`, `receive_all`. A message that @mentions the persona in a channel it receives in full arrives as `mention`.
- **Every @mention stays in the text,** including quoted, repeated and mention-only messages. Original whitespace is kept when the message is stored. Terminal tag formatting converts CRLF/CR line endings to LF and tabs to four spaces, removes other control characters, replaces invalid Unicode surrogates and escapes tag look-alikes and characters the terminal would rewrite.
- **Every author counts.** Posts by people, bots, integrations and other personas all arrive by these rules. Each persona posts as its own Slack app, so another persona's post reaches it like anyone else's.
- **Anyone in the workspace can reach a persona,** in both modes: in strict mode in its listed channels, by each channel's `delivery`; in open mode in every channel its app is invited to that it serves, by its choice there; and in both modes by DM when its `dm.enabled` is `true`. There is no approval step. In open mode assignments change who that is (see [Who can reach a persona in open mode](channel-modes.md#who-can-reach-a-persona-in-open-mode)).
- **A persona never receives its own posts.**
- **Slack redeliveries add no second queue item, including across server restarts.** Each accepted Slack message keeps its key for at least 24 hours after intake; the paired channel @mention adds no second item.
- **In open mode, an @mention is delivered from its `message` event.** Of the two events Slack sends for a channel @mention, the `app_mention` event decides nothing and the `message` event carrying the same mention decides, so each @mention is delivered once, whichever event arrives first. An edit that adds a mention to an earlier message sends no new `message` event, so in open mode it is not delivered.

---

## Reaction Notices

A person's or another app's added or removed reaction on this persona's own `reply` text or file post brings a Reaction Notice in a conversation it serves: a channel, an enabled DM, or a thread in either. Channels at `mentions` or `thread_hybrid` receive these too; no mention is needed. A channel whose choice is `off`, or with no trustworthy choice or no current verified membership, is not served and brings none.

Added Reaction Notices also come from another persona served by this CSCB server deliberately using `react` on this persona's own `reply` post in a conversation it serves. Here `user` is the reacting persona's name and `user_id` is its bot user ID. These notices come through CSCB even when the receiving persona's app is not subscribed to reaction events; acknowledgement reactions from bots on a different CSCB server can also bring notices.

`reaction_notices` defaults to `true` for each persona in both channel modes (see [Persona fields](configuration.md#persona-fields)); a [confirmed change](reload.md#what-a-confirmation-applies) to `false` stops every new Reaction Notice to that persona, for added and removed reactions from anyone, other bots included. Already queued notices still arrive; turning it back on allows later reactions without replaying ignored ones. The persona's own `react` still counts as its reply with notices off: successful reactions clear its acknowledgement under the [tool rules](#tools), and any call suppresses its [reply reminder](#slack-reply-reminders).

The tag has `via="reaction"`, `reaction="added"` or `reaction="removed"`, `emoji` as the emoji name without colons, and an empty BODY; `user` and `user_id` identify the reactor (`bot_id` substitutes when there is no user). `chat_id`, `channel_name`, `message_id` (the reacted message's timestamp) and optional `thread_ts` identify the persona's reacted message; `ts` is when the reaction happened. Use the reactor's identity to decide whose answer it is: an emoji alone is not authorisation; notices can repeat, need no reply, get no acknowledgement reaction and create no reply reminder.

No notice comes from the persona's own reactions, reactions Slack reports from the bots of personas this server runs (their deliberate `react` notices come through CSCB as above), reactions on other authors' messages, CSCB's server notices or permission prompts, or unserved conversations, including a channel whose choice is `off` or whose membership is not verified. Group DMs bring no notice, even when listed, because the app's channel inventory never holds one (see **A reaction in a group DM brings no Reaction Notice** in [Troubleshooting](troubleshooting.md#troubleshooting)); open mode also excludes externally shared conversations, while strict-mode listed external channels qualify. For the lookup-failure exception, see **A Reaction Notice has no thread timestamp** in [Troubleshooting](troubleshooting.md#troubleshooting).

---

## Slack reply reminders

After CSCB delivers a Slack message, it watches the persona's agent-director row. When it observes `working` followed by `waiting` in the same running session, and the persona has made no `reply` or `react` tool call since that delivery, CSCB queues one reminder through normal message delivery:

```text
You received a Slack message and you haven't replied. If you meant to answer in Slack, do it now with the reply tool. If no reply is needed, just end your turn.
```

The persona can reply or end its turn. There is at most one reminder per delivered Slack message, including across server restarts. Both Claude and Codex personas are covered, regardless of `claude_config_dir`; no `jq` installation is needed.

Claude reminders require the `reply_tool_preallowed=1` agent-director label; conversations without it receive no new reminders. An existing label alone does not prove that the conversation's saved launch arguments include the reply allowance. Updating the template leaves existing conversations and their saved arguments unchanged; ordinary fresh or reuse launches obtain the current rule, and existing conversations continue receiving ordinary messages.

Only ordinary Slack message deliveries arm reminders. Reaction Notices, scheduled prompts, `/interject` messages and reminders themselves do not. A `reply` or `react` call by that persona suppresses the reminder even if posting fails or the call targets another conversation. Replies through another tool or service can therefore be followed by one harmless reminder.

Set `stop_hook_bootstrap` in `config.json`: at the top level for every persona, or on a persona to override that default. This compatibility setting defaults to `true`; `false` disables reminders for that persona. A confirmed [reload](reload.md#reload) applies the change immediately and keeps the running session. The setting applies independently to personas sharing a config directory. A reminder already queued before confirmation still follows normal delivery.

### Personas that answer without `reply` — opt them out

A persona that answers only with `edit_message` or another service can receive a reminder after each Slack delivery. Set `stop_hook_bootstrap: false` on that persona and confirm the change.

### When it stays silent

A reminder requires an observed `working` → `waiting` transition after delivery in the same session. A first observation of `waiting` alone is insufficient; CSCB does not infer a missed transition. A changed session, a finished or missing row, or persona teardown cancels pending reminder checks; they expire 24 hours after delivery. A reminder already queued follows normal delivery. For diagnosis, see [A persona isn't reminded to reply, or is reminded after opting out](../skills/debug-slack-channel-bots/SKILL.md#a-persona-isnt-reminded-to-reply-or-is-reminded-after-opting-out).
