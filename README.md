# Claude Slack Channel Bots

A single HTTP MCP server connects Slack apps to personas running on Claude Code or Codex. Choose Claude Code or Codex for each persona; one server can run both kinds of persona at the same time.

Each persona has its own Slack app and identity, Agent instance and working directory. With `dm.enabled: true`, it can also receive direct messages.

Each persona has a saved delivery choice for each channel; in both modes, its non-off applied channel choices determine listening. Each persona's tool calls act as that persona: in strict mode only in its configured non-off channels, in open mode in any channel ID it names, where the call goes to Slack, which decides. See [Channel modes](docs/channel-modes.md) and [Configuration](docs/configuration.md).

---

## Quick Start

Install [Bun](https://bun.sh) and check [Prerequisites](#prerequisites) first. Existing Bot installations follow [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery); for a first setup, use the order below. For installation problems, see [Troubleshooting](docs/troubleshooting.md#troubleshooting).

1. **Install the exact current pair:** follow steps 1–3 of [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery), using its no-Bots branch. Return here at step 2 before the first server start; that procedure installs the pinned package, so no second package installation is needed.

2. **Ensure the postinstall files exist:**

   With supported Bun, run `bun pm -g untrusted` and run `bun pm -g trust claude-slack-channel-bots` only if it lists the package. Trust is optional; the files on disk are the only pass criterion.

   The `0 scripts ran … already trusted` exit 1 is harmless and never a rollback trigger.

   If `config.json` or `~/.claude/slack-mcp.json` is missing, run:

   ```sh
   (cd "${BUN_INSTALL:-$HOME/.bun}/install/global/node_modules/claude-slack-channel-bots" && bun run postinstall)
   ```

   Re-check both files before proceeding. Both files present passes even if trust is unavailable or the global manifest has no trust entry.

   Postinstall creates skeleton config files in `~/.config/claude-slack-channel-bots/` (or `SLACK_STATE_DIR` when set and non-empty) and `~/.claude/slack-mcp.json`. For an installed copy, it links both `setup-slack-channel-bots` and `debug-slack-channel-bots` into `~/.claude/skills/` and `~/.agents/skills/`, keeping existing real files and directories.

3. **Run the setup skill:**

   In a Claude Code session, enter `/setup-slack-channel-bots`; in a Codex session, enter `$setup-slack-channel-bots`. These are session inputs. The [wizard](skills/setup-slack-channel-bots/SKILL.md) asks which Agent each new persona will run on, independently of the Agent hosting setup.

   Get an app configuration token at [Your Apps](https://api.slack.com/apps), under **Your App Configuration Tokens** → **Generate Token**, and let the coding agent create and configure each persona's Slack app from `slack-app-manifest.yml`, including its app and bot names. [Slack documents](https://docs.slack.dev/authentication/tokens/#configuration-tokens) this token as specific to one user and workspace, solely for the manifest APIs; it can manage that user's apps, including deleting them, and [expires after 12 hours with a refresh token for renewal](https://docs.slack.dev/app-manifests/configuring-apps-with-app-manifests/).

   The wizard's [Slack app step](skills/setup-slack-channel-bots/SKILL.md#52-slack-app-create-name-avatar-install) gives a no-echo terminal command for the configuration and refresh token files (mode 600), then creates one app per persona; creating the app by hand stays available as the fallback. You still upload its avatar, **Install to Workspace** for the `xoxb-` token, generate the `connections:write` app-level `xapp-` token and invite the app to channels in Slack. The wizard writes the persona in `config.json`; you write its bot and app-level tokens with the wizard's [credentials command](skills/setup-slack-channel-bots/SKILL.md#credentials-command), `claude-slack-channel-bots credentials <persona>`, in your own terminal (or with [piped input](docs/cli.md#claude-slack-channel-bots-credentials)). Every token goes only into its terminal command, never into the chat. On a running server, the wizard explains how to confirm the pending change (see [Changing the configuration](#changing-the-configuration)).

   An existing app needs one manifest update and reinstall; follow [Update and reinstall an existing app](skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app) for its current-app verification and readback.

4. **Or create your personas by hand:**

   Skip this step if the wizard created them. For one Slack app per persona, prefer the configuration token and coding agent path above; otherwise use **Create New App** → **From a manifest** with `slack-app-manifest.yml` as the manual fallback. List the personas in `config.json` and write each app's tokens to its own credentials file with the terminal credentials command, never into the chat. See [A first configuration](#a-first-configuration), and [Personas (config.json)](docs/configuration.md#personas-configjson) and [Credentials files](docs/configuration.md#credentials-files) for the full reference.

   For an existing app, use [Update and reinstall an existing app](skills/setup-slack-channel-bots/SKILL.md#update-and-reinstall-an-existing-app) to add any missing `reaction_added` and `reaction_removed` bot events and the `mpim:read` bot scope, then reinstall it; before the receiving persona's app has the reaction-event subscriptions in place, that persona gets no notices for reactions by people or other apps, though other personas served by this CSCB server deliberately using `react` still bring notices. See [Migration](docs/migration.md#migration) for existing-app instructions and [Reaction Notices](docs/bots.md#reaction-notices) for behavior.

5. **Start and verify:** once the postinstall file check, configuration, every Claude persona's explicit Agent Delivery choice and terminal-only credentials are complete, continue at step 4 of [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) for the first start and service checks.

---

## Prerequisites

- [Bun](https://bun.sh) `>= 1.4.1` (CSCB minimum)
- [Claude Code](https://claude.ai/code) 2.1.280 or later for the workers that run Claude personas, installed and authenticated: CSCB's supported minimum and the version the fleet runs. The `claude` on the workers' `PATH` must be Claude Code's native binary or a wrapper that `exec`s it. See [Troubleshooting](docs/troubleshooting.md#troubleshooting) for launches that stay `pending`.
- Codex Bots support Codex 0.179.0 or later, installed and authenticated. CSCB performs no runtime Codex version check. See [Running a Codex persona](docs/bots.md#running-a-codex-persona) for its Agent Folder and policies.
- [`agent-director`](https://github.com/gabemahoney/agent-director) 0.20.0 or later (release candidates 0.20.0-rc.N included) must be **installed system-wide** for server start and Bot Launches. Install agent-director 0.22.0 with this release and verify that exact version in the launcher environment. The bundled client is `agent-director@0.22.0`.

  Follow [Upgrading to per-Bot Agent Delivery](docs/migration.md#upgrading-to-per-bot-agent-delivery) for the coordinated installation and the [Handoff Binding precautions](docs/migration.md#rolling-back-with-a-handoff-binding) before [Downgrading to an earlier release](docs/migration.md#downgrading-to-an-earlier-release). Only hosts needing 0.18.x schema preparation also use [Upgrading from 0.18.x](docs/migration.md#upgrading-from-018x).

  Check with `bun run install-check`. A pass with a note still refuses server start. See [Checking your agent-director install](docs/agent-director.md#checking-your-agent-director-install).
- [tmux](https://github.com/tmux/tmux) 3.2 or later, with `remain-on-exit` off. agent-director runs it; CSCB starts no tmux process. agent-director does not depend on tmux's `base-index` or `pane-base-index`, so their values don't matter.
- Slack workspace admin access (to create and configure one Slack app per persona)

### Supported platforms (inherited from agent-director)

| Platform | Status |
|---|---|
| `linux-x64` | Supported |
| `darwin-arm64` (Apple Silicon Mac) | Supported |
| `linux-arm64` | **Not supported** by agent-director |
| `darwin-x64` (Intel Mac) | **Not supported** by agent-director |
| Windows | **Not supported** by agent-director |

Consult [agent-director's documentation](https://github.com/gabemahoney/agent-director) for the canonical platform support list. For installation or startup failures, see [Startup errors](docs/troubleshooting.md#startup-errors).

---

## A first configuration

`config.json` lives in `~/.config/claude-slack-channel-bots/` (or `SLACK_STATE_DIR`). This one runs one persona, `planner`, that receives every message in one channel and posts its permission prompts there:

```json
{
  "personas": [
    {
      "name": "planner",
      "agent": "claude",
      "credentials_file": "~/.config/claude-slack-channel-bots/planner-credentials.json",
      "working_directory": "~/projects/alpha",
      "agent_delivery": "typed",
      "channels": [
        { "id": "C0123456789", "delivery": "all" }
      ],
      "permission_prompts": "C0123456789"
    }
  ]
}
```

- `credentials_file` holds the persona's two Slack tokens. Write it with `claude-slack-channel-bots credentials planner` in your own terminal; it asks for the tokens and checks them with Slack.
- `working_directory` must exist; the persona's selected Agent runs there.
- `agent_delivery` is required on every Claude persona: choose `"typed"` or `"busy_send"`, with no default. Codex omits both `agent_delivery` and `busy_send_timing`. See [Agent Delivery](docs/configuration.md#personas-configjson) for their meanings.
- `channels` is the shared list in both modes, each entry choosing `off`, `mentions`, `all` or `thread_hybrid`; see [Delivery values in both modes](docs/channel-modes.md#delivery-values-in-both-modes) for their meaning. Invite the persona's Slack app to each channel it should serve.
- `permission_prompts` is where the persona's permission prompts and ordinary notices go: one of its channels, or `"dm"` with a `dm` section. See the [box-admin notice exceptions](docs/server-settings.md#server-wide-settings).

Replace the channel ID and paths with your own. [Configuration](docs/configuration.md) has every persona field and a complete example; [Channel modes](docs/channel-modes.md) covers open mode.

---

## Everyday use

| Command | What it does |
|---|---|
| `claude-slack-channel-bots start` | Starts the server in the background and brings up supported personas. |
| `claude-slack-channel-bots stop` | Stops the server. The bots keep running and are picked up by the next start. |
| `claude-slack-channel-bots stop --stop-bots` | Stops the server, then all configured bots, including refused ones, keeping their conversations for the next start. |
| `claude-slack-channel-bots clean_restart --server` | Restarts the server and supported bots. Conversations resume unless a [confirmed next-launch change](docs/reload.md#when-next-launch-and-server-wide-changes-take-effect) starts a persona fresh. Run it from a terminal, not from a bot. |
| `claude-slack-channel-bots clean_restart <bot> [<bot>…]` | Restarts supported named bots; the running server relaunches them. Naming the Bot you run it from can end the command during pause; Codex then needs the [health-check fallback](skills/debug-slack-channel-bots/SKILL.md#clean_restart-bot-the-named-bots). |
| `claude-slack-channel-bots credentials <persona>` | Writes one persona's credentials file from your terminal. |
| `claude-slack-channel-bots clear-latch <persona>` | Ends one persona's hold once a human has fixed its cause. |

[CLI Reference](docs/cli.md) has every option, output and exit code.

Talk to a persona in its channels or, when its `dm.enabled` is `true`, by direct message. When its Agent needs a tool approved, an **Allow** / **Deny** prompt is posted to its destination, its `permission_prompts` (see [Permission Relay](docs/bots.md#permission-relay)).

CSCB durably queues accepted messages for ordered, at-least-once delivery; an unconfirmed item may appear again. The bot answers with `reply`. See [How a persona receives messages](docs/bots.md#how-a-persona-receives-messages) for Typed and Busy Send delivery, and [delivery recovery](docs/troubleshooting.md#troubleshooting) for retained input.

### Changing the configuration

On a running server, saving `config.json` changes nothing yet. Within about 5 seconds the server writes a preview of the change to `config.json.pending`. Read it, then confirm it by renaming it:

```sh
cd "${SLACK_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/claude-slack-channel-bots}" && mv config.json.pending config.json.apply
```

The server applies it without a restart. Lines that start `DESTRUCTIVE:` name personas the change retires; their conversations are not resumed. [Reload](docs/reload.md) explains the preview and what each kind of change does.

---

## Documentation

| Page | Read it to |
|---|---|
| [Configuration](docs/configuration.md) | Write `config.json`: every persona field, credentials files and the load-time rules |
| [Server settings](docs/server-settings.md) | Set the server-wide settings, environment variables and `slack-mcp.json` |
| [Channel modes](docs/channel-modes.md) | Choose strict or open mode, use one shared channel list, and see who can reach a persona in open mode |
| [Reload](docs/reload.md) | Change the configuration of a running server and read its preview |
| [CLI Reference](docs/cli.md) | Look up a command's behaviour, output and exit codes |
| [What a bot can do](docs/bots.md) | Learn the bots' tools, how messages reach them, `/interject`, the permission relay and Slack reply reminders |
| [Scheduled Prompts](docs/scheduled-prompts.md) | Send prompts to bots on a schedule |
| [agent-director](docs/agent-director.md) | Check the agent-director install and size CSCB's agent-director timeout |
| [Troubleshooting](docs/troubleshooting.md) | Fix a persona that is silent or down, a notice, or a startup error |
| [Migration](docs/migration.md) | Install this release over an earlier one, including the [manual upgrade from 0.18.x](docs/migration.md#upgrading-from-018x), or roll it back |
| [CHANGELOG.md](https://github.com/gabemahoney/claude-slack-channel-bots/blob/main/CHANGELOG.md) | See what changed in each release |
| [CONTRIBUTING.md](https://github.com/gabemahoney/claude-slack-channel-bots/blob/main/CONTRIBUTING.md) | Work on CSCB itself |

The `debug-slack-channel-bots` skill, linked by postinstall into `~/.claude/skills/` and `~/.agents/skills/`, diagnoses a persona that is silent, down or refused: enter `/debug-slack-channel-bots` in a Claude Code session or `$debug-slack-channel-bots` in a Codex session.
