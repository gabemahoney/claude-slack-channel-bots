#!/usr/bin/env bash
# real native Claude; all state belongs to this container.
set -euo pipefail
TEST_NAME="test-33-fmk-real-keys"
source "$(dirname "$0")/lib/scenario.sh"
source "$(dirname "$0")/lib/real-scenario.sh"
source "$(dirname "$0")/lib/real-recovery.sh"
CASE_ASSERT="${SCENARIO_FIXTURES}/real-case-assertions.ts"
# Receipt proofs complete their delivery wait (after --), so a reply reminder
# accepted after the wait's audit is awaited rather than raced.
case_assert() { bun "${CASE_ASSERT}" "$1" "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "${@:2}"; }
# Preserve transport and durable evidence before the isolated HOME is removed.
retain_key_evidence() {
    python3 - "${SCENARIO_AD_SHIM_LOG}" "${SLACK_STATE_DIR}" <<'PY_EVIDENCE'
import json, pathlib, sys
shim, state = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
files = [('shim.log', shim), ('server.log', state / 'server.log')]
for directory in ('queue', 'receipt-history'):
    files.extend((str(path.relative_to(state)), path) for path in sorted((state / directory).glob('*.jsonl')))
for name, path in files:
    for line in path.read_text().splitlines():
        print('recorded: key-evidence ' + json.dumps({'file': name, 'line': line}))
PY_EVIDENCE
}
on_exit retain_key_evidence
# Assign the Slack identity before arming the fault, so an earlier queued
# reminder cannot consume it. Restart retries retain the same identity.
key_fault() {
    KEY_FAULT_TS="${4:-$(date +%s.%6N)}"
    local file="${SCENARIO_AD_SHIM_LOG%.log}.faults"
    # Share the shim's stable lock, as real_fault does for unscoped rules.
    {
        flock -x 8
        if [[ "$1" == send_mode=steer_turn && $# == 4 ]]; then
            # Restart after two refusals leaves one count. Replace the old
            # rule atomically, so re-arming one cannot add a second refusal.
            python3 - "${file}" "$1" "$2" "$3" "$(real_instance "${REAL_KEY}"):${KEY_FAULT_TS}" <<'REARM'
import os, pathlib, sys
name, match, action, count, target = sys.argv[1:]
p = pathlib.Path(name)
rows = p.read_text().splitlines() if p.exists() else []
rows = [r for r in rows if not (len(r.split()) == 5 and r.split()[:3] == ['send-keys', match, action] and r.split()[4] == target)]
rows.append(f'send-keys {match} {action} {count} {target}')
tmp = p.with_name(p.name + f'.rearm.{os.getpid()}')
tmp.write_text('\n'.join(rows) + '\n')
tmp.replace(p)
REARM
        else
            printf 'send-keys %s %s %s %s:%s\n' "$1" "$2" "$3" \
                "$(real_instance "${REAL_KEY}")" "${KEY_FAULT_TS}" >> "${file}"
        fi
    } 8> "${file}.lock"
}
bash "${SCENARIO_FIXTURES}/key-fault-controls.sh" "${SCENARIO_ROOT}"
real_prepare
real_persona keys
real_write_config
real_start_stub
start_server --live
real_wait_launch "${REAL_KEY}"
FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${FAULT_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        key_fault send_mode=steer_turn unknown-typed 1
        ;;
    not_covered)
key_fault key=Enter swallow 1
        ;;
esac
real_dm "${REAL_LABEL}" 'one swallowed Enter' "${KEY_FAULT_TS}"
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    wait_until 180 'covered reply fault not consumed' case_assert covered-send-fault "${FAULT_MARK}"
else
wait_until 180 'Enter was not swallowed' case_assert enter-fault 1
fi
real_record_state "${REAL_KEY}"
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    real_wait_delivery "${REAL_KEY}" 1 -- case_assert covered-lost-reply-proof 1 "${FAULT_MARK}"
else
real_wait_delivery "${REAL_KEY}" 1 -- case_assert key-proof 1 enter
fi
real_wait_idle "${REAL_KEY}"
FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${FAULT_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        key_fault send_mode=steer_turn cant-send=held_count 1
        ;;
    not_covered)
key_fault no_enter swallow 1
        ;;
esac
real_dm "${REAL_LABEL}" 'one swallowed text' "${KEY_FAULT_TS}"
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    wait_until 180 'covered text refusal not consumed' case_assert covered-refusal-fault "${FAULT_MARK}" 1
    real_wait_delivery "${REAL_KEY}" 2 -- case_assert covered-refusal-proof 2 "${FAULT_MARK}" 1
else
real_wait_delivery "${REAL_KEY}" 2 -- case_assert key-proof 2 retype
fi
real_wait_idle "${REAL_KEY}"
FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${FAULT_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        key_fault send_mode=steer_turn cant-send=held_count 3
        ;;
    not_covered)
key_fault no_enter swallow 3
        ;;
esac
real_dm "${REAL_LABEL}" 'three swallowed texts' "${KEY_FAULT_TS}"
# Recovery Enter and receipt timeouts put the fourth text attempt near 202s.
# Bound this leg explicitly without changing the other waits or retry backoff.
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    wait_until 180 'covered retry refusals not consumed' case_assert covered-refusal-fault "${FAULT_MARK}" 3
    real_wait_delivery "${REAL_KEY}" 3 -- case_assert covered-refusal-proof 3 "${FAULT_MARK}" 3
else
REAL_DELIVERY_WAIT_S=300 real_wait_delivery "${REAL_KEY}" 3 -- case_assert key-proof 3 spacing
fi
# Restart an UNCONFIRMED head during its growing retry episode; the new
# launch restarts at 10s, then uses two guarded 30s recovery stages. Prove
# each durable Enter/text stage and its launch identity, not a text-gap bound.
real_wait_idle "${REAL_KEY}"
FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${FAULT_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        key_fault send_mode=steer_turn cant-send=held_count 3
        ;;
    not_covered)
key_fault no_enter swallow 3
        ;;
esac
real_dm "${REAL_LABEL}" 'restart resets an in-flight retry episode' "${KEY_FAULT_TS}"
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    wait_until 180 'covered reset refusals not consumed' case_assert covered-refusal-fault "${FAULT_MARK}" 2
else
wait_until 180 'third swallowed reset text not reached' case_assert fault swallow 8
fi
real_kill_and_reconcile "${REAL_KEY}"
FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${FAULT_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        key_fault send_mode=steer_turn cant-send=held_count 1 "${KEY_FAULT_TS}"
        ;;
    not_covered)
key_fault no_enter swallow 1 "${KEY_FAULT_TS}"
        ;;
esac
RESET_MARK="$(date +%s%3N)"
start_server --live
real_wait_relaunch "${REAL_KEY}"
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    wait_until 180 'post-restart refusal not consumed' case_assert covered-refusal-fault "${FAULT_MARK}" 1
    real_wait_delivery "${REAL_KEY}" 4 -- case_assert covered-reset-proof 4 "${FAULT_MARK}" "${RESET_MARK}"
else
real_wait_delivery "${REAL_KEY}" 4 -- case_assert reset-spacing 4
fi
UNKNOWN_COUNT=4
for outcome in unknown-typed unknown-untyped; do
    real_wait_idle "${REAL_KEY}"
    FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
    case "${FAULT_COVERAGE}" in
        covered)
            # The untyped recovery is exercised last, after the large-part leg.
            [[ "${outcome}" != unknown-untyped ]] || break
            FAULT_MARK="$(ad_shim_mark)"
            key_fault send_mode=steer_turn unknown-typed 1 ;;
        not_covered)
    key_fault no_enter "${outcome}" 1
            ;;
    esac
    real_dm "${REAL_LABEL}" "unknown outcome ${outcome}" "${KEY_FAULT_TS}"
    UNKNOWN_COUNT=$((UNKNOWN_COUNT+1))
    if [[ "${FAULT_COVERAGE}" == covered ]]; then
        wait_until 180 'covered unknown reply fault not consumed' case_assert covered-send-fault "${FAULT_MARK}"
        real_wait_delivery "${REAL_KEY}" "${UNKNOWN_COUNT}" -- case_assert covered-lost-reply-proof "${UNKNOWN_COUNT}" "${FAULT_MARK}"
    else
    real_wait_delivery "${REAL_KEY}" "${UNKNOWN_COUNT}" -- case_assert unknown-proof "${outcome}"
    fi
done
real_wait_idle "${REAL_KEY}"
FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${FAULT_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        key_fault send_mode=steer_turn unknown-typed 1
        ;;
    not_covered)
key_fault key=Enter swallow 1
        ;;
esac
real_dm "${REAL_LABEL}" "$(python3 -c 'print("x"*5000,end="")')" "${KEY_FAULT_TS}"
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    wait_until 180 'large-part covered fault not consumed' case_assert covered-send-fault "${FAULT_MARK}"
else
wait_until 180 'large-part Enter was not swallowed' case_assert enter-fault 2
fi
real_record_state "${REAL_KEY}"
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    real_wait_delivery "${REAL_KEY}" "$((UNKNOWN_COUNT+1))" -- case_assert covered-lost-reply-proof "$((UNKNOWN_COUNT+1))" "${FAULT_MARK}"
else
real_wait_delivery "${REAL_KEY}" 7 -- case_assert key-proof 7 enter
fi

# A never-received covered send recovers with its original pair; its queued
# successor must drain afterwards under the ordinary receipt watchdogs.
real_wait_idle "${REAL_KEY}"
FAULT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
if [[ "${FAULT_COVERAGE}" == covered ]]; then
    FAULT_MARK="$(ad_shim_mark)"
    key_fault send_mode=steer_turn unknown-untyped 1
    real_dm "${REAL_LABEL}" 'unknown outcome unknown-untyped' "${KEY_FAULT_TS}"
    wait_until 180 'covered untyped fault not consumed' case_assert covered-send-fault "${FAULT_MARK}" unknown-untyped
    real_dm "${REAL_LABEL}" 'after covered unknown recovery'
    real_wait_delivery "${REAL_KEY}" "$((UNKNOWN_COUNT+3))" -- case_assert covered-unknown-recovery-proof "$((UNKNOWN_COUNT+2))" "${FAULT_MARK}" "${SCENARIO_SLACK_RECORD}"
fi

case_assert launches
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME}"
