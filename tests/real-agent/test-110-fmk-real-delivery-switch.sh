#!/usr/bin/env bash
# SR-14.2: real-Claude multi-Held switch plus previous-session legacy sent head.
set -euo pipefail
TEST_NAME=test-110-fmk-real-delivery-switch
if [[ ! -f /etc/cscb-ci-image ]]; then
    printf 'FAIL: %s requires the CI image\n' "${TEST_NAME}" >&2
    exit 2
fi
source "$(dirname "$0")/burst-scenario.sh"
if [[ $# -eq 0 ]]; then burst_matrix switch; exit $?; fi
[[ $# -eq 1 && ( "$1" == multi-held || "$1" == legacy ) ]] || exit 2
source "${BURST_SUPPORT_DIR}/../integration/lib/scenario.sh"
source "${BURST_SUPPORT_DIR}/../integration/lib/real-scenario.sh"
source "${BURST_SUPPORT_DIR}/covered-custody.sh"
if [[ "$1" == multi-held ]]; then
    burst_prepare switch next_step
    burst_seed
    for n in 1 2 3; do burst_push "${n}"; done
    wait_until 60 'switch needs three real Held Pairs before its Launch' burst_ctl held
    burst_confirm typed
    # Configuration confirmation takes effect at the switching Launch. Recheck
    # all old Pairs while the native gate remains pending immediately before it.
    burst_ctl held
    burst_restart
    real_wait_delivery "${REAL_KEY}" 3
    real_wait_idle "${REAL_KEY}"
    wait_until 180 'old Pairs lack safe Finals, individual refusals and exact typed FIFO' burst_ctl typed
    burst_ctl typed-seed || fail 'Typed gate admission failed; never retried'
    wait_until 60 'Typed switch-back tool is not pending' burst_ctl typed-head
    burst_push 4
    wait_until 30 'switch back lacks a durably waiting Typed message' burst_ctl queued-return
    burst_confirm busy_send
    burst_ctl queued-return
    burst_restart
    real_wait_delivery "${REAL_KEY}" 4
    real_wait_idle "${REAL_KEY}"
    wait_until 180 'switch back changed Conversation or resent completed work' burst_ctl return
else
    burst_prepare legacy next_step
    # Controlled transport loss only: real production sent records are written
    # before these swallowed text/Enter calls. No queue record or receipt is injected.
    real_fault send-keys no_enter swallow 99999
    real_fault send-keys key=Enter swallow 99999
    for n in 1 2 3; do burst_push "${n}"; done
    wait_until 30 'previous-session case lacks a legacy sent head and waiting successors' burst_ctl legacy-before
    burst_confirm busy_send
    # Freeze production before clearing faults; resume_enabled=false selects a
    # new native Conversation, making the retained sent belong to the previous one.
    stop_server --stop-bots
    : > "${SCENARIO_AD_SHIM_LOG%.log}.faults"
    start_server --live
    burst_ctl server "${SERVER_PID}"
    real_wait_launch "${REAL_KEY}"
    real_wait_delivery "${REAL_KEY}" 3
    real_wait_idle "${REAL_KEY}"
    wait_until 180 'legacy previous-session head did not submit covered before its successors' burst_ctl legacy-final
fi
stop_server --stop-bots
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME} $1"
