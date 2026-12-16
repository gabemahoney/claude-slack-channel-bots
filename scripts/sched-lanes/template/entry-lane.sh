#!/usr/bin/env bash
# One timing batch: the commit's runner, test-1 then workloads, ACK last.
set -uo pipefail
# shellcheck source=common.sh
source /opt/sched-lanes/common.sh
[[ $# -ge 2 && "$1" == test-1-* ]] || setup_fail 'expected test-1 then one or more scripts'
[[ "${SCHED_DEADLINE_S:-}" =~ ^[1-9][0-9]*$ ]] || setup_fail 'missing deadline'
scripts=("$@")
declare -A assigned=()
previous=0
for name in "${scripts[@]}"; do
    [[ "$name" =~ ^test-[0-9]+-[a-z0-9-]+\.sh$ && -f "/tests/integration/$name" ]] || setup_fail 'invalid script'
    [[ -z "${assigned[$name]:-}" ]] || setup_fail 'duplicate script'
    number="${name#test-}"; number="${number%%-*}"
    [[ "$number" =~ ^[1-9][0-9]*$ ]] || setup_fail 'invalid script number'
    if (( ${#assigned[@]} > 0 )); then
        [[ "$number" != 1 ]] || setup_fail 'duplicate bootstrap'
        case "$number" in 31|44|45|48|5[1-9]|6[0-4]) ;; *) setup_fail 'invalid timing workload' ;; esac
        if [[ "$number" == 31 ]]; then
            [[ "$name" == "${scripts[-1]}" ]] || setup_fail 'ACK must run last'
        else
            (( number > previous )) || setup_fail 'scripts out of order'
        fi
    fi
    assigned[$name]=1; previous=$number
done
[[ -w /sys/fs/cgroup/cgroup.subtree_control && "${SCHED_PIDS_LIMIT:-}" =~ ^[1-9][0-9]*$ ]] || setup_fail 'burst requires writable private cgroup and PID cap'
for name in "${scripts[@]}"; do printf 'SCHED-LANES-EXPECT %s\n' "$name"; done
[[ "${SCHED_CANARY:-}" =~ ^[a-f0-9]{32}$ ]] || setup_fail 'missing persisted canary'
canary="$SCHED_CANARY"
unset SCHED_CANARY
mkfifo /tmp/sched-lanes-tick || setup_fail 'tick pipe'
exec 3<> /tmp/sched-lanes-tick
/usr/local/bin/entrypoint.sh 1 "$canary" --keep-going "${scripts[@]}" &
runner=$!
# Builtins only until the runner ends: its cleanup kills later-born processes.
finished=0; shown=0; SECONDS=0
while :; do
    read -r -t 15 -u 3 _ || true
    count=0
    if [[ -f /test-results/result.txt ]]; then
        while IFS= read -r line; do
            count=$((count + 1))
            if (( count > shown )); then printf 'sched-lanes: %s\n' "$line"; shown=$count; fi
            [[ "$line" == done ]] && finished=1
        done < /test-results/result.txt
    fi
    (( finished )) && break
    kill -0 "$runner" 2>/dev/null || break
    (( SECONDS >= SCHED_DEADLINE_S )) && break
done
alive=0
kill -0 "$runner" 2>/dev/null && alive=1
kill -KILL "$runner" 2>/dev/null || true
wait "$runner" 2>/dev/null || true
runner_end=exited
if (( finished )); then runner_end=done
elif (( alive )); then runner_end=deadline; fi

# Kept separate so unit tests can drive the real reporting protocol with files.
bash /opt/sched-lanes/lane-report.sh /test-results "$runner_end" "${scripts[@]}"
rc=$?
collect_lane_evidence || { printf 'SCHED-LANES FAIL: evidence copy failed\n'; exit 1; }
exit "$rc"
