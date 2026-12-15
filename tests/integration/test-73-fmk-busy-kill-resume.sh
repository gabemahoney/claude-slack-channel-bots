#!/usr/bin/env bash
# ci-requires: test-1
# Investigation B, Leg A: actual covered stub/AD custody, no CSCB server/model.
# The 20-delay sweep preserves legacy late-watch/startup-retry coverage; with
# settings matcher watches it delays first poll while retaining setup's baseline.
set -euo pipefail
TEST_NAME=test-73-fmk-busy-kill-resume
source "$(dirname "$0")/lib/scenario.sh"

# The no-server counterpart of test-68: retain tmux/delete enforcement and
# require this direct AD driver's actual get/send calls instead of server probes.
SCENARIO_CLOSING_ASSERTIONS=(assert_no_server_tmux assert_kill_resume_no_finished assert_no_cscb_delete)
assert_kill_resume_no_finished() {
    local step=assert_kill_resume_no_finished lines=() parent=() i get=0 send=0
    _scenario_query_prep "${step}"
    (( _SCENARIO_START_COUNT == 0 )) || fail "${step}: Leg A started a CSCB server"
    _scenario_read_log "${step}" "${SCENARIO_AD_SHIM_LOG}" lines
    for i in "${!lines[@]}"; do
        _scenario_split_line "${lines[i]}"
        [[ "${_L_KIND}" == call ]] || continue
        _scenario_decode_words
        _scenario_finished_kill_words && fail "${step}: finished-row kill is forbidden"
        _scenario_ad_verb
        _scenario_eval_words parent "${_L_PARENT}" || fail "${step}: unreadable parent"
        [[ "${parent[0]##*/}" == bun && "${parent[1]:-}" == */fixtures/busy-kill-resume-driver.ts ]] || continue
        [[ "${_L_VERB}" != get ]] || get=1
        [[ "${_L_VERB}" != send-keys ]] || send=1
    done
    (( get && send )) || fail "${step}: missing direct AD get/send positive controls"
    _scenario_closing_ran "${step}"
}
kill_resume_export() {
    local file line
    # The runner retains script.log; local-lane-rc also exports every recorded:
    # line. Emit exact file lines before scenario.sh removes its scratch root,
    # on BOTH success and failure. No AD config, environment or credentials.
    for file in "${SCENARIO_ROOT}"/kill-resume-*.jsonl "${SCENARIO_ROOT}/kill-resume-summary.tsv"; do
        [[ -f "${file}" ]] || continue
        while IFS= read -r line; do
            printf 'recorded: kill-resume-file %s %s\n' "${file#"${SCENARIO_ROOT}/"}" "${line}"
        done < "${file}"
    done
}
on_exit kill_resume_export
printf '0\n' > "${SCENARIO_BIN}/stub-claude-watch-delay-ms"
work="$(make_workdir kill-resume)"
stub_mode "${work}" "${STUB_MODE_DISPLAYED_STATES}"
driver_rc=0
cscb_run bun "${SCENARIO_FIXTURES}/busy-kill-resume-driver.ts" "${SCENARIO_ROOT}" "${SCENARIO_AD_BIN}" "${work}" "${SCENARIO_BIN}" || driver_rc=$?
assert_no_server_tmux
assert_kill_resume_no_finished
assert_no_cscb_delete
(( driver_rc == 0 )) || fail 'Leg A failed; see kill-resume JSONL and summary TSV in recorded evidence'
# TODO LEG_B_CSCB_IN_LOOP: intentionally not enabled in this investigation.
echo "PASS: ${TEST_NAME}"
