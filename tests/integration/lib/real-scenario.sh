#!/usr/bin/env bash
# Shared executable infrastructure, sourced AFTER scenario.sh (b.omv SR-14).
# Scenario scripts own their case inputs/assertions; this owns containment,
# native selection, onboarding, transport observations and exact receipts.
require_ci_image real-scenario
require_scenario_home real-scenario
source "${BASH_SOURCE[0]%/*}/real-failure.sh"
[[ "${TEST_NAME}" == *-fmk-real-* ]] || fail 'real-scenario requires a -fmk-real- script'
REAL_DELIVERY_WAIT_S=180
# Functional watchdogs: no exact workload receipt progress for 180s, or a
# bounded 30-minute batch overall. AC76 uses its separate unchanged audit.
REAL_DELIVERY_MAX_WAIT_S=1800
REAL_LAUNCH_WAIT_S=300
REAL_COMPACT_WAIT_S=120
REAL_IDLE_WAIT_S=2700
REAL_RECEIPTS="${SCENARIO_FIXTURES}/transcript-receipts.ts"
REAL_PERSONAS="${SCENARIO_ROOT}/real-personas.jsonl"
REAL_TOKENS="${SCENARIO_ROOT}/real-stub-tokens.jsonl"
REAL_USAGE_REPORTED=0
touch "${REAL_PERSONAS}" "${REAL_TOKENS}"

# scenario.sh invokes EXIT hooks before deleting the isolated HOME/transcripts.
# Register at source time so launch, delivery and assertion failures still
# account for usage once. Hook failure cannot erase the script's original exit.
_real_usage_on_exit() {
    real_report
}
on_exit _real_usage_on_exit

_real_capture_before_start() {
    bun "${REAL_RECEIPTS}" capture "${SLACK_STATE_DIR}"
}
on_before_start _real_capture_before_start

# real_prepare [version] [permission-allow-rule ...]
real_prepare() {
    require_scenario_home real_prepare
    REAL_CLAUDE_VERSION="${1:-${REAL_AGENT_CLAUDE_VERSION:-2.1.296}}"
    (( $# == 0 )) || shift
    [[ "${REAL_CLAUDE_VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'invalid native Claude version'
    REAL_CLAUDE="/opt/claude-code/${REAL_CLAUDE_VERSION}/claude"
    [[ -x "${REAL_CLAUDE}" ]] || fail "native Claude missing at ${REAL_CLAUDE}"
    [[ -n "${ANTHROPIC_API_KEY:-}" ]] || fail 'ANTHROPIC_API_KEY is absent'
    export DISABLE_AUTOUPDATER=1
    # Inherited host subscription credentials must never be used by a real leg.
    unset CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_AUTH_TOKEN CLAUDE_CONFIG_DIR
    if [[ -n "${REAL_AGENT_MODEL_PIN:-}" ]]; then
        # Only the heavy job sets this pin; ordinary /ci keeps its own settings.
        export ANTHROPIC_MODEL="${REAL_AGENT_MODEL_PIN}"
        export CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1
    fi
    local actual
    actual="$("${REAL_CLAUDE}" --version)" || fail 'native Claude version check failed'
    [[ "${actual%% *}" == "${REAL_CLAUDE_VERSION}" ]] || fail 'native Claude version mismatch'
    printf 'recorded: native Claude %s\n' "${actual}"
    python3 - "${HOME}" "${SCENARIO_AD_ROOT}/config.toml" "${REAL_CLAUDE}" "${REAL_CLAUDE_VERSION}" "$@" <<'PY'
import json, os, pathlib, re, sys
home, config, native, version, *allow = sys.argv[1:]
p = pathlib.Path(config)
old = p.read_text() if p.exists() else ''
old = re.sub(r'(?ms)^\[launch\][^\[]*(?=^\[|\Z)', '', old)
p.write_text(old + '\n[launch]\nclaude_path = ' + json.dumps(native) + '\n')
pathlib.Path(home, '.claude').mkdir(exist_ok=True)
key = os.environ['ANTHROPIC_API_KEY']
d = {'numStartups':100, 'hasCompletedOnboarding':True, 'lastOnboardingVersion':version,
     'customApiKeyResponses':{'approved':[key[-20:]], 'rejected':[]}, 'projects':{},
     'hasSeenAutoDefaultNudge':True, 'hasResetAutoModeOptInForDefaultOffer':True}
p = pathlib.Path(home, '.claude.json')
p.write_text(json.dumps(d))
p.chmod(0o600)
settings = {
    'permissions':{'allow':allow, 'defaultMode':'default'},
    'autoUpdatesChannel':'stable', 'enableAllProjectMcpServers':True}
model_pin = os.environ.get('REAL_AGENT_MODEL_PIN')
if model_pin:
    # The allowlist blocks a flagged target without an interactive switch
    # dialog. An empty chain also disables availability-based fallback.
    settings.update(model=model_pin, availableModels=[model_pin],
                    switchModelsOnFlag=False, fallbackModel=[])
pathlib.Path(home, '.claude/settings.json').write_text(json.dumps(settings))
PY
    if [[ "${REAL_AGENT_AC20_DIAGNOSTICS:-}" == decision21c ]]; then
        source "${BASH_SOURCE[0]%/*}/../../real-agent/ac20-diagnostics.sh"
        real_ac20_diagnostics_start
    fi
}

# real_config_dir <name>: a new Claude config directory for one persona,
# SCENARIO_ROOT/claude-config/<name>, with its own copy of real_prepare's
# onboarding, key approval and settings and no project trust yet (native
# Claude keeps .claude.json under CLAUDE_CONFIG_DIR). Prints the directory;
# pass it to real_persona. Call after real_prepare.
real_config_dir() {
    require_scenario_home real_config_dir
    [[ "${1:-}" =~ ^[a-z0-9_]+$ ]] || fail 'real_config_dir takes a persona key'
    local dir="${SCENARIO_ROOT}/claude-config/$1"
    [[ -f "${HOME}/.claude.json" && -f "${HOME}/.claude/settings.json" ]] || fail 'real_config_dir runs after real_prepare'
    mkdir -p "${SCENARIO_ROOT}/claude-config" || fail 'real_config_dir: cannot create the config root'
    mkdir -m 700 -- "${dir}" || fail "real_config_dir: ${dir} already exists"
    python3 - "${HOME}" "${dir}" <<'PY' || fail "real_config_dir: cannot prepare ${dir}"
import json, pathlib, sys
home, target = (pathlib.Path(p) for p in sys.argv[1:])
config = json.loads((home / '.claude.json').read_text())
config['projects'] = {}
path = target / '.claude.json'
path.write_text(json.dumps(config))
path.chmod(0o600)
(target / 'settings.json').write_text((home / '.claude/settings.json').read_text())
PY
    printf '%s\n' "${dir}"
}

# Creates a persona and exposes REAL_{NAME,KEY,WORK,LABEL,CHANNEL,USER,
# BOT_USER_ID,BOT_ID,CONFIG_DIR}; explicit stub identities support the mention cases.
# A third argument, a real_config_dir directory, becomes the persona's
# claude_config_dir: its trust goes there, and the receipt, delivery and usage
# helpers read its transcripts from REAL_PROJECTS_<key>, that directory's projects.
# Call in the current shell so those values and the accumulated config survive.
real_persona() {
    REAL_NAME="$1"
    REAL_KEY="$(persona_key "${REAL_NAME}")"
    REAL_CONFIG_DIR="${3:-}"
    REAL_LABEL="${REAL_KEY//_/}"
    REAL_CHANNEL="C0${REAL_LABEL^^}"
    REAL_USER="U0${REAL_LABEL^^}"
    REAL_BOT_USER_ID="U0${REAL_LABEL^^}BOT"
    REAL_BOT_ID="B0${REAL_LABEL^^}"
    REAL_WORK="$(make_workdir "${REAL_KEY}")"
    local creds="${SCENARIO_ROOT}/${REAL_KEY}.credentials.json" trust="${HOME}/.claude.json"
    printf '%s\n' "${2:-Acknowledge every relayed channel message with exactly OK. Do not use tools unless the message explicitly requests one.}" > "${REAL_WORK}/CLAUDE.md"
    jq -n --arg bot "$(fake_token bot "${REAL_LABEL}")" --arg app "$(fake_token app "${REAL_LABEL}")" \
        '{bot_token:$bot,app_token:$app}' | write_file "${creds}" 600
    jq -cn --arg name "${REAL_NAME}" --arg creds "${creds}" --arg work "${REAL_WORK}" \
        --arg channel "${REAL_CHANNEL}" --arg user "${REAL_USER}" --arg config "${REAL_CONFIG_DIR}" \
        '{name:$name,credentials_file:$creds,working_directory:$work,channels:[{id:$channel,delivery:"all"}],dm:{enabled:true,contact:$user},permission_prompts:"dm"}
         + (if $config == "" then {} else {claude_config_dir:$config} end)' >> "${REAL_PERSONAS}"
    jq -cn --arg token_label "${REAL_LABEL}" --arg user_id "${REAL_BOT_USER_ID}" --arg bot_id "${REAL_BOT_ID}" \
        '{suffix:$token_label,label:$token_label,user_id:$user_id,bot_id:$bot_id,auth:"ok",connections:"ok"}' >> "${REAL_TOKENS}"
    if [[ -n "${REAL_CONFIG_DIR}" ]]; then
        trust="${REAL_CONFIG_DIR}/.claude.json"
        printf -v "REAL_PROJECTS_${REAL_KEY}" '%s' "${REAL_CONFIG_DIR}/projects"
    fi
    python3 - "${trust}" "${REAL_WORK}" <<'PY'
import json,sys
p,work=sys.argv[1:]
d=json.load(open(p))
d['projects'][work]={'hasTrustDialogAccepted':True,'hasCompletedProjectOnboarding':True}
with open(p,'w') as f: json.dump(d,f)
PY
}

real_write_config() {
    local overrides="${1:-}"
    [[ -n "${overrides}" ]] || overrides='{}'
    jq -s --argjson port "${SCENARIO_PORT}" --argjson overrides "${overrides}" \
        '{personas:.,bind:"127.0.0.1",port:$port,health_check_interval:0,exit_timeout:5,stop_timeout:15,test_mcp_drop_endpoint:true} + $overrides' \
        "${REAL_PERSONAS}" | write_config
}

real_start_stub() {
    local dir="${SCENARIO_ROOT}/real-slack-stub"
    mkdir -p "${dir}"
    SCENARIO_SLACK_RECORD="${dir}/record.jsonl"
    jq -s '{tokens:.,default:{auth:"invalid_auth",connections:"invalid_auth"}}' "${REAL_TOKENS}" > "${dir}/control.json"
    bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
        --control "${dir}/control.json" --ready-file "${dir}/ready.json" > "${dir}/out" 2>&1 &
    track_pid "$!"
    wait_for_file "${dir}/ready.json" 20 'real Slack stub never became ready'
    CSCB_SLACK_API_URL="$(jq -r .api_url "${dir}/ready.json")"
    export CSCB_SLACK_API_URL
    SCENARIO_SLACK_STUB_URL="${CSCB_SLACK_API_URL%/api/}"
}

real_fault() {
    [[ "$#" == 4 ]] || fail 'real_fault takes verb match action count'
    local file="${SCENARIO_AD_SHIM_LOG%.log}.faults"
    # Use the same stable lock inode as consumers, so adding a rule cannot
    # race a concurrent count decrement/atomic rename.
    { flock -x 8; printf '%s %s %s %s\n' "$@" >> "${file}"; } 8> "${file}.lock"
}

real_dm() {
    local label="$1" text="$2" ts="${3:-}" event
    if [[ -z "${ts}" ]]; then ts="$(date +%s.%6N)"; fi
    event="$(jq -cn --arg text "${text}" --arg ts "${ts}" --arg channel "D0${label^^}" \
        --arg user "U0${label^^}" '{type:"message",channel:$channel,channel_type:"im",user:$user,text:$text,ts:$ts}')"
    slack_stub_push "${label}" "${event}"
}

real_ad() {
    require_scenario_home real_ad
    "${SCENARIO_AD_ROOT}/bin/agent-director.real" "$@"
}
real_instance() { bun "${SCENARIO_FIXTURES}/fmk-texts.ts" personaInstanceId "$1"; }
real_wait_launch() {
    # Persona names need not equal their derived key: match by key alone.
    # A replacement also needs AD to report a new native session. A still-live
    # old row and a historical MCP connection do not finish its live-row sequence.
    wait_until "${REAL_LAUNCH_WAIT_S}" "real persona $1 never launched/connected" _real_connected "$1" "${2:-}" "${3:-0}"
    real_wait_idle "$1" "${REAL_LAUNCH_WAIT_S}"
}
_real_waiting() {
    local status
    status="$(real_ad status --instance-id "$(real_instance "$1")" 2>/dev/null)" || return 1
    jq -e '.state == "waiting"' <<< "${status}" >/dev/null
}
real_wait_idle() {
    local timeout="${2:-${REAL_DELIVERY_WAIT_S}}" status="${SCENARIO_ROOT}/real-idle-status.json"
    _scenario_check_timeout "${timeout}" real_wait_idle
    if _scenario_poll_until "${timeout}" _real_waiting "$1"; then return 0; fi
    real_ad status --instance-id "$(real_instance "$1")" > "${status}" 2>/dev/null || printf '{}\n' > "${status}"
    bun "${SCENARIO_FIXTURES}/real-observations.ts" "${status}" || echo 'recorded: AD state diagnostic unavailable'
    fail "real persona $1 never reached AD waiting (not within ${timeout}s)"
}
_real_latency_admission() {
    local projects="REAL_PROJECTS_$1"
    bun "${REAL_RECEIPTS%/*}/ac76-admission.ts" admission "${SLACK_STATE_DIR}" "$1" \
        "${SCENARIO_AD_SHIM_LOG}" "${!projects:-${HOME}/.claude/projects}" "$2" "${SCENARIO_ROOT}" \
        "${SCENARIO_AD_ROOT}/bin/agent-director.real" "${SCENARIO_ROOT}/relaunch-$1.json" "${REAL_CONNECTION_LINE_BASE}"
}
real_wait_latency_admission() {
    # Test32 only: unresolved prior candidates remain closed even when AD is
    # waiting. Poll evidence under a watchdog; elapsed time never grants entry.
    _scenario_check_timeout "${REAL_DELIVERY_WAIT_S}" real_wait_latency_admission
    if _scenario_poll_until "${REAL_DELIVERY_WAIT_S}" _real_latency_admission "$1" "$2"; then return 0; fi
    fail 'AC76 pre-sample admission timed out (see reason codes and counts)'
}
real_record_state() {
    local status="${SCENARIO_ROOT}/real-status.json"
    real_ad status --instance-id "$(real_instance "$1")" > "${status}"
    bun "${SCENARIO_FIXTURES}/real-observations.ts" "${status}" || fail 'cannot observe AD state'
}
_real_connected() {
    local status row instance
    status="$(real_ad status --instance-id "$(real_instance "$1")" 2>/dev/null)" || return 1
    jq -e '.state == "waiting" or .state == "working"' <<< "${status}" >/dev/null || return 1
    if [[ -n "${2:-}" ]]; then
        instance="$(real_instance "$1")"
        row="$(real_ad get --instance-id "${instance}" 2>/dev/null)" || return 1
        jq -e --arg instance "${instance}" --arg old_session "$2" \
            '.instance_id == $instance and (.state == "waiting" or .state == "working")
             and .labels.tag_prompt == "1" and (.session_id | type == "string" and length > 0)
             and .session_id != $old_session' <<< "${row}" >/dev/null || return 1
    fi
    # A resumed conversation keeps its session ID. Its new MCP connection
    # must still occur after the caller's post-stop log cursor.
    tail -n "+$((${3:-0}+1))" "${SLACK_STATE_DIR}/server.log" \
        | grep -F 'Session connected: persona ' | grep -qF "(key=$1)"
}
real_wait_delivery() {
    _scenario_check_timeout "${REAL_DELIVERY_WAIT_S}" real_wait_delivery
    _scenario_check_timeout "${REAL_DELIVERY_MAX_WAIT_S}" real_wait_delivery
    local started last_progress now progress most=0 reason projects="REAL_PROJECTS_$1"
    projects="${!projects:-${HOME}/.claude/projects}"
    started="$(_scenario_now_ms)"
    last_progress="${started}"
    while :; do
        # Progress never substitutes for the complete receipt/FIFO audit.
        if bun "${REAL_RECEIPTS}" ready "${SLACK_STATE_DIR}" "$1" "${SCENARIO_AD_SHIM_LOG}" "${projects}" "${2:-}" "${3:-}"; then return 0; fi
        now="$(_scenario_now_ms)"
        if (( now - started >= REAL_DELIVERY_MAX_WAIT_S * 1000 )); then reason=overall; break; fi
        progress="$(bun "${REAL_RECEIPTS}" progress "${SLACK_STATE_DIR}" "$1" "${SCENARIO_AD_SHIM_LOG}" "${projects}" "${2:-}" "${3:-}")" || progress=''
        if [[ "${progress}" =~ ^[0-9]+$ ]] && (( progress > most )); then
            most="${progress}"
            last_progress="${now}"
        fi
        if (( now - last_progress >= REAL_DELIVERY_WAIT_S * 1000 )); then reason=no-progress; break; fi
        sleep "${SCENARIO_POLL_S}"
    done
    # Capture only structured state/receipt diagnostics before cleanup.
    _real_delivery_diagnostic "$@" || echo 'recorded: delivery diagnostic unavailable'
    fail "real persona $1 has open/unconfirmed deliveries (${reason} watchdog; receipts=${most}; idle bound=${REAL_DELIVERY_WAIT_S}s; overall bound=${REAL_DELIVERY_MAX_WAIT_S}s)"
}
_real_delivery_diagnostic() {
    local status="${SCENARIO_ROOT}/real-delivery-status.json" projects="REAL_PROJECTS_$1"
    real_ad status --instance-id "$(real_instance "$1")" > "${status}" 2>/dev/null || printf '{}\n' > "${status}"
    bun "${REAL_RECEIPTS}" diagnostic "${SLACK_STATE_DIR}" "$1" "${SCENARIO_AD_SHIM_LOG}" "${!projects:-${HOME}/.claude/projects}" "${2:-}" "${3:-}" "${status}" \
        || echo 'recorded: delivery receipt diagnostic unavailable'
    bun "${SCENARIO_FIXTURES}/real-observations.ts" "${status}" \
        || echo 'recorded: delivery AD diagnostic unavailable'
}
real_assert_no_retype() {
    local projects="REAL_PROJECTS_$1"
    bun "${REAL_RECEIPTS}" ready "${SLACK_STATE_DIR}" "$1" "${SCENARIO_AD_SHIM_LOG}" "${!projects:-${HOME}/.claude/projects}" "${2:-}" no-retype \
        || fail 'real fidelity receipt audit found a retype'
}
real_assert_delivery() {
    local projects="REAL_PROJECTS_$1"
    bun "${REAL_RECEIPTS}" audit "${SLACK_STATE_DIR}" "$1" "${SCENARIO_AD_SHIM_LOG}" "${!projects:-${HOME}/.claude/projects}" "${2:-}" "${3:-}" \
        || fail 'real receipt/order/in-flight audit failed'
}
real_assert_latency() {
    local projects="REAL_PROJECTS_$1"
    bun "${REAL_RECEIPTS}" latency "${SLACK_STATE_DIR}" "$1" "${SCENARIO_AD_SHIM_LOG}" "${!projects:-${HOME}/.claude/projects}" "$2" \
        || fail 'real AC76 latency audit failed'
}
real_report() {
    [[ "${REAL_USAGE_REPORTED}" == 0 ]] || return 0
    REAL_USAGE_REPORTED=1
    if compgen -v REAL_PROJECTS_ > /dev/null; then _real_report_roots "$@"; return; fi
    bun "${REAL_RECEIPTS}" report "${SLACK_STATE_DIR}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "$@" \
        || return 1
}
# One report per transcript root (the default and each persona's own config
# directory), summed into the single tokens and duplicates lines a job reads.
# A line is printed only when every root's report printed it.
_real_report_roots() {
    local dir="${SCENARIO_ROOT}/real-usage" name root n=0 rc=0 roots=("${HOME}/.claude/projects")
    for name in $(compgen -v REAL_PROJECTS_); do roots+=("${!name}"); done
    mkdir -p "${dir}" || return 1
    for root in "${roots[@]}"; do
        n=$((n+1))
        bun "${REAL_RECEIPTS}" report "${SLACK_STATE_DIR}" "${SCENARIO_AD_SHIM_LOG}" "${root}" "$@" > "${dir}/${n}" || rc=1
    done
    python3 - "${dir}" "${n}" <<'PY' || return 1
import json, pathlib, sys
directory, count = pathlib.Path(sys.argv[1]), int(sys.argv[2])
tokens = {'input': 0, 'output': 0, 'cache_read': 0, 'cache_creation': 0}
duplicates = token_reports = duplicate_reports = 0
for n in range(1, count + 1):
    for line in (directory / str(n)).read_text().splitlines():
        if line.startswith('tokens: '):
            token_reports += 1
            for field, value in json.loads(line[len('tokens: '):]).items():
                tokens[field] += value
        elif line.startswith('duplicates: '):
            duplicate_reports += 1
            duplicates += int(line[len('duplicates: '):])
if token_reports == count:
    print('tokens: ' + json.dumps(tokens, separators=(',', ':')))
if duplicate_reports == count:
    print(f'duplicates: {duplicates}')
PY
    return "${rc}"
}
real_finish() {
    assert_no_server_tmux
    assert_no_cscb_include_finished
    assert_no_cscb_delete
}
real_drop_mcp() {
    local status
    status="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
        --data-binary "$(jq -cn --arg persona "$1" '{persona:$persona}')" "http://127.0.0.1:${SCENARIO_PORT}/test/drop-mcp")"
    [[ "${status}" == 200 ]] || fail "test MCP drop returned ${status}"
}
