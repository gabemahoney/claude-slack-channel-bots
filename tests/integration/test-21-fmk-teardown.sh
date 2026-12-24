#!/usr/bin/env bash
# AD outcome and lifecycle regression checks; no startup TUI interpretation.
set -euo pipefail

TEST_NAME="test-21-fmk-teardown"
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

# ---------------------------------------------------------------------------
# Values from the installed package (fixtures/fmk-texts.ts)
# ---------------------------------------------------------------------------

T21_PRINTER="${SCENARIO_FIXTURES}/fmk-texts.ts"

# t21_value <var> <entry> [<arg>...]: set <var> to the printer's value; fail
# naming the entry when the printer fails.
t21_value() {
    local -n t21_value_out="$1"
    shift
    t21_value_out="$(bun "${T21_PRINTER}" "$@")" || fail "the value printer failed for $*"
}

# t21_whole <var> <entry> [<arg>...]: as t21_value, for a whole number.
t21_whole() {
    t21_value "$@"
    local -n t21_whole_out="$1"
    [[ "${t21_whole_out}" =~ ^[1-9][0-9]*$ ]] || fail "setup: $2 '${t21_whole_out}' is not a whole number"
}

t21_whole KILL_TRIES KILL_RETRY_TRIES
t21_whole GRACE_MS adGraceMs.default
t21_whole RETRY_CEILING_S UNAVAILABLE_RETRY_CEILING_S
t21_value CLASS_CONFLICT adErrorClass AD_ERROR_CLASS_CONFLICT
t21_value CLASS_UNAVAILABLE adErrorClass AD_ERROR_CLASS_UNAVAILABLE
t21_value PANE_NOT_FOUND CONFLICT_PANE_NOT_FOUND_PHRASE
t21_value NOT_PAUSABLE adErrorName ErrSpawnNotPausable
t21_value CAPTURE_FAILED adErrorName ErrTmuxCaptureFailed
t21_value KILL_FAILED_LABEL PERSONA_KILL_FAILED_LABEL
t21_value NOT_RESTARTED_LABEL CLEAN_RESTART_NOT_RESTARTED_LABEL
t21_value SVC_LABEL SERVICE_LABEL
t21_value LAST_APPLIED_SUFFIX LAST_APPLIED_FILE_SUFFIX
t21_value SERVER_FLAG CLEAN_RESTART_SERVER_FLAG
t21_value USAGE_LINE CLEAN_RESTART_USAGE
t21_value NAMED_BOTS_LINE CLEAN_RESTART_NAMED_BOTS_LINE
t21_whole CLEAN_EXIT_DELAY_S CLEAN_EXIT_RELAUNCH_DELAY

# The teardown's escalation line (src/cli.ts teardownPersona, which has no
# exported builder): `[slack] teardownBots: pause failed for persona <ref> —
# escalating to kill: <description>`; its fixed fragments around the ref.
ESCALATION_HEAD='[slack] teardownBots: pause failed for persona '
ESCALATION_MID=' — escalating to kill: '

# ---------------------------------------------------------------------------
# Bounds (seconds)
# ---------------------------------------------------------------------------

# A live start's start pass completing.
START_WAIT_S=120
# A launched persona's row reporting in (`waiting`), or reading `pending`
# with a launch start.
ROW_WAIT_S=120
# The Slack stub writing its ready file.
STUB_WAIT_S=30
# A stopped server's process exiting after its command returned.
SERVER_GONE_S=15
# D's recovery after the restart (see "Waits" in the header).
D_RECOVER_WAIT_S=$(( GRACE_MS / 1000 + RETRY_CEILING_S + ROW_WAIT_S ))
(( D_RECOVER_WAIT_S >= 300 )) || D_RECOVER_WAIT_S=300
# The server registering a reported-in stub's MCP session.
CONNECT_WAIT_S=30
# The clean-exit relaunch's launch record after the row read `ended`: the
# check's delay, then the restart work's liveness read and its launch call.
NAMED_RELAUNCH_BOUND_S=$(( CLEAN_EXIT_DELAY_S + 30 ))
# The named-restart leg's session_restart_delay: a minute past that bound, so
# the server's ordinary restart, this delay after the bot's session closed,
# cannot land inside it: the row's `ended` and the session's close both come
# of the bot's exit, so an ordinary restart's launch record would come about
# this delay after `ended`.
NAMED_RESTART_DELAY_S=$(( NAMED_RELAUNCH_BOUND_S + 60 ))
# `clean_restart <bot>`'s wait for each stopped bot's relaunch under that
# delay. It covers the ordinary restart too, so the CLI's exit 0 shows only
# that R was relaunched; the bound above and the server's clean-exit line
# show it was the clean-exit relaunch.
t21_whole NAMED_WAIT_MS cleanRestartRelaunchWaitMs "${NAMED_RESTART_DELAY_S}"
NAMED_WAIT_S=$(( (NAMED_WAIT_MS + 999) / 1000 ))
(( NAMED_RELAUNCH_BOUND_S < NAMED_WAIT_S )) \
    || fail "setup: the clean-exit relaunch bound ${NAMED_RELAUNCH_BOUND_S}s (CLEAN_EXIT_RELAUNCH_DELAY ${CLEAN_EXIT_DELAY_S}s + 30s) is not inside clean_restart's relaunch wait ${NAMED_WAIT_S}s"

# ---------------------------------------------------------------------------
# Personas: each with its own key, credentials, channel and directories
# ---------------------------------------------------------------------------

CREDS_DIR="${SCENARIO_ROOT}/credentials"
CFG_ROOT="${SCENARIO_ROOT}/claude-config"
mkdir -m 700 "${CREDS_DIR}"
mkdir -p "${CFG_ROOT}"

t21_persona() {
    local p="$1" short="$2" channel="$3" key value work
    printf -v "${p}_NAME" '%s' "${SCENARIO_TAG}${short}"
    printf -v "${p}_LABEL" '%s' "${SCENARIO_TAG}${short}1"
    printf -v "${p}_CHANNEL" '%s' "${channel}"
    work="$(make_workdir "${SCENARIO_TAG}${short}_work")"
    stub_mode "${work}" "${STUB_MODE_AT_ONCE}"
    printf -v "${p}_WORK" '%s' "${work}"
    printf -v "${p}_CFG" '%s' "${CFG_ROOT}/${SCENARIO_TAG}${short}_cfg"
    mkdir -p "${CFG_ROOT}/${SCENARIO_TAG}${short}_cfg"
    key="$(persona_key "${SCENARIO_TAG}${short}")"
    printf -v "${p}_KEY" '%s' "${key}"
    t21_value value personaInstanceId "${key}"
    printf -v "${p}_ID" '%s' "${value}"
    t21_value value personaTmuxSessionName "${key}"
    printf -v "${p}_SESSION" '%s' "${value}"
    stub_mode "${work}" "${STUB_MODE_AT_ONCE}"
    printf '{"bot_token": "%s", "app_token": "%s"}\n' \
        "$(fake_token bot "${SCENARIO_TAG}${short}1")" "$(fake_token app "${SCENARIO_TAG}${short}1")" \
        | write_file "${CREDS_DIR}/${SCENARIO_TAG}${short}1.json" 600
}

t21_persona A conflicta C0T21PRA1
t21_persona B passesb C0T21PRB1
t21_persona C killc C0T21KLC1
t21_persona E kille C0T21KLE1
t21_persona F fallbackf C0T21FBF1
t21_persona G fallbackg C0T21FBG1
t21_persona D pendingd C0T21PND1
t21_persona R restartr C0T21RSR1
t21_persona K keptk C0T21KPK1
ALL_PERSONAS=(A B C E F G D R K)

# t21_persona_json <prefix>: one persona entry: its credentials file, working
# directory, claude_config_dir and one channel, which also takes its
# permission prompts (its destination).
t21_persona_json() {
    local n="$1_NAME" l="$1_LABEL" w="$1_WORK" c="$1_CFG" ch="$1_CHANNEL"
    printf '{"name": "%s", "agent": "claude", "agent_delivery": "typed", "credentials_file": "%s", "working_directory": "%s", "claude_config_dir": "%s", "channels": [{"id": "%s", "delivery": "all"}], "permission_prompts": "%s"}' \
        "${!n}" "${CREDS_DIR}/${!l}.json" "${!w}" "${!c}" "${!ch}" "${!ch}"
}

T21_RECORD_ASIDE=0
# The `session_restart_delay` the next config.json sets; 0 but in the
# named-restart leg, whose relaunch it allows.
T21_RESTART_DELAY_S=0

# t21_config_for_next_start <prefix>...: the operator's edit while the server
# is stopped: config.json holds these personas (`health_check_interval` 0,
# `session_restart_delay` T21_RESTART_DELAY_S), and the last-applied record is
# moved aside, so the next start applies config.json as it stands.
t21_config_for_next_start() {
    local joined="" p record
    for p in "$@"; do
        joined+="${joined:+, }$(t21_persona_json "${p}")"
    done
    write_config << EOF
{
  "personas": [${joined}],
  "bind": "127.0.0.1",
  "port": ${SCENARIO_PORT},
  "health_check_interval": 0,
  "session_restart_delay": ${T21_RESTART_DELAY_S},
  "exit_timeout": 5
}
EOF
    record="${SLACK_STATE_DIR}/config.json${LAST_APPLIED_SUFFIX}"
    if [[ -e "${record}" ]]; then
        T21_RECORD_ASIDE=$(( T21_RECORD_ASIDE + 1 ))
        mv -- "${record}" "${record}.aside-${T21_RECORD_ASIDE}" || fail "could not move ${record} aside"
    fi
}

# ---------------------------------------------------------------------------
# The Slack stub (one for the script)
# ---------------------------------------------------------------------------

STUB_DIR="${SCENARIO_ROOT}/slack-stub"
STUB_RECORD="${STUB_DIR}/record.jsonl"
mkdir "${STUB_DIR}"
t21_labels=()
for t21_p in "${ALL_PERSONAS[@]}"; do
    t21_label_var="${t21_p}_LABEL"
    t21_labels+=("${!t21_label_var}")
done
python3 - "${t21_labels[@]}" << 'EOF' | write_file "${STUB_DIR}/control.json"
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
# Reading the rows, the logs, the record, the trail and the times
# ---------------------------------------------------------------------------

# t21_row_state <id>: print the passive store state from 0.18.0, otherwise
# a harness `status`; nothing when absent or the legacy read fails.
t21_row_state() {
    if ad_release_at_least 0.18.0; then
        ad_store_peek "$1" | jq -r '.state // empty'
        return 0
    fi
    ad_capture status --instance-id "$1"
    [[ "${AD_RC}" == 0 ]] || return 0
    jq -r '.state // empty' "${AD_OUT}" 2> /dev/null || true
}

t21_row_is() {
    [[ "$(t21_row_state "$1")" == "$2" ]]
}

# True when the row reads `pending` with a launch start.
t21_row_pending_launched() {
    if ad_release_at_least 0.18.0; then
        AD_OUT="${SCENARIO_ROOT}/t21-pending-row.json"
        ad_store_peek "$1" > "${AD_OUT}" || exit 1
        jq -e '.state == "pending" and (.launch_started_at // "" | length > 0)' "${AD_OUT}" > /dev/null
        return
    fi
    ad_capture status --instance-id "$1"
    [[ "${AD_RC}" == 0 ]] || return 1
    jq -e '.state == "pending" and (.launch_started_at // "" | length > 0)' "${AD_OUT}" > /dev/null 2>&1
}

# t21_row_get <id> <step>: a harness `get` of the row (AD_OUT holds it); fail
# when it fails.
t21_row_get() {
    ad_capture_retry get --instance-id "$1"
    [[ "${AD_RC}" == 0 ]] || fail "$2: harness get of $1 exited ${AD_RC}: $(tr '\n' ' ' < "${AD_ERR}")"
}

# t21_row_snapshot <id> <step>: print, keys sorted on one line, the fields of
# the row's `get` that only a launch, pause, kill or resume moves: its state
# and when the raw state last changed, its end and launch starts, its session
# id and earlier sessions, and its tmux session, agent and arguments. Fields
# agent-director refreshes on an idle row (last_seen_at, context, liveness_*,
# family_state, transcript_status) are left out, so two reads seconds or
# minutes apart match unless the row's life changed. From 0.18.0 a `get`
# checks the row it reads and can change it itself, so the snapshot is the
# same fields of the store row (`ad_store_peek`) instead, with its launch
# token for its earlier sessions.
t21_row_snapshot() {
    local row
    if ad_release_at_least 0.18.0; then
        row="$(ad_store_peek "$1")" || exit 1
        [[ -n "${row}" ]] || fail "$2: the store has no row $1"
        jq -cS '{instance_id, state, state_changed_at, started_at, ended_at, launch_started_at, launch_token,
            session_id, tmux_session_name, tmux_socket, agent, agent_args, cwd}' <<< "${row}"
        return 0
    fi
    t21_row_get "$1" "$2"
    jq -cS '{instance_id, state, state_changed_at, started_at, ended_at, launch_started_at,
        session_id, prior_session_ids: [.prior_sessions[]?.session_id],
        tmux_session_name, tmux_socket, agent, agent_args, cwd}' "${AD_OUT}"
}

# t21_lines <file>: how many lines <file> has (0 when missing).
t21_lines() {
    if [[ -f "$1" ]]; then
        wc -l < "$1" | tr -d ' '
    else
        echo 0
    fi
}

# t21_after <file> <line>: <file>'s lines after line <line>.
t21_after() {
    [[ -f "$1" ]] || return 0
    tail -n "+$(( $2 + 1 ))" "$1"
}

# t21_count_after <file> <line> <matcher>: lines after <line> that match.
t21_count_after() {
    local tmp="${SCENARIO_ROOT}/count-after.tmp"
    t21_after "$1" "$2" > "${tmp}"
    count_in "${tmp}" "$3"
}

# t21_count_exact <file> <line>: lines of <file> that are exactly <line>.
t21_count_exact() {
    local n
    n="$(grep -cxF -- "$2" "$1" 2> /dev/null)" || true
    printf '%s\n' "${n:-0}"
}

# t21_mark: the leg's mark: the time, and the lines server.log,
# startup-errors.log and clean_restart.log hold.
t21_mark() {
    MARK_TIME="${EPOCHREALTIME/,/.}"
    MARK_LOG="$(t21_lines "${SLACK_STATE_DIR}/server.log")"
    MARK_ERRORS="$(t21_lines "${SLACK_STATE_DIR}/startup-errors.log")"
    MARK_CLEAN="$(t21_lines "${SLACK_STATE_DIR}/clean_restart.log")"
}

# t21_cscb_calls_since <time> <verb> [<fragment>...]: CSCB's agent-director
# calls of <verb> holding every fragment, made at or after <time>.
t21_cscb_calls_since() {
    local since="$1" out
    shift
    out="$(cscb_ad_calls "$@")" || exit 1
    [[ -n "${out}" ]] || return 0
    awk -F'\t' -v t="${since}" '$2 + 0 >= t + 0' <<< "${out}"
}

# t21_cscb_count_since <time> <verb> [<fragment>...]
t21_cscb_count_since() {
    local out
    out="$(t21_cscb_calls_since "$@")" || exit 1
    if [[ -z "${out}" ]]; then
        echo 0
    else
        wc -l <<< "${out}" | tr -d ' '
    fi
}

# t21_run_count <run-pid> <time> <verb> [<fragment>...]: the calls of
# `t21_cscb_calls_since` whose parent is the CLI run <run-pid> (CLI-parented).
t21_run_count() {
    local pid="$1" out
    shift
    out="$(t21_cscb_calls_since "$@")" || exit 1
    [[ -n "${out}" ]] || { echo 0; return 0; }
    awk -F'\t' -v p="${pid}" '$4 == p' <<< "${out}" | wc -l | tr -d ' '
}

# t21_note_calls <time> <id> <step>: log how many CSCB calls of each verb
# named <id> at or after <time>.
t21_note_calls() {
    local out summary
    out="$(t21_cscb_calls_since "$1" "" "$2")" || exit 1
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
    echo "${TEST_NAME}: NOTE: ${3}: CSCB calls naming $2 after the mark: ${summary:-none}"
}

# t21_harness_find_missing: how many `find-missing` calls in the
# agent-director shim's whole log came from no CSCB process (the harness's).
t21_harness_find_missing() {
    local all cscb file
    file="$(_scenario_ad_window t21_harness_find_missing 0 -)" || exit 1
    all="$(awk -F'\t' '$1 == "call" && $6 ~ /(^| )find-missing( |$)/' "${file}" | wc -l | tr -d ' ')"
    cscb="$(SCENARIO_AD_SHIM_LOG="${file}" cscb_ad_count find-missing)" || exit 1
    echo $(( all - cscb ))
}

# t21_cli <out-file> <cli-arg>...: a CLI command of the package under test,
# run as a CSCB process from the scenario's own shell (`cscb_run`, the tmux
# shim first on its PATH), with no Slack token, no CSCB_PERSONA and
# SLACK_DRY_RUN unset (so a server it starts is live); its standard output
# and error in <out-file>. Sets T21_RC to its status and T21_RUN_PID to its
# PID (the run's record entry), the parent of every call it makes.
t21_cli() {
    local out="$1" rc=0
    shift
    cscb_run env -u SLACK_BOT_TOKEN -u SLACK_APP_TOKEN -u CSCB_PERSONA -u SLACK_DRY_RUN \
        "${SCENARIO_CLI}" "$@" < /dev/null > "${out}" 2>&1 || rc=$?
    T21_RC="${rc}"
    T21_RUN_PID="$(awk -F'\t' '$1 == "proc" && $2 == "run" { p = $3 } END { print p }' "${SCENARIO_CSCB_RECORD}")"
    [[ "${T21_RUN_PID}" =~ ^[0-9]+$ ]] || fail "the CSCB process record holds no run entry for $*"
    echo "${TEST_NAME}: ${*} exited ${T21_RC} (run PID ${T21_RUN_PID})"
}

# t21_show <file> <what>: print <file> indented on stderr, for a failing step.
t21_show() {
    echo "  | ${2}:" >&2
    sed 's/^/  | /' "$1" >&2 || true
}

# t21_servers_since <time>: how many bot servers the CSCB process record
# holds that started at or after <time>.
t21_servers_since() {
    t21_note_record
    awk -F'\t' -v t="$1" '$1 == "proc" && $2 == "server" && $5 + 0 >= t + 0' "${SCENARIO_CSCB_RECORD}" | wc -l | tr -d ' '
}

# Bring the record up to date before it is read: a harness-side read of the
# CSCB processes, as `cscb_ad_calls` makes one.
t21_note_record() {
    cscb_ad_count "" > /dev/null || exit 1
}

# t21_server_down: true when the state dir's server.pid names no live process.
t21_server_down() {
    local pid
    pid="$(server_pid)"
    [[ -z "${pid}" ]] || ! pid_alive "${pid}"
}

# t21_start_and_wait <persona-count>: a live start, and its start pass
# completing (its own completion line: server.log is appended across starts).
t21_start_and_wait() {
    local m before
    m="$(completion_match "$1")" || exit 1
    before="$(count_log "${m}")"
    start_server --live
    wait_for_count "${m}" "$(( before + 1 ))" "${START_WAIT_S}" "the start pass never completed"
}

# t21_up <step> <prefix>...: a live start of these personas, each row
# reporting in (`waiting`).
t21_up() {
    local step="$1" p id_var
    shift
    t21_config_for_next_start "$@"
    t21_start_and_wait "$#"
    for p in "$@"; do
        id_var="${p}_ID"
        wait_until "${ROW_WAIT_S}" "${step}: ${!id_var} never reported in (waiting)" t21_row_is "${!id_var}" waiting
    done
}

# t21_session_ids <session>: print the session's id and its pane's id,
# `$N %N`, read with the real tmux from the scenario's own shell.
t21_session_ids() {
    "${SCENARIO_REAL_TMUX}" display-message -p -t "=$1:" '#{session_id} #{pane_id}'
}

# t21_has_session <session>: true when the scenario's tmux server holds it.
t21_has_session() {
    "${SCENARIO_REAL_TMUX}" has-session -t "=$1" 2> /dev/null
}

# t21_try_description <file> <since-line> <id> <try>: print agent-director's
# description of kill try <try> of <id> logged in <file> after line
# <since-line>, JSON-decoded from its per-try line; fail when there is none,
# or more than one.
t21_try_description() {
    local file="$1" since="$2" id="$3" n="$4" head out rc=0
    t21_value head killRetryTryLine.description-head "${id}" "${n}"
    out="$(python3 - "${file}" "${since}" "${head}" << 'EOF'
import json, sys
path, since, head = sys.argv[1], int(sys.argv[2]), sys.argv[3]
found = []
with open(path, encoding="utf-8", errors="surrogateescape") as f:
    for i, line in enumerate(f, 1):
        if i <= since:
            continue
        at = line.find(head)
        if at < 0:
            continue
        try:
            text, _ = json.JSONDecoder().raw_decode(line[at + len(head):])
        except ValueError:
            sys.exit(3)
        if not isinstance(text, str):
            sys.exit(3)
        found.append(text)
if len(found) != 1:
    sys.stderr.write(str(len(found)))
    sys.exit(4)
sys.stdout.write(found[0])
EOF
)" || rc=$?
    case "${rc}" in
        0) printf '%s' "${out}" ;;
        3) fail "${file##*/}'s kill try ${n} line for ${id} carries no JSON-quoted description after '${head}'" ;;
        4) fail "${file##*/} holds not exactly one kill try ${n} line for ${id} answering ErrTmuxKillFailed after line ${since}: '${head}'" ;;
        *) fail "could not read the kill try ${n} line for ${id} (python3 exited ${rc})" ;;
    esac
}

# t21_check_kill_failed_persona <prefix> <command> <out-file> <tries-file>
# <tries-since> <step>: persona <prefix>'s teardown under <command> (the name
# of a `CLI_COMMAND_*` export, as the printer takes it) failed
# on its kill: each of its KILL_RETRY_TRIES tries answered ErrTmuxKillFailed
# (its per-try line in <tries-file> after line <tries-since>), exactly
# KILL_RETRY_TRIES CLI-parented kills of its id; its failure line, as the
# printer renders it for the last try's description, printed once in
# <out-file> and followed there by the ordinary alert for the CLI-teardown
# route; each of the two appended once to server.log and, for
# `clean_restart`, once to clean_restart.log after the mark; one
# startup-errors entry of PERSONA_KILL_FAILED_LABEL holding both.
t21_check_kill_failed_persona() {
    local p="$1" command="$2" out="$3" tries_file="$4" tries_since="$5" step="$6"
    local id_var="${1}_ID" name_var="${1}_NAME" n desc last="" failure alert entry_class entry_message at next kills
    for (( n = 1; n <= KILL_TRIES; n++ )); do
        desc="$(t21_try_description "${tries_file}" "${tries_since}" "${!id_var}" "${n}")" || exit 1
        echo "${TEST_NAME}: ${step}: kill try ${n} of ${KILL_TRIES} for ${!id_var}: ErrTmuxKillFailed: ${desc}"
        last="${desc}"
    done
    kills="$(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" kill "${!id_var}")"
    [[ "${kills}" == "${KILL_TRIES}" ]] || fail "${step}: ${kills} CLI-parented kill(s) of ${!id_var}, not ${KILL_TRIES}"

    t21_value failure cliTeardownKillFailed.failure-line "${command}" "${!name_var}" "${last}"
    t21_value alert cliTeardownKillFailed.alert-line "${command}" "${!name_var}" "${last}"
    t21_value entry_class cliTeardownKillFailed.entry-class "${command}" "${!name_var}" "${last}"
    t21_value entry_message cliTeardownKillFailed.entry-message "${command}" "${!name_var}" "${last}"
    [[ "${entry_class}" == "${KILL_FAILED_LABEL}" ]] \
        || fail "${step}: the printer gives ${!id_var}'s entry the class '${entry_class}', not ${KILL_FAILED_LABEL}"

    # Printed: the failure line once, the alert on the line after it.
    n="$(t21_count_exact "${out}" "${failure}")"
    if [[ "${n}" != 1 ]]; then
        t21_show "${out}" "the command's output"
        echo "  | expected: ${failure}" >&2
        fail "${step}: ${n} printed failure line(s) for ${!name_var}, not 1"
    fi
    at="$(grep -nxF -- "${failure}" "${out}" | cut -d: -f1)"
    next="$(sed -n "$(( at + 1 ))p" "${out}")"
    if [[ "${next}" != "${alert}" ]]; then
        t21_show "${out}" "the command's output"
        echo "  | expected after line ${at}: ${alert}" >&2
        fail "${step}: ${!name_var}'s failure line is not followed by the ordinary alert for the CLI-teardown route"
    fi
    n="$(t21_count_exact "${out}" "${alert}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} printed alert line(s) for ${!name_var}, not 1"

    # server.log: each once after the mark.
    n="$(t21_count_after "${SLACK_STATE_DIR}/server.log" "${MARK_LOG}" "] ${failure}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} server.log line(s) of ${!name_var}'s failure line after the mark, not 1"
    n="$(t21_count_after "${SLACK_STATE_DIR}/server.log" "${MARK_LOG}" "] ${alert}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} server.log line(s) of ${!name_var}'s alert after the mark, not 1"

    # clean_restart.log: clean_restart prints through its fatal path, which
    # also writes there.
    if [[ "${command}" == CLI_COMMAND_CLEAN_RESTART ]]; then
        n="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "] ${failure}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} clean_restart.log line(s) of ${!name_var}'s failure line after the mark, not 1"
        n="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "] ${alert}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} clean_restart.log line(s) of ${!name_var}'s alert after the mark, not 1"
    fi

    # One startup-errors entry holding the failure line and the alert.
    n="$(t21_count_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" "] [${KILL_FAILED_LABEL}] ${entry_message}")"
    if [[ "${n}" != 1 ]]; then
        t21_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" | sed 's/^/  | /' >&2
        echo "  | expected: [${KILL_FAILED_LABEL}] ${entry_message}" >&2
        fail "${step}: ${n} ${KILL_FAILED_LABEL} entries for ${!name_var} after the mark, not 1"
    fi
}

# t21_check_rows_kept <step> <prefix>...: no CSCB delete after the mark; each
# persona's row present (a harness `get`) and its session still there.
t21_check_rows_kept() {
    local step="$1" p id_var session_var n
    shift
    n="$(t21_cscb_count_since "${MARK_TIME}" delete)"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} CSCB delete call(s) after the mark"
    for p in "$@"; do
        id_var="${p}_ID"
        session_var="${p}_SESSION"
        t21_row_get "${!id_var}" "${step}"
        echo "${TEST_NAME}: ${step}: ${!id_var}'s row is kept, reading $(jq -r '.state' "${AD_OUT}")"
        t21_has_session "${!session_var}" || fail "${step}: ${!session_var} is gone although its kills failed"
        t21_note_calls "${MARK_TIME}" "${!id_var}" "${step}"
    done
}

# t21_check_last_line <out-file> <line> <step>: <line> is <out-file>'s last line.
t21_check_last_line() {
    local got
    got="$(tail -n 1 "$1")"
    if [[ "${got}" != "$2" ]]; then
        t21_show "$1" "the command's output"
        fail "$3: the command's last line is '${got}', not '$2'"
    fi
}

# ---------------------------------------------------------------------------
# S3: the precheck legs ( design note)
# ---------------------------------------------------------------------------

# Join the same two shim logs as assert_no_server_tmux: tmux's immediate
# parent is agent-director, whose parent is the recorded CSCB server. A
# cscb_tmux_count call only counts direct CSCB -> tmux calls, so it cannot
# prove this chain. Check the first create on this socket, not a later call
# that could hide a foreign create; the AD PID must belong to the latest
# preceding call with that PID, as in the closing assertion's reuse guard.
t21_assert_first_tmux_create() {
    local step="child environment boundary" socket="$1" ad_lines=() tmux_lines=() parent=()
    local i entry best owned
    local -A ad_calls=()
    require_ci_image "${step}"
    require_scenario_home "${step}"
    _scenario_query_prep "${step}"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" ad_lines
    _scenario_read_log "${step}" "${SCENARIO_TMUX_SHIM_LOG}" tmux_lines
    for i in "${!ad_lines[@]}"; do
        _scenario_split_line "${ad_lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        owned=0
        _scenario_decode_words
        _scenario_ad_verb
        _scenario_ad_id
        if _scenario_role_at "${_L_PPID}" "${_L_US}" && [[ "${_SCENARIO_ROLE}" == server ]] \
            && [[ "${_L_VERB}" == spawn && ( "${_L_ID}" == "${A_ID}" || "${_L_ID}" == "${B_ID}" ) ]]; then
            owned=1
        fi
        ad_calls["${_L_PID}"]+=" ${_L_US}:${owned}"
    done
    for i in "${!tmux_lines[@]}"; do
        _scenario_split_line "${tmux_lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_decode_words
        # AD's create argv is -u -S <socket> new-session ... (the release
        # used here), or start-server ; source-file - for private input.
        [[ "${_L_WORDS[0]:-}" == -u && "${_L_WORDS[1]:-}" == -S \
            && "${_L_WORDS[2]:-}" == "${socket}" ]] || continue
        case "${_L_WORDS[3]:-}" in new-session | start-server) ;; *) continue ;; esac
        best=""
        for entry in ${ad_calls[${_L_PPID}]:-}; do
            (( ${entry%:*} <= _L_US )) || continue
            if [[ -z "${best}" ]] || (( ${entry%:*} >= ${best%:*} )); then best="${entry}"; fi
        done
        [[ "${best}" == *:1 ]] \
            || fail "${step}: first tmux create has no preceding CSCB-server persona spawn"
        _scenario_eval_words parent "${_L_PARENT}" || fail "${step}: unreadable tmux parent"
        entry="${parent[0]:-}"
        case "${entry##*/}" in agent-director | agent-director.real) ;; \
            *) fail "${step}: first tmux create was not made by agent-director" ;; esac
        return 0
    done
    fail "${step}: no scenario-socket tmux create in the shim log"
}

t21_precheck_legs() {
    local step="precheck" a_before b_before after pid out cmd cmd_name args head nothing n ids a_sid
    # b.c13: this is the scenario's FIRST start. Do not seed tmux: the
    # environment of CSCB's first launch must become the new server's env.
    require_ci_image "child environment boundary"
    require_scenario_home "child environment boundary"
    local socket="${TMUX_TMPDIR}/tmux-$(id -u)/default" names
    [[ ! -S "${socket}" ]] || fail "child environment boundary: socket already exists before CSCB's first launch"
    if "${SCENARIO_REAL_TMUX}" -S "${socket}" list-sessions > /dev/null 2>&1; then
        fail "child environment boundary: tmux was seeded before CSCB's first launch"
    fi
    [[ ! -s "${SCENARIO_TMUX_SHIM_LOG}" ]] || fail "child environment boundary: tmux shim calls preceded CSCB's first launch"
    # run_start ordinarily unsets SLACK_BOT_TOKEN; the fixture override puts
    # these fake values into the actual CLI parent's environment afterwards.
    SCENARIO_START_ENV=(SLACK_BOT_TOKEN=fake-not-a-token GH_TOKEN=fake-not-a-token)
    t21_up "${step}: setup" A B
    unset SCENARIO_START_ENV
    [[ -S "${socket}" ]] || fail "child environment boundary: CSCB did not create the scenario socket"
    t21_assert_first_tmux_create "${socket}"
    # Only names leave this pipe. Never retain the raw global environment.
    names="$("${SCENARIO_REAL_TMUX}" -S "${socket}" show-environment -g | cut -d= -f1)" \
        || fail "child environment boundary: could not read tmux environment names"
    if grep -qiE '^SLACK_.*(TOKEN|SECRET)$|^_CLI_DAEMON_CHILD$' <<< "${names}"; then
        fail "child environment boundary: CSCB credentials or daemon marker reached tmux"
    fi
    grep -qxF GH_TOKEN <<< "${names}" \
        || fail "child environment boundary: host GH_TOKEN did not pass through"

    # The harness respawns A's worker pane with another process: A's
    # `read-pane` answers CONFLICT ("the agent's pane was not found") while
    # its row stays live. From 0.18.0 every read judges the row's agent
    # process, the recorded pane process first, so a respawn gets the row
    # marked missing; instead the row records a pane id no pane has, its
    # process identity kept, so every check finds the worker alive.
    if ad_release_at_least 0.18.0; then
        ad_store_no_agent_pane "${step}" "${A_ID}"
    else
        respawn_worker_pane "${A_SESSION}" sleep 86400 > /dev/null
    fi
    a_before="$(t21_row_snapshot "${A_ID}" "${step}")" || exit 1
    b_before="$(t21_row_snapshot "${B_ID}" "${step}")" || exit 1
    pid="$(server_pid)"
    [[ -n "${pid}" ]] && pid_alive "${pid}" || fail "${step}: no bot server running before the commands"
    t21_mark

    for cmd_name in CLI_COMMAND_CLEAN_RESTART CLI_COMMAND_STOP_BOTS; do
        t21_value cmd "${cmd_name}"
        read -r -a args <<< "${cmd}"
        # clean_restart's whole-fleet form: its lines still name it bare.
        [[ "${cmd_name}" != CLI_COMMAND_CLEAN_RESTART ]] || args+=("${SERVER_FLAG}")
        out="${SCENARIO_ROOT}/precheck-${args[0]}.out"
        t21_cli "${out}" "${args[@]}"
        (( T21_RC != 0 )) || { t21_show "${out}" "the command's output"; fail "${step}: ${cmd} exited 0"; }

        # The precheck failure line naming A, its key, its session and
        # CONFLICT, the description holding agent-director's words; no line
        # for B; then "nothing was stopped", last.
        t21_value head precheckFailureLine.head "${cmd_name}" "${A_NAME}" AD_ERROR_CLASS_CONFLICT
        n="$(count_in "${out}" "$(matcher "${head}" "${PANE_NOT_FOUND}")")"
        if [[ "${n}" != 1 ]]; then
            t21_show "${out}" "the command's output"
            echo "  | expected: ${head}… ${PANE_NOT_FOUND} …" >&2
            fail "${step}: ${cmd}: ${n} precheck failure line(s) for ${A_NAME} in CONFLICT, not 1"
        fi
        t21_value head precheckFailureLine.head "${cmd_name}" "${B_NAME}" AD_ERROR_CLASS_CONFLICT
        head="${head%"${CLASS_CONFLICT}: "}"
        n="$(count_in "${out}" "${head}")"
        [[ "${n}" == 0 ]] || fail "${step}: ${cmd}: ${n} precheck failure line(s) for ${B_NAME}"
        t21_value nothing precheckNothingStoppedLine "${cmd_name}"
        t21_check_last_line "${out}" "${nothing}" "${step}: ${cmd}"
        n="$(t21_count_exact "${out}" "${nothing}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${cmd}: ${n} '${nothing}' line(s), not 1"

        # Printed only: no precheck line in server.log or startup-errors.log.
        t21_value head precheckFailureLine.head "${cmd_name}" "${A_NAME}" AD_ERROR_CLASS_CONFLICT
        n="$(t21_count_after "${SLACK_STATE_DIR}/server.log" "${MARK_LOG}" "${head}")"
        [[ "${n}" == 0 ]] || fail "${step}: ${cmd}: ${n} precheck failure line(s) in server.log"
        n="$(t21_count_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" "${head}")"
        [[ "${n}" == 0 ]] || fail "${step}: ${cmd}: ${n} precheck failure line(s) in startup-errors.log"

        # The server was never stopped: same PID, still running.
        [[ "$(server_pid)" == "${pid}" ]] || fail "${step}: ${cmd}: server.pid reads '$(server_pid)', not the PID before the command, ${pid}"
        pid_alive "${pid}" || fail "${step}: ${cmd}: the bot server ${pid} is not running after the command"

        # No CLI-parented pause or kill; the positive control: the
        # command's own precheck `read-pane` of A, so its calls are counted.
        n="$(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" read-pane "${A_ID}")"
        (( n >= 1 )) || fail "${step}: ${cmd}: no CLI-parented read-pane of ${A_ID} (run PID ${T21_RUN_PID}): the command's calls were not found"
        for t21_verb in pause kill; do
            n="$(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" "${t21_verb}")"
            [[ "${n}" == 0 ]] || fail "${step}: ${cmd}: ${n} CLI-parented ${t21_verb} call(s)"
        done
        echo "${TEST_NAME}: ${step}: ${cmd} failed its precheck on ${A_NAME} and stopped nothing"
    done

    # A's and B's rows unchanged.
    after="$(t21_row_snapshot "${A_ID}" "${step}")" || exit 1
    [[ "${after}" == "${a_before}" ]] || fail "${step}: ${A_ID}'s row changed: ${after} (was ${a_before})"
    after="$(t21_row_snapshot "${B_ID}" "${step}")" || exit 1
    [[ "${after}" == "${b_before}" ]] || fail "${step}: ${B_ID}'s row changed: ${after} (was ${b_before})"
    t21_note_calls "${MARK_TIME}" "${A_ID}" "${step}"

    # The human ends A's session by its session id; A's read-pane then
    # answers GONE, which the precheck passes.
    ids="$(t21_session_ids "${A_SESSION}")" || fail "${step}: no session ${A_SESSION}"
    read -r a_sid _ <<< "${ids}"
    end_session "${a_sid}"
    ad_capture read-pane --instance-id "${A_ID}" --n-lines 1
    if (( AD_RC == 0 )) || ! grep -qF -- "${CAPTURE_FAILED}" "${AD_OUT}" "${AD_ERR}"; then
        sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
        fail "${step}: after its session ended, a harness read-pane of ${A_ID} does not answer ${CAPTURE_FAILED} (GONE)"
    fi
}

# ---------------------------------------------------------------------------
# S4: the teardown-failure legs (
# design note)
# ---------------------------------------------------------------------------

t21_teardown_failure_legs() {
    local step out pid new_pid last n p reconnect_from c_connections e_connections
    stop_server
    t21_up "teardown failure: setup" C E

    # clean_restart --server with every kill failing: the server restarted.
    step="clean_restart --server with a failed teardown"
    pid="$(server_pid)"
    reconnect_from="$(ad_shim_mark)"
    c_connections="$(count_log "$(session_connected_match "${C_NAME}")")"
    e_connections="$(count_log "$(session_connected_match "${E_NAME}")")"
    t21_mark
    tmux_shim_mode fail-kill
    out="${SCENARIO_ROOT}/teardown-clean_restart.out"
    t21_cli "${out}" clean_restart "${SERVER_FLAG}"
    (( T21_RC != 0 )) || { t21_show "${out}" "the command's output"; fail "${step}: clean_restart ${SERVER_FLAG} exited 0"; }
    for p in C E; do
        t21_check_kill_failed_persona "${p}" CLI_COMMAND_CLEAN_RESTART "${out}" "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "${step}"
    done
    n="$(t21_count_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" "] [${KILL_FAILED_LABEL}] ")"
    [[ "${n}" == 2 ]] || fail "${step}: ${n} ${KILL_FAILED_LABEL} entries after the mark, not 2"
    t21_value last teardownNotStoppedLine CLI_COMMAND_CLEAN_RESTART 2
    t21_check_last_line "${out}" "${last}" "${step}"
    new_pid="$(server_pid)"
    [[ -n "${new_pid}" && "${new_pid}" != "${pid}" ]] || fail "${step}: server.pid reads '${new_pid}' after clean_restart ${SERVER_FLAG}, not a new PID (was ${pid})"
    pid_alive "${new_pid}" || fail "${step}: the restarted bot server ${new_pid} is not running"
    echo "${TEST_NAME}: NOTE: ${step}: the bot server ${pid} was restarted as ${new_pid}"
    t21_check_rows_kept "${step}" C E

    # The new server owns its reconnect/input calls independently of the CLI.
    # Observe both MCP completions, then their actual shim end records. The
    # second teardown must not collide with a still-held input writer.
    wait_for_count "$(session_connected_match "${C_NAME}")" "$(( c_connections + 1 ))" "${START_WAIT_S}" 'C reconnect did not complete'
    wait_for_count "$(session_connected_match "${E_NAME}")" "$(( e_connections + 1 ))" "${START_WAIT_S}" 'E reconnect did not complete'
    T21_COMPLETION_SERVER="${new_pid}"
    T21_COMPLETION_FROM="${reconnect_from}"
    on_failure t21_completion_diagnostics
    wait_until "${ROW_WAIT_S}" 'restarted server still owns outstanding AD calls (see holder evidence)' t21_reconnect_complete

    # stop --stop-bots with the same failure: the server stays stopped.
    step="stop --stop-bots with a failed teardown"
    pid="${new_pid}"
    t21_mark
    out="${SCENARIO_ROOT}/teardown-stop.out"
    t21_cli "${out}" stop --stop-bots
    (( T21_RC != 0 )) || { t21_show "${out}" "the command's output"; fail "${step}: stop --stop-bots exited 0"; }
    for p in C E; do
        t21_check_kill_failed_persona "${p}" CLI_COMMAND_STOP_BOTS "${out}" "${out}" 0 "${step}"
    done
    n="$(t21_count_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" "] [${KILL_FAILED_LABEL}] ")"
    [[ "${n}" == 2 ]] || fail "${step}: ${n} ${KILL_FAILED_LABEL} entries after the mark, not 2"
    t21_value last teardownNotStoppedLine CLI_COMMAND_STOP_BOTS 2
    t21_check_last_line "${out}" "${last}" "${step}"
    wait_until "${SERVER_GONE_S}" "${step}: the bot server ${pid} still runs after the command" t21_server_down
    ! pid_alive "${pid}" || fail "${step}: the bot server ${pid} still runs after the command"
    [[ ! -e "${SLACK_STATE_DIR}/server.pid" ]] || fail "${step}: server.pid is still there after the command"
    n="$(t21_servers_since "${MARK_TIME}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} bot server(s) started after the command's mark (it runs no start)"
    t21_check_rows_kept "${step}" C E
}

t21_reconnect_complete() {
    require_ci_image t21_reconnect_complete
    require_scenario_home t21_reconnect_complete
    bun "${SCENARIO_FIXTURES}/reconnect-completion.ts" "${SCENARIO_AD_SHIM_LOG}" \
        "${T21_COMPLETION_SERVER}" "${T21_COMPLETION_FROM}" "${SCENARIO_ROOT}/teardown-reconnect-holders.json"
}
t21_completion_diagnostics() {
    require_ci_image t21_completion_diagnostics
    require_scenario_home t21_completion_diagnostics
    local file="${SCENARIO_ROOT}/teardown-reconnect-holders.json"
    if [[ -s "${file}" ]]; then
        cat "${file}"
        cp -- "${file}" /test-results/test-21-reconnect-holders.json
    fi
}

# ---------------------------------------------------------------------------
# S5: the not-restarted leg (contract over component: one alert per run,
# printed, logged and recorded)
# ---------------------------------------------------------------------------

t21_not_restarted_leg() {
    local step="not restarted" out pid n alert head last p id_var name_var t
    tmux_shim_mode log
    t21_up "${step}: setup" F G
    pid="$(server_pid)"

    # The list-refusing stand-in behind the shim (shim check in the swap).
    swap_ad_binary "${SCENARIO_FIXTURES}/agent-director-list-refusing.sh" "${step}: swap in the list-refusing stand-in"
    ad_capture list --label "${SVC_LABEL}"
    if (( AD_RC == 0 )) || [[ -s "${AD_OUT}" ]]; then
        sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
        fail "${step}: behind the shim the stand-in answered a harness list (exit ${AD_RC})"
    fi
    ad_capture version
    (( AD_RC == 0 )) || { sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2; fail "${step}: behind the shim the stand-in's version call exited ${AD_RC}"; }
    t21_row_get "${F_ID}" "${step}: the stand-in forwards get"

    t21_mark
    tmux_shim_mode fail-kill
    out="${SCENARIO_ROOT}/not-restarted.out"
    t21_cli "${out}" clean_restart "${SERVER_FLAG}"
    (( T21_RC != 0 )) || { t21_show "${out}" "the command's output"; fail "${step}: clean_restart ${SERVER_FLAG} exited 0"; }

    # The precheck passed, the teardown failed.
    for p in F G; do
        name_var="${p}_NAME"
        t21_value head precheckFailureLine.head CLI_COMMAND_CLEAN_RESTART "${!name_var}" AD_ERROR_CLASS_CONFLICT
        head="${head%"${CLASS_CONFLICT}: "}"
        n="$(count_in "${out}" "${head}")"
        [[ "${n}" == 0 ]] || { t21_show "${out}" "the command's output"; fail "${step}: ${n} precheck failure line(s) for ${p}"; }
        t21_value head teardownFailureLine.head CLI_COMMAND_CLEAN_RESTART "${!name_var}" AD_ERROR_CLASS_UNAVAILABLE
        n="$(count_in "${out}" "${head}")"
        [[ "${n}" == 1 ]] || { t21_show "${out}" "the command's output"; fail "${step}: ${n} UNAVAILABLE teardown failure line(s) for ${p}, not 1"; }
    done

    # 3 CLI-parented `list` calls, each refused.
    n="$(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" list "${SVC_LABEL}")"
    [[ "${n}" == 3 ]] || fail "${step}: ${n} CLI-parented list call(s) carrying ${SVC_LABEL}, not 3"
    for (( t = 1; t <= 3; t++ )); do
        t21_value head answerCheckFailedTryLine.head "${t}"
        n="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "${head}")"
        [[ "${n}" == 1 ]] || fail "${step}: ${n} clean_restart.log line(s) of a failed answer-check try ${t}, not 1"
    done

    # No bot server running, none started.
    wait_until "${SERVER_GONE_S}" "${step}: the bot server ${pid} still runs after the command" t21_server_down
    n="$(t21_servers_since "${MARK_TIME}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} bot server(s) started after the command's mark"

    # One not-restarted alert naming F and G with their sessions and class:
    # printed (stderr and clean_restart.log), appended to server.log and
    # recorded as one entry, the same text on all three.
    t21_value alert cleanRestartNotRestartedAlert AD_ERROR_CLASS_UNAVAILABLE "${F_NAME},${G_NAME}"
    n="$(t21_count_exact "${out}" "${alert}")"
    if [[ "${n}" != 1 ]]; then
        t21_show "${out}" "the command's output"
        echo "  | expected: ${alert}" >&2
        fail "${step}: ${n} printed not-restarted alert(s), not 1"
    fi
    for t21_file in clean_restart.log server.log; do
        case "${t21_file}" in
            clean_restart.log) n="$(t21_count_after "${SLACK_STATE_DIR}/${t21_file}" "${MARK_CLEAN}" "] ${alert}")" ;;
            *) n="$(t21_count_after "${SLACK_STATE_DIR}/${t21_file}" "${MARK_LOG}" "] ${alert}")" ;;
        esac
        [[ "${n}" == 1 ]] || fail "${step}: ${n} ${t21_file} line(s) of the not-restarted alert after the mark, not 1"
    done
    n="$(t21_count_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" "] [${NOT_RESTARTED_LABEL}] ")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} ${NOT_RESTARTED_LABEL} entries after the mark, not 1"
    n="$(t21_count_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" "] [${NOT_RESTARTED_LABEL}] ${alert}")"
    if [[ "${n}" != 1 ]]; then
        t21_after "${SLACK_STATE_DIR}/startup-errors.log" "${MARK_ERRORS}" | sed 's/^/  | /' >&2
        fail "${step}: the ${NOT_RESTARTED_LABEL} entry is not the printed alert"
    fi
    t21_value last teardownNotStoppedLine CLI_COMMAND_CLEAN_RESTART 2
    t21_check_last_line "${out}" "${last}" "${step}"

    n="$(t21_cscb_count_since "${MARK_TIME}" delete)"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} CSCB delete call(s) after the mark"
    for p in F G; do
        id_var="${p}_ID"
        t21_row_get "${!id_var}" "${step}"
        echo "${TEST_NAME}: ${step}: ${!id_var}'s row is kept, reading $(jq -r '.state' "${AD_OUT}")"
    done

    # The release back behind the shim (shim check in the swap), and `log`.
    swap_ad_binary release "${step}: restore the release behind the shim"
    tmux_shim_mode log
}

# ---------------------------------------------------------------------------
# S6: the pending-persona leg (second sentence;
#)
# ---------------------------------------------------------------------------

# t21_trail_after <time> <event> <id>: the trail's <event> records for <id>
# at or after <time> (seconds since the epoch), one JSON per line, each with
# `epoch` added.
t21_trail_after() {
    local trail="${HOME}/.config/agent-director/ad-trail.jsonl"
    [[ -f "${trail}" ]] || return 0
    jq -c --arg e "$2" --arg id "$3" --argjson t "$1" '
        select(.event == $e and .instance_id == $id)
        | (.ts | capture("^(?<s>[^.Z]+)(\\.(?<f>[0-9]+))?Z$")) as $ts
        | . + {epoch: (($ts.s + "Z" | fromdateiso8601) + ("0." + ($ts.f // "0") | tonumber))}
        | select(.epoch >= $t)' "${trail}" || fail "could not read ${trail}'s $2 records for $3"
}

# t21_ms_since <iso-time> <step>: print the whole milliseconds from
# <iso-time> to now.
t21_ms_since() {
    local then_ms
    then_ms="$(date -u -d "$1" +%s%3N)" || fail "$2: could not read the time '$1'"
    echo $(( $(date +%s%3N) - then_ms ))
}

# 0.18.0: a retry's get/status may mark D before a find-missing runs. The
# harness observes the store, and every call that could have made the tick
# must be this bot server's.
t21_check_missing_mark() {
    local step="$1" since="$2" from="$3" tick caller pos time ppid verb role after_ms named=""
    after_ms="$(awk -v t="${since}" 'BEGIN { printf "%.0f", int(t * 1000) }')"
    tick="$(ad_missing_tick "${D_ID}" "${after_ms}")" || fail "${step}: no missing tick for ${D_ID} after the restart"
    caller="$(ad_mark_caller "${tick}" "${from}")" || fail "${step}: no unambiguous call made ${D_ID}'s missing mark"
    while IFS=$'\t' read -r pos time ppid verb role; do
        [[ "${role}" == cscb && "${ppid}" == "${SERVER_PID}" ]] \
            || fail "${step}: ${D_ID}'s mark could have come from ${verb} at shim line ${pos}, parent ${ppid}, not the bot server ${SERVER_PID}"
        named+="${named:+ or }${verb} at ${time} (shim line ${pos})"
    done <<< "${caller}"
    echo "${TEST_NAME}: ${step}: ${D_ID} marked missing by the bot server's ${named}"
}

t21_pending_leg() {
    local step="pending persona" out ref n launch session mark tick tick_t launches fm_before age_ms restart_ad_mark
    stub_mode "${D_WORK}" "${STUB_MODE_MANUAL_START}"
    t21_config_for_next_start D
    t21_start_and_wait 1
    wait_until "${ROW_WAIT_S}" "${step}: ${D_ID} never read pending with a launch start" t21_row_pending_launched "${D_ID}"
    launch="$(jq -r '.launch_started_at' "${AD_OUT}")"
    echo "${TEST_NAME}: ${step}: ${D_ID} reads pending at its dialog, launch start ${launch}"
    t21_has_session "${D_SESSION}" || fail "${step}: no session ${D_SESSION} for D's pending launch"

    # stop --stop-bots, before G (the pending grace period) has passed since
    # D's launch start, so D's row still reads `pending`: D's pause answers
    # ErrSpawnNotPausable, its kill succeeds.
    age_ms="$(t21_ms_since "${launch}" "${step}")" || exit 1
    (( age_ms < GRACE_MS )) \
        || fail "${step}: ${age_ms} ms passed since ${D_ID}'s launch start before stop --stop-bots, not less than G (${GRACE_MS} ms): its row may no longer read pending"
    echo "${TEST_NAME}: ${step}: stop --stop-bots ${age_ms} ms after ${D_ID}'s launch start (G ${GRACE_MS} ms)"
    t21_mark
    out="${SCENARIO_ROOT}/pending-stop.out"
    t21_cli "${out}" stop --stop-bots
    (( T21_RC == 0 )) || { t21_show "${out}" "the command's output"; fail "${step}: stop --stop-bots exited ${T21_RC}, not 0 with every persona stopped"; }
    ref="$(persona_ref "${D_NAME}")" || exit 1
    n="$(count_in "${out}" "$(matcher "${ESCALATION_HEAD}${ref}${ESCALATION_MID}" "${NOT_PAUSABLE}")")"
    [[ "${n}" == 1 ]] || { t21_show "${out}" "the command's output"; fail "${step}: ${n} escalation line(s) for ${D_NAME} carrying ${NOT_PAUSABLE}, not 1"; }
    n="$(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" pause "${D_ID}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} CLI-parented pause call(s) of ${D_ID}, not 1"
    n="$(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" kill "${D_ID}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} CLI-parented kill call(s) of ${D_ID}, not 1 that succeeded"
    wait_until "${SERVER_GONE_S}" "${step}: the bot server still runs after the command" t21_server_down
    ! t21_has_session "${D_SESSION}" || fail "${step}: ${D_SESSION} is still there after the kill"
    echo "${TEST_NAME}: NOTE: ${step}: after the kill ${D_ID} reads '$(t21_row_state "${D_ID}")'"

    # The next server: D's directory reports in now.
    stub_mode "${D_WORK}" "${STUB_MODE_AT_ONCE}"
    t21_mark
    mark="${MARK_TIME}"
    if ad_release_at_least 0.18.0; then restart_ad_mark="$(ad_shim_mark)"; fi
    t21_start_and_wait 1
    wait_until "${D_RECOVER_WAIT_S}" "${step}: ${D_ID} never came back (waiting)" t21_row_is "${D_ID}" waiting

    # The new server never kills D's row; the harness ran no find-missing.
    n="$(t21_cscb_count_since "${mark}" kill "${D_ID}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} CSCB kill call(s) of ${D_ID} after the restart"
    n="$(t21_harness_find_missing)"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} find-missing call(s) from no CSCB process (the harness runs none for an unlatched persona)"

    # CSCB's own run marked D's row missing: one trail mark, from pending,
    # with a CSCB call at or before it (a find-missing before 0.18.0).
    tick="$(t21_trail_after "${mark}" ad.find_missing.tick "${D_ID}" | jq -c 'select(.new_state == "missing")')" \
        || fail "${step}: could not read the trail's find-missing marks of ${D_ID}"
    n="$(grep -c . <<< "${tick}" || true)"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} trail mark(s) of ${D_ID} missing after the restart, not 1: ${tick}"
    [[ "$(jq -r '.prior_state' <<< "${tick}")" == pending ]] || fail "${step}: the trail marks ${D_ID} missing from '$(jq -r '.prior_state' <<< "${tick}")', not pending"
    tick_t="$(jq -r '.epoch' <<< "${tick}")"
    if ad_release_at_least 0.18.0; then
        t21_check_missing_mark "${step}" "${mark}" "${restart_ad_mark}"
    else
        fm_before="$(t21_cscb_calls_since "${mark}" find-missing | awk -F'\t' -v t="${tick_t}" '$2 + 0 <= t + 0' | wc -l | tr -d ' ')"
        (( fm_before >= 1 )) || fail "${step}: no CSCB find-missing call after the restart at or before the trail's mark of ${D_ID} (${tick_t})"
        echo "${TEST_NAME}: ${step}: ${D_ID} marked missing at ${tick_t} ($(jq -r '.reconciliation_reason' <<< "${tick}")), after ${fm_before} CSCB find-missing call(s)"
    fi

    # Brought up once: one launch record after the restart, after the mark.
    launches="$( { t21_trail_after "${mark}" ad.spawn.reused "${D_ID}"; t21_trail_after "${mark}" ad.resume.moved_to_pending "${D_ID}"; } )" \
        || fail "${step}: could not read the trail's launch records of ${D_ID}"
    n="$(grep -c . <<< "${launches}" || true)"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} launch record(s) of ${D_ID} after the restart, not 1: ${launches}"
    awk -v a="$(jq -r '.epoch' <<< "${launches}")" -v b="${tick_t}" 'BEGIN { exit !(a + 0 >= b + 0) }' \
        || fail "${step}: ${D_ID}'s launch ($(jq -r '.epoch' <<< "${launches}")) came before its row was marked missing (${tick_t})"
    echo "${TEST_NAME}: ${step}: ${D_ID} brought up once ($(jq -r '.event' <<< "${launches}"))"
    with_ad_read_retry t21_row_is "${D_ID}" waiting || fail "${step}: ${D_ID} reads '$(t21_row_state "${D_ID}")', not waiting"
    t21_note_calls "${mark}" "${D_ID}" "${step}"
}

# ---------------------------------------------------------------------------
# S7: clean_restart's forms with the server running (b.ku8): a bare call is
# refused with its usage line; `clean_restart <bot>` restarts that bot alone,
# through the running server's relaunch
# ---------------------------------------------------------------------------

# t21_count_verbs_by <parent-pid> <time> <id> <verb>...: CSCB calls of any
# <verb> naming <id>, made at or after <time> by the process <parent-pid>.
t21_count_verbs_by() {
    local parent="$1" since="$2" id="$3" verb total=0
    shift 3
    for verb in "$@"; do
        total=$(( total + $(t21_run_count "${parent}" "${since}" "${verb}" "${id}") ))
    done
    echo "${total}"
}

# t21_check_untouched <step> <prefix> <snapshot> <session-ids>: the persona's
# row's lifecycle fields read as <snapshot> (t21_row_snapshot), its session
# and pane are still <session-ids>, and no CSCB process paused, killed or
# relaunched it after the mark.
t21_check_untouched() {
    local step="$1" p="$2" id_var="${2}_ID" session_var="${2}_SESSION" after ids n verb
    after="$(t21_row_snapshot "${!id_var}" "${step}")" || exit 1
    [[ "${after}" == "$3" ]] || fail "${step}: ${!id_var}'s row changed: ${after} (was $3)"
    ids="$(t21_session_ids "${!session_var}")" || fail "${step}: ${!session_var} is gone"
    [[ "${ids}" == "$4" ]] || fail "${step}: ${!session_var} is now '${ids}', not '$4'"
    for verb in pause kill spawn resume; do
        n="$(t21_cscb_count_since "${MARK_TIME}" "${verb}" "${!id_var}")"
        [[ "${n}" == 0 ]] || fail "${step}: ${n} CSCB ${verb} call(s) of ${!id_var} after the mark"
    done
}

t21_named_restart_leg() {
    local step="named restart" out pid n p ref_var line mark connected ended ended_t launches launch_t gap
    local r_before k_before r_ids k_ids exited next_life next_head next_tail
    stop_server
    # R's stub ends on the pause's `/exit` as Claude Code does, so its row
    # reads `ended` and the CLI sees a clean exit; the mode also reports in
    # at once, so R's relaunched life reports in too. K's stays at-once.
    stub_mode "${R_WORK}" "${STUB_MODE_EXIT_ON_PAUSE}"
    T21_RESTART_DELAY_S="${NAMED_RESTART_DELAY_S}"
    t21_up "${step}: setup" R K
    T21_RESTART_DELAY_S=0
    R_REF="$(persona_ref "${R_NAME}")" || exit 1
    K_REF="$(persona_ref "${K_NAME}")" || exit 1
    # Each stub's MCP session registered, so the server sees R's close.
    for p in R K; do
        ref_var="${p}_REF"
        wait_for_count "$(matcher "[slack] Session connected: persona ${!ref_var}")" 1 "${CONNECT_WAIT_S}" \
            "${step}: the server never registered ${!ref_var}'s session"
    done
    pid="$(server_pid)"
    [[ -n "${pid}" ]] && pid_alive "${pid}" || fail "${step}: no bot server running before the commands"
    r_before="$(t21_row_snapshot "${R_ID}" "${step}")" || exit 1
    k_before="$(t21_row_snapshot "${K_ID}" "${step}")" || exit 1
    r_ids="$(t21_session_ids "${R_SESSION}")" || fail "${step}: no session ${R_SESSION}"
    k_ids="$(t21_session_ids "${K_SESSION}")" || fail "${step}: no session ${K_SESSION}"

    # A bare clean_restart: its usage line alone, exit 2, nothing touched.
    step="bare clean_restart"
    t21_mark
    out="${SCENARIO_ROOT}/bare-clean_restart.out"
    t21_cli "${out}" clean_restart
    (( T21_RC == 2 )) || { t21_show "${out}" "the command's output"; fail "${step}: exited ${T21_RC}, not 2"; }
    n="$(t21_lines "${out}")"
    [[ "${n}" == 1 ]] || { t21_show "${out}" "the command's output"; fail "${step}: printed ${n} line(s), not the usage line alone"; }
    t21_check_last_line "${out}" "${USAGE_LINE}" "${step}"
    n="$(t21_run_count "${T21_RUN_PID}" "${MARK_TIME}" "")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} CLI-parented agent-director call(s)"
    [[ "$(server_pid)" == "${pid}" ]] && pid_alive "${pid}" || fail "${step}: the bot server ${pid} is not the one running after the command"
    n="$(t21_servers_since "${MARK_TIME}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} bot server(s) started after the mark"
    t21_check_untouched "${step}" R "${r_before}" "${r_ids}"
    t21_check_untouched "${step}" K "${k_before}" "${k_ids}"
    echo "${TEST_NAME}: ${step}: refused with its usage line; the server and both rows untouched"

    # clean_restart <R's key>: R stopped and relaunched by the running
    # server, K and the server untouched.
    step="clean_restart <bot>"
    t21_mark
    mark="${MARK_TIME}"
    connected="$(count_log "$(matcher "[slack] Session connected: persona ${R_REF}")")"
    out="${SCENARIO_ROOT}/named-clean_restart.out"
    t21_cli "${out}" clean_restart "${R_KEY}"
    if (( T21_RC != 0 )); then
        t21_show "${out}" "the command's output"
        t21_value line cleanRestartNotRelaunchedLine "${R_NAME}" "${NAMED_WAIT_MS}"
        n="$(t21_count_exact "${out}" "${line}")"
        (( n == 0 )) || fail "${step}: exited ${T21_RC}: ${R_NAME} was stopped but not seen relaunched within the CLI's ${NAMED_WAIT_S}s wait"
        fail "${step}: exited ${T21_RC}, not 0 with ${R_NAME} stopped and relaunched"
    fi
    # The named form's progress line, once.
    n="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "] ${NAMED_BOTS_LINE}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} clean_restart.log line(s) of the named form's progress line after the mark, not 1"
    # R's teardown ended in one line: its exit seen at the first poll read
    # after the pause, which comes TEARDOWN_POLL_FIRST_WAIT_MS after `ended`,
    # well before the clean-exit relaunch; or, if that read is slow enough to
    # land after the relaunch, the next-life line. Either is a clean stop the
    # CLI reports with the same relaunched line. No teardown line names K.
    t21_value next_head teardownNextLifeAfterPauseLine.head "${R_NAME}"
    t21_value next_tail teardownNextLifeAfterPauseLine.tail "${R_NAME}"
    # The clean exit's line (src/cli.ts teardownPersonaFrom, which has no
    # exported builder): `[slack] teardownBots: persona <ref> exited cleanly in <ms>ms`.
    exited="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "$(matcher "] [slack] teardownBots: persona ${R_REF} exited cleanly in " "ms")")"
    next_life="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "$(matcher "] ${next_head}" "${next_tail}")")"
    (( exited + next_life == 1 )) \
        || fail "${step}: ${exited} clean-exit and ${next_life} next-life teardown line(s) of ${R_REF} in clean_restart.log after the mark, not one of them"
    echo "${TEST_NAME}: ${step}: ${R_REF}'s teardown line: $( (( exited == 1 )) && echo "exited cleanly" || echo "its next life read live after the pause")"
    n="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "[slack] teardownBots: persona ${K_REF}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} clean_restart.log teardown line(s) of ${K_REF}, which was not named"
    # The relaunched line for R alone, printed and in clean_restart.log (the
    # positive control for the log's next check).
    t21_value line cleanRestartRelaunchedLine "${R_NAME}"
    n="$(t21_count_exact "${out}" "${line}")"
    [[ "${n}" == 1 ]] || { t21_show "${out}" "the command's output"; echo "  | expected: ${line}" >&2; fail "${step}: ${n} relaunched line(s) for ${R_NAME}, not 1"; }
    n="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" "] ${line}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} clean_restart.log line(s) of ${R_NAME}'s relaunched line after the mark, not 1"
    t21_value line cleanRestartRelaunchedLine "${K_NAME}"
    n="$(t21_count_exact "${out}" "${line}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} relaunched line(s) for ${K_NAME}, which was not named"
    n="$(t21_count_after "${SLACK_STATE_DIR}/clean_restart.log" "${MARK_CLEAN}" '[slack] clean_restart: stopping server')"
    [[ "${n}" == 0 ]] || fail "${step}: clean_restart.log says it stopped the server (${n} line(s))"

    # The server kept running: same PID, none started.
    [[ "$(server_pid)" == "${pid}" ]] || fail "${step}: server.pid reads '$(server_pid)', not the PID before the command, ${pid}"
    pid_alive "${pid}" || fail "${step}: the bot server ${pid} is not running after the command"
    n="$(t21_servers_since "${mark}")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} bot server(s) started after the mark"

    # R's old life ended through its pause: one CLI-parented pause, no kill,
    # no CLI launch; the relaunch is the server's.
    n="$(t21_run_count "${T21_RUN_PID}" "${mark}" pause "${R_ID}")"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} CLI-parented pause call(s) of ${R_ID}, not 1"
    n="$(t21_count_verbs_by "${T21_RUN_PID}" "${mark}" "${R_ID}" kill spawn resume)"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} CLI-parented kill, spawn or resume call(s) of ${R_ID}"
    n="$(t21_count_verbs_by "${pid}" "${mark}" "${R_ID}" spawn resume)"
    (( n >= 1 )) || fail "${step}: no spawn or resume of ${R_ID} by the bot server ${pid} after the mark"

    # R's next life through agent-director: its row read ended once, then one
    # launch record within the clean-exit bound, then waiting.
    wait_until "${ROW_WAIT_S}" "${step}: ${R_ID}'s new life never reported in (waiting)" t21_row_is "${R_ID}" waiting
    ended="$(t21_trail_after "${mark}" ad.spawn.state_transition "${R_ID}" | jq -c 'select(.new_state == "ended")')" \
        || fail "${step}: could not read the trail's state changes of ${R_ID}"
    n="$(grep -c . <<< "${ended}" || true)"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} trail record(s) of ${R_ID} reading ended after the mark, not 1: ${ended}"
    ended_t="$(jq -r '.epoch' <<< "${ended}")"
    launches="$( { t21_trail_after "${mark}" ad.spawn.reused "${R_ID}"; t21_trail_after "${mark}" ad.resume.moved_to_pending "${R_ID}"; } )" \
        || fail "${step}: could not read the trail's launch records of ${R_ID}"
    n="$(grep -c . <<< "${launches}" || true)"
    [[ "${n}" == 1 ]] || fail "${step}: ${n} launch record(s) of ${R_ID} after the mark, not 1: ${launches}"
    launch_t="$(jq -r '.epoch' <<< "${launches}")"
    gap="$(awk -v a="${launch_t}" -v b="${ended_t}" 'BEGIN { printf "%.3f", a - b }')"
    awk -v g="${gap}" -v max="${NAMED_RELAUNCH_BOUND_S}" 'BEGIN { exit !(g >= 0 && g <= max) }' \
        || fail "${step}: ${R_ID}'s launch record came ${gap}s after its row read ended, not within 0..${NAMED_RELAUNCH_BOUND_S}s (CLEAN_EXIT_RELAUNCH_DELAY ${CLEAN_EXIT_DELAY_S}s + 30s; the ordinary restart comes after ${NAMED_RESTART_DELAY_S}s)"
    # The server says the relaunch was its clean-exit check's, once, cutting
    # the ordinary restart's delay short.
    t21_value line cleanExitRelaunchLine "${R_KEY}" "${NAMED_RESTART_DELAY_S}"
    n="$(t21_count_after "${SLACK_STATE_DIR}/server.log" "${MARK_LOG}" "${line}")"
    [[ "${n}" == 1 ]] || { echo "  | expected: ${line}" >&2; fail "${step}: ${n} server.log line(s) of ${R_KEY}'s clean-exit relaunch after the mark, not 1"; }
    wait_for_count "$(matcher "[slack] Session connected: persona ${R_REF}")" "$(( connected + 1 ))" "${CONNECT_WAIT_S}" \
        "${step}: the server never registered ${R_REF}'s new session"
    echo "${TEST_NAME}: NOTE: ${step}: ${R_SESSION} was '${r_ids}' and is now '$(t21_session_ids "${R_SESSION}" || true)'"
    echo "${TEST_NAME}: ${step}: ${R_ID} ended at ${ended_t} and was relaunched $(jq -r '.event' <<< "${launches}") ${gap}s later (bound ${NAMED_RELAUNCH_BOUND_S}s)"
    t21_note_calls "${mark}" "${R_ID}" "${step}"

    # K untouched, its session still connected.
    t21_check_untouched "${step}" K "${k_before}" "${k_ids}"
    n="$(t21_count_after "${SLACK_STATE_DIR}/server.log" "${MARK_LOG}" "$(matcher "[slack] Session disconnected" ": persona ${K_REF}")")"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} server.log line(s) of ${K_REF}'s session disconnecting after the mark"
}

t21_precheck_legs
t21_teardown_failure_legs
t21_not_restarted_leg
t21_pending_leg
t21_named_restart_leg
stop_server

# The closing assertions.
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete

# A separate covered counterpart follows every unchanged Typed oracle.
# shellcheck source=lib/covered-regressions.sh
source "$(dirname "$0")/lib/covered-regressions.sh"
run_covered_regression teardown

echo "${TEST_NAME}: PASS"
