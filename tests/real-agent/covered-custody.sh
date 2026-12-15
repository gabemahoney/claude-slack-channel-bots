# Shared native setup/observer only. Entry scripts source guarded scenario.sh first.
custody_ctl() {
    require_ci_image custody_ctl
    require_scenario_home custody_ctl
    cscb_run bun "${CUSTODY_DRIVER}" "$1" "${REAL_KEY}" "${@:2}"
}

custody_disable_auto_background() {
    require_ci_image custody_disable_auto_background
    require_scenario_home custody_disable_auto_background
    # Wrap the actual executable chosen by real_prepare, including its debug
    # wrapper when enabled. exec preserves the pane PID and passes the flag
    # directly to native Claude, independent of tmux environment inheritance.
    python3 - "${SCENARIO_AD_ROOT}/config.toml" "${SCENARIO_ROOT}/bin/custody-native" <<'PY'
import json, os, pathlib, re, shlex, sys
config, wrapper = map(pathlib.Path, sys.argv[1:])
source = config.read_text()
matches = list(re.finditer(r'(?m)^claude_path = (.*)$', source))
assert len(matches) == 1
native = json.loads(matches[0][1])
assert isinstance(native, str) and os.path.isabs(native) and native != str(wrapper)
wrapper.write_text('#!/bin/bash\nexport CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0\nexec ' + shlex.quote(native) + ' "$@"\n')
wrapper.chmod(0o700)
config.write_text(source[:matches[0].start()] + 'claude_path = ' + json.dumps(str(wrapper)) + source[matches[0].end():])
PY
    echo 'recorded: native custody launch disables MCP auto-background (CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0)'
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
    custody_disable_auto_background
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
    # Seed allocations: before 60 + held 60 + (abandon surface 15) = 135s.
    # releaseGate also enforces 160s total from native entry, leaving 10s
    # before the 170s MCP cap, including pushes/CLI/poll/process overhead.
    wait_until 60 'seed lacks a real pending tool and its authoritative AD observations' custody_ctl before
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
