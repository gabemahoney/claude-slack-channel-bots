#!/usr/bin/env bash
set -uo pipefail
# shellcheck source=common.sh
source /opt/sched-lanes/common.sh
kind="${1:-}"
shift || setup_fail 'missing heavy kind'
case "$kind" in
    claude)
        [[ -n "${CI_ANTHROPIC_API_KEY:-}" && -n "${CI_ANTHROPIC_BASE_URL:-}" && -n "${CI_ANTHROPIC_MODEL:-}" ]] || setup_fail 'Claude inputs missing'
        export ANTHROPIC_API_KEY="$CI_ANTHROPIC_API_KEY" ANTHROPIC_BASE_URL="$CI_ANTHROPIC_BASE_URL" ANTHROPIC_MODEL="$CI_ANTHROPIC_MODEL"
        export REAL_AGENT_AI_MODEL="${CI_ANTHROPIC_AI_MODEL:-$CI_ANTHROPIC_MODEL}"
        unset CI_ANTHROPIC_API_KEY CI_ANTHROPIC_BASE_URL CI_ANTHROPIC_MODEL CI_ANTHROPIC_AI_MODEL
        version="${1:-}"; latest="${2:-}"
        if [[ "$latest" == 1 && "$version" != "${SCHED_RUNTIME_LATEST:-}" ]]; then setup_fail 'runtime-latest mismatch'; fi
        script=/opt/cscb-ci/real-agent-job.sh
        ;;
    *) setup_fail 'scheduler accepts Claude heavy only' ;;
esac
rc=0
bash "$script" "$@" || rc=$?
collect_evidence || rc=1
if (( rc == 0 )); then printf 'SCHED-LANES-HEAVY PASS\n'
else printf 'SCHED-LANES-HEAVY FAIL\n'; fi
exit "$rc"
