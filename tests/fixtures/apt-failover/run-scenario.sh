#!/usr/bin/env bash
# Fixture orchestration only: the real helper owns every apt operation/retry.
set -euo pipefail
scenario=${1:?scenario required}
real=http://archive.ubuntu.com/ubuntu
case "$scenario" in
    rotation)
        mirrors="http://127.0.0.1:18080/404 http://127.0.0.1:18080/stalled $real"
        package=file
        total=310
        watchdog=325
        ;;
    per-file)
        mirrors="http://127.0.0.1:18080/404 $real"
        package=ed
        total=240
        watchdog=255
        ;;
    *) echo 'unknown apt fixture scenario' >&2; exit 2 ;;
esac
logs=/tmp/apt-$scenario
mkdir -p "$logs"
if dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -qx 'install ok installed'; then
    echo "probe package $package must start absent" >&2
    exit 1
fi
rm -f /var/cache/apt/archives/*.deb
python3 -u /opt/apt-failover/mirror.py --ready "$logs/ready" > "$logs/mirror.log" 2>&1 &
server_pid=$!
cleanup() {
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
}
trap cleanup EXIT
for n in 1 2 3 4 5 6 7 8 9 10; do
    test ! -f "$logs/ready" || break
    kill -0 "$server_pid"
    sleep 0.1
done
test -f "$logs/ready"
SECONDS=0
if CSCB_APT_MIRRORS="$mirrors" CSCB_APT_UPDATE_SECONDS=30 \
   CSCB_APT_INSTALL_SECONDS=90 CSCB_APT_HTTP_SECONDS=90 \
   CSCB_APT_LOCAL_SECONDS=30 CSCB_APT_TOTAL_SECONDS="$total" \
   CSCB_APT_STALL_SECONDS=180 CSCB_APT_STALL_BYTES=262144 \
   timeout -k 5s "${watchdog}s" bash /opt/cscb-ci/ubuntu-apt-install.sh \
   install --no-install-recommends "$package" > "$logs/helper.log" 2>&1; then
    status=0
else
    status=$?
fi
elapsed=$SECONDS
cat "$logs/helper.log" "$logs/mirror.log"
test "$status" -eq 0
dpkg-query -W -f='${Status}\n' "$package" | grep -qx 'install ok installed'
python3 /opt/apt-failover/verify.py "$scenario" "$elapsed" 30 90 30 --logs "$logs"
