#!/usr/bin/env bash
# Moved test-43 native-input claim; heavy only, separate legacy HOME/store.
set -euo pipefail
TEST_NAME="test-107-fmk-real-legacy-input"
SCENARIO_AD_START=0.17.0
source "$(dirname "$0")/../integration/lib/scenario.sh"
source "$(dirname "$0")/../integration/lib/real-scenario.sh"
real_prepare "${REAL_AGENT_CLAUDE_VERSION:-2.1.296}"
real_persona legacynative 'For the input legacy normalization fixture respond with exactly LEGACY-NATIVE-ACK, then end your turn. Use no tools.' '' typed
real_write_config
real_start_stub
check_ad_runtime "${SCENARIO_AD_BIN}.real" "${SCENARIO_INSTALLED_AD_RECORD}" 'legacy native selected runtime' \
    || fail 'legacy native runtime mismatch'
check_ad_runtime "${SCENARIO_RELEASE_BIN}" "${SCENARIO_RELEASE_RECORD}" 'legacy native default image runtime' \
    || fail 'default image runtime mismatch'
INSTANCE="$(real_instance "${REAL_KEY}")"
DRIVER="${SCENARIO_FIXTURES}/../../real-agent/legacy-native-input.ts"
# Legacy serving startup remains unsupported. Only the harness owns this launch.
ad_capture spawn --agent claude --instance-id "${INSTANCE}" --cwd "${REAL_WORK}" \
    --tmux-session-name "${INSTANCE}" --relay-mode on --no-pre-trust \
    --label service=cscb --label "persona=${REAL_KEY}"
(( AD_RC == 0 )) || fail 'legacy native fixture launch failed'
wait_until 180 'legacy native session was not ready' cscb_run bun "${DRIVER}" ready "${INSTANCE}" "${REAL_WORK}"
cscb_run bun "${DRIVER}" send "${INSTANCE}" "${REAL_WORK}" || fail 'legacy native input failed; not retried'
wait_until 180 'legacy native input/answer did not complete exactly once' cscb_run bun "${DRIVER}" complete "${INSTANCE}" "${REAL_WORK}"
cscb_run "${SCENARIO_CLI}" stop --stop-bots > "${SCENARIO_ROOT}/legacy-native-stop.out" 2>&1 \
    || fail 'legacy native stop --stop-bots teardown failed'
[[ ! -e "${SLACK_STATE_DIR}/server.pid" ]] || fail 'legacy native consumer started a serving daemon'
[[ "$(cscb_ad_count spawn)" == 0 && "$(cscb_ad_count resume)" == 0 ]] \
    || fail 'legacy native consumer caused a CSCB Launch'
assert_no_server_tmux
assert_legacy_teardown_no_finished
assert_no_cscb_delete
echo "PASS: ${TEST_NAME}"
