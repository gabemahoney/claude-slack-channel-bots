#!/usr/bin/env bash
# Fake claude for contained integration launches through real AD and tmux.
# Modes are selected by resolved cwd in stub-claude-modes (last selection wins):
# at-once reports SessionStart immediately; manual-start waits for harness Enter;
# silent fires no hooks; transcript-on-first-message delays its transcript until
# message receipt; linger-on-exit fires SessionEnd but waits for harness SIGUSR1;
# exit-on-pause fires SessionEnd, closes its MCP session and exits 0, as Claude Code does.
# slow-exit reports immediately, then waits 3 s after the sentinel's SessionEnd.
# Optional stub-claude-report-delays postpones at-once SessionStart in seconds.
# Hooks execute as direct children, preserving AD's process identity checks.
# SessionStart re-fires every two seconds while AD says pending, until its grace
# bound, to make lost-create-reply cases deterministic. Exact user messages go
# to the transcript for receipt assertions. No native dialog bytes are fixtures.
# displayed-states fires the registered UserPromptSubmit hook on each typed
# message and holds it until a command in its per-session control file
# (stub-claude-hooks.<session>): `receipt:<sha256>` checks the held text hash;
# bare `receipt` remains available to direct fixture controls. Either writes its
# transcript record and fires the registered Stop hook at once; opt-in,
# `receipt-only` writes the record and leaves the turn open (no Stop) until a
# later `stop` fires Stop. While a turn is open no new message may be typed,
# and `stop` without an open turn is refused (the stub exits 1).
# FileChanged settings enable covered idle transport for either send mode: wake-file take-in,
# exact Message receipts, wrapped UserPromptSubmit sightings and Stop. This
# does not model the real composer or PostToolBatch steer; native timing needs a real model.
# Launch argv are recorded under flock, shell-quoted in stub-claude-launch-args
# and as one JSON object per launch (cwd, instance_id, argv elements whole) in
# stub-claude-launches.jsonl; --version only prints its pinned line.
# An opt-in stub-claude-record-config-dir file beside the stub enables a
# separate startup projection in stub-claude-config-dirs.jsonl: launch identity
# and only CLAUDE_CONFIG_DIR's presence/value (absent is false/null). No other
# environment values are recorded by this projection.

set -uo pipefail

# The version line `claude --version` prints: the Claude Code minimum
# agent-director states.
STUB_VERSION_LINE='2.1.280 (Claude Code)'

if [[ "${1:-}" == --version || "${1:-}" == -v ]]; then
    printf '%s\n' "${STUB_VERSION_LINE}"
    exit 0
fi

# ---------------------------------------------------------------------------
# Parse the args we care about: --settings <json>, --resume <session_id> and
# --mcp-config <path or json>.
# ---------------------------------------------------------------------------
SETTINGS_JSON=""
RESUME_SID=""
MCP_CONFIG=""
NATIVE_SESSION_ID=""
NATIVE_DEBUG_FILE=""
prev=""
for arg in "$@"; do
    case "${prev}" in
        --settings)   SETTINGS_JSON="${arg}" ;;
        --resume)     RESUME_SID="${arg}" ;;
        --mcp-config) MCP_CONFIG="${arg}" ;;
        --session-id) NATIVE_SESSION_ID="${arg}" ;;
        --debug-file) NATIVE_DEBUG_FILE="${arg}" ;;
    esac
    case "${arg}" in
        --session-id=*) NATIVE_SESSION_ID="${arg#*=}" ;;
        --debug-file=*) NATIVE_DEBUG_FILE="${arg#*=}" ;;
    esac
    prev="${arg}"
done

# ---------------------------------------------------------------------------
# session_id + transcript path. On a fresh launch, mint a new id; on resume,
# reuse the id agent-director passed. Claude Code stores transcripts at
# ~/.claude/projects/<cwd-with-slashes-and-dots-as-dashes>/<session_id>.jsonl.
# ---------------------------------------------------------------------------
SESSION_ID="${RESUME_SID:-${NATIVE_SESSION_ID}}"
if [[ -z "${SESSION_ID}" ]]; then
    SESSION_ID="$(cat /proc/sys/kernel/random/uuid 2>/dev/null \
        || python3 -c 'import uuid;print(uuid.uuid4())' 2>/dev/null \
        || echo "11111111-1111-4111-8111-111111111111")"
fi

REALCWD="$(pwd -P)"
PROJ_KEY="$(printf '%s' "${REALCWD}" | sed 's#[/._]#-#g')"
PROJ_DIR="${HOME}/.claude/projects/${PROJ_KEY}"
if [[ -n "${NATIVE_SESSION_ID}" || -n "${NATIVE_DEBUG_FILE}" ]]; then
    PROJ_KEY="$(printf '%s' "${REALCWD}" | sed 's/[^A-Za-z0-9-]/-/g')"
    PROJ_DIR="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}/projects/${PROJ_KEY}"
fi
TRANSCRIPT="${PROJ_DIR}/${SESSION_ID}.jsonl"

ensure_transcript() {
    # transcript-on-first-message (a harness addition): no transcript until
    # the first message (handle_line sets TRANSCRIPT_DUE).
    if [[ "${MODE}" == "${MODE_TRANSCRIPT_ON_FIRST_MESSAGE}" && "${TRANSCRIPT_DUE:-0}" != 1 ]]; then
        return 0
    fi
    mkdir -p "${PROJ_DIR}" 2>/dev/null || true
    if [[ ! -f "${TRANSCRIPT}" ]]; then
        # Minimal transcript so `claude --resume` has a file to reference.
        printf '{"type":"summary","summary":"stub-claude session","leafUuid":"%s"}\n' \
            "${SESSION_ID}" > "${TRANSCRIPT}" 2>/dev/null || true
    fi
}

# ---------------------------------------------------------------------------
# The mode. STUB_DIR is the directory of the path the stub was run by (the
# kernel hands bash the path execvp found, so a PATH lookup gives it whole).
# ---------------------------------------------------------------------------
MODE_AT_ONCE=at-once
MODE_SILENT=silent
MODE_MANUAL_START=manual-start
# A harness addition.
MODE_TRANSCRIPT_ON_FIRST_MESSAGE=transcript-on-first-message
MODE_LINGER_ON_EXIT=linger-on-exit
MODE_EXIT_ON_PAUSE=exit-on-pause
MODE_DISPLAYED_STATES=displayed-states
MODE_SLOW_EXIT=slow-exit

STUB_DIR="${BASH_SOURCE[0]%/*}"
[[ "${STUB_DIR}" == "${BASH_SOURCE[0]}" ]] && STUB_DIR=.
STUB_MODES_FILE="${STUB_DIR}/stub-claude-modes"

# The record of every launch's argument list (not a `--version` call, which
# exited above): one line per launch appended to `stub-claude-launch-args`
# beside the stub. Each argument is shell-quoted (`printf %q`), so an argument
# with spaces or newlines (the `--settings` JSON) stays one word on the one
# line, and the line is written under flock in one append, so concurrent stubs
# do not interleave. A failed write is reported on standard error and changes
# nothing else.
STUB_LAUNCH_ARGS_FILE="${STUB_DIR}/stub-claude-launch-args"
launch_args_line=""
printf -v launch_args_line '%q ' "$@"
{ /usr/bin/flock -x 9 && printf '%s\n' "${launch_args_line% }" >&9; } 9>> "${STUB_LAUNCH_ARGS_FILE}" 2> /dev/null \
    || printf 'stub-claude[%s]: could not record the launch arguments in %s\n' "$$" "${STUB_LAUNCH_ARGS_FILE}" >&2

# A second record of every launch, for reading one launch's argument elements
# exactly: one JSON object per line appended to `stub-claude-launches.jsonl`
# beside the stub, `{"cwd": <the resolved working directory>, "instance_id":
# <AGENT_DIRECTOR_INSTANCE_ID, or "" when unset>, "argv": [<each argument
# element, whole, as the stub received it>]}`. Built by jq and written under
# flock in one append, as the record above is; a failed build or write is
# reported on standard error and changes nothing else.
STUB_LAUNCHES_FILE="${STUB_DIR}/stub-claude-launches.jsonl"
launch_record=""
if launch_record="$(jq -nc --arg cwd "${REALCWD}" --arg instance_id "${AGENT_DIRECTOR_INSTANCE_ID:-}" \
        '{cwd: $cwd, instance_id: $instance_id, argv: $ARGS.positional}' --args -- "$@" 2> /dev/null)" \
        && [[ -n "${launch_record}" ]]; then
    { /usr/bin/flock -x 9 && printf '%s\n' "${launch_record}" >&9; } 9>> "${STUB_LAUNCHES_FILE}" 2> /dev/null \
        || printf 'stub-claude[%s]: could not record the launch in %s\n' "$$" "${STUB_LAUNCHES_FILE}" >&2
else
    printf 'stub-claude[%s]: could not build the launch record for %s\n' "$$" "${STUB_LAUNCHES_FILE}" >&2
fi

if [[ -f "${STUB_DIR}/stub-claude-record-config-dir" ]]; then
    config_dir_present=false
    config_dir_value=null
    if [[ -v CLAUDE_CONFIG_DIR ]]; then
        config_dir_present=true
        config_dir_value="$(printf '%s' "${CLAUDE_CONFIG_DIR}" | jq -Rs .)" || exit 1
    fi
    config_dir_record="$(jq -nc --arg cwd "${REALCWD}" \
        --arg instance_id "${AGENT_DIRECTOR_INSTANCE_ID:-}" --arg session_id "${SESSION_ID}" \
        --argjson present "${config_dir_present}" --argjson value "${config_dir_value}" \
        '{cwd: $cwd, instance_id: $instance_id, session_id: $session_id, present: $present, value: $value}')" || exit 1
    { /usr/bin/flock -x 9 && printf '%s\n' "${config_dir_record}" >&9; } \
        9>> "${STUB_DIR}/stub-claude-config-dirs.jsonl" || exit 1
fi

MODE="${MODE_AT_ONCE}"
if [[ -f "${STUB_MODES_FILE}" ]]; then
    while IFS=$'\t' read -r sel_mode sel_dir; do
        [[ "${sel_dir}" == "${REALCWD}" ]] && MODE="${sel_mode}"
    done < "${STUB_MODES_FILE}"
fi
case "${MODE}" in
    "${MODE_AT_ONCE}" | "${MODE_SILENT}" | "${MODE_MANUAL_START}") ;;
    "${MODE_TRANSCRIPT_ON_FIRST_MESSAGE}") ;;
    "${MODE_LINGER_ON_EXIT}" | "${MODE_EXIT_ON_PAUSE}" | "${MODE_DISPLAYED_STATES}" | "${MODE_SLOW_EXIT}") ;;
    *)
        printf 'stub-claude: unknown mode %q selected for %s; running %s\n' \
            "${MODE}" "${REALCWD}" "${MODE_AT_ONCE}" >&2
        MODE="${MODE_AT_ONCE}"
        ;;
esac

# The report-in delay, in whole seconds: the last setting
# naming the directory, 0 when none does.
STUB_DELAYS_FILE="${STUB_DIR}/stub-claude-report-delays"
REPORT_DELAY_S=0
if [[ -f "${STUB_DELAYS_FILE}" ]]; then
    while IFS=$'\t' read -r sel_delay sel_dir; do
        [[ "${sel_dir}" == "${REALCWD}" ]] && REPORT_DELAY_S="${sel_delay}"
    done < "${STUB_DELAYS_FILE}"
fi
if [[ ! "${REPORT_DELAY_S}" =~ ^[0-9]+$ ]]; then
    printf 'stub-claude: report-in delay %q set for %s is not a whole number of seconds; no delay\n' \
        "${REPORT_DELAY_S}" "${REALCWD}" >&2
    REPORT_DELAY_S=0
fi
REPORT_DELAY_S=$(( 10#${REPORT_DELAY_S} ))

# ---------------------------------------------------------------------------
# Registered hooks. HOOK_ARGV_JQ emits, for each `"type": "command"` entry of
# event $ev in every group, the entry's argv length and then its argv
# elements, each NUL-terminated. HOOK_FILE holds jq's output while it is read
# into the event's array, and later the payload a hook reads on stdin; it lives
# outside the transcript directory.
# ---------------------------------------------------------------------------
# shellcheck disable=SC2016 # $s and $ev are jq variables, not shell ones.
HOOK_ARGV_JQ='
  $s | objects | .hooks | objects | .[$ev] | arrays | .[]
  | objects | .hooks | arrays | .[]
  | objects | select(.type == "command" and (.command | type) == "string")
  | if (.args | type) == "array"
    then [.command] + [.args[] | tostring]
    else [.command | splits("[ \t\n]+") | select(length > 0)]
    end
  | select(length > 0)
  | "\(length)\u0000" + (map(. + "\u0000") | join(""))
'
HOOK_FILE="${TMPDIR:-/tmp}/stub-claude-hook-$$"
START_HOOKS=()
END_HOOKS=()
PROMPT_HOOKS=()
STOP_HOOKS=()
PERMISSION_HOOKS=()
WAKE_HOOKS=()
COVERED=0
# Covered-only diagnostic journal. Each process appends at most one fixed,
# bounded record. Failures are silent and never affect the worker's status.
# A fatal signal or uncaught failure has no stub-assigned cause. The EXIT
# trap cannot identify a signal, and must leave its default disposition alone.
STUB_EXIT_CAUSE=exit-unattributed
STUB_EXIT_RECORDED=0
STUB_EXIT_HASH=""
stub_record_exit() {
    (( ${COVERED:-0} && BASHPID == $$ && ! STUB_EXIT_RECORDED )) || return 0
    STUB_EXIT_RECORDED=1
    [[ "${STUB_EXIT_HASH}" =~ ^[a-f0-9]{64}$ ]] || return 0
    local file="${STUB_DIR}/stub-claude-exits.jsonl" record
    [[ ! -L "${file}" && ( ! -e "${file}" || -f "${file}" ) ]] || return 0
    printf -v record '{"cause":"%s","pid":%s,"session_hash":"%s","at":"%s"}\n' \
        "${STUB_EXIT_CAUSE}" "$$" "${STUB_EXIT_HASH}" "${EPOCHREALTIME}"
    # Never read or use command substitution in EXIT: bash 5.1's still-armed
    # read -t alarm can longjmp out of the trap through any bash zread caller.
    local barrier="${STUB_DIR}/stub-claude-exit-barrier.$$" lock_status
    if [[ -f "${barrier}" && ! -L "${barrier}" ]]; then
        # The pty signal control holds the journal through this real timeout,
        # beyond the read alarm. Retry only after its unlock acknowledgement;
        # no append deadline may race the driver's release. Other callers
        # retain the single bounded attempt below.
        { /usr/bin/flock -E 75 -w 0.2 -x 9; } 9>> "${file}" 2>/dev/null
        lock_status=$?
        (( lock_status == 75 )) || return 0
        printf 'ready\n' > "${barrier}.ready" 2>/dev/null || return 0
        # Outlast the driver's one-second signal-to-exit bound: only that
        # bound may reject a late release. On failure the driver kills Bash;
        # this read-only child also ends on its own if the driver disappears.
        python3 -I -c 'import os, stat, sys, time
deadline = time.monotonic() + 2
while time.monotonic() < deadline:
    try:
        if stat.S_ISREG(os.lstat(sys.argv[1]).st_mode):
            sys.exit(0)
    except FileNotFoundError:
        pass
    time.sleep(0.002)
sys.exit(1)' "${barrier}.released" 2>/dev/null || return 0
    fi
    { /usr/bin/flock -w 0.2 -x 9 &&
        python3 -I -c 'import os, sys
if os.fstat(9).st_size <= 65280:
    os.write(9, sys.argv[1].encode("ascii"))' "${record}";
    } 9>> "${file}" 2>/dev/null || true
}
stub_self_exit() {
    if (( ${COVERED:-0} )); then STUB_EXIT_CAUSE="self-exit:$1"; fi
    exit "$2"
}
stub_arm_exit_record() {
    STUB_EXIT_HASH="$(printf '%s' "${SESSION_ID}" | sha256sum)"
    STUB_EXIT_HASH="${STUB_EXIT_HASH%% *}"
    trap 'stub_record_exit' EXIT
}

WAKE_PATHS=()
declare -A WAKE_MTIMES=()
# One asynchronous firing per path; offsets keep its hook groups sequential.
declare -A WAKE_PIDS=() WAKE_OFFSETS=() WAKE_FILES=()
WAKE_SEQUENCE=0
CAPTURE_START=0
COVERED_TAKING=0
MATCHER_POLL_DELAY_MS=-1
# Test-73 opts into timing evidence for either watch registration route.
record_wake_watch() {
    local path="$1" route="$2" delay="$3" started="${4:-}" exited="${5:-}" registered="${EPOCHREALTIME}"
    jq -nc --arg instance "${AGENT_DIRECTOR_INSTANCE_ID:-}" --arg session "${SESSION_ID}" \
        --argjson pid "$$" --arg path "${path}" --arg route "${route}" --arg started "${started}" --arg exited "${exited}" \
        --arg registered "${registered}" --argjson delay "${delay}" \
        '{instance_id:$instance,session_id:$session,pid:$pid,path:$path,route:$route,delay_ms:$delay,
          hook_start_ms:(if $started == "" then null else ($started|tonumber)*1000 end),
          hook_exit_ms:(if $exited == "" then null else ($exited|tonumber)*1000 end),
          watch_registered_ms:(($registered|tonumber)*1000)}' \
        >> "${STUB_DIR}/stub-claude-watches.jsonl" || stub_self_exit fixture-io 1
}
register_matcher_wakes() {
    local path
    # AD's watch-only entries name literal absolute paths, not delivering
    # commands. Observe them before SessionStart can make its single touch.
    while IFS= read -r -d '' path; do
        [[ ! -v 'WAKE_MTIMES[${path}]' ]] || continue
        WAKE_PATHS+=("${path}")
        WAKE_MTIMES["${path}"]="$(stat -c '%y' -- "${path}" 2>/dev/null)" || WAKE_MTIMES["${path}"]=""
        if [[ -f "${STUB_DIR}/stub-claude-watch-delay-ms" ]]; then
            IFS= read -r MATCHER_POLL_DELAY_MS < "${STUB_DIR}/stub-claude-watch-delay-ms" || stub_self_exit watch-delay 1
            [[ "${MATCHER_POLL_DELAY_MS}" =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( MATCHER_POLL_DELAY_MS <= 500 )) || stub_self_exit watch-delay 1
            record_wake_watch "${path}" settings-matcher "${MATCHER_POLL_DELAY_MS}"
        fi
    done < <(jq -nj --argjson s "${SETTINGS_JSON}" '
        [$s.hooks.FileChanged[]? | select(.hooks == []) | .matcher |
          select(type == "string" and startswith("/"))] | unique[] | . + "\u0000"' 2>/dev/null)
}
# Test 76's uncovered exit-on-pause worker uses the registered state hooks
# too. Its opt-in must fail at startup rather than silently publish no state.
if [[ "${MODE}" == "${MODE_EXIT_ON_PAUSE}" && -f "${STUB_DIR}/stub-claude-shutdown-draft" ]]; then
    [[ -n "${SETTINGS_JSON}" ]] || stub_self_exit hook-settings 1
fi
if [[ -n "${SETTINGS_JSON}" ]]; then
    if jq -nj --argjson s "${SETTINGS_JSON}" --arg ev SessionStart \
        "${HOOK_ARGV_JQ}" > "${HOOK_FILE}" 2>/dev/null; then
        mapfile -d '' -t START_HOOKS < "${HOOK_FILE}"
    fi
    if jq -nj --argjson s "${SETTINGS_JSON}" --arg ev SessionEnd \
        "${HOOK_ARGV_JQ}" > "${HOOK_FILE}" 2>/dev/null; then
        mapfile -d '' -t END_HOOKS < "${HOOK_FILE}"
    fi
    if jq -nj --argjson s "${SETTINGS_JSON}" --arg ev FileChanged "${HOOK_ARGV_JQ}" > "${HOOK_FILE}" 2>/dev/null; then
        mapfile -d '' -t WAKE_HOOKS < "${HOOK_FILE}"
    fi
    if (( ${#WAKE_HOOKS[@]} > 0 )); then
        COVERED=1
        stub_arm_exit_record
        register_matcher_wakes
    fi
    if (( COVERED )) || [[ "${MODE}" == "${MODE_EXIT_ON_PAUSE}" && -f "${STUB_DIR}/stub-claude-shutdown-draft" ]]; then
        for event in UserPromptSubmit Stop; do
            jq -nj --argjson s "${SETTINGS_JSON}" --arg ev "${event}" "${HOOK_ARGV_JQ}" > "${HOOK_FILE}" || stub_self_exit hook-settings 1
            case "${event}" in
                UserPromptSubmit) mapfile -d '' -t PROMPT_HOOKS < "${HOOK_FILE}" ;;
                Stop) mapfile -d '' -t STOP_HOOKS < "${HOOK_FILE}" ;;
            esac
        done
        (( ${#PROMPT_HOOKS[@]} > 0 && ${#STOP_HOOKS[@]} > 0 )) || stub_self_exit hook-settings 1
    fi
    if [[ "${MODE}" == "${MODE_DISPLAYED_STATES}" ]]; then
        for event in UserPromptSubmit Stop PermissionRequest; do
            jq -nj --argjson s "${SETTINGS_JSON}" --arg ev "${event}" "${HOOK_ARGV_JQ}" > "${HOOK_FILE}" || stub_self_exit hook-settings 1
            case "${event}" in
                UserPromptSubmit) mapfile -d '' -t PROMPT_HOOKS < "${HOOK_FILE}" ;;
                Stop) mapfile -d '' -t STOP_HOOKS < "${HOOK_FILE}" ;;
                PermissionRequest) mapfile -d '' -t PERMISSION_HOOKS < "${HOOK_FILE}" ;;
            esac
        done
        (( ${#PROMPT_HOOKS[@]} > 0 && ${#STOP_HOOKS[@]} > 0 && ${#PERMISSION_HOOKS[@]} > 0 )) || stub_self_exit hook-settings 1
    fi
    rm -f "${HOOK_FILE}"
fi

SENTINEL="__CSCB_TEST_EXIT__"

# fire_hooks <len> <argv…> [<len> <argv…> …]
# Runs each argv as a direct child of this process, one after another, with
# HOOK_FILE on stdin. A hook's exit status is not acted on.
fire_hooks() {
    local n watch_delay=-1 hook_started='' hook_exited='' delay_seconds hook_rc
    while (( $# > 0 )); do
        n="$1"
        shift
        if [[ ! "${n}" =~ ^[0-9]+$ ]] || (( n < 1 || n > $# )); then
            return 0
        fi
        if (( ${CAPTURE_START:-0} )); then
            # Preserve the legacy test-73 delayed-registration/retry probe.
            # Matcher watches already have their setup baseline and are never
            # reset here, even if SessionStart also supplies the same path.
            if [[ -n "${STUB_DIR:-}" && -f "${STUB_DIR:-}/stub-claude-watch-delay-ms" ]]; then
                IFS= read -r watch_delay < "${STUB_DIR}/stub-claude-watch-delay-ms" || stub_self_exit watch-delay 1
                [[ "${watch_delay}" =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( watch_delay <= 500 )) || stub_self_exit watch-delay 1
                hook_started="${EPOCHREALTIME}"
            fi
            "${@:1:n}" < "${HOOK_FILE}" > "${HOOK_FILE}.out" 2>/dev/null
            hook_rc=$?
            hook_exited="${EPOCHREALTIME}"
            # SessionStart can refire. Merge its paths without resetting mtime
            # observations, so a refire cannot deliver the same wake twice.
            local path
            while IFS= read -r -d '' path; do
                [[ -n "${path}" ]] || continue
                if [[ ! -v 'WAKE_MTIMES[${path}]' ]]; then
                    WAKE_PATHS+=("${path}")
                    WAKE_MTIMES["${path}"]=""
                    if (( watch_delay >= 0 )); then
                        printf -v delay_seconds '0.%03d' "${watch_delay}"
                        sleep "${delay_seconds}"
                        WAKE_MTIMES["${path}"]="$(stat -c '%y' -- "${path}" 2>/dev/null)" || stub_self_exit watch-stat 1
                        record_wake_watch "${path}" session-start "${watch_delay}" "${hook_started}" "${hook_exited}"
                    fi
                fi
            done < <(jq -sj '[.[] | .hookSpecificOutput.watchPaths[]? | select(type == "string")] | unique[] | . + "\u0000"' "${HOOK_FILE}.out" 2>/dev/null)
            rm -f "${HOOK_FILE}.out"
        else
            "${@:1:n}" < "${HOOK_FILE}" >/dev/null 2>&1
            hook_rc=$?
        fi
        if (( ${REPORT_BARRIER_ACTIVE:-0} && hook_rc != 0 )); then stub_self_exit report-barrier-hook 1; fi
        shift "${n}"
    done
}

fire_session_start() {
    ensure_transcript
    CAPTURE_START="${COVERED:-0}"
    if (( ${#START_HOOKS[@]} > 0 )); then
        printf '{"hook_event_name":"SessionStart","session_id":"%s","cwd":"%s","transcript_path":"%s","source":"startup"}\n' \
            "${SESSION_ID}" "${REALCWD}" "${TRANSCRIPT}" > "${HOOK_FILE}" \
            && fire_hooks "${START_HOOKS[@]}"
        rm -f "${HOOK_FILE}"
    fi
    CAPTURE_START=0
}

# Test 24 opts in to passive metadata only. No raw input, settings, hook argv
# or environment values are recorded; a missed/contended record stays unknown.
stub_lifecycle_record() {
    [[ -n "${STUB_DIR:-}" ]] || return 0
    [[ -f "${STUB_DIR}/stub-claude-lifecycle-diagnostics" && ! -L "${STUB_DIR}/stub-claude-lifecycle-diagnostics" ]] || return 0
    local event="$1" input_hash="" input_bytes=0 session_hash identity record file="${STUB_DIR}/stub-claude-lifecycle.jsonl"
    [[ ! -L "${file}" && ( ! -e "${file}" || -f "${file}" ) ]] || return 0
    identity="${AGENT_DIRECTOR_INSTANCE_ID:-}"
    [[ "${identity}" =~ ^cscb_[a-zA-Z0-9_]{1,100}$ ]] || identity=unavailable
    session_hash="$(printf '%s' "${SESSION_ID}" | sha256sum)" || return 0
    session_hash="${session_hash%% *}"
    if (( $# > 1 )); then
        input_hash="$(printf '%s' "$2" | sha256sum)" || return 0
        input_hash="${input_hash%% *}"
        local LC_ALL=C
        input_bytes=${#2}
    fi
    record="$(jq -nc --arg event "${event}" --arg id "${identity}" --arg session_hash "${session_hash}" \
        --arg input_hash "${input_hash}" --argjson bytes "${input_bytes}" --argjson pid "$$" --arg at "${EPOCHREALTIME}" \
        '{event:$event,instance_id:$id,pid:$pid,session_hash:$session_hash,at:$at,input_sha256:$input_hash,input_bytes:$bytes}')" || return 0
    { /usr/bin/flock -n -x 9 && python3 -I -c 'import os,sys
if os.fstat(9).st_size <= 65280: os.write(9,sys.argv[1].encode("ascii")+b"\n")' "${record}"; } \
        9>> "${file}" 2>/dev/null || true
    return 0
}

fire_session_end() {
    if (( ${#END_HOOKS[@]} > 0 )); then
        stub_lifecycle_record session-end-dispatched
        printf '{"hook_event_name":"SessionEnd","session_id":"%s","cwd":"%s","transcript_path":"%s","reason":"exit"}\n' \
            "${SESSION_ID}" "${REALCWD}" "${TRANSCRIPT}" > "${HOOK_FILE}" \
            && fire_hooks "${END_HOOKS[@]}"
        stub_lifecycle_record session-end-returned
        rm -f "${HOOK_FILE}"
    fi
}

# Opt-in registered-hook controls. No AD state is written or fabricated. The
# hook executable remains a direct child of the tracked stub (including each
# background PermissionRequest), so AD's process/session gate still applies.
# Controls are private files keyed by the actual SessionStart session UUID.
DISPLAY_CONTROL="${STUB_DIR}/stub-claude-hooks.${SESSION_ID}"
DISPLAY_RECORD="${DISPLAY_CONTROL}.jsonl"
DISPLAY_NEXT=0
# Covered reconnect resumes this conversation after a keyless pause. Controls
# belong to the conversation, so never replay its consumed prefix in a new PID.
# The legacy route keeps its original per-process cursor and file I/O.
DISPLAY_CURSOR="${DISPLAY_CONTROL}.cursor"
# Test 74 opts this private stub installation into conversation-owned controls
# across both delivery directions. Ordinary legacy fixtures keep their cursor.
# Covered resumes keep their own rule; the opt-in adds only the uncovered case.
DISPLAY_PERSIST_CURSOR="${COVERED}"
if [[ -f "${STUB_DIR}/stub-claude-switch-cursor" ]]; then DISPLAY_PERSIST_CURSOR=1; fi
if [[ -n "${RESUME_SID}" ]] && { { (( COVERED )) && [[ -e "${DISPLAY_CONTROL}" || -e "${DISPLAY_CURSOR}" ]]; } \
    || { (( DISPLAY_PERSIST_CURSOR )) && [[ "${MODE}" == "${MODE_DISPLAYED_STATES}" && -f "${DISPLAY_CURSOR}" ]]; }; }; then
    [[ -f "${DISPLAY_CONTROL}" && -f "${DISPLAY_CURSOR}" ]] || stub_self_exit cursor 1
    mapfile -t cursor_lines < "${DISPLAY_CURSOR}"
    (( ${#cursor_lines[@]} == 1 )) && [[ "${cursor_lines[0]}" =~ ^(0|[1-9][0-9]{0,8})$ ]] || stub_self_exit cursor 1
    DISPLAY_NEXT="${cursor_lines[0]}"
fi
DISPLAY_TEXT=""
DISPLAY_TEXT_HASH=""
DISPLAY_TEXT_WAKE=""
DISPLAY_PENDING_TEXTS=()
DISPLAY_PENDING_HASHES=()
DISPLAY_BATCH_HASHES=()
# 1 between `receipt-only` and `stop`: the receipt written, Stop not yet fired.
DISPLAY_STOP_DUE=0
DISPLAY_AGENT_ID=""
declare -A DISPLAY_HOOK_PIDS=()
display_record() {
    jq -nc --arg command "$1" --arg event "$2" --arg instance "${AGENT_DIRECTOR_INSTANCE_ID:-}" \
        --arg session "${SESSION_ID}" --argjson pid "${3:-$$}" --arg at "${EPOCHREALTIME}" --arg hash "${4:-${DISPLAY_TEXT_HASH:-}}" \
        --arg wake "${COVERED_PROMPT_ID:-${DISPLAY_TEXT_WAKE:-}}" \
        '{command:$command,event:$event,instance_id:$instance,session_id:$session,pid:$pid,at:$at} +
         (if $hash == "" then {} else {text_hash:$hash} end) +
         (if $wake == "" then {} else {wake_id:$wake} end)' >> "${DISPLAY_RECORD}"
}
display_payload() {
    jq -nc --arg event "$1" --arg session "${SESSION_ID}" --arg cwd "${REALCWD}" --arg path "${TRANSCRIPT}" --arg marker "${2:-}" --arg agent "${DISPLAY_AGENT_ID:-}" \
        '{hook_event_name:$event,session_id:$session,cwd:$cwd,transcript_path:$path,tool_name:"Bash",tool_input:{command:("printf fixture-"+$marker)}} +
         (if $event == "PermissionRequest" and $agent != "" then {agent_id:$agent} else {} end)' > "${HOOK_FILE}"
}
display_controls() {
    [[ -f "${DISPLAY_CONTROL}" ]] || return 0
    local commands=() command index token n pid receipt_hash
    # Consume only newline-terminated controls; an append in progress must
    # never advance DISPLAY_NEXT past a partial identity.
    while IFS= read -r command; do commands+=("${command}"); done < "${DISPLAY_CONTROL}"
    if (( ${DISPLAY_PERSIST_CURSOR:-0} )); then
        (( DISPLAY_NEXT <= ${#commands[@]} )) || stub_self_exit cursor 1
    fi
    while (( DISPLAY_NEXT < ${#commands[@]} )); do
        index="${DISPLAY_NEXT}"
        DISPLAY_NEXT=$(( DISPLAY_NEXT + 1 ))
        command="${commands[index]}"
        if (( ${DISPLAY_PERSIST_CURSOR:-0} )); then
            # Publish consumption before a hook can expose waiting and permit
            # conditional pause. Atomic replacement retains a complete cursor
            # even when SIGTERM lands here; receipt proof still needs its record.
            printf '%s\n' "${DISPLAY_NEXT}" > "${DISPLAY_CURSOR}.$$" &&
                mv -f -- "${DISPLAY_CURSOR}.$$" "${DISPLAY_CURSOR}" || stub_self_exit cursor 1
        fi
        case "${command}" in
            draft-snapshot)
                # Test 76's append-accurate shell composer, never a native TUI
                # observation. Record hashes/length only, including partial text.
                [[ -f "${STUB_DIR}/stub-claude-shutdown-draft" ]] || stub_self_exit control 1
                stub_lifecycle_record draft-snapshot "${composer}"
                ;;
            working)
                # A registered-hook state fixture, not native input or a
                # receipt. Used by the legacy normalization-only consumer.
                DISPLAY_STOP_DUE=1
                display_payload UserPromptSubmit
                fire_hooks "${PROMPT_HOOKS[@]}"
                display_record "${command}" UserPromptSubmit
                ;;
            term-resistant)
                # Explicit owned shutdown fault. Publish only after TERM is
                # ignored; no STOP/CONT assumption or AD response substitute.
                trap '' TERM
                display_record "${command}" none
                ;;
            term-normal)
                trap - TERM
                display_record "${command}" none
                ;;
            subagent)
                DISPLAY_AGENT_ID="fixture-background-subagent"
                display_record "${command}" none
                ;;
            main-agent)
                DISPLAY_AGENT_ID=""
                display_record "${command}" none
                ;;
            receipt|receipt:*)
                [[ -n "${DISPLAY_TEXT}" ]] || stub_self_exit control 1
                if [[ "${command}" != receipt && "${command}" != "receipt:${DISPLAY_TEXT_HASH}" ]]; then
                    display_record receipt-mismatch none
                    stub_self_exit receipt-mismatch 1
                fi
                command=receipt
                receipt_hash="${DISPLAY_TEXT_HASH}"
                append_user_receipt "${DISPLAY_TEXT}"
                if [[ -n "${DISPLAY_PENDING_TEXTS[0]:-}" ]]; then
                    DISPLAY_TEXT="${DISPLAY_PENDING_TEXTS[0]}"; DISPLAY_TEXT_HASH="${DISPLAY_PENDING_HASHES[0]}"
                    DISPLAY_PENDING_TEXTS=("${DISPLAY_PENDING_TEXTS[@]:1}"); DISPLAY_PENDING_HASHES=("${DISPLAY_PENDING_HASHES[@]:1}")
                else DISPLAY_TEXT=""; fi
                if [[ -n "${DISPLAY_TEXT}" ]]; then
                    # One prompt contains all Messages in the wake. Keep the
                    # turn open until every member has its exact receipt.
                    DISPLAY_STOP_DUE=1
                    display_record receipt-only none "$$" "${receipt_hash}"
                else
                    DISPLAY_STOP_DUE=0
                    display_payload Stop
                    fire_hooks "${STOP_HOOKS[@]}"
                    display_record "${command}" Stop "$$" "${receipt_hash}"
                fi
                ;;
            receipt-only)
                [[ -n "${DISPLAY_TEXT}" ]] || stub_self_exit control 1
                receipt_hash="${DISPLAY_TEXT_HASH}"
                append_user_receipt "${DISPLAY_TEXT}"
                if [[ -n "${DISPLAY_PENDING_TEXTS[0]:-}" ]]; then
                    DISPLAY_TEXT="${DISPLAY_PENDING_TEXTS[0]}"; DISPLAY_TEXT_HASH="${DISPLAY_PENDING_HASHES[0]}"
                    DISPLAY_PENDING_TEXTS=("${DISPLAY_PENDING_TEXTS[@]:1}"); DISPLAY_PENDING_HASHES=("${DISPLAY_PENDING_HASHES[@]:1}")
                else DISPLAY_TEXT=""; fi
                DISPLAY_STOP_DUE=1
                display_record "${command}" none "$$" "${receipt_hash}"
                ;;
            stop)
                # An explicit Stop cannot skip an unreceipted batch member.
                [[ -z "${DISPLAY_TEXT_WAKE:-}" || -z "${DISPLAY_TEXT:-}" ]] || stub_self_exit control 1
                if (( DISPLAY_STOP_DUE != 1 )) && [[ -z "${DISPLAY_AGENT_ID:-}" || -z "${DISPLAY_HOOK_PIDS[1]:-}" ]]; then stub_self_exit control 1; fi
                DISPLAY_STOP_DUE=0
                display_payload Stop
                if [[ -f "${STUB_DIR}/stub-claude-shutdown-draft" ]]; then
                    display_record shutdown-waiting-hook-start Stop
                fi
                fire_hooks "${STOP_HOOKS[@]}"
                display_record "${command}" Stop
                ;;
            permission-1|permission-2)
                token="${command#permission-}"
                [[ -z "${DISPLAY_HOOK_PIDS[${token}]:-}" ]] || stub_self_exit control 1
                display_payload PermissionRequest "${token}"
                # Exactly one registered AD command; refuse an unexpected
                # registration instead of running a different hook topology.
                n="${PERMISSION_HOOKS[0]}"
                (( n + 1 == ${#PERMISSION_HOOKS[@]} )) || stub_self_exit control 1
                "${PERMISSION_HOOKS[@]:1:n}" < "${HOOK_FILE}" > "${DISPLAY_CONTROL}.${token}.out" 2> "${DISPLAY_CONTROL}.${token}.err" &
                pid=$!
                DISPLAY_HOOK_PIDS["${token}"]="${pid}"
                display_record "${command}" PermissionRequest "${pid}"
                ;;
            complete-1|complete-2)
                token="${command#complete-}"
                pid="${DISPLAY_HOOK_PIDS[${token}]:-}"
                [[ -n "${pid}" ]] || stub_self_exit control 1
                # The allowed fixture tool's turn ends only after this
                # registered hook has returned its decision; AD, through the
                # registered Stop, alone decides the row's next state.
                wait "${pid}" || stub_self_exit control 1
                unset 'DISPLAY_HOOK_PIDS['"${token}"']'
                display_payload Stop
                fire_hooks "${STOP_HOOKS[@]}"
                display_record "${command}" Stop "${pid}"
                ;;
            fallback-1|fallback-2)
                token="${command#fallback-}"
                pid="${DISPLAY_HOOK_PIDS[${token}]:-}"
                [[ -n "${pid}" ]] || stub_self_exit control 1
                # End only this fixture's outstanding registered hook. AD's
                # next real read must independently confirm fallen_back.
                kill -TERM "${pid}" || stub_self_exit control 1
                wait "${pid}" 2>/dev/null || true
                unset 'DISPLAY_HOOK_PIDS['"${token}"']'
                display_record "${command}" hook-exited "${pid}"
                ;;
            *) stub_self_exit control 1 ;;
        esac
    done
}

# ---------------------------------------------------------------------------
# Dialogs
# ---------------------------------------------------------------------------

# Pending fixture controlled by a human/harness Enter. It contains no native UI.
print_manual_start() {
    printf 'Waiting for operator\n'
}

clear_manual_start() {
    printf '\033[H\033[2J\033[3J'
}

# ---------------------------------------------------------------------------
# Clock
# ---------------------------------------------------------------------------

# Set NOW_MS to the time now, in milliseconds since the epoch.
now_ms() {
    local us="${EPOCHREALTIME//[!0-9]/}"
    NOW_MS=$(( 10#${us} / 1000 ))
}

# ---------------------------------------------------------------------------
# The SessionStart re-fire
# ---------------------------------------------------------------------------

# agent-director's default pending grace period, in seconds.
DEFAULT_PENDING_GRACE_S=60
# The re-fire's period, in milliseconds.
REFIRE_PERIOD_MS=2000

# The program the first registered SessionStart entry names: status reads
# run it directly. write_stop_line maps its versioned or older path to the
# fmk shim log; a versioned executable's own directory holds no shim log.
STATUS_BIN="${START_HOOKS[1]:-}"
STATUS_OUT="${TMPDIR:-/tmp}/stub-claude-status-$$"
REFIRE_ON=0
NEXT_TICK_MS=0

# Set GRACE_S to G (see the header).
read_grace() {
    local file="${HOME}/.config/agent-director/config.toml" v=""
    # Deliberate pre-0.12 worker contract: the registered old hook selects
    # the old config layout, just as it selects the old status flag below.
    # A binary swap after migration keeps the installed hook's current layout.
    case "${STATUS_BIN}" in
        */.agent-director/bin/*) file="${HOME}/.agent-director/config.toml" ;;
    esac
    GRACE_S="${DEFAULT_PENDING_GRACE_S}"
    [[ -f "${file}" ]] || return 0
    v="$(awk '
        /^[[:space:]]*\[/ {
            t = $0
            sub(/#.*/, "", t)
            gsub(/[[:space:]]/, "", t)
            intmux = (t == "[tmux]")
            next
        }
        intmux && /^[[:space:]]*pending_grace_seconds[[:space:]]*=/ {
            v = $0
            sub(/^[^=]*=[[:space:]]*/, "", v)
            sub(/[[:space:]]*(#.*)?$/, "", v)
            print v
            exit
        }
    ' "${file}" 2> /dev/null)"
    if [[ "${v}" =~ ^[0-9]+$ ]] && (( 10#${v} > 0 )); then
        GRACE_S=$(( 10#${v} ))
    fi
}

# write_stop_line <instance id> <why…>: the one stop line (see the header).
write_stop_line() {
    local id="$1" words="" parent='?' line log
    shift
    local reason=(stub-claude stopped re-firing SessionStart for instance "${id}:" "$@")
    local parent_argv=()
    printf -v words '%q ' "${reason[@]}"
    words="${words% }"
    if mapfile -d '' -t parent_argv 2> /dev/null < "/proc/${PPID}/cmdline" \
        && (( ${#parent_argv[@]} > 0 )); then
        printf -v parent '%q ' "${parent_argv[@]}"
        parent="${parent% }"
    fi
    printf -v line 'stop\t%s\t%s\t%s\t%s\t%s' \
        "${EPOCHREALTIME/,/.}" "$$" "${PPID}" "${parent}" "${words}"
    log=""
    # Versioned AD captures its immutable executable in hook commands. The
    # harness log still lives beside the entry shim in bin/.
    if [[ "${STATUS_BIN}" =~ ^(.*/\.config/agent-director)/versions/[0-9a-f]{64}/agent-director$ ]]; then
        log="${BASH_REMATCH[1]}/bin/agent-director-shim.log"
    elif [[ "${STATUS_BIN}" == */* ]]; then
        log="${STATUS_BIN%/*}/agent-director-shim.log"
    fi
    if [[ -n "${log}" && -f "${log}" ]] \
        && { /usr/bin/flock -x 9 && printf '%s\n' "${line}" >&9; } 9>> "${log}"; then
        return 0
    fi
    printf '%s\n' "${line}" >&2
}

stop_refire() {
    REFIRE_ON=0
    rm -f "${STATUS_OUT}" "${STATUS_OUT}.err"
}

# One tick: read the row, then re-fire, stop silently, or stop with the
# stop line.
refire_tick() {
    local id="${AGENT_DIRECTOR_INSTANCE_ID:-}" flag=--instance-id rc=0 parsed state launch launch_ms
    # Deliberate pre-0.12 worker contract: the old hook binary lives in the
    # old install layout and accepts only the old status flag. The worker id
    # environment variable itself did not change between these releases.
    case "${STATUS_BIN}" in
        */.agent-director/bin/*) flag=--claude-instance-id ;;
    esac
    if [[ -z "${id}" ]]; then
        stop_refire
        write_stop_line - AGENT_DIRECTOR_INSTANCE_ID is unset or empty
        return 0
    fi
    "${STATUS_BIN}" status "${flag}" "${id}" > "${STATUS_OUT}" 2> "${STATUS_OUT}.err" || rc=$?
    if (( rc != 0 )); then
        stop_refire
        write_stop_line "${id}" the status read exited "${rc}"
        return 0
    fi
    parsed="$(jq -r 'if type == "object" and (.state | type) == "string"
                     then [.state, (.launch_started_at // "" | tostring)] | @tsv
                     else empty end' "${STATUS_OUT}" 2> /dev/null)"
    if [[ -z "${parsed}" || "${parsed}" == *$'\n'* ]]; then
        stop_refire
        write_stop_line "${id}" the status read printed no status object
        return 0
    fi
    IFS=$'\t' read -r state launch <<< "${parsed}"
    if [[ "${state}" != pending ]]; then
        stop_refire
        return 0
    fi
    if [[ -z "${launch}" ]]; then
        stop_refire
        write_stop_line "${id}" the row reads pending with no launch start
        return 0
    fi
    if ! launch_ms="$(date -u -d "${launch}" +%s%3N 2> /dev/null)" || [[ ! "${launch_ms}" =~ ^[0-9]+$ ]]; then
        stop_refire
        write_stop_line "${id}" the status read gave a launch start that is not a time: "${launch}"
        return 0
    fi
    read_grace
    now_ms
    if (( NOW_MS >= 10#${launch_ms} + GRACE_S * 1000 )); then
        stop_refire
        return 0
    fi
    fire_session_start
}

start_refire() {
    (( ${#START_HOOKS[@]} > 0 )) || return 0
    REFIRE_ON=1
    now_ms
    NEXT_TICK_MS=$(( NOW_MS + REFIRE_PERIOD_MS ))
}

# ---------------------------------------------------------------------------
# The MCP session
# ---------------------------------------------------------------------------

MCP_CLIENT="${STUB_DIR}/stub-mcp-session.ts"
MCP_LOG="${STUB_DIR}/stub-mcp-session.log"
MCP_PID=""

mcp_session_running() {
    [[ -n "${MCP_PID}" ]] && kill -0 "${MCP_PID}" 2> /dev/null
}

open_mcp_session() {
    local bun_bin
    [[ -f "${MCP_CLIENT}" && -n "${MCP_CONFIG}" ]] || return 0
    mcp_session_running && return 0
    if [[ -n "${MCP_PID}" ]]; then
        wait "${MCP_PID}" 2> /dev/null
        MCP_PID=""
    fi
    bun_bin="$(command -v bun 2> /dev/null)" || {
        printf 'stub-claude[%s]: no bun on PATH; no MCP session opened\n' "$$" >> "${MCP_LOG}" 2> /dev/null
        return 0
    }
    "${bun_bin}" "${MCP_CLIENT}" "${MCP_CONFIG}" "${REALCWD}" < /dev/null >> "${MCP_LOG}" 2>&1 &
    MCP_PID=$!
}

# How long `/mcp reconnect` waits for a still-running client to end on
# SIGTERM before it sends SIGKILL, in tenths of a second.
MCP_END_WAIT_TENTHS=30

# reconnect_mcp_session: `/mcp reconnect`: end the client if one still runs
# (SIGTERM; SIGKILL when it has not ended within MCP_END_WAIT_TENTHS), reap
# it, then open a new session.
reconnect_mcp_session() {
    local i
    if mcp_session_running; then
        kill -TERM "${MCP_PID}" 2> /dev/null
        for (( i = 0; i < MCP_END_WAIT_TENTHS; i++ )); do
            mcp_session_running || break
            sleep 0.1
        done
        if mcp_session_running; then
            kill -KILL "${MCP_PID}" 2> /dev/null
        fi
        wait "${MCP_PID}" 2> /dev/null
        MCP_PID=""
    fi
    open_mcp_session
}

close_mcp_session() {
    if mcp_session_running; then
        kill -TERM "${MCP_PID}" 2> /dev/null
    fi
}

KEY_READER_PID=""
close_key_reader() {
    if [[ -n "${KEY_READER_PID}" ]]; then
        kill "${KEY_READER_PID}" 2> /dev/null || true
        wait "${KEY_READER_PID}" 2> /dev/null || true
    fi
}

trap 'close_key_reader; close_mcp_session; rm -f "${HOOK_FILE}" "${STATUS_OUT}" "${STATUS_OUT}.err"; if (( COVERED )); then stub_record_exit; fi' EXIT

# ---------------------------------------------------------------------------
# Reporting in, and the read loop
# ---------------------------------------------------------------------------

REPORTED=0
AWAITING_ENTER=0
INPUT_LOOP_READY=0
NATIVE_READY_WRITTEN=0
# AD observes this debug marker before typing native input. Publish it only
# after report-in and read-loop initialization; manual-start remains gated.
stub_native_ready() {
    [[ -n "${NATIVE_DEBUG_FILE}" ]] || return 0
    (( REPORTED && INPUT_LOOP_READY && ! NATIVE_READY_WRITTEN )) || return 0
    printf '%s\n' 'Terminal capabilities: stub composer ready' >> "${NATIVE_DEBUG_FILE}" || exit 1
    NATIVE_READY_WRITTEN=1
}
# While the report-in delay runs: when SessionStart is due, in milliseconds
# since the epoch; 0 otherwise.
REPORT_DUE_MS=0

report_in() {
    # Opt-in, launch-owned SessionStart barrier for the settle-window case.
    # Other modes/scenarios take the original path. A resumed conversation
    # gets a different PID, so it cannot replay its predecessor's release.
    local report_barrier=""
    if [[ "${MODE}" == "${MODE_AT_ONCE}" && -f "${STUB_DIR}/stub-claude-report-barrier" ]]; then
        (( ${#START_HOOKS[@]} > 0 )) || stub_self_exit report-barrier-hook 1
        report_barrier="${STUB_DIR}/stub-claude-report-barrier.$$"
        [[ ! -L "${report_barrier}.ready" && ! -e "${report_barrier}.ready" && ! -e "${report_barrier}.release" ]] \
            || stub_self_exit report-barrier 1
        jq -nc --arg instance "${AGENT_DIRECTOR_INSTANCE_ID:-}" --arg session "${SESSION_ID}" --argjson pid "$$" \
            '{instance_id:$instance,session_id:$session,pid:$pid}' > "${report_barrier}.ready.tmp" || stub_self_exit report-barrier 1
        mv "${report_barrier}.ready.tmp" "${report_barrier}.ready" || stub_self_exit report-barrier 1
        local report_deadline=$(( SECONDS + 30 ))
        until [[ -f "${report_barrier}.release" && ! -L "${report_barrier}.release" ]]; do
            (( SECONDS < report_deadline )) || stub_self_exit report-barrier-timeout 1
            sleep 0.02
        done
    fi
    REPORTED=1
    AWAITING_ENTER=0
    REPORT_BARRIER_ACTIVE=0
    [[ -z "${report_barrier}" ]] || REPORT_BARRIER_ACTIVE=1
    fire_session_start
    REPORT_BARRIER_ACTIVE=0
    if [[ -n "${report_barrier}" ]]; then
        printf 'reported\n' > "${report_barrier}.reported" || stub_self_exit report-barrier 1
    fi
    draw_composer
    open_mcp_session
    start_refire
    stub_native_ready
}

# Read raw keys so literal LF belongs to a message; CR or CSI-u Enter submits.
# AD <= 0.20 clears with C-u; AD >= 0.21 clears with C-c and submits with
# CSI-u Enter. Accept both pause sequences.
composer=""
draw_composer() {
    printf '%s\n' 'Listening for channel messages from: server:slack-channel-router'
    printf 'buffer: %s\n' "${composer}"
}

append_user_receipt() {
    local text="$1" uuid timestamp
    TRANSCRIPT_DUE=1
    ensure_transcript
    uuid="$(cat /proc/sys/kernel/random/uuid)"
    timestamp="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"
    jq -nc --arg text "${text}" --arg uuid "${uuid}" --arg session "${SESSION_ID}" --arg timestamp "${timestamp}" \
        '{type:"user",isSidechain:false,origin:{kind:"human"},uuid:$uuid,timestamp:$timestamp,sessionId:$session,message:{role:"user",content:$text}}' \
        >> "${TRANSCRIPT}"
}

# Disable terminal translations before reporting in: a prompt answer may be
# queued as soon as SessionStart fires. Literal LF is text; C-c clears the
# composer instead of signalling the foreground process group.
if [[ -t 0 ]]; then
    stty -icanon -echo -isig -icrnl -inlcr -igncr min 1 time 0
    # Bash's character read re-enables ICRNL and ISIG on a terminal. Read
    # through a pipe so CR stays Enter, LF stays text and C-c stays a byte.
    # The forwarding child reads the original terminal and is reaped on exit.
    exec < <(exec cat)
    KEY_READER_PID=$!
fi

case "${MODE}" in
    "${MODE_MANUAL_START}")
        print_manual_start
        AWAITING_ENTER=1
        ;;
    "${MODE_AT_ONCE}" | "${MODE_TRANSCRIPT_ON_FIRST_MESSAGE}" | "${MODE_LINGER_ON_EXIT}" | "${MODE_EXIT_ON_PAUSE}" | "${MODE_DISPLAYED_STATES}" | "${MODE_SLOW_EXIT}")
        if (( REPORT_DELAY_S > 0 )); then
            printf 'Starting worker\n'
            now_ms
            REPORT_DUE_MS=$(( NOW_MS + REPORT_DELAY_S * 1000 ))
        else
            report_in
        fi
        ;;
    "${MODE_SILENT}")
        ;;
esac

# ---------------------------------------------------------------------------
# Lingering (`linger-on-exit`; see LINGERING)
# ---------------------------------------------------------------------------

# The line agent-director's `pause` types.
PAUSE_EXIT_LINE=/exit
LINGER_MARKER="${STUB_DIR}/stub-claude-lingering.$$"
RELEASED=0

# Mark the stub lingering, end the session, then wait for the release or the
# end of stdin, and exit 0. Never returns.
linger_after_exit() {
    local rc
    trap 'RELEASED=1' USR1
    trap 'close_key_reader; close_mcp_session; rm -f "${HOOK_FILE}" "${STATUS_OUT}" "${STATUS_OUT}.err" "${LINGER_MARKER}"; if (( COVERED )); then stub_record_exit; fi' EXIT
    { printf '%s\n' "${REALCWD}" > "${LINGER_MARKER}.tmp" && mv -f -- "${LINGER_MARKER}.tmp" "${LINGER_MARKER}"; } 2> /dev/null \
        || printf 'stub-claude[%s]: could not write %s\n' "$$" "${LINGER_MARKER}" >&2
    fire_session_end
    stop_refire
    close_mcp_session
    while (( ! RELEASED )); do
        IFS= read -r -t 1 _
        rc=$?
        # A line or a timeout (or the release) goes round again; stdin closed ends it.
        (( rc == 0 || rc > 128 )) || break
    done
    stub_self_exit linger 0
}

# `exit-on-pause`: end the session as Claude Code does on `/exit`: SessionEnd
# (the row reads `ended`) before the MCP session closes, then exit 0. Never
# returns.
exit_on_pause() {
    fire_session_end
    close_mcp_session
    stub_self_exit pause 0
}

# take_in <line>: shared exact take-in for terminal and covered Messages.
take_in() {
    local line="$1"
    if [[ "${line}" == *"${SENTINEL}"* ]]; then
        [[ "${MODE}" == "${MODE_SILENT}" ]] || fire_session_end
        if [[ "${MODE}" == "${MODE_SLOW_EXIT}" ]]; then sleep 3; fi
        stub_self_exit sentinel 0
    fi
    if [[ "${MODE}" == "${MODE_LINGER_ON_EXIT}" && "${line}" == "${PAUSE_EXIT_LINE}" ]] && (( REPORTED )); then
        linger_after_exit
    fi
    if [[ "${MODE}" == "${MODE_EXIT_ON_PAUSE}" && "${line}" == "${PAUSE_EXIT_LINE}" ]] && (( REPORTED )); then
        exit_on_pause
    fi
    # transcript-on-first-message: the first message after reporting in
    # writes the transcript; a slash command (a line starting with `/`, such
    # as `/exit` or `/mcp reconnect`) is no message.
    if (( REPORTED )) && [[ "${line}" =~ [^[:space:]] && ! "${line}" =~ ^[[:space:]]*/ ]]; then
        if [[ "${MODE}" == "${MODE_DISPLAYED_STATES}" ]]; then
            local submitted_hash
            submitted_hash="$(printf '%s' "${line}" | sha256sum)" || stub_self_exit fixture-io 1
            submitted_hash="${submitted_hash%% *}"
            if [[ -n "${DISPLAY_TEXT}" ]] || (( DISPLAY_STOP_DUE )); then
                # Distinct members of this one decoded wake share a prompt.
                # A second terminal input, another wake, or a repeated member
                # still preserves the held identity and fails closed.
                local seen duplicate=0
                for seen in "${DISPLAY_BATCH_HASHES[@]:-}"; do
                    [[ "${seen}" != "${submitted_hash}" ]] || duplicate=1
                done
                if (( ${COVERED_TAKING:-0} && ! duplicate )) && [[ -n "${COVERED_PROMPT_ID:-}" && "${DISPLAY_TEXT_WAKE:-}" == "${COVERED_PROMPT_ID}" ]]; then
                    DISPLAY_PENDING_TEXTS+=("${line}"); DISPLAY_PENDING_HASHES+=("${submitted_hash}")
                    DISPLAY_BATCH_HASHES+=("${submitted_hash}")
                    display_record submitted UserPromptSubmit "$$" "${submitted_hash}"
                    return 0
                fi
                display_record submitted none "$$" "${submitted_hash}"
                stub_self_exit duplicate-held-input 1
            fi
            DISPLAY_TEXT="${line}"
            DISPLAY_TEXT_HASH="${submitted_hash}"
            DISPLAY_TEXT_WAKE="${COVERED_PROMPT_ID:-}"
            DISPLAY_BATCH_HASHES=("${submitted_hash}")
            if (( ! ${COVERED_TAKING:-0} )); then
                display_payload UserPromptSubmit
                fire_hooks "${PROMPT_HOOKS[@]}"
            fi
            display_record submitted UserPromptSubmit
        else
            if (( ${COVERED_TAKING:-0} )) || [[ -f "${STUB_DIR:-}/stub-claude-audit-submissions" ]]; then
                DISPLAY_TEXT_HASH="$(printf '%s' "${line}" | sha256sum)" || stub_self_exit fixture-io 1
                DISPLAY_TEXT_HASH="${DISPLAY_TEXT_HASH%% *}"
                display_record submitted none
            fi
            append_user_receipt "${line}"
            local receipt_rc=$?
            if [[ -f "${STUB_DIR}/stub-claude-shutdown-draft" ]]; then
                # Receipt is immediate; the simulated turn stays working until
                # an explicit Stop control. Server exit must not await it.
                DISPLAY_STOP_DUE=1
                display_payload UserPromptSubmit
                fire_hooks "${PROMPT_HOOKS[@]}"
                display_record shutdown-turn UserPromptSubmit
            fi
            if (( ${COVERED_TAKING:-0} )); then
                (( receipt_rc == 0 )) || stub_self_exit fixture-io 1
                display_record ordinary-receipt none || stub_self_exit fixture-io 1
            fi
            # Metadata-only receipt counter for the dual-path scenario: one
            # record per complete legacy prompt, never per text/Enter call.
            if [[ -n "${STUB_DIR:-}" && -f "${STUB_DIR}/stub-claude-count-prompts" ]]; then
                { /usr/bin/flock -x 9 && printf '%s\t%s\n' "${AGENT_DIRECTOR_INSTANCE_ID:-}" "${SESSION_ID}" >&9; } \
                    9>> "${STUB_DIR}/stub-claude-prompt-receipts" || stub_self_exit fixture-io 1
            fi
        fi
    fi
}

# handle_line <line>: the complete submitted composer (literal LFs retained).
handle_line() {
    local line="$1"
    stub_lifecycle_record input-consumed "${line}"
    take_in "${line}"
    if (( AWAITING_ENTER )); then
        clear_manual_start
        report_in
    elif (( REPORTED )) && [[ "${line}" == '/mcp reconnect' || "${line}" == '/mcp reconnect '?* ]]; then
        reconnect_mcp_session
    fi
}

# AD 4f2b16da, internal/store/busy_send_capabilities.go:247-255 (verbatim):
# var claudeWakeWrapping = BusySendWrapping{
# 	Prefix: "<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\n" +
# 		`Stop hook blocking error from command "FileChanged": `,
# 	Suffix: "\n</system-reminder>",
# 	Escapes: []BusySendEscape{
# 		{Raw: "</system-reminder>", Escaped: "&lt;/system-reminder>"},
# 		{Raw: "</task-notification>", Escaped: `<\/task-notification>`},
# 	},
# }
covered_take_body() {
    local body="$1" escaped prefix suffix count rest separator text i hash
    local messages=()
    # AD's BusySendSeparator/RenderBusySendPromptBody: strip only each exact
    # ordinal separator and the two joining LFs, never trim Message bytes.
    [[ "${body}" =~ ^\[agent-director:\ message\ 1\ of\ ([1-9][0-9]*)\]$'\n' ]] || stub_self_exit malformed-wake 1
    count="${BASH_REMATCH[1]}"
    (( ${#count} < 9 && count <= ${#body} )) || stub_self_exit malformed-wake 1
    prefix="[agent-director: message 1 of ${count}]"$'\n'
    rest="${body#"${prefix}"}"
    for (( i=2; i<=count; i++ )); do
        separator=$'\n\n'"[agent-director: message ${i} of ${count}]"$'\n'
        [[ "${rest}" == *"${separator}"* ]] || stub_self_exit malformed-wake 1
        messages+=("${rest%%"${separator}"*}")
        rest="${rest#*"${separator}"}"
    done
    messages+=("${rest}")
    COVERED_PROMPT_SEQUENCE=$(( ${COVERED_PROMPT_SEQUENCE:-0} + 1 ))
    COVERED_PROMPT_ID="${SESSION_ID}:$$:${COVERED_PROMPT_SEQUENCE}"
    # Record this exact, sole sentinel after decoding its covered take-in and
    # before UPS can publish working. Observers bind only new records from the
    # same worker; older end records in a resumed conversation prove nothing.
    if (( ${#messages[@]} == 1 )) && [[ "${messages[0]}" == "${SENTINEL}" ]]; then
        hash="$(printf '%s' "${messages[0]}" | sha256sum)" || stub_self_exit fixture-io 1
        display_record covered-end-take-in FileChanged "$$" "${hash%% *}" || stub_self_exit fixture-io 1
    else
        # Resume observers can see AD working as soon as UPS applies. Publish
        # each decoded Message first; ordinary submitted/receipt records below
        # still describe their later common take-in and transcript writes.
        for text in "${messages[@]}"; do
            hash="$(printf '%s' "${text}" | sha256sum)" || stub_self_exit fixture-io 1
            display_record covered-take-in FileChanged "$$" "${hash%% *}" || stub_self_exit fixture-io 1
        done
    fi
    escaped="${body//<\/system-reminder>/\&lt;\/system-reminder>}"
    escaped="${escaped//<\/task-notification>/<\\/task-notification>}"
    prefix=$'<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "FileChanged": '
    suffix=$'\n</system-reminder>'
    jq -nc --arg session "${SESSION_ID}" --arg cwd "${REALCWD}" --arg path "${TRANSCRIPT}" --arg prompt "${prefix}${escaped}${suffix}" \
        '{hook_event_name:"UserPromptSubmit",session_id:$session,cwd:$cwd,transcript_path:$path,prompt:$prompt}' > "${HOOK_FILE}" || stub_self_exit fixture-io 1
    fire_hooks "${PROMPT_HOOKS[@]}"
    COVERED_TAKING=1
    for text in "${messages[@]}"; do take_in "${text}"; done
    COVERED_TAKING=0
    if [[ "${MODE}" != "${MODE_DISPLAYED_STATES}" ]]; then
        display_payload Stop
        fire_hooks "${STOP_HOOKS[@]}"
        display_record ordinary-stop Stop || stub_self_exit fixture-io 1
    fi
}
fire_file_changed() {
    local wake="$1" known=0 path
    for path in "${WAKE_PATHS[@]}"; do [[ "${path}" != "${wake}" ]] || known=1; done
    (( known )) || return 0
    [[ -z "${WAKE_PIDS[${wake}]:-}" ]] || return 0
    WAKE_SEQUENCE=$(( WAKE_SEQUENCE + 1 ))
    WAKE_FILES["${wake}"]="${HOOK_FILE}.wake-${WAKE_SEQUENCE}"
    WAKE_OFFSETS["${wake}"]=0
    start_file_changed_hook "${wake}"
}
start_file_changed_hook() {
    local wake="$1" offset n file
    offset="${WAKE_OFFSETS[${wake}]}"
    n="${WAKE_HOOKS[offset]}"
    (( n > 0 && offset + n < ${#WAKE_HOOKS[@]} )) || stub_self_exit nonzero-hook 1
    file="${WAKE_FILES[${wake}]}"
    # A private payload cannot be overwritten by a control's foreground hook
    # before the background child opens stdin.
    jq -nc --arg session "${SESSION_ID}" --arg cwd "${REALCWD}" --arg transcript "${TRANSCRIPT}" --arg file "${wake}" \
        '{hook_event_name:"FileChanged",session_id:$session,cwd:$cwd,transcript_path:$transcript,file_path:$file}' > "${file}.input" || stub_self_exit fixture-io 1
    rm -f "${file}.done" "${file}.failed"
    # Keep the hook a direct child and give AD hookStderr/boundedOutput a
    # pollable pipe, not a regular file. The reader marks the full drain;
    # wait in reap_file_changed supplies the hook's status, never cat's.
    "${WAKE_HOOKS[@]:offset+1:n}" < "${file}.input" >/dev/null 2> >(
        cat > "${file}.body" || : > "${file}.failed"
        : > "${file}.done"
    ) &
    WAKE_PIDS["${wake}"]=$!
    WAKE_OFFSETS["${wake}"]=$(( offset + n + 1 ))
    # On stub exit these children finish independently under the hook's own
    # budget. No wait, signal trap or EXIT reads: unread scratch output stays
    # for container cleanup, and only the live main loop can perform take-in.
}
reap_file_changed() {
    local wake="$1" pid file rc=0 body=""
    pid="${WAKE_PIDS[${wake}]:-}"
    [[ -n "${pid}" ]] || return 0
    file="${WAKE_FILES[${wake}]}"
    [[ -f "${file}.done" ]] && ! kill -0 "${pid}" 2>/dev/null || return 0
    # The child has exited and stderr is fully drained; this wait cannot hold
    # up display_controls. Preserve every trailing LF in the wake body.
    wait "${pid}" || rc=$?
    [[ ! -f "${file}.failed" ]] || stub_self_exit fixture-io 1
    if (( rc == 2 )); then
        IFS= read -r -d '' body < "${file}.body" || true
        covered_take_body "${body}"
    elif (( rc != 0 )); then
        stub_self_exit nonzero-hook 1
    fi
    if (( WAKE_OFFSETS[${wake}] < ${#WAKE_HOOKS[@]} )); then
        start_file_changed_hook "${wake}"
    else
        rm -f "${file}.input" "${file}.body" "${file}.done" "${file}.failed"
        unset 'WAKE_PIDS['"${wake}"']' 'WAKE_OFFSETS['"${wake}"']' 'WAKE_FILES['"${wake}"']'
    fi
}
poll_wakes() {
    local path mtime delay_seconds
    if (( ${MATCHER_POLL_DELAY_MS:--1} >= 0 )); then
        # Test-73's matcher route delays the first poll, never registration
        # or its baseline. No retry is needed for a touch in this window.
        printf -v delay_seconds '0.%03d' "${MATCHER_POLL_DELAY_MS}"
        sleep "${delay_seconds}"
        MATCHER_POLL_DELAY_MS=-1
    fi
    for path in "${WAKE_PATHS[@]}"; do
        reap_file_changed "${path}"
        # Do not acknowledge mtime changes until the previous firing's last
        # group is reaped, so a change while it was running triggers a refire.
        [[ -z "${WAKE_PIDS[${path}]:-}" ]] || continue
        mtime="$(stat -c '%y' -- "${path}" 2>/dev/null)" || continue
        if [[ "${WAKE_MTIMES[${path}]}" != "${mtime}" ]]; then
            WAKE_MTIMES["${path}"]="${mtime}"
            fire_file_changed "${path}"
        fi
    done
}

# Read loop. While report-in is delayed, each read waits until SessionStart
# is due. While re-fire runs, each read waits at most until the next tick.
# Bash may store a key and still return a timeout status. The shared
# post-read path handles that key once before returning to the timing loop.
handle_key() {
    case "$1" in
        $'\r')
            local submitted="${composer}"
            composer=""
            handle_line "${submitted}"
            (( REPORTED )) && draw_composer
            ;;
        $'\025'|$'\003')
            composer=""
            (( REPORTED )) && draw_composer
            ;;
        $'\177'|$'\b')
            composer="${composer%?}"
            (( REPORTED )) && draw_composer
            ;;
        *)
            composer+="$1"
            if [[ "${composer}" == *$'\e[13u' ]]; then
                local submitted="${composer%$'\e[13u'}"
                composer=""
                handle_line "${submitted}"
            fi
            (( REPORTED )) && draw_composer
            ;;
    esac
    return 0
}

stub_handle_read() {
    local status="$1" value="$2"
    if (( status == 0 || status > 128 )) && [[ -n "${value}" ]]; then
        handle_key "${value}"
        if [[ -f "${INPUT_CONSUMED_RECORD}" ]]; then
            printf 'consumed\n' >> "${INPUT_CONSUMED_RECORD}"
        fi
    fi
    # A timeout always returns to timing logic, with or without a key.
    (( status == 0 || status > 128 ))
}

# The direct-composer self-check opts in by creating this per-process file
# before sending input. A fixed record after each handled key provides a
# consumption barrier without exposing message contents or reading the TUI.
INPUT_CONSUMED_RECORD="${STUB_DIR}/stub-claude-input-consumed.$$"
INPUT_LOOP_READY=1
stub_native_ready
while :; do
    if (( COVERED && REPORTED )); then display_controls; poll_wakes; fi
    if (( ! COVERED && REPORTED )) && [[ -f "${STUB_DIR}/stub-claude-shutdown-draft" ]]; then display_controls; fi
    key=""
    if (( REPORT_DUE_MS > 0 )); then
        now_ms
        wait_ms=$(( REPORT_DUE_MS - NOW_MS ))
        if (( wait_ms <= 0 )); then
            REPORT_DUE_MS=0
            report_in
            continue
        fi
        if (( COVERED && wait_ms > 100 )); then wait_ms=100; fi
        printf -v wait_s '%d.%03d' $(( wait_ms / 1000 )) $(( wait_ms % 1000 ))
        IFS= read -r -N 1 -t "${wait_s}" key
        rc=$?
    elif (( REFIRE_ON )); then
        now_ms
        wait_ms=$(( NEXT_TICK_MS - NOW_MS ))
        if (( wait_ms <= 0 )); then
            refire_tick
            now_ms
            NEXT_TICK_MS=$(( NOW_MS + REFIRE_PERIOD_MS ))
            continue
        fi
        if (( COVERED && wait_ms > 100 )); then wait_ms=100; fi
        printf -v wait_s '%d.%03d' $(( wait_ms / 1000 )) $(( wait_ms % 1000 ))
        IFS= read -r -N 1 -t "${wait_s}" key
        rc=$?
    elif [[ "${MODE}" == "${MODE_DISPLAYED_STATES}" ]]; then
        (( COVERED )) || display_controls
        IFS= read -r -N 1 -t 0.1 key
        rc=$?
    elif (( COVERED )) || [[ -f "${STUB_DIR}/stub-claude-shutdown-draft" ]]; then
        IFS= read -r -N 1 -t 0.1 key
        rc=$?
    else
        IFS= read -r -N 1 key
        rc=$?
    fi
    # Every read, timed or blocking, takes the same lossless path. EOF/error
    # ends the worker; timeout returns to the existing timing branches.
    stub_handle_read "${rc}" "${key}" || break
done

stub_self_exit closed-stdin 0
