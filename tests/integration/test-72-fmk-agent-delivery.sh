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
# The Busy Send Persona names its account folder; the Typed Persona sets no
# claude_config_dir, so it uses the default account under HOME. Both resolve
# to the same folder, which the handoff Source names explicitly.
printf '{}\n' | write_file "${HOME}/.claude/.claude.json" 600
printf '{}\n' | write_file "${HOME}/.claude.json" 600
declare -A NAME KEY ID WORK SID TEMPLATE COVERAGE COUNT CONNECTIONS COLLISIONS ORDINARY_SERVER_READS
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
        '{name:$name,agent:"claude",agent_delivery:$delivery,credentials_file:$creds,working_directory:$work,
          channels:[{id:$channel,delivery:"all"}],permission_prompts:$channel}
          + (if $delivery=="busy_send" then {busy_send_timing:"after_turn",claude_config_dir:$cfg} else {} end)' >> "${SCENARIO_ROOT}/personas.jsonl"
done
COVERAGE[typed]=not_covered; COVERAGE[busy_send]=covered
jq -s --argjson port "${SCENARIO_PORT}" '{personas:.,bind:"127.0.0.1",port:$port,
    health_check_interval:0,session_restart_delay:1,exit_timeout:5,stop_timeout:15,
    test_mcp_drop_endpoint:true}' "${SCENARIO_ROOT}/personas.jsonl" | write_config
jq -e '(has("claude_config_dir")|not) and
    ([.personas[]|select(.agent_delivery=="typed")|has("claude_config_dir")]==[false]) and
    ([.personas[]|select(.agent_delivery=="busy_send")|has("claude_config_dir")]==[true])' \
    "${SLACK_STATE_DIR}/config.json" >/dev/null || fail 'Typed Persona must use the default account, Busy Send an explicit one'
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
    local leg="$1" choice="$2" kind="$3" row sid calls pos at ppid verb id args launches=0 probes=0 bound=0 record word reuse predicate words=()
    local i expected_count wants_source seen_flags
    local index modes=() deliveries=()
    wait_until 150 "${leg}: ${choice} not live/connected with its coverage" t72_ready "${choice}"
    ad_capture_retry get --instance-id "${ID[${choice}]}"
    (( AD_RC == 0 )) || fail 'authoritative get failed'
    row="$(cat "${AD_OUT}")"; sid="$(jq -r .session_id <<< "${row}")"
    if [[ "${kind}" == replace ]]; then
        [[ -n "${SID[${choice}]}" && "${sid}" != "${SID[${choice}]}" ]] || fail "${leg}: conversation was not replaced"
    elif [[ "${kind}" == handoff ]]; then
        [[ "${sid}" == "${SOURCE_SID}" && "${sid}" != "${SID[${choice}]}" ]] || fail "${leg}: Source session was not adopted"
    elif [[ "${kind}" != fresh ]]; then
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
        if [[ "${verb}" == resume ]]; then
            # ad_cscb_calls has already separated the verb and removed global
            # selectors. Validate every remaining flag/value pair using Bash
            # builtins, also used by the existing extracted observer controls.
            expected_count=4; wants_source=false; seen_flags=' '
            if [[ ( "${kind}" == handoff || "${kind}" == refusal ) && "${bound}" == 0 ]]; then
                expected_count=6; wants_source=true
                bound=$(( bound + 1 ))
            fi
            if [[ "${choice}" == busy_send ]]; then expected_count=$(( expected_count + 2 )); fi
            [[ "${#words[@]}" == "${expected_count}" ]] || fail "${leg}: unexpected resume parameter count"
            for ((i=0; i<${#words[@]}; i+=2)); do
                [[ "${seen_flags}" != *" ${words[i]} "* ]] || fail "${leg}: duplicate resume parameter"
                seen_flags+="${words[i]} "
                case "${words[i]}" in
                    --instance-id) [[ "${words[i+1]}" == "${ID[${choice}]}" ]] || fail "${leg}: wrong resume target" ;;
                    --delivery) [[ "${words[i+1]}" == "${choice}" ]] || fail "${leg}: wrong resume delivery" ;;
                    --send-mode) [[ "${choice}" == busy_send && "${words[i+1]}" == "${BUSY_MODE}" ]] || fail "${leg}: wrong resume timing" ;;
                    --resume-from) [[ "${wants_source}" == true && "${words[i+1]}" == "${SOURCE_ID}" ]] || fail "${leg}: replayed/wrong Source" ;;
                    *) fail "${leg}: unexpected resume parameter" ;;
                esac
            done
            if [[ "${kind}" == refusal && "${bound}" == 1 && "${launches}" == 0 && " ${args} " == *' --resume-from '* ]]; then
                continue # a real refused call cannot start a worker
            fi
        fi
        if [[ "${verb}" == spawn ]]; then
            [[ " ${args} " == *" --template ${TEMPLATE[${choice}]} "* ]] || fail "${leg}: wrong Template"
        fi
        # The collision ladder's refused plain spawn is not a worker Launch.
        # Bound it separately. Only the resume-disabled start expects a reuse
        # Launch; every ordinary retention leg still forbids fresh fallback.
        if [[ "${verb}" == spawn && "${kind}" != fresh ]]; then
            _scenario_eval_words words "${args}" || fail "${leg}: cannot decode collision probe arguments"
            reuse=false
            for word in "${words[@]}"; do
                case "${word}" in
                    --reuse-finished|--reuse-finished=*) reuse=true ;;
                esac
            done
            if [[ "${reuse}" == true ]]; then
                [[ "${kind}" == replace && "${probes}" == 1 && "${launches}" == 0 ]] \
                    || fail "${leg}: unexpected/repeated/out-of-order reuse Launch"
            else
                [[ "${probes}" == 0 && "${launches}" == 0 ]] \
                    || fail "${leg}: extra/out-of-order collision probe"
                probes=$(( probes + 1 ))
                printf 'recorded: Agent Delivery collision probe leg=%s bot=%s caller=%s at=%s delivery=%s\n' \
                    "${leg}" "${ID[${choice}]}" "${ppid}" "${at}" "${choice}"
                continue
            fi
        fi
        launches=$(( launches + 1 ))
        if [[ "${kind}" == resume || "${kind}" == handoff || "${kind}" == refusal ]]; then [[ "${verb}" == resume ]] || fail "${leg}: fresh fallback"; fi
        if [[ "${kind}" == replace ]]; then [[ "${verb}" == spawn ]] || fail "${leg}: resumed with resume disabled"; fi
        printf 'recorded: Agent Delivery Launch leg=%s bot=%s caller=%s at=%s verb=%s delivery=%s template=%s\n' \
            "${leg}" "${ID[${choice}]}" "${ppid}" "${at}" "${verb}" "${choice}" \
            "$(if [[ "${verb}" == spawn ]]; then printf '%s' "${TEMPLATE[${choice}]}"; else printf '%s' '-'; fi)"
    done <<< "${calls}"
    [[ "$(t72_collision_count "${choice}")" == "$(( COLLISIONS[${choice}] + probes ))" ]] \
        || fail "${leg}: collision probe lacks its exact own-persona refusal diagnostic"
    if [[ "${kind}" == handoff || "${kind}" == refusal ]]; then
        [[ "${bound}" == 1 ]] || fail "${leg}: missing bound resume"
    fi
    if [[ "${kind}" == reconnect && "${choice}" == typed ]]; then
        [[ "${launches}" == 0 && "${calls}" == *'/mcp'*'reconnect'* ]] || fail 'Typed reconnect did not use its live session'
    else
        [[ "${launches}" == 1 ]] || fail "${leg}: expected one ${choice} Launch, got ${launches}"
        COUNT[${choice}]=$(( COUNT[${choice}] + 1 ))
    fi
    [[ "$(t72_count "${choice}")" == "${COUNT[${choice}]}" ]] || fail "${leg}: unexpected worker launch count"
    record="$(flock -s "${LAUNCHES}" jq -sc --arg id "${ID[${choice}]}" '[.[]|select(.instance_id==$id)]|last' "${LAUNCHES}")"
    if [[ "${kind}" == replace ]]; then
        predicate="$(bun "${PRINTER}" agentDeliveryFreshArgvPredicate)"
        jq -e "${predicate}" <<< "${record}" >/dev/null || fail "${leg}: replacement stub used --resume"
    elif [[ "${kind}" != fresh && !( "${kind}" == reconnect && "${choice}" == typed ) ]]; then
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
    ad_capture_retry get --instance-id "${ID[${peer}]}"
    (( AD_RC == 0 )) && jq -e --arg id "${ID[${peer}]}" --arg sid "${SID[${peer}]}" --arg coverage "${COVERAGE[${peer}]}" \
        '.instance_id==$id and .session_id==$sid and .busy_send==$coverage and .state=="waiting"' "${AD_OUT}" >/dev/null || fail 'named restart changed its peer'
    [[ "$(t72_count "${peer}")" == "${old_count}" ]] || fail 'named restart relaunched its peer'
    for verb in spawn resume pause kill send-keys; do
        [[ "$(cscb_ad_count_between "${MARK}" - "${verb}" "${ID[${peer}]}")" == 0 ]] || fail 'named restart touched its peer'
    done
    [[ "$(t72_peer_mcp "${peer}")" == "${old_mcp}" ]] || fail 'named restart changed its peer MCP connection'
}

ACK_ROOT="${SCENARIO_ROOT}/ack"
mkdir -p "${ACK_ROOT}"
ACK_ROUTE="$(bun "${PRINTER}" NAMED_RESTART_ROUTE)"
ACK_WAIT_MS="$(bun "${PRINTER}" NAMED_RESTART_WAIT_MS)"
RETIRED_RECORD="$(bun "${PRINTER}" retiredKeysPath "${SLACK_STATE_DIR}")"
RUNTIME_VERSION="$(jq -er .version "${SCENARIO_INSTALLED_AD_RECORD}")"
# Only a JSON true marks the candidate; a string "true" or any other value does not.
RUNTIME_CANDIDATE="$(jq -r '.candidate_overlay == true' "${SCENARIO_INSTALLED_AD_RECORD}")"
CLIENT_VERSION="$(jq -er .client_version "${SCENARIO_INSTALLED_AD_RECORD}")"
HANDOFF_SUPPORTED="$(bun "${PRINTER}" resumeFromSupported "${RUNTIME_VERSION}")"
[[ "${RUNTIME_CANDIDATE}" != true || "${HANDOFF_SUPPORTED}" == true ]] \
    || fail 'Test 72 candidate must qualify for the Handoff Restart acceptance path'
ACK_INVALID_SOURCE="$(bun "${PRINTER}" HANDOFF_RESTART_INVALID_SOURCE_REASON)"
ACK_VERSION="$(bun "${PRINTER}" HANDOFF_RESTART_VERSION_REASON)"
ACK_DISABLED="$(bun "${PRINTER}" HANDOFF_RESTART_RESUME_DISABLED_REASON)"
ACK_RETIRED="$(bun "${PRINTER}" HANDOFF_RESTART_RETIRED_KEY_REASON)"

t72_ack_leaks() {
    local files=() file
    for file in "${ACK_ROOT}"/*; do [[ ! -f "${file}" ]] || files+=("${file}"); done
    [[ ${#files[@]} == 0 || "$(count_token_like "${files[@]}")" == 0 ]] || fail 'ACK evidence contains token-like output (withheld)'
}
on_exit t72_ack_leaks

# All active observations are outside the two request-only shim cuts. Capture
# both deliveries, native worker/MCP identities and the server's PID/start pair.
t72_ack_identity() {
    local choice pid mcp
    pid="$(server_pid)"
    pid_alive "${pid}" || fail 'ACK server is not alive'
    printf 'server %s %s\n' "${pid}" "$(_scenario_proc_starttime "${pid}")"
    for choice in typed busy_send; do
        ad_capture_retry get --instance-id "${ID[${choice}]}"
        (( AD_RC == 0 )) || fail 'ACK identity get failed'
        jq -c '{instance_id,session_id,state,busy_send,launch_started_at}' "${AD_OUT}"
        printf 'launches %s %s\n' "${choice}" "$(t72_count "${choice}")"
        mcp="$(t72_peer_mcp "${choice}")" || fail 'ACK baseline lacks MCP identity'
        printf '%s\n' "${mcp}"
        pid="$(jq -r .latest.pid <<< "${mcp}")"
        printf 'worker-start %s\n' "$(_scenario_proc_starttime "${pid}")"
    done
}
t72_record_digest() {
    if [[ -e "${RETIRED_RECORD}" ]]; then sha256sum "${RETIRED_RECORD}"; else printf 'absent\n'; fi
}
t72_binding() {
    local kind="$1" choice="$2" agent="$3" request="${4:--}" facts predicate
    facts="$(bun "${PRINTER}" namedRestartStoredFacts "${RETIRED_RECORD}" "${KEY[${choice}]}")"
    predicate="$(bun "${PRINTER}" namedRestartBindingPredicate "${kind}")"
    jq -e --arg agent "${agent}" --arg request "${request}" "${predicate}" <<< "${facts}" > /dev/null \
        || fail "ACK ${kind}: unexpected stored binding"
}
t72_ack_quiescent() {
    local round count line poll_pid
    # Keep the production permission-poll interval unchanged. Let a first
    # tick reconcile freshly connected/removed rows, then issue the request
    # just after the next periodic list has completed. These observer waits
    # are outside the measured window; any call inside it still fails.
    for round in 1 2; do
        count="$(cscb_ad_count list)"
        line="$(wait_for_cscb_ad_call "${count}" 30 'ACK permission poll did not complete' list)"
        _scenario_split_line "${line}"
        poll_pid="${_L_PID}"
        wait_until 30 'ACK permission list still running' _scenario_pid_gone "${poll_pid}"
    done
}
t72_ack() {
    local leg="$1" choice="$2" kind="$3" answer="$4" status="$5" reason="${6:--}"
    local peer=typed agent body predicate before after code digest request old_peer old_mcp
    [[ "${choice}" != typed ]] || peer=busy_send
    # A distinct already-running peer is the source fixture; admission must
    # neither probe nor interrupt it, regardless of its delivery.
    agent="${ID[${peer}]}"
    body="$(bun "${PRINTER}" namedRestartRequest "${kind}" "${KEY[${choice}]}" "${agent}")"
    predicate="$(bun "${PRINTER}" namedRestartAnswerPredicate "${answer}")"
    t72_ack_identity > "${ACK_ROOT}/${leg}.before"
    old_peer="$(t72_count "${peer}")"
    old_mcp="$(t72_peer_mcp "${peer}")"
    digest="$(t72_record_digest)"
    t72_ack_quiescent
    before="$(ad_shim_mark)"
    code="$(curl -sS --max-time "$(( ACK_WAIT_MS / 1000 ))" -X POST -H 'Content-Type: application/json' \
        --data-binary "${body}" -o "${ACK_ROOT}/${leg}.answer" -w '%{http_code}' \
        "http://127.0.0.1:${SCENARIO_PORT}${ACK_ROUTE}")" || fail "${leg}: HTTP transport failed"
    after="$(ad_shim_mark)"
    # Empty verb and no target fragments include global, peer and server calls.
    # A target-only ad_cscb_calls projection would miss those regressions.
    [[ "$(cscb_ad_count_between "${before}" "${after}" '')" == 0 ]] || fail "${leg}: ACK made an AD call"
    [[ "${code}" == "${status}" ]] || fail "${leg}: unexpected HTTP status ${code}"
    t72_ack_leaks
    jq -e --arg key "${KEY[${choice}]}" --arg agent "${agent}" --arg reason "${reason}" \
        "${predicate}" "${ACK_ROOT}/${leg}.answer" > /dev/null || fail "${leg}: unexpected HTTP answer"
    t72_ack_identity > "${ACK_ROOT}/${leg}.after"
    cmp -s "${ACK_ROOT}/${leg}.before" "${ACK_ROOT}/${leg}.after" || fail "${leg}: ACK changed a worker, MCP or server lifetime"
    MARK="${before}"
    t72_peer_unchanged "${peer}" "${old_peer}" "${old_mcp}"
    case "${answer}" in
        refused) [[ "$(t72_record_digest)" == "${digest}" ]] || fail "${leg}: refusal changed the record" ;;
        handoff)
            request="$(jq -r .request_id "${ACK_ROOT}/${leg}.answer")"
            t72_binding present "${choice}" "${agent}" "${request}" ;;
        ordinary) t72_binding absent "${choice}" "${agent}" ;;
    esac
    printf 'recorded: Named Restart ACK leg=%s delivery=%s status=%s ad_calls=0 identities=unchanged store=%s\n' \
        "${leg}" "${choice}" "${status}" "${answer}"
}
t72_ack_pair() {
    local choice
    for choice in typed busy_send; do
        t72_ack "ordinary-${choice}" "${choice}" ordinary ordinary 200
        t72_ack "missing-key-${choice}" "${choice}" missing-key refused 400 'Missing or invalid persona key'
        t72_ack "invalid-json-${choice}" "${choice}" invalid-json refused 400 'Invalid JSON'
        t72_ack "malformed-agent-${choice}" "${choice}" malformed-agent refused 400 "${ACK_INVALID_SOURCE}"
        if [[ "${HANDOFF_SUPPORTED}" == true ]]; then
            t72_ack "handoff-${choice}" "${choice}" handoff handoff 200
            # A refusal with an existing binding must preserve its exact bytes.
            t72_ack "held-malformed-${choice}" "${choice}" malformed-agent refused 400 "${ACK_INVALID_SOURCE}"
            # Clear the unspent binding before any existing lifecycle leg.
            t72_ack "clear-${choice}" "${choice}" ordinary ordinary 200
        else
            t72_ack "below-floor-${choice}" "${choice}" handoff refused 409 "${ACK_VERSION}"
        fi
    done
    printf 'recorded: Named Restart ACK runtime=%s client=%s candidate=%s handoff_supported=%s\n' \
        "${RUNTIME_VERSION}" "${CLIENT_VERSION}" "${RUNTIME_CANDIDATE}" "${HANDOFF_SUPPORTED}"
}
t72_applied() {
    [[ ! -e "${SLACK_STATE_DIR}/config.json.apply" ]] && \
        configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" applied
}
# A key re-added with a changed declaration is a new life, and production gives
# a replacement life no inherited channel choice. Its applied channel list stays
# empty while the input still lists the channel, so `applied` cannot match.
# Require the exact reviewed bytes, whose production read also ties every
# applied list to its life's choices and every other field to the input; then
# the new life with no choice, and the peer's choices equal to its input.
t72_reset_applied() {
    local reset="$1" old="$2" peer="$3" facts
    [[ ! -e "${SLACK_STATE_DIR}/config.json.apply" ]] || return 1
    configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" reviewed || return 1
    facts="$(shared_persona_facts "${KEY[${reset}]}")" || return 1
    jq -e --arg old "${old}" '.assignments == {} and .incarnation != $old' <<< "${facts}" > /dev/null || return 1
    facts="$(shared_persona_facts "${KEY[${peer}]}")" || return 1
    jq -e --slurpfile input "${SLACK_STATE_DIR}/config.json" --arg name "${NAME[${peer}]}" \
        '(.assignments | map_values(.delivery)) == ($input[0].personas[] | select(.name == $name) | .channels | map({key: .id, value: .delivery}) | from_entries)' \
        <<< "${facts}" > /dev/null
}
# t72_confirm <step> <observer...>: name the step before it runs, so a
# truncated log still shows it, and in every failure.
t72_confirm() {
    local step="$1"
    shift
    printf 'recorded: ACK fixture step %s\n' "${step}"
    wait_for_file "${SLACK_STATE_DIR}/config.json.pending" 30 "ACK fixture ${step}: preview missing"
    confirm_reload_with_marks "ACK fixture ${step}" "${SLACK_STATE_DIR}/config.json" \
        wait_until 30 "ACK fixture ${step}: did not apply" "$@"
    wait_until 30 "ACK fixture ${step}: preview not cleared" test ! -e "${SLACK_STATE_DIR}/config.json.pending"
}

# The source is always a newly created, harness-owned row, never a Persona.
# Keep raw gets/logs/transcripts private; diagnostics below contain only fixed
# facts. The existing trap still stops the private tmux server on any failure.
HANDOFF_ROOT="${SCENARIO_ROOT}/handoff"
mkdir -m 700 "${HANDOFF_ROOT}"
SOURCE_ID=''; SOURCE_SID=''; SOURCE_OWNED=0
t72_source_cleanup() {
    [[ "${SOURCE_OWNED}" == 1 ]] || return 0
    ad_capture kill --instance-id "${SOURCE_ID}"
    (( AD_RC == 0 )) || fail 'owned handoff Source cleanup failed'
    SOURCE_OWNED=0
}
on_exit t72_source_cleanup
t72_handoff_leaks() {
    local files=() file
    # Raw AD rows may contain the fixture's intentionally fake saved env;
    # they are inputs, not published diagnostics. Scan every output instead.
    for file in "${HANDOFF_ROOT}"/*.out "${HANDOFF_ROOT}"/*.log "${HANDOFF_ROOT}"/*.evidence; do
        [[ ! -f "${file}" ]] || files+=("${file}")
    done
    [[ ${#files[@]} == 0 || "$(count_token_like "${files[@]}")" == 0 ]] || fail 'handoff evidence contains token-like output (withheld)'
}
on_exit t72_handoff_leaks
t72_handoff_failure() {
    local file
    # After provider refusals, generic log tails could repeat Source holder
    # details. Retain only the checked projection; raw inputs die with HOME.
    for file in "${HANDOFF_ROOT}"/*.evidence; do
        [[ -f "${file}" ]] || continue
        jq -ce 'select((.request|type=="string" and test("^[a-f0-9-]{36}$")) and
            (.kind=="accepted" or .kind=="failed") and (.completed|type=="boolean") and .logs==2) |
            {request:.request,kind:.kind,completed:.completed,logs:.logs}' "${file}" 2>/dev/null \
            | sed 's/^/recorded: Handoff failure evidence /'
    done
}
on_failure t72_handoff_failure
t72_source_ready() {
    ad_capture get --instance-id "${SOURCE_ID}"
    (( AD_RC == 0 )) || return 1
    jq -e --arg id "${SOURCE_ID}" --arg cwd "${WORK[typed]}" --arg sid "${SID[typed]}" \
        '.instance_id==$id and .agent=="claude" and .cwd==$cwd and .labels.service!="cscb" and .state=="waiting"
        and (.session_id|type=="string" and length>0) and .session_id!=$sid
        and (.jsonl_path|type=="string" and length>0)' "${AD_OUT}" >/dev/null || return 1
    [[ -s "$(jq -r .jsonl_path "${AD_OUT}")" ]]
}
t72_source_ended() {
    ad_capture get --instance-id "${SOURCE_ID}"
    (( AD_RC == 0 )) && jq -e '.state=="ended" or .state=="missing"' "${AD_OUT}" >/dev/null
}
t72_source_life() {
    require_ci_image t72_source_life
    require_scenario_home t72_source_life
    # Reuse the bounded ended-life barrier without a new fixture entrypoint,
    # driver seam, timer override, pane read or AD state mutation.
    bun -e '
      const { existsSync, realpathSync, readFileSync, writeFileSync } = await import("node:fs");
      try {
        if (!existsSync("/etc/cscb-ci-image")) throw 0;
        const root = realpathSync(process.env.SCENARIO_ROOT);
        if (!realpathSync(process.env.HOME).startsWith(root + "/")) throw 0;
        const [fixture, mode, input, output] = process.argv.slice(-4);
        if (![input, output].every(p => p.startsWith(root + "/"))) throw 0;
        const { captureLiveLife, waitForLifeExit } = await import(fixture);
        const data = JSON.parse(readFileSync(input, "utf8"));
        if (mode === "capture") writeFileSync(output, JSON.stringify(captureLiveLife(data)), { mode: 0o600, flag: "wx" });
        else if (mode === "exit") await waitForLifeExit(data);
        else throw 0;
      } catch { console.error("FAIL: handoff Source process/session barrier unavailable"); process.exit(1); }
    ' "${SCENARIO_FIXTURES}/ended-life.ts" "$1" "$2" "${3:-${HANDOFF_ROOT}/source.life}"
}
# AD compares the account folders it resolves from each row's saved extra env,
# so prove what the rows saved, not only what config.json asked for. A direct
# read-only store read (as Test 25's expect_config_dir_env), outside the AD
# shim, so no call budget changes. Values are compared, never printed.
t72_saved_selectors() {
    local choice row
    for choice in typed busy_send; do
        row="$(ad_store_row "${ID[${choice}]}")" || fail "saved selector: could not read the ${choice} row"
        row="$(jq -ce '.[0] | .extra_env |= (if type == "string" then fromjson else . end)
            | select((.extra_env | type) == "object")' <<< "${row}")" \
            || fail "saved selector: the ${choice} row has no valid saved env object"
        if [[ "${choice}" == typed ]]; then
            jq -e '.extra_env | has("CLAUDE_CONFIG_DIR") | not' <<< "${row}" > /dev/null \
                || fail 'saved selector: the Typed row saved CLAUDE_CONFIG_DIR'
        else
            jq -e --arg dir "${HOME}/.claude" '.extra_env.CLAUDE_CONFIG_DIR == $dir' <<< "${row}" > /dev/null \
                || fail 'saved selector: the Busy Send row lost its explicit CLAUDE_CONFIG_DIR'
        fi
    done
    printf 'recorded: Handoff saved selectors typed=absent busy_send=explicit\n'
}
t72_source_spawn() {
    local leg="$1"
    SOURCE_ID="${SCENARIO_TAG}_source_${leg}"
    # Native AD supplies the registered hooks. A Bot Template would also
    # attach this unmanaged Source to CSCB's MCP stream for the shared cwd.
    ad_capture spawn --instance-id "${SOURCE_ID}" --agent claude --cwd "${WORK[typed]}" \
        --delivery typed --extra-env "CLAUDE_CONFIG_DIR=${HOME}/.claude"
    (( AD_RC == 0 )) || fail 'could not create the private Source'
    SOURCE_OWNED=1
    wait_until 150 'Source did not report in with a distinct transcript' t72_source_ready
    cp "${AD_OUT}" "${HANDOFF_ROOT}/${leg}.source-row"
    SOURCE_SID="$(jq -r .session_id "${AD_OUT}")"
}

# Attribute calls through the existing process-start-aware shim projection.
# No total-call ceiling is widened for the CLI-owned final observation.
#
# The shim records each call's start. In its opt-in `.errors` sidecar it also
# records, for each get, the native AD error name that get answered (`-` for
# none) and when its answer ended (after AD closed its standard error, before
# the caller could read it). No call carries the CSCB operation that made it,
# so no call is set aside by timing.
# - Source: only a non-empty Source is compared. The server never names it;
#   the CLI reads it once, between its precheck probe and its teardown.
# - Id-less calls: the CLI may make one `version` (its startup gate) before
#   its precheck; any other id-less CLI call fails. A server
#   `list --label service=cscb` names no row (the permission poll's
#   whole-store list) and is counted apart. Any other id-less server call
#   joins the relaunch sequence below.
# - Retries: a get is a retry only when its caller's previous counted Target
#   call was a get that answered native ErrStoreBusy, it starts at least
#   AD_CALL_TRY_SPACING_MS after that busy answer ended, and the read has made
#   fewer than AD_CALL_TRIES physical tries. A get with no error record, or
#   with another answer, licenses no retry. The CLI folds only its precheck
#   and teardown gets, which retry ErrStoreBusy.
# Every other server Target call, poll reads and statuses included, joins the
# relaunch sequence, except the launches t72_check pins (spawn, resume). The
# handoff's sequence is compared with the ordinary restart's and recorded as
# diagnostic evidence; a mismatch fails nothing, because poll timing alone
# changes the sequence and no call carries its operation. A handoff with no
# ordinary sequence to compare fails.
T72_CALL_TRIES="$(bun "${PRINTER}" AD_CALL_TRIES)"
T72_RETRY_SPACING_MS="$(bun "${PRINTER}" AD_CALL_TRY_SPACING_MS)"
[[ "${T72_CALL_TRIES}" =~ ^[1-9][0-9]?$ && "${T72_RETRY_SPACING_MS}" =~ ^[1-9][0-9]{0,6}$ ]] \
    || fail 'unreadable production AD call retry policy'
T72_RETRY_SPACING_US=$(( T72_RETRY_SPACING_MS * 1000 ))
declare -A T72_END=() T72_ERR=() T72_ANSWERED=()
# Exit upper bounds (microseconds) keyed <pid>:<parent>:<call start>. A
# duplicate end is no proof; a call without an end stays unproven.
t72_call_ends() {
    local kind end pid ppid start key
    T72_END=()
    [[ -f "${SCENARIO_AD_SHIM_LOG}.ends" ]] || return 0
    # read skips an unterminated last line, which may still be being written.
    while IFS=$'\t' read -r kind end _ pid ppid start; do
        [[ "${kind}" == end-v1 && "${end}" =~ ^[0-9]{1,12}[.][0-9]{6}$ ]] || continue
        key="${pid}:${ppid}:${start}"
        if [[ -n "${T72_END[${key}]:-}" ]]; then T72_END[${key}]=duplicate; continue; fi
        T72_END[${key}]=$(( 10#${end%.*} * 1000000 + 10#${end#*.} ))
    done < "${SCENARIO_AD_SHIM_LOG}.ends"
}
# Native answers of gets keyed <pid>:<parent>:<call start>: an AD error name,
# or `-` for none, and when that answer ended (microseconds). A duplicate
# or untimed record proves nothing.
t72_call_errors() {
    local kind name answered pid ppid start key
    T72_ERR=(); T72_ANSWERED=()
    [[ -f "${SCENARIO_AD_SHIM_LOG}.errors" ]] || return 0
    while IFS=$'\t' read -r kind name answered pid ppid start; do
        [[ "${kind}" == err-v1 && "${name}" =~ ^(-|Err[A-Za-z][A-Za-z0-9]*)$ ]] || continue
        key="${pid}:${ppid}:${start}"
        if [[ -n "${T72_ERR[${key}]:-}" ]]; then T72_ERR[${key}]=duplicate; continue; fi
        if [[ ! "${answered}" =~ ^[0-9]{1,12}[.][0-9]{6}$ ]]; then T72_ERR[${key}]=untimed; continue; fi
        T72_ERR[${key}]="${name}"
        T72_ANSWERED[${key}]=$(( 10#${answered%.*} * 1000000 + 10#${answered#*.} ))
    done < "${SCENARIO_AD_SHIM_LOG}.errors"
}
t72_carries_id() {
    case " $1 " in
        *' --instance-id '* | *' --instance-id='*) return 0 ;;
    esac
    return 1
}
# t72_retry <previous get's native answer, or empty> <when it ended, or empty> <start> <physical tries so far>
t72_retry() {
    [[ "$1" == ErrStoreBusy && "$2" =~ ^[0-9]+$ ]] && (( $4 < T72_CALL_TRIES && $3 - $2 >= T72_RETRY_SPACING_US ))
}
t72_cli_regions() {
    local choice="$1" from="$2" to="$3" kind="$4" source="${5:-}" leg="${6:-}"
    local target="${ID[${choice}]}" rows n=0 i key pos at parent verb id argv pid row
    local -a r_pos=() r_us=() r_parent=() r_verb=() r_id=() r_argv=() r_err=() r_answered=() r_idless=() idless=()
    t72_call_errors
    rows="$(_scenario_cscb_ad_rows t72_cli_regions '' '' "${from}" "${to}" with-pid)"
    while IFS=$'\t' read -r pos at parent verb id argv pid; do
        [[ -n "${pos}" ]] || continue
        [[ "${pid}" =~ ^[1-9][0-9]*$ && "${at}" =~ ^[0-9]{1,12}[.][0-9]{6}$ ]] || fail 'unreadable AD call row'
        r_pos[n]="${pos}"; r_parent[n]="${parent}"; r_verb[n]="${verb}"; r_id[n]="${id}"; r_argv[n]="${argv}"
        r_us[n]=$(( 10#${at%.*} * 1000000 + 10#${at#*.} ))
        key="${pid}:${parent}:${at}"; r_err[n]="${T72_ERR[${key}]:-}"; r_answered[n]="${T72_ANSWERED[${key}]:-}"
        r_idless[n]=0
        if [[ "${id}" == - ]] && ! t72_carries_id "${argv}"; then r_idless[n]=1; fi
        n=$(( n + 1 ))
    done <<< "${rows}"
    local cli='' cli_first='' gets=0 panes=0 pauses=0 statuses=0 source_gets=0 last='' stage=precheck
    local relaunch='' ticks=0 server_retries=0 cli_retries=0 versions=0 is_source
    local server_err='' server_answered='' server_tries=0 cli_err='' cli_answered='' cli_tries=0
    for (( i = 0; i < n; i++ )); do
        _scenario_in_window "${r_pos[i]}" "${from}" "${to}" || continue
        verb="${r_verb[i]}"; id="${r_id[i]}"
        if [[ "${r_parent[i]}" == "${SERVER_PID}" ]]; then
            if (( r_idless[i] )); then
                if [[ "${verb}" == list && "${r_argv[i]}" == *' list --label service=cscb' ]]; then
                    ticks=$(( ticks + 1 ))
                else
                    relaunch+="id-less-${verb} "
                fi
                continue
            fi
            [[ -z "${source}" || "${id}" != "${source}" ]] || fail 'server looked up the Source'
            [[ "${id}" == "${target}" ]] || continue # another persona's row
            case "${verb}" in
                spawn | resume) server_err=''; continue ;;
                get)
                    if t72_retry "${server_err}" "${server_answered}" "${r_us[i]}" "${server_tries}"; then
                        server_retries=$(( server_retries + 1 )); server_tries=$(( server_tries + 1 ))
                        server_err="${r_err[i]}"; server_answered="${r_answered[i]}"
                        continue
                    fi
                    server_err="${r_err[i]}"; server_answered="${r_answered[i]}"; server_tries=1 ;;
                *) server_err='' ;;
            esac
            relaunch+="${verb} "
            continue
        fi
        if (( r_idless[i] )); then idless+=("${r_parent[i]} ${verb} ${i}"); continue; fi
        if [[ -n "${source}" && "${id}" == "${source}" ]]; then is_source=1
        elif [[ "${id}" == "${target}" ]]; then is_source=0
        else continue; fi
        [[ -z "${cli}" || "${cli}" == "${r_parent[i]}" ]] || fail 'ambiguous CLI call provenance'
        [[ -n "${cli}" ]] || cli_first="${i}"
        cli="${r_parent[i]}"
        if (( is_source )); then
            [[ "${kind}" == handoff && "${stage}" == source && "${verb}" == get ]] || fail 'Source was reread or changed by CSCB'
            source_gets=$(( source_gets + 1 )); stage=teardown; cli_err=''
            continue
        fi
        case "${verb}" in
            get)
                if [[ "${stage}" == pane || "${stage}" == pause ]] && t72_retry "${cli_err}" "${cli_answered}" "${r_us[i]}" "${cli_tries}"; then
                    cli_retries=$(( cli_retries + 1 )); cli_tries=$(( cli_tries + 1 ))
                    cli_err="${r_err[i]}"; cli_answered="${r_answered[i]}"
                    continue
                fi
                gets=$(( gets + 1 )); cli_err="${r_err[i]}"; cli_answered="${r_answered[i]}"; cli_tries=1
                case "${stage}" in
                    precheck) stage=pane ;;
                    teardown) stage=pause ;;
                    waiting) [[ "${kind}" == handoff ]] || fail 'ordinary restart added a final get'; stage=final ;;
                    *) fail 'extra/out-of-order CLI get' ;;
                esac ;;
            read-pane)
                [[ "${stage}" == pane ]] || fail 'extra/out-of-order CLI precheck probe'
                panes=$(( panes + 1 )); stage=teardown; cli_err=''
                [[ "${kind}" != handoff ]] || stage=source ;;
            pause)
                [[ "${stage}" == pause ]] || fail 'extra/out-of-order CLI pause'
                pauses=$(( pauses + 1 )); stage=waiting; cli_err='' ;;
            status)
                [[ "${stage}" == waiting ]] || fail 'CLI added a post-observation wait'
                statuses=$(( statuses + 1 )); cli_err='' ;;
            *) fail 'unexpected CLI operation in successful ordinary teardown' ;;
        esac
        last="${verb}"
    done
    for row in "${idless[@]}"; do
        read -r parent verb i <<< "${row}"
        [[ "${parent}" == "${cli}" ]] || continue # another CSCB process
        [[ "${verb}" == version && "${versions}" == 0 && -n "${cli_first}" ]] && (( i < cli_first )) \
            || fail 'CLI made an id-less call other than its one startup version check'
        versions=1
    done
    [[ "${panes}" == 1 && "${pauses}" == 1 && "${statuses}" -gt 0 ]] || fail 'missing ordinary precheck/teardown/wait'
    relaunch="${relaunch% }"; relaunch="${relaunch// /,}"
    if [[ "${kind}" == handoff ]]; then
        [[ "${gets}" == 3 && "${source_gets}" == 1 && "${last}" == get && "${stage}" == final ]] || fail 'missing separate single final Original get'
        [[ -n "${ORDINARY_SERVER_READS[${choice}]+set}" ]] || fail 'handoff has no ordinary relaunch baseline'
    else
        [[ "${gets}" == 2 && "${source_gets}" == 0 && "${last}" == status ]] || fail 'ordinary restart changed CLI reads'
        ORDINARY_SERVER_READS[${choice}]="${relaunch}"
    fi
    printf 'recorded: Handoff call regions kind=%s original_gets=%s source_gets=%s precheck_probes=%s pauses=%s final_gets=%s cli_retries=%s relaunch=%s server_retries=%s poll_ticks=%s\n' \
        "${kind}" "${gets}" "${source_gets}" "${panes}" "${pauses}" "$(if [[ "${kind}" == handoff ]]; then echo 1; else echo 0; fi)" \
        "${cli_retries}" "${relaunch:--}" "${server_retries}" "${ticks}"
    if [[ "${kind}" == handoff ]]; then
        local ordinary="${ORDINARY_SERVER_READS[${choice}]}"
        printf 'recorded: Handoff relaunch comparison leg=%s persona=%s match=%s ordinary=%s handoff=%s\n' \
            "${leg:--}" "${choice}" "$(if [[ "${relaunch}" == "${ordinary}" ]]; then echo yes; else echo no; fi)" \
            "${ordinary:--}" "${relaunch:--}"
    fi
}
# t72_move_check <target> <source> <session> <trail-window> <resume-start> <resume-end-us or ->:
# select every Target move first and require exactly one, none on the Source
# and no restore; then that move's session, origin and time. The trail stamps
# whole milliseconds, so the move's true time lies in [ts, ts + 1 ms); it must
# fall inside the successful resume call. A refusal therefore has no move
# before its ordinary fallback.
t72_move_check() {
    local target="$1" source="$2" sid="$3" trail="$4" start="$5" end_us="$6" move move_sid move_origin move_ts move_us start_us
    move="$(jq -ers --arg target "${target}" --arg source "${source}" '
        [.[] | select(.event == "ad.resume.moved_to_pending")] as $moves
        | [$moves[] | select(.instance_id == $target)] as $own
        | if ($own | length) == 1 and ([$moves[] | select(.instance_id == $source)] | length) == 0
            and ([.[] | select(.instance_id == $target and .event == "ad.resume.restored")] | length) == 0
          then [$own[0].session_id, $own[0].source, $own[0].ts] | map(tostring) | @tsv else empty end' \
        "${trail}")" || fail 'missing unique AD move to the reported-in session'
    IFS=$'\t' read -r move_sid move_origin move_ts <<< "${move}"
    [[ "${move_sid}" == "${sid}" && "${move_origin}" == ad_resume ]] || fail 'AD move names another session or origin'
    move_us="$(date -u -d "${move_ts}" +%s%6N 2> /dev/null)" && [[ "${move_us}" =~ ^[0-9]+$ ]] || fail 'AD move time unreadable'
    [[ "${start}" =~ ^[0-9]{1,12}[.][0-9]{6}$ ]] || fail 'successful resume time unreadable'
    start_us=$(( 10#${start%.*} * 1000000 + 10#${start#*.} ))
    (( move_us + 1000 > start_us )) || fail 'AD move precedes the successful resume'
    [[ ! "${end_us}" =~ ^[0-9]+$ ]] || (( move_us <= end_us )) || fail 'AD move follows the successful resume'
}
t72_handoff() {
    local leg="$1" kind="$2" old_sid="${SID[typed]}" peer_count peer_mcp clean_mark server_mark end rc
    local mcp worker mcp_pid stat rest state parent calls pos at caller verb id argv call_pid successful_at='' successful_pid='' trail_mark
    peer_count="$(t72_count busy_send)"; peer_mcp="$(t72_peer_mcp busy_send)"
    clean_mark="$(wc -l < "${SLACK_STATE_DIR}/clean_restart.log")"
    server_mark="$(wc -l < "${SLACK_STATE_DIR}/server.log")"
    trail_mark="$(wc -l < "${SCENARIO_AD_ROOT}/ad-trail.jsonl")"
    t72_mark
    # Production's whole operation bound, not a handoff-specific new wait.
    local bound
    bound="$(bun "${PRINTER}" namedHandoffCommandBoundS "${SLACK_STATE_DIR}/config.json" \
        2> "${HANDOFF_ROOT}/${leg}.bound-errors-input")" || fail 'handoff command bound unavailable'
    _scenario_cscb_bounded "${bound}" "${HANDOFF_ROOT}/${leg}.out" run env \
        -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA -u SLACK_DRY_RUN \
        "${SCENARIO_CLI}" clean_restart "${KEY[typed]}" --from-agent "${SOURCE_ID}"
    rc="${_SCENARIO_BOUNDED_RC}"
    _scenario_cscb_after || fail 'handoff CLI provenance capture failed'
    if [[ "${kind}" == accepted ]]; then [[ "${rc}" == 0 ]] || fail 'handoff CLI did not report completion'; else
        [[ "${rc}" == 1 ]] || fail 'refused adoption falsely completed or CLI timed out'
    fi
    if [[ "${kind}" == accepted ]]; then t72_check "${leg}" typed handoff; else t72_check "${leg}" typed refusal; fi
    end="$(ad_shim_mark)"
    t72_cli_regions typed "${MARK}" "${end}" handoff "${SOURCE_ID}" "${leg}"
    ad_capture_retry get --instance-id "${ID[typed]}"
    (( AD_RC == 0 )) || fail 'final Original observation failed'
    cp "${AD_OUT}" "${HANDOFF_ROOT}/${leg}.final-row"
    t72_source_life capture "${HANDOFF_ROOT}/${leg}.final-row" "${HANDOFF_ROOT}/${leg}.original.life"
    worker="$(jq -r .pid "${HANDOFF_ROOT}/${leg}.original.life")"
    mcp="$(t72_peer_mcp typed)"; mcp_pid="$(jq -r .latest.pid <<< "${mcp}")"
    read -r stat < "/proc/${mcp_pid}/stat"
    rest="${stat##*) }"; read -r state parent _ <<< "${rest}"
    [[ "${parent}" == "${worker}" && -n "$(_scenario_proc_starttime "${worker}")" ]] \
        || fail 'new MCP connection does not belong to the reported-in worker'
    # Pair the successful server invocation with AD's real move trail. A
    # refused adoption has no move; only its ordinary fallback has one.
    calls="$(ad_cscb_calls "${ID[typed]}" "${MARK}" "${end}" with-pid)"
    while IFS=$'\t' read -r pos at caller verb id argv call_pid; do
        [[ "${caller}" == "${SERVER_PID}" && "${verb}" == resume ]] || continue
        if [[ "${kind}" == failed && " ${argv} " == *' --resume-from '* ]]; then continue; fi
        [[ -z "${successful_at}" ]] || fail 'extra successful resume candidate'
        successful_at="${at}"; successful_pid="${call_pid}"
    done <<< "${calls}"
    [[ -n "${successful_at}" ]] || fail 'missing server resume invocation'
    tail -n "+$(( trail_mark + 1 ))" "${SCENARIO_AD_ROOT}/ad-trail.jsonl" > "${HANDOFF_ROOT}/${leg}.trail-input"
    t72_call_ends
    t72_move_check "${ID[typed]}" "${SOURCE_ID}" "${SID[typed]}" "${HANDOFF_ROOT}/${leg}.trail-input" \
        "${successful_at}" "${T72_END[${successful_pid}:${SERVER_PID}:${successful_at}]:--}"
    # t72_check bound the actual resumed argv and fresh MCP connection to
    # this AD session. Its peer check also retains the original worker PID.
    t72_peer_unchanged busy_send "${peer_count}" "${peer_mcp}"
    t72_binding absent typed "${SOURCE_ID}"
    tail -n "+$(( clean_mark + 1 ))" "${SLACK_STATE_DIR}/clean_restart.log" > "${HANDOFF_ROOT}/${leg}.clean.log"
    tail -n "+$(( server_mark + 1 ))" "${SLACK_STATE_DIR}/server.log" > "${HANDOFF_ROOT}/${leg}.server.log"
    bun "${PRINTER}" handoffScenarioEvidence "${kind}" "${KEY[typed]}" "${NAME[typed]}" "${SOURCE_ID}" \
        "${old_sid}" "${SOURCE_SID}" "${HANDOFF_ROOT}/${leg}.final-row" "${HANDOFF_ROOT}/${leg}.clean.log" \
        "${HANDOFF_ROOT}/${leg}.server.log" "${HANDOFF_ROOT}/${leg}.out" > "${HANDOFF_ROOT}/${leg}.evidence" \
        2> "${HANDOFF_ROOT}/${leg}.printer-errors-input" || fail 'handoff observed evidence did not match the production builders'
    t72_handoff_leaks
    printf 'recorded: Handoff Restart leg=%s cli_status=%s ' "${leg}" "${rc}"
    cat "${HANDOFF_ROOT}/${leg}.evidence"
}

t72_mark
# Opt in to the shim's private native-answer record for gets (t72_retry).
( umask 077; : > "${SCENARIO_AD_SHIM_LOG}.errors" ) || fail 'could not create the AD shim error record'
start_server --live
t72_pair fresh fresh
# Boot Template calls lie outside every delivery window and never enlarge N3.
assert_paired_boot_templates
t72_ack_pair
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
    t72_cli_regions "${choice}" "${MARK}" "$(ad_shim_mark)" ordinary
    t72_peer_unchanged "${peer}" "${old_peer}" "${old_peer_mcp}"
done
if [[ "${HANDOFF_SUPPORTED}" == true ]]; then
    SCENARIO_LOG_TAIL_LINES=0 # private provider/log inputs; fixed failure projection above
    # The image checker already validated the installed record against the
    # runtime/client bytes. Retain actual identity, not a version-only claim.
    jq -e '.commit|type=="string" and test("^[0-9a-f]{40}$")' "${SCENARIO_INSTALLED_AD_RECORD}" >/dev/null \
        || fail 'handoff runtime lacks a validated AD commit identity'
    jq -e '.client_tarball_sha256|type=="string" and test("^[0-9a-f]{64}$")' "${SCENARIO_INSTALLED_AD_RECORD}" >/dev/null \
        || fail 'handoff runtime lacks a validated client identity'
    jq -c '{version,commit,client_version,client_tarball_sha256,candidate_overlay}' "${SCENARIO_INSTALLED_AD_RECORD}" \
        | sed 's/^/recorded: Handoff runtime /'
    t72_saved_selectors
    t72_source_spawn adopted
    t72_source_life capture "${HANDOFF_ROOT}/adopted.source-row"
    t72_source_cleanup
    wait_until 30 'owned Source row did not finish' t72_source_ended
    t72_source_life exit "${HANDOFF_ROOT}/source.life"
    t72_handoff adopted accepted
    # Ordinary restart and explicit own-ID both keep the adopted session and
    # have no final lookup. The spent binding cannot be replayed.
    for control in no-replay own-id; do
        old_peer="$(t72_count busy_send)"; old_peer_mcp="$(t72_peer_mcp busy_send)"
        t72_mark
        if [[ "${control}" == own-id ]]; then t72_cli clean_restart "${KEY[typed]}" --from-agent "${ID[typed]}"; else
            t72_cli clean_restart "${KEY[typed]}"
        fi
        t72_check "${control}" typed resume
        t72_cli_regions typed "${MARK}" "$(ad_shim_mark)" ordinary
        t72_binding absent typed "${SOURCE_ID}"
        t72_peer_unchanged busy_send "${old_peer}" "${old_peer_mcp}"
    done
    # A new compatible Source remains alive throughout this request: AD's
    # real provider must mark its refusal. No shim fault or seeded result.
    t72_source_spawn refused
    t72_handoff refused failed
    with_ad_read_retry t72_source_ready || fail 'refusal control interrupted its live Source'
    [[ "$(jq -r .session_id "${AD_OUT}")" == "${SOURCE_SID}" ]] || fail 'refusal changed its Source session'
    # Explicitly clean this owned Source, with the same process/session proof.
    # Use a second exclusive life file; never overwrite a prior barrier.
    mv "${HANDOFF_ROOT}/source.life" "${HANDOFF_ROOT}/adopted.life"
    t72_source_life capture "${HANDOFF_ROOT}/refused.source-row"
    t72_source_cleanup
    wait_until 30 'refused Source did not finish on cleanup' t72_source_ended
    t72_source_life exit "${HANDOFF_ROOT}/source.life"
else
    printf 'recorded: Handoff Restart UNAVAILABLE runtime=%s (below exported feature floor); no adoption proof\n' "${RUNTIME_VERSION}"
fi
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
if [[ "${HANDOFF_SUPPORTED}" == true ]]; then
    # resume_enabled is a start-time setting: the apply records it in the
    # applied configuration at once, and only the next start runs it. Confirm
    # that, then start a new server with ended workers so both deliveries prove
    # the disabled-resume replacement path. All baselines precede the ACK cuts.
    jq '.resume_enabled=false' "${SLACK_STATE_DIR}/config.json" | write_config
    t72_confirm resume-disabled t72_applied
    t72_mark
    stop_server --stop-bots
    start_server --live
    t72_pair resume-disabled-start replace
    for choice in typed busy_send; do
        t72_ack "resume-disabled-${choice}" "${choice}" handoff refused 409 "${ACK_DISABLED}"
        t72_ack "disabled-ordinary-${choice}" "${choice}" ordinary ordinary 200
    done
    jq '.resume_enabled=true' "${SLACK_STATE_DIR}/config.json" | write_config
    t72_confirm resume-restored t72_applied
    t72_mark
    stop_server --stop-bots
    start_server --live
    t72_pair resume-restored-start resume
    # Obtain retirement through the real confirmed removal, then re-add the
    # same key with an unavailable directory so no new life clears retirement.
    # Never write the installed store behind the running server.
    cp "${SLACK_STATE_DIR}/config.json" "${ACK_ROOT}/both-personas.json"
    TYPED_LIFE="$(shared_persona_facts "${KEY[typed]}" | jq -er .incarnation)" || fail 'typed life unreadable before removal'
    jq '.personas |= .[1:]' "${SLACK_STATE_DIR}/config.json" | write_config
    t72_confirm remove-typed t72_applied
    jq --arg missing "${SCENARIO_ROOT}/unavailable-typed-work" '.personas[0].working_directory=$missing' \
        "${ACK_ROOT}/both-personas.json" | write_config
    t72_confirm readd-typed t72_reset_applied typed "${TYPED_LIFE}" busy_send
    t72_binding retired typed "${ID[busy_send]}"
    t72_ack retired-key typed handoff refused 409 "${ACK_RETIRED}"
fi
stop_server --stop-bots
assert_paired_boot_templates
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
echo "PASS: ${TEST_NAME}"
