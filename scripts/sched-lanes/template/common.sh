#!/usr/bin/env bash
# Sourced only by the kit's contained entries. No host credential is mounted.
setup_fail() { printf 'SCHED-LANES FAIL: setup: %s\n' "$*"; exit 2; }
[[ -f /etc/cscb-ci-image && $$ != 1 ]] || setup_fail 'requires the CI image and tini'
ulimit -c 0 || setup_fail 'cannot disable core dumps'
touch /run/cscb-ci-performance.lock || setup_fail 'performance lock'
mkdir -p /out || setup_fail 'output directory'

collect_evidence() {
    local path
    for path in /test-results /tmp/cscb-real-evidence /tmp/cscb-codex-evidence /tmp/real-agent-install.log /tmp/real-agent-script.log /tmp/bun-install.log; do
        [[ ! -e "$path" ]] || cp -a "$path" /out/ || return 1
    done
}

# Retain the runner's complete shard directory, not a summary projection.
# Its layout lets the archived /ci evidence reader inspect every file.
collect_lane_evidence() {
    mkdir -p /out/runner && cp -a /test-results /out/runner/shard-1
}
