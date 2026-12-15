#!/usr/bin/env bash
# ci-requires: test-1
# One installed server, two explicit deliveries, real AD rows and stub launches.
# No model or native terminal interpretation. Runtime qualification needs the RC.
set -euo pipefail
TEST_NAME="test-72-fmk-agent-delivery"
source "$(dirname "$0")/lib/scenario.sh"

PRINTER="${SCENARIO_FIXTURES}/fmk-texts.ts"
LAUNCHES="${SCENARIO_BIN}/stub-claude-launches.jsonl"
BUSY_MODE=wait_turn
mkdir -p "${HOME}/.claude" "${SCENARIO_ROOT}/slack-stub"
printf '{}\n' | write_file "${HOME}/.claude/.claude.json" 600
declare -A NAME KEY ID WORK SID TEMPLATE COVERAGE COUNT CONNECTIONS COLLISIONS
for choice in typed busy_send; do
    label="${choice//_/}"
    NAME[${choice}]="${SCENARIO_TAG}_${choice}"
    KEY[${choice}]="$(persona_key "${NAME[${choice}]}")"
    ID[${choice}]="$(bun "${PRINTER}" personaInstanceId "${KEY[${choice}]}")"
    WORK[${choice}]="$(make_workdir "${choice}")"
    TEMPLATE[${choice}]="$(bun "${PRINTER}" AGENT_DELIVERY_TEMPLATE_NAMES "${choice}")"
    COUNT[${choice}]=0; CONNECTIONS[${choice}]=0; SID[${choice}]=''
    stub_mode "${WORK[${choice}]}" "${STUB_MODE_EXIT_ON_PAUSE}"
    jq -nc --arg bot "$(fake_token bot "${label}")" --arg app "$(fake_token app "${label}")" \
        '{bot_token:$bot,app_token:$app}' | write_file "${SCENARIO_ROOT}/${choice}.credentials.json" 600
    jq -nc --arg name "${NAME[${choice}]}" --arg delivery "${choice}" --arg work "${WORK[${choice}]}" \
        --arg cfg "${HOME}/.claude" --arg creds "${SCENARIO_ROOT}/${choice}.credentials.json" \
        --arg channel "C0T72${label^^}" \
        '{name:$name,agent: "claude",agent_delivery:$delivery,credentials_file:$creds,working_directory:$work,claude_config_dir:$cfg,
          channels:[{id:$channel,delivery:"all"}],permission_prompts:$channel}
          + (if $delivery=="busy_send" then {busy_send_timing:"after_turn"} else {} end)' >> "${SCENARIO_ROOT}/personas.jsonl"
done
COVERAGE[typed]=not_covered; COVERAGE[busy_send]=covered
jq -s --argjson port "${SCENARIO_PORT}" '{personas:.,bind:"127.0.0.1",port:$port,
    health_check_interval:0,session_restart_delay:1,exit_timeout:5,stop_timeout:15,
    test_mcp_drop_endpoint:true}' "${SCENARIO_ROOT}/personas.jsonl" | write_config
jq -nc '{tokens:[{suffix:"typed",label:"typed",user_id:"U0T72TYPED",bot_id:"B0T72TYPED",auth:"ok",connections:"ok"},
    {suffix:"busysend",label:"busysend",user_id:"U0T72BUSY",bot_id:"B0T72BUSY",auth:"ok",connections:"ok"}],
    default:{auth:"invalid_auth",connections:"invalid_auth"}}' > "${SCENARIO_ROOT}/slack-stub/control.json"
SCENARIO_SLACK_RECORD="${SCENARIO_ROOT}/slack-stub/record.jsonl"
bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
    --control "${SCENARIO_ROOT}/slack-stub/control.json" --ready-file "${SCENARIO_ROOT}/slack-stub/ready.json" \
    > "${SCENARIO_ROOT}/slack-stub/out" 2>&1 &
track_pid "$!"
wait_for_file "${SCENARIO_ROOT}/slack-stub/ready.json" 20 'Slack stub not ready'
export CSCB_SLACK_API_URL
CSCB_SLACK_API_URL="$(jq -er .api_url "${SCENARIO_ROOT}/slack-stub/ready.json")"

t72_count() {
    [[ -f "${LAUNCHES}" ]] || { echo 0; return; }
    flock -s "${LAUNCHES}" jq -s --arg id "${ID[$1]}" '[.[]|select(.instance_id==$id)]|length' "${LAUNCHES}"
}
t72_ready() {
    local choice="$1" row
    ad_capture get --instance-id "${ID[${choice}]}"
    (( AD_RC == 0 )) || return 1
    row="$(cat "${AD_OUT}")"
    jq -e --arg id "${ID[${choice}]}" --arg key "${KEY[${choice}]}" --arg coverage "${COVERAGE[${choice}]}" \
        --arg cwd "${WORK[${choice}]}" '.instance_id==$id and .labels.persona==$key and .labels.service=="cscb"
        and .agent=="claude" and .cwd==$cwd and .state=="waiting" and .busy_send==$coverage
        and (.session_id|type=="string" and length>0) and (.jsonl_path|type=="string" and length>0)' \
        <<< "${row}" >/dev/null || return 1
    [[ -s "$(jq -r .jsonl_path <<< "${row}")" ]] || return 1
    [[ "$(count_log "$(matcher '[slack] Session connected: persona ' "(key=${KEY[${choice}]})")")" -gt "${CONNECTIONS[${choice}]}" ]]
}
t72_collision_count() {
    count_log "$(matcher '[slack] spawnForPersona: ErrInstanceIdCollision for ' "$(persona_ref "${NAME[$1]}")")"
}
t72_mark() {
    local choice
    MARK="$(ad_shim_mark)"
    for choice in typed busy_send; do COLLISIONS[${choice}]="$(t72_collision_count "${choice}")"; done
}
t72_check() {
    local leg="$1" choice="$2" kind="$3" row sid calls pos at ppid verb id args launches=0 probes=0 record word index words=() modes=() deliveries=()
    wait_until 150 "${leg}: ${choice} not live/connected with its coverage" t72_ready "${choice}"
    ad_capture get --instance-id "${ID[${choice}]}"
    (( AD_RC == 0 )) || fail 'authoritative get failed'
    row="$(cat "${AD_OUT}")"; sid="$(jq -r .session_id <<< "${row}")"
    if [[ "${kind}" != fresh ]]; then
        [[ -n "${SID[${choice}]}" && "${sid}" == "${SID[${choice}]}" ]] || fail "${leg}: conversation changed"
    fi
    calls="$(ad_cscb_calls "${ID[${choice}]}" "${MARK}" -)"
    printf '%s\n' "${calls}" > "${SCENARIO_ROOT}/${leg}-${choice}.calls"
    while IFS=$'\t' read -r pos at ppid verb id args; do
        [[ "${verb}" == spawn || "${verb}" == resume ]] || continue
        [[ " ${args} " == *" --delivery ${choice} "* ]] || fail "${leg}: ${choice} Launch omitted its delivery"
        _scenario_eval_words words "${args}" || fail "${leg}: cannot decode Launch arguments"
        modes=(); deliveries=()
        for ((index=0; index < ${#words[@]}; index++)); do
            word="${words[index]}"
            case "${word}" in
                --delivery) deliveries+=("${words[index+1]:-}") ;;
                --send-mode) modes+=("${words[index+1]:-}") ;;
                --delivery=*|--send-mode=*|--confirmed-delivery|--confirmed-delivery=*|--confirm-from-transcripts|--confirm-from-transcripts=*|--busy-send-timing|--busy-send-timing=*|--allow-pending|--allow-pending=*)
                    fail "${leg}: duplicate-form or forbidden Launch default/input override" ;;
            esac
        done
        [[ "${#deliveries[@]}" == 1 && "${deliveries[0]}" == "${choice}" ]] || fail "${leg}: wrong or duplicate delivery"
        if [[ "${choice}" == busy_send ]]; then
            [[ "${#modes[@]}" == 1 && "${modes[0]}" == "${BUSY_MODE}" ]] || fail "${leg}: stale or missing Busy Send timing"
        else
            [[ "${#modes[@]}" == 0 ]] || fail "${leg}: Typed Launch carries Busy Send timing"
        fi
        if [[ "${verb}" == spawn ]]; then
            [[ " ${args} " == *" --template ${TEMPLATE[${choice}]} "* ]] || fail "${leg}: wrong Template"
        fi
        # The collision ladder's refused plain spawn is not a worker Launch.
        # Bound it separately; actual worker count and native --resume below
        # still forbid any fresh fallback, including one followed by resume.
        if [[ "${verb}" == spawn && "${kind}" != fresh ]]; then
            _scenario_eval_words words "${args}" || fail "${leg}: cannot decode collision probe arguments"
            for word in "${words[@]}"; do
                case "${word}" in
                    --reuse-finished|--reuse-finished=*) fail "${leg}: reuse collision probe" ;;
                esac
            done
            [[ "${probes}" == 0 && "${launches}" == 0 ]] \
                || fail "${leg}: extra/reuse/out-of-order collision probe"
            probes=$(( probes + 1 ))
            printf 'recorded: Agent Delivery collision probe leg=%s bot=%s caller=%s at=%s delivery=%s\n' \
                "${leg}" "${ID[${choice}]}" "${ppid}" "${at}" "${choice}"
            continue
        fi
        launches=$(( launches + 1 ))
        if [[ "${kind}" == resume ]]; then [[ "${verb}" == resume ]] || fail "${leg}: fresh fallback"; fi
        printf 'recorded: Agent Delivery Launch leg=%s bot=%s caller=%s at=%s verb=%s delivery=%s template=%s\n' \
            "${leg}" "${ID[${choice}]}" "${ppid}" "${at}" "${verb}" "${choice}" \
            "$(if [[ "${verb}" == spawn ]]; then printf '%s' "${TEMPLATE[${choice}]}"; else printf '%s' '-'; fi)"
    done <<< "${calls}"
    [[ "$(t72_collision_count "${choice}")" == "$(( COLLISIONS[${choice}] + probes ))" ]] \
        || fail "${leg}: collision probe lacks its exact own-persona refusal diagnostic"
    if [[ "${kind}" == reconnect && "${choice}" == typed ]]; then
        [[ "${launches}" == 0 && "${calls}" == *'/mcp'*'reconnect'* ]] || fail 'Typed reconnect did not use its live session'
    else
        [[ "${launches}" == 1 ]] || fail "${leg}: expected one ${choice} Launch, got ${launches}"
        COUNT[${choice}]=$(( COUNT[${choice}] + 1 ))
    fi
    [[ "$(t72_count "${choice}")" == "${COUNT[${choice}]}" ]] || fail "${leg}: unexpected worker launch count"
    record="$(flock -s "${LAUNCHES}" jq -sc --arg id "${ID[${choice}]}" '[.[]|select(.instance_id==$id)]|last' "${LAUNCHES}")"
    if [[ "${kind}" != fresh && !( "${kind}" == reconnect && "${choice}" == typed ) ]]; then
        jq -e --arg sid "${sid}" '.argv as $a | [range(0;$a|length) as $i |
          if $a[$i]=="--resume" then $a[$i+1] elif ($a[$i]|startswith("--resume=")) then ($a[$i]|ltrimstr("--resume=")) else empty end]==[$sid]' \
            <<< "${record}" >/dev/null || fail "${leg}: stub was not resumed into the same session"
    fi
    SID[${choice}]="${sid}"
    CONNECTIONS[${choice}]="$(count_log "$(matcher '[slack] Session connected: persona ' "(key=${KEY[${choice}]})")")"
    jq -nc --arg leg "${leg}" --arg delivery "${choice}" --argjson row "${row}" \
        '{leg:$leg,delivery:$delivery,instance_id:$row.instance_id,session_id:$row.session_id,busy_send:$row.busy_send}' \
        | sed 's/^/recorded: Agent Delivery /'
}
t72_cli() {
    cscb_run env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA -u SLACK_DRY_RUN \
        "${SCENARIO_CLI}" "$@" > "${SCENARIO_ROOT}/command.out" 2>&1 || fail "command failed: $*"
    SERVER_PID="$(server_pid)"
    _scenario_add _SCENARIO_SERVER_PIDS "${SERVER_PID}"
    _scenario_cscb_after || fail 'CSCB provenance capture failed'
}
t72_drop() {
    curl -fsS --max-time 20 -X POST -H 'Content-Type: application/json' \
        --data-binary "$(jq -nc --arg persona "$1" '{persona:$persona}')" \
        "http://127.0.0.1:${SCENARIO_PORT}/test/drop-mcp" > /dev/null
}
t72_pair() { local choice; for choice in typed busy_send; do t72_check "$1" "${choice}" "$2"; done; }
t72_peer_mcp() {
    stub_session_sessions "${WORK[$1]}" | jq -ces '
      [.[] | select(.event=="connected")] | select(length>0) |
      {count:length,latest:(last|{session_id,pid})} |
      select((.latest.session_id|type=="string" and length>0) and (.latest.pid|type=="number"))'
}
t72_peer_unchanged() {
    local peer="$1" old_count="$2" old_mcp="$3" verb
    ad_capture get --instance-id "${ID[${peer}]}"
    (( AD_RC == 0 )) && jq -e --arg id "${ID[${peer}]}" --arg sid "${SID[${peer}]}" --arg coverage "${COVERAGE[${peer}]}" \
        '.instance_id==$id and .session_id==$sid and .busy_send==$coverage and .state=="waiting"' "${AD_OUT}" >/dev/null || fail 'named restart changed its peer'
    [[ "$(t72_count "${peer}")" == "${old_count}" ]] || fail 'named restart relaunched its peer'
    for verb in spawn resume pause kill send-keys; do
        [[ "$(cscb_ad_count_between "${MARK}" - "${verb}" "${ID[${peer}]}")" == 0 ]] || fail 'named restart touched its peer'
    done
    [[ "$(t72_peer_mcp "${peer}")" == "${old_mcp}" ]] || fail 'named restart changed its peer MCP connection'
}

t72_mark
start_server --live
t72_pair fresh fresh
# Boot Template calls lie outside every delivery window and never enlarge N3.
assert_paired_boot_templates
t72_mark
stop_server --stop-bots
start_server --live
t72_pair resume resume
t72_mark
for choice in typed busy_send; do t72_drop "${KEY[${choice}]}"; done
t72_pair reconnect reconnect
for choice in typed busy_send; do
    peer=typed; [[ "${choice}" != typed ]] || peer=busy_send
    old_peer="$(t72_count "${peer}")"
    old_peer_mcp="$(t72_peer_mcp "${peer}")" || fail 'peer has no MCP connection before named restart'
    t72_mark
    t72_cli clean_restart "${KEY[${choice}]}"
    t72_check "named-${choice}" "${choice}" resume
    t72_peer_unchanged "${peer}" "${old_peer}" "${old_peer_mcp}"
done
t72_mark
t72_cli clean_restart --server
t72_pair clean-server resume
t72_mark
stop_server
start_server --live
t72_pair server-restart reconnect
# Confirm timing edits while both peers stay live. A subsequent named resume
# takes the current mapping, including omission and change-back; apply itself
# must neither launch a worker nor write a template.
t72_timing_applied() {
    [[ ! -e "${SLACK_STATE_DIR}/config.json.pending" && ! -e "${SLACK_STATE_DIR}/config.json.apply" ]] &&
        configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" > /dev/null
}
for timing in next_step after_turn omitted after_turn; do
    old_peer="$(t72_count typed)"; old_peer_mcp="$(t72_peer_mcp typed)"
    old_busy="$(t72_count busy_send)"; old_busy_mcp="$(t72_peer_mcp busy_send)"
    t72_mark
    jq --arg timing "${timing}" '.personas |= map(if .agent_delivery=="busy_send" then
      (if $timing=="omitted" then del(.busy_send_timing) else .busy_send_timing=$timing end) else . end)' \
        "${SLACK_STATE_DIR}/config.json" | write_config
    wait_until 30 'timing preview missing' pending_has_line "$(matcher "$(persona_ref "${NAME[busy_send]}")" "$(bun "${PRINTER}" BUSY_SEND_TIMING_CHANGE_CLAUSE)")"
    confirm_reload_with_marks "timing-${timing}" "${SLACK_STATE_DIR}/config.json" \
        wait_until 30 'timing edit did not apply' t72_timing_applied
    t72_peer_unchanged typed "${old_peer}" "${old_peer_mcp}"
    t72_peer_unchanged busy_send "${old_busy}" "${old_busy_mcp}"
    BUSY_MODE=steer_turn; [[ "${timing}" != after_turn ]] || BUSY_MODE=wait_turn
    t72_mark
    t72_cli clean_restart "${KEY[busy_send]}"
    t72_check "timing-${timing}" busy_send resume
    t72_peer_unchanged typed "${old_peer}" "${old_peer_mcp}"
done
stop_server --stop-bots
assert_paired_boot_templates
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
echo "PASS: ${TEST_NAME}"
