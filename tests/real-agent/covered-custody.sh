# Shared native setup/observer only. Entry scripts source guarded scenario.sh first.
custody_ctl() {
    require_ci_image custody_ctl
    require_scenario_home custody_ctl
    cscb_run bun "${CUSTODY_DRIVER}" "$1" "${REAL_KEY}" "${@:2}"
}

custody_prepare() {
    require_ci_image custody_prepare
    require_scenario_home custody_prepare
    CUSTODY_DRIVER="${SCENARIO_FIXTURES}/../../real-agent/covered-custody-driver.ts"
    export CUSTODY_DIR="${SCENARIO_ROOT}/custody"
    export CUSTODY_SHIM="${SCENARIO_AD_SHIM_LOG}"
    if [[ "$1" == current ]]; then
        # Move test-42's existing displayed-states.sh:71 fixture settings with
        # its idle_screen assertions. No new timer value or delivery override.
        # Write before real_prepare, which installs the native launch section.
        write_ad_settings --state idle_screen_timeout_seconds=2 --state needs_intelligence_timeout_seconds=30
        echo 'recorded: native current custody uses the existing test-42 displayed-state fixture timeouts (2s/30s)'
    fi
    real_prepare "${REAL_AGENT_CLAUDE_VERSION:-2.1.296}" mcp__custody_gate__hold \
        mcp__slack-channel-router__reply mcp__slack-channel-router__edit_message mcp__slack-channel-router__react
    real_persona "custody$1" 'Follow explicit gate requests exactly once without delegation. Wait for the tool result, then acknowledge OK and end the turn. Never retry a gate call. For other messages acknowledge OK. Follow explicit reply reminders.' '' busy_send
    real_write_config '{"queued_ack_reaction":"c8_queued","ack_reaction":"c8_done","stop_hook_bootstrap":true}'
    custody_ctl setup "$1"
    real_start_stub
    export CUSTODY_SLACK="${SCENARIO_SLACK_RECORD}"
    start_server --live
    custody_ctl server "${SERVER_PID}"
    real_wait_launch "${REAL_KEY}"
    wait_until 180 'seed native conversation is not ready' custody_ctl seed-ready
    custody_ctl seed || fail 'native seed admission failed; never retried'
    wait_until 180 'seed lacks a real pending tool and its authoritative AD observations' custody_ctl before
}

custody_push() {
    require_ci_image custody_push
    require_scenario_home custody_push
    local text ts
    text="$(jq -er --arg role "$1" '.[$role].text' "${CUSTODY_DIR}/setup.json")"
    ts="$(jq -er --arg role "$1" '.[$role].ts' "${CUSTODY_DIR}/setup.json")"
    real_dm "${REAL_LABEL}" "${text}" "${ts}"
}

custody_abandon_cli() {
    require_ci_image custody_abandon_cli
    require_scenario_home custody_abandon_cli
    local ts rc=0
    ts="$(jq -er '.head.ts' "${CUSTODY_DIR}/setup.json")"
    cscb_run "${SCENARIO_CLI}" abandon-message "${REAL_KEY}" "${ts}" < /dev/null \
        > "${CUSTODY_DIR}/cli.stdout" 2> "${CUSTODY_DIR}/cli.stderr" || rc=$?
    custody_ctl cli "$1" "${rc}"
}
