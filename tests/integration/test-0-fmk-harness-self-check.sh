#!/usr/bin/env bash
# Harness self-check: containment, logging, real AD outcomes, raw message receipts,
# hook re-fire, lifecycle helpers, fixture refusals and closing assertions.

set -euo pipefail

TEST_NAME="test-0-fmk-harness-self-check"
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

SCENARIO_LIB="$(cd "$(dirname "$0")" && pwd)/lib/scenario.sh"

# The release's identity, recorded in the image
# (docker/Dockerfile.test.base).
AD_RELEASE_JSON=/opt/agent-director/client/release.json
[[ -f "${AD_RELEASE_JSON}" ]] || fail "setup: the release's identity ${AD_RELEASE_JSON} is missing"
REL_VERSION="$(jq -r '.version // empty' "${AD_RELEASE_JSON}")" \
    || fail "setup: could not read .version from ${AD_RELEASE_JSON}"
REL_COMMIT="$(jq -r '.commit // empty' "${AD_RELEASE_JSON}")" \
    || fail "setup: could not read .commit from ${AD_RELEASE_JSON}"
[[ -n "${REL_VERSION}" && -n "${REL_COMMIT}" ]] \
    || fail "setup: ${AD_RELEASE_JSON} names no version or no commit"

# The row and tmux session the tmux_and_store leg spawns.
T0_ROW_ID="t0-self-check"
T0_SESSION="t0-self-check"

# Set by the legs: the harness call's log line, the store id, and the
# scenario's tmux server PID.
HARNESS_CALL_LINE=""
T0_STORE_ID=""
T0_TMUX_PID=""
OUTSIDE_HOME=""

# agent-director's create timeout at its defaults (create_timeout_ms 5000;
# src/ad-settings.ts DEFAULT_AD_SETTINGS), the longest of its tmux call
# timeouts, in seconds; and the tmux shim's delays the mode legs set, each
# longer than it.
AD_CREATE_TIMEOUT_S=5
SLOW_CREATE_DELAY_S=10
WEDGE_DELAY_S=7

# The live start: its persona, and bounds in seconds.
LIVE_NAME="${SCENARIO_TAG}_live"
LIVE_KEY="$(persona_key "${LIVE_NAME}")"
# src/persona-identity.ts personaInstanceId.
LIVE_INSTANCE_ID="cscb_${LIVE_KEY}"
LIVE_STUB_WAIT_S=20    # the Slack stub writing its ready file
LIVE_START_WAIT_S=120  # the start pass: one bring-up and one launch
LIVE_REPORT_WAIT_S=60

# The mcp_session leg's persona, its health-check interval, how many ticks it
# watches, and a restart delay longer than the MCP legs' run after the
# session's first end (the mcp_reconnect leg's), so no relaunch connects the
# persona again while the legs read it.
MCP_NAME="${SCENARIO_TAG}_mcp"
MCP_INSTANCE_ID="cscb_$(persona_key "${MCP_NAME}")"
MCP_TICK_S=3
MCP_TICKS=3
MCP_TICKS_WAIT_S=30    # for MCP_TICKS ticks after the session connected
MCP_RESTART_DELAY_S=120
MCP_CONNECT_WAIT_S=30  # after the row reported in: the server registering the stub's session
MCP_END_WAIT_S=20      # after the sentinel: the server seeing the session end
MCP_RECONNECT_WAIT_S=20 # after a `/mcp reconnect` line: the old client ending, the new one connecting
# The stub's MCP session clients' log (beside the stub).
MCP_CLIENT_LOG="${SCENARIO_BIN}/stub-mcp-session.log"
# Set by the mcp_session leg, for the mcp_reconnect and mcp_end legs: the
# stub's tmux session, its PID and its session client's PID (the reconnect
# leg moves it to each new client).
MCP_SESSION=""
MCP_STUB_PID=""
MCP_CLIENT_PID=""
MCP_FOUND_CLIENT=""
MCP_WORK=""
MCP_EARLY_PID=""
MCP_EARLY_ID=""
MCP_EARLY_DROP_AT=""
MCP_EARLY_SCHEDULE_AT=""
# Original-call completion includes initialize/roots and the fixture's 30 s
# result deadline. Every wait observes records; no tool submission is retried.
MCP_EARLY_WAIT_S=40
# A server log line about a reconnect, relaunch, restart or not-connected
# persona (case-insensitive ERE).
MCP_TROUBLE='reconnect|relaunch|restart|not[- ]connected|disconnected'

# The installed package under test: the one the server and the driver run,
# and the one fixtures/fmk-texts.ts prints from.
PKG_DIR="${SCENARIO_REPO}/node_modules/claude-slack-channel-bots"

# The slack_stub_record leg: the record's cut for every method but
# chat.postMessage (fixtures/slack-stub-server.ts), and the filler on each
# side of the fake token in its text, so the text is longer than the cut.
SLACK_RECORD_CUT=300
SLACK_RECORD_FILLER=200

# The re-fire legs. A row held `pending` by a silent worker; reporting stubs
# for it (one per path), whose SessionStart hooks agent-director ignores with
# `pid_mismatch`; and the two stop legs' instance ids (a row with no launch
# start, and an id with no row).
REFIRE_ID="t0-refire"
NOLS_ID="t0-refire-nols"
NOROW_ID="t0-refire-no-row"
# Only the supported at-once fixture starts a reporting worker. Retired UI
# modes must not leave phantom entries in the re-fire and cleanup checks.
REFIRE_PATHS=(at-once)
# G: agent-director's default pending_grace_seconds (the self-check writes no
# ~/.config/agent-director/config.toml before the re-fire legs end; the hold leg
# checks there is none).
REFIRE_GRACE_S=60
# The re-fire's period, and the gap allowed between two of one stub's records
# (the period, plus its status read and hooks).
REFIRE_PERIOD_S=2
REFIRE_GAP_MIN_S=1.5
REFIRE_GAP_MAX_S=4.5
# How long a fired hook may take to write its record: a record of a fire
# made before G can be stamped up to this long after G.
REFIRE_HOOK_S=1
# Read after G plus REFIRE_SETTLE_S (every stub has read its row past G by
# then), and again REFIRE_QUIET_S later (three periods): no new record.
REFIRE_SETTLE_S=3
REFIRE_QUIET_S=6
# A reporting stub's first record comes within this long of its start (or
# its Enter).
REFIRE_FIRST_S=3
REFIRE_TRAIL="${SCENARIO_AD_ROOT}/ad-trail.jsonl"

# Set by the re-fire legs: the held row's worker PID, its launch start
# (epoch seconds with milliseconds, and as status printed it) and the
# --settings its worker was given; per path, the reporting stub's PID and the
# time from which its records may come; the shim log's length before the
# legs, and CSCB's call count then.
REFIRE_SILENT_PID=""
REFIRE_LS=""
REFIRE_LAUNCH=""
REFIRE_SETTINGS=""
declare -A REFIRE_PID=()
declare -A REFIRE_FROM=()
REFIRE_AD_BEFORE=0
REFIRE_CSCB_BEFORE=0
NOLS_MARK_FROM=0
NOLS_SEED_ROW=""
NOLS_STUB_PID=""
NOLS_STUB_ARGV=()
NOLS_HOOK_WORDS=()

# The harness-only step legs. Two rows the harness spawns early (the store
# and operator legs need their sessions older than a bound); ids no row
# holds for the seeded sessions; the name the scenario-25 statement writes.
T4_FIN_ID="t0-t4-finished"
T4_KILL_ID="t0-t4-kill"
T4_UNUSABLE_NAME="t0.t4.unusable"
T4_LEFTOVER_ID="t0-t4-leftover-id"
T4_ENV_ID="t0-t4-env-id"
T4_OTHER_ID="t0-t4-other-id"
T4_BORROWED_ID="cscb_t0_borrowed_other"
T4_LEFTOVER="t0-t4-leftover"
T4_UNLABELLED="t0-t4-unlabelled"
T4_ENV_ONLY="t0-t4-env-only"
T4_BORROWED="slack_bot_t0_borrowed"
T4_OTHER_STORE="t0-t4-other-store"
# The [tmux] settings the store leg writes to the scenario HOME's
# agent-director config.toml once the re-fire legs are done (they need
# agent-director's defaults): the starting-session bound and the stopping
# window at their safe minimums, in seconds. At the defaults (300 s, 90 s)
# agent-director makes the include-finished kill only of a session at least
# 300 s old.
T4_STARTING_BOUND_S=60
T4_STOPPING_WINDOW_S=30
# Bound on a row reporting in, and on a killed session ending, in seconds.
T4_REPORT_WAIT_S=30
T4_END_WAIT_S=15
# The find-missing loop's interval in its leg, in seconds.
T4_FM_INTERVAL_S=2
# Set by the legs: the leftover's session id, pane id and token, and the
# unlabelled and env-only sessions' ids.
T4_LEFTOVER_SID=""
T4_LEFTOVER_PANE=""
T4_LEFTOVER_TOKEN=""
T4_ENV_SID=""



# The stub_direct leg's linger on exit: how long the stub must keep running
# after a `/exit` it does not end on, and the bound on its exit after the
# release signal (the lingering stub reads stdin with a 1 s timeout), in
# seconds.
STUB_LINGER_HOLD_S=2
STUB_RELEASE_WAIT_S=5

# The fmk-driver legs' persona, its one channel and its working directory
# (made by the first driver leg).
DRV_NAME="${SCENARIO_TAG}_drv"
DRV_CHANNEL="C0T0DRV01"
DRV_WORK=""

# The closing enforcement's FAIL line, after `FAIL: <test>: `, up to its list
# of the assertions not passed.
ENFORCEMENT_LINE='the script exited 0 without the closing assertions ('

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# call_count [<log>]: print the number of `call` lines in <log> (the
# agent-director shim's log by default; 0 when there is none).
call_count() {
    local log="${1:-${SCENARIO_AD_SHIM_LOG}}"
    if [[ ! -f "${log}" ]]; then
        echo 0
        return 0
    fi
    _scenario_complete_log "${log}" | awk -F'\t' '$1 == "call" { n++ } END { print n + 0 }'
}

# last_call_line [<log>]: print <log>'s last `call` line (the agent-director
# shim's log by default).
last_call_line() {
    _scenario_complete_log "${1:-${SCENARIO_AD_SHIM_LOG}}" | awk -F'\t' '$1 == "call" { l = $0 } END { print l }'
}

# line_count <file>: print how many lines <file> holds (0 when there is none).
line_count() {
    if [[ ! -f "$1" ]]; then
        echo 0
        return 0
    fi
    wc -l < "$1" | tr -d ' '
}

# True when <a> < <b>, both seconds with decimals.
time_before() {
    awk -v a="$1" -v b="$2" 'BEGIN { exit !(a < b) }'
}

# Print the seconds from <a> to <b>, both seconds with decimals.
seconds_between() {
    awk -v a="$1" -v b="$2" 'BEGIN { printf "%.3f\n", b - a }'
}

# read_call <step> <line>: split one `call` line into CALL_TIME, CALL_PID,
# CALL_PPID, CALL_PARENT (the parent's command line, an array) and CALL_WORDS
# (the argv after argv[0], an array); fail unless it has the format's six
# fields and its quoted fields parse (through scenario.sh's
# `_scenario_eval_words`).
read_call() {
    local step="$1" line="$2" nf kind parent words
    nf="$(awk -F'\t' '{ print NF }' <<< "${line}")"
    [[ "${nf}" == 6 ]] || fail "${step}: shim log line has ${nf} field(s), not 6: ${line}"
    IFS=$'\t' read -r kind CALL_TIME CALL_PID CALL_PPID parent words <<< "${line}"
    [[ "${kind}" == call ]] || fail "${step}: shim log line's kind is '${kind}', not call"
    [[ "${CALL_TIME}" =~ ^[0-9]+\.[0-9]{6}$ ]] \
        || fail "${step}: shim log line's time '${CALL_TIME}' is not seconds with six decimals"
    [[ "${CALL_PID}" =~ ^[0-9]+$ && "${CALL_PPID}" =~ ^[0-9]+$ ]] \
        || fail "${step}: shim log line's pid '${CALL_PID}' or ppid '${CALL_PPID}' is not a number"
    CALL_PARENT=()
    if [[ "${parent}" != '?' ]]; then
        _scenario_eval_words CALL_PARENT "${parent}" || fail "${step}: shim log line's parent field does not parse: ${parent}"
    fi
    _scenario_eval_words CALL_WORDS "${words}" || fail "${step}: shim log line's words field does not parse: ${words}"
}

# same_words <array-name> <array-name>: true when both arrays hold the same
# elements in the same order.
same_words() {
    local -n same_a="$1" same_b="$2"
    local i
    (( ${#same_a[@]} == ${#same_b[@]} )) || return 1
    for i in "${!same_a[@]}"; do
        [[ "${same_a[i]}" == "${same_b[i]}" ]] || return 1
    done
}

# Print the words, each `printf %q`-quoted, so a failure shows where they differ.
quoted() {
    local q
    printf -v q '%q ' "$@"
    printf '%s\n' "${q% }"
}

# expect_shim_in_place <step> <binary> [<path>]: <path> (default the
# standard path) holds the shim (a regular executable file, not a symlink, the
# fixture byte for byte, carrying its marker line) and the file behind it is
# <binary>, byte for byte.
expect_shim_in_place() {
    local step="$1" binary="$2" path="${3:-${SCENARIO_AD_BIN}}"
    [[ -f "${path}" && ! -L "${path}" ]] || fail "${step}: ${path} is not a regular file"
    grep -qxF -- "${SCENARIO_AD_SHIM_MARKER}" "${path}" || fail "${step}: ${path} does not carry the shim's marker"
    cmp -s -- "${SCENARIO_AD_SHIM_SRC}" "${path}" || fail "${step}: ${path} is not the shim ${SCENARIO_AD_SHIM_SRC}"
    [[ -x "${path}" ]] || fail "${step}: the shim at ${path} is not executable"
    [[ -f "${path}.real" && ! -L "${path}.real" && -x "${path}.real" ]] \
        || fail "${step}: no executable regular file behind the shim at ${path}.real"
    cmp -s -- "${binary}" "${path}.real" || fail "${step}: the binary behind the shim is not ${binary}"
}

# expect_ad_version <step> <version> [<commit>]: a harness call of `version`
# through the shim answers <version> (and <commit>, when given).
expect_ad_version() {
    local step="$1" want="$2" want_commit="${3:-}" got got_commit
    ad_capture version
    (( AD_RC == 0 )) || fail "${step}: agent-director version exited ${AD_RC}: $(head -c 300 "${AD_ERR}")"
    got="$(jq -r '.version // empty' "${AD_OUT}")" || fail "${step}: version printed no JSON: $(head -c 300 "${AD_OUT}")"
    [[ "${got}" == "${want}" ]] || fail "${step}: a call through the shim reports version '${got}', not ${want}"
    if [[ -n "${want_commit}" ]]; then
        got_commit="$(jq -r '.commit // empty' "${AD_OUT}")"
        [[ "${got_commit}" == "${want_commit}" ]] \
            || fail "${step}: a call through the shim reports commit '${got_commit}', not ${want_commit}"
    fi
}

# expect_fails_in_home <step> <home> <reason> <command> [<arg>...]: run the
# command in a subshell with HOME=<home>; fail unless it exits non-zero with
# a FAIL line of this test carrying <reason>. Either failure of it names
# <reason>.
expect_fails_in_home() {
    local step="$1" home="$2" reason="$3"
    shift 3
    local out="${SCENARIO_ROOT}/expect-fails.out" rc=0 line
    # Rebind paths to the fixture HOME while retaining its installed stage.
    # The subshell keeps the scenario's paths and enforcement snapshots intact.
    (
        export HOME="${home}"
        _scenario_ad_contract "${SCENARIO_AD_CONTRACT_VERSION}"
        "$@"
    ) > "${out}" 2>&1 || rc=$?
    if (( rc == 0 )); then
        sed 's/^/  | /' "${out}" >&2
        fail "${step}: '$*' with HOME ${home} succeeded, not failing with '${reason}'"
    fi
    line="$(grep -m1 '^FAIL:' "${out}" || true)"
    if [[ "${line}" != "FAIL: ${TEST_NAME}: "*"${reason}"* ]]; then
        sed 's/^/  | /' "${out}" >&2
        fail "${step}: '$*' with HOME ${home} failed without '${reason}'"
    fi
}

# Print a digest of everything under <dir>: each entry's path, type, size,
# mode and modification time, and each file's SHA-256.
tree_digest() {
    (
        cd "$1" || exit 1
        find . -printf '%p %y %s %m %T@\n' | LC_ALL=C sort
        find . -type f -exec sha256sum {} + | LC_ALL=C sort
    )
}

# shim_call <name> <arg>...: run the tmux shim by its path from the scenario's
# shell, standard input from /dev/null; set SHIM_RC, SHIM_OUT and SHIM_ERR
# (its standard output and error, in files named after <name>).
shim_call() {
    local name="$1"
    shift
    SHIM_OUT="${SCENARIO_ROOT}/shim-${name}.out"
    SHIM_ERR="${SCENARIO_ROOT}/shim-${name}.err"
    SHIM_RC=0
    "${SCENARIO_TMUX_SHIM_BIN}/tmux" "$@" < /dev/null > "${SHIM_OUT}" 2> "${SHIM_ERR}" || SHIM_RC=$?
}

# expect_shim_refused <step>: the last shim_call exited 1, wrote nothing to
# standard output and one line to standard error, the shim's own (`tmux-shim:`),
# not tmux's.
expect_shim_refused() {
    local step="$1" n
    if (( SHIM_RC != 1 )) || [[ -s "${SHIM_OUT}" ]]; then
        sed 's/^/  | /' "${SHIM_OUT}" "${SHIM_ERR}" >&2
        fail "${step}: the call exited ${SHIM_RC} (not 1) or wrote to standard output"
    fi
    n="$(line_count "${SHIM_ERR}")"
    if [[ "${n}" != 1 ]] || ! grep -q '^tmux-shim: ' "${SHIM_ERR}"; then
        sed 's/^/  | /' "${SHIM_ERR}" >&2
        fail "${step}: standard error holds ${n} line(s), not the shim's one tmux-shim: line"
    fi
}

# True when the scenario's tmux server holds a session named exactly <name>
# (asked with the real tmux).
has_session() {
    "${SCENARIO_REAL_TMUX}" has-session -t "=$1" 2> /dev/null
}

# expect_ad_error <step> <err_name>: the last ad_capture failed with <err_name>.
expect_ad_error() {
    local step="$1" want="$2"
    if (( AD_RC == 0 )) || ! grep -qF "\"err_name\":\"${want}\"" "${AD_OUT}" "${AD_ERR}"; then
        sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
        fail "${step}: agent-director exited ${AD_RC} without ${want}"
    fi
}

# expect_row_state <step> <instance-id> <state>: a harness get of the row
# shows <state>.
expect_row_state() {
    local step="$1" id="$2" want="$3" got
    ad_capture_retry get --instance-id "${id}"
    (( AD_RC == 0 )) || fail "${step}: harness get of ${id} exited ${AD_RC}: $(head -c 300 "${AD_ERR}")"
    got="$(jq -r '.state // empty' "${AD_OUT}")"
    [[ "${got}" == "${want}" ]] || fail "${step}: row ${id} is '${got}', not ${want}"
}

# True when a harness get of row <instance-id> shows <state>.
row_state_is() {
    ad_capture get --instance-id "$1"
    (( AD_RC == 0 )) && [[ "$(jq -r '.state // empty' "${AD_OUT}")" == "$2" ]]
}

# last_tmux_line_with <after> <fragment>...: print the last tmux shim log line
# after line <after> that holds every fixed-string <fragment>.
last_tmux_line_with() {
    local after="$1" line frag hit=""
    shift
    while IFS= read -r line; do
        for frag in "$@"; do
            [[ "${line}" == *"${frag}"* ]] || continue 2
        done
        hit="${line}"
    done < <(tail -n "+$(( after + 1 ))" "${SCENARIO_TMUX_SHIM_LOG}")
    printf '%s\n' "${hit}"
}

# True when the tmux shim log holds more than <n> lines.
tmux_log_longer_than() {
    (( $(line_count "${SCENARIO_TMUX_SHIM_LOG}") > $1 ))
}

# Print how many `call` lines of the tmux shim log have as their parent an
# agent-director process (its argv[0] the agent-director shim's path).
tmux_lines_from_ad() {
    local line n=0
    while IFS= read -r line; do
        read_call "tmux lines from agent-director" "${line}"
        [[ "${CALL_PARENT[0]:-}" == */agent-director ]] && n=$(( n + 1 ))
    done < <(_scenario_complete_log "${SCENARIO_TMUX_SHIM_LOG}" | awk -F'\t' '$1 == "call"')
    echo "${n}"
}

# window_copy <dir> <tmux-from> <tmux-to> <ad-from> <ad-to>: write into <dir>
# lines <tmux-from>..<tmux-to> of the tmux shim log, lines <ad-from>..<ad-to>
# of the agent-director shim log (none when from > to) and the whole CSCB
# process record as it stands, under the real files' names.
window_copy() {
    local dir="$1"
    mkdir -p "${dir}"
    _scenario_cscb_after || fail "window copy: could not update the CSCB process record"
    awk -v a="$2" -v b="$3" 'NR >= a && NR <= b' "${SCENARIO_TMUX_SHIM_LOG}" > "${dir}/tmux-shim.log"
    awk -v a="$4" -v b="$5" 'NR >= a && NR <= b' "${SCENARIO_AD_SHIM_LOG}" > "${dir}/agent-director-shim.log"
    cp -- "${SCENARIO_CSCB_RECORD}" "${dir}/cscb-processes"
}

# on_files <dir> <command> [<arg>...]: run <command> in a subshell with the
# assertions and count helpers pointed at <dir>'s tmux-shim.log,
# agent-director-shim.log and cscb-processes; its status passes through. A
# closing assertion run so never counts toward the closing enforcement.
on_files() {
    local dir="$1"
    shift
    (
        SCENARIO_TMUX_SHIM_LOG="${dir}/tmux-shim.log"
        SCENARIO_AD_SHIM_LOG="${dir}/agent-director-shim.log"
        SCENARIO_CSCB_RECORD="${dir}/cscb-processes"
        "$@"
    )
}

# expect_on_files <step> <dir> <pass | fail> <assertion> [<reason>]: run
# <assertion> on <dir>'s files; fail unless it passes (pass) or fails with
# its FAIL line `FAIL: <test>: <assertion>: …<reason>…` (fail).
expect_on_files() {
    local step="$1" dir="$2" want="$3" assertion="$4" reason="${5:-}" out rc=0 line
    out="${dir}/${assertion}.out"
    on_files "${dir}" "${assertion}" > "${out}" 2>&1 || rc=$?
    if [[ "${want}" == pass ]]; then
        if (( rc != 0 )); then
            sed 's/^/  | /' "${out}" >&2
            fail "${step}: ${assertion} failed on ${dir##*/}: $(grep -m1 '^FAIL:' "${out}" || true)"
        fi
        return 0
    fi
    if (( rc == 0 )); then
        sed 's/^/  | /' "${dir}/tmux-shim.log" "${dir}/agent-director-shim.log" >&2
        fail "${step}: ${assertion} passed on ${dir##*/}"
    fi
    line="$(grep -m1 '^FAIL:' "${out}" || true)"
    if [[ "${line}" != "FAIL: ${TEST_NAME}: ${assertion}: "*"${reason}"* ]]; then
        sed 's/^/  | /' "${out}" >&2
        fail "${step}: ${assertion} failed on ${dir##*/} without '${reason}'"
    fi
}

# ---------------------------------------------------------------------------
# Synthetic logs and records (the synthetic_*, count_helpers and
# synthetic_readers legs)
# ---------------------------------------------------------------------------

# A synthetic record: a bot server (PID SYN_SERVER) whose window is 1000 to
# 2000 s, a CSCB CLI run (SYN_RUN) from 1100 to 1200 s; SYN_SHELL is a PID no
# entry holds, with the scenario shell's command line, as a harness call's
# parent is. PIDs above any pid_max, so none is a live process's.
SYN_SERVER=5000001
SYN_RUN=5000002
SYN_SHELL=5000003
SYN_OTHER=5000004
SYN_SERVER_CMD='bun /test-repo/node_modules/claude-slack-channel-bots/src/server.ts'
SYN_RUN_CMD='bun /test-repo/node_modules/.bin/claude-slack-channel-bots list'
SYN_AD_CMD=""  # the agent-director shim's path, quoted as a parent is (set by syn_base)

# syn_line <file> <kind> <time> <pid> <ppid> <parent> <word>...: append one
# line in the shims' format: <parent> as given (already quoted), each <word>
# `printf %q`-quoted.
syn_line() {
    local file="$1" kind="$2" time="$3" pid="$4" ppid="$5" parent="$6" words=""
    shift 6
    if (( $# > 0 )); then
        printf -v words '%q ' "$@"
        words="${words% }"
    fi
    printf '%s\t%s\t%s\t%s\t%s\t%s\n' "${kind}" "${time}" "${pid}" "${ppid}" "${parent}" "${words}" >> "${file}"
}

# syn_base <dir>: write the clean base case into <dir>: the record; an
# agent-director log with the bot server's version probe and its spawn; a
# tmux log with that spawn's new-session, its parent the spawn's
# agent-director process. Every closing assertion passes it.
syn_base() {
    local dir="$1"
    printf -v SYN_AD_CMD '%q spawn' "${SCENARIO_AD_BIN}"
    rm -rf -- "${dir}"
    mkdir -p "${dir}"
    printf 'proc\tserver\t%s\t11\t1000.000000\t%s\n' "${SYN_SERVER}" "${SYN_SERVER_CMD}" > "${dir}/cscb-processes"
    printf 'proc\trun\t%s\t12\t1100.000000\t%s\n' "${SYN_RUN}" "${SYN_RUN_CMD}" >> "${dir}/cscb-processes"
    printf 'gone\t%s\t12\t1200.000000\n' "${SYN_RUN}" >> "${dir}/cscb-processes"
    printf 'gone\t%s\t11\t2000.000000\n' "${SYN_SERVER}" >> "${dir}/cscb-processes"
    : > "${dir}/agent-director-shim.log"
    : > "${dir}/tmux-shim.log"
    syn_line "${dir}/agent-director-shim.log" call 1001.000000 6000001 "${SYN_SERVER}" "${SYN_SERVER_CMD}" version
    syn_line "${dir}/agent-director-shim.log" call 1002.000000 6000002 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        spawn --instance-id cscb_alpha
    syn_line "${dir}/tmux-shim.log" call 1002.100000 7000001 6000002 "${SYN_AD_CMD}" \
        -u new-session -d -s slack_bot_alpha
}

# syn_case <name>: a fresh copy of the base case; print its directory.
syn_case() {
    local dir="${SCENARIO_ROOT}/synthetic/$1"
    syn_base "${dir}"
    printf '%s\n' "${dir}"
}

# ---------------------------------------------------------------------------
# Nested fmk runs (the start_on_010 and closing_enforcement legs)
# ---------------------------------------------------------------------------

# run_nested <name> <ad-start> <body> [<function>...]: write a nested fmk run
# into SCENARIO_ROOT (TEST_NAME <name>, SCENARIO_AD_START <ad-start>, sourcing
# lib/scenario.sh, then REL_VERSION and REL_COMMIT, the <function>s and <body>,
# and a call of <body>), run it, and set NESTED_RC and NESTED_OUT (its output).
run_nested() {
    local name="$1" ad_start="$2" body="$3" script
    shift 3
    script="${SCENARIO_ROOT}/${name}.sh"
    NESTED_OUT="${SCENARIO_ROOT}/${name}.out"
    NESTED_RC=0
    {
        printf '%s\n' '#!/usr/bin/env bash' 'set -euo pipefail'
        printf 'TEST_NAME=%q\n' "${name}"
        printf 'SCENARIO_AD_START=%q\n' "${ad_start}"
        printf 'source %q\n' "${SCENARIO_LIB}"
        printf 'REL_VERSION=%q\nREL_COMMIT=%q\n' "${REL_VERSION}" "${REL_COMMIT}"
        declare -f "$@" "${body}"
        printf '%s\n' "${body}"
    } > "${script}"
    bash "${script}" > "${NESTED_OUT}" 2>&1 || NESTED_RC=$?
}

# expect_nested_markers <step> <marker>...: the nested run printed each
# `CHECK: <marker>` line.
expect_nested_markers() {
    local step="$1" m
    shift
    for m in "$@"; do
        if ! grep -qxF "CHECK: ${m}" "${NESTED_OUT}"; then
            sed 's/^/  | /' "${NESTED_OUT}" >&2
            fail "${step}: the nested run did not get past its check '${m}'"
        fi
    done
}

# expect_nested_only_fail <step> <name> <text>: the nested run exited
# non-zero, and its one FAIL line is `FAIL: <name>: <text>…`.
expect_nested_only_fail() {
    local step="$1" name="$2" want="$3" fails=()
    mapfile -t fails < <(grep '^FAIL:' "${NESTED_OUT}" || true)
    if (( NESTED_RC == 0 || ${#fails[@]} != 1 )) || [[ "${fails[0]}" != "FAIL: ${name}: ${want}"* ]]; then
        sed 's/^/  | /' "${NESTED_OUT}" >&2
        fail "${step}: the nested run exited ${NESTED_RC} with ${#fails[@]} FAIL line(s) (first: ${fails[0]:-none}), not exactly one 'FAIL: ${name}: ${want}…'"
    fi
}

# A stand-in bot server for a nested run (written into its script with
# `declare -f`): a background process of the run, recorded as a bot server
# from now; one agent-director `call` line whose parent it is (a version
# probe) and one tmux `call` line whose parent is that agent-director process,
# both written into the run's own logs at NESTED_T, inside its window, so
# every closing assertion and positive control passes. Sets
# NESTED_SERVER_PID and NESTED_T.
nested_stand_in() {
    local st ad_cmd
    sleep 300 &
    NESTED_SERVER_PID=$!
    st="$(_scenario_proc_starttime "${NESTED_SERVER_PID}")"
    [[ -n "${st}" ]] || fail "stand-in: no start time for ${NESTED_SERVER_PID}"
    NESTED_T="${EPOCHREALTIME/,/.}"
    _scenario_record_proc server "${NESTED_SERVER_PID}" "${st}" "${NESTED_T}" sleep 300
    printf -v ad_cmd '%q version' "${SCENARIO_AD_BIN}"
    printf 'call\t%s\t%s\t%s\t%s\t%s\n' "${NESTED_T}" 6000001 "${NESTED_SERVER_PID}" 'sleep 300' version \
        >> "${SCENARIO_AD_SHIM_LOG}"
    printf 'call\t%s\t%s\t%s\t%s\t%s\n' "${NESTED_T}" 7000001 6000001 "${ad_cmd}" list-sessions \
        >> "${SCENARIO_TMUX_SHIM_LOG}"
}

# The three closing assertions in the run's own shell, each followed by its
# marker.
nested_closing() {
    assert_no_server_tmux
    echo "CHECK: assert_no_server_tmux"
    assert_no_cscb_include_finished
    echo "CHECK: assert_no_cscb_include_finished"
    assert_no_cscb_delete
    echo "CHECK: assert_no_cscb_delete"
}

nested_closing_pass() {
    nested_stand_in
    nested_closing
    echo "PASS: ${TEST_NAME}"
}

nested_violation_after() {
    nested_stand_in
    nested_closing
    # A delete whose parent is the stand-in server, inside its window,
    # written after the closing assertions passed.
    printf 'call\t%s\t%s\t%s\t%s\t%s\n' "${NESTED_T}" 6000002 "${NESTED_SERVER_PID}" 'sleep 300' \
        'delete --instance-id cscb_x' >> "${SCENARIO_AD_SHIM_LOG}"
    echo "CHECK: violating line written"
    echo "PASS: ${TEST_NAME}"
}

nested_closing_elsewhere() {
    local copies="${SCENARIO_ROOT}/copies" keep_tmux keep_ad keep_record
    nested_stand_in
    assert_no_server_tmux
    echo "CHECK: assert_no_server_tmux"
    # In the run's own shell, but over copies of its logs and record.
    mkdir -p "${copies}"
    cp -- "${SCENARIO_TMUX_SHIM_LOG}" "${SCENARIO_AD_SHIM_LOG}" "${SCENARIO_CSCB_RECORD}" "${copies}/"
    keep_tmux="${SCENARIO_TMUX_SHIM_LOG}"
    keep_ad="${SCENARIO_AD_SHIM_LOG}"
    keep_record="${SCENARIO_CSCB_RECORD}"
    SCENARIO_TMUX_SHIM_LOG="${copies}/${keep_tmux##*/}"
    SCENARIO_AD_SHIM_LOG="${copies}/${keep_ad##*/}"
    SCENARIO_CSCB_RECORD="${copies}/${keep_record##*/}"
    assert_no_cscb_include_finished
    echo "CHECK: assert_no_cscb_include_finished over copies"
    SCENARIO_TMUX_SHIM_LOG="${keep_tmux}"
    SCENARIO_AD_SHIM_LOG="${keep_ad}"
    SCENARIO_CSCB_RECORD="${keep_record}"
    # Over the run's own files, but in a subshell.
    ( assert_no_cscb_delete )
    echo "CHECK: assert_no_cscb_delete in a subshell"
    echo "PASS: ${TEST_NAME}"
}

nested_own_failure() {
    nested_stand_in
    echo "CHECK: stand-in"
    fail "planted failure before the closing assertions"
}

# ---------------------------------------------------------------------------
# Live starts (the live_start and mcp_session legs)
# ---------------------------------------------------------------------------

# start_slack_stub <dir> <suffix>: start the Slack stub in a new <dir>,
# answering ok for the token pair with <suffix> and refusing any other; wait
# for its ready file; export CSCB_SLACK_API_URL; set SLACK_STUB_PID and
# SCENARIO_SLACK_RECORD for the active stub's post marks and assertions.
start_slack_stub() {
    local dir="$1" suffix="$2" step="slack stub ${1##*/}" api_url
    mkdir "${dir}" || fail "${step}: could not create ${dir}"
    SCENARIO_SLACK_RECORD="${dir}/record.jsonl"
    python3 - "${suffix}" << 'EOF' | write_file "${dir}/control.json"
import json, sys
print(json.dumps({
    "tokens": [{"suffix": sys.argv[1], "label": sys.argv[1], "auth": "ok", "connections": "ok"}],
    "default": {"auth": "invalid_auth", "connections": "invalid_auth"},
}))
EOF
    (cd "${dir}" && exec bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
        --control "${dir}/control.json" --ready-file "${dir}/ready.json") > "${dir}/stub.out" 2>&1 &
    SLACK_STUB_PID=$!
    track_pid "${SLACK_STUB_PID}"
    wait_for_file "${dir}/ready.json" "${LIVE_STUB_WAIT_S}" "${step}: the Slack stub never wrote its ready file"
    api_url="$(jq -r '.api_url' "${dir}/ready.json")"
    [[ "${api_url}" =~ ^http://127\.0\.0\.1:[0-9]+/api/$ ]] || fail "${step}: the stub's api_url '${api_url}' is not loopback"
    export CSCB_SLACK_API_URL="${api_url}"
}

# ---------------------------------------------------------------------------
# Stub workers (the re-fire legs)
# ---------------------------------------------------------------------------

# jq: a trail record's time (`ts`, UTC with milliseconds) as epoch seconds
# with its milliseconds, as text.
TRAIL_EPOCH_JQ='def epoch: (.ts[0:19] + "Z" | fromdateiso8601 | tostring) + "." + .ts[20:23];'
# The trail records a re-fire leg reads: SessionStart ignored with the hook's
# parent $p; SessionStart fired, or ignored, for instance $id; and SessionStart
# ignored with parent $p for any reason but pid_mismatch, or naming a recorded
# pane process other than $pane.
TRAIL_IGNORED_FROM='.event == "ad.hook.ignored" and .hook_event == "SessionStart" and .parent_pid == $p'
TRAIL_FIRED_FOR='.event == "ad.hook.fired" and .event_name == "SessionStart" and .instance_id == $id'
TRAIL_IGNORED_FOR='.event == "ad.hook.ignored" and .hook_event == "SessionStart" and .instance_id == $id'
TRAIL_NOT_MISMATCH='.event == "ad.hook.ignored" and .hook_event == "SessionStart" and .parent_pid == $p and (.reason != "pid_mismatch" or .row_pane_pid != $pane)'

# trail_read <array-name> <jq-condition> [<jq-option>...]: set the array to
# the times of the trail's records that <jq-condition> keeps, in trail order
# (none when there is no trail yet). The options bind its variables.
# shellcheck disable=SC2034 # trail_read_out is a nameref: it sets the caller's array
trail_read() {
    local -n trail_read_out="$1"
    local cond="$2" out="${SCENARIO_ROOT}/trail-read.out"
    shift 2
    trail_read_out=()
    [[ -f "${REFIRE_TRAIL}" ]] || return 0
    jq -r "$@" "${TRAIL_EPOCH_JQ} select(${cond}) | epoch" "${REFIRE_TRAIL}" > "${out}" \
        || fail "trail: jq could not read ${REFIRE_TRAIL}"
    mapfile -t trail_read_out < "${out}"
}

# Print the number of SessionStart records ignored with parent <pid>.
records_from() {
    local times=()
    trail_read times "${TRAIL_IGNORED_FROM}" --argjson p "$1"
    echo "${#times[@]}"
}

# True when at least <n> SessionStart records were ignored with parent <pid>.
records_from_at_least() {
    (( $(records_from "$1") >= $2 ))
}

# Print the time now, epoch seconds with microseconds.
now_s() {
    printf '%s\n' "${EPOCHREALTIME/,/.}"
}

# Print <a> + <b>, both seconds with decimals.
seconds_plus() {
    awk -v a="$1" -v b="$2" 'BEGIN { printf "%.6f\n", a + b }'
}

# Sleep until the time <t> (epoch seconds); return at once when it has passed.
sleep_until() {
    sleep "$(awk -v t="$1" -v n="$(now_s)" 'BEGIN { d = t - n; printf "%.3f\n", (d > 0 ? d : 0) }')"
}

# True when <pid> runs the scenario's stub `claude`.
stub_running() {
    grep -qzxF -- "${SCENARIO_BIN}/claude" "/proc/$1/cmdline" 2> /dev/null
}

# Only the generic pressed-N shell probe uses this; never inspect an agent pane.
pane_shows() {
    "${SCENARIO_REAL_TMUX}" capture-pane -p -t "$1" 2> /dev/null | grep -F -- "$2" > /dev/null
}

# hold_row <step> <instance-id> <dir-name>: a harness spawn, from the
# scenario's own shell, of row <instance-id> in a working directory selected
# for the silent mode, so its worker never reports in and the row stays
# `pending`. Sets HELD_PID (the worker, the pane's process), HELD_LS (the
# launch start, epoch seconds with milliseconds), HELD_LAUNCH (as status
# printed it) and HELD_SETTINGS (the --settings the worker was given).
hold_row() {
    local step="$1" id="$2" dir argv=() i launch
    dir="$(make_workdir "$3")"
    stub_mode "${dir}" "${STUB_MODE_SILENT}"
    ad_capture spawn "${SCENARIO_CLAUDE_DELIVERY_ARGS[@]}" --agent claude --cwd "${dir}" --instance-id "${id}" --tmux-session-name "${id}" --no-pre-trust
    if (( AD_RC != 0 )); then
        sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
        fail "${step}: harness spawn of ${id} exited ${AD_RC}"
    fi
    HELD_PID="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${id}" '#{pane_pid}')" \
        || fail "${step}: no pane for session ${id}"
    wait_until 10 "${step}: ${id}'s pane process ${HELD_PID} never became the stub" stub_running "${HELD_PID}"
    mapfile -d '' -t argv < "/proc/${HELD_PID}/cmdline"
    HELD_SETTINGS=""
    for i in "${!argv[@]}"; do
        [[ "${argv[i]}" == --settings ]] && HELD_SETTINGS="${argv[i + 1]:-}"
    done
    [[ -n "${HELD_SETTINGS}" ]] || fail "${step}: ${id}'s worker was given no --settings"
    ad_capture_retry status --instance-id "${id}"
    (( AD_RC == 0 )) || fail "${step}: harness status of ${id} exited ${AD_RC}: $(head -c 300 "${AD_ERR}")"
    [[ "$(jq -r '.state // empty' "${AD_OUT}")" == pending ]] \
        || fail "${step}: ${id} reads '$(jq -r '.state // empty' "${AD_OUT}")', not pending"
    launch="$(jq -r '.launch_started_at // empty' "${AD_OUT}")"
    [[ -n "${launch}" ]] || fail "${step}: ${id} reads pending with no launch start"
    HELD_LAUNCH="${launch}"
    HELD_LS="$(date -u -d "${launch}" +%s.%3N)" || fail "${step}: ${id}'s launch start '${launch}' is not a time"
}

# refire_stub <step> <session> <dir> <instance-id> <settings> [<VAR>=<value>...]:
# start a stub worker (the scenario's `claude`) in its own tmux session on
# the scenario's server, as the pane's process, with working directory <dir>,
# AGENT_DIRECTOR_INSTANCE_ID <instance-id>, `--settings <settings>`, no
# CLAUDE_CONFIG_DIR and the given variables. Sets STUB_PID.
refire_stub() {
    local step="$1" session="$2" dir="$3" id="$4" settings="$5"
    shift 5
    "${SCENARIO_REAL_TMUX}" new-session -d -s "${session}" -x 200 -y 50 -c "${dir}" -- \
        env -u CLAUDE_CONFIG_DIR "AGENT_DIRECTOR_INSTANCE_ID=${id}" "$@" "${SCENARIO_BIN}/claude" --settings "${settings}" \
        || fail "${step}: could not start a stub in tmux session ${session}"
    STUB_PID="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${session}" '#{pane_pid}')" \
        || fail "${step}: no pane for session ${session}"
    wait_until 10 "${step}: ${session}'s pane process ${STUB_PID} never became the stub" stub_running "${STUB_PID}"
}

# refire_start <path> [<VAR>=<value>...]: a reporting stub for the held row
# in REFIRE_DIR (made by refire_dir); records its PID and its start time for
# <path>.
refire_start() {
    local path="$1" t
    shift
    t="$(now_s)"
    refire_stub "re-fire ${path}" "t0-refire-${path}" "${REFIRE_DIR}" "${REFIRE_ID}" "${REFIRE_SETTINGS}" "$@"
    REFIRE_PID["${path}"]="${STUB_PID}"
    REFIRE_FROM["${path}"]="${t}"
}

# refire_dir <path> <mode>: make the working directory of <path>'s stub and
# select <mode> for it; sets REFIRE_DIR (its real path).
refire_dir() {
    REFIRE_DIR="$(make_workdir "refire-$1")"
    REFIRE_DIR="$(realpath -e -- "${REFIRE_DIR}")"
    stub_mode "${REFIRE_DIR}" "$2"
}

# expect_reported_at_once <path>: the stub fired SessionStart without Enter.
# This separate process's hook is ignored by AD with its parent PID recorded.
expect_reported_at_once() {
    local step="re-fire $1" pid="${REFIRE_PID[$1]}" times=()
    wait_until 10 "${step}: no SessionStart hook from the stub" records_from_at_least "${pid}" 1
    trail_read times "${TRAIL_IGNORED_FROM}" --argjson p "${pid}"
    awk -v first="${times[0]}" -v started="${REFIRE_FROM[$1]}" -v bound="${REFIRE_FIRST_S}" \
        'BEGIN { exit !(first >= started && first - started <= bound) }' \
        || fail "${step}: SessionStart was not fired within ${REFIRE_FIRST_S}s without Enter"
}



# stop_lines_for <instance-id>: print the shim log's stop lines whose words
# name instance <instance-id> (`… for instance <id>: …`).
stop_lines_for() {
    local id="$1" line words=()
    [[ -f "${SCENARIO_AD_SHIM_LOG}" ]] || return 0
    while IFS= read -r line; do
        _scenario_split_line "${line}" || continue
        _scenario_eval_words words "${_L_RAW_WORDS}" || continue
        [[ "${words[0]:-}" == stub-claude && "${words[6]:-}" == "${id}:" ]] && printf '%s\n' "${line}"
    done < <(_scenario_complete_log "${SCENARIO_AD_SHIM_LOG}" | awk -F'\t' '$1 == "stop"')
    return 0
}

# True when a stop line names instance <instance-id>.
has_stop_line() {
    [[ -n "$(stop_lines_for "$1")" ]]
}

# expect_one_stop_line <step> <instance-id> <pid>: exactly one stop line names
# <instance-id>; it is the shim log's format, kind `stop`, written by <pid>,
# and its words are `stub-claude stopped re-firing SessionStart for instance
# <id>:` and a reason. Sets STOP_WHY (the reason's words) and STOP_T (its
# time, epoch seconds).
expect_one_stop_line() {
    local step="$1" id="$2" pid="$3" lines=() words=() head=() want=()
    mapfile -t lines < <(stop_lines_for "${id}")
    if (( ${#lines[@]} != 1 )); then
        printf '  | %s\n' ${lines[@]+"${lines[@]}"} >&2
        fail "${step}: ${#lines[@]} stop line(s) name instance ${id}, not exactly one"
    fi
    _scenario_split_line "${lines[0]}" || fail "${step}: the stop line is not in the shim log's format: ${lines[0]}"
    [[ "${_L_KIND}" == stop ]] || fail "${step}: the stop line's kind is '${_L_KIND}'"
    [[ "${_L_PID}" == "${pid}" ]] || fail "${step}: the stop line's pid is ${_L_PID}, not the stub's ${pid}"
    _scenario_eval_words words "${_L_RAW_WORDS}" || fail "${step}: the stop line's words do not parse: ${_L_RAW_WORDS}"
    head=("${words[@]:0:7}")
    want=(stub-claude stopped re-firing SessionStart for instance "${id}:")
    same_words head want || fail "${step}: the stop line's words begin $(quoted "${head[@]}"), not $(quoted "${want[@]}")"
    STOP_WHY=("${words[@]:7}")
    STOP_T="$(awk -v us="${_L_US}" 'BEGIN { printf "%.6f\n", us / 1000000 }')"
}

# expect_none_after <step> <what> <time> <record-time>...: no record time is
# at or after <time>.
expect_none_after() {
    local step="$1" what="$2" t="$3" r
    shift 3
    for r in "$@"; do
        time_before "${r}" "${t}" || fail "${step}: ${what} at ${r}, after ${t}"
    done
}

# refire_gap_out <time>...: print the first two consecutive times whose gap is
# outside REFIRE_GAP_MIN_S..REFIRE_GAP_MAX_S, and the gap; nothing when none.
refire_gap_out() {
    printf '%s\n' "$@" | awk -v lo="${REFIRE_GAP_MIN_S}" -v hi="${REFIRE_GAP_MAX_S}" '
        NR > 1 { g = $1 - prev; if (g < lo || g > hi) { printf "%s then %s (%.3fs)\n", prev, $1, g; exit } }
        { prev = $1 }'
}

# ---------------------------------------------------------------------------
# Exit hooks
# ---------------------------------------------------------------------------

# The trap stopped the scenario's tmux server: the PID the tmux_and_store leg
# saw is gone and no tmux server answers on any socket under SCENARIO_ROOT.
tmux_server_gone() {
    local sock
    if [[ -n "${T0_TMUX_PID}" ]] && pid_alive "${T0_TMUX_PID}"; then
        fail "teardown: the scenario's tmux server (PID ${T0_TMUX_PID}) is still running after the trap"
    fi
    while IFS= read -r -d '' sock; do
        if timeout 5 "${SCENARIO_REAL_TMUX}" -S "${sock}" list-sessions > /dev/null 2>&1; then
            fail "teardown: a tmux server still answers on ${sock} after the trap"
        fi
    done < <(find "${SCENARIO_ROOT}" -type s -print0 2> /dev/null)
}

remove_outside_home() {
    if [[ -n "${OUTSIDE_HOME}" && "${OUTSIDE_HOME}" == /tmp/test-0-outside-home.* ]]; then
        rm -rf -- "${OUTSIDE_HOME}"
    fi
}

on_exit tmux_server_gone
on_exit remove_outside_home

# ---------------------------------------------------------------------------
# Legs
# ---------------------------------------------------------------------------

leg_isolation() {
    local step="isolation" passwd_home real_root real_home release_dir dir found entries=()
    [[ "${HOME}" == "${SCENARIO_ROOT}/home" && "${HOME}" == "${SCENARIO_HOME}" && -d "${HOME}" ]] \
        || fail "${step}: HOME '${HOME}' is not the scenario HOME ${SCENARIO_ROOT}/home"
    real_root="$(realpath -e -- "${SCENARIO_ROOT}")"
    real_home="$(realpath -e -- "${HOME}")"
    [[ "${real_home}" == "${real_root}"/* ]] \
        || fail "${step}: HOME resolves to ${real_home}, outside SCENARIO_ROOT ${real_root}"
    passwd_home="$(getent passwd "$(id -u)" | cut -d: -f6)"
    [[ -n "${passwd_home}" && "${real_home}" != "${passwd_home}" ]] \
        || fail "${step}: HOME is the container user's own home '${passwd_home}'"
    [[ "${TMUX_TMPDIR:-}" == "${SCENARIO_ROOT}/tmux" && -d "${TMUX_TMPDIR}" ]] \
        || fail "${step}: TMUX_TMPDIR '${TMUX_TMPDIR:-}' is not ${SCENARIO_ROOT}/tmux"
    [[ -z "${TMUX+set}" && -z "${TMUX_PANE+set}" ]] || fail "${step}: TMUX or TMUX_PANE is set"

    release_dir="${SCENARIO_RELEASE_BIN%/*}"
    IFS=: read -r -a entries <<< "${PATH}"
    [[ "${entries[0]:-}" == "${SCENARIO_BIN}" ]] \
        || fail "${step}: PATH starts with '${entries[0]:-}', not the scenario's bin ${SCENARIO_BIN}"
    for dir in "${entries[@]}"; do
        [[ "${dir}" == /* ]] || fail "${step}: PATH holds the relative or empty entry '${dir}'"
        [[ "${dir}" != "${release_dir}" ]] || fail "${step}: PATH holds the image's default agent-director directory ${release_dir}"
        [[ ! -e "${dir}/agent-director" && ! -L "${dir}/agent-director" ]] \
            || fail "${step}: PATH entry ${dir} holds an agent-director"
    done
    found="$(type -a -P agent-director || true)"
    [[ -z "${found}" ]] || fail "${step}: the scenario shell finds an agent-director: ${found}"
    [[ "$(type -P claude || true)" == "${SCENARIO_BIN}/claude" ]] \
        || fail "${step}: claude resolves to '$(type -P claude || true)', not ${SCENARIO_BIN}/claude"
    cmp -s -- "${SCENARIO_FIXTURES}/stub-claude.sh" "${SCENARIO_BIN}/claude" \
        || fail "${step}: ${SCENARIO_BIN}/claude is not the stub"
    [[ "$(type -P bun || true)" == /* ]] || fail "${step}: bun is not found on the scenario's PATH"

    [[ "${SCENARIO_AD_BIN}" == "${SCENARIO_AD_ROOT}/bin/agent-director" ]] \
        || fail "${step}: SCENARIO_AD_BIN ${SCENARIO_AD_BIN} is not the scenario HOME's standard path"
    [[ "${SCENARIO_AD_SHIM_LOG}" == "${SCENARIO_AD_ROOT}/bin/agent-director-shim.log" ]] \
        || fail "${step}: SCENARIO_AD_SHIM_LOG ${SCENARIO_AD_SHIM_LOG} is not beside the standard path"
    for found in agent-director-shim.log agent-director.real; do
        [[ ! -e "${passwd_home}/.config/agent-director/bin/${found}" ]] \
            || fail "${step}: the container user's own ${passwd_home}/.config/agent-director/bin holds ${found}"
    done
}

leg_real_binary() {
    local step="real binary" before out got got_commit
    before="$(call_count)"
    out="$("${SCENARIO_AD_BIN}.real" version)" || fail "${step}: ${SCENARIO_AD_BIN}.real version failed"
    got="$(jq -r '.version // empty' <<< "${out}")"
    got_commit="$(jq -r '.commit // empty' <<< "${out}")"
    [[ "${got}" == "${REL_VERSION}" && "${got_commit}" == "${REL_COMMIT}" ]] \
        || fail "${step}: the binary behind the shim reports ${got} ${got_commit}, not the recorded ${REL_VERSION} ${REL_COMMIT}"
    [[ "$(call_count)" == "${before}" ]] || fail "${step}: running the real binary by its own name added a shim log line"
}

leg_setup_install() {
    local step="setup install"
    expect_shim_in_place "${step}: after the setup's install" "${SCENARIO_RELEASE_BIN}"
    expect_ad_version "${step}" "${REL_VERSION}" "${REL_COMMIT}"
    expect_shim_in_place "${step}: agent-director-admin after the setup's install" "${SCENARIO_RELEASE_ADMIN}" \
        "${SCENARIO_AD_ROOT}/admin/agent-director-admin"
    [[ -f "${SCENARIO_AD_ROOT}/state.db" ]] || fail "${step}: no store at ${SCENARIO_AD_ROOT}/state.db"
}

leg_harness_call_log() {
    local step="harness call log" before t_before t_after mine=()
    local want=(get --instance-id "t0 no such row")
    before="$(call_count)"
    t_before="${EPOCHREALTIME/,/.}"
    ad_capture "${want[@]}"
    t_after="${EPOCHREALTIME/,/.}"
    grep -qF '"err_name"' "${AD_OUT}" "${AD_ERR}" \
        || fail "${step}: the call got no answer from agent-director (exit ${AD_RC})"
    [[ "$(call_count)" == "$(( before + 1 ))" ]] || fail "${step}: the call did not add exactly one call line"
    HARNESS_CALL_LINE="$(last_call_line)"
    read_call "${step}" "${HARNESS_CALL_LINE}"
    awk -v a="${t_before}" -v t="${CALL_TIME}" -v b="${t_after}" 'BEGIN { exit !(a <= t && t <= b) }' \
        || fail "${step}: the line's time ${CALL_TIME} is not between ${t_before} and ${t_after}"
    [[ "${CALL_PPID}" == "$$" ]] || fail "${step}: the line's parent is ${CALL_PPID}, not the scenario's shell $$"
    [[ "${CALL_PID}" != "$$" ]] || fail "${step}: the line's pid is the scenario's shell"
    mapfile -d '' -t mine < "/proc/$$/cmdline"
    same_words CALL_PARENT mine \
        || fail "${step}: the line's parent command line $(quoted "${CALL_PARENT[@]}") is not the shell's $(quoted "${mine[@]}")"
    same_words CALL_WORDS want || fail "${step}: the line's words $(quoted "${CALL_WORDS[@]}") are not the argv $(quoted "${want[@]}")"
}

leg_version_probe() {
    local step="version probe" probe="${SCENARIO_ROOT}/version-probe.ts" out err before rc=0 got
    out="${SCENARIO_ROOT}/version-probe.out"
    err="${SCENARIO_ROOT}/version-probe.err"
    cat > "${probe}" << 'EOF'
// The installed package's agent-director client, resolved from its src/:
// discovery and the version probe, as a CSCB process makes them.
import { homedir } from 'node:os'
const [pkgSrc] = process.argv.slice(2)
const client = await import(Bun.resolveSync('agent-director', pkgSrc))
const found = await client.resolveSystemBinary()
console.log(JSON.stringify({ home: homedir(), path: found.path, version: found.version }))
EOF
    before="$(call_count)"
    bun --no-install "${probe}" "${SCENARIO_REPO}/node_modules/claude-slack-channel-bots/src" > "${out}" 2> "${err}" || rc=$?
    if (( rc != 0 )); then
        sed 's/^/  | /' "${out}" "${err}" >&2
        fail "${step}: bun exited ${rc}"
    fi
    got="$(jq -r '.home' "${out}")"
    [[ "${got}" == "${HOME}" ]] || fail "${step}: bun's home is '${got}', not the scenario HOME ${HOME}"
    got="$(jq -r '.path' "${out}")"
    [[ "${got}" == "${SCENARIO_AD_BIN}" ]] || fail "${step}: the client resolved '${got}', not the shim at ${SCENARIO_AD_BIN}"
    got="$(jq -r '.version' "${out}")"
    [[ "${got}" == "${REL_VERSION}" ]] || fail "${step}: the probe got version '${got}', not the recorded ${REL_VERSION}"
    [[ "$(call_count)" == "$(( before + 1 ))" ]] || fail "${step}: the probe did not add exactly one call line"
    read_call "${step}" "$(last_call_line)"
    [[ "${CALL_WORDS[0]:-}" == version ]] || fail "${step}: the probe's line has words $(quoted "${CALL_WORDS[@]}"), not version …"
    [[ "${CALL_PPID}" != "$$" && ( "${CALL_PARENT[0]:-}" == */bun || "${CALL_PARENT[0]:-}" == bun ) ]] \
        || fail "${step}: the probe's line has parent $(quoted "${CALL_PARENT[@]}") (${CALL_PPID}), not bun"
}

leg_tmux_and_store() {
    local step="tmux and store" work row_socket info sock_path store_id got
    work="$(make_workdir self-check)"
    stub_mode "${work}" "${STUB_MODE_AT_ONCE}"
    ad_capture spawn "${SCENARIO_CLAUDE_DELIVERY_ARGS[@]}" --agent claude --cwd "${work}" --instance-id "${T0_ROW_ID}" \
        --tmux-session-name "${T0_SESSION}" --no-pre-trust --label "t0=spawned"
    if (( AD_RC != 0 )); then
        sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
        fail "${step}: harness spawn exited ${AD_RC}"
    fi
    ad_capture_retry get --instance-id "${T0_ROW_ID}"
    (( AD_RC == 0 )) || fail "${step}: harness get exited ${AD_RC}: $(head -c 300 "${AD_ERR}")"
    row_socket="$(jq -r '.tmux_socket // empty' "${AD_OUT}")"
    [[ "${row_socket}" == "${TMUX_TMPDIR}"/* && -S "${row_socket}" ]] \
        || fail "${step}: the row's tmux socket '${row_socket}' is not a socket under ${TMUX_TMPDIR}"
    got="$(jq -r '.labels.t0 // empty' "${AD_OUT}")"
    [[ "${got}" == spawned ]] || fail "${step}: the spawned row's label t0 is '${got}', not spawned"

    # The scenario shell's tmux (by TMUX_TMPDIR) reaches the session, on the
    # row's socket, and the server is this scenario's.
    info="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${T0_SESSION}" '#{socket_path} #{pid}')" \
        || fail "${step}: the scenario shell's tmux does not reach session ${T0_SESSION}"
    sock_path="${info% *}"
    T0_TMUX_PID="${info##* }"
    [[ "${sock_path}" == "${row_socket}" ]] \
        || fail "${step}: the scenario shell's tmux talks to ${sock_path}, not the row's ${row_socket}"
    [[ "${T0_TMUX_PID}" =~ ^[0-9]+$ ]] || fail "${step}: tmux reported server PID '${T0_TMUX_PID}'"
    grep -qzxF -- "SCENARIO_ROOT=${SCENARIO_ROOT}" "/proc/${T0_TMUX_PID}/environ" \
        || fail "${step}: tmux server ${T0_TMUX_PID} does not carry this scenario's SCENARIO_ROOT"

    store_id="$(ad_store_id)"
    [[ "${store_id}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: ad_store_id printed '${store_id}'"
    T0_STORE_ID="${store_id}"
    ad_store_edit "UPDATE spawns SET labels = '{\"t0\":\"edited\"}' WHERE instance_id = '${T0_ROW_ID}'"
    ad_capture_retry get --instance-id "${T0_ROW_ID}"
    (( AD_RC == 0 )) || fail "${step}: harness get after the edit exited ${AD_RC}"
    got="$(jq -r '.labels.t0 // empty' "${AD_OUT}")"
    [[ "${got}" == edited ]] || fail "${step}: harness get after ad_store_edit shows label t0 '${got}', not edited"
}

leg_swap() {
    local step="swap" got_commit
    swap_ad_binary 0.10.0 "${step}: to 0.10.0"
    expect_shim_in_place "${step}: after the swap to 0.10.0" "${SCENARIO_AD_010_BIN}"
    expect_ad_version "${step}: after the swap to 0.10.0" 0.10.0
    got_commit="$(jq -r '.commit // empty' "${AD_OUT}")"
    [[ "${got_commit}" != "${REL_COMMIT}" ]] || fail "${step}: 0.10.0 reports the release's commit"
    swap_ad_binary release "${step}: back to the release"
    expect_shim_in_place "${step}: after the swap back" "${SCENARIO_RELEASE_BIN}"
    expect_ad_version "${step}: after the swap back" "${REL_VERSION}" "${REL_COMMIT}"
}

leg_reinstall() {
    local step="reinstall" store_id work worker_pid terminal_state
    ad_capture_retry get "${SCENARIO_AD_ID_FLAG}" "${T0_ROW_ID}"
    (( AD_RC == 0 )) || fail "${step}: cannot read the fixture before quiescence"
    work="$(jq -er '.cwd' "${AD_OUT}")"
    worker_pid="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${T0_SESSION}:" '#{pane_pid}')"
    # Wait for AD reporting before the bounded shutdown.
    wait_until "${SCENARIO_SEED_REPORT_S}" "${step}: fixture must report in before shutdown" \
        nested_seed_row_reported "${T0_ROW_ID}"
    nested_quiesce_seed_row "${T0_ROW_ID}" "${T0_SESSION}" "${worker_pid}"
    terminal_state="$(jq -r '.state' "${AD_OUT}")"
    install_ad_release "${step}: install.sh again"
    expect_shim_in_place "${step}: after install.sh and its re-shim" "${SCENARIO_RELEASE_BIN}"
    expect_shim_in_place "${step}: agent-director-admin after install.sh and its re-shim" "${SCENARIO_RELEASE_ADMIN}" \
        "${SCENARIO_AD_ROOT}/admin/agent-director-admin"
    expect_ad_version "${step}" "${REL_VERSION}" "${REL_COMMIT}"
    store_id="$(ad_store_id)"
    [[ "${store_id}" == "${T0_STORE_ID}" ]] || fail "${step}: the store id changed from ${T0_STORE_ID} to ${store_id}"
    nested_expect_row "${T0_ROW_ID}" "${T0_SESSION}" '{"t0":"edited"}' "${terminal_state}"
    # Later shim checks need a live fixture again; create it after reinstall.
    ad_capture spawn "${SCENARIO_CLAUDE_DELIVERY_ARGS[@]}" --agent claude --cwd "${work}" --instance-id "${T0_ROW_ID}" \
        --tmux-session-name "${T0_SESSION}" --no-pre-trust --reuse-finished --label "t0=edited"
    (( AD_RC == 0 )) || fail "${step}: fixture respawn failed: $(head -c 300 "${AD_ERR}")"
    nested_expect_row "${T0_ROW_ID}" "${T0_SESSION}" '{"t0":"edited"}'
    T0_TMUX_PID="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${T0_SESSION}:" '#{pid}')"

}

leg_hide_restore() {
    local step="hide and restore"
    hide_ad_install "${step}: hide"
    [[ ! -e "${SCENARIO_AD_BIN}" && ! -L "${SCENARIO_AD_BIN}" ]] || fail "${step}: a file is at ${SCENARIO_AD_BIN} after the hide"
    [[ ! -e "${SCENARIO_AD_BIN}.real" && ! -L "${SCENARIO_AD_BIN}.real" ]] \
        || fail "${step}: a file is at ${SCENARIO_AD_BIN}.real after the hide"
    [[ -f "${SCENARIO_AD_SHIM_LOG}" ]] || fail "${step}: the shim log went with the hide"
    restore_ad_install "${step}: restore"
    expect_shim_in_place "${step}: after the restore" "${SCENARIO_RELEASE_BIN}"
    expect_ad_version "${step}: after the restore" "${REL_VERSION}" "${REL_COMMIT}"
}

leg_log_kept() {
    local step="log kept" bad
    grep -qxF -- "${HARNESS_CALL_LINE}" "${SCENARIO_AD_SHIM_LOG}" \
        || fail "${step}: the harness call's line is gone from the shim log"
    bad="$(awk -F'\t' 'NF != 6 || ($1 != "call" && $1 != "stop") { print NR; exit }' "${SCENARIO_AD_SHIM_LOG}")"
    [[ -z "${bad}" ]] || fail "${step}: shim log line ${bad} does not have the format's six fields and a known kind"
}

# The body of the nested fmk run of leg_start_on_010 (written into its script
# with `declare -f`, after it sourced lib/scenario.sh with
# SCENARIO_AD_START=0.10.0). Each check prints its marker once it passed.
nested_start_on_010() {
    local step="0.10.0 start" file store_id
    expect_shim_in_place "${step}: after the setup's install" "${SCENARIO_AD_010_BIN}"
    echo "CHECK: 0.10.0 behind the shim"
    while IFS= read -r -d '' file; do
        ! cmp -s -- "${SCENARIO_RELEASE_BIN}" "${file}" || fail "${step}: ${file} is the release's binary"
    done < <(find "${HOME}" -type f -print0)
    echo "CHECK: no release binary"
    [[ ! -e "${SCENARIO_AD_ROOT}/state.db" ]] || fail "${step}: a store exists before the release's install"
    echo "CHECK: no store"
    expect_ad_version "${step}: a call through the shim" 0.10.0
    echo "CHECK: 0.10.0 answers"
    install_ad_release "${step}: install_ad_release"
    expect_shim_in_place "${step}: after install_ad_release" "${SCENARIO_RELEASE_BIN}"
    echo "CHECK: release behind the shim"
    expect_ad_version "${step}: after install_ad_release" "${REL_VERSION}" "${REL_COMMIT}"
    echo "CHECK: release answers"
    store_id="$(ad_store_id)"
    [[ "${store_id}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: ad_store_id printed '${store_id}'"
    echo "CHECK: store id"
    echo "PASS: ${TEST_NAME}"
}

leg_start_on_010() {
    local step="0.10.0 start" name="test-0-fmk-nested-start-on-010"
    run_nested "${name}" 0.10.0 nested_start_on_010 expect_shim_in_place expect_ad_version
    expect_nested_markers "${step}" "0.10.0 behind the shim" "no release binary" "no store" \
        "0.10.0 answers" "release behind the shim" "release answers" "store id"
    # It started no bot server, so it cannot meet the closing assertions'
    # positive controls: it exits 0 without them, and the trap fails it.
    expect_nested_only_fail "${step}" "${name}" \
        "${ENFORCEMENT_LINE}assert_no_server_tmux, assert_no_cscb_include_finished, assert_no_cscb_delete: not passed in its own shell)"
}

leg_guard_refusals() {
    local step="guard refusals" link real_outside before home reason backup="${SCENARIO_ROOT}/t0-guard-backup.db"
    OUTSIDE_HOME="$(mktemp -d /tmp/test-0-outside-home.XXXXXX)" || fail "${step}: could not make a HOME outside SCENARIO_ROOT"
    # Deliberate pre-0.12 decoy: real 0.10 binary, old layout and id column.
    # A decoy install and store each helper would act on, were it not refused.
    mkdir -p "${OUTSIDE_HOME}/.agent-director/bin"
    cp -- "${SCENARIO_AD_010_BIN}" "${OUTSIDE_HOME}/.agent-director/bin/agent-director"
    sqlite3 "${OUTSIDE_HOME}/.agent-director/state.db" \
        "CREATE TABLE store_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO store_meta VALUES ('store_id', '0123456789abcdef'); CREATE TABLE spawns (claude_instance_id TEXT PRIMARY KEY, labels TEXT NOT NULL DEFAULT '{}');" \
        || fail "${step}: could not make the decoy store"
    link="${SCENARIO_ROOT}/home-link-outside"
    ln -s -- "${OUTSIDE_HOME}" "${link}"
    real_outside="$(realpath -e -- "${OUTSIDE_HOME}")"
    before="$(tree_digest "${OUTSIDE_HOME}")"

    for home in "${OUTSIDE_HOME}" "${link}"; do
        if [[ "${home}" == "${link}" ]]; then
            reason="refused: HOME ${link} resolves to ${real_outside}, which is not under SCENARIO_ROOT"
        else
            reason="refused: HOME '${OUTSIDE_HOME}' is not under SCENARIO_ROOT"
        fi
        expect_fails_in_home "${step}" "${home}" "${reason}" install_ad_shim
        expect_fails_in_home "${step}" "${home}" "${reason}" install_ad_admin_shim
        expect_fails_in_home "${step}" "${home}" "${reason}" check_ad_admin_shim
        expect_fails_in_home "${step}" "${home}" "${reason}" reshim_ad
        expect_fails_in_home "${step}" "${home}" "${reason}" install_ad_release
        expect_fails_in_home "${step}" "${home}" "${reason}" install_ad_010
        expect_fails_in_home "${step}" "${home}" "${reason}" swap_ad_binary release
        expect_fails_in_home "${step}" "${home}" "${reason}" hide_ad_install
        expect_fails_in_home "${step}" "${home}" "${reason}" restore_ad_install
        expect_fails_in_home "${step}" "${home}" "${reason}" install_ad_stand_in 0.10.0 reject
        expect_fails_in_home "${step}" "${home}" "${reason}" restore_ad_install_with_stand_in unparseable pass
        expect_fails_in_home "${step}" "${home}" "${reason}" ad version
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_admin version
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_admin_capture version
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_edit "UPDATE spawns SET labels = '{}'"
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_id
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_row "${T0_ROW_ID}"
        # The copy would land under SCENARIO_ROOT, outside the decoy.
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_backup "${backup}"
        [[ ! -e "${backup}" && ! -L "${backup}" ]] || fail "${step}: the refused ad_store_backup wrote ${backup}"
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_pending_no_launch "${T0_ROW_ID}"
        expect_fails_in_home "${step}" "${home}" "${reason}" stub_mode "${SCENARIO_ROOT}/work" "${STUB_MODE_AT_ONCE}"
        expect_fails_in_home "${step}" "${home}" "${reason}" stub_report_delay "${SCENARIO_ROOT}/work" 1
        expect_fails_in_home "${step}" "${home}" "${reason}" stub_press_enter "${T0_SESSION}"
        expect_fails_in_home "${step}" "${home}" "${reason}" stub_type_line "${T0_SESSION}" "a line"
        expect_fails_in_home "${step}" "${home}" "${reason}" repoint_symlink "${SCENARIO_ROOT}/t0-guard-link" "${SCENARIO_ROOT}/work"
        expect_fails_in_home "${step}" "${home}" "${reason}" stub_type_exit "${T0_SESSION}"
        expect_fails_in_home "${step}" "${home}" "${reason}" write_mcp_config "${SCENARIO_PORT}"
        # The latch scenarios' trail reader (read-only, guarded all the same).
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_trail_events ad.hook.fired
        expect_fails_in_home "${step}" "${home}" "${reason}" stub_release "${T0_SESSION}"
        expect_fails_in_home "${step}" "${home}" "${reason}" write_ad_settings pending_grace_seconds=120
        # The labels, seeding, the human's tmux steps, the store statements,
        # the operator's actions, the find-missing loop and the 0.10.0
        # seeders. Each would act on the scenario's own tmux server or
        # store were its guard not first.
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_new_token "${T0_ROW_ID}"
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_other_store_id
        # shellcheck disable=SC2016 # $1 is a literal tmux session id
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_owner_label 0123456789abcdef '$1' "${T0_ROW_ID}"
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_pane_label 0123456789abcdef %1
        expect_fails_in_home "${step}" "${home}" "${reason}" seed_leftover t0-guard "${T0_ROW_ID}" sleep 1
        expect_fails_in_home "${step}" "${home}" "${reason}" seed_unlabelled t0-guard sleep 1
        expect_fails_in_home "${step}" "${home}" "${reason}" seed_env_only t0-guard "${T0_ROW_ID}" sleep 1
        expect_fails_in_home "${step}" "${home}" "${reason}" seed_borrowed_name t0-guard "${T0_ROW_ID}" sleep 1
        expect_fails_in_home "${step}" "${home}" "${reason}" seed_other_store t0-guard "${T0_ROW_ID}" sleep 1
        expect_fails_in_home "${step}" "${home}" "${reason}" relabel_session "${T0_SESSION}"
        expect_fails_in_home "${step}" "${home}" "${reason}" attach_viewer "${T0_SESSION}"
        expect_fails_in_home "${step}" "${home}" "${reason}" rename_session "${T0_SESSION}" t0-guard
        expect_fails_in_home "${step}" "${home}" "${reason}" set_remain_on_exit "${T0_SESSION}"
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_owner_global_set
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_owner_global_unset
        expect_fails_in_home "${step}" "${home}" "${reason}" respawn_worker_pane "${T0_SESSION}" sleep 1
        expect_fails_in_home "${step}" "${home}" "${reason}" restart_tmux_server
        expect_fails_in_home "${step}" "${home}" "${reason}" rebind_tmux_socket
        expect_fails_in_home "${step}" "${home}" "${reason}" restore_tmux_socket "${SCENARIO_ROOT}/tmux/tmux-0/default.rebound-1"
        expect_fails_in_home "${step}" "${home}" "${reason}" start_second_tmux_server
        expect_fails_in_home "${step}" "${home}" "${reason}" end_worker_without_session_end %1
        expect_fails_in_home "${step}" "${home}" "${reason}" end_stub_mcp_session %1
        # shellcheck disable=SC2016 # $0 is a literal tmux session id
        expect_fails_in_home "${step}" "${home}" "${reason}" end_session '$0'
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_mark_finished "${T0_ROW_ID}" missing
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_seed_pending "${T0_ROW_ID}"
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_store_unusable_name "${T0_ROW_ID}" t0.guard
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_kill_include_finished "${T0_ROW_ID}"
        expect_fails_in_home "${step}" "${home}" "${reason}" ad_delete_unusable_row "${T0_ROW_ID}"
        expect_fails_in_home "${step}" "${home}" "${reason}" run_find_missing_loop 1
        expect_fails_in_home "${step}" "${home}" "${reason}" stop_find_missing_loop
        expect_fails_in_home "${step}" "${home}" "${reason}" find_missing_loop_runs
        expect_fails_in_home "${step}" "${home}" "${reason}" wait_find_missing_runs 1
        expect_fails_in_home "${step}" "${home}" "${reason}" seed_010_row t0-guard t0-guard "${SCENARIO_ROOT}"
        expect_fails_in_home "${step}" "${home}" "${reason}" seed_prepersona_fleet "${SCENARIO_ROOT}/none.json" C0T0GUARD=guard
    done
    [[ "$(tree_digest "${OUTSIDE_HOME}")" == "${before}" ]] \
        || fail "${step}: the HOME outside SCENARIO_ROOT changed under the refused helpers"
}

leg_shim_check() {
    local step="shim check" home="${SCENARIO_ROOT}/home-shim-check" bin
    bin="${home}/.config/agent-director/bin"
    mkdir -p "${bin}"
    cp -- "${SCENARIO_RELEASE_BIN}" "${bin}/agent-director.real"
    cp -- "${SCENARIO_AD_SHIM_SRC}" "${bin}/agent-director"
    chmod 0755 "${bin}/agent-director.real" "${bin}/agent-director"
    ( export HOME="${home}"; _scenario_ad_contract release; check_ad_shim "${step}: a correct layout" ) \
        || fail "${step}: check_ad_shim refused a correct layout"

    rm -f -- "${bin}/agent-director"
    ln -s -- "${SCENARIO_AD_SHIM_SRC}" "${bin}/agent-director"
    expect_fails_in_home "${step}" "${home}" "is a symlink, not the shim" check_ad_shim

    rm -f -- "${bin}/agent-director"
    grep -vxF -- "${SCENARIO_AD_SHIM_MARKER}" "${SCENARIO_AD_SHIM_SRC}" > "${bin}/agent-director"
    chmod 0755 "${bin}/agent-director"
    expect_fails_in_home "${step}" "${home}" "does not carry the shim's marker" check_ad_shim
}

leg_versioned_reshim() {
    local step="versioned re-shim" home="${SCENARIO_ROOT}/home-versioned-reshim" root version
    version=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
    root="${home}/.config/agent-director"
    mkdir -p "${root}/versions/${version}" "${root}/bin" "${root}/admin"
    # Build a private fixture even on the pre-versioned base image. Never
    # change the scenario's active install or the image's release artifacts.
    cp -- "${SCENARIO_RELEASE_BIN}" "${root}/versions/${version}/agent-director"
    cp -- "${SCENARIO_RELEASE_ADMIN}" "${root}/versions/${version}/agent-director-admin"
    chmod 0755 "${root}/versions/${version}/agent-director" "${root}/versions/${version}/agent-director-admin"
    ln -s -- "versions/${version}" "${root}/current"
    ln -s -- ../current/agent-director "${root}/bin/agent-director"
    ln -s -- ../current/agent-director-admin "${root}/admin/agent-director-admin"
    (
        export HOME="${home}"
        _scenario_ad_contract release
        reshim_ad "${step}"
        check_ad_shim "${step}: runtime"
        check_ad_admin_shim "${step}: admin"
    ) || fail "${step}: versioned runtime or admin re-shim failed"
    cmp -s -- "${root}/bin/agent-director.real" "${root}/versions/${version}/agent-director" \
        || fail "${step}: runtime copy differs from its versioned target"
    cmp -s -- "${root}/admin/agent-director-admin.real" "${root}/versions/${version}/agent-director-admin" \
        || fail "${step}: admin copy differs from its versioned target"
    [[ "$(readlink -- "${root}/current")" == "versions/${version}" ]] \
        || fail "${step}: current link changed"
}

leg_tmux_shim_log() {
    local step="tmux shim log" session="t0-shim-log" before t_before t_after got mine=()
    local want=(new-session -d -P -F '#{session_name}' -s "${session}" -e "T0_SHIM_WORDS=a b" -- sleep 600)
    [[ "$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")" == log ]] || fail "${step}: the shim's mode is not log after setup"
    before="$(call_count "${SCENARIO_TMUX_SHIM_LOG}")"
    t_before="${EPOCHREALTIME/,/.}"
    shim_call log "${want[@]}"
    t_after="${EPOCHREALTIME/,/.}"
    if (( SHIM_RC != 0 )); then
        sed 's/^/  | /' "${SHIM_OUT}" "${SHIM_ERR}" >&2
        fail "${step}: the call exited ${SHIM_RC}"
    fi
    # The real tmux ran: the session exists, its -P output reached the
    # caller, and the -e value (with its space) reached the session.
    has_session "${session}" || fail "${step}: no session ${session} after the call"
    [[ "$(cat "${SHIM_OUT}")" == "${session}" ]] || fail "${step}: the call printed '$(cat "${SHIM_OUT}")', not ${session}"
    got="$("${SCENARIO_REAL_TMUX}" show-environment -t "=${session}" T0_SHIM_WORDS)"
    [[ "${got}" == "T0_SHIM_WORDS=a b" ]] || fail "${step}: the session's T0_SHIM_WORDS is '${got}', not 'a b'"

    [[ "$(call_count "${SCENARIO_TMUX_SHIM_LOG}")" == "$(( before + 1 ))" ]] \
        || fail "${step}: the call did not add exactly one call line"
    read_call "${step}" "$(last_call_line "${SCENARIO_TMUX_SHIM_LOG}")"
    awk -v a="${t_before}" -v t="${CALL_TIME}" -v b="${t_after}" 'BEGIN { exit !(a <= t && t <= b) }' \
        || fail "${step}: the line's time ${CALL_TIME} is not between ${t_before} and ${t_after}"
    [[ "${CALL_PPID}" == "$$" ]] || fail "${step}: the line's parent is ${CALL_PPID}, not the scenario's shell $$"
    [[ "${CALL_PID}" != "$$" ]] || fail "${step}: the line's pid is the scenario's shell"
    mapfile -d '' -t mine < "/proc/$$/cmdline"
    same_words CALL_PARENT mine \
        || fail "${step}: the line's parent command line $(quoted "${CALL_PARENT[@]}") is not the shell's $(quoted "${mine[@]}")"
    same_words CALL_WORDS want || fail "${step}: the line's words $(quoted "${CALL_WORDS[@]}") are not the argv $(quoted "${want[@]}")"
    "${SCENARIO_REAL_TMUX}" kill-session -t "=${session}" || fail "${step}: could not kill ${session}"

    # The mode setter.
    tmux_shim_mode wedge 2.5
    [[ "$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")" == "wedge 2.5" ]] \
        || fail "${step}: tmux_shim_mode wedge 2.5 wrote '$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")'"
    tmux_shim_mode log
    expect_fails_in_home "${step}" "${HOME}" "tmux_shim_mode: unknown mode 'bogus'" tmux_shim_mode bogus
    expect_fails_in_home "${step}" "${HOME}" "tmux_shim_mode: mode fail-kill takes no delay" tmux_shim_mode fail-kill 3
    expect_fails_in_home "${step}" "${HOME}" "tmux_shim_mode: delay '3s' is not a number of seconds" tmux_shim_mode wedge 3s
    [[ "$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")" == log ]] || fail "${step}: a refused tmux_shim_mode changed the mode"
}

leg_fail_kill() {
    local step="fail-kill" session="t0-fail-kill"
    "${SCENARIO_REAL_TMUX}" new-session -d -s "${session}" -- sleep 600 || fail "${step}: could not make ${session}"
    tmux_shim_mode fail-kill
    shim_call fk-session kill-session -t "=${session}"
    expect_shim_refused "${step}: kill-session"
    has_session "${session}" || fail "${step}: kill-session killed the session"
    shim_call fk-pane kill-pane -t "=${session}"
    expect_shim_refused "${step}: kill-pane"
    has_session "${session}" || fail "${step}: kill-pane killed the session"
    shim_call fk-alias killp -t "=${session}"
    expect_shim_refused "${step}: killp"
    has_session "${session}" || fail "${step}: killp killed the session"
    shim_call fk-prefix kill-ses -t "=${session}"
    expect_shim_refused "${step}: kill-ses"
    has_session "${session}" || fail "${step}: kill-ses killed the session"
    shim_call fk-global -L default kill-session -t "=${session}"
    expect_shim_refused "${step}: -L default kill-session"
    has_session "${session}" || fail "${step}: -L default kill-session killed the session"
    # A chained call: its first command prints the name were it run.
    shim_call fk-chained display-message -p -t "${session}" '#{session_name}' ';' kill-session -t "=${session}"
    expect_shim_refused "${step}: a chained call holding kill-session"
    has_session "${session}" || fail "${step}: the chained call killed the session"
    # Other commands run.
    shim_call fk-other display-message -p -t "${session}" '#{session_name}'
    (( SHIM_RC == 0 )) && [[ "$(cat "${SHIM_OUT}")" == "${session}" ]] \
        || fail "${step}: display-message exited ${SHIM_RC} printing '$(cat "${SHIM_OUT}")', not ${session}"
    # The next call after a mode change reads the new mode.
    tmux_shim_mode log
    shim_call fk-log kill-session -t "=${session}"
    (( SHIM_RC == 0 )) || fail "${step}: kill-session in log mode, right after the change, exited ${SHIM_RC}"
    ! has_session "${session}" || fail "${step}: kill-session in log mode left the session"
}

# fk_ids <session>: print the session's id and its pane's id, `$N %N` (asked
# with the real tmux).
fk_ids() {
    "${SCENARIO_REAL_TMUX}" display-message -p -t "=$1:" '#{session_id} #{pane_id}'
}

# fk_call <name> <arg>...: `shim_call`, failing unless the call added exactly
# one `call` line to the tmux shim's log (written before the mode acts).
fk_call() {
    local name="$1" before
    shift
    before="$(call_count "${SCENARIO_TMUX_SHIM_LOG}")"
    shim_call "${name}" "$@"
    [[ "$(call_count "${SCENARIO_TMUX_SHIM_LOG}")" == "$(( before + 1 ))" ]] \
        || fail "fail-kill targets: the call ${name} did not add exactly one call line to the shim's log"
}

# True when the scenario's tmux server holds no session named exactly <name>.
fk_no_session() {
    ! has_session "$1"
}

# fail-kill's target list (a harness addition).
leg_fail_kill_targets() {
    local step="fail-kill targets" listed="t0-fk-listed" other="t0-fk-other" ids sid pane other_pane want
    "${SCENARIO_REAL_TMUX}" new-session -d -s "${listed}" -- sleep 600 || fail "${step}: could not make ${listed}"
    "${SCENARIO_REAL_TMUX}" new-session -d -s "${other}" -- sleep 600 || fail "${step}: could not make ${other}"
    ids="$(fk_ids "${listed}")" || fail "${step}: could not read ${listed}'s ids"
    read -r sid pane <<< "${ids}"
    ids="$(fk_ids "${other}")" || fail "${step}: could not read ${other}'s ids"
    read -r _ other_pane <<< "${ids}"

    # The setter writes the mode line, then one target per line.
    tmux_shim_mode fail-kill --targets "${sid}" "${pane}"
    want="$(printf 'fail-kill\n%s\n%s' "${sid}" "${pane}")"
    [[ "$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")" == "${want}" ]] \
        || fail "${step}: the mode file holds '$(tr '\n' '|' < "${SCENARIO_TMUX_SHIM_MODE_FILE}")', not the mode and both targets"

    # A kill aimed at a listed target, in agent-director's forms, a flag
    # cluster's and a chained call's: refused, nothing killed.
    fk_call fkt-pane -u kill-pane -t "${pane}"
    expect_shim_refused "${step}: kill-pane -t ${pane}"
    fk_call fkt-session -u kill-session -t "${sid}"
    expect_shim_refused "${step}: kill-session -t ${sid}"
    fk_call fkt-cluster kill-session -Ct"${sid}"
    expect_shim_refused "${step}: kill-session -Ct${sid}"
    fk_call fkt-chained display-message -p -t "${listed}" '#{session_name}' ';' kill-session -t "${sid}"
    expect_shim_refused "${step}: a chained call holding a listed kill"
    has_session "${listed}" || fail "${step}: a refused kill killed ${listed}"
    [[ "$(fk_ids "${listed}")" == "${sid} ${pane}" ]] || fail "${step}: ${listed}'s pane changed under a refused kill"

    # A kill aimed at an unlisted target runs the real tmux.
    fk_call fkt-other-pane kill-pane -t "${other_pane}"
    (( SHIM_RC == 0 )) || fail "${step}: kill-pane of the unlisted ${other_pane} exited ${SHIM_RC}: $(cat "${SHIM_ERR}")"
    wait_until 10 "${step}: kill-pane of the unlisted ${other_pane} left ${other}" fk_no_session "${other}"
    has_session "${listed}" || fail "${step}: the unlisted kill killed ${listed}"

    # A listed session name matches `=name` and `name:`.
    tmux_shim_mode fail-kill --targets "${listed}"
    fk_call fkt-name-eq kill-session -t "=${listed}"
    expect_shim_refused "${step}: kill-session -t =${listed}"
    fk_call fkt-name-colon kill-pane -t "${listed}:"
    expect_shim_refused "${step}: kill-pane -t ${listed}:"
    has_session "${listed}" || fail "${step}: a refused kill by name killed ${listed}"

    # The setter's refusals leave the mode file as it was.
    want="$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")"
    expect_fails_in_home "${step}" "${HOME}" "tmux_shim_mode: only fail-kill takes --targets" tmux_shim_mode log --targets "${sid}"
    expect_fails_in_home "${step}" "${HOME}" "tmux_shim_mode: --targets names no target" tmux_shim_mode fail-kill --targets
    expect_fails_in_home "${step}" "${HOME}" "is empty or holds a control character" tmux_shim_mode fail-kill --targets ""
    [[ "$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")" == "${want}" ]] || fail "${step}: a refused tmux_shim_mode changed the mode file"

    # A list beside another mode: the shim runs nothing and exits 70.
    printf 'log\n%s\n' "${sid}" | write_file "${SCENARIO_TMUX_SHIM_MODE_FILE}"
    fk_call fkt-list-log kill-session -t "${sid}"
    (( SHIM_RC == 70 )) && grep -q '^tmux-shim: ' "${SHIM_ERR}" \
        || fail "${step}: a list beside mode log gave exit ${SHIM_RC}: $(cat "${SHIM_ERR}")"
    has_session "${listed}" || fail "${step}: the refused call killed ${listed}"

    # Back to `log`: the next kill runs.
    tmux_shim_mode log
    [[ "$(cat "${SCENARIO_TMUX_SHIM_MODE_FILE}")" == log ]] || fail "${step}: tmux_shim_mode log left the list in the mode file"
    fk_call fkt-log kill-session -t "${sid}"
    (( SHIM_RC == 0 )) || fail "${step}: kill-session in log mode exited ${SHIM_RC}"
    ! has_session "${listed}" || fail "${step}: kill-session in log mode left ${listed}"
}

leg_fail_create() {
    local step="fail-create" shim_session="t0-fail-create-shim" id="t0-fail-create" work line ad_pid
    tmux_shim_mode fail-create
    shim_call fc-new-session new-session -d -s "${shim_session}" -- sleep 600
    expect_shim_refused "${step}: new-session"
    shim_call fc-alias new -d -s "${shim_session}" -- sleep 600
    expect_shim_refused "${step}: new"
    shim_call fc-default
    expect_shim_refused "${step}: a call with no command"
    ! has_session "${shim_session}" || fail "${step}: a refused new-session made ${shim_session}"
    shim_call fc-other list-sessions -F '#{session_name}'
    (( SHIM_RC == 0 )) && grep -qxF -- "${T0_SESSION}" "${SHIM_OUT}" \
        || fail "${step}: list-sessions exited ${SHIM_RC} without ${T0_SESSION}"

    # A real agent-director spawn --agent claude with the shim first on its PATH.
    work="$(make_workdir fail-create)"
    PATH="${SCENARIO_TMUX_SHIM_BIN}:${PATH}" ad_capture spawn "${SCENARIO_CLAUDE_DELIVERY_ARGS[@]}" --agent claude --cwd "${work}" --instance-id "${id}" \
        --tmux-session-name "${id}" --no-pre-trust
    expect_ad_error "${step}: the spawn" ErrTmuxSessionCreate
    read_call "${step}" "$(last_call_line)"
    ad_pid="${CALL_PID}"
    line="$(last_tmux_line_with 0 new-session "${id}")"
    [[ -n "${line}" ]] || fail "${step}: the tmux shim logged no new-session for ${id}"
    read_call "${step}" "${line}"
    [[ "${CALL_PPID}" == "${ad_pid}" ]] \
        || fail "${step}: the new-session line's parent is ${CALL_PPID}, not the spawn's agent-director process ${ad_pid}"
    ! has_session "${id}" || fail "${step}: the failed spawn left a session ${id}"
    tmux_shim_mode log
    expect_row_state "${step}" "${id}" pending
}

leg_slow_create() {
    local step="slow-create" id="t0-slow-create" work before line info t_read owner pane deadline
    tmux_shim_mode slow-create "${SLOW_CREATE_DELAY_S}"
    before="$(line_count "${SCENARIO_TMUX_SHIM_LOG}")"
    work="$(make_workdir slow-create)"
    PATH="${SCENARIO_TMUX_SHIM_BIN}:${PATH}" ad_capture spawn "${SCENARIO_CLAUDE_DELIVERY_ARGS[@]}" --agent claude --cwd "${work}" --instance-id "${id}" \
        --tmux-session-name "${id}" --no-pre-trust
    info="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${id}" '#{@ad_owner}|#{@ad_pane}' 2> /dev/null || true)"
    t_read="${EPOCHREALTIME/,/.}"
    tmux_shim_mode log
    line="$(last_tmux_line_with "${before}" new-session "${id}")"
    [[ -n "${line}" ]] || fail "${step}: the tmux shim logged no new-session for ${id}"
    read_call "${step}" "${line}"
    deadline="$(awk -v t="${CALL_TIME}" -v d="${SLOW_CREATE_DELAY_S}" 'BEGIN { printf "%.6f\n", t + d }')"
    time_before "${t_read}" "${deadline}" \
        || fail "${step}: the session was read at ${t_read}, after the shim's delay ended (${deadline}); raise SLOW_CREATE_DELAY_S"
    owner="${info%%|*}"
    pane="${info#*|}"
    [[ " ${owner} " == *" ${id} "* ]] || fail "${step}: session ${id}'s @ad_owner is '${owner}', not naming ${id}, before the delay ended"
    [[ -n "${pane}" && "${info}" == *'|'* ]] || fail "${step}: session ${id} has no @ad_pane before the delay ended"
    expect_ad_error "${step}: the spawn" ErrTmuxUnresponsive
    has_session "${id}" || fail "${step}: the timed-out spawn's session ${id} is gone"
    expect_row_state "${step}" "${id}" pending
}

leg_wedge() {
    local step="wedge" session="t0-wedge" before pid rc=0 t_start t_end elapsed out err
    local want=(new-session -d -s "${session}" -- sleep 600)
    (( WEDGE_DELAY_S > AD_CREATE_TIMEOUT_S )) || fail "${step}: WEDGE_DELAY_S is not longer than the create timeout"
    out="${SCENARIO_ROOT}/shim-wedge.out"
    err="${SCENARIO_ROOT}/shim-wedge.err"
    tmux_shim_mode wedge "${WEDGE_DELAY_S}"
    before="$(line_count "${SCENARIO_TMUX_SHIM_LOG}")"
    t_start="${EPOCHREALTIME/,/.}"
    "${SCENARIO_TMUX_SHIM_BIN}/tmux" "${want[@]}" < /dev/null > "${out}" 2> "${err}" &
    pid=$!
    wait_until 5 "${step}: the call's line was not logged" tmux_log_longer_than "${before}"
    pid_alive "${pid}" || fail "${step}: the call had ended when its line was seen"
    read_call "${step}" "$(last_call_line "${SCENARIO_TMUX_SHIM_LOG}")"
    [[ "${CALL_PID}" == "${pid}" ]] || fail "${step}: the logged line's pid is ${CALL_PID}, not the call's ${pid}"
    same_words CALL_WORDS want || fail "${step}: the line's words $(quoted "${CALL_WORDS[@]}") are not the argv"
    wait "${pid}" || rc=$?
    t_end="${EPOCHREALTIME/,/.}"
    tmux_shim_mode log
    elapsed="$(seconds_between "${t_start}" "${t_end}")"
    (( rc == 1 )) || fail "${step}: the call exited ${rc}, not 1"
    ! time_before "${elapsed}" "${WEDGE_DELAY_S}" || fail "${step}: the call ended after ${elapsed}s, before its ${WEDGE_DELAY_S}s delay"
    [[ ! -s "${out}" ]] || fail "${step}: the call wrote to standard output"
    [[ "$(line_count "${err}")" == 1 ]] && grep -q '^tmux-shim: wedge: ' "${err}" \
        || fail "${step}: standard error is not the shim's one wedge line: $(head -c 300 "${err}")"
    ! has_session "${session}" || fail "${step}: the wedged call made ${session}: it ran tmux"
    [[ "$(line_count "${SCENARIO_TMUX_SHIM_LOG}")" == "$(( before + 1 ))" ]] \
        || fail "${step}: the wedged call logged more than its one line"
}

leg_mode_spawns_not_cscb() {
    local step="mode spawns not CSCB's" n
    n="$(tmux_lines_from_ad)"
    (( n >= 2 )) || fail "${step}: only ${n} tmux line(s) have an agent-director process as their parent, not the fail-create and slow-create spawns'"
    expect_fails_in_home "${step}" "${HOME}" "assert_no_server_tmux: positive control" assert_no_server_tmux
}

leg_path_wiring() {
    local step="path wiring" out="${SCENARIO_ROOT}/path-wiring.out" got rc=0 entries=() dir needle pid st
    cscb_run printenv PATH > "${out}"
    got="$(cat "${out}")"
    [[ "${got}" == "${SCENARIO_TMUX_SHIM_BIN}:${PATH}" ]] \
        || fail "${step}: a cscb_run command's PATH is '${got}', not the shim's bin directory, then the scenario's PATH"
    needle="$(awk -F'\t' 'NF == 6 && $1 == "proc" && $2 == "run" && $6 == "printenv PATH"' "${SCENARIO_CSCB_RECORD}")"
    [[ -n "${needle}" && "$(wc -l <<< "${needle}")" == 1 ]] \
        || fail "${step}: the record holds no single run entry for 'printenv PATH'"
    IFS=$'\t' read -r _ _ pid st _ <<< "${needle}"
    [[ "${pid}" =~ ^[0-9]+$ && "${st}" =~ ^[0-9]+$ ]] || fail "${step}: the run entry's PID '${pid}' or start time '${st}' is not a number"
    [[ -n "$(awk -F'\t' -v p="${pid}" -v s="${st}" '$1 == "gone" && $2 == p && $3 == s && $4 ~ /^[0-9]+\.[0-9][0-9][0-9][0-9][0-9][0-9]$/' \
        "${SCENARIO_CSCB_RECORD}")" ]] || fail "${step}: the record has no gone entry for the ended run ${pid}"
    cscb_run false || rc=$?
    (( rc == 1 )) || fail "${step}: cscb_run false returned ${rc}, not 1"

    IFS=: read -r -a entries <<< "${PATH}"
    for dir in "${entries[@]}"; do
        [[ "${dir}" != "${SCENARIO_TMUX_SHIM_BIN}" ]] || fail "${step}: the scenario's shell has the tmux shim on its PATH"
    done
    [[ "$(type -P tmux)" == "${SCENARIO_REAL_TMUX}" ]] \
        || fail "${step}: the scenario's shell finds tmux at '$(type -P tmux)', not the real ${SCENARIO_REAL_TMUX}"
}

leg_live_start() {
    local step="live start" creds work config_dir tmux_before ad_before
    local tmux_after ad_after server_path line n lines=()
    creds="${SCENARIO_ROOT}/credentials"
    mkdir -m 700 "${creds}"
    config_dir="${SCENARIO_ROOT}/claude-config"
    mkdir -p "${config_dir}"
    work="$(make_workdir live)"
    stub_mode "${work}" "${STUB_MODE_AT_ONCE}"

    # The Slack stub: one token pair, answered ok; any other refused.
    start_slack_stub "${SCENARIO_ROOT}/slack-stub" livev1

    printf '{"bot_token": "%s", "app_token": "%s"}\n' "$(fake_token bot livev1)" "$(fake_token app livev1)" \
        | write_file "${creds}/live.json" 600
    write_config << EOF
{
  "personas": [
    {
      "name": "${LIVE_NAME}",
      "agent": "claude", "agent_delivery": "busy_send",
      "credentials_file": "${creds}/live.json",
      "working_directory": "${work}",
      "claude_config_dir": "${config_dir}",
      "channels": [{ "id": "C0T0LIVE1", "delivery": "all" }],
      "permission_prompts": "C0T0LIVE1"
    }
  ],
  "bind": "127.0.0.1",
  "port": ${SCENARIO_PORT},
  "health_check_interval": 0,
  "exit_timeout": 5
}
EOF

    tmux_before="$(line_count "${SCENARIO_TMUX_SHIM_LOG}")"
    ad_before="$(line_count "${SCENARIO_AD_SHIM_LOG}")"
    start_server --live
    wait_for_log "$(completion_match 1)" "${LIVE_START_WAIT_S}" "${step}: the start pass never completed"
    expect_completion 1 "${step}" "0 not brought up"
    # The stub reports immediately through its SessionStart hook.
    wait_until "${LIVE_REPORT_WAIT_S}" "${step}: row ${LIVE_INSTANCE_ID} never reported in (waiting)" \
        row_state_is "${LIVE_INSTANCE_ID}" waiting
    tmux_after="$(line_count "${SCENARIO_TMUX_SHIM_LOG}")"
    ad_after="$(line_count "${SCENARIO_AD_SHIM_LOG}")"

    # The bot server is a recorded CSCB process with the shim first on PATH.
    server_path="$(tr '\0' '\n' < "/proc/${SERVER_PID}/environ" | sed -n 's/^PATH=//p')"
    [[ "${server_path}" == "${SCENARIO_TMUX_SHIM_BIN}":* ]] \
        || fail "${step}: the bot server's PATH '${server_path}' does not start with the tmux shim's ${SCENARIO_TMUX_SHIM_BIN}"
    [[ -n "$(awk -F'\t' -v p="${SERVER_PID}" '$1 == "proc" && $2 == "server" && $3 == p' "${SCENARIO_CSCB_RECORD}")" ]] \
        || fail "${step}: the record holds no server entry for the bot server ${SERVER_PID}"

    # Startup reports through SessionStart; no CSCB pane or key call is needed.
    for verb in read-pane send-keys; do
        mapfile -t lines < <(cscb_ad_calls "${verb}" "${LIVE_INSTANCE_ID}")
        (( ${#lines[@]} == 0 )) || fail "${step}: startup made ${#lines[@]} automatic ${verb} call(s)"
    done
    # No harness call is counted as CSCB's.
    mapfile -t lines < <(cscb_ad_calls "")
    (( ${#lines[@]} >= 1 )) || fail "${step}: cscb_ad_calls printed no call of the bot server"
    for line in "${lines[@]}"; do
        read_call "${step}" "${line}"
        [[ "${CALL_PPID}" != "$$" ]] || fail "${step}: cscb_ad_calls printed a harness call: ${line}"
    done

    # No tmux line has the bot server as its parent.
    n="$(_scenario_complete_log "${SCENARIO_TMUX_SHIM_LOG}" | awk -F'\t' -v p="${SERVER_PID}" '$1 == "call" && $4 == p { n++ } END { print n + 0 }')"
    [[ "${n}" == 0 ]] || fail "${step}: ${n} tmux line(s) have the bot server ${SERVER_PID} as their parent"

    # The closing assertions pass over this start's own lines, and both
    # positive controls fail over the lines from before it.
    window_copy "${SCENARIO_ROOT}/window-live" "$(( tmux_before + 1 ))" "${tmux_after}" "$(( ad_before + 1 ))" "${ad_after}"
    expect_on_files "${step}: its own lines" "${SCENARIO_ROOT}/window-live" pass assert_no_server_tmux
    expect_on_files "${step}: its own lines" "${SCENARIO_ROOT}/window-live" pass assert_no_cscb_include_finished
    expect_on_files "${step}: its own lines" "${SCENARIO_ROOT}/window-live" pass assert_no_cscb_delete
    window_copy "${SCENARIO_ROOT}/window-before" 1 "${tmux_before}" 1 "${ad_before}"
    expect_on_files "${step}: the lines before it" "${SCENARIO_ROOT}/window-before" fail assert_no_server_tmux "positive control"
    expect_on_files "${step}: the lines before it" "${SCENARIO_ROOT}/window-before" fail assert_no_cscb_include_finished "positive control"

    stop_server --stop-bots
    stop_tracked_pid "${SLACK_STUB_PID}" 10 "${step}: the Slack stub did not exit on SIGTERM"
}

leg_mcp_session() {
    local step="MCP session" creds work config_dir ref connected session stub_pid client_pid s0 verb t_conn conn_line
    local window="${SCENARIO_ROOT}/mcp-session-window.log" hits
    local -A before=()
    creds="${SCENARIO_ROOT}/credentials-mcp"
    mkdir -m 700 "${creds}"
    config_dir="${SCENARIO_ROOT}/claude-config-mcp"
    mkdir -p "${config_dir}"
    work="$(make_workdir mcp)"
    stub_mode "${work}" "${STUB_MODE_AT_ONCE}"
    ref="$(persona_ref "${MCP_NAME}")"
    connected="$(matcher "[slack] Session connected: persona ${ref}")"

    # A state directory of its own: a start runs the last-applied record of
    # its state directory, so the live start's settings would hold there.
    new_state_dir mcp-session
    start_slack_stub "${SCENARIO_ROOT}/slack-stub-mcp" mcpv1
    printf '{"bot_token": "%s", "app_token": "%s"}\n' "$(fake_token bot mcpv1)" "$(fake_token app mcpv1)" \
        | write_file "${creds}/mcp.json" 600
    write_config << EOF
{
  "personas": [
    {
      "name": "${MCP_NAME}",
      "agent": "claude", "agent_delivery": "busy_send",
      "credentials_file": "${creds}/mcp.json",
      "working_directory": "${work}",
      "claude_config_dir": "${config_dir}",
      "channels": [{ "id": "C0T0MCP01", "delivery": "all" }],
      "permission_prompts": "C0T0MCP01"
    }
  ],
  "bind": "127.0.0.1",
  "port": ${SCENARIO_PORT},
  "health_check_interval": ${MCP_TICK_S},
  "session_restart_delay": ${MCP_RESTART_DELAY_S},
  "exit_timeout": 5
}
EOF

    start_server --live
    wait_for_log "$(completion_match 1)" "${LIVE_START_WAIT_S}" "${step}: the start pass never completed"
    expect_completion 1 "${step}" "0 not brought up"
    wait_until "${LIVE_REPORT_WAIT_S}" "${step}: row ${MCP_INSTANCE_ID} never reported in (waiting)" \
        row_state_is "${MCP_INSTANCE_ID}" waiting
    # The stub opened its session once it reported in, and the server
    # registered it as the persona's.
    wait_for_log "${connected}" "${MCP_CONNECT_WAIT_S}" "${step}: the server never registered the stub's session as ${ref}'s"
    ad_capture_retry get --instance-id "${MCP_INSTANCE_ID}"
    (( AD_RC == 0 )) || fail "${step}: cannot read the MCP worker's row"
    session="$(jq -r '.tmux_session_name // empty' "${AD_OUT}")"
    [[ -n "${session}" ]] || fail "${step}: row ${MCP_INSTANCE_ID} names no tmux session"
    stub_pid="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${session}" '#{pane_pid}')" \
        || fail "${step}: no pane for session ${session}"
    stub_running "${stub_pid}" || fail "${step}: the pane's process ${stub_pid} is not the stub"
    client_pid="$(pgrep -P "${stub_pid}" -f stub-mcp-session.ts || true)"
    [[ "${client_pid}" =~ ^[0-9]+$ ]] || fail "${step}: the stub ${stub_pid} has no single MCP session client child ('${client_pid}')"

    # Health ticks: at least MCP_TICKS more liveness reads of the row by the
    # bot server, over at least MCP_TICKS tick intervals, with the persona
    # connected throughout: no reconnect, relaunch or not-connected line in
    # the server's log, and no send-keys, spawn, resume or kill of the row by
    # a CSCB process.
    t_conn="$(now_s)"
    s0="$(cscb_ad_count status "${MCP_INSTANCE_ID}")"
    for verb in send-keys spawn resume kill; do
        before["${verb}"]="$(cscb_ad_count "${verb}" "${MCP_INSTANCE_ID}")"
    done
    conn_line="$(first_log_line "${connected}")"
    wait_until "${MCP_TICKS_WAIT_S}" "${step}: fewer than ${MCP_TICKS} health ticks read ${MCP_INSTANCE_ID} after it connected" \
        mcp_ticks_or_trouble "${MCP_INSTANCE_ID}" "$(( s0 + MCP_TICKS ))" "${conn_line}"
    sleep_until "$(seconds_plus "${t_conn}" "$(( MCP_TICKS * MCP_TICK_S ))")"
    echo "${TEST_NAME}: ${step}: $(( $(cscb_ad_count status "${MCP_INSTANCE_ID}") - s0 )) status read(s) of ${MCP_INSTANCE_ID} by the server in $(seconds_between "${t_conn}" "$(now_s)")s after it connected"
    tail -n "+$(( conn_line + 1 ))" "${SLACK_STATE_DIR}/server.log" > "${window}"
    hits="$(grep -iE "${MCP_TROUBLE}" "${window}" || true)"
    if [[ -n "${hits}" ]]; then
        sed 's/^/  | /' <<< "${hits}" >&2
        fail "${step}: the server logged a reconnect, relaunch or not-connected line for a connected persona"
    fi
    for verb in send-keys spawn resume kill; do
        [[ "$(cscb_ad_count "${verb}" "${MCP_INSTANCE_ID}")" == "${before[${verb}]}" ]] \
            || fail "${step}: a CSCB process ran ${verb} for ${MCP_INSTANCE_ID} while it was connected"
    done
    expect_row_state "${step}" "${MCP_INSTANCE_ID}" waiting
    expect_interject "${MCP_NAME}" 200 "${step}: with the stub's session held"

    # The mcp_reconnect and mcp_end legs go on with this stub and server.
    MCP_SESSION="${session}"
    MCP_STUB_PID="${stub_pid}"
    MCP_CLIENT_PID="${client_pid}"
    MCP_WORK="${work}"
}

# `/mcp reconnect`, as CSCB types it (with the server's name) and bare, into
# the mcp_session leg's stub while its session client runs.
leg_mcp_reconnect() {
    local step="MCP reconnect" text
    for text in "/mcp reconnect ${SCENARIO_MCP_SERVER_NAME}" "/mcp reconnect"; do
        mcp_reconnect_once "${step}: '${text}'" "${text}"
    done
}

# mcp_reconnect_once <step> <line>: type <line> into MCP_SESSION while the
# session client MCP_CLIENT_PID runs. The client logs its SIGTERM end and is
# gone; a new client, a child of the stub, logs its connection after the
# line; the server logs the old session's end and registers the new one as
# the persona's; the stub still runs. MCP_CLIENT_PID is then the new client.
mcp_reconnect_once() {
    local step="$1" text="$2" old="${MCP_CLIENT_PID}" ref connected disconnected mark n_conn n_disc
    ref="$(persona_ref "${MCP_NAME}")"
    connected="$(matcher "[slack] Session connected: persona ${ref}")"
    disconnected="$(matcher "[slack] Session disconnected" ": persona ${ref}")"
    pid_alive "${old}" || fail "${step}: the session client ${old} is not running before the line"
    mark="$(line_count "${MCP_CLIENT_LOG}")"
    n_conn="$(count_log "${connected}")"
    n_disc="$(count_log "${disconnected}")"
    "${SCENARIO_REAL_TMUX}" send-keys -t "${MCP_SESSION}" "${text}" Enter \
        || fail "${step}: could not type the line into ${MCP_SESSION}"
    wait_until "${MCP_RECONNECT_WAIT_S}" "${step}: the session client ${old} still runs" _scenario_pid_gone "${old}"
    wait_until "${MCP_RECONNECT_WAIT_S}" "${step}: the client log holds no SIGTERM end of ${old}" \
        mcp_log_after "${mark}" "^stub-mcp-session\[${old}\]: SIGTERM: ending the session\$"
    wait_until "${MCP_RECONNECT_WAIT_S}" "${step}: no new session client of the stub ${MCP_STUB_PID} logged its connection" \
        mcp_new_client "${old}" "${mark}"
    wait_for_count "${disconnected}" "$(( n_disc + 1 ))" "${MCP_RECONNECT_WAIT_S}" \
        "${step}: the server never saw the old session end"
    wait_for_count "${connected}" "$(( n_conn + 1 ))" "${MCP_RECONNECT_WAIT_S}" \
        "${step}: the server never registered the new session as ${ref}'s"
    stub_running "${MCP_STUB_PID}" || fail "${step}: the stub ${MCP_STUB_PID} no longer runs"
    MCP_CLIENT_PID="${MCP_FOUND_CLIENT}"
}

# mcp_log_after <mark> <ERE>: true when a line of the client log after line
# <mark> matches <ERE>.
mcp_log_after() {
    awk -v m="$1" 'NR > m' "${MCP_CLIENT_LOG}" | grep -E -- "$2" > /dev/null
}

# mcp_new_client <old> <mark>: true when the stub has one session client
# child, not <old>, whose connection (to the server, its parent the stub) the
# client log holds after line <mark>; sets MCP_FOUND_CLIENT to it.
mcp_new_client() {
    local pid
    pid="$(pgrep -P "${MCP_STUB_PID}" -f stub-mcp-session.ts || true)"
    [[ "${pid}" =~ ^[0-9]+$ && "${pid}" != "$1" ]] || return 1
    mcp_log_after "$2" "^stub-mcp-session\[${pid}\]: connected to .* \(session [^,]+, parent ${MCP_STUB_PID}\)\$" || return 1
    MCP_FOUND_CLIENT="${pid}"
}

# Stop only the transport client: the agent-director row/stub stays waiting.
# The server's actual disconnect handler, not a fixture call, arms backoff.
mcp_drop_for_early() {
    local step="$1" scheduled key n
    key="$(persona_key "${MCP_NAME}")"
    scheduled="$(matcher "[slack] Scheduling restart for persona=${key} in ${MCP_RESTART_DELAY_S}s (backoff)")"
    n="$(count_log "${scheduled}")"
    MCP_EARLY_DROP_AT="$(now_s)"
    kill -TERM "${MCP_CLIENT_PID}" || fail "${step}: could not end the old MCP client"
    wait_until "${MCP_END_WAIT_S}" "${step}: old MCP client still runs" _scenario_pid_gone "${MCP_CLIENT_PID}"
    wait_for_count "${scheduled}" "$(( n + 1 ))" "${MCP_END_WAIT_S}" "${step}: real session drop never armed backoff"
    MCP_EARLY_SCHEDULE_AT="$(now_s)"
    expect_row_state "${step}" "${MCP_INSTANCE_ID}" waiting
}

# Preseed one request only after the previous client stopped, then launch an
# independent SDK client. CSCB performs no restart or /mcp reconnect for it.
# Only client-side submission is ordered before roots release, not server
# arrival. For 2a, the leg cannot fail on fixed code, but may not reach the
# race on a reverted build. The deterministic real-SDK/protocol-fence
# regression is tests/server.test.ts, 'native reconnect mapping (b.a4b)'.
mcp_start_early() {
    local dir="$1" text="$2" args config
    args="$(jq -cn --arg text "${text}" '{chat_id:"C0T0MCP01",reply_in:"channel",text:$text}')"
    MCP_EARLY_ID="$(stub_session_submit "${dir}" reply "${args}")"
    printf -v config '{"mcpServers":{"slack-channel-router":{"type":"http","url":"http://127.0.0.1:%s/mcp"}}}' "${SCENARIO_PORT}"
    bun "${SCENARIO_BIN}/stub-mcp-session.ts" "${config}" "${dir}" --early-call "${MCP_EARLY_ID}" \
        < /dev/null >> "${MCP_CLIENT_LOG}" 2>&1 &
    MCP_EARLY_PID=$!
    track_pid "${MCP_EARLY_PID}"
}

mcp_early_event() {
    local file
    file="$(_scenario_session_file "$1" sessions)"
    [[ -f "${file}" ]] && jq -se --arg id "$2" --arg event "$3" \
        'any(.[]; .id == $id and .event == $event)' "${file}" > /dev/null
}

mcp_expect_early_result() {
    local step="$1" dir="$2" file result
    result="$(stub_session_result "${dir}" "${MCP_EARLY_ID}" "${MCP_EARLY_WAIT_S}")"
    printf '%s: %s: original result %s\n' "${TEST_NAME}" "${step}" "${result}"
    jq -e '.isError == false and (has("error") | not) and (has("status") | not)' <<< "${result}" > /dev/null \
        || fail "${step}: the ORIGINAL early reply did not succeed"
    wait_until "${MCP_EARLY_WAIT_S}" "${step}: original call/roots exchange did not complete" \
        mcp_early_event "${dir}" "${MCP_EARLY_ID}" early_complete
    file="$(_scenario_session_file "${dir}" sessions)"
    jq -se --arg id "${MCP_EARLY_ID}" '
      [.[] | select(.id == $id)] as $r |
      ($r | map(select(.event == "early_http_submitted")) | length) == 1 and
      ([$r[] | .session_id] | unique | length) == 1 and
      [$r[] | .event | select(. != "request")] ==
        ["initialized", "early_http_submitted", "roots_released", "roots_accepted", "early_complete"]' "${file}" > /dev/null \
        || fail "${step}: missing or unordered initialize/submission/roots/original-call evidence"
}

mcp_expect_one_post() {
    local step="$1" after="$2" text="$3"
    # Count every post after the mark, not just a matching subset. The label
    # is selected by the fake token, so the post proves persona client custody.
    jq -se --argjson after "${after}" --arg text "${text}" '
      [.[] | select(.event == "api" and .method == "chat.postMessage" and .seq > $after)] |
      length == 1 and .[0].label == "mcpv1" and .[0].channel == "C0T0MCP01" and .[0].text == $text' \
        "${SCENARIO_SLACK_RECORD}" > /dev/null || fail "${step}: expected exactly one post under the matched persona token"
}

mcp_stop_early() {
    local step="$1" dir="$2" rc=0
    stop_tracked_pid "${MCP_EARLY_PID}" 10 "${step}: independent client did not dispose"
    wait "${MCP_EARLY_PID}" || rc=$?
    (( rc == 0 )) || fail "${step}: independent client exited ${rc}"
    mcp_early_event "${dir}" "${MCP_EARLY_ID}" disposed || fail "${step}: no transport disposal record"
}

# Restore the ordinary stub-owned client for the existing end/reconnect
# contracts. Its poll must skip the early ID already answered, not retry it.
mcp_restore_stub_client() {
    local step="$1" mark old="${MCP_CLIENT_PID}"
    mark="$(line_count "${MCP_CLIENT_LOG}")"
    "${SCENARIO_REAL_TMUX}" send-keys -t "${MCP_SESSION}" "/mcp reconnect" Enter \
        || fail "${step}: could not reconnect the stub's client"
    wait_until "${MCP_RECONNECT_WAIT_S}" "${step}: no replacement stub-owned client connected" mcp_new_client "${old}" "${mark}"
    MCP_CLIENT_PID="${MCP_FOUND_CLIENT}"
}

leg_mcp_early_reply() {
    local step="MCP early reply" after text="${TEST_NAME} original early reply"
    mcp_drop_for_early "${step}"
    after="$(slack_post_mark)"
    mcp_start_early "${MCP_WORK}" "${text}"
    mcp_expect_early_result "${step}" "${MCP_WORK}"
    mcp_expect_one_post "${step}" "${after}" "${text}"
    mcp_stop_early "${step}" "${MCP_WORK}"
    mcp_restore_stub_client "${step}"
}

leg_mcp_early_unmatched() {
    local step="MCP early unmatched" dir after result file rc=0
    dir="$(make_workdir mcp-unmatched)"
    after="$(slack_post_mark)"
    # Attempt metadata shares this authority file. An unmatched call must
    # neither post through the live persona nor change any retained attempt.
    cp "${SLACK_STATE_DIR}/config.json.last-applied" "${SCENARIO_ROOT}/mcp-unmatched-authority.before"
    mcp_start_early "${dir}" "${TEST_NAME} forbidden unmatched reply"
    result="$(stub_session_result "${dir}" "${MCP_EARLY_ID}" "${MCP_EARLY_WAIT_S}")"
    printf '%s: %s: original result %s\n' "${TEST_NAME}" "${step}" "${result}"
    jq -e '.isError == true and .text == "Tool \"reply\" refused: this session is not matched to a persona." and
      (has("error") | not) and (has("status") | not)' <<< "${result}" > /dev/null \
        || fail "${step}: original call lost the exact unmatched-session refusal"
    wait_until "${MCP_END_WAIT_S}" "${step}: unmatched connection was not disposed" _scenario_pid_gone "${MCP_EARLY_PID}"
    wait "${MCP_EARLY_PID}" || rc=$?
    (( rc == 1 )) || fail "${step}: unmatched connection exited ${rc}, expected closed-session exit 1"
    mcp_early_event "${dir}" "${MCP_EARLY_ID}" disposed || fail "${step}: no unmatched transport disposal record"
    file="$(_scenario_session_file "${dir}" sessions)"
    jq -se --arg id "${MCP_EARLY_ID}" '[.[] | select(.id == $id and .event == "early_http_submitted")] | length == 1' \
        "${file}" > /dev/null || fail "${step}: unmatched original was not submitted exactly once"
    jq -se --argjson after "${after}" '[.[] | select(.event == "api" and .method == "chat.postMessage" and .seq > $after)] | length == 0' \
        "${SCENARIO_SLACK_RECORD}" > /dev/null || fail "${step}: unmatched session posted through a persona"
    cmp -s "${SCENARIO_ROOT}/mcp-unmatched-authority.before" "${SLACK_STATE_DIR}/config.json.last-applied" \
        || fail "${step}: unmatched session changed authority/attempt storage"
}

leg_mcp_native_reconnect() {
    local step="MCP native reconnect" key cancelled n after text="${TEST_NAME} original native reconnect reply"
    local verb mark status_before cancel_at due window="${SCENARIO_ROOT}/mcp-native-window.log"
    local -A before=()
    key="$(persona_key "${MCP_NAME}")"
    cancelled="$(matcher "[slack] Cancelled restart timer for persona=${key}")"
    n="$(count_log "${cancelled}")"
    mark="$(line_count "${SLACK_STATE_DIR}/server.log")"
    for verb in send-keys spawn resume kill; do before["${verb}"]="$(cscb_ad_count "${verb}" "${MCP_INSTANCE_ID}")"; done
    mcp_drop_for_early "${step}"
    after="$(slack_post_mark)"
    mcp_start_early "${MCP_WORK}" "${text}"
    # This assertion independently detects 2b: base maps the new session but
    # keeps the automatic timer. It must cancel BEFORE the original backoff.
    wait_for_count "${cancelled}" "$(( n + 1 ))" "${MCP_RECONNECT_WAIT_S}" "${step}: native registration did not cancel the armed restart timer"
    cancel_at="$(now_s)"
    due="$(seconds_plus "${MCP_EARLY_DROP_AT}" "${MCP_RESTART_DELAY_S}")"
    time_before "${cancel_at}" "${due}" || fail "${step}: cancellation came after the backoff could expire"
    mcp_expect_early_result "${step}" "${MCP_WORK}"
    mcp_expect_one_post "${step}" "${after}" "${text}"
    status_before="$(cscb_ad_count status "${MCP_INSTANCE_ID}")"
    wait_until "${MCP_TICKS_WAIT_S}" "${step}: health reads did not resume after native registration" \
        cscb_count_at_least status "${MCP_INSTANCE_ID}" "$(( status_before + MCP_TICKS ))"
    # Observe through the old timer's latest possible due time plus one tick.
    # This is the measured schedule boundary + its configured delay, not a
    # guessed readiness sleep; it catches the old connected-session skip too.
    sleep_until "$(seconds_plus "${MCP_EARLY_SCHEDULE_AT}" "$(( MCP_RESTART_DELAY_S + MCP_TICK_S ))")"
    tail -n "+$(( mark + 1 ))" "${SLACK_STATE_DIR}/server.log" > "${window}"
    ! grep -qE 'Session already reconnected|Session alive but disconnected|[Rr]elaunching|[Rr]econnecting MCP' "${window}" \
        || fail "${step}: restart work ran after the native reconnect"
    for verb in send-keys spawn resume kill; do
        [[ "$(cscb_ad_count "${verb}" "${MCP_INSTANCE_ID}")" == "${before[${verb}]}" ]] \
            || fail "${step}: CSCB ran ${verb} during native recovery"
    done
    mcp_expect_one_post "${step}" "${after}" "${text}"
    [[ "$(count_log "${cancelled}")" == "$(( n + 1 ))" ]] || fail "${step}: duplicate restart timer cancellation"
    expect_row_state "${step}" "${MCP_INSTANCE_ID}" waiting
    # MCP_TROUBLE is scoped to leg_mcp_session's original healthy window;
    # this window deliberately contains disconnect/schedule/cancel lines.
    echo "${TEST_NAME}: ${step}: cancel=${cancel_at} earliest-due=${due}; no restart work through former due time"
    mcp_stop_early "${step}" "${MCP_WORK}"
    mcp_restore_stub_client "${step}"
}

# The mcp_session leg's stub ends (the sentinel, through `stub_type_exit`):
# its session ends with it, and /interject still durably accepts for it.
leg_mcp_end() {
    local step="MCP session end" ref disconnected n key accepted_before
    ref="$(persona_ref "${MCP_NAME}")"
    disconnected="$(matcher "[slack] Session disconnected" ": persona ${ref}")"
    n="$(count_log "${disconnected}")"
    stub_type_exit "${MCP_SESSION}"
    wait_for_count "${disconnected}" "$(( n + 1 ))" "${MCP_END_WAIT_S}" "${step}: the server never saw ${ref}'s session end"
    wait_until 10 "${step}: the stub ${MCP_STUB_PID} still runs after the sentinel" _scenario_pid_gone "${MCP_STUB_PID}"
    wait_until 10 "${step}: the MCP session client ${MCP_CLIENT_PID} outlived the stub" _scenario_pid_gone "${MCP_CLIENT_PID}"
    key="$(persona_key "${MCP_NAME}")"
    accepted_before="$(queue_accepted "${key}" | jq -s 'length')"
    expect_interject "${MCP_NAME}" 200 "${step}: after the stub ended"
    queue_accepted "${key}" > "${SCENARIO_ROOT}/mcp-ended-accepted.jsonl"
    jq -se --argjson want "$(( accepted_before + 1 ))" --arg text "${TEST_NAME} interject" \
        'length == $want and (last | .source == "interject" and .text == $text)' \
        "${SCENARIO_ROOT}/mcp-ended-accepted.jsonl" > /dev/null \
        || fail "${step}: /interject did not append exactly one accepted queue record after the session ended"

    stop_server --stop-bots
    stop_tracked_pid "${SLACK_STUB_PID}" 10 "${step}: the Slack stub did not exit on SIGTERM"
}

# Scan the stub's record and the completion answer after tracked processes stop,
# including when a request or assertion failed before the leg's closing scan.
# The chat answers are not scanned: they echo the leg's own sent text, fake token included.
slack_stub_record_no_leak() {
    local dir="${SCENARIO_ROOT}/slack-stub-record" file
    for file in "${dir}/record.jsonl" "${dir}/completion.out"; do
        [[ -f "${file}" ]] || continue
        [[ "$(count_token_like "${file}")" == 0 ]] || fail 'slack stub record: captured output holds token-like text'
    done
}

restore_slack_stub_api() {
    if [[ -n "$1" ]]; then
        export CSCB_SLACK_API_URL="$1"
    else
        unset CSCB_SLACK_API_URL
    fi
}

# The Slack stub's record (fixtures/slack-stub-server.ts --record): a
# `chat.postMessage` whose text, longer than SLACK_RECORD_CUT, holds a fake
# token is recorded whole with `<token>` in the token's place; the same text
# sent to `chat.update` is recorded cut to SLACK_RECORD_CUT characters after
# the replacement; and the record holds no token-like text. One multi-file
# completion answers every distinct requested ID and title in request order.
leg_slack_stub_record() {
    local step="slack stub record" dir="${SCENARIO_ROOT}/slack-stub-record" prev="${CSCB_SLACK_API_URL-}" token text want got method
    on_exit slack_stub_record_no_leak
    start_slack_stub "${dir}" recv1
    token="$(fake_token bot recv1)"
    printf -v text '%*s' "${SLACK_RECORD_FILLER}" ''
    text="${text// /r} ${token} ${text// /s} end"
    want="${text/"${token}"/<token>}"
    (( ${#want} > SLACK_RECORD_CUT )) || fail "${step}: the recorded text would be ${#want} characters, not longer than ${SLACK_RECORD_CUT}"
    for method in chat.postMessage chat.update; do
        curl -sS --fail --max-time 10 -H "Authorization: Bearer ${token}" --data-urlencode "channel=C0T0REC01" \
            --data-urlencode "text=${text}" "${CSCB_SLACK_API_URL}${method}" > "${dir}/${method}.out" 2>&1 \
            || { restore_slack_stub_api "${prev}"; fail "${step}: the Slack stub did not answer ${method}"; }
    done
    curl -sS --fail --max-time 10 -H "Authorization: Bearer ${token}" --data-urlencode 'channel_id=C0T0REC01' \
        --data-urlencode 'files=[{"id":"F0DIRECT01","title":"a.md"},{"id":"F0DIRECT02","title":"b.png"}]' \
        "${CSCB_SLACK_API_URL}files.completeUploadExternal" > "${dir}/completion.out" 2>&1 \
        || { restore_slack_stub_api "${prev}"; fail "${step}: the Slack stub did not answer multi-file completion"; }
    restore_slack_stub_api "${prev}"
    jq -e -s '. == [{ok: true, files: [{id: "F0DIRECT01", title: "a.md"}, {id: "F0DIRECT02", title: "b.png"}]}]' \
        "${dir}/completion.out" > /dev/null \
        || fail "${step}: completion did not answer ok with every requested file ID and title in order"
    got="$(jq -r 'select(.event == "api" and .method == "chat.postMessage") | .text' "${dir}/record.jsonl")"
    [[ "${got}" == "${want}" ]] \
        || fail "${step}: the recorded chat.postMessage text (${#got} characters) is not the whole text with <token> in the token's place (${#want} characters)"
    got="$(jq -r 'select(.event == "api" and .method == "chat.update") | .text' "${dir}/record.jsonl")"
    [[ "${got}" == "${want:0:${SLACK_RECORD_CUT}}" ]] \
        || fail "${step}: the recorded chat.update text (${#got} characters) is not the text with <token> in the token's place cut to ${SLACK_RECORD_CUT}"
    slack_stub_record_no_leak
    stop_tracked_pid "${SLACK_STUB_PID}" 10 "${step}: the Slack stub did not exit on SIGTERM"
}

# True when CSCB processes made at least <n> <verb> calls naming <instance-id>.
cscb_count_at_least() {
    (( $(cscb_ad_count "$1" "$2") >= $3 ))
}

# mcp_ticks_or_trouble <instance-id> <n> <line>: true when CSCB processes made
# at least <n> status calls naming <instance-id>, or when the server's log
# holds, after its line <line>, a line MCP_TROUBLE matches (so the leg names
# that line rather than the ticks it waited for).
mcp_ticks_or_trouble() {
    tail -n "+$(( $3 + 1 ))" "${SLACK_STATE_DIR}/server.log" | grep -iE "${MCP_TROUBLE}" > /dev/null \
        || cscb_count_at_least status "$1" "$2"
}

# The stub run directly from the scenario's shell (no tmux, no
# agent-director), with hooks that each touch a marker file.
leg_stub_direct() {
    local step="stub direct" dir out="${SCENARIO_ROOT}/stub-direct.out" err="${SCENARIO_ROOT}/stub-direct.err"
    local mark="${SCENARIO_ROOT}/stub-direct-mark" settings got rc=0 before words=() want=() pid
    settings="$(jq -nc --arg m "${mark}" '{hooks: {
        SessionStart: [{hooks: [{type: "command", command: "/usr/bin/touch", args: [($m + ".start")]}]}],
        SessionEnd: [{hooks: [{type: "command", command: "/usr/bin/touch", args: [($m + ".end")]}]}]}}')"

    got="$("${SCENARIO_BIN}/claude" --version)" || fail "${step}: claude --version exited non-zero"
    [[ "${got}" == "2.1.280 (Claude Code)" ]] || fail "${step}: claude --version printed '${got}'"

    # A directory with no selection reports in immediately, with no dialog.
    dir="$(make_workdir stub-default)"
    (cd "${dir}" && exec "${SCENARIO_BIN}/claude" --settings "$(linger_settings "${mark}.default")" < /dev/null) > "${out}" 2> "${err}" &
    pid=$!
    wait "${pid}" || rc=$?
    (( rc == 0 )) || fail "${step}: default at-once stub exited ${rc}"
    [[ "$(cat "${mark}.default.start")" == "${pid}" ]] \
        || fail "${step}: default stub did not fire SessionStart from its own process"
    [[ ! -e "${mark}.default.end" ]] || fail "${step}: EOF unexpectedly fired SessionEnd"
    [[ ! -s "${err}" ]] || fail "${step}: default stub wrote to standard error"

    # Silent: no output, no SessionStart, and the sentinel fires no SessionEnd.
    dir="$(make_workdir stub-silent)"
    stub_mode "${dir}" "${STUB_MODE_SILENT}"
    (cd "${dir}" && printf 'hello\r__CSCB_TEST_EXIT__\r' | "${SCENARIO_BIN}/claude" --settings "${settings}") \
        > "${out}" 2> "${err}" || rc=$?
    (( rc == 0 )) || fail "${step}: the silent stub exited ${rc}"
    [[ ! -s "${err}" ]] || fail "${step}: the silent stub wrote to standard error"
    [[ ! -e "${mark}.start" && ! -e "${mark}.end" ]] || fail "${step}: the silent stub fired a hook"

    # At once, with no AGENT_DIRECTOR_INSTANCE_ID and hooks naming a binary
    # with no shim log beside it: it reports in and fires SessionStart, its
    # first tick writes the one stop line to standard error, and the sentinel
    # fires SessionEnd.
    dir="$(make_workdir stub-no-id)"
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    before="$(line_count "${SCENARIO_AD_SHIM_LOG}")"
    (cd "${dir}" && { sleep "$(seconds_plus "${REFIRE_PERIOD_S}" 1.5)"; printf '__CSCB_TEST_EXIT__\r'; } \
        | env -u AGENT_DIRECTOR_INSTANCE_ID "${SCENARIO_BIN}/claude" --settings "${settings}") > "${out}" 2> "${err}" || rc=$?
    (( rc == 0 )) || fail "${step}: the at-once stub exited ${rc}"
    [[ -e "${mark}.start" && -e "${mark}.end" ]] || fail "${step}: the at-once stub did not fire SessionStart and SessionEnd"
    [[ "$(line_count "${err}")" == 1 ]] || fail "${step}: standard error holds $(line_count "${err}") line(s), not one stop line"
    _scenario_split_line "$(cat "${err}")" && [[ "${_L_KIND}" == stop ]] \
        || fail "${step}: standard error's line is not a stop line in the shim log's format: $(head -c 300 "${err}")"
    _scenario_eval_words words "${_L_RAW_WORDS}" || fail "${step}: the stop line's words do not parse"
    want=(stub-claude stopped re-firing SessionStart for instance -: AGENT_DIRECTOR_INSTANCE_ID is unset or empty)
    same_words words want || fail "${step}: the stop line's words are $(quoted "${words[@]}"), not $(quoted "${want[@]}")"
    [[ "$(line_count "${SCENARIO_AD_SHIM_LOG}")" == "${before}" ]] || fail "${step}: the stub wrote to the shim log"

    stub_direct_start_modes "${step}: startup modes"
    stub_direct_linger "${step}: linger on exit"
    stub_direct_exit_on_pause "${step}: exit on pause"
    stub_direct_composer "${step}: composer"
}

# fifo_stub <step> <dir> <name> <settings>: start the stub in <dir> from the
# scenario's shell with no AGENT_DIRECTOR_INSTANCE_ID, its standard input the
# FIFO <name>.fifo under SCENARIO_ROOT (held open for writing on FIFO_FD), its
# output in <name>.out and <name>.err there; set FIFO_PID, the stub's own PID
# (the subshell execs it through env).
fifo_stub() {
    local step="$1" dir="$2" name="$3" settings="$4" fifo="${SCENARIO_ROOT}/$3.fifo"
    mkfifo -- "${fifo}" || fail "${step}: could not make ${fifo}"
    (cd "${dir}" && exec env -u AGENT_DIRECTOR_INSTANCE_ID "${SCENARIO_BIN}/claude" --settings "${settings}" < "${fifo}") \
        > "${SCENARIO_ROOT}/${name}.out" 2> "${SCENARIO_ROOT}/${name}.err" &
    FIFO_PID=$!
    track_pid "${FIFO_PID}"
    exec {FIFO_FD}> "${fifo}"
}

# Exact main-user receipts (default one), with meaningful LFs retained.
stub_user_receipt_matches() {
    jq -se --arg text "$2" --argjson count "${3:-1}" '
        [.[] | select(.type == "user")] as $users |
        ($users | length) == $count and all($users[];
            .isSidechain == false and .origin.kind == "human" and
            .message.role == "user" and .message.content == $text)
    ' "$1" > /dev/null
}

stub_input_consumed() {
    [[ "$(line_count "$1")" == "$2" ]]
}

# Exercise the complete worker read loop in the image, including no_enter
# text arriving before its CR. All transcript paths belong to this HOME.
stub_direct_composer() {
    local step="$1" dir name=stub-composer mark key transcript consumed rc=0 files=()
    local text=$'<channel source="slack">\n  first line\nsecond line\n</channel>\n'
    dir="$(make_workdir "${name}")"
    mark="${SCENARIO_ROOT}/${name}-mark"
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    fifo_stub "${step}" "${dir}" "${name}" "$(linger_settings "${mark}")"
    wait_until 10 "${step}: no SessionStart" test -s "${mark}.start"
    key="$(printf '%s' "$(realpath -e -- "${dir}")" | sed 's#[/._]#-#g')"
    files=("${HOME}/.claude/projects/${key}/"*.jsonl)
    (( ${#files[@]} == 1 )) && [[ -f "${files[0]}" ]] \
        || fail "${step}: no unique transcript for the stub's working directory"
    transcript="${files[0]}"
    consumed="${SCENARIO_BIN}/stub-claude-input-consumed.${FIFO_PID}"
    : > "${consumed}"
    printf '%s' "${text}" >&"${FIFO_FD}"
    # Each fixed record follows handling one key; no input or screen is read.
    wait_until 10 "${step}: no_enter text was not completely consumed" \
        stub_input_consumed "${consumed}" "${#text}"
    [[ "$(jq -s '[.[] | select(.type == "user")] | length' "${transcript}")" == 0 ]] \
        || fail "${step}: LF submitted text before Enter"
    printf '\r' >&"${FIFO_FD}"
    wait_until 10 "${step}: CR did not write exactly one LF-preserving receipt" \
        stub_user_receipt_matches "${transcript}" "${text}"
    # Both pause clears discard a draft; the following CR submits nothing.
    local draft='discard this draft' expected=$(( ${#text} + 1 )) clear
    for clear in $'\025' $'\003'; do
        printf '%s%s\r' "${draft}" "${clear}" >&"${FIFO_FD}"
        expected=$(( expected + ${#draft} + 2 ))
        wait_until 10 "${step}: clear and CR bytes were not completely consumed" \
            stub_input_consumed "${consumed}" "${expected}"
        stub_user_receipt_matches "${transcript}" "${text}" \
            || fail "${step}: draft clear or blank Enter wrote another user record"
    done
    # CSI-u arrives one byte at a time, as with the terminal's cat reader.
    printf '%s\e[13u' "${text}" >&"${FIFO_FD}"
    expected=$(( expected + ${#text} + 5 ))
    wait_until 10 "${step}: CSI-u bytes were not completely consumed" \
        stub_input_consumed "${consumed}" "${expected}"
    stub_user_receipt_matches "${transcript}" "${text}" 2 \
        || fail "${step}: CSI-u did not write exactly one receipt without escape bytes"
    # A blank Enter writes no second user record; the sentinel still ends it.
    printf '\r__CSCB_TEST_EXIT__\r' >&"${FIFO_FD}"
    wait "${FIFO_PID}" || rc=$?
    exec {FIFO_FD}>&-
    (( rc == 0 )) || fail "${step}: stub exited ${rc} on the sentinel"
    stub_user_receipt_matches "${transcript}" "${text}" 2 \
        || fail "${step}: blank Enter or sentinel wrote another user record"
    [[ "$(cat -- "${mark}.end")" == "${FIFO_PID}" ]] \
        || fail "${step}: sentinel did not fire exactly one SessionEnd from the worker"
}

# A real tty exercises stty/ISIG, which the FIFO checks cannot reach.
# AD <= 0.20 sends C-u, /exit, CR; AD >= 0.21 sends C-c, /exit, CSI-u Enter.
leg_stub_tty_pause() {
    stub_tty_pause_case ad021 C-c csiu
    stub_tty_pause_case ad020 C-u cr
}

stub_tty_pause_case() {
    local name="stub-tty-$1" clear="$2" enter="$3" step="stub tty pause $1"
    local dir mark session pane pid consumed status draft='half typed draft'
    dir="$(make_workdir "${name}")"
    mark="${SCENARIO_ROOT}/${name}-mark"
    status="${SCENARIO_ROOT}/${name}.status"
    session="${SCENARIO_TAG}_${name}"
    stub_mode "${dir}" "${STUB_MODE_EXIT_ON_PAUSE}"
    # The shell records the child's exact exit code because tmux 3.4 can
    # leave pane_dead_status empty. Hook records identify the stub itself.
    "${SCENARIO_REAL_TMUX}" new-session -d -s "${session}" -c "${dir}" -- \
        env -u AGENT_DIRECTOR_INSTANCE_ID -u CLAUDE_CONFIG_DIR \
        bash -c '"$1" --settings "$2"; rc=$?; printf "%s\n" "$rc" > "$3"; exit "$rc"' \
        bash "${SCENARIO_BIN}/claude" "$(linger_settings "${mark}")" "${status}" \
        || fail "${step}: could not start tty stub"
    pane="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${session}:" '#{pane_id}')" \
        || fail "${step}: no pane"
    "${SCENARIO_REAL_TMUX}" set-option -w -t "${pane}" remain-on-exit on
    wait_until 10 "${step}: no SessionStart" test -s "${mark}.start"
    pid="$(cat -- "${mark}.start")"
    [[ "${pid}" =~ ^[0-9]+$ ]] || fail "${step}: SessionStart did not identify one stub PID"
    track_pid "${pid}"
    consumed="${SCENARIO_BIN}/stub-claude-input-consumed.${pid}"
    : > "${consumed}"
    "${SCENARIO_REAL_TMUX}" send-keys -t "${pane}" -l -- "${draft}"
    wait_until 10 "${step}: draft was not consumed" stub_input_consumed "${consumed}" "${#draft}"
    "${SCENARIO_REAL_TMUX}" send-keys -t "${pane}" "${clear}"
    wait_until 10 "${step}: clear byte was not consumed" \
        stub_input_consumed "${consumed}" "$(( ${#draft} + 1 ))"
    pid_alive "${pid}" && [[ "$("${SCENARIO_REAL_TMUX}" display-message -p -t "${pane}" '#{pane_dead}')" == 0 ]] \
        || fail "${step}: stub died after ${clear}"
    [[ ! -e "${mark}.end" ]] || fail "${step}: clear fired SessionEnd"
    "${SCENARIO_REAL_TMUX}" send-keys -t "${pane}" -l -- /exit
    if [[ "${enter}" == csiu ]]; then
        "${SCENARIO_REAL_TMUX}" send-keys -t "${pane}" -l -- $'\e[13u'
    else
        "${SCENARIO_REAL_TMUX}" send-keys -t "${pane}" Enter
    fi
    wait_until "${STUB_RELEASE_WAIT_S}" "${step}: /exit did not exit" test -s "${status}"
    [[ "$(cat -- "${status}")" == 0 ]] || fail "${step}: stub did not exit 0"
    wait_until "${STUB_RELEASE_WAIT_S}" "${step}: stub PID still alive" _scenario_pid_gone "${pid}"
    [[ "$(cat -- "${mark}.end")" == "${pid}" ]] \
        || fail "${step}: expected exactly one SessionEnd from stub PID ${pid}"
    "${SCENARIO_REAL_TMUX}" kill-session -t "=${session}" || fail "${step}: could not remove dead pane"
}

# linger_settings <mark>: --settings JSON whose SessionStart and SessionEnd
# hooks (exec form, /bin/sh) each append their parent's PID to <mark>.start
# and <mark>.end (each path quoted for the shell, jq's `@sh`): the stub's own
# PID when the hook is its direct child.
linger_settings() {
    jq -nc --arg m "$1" '{hooks: {
        SessionStart: [{hooks: [{type: "command", command: "/bin/sh", args: ["-c", ("echo $PPID >> " + (($m + ".start") | @sh))]}]}],
        SessionEnd: [{hooks: [{type: "command", command: "/bin/sh", args: ["-c", ("echo $PPID >> " + (($m + ".end") | @sh))]}]}]}}'
}

# stub_direct_linger <step>: the linger on exit, the stub run on a FIFO
# (`fifo_stub`) with hooks from `linger_settings`. In a directory selected
# for `at-once` (a directory with no linger selected) a C-u and `/exit` line
# fires no hook and the stub keeps running for STUB_LINGER_HOLD_S, until the
# sentinel, which fires SessionEnd once from its own process. In one selected
# for `linger-on-exit`, after report-in (SessionStart from the stub's own
# process), the `/exit` line fires SessionEnd once, from the
# stub's own process, the stub writes its lingering marker
# (SCENARIO_STUB_LINGER_PREFIX and its PID, beside it in SCENARIO_BIN) and
# keeps running for STUB_LINGER_HOLD_S; it ignores further lines, still
# running STUB_LINGER_HOLD_S after them; after SIGUSR1, the signal
# `stub_release` sends to a pane's process (this stub runs on a FIFO, not in a
# pane), it exits 0 within STUB_RELEASE_WAIT_S, its marker removed, with no
# SessionEnd fired again.
# Generic holds and delayed hooks exercise AD transitions without native UI fixtures.
stub_direct_start_modes() {
    local step="$1" dir name mode marker settings rc
    for mode in "${STUB_MODE_MANUAL_START}" "${STUB_MODE_AT_ONCE}"; do
        name="stub-start-${mode}"
        dir="$(make_workdir "${name}")"
        marker="${SCENARIO_ROOT}/${name}.started"
        settings="$(jq -nc --arg m "${marker}" '{hooks:{SessionStart:[{hooks:[{type:"command",command:"/usr/bin/touch",args:[$m]}]}]}}')"
        stub_mode "${dir}" "${mode}"
        if [[ "${mode}" == "${STUB_MODE_AT_ONCE}" ]]; then stub_report_delay "${dir}" 1; fi
        fifo_stub "${step}" "${dir}" "${name}" "${settings}"
        sleep 0.2
        [[ ! -e "${marker}" ]] || fail "${step}: ${mode} reported before its release"
        if [[ "${mode}" == "${STUB_MODE_MANUAL_START}" ]]; then printf '\r' >&"${FIFO_FD}"; fi
        wait_for_file "${marker}" 5 "${step}: ${mode} never fired SessionStart"
        printf '__CSCB_TEST_EXIT__\r' >&"${FIFO_FD}"
        rc=0
        wait "${FIFO_PID}" || rc=$?
        exec {FIFO_FD}>&-
        (( rc == 0 )) || fail "${step}: ${mode} exited ${rc}"
    done
}

stub_direct_linger() {
    local step="$1" dir mark rc=0 name marker
    # The at-once stub: `/exit` ignored, the sentinel ends it.
    name=stub-exit-ignored
    mark="${SCENARIO_ROOT}/${name}-mark"
    dir="$(make_workdir "${name}")"
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    fifo_stub "${step}" "${dir}" "${name}" "$(linger_settings "${mark}")"
    wait_until 10 "${step}: the at-once stub never fired SessionStart" test -s "${mark}.start"
    printf '\x15/exit\r' >&"${FIFO_FD}"
    sleep "${STUB_LINGER_HOLD_S}"
    pid_alive "${FIFO_PID}" || fail "${step}: the at-once stub ended on a /exit line"
    [[ ! -e "${mark}.end" ]] || fail "${step}: the at-once stub fired SessionEnd on a /exit line"
    printf '__CSCB_TEST_EXIT__\r' >&"${FIFO_FD}"
    wait "${FIFO_PID}" || rc=$?
    exec {FIFO_FD}>&-
    (( rc == 0 )) || fail "${step}: the at-once stub exited ${rc} on the sentinel"
    [[ "$(cat -- "${mark}.end")" == "${FIFO_PID}" ]] \
        || fail "${step}: the at-once stub's sentinel SessionEnd record is '$(tr '\n' ' ' < "${mark}.end")', not once from its process ${FIFO_PID}"

    # The linger-on-exit stub.
    name=stub-linger
    mark="${SCENARIO_ROOT}/${name}-mark"
    dir="$(make_workdir "${name}")"
    stub_mode "${dir}" "${STUB_MODE_LINGER_ON_EXIT}"
    fifo_stub "${step}" "${dir}" "${name}" "$(linger_settings "${mark}")"
    wait_until 10 "${step}: the linger-on-exit stub never fired SessionStart" test -s "${mark}.start"
    [[ "$(cat -- "${mark}.start")" == "${FIFO_PID}" ]] \
        || fail "${step}: the linger-on-exit stub's SessionStart record is '$(tr '\n' ' ' < "${mark}.start")', not once from its process ${FIFO_PID}"
    printf '/exit\r' >&"${FIFO_FD}"
    wait_until 10 "${step}: the linger-on-exit stub never fired SessionEnd on /exit" test -s "${mark}.end"
    marker="${SCENARIO_BIN}/${SCENARIO_STUB_LINGER_PREFIX}${FIFO_PID}"
    wait_until 10 "${step}: the linger-on-exit stub wrote no lingering marker ${marker}" test -f "${marker}"
    sleep "${STUB_LINGER_HOLD_S}"
    pid_alive "${FIFO_PID}" \
        || fail "${step}: the linger-on-exit stub ended within ${STUB_LINGER_HOLD_S}s of /exit, before its release"
    [[ "$(cat -- "${mark}.end")" == "${FIFO_PID}" ]] \
        || fail "${step}: the linger-on-exit stub's SessionEnd record is '$(tr '\n' ' ' < "${mark}.end")', not once from its process ${FIFO_PID}"
    # Lines while it lingers are ignored: it still runs STUB_LINGER_HOLD_S
    # after them.
    printf 'hello\r/exit\r' >&"${FIFO_FD}"
    sleep "${STUB_LINGER_HOLD_S}"
    pid_alive "${FIFO_PID}" \
        || fail "${step}: the linger-on-exit stub ended within ${STUB_LINGER_HOLD_S}s of the lines written while it lingered, before its release"
    kill -USR1 "${FIFO_PID}" || fail "${step}: could not signal the lingering stub ${FIFO_PID}"
    wait_until "${STUB_RELEASE_WAIT_S}" "${step}: the linger-on-exit stub still runs ${STUB_RELEASE_WAIT_S}s after its release" \
        _scenario_pid_gone "${FIFO_PID}"
    wait "${FIFO_PID}" || rc=$?
    exec {FIFO_FD}>&-
    (( rc == 0 )) || fail "${step}: the released stub exited ${rc}"
    [[ ! -e "${marker}" ]] || fail "${step}: the released stub left its lingering marker ${marker}"
    [[ "$(line_count "${mark}.end")" == 1 ]] \
        || fail "${step}: the linger-on-exit stub fired SessionEnd $(line_count "${mark}.end") times, not once"
    ! grep -qF 'unknown mode' "${SCENARIO_ROOT}/${name}.err" \
        || fail "${step}: the stub did not know the linger-on-exit mode: $(head -c 300 "${SCENARIO_ROOT}/${name}.err")"
}

# stub_direct_exit_on_pause <step>: the stub run on a FIFO (`fifo_stub`) with
# hooks from `linger_settings`, in a directory selected for `exit-on-pause`.
# After report-in (SessionStart once, from the stub's own process), a C-u and
# `/exit` line (AD <= 0.20; the tty leg also checks AD >= 0.21), fires
# SessionEnd once from the stub's own process and the stub exits 0 within
# STUB_RELEASE_WAIT_S, writing no
# lingering marker.
stub_direct_exit_on_pause() {
    local step="$1" dir mark rc=0 name=stub-exit-on-pause marker
    mark="${SCENARIO_ROOT}/${name}-mark"
    dir="$(make_workdir "${name}")"
    stub_mode "${dir}" "${STUB_MODE_EXIT_ON_PAUSE}"
    fifo_stub "${step}" "${dir}" "${name}" "$(linger_settings "${mark}")"
    wait_until 10 "${step}: the exit-on-pause stub never fired SessionStart" test -s "${mark}.start"
    [[ "$(cat -- "${mark}.start")" == "${FIFO_PID}" ]] \
        || fail "${step}: the exit-on-pause stub's SessionStart record is '$(tr '\n' ' ' < "${mark}.start")', not once from its process ${FIFO_PID}"
    [[ ! -e "${mark}.end" ]] || fail "${step}: the exit-on-pause stub fired SessionEnd before /exit"
    marker="${SCENARIO_BIN}/${SCENARIO_STUB_LINGER_PREFIX}${FIFO_PID}"
    printf '\x15/exit\r' >&"${FIFO_FD}"
    wait_until "${STUB_RELEASE_WAIT_S}" "${step}: the exit-on-pause stub still runs ${STUB_RELEASE_WAIT_S}s after /exit" \
        _scenario_pid_gone "${FIFO_PID}"
    wait "${FIFO_PID}" || rc=$?
    exec {FIFO_FD}>&-
    (( rc == 0 )) || fail "${step}: the exit-on-pause stub exited ${rc} on /exit"
    [[ "$(cat -- "${mark}.end")" == "${FIFO_PID}" ]] \
        || fail "${step}: the exit-on-pause stub's SessionEnd record is '$(tr '\n' ' ' < "${mark}.end" 2> /dev/null)', not once from its process ${FIFO_PID}"
    [[ ! -e "${marker}" ]] || fail "${step}: the exit-on-pause stub wrote a lingering marker ${marker}"
    ! grep -qF 'unknown mode' "${SCENARIO_ROOT}/${name}.err" \
        || fail "${step}: the stub did not know the exit-on-pause mode: $(head -c 300 "${SCENARIO_ROOT}/${name}.err")"
}


# The stub helpers' own refusals, the mode selection file and the MCP config.
# The reconnect checker accepts AD-guarded keys and rejects screen reads,
# bypass flags, foreign parents, early Enter and incomplete pairs.
leg_reconnect_contract() {
    local step="reconnect contract" text enter rows bad
    printf -v text '%q ' --instance-id cscb_control --text '/mcp reconnect slack-channel-router' --no-enter
    printf -v enter '%q ' --instance-id cscb_control --key Enter
    printf -v rows '1\t1.000000\t42\tsend-keys\tcscb_control\t%s\n2\t2.000000\t42\tsend-keys\tcscb_control\t%s' "${text}" "${enter}"
    _scenario_assert_reconnect_rows "${step}" 42 1000 "${rows}"
    printf -v bad '0\t0.500000\t42\tread-pane\tcscb_control\t--n-lines 1\n%s' "${rows}"
    expect_fails_in_home "${step}" "${HOME}" 'automatic reconnect read a pane' _scenario_assert_reconnect_rows "${step}" 42 1000 "${bad}"
    bad="${rows/--no-enter/--no-enter --expect-pane-sha256 abc}"
    expect_fails_in_home "${step}" "${HOME}" 'bypasses the ordinary dialog guard' _scenario_assert_reconnect_rows "${step}" 42 1000 "${bad}"
    bad="${rows/$'\t42\t'/$'\t43\t'}"
    expect_fails_in_home "${step}" "${HOME}" 'not server 42' _scenario_assert_reconnect_rows "${step}" 42 1000 "${bad}"
    bad="${rows/2.000000/1.999999}"
    expect_fails_in_home "${step}" "${HOME}" 'Enter came before 1000 ms' _scenario_assert_reconnect_rows "${step}" 42 1000 "${bad}"
    bad="${rows%%$'\n'*}"
    expect_fails_in_home "${step}" "${HOME}" 'not text then Enter' _scenario_assert_reconnect_rows "${step}" 42 1000 "${bad}"
}

leg_stub_helpers() {
    local step="stub helpers" dir link file got n mark
    dir="$(make_workdir stub-select)"
    expect_fails_in_home "${step}" "${HOME}" "unknown mode 'bogus'" stub_mode "${dir}" bogus
    expect_fails_in_home "${step}" "${HOME}" "refused: /tmp is not under SCENARIO_ROOT" stub_mode /tmp "${STUB_MODE_AT_ONCE}"
    link="${SCENARIO_ROOT}/work/stub-select-outside"
    ln -s /tmp "${link}"
    expect_fails_in_home "${step}" "${HOME}" "refused: ${link} resolves to" stub_mode "${link}" "${STUB_MODE_AT_ONCE}"
    expect_fails_in_home "${step}" "${HOME}" "is not a directory" stub_mode "${dir}/none" "${STUB_MODE_AT_ONCE}"
    # The last selection of a directory wins.
    stub_mode "${dir}" "${STUB_MODE_SILENT}"
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    file="${SCENARIO_BIN}/stub-claude-modes"
    [[ "$(tail -n 1 "${file}")" == "${STUB_MODE_AT_ONCE}"$'\t'"$(realpath -e -- "${dir}")" ]] \
        || fail "${step}: the selection file's last line is '$(tail -n 1 "${file}")'"
    mark="${SCENARIO_ROOT}/stub-select-mark"
    got="$(cd "${dir}" && printf '__CSCB_TEST_EXIT__\r' | "${SCENARIO_BIN}/claude" --settings "$(linger_settings "${mark}")")" \
        || fail "${step}: the stub in ${dir} exited non-zero"
    [[ "$(line_count "${mark}.start")" == 1 && "$(line_count "${mark}.end")" == 1 \
        && "$(cat "${mark}.start")" == "$(cat "${mark}.end")" ]] \
        || fail "${step}: the last at-once selection did not fire matching SessionStart and SessionEnd hooks"

    # The report-in delay setter: its refusals, and the last setting of a
    # directory wins (written as a whole number).
    expect_fails_in_home "${step}" "${HOME}" "'1.5' is not a whole number of seconds" stub_report_delay "${dir}" 1.5
    expect_fails_in_home "${step}" "${HOME}" "'' is not a whole number of seconds" stub_report_delay "${dir}"
    expect_fails_in_home "${step}" "${HOME}" "refused: /tmp is not under SCENARIO_ROOT" stub_report_delay /tmp 1
    expect_fails_in_home "${step}" "${HOME}" "refused: ${link} resolves to" stub_report_delay "${link}" 1
    expect_fails_in_home "${step}" "${HOME}" "is not a directory" stub_report_delay "${dir}/none" 1
    stub_report_delay "${dir}" 5
    stub_report_delay "${dir}" 007
    file="${SCENARIO_BIN}/stub-claude-report-delays"
    [[ "$(tail -n 1 "${file}")" == "7"$'\t'"$(realpath -e -- "${dir}")" ]] \
        || fail "${step}: the report-in delay file's last line is '$(tail -n 1 "${file}")'"
    stub_report_delay "${dir}" 0

    # The linger's release: it names a pane, and refuses before any signal.
    expect_fails_in_home "${step}" "${HOME}" "no pane t0-no-such-pane on the scenario's tmux server" stub_release t0-no-such-pane
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX is set" with_tmux_set stub_release "${T0_SESSION}"

    expect_fails_in_home "${step}" "${HOME}" "tmux send-keys exited" stub_press_enter t0-no-such-pane
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX is set" with_tmux_set stub_press_enter "${T0_SESSION}"
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX_TMPDIR '/tmp' is not the scenario's" \
        with_tmux_tmpdir /tmp stub_press_enter "${T0_SESSION}"
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX is set" with_tmux_set stub_type_exit "${T0_SESSION}"
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX_TMPDIR '/tmp' is not the scenario's" \
        with_tmux_tmpdir /tmp stub_type_exit "${T0_SESSION}"
    press_enter_exact "${step}"
    # stub_type_line's refusals (a harness addition), beside stub_press_enter's.
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX is set" with_tmux_set stub_type_line "${T0_SESSION}" "a line"
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX_TMPDIR '/tmp' is not the scenario's" \
        with_tmux_tmpdir /tmp stub_type_line "${T0_SESSION}" "a line"
    expect_fails_in_home "${step}" "${HOME}" "the line is empty or blank" stub_type_line "${T0_SESSION}" ""
    expect_fails_in_home "${step}" "${HOME}" "the line is empty or blank" stub_type_line "${T0_SESSION}" "   "
    expect_fails_in_home "${step}" "${HOME}" "the line holds a control character" stub_type_line "${T0_SESSION}" $'a\x1b[Aline'

    expect_fails_in_home "${step}" "${HOME}" "holds a character other than letters, digits and ._:@-" \
        ad_store_pending_no_launch "t0 bad'id"
    expect_fails_in_home "${step}" "${HOME}" "no row has instance id t0-no-such-row" \
        ad_store_pending_no_launch t0-no-such-row

    expect_fails_in_home "${step}" "${HOME}" "'0' is not a port" write_mcp_config 0
    file="${HOME}/.claude/slack-mcp.json"
    got="$(jq -r --arg n "${SCENARIO_MCP_SERVER_NAME}" '.mcpServers[$n] | "\(.type) \(.url)"' "${file}")" \
        || fail "${step}: ${file} is not JSON"
    [[ "${got}" == "http http://127.0.0.1:${SCENARIO_PORT}/mcp" ]] \
        || fail "${step}: ${file} names '${got}', not the scenario's port ${SCENARIO_PORT}"
}

# repoint_symlink's refusals by real path (a harness addition): each fails with its reason and leaves the link as it was;
# then the same link is re-pointed, so the refusals are not the setup's.
leg_repoint_refusals() {
    local step="repoint refusals" one two outside_link via to_tmp file link
    [[ -n "${OUTSIDE_HOME}" && -d "${OUTSIDE_HOME}" && -L "${SCENARIO_ROOT}/home-link-outside" ]] \
        || fail "${step}: the guard_refusals leg's scratch directory and its link under SCENARIO_ROOT are not there"
    one="$(make_workdir t0-repoint-one)"
    two="$(make_workdir t0-repoint-two)"
    link="${SCENARIO_ROOT}/work/t0-repoint-link"
    ln -s -- "${one}" "${link}"

    # A link under SCENARIO_ROOT as written, whose directory resolves outside
    # it (SCENARIO_ROOT/home-link-outside is a symlink to the scratch
    # directory under /tmp).
    outside_link="${OUTSIDE_HOME}/t0-repoint-link"
    ln -s -- "${one}" "${outside_link}"
    via="${SCENARIO_ROOT}/home-link-outside/t0-repoint-link"
    expect_fails_in_home "${step}" "${HOME}" "refused: the link's directory resolves to" repoint_symlink "${via}" "${two}"
    [[ "$(readlink -- "${outside_link}")" == "${one}" ]] || fail "${step}: a refused repoint_symlink changed ${outside_link}"
    [[ -z "$(find "${OUTSIDE_HOME}" -maxdepth 1 -name '.scenario-repoint.*' -print -quit)" ]] \
        || fail "${step}: a refused repoint_symlink left a new link in ${OUTSIDE_HOME}"

    # A target symlink under SCENARIO_ROOT that resolves to /tmp.
    to_tmp="${SCENARIO_ROOT}/work/t0-repoint-to-tmp"
    ln -s -- /tmp "${to_tmp}"
    expect_fails_in_home "${step}" "${HOME}" "refused: the target resolves to $(realpath -e -- /tmp)" repoint_symlink "${link}" "${to_tmp}"
    [[ "$(readlink -- "${link}")" == "${one}" ]] || fail "${step}: a refused repoint_symlink (target resolving to /tmp) changed ${link}"

    # A target that is a file.
    file="${SCENARIO_ROOT}/work/t0-repoint-file"
    : > "${file}"
    expect_fails_in_home "${step}" "${HOME}" "is not a directory" repoint_symlink "${link}" "${file}"
    [[ "$(readlink -- "${link}")" == "${one}" ]] || fail "${step}: a refused repoint_symlink (target a file) changed ${link}"
    [[ -z "$(find "${SCENARIO_ROOT}/work" -maxdepth 1 -name '.scenario-repoint.*' -print -quit)" ]] \
        || fail "${step}: a refused repoint_symlink left a new link in ${SCENARIO_ROOT}/work"

    # The positive control: the same link re-pointed.
    repoint_symlink "${link}" "${two}"
    [[ -L "${link}" && "$(realpath -e -- "${link}")" == "$(realpath -e -- "${two}")" ]] \
        || fail "${step}: repoint_symlink ${link} ${two} left it resolving to '$(realpath -e -- "${link}" 2> /dev/null)'"
}

# press_enter_exact <step>: `stub_press_enter` matches a session name exactly.
# A session whose name only starts with the target (as written, or with a
# window part) gets no Enter, and the call fails with tmux's answer; the full
# name, the full name with a window part and the pane id each deliver one.
press_enter_exact() {
    local step="$1: exact target" session="t0-press-exact-long" prefix="t0-press-exact" pane n target
    ! has_session "${prefix}" || fail "${step}: a session named ${prefix} already exists"
    "${SCENARIO_REAL_TMUX}" new-session -d -s "${session}" -x 200 -y 50 -- \
        bash -c 'n=0; while read -r _; do n=$((n + 1)); echo "pressed ${n}"; done; sleep 600' \
        || fail "${step}: could not make ${session}"
    pane="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${session}:" '#{pane_id}')" \
        || fail "${step}: no pane for ${session}"
    expect_fails_in_home "${step}" "${HOME}" "tmux send-keys exited" stub_press_enter "${prefix}"
    expect_fails_in_home "${step}" "${HOME}" "tmux send-keys exited" stub_press_enter "${prefix}:"
    sleep 0.5
    ! pane_shows "=${session}:" "pressed" || fail "${step}: a prefix of ${session} sent it an Enter"
    n=0
    for target in "${session}" "${session}:" "${pane}"; do
        n=$((n + 1))
        stub_press_enter "${target}"
        wait_until 5 "${step}: '${target}' sent ${session} no Enter" pane_shows "=${session}:" "pressed ${n}"
    done
    "${SCENARIO_REAL_TMUX}" kill-session -t "=${session}" || fail "${step}: could not end ${session}"
}

# with_tmux_set <command> [<arg>...]: run <command> with TMUX set (in the
# caller's subshell).
with_tmux_set() {
    export TMUX=/tmp/t0-other-tmux,1,0
    "$@"
}

# with_tmux_tmpdir <dir> <command> [<arg>...]: run <command> with TMUX_TMPDIR
# <dir> (in the caller's subshell).
with_tmux_tmpdir() {
    export TMUX_TMPDIR="$1"
    shift
    "$@"
}

leg_refire_hold() {
    local step="re-fire hold" times=() bin hook_log=""
    [[ ! -e "${SCENARIO_AD_ROOT}/config.toml" ]] \
        || fail "${step}: ${SCENARIO_AD_ROOT}/config.toml exists, so G may not be the default ${REFIRE_GRACE_S}s"
    REFIRE_AD_BEFORE="$(line_count "${SCENARIO_AD_SHIM_LOG}")"
    REFIRE_CSCB_BEFORE="$(cscb_ad_count "")"
    hold_row "${step}" "${REFIRE_ID}" refire-held
    REFIRE_SILENT_PID="${HELD_PID}"
    REFIRE_LS="${HELD_LS}"
    REFIRE_LAUNCH="${HELD_LAUNCH}"
    REFIRE_SETTINGS="${HELD_SETTINGS}"
    # The worker's hooks are exec form. Match write_stop_line's mapping:
    # versioned executables log under the same AD root's bin/, while older
    # hook binaries log beside themselves. Other roots/layouts fail closed.
    bin="$(jq -r '.hooks.SessionStart[0].hooks[0].command // empty' <<< "${REFIRE_SETTINGS}")"
    jq -e '.hooks.SessionStart[0].hooks[0].args | type == "array"' <<< "${REFIRE_SETTINGS}" > /dev/null \
        || fail "${step}: the worker's SessionStart hook is not exec form (no args)"
    if [[ "${bin}" =~ ^(.*/\.config/agent-director)/versions/[0-9a-f]{64}/agent-director$ ]]; then
        hook_log="${BASH_REMATCH[1]}/bin/agent-director-shim.log"
    elif [[ "${bin}" == */* ]]; then
        hook_log="${bin%/*}/agent-director-shim.log"
    fi
    [[ "${hook_log}" == "${SCENARIO_AD_SHIM_LOG}" ]] \
        || fail "${step}: the SessionStart hook names ${bin}, which does not map to the shim log ${SCENARIO_AD_SHIM_LOG}"

    # The silent worker stays alive without firing hooks for longer than a period.
    sleep "$(seconds_plus "${REFIRE_PERIOD_S}" 0.5)"
    stub_running "${REFIRE_SILENT_PID}" || fail "${step}: the silent worker is no longer running"
    trail_read times "${TRAIL_FIRED_FOR} or ${TRAIL_IGNORED_FOR}" --arg id "${REFIRE_ID}"
    (( ${#times[@]} == 0 )) || fail "${step}: the trail holds ${#times[@]} SessionStart record(s) for ${REFIRE_ID} before any reporting stub"
    expect_row_state "${step}" "${REFIRE_ID}" pending
}

leg_refire_at_once() {
    refire_dir at-once "${STUB_MODE_AT_ONCE}"
    refire_start at-once
    expect_reported_at_once at-once
}






leg_stop_status_failure() {
    local step="stop: the status read fails" dir pid times=()
    ad_capture status --instance-id "${NOROW_ID}"
    (( AD_RC != 0 )) || fail "${step}: a harness status read of ${NOROW_ID} succeeded: a row has that id"
    dir="$(make_workdir refire-no-row)"
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    refire_stub "${step}" t0-stop-no-row "${dir}" "${NOROW_ID}" "${REFIRE_SETTINGS}"
    pid="${STUB_PID}"
    wait_until 15 "${step}: no stop line names ${NOROW_ID}" has_stop_line "${NOROW_ID}"
    sleep "${REFIRE_QUIET_S}"
    expect_one_stop_line "${step}" "${NOROW_ID}" "${pid}"
    (( ${#STOP_WHY[@]} == 5 )) && [[ "${STOP_WHY[*]:0:4}" == "the status read exited" && "${STOP_WHY[4]}" =~ ^[1-9][0-9]*$ ]] \
        || fail "${step}: the stop line's reason is $(quoted "${STOP_WHY[@]}"), not 'the status read exited <n>'"
    # Its report-in fired SessionStart once; nothing after.
    trail_read times "${TRAIL_FIRED_FOR}" --arg id "${NOROW_ID}"
    (( ${#times[@]} == 1 )) || fail "${step}: ${#times[@]} SessionStart record(s) for ${NOROW_ID}, not the report-in's one"
    expect_none_after "${step}" "a SessionStart record for ${NOROW_ID}" "${STOP_T}" "${times[@]}"
    pid_alive "${pid}" || fail "${step}: the stub ended: it did not stop re-firing on its own"
}

# True when the store (no agent-director call) holds row <instance-id> in <state>.
store_state_is() {
    STORE_STATE_ROW="$(ad_store_peek "$1")" || exit 1
    [[ "$(jq -r '.state // empty' <<< "${STORE_STATE_ROW}")" == "$2" ]]
}

# Only the modern NOLS reporting stub routes its first registered hook
# through the existing shim. The real held worker's settings stay intact.
t0_nols_refire_settings() {
    jq -e --arg shim "${SCENARIO_AD_BIN}" '
        .hooks.SessionStart[0].hooks[0] as $hook |
        if $hook.type == "command" and
            ($hook.command | type == "string" and length > 0) and
            ($hook.args | type == "array" and length > 0 and all(.[]; type == "string"))
        then .hooks.SessionStart[0].hooks[0].command = $shim
        else error("NOLS SessionStart hook is not exec form") end
    ' <<< "$1" || fail 'no launch start: cannot route the copied hook through the scenario shim'
}

# A call from this exact stub is not a CSCB call or an arbitrary harness
# call. Permit only its row's status and the unchanged registered hook argv.
t0_nols_stub_call() {
    local step="$1" line="$2" status_words=(status --instance-id "${NOLS_ID}")
    read_call "${step}" "${line}"
    [[ -n "${NOLS_STUB_PID}" && "${CALL_PPID}" == "${NOLS_STUB_PID}" ]] || return 1
    same_words CALL_PARENT NOLS_STUB_ARGV || return 1
    same_words CALL_WORDS status_words || same_words CALL_WORDS NOLS_HOOK_WORDS
}

# Confirmation and tick projections share their first five columns. Check
# every candidate against the original shim line, never just one chosen call.
stop_no_launch_start_callers() {
    local step="$1" pid="$2" callers="$3" pos time parent verb role cli ended line
    while IFS=$'\t' read -r pos time parent verb role cli ended; do
        [[ "${parent}" == "${pid}" && "${verb}" == status && "${role}" == other ]] \
            || fail "${step}: a marking candidate is not the identified stub's status"
        line="$(sed -n "${pos}p" "${SCENARIO_AD_SHIM_LOG}")"
        t0_nols_stub_call "${step}" "${line}" || fail "${step}: a marking candidate has foreign stub argv"
    done <<< "${callers}"
}

# One valid tick corroborates the mark. To classify an absent tick, retain
# the same no-launch episode, prove every candidate CLI finished, then read
# again. A tick arriving on that final snapshot takes the present path.
stop_no_launch_start_evidence_ready() {
    local step="$1" edit_ms="$2" callers="$3" pass n row stamp
    for pass in 1 2; do
        T0_NOLS_TICKS="$(ad_pending_mark_ticks "${NOLS_ID}" "${edit_ms}")" || exit 1
        n="$(jq -s 'length' <<< "${T0_NOLS_TICKS}")" || exit 1
        (( n <= 1 )) || fail "${step}: duplicate recovery ticks"
        if (( n )); then
            jq -e --arg id "${NOLS_ID}" --argjson seed "${NOLS_SEED_ROW}" '
                .instance_id == $id and
                .prior_state == "pending" and .new_state == "missing" and .source == "ad_recovery" and
                (if .reconciliation_reason == "tmux_name_held" then
                    .tmux_session_name == $seed.tmux_session_name
                elif .reconciliation_reason == "tmux_absent" then
                    ((has("tmux_session_name") | not) or .tmux_session_name == $seed.tmux_session_name)
                else false end)
            ' <<< "${T0_NOLS_TICKS}" > /dev/null || fail "${step}: contradictory recovery tick"
            stamp="$(ad_mark_time_ms "$(jq -r '.ts' <<< "${T0_NOLS_TICKS}")")" || exit 1
            (( stamp >= edit_ms && stamp <= $(_scenario_now_ms) )) || fail "${step}: recovery tick outside the edit window"
            return 0
        fi
        (( pass == 1 )) || return 0
        row="$(ad_store_peek "${NOLS_ID}")" || exit 1
        jq -e --argjson seed "${NOLS_SEED_ROW}" '
            .state == "missing" and (.launch_started_at // null) == null and (.launch_token // null) == null and
            [.instance_id, .tmux_session_name, (.session_id // ""), .cwd, .labels] ==
            ($seed | [.instance_id, .tmux_session_name, (.session_id // ""), .cwd, .labels])
        ' <<< "${row}" > /dev/null || fail "${step}: the seeded no-launch episode changed"
        ad_mark_producers_finished "${callers}" || return 1
    done
}

# stop_no_launch_start_marked <step> <stub-pid> <edit-ms>: from 0.18.0 the
# stub's own status read checks the edited row; pending with no launch start
# is past its grace. The confirmed store mark is authority; a retained tick
# corroborates it. The stub stops silently with no SessionStart at/after the mark.
stop_no_launch_start_marked() {
    local step="$1" pid="$2" edit_ms="$3" mark_ms mark_t tick_t times=() n row cut observed_ms
    local callers proof STORE_STATE_ROW
    wait_until 10 "${step}: the store never held ${NOLS_ID} missing after the edit" store_state_is "${NOLS_ID}" missing
    observed_ms="$(_scenario_now_ms)"
    cut="$(ad_shim_mark)"
    [[ "${pid}" == "${NOLS_STUB_PID}" ]] || fail "${step}: a different reporting stub was supplied"
    jq -e --arg id "${NOLS_ID}" --argjson seed "${NOLS_SEED_ROW}" '
        .instance_id == $id and .state == "missing" and (.launch_started_at // null) == null and
        (.launch_token // null) == null and $seed.state == "pending" and
        [.instance_id, .tmux_session_name, (.session_id // ""), .cwd, .labels] ==
        ($seed | [.instance_id, .tmux_session_name, (.session_id // ""), .cwd, .labels])
    ' <<< "${STORE_STATE_ROW}" > /dev/null || fail "${step}: passive mark belongs to another no-launch episode"
    ad_capture_retry get --instance-id "${NOLS_ID}"
    (( AD_RC == 0 )) || fail "${step}: the verifier get failed"
    row="$(cat "${AD_OUT}")"
    jq -e --arg id "${NOLS_ID}" --argjson seed "${NOLS_SEED_ROW}" '
        .instance_id == $id and .state == "missing" and (.launch_started_at // null) == null and
        [.instance_id, .tmux_session_name, (.session_id // ""), .cwd, .labels] ==
        ($seed | [.instance_id, .tmux_session_name, (.session_id // ""), .cwd, .labels]) and
        .confirmations.state.status == "confirmed" and .confirmations.state.source == "tmux" and
        .confirmations.state.reason == null and (.confirmations.state | has("reason") and has("confirmed_at"))
    ' <<< "${row}" > /dev/null || fail "${step}: no confirmed tmux missing mark of the seeded row"
    mark_ms="$(ad_mark_time_ms "$(jq -r '.confirmations.state.confirmed_at' <<< "${row}")")" || exit 1
    (( mark_ms >= edit_ms && mark_ms <= observed_ms )) || fail "${step}: confirmed mark outside the edit window"
    printf -v mark_t '%d.%03d' "$(( mark_ms / 1000 ))" "$(( mark_ms % 1000 ))"
    callers="$(ad_confirmed_mark_callers "${row}" pending "${NOLS_MARK_FROM}" "${cut}")" \
        || fail "${step}: no unambiguous caller could have made the confirmed mark"
    stop_no_launch_start_callers "${step}" "${pid}" "${callers}"
    sleep "${REFIRE_QUIET_S}"
    stop_no_launch_start_evidence_ready "${step}" "${edit_ms}" "${callers}" \
        || fail "${step}: recovery tick unavailable while a possible producer is still running"
    if [[ -n "${T0_NOLS_TICKS}" ]]; then
        proof="$(ad_mark_caller "${T0_NOLS_TICKS}" "${NOLS_MARK_FROM}" - "${cut}")" \
            || fail "${step}: no caller could have made the corroborating tick"
        stop_no_launch_start_callers "${step}" "${pid}" "${proof}"
        tick_t="$(date -u -d "$(jq -r '.ts' <<< "${T0_NOLS_TICKS}")" +%s.%3N)" || exit 1
    fi
    ! has_stop_line "${NOLS_ID}" || fail "${step}: a stop line names ${NOLS_ID}; the stub read the row as pending, not missing"
    trail_read times "${TRAIL_IGNORED_FROM}" --argjson p "${pid}"
    n="${#times[@]}"
    (( n >= 2 )) || fail "${step}: ${n} SessionStart record(s) from the stub, not its report-in and a re-fire"
    expect_none_after "${step}" "a SessionStart record from the stub ${pid}" "${mark_t}" "${times[@]}"
    if [[ -n "${T0_NOLS_TICKS}" ]]; then
        expect_none_after "${step}" "a SessionStart record from the stub ${pid}" "${tick_t}" "${times[@]}"
    fi
    trail_read times "${TRAIL_FIRED_FOR}" --arg id "${NOLS_ID}"
    (( ${#times[@]} == n )) || fail "${step}: ${#times[@]} SessionStart record(s) for ${NOLS_ID}, not the stub's ${n}"
    pid_alive "${pid}" || fail "${step}: the stub ended: it did not stop re-firing on its own"
    echo "${TEST_NAME}: ${step}: marked missing at ${mark_t} by a read's check; the stub stopped silently"
}

leg_stop_no_launch_start() {
    local step="stop: no launch start" dir pid times=() n edit_ms settings
    hold_row "${step}" "${NOLS_ID}" refire-nols-held
    settings="${HELD_SETTINGS}"
    if ad_release_at_least 0.18.0; then
        NOLS_SEED_ROW="$(ad_store_peek "${NOLS_ID}")" || exit 1
        settings="$(t0_nols_refire_settings "${HELD_SETTINGS}")" || exit 1
        mapfile -d '' -t NOLS_HOOK_WORDS < <(jq -j '.hooks.SessionStart[0].hooks[0].args[] | . + "\u0000"' <<< "${settings}")
        NOLS_MARK_FROM="$(ad_shim_mark)"
    fi
    dir="$(make_workdir refire-nols)"
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    refire_stub "${step}" t0-stop-nols "${dir}" "${NOLS_ID}" "${settings}"
    pid="${STUB_PID}"
    if ad_release_at_least 0.18.0; then
        NOLS_STUB_PID="${pid}"
        mapfile -d '' -t NOLS_STUB_ARGV < "/proc/${pid}/cmdline"
    fi
    # It re-fires while the row reads pending with its launch start.
    wait_until 15 "${step}: the stub never re-fired for ${NOLS_ID}" records_from_at_least "${pid}" 2
    ! has_stop_line "${NOLS_ID}" || fail "${step}: a stop line names ${NOLS_ID} before the edit"
    edit_ms="$(date +%s%3N)"
    ad_store_pending_no_launch "${NOLS_ID}"
    if ad_release_at_least 0.18.0; then
        stop_no_launch_start_marked "${step}" "${pid}" "${edit_ms}"
        return 0
    fi
    wait_until 10 "${step}: no stop line names ${NOLS_ID} after the edit" has_stop_line "${NOLS_ID}"
    sleep "${REFIRE_QUIET_S}"
    expect_one_stop_line "${step}" "${NOLS_ID}" "${pid}"
    [[ "${STOP_WHY[*]}" == "the row reads pending with no launch start" ]] \
        || fail "${step}: the stop line's reason is $(quoted "${STOP_WHY[@]}"), not 'the row reads pending with no launch start'"
    trail_read times "${TRAIL_IGNORED_FROM}" --argjson p "${pid}"
    n="${#times[@]}"
    (( n >= 2 )) || fail "${step}: ${n} SessionStart record(s) from the stub, not its report-in and a re-fire"
    expect_none_after "${step}" "a SessionStart record from the stub ${pid}" "${STOP_T}" "${times[@]}"
    trail_read times "${TRAIL_FIRED_FOR}" --arg id "${NOLS_ID}"
    (( ${#times[@]} == n )) || fail "${step}: ${#times[@]} SessionStart record(s) for ${NOLS_ID}, not the stub's ${n}"
    pid_alive "${pid}" || fail "${step}: the stub ended: it did not stop re-firing on its own"
}

leg_refire_grace() {
    local step="re-fire until G" path pid times=() fired=() n first last g_end gap
    local -A settled=()
    g_end="$(seconds_plus "${REFIRE_LS}" "${REFIRE_GRACE_S}")"
    sleep_until "$(seconds_plus "${g_end}" "${REFIRE_SETTLE_S}")"
    for path in "${REFIRE_PATHS[@]}"; do
        settled["${path}"]="$(records_from "${REFIRE_PID[${path}]}")"
    done
    sleep "${REFIRE_QUIET_S}"

    for path in "${REFIRE_PATHS[@]}"; do
        pid="${REFIRE_PID[${path}]}"
        trail_read times "${TRAIL_IGNORED_FROM}" --argjson p "${pid}"
        n="${#times[@]}"
        (( n >= 3 )) || fail "${step}: ${path}: ${n} SessionStart record(s) from the stub ${pid}"
        first="${times[0]}"
        last="${times[n - 1]}"
        # Its first record at its report-in: after its start (or Enter), soon.
        ! time_before "${first}" "$(seconds_plus "${REFIRE_FROM[${path}]}" -0.01)" \
            && time_before "${first}" "$(seconds_plus "${REFIRE_FROM[${path}]}" "${REFIRE_FIRST_S}")" \
            || fail "${step}: ${path}: its first record at ${first} is not within ${REFIRE_FIRST_S}s after ${REFIRE_FROM[${path}]}"
        # Then one about every REFIRE_PERIOD_S, up to G and not after.
        gap="$(refire_gap_out "${times[@]}")"
        [[ -z "${gap}" ]] || fail "${step}: ${path}: two records ${gap} apart, not about ${REFIRE_PERIOD_S}s"
        ! time_before "${last}" "$(seconds_plus "${g_end}" "-${REFIRE_GAP_MAX_S}")" \
            || fail "${step}: ${path}: its last record at ${last} is more than ${REFIRE_GAP_MAX_S}s before G (${g_end})"
        expect_none_after "${step}" "${path}: a record" "$(seconds_plus "${g_end}" "${REFIRE_HOOK_S}")" "${times[@]}"
        [[ "${n}" == "${settled[${path}]}" ]] \
            || fail "${step}: ${path}: ${settled[${path}]} record(s) ${REFIRE_SETTLE_S}s after G, ${n} ${REFIRE_QUIET_S}s later"
        # Every one ignored as pid_mismatch against the silent worker's pane.
        trail_read times "${TRAIL_NOT_MISMATCH}" --argjson p "${pid}" --argjson pane "${REFIRE_SILENT_PID}"
        (( ${#times[@]} == 0 )) \
            || fail "${step}: ${path}: ${#times[@]} record(s) not pid_mismatch against the worker ${REFIRE_SILENT_PID}"
        pid_alive "${pid}" || fail "${step}: ${path}: the stub ${pid} ended before G"
        echo "${TEST_NAME}: ${step}: ${path}: ${n} records from ${first} to ${last} (G ends ${g_end})"
    done

    # The silent worker fired nothing: every SessionStart for the row was a
    # reporting stub's, ignored; and the row still reads pending, its launch
    # start unchanged, with no stop line for it.
    trail_read times "${TRAIL_IGNORED_FROM}" --argjson p "${REFIRE_SILENT_PID}"
    (( ${#times[@]} == 0 )) || fail "${step}: the silent worker ${REFIRE_SILENT_PID} fired SessionStart"
    trail_read fired "${TRAIL_FIRED_FOR}" --arg id "${REFIRE_ID}"
    trail_read times "${TRAIL_IGNORED_FOR}" --arg id "${REFIRE_ID}"
    (( ${#fired[@]} == ${#times[@]} )) \
        || fail "${step}: ${#fired[@]} SessionStart fired for ${REFIRE_ID}, but ${#times[@]} ignored: one was applied"
    ad_capture_retry status --instance-id "${REFIRE_ID}"
    [[ "$(jq -r '.state // empty' "${AD_OUT}")" == pending && "$(jq -r '.launch_started_at // empty' "${AD_OUT}")" == "${REFIRE_LAUNCH}" ]] \
        || fail "${step}: ${REFIRE_ID} reads $(tr '\n' ' ' < "${AD_OUT}"), not pending with launch start ${REFIRE_LAUNCH}"
    [[ -z "$(stop_lines_for "${REFIRE_ID}")" ]] || fail "${step}: a stop line names ${REFIRE_ID}: the stop past G wrote one"
    pid_alive "${REFIRE_SILENT_PID}" || fail "${step}: the silent worker ${REFIRE_SILENT_PID} ended"

    for path in "${REFIRE_PATHS[@]/#/t0-refire-}" t0-stop-no-row t0-stop-nols; do
        "${SCENARIO_REAL_TMUX}" kill-session -t "=${path}" || fail "${step}: could not kill ${path}"
    done
}

leg_stub_lines_not_cscb() {
    local step="stub lines not CSCB's" dir="${SCENARIO_ROOT}/window-stubs" ad_after line n stops=0 mine=() got expected_stops=2
    ad_after="$(line_count "${SCENARIO_AD_SHIM_LOG}")"
    window_copy "${dir}" 1 0 "$(( REFIRE_AD_BEFORE + 1 ))" "${ad_after}"
    # Before 0.18.0 both stop legs write a stop line. From 0.18.0 the
    # no-launch-start leg stops silently after its status marks the row
    # missing; only the status-failure leg writes one. Its reporting stub's
    # status/hook calls use the existing shim, with that exact stub's parent.
    if ad_release_at_least 0.18.0; then expected_stops=1; fi
    mapfile -d '' -t mine < "/proc/self/cmdline"
    while IFS= read -r line; do
        _scenario_split_line "${line}" || fail "${step}: a shim log line is not in its format: ${line}"
        case "${_L_KIND}" in
            stop) stops=$(( stops + 1 )) ;;
            call)
                read_call "${step}" "${line}"
                if ! same_words CALL_PARENT mine; then
                    ad_release_at_least 0.18.0 && t0_nols_stub_call "${step}" "${line}" \
                        || fail "${step}: a call line whose parent/argv is neither the scenario's shell nor the identified NOLS stub: ${line:0:200}…"
                fi
                ;;
            *) fail "${step}: a shim log line of kind '${_L_KIND}': ${line}" ;;
        esac
    done < "${dir}/agent-director-shim.log"
    (( stops == expected_stops )) || fail "${step}: ${stops} stop line(s) since the hold, not ${expected_stops} for the installed AD's stop legs"
    # No count helper counts a stub's line.
    n="$(on_files "${dir}" cscb_ad_count "")" || fail "${step}: cscb_ad_count failed on the window"
    [[ "${n}" == 0 ]] || fail "${step}: cscb_ad_count counts ${n} line(s) of the window"
    got="$(on_files "${dir}" cscb_ad_calls "")" || fail "${step}: cscb_ad_calls failed on the window"
    [[ -z "${got}" ]] || fail "${step}: cscb_ad_calls prints a line of the window: ${got}"
    [[ "$(cscb_ad_count "")" == "${REFIRE_CSCB_BEFORE}" ]] \
        || fail "${step}: cscb_ad_count changed from ${REFIRE_CSCB_BEFORE} to $(cscb_ad_count "") with no CSCB process running"
    # The closing assertions pass over the whole record, stop lines included.
    window_copy "${dir}-all" 1 "$(line_count "${SCENARIO_TMUX_SHIM_LOG}")" 1 "${ad_after}"
    expect_on_files "${step}" "${dir}-all" pass assert_no_server_tmux
    expect_on_files "${step}" "${dir}-all" pass assert_no_cscb_include_finished
    expect_on_files "${step}" "${dir}-all" pass assert_no_cscb_delete
}

leg_harness_include_finished() {
    local step="harness include-finished" before i mine=() lines=()
    before="$(call_count)"
    # The row is live, so agent-director-admin refuses each kill and sends none.
    ad_admin kill-finished --instance-id "${T0_ROW_ID}" > /dev/null 2>&1 || true
    : "$(ad_admin kill-finished --instance-id "${T0_ROW_ID}" 2>&1)"
    ad_admin kill-finished --instance-id "${T0_ROW_ID}" 2>&1 | cat > /dev/null || true
    mapfile -t lines < <(awk -F'\t' '$1 == "call"' "${SCENARIO_AD_SHIM_LOG}" | tail -n "+$(( before + 1 ))")
    (( ${#lines[@]} == 3 )) || fail "${step}: the three calls added ${#lines[@]} call line(s)"
    mapfile -d '' -t mine < "/proc/$$/cmdline"
    for i in 0 1 2; do
        read_call "${step}" "${lines[i]}"
        [[ "${CALL_WORDS[0]:-}" == kill-finished ]] \
            || fail "${step}: call $(( i + 1 ))'s words are $(quoted "${CALL_WORDS[@]}")"
        same_words CALL_PARENT mine \
            || fail "${step}: call $(( i + 1 ))'s parent $(quoted "${CALL_PARENT[@]}") does not have the shell's command line"
        if (( i == 0 )); then
            [[ "${CALL_PPID}" == "$$" ]] || fail "${step}: the plain call's parent is ${CALL_PPID}, not the shell $$"
        else
            [[ "${CALL_PPID}" != "$$" ]] || fail "${step}: call $(( i + 1 )) (a subshell's) has the shell $$ itself as its parent"
        fi
    done
    ( assert_no_cscb_include_finished ) > "${SCENARIO_ROOT}/harness-include-finished.out" 2>&1 || {
        sed 's/^/  | /' "${SCENARIO_ROOT}/harness-include-finished.out" >&2
        fail "${step}: assert_no_cscb_include_finished failed with the harness's calls in the log"
    }
}

leg_synthetic_server_tmux() {
    local step="synthetic assert_no_server_tmux" dir a="assert_no_server_tmux"
    dir="$(syn_case server-tmux-clean)"
    expect_on_files "${step}: clean" "${dir}" pass "${a}"

    dir="$(syn_case server-tmux-violation)"
    syn_line "${dir}/tmux-shim.log" call 1500.000000 7000002 "${SYN_SERVER}" "${SYN_SERVER_CMD}" list-sessions
    expect_on_files "${step}: a bot server's tmux call" "${dir}" fail "${a}" \
        "1 tmux-shim.log line(s) have a bot server the scenario started as their parent (line 2)"

    # The server's PID, given to another process after the server was gone.
    dir="$(syn_case server-tmux-reused-pid)"
    syn_line "${dir}/tmux-shim.log" call 3000.000000 7000002 "${SYN_SERVER}" "${SYN_SERVER_CMD}" list-sessions
    expect_on_files "${step}: the server's PID reused after it was gone" "${dir}" pass "${a}"

    dir="$(syn_case server-tmux-empty)"
    : > "${dir}/tmux-shim.log"
    expect_on_files "${step}: an empty tmux log" "${dir}" fail "${a}" "positive control"

    # Only a harness spawn's tmux call: its agent-director's parent is no CSCB process.
    dir="$(syn_case server-tmux-harness-only)"
    : > "${dir}/tmux-shim.log"
    syn_line "${dir}/agent-director-shim.log" call 1300.000000 6000010 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" \
        spawn --instance-id t0-h
    syn_line "${dir}/tmux-shim.log" call 1300.100000 7000003 6000010 "${SYN_AD_CMD}" new-session -d -s t0-h
    expect_on_files "${step}: only the harness's agent-director" "${dir}" fail "${a}" "positive control"

    # The CSCB-run agent-director's PID, but the parent is not agent-director.
    dir="$(syn_case server-tmux-parent-not-ad)"
    : > "${dir}/tmux-shim.log"
    syn_line "${dir}/tmux-shim.log" call 1002.100000 7000001 6000002 'bash -c x' new-session -d -s slack_bot_alpha
    expect_on_files "${step}: a parent whose argv[0] is not agent-director" "${dir}" fail "${a}" "positive control"

    # A parent field that does not parse never counts, and (in this subshell)
    # still ends in the assertion's own FAIL line.
    dir="$(syn_case server-tmux-parent-unparsed)"
    : > "${dir}/tmux-shim.log"
    syn_line "${dir}/tmux-shim.log" call 1002.100000 7000001 6000002 "'unterminated" new-session -d -s slack_bot_alpha
    expect_on_files "${step}: a parent field that does not parse" "${dir}" fail "${a}" "positive control"

    # The parent PID's latest call at or before the tmux line was the
    # harness's (the PID reused), and a tmux line before any call of its PID.
    dir="$(syn_case server-tmux-latest-call)"
    : > "${dir}/tmux-shim.log"
    syn_line "${dir}/agent-director-shim.log" call 1003.000000 6000020 "${SYN_SERVER}" "${SYN_SERVER_CMD}" list
    syn_line "${dir}/agent-director-shim.log" call 1004.000000 6000020 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" list
    syn_line "${dir}/tmux-shim.log" call 1004.500000 7000004 6000020 "${SYN_AD_CMD}" list-sessions
    syn_line "${dir}/tmux-shim.log" call 1001.500000 7000005 6000002 "${SYN_AD_CMD}" list-sessions
    expect_on_files "${step}: the latest call of the parent PID was the harness's" "${dir}" fail "${a}" "positive control"

    # The agent-director call's parent PID is the server's, outside its window.
    dir="$(syn_case server-tmux-outside-window)"
    : > "${dir}/tmux-shim.log"
    syn_line "${dir}/agent-director-shim.log" call 3000.000000 6000030 "${SYN_SERVER}" "${SYN_SERVER_CMD}" list
    syn_line "${dir}/tmux-shim.log" call 3000.100000 7000006 6000030 "${SYN_AD_CMD}" list-sessions
    expect_on_files "${step}: a call by the server's PID outside its window" "${dir}" fail "${a}" "positive control"

    dir="$(syn_case server-tmux-format)"
    printf 'call\t1500.000000\t7000007\t6000002\tbash\n' >> "${dir}/tmux-shim.log"
    expect_on_files "${step}: a five-field line" "${dir}" fail "${a}" "tmux-shim.log line 2 is not in the shims' line format"
}

leg_synthetic_include_finished() {
    local step="synthetic assert_no_cscb_include_finished" dir got a="assert_no_cscb_include_finished"
    local why="run a finished-row kill (kill-finished, or kill with --include-finished) from a parent other than the scenario's own shell or a subshell of it"
    dir="$(syn_case finished-clean)"
    expect_on_files "${step}: clean" "${dir}" pass "${a}"

    dir="$(syn_case finished-server)"
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000040 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        kill --instance-id cscb_alpha --include-finished
    expect_on_files "${step}: from the bot server" "${dir}" fail "${a}" "1 agent-director-shim.log line(s) ${why} (line 3)"

    # agent-director-admin's kill-finished, which the same shim logs.
    dir="$(syn_case finished-admin-server)"
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000047 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        kill-finished --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 1500.100000 6000048 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        --home /h kill-finished --instance-id cscb_alpha
    expect_on_files "${step}: kill-finished from the bot server, and after a global flag" "${dir}" fail "${a}" \
        "2 agent-director-shim.log line(s) ${why} (line 3, 4)"

    dir="$(syn_case finished-run)"
    syn_line "${dir}/agent-director-shim.log" call 1150.000000 6000041 "${SYN_RUN}" "${SYN_RUN_CMD}" \
        kill --instance-id cscb_alpha --include-finished
    expect_on_files "${step}: from a CSCB CLI run" "${dir}" fail "${a}" "1 agent-director-shim.log line(s) ${why} (line 3)"

    dir="$(syn_case finished-wrapper)"
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000042 "${SYN_OTHER}" 'timeout 10 agent-director' \
        kill --instance-id cscb_alpha --include-finished
    expect_on_files "${step}: from a wrapper process" "${dir}" fail "${a}" "1 agent-director-shim.log line(s) ${why} (line 3)"

    # The shell's command line, but a PID a CSCB process held at that time.
    dir="$(syn_case finished-shell-text-cscb-pid)"
    syn_line "${dir}/agent-director-shim.log" call 1150.000000 6000043 "${SYN_RUN}" "${SCENARIO_SHELL_CMDLINE}" \
        kill --instance-id cscb_alpha --include-finished
    expect_on_files "${step}: the shell's command line on a CSCB process's PID" "${dir}" fail "${a}" \
        "1 agent-director-shim.log line(s) ${why} (line 3)"

    # The flag's other spellings, and a verb after a global flag.
    dir="$(syn_case finished-spellings)"
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000044 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        kill -include-finished --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 1500.100000 6000045 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        kill --instance-id cscb_alpha --include-finished=true
    syn_line "${dir}/agent-director-shim.log" call 1500.200000 6000046 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        --home /h kill --instance-id cscb_alpha --include-finished
    expect_on_files "${step}: -include-finished, =true and --home before the verb" "${dir}" fail "${a}" \
        "3 agent-director-shim.log line(s) ${why} (line 3, 4, 5)"

    # Not violations: the harness from its shell, a kill without the flag, the
    # flag on another verb, the server's PID outside its window from the
    # shell's text, and a stop line.
    dir="$(syn_case finished-allowed)"
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000050 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" \
        kill --instance-id cscb_alpha --include-finished
    syn_line "${dir}/agent-director-shim.log" call 1500.050000 6000055 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" \
        kill-finished --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 1500.100000 6000051 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        kill --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 1500.200000 6000052 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        get --instance-id cscb_alpha --include-finished
    syn_line "${dir}/agent-director-shim.log" call 3000.000000 6000053 "${SYN_SERVER}" "${SCENARIO_SHELL_CMDLINE}" \
        kill --instance-id cscb_alpha --include-finished
    syn_line "${dir}/agent-director-shim.log" stop 1500.300000 6000054 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        stub-claude kill --include-finished
    expect_on_files "${step}: the harness, no flag, another verb, a reused PID, a stop line" "${dir}" pass "${a}"

    # No call has a bot server as its parent: the harness's, a CLI run's, and
    # the server's PID outside its window.
    dir="$(syn_case finished-no-control)"
    : > "${dir}/agent-director-shim.log"
    syn_line "${dir}/agent-director-shim.log" call 1150.000000 6000060 "${SYN_RUN}" "${SYN_RUN_CMD}" version
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000061 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" version
    syn_line "${dir}/agent-director-shim.log" call 3000.000000 6000062 "${SYN_SERVER}" "${SYN_SERVER_CMD}" version
    syn_line "${dir}/agent-director-shim.log" stop 1500.000000 6000063 "${SYN_SERVER}" "${SYN_SERVER_CMD}" stub-claude reason
    expect_on_files "${step}: no call of a bot server" "${dir}" fail "${a}" "positive control"

    dir="$(syn_case finished-format)"
    printf 'call\t1500.000000\t6000064\t%s\t%s\t%s\n' "${SYN_SERVER}" "${SYN_SERVER_CMD}" "kill 'unterminated" \
        >> "${dir}/agent-director-shim.log"
    expect_on_files "${step}: words that do not decode" "${dir}" fail "${a}" \
        "agent-director-shim.log line 3 is not in the shims' line format"
    # The same in a command substitution, as a count helper is called: its
    # FAIL line still comes out.
    got="$(on_files "${dir}" cscb_ad_count kill 2>&1)" && fail "${step}: cscb_ad_count passed words that do not decode"
    [[ "${got}" == *"FAIL: ${TEST_NAME}: cscb_ad_count: "*"agent-director-shim.log line 3 is not in the shims' line format"* ]] \
        || fail "${step}: cscb_ad_count in a command substitution failed without its FAIL line: ${got}"
}

leg_synthetic_delete() {
    local step="synthetic assert_no_cscb_delete" dir a="assert_no_cscb_delete"
    local why="run delete from a parent other than the scenario's own shell or a subshell of it"
    dir="$(syn_case delete-clean)"
    expect_on_files "${step}: clean" "${dir}" pass "${a}"

    dir="$(syn_case delete-server)"
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000070 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        delete --instance-id cscb_alpha
    expect_on_files "${step}: from the bot server" "${dir}" fail "${a}" "1 agent-director-shim.log line(s) ${why} (line 3)"

    dir="$(syn_case delete-run-and-global-flag)"
    syn_line "${dir}/agent-director-shim.log" call 1150.000000 6000071 "${SYN_RUN}" "${SYN_RUN_CMD}" \
        delete --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000072 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        --store-path=/s delete --instance-id cscb_alpha
    expect_on_files "${step}: from a CLI run, and after --store-path=" "${dir}" fail "${a}" \
        "2 agent-director-shim.log line(s) ${why} (line 3, 4)"

    # Parents the record does not hold: the bot server's command line outside
    # its window (as a server refused before it wrote server.pid would be),
    # and a wrapper process.
    dir="$(syn_case delete-unrecorded)"
    syn_line "${dir}/agent-director-shim.log" call 3000.000000 6000073 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        delete --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000074 "${SYN_OTHER}" 'timeout 10 agent-director' \
        delete --instance-id cscb_alpha
    expect_on_files "${step}: from the server's command line outside its window, and from a wrapper" "${dir}" fail "${a}" \
        "2 agent-director-shim.log line(s) ${why} (line 3, 4)"

    # The shell's command line, but a PID a CSCB process held at that time.
    dir="$(syn_case delete-shell-text-cscb-pid)"
    syn_line "${dir}/agent-director-shim.log" call 1150.000000 6000075 "${SYN_RUN}" "${SCENARIO_SHELL_CMDLINE}" \
        delete --instance-id cscb_alpha
    expect_on_files "${step}: the shell's command line on a CSCB process's PID" "${dir}" fail "${a}" \
        "1 agent-director-shim.log line(s) ${why} (line 3)"

    # Not violations: the harness from its shell, on its own PID and on the
    # server's PID outside the server's window, and a stop line.
    dir="$(syn_case delete-allowed)"
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000076 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" \
        delete --instance-id t0-h
    syn_line "${dir}/agent-director-shim.log" call 3000.000000 6000077 "${SYN_SERVER}" "${SCENARIO_SHELL_CMDLINE}" \
        delete --instance-id t0-h
    syn_line "${dir}/agent-director-shim.log" stop 1500.100000 6000078 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        stub-claude delete
    expect_on_files "${step}: the harness from its shell (its own PID, a reused PID), a stop line" "${dir}" pass "${a}"

    dir="$(syn_case delete-format)"
    printf 'call\t1500.000000\tx\t%s\t%s\tdelete\n' "${SYN_SERVER}" "${SYN_SERVER_CMD}" >> "${dir}/agent-director-shim.log"
    expect_on_files "${step}: a PID that is not a number" "${dir}" fail "${a}" \
        "agent-director-shim.log line 3 is not in the shims' line format"
}

leg_count_helpers() {
    local step="count helpers" dir got want=()
    dir="$(syn_case counts)"
    # Base: the server's version (line 1) and spawn (line 2). Then a CLI run's
    # list (3), the harness's spawn (4), a stop line (5), the server's spawn
    # after a global flag (6), the server's PID outside its window (7).
    syn_line "${dir}/agent-director-shim.log" call 1150.000000 6000080 "${SYN_RUN}" "${SYN_RUN_CMD}" list
    syn_line "${dir}/agent-director-shim.log" call 1500.000000 6000081 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" \
        spawn --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" stop 1500.100000 6000082 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        stub-claude spawn --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 1500.200000 6000083 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        --home /h spawn --tmux-session-name s --instance-id cscb_alpha
    syn_line "${dir}/agent-director-shim.log" call 3000.000000 6000084 "${SYN_SERVER}" "${SYN_SERVER_CMD}" \
        spawn --instance-id cscb_alpha
    expect_count_on "${step}" "${dir}" 4 ""
    expect_count_on "${step}" "${dir}" 2 spawn
    expect_count_on "${step}" "${dir}" 2 spawn cscb_alpha
    expect_count_on "${step}" "${dir}" 2 spawn --instance-id cscb_alpha
    expect_count_on "${step}" "${dir}" 0 spawn cscb_alpha --instance-id
    expect_count_on "${step}" "${dir}" 1 list
    expect_count_on "${step}" "${dir}" 1 version
    expect_count_on "${step}" "${dir}" 0 --home
    expect_count_on "${step}" "${dir}" 0 delete
    got="$(on_files "${dir}" cscb_ad_calls spawn)" || fail "${step}: cscb_ad_calls spawn failed"
    want=("$(sed -n 2p "${dir}/agent-director-shim.log")" "$(sed -n 6p "${dir}/agent-director-shim.log")")
    [[ "${got}" == "$(printf '%s\n' "${want[@]}")" ]] \
        || fail "${step}: cscb_ad_calls spawn printed '${got}', not lines 2 and 6"
}

# expect_count_on <step> <dir> <want> <verb> [<fragment>...]: cscb_ad_count on
# <dir>'s files prints <want>.
expect_count_on() {
    local step="$1" dir="$2" expected="$3" count
    shift 3
    count="$(on_files "${dir}" cscb_ad_count "$@")" || fail "${step}: cscb_ad_count $* failed"
    [[ "${count}" == "${expected}" ]] || fail "${step}: cscb_ad_count $(quoted "$@") printed ${count}, not ${expected}"
}

leg_synthetic_readers() {
    local step="synthetic readers" dir t
    # tmux_shim_targets. Base: line 1, a new-session (no acting command).
    # Then, each naming session t0-syn ($3, window @1, pane %1) or not:
    dir="$(syn_case readers-tmux)"
    t="${dir}/tmux-shim.log"
    syn_tmux "${t}" send-keys -t =t0-syn: Enter                  # 2  =name:
    syn_tmux "${t}" capture-pane -p -t t0-syn:0.0                # 3  name:0.0
    syn_tmux "${t}" send-keys -t t0-s Enter                      # 4  an unambiguous prefix
    # shellcheck disable=SC2016 # literal tmux session ids
    syn_tmux "${t}" kill-session -t '$3'                         # 5  $N
    syn_tmux "${t}" pipe-pane -t %1 cat                          # 6  %N
    syn_tmux "${t}" send-keys -t %12 Enter                       # 7  not %1
    syn_tmux "${t}" respawn-pane -k -t @1.0                      # 8  @N.0
    syn_tmux "${t}" kill-window -t @12                           # 9  not @1
    syn_tmux "${t}" send -t t0-syn Enter                         # 10 the alias
    syn_tmux "${t}" send-k -t t0-syn Enter                       # 11 a command prefix
    syn_tmux "${t}" send-keys -tt0-syn Enter                     # 12 -tVALUE
    syn_tmux "${t}" display-message -p -t t0-syn '#{pane_pid}'   # 13 reads no pane text
    syn_tmux "${t}" has-session -t =t0-syn                       # 14 neither
    syn_tmux "${t}" list-sessions ';' send-keys -t t0-syn Enter  # 15 chained (`\;`)
    syn_tmux "${t}" send-keys -t t0-other Enter                  # 16 another session
    syn_tmux "${t}" send-keys -t t0-syn-long Enter               # 17 a longer name
    syn_tmux "${t}" send-keys -c /dev/pts/1 -t t0-syn Enter      # 18 an option's argument first
    syn_tmux "${t}" -S /tmp/t0-sock send-keys -t t0-syn:@1 Enter # 19 after a global option; session:@N
    # shellcheck disable=SC2016 # a literal tmux session id
    syn_tmux "${t}" kill-session -t '$30'                        # 20 not $3
    syn_tmux "${t}" send-keys -l -N 2 -t @1 x                    # 21 @N, after flags with and without an argument
    expect_reader "${step}: by name" "${dir}" "1,4,5" \
        "$(target_row 2 send-keys =t0-syn:)|$(target_row 3 capture-pane t0-syn:0.0)|$(target_row 4 send-keys t0-s)|$(target_row 10 send-keys t0-syn)|$(target_row 11 send-keys t0-syn)|$(target_row 12 send-keys t0-syn)|$(target_row 15 send-keys t0-syn)|$(target_row 18 send-keys t0-syn)|$(target_row 19 send-keys t0-syn:@1)" \
        tmux_shim_targets t0-syn
    # shellcheck disable=SC2016 # literal tmux session ids
    expect_reader "${step}: by session id" "${dir}" "1,4,5" "$(target_row 5 kill-session '$3')" tmux_shim_targets '$3'
    expect_reader "${step}: by pane id" "${dir}" "1,4,5" "$(target_row 6 pipe-pane %1)" tmux_shim_targets %1
    expect_reader "${step}: by window id" "${dir}" "1,4,5" \
        "$(target_row 8 respawn-pane @1.0)|$(target_row 19 send-keys t0-syn:@1)|$(target_row 21 send-keys @1)" tmux_shim_targets @1
    expect_reader "${step}: another session" "${dir}" "1,4,5" "$(target_row 16 send-keys t0-other)" tmux_shim_targets t0-other
    expect_reader "${step}: between marks" "${dir}" "1,4,5" "$(target_row 3 capture-pane t0-syn:0.0)|$(target_row 4 send-keys t0-s)" \
        tmux_shim_targets t0-syn 2 9
    # The whole row: position, time, ppid, command, -t value, the raw words.
    expect_reader "${step}: a whole row" "${dir}" "1-6" \
        "$(printf '%s %s %s %s %s ' 12 1012.000000 6000002 send-keys t0-syn)$(sed -n 12p "${t}" | cut -f6)" \
        tmux_shim_targets t0-syn 11 12

    # ad_cscb_calls and ad_cscb_verb_between. Base: the server's version (1)
    # and spawn of cscb_alpha (2). Then:
    dir="$(syn_case readers-ad)"
    t="${dir}/agent-director-shim.log"
    syn_line "${t}" call 1003.000000 6000090 "${SYN_SERVER}" "${SYN_SERVER_CMD}" resume --instance-id=cscb_dev        # 3
    syn_line "${t}" call 1004.000000 6000091 "${SYN_SERVER}" "${SYN_SERVER_CMD}" status --instance-id cscb_dev        # 4
    syn_line "${t}" call 1005.000000 6000092 "${SYN_SERVER}" "${SYN_SERVER_CMD}" status --instance-id cscb_dev_x      # 5
    syn_line "${t}" call 1006.000000 6000093 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" kill --instance-id cscb_dev   # 6 harness
    syn_line "${t}" stop 1007.000000 6000094 "${SYN_SERVER}" "${SYN_SERVER_CMD}" stub-claude status --instance-id cscb_dev # 7 stop
    syn_line "${t}" call 1008.000000 6000095 "${SYN_SERVER}" "${SYN_SERVER_CMD}" find-missing                                 # 8
    syn_line "${t}" call 3000.000000 6000096 "${SYN_SERVER}" "${SYN_SERVER_CMD}" status --instance-id cscb_dev        # 9 outside the window
    syn_line "${t}" call 1150.000000 6000097 "${SYN_RUN}" "${SYN_RUN_CMD}" kill --instance-id cscb_dev                # 10 a CLI run
    syn_line "${t}" call 1011.000000 6000098 "${SYN_SERVER}" "${SYN_SERVER_CMD}" --home /h status --instance-id cscb_dev # 11
    syn_line "${t}" call 1012.000000 6000099 "${SYN_SERVER}" "${SYN_SERVER_CMD}" find-missing                                # 12
    syn_line "${t}" call 1013.000000 6000100 "${SYN_SHELL}" "${SCENARIO_SHELL_CMDLINE}" find-missing                          # 13 harness
    expect_reader "${step}: ad_cscb_calls cscb_dev" "${dir}" "1-6" \
        "$(printf '%s ' 3 1003.000000 "${SYN_SERVER}" resume cscb_dev)--instance-id=cscb_dev|$(printf '%s ' 4 1004.000000 "${SYN_SERVER}" status cscb_dev)--instance-id cscb_dev|$(printf '%s ' 10 1150.000000 "${SYN_RUN}" kill cscb_dev)--instance-id cscb_dev|$(printf '%s ' 11 1011.000000 "${SYN_SERVER}" status cscb_dev)--instance-id cscb_dev" \
        ad_cscb_calls cscb_dev
    expect_reader "${step}: ad_cscb_calls cscb_dev_x" "${dir}" "1,5" "5 cscb_dev_x" ad_cscb_calls cscb_dev_x
    expect_reader "${step}: ad_cscb_calls *" "${dir}" "1,5" \
        "2 cscb_alpha|3 cscb_dev|4 cscb_dev|5 cscb_dev_x|10 cscb_dev|11 cscb_dev" ad_cscb_calls '*'
    expect_reader "${step}: ad_cscb_calls between marks" "${dir}" "1" "4|10" ad_cscb_calls cscb_dev 3 10
    expect_reader "${step}: ad_cscb_calls up to a mark" "${dir}" "1" "3|4" ad_cscb_calls cscb_dev - 4
    expect_reader "${step}: ad_cscb_verb_between, no bound" "${dir}" "1,4,5" "8 find-missing -|12 find-missing -" \
        ad_cscb_verb_between find-missing - -
    expect_reader "${step}: ad_cscb_verb_between after a mark" "${dir}" "1" "12" ad_cscb_verb_between find-missing 8 -
    expect_reader "${step}: ad_cscb_verb_between up to a mark" "${dir}" "1" "8" ad_cscb_verb_between find-missing - 8
    expect_reader "${step}: ad_cscb_verb_between, none in the window" "${dir}" "1" "" ad_cscb_verb_between find-missing 8 11
    expect_reader "${step}: ad_cscb_verb_between status" "${dir}" "1,5" "4 cscb_dev|5 cscb_dev_x|11 cscb_dev" \
        ad_cscb_verb_between status 3 11
    expect_fails_in_home "${step}" "${HOME}" "ad_cscb_calls: <from-mark> 'x' is not a mark" \
        on_files "${dir}" ad_cscb_calls cscb_dev x
}

# syn_tmux <file> <word>...: append a tmux shim `call` line to <file> whose
# parent is the base case's agent-director process (6000002, its spawn), at
# the time 1000 + its line number.
syn_tmux() {
    local file="$1" n parent
    shift
    n="$(( $(line_count "${file}") + 1 ))"
    printf -v parent '%q spawn' "${SCENARIO_AD_BIN}"
    syn_line "${file}" call "$(( 1000 + n )).000000" "$(( 7000000 + n ))" 6000002 "${parent}" "$@"
}

# target_row <position> <command> <-t value>: the fields 1, 4 and 5 of a
# `tmux_shim_targets` row, as `expect_reader` joins them.
target_row() {
    printf '%s %s %s' "$1" "$2" "$3"
}

# expect_reader <step> <dir> <fields> <want> <reader> [<arg>...]: run <reader>
# on <dir>'s files; fail unless it succeeds and its rows' TAB-separated
# <fields> (a `cut -f` list), joined by spaces, one row after another joined
# by `|`, are <want> exactly (empty: no row).
expect_reader() {
    local step="$1" dir="$2" fields="$3" want="$4" out got
    shift 4
    out="$(on_files "${dir}" "$@")" || fail "${step}: $(quoted "$@") failed"
    got=""
    if [[ -n "${out}" ]]; then
        got="$(cut -f "${fields}" <<< "${out}" | tr '\t' ' ' | paste -sd '|')"
    fi
    [[ "${got}" == "${want}" ]] || fail "${step}: $(quoted "$@") printed '${got}', not '${want}'"
}

leg_closing_enforcement() {
    local step="closing enforcement" name
    name="test-0-fmk-nested-closing-pass"
    run_nested "${name}" release nested_closing_pass nested_stand_in nested_closing
    if (( NESTED_RC != 0 )) || grep -q '^FAIL:' "${NESTED_OUT}" || ! grep -qxF "PASS: ${name}" "${NESTED_OUT}"; then
        sed 's/^/  | /' "${NESTED_OUT}" >&2
        fail "${step}: a run that ends with the closing assertions exited ${NESTED_RC}: $(grep -m1 '^FAIL:' "${NESTED_OUT}" || true)"
    fi

    name="test-0-fmk-nested-violation-after"
    run_nested "${name}" release nested_violation_after nested_stand_in nested_closing
    expect_nested_markers "${step}: a violating line after the assertions" \
        assert_no_server_tmux assert_no_cscb_include_finished assert_no_cscb_delete "violating line written"
    expect_nested_only_fail "${step}: a violating line after the assertions" "${name}" \
        "after the closing assertions: assert_no_cscb_delete: 1 agent-director-shim.log line(s) run delete from a parent other than the scenario's own shell or a subshell of it (line 2)"

    name="test-0-fmk-nested-closing-elsewhere"
    run_nested "${name}" release nested_closing_elsewhere nested_stand_in
    expect_nested_markers "${step}: assertions over copies and in a subshell" assert_no_server_tmux \
        "assert_no_cscb_include_finished over copies" "assert_no_cscb_delete in a subshell"
    expect_nested_only_fail "${step}: assertions over copies and in a subshell" "${name}" \
        "${ENFORCEMENT_LINE}assert_no_cscb_include_finished, assert_no_cscb_delete: not passed in its own shell)"

    name="test-0-fmk-nested-own-failure"
    run_nested "${name}" release nested_own_failure nested_stand_in
    expect_nested_markers "${step}: a run that fails on its own" stand-in
    expect_nested_only_fail "${step}: a run that fails on its own" "${name}" "planted failure before the closing assertions"
}

# ---------------------------------------------------------------------------
# The harness-only steps: helpers
# ---------------------------------------------------------------------------

# row_snapshot <instance-id>: print the row as one JSON object of every
# column of `spawns`, read through `ad_store_edit` (nothing when no row has
# the id).
row_snapshot() {
    local cols
    cols="$(ad_store_edit "SELECT group_concat(quote(name) || ', \"' || name || '\"', ', ') FROM pragma_table_info('spawns')")"
    [[ -n "${cols}" ]] || fail "row snapshot: the store has no spawns columns"
    ad_store_edit "SELECT json_object(${cols}) FROM spawns WHERE instance_id = '$1'"
}

# expect_row_change <step> <before> <after> <want>: the row after an edit
# holds <want>'s values (a JSON object) in <want>'s columns and its value
# before the edit in every other column.
expect_row_change() {
    local step="$1" before="$2" after="$3" changes="$4" bad
    [[ -n "${before}" && -n "${after}" ]] || fail "${step}: no row before or after the edit"
    bad="$(jq -rn --argjson b "${before}" --argjson a "${after}" --argjson w "${changes}" '
        ([$a | keys[] as $k | select(($w | has($k)) | not) | select($a[$k] != $b[$k]) | "\($k) \($b[$k] | tojson) -> \($a[$k] | tojson)"]
         + [$w | keys[] as $k | select($a[$k] != $w[$k]) | "\($k) is \($a[$k] | tojson), not \($w[$k] | tojson)"]
         + (if ($a | keys) == ($b | keys) then [] else ["the columns changed"] end))
        | join("; ")')" || fail "${step}: could not compare the row before and after"
    [[ -z "${bad}" ]] || fail "${step}: ${bad}"
}

# session_age_at_least <step> <session> <seconds>: sleep until the tmux
# session <session> is more than <seconds> old (at once when it already is).
session_age_at_least() {
    local step="$1" session="$2" s="$3" created wait_s
    created="$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${session}:" '#{session_created}')" \
        || fail "${step}: no session ${session}"
    wait_s=$(( created + s + 1 - $(date +%s) ))
    if (( wait_s > 0 )); then
        echo "${TEST_NAME}: ${step}: waiting ${wait_s}s until session ${session} is more than ${s}s old"
        sleep "${wait_s}"
    fi
}

# spawn_at_once <step> <instance-id>: a harness spawn of <instance-id> in a
# working directory of its own selected for the at-once mode, session name
# the id.
spawn_at_once() {
    local step="$1" id="$2" dir
    dir="$(make_workdir "${id}")"
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    ad_capture spawn "${SCENARIO_CLAUDE_DELIVERY_ARGS[@]}" --agent claude --cwd "${dir}" --instance-id "${id}" --tmux-session-name "${id}" --no-pre-trust
    if (( AD_RC != 0 )); then
        sed 's/^/  | /' "${AD_OUT}" "${AD_ERR}" >&2
        fail "${step}: harness spawn of ${id} exited ${AD_RC}"
    fi
}

# tmux_read <format> <target>: the real tmux's display-message of <format>
# for <target> on the scenario's server.
tmux_read() {
    "${SCENARIO_REAL_TMUX}" display-message -p -t "$2" "$1"
}

# True when the scenario's tmux server holds no session named exactly <name>.
no_session() {
    ! has_session "$1"
}

# expect_seeded <step> <session> <dir> <instance-id|-> <own|other|none>: the
# last seed_* call (run through `seed`) made session <session>
# (SEEDED_SESSION_ID, its one pane SEEDED_PANE_ID) in <dir>, and printed
# `<session id> <pane id>` and, for a labelled session, its token and store
# id (in SEEDED_OUT). A labelled one
# (own or other) carries a five-field @ad_owner naming its own session id and
# <instance-id>, with the token and store id printed (the scenario store's,
# or another 16-hex one), and its pane carries @ad_pane `<token> <pane id>`;
# `none` carries neither.
expect_seeded() {
    local step="$1" session="$2" dir="$3" id="$4" which="$5" sid pane path owner pane_label f=() want
    read -r sid pane path <<< "$(tmux_read '#{session_id} #{pane_id} #{pane_current_path}' "=${session}:")"
    [[ "${sid}" == "${SEEDED_SESSION_ID}" && "${pane}" == "${SEEDED_PANE_ID}" ]] \
        || fail "${step}: session ${session} is ${sid} ${pane}, not the seeded ${SEEDED_SESSION_ID} ${SEEDED_PANE_ID}"
    [[ "$(tmux_read '#{session_windows} #{window_panes}' "=${session}:")" == "1 1" ]] \
        || fail "${step}: session ${session} has more than one window or pane"
    [[ "${path}" == "$(realpath -e -- "${dir}")" ]] || fail "${step}: the worker runs in ${path}, not ${dir}"
    owner="$("${SCENARIO_REAL_TMUX}" show-options -qv -t "${sid}" @ad_owner)"
    pane_label="$("${SCENARIO_REAL_TMUX}" show-options -p -qv -t "${pane}" @ad_pane)"
    if [[ "${which}" == none ]]; then
        [[ -z "${owner}" && -z "${pane_label}" ]] \
            || fail "${step}: the unlabelled session carries @ad_owner '${owner}' or @ad_pane '${pane_label}'"
        [[ -z "${SEEDED_TOKEN}" && -z "${SEEDED_STORE_ID}" ]] || fail "${step}: the helper set a token or a store id"
        want="${sid} ${pane}"
    else
        read -r -a f <<< "${owner}"
        (( ${#f[@]} == 5 )) && [[ "${f[0]}" == ad1 && "${f[1]}" =~ ^[0-9a-f]{16}$ && "${f[2]}" == "${sid}" && "${f[3]}" == "${id}" ]] \
            || fail "${step}: @ad_owner '${owner}' is not 'ad1 <16-hex token> ${sid} ${id} <store id>'"
        if [[ "${which}" == own ]]; then
            [[ "${f[4]}" == "${T0_STORE_ID}" ]] || fail "${step}: the label ends with ${f[4]}, not the store's id ${T0_STORE_ID}"
        else
            [[ "${f[4]}" =~ ^[0-9a-f]{16}$ && "${f[4]}" != "${T0_STORE_ID}" ]] \
                || fail "${step}: the label ends with '${f[4]}', not another store's 16-hex id"
        fi
        [[ "${f[1]}" == "${SEEDED_TOKEN}" && "${f[4]}" == "${SEEDED_STORE_ID}" ]] \
            || fail "${step}: the label's token and store id are not the helper's ${SEEDED_TOKEN} ${SEEDED_STORE_ID}"
        [[ "${pane_label}" == "${f[1]} ${pane}" ]] \
            || fail "${step}: pane ${pane}'s @ad_pane is '${pane_label}', not '${f[1]} ${pane}'"
        want="${sid} ${pane} ${f[1]} ${f[4]}"
    fi
    [[ "$(cat "${SEEDED_OUT}")" == "${want}" ]] || fail "${step}: the helper printed '$(cat "${SEEDED_OUT}")', not '${want}'"
}

# seed <helper> <arg>...: run a seed_* (or relabel) helper as a plain command,
# so the SEEDED_* variables it sets stay, its output in SEEDED_OUT.
SEEDED_OUT=""
seed() {
    SEEDED_OUT="${SCENARIO_ROOT}/seeded.out"
    "$@" > "${SEEDED_OUT}"
}

# expect_last_call <step> <want-array-name>: the agent-director shim log's
# last `call` line has the words <want> and the scenario's own shell ($$, with
# its command line) as its parent.
expect_last_call() {
    local step="$1" mine=()
    local -n expect_last_call_want="$2"
    read_call "${step}" "$(last_call_line)"
    same_words CALL_WORDS expect_last_call_want \
        || fail "${step}: the last call's words are $(quoted "${CALL_WORDS[@]}"), not $(quoted "${expect_last_call_want[@]}")"
    mapfile -d '' -t mine < "/proc/$$/cmdline"
    [[ "${CALL_PPID}" == "$$" ]] && same_words CALL_PARENT mine \
        || fail "${step}: the call's parent is ${CALL_PPID} $(quoted "${CALL_PARENT[@]}"), not the scenario's shell $$"
}

# ---------------------------------------------------------------------------
# The harness-only steps: legs
# ---------------------------------------------------------------------------

leg_store_rows() {
    local step="store rows" id current token before
    for id in "${T4_FIN_ID}" "${T4_KILL_ID}"; do
        spawn_at_once "${step}" "${id}"
    done
    for id in "${T4_FIN_ID}" "${T4_KILL_ID}"; do
        wait_until "${T4_REPORT_WAIT_S}" "${step}: ${id} never reported in (waiting)" row_state_is "${id}" waiting
    done
    current="$(ad_store_edit "SELECT launch_token FROM spawns WHERE instance_id = '${T4_KILL_ID}'")"
    [[ "${current}" =~ ^[0-9a-f]{16}$ ]] || fail "${step}: ${T4_KILL_ID}'s launch token is '${current}'"
    token="$(ad_new_token "${T4_KILL_ID}" 0123456789abcdef)"
    [[ "${token}" =~ ^[0-9a-f]{16}$ && "${token}" != "${current}" && "${token}" != 0123456789abcdef ]] \
        || fail "${step}: ad_new_token printed '${token}' (the row's token ${current}, the given 0123456789abcdef)"
    # A session younger than the stopping window: refused, the row unchanged.
    before="$(row_snapshot "${T4_FIN_ID}")"
    expect_fails_in_home "${step}" "${HOME}" "refused: the worker's session was created" \
        ad_store_mark_finished "${T4_FIN_ID}" missing
    [[ "$(row_snapshot "${T4_FIN_ID}")" == "${before}" ]] || fail "${step}: the refused ad_store_mark_finished changed the row"
}

leg_seeding() {
    local step="seeding" dir
    dir="$(make_workdir seeding)"
    seed seed_leftover -c "${dir}" "${T4_LEFTOVER}" "${T4_LEFTOVER_ID}" sleep 600
    expect_seeded "${step}: seed_leftover" "${T4_LEFTOVER}" "${dir}" "${T4_LEFTOVER_ID}" own
    T4_LEFTOVER_SID="${SEEDED_SESSION_ID}"
    T4_LEFTOVER_PANE="${SEEDED_PANE_ID}"
    T4_LEFTOVER_TOKEN="${SEEDED_TOKEN}"

    seed seed_borrowed_name -c "${dir}" "${T4_BORROWED}" "${T4_BORROWED_ID}" sleep 600
    expect_seeded "${step}: seed_borrowed_name" "${T4_BORROWED}" "${dir}" "${T4_BORROWED_ID}" own

    seed seed_other_store -c "${dir}" "${T4_OTHER_STORE}" "${T4_OTHER_ID}" sleep 600
    expect_seeded "${step}: seed_other_store" "${T4_OTHER_STORE}" "${dir}" "${T4_OTHER_ID}" other

    # The default working directory is SCENARIO_ROOT.
    seed seed_unlabelled "${T4_UNLABELLED}" sleep 600
    expect_seeded "${step}: seed_unlabelled" "${T4_UNLABELLED}" "${SCENARIO_ROOT}" - none

    seed seed_env_only -c "${dir}" "${T4_ENV_ONLY}" "${T4_ENV_ID}" sleep 600
    expect_seeded "${step}: seed_env_only" "${T4_ENV_ONLY}" "${dir}" - none
    T4_ENV_SID="${SEEDED_SESSION_ID}"
    [[ "$("${SCENARIO_REAL_TMUX}" show-environment -t "${T4_ENV_SID}" AGENT_DIRECTOR_INSTANCE_ID)" == "AGENT_DIRECTOR_INSTANCE_ID=${T4_ENV_ID}" ]] \
        || fail "${step}: seed_env_only: the session's environment does not hold AGENT_DIRECTOR_INSTANCE_ID=${T4_ENV_ID}"
    tr '\0' '\n' < "/proc/$(tmux_read '#{pane_pid}' "${SEEDED_PANE_ID}")/environ" | grep -xF "AGENT_DIRECTOR_INSTANCE_ID=${T4_ENV_ID}" > /dev/null \
        || fail "${step}: seed_env_only: the worker's environment does not hold AGENT_DIRECTOR_INSTANCE_ID=${T4_ENV_ID}"

    expect_fails_in_home "${step}" "${HOME}" "a session named ${T4_LEFTOVER} already exists" \
        seed_unlabelled "${T4_LEFTOVER}" sleep 600
    expect_fails_in_home "${step}" "${HOME}" "session name 't0.t4.dot' is empty or holds '.'" \
        seed_leftover t0.t4.dot "${T4_LEFTOVER_ID}" sleep 600
    ! has_session t0.t4.dot && ! has_session t0_t4_dot || fail "${step}: a refused name made a session"
}

leg_tmux_steps() {
    local step="tmux steps" sid pane token old vid value f=() w n=0 old_pid new_pid out scope
    out="${SCENARIO_ROOT}/tmux-steps.out"

    # relabel_session: a new token in both labels, the store's id kept.
    old="${T4_LEFTOVER_TOKEN}"
    relabel_session "${T4_LEFTOVER}" > "${out}"
    read -r sid pane token < "${out}"
    [[ "${sid}" == "${T4_LEFTOVER_SID}" && "${pane}" == "${T4_LEFTOVER_PANE}" && "${token}" =~ ^[0-9a-f]{16}$ && "${token}" != "${old}" ]] \
        || fail "${step}: relabel_session printed '$(cat "${out}")' (the leftover ${T4_LEFTOVER_SID} ${T4_LEFTOVER_PANE}, old token ${old})"
    [[ "$("${SCENARIO_REAL_TMUX}" show-options -qv -t "${sid}" @ad_owner)" == "ad1 ${token} ${sid} ${T4_LEFTOVER_ID} ${T0_STORE_ID}" ]] \
        || fail "${step}: after relabel_session the @ad_owner is '$("${SCENARIO_REAL_TMUX}" show-options -qv -t "${sid}" @ad_owner)'"
    [[ "$("${SCENARIO_REAL_TMUX}" show-options -p -qv -t "${pane}" @ad_pane)" == "${token} ${pane}" ]] \
        || fail "${step}: after relabel_session the worker pane's @ad_pane is not '${token} ${pane}'"
    T4_LEFTOVER_TOKEN="${token}"
    expect_fails_in_home "${step}" "${HOME}" "is the label's or the row's current launch token" \
        relabel_session "${T4_LEFTOVER}" "${token}"
    expect_fails_in_home "${step}" "${HOME}" "carries no valid label of this store" relabel_session "${T4_UNLABELLED}"
    expect_fails_in_home "${step}" "${HOME}" "carries no valid label of this store" relabel_session "${T4_OTHER_STORE}"

    # attach_viewer: a grouped session showing the leftover's windows.
    attach_viewer "${T4_LEFTOVER}" > "${out}"
    vid="$(cat "${out}")"
    [[ "${vid}" =~ ^\$[0-9]+$ && "${vid}" != "${sid}" ]] || fail "${step}: attach_viewer printed '${vid}'"
    [[ "$(tmux_read '#{session_name}' "${vid}:")" == "${SCENARIO_TAG}_viewer_1" ]] \
        || fail "${step}: the viewer is named '$(tmux_read '#{session_name}' "${vid}:")', not ${SCENARIO_TAG}_viewer_1"
    [[ "$(tmux_read '#{session_group}' "${vid}:")" == "$(tmux_read '#{session_group}' "${sid}:")" \
        && -n "$(tmux_read '#{session_group}' "${sid}:")" ]] || fail "${step}: the viewer is not in the leftover's group"
    [[ "$("${SCENARIO_REAL_TMUX}" list-windows -t "${vid}" -F '#{window_id}')" == "$("${SCENARIO_REAL_TMUX}" list-windows -t "${sid}" -F '#{window_id}')" ]] \
        || fail "${step}: the viewer does not show the leftover's windows"

    # rename_session, then set_remain_on_exit on every window.
    rename_session "${T4_UNLABELLED}" t0-t4-renamed > "${out}"
    sid="$(cat "${out}")"
    [[ "$(tmux_read '#{session_name}' "${sid}:")" == t0-t4-renamed ]] && ! has_session "${T4_UNLABELLED}" \
        || fail "${step}: after rename_session ${sid} is named '$(tmux_read '#{session_name}' "${sid}:")'"
    set_remain_on_exit t0-t4-renamed
    while IFS= read -r w; do
        n=$(( n + 1 ))
        [[ "$("${SCENARIO_REAL_TMUX}" show-options -w -qv -t "${w}" remain-on-exit)" == on ]] \
            || fail "${step}: window ${w} of t0-t4-renamed does not have remain-on-exit on"
    done < <("${SCENARIO_REAL_TMUX}" list-windows -t "${sid}" -F '#{window_id}')
    (( n > 0 )) || fail "${step}: t0-t4-renamed has no window"

    # The global @ad_owner: set (five fields, $0, the store's id), then unset
    # in all three scopes agent-director's lookup reads.
    value="$(ad_owner_global_set)"
    read -r -a f <<< "${value}"
    (( ${#f[@]} == 5 )) && [[ "${f[0]}" == ad1 && "${f[1]}" =~ ^[0-9a-f]{16}$ && "${f[2]}" == "\$0" \
        && "${f[3]}" == "${SCENARIO_TAG}_global" && "${f[4]}" == "${T0_STORE_ID}" ]] \
        || fail "${step}: ad_owner_global_set printed '${value}'"
    [[ "$("${SCENARIO_REAL_TMUX}" show-options -gqv @ad_owner)" == "${value}" ]] || fail "${step}: the global @ad_owner is not '${value}'"
    ad_owner_global_unset
    for scope in -gqv -sqv -gwqv; do
        [[ -z "$("${SCENARIO_REAL_TMUX}" show-options "${scope}" @ad_owner)" ]] \
            || fail "${step}: after ad_owner_global_unset, show-options ${scope} @ad_owner holds a value"
    done

    # respawn_worker_pane: the leftover's worker pane runs a new process.
    old_pid="$(tmux_read '#{pane_pid}' "${T4_LEFTOVER_PANE}")"
    respawn_worker_pane "${T4_LEFTOVER}" sleep 601 > "${out}"
    read -r pane new_pid < "${out}"
    [[ "${pane}" == "${T4_LEFTOVER_PANE}" && "${new_pid}" == "$(tmux_read '#{pane_pid}' "${T4_LEFTOVER_PANE}")" && "${new_pid}" != "${old_pid}" ]] \
        || fail "${step}: respawn_worker_pane printed '$(cat "${out}")' (pane ${T4_LEFTOVER_PANE}, old pid ${old_pid})"
    [[ "$(tr '\0' ' ' < "/proc/${new_pid}/cmdline")" == "sleep 601 " ]] || fail "${step}: the respawned pane does not run 'sleep 601'"
    ! pid_alive "${old_pid}" || fail "${step}: the pane's old process ${old_pid} still runs"

    # end_session: by session id only.
    expect_fails_in_home "${step}" "${HOME}" "is not a session id" end_session "${T4_ENV_ONLY}"
    end_session "${T4_ENV_SID}"
    ! "${SCENARIO_REAL_TMUX}" has-session -t "${T4_ENV_SID}" 2> /dev/null || fail "${step}: ${T4_ENV_SID} still exists after end_session"

    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX is set" with_tmux_set attach_viewer "${T4_LEFTOVER}"
}

leg_store_statements() {
    local step="store statements" before after rv ended_at e now
    # The safe minimums, so the operator leg's kill need not wait out the
    # default starting-session bound; `ad_store_mark_finished` reads the
    # window from this file.
    printf '[tmux]\nstarting_session_seconds = %s\nstopping_window_seconds = %s\n' \
        "${T4_STARTING_BOUND_S}" "${T4_STOPPING_WINDOW_S}" | write_file "${SCENARIO_AD_ROOT}/config.toml"
    session_age_at_least "${step}" "${T4_FIN_ID}" "${T4_STOPPING_WINDOW_S}"
    before="$(row_snapshot "${T4_FIN_ID}")"
    rv="$(jq -r '.row_version' <<< "${before}")"
    ended_at="$(ad_store_mark_finished "${T4_FIN_ID}" missing)"
    now="$(date +%s)"
    after="$(row_snapshot "${T4_FIN_ID}")"
    expect_row_change "${step}: ad_store_mark_finished" "${before}" "${after}" \
        "$(jq -nc --arg e "${ended_at}" --argjson rv "$(( rv + 1 ))" '{state: "missing", ended_at: $e, launch_started_at: null, row_version: $rv}')"
    e="$(date -u -d "${ended_at}" +%s)" || fail "${step}: ended_at '${ended_at}' is not a time"
    [[ "${ended_at}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}\ [0-9]{2}:[0-9]{2}:[0-9]{2}$ ]] \
        && (( e <= now - T4_STOPPING_WINDOW_S && e >= now - T4_STOPPING_WINDOW_S - 5 )) \
        || fail "${step}: ended_at '${ended_at}' is not config.toml's stopping window (${T4_STOPPING_WINDOW_S}s) before ${now}"
    expect_row_state "${step}: after ad_store_mark_finished" "${T4_FIN_ID}" missing

    # The live row: no unusable name, no delete; unchanged.
    before="$(row_snapshot "${T4_KILL_ID}")"
    expect_fails_in_home "${step}" "${HOME}" "refused: the row reads waiting, not a finished state" \
        ad_store_unusable_name "${T4_KILL_ID}" "${T4_UNUSABLE_NAME}"
    expect_fails_in_home "${step}" "${HOME}" "refused: the row's recorded session name '${T4_KILL_ID}' holds no '.'" \
        ad_delete_unusable_row "${T4_KILL_ID}"
    [[ "$(row_snapshot "${T4_KILL_ID}")" == "${before}" ]] || fail "${step}: a refused statement changed ${T4_KILL_ID}'s row"

    before="${after}"
    ad_store_unusable_name "${T4_FIN_ID}" "${T4_UNUSABLE_NAME}"
    after="$(row_snapshot "${T4_FIN_ID}")"
    expect_row_change "${step}: ad_store_unusable_name" "${before}" "${after}" \
        "$(jq -nc --arg n "${T4_UNUSABLE_NAME}" '{tmux_session_name: $n}')"

    # ad_store_backup's own refusals each write no copy; then one copy.
    local outside existing="${SCENARIO_ROOT}/t0-backup-existing.db" quoted="${SCENARIO_ROOT}/t0-backup-it's.db"
    local copy="${SCENARIO_ROOT}/t0-backup.db" out
    outside="$(mktemp -d /tmp/test-0-backup-outside.XXXXXX)" || fail "${step}: could not make a directory outside SCENARIO_ROOT"
    expect_fails_in_home "${step}" "${HOME}" "refused: ${outside}/copy.db is not under SCENARIO_ROOT" \
        ad_store_backup "${outside}/copy.db"
    rmdir -- "${outside}" || fail "${step}: the refused ad_store_backup wrote under ${outside}"
    printf 'decoy\n' > "${existing}"
    expect_fails_in_home "${step}" "${HOME}" "${existing} already exists" ad_store_backup "${existing}"
    [[ "$(< "${existing}")" == decoy ]] || fail "${step}: the refused ad_store_backup overwrote ${existing}"
    expect_fails_in_home "${step}" "${HOME}" "the path holds a ' or a control character" ad_store_backup "${quoted}"
    [[ ! -e "${quoted}" && ! -L "${quoted}" ]] || fail "${step}: the refused ad_store_backup wrote ${quoted}"
    ad_store_backup "${copy}"
    [[ -f "${copy}" ]] || fail "${step}: ad_store_backup left no copy at ${copy}"
    out="$(sqlite3 -batch -bail -readonly "${copy}" "PRAGMA integrity_check;" 2>&1)"
    [[ "${out}" == ok ]] || fail "${step}: the copy's integrity check reads '${out//$'\n'/ }'"
    out="$(sqlite3 -batch -bail -readonly "${copy}" "SELECT value FROM store_meta WHERE key = 'store_id';" 2>&1)"
    [[ "${out}" == "$(ad_store_id)" ]] || fail "${step}: the copy's store id '${out//$'\n'/ }' is not the store's"
}

leg_operator_actions() {
    local step="operator actions" before after rv old token t0 t1 want=() ended_at
    # Scenario 10 part B: the row marked ended while its session still runs
    # (the `ended` statement, every other column kept), then the human's
    # finished-row kill (agent-director-admin's kill-finished), which it
    # makes only for a finished row whose session is past its
    # starting-session bound.
    session_age_at_least "${step}" "${T4_KILL_ID}" "${T4_STARTING_BOUND_S}"
    before="$(row_snapshot "${T4_KILL_ID}")"
    rv="$(jq -r '.row_version' <<< "${before}")"
    ended_at="$(ad_store_mark_finished "${T4_KILL_ID}" ended)"
    expect_row_change "${step}: ad_store_mark_finished ended" "${before}" "$(row_snapshot "${T4_KILL_ID}")" \
        "$(jq -nc --arg e "${ended_at}" --argjson rv "$(( rv + 1 ))" '{state: "ended", ended_at: $e, launch_started_at: null, row_version: $rv}')"
    has_session "${T4_KILL_ID}" || fail "${step}: session ${T4_KILL_ID} ended before the kill"
    ad_kill_include_finished "${T4_KILL_ID}" > /dev/null
    (( AD_KILL_RC == 0 )) && [[ "$(jq -r '.kill_sent' "${AD_KILL_OUT}")" == true ]] \
        || fail "${step}: the include-finished kill answered $(tr '\n' ' ' < "${AD_KILL_OUT}") (exit ${AD_KILL_RC})"
    want=(kill-finished --instance-id "${T4_KILL_ID}")
    expect_last_call "${step}: the include-finished kill" want
    ( assert_no_cscb_include_finished ) > "${SCENARIO_ROOT}/operator-include-finished.out" 2>&1 || {
        sed 's/^/  | /' "${SCENARIO_ROOT}/operator-include-finished.out" >&2
        fail "${step}: assert_no_cscb_include_finished failed after the harness's include-finished kill"
    }
    wait_until "${T4_END_WAIT_S}" "${step}: session ${T4_KILL_ID} outlived the kill" no_session "${T4_KILL_ID}"
    ad_capture get --instance-id "${T4_KILL_ID}"
    echo "${TEST_NAME}: ${step}: after the kill ${T4_KILL_ID} reads $(jq -r '.state // empty' "${AD_OUT}")"

    # The pending row beside a leftover: a fresh token, its pane and server
    # identity cleared, everything else kept; status reads it pending with a
    # launch start.
    before="$(row_snapshot "${T4_KILL_ID}")"
    rv="$(jq -r '.row_version' <<< "${before}")"
    old="$(jq -r '.launch_token // empty' <<< "${before}")"
    t0="$(date +%s%3N)"
    token="$(ad_store_seed_pending "${T4_KILL_ID}" "${T4_LEFTOVER_TOKEN}")"
    t1="$(date +%s%3N)"
    after="$(row_snapshot "${T4_KILL_ID}")"
    [[ "${token}" =~ ^[0-9a-f]{16}$ && "${token}" != "${old}" && "${token}" != "${T4_LEFTOVER_TOKEN}" ]] \
        || fail "${step}: ad_store_seed_pending printed '${token}' (old ${old}, leftover ${T4_LEFTOVER_TOKEN})"
    jq -e --argjson lo "${t0}" --argjson hi "${t1}" '.launch_started_at | type == "number" and . >= $lo and . <= $hi' <<< "${after}" > /dev/null \
        || fail "${step}: launch_started_at is $(jq -c '.launch_started_at' <<< "${after}"), not between ${t0} and ${t1}"
    expect_row_change "${step}: ad_store_seed_pending" "${before}" "${after}" \
        "$(jq -nc --arg t "${token}" --argjson rv "$(( rv + 1 ))" --argjson ls "$(jq '.launch_started_at' <<< "${after}")" '{
            state: "pending", launch_started_at: $ls, launch_token: $t, ended_at: null, pid: null, proc_starttime: null,
            tmux_server_pid: null, tmux_server_started: null, tmux_server_starttime: null,
            pane_id: null, pane_pid: null, pane_starttime: null, row_version: $rv}')"
    ad_capture_retry status --instance-id "${T4_KILL_ID}"
    (( AD_RC == 0 )) && jq -e '.state == "pending" and (.launch_started_at | type == "string")' "${AD_OUT}" > /dev/null \
        || fail "${step}: a harness status read of ${T4_KILL_ID} answered $(tr '\n' ' ' < "${AD_OUT}")"

    # Scenario 25: the helper checks a covered live-delete refusal, ends the
    # label-verified real session/pane, waits for owned process exit, then
    # removes the unusable row from the scenario's own shell.
    ad_delete_unusable_row "${T4_FIN_ID}"
    want=(delete --instance-id "${T4_FIN_ID}")
    expect_last_call "${step}: the delete" want
    [[ -z "$(row_snapshot "${T4_FIN_ID}")" ]] || fail "${step}: ${T4_FIN_ID}'s row is still in the store"
    ad_capture get --instance-id "${T4_FIN_ID}"
    (( AD_RC != 0 )) || fail "${step}: a harness get of the deleted ${T4_FIN_ID} succeeded"
    [[ "$(cscb_ad_count delete)" == 0 ]] || fail "${step}: a CSCB process made a delete"
    ( assert_no_cscb_delete ) > "${SCENARIO_ROOT}/operator-delete.out" 2>&1 || {
        sed 's/^/  | /' "${SCENARIO_ROOT}/operator-delete.out" >&2
        fail "${step}: assert_no_cscb_delete failed after the harness's delete"
    }
}

leg_find_missing_loop() {
    local step="find-missing loop" lines_before cscb_before runs line n=0 prev_end="" start end lines=() mine=() pid run_re
    cscb_before="$(cscb_ad_count find-missing)"
    lines_before="$(line_count "${SCENARIO_AD_SHIM_LOG}")"
    run_find_missing_loop "${T4_FM_INTERVAL_S}"
    pid="${FIND_MISSING_LOOP_PID}"
    [[ "${FIND_MISSING_LOOP_INTERVAL_S}" == "${T4_FM_INTERVAL_S}" ]] && pid_alive "${pid}" \
        || fail "${step}: the loop is not running at interval ${T4_FM_INTERVAL_S}"
    expect_fails_in_home "${step}" "${HOME}" "the find-missing loop already runs" run_find_missing_loop "${T4_FM_INTERVAL_S}"
    wait_find_missing_runs 2
    stop_find_missing_loop
    ! pid_alive "${pid}" || fail "${step}: the loop ${pid} still runs after stop_find_missing_loop"
    expect_fails_in_home "${step}" "${HOME}" "the find-missing loop is not running" wait_find_missing_runs 1

    # Its log: every run exited 0, each started at least the interval after
    # the one before ended.
    runs="$(find_missing_loop_runs)"
    (( runs >= 2 )) || fail "${step}: the loop's log holds ${runs} run(s)"
    while IFS= read -r line; do
        n=$(( n + 1 ))
        run_re="^run ${n}"$'\t'"start ([0-9]+\.[0-9]+)"$'\t'"end ([0-9]+\.[0-9]+)"$'\t'"exit 0\$"
        [[ "${line}" =~ ${run_re} ]] \
            || fail "${step}: the loop's log line '${line}' is not run ${n} with exit 0"
        start="${BASH_REMATCH[1]}"
        end="${BASH_REMATCH[2]}"
        if [[ -n "${prev_end}" ]]; then
            ! time_before "${start}" "$(seconds_plus "${prev_end}" "${T4_FM_INTERVAL_S}")" \
                || fail "${step}: run ${n} started at ${start}, less than ${T4_FM_INTERVAL_S}s after run $(( n - 1 )) ended (${prev_end})"
        fi
        prev_end="${end}"
    done < <(grep '^run ' "${FIND_MISSING_LOOP_LOG}")

    # Its calls: one find-missing per run, the loop subshell their parent,
    # with the shell's command line; none is CSCB's.
    mapfile -t lines < <(tail -n "+$(( lines_before + 1 ))" "${SCENARIO_AD_SHIM_LOG}" | awk -F'\t' '$1 == "call"')
    (( ${#lines[@]} == runs )) || fail "${step}: ${#lines[@]} call line(s) during the loop, not its ${runs} run(s)"
    mapfile -d '' -t mine < "/proc/$$/cmdline"
    for line in "${lines[@]}"; do
        read_call "${step}" "${line}"
        [[ "${CALL_WORDS[*]}" == find-missing && "${CALL_PPID}" == "${pid}" ]] && same_words CALL_PARENT mine \
            || fail "${step}: a call during the loop is $(quoted "${CALL_WORDS[@]}") from ${CALL_PPID}, not find-missing from the loop ${pid} with the shell's command line"
    done
    [[ "$(cscb_ad_count find-missing)" == "${cscb_before}" ]] || fail "${step}: CSCB's find-missing count changed"
}

# run_driver <step> <call> [<VAR>=<value>...]: fixtures/fmk-driver.ts with
# <call>, through `cscb_run`, for the driver persona, with the variables
# given. Fails unless it exits 0 with exactly one outcome line on standard
# output, `DRIVER: FORCED <call> …` (DRIVER_LINE), and every agent-director
# call in the shim's log during it has the driver as its parent (the run's
# recorded PID, with bun's command line: the driver stops what it started
# before it exits, so no call is left in flight), CSCB's count rising by
# exactly those, none a delete.
# Sets DRIVER_LINE and DRIVER_VERBS.
run_driver() {
    local step="$1" call="$2" out err rc=0 before cscb_before outcome=() lines=() line pid parent
    shift 2
    out="${SCENARIO_ROOT}/fmk-driver-${call}.out"
    err="${SCENARIO_ROOT}/fmk-driver-${call}.err"
    before="$(line_count "${SCENARIO_AD_SHIM_LOG}")"
    cscb_before="$(cscb_ad_count "")"
    cscb_run env "CSCB_PKG_DIR=${PKG_DIR}" \
        "DRIVER_PERSONA=${DRV_NAME}" "DRIVER_PERSONA_CHANNEL=${DRV_CHANNEL}" "DRIVER_WORKING_DIRECTORY=${DRV_WORK}" "$@" \
        bun --no-install "${SCENARIO_FIXTURES}/fmk-driver.ts" "${call}" < /dev/null > "${out}" 2> "${err}" || rc=$?
    mapfile -t outcome < <(grep -E '^DRIVER(_FAIL)?:' "${out}" || true)
    if (( rc != 0 || ${#outcome[@]} != 1 )) || [[ "${outcome[0]}" != "DRIVER: FORCED ${call} "* || "$(line_count "${out}")" != 1 ]]; then
        sed 's/^/  | /' "${out}" >&2
        tail -n 20 "${err}" | sed 's/^/  | /' >&2
        fail "${step}: the driver exited ${rc} with ${#outcome[@]} outcome line(s) (first: ${outcome[0]:-none}), not one 'DRIVER: FORCED ${call} …' line"
    fi
    DRIVER_LINE="${outcome[0]}"
    echo "${TEST_NAME}: ${step}: ${DRIVER_LINE:0:400}"

    # The driver's record entry (role run), whose PID is the driver's own.
    line="$(awk -F'\t' -v w="fmk-driver.ts ${call}" '$1 == "proc" && $2 == "run" && index($6, w) { l = $0 } END { print l }' "${SCENARIO_CSCB_RECORD}")"
    pid="$(cut -f3 <<< "${line}")"
    [[ "${pid}" =~ ^[0-9]+$ ]] || fail "${step}: the record holds no run entry for the driver"
    mapfile -t lines < <(tail -n "+$(( before + 1 ))" "${SCENARIO_AD_SHIM_LOG}" | awk -F'\t' '$1 == "call"')
    (( ${#lines[@]} >= 1 )) || fail "${step}: the driver's run added no agent-director call line"
    DRIVER_VERBS=()
    for line in "${lines[@]}"; do
        read_call "${step}" "${line}"
        parent="${CALL_PARENT[0]:-?}"
        if [[ "${CALL_PPID}" != "${pid}" || ( "${parent}" != */bun && "${parent}" != bun ) ]]; then
            echo "  | ${line}" >&2
            fail "${step}: a call during the driver's run has parent ${CALL_PPID} '${CALL_PARENT[*]:-?}', not the driver ${pid} (bun)"
        fi
        _L_WORDS=("${CALL_WORDS[@]}")
        _scenario_ad_verb
        DRIVER_VERBS+=("${_L_VERB}")
        [[ "${_L_VERB}" != delete ]] || fail "${step}: the driver's run made a delete"
    done
    echo "${TEST_NAME}: ${step}: agent-director calls: ${DRIVER_VERBS[*]}"
    [[ "$(cscb_ad_count "")" == "$(( cscb_before + ${#lines[@]} ))" ]] \
        || fail "${step}: CSCB's call count went from ${cscb_before} to $(cscb_ad_count ""), not up by the driver's ${#lines[@]}"
    [[ "$(cscb_ad_count delete)" == 0 ]] || fail "${step}: a CSCB process made a delete"
}

# expect_driver_verb <step> <verb>: the last driver run made a <verb> call.
expect_driver_verb() {
    local v
    for v in "${DRIVER_VERBS[@]}"; do
        [[ "${v}" == "$2" ]] && return 0
    done
    fail "$1: the driver made no $2 call (${DRIVER_VERBS[*]})"
}

leg_fmk_driver_reuse_spawn() {
    local step="fmk-driver reuse-spawn" key id prompt launches="${SCENARIO_BIN}/stub-claude-launches.jsonl"
    DRV_WORK="$(make_workdir drv)"
    stub_mode "${DRV_WORK}" "${STUB_MODE_AT_ONCE}"
    run_driver "${step}" reuse-spawn
    [[ "${DRIVER_LINE}" == *" called=true "* && "${DRIVER_LINE}" == *" result={"* ]] \
        || fail "${step}: the outcome line has no called=true or no result: ${DRIVER_LINE}"
    expect_driver_verb "${step}" spawn
    [[ "${DRIVER_LINE}" == *" action=spawned "* && "${DRIVER_LINE}" == *" error=none "* ]] \
        || fail "${step}: the driver did not successfully launch its worker"
    # Only after run_driver has closed its CSCB call accounting, observe the
    # reported worker's exact argv. Other legs use the same stub record.
    key="$(persona_key "${DRV_NAME}")"
    id="$(bun "${SCENARIO_FIXTURES}/fmk-texts.ts" personaInstanceId "${key}")"
    prompt="${SLACK_STATE_DIR}/bot-system-prompt.${key}.md"
    wait_until "${LIVE_REPORT_WAIT_S}" "${step}: ${id} never reported in" row_state_is "${id}" waiting
    flock -s "${launches}" jq -se --arg id "${id}" --arg cwd "$(realpath -e -- "${DRV_WORK}")" \
        --arg path "${prompt}" --arg flag --append-system-prompt-file '
        map(select(.instance_id == $id)) | length == 1 and .[0].cwd == $cwd and
        (.[0].argv | map(select(startswith($flag))) == [$flag] and .[index($flag) + 1] == $path)
    ' "${launches}" > /dev/null || fail "${step}: expected one launch naming only ${prompt}"
    [[ -f "${prompt}" && ! -L "${prompt}" ]] && \
        bun "${SCENARIO_FIXTURES}/fmk-texts.ts" TAG_DESCRIPTION | cmp -s - "${prompt}" \
        || fail "${step}: missing or incorrect tag-only prompt at ${prompt}"
}

leg_fmk_driver_read_pane() {
    local step="fmk-driver read-pane-other-tmux-tmpdir" other="${SCENARIO_ROOT}/other-tmux"
    mkdir -m 700 "${other}"
    run_driver "${step}" read-pane-other-tmux-tmpdir "DRIVER_OTHER_TMUX_TMPDIR=${other}"
    [[ "${DRIVER_LINE}" == *" tmux_tmpdir=\"${other}\" restored=true outcome="* ]] \
        || fail "${step}: the outcome line does not name the other TMUX_TMPDIR, restored: ${DRIVER_LINE}"
    expect_driver_verb "${step}" read-pane
}

leg_fmk_driver_resume() {
    local step="fmk-driver resume"
    run_driver "${step}" resume
    [[ "${DRIVER_LINE}" == *" called=true "* && "${DRIVER_LINE}" == *" result={"* ]] \
        || fail "${step}: the outcome line has no called=true or no result: ${DRIVER_LINE}"
    expect_driver_verb "${step}" resume
}

# nested_expect_refused <reason> <command> [<arg>...]: in the nested run, the
# command fails in a subshell, its first FAIL line holding <reason>.
nested_expect_refused() {
    local reason="$1" out="${SCENARIO_ROOT}/refused.out" rc=0 line
    shift
    ( "$@" ) > "${out}" 2>&1 || rc=$?
    line="$(grep -m1 '^FAIL:' "${out}" || true)"
    if (( rc == 0 )) || [[ "${line}" != *"${reason}"* ]]; then
        sed 's/^/  | /' "${out}" >&2
        fail "'$*' exited ${rc} without '${reason}'"
    fi
}

# nested_expect_row <instance-id> <session> <labels-json>: in the nested run,
# a harness get preserves identity, <session> and exactly <labels-json>.
# Before upgrade its session runs; with <state>, that terminal state is
# retained and the session must be gone.
# Deliberate pre-0.12 argv: this assertion runs before and after migration.
nested_expect_row() {
    local id="$1" session="$2" labels="$3" state="${4:-}" cwd="${5:-}"
    ad_capture_retry get "${SCENARIO_AD_ID_FLAG}" "${id}"
    (( AD_RC == 0 )) || fail "harness get of ${id} exited ${AD_RC}: $(head -c 300 "${AD_ERR}")"
    jq -e --arg s "${session}" --argjson l "${labels}" --arg id "${id}" --arg key "${SCENARIO_AD_ID_COLUMN}" --arg state "${state}" --arg cwd "${cwd}" '.[$key] == $id and .tmux_session_name == $s and .labels == $l and ($state == "" or .state == $state) and ($cwd == "" or .cwd == $cwd)' "${AD_OUT}" > /dev/null \
        || fail "row ${id} reads $(tr '\n' ' ' < "${AD_OUT}" | head -c 600), not session ${session} with labels ${labels}"
    if [[ -z "${state}" ]]; then
        "${SCENARIO_REAL_TMUX}" has-session -t "=${session}" 2> /dev/null || fail "no session ${session} for row ${id}"
    else
        ! "${SCENARIO_REAL_TMUX}" has-session -t "=${session}" 2> /dev/null || fail "session ${session} survived the upgrade"
    fi
}

# Startup completion is separate from the worker-exit deadline: a pending
# launch is protected from find-missing by the install's pending grace.
nested_seed_row_reported() {
    ad_capture get "${SCENARIO_AD_ID_FLAG}" "$1"
    (( AD_RC == 0 )) || return 1
    jq -e '.state == "waiting" or .state == "working" or .state == "ask_user" or .state == "check_permission"' "${AD_OUT}" > /dev/null
}

# Reconcile with the active old binary: killing tmux alone leaves live rows
# that the release installer correctly refuses. Never expire or delete rows.
nested_seed_row_quiescent() {
    local id="$1" session="$2" pid="$3"
    ad_capture find-missing
    (( AD_RC == 0 )) || return 1
    ad_capture get "${SCENARIO_AD_ID_FLAG}" "${id}"
    (( AD_RC == 0 )) || return 1
    jq -e '.state == "ended" or .state == "missing"' "${AD_OUT}" > /dev/null || return 1
    ! pid_alive "${pid}" || return 1
    ! "${SCENARIO_REAL_TMUX}" has-session -t "=${session}" 2> /dev/null
}

nested_quiesce_seed_row() {
    local id="$1" session="$2" pid="$3"
    ad_capture kill "${SCENARIO_AD_ID_FLAG}" "${id}"
    (( AD_RC == 0 )) || fail "old binary could not kill seeded row ${id}: $(head -c 300 "${AD_ERR}")"
    wait_until "${SCENARIO_WORKER_END_S}" "seeded row ${id} must be terminal with its worker and session gone before install" \
        nested_seed_row_quiescent "${id}" "${session}" "${pid}"
}

# Upgrade only after every seeded worker is gone, retaining rows and metadata.
nested_migrate_seed_rows() {
    local step="0.10.0 seeders" pids=("$@") states=() cwds=() n cwd
    local ids=(t0-010-row cscb_ops_team_C0T0AAA01 cscb_C0T0BBB02)
    local sessions=(t0_010_row slack_bot_ops_team_C0T0AAA01 slack_bot_C0T0BBB02)
    for n in 0 1 2; do
        nested_quiesce_seed_row "${ids[n]}" "${sessions[n]}" "${pids[n]}"
        states+=("$(jq -r '.state' "${AD_OUT}")")
        cwd="$(jq -er '.cwd | select(type == "string" and length > 0)' "${AD_OUT}")" \
            || fail "seeded row ${ids[n]} has no cwd to preserve across migration"
        cwds+=("${cwd}")
    done
    echo "CHECK: seeded rows quiescent before install"
    install_ad_release "${step}: install_ad_release over the seeded rows"
    check_ad_shim "${step}: after install_ad_release"
    expect_shim_in_place "${step}: after install_ad_release" "${SCENARIO_RELEASE_BIN}"
    [[ "$(ad_store_id)" =~ ^[0-9a-f]{16}$ ]] || fail "no store id after install_ad_release"
    nested_expect_row t0-010-row t0_010_row '{"team":"t0"}' "${states[0]}" "${cwds[0]}"
    nested_expect_row cscb_ops_team_C0T0AAA01 slack_bot_ops_team_C0T0AAA01 '{"service":"cscb","channel":"C0T0AAA01"}' "${states[1]}" "${cwds[1]}"
    nested_expect_row cscb_C0T0BBB02 slack_bot_C0T0BBB02 '{"service":"cscb","channel":"C0T0BBB02"}' "${states[2]}" "${cwds[2]}"
    for n in 0 1 2; do
        ! pid_alive "${pids[n]}" || fail "seeded worker ${pids[n]} runs after install"
    done
    echo "CHECK: rows survive the release's install"

}

# The body of leg_seeders_010's nested fmk run (started on 0.10.0).
nested_seed_010() {
    local step="0.10.0 seeders" dir_row dir_a dir_b config out lines=() want=() id session sid pane pids=() i
    expect_shim_in_place "${step}" "${SCENARIO_AD_010_BIN}"
    dir_row="$(make_workdir row)"
    dir_a="${HOME}/t0-route-a"
    mkdir -p "${dir_a}"
    dir_b="$(make_workdir route-b)"
    config="${SCENARIO_ROOT}/prepersona-config.json"
    jq -n --arg b "${dir_b}" '{routes: {C0T0AAA01: {cwd: "~/t0-route-a"}, C0T0BBB02: {cwd: $b}}, bind: "127.0.0.1", port: 3100}' > "${config}"

    # Every route is named and checked before the first row (and before
    # 0.10.0's first spawn makes the store).
    nested_expect_refused "no Slack channel name given for routed channel C0T0BBB02" \
        seed_prepersona_fleet "${config}" "C0T0AAA01=Ops Team!"
    [[ ! -e "${SCENARIO_AD_ROOT}/state.db" ]] || fail "a refused fleet made a store"
    echo "CHECK: fleet refused before its first row"

    out="$(seed_010_row t0-010-row t0_010_row "${dir_row}" team=t0)"
    read -r id session sid pane <<< "${out}"
    [[ "${id}" == t0-010-row && "${session}" == t0_010_row && "${sid}" =~ ^\$[0-9]+$ && "${pane}" =~ ^%[0-9]+$ ]] \
        || fail "seed_010_row printed '${out}'"
    nested_expect_row t0-010-row t0_010_row '{"team":"t0"}'
    echo "CHECK: seed_010_row"

    out="$(seed_prepersona_fleet "${config}" "C0T0AAA01=Ops Team!" "C0T0BBB02=__")"
    mapfile -t lines <<< "${out}"
    want=(
        "C0T0AAA01 cscb_ops_team_C0T0AAA01 slack_bot_ops_team_C0T0AAA01"
        "C0T0BBB02 cscb_C0T0BBB02 slack_bot_C0T0BBB02"
    )
    (( ${#lines[@]} == 2 )) || fail "seed_prepersona_fleet printed ${#lines[@]} line(s): ${out}"
    for i in 0 1; do
        [[ "${lines[i]}" =~ ^${want[i]}\ \$[0-9]+\ %[0-9]+$ ]] || fail "seed_prepersona_fleet line $(( i + 1 )) is '${lines[i]}', not '${want[i]} <session id> <pane id>'"
    done
    nested_expect_row cscb_ops_team_C0T0AAA01 slack_bot_ops_team_C0T0AAA01 '{"service":"cscb","channel":"C0T0AAA01"}'
    nested_expect_row cscb_C0T0BBB02 slack_bot_C0T0BBB02 '{"service":"cscb","channel":"C0T0BBB02"}'
    [[ "$("${SCENARIO_REAL_TMUX}" display-message -p -t "=slack_bot_ops_team_C0T0AAA01:" '#{pane_current_path}')" == "$(realpath -e -- "${dir_a}")" ]] \
        || fail "the first route's worker does not run in its ~ route directory ${dir_a}"
    [[ "$("${SCENARIO_REAL_TMUX}" display-message -p -t "=slack_bot_C0T0BBB02:" '#{pane_current_path}')" == "$(realpath -e -- "${dir_b}")" ]] \
        || fail "the second route's worker does not run in ${dir_b}"
    echo "CHECK: seed_prepersona_fleet"

    # Preserve rows across schema migration, with no worker across upgrade.
    for session in t0_010_row slack_bot_ops_team_C0T0AAA01 slack_bot_C0T0BBB02; do
        pids+=("$("${SCENARIO_REAL_TMUX}" display-message -p -t "=${session}:" '#{pane_pid}')")
    done
    nested_migrate_seed_rows "${pids[@]}"

    # Each seeder now refuses, for each of its reasons: install.sh has run;
    # the binary behind the shim is not 0.10.0; the store has a store_meta.
    nested_expect_refused "refused: the release's install.sh has run" seed_010_row t0-010-late t0_010_late "${dir_row}"
    nested_expect_refused "refused: the release's install.sh has run" \
        seed_prepersona_fleet "${config}" "C0T0AAA01=Ops Team!" "C0T0BBB02=__"
    nested_expect_refused "refused: the binary behind the shim reports version" nested_with_no_install seed_010_row t0-010-late t0_010_late "${dir_row}"
    swap_ad_binary 0.10.0 "${step}: 0.10.0 behind the shim over the migrated store"
    nested_expect_refused "refused: the store has a store_meta table" nested_with_no_install seed_010_row t0-010-late t0_010_late "${dir_row}"
    nested_expect_refused "refused: the store has a store_meta table" nested_with_no_install \
        seed_prepersona_fleet "${config}" "C0T0AAA01=Ops Team!" "C0T0BBB02=__"
    swap_ad_binary release "${step}: the release back behind the shim"
    "${SCENARIO_REAL_TMUX}" has-session -t "=t0_010_late" 2> /dev/null && fail "a refused seeder made a session"
    echo "CHECK: seeders refuse after the install"

    nested_stand_in
    nested_closing
    echo "PASS: ${TEST_NAME}"
}

# nested_with_no_install <command> [<arg>...]: run <command> as though no
# install.sh had run in this shell (in the caller's subshell).
nested_with_no_install() {
    _SCENARIO_INSTALL_COUNT=0
    "$@"
}

leg_seeders_010() {
    local step="0.10.0 seeders" name="test-0-fmk-nested-seeders-010"
    run_nested "${name}" 0.10.0 nested_seed_010 nested_expect_refused nested_expect_row nested_with_no_install nested_quiesce_seed_row nested_seed_row_quiescent nested_migrate_seed_rows \
        expect_shim_in_place nested_stand_in nested_closing
    expect_nested_markers "${step}" "fleet refused before its first row" seed_010_row seed_prepersona_fleet \
        "seeded rows quiescent before install" "rows survive the release's install" "seeders refuse after the install" \
        assert_no_server_tmux assert_no_cscb_include_finished assert_no_cscb_delete
    if (( NESTED_RC != 0 )) || grep -q '^FAIL:' "${NESTED_OUT}" || ! grep -qxF "PASS: ${name}" "${NESTED_OUT}"; then
        sed 's/^/  | /' "${NESTED_OUT}" >&2
        fail "${step}: the nested run exited ${NESTED_RC}: $(grep -m1 '^FAIL:' "${NESTED_OUT}" || true)"
    fi
}

leg_tmux_server_steps() {
    local step="tmux server steps" out old_pid new_pid sid sock moved rb_pid rb_sid got
    out="${SCENARIO_ROOT}/tmux-server-steps.out"
    got="$("${SCENARIO_REAL_TMUX}" list-sessions -F '#{pid}')" || fail "${step}: no tmux server runs for the scenario"
    old_pid="${got%%$'\n'*}"
    restart_tmux_server > "${out}"
    read -r new_pid sid < "${out}"
    [[ "${new_pid}" != "${old_pid}" ]] && pid_alive "${new_pid}" && ! pid_alive "${old_pid}" \
        || fail "${step}: restart_tmux_server printed '$(cat "${out}")' (old server ${old_pid})"
    [[ "$("${SCENARIO_REAL_TMUX}" list-sessions -F '#{pid} #{session_id} #{session_name}')" == "${new_pid} ${sid} ${SCENARIO_TAG}_restart" ]] \
        || fail "${step}: after the restart the server lists $("${SCENARIO_REAL_TMUX}" list-sessions -F '#{pid} #{session_id} #{session_name}' | tr '\n' ';')"

    sock="$("${SCENARIO_REAL_TMUX}" display-message -p -t "${sid}:" '#{socket_path}')"
    expect_fails_in_home "${step}" "${HOME}" "refused: TMUX is set" with_tmux_set rebind_tmux_socket
    rebind_tmux_socket > "${out}"
    read -r rb_pid rb_sid moved < "${out}"
    [[ "${moved}" == "${sock}.rebound-1" && "${moved}" == "${REBOUND_SOCKET:-}" && "${rb_pid}" != "${new_pid}" ]] \
        || fail "${step}: rebind_tmux_socket printed '$(cat "${out}")' (socket ${sock}, old server ${new_pid})"
    got="$("${SCENARIO_REAL_TMUX}" -S "${moved}" list-sessions -F '#{pid} #{session_name}')"
    [[ "${got}" == "${new_pid} ${SCENARIO_TAG}_restart" ]] || fail "${step}: the moved socket answers '${got}', not the old server"
    got="$("${SCENARIO_REAL_TMUX}" list-sessions -F '#{pid} #{session_id} #{session_name}')"
    [[ "${got}" == "${rb_pid} ${rb_sid} ${SCENARIO_TAG}_rebound_1" ]] || fail "${step}: the socket path answers '${got}', not the new server"
}

# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------

# counted fault contract, exercised in this one container check.
# This tiny binary is an input fixture: no real agent or alternate store is started.
leg_real_fault_contract() {
    local dir="${SCENARIO_ROOT}/fault-controls" shim faults n pid pids=() rc start elapsed
    mkdir -p "${dir}"
    shim="${dir}/agent-director"
    faults="${dir}/agent-director-shim.faults"
    cp "${SCENARIO_FIXTURES}/agent-director-shim.sh" "${shim}"
    cp "${SCENARIO_FIXTURES}/agent-director-unresponsive.json" "${dir}/agent-director-unresponsive.json"
    cat > "${dir}/agent-director.real" <<'REAL'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${0%/*}/effects"
printf '{"effect":true}\n'
REAL
    chmod 700 "${shim}" "${dir}/agent-director.real"
    printf 'send-keys no_enter swallow 1\n' > "${faults}"
    "${shim}" send-keys --text swallowed --no-enter > "${dir}/out"
    [[ ! -e "${dir}/effects" ]] || fail 'swallow ran the real binary'
    "${shim}" send-keys --text passed --no-enter > "${dir}/out"
    [[ "$(wc -l < "${dir}/effects")" == 1 ]] || fail 'consumed swallow repeated'
    for action in unknown-typed unknown-untyped; do
        printf 'send-keys * %s 1\n' "${action}" > "${faults}"
        rc=0
        "${shim}" send-keys --text "${action}" --no-enter > "${dir}/out" 2> "${dir}/err" || rc=$?
        [[ "${rc}" == 1 ]] || fail 'unknown outcome did not fail'
        cmp "${dir}/err" "${SCENARIO_FIXTURES}/agent-director-unresponsive.json" || fail 'unknown envelope differs from real capture'
    done
    [[ "$(wc -l < "${dir}/effects")" == 2 ]] || fail 'unknown typed/untyped effects differ'
    for reason in held_count held_bytes; do
        printf 'send-keys send_mode=wait_turn cant-send=%s 1\n' "${reason}" > "${faults}"
        local fault_count="$(awk -F '\t' '$1=="fault" {n++} END {print n+0}' "${dir}/agent-director-shim.log")"
        rc=0
        "${shim}" send-keys --instance-id inert --text refused --send-mode wait_turn > "${dir}/out" 2> "${dir}/err" || rc=$?
        [[ "${rc}" == 1 && ! -s "${dir}/out" ]] || fail 'cant-send did not refuse on stderr'
        jq -e --arg reason "${reason}" '.err_name=="ErrCantSend" and .err_details=={class:"cant_send",reason:$reason,resend_safe:true,retry_with:"new_send",limit:{actual:2,allowed:1}}' "${dir}/err" >/dev/null || fail 'cant-send envelope differs'
        [[ "$(wc -l < "${dir}/effects")" == 2 ]] || fail 'cant-send ran the real binary'
        [[ "$(cat "${faults}")" == "send-keys send_mode=wait_turn cant-send=${reason} 0" ]] || fail 'cant-send count not consumed'
        [[ "$(awk -F '\t' '$1=="fault" {n++} END {print n+0}' "${dir}/agent-director-shim.log")" == "$((fault_count+1))" ]] || fail 'cant-send fault log count differs'
    done
    printf 'send-keys send_mode=wait_turn cant-send=invalid 1\n' > "${faults}"
    rc=0
    "${shim}" send-keys --text invalid --send-mode wait_turn > "${dir}/out" 2> "${dir}/err" || rc=$?
    [[ "${rc}" == 70 ]] || fail 'invalid cant-send reason did not fail closed'
    echo 'recorded: cant-send refusals consume/log once, never run .real; invalid reason exits 70'
    printf 'send-keys key=Enter delay=250 1\n' > "${faults}"
    start="$(date +%s%3N)"
    "${shim}" send-keys --key Enter > "${dir}/out"
    elapsed=$(( $(date +%s%3N) - start ))
    (( elapsed >= 250 )) || fail 'delayed call ran early'
    printf 'send-keys no_enter swallow 3\n' > "${faults}"
    for n in {1..12}; do
        "${shim}" send-keys --text "concurrent-${n}" --no-enter > "${dir}/out-${n}" &
        pids+=("$!")
    done
    for pid in "${pids[@]}"; do wait "${pid}" || fail 'concurrent shim call failed'; done
    [[ "$(wc -l < "${dir}/effects")" == 12 ]] || fail 'concurrent calls double-consumed or lost a count'
    [[ "$(cat "${faults}")" == 'send-keys no_enter swallow 0' ]] || fail 'concurrent count not exhausted exactly'
    echo "recorded: fault effects/concurrency passed; delay_ms=${elapsed}"
}

# Native process controls belong in this marked container, not the unit suite.
# The real shim execs an inert interpreter; no AD store or agent is involved.
leg_ad_call_ends() {
    python3 -I -S - "${SCENARIO_ROOT}/ad-call-ends" "${SCENARIO_FIXTURES}/agent-director-shim.sh" <<'CALL_ENDS'
import contextlib, ctypes, json, os, pathlib, re, select, shlex, shutil, signal, subprocess, sys, time

root, fixture = map(pathlib.Path, sys.argv[1:])
root.mkdir()
# Adopt and reap only this driver's orphaned observers, including on failure.
assert ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0, 'subreaper setup failed'
BOUND = 15
INPUT = b'input\x00\t\n' + 'caf\u00e9'.encode()
OUT, ERR = b'out\x00\n' + INPUT, b'err\xff\n'
TARGET = r'''
import json, os, pathlib, sys
ready, release, inherited, status = map(int, sys.argv[1:])
data = sys.stdin.buffer.read()
os.write(1, b'out\x00\n' + data)
os.write(2, b'err\xff\n')
os.close(inherited)
info = {'pid': os.getpid(), 'ppid': os.getppid(),
        'argv0': pathlib.Path('/proc/self/cmdline').read_bytes().split(b'\0')[0].decode()}
for fd in (0, 1, 2): os.close(fd)
os.write(ready, json.dumps(info).encode() + b'\n')
os.close(ready)
assert os.read(release, 1) == b'x'
os.close(release)
os._exit(status)
'''

def until(check, message):
    deadline = time.monotonic() + BOUND
    while time.monotonic() < deadline:
        result = check()
        if result: return result
        time.sleep(.02)
    raise AssertionError(message)

def eof(fd):
    data = b''
    deadline = time.monotonic() + BOUND
    while True:
        assert select.select([fd], [], [], max(0, deadline - time.monotonic()))[0], 'inherited pipe withheld EOF'
        chunk = os.read(fd, 65536)
        if not chunk: return data
        data += chunk

def ends(directory):
    path = directory / 'agent-director-shim.log.ends'
    if not path.exists(): return []
    data = path.read_bytes()
    assert not data or data.endswith(b'\n'), 'torn end append'
    lines = data.decode('ascii').splitlines()
    assert all(re.fullmatch(r'end-v1\t[0-9]+\.[0-9]{6}\t[1-9][0-9]*\t[1-9][0-9]*\t[1-9][0-9]*\t[0-9]+\.[0-9]{6}', line) for line in lines), 'end schema/interleaved bytes'
    return [line.split('\t') for line in lines]

def calls(directory):
    result, offset = {}, 0
    for line in (directory / 'agent-director-shim.log').read_bytes().splitlines(keepends=True):
        offset += len(line)
        fields = line[:-1].decode().split('\t')
        assert line.endswith(b'\n') and len(fields) == 6, 'main log lost six-field lines'
        assert fields[0] in ('call', 'fault', 'stop'), 'main log gained a line kind'
        if fields[0] == 'call':
            assert fields[2] not in result, 'test unexpectedly reused a live call PID'
            result[fields[2]] = [str(offset), fields[2], fields[3], fields[1]]
    return result

def micros(stamp):
    sec, frac = stamp.split('.')
    return int(sec) * 1000000 + int(frac)

def paired(case, lower):
    rows = until(lambda: [r for r in ends(case.directory) if r[3] == str(case.process.pid)],
                 'post-death sidecar record missing')
    assert len(rows) == 1 and rows[0][2:] == calls(case.directory)[str(case.process.pid)], 'wrong offset/PID/PPID/start pairing'
    assert micros(rows[0][1]) * 1000 >= lower, 'end predates proven death/release'
    return rows[0]

class Cases:
    def __init__(self, directory):
        self.directory, self.running, self.fds = directory, [], []
        directory.mkdir()
        self.shim = directory / 'agent-director'
        shutil.copyfile(fixture, self.shim)
        self.shim.chmod(0o700)
        (directory / 'agent-director.real').symlink_to('/usr/bin/python3')
        (directory / 'input').write_bytes(INPUT)
        for verb in ('list', 'status', 'get', 'pause', 'sweep', 'find-missing', 'version', 'send-keys', 'resume', 'spawn', 'read-pane', 'get-many'):
            (directory / verb).write_text(TARGET)

    def pipe(self):
        pair = os.pipe()
        self.fds.extend(pair)
        return pair

    def close(self, fd):
        os.close(fd)
        self.fds.remove(fd)

    def launch(self, verb='list', status=0, gate=False):
        ready_r, ready_w = self.pipe()
        release_r, release_w = self.pipe()
        caller_r, caller_w = self.pipe()
        extra, command = (), [str(self.shim)]
        if gate:
            gate_r, gate_w = self.pipe()
            opened_r, opened_w = self.pipe()
            # DEBUG stops the *unmodified* sourced shim exactly before its
            # observer's initial open. No gate is installed in ordinary calls.
            trap = (f'if [[ $BASHPID != $$ && $BASH_COMMAND == \'exec 3>> "${{log}}.ends"\' ]]; then '
                    f'printf r >&{opened_w}; read -r -n 1 <&{gate_r}; fi')
            bootstrap = 'set -T\ntrap ' + shlex.quote(trap) + ' DEBUG\nsource "$1" "${@:2}"'
            command = ['/bin/bash', '-c', bootstrap, str(self.shim), str(self.shim)]
            extra = (gate_r, opened_w)
        command += [verb, str(ready_w), str(release_r), str(caller_w), str(status)]
        with (self.directory / 'input').open('rb') as source:
            process = subprocess.Popen(command, cwd=self.directory, stdin=source,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                       pass_fds=(ready_w, release_r, caller_w) + extra,
                                       start_new_session=True,
                                       env={'PATH': '/usr/bin:/bin', 'HOME': str(self.directory)})
        self.running.append(process)
        for fd in (ready_w, release_r, caller_w) + extra: self.close(fd)
        case = type('Call', (), {})()
        case.process, case.directory = process, self.directory
        case.ready, case.release, case.caller = ready_r, release_w, caller_r
        if gate: case.gate, case.opened = gate_w, opened_r
        return case

    def ready(self, case):
        # A gated observer intentionally holds inherited pipes until released.
        data = b''
        while not data.endswith(b'\n'):
            assert select.select([case.ready], [], [], BOUND)[0], 'target did not become ready'
            chunk = os.read(case.ready, 4096)
            assert chunk, 'target exited before readiness'
            data += chunk
        info = json.loads(data)
        assert info == {'pid': case.process.pid, 'ppid': os.getpid(), 'argv0': str(self.shim)}, 'exec changed PID/PPID/native argv[0]'
        assert case.process.poll() is None, 'ready target already died'

    def streams(self, case):
        assert eof(case.process.stdout.fileno()) == OUT, 'stdin/stdout bytes changed'
        assert eof(case.process.stderr.fileno()) == ERR, 'stderr bytes changed'
        assert eof(case.caller) == b'', 'caller pipe was not closed'

    def release(self, case, status):
        lower = time.time_ns()
        os.write(case.release, b'x')
        assert case.process.wait(timeout=BOUND) == status, 'native exit status changed'
        return lower

    def cleanup(self):
        for process in self.running:
            with contextlib.suppress(ProcessLookupError): os.killpg(process.pid, signal.SIGKILL)
        for process in self.running:
            process.wait(timeout=BOUND)
            process.stdout.close()
            process.stderr.close()
        for fd in self.fds: os.close(fd)
        self.fds.clear()
        def reaped():
            try:
                while os.waitpid(-1, os.WNOHANG)[0]: pass
            except ChildProcessError: return True
            return False
        until(reaped, 'inert target/observer survived cleanup')

@contextlib.contextmanager
def cases(name):
    group = Cases(root / name)
    try: yield group
    finally: group.cleanup()

def observer(case):
    def find():
        children = pathlib.Path(f'/proc/{case.process.pid}/task/{case.process.pid}/children').read_text().split()
        for child in children:
            try:
                command = pathlib.Path(f'/proc/{child}/cmdline').read_bytes()
                descriptors = {int(p.name): os.readlink(p) for p in pathlib.Path(f'/proc/{child}/fd').iterdir()}
            except FileNotFoundError: continue
            if b'-I\0-S\0-c\0' in command and 'anon_inode:[pidfd]' in descriptors.values():
                return int(child), descriptors
    return until(find, 'live pidfd observer not found')

def stopped(pid):
    os.kill(pid, signal.SIGSTOP)
    until(lambda: pathlib.Path(f'/proc/{pid}/stat').read_text().split(') ', 1)[1][0] == 'T', 'observer did not stop')

def zombie(case):
    result = until(lambda: os.waitid(os.P_PID, case.process.pid, os.WEXITED | os.WNOWAIT | os.WNOHANG), 'target did not terminate')
    assert result.si_pid == case.process.pid
    assert pathlib.Path(f'/proc/{case.process.pid}/stat').read_text().split(') ', 1)[1][0] == 'Z', 'target was reaped before zombie control'
    return time.time_ns()

# These preserved controls must pass even with the old shim. The first red
# assertion is paired() below, after BOTH exit-status/stream/identity controls.
with cases('preserved') as group:
    first = []
    for status in (0, 23):
        case = group.launch(status=status)
        group.ready(case)
        group.streams(case)
        assert not [r for r in ends(group.directory) if r[3] == str(case.process.pid)], 'end while target lives'
        first.append((case, group.release(case, status)))
    print('CHECK: ad_call_ends preserved zero/nonzero status, exact bytes, PID, PPID and native argv[0]', flush=True)
    for case, lower in first: paired(case, lower)

with cases('lifetime') as group:
    for killed in (False, True):
        case = group.launch('status', 23)
        group.ready(case)
        pid, descriptors = observer(case)
        assert descriptors[3] == str(group.directory / 'agent-director-shim.log.ends'), 'observer lost its own sidecar'
        assert all(value == '/dev/null' for fd, value in descriptors.items() if fd <= 2), 'observer retained standard streams'
        assert all(value in ('/dev/null', 'anon_inode:[pidfd]', descriptors[3]) for value in descriptors.values()), 'observer retained a caller/main-log descriptor'
        group.streams(case)  # EOF while BOTH the target and its observer live.
        stopped(pid)
        assert not [r for r in ends(group.directory) if r[3] == str(case.process.pid)], 'end while synchronized target lives'
        if killed: os.kill(case.process.pid, signal.SIGKILL)
        else: os.write(case.release, b'x')
        proof = zombie(case)  # pidfd must wake without the caller reaping.
        os.kill(pid, signal.SIGCONT)
        paired(case, proof)
        assert case.process.wait(timeout=BOUND) == (-signal.SIGKILL if killed else 23), 'signal/exit status changed'
    # A stopped observer cannot hold up its caller's wait. Losing the
    # observer gives no completion evidence, even when the target dies.
    case = group.launch('get')
    group.ready(case)
    pid, _ = observer(case)
    stopped(pid)
    group.release(case, 0)
    assert not [r for r in ends(group.directory) if r[3] == str(case.process.pid)], 'stopped observer published an end'
    os.kill(pid, signal.SIGKILL)
    case = group.launch('pause')
    group.ready(case)
    pid, _ = observer(case)
    stopped(pid)
    os.killpg(case.process.pid, signal.SIGKILL)
    assert case.process.wait(timeout=BOUND) == -signal.SIGKILL, 'group kill changed target status'
    assert not [r for r in ends(group.directory) if r[3] == str(case.process.pid)], 'killed observer invented an end'

with cases('concurrent') as group:
    live = [group.launch(verb) for verb in ('list', 'status', 'get', 'pause', 'sweep', 'find-missing')]
    for case in live:
        group.ready(case)
        observer(case)
    assert not ends(group.directory), 'concurrent end while targets live'
    lower = time.time_ns()
    for case in reversed(live): os.write(case.release, b'x')
    for case in live:
        assert case.process.wait(timeout=BOUND) == 0
        group.streams(case)
        paired(case, lower)
    assert len(ends(group.directory)) == len(calls(group.directory)) == len(live), 'concurrent end/call counts changed'
    # The existing counted fault still writes only a call and a fault.
    (group.directory / 'agent-director-shim.faults').write_text('send-keys * swallow 1\n')
    result = subprocess.run([str(group.shim), 'send-keys'], cwd=group.directory,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=BOUND,
                            env={'PATH': '/usr/bin:/bin', 'HOME': str(group.directory)})
    assert result.returncode == 0 and result.stdout == b'{}\n' and result.stderr == b'', 'fault contract changed'
    assert len(calls(group.directory)) == len(live) + 1 and len(ends(group.directory)) == len(live)
    assert (group.directory / 'agent-director-shim.log').read_bytes().count(b'fault\t') == 1

with cases('unlink') as group:
    case = group.launch()
    group.ready(case)
    pid, _ = observer(case)
    sidecar = group.directory / 'agent-director-shim.log.ends'
    sidecar.unlink()
    group.release(case, 0)
    until(lambda: not pathlib.Path(f'/proc/{pid}').exists() or pathlib.Path(f'/proc/{pid}/stat').read_text().split(') ', 1)[1][0] == 'Z', 'unlinked observer did not finish')
    assert not sidecar.exists(), 'observer recreated unlinked sidecar'

with cases('removed-before-open') as group:
    case = group.launch(gate=True)
    group.ready(case)
    assert select.select([case.opened], [], [], BOUND)[0] and os.read(case.opened, 1) == b'r', 'initial-open gate did not stop observer'
    shutil.rmtree(group.directory)
    os.write(case.gate, b'x')
    group.release(case, 0)
    group.streams(case)
    # cleanup below waits for the observer, so a late mkdir/open cannot hide.
assert not (root / 'removed-before-open').exists(), 'late observer recreated removed root'

with cases('input-and-reconnect') as group:
    for verb in ('version', 'send-keys', 'resume', 'spawn', 'read-pane', 'get-many'):
        case = group.launch(verb)
        group.ready(case)
        group.streams(case)
        observer(case)
        assert not any(row[3] == str(case.process.pid) for row in ends(group.directory)), 'live input/reconnect call gained an end'
        lower = group.release(case, 0)
        paired(case, lower)
    assert len(ends(group.directory)) == len(calls(group.directory)) == 6, 'input/reconnect calls lack exact completion pairs'

# Exercise the same cleanup on an intentional assertion failure with a live,
# stopped observer. The failure must propagate and every child must be reaped.
try:
    with cases('failure-cleanup') as group:
        case = group.launch()
        group.ready(case)
        pid, _ = observer(case)
        stopped(pid)
        raise AssertionError('intentional cleanup control')
except AssertionError as error:
    assert str(error) == 'intentional cleanup control'
assert not pathlib.Path('/proc/self/task/' + str(os.getpid()) + '/children').read_text().strip(), 'cleanup left child processes'
coreutils = subprocess.check_output(['/usr/bin/tail', '--version'], text=True).splitlines()[0]
print('recorded: ad_call_ends bytes/status/identity, live/dead/zombie/SIGKILL, concurrent pairing, fd/EOF, unlink/no-recreation, no-wait/selector and success/failure cleanup passed; python=' + sys.version.split()[0] + '; kernel=' + os.uname().release + '; ' + coreutils)
CALL_ENDS
}

leg_real_receipt_controls() {
    bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" selfcheck "${SCENARIO_ROOT}"
}

leg_real_idle_diagnostic_controls() (
    TEST_NAME='test-0-fmk-real-idle-diagnostic-controls'
    on_exit() { :; }
    on_before_start() { :; }
    source "${SCENARIO_FIXTURES}/../lib/real-scenario.sh"
    local dir="${SCENARIO_ROOT}/idle-diagnostic-controls" rc mode
    mkdir -p "${dir}"
    real_instance() { echo 'idle-control'; }
    real_ad() {
        [[ "${mode}" != unreadable ]] || return 1
        printf '{"state":"%s","pane":"PRIVATE CONTENT"}\n' "${mode}"
    }
    _scenario_poll_until() { "$2" "$3"; }
    mode=waiting
    real_wait_idle control 1 > "${dir}/success.out" 2>&1
    [[ ! -s "${dir}/success.out" ]] || fail 'successful waiting check emitted failure diagnostics'
    for mode in working unreadable; do
        rc=0
        (real_wait_idle control 1) > "${dir}/${mode}.out" 2>&1 || rc=$?
        [[ "${rc}" == 1 ]] || fail 'failed AD waiting check lost its failure status'
        grep -q 'FAIL:.*never reached AD waiting' "${dir}/${mode}.out" || fail 'original failure missing'
        if grep -q PRIVATE "${dir}/${mode}.out"; then fail 'diagnostic leaked unselected AD fields'; fi
    done
    echo 'recorded: AD waiting diagnostics preserve original failure and omit native content'
)

nested_real_usage() {
    source "${SCENARIO_FIXTURES}/../lib/real-scenario.sh"
    nested_stand_in
    # No accepted items: this exercises the downgrade's launch-only report.
    # Final usage is written only on teardown, so an early report loses it.
    mkdir -p "${HOME}/.claude/projects/control"
    python3 - "${HOME}/.claude/projects/control/launch.jsonl" "${SCENARIO_ROOT}/usage-ready" <<'USAGE' &
import json,pathlib,signal,sys,time
transcript,ready=map(pathlib.Path,sys.argv[1:])
def append(input_tokens,output_tokens):
 with transcript.open('a') as f:
  f.write(json.dumps({'type':'assistant','timestamp':'2026-10-16T00:00:00Z','message':{'id':'launch-message','role':'assistant','content':[], 'usage':{'input_tokens':input_tokens,'output_tokens':output_tokens,'cache_read_input_tokens':2,'cache_creation_input_tokens':1}}})+'\n')
def finish(*_):
 append(7,11)
 raise SystemExit(0)
signal.signal(signal.SIGTERM,finish)
append(2,3)
ready.touch()
while True: signal.pause()
USAGE
    track_pid "$!"
    wait_for_file "${SCENARIO_ROOT}/usage-ready" 10 'usage control did not start'
    real_finish
    if [[ "${TEST_NAME}" == *-failure ]]; then exit 23; fi
}

leg_real_usage_controls() {
    local outcome want
    for outcome in success failure; do
        want=0
        if [[ "${outcome}" == failure ]]; then want=23; fi
        run_nested "test-0-fmk-real-usage-${outcome}" release nested_real_usage nested_stand_in
        if [[ "${NESTED_RC}" != "${want}" ]]; then
            sed 's/^/  | /' "${NESTED_OUT}" >&2
            fail "launch-only ${outcome} changed its exit status to ${NESTED_RC}"
        fi
        [[ "$(grep -c '^tokens: ' "${NESTED_OUT}")" == 1 ]] || fail "launch-only ${outcome} did not report usage exactly once"
        [[ "$(grep -c '^duplicates: ' "${NESTED_OUT}")" == 1 ]] || fail "launch-only ${outcome} did not report duplicates exactly once"
        python3 - "${NESTED_OUT}" <<'CHECK_USAGE'
import json,sys
lines=open(sys.argv[1]).read().splitlines()
usage=json.loads(next(l.removeprefix('tokens: ') for l in lines if l.startswith('tokens: ')))
assert usage=={'input':7,'output':11,'cache_read':2,'cache_creation':1}, 'report missed final teardown usage or double-counted streamed usage'
assert 'duplicates: 0' in lines, 'launch-only report invented duplicates'
CHECK_USAGE
        echo "recorded: launch-only ${outcome} reports final usage once; original exit=${want}"
    done
}

# Real worker loop, fake registered hooks: this leg is independent of which
# transport the image's AD release supports. Every hook must be a direct child.
leg_stub_covered_transport_route() {
    local route="$1" step="stub covered transport $1" dir mark settings fake body hash rc=0
    dir="$(make_workdir "stub-covered-${route}")"
    mark="${SCENARIO_ROOT}/stub-covered-${route}"
    fake="${mark}.hook.sh"
    cat > "${fake}" <<'COVERED_HOOK'
#!/bin/bash
payload=$(cat)
printf '%s\n' "$payload" >> "$2.$1.jsonl"
printf '%s\n' "$PPID" >> "$2.parents"
case "$1" in
SessionStart)
    if [[ "$3" == legacy ]]; then
        printf '{"hookSpecificOutput":{"watchPaths":["%s.wake"]}}\n' "$2"
    elif [[ "$3" == matcher-startup ]]; then
        # One touch inside SessionStart, after setup and before the first poll.
        printf '%s' $'[agent-director: message 1 of 1]\nstartup wake' > "$2.body"
        touch "$2.wake"
    fi ;;
FileChanged)
    [[ -p /dev/stderr ]] || exit 1
    printf 'ignored stdout'
    if [[ -f "$2.body" ]]; then cat "$2.body" >&2; rm "$2.body"; exit 2; fi ;;
esac
COVERED_HOOK
    settings="$(jq -nc --arg script "${fake}" --arg mark "${mark}" --arg route "${route}" '
        {hooks: (["SessionStart","SessionEnd","FileChanged","UserPromptSubmit","Stop"] |
        map({key:.,value:[{hooks:[{type:"command",command:"/bin/bash",args:[$script,.,$mark,$route]}]}]}) | from_entries)} |
        if $route == "legacy" then . else .hooks.FileChanged += [{matcher:($mark + ".wake"),hooks:[]}] end')"
    if [[ "${route}" != legacy ]]; then touch "${mark}.wake"; fi
    stub_mode "${dir}" "${STUB_MODE_AT_ONCE}"
    fifo_stub "${step}" "${dir}" "stub-covered-${route}" "${settings}"
    wait_until 10 "${step}: SessionStart not fired" test -s "${mark}.SessionStart.jsonl"
    if [[ "${route}" == matcher-startup ]]; then
        wait_until 10 "${step}: setup-to-first-poll touch was lost" test -s "${mark}.Stop.jsonl"
        jq -se 'length == 1' "${mark}.FileChanged.jsonl" > /dev/null || fail "${step}: expected one startup firing"
        body=$'[agent-director: message 1 of 1]\n__CSCB_TEST_EXIT__'
        printf '%s' "${body}" > "${mark}.body"
        touch "${mark}.wake"
        wait_until 10 "${step}: sentinel did not fire SessionEnd" test -s "${mark}.SessionEnd.jsonl"
        wait "${FIFO_PID}" || rc=$?
        exec {FIFO_FD}>&-
        (( rc == 0 )) || fail "${step}: sentinel exited ${rc}"
        echo "recorded: ${step} retains a single touch before the first poll"
        return
    fi
    body=$'[agent-director: message 1 of 2]\nhello\n\n[agent-director: message 2 of 2]\nsecond\n'
    printf '%s' "${body}" > "${mark}.body"
    touch "${mark}.wake"
    wait_until 10 "${step}: no covered Stop" test -s "${mark}.Stop.jsonl"
    jq -se --arg body "${body}" '
        length == 1 and .[0].prompt ==
        ("<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command \"FileChanged\": " + $body + "\n</system-reminder>")
    ' "${mark}.UserPromptSubmit.jsonl" > /dev/null || fail "${step}: UPS wrapper differs from AD"
    hash="$(printf hello | sha256sum)"; hash="${hash%% *}"
    local session key record
    key="$(printf '%s' "$(realpath -e -- "${dir}")" | sed 's#[/._]#-#g')"
    local files=("${HOME}/.claude/projects/${key}/"*.jsonl)
    (( ${#files[@]} == 1 )) || fail "${step}: no unique worker transcript"
    session="$(basename "${files[0]}" .jsonl)"
    record="${SCENARIO_BIN}/stub-claude-hooks.${session}.jsonl"
    jq -se --arg hash "${hash}" '[.[] | select(.command == "submitted")] | length == 2 and .[0].text_hash == $hash' "${record}" > /dev/null \
        || fail "${step}: Messages not taken in exactly once"
    jq -se '[.[] | select(.type == "user") | .message.content] == ["hello","second\n"]' "${files[0]}" > /dev/null \
        || fail "${step}: Message order or trailing LF lost"
    touch "${mark}.wake"
    # A second empty wake followed by the sentinel provides a consumption
    # barrier: no sleeps or TUI observation establish duplicate-free delivery.
    printf '%s' $'[agent-director: message 1 of 1]\n__CSCB_TEST_EXIT__' > "${mark}.body"
    touch "${mark}.wake"
    wait_until 10 "${step}: sentinel did not fire SessionEnd" test -s "${mark}.SessionEnd.jsonl"
    wait "${FIFO_PID}" || rc=$?
    exec {FIFO_FD}>&-
    (( rc == 0 )) || fail "${step}: sentinel exited ${rc}"
    jq -se '[.[] | select(.command == "submitted")] | length == 2' "${record}" > /dev/null \
        || fail "${step}: duplicate covered submission"
    while IFS= read -r parent; do [[ "${parent}" == "${FIFO_PID}" ]] || fail "${step}: hook was not a direct child"; done < "${mark}.parents"
    echo "recorded: ${step}: covered wake, batch take-in, exact UPS, Stop and sentinel SessionEnd"
}

leg_stub_covered_transport() {
    local route
    for route in legacy matcher matcher-startup; do
        leg_stub_covered_transport_route "${route}"
    done
}

leg_queue_receipt_stderr_files() {
    local scratch first second
    scratch="$(mktemp -d "${SCENARIO_ROOT}/queue-receipt-stderr.XXXXXX")" \
        || fail 'queue receipt stderr: could not create scratch root'
    local SCENARIO_ROOT="${scratch}"
    # Keep both calls in this shell: command substitutions would change BASHPID
    # and hide the old BASHPID-RANDOM collision when RANDOM repeats.
    RANDOM=1
    _scenario_queue_receipt_stderr_file first
    printf '%s\n' 'first receipt evidence' > "${first}"
    RANDOM=1
    _scenario_queue_receipt_stderr_file second
    [[ "${first}" != "${second}" && -f "${first}" && -f "${second}" ]] \
        || fail 'queue receipt stderr: repeated RANDOM did not retain two distinct evidence files'
    [[ "$(cat "${first}")" == 'first receipt evidence' && ! -s "${second}" ]] \
        || fail 'queue receipt stderr: creating the second file changed the retained evidence'
    echo 'recorded: repeated RANDOM creates distinct queue receipt stderr files and retains both'
}

LEGS=(
    queue_receipt_stderr_files
    real_fault_contract
    ad_call_ends
    real_receipt_controls
    real_idle_diagnostic_controls
    real_usage_controls
    isolation
    real_binary
    setup_install
    harness_call_log
    version_probe
    tmux_and_store
    swap
    reinstall
    hide_restore
    log_kept
    start_on_010
    store_rows
    guard_refusals
    shim_check
    versioned_reshim
    tmux_shim_log
    fail_kill
    fail_kill_targets
    fail_create
    slow_create
    wedge
    mode_spawns_not_cscb
    path_wiring
    live_start
    mcp_session
    mcp_reconnect
    mcp_early_reply
    mcp_early_unmatched
    mcp_native_reconnect
    mcp_end
    slack_stub_record
    harness_include_finished
    stub_direct
    stub_tty_pause
    stub_helpers
    reconnect_contract
    repoint_refusals
    refire_hold
    refire_at_once
    stop_status_failure
    stop_no_launch_start
    refire_grace
    stub_lines_not_cscb
    synthetic_server_tmux
    synthetic_include_finished
    synthetic_delete
    count_helpers
    synthetic_readers
    closing_enforcement
    seeding
    tmux_steps
    store_statements
    operator_actions
    find_missing_loop
    fmk_driver_reuse_spawn
    fmk_driver_read_pane
    fmk_driver_resume
    seeders_010
    tmux_server_steps
    stub_covered_transport
)

for leg in "${LEGS[@]}"; do
    echo "${TEST_NAME}: leg ${leg} (at ${SECONDS}s)"
    "leg_${leg}"
done

# The closing assertions, met by the live start's own lines.
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete

echo "PASS: ${TEST_NAME}"
