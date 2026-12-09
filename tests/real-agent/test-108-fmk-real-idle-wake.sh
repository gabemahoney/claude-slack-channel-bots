#!/usr/bin/env bash
# b.5vn idle-delivery gate, heavy native lane only. 108 is the next free
# non-AI scenario number after 107 (111+ are the existing AI criteria).
# User's pass rule: "under any timing, a message to an idle bot is delivered as soon as it arrives, and that arrival is what wakes the bot; it must not wait for a launch, a tool boundary or any other event."
set -euo pipefail

# A failure in one HOME must not hide either timing or the other HOME verdict.
if [[ $# -eq 0 ]]; then
    logs="$(mktemp -d)"
    trap 'rm -rf "${logs}"' EXIT
    result=0
    for timing in next_step after_turn; do
        for directory in pristine setgid; do
            rc=0
            if [[ -n "${REAL_AGENT_EVIDENCE_DIR:-}" ]]; then
                mkdir -p "${REAL_AGENT_EVIDENCE_DIR}/${timing}-${directory}"
                REAL_AGENT_EVIDENCE_DIR="${REAL_AGENT_EVIDENCE_DIR}/${timing}-${directory}" \
                    bash "$0" "${timing}" "${directory}" > "${logs}/${timing}-${directory}" 2>&1 || rc=$?
            else
                bash "$0" "${timing}" "${directory}" > "${logs}/${timing}-${directory}" 2>&1 || rc=$?
            fi
            if [[ "${rc}" -ne 0 ]]; then result=1; fi
        done
    done
    bun "$(dirname "$0")/test-108-idle-wake-reports.ts" \
        "${logs}/next_step-pristine" "${logs}/next_step-setgid" \
        "${logs}/after_turn-pristine" "${logs}/after_turn-setgid" || result=1
    [[ "${result}" -ne 0 ]] || echo 'PASS: test-108-fmk-real-idle-wake'
    exit "${result}"
fi
[[ $# -eq 2 ]] || exit 2
TIMING="$1" DIRECTORY="$2"
[[ "${TIMING}" == next_step || "${TIMING}" == after_turn ]] || exit 2
[[ "${DIRECTORY}" == pristine || "${DIRECTORY}" == setgid ]] || exit 2
TEST_NAME=test-108-fmk-real-idle-wake
source "$(dirname "$0")/../integration/lib/scenario.sh"
source "$(dirname "$0")/../integration/lib/real-scenario.sh"
export SCENARIO_AD_ROOT SCENARIO_AD_SHIM_LOG
IDLE_WAKE="$(dirname "$0")/test-108-idle-wake.ts"
real_prepare
real_persona idlewake 'Acknowledge every relayed message with OK and end your turn. Use no tools.' '' busy_send
jq --arg timing "${TIMING}" '. + {busy_send_timing:$timing}' "${REAL_PERSONAS}" > "${REAL_PERSONAS}.tmp"
mv "${REAL_PERSONAS}.tmp" "${REAL_PERSONAS}"
IDLE_OVERRIDES=(delivery_stuck_after_ms=3000)
IDLE_TIMER_BLOCK="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" testTimerOverridesBlock "${IDLE_OVERRIDES[@]}")"
IDLE_STUCK_MS="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" effectiveTestTimer delivery_stuck_after_ms "${IDLE_OVERRIDES[@]}")"
OVERRIDES_LINE="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" buildTestTimerOverridesLine "${IDLE_OVERRIDES[@]}")"
OVERRIDES_STEM="$(overrides_stem "${OVERRIDES_LINE}")"
printf 'recorded: idle wake effective delivery_stuck_after_ms=%s\n' "${IDLE_STUCK_MS}"
real_write_config "$(jq -cn --argjson timers "${IDLE_TIMER_BLOCK}" '{test_timer_overrides:$timers}')"
# Persona notices resolve the configured contact DM, independently of the
# inbound DM used by real_dm. Assert the intent from this leg's written config.
jq -e --arg name "${REAL_NAME}" --arg contact "${REAL_USER}" '
    [.personas[] | select(.name == $name)] as $own |
    ($own | length) == 1 and $own[0].permission_prompts == "dm" and
    $own[0].dm.enabled == true and $own[0].dm.contact == $contact
' "${SLACK_STATE_DIR}/config.json" > /dev/null || fail 'idle wake precondition=persona-contact-DM-destination'

# The scenario library has installed AD, but no bot has launched. The random
# launch-token subdirectory is unknowable until spawn; seed only launch, as Q2
# permits. No operator HOME or AD state is used.
mkdir -p "${SCENARIO_AD_ROOT}/launch"
if [[ "${DIRECTORY}" == setgid ]]; then
    chmod 2775 "${HOME}"
    chmod 2755 "${HOME}/.config"
    chmod 2700 "${SCENARIO_AD_ROOT}/launch"
else
    chmod 0700 "${SCENARIO_AD_ROOT}/launch"
fi
bun "${IDLE_WAKE}" modes "${DIRECTORY}"
real_start_stub
export SCENARIO_SLACK_RECORD
TS="$(date +%s.%6N)"
printf '%s\n' "${TS}" > "${SCENARIO_ROOT}/idle-ts"
# Keep the same metadata reader alive from before launch through the measured
# window. A post-DM fresh SQLite open must not race launch/send WAL activity.
OBSERVER_LOG="${SCENARIO_ROOT}/idle-observer.log"
bun "${IDLE_WAKE}" observe "${REAL_KEY}" "${TIMING}" "${DIRECTORY}" > "${OBSERVER_LOG}" 2>&1 &
OBSERVER_PID=$!
track_pid "${OBSERVER_PID}"
idle_observer_ready() {
    if [[ -s "${SCENARIO_ROOT}/idle-precondition-failure.json" ]] || ! kill -0 "${OBSERVER_PID}" 2>/dev/null; then
        cat "${OBSERVER_LOG}"
        fail 'idle wake observer precondition failed (see named precondition above)'
    fi
    [[ -s "${SCENARIO_ROOT}/$1.json" ]]
}
wait_until 10 'idle wake precondition=metadata-reader-ready deadline' idle_observer_ready idle-reader-ready
start_server --live
expect_one_overrides_line 'idle wake' 0 15
real_wait_launch "${REAL_KEY}"
printf 'ready\n' > "${SCENARIO_ROOT}/idle-launch-ready"
# The observer re-reads AD once now, validates each idle precondition by name,
# and waits for its matching SessionStart record before authorizing this DM.
wait_until 10 'idle wake precondition=AD-idle-baseline deadline' idle_observer_ready idle-ready
real_dm "${REAL_LABEL}" 'IDLE-WAKE-HEAD: Acknowledge OK. Use no tools.' "${TS}"
# Only record reads follow the single DM: no terminal input, tools, faults,
# force, sweep, relaunch or retry. Observer has a 30 s admission cap, the
# unchanged 10 s send-to-handover bound, and 5 s for journal/alert publication.
rc=0
wait "${OBSERVER_PID}" || rc=$?
cat "${OBSERVER_LOG}"
if [[ "${rc}" -eq 0 ]]; then
    # The wake verdict is already frozen. Now require ordinary native take-in
    # and turn completion before teardown/accounting; these later reads can
    # neither rescue nor change the measured send-to-handover result.
    real_wait_delivery "${REAL_KEY}" 1
    real_wait_idle "${REAL_KEY}"
fi
real_finish "${REAL_KEY}"
exit "${rc}"
