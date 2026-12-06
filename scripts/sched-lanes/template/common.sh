#!/usr/bin/env bash
# Sourced only by the kit's contained entries. No host credential is mounted.
setup_fail() { printf 'SCHED-LANES FAIL: setup: %s\n' "$*"; exit 2; }
[[ -z "${SCHED_LANES_EVIDENCE_TEST_ROOT:-}" ]] || setup_fail 'test evidence root is not allowed in contained jobs'
[[ -f /etc/cscb-ci-image && $$ != 1 ]] || setup_fail 'requires the CI image and tini'
ulimit -c 0 || setup_fail 'cannot disable core dumps'
touch /run/cscb-ci-performance.lock || setup_fail 'performance lock'
mkdir -p /out || setup_fail 'output directory'

collect_evidence() {
    # Tests load these functions alone; contained setup above refuses a test root.
    local root="${SCHED_LANES_EVIDENCE_TEST_ROOT:-}" path
    for path in /test-results /tmp/cscb-real-evidence /tmp/cscb-codex-evidence /tmp/real-agent-install.log /tmp/real-agent-script.log /tmp/bun-install.log; do
        path="$root$path"
        [[ -e "$path" || -L "$path" ]] || continue
        log_evidence_modes "$path" || return 1
        cp -a --no-preserve=links "$path" "$root/out/" || return 1
    done
    normalize_evidence "$root/out"
}

# Retain the runner's complete shard directory, not a summary projection.
# Its layout lets the archived /ci evidence reader inspect every file.
collect_lane_evidence() {
    local root="${SCHED_LANES_EVIDENCE_TEST_ROOT:-}"
    log_evidence_modes "$root/test-results" || return 1
    mkdir -p "$root/out/runner" || return 1
    cp -a --no-preserve=links "$root/test-results" "$root/out/runner/shard-1" || return 1
    normalize_evidence "$root/out"
}

log_evidence_modes() {
    stat -c 'SCHED-LANES-EVIDENCE-MODE %a %u:%g %n' -- "$1" || return 1
    if [[ -d "$1" && ! -L "$1" ]]; then
        find "$1" -mindepth 1 -type d -exec stat -c 'SCHED-LANES-EVIDENCE-MODE %a %u:%g %n' -- {} +
    fi
}

normalize_evidence() {
    local unsafe
    # GNU chmod -R ignores symlinks encountered in the tree; find rejects them below.
    # Include /out and runner so inherited setgid bits cannot block the whole export.
    chmod -R u+rwX,go-w,ug-s,-t -- "$1" || return 1
    unsafe=$(find "$1" \( -perm /7002 -o \( ! -type f -a ! -type d \) -o \( -type f -a -links +1 \) \) -print -quit) || return 1
    if [[ -z "$unsafe" ]]; then
        # find counts /out as depth zero, including runner/shard-1 in its limit.
        unsafe=$(find "$1" -mindepth 65 -print -quit) || return 1
    fi
    if [[ -n "$unsafe" ]]; then
        printf 'SCHED-LANES FAIL: setup: unsafe /out evidence %s\n' "$unsafe"
        return 1
    fi
}
