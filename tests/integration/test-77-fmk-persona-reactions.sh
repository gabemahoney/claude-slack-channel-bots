#!/usr/bin/env bash
# ci-requires: test-1
# Per-persona reactions (Epic AC1), real AD and stub workers against the live loopback Slack stub.
# alpha sets both reactions false; bravo omits both keys and inherits the queued then delivered
# defaults. One shared message in strict and in open channel mode, and each persona's own DM:
# durable acceptance, own-session final receipts, correlated MCP replies, posted answers and
# per-token reactions.add/remove order. bravo's displayed-states worker holds each Message until
# its manual receipt, so its queued stage is observed before delivery. Zero model calls, no pane reads.
set -euo pipefail
TEST_NAME="test-77-fmk-persona-reactions"
# shellcheck source=lib/scenario.sh
source "$(dirname "$0")/lib/scenario.sh"

# The image marker, scratch HOME and scratch state, before any step of this script.
require_ci_image "${TEST_NAME}"
require_scenario_home "${TEST_NAME}"
require_scenario_state "${TEST_NAME}"
for tool in bun jq python3; do
    command -v "${tool}" > /dev/null || fail "${tool} not on PATH"
done

PRINTER="${SCENARIO_FIXTURES}/fmk-texts.ts"
EVIDENCE="${SCENARIO_ROOT}/reactions"
mkdir -p "${EVIDENCE}" "${HOME}/.claude" "${SCENARIO_ROOT}/slack-stub"
printf '{}\n' | write_file "${HOME}/.claude/.claude.json" 600
SHARED="C0${SCENARIO_TAG^^}SHARED"
HUMAN="U0${SCENARIO_TAG^^}HUMAN"
QUEUED="$(bun "${PRINTER}" DEFAULT_QUEUED_ACK_REACTION)" || fail 'cannot print the queued reaction default'
DELIVERED_ACK="$(bun "${PRINTER}" DEFAULT_ACK_REACTION)" || fail 'cannot print the delivered reaction default'
[[ -n "${QUEUED}" && -n "${DELIVERED_ACK}" && "${QUEUED}" != "${DELIVERED_ACK}" ]] \
    || fail 'the reaction defaults do not name two distinct stages'
RECEIVED="$(bun "${PRINTER}" MESSAGE_RECEIVED)" || fail 'cannot print the received label'
DELIVERED="$(bun "${PRINTER}" MESSAGE_DELIVERED)" || fail 'cannot print the delivered label'
SWITCH_KEY="$(bun "${PRINTER}" MODE_SWITCH_SETTING)" || fail 'cannot print the mode switch key'
STRICT="$(bun "${PRINTER}" channelModeOf strict)" || fail 'cannot print strict mode'
OPEN="$(bun "${PRINTER}" channelModeOf open)" || fail 'cannot print open mode'
APPLIED_LABEL="$(bun "${PRINTER}" RELOAD_APPLIED)" || fail 'cannot print the reload-applied label'
APPLIED_CLASS="[slack] ${APPLIED_LABEL}:"

declare -A NAME KEY ID WORK LABEL DM HASH SID QHIST CH TS SEQ COUNT POST_SEQ
TARGETS=()
for who in alpha bravo; do
    NAME[${who}]="${SCENARIO_TAG}_${who}"
    KEY[${who}]="$(persona_key "${NAME[${who}]}")"
    ID[${who}]="$(bun "${PRINTER}" personaInstanceId "${KEY[${who}]}")" || fail "cannot print ${who}'s instance id"
    WORK[${who}]="$(make_workdir "${who}")"
    LABEL[${who}]="${SCENARIO_TAG}${who}"
    DM[${who}]="D0${SCENARIO_TAG^^}${who^^}"
    QHIST[${who}]="${EVIDENCE}/${who}-queue.jsonl"
    COUNT[${who}]=0
    touch "${QHIST[${who}]}"
    # Each persona's own client: fixture tokens only in its credentials file;
    # evidence compares the stub's label and the token's 12-hex hash.
    jq -nc --arg bot "$(fake_token bot "${LABEL[${who}]}")" --arg app "$(fake_token app "${LABEL[${who}]}")" \
        '{bot_token:$bot,app_token:$app}' | write_file "${SCENARIO_ROOT}/${who}.credentials.json" 600
    bot="$(fake_token bot "${LABEL[${who}]}")"
    HASH[${who}]="$(printf '%s' "${bot}" | sha256sum | cut -c1-12)"
    unset bot
done
[[ "${HASH[alpha]}" =~ ^[0-9a-f]{12}$ && "${HASH[bravo]}" =~ ^[0-9a-f]{12}$ && "${HASH[alpha]}" != "${HASH[bravo]}" ]] \
    || fail 'the two personas do not have distinct token hashes'
SWITCH_ON_LINE="$(bun "${PRINTER}" modeSwitchLine "${OPEN}" "${NAME[alpha]}" "${NAME[bravo]}")" || fail 'cannot print the mode switch line'
REACTIONS_WANT="$(jq -cn --arg forbidden "${LABEL[alpha]}" --arg client "${LABEL[bravo]}" --arg hash "${HASH[bravo]}" \
    --arg queued "${QUEUED}" --arg delivered "${DELIVERED_ACK}" \
    '{forbidden:$forbidden, client:$client, hash:$hash, queued:$queued, delivered:$delivered}')"

# alpha's worker receipts at once; bravo's holds each Message for its manual receipt.
stub_mode "${WORK[alpha]}" "${STUB_MODE_AT_ONCE}"
shared_stub_permission_setup "${WORK[bravo]}" > "${EVIDENCE}/bravo-mode.json"
jq -e --arg mode "${STUB_MODE_DISPLAYED_STATES}" '.mode == $mode' "${EVIDENCE}/bravo-mode.json" > /dev/null \
    || fail "bravo's worker was not selected for held receipts"

# Keep evidence private until EXIT scans every output surface after teardown.
# shellcheck disable=SC2034 # scenario.sh reads these in this shell.
SCENARIO_LOG_TAIL_LINES=0
# shellcheck disable=SC2034
SCENARIO_SHIM_DIAGNOSTICS="${SCENARIO_ROOT}/reactions-closing.err"
t77_leaks() {
    local files=() file n
    while IFS= read -r file; do files+=("${file}"); done < <(
        find "${EVIDENCE}" "${SLACK_STATE_DIR}" "${SCENARIO_ROOT}/slack-stub" "${HOME}/.claude/projects" -type f -print 2>/dev/null
        find "${SCENARIO_ROOT}" -maxdepth 1 -type f \( -name '*.out' -o -name '*.err' \) -print
        find "${SCENARIO_BIN}" -maxdepth 1 -type f -name 'stub-claude-hooks.*' -print
    )
    # shellcheck disable=SC2031 # Initialized by scenario.sh in this shell; its unrelated query subshells do not replace it.
    files+=("${SCENARIO_AD_SHIM_LOG}" "${SCENARIO_TMUX_SHIM_LOG}" "${SCENARIO_CSCB_RECORD}" "${SCENARIO_AD_ROOT}/ad-trail.jsonl")
    n="$(count_token_like "${files[@]}")"
    [[ "${n}" == 0 ]] || fail 'reaction evidence contains token-like output'
    if [[ -f "${SCENARIO_SLACK_RECORD:-}" ]]; then
        jq -se 'all(.[]; .event != "api" or .args_token_like == false)' "${SCENARIO_SLACK_RECORD}" > /dev/null \
            || fail 'Slack leak metadata missing or unsafe'
    fi
    [[ ! -f "${SCENARIO_SHIM_DIAGNOSTICS}" ]] || cat "${SCENARIO_SHIM_DIAGNOSTICS}" >&2
    echo 'recorded: Test 77 output/worker/AD/Slack leak scan passed'
}
on_exit t77_leaks

# Both apps are members of the one shared channel; any other token is refused.
jq -nc --arg a "${LABEL[alpha]}" --arg b "${LABEL[bravo]}" --arg shared "${SHARED}" --arg tag "${SCENARIO_TAG^^}" '
  def token($l; $who): {"suffix": $l, "label": $l, "user_id": ("U0" + $tag + $who), "bot_id": ("B0" + $tag + $who),
    "memberships": [$shared], "auth": "ok", "connections": "ok"};
  {"tokens": [token($a; "ALPHA"), token($b; "BRAVO")], "default": {"auth": "invalid_auth", "connections": "invalid_auth"}}' \
    | write_file "${SCENARIO_ROOT}/slack-stub/control.json"
SCENARIO_SLACK_RECORD="${SCENARIO_ROOT}/slack-stub/record.jsonl"
bun "${SCENARIO_FIXTURES}/slack-stub-server.ts" --record "${SCENARIO_SLACK_RECORD}" \
    --control "${SCENARIO_ROOT}/slack-stub/control.json" --ready-file "${SCENARIO_ROOT}/slack-stub/ready.json" \
    > "${SCENARIO_ROOT}/slack-stub/out" 2>&1 &
SLACK_STUB_PID=$!
track_pid "${SLACK_STUB_PID}"
wait_for_file "${SCENARIO_ROOT}/slack-stub/ready.json" 20 'Slack stub not ready'
export CSCB_SLACK_API_URL
CSCB_SLACK_API_URL="$(jq -er .api_url "${SCENARIO_ROOT}/slack-stub/ready.json")"
[[ "${CSCB_SLACK_API_URL}" =~ ^http://127\.0\.0\.1:[0-9]+/api/$ ]] || fail 'the Slack stub URL is not loopback'
SCENARIO_SLACK_STUB_URL="${CSCB_SLACK_API_URL%/api/}"

# t77_config <mode>: alpha with both reactions false, bravo with neither key and
# no top-level reaction key; <mode> empty leaves channel_mode at its strict default.
t77_config() {
    jq -nc --arg switch "${SWITCH_KEY}" --arg mode "$1" --arg shared "${SHARED}" --arg cfg "${HOME}/.claude" \
        --arg an "${NAME[alpha]}" --arg aw "${WORK[alpha]}" --arg ac "${SCENARIO_ROOT}/alpha.credentials.json" \
        --arg bn "${NAME[bravo]}" --arg bw "${WORK[bravo]}" --arg bc "${SCENARIO_ROOT}/bravo.credentials.json" \
        --argjson port "${SCENARIO_PORT}" '
      def persona($n; $w; $c; $cfg; $shared): {name: $n, agent: "claude", agent_delivery: "busy_send", working_directory: $w,
        claude_config_dir: $cfg, credentials_file: $c, channels: [{id: $shared, delivery: "all"}],
        permission_prompts: $shared, dm: {enabled: true}};
      {personas: [persona($an; $aw; $ac; $cfg; $shared) + {queued_ack_reaction: false, ack_reaction: false},
          persona($bn; $bw; $bc; $cfg; $shared)],
        bind: "127.0.0.1", port: $port, health_check_interval: 0, exit_timeout: 5, stop_hook_bootstrap: false}
      + (if $mode == "" then {} else {($switch): $mode} end)' | write_config
}

# --- Pure predicates over captured files (tests/persona-reactions-scenario.test.ts runs them) ---

# t77_target_calls <api-records> <want-json> <channel> <ts> <count> [<reply-seq>]
# True when every reactions.add/remove so far is bravo's own successful bot-token
# call, and the calls on this one message are exactly the first <count> stages of
# queued add, queued remove, delivered add, delivered remove, in seq order. At 4,
# the delivered add precedes the reply post <reply-seq> and the delivered remove follows it.
t77_target_calls() {
    jq -se --argjson w "$2" --arg channel "$3" --arg ts "$4" --argjson n "$5" --argjson reply "${6:-0}" '
      def stages($w): [{method: "reactions.add", name: $w.queued}, {method: "reactions.remove", name: $w.queued},
        {method: "reactions.add", name: $w.delivered}, {method: "reactions.remove", name: $w.delivered}];
      def own($w): .label == $w.client and .label != $w.forbidden and .token_kind == "bot" and .token_hash == $w.hash
        and .answer == "ok" and .status == 200 and .args_token_like == false;
      [.[] | select(.event == "api" and (.method == "reactions.add" or .method == "reactions.remove"))] | sort_by(.seq) | . as $all
      | [$all[] | select(.channel == $channel and .timestamp == $ts)] as $mine
      | $n >= 1 and $n <= 4 and all($all[]; own($w))
        and [$mine[] | {method, name}] == (stages($w) | .[0:$n])
        and ($n < 4 or ($mine[2].seq < $reply and $reply < $mine[3].seq))
    ' "$1" > /dev/null
}

# t77_reaction_verdict <api-records> <want-json-with-targets>
# The whole scenario: no call by alpha or any other client, exactly four calls on
# each distinct bravo message (queued add, queued remove, delivered add, delivered
# remove) with its first correlated reply post between the last two, and no call
# on any other message.
t77_reaction_verdict() {
    jq -se --argjson w "$2" '
      def stages($w): [{method: "reactions.add", name: $w.queued}, {method: "reactions.remove", name: $w.queued},
        {method: "reactions.add", name: $w.delivered}, {method: "reactions.remove", name: $w.delivered}];
      def own($w): .label == $w.client and .label != $w.forbidden and .token_kind == "bot" and .token_hash == $w.hash
        and .answer == "ok" and .status == 200 and .args_token_like == false;
      [.[] | select(.event == "api" and (.method == "reactions.add" or .method == "reactions.remove"))] | sort_by(.seq) | . as $all
      | ($w.targets | length) > 0
        and ($w.targets | map([.channel, .ts]) | unique | length) == ($w.targets | length)
        and all($all[]; own($w))
        and ($all | length) == 4 * ($w.targets | length)
        and all($w.targets[]; . as $t | [$all[] | select(.channel == $t.channel and .timestamp == $t.ts)] as $mine
          | [$mine[] | {method, name}] == stages($w) and $mine[2].seq < $t.reply_seq and $t.reply_seq < $mine[3].seq)
    ' "$1" > /dev/null
}

# t77_client_calls <api-records> <label> <hash>: how many reactions.add/remove
# calls carried that client's label or token hash.
t77_client_calls() {
    jq -s --arg client "$2" --arg hash "$3" '[.[] | select(.event == "api"
        and (.method == "reactions.add" or .method == "reactions.remove")
        and (.label == $client or .token_hash == $hash))] | length' "$1"
}

# t77_accepted <queue-snapshot> <want-json>
# Exactly one full acceptance of the message, with its identity, route and the
# receiving persona's stored reaction field (the name, or the Off flag), nothing else.
t77_accepted() {
    jq -se --argjson w "$2" '
      [.[] | select(.kind == "accepted" and (has("compact") | not) and .channel == $w.channel and .ts == $w.ts)] as $hits
      | ($hits | length) == 1
        and ($hits[0] | .source == "slack" and .key == {chat_id: $w.channel, ts: $w.ts} and .user == $w.user
          and .text == $w.text and .channel_type == $w.channel_type and .via == $w.via
          and (has("thread_ts") | not) and (has("hold") | not)
          and with_entries(select(.key | startswith("queued_ack_reaction"))) == $w.reaction)
    ' "$1" > /dev/null
}

# t77_final_receipt <queue-snapshot> <want-json>
# One covered final receipt (part 1) for the accepted seq, whose AD request is this
# persona's own unrefused submission in its own instance and conversation.
t77_final_receipt() {
    jq -se --argjson w "$2" '
      [.[] | select(.seq == $w.seq)] as $rows
      | [$rows[] | select(.kind == "delivered")] as $done
      | [$rows[] | select(.kind == "refused") | .attempt] as $refused
      | ($done | length) == 1 and $done[0].part == 1 and ($done[0].ad | type) == "object"
        and $done[0].ad.session_id == $w.session_id and ($done[0].receipt.uuid | type) == "string"
        and ([$rows[] | select(.kind == "submitted" and .part == 1 and .delivery_request_id == $done[0].receipt.uuid
              and .instance_id == $w.instance_id and .session_id == $w.session_id)
            | .attempt as $a | select(($refused | map(select(. == $a)) | length) == 0)] | length) == 1
    ' "$1" > /dev/null
}

# t77_same_acceptance <snapshot-a> <snapshot-b> <channel> <ts>
# Both personas durably accepted one logical shared message: one full acceptance
# each, with equal source, key, conversation, ts, type, author, body and route.
t77_same_acceptance() {
    jq -ne --slurpfile a "$1" --slurpfile b "$2" --arg channel "$3" --arg ts "$4" '
      def one($rows): [$rows[] | select(.kind == "accepted" and (has("compact") | not) and .channel == $channel and .ts == $ts)
        | {source, key, channel, ts, channel_type, user, text, via}];
      (one($a) | length) == 1 and one($a) == one($b)
    ' > /dev/null
}

# --- Live observations ---------------------------------------------------------

# Failure-only metadata: each reaction call's seq, method, name, client and whether
# it carried bravo's token and targeted the current message; no ids or hashes.
t77_diagnose() {
    local who
    echo "diagnostics: Test 77 $1 (metadata only)" >&2
    if slack_stub_records api > "${EVIDENCE}/diagnose-api.jsonl" 2> /dev/null; then
        jq -sc --arg channel "${CH[bravo]:-}" --arg ts "${TS[bravo]:-}" --arg hash "${HASH[bravo]}" '
          [.[] | select(.method == "reactions.add" or .method == "reactions.remove")] | sort_by(.seq)
          | map({seq, method, name, client: .label, kind: .token_kind, bravo_token: (.token_hash == $hash),
              answer, current_message: (.channel == $channel and .timestamp == $ts)})
        ' "${EVIDENCE}/diagnose-api.jsonl" >&2 || echo 'diagnostics: reaction calls unavailable' >&2
    else
        echo 'diagnostics: reaction calls unavailable' >&2
    fi
    for who in alpha bravo; do
        [[ ! -s "${EVIDENCE}/${who}-receipts.json" ]] || jq -c --arg who "${who}" \
            '{persona: $who, accepted, complete, incomplete}' "${EVIDENCE}/${who}-receipts.json" >&2 || :
    done
}
t77_wait() {
    local bound="$1" step="$2"; shift 2
    _scenario_check_timeout "${bound}" "${step}"
    _scenario_poll_until "${bound}" "$@" && return 0
    t77_diagnose "${step}"
    fail "${step} (not within ${bound}s)"
}
# The persona's own AD row: live, covered Busy Send, its conversation and MCP connection.
t77_ready() {
    local who="$1" row
    ad_capture get --instance-id "${ID[${who}]}"
    (( AD_RC == 0 )) || return 1
    row="$(cat "${AD_OUT}")"
    jq -e --arg id "${ID[${who}]}" --arg key "${KEY[${who}]}" --arg cwd "${WORK[${who}]}" \
        '.instance_id==$id and .labels.persona==$key and .labels.service=="cscb" and .agent=="claude"
         and .cwd==$cwd and .state=="waiting" and .busy_send=="covered"
         and (.session_id|type=="string" and length>0) and (.jsonl_path|type=="string" and length>0)' \
        <<< "${row}" > /dev/null || return 1
    [[ -s "$(jq -r .jsonl_path <<< "${row}")" ]] || return 1
    (( $(count_log "$(matcher '[slack] Session connected: persona ' "(key=${KEY[${who}]})")") > 0 ))
}
# One retained union of the persona's journal observations.
t77_snapshot() {
    [[ -f "${SLACK_STATE_DIR}/queue/${KEY[$1]}.jsonl" ]] || return 1
    shared_queue_snapshot "${QHIST[$1]}" "${KEY[$1]}" "${QHIST[$1]}"
}
t77_has_acceptance() {
    t77_snapshot "$1" || return 1
    t77_accepted "${QHIST[$1]}" "$2"
}
t77_seq_of() {
    jq -ser --arg channel "${CH[$1]}" --arg ts "${TS[$1]}" \
        '[.[] | select(.kind == "accepted" and (has("compact") | not) and .channel == $channel and .ts == $ts) | .seq]
         | if length == 1 then .[0] else error("not one acceptance") end' "${QHIST[$1]}"
}
# t77_acceptance_want <who> <body> <channel-type> <via>
t77_acceptance_want() {
    local reaction='{"queued_ack_reaction_off":true}'
    [[ "$1" == alpha ]] || reaction="$(jq -cn --arg queued "${QUEUED}" '{queued_ack_reaction: $queued}')"
    jq -cn --arg channel "${CH[$1]}" --arg ts "${TS[$1]}" --arg user "${HUMAN}" --arg text "$2" \
        --arg kind "$3" --arg via "$4" --argjson reaction "${reaction}" \
        '{channel: $channel, ts: $ts, user: $user, text: $text, channel_type: $kind, via: $via, reaction: $reaction}'
}
# t77_line <diagnostic-label> <who>: that persona's line for its current message.
t77_line() {
    matcher "[slack] $1: persona=$(persona_ref "${NAME[$2]}") source=slack chat_id=\"${CH[$2]}\" ts=\"${TS[$2]}\" sender_id=\"${HUMAN}\""
}
# t77_stage <count> [<reply-seq>]: bravo's calls on its current message so far.
t77_stage() {
    slack_stub_records api > "${EVIDENCE}/api.jsonl" || return 1
    t77_target_calls "${EVIDENCE}/api.jsonl" "${REACTIONS_WANT}" "${CH[bravo]}" "${TS[bravo]}" "$1" "${2:-0}"
}
# Own-session receipt evidence (production parser over the worker transcript).
t77_receipts() {
    t77_snapshot "$1" || return 1
    shared_queue_receipts "${KEY[$1]}" "${QHIST[$1]}" "${QHIST[$1]}" \
        > "${EVIDENCE}/$1-receipts.json" 2> "${EVIDENCE}/$1-receipts.err"
}
# Accepted and still unreceipted: no part receipted, no delivered record.
t77_pending() {
    t77_receipts "$1" || return 1
    jq -e --argjson n "${COUNT[$1]}" --argjson seq "${SEQ[$1]}" \
        '.complete == false and .accepted == $n and .incomplete == 1 and .first_incomplete[0].seq == $seq
         and .first_incomplete[0].receipted_parts == 0' "${EVIDENCE}/$1-receipts.json" > /dev/null || return 1
    jq -se --argjson seq "${SEQ[$1]}" 'all(.[]; .kind != "delivered" or .seq != $seq)' "${QHIST[$1]}" > /dev/null
}
# The current message's covered final receipt, and every accepted item receipted.
t77_receipted() {
    local want
    t77_receipts "$1" || return 1
    want="$(jq -cn --argjson seq "${SEQ[$1]}" --arg id "${ID[$1]}" --arg sid "${SID[$1]}" \
        '{seq: $seq, instance_id: $id, session_id: $sid}')"
    t77_final_receipt "${QHIST[$1]}" "${want}" || return 1
    jq -e --argjson n "${COUNT[$1]}" '.complete == true and .accepted == $n and .incomplete == 0' \
        "${EVIDENCE}/$1-receipts.json" > /dev/null
}
# t77_reply <leg> <who>: the persona's own MCP reply naming the message, its tool
# result and the one answer posted with its own bot token.
t77_reply() {
    local leg="$1" who="$2" mark text args line is_error result re ts post seq
    mark="$(slack_post_mark)"
    text="$(scenario_text "${leg} reply ${who}")"
    args="$(jq -cn --arg c "${CH[${who}]}" --arg t "${text}" --arg m "${TS[${who}]}" '{chat_id: $c, reply_in: "channel", text: $t, message_id: $m}')"
    line="$(stub_session_call "${WORK[${who}]}" reply "${args}")"
    jq -e 'has("error") | not' <<< "${line}" > /dev/null || fail "${leg}: ${who}'s reply ended without a tool result"
    is_error="$(jq -r .isError <<< "${line}")"
    result="$(jq -r .text <<< "${line}")"
    re="^Sent 1 message\\(s\\) to ${CH[${who}]} \\[ts: ([0-9]+\\.[0-9]{6})\\]$"
    [[ "${is_error}" == false && "${result}" =~ ${re} ]] || fail "${leg}: ${who}'s reply did not succeed (isError ${is_error})"
    ts="${BASH_REMATCH[1]}"
    post="$(slack_wait_successful_post "${LABEL[${who}]}" "${CH[${who}]}" "${mark}" "${text}")"
    [[ "$(jq -r .ts <<< "${post}")" == "${ts}" ]] || fail "${leg}: ${who}'s posted answer is not its reply's message"
    seq="$(jq -er .seq <<< "${post}")"
    slack_stub_records api method=chat.postMessage "seq=${seq}" | jq -se --arg hash "${HASH[${who}]}" \
        'length == 1 and .[0].token_kind == "bot" and .[0].token_hash == $hash' > /dev/null \
        || fail "${leg}: ${who}'s answer was not posted with its own bot token"
    POST_SEQ[${who}]="${seq}"
}

# t77_leg <leg> <shared|dm>: one logical input per persona, then each stage in order.
t77_leg() {
    local leg="$1" shape="$2" body ts kind flag via who envelope want release identity
    body="$(scenario_text "${leg} message")"
    if [[ "${shape}" == shared ]]; then
        ts="$(scenario_ts)"; kind=channel; flag=false; via=receive_all_shared
        for who in alpha bravo; do CH[${who}]="${SHARED}"; TS[${who}]="${ts}"; done
    else
        # One Slack DM cannot be shared by two apps: each app's own DM, the same body.
        kind=im; flag=''; via=dm
        for who in alpha bravo; do CH[${who}]="${DM[${who}]}"; TS[${who}]="$(scenario_ts)"; done
    fi
    # Each app's own envelope of the message: exactly one ACK each.
    for who in alpha bravo; do
        envelope="$(slack_push_message "${LABEL[${who}]}" "${CH[${who}]}" "${body}" "${TS[${who}]}" "${HUMAN}" "${kind}" "${flag}")"
        slack_wait_one_ack "${envelope}"
    done
    for who in alpha bravo; do
        COUNT[${who}]=$(( COUNT[${who}] + 1 ))
        want="$(t77_acceptance_want "${who}" "${body}" "${kind}" "${via}")"
        t77_wait 30 "${leg}: ${who} did not durably accept the message exactly once" t77_has_acceptance "${who}" "${want}"
        SEQ[${who}]="$(t77_seq_of "${who}")" || fail "${leg}: ${who}'s acceptance has no single seq"
        wait_for_count "$(t77_line "${RECEIVED}" "${who}")" 1 30 "${leg}: ${who} reported no received message"
    done
    if [[ "${shape}" == shared ]]; then
        t77_same_acceptance "${QHIST[alpha]}" "${QHIST[bravo]}" "${SHARED}" "${ts}" \
            || fail "${leg}: the two acceptances are not one shared message"
    fi
    # bravo's queued stage, observed while its worker still holds the Message.
    t77_wait 30 "${leg}: bravo's queued reaction is not its only call on the message" t77_stage 1
    # Stable until the release below, so the bounded wait only absorbs a transient evidence read.
    t77_wait 30 "${leg}: bravo's message is not held unreceipted before its release" t77_pending bravo
    [[ "$(count_log "$(t77_line "${DELIVERED}" bravo)")" == 0 ]] || fail "${leg}: bravo reported delivery before its release"
    # alpha's own final receipt from its at-once worker.
    t77_wait 90 "${leg}: alpha has no own-session final receipt" t77_receipted alpha
    wait_for_count "$(t77_line "${DELIVERED}" alpha)" 1 30 "${leg}: alpha reported no delivered message"
    # bravo's one held Message, released by its exact accepted identity.
    identity="$(jq -cn --arg c "${CH[bravo]}" --arg t "${TS[bravo]}" '{channel: $c, ts: $t}')"
    release="$(shared_stub_permission receipt "${WORK[bravo]}" "${KEY[bravo]}" "${identity}" "${EVIDENCE}/bravo-receipt-archive.jsonl")" \
        || fail "${leg}: bravo's exact Message release was unobserved"
    jq -e --arg id "${ID[bravo]}" --arg sid "${SID[bravo]}" \
        '.instance_id == $id and .session_id == $sid and .command == "receipt" and .covered == true and .wake_ended == true' \
        <<< "${release}" > /dev/null || fail "${leg}: bravo's release was not its own covered one-Message wake"
    t77_wait 90 "${leg}: bravo has no own-session final receipt" t77_receipted bravo
    wait_for_count "$(t77_line "${DELIVERED}" bravo)" 1 30 "${leg}: bravo reported no delivered message"
    t77_wait 30 "${leg}: bravo did not remove its queued reaction before adding its delivered one" t77_stage 3
    # First correlated replies; bravo's delivered reaction goes only after its own post.
    t77_reply "${leg}" alpha
    t77_reply "${leg}" bravo
    t77_wait 30 "${leg}: bravo's delivered reaction was not removed after its first correlated reply" \
        t77_stage 4 "${POST_SEQ[bravo]}"
    # Completed work on both connections bounds these windows: alpha's calls are
    # zero after its acceptance, receipt and answered reply, and bravo's later work.
    [[ "$(t77_client_calls "${EVIDENCE}/api.jsonl" "${LABEL[alpha]}" "${HASH[alpha]}")" == 0 ]] \
        || fail "${leg}: alpha's client made an acknowledgement reaction call"
    for who in alpha bravo; do
        t77_snapshot "${who}" || fail "${leg}: ${who}'s queue evidence is unavailable"
        t77_accepted "${QHIST[${who}]}" "$(t77_acceptance_want "${who}" "${body}" "${kind}" "${via}")" \
            || fail "${leg}: ${who}'s acceptance changed or repeated"
        [[ "$(count_log "$(t77_line "${RECEIVED}" "${who}")")" == 1 && "$(count_log "$(t77_line "${DELIVERED}" "${who}")")" == 1 ]] \
            || fail "${leg}: ${who} reported the message other than once"
    done
    TARGETS+=("$(jq -cn --arg c "${CH[bravo]}" --arg t "${TS[bravo]}" --argjson r "${POST_SEQ[bravo]}" \
        '{channel: $c, ts: $t, reply_seq: $r}')")
    printf 'recorded: Test 77 %s: alpha seq=%s receipted and answered, no reaction call; bravo seq=%s queued, delivered, cleared after post seq=%s\n' \
        "${leg}" "${SEQ[alpha]}" "${SEQ[bravo]}" "${POST_SEQ[bravo]}"
}

# The confirmed switch to open mode, applied in place with both sessions kept.
t77_switch_open() {
    local config="${SLACK_STATE_DIR}/config.json" last="${SLACK_STATE_DIR}/config.json.last-applied"
    local pending="${SLACK_STATE_DIR}/config.json.pending" apply="${SLACK_STATE_DIR}/config.json.apply" before who
    before="$(count_log "${APPLIED_CLASS}")"
    t77_config "${OPEN}"
    wait_for_file "${pending}" 30 'open switch: config.json.pending never appeared'
    wait_until 30 'open switch: the pending file never carried the mode line' pending_has_line "${SWITCH_ON_LINE}"
    check_pending_layout 'open switch'
    mv -f -- "${pending}" "${apply}"
    wait_for_count "${APPLIED_CLASS}" "$(( before + 1 ))" 30 'open switch: the confirmation was never applied'
    wait_until 30 'open switch: the confirmation file was not consumed' test ! -e "${apply}"
    configuration_record_matches "${config}" "${last}" reviewed > /dev/null \
        || fail "open switch: the authority's reviewed input is not config.json's bytes"
    configuration_applied_is "${config}" "${last}" channel_mode "${OPEN}" \
        || fail 'open switch: the applied configuration is not in open mode'
    for who in alpha bravo; do wait_membership_complete "${KEY[${who}]}"; done
}

t77_config ''
start_server --live
wait_for_log "$(completion_match 2)" 150 'the two personas never completed startup'
for who in alpha bravo; do
    t77_wait 150 "${who} is not live, covered and MCP-connected" t77_ready "${who}"
    SID[${who}]="$(jq -er .session_id "${AD_OUT}")"
    wait_membership_complete "${KEY[${who}]}"
done
configuration_applied_is "${SLACK_STATE_DIR}/config.json" "${SLACK_STATE_DIR}/config.json.last-applied" channel_mode "${STRICT}" \
    || fail 'the applied configuration is not in strict mode'

t77_leg strict-shared shared
t77_leg strict-dm dm
t77_switch_open
t77_leg open-shared shared

# Both workers kept their conversations: no Launch replaced either persona's reactions.
for who in alpha bravo; do
    ad_capture_retry get --instance-id "${ID[${who}]}"
    (( AD_RC == 0 )) && jq -e --arg sid "${SID[${who}]}" '.session_id == $sid' "${AD_OUT}" > /dev/null \
        || fail "${who}'s conversation changed during the scenario"
done
stop_server --stop-bots
port_closed "${SCENARIO_PORT}" || fail 'the server port is still open after stop'
# The server has exited, so no CSCB Slack call can follow: this record is the
# whole scenario's acknowledgement history, bounded by completed work.
slack_stub_records api > "${EVIDENCE}/api-final.jsonl"
[[ "$(t77_client_calls "${EVIDENCE}/api-final.jsonl" "${LABEL[alpha]}" "${HASH[alpha]}")" == 0 ]] \
    || fail "alpha's client made an acknowledgement reaction call"
VERDICT_WANT="$(printf '%s\n' "${TARGETS[@]}" | jq -sc --argjson w "${REACTIONS_WANT}" '$w + {targets: .}')"
t77_reaction_verdict "${EVIDENCE}/api-final.jsonl" "${VERDICT_WANT}" || {
    t77_diagnose 'final reaction verdict'
    fail "the scenario's reaction calls are not exactly bravo's four on each of its messages"
}
echo "recorded: Test 77 reactions: alpha 0 calls; bravo $(( 4 * ${#TARGETS[@]} )) calls, 4 per message on ${#TARGETS[@]} messages"
stop_tracked_pid "${SLACK_STUB_PID}" 10 'the Slack stub did not stop'
t77_leaks
assert_no_server_tmux
assert_no_cscb_include_finished
assert_no_cscb_delete
echo "PASS: ${TEST_NAME}"
