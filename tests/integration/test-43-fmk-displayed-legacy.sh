#!/usr/bin/env bash
# ci-requires: test-1
# Real legacy hooks and installed-module normalization for stop --stop-bots.
# No serving startup, permission relay or delivery compatibility is claimed.
set -euo pipefail
TEST_NAME="test-43-fmk-displayed-legacy"
SCENARIO_AD_START=0.17.0
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"
# shellcheck source=lib/displayed-states.sh
source "$(dirname "$0")/lib/displayed-states.sh"
run_displayed_states legacy
assert_no_server_tmux
assert_legacy_teardown_no_finished
assert_no_cscb_delete
echo "PASS: ${TEST_NAME}"
