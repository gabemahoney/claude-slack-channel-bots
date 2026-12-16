#!/usr/bin/env bash
# Real Codex + stub Claude, fake Slack; operator-only contained serving gate.
set -euo pipefail
TEST_NAME="test-78-fmk-real-codex-bot"
source "$(dirname "$0")/lib/scenario.sh"
source "$(dirname "$0")/lib/codex-bot-scenario.sh"
bot_prepare
bot_leg delivery-strict bot_delivery strict
bot_leg delivery-open bot_delivery open
bot_leg tools bot_tools
bot_leg files bot_files
bot_leg relay-allow bot_permission allow
bot_leg relay-deny bot_permission deny
bot_leg question bot_question
bot_leg schedule-interject bot_scheduled
bot_leg reminder bot_reminder
bot_leg reminder-opt-out bot_no_reminder
bot_leg instructions-shared bot_instruction shared
bot_leg instructions-own bot_instruction own
bot_leg instructions-agent bot_instruction agent
bot_leg restart-server bot_restart server
bot_leg mcp-recovery bot_mcp_recovery
bot_leg restart-clean bot_restart clean
bot_leg restart-stop-start bot_restart stop-start
bot_leg restart-death bot_restart death
bot_leg switch-claude bot_switch claude
bot_leg switch-codex bot_switch codex
bot_leg n3 bot_n3
bot_assert routing
stop_server --stop-bots
bot_assert guard
# These run in this entrypoint's own shell. scenario.sh also rechecks on EXIT.
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
bot_assert final
echo "PASS: ${TEST_NAME}"
