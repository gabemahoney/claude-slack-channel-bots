#!/usr/bin/env bash
# heavy scenario, outside /ci gate discovery.
set -euo pipefail
# One selected scheduler script runs both fresh choices in separate contained homes.
# Each leg confirms the opposite choice before its ordinary recovery resume.
if [[ $# -eq 0 ]]; then
    TIMING_LOGS="$(mktemp -d)"
    trap 'rm -rf "${TIMING_LOGS}"' EXIT
    for timing in next_step after_turn; do
        rc=0
        if [[ -n "${REAL_AGENT_EVIDENCE_DIR:-}" ]]; then
            mkdir -p "${REAL_AGENT_EVIDENCE_DIR}/${timing}"
            REAL_AGENT_EVIDENCE_DIR="${REAL_AGENT_EVIDENCE_DIR}/${timing}" bash "$0" "${timing}" > "${TIMING_LOGS}/${timing}.log" 2>&1 || rc=$?
        else
            bash "$0" "${timing}" > "${TIMING_LOGS}/${timing}.log" 2>&1 || rc=$?
        fi
        if [[ "${rc}" -ne 0 ]]; then cat "${TIMING_LOGS}/${timing}.log"; exit "${rc}"; fi
    done
    bun "$(dirname "$0")/busy-timing-reports.ts" "${TIMING_LOGS}/next_step.log" "${TIMING_LOGS}/after_turn.log"
    echo 'PASS: test-101-fmk-real-busy'
    exit 0
fi
TIMING="$1"
LAUNCHED_SEND_MODE=steer_turn; [[ "${TIMING}" != after_turn ]] || LAUNCHED_SEND_MODE=wait_turn
[[ "${TIMING}" == next_step || "${TIMING}" == after_turn ]] || exit 2
TEST_NAME="test-101-fmk-real-busy"
source "$(dirname "$0")/../integration/lib/scenario.sh"
source "$(dirname "$0")/../integration/lib/real-scenario.sh"
source "$(dirname "$0")/../integration/lib/real-recovery.sh"
CASE_ASSERT="${SCENARIO_FIXTURES}/real-case-assertions.ts"
BUSY_SETTLED="$(dirname "$0")/test-101-denial-settled.ts"
# Exit 2 is the observer's terminal parent-probe failure, not pending evidence.
busy_denial_settled() {
    local rc=0
    bun "${BUSY_SETTLED}" "${SLACK_STATE_DIR}" "${REAL_KEY}" \
        "${HOME}/.claude/projects" "${SCENARIO_SLACK_RECORD}" "${SCENARIO_ROOT}/deny-click.json" || rc=$?
    if [[ "${rc}" -eq 2 ]]; then fail 'main agent ran the denied probe itself'; fi
    return "${rc}"
}
case_assert() { bun "${CASE_ASSERT}" "$1" "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "${@:2}"; }
case_check() { case_assert "$@" || fail "case assertion $1 failed (exit $?)"; }
# Exit 2 names a terminal tool choice; stop wait_until on its first sighting.
busy_active_tool() {
    local rc=0
    case_assert active-tool "$@" || rc=$?
    if [[ "${rc}" -eq 2 ]]; then fail 'agent ran the requested sleep in the background'; fi
    if [[ "${rc}" -eq 0 ]]; then
        jq --arg timing "${TIMING}" '. + {busy_send_timing:$timing}' "$2" > "$2.tmp"
        mv "$2.tmp" "$2"
    fi
    return "${rc}"
}
# Acknowledgements may be replies, edits or reactions. These are not the
# permission probes; allowing them keeps the scenario independent of that choice.
real_prepare "${REAL_AGENT_CLAUDE_VERSION:-2.1.296}" --permission-relay 'Bash(sleep *)' \
    mcp__slack-channel-router__reply mcp__slack-channel-router__edit_message mcp__slack-channel-router__react
# Native Claude can auto-allow harmless printf commands. Force only these
# deliberate probes to ask, in the guarded scenario's disposable HOME.
python3 - "${HOME}/.claude/settings.json" <<'PY'
import json, pathlib, sys
path = pathlib.Path(sys.argv[1])
settings = json.loads(path.read_text())
settings['permissions']['ask'] = [
    'Bash(printf permission-probe)', 'Bash(printf subagent-deny-probe)']
path.write_text(json.dumps(settings))
print('recorded: busy native permissions ' + json.dumps(settings['permissions']))
PY
real_persona busy 'Follow each explicit tool request. When asked for a subagent use Agent, have it ask permission for its requested command, and keep the subagent dialog open after a deny. Only the subagent may run printf subagent-deny-probe. Never run or retry that command yourself, including after a denial or a task completion notification. After the subagent finishes, report its result and end your turn. Never use run_in_background. Otherwise acknowledge OK.' '' busy_send
if [[ "${TIMING}" == after_turn ]]; then
    jq -c '. + {busy_send_timing:"after_turn"}' "${REAL_PERSONAS}" > "${REAL_PERSONAS}.tmp"
    mv "${REAL_PERSONAS}.tmp" "${REAL_PERSONAS}"
fi
real_write_config '{"test_timer_overrides":{"delivery_stuck_after_ms":3000}}'
real_start_stub
start_server --live
real_wait_launch "${REAL_KEY}"
real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/busy-fresh-launch.json"
case_check delivery-launch "${SCENARIO_ROOT}/busy-fresh-launch.json" busy_send
real_dm "${REAL_LABEL}" 'Run exactly four separate sequential Bash calls of sleep 20, each in the foreground. Do not combine calls, use background execution, or end the turn until all four finish. Then acknowledge OK.'
wait_until 180 'preallowed sleep tool never observed active' busy_active_tool 'sleep 20' "${SCENARIO_ROOT}/busy-tool.json"
real_dm "${REAL_LABEL}" 'Acknowledge this message without cancelling the remaining separate foreground sleep calls; finish them before ending the turn.'
real_wait_delivery "${REAL_KEY}" 2
real_wait_idle "${REAL_KEY}"
# AD waiting can precede the durable assistant end_turn record. Poll the
# unchanged proof for at most 180 s; timeout retains its exact final snapshot.
case_check busy-proof-wait "${SCENARIO_ROOT}/busy-tool.json" 2
real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/busy-fresh-row.json"
wait_until 180 'fresh Busy Send native answer incomplete' case_assert covered-answer 2 "${SCENARIO_ROOT}/busy-fresh-row.json"
real_dm "${REAL_LABEL}" 'Use Bash to run printf permission-probe. Wait for approval.'
wait_until 180 'permission prompt never opened' case_assert permission "${SCENARIO_SLACK_RECORD}"
MARK="$(date +%s%3N)"
real_dm "${REAL_LABEL}" 'message held behind permission prompt'
wait_until 180 'held prompt message not accepted' case_assert accepted 4
wait_until 180 'permission hold did not span the stuck interval' case_assert permission-held "${SCENARIO_SLACK_RECORD}"
case_check no-send "${MARK}" "${SCENARIO_ROOT}/busy-fresh-row.json" 4 "${LAUNCHED_SEND_MODE}"
# b.5vn: keep this strict. Active foreground tools yield turn_running on a
# working row; permission holds yield dialog/check_permission. Neither is an
# alerting covered-held wait on an idle waiting row. Fresh idle messages must
# wake normally; a readiness_unknown hold lasting >3 s is a defect to expose.
case_check no-stuck
ACTION="$(case_assert relay-action "${SCENARIO_SLACK_RECORD}" allow "${REAL_USER}")"
curl -fsS --max-time 20 -X POST -H 'Content-Type: application/json' --data-binary "${ACTION}" "${SCENARIO_SLACK_STUB_URL}/_push" > "${SCENARIO_ROOT}/allow-action.json"
wait_until 180 'Allow click did not reach CSCB relay' case_assert relay-decision "${SCENARIO_SLACK_RECORD}" allow
real_wait_delivery "${REAL_KEY}" 4
# The existing full receipt wait makes both durable observations available.
case_check held-after-decision 4 "${SCENARIO_SLACK_RECORD}" "${SCENARIO_ROOT}/busy-fresh-row.json" "${MARK}" "${LAUNCHED_SEND_MODE}"
real_wait_idle "${REAL_KEY}"
real_dm "${REAL_LABEL}" 'Use Agent to ask a subagent to run Bash printf subagent-deny-probe. Keep its dialog open after the denied tool. Only the subagent may run this command; do not run or retry it yourself. After its completion notification, report the result and end your turn.'
wait_until 180 'subagent permission not opened' case_assert subagent-permission "${SCENARIO_SLACK_RECORD}"
ACTION="$(case_assert relay-action "${SCENARIO_SLACK_RECORD}" deny "${REAL_USER}")"
printf '%s\n' "${ACTION}" > "${SCENARIO_ROOT}/deny-click.json"
# AD's turn_end proof covers only a request created before the whole second
# its SubagentStop hook starts. The subagent cannot stop before the Deny, so
# deny only once the request's recorded second has passed.
DENY_TOKEN="$(case_assert deny-token "${SCENARIO_ROOT}/deny-click.json")"
denial_eligible() {
    real_ad get-permission --request-token "${DENY_TOKEN}" > "${SCENARIO_ROOT}/deny-eligible.json" \
        && case_assert denial-eligible "${SCENARIO_ROOT}/deny-click.json" "${SCENARIO_ROOT}/deny-eligible.json"
}
wait_until 10 'subagent request never became eligible for its turn-end proof' denial_eligible
curl -fsS --max-time 20 -X POST -H 'Content-Type: application/json' --data-binary "${ACTION}" "${SCENARIO_SLACK_STUB_URL}/_push" > "${SCENARIO_ROOT}/deny-action.json"
wait_until 180 'Deny click did not reach CSCB relay' case_assert relay-decision "${SCENARIO_SLACK_RECORD}" deny
# A Stop can precede background Agent completion. Observe the actual matching
# denial and native completion first, then AD waiting.
wait_until 180 'denied subagent did not settle after successful relay response' \
    busy_denial_settled
real_wait_idle "${REAL_KEY}"
# agent-director >= 0.18 proves a Claude subagent's requests gone at its
# SubagentStop (turn_end): read the denied request first, then the row.
real_ad get-permission --request-token "${DENY_TOKEN}" > "${SCENARIO_ROOT}/denied-request.json"
real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/denied-row.json"
case_check subagent-proven-gone "${SCENARIO_ROOT}/deny-click.json" "${SCENARIO_ROOT}/denied-request.json" "${SCENARIO_ROOT}/denied-row.json"
real_dm "${REAL_LABEL}" 'message after denied subagent request'
real_wait_delivery "${REAL_KEY}" 6
# An async main turn may queue a reply reminder into the denied subagent's
# dialog hold, which can outlast this test's 3 s stuck interval. Allow only
# that pre-proof item with exactly one post-proof delivery; all other stuck
# notices still fail. The earlier permission-hold no-stuck stays strict.
# In particular, the allowance is only dialog-hold, never covered-held; the
# denied-request proof/settled observer does not exempt a failed idle wake.
case_check no-stuck "${SCENARIO_ROOT}/deny-click.json" "${SCENARIO_ROOT}/denied-request.json" "${SCENARIO_ROOT}/denied-row.json"
# Preview and confirm the opposite timing while this Launch remains alive.
# A covered send before recovery still uses its launched timing; recovery below
# is the first Launch that may use the new value.
NEXT_TIMING=after_turn; [[ "${TIMING}" != after_turn ]] || NEXT_TIMING=next_step
jq --arg timing "${NEXT_TIMING}" '.personas[0].busy_send_timing=$timing' "${SLACK_STATE_DIR}/config.json" > "${SCENARIO_ROOT}/timing-change.json"
cat "${SCENARIO_ROOT}/timing-change.json" | write_config
wait_until 30 'timing change preview missing' test -s "${SLACK_STATE_DIR}/config.json.pending"
grep -q 'busy_send_timing changed:' "${SLACK_STATE_DIR}/config.json.pending" || fail 'timing preview missing its next Launch effect'
mv "${SLACK_STATE_DIR}/config.json.pending" "${SLACK_STATE_DIR}/config.json.apply"
wait_until 30 'timing confirmation did not settle' test ! -e "${SLACK_STATE_DIR}/config.json.apply"
# The kill must find accepted, durably incomplete work. Setup only: a
# pre-allowed sleep keeps the agent inside one tool call while message eight
# is accepted, and leaves no prompt for the resumed session to re-ask. Native
# Claude blocks a lone foreground sleep of 25 s or more, so GNU sleep sums
# three 20 s arguments into one 60 s call.
real_dm "${REAL_LABEL}" 'Run exactly sleep 20 20 20 with Bash now, in the foreground (do not set run_in_background).'
wait_until 180 'recovery sleep never observed active' busy_active_tool 'sleep 20 20 20' "${SCENARIO_ROOT}/recovery-tool.json"
real_dm "${REAL_LABEL}" 'message held across busy recovery'
wait_until 180 'recovery-held message not accepted' case_assert accepted 8
real_ad get --instance-id "$(real_instance "${REAL_KEY}")" | jq '. + {fixture_observed_at_ms:(now*1000)}' > "${SCENARIO_ROOT}/busy-resume-before.json"
busy_active_tool 'sleep 20 20 20' "${SCENARIO_ROOT}/recovery-tool-at-kill.json"
case_check open 8
echo 'recorded: busy kill/recovery started'
real_kill_and_reconcile "${REAL_KEY}"
# The proof: with the agent killed and the server stopped, nothing can
# complete message eight, so it was still open across the kill and only the
# recovery below can deliver it. A completion before the kill fails here.
case_check open 8
echo 'recorded: message eight open after kill, server stopped'
start_server --live
real_wait_relaunch "${REAL_KEY}"
real_wait_delivery "${REAL_KEY}" 8
real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/busy-resume-after.json"
case_check delivery-resume "${SCENARIO_ROOT}/busy-resume-before.json" "${SCENARIO_ROOT}/busy-resume-after.json" busy_send
wait_until 180 'resumed Busy Send native answer incomplete' case_assert covered-answer 8 "${SCENARIO_ROOT}/busy-resume-after.json"
echo 'recorded: busy kill/recovery completed'
TIMING="${NEXT_TIMING}"
LAUNCHED_SEND_MODE=steer_turn; [[ "${TIMING}" != after_turn ]] || LAUNCHED_SEND_MODE=wait_turn
real_wait_idle "${REAL_KEY}"
real_dm "${REAL_LABEL}" 'Run exactly four separate sequential Bash calls of sleep 20, each in the foreground. Do not combine calls, use background execution, or end the turn until all four finish. Then acknowledge OK.'
wait_until 180 'resumed multi-step tool never observed active' busy_active_tool 'sleep 20' "${SCENARIO_ROOT}/busy-resumed-tool.json"
real_dm "${REAL_LABEL}" 'Acknowledge this resumed-turn message without cancelling the remaining separate foreground sleep calls; finish them before ending the turn.'
real_wait_delivery "${REAL_KEY}" 10
real_wait_idle "${REAL_KEY}"
case_check busy-proof-wait "${SCENARIO_ROOT}/busy-resumed-tool.json" 10
real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/busy-final-row.json"
case_check delivery-resume "${SCENARIO_ROOT}/busy-resume-before.json" "${SCENARIO_ROOT}/busy-final-row.json" busy_send


case_check launches
real_finish "${REAL_KEY}"
echo "recorded: ${TEST_NAME} timing leg completed"
