---
name: setup-slack-channel-bots
description: Guided Setup for claude-slack-channel-bots from Claude Code or Codex — asks each new persona's Agent, creates its Slack app from the manifest with an app configuration token (or guides manual creation), Agent Folder and operator-run sign-in, declares its channels, DMs and destination in config.json, and hands credentials to a terminal-only command so tokens never enter chat; checks instructions, agent-director and Claude Code's own legacy hooks, then explains confirmation.
version: 1.0.0
license: MIT
user-invocable: true
argument-hint: ""
allowed-tools: [Read, Write, Edit, Bash, Glob]
---

# /setup-slack-channel-bots

Run this interactive setup wizard from Claude Code or Codex, independently
of the Agent each Bot will run on. Each bot is a
**persona**: its own Slack app, its own credentials file, one selected Agent's instance
with its own working directory, and the channels it serves: in strict
mode, the default, the channels it is configured into; in open mode, the
channels with applied non-off choices where its app is invited. The wizard states the channel mode, or sets
it, adds personas one at a time, then checks the rest of the setup. It skips
anything already done.

The persona configuration reference, `docs/configuration.md` in the package,
is the authority. This skill links to its sections instead of repeating them.

Use Bun >=1.4.1 for this release, as required by the package's
[Prerequisites](../../README.md#prerequisites), because the server refuses older runtimes.

## Constraints

These rules hold on either hosting Agent, regardless of the Bot's selected
Agent. Use terminal commands for checks; no Agent-specific execution tool is required.

- NEVER start, stop or restart the server (`claude-slack-channel-bots start`,
  `stop`, `clean_restart`, or `bun server.ts`).
- NEVER modify the package's source files.
- NEVER ask the operator to paste, type or show a token in the chat. Tokens go
  only into the operator's terminal commands: the [Credentials command](#credentials-command)
  for bot and app-level tokens, or step 5.2 for the configuration token and
  refresh token. If the operator offers a token in the
  chat anyway, don't use it, repeat it or check it: tell them to regenerate
  the token in Slack, because a token posted in the chat is already in the
  session transcript, and to put the new one into the appropriate terminal command.
- NEVER read, print, copy or `cat` a persona's credentials file. Check only that it
  exists and its mode (`ls -lL`).
- NEVER run the credentials command through an agent tool; the operator runs it in their own terminal.
- The same rule covers step 5.2's configuration-token command. Only an API
  process may load those two token files internally; never display their
  contents with Read, `cat`, tracing or logs, or place a token in command
  arguments. Suppress raw API responses (creation returns app secrets too);
  report only success, app IDs and checked error codes, never tokens or secrets.
- NEVER write `config.json.pending`, `config.json.apply` or
  `config.json.last-applied`. The one exception: rename `config.json.pending`
  to `config.json.apply` when, and only when, the operator explicitly directs
  you to.
- Apart from that rename, write only `config.json` and the optional
  system-prompt file, both in the state directory, plus the two configuration-token
  files when saving a rotated pair as step 5.2 directs.
- `config.json` holds settings and paths; actual tokens belong only in
  private token files. If an actual token was pasted into the configuration,
  don't display it; tell the operator to remove it and use the terminal-only
  [Credentials command](#credentials-command) for persona tokens or step 5.2's
  command for configuration and refresh tokens.
- Preserve configured persona names and full structured configured paths in
  Slack and logs, safely quoted and escaped, even when token-shaped: an
  `xoxb-` or `xapp-` prefix alone does not make these fields credentials.
  Continue redacting actual credentials and untrusted failure text, including
  configured names or paths quoted inside that text.

---

## Setup Steps

Work through each step in order. If a step is already complete, say so briefly
and move on.

---

### Step 1 — Read the configuration reference

Find the installed package:

```bash
for d in "$HOME/.bun/install/global/node_modules/claude-slack-channel-bots" \
         "$(npm root -g 2>/dev/null)/claude-slack-channel-bots"; do
  [ -f "$d/README.md" ] && echo "$d"
done
```

The directory printed is the package root: it holds `README.md`, `docs/`,
`slack-app-manifest.yml` and `skills/`. Read `docs/configuration.md`
(the persona reference), `docs/server-settings.md`, `docs/channel-modes.md`
and `docs/reload.md`, and the debug skill's `### The load-time rules`
(`skills/debug-slack-channel-bots/SKILL.md`), and use them as the authority
for every later step. If the package isn't found, continue with this skill
and point the operator at those pages in the package's GitHub repository.

---

### Step 2 — State directory and config.json

The state directory is `SLACK_STATE_DIR` when it is set and non-empty, else
`~/.config/claude-slack-channel-bots` (`$XDG_CONFIG_HOME/claude-slack-channel-bots` when the shell's `XDG_CONFIG_HOME`
is an absolute path):

```bash
STATE_DIR="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
ls -l "$STATE_DIR/config.json" 2>/dev/null || echo "NOT_FOUND"
```

Locate the existing configuration below, then identify the installed and
running release and server state in Step 3 before any edit. An earlier
setup preparing an upgrade follows [Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery);
an existing current-release setup repairs missing choices on current CSCB
through its ordinary preview and confirmation. Missing `agent_delivery`
alone does not identify a bridge host.

When reading the existing `config.json`, list every Claude Bot whose entry has no
`agent_delivery`, and say exactly what to add to each:
`"agent_delivery": "typed"` or `"agent_delivery": "busy_send"`, the Operator's
choice per Bot, with neither value preselected. For bridge preparation,
make these edits only on the running bridge; for current-release repair,
use the running current server after Step 3's checks. For Typed, remove any
`busy_send_timing` in the same `config.json` edit before preview/confirmation
([paired edit](../../docs/configuration.md#persona-fields)).
If none are missing, say so. Use this read-only inventory, which lists missing
entries in configuration order, including when all Bots need a choice:

```sh
jq -r '.personas[] | select((.agent == "claude" or (has("agent") | not)) and (has("agent_delivery") | not)) | .name' "$STATE_DIR/config.json"
```

- **Missing, with `SLACK_STATE_DIR` unset and a `config.json` in
  `~/.config/cscb` or `~/.claude/channels/slack`:** the host kept its state
  there under an earlier release. Don't create a configuration in the new
  folder. Use that old directory for the read-only checks in Step 3 and read
  its existing `config.json` here. If an operator-managed start moves the
  state directory, locate it again afterwards before editing.
- **Missing:** postinstall writes a skeleton with an empty `personas` array.
  Ask the operator to recover the skeleton files in their terminal.

  Run `bun pm -g untrusted` and run `bun pm -g trust claude-slack-channel-bots` only if it lists the package. Trust is optional; the files on disk are the only pass criterion.

  The `0 scripts ran … already trusted` exit 1 is harmless and never a rollback trigger.

  If `config.json` or `~/.claude/slack-mcp.json` is missing, run:

  ```sh
  (cd "${BUN_INSTALL:-$HOME/.bun}/install/global/node_modules/claude-slack-channel-bots" && bun run postinstall)
  ```

  Re-check both files before proceeding. Both files present passes even if trust is unavailable or the global manifest has no trust entry. An empty `{"personas": []}` is also a valid start.
- **Present:** read it and list the personas already declared, by `name`, with
  their `working_directory`, `credentials_file` and `dm`, and each section
  they carry: the shared channel IDs, delivery choices and `permission_prompts`. Step 4 tells which
  section is in force; Step 5 uses the names and paths to reject clashes.

---

### Step 3 — Detect the server state

Before any edit, identify the installed package's release using its
`package.json` or read-only `bun pm ls -g`, and verify the running server's
release from its startup log and process start identity. Replacing an installed
package alone does not prove a running server changed release; resolve unknown
version/state before directing version-dependent edits. Record whether a server
is running and whether the last-applied record exists; Steps 4 and 10 use both.
If Step 2 found the configuration in an old directory, use that directory as
`STATE_DIR` in the checks below instead of the usual location.

For an existing setup upgraded from 0.19.5, or from 0.19.4 through [Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery), follow [Upgrading to agent selection](../../docs/migration.md#upgrading-to-agent-selection): this release refuses each Bot that lacks its own `agent` until you add it.

List every Bot whose entry lacks its own `agent` property. Add `"agent": "claude"`; this keeps its Conversation.

An explicitly supplied unsupported value is not a missing property; use [the refusal diagnostic](../debug-slack-channel-bots/SKILL.md#persona-agent-refused) for it. If none are missing, say so.

Use this read-only inventory on the existing configuration; it lists every missing declaration in configuration order, including when all Bots need one:

```sh
jq -r '.personas[] | select(has("agent") | not) | .name' "$STATE_DIR/config.json"
```


```bash
STATE_DIR="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
if [ -f "$STATE_DIR/server.pid" ] && kill -0 "$(cat "$STATE_DIR/server.pid")" 2>/dev/null; then
  echo "server: running"
else
  echo "server: not running"
fi
[ -f "$STATE_DIR/config.json.last-applied" ] && echo "record: present" || echo "record: absent"
[ -f "$STATE_DIR/config.json.pending" ] && echo "pending change: present" || echo "pending change: none"
```

If a change is already pending, tell the operator before adding to it: a
confirmation applies everything `config.json` holds at that moment.

**Earlier setup preparing an upgrade:** follow
[Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery)
for bridge preparation and the coordinated current install; do not duplicate
its installation sequence here. The Operator handles runtime installation and
server start/stop; you never run them. On the running bridge, use the Operator's
explicit choices from Step 2 and Step 10's preview/confirmation, verifying
`reload-applied` and the applied values before the runbook continues.

**Existing current-release setup:** for each Bot missing a choice, ask for
`typed` or `busy_send` and write only `config.json`. A Typed repair also removes
`busy_send_timing` in that same edit before preview/confirmation (Step 2). Confirm on the running
current server through Step 10, then verify `reload-applied`, each value in
`config.json.last-applied` and the affected Bots' restored service using
[refusal and restoration checks](../debug-slack-channel-bots/SKILL.md#persona-agent-refused)
and [reload effects](../../docs/reload.md#what-a-confirmation-applies).
Covered restoration may replace a worker while keeping its Conversation.

**Current server stopped, record present:** its next Operator-managed start
uses the last-applied record; disk edits remain pending for a fresh preview
and confirmation under Step 10. **Fresh install, no record:** Step 10's
first-start case applies. Saving or restarting alone never confirms an edit
on an adopted setup; never hand-edit its applied record or pending/apply authority.

After any start that moves Step 2's old directory, locate the configuration
again and repeat the server/record/pending checks above before any edit.

---

### Step 4 — Channel mode

The top-level `channel_mode` selects `strict` (the default) or `open` for every persona. Both modes share `channels`, all four `delivery` choices and one required `permission_prompts` destination. See `docs/channel-modes.md`.

Read the mode from the applied envelope and edited input separately:

```bash
STATE_DIR="${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
[ ! -f "$STATE_DIR/config.json.last-applied" ] || jq '.applied.channel_mode // "strict"' "$STATE_DIR/config.json.last-applied"
jq '.channel_mode // "strict"' "$STATE_DIR/config.json"
```

On a fresh install, explain both modes, suggest `strict`, and ask which one. On an existing install, state the applied mode and ask whether to change it. An absent selector and `"strict"` mean the same mode. A differing input mode is pending until confirmed.

To change modes, edit only `channel_mode`, preserving channel choices and the shared destination. Before selecting `open`, review each app’s channel memberships, private channels included, and past `unclaimed-channel` lines in `server.log`. A newly verified member without a choice starts at `off` in strict mode or `mentions` in open mode, using the mode when the join is applied. Duplicate joins and mode switches preserve existing choices, including `off`. Have the operator read `docs/channel-modes.md`’s `## Who can reach a persona in open mode` before selecting it. Check every persona against the debug skill’s `### The load-time rules`; Step 10 describes confirmation.

---

### Step 5 — Add a persona

Ask how many personas the operator wants to add, then run 5.1 to 5.11 once for
each. One persona is one Slack app; never share an app or a credentials file
between personas. Where a sub-step differs by channel mode, follow the mode
`config.json` holds after Step 4.

#### Agent

Ask which Agent this new persona will run on, before asking its other details:
`claude` (Claude), then `codex` (Codex). There is no default; wait for the
operator's choice. Remember the selected Agent for 5.4, 5.8, 5.9 and 5.10.
This choice concerns only the new persona; it neither reinterprets existing
Bots nor switches their Agent. Keep Step 3's missing-declaration preparation.

#### 5.1 Name

Ask for the persona's `name`. It is the persona's identity in `config.json`,
logs and targets, not its Slack display name (that comes from its app). Any
non-empty name is accepted. The server derives a **key** from the name, used
for its agent-director instance and in targets, and shows it on the persona's
`persona-start` line in `server.log`. See `docs/configuration.md`'s
`### Persona name and key` for the rule.

Reject a name that equals an existing persona's name or key. A name of 1–40
lower-case letters, digits and `_` is its own key, so compare it directly.
Other names get a derived key with a hash; a clash there is still rejected
when the configuration is checked, as an `INVALID` pending change or a failed
first start.

Also reject a name whose key starts with an existing persona's key, or is the
start of one: `dev` beside `dev_2`, `team` beside `team_admin`, or `dev`
beside `"Dev Bot"` (key `dev_bot_…`). The server rejects such a pair. The
reason: tmux matches a session target by prefix unless it is written with
`=`, so a human's tmux command without `=` for one persona (for example
`tmux attach -t slack_bot_dev`) could reach another persona's session. See
the docs/configuration.md section "Persona name and key". Keys that only
share a start, such as `dev_a` and `dev_b`, are fine. When a name clashes
this way, propose the shorter one with `_main` appended (`team_main`), or
`_main_2`, `_main_3`, … if that still starts with, or is the start of,
another key, and ask for another name if none fits. Rename an existing
persona only if the operator wants that.
When the operator names personas after the channels their earlier bots
served, check every pair of names this way before writing any entry.

#### 5.2 Slack app: create, name, avatar, install

**Recommended: let the coding agent create and configure the app.** At
[Your Apps](https://api.slack.com/apps), below the app list, the operator
chooses **Your App Configuration Tokens** → **Generate Token** for the workspace.
Slack's [Configuration tokens](https://docs.slack.dev/authentication/tokens/#configuration-tokens)
are tied to one user and workspace, not one app, and are used solely with
the App Manifest APIs. They can create, update, delete, export and validate
apps, including deleting any of that user's apps in the workspace; see
[Configuring apps with app manifests](https://docs.slack.dev/app-manifests/configuring-apps-with-app-manifests/).
The token expires 12 hours after generation; Slack issues a refresh token too.

Give the operator this **bash** command to run in their own terminal, never
through your tools. It writes both files with mode 600, without echoing inputs.
Use separate file pairs for different workspaces; agree their paths first.

```bash
(
  set +x
  set +a
  umask 077
  token_dir="$HOME/.config/claude-slack-channel-bots"
  mkdir -p -- "$token_dir" || exit 1
  config_tmp=$(mktemp "$token_dir/.config-token.XXXXXX") || exit 1
  refresh_tmp=$(mktemp "$token_dir/.config-refresh.XXXXXX") || { rm -f -- "$config_tmp"; exit 1; }
  trap 'rm -f -- "$config_tmp" "$refresh_tmp"' EXIT
  IFS= read -rs -p 'App configuration token (not shown): ' config_token && printf '\n' && [ -n "$config_token" ] || exit 1
  IFS= read -rs -p 'Refresh token (not shown): ' refresh_token && printf '\n' && [ -n "$refresh_token" ] || exit 1
  printf '%s\n' "$config_token" > "$config_tmp" &&
    printf '%s\n' "$refresh_token" > "$refresh_tmp" &&
    chmod 600 "$config_tmp" "$refresh_tmp" &&
    mv -f -- "$refresh_tmp" "$token_dir/slack_config_refresh_token" &&
    mv -f -- "$config_tmp" "$token_dir/slack_config_token"
)
```

After the operator confirms the files are ready, use a process that reads
them internally without returning their contents to the conversation.
Parse `<package-root>/slack-app-manifest.yml`, set `display_information.name`
and `features.bot_user.display_name` to the persona's name, serialize to JSON,
then call [`apps.manifest.create`](https://docs.slack.dev/reference/methods/apps.manifest.create/)
with the configuration token and the JSON string as `manifest`. Do not paste
the manifest into the chat for the operator to paste. Use Slack's
[manifest field limits](https://docs.slack.dev/reference/app-manifest/) for the
Slack names; if Slack rejects one, agree a Slack display name without changing
the persona's configured identity. Retain the returned `app_id` for the operator.
Do not retry a create with an unknown outcome: have the operator check Your Apps first.

On `token_expired`, call
[`tooling.tokens.rotate`](https://docs.slack.dev/reference/methods/tooling.tokens.rotate/)
with the saved refresh token as the form-encoded `refresh_token` argument.
Save the returned `token` and `refresh_token` to the same files, mode 600,
using temporary files and renames, before retrying the refused call once.
Stop if saving either fails; request a fresh pair through the terminal command
if rotation fails. Never print the response. Slack recommends refreshing before
expiry; don't claim that rotation invalidates the previous refresh token.
CSCB's server never reads these setup-only files; no token goes into
`config.json`, a ticket or a chat.

**Manual fallback:** if the operator has no configuration token or prefers
manual creation, read the shipped manifest, then guide them through **Create New
App** → **From a manifest** at [Your Apps](https://api.slack.com/apps), choose the
workspace, select **YAML** and paste the file's contents. Set the same two name
fields in the manifest editor before creating it. They can open the shipped file
locally; you don't need to paste it into the chat.

**Operator steps after either path:**

1. Upload the persona's avatar under **Basic Information** → **Display
   Information** (app icon).
2. **OAuth & Permissions** → **Install to Workspace**. The **Bot User OAuth
   Token** (starts with `xoxb-`) is on that page after the install.
3. **Basic Information** → **App-Level Tokens** → **Generate Token and
   Scopes**, with the `connections:write` scope. That app-level token starts
   with `xapp-`.
4. Invite the app to its channels in Slack as step 5.5 directs.

These remain manual in this wizard: Slack documents the
[icon settings](https://docs.slack.dev/surfaces/app-home/#using-the-about-tab),
[token generation and installation](https://docs.slack.dev/tools/bolt-python/creating-an-app/#tokens-and-installing-apps),
and [channel invitations](https://docs.slack.dev/app-management/quickstart-app-settings/).
Slack also documents [`apps.icon.set`](https://docs.slack.dev/reference/methods/apps.icon.set/)
with a user token and [`conversations.invite`](https://docs.slack.dev/reference/methods/conversations.invite/)
with bot/user scopes; this wizard doesn't request those additional credentials
or scopes. The configuration-token path above is limited to manifests.

Tell the operator where the bot and app-level tokens are. Don't ask for them: they go into the
terminal command in 5.11.

**Reusing an existing app** for this persona: collect all missing scopes and
subscriptions before following **Update and reinstall an existing app**,
linked below, for one reinstall. Check for `im:write`, `channels:read`, `groups:read`
and `users:read`; the debugging skill's entries "A persona can't open a DM: re-install its app
to gain `im:write`" and "The message archive shows channel IDs: re-install
each app to gain `channels:read` and `groups:read`"
(`skills/debug-slack-channel-bots/SKILL.md`) explain the corresponding symptoms,
and its [`channel-membership-inventory-incomplete`](../debug-slack-channel-bots/SKILL.md#channel-membership-inventory-incomplete)
entry explains the membership ones, including the unverified installation a
missing `users:read` leaves.

Also collect missing `lists:read` and `lists:write` scopes, which a bot needs
to use a Slack List, in the same update.

Also check for `canvases:read` and `canvases:write` for persona status canvases,
and `reactions:read` for reading the owner's reaction answers; include them
in the same scope update under **OAuth & Permissions**. Collect missing
`member_joined_channel` and `channel_left` subscriptions under **Event
Subscriptions** too, then use the linked procedure for the single reinstall.
See [Credentials files](../../docs/configuration.md#credentials-files)
for the maintained scope guidance.

Collect any missing `reaction_added` and `reaction_removed` bot events and the
`mpim:read` bot scope in the same update; see
[Migration](../../docs/migration.md#migration) for the Reaction Notice requirements.
An app already used by another persona can't be reused.

**Membership setup for a new app:** check the currently installed
app's **Event Subscriptions** → **Subscribe to bot events** for both
`member_joined_channel` and `channel_left`, and its bot scopes for
`channels:read` (public), `groups:read` (private) and `users:read` (verifying
the app installation). A fresh manifest install
includes them and needs no extra reinstall. For an existing app, follow
[Update and reinstall an existing app](#update-and-reinstall-an-existing-app).
Ordinary CSCB startup neither
checks nor changes these Slack installation settings; thread following adds
no separate scope or reinstall requirement.

Once the persona is applied and running, follow the debug skill's
[Membership setup record and readback](../debug-slack-channel-bots/SKILL.md#membership-setup-record-and-readback):
read the authenticated installation IDs, inspect that exact app, record each
subscription as `verified`, `missing` or `unknown` and reinstall as `complete`,
`incomplete` or `unknown`, then read back both states. This local interface
needs no new runtime credentials; bot and app-level tokens go only into 5.11's
terminal command, while configuration and refresh tokens use 5.2's terminal
command. None goes into chat. Keep uninspectable setup `unknown`; a successful scan, silence or
one observed event does not verify it.

#### 5.3 Credentials file path

Agree the `credentials_file` path: absolute or starting with `~/`, one file
per persona. Suggest `~/.config/claude-slack-channel-bots/<key>-credentials.json`. Use the
persona's key when the name is its own key (5.1); otherwise use a lower-case
form of the name with only `a-z`, `0-9` and `_`, as keys have. Reject a path
another persona already uses. The operator writes the file in 5.11, once the
persona is declared: the credentials command finds it in `config.json`.

#### 5.4 Working directory

Ask for the persona's `working_directory` (absolute, `~` or `~/…`): the
directory its selected Agent's instance works in. Check that it exists:

```bash
test -d "<expanded path>" && echo "ok" || echo "not found"
```

A persona whose directory is missing stays down until the directory exists.
If another persona already uses the same directory (compare real paths, for
example with `(cd "<path>" && pwd -P)`), warn the operator: two personas can't
share one, and the configuration is rejected.

#### 5.5 Channels

In both modes, collect each channel’s fields below. A fresh persona with no channels must have DMs enabled:

- **`id`**: a Slack channel ID, pattern `^[CG][A-Z0-9]+$`. In Slack, click the channel name; the ID is at the bottom of **About**.
- **`delivery`**: explicitly choose `off`, `mentions`, `all` or `thread_hybrid` (@mentions, broadcasts and replies in threads the bot is in). `off` disables channel listening; `mentions` delivers direct mentions and broadcasts; `all` delivers every message. A newly verified member without a choice starts at `off` in strict or `mentions` in open; existing choices are preserved.

See `docs/configuration.md`’s `### Channel entries` and `### Delivery values`.

In either mode, tell the operator to invite the persona's app to each channel
the persona should serve, in that channel:

```text
/invite @<the persona's bot display name>
```

Listening requires current verified membership and a non-off applied choice.
Slack's join event for the app when invited (the app needs the
`member_joined_channel` subscription), or startup catch-up, can verify
membership; the invitation request itself is not proof until qualifying
evidence arrives. Listing a channel, hearing a message or posting alone is
not evidence.

Valid current positives can progress before the inventory is
complete; open mode also excludes externally shared channels. See
[membership readiness](../debug-slack-channel-bots/SKILL.md#membership-setup-record-and-readback).

Invite the app to its destination channel from 5.7 too, when that is a
channel. If the persona stays silent in a channel its app was invited to,
point to the debugging skill's entry "A persona is silent in a channel its app
was invited to" (`skills/debug-slack-channel-bots/SKILL.md`).

#### 5.6 Direct messages

Ask whether the persona takes DMs (`dm.enabled`, off by default). If it does,
or if its prompts will go by DM (5.7), ask for `dm.contact`: the Slack user ID
of the person who receives its prompts and ordinary notices, pattern `^[UW][A-Z0-9]+$`.
In Slack, open that person's profile, then **⋮** → **Copy member ID**.

A persona whose destination is a channel needs no DMs. A `dm` destination needs both DMs on and a contact. See `docs/configuration.md`’s "Direct messages" subsection.

#### 5.7 Permission prompts

Ask for `permission_prompts`, required in both modes: a listed channel ID, including a channel set to `off`, or `dm` with `dm.enabled: true` and a `dm.contact`. Invite the app to a channel destination so Slack accepts posts; everyone there sees its prompts and ordinary notices.

For an existing persona, a validated unchanged channel destination survives same-incarnation verified removal, even with zero channels and DMs disabled; do not re-add its entry just to preserve the destination. This grants no exception for a new destination or replacement identity.

See `docs/channel-modes.md`’s `## Permission prompts in both modes`.

#### 5.8 Agent Delivery

For the Claude Agent selected in 5.1, ask the Operator to choose this Bot's Agent Delivery. For Codex, skip this choice: use typed delivery and omit both `agent_delivery` and `busy_send_timing`. Both Claude-only settings are invalid on Codex.

For Claude:

- **Typed (`"typed"`)**: Typed types them in as a person would, and is
  needed where Busy Send is refused, such as the InferenceHub/Bedrock endpoint.
- **Busy Send (`"busy_send"`)**: Busy Send holds messages and hands them over
  when the Bot is ready.

Offer neither value as suggested, defaulted, recommended or pre-selected.
Write the Operator's choice as `agent_delivery` in the entry in 5.10. Selecting Typed or deliberately removing an existing delivery declaration also removes `busy_send_timing` in the same config-only edit before preview/confirmation; see [Persona fields](../../docs/configuration.md#persona-fields).
This is separate from a channel's `delivery` (`off`, `mentions`, `all` or
`thread_hybrid`), which chooses which channel messages reach the Bot.

#### 5.9 Optional next-launch settings

Offer optional settings for the selected Agent only. Follow
[Next-launch settings](../../docs/configuration.md#next-launch-settings) for
defaults and Conversation effects. The user skills folder is independent of
the Bot's Agent Folder; installing a skill does not select a Bot account.

##### Claude

For Busy Send, explain that `busy_send_timing` defaults to `"next_step"`: a message sent during a turn reaches its next main-agent tool boundary while the turn continues. Offer `"after_turn"` if the Operator wants it only after the turn ends; write that field only on Busy Send personas. Confirmed timing changes apply at the next fresh start or resume and keep the Conversation.

Optional **`claude_config_dir`** applies only to Claude. Offer a separate
folder for a different Claude account, never `~/.claude` as that separate
folder. Omission uses the server-wide value, else `<home>/.claude`.
The operator signs in from their own terminal before the first launch:

```sh
CLAUDE_CONFIG_DIR="<the Bot's Agent Folder>" claude auth login --claudeai
```

Replace the placeholder with the expanded absolute selected folder before
handing over the command; use `--console` for a Console account instead.
`model` is a non-empty string with no control characters, preserved as
written; examples for Claude are `opus`, `opus[1m]` or a full model ID.
`effort` accepts `low`, `medium`, `high`, `xhigh`, `max`.
Omitting either leaves Claude's own choice.

##### Codex

Optional **`codex_home`** applies only to Codex. Use a nonempty absolute path,
`~` or `~/…`, following the linked path rules. Omission selects
`<home>/.codex` explicitly at launch; never inherit the wizard's or tmux
server's `CODEX_HOME` as the Bot's selection. The operator signs in from
their own terminal:

```sh
CODEX_HOME="<the Bot's Agent Folder>" codex login
```

Replace the placeholder with the expanded absolute selected folder,
including `<home>/.codex` when `codex_home` is omitted. See
[Codex executable and sign-in](../debug-slack-channel-bots/SKILL.md#codex-executable-and-sign-in)
and [Agent Folder recovery](../debug-slack-channel-bots/SKILL.md#persona-config-dir-unresolvable).
`model` is a non-empty string with no control characters, preserved as written;
choose a Codex model rather than using the Claude examples as defaults.
`effort` accepts `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`,
`ultra`, `persistent`. Omitting either leaves Codex's own choice.

Recommend `approval_policy = "on-request"` and `sandbox_mode = "workspace-write"`
in the Bot's own Codex configuration. `never` gives the Bot no permission prompts,
as Claude's permission-bypass option does. These are operator Codex settings,
not persona or top-level JSON keys or launch options; the wizard does not edit
an Agent Folder. Follow [Running a Codex persona](../../docs/bots.md#running-a-codex-persona).
Do not inherit the server-wide Claude defaults: `claude_config_dir`,
`mcp_config_path` and `fresh_system_prompt` do not apply to Codex. A malformed
whole-file setting still rejects the whole file; a valid inapplicable Claude
default is ignored for Codex.

##### Common settings

`model` and `effort` are per persona only, without inheritance; neither is
accepted at the top level. Set both, one or neither. Use the maintained
[next-launch rules](../../docs/configuration.md#next-launch-settings) for
when a confirmed change starts a fresh Conversation.

- **`queued_ack_reaction`** / **`ack_reaction`** each accept an emoji name or
  `false` to turn that stage off for this persona. Omission inherits the
  corresponding server-wide value (Step 6).

  Confirmation keeps the running bot and its conversation. The change takes
  effect at the next launch or server start, whichever comes first. See
  `docs/configuration.md`'s `### Persona fields`.
- **`stop_hook_bootstrap`**: boolean compatibility setting; `false` turns Slack
  reply reminders off for this persona, on either Agent; omitted uses the
  top-level default. Confirmed changes apply immediately
  and keep its running session. See [Slack reply reminders](../../docs/bots.md#slack-reply-reminders).

#### 5.10 Declare the persona

Show the operator the entry with the selected Agent. This strict-mode example is for Claude: replace the `agent_delivery` placeholder with the Operator's choice in Agent Delivery (5.8). For Codex, set `agent` to `"codex"` and omit `agent_delivery` and `busy_send_timing`.

```json
{
  "name": "<name>",
  "agent": "claude",
  "credentials_file": "<credentials file path>",
  "working_directory": "<working directory>",
  "agent_delivery": "<chosen Agent Delivery>",
  "channels": [
    { "id": "<channel ID>", "delivery": "all" }
  ],
  "permission_prompts": "<channel ID>"
}
```

The same entry shape applies in both modes. Write `agent` using the selected Agent, including for a DM-only persona. Add `"dm": { "enabled": true, "contact": "<user ID>" }` and the common 5.9 settings only when chosen, plus only the selected Agent's optional folder setting. A DM-only persona explicitly sets `"permission_prompts": "dm"`.

Check the entry against the debug skill’s `### The load-time rules`, together with the personas already declared: unique names/keys, working directories and credentials paths; no key prefixes; valid paths and IDs; no duplicate channel IDs; explicit four-value delivery; required shared destination; required supported `agent` matching the selected Agent. Use only fields from `docs/configuration.md`’s `### Persona fields` table.

On the operator's approval, append the entry to `personas` in `config.json`,
with `agent` set to the selected Agent, keeping every other field and persona unchanged.

#### 5.11 Write its credentials file

Give the operator the [Credentials command](#credentials-command) with the
persona's name filled in, and have them run it in their own terminal. After
they report success, check only that the file exists and has mode 0600:

```bash
ls -lL "<expanded credentials file path>"
```

`-rw-------` is mode 0600. Never open the file.

On a running server, the preview the server writes after 5.10 first reads
`is added but cannot come up: credentials file does not exist`. Once the file
is written the server writes a new preview; the operator confirms only after
it (Step 10). Then ask whether to add another persona.

---

### Step 6 — Server-wide settings (optional)

Only if the operator asks, set top-level settings such as `queued_ack_reaction`, `ack_reaction`,
`reply_chunk_limit`, `reply_chunk_mode`, `port` or `session_restart_delay`.
`docs/server-settings.md`'s `## Server-wide settings` table lists each field, its type and
default. Write only the fields the operator sets.

Before starting, check that the selected acknowledgement emoji names are available
in each persona's Slack workspace, including when using the defaults: queued
`beehive`, delivered `spinthinking`. **Custom emoji must exist in the Slack
workspace before configuring them.** `spinthinking` is custom. If a name is
unavailable, have the operator add it in Slack or choose an available name.
A confirmed change to either setting reaches each persona that doesn't set its
own value, at its next launch or the next server start, whichever comes first
(a plain `stop` and `start`
applies it; no `clean_restart` is needed); see
[Acknowledgement reactions](../../docs/server-settings.md#acknowledgement-reactions).

The channel-mode switch, `channel_mode`, is a server-wide setting
too, but it is set only in Step 4, which collects every persona's section and
checks the rules with it. Never set or change it here.

---

### Step 7 — System prompt for the personas

Give a persona its own file for a distinct role. Its own file replaces the server-wide file
named by `append_system_prompt_file`. Include the instructions to reply in Slack. Without them, a
persona may answer in its terminal, which nobody sees, instead of in Slack.

1. Read the template, `<package-root>/skills/EXAMPLE_CLAUDE.md`, and show it to
   the operator.
2. Ask what the personas should do. Keep persona-specific instructions in
   your Agent Instruction File (`CLAUDE.md` for Claude, `AGENTS.md` for Codex), or give that persona its own
   `append_system_prompt_file` in its persona entry, which replaces the
   server-wide file for it and is not added to it (see `docs/configuration.md`'s
   `### Persona fields`).
3. Write `$STATE_DIR/system-prompt.md` from the template, keeping its
   Communication and persona sections and adapting its Role section to the
   operator's answer.
4. Set `"append_system_prompt_file": "<path of that file>"` in `config.json`,
   keeping every other field. Show the operator the file and iterate until
   they are happy.

If your Agent Instruction File (`CLAUDE.md` for Claude, `AGENTS.md` for Codex) already tells each persona everything,
including to answer through the Slack `reply` tool, the operator can set
`"system_prompt_mode": "none"` instead: use your Agent Instruction File (`CLAUDE.md` for Claude, `AGENTS.md` for Codex) for those instructions and
`append_system_prompt_file` is ignored. If the operator skips this step, warn
them that personas may not answer in Slack.

Keep the shared or per-persona Operator Prompt File Agent-neutral, including
its instruction to send answers and questions through `reply`. Write an
optional per-persona file only in the state directory and only when chosen.
Describe the Agent's own instruction files to the operator; never generate,
copy or edit them in a working directory. Both prompt settings are server-wide
defaults. A persona can override each independently. Confirm config changes before the next launch. See
[Instruction edits and resume](../../docs/bots.md#instruction-edits-and-resume)
and Step 10 for timing.

---

### Step 8 — Verify agent-director is installed

```bash
agent-director version
```

If `agent-director` isn't on `PATH`, or is older than the version the server
needs, point the operator to the `install-cscb` skill
(`skills/install-cscb/SKILL.md` in the package), which checks the install with
`bun run install-check` and walks through the diagnosis. This release needs
agent-director 0.20.0 or later for server start (0.20.0-rc.N included); the current pair follows
[Upgrading to per-Bot Agent Delivery](../../docs/migration.md#upgrading-to-per-bot-agent-delivery).
A successful check with a note still does not admit server start; retained
Phase 1 pointers describe historical prerequisites and route onward there.
This wizard changes nothing in either runtime installation. The server registers its
agent-director template at start; an `ad-template-install` line in
`$STATE_DIR/startup-errors.log` means that failed.

---

### Step 9 — Check settings.json for orphan legacy hook entries (Claude Code's own)

This is Claude Code's own legacy-hook check, even when the wizard runs from
Codex. Check existing Claude settings only; a Codex operator need not create
Claude settings. Hosts that ran v0.5.x may have `PermissionRequest` or `PreToolUse`
`AskUserQuestion` entries in `~/.claude/settings.json` that point at `.sh`
files that no longer exist. They are harmless but stale.

```bash
jq '
  (.hooks.PermissionRequest // [] | map(select(.hooks[]?.command | strings | test("\\.sh$")))),
  (.hooks.PreToolUse // [] | map(select(.matcher == "AskUserQuestion" and (.hooks[]?.command | strings | test("\\.sh$")))))
' ~/.claude/settings.json 2>/dev/null
```

If either array is non-empty, show the operator the entries and advise removing
by hand any `PermissionRequest` entry whose `hooks[].command` ends in
`permission-relay.sh`, and any `PreToolUse` entry with
`matcher: "AskUserQuestion"` whose `hooks[].command` ends in `ask-relay.sh`.
Only the operator removes them; never clean them up automatically.

---

### Step 10 — How the change takes effect

If only the prompt file contents changed, there is no pending change and
no `reload-applied` line. Skip confirmation and explain the prompt timing below.

For configuration or credentials changes, use the server state from Step 3
and link to [Reload](../../docs/reload.md).

Earlier-release upgrade preparation follows the maintained joint procedure;
current-release refusal repair uses the ordinary confirmation below, without
installing a bridge. In both cases confirm only after reviewing all current
pending edits, not just Agent Delivery, and verify the applied outcome.

- **No last-applied record** (a fresh install): the first
  `claude-slack-channel-bots start` applies `config.json` as it stands. The
  operator starts it; you don't.
- **Server running:** within about 5 seconds the server writes
  `config.json.pending`, a preview of the change, and logs it in `server.log`.
  The operator reads it, including any `INVALID` or `DESTRUCTIVE:` line, then
  confirms by renaming `config.json.pending` to `config.json.apply`:

  ```bash
  cd "${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}"
  mv config.json.pending config.json.apply
  ```

  Successful activation applies the reviewed combination without a restart
  and logs `reload-applied`. Changed configuration, credentials, intent,
  persona identity or current membership/choices can supersede the review;
  reverting content cannot revive it. Read the new `config.json.pending`
  before confirming again. Do the rename yourself only
  when the operator explicitly directs you to, and then with absolute paths
  and no `cd`:

  ```bash
  mv "<state dir>/config.json.pending" "<state dir>/config.json.apply"
  ```
- **Record present, server stopped:** the next start runs the last-applied
  configuration, and the change (a new persona, a changed switch) stays
  pending. After recovery and current startup membership validation, read
  the fresh preview and confirm as above.

For explicit channel assignments, unchanged-value reassertions, replacement
retention, revision, cancellation and refresh, point the operator to
[Editing the configuration](../../docs/reload.md#editing-the-configuration).
The operator writes `config.json.request`; it changes intent only and does not replace the separate
operator-directed confirming rename. Never edit the authority or a fingerprint.

A change to the channel-mode switch from Step 4 applies in place: once
confirmed, it takes effect at once, from the next event, tool call, prompt and
notice, with no restart, and every session is kept. Its preview line reads
`server-wide setting channel_mode
changed: turns <mode> mode on, applied in place at once, from the next event,
tool call, prompt and notice, for …`, naming the mode it turns on and every
persona it affects. See `docs/channel-modes.md`'s `## Turning open mode on or off`.

Confirmed `stop_hook_bootstrap` changes, whether set on a persona or inherited
from the top level, also apply immediately to reminder checks and keep the
running session; no restart is needed. Agent Folder and model/effort changes
follow [Next-launch settings](../../docs/configuration.md#next-launch-settings).

A change to most other server-wide settings, such as `port`, is recorded when
confirmed and takes effect at the next server start (Step 6 says when the
reactions do; `docs/reload.md` `## When next-launch and server-wide
changes take effect`). On a running server, a confirmed change to
`append_system_prompt_file` or `system_prompt_mode` from Step 7 reaches each
Claude persona it affects at that persona's next launch, its instance kept,
subject to resume exceptions;
Codex receives changed instructions only at its next fresh Conversation.
A persona the same change adds launches with it. To carry it out sooner, after `reload-applied` the operator can run
`claude-slack-channel-bots clean_restart <bot>` from a terminal.
Prompt changes require no `clean_restart --server`. With `fresh_system_prompt` true,
Claude rereads the generated file at launch. Covered recovery retains the
generated text. For Claude with
`fresh_system_prompt` false, wait for a fresh conversation. An earlier-release
Claude conversation still reads the shared file when snapshots are off.
A restart can resume Codex with its saved instructions. Follow
[Reload](../../docs/reload.md#when-next-launch-and-server-wide-changes-take-effect)
and [Instruction edits and resume](../../docs/bots.md#instruction-edits-and-resume).

If a server restart is also needed, the operator runs
`claude-slack-channel-bots clean_restart --server` from a terminal.
It relaunches every persona. Never run it from a bot session because it
would end the session and leave the server down.

After the change is applied (a confirmation or a first start), confirm each
new persona came up: `server.log` has its `persona-start` line
(`[slack] persona-start: personas[<i>] "<name>" (key=<key>): bring-up starting`)
and no later line naming `(key=<key>)` with a failure class such as
`persona-credentials-…` or `persona-directory-…`. Or @mention it in one of its
channels and wait for its answer: in strict mode, a channel listed in its
`channels`; in open mode, a channel its app was invited to. In either
mode, a persona with DMs on can be DMed instead.

Complete [membership setup recording and readback](../debug-slack-channel-bots/SKILL.md#membership-setup-record-and-readback)
for each persona too: report `inventory.state` separately from `setup.state`,
with the recorded subscription evidence and reinstall status for its current app.
A reply does not prove complete inventory or verified subscription/reinstall
setup. Dry run verifies neither and starts no membership probes or retries.

```bash
grep -F 'persona-start:' "$STATE_DIR/server.log" | tail -n 20
grep -F '(key=<key>)' "$STATE_DIR/server.log" | tail -n 20
```

In open mode, the first event a persona hears from a channel logs its
`persona-open-channel` line, naming the channel. If a persona stays silent
in a channel its app was invited to, point to the debugging skill's entry
"A persona is silent in a channel its app was invited to".

---

### Step 11 — Summary

Report:

- Each persona's membership inventory state (`unverified`, `scanning`,
  `incomplete` or `complete`) and, separately, current-app setup state
  (`verified`, `missing-subscriptions`, `incomplete-reinstall` or `unknown`),
  with its recorded subscription evidence and reinstall status. State explicitly
  when no current-app record exists or a value remains unknown.

- The channel mode `config.json` holds (strict or open), and whether
  Step 4 changed it. A changed switch applies in place, at once, once
  confirmed (Step 10).
- Each persona added: name, selected Agent, key if known, credentials file present with mode 0600 or not, DMs and contact, shared channels with `delivery`, and required `permission_prompts` destination. Report the selected Agent Folder and whether the operator completed sign-in, without reading account credentials.
- When Step 4 changed the mode: the new mode, with channel choices and destination preserved.

- `append_system_prompt_file` configured, `system_prompt_mode: "none"`, or
  skipped.
- agent-director: installed (version) or missing.
- Claude Code's own settings.json orphan legacy hooks: absent, none, or found (needs operator cleanup).
- The next action from Step 10: start the server, or read and confirm
  `config.json.pending`. On a running server where Step 7 changed
  `append_system_prompt_file` or `system_prompt_mode`, use Step 10's
  Agent-qualified timing and link to
  [Instruction edits and resume](../../docs/bots.md#instruction-edits-and-resume).
  A content edit alone creates no pending change. Explain the next launch
  timing. Claude's resume exceptions include
  `fresh_system_prompt`; Codex needs a fresh Conversation for changed CSCB
  instructions. Give the operator the maintained procedure linked there.
- How to confirm each new persona came up (Step 10).

If a persona doesn't come up or doesn't answer, point the operator to
`debug-slack-channel-bots` (`/debug-slack-channel-bots` in Claude Code or
`$debug-slack-channel-bots` in Codex): `server.log` names the cause on the persona's
lines.

---

## Credentials command

The operator runs this one line in their own terminal (bash or zsh, on
linux-x64 or darwin-arm64), once the persona is declared in `config.json`
(5.10). Never paste a token into the chat. Before handing it over, replace
`<persona>` with the persona's name as `config.json` declares it, or its key.
Single-quote a name that holds anything but letters, digits and `_`
(`'Dev Bot'`); a single quote inside it is written `'\''`.

```bash
claude-slack-channel-bots credentials <persona>
```

Show it as one fenced block with the name filled in, and tell the operator to
copy only the line between the fences. It is one short line, so a copy from an
80-column terminal keeps it whole; if a copy arrives split over two lines,
have the operator type it instead.

It finds the persona by name or key in `config.json` as it stands, prints the
persona and the path of its `credentials_file`, and runs the package's
credentials script (`scripts/write-credentials.sh`) for that file, on the
operator's terminal or with piped standard input. A persona `config.json` doesn't declare, or a
`config.json` that can't be loaded, stops it before anything is asked. The
script:

- Turns off command tracing and automatic export first, then checks the path,
  then that `curl` is installed, before asking anything.
- If the file already exists, asks for `yes` to replace it. Anything else, an
  empty answer included, exits non-zero and leaves the file untouched.
- Reads the bot token, then the app-level token, without terminal echo.
  On a terminal an empty token answer asks again; with piped standard input an empty or missing token line fails validation.
- With piped input, send one value per line: `yes` only when the credentials file already exists, then the bot token, then the app-level token. Use a private local input source, never token values in command arguments or chat; see [the CLI reference](../../docs/cli.md#claude-slack-channel-bots-credentials).
- Checks that neither is empty, that `bot_token` starts with `xoxb-` and
  `app_token` with `xapp-`, and that each holds only letters, digits and
  dashes. A failure names the key and the rule, and nothing is sent to Slack.
- Validates `bot_token` with Slack `auth.test` and `app_token` with
  `apps.connections.open`, and prints `ok` or Slack's error code for each key
  (`unexpected response` when the code isn't plain letters, digits, `_` and
  `.`). A check passes only when the first field of Slack's reply is
  `"ok":true`. A check that can't reach Slack (30-second limit) fails and says
  so. A token reaches `curl` only on its standard input, never on a command
  line, and is never printed; `curl -q` ignores the operator's `~/.curlrc`.
- Only when both pass, writes the file: a JSON object with exactly
  `bot_token` and `app_token`, mode 0600 from creation whatever the umask,
  replaced in one step (a temporary file created with `mktemp` beside it, then
  renamed). The temporary file is removed on any failure or interrupt. If the
  target changed while it ran (it appeared, vanished, became or stopped being
  a symlink, or became a directory), nothing is written. It creates a missing
  parent directory, checks that the result is a regular file that isn't
  empty, and prints `Wrote <path> with mode 0600.`
- The rename replaces a symlink at the path with a regular file; the file the
  symlink pointed to keeps the old tokens.

It needs `curl`, `mktemp`, `mkdir`, `chmod`, `mv` and `rm`.

If validation fails:

- `invalid_auth` or `not_authed`: the wrong token was copied, or it was
  revoked. Copy it again from the app's settings (5.2).
- `not_allowed_token_type` on `apps.connections.open`: the token given as the
  app-level token isn't one; generate an app-level token.
- An app-level token without the `connections:write` scope, or an app that
  isn't installed to the workspace, also fails: fix it in the app's settings
  (5.2) and run the command again.
- `could not reach Slack`: check the network, then run it again.

The `debug-slack-channel-bots` skill covers the server-side lines for a
persona whose tokens Slack refuses (`persona-credentials-refused`).

Replacing an existing persona's file on a running server makes a pending
credentials change: the server writes `config.json.pending`, and the change
takes effect only once the operator confirms it (Step 10, `docs/reload.md`).

---

## Update and reinstall an existing app

For each persona's current app, follow these steps once as part of
[Upgrading from 0.18.x](../../docs/migration.md#upgrading-from-018x).
Later ordinary restarts need no further reinstall.

1. Add what the app lacks, as the shipped `slack-app-manifest.yml` names it:
   `member_joined_channel` and `channel_left` under **Event Subscriptions** →
   **Subscribe to bot events**, and `channels:read` for public channels and
   `groups:read` for private channels under **OAuth & Permissions** → **Bot
   Token Scopes** (or add them to the app's own manifest). Don't paste the
   shipped manifest over the app's own; see the
   [do-not-paste warning](../debug-slack-channel-bots/SKILL.md#the-message-archive-shows-channel-ids-re-install-each-app-to-gain-channelsread-and-groupsread).
   Include any other missing scopes identified in step 5.2 before reinstalling.
   **Recommended:** use step 5.2's configuration-token files and secrecy rules
   to call [`apps.manifest.export`](https://docs.slack.dev/reference/methods/apps.manifest.export/)
   with this app's `app_id`. Merge all missing scopes and events into that
   returned manifest. Set missing or disabled `settings.interactivity.is_enabled`
   and `settings.socket_mode_enabled` to `true` (see Slack's
   [settings reference](https://docs.slack.dev/reference/app-manifest/#settings)).
   Preserve all other exported settings, and call
   [`apps.manifest.update`](https://docs.slack.dev/reference/methods/apps.manifest.update/)
   with the same `app_id` and the complete edited manifest as a JSON string.
   Slack replaces the previous configuration; never send only the changes or
   substitute the shipped manifest for the export. Rotate on `token_expired`
   as in 5.2. Without a configuration token, make the same additions by hand
   in the settings above or the app's **App Manifest** editor.
2. Under **OAuth & Permissions**, choose **Reinstall to Workspace** once and
   complete it yourself: the reinstall stays manual. Slack explains
   [when changed scopes require reinstallation](https://docs.slack.dev/tools/node-slack-sdk/tutorials/local-development/).
   Thread following requires no separate scope or reinstall.
3. Once the persona is applied and running, follow the debug skill's
   [Membership setup record and readback](../debug-slack-channel-bots/SKILL.md#membership-setup-record-and-readback):
   read the authenticated installation IDs, inspect that exact app/workspace,
   record each subscription as `verified`, `missing` or `unknown` and reinstall
   as `complete`, `incomplete` or `unknown`, then read back both inventory and
   setup states with the recorded evidence. Evidence for another installation
   does not count. Leave anything uninspectable `unknown`; a successful scan,
   silence or one observed event never verifies setup.

The local record needs no new runtime credentials. Bot and app-level tokens go only into
5.11's terminal [Credentials command](#credentials-command); configuration and
refresh tokens use 5.2's terminal command. None goes into chat.

---

## Rotate a persona's tokens

To replace an existing persona's tokens (for example after regenerating them
in Slack), give the operator the [Credentials command](#credentials-command)
with that persona's name. It asks before replacing the file. If the
persona's `credentials_file` is a symlink, the command replaces the link with
a regular file and leaves the old tokens in the file it pointed to: tell the
operator to delete that file by hand afterwards. On a running server, the
server then writes `config.json.pending` naming the persona's credentials
change; once the operator confirms it by the rename (Step 10), only that
persona reconnects. No restart is needed. On a stopped server, the next start
reads the new file as it stands. See `docs/reload.md`.
