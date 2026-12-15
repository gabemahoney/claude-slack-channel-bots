#!/usr/bin/env bash
# ci-requires: test-1
# b.iy3 current AD contract: real hook-driven idle screen and aged permission
# requests, production delivery receipt extension and permission Slack posts.
# Also covers a subagent request surviving the main Stop within one tick.
set -euo pipefail
TEST_NAME="test-42-fmk-displayed-current"
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"
# A child owns one complete timing scenario, including its cleanup trap.
# External Bash preserves errexit even while the parent collects its status.
if [[ "${1:-}" == --held-idle ]]; then
    (( $# == 2 )) || fail 'held-idle child requires one timing'
    case "$2" in next_step|after_turn) ;; *) fail 'unknown held-idle timing' ;; esac
    # shellcheck source=lib/covered-regressions.sh
    source "$(dirname "$0")/lib/covered-regressions.sh"
    run_covered_regression "held-idle-$2"
    [[ -z "${COV_IDLE_FAILURES:-}" ]] || fail "covered idle missing stuck alert:${COV_IDLE_FAILURES}"
    assert_no_server_tmux
    assert_no_cscb_include_finished
    assert_no_cscb_delete
    printf 'recorded: covered idle child passed timing=%s\n' "$2"
    exit 0
fi
(( $# == 0 )) || fail 'unknown Test 42 arguments'
# shellcheck source=lib/displayed-states.sh
source "$(dirname "$0")/lib/displayed-states.sh"
run_displayed_states current
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
# A separate covered counterpart follows every unchanged Typed oracle.
# shellcheck source=lib/covered-regressions.sh
source "$(dirname "$0")/lib/covered-regressions.sh"
run_covered_regression current-state
covered_regression_run_idle_timings "${BASH_SOURCE[0]}"
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete

echo "PASS: ${TEST_NAME}"
