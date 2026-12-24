#!/usr/bin/env bash
# AD outcome and lifecycle regression checks; no startup TUI interpretation.
set -euo pipefail

TEST_NAME="test-18-fmk-wedged"
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

# Failure hooks run before scenario scratch deletion. The runner captures this
# entire stream in test-18-fmk-wedged.sh.log; scheduler entry copies it to /out.
# Use that existing evidence channel, including the full log rather than a tail.
t18_retain_failure() {
    local label path
    printf '\n--- test-18 reconnect evidence ---\nmatched: %s\nT18_RECONNECT_CALLS: %s\nT18_RECONNECT_OUTCOMES: %s\n' \
        "${_SCENARIO_RECONNECT_MATCHED:-unavailable}" "${T18_RECONNECT_CALLS:-unavailable}" "${T18_RECONNECT_OUTCOMES:-unavailable}"
    for label in ad-trail ad-shim ad-shim-ends tmux-shim server; do
        case "${label}" in
            ad-trail) path="${SCENARIO_AD_ROOT}/ad-trail.jsonl" ;;
            ad-shim) path="${SCENARIO_AD_SHIM_LOG}" ;;
            ad-shim-ends) path="${SCENARIO_AD_SHIM_LOG}.ends" ;;
            tmux-shim) path="${SCENARIO_TMUX_SHIM_LOG}" ;;
            server) path="${SLACK_STATE_DIR}/server.log" ;;
        esac
        printf '\n--- test-18 full %s: %s ---\n' "${label}" "${path}"
        if [[ -f "${path}" ]]; then cat -- "${path}"; else printf 'unavailable\n'; fi
    done
}
on_failure t18_retain_failure

# ---------------------------------------------------------------------------
# Values from the installed package (fixtures/fmk-texts.ts)
# ---------------------------------------------------------------------------

T18_PRINTER="${SCENARIO_FIXTURES}/fmk-texts.ts"

# t18_value <var> <entry> [<arg>...]: set <var> to the printer's value; fail
# naming the entry when the printer fails.
t18_value() {
    local -n t18_value_out="$1"
    shift
    t18_value_out="$(bun "${T18_PRINTER}" "$@")" || fail "the value printer failed for $*"
}

# t18_whole <var> <entry>: as t18_value, for a whole number.
t18_whole() {
    t18_value "$1" "$2"
    local -n t18_whole_out="$1"
    [[ "${t18_whole_out}" =~ ^[1-9][0-9]*$ ]] || fail "setup: $2 '${t18_whole_out}' is not a whole number"
}

t18_whole KILL_TRIES KILL_RETRY_TRIES
t18_whole SPACING_MS KILL_RETRY_SPACING_MS
t18_whole CALL_TIMEOUT_MS DEFAULT_AGENT_DIRECTOR_CALL_TIMEOUT_MS
t18_whole THRESHOLD_MS adAlertThresholdMs.default
t18_whole RETRY_BASE_S UNAVAILABLE_RETRY_BASE_S
t18_whole RETRY_CEILING_S UNAVAILABLE_RETRY_CEILING_S
t18_whole ENTER_DELAY_MS ENTER_DELAY_MS
t18_whole ONSET_FLOOR_MS TMUX_UNRESPONSIVE_ONSET_FLOOR_MS
t18_value SVC_LABEL SERVICE_LABEL
t18_value SUMMARY_HEAD startSweepSummaryLine.head
t18_value LAST_APPLIED_SUFFIX LAST_APPLIED_FILE_SUFFIX
t18_value CAP_NOTICE restartCapReachedNoticeText
t18_value CAP_STOP_REASON UNAVAILABLE_RETRY_STOP_CAPPED
t18_value TAIL_AGAIN killRetryTryLine.tail KILL_RETRY_NEXT_AGAIN
t18_value TAIL_EXHAUSTED killRetryTryLine.tail KILL_RETRY_NEXT_EXHAUSTED
t18_value TAIL_BUDGET_SPENT killRetryTryLine.tail KILL_RETRY_NEXT_BUDGET_SPENT

# The restart cap's line (src/restart.ts countLaunchFailure, which has no
# exported builder): `[slack] Cap reached for persona=<key> — notifying and
# stopping restarts`; its fixed fragment up to the key.
CAP_REACHED_HEAD='[slack] Cap reached for persona='

THRESHOLD_S=$(( THRESHOLD_MS / 1000 ))

# ---------------------------------------------------------------------------
# Bounds (seconds)
# ---------------------------------------------------------------------------

# A live start's start pass completing (setup, in `log`).
START_WAIT_S=120
# A launched persona's row reporting in (`waiting`).
ROW_WAIT_S=120
# The Slack stub writing its ready file.
STUB_WAIT_S=30
# A persona's first refusal after the wedged start's sweep has ended: its
# start pass's calls, each bounded by CSCB's call timeout.
REFUSAL_WAIT_S=$(( 4 * CALL_TIMEOUT_MS / 1000 + 60 ))
# Past a persona's alert threshold, how long its alert may take to post.
ALERT_SLACK_S=120
# Past one retry interval after the unwedge, how long a recovery may take
# (the retry's own calls).
RECOVERY_SLACK_S=$(( 2 * CALL_TIMEOUT_MS / 1000 + 60 ))

# ---------------------------------------------------------------------------
# Personas: each with its own key, credentials, channel and directories
# ---------------------------------------------------------------------------

CREDS_DIR="${SCENARIO_ROOT}/credentials"
CFG_ROOT="${SCENARIO_ROOT}/claude-config"
mkdir -m 700 "${CREDS_DIR}"
mkdir -p "${CFG_ROOT}"

# t18_persona <prefix> <short> <channel>: set <prefix>_NAME, _LABEL,
# _CHANNEL, _WORK, _CFG, _KEY and _ID for one persona.
t18_persona() {
    local p="$1" short="$2" channel="$3" key id work
    printf -v "${p}_NAME" '%s' "${SCENARIO_TAG}${short}"
    printf -v "${p}_LABEL" '%s' "${SCENARIO_TAG}${short}1"
    printf -v "${p}_CHANNEL" '%s' "${channel}"
    work="$(make_workdir "${SCENARIO_TAG}${short}_work")"
    stub_mode "${work}" "${STUB_MODE_AT_ONCE}"
    printf -v "${p}_WORK" '%s' "${work}"
    printf -v "${p}_CFG" '%s' "${CFG_ROOT}/${SCENARIO_TAG}${short}_cfg"
    key="$(persona_key "${SCENARIO_TAG}${short}")"
    printf -v "${p}_KEY" '%s' "${key}"
    t18_value id personaInstanceId "${key}"
    printf -v "${p}_ID" '%s' "${id}"
}

t18_persona A wedgeda C0T18WGA1
t18_persona B wedgedb C0T18WGB1
t18_persona X1 absentone C0T18ABS1
t18_persona X2 absenttwo C0T18ABS2
t18_persona X3 absentthree C0T18ABS3
KEPT=(A B)
ABSENT=(X1 X2 X3)

for t18_p in "${KEPT[@]}" "${ABSENT[@]}"; do
    t18_label_var="${t18_p}_LABEL"
    t18_cfg_var="${t18_p}_CFG"
    t18_work_var="${t18_p}_WORK"
    mkdir -p "${!t18_cfg_var}"
    stub_mode "${!t18_work_var}" "${STUB_MODE_AT_ONCE}"
    t18_bot="$(fake_token bot "${!t18_label_var}")"
    t18_app="$(fake_token app "${!t18_label_var}")"
    printf '{"bot_token": "%s", "app_token": "%s"}\n' "${t18_bot}" "${t18_app}" \
        | write_file "${CREDS_DIR}/${!t18_label_var}.json" 600
done

# t18_persona_json <prefix>: one persona entry: its credentials file, working
# directory, claude_config_dir and one channel, which also takes its
# permission prompts (its destination).
t18_persona_json() {
    local n="$1_NAME" l="$1_LABEL" w="$1_WORK" c="$1_CFG" ch="$1_CHANNEL"
    printf '{"name": "%s", "agent": "claude", "agent_delivery": "%s", "credentials_file": "%s", "working_directory": "%s", "claude_config_dir": "%s", "channels": [{"id": "%s", "delivery": "all"}], "permission_prompts": "%s"}' \
        "${!n}" "${T18_DELIVERY:-typed}" "${CREDS_DIR}/${!l}.json" "${!w}" "${!c}" "${!ch}" "${!ch}"
}

# t18_write_config <prefix>...: the operator's config.json holding these
# personas, with `health_check_interval` 0.
t18_write_config() {
    local joined="" p
    for p in "$@"; do
        joined+="${joined:+, }$(t18_persona_json "${p}")"
    done
    write_config << EOF
{
  "personas": [${joined}],
  "bind": "127.0.0.1",
  "port": ${SCENARIO_PORT},
  "health_check_interval": 0,
  "exit_timeout": 5
}
EOF
}

# ---------------------------------------------------------------------------
# The Slack stub (one for the script)
# ---------------------------------------------------------------------------

STUB_DIR="${SCENARIO_ROOT}/slack-stub"
STUB_RECORD="${STUB_DIR}/record.jsonl"
mkdir "${STUB_DIR}"
python3 - "${A_LABEL}" "${B_LABEL}" "${X1_LABEL}" "${X2_LABEL}" "${X3_LABEL}" << 'EOF' | write_file "${STUB_DIR}/control.json"
import json, sys
print(json.dumps({
    "tokens": [{"suffix": s, "label": s, "auth": "ok", "connections": "ok"} for s in sys.argv[1:]],
    "default": {"auth": "invalid_auth", "connections": "invalid_auth"},
}))
EOF
(cd "${STUB_DIR}" && exec bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${STUB_RECORD}" \
    --control "${STUB_DIR}/control.json" --ready-file "${STUB_DIR}/ready.json") > "${STUB_DIR}/stub.out" 2>&1 &
SLACK_STUB_PID=$!
track_pid "${SLACK_STUB_PID}"
wait_for_file "${STUB_DIR}/ready.json" "${STUB_WAIT_S}" "setup: the Slack stub never wrote its ready file"
CSCB_SLACK_API_URL="$(jq -r '.api_url' "${STUB_DIR}/ready.json")"
[[ "${CSCB_SLACK_API_URL}" =~ ^http://127\.0\.0\.1:[0-9]+/api/$ ]] \
    || fail "setup: the Slack stub's api_url '${CSCB_SLACK_API_URL}' is not loopback"
export CSCB_SLACK_API_URL

# ---------------------------------------------------------------------------
# Reading the rows, the logs, the record and the times
# ---------------------------------------------------------------------------

# t18_row_state <id>: print the row's state (a harness `status`), or nothing
# when the read fails.
t18_row_state() {
    ad_capture status --instance-id "$1"
    [[ "${AD_RC}" == 0 ]] || return 0
    jq -r '.state // empty' "${AD_OUT}" 2> /dev/null || true
}

t18_row_is() {
    [[ "$(t18_row_state "$1")" == "$2" ]]
}

# t18_row_get <id> <step>: a harness `get` of the row (AD_OUT holds it); fail
# when it fails.
t18_row_get() {
    ad_capture_retry get --instance-id "$1"
    [[ "${AD_RC}" == 0 ]] || fail "$2: harness get of $1 exited ${AD_RC}: $(tr '\n' ' ' < "${AD_ERR}")"
}

# t18_lines <file>: how many lines <file> has (0 when missing).
t18_lines() {
    if [[ -f "$1" ]]; then
        wc -l < "$1" | tr -d ' '
    else
        echo 0
    fi
}

# t18_after <file> <line>: <file>'s lines after line <line>.
t18_after() {
    [[ -f "$1" ]] || return 0
    tail -n "+$(( $2 + 1 ))" "$1"
}

# t18_log_after <matcher>: server.log's lines after the mark that match.
t18_log_after() {
    local tmp="${SCENARIO_ROOT}/log-after.tmp"
    t18_after "${SLACK_STATE_DIR}/server.log" "${MARK_LOG}" > "${tmp}"
    LC_ALL=C awk -v sep="${SCENARIO_SEP}" -v m="$1" '
        BEGIN { n = split(m, frags, sep) }
        {
            rest = $0
            for (i = 1; i <= n; i++) {
                if (frags[i] == "") continue
                p = index(rest, frags[i])
                if (p == 0) next
                rest = substr(rest, p + length(frags[i]))
            }
            print
        }' "${tmp}"
}

# t18_count_log_after <matcher>: how many server.log lines after the mark match.
t18_count_log_after() {
    local tmp="${SCENARIO_ROOT}/log-after.tmp"
    t18_after "${SLACK_STATE_DIR}/server.log" "${MARK_LOG}" > "${tmp}"
    count_in "${tmp}" "$1"
}

t18_log_after_at_least() {
    (( $(t18_count_log_after "$1") >= $2 ))
}

# t18_epoch <iso>: print <iso> as seconds since the epoch, with milliseconds.
t18_epoch() {
    date -u -d "$1" +%s.%3N || fail "could not read the time '$1'"
}

# t18_line_time <line>: the time a server.log line carries (its leading
# `[<ISO>] `, src/logging.ts), in seconds since the epoch.
t18_line_time() {
    local iso="${1#\[}"
    iso="${iso%%\]*}"
    t18_epoch "${iso}"
}

# t18_gt <a> <b>: true when the decimal <a> is greater than <b>.
t18_gt() {
    awk -v a="$1" -v b="$2" 'BEGIN { exit !(a + 0 > b + 0) }'
}

# t18_diff <a> <b>: print <a> - <b>, with three decimals.
t18_diff() {
    awk -v a="$1" -v b="$2" 'BEGIN { printf "%.3f", a - b }'
}

# t18_mark: the wedged start's mark: the time, and the lines server.log and
# the Slack stub's record hold.
t18_mark() {
    MARK_TIME="${EPOCHREALTIME/,/.}"
    MARK_LOG="$(t18_lines "${SLACK_STATE_DIR}/server.log")"
    MARK_RECORD="$(t18_lines "${STUB_RECORD}")"
}

# t18_cscb_calls_since <time> <verb> [<fragment>...]: CSCB's agent-director
# calls of <verb> (any verb when empty) holding every fragment, made at or
# after <time>.
t18_cscb_calls_since() {
    local since="$1" out
    shift
    out="$(cscb_ad_calls "$@")" || exit 1
    [[ -n "${out}" ]] || return 0
    awk -F'\t' -v t="${since}" '$2 + 0 >= t + 0' <<< "${out}"
}

# t18_cscb_count_since <time> <verb> [<fragment>...]
t18_cscb_count_since() {
    local out
    out="$(t18_cscb_calls_since "$@")" || exit 1
    if [[ -z "${out}" ]]; then
        echo 0
    else
        wc -l <<< "${out}" | tr -d ' '
    fi
}

# t18_first_call_time <time> <verb> [<fragment>...]: the time of the first
# such call; empty when none.
t18_first_call_time() {
    local out
    out="$(t18_cscb_calls_since "$@")" || exit 1
    [[ -n "${out}" ]] || return 0
    head -n 1 <<< "${out}" | cut -f 2
}

# t18_note_calls <time> <id> <step>: log how many CSCB calls of each verb
# named <id> at or after <time>.
t18_note_calls() {
    local out summary
    out="$(t18_cscb_calls_since "$1" "" "$2")" || exit 1
    summary="$(awk -F'\t' '
        {
            n = split($6, w, " ")
            for (i = 1; i <= n; i++) {
                if (w[i] == "--store-path" || w[i] == "--home" || w[i] == "--tmux-command") { i++; continue }
                c[w[i]]++
                break
            }
        }
        END { for (v in c) printf "%s=%d\n", v, c[v] }' <<< "${out}" | sort | tr '\n' ' ')"
    echo "${TEST_NAME}: NOTE: ${3}: CSCB calls naming $2 after the wedged start: ${summary:-none}"
}

# t18_posts: the Slack stub's chat.postMessage records after the mark, one
# JSON per line. The stub may be writing its last line: a line that does not
# parse (torn) is skipped, so a read never ends the script without a FAIL
# line; a later read finds it whole.
t18_posts() {
    t18_after "${STUB_RECORD}" "${MARK_RECORD}" \
        | jq -R -c 'fromjson? // empty | select(.event == "api" and .method == "chat.postMessage")'
}

# t18_post_times <channel> <text>: the times (seconds since the epoch) of the
# posts after the mark at <channel> (any channel when empty) whose text is
# <text> exactly, one per line.
t18_post_times() {
    local iso
    while IFS= read -r iso; do
        [[ -n "${iso}" ]] && t18_epoch "${iso}"
    done < <(t18_posts | jq -r --arg c "$1" --arg t "$2" 'select(($c == "" or .channel == $c) and .text == $t) | .ts')
}

# t18_count_posts <channel> <text>: posts after the mark at <channel> (any
# channel when empty) whose text is <text> exactly.
t18_count_posts() {
    t18_posts | jq -s --arg c "$1" --arg t "$2" '[.[] | select(($c == "" or .channel == $c) and .text == $t)] | length'
}

t18_post_arrived() {
    (( $(t18_count_posts "$1" "$2") >= 1 ))
}

# t18_count_posts_holding <fragment>: posts after the mark whose text holds <fragment>.
t18_count_posts_holding() {
    t18_posts | jq -s --arg f "$1" '[.[] | select((.text // "") | contains($f))] | length'
}

# t18_note_posts <channel> <step>: log every post at <channel> after the mark.
t18_note_posts() {
    local line
    while IFS= read -r line; do
        echo "${TEST_NAME}: NOTE: ${2}: a post at ${1}: ${line}"
    done < <(t18_posts | jq -r --arg c "$1" 'select(.channel == $c) | "\(.ts) \(.text | gsub("\n"; " "))"')
}

# ---------------------------------------------------------------------------
# Setup: every persona launched in `log` and reported in
# ---------------------------------------------------------------------------

t18_reconnect_identity() {
    local session pane
    t18_row_get "$1" "$2"
    session="$(jq -er '.tmux_session_name | select(type == "string" and length > 0)' "${AD_OUT}")" \
        || fail "$2: the reported fixture has no tmux session name"
    _scenario_tmux_check "$2: fixture identity"
    pane="$(_scenario_tmux display-message -p -t "$(_scenario_session_target "${session}"):" '#{session_id} #{pane_id} #{pane_pid}')" \
        || fail "$2: cannot read the fixture's pane identity"
    [[ "${pane}" =~ ^\$[0-9]+\ %[0-9]+\ [1-9][0-9]*$ ]] \
        || fail "$2: the fixture has incomplete pane identity"
    jq -ce --arg pane "${pane}" '[.session_id, .tmux_session_name, .tmux_socket, .jsonl_path, $pane] |
        select(all(.[]; type == "string" and length > 0))' "${AD_OUT}" \
        || fail "$2: the reported fixture has incomplete identity"
}

t18_setup() {
    local step="setup" m before p id_var identity
    tmux_shim_mode log
    t18_write_config "${KEPT[@]}" "${ABSENT[@]}"
    m="$(completion_match 5)" || exit 1
    before="$(count_log "${m}")"
    start_server --live
    wait_for_count "${m}" "$(( before + 1 ))" "${START_WAIT_S}" "${step}: the start pass never completed"
    for p in "${KEPT[@]}" "${ABSENT[@]}"; do
        id_var="${p}_ID"
        wait_until "${ROW_WAIT_S}" "${step}: ${!id_var} never reported in (waiting)" t18_row_is "${!id_var}" waiting
        identity="$(t18_reconnect_identity "${!id_var}" "${step}")" || exit 1
        printf -v "${p}_IDENTITY" '%s' "${identity}"
    done

    # The operator: a plain stop (every worker keeps running and every row
    # stays live), X1 to X3 removed from config.json, and the last-applied
    # record moved aside, so the next start applies config.json as it stands.
    stop_server
    for p in "${KEPT[@]}" "${ABSENT[@]}"; do
        id_var="${p}_ID"
        with_ad_read_retry t18_row_is "${!id_var}" waiting \
            || fail "${step}: ${!id_var} reads '$(t18_row_state "${!id_var}")' after the plain stop, not waiting"
    done
    t18_write_config "${KEPT[@]}"
    local record="${SLACK_STATE_DIR}/config.json${LAST_APPLIED_SUFFIX}"
    if [[ -e "${record}" ]]; then
        mv -- "${record}" "${record}.aside" || fail "${step}: could not move ${record} aside"
    fi
}

# ---------------------------------------------------------------------------
# Section 1: the start sweep under `wedge`
# ---------------------------------------------------------------------------

t18_sweep_section() {
    local step="start sweep under wedge" p id_var bound_ms sweep_wait_s summary want n first first_t t
    local list_t summary_t duration first_id="" later=() head id
    local ids=()
    for p in "${ABSENT[@]}"; do
        id_var="${p}_ID"
        ids+=("${!id_var}")
    done

    # The bound: one row's KILL_RETRY_TRIES tries and the waits between
    # them, plus one try per later row, each try bounded by CSCB's call timeout.
    bound_ms=$(( (KILL_TRIES + ${#ids[@]} - 1) * CALL_TIMEOUT_MS + (KILL_TRIES - 1) * SPACING_MS ))
    # The wait for the summary line: the bound, plus the sweep's `list`, the
    # reads between the first row's tries and its findMissing run, each
    # bounded by the call timeout.
    sweep_wait_s=$(( (bound_ms + (KILL_TRIES + 1) * CALL_TIMEOUT_MS) / 1000 + 30 ))

    t18_mark
    tmux_shim_mode wedge
    start_server --live
    wait_until "${sweep_wait_s}" "${step}: the start sweep never logged its summary line" \
        t18_log_after_at_least "${SUMMARY_HEAD}" 1

    # The summary: 5 listed, none killed, 5 kept with 3 kills failed, 3 keys
    # recorded as retired, none left for a latch.
    t18_value want startSweepSummaryLine 5 0 5 3 3 0
    n="$(t18_count_log_after "${SUMMARY_HEAD}")"
    if [[ "${n}" != 1 || "$(t18_count_log_after "${want}")" != 1 ]]; then
        t18_log_after "${SUMMARY_HEAD}" | sed 's/^/  | /' >&2
        fail "${step}: ${n} start-sweep summary line(s), not one reading: ${want}"
    fi
    summary="$(t18_log_after "${SUMMARY_HEAD}")"

    # The first swept row: the X row CSCB killed first.
    first_t=""
    for id in "${ids[@]}"; do
        t="$(t18_first_call_time "${MARK_TIME}" kill "${id}")"
        [[ -n "${t}" ]] || fail "${step}: no CSCB kill of ${id} after the wedged start"
        if [[ -z "${first_t}" ]] || t18_gt "${first_t}" "${t}"; then
            first_t="${t}"
            first_id="${id}"
        fi
    done
    for id in "${ids[@]}"; do
        [[ "${id}" == "${first_id}" ]] || later+=("${id}")
    done
    echo "${TEST_NAME}: ${step}: the first swept row is ${first_id}"

    # Its KILL_RETRY_TRIES kills: a per-try line for each, "try again" until
    # the last, which has no tries left.
    n="$(t18_cscb_count_since "${MARK_TIME}" kill "${first_id}")"
    [[ "${n}" == "${KILL_TRIES}" ]] || fail "${step}: ${n} CSCB kill(s) of the first swept row ${first_id}, not ${KILL_TRIES}"
    for (( t = 1; t <= KILL_TRIES; t++ )); do
        t18_value head killRetryTryLine.head "${first_id}" "${t}" "${KILL_TRIES}"
        if (( t < KILL_TRIES )); then
            n="$(t18_count_log_after "$(matcher "${head}" "${TAIL_AGAIN}")")"
        else
            n="$(t18_count_log_after "$(matcher "${head}" "${TAIL_EXHAUSTED}")")"
        fi
        [[ "${n}" == 1 ]] || fail "${step}: ${n} per-try line(s) for try ${t} of ${KILL_TRIES} of ${first_id}, not 1"
    done
    echo "${TEST_NAME}: NOTE: ${step}: status reads between ${first_id}'s tries: $(t18_cscb_count_since "${MARK_TIME}" status "${first_id}")"

    # Every later swept row: one kill, its one per-try line saying the pass's
    # retries are spent.
    for id in "${later[@]}"; do
        n="$(t18_cscb_count_since "${MARK_TIME}" kill "${id}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} CSCB kill(s) of the later swept row ${id}, not 1"
        t18_value head killRetryTryLine.head "${id}" 1 1
        n="$(t18_count_log_after "$(matcher "${head}" "${TAIL_BUDGET_SPENT}")")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} per-try line(s) of ${id} saying the pass's retries are spent, not 1"
    done

    # The sweep's duration: from its CSCB `list` (the one carrying the
    # `service` label) to its summary line.
    list_t="$(t18_first_call_time "${MARK_TIME}" list "${SVC_LABEL}")"
    [[ -n "${list_t}" ]] || fail "${step}: no CSCB list carrying ${SVC_LABEL} after the wedged start"
    summary_t="$(t18_line_time "${summary}")"
    duration="$(t18_diff "${summary_t}" "${list_t}")"
    echo "${TEST_NAME}: ${step}: the sweep took ${duration} s from its list to its summary line (bound $(( bound_ms / 1000 )) s: ${KILL_TRIES} tries and $(( KILL_TRIES - 1 )) waits of ${SPACING_MS} ms for the first row, 1 try for each of ${#later[@]} later row(s), each try at most ${CALL_TIMEOUT_MS} ms)"
    ! t18_gt "${duration}" "$(( bound_ms / 1000 ))" || fail "${step}: the sweep took ${duration} s, over its bound of $(( bound_ms / 1000 )) s"
    t18_gt "${summary_t}" "${list_t}" || fail "${step}: the summary line (${summary_t}) is not after the sweep's list (${list_t})"

    # No delete; every X row present.
    n="$(t18_cscb_count_since "${MARK_TIME}" delete)"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} CSCB delete call(s) after the wedged start"
    for id in "${ids[@]}"; do
        t18_row_get "${id}" "${step}"
        echo "${TEST_NAME}: ${step}: ${id}'s row is kept, reading $(jq -r '.state' "${AD_OUT}")"
    done
}

# ---------------------------------------------------------------------------
# Section 2: the condition, the alert and the recovery
# ---------------------------------------------------------------------------

# t18_first_refusal <prefix> <step>: set <prefix>_REFUSAL_AT to the time of
# the persona's `tmux-unresponsive` started line after the mark (its first
# refusal); fail unless there is exactly one.
t18_first_refusal() {
    local key_var="$1_KEY" head n line
    t18_value head tmuxUnresponsiveStartedLine.head "${!key_var}"
    n="$(t18_count_log_after "${head}")"
    [[ "${n}" == 1 ]] || fail "$2: ${n} tmux-unresponsive started line(s) for ${!key_var}, not 1"
    line="$(t18_log_after "${head}")"
    printf -v "$1_REFUSAL_AT" '%s' "$(t18_line_time "${line}")"
    echo "${TEST_NAME}: $2: ${line}"
}

# t18_texts <prefix>: set <prefix>_ONSET, _ALERT and _RECOVERY to the posted
# texts: the persona notifier's prefix, then the printer's body.
t18_texts() {
    local n="$1_NAME" k="$1_KEY" prefix body
    t18_value prefix personaNoticePrefix "${!n}"
    t18_value body tmuxUnresponsiveOnsetText "${!k}"
    printf -v "$1_ONSET" '%s' "${prefix}${body}"
    t18_value body tmuxUnresponsiveAlertText "${!k}"
    printf -v "$1_ALERT" '%s' "${prefix}${body}"
    t18_value body tmuxUnresponsiveRecoveryText "${!k}"
    printf -v "$1_RECOVERY" '%s' "${prefix}${body}"
}

t18_reconnect_submitted() {
    local events calls selected
    events="$(ad_trail_events ad.send_keys.called "$1")" || return 1
    calls="$(ad_cscb_calls "$1" - - with-pid)" || return 1
    selected="$(_scenario_reconnect_outcomes "${SERVER_PID}" "${calls}" "${events}")" || return 1
    jq -e --argjson since "$2" '
        length >= 2 and (.[-1] | .outcome == "ok" and
            ((.ts | (.[0:19] + "Z" | fromdateiso8601) + (("0." + .[20:23]) | tonumber)) + 0.001 >= $since))
    ' <<< "${selected}" > /dev/null
}

# Select both audit streams through the same successful Enter. The mark is
# taken before clearing the fault, so post-mark Enters can still be refused.
t18_reconnect_window() {
    local step="$1" server="$2" mark="$3" calls="$4" outcomes="$5" selected count
    selected="$(_scenario_reconnect_outcomes "${server}" "${calls}" "${outcomes}")" \
        || fail "${step}: cannot correlate AD reconnect outcomes to server invocations"
    count="$(jq 'length' <<< "${selected}")"
    (( count >= 2 )) || fail "${step}: reconnect has no successful Enter after its originating text"
    T18_RECONNECT_CALLS="$(awk -F '\t' -v count="${count}" '
        $4 == "send-keys" { started = 1; sends++ }
        started { print }
        sends == count { exit }
    ' <<< "${calls}")"
    awk -F '\t' -v mark="${mark}" '
        $4 == "send-keys" { pos = $1; args = $6 }
        END { exit !(pos > mark && args ~ /--key Enter/) }
    ' <<< "${T18_RECONNECT_CALLS}" || fail "${step}: successful reconnect Enter is not after the unwedge mark"
    T18_RECONNECT_OUTCOMES="$(jq -c '.[]' <<< "${selected}")"
}

t18_condition_section() {
    local step="wedged condition" p head n deadline_s wait_s alert_t unwedge_t times t onset_n
    local id_var key_var ch_var at_var alert_var onset_var rec_var verb calls unwedge_mark outcomes identity_var

    # Each persona's first refusal: its condition's started line.
    for p in "${KEPT[@]}"; do
        key_var="${p}_KEY"
        t18_value head tmuxUnresponsiveStartedLine.head "${!key_var}"
        wait_until "${REFUSAL_WAIT_S}" "${step}: ${!key_var}'s tmux-unresponsive condition never started" \
            t18_log_after_at_least "${head}" 1
        t18_first_refusal "${p}" "${step}"
        t18_texts "${p}"
    done

    # `wedge` is kept until each persona's alert has posted, more than the
    # threshold after its first refusal.
    for p in "${KEPT[@]}"; do
        at_var="${p}_REFUSAL_AT"
        ch_var="${p}_CHANNEL"
        alert_var="${p}_ALERT"
        deadline_s="$(awk -v a="${!at_var}" -v s="$(( THRESHOLD_S + ALERT_SLACK_S ))" 'BEGIN { printf "%d", a + s + 1 }')"
        wait_s=$(( deadline_s - $(date +%s) ))
        (( wait_s > 0 )) || wait_s=1
        wait_until "${wait_s}" "${step}: no tmux-unresponsive alert for ${p} reached ${!ch_var} within ${ALERT_SLACK_S} s past its threshold" \
            t18_post_arrived "${!ch_var}" "${!alert_var}"
        times="$(t18_post_times "${!ch_var}" "${!alert_var}")"
        alert_t="$(head -n 1 <<< "${times}")"
        t18_gt "$(t18_diff "${alert_t}" "${!at_var}")" "${THRESHOLD_S}" \
            || fail "${step}: ${p}'s alert posted $(t18_diff "${alert_t}" "${!at_var}") s after its first refusal, not more than ${THRESHOLD_S} s"
        printf -v "${p}_ALERT_AT" '%s' "${alert_t}"
        echo "${TEST_NAME}: ${step}: ${p}'s alert posted $(t18_diff "${alert_t}" "${!at_var}") s after its first refusal"
    done

    # tmux answers again.
    unwedge_mark="$(ad_shim_mark)"
    unwedge_t="${EPOCHREALTIME/,/.}"
    tmux_shim_mode log

    # One recovery per persona, after the unwedge, within one retry interval.
    for p in "${KEPT[@]}"; do
        ch_var="${p}_CHANNEL"
        rec_var="${p}_RECOVERY"
        wait_until "$(( RETRY_CEILING_S + RECOVERY_SLACK_S ))" "${step}: no recovery for ${p} reached ${!ch_var} after the unwedge" \
            t18_post_arrived "${!ch_var}" "${!rec_var}"
    done

    for p in "${KEPT[@]}"; do
        id_var="${p}_ID"
        key_var="${p}_KEY"
        ch_var="${p}_CHANNEL"
        at_var="${p}_ALERT_AT"
        alert_var="${p}_ALERT"
        onset_var="${p}_ONSET"
        rec_var="${p}_RECOVERY"

        # An outage all-clear precedes the reconnect's Enter. Wait for both
        # key calls before inspecting their order, provenance and delay.
        wait_until "${RECOVERY_SLACK_S}" "${step}: ${p}'s reconnect never submitted" \
            t18_reconnect_submitted "${!id_var}" "${unwedge_t}"
        # Retain the originating uncertain text, every refused Enter, and
        # the successful post-unwedge Enter. A suffix of two Enters loses
        # the intent which makes those retries safe.
        calls="$(ad_cscb_calls "${!id_var}" - - with-pid)" || exit 1
        outcomes="$(ad_trail_events ad.send_keys.called "${!id_var}")" || exit 1
        t18_reconnect_window "${step}: ${p}" "${SERVER_PID}" "${unwedge_mark}" "${calls}" "${outcomes}"
        _scenario_assert_reconnect_rows "${step}: ${p}" "${SERVER_PID}" "${ENTER_DELAY_MS}" \
            "${T18_RECONNECT_CALLS}" "${T18_RECONNECT_OUTCOMES}"
        identity_var="${p}_IDENTITY"
        [[ "$(t18_reconnect_identity "${!id_var}" "${step}")" == "${!identity_var}" ]] \
            || fail "${step}: ${p}'s reconnect changed its launch/session/pane identity"

        # Exactly one alert and one recovery, the recovery after the unwedge.
        n="$(t18_count_posts "" "${!alert_var}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} tmux-unresponsive alert post(s) for ${p}, not 1"
        n="$(t18_count_posts "" "${!rec_var}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} tmux-unresponsive recovery post(s) for ${p}, not 1"
        t="$(t18_post_times "${!ch_var}" "${!rec_var}")"
        t18_gt "${t}" "${unwedge_t}" || fail "${step}: ${p}'s recovery (${t}) posted before the unwedge (${unwedge_t})"
        echo "${TEST_NAME}: ${step}: ${p}'s recovery posted $(t18_diff "${t}" "${unwedge_t}") s after the unwedge"

        # At most one onset, none after the alert (contract over component: at most one).
        onset_n="$(t18_count_posts "" "${!onset_var}")"
        (( onset_n <= 1 )) || fail "${step}: ${onset_n} tmux-unresponsive onset post(s) for ${p}, not at most 1"
        while IFS= read -r t; do
            [[ -n "${t}" ]] || continue
            t18_gt "${!at_var}" "${t}" || fail "${step}: ${p}'s onset (${t}) posted after its alert (${!at_var})"
        done < <(t18_post_times "" "${!onset_var}")
        echo "${TEST_NAME}: NOTE: ${step}: ${p}'s onset posts: ${onset_n}"
        t18_first_refusal "${p}" "${step}: after the recovery"

        # No cap: no notice, no cap-reached line, no cap-skip line, no retry
        # timer stopped at the cap.
        n="$(t18_count_posts_holding "${CAP_NOTICE}")"
        [[ "${n}" == 0 ]] || fail "${step}: ${n} restart-cap notice post(s)"
        n="$(t18_count_log_after "${CAP_REACHED_HEAD}${!key_var}")"
        [[ "${n}" == 0 ]] || fail "${step}: ${n} cap-reached line(s) for ${!key_var}"
        t18_value head restartRetryCapSkippedLine "${!key_var}"
        n="$(t18_count_log_after "${head}")"
        [[ "${n}" == 0 ]] || fail "${step}: ${n} cap-skip line(s) for ${!key_var}"

        # Calls continue after the alert.
        n="$(t18_cscb_count_since "${!at_var}" "" "${!id_var}")"
        (( n >= 1 )) || fail "${step}: no CSCB call naming ${!id_var} after its alert"
        echo "${TEST_NAME}: ${step}: ${n} CSCB call(s) naming ${!id_var} after its alert"

        # No destructive action, no reuse and no resume; the row present.
        for verb in kill delete resume; do
            n="$(t18_cscb_count_since "${MARK_TIME}" "${verb}" "${!id_var}")"
            [[ "${n}" == 0 ]] || fail "${step}: ${n} CSCB ${verb} call(s) naming ${!id_var}"
        done
        calls="$(t18_cscb_calls_since "${MARK_TIME}" spawn "${!id_var}")" || exit 1
        n="$(grep -cF -- '--reuse-finished' <<< "${calls}" || true)"
        [[ "${n}" == 0 ]] || fail "${step}: ${n} CSCB reuse spawn(s) of ${!id_var}"
        # No relaunch: the start pass's one plain spawn (it collides and
        # routes to `get`) is the only spawn naming its id.
        n="$(t18_cscb_count_since "${MARK_TIME}" spawn "${!id_var}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} CSCB spawn(s) naming ${!id_var}, not the start pass's one (a relaunch)"
        t18_row_get "${!id_var}" "${step}"
        echo "${TEST_NAME}: ${step}: ${!id_var}'s row is kept, reading $(jq -r '.state' "${AD_OUT}")"

        t18_note_calls "${MARK_TIME}" "${!id_var}" "${step}"
        t18_note_posts "${!ch_var}" "${step}"
    done
    n="$(t18_count_log_after "${CAP_STOP_REASON}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} retry-timer stop line(s) at the restart cap"
}

# ---------------------------------------------------------------------------
# Section 3: one refused declaration beside a genuinely serving peer
# ---------------------------------------------------------------------------

t18_isolation_accepted() {
    queue_accepted "${S_KEY}" | jq -es --arg ch "${S_CHANNEL}" --arg ts "${ISOLATION_TS}" --arg text "${ISOLATION_TEXT}" '
      length == 1 and (.[0] | .source == "slack" and .channel == $ch and .ts == $ts and .text == $text)' > /dev/null
}

t18_isolation_receipted() {
    shared_queue_receipts "${S_KEY}" "${ISOLATION_SNAPSHOT}" \
        > "${SCENARIO_ROOT}/isolation-receipts.json" 2> "${SCENARIO_ROOT}/isolation-receipts.err" || return 1
    jq -e '.accepted == 1 and .complete == true and .progress == 1 and .incomplete == 0' \
        "${SCENARIO_ROOT}/isolation-receipts.json" > /dev/null
}

t18_isolation_leaks() {
    local file
    for file in "${SLACK_STATE_DIR}/server.log" "${SLACK_STATE_DIR}/startup-errors.log" \
        "${STUB_RECORD}" "${STUB_DIR}/stub.out" "${SCENARIO_ROOT}/isolation-mcp.out" \
        "${SCENARIO_ROOT}/isolation-receipts.err"; do
        [[ ! -f "${file}" ]] || [[ "$(count_token_like "${file}")" == 0 ]] \
            || fail 'isolation: captured output contains token-like text'
    done
    slack_stub_records api | jq -es 'all(.[]; .args_token_like == false)' > /dev/null \
        || fail 'isolation: Slack argument leak or missing leak metadata'
}

t18_isolation_diagnostics() {
    [[ -n "${ISOLATION_SNAPSHOT:-}" ]] || return 0
    t18_isolation_leaks
    # Fixed counts and the receipt adapter's metadata, never credentials or panes.
    echo "${TEST_NAME}: isolation diagnostics: refused api=$(slack_stub_record_count api "label=${R_LABEL}") ws=$(slack_stub_record_count ws-open "label=${R_LABEL}") admitted=$(count_log "$(session_connected_match "${R_NAME}")")"
    if [[ -s "${SCENARIO_ROOT}/isolation-receipts.json" ]]; then
        jq '{accepted,complete,progress,incomplete,first_incomplete}' "${SCENARIO_ROOT}/isolation-receipts.json"
    fi
}

t18_isolation_section() {
    local T18_DELIVERY=busy_send # The separate admission/isolation cycle remains covered.
    local p label cfg bot app from to calls probe probe_rc ref class log_head envelope session evidence
    local started="${EPOCHREALTIME/,/.}"
    tmux_shim_mode log
    new_state_dir refused-startup
    t18_persona R refused C0T18REF1
    t18_persona S supported C0T18SUP1
    for p in R S; do
        label="${p}_LABEL"; cfg="${p}_CFG"
        mkdir -p "${!cfg}"
        bot="$(fake_token bot "${!label}")"; app="$(fake_token app "${!label}")"
        printf '{"bot_token":"%s","app_token":"%s"}\n' "${bot}" "${app}" \
            | write_file "${CREDS_DIR}/${!label}.json" 600
    done
    # Both identities have valid credentials, roots and permissive stub rules.
    # Only R's absent declaration distinguishes its startup eligibility.
    jq --arg r "${R_LABEL}" --arg s "${S_LABEL}" --arg rc "${R_CHANNEL}" --arg sc "${S_CHANNEL}" '
      .tokens += [{suffix:$r,label:$r,auth:"ok",connections:"ok",memberships:[$rc]},
                  {suffix:$s,label:$s,auth:"ok",connections:"ok",memberships:[$sc]}]' \
        "${STUB_DIR}/control.json" | write_file "${STUB_DIR}/control.json"
    t18_write_config R S
    # One original message is the control; the stub does not produce Slack
    # replies, so disable the independent reply-reminder workload in this leg.
    jq 'del(.personas[0].agent_delivery) | .stop_hook_bootstrap=false' "${SLACK_STATE_DIR}/config.json" | write_config
    SCENARIO_SLACK_RECORD="${STUB_RECORD}"
    SCENARIO_SLACK_STUB_URL="${CSCB_SLACK_API_URL%/api/}"
    ISOLATION_SNAPSHOT="${SCENARIO_ROOT}/isolation-queue.jsonl"
    on_failure t18_isolation_diagnostics
    ref="personas[0] $(persona_ref "${R_NAME}")"
    t18_value class PERSONA_AGENT_REFUSED
    t18_value log_head personaAgentRefusedLogLine "${ref}"
    # The printer requires a nonempty message; retain only the exported prefix.
    log_head="${log_head%"${ref}"}"

    # Mark before the CLI starts; stop normally before taking the other mark.
    # ad_cscb_calls attributes every verb to CSCB and excludes harness probes.
    from="$(ad_shim_mark)"
    start_server --live
    wait_for_log "$(session_connected_match "${S_NAME}")" "${START_WAIT_S}" 'isolation: supported peer never admitted to MCP'
    [[ "$(slack_stub_record_count api "label=${S_LABEL}" method=auth.test answer=ok)" -ge 1 ]] || fail 'isolation: no supported auth'
    [[ "$(slack_stub_record_count api "label=${S_LABEL}" method=apps.connections.open answer=ok)" -ge 1 ]] || fail 'isolation: no supported socket request'
    [[ "$(slack_stub_record_count ws-open "label=${S_LABEL}")" == 1 ]] || fail 'isolation: supported socket did not open exactly once'
    t18_row_get "${S_ID}" isolation
    jq -e --arg id "${S_ID}" '.instance_id == $id and (.session_id | type == "string" and length > 0)' "${AD_OUT}" > /dev/null \
        || fail 'isolation: supported row identity missing'
    session="$(jq -r .session_id "${AD_OUT}")"

    # Exercise the real initialized/roots exchange against R's configured root.
    # A transport may initialize before roots; admission must still refuse it.
    bun "${SCENARIO_STUB_DIR}/stub-mcp-session.ts" "${HOME}/.claude/slack-mcp.json" "${R_WORK}" \
        > "${SCENARIO_ROOT}/isolation-mcp.out" 2>&1 &
    probe=$!; track_pid "${probe}"
    wait_for_log "$(matcher '[slack] Session refused: persona ' "$(persona_ref "${R_NAME}")" 'not registered')" \
        20 'isolation: refused root did not reach MCP admission refusal'
    wait_until 20 'isolation: refused MCP transport stayed open' _scenario_pid_gone "${probe}"
    if wait "${probe}"; then probe_rc=0; else probe_rc=$?; fi
    [[ "${probe_rc}" == 1 ]] || fail "isolation: MCP probe exited ${probe_rc}, expected the client refusal exit"

    ISOLATION_TS="$(scenario_ts)"
    ISOLATION_TEXT="$(scenario_text refused-startup-peer)"
    envelope="$(slack_push_message "${S_LABEL}" "${S_CHANNEL}" "${ISOLATION_TEXT}" "${ISOLATION_TS}")"
    slack_wait_one_ack "${envelope}"
    wait_until 30 'isolation: unique supported event was not accepted' t18_isolation_accepted
    shared_queue_snapshot "${ISOLATION_SNAPSHOT}" "${S_KEY}"
    # The existing adapter matches fixed bytes to actual stub receipts, with
    # production transcript parsing and own instance/session binding, not logs alone.
    wait_until 60 'isolation: supported event lacks its own exact receipt' t18_isolation_receipted
    shared_queue_snapshot "${ISOLATION_SNAPSHOT}" "${S_KEY}" "${ISOLATION_SNAPSHOT}"
    jq -es --arg session "${session}" --arg id "${S_ID}" '
      any(.[]; (.kind == "sent" or .kind == "submitted") and .session_id == $session
        and (.kind != "submitted" or .instance_id == $id))' "${ISOLATION_SNAPSHOT}" > /dev/null \
        || fail 'isolation: receipt attempt does not belong to the observed supported session'
    evidence="$(cat "${SCENARIO_ROOT}/isolation-receipts.json")"
    echo "${TEST_NAME}: isolation: peer ACK=1 instance=${S_ID} session=${session} exact-receipts=${evidence}"

    stop_server
    to="$(ad_shim_mark)"
    calls="$(ad_cscb_calls "${R_ID}" "${from}" "${to}" with-pid)" || fail 'isolation: cannot attribute refused calls'
    [[ -z "${calls}" ]] || fail 'isolation: CSCB called agent-director for the refused instance'
    [[ "$(slack_stub_record_count api "label=${R_LABEL}")" == 0 ]] || fail 'isolation: refused identity used Slack API'
    _scenario_complete_jsonl "${STUB_RECORD}" | jq -es --arg want_label "${R_LABEL}" \
        'all(.[]; .label != $want_label or (.event | startswith("ws-") | not))' > /dev/null \
        || fail 'isolation: refused identity had WebSocket activity'
    [[ "$(count_log "$(session_connected_match "${R_NAME}")")" == 0 ]] || fail 'isolation: refused root was admitted'
    [[ -z "$(stub_session_deliveries "${R_WORK}")" && -z "$(queue_accepted "${R_KEY}")" ]] || fail 'isolation: refused identity received work'
    jq -es --arg id "${R_ID}" --arg work "${R_WORK}" 'all(.[]; .instance_id != $id and .cwd != $work)' \
        "${SCENARIO_STUB_DIR}/stub-claude-launches.jsonl" > /dev/null || fail 'isolation: refused worker launched'
    [[ "$(count_in "${SLACK_STATE_DIR}/startup-errors.log" "$(matcher "[${class}]" "${ref}" agent_delivery)")" == 1 ]] \
        || fail 'isolation: expected one refusal startup-error entry'
    [[ "$(count_in "${SLACK_STATE_DIR}/startup-errors.log" "$(matcher "${ref}")")" == 1 ]] \
        || fail 'isolation: another startup error masked the refusal'
    [[ "$(count_log "$(matcher "${log_head}" "${ref}" agent_delivery)")" == 1 ]] \
        || fail 'isolation: expected one refusal class/log emission'
    slack_stub_records api method=chat.postMessage | jq -es --arg class "${class}" --arg ref "${ref}" --arg channel "${R_CHANNEL}" '
      all(.[]; .channel != $channel and ((.text // "") | contains($class) or contains($ref) or contains("agent_delivery") | not))' \
        > /dev/null || fail 'isolation: refusal was posted to Slack'
    [[ "$(slack_ack_count "${envelope}")" == 1 ]] || fail 'isolation: duplicate supported ACK'
    t18_isolation_leaks
    echo "${TEST_NAME}: isolation: refused api=0 websocket=0 admitted=0 work=0 cscb-ad=0; MCP refused; startup-error=1 log=1 Slack-refusal=0; elapsed=$(t18_diff "${EPOCHREALTIME/,/.}" "${started}")s"
}

# ---------------------------------------------------------------------------
# Section 4: confirmed refusal/restoration on the same isolated configuration
# ---------------------------------------------------------------------------

# These are harness reads. Only ad_cscb_calls supplies the product call budget.
t18_cycle_identity() {
    t18_row_get "$1" cycle
    jq -ce --arg id "$1" '
      select(.instance_id == $id and (.state == "waiting" or .state == "working")) |
      select([.session_id,.jsonl_path,.tmux_session_name,.tmux_socket] |
        all(.[]; type == "string" and length > 0)) |
      {instance_id,session_id,jsonl_path,tmux_session_name,tmux_socket,
       pid,proc_starttime,pane_id,pane_pid,pane_starttime}' "${AD_OUT}"
}

t18_cycle_mcp() {
    stub_session_sessions "$1" | jq -ces '
      [.[] | select(.event == "connected")] | last |
      select((.session_id | type == "string" and length > 0) and (.pid | type == "number"))'
}

t18_cycle_new_mcp() {
    local session
    session="$(t18_cycle_mcp "$1")" || return 1
    [[ "$(jq -r .session_id <<< "${session}")" != "$2" ]]
}

# A fixture's connected record can precede production admission (even for a
# refused probe). Bind the baseline to this setup's mapped and admitted ID.
t18_cycle_admitted_mcp() {
    local session session_id mapped connected
    [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || return 1
    session="$(t18_cycle_mcp "${R_WORK}")" || return 1
    session_id="$(jq -r .session_id <<< "${session}")"
    [[ "${session_id}" != "$1" ]] || return 1
    mapped="$(last_log_line "$(matcher "[registry] Mapped MCP session ID \"${session_id}\" to persona=${R_KEY}")")"
    connected="$(last_log_line "$(session_connected_match "${R_NAME}")")"
    [[ -n "${mapped}" && -n "${connected}" ]] || return 1
    [[ "${mapped}" -gt "$2" && "${connected}" -gt "${mapped}" ]] || return 1
    printf '%s\n' "${session}" > "${CYCLE_DIR}/r.mcp.json"
}

# Test the captured session's actual HTTP routing, without reconnecting a client.
t18_cycle_mcp_status() {
    curl -sS --max-time 3 -o "${CYCLE_DIR}/released-mcp.json" -w '%{http_code}' \
        -H "Mcp-Session-Id: ${CYCLE_R_MCP}" -H 'Content-Type: application/json' \
        -H 'Accept: application/json, text/event-stream' \
        --data '{"jsonrpc":"2.0","id":"refused-session-probe","method":"tools/list","params":{}}' \
        "http://127.0.0.1:${SCENARIO_PORT}/mcp"
}

t18_cycle_mcp_released() {
    local code
    code="$(t18_cycle_mcp_status)" || return 1
    [[ "${code}" == 404 ]] && jq -e '.error.code == -32001' "${CYCLE_DIR}/released-mcp.json" > /dev/null
}

t18_cycle_slack_closed() {
    [[ "$(slack_stub_record_count ws-close "label=${R_LABEL}")" == 1 ]]
}

# A list begins each permission tick. The poller's in-flight guard means the
# next list starts only after the previous tick (including its get) settled.
# After readiness, require a whole target-quiet tick following an observed get;
# this also handles discovery of pending before the row became waiting. The
# startup sweep is already over, health checks are off, and R has no intake.
t18_cycle_discovery_settled() {
    local to
    to="$(ad_shim_mark)"
    ad_cscb_calls "${R_ID}" "$1" "${to}" with-pid > "${CYCLE_DIR}/discovery.calls" || return 1
    ad_cscb_verb_between list "$2" "${to}" > "${CYCLE_DIR}/discovery.lists" || return 1
    [[ "$(count_log "$(matcher '[slack] permission-poller:' failed)")" == 0 ]] \
        || fail 'cycle: failed permission discovery cannot establish idle setup'
    awk -F '\t' '
      FILENAME == ARGV[1] { if (NF) { positions[++n] = $1; verbs[n] = $4 }; next }
      NF { previous = latest; latest = $1; lists++ }
      END {
        if (lists < 2) exit 1
        for (i = 1; i <= n; i++) {
          if (positions[i] > previous) exit 1
          if (verbs[i] == "get" && positions[i] < previous) got = 1
        }
        if (!got) exit 1
        print previous "\t" latest
      }' "${CYCLE_DIR}/discovery.calls" "${CYCLE_DIR}/discovery.lists" \
        > "${CYCLE_DIR}/discovery.boundary"
}

t18_cycle_applied() {
    [[ ! -e "${SLACK_STATE_DIR}/config.json.apply" ]] &&
        [[ "$(count_log "${CYCLE_APPLIED}")" == "$1" ]] &&
        configuration_record_matches "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" applied
}

t18_cycle_review() {
    local phase="$1" clause="$2"
    wait_until 30 "cycle ${phase}: no production preview effect" \
        pending_has_line "$(matcher "$(persona_ref "${R_NAME}")" "${clause}")"
    check_pending_layout "cycle ${phase}" in_place=1
    [[ "$(count_in "${SLACK_STATE_DIR}/config.json.pending" 'INVALID:')" == 0 ]] \
        || fail "cycle ${phase}: refusal/restoration was treated as invalid configuration"
    configuration_application_preserved "${SLACK_STATE_DIR}/config.json" \
        "${CYCLE_DIR}/${phase}.before" "${SLACK_STATE_DIR}/config.json.last-applied" \
        || fail "cycle ${phase}: unconfirmed edit changed applied facts"
    cp -- "${SLACK_STATE_DIR}/config.json.pending" "${CYCLE_DIR}/${phase}.pending"
    t18_cycle_leaks
}

t18_cycle_confirm() {
    local phase="$1" count
    count="$(count_log "${CYCLE_APPLIED}")"
    mv -- "${SLACK_STATE_DIR}/config.json.pending" "${SLACK_STATE_DIR}/config.json.apply"
    wait_until 30 "cycle ${phase}: confirmation did not apply exactly once" t18_cycle_applied "$((count + 1))"
    wait_until 10 "cycle ${phase}: pending review was not cleared" test ! -e "${SLACK_STATE_DIR}/config.json.pending"
    echo "${TEST_NAME}: cycle ${phase}: ${CYCLE_APPLIED}"
}

t18_cycle_peer_kept() {
    [[ "$(t18_cycle_identity "${S_ID}")" == "$(cat "${CYCLE_DIR}/s.identity.json")" ]] \
        || fail 'cycle: peer AD/session/Conversation identity changed'
    [[ "$(t18_cycle_mcp "${S_WORK}")" == "$(cat "${CYCLE_DIR}/s.mcp.json")" ]] \
        || fail 'cycle: peer MCP connection changed'
    _scenario_complete_jsonl "${STUB_RECORD}" | jq -es --arg want_label "${S_LABEL}" --argjson mark "${CYCLE_SLACK_MARK}" '
      all(.[]; .seq <= $mark or .label != $want_label or
        (.event != "ws-open" and .event != "ws-close" and .event != "ws-refused"))' > /dev/null \
        || fail 'cycle: peer Slack connection changed'
}

t18_cycle_receipted() {
    local key="$1" original="$2" history="$3" output="$4" expected="$5"
    shared_queue_snapshot "${history}" "${key}" "${history}" || return 1
    shared_queue_receipts "${key}" "${original}" "${history}" \
        > "${output}" 2> "${output}.err" || return 1
    jq -e --argjson expected "${expected}" '
      .accepted == $expected and .complete == true and .progress == $expected and .incomplete == 0' "${output}" > /dev/null || return 1
    # Receipts read the live journal after the snapshot. Keep polling until
    # the judged history has every original's fixed record and delivered part.
    # Start from originals so a missing fixed record cannot pass vacuously.
    jq -es --slurpfile originals "${original}" '
      . as $rows |
      all($originals[] | select(.kind == "accepted" and .compact == null);
        .seq as $seq |
        [$rows[] | select(.kind == "fixed" and .seq == $seq)] as $fixed |
        ($fixed | length) == 1 and
        all($fixed[]; all(.parts | keys[];
          (. + 1) as $part | any($rows[]; .kind == "delivered" and .seq == $seq and .part == $part))))' \
        "${history}" > /dev/null
}

t18_cycle_fifo() {
    local transcript summary failed
    CYCLE_FIFO_CALL=$(( ${CYCLE_FIFO_CALL:-0} + 1 ))
    summary="${CYCLE_DIR}/r.fifo-${CYCLE_FIFO_CALL}.json"
    transcript="$(jq -r .jsonl_path "${CYCLE_DIR}/r.identity.json")"
    _scenario_scratch_file "${transcript}"
    cp -- "${transcript}" "${CYCLE_DIR}/r.transcript.jsonl"
    jq -s --slurpfile history "${CYCLE_DIR}/r.history.jsonl" --slurpfile identity "${CYCLE_DIR}/r.identity.json" '
      ([$history[] | select(.kind == "fixed")] | sort_by(.seq)) as $fixed |
      ($fixed | map(.parts[])) as $parts |
      [.[] | select(.type == "user")] as $takes |
      {c1_two_fixed: (($fixed | length) == 2),
       c2_one_part_each: (all($fixed[]; (.parts | length) == 1)),
       c3_takes_equal_parts: (($takes | map(.message.content)) == $parts),
       c4_takes_own_session: (all($takes[]; .sessionId == $identity[0].session_id)),
       c5_delivered_equal_fixed: (([$history[] | select(.kind == "delivered")] | map(.seq)) == ($fixed | map(.seq)))} as $clauses |
      {fixed_seqs: ($fixed | map(.seq)), fixed_parts: ($fixed | map(.parts | length)),
       takes: ($takes | length), parts: ($parts | length),
       take_equals_part: [range(0; $takes | length) | . as $i | $takes[$i].message.content == $parts[$i]],
       foreign_take_sessions: ([$takes[] | select(.sessionId != $identity[0].session_id)] | length),
       delivered_seqs: ([$history[] | select(.kind == "delivered")] | map(.seq)), clauses: $clauses}' \
        "${CYCLE_DIR}/r.transcript.jsonl" > "${summary}" 2> "${summary}.err" || {
            t18_cycle_keep_fifo_evidence
            fail 'cycle: receipts are out of FIFO order, foreign, missing or duplicated (summary_jq)'
        }
    if ! jq -e 'all(.clauses[]; . == true)' "${summary}" > /dev/null; then
        failed="$(jq -r '[.clauses | to_entries[] | select(.value != true) | .key] | join(",")' "${summary}")" \
            || failed=summary_jq
        t18_cycle_keep_fifo_evidence
        fail "cycle: receipts are out of FIFO order, foreign, missing or duplicated (${failed})"
    fi
}

t18_cycle_leaks() {
    local file
    t18_isolation_leaks
    for file in "${CYCLE_DIR}"/* "${SCENARIO_STUB_DIR}/stub-mcp-session.log"; do
        [[ ! -f "${file}" ]] || [[ "$(count_token_like "${file}")" == 0 ]] \
            || fail 'cycle: captured evidence contains token-like text'
    done
}

t18_cycle_diagnostics() {
    t18_cycle_keep_restore_trace
    t18_cycle_keep_fifo_evidence
    t18_cycle_leaks
    # Counts and validated receipt metadata only: never dump candidate/AD argv.
    echo "${TEST_NAME}: cycle diagnostics: target opens=$(slack_stub_record_count ws-open "label=${R_LABEL}") closes=$(slack_stub_record_count ws-close "label=${R_LABEL}")"
    local file
    for file in "${CYCLE_DIR}/r.receipts.json" "${CYCLE_DIR}/s.receipts.json"; do
        [[ ! -s "${file}" ]] || jq '{accepted,complete,progress,incomplete,first_incomplete}' "${file}"
    done
}

t18_cycle_keep_fifo_evidence() {
    require_ci_image t18_cycle_keep_fifo_evidence
    require_scenario_home t18_cycle_keep_fifo_evidence
    [[ -n "${CYCLE_DIR:-}" ]] || return 0
    local sessions
    sessions="$(_scenario_session_file "${R_WORK}" sessions)"
    [[ ! -f "${sessions}" ]] || cp -- "${sessions}" "${CYCLE_DIR}/r.sessions.jsonl"
    t18_cycle_leaks
    local output=/test-results/test-18-cycle-fifo file
    mkdir -p "${output}"
    for file in r.history.jsonl r.transcript.jsonl r.identity.json r.original.jsonl r.receipts.json r.mcp.json r.sessions.jsonl; do
        [[ ! -f "${CYCLE_DIR}/${file}" ]] || cp -- "${CYCLE_DIR}/${file}" "${output}/${file}"
    done
    for file in "${CYCLE_DIR}"/r.fifo-*.json "${CYCLE_DIR}"/r.fifo-*.json.err; do
        [[ ! -f "${file}" ]] || cp -- "${file}" "${output}/"
    done
    echo "${TEST_NAME}: cycle FIFO evidence retained in ${output}"
}

t18_cycle_keep_restore_trace() {
    require_ci_image t18_cycle_keep_restore_trace
    require_scenario_home t18_cycle_keep_restore_trace
    [[ -n "${CYCLE_RESTORE_MARK:-}" ]] || return 0
    ad_cscb_calls "${R_ID}" "${CYCLE_RESTORE_MARK}" "$(ad_shim_mark)" with-pid > "${CYCLE_DIR}/restore.calls"
    t18_cycle_leaks
    local output=/test-results/test-18-covered-restore file
    mkdir -p "${output}"
    for file in restore.calls r.restore-before.json r.restore-drain.json r.restore-after.json; do
        [[ ! -f "${CYCLE_DIR}/${file}" ]] || cp -- "${CYCLE_DIR}/${file}" "${output}/${file}"
    done
}

t18_cycle_section() {
    local restore_clause refuse_clause old_peer old_target from refused_from restore_from to calls
    local discovery_from ready_from setup_log_mark
    local first second text n code envelope ts peer_text spawn_count collision collision_before
    local started="${EPOCHREALTIME/,/.}"
    CYCLE_DIR="${SCENARIO_ROOT}/refusal-cycle"
    mkdir -p "${CYCLE_DIR}"
    on_failure t18_cycle_diagnostics
    t18_value restore_clause restoredAgentDeliveryClause busy_send
    t18_value refuse_clause REFUSED_AGENT_DELIVERY_KEPT_CLAUSE
    t18_value collision adErrorName ErrInstanceIdCollision
    t18_value CYCLE_APPLIED reloadAppliedLogLine 0 0 0 1 0 0 "${SLACK_STATE_DIR}/config.json"

    # Keep Section 3's complete startup-through-shutdown proof unchanged.
    # Reuse its HOME, AD store, Slack stub, roots and config; no new harness.
    old_peer="$(t18_cycle_mcp "${S_WORK}")"
    start_server --live
    wait_until "${START_WAIT_S}" 'cycle: peer did not reconnect after the startup proof' \
        t18_cycle_new_mcp "${S_WORK}" "$(jq -r .session_id <<< "${old_peer}")"
    wait_membership_complete "${S_NAME}"
    cp -- "${SLACK_STATE_DIR}/config.json.last-applied" "${CYCLE_DIR}/setup.before"
    jq '.personas[0].agent_delivery="busy_send"' "${SLACK_STATE_DIR}/config.json" | write_config
    t18_cycle_review setup "${restore_clause}"
    discovery_from="$(ad_shim_mark)"
    old_target="$(t18_cycle_mcp "${R_WORK}" | jq -r .session_id)" || old_target=''
    setup_log_mark="$(last_log_line "$(matcher '')")"
    [[ "${setup_log_mark}" =~ ^[1-9][0-9]*$ ]] || fail 'cycle: setup log boundary is missing or invalid'
    t18_cycle_confirm setup
    wait_until "${START_WAIT_S}" 'cycle: initially refused target never gained MCP service' t18_cycle_new_mcp "${R_WORK}" "${old_target}"
    wait_until "${START_WAIT_S}" 'cycle: target MCP session was not admitted after setup' \
        t18_cycle_admitted_mcp "${old_target}" "${setup_log_mark}"
    wait_until "${ROW_WAIT_S}" 'cycle: target did not report waiting' t18_row_is "${R_ID}" waiting
    wait_membership_complete "${R_NAME}"
    ready_from="$(ad_shim_mark)"
    t18_cycle_identity "${R_ID}" > "${CYCLE_DIR}/r.identity.json"
    t18_cycle_identity "${S_ID}" > "${CYCLE_DIR}/s.identity.json"
    t18_cycle_mcp "${S_WORK}" > "${CYCLE_DIR}/s.mcp.json"
    slack_stub_records ws-open "label=${R_LABEL}" | jq -s 'last' > "${CYCLE_DIR}/r.socket.json"
    slack_stub_records ws-open "label=${S_LABEL}" | jq -s 'last' > "${CYCLE_DIR}/s.socket.json"
    CYCLE_R_MCP="$(jq -r .session_id "${CYCLE_DIR}/r.mcp.json")"
    CYCLE_SLACK_MARK="$(_scenario_complete_jsonl "${STUB_RECORD}" | jq -s 'map(.seq) | max')"
    [[ "$(slack_stub_record_count ws-open "label=${R_LABEL}")" == 1 ]] || fail 'cycle: target setup did not open one socket'
    [[ "$(slack_stub_record_count ws-close "label=${R_LABEL}")" == 0 ]] || fail 'cycle: target socket already closed'
    [[ "$(t18_cycle_mcp_status)" == 200 ]] || fail 'cycle: admitted baseline MCP session was not serving before preview'

    cp -- "${SLACK_STATE_DIR}/config.json.last-applied" "${CYCLE_DIR}/refuse.before"
    jq 'del(.personas[0].agent_delivery)' "${SLACK_STATE_DIR}/config.json" | write_config
    t18_cycle_review refuse "${refuse_clause}"
    [[ "$(t18_cycle_mcp "${R_WORK}")" == "$(cat "${CYCLE_DIR}/r.mcp.json")" ]] || fail 'cycle: unconfirmed refusal replaced MCP'
    [[ "$(t18_cycle_mcp_status)" == 200 ]] || fail 'cycle: captured MCP session was not serving before confirmation'
    [[ "$(slack_stub_record_count ws-close "label=${R_LABEL}")" == 0 ]] || fail 'cycle: unconfirmed refusal closed Slack'
    t18_cycle_peer_kept
    wait_until 30 'cycle: target permission discovery did not settle' \
        t18_cycle_discovery_settled "${discovery_from}" "${ready_from}"
    from="$(ad_shim_mark)"
    t18_cycle_confirm refuse
    wait_until 20 'cycle: refused Slack socket did not close' t18_cycle_slack_closed
    wait_until 20 'cycle: refused MCP session still accepts service' t18_cycle_mcp_released
    refused_from="$(ad_shim_mark)"
    # The target has no queued work and health checks are off. The barrier above
    # observed a completed idle discovery tick; permission-poller skips the
    # unchanged waiting row after its first read, and delivery-engine's
    # empty-queue path makes no calls. Require silence from the gesture through
    # both releases, so even a read caused by refusal cleanup fails this audit.
    calls="$(ad_cscb_calls "${R_ID}" "${from}" "${refused_from}" with-pid)"
    printf '%s' "${calls}" > "${CYCLE_DIR}/refuse-transition.calls"
    [[ -z "${calls}" ]] || fail 'cycle: refusal transition made CSCB-origin target AD calls'
    [[ "$(t18_cycle_identity "${R_ID}")" == "$(cat "${CYCLE_DIR}/r.identity.json")" ]] || fail 'cycle: refusal changed the running Conversation'

    # A fresh peer event must be ACKed and receipted during the refused window.
    ts="$(scenario_ts)"; peer_text="$(scenario_text refused-cycle-peer)"
    envelope="$(slack_push_message "${S_LABEL}" "${S_CHANNEL}" "${peer_text}" "${ts}")"
    slack_wait_one_ack "${envelope}"
    shared_queue_snapshot "${CYCLE_DIR}/s.original.jsonl" "${S_KEY}" "${ISOLATION_SNAPSHOT}"
    jq -es --arg ts "${ts}" --arg text "${peer_text}" '
      [.[] | select(.kind == "accepted" and .compact == null and .ts == $ts and .text == $text)] | length == 1' \
        "${CYCLE_DIR}/s.original.jsonl" > /dev/null || fail 'cycle: peer event not durably accepted'
    cp -- "${CYCLE_DIR}/s.original.jsonl" "${CYCLE_DIR}/s.history.jsonl"
    wait_until 60 'cycle: peer event lacks an independent receipt during refusal' \
        t18_cycle_receipted "${S_KEY}" "${CYCLE_DIR}/s.original.jsonl" "${CYCLE_DIR}/s.history.jsonl" "${CYCLE_DIR}/s.receipts.json" 2
    t18_cycle_peer_kept

    # Two sequential existing /interject acceptances, distinct durable text.
    # Their HTTP responses alone are not delivery proof.
    first="$(scenario_text refused-cycle-first)"; second="$(scenario_text refused-cycle-second)"
    n=0
    for text in "${first}" "${second}"; do
        n=$((n + 1))
        code="$(curl -sS --max-time 10 -o "${CYCLE_DIR}/inject-${n}.json" -w '%{http_code}' \
            -H 'Content-Type: application/json' --data "$(jq -cn --arg persona "${R_NAME}" --arg message "${text}" '{persona:$persona,message:$message}')" \
            "http://127.0.0.1:${SCENARIO_PORT}/interject")"
        [[ "${code}" == 200 ]] && jq -e '.ok == true' "${CYCLE_DIR}/inject-${n}.json" > /dev/null \
            || fail "cycle: refused-time injection ${n} was not accepted"
    done
    shared_queue_snapshot "${CYCLE_DIR}/r.original.jsonl" "${R_KEY}"
    cp -- "${SLACK_STATE_DIR}/queue/${R_KEY}.jsonl" "${CYCLE_DIR}/r.refused-journal.jsonl"
    jq -es --arg first "${first}" --arg second "${second}" '
      ([.[] | select(.kind == "accepted" and .compact == null)] | sort_by(.seq)) as $a |
      ($a | length) == 2 and ($a | map(.text)) == [$first,$second] and
      all($a[]; .source == "interject") and $a[0].seq < $a[1].seq and
      all(.[]; .kind == "accepted")' "${CYCLE_DIR}/r.original.jsonl" > /dev/null \
        || fail 'cycle: refused queue lost FIFO acceptance or prepared/delivered early'
    cp -- "${CYCLE_DIR}/r.original.jsonl" "${CYCLE_DIR}/r.history.jsonl"
    cp -- "${SLACK_STATE_DIR}/config.json.last-applied" "${CYCLE_DIR}/restore.before"
    jq '.personas[0].agent_delivery="busy_send"' "${SLACK_STATE_DIR}/config.json" | write_config
    t18_cycle_review restore "${restore_clause}"
    cmp -s "${CYCLE_DIR}/r.refused-journal.jsonl" "${SLACK_STATE_DIR}/queue/${R_KEY}.jsonl" \
        || fail 'cycle: refused journal changed before restoration confirmation'
    t18_cycle_mcp_released || fail 'cycle: unconfirmed restoration enabled old MCP service'
    restore_from="$(ad_shim_mark)"
    CYCLE_RESTORE_MARK="${restore_from}"
    calls="$(ad_cscb_calls "${R_ID}" "${refused_from}" "${restore_from}" with-pid)"
    printf '%s' "${calls}" > "${CYCLE_DIR}/refused.calls"
    [[ -z "${calls}" ]] || fail 'cycle: fully refused target made CSCB-origin AD calls'
    [[ "$(slack_stub_record_count ws-open "label=${R_LABEL}")" == 1 ]] || fail 'cycle: refused target reopened Slack'
    [[ "$(t18_cycle_mcp "${R_WORK}")" == "$(cat "${CYCLE_DIR}/r.mcp.json")" ]] || fail 'cycle: refused target reconnected MCP'
    echo "${TEST_NAME}: cycle refused: shim=${from}:${refused_from}:${restore_from}; transition-calls=0 confirmed-calls=0 old-MCP=404 peer-receipts=2 queued=2"

    collision_before="$(count_log "$(matcher '[slack] spawnForPersona: ' "${collision}" "$(persona_ref "${R_NAME}")")")"
    covered_lifecycle_snapshot "${R_ID}" "${CYCLE_DIR}/r.restore-before.json" "${SERVER_PID}" \
        || fail 'cycle: restoration lacks verified covered predecessor'
    jq '.fixture_fifo_drain=true' "${CYCLE_DIR}/r.restore-before.json" > "${CYCLE_DIR}/r.restore-drain.json"
    t18_cycle_confirm restore
    # From here: observation only. No injection, target Slack event, manual
    # reconnect, queue wake, receipt control or server restart can cause drain.
    wait_until "${START_WAIT_S}" 'cycle: restoration did not reconnect MCP' t18_cycle_new_mcp "${R_WORK}" "${CYCLE_R_MCP}"
    t18_cycle_mcp "${R_WORK}" > "${CYCLE_DIR}/r.restored-mcp.json"
    wait_until 60 'cycle: retained target queue did not drain after confirmation alone' \
        t18_cycle_receipted "${R_KEY}" "${CYCLE_DIR}/r.original.jsonl" "${CYCLE_DIR}/r.history.jsonl" "${CYCLE_DIR}/r.receipts.json" 2
    [[ "$(t18_cycle_identity "${R_ID}")" == "$(cat "${CYCLE_DIR}/r.identity.json")" ]] || fail 'cycle: restoration changed AD/session/Conversation identity'
    t18_cycle_peer_kept
    [[ "$(slack_stub_record_count ws-open "label=${R_LABEL}")" == 2 && "$(slack_stub_record_count ws-close "label=${R_LABEL}")" == 1 ]] \
        || fail 'cycle: target Slack did not close once and return once'
    to="$(ad_shim_mark)"
    calls="$(ad_cscb_calls "${R_ID}" "${restore_from}" "${to}" with-pid)"
    printf '%s\n' "${calls}" > "${CYCLE_DIR}/restore.calls"
    spawn_count="$(awk -F '\t' '$4 == "spawn" { n++ } END { print n+0 }' <<< "${calls}")"
    [[ "${spawn_count}" == 1 ]] || fail 'cycle: restoration did not use exactly one plain collision probe'
    [[ "$(count_log "$(matcher '[slack] spawnForPersona: ' "${collision}" "$(persona_ref "${R_NAME}")")")" == "$((collision_before + 1))" ]] \
        || fail 'cycle: ordinary spawn did not report its instance collision'
    wait_until "${ROW_WAIT_S}" 'cycle: restored covered row did not return waiting' t18_row_is "${R_ID}" waiting
    covered_lifecycle_snapshot "${R_ID}" "${CYCLE_DIR}/r.restore-after.json" "${SERVER_PID}" \
        || fail 'cycle: restoration lacks verified covered replacement'
    covered_lifecycle_assert "${R_KEY}" "${CYCLE_DIR}/r.restore-drain.json" "${CYCLE_DIR}/r.restore-after.json"

    # The receipt adapter above validates production ownership/matching. The
    # stub's actual transcript adds the independent FIFO/no-extra-input oracle.
    t18_cycle_fifo
    jq -n --argjson refusal "${from}" --argjson refused "${refused_from}" --argjson restore "${restore_from}" \
        --argjson end_cursor "${to}" --argjson slack "${CYCLE_SLACK_MARK}" --argjson server "${SERVER_PID}" \
        --argjson discovery "${discovery_from}" --argjson ready "${ready_from}" \
        '{refusal: $refusal, refused: $refused, restore: $restore, "end": $end_cursor,
          slack: $slack, server: $server, discovery: $discovery, ready: $ready}' > "${CYCLE_DIR}/cursors.json"
    [[ "$(slack_ack_count "${envelope}")" == 1 ]] || fail 'cycle: duplicate peer ACK'
    t18_cycle_leaks
    t18_cycle_keep_restore_trace
    echo "${TEST_NAME}: cycle restored: shim=${restore_from}:${to}; plain-spawn=1 new-worker=1 conditional-pause=1 busy_send-resume=1; same-Conversation; FIFO-receipts=2 extra-input=0; elapsed=$(t18_diff "${EPOCHREALTIME/,/.}" "${started}")s"
    stop_server
    shared_queue_snapshot "${CYCLE_DIR}/r.history.jsonl" "${R_KEY}" "${CYCLE_DIR}/r.history.jsonl"
    t18_cycle_fifo
    t18_cycle_leaks
}


# A covered counterpart to the reconnect qualification, without replacing any
# Typed refusal/Enter oracle or the separate refused/restored covered cycle.
t18_wedge_keep_trace() {
    require_ci_image t18_wedge_keep_trace
    require_scenario_home t18_wedge_keep_trace
    [[ -n "${T18_WEDGE_DIR:-}" ]] || return 0
    local file files=() output=/test-results/test-18-covered-wedge
    for file in "${SCENARIO_ROOT}/covered-wedge-before.json" "${SCENARIO_ROOT}/covered-wedge-after.json" \
        "${SCENARIO_AD_SHIM_LOG}" "${SCENARIO_BIN}/stub-claude-launches.jsonl" "${SLACK_STATE_DIR}/server.log" \
        "${T18_WEDGE_DIR}/proof.out" "${T18_WEDGE_DIR}/proof.err"; do
        [[ ! -f "${file}" ]] || files+=("${file}")
    done
    [[ "$(count_token_like "${files[@]}")" == 0 ]] || fail 'covered wedge retained trace failed leak check'
    mkdir -p "${output}"
    for file in "${files[@]}"; do cp -- "${file}" "${output}/$(basename "${file}")"; done
}

t18_covered_wedge_section() {
    local T18_DELIVERY=busy_send
    local before="${SCENARIO_ROOT}/covered-wedge-before.json" after="${SCENARIO_ROOT}/covered-wedge-after.json" head
    T18_WEDGE_DIR="${SCENARIO_ROOT}/covered-wedge-evidence"
    mkdir -p "${T18_WEDGE_DIR}"
    on_before_cleanup t18_wedge_keep_trace
    # The earlier legs already stopped their server and retain their workers.
    # Give this leg a fresh identity/work/config, reusing only A's Slack token.
    local A_NAME="${SCENARIO_TAG}coveredwedge" A_KEY A_ID
    local A_WORK A_CFG="${CFG_ROOT}/${SCENARIO_TAG}coveredwedge_cfg"
    A_KEY="$(persona_key "${A_NAME}")"
    t18_value A_ID personaInstanceId "${A_KEY}"
    A_WORK="$(make_workdir "${SCENARIO_TAG}coveredwedge_work")"
    mkdir -p "${A_CFG}"
    stub_mode "${A_WORK}" "${STUB_MODE_AT_ONCE}"
    tmux_shim_mode log
    new_state_dir covered-wedge
    t18_write_config A
    start_server --live
    wait_for_log "$(completion_match 1)" "${START_WAIT_S}" 'covered wedge setup never completed'
    wait_for_log "$(session_connected_match "${A_NAME}")" "${ROW_WAIT_S}" 'covered wedge setup has no MCP connection'
    wait_until "${ROW_WAIT_S}" 'covered wedge setup did not report waiting/covered' \
        covered_lifecycle_snapshot "${A_ID}" "${before}" "${SERVER_PID}"
    stop_server
    covered_lifecycle_snapshot "${A_ID}" "${before}" "${SERVER_PID}" || fail 'covered wedge baseline failed'
    jq '. + {fixture_wedged:true}' "${before}" | write_file "${before}"
    t18_mark
    tmux_shim_mode wedge
    start_server --live
    t18_value head tmuxUnresponsiveStartedLine.head "${A_KEY}"
    wait_until "${REFUSAL_WAIT_S}" 'covered wedge never exercised its tmux refusal' t18_log_after_at_least "${head}" 1
    [[ "$(flock -s "${SCENARIO_BIN}/stub-claude-launches.jsonl" jq -s --arg id "${A_ID}" '[.[]|select(.instance_id==$id)]|length' "${SCENARIO_BIN}/stub-claude-launches.jsonl")" \
        == "$(jq -r .fixture_worker_launch_count "${before}")" ]] || fail 'covered wedge launched a replacement before unwedge'
    jq '. + {fixture_unwedged_at_ms:(now*1000)}' "${before}" | write_file "${before}"
    tmux_shim_mode log
    wait_for_count "$(session_connected_match "${A_NAME}")" 2 "$(( RETRY_CEILING_S + RECOVERY_SLACK_S ))" 'covered wedge never reconnected after unwedge'
    wait_until "${ROW_WAIT_S}" 'covered wedge never returned waiting/covered' \
        covered_lifecycle_snapshot "${A_ID}" "${after}" "${SERVER_PID}"
    covered_lifecycle_assert "${A_KEY}" "${before}" "${after}" > "${T18_WEDGE_DIR}/proof.out" 2> "${T18_WEDGE_DIR}/proof.err" \
        || { t18_wedge_keep_trace; fail 'covered wedge native lifecycle proof failed'; }
    t18_wedge_keep_trace
    cat "${T18_WEDGE_DIR}/proof.out"
    echo "${TEST_NAME}: covered wedge: native refusal then conditional pause/resume, same Conversation, no keys"
    stop_server --stop-bots
}

t18_setup
t18_sweep_section
t18_condition_section
stop_server
t18_isolation_section
t18_cycle_section
t18_covered_wedge_section

# The closing assertions.
assert_paired_boot_templates
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete

echo "${TEST_NAME}: PASS"
