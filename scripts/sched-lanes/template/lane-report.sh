#!/usr/bin/env bash
# Report the runner's file protocol, never an agent's terminal output.
set -uo pipefail
results="$1"; runner_end="$2"; shift 2
scripts=("$@")
declare -A outcome=() seconds=() reasons=()
failed=0
if [[ -f "$results/result.txt" ]]; then
    while read -r word name rest; do
        case "$word" in
            end|notrun)
                if [[ -n "${outcome[$name]:-}" || ! " ${scripts[*]} " == *" $name "* ]]; then
                    printf 'SCHED-LANES-INVALID duplicate-or-extra-result\n'; failed=1; continue
                fi
                if [[ "$word" == notrun ]]; then outcome[$name]=notrun; reasons[$name]="$rest"
                else outcome[$name]="${rest%% *}"; seconds[$name]="${rest#* }"; fi
                ;;
        esac
    done < "$results/result.txt"
fi
# Failure logs are printed whole before the summary, including unfinished work.
for name in "${scripts[@]}"; do
    if [[ "${outcome[$name]:-unfinished}" != pass ]]; then
        failed=1
        if [[ -f "$results/$name.log" ]]; then cat "$results/$name.log"
        else printf 'sched-lanes: missing log for %s\n' "$name"; fi
    fi
done
for name in "${scripts[@]}"; do
    case "${outcome[$name]:-unfinished}" in
        notrun) printf 'SCHED-LANES-SCRIPT %s notrun - %s\n' "$name" "${reasons[$name]:-unknown}" ;;
        unfinished) printf 'SCHED-LANES-SCRIPT %s unfinished -\n' "$name" ;;
        *) printf 'SCHED-LANES-SCRIPT %s %s %s\n' "$name" "${outcome[$name]}" "${seconds[$name]:--}" ;;
    esac
done
printf 'SCHED-LANES-RUNNER %s\n' "$runner_end"
[[ "$runner_end" == done ]] || failed=1
if (( failed == 0 )); then printf 'SCHED-LANES PASS: %d/%d scripts passed\n' "$#" "$#"
else printf 'SCHED-LANES FAIL: incomplete or failed lane\n'; fi
exit "$failed"
