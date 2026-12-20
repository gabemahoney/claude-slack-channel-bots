#!/usr/bin/env bash
# D1 native gate: exact delivery, FIFO, real faults/crash and native observations.
set -euo pipefail
TEST_NAME="test-41-fmk-real-codex"
source "$(dirname "$0")/lib/scenario.sh"
REAL_FAILURE_AGENT=codex
source "$(dirname "$0")/lib/real-failure.sh"
require_ci_image codex-observation
require_scenario_home codex-observation
[[ -z "${TMUX+x}" && "${TMUX_TMPDIR:-}" == "${SCENARIO_ROOT}"/* ]] || fail 'Codex requires a private tmux server'
[[ "${CODEX_TEST_MODEL:-}" =~ ^[A-Za-z0-9._:/-]+$ ]] || fail 'Codex requires the runner-selected model'
[[ -f /run/codex-login/auth.json ]] || fail 'Codex requires its dedicated single-file login mount'
# No real-scenario.sh: D1 has no CSCB server, Slack stub or Claude model calls.
# Never reopen a rollout or dump a log after dropping the in-memory masks.
SCENARIO_LOG_TAIL_LINES=0
codex_absent() { [[ ! -e "${HOME}/.codex/auth.json" && ! -L "${HOME}/.codex/auth.json" ]]; }
on_exit codex_absent
codex_failure=()
_real_failure_evidence() { printf '%s\n' "${codex_failure[@]}"; }
codex_rc=0
codex_lines="$(PATH="${SCENARIO_TMUX_SHIM_BIN}:${PATH}" bun "$(dirname "$0")/../real-agent/codex-delivery.ts" gate)" || codex_rc=$?
while IFS= read -r line; do
    case "${line}" in
        'real-agent-failure-evidence: '*) codex_failure+=("${line}") ;;
        *) printf '%s\n' "${line}" ;;
    esac
done <<< "${codex_lines}"
(( codex_rc == 0 )) || exit "${codex_rc}"
codex_absent || fail 'scratch Codex login cleanup unverified'
assert_codex_d1_safety
echo "PASS: ${TEST_NAME}"
