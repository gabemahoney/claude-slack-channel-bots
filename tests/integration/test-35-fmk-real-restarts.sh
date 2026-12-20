#!/usr/bin/env bash
# real native Claude; all state belongs to this container.
set -euo pipefail
TEST_NAME="test-35-fmk-real-restarts"
source "$(dirname "$0")/lib/scenario.sh"
source "$(dirname "$0")/lib/real-scenario.sh"
CASE_ASSERT="${SCENARIO_FIXTURES}/real-case-assertions.ts"
case_assert() { bun "${CASE_ASSERT}" "$1" "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "${@:2}"; }
real_prepare
real_persona restarts
real_write_config '{"session_restart_delay":0}'
real_start_stub
sha256sum "${REAL_CLAUDE}" "${HOME}/.claude/settings.json" > "${SCENARIO_ROOT}/native-before.sha256"
start_server --live
real_wait_launch "${REAL_KEY}"
COUNT=0
MODE_COUNT=0
for mode in restart resume fresh upgrade; do
    real_wait_idle "${REAL_KEY}"
    if [[ "${mode}" == fresh || "${mode}" == upgrade ]]; then
        RESUME=true
        if [[ "${mode}" == fresh ]]; then RESUME=false; fi
        real_write_config "{\"resume_enabled\":${RESUME},\"session_restart_delay\":0}"
        wait_for_file "${SLACK_STATE_DIR}/config.json.pending" 30 'resume setting not previewed'
        mv "${SLACK_STATE_DIR}/config.json.pending" "${SLACK_STATE_DIR}/config.json.apply"
        wait_until 30 'resume setting not applied' configuration_applied_is "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" resume_enabled "${RESUME}"
        configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" applied \
            || fail 'resume confirmation did not preserve reviewed bytes and applied configuration'
    fi
    # Block a pending head so the lifecycle transition really is mid-queue.
RESTART_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${RESTART_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        real_fault send-keys send_mode=steer_turn cant-send=held_count 2
        ;;
    not_covered)
    real_fault send-keys no_enter swallow 1
        ;;
esac
    for n in {1..3}; do real_dm "${REAL_LABEL}" "${mode} item ${n}"; done
    MODE_COUNT=$((MODE_COUNT+1))
    wait_until 180 'lifecycle items not accepted' case_assert accepted "$((COUNT+3))"
    if [[ "${RESTART_COVERAGE}" == covered ]]; then
        wait_until 180 'this lifecycle head refusal not consumed' case_assert covered-refusal-fault "${FAULT_MARK}" 1
        wait_until 180 'old covered head fault not consumed' case_assert fault cant-send=held_count "${MODE_COUNT}"
    else
    wait_until 180 'old head fault not consumed' case_assert no-enter-fault "${MODE_COUNT}"
    fi
    case_assert open "$((COUNT+1))"
    OLD_SESSION="$(real_ad get --instance-id "$(real_instance "${REAL_KEY}")" | jq -r .session_id)"
    [[ -n "${OLD_SESSION}" && "${OLD_SESSION}" != null ]] || fail 'old conversation was not reported by AD'
    if [[ "${mode}" == upgrade ]]; then stop_server; else stop_server --stop-bots; fi
    # Capture after stop so a connection racing shutdown is historical too.
    CONNECTION_LINE_BASE="$(wc -l < "${SLACK_STATE_DIR}/server.log")"
    if [[ "${mode}" == upgrade ]]; then
        ad_store_edit "UPDATE spawns SET labels = json_remove(labels, '$.tag_prompt'), row_version = row_version + 1 WHERE instance_id = '$(real_instance "${REAL_KEY}")'" >/dev/null
    fi
    start_server --live
    REPLACED_SESSION=''
    if [[ "${mode}" == fresh || "${mode}" == upgrade ]]; then REPLACED_SESSION="${OLD_SESSION}"; fi
    real_wait_launch "${REAL_KEY}" "${REPLACED_SESSION}" "${CONNECTION_LINE_BASE}"
    NEW_SESSION="$(real_ad get --instance-id "$(real_instance "${REAL_KEY}")" | jq -r .session_id)"
    if [[ "${mode}" == resume ]]; then [[ "${NEW_SESSION}" == "${OLD_SESSION}" ]] || fail 'resume changed conversation'; fi
    if [[ "${mode}" == fresh || "${mode}" == upgrade ]]; then [[ "${NEW_SESSION}" != "${OLD_SESSION}" ]] || fail 'replacement kept old conversation'; fi
    COUNT=$((COUNT+3))
    real_wait_delivery "${REAL_KEY}" "${COUNT}"
done
case_assert launches resume
sha256sum -c "${SCENARIO_ROOT}/native-before.sha256"
echo 'recorded: native binary and scenario operator settings unchanged across launch/resume/replacement'

# b.a4n: real AD pause/resume and native receipts, with the production grace.
# One full default grace is shared by the long-down proof; the other legs
# recover immediately or select zero. No native timer override is installed.
GRACE_S="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" DEFAULT_MESSAGES_WAITING_GRACE_PERIOD)"
# Keep the notice count tied to the one original, rather than a bot reply
# nudge becoming a second waiting item. This is the existing live opt-out.
real_write_config '{"resume_enabled":true,"session_restart_delay":0,"stop_hook_bootstrap":false}'
wait_for_file "${SLACK_STATE_DIR}/config.json.pending" 30 'grace reminder opt-out not previewed'
mv "${SLACK_STATE_DIR}/config.json.pending" "${SLACK_STATE_DIR}/config.json.apply"
wait_until 30 'grace reminder opt-out not recorded' configuration_applied_is "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" stop_hook_bootstrap false
real_wait_delivery "${REAL_KEY}" "${COUNT}"
grace_posts() {
    [[ -f "${SCENARIO_SLACK_RECORD:-}" && -r "${SCENARIO_SLACK_RECORD:-}" ]] || fail 'grace notice evidence is missing or unreadable'
    slack_stub_records api "label=${REAL_LABEL}" method=chat.postMessage answer=ok \
        | jq -sc --argjson mark "${GRACE_MARK}" '[.[] | select(.seq > $mark and (.text | contains("*Messages waiting*")))]'
}
grace_count() {
    local count
    count="$(grace_posts | jq length)" || return
    [[ "${count}" == "$1" ]]
}
grace_retry_settled() {
    local armed stopped
    armed="$(last_log_line "${GRACE_ARM_HEAD}")"
    stopped="$(last_log_line "${GRACE_STOP_HEAD}")"
    [[ -z "${armed}" ]] || { [[ -n "${stopped}" ]] && (( stopped > armed )); }
}
GRACE_ARM_HEAD="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" unavailableRetryArmedHead "${REAL_KEY}")"
GRACE_STOP_HEAD="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" unavailableRetryStoppedHead "${REAL_KEY}")"
GRACE_RETRY_WAIT_S="$(( $(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" UNAVAILABLE_RETRY_BASE_S) + 30 ))"
grace_pause() {
    # Launch recovery is independent of session_restart_delay. End the worker
    # only after the latest arm's stop, including after the zero-grace restart.
    wait_until "${GRACE_RETRY_WAIT_S}" 'launch retry did not settle before grace pause' grace_retry_settled
    real_wait_idle "${REAL_KEY}"
    real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/grace-up.json"
    bun "${SCENARIO_FIXTURES}/real-observations.ts" capture-life "${SCENARIO_ROOT}/grace-up.json" > "${SCENARIO_ROOT}/grace-life.json"
    real_ad_input pause "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/grace-pause.json"
    real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/grace-down.json"
    jq -e '.state=="ended"' "${SCENARIO_ROOT}/grace-down.json" > /dev/null || fail 'grace bot did not end after our pause'
    bun "${SCENARIO_FIXTURES}/real-observations.ts" wait-life-exit "${SCENARIO_ROOT}/grace-life.json"
    GRACE_CONNECTION_LINE_BASE="$(wc -l < "${SLACK_STATE_DIR}/server.log")"
    GRACE_MARK="$(slack_post_mark)"
}
grace_resume() {
    real_ad resume --instance-id "$(real_instance "${REAL_KEY}")" --delivery busy_send > "${SCENARIO_ROOT}/grace-resume.json"
    real_wait_launch "${REAL_KEY}" '' "${GRACE_CONNECTION_LINE_BASE}"
    real_wait_delivery "${REAL_KEY}" "${COUNT}"
}
grace_notice() {
    local post channel
    post="$(grace_posts)" || fail 'cannot read grace notice evidence'
    [[ "$(jq length <<< "${post}")" == 1 ]] || fail 'grace notice missing or duplicated'
    channel="$(jq -er '.[0].channel | select(startswith("D"))' <<< "${post}")" || fail 'grace notice missed the DM destination'
    slack_wait_messages_waiting "${REAL_LABEL}" "${channel}" "${GRACE_MARK}" "${REAL_NAME}" "${REAL_KEY}" 1 \
        > "${SCENARIO_ROOT}/grace-notice.json"
}
grace_pause
SHORT_START="$(_scenario_now_ms)"
real_dm "${REAL_LABEL}" 'grace short restart original'
COUNT=$(( COUNT + 1 ))
wait_until 30 'short-restart original was not accepted' case_assert accepted "${COUNT}"
grace_count 0 || fail 'default grace posted immediately'
grace_resume
(( $(_scenario_now_ms) - SHORT_START < GRACE_S * 1000 )) || fail 'short recovery did not complete inside the default grace'
grace_count 0 || fail 'short native recovery posted Messages waiting'

grace_pause
LONG_START="$(_scenario_now_ms)"
real_dm "${REAL_LABEL}" 'grace long down original'
COUNT=$(( COUNT + 1 ))
wait_until 30 'long-down original was not accepted' case_assert accepted "${COUNT}"
EARLY_WAIT_S="$(( (GRACE_S * 1000 - ($(_scenario_now_ms) - LONG_START) - 1000) / 1000 ))"
(( EARLY_WAIT_S > 0 )) || fail 'acceptance exhausted the early grace observation window'
sleep "${EARLY_WAIT_S}"
grace_count 0 || fail 'Messages waiting posted before a full grace after acceptance'
wait_until 31 'Messages waiting missing after the default grace' grace_count 1
grace_notice
sleep 2
grace_count 1 || fail 'long-down grace notice repeated on another engine poll'
grace_resume
grace_count 1 || fail 'native recovery repeated the posted grace notice'

# Confirm zero, then restart so the server-wide setting is actually in force.
real_write_config '{"resume_enabled":true,"session_restart_delay":0,"stop_hook_bootstrap":false,"messages_waiting_grace_period":0}'
wait_for_file "${SLACK_STATE_DIR}/config.json.pending" 30 'zero grace not previewed'
mv "${SLACK_STATE_DIR}/config.json.pending" "${SLACK_STATE_DIR}/config.json.apply"
wait_until 30 'zero grace not recorded' configuration_applied_is "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" messages_waiting_grace_period 0
stop_server
GRACE_SERVER_CONNECTION_LINE_BASE="$(wc -l < "${SLACK_STATE_DIR}/server.log")"
start_server --live
real_wait_launch "${REAL_KEY}" '' "${GRACE_SERVER_CONNECTION_LINE_BASE}"
grace_pause
real_dm "${REAL_LABEL}" 'grace zero original'
COUNT=$(( COUNT + 1 ))
wait_until 30 'zero-grace original was not accepted' case_assert accepted "${COUNT}"
wait_until 10 'zero grace did not post at the next delivery observation' grace_count 1
grace_notice
grace_resume
grace_count 1 || fail 'zero grace notice repeated after native recovery'
echo 'recorded: Messages waiting default short-restart silence, once after default grace, and immediate zero; each original has native receipt-backed delivery'

real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME}"
