#!/usr/bin/env bash
# Moved test-69 retained AD copy claim; heavy native lane only.
set -euo pipefail
TEST_NAME="test-106-fmk-real-covered-abandon"
source "$(dirname "$0")/../integration/lib/scenario.sh"
source "$(dirname "$0")/../integration/lib/real-scenario.sh"
source "$(dirname "$0")/covered-custody.sh"
custody_prepare abandon
custody_push head
custody_push successor
wait_until 60 'abandoned head lacks actual non-Final custody while the seed tool is held' custody_ctl held
custody_abandon_cli first
wait_until 15 'abandonment Slack surface proof failed (notice variant/count/routing or reaction)' custody_ctl surface
custody_ctl release seed
wait_until 180 'successor lacks bound AD Final and exactly one own native intake' custody_ctl final successor
wait_until 180 'successor and reminder work did not become quiescent' custody_ctl quiet
custody_ctl abandoned complete
# Real serving restart; only a new post-stop MCP connection can finish this wait.
stop_server
CONNECTION_LINE_BASE="$(wc -l < "${SLACK_STATE_DIR}/server.log")"
start_server --live
custody_ctl server "${SERVER_PID}"
real_wait_launch "${REAL_KEY}" '' "${CONNECTION_LINE_BASE}"
wait_until 180 'reconnected native conversation did not become quiescent' custody_ctl quiet
custody_ctl abandoned reconnected
custody_abandon_cli again
stop_server --stop-bots
custody_ctl abandoned stopped
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME}"
