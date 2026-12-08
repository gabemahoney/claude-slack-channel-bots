#!/usr/bin/env bash
# Exercise queued delivery through uncertain AD outcomes; native idle/compaction compatibility belongs to AD.
set -euo pipefail
TEST_NAME="test-104-fmk-real-idle-compact"
source "$(dirname "$0")/../integration/lib/scenario.sh"
source "$(dirname "$0")/../integration/lib/real-scenario.sh"
real_prepare "${REAL_AGENT_CLAUDE_VERSION:-2.1.296}"
real_persona waitingcontract
real_write_config
real_start_stub
start_server --live
real_wait_launch "${REAL_KEY}"
CONTRACT_COVERAGE="$(real_busy_send "${REAL_KEY}")" || exit 1
case "${CONTRACT_COVERAGE}" in
    covered)
        FAULT_MARK="$(ad_shim_mark)"
        real_fault send-keys send_mode=steer_turn unknown-typed 1
        ;;
    not_covered)
real_fault send-keys no_enter unknown-untyped 1
        ;;
esac
for n in {1..3}; do real_dm "${REAL_LABEL}" "queued AD contract delivery ${n}"; done
if [[ "${CONTRACT_COVERAGE}" == covered ]]; then
    wait_until 180 'covered contract fault not consumed' bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" covered-send-fault "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "${FAULT_MARK}"
else
    wait_until 180 'legacy contract fault not consumed' bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" fault "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" unknown-untyped 1
fi
# The recorded receipt audit completes the wait (after --), so a reply reminder
# accepted after the wait's audit is awaited rather than raced.
if [[ "${CONTRACT_COVERAGE}" == covered ]]; then
    real_wait_delivery "${REAL_KEY}" 3 -- bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" covered-lost-reply-proof "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" 3 "${FAULT_MARK}"
else
real_wait_delivery "${REAL_KEY}" 3 -- bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" receipts "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" 3
bun "${SCENARIO_FIXTURES}/real-case-assertions.ts" fault "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" unknown-untyped 1
fi
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME}"
