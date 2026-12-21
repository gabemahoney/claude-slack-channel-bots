## Unreleased

- Pin the published `agent-director@0.22.0-rc.2` client and matching CI runtime for Resume From Release; retain the existing compatibility floors.

- With [Handoff Restart](docs/cli.md#handoff-restart), a persona can continue another agent's Conversation while keeping its own Slack and agent-director identities. Use `clean_restart <bot> --from-agent <agent id>`. The `--from-agent` option is for Claude Code Personas, the only Personas this release supports.

  The CLI and server check the request before the CLI stops the bot. The server saves the one-time request to disk and can relaunch the persona in the other agent's Conversation even if the CLI exits. The CLI reports whether it saw the handoff complete.

  If the bot runs the command itself, stopping its session ends the CLI. Check `clean_restart.log` and the persona's original `agent-director get` record using the [handoff diagnostics](skills/debug-slack-channel-bots/SKILL.md#handoff-restart-results).
