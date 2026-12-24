#!/usr/bin/env bash
# AD outcome and lifecycle regression checks; no startup TUI interpretation.
set -euo pipefail

TEST_NAME="test-16-fmk-conflict"
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

# Bounds (seconds; see the header).
STUB_WAIT_S=20
START_WAIT_S=120
REPORT_WAIT_S=60
CONNECT_WAIT_S=30
EXIT_WAIT_S=30
NOTICE_WAIT_S=30
SETTLE_S=30

# The fewest refused rounds of scenario 4's persona before the harness ends
# its session (every round that has run by then is checked).
REFUSED_ROUNDS=2

FMK_TEXTS="${SCENARIO_FIXTURES}/fmk-texts.ts"

# ---------------------------------------------------------------------------
# Personas: one table entry per persona, by key
# ---------------------------------------------------------------------------

# Scenario 4's persona.
S4_NAME="nolabel"
S4_KEY="$(persona_key "${S4_NAME}")"

# Scenario 19's personas, one per variant: the scan refusal (with the
# restart leg), the environment-only session, another store's session and the
# `pending` row beside a leftover.
SCAN_NAME="scanleft"
SCAN_KEY="$(persona_key "${SCAN_NAME}")"
ENV_NAME="envonly"
ENV_KEY="$(persona_key "${ENV_NAME}")"
STORE_NAME="otherstore"
STORE_KEY="$(persona_key "${STORE_NAME}")"
PEND_NAME="pendleft"
PEND_KEY="$(persona_key "${PEND_NAME}")"

declare -A PERSONA_NAME=([${S4_KEY}]="${S4_NAME}" [${SCAN_KEY}]="${SCAN_NAME}" [${ENV_KEY}]="${ENV_NAME}"
    [${STORE_KEY}]="${STORE_NAME}" [${PEND_KEY}]="${PEND_NAME}")
# The post reader's channel table: each persona's one channel, which is also
# where its permission prompts and notices go.
declare -A PERSONA_CHANNEL=([${S4_KEY}]="C0T16NL01" [${SCAN_KEY}]="C0T16SL01" [${ENV_KEY}]="C0T16EO01"
    [${STORE_KEY}]="C0T16OS01" [${PEND_KEY}]="C0T16PL01")
# The Slack token label of each persona's fake token pair.
declare -A PERSONA_TOKEN=([${S4_KEY}]="t16nolabel" [${SCAN_KEY}]="t16scanleft" [${ENV_KEY}]="t16envonly"
    [${STORE_KEY}]="t16otherstore" [${PEND_KEY}]="t16pendleft")
# Filled in by the phases. PERSONA_NAMED is the session name the package
# gives the persona's launches (personaTmuxSessionName).
declare -A PERSONA_ID=() PERSONA_WORK=() PERSONA_CREDS=() PERSONA_SID=() PERSONA_SESSION=() PERSONA_NAMED=()
# Each persona's reference as the server's lines render it (persona_ref).
declare -A PERSONA_REF=()

# The personas of the first life, and of the second (every persona). Of
# scenario 19's, only the `pending` variant has a first life: its statement
# edits the row that life leaves.
LIFE1_KEYS=("${S4_KEY}" "${PEND_KEY}")
LIFE2_KEYS=("${S4_KEY}" "${SCAN_KEY}" "${ENV_KEY}" "${STORE_KEY}" "${PEND_KEY}")
# Scenario 19's personas, in run order.
S19_KEYS=("${SCAN_KEY}" "${ENV_KEY}" "${STORE_KEY}" "${PEND_KEY}")
# Every persona that latches (scenario 4's, then scenario 19's).
LATCH_KEYS=("${S4_KEY}" "${S19_KEYS[@]}")
# The start passes' completion lines, by persona count.
LIFE1_DONE="$(completion_match "${#LIFE1_KEYS[@]}")" || exit 1
LIFE2_DONE="$(completion_match "${#LIFE2_KEYS[@]}")" || exit 1

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# fmk_text <entry> [<arg>...]: print fixtures/fmk-texts.ts's value.
fmk_text() {
    bun --no-install "${FMK_TEXTS}" "$@"
}

# rows_count <text>: print how many lines <text> holds (0 when empty).
rows_count() {
    if [[ -z "$1" ]]; then
        echo 0
        return 0
    fi
    wc -l <<< "$1" | tr -d ' '
}

# field_of <n> <rows>: print field <n> of each TAB-separated row.
field_of() {
    [[ -z "$2" ]] || cut -f "$1" <<< "$2"
}

# server_rows <pid> <rows>: print the rows whose ppid (field 3) is <pid>.
server_rows() {
    [[ -z "$2" ]] || awk -F'\t' -v p="$1" '$3 == p' <<< "$2"
}

# verb_rows <verb> <rows>: print the rows whose verb (field 4) is <verb>.
verb_rows() {
    [[ -z "$2" ]] || awk -F'\t' -v v="$1" '$4 == v' <<< "$2"
}

# us_of <time>: a shim time (seconds, six decimals) in microseconds.
us_of() {
    [[ "$1" =~ ^[0-9]+\.[0-9]{6}$ ]] || fail "us_of: '$1' is not a shim time"
    echo $(( 10#${1/./} ))
}

# secs_of <us>: microseconds as seconds with three decimals (for messages).
secs_of() {
    printf '%d.%03d' $(( $1 / 1000000 )) $(( ($1 % 1000000) / 1000 ))
}

# start_slack_stub <dir> <label>...: start the Slack stub in a new <dir>,
# answering ok for each token pair ending in a <label> and refusing any
# other; wait for its ready file; export CSCB_SLACK_API_URL; set
# SLACK_STUB_PID and SCENARIO_SLACK_RECORD (slack_posts' default record).
start_slack_stub() {
    local dir="$1" step="slack stub" api_url
    shift
    mkdir "${dir}" || fail "${step}: could not create ${dir}"
    python3 - "$@" << 'EOF' | write_file "${dir}/control.json"
import json, sys
print(json.dumps({
    "tokens": [{"suffix": s, "label": s, "auth": "ok", "connections": "ok"} for s in sys.argv[1:]],
    "default": {"auth": "invalid_auth", "connections": "invalid_auth"},
}))
EOF
    SCENARIO_SLACK_RECORD="${dir}/record.jsonl"
    (cd "${dir}" && exec bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
        --control "${dir}/control.json" --ready-file "${dir}/ready.json") > "${dir}/stub.out" 2>&1 &
    SLACK_STUB_PID=$!
    track_pid "${SLACK_STUB_PID}"
    wait_for_file "${dir}/ready.json" "${STUB_WAIT_S}" "${step}: the Slack stub never wrote its ready file"
    api_url="$(jq -r '.api_url' "${dir}/ready.json")"
    [[ "${api_url}" =~ ^http://127\.0\.0\.1:[0-9]+/api/$ ]] || fail "${step}: the stub's api_url '${api_url}' is not loopback"
    export CSCB_SLACK_API_URL="${api_url}"
}

# prepare_persona <key>: its working directory and credentials file, and its
# instance id from the package.
prepare_persona() {
    local key="$1" label="${PERSONA_TOKEN[$1]}" creds="${SCENARIO_ROOT}/credentials"
    [[ -d "${creds}" ]] || mkdir -m 700 "${creds}"
    PERSONA_WORK[${key}]="$(make_workdir "${key}")"
    stub_mode "${PERSONA_WORK[${key}]}" "${STUB_MODE_AT_ONCE}"
    PERSONA_CREDS[${key}]="${creds}/${key}.json"
    printf '{"bot_token": "%s", "app_token": "%s"}\n' "$(fake_token bot "${label}")" "$(fake_token app "${label}")" \
        | write_file "${PERSONA_CREDS[${key}]}" 600
    PERSONA_ID[${key}]="$(fmk_text personaInstanceId "${key}")" || fail "setup: fmk-texts.ts could not print personaInstanceId ${key}"
    PERSONA_NAMED[${key}]="$(fmk_text personaTmuxSessionName "${key}")" \
        || fail "setup: fmk-texts.ts could not print personaTmuxSessionName ${key}"
    PERSONA_REF[${key}]="$(persona_ref "${PERSONA_NAME[${key}]}")" || exit 1
}

# write_personas_config <key>...: the server's config.json, configuring the
# given personas (in that order) with `health_check_interval` 0.
write_personas_config() {
    local key personas="[]"
    for key in "$@"; do
        personas="$(jq -c --arg n "${PERSONA_NAME[${key}]}" --arg c "${PERSONA_CREDS[${key}]}" \
            --arg w "${PERSONA_WORK[${key}]}" --arg ch "${PERSONA_CHANNEL[${key}]}" \
            '. + [{name: $n, agent: "claude", agent_delivery:"busy_send",credentials_file: $c, working_directory: $w,
                   channels: [{id: $ch, delivery: "all"}], permission_prompts: $ch}]' <<< "${personas}")" \
            || fail "config: jq could not add persona ${key}"
    done
    jq -n --argjson p "${personas}" --argjson port "${SCENARIO_PORT}" \
        '{personas: $p, bind: "127.0.0.1", port: $port, health_check_interval: 0, exit_timeout: 5}' \
        | write_config
}

# read_row <step> <instance-id>: a harness `get` of the row. Sets ROW_STATE,
# ROW_SID (session_id) and ROW_SESSION (tmux_session_name), each
# empty when absent.
read_row() {
    local fields
    ad_capture_retry get --instance-id "$2"
    (( AD_RC == 0 )) || fail "$1: the harness get of $2 exited ${AD_RC}: $(head -c 300 "${AD_ERR}")"
    fields="$(jq -r '[.state // "", .session_id // "", .tmux_session_name // ""] | join("\u001f")' "${AD_OUT}")" \
        || fail "$1: the harness get of $2 printed no row object: $(head -c 300 "${AD_OUT}")"
    IFS=$'\x1f' read -r ROW_STATE ROW_SID ROW_SESSION <<< "${fields}"
}

# row_reads <step> <instance-id> <state>...: read the row; true when its
# state is one of the <state>s.
row_reads() {
    local step="$1" id="$2" s
    shift 2
    read_row "${step}" "${id}"
    for s in "$@"; do
        [[ "${ROW_STATE}" == "${s}" ]] && return 0
    done
    return 1
}

# wait_row <step> <timeout-s> <instance-id> <state>...: read the row until
# its state is one of the <state>s; fail, naming the last state read, when
# it is not within <timeout-s>.
wait_row() {
    local step="$1" timeout_s="$2" id="$3" deadline
    shift 3
    deadline=$(( SECONDS + timeout_s ))
    until row_reads "${step}" "${id}" "$@"; do
        (( SECONDS < deadline )) \
            || fail "${step}: row ${id} never read $* (not within ${timeout_s}s; last read '${ROW_STATE}')"
        sleep "${SCENARIO_POLL_S}"
    done
}

# store_row <step> <instance-id>: the harness's read-only store read of the
# row (lib/scenario.sh's `ad_store_row`, both guards first). Sets
# STORE_STATE and STORE_RV (row_version).
store_row() {
    local json
    json="$(ad_store_row "$2")" || exit 1
    STORE_STATE="$(jq -r '.[0].state' <<< "${json}")"
    STORE_RV="$(jq -r '.[0].row_version' <<< "${json}")"
    [[ "${STORE_RV}" =~ ^[0-9]+$ ]] || fail "$1: the row's row_version reads '${STORE_RV}'"
}

# True when the scenario's tmux server holds a session named exactly <name>
# (asked with the real tmux).
has_session() {
    "${SCENARIO_REAL_TMUX}" has-session -t "=$1" 2> /dev/null
}

# True when the scenario's tmux server holds the session with id <$N>.
has_session_id() {
    "${SCENARIO_REAL_TMUX}" has-session -t "$1" 2> /dev/null
}

# True while the scenario's tmux server holds no session named exactly <name>.
session_gone() {
    ! has_session "$1"
}

# posts_of <key> <file>: write the posts on persona <key>'s channel to <file>
# and set POSTS to them (one element per post, in record order).
posts_of() {
    slack_posts "${PERSONA_CHANNEL[$1]}" > "$2"
    POSTS=()
    mapfile -d '' -t POSTS < "$2"
}

# post_count <key>: print how many posts persona <key>'s channel holds.
post_count() {
    posts_of "$1" "${SCENARIO_ROOT}/posts-count.bin"
    echo "${#POSTS[@]}"
}

# posts_holding <key> <from-index> <text>: set HOLDING to the posts on
# persona <key>'s channel from index <from-index> on that hold <text>.
posts_holding() {
    local post i
    posts_of "$1" "${SCENARIO_ROOT}/posts-holding.bin"
    HOLDING=()
    for (( i = $2; i < ${#POSTS[@]}; i++ )); do
        post="${POSTS[i]}"
        [[ "${post}" != *"$3"* ]] || HOLDING+=("${post}")
    done
}

# posts_holding_at_least <key> <from-index> <text> <n>: true once at least
# <n> posts from <from-index> on hold <text>.
posts_holding_at_least() {
    posts_holding "$1" "$2" "$3"
    (( ${#HOLDING[@]} >= $4 ))
}

# split_on <text> <separator>: set PARTS to <text>'s parts between the
# <separator>s.
split_on() {
    local rest="$1" sep="$2"
    PARTS=()
    while [[ "${rest}" == *"${sep}"* ]]; do
        PARTS+=("${rest%%"${sep}"*}")
        rest="${rest#*"${sep}"}"
    done
    PARTS+=("${rest}")
}

# check_cadence <step> <previous-us> <status-us> <call-us> [<call>]: fail
# unless the round's status comes at least one interval after <previous-us>
# and within the interval plus SETTLE_S, and its call (<call>, default
# `resume`) within SETTLE_S of its status.
check_cadence() {
    local step="$1" gap call="${5:-resume}"
    gap=$(( $3 - $2 ))
    (( gap >= INTERVAL_US )) \
        || fail "${step}: the round's status came $(secs_of "${gap}") s after the previous point, less than the ${INTERVAL_S} s interval"
    (( gap <= INTERVAL_US + SETTLE_S * 1000000 )) \
        || fail "${step}: the round's status came $(secs_of "${gap}") s after the previous point, more than the ${INTERVAL_S} s interval plus the ${SETTLE_S} s settle"
    (( $4 - $3 <= SETTLE_S * 1000000 )) \
        || fail "${step}: the round's ${call} came $(secs_of $(( $4 - $3 ))) s after its status, more than the ${SETTLE_S} s settle"
    echo "${TEST_NAME}: ${step}: status $(secs_of "${gap}") s after the previous point, ${call} $(secs_of $(( $4 - $3 ))) s after it"
}

# round_call_is <call> <verb> <args>: true when a CSCB call of <verb> with
# the arguments <args> (a reader row's `printf %q`-quoted words) is the
# re-check call <call> (RECHECK_CALL_RESUME: a `resume`;
# RECHECK_CALL_PLAIN_SPAWN: a `spawn` with no `--reuse-finished`;
# RECHECK_CALL_REUSE_SPAWN: a `spawn` carrying `--reuse-finished`, read from
# the agent-director shim's argv).
round_call_is() {
    case "$1" in
        "${CALL_PROBE}") [[ "$2" == read-pane && " $3 " == *" --n-lines 1 "* ]] ;;
        "${CALL_RESUME}") [[ "$2" == resume ]] ;;
        "${CALL_PLAIN_SPAWN}") [[ "$2" == spawn && " $3 " != *" --reuse-finished "* ]] ;;
        "${CALL_REUSE_SPAWN}") [[ "$2" == spawn && " $3 " == *" --reuse-finished "* ]] ;;
        *) fail "round_call_is: '$1' is not a re-check call this script reads" ;;
    esac
}

# latch_rounds <step> <instance-id> <call> <from-mark>: the re-check rounds
# of a persona latched with the re-check call <call> (as round_call_is reads
# it), from reader (`ad_cscb_calls`): its CSCB-parented calls after
# <from-mark> must be, in log order, one `status` then one <call> per round,
# with one fresh provenance `get` immediately before a `resume` and no other
# call; fails otherwise. Prints one line per round,
# `<status-pos> <status-us> <call-pos> <call-us>`; a last `status` with no
# <call> after it yet (a round in flight) is printed as
# `<status-pos> <status-us> - -`.
latch_rounds() {
    local step="$1" id="$2" call="$3" from="$4" rows pos time verb args us want=status s_pos="" s_us="" shape="one status then one $3"
    [[ "${call}" != "${CALL_RESUME}" ]] || shape="one status then one get then one ${call}"
    rows="$(ad_cscb_calls "${id}" "${from}")" || exit 1
    [[ -n "${rows}" ]] || return 0
    while IFS=$'\t' read -r pos time _ verb _ args; do
        if [[ "${want}" == status && "${verb}" == status ]]; then
            s_pos="${pos}"
            s_us="$(us_of "${time}")" || exit 1
            want="${call}"
            [[ "${call}" != "${CALL_RESUME}" ]] || want=get
        elif [[ "${want}" == get && "${verb}" == get ]]; then
            want="${call}"
        elif [[ "${want}" == "${call}" ]] && round_call_is "${call}" "${verb}" "${args}"; then
            us="$(us_of "${time}")" || exit 1
            printf '%s %s %s %s\n' "${s_pos}" "${s_us}" "${pos}" "${us}"
            want=status
        else
            sed 's/^/  | /' <<< "${rows}" >&2
            fail "${step}: CSCB call ${verb} of ${id} at shim line ${pos}, where a round's ${want} belongs (a round is ${shape}, and nothing else)"
        fi
    done <<< "${rows}"
    [[ "${want}" == status ]] || printf '%s %s - -\n' "${s_pos}" "${s_us}"
}

# s19_round_lines <key>: print persona <key>'s round lines (the server.log
# lines holding its round head) logged since its latch, that is after the
# first S19_ROUND_BASE of them, from one read of the log.
s19_round_lines() {
    H="${S19_ROUND_HEAD[$1]}" LC_ALL=C awk -v skip="${S19_ROUND_BASE[$1]}" 'index($0, ENVIRON["H"]) { if (++n > skip) print }' \
        "${SLACK_STATE_DIR}/server.log" || fail "s19_round_lines: awk could not read ${SLACK_STATE_DIR}/server.log"
}

# s19_settled <step> <key>: read persona <key>'s round lines since its latch
# (S19_SNAP_LINES), then its rounds of calls since its latch mark
# (latch_rounds, S19_SNAP_ROUNDS); true when no round is in flight and each
# round of calls has its round line. A round's line is logged once its call
# returned, so read in that order the lines never outnumber the rounds.
s19_settled() {
    local key="$2"
    S19_SNAP_LINES="$(s19_round_lines "${key}")" || exit 1
    S19_SNAP_ROUNDS="$(latch_rounds "$1" "${PERSONA_ID[${key}]}" "${S19_CALL[${key}]}" "${S19_LATCH_MARK[${key}]}")" || exit 1
    [[ "$(tail -n 1 <<< "${S19_SNAP_ROUNDS}")" != *" - -" ]] || return 1
    (( $(rows_count "${S19_SNAP_LINES}") == $(rows_count "${S19_SNAP_ROUNDS}") ))
}

# s19_settle <step> <key>: wait up to SETTLE_S for persona <key>'s rounds to
# settle (s19_settled); fail, showing them, when they do not.
s19_settle() {
    if ! _scenario_poll_until "${SETTLE_S}" s19_settled "$1" "$2"; then
        latch_lines_of "$2"
        sed 's/^/  | round: /' <<< "${S19_SNAP_ROUNDS}" >&2
        fail "$1: $2's rounds did not settle within ${SETTLE_S}s: $(rows_count "${S19_SNAP_LINES}") round line(s) since the latch, against the rounds of calls shown (a trailing '- -' is a status with no call after it)"
    fi
}

# store_rows_of <step> <instance-id>: print how many rows the store holds
# with <instance-id> (the harness's read-only store read, both guards first).
store_rows_of() {
    _scenario_store_read "$1" "SELECT COUNT(*) FROM spawns WHERE instance_id = '$2'"
}

# name_held_records <instance-id> <source> <row-result>: print the trail's
# ad.launch.name_held records of <instance-id> (`ad_trail_events`) whose
# source and row_result are the given ones, one JSON object per line.
name_held_records() {
    local out
    out="$(ad_trail_events ad.launch.name_held "$1")" || exit 1
    [[ -z "${out}" ]] || jq -c --arg s "$2" --arg r "$3" 'select(.source == $s and .row_result == $r)' <<< "${out}"
}

# name_held_tmux_marks <instance-id>: print the trail's ad.find_missing.tick
# records of <instance-id> that marked its row `missing` with reason
# `tmux_name_held`, one JSON object per line.
name_held_tmux_marks() {
    local out
    out="$(ad_trail_events ad.find_missing.tick "$1")" || exit 1
    [[ -z "${out}" ]] \
        || jq -c 'select(.reconciliation_reason == "tmux_name_held" and .new_state == "missing")' <<< "${out}"
}

# has_name_held_tmux_mark <instance-id>: true once such a record exists.
has_name_held_tmux_mark() {
    local marks
    marks="$(name_held_tmux_marks "$1")" || exit 1
    [[ -n "${marks}" ]]
}

# non_cscb_find_missing: print the agent-director shim's `find-missing` call
# lines whose parent is no CSCB process (the harness's, or any other's), over
# the whole log, with lib/scenario.sh's line readers.
non_cscb_find_missing() {
    local lines=() i
    _scenario_query_prep non_cscb_find_missing
    _scenario_read_log non_cscb_find_missing "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        if _scenario_role_at "${_L_PPID}" "${_L_US}"; then
            continue
        fi
        _scenario_decode_words
        _scenario_ad_verb
        if [[ "${_L_VERB}" == find-missing ]]; then
            printf '%s\n' "${lines[i]}"
        fi
    done
    return 0
}

# latch_lines_of <key>: print persona <key>'s conflict-latch server-log lines
# (its latch, clear and round lines), indented, on stderr (for a failure's
# diagnosis).
latch_lines_of() {
    grep -F -e "conflict-latch: persona=$1 " -e "conflict-latch: re-check of ${PERSONA_REF[$1]}" \
        "${SLACK_STATE_DIR}/server.log" | sed 's/^/  | /' >&2 || true
}

# now_ms: the time now, in milliseconds since the epoch.
now_ms() {
    date +%s%3N
}

# no_counted_failures <step> <key>...: server.log holds no counted
# launch-failure line (each of LAUNCH_FAILED_LINES followed by the key) for
# any <key>.
no_counted_failures() {
    local step="$1" key frag
    shift
    for key in "$@"; do
        for frag in "${LAUNCH_FAILED_LINES[@]}"; do
            expect_count "${frag}${key}" 0 "${step}: counted launch-failure lines of ${key}"
        done
    done
    echo "${TEST_NAME}: ${step}: no counted launch failure of $*"
}

# ---------------------------------------------------------------------------
# Values from the installed package
# ---------------------------------------------------------------------------

INTERVAL_MS="$(fmk_text LATCH_RECHECK_INTERVAL_MS)" || fail "setup: fmk-texts.ts could not print LATCH_RECHECK_INTERVAL_MS"
[[ "${INTERVAL_MS}" =~ ^[1-9][0-9]*$ ]] || fail "setup: LATCH_RECHECK_INTERVAL_MS is '${INTERVAL_MS}'"
INTERVAL_US=$(( INTERVAL_MS * 1000 ))
INTERVAL_S=$(( (INTERVAL_MS + 999) / 1000 ))
CASE_NO_VALID_ID="$(fmk_text LATCH_CASE_NO_VALID_ID)" || fail "setup: fmk-texts.ts could not print LATCH_CASE_NO_VALID_ID"
OP_RESUME="$(fmk_text REFUSED_OPERATION_RESUME)" || fail "setup: fmk-texts.ts could not print REFUSED_OPERATION_RESUME"
STEP_TABLE="$(fmk_text RECHECK_STEP_TABLE)" || fail "setup: fmk-texts.ts could not print RECHECK_STEP_TABLE"
CALL_PROBE="$(fmk_text RECHECK_CALL_PROBE)" || fail "setup: cannot read probe call"
CALL_RESUME="$(fmk_text RECHECK_CALL_RESUME)" || fail "setup: fmk-texts.ts could not print RECHECK_CALL_RESUME"
NO_VALID_ID_PHRASE="$(fmk_text CONFLICT_NO_VALID_ID_PHRASE)" || fail "setup: fmk-texts.ts could not print CONFLICT_NO_VALID_ID_PHRASE"
CONFLICT_HEAD="$(fmk_text CONFLICT_NOTICE_FIRST_LINE_HEAD)" || fail "setup: fmk-texts.ts could not print CONFLICT_NOTICE_FIRST_LINE_HEAD"
DESC_HEAD="$(fmk_text CONFLICT_NOTICE_DESCRIPTION_LINE_HEAD)" || fail "setup: fmk-texts.ts could not print CONFLICT_NOTICE_DESCRIPTION_LINE_HEAD"
DESC_TAIL="$(fmk_text CONFLICT_NOTICE_DESCRIPTION_LINE_TAIL)" || fail "setup: fmk-texts.ts could not print CONFLICT_NOTICE_DESCRIPTION_LINE_TAIL"
POINTER_LINE="$(fmk_text CONFLICT_NOTICE_POINTER_LINE)" || fail "setup: fmk-texts.ts could not print CONFLICT_NOTICE_POINTER_LINE"
HUMAN_LINE="$(fmk_text CONFLICT_NOTICE_HUMAN_ONLY_LINE)" || fail "setup: fmk-texts.ts could not print CONFLICT_NOTICE_HUMAN_ONLY_LINE"
RECOVERY_HEAD="$(fmk_text CONFLICT_RECOVERY_HEAD)" || fail "setup: fmk-texts.ts could not print CONFLICT_RECOVERY_HEAD"
NOTICE_SEP="$(fmk_text CONFLICT_NOTICE_LINE_SEPARATOR && printf x)" || fail "setup: fmk-texts.ts could not print CONFLICT_NOTICE_LINE_SEPARATOR"
NOTICE_SEP="${NOTICE_SEP%x}"
[[ -n "${NOTICE_SEP}" && -n "${CONFLICT_HEAD}" && -n "${POINTER_LINE}" && -n "${HUMAN_LINE}" && -n "${RECOVERY_HEAD}" ]] \
    || fail "setup: fmk-texts.ts printed an empty notice part"
(( INTERVAL_S > SETTLE_S )) || fail "setup: the ${SETTLE_S} s settle is not shorter than the ${INTERVAL_S} s re-check interval"
echo "${TEST_NAME}: re-check interval ${INTERVAL_MS} ms, settle ${SETTLE_S} s"

# Scenario 19's values.
CASE_LEFTOVER="$(fmk_text LATCH_CASE_LEFTOVER)" || fail "setup: fmk-texts.ts could not print LATCH_CASE_LEFTOVER"
CASE_ANOTHER_STORE="$(fmk_text LATCH_CASE_ANOTHER_STORE)" || fail "setup: fmk-texts.ts could not print LATCH_CASE_ANOTHER_STORE"
OP_PLAIN_SPAWN="$(fmk_text REFUSED_OPERATION_PLAIN_SPAWN)" || fail "setup: fmk-texts.ts could not print REFUSED_OPERATION_PLAIN_SPAWN"
OP_REUSE_SPAWN="$(fmk_text REFUSED_OPERATION_REUSE_SPAWN)" || fail "setup: fmk-texts.ts could not print REFUSED_OPERATION_REUSE_SPAWN"
ROW_NO_ROW="$(fmk_text LATCH_ROW_STATE_KIND_NO_ROW)" || fail "setup: fmk-texts.ts could not print LATCH_ROW_STATE_KIND_NO_ROW"
STEP_SPAWN_RETRY="$(fmk_text RECHECK_STEP_SPAWN_RETRY)" || fail "setup: fmk-texts.ts could not print RECHECK_STEP_SPAWN_RETRY"
CALL_PLAIN_SPAWN="$(fmk_text RECHECK_CALL_PLAIN_SPAWN)" || fail "setup: fmk-texts.ts could not print RECHECK_CALL_PLAIN_SPAWN"
CALL_REUSE_SPAWN="$(fmk_text RECHECK_CALL_REUSE_SPAWN)" || fail "setup: fmk-texts.ts could not print RECHECK_CALL_REUSE_SPAWN"
LEFTOVER_PHRASE="$(fmk_text CONFLICT_LEFTOVER_PHRASE)" || fail "setup: fmk-texts.ts could not print CONFLICT_LEFTOVER_PHRASE"
ANOTHER_STORE_PHRASE="$(fmk_text CONFLICT_ANOTHER_STORE_PHRASE)" || fail "setup: fmk-texts.ts could not print CONFLICT_ANOTHER_STORE_PHRASE"
STORE_MUST_NOT_END_LINE="$(fmk_text CONFLICT_NOTICE_ANOTHER_STORE_MUST_NOT_END_LINE)" \
    || fail "setup: fmk-texts.ts could not print CONFLICT_NOTICE_ANOTHER_STORE_MUST_NOT_END_LINE"
GRACE_MS="$(fmk_text adGraceMs)" || fail "setup: fmk-texts.ts could not print adGraceMs"
BOUND_MS="$(fmk_text adLaunchBoundMs)" || fail "setup: fmk-texts.ts could not print adLaunchBoundMs"
[[ "${GRACE_MS}" =~ ^[1-9][0-9]*$ && "${BOUND_MS}" =~ ^[1-9][0-9]*$ ]] \
    || fail "setup: G '${GRACE_MS}' ms and B '${BOUND_MS}' ms are not whole numbers"
[[ -n "${STORE_MUST_NOT_END_LINE}" ]] || fail "setup: fmk-texts.ts printed an empty must-not-be-ended line"
echo "${TEST_NAME}: G ${GRACE_MS} ms, B ${BOUND_MS} ms (agent-director's default settings)"

# The counted launch-failure lines' heads, each followed by the persona key
# (src/restart.ts: countLaunchFailure's lines from the restart work and from
# recordLaunchResultOutsideRestartWork, each a template literal). No export
# carries them, so each is first found, whole up to the key, in the installed
# package's src/restart.ts: a rewording fails here rather than leaving a zero
# count vacuous.
LAUNCH_FAILED_LINES=("[slack] Launch failed for persona=" "[slack] Session relaunch failed for persona=")
RESTART_SRC="${SCENARIO_REPO}/node_modules/claude-slack-channel-bots/src/restart.ts"
for frag in "${LAUNCH_FAILED_LINES[@]}"; do
    # shellcheck disable=SC2016 # `${key}` is the source's own text.
    grep -q -F -e "\`${frag}"'${key}' "${RESTART_SRC}" \
        || fail "setup: the installed ${RESTART_SRC} logs no counted launch-failure line '${frag}\${key}…'"
done

# Each latching persona's latch (scenario 4's `nolabel` and scenario 19's
# personas, one table entry each): its case, the operation the bring-up's
# refused launch was (and so the latch-set line's refused operation), the
# row state that line records (`nolabel`'s, its finished state, set in
# phase 2), its re-check rounds' step and call (one `status`, then that
# call; own-id uses its one-line pane probe), and the case phrase agent-director's description carries.
AD_STARTING_S="$(fmk_text DEFAULT_AD_SETTINGS tmux starting_session_seconds)" || fail "setup: cannot read AD starting bound"
[[ "${AD_STARTING_S}" =~ ^[1-9][0-9]*$ ]] || fail "setup: invalid AD starting bound"
AD_STARTING_MS=$(( AD_STARTING_S * 1000 ))
CASE_OWN_ID="$(fmk_text LATCH_CASE_OWN_ID)" || fail "setup: cannot read own-id case"
declare -A S19_CASE=([${S4_KEY}]="${CASE_NO_VALID_ID}" [${SCAN_KEY}]="${CASE_LEFTOVER}" [${ENV_KEY}]="${CASE_NO_VALID_ID}"
    [${STORE_KEY}]="${CASE_ANOTHER_STORE}" [${PEND_KEY}]="${CASE_OWN_ID}")
declare -A S19_OP=([${S4_KEY}]="${OP_RESUME}" [${SCAN_KEY}]="${OP_PLAIN_SPAWN}" [${ENV_KEY}]="${OP_PLAIN_SPAWN}"
    [${STORE_KEY}]="${OP_PLAIN_SPAWN}" [${PEND_KEY}]="${OP_REUSE_SPAWN}")
declare -A S19_REFUSED_CALL=([${S4_KEY}]="${CALL_RESUME}" [${SCAN_KEY}]="${CALL_PLAIN_SPAWN}" [${ENV_KEY}]="${CALL_PLAIN_SPAWN}"
    [${STORE_KEY}]="${CALL_PLAIN_SPAWN}" [${PEND_KEY}]="${CALL_REUSE_SPAWN}")
declare -A S19_LATCH_ROW=([${SCAN_KEY}]="${ROW_NO_ROW}" [${ENV_KEY}]=ended [${STORE_KEY}]=ended [${PEND_KEY}]=missing)
declare -A S19_STEP=([${S4_KEY}]="${STEP_TABLE}" [${SCAN_KEY}]="${STEP_SPAWN_RETRY}" [${ENV_KEY}]="${STEP_TABLE}"
    [${STORE_KEY}]="${STEP_TABLE}" [${PEND_KEY}]="${STEP_TABLE}")
declare -A S19_CALL=([${S4_KEY}]="${CALL_RESUME}" [${SCAN_KEY}]="${CALL_PLAIN_SPAWN}" [${ENV_KEY}]="${CALL_REUSE_SPAWN}"
    [${STORE_KEY}]="${CALL_REUSE_SPAWN}" [${PEND_KEY}]="${CALL_PROBE}")
declare -A S19_PHRASE=([${S4_KEY}]="${NO_VALID_ID_PHRASE}" [${SCAN_KEY}]="${LEFTOVER_PHRASE}" [${ENV_KEY}]="${NO_VALID_ID_PHRASE}"
    [${STORE_KEY}]="${ANOTHER_STORE_PHRASE}" [${PEND_KEY}]="this id's own abandoned launch")
# Filled in by the phases, by key: the seeded session's id and pane, the
# session name the latch quotes, the post count before phase 4, the latch's
# shim mark, refused call's time and row reads, the round lines, the rounds'
# progress, and the tmux shim mark right after the harness ended the session.
declare -A S19_SID=() S19_PANE=() S19_SESSION=() S19_POSTS_BEFORE=() S19_LATCH_MARK=() S19_LATCH_US=()
declare -A S19_LATCH_STATE=() S19_LATCH_RV=() S19_ROUND_HEAD=() S19_ROUND_REFUSED=() S19_ROUND_BASE=()
declare -A S19_REFUSED_BASE=() S19_ROUNDS=() S19_PREV_US=() S19_LAST_POS=() S19_CONNECTS=() S19_CONFLICTS=()
declare -A S19_END_TMUX_MARK=()
# s19_settled's last read: the round lines and the rounds of calls.
S19_SNAP_LINES=""
S19_SNAP_ROUNDS=""

# ---------------------------------------------------------------------------
# Phase 1: first life, for the personas that need a row
# ---------------------------------------------------------------------------

phase1_first_life() {
    local step="phase 1: first life" key ref calls rows
    for key in "${LIFE2_KEYS[@]}"; do
        prepare_persona "${key}"
    done
    write_personas_config "${LIFE1_KEYS[@]}"
    start_server --live
    LIFE1_PID="${SERVER_PID}"
    wait_for_count "${LIFE1_DONE}" 1 "${START_WAIT_S}" "${step}: the start pass never completed"
    expect_completion "${#LIFE1_KEYS[@]}" "${step}" "0 failed" "0 not brought up"
    for key in "${LIFE1_KEYS[@]}"; do
        ref="${PERSONA_REF[${key}]}"
        wait_row "${step}: ${key}'s report-in" "${REPORT_WAIT_S}" "${PERSONA_ID[${key}]}" waiting
        [[ -n "${ROW_SID}" ]] || fail "${step}: the live row ${PERSONA_ID[${key}]} has no session_id"
        [[ -n "${ROW_SESSION}" ]] || fail "${step}: the live row ${PERSONA_ID[${key}]} names no tmux session"
        PERSONA_SID[${key}]="${ROW_SID}"
        PERSONA_SESSION[${key}]="${ROW_SESSION}"
        wait_for_count "[slack] Session connected: persona ${ref}" 1 "${CONNECT_WAIT_S}" \
            "${step}: the server never registered the stub's session as ${key}'s"
        calls="$(ad_cscb_calls "${PERSONA_ID[${key}]}")"
        rows="$(server_rows "${LIFE1_PID}" "$(verb_rows send-keys "${calls}")")"
        (( $(rows_count "${rows}") == 0 )) || fail "${step}: automatic startup keys reached ${PERSONA_ID[${key}]}"
        echo "${TEST_NAME}: ${step}: ${PERSONA_ID[${key}]} reads waiting, session_id ${ROW_SID}, session ${ROW_SESSION}"
    done
}

# ---------------------------------------------------------------------------
# Phase 2: stop --stop-bots, each row left as its leg needs it
# ---------------------------------------------------------------------------

# Scenario 4 [harness]: the human ends the worker as a human ends Claude
# Code (the stub's exit line), so agent-director marks the row ended.
s4_human_exit() {
    local step="phase 2: ${S4_KEY}'s worker ended by hand" id="${PERSONA_ID[${S4_KEY}]}" session="${PERSONA_SESSION[${S4_KEY}]}"
    S4_EXIT_MARK="$(ad_shim_mark)"
    "${SCENARIO_REAL_TMUX}" send-keys -t "=${session}:" -l __CSCB_TEST_EXIT__ \
        || fail "${step}: could not type the stub's exit line into ${session}"
    "${SCENARIO_REAL_TMUX}" send-keys -t "=${session}:" Enter \
        || fail "${step}: could not send Enter into ${session}"
    wait_row "${step}" "${EXIT_WAIT_S}" "${id}" ended missing
    wait_until "${EXIT_WAIT_S}" "${step}: session ${session} is still there after the worker's exit" session_gone "${session}"
    echo "${TEST_NAME}: ${step}: ${id} reads ${ROW_STATE}; ${session} is gone"
}

phase2_stop_bots() {
    local step="phase 2: stop --stop-bots" id rows n verb
    s4_human_exit
    stop_server --stop-bots
    sed "s/^/${TEST_NAME}: ${step}: stop said: /" "${STOP_OUT}"
    # Scenario 4: the row stays finished, with its session id, and nothing
    # relaunched it after the exit (the disconnect's restart never ran).
    id="${PERSONA_ID[${S4_KEY}]}"
    row_reads "${step}" "${id}" ended missing || fail "${step}: ${id} reads '${ROW_STATE}', not ended or missing"
    [[ "${ROW_SID}" == "${PERSONA_SID[${S4_KEY}]}" ]] \
        || fail "${step}: ${id}'s session_id is '${ROW_SID}', not ${PERSONA_SID[${S4_KEY}]}"
    ! has_session "${PERSONA_SESSION[${S4_KEY}]}" || fail "${step}: session ${PERSONA_SESSION[${S4_KEY}]} is there"
    rows="$(ad_cscb_calls "${id}" "${S4_EXIT_MARK}")"
    echo "${TEST_NAME}: ${step}: CSCB calls of ${id} after the exit (recorded, not asserted): $(field_of 4 "${rows}" | tr '\n' ' ')"
    for verb in resume spawn; do
        n="$(rows_count "$(verb_rows "${verb}" "${rows}")")"
        (( n == 0 )) || fail "${step}: ${n} CSCB ${verb} call(s) of ${id} after the worker's exit"
    done
    S4_FINISHED_STATE="${ROW_STATE}"
    S19_LATCH_ROW[${S4_KEY}]="${S4_FINISHED_STATE}"
    echo "${TEST_NAME}: ${step}: ${id} reads ${ROW_STATE} with session_id ${ROW_SID}"
    s19_pend_stopped
}

# Scenario 19, the `pending` variant: the teardown ended the persona's
# worker's session; its row keeps its session_id (its state is
# recorded, not asserted: the teardown's `kill` changes no row's state).
s19_pend_stopped() {
    local step="phase 2: ${PEND_KEY}'s worker ended by the teardown" id="${PERSONA_ID[${PEND_KEY}]}" session="${PERSONA_SESSION[${PEND_KEY}]}"
    [[ "${session}" == "${PERSONA_NAMED[${PEND_KEY}]}" ]] \
        || fail "${step}: the row records session '${session}', not ${PERSONA_NAMED[${PEND_KEY}]}"
    wait_until "${EXIT_WAIT_S}" "${step}: session ${session} is still there after stop --stop-bots" session_gone "${session}"
    read_row "${step}" "${id}"
    [[ -n "${ROW_STATE}" && "${ROW_SID}" == "${PERSONA_SID[${PEND_KEY}]}" ]] \
        || fail "${step}: ${id} reads '${ROW_STATE}' with session_id '${ROW_SID}', not its first life's ${PERSONA_SID[${PEND_KEY}]}"
    echo "${TEST_NAME}: ${step}: ${session} is gone; ${id} reads ${ROW_STATE} (recorded, not asserted)"
}

# ---------------------------------------------------------------------------
# Phase 3: harness seeding, with the server stopped
# ---------------------------------------------------------------------------

# Scenario 4 [harness]: a session with no label holds the row's name. Its
# session id, its one window's id and its pane are recorded.
s4_seed() {
    local step="phase 3: ${S4_KEY}'s name held" id="${PERSONA_ID[${S4_KEY}]}" session="${PERSONA_SESSION[${S4_KEY}]}"
    [[ -z "$(server_pid)" ]] || fail "${step}: a server is running"
    seed_unlabelled -c "${PERSONA_WORK[${S4_KEY}]}" "${session}" sleep 86400 > "${SCENARIO_ROOT}/s4-seed.out"
    S19_SID[${S4_KEY}]="${SEEDED_SESSION_ID}"
    S19_PANE[${S4_KEY}]="${SEEDED_PANE_ID}"
    [[ "${S19_SID[${S4_KEY}]}" =~ ^\$[0-9]+$ && "${S19_PANE[${S4_KEY}]}" =~ ^%[0-9]+$ ]] \
        || fail "${step}: the seeded session is '${S19_SID[${S4_KEY}]}', pane '${S19_PANE[${S4_KEY}]}'"
    S4_SEEDED_WINDOW="$("${SCENARIO_REAL_TMUX}" list-windows -t "${S19_SID[${S4_KEY}]}" -F '#{window_id}')" \
        || fail "${step}: tmux lists no window of the seeded session ${S19_SID[${S4_KEY}]}"
    [[ "${S4_SEEDED_WINDOW}" =~ ^@[0-9]+$ ]] \
        || fail "${step}: the seeded session ${S19_SID[${S4_KEY}]}'s windows are '${S4_SEEDED_WINDOW//$'\n'/ }', not one window id"
    row_reads "${step}" "${id}" "${S4_FINISHED_STATE}" || fail "${step}: ${id} reads '${ROW_STATE}', not ${S4_FINISHED_STATE}"
    echo "${TEST_NAME}: ${step}: ${session} (${S19_SID[${S4_KEY}]}, window ${S4_SEEDED_WINDOW}, pane ${S19_PANE[${S4_KEY}]}) has no label; ${id} reads ${ROW_STATE}"
}

# Scenario 19 [harness]: s19_seed <key> <seed helper>: the helper seeds a
# session named as the persona's launches name theirs, in its working
# directory, its pane running `sleep`; the session's id and pane are
# recorded. With no row for the id (every variant but `pending`), the
# harness's store read finds none.
s19_seed() {
    local key="$1" helper="$2" step id session rows
    step="phase 3: ${key}'s name held (${helper})"
    id="${PERSONA_ID[${key}]}"
    session="${PERSONA_NAMED[${key}]}"
    [[ -z "$(server_pid)" ]] || fail "${step}: a server is running"
    "${helper}" -c "${PERSONA_WORK[${key}]}" "${session}" "${id}" sleep 86400 > "${SCENARIO_ROOT}/s19-${key}-seed.out"
    S19_SID[${key}]="${SEEDED_SESSION_ID}"
    S19_PANE[${key}]="${SEEDED_PANE_ID}"
    [[ "${S19_SID[${key}]}" =~ ^\$[0-9]+$ && "${S19_PANE[${key}]}" =~ ^%[0-9]+$ ]] \
        || fail "${step}: the seeded session is '${S19_SID[${key}]}', pane '${S19_PANE[${key}]}'"
    if [[ "${key}" != "${PEND_KEY}" ]]; then
        rows="$(store_rows_of "${step}" "${id}")" || exit 1
        [[ "${rows}" == 0 ]] || fail "${step}: the store holds ${rows} row(s) with id ${id}, not none"
    fi
    echo "${TEST_NAME}: ${step}: ${session} (${S19_SID[${key}]}, pane ${S19_PANE[${key}]}${SEEDED_TOKEN:+, token ${SEEDED_TOKEN}}${SEEDED_STORE_ID:+, store ${SEEDED_STORE_ID}})"
}

# Scenario 19, the `pending` variant [harness]: the leftover, then
# scenario 19 statement makes the persona's row `pending` beside it, with a
# launch start and a launch token other than the leftover's, and then
# s19_pend_no_session clears the row's session_id. Records the launch
# start (PEND_LAUNCH_MS).
s19_abandoned_session_ready() {
    (( $(now_ms) >= $1 * 1000 + AD_STARTING_MS ))
}

s19_seed_pending() {
    local step="phase 3: ${PEND_KEY}'s row pending beside a leftover" id="${PERSONA_ID[${PEND_KEY}]}" token json
    s19_seed "${PEND_KEY}" seed_leftover
    PEND_LEFTOVER_TOKEN="${SEEDED_TOKEN}"
    PEND_LEFTOVER_STORE_ID="${SEEDED_STORE_ID}"
    # AD 0.12 treats no recorded server/pane as an abandoned launch, not
    # an ordinary leftover. Before that bound it refuses transiently; afterward it emits
    # the own-abandoned-launch conflict. Age the real session before the
    # pending-row scenario so its first recovery is deterministically CONFLICT.
    local created
    created="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${S19_SID[${PEND_KEY}]}" '#{session_created}')"
    [[ "${created}" =~ ^[0-9]+$ ]] || fail "${step}: invalid session creation time"
    wait_until "$(( AD_STARTING_S + SETTLE_S ))" "${step}: abandoned session must reach AD's starting bound" \
        s19_abandoned_session_ready "${created}"
    token="$(ad_store_seed_pending "${id}" "${SEEDED_TOKEN}")" || exit 1
    PEND_LAUNCH_TOKEN="${token}"
    json="$(ad_store_row "${id}")" || exit 1
    PEND_LAUNCH_MS="$(jq -r '.[0].launch_started_at' <<< "${json}")"
    [[ "${PEND_LAUNCH_MS}" =~ ^[0-9]+$ ]] || fail "${step}: the row's launch_started_at reads '${PEND_LAUNCH_MS}'"
    [[ "$(jq -r '.[0].state' <<< "${json}")" == pending && "$(jq -r '.[0].launch_token' <<< "${json}")" == "${token}" ]] \
        || fail "${step}: the row does not read pending with launch token ${token}: ${json}"
    [[ "${token}" != "${SEEDED_TOKEN}" ]] || fail "${step}: the row's launch token is the leftover's"
    # statement keeps the first life's session_id; the launch it
    # seeds recorded none, so s19_pend_no_session clears it.
    [[ "$(jq -r '.[0].session_id // ""' <<< "${json}")" == "${PERSONA_SID[${PEND_KEY}]}" ]] \
        || fail "${step}: after E39's statement the row's session_id is not its first life's ${PERSONA_SID[${PEND_KEY}]}"
    s19_pend_no_session "${step}" "${id}"
    PEND_SEED_ROW="$(ad_store_row "${id}" | jq -c '.[0]')" || exit 1
    echo "${TEST_NAME}: ${step}: ${id} pending with no session_id, launch start ${PEND_LAUNCH_MS} ms, token ${token}; the leftover's token ${SEEDED_TOKEN}"
}

# s19_pend_no_session <step> <instance-id> [harness]: the seeded `pending`
# row is a spawn whose process stopped before its create, so its launch
# recorded no Claude session: one `ad_store_edit` UPDATE (container only;
# lib/scenario.sh's store-statement rules) sets session_id NULL and
# advances row_version by one, naming the row by its id, its `pending` state
# and its row_version as read just before; the store read after it shows
# those two columns changed and every other as the seed set it. With no
# session_id, the restart path's decision on the row once it reads
# `missing` is a reuse spawn.
s19_pend_no_session() {
    local step="$1: session_id cleared" id="$2" before after rv out
    before="$(ad_store_row "${id}")" || exit 1
    rv="$(jq -r '.[0].row_version' <<< "${before}")"
    [[ "${rv}" =~ ^[0-9]+$ ]] || fail "${step}: the row's row_version reads '${rv}'"
    out="$(ad_store_edit "UPDATE spawns SET session_id = NULL, row_version = row_version + 1 WHERE instance_id = '${id}' AND state = 'pending' AND row_version = ${rv} RETURNING instance_id")" \
        || exit 1
    [[ "${out}" == "${id}" ]] || fail "${step}: the row is no longer pending at row_version ${rv}, and the edit wrote nothing"
    after="$(ad_store_row "${id}")" || exit 1
    _scenario_row_diff_check "${step}" "${before}" "${after}" "{\"session_id\": null, \"row_version\": $(( rv + 1 ))}"
}

phase3_seed() {
    s4_seed
    s19_seed "${SCAN_KEY}" seed_leftover
    s19_seed "${ENV_KEY}" seed_env_only
    s19_seed "${STORE_KEY}" seed_other_store
    s19_seed_pending
}

# ---------------------------------------------------------------------------
# Phase 4: second life, every persona configured
# ---------------------------------------------------------------------------

# Scenario 4: no tmux command CSCB caused acted on the seeded session (by its
# session id, its window id, its pane id or its name) up to the harness's end
# of it (once the scenario's tmux server has no session left it exits, and
# the next server numbers its sessions, windows and panes from $0, @0 and %0
# again, so the window runs from the second life's start to that end).
# Positive control: such commands act on the resumed session after the end.
s4_untouched() {
    local step="phase 4: ${S4_KEY}'s seeded session untouched" session="${PERSONA_SESSION[${S4_KEY}]}"
    local end_mark="${S19_END_TMUX_MARK[${S4_KEY}]}" ids found target control="" resumed_sid resumed_window resumed_pane
    for target in "${S19_SID[${S4_KEY}]}" "${S4_SEEDED_WINDOW}" "${S19_PANE[${S4_KEY}]}" "${session}"; do
        found="$(tmux_shim_targets "${target}" "${LIFE2_TMUX_MARK}" "${end_mark}")"
        [[ -z "${found}" ]] || { sed 's/^/  | /' <<< "${found}" >&2; fail "${step}: tmux shim line(s) act on ${target} while the seeded session held ${session}"; }
    done
    # An explicit outcome-only AD probe supplies the reader's positive control.
    mkdir -p "${SCENARIO_ROOT}/reader-control-tmux"
    cscb_run env "CSCB_PKG_DIR=${CSCB_PKG_DIR}" "DRIVER_PERSONA=${PERSONA_NAME[${S4_KEY}]}" \
        "DRIVER_PERSONA_CHANNEL=${PERSONA_CHANNEL[${S4_KEY}]}" "DRIVER_WORKING_DIRECTORY=${PERSONA_WORK[${S4_KEY}]}" \
        "DRIVER_OTHER_TMUX_TMPDIR=${SCENARIO_ROOT}/reader-control-tmux" \
        bun --no-install "${SCENARIO_FIXTURES}/fmk-driver.ts" read-pane-other-tmux-tmpdir \
        > "${SCENARIO_ROOT}/reader-control.out" 2> "${SCENARIO_ROOT}/reader-control.err" \
        || fail "${step}: the explicit outcome probe failed"
    ids="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${session}:" '#{session_id} #{window_id} #{pane_id}')" \
        || fail "${step}: tmux gives no ids for the resumed ${session}"
    read -r resumed_sid resumed_window resumed_pane <<< "${ids}"
    [[ "${resumed_sid}" =~ ^\$[0-9]+$ && "${resumed_window}" =~ ^@[0-9]+$ && "${resumed_pane}" =~ ^%[0-9]+$ ]] \
        || fail "${step}: tmux gives '${ids}' for the resumed ${session}, not a session, window and pane id"
    for target in "${session}" "${resumed_sid}" "${resumed_window}" "${resumed_pane}"; do
        found="$(tmux_shim_targets "${target}" "${end_mark}")"
        [[ -z "${found}" ]] || control+="${target}: $(field_of 4 "${found}" | sort | uniq -c | tr -s ' \n' ' ')"
    done
    [[ -n "${control}" ]] \
        || fail "${step}: positive control: tmux_shim_targets finds no command acting on the resumed ${session}, ${resumed_sid}, ${resumed_window} or ${resumed_pane}"
    echo "${TEST_NAME}: ${step}: tmux commands acting on the resumed session: ${control}"
}

# ---------------------------------------------------------------------------
# Scenario 19's legs (phase 4, and phase 5's restart leg)
# ---------------------------------------------------------------------------

# posts_since <key> <from-index>: print how many posts persona <key>'s channel
# holds from index <from-index> on.
posts_since() {
    local n
    n="$(post_count "$1")" || exit 1
    echo $(( n - $2 ))
}

# s19_check_notice <step> <key> <session> <from-index>: exactly one post on
# persona <key>'s channel from <from-index> on holds the CONFLICT notice head,
# and its lines are, in the contract order: the persona prefix and the first
# line for the persona's case quoting <session>; the description line (head
# and tail as printed, holding the case's phrase and <session>); for
# "another agent-director store", its must-not-be-ended line; the pointer
# line; the list line for <session>; the human-only line. Every line but the
# description line equals its printed line, so the post names no command.
s19_check_notice() {
    local step="$1" key="$2" session="$3" from="$4" lcase notice prefix first list desc i bad=0 expected=()
    lcase="${S19_CASE[${key}]}"
    wait_until "${NOTICE_WAIT_S}" "${step}: no CONFLICT notice on ${PERSONA_CHANNEL[${key}]}" \
        posts_holding_at_least "${key}" "${from}" "${CONFLICT_HEAD}" 1
    posts_holding "${key}" "${from}" "${CONFLICT_HEAD}"
    (( ${#HOLDING[@]} == 1 )) \
        || fail "${step}: ${#HOLDING[@]} posts on ${PERSONA_CHANNEL[${key}]} hold the CONFLICT notice head, not one"
    notice="${HOLDING[0]}"
    prefix="$(fmk_text personaNoticePrefix "${PERSONA_NAME[${key}]}")" || fail "${step}: fmk-texts.ts could not print personaNoticePrefix"
    first="$(fmk_text conflictNoticeFirstLine "${lcase}" "${session}")" || fail "${step}: fmk-texts.ts could not print conflictNoticeFirstLine"
    list="$(fmk_text conflictNoticeListLine "${session}")" || fail "${step}: fmk-texts.ts could not print conflictNoticeListLine"
    expected=("${prefix}${first}" "${DESC_HEAD}…${DESC_TAIL}")
    if [[ "${lcase}" == "${CASE_ANOTHER_STORE}" ]]; then
        expected+=("${STORE_MUST_NOT_END_LINE}")
    fi
    expected+=("${POINTER_LINE}" "${list}" "${HUMAN_LINE}")
    split_on "${notice}" "${NOTICE_SEP}"
    (( ${#PARTS[@]} == ${#expected[@]} )) || bad=1
    for (( i = 0; i < ${#expected[@]} && i < ${#PARTS[@]}; i++ )); do
        if (( i != 1 )) && [[ "${PARTS[i]}" != "${expected[i]}" ]]; then
            bad=1
        fi
    done
    if (( bad )); then
        printf '  | posted:   %q\n' "${notice}" >&2
        for i in "${!expected[@]}"; do
            printf '  | expected line %d: %q\n' "$(( i + 1 ))" "${expected[i]}" >&2
        done
        fail "${step}: the CONFLICT notice's lines are not, in order, the prefix and first line, the description line,$( [[ "${lcase}" != "${CASE_ANOTHER_STORE}" ]] || printf ' the must-not-be-ended line,') the pointer line, the list line and the human-only line"
    fi
    desc="${PARTS[1]}"
    [[ "${desc}" == "${DESC_HEAD}"*"${DESC_TAIL}" ]] || fail "${step}: the notice's second line is not a description line: ${desc}"
    desc="${desc#"${DESC_HEAD}"}"
    desc="${desc%"${DESC_TAIL}"}"
    [[ "${desc}" == *"${S19_PHRASE[${key}]}"* ]] || fail "${step}: agent-director's description does not say '${S19_PHRASE[${key}]}': ${desc}"
    [[ "${desc}" == *"${session}"* ]] || fail "${step}: agent-director's description does not name ${session}: ${desc}"
    echo "${TEST_NAME}: ${step}: one CONFLICT notice; agent-director said: ${desc}"
}

# s19_scan_trail <step> [<want>]: the scan-refusal persona's trail. The
# ad.launch.name_held records of its id with row_result `not_inserted` (source
# `ad_spawn`, launch `spawn`; agent-director 0.11.0 pkg/api/name_held_trail.go)
# number <want> (default: CSCB's `spawn` calls of the id since the second
# life began, every one a plain spawn the scan refused), and each names the
# persona's session name and the seeded leftover's tmux id. The session the
# latch quotes is read from them (S19_SESSION), never from the capped post.
s19_scan_trail() {
    local step="$1" id="${PERSONA_ID[${SCAN_KEY}]}" recs n calls spawns want named
    recs="$(name_held_records "${id}" ad_spawn not_inserted)" || exit 1
    n="$(rows_count "${recs}")"
    calls="$(ad_cscb_calls "${id}" "${LIFE2_MARK}")" || exit 1
    spawns="$(rows_count "$(verb_rows spawn "${calls}")")"
    want="${2:-${spawns}}"
    (( n == want )) \
        || fail "${step}: ${n} ad.launch.name_held record(s) of ${id} with row_result not_inserted, not ${want} (CSCB made ${spawns} spawn(s) of it since the second life began)"
    (( n > 0 )) || fail "${step}: no ad.launch.name_held record of ${id} with row_result not_inserted"
    named="$(jq -r '"\(.tmux_session_name) \(.tmux_session_id) \(.launch)"' <<< "${recs}" | sort -u)"
    [[ "${named}" == "${PERSONA_NAMED[${SCAN_KEY}]} ${S19_SID[${SCAN_KEY}]} spawn" ]] \
        || fail "${step}: the not_inserted records name '${named//$'\n'/; }', not ${PERSONA_NAMED[${SCAN_KEY}]} ${S19_SID[${SCAN_KEY}]} spawn"
    S19_SESSION[${SCAN_KEY}]="$(tail -n 1 <<< "${recs}" | jq -r '.tmux_session_name')"
    echo "${TEST_NAME}: ${step}: ${n} not_inserted record(s) of ${id}, naming ${S19_SESSION[${SCAN_KEY}]} (${S19_SID[${SCAN_KEY}]})"
}

# The pre-0.18 check retains its original strict trail contract. Modern AD
# also checks rows during reads; its recovery audit can be lost on exit.
s19_pending_trail_marked() {
    local step="phase 4: ${PEND_KEY}'s row marked missing" id="${PERSONA_ID[${PEND_KEY}]}" session="${PERSONA_NAMED[${PEND_KEY}]}"
    local deadline_ms timeout_s marks ts tick_ms recs named fm pos time us found="" other calls n verb role
    deadline_ms=$(( PEND_LAUNCH_MS + BOUND_MS + SETTLE_S * 1000 ))
    timeout_s=$(( (deadline_ms - $(now_ms)) / 1000 + 1 ))
    (( timeout_s > 0 )) || timeout_s=1
    if ! _scenario_poll_until "${timeout_s}" has_name_held_tmux_mark "${id}"; then
        latch_lines_of "${PEND_KEY}"
        fail "${step}: no ad.find_missing.tick record marked ${id} missing with reason tmux_name_held within B plus the settle (${BOUND_MS} ms + ${SETTLE_S} s) of its launch start"
    fi
    marks="$(name_held_tmux_marks "${id}")" || exit 1
    n="$(rows_count "${marks}")"
    (( n == 1 )) || fail "${step}: ${n} tmux_name_held marks of ${id}, not one"
    [[ "$(jq -r '"\(.prior_state) \(.tmux_session_name)"' <<< "${marks}")" == "pending ${session}" ]] \
        || fail "${step}: the mark is not of a pending row named ${session}: ${marks}"
    ts="$(jq -r '.ts // ""' <<< "${marks}")" || fail "${step}: jq could not read the mark: ${marks}"
    [[ -n "${ts}" ]] || fail "${step}: the mark has no ts: ${marks}"
    tick_ms="$(date -u -d "${ts}" +%s%3N)" || fail "${step}: the mark's ts does not read as a time: ${marks}"
    (( tick_ms >= PEND_LAUNCH_MS + GRACE_MS )) \
        || fail "${step}: the row was marked $(( tick_ms - PEND_LAUNCH_MS )) ms after its launch start, before G (${GRACE_MS} ms)"
    (( tick_ms <= deadline_ms )) \
        || fail "${step}: the row was marked $(( tick_ms - PEND_LAUNCH_MS )) ms after its launch start, later than B plus the settle"
    recs="$(name_held_records "${id}" ad_find_missing marked_missing)" || exit 1
    n="$(rows_count "${recs}")"
    (( n == 1 )) || fail "${step}: ${n} ad.launch.name_held records of ${id} from ad_find_missing with row_result marked_missing, not one"
    named="$(jq -r '"\(.tmux_session_name) \(.tmux_session_id)"' <<< "${recs}")"
    [[ "${named}" == "${session} ${S19_SID[${PEND_KEY}]}" ]] \
        || fail "${step}: the find-missing record names '${named}', not the leftover ${session} ${S19_SID[${PEND_KEY}]}"
    S19_SESSION[${PEND_KEY}]="$(jq -r '.tmux_session_name' <<< "${recs}")"
    # The mark is a CSCB call's, and no other process ran a find-missing. Up
    # to 0.17 only find-missing marks rows: a CSCB find-missing call started
    # at or before the mark. From 0.18.0 a read checks the rows it selects
    # too: every call at or before the mark that could have made it (by the
    # tick's source) is CSCB's.
    if ad_release_at_least 0.18.0; then
        fm="$(ad_mark_caller "${marks}" "${LIFE2_MARK}")" || fail "${step}: no agent-director call at or before the mark could have made it: ${marks}"
        while IFS=$'\t' read -r pos time _ verb role; do
            [[ "${role}" == cscb ]] || fail "${step}: a call that could have made the mark (shim line ${pos}, ${verb} at ${time}) is not CSCB's"
            found+="${found:+ or }${pos} (${verb})"
        done <<< "${fm}"
    else
        fm="$(ad_cscb_verb_between find-missing "${LIFE2_MARK}" -)"
        while IFS=$'\t' read -r pos time _; do
            [[ -n "${pos}" ]] || continue
            us="$(us_of "${time}")"
            if (( us / 1000 <= tick_ms )); then
                found="${pos}"
            fi
        done <<< "${fm}"
        [[ -n "${found}" ]] || fail "${step}: no CSCB find-missing call at or before the mark"
    fi
    other="$(non_cscb_find_missing)"
    [[ -z "${other}" ]] || { sed 's/^/  | /' <<< "${other}" >&2; fail "${step}: a find-missing call whose parent is not a CSCB process"; }
    calls="$(ad_cscb_calls "${id}" "${LIFE2_MARK}")"
    n="$(rows_count "$(verb_rows kill "${calls}")")"
    (( n == 0 )) || fail "${step}: ${n} CSCB kill call(s) of ${id}"
    echo "${TEST_NAME}: ${step}: marked $(( tick_ms - PEND_LAUNCH_MS )) ms after its launch start (G ${GRACE_MS} ms, B ${BOUND_MS} ms), naming ${S19_SESSION[${PEND_KEY}]} (${S19_SID[${PEND_KEY}]}); CSCB find-missing at shim line ${found}"
}

# Passive polling must precede the verifier's active get: get can mark a
# pending row itself. Retain the snapshot and cut in this shell.
s19_pending_store_missing() {
    S19_PENDING_PASSIVE_ROW="$(ad_store_peek "$1")" || exit 1
    jq -e '.state == "missing"' <<< "${S19_PENDING_PASSIVE_ROW}" > /dev/null
}

s19_pending_confirmation() {
    local row="$1" step="$2" deadline="$3" id="${PERSONA_ID[${PEND_KEY}]}" ts
    jq -e --arg id "${id}" --arg session "${PERSONA_NAMED[${PEND_KEY}]}" '
        type == "object" and .instance_id == $id and .state == "missing" and
        .tmux_session_name == $session and
        ((has("session_id") | not) or .session_id == "") and
        (has("launch_started_at") | not) and
        .confirmations.state.status == "confirmed" and
        .confirmations.state.source == "tmux" and .confirmations.state.reason == null and
        (.confirmations.state | has("reason") and has("confirmed_at"))
    ' <<< "${row}" > /dev/null || fail "${step}: no confirmed tmux missing mark of the seeded row"
    ts="$(jq -er '.confirmations.state.confirmed_at' <<< "${row}")" || fail "${step}: missing confirmation time"
    S19_PENDING_CONFIRMED_MS="$(ad_mark_time_ms "${ts}")" || exit 1
    (( S19_PENDING_CONFIRMED_MS >= PEND_LAUNCH_MS + GRACE_MS && S19_PENDING_CONFIRMED_MS <= deadline )) \
        || fail "${step}: the confirmed mark is outside G to B plus settle"
}

# Read candidates before checking their desired values. In particular, a
# wrong reason/state or recovery source/result must not become an absent pair.
# Earlier lives are excluded by L; note-only ticks and ordinary launch
# refusals are separate events, not this recovery mark.
s19_pending_recovery_records() {
    local held
    S19_PENDING_TICKS="$(ad_pending_mark_ticks "${PERSONA_ID[${PEND_KEY}]}" "${PEND_LAUNCH_MS}")" || exit 1
    held="$(ad_trail_events ad.launch.name_held "${PERSONA_ID[${PEND_KEY}]}")" || exit 1
    S19_PENDING_HELD="$(jq -c --argjson after "${PEND_LAUNCH_MS}" '
        def ms: .ts | if type != "string" then error("missing timestamp") else . end |
            if test("^[^.]+\\.[0-9]{3}Z$") then . else error("invalid timestamp") end |
            capture("^(?<s>[^.]+)\\.(?<f>[0-9]{3})Z$") |
            ((.s + "Z" | fromdateiso8601) * 1000 + (.f | tonumber));
        select(.source == "ad_find_missing" or .row_result == "marked_missing" or
            (.source != "ad_spawn" and .source != "ad_resume")) |
        select(ms >= $after)' <<< "${held}")" || fail 'pending mark: malformed recovery name-held record'
}

# Validate every surviving member even while waiting for its counterpart.
s19_pending_check_records() {
    local step="$1" deadline="$2" n stamp
    n="$(rows_count "${S19_PENDING_TICKS}")"
    (( n <= 1 )) || fail "${step}: duplicate recovery ticks"
    if (( n )); then
        jq -e --arg session "${PERSONA_NAMED[${PEND_KEY}]}" '
            .prior_state == "pending" and .new_state == "missing" and
            .reconciliation_reason == "tmux_name_held" and .tmux_session_name == $session and
            (.source == "ad_recovery" or .source == "ad_find_missing")' \
            <<< "${S19_PENDING_TICKS}" > /dev/null || fail "${step}: contradictory recovery tick: ${S19_PENDING_TICKS}"
        stamp="$(ad_mark_time_ms "$(jq -r '.ts' <<< "${S19_PENDING_TICKS}")")" || exit 1
        (( stamp >= PEND_LAUNCH_MS + GRACE_MS && stamp <= deadline )) || fail "${step}: recovery tick outside G to B plus settle"
    fi
    n="$(rows_count "${S19_PENDING_HELD}")"
    (( n <= 1 )) || fail "${step}: duplicate recovery name-held records"
    if (( n )); then
        jq -e --arg session "${PERSONA_NAMED[${PEND_KEY}]}" --arg sid "${S19_SID[${PEND_KEY}]}" '
            .source == "ad_find_missing" and .row_result == "marked_missing" and
            .tmux_session_name == $session and .tmux_session_id == $sid' \
            <<< "${S19_PENDING_HELD}" > /dev/null || fail "${step}: contradictory recovery name-held record: ${S19_PENDING_HELD}"
        stamp="$(ad_mark_time_ms "$(jq -r '.ts' <<< "${S19_PENDING_HELD}")")" || exit 1
        (( stamp >= PEND_LAUNCH_MS + GRACE_MS && stamp <= deadline )) || fail "${step}: recovery name-held record outside G to B plus settle"
    fi
}

# Metadata only, on the scenario's socket: never inspect native pane text.
s19_pending_holder_unchanged() {
    local id="${PERSONA_ID[${PEND_KEY}]}" sid="${S19_SID[${PEND_KEY}]}" pane="${S19_PANE[${PEND_KEY}]}" got
    require_ci_image s19_pending_holder_unchanged
    require_scenario_home s19_pending_holder_unchanged
    got="$(timeout 3 "${SCENARIO_REAL_TMUX}" display-message -p -t "${pane}" '#{session_name} #{session_id} #{pane_id}')" || return 1
    [[ "${got}" == "${PERSONA_NAMED[${PEND_KEY}]} ${sid} ${pane}" ]] || return 1
    got="$(timeout 3 "${SCENARIO_REAL_TMUX}" show-options -qv -t "${sid}" @ad_owner)" || return 1
    [[ "${got}" == "ad1 ${PEND_LEFTOVER_TOKEN} ${sid} ${id} ${PEND_LEFTOVER_STORE_ID}" ]] || return 1
    got="$(timeout 3 "${SCENARIO_REAL_TMUX}" show-options -p -qv -t "${pane}" @ad_pane)" || return 1
    [[ "${got}" == "${PEND_LEFTOVER_TOKEN} ${pane}" ]]
}

# A full pair corroborates immediately. A partial pair never passes. An
# absent pair needs every producer finished, then a second complete snapshot.
s19_pending_evidence_ready() {
    local step="$1" deadline="$2" callers="$3"
    s19_pending_recovery_records
    s19_pending_check_records "${step}" "${deadline}"
    [[ -z "${S19_PENDING_TICKS}" || -z "${S19_PENDING_HELD}" ]] && {
        [[ -z "${S19_PENDING_TICKS}" && -z "${S19_PENDING_HELD}" ]] || return 1
        ad_mark_producers_finished "${callers}" || return 1
        s19_pending_recovery_records
        s19_pending_check_records "${step}" "${deadline}"
        [[ -z "${S19_PENDING_TICKS}" && -z "${S19_PENDING_HELD}" ]] || return 1
    }
    return 0
}

# s19_pending_marked: every modern-AD path requires the seeded launch's
# confirmed tmux missing mark inside [L+G,L+B+settle] and CSCB-only callers
# attributed at confirmation time. A complete pair adds tick-time attribution
# and all existing record checks. Accepting an absent pair also requires the
# unchanged seed/holder, completed producers and a final empty pair snapshot.
# No external find-missing or CSCB kill is allowed on either path; partial,
# contradictory, stale or unconfirmed evidence never passes.
s19_pending_marked() {
    if ! ad_release_at_least 0.18.0; then
        s19_pending_trail_marked
        return
    fi
    local step="phase 4: ${PEND_KEY}'s row marked missing" id="${PERSONA_ID[${PEND_KEY}]}"
    local deadline=$(( PEND_LAUNCH_MS + BOUND_MS + SETTLE_S * 1000 )) read_deadline remaining timeout_s cut row callers pos time parent verb role pid ended other calls found="" proof
    # The raw pre-mark seed retains numeric launch time and SQL nulls. AD's
    # missing mark clears that time; its private launch token still binds the seed.
    jq -e --arg token "${PEND_LAUNCH_TOKEN}" --arg leftover "${PEND_LEFTOVER_TOKEN}" --arg id "${id}" \
        --argjson launch "${PEND_LAUNCH_MS}" '
        .instance_id == $id and .state == "pending" and .launch_started_at == $launch and
        .launch_token == $token and $token != $leftover and .session_id == null and
        .pid == null and .proc_starttime == null and .pane_id == null and .pane_pid == null and
        .pane_starttime == null and .tmux_server_pid == null and .tmux_server_started == null and .tmux_server_starttime == null
    ' <<< "${PEND_SEED_ROW}" > /dev/null || fail "${step}: invalid pending seed identity"
    timeout_s=$(( (deadline - $(now_ms)) / 1000 + 1 )); (( timeout_s > 0 )) || timeout_s=1
    _scenario_poll_until "${timeout_s}" s19_pending_store_missing "${id}" || fail "${step}: the seeded row never read missing inside B plus settle"
    cut="$(ad_shim_mark)"
    jq -e --arg id "${id}" --arg token "${PEND_LAUNCH_TOKEN}" --arg session "${PERSONA_NAMED[${PEND_KEY}]}" '
        .instance_id == $id and .state == "missing" and .launch_token == $token and .tmux_session_name == $session and
        (has("launch_started_at") | not)
    ' <<< "${S19_PENDING_PASSIVE_ROW}" > /dev/null || fail "${step}: passive mark belongs to another launch"
    # Admit retries only within the existing B-plus-settle window. Keep the
    # epoch completion check below as well: a running read may finish late.
    read_deadline="$(_scenario_monotonic_ms)" || fail "${step}: cannot read the observation clock"
    remaining=$(( deadline - $(now_ms) ))
    (( remaining > 0 )) || fail "${step}: the verifier get finished after B plus settle"
    read_deadline=$(( read_deadline + remaining ))
    ad_capture_retry --deadline-ms "${read_deadline}" -- get --instance-id "${id}" \
        || fail "${step}: the verifier get could not start inside B plus settle"
    (( AD_RC == 0 )) || fail "${step}: the verifier get failed"
    row="$(cat "${AD_OUT}")"
    (( $(now_ms) <= deadline )) || fail "${step}: the verifier get finished after B plus settle"
    s19_pending_confirmation "${row}" "${step}" "${deadline}"
    callers="$(ad_confirmed_mark_callers "${row}" pending "${LIFE2_MARK}" "${cut}")" || fail "${step}: no unambiguous caller could have made the confirmed mark"
    while IFS=$'\t' read -r pos time parent verb role pid ended; do
        [[ "${role}" == cscb ]] || fail "${step}: a candidate marking call at shim line ${pos} (${verb}) is not CSCB's"
        found+="${found:+ or }${pos} (${verb})"
    done <<< "${callers}"
    timeout_s=$(( (deadline - $(now_ms)) / 1000 + 1 )); (( timeout_s > 0 )) || timeout_s=1
    _scenario_poll_until "${timeout_s}" s19_pending_evidence_ready "${step}" "${deadline}" "${callers}" \
        || fail "${step}: partial recovery pair or producer completion unavailable inside B plus settle"
    if [[ -n "${S19_PENDING_TICKS}" ]]; then
        proof="$(ad_mark_caller "${S19_PENDING_TICKS}" "${LIFE2_MARK}" - "${cut}")" || fail "${step}: no caller could have made the corroborating tick"
        while IFS=$'\t' read -r pos time parent verb role; do
            [[ "${role}" == cscb ]] || fail "${step}: a tick candidate at shim line ${pos} (${verb}) is not CSCB's"
        done <<< "${proof}"
        proof='corroborated by the recovery tick/name-held pair'
    else
        jq -e --arg token "${PEND_LAUNCH_TOKEN}" '.state == "missing" and .launch_token == $token' \
            <<< "${S19_PENDING_PASSIVE_ROW}" > /dev/null || fail "${step}: passive mark belongs to another launch"
        s19_pending_holder_unchanged || fail "${step}: the seeded leftover holder changed"
        # Holder checks can take time. No producer can append this pair now,
        # but re-read rather than treating an earlier empty snapshot as final.
        s19_pending_recovery_records
        s19_pending_check_records "${step}" "${deadline}"
        [[ -z "${S19_PENDING_TICKS}" && -z "${S19_PENDING_HELD}" ]] || fail "${step}: recovery evidence appeared after absent-pair qualification"
        proof='store-confirmed; recovery tick/name-held pair unavailable after producer exit'
    fi
    (( $(now_ms) <= deadline )) || fail "${step}: evidence qualification finished after B plus settle"
    other="$(non_cscb_find_missing)"
    [[ -z "${other}" ]] || fail "${step}: a non-CSCB process ran find-missing"
    calls="$(ad_cscb_calls "${id}" "${LIFE2_MARK}")"
    [[ "$(rows_count "$(verb_rows kill "${calls}")")" == 0 ]] || fail "${step}: CSCB killed the seeded row"
    S19_SESSION[${PEND_KEY}]="${PERSONA_NAMED[${PEND_KEY}]}"
    echo "${TEST_NAME}: ${step}: confirmed $(( S19_PENDING_CONFIRMED_MS - PEND_LAUNCH_MS )) ms after launch; ${proof}; CSCB candidate(s) ${found}"
}

# s19_latch <key> <label> <from-mark> <server-pid> <set-count> <posts-from> <timeout-s>:
# the latch of persona <key> (scenario 4's or a scenario 19 variant's, by its
# S19_* table entries) by the launch the server <server-pid>
# made after <from-mark>: the latch-set line (the persona's case, refused
# operation and recorded row state) is logged within <timeout-s>, and now
# <set-count> times; the server's one refused launch of the id (the
# persona's S19_REFUSED_CALL) lies after <from-mark>, and no CSCB `kill` of
# the id; exactly one post on its channel from <posts-from> on, the CONFLICT
# notice (s19_check_notice); the harness's read of the row: none for the
# scan refusal (its trail, s19_scan_trail), else its state and row_version;
# the seeded session is still there. Sets the latch's mark, time, row reads
# and round lines.
s19_latch() {
    local key="$1" step="$2: $1 latches" from="$3" pid="$4" sets="$5" posts_from="$6" timeout_s="$7"
    local id="${PERSONA_ID[$1]}" name="${PERSONA_NAME[$1]}" template head tail session set_line rows refused="" pos time ppid verb args n line
    template="$(fmk_text conflictLatchSetLine "${key}" "${S19_CASE[${key}]}" SESSIONSLOT "${S19_OP[${key}]}" "${S19_LATCH_ROW[${key}]}")" \
        || fail "${step}: fmk-texts.ts could not print conflictLatchSetLine"
    head="${template%%SESSIONSLOT*}"
    tail="${template#*SESSIONSLOT}"
    if ! _scenario_poll_until "${timeout_s}" _scenario_log_count_at_least "$(matcher "${head}" "${tail}")" "${sets}"; then
        latch_lines_of "${key}"
        fail "${step}: no latch-set line '${head}…${tail}' (${sets} wanted, not within ${timeout_s}s)"
    fi
    S19_LATCH_MARK[${key}]="$(ad_shim_mark)"

    # The session the latch quotes: the scan refusal's from the trail, the
    # pending variant's from its verified mark, scenario 4's the one its row
    # records, the others' the persona's name.
    case "${key}" in
        "${SCAN_KEY}") s19_scan_trail "${step}" ;;
        "${PEND_KEY}") ;;
        "${S4_KEY}") S19_SESSION[${key}]="${PERSONA_SESSION[${key}]}" ;;
        *) S19_SESSION[${key}]="${PERSONA_NAMED[${key}]}" ;;
    esac
    session="${S19_SESSION[${key}]}"
    set_line="$(fmk_text conflictLatchSetLine "${key}" "${S19_CASE[${key}]}" "${session}" "${S19_OP[${key}]}" "${S19_LATCH_ROW[${key}]}")" \
        || fail "${step}: fmk-texts.ts could not print conflictLatchSetLine"
    expect_count "${set_line}" "${sets}" "${step}: latch-set lines"

    # The server's one refused launch, and no kill.
    rows="$(ad_cscb_calls "${id}" "${from}" "${S19_LATCH_MARK[${key}]}")"
    echo "${TEST_NAME}: ${step}: CSCB calls of ${id} up to the latch (recorded, not asserted): $(field_of 4 "${rows}" | tr '\n' ' ')"
    n=0
    while IFS=$'\t' read -r pos time ppid verb _ args; do
        [[ -n "${pos}" ]] || continue
        round_call_is "${S19_REFUSED_CALL[${key}]}" "${verb}" "${args}" || continue
        n=$(( n + 1 ))
        [[ "${ppid}" == "${pid}" ]] || fail "${step}: the ${verb} of ${id} at shim line ${pos} is not the bot server's (${pid})"
        refused="${time}"
    done <<< "${rows}"
    (( n == 1 )) || fail "${step}: ${n} CSCB ${S19_REFUSED_CALL[${key}]} call(s) of ${id} before the latch, not one"
    S19_LATCH_US[${key}]="$(us_of "${refused}")"
    if [[ "${key}" == "${PEND_KEY}" ]]; then
        # Recorded, not asserted: the server's line for a `resume` before the
        # reuse (the no-transcript step, src/session-manager.ts).
        echo "${TEST_NAME}: ${step}: server-log lines on a resume of ${id} (recorded, not asserted):"
        grep -F "on resume for ${PERSONA_REF[${key}]}" "${SLACK_STATE_DIR}/server.log" | sed 's/^/  | /' || true
    fi
    n="$(rows_count "$(verb_rows kill "${rows}")")"
    (( n == 0 )) || fail "${step}: ${n} CSCB kill call(s) of ${id} before the latch"

    # One post, the CONFLICT notice.
    s19_check_notice "${step}" "${key}" "${session}" "${posts_from}"
    n="$(posts_since "${key}" "${posts_from}")"
    (( n == 1 )) || fail "${step}: ${PERSONA_CHANNEL[${key}]} holds ${n} new posts, not only the CONFLICT notice"
    S19_CONFLICTS[${key}]=$(( ${S19_CONFLICTS[${key}]:-0} + 1 ))

    # The harness's reads at the latch.
    if [[ "${key}" == "${SCAN_KEY}" ]]; then
        n="$(store_rows_of "${step}" "${id}")" || exit 1
        [[ "${n}" == 0 ]] || fail "${step}: the store holds ${n} row(s) with id ${id}, not none"
        S19_LATCH_STATE[${key}]="no row"
    else
        store_row "${step}" "${id}"
        [[ "${STORE_STATE}" == "${S19_LATCH_ROW[${key}]}" ]] || fail "${step}: ${id} reads ${STORE_STATE} in the store, not ${S19_LATCH_ROW[${key}]}"
        S19_LATCH_STATE[${key}]="${STORE_STATE}"
        S19_LATCH_RV[${key}]="${STORE_RV}"
    fi
    has_session_id "${S19_SID[${key}]}" || fail "${step}: the seeded session ${S19_SID[${key}]} is gone"

    line="$(fmk_text latchRecheckRoundLine "${name}" "${S19_CASE[${key}]}" "${S19_STEP[${key}]}" "${S19_CALL[${key}]}" ANSWER)" \
        || fail "${step}: fmk-texts.ts could not print latchRecheckRoundLine"
    S19_ROUND_HEAD[${key}]="${line%ANSWER}"
    S19_ROUND_REFUSED[${key}]="${line%ANSWER}still-latched"
    S19_ROUND_BASE[${key}]="$(count_log "${S19_ROUND_HEAD[${key}]}")"
    S19_REFUSED_BASE[${key}]="$(count_log "${S19_ROUND_REFUSED[${key}]}")"
    S19_ROUNDS[${key}]=0
    S19_PREV_US[${key}]="${S19_LATCH_US[${key}]}"
    S19_LAST_POS[${key}]="${S19_LATCH_MARK[${key}]}"
    echo "${TEST_NAME}: ${step}: case ${S19_CASE[${key}]}, refused ${S19_OP[${key}]}; ${id}: ${S19_LATCH_STATE[${key}]}${S19_LATCH_RV[${key}]:+ at row_version ${S19_LATCH_RV[${key}]}}"
}

# s19_rounds <key> <min> [<label>]: once at least <min> rounds of persona
# <key> have run since its latch (each next round's line waited for within
# INTERVAL_S plus twice SETTLE_S), and its rounds have settled (s19_settle:
# none in flight, each with its round line), every round since the latch, as
# many as have run: one `status` then the persona's re-check call
# (latch_rounds), each refused (every round line since the latch answers
# `still-latched`), at the cadence (check_cadence: the first from the refused
# launch, each next from the previous round's status); nothing written (no
# row for the scan refusal, with one not_inserted trail record per refused
# plain spawn; else the same state and row_version); the seeded session
# still there; no post beyond the CONFLICT notices. Sets the rounds' count,
# the last round's status time and its call's shim position.
s19_rounds() {
    local key="$1" min="$2" step="${3:-phase 4}: $1's rounds (refused)" id="${PERSONA_ID[$1]}" left rounds lines bad n
    local i=0 s_pos s_us c_pos c_us prev last
    left=$(( min - S19_ROUNDS[${key}] ))
    (( left > 0 )) || left=1
    wait_for_count "${S19_ROUND_HEAD[${key}]}" $(( S19_ROUND_BASE[${key}] + min )) $(( left * (INTERVAL_S + 2 * SETTLE_S) )) \
        "${step}: fewer than ${min} round lines"
    s19_settle "${step}" "${key}"
    rounds="${S19_SNAP_ROUNDS}"
    lines="${S19_SNAP_LINES}"
    n="$(rows_count "${rounds}")"
    (( n >= min )) || fail "${step}: ${n} rounds of ${id} after the latch, fewer than ${min}"
    bad="$(R="${S19_ROUND_REFUSED[${key}]}" LC_ALL=C awk 'index($0, ENVIRON["R"]) == 0' <<< "${lines}")"
    [[ -z "${bad}" ]] || { sed 's/^/  | /' <<< "${bad}" >&2; fail "${step}: a round line since the latch does not answer still-latched"; }
    prev="${S19_LATCH_US[${key}]}"
    last="${S19_LATCH_MARK[${key}]}"
    if [[ -n "${rounds}" ]]; then
        while read -r s_pos s_us c_pos c_us; do
            i=$(( i + 1 ))
            check_cadence "${step}: round ${i}" "${prev}" "${s_us}" "${c_us}" "${S19_CALL[${key}]}"
            echo "${TEST_NAME}: ${step}: round ${i}: status at shim line ${s_pos}, ${S19_CALL[${key}]} at ${c_pos}"
            prev="${s_us}"
            last="${c_pos}"
        done <<< "${rounds}"
    fi
    if [[ "${key}" == "${SCAN_KEY}" ]]; then
        n="$(store_rows_of "${step}" "${id}")" || exit 1
        [[ "${n}" == 0 ]] || fail "${step}: the store holds ${n} row(s) with id ${id}, not none"
        s19_scan_trail "${step}"
    else
        store_row "${step}" "${id}"
        [[ "${STORE_STATE}" == "${S19_LATCH_STATE[${key}]}" && "${STORE_RV}" == "${S19_LATCH_RV[${key}]}" ]] \
            || fail "${step}: ${id} reads ${STORE_STATE} at row_version ${STORE_RV}, not ${S19_LATCH_STATE[${key}]} at ${S19_LATCH_RV[${key}]}"
    fi
    has_session_id "${S19_SID[${key}]}" || fail "${step}: the seeded session ${S19_SID[${key}]} is gone"
    n="$(posts_since "${key}" "${S19_POSTS_BEFORE[${key}]}")"
    (( n == S19_CONFLICTS[${key}] )) \
        || fail "${step}: ${PERSONA_CHANNEL[${key}]} holds ${n} posts since the second life began, not the ${S19_CONFLICTS[${key}]} CONFLICT notice(s)"
    S19_ROUNDS[${key}]="${i}"
    S19_PREV_US[${key}]="${prev}"
    S19_LAST_POS[${key}]="${last}"
    echo "${TEST_NAME}: ${step}: ${i} refused round(s); ${id}: ${S19_LATCH_STATE[${key}]}${S19_LATCH_RV[${key}]:+ at row_version ${S19_LATCH_RV[${key}]}}"
}

# s19_end <key> <label> [harness]: right before the human ends persona
# <key>'s seeded session, every round since the latch is read and checked
# again (s19_rounds), and then, once the rounds have settled again with no
# round added since (else the new rounds are checked too), the session is
# ended by its session id (`end_session`). So the last refused round's
# status time and call position are those of the round just before the end,
# and s19_clear checks the first round after it. Records the server's MCP
# registrations of the persona so far and the tmux shim mark right after the
# end.
s19_end() {
    local key="$1" label="$2" tries
    for (( tries = 1; ; tries++ )); do
        s19_rounds "${key}" "${S19_ROUNDS[${key}]}" "${label}"
        s19_settle "${label}: ${key}'s end" "${key}"
        (( $(rows_count "${S19_SNAP_ROUNDS}") != S19_ROUNDS[${key}] )) || break
        (( tries < 3 )) || fail "${label}: ${key}'s rounds kept coming while they were read before the end"
    done
    S19_CONNECTS[${key}]="$(count_log "[slack] Session connected: persona ${PERSONA_REF[${key}]}")"
    end_session "${S19_SID[${key}]}"
    S19_END_TMUX_MARK[${key}]="$(tmux_shim_mark)"
    echo "${TEST_NAME}: ${label}: the harness ended ${S19_SESSION[${key}]} (${S19_SID[${key}]}) of ${key} after its ${S19_ROUNDS[${key}]} refused round(s)"
}

# s19_clear <key> <label>: the round after the harness ended the session:
# its first calls are one `status`, one fresh provenance `get` for a resume,
# then the persona's re-check call, at the cadence, with no CSCB find-missing
# between them; the call launches: the
# own-id additionally sweeps and retries reuse after its probe returns GONE.
# The latch clears (latchClearedLine, reason "a retry of the refused operation
# was not refused", posted), with no refused round line beyond those read
# before the end, the persona reaches `waiting` on the session name the latch
# quoted (scenario 4's on its first life's session_id; the pending
# variant's on a fresh one, recorded as PEND_REUSED_SID) and the server
# registers its MCP session; exactly one recovery post, the printed recovery
# notice, and no post beyond it and the CONFLICT notices; no counted
# launch failure of the persona.
s19_clear() {
    local key="$1" step="$2: $1's clear" id="${PERSONA_ID[$1]}" name="${PERSONA_NAME[$1]}" session="${S19_SESSION[$1]}"
    local rows s_pos s_time s_verb c_pos c_time c_verb c_args s_us c_us between cleared recovery n calls spawns
    local call_line=2 g_verb
    local clear_round_head="${S19_ROUND_HEAD[${key}]}" clear_round_count=$(( S19_ROUND_BASE[${key}] + S19_ROUNDS[${key}] + 1 ))
    if [[ "${key}" == "${PEND_KEY}" ]]; then
        # A successful own-id round logs the probe, bypassing sweep and retry.
        clear_round_head="$(fmk_text latchRecheckRoundLine "${name}" "${S19_CASE[${key}]}" "${S19_STEP[${key}]}" "${CALL_PROBE}+find-missing+${CALL_REUSE_SPAWN}" ANSWER)" \
            || fail "${step}: cannot print cleared-probe round line"
        clear_round_head="${clear_round_head%ANSWER}"
        clear_round_count=1
    fi
    wait_for_count "${clear_round_head}" "${clear_round_count}" $(( INTERVAL_S + 2 * SETTLE_S )) \
        "${step}: no round line after the session ended"
    rows="$(ad_cscb_calls "${id}" "${S19_LAST_POS[${key}]}")"
    IFS=$'\t' read -r s_pos s_time _ s_verb _ <<< "$(sed -n 1p <<< "${rows}")"
    if [[ "${S19_CALL[${key}]}" == "${CALL_RESUME}" ]]; then
        IFS=$'\t' read -r _ _ _ g_verb _ <<< "$(sed -n 2p <<< "${rows}")"
        [[ "${g_verb}" == get ]] || { sed 's/^/  | /' <<< "${rows}" >&2; fail "${step}: the resume has no fresh provenance get after its status"; }
        call_line=3
    fi
    IFS=$'\t' read -r c_pos c_time _ c_verb _ c_args <<< "$(sed -n "${call_line}p" <<< "${rows}")"
    if [[ "${s_verb}" != status ]] || ! round_call_is "${S19_CALL[${key}]}" "${c_verb}" "${c_args}"; then
        sed 's/^/  | /' <<< "${rows}" >&2
        fail "${step}: the round's first calls of ${id} are '${s_verb}' and '${c_verb}', not status then ${S19_CALL[${key}]}"
    fi
    s_us="$(us_of "${s_time}")"
    c_us="$(us_of "${c_time}")"
    check_cadence "${step}" "${S19_PREV_US[${key}]}" "${s_us}" "${c_us}" "${S19_CALL[${key}]}"
    between="$(ad_cscb_verb_between find-missing "${s_pos}" "${c_pos}")"
    [[ -z "${between}" ]] || { sed 's/^/  | /' <<< "${between}" >&2; fail "${step}: a CSCB find-missing between the round's status and its ${S19_CALL[${key}]}"; }

    if [[ "${key}" == "${PEND_KEY}" ]]; then
        # Own-id recovery first probes. GONE requires a bypassing sweep
        # before the single reuse retry; the other cases retry directly.
        local retry_pos retry_time retry_verb retry_args
        IFS=$'\t' read -r retry_pos retry_time _ retry_verb _ retry_args <<< "$(sed -n 3p <<< "${rows}")"
        round_call_is "${CALL_REUSE_SPAWN}" "${retry_verb}" "${retry_args}" \
            || fail "${step}: cleared own-id probe was not followed by one reuse retry"
        between="$(ad_cscb_verb_between find-missing "${c_pos}" "${retry_pos}")"
        [[ -n "${between}" ]] || fail "${step}: no bypassing find-missing between the cleared probe and reuse"
        (( $(us_of "${retry_time}") - c_us <= SETTLE_S * 1000000 )) \
            || fail "${step}: own-id reuse did not follow its cleared probe within the settle"
    fi

    # The retry was not refused: the latch clears, posted.
    cleared="$(fmk_text latchClearedLine "${key}" "${S19_CASE[${key}]}" "${session}" posted LATCH_RECOVERY_REASON_RETRY_NOT_REFUSED)" \
        || fail "${step}: fmk-texts.ts could not print latchClearedLine"
    if ! _scenario_poll_until "${SETTLE_S}" _scenario_log_has "${cleared}"; then
        latch_lines_of "${key}"
        fail "${step}: no clear line '${cleared}'"
    fi
    expect_count "${cleared}" 1 "${step}: the clear line"
    expect_count "${S19_ROUND_REFUSED[${key}]}" $(( S19_REFUSED_BASE[${key}] + S19_ROUNDS[${key}] )) "${step}: refused round lines"

    # The launch: the persona reaches waiting on its own session.
    wait_row "${step}: the launch's report-in" "${REPORT_WAIT_S}" "${id}" waiting
    [[ -n "${ROW_SID}" ]] || fail "${step}: the launched row has no session_id"
    case "${key}" in
        "${S4_KEY}")
            # The resume keeps the first life's conversation.
            [[ "${ROW_SID}" == "${PERSONA_SID[${key}]}" ]] \
                || fail "${step}: the resumed row's session_id is '${ROW_SID}', not the first life's ${PERSONA_SID[${key}]}"
            ;;
        "${PEND_KEY}")
            # The reuse starts a fresh session, not the first life's.
            [[ "${ROW_SID}" != "${PERSONA_SID[${key}]}" ]] \
                || fail "${step}: the reused row's session_id is the first life's ${PERSONA_SID[${key}]}, not a fresh session's"
            PEND_REUSED_SID="${ROW_SID}"
            ;;
    esac
    [[ "${ROW_SESSION}" == "${session}" ]] || fail "${step}: the launched row records session '${ROW_SESSION}', not ${session}"
    wait_for_count "[slack] Session connected: persona ${PERSONA_REF[${key}]}" $(( S19_CONNECTS[${key}] + 1 )) "${CONNECT_WAIT_S}" \
        "${step}: the server never registered the launched stub's session as ${key}'s"

    # Exactly one recovery post, the printed notice; nothing else posted.
    recovery="$(fmk_text formatPersonaNotice "${name}" conflictRecoveryText "${session}" LATCH_RECOVERY_REASON_RETRY_NOT_REFUSED)" \
        || fail "${step}: fmk-texts.ts could not print the recovery notice"
    wait_until "${NOTICE_WAIT_S}" "${step}: no recovery post on ${PERSONA_CHANNEL[${key}]}" \
        posts_holding_at_least "${key}" "${S19_POSTS_BEFORE[${key}]}" "${RECOVERY_HEAD}" 1
    posts_holding "${key}" "${S19_POSTS_BEFORE[${key}]}" "${RECOVERY_HEAD}"
    (( ${#HOLDING[@]} == 1 )) || fail "${step}: ${#HOLDING[@]} posts hold the recovery head, not one"
    if [[ "${HOLDING[0]}" != "${recovery}" ]]; then
        printf '  | posted:   %q\n  | expected: %q\n' "${HOLDING[0]}" "${recovery}" >&2
        fail "${step}: the recovery post is not the printed recovery notice"
    fi
    posts_holding "${key}" "${S19_POSTS_BEFORE[${key}]}" "${CONFLICT_HEAD}"
    (( ${#HOLDING[@]} == S19_CONFLICTS[${key}] )) \
        || fail "${step}: ${#HOLDING[@]} posts hold the CONFLICT notice head, not ${S19_CONFLICTS[${key}]}"
    n="$(posts_since "${key}" "${S19_POSTS_BEFORE[${key}]}")"
    (( n == S19_CONFLICTS[${key}] + 1 )) \
        || fail "${step}: ${PERSONA_CHANNEL[${key}]} holds ${n} posts since the second life began, not the CONFLICT notice(s) and the recovery post"
    if [[ "${key}" == "${SCAN_KEY}" ]]; then
        # The launching plain spawn met no leftover: no not_inserted record.
        calls="$(ad_cscb_calls "${id}" "${LIFE2_MARK}")"
        spawns="$(rows_count "$(verb_rows spawn "${calls}")")"
        s19_scan_trail "${step}" "$(( spawns - 1 ))"
    fi
    no_counted_failures "${step}" "${key}"
    echo "${TEST_NAME}: ${step}: ${id} reads waiting with session_id ${ROW_SID}; one recovery post"
}

# no_kill <label> <key>...: no CSCB `kill`, `kill-finished` or `delete`
# names any <key>'s id from the second life on.
no_kill() {
    local label="$1" key id rows verb n
    shift
    for key in "$@"; do
        id="${PERSONA_ID[${key}]}"
        rows="$(ad_cscb_calls "${id}" "${LIFE2_MARK}")"
        for verb in kill kill-finished delete; do
            n="$(rows_count "$(verb_rows "${verb}" "${rows}")")"
            (( n == 0 )) || fail "${label}: ${n} CSCB ${verb} call(s) of ${id} from the second life on"
        done
    done
    echo "${TEST_NAME}: ${label}: no kill, kill-finished or delete of the rows of $*"
}

phase4_second_life() {
    local step="phase 4: second life" completions key pending_retry_ceiling_s
    for key in "${LATCH_KEYS[@]}"; do
        S19_POSTS_BEFORE[${key}]="$(post_count "${key}")"
    done
    # Fresh last-applied state admits scenario 19's added personas. Keep the
    # canonical path so the first life's surviving rows belong to this server.
    reset_state_dir second-life
    write_personas_config "${LIFE2_KEYS[@]}"
    LIFE2_MARK="$(ad_shim_mark)"
    LIFE2_TMUX_MARK="$(tmux_shim_mark)"
    completions="$(count_log "${LIFE2_DONE}")"
    start_server --live
    LIFE2_PID="${SERVER_PID}"
    wait_for_count "${LIFE2_DONE}" "$(( completions + 1 ))" "${START_WAIT_S}" "${step}: the start pass never completed"
    expect_completion "${#LIFE2_KEYS[@]}" "${step}" "0 failed"
    echo "${TEST_NAME}: ${step}: $(_scenario_scan lastline "${SLACK_STATE_DIR}/server.log" "${LIFE2_DONE}" | sed 's/^.*\] //')"
    # Scenario 4's latch first, then scenario 19's.
    for key in "${S4_KEY}" "${SCAN_KEY}" "${ENV_KEY}" "${STORE_KEY}"; do
        s19_latch "${key}" "phase 4" "${LIFE2_MARK}" "${LIFE2_PID}" 1 "${S19_POSTS_BEFORE[${key}]}" "${START_WAIT_S}"
    done
    s19_pending_marked
    # src/unavailable-retry.ts doubles pending-only waits (30, 60, 120, ...)
    # up to its exported ceiling. The missing mark can follow a retry that
    # still read pending, so allow one whole capped interval plus the settle.
    pending_retry_ceiling_s="$(fmk_text UNAVAILABLE_RETRY_CEILING_S)" \
        || fail "${step}: fmk-texts.ts could not print UNAVAILABLE_RETRY_CEILING_S"
    s19_latch "${PEND_KEY}" "phase 4" "${LIFE2_MARK}" "${LIFE2_PID}" 1 "${S19_POSTS_BEFORE[${PEND_KEY}]}" "$(( pending_retry_ceiling_s + SETTLE_S ))"
    s19_rounds "${S4_KEY}" "${REFUSED_ROUNDS}"
    s19_rounds "${SCAN_KEY}" 2
    s19_rounds "${ENV_KEY}" 2
    s19_rounds "${STORE_KEY}" 2
    s19_rounds "${PEND_KEY}" 1
    # [harness] The human ends the environment-only, another store's and the
    # pending variant's sessions, then scenario 4's; each clears at its next
    # round.
    for key in "${ENV_KEY}" "${STORE_KEY}" "${PEND_KEY}" "${S4_KEY}"; do
        s19_end "${key}" "phase 4"
    done
    for key in "${S4_KEY}" "${ENV_KEY}" "${STORE_KEY}" "${PEND_KEY}"; do
        s19_clear "${key}" "phase 4"
    done
    # The scan refusal stays latched, retried as a plain spawn.
    s19_rounds "${SCAN_KEY}" 3
    s4_untouched
    no_kill "phase 4" "${LATCH_KEYS[@]}"
}

# ---------------------------------------------------------------------------
# Phase 5: the restart leg (scenario 19, )
# ---------------------------------------------------------------------------

# latch_line_count <key>: how many conflict-latch lines name persona <key>
# (its latch-set, relatch and clear lines; the head is the package's
# conflictLatchSetLine up to its `latched`).
latch_line_count() {
    local line
    line="$(fmk_text conflictLatchSetLine "$1" "${CASE_LEFTOVER}" SESSIONSLOT "${OP_PLAIN_SPAWN}" "${ROW_NO_ROW}")" \
        || fail "phase 5: fmk-texts.ts could not print conflictLatchSetLine"
    count_log "${line%%latched*}"
}

phase5_restart_leg() {
    local label="phase 5" step="phase 5: restart" key completions n other
    local -A posts=() lines=()
    # Positive control for the latch-line count: every persona latched in
    # phase 4, so each has conflict-latch lines before the restart.
    for key in "${LIFE2_KEYS[@]}"; do
        posts[${key}]="$(post_count "${key}")"
        lines[${key}]="$(latch_line_count "${key}")"
        (( lines[${key}] > 0 )) || fail "${step}: positive control: latch_line_count finds no conflict-latch line of ${key}, which latched in phase 4"
    done
    # A plain stop: the bots keep running.
    stop_server
    sed "s/^/${TEST_NAME}: ${step}: stop said: /" "${STOP_OUT}"
    has_session_id "${S19_SID[${SCAN_KEY}]}" || fail "${step}: the seeded leftover ${S19_SID[${SCAN_KEY}]} is gone"
    RESTART_MARK="$(ad_shim_mark)"
    completions="$(count_log "${LIFE2_DONE}")"
    start_server --live
    RESTART_PID="${SERVER_PID}"
    wait_for_count "${LIFE2_DONE}" "$(( completions + 1 ))" "${START_WAIT_S}" "${step}: the start pass never completed"
    expect_completion "${#LIFE2_KEYS[@]}" "${step}" "0 failed"
    echo "${TEST_NAME}: ${step}: $(_scenario_scan lastline "${SLACK_STATE_DIR}/server.log" "${LIFE2_DONE}" | sed 's/^.*\] //')"

    # The bring-up's plain spawn meets the scan again: one new post.
    s19_latch "${SCAN_KEY}" "${label}" "${RESTART_MARK}" "${RESTART_PID}" 2 "${posts[${SCAN_KEY}]}" "${START_WAIT_S}"
    # [harness] The human ends the leftover; the next round's plain spawn
    # launches.
    s19_end "${SCAN_KEY}" "${label}"
    s19_clear "${SCAN_KEY}" "${label}"
    # Positive control: the scan persona's relatch and clear lines are counted.
    n="$(latch_line_count "${SCAN_KEY}")"
    (( n >= lines[${SCAN_KEY}] + 2 )) \
        || { latch_lines_of "${SCAN_KEY}"; fail "${step}: positive control: ${SCAN_KEY} has $(( n - lines[${SCAN_KEY}] )) new conflict-latch line(s) since the restart, not at least its relatch and its clear"; }

    # No other persona latched or got a post at this start.
    for key in "${LIFE2_KEYS[@]}"; do
        [[ "${key}" != "${SCAN_KEY}" ]] || continue
        n="$(post_count "${key}")"
        (( n == posts[${key}] )) || fail "${step}: ${PERSONA_CHANNEL[${key}]} (${key}) got $(( n - posts[${key}] )) post(s) since the restart"
        n="$(latch_line_count "${key}")"
        (( n == lines[${key}] )) || { latch_lines_of "${key}"; fail "${step}: ${key} has $(( n - lines[${key}] )) new conflict-latch line(s) since the restart"; }
    done
    echo "${TEST_NAME}: ${step}: no other persona latched or got a post"
    no_kill "${label}" "${S19_KEYS[@]}"
    no_counted_failures "${step}" "${LATCH_KEYS[@]}"
    other="$(non_cscb_find_missing)"
    n="$(rows_count "${other}")"
    (( n == 0 )) || { sed 's/^/  | /' <<< "${other}" >&2; fail "${step}: ${n} find-missing call(s) whose parent is not a CSCB process"; }
}

# end_workers [harness]: the human ends every persona's worker as a human
# ends Claude Code (the stub's exit line typed into its session's pane, as in
# phase 2), so each row reads `ended` or `missing` and the closing
# `stop --stop-bots` skips it: that stop's `pause` of a stub, which ignores
# the `/exit` a pause types, waits out its 30 s timeout before its kill, one
# persona after another, longer than the stop's 90 s bound for five.
end_workers() {
    local step="end: every worker ended by hand" key session
    for key in "${LIFE2_KEYS[@]}"; do
        session="${PERSONA_NAMED[${key}]}"
        "${SCENARIO_REAL_TMUX}" send-keys -t "=${session}:" -l __CSCB_TEST_EXIT__ \
            || fail "${step}: could not type the stub's exit line into ${session}"
        "${SCENARIO_REAL_TMUX}" send-keys -t "=${session}:" Enter || fail "${step}: could not send Enter into ${session}"
    done
    for key in "${LIFE2_KEYS[@]}"; do
        wait_row "${step}" "${EXIT_WAIT_S}" "${PERSONA_ID[${key}]}" ended missing
        wait_until "${EXIT_WAIT_S}" "${step}: session ${PERSONA_NAMED[${key}]} is still there after the worker's exit" \
            session_gone "${PERSONA_NAMED[${key}]}"
    done
    echo "${TEST_NAME}: ${step}: every row reads ended or missing; every persona's session is gone"
}

# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------

slack_labels=()
for key in "${LIFE2_KEYS[@]}"; do
    slack_labels+=("${PERSONA_TOKEN[${key}]}")
done
start_slack_stub "${SCENARIO_ROOT}/slack-stub" "${slack_labels[@]}"
phase1_first_life
phase2_stop_bots
phase3_seed
phase4_second_life
phase5_restart_leg

end_workers
stop_server --stop-bots
# The session each row ends on, where the script knows it: `nolabel`'s first
# life's (its resume kept the conversation), `pendleft`'s the one its reuse
# started.
declare -A END_SID=([${S4_KEY}]="${PERSONA_SID[${S4_KEY}]}" [${PEND_KEY}]="${PEND_REUSED_SID}")
for key in "${LIFE2_KEYS[@]}"; do
    read_row "end" "${PERSONA_ID[${key}]}"
    [[ -n "${ROW_STATE}" ]] && [[ -z "${END_SID[${key}]:-}" || "${ROW_SID}" == "${END_SID[${key}]}" ]] \
        || fail "end: ${PERSONA_ID[${key}]} reads '${ROW_STATE}' (${ROW_SID}) at the end"
    echo "${TEST_NAME}: end: ${PERSONA_ID[${key}]} is present, reading ${ROW_STATE}"
done
stop_tracked_pid "${SLACK_STUB_PID}" 10 "the Slack stub did not exit on SIGTERM"

assert_paired_boot_templates
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete

echo "PASS: ${TEST_NAME}"
