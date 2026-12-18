#!/usr/bin/env bash
# Shared Ubuntu build installer: job-scheduler README, "Bounded apt in job builds".
# Adopt its mirror+file priorities, rotation and interrupted-dpkg recovery.
# Network phases rotate on failure or <256 KiB growth over a 30s window.
# Download packages separately from local dpkg/install work (240s per phase).
# Each invocation has a 540s total ceiling, plus at most 5s to kill its group.
# Allow 1s after KILL to verify exit and reserve 1s for boundary clock retries:
# two invocations + the measured 572s whole-build allowance take <=1666s,
# below 1800s. Override bounds for probes.
set -euo pipefail

invalid() {
    # EXIT cleanup cannot replace an outcome or emit another terminal result.
    [[ ! -v cleanup_status ]] || exit "$cleanup_status"
    printf 'CSCB-APT result=invalid reason=%s\n' "$1" >&2
    exit 2
}
trap 'invalid local-setup-failed' ERR

clock_failure() {
    printf 'CSCB-APT clock-read-failed step=%s status=%s attempts=%s\n' "$1" "$2" "$3" >&2
    # Cleanup must still signal the group when its clock is unusable.
    [[ ! -v cleanup_status ]] || return 1
    invalid clock-read-failed
}

# Use a fresh subshell's kernel procfs start time as a monotonic clock:
# /proc/uptime can be virtualized and unreadable in build containers.
clk_tck=$(getconf CLK_TCK) || clock_failure getconf-clk-tck "$?" 1
[[ $clk_tck =~ ^[1-9][0-9]*$ && ${#clk_tck} -le 19 ]] || clock_failure clk-tck-format 1 1
[[ ${#clk_tck} -lt 19 || $clk_tck < 9223372036854775808 ]] || clock_failure clk-tck-overflow 1 1
clock() {
    local tries=${1-4} attempt rc step
    # A healthy sample never sleeps. Retries consume the original deadlines;
    # 150ms total requested delay lets a brief read/reap failure settle.
    local -a pauses=(0.01 0.04 0.1)
    for ((attempt = 1; attempt <= tries; attempt++)); do
        if now=$(
            IFS= read -r stat < /proc/self/stat || exit 11
            [[ $stat == *') '* ]] || exit 12
            # comm can contain spaces and parentheses; field 3 follows its last ).
            stat=${stat##*) }
            read -r -a fields <<< "$stat" || exit 13
            ticks=${fields[19]-}
            [[ $ticks =~ ^(0|[1-9][0-9]*)$ && ${#ticks} -le 17 ]] || exit 14
            # Refuse overflow before converting field 22's ticks to 1/100 s.
            ((ticks <= 92233720368547758)) || exit 15
            printf '%s\n' "$((ticks * 100 / clk_tck))" || exit 16
        ); then
            return 0
        else
            rc=$?
        fi
        case $rc in
            11) step=stat-read ;; 12) step=stat-delimiter ;;
            13) step=stat-fields ;; 14) step=stat-ticks ;;
            15) step=stat-overflow ;; 16) step=clock-output ;;
            *) step=command-substitution ;;
        esac
        if ((attempt < tries)); then
            sleep "${pauses[attempt - 1]}" || { clock_failure retry-sleep "$?" "$attempt"; return 1; }
        fi
    done
    clock_failure "$step" "$rc" "$tries"
}
# Startup refuses immediately, before any command or scratch-root mutation.
clock 1
started=$now

mirrors=${CSCB_APT_MIRRORS-'http://mirrors.mit.edu/ubuntu http://mirrors.edge.kernel.org/ubuntu http://archive.ubuntu.com/ubuntu'}
update_seconds=${CSCB_APT_UPDATE_SECONDS-}
install_seconds=${CSCB_APT_INSTALL_SECONDS-}
setup_seconds=${CSCB_APT_SETUP_SECONDS-}
http_seconds=${CSCB_APT_HTTP_SECONDS-10}
stall_seconds=${CSCB_APT_STALL_SECONDS-30}
stall_bytes=${CSCB_APT_STALL_BYTES-262144}
total_seconds=${CSCB_APT_TOTAL_SECONDS-540}
local_seconds=${CSCB_APT_LOCAL_SECONDS-240}
root=${CSCB_APT_ROOT-/}
# Bound every value to 2147483647: canonical decimal, safe in 64-bit Bash
# centisecond arithmetic and GNU timeout, with no leading zeros or suffix.
validate_bound() {
    [[ $1 =~ ^[1-9][0-9]*$ && ${#1} -le 10 ]] || invalid invalid-bound
    (( $1 <= 2147483647 )) || invalid invalid-bound
}
for seconds in "$http_seconds" "$stall_seconds" "$stall_bytes" "$total_seconds" "$local_seconds"; do
    validate_bound "$seconds"
done
for name in CSCB_APT_UPDATE_SECONDS CSCB_APT_INSTALL_SECONDS CSCB_APT_SETUP_SECONDS; do
    [[ ! -v $name ]] || validate_bound "${!name}"
done
deadline=$((started + total_seconds * 100))
[[ $root == /* ]] || invalid invalid-root
[[ ! ${mirrors//$'\t'/} =~ [[:cntrl:]] ]] || invalid invalid-mirrors
read -r -a mirror_urls <<< "$mirrors"
((${#mirror_urls[@]} > 0)) || invalid empty-mirrors
for mirror in "${mirror_urls[@]}"; do
    [[ $mirror =~ ^https?://[a-zA-Z0-9.-]+(:[0-9]+)?(/[a-zA-Z0-9._~/-]*)?$ ]] || invalid invalid-mirror
done

mode=${1-}
case "$mode" in
    install)
        shift
        [[ ${1-} != --no-install-recommends || $# -ge 2 ]] || invalid missing-packages
        (($# > 0)) || invalid missing-packages
        ;;
    nodesource-20)
        (($# == 1)) || invalid invalid-arguments
        set -- nodejs
        ;;
    *) invalid invalid-mode ;;
esac

# Parse only the two OS fields; do not evaluate shell text from os-release.
os_id= codename=
while IFS='=' read -r key value; do
    value=${value#\"}; value=${value%\"}
    value=${value#\'}; value=${value%\'}
    case "$key" in
        ID) os_id=$value ;;
        VERSION_CODENAME) codename=$value ;;
    esac
done < "${root%/}/etc/os-release"
[[ $os_id == ubuntu && $codename =~ ^[a-z][a-z0-9-]*$ ]] || invalid unsupported-os

apt_dir=${root%/}/etc/apt
lists=${root%/}/var/lib/apt/lists
archives=${root%/}/var/cache/apt/archives
mirror_list=$apt_dir/mirrors/ubuntu.list
mkdir -p "$apt_dir/sources.list.d" "$apt_dir/apt.conf.d" "$apt_dir/mirrors" "$lists" "$archives"
# Preserve third-party sources (notably nodesource.list) across invocations.
rm -f "$apt_dir/sources.list.d/ubuntu.sources" "$apt_dir/sources.list.d/ubuntu.list"
printf 'Acquire::Retries "0";\nAcquire::http::Timeout "%s";\nAcquire::https::Timeout "%s";\nDpkg::Use-Pty "0";\n' \
    "$http_seconds" "$http_seconds" > "$apt_dir/apt.conf.d/99zz-cscb-apt"

for suite in "$codename" "$codename-updates" "$codename-security"; do
    printf 'deb mirror+file:%s %s main restricted universe multiverse\n' "$mirror_list" "$suite"
done > "$apt_dir/sources.list"

phase_pid= tick_pid= phase_deadline=0
cancel_tick() {
    if [[ -n $tick_pid ]]; then
        kill "$tick_pid" 2>/dev/null || :
        wait "$tick_pid" 2>/dev/null || :
        tick_pid=
    fi
}

# A killed orphan can remain as a zombie until init reaps it. Check only this
# PID namespace's live members, never /proc/*/environ or a recycled PID alone.
group_running() {
    local entry stat fields key value
    for entry in /proc/[0-9]*; do
        [[ $entry/ns/pid -ef /proc/self/ns/pid ]] || continue
        IFS= read -r stat < "$entry/stat" 2>/dev/null || continue
        fields=${stat##*) }
        [[ ${fields%% *} != Z && ${fields%% *} != X ]] || continue
        while read -r key value; do
            if [[ $key == NSpgid: ]]; then
                [[ ${value##*[[:space:]]} != "$phase_pid" ]] || return 0
                break
            fi
        done < "$entry/status" 2>/dev/null
    done
    return 1
}

# A single grace deadline covers timeout's escalation and our group cleanup.
# Keep the PGID even after its leader exits: descendants can still ignore TERM.
stop_phase() {
    local until=$1
    cancel_tick
    if [[ -n $phase_pid ]]; then
        # timeout already sends TERM at its deadline. A second TERM can make
        # GNU timeout escalate immediately instead of allowing its 5s grace.
        clock || return 1
        if ((now < phase_deadline)); then
            kill -TERM -- "-$phase_pid" 2>/dev/null || :
        fi
        while kill -0 -- "-$phase_pid" 2>/dev/null; do
            clock || return 1
            ((now < until)) || break
            sleep 0.05
        done
        kill -KILL -- "-$phase_pid" 2>/dev/null || :
        # Signal delivery precedes process exit. Wait for live writers to stop
        # before reporting completion or giving the next mirror their files.
        clock || return 1
        local reaped_by=$((now + 100))
        while kill -0 -- "-$phase_pid" 2>/dev/null && group_running; do
            clock || return 1
            if ((now >= reaped_by)); then
                trap - EXIT
                invalid phase-stop-failed
            fi
            sleep 0.01
        done
        wait "$phase_pid" 2>/dev/null || :
        phase_pid=
    fi
}
cleanup() {
    local cleanup_status=$?
    trap - EXIT ERR
    cancel_tick
    # Normal terminal paths already verified and cleared the phase. A broken
    # clock after that must not replace success/exhaustion with a refusal.
    if [[ -n $phase_pid ]]; then
        if clock && stop_phase "$((now + 500))"; then
            :
        else
            # No stale-time arithmetic or unbounded wait after clock refusal.
            # Signal the whole group; GNU timeout also retains its -k backstop.
            kill -KILL -- "-$phase_pid" 2>/dev/null || :
        fi
    fi
    exit "$cleanup_status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

budget() {
    clock
    if ((now >= deadline)); then
        local elapsed=$(((now - started) / 100))
        stop_phase "$((deadline + 500))"
        printf 'CSCB-APT result=exhausted reason=budget elapsed=%s\n' "$elapsed" >&2
        exit 1
    fi
}

sample_bytes() {
    local sizes size
    sizes=$(find "$lists" "$archives" -ignore_readdir_race -type f -printf '%s\n') || invalid progress-read-failed
    bytes=0
    while IFS= read -r size; do
        [[ -z $size ]] || bytes=$((bytes + size))
    done <<< "$sizes"
}

# Wait for either the actual command or one sample tick. Explicit wait also
# handles commands which finish before wait -n registers their completed job.
wait_tick() {
    local completed= rc=0
    sleep 1 &
    tick_pid=$!
    wait -n -p completed "$phase_pid" "$tick_pid" 2>/dev/null || rc=$?
    if [[ ${completed-} == "$phase_pid" ]] || ! kill -0 "$phase_pid" 2>/dev/null; then
        if [[ ${completed-} != "$phase_pid" ]]; then
            rc=0
            wait "$phase_pid" || rc=$?
        fi
        phase_rc=$rc
        cancel_tick
        return 1
    fi
    tick_pid=
}

watch_phase() {
    local phase=$1 watched=$2 phase_start=$3
    local -a times=("$3") totals=("$4")
    local head=0 tail=0 growth=0
    while wait_tick; do
        budget
        if ((now >= phase_deadline)); then
            stop_phase "$((phase_deadline + 500))"
            phase_rc=124
            break
        fi
        if ((watched)); then
            sample_bytes
            clock
            budget
            # A completed phase wins over a sampled low-growth observation.
            if ! kill -0 "$phase_pid" 2>/dev/null; then
                wait "$phase_pid" || phase_rc=$?
                break
            fi
            tail=$((tail + 1))
            times[tail]=$now totals[tail]=$bytes
            while ((head < tail && times[head + 1] <= now - stall_seconds * 100)); do
                unset 'times[head]' 'totals[head]'
                head=$((head + 1))
            done
            if ((now - phase_start >= stall_seconds * 100)); then
                growth=$((bytes - totals[head]))
                ((growth >= 0)) || growth=0
                if ((growth < stall_bytes)); then
                    printf 'CSCB-APT attempt=%s phase=%s result=stalled bytes_window=%s seconds=%s\n' \
                        "$attempt" "$phase" "$growth" "$stall_seconds"
                    stop_phase "$((now + 500))"
                    budget
                    return 1
                fi
            fi
        fi
    done
}

run_phase() {
    local phase=$1 watched=$2 cap=$3
    shift 3
    budget
    bytes=0
    if ((watched)); then sample_bytes; fi
    # Account for baseline traversal too: no command starts on stale budget.
    budget
    local phase_start=$now limit=$((deadline - now)) duration
    if [[ -n $cap ]] && ((cap * 100 < limit)); then limit=$((cap * 100)); fi
    phase_deadline=$((now + limit))
    printf -v duration '%s.%02ds' "$((limit / 100))" "$((limit % 100))"
    printf 'CSCB-APT attempt=%s mirror=%s phase=%s%s\n' "$attempt" "$mirror" "$phase" "$order_field"
    order_field=
    setsid timeout -k 5s "$duration" "$@" &
    phase_pid=$!
    phase_rc=0
    watch_phase "$phase" "$watched" "$phase_start" "$bytes" || return 1
    budget
    # Also supervise residual descendants when the command exits by itself.
    if [[ -n $phase_pid ]]; then
        local until=$((now + 500))
        ((now < phase_deadline)) || until=$((phase_deadline + 500))
        stop_phase "$until"
    fi
    budget
    if ((phase_rc != 0)); then
        printf 'CSCB-APT attempt=%s phase=%s result=failed exit=%s\n' "$attempt" "$phase" "$phase_rc"
        return 1
    fi
}

mirror_count=${#mirror_urls[@]}
for ((attempt = 1; attempt <= mirror_count; attempt++)); do
    budget
    # Keep all mirrors available for per-file fallback, rotating priority one
    # after a failure, stall or explicitly configured phase deadline.
    order=
    for ((priority = 1; priority <= mirror_count; priority++)); do
        current=${mirror_urls[(attempt + priority - 2) % mirror_count]}
        printf '%s\tpriority:%s\n' "$current" "$priority"
        order=${order:+$order,}$current
    done > "$mirror_list"
    mirror=${mirror_urls[attempt - 1]}
    order_field=" order=$order"
    shopt -s nullglob dotglob
    rm -rf -- "$lists"/*

    if [[ $mode == nodesource-20 ]]; then
        # The first phase carries order= even if recovery refuses this mirror.
        run_phase configure 0 "$local_seconds" dpkg --configure -a || continue
        run_phase setup 1 "$setup_seconds" bash -o pipefail -ec \
            'curl -fsSL https://deb.nodesource.com/setup_20.x | bash -' || continue
        # Setup performs its own apt work. Do not reuse its indexes for update.
        rm -rf -- "$lists"/*
    fi

    run_phase update 1 "$update_seconds" apt-get --error-on=any update || continue
    run_phase configure 0 "$local_seconds" dpkg --configure -a || continue
    run_phase install 1 "$install_seconds" apt-get install -y --download-only "$@" || continue
    run_phase install-local 0 "$local_seconds" apt-get install -y --no-download "$@" || continue
    printf 'CSCB-APT attempt=%s mirror=%s result=success\n' "$attempt" "$mirror"
    exit 0
done
budget
printf 'CSCB-APT result=exhausted attempts=%s\n' "$mirror_count" >&2
exit 1
