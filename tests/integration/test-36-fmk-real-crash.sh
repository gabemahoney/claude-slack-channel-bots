#!/usr/bin/env bash
# real native Claude; all state belongs to this container.
set -euo pipefail
TEST_NAME="test-36-fmk-real-crash"
source "$(dirname "$0")/lib/scenario.sh"
source "$(dirname "$0")/lib/real-scenario.sh"
CASE_ASSERT="${SCENARIO_FIXTURES}/real-case-assertions.ts"
case_assert() { bun "${CASE_ASSERT}" "$1" "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "${@:2}"; }
real_prepare
real_persona crash
real_write_config
real_start_stub
start_server --live
real_wait_launch "${REAL_KEY}"
CRASH_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${CRASH_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        real_fault send-keys send_mode=steer_turn delay=10000 1
        ;;
    not_covered)
real_fault send-keys key=Enter delay=10000 1
        ;;
esac
real_dm "${REAL_LABEL}" 'crash between text and Enter'
wait_until 180 'delayed Enter never reached' case_assert fault delay=10000
# Real SIGKILL of the server, not graceful stop or a simulated exit.
# A delayed covered child can outlive it: allow identical-pair repeats while
# requiring one receipted delivery and no duplicate native take-in.
CRASH_PID="$(server_pid)"
DOWN_SOCKETS="$(case_assert socket-tickets "${SCENARIO_SLACK_RECORD}" "${REAL_LABEL}")"
kill -KILL "${CRASH_PID}"
wait_until 30 'killed server remains live' _scenario_pid_gone "${CRASH_PID}"
CRASH_RESTART_MARK="$(date +%s%3N)"
start_server --live
real_wait_launch "${REAL_KEY}"
wait_until 60 'restarted server opened no new Slack socket after crash' case_assert socket-reopened "${SCENARIO_SLACK_RECORD}" "${REAL_LABEL}" "${DOWN_SOCKETS}"
real_dm "${REAL_LABEL}" 'after crash queued item'
if [[ "${CRASH_COVERAGE}" == covered ]]; then
    real_wait_delivery "${REAL_KEY}" 2 -- case_assert covered-crash-proof "${FAULT_MARK}" "${CRASH_RESTART_MARK}"
else
real_wait_delivery "${REAL_KEY}" 2
fi

case_assert launches
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME}"
