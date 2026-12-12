# Shared contained setup for Tests 109/110. Entry scripts own the cases.
burst_require_image() {
    if [[ ! -f /etc/cscb-ci-image ]]; then
        printf 'FAIL: burst scenario requires the CI image\n' >&2
        exit 2
    fi
}
burst_require_image
BURST_SUPPORT_DIR="$(dirname "${BASH_SOURCE[0]}")"
burst_matrix() {
    # The coordinator has no scenario HOME. Each child leg sources scenario.sh
    # for its own guarded HOME/state; only image containment applies here.
    burst_require_image
    local mode="$1" timing launch leg rc result=0 logs
    # Pinned to deliveryFailureEvidence by the real-driver unit suite.
    local -r reasons='accepted-count-differs|audit-now-ready-after-deadline|audit-unavailable|duplicate-take-in|durable-receipt-mismatch|enter-only-recovery|inconsistent-delivery-measurement|invalid-delivery-timestamp|invalid-reminder-provenance|invalid-reminder-timestamp|missing-delivery-log|missing-exact-receipt|missing-fixed-parts|missing-receive-log|missing-shim-send|missing-state-start|negative-typing|no-unrefused-send|open-part|receipt-order|retyped|successor-send-order'
    logs="$(mktemp -d)"
    local -a names=() paths=()
    if [[ "${mode}" == burst ]]; then
        for timing in next_step after_turn; do
            for launch in fresh resume; do names+=("${timing}-${launch}"); done
        done
    else names=(multi-held legacy); fi
    for leg in "${names[@]}"; do
        rc=0
        paths+=("${logs}/${leg}")
        if [[ -n "${REAL_AGENT_EVIDENCE_DIR:-}" ]]; then
            mkdir -p "${REAL_AGENT_EVIDENCE_DIR}/${leg}"
            REAL_AGENT_EVIDENCE_DIR="${REAL_AGENT_EVIDENCE_DIR}/${leg}" bash "$0" "${leg}" > "${logs}/${leg}" 2>&1 || rc=$?
        else bash "$0" "${leg}" > "${logs}/${leg}" 2>&1 || rc=$?; fi
        if [[ -n "${REAL_AGENT_EVIDENCE_DIR:-}" ]]; then
            cp "${logs}/${leg}" "${REAL_AGENT_EVIDENCE_DIR}/${leg}/leg.log"
        fi
        # Permit leading NUL padding only for an anchored, known diagnostic.
        # Render it afresh; copy FAIL lines only when every character prints.
        LC_ALL=C.UTF-8 sed -nE \
            -e "s/^\x00*recorded: delivery diagnostic \{\"reason\":\"(${reasons})\"[,}].*$/recorded: delivery diagnostic {\"reason\":\"\1\"}/p" \
            -e '/^FAIL:/ {' -e '/^FAIL:[[:print:]]*$/ {p;b;}' \
            -e "c\\FAIL: ${leg}: failure line withheld (non-text bytes)" -e '}' "${logs}/${leg}"
        if [[ "${rc}" -ne 0 ]]; then result=1; fi
    done
    bun "${BURST_SUPPORT_DIR}/burst-reports.ts" "${mode}" "${paths[@]}" || result=1
    rm -rf "${logs}"
    [[ "${result}" -ne 0 ]] || echo "PASS: ${TEST_NAME}"
    return "${result}"
}
burst_ctl() {
    require_ci_image burst_ctl
    require_scenario_home burst_ctl
    cscb_run bun "${BURST_SUPPORT_DIR}/burst-driver.ts" "$1" "${REAL_KEY}" "${@:2}"
}
burst_push() {
    require_ci_image burst_push
    require_scenario_home burst_push
    local text ts
    text="$(jq -er --argjson n "$1" '.messages[$n-1].text' "${CUSTODY_DIR}/setup.json")"
    ts="$(jq -er --argjson n "$1" '.messages[$n-1].ts' "${CUSTODY_DIR}/setup.json")"
    real_dm "${REAL_LABEL}" "${text}" "${ts}"
}
burst_prepare() {
    require_ci_image burst_prepare
    require_scenario_home burst_prepare
    local mode="$1" timing="$2" delivery=busy_send resume=true
    export BURST_TIMING="${timing}"
    export CUSTODY_DIR="${SCENARIO_ROOT}/custody" CUSTODY_SHIM="${SCENARIO_AD_SHIM_LOG}"
    export CSCB_RECEIPT_AUDIT_MODE=exact-one-take-in
    real_prepare "${REAL_AGENT_CLAUDE_VERSION:-2.1.296}" mcp__custody_gate__hold 'Bash(printf burst-start)' \
        mcp__slack-channel-router__reply mcp__slack-channel-router__edit_message mcp__slack-channel-router__react
    custody_disable_auto_background
    if [[ "${mode}" == legacy ]]; then delivery=typed; resume=false; fi
    real_persona burst 'Follow explicit sequential tool requests exactly once in the requested order. Keep the requested tool sequence running when new messages arrive. A tool result asking you to end does not override the requested sequence. Never delegate, parallelize, background or retry a gate call, including after interruption or resume. Otherwise acknowledge OK and end the turn. Follow explicit reply reminders.' '' "${delivery}"
    if [[ "${delivery}" == busy_send ]]; then
        jq --arg timing "${timing}" '. + {busy_send_timing:$timing}' "${REAL_PERSONAS}" > "${REAL_PERSONAS}.tmp"
        mv "${REAL_PERSONAS}.tmp" "${REAL_PERSONAS}"
    fi
    real_write_config "$(jq -cn --argjson resume "${resume}" '{resume_enabled:$resume,session_restart_delay:1}')"
    burst_ctl setup "${mode}" "${timing}"
    real_start_stub
    start_server --live
    burst_ctl server "${SERVER_PID}"
    real_wait_launch "${REAL_KEY}"
}
burst_seed() {
    require_ci_image burst_seed
    require_scenario_home burst_seed
    wait_until 60 'burst seed lacks native admission' burst_ctl ready
    burst_ctl seed || fail 'burst seed admission failed; never retried'
    wait_until 60 'burst lacks a pending native MCP barrier' burst_ctl before
}
burst_confirm() {
    require_ci_image burst_confirm
    require_scenario_home burst_confirm
    local after="$1"
    jq --arg delivery "${after}" --arg timing "${BURST_TIMING}" '
        .personas[0].agent_delivery=$delivery |
        if $delivery == "busy_send" then .personas[0].busy_send_timing=$timing
        else del(.personas[0].busy_send_timing) end
    ' "${SLACK_STATE_DIR}/config.json" > "${SCENARIO_ROOT}/burst-config.json"
    cat "${SCENARIO_ROOT}/burst-config.json" | write_config
    wait_until 30 'switch preview missing' test -s "${SLACK_STATE_DIR}/config.json.pending"
    grep -q 'agent_delivery changed from' "${SLACK_STATE_DIR}/config.json.pending" || fail 'switch preview lacks agent_delivery change'
    mv "${SLACK_STATE_DIR}/config.json.pending" "${SLACK_STATE_DIR}/config.json.apply"
    wait_until 30 'switch confirmation did not apply' test ! -e "${SLACK_STATE_DIR}/config.json.apply"
    configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" applied \
        || fail 'switch applied record differs'
}
burst_restart() {
    require_ci_image burst_restart
    require_scenario_home burst_restart
    cscb_run env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA -u SLACK_DRY_RUN \
        "${SCENARIO_CLI}" clean_restart "${REAL_KEY}" > "${SCENARIO_ROOT}/burst-restart.out" 2>&1 \
        || fail 'named-Bot switching Launch failed'
    _scenario_cscb_after || fail 'switch caller provenance capture failed'
    real_wait_launch "${REAL_KEY}"
}
