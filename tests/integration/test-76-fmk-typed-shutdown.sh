#!/usr/bin/env bash
# ci-requires: test-1
# b.63q: real server -> real uncovered AD -> append-accurate shell composer.
# No model. The fixture's composer is not evidence about native Claude clearing.
set -euo pipefail
TEST_NAME=test-76-fmk-typed-shutdown
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

# Scan after teardown on success and failure, before publishing diagnostics.
# shellcheck disable=SC2034 # scenario.sh consumes these cleanup settings.
SCENARIO_LOG_TAIL_LINES=0
# shellcheck disable=SC2034
SCENARIO_SHIM_DIAGNOSTICS="${SCENARIO_ROOT}/typed-shutdown-closing.err"
T76_OUTPUT="${SCENARIO_ROOT}/typed-shutdown-output.log"
exec {T76_PUBLIC_OUT}>&1 {T76_PUBLIC_ERR}>&2

t76_failure_tails() {
    local file
    local -A seen=()
    for file in "$@"; do
        case "${file}" in
            */server.log|*/server.log.*|*/start*.log|*.out|*.err) ;;
            *) continue ;;
        esac
        [[ -f "${file}" && "${file}" != "${SCENARIO_SHIM_DIAGNOSTICS}" ]] || continue
        [[ ! -v 'seen[${file}]' ]] || continue
        seen["${file}"]=1
        printf '\n--- %s: last 40 lines / 8192 bytes of %s ---\n' \
            "${TEST_NAME}" "${file#"${SCENARIO_ROOT}/"}" >&"${T76_PUBLIC_ERR}"
        tail -c 8192 -- "${file}" | tail -n 40 >&"${T76_PUBLIC_ERR}" || return 1
        printf '\n' >&"${T76_PUBLIC_ERR}"
    done
}

t76_leaks() {
    local files=() roots=() root file n
    roots=("${SCENARIO_ROOT}/settled" "${SCENARIO_ROOT}/timeout" "${SCENARIO_BIN}"
        "${SCENARIO_ROOT}/slack-stub" "${HOME}/.claude/projects" "${SCENARIO_TMUX_SHIM_DIR}")
    for root in "${SCENARIO_ROOT}"/state-*; do
        [[ ! -d "${root}" ]] || roots+=("${root}")
    done
    while IFS= read -r -d '' file; do
        # These exact files are credential inputs, not captured output. A copy
        # elsewhere (including another credentials.json) must still be scanned.
        case "${file}" in
            "${SCENARIO_ROOT}/settled/draft.credentials.json"|"${SCENARIO_ROOT}/settled/empty.credentials.json"|\
            "${SCENARIO_ROOT}/timeout/draft.credentials.json"|"${SCENARIO_ROOT}/timeout/empty.credentials.json") continue ;;
        esac
        files+=("${file}")
    done < <(
        for root in "${roots[@]}"; do
            [[ ! -d "${root}" ]] || find "${root}" -type f -print0
        done
        find "${SCENARIO_ROOT}" -maxdepth 1 -type f -print0
        # AD's runtime binaries/store are not captured diagnostics. Include its
        # logs, trail, shim fault controls and retained transport replies.
        find "${SCENARIO_AD_ROOT}" -type f \
            \( -name '*.log' -o -name '*.jsonl' -o -name '*.out' -o -name '*.err' -o -name 'agent-director-shim.*' \) -print0
    )
    files+=("${SCENARIO_AD_SHIM_LOG}" "${SCENARIO_TMUX_SHIM_LOG}" "${SCENARIO_CSCB_RECORD}")
    if ! n="$(count_token_like "${files[@]}")" || [[ "${n}" != 0 ]]; then
        printf 'FAIL: %s: token-like output; diagnostics withheld\n' "${TEST_NAME}" >&"${T76_PUBLIC_ERR}"
        return 1
    fi
    if [[ -f "${SCENARIO_SLACK_RECORD:-}" ]] && ! jq -se \
        'all(.[]; .event != "api" or .args_token_like == false)' "${SCENARIO_SLACK_RECORD}" >/dev/null; then
        printf 'FAIL: %s: Slack leak metadata missing or unsafe; diagnostics withheld\n' "${TEST_NAME}" >&"${T76_PUBLIC_ERR}"
        return 1
    fi
    # Ordinary errors, startup output and closing assertions all stayed private
    # in T76_OUTPUT. Restore them only after every evidence surface passed.
    cat "${T76_OUTPUT}" >&"${T76_PUBLIC_OUT}" || return 1
    [[ ! -f "${SCENARIO_SHIM_DIAGNOSTICS}" ]] || cat "${SCENARIO_SHIM_DIAGNOSTICS}" >&"${T76_PUBLIC_ERR}" || return 1
    if [[ "${1:-0}" != 0 ]]; then
        t76_failure_tails "${files[@]}" || return 1
    fi
    printf 'recorded: Test 76 output/worker/AD/Slack leak scan passed\n' >&"${T76_PUBLIC_OUT}"
}
on_exit t76_leaks
exec > "${T76_OUTPUT}" 2>&1

PRINTER="${SCENARIO_FIXTURES}/fmk-texts.ts"
PROOF="${SCENARIO_FIXTURES}/typed-shutdown-proof.ts"
# AD shim controls live beside its log; SCENARIO_BIN holds the Claude stub.
FAULTS="${SCENARIO_AD_SHIM_LOG%.log}.faults"
LIFECYCLE="${SCENARIO_BIN}/stub-claude-lifecycle.jsonl"
mkdir -p "${HOME}/.claude" "${SCENARIO_ROOT}/slack-stub"
printf '{}\n' | write_file "${HOME}/.claude/.claude.json" 600
touch "${SCENARIO_BIN}/stub-claude-shutdown-draft" "${SCENARIO_BIN}/stub-claude-lifecycle-diagnostics"
# The explicit fixture flag enables registered-hook controls for exit-on-pause
# and leaves an ordinary submitted turn open until an explicit Stop control.
# Settled ends that turn only after server exit; timeout never ends its turn.
jq -nc '{tokens:[{suffix:"draft",label:"draft",user_id:"U0T76DRAFT",bot_id:"B0T76DRAFT",memberships:["C0T76DRAFT"],auth:"ok",connections:"ok"},
    {suffix:"empty",label:"empty",user_id:"U0T76EMPTY",bot_id:"B0T76EMPTY",memberships:["C0T76EMPTY"],auth:"ok",connections:"ok"}],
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

t76_row() {
    ad_capture get --instance-id "$1"
    (( AD_RC == 0 )) && jq -e --arg state "$2" --arg id "$1" \
        '.instance_id==$id and .state==$state and .busy_send=="not_covered"
         and (.session_id|type=="string" and length>0)' "${AD_OUT}" >/dev/null
}
t76_hook() { printf '%s\n' "$1" >> "${SCENARIO_BIN}/stub-claude-hooks.${SID}"; }
t76_save_row() {
    jq --argjson at "${EPOCHREALTIME}" '{at:$at,instance_id,session_id,state,busy_send}' \
        "${AD_OUT}" > "${EVIDENCE}/$1.row.json"
}
t76_finished() {
    ad_capture get --instance-id "${ID}"
    (( AD_RC == 0 )) && jq -e --arg id "${ID}" --arg sid "${SID}" \
        '.instance_id==$id and .session_id==$sid and (.state=="ended" or .state=="missing")' "${AD_OUT}" >/dev/null
}
t76_snapshot() { shared_queue_snapshot "${EVIDENCE}/queue.jsonl" "${KEY}" "${EVIDENCE}/queue.jsonl"; }
t76_fixed() {
    [[ -f "${SLACK_STATE_DIR}/queue/${KEY}.jsonl" ]] || return 1
    t76_snapshot
    jq -se --arg ts "${1:-${TS}}" '. as $r | [.[]|select(.kind=="accepted" and .ts==$ts)|.seq] as $s |
      ($s|length)==1 and any($r[]; .kind=="fixed" and .seq==$s[0] and (.parts|length)==1)' \
      "${EVIDENCE}/queue.jsonl" >/dev/null
}
t76_draft_matches() {
    t76_hook draft-snapshot
    bun "${PROOF}" draft "${EVIDENCE}" "${LIFECYCLE}" "${ID}" "${SID}" "${TS}" >/dev/null 2>&1
}
t76_deferred() {
    # This is the ordinary server's post-text readiness read. The hook made
    # it working BEFORE the text reply was released; Enter must be deferred.
    ad_cscb_calls "${ID}" "${TEXT_MARK}" - > "${EVIDENCE}/deferred.calls"
    awk -F '\t' -v server="${SERVER_PID}" '$3==server && $4=="get" {found=1} END {exit !found}' \
        "${EVIDENCE}/deferred.calls"
}
t76_signal_seen() {
    [[ "$(count_log "$(matcher '[slack] Shutting down: received SIGTERM')")" == 1 ]]
}
t76_setup() {
    LEG="$1"
    new_state_dir "${LEG}"
    EVIDENCE="${SCENARIO_ROOT}/${LEG}"
    mkdir -p "${EVIDENCE}"
    touch "${EVIDENCE}/queue.jsonl"
    NAME="${SCENARIO_TAG}_${LEG}"
    KEY="$(persona_key "${NAME}")"
    ID="$(bun "${PRINTER}" personaInstanceId "${KEY}")"
    EMPTY_NAME="${SCENARIO_TAG}_peer_${LEG}"
    EMPTY_KEY="$(persona_key "${EMPTY_NAME}")"
    EMPTY_ID="$(bun "${PRINTER}" personaInstanceId "${EMPTY_KEY}")"
    WORK="$(make_workdir "${LEG}")"
    EMPTY_WORK="$(make_workdir "peer_${LEG}")"
    stub_mode "${WORK}" "${STUB_MODE_EXIT_ON_PAUSE}"
    stub_mode "${EMPTY_WORK}" "${STUB_MODE_EXIT_ON_PAUSE}"
    local suffix
    for suffix in draft empty; do
        jq -nc --arg bot "$(fake_token bot "${suffix}")" --arg app "$(fake_token app "${suffix}")" \
            '{bot_token:$bot,app_token:$app}' | write_file "${EVIDENCE}/${suffix}.credentials.json" 600
    done
    jq -nc --arg name "${NAME}" --arg empty "${EMPTY_NAME}" --arg work "${WORK}" --arg peer "${EMPTY_WORK}" \
        --arg cfg "${HOME}/.claude" --arg evidence "${EVIDENCE}" --argjson port "${SCENARIO_PORT}" \
        '{personas:[{name:$name,working_directory:$work,credentials_file:($evidence+"/draft.credentials.json"),channels:[{id:"C0T76DRAFT",delivery:"all"}],permission_prompts:"C0T76DRAFT"},
          {name:$empty,working_directory:$peer,credentials_file:($evidence+"/empty.credentials.json"),channels:[{id:"C0T76EMPTY",delivery:"all"}],permission_prompts:"C0T76EMPTY"}]
          |map(.+{agent:"claude",agent_delivery:"typed",claude_config_dir:$cfg}),bind:"127.0.0.1",port:$port,
          health_check_interval:0,session_restart_delay:0,stop_hook_bootstrap:false,exit_timeout:5,stop_timeout:15}' | write_config
    start_server --live
    wait_until 120 'target is not an uncovered waiting row' t76_row "${ID}" waiting
    SID="$(jq -er .session_id "${AD_OUT}")"
    cp "${AD_OUT}" "${EVIDENCE}/before.row.json"
    wait_until 120 'empty peer is not ready' t76_row "${EMPTY_ID}" waiting
    wait_for_log "$(session_connected_match "${NAME}")" 30
    wait_for_log "$(session_connected_match "${EMPTY_NAME}")" 30
    wait_membership_complete "${KEY}"
    wait_membership_complete "${EMPTY_KEY}"
    OLD_SERVER="${SERVER_PID}"
    TS="$(scenario_ts)"
    # Only this exact message's no-Enter step is held; reconnect is excluded.
    printf 'send-keys no_enter typed-draft-barrier 1 %s:%s\n' "${ID}" "${TS}" > "${FAULTS}"
    BOUNDARY="${FAULTS}.draft.${ID}"
    PAUSE_BOUNDARY="${FAULTS}.pause.${ID}"
    if [[ "${LEG}" == settled ]]; then
        printf 'pause instance=%s typed-pause-barrier 1\n' "${ID}" >> "${FAULTS}"
    fi
    slack_push_message draft C0T76DRAFT $'shutdown draft: first line\n  second line with exact spacing\nlast-line-76' "${TS}" U0T76HUMAN > "${EVIDENCE}/push.out"
    wait_for_file "${BOUNDARY}.ready" 30 'real text transport did not reach the reply barrier'
    wait_until 20 'fixed original missing' t76_fixed
    # The stub handles bytes by append, including literal LF; CR alone submits.
    # Observe the complete hash/length BEFORE changing its AD row via hooks.
    wait_until 10 'fixture did not consume exactly the fixed original' t76_draft_matches
    t76_hook working
    wait_until 10 'registered UserPromptSubmit did not publish working' t76_row "${ID}" working
    TEXT_MARK="$(ad_shim_mark)"
    touch "${BOUNDARY}.release"
    wait_until 10 'real Typed send did not defer Enter on working' t76_deferred
    SHUTDOWN_MARK="$(ad_shim_mark)"
    ad_cscb_calls "${ID}" 0 "${SHUTDOWN_MARK}" with-pid > "${EVIDENCE}/before.calls"
}
t76_begin_stop() {
    # Real CLI stop sends server SIGTERM, waits for exit, then pauses the Bots.
    stop_server --stop-bots > "${EVIDENCE}/stop.out" 2>&1 &
    STOP_PID=$!
    track_pid "${STOP_PID}"
    wait_until 10 'CLI never sent server SIGTERM' t76_signal_seen
}
t76_server_gone() {
    _scenario_pid_gone "${OLD_SERVER}"
}
t76_finish_stop() {
    wait_until 25 'stop --stop-bots did not finish' _scenario_pid_gone "${STOP_PID}"
    wait "${STOP_PID}" || fail 'real stop --stop-bots failed'
    _scenario_cscb_after || fail 'cannot complete caller provenance'
    END_MARK="$(ad_shim_mark)"
    ad_cscb_calls "${ID}" "${SHUTDOWN_MARK}" "${END_MARK}" with-pid > "${EVIDENCE}/shutdown.calls"
    ad_cscb_calls "${EMPTY_ID}" "${SHUTDOWN_MARK}" "${END_MARK}" with-pid > "${EVIDENCE}/empty.calls"
    cp "${SLACK_STATE_DIR}/server.log" "${EVIDENCE}/server.log"
    # stop_server retains the CLI's own streams here, outside our wrapper's
    # redirected stop.out. Preserve them before the next invocation replaces it.
    cp "${SCENARIO_ROOT}/stop.out" "${EVIDENCE}/cli-stop.out"
    t76_snapshot
}

# Settled leg runs first so the unchanged implementation fails for cancelling
# Enter, before needing the new exported timeout constant in the second leg.
t76_setup settled
t76_begin_stop
t76_hook stop
# First Stop exposes the intact draft to shutdown's guarded Enter. The CLI
# pause is held before native AD: the newly submitted turn must still be
# working AFTER server exit. Only then finish it and permit a waiting pause.
wait_until 10 'server did not exit after the waiting boundary' t76_server_gone
wait_for_file "${PAUSE_BOUNDARY}.ready" 10 'CLI pause did not reach its scoped barrier'
wait_until 10 'submitted turn was not working after server exit' t76_row "${ID}" working
t76_save_row pause-working
t76_hook stop
wait_until 10 'submitted turn Stop did not publish waiting' t76_row "${ID}" waiting
t76_save_row pause-waiting
touch "${PAUSE_BOUNDARY}.release"
t76_finish_stop
bun "${PROOF}" shutdown "${EVIDENCE}" "${LIFECYCLE}" "${ID}" "${SID}" "${TS}" "${OLD_SERVER}" settled \
    || fail 'settled shutdown failed Enter/exit/pause/full-byte ordering'

SETTLE_MS="$(bun "${PRINTER}" TYPED_SHUTDOWN_SETTLE_MS)" || fail 'shutdown bound export missing'
[[ "${SETTLE_MS}" =~ ^[1-9][0-9]*$ ]] || fail 'shutdown bound is not a positive integer'
t76_setup timeout
# Queue a successor through real intake while the head is stranded.
NEXT_TS="$(scenario_ts)"
slack_push_message draft C0T76DRAFT 'successor after interrupted draft 76' "${NEXT_TS}" U0T76HUMAN > "${EVIDENCE}/successor.out"
wait_until 20 'successor was not durably fixed before shutdown' t76_fixed "${NEXT_TS}"
t76_begin_stop
# Keep AD working for the entire settle window. No Stop control is sent.
wait_until "$(( (SETTLE_MS + 999) / 1000 + 5 ))" 'shutdown waited past its settle bound' t76_server_gone
# The server is gone: CLI pause may now run, but cannot change its journal.
t76_snapshot
cp "${EVIDENCE}/queue.jsonl" "${EVIDENCE}/at-server-exit.jsonl"
t76_finish_stop
bun "${PROOF}" shutdown "${EVIDENCE}" "${LIFECYCLE}" "${ID}" "${SID}" "${TS}" "${OLD_SERVER}" timeout "${SETTLE_MS}" \
    || fail 'timeout lost its bound/open original or sent Enter'
# AD 0.22.0-rc.3 refuses to pause this uncovered working row and types nothing
# (ErrSpawnNotPausable; its C-c and /exit go only to a waiting typed row),
# then the CLI kills that worker. Its state read retains the conversation for
# real resume.
wait_until 10 'killed worker did not become a finished same-session row' t76_finished
t76_save_row killed
# Discard ONLY consumed stub controls, never the live queue or AD store.
mv "${SCENARIO_BIN}/stub-claude-hooks.${SID}" "${EVIDENCE}/old-worker.controls"
RESTART_MARK="$(ad_shim_mark)"
start_server --live
# Each restarted real message leaves a simulated turn open; drive Stop only
# after observing its exact submitted hash, letting the next FIFO head run.
bun "${PROOF}" recover "${EVIDENCE}" "${LIFECYCLE}" "${ID}" "${SID}" "${TS}" "${NEXT_TS}" "${SCENARIO_BIN}" \
    > "${EVIDENCE}/recover.out" 2> "${EVIDENCE}/recover.err" &
RECOVERY_PID=$!
track_pid "${RECOVERY_PID}"
wait_until 120 'no receipt-backed FIFO recovery after the later launch' t76_row "${ID}" waiting
t76_save_row restarted
wait_until 120 'recovery observer did not finish' _scenario_pid_gone "${RECOVERY_PID}"
wait "${RECOVERY_PID}" || fail 'exact original/successor recovery failed'
DELIVERY_IDLE_WAIT_S=45
DELIVERY_MAX_WAIT_S=120
shared_wait_queue_drained "${KEY}" "${EVIDENCE}/queue.jsonl"
shared_queue_snapshot "${EVIDENCE}/queue.jsonl" "${KEY}" "${EVIDENCE}/queue.jsonl"
ad_cscb_calls "${ID}" "${RESTART_MARK}" - with-pid > "${EVIDENCE}/restart.calls"
bun "${PROOF}" final "${EVIDENCE}" "${LIFECYCLE}" "${ID}" "${SID}" "${TS}" "${NEXT_TS}" \
    || fail 'restart held, duplicated or reordered the interrupted delivery'
stop_server --stop-bots
assert_paired_boot_templates
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
echo "PASS: ${TEST_NAME}"
