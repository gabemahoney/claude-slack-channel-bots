# Configuration

The persona reference for `config.json`: every persona field, credentials files and the load-time rules. The server-wide settings, environment variables and `slack-mcp.json` are in [Server settings](server-settings.md); the two channel modes in [Channel modes](channel-modes.md). To change the configuration of a running server, see [Reload](reload.md).

## Personas (config.json)

`config.json` lives in `~/.config/claude-slack-channel-bots/` by default, or `$XDG_CONFIG_HOME/claude-slack-channel-bots/` for an absolute `XDG_CONFIG_HOME`; `SLACK_STATE_DIR` overrides the directory. The server needs this file and its named credentials files.

Each bot is a **persona**: one Slack app, one agent conversation with its own working directory, and the channels it serves. In both modes, listening follows the shared applied channel choices (see [Channel modes](channel-modes.md#channel-modes), and [Tools](bots.md#tools) for what its tools may target). Let the coding agent create one Slack app per persona from `slack-app-manifest.yml` with an app configuration token; the [setup wizard](../skills/setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install) also offers manual creation. That app gives the persona its own name and avatar in Slack.

The top level requires `personas` alongside the [server-wide settings](server-settings.md#server-wide-settings); unknown keys at any level are rejected (see [Load-time rules](#load-time-rules)). Postinstall's `{"personas": []}` skeleton is valid and connects no persona.

The first start applies the file; later starts run the recorded copy. Edits need confirmation; restarting alone doesn't apply them (see [Reload](reload.md#reload) and [What a confirmation applies](reload.md#what-a-confirmation-applies)).

Each persona requires its own `agent`, with no top-level form, inheritance or default. Supported values are exact `"claude"` and `"codex"` (case-sensitive), in strict and open mode and in the recorded configuration. A missing or unsupported value refuses that persona alone: it remains configured, other personas run, and an otherwise valid all-refused file starts with none up. See [the refusal and its fix](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused); upgrading an existing setup is in [Upgrading to agent selection](migration.md#upgrading-to-agent-selection).

**Busy Send** holds messages and hands them over when the Bot is ready; **Typed** types them in as a person would and is needed where Busy Send is refused, such as the InferenceHub/Bedrock endpoint. Agent Delivery is separate from a channel's `delivery`, which chooses which messages reach the persona.

### Example

A complete `config.json` in strict mode (`channel_mode` absent, the default), with three personas. Replace the channel IDs, user IDs and paths with your own.

- `planner` receives every message in its home channel `C0123456789` and in the shared channel `C0555555555`. Its permission prompts and ordinary notices go to its home channel. It takes no DMs.
- `reviewer` receives only its @mentions and `@here` / `@channel` broadcasts in the shared channel. Its other channels show the `off` and `thread_hybrid` choices. It takes DMs, and its prompts and ordinary notices go by DM to its contact `U0123456789`. It has its own Claude config directory, model and effort level, and its own system prompt file in place of the server-wide one. It turns [Slack reply reminders](bots.md#slack-reply-reminders) and [Reaction Notices](bots.md#reaction-notices) off, marks queued messages with `eyes` and turns its delivered reaction off.
- `helpdesk` runs on Codex with its own Agent Folder. It is DM-only: it is in no channel and is reached only by DM. Its prompts and ordinary notices go by DM to its contact `U0987654321`.

`planner` and `helpdesk` inherit the top-level prompt and reaction settings; only `planner` inherits `claude_config_dir`. Codex never inherits a Claude folder. A persona's own reaction replaces the default, or turns it off with `false`. **Custom emoji must exist in the Slack workspace before configuration**; `spinthinking` is custom. See [Acknowledgement reactions](server-settings.md#acknowledgement-reactions).

```json
{ "personas": [
    {
      "name": "planner", "agent": "claude", "credentials_file": "~/.config/claude-slack-channel-bots/planner-credentials.json",
      "working_directory": "~/projects/alpha", "agent_delivery": "typed",
      "channels": [{ "id": "C0123456789", "delivery": "all" }, { "id": "C0555555555", "delivery": "all" }], "permission_prompts": "C0123456789"
    },
    {
      "name": "reviewer", "agent": "claude", "credentials_file": "~/.config/claude-slack-channel-bots/reviewer-credentials.json",
      "working_directory": "~/projects/beta", "agent_delivery": "busy_send", "busy_send_timing": "next_step",
      "channels": [{ "id": "C0555555555", "delivery": "mentions" }, { "id": "C0666666666", "delivery": "off" }, { "id": "C0777777777", "delivery": "thread_hybrid" }],
      "dm": { "enabled": true, "contact": "U0123456789" }, "permission_prompts": "dm",
      "claude_config_dir": "~/.claude-reviewer",
      "model": "opus", "effort": "high",
      "reaction_notices": false, "stop_hook_bootstrap": false,
      "queued_ack_reaction": "eyes", "ack_reaction": false,
      "append_system_prompt_file": "~/.config/claude-slack-channel-bots/reviewer-prompt.md", "system_prompt_mode": "append"
    },
    {
      "name": "helpdesk", "agent": "codex", "credentials_file": "~/.config/claude-slack-channel-bots/helpdesk-credentials.json",
      "working_directory": "~/projects/helpdesk", "codex_home": "~/.codex-helpdesk",
      "dm": { "enabled": true, "contact": "U0987654321" }, "permission_prompts": "dm"
    }
  ],
  "port": 3100, "session_restart_delay": 60,
  "claude_config_dir": "~/.claude-bots", "append_system_prompt_file": "~/.config/claude-slack-channel-bots/system-prompt.md",
  "queued_ack_reaction": "beehive", "ack_reaction": "spinthinking",
  "reply_chunk_limit": 3000, "reply_chunk_mode": "newline"
}
```

### Persona fields

| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | string | yes | — | Any non-empty string; no format rule. See [Persona name and key](#persona-name-and-key). |
| `agent` | string | yes | none | Required, persona-only; exact `"claude"` or `"codex"`. No inheritance or default. See [Personas](#personas-configjson). |
| `credentials_file` | path | yes | — | Path to the persona's [credentials file](#credentials-files). |
| `working_directory` | path | yes | — | Working directory of the persona's Agent. It must exist before the persona can come up. |
| `channels` | array | fresh submission: yes unless `dm.enabled` is `true` | empty | Shared channel choices in both modes, a list of [channel entries](#channel-entries). See [Delivery values](#delivery-values). |
| `dm.enabled` | boolean | no | `false` | The persona's DMs switch. See [Direct messages](#direct-messages-dmenabled). |
| `dm.contact` | string | when `permission_prompts` is `"dm"` | — | A Slack user ID such as `U0123456789`: the person a `"dm"` destination addresses. In Slack, open the person’s profile, then **⋮** → **Copy member ID**. |
| `permission_prompts` | string | yes | — | Required in both modes: the persona’s **destination**, where its permission prompts and ordinary server notices are posted. For a fresh submission, one of its listed channel IDs, including `off`, or `"dm"`. See [Permission prompts](#permission-prompts). |
| `claude_config_dir` | path | no | top-level `claude_config_dir`, else `<home>/.claude` | Claude-only Agent Folder. See [Next-launch settings](#next-launch-settings). |
| `codex_home` | path | no | `<home>/.codex` | Codex-only Agent Folder; persona-only, with no inheritance. See [Next-launch settings](#next-launch-settings). |
| `stop_hook_bootstrap` | boolean | no | top-level `stop_hook_bootstrap` | Slack reply reminder switch for this persona. Confirmed changes apply immediately; see [Slack reply reminders](bots.md#slack-reply-reminders). |
| `model` | string | no | none (the Agent chooses) | Persona-only model name, used exactly as written. See [Next-launch settings](#next-launch-settings). |
| `effort` | string | no | none (the Agent chooses) | Persona-only effort level from the selected Agent's list in [Next-launch settings](#next-launch-settings). |
| `reaction_notices` | boolean | no | `true` | Reaction Notice switch for this persona in both modes. Persona-only, with no top-level inheritance. See [Reaction Notices](bots.md#reaction-notices). |
| `append_system_prompt_file` | string | no | top-level file, if any | The persona’s own operator prompt file. Omit to inherit the file independently of the mode. At either level, this setting accepts any string, expands `~` using the server user’s home and resolves relative paths against the server’s working directory to give an absolute path. |
| `system_prompt_mode` | string | no | top-level mode (`"append"` by default) | `"append"` includes the operator file when readable. `"none"` ignores it and keeps the tag description. Omit to inherit the mode independently of the file. |
| `queued_ack_reaction` | nonempty string or `false` | no | top-level `queued_ack_reaction` (`"beehive"`) | Own queued acknowledgement emoji name or JSON `false` (Off); omission independently inherits the matching default. See [Next-launch settings](#next-launch-settings). |
| `ack_reaction` | nonempty string or `false` | no | top-level `ack_reaction` (`"spinthinking"`) | Own delivered acknowledgement emoji name or JSON `false` (Off); omission independently inherits the matching default. See [Next-launch settings](#next-launch-settings). |
| `agent_delivery` | string | Claude only | none | Every Claude persona needs `"typed"` or `"busy_send"`, case-sensitive, with no default, inheritance or top-level form. Missing/invalid delivery refuses only that Claude persona; Codex omits it and timing. Selecting Typed or removing this declaration also removes timing in the same edit; see below and [upgrade preparation](migration.md#upgrading-to-per-bot-agent-delivery). |
| `busy_send_timing` | string | no (Claude only) | `"next_step"` | Only with `agent_delivery: "busy_send"`: `"next_step"` or `"after_turn"`, case-sensitive, per persona only, with no inheritance. Remove alongside a Typed switch or delivery removal; see below. |

With `"busy_send_timing": "next_step"` (the default), a Busy Send bot receives messages sent during a turn together at its next main-agent tool boundary, while the turn continues. `"after_turn"` delivers them together after the turn ends. A burst larger than agent-director's prompt-size limit spreads over following boundaries. Neither choice interrupts the turn or answers a permission prompt; an earlier held message or open dialog can delay delivery.

For a Busy Send bot, change only `config.json`: selecting Typed or removing `agent_delivery` also removes `busy_send_timing` in the same edit before preview/confirmation. Once the whole file is valid, missing delivery refuses only that Bot. Valid delivery/timing changes apply at the next Launch (fresh start or resume), keeping its Conversation; see [reload effects](reload.md#what-a-confirmation-applies).

Paths must be absolute, `~` or start with `~/`, except `append_system_prompt_file`. Structured configured-path fields in Slack notices, logs and previews show the full path, with `~` expanded and safe quoting and escaping, even when token-shaped. Actual credentials and untrusted failure text remain redacted, including a configured path quoted inside that text.

### Channel entries

Channel entries supply shared choices in both modes (see [What each mode serves](channel-modes.md#what-each-mode-serves)). Each entry of `channels` is an object with two required fields:

| Field | Description |
|---|---|
| `id` | A Slack channel ID: `C` or `G` followed by capital letters and digits, such as `C0123456789`. Not a channel name. In Slack, click the channel name; the ID is at the bottom of the **About** tab. |
| `delivery` | `"off"`, `"mentions"`, `"all"` or `"thread_hybrid"`, explicitly required. See [Delivery values](#delivery-values). |

### Persona name and key

The `name` identifies the persona in `config.json`, logs and targets, independently of its Slack app's display name; any non-empty name is accepted. Logs, previews and Slack notices show the name JSON-quoted, with its key beside it, as `"planner" (key=planner)`. Inside a quoted error message (`message="…"`), token-like text is redacted, so a token-like name is redacted there too.

A name of 1–40 characters, all lower-case letters, digits and `_`, is its own key. For any other name, the key is derived: lower-case it, replace each run outside `a-z`, `0-9` and `_` with one `_`, trim leading/trailing `_` and cut to 40 characters, then append `_` and an 8-character hash of the name. An empty result gets the hash alone. `"Help Desk"`, for example, has the key `help_desk_95a3a6f5`. Each persona's `persona-start` line in `server.log` shows its key.

The key identifies the persona's agent-director instance (`cscb_<key>`), its tmux session (`slack_bot_<key>`) and its Agent's `CSCB_PERSONA` environment variable. [`/interject`](bots.md#interject) and the [crontable](scheduled-prompts.md#scheduled-prompts-cscb_cron) accept the persona's name or its key.

**No persona's key may start with another persona's key.** The server rejects such a pair when it checks the configuration (see [Load-time rules](#load-time-rules)), with an error that names both personas and suggests a new name. tmux matches a session target by prefix unless it is written with `=`, so a human's tmux command without `=` for one persona (for example `tmux attach -t slack_bot_dev`) could reach another persona's session. With personas `dev` and `dev_2`, that command could reach `slack_bot_dev_2`.

Give the shorter name a suffix, such as `dev_main` beside `dev_2`, or `team_main` beside `team_admin`, or rename either so that neither key starts with the other. Keys that only share a start, such as `dev_a` and `dev_b`, are fine. A name that isn't its own key counts by its key: `"Dev Bot"` (key `dev_bot_…`) can't sit beside `dev` either. Renaming a persona changes its key, so the old persona is removed and a new one added (see [What a confirmation applies](reload.md#what-a-confirmation-applies)).

### Credentials files

The wizard's setup-only app configuration token and refresh token live in `~/.config/claude-slack-channel-bots/slack_config_token` and `~/.config/claude-slack-channel-bots/slack_config_refresh_token` by default, written by its [no-echo terminal command](../skills/setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install), mode 600. CSCB's server never reads these two files. No token of any kind goes into `config.json`, a ticket or a chat.

Each persona's Slack tokens live in its own credentials file, and `config.json` names that file only by path. The file must exist with its tokens before that persona can come up. It is a JSON object with exactly two keys:

```json
{
  "bot_token": "<bot token, starts with xoxb->",
  "app_token": "<app-level token, starts with xapp->"
}
```

`bot_token` is the app's bot token (`xoxb-…`), shown under OAuth & Permissions once you install the app to the workspace. `app_token` is an app-level token (`xapp-…`) with the `connections:write` scope, generated under Basic Information → App-Level Tokens.

- Two personas can't share a credentials file.
- The server never writes or copies the file and doesn't check its mode. Keep it private: `chmod 600`.
- The file's content is checked when the persona comes up, not when `config.json` is checked. A missing or malformed file keeps only that persona down (see [Troubleshooting](troubleshooting.md#troubleshooting)).
- On a running server, a change to the file waits for confirmation like a `config.json` edit (see [Reload](reload.md#reload)).

Write it in your own terminal with `claude-slack-channel-bots credentials <persona>` after declaring the persona in `config.json`. This [credentials command](../skills/setup-slack-channel-bots/SKILL.md#credentials-command) in the `setup-slack-channel-bots` wizard validates both tokens with Slack and writes mode 0600 only when both pass; see [the CLI reference](cli.md#claude-slack-channel-bots-credentials) for piped input and its line order.

To rotate a persona's tokens, run the credentials command for it again (see the wizard's [Rotate a persona's tokens](../skills/setup-slack-channel-bots/SKILL.md#rotate-a-personas-tokens)), then confirm the pending change (see [Confirming a change](reload.md#confirming-a-change)). Only that persona reconnects, and no restart is needed.

The shipped `slack-app-manifest.yml` grants the `lists:read` and `lists:write` bot scopes for Slack Lists the app can access; CSCB itself makes no Lists call. An app created from an earlier manifest must have both scopes added and be re-installed; until then, calls fail with `missing_scope`.

The `canvases:read` and `canvases:write` bot scopes let a persona read and maintain status canvases; CSCB itself makes no canvas call. An existing app must have missing scopes added and be re-installed; until then, calls needing them fail with `missing_scope`.

The `reactions:read` bot scope lets a persona read the owner's reaction answers with `reactions.get`. An app created from an earlier manifest must have this scope added and be re-installed; until then, `reactions.get` fails with `missing_scope`. For the reaction events, `mpim:read` and reinstall required by an existing app, follow [Migration](migration.md#migration).

### Delivery values

Each channel entry's `delivery` selects `off`, `mentions`, `all` or `thread_hybrid` in both modes; [Delivery values in both modes](channel-modes.md#delivery-values-in-both-modes) explains their meanings, join defaults and saved versus effective choices. See [Threads in `thread_hybrid` channels](channel-modes.md#threads-in-thread_hybrid-channels) for thread participation.

Any number of personas may list the same channel, each with its own `delivery`; one persona can't list it twice. Invite each app to its channels. [How a persona receives messages](bots.md#how-a-persona-receives-messages) describes delivery.

### Direct messages (`dm.enabled`)

`dm.enabled` is each persona's DMs switch. It is off (`false`) by default.

- **On:** anyone in the workspace can DM the persona's own Slack app, and that persona alone receives the DM and answers in it. The persona can also start a DM with a workspace user by passing the user's ID to `reply`, and posts there as itself.
- **Off:** DMs to the persona's app are not delivered; the server logs one `persona-dm-dropped` line naming the persona and `dm.enabled`. The persona cannot open or read a DM, and only corrections to previously posted messages may post there. Permission prompts can still be updated, and [storage-warning recovery](../skills/debug-slack-channel-bots/SKILL.md#message-saved-after-retry) can edit its warning and post one fallback correction in the original DM.
- **Group DMs** (DMs with more than one person) are never delivered to any persona, whatever `dm.enabled` says, even when listed.

`dm.contact` is the person who receives the persona’s prompts and ordinary notices when its required `permission_prompts` destination is `"dm"`, in both modes. In either mode a `"dm"` destination needs `dm.enabled: true` and a `dm.contact`. `dm.contact` gates nothing else: it doesn't limit who can DM the persona.

Starting a DM with a user (a `reply` to a user ID, or a persona whose destination is `"dm"`) needs the `im:write` bot scope, which the shipped `slack-app-manifest.yml` grants. A `"dm"` destination always opens its DM through Slack before it first posts there, even when the DM already exists. For an app created from an earlier manifest, a `"dm"` persona's prompts and ordinary notices are not posted, and a `reply` to a user ID fails with `missing_scope`, until the scope is added and the app is re-installed. Receiving DMs and replying in an existing DM (a `D…` ID) work without the scope; the `debug-slack-channel-bots` skill (see [Troubleshooting](troubleshooting.md#troubleshooting)) has the steps under "A persona can't open a DM".

### Permission prompts

`permission_prompts` is required in both modes. It is the persona's destination: its permission prompts and its ordinary server notices, such as *Message not saved* notices and restart-limit warnings, are posted there as the persona. [Permission prompts in both modes](channel-modes.md#permission-prompts-in-both-modes) says when a destination stays selected after the persona leaves its channel. See [server settings](server-settings.md#server-wide-settings) for the box-admin notice exceptions.

- **A channel ID:** a fresh destination must be in the persona's own `channels`, including `off`. Everyone in that channel sees the prompts and ordinary notices.
- **`"dm"`:** a DM from the persona's app to its `dm.contact`. It needs `dm.enabled: true` and a `dm.contact`.

Choose with [delivery values](#delivery-values) in mind: if two personas each receive every message in the other’s destination and storing fails, notices stop after one *Message not saved* each per episode, with further failures counted in `server.log`. [Permission Relay](bots.md#permission-relay) covers responses; [Troubleshooting](troubleshooting.md#troubleshooting) covers failed posts.

### Next-launch settings

For Claude, confirmed `append_system_prompt_file` and `system_prompt_mode` changes, own or inherited, apply at the next launch, subject to resume exceptions. With `fresh_system_prompt` true, a Claude conversation started by an earlier release gets top-level changes at its next launch and own changes at its next fresh conversation. With `fresh_system_prompt` false, Claude waits for a fresh conversation. Codex always needs a fresh conversation for changed instructions. See [launch and covered recovery timing](reload.md#when-next-launch-and-server-wide-changes-take-effect).

**Agent Folder.** Claude selects its own `claude_config_dir`, else the top-level setting, else `<home>/.claude`. Codex selects its own `codex_home`, else `<home>/.codex`, with no top-level form or inheritance; `home` is the launch home. CSCB explicitly sets `CODEX_HOME` to the selected folder's strict real path even for the default, matching the folder it labels and checks; inherited `CODEX_HOME` cannot redirect it. CSCB neither creates nor authenticates an account folder. For path failures, see [Agent Folder recovery](../skills/debug-slack-channel-bots/SKILL.md#persona-config-dir-unresolvable).

A confirmed Agent Folder change starts a fresh conversation on the same instance at the next launch, keeping the old conversation in its original folder. Real-path aliases select the same folder; see [Reload](reload.md#when-next-launch-and-server-wide-changes-take-effect).

For Claude sign-in, use the selected Agent Folder with [the setup login command](../skills/setup-slack-channel-bots/SKILL.md#59-optional-next-launch-settings).

When neither the persona nor the top level sets one, new launches use Claude's own defaults: `~/.claude` for its directory and `~/.claude.json` for its global configuration. CSCB removes `CLAUDE_CONFIG_DIR` from its own environment, regardless of which shell starts the server.

Two limits remain: a tmux server whose global environment already holds the variable can still pass it to the persona, and existing agent-director rows that saved an inherited value replay it on resume. CSCB does not clear those globals or rewrite saved rows.

**`model`** and **`effort`** are persona-only, without inheritance; unset keys leave the Agent's own choice. Both Agents require a model to contain no Unicode `Cc` control characters and to be nonempty after trimming for validation, but preserve and pass it exactly as written. Aliases are not an exhaustive catalog: unknown names load and may fail at the Agent's first request; see [model recovery](../skills/debug-slack-channel-bots/SKILL.md#symptom-a-persona-seems-silent-after-its-model-was-set-or-changed).

| Agent | Accepted `effort` values (lower-case) |
|---|---|
| Claude | `low`, `medium`, `high`, `xhigh`, `max` |
| Codex | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent` |

After a confirmed model or effort change, the next launch starts a new conversation on the same instance unless the values match those the conversation started with. Each resume keeps its original values; nothing is deleted.

Confirmed `append_system_prompt_file` or `system_prompt_mode` changes, own or inherited, take effect for Claude at its next launch with the instance kept, subject to the resume exceptions and earlier-release shared-file limit in [prompt timing](reload.md#when-next-launch-and-server-wide-changes-take-effect). Codex receives changed instructions only at its next fresh Conversation because resume retains its stored instructions; use the [fresh-Conversation procedure](../skills/debug-slack-channel-bots/SKILL.md#the-personas-own-file). `queued_ack_reaction` and `ack_reaction` apply at the next launch or the next server start, whichever comes first; an own value wins, including reaction `false` (see [Reading the preview](reload.md#reading-the-preview)).

### Load-time rules

Except for a missing or unsupported `agent`, or missing/invalid Claude `agent_delivery`, which refuses only its persona, the server reports the first violation before applying `config.json`: names and keys must be unique with no key prefixes, working directories and credentials files cannot be shared, and fields must meet their type/value rules (see [Persona name and key](#persona-name-and-key)). Both modes validate `channels` and `permission_prompts`; `channel_mode` accepts only `strict` or `open`. Entries without a supported Agent skip Agent-only applicability, delivery/timing and model/effort checks; a known Agent rejects another Agent’s keys and retains those checks, but explicit paths and every other applicable rule still run, including collisions; a violation rejects the whole file.

A configuration still holding a removed key is rejected with an error naming its replacement (see [Removed configuration keys](../skills/debug-slack-channel-bots/SKILL.md#removed-configuration-keys)). A whole-file violation on a fresh install stops startup and a running edit produces an `INVALID` preview; the debug skill lists [every load-time rule](../skills/debug-slack-channel-bots/SKILL.md#the-load-time-rules) and [rejection with its fix](../skills/debug-slack-channel-bots/SKILL.md#configuration-rejections).