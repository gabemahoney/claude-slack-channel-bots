#!/usr/bin/env bash
# SR-14.3: both timings, both fresh/resumed; native MCP barrier, three Held Pairs.
set -euo pipefail
TEST_NAME=test-109-fmk-real-burst
if [[ ! -f /etc/cscb-ci-image ]]; then
    printf 'FAIL: %s requires the CI image\n' "${TEST_NAME}" >&2
    exit 2
fi
source "$(dirname "$0")/burst-scenario.sh"
if [[ $# -eq 0 ]]; then burst_matrix burst; exit $?; fi
[[ $# -eq 1 && "$1" =~ ^(next_step|after_turn)-(fresh|resume)$ ]] || exit 2
TIMING="${1%-*}" LAUNCH="${1##*-}"
source "${BURST_SUPPORT_DIR}/../integration/lib/scenario.sh"
source "${BURST_SUPPORT_DIR}/../integration/lib/real-scenario.sh"
source "${BURST_SUPPORT_DIR}/covered-custody.sh"
burst_prepare burst "${TIMING}"
if [[ "${LAUNCH}" == resume ]]; then
    real_prove_resume "${REAL_KEY}" busy_send server-start "${TIMING}"
    burst_ctl server "${SERVER_PID}"
fi
burst_seed
for n in 1 2 3; do burst_push "${n}"; done
wait_until 60 'all three burst Pairs were not found Held inside the same pending tool' burst_ctl held
burst_ctl release seed
wait_until 60 'burst running turn did not continue to its next native tool' burst_ctl head
burst_ctl release head
real_wait_delivery "${REAL_KEY}" 3
real_wait_idle "${REAL_KEY}"
wait_until 180 'burst was not taken in once at the selected common hand-over' burst_ctl final
stop_server --stop-bots
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME} ${TIMING}-${LAUNCH}"
