#!/usr/bin/env bash
# real native Claude; all state belongs to this container.
set -euo pipefail
TEST_NAME="test-34-fmk-real-compact"
source "$(dirname "$0")/lib/scenario.sh"
source "$(dirname "$0")/lib/real-scenario.sh"
# Explicit /compact proves post-compaction delivery on every gate invocation.
CASE_ASSERT="${SCENARIO_FIXTURES}/real-case-assertions.ts"
case_assert() { bun "${CASE_ASSERT}" "$1" "${SLACK_STATE_DIR}" "${REAL_KEY}" "${SCENARIO_AD_SHIM_LOG}" "${HOME}/.claude/projects" "${@:2}"; }
real_prepare
real_install_compact_hook
real_persona compact
# An automatic reply reminder would also be a Message during the unguarded
# pane command. This trial admits only its four explicit DMs.
real_write_config '{"stop_hook_bootstrap":false}'
real_start_stub
start_server --live
real_wait_launch "${REAL_KEY}"
real_dm "${REAL_LABEL}" 'before explicit compaction'
real_wait_delivery "${REAL_KEY}" 1
real_wait_idle "${REAL_KEY}"
real_ad get --instance-id "$(real_instance "${REAL_KEY}")" > "${SCENARIO_ROOT}/compact-row.json"
COMPACT_COVERAGE="$(jq -r '.busy_send // "not_covered"' "${SCENARIO_ROOT}/compact-row.json")"
COMPACT_SESSION="$(jq -er '.session_id | select(type == "string" and length > 0)' "${SCENARIO_ROOT}/compact-row.json")"
COMPACT_STARTS="$(_real_session_starts "$(real_instance "${REAL_KEY}")" "${COMPACT_SESSION}")"
case "${COMPACT_COVERAGE}" in
not_covered)
real_ad send-keys --instance-id "$(real_instance "${REAL_KEY}")" --text '/compact' >/dev/null
    ;;
covered)
    real_type_agent_command "${REAL_KEY}" /compact
    ;;
*) fail 'unknown AD coverage for compaction trigger' ;;
esac
# No Messages until both Claude's compact payload and AD's applied SessionStart
# are observed. The user hook runs first, so neither observation alone suffices.
real_wait_compact "${REAL_KEY}" "${COMPACT_SESSION}" "${COMPACT_STARTS}"
for n in {1..3}; do real_dm "${REAL_LABEL}" "during compact ${n}"; done
real_wait_delivery "${REAL_KEY}" 4
case_assert launches
real_finish "${REAL_KEY}"
echo "PASS: ${TEST_NAME}"
