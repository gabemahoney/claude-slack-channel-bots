# Configuration

The persona reference for `config.json`: every persona field, credentials files and the load-time rules. The server-wide settings, environment variables and `slack-mcp.json` are in [Server settings](server-settings.md); the two channel modes in [Channel modes](channel-modes.md). To change the configuration of a running server, see [Reload](reload.md).

## Personas (config.json)

`config.json` is read from `~/.config/claude-slack-channel-bots/config.json` by default (`$XDG_CONFIG_HOME/claude-slack-channel-bots/config.json` when `XDG_CONFIG_HOME` is an absolute path). Override the directory with `SLACK_STATE_DIR`. The server needs only this file and the credentials files it names.

Each bot is a **persona**: one Slack app, one Claude instance with its own working directory, and the channels it serves. In both modes, listening follows the shared applied channel choices (see [Channel modes](channel-modes.md#channel-modes), and [Tools](bots.md#tools) for what its tools may target). Create one app per persona, with its own Slack name and avatar, through the [setup wizard](../skills/setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install).

The first start applies `config.json`; later starts run the recorded configuration, and edits need [confirmation](reload.md#confirming-a-change). A restart alone never applies an edit; see [What a confirmation applies](reload.md#what-a-confirmation-applies). Postinstall creates `{"personas": []}`, a valid skeleton that starts with no persona connected.

Every Claude persona requires its own `agent_delivery` in both modes: `"typed"` or `"busy_send"`, case-sensitive, with no default, inheritance or top-level form. A missing or invalid value refuses only that persona; other personas run. Follow [Upgrading to per-Bot Agent Delivery](migration.md#upgrading-to-per-bot-agent-delivery) to prepare an existing installation.

**Busy Send** holds messages and hands them over when the Bot is ready; **Typed** types them in as a person would and is needed where Busy Send is refused, such as the InferenceHub/Bedrock endpoint. Agent Delivery is separate from a channel's `delivery`, which chooses which messages reach the persona.

### Example

A complete `config.json` in strict mode (`channel_mode` absent, the default), with three personas. Replace the channel IDs, user IDs and paths with your own.

- `planner` receives every message in its home channel `C0123456789` and in the shared channel `C0555555555`. Its permission prompts and ordinary notices go to its home channel. It takes no DMs.
- `reviewer` receives @mentions and broadcasts in the shared channel, with `off` and `thread_hybrid` choices elsewhere. It accepts DMs; its prompts and ordinary notices go by DM to contact `U0123456789`. It uses its own prompt file, overrides directory/model/effort, disables [reply reminders](bots.md#slack-reply-reminders) and new [Reaction Notices](bots.md#reaction-notices), and sets both acknowledgement reactions to Off (`false`).
- `helpdesk` is DM-only: it is in no channel and is reached only by DM. Its prompts and ordinary notices go by DM to its contact `U0987654321`.

`planner` and `helpdesk` inherit the top-level `claude_config_dir` and both reaction names; `reviewer` overrides them independently. **Custom emoji must exist in the Slack workspace before configuration**; check enabled names, including custom `spinthinking`, as [Acknowledgement reactions](server-settings.md#acknowledgement-reactions) describes.

```json
{ "personas": [
    {
      "name": "planner", "credentials_file": "~/.config/claude-slack-channel-bots/planner-credentials.json",
      "working_directory": "~/projects/alpha", "agent_delivery": "typed",
      "channels": [{ "id": "C0123456789", "delivery": "all" }, { "id": "C0555555555", "delivery": "all" }], "permission_prompts": "C0123456789"
    },
    {
      "name": "reviewer", "credentials_file": "~/.config/claude-slack-channel-bots/reviewer-credentials.json",
      "working_directory": "~/projects/beta", "agent_delivery": "busy_send", "busy_send_timing": "next_step",
      "channels": [{ "id": "C0555555555", "delivery": "mentions" }, { "id": "C0666666666", "delivery": "off" }, { "id": "C0777777777", "delivery": "thread_hybrid" }],
      "dm": { "enabled": true, "contact": "U0123456789" }, "permission_prompts": "dm",
      "claude_config_dir": "~/.claude-reviewer", "model": "opus", "effort": "high", "reaction_notices": false, "stop_hook_bootstrap": false,
      "append_system_prompt_file": "~/.config/claude-slack-channel-bots/reviewer.md", "system_prompt_mode": "append",
      "queued_ack_reaction": false, "ack_reaction": false
    },
    {
      "name": "helpdesk", "credentials_file": "~/.config/claude-slack-channel-bots/helpdesk-credentials.json",
      "working_directory": "~/projects/helpdesk", "agent_delivery": "typed", "dm": { "enabled": true, "contact": "U0987654321" }, "permission_prompts": "dm"
    }
  ],
  "port": 3100, "session_restart_delay": 60, "claude_config_dir": "~/.claude-bots",
  "queued_ack_reaction": "beehive", "ack_reaction": "spinthinking", "reply_chunk_limit": 3000, "reply_chunk_mode": "newline"
}
```

### Persona fields

| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | string | yes | — | Any non-empty string; no format rule. See [Persona name and key](#persona-name-and-key). |
| `credentials_file` | path | yes | — | Path to the persona's [credentials file](#credentials-files). |
| `working_directory` | path | yes | — | Working directory of the persona's Claude instance. It must exist before the persona can come up. |
| `channels` | array | fresh submission: yes unless `dm.enabled` is `true` | empty | Shared channel choices in both modes, a list of [channel entries](#channel-entries). See [Delivery values](#delivery-values). |
| `dm.enabled` | boolean | no | `false` | The persona's DMs switch. See [Direct messages](#direct-messages-dmenabled). |
| `dm.contact` | string | when `permission_prompts` is `"dm"` | — | A Slack user ID such as `U0123456789`: the person a `"dm"` destination addresses. In Slack, open the person’s profile, then **⋮** → **Copy member ID**. |
| `permission_prompts` | string | yes | — | Required in both modes: the persona’s **destination**, where its permission prompts and ordinary server notices are posted. For a fresh submission, one of its listed channel IDs, including `off`, or `"dm"`. See [Permission prompts](#permission-prompts). |
| `claude_config_dir` | path | no | top-level `claude_config_dir` | Claude config directory for this persona. See [Next-launch settings](#next-launch-settings). |
| `stop_hook_bootstrap` | boolean | no | top-level `stop_hook_bootstrap` | Slack reply reminder switch for this persona. Confirmed changes apply immediately; see [Slack reply reminders](bots.md#slack-reply-reminders). |
| `model` | string | no | none (Claude Code chooses) | The Claude model the persona's instance starts with, such as `opus`, `opus[1m]` or a full model ID, used exactly as written. Per persona only. See [Next-launch settings](#next-launch-settings). |
| `effort` | string | no | none (Claude Code chooses) | The effort level the persona's instance starts with: `low`, `medium`, `high`, `xhigh` or `max`. Per persona only. See [Next-launch settings](#next-launch-settings). |
| `reaction_notices` | boolean | no | `true` | Reaction Notice switch for this persona in both modes. Persona-only, with no top-level inheritance. See [Reaction Notices](bots.md#reaction-notices). |
| `append_system_prompt_file` | string | no | top-level file, if any | The persona’s own operator prompt file. Omit to inherit the file independently of the mode. At either level, this setting accepts any string, expands `~` using the server user’s home and resolves relative paths against the server’s working directory to give an absolute path. |
| `system_prompt_mode` | string | no | top-level mode (`"append"` by default) | `"append"` includes the operator file when readable. `"none"` ignores it and keeps the tag description. Omit to inherit the mode independently of the file. |
| `queued_ack_reaction` | nonempty string or `false` | no | top-level `queued_ack_reaction` (`"beehive"`) | Own queued acknowledgement emoji name or JSON `false` (Off); omission independently inherits the matching default. See [Next-launch settings](#next-launch-settings). |
| `ack_reaction` | nonempty string or `false` | no | top-level `ack_reaction` (`"spinthinking"`) | Own delivered acknowledgement emoji name or JSON `false` (Off); omission independently inherits the matching default. See [Next-launch settings](#next-launch-settings). |
| `agent_delivery` | string | yes | none | `"typed"` or `"busy_send"`, case-sensitive, per persona only, with no inheritance. Selecting Typed or removing this declaration also removes timing in the same edit; see below. |
| `busy_send_timing` | string | no | `"next_step"` | Only with `agent_delivery: "busy_send"`: `"next_step"` or `"after_turn"`, case-sensitive, per persona only, with no inheritance. Remove alongside a Typed switch or delivery removal; see below. |

With `"busy_send_timing": "next_step"` (the default), a Busy Send bot receives mid-turn messages together at its next main-agent tool boundary; `"after_turn"` waits until the turn ends. A burst larger than agent-director's prompt-size limit spreads over following boundaries. Neither choice interrupts the turn or answers a permission prompt; earlier held messages or open dialogs can delay delivery.

For a Busy Send bot, change only `config.json`: selecting Typed or removing `agent_delivery` also removes `busy_send_timing` in the same edit before preview/confirmation. Once the whole file is valid, missing delivery refuses only that Bot. Valid delivery/timing changes apply at the next Launch (fresh start or resume), keeping its Conversation; see [reload effects](reload.md#what-a-confirmation-applies).

Paths must be absolute, `~` or start with `~/`, except `append_system_prompt_file`. Structured configured-path fields in Slack notices, logs and previews show the full path, with `~` expanded and safe quoting and escaping, even when token-shaped. Actual credentials and untrusted failure text remain redacted, including a configured path quoted inside that text.

### Channel entries

Channel entries supply shared choices in both modes (see [What each mode serves](channel-modes.md#what-each-mode-serves)). Each entry of `channels` is an object with two required fields:

| Field | Description |
|---|---|
| `id` | A Slack channel ID: `C` or `G` followed by capital letters and digits, such as `C0123456789`. Not a channel name. In Slack, click the channel name; the ID is at the bottom of the **About** tab. |
| `delivery` | `"off"`, `"mentions"`, `"all"` or `"thread_hybrid"`, explicitly required. See [Delivery values](#delivery-values). |

### Persona name and key

The `name` identifies the persona in `config.json`, logs and targets; its Slack display name comes from the app. Logs, previews and notices show its JSON-quoted name and key, as `"planner" (key=planner)`. In quoted error messages (`message="…"`), token-like text is redacted, including token-like names.

A name of 1–40 characters, all lower-case letters, digits and `_`, is its own key. Any other name gets a derived key:

1. The name is lower-cased.
2. Each run of characters other than `a-z`, `0-9` and `_` becomes one `_`.
3. Leading and trailing `_` are trimmed, and the result is cut to 40 characters.
4. `_` and an 8-character hash of the name are appended. A name with nothing left after step 3 gets the hash alone.

`"Help Desk"`, for example, has the key `help_desk_95a3a6f5`. Each persona's `persona-start` line in `server.log` shows its key.

The key identifies the persona's agent-director instance (`cscb_<key>`), its tmux session (`slack_bot_<key>`) and the `CSCB_PERSONA` environment variable of its Claude instance. [`/interject`](bots.md#interject) and the [crontable](scheduled-prompts.md#scheduled-prompts-cscb_cron) accept the persona's name or its key.

**No persona's key may start with another persona's key.** The server rejects such a pair when it checks the configuration (see [Load-time rules](#load-time-rules)), with an error that names both personas and suggests a new name. tmux matches a session target by prefix unless it is written with `=`, so a human's tmux command without `=` for one persona (for example `tmux attach -t slack_bot_dev`) could reach another persona's session. With personas `dev` and `dev_2`, that command could reach `slack_bot_dev_2`.

Give the shorter name a suffix, such as `dev_main` beside `dev_2`, or `team_main` beside `team_admin`, or rename either so that neither key starts with the other. Keys that only share a start, such as `dev_a` and `dev_b`, are fine. A name that isn't its own key counts by its key: `"Dev Bot"` (key `dev_bot_…`) can't sit beside `dev` either. Renaming a persona changes its key, so the old persona is removed and a new one added (see [What a confirmation applies](reload.md#what-a-confirmation-applies)).

### Credentials files

The wizard's setup-only app configuration token and refresh token live in `~/.config/claude-slack-channel-bots/slack_config_token` and `~/.config/claude-slack-channel-bots/slack_config_refresh_token`, written by its [no-echo terminal command](../skills/setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install), mode 600. The server never reads them; no token belongs in `config.json`, a ticket or a chat.

Each persona needs its own credentials file before it can come up; `config.json` names only the path. The JSON object has exactly two keys:

```json
{
  "bot_token": "<bot token, starts with xoxb->",
  "app_token": "<app-level token, starts with xapp->"
}
```

`bot_token` is the app's bot token (`xoxb-…`), shown under OAuth & Permissions once you install the app to the workspace. `app_token` is an app-level token (`xapp-…`) with the `connections:write` scope, generated under Basic Information → App-Level Tokens.

- The server never writes or copies the file and doesn't check its mode. Keep it private: `chmod 600`.
- The file's content is checked when the persona comes up, not when `config.json` is checked. A missing or malformed file keeps only that persona down (see [Troubleshooting](troubleshooting.md#troubleshooting)).

Write it in your own terminal with `claude-slack-channel-bots credentials <persona>` after declaring the persona in `config.json`. This [credentials command](../skills/setup-slack-channel-bots/SKILL.md#credentials-command) in the `setup-slack-channel-bots` wizard validates both tokens with Slack and writes mode 0600 only when both pass; see [the CLI reference](cli.md#claude-slack-channel-bots-credentials) for piped input and its line order.

To [rotate tokens](../skills/setup-slack-channel-bots/SKILL.md#rotate-a-personas-tokens), run the command again and [confirm the pending change](reload.md#confirming-a-change). Only that persona reconnects; no restart is needed.

The shipped `slack-app-manifest.yml` also grants the `lists:read` and `lists:write` bot scopes, so a bot can read and write, with its own bot token, a Slack List it has been given access to, such as one list shared by all bots. CSCB itself makes no Lists call. An app created from an earlier manifest must have both scopes added and be re-installed; until then, every Lists call fails with `missing_scope`.

The `canvases:read` and `canvases:write` bot scopes let a persona read and maintain status canvases. CSCB itself makes no canvas call. An app created from an earlier manifest must have both scopes added and be re-installed; until then, calls requiring the missing scopes fail with `missing_scope`.

The `reactions:read` bot scope lets a persona read the owner's reaction answers with `reactions.get`. An app created from an earlier manifest must have this scope added and be re-installed; until then, `reactions.get` fails with `missing_scope`.

For the reaction events, `mpim:read` and reinstall required by an existing app, follow [Migration](migration.md#migration).

### Delivery values

Each channel entry's `delivery` applies in both modes: `off`, `mentions`, `all` or `thread_hybrid`. Message selection, join defaults, membership and a persona's saved and effective choice are in [Delivery values in both modes](channel-modes.md#delivery-values-in-both-modes); see also [Threads in `thread_hybrid` channels](channel-modes.md#threads-in-thread_hybrid-channels).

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

[Confirmed changes](reload.md#when-next-launch-and-server-wide-changes-take-effect) to `append_system_prompt_file` or `system_prompt_mode`, own or inherited, keep the instance and apply at the persona's next launch. A conversation started by an earlier release gets top-level changes at its next launch and own changes at its next fresh conversation. A resume with `fresh_system_prompt` set to `false` defers both until the next fresh conversation.

**`queued_ack_reaction`** and **`ack_reaction`** changes, own or inherited, take effect at the next Launch or server start, whichever comes first; confirmation keeps the bot running and connected with its conversation. A server restart applies them even when reconnect needs no Launch. The [persona fields](#persona-fields) define inheritance and Off; [top-level defaults](server-settings.md#acknowledgement-reactions) accept nonempty strings only, so top-level `false` is invalid.

**`claude_config_dir`** defaults to the top-level value unless overridden. It sets the Claude config directory the persona's instance launches with (`CLAUDE_CONFIG_DIR`), so each persona can authenticate as a different Claude account. Populate each directory before the persona first launches:

```sh
CLAUDE_CONFIG_DIR=~/.claude-reviewer claude auth login --claudeai
```
Use `--console` instead of `--claudeai` for a Console account. A directory that doesn't exist yet is fine when its parent exists.

When neither the persona nor the top level sets one, new launches use Claude's own defaults: `~/.claude` for its directory and `~/.claude.json` for its global configuration. CSCB removes `CLAUDE_CONFIG_DIR` from its own environment, regardless of which shell starts the server.

Two limits remain: a tmux server whose global environment already holds the variable can still pass it to the persona, and existing agent-director rows that saved an inherited value replay it on resume. CSCB does not clear those globals or rewrite saved rows.

- A persona whose `claude_config_dir` can't be resolved to a real path (for example, a symlink on its path that points to nothing) is held, receiving nothing, until the directory resolves, with no restart; `server.log` shows `persona-config-dir-unresolvable`.
- A confirmed change to a persona's effective `claude_config_dir` makes it start a new conversation on the same instance at its next launch. Nothing is deleted: the old conversation stays in the old directory, with prior sessions retained in the same AD life.

**`model`** and **`effort`** override Claude Code’s defaults per persona only. Claude Code chooses any value you omit.
- `model` is any non-empty name with no control characters, compared exactly as written, so an alias and its full ID are different values. A name Claude Code doesn't know is accepted and the persona launches, but its requests fail until the name is corrected.
- `effort` is one of the five levels, lower-case. An invalid value of either key is rejected naming the persona and the key (see [Load-time rules](#load-time-rules)).
- After a confirmed change, the persona's next launch uses the new values. It starts a new conversation on the same instance unless the values then match the ones its conversation started with; nothing is deleted. Each resume keeps the values its conversation started with.

### Slack reply reminders

**`stop_hook_bootstrap`** turns [Slack reply reminders](bots.md#slack-reply-reminders) on (`true`, the default) or off. This compatibility setting can be set on a persona or at the top level; a persona's own boolean overrides the default. A confirmed change applies immediately to that persona, including when it shares its `claude_config_dir` with others. See [Personas that answer without `reply`](bots.md#personas-that-answer-without-reply--opt-them-out) for when to turn it off.

### Load-time rules

Before applying `config.json`, the server reports the first whole-file violation: names and keys must be unique with no key prefixes, working directories and credentials files cannot be shared, and fields must meet their type/value rules, with unknown keys rejected at every level (see [Persona name and key](#persona-name-and-key)). Both modes validate `channels` and `permission_prompts`; `channel_mode` accepts only `strict` or `open`.

Only missing or invalid persona `agent_delivery` is a per-persona refusal. Every other rule still rejects the whole file, even on a refused entry. An all-refused configuration is valid, including an applied record whose entries omit the key; the server starts with none of those personas up. See [Refused personas](../skills/debug-slack-channel-bots/SKILL.md#persona-agent-refused) for messages and fixes.

A configuration still holding a removed key is rejected with an error naming its replacement (see [Removed configuration keys](../skills/debug-slack-channel-bots/SKILL.md#removed-configuration-keys)). A whole-file violation stops a fresh-install startup and produces an `INVALID` preview for a running edit; the debug skill lists [every load-time rule](../skills/debug-slack-channel-bots/SKILL.md#the-load-time-rules) and [rejection with its fix](../skills/debug-slack-channel-bots/SKILL.md#configuration-rejections).
