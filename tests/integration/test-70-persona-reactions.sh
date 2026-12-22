#!/usr/bin/env bash
# Test 70: per-persona acknowledgement reactions, end to end against the
# loopback Slack stub, outside dry run, in strict mode, in open mode
# and in a DM, read from the stub's recorded `reactions.add` and
# `reactions.remove` calls per persona token.
#
# A shared-mode scenario (no `-fmk-` in its name; lib/scenario.sh "Two
# modes"), built as Test 29: its own state directory, port and persona names
# (`<tag>_alpha`, `<tag>_bravo`, `<tag>_charlie`), the container's HOME,
# agent-director store and tmux server, no shim and no closing assertions. A
# live start (`start_server --live`) points the server at
# fixtures/slack-stub-server.ts, started with --record and --control, through
# CSCB_SLACK_API_URL; fixtures/stub-claude.sh is first on PATH as `claude`,
# with a regular-file copy of fixtures/stub-mcp-session.ts beside it
# (SCENARIO_STUB_DIR), and config.json's `mcp_config_path` names an MCP config
# under the scratch root. One token label per persona. `slack_stub_push`
# sends each event; `stub_session_call` calls the `reply` tool.
# `health_check_interval` is 0 and `exit_timeout` is 5.
#
# The personas, all listing channel S1 with `all` and DMs on:
# - alpha: `"queued_ack_reaction": false, "ack_reaction": false`, both
#   reactions Off;
# - bravo: no reaction key, so the server-wide defaults (the printer's
#   DEFAULT_QUEUED_ACK_REACTION and DEFAULT_ACK_REACTION) apply;
# - charlie: both keys false, its stub selected `silent` (it never reports
#   in), so its accepted records stay undelivered. stub_mode is for fmk
#   scripts only; the selection is written to the stub's mode file beside it
#   (fixtures/stub-claude.sh "The mode"), as Test 4 writes it.
#
# Phases:
# - Start: three personas up, alpha's and bravo's MCP sessions registered.
# - Strict: one plain S1 message pushed to all three personas' sockets
#   (one ts). alpha's copy is received, delivered and answered by its `reply`
#   (a chat.postMessage under alpha's label), with no `reactions.*` line on
#   alpha's label for it; bravo's copy gets, on bravo's label and in this
#   order, the queued add, the queued remove and the delivered add, then the
#   delivered remove after bravo's reply; charlie's copy is received only.
# - DM: one DM to alpha and one to bravo, the same per-persona outcome.
# - Open: the switch confirmed with every session kept (no registration,
#   persona-start or spawn line, read after deliveries on both connections);
#   one F1 message mentioning both bots, pushed to both: the same outcome.
# - Journal: alpha's and charlie's accepted records carry
#   `queued_ack_reaction_off: true` and no `queued_ack_reaction`; bravo's carry
#   the queued name and no Off field; each persona's accepted set is exactly
#   what was pushed to it.
# - Restart: `stop --stop-bots` and a live start. charlie's undelivered Off
#   record is replayed unchanged (its accepted line byte-equal) and reported
#   received again in the new run; a DM to charlie is accepted as Off too.
#   charlie's label carries no `reactions.*` line in the whole run.
# - Closing: no `reactions.*` line on alpha's label in the whole run;
#   `stop --stop-bots`; the port closed; the Slack stub stopped; no
#   token-like text anywhere; the elapsed time on the PASS line.
#
# Runtime rules. Every wait polls and returns once its condition holds. Every
# "no reaction" check is read after a later positive event on the same
# persona's connection (its delivery and its reply's result, or, for
# charlie, a later message-received line), never after a quiet period. The
# only server timing waited on is the reload tick (5 s), bounded at
# TICK_WAIT_S or APPLY_WAIT_S.
#
# Texts. Every text src/ exports comes from fixtures/fmk-texts.ts, run in this
# shell. Texts src/ does not export are fragments, each quoted from src/ in
# the "Expected text" block.
#
# An exit hook (on pass and on failure) kills the personas' tmux sessions and
# removes stub-claude's transcripts, as Test 29's does; the helper's EXIT trap
# stops the server (with --stop-bots) and the stub and removes the scratch
# root.
set -euo pipefail

TEST_NAME="test-70-persona-reactions"
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

FIXTURES="$(realpath "$(dirname "$0")")/fixtures"
PRINTER="${FIXTURES}/fmk-texts.ts"

# --- Bounds (seconds) ------------------------------------------------------
STUB_WAIT_S=20      # the Slack stub writing its ready file
START_WAIT_S=150    # a start pass: three bring-ups and launches (processes, not a timing)
SESSION_WAIT_S=90   # after a start pass: a persona's report-in and MCP session
TICK_WAIT_S=20      # an edit showing up in config.json.pending (the 5 s reload tick)
APPLY_WAIT_S=20     # a confirmation applied (the 5 s reload tick)
EVENT_WAIT_S=15     # a pushed event's message-received line
DELIVERY_WAIT_S=90  # a message typed into a stub and its receipt read
RECORD_WAIT_S=10    # a line reaching the stub's record

# --- Prerequisites ---------------------------------------------------------
for tool in bun tmux agent-director jq realpath python3 cmp; do
    command -v "${tool}" > /dev/null 2>&1 || fail "${tool} not on PATH (base image prerequisite)"
done
for fixture in slack-stub-server.ts stub-claude.sh stub-mcp-session.ts fmk-texts.ts; do
    [[ -f "${FIXTURES}/${fixture}" ]] || fail "fixture ${FIXTURES}/${fixture} missing"
done

# --- Stub `claude` first on PATH, its MCP session client beside it ---------
STUB_BIN="${SCENARIO_ROOT}/bin"
mkdir -p "${STUB_BIN}"
cp "${FIXTURES}/stub-claude.sh" "${STUB_BIN}/claude"
chmod +x "${STUB_BIN}/claude"
cp "${FIXTURES}/stub-mcp-session.ts" "${STUB_BIN}/stub-mcp-session.ts"
[[ -f "${STUB_BIN}/stub-mcp-session.ts" && ! -L "${STUB_BIN}/stub-mcp-session.ts" ]] \
    || fail "the MCP session client copy ${STUB_BIN}/stub-mcp-session.ts is not a regular file"
export PATH="${STUB_BIN}:${PATH}"
[[ "$(command -v claude)" == "${STUB_BIN}/claude" ]] \
    || fail "PATH does not resolve claude to the stub ${STUB_BIN}/claude"
SCENARIO_STUB_DIR="${STUB_BIN}"

# --- Names and IDs ---------------------------------------------------------
CONFIG="${SLACK_STATE_DIR}/config.json"
PENDING="${CONFIG}.pending"
APPLY="${CONFIG}.apply"
LAST="${CONFIG}.last-applied"

ALPHA="${SCENARIO_TAG}_alpha"
BRAVO="${SCENARIO_TAG}_bravo"
CHARLIE="${SCENARIO_TAG}_charlie"
ALPHA_KEY="$(persona_key "${ALPHA}")"
BRAVO_KEY="$(persona_key "${BRAVO}")"
CHARLIE_KEY="$(persona_key "${CHARLIE}")"
ALPHA_REF="$(persona_ref "${ALPHA}")"
BRAVO_REF="$(persona_ref "${BRAVO}")"
CHARLIE_REF="$(persona_ref "${CHARLIE}")"
ALPHA_INDEX=0
BRAVO_INDEX=1
CHARLIE_INDEX=2

# Channel and user IDs: each a valid Slack ID from A-Z0-9 (src/config.ts
# CHANNEL_ID_RE, DM_CONVERSATION_ID_RE, DM_CONTACT_RE).
CH_TAG="${SCENARIO_TAG^^}"
S1="C0${CH_TAG}S1"          # listed `all` by all three personas
F1="C0${CH_TAG}F1"          # public, listed by no persona (open mode)
ALPHA_DM="D0${CH_TAG}DA"    # alpha's DM conversation
BRAVO_DM="D0${CH_TAG}DB"    # bravo's DM conversation
CHARLIE_DM="D0${CH_TAG}DC"  # charlie's DM conversation
ALPHA_BOT_USER="U0${CH_TAG}ALPHA"
ALPHA_BOT_ID="B0${CH_TAG}ALPHA"
BRAVO_BOT_USER="U0${CH_TAG}BRAVO"
BRAVO_BOT_ID="B0${CH_TAG}BRAVO"
CHARLIE_BOT_USER="U0${CH_TAG}CHARLIE"
CHARLIE_BOT_ID="B0${CH_TAG}CHARLIE"
HUMAN="U0${CH_TAG}HUMAN"     # every event's author
CONTACT="U0${CH_TAG}CONTACT" # every persona's dm.contact
for id in "${S1}" "${F1}" "${ALPHA_DM}" "${BRAVO_DM}" "${CHARLIE_DM}" "${ALPHA_BOT_USER}" "${BRAVO_BOT_USER}" \
    "${CHARLIE_BOT_USER}" "${HUMAN}" "${CONTACT}"; do
    [[ "${id}" =~ ^[A-Z0-9]{1,24}$ ]] || fail "ID ${id} is not 1 to 24 characters from A-Z0-9"
done

ALPHA_DIR="$(make_workdir alpha)"
BRAVO_DIR="$(make_workdir bravo)"
CHARLIE_DIR="$(make_workdir charlie)"

# charlie's stub never reports in (fixtures/stub-claude.sh `silent`), so its
# accepted records stay undelivered: its selection, by resolved working
# directory, in the mode file the stub reads beside itself.
printf '%s\t%s\n' "${STUB_MODE_SILENT}" "$(realpath -e -- "${CHARLIE_DIR}")" \
    | write_file "${STUB_BIN}/${SCENARIO_STUB_MODES_NAME}" \
    || fail "could not select ${STUB_MODE_SILENT} for ${CHARLIE_DIR}"

CREDS_DIR="${SCENARIO_ROOT}/credentials"
mkdir -m 700 "${CREDS_DIR}"
ALPHA_CREDS="${CREDS_DIR}/alpha.json"
BRAVO_CREDS="${CREDS_DIR}/bravo.json"
CHARLIE_CREDS="${CREDS_DIR}/charlie.json"

ALPHA_LABEL=alpha
BRAVO_LABEL=bravo
CHARLIE_LABEL=charlie

STUB_DIR="${SCENARIO_ROOT}/stub"
mkdir -p "${STUB_DIR}"
STUB_RECORD="${STUB_DIR}/record.jsonl"
SCENARIO_SLACK_RECORD="${STUB_RECORD}"
STUB_CONTROL="${STUB_DIR}/control.json"
STUB_READY="${STUB_DIR}/ready.json"
STUB_OUT="${STUB_DIR}/stub.out"

MCP_DIR="${SCENARIO_ROOT}/mcp"
mkdir -p "${MCP_DIR}"
MCP_CONFIG="${MCP_DIR}/slack-mcp.json"

# stub-claude's transcripts: ~/.claude/projects/<real working dir with / . _
# as -> (fixtures/stub-claude.sh).
transcript_dir() {
    printf '%s/.claude/projects/%s\n' "${HOME:?}" "$(realpath "$1" | sed 's#[/._]#-#g')"
}
ROOT_KEY="$(realpath "${SCENARIO_ROOT}" | sed 's#[/._]#-#g')"
ALPHA_TRANSCRIPTS="$(transcript_dir "${ALPHA_DIR}")"
BRAVO_TRANSCRIPTS="$(transcript_dir "${BRAVO_DIR}")"
CHARLIE_TRANSCRIPTS="$(transcript_dir "${CHARLIE_DIR}")"
for dir in "${ALPHA_TRANSCRIPTS}" "${BRAVO_TRANSCRIPTS}" "${CHARLIE_TRANSCRIPTS}"; do
    [[ -n "${ROOT_KEY}" && "$(basename "${dir}")" == "${ROOT_KEY}"-work-* ]] \
        || fail "transcript directory name ${dir} is not under the scratch root's"
done
STUB_SESSION_MARKER='"summary":"stub-claude session"'

# --- Expected text (fragments quoted from src/ and the fixtures) ----------
# src/persona-diagnostics.ts deliveryIdentity (no export): a Slack item's
# identity after the persona ref of a delivery diagnostic,
# `source=slack chat_id="<channel>" ts="<ts>"`.
delivery_line() {
    matcher "[slack] $1: persona=$2 " "source=slack chat_id=\"$3\" ts=\"$4\" "
}
# src/server.ts handleInitialized: an MCP session registered for a persona.
session_connected() {
    matcher "[slack] Session connected: persona $1"
}
# src/session-manager.ts spawnForPersona's lines (inline, no export).
spawn_lines() {
    matcher "[slack] spawnForPersona: " "$1"
}
STARTUP_COMPLETE="$(completion_match 3)"
ALPHA_START="$(persona_start_match "${ALPHA_INDEX}" "${ALPHA}")"
BRAVO_START="$(persona_start_match "${BRAVO_INDEX}" "${BRAVO}")"
CHARLIE_START="$(persona_start_match "${CHARLIE_INDEX}" "${CHARLIE}")"
# src/delivery-queue.ts AcceptedInput: the journal field an accepted record
# carries when the persona's Queued Reaction In Force was Off at acceptance
# (no export), beside the name field `queued_ack_reaction`.
OFF_FIELD='queued_ack_reaction_off'
# src/delivery-decision.ts Via (a type only). S1 is listed `all` by all three
# personas, so each copy is `receive_all_shared` (another applied persona's
# delivery for it is `all`), not `receive_all`.
VIA_RECEIVE_ALL_SHARED='receive_all_shared'
VIA_MENTION='mention'
VIA_DM='dm'
# The Slack stub's record: the two reaction methods and a successful answer.
REACTION_ADD='reactions.add'
REACTION_REMOVE='reactions.remove'
POST_METHOD='chat.postMessage'
ANSWER_OK='ok'
# src/registry.ts: the reply tool's name.
REPLY_TOOL='reply'

# --- Script-local helpers --------------------------------------------------

# printed <entry> [<arg>…]: the printer's value (fixtures/fmk-texts.ts).
# Call it only in a stand-alone assignment: `V="$(printed …)"`.
printed() {
    bun "${PRINTER}" "$@" || fail "fmk-texts: $*"
}

log_mark() {
    if [[ -f "${SLACK_STATE_DIR}/server.log" ]]; then
        wc -l < "${SLACK_STATE_DIR}/server.log"
    else
        echo 0
    fi
}

# count_since <mark> <matcher>: server.log lines after <mark> matching.
count_since() {
    local since="${SCENARIO_ROOT}/server-log-since"
    tail -n "+$(( $1 + 1 ))" "${SLACK_STATE_DIR}/server.log" > "${since}"
    count_in "${since}" "$2"
}
count_since_at_least() {
    (( $(count_since "$1" "$2") >= $3 ))
}

# The stub's record lines whose fields match every <field>=<value>.
RECORD_QUERY="${SCENARIO_ROOT}/record-query.py"
cat > "${RECORD_QUERY}" << 'EOF'
import json, sys
path, *specs = sys.argv[1:]
checks = [spec.split("=", 1) for spec in specs]
count = 0
try:
    with open(path) as f:
        for line in f:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if all(rec.get(k) is not None and str(rec.get(k)) == v for k, v in checks):
                count += 1
except FileNotFoundError:
    pass
print(count)
EOF
rec_count() {
    python3 "${RECORD_QUERY}" "${STUB_RECORD}" "$@"
}
rec_at_least() {
    local min="$1"; shift
    (( $(rec_count "$@") >= min ))
}

# reactions_of <label> [<channel> <ts>]: the label's reactions.add and
# reactions.remove record lines, in record order, as one compact JSON list of
# [method, name, answer]; with <channel> and <ts>, only that message's.
REACTION_QUERY="${SCENARIO_ROOT}/reaction-query.py"
cat > "${REACTION_QUERY}" << 'EOF'
import json, sys
path, add, remove, label, *message = sys.argv[1:]
out = []
try:
    with open(path) as f:
        for line in f:
            try:
                rec = json.loads(line)
            except ValueError:
                continue
            if rec.get("event") != "api" or rec.get("method") not in (add, remove) or rec.get("label") != label:
                continue
            if message and (rec.get("channel"), rec.get("timestamp")) != (message[0], message[1]):
                continue
            out.append([rec.get("method"), rec.get("name"), rec.get("answer")])
except FileNotFoundError:
    pass
print(json.dumps(out, separators=(",", ":")))
EOF
reactions_of() {
    python3 "${REACTION_QUERY}" "${STUB_RECORD}" "${REACTION_ADD}" "${REACTION_REMOVE}" "$@"
}

# expect_reactions <step> <label> <channel> <ts> <want-json>
expect_reactions() {
    local got
    got="$(reactions_of "$2" "$3" "$4")"
    [[ "${got}" == "$5" ]] || fail "$1: ${2}'s reaction calls for ${3} ts ${4} are ${got}, expected $5"
}

# The accepted-record check: the persona's durable accepted records
# (queue_accepted) are exactly the given `<channel> <ts>` messages, all Slack
# records, and each carries `off` (the Off field true, no name) or `name`
# (the name given, no Off field).
JOURNAL_QUERY="${SCENARIO_ROOT}/journal-query.py"
cat > "${JOURNAL_QUERY}" << 'EOF'
import json, sys
path, off_field, mode, name, *expected = sys.argv[1:]
with open(path) as f:
    records = [json.loads(line) for line in f if line.strip()]
got = sorted([r.get("channel"), r.get("ts")] for r in records)
want = sorted(e.split(" ", 1) for e in expected)
if got != want:
    print(f"  | accepted records {got}, expected {want}", file=sys.stderr)
    sys.exit(1)
bad = 0
for r in records:
    if mode == "off":
        ok = r.get(off_field) is True and "queued_ack_reaction" not in r
    else:
        ok = r.get("queued_ack_reaction") == name and off_field not in r
    if r.get("source") != "slack" or not ok:
        shown = {k: r.get(k) for k in ("seq", "source", "channel", "ts", "queued_ack_reaction", off_field) if k in r}
        print(f"  | record {json.dumps(shown)} is not a Slack record marked {mode}", file=sys.stderr)
        bad += 1
sys.exit(1 if bad else 0)
EOF
# expect_journal <step> <key> <off|name> <name|-> <"channel ts">...
expect_journal() {
    local step="$1" key="$2" mode="$3" name="$4" snapshot="${SCENARIO_ROOT}/journal-${2}"
    shift 4
    queue_accepted "${key}" > "${snapshot}"
    python3 "${JOURNAL_QUERY}" "${snapshot}" "${OFF_FIELD}" "${mode}" "${name}" "$@" \
        || fail "${step}: ${key}'s accepted records are not the expected ${mode} records"
}

# The push wrapper: every push has its own `ts` (new_ts), but the one message
# pushed to several personas.
TS_BASE="$(date +%s)"
TS_SEQ=0
new_ts() {
    TS_SEQ=$(( TS_SEQ + 1 ))
    printf -v PUSH_TS '%s.%06d' "${TS_BASE}" "${TS_SEQ}"
}
# message_event <channel> <channel_type> <text> <ts>
message_event() {
    jq -c -n --arg c "$1" --arg ct "$2" --arg t "$3" --arg ts "$4" --arg u "${HUMAN}" \
        '{type: "message", channel: $c, user: $u, text: $t, ts: $ts, channel_type: $ct}'
}
# push_to <channel> <channel_type> <text> <label>...: one message, one new ts,
# pushed to each label's socket.
push_to() {
    local channel="$1" type="$2" text="$3" label event
    shift 3
    new_ts
    event="$(message_event "${channel}" "${type}" "${text}" "${PUSH_TS}")"
    for label in "$@"; do
        slack_stub_push "${label}" "${event}" > /dev/null
    done
}
plain_text() {
    printf '%s plain message %s\n' "${TEST_NAME}" "${TS_SEQ}"
}

declare -A EXPECTED_ROWS=()
# expect_row <key> <channel> <ts>: the message is in the persona's accepted set.
expect_row() {
    EXPECTED_ROWS["$1"]+="$2 $3"$'\n'
}
# rows_of <key>: the persona's expected `<channel> <ts>` rows, one per line.
rows_of() {
    printf '%s' "${EXPECTED_ROWS[$1]:-}"
}

# received <step> <ref> <channel> <ts>: wait for the message-received line.
received() {
    wait_for_log "$(delivery_line "${RECEIVED_LABEL}" "$2" "$3" "$4")" "${EVENT_WAIT_S}" \
        "$1: no ${RECEIVED_LABEL} line for $2"
}

# reply <step> <dir> <label> <channel> <ts>: the persona's stub calls the
# reply tool with message_id <ts>; the result is no tool error, and the stub
# records the post under the persona's label.
reply() {
    local step="$1" dir="$2" label="$3" channel="$4" ts="$5" text args line
    text="${TEST_NAME} reply to ${ts}"
    args="$(jq -c -n --arg c "${channel}" --arg t "${text}" --arg m "${ts}" '{chat_id: $c, reply_in: "channel", text: $t, message_id: $m}')"
    line="$(stub_session_call "${dir}" "${REPLY_TOOL}" "${args}")"
    if jq -e 'has("error")' <<< "${line}" > /dev/null; then
        fail "${step}: ${label}'s reply ended without a tool result: $(jq -r '.error' <<< "${line}")"
    fi
    [[ "$(jq -r '.isError' <<< "${line}")" == false ]] \
        || fail "${step}: ${label}'s reply is a tool error: $(jq -r '.text' <<< "${line}")"
    wait_until "${RECORD_WAIT_S}" "${step}: no successful ${POST_METHOD} of ${label}'s reply in ${channel}" \
        rec_at_least 1 event=api method="${POST_METHOD}" label="${label}" channel="${channel}" text="${text}" answer="${ANSWER_OK}"
}

# off_persona_answers <step> <ref> <dir> <label> <channel> <ts>: the Off
# persona's copy is received, delivered and answered; then (after its reply's
# result, a positive event on its connection) its label has no reaction call
# for the message.
off_persona_answers() {
    local step="$1" ref="$2" dir="$3" label="$4" channel="$5" ts="$6"
    received "${step}" "${ref}" "${channel}" "${ts}"
    wait_for_log "$(delivery_line "${DELIVERED_LABEL}" "${ref}" "${channel}" "${ts}")" "${DELIVERY_WAIT_S}" \
        "${step}: no ${DELIVERED_LABEL} line for ${ref}"
    reply "${step}" "${dir}" "${label}" "${channel}" "${ts}"
    expect_reactions "${step}" "${label}" "${channel}" "${ts}" '[]'
}

# reacting_persona_answers <step> <ref> <dir> <label> <channel> <ts>: the
# reacting persona's copy is received and delivered, its Delivered Reaction
# added; its reply removes it; its reaction calls for the message are then
# exactly the queued add, the queued remove, the delivered add and the
# delivered remove, each answered ok, in that order.
reacting_persona_answers() {
    local step="$1" ref="$2" dir="$3" label="$4" channel="$5" ts="$6"
    received "${step}" "${ref}" "${channel}" "${ts}"
    wait_for_log "$(delivery_line "${DELIVERED_LABEL}" "${ref}" "${channel}" "${ts}")" "${DELIVERY_WAIT_S}" \
        "${step}: no ${DELIVERED_LABEL} line for ${ref}"
    wait_until "${RECORD_WAIT_S}" "${step}: no successful ${REACTION_ADD} ${DELIVERED_REACTION} on ${label}'s copy" \
        rec_at_least 1 event=api method="${REACTION_ADD}" label="${label}" channel="${channel}" timestamp="${ts}" \
        name="${DELIVERED_REACTION}" answer="${ANSWER_OK}"
    reply "${step}" "${dir}" "${label}" "${channel}" "${ts}"
    wait_until "${RECORD_WAIT_S}" "${step}: ${label}'s reply removed no ${DELIVERED_REACTION}" \
        rec_at_least 1 event=api method="${REACTION_REMOVE}" label="${label}" channel="${channel}" timestamp="${ts}" \
        name="${DELIVERED_REACTION}" answer="${ANSWER_OK}"
    expect_reactions "${step}" "${label}" "${channel}" "${ts}" "${TWO_STAGE}"
}

# A persona's registration, persona-start and launch lines, as one word.
launch_counts() {
    printf '%s/%s/%s\n' "$(count_log "$(session_connected "$1")")" "$(count_log "$2")" "$(count_log "$(spawn_lines "$1")")"
}

has_transcript() {
    local f
    for f in "$1"/*.jsonl; do
        [[ -s "${f}" ]] && return 0
    done
    return 1
}
stub_transcripts_only() {
    local dir="$1" f n=0
    for f in "${dir}"/*.jsonl; do
        [[ -f "${f}" ]] || continue
        n=$(( n + 1 ))
        grep -qF -- "${STUB_SESSION_MARKER}" "${f}" || return 1
    done
    (( n > 0 ))
}

ALPHA_TMUX="$(printed personaTmuxSessionName "${ALPHA_KEY}")"
BRAVO_TMUX="$(printed personaTmuxSessionName "${BRAVO_KEY}")"
CHARLIE_TMUX="$(printed personaTmuxSessionName "${CHARLIE_KEY}")"

# Exit hook, as Test 29's: kill each persona's tmux session by name and remove
# the stub-claude transcript dirs (a silent stub may have written none).
cleanup_launches() {
    local session dir rc=0
    for session in "${ALPHA_TMUX}" "${BRAVO_TMUX}" "${CHARLIE_TMUX}"; do
        tmux kill-session -t "=${session}" > /dev/null 2>&1 || true
        if tmux has-session -t "=${session}" > /dev/null 2>&1; then
            echo "  | cleanup: tmux session ${session} is still running" >&2
            rc=1
        fi
    done
    for dir in "${ALPHA_TRANSCRIPTS}" "${BRAVO_TRANSCRIPTS}" "${CHARLIE_TRANSCRIPTS}"; do
        [[ -e "${dir}" ]] || continue
        if stub_transcripts_only "${dir}" || ! has_transcript "${dir}"; then
            rm -rf -- "${dir}"
        else
            echo "  | cleanup: ${dir} holds another transcript than stub-claude's; left in place" >&2
            rc=1
        fi
    done
    return "${rc}"
}
on_exit cleanup_launches

# --- Credentials, stub control and MCP config ------------------------------
write_credentials() {
    local bot app
    bot="$(fake_token bot "$2")"
    app="$(fake_token app "$2")"
    printf '{"bot_token": "%s", "app_token": "%s"}\n' "${bot}" "${app}" | write_file "$1" 600
    [[ "$(stat -c '%a' "$1")" == "600" ]] || fail "credentials file $1 is not mode 0600"
}
ALPHA_SUFFIX="${SCENARIO_TAG}alpha"
BRAVO_SUFFIX="${SCENARIO_TAG}bravo"
CHARLIE_SUFFIX="${SCENARIO_TAG}charlie"
write_credentials "${ALPHA_CREDS}" "${ALPHA_SUFFIX}"
write_credentials "${BRAVO_CREDS}" "${BRAVO_SUFFIX}"
write_credentials "${CHARLIE_CREDS}" "${CHARLIE_SUFFIX}"

jq -n --arg asuf "${ALPHA_SUFFIX}" --arg al "${ALPHA_LABEL}" --arg au "${ALPHA_BOT_USER}" --arg ab "${ALPHA_BOT_ID}" \
    --arg bsuf "${BRAVO_SUFFIX}" --arg bl "${BRAVO_LABEL}" --arg bu "${BRAVO_BOT_USER}" --arg bb "${BRAVO_BOT_ID}" \
    --arg csuf "${CHARLIE_SUFFIX}" --arg cl "${CHARLIE_LABEL}" --arg cu "${CHARLIE_BOT_USER}" --arg cb "${CHARLIE_BOT_ID}" \
    --arg s1 "${S1}" \
    '{tokens: [
        {suffix: $asuf, label: $al, auth: "ok", connections: "ok", user_id: $au, bot_id: $ab, memberships: [$s1]},
        {suffix: $bsuf, label: $bl, auth: "ok", connections: "ok", user_id: $bu, bot_id: $bb, memberships: [$s1]},
        {suffix: $csuf, label: $cl, auth: "ok", connections: "ok", user_id: $cu, bot_id: $cb, memberships: [$s1]}],
      default: {auth: "invalid_auth", connections: "invalid_auth"}}' | write_file "${STUB_CONTROL}" \
    || fail "could not write the stub's control file ${STUB_CONTROL}"

jq -n --arg name "${SCENARIO_MCP_SERVER_NAME}" --arg url "http://127.0.0.1:${SCENARIO_PORT}/mcp" \
    '{mcpServers: {($name): {type: "http", url: $url}}}' | write_file "${MCP_CONFIG}"

# --- The Slack stub --------------------------------------------------------
(cd "${STUB_DIR}" && exec bun "${FIXTURES}/slack-stub-server.ts" \
    --record "${STUB_RECORD}" --control "${STUB_CONTROL}" --ready-file "${STUB_READY}") \
    > "${STUB_OUT}" 2>&1 &
STUB_PID=$!
track_pid "${STUB_PID}"

wait_for_file "${STUB_READY}" "${STUB_WAIT_S}" "the Slack stub never wrote its ready file"
STUB_API_URL="$(jq -r '.api_url' "${STUB_READY}")"
[[ "$(jq -r '.pid' "${STUB_READY}")" == "${STUB_PID}" ]] || fail "the stub's ready file names another PID"
[[ "${STUB_API_URL}" =~ ^http://127\.0\.0\.1:[0-9]+/api/$ ]] \
    || fail "the stub's api_url '${STUB_API_URL}' is not http://127.0.0.1:<port>/api/"
SCENARIO_SLACK_STUB_URL="${STUB_API_URL%/api/}"
export CSCB_SLACK_API_URL="${STUB_API_URL}"
wait_until "${RECORD_WAIT_S}" "the stub never loaded the control file's labels" \
    rec_at_least 1 event=control source=file
slack_stub_controls "${STUB_CONTROL}"

# --- Configurations --------------------------------------------------------
# write_persona_config <strict|open>: alpha and charlie with both
# reaction keys false, bravo with none; the mode is explicit in both configurations.
write_persona_config() {
    local mode="$1"
    [[ "${mode}" == strict || "${mode}" == open ]] || fail "write_persona_config: unknown mode '${mode}'"
    write_config << EOF
{
  "channel_mode": "${mode}",
  "personas": [
    {
      "name": "${ALPHA}",
      "agent": "claude", "agent_delivery": "typed",
      "credentials_file": "${ALPHA_CREDS}",
      "working_directory": "${ALPHA_DIR}",
      "channels": [{ "id": "${S1}", "delivery": "all" }],
      "dm": { "enabled": true, "contact": "${CONTACT}" },
      "permission_prompts": "dm",
      "queued_ack_reaction": false,
      "ack_reaction": false
    },
    {
      "name": "${BRAVO}",
      "agent": "claude", "agent_delivery": "typed",
      "credentials_file": "${BRAVO_CREDS}",
      "working_directory": "${BRAVO_DIR}",
      "channels": [{ "id": "${S1}", "delivery": "all" }],
      "dm": { "enabled": true, "contact": "${CONTACT}" },
      "permission_prompts": "dm"
    },
    {
      "name": "${CHARLIE}",
      "agent": "claude", "agent_delivery": "typed",
      "credentials_file": "${CHARLIE_CREDS}",
      "working_directory": "${CHARLIE_DIR}",
      "channels": [{ "id": "${S1}", "delivery": "all" }],
      "dm": { "enabled": true, "contact": "${CONTACT}" },
      "permission_prompts": "dm",
      "queued_ack_reaction": false,
      "ack_reaction": false
    }
  ],
  "bind": "127.0.0.1",
  "port": ${SCENARIO_PORT},
  "health_check_interval": 0,
  "exit_timeout": 5,
  "mcp_config_path": "${MCP_CONFIG}"
}
EOF
}

# --- Start -----------------------------------------------------------------
write_persona_config strict
start_server --live

# The texts, printed while the start pass brings the personas up.
RECEIVED_LABEL="$(printed MESSAGE_RECEIVED)"
DELIVERED_LABEL="$(printed MESSAGE_DELIVERED)"
QUEUED_REACTION="$(printed DEFAULT_QUEUED_ACK_REACTION)"
DELIVERED_REACTION="$(printed DEFAULT_ACK_REACTION)"
[[ -n "${QUEUED_REACTION}" && -n "${DELIVERED_REACTION}" && "${QUEUED_REACTION}" != "${DELIVERED_REACTION}" ]] \
    || fail "fmk-texts: the two default reactions are empty or the same name"
TWO_STAGE="$(jq -c -n --arg q "${QUEUED_REACTION}" --arg d "${DELIVERED_REACTION}" \
    --arg add "${REACTION_ADD}" --arg remove "${REACTION_REMOVE}" --arg ok "${ANSWER_OK}" \
    '[[$add, $q, $ok], [$remove, $q, $ok], [$add, $d, $ok], [$remove, $d, $ok]]')"
OPEN_MODE="$(printed channelModeOf open)"
APPLIED_CLASS="[slack] $(printed RELOAD_APPLIED):"
SWITCH_ON_LINE="$(printed modeSwitchLine "${OPEN_MODE}" "${ALPHA}" "${BRAVO}" "${CHARLIE}")"

wait_for_log "${STARTUP_COMPLETE}" "${START_WAIT_S}" "start: the start pass never completed"
for start in "${ALPHA_START}" "${BRAVO_START}" "${CHARLIE_START}"; do
    expect_count "${start}" 1 "start: persona-start lines"
done
for who in "${ALPHA_LABEL}" "${BRAVO_LABEL}" "${CHARLIE_LABEL}"; do
    wait_until "${RECORD_WAIT_S}" "start: no WebSocket opened for ${who}" rec_at_least 1 event=ws-open label="${who}"
done
for ref in "${ALPHA_REF}" "${BRAVO_REF}"; do
    wait_for_log "$(session_connected "${ref}")" "${SESSION_WAIT_S}" "start: persona ${ref}'s MCP session never registered"
done
for dir in "${ALPHA_TRANSCRIPTS}" "${BRAVO_TRANSCRIPTS}"; do
    wait_until "${SESSION_WAIT_S}" "start: no transcript in ${dir}: the launched claude did not write one" \
        has_transcript "${dir}"
    stub_transcripts_only "${dir}" \
        || fail "start: ${dir} holds no transcript with stub-claude's session marker: the launched claude was not the stub"
done

# Every channel intake uses authenticated inventory. F1 is discovered only
# after open mode applies; discovery in strict would retain an Off choice.
for who in "${ALPHA}" "${BRAVO}" "${CHARLIE}"; do wait_membership_complete "${who}"; done

# --- Strict mode: one S1 message to all three personas ----------------
push_to "${S1}" channel "$(plain_text)" "${ALPHA_LABEL}" "${BRAVO_LABEL}" "${CHARLIE_LABEL}"
D_TS="${PUSH_TS}"
for key in "${ALPHA_KEY}" "${BRAVO_KEY}" "${CHARLIE_KEY}"; do
    expect_row "${key}" "${S1}" "${D_TS}"
done
off_persona_answers "strict: alpha's S1 copy" "${ALPHA_REF}" "${ALPHA_DIR}" "${ALPHA_LABEL}" "${S1}" "${D_TS}"
reacting_persona_answers "strict: bravo's S1 copy" "${BRAVO_REF}" "${BRAVO_DIR}" "${BRAVO_LABEL}" "${S1}" "${D_TS}"
received "strict: charlie's S1 copy" "${CHARLIE_REF}" "${S1}" "${D_TS}"

# --- DM: one DM to alpha and one to bravo ----------------------------------
push_to "${ALPHA_DM}" im "$(plain_text)" "${ALPHA_LABEL}"
A_DM_TS="${PUSH_TS}"
expect_row "${ALPHA_KEY}" "${ALPHA_DM}" "${A_DM_TS}"
push_to "${BRAVO_DM}" im "$(plain_text)" "${BRAVO_LABEL}"
B_DM_TS="${PUSH_TS}"
expect_row "${BRAVO_KEY}" "${BRAVO_DM}" "${B_DM_TS}"
off_persona_answers "DM: alpha's DM" "${ALPHA_REF}" "${ALPHA_DIR}" "${ALPHA_LABEL}" "${ALPHA_DM}" "${A_DM_TS}"
reacting_persona_answers "DM: bravo's DM" "${BRAVO_REF}" "${BRAVO_DIR}" "${BRAVO_LABEL}" "${BRAVO_DM}" "${B_DM_TS}"
for row in "${ALPHA_KEY}|${ALPHA_DM}|${A_DM_TS}|${VIA_DM}" "${BRAVO_KEY}|${BRAVO_DM}|${B_DM_TS}|${VIA_DM}" \
    "${ALPHA_KEY}|${S1}|${D_TS}|${VIA_RECEIVE_ALL_SHARED}" "${BRAVO_KEY}|${S1}|${D_TS}|${VIA_RECEIVE_ALL_SHARED}"; do
    IFS='|' read -r key channel ts via <<< "${row}"
    queue_accepted "${key}" | jq -e -s --arg c "${channel}" --arg t "${ts}" --arg v "${via}" \
        'map(select(.channel == $c and .ts == $t and .via == $v)) | length == 1' > /dev/null \
        || fail "${key}: no one accepted record of ${channel} ts ${ts} with via ${via}"
done

# --- Open mode: the switch, sessions kept, one F1 mention of both ------
ALPHA_LAUNCHES="$(launch_counts "${ALPHA_REF}" "${ALPHA_START}")"
BRAVO_LAUNCHES="$(launch_counts "${BRAVO_REF}" "${BRAVO_START}")"
applied_before="$(count_log "${APPLIED_CLASS}")"
write_persona_config open
wait_for_file "${PENDING}" "${TICK_WAIT_S}" "switch on: config.json.pending never appeared"
wait_until 10 "switch on: the pending file never carried the switch's line" pending_has_line "${SWITCH_ON_LINE}"
check_pending_layout "switch on"
mv -f -- "${PENDING}" "${APPLY}"
wait_for_count "${APPLIED_CLASS}" $(( applied_before + 1 )) "${APPLY_WAIT_S}" "switch on: the confirmation was never applied"
configuration_record_matches "${CONFIG}" "${LAST}" reviewed > /dev/null \
    || fail "switch on: the authority's reviewed input is not config.json's bytes"
configuration_applied_is "${CONFIG}" "${LAST}" channel_mode "${OPEN_MODE}" \
    || fail "switch on: the applied configuration is not in open mode"

# Publish F1 through authenticated membership, preserving main's rule that
# changing mode alone never rewrites a saved channel choice.
choice_is() { [[ "$(shared_channel_saved "$1" "$2")" == "$3" ]]; }
for row in "${ALPHA}|${ALPHA_KEY}|${ALPHA_LABEL}|${ALPHA_BOT_USER}" "${BRAVO}|${BRAVO_KEY}|${BRAVO_LABEL}|${BRAVO_BOT_USER}"; do
    IFS='|' read -r who key label bot <<< "${row}"
    slack_stub_inventory_page "${label}" '' '' "${S1}" "${F1}"
    envelope="$(slack_stub_push "${label}" "$(slack_membership_event member_joined_channel "${label}" "${F1}" "$(scenario_ts)" "${bot}")")"
    wait_until "${EVENT_WAIT_S}" "open: ${label}'s F1 join was not acknowledged" \
        rec_at_least 1 event=ws-message "envelope_id=${envelope}"
    wait_until "${EVENT_WAIT_S}" "open: ${label}'s F1 join has no mentions choice" choice_is "${key}" "${F1}" mentions
    wait_membership_complete "${who}"
done

push_to "${F1}" channel "<@${ALPHA_BOT_USER}> <@${BRAVO_BOT_USER}> ${TEST_NAME} mention of both" \
    "${ALPHA_LABEL}" "${BRAVO_LABEL}"
F_TS="${PUSH_TS}"
expect_row "${ALPHA_KEY}" "${F1}" "${F_TS}"
expect_row "${BRAVO_KEY}" "${F1}" "${F_TS}"
off_persona_answers "open: alpha's F1 copy" "${ALPHA_REF}" "${ALPHA_DIR}" "${ALPHA_LABEL}" "${F1}" "${F_TS}"
reacting_persona_answers "open: bravo's F1 copy" "${BRAVO_REF}" "${BRAVO_DIR}" "${BRAVO_LABEL}" "${F1}" "${F_TS}"
for key in "${ALPHA_KEY}" "${BRAVO_KEY}"; do
    queue_accepted "${key}" | jq -e -s --arg c "${F1}" --arg t "${F_TS}" --arg v "${VIA_MENTION}" \
        'map(select(.channel == $c and .ts == $t and .via == $v)) | length == 1' > /dev/null \
        || fail "open: ${key} has no one accepted record of ${F1} ts ${F_TS} with via ${VIA_MENTION}"
done
# Read after a delivery and a reply on each persona's connection since the
# confirmation.
[[ "$(launch_counts "${ALPHA_REF}" "${ALPHA_START}")" == "${ALPHA_LAUNCHES}" ]] \
    || fail "switch on: a session registration or launch line for ${ALPHA} after the confirmation"
[[ "$(launch_counts "${BRAVO_REF}" "${BRAVO_START}")" == "${BRAVO_LAUNCHES}" ]] \
    || fail "switch on: a session registration or launch line for ${BRAVO} after the confirmation"

# --- Journal ----------------------------------------------------------------
mapfile -t ALPHA_ROWS < <(rows_of "${ALPHA_KEY}")
mapfile -t BRAVO_ROWS < <(rows_of "${BRAVO_KEY}")
mapfile -t CHARLIE_ROWS < <(rows_of "${CHARLIE_KEY}")
expect_journal "journal: alpha" "${ALPHA_KEY}" off - "${ALPHA_ROWS[@]}"
expect_journal "journal: bravo" "${BRAVO_KEY}" name "${QUEUED_REACTION}" "${BRAVO_ROWS[@]}"
expect_journal "journal: charlie" "${CHARLIE_KEY}" off - "${CHARLIE_ROWS[@]}"
[[ "$(count_log "$(delivery_line "${DELIVERED_LABEL}" "${CHARLIE_REF}" "${S1}" "${D_TS}")")" == 0 ]] \
    || fail "journal: charlie's S1 copy was delivered; its silent stub was to leave it undelivered"
CHARLIE_BEFORE="${SCENARIO_ROOT}/charlie-accepted-before-restart"
queue_accepted "${CHARLIE_KEY}" > "${CHARLIE_BEFORE}"

# --- Restart: charlie's undelivered Off record replayed --------------------
completions_before="$(count_log "${STARTUP_COMPLETE}")"
alpha_connected_before="$(count_log "$(session_connected "${ALPHA_REF}")")"
bravo_connected_before="$(count_log "$(session_connected "${BRAVO_REF}")")"
RESTART_MARK="$(log_mark)"
stop_server --stop-bots
start_server --live
wait_for_count "${STARTUP_COMPLETE}" $(( completions_before + 1 )) "${START_WAIT_S}" \
    "restart: the restarted server's start pass never completed"
wait_until "${SESSION_WAIT_S}" "restart: charlie's replayed S1 record was not reported received in the new run" \
    count_since_at_least "${RESTART_MARK}" "$(delivery_line "${RECEIVED_LABEL}" "${CHARLIE_REF}" "${S1}" "${D_TS}")" 1
queue_accepted "${CHARLIE_KEY}" > "${SCENARIO_ROOT}/charlie-accepted-after-restart"
cmp -s -- "${CHARLIE_BEFORE}" "${SCENARIO_ROOT}/charlie-accepted-after-restart" \
    || fail "restart: charlie's undelivered accepted record changed across the restart"
for who in "${ALPHA}" "${BRAVO}" "${CHARLIE}"; do wait_membership_complete "${who}"; done
# A later positive event on charlie's connection: a DM, accepted as Off too.
push_to "${CHARLIE_DM}" im "$(plain_text)" "${CHARLIE_LABEL}"
C_DM_TS="${PUSH_TS}"
expect_row "${CHARLIE_KEY}" "${CHARLIE_DM}" "${C_DM_TS}"
received "restart: charlie's DM" "${CHARLIE_REF}" "${CHARLIE_DM}" "${C_DM_TS}"
mapfile -t CHARLIE_ROWS < <(rows_of "${CHARLIE_KEY}")
expect_journal "restart: charlie" "${CHARLIE_KEY}" off - "${CHARLIE_ROWS[@]}"
[[ "$(reactions_of "${CHARLIE_LABEL}")" == '[]' ]] \
    || fail "restart: charlie's label has reaction calls: $(reactions_of "${CHARLIE_LABEL}")"
# Both reacting and Off personas came back; their sessions register again.
wait_for_count "$(session_connected "${ALPHA_REF}")" $(( alpha_connected_before + 1 )) "${SESSION_WAIT_S}" \
    "restart: ${ALPHA}'s MCP session never registered again"
wait_for_count "$(session_connected "${BRAVO_REF}")" $(( bravo_connected_before + 1 )) "${SESSION_WAIT_S}" \
    "restart: ${BRAVO}'s MCP session never registered again"

# --- Closing -----------------------------------------------------------------
# alpha's whole run, read after its last reply's result and bravo's last
# delivered remove.
[[ "$(reactions_of "${ALPHA_LABEL}")" == '[]' ]] \
    || fail "closing: alpha's label has reaction calls: $(reactions_of "${ALPHA_LABEL}")"
stop_server --stop-bots
port_closed "${SCENARIO_PORT}" || fail "closing: something still answers on 127.0.0.1:${SCENARIO_PORT}"
stop_tracked_pid "${STUB_PID}" 10 "the Slack stub did not exit on SIGTERM"

leak_files=("${SLACK_STATE_DIR}"/server.log* "${STUB_RECORD}")
for key in "${ALPHA_KEY}" "${BRAVO_KEY}" "${CHARLIE_KEY}"; do
    leak_files+=("${SLACK_STATE_DIR}/queue/${key}.jsonl")
done
for file in "${leak_files[@]}"; do
    [[ -f "${file}" ]] || fail "closing: ${file} is missing"
done
for file in "${STUB_BIN}"/stub-mcp-*.jsonl "${STUB_BIN}/stub-mcp-session.log" "${STUB_OUT}"; do
    if [[ -f "${file}" ]]; then
        leak_files+=("${file}")
    fi
done
n="$(count_token_like "${leak_files[@]}")"
[[ "${n}" == 0 ]] || fail "closing: ${n} token-like match(es) in server.log, the stub's record, the journals or the stub MCP session's records"

echo "PASS: ${TEST_NAME} (${SECONDS} s elapsed)"
