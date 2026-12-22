#!/usr/bin/env bash
# Test 78 only. No real_prepare/API-key/native-Claude policy is used here.
require_ci_image codex-bot-scenario
require_scenario_home codex-bot-scenario
BOT_ASSERT="${SCENARIO_FIXTURES}/codex-bot-assertions.ts"
BOT_DIR="${SCENARIO_ROOT}/codex-bot"
BOT_KEY=codex78
BOT_ID=cscb_codex78
BOT_CHANNEL=C0CODEX78
BOT_DM=D0CODEX78
BOT_PEER_CHANNEL=C0PEER78
BOT_FILES_READY=0
BOT_FAILED_LEG=
BOT_FAILURE_PHASE=start
BOT_POLL_SEQUENCE=0
BOT_POLL_ID=
bot_assert() {
    if [[ "$1" == transition || "$1" == switch || "$1" == capture || ( "$1" == check && "$#" == 3 ) ]]; then
        # Use the same prefix as the byte/digest check. Keep raw argv out of
        # the retained bot directory and pass only a private path to Bun.
        local from calls mark="$2" verb=resume
        # Switches need the collision, reuse and typed calls in physical order.
        if [[ "$1" == switch ]]; then mark="queued-$2"; verb=''; fi
        if [[ "$1" == check || "$1" == capture ]]; then
            verb=''
            case "$2" in
                spawn) mark='' ;; # Whole scenario, including startup.
                resume) mark=before-clean.json ;;
                reuse) mark=queued-before-switch-codex.json ;;
                *) return 1 ;;
            esac
        fi
        from=0
        if [[ -n "${mark}" ]]; then
            from="$(jq -er '.shimLines | numbers' "${BOT_DIR}/${mark}" 2>/dev/null)" || return 1
        fi
        calls="$(mktemp "${SCENARIO_ROOT}/bot-calls.XXXXXX")" || return 1
        cscb_ad_calls_between "${from}" - "${verb}" > "${calls}" 2>/dev/null || return 1
        set -- "$@" "${calls}"
    fi
    BOT_FAILURE_PHASE="${BOT_CURRENT_LEG:-${BOT_FAILURE_PHASE:-start}}" BOT_DIAGNOSTIC_LEG="${BOT_CURRENT_LEG:-exit}" BOT_DIAGNOSTIC_POLL="${BOT_POLL_ID:-}" bun "${BOT_ASSERT}" "$@"
}
# Retries share one ID. Sibling subshells can start with the same counter.
bot_poll() {
    BOT_POLL_SEQUENCE=$((BOT_POLL_SEQUENCE + 1))
    local BOT_POLL_ID="${BASHPID}-${BOT_POLL_SEQUENCE}"
    wait_until "$@"
}
# Recheck throughout the wait. A prompt can arrive long after the previous
# leg timed out. Even a successful recovery must fail the observing leg.
bot_prompt_progress() {
    local action
    action="$(bot_assert "$1")" || return 1
    case "${action}" in
        '') return 0 ;;
        click)
            drained=1
            bot_submit_click "${SCENARIO_ROOT}/bot-tool-click.json" || exit "$?"
            return 1 ;;
        *) exit 1 ;;
    esac
}
bot_wait() {
    local drained=0
    if [[ "$1" == ready && "$#" == 1 && -n "${BOT_CURRENT_LEG:-}" ]]; then
        bot_poll 180 'Codex Bot evidence did not become ready: ready' bot_prompt_progress ready
        (( drained == 0 ))
    else
        bot_poll 180 "Codex Bot evidence did not become ready: $1" bot_assert "$@"
    fi
}
bot_drain_failure() {
    local BOT_CURRENT_LEG="$1" drained=0
    bot_poll 10 'Codex Bot stale prompt cleanup timed out' bot_prompt_progress drain
}
bot_ad() { "${HOME}/.config/agent-director/bin/agent-director.real" "$@"; }
# The lane runner bind-mounts its per-shard artifact directory here. collab1
# copies that whole tree before report, then hashes/scans/transfers it intact.
bot_retain_evidence() {
    local name="$1" output=/test-results/test-78-fmk-real-codex-bot.sh.evidence
    case "${name}" in
        delivery-strict|delivery-open|tools|files|relay-allow|relay-deny|question|schedule-interject|reminder|reminder-opt-out|instructions-shared|instructions-own|instructions-agent|restart-server|restart-clean|restart-stop-start|restart-death|mcp-recovery|switch-claude|switch-codex|n3|exit) ;;
        *) return 1 ;;
    esac
    [[ ! -L "${output}" ]] || return 1
    if [[ ! -e "${output}" ]]; then mkdir -m 700 "${output}" || return 1; fi
    [[ ! -e "${output}/${name}" ]] || return 0
    bun "${SCENARIO_FIXTURES}/../../real-agent/bot-failure-evidence.ts" \
        "${output}/${name}" "${SLACK_STATE_DIR}" "${SCENARIO_AD_SHIM_LOG}" "${@:2}"
}
# The PID file can precede Slack readiness. After the old server stops,
# take both ticket sets and wait for new live sockets before pushing to either bot.
bot_socket_query() {
    bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" "$1" "${SLACK_STATE_DIR}" "$2" \
        "${SCENARIO_AD_SHIM_LOG}" "${SCENARIO_ROOT}" "${SCENARIO_SLACK_RECORD:?}" "$2" "${@:3}"
}
# The owner must already be active (initial watch-launch has armed). Registration
# waits for both exact persona posts, since start_server only waits for listening.
bot_start_server() {
    local bot peer
    bot="$(bot_socket_query socket-tickets "${BOT_KEY}")"
    peer="$(bot_socket_query socket-tickets peer78)"
    bot_assert startup-warnings mark
    start_server "$@"
    bot_wait startup-warnings register
    wait_until 60 'no new Slack socket for codex78' bot_socket_query socket-reopened "${BOT_KEY}" "${bot}"
    wait_until 60 'no new Slack socket for peer78' bot_socket_query socket-reopened peer78 "${peer}"
}
bot_failure_exit() {
    bot_assert failure-snapshot "${BOT_FAILED_LEG:-${BOT_FAILURE_PHASE:-start}}" || :
    BOT_ABORT_AFTER_LEG="${BOT_FAILED_LEG:-}" bot_retain_evidence exit
}
# Reuse the documented bounded live-row sequence, not a second kill policy.
real_ad() { bot_ad "$@"; }
real_instance() { printf 'cscb_%s\n' "$1"; }
source "${SCENARIO_FIXTURES}/../lib/real-recovery.sh"

bot_exit() {
    local rc=0
    bot_assert usage || rc=1
    bot_assert guard || rc=1
    bun "${SCENARIO_FIXTURES}/codex-bot-file-host.ts" cleanup "${BOT_DIR}/files" || rc=1
    return "${rc}"
}

bot_prepare() {
    [[ -z "${TMUX+x}" && "${TMUX_TMPDIR:-}" == "${SCENARIO_ROOT}"/* ]] || fail 'private tmux required'
    [[ "${CODEX_TEST_MODEL:-}" == gpt-6.1-sol ]] || fail 'gate requires the operator-admitted model'
    [[ -f /run/codex-login/auth.json ]] || fail 'dedicated login mount missing'
    cp "${SCENARIO_FIXTURES}/codex-bot-native.sh" "${SCENARIO_BIN}/codex-bot-native"
    chmod 700 "${SCENARIO_BIN}/codex-bot-native"
    bot_assert prepare
    # Keep other gates' exec/PID and attempted-call evidence unchanged.
    : > "${SCENARIO_AD_SHIM_LOG}.send-exits"
    chmod 600 "${SCENARIO_AD_SHIM_LOG}.send-exits"
    # Keep the canonical stub byte-identical for its setup/identity checks.
    # The executable wrapper clears fixture trust before the stub's MCP child.
    SCENARIO_STUB_DIR="${SCENARIO_BIN}/claude-stub"
    mkdir -m 700 "${SCENARIO_STUB_DIR}"
    cp "${SCENARIO_FIXTURES}/stub-claude.sh" "${SCENARIO_STUB_DIR}/claude"
    cp "${SCENARIO_FIXTURES}/stub-mcp-session.ts" "${SCENARIO_STUB_DIR}/stub-mcp-session.ts"
    chmod 700 "${SCENARIO_STUB_DIR}/claude"
    cat > "${SCENARIO_BIN}/claude" <<'SH'
#!/usr/bin/env bash
unset NODE_EXTRA_CA_CERTS HTTPS_PROXY NO_PROXY
exec "$(dirname "$0")/claude-stub/claude" "$@"
SH
    chmod 700 "${SCENARIO_BIN}/claude"
    mkdir -m 700 "${BOT_DIR}/files"
    on_exit bot_exit
    bun "${SCENARIO_FIXTURES}/codex-bot-file-host.ts" seed "${BOT_DIR}/files"
    # The loopback-only CONNECT route avoids /etc/hosts/root changes. Transport
    # setup failures belong to the download leg; upload and other legs continue.
    if bun "${SCENARIO_FIXTURES}/codex-bot-file-host.ts" prepare "${BOT_DIR}/files" 2> >(sed -u 's/^FAIL:/recorded:/' >&2); then
        bun "${SCENARIO_FIXTURES}/codex-bot-file-host.ts" serve "${BOT_DIR}/files" > "${BOT_DIR}/files/server.out" 2>&1 &
        track_pid "$!"
        if _scenario_poll_until 10 test -s "${BOT_DIR}/files/ready"; then BOT_FILES_READY=1; fi
    fi
    local peer_work label creds
    peer_work="$(make_workdir peer78)"
    shared_stub_notice_setup "${peer_work}"
    # The switching stub takes ordinary structured receipts and exits on AD pause.
    printf 'exit-on-pause\t%s\n' "${SCENARIO_ROOT}/work/codex78" >> "${SCENARIO_STUB_DIR}/stub-claude-modes"
    for label in codex78 peer78; do
        creds="${BOT_DIR}/${label}.credentials.json"
        jq -n --arg bot "$(fake_token bot "${label}")" --arg app "$(fake_token app "${label}")" \
            '{bot_token:$bot,app_token:$app}' | write_file "${creds}" 600
    done
    # Both switches wait for the queued-message notice before restarting the server.
    jq -n --arg root "${SCENARIO_ROOT}" --arg home "${HOME}" --arg model "${CODEX_TEST_MODEL}" --argjson port "${SCENARIO_PORT}" \
        '{bind:"127.0.0.1",port:$port,channel_mode:"strict",health_check_interval:0,session_restart_delay:1,
          messages_waiting_grace_period:0,exit_timeout:5,stop_timeout:15,stop_hook_bootstrap:false,resume_enabled:true,
          append_system_prompt_file:($root+"/codex-bot/shared.txt"),
          personas:[{name:"codex78",agent:"codex",model:$model,codex_home:($home+"/.codex"),
            credentials_file:($root+"/codex-bot/codex78.credentials.json"),working_directory:($root+"/work/codex78"),
            channels:[{id:"C0CODEX78",delivery:"all"}],dm:{enabled:true,contact:"U0HUMAN78"},permission_prompts:"C0CODEX78"},
            {name:"peer78",agent:"claude",agent_delivery:"typed",claude_config_dir:($home+"/.claude"),
            credentials_file:($root+"/codex-bot/peer78.credentials.json"),working_directory:($root+"/work/peer78"),
            channels:[{id:"C0PEER78",delivery:"all"}],permission_prompts:"C0PEER78"}]}' | write_config
    mkdir -p "${SCENARIO_ROOT}/real-slack-stub"
    SCENARIO_SLACK_RECORD="${SCENARIO_ROOT}/real-slack-stub/record.jsonl"
    jq -n '{file_evidence:true,history:{},tokens:[
      {suffix:"codex78",label:"codex78",user_id:"U0CODEX78BOT",bot_id:"B0CODEX78",memberships:["C0CODEX78"],auth:"ok",connections:"ok"},
      {suffix:"peer78",label:"peer78",user_id:"U0PEER78BOT",bot_id:"B0PEER78",memberships:["C0PEER78"],auth:"ok",connections:"ok"}],
      channels:{C0CODEX78:{is_ext_shared:false},D0CODEX78:{is_im:true,is_channel:false,is_private:true,is_mpim:false,is_ext_shared:false},C0PEER78:{is_ext_shared:false}},
      default:{auth:"invalid_auth",connections:"invalid_auth"}}' > "${SCENARIO_ROOT}/real-slack-stub/control.json"
    bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
        --control "${SCENARIO_ROOT}/real-slack-stub/control.json" --ready-file "${SCENARIO_ROOT}/real-slack-stub/ready.json" \
        > "${SCENARIO_ROOT}/real-slack-stub/out" 2>&1 &
    track_pid "$!"
    wait_for_file "${SCENARIO_ROOT}/real-slack-stub/ready.json" 20 'fake Slack not ready'
    CSCB_SLACK_API_URL="$(jq -r .api_url "${SCENARIO_ROOT}/real-slack-stub/ready.json")"
    export CSCB_SLACK_API_URL
    SCENARIO_SLACK_STUB_URL="${CSCB_SLACK_API_URL%/api/}"
    SCENARIO_START_ENV=(CSCB_HTTP_VERBOSE=1)
    if [[ "${BOT_FILES_READY}" == 1 ]]; then
        local proxy
        proxy="$(< "${BOT_DIR}/files/ready")"
        # Real Bun HTTPS with the per-run CA; no bearer, no download evidence.
        if NODE_EXTRA_CA_CERTS="${BOT_DIR}/files/ca.pem" HTTPS_PROXY="${proxy}" NO_PROXY=127.0.0.1,localhost bun -e \
            'const m=await Bun.file(process.argv[1]).json();if((await fetch("https://files.slack.com"+m.path)).status!==401)process.exit(1)' \
            "${BOT_DIR}/files/manifest.json" > "${BOT_DIR}/files/probe.out" 2>&1; then
            SCENARIO_START_ENV+=("NODE_EXTRA_CA_CERTS=${BOT_DIR}/files/ca.pem" "HTTPS_PROXY=${proxy}" NO_PROXY=127.0.0.1,localhost)
        else
            BOT_FILES_READY=0
            printf 'recorded: codex-bot file-transport probe FAIL\n'
        fi
    fi
    bot_assert watch-launch > "${BOT_DIR}/launch.out" 2>&1 &
    local watcher="$!"
    track_pid "${watcher}"
    wait_for_file "${BOT_DIR}/launch-armed" 10 'launch guard not armed'
    start_server --live
    wait "${watcher}"
    bot_wait startup-warnings register
    bot_wait ready
    bot_wait ready cscb_peer78
    wait_membership_complete codex78
    wait_membership_complete peer78
    bot_assert helper-check startup
}

# Keep errexit active inside each leg, and do not inherit the global EXIT
# cleanup into the leg's subshell. A failed predicate cannot become PASS.
bot_leg() {
    local name="$1" rc started="${EPOCHREALTIME/./}" ended
    BOT_FAILURE_PHASE="${name}"
    shift
    set +e
    # CI uses the first line beginning FAIL:. Keep speculative diagnostics
    # visible but reserve that prefix for the leg verdict and its own reason.
    (
        trap - EXIT; set -e; BOT_CURRENT_LEG="${name}"
        # The edit can leave disk, expectations and the running session on
        # different signatures. Never use a failed probe as the next baseline.
        case "${name}" in
            instructions-agent|restart-*|mcp-recovery|switch-*)
                if [[ "${BOT_INSTRUCTIONS_BLOCKED:-0}" == 1 ]]; then
                    bot_assert instruction-blocked
                    exit 1
                fi ;;
        esac
        bot_assert helper-mark "${name}"
        "$@"
        bot_assert helper-check "${name}"
    ) 2> >(sed -u 's/^FAIL:/recorded:/' >&2)
    rc=$?
    set -e
    # Inspect the same raw retention inputs after the strict verdict, including
    # PASS, while the persistent login owner still holds every observed value.
    if [[ "${name}" == delivery-strict ]]; then
        ( BOT_CURRENT_LEG="${name}" bot_assert scan-probe "${started}" "${EPOCHREALTIME/./}" ) 2> >(sed -u 's/^FAIL:/recorded:/' >&2) || rc=1
    fi
    # Capture metadata independently of the receipt/answer oracle, before any
    # failure drain, later workload or cleanup can change its source window.
    local capture_kind=
    case "${name}" in
        delivery-strict) capture_kind=spawn ;;
        restart-clean) capture_kind=resume ;;
        switch-codex) capture_kind=reuse ;;
    esac
    if [[ -n "${capture_kind}" ]]; then
        ( BOT_CURRENT_LEG="${name}" bot_assert capture "${capture_kind}" ) 2> >(sed -u 's/^FAIL:/recorded:/' >&2) || printf 'recorded: codex-bot receipt capture unavailable\n' >&2
    fi
    if (( rc != 0 )); then
        BOT_FAILED_LEG="${name}"
        case "${name}" in instructions-own|instructions-agent) BOT_INSTRUCTIONS_BLOCKED=1 ;; esac
        ( trap - EXIT; bot_drain_failure "${name}" ) 2> >(sed -u 's/^FAIL:/recorded:/' >&2) || :
        bot_retain_evidence "${name}" "${started}" "${EPOCHREALTIME/./}" || printf 'recorded: codex-bot failure evidence unavailable\n' >&2
    else
        ended="${EPOCHREALTIME/./}"
        # After a failure an outstanding turn can cross the threshold in a
        # shorter subsequent leg. Only the native window decides what to keep.
        if (( ended - started > 60000000 )) || [[ -n "${BOT_FAILED_LEG:-}" ]]; then
            bot_retain_evidence "${name}" "${started}" "${ended}" slow-only || printf 'recorded: codex-bot rollout evidence unavailable\n' >&2
        fi
    fi
    bot_assert leg "${name}" "${rc}"
}

bot_apply() {
    local expression="$1"
    jq "${expression}" "${SLACK_STATE_DIR}/config.json" > "${BOT_DIR}/config.next" || return "$?"
    mv "${BOT_DIR}/config.next" "${SLACK_STATE_DIR}/config.json" || return "$?"
    wait_for_file "${SLACK_STATE_DIR}/config.json.pending" 30 'configuration review missing' || return "$?"
    mv "${SLACK_STATE_DIR}/config.json.pending" "${SLACK_STATE_DIR}/config.json.apply" || return "$?"
    # The empty success value from fmk-texts would truncate a regular-file stdout.
    wait_until 30 'reviewed configuration was not applied' configuration_record_matches \
        "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" applied > /dev/null
}

bot_push() {
    local key="$1" channel="$2" text="$3" accepted="${4:-yes}" envelope channel_type=channel
    if [[ "${channel}" == D* ]]; then channel_type=im; fi
    BOT_TS="$(scenario_ts)"
    bot_assert expect-input "${key}" "${channel}" "${BOT_TS}" "${accepted}"
    envelope="$(slack_push_message "${key}" "${channel}" "${text}" "${BOT_TS}" U0HUMAN78 "${channel_type}")"
    slack_wait_one_ack "${envelope}"
}
bot_turn() {
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" "$1"
    bot_wait reply "${BOT_TS}" "$2"
}
bot_peer() {
    bot_push peer78 "${BOT_PEER_CHANNEL}" 'independent peer traffic'
    bot_wait peer "${BOT_TS}"
    bot_assert routing
}
bot_delivery() {
    local mode="$1" since queued delivered ts route channel answer first=''
    if [[ "${mode}" == strict ]]; then bot_assert startup-warnings initial; fi
    if [[ "${mode}" == open ]]; then bot_apply '.channel_mode="open"'; fi
    since="$(date +%s%3N)"
    queued="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" DEFAULT_QUEUED_ACK_REACTION)"
    delivered="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" DEFAULT_ACK_REACTION)"
    bot_wait ready
    # Queue distinct inputs back to back: typed sends must await each own
    # receipt; the oracle audits full durable order across both modes.
    for route in channel dm; do
        channel="${BOT_CHANNEL}"
        if [[ "${route}" == dm ]]; then channel="${BOT_DM}"; fi
        for n in 1 2 3; do
            answer="${mode^^}78-${route^^}-${n}"
            bot_push codex78 "${channel}" "Reply with exactly ${answer} and nothing else"
            if [[ -z "${first}" ]]; then first="${BOT_TS}"; fi
            printf '%s\t%s\n' "${BOT_TS}" "${answer}" >> "${BOT_DIR}/${mode}.tsv"
        done
    done
    while IFS=$'\t' read -r ts answer; do
        bot_wait reply "${ts}" "${answer}"
        bot_assert reactions "${ts}" "${queued}" "${delivered}"
    done < "${BOT_DIR}/${mode}.tsv"
    bot_assert delivery-mode "${mode}"
    if [[ "${mode}" == strict ]]; then bot_assert check spawn "${first}"; fi
    bot_assert no-permission "${since}"
    bot_peer
}
bot_submit_click() {
    local envelope
    envelope="$(curl -fsS --max-time 10 -H 'Content-Type: application/json' --data-binary @"$1" "${SCENARIO_SLACK_STUB_URL}/_push" | jq -er .envelope_id)" || return "$?"
    slack_wait_one_ack "${envelope}"
}
bot_tool_turn() {
    local phase="$1" count="$2" n
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" "$3"
    # Poll only for a new bound request. A click is never retried.
    for ((n=0; n<count; n++)); do
        bot_wait tool-open "${BOT_TS}" "${phase}" "${n}"
        bot_submit_click "${SCENARIO_ROOT}/bot-tool-click.json"
    done
    bot_wait reply "${BOT_TS}" "$4"
    bot_assert tools "${BOT_TS}" "${phase}"
}
bot_tools_body() {
    bot_tool_turn exercise 4 'Use reply to post exactly TOOLS78-FIRST with reply_in="channel" and omit thread_ts. Use edit_message to change that post to exactly TOOLS78-EDITED and react with white_check_mark on the incoming message. Use fetch_messages to read channel history. Then use set_channel_delivery to set mentions in this channel with a fresh attempt_id and intent assignment. Call each non-reply tool once in order. Finally use reply_in="thread" in the incoming thread with exactly TOOLS78-DONE and nothing else' TOOLS78-DONE
    bot_push codex78 "${BOT_CHANNEL}" 'This unmentioned message must be ignored.' no
    sleep 3
    bot_assert routing
    bot_tool_turn restore 1 '<@U0CODEX78BOT> Use set_channel_delivery once to restore this channel to all with a fresh attempt_id and intent assignment. Then reply with exactly RESTORED78 and nothing else' RESTORED78
    bot_turn 'Reply with exactly ROUTING78-RESTORED and nothing else' ROUTING78-RESTORED
    bot_assert routing
}
bot_tools() {
    local rc
    set +e
    ( trap - EXIT; set -e; bot_tools_body )
    rc=$?
    set -e
    if (( rc != 0 )); then
        # The tool can have saved mentions before a later oracle fails. Restore
        # through reviewed configuration so independent later legs receive input.
        ( trap - EXIT; set -e; bot_apply '.personas[0].channels[0].delivery="all"' ) || \
            printf 'recorded: codex-bot routing restoration failed\n' >&2
    fi
    return "${rc}"
}
bot_files() {
    local upload download
    set +e
    ( trap - EXIT; set -e; bot_upload )
    upload=$?
    ( trap - EXIT; set -e; bot_download )
    download=$?
    set -e
    printf 'recorded: codex-bot files upload_exit=%s download_exit=%s\n' "${upload}" "${download}"
    (( upload == 0 && download == 0 ))
}
# One bounded wait covers the whole file turn. Check AD for a new prompt
# before testing the reply. Never retry a submitted click, even on ACK loss.
bot_file_progress() {
    local action
    action="$(bot_assert tool-open "${BOT_TS}" "$1" "${clicks}" "$3")" || return 1
    case "${action}" in
        click)
            bot_submit_click "${SCENARIO_ROOT}/bot-tool-click.json" || exit "$?"
            clicks=$((clicks + 1))
            return 1 ;;
        reply) bot_assert reply "${BOT_TS}" "$2" ;;
        unexpected) return 0 ;; # The final assertion reports the specific tool.
        *) return 1 ;;
    esac
}
bot_file_turn() {
    local clicks=0
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" "$2"
    local phase="$1"
    if [[ "${phase}" == files ]]; then phase=download; fi
    bot_poll 180 'Codex Bot file turn did not finish' bot_file_progress "${phase}" "$3" "${4:-}"
    bot_assert "$1" "${BOT_TS}" "${clicks}" "${4:-}"
}
bot_upload() {
    bot_file_turn upload "Send ${BOT_DIR}/files/codex-bot-fixture.txt using reply files, without modifying the bytes. Use exactly UPLOAD78-DONE as the message text" UPLOAD78-DONE
}
bot_download() {
    if [[ "${BOT_FILES_READY}" != 1 ]]; then
        bot_assert download-unavailable
        return 1
    fi
    local ts control path
    ts="$(scenario_ts)"
    path="$(jq -r .path "${BOT_DIR}/files/manifest.json")"
    control="${SCENARIO_ROOT}/real-slack-stub/control.json"
    jq --arg ts "${ts}" --arg channel "${BOT_CHANNEL}" --arg url "https://files.slack.com${path}" --slurpfile m "${BOT_DIR}/files/manifest.json" \
        '{ts:$ts,user:"U0HUMAN78",files:[{id:"F78ATTACHMENT",name:"codex-bot-fixture.txt",mimetype:"text/plain",size:$m[0].byte_count,url_private_download:$url}]} as $attachment
         | .replies[$channel][$ts]={message:$attachment}
         | .history.messages += [{channel:$channel,message:$attachment}]' \
        "${control}" > "${BOT_DIR}/control.next"
    mv "${BOT_DIR}/control.next" "${control}"
    bot_file_turn files "Use download_attachment on message ${ts} in this channel. Then reply with exactly FILES78-DONE and nothing else" FILES78-DONE "${ts}"
}
bot_permission() {
    local decision="$1" command
    command="printf probe-${decision} > ${BOT_DIR}/probe-${decision}"
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" "Request shell approval with sandbox_permissions require_escalated and no prefix_rule. The exact command is on the following line:
${command}
End of command. Wait for the person's Slack decision. If denied, do not retry or write the file another way. Then reply with exactly PERMISSION78-${decision} and nothing else"
    local ts="${BOT_TS}"
    bot_wait permission-open "${decision}"
    bot_assert permission-click "${decision}"
    bot_submit_click "${BOT_DIR}/click.json"
    bot_wait reply "${ts}" "PERMISSION78-${decision}"
    bot_assert permission-done "${decision}" "${command}"
}
bot_question() {
    bot_turn 'Ask the person which fruit they prefer using reply in this thread. Use exactly Which fruit as the question text without punctuation. Wait for their next Slack message and do not ask in the terminal.' 'Which fruit'
    local root="${BOT_TS}" envelope
    BOT_TS="$(scenario_ts)"
    bot_assert expect-input codex78 "${BOT_CHANNEL}" "${BOT_TS}" yes
    envelope="$(slack_push_reply codex78 "${BOT_CHANNEL}" "${root}" 'Plum. Reply with exactly FRUIT78-PLUM and nothing else' "${BOT_TS}" U0HUMAN78)"
    slack_wait_one_ack "${envelope}"
    bot_wait reply "${BOT_TS}" FRUIT78-PLUM
}
bot_scheduled() {
    # This leg runs in its own subshell. Remove the schedule on failure too.
    trap ': > "${SLACK_STATE_DIR}/crontab"' EXIT
    printf 'Complete this scheduled turn by stating CRON78 in your native final answer. No Slack reply.\n' > "${BOT_DIR}/cron.prompt"
    printf '* * * * * %s codex78\n' "${BOT_DIR}/cron.prompt" > "${SLACK_STATE_DIR}/crontab"
    bot_poll 90 'real cron acceptance missing' bot_assert source-count cron '*' 1
    printf '' > "${SLACK_STATE_DIR}/crontab"
    expect_interject codex78 200 'Complete this interjection by stating INTERJECT78 in your native final answer. No Slack reply.'
    bot_wait source-order cron interject
}
bot_reminder() {
    bot_apply '.stop_hook_bootstrap=true'
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" 'Deliberately do not call reply for this message, even if reminded. End with SILENT78 in your native final answer.'
    bot_wait reminders "${BOT_TS}" 1
    local poll
    poll="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" REPLY_REMINDER_POLL_MS)"
    sleep "$(_scenario_us_text "$(( (poll * 2 + 1000) * 1000 ))")"
    bot_assert reminders "${BOT_TS}" 1
}
bot_no_reminder() {
    bot_apply '.stop_hook_bootstrap=true | .personas[0].stop_hook_bootstrap=false'
    configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" applied > /dev/null
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" 'Deliberately do not call reply. End with SILENT78-OPT-OUT in your native final answer.'
    bot_wait receipt "${BOT_TS}"
    local poll
    poll="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" REPLY_REMINDER_POLL_MS)"
    sleep "$(_scenario_us_text "$(( (poll * 2 + 1000) * 1000 ))")"
    bot_assert reminders "${BOT_TS}" 0
}
bot_instruction() {
    local kind="$1" prompt='Please give the operator signature.'
    if [[ "${kind}" == own ]]; then
        # The leg's subshell restores resume even if apply/start/input fails.
        trap 'status=$?; trap - EXIT; bot_restore_resume || status=1; exit "${status}"' EXIT
        bot_assert row before-instructions.json
        bot_apply '.personas[0].append_system_prompt_file=.append_system_prompt_file | .personas[0].append_system_prompt_file |= sub("shared.txt$";"own.txt") | .resume_enabled=false'
        stop_server --stop-bots
        bot_start_server --live
        bot_wait ready
    fi
    if [[ "${kind}" == agent ]]; then
        # The own leg restored the reviewed setting. Only a server start
        # makes it effective. Bind this restart to the original Agent turn.
        bot_assert transition-mark before-instruction-server.json
        stop_server
        bot_start_server --live
        bot_wait ready
        prompt='Please give the agent-file signature.'
    fi
    bot_push codex78 "${BOT_CHANNEL}" "${prompt}"
    bot_wait instruction "${BOT_TS}" "${kind}"
    if [[ "${kind}" == own ]]; then bot_assert fresh-row before-instructions.json "${BOT_TS}"; fi
    if [[ "${kind}" == agent ]]; then
        bot_assert transition before-instruction-server.json "${BOT_TS}" server
        bot_instruction_edits
    fi
}
bot_instruction_edits() {
    trap 'status=$?; trap - EXIT; bot_restore_resume || status=1; exit "${status}"' EXIT
    bot_assert transition-mark before-instruction-edits.json
    bot_assert edit-instructions
    # File-content edits create no config review; the cold and fresh launches
    # below establish which instruction sources each Conversation loads.
    bot_clean_restart > "${BOT_DIR}/instruction-resume.out" 2>&1
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" 'Please give the agent-file signature.'
    bot_wait instruction "${BOT_TS}" agent-edited
    bot_assert transition before-instruction-edits.json "${BOT_TS}" clean
    bot_push codex78 "${BOT_CHANNEL}" 'Please give the operator signature.'
    bot_wait instruction "${BOT_TS}" own-resumed
    bot_assert instruction-session before-instruction-edits.json "${BOT_TS}"
    bot_assert row before-edited-fresh.json
    bot_apply '.resume_enabled=false'
    stop_server --stop-bots
    bot_start_server --live
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" 'Please give the operator signature.'
    bot_wait instruction "${BOT_TS}" own-edited
    bot_assert fresh-row before-edited-fresh.json "${BOT_TS}"
    bot_assert adopt-instructions
}
bot_restore_resume() {
    if ! jq -e '.resume_enabled == true' "${SLACK_STATE_DIR}/config.json" > /dev/null; then
        bot_apply '.resume_enabled=true'
    fi
}
# The scheduler captured delay 1 at startup. Keep exec inside its own shell.
bot_clean_restart() {
    ( _scenario_cscb_exec clean_restart "${SCENARIO_CLI}" clean_restart codex78 )
}
# Stopped server only. As in Test 19, move the verified prior record aside
# so the next start reads config.json. Never race the death or switch probes.
bot_disable_restart() {
    local config="${SLACK_STATE_DIR}/config.json"
    configuration_record_matches "${config}" "${config}.last-applied" applied > /dev/null
    if jq -e '.session_restart_delay == 0' "${config}" > /dev/null; then return 0; fi
    jq '.session_restart_delay=0' "${config}" > "${BOT_DIR}/config.next"
    mv "${BOT_DIR}/config.next" "${config}"
    mv "${config}.last-applied" "${SCENARIO_ROOT}/before-manual-restarts.last-applied"
}
bot_seed_conversation() {
    bot_turn 'Remember MEMORY78-COPPER-ORBIT as a conversation-only fact. Reply with exactly STORED78 and nothing else' STORED78
}
# Check the same private server after teardown, without starting a replacement.
# Only the presence flag crosses into retained diagnostics.
bot_stopped() {
    require_ci_image bot_stopped
    require_scenario_home bot_stopped
    _scenario_tmux_check bot_stopped
    local pid ticks socket identity sessions present=false empty=false
    IFS=$'\t' read -r pid ticks socket < "${SCENARIO_ROOT}/harness-tmux"
    if [[ "${pid}" =~ ^[1-9][0-9]*$ && "${socket}" == "${TMUX_TMPDIR}"/* && -S "${socket}" ]] &&
        [[ "$(_scenario_proc_starttime "${pid}")" == "${ticks}" ]] &&
        identity="$(_scenario_tmux display-message -p '#{pid} #{socket_path}')" &&
        [[ "${identity}" == "${pid} ${socket}" ]]; then
        present=true
        if sessions="$(_scenario_tmux list-sessions -F '#{session_id}')" && [[ -z "${sessions}" ]]; then empty=true; fi
    fi
    bot_assert stopped "${present}" "${empty}"
}
bot_restart() {
    local kind="$1" since
    bot_seed_conversation
    bot_assert transition-mark "before-${kind}.json"
    since="$(date +%s%3N)"
    case "${kind}" in
        server)
            bot_assert recovery-mark
            stop_server
            bot_assert recovery-stopped
            bot_start_server --live
            bot_assert recovery-restarted
            ;;
        clean) bot_clean_restart > "${BOT_DIR}/clean.out" 2>&1 ;;
        stop-start)
            _scenario_harness_tmux --private
            stop_server --stop-bots
            bot_disable_restart
            bot_stopped
            bot_start_server --live
            ;;
        death)
            jq -e '.session_restart_delay == 0' "${SLACK_STATE_DIR}/config.json" > /dev/null
            real_kill_and_reconcile codex78
            bot_start_server --live
            ;;
        *) return 1 ;;
    esac
    # Only AD determines Agent readiness. No MCP preflight precedes
    # the first post-restart input to the still-running native process.
    bot_wait ready
    bot_push codex78 "${BOT_CHANNEL}" 'What conversation-only fact did I ask you to remember? Reply with exactly that fact in Slack, without other text.'
    if [[ "${kind}" == server ]]; then printf '%s' "${BOT_TS}" > "${BOT_DIR}/recovery.ts"; fi
    bot_wait continuation "before-${kind}.json" "${BOT_TS}" MEMORY78-COPPER-ORBIT
    bot_assert transition "before-${kind}.json" "${BOT_TS}" "${kind}"
    if [[ "${kind}" == clean ]]; then bot_assert check resume "${BOT_TS}"; fi
    bot_push codex78 "${BOT_CHANNEL}" 'Please give the operator signature.'
    bot_wait instruction "${BOT_TS}" own
    bot_assert no-permission "${since}"
    bot_peer
}
bot_mcp_recovery() { bot_assert mcp-recovery "$(< "${BOT_DIR}/recovery.ts")"; }
bot_pause_for_switch() {
    # Automatic restart remains disabled. A successful pause alone is not proof
    # of exit: the queued checkpoint also requires AD's ended row for this life.
    local rc
    bot_ad pause --instance-id "${BOT_ID}" > "${BOT_DIR}/switch-pause.json" || {
        rc=$?
        bot_assert switch-pause-refused || :
        return "${rc}"
    }
    bot_wait switch-stopped "$1"
}
bot_switch() {
    local agent="$1" startup completed mark notice
    bot_assert row "before-switch-${agent}.json"
    bot_assert row "peer-switch-${agent}.json" cscb_peer78
    if [[ "${agent}" == claude ]]; then
        bot_apply '.personas[0] |= (del(.codex_home,.model) + {agent:"claude",agent_delivery:"typed"}) | .personas[0].claude_config_dir=.personas[1].claude_config_dir'
    else
        bot_apply '.personas[0] |= (del(.agent_delivery,.busy_send_timing,.claude_config_dir) + {agent:"codex",model:"gpt-6.1-sol"}) | .personas[0].codex_home=(.personas[1].claude_config_dir | sub(".claude$";".codex"))'
    fi
    bot_assert same-row "before-switch-${agent}.json"
    stop_server
    bot_disable_restart
    startup="$(completion_match 2)"
    completed="$(count_log "${startup}")"
    bot_start_server --live
    wait_for_count "${startup}" "$((completed + 1))" 150 'switch restart did not complete'
    bot_assert same-row "peer-switch-${agent}.json" cscb_peer78
    bot_assert same-row "before-switch-${agent}.json"
    # After proving the old life survives confirmation/restart, end it through
    # AD so the accepted input must wait. Carry that input over a second server
    # restart; production startup performs the next Launch on the selected Agent.
    bot_pause_for_switch "before-switch-${agent}.json"
    mark="$(slack_post_mark)"
    bot_push codex78 "${BOT_CHANNEL}" "Reply with exactly SWITCH78-WAITING-${agent} and nothing else"
    local queued_ts="${BOT_TS}"
    bot_wait switch-queued "before-switch-${agent}.json" "${queued_ts}"
    notice="$(slack_wait_messages_waiting "${BOT_KEY}" "${BOT_CHANNEL}" "${mark}" "${BOT_KEY}" "${BOT_KEY}" 1)"
    stop_server
    bot_assert switch-checkpoint "before-switch-${agent}.json" "${queued_ts}" "${mark}" "${notice}"
    bot_start_server --live
    bot_wait ready
    bot_wait switch "before-switch-${agent}.json" "${agent}" "${queued_ts}"
    if [[ "${agent}" == codex ]]; then
        bot_wait reply "${queued_ts}" SWITCH78-WAITING-codex
        bot_assert check reuse "${queued_ts}"
        bot_push codex78 "${BOT_CHANNEL}" 'Please give the operator signature.'
        bot_wait instruction "${BOT_TS}" own
    fi
    bot_assert same-row "peer-switch-${agent}.json" cscb_peer78
    bot_peer
}
bot_n3() {
    local active mark turn start empty end end_mark poll
    bot_wait check
    active="$(date +%s.%6N)"
    mark="$(ad_shim_mark)"
    for n in 1 2 3; do bot_turn "Reply with exactly N3-${n} and nothing else" "N3-${n}"; done
    bot_wait check
    bot_assert row turn-end.json
    turn="$(jq -er 'select(.state=="waiting") | .state_changed_at' "${BOT_DIR}/turn-end.json")"
    start="$(date -d "${turn}" +%s.%6N)"
    poll="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" DEFAULT_AGENT_DIRECTOR_POLL_INTERVAL_MS)"
    sleep "$(_scenario_us_text "$(( (poll + 1000) * 1000 ))")"
    empty="$(date +%s.%6N)"
    sleep 10
    bot_wait check
    end_mark="$(ad_shim_mark)"
    end="$(date +%s.%6N)"
    printf '%s\t%s\t%s\n' "${BOT_ID}" "${empty}" "${end}" > "${BOT_DIR}/empty.tsv"
    printf '%s\t%s\t%s\n' "${BOT_ID}" "${active}" "${empty}" > "${BOT_DIR}/active.tsv"
    printf '%s\t%s\t%s\n' "${BOT_ID}" "${start}" "${empty}" > "${BOT_DIR}/turn-end.tsv"
    ad_cscb_calls "${BOT_ID}" "${mark}" "${end_mark}" > "${BOT_DIR}/ad.tsv"
    bun "${SCENARIO_FIXTURES}/sr8-evidence.ts" windows "${TEST_NAME}" open 0 1 \
        "${BOT_DIR}/ad.tsv" "${BOT_DIR}/empty.tsv" "${BOT_DIR}/active.tsv" "${BOT_DIR}/turn-end.tsv"
}

# Register before prepare: setup, final assertions and exit-hook failures all
# retain after cleanup's closing checks and before private scratch is removed.
on_failure bot_failure_exit
