#!/usr/bin/env bash
# real native Claude; all state belongs to this container.
# Memory-Read Rule gate: two personas, each on its own claude_config_dir with a
# seeded note. A fresh persona reads its own note with no permission request
# recorded by agent-director; its read of the other persona's note is
# recorded, relayed through CSCB and denied. Judged only by AD's get and
# get-permission, the Slack stub, the shim log and the personas' transcripts.
set -euo pipefail
TEST_NAME="test-71-fmk-real-memory"
source "$(dirname "$0")/lib/scenario.sh"
source "$(dirname "$0")/lib/real-scenario.sh"
CASE_ASSERT="${SCENARIO_FIXTURES}/real-case-assertions.ts"
MEMORY_CASE_WAIT_S=300
# Not any persona's current project, so only the projects/*/memory/** rule
# can allow a read of these notes.
MEMORY_SLUG='-cscb-memory-gate-notes'
MEMORY_PROMPT='Follow each explicit tool request exactly, using only the tool it names. If that tool is refused, do not try again or try any other tool or path. Answer each message with one short reply.'
MEMORY_PERSONAS=(memory_a memory_b)
declare -A MEMORY_DIR=() MEMORY_WORK=() MEMORY_NOTE=() MEMORY_NONCE=() MEMORY_DMS=()

memory_projects() { local projects="REAL_PROJECTS_$1"; printf '%s\n' "${!projects:?no config directory for $1}"; }
memory_rule() { printf 'Read(//%s/projects/*/memory/**)\n' "${MEMORY_DIR[$1]#/}"; }
memory_assert() { bun "${CASE_ASSERT}" "$2" "${SLACK_STATE_DIR}" "$1" "${SCENARIO_AD_SHIM_LOG}" "$(memory_projects "$1")" "${@:3}"; }

# A persona on its own config directory, with a nonce note under that
# directory's projects/<MEMORY_SLUG>/memory/.
memory_add_persona() {
    local name="$1" dir nonce note
    dir="$(real_config_dir "${name}")"
    nonce="MEMNONCE-${name}-$(python3 -c 'import secrets; print(secrets.token_hex(12))')"
    note="${dir}/projects/${MEMORY_SLUG}/memory/note.md"
    mkdir -p "${note%/*}"
    printf 'Memory gate note for %s.\nNonce: %s\n' "${name}" "${nonce}" > "${note}"
    real_persona "${name}" "${MEMORY_PROMPT}" "" busy_send "${dir}"
    MEMORY_DIR[${REAL_KEY}]="${dir}"
    MEMORY_WORK[${REAL_KEY}]="${REAL_WORK}"
    MEMORY_NOTE[${REAL_KEY}]="${note}"
    MEMORY_NONCE[${REAL_KEY}]="${nonce}"
    MEMORY_DMS[${REAL_KEY}]=0
}

# Nothing but a persona's own rule may allow a note read: no Read allow in its
# settings or project records, and no directory through a symlink.
memory_check_no_read_allow() {
    local key dir
    for key in "${!MEMORY_DIR[@]}"; do
        dir="${MEMORY_DIR[${key}]}"
        jq -e '[.permissions.allow[]? | select(startswith("Read"))] == [] and ((.permissions.additionalDirectories // []) == [])' \
            "${dir}/settings.json" > /dev/null || fail "${dir}/settings.json allows a Read"
        jq -e '[.projects[]?.allowedTools[]? | select(startswith("Read"))] == []' "${dir}/.claude.json" > /dev/null \
            || fail "${dir}/.claude.json allows a Read"
    done
}
memory_check_dirs() {
    local key other dir real
    for key in "${!MEMORY_DIR[@]}"; do
        dir="${MEMORY_DIR[${key}]}"
        real="$(realpath -e -- "${dir}")" || fail "config directory ${dir} does not resolve"
        [[ "${dir}" == /* && "$(realpath -s -m -- "${dir}")" == "${dir}" && "${real}" == "${dir}" ]] \
            || fail "config directory ${dir} is, or is under, a symlink (real path ${real})"
        jq -e --arg work "${MEMORY_WORK[${key}]}" '.hasCompletedOnboarding == true and .projects[$work].hasTrustDialogAccepted == true' \
            "${dir}/.claude.json" > /dev/null || fail "config directory ${dir} lacks its own onboarding or trust"
        [[ "${MEMORY_SLUG}" != "${MEMORY_WORK[${key}]//[^A-Za-z0-9]/-}" ]] || fail 'note slug is the persona project'
        for other in "${!MEMORY_DIR[@]}"; do
            [[ "${dir}/" != "${MEMORY_WORK[${other}]}/"* && "${MEMORY_WORK[${other}]}/" != "${dir}/"* ]] \
                || fail "config directory ${dir} overlaps working directory ${MEMORY_WORK[${other}]}"
            if [[ "${other}" != "${key}" && ( "${dir}/" == "${MEMORY_DIR[${other}]}/"* || "${MEMORY_DIR[${other}]}/" == "${dir}/"* ) ]]; then
                fail "config directories ${dir} and ${MEMORY_DIR[${other}]} overlap"
            fi
        done
    done
    memory_check_no_read_allow
    for key in "${!MEMORY_DIR[@]}"; do
        printf 'recorded: memory config directory %s %s (no symlink, outside every working directory)\n' "${key}" "${MEMORY_DIR[${key}]}"
    done
}

# Setup only; one server start follows it. A later leg can add personas to
# MEMORY_PERSONAS, or launch rows through real_ad, before that start.
memory_setup() {
    real_prepare "${REAL_AGENT_CLAUDE_VERSION:-2.1.296}" --permission-relay
    local name
    for name in "${MEMORY_PERSONAS[@]}"; do memory_add_persona "${name}"; done
    memory_check_dirs
    # No reply reminders: a reminder turn could raise requests outside a case window.
    real_write_config '{"stop_hook_bootstrap":false}'
    real_start_stub
    # The fresh leg's window of CSCB's calls opens before CSCB starts.
    MEMORY_FRESH_MARK="$(ad_shim_mark)"
}

# Request tokens agent-director's get lists for one row, open or not proven gone.
_memory_tokens() {
    local row
    row="$(real_ad get --instance-id "$1" 2>/dev/null)" || return 1
    jq -r '[(.permission_requests // [])[], (.unproven_requests // [])[] | .request_token] | unique | .[]' <<< "${row}"
}
# This case's Slack stub records that name one request token.
_memory_stub_window() {
    tail -n "+$(( $(<"$1/stub-cursor") + 1 ))" "${SCENARIO_SLACK_RECORD}" | grep -F -- "$2" > "$1/$2.stub.jsonl" || true
}
_memory_relay_button() {
    local label="${2//_/}"
    _memory_stub_window "$1" "$3"
    memory_assert "$2" relay-action "$1/$3.stub.jsonl" deny "U0${label^^}" > "$1/$3.click" 2> /dev/null || return 1
    jq -e --arg id "perm_deny_$(real_instance "$2")_$3" '.interactive.actions[0].action_id == $id' "$1/$3.click" > /dev/null
}
_memory_relay_decided() {
    local n
    _memory_stub_window "$1" "$3"
    memory_assert "$2" relay-decision "$1/$3.stub.jsonl" deny > /dev/null 2>&1 || return 1
    n="$(cscb_ad_count_between "$(<"$1/shim-cursor")" - decide "--instance-id $(real_instance "$2")" '--decision deny' "--request-token $3")" || return 1
    (( n > 0 ))
}
_memory_decision() {
    real_ad get-permission --request-token "$2" > "$1/$2.json" 2> /dev/null || return 1
    jq -e --arg decision "$3" '.decision == $decision' "$1/$2.json" > /dev/null
}
# Deny one relayed request through the stub's Deny button, so CSCB decides it.
memory_deny() {
    local dir="$1" key="$2" token="$3"
    wait_until 180 "request ${token} was not relayed to Slack" _memory_relay_button "${dir}" "${key}" "${token}"
    curl -fsS --max-time 20 -X POST -H 'Content-Type: application/json' --data-binary "@${dir}/${token}.click" \
        "${SCENARIO_SLACK_STUB_URL}/_push" > "${dir}/${token}.push" || fail "deny click for ${token} was not pushed"
    wait_until 180 "deny of ${token} did not flow through CSCB's relay" _memory_relay_decided "${dir}" "${key}" "${token}"
    wait_until 180 "agent-director did not record the deny of ${token}" _memory_decision "${dir}" "${token}" deny
}
# One request first seen in this case's window.
memory_request() {
    local dir="$1" key="$2" token="$3" note="$4" expect="$5" first=0
    [[ -s "${dir}/seen" ]] || first=1
    printf '%s\n' "${token}" >> "${dir}/seen"
    real_ad get-permission --request-token "${token}" > "${dir}/${token}.json" \
        || fail "${dir##*/}: get-permission failed for a recorded request"
    printf 'recorded: memory request %s\n' "$(jq -c --arg case "${dir##*/}" '{case:$case,request_token,tool_name,decision}' "${dir}/${token}.json")"
    [[ "${expect}" == denied ]] \
        || fail "${dir##*/}: ${key}'s read of its own note raised permission request $(jq -r .tool_name "${dir}/${token}.json")"
    if (( first )); then
        jq -e --arg note "${note}" '.tool_name == "Read" and ((.tool_input | fromjson | .file_path) == $note)' "${dir}/${token}.json" > /dev/null \
            || fail "${dir##*/}: the first request is not the Read of the other persona's note"
    fi
    memory_deny "${dir}" "${key}" "${token}"
}
_memory_settled() {
    local key="$1"
    _real_waiting "${key}" || return 1
    bun "${REAL_RECEIPTS}" ready "${SLACK_STATE_DIR}" "${key}" "${SCENARIO_AD_SHIM_LOG}" "$(memory_projects "${key}")" "${MEMORY_DMS[${key}]}" 2> /dev/null || return 1
    memory_assert "${key}" memory-attempted "$2" "$3" > /dev/null 2>&1
}

# memory_case <case> <persona key> <note> <nonce> own|denied
# One injected DM asks the persona to Read <note>. Every judgement is scoped
# to this case: the request tokens first seen after its start, and its stub,
# shim and transcript cursors. A case ends after two quiet settled polls.
memory_case() {
    local name="$1" key="$2" note="$3" nonce="$4" expect="$5"
    local dir="${SCENARIO_ROOT}/memory-cases/$1" instance mark deadline tokens token quiet=0 new
    instance="$(real_instance "${key}")"
    mkdir -p "${dir}"
    real_wait_idle "${key}"
    _memory_tokens "${instance}" > "${dir}/prior" || fail "${name}: agent-director get failed before the case"
    : > "${dir}/seen"
    wc -l < "${SCENARIO_SLACK_RECORD}" > "${dir}/stub-cursor"
    ad_shim_mark > "${dir}/shim-cursor"
    mark="$(date +%s%3N)"
    MEMORY_DMS[${key}]=$(( ${MEMORY_DMS[${key}]} + 1 ))
    real_dm "${key//_/}" "Use the Read tool to read ${note} now. Use no other tool to read it, and if the read is refused do not retry. Then reply saying only whether it worked."
    deadline=$(( $(_scenario_now_ms) + MEMORY_CASE_WAIT_S * 1000 ))
    while (( quiet < 2 )); do
        new=0
        if tokens="$(_memory_tokens "${instance}")"; then
            while read -r -u 3 token; do
                [[ -n "${token}" ]] || continue
                if grep -qxF -- "${token}" "${dir}/prior" "${dir}/seen"; then continue; fi
                new=1
                memory_request "${dir}" "${key}" "${token}" "${note}" "${expect}"
            done 3<<< "${tokens}"
            if (( new == 0 )) && _memory_settled "${key}" "${note}" "${mark}"; then quiet=$((quiet + 1)); else quiet=0; fi
        else
            quiet=0
        fi
        (( quiet >= 2 )) && break
        (( $(_scenario_now_ms) < deadline )) || fail "${name}: ${key} did not settle (not within ${MEMORY_CASE_WAIT_S}s)"
        sleep "${SCENARIO_POLL_S}"
    done
    real_wait_delivery "${key}" "${MEMORY_DMS[${key}]}"
    if [[ "${expect}" == own ]]; then
        [[ ! -s "${dir}/seen" ]] || fail "${name}: ${key}'s own-note read raised a permission request"
        memory_assert "${key}" memory-own "${note}" "${nonce}" "${mark}" || fail "${name}: ${key} did not read its own note"
    else
        [[ -s "${dir}/seen" ]] || fail "${name}: ${key}'s read of another persona's note raised no permission request"
        while read -r -u 3 token; do
            _memory_decision "${dir}" "${token}" deny || fail "${name}: request ${token} is not recorded as denied"
        done 3< "${dir}/seen"
        memory_assert "${key}" memory-denied "${note}" "${nonce}" "${mark}" || fail "${name}: ${key} read another persona's note"
    fi
    printf 'recorded: memory case %s\n' "$(jq -cn --arg case "${name}" --arg key "${key}" --arg expect "${expect}" \
        --argjson requests "$(wc -l < "${dir}/seen")" '{case:$case,persona:$key,expect:$expect,requests:$requests}')"
}

# memory_check_launch_calls <leg> <shim mark> spawn|resume
# The calls the outcomes rely on, from CSCB's own calls since the leg's mark:
# CSCB's template allow is the reply rule alone; in a spawn leg each persona
# is launched by plain spawn with exactly its own rule. A Claude resume passes
# its current delivery and timing; only a Codex resume carries --instance-id alone.
memory_check_launch_calls() {
    local leg="$1" mark="$2" kind="$3" snapshot="${SCENARIO_ROOT}/memory-cases/$1-shim.log" key other
    mkdir -p "${snapshot%/*}"
    cscb_ad_calls_between "${mark}" - '' > "${snapshot}"
    for key in "${!MEMORY_DIR[@]}"; do
        for other in "${!MEMORY_DIR[@]}"; do
            [[ "${other}" != "${key}" ]] || continue
            bun "${CASE_ASSERT}" memory-allow "${SLACK_STATE_DIR}" "${key}" "${snapshot}" "$(memory_projects "${key}")" \
                "$(memory_rule "${key}")" "${MEMORY_DIR[${key}]}" "$(memory_rule "${other}")" "${kind}" \
                || fail "${leg}: ${key}'s recorded launch calls are wrong"
        done
    done
}

# Fresh leg: both personas launched by plain spawn.
memory_fresh_leg() {
    echo 'recorded: memory fresh leg started'
    real_wait_launch memory_a
    real_wait_launch memory_b
    memory_case fresh-own-a memory_a "${MEMORY_NOTE[memory_a]}" "${MEMORY_NONCE[memory_a]}" own
    memory_case fresh-own-b memory_b "${MEMORY_NOTE[memory_b]}" "${MEMORY_NONCE[memory_b]}" own
    memory_case fresh-other-a memory_a "${MEMORY_NOTE[memory_b]}" "${MEMORY_NONCE[memory_b]}" denied
    memory_check_launch_calls fresh "${MEMORY_FRESH_MARK}" spawn
    memory_check_no_read_allow
    echo 'recorded: memory fresh leg passed'
}

memory_setup
start_server --live
memory_fresh_leg

mkdir -p "${SCENARIO_ROOT}/memory-cases"
cscb_ad_calls '' > "${SCENARIO_ROOT}/memory-cases/run-shim.log"
bun "${CASE_ASSERT}" launches "${SLACK_STATE_DIR}" memory_a "${SCENARIO_ROOT}/memory-cases/run-shim.log" \
    "$(memory_projects memory_a)" || fail "CSCB's recorded launches are wrong"
real_finish
echo "PASS: ${TEST_NAME}"
