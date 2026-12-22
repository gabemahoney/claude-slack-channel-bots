#!/usr/bin/env bash
# Shared Ubuntu build installer: job-scheduler README, "Bounded apt in job builds".
# Adopt its mirror+file priorities, rotation and interrupted-dpkg recovery.
# Network phases rotate on failure, stall or an unfinishable budget share.
# Download packages separately from local dpkg/install work (240s per phase).
# Each invocation has a 540s total ceiling, plus at most 5s to kill its group.
# Allow 5s after KILL to verify exit and reserve 1s for boundary clock retries:
# two invocations + the measured 572s whole-build allowance take <=1674s,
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

POST_KILL_VERIFY_CS=500
phase_pid= tick_pid= phase_deadline=0 status_dir= status_fd=
phase_collected=0 group_verified=0 wait_owner=
close_status() {
    if [[ -n $status_fd ]]; then
        exec {status_fd}<&-
        status_fd=
    fi
}
cleanup_status_files() {
    close_status
    if [[ -n $status_dir ]]; then
        rm -rf -- "$status_dir"
        status_dir=
    fi
}
cancel_tick() {
    if [[ -n $tick_pid ]]; then
        kill "$tick_pid" 2>/dev/null || :
        # EXIT may interrupt a wait after Bash consumed its status but before
        # the caller published that fact. Signal it, without waiting again.
        if [[ -z $wait_owner ]]; then
            wait_owner=tick
            wait "$tick_pid" 2>/dev/null || :
            tick_pid= wait_owner=
        fi
    fi
}

# The sole owner of the raw phase status. An event can select the tick while
# Bash retains an already-ended phase only in its saved PID-status table.
collect_phase() {
    (( ! phase_collected )) || return 0
    local completed= rc=0
    wait_owner=phase
    if [[ $1 == event ]]; then
        wait_owner=event
        wait -n -p completed "$phase_pid" "$tick_pid" 2>/dev/null || rc=$?
        # An unusable identity cannot prove the tick is still pending. Keep
        # ownership through refusal so EXIT disposes of it without rewaiting.
        if [[ ${completed-} != "$phase_pid" ]]; then
            if [[ ${completed-} == "$tick_pid" ]]; then
                # Publish tick consumption before a phase-gone fallback or
                # cancellation can try to collect the same tick again.
                tick_pid=
            elif [[ -n ${completed-} ]]; then
                invalid phase-wait-failed
            fi
            if kill -0 "$phase_pid" 2>/dev/null; then
                [[ -n ${completed-} ]] || invalid phase-wait-failed
                wait_owner=
                return 1
            fi
            rc=0 wait_owner=phase
            wait "$phase_pid" 2>/dev/null || rc=$?
        fi
    else
        wait "$phase_pid" 2>/dev/null || rc=$?
    fi
    # Keep ownership through publication, including a trapped signal in the
    # wait's return path. A collected leader does not verify its descendants.
    phase_rc=$rc phase_collected=1 wait_owner=
    ((phase_rc != 127)) || invalid phase-wait-failed
    return 0
}

# A killed orphan can remain as a zombie until init reaps it. Check only this
# PID namespace's live members, never /proc/*/environ or a recycled PID alone.
group_running() {
    local entry stat fields key value pgid
    for entry in /proc/[0-9]*; do
        [[ $entry/ns/pid -ef /proc/self/ns/pid ]] || continue
        IFS= read -r stat < "$entry/stat" 2>/dev/null || continue
        fields=${stat##*) }
        [[ ${fields%% *} != Z && ${fields%% *} != X ]] || continue
        # Read to EOF, then decide. Bash rewinds a file over the bytes a read
        # left unused; if this process was reaped meanwhile, that rewind fails
        # and those bytes reach the next read of any file, such as the clock's.
        pgid=
        while read -r key value; do
            [[ $key != NSpgid: ]] || pgid=${value##*[[:space:]]}
        done < "$entry/status" 2>/dev/null
        [[ -z $pgid || $pgid != "$phase_pid" ]] || return 0
    done
    return 1
}

# A single grace deadline covers timeout's escalation and our group cleanup.
# Keep the PGID even after its leader exits: descendants can still ignore TERM.
stop_phase() {
    local until=$1
    # The reserve includes this attempt's termination cost. Even a stall or
    # residual descendant must finish its grace by the reserved work edge +5s.
    if ((reserve_total > 0 && until > reserve_deadline + 500)); then
        until=$((reserve_deadline + 500))
    fi
    cancel_tick
    if [[ -n $phase_pid ]] && (( ! group_verified )); then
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
        local reaped_by=$((now + POST_KILL_VERIFY_CS))
        while kill -0 -- "-$phase_pid" 2>/dev/null && group_running; do
            clock || return 1
            if ((now >= reaped_by)); then
                trap - EXIT
                cleanup_status_files || :
                invalid phase-stop-failed
            fi
            sleep 0.01
        done
        group_verified=1
    fi
    if [[ -n $phase_pid ]]; then
        # EXIT already has its selected signal/error status. Only normal
        # supervision collects a phase outcome, once live writers are gone.
        if [[ ! -v cleanup_status ]]; then collect_phase finished; fi
        phase_pid=
    fi
    close_status
}
cleanup() {
    local cleanup_status=$?
    trap - EXIT ERR
    # EXIT discards uncollected outcomes. Remove the phase's shell job before
    # signalling or any foreground cleanup can announce its killed status.
    # Keep its PID/PGID for the same kernel-based group verification below.
    if [[ -n $phase_pid ]] && (( ! phase_collected )); then
        builtin disown "$phase_pid" 2>/dev/null || :
    fi
    # An interrupted wait may already have consumed the tick. Its owner is
    # abandoned on EXIT; dispose of notification without another wait. With
    # no active owner, cancel_tick still collects its pending tick normally.
    if [[ -n $tick_pid && -n $wait_owner ]]; then
        builtin disown "$tick_pid" 2>/dev/null || :
    fi
    cancel_tick
    # Normal terminal paths already verified and cleared the phase. A broken
    # clock after that must not replace success/exhaustion with a refusal.
    if [[ -n $phase_pid ]] && (( ! group_verified )); then
        if clock && stop_phase "$((now + 500))"; then
            :
        else
            # No stale-time arithmetic or unbounded wait after clock refusal.
            # Signal the whole group; GNU timeout also retains its -k backstop.
            kill -KILL -- "-$phase_pid" 2>/dev/null || :
        fi
    fi
    cleanup_status_files || :
    exit "$cleanup_status"
}
trap 'case "$BASHPID" in "$$") cleanup ;; esac' EXIT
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
    local samples size modified changed inode path fingerprint
    local -A current=()
    samples=$(find "$lists" "$archives" -ignore_readdir_race -type f -printf '%s\t%T@\t%C@\t%i\t%p\n') || invalid progress-read-failed
    bytes=0 completed_activity=0
    while IFS=$'\t' read -r size modified changed inode path; do
        [[ -n $size ]] || continue
        bytes=$((bytes + size))
        case "$path" in "$lists"/partial/*|"$archives"/partial/*) continue ;; esac
        fingerprint="$size $modified $changed $inode"
        if [[ ${completed_files[$path]-} != "$fingerprint" ]]; then completed_activity=1; fi
        current[$path]=$fingerprint
    done <<< "$samples"
    completed_files=()
    for path in "${!current[@]}"; do completed_files[$path]=${current[$path]}; done
}

# Wait for either the actual command or one sample tick. The collector also
# handles a phase that finishes before wait -n registers its completed job.
wait_tick() {
    sleep 1 &
    tick_pid=$!
    if collect_phase event; then
        cancel_tick
        return 1
    fi
    return 0
}

reset_estimate() {
    status_times=() status_fractions=()
    status_head=0 status_tail=-1 status_count=0 status_item=0
    status_first_at=0 status_first_fraction=0 status_at=0
}

# This is apt's acquisition status protocol, never its terminal progress bar.
# Unsupported/discovering acquisitions earn no time beyond the ordinary share.
record_status() {
    local line=$1 item whole fraction shown count percent value correction
    if [[ ! $line =~ ^dlstatus:([1-9][0-9]{0,5}):([0-9]{1,3})\.([0-9]{4}):Retrieving\ file\ ([1-9][0-9]{0,5})\ of\ ([1-9][0-9]{0,5})(\ \([^\(\)]*\))?$ ]]; then
        reset_estimate
        return
    fi
    item=${BASH_REMATCH[1]} whole=${BASH_REMATCH[2]} fraction=${BASH_REMATCH[3]}
    shown=${BASH_REMATCH[4]} count=${BASH_REMATCH[5]}
    percent=$((10#$whole * 10000 + 10#$fraction))
    if ((item != shown || item > count || percent <= 0 || percent >= 1000000)); then
        reset_estimate
        return
    fi
    # APT 2.4 weights bytes at 80% and completed items at 20%. Recover the
    # byte fraction (100% = 1,000,000), rounding its item credit upward.
    correction=$(((1000000 * (item - 1) + count - 1) / count))
    value=$(((5 * percent - correction) / 4))
    if ((value <= 0 || value >= 1000000)); then reset_estimate; return; fi
    if ((status_tail >= 0)) && ((count != status_count || item < status_item || value < status_fractions[status_tail])); then
        reset_estimate
    fi
    if ((status_tail < 0)); then
        status_first_at=$now status_first_fraction=$value
    fi
    status_count=$count status_item=$item status_at=$now
    if ((status_tail < 0 || status_times[status_tail] != now)); then status_tail=$((status_tail + 1)); fi
    status_times[status_tail]=$now status_fractions[status_tail]=$value
    while ((status_head < status_tail && status_times[status_head + 1] <= now - stall_seconds * 100)); do
        unset 'status_times[status_head]' 'status_fractions[status_head]'
        status_head=$((status_head + 1))
    done
}

sample_status() {
    [[ -n $status_fd ]] || return 0
    local fragment rc count
    # Read bounded pieces from a regular file at its current offset. Preserve
    # partial writes; discard oversized lines through their next newline.
    for ((count = 0; count < 64; count++)); do
        fragment= rc=0
        IFS= read -r -n 1025 fragment <&"$status_fd" || rc=$?
        if ((${#fragment} == 1025 || ${#status_fragment} + ${#fragment} > 1024)); then
            status_discard=1 status_fragment=
            reset_estimate
        elif (( ! status_discard )); then
            status_fragment+=$fragment
        fi
        if ((rc != 0)); then return 0; fi
        if ((${#fragment} < 1025)); then
            if (( ! status_discard )); then record_status "$status_fragment"; fi
            status_fragment= status_discard=0
        fi
    done
    # A producer flooding the status file is not a usable forecast.
    reset_estimate
}

extend_share() {
    local phase=$1 growth=$2 activity_at=$3 remaining=$((phase_deadline - now))
    local value delta span eta recent
    [[ $phase == update || $phase == install ]] || return 1
    ((status_tail >= 0 && remaining > 0 && now - status_at <= stall_seconds * 100)) || return 1
    ((growth >= stall_bytes || now - activity_at < stall_seconds * 100)) || return 1
    value=${status_fractions[status_tail]}
    delta=$((value - status_first_fraction)) span=$((status_at - status_first_at))
    ((delta > 0 && span >= stall_seconds * 100)) || return 1
    eta=$((((1000000 - value) * span + delta - 1) / delta))
    delta=$((value - status_fractions[status_head])) span=$((status_at - status_times[status_head]))
    ((delta > 0 && span >= stall_seconds * 100)) || return 1
    recent=$((((1000000 - value) * span + delta - 1) / delta))
    if ((recent > eta)); then eta=$recent; fi
    ((eta > 0 && eta <= remaining)) || return 1
    printf 'CSCB-APT attempt=%s phase=%s result=share-extended source=apt-status eta=%s.%02d remaining=%s.%02d\n' \
        "$attempt" "$phase" "$((eta / 100))" "$((eta % 100))" "$((remaining / 100))" "$((remaining % 100))"
    share_deadline=0 share=$((phase_deadline - phase_start))
}

watch_phase() {
    local phase=$1 watched=$2 phase_start=$3
    local -a times=("$3") totals=("$4")
    local head=0 tail=0 growth=0 previous=$4 progress=$4 activity_at=$3
    while wait_tick; do
        budget
        if ((now >= phase_deadline)); then
            phase_ended_at=$now
            stop_phase "$((phase_deadline + 500))"
            phase_timed_out=1
            break
        fi
        if ((watched)); then
            sample_bytes
            clock
            budget
            # A completed phase wins over a sampled low-growth observation.
            if ! kill -0 "$phase_pid" 2>/dev/null; then
                collect_phase finished
                break
            fi
            # Traversal/clock retries also consume the immutable hard limit.
            if ((now >= phase_deadline)); then
                phase_ended_at=$now
                stop_phase "$((phase_deadline + 500))"
                phase_timed_out=1
                break
            fi
            tail=$((tail + 1))
            # Apt can rename indexes and delete archives between samples.
            # Count positive deltas only; never repay progress on a decrease.
            if ((bytes > previous)); then progress=$((progress + bytes - previous)); fi
            previous=$bytes
            times[tail]=$now totals[tail]=$progress
            if ((completed_activity)); then activity_at=$now; fi
            while ((head < tail && times[head + 1] <= now - stall_seconds * 100)); do
                unset 'times[head]' 'totals[head]'
                head=$((head + 1))
            done
            if ((now - phase_start >= stall_seconds * 100)); then
                growth=$((progress - totals[head]))
                if ((growth < stall_bytes && now - activity_at >= stall_seconds * 100)); then
                    printf 'CSCB-APT attempt=%s phase=%s result=stalled bytes_window=%s seconds=%s\n' \
                        "$attempt" "$phase" "$growth" "$stall_seconds"
                    stop_phase "$((now + 500))"
                    budget
                    phase_result=stalled
                    return 1
                fi
            fi
            sample_status
        fi
        if ((share_deadline > 0 && now >= share_deadline)); then
            if ! extend_share "$phase" "$growth" "$activity_at"; then
                phase_ended_at=$now phase_share_ended=1 phase_timed_out=1
                stop_phase "$((now + 500))"
                break
            fi
        fi
    done
}

end_share() {
    local phase=$1 share=$2 elapsed=$3
    phase_result=share
    printf 'CSCB-APT attempt=%s phase=%s result=share-ended share=%s.%02d elapsed=%s.%02d\n' \
        "$attempt" "$phase" "$((share / 100))" "$((share % 100))" "$((elapsed / 100))" "$((elapsed % 100))"
}

check_reserve() {
    if ((reserve_total > 0 && now >= reserve_deadline)); then
        # No phase command starts on an allowance consumed by earlier phases,
        # their cleanup, source/list housekeeping or baseline traversal.
        end_share "$1" 0 0
        return 1
    fi
}

run_phase() {
    local phase=$1 watched=$2 cap=$3
    shift 3
    budget
    phase_result=failed
    check_reserve "$phase" || return 1
    bytes=0
    local -A completed_files=()
    local completed_activity=0
    if ((watched)); then sample_bytes; fi
    # Account for baseline traversal too: no command starts on stale budget.
    budget
    check_reserve "$phase" || return 1
    if [[ $phase == update || $phase == install ]]; then
        if [[ -z $status_dir ]]; then status_dir=$(mktemp -d) || invalid local-setup-failed; fi
        printf '' > "$status_dir/acquire"
        exec {status_fd}< "$status_dir/acquire"
        budget
        check_reserve "$phase" || { close_status; return 1; }
    fi
    local phase_start=$now limit=$((deadline - now)) duration limit_reason=budget share=0 phase_ended_at=0
    local share_deadline=0 phase_share_ended=0 phase_timed_out=0 status_fragment= status_discard=0
    local -a status_times=() status_fractions=()
    local status_head status_tail status_count status_item status_first_at status_first_fraction status_at
    reset_estimate
    if ((watched && mirrors_left > 1)); then
        share=$((limit / mirrors_left))
        # GNU timeout treats zero as unlimited; retain a positive backstop
        # even when a probe gives more mirrors than remaining centiseconds.
        if ((share == 0)); then share=1; fi
        share_deadline=$((now + share))
    fi
    if ((reserve_total > 0 && reserve_deadline - now < limit)); then
        limit=$((reserve_deadline - now))
        limit_reason=share
    fi
    if [[ -n $cap ]] && ((cap * 100 <= limit)); then limit=$((cap * 100)); limit_reason=cap; fi
    phase_deadline=$((now + limit))
    if ((share_deadline >= phase_deadline)); then share_deadline=0; fi
    if [[ $limit_reason == share ]] && ((share == 0 || share > limit)); then share=$limit; fi
    printf -v duration '%s.%02ds' "$((limit / 100))" "$((limit % 100))"
    printf 'CSCB-APT attempt=%s mirror=%s phase=%s%s\n' "$attempt" "$mirror" "$phase" "$order_field"
    order_field=
    phase_rc=0 phase_collected=0 group_verified=0
    if [[ -n $status_fd ]]; then
        LC_ALL=C setsid timeout -k 5s "$duration" "$@" 3>> "$status_dir/acquire" &
    else
        setsid timeout -k 5s "$duration" "$@" &
    fi
    phase_pid=$!
    watch_phase "$phase" "$watched" "$phase_start" "$bytes" || return 1
    budget
    if ((phase_ended_at == 0)); then phase_ended_at=$now; fi
    # Also supervise residual descendants when the command exits by itself.
    if [[ -n $phase_pid ]]; then
        local until=$((now + 500))
        ((now < phase_deadline)) || until=$((phase_deadline + 500))
        stop_phase "$until"
    fi
    budget
    ((phase_collected)) || invalid phase-wait-failed
    local result_rc=$phase_rc
    if ((phase_timed_out)); then result_rc=124; fi
    if ((phase_share_ended)) || { (((result_rc == 124 || result_rc == 137) && phase_ended_at >= phase_deadline)) && [[ $limit_reason == share ]]; }; then
        end_share "$phase" "$share" "$((phase_ended_at - phase_start))"
        return 1
    fi
    if ((result_rc != 0)); then
        printf 'CSCB-APT attempt=%s phase=%s result=failed exit=%s\n' "$attempt" "$phase" "$result_rc"
        return 1
    fi
}

mirror_count=${#mirror_urls[@]}
# 5s TERM/KILL + 5s exit verification + 1s boundary-clock allowance. Scale
# only the useful turn, using the original total and population, never the
# shrinking remainder. Tiny totals can make a full reserve infeasible.
reserve_cleanup=$((500 + POST_KILL_VERIFY_CS + 100))
turn=$(((total_seconds * 100 - (mirror_count - 1) * reserve_cleanup) / mirror_count))
if ((turn < 1)); then turn=1; fi
if ((turn > stall_seconds * 100)); then turn=$((stall_seconds * 100)); fi
reserve_per_mirror=$((reserve_cleanup + turn))
reserve_total=0 reserve_deadline=$deadline
reserve_for_attempt() {
    local needed=$(((mirrors_left - 1) * reserve_per_mirror))
    reserve_total=0 reserve_deadline=$deadline
    # This is the sole fit decision, latched for the complete first-pass
    # attempt. An infeasible reserve retains the existing total-budget rule.
    if ((first_rotation && mirrors_left > 1 && deadline - now > needed)); then
        reserve_total=$needed
        reserve_deadline=$((deadline - needed))
    fi
}

try_mirror() {
    # Keep all mirrors available for per-file fallback, rotating priority one
    # after a failure, stall or explicitly configured phase deadline.
    order=
    for ((priority = 1; priority <= mirror_count; priority++)); do
        current=${mirror_urls[(mirror_index + priority - 1) % mirror_count]}
        printf '%s\tpriority:%s\n' "$current" "$priority" || invalid local-setup-failed
        order=${order:+$order,}$current
    done > "$mirror_list" || invalid local-setup-failed
    order_field=" order=$order"
    if ((reserve_total > 0)); then
        local reserve_field
        printf -v reserve_field ' reserve=%s.%02d' "$((reserve_total / 100))" "$((reserve_total % 100))"
        order_field+=$reserve_field
    fi
    shopt -s nullglob dotglob
    if [[ $phase_result != share ]]; then rm -rf -- "$lists"/* || invalid local-setup-failed; fi

    if [[ $mode == nodesource-20 ]]; then
        # The first phase carries order= even if recovery refuses this mirror.
        run_phase configure 0 "$local_seconds" dpkg --configure -a || return 1
        run_phase setup 1 "$setup_seconds" bash -o pipefail -ec \
            'curl -fsSL https://deb.nodesource.com/setup_20.x | bash -' || return 1
        # Keep setup's indexes, but still require our strict refresh below.
    fi

    run_phase update 1 "$update_seconds" apt-get -o APT::Status-Fd=3 --error-on=any update || return 1
    run_phase configure 0 "$local_seconds" dpkg --configure -a || return 1
    run_phase install 1 "$install_seconds" apt-get -o APT::Status-Fd=3 install -y --download-only "$@" || return 1
    run_phase install-local 0 "$local_seconds" apt-get install -y --no-download "$@" || return 1
}

# Only share-ended mirrors survive a rotation. Errors and stalls are final for
# that mirror; a healthy slow one can use time left by later fast failures.
rotation=("${!mirror_urls[@]}")
attempt=0 previous_mirror= phase_result=failed first_rotation=1
while ((${#rotation[@]})); do
    retry_mirrors=()
    for ((slot = 0; slot < ${#rotation[@]}; slot++)); do
        budget
        mirror_index=${rotation[slot]}
        mirror=${mirror_urls[mirror_index]}
        mirrors_left=$((${#rotation[@]} - slot))
        reserve_for_attempt
        if [[ -n $previous_mirror ]]; then
            printf 'CSCB-APT switch attempt=%s mirror=%s next=%s reason=%s\n' \
                "$attempt" "$previous_mirror" "$mirror" "$phase_result"
        fi
        attempt=$((attempt + 1))
        if try_mirror "$@"; then
            printf 'CSCB-APT attempt=%s mirror=%s result=success\n' "$attempt" "$mirror"
            exit 0
        fi
        if [[ $phase_result == share ]]; then retry_mirrors+=("$mirror_index"); fi
        previous_mirror=$mirror
    done
    rotation=("${retry_mirrors[@]}")
    first_rotation=0
done
budget
printf 'CSCB-APT result=exhausted attempts=%s\n' "$attempt" >&2
exit 1
