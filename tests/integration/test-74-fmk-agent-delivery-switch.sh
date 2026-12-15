#!/usr/bin/env bash
# ci-requires: test-1
# Real AD, fixture workers, one conversation: several Held Pairs -> typed -> covered.
# Zero model calls. Gate evidence records each frozen-RC run's identity and verdict.
set -euo pipefail
TEST_NAME="test-74-fmk-agent-delivery-switch"
source "$(dirname "$0")/lib/scenario.sh"

PRINTER="${SCENARIO_FIXTURES}/fmk-texts.ts"
ADAPTER="${SCENARIO_FIXTURES}/agent-delivery-switch.ts"
EVIDENCE="${SCENARIO_ROOT}/switch"
mkdir -p "${EVIDENCE}" "${HOME}/.claude" "${SCENARIO_ROOT}/slack-stub"
NAME="${SCENARIO_TAG}_switch"
KEY="$(persona_key "${NAME}")"
ID="$(bun "${PRINTER}" personaInstanceId "${KEY}")"
WORK="$(make_workdir switch)"
CHANNEL="C0T74SWITCH"
HISTORY="${EVIDENCE}/history.jsonl"
touch "${HISTORY}" "${EVIDENCE}/items.jsonl" "${SCENARIO_BIN}/stub-claude-switch-cursor"
printf '{}\n' | write_file "${HOME}/.claude/.claude.json" 600
shared_stub_permission_setup "${WORK}"
# Keep evidence private until EXIT scans all output surfaces after teardown.
# shellcheck disable=SC2034 # scenario.sh reads these in this shell.
SCENARIO_LOG_TAIL_LINES=0
# shellcheck disable=SC2034
SCENARIO_SHIM_DIAGNOSTICS="${SCENARIO_ROOT}/switch-closing.err"
t74_leaks() {
    local files=() file n
    while IFS= read -r file; do files+=("${file}"); done < <(
        find "${EVIDENCE}" "${SLACK_STATE_DIR}" "${SCENARIO_ROOT}/slack-stub" "${HOME}/.claude/projects" -type f -print 2>/dev/null
        find "${SCENARIO_ROOT}" -maxdepth 1 -type f \( -name '*.out' -o -name '*.err' \) -print
        find "${SCENARIO_BIN}" -maxdepth 1 -type f -name 'stub-claude-hooks.*' -print
    )
    # shellcheck disable=SC2031 # Initialized by scenario.sh in this shell; its unrelated query subshells do not replace it.
    files+=("${SCENARIO_AD_SHIM_LOG}" "${SCENARIO_TMUX_SHIM_LOG}" "${SCENARIO_CSCB_RECORD}" "${SCENARIO_AD_ROOT}/ad-trail.jsonl")
    n="$(count_token_like "${files[@]}")"
    [[ "${n}" == 0 ]] || fail 'switch evidence contains token-like output'
    if [[ -f "${SCENARIO_SLACK_RECORD:-}" ]]; then
        jq -se 'all(.[]; .event != "api" or .args_token_like == false)' "${SCENARIO_SLACK_RECORD}" >/dev/null \
            || fail 'switch Slack leak metadata missing or unsafe'
    fi
    [[ ! -f "${SCENARIO_SHIM_DIAGNOSTICS}" ]] || cat "${SCENARIO_SHIM_DIAGNOSTICS}" >&2
    echo 'recorded: Test 74 output/worker/AD/Slack leak scan passed'
}
on_exit t74_leaks

# Same local producer pattern as Test 72, through the shared atomic sink.
jq -nc --arg bot "$(fake_token bot switch)" --arg app "$(fake_token app switch)" \
    '{bot_token:$bot,app_token:$app}' | write_file "${SCENARIO_ROOT}/switch.credentials.json" 600
jq -nc --arg name "${NAME}" --arg work "${WORK}" --arg cfg "${HOME}/.claude" \
    --arg creds "${SCENARIO_ROOT}/switch.credentials.json" --arg channel "${CHANNEL}" --argjson port "${SCENARIO_PORT}" \
    '{personas:[{name:$name,agent: "claude",agent_delivery:"busy_send",working_directory:$work,claude_config_dir:$cfg,
      credentials_file:$creds,channels:[{id:$channel,delivery:"all"}],permission_prompts:$channel}],
      bind:"127.0.0.1",port:$port,health_check_interval:0,stop_hook_bootstrap:false}' | write_config
jq -nc '{tokens:[{suffix:"switch",label:"switch",user_id:"U0T74BOT",bot_id:"B0T74BOT",memberships:["C0T74SWITCH"],auth:"ok",connections:"ok"}],
    default:{auth:"invalid_auth",connections:"invalid_auth"}}' > "${SCENARIO_ROOT}/slack-stub/control.json"
SCENARIO_SLACK_RECORD="${SCENARIO_ROOT}/slack-stub/record.jsonl"
bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
    --control "${SCENARIO_ROOT}/slack-stub/control.json" --ready-file "${SCENARIO_ROOT}/slack-stub/ready.json" \
    > "${SCENARIO_ROOT}/slack-stub/out" 2>&1 &
track_pid "$!"
wait_for_file "${SCENARIO_ROOT}/slack-stub/ready.json" 20 'Slack stub not ready'
export CSCB_SLACK_API_URL
CSCB_SLACK_API_URL="$(jq -er .api_url "${SCENARIO_ROOT}/slack-stub/ready.json")"
SCENARIO_SLACK_STUB_URL="${CSCB_SLACK_API_URL%/api/}"

t74_adapter() { bun "${ADAPTER}" "$1" "${KEY}" "${EVIDENCE}" "${@:2}"; }
t74_capture() {
    if [[ -f "${SLACK_STATE_DIR}/queue/${KEY}.jsonl" ]]; then shared_queue_snapshot "${HISTORY}" "${KEY}" "${HISTORY}" || return 1; fi
    ad_cscb_calls "${ID}" 0 - with-pid > "${EVIDENCE}/calls.tsv" || return 1
    t74_adapter capture "$1" "${SERVER_PID}" "$(persona_ref "${NAME}")" "${SCENARIO_AD_ROOT}/ad-trail.jsonl" \
        > "${EVIDENCE}/adapter.out" 2> "${EVIDENCE}/adapter.err"
}
t74_observe() {
    t74_capture "$1" || return 1
    t74_adapter check "$@" > "${EVIDENCE}/check.out" 2> "${EVIDENCE}/check.err"
}
t74_wait() {
    _scenario_check_timeout 180 "Test 74 evidence not established: $*"
    _scenario_poll_until 180 t74_observe "$@" && return 0
    t74_diagnose "$@"
    fail "Test 74 evidence not established: $* (not within 180s)"
}
# Failure-only: the last snapshot's metadata (kinds, flags, outcome names), never
# text, hashes, ids or paths; evidence itself stays private for the EXIT scan.
t74_diagnose() {
    local name=""
    case "${2:-}" in accepted|taken|received|held|queued) name="${3:-}" ;; esac
    echo "diagnostics: Test 74 $1 ${2:-} (metadata only)" >&2
    t74_adapter diagnose "$1" "${name}" > "${EVIDENCE}/diagnose.out" 2> /dev/null \
        && cat "${EVIDENCE}/diagnose.out" >&2 || echo 'diagnostics: unavailable' >&2
}
t74_push() {
    local name="$1" ts="$2" route="$3" keep_turn_open="${4:-false}"
    jq -nc --arg name "${name}" --arg channel "${CHANNEL}" --arg ts "${ts}" --arg route "${route}" --argjson open "${keep_turn_open}" \
        '{name:$name,channel:$channel,ts:$ts,route:$route,open:$open}' >> "${EVIDENCE}/items.jsonl"
    slack_push_message switch "${CHANNEL}" "Test 74 ${name}" "${ts}" U0T74HUMAN > "${EVIDENCE}/push.out"
    t74_wait current accepted "${name}"
}
t74_release() {
    t74_wait current taken "$1"
    # Exactly one append; no retry if its publication/observation is uncertain.
    t74_adapter release current "$1" "$2" > "${EVIDENCE}/release.out" 2> "${EVIDENCE}/release.err"
    if [[ "$2" == receipt-only || "${3:-}" == open ]]; then t74_wait current received "$1" open
    else t74_wait current received "$1"; fi
}
t74_applied() {
    [[ ! -e "${SLACK_STATE_DIR}/config.json.apply" ]] &&
        configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" applied
}
t74_confirm() {
    local before="$1" after="$2" clause
    cp "${SLACK_STATE_DIR}/config.json.last-applied" "${EVIDENCE}/before-apply.json"
    clause="$(bun "${PRINTER}" agentDeliveryChangeClause "${before}" "${after}" "${NAME}")"
    jq --arg delivery "${after}" '.personas[0].agent_delivery=$delivery' "${SLACK_STATE_DIR}/config.json" | write_config
    wait_until 30 'Agent Delivery preview missing' pending_has_line "$(matcher "$(persona_ref "${NAME}")" "${clause}")"
    configuration_application_preserved "${SLACK_STATE_DIR}/config.json" "${EVIDENCE}/before-apply.json" \
        "${SLACK_STATE_DIR}/config.json.last-applied" || fail 'unconfirmed Agent Delivery was applied'
    cp "${SLACK_STATE_DIR}/config.json.pending" "${EVIDENCE}/${after}.pending"
    confirm_reload_with_marks "delivery-${after}" "${SLACK_STATE_DIR}/config.json" \
        wait_until 30 'Agent Delivery confirmation did not apply' t74_applied
    wait_until 30 'Agent Delivery pending review not cleared' test ! -e "${SLACK_STATE_DIR}/config.json.pending"
}
t74_restart() {
    if ! cscb_run env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA -u SLACK_DRY_RUN \
        "${SCENARIO_CLI}" clean_restart "${KEY}" > "${SCENARIO_ROOT}/restart.out" 2> "${SCENARIO_ROOT}/restart.err"; then
        # CLI errors are redacted by production; scan both captured streams
        # before publishing either, as for the scenario's closing evidence.
        [[ "$(count_token_like "${SCENARIO_ROOT}/restart.err" "${SCENARIO_ROOT}/restart.out")" == 0 ]] \
            || fail 'clean_restart diagnostics contain token-like output; withheld'
        cat "${SCENARIO_ROOT}/restart.err" "${SCENARIO_ROOT}/restart.out" >&2
        fail 'actual named-Bot clean_restart failed'
    fi
    _scenario_cscb_after || fail 'CSCB caller provenance capture failed'
}
t74_reconciled() {
    local lists
    t74_observe closed state waiting covered || return 1
    lists="$(ad_cscb_verb_between list "${DRAIN_MARK}" -)" || return 1
    [[ "$(printf '%s\n' "${lists}" | awk 'NF {n++} END {print n+0}')" -ge 2 ]] || return 1
    t74_adapter check closed history
}

start_server --live
t74_wait boot state waiting covered
assert_paired_boot_templates
t74_push baseline 1740000000.000001 covered
t74_release baseline receipt
t74_push openbusy 1740000000.000002 covered true
t74_release openbusy receipt-only
t74_wait busy-open state working covered
t74_push pretyped 1740000000.000003 typed
t74_wait held-before held pretyped
t74_confirm busy_send typed
t74_wait busy-confirmed unchanged held-before held pretyped
t74_push posttyped 1740000000.000004 typed
t74_wait both-held held-many pretyped posttyped
t74_wait before-typed unchanged both-held held pretyped posttyped
# Last authoritative old-Launch observation immediately precedes real teardown.
t74_restart
t74_wait typed-launched switched before-typed typed
t74_wait typed-fallback fallback held-before pretyped
t74_release pretyped receipt
t74_wait posttyped-fallback fallback both-held posttyped
t74_release posttyped receipt
t74_push opentyped 1740000000.000005 typed true
t74_release opentyped receipt-only
t74_wait typed-open state working not_covered
t74_push prebusy 1740000000.000006 covered
t74_wait queued-before queued prebusy
t74_confirm typed busy_send
t74_wait typed-confirmed unchanged queued-before queued prebusy
t74_push postbusy 1740000000.000007 covered
t74_wait before-busy unchanged queued-before queued prebusy postbusy
t74_restart
t74_wait busy-launched switched before-busy busy_send
t74_release prebusy receipt open
t74_release postbusy receipt
t74_wait current received prebusy
t74_wait drained history
DRAIN_MARK="$(ad_shim_mark)"
wait_until 90 'no stable waiting/reconciliation closure' t74_reconciled
# Audit the original Held pair and full mixed-route history again at closure.
t74_adapter check closed fallback both-held pretyped
t74_adapter check closed fallback both-held posttyped
stop_server --stop-bots
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
t74_capture preserved
t74_adapter check preserved history
# Assert the original row remains after cleanup; no custom closing exception.
[[ "$(jq -r .row.instance_id "${EVIDENCE}/preserved.json")" == "${ID}" ]] || fail 'row not preserved'
t74_leaks
echo "PASS: ${TEST_NAME}"
