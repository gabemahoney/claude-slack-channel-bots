#!/usr/bin/env bash
# ci-requires: test-1
# LOCAL lane only: exact published bridge and historical release downloads.
# Real 0.18.8-origin Conversations, then a stopped joint install onto the RC.
# Stub workers/local Slack; no model calls, TUI inspection or synthetic AD rows.
set -euo pipefail
TEST_NAME="test-75-fmk-agent-delivery-upgrade"
# This existing bootstrap installs a binary only: no store, row or worker.
SCENARIO_AD_START=0.10.0
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

ENTRY="${SCENARIO_FIXTURES}/agent-delivery-upgrade-case.ts"
PRINTER="${SCENARIO_FIXTURES}/fmk-texts.ts"
EVIDENCE="${SCENARIO_ROOT}/upgrade-evidence"
INSTALL="${SCENARIO_ROOT}/installation"
DOWNLOADS="${SCENARIO_ROOT}/downloads"
PKG="${INSTALL}/node_modules/claude-slack-channel-bots"
HISTORICAL="${DOWNLOADS}/ad-historical"
# The candidate under test is the image's package, as in test-1 and test-13.
PACKAGE_TGZ=/tmp/package.tgz
[[ -f "${PACKAGE_TGZ}" && ! -L "${PACKAGE_TGZ}" ]] || fail 'candidate PACKAGE_TGZ /tmp/package.tgz missing'
# Keep all raw diagnostics private until teardown's success/failure scanner.
# shellcheck disable=SC2034 # scenario.sh consumes these settings.
SCENARIO_LOG_TAIL_LINES=0
# shellcheck disable=SC2034
SCENARIO_SHIM_DIAGNOSTICS="${SCENARIO_ROOT}/upgrade-closing.err"
BOOTSTRAP_AD_ROOT="${SCENARIO_AD_ROOT}"
t75_leaks() {
    local files=() file n ad_root
    while IFS= read -r file; do files+=("${file}"); done < <(
        # Package/source inputs and binary backups are not emitted output.
        find "${EVIDENCE}" "${SLACK_STATE_DIR}" "${HOME}/.claude/projects" -type f \
            ! -path "${EVIDENCE}/candidate-packed/*" ! -name '*.db' -print 2>/dev/null
        find "${SCENARIO_ROOT}" -maxdepth 1 -type f \( -name '*.out' -o -name '*.err' \) -print
        find "${SCENARIO_BIN}" -maxdepth 1 -type f -name 'stub-claude-hooks.*' -print
        for ad_root in "${BOOTSTRAP_AD_ROOT}" "${SCENARIO_AD_ROOT}"; do
            find "${ad_root}" -type f \( -name '*.log' -o -name '*.log.*' -o -name '*.jsonl' -o -name '*.out' -o -name '*.err' \) -print 2>/dev/null
        done
    )
    # shellcheck disable=SC2031 # Harness query subshells do not replace this shell's initialized paths.
    files+=("${SCENARIO_AD_SHIM_LOG}" "${SCENARIO_TMUX_SHIM_LOG}" "${SCENARIO_CSCB_RECORD}")
    n="$(count_token_like "${files[@]}")"
    [[ "${n}" == 0 ]] || fail 'upgrade output/worker/AD evidence contains token-like text'
    if [[ -f "${SCENARIO_SLACK_RECORD:-}" ]]; then
        jq -se 'all(.[]; .event != "api" or .args_token_like == false)' "${SCENARIO_SLACK_RECORD}" > /dev/null \
            || fail 'upgrade Slack argument leak metadata missing or unsafe'
    fi
    [[ ! -f "${SCENARIO_SHIM_DIAGNOSTICS}" ]] || cat "${SCENARIO_SHIM_DIAGNOSTICS}" >&2
    echo 'recorded: Test 75 success/failure output and Slack argument leak scan passed'
}
on_exit t75_leaks
# On failure, quote the step outputs (installs, the client check, starts and
# stops, printer/adapter stderr, take-in diagnoses), leak-checked first, on
# stderr: the script's own log is the only shard file /ci's results-ownership
# check admits (scripts/ci-run.ts ownedShardFileNames). Indented, so no line
# can pass for the runner's FAIL line.
t75_keep_failure() {
    local files=() file
    [[ -d "${EVIDENCE}" ]] || return 0
    for file in "${EVIDENCE}"/*.out "${EVIDENCE}"/*.err; do [[ ! -s "${file}" ]] || files+=("${file}"); done
    (( ${#files[@]} > 0 )) || return 0
    [[ "$(count_token_like "${files[@]}")" == 0 ]] || fail 'Test 75 failure evidence failed leak check'
    for file in "${files[@]}"; do
        printf -- '--- test-75 evidence %s (last 40 lines) ---\n' "${file##*/}" >&2
        tail -n 40 -- "${file}" | sed 's/^/  | /' >&2
    done
}
on_failure t75_keep_failure
mkdir -p "${EVIDENCE}" "${INSTALL}" "${DOWNLOADS}" "${HISTORICAL}"
export npm_config_cache="${SCENARIO_ROOT}/npm-cache"
LAUNCHES="${SCENARIO_BIN}/stub-claude-launches.jsonl"
# Existing metadata-only audit mode records normal typed take-ins too; it
# changes neither input transport nor the native transcript/receipt writer.
touch "${SCENARIO_BIN}/stub-claude-audit-submissions"
declare -A ID WORK SID TRANSCRIPT AGENT_PID AGENT_START PANE_PID PANE_START COVERAGE MCP
for key in alpha bravo charlie; do
    ID[${key}]="$(bun "${PRINTER}" personaInstanceId "${key}")"
    WORK[${key}]="${HOME}/${key}/work"
done
printed() { bun "${PRINTER}" "$@" 2>> "${EVIDENCE}/printer.err"; }
entry() { bun --no-install "${ENTRY}" "$@" 2>> "${EVIDENCE}/adapter.err"; }
t75_start() { start_server --live > "${EVIDENCE}/start-$((_SCENARIO_START_COUNT + 1)).out" 2>&1; }
t75_stop() { stop_server --stop-bots > "${EVIDENCE}/stop-${_SCENARIO_START_COUNT}.out" 2>&1; }

# Today's candidate bindings are preserved by dynamic scope in the historical
# install below, even when /opt/agent-director was overwritten by the RC overlay.
t75_historical_install() {
    local SCENARIO_RELEASE_BIN="${HISTORICAL}/agent-director-linux-amd64"
    local SCENARIO_RELEASE_ADMIN="${HISTORICAL}/agent-director-admin-linux-amd64"
    local SCENARIO_RELEASE_INSTALL_SH="${HISTORICAL}/install.sh"
    local SCENARIO_RELEASE_RECORD="${HISTORICAL}/release.json"
    install_ad_release 'historical 0.18.8: first real store install'
}
t75_npm_install() {
    npm --prefix "${INSTALL}" install --ignore-scripts --no-audit --no-fund --save-exact "$1" \
        > "${EVIDENCE}/$2-install.out" 2>&1 || fail "$2 package installation failed (see contained evidence)"
    [[ -x "${PKG}/src/cli.ts" ]] || fail "$2 CLI absent"
    SCENARIO_CLI="${PKG}/src/cli.ts"
    export SCENARIO_CLI
}
# The last native client connection; the deliberate refused probe (PROBE) is
# never a worker's, even when it records a connection before its refusal.
t75_mcp() {
    stub_session_sessions "${WORK[$1]}" | jq -ces --argjson probe "${PROBE:-0}" '
      [.[]|select(.event=="connected" and .pid!=$probe)]|last|
      select((.session_id|type=="string" and length>0) and (.pid|type=="number"))'
}
t75_ready() {
    local key="$1" coverage="${2:-}" row
    ad_capture get --instance-id "${ID[${key}]}"
    (( AD_RC == 0 )) || return 1
    row="$(cat "${AD_OUT}")"
    jq -e --arg id "${ID[${key}]}" --arg cwd "${WORK[${key}]}" --arg coverage "${coverage}" '
      .instance_id==$id and .agent=="claude" and .cwd==$cwd and .state=="waiting" and
      (.session_id|type=="string" and length>0) and (.jsonl_path|type=="string" and length>0) and
      ($coverage=="" or .busy_send==$coverage)' <<< "${row}" > /dev/null || return 1
    [[ -s "$(jq -r .jsonl_path <<< "${row}")" ]] || return 1
    [[ "$(count_log "$(session_connected_match "${key}")")" -gt 0 ]] || return 1
    [[ "$(slack_stub_record_count ws-open "label=${key}")" -ge 1 ]] || return 1
    t75_mcp "${key}" > /dev/null
}
t75_save_identity() {
    local key="$1"
    ad_capture_retry get --instance-id "${ID[${key}]}"
    (( AD_RC == 0 )) || fail 'cannot retain historical identity'
    cp -- "${AD_OUT}" "${EVIDENCE}/${key}.bridge-row.json"
    SID[${key}]="$(jq -er '.session_id|strings|select(length>0)' "${AD_OUT}")"
    TRANSCRIPT[${key}]="$(jq -er '.jsonl_path|strings|select(length>0)' "${AD_OUT}")"
    t75_process_identity "${key}" bridge
    _scenario_scratch_file "${TRANSCRIPT[${key}]}"
    t75_mcp "${key}" > "${EVIDENCE}/${key}.bridge-mcp.json"
}
t75_process_identity() {
    local key="$1" phase="$2" session pane store fields
    session="$(jq -er '.tmux_session_name|strings|select(length>0)' "${AD_OUT}")"
    COVERAGE[${key}]="$(jq -er '.busy_send // "not_covered"' "${AD_OUT}")"
    store="$(ad_store_row "${ID[${key}]}")" || fail 'cannot read contained process identities'
    fields="$(jq -er --arg sid "${SID[${key}]}" 'select(length==1) | .[0] | select(.session_id==$sid) |
        [(.pid|numbers|select(.>0)|tostring),(.proc_starttime|tostring|select(test("^[0-9]+$")))]|@tsv' <<< "${store}")" || fail 'agent start identity absent'
    read -r "AGENT_PID[${key}]" "AGENT_START[${key}]" <<< "${fields}"
    [[ "$(_scenario_proc_starttime "${AGENT_PID[${key}]}")" == "${AGENT_START[${key}]}" ]] || fail 'agent process identity changed'
    _scenario_tmux_check 'upgrade pane identity'
    pane="$(_scenario_tmux display-message -p -t "$(_scenario_session_target "${session}"):" '#{pane_id} #{pane_pid}')" || fail 'cannot read contained pane metadata'
    [[ "${pane}" =~ ^%[0-9]+\ [1-9][0-9]*$ ]] || fail 'invalid pane metadata'
    PANE_PID[${key}]="${pane##* }"
    PANE_START[${key}]="$(_scenario_proc_starttime "${PANE_PID[${key}]}")"
    [[ "${PANE_START[${key}]}" =~ ^[0-9]+$ ]] || fail 'pane process start identity absent'
    jq -nc --argjson agent "${AGENT_PID[${key}]}" --arg start "${AGENT_START[${key}]}" \
        --argjson pane "${PANE_PID[${key}]}" --arg pane_start "${PANE_START[${key}]}" \
        '{pid:$agent,proc_starttime:$start,pane_pid:$pane,pane_starttime:$pane_start}' > "${EVIDENCE}/${key}.${phase}-processes.json"
}
t75_stopped() {
    local key="$1"
    ad_capture get --instance-id "${ID[${key}]}"
    (( AD_RC == 0 )) || return 1
    jq -e --arg sid "${SID[${key}]}" '.session_id==$sid and (.state=="ended" or .state=="missing")' "${AD_OUT}" > /dev/null &&
        _scenario_delete_pid_exited "${AGENT_PID[${key}]}" "${AGENT_START[${key}]}" &&
        _scenario_delete_pid_exited "${PANE_PID[${key}]}" "${PANE_START[${key}]}" &&
        _scenario_delete_processes_exited "${ID[${key}]}" "${COVERAGE[${key}]}" "${PANE_PID[${key}]}" "${PANE_START[${key}]}"
}
t75_receipted() {
    local key="$1" phase="$2" expected=2
    [[ "${phase}" != restore ]] || expected=4
    shared_queue_snapshot "${EVIDENCE}/${key}.${phase}.history.jsonl" "${key}" "${EVIDENCE}/${key}.${phase}.history.jsonl" || return 1
    shared_queue_receipts "${key}" "${EVIDENCE}/${key}.${phase}.original.jsonl" "${EVIDENCE}/${key}.${phase}.history.jsonl" \
        > "${EVIDENCE}/${key}.${phase}.receipts.json" 2> "${EVIDENCE}/${key}.${phase}.receipts.err" || return 1
    jq -e --argjson expected "${expected}" '.accepted==$expected and .complete==true and .progress==$expected and .incomplete==0' "${EVIDENCE}/${key}.${phase}.receipts.json" > /dev/null || return 1
    # Receipts read the live journal after this snapshot, so keep polling until
    # the snapshot t75_fifo judges also holds the documented completion
    # evidence: a delivered record for every fixed seq of the phase's originals.
    jq -se --slurpfile originals "$(t75_originals "${key}" "${phase}")" '
      . as $rows | ($originals|map(.seq)) as $seqs |
      all($rows[]|select(.kind=="fixed" and (.seq as $s|$seqs|index($s))!=null)|.seq;
        . as $f | any($rows[]; .kind=="delivered" and .seq==$f))' \
        "${EVIDENCE}/${key}.${phase}.history.jsonl" > /dev/null
}
# The acceptances a phase's take-in is judged on: the retained bridge items, or
# at restore the two refused-time acceptances.
t75_originals() {
    if [[ "$2" == restore ]]; then
        printf '%s\n' "${EVIDENCE}/$1.restore.new.jsonl"
    else
        printf '%s\n' "${EVIDENCE}/$1.$2.original.jsonl"
    fi
}
# The take-in check, one clause per field, as metadata only: seqs, counts and
# booleans, never message text. The verdict is every clause true.
t75_fifo_summary() {
    local key="$1" transcript="$2" originals="$3" history="$4" baseline="$5"
    jq -cs --arg sid "${SID[${key}]}" --arg id "${ID[${key}]}" --argjson baseline "${baseline}" \
        --slurpfile originals "${originals}" --slurpfile history "${history}" '
      ($originals|map(.seq)) as $seqs |
      ([$history[]|select(.kind=="fixed" and (.seq as $s|$seqs|index($s))!=null)]|sort_by(.seq)) as $fixed |
      ($fixed|map(.parts[])) as $parts |
      ([.[]|select(.type=="user")]|.[$baseline:]) as $takes |
      ([$history[]|select(.kind=="delivered" and (.seq as $s|$seqs|index($s))!=null)]|map(.seq)) as $delivered |
      ([$history[]|select((.kind=="sent" or .kind=="submitted") and (.seq as $s|$seqs|index($s))!=null)]) as $sent |
      {original_seqs:$seqs, fixed_seqs:($fixed|map(.seq)), fixed_parts:($fixed|map(.parts|length)),
       takes:($takes|length), parts:($parts|length),
       take_equals_part:[range(0; [($takes|length),($parts|length)]|max) as $i | ($takes[$i]|.message.content?) == $parts[$i]],
       foreign_take_sessions:([$takes[]|select(.sessionId!=$sid)]|length), delivered_seqs:$delivered,
       sent_kinds:($sent|map(.kind)), foreign_sent_sessions:([$sent[]|select(.session_id!=$sid)]|length),
       foreign_submitted_instances:([$sent[]|select(.kind=="submitted" and .instance_id!=$id)]|length),
       clauses:{two_fixed:(($fixed|length)==2), one_part_each:all($fixed[]; (.parts|length)==1),
         takes_equal_parts:(($takes|map(.message.content))==$parts), takes_own_session:all($takes[]; .sessionId==$sid),
         delivered_equal_fixed:($delivered==($fixed|map(.seq))),
         sent_submitted_own:all($sent[]; .session_id==$sid and (.kind!="submitted" or .instance_id==$id))}}' \
        "${transcript}"
}
# The first false clause, or nothing when every clause holds.
t75_fifo_failed_clause() { jq -r '[.clauses|to_entries[]|select(.value!=true)|.key]|first // ""' <<< "$1"; }
t75_fifo() {
    local key="$1" phase="$2" transcript="$3" baseline="$4" summary clause late
    local originals
    originals="$(t75_originals "${key}" "${phase}")"
    _scenario_scratch_file "${transcript}"
    cp -- "${transcript}" "${EVIDENCE}/${key}.${phase}.transcript.jsonl"
    summary="$(t75_fifo_summary "${key}" "${EVIDENCE}/${key}.${phase}.transcript.jsonl" "${originals}" \
        "${EVIDENCE}/${key}.${phase}.history.jsonl" "${baseline}")" || fail "${phase}: take-in evidence unreadable"
    # Every run, passing or not, records the clause evidence of this known flake.
    printf 'take-in %s %s: %s\n' "${key}" "${phase}" "${summary}"
    clause="$(t75_fifo_failed_clause "${summary}")"
    [[ -n "${clause}" ]] || return 0
    printf '%s\n' "${summary}" > "${EVIDENCE}/${key}.${phase}.fifo-diagnosis.err"
    # Diagnosis only (the verdict above is final): the same clauses over a
    # fresh snapshot and transcript 5 s later tell late evidence from a wrong one.
    sleep 5
    cp -- "${transcript}" "${EVIDENCE}/${key}.${phase}.late.transcript.jsonl"
    if shared_queue_snapshot "${EVIDENCE}/${key}.${phase}.late.history.jsonl" "${key}" "${EVIDENCE}/${key}.${phase}.history.jsonl" &&
        late="$(t75_fifo_summary "${key}" "${EVIDENCE}/${key}.${phase}.late.transcript.jsonl" "${originals}" \
            "${EVIDENCE}/${key}.${phase}.late.history.jsonl" "${baseline}")"; then
        printf 'late (5 s): %s\n' "${late}" >> "${EVIDENCE}/${key}.${phase}.fifo-diagnosis.err"
    else
        printf 'late (5 s): unreadable\n' >> "${EVIDENCE}/${key}.${phase}.fifo-diagnosis.err"
    fi
    fail "${phase}: foreign, duplicate, missing or out-of-order take-in (${key}: ${clause} false)"
}
# Candidate readiness: the bridge's evidence survives stop, so also wait for
# this generation's own MCP admission (a server registration after LOG_FROM,
# the candidate boot's cursor) and a native connection other than the bridge's.
t75_candidate_ready() {
    local key="$1" coverage="$2"
    t75_ready "${key}" "${coverage}" || return 1
    tail -n "+$((LOG_FROM + 1))" "${SLACK_STATE_DIR}/server.log" > "${EVIDENCE}/${key}.candidate-ready-server.log" || return 1
    [[ "$(count_in "${EVIDENCE}/${key}.candidate-ready-server.log" "$(session_connected_match "${key}")")" -ge 1 ]] || return 1
    [[ "$(slack_stub_record_count ws-open "label=${key}")" -ge 2 ]] || return 1
    local now
    now="$(t75_mcp "${key}")" || return 1
    [[ "${now}" != "$(cat "${EVIDENCE}/${key}.bridge-mcp.json")" ]]
}
t75_same_session() {
    local key="$1" coverage="$2"
    wait_until 150 "${key}: resumed service/coverage/MCP missing" t75_candidate_ready "${key}" "${coverage}"
    ad_capture_retry get --instance-id "${ID[${key}]}"
    if (( AD_RC != 0 )) || ! jq -e --arg sid "${SID[${key}]}" --arg transcript "${TRANSCRIPT[${key}]}" \
        '.session_id==$sid and .jsonl_path==$transcript' "${AD_OUT}" > /dev/null; then fail "${key}: Conversation changed"; fi
    cp -- "${AD_OUT}" "${EVIDENCE}/${key}.candidate-row.json"
    t75_process_identity "${key}" candidate
    [[ "$(slack_stub_record_count ws-open "label=${key}")" == 2 ]] || fail "${key}: no unique candidate Slack socket"
    [[ "$(slack_stub_record_count api "label=${key}" method=auth.test answer=ok)" -ge 2 &&
       "$(slack_stub_record_count api "label=${key}" method=apps.connections.open answer=ok)" -ge 2 ]] || fail "${key}: candidate Slack auth/socket admission missing"
    [[ "$(t75_mcp "${key}")" != "$(cat "${EVIDENCE}/${key}.bridge-mcp.json")" ]] || fail "${key}: bridge MCP survived stop"
}
t75_launch() {
    local key="$1" choice="$2" from="$3" to="$4"
    ad_cscb_calls "${ID[${key}]}" "${from}" "${to}" with-pid > "${EVIDENCE}/${key}.resume.calls" || fail 'cannot attribute candidate calls'
    entry audit-launch "${key}" "${choice}" "${EVIDENCE}/${key}.resume.calls" "${SLACK_STATE_DIR}/server.log" \
        "${LOG_FROM}" "${SID[${key}]}" "${WORK[${key}]}" "$(persona_ref "${key}")" \
        > "${EVIDENCE}/${key}.resume-outcomes.json" || fail "${key}: resume/collision/native proof failed"
}
t75_facts() { entry facts "${PKG}" "${SLACK_STATE_DIR}" "${HOME}" | jq -S .; }
t75_refused() {
    local to="$1" calls
    calls="$(ad_cscb_calls "${ID[charlie]}" "${CANDIDATE_FROM}" "${to}" with-pid)" || fail 'refusal audit failed'
    printf '%s' "${calls}" > "${EVIDENCE}/charlie.refused.calls"
    [[ -z "${calls}" ]] || fail 'CSCB made a persona-targeted AD call while Charlie was refused'
    # Both cursors precede this candidate boot, so old bridge evidence cannot
    # satisfy (or inflate) these startup diagnostics.
    tail -n "+$((ERROR_FROM + 1))" "${SLACK_STATE_DIR}/startup-errors.log" > "${EVIDENCE}/candidate-errors.log"
    tail -n "+$((LOG_FROM + 1))" "${SLACK_STATE_DIR}/server.log" > "${EVIDENCE}/candidate-server.log"
    [[ "$(count_in "${EVIDENCE}/candidate-errors.log" "$(matcher "[${REFUSED_CLASS}]" "${REF}" agent_delivery)")" == 1 &&
       "$(count_in "${EVIDENCE}/candidate-errors.log" "${REF}")" == 1 ]] || fail 'Charlie startup-errors entry is not unique'
    [[ "$(count_in "${EVIDENCE}/candidate-server.log" "$(matcher "${REFUSED_HEAD}" "${REF}" agent_delivery)")" == 1 ]] || fail 'Charlie refusal log is not unique'
    [[ "$(slack_stub_record_count api "label=charlie")" == "${CHARLIE_API}" &&
       "$(slack_stub_record_count ws-open "label=charlie")" == 1 &&
       "$(slack_stub_record_count ws-close "label=charlie")" == 1 ]] || fail 'refused Charlie used Slack'
    [[ "$(count_in "${EVIDENCE}/candidate-server.log" "$(session_connected_match charlie)")" == 0 ]] || fail 'refused Charlie admitted to MCP'
    [[ "$(t75_mcp charlie)" == "$(cat "${EVIDENCE}/charlie.bridge-mcp.json")" ]] || fail 'refused Charlie gained an MCP session'
    [[ "$(stub_session_deliveries "${WORK[charlie]}" | wc -l)" == "${CHARLIE_DELIVERIES}" ]] || fail 'refused Charlie received work'
    jq -es --arg id "${ID[charlie]}" '[.[]|select(.instance_id==$id)]|length==1' "${LAUNCHES}" > /dev/null || fail 'refused worker launched'
    slack_stub_records api method=chat.postMessage | jq -es --argjson mark "${SLACK_FROM}" --arg class "${REFUSED_CLASS}" --arg ref "${REF}" '
      all(.[]; .seq <= $mark or (.channel!="C0T75CHARLIE" and ((.text//"")|contains($class) or contains($ref) or contains("agent_delivery")|not)))' \
        > /dev/null || fail 'refusal was posted to Slack'
    with_ad_read_retry t75_stopped charlie || fail 'refused Charlie historical row/process changed'
    [[ "$(t75_facts)" == "$(cat "${EVIDENCE}/stable-facts.json")" ]] || fail 'refusal changed identities, incarnations or choices'
}
t75_peers_kept() {
    local key
    pid_alive "${SERVER_PID}" || fail 'candidate server stopped'
    for key in alpha bravo; do
        [[ "$(t75_mcp "${key}")" == "${MCP[${key}]}" ]] || fail 'Charlie restoration changed peer MCP'
        [[ "$(slack_stub_record_count ws-open "label=${key}")" == 2 && "$(slack_stub_record_count ws-close "label=${key}")" == 1 ]] || fail 'Charlie restoration disturbed peer Slack'
        ad_capture_retry get --instance-id "${ID[${key}]}"
        if (( AD_RC != 0 )) || ! jq -e --arg sid "${SID[${key}]}" '.session_id==$sid and .state=="waiting"' "${AD_OUT}" > /dev/null; then fail 'peer Conversation changed'; fi
        [[ "$(cscb_ad_count_between "${RESTORE_FROM}" - resume "${ID[${key}]}")" == 0 &&
           "$(cscb_ad_count_between "${RESTORE_FROM}" - spawn "${ID[${key}]}")" == 0 ]] || fail 'Charlie restoration relaunched peer'
    done
}

# Provenance fails setup, never skips. Registry absence and an unresolved frozen
# identity are distinct failures; neither may fall back to latest or a source tree.
npm view claude-slack-channel-bots@0.19.4 version dist.integrity --json \
    > "${EVIDENCE}/bridge-registry.json" 2> "${EVIDENCE}/bridge-registry.err" || fail 'published bridge 0.19.4 unavailable'
entry bridge-identity > "${EVIDENCE}/bridge-identity.json" || fail 'published bridge identity pending'
[[ "$(jq -er .version "${EVIDENCE}/bridge-registry.json")" == 0.19.4 &&
   "$(jq -er '."dist.integrity"' "${EVIDENCE}/bridge-registry.json")" == "$(jq -er .integrity "${EVIDENCE}/bridge-identity.json")" ]] \
    || fail 'published bridge registry identity mismatch'
npm pack claude-slack-channel-bots@0.19.4 --ignore-scripts --pack-destination "${DOWNLOADS}" --json \
    > "${EVIDENCE}/bridge-pack.json" 2> "${EVIDENCE}/bridge-pack.err" || fail 'exact published bridge download failed'
BRIDGE_TGZ="${DOWNLOADS}/claude-slack-channel-bots-0.19.4.tgz"
[[ "$(jq -er '.[0].integrity' "${EVIDENCE}/bridge-pack.json")" == "$(jq -er .integrity "${EVIDENCE}/bridge-identity.json")" ]] || fail 'bridge tarball integrity mismatch'
printf '%s  %s\n' "$(jq -er .sha256 "${EVIDENCE}/bridge-identity.json")" "${BRIDGE_TGZ}" | sha256sum --check --status || fail 'bridge tarball digest mismatch'
t75_npm_install "${BRIDGE_TGZ}" bridge
entry verify-bridge "${PKG}" > "${EVIDENCE}/bridge-source.json" || fail 'bridge source differs: regenerate fixture'
# fmk-texts reads the historical identity's literals as text: /tests in the
# image has no node_modules or src/ for agent-director-versions.ts's imports.
printed preAgentDeliveryRelease > "${HISTORICAL}/release.json" || fail 'historical AD identity unavailable'
OLD_VERSION="$(jq -er .version "${HISTORICAL}/release.json")"
OLD_COMMIT="$(jq -er .commit "${HISTORICAL}/release.json")"
cp -- "${PKG}/package.json" "${EVIDENCE}/bridge-package.json"
cp -- "${INSTALL}/package-lock.json" "${EVIDENCE}/bridge-package-lock.json"
entry bridge-client "${PKG}" "${INSTALL}" > "${EVIDENCE}/bridge-client.json"
npm view "agent-director@${OLD_VERSION}" version dist.integrity --json > "${EVIDENCE}/bridge-client-registry.json" 2> "${EVIDENCE}/bridge-client-registry.err" || fail 'historical client registry provenance unavailable'
[[ "$(jq -er .version "${EVIDENCE}/bridge-client.json")" == "${OLD_VERSION}" &&
   "$(jq -er .version "${EVIDENCE}/bridge-client-registry.json")" == "${OLD_VERSION}" &&
   "$(jq -er .integrity "${EVIDENCE}/bridge-client.json")" == "$(jq -er '."dist.integrity"' "${EVIDENCE}/bridge-client-registry.json")" ]] || fail 'bridge client version/integrity mismatch'
# The registry publishes no gitHead for agent-director: pin the client bytes to
# the frozen integrity; the source commit stays bound by OLD_COMMIT's installer
# and the artifact digests below.
printed preAgentDeliveryClientIntegrity > "${HISTORICAL}/client-integrity.txt" || fail 'historical client integrity unavailable'
[[ "$(jq -er .integrity "${EVIDENCE}/bridge-client.json")" == "$(< "${HISTORICAL}/client-integrity.txt")" ]] || fail 'historical client integrity differs from the frozen identity'
for asset in agent-director-linux-amd64 agent-director-admin-linux-amd64; do
    curl -fLsS --retry 3 --max-time 120 "https://github.com/gabemahoney/agent-director/releases/download/v${OLD_VERSION}/${asset}" -o "${HISTORICAL}/${asset}" || fail 'historical AD download failed'
done
curl -fLsS --retry 3 --max-time 120 "https://raw.githubusercontent.com/gabemahoney/agent-director/${OLD_COMMIT}/skills/install-agent-director/install.sh" -o "${HISTORICAL}/install.sh" || fail 'pinned historical installer download failed'
printf '%s  %s\n' \
    "$(jq -er .binary_sha256 "${HISTORICAL}/release.json")" "${HISTORICAL}/agent-director-linux-amd64" \
    "$(jq -er .admin_sha256 "${HISTORICAL}/release.json")" "${HISTORICAL}/agent-director-admin-linux-amd64" \
    "$(jq -er .installer_sha256 "${HISTORICAL}/release.json")" "${HISTORICAL}/install.sh" \
    | sha256sum --check --status || fail 'historical AD artifact digest mismatch before execution'
chmod 755 "${HISTORICAL}/agent-director-linux-amd64" "${HISTORICAL}/agent-director-admin-linux-amd64" "${HISTORICAL}/install.sh"
# The selected old-release contract supplies the bootstrap root; never spell
# its historical layout outside scenario.sh's deliberate pre-0.12 contract.
[[ ! -e "${SCENARIO_AD_ROOT}/state.db" && ! -e "${HOME}/.config/agent-director/state.db" && ! -e "${LAUNCHES}" ]] || fail 'bootstrap opened a store or worker'
t75_historical_install > "${EVIDENCE}/historical-installer.out" 2>&1
check_ad_runtime "${SCENARIO_AD_BIN}.real" "${HISTORICAL}/release.json" 'historical runtime' || fail 'historical runtime mismatch'

entry materialize "${SLACK_STATE_DIR}" "${HOME}" > "${EVIDENCE}/materialized-manifest.json"
mkdir -p "${HOME}/.claude"
printf '{}\n' | write_file "${HOME}/.claude/.claude.json" 600
entry prepare "${PKG}" "${SLACK_STATE_DIR}" "${HOME}" "${SCENARIO_PORT}" > "${EVIDENCE}/bridge-loader.json"
jq -e '.choices==[{key:"alpha",delivery:"typed"},{key:"bravo",delivery:"busy_send"},{key:"charlie"}]' "${EVIDENCE}/bridge-loader.json" > /dev/null || fail 'bridge declaration/confirmation values differ'
t75_facts > "${EVIDENCE}/stable-facts.json"
for key in alpha bravo charlie; do
    stub_mode "${WORK[${key}]}" "${STUB_MODE_EXIT_ON_PAUSE}"
    jq -nc --arg bot "$(fake_token bot "${key}")" --arg app "$(fake_token app "${key}")" \
        '{bot_token:$bot,app_token:$app}' | write_file "${HOME}/${key}/credentials.json" 600
    shared_queue_snapshot "${EVIDENCE}/${key}.bridge.original.jsonl" "${key}"
    cp -- "${EVIDENCE}/${key}.bridge.original.jsonl" "${EVIDENCE}/${key}.bridge.history.jsonl"
done
slack_stub_control_seed "${EVIDENCE}/slack-control.json" alpha alpha bravo bravo charlie charlie
jq '.tokens |= map(.memberships=[("C0T75"+(.label|ascii_upcase))])' "${EVIDENCE}/slack-control.json" | write_file "${EVIDENCE}/slack-control.json"
SCENARIO_SLACK_RECORD="${EVIDENCE}/slack-record.jsonl"
bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
    --control "${EVIDENCE}/slack-control.json" --ready-file "${EVIDENCE}/slack-ready.json" > "${EVIDENCE}/slack.out" 2>&1 &
track_pid "$!"
wait_for_file "${EVIDENCE}/slack-ready.json" 20 'Slack stub not ready'
export CSCB_SLACK_API_URL
CSCB_SLACK_API_URL="$(jq -er .api_url "${EVIDENCE}/slack-ready.json")"
[[ "${CSCB_SLACK_API_URL}" =~ ^http://127\.0\.0\.1:[0-9]+/api/$ ]] || fail 'Slack stub URL is not loopback'
SCENARIO_SLACK_STUB_URL="${CSCB_SLACK_API_URL%/api/}"
BRIDGE_FROM="$(ad_shim_mark)"
t75_start
for key in alpha bravo charlie; do
    wait_until 150 "bridge ${key}: no real service" t75_ready "${key}"
    t75_save_identity "${key}"
    wait_until 60 "bridge ${key}: retained queue has no own-session receipts" t75_receipted "${key}" bridge
    t75_fifo "${key}" bridge "${TRANSCRIPT[${key}]}" 0
    # Every Conversation must originate as a real bridge CSCB spawn on 0.18.8.
    [[ "$(cscb_ad_count_between "${BRIDGE_FROM}" - spawn "${ID[${key}]}")" == 1 &&
       "$(cscb_ad_count_between "${BRIDGE_FROM}" - resume "${ID[${key}]}")" == 0 ]] || fail 'Conversation did not originate on the bridge'
done
t75_stop
for key in alpha bravo charlie; do wait_until 90 "bridge ${key}: row or processes not stopped" t75_stopped "${key}"; done
cp -a -- "${SLACK_STATE_DIR}" "${EVIDENCE}/bridge-stopped-state"
ad_store_backup "${EVIDENCE}/bridge-stopped.db"

# One installation path, both services stopped. Candidate files are compared to
# PACKAGE_TGZ, and the exact supplied RC client wins privately over dependencies.
t75_npm_install "${PACKAGE_TGZ}" candidate
sha256sum "${PACKAGE_TGZ}" > "${EVIDENCE}/candidate-tarball.sha256"
mkdir "${EVIDENCE}/candidate-packed"
tar -xzf "${PACKAGE_TGZ}" -C "${EVIDENCE}/candidate-packed" --no-same-owner
diff -rq --exclude=node_modules --exclude=.bun-tag "${EVIDENCE}/candidate-packed/package" "${PKG}" \
    > "${EVIDENCE}/candidate-package.diff" || fail 'installed candidate bytes differ from PACKAGE_TGZ'
cp -- "${PKG}/package.json" "${EVIDENCE}/candidate-package.json"
CLIENT_RECORD=/opt/agent-director/client/release.json
ad_release_at_least "$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" AGENT_DELIVERY_FLOOR_VERSION)" "${CLIENT_RECORD}" || fail 'Agent Delivery runtime floor or later required'
if jq -e '.candidate_overlay==true' "${CLIENT_RECORD}" > /dev/null; then
    # Same nested dependency operation as install-candidate-client.sh; that
    # helper admits only /test-repo, so this guard confines it to our install.
    [[ "${PKG}" == "${SCENARIO_ROOT}/installation/node_modules/claude-slack-channel-bots" && ! -L "${PKG}" ]] || fail 'unsafe private client target'
    printf '%s  %s\n' "$(jq -er .client_tarball_sha256 "${CLIENT_RECORD}")" /opt/agent-director/client/candidate.tgz | sha256sum --check --status || fail 'RC client tarball digest mismatch'
    rm -rf -- "${PKG}/node_modules/agent-director"
    mkdir -p "${PKG}/node_modules/agent-director"
    tar -xzf /opt/agent-director/client/candidate.tgz -C "${PKG}/node_modules/agent-director" --strip-components=1 --no-same-owner
fi
install_ad_release 'joint install: RC installer and migrations over historical store' > "${EVIDENCE}/candidate-installer.out" 2>&1
# As in test-13: the scenario PATH holds no agent-director and HOME holds the
# live store, so the image's check gets a HOME of its own and the RC binary
# (verified against the record by install_ad_release) first on PATH.
mkdir "${SCENARIO_ROOT}/ad-check-home" || fail 'could not create the client check HOME'
if ! env HOME="${SCENARIO_ROOT}/ad-check-home" PATH="$(dirname -- "${SCENARIO_RELEASE_BIN}"):${PATH}" \
    /opt/agent-director/check/ad-client-check.sh --package "${PKG}" > "${EVIDENCE}/candidate-client-check.out" 2>&1; then
    fail "candidate runtime/client provenance check failed: $(grep -m1 '^ERROR:' "${EVIDENCE}/candidate-client-check.out" || echo 'no ERROR line')"
fi
cp -- "${CLIENT_RECORD}" "${EVIDENCE}/candidate-release.json"
entry candidate-agent "${SLACK_STATE_DIR}" "${EVIDENCE}" > "${EVIDENCE}/candidate-agent.json"
[[ "$(t75_facts)" == "$(cat "${EVIDENCE}/stable-facts.json")" ]] || fail 'joint install changed stable authority facts'
for key in alpha bravo charlie; do with_ad_read_retry t75_stopped "${key}" || fail 'joint installation launched a Bot'; done
REF="personas[2] $(persona_ref charlie)"
REFUSED_CLASS="$(printed PERSONA_AGENT_REFUSED)"
REFUSED_HEAD="$(printed personaAgentRefusedLogLine "${REF}")"; REFUSED_HEAD="${REFUSED_HEAD%"${REF}"}"
APPLIED="$(printed reloadAppliedLogLine 0 0 0 1 0 0 "${SLACK_STATE_DIR}/config.json")"
RESTORE_CLAUSE="$(printed restoredAgentDeliveryClause typed)"
LOG_FROM="$(wc -l < "${SLACK_STATE_DIR}/server.log")"
ERROR_FROM=0; [[ ! -f "${SLACK_STATE_DIR}/startup-errors.log" ]] || ERROR_FROM="$(wc -l < "${SLACK_STATE_DIR}/startup-errors.log")"
CHARLIE_API="$(slack_stub_record_count api label=charlie)"
CHARLIE_DELIVERIES="$(stub_session_deliveries "${WORK[charlie]}" | wc -l)"
SLACK_FROM="$(slack_post_mark)"
CANDIDATE_FROM="$(ad_shim_mark)"
t75_start
t75_same_session alpha not_covered
t75_same_session bravo covered
for key in alpha bravo; do
    choice=typed; [[ "${key}" != bravo ]] || choice=busy_send
    t75_launch "${key}" "${choice}" "${CANDIDATE_FROM}" -
    MCP[${key}]="$(t75_mcp "${key}")"
done
# Charlie's real MCP initialization/roots attempt must be denied.
bun "${SCENARIO_STUB_DIR}/stub-mcp-session.ts" "${HOME}/.claude/slack-mcp.json" "${WORK[charlie]}" \
    > "${EVIDENCE}/charlie-mcp-probe.out" 2>&1 &
PROBE=$!; track_pid "${PROBE}"
wait_for_log "$(matcher '[slack] Session refused: persona ' "$(persona_ref charlie)" 'not registered')" 20 'Charlie MCP refusal not observed'
wait_until 20 'Charlie refused MCP stayed open' _scenario_pid_gone "${PROBE}"
if wait "${PROBE}"; then PROBE_RC=0; else PROBE_RC=$?; fi
[[ "${PROBE_RC}" == 1 ]] || fail 'Charlie MCP probe did not report refusal'
t75_refused "$(ad_shim_mark)"

# Serving peer control: ACK plus an exact own-session receipt during refusal.
PEER_TEXT="$(scenario_text upgrade-peer)"
# shellcheck disable=SC2119 # scenario_ts explicitly requires zero arguments.
PEER_TS="$(scenario_ts)"
ENVELOPE="$(slack_push_message alpha C0T75ALPHA "${PEER_TEXT}" "${PEER_TS}")"
slack_wait_one_ack "${ENVELOPE}"
t75_peer_accepted() {
    queue_accepted alpha | jq -es --arg text "${PEER_TEXT}" --arg ts "${PEER_TS}" \
        '[.[]|select(.source=="slack" and .channel=="C0T75ALPHA" and .ts==$ts and .text==$text)]|length==1' > /dev/null
}
wait_until 30 'peer event not durably accepted' t75_peer_accepted
shared_queue_snapshot "${EVIDENCE}/alpha.peer.jsonl" alpha "${EVIDENCE}/alpha.bridge.history.jsonl"
t75_peer_receipt() {
    shared_queue_snapshot "${EVIDENCE}/alpha.peer.jsonl" alpha "${EVIDENCE}/alpha.peer.jsonl" || return 1
    shared_queue_receipts alpha "${EVIDENCE}/alpha.peer.jsonl" "${EVIDENCE}/alpha.peer.jsonl" > "${EVIDENCE}/alpha.peer.receipts.json" 2> "${EVIDENCE}/alpha.peer.receipts.err" || return 1
    jq -e '.accepted==3 and .complete==true and .progress==3 and .incomplete==0' "${EVIDENCE}/alpha.peer.receipts.json" > /dev/null
}
wait_until 60 'peer not serving during Charlie refusal' t75_peer_receipt
FIRST="$(scenario_text upgrade-charlie-first)"; SECOND="$(scenario_text upgrade-charlie-second)"
jq -nc --arg peer "${PEER_TEXT}" --arg first "${FIRST}" --arg second "${SECOND}" \
    '{alpha:[$peer],bravo:[],charlie:[$first,$second]}' > "${EVIDENCE}/expected-workloads.json"
for text in "${FIRST}" "${SECOND}"; do
    code="$(curl -sS --max-time 10 -o "${EVIDENCE}/interject-response.json" -w '%{http_code}' -H 'Content-Type: application/json' \
        --data "$(jq -nc --arg text "${text}" '{persona:"charlie",message:$text}')" "http://127.0.0.1:${SCENARIO_PORT}/interject")"
    if [[ "${code}" != 200 ]] || ! jq -e '.ok==true' "${EVIDENCE}/interject-response.json" > /dev/null; then fail 'refused-time interject not accepted'; fi
done
# Filter only the new acceptances; bridge queue history remains preserved.
shared_queue_snapshot "${EVIDENCE}/charlie.all.jsonl" charlie "${EVIDENCE}/charlie.bridge.history.jsonl"
jq -c --arg first "${FIRST}" --arg second "${SECOND}" 'select(.kind=="accepted" and (.text==$first or .text==$second))' \
    "${EVIDENCE}/charlie.all.jsonl" > "${EVIDENCE}/charlie.restore.new.jsonl"
jq -es --arg first "${FIRST}" --arg second "${SECOND}" '
    length==2 and map(.text)==[$first,$second] and .[0].seq<.[1].seq and all(.[];.source=="interject")' \
    "${EVIDENCE}/charlie.restore.new.jsonl" > /dev/null || fail 'new refused-time acceptance FIFO missing'
jq -es --slurpfile originals "${EVIDENCE}/charlie.restore.new.jsonl" '
    ($originals|map(.seq)) as $seqs |
    all(.[]; (.seq as $s|$seqs|index($s))==null or .kind=="accepted")' \
    "${EVIDENCE}/charlie.all.jsonl" > /dev/null || fail 'refused-time queue prepared or delivered early'
cp -- "${EVIDENCE}/charlie.all.jsonl" "${EVIDENCE}/charlie.restore.original.jsonl"
cp -- "${SLACK_STATE_DIR}/queue/charlie.jsonl" "${EVIDENCE}/charlie.refused-journal.jsonl"
cp -- "${SLACK_STATE_DIR}/config.json.last-applied" "${EVIDENCE}/restore.before"
jq '.personas[2].agent_delivery="typed"' "${SLACK_STATE_DIR}/config.json" | write_config
wait_until 30 'restoration preview absent' pending_has_line "$(matcher "$(persona_ref charlie)" "${RESTORE_CLAUSE}")"
check_pending_layout restoration in_place=1
# The printer writes its empty check value with Bun.write(Bun.stdout), which
# truncates a regular-file stdout: never let it inherit the script's log.
configuration_application_preserved "${SLACK_STATE_DIR}/config.json" "${EVIDENCE}/restore.before" "${SLACK_STATE_DIR}/config.json.last-applied" > /dev/null || fail 'preview changed applied facts'
cmp -s "${EVIDENCE}/charlie.refused-journal.jsonl" "${SLACK_STATE_DIR}/queue/charlie.jsonl" || fail 'refused queue progressed before confirmation'
RESTORE_FROM="$(ad_shim_mark)"
t75_refused "${RESTORE_FROM}"
BASELINE="$(jq -s '[.[]|select(.type=="user")]|length' "${TRANSCRIPT[charlie]}")"
APPLIED_BEFORE="$(count_log "${APPLIED}")"
# From confirmation onward: observation only, no restart, injection or wake.
t75_applied() {
    [[ ! -e "${SLACK_STATE_DIR}/config.json.apply" && ! -e "${SLACK_STATE_DIR}/config.json.pending" &&
       "$(count_log "${APPLIED}")" == "$((APPLIED_BEFORE + 1))" ]] &&
        configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" > /dev/null
}
confirm_reload_with_marks restoration "${SLACK_STATE_DIR}/config.json" \
    wait_until 30 'restoration confirmation did not apply exactly once' t75_applied
[[ "$(cscb_ad_count_between "${RESTORE_FROM}" - make-template)" == 0 ]] || fail 'restoration refreshed a boot Template'
t75_same_session charlie not_covered
t75_launch charlie typed "${RESTORE_FROM}" -
cp -- "${EVIDENCE}/charlie.restore.original.jsonl" "${EVIDENCE}/charlie.restore.history.jsonl"
wait_until 60 'confirmed restoration did not drain own-session FIFO' t75_receipted charlie restore
t75_fifo charlie restore "${TRANSCRIPT[charlie]}" "${BASELINE}"
t75_peers_kept
[[ "$(t75_facts)" == "$(cat "${EVIDENCE}/stable-facts.json")" ]] || fail 'restoration changed stable authority facts'
[[ "$(slack_ack_count "${ENVELOPE}")" == 1 ]] || fail 'peer event ACK duplicated'
entry inspect "${PKG}" "${SLACK_STATE_DIR}" "${HOME}" > "${EVIDENCE}/restored-loader.json"
jq -e '.choices==[{key:"alpha",delivery:"typed"},{key:"bravo",delivery:"busy_send"},{key:"charlie",delivery:"typed"}]' "${EVIDENCE}/restored-loader.json" > /dev/null || fail 'restored confirmed values differ'
t75_stop
for key in alpha bravo charlie; do wait_until 90 "${key}: final worker not stopped" t75_stopped "${key}"; done
# Producers are stopped. Audit every take and submission through this final
# boundary: alpha=2+1, bravo=2+0, charlie=2+2, including retained old receipts.
for key in alpha bravo charlie; do
    histories=("${EVIDENCE}/${key}.bridge.history.jsonl")
    [[ "${key}" != alpha ]] || histories+=("${EVIDENCE}/alpha.peer.jsonl")
    [[ "${key}" != charlie ]] || histories+=("${EVIDENCE}/charlie.restore.history.jsonl")
    shared_queue_snapshot "${EVIDENCE}/${key}.final.history.jsonl" "${key}" "${histories[@]}"
    shared_queue_receipts "${key}" "${EVIDENCE}/${key}.final.history.jsonl" "${EVIDENCE}/${key}.final.history.jsonl" \
        > "${EVIDENCE}/${key}.final.receipts.json" 2> "${EVIDENCE}/${key}.final.receipts.err" || fail 'final whole-trace receipt proof failed'
    expected=2; [[ "${key}" != alpha ]] || expected=3; [[ "${key}" != charlie ]] || expected=4
    jq -e --argjson n "${expected}" '.accepted==$n and .complete==true and .progress==$n and .incomplete==0' "${EVIDENCE}/${key}.final.receipts.json" > /dev/null || fail 'final cumulative receipt count differs'
    entry audit-trace "${key}" "${EVIDENCE}/${key}.final.history.jsonl" "${TRANSCRIPT[${key}]}" "${SID[${key}]}" "${EVIDENCE}/expected-workloads.json" \
        > "${EVIDENCE}/${key}.final.audit.json" || fail 'final submission/take-in audit failed'
done
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
echo "PASS: ${TEST_NAME}"
