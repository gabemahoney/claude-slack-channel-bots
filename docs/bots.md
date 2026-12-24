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

Pending, proven not-applied and unresolved outcomes differ, and an unknown retry cannot write or prove the state unchanged. See [tool outcomes and recovery](../skills/debug-slack-channel-bots/SKILL.md#persona-channel-delivery-set). The following target rules apply to the five Slack tools. Only `reply` takes a user ID; the other four need a channel or DM conversation ID. When `dm.enabled` ([Persona fields](configuration.md#persona-fields)) is `false`, the persona has no DM target in either mode: no tool can post in, read or open a DM.

In strict mode, channel targets need a current non-off shared entry. In open mode, any channel ID goes to Slack, which decides access. See [tool target errors](../skills/debug-slack-channel-bots/SKILL.md#symptom-a-slack-tool-refuses-its-target) for refusals and recovery.

- For a tool call, CSCB makes no Slack call to learn whether a channel holds the persona's app, is externally shared or is a group DM. So in open mode it refuses no post, read, reaction or edit in an externally shared channel that the app belongs to, although open mode never delivers a message from such a channel.
- The same holds in a group DM the app belongs to, except that Slack refuses reads there: the app has no `mpim:history` scope.
- In open mode, `edit_message` on the persona's own earlier post in a channel its Slack app is not in, for example after the app was removed from the channel, is sent to Slack, and Slack accepts it.

For Claude personas: On a host whose Claude Code permission settings don't allow the server's tools as a group (such as `mcp__slack-channel-router`), the first `set_channel_delivery` call raises a permission prompt, in either mode. See [Permission Relay](#permission-relay) and [Codex approval policy](#running-a-codex-persona).

---

## Interject

POST to `/interject` to store a message for a configured persona from localhost. The message is queued only for the named persona, including while it is down. Each request is an independent queued item, even with identical sender and text; requests are never merged or deduplicated. Only requests from `127.0.0.1` or `::1` are accepted. The bot sees it as described in [How a persona receives messages](#how-a-persona-receives-messages); this input never arms a Slack reply reminder.

An injected message carries no Slack conversation; say in its text where to post any Slack reply. For recurring prompts, prefer the built-in [Scheduled Prompts](scheduled-prompts.md#scheduled-prompts-cscb_cron) to a host `cron` job calling this endpoint.

```sh
curl -X POST http://localhost:<port>/interject -H "Content-Type: application/json" -d '{"persona": "planner", "message": "Hello from a script", "sender": "my-cron-job"}'
```

Required fields: `persona` (the persona's name or key) and `message` (the text to inject); optional `sender` labels it and defaults to `interject`. A bot can address itself with its `CSCB_PERSONA` environment variable.

After durable storage it returns HTTP 200 with `{ "ok": true, "persona": "planner" }`. This acknowledges storage, not delivery; `persona` is the target persona's name, even when the request named it by key.

For HTTP errors, see [/interject troubleshooting](../skills/debug-slack-channel-bots/SKILL.md#symptom-interject-returns-an-http-error).

---

## Permission Relay

When a persona's Agent requires tool approval, agent-director holds the request and CSCB picks it up within `agent_director_poll_interval_ms` (default 1000 ms). The Slack prompt has **Allow** and **Deny** buttons; there are **no hook scripts to install**.

1. CSCB posts as the owning persona to its required `permission_prompts` destination, in either mode: the selected channel or, for `"dm"`, its app's DM to `dm.contact`. It opens that DM if needed, including for a DM-only persona's first prompt.
2. Allow / Deny works in either destination and passes the decision through agent-director; Allowed or Denied appears only after delivery is confirmed. Until then the prompt stays pending while CSCB polls for delivery or closure. For a refused click, see [permission-click troubleshooting](../skills/debug-slack-channel-bots/SKILL.md#symptom-a-permission-click-shows-click-not-applied).
3. A request whose relay falls back gets a notice without Slack buttons, directing a human to inspect and answer it or record its outside answer through agent-director. Follow the [permission recovery entry](../skills/debug-slack-channel-bots/SKILL.md#agent-director-permission-recovery); CSCB does neither automatically.
4. If a prompt closes without a Slack click, the next check replaces the buttons with "⏱ *Permission* — Timed out", "🪦 *Permission* — Session ended", "*Permission* — Allowed", "*Permission* — Denied by operator", or "*Permission* — Denied (closed)" when the reason is unknown.

The prompt names the tool and shows its input: Bash's command, `apply_patch`'s `command` (the patch), `write_stdin`'s `chars` (terminal input), or Edit's or Write's file path. For any other tool, or when that field is missing or `null`, it shows the input as JSON, up to 500 characters. An input too long for Slack's 3000-character limit on a message section is cut to fit and followed by `… (truncated, <shown> of <total> chars shown)`; the rest is not shown in Slack.

Verdicts and notices keep that message copy's original request section when available, including its truncation or short request summary, and replace only the buttons or previous status. A request first seen after its relay falls back or a decision is recorded shows the request followed by the notice, without buttons.

While a persona is not up (broken or retrying), its instance keeps running but its permission prompts are not posted and its already-posted prompts are left as they are. They appear, or get their verdict, on the first poll after the persona comes up.

When a destination stays selected after the persona leaves its channel is in [Permission prompts in both modes](channel-modes.md#permission-prompts-in-both-modes). Posted valid prompts remain answerable in their original conversation after off, destination changes or restart; stale or cross-persona responses are refused. Unavailable posts use the bounded [destination failure handling](../skills/debug-slack-channel-bots/SKILL.md#persona-destination-failed).

### Slack app prerequisites

Each persona's Slack app must have **interactivity enabled** with **Socket Mode** as the delivery method. This is included automatically for an app created from `slack-app-manifest.yml`. For an existing app, use the coding agent's [manifest export/update path](../skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app); the manual fallback is **Interactivity & Shortcuts** → toggle **Interactivity** on and enable **Socket Mode**. No Request URL is needed; Socket Mode delivers interaction payloads over the existing socket.

### AskUserQuestion

Fresh or reuse Claude launches deny `AskUserQuestion` through the agent-director template (`deny: ['AskUserQuestion']`) and pre-allow `mcp__slack-channel-router__reply`, subject to deny rules and managed restrictions; other approvals use the relay. Resume retains saved permissions, so applying current template permissions to an earlier conversation requires a fresh one. Questions to people go through Slack `reply`, with no `ask-relay.sh` hook or `/ask` HTTP endpoint; Codex's question controls are [below](#running-a-codex-persona).

### Memory-directory reads

Each fresh or reuse Claude launch saves one `Read(//<config-dir>/projects/*/memory/**)` allowance for its own `claude_config_dir`, else the top-level one, else `~/.claude`, subject to deny rules and managed restrictions. Resume retains the rule, which never grants access to credentials at the directory root. Personas using that directory share its notes, while reads from another directory use the permission relay. A confirmed `claude_config_dir` change gives only that persona the new directory's rule at its next launch. See [memory-read permissions](../skills/debug-slack-channel-bots/SKILL.md#next-launch-and-server-wide-settings) for symlinks and the credential boundary.

---

## Running a Codex persona

Use the existing [prerequisites](../README.md#prerequisites) and select the persona's [Agent Folder with `codex_home`](configuration.md#next-launch-settings). In that folder's `config.toml`, the recommended policies are:

```toml
approval_policy = "on-request"
sandbox_mode = "workspace-write"
```

CSCB leaves approval and sandbox policy to that configuration. Fresh and reuse Codex launches preapprove `reply`, `react`, `edit_message`, `fetch_messages`, `download_attachment` and `set_channel_delivery`; CSCB still checks the persona's channel access. Claude's explicit launch grant covers only `reply`; prompt-free access to its other Slack tools depends on operator settings.

Codex resume retains saved permissions, so existing conversations need a fresh Conversation to receive the current grants. `approval_policy = "never"` suppresses approval prompts; tools without a grant can still be denied. Questions go through Slack `reply`; see [Codex setup and question controls](../skills/debug-slack-channel-bots/SKILL.md#codex-executable-and-sign-in).

### Instruction edits and resume

Codex reads `AGENTS.md` itself, including the instruction file in its Agent Folder; CSCB does not pass, copy, generate or edit any Agent Instruction File. An `AGENTS.md` edit reaches Codex on cold resume. A CSCB Instructions edit reaches it only in its [next fresh Conversation](../skills/debug-slack-channel-bots/SKILL.md#the-personas-own-file), because resume replays the stored `developer_instructions`, including any [oversize fallback](../skills/debug-slack-channel-bots/SKILL.md#a-personas-prompt-file-cant-be-read-at-launch). Reconnecting to an already running session is not a cold resume, and `fresh_system_prompt` applies only to Claude.

---

## How a persona receives messages

CSCB stores accepted messages and Reaction Notices, then delivers their text in a `<channel source="slack-channel-router" …>` tag. Every Slack message carries its sender’s ID; use the Operator Prompt File (`append_system_prompt_file`, the server-wide one or a persona's own) to say whose instructions to follow. You can also put these instructions in the persona's Agent Instruction File (`CLAUDE.md` for Claude, `AGENTS.md` for Codex). The bot answers messages and asks people questions through `reply`, never at its terminal; [Reaction Notices](#reaction-notices) need no reply.

A Claude Bot's configured Agent Delivery is **Typed** (`typed`), where CSCB types the tagged text into the terminal as a person would, or **Busy Send** (`busy_send`), which uses busy send to hold messages and hand them over when the Bot is ready. A covered Busy Send Bot can receive tagged messages inside agent-director hook output or a task notification; Claude Code may show this as a hook error, with a heading such as `[agent-director: message 1 of 2]`. When the contents are CSCB `<channel>` tags, the bot is told to handle them as ordinary messages. Typed is needed where Busy Send is refused, such as InferenceHub/Bedrock. See the [`agent_delivery` field reference](configuration.md#persona-fields); it is separate from each channel entry's `delivery`, which selects which messages reach the persona.

Codex uses Typed and omits the Claude delivery settings. A confirmed Claude change between the two values begins at the Bot's next Launch, when CSCB starts or resumes it through agent-director; the current Launch keeps its value until then. The last confirmed choice wins, including a change back before Launch, and the Bot keeps its Conversation. After `reload-applied`, `claude-slack-channel-bots clean_restart <bot>` applies a delivery-only change at once; see [reload timing](reload.md#when-next-launch-and-server-wide-changes-take-effect).

A message from Slack carries a `via` attribute that says how it reached the persona; an injected message (a scheduled prompt or an `/interject` message) carries no `via`. Its free-form `user` label, even one starting with `cscb-cron:`, cannot make it look like a Slack message. Which channels a persona serves, and at which delivery, depends on the channel mode (see [Channel modes](channel-modes.md#channel-modes)).

A received item is durably stored. For Typed, delivered means its complete text is confirmed in the bot's transcript; Busy Send uses each part's own agent-director hand-over result. Neither establishes whether the bot is idle or has replied. Delivery is at-least-once: an unconfirmed item may be offered again, so the bot may see it more than once.

Each persona queues Slack messages, Reaction Notices, `/interject` and scheduled prompts in arrival order. Typed Bots keep one item in flight until it is confirmed delivered. Busy Send Bots hand queued items to agent-director in order without waiting for earlier deliveries: a burst sent during a turn arrives together at the next main-agent tool boundary, or at turn end with `after_turn`, within agent-director's prompt-size limit. See [timing and delays](configuration.md#persona-fields).

Reaction Notice exclusion and withdrawal apply only before submission. Local abandonment stops CSCB’s delivery attempts, but an item agent-director may hold can still arrive; see [abandonment limits](cli.md#claude-slack-channel-bots-abandon-message-persona-ts) and [Message not delivered](../skills/debug-slack-channel-bots/SKILL.md#message-not-delivered).

Queued work has no age cutoff or automatic expiry. Thread replies can wait for the persona's pending post (a Post Hold, blocking later items for up to 3 seconds) or unreadable Thread Memory (a Memory Hold, letting later items pass). Each decision is saved before release; Post Holds release on restart, while Memory Holds survive until Thread Memory can be read; see [hold resolution and recovery](../skills/debug-slack-channel-bots/SKILL.md#thread-memory-unreadable).

Delivery keeps agent-director's `waiting`, permission and other safety guards; a refused key operation leaves the item queued for retry. A session running on Codex recovers its MCP session on its next MCP call after a stale-session refusal. CSCB continues eligible queued delivery without waiting for that connection, typing a reconnect or restarting solely for MCP; see [Codex MCP recovery and connection notices](../skills/debug-slack-channel-bots/SKILL.md#codex-mcp-recovery).

For a running Claude session, messages and Reaction Notices wait while MCP is disconnected and are delivered once connected. Typed delivery and terminal reconnect require agent-director’s `waiting` state. The running Agent controls this behavior, including after an unlaunched configuration switch or server restart.

Ordinary Slack messages get two feedback stages: queued after durable storage (`beehive` by default), then delivered after the whole message is confirmed (`spinthinking` by default). CSCB removes queued before adding delivered; the first successful correlated reply or reaction clears the actual stage. The names are per persona: its own `queued_ack_reaction` and `ack_reaction`, else the server-wide ones; `false` on a persona entry turns that stage off for that persona; see [Acknowledgement reactions](server-settings.md#acknowledgement-reactions) for the custom-emoji prerequisite and tracking limits. Reaction Notices get neither stage.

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

There is at most one reminder per delivered Slack message, including across server restarts. Both Claude and Codex personas are covered, regardless of `claude_config_dir`; no `jq` installation is needed.

Claude reminders require the `reply_tool_preallowed=1` agent-director label; conversations without it receive no new reminders. An existing label alone does not prove that the conversation's saved launch arguments include the reply allowance. Existing conversations and their saved arguments stay unchanged; each fresh or reuse launch passes the current rule in its own arguments, and existing conversations continue receiving ordinary messages. Only ordinary Slack message deliveries arm reminders; Reaction Notices, scheduled prompts, `/interject` messages and reminders themselves do not. A `reply` or `react` call by that persona suppresses the reminder even if posting fails or the call targets another conversation.

### Personas that answer without `reply` — opt them out

A persona that answers only with `edit_message` or another service can receive a reminder after each Slack delivery. Set `stop_hook_bootstrap: false` in `config.json` on that persona, or at the top level for every persona without its own override; this compatibility setting defaults to `true`. A confirmed [reload](reload.md#reload) applies it immediately, independently even for personas sharing a config directory, and keeps the running session; [reminder diagnosis](../skills/debug-slack-channel-bots/SKILL.md#a-persona-isnt-reminded-to-reply-or-is-reminded-after-opting-out) explains reminders already queued before opting out.