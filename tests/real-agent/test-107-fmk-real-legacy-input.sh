#!/usr/bin/env bash
# Moved test-43 native-input claim; heavy only, separate legacy HOME/store.
set -euo pipefail
TEST_NAME="test-107-fmk-real-legacy-input"
SCENARIO_AD_START=0.17.0
source "$(dirname "$0")/../integration/lib/scenario.sh"
source "$(dirname "$0")/../integration/lib/real-scenario.sh"
real_prepare "${REAL_AGENT_CLAUDE_VERSION:-2.1.296}"
# Save the classic renderer choice for this legacy fixture only.
python3 - "${HOME}/.claude/settings.json" <<'RENDERER' || fail 'legacy native renderer seed failed'
import json, os, sys
path = sys.argv[1]
with open(path) as f:
    settings = json.load(f)
settings['tui'] = 'default'
with os.fdopen(os.open(path, os.O_WRONLY | os.O_TRUNC), 'w') as f:
    os.fchmod(f.fileno(), 0o600)
    json.dump(settings, f)
RENDERER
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
# Claude 2.1.280 used this alternate global-config path for the legacy launch.
# Copy only prepared onboarding values (including approval, never the API key).
python3 - "${HOME}/.claude.json" "${HOME}/.claude/.claude.json" "${REAL_WORK}" <<'PY' || fail 'legacy native alternate config seed failed'
import json, os, sys
source, target, work = sys.argv[1:]
with open(source) as f:
    prepared = json.load(f)
onboarding = ('numStartups', 'hasCompletedOnboarding', 'lastOnboardingVersion',
              'customApiKeyResponses', 'hasSeenAutoDefaultNudge', 'hasResetAutoModeOptInForDefaultOffer')
d = {key: prepared[key] for key in onboarding}
d['projects'] = {work: {'hasTrustDialogAccepted': True, 'hasCompletedProjectOnboarding': True}}
with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
    os.fchmod(f.fileno(), 0o600)
    json.dump(d, f)
PY
ad_capture spawn --agent claude --instance-id "${INSTANCE}" --cwd "${REAL_WORK}" \
    --tmux-session-name "${INSTANCE}" --relay-mode on --no-pre-trust \
    --label service=cscb --label "persona=${REAL_KEY}"
date +%s%3N > "${SCENARIO_ROOT}/legacy-native-spawn-returned-at-ms"
(( AD_RC == 0 )) || fail 'legacy native fixture launch failed'
wait_until 180 'legacy native session was not ready' cscb_run bun "${DRIVER}" ready "${INSTANCE}" "${REAL_WORK}"
if ! cscb_run bun "${DRIVER}" send "${INSTANCE}" "${REAL_WORK}"; then
    if [[ -n "${REAL_AGENT_EVIDENCE_DIR:-}" ]]; then
        # Human-only evidence: decode and withhold credential fragments before
        # retention. No pane text supplies state, readiness or a verdict.
        ( umask 077; ad read-pane --instance-id "${INSTANCE}" --n-lines 80 2>/dev/null \
            | bun "${SCENARIO_FIXTURES}/../../real-agent/pane-evidence.ts" "${REAL_AGENT_EVIDENCE_DIR}/legacy-native-send-pane.txt" ) >/dev/null 2>&1 || true
    fi
    fail 'legacy native input failed; not retried'
fi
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
