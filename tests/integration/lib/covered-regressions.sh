#!/usr/bin/env bash
# Small native covered counterparts; sourced after the original Typed checks.
# Reuse scenario.sh's installed client, shims, real stub and bounded observers.

# Capture the recorded launch, not a process identity adopted at signal time.
covered_regression_capture_worker() {
    require_ci_image covered_regression_capture_worker
    require_scenario_home covered_regression_capture_worker
    _scenario_check_instance_id covered_regression_capture_worker "${COV_ID}"
    local recorded
    recorded="$(_scenario_store_read covered_regression_capture_worker \
        "SELECT instance_id, session_id, tmux_session_name, launch_token, pid, proc_starttime, pane_id, pane_pid, pane_starttime FROM spawns WHERE instance_id = '${COV_ID}'" json)" || return 1
    jq -e --arg id "${COV_ID}" --arg sid "${COV_SESSION}" --arg name "${COV_NATIVE_SESSION}" '
        select(length==1)|.[0]|select(.instance_id==$id and .session_id==$sid and .tmux_session_name==$name) |
        select((.pid|type)=="number" and .pid>0 and .pid==.pane_pid and
          (.proc_starttime|tostring|test("^[0-9]+$")) and (.proc_starttime|tostring)==(.pane_starttime|tostring) and
          (.pane_id|test("^%[0-9]+$")) and (.launch_token|test("^[0-9a-f]{16}$")))' \
        <<< "${recorded}" > "${COV_DIR}/worker-identity.json" || return 1
    covered_regression_worker_matches || return 1
}

# No state inference: private tmux metadata, exact ownership labels and recorded
# process start identity must all still match. Never reads process environments.
covered_regression_worker_matches() {
    require_ci_image covered_regression_worker_matches
    require_scenario_home covered_regression_worker_matches
    _scenario_tmux_check covered_regression_worker_matches
    local pid start pane token panes sid name listed listed_pid count=0 owner store
    [[ -s "${COV_DIR}/worker-identity.json" ]] || return 1
    pid="$(jq -er .pid "${COV_DIR}/worker-identity.json")" || return 1
    start="$(jq -er '.proc_starttime|tostring' "${COV_DIR}/worker-identity.json")" || return 1
    pane="$(jq -er .pane_id "${COV_DIR}/worker-identity.json")" || return 1
    token="$(jq -er .launch_token "${COV_DIR}/worker-identity.json")" || return 1
    [[ "${pid}" =~ ^[1-9][0-9]*$ && "${start}" =~ ^[0-9]+$ && "${pane}" =~ ^%[0-9]+$ && "${token}" =~ ^[0-9a-f]{16}$ ]] || return 1
    [[ "$(_scenario_proc_starttime "${pid}")" == "${start}" ]] || return 1
    covered_regression_process_owned "${pid}" || return 1
    panes="$(_scenario_tmux list-panes -a -F '#{session_id} #{session_name} #{pane_id} #{pane_pid}')" || return 1
    while read -r sid name listed listed_pid; do
        [[ "${name}" == "${COV_NATIVE_SESSION}" && "${listed}" == "${pane}" && "${listed_pid}" == "${pid}" ]] || continue
        [[ "${sid}" =~ ^\$[0-9]+$ ]] || return 1
        store="$(ad_store_id)" || return 1
        owner="$(_scenario_tmux show-options -qv -t "${sid}" @ad_owner)" || return 1
        [[ "${owner}" == "ad1 ${token} ${sid} ${COV_ID} ${store}" ]] || return 1
        owner="$(_scenario_tmux show-options -p -qv -t "${pane}" @ad_pane)" || return 1
        [[ "${owner}" == "${token} ${pane}" ]] || return 1
        count=$(( count + 1 ))
    done <<< "${panes}"
    (( count == 1 )) || return 1
    [[ "$(_scenario_proc_starttime "${pid}")" == "${start}" ]]
}

covered_regression_process_owned() {
    require_ci_image covered_regression_process_owned
    require_scenario_home covered_regression_process_owned
    [[ -O "/proc/$1" && "$(readlink "/proc/$1/cwd")" == "${COV_WORK}" ]]
}

covered_regression_release_worker() {
    require_ci_image covered_regression_release_worker
    require_scenario_home covered_regression_release_worker
    if [[ "${COV_SUSPENDED_PID:-0}" =~ ^[1-9][0-9]*$ ]] && covered_regression_worker_matches \
        && [[ "${COV_SUSPENDED_PID}" == "$(jq -r .pid "${COV_DIR}/worker-identity.json")" \
           && "${COV_SUSPENDED_START}" == "$(jq -r '.proc_starttime|tostring' "${COV_DIR}/worker-identity.json")" ]]; then
        kill -CONT "${COV_SUSPENDED_PID}" || true
    fi
    COV_SUSPENDED_PID=0
}

covered_regression_suspend_worker() {
    require_ci_image covered_regression_suspend_worker
    require_scenario_home covered_regression_suspend_worker
    ad_capture_retry get --instance-id "${COV_ID}"
    (( AD_RC == 0 )) || fail 'covered fixture cannot read its worker identity'
    jq -e --arg id "${COV_ID}" --arg sid "${COV_SESSION}" \
        '.instance_id==$id and .session_id==$sid and .state=="waiting" and .busy_send=="covered" and
          .process_liveness=="alive" and .liveness_note==null and .liveness_unverified_since==null' "${AD_OUT}" > /dev/null \
        || fail 'covered fixture refuses to suspend an unverified worker'
    local recorded current
    [[ -s "${COV_DIR}/worker-identity.json" ]] || fail 'covered fixture has no established launch identity'
    recorded="$(cat "${COV_DIR}/worker-identity.json")" || fail 'covered fixture has no established launch identity'
    jq -e --argjson old "${recorded}" '(has("pid")|not) or .pid==$old.pid' "${AD_OUT}" > /dev/null \
        || fail 'covered fixture row names a foreign process'
    current="$(_scenario_store_read covered_regression_suspend_worker \
        "SELECT instance_id, session_id, tmux_session_name, launch_token, pid, proc_starttime, pane_id, pane_pid, pane_starttime FROM spawns WHERE instance_id = '${COV_ID}'" json)" \
        || fail 'covered fixture cannot recheck its recorded launch'
    jq -e --argjson old "${recorded}" 'length==1 and .[0]==$old' <<< "${current}" > /dev/null \
        || fail 'covered fixture launch identity changed before suspension'
    covered_regression_worker_matches || fail 'covered fixture worker/pane ownership is not verified'
    COV_SUSPENDED_PID="$(jq -er .pid <<< "${recorded}")"
    COV_SUSPENDED_START="$(jq -er '.proc_starttime|tostring' <<< "${recorded}")"
    on_before_cleanup covered_regression_release_worker
    kill -STOP "${COV_SUSPENDED_PID}" || fail 'covered fixture could not suspend its own worker'
}

covered_regression_term_ready() {
    covered_regression_worker_matches || return 1
    jq -es --arg command "$1" --arg id "${COV_ID}" --arg sid "${COV_SESSION}" \
        --argjson pid "$(jq -r .pid "${COV_DIR}/worker-identity.json")" \
        'any(.[]; .command==$command and .instance_id==$id and .session_id==$sid and .pid==$pid)' \
        "${SCENARIO_BIN}/stub-claude-hooks.${COV_SESSION}.jsonl" > /dev/null
}

covered_regression_reset_term() {
    require_ci_image covered_regression_reset_term
    require_scenario_home covered_regression_reset_term
    [[ "${COV_TERM_FAULT:-0}" == 1 ]] || return 0
    covered_regression_term_fault off
}

covered_regression_term_fault() {
    require_ci_image covered_regression_term_fault
    require_scenario_home covered_regression_term_fault
    covered_regression_worker_matches || fail 'TERM fault refuses an unowned worker'
    local command=term-normal
    if [[ "$1" == on ]]; then
        command=term-resistant
        COV_TERM_FAULT=1
        on_before_cleanup covered_regression_reset_term
    fi
    printf '%s\n' "${command}" >> "${SCENARIO_BIN}/stub-claude-hooks.${COV_SESSION}"
    wait_until 10 'owned TERM fault readiness missing' covered_regression_term_ready "${command}"
    [[ "$1" == on ]] || COV_TERM_FAULT=0
}

covered_regression_pause_snapshot() {
    require_ci_image covered_regression_pause_snapshot
    require_scenario_home covered_regression_pause_snapshot
    # Explicit projections only: no saved env, arguments or process environ.
    local table
    for table in spawns busy_send_launches busy_send_pause_claims; do
        case "${table}" in
            spawns) _scenario_store_read covered_regression_pause_snapshot "SELECT instance_id,session_id,launch_token,pid,proc_starttime,pane_id,pane_pid,pane_starttime FROM spawns WHERE instance_id='${COV_ID}'" json ;;
            busy_send_launches) _scenario_store_read covered_regression_pause_snapshot "SELECT launch_id,instance_id,launch_token,phase FROM busy_send_launches WHERE instance_id='${COV_ID}'" json ;;
            busy_send_pause_claims) _scenario_store_read covered_regression_pause_snapshot "SELECT claim_id,instance_id,launch_id,state,signal_kind,signal_intent_at_ms,call_outcome,call_cause FROM busy_send_pause_claims WHERE instance_id='${COV_ID}'" json ;;
        esac > "${COV_DIR}/pause-${table}.json" 2> "${COV_DIR}/pause-${table}.err" || true
    done
    local pid
    pid="$(jq -r .pid "${COV_DIR}/worker-identity.json")"
    # The recorded PID's stat/status are identity/signal state, never cmdline
    # or environment. Include all launch-owned process identities from AD.
    _scenario_store_read covered_regression_pause_snapshot "SELECT p.launch_id,p.role,p.pid,p.start_time FROM busy_send_launch_processes p JOIN busy_send_launches l ON p.launch_id=l.launch_id WHERE l.instance_id='${COV_ID}'" json \
        > "${COV_DIR}/pause-processes.json" 2> "${COV_DIR}/pause-processes.err" || true
    { cat "/proc/${pid}/stat"; sed -n '/^State:/p;/^Pid:/p;/^PPid:/p;/^SigIgn:/p;/^SigPnd:/p;/^ShdPnd:/p' "/proc/${pid}/status"; } \
        > "${COV_DIR}/pause-process.out" 2> "${COV_DIR}/pause-process.err" || true
    local start
    while IFS=$'\t' read -r pid start; do
        [[ "${pid}" =~ ^[1-9][0-9]*$ && "${start}" =~ ^[0-9]+$ ]] || continue
        if [[ "$(_scenario_proc_starttime "${pid}")" == "${start}" ]]; then
            { cat "/proc/${pid}/stat"; sed -n '/^State:/p;/^Pid:/p;/^PPid:/p;/^SigIgn:/p' "/proc/${pid}/status"; } \
                > "${COV_DIR}/pause-owned-${pid}.out" 2> "${COV_DIR}/pause-owned-${pid}.err" || true
        else
            printf 'recorded process is gone or its identity changed\n' > "${COV_DIR}/pause-owned-${pid}.out"
        fi
    done < <(jq -r '.[]|[.pid,.start_time]|@tsv' "${COV_DIR}/pause-processes.json" 2> /dev/null)
}

covered_regression_keep_evidence() {
    require_ci_image covered_regression_keep_evidence
    require_scenario_home covered_regression_keep_evidence
    [[ -d "${COV_DIR:-}" ]] || return 0
    local file output="/test-results/${TEST_NAME}-covered" files=()
    for file in "${COV_JOURNAL:-}" "${COV_DIR}/lookup.json" "${COV_DIR}/lookup.err" "${COV_DIR}/lookup.rc" \
        "${COV_DIR}/idle-head.json" "${COV_DIR}/idle-next.json" "${COV_DIR}/idle-control.json" \
        "${COV_DIR}/held.out" "${COV_DIR}/held.err" "${COV_DIR}/final.out" "${COV_DIR}/final.err" \
        "${COV_DIR}/row.json" "${COV_DIR}/worker-identity.json" "${COV_DIR}/head-history.json" \
        "${COV_DIR}"/pause.* "${COV_DIR}"/pause-*.json "${COV_DIR}"/pause-*.out "${COV_DIR}"/pause-*.err; do
        [[ ! -f "${file}" ]] || files+=("${file}")
    done
    if [[ "${COV_DIR}" == */covered-evidence-held-idle-* ]]; then
        output="${output}-${COV_DIR##*covered-evidence-}"
        files+=("${SLACK_STATE_DIR}/server.log" "${COV_SLACK_RECORD}")
    fi
    (( ${#files[@]} > 0 )) || return 0
    [[ "$(count_token_like "${files[@]}")" == 0 ]] || fail 'covered retained evidence failed leak check'
    mkdir -p "${output}"
    for file in "${files[@]}"; do cp -- "${file}" "${output}/$(basename "${file}")"; done
}

covered_regression_row() {
    ad_capture get --instance-id "${1:-${COV_ID}}"
    (( AD_RC == 0 )) || return 1
    cp -- "${AD_OUT}" "${COV_DIR}/row.json"
}

covered_regression_ready() {
    covered_regression_row "${1:-${COV_ID}}" || return 1
    jq -e --arg id "${1:-${COV_ID}}" '.instance_id==$id and .state=="waiting" and .busy_send=="covered" and
      (.session_id|type=="string" and length>0) and (.jsonl_path|type=="string" and length>0)' "${COV_DIR}/row.json" > /dev/null
}

covered_regression_start() {
    require_ci_image covered_regression_start
    require_scenario_home covered_regression_start
    start_server --live
    printf '%s\n' "${SERVER_PID}" >> "${COV_DIR}/server"
}

covered_regression_setup() {
    require_ci_image covered_regression_setup
    require_scenario_home covered_regression_setup
    local case_name="$1" peer="${2:-none}" mode="${3:-at-once}" config
    [[ -z "$(server_pid)" ]] || fail 'covered regression requires the preceding server to be stopped'
    COV_DIR="${SCENARIO_ROOT}/covered-evidence-${case_name}"
    mkdir -p "${COV_DIR}/config"
    on_before_cleanup covered_regression_keep_evidence
    COV_NAME="${SCENARIO_TAG}covered${case_name//-/}"
    COV_KEY="$(persona_key "${COV_NAME}")"
    COV_ID="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" personaInstanceId "${COV_KEY}")"
    COV_CHANNEL="$(scenario_id C "covered-${case_name}")"
    COV_LABEL="${SCENARIO_TAG}covered${case_name//[-_]/}1"
    COV_WORK="$(make_workdir "covered-${case_name}")"
    stub_mode "${COV_WORK}" "${mode}"
    local bot_token app_token
    bot_token="$(fake_token bot "${COV_LABEL}")"
    app_token="$(fake_token app "${COV_LABEL}")"
    printf '{"bot_token":"%s","app_token":"%s"}\n' "${bot_token}" "${app_token}" \
        | write_file "${COV_DIR}/credentials.json" 600
    config="$(jq -nc --arg name "${COV_NAME}" --arg work "${COV_WORK}" --arg cfg "${COV_DIR}/config" \
        --arg creds "${COV_DIR}/credentials.json" --arg ch "${COV_CHANNEL}" --argjson port "${SCENARIO_PORT}" \
        '{personas:[{name:$name,agent: "claude",agent_delivery:"busy_send",working_directory:$work,claude_config_dir:$cfg,
          credentials_file:$creds,channels:[{id:$ch,delivery:"all"}],permission_prompts:$ch}],bind:"127.0.0.1",port:$port,
          health_check_interval:0,session_restart_delay:0,exit_timeout:0,stop_hook_bootstrap:false,
          queued_ack_reaction:"c8_queued",ack_reaction:"c8_done"}')"
    if [[ "${peer}" != none ]]; then
        COV_PEER_NAME="${COV_NAME%${case_name//-/}}peer${case_name//-/}"
        COV_PEER_KEY="$(persona_key "${COV_PEER_NAME}")"
        COV_PEER_ID="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" personaInstanceId "${COV_PEER_KEY}")"
        COV_PEER_WORK="$(make_workdir "covered-${case_name}-peer")"
        stub_mode "${COV_PEER_WORK}" at-once
        mkdir "${COV_DIR}/peer-config"
        bot_token="$(fake_token bot "${COV_LABEL}p")"
        app_token="$(fake_token app "${COV_LABEL}p")"
        printf '{"bot_token":"%s","app_token":"%s"}\n' "${bot_token}" "${app_token}" \
            | write_file "${COV_DIR}/peer-credentials.json" 600
        config="$(jq -c --arg name "${COV_PEER_NAME}" --arg work "${COV_PEER_WORK}" --arg cfg "${COV_DIR}/peer-config" \
            --arg creds "${COV_DIR}/peer-credentials.json" --arg delivery "${peer}" --arg ch "${COV_CHANNEL}P" \
            '.personas += [{name:$name,agent: "claude",agent_delivery:$delivery,working_directory:$work,claude_config_dir:$cfg,
              credentials_file:$creds,channels:[{id:$ch,delivery:"all"}],permission_prompts:$ch}]' <<< "${config}")"
    fi
    if [[ "${case_name}" == latch ]]; then
        config="$(jq -c --argjson block "${TEST_TIMER_BLOCK}" '.test_timer_overrides=$block' <<< "${config}")"
    fi
    if [[ "${case_name}" == abandon ]]; then
        config="$(jq -c '.stop_hook_bootstrap=true' <<< "${config}")"
    fi
    if [[ "${case_name}" == held-idle-* ]]; then
        config="$(jq -c --arg timing "${case_name#held-idle-}" --argjson block "${COV_IDLE_TIMER_BLOCK}" \
            '.personas[0].busy_send_timing=$timing | .test_timer_overrides=$block' <<< "${config}")"
    fi
    COV_STUB="${COV_DIR}/slack"
    mkdir "${COV_STUB}"
    jq -nc --arg a "${COV_LABEL}" --arg b "${COV_LABEL}p" --arg ch "${COV_CHANNEL}" '{tokens:[
      {suffix:$a,label:$a,auth:"ok",connections:"ok",memberships:[$ch]},
      {suffix:$b,label:$b,auth:"ok",connections:"ok",memberships:[($ch+"P")]}],
      default:{auth:"invalid_auth",connections:"invalid_auth"}}' | write_file "${COV_STUB}/control.json"
    COV_SLACK_RECORD="${COV_STUB}/record.jsonl"
    bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${COV_SLACK_RECORD}" \
        --control "${COV_STUB}/control.json" --ready-file "${COV_STUB}/ready.json" > "${COV_STUB}/out" 2>&1 &
    COV_SLACK_PID=$!
    track_pid "${COV_SLACK_PID}"
    wait_for_file "${COV_STUB}/ready.json" 30 'covered Slack fixture did not start'
    CSCB_SLACK_API_URL="$(jq -r .api_url "${COV_STUB}/ready.json")"
    export CSCB_SLACK_API_URL
    SCENARIO_SLACK_RECORD="${COV_SLACK_RECORD}"
    SCENARIO_SLACK_STUB_URL="${CSCB_SLACK_API_URL%/api/}"
    new_state_dir "covered-${case_name}"
    printf '%s\n' "${config}" | write_config
    COV_JOURNAL="${SLACK_STATE_DIR}/queue/${COV_KEY}.jsonl"
    COV_START_MARK="$(ad_shim_mark)"
    covered_regression_start
    wait_until 90 'covered native setup did not report waiting/covered' covered_regression_ready
    wait_for_log "$(session_connected_match "${COV_NAME}")" 60 'covered native route did not connect'
    wait_membership_complete "${COV_NAME}"
    covered_lifecycle_snapshot "${COV_ID}" "${COV_DIR}/before.json" "${SERVER_PID}" || fail "covered lifecycle snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    COV_SESSION="$(jq -r .session_id "${COV_DIR}/before.json")"
    COV_NATIVE_SESSION="$(jq -r .tmux_session_name "${COV_DIR}/before.json")"
    if [[ "${case_name}" == teardown || "${case_name}" == abandon ]]; then
        covered_regression_capture_worker || fail 'covered setup cannot establish its private worker launch'
    fi
    if [[ "${peer}" != none ]]; then
        wait_for_log "$(session_connected_match "${COV_PEER_NAME}")" 60 'covered regression peer did not connect'
        wait_membership_complete "${COV_PEER_NAME}"
        covered_lifecycle_row_snapshot "${COV_PEER_ID}" "${COV_DIR}/peer-before.json" || fail "covered lifecycle row snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    fi
}

covered_regression_reconnect() {
    require_ci_image covered_regression_reconnect
    require_scenario_home covered_regression_reconnect
    stop_server
    covered_lifecycle_snapshot "${COV_ID}" "${COV_DIR}/before.json" "${SERVER_PID}" || fail "covered lifecycle snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    covered_regression_start
    wait_for_count "$(session_connected_match "${COV_NAME}")" 2 90 'covered reconnect has no new route'
    wait_until 60 'covered reconnect did not return waiting' covered_regression_ready
    covered_lifecycle_snapshot "${COV_ID}" "${COV_DIR}/after.json" "${SERVER_PID}" || fail "covered lifecycle snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    covered_lifecycle_assert "${COV_KEY}" "${COV_DIR}/before.json" "${COV_DIR}/after.json"
}

covered_regression_head() {
    [[ -f "${COV_JOURNAL}" ]] || return 1
    jq -ces --arg text "$1" '[.[]|select(.kind=="accepted" and .compact==null and .text==$text)] |
      select(length==1)|.[0]' "${COV_JOURNAL}" > "${COV_DIR}/head.json" || return 1
    jq -r .seq "${COV_DIR}/head.json" > "${COV_DIR}/seq"
}

covered_regression_lookup() {
    local intent caller request seq
    seq="$(cat "${COV_DIR}/seq")"
    intent="$(jq -ces --argjson seq "${seq}" '[.[]|select(.seq==$seq and .kind=="submitted")]|select(length==1)|.[0]' "${COV_JOURNAL}")" || return 1
    caller="$(jq -r .caller_uuid <<< "${intent}")"
    request="$(jq -r .delivery_request_id <<< "${intent}")"
    ad_capture get-delivery --caller-uuid "${caller}" --delivery-request-id "${request}"
    printf '%s\n' "${AD_RC}" > "${COV_DIR}/lookup.rc"
    cp -- "${AD_OUT}" "${COV_DIR}/lookup.json"
    cp -- "${AD_ERR}" "${COV_DIR}/lookup.err"
    (( AD_RC == 0 )) || return 1
    covered_regression_row
}

covered_regression_proof() {
    require_ci_image covered_regression_proof
    require_scenario_home covered_regression_proof
    bun "${SCENARIO_FIXTURES}/covered-regression-assertions.ts" "$1" "${COV_DIR}" "${SLACK_STATE_DIR}" \
        "${COV_KEY}" "${COV_ID}" "${SCENARIO_AD_SHIM_LOG}"
}


covered_regression_unadmitted() {
    covered_regression_lookup || return 1
    covered_regression_proof unadmitted > "${COV_DIR}/held.out" 2> "${COV_DIR}/held.err"
}


covered_regression_final() {
    covered_regression_lookup || return 1
    covered_regression_proof "${1:-final}" > "${COV_DIR}/final.out" 2> "${COV_DIR}/final.err"
}

covered_regression_pause_refused() {
    [[ "$(cat "${COV_DIR}/pause.rc")" != 0 ]] && jq -es 'length==1 and
      .[0].err_name=="ErrSpawnNotPausable" and .[0].err_details.cause=="exit_uncertain" and
      .[0].err_details.signal_sent==true' "${COV_DIR}/pause.out" "${COV_DIR}/pause.err" > /dev/null
}

covered_regression_teardown() {
    require_ci_image covered_regression_teardown
    require_scenario_home covered_regression_teardown
    covered_regression_setup teardown busy_send
    covered_regression_term_fault on
    tmux_shim_mode fail-kill
    ad_capture pause --instance-id "${COV_ID}"
    # Preserve the actual answer before any diagnostic get overwrites AD_*.
    printf '%s\n' "${AD_RC}" > "${COV_DIR}/pause.rc"
    cp -- "${AD_OUT}" "${COV_DIR}/pause.out"
    cp -- "${AD_ERR}" "${COV_DIR}/pause.err"
    covered_regression_pause_snapshot
    covered_regression_keep_evidence
    covered_regression_pause_refused || fail 'covered shutdown did not actually refuse with exit_uncertain; inspect retained pause evidence for AD contract violation'
    local U_ID="${COV_ID}" U_NAME="${COV_NAME}" U_SESSION="${COV_NATIVE_SESSION}" out command pid last peer_before call_mark
    peer_before="$(cat "${COV_DIR}/peer-before.json")"
    for command in CLI_COMMAND_CLEAN_RESTART CLI_COMMAND_STOP_BOTS; do
        t21_mark
        call_mark="$(ad_shim_mark)"
        pid="$(server_pid)"
        out="${COV_DIR}/${command}.out"
        if [[ "${command}" == CLI_COMMAND_CLEAN_RESTART ]]; then
            t21_cli "${out}" clean_restart "${SERVER_FLAG}"
        else
            t21_cli "${out}" stop --stop-bots
        fi
        [[ "${T21_RC}" == 1 ]] || fail 'covered partial teardown did not exit exactly 1'
        (( $(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" read-pane "${COV_ID}") >= 1 )) || fail 'covered teardown skipped its precheck'
        (( $(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" pause "${COV_ID}") >= 1 )) || fail 'covered teardown skipped native pause'
        t21_check_kill_failed_persona U "${command}" "${out}" \
            "$(if [[ "${command}" == CLI_COMMAND_CLEAN_RESTART ]]; then printf '%s' "${SLACK_STATE_DIR}/clean_restart.log"; else printf '%s' "${out}"; fi)" \
            "$(if [[ "${command}" == CLI_COMMAND_CLEAN_RESTART ]]; then printf '%s' "${MARK_CLEAN}"; else printf 0; fi)" 'covered partial teardown'
        t21_value last teardownNotStoppedLine "${command}" 1
        t21_check_last_line "${out}" "${last}" 'covered partial teardown'
        [[ "$(t21_count_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" "] [${KILL_FAILED_LABEL}] ")" == 1 ]] || fail 'covered teardown failure count included its healthy peer'
        t21_check_rows_kept 'covered refused worker' U
        if [[ "${command}" == CLI_COMMAND_CLEAN_RESTART ]]; then
            SERVER_PID="$(server_pid)"
            [[ -n "${SERVER_PID}" && "${SERVER_PID}" != "${pid}" ]] && pid_alive "${SERVER_PID}" || fail 'failed covered clean_restart did not restart after AD answered'
            printf '%s\n' "${SERVER_PID}" >> "${COV_DIR}/server"
            wait_until 60 'healthy covered peer did not return' covered_regression_ready "${COV_PEER_ID}"
            covered_lifecycle_row_snapshot "${COV_PEER_ID}" "${COV_DIR}/row.json" || fail "covered lifecycle row snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
            jq -e --argjson old "${peer_before}" '.session_id==$old.session_id and
              .fixture_process_identity.pid!=$old.fixture_process_identity.pid and .busy_send=="covered"' "${COV_DIR}/row.json" > /dev/null || fail 'healthy peer lost its Conversation/resume'
            [[ "$(ad_cscb_calls "${COV_PEER_ID}" "${call_mark}" - | awk -F '\t' '$4=="resume" && $6 ~ /--delivery busy_send/ {n++} END {print n+0}')" == 1 ]] || fail 'healthy peer lacks its explicit covered resume'
            wait_for_count "$(session_connected_match "${COV_PEER_NAME}")" 2 "${ROW_WAIT_S}" 'healthy covered peer reconnect did not complete'
            T21_COMPLETION_SERVER="${SERVER_PID}"
            T21_COMPLETION_FROM="${call_mark}"
            on_failure t21_completion_diagnostics
            wait_until "${ROW_WAIT_S}" 'covered restarted server still owns outstanding AD calls' t21_reconnect_complete
        else
            wait_until "${SERVER_GONE_S}" 'failed covered stop restarted or left its daemon' t21_server_down
            [[ ! -e "${SLACK_STATE_DIR}/server.pid" && "$(t21_servers_since "${MARK_TIME}")" == 0 ]] || fail 'covered stop incorrectly restarted its server'
            ad_capture_retry get --instance-id "${COV_PEER_ID}"
            (( AD_RC == 0 )) && jq -e '.state=="ended" or .state=="missing"' "${AD_OUT}" > /dev/null || fail 'healthy covered teardown did not finish/preserve its row'
        fi
    done
    [[ "$(jq -s '[.[]|select(.event=="api" and .method=="chat.postMessage")]|length' "${COV_SLACK_RECORD}")" == 0 ]] || fail 'covered CLI teardown posted a false Slack result'
    tmux_shim_mode log
    covered_regression_term_fault off
    echo 'recorded: covered partial teardown: native exit_uncertain; checked kill refusal; healthy peer; exit=1; rows kept'
}

covered_regression_latch() {
    require_ci_image covered_regression_latch
    require_scenario_home covered_regression_latch
    covered_regression_setup latch
    stop_server
    local started back latch_head rounds from to before_count first=0 previous=0 s_pos s_us c_pos c_us
    started="$(p1_proc_starttime 'covered note fixture' "${COV_ID}" null)"
    ad_owner_global_set > /dev/null
    ad_capture find-missing
    (( AD_RC == 0 )) || fail 'covered note fixture could not judge ownership'
    with_ad_read_retry covered_regression_row
    jq -e '.busy_send=="covered" and .state=="waiting" and .liveness_note=="provenance_conflict"' "${COV_DIR}/row.json" > /dev/null || fail 'covered note fixture did not produce its native conflict'
    covered_regression_start
    latch_head="$(fmk_text conflictLatchSetLineHead "${COV_KEY}" latched)"
    wait_for_log "${latch_head}" 60 'covered ownership note never latched'
    PERSONA_NAME[${COV_KEY}]="${COV_NAME}"; PERSONA_ID[${COV_KEY}]="${COV_ID}"
    CASE_OF[${COV_KEY}]="${CASE_OF[${CN_KEY}]}"; STEP_OF[${COV_KEY}]="${STEP_OF[${CN_KEY}]}"
    CALL_OF[${COV_KEY}]="${CALL_NONE}"; READ_OF[${COV_KEY}]=get; ANSWER_OF[${COV_KEY}]="${ANSWER_OF[${CN_KEY}]}"
    p1_round_lines "${COV_KEY}"
    from="$(ad_shim_mark)"
    before_count="$(count_log "${STILL_LINE[${COV_KEY}]}")"
    wait_for_count "${STILL_LINE[${COV_KEY}]}" "$(( before_count + 2 ))" "$(( 2 * INTERVAL_S + 2 * SETTLE_S ))" 'covered hold has no cadence evidence'
    to="$(ad_shim_mark)"
    rounds="$(latch_rounds 'covered hold' "${COV_KEY}" "${from}" "${to}")"
    while read -r s_pos s_us c_pos c_us; do
        [[ -n "${s_pos}" ]] || continue
        if (( previous )); then check_cadence 'covered hold' "${previous}" "${s_us}" "${c_us}" "${CALL_NONE}"; fi
        previous="${s_us}"; first=$(( first + 1 ))
    done <<< "${rounds}"
    (( first >= 2 )) || fail 'covered hold lacks two provenance-filtered read-only rounds'
    ad_owner_global_unset
    back="$(p1_proc_starttime 'covered authority restored' "${COV_ID}" "${started}")"
    [[ "${back}" == null ]] || fail 'covered note identity was not restored from its fixture state'
    wait_for_count "$(session_connected_match "${COV_NAME}")" 2 90 'covered clear did not reconnect'
    wait_until 60 'covered cleared row did not return waiting/covered' covered_regression_ready
    covered_lifecycle_snapshot "${COV_ID}" "${COV_DIR}/after.json" "${SERVER_PID}" || fail "covered lifecycle snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    covered_lifecycle_assert "${COV_KEY}" "${COV_DIR}/before.json" "${COV_DIR}/after.json"
    stop_server --stop-bots
}

covered_regression_rename() {
    require_ci_image covered_regression_rename
    require_scenario_home covered_regression_rename
    covered_regression_setup rename typed
    stop_server
    covered_lifecycle_snapshot "${COV_ID}" "${COV_DIR}/before.json" "${SERVER_PID}" || fail "covered lifecycle snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    local renamed="${SCENARIO_TAG}covered-renamed" unrelated="${SCENARIO_TAG}covered-unrelated" identity current mark calls latch_head relatch_head clear_head round_line
    "${SCENARIO_REAL_TMUX}" rename-session -t "=${COV_NATIVE_SESSION}" "${renamed}"
    "${SCENARIO_REAL_TMUX}" new-session -d -s "${unrelated}" cat
    identity="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${unrelated}:" '#{session_id} #{pane_id} #{pane_pid}')"
    jq -nc --arg name "${unrelated}" --arg identity "${identity}" --arg log "${SCENARIO_TMUX_SHIM_LOG}" \
        --argjson mark "$(tmux_shim_mark)" '{targets:([$name]+($identity|split(" ")|.[0:2])),log:$log,mark:$mark}' \
        > "${COV_DIR}/unrelated.json"
    mark="$(ad_shim_mark)"
    covered_regression_start
    latch_head="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" conflictLatchSetLineHead "${COV_KEY}" latched)"
    relatch_head="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" conflictLatchSetLineHead "${COV_KEY}" relatched)"
    local own_case
    own_case="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" LATCH_CASE_OWN_ID)"
    clear_head="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" latchClearedLine "${COV_KEY}" "${own_case}" "${COV_NATIVE_SESSION}" posted LATCH_RECOVERY_REASON_ROW_GONE)"
    clear_head="${clear_head%% — *} — "
    wait_until 90 'covered rename neither reconnected nor honoured an ownership refusal' covered_regression_rename_answer "${latch_head}" "${relatch_head}" "${clear_head}"
    if covered_regression_rename_latched "${latch_head}" "${relatch_head}" "${clear_head}"; then
        round_line="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" latchRecheckRoundLine "${COV_NAME}" "${own_case}" STEP CALL ANSWER)"
        COV_HOLD_ROUND_HEAD="${round_line%%case=*}case="
        COV_HOLD_MARK="$(ad_shim_mark)"
        COV_HOLD_ROUNDS="$(count_log "${COV_HOLD_ROUND_HEAD}")"
        COV_HOLD_OUTCOME=""
        wait_until "$(( 2 * (RECHECK_S + SETTLE_S) + 60 ))" 'covered rename has no verified held rechecks or recovery' \
            covered_regression_hold_observed "${latch_head}" "${relatch_head}" "${clear_head}"
        if [[ "${COV_HOLD_OUTCOME}" == recovered ]] \
            || ! covered_regression_rename_latched "${latch_head}" "${relatch_head}" "${clear_head}"; then
            covered_regression_rename_recovered
        else
            with_ad_read_retry covered_regression_row
            jq -e --arg id "${COV_ID}" --arg sid "${COV_SESSION}" '.instance_id==$id and .busy_send=="covered" and .session_id==$sid' \
                "${COV_DIR}/row.json" > /dev/null || fail 'covered rename refusal lost its authoritative row/history'
            # Re-check through the final authoritative observation as well.
            covered_regression_hold_observed "${latch_head}" "${relatch_head}" "${clear_head}" \
                || fail 'covered rename hold lost its observed boundary'
            if [[ "${COV_HOLD_OUTCOME}" == recovered ]]; then covered_regression_rename_recovered; fi
            echo 'recorded: covered rename observed two own read-only ownership rechecks or verified recovery'
        fi
    else
        covered_regression_rename_recovered
    fi
    wait_for_count "$(session_connected_match "${COV_PEER_NAME}")" 2 60 'covered rename peer did not keep serving'
    covered_lifecycle_row_snapshot "${COV_PEER_ID}" "${COV_DIR}/peer-after.json" || fail "covered lifecycle row snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    jq -e --slurpfile old "${COV_DIR}/peer-before.json" \
        '.session_id==$old[0].session_id and .fixture_process_identity==$old[0].fixture_process_identity and
          .tmux_session_name==$old[0].tmux_session_name and .state=="waiting" and .busy_send=="not_covered"' "${COV_DIR}/peer-after.json" > /dev/null || fail 'covered rename replaced its healthy retained-worker sibling'
    calls="$(ad_cscb_calls "${COV_PEER_ID}" "${mark}" -)"
    ! awk -F '\t' '$4 ~ /^(pause|resume|kill)$/ || ($4=="spawn" && $6 ~ /--reuse-finished/) {bad=1} END {exit !bad}' <<< "${calls}" || fail 'covered rename performed a sibling lifecycle action'
    current="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${unrelated}:" '#{session_id} #{pane_id} #{pane_pid}')"
    [[ "${current}" == "${identity}" ]] || fail 'covered rename touched an unrelated session'
    covered_regression_proof unrelated
    stop_server --stop-bots
}

covered_regression_rename_recovered() {
    wait_until 60 'covered renamed row did not return covered/waiting' covered_regression_ready
    wait_for_count "$(session_connected_match "${COV_NAME}")" 2 90 'covered renamed recovery lacks its own MCP connection'
    covered_lifecycle_snapshot "${COV_ID}" "${COV_DIR}/after.json" "${SERVER_PID}" || fail "covered lifecycle snapshot: ${COVERED_LIFECYCLE_FAILURE:-unavailable}"
    covered_lifecycle_assert "${COV_KEY}" "${COV_DIR}/before.json" "${COV_DIR}/after.json"
}

# Test 28's existing window reader supplies caller-filtered verbs/parents and
# microsecond times. Its canonical round event supplies the completion boundary;
# the same interval/settle cadence rule used by Test 23 applies to these reads.
# Peer connection state is deliberately absent from this predicate.
covered_regression_hold_observed() {
    if ! covered_regression_rename_latched "$@"; then COV_HOLD_OUTCOME=recovered; return 0; fi
    local rounds i previous=0 gap
    window_calls 'covered ownership recheck' "${COV_HOLD_MARK}" - "${COV_ID}"
    for i in "${!WIN_VERBS[@]}"; do
        [[ "${WIN_PPIDS[i]}" == "${SERVER_PID}" && ( "${WIN_VERBS[i]}" == get || "${WIN_VERBS[i]}" == status ) ]] \
            || fail 'covered rename acted during its ownership recheck hold'
        if (( previous )); then
            gap=$(( WIN_US[i] - previous ))
            (( gap >= RECHECK_MS * 1000 && gap <= (RECHECK_MS + SETTLE_S * 1000) * 1000 )) \
                || fail 'covered ownership rechecks violated the existing interval/settle cadence'
        fi
        previous="${WIN_US[i]}"
    done
    rounds=$(( $(count_log "${COV_HOLD_ROUND_HEAD}") - COV_HOLD_ROUNDS ))
    (( rounds >= 2 && ${#WIN_VERBS[@]} >= rounds )) || return 1
    if ! covered_regression_rename_latched "$@"; then COV_HOLD_OUTCOME=recovered; return 0; fi
    COV_HOLD_OUTCOME=held
}

covered_regression_rename_latched() {
    local latched relatched cleared
    latched="$(last_log_line "$1")"
    relatched="$(last_log_line "$2")"
    cleared="$(last_log_line "$3")"
    (( ${latched:-0} > ${cleared:-0} || ${relatched:-0} > ${cleared:-0} ))
}

covered_regression_rename_answer() {
    covered_regression_rename_latched "$@" || (( $(count_log "$(session_connected_match "${COV_NAME}")") >= 2 ))
}

covered_regression_current_state() {
    require_ci_image covered_regression_current_state
    require_scenario_home covered_regression_current_state
    covered_regression_setup current none at-once
    covered_regression_reconnect
    # Ordinary admission/Final binding needs no retained non-Final copy.
    local text='COVERED-CURRENT-STATE-HEAD' ts
    ts="$(scenario_ts)"
    slack_push_message "${COV_LABEL}" "${COV_CHANNEL}" "${text}" "${ts}" "$(scenario_id U covered-current)" > "${COV_DIR}/push.json"
    wait_until 30 'covered current head not accepted' covered_regression_head "${text}"
    wait_until 30 'covered current ordinary head has no bound Final receipt' covered_regression_final completed
    wait_until 30 'covered ordinary input did not return waiting' covered_regression_ready
    # Non-Final custody/seed Stop assertions move to the native heavy leg.
    # Retain deterministic registered-hook state and covered lifecycle here.
    printf 'working\n' >> "${SCENARIO_BIN}/stub-claude-hooks.${COV_SESSION}"
    wait_until 30 'covered registered hook did not expose working/displayed idle_screen' covered_regression_idle_screen
    stop_server --stop-bots
}

covered_regression_idle_screen() {
    covered_regression_row || return 1
    jq -e '.busy_send=="covered" and .state=="working" and .displayed_state=="idle_screen"' "${COV_DIR}/row.json" > /dev/null
}

# Each timing gets a new Bash process and scenario HOME/store/cleanup trap.
# Catch only its process status: putting a shell function in an if-condition
# would disable errexit inside setup/assertions and could hide their failure.
covered_regression_run_idle_timings() {
    require_ci_image covered_regression_run_idle_timings
    require_scenario_home covered_regression_run_idle_timings
    local script="$1" timing rc failures=''
    for timing in next_step after_turn; do
        printf 'recorded: covered idle leg start timing=%s\n' "${timing}"
        if bash "${script}" --held-idle "${timing}"; then rc=0; else rc=$?; fi
        printf 'recorded: covered idle leg result timing=%s exit=%s\n' "${timing}" "${rc}"
        if (( rc != 0 )); then failures="${failures} ${timing}:${rc}"; fi
    done
    [[ -z "${failures}" ]] || fail "covered idle legs failed:${failures}"
}

# b.5vn: synthetic AD custody never reaches the worker. Both timings use the
# real server, queue and Slack notice path; this is not native wake proof.
covered_regression_held_idle() {
    require_ci_image covered_regression_held_idle
    require_scenario_home covered_regression_held_idle
    local timing="$1" control="${SCENARIO_AD_ROOT}/bin/agent-director-busy-send.json"
    local head='COVERED-IDLE-HELD-HEAD' next='COVERED-IDLE-HELD-NEXT' ts next_ts mark seq before now
    local overrides=(delivery_stuck_after_ms=8000)
    COV_IDLE_STUCK_CLASS="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" DELIVERY_STUCK)"
    COV_IDLE_NOTICE_HEAD="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" deliveryStuckNoticeHead)"
    COV_IDLE_TIMER_BLOCK="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" testTimerOverridesBlock "${overrides[@]}")"
    COV_IDLE_STUCK_MS="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" effectiveTestTimer delivery_stuck_after_ms "${overrides[@]}")"
    OVERRIDES_LINE="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" buildTestTimerOverridesLine "${overrides[@]}")"
    OVERRIDES_STEM="$(overrides_stem "${OVERRIDES_LINE}")"
    covered_regression_setup "held-idle-${timing}"
    expect_one_overrides_line 'covered idle hold' 0 15
    cp "${SCENARIO_FIXTURES}/agent-director-busy-send.ts" "${SCENARIO_AD_ROOT}/bin/agent-director-busy-send.ts"
    cp "${SCENARIO_FIXTURES}/busy-result.ts" "${SCENARIO_AD_ROOT}/bin/busy-result.ts"
    [[ -e "${SCENARIO_AD_ROOT}/bin/agent-director-busy-bun" ]] \
        || ln -s /usr/local/bin/bun "${SCENARIO_AD_ROOT}/bin/agent-director-busy-bun"
    local send_mode=steer_turn
    [[ "${timing}" != after_turn ]] || send_mode=wait_turn
    jq -nc --arg id "${COV_ID}" --arg sid "${COV_SESSION}" --arg mode "${send_mode}" \
        '{instance_id:$id,session_id:$sid,busy_send:"covered",send_mode:$mode,lookup:"held_idle"}' > "${control}"
    mark="$(ad_shim_mark)"
    ts="$(scenario_ts)"; next_ts="$(scenario_ts)"
    COV_IDLE_LOG="$(matcher "${COV_IDLE_STUCK_CLASS}" "${COV_KEY}" "ts=\"${ts}\"" reason=covered-held readiness_unknown)"
    slack_push_message "${COV_LABEL}" "${COV_CHANNEL}" "${head}" "${ts}" "$(scenario_id U covered-idle)" > "${COV_DIR}/push-head.json"
    wait_until 15 'covered idle head not accepted' covered_regression_head "${head}"
    seq="$(cat "${COV_DIR}/seq")"
    cp "${COV_DIR}/head.json" "${COV_DIR}/idle-head.json"
    wait_until 15 'covered idle head has no admitted held lookup' covered_regression_idle_polled "${control}" 1
    slack_push_message "${COV_LABEL}" "${COV_CHANNEL}" "${next}" "${next_ts}" "$(scenario_id U covered-idle)" > "${COV_DIR}/push-next.json"
    wait_until 15 'covered idle successor not accepted' covered_regression_head "${next}"
    cp "${COV_DIR}/head.json" "${COV_DIR}/idle-next.json"
    # An observed held lookup plus successor acceptance is the pre-threshold
    # barrier. Check the log first and clock second: that brackets the entire
    # no-alert observation strictly before the accepted head's actual deadline.
    expect_count "${COV_IDLE_STUCK_CLASS}" 0 'covered idle alerted before its threshold'
    [[ "$(covered_regression_idle_notice_count)" == 0 ]] || fail 'covered idle posted before its threshold'
    now="$(_scenario_now_ms)"
    before="$(jq -r '.received_at' "${COV_DIR}/idle-head.json")"
    (( now >= before && now - before < COV_IDLE_STUCK_MS )) \
        || fail 'covered idle pre-threshold observation missed its bound'
    printf 'recorded: covered idle %s pre-threshold age_ms=%s threshold_ms=%s\n' "${timing}" "$((now-before))" "${COV_IDLE_STUCK_MS}"
    # Preserve this leg's missing-alert result through its custody checks.
    # The parent collects both child exit statuses, including setup failures.
    # This single bounded observer waits for the production log/post.
    if _scenario_poll_until 25 covered_regression_idle_alerted; then
        before="$(jq -r '.lookup_count' "${control}")"
        wait_until 15 'covered idle stopped polling after its alert' covered_regression_idle_polled "${control}" "$((before+3))"
        expect_count "${COV_IDLE_STUCK_CLASS}" 1 'covered idle duplicated its stuck episode'
        expect_count "${COV_IDLE_LOG}" 1 \
            'covered idle stuck log lacks its head/reason/AD wait'
        [[ "$(covered_regression_idle_notice_count)" == 1 ]] || fail 'covered idle duplicated its Slack stuck notice'
    else
        COV_IDLE_FAILURES="${COV_IDLE_FAILURES:-} ${timing}"
        printf 'recorded: FAIL covered idle %s: missing covered-held stuck log and/or Slack notice (logs=%s notices=%s)\n' \
            "${timing}" "$(count_log "${COV_IDLE_STUCK_CLASS}")" "$(covered_regression_idle_notice_count)"
    fi
    with_ad_read_retry covered_regression_ready || fail 'covered idle row lost waiting/covered'
    wait_until 15 'covered idle successor not held' jq -e '.message_count==2' "${control}"
    jq -es --argjson seq "${seq}" --slurpfile successor "${COV_DIR}/idle-next.json" '
        ([.[]|select(.seq==$seq and .kind=="submitted")]|length)==1 and
        ([.[]|select(.seq==$successor[0].seq and .kind=="submitted")]|length)==1 and
        ([.[]|select(.kind=="submitted")]|length)==2 and
        ([.[]|select(.kind=="submitted")|[.caller_uuid,.delivery_request_id]]|unique|length)==2 and
        all(.[]; .kind!="delivered" and .kind!="sent" and .kind!="refused")' \
        "${COV_JOURNAL}" > /dev/null || fail 'covered idle lost exact pending Pairs or delivered before release'
    jq -e --slurpfile journal "${COV_JOURNAL}" --arg id "${COV_ID}" '.message_count==2 and (.pairs|length)==2 and
        (.pairs as $pairs | all($journal[]|select(.kind=="submitted"); . as $intent |
          $pairs[([$intent.caller_uuid,$intent.delivery_request_id]|tojson)] as $owned |
          $owned.instance_id==$id and $owned.result.instance_id==$id and
          $owned.result.caller_uuid==$intent.caller_uuid and $owned.result.request_id==$intent.delivery_request_id and
          $owned.result.class=="held" and $owned.result.final==false and $owned.result.reason=="readiness_unknown" and
          $owned.result.wait.reason=="readiness_unknown"))' "${control}" > /dev/null || fail 'covered idle lost an exact held Pair'
    covered_regression_idle_wire "${mark}"
    cp "${control}" "${COV_DIR}/idle-control.json"
    cp "${COV_JOURNAL}" "${COV_DIR}/head-history.json"
    covered_regression_keep_evidence
    # Remove synthetic projection before the normal authoritative teardown.
    rm -f "${control}"
    stop_server --stop-bots
}

# The real serializer runs only in the image. Decode the caller-filtered
# argv, so a flag-like string in the message text cannot satisfy this proof.
covered_regression_idle_wire() {
    require_ci_image covered_regression_idle_wire
    require_scenario_home covered_regression_idle_wire
    local calls line at parent verb id words arg i caller request pair confirmed sends=0 confirmations=0 args=()
    local -A seen=()
    calls="$(ad_cscb_calls "${COV_ID}" "$1" -)" || fail 'covered idle call projection failed'
    while IFS=$'\t' read -r line at parent verb id words; do
        [[ "${verb}" == send-keys ]] || continue
        sends=$(( sends + 1 ))
        _scenario_eval_words args "${words}" || fail 'covered idle call arguments do not decode'
        caller=''; request=''; confirmed=0
        for (( i=0; i<${#args[@]}; i++ )); do
            arg="${args[i]}"
            case "${arg}" in
                --caller-uuid) i=$(( i + 1 )); caller="${args[i]:-}" ;;
                --delivery-request-id) i=$(( i + 1 )); request="${args[i]:-}" ;;
                --instance-id|--text|--send-mode) i=$(( i + 1 )) ;;
                --confirmed-delivery=true) confirmations=$(( confirmations + 1 )); confirmed=$(( confirmed + 1 )) ;;
                --confirmed-delivery|--confirmed-delivery=*) fail 'covered idle serializer did not use explicit true confirmation' ;;
            esac
        done
        (( confirmed == 1 )) || fail 'covered idle send lacks one native explicit confirmation flag'
        [[ -n "${caller}" && -n "${request}" ]] || fail 'covered idle send lacks Pair identity'
        pair="$(jq -nc --arg caller "${caller}" --arg request "${request}" '[$caller,$request]')"
        [[ -z "${seen[${pair}]:-}" ]] || fail 'covered idle resent a held Pair'
        seen["${pair}"]=1
        jq -es --arg caller "${caller}" --arg request "${request}" \
            '([.[]|select(.kind=="submitted" and .caller_uuid==$caller and .delivery_request_id==$request)]|length)==1' \
            "${COV_JOURNAL}" > /dev/null || fail 'covered idle sent a foreign Pair'
    done <<< "${calls}"
    (( sends == 2 )) || fail 'covered idle resent a Pair or missed a held successor'
    (( confirmations == 2 )) || fail 'covered idle lacks two native explicit confirmation flags'
    printf 'recorded: covered idle native serializer explicit confirmation verified persona=%s\n' "${COV_KEY}"
}

covered_regression_idle_polled() {
    jq -e --argjson count "$2" '(.lookup_count//0)>=$count' "$1" > /dev/null
}

covered_regression_idle_notice_count() {
    jq -rs --arg token_label "${COV_LABEL}" --arg ch "${COV_CHANNEL}" --arg head "${COV_IDLE_NOTICE_HEAD}" '[.[]|select(.event=="api" and
        .method=="chat.postMessage" and .label==$token_label and .channel==$ch and
        (.text//""|contains($head)))]|length' "${COV_SLACK_RECORD}"
}

covered_regression_idle_alerted() {
    (( $(count_log "${COV_IDLE_LOG}") >= 1 )) \
        && (( $(covered_regression_idle_notice_count) >= 1 ))
}

covered_regression_abandon() {
    require_ci_image covered_regression_abandon
    require_scenario_home covered_regression_abandon
    covered_regression_setup abandon
    local a='COVERED-ABANDONED-HEAD' b='COVERED-ABANDON-SUCCESSOR' ts next seq successor_seq NOTICE plain_notice sender
    ts="$(scenario_ts)"; next="$(scenario_ts)"; sender="$(scenario_id U covered-abandon)"
    # The injected unknown fault leaves the head's admission Uncertain, so
    # SR-15.11 requires the may-still-arrive notice; it makes no Held claim.
    { flock -x 8
      printf 'send-keys send_mode=steer_turn unknown-untyped 999999 %s:%s\n' "${COV_ID}" "${ts}" > "${SCENARIO_AD_SHIM_LOG%.log}.faults"
    } 8> "${SCENARIO_AD_SHIM_LOG%.log}.faults.lock"
    slack_push_message "${COV_LABEL}" "${COV_CHANNEL}" "${a}" "${ts}" "${sender}" > "${COV_DIR}/push-a.json"
    slack_push_message "${COV_LABEL}" "${COV_CHANNEL}" "${b}" "${next}" "${sender}" > "${COV_DIR}/push-b.json"
    wait_until 30 'covered abandonment head not accepted' covered_regression_head "${a}"
    wait_until 30 'covered abandonment lacks its actual pre-admission fault and durable intent' covered_regression_unadmitted
    seq="$(cat "${COV_DIR}/seq")"
    jq -cs --argjson seq "${seq}" '[.[]|select(.seq==$seq)]' "${COV_JOURNAL}" > "${COV_DIR}/head-history.json"
    check_cli 0 "${COV_KEY}" "${ts}" 200 "$(jq -cn --arg p "${COV_NAME}" --argjson seq "${seq}" '{ok:true,persona:$p,seq:$seq}')"
    NOTICE="$(value buildMessageAbandonedNoticeMayStillArrive "$(persona_ref "${COV_NAME}")" "${sender}")"
    plain_notice="$(value buildMessageAbandonedNotice "$(persona_ref "${COV_NAME}")" "${sender}")"
    if ! _scenario_poll_until 15 notice_seen; then
        fail "covered abandonment notice: expected 1, saw $(notice_count) (not within 15s)"
    fi
    jq -es --arg text "${NOTICE}" --arg ch "${COV_CHANNEL}" --arg token_label "${COV_LABEL}" \
        '[.[]|select(.event=="api" and .method=="chat.postMessage" and .text==$text)] |
          length==1 and .[0].channel==$ch and .[0].label==$token_label and (.[0].thread_ts//"")==""' "${COV_SLACK_RECORD}" > /dev/null \
        || fail 'covered abandonment notice used the wrong conversation/client or claimed another outcome'
    jq -es --arg text "${plain_notice}" \
        '[.[]|select(.event=="api" and .method=="chat.postMessage" and .text==$text)]|length==0' "${COV_SLACK_RECORD}" > /dev/null \
        || fail 'covered abandonment posted the plain not-delivered notice'
    wait_until 30 'covered abandonment successor not accepted' covered_regression_head "${b}"
    wait_until 60 'covered abandonment successor did not complete through AD' covered_regression_final completed
    successor_seq="$(cat "${COV_DIR}/seq")"
    wait_until 60 'covered successor/reminder work did not become quiescent' covered_regression_quiet "${successor_seq}"
    printf '%s\n' "${seq}" > "${COV_DIR}/seq"
    cp -- "${SCENARIO_BIN}/stub-claude-hooks.${COV_SESSION}.jsonl" "${COV_DIR}/takes.jsonl"
    with_ad_read_retry covered_regression_row
    covered_regression_proof abandoned
    # The CLI success was durable before reply; a real server restart must
    # retain the same abandoned bytes/history and never resubmit that item.
    wait_until 30 'covered abandonment worker did not finish its native batch' covered_regression_ready
    covered_regression_reconnect
    cp -- "${SCENARIO_BIN}/stub-claude-hooks.${COV_SESSION}.jsonl" "${COV_DIR}/takes.jsonl"
    with_ad_read_retry covered_regression_row
    covered_regression_proof abandoned
    jq -es --arg ts "${ts}" --arg ch "${COV_CHANNEL}" '
        ([.[]|select(.event=="api" and .method=="reactions.add" and .timestamp==$ts and .channel==$ch and .name=="c8_queued")]|length)==1 and
        ([.[]|select(.event=="api" and .timestamp==$ts and .channel==$ch and
          ((.method=="reactions.add" and .name=="c8_done") or (.method=="reactions.remove" and .name=="c8_queued")))]|length)==0' \
        "${COV_SLACK_RECORD}" > /dev/null || fail 'covered abandonment removed queued reaction or claimed delivery'
    jq -es --argjson seq "${seq}" 'all(.[]; .reminder_for!=$seq)' "${COV_JOURNAL}" > /dev/null \
        || fail 'covered abandonment created a reply reminder'
    check_cli 1 "${COV_KEY}" "${ts}" 409 '{"reason":"already-abandoned"}'
    stop_server --stop-bots
    cp -- "${SCENARIO_BIN}/stub-claude-hooks.${COV_SESSION}.jsonl" "${COV_DIR}/takes.jsonl"
    with_ad_read_retry covered_regression_row
    covered_regression_proof abandoned
}

covered_regression_quiet() {
    covered_regression_row || return 1
    jq -e '.busy_send=="covered" and .state=="waiting" and .delivery.held_count==0 and .delivery.handover_count==0 and
      .delivery.awaiting_turn_start==0 and .delivery.startup_wait==null' "${COV_DIR}/row.json" > /dev/null || return 1
    jq -es --argjson successor "$1" '. as $j |
      all($j[]|select(.kind=="accepted" and .compact==null); .seq as $s |
        if any($j[]; .seq==$s and .kind=="abandoned") then true else
          ([$j[]|select(.seq==$s and .kind=="fixed")]|last) as $f |
          $f!=null and ([$j[]|select(.seq==$s and .kind=="delivered")|.part]|unique|length)==($f.parts|length) end) and
      ([$j[]|select(.seq==$successor and .kind=="reply-reminder")]|last |
        (.state=="observed" and .row_state=="waiting") or (.state=="nudged" or .state=="replied" or .state=="cancelled"))' \
        "${COV_JOURNAL}" > /dev/null
}

covered_regression_outputs_clean() {
    require_ci_image covered_regression_outputs_clean
    require_scenario_home covered_regression_outputs_clean
    local file files=("${COV_SLACK_RECORD}" "${COV_STUB}/out" "${SLACK_STATE_DIR}/server.log" "${SLACK_STATE_DIR}/startup-errors.log")
    while IFS= read -r -d '' file; do files+=("${file}"); done < <(
        find "${COV_DIR}" -type f \( -name '*.out' -o -name '*.err' \) -print0
    )
    [[ "$(count_token_like "${files[@]}")" == 0 ]] || fail 'covered regression output leaked token-like text'
    jq -es 'all(.[]; .event!="api" or .args_token_like==false)' "${COV_SLACK_RECORD}" > /dev/null \
        || fail 'covered regression Slack arguments leaked or lack leak metadata'
}

run_covered_regression() {
    require_ci_image run_covered_regression
    require_scenario_home run_covered_regression
    local file
    case "$1" in
        teardown) covered_regression_teardown ;;
        latch) covered_regression_latch ;;
        rename) covered_regression_rename ;;
        current-state) covered_regression_current_state ;;
        held-idle-next_step) covered_regression_held_idle next_step ;;
        held-idle-after_turn) covered_regression_held_idle after_turn ;;
        abandon) covered_regression_abandon ;;
        *) fail 'unknown covered regression case' ;;
    esac
    if [[ "$1" == teardown || "$1" == latch || "$1" == rename ]]; then
        [[ "$(ad_cscb_calls "${COV_ID}" "${COV_START_MARK}" - | awk -F '\t' '$4=="send-keys" {n++} END {print n+0}')" == 0 ]] \
            || fail 'covered lifecycle sent legacy reconnect/input keys'
    fi
    stop_tracked_pid "${COV_SLACK_PID}" 10 'covered Slack fixture did not stop'
    covered_regression_outputs_clean
    for file in "${COV_DIR}/held.out" "${COV_DIR}/final.out"; do [[ ! -f "${file}" ]] || cat "${file}"; done
    assert_paired_boot_templates
    assert_no_server_tmux
    assert_no_cscb_include_finished
    assert_no_cscb_delete
}
