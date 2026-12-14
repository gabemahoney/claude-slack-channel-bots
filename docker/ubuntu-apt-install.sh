#!/usr/bin/env bash
# Shared Ubuntu build installer: job-scheduler README, "Bounded apt in job builds".
# Adopt its mirror+file priorities, rotation and interrupted-dpkg recovery.
# j20261214185902-31ee67: good updates <=6.4s, base install <=19s,
# NodeSource setup <=19.3s, nodejs download <=40.2s. Its 120s/300s recipe
# permits 21.5min per apt step; base + NodeSource would exceed the 30min cap.
# Keep measured bounds: with kill grace base 3*(35+95)=390s, node
# 3*(50+35+95)=540s. Setup recovery shares S; install recovery shares I.
# Override mirrors/bounds for probes.
set -euo pipefail

invalid() { printf 'CSCB-APT result=invalid reason=%s\n' "$1" >&2; exit 2; }
trap 'invalid local-setup-failed' ERR

mirrors=${CSCB_APT_MIRRORS-'http://mirrors.mit.edu/ubuntu http://mirrors.edge.kernel.org/ubuntu http://archive.ubuntu.com/ubuntu'}
update_seconds=${CSCB_APT_UPDATE_SECONDS-30}
install_seconds=${CSCB_APT_INSTALL_SECONDS-90}
setup_seconds=${CSCB_APT_SETUP_SECONDS-45}
http_seconds=${CSCB_APT_HTTP_SECONDS-10}
root=${CSCB_APT_ROOT-/}
for seconds in "$update_seconds" "$install_seconds" "$setup_seconds" "$http_seconds"; do
    [[ $seconds =~ ^[1-9][0-9]*$ ]] || invalid invalid-bound
done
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
mirror_list=$apt_dir/mirrors/ubuntu.list
mkdir -p "$apt_dir/sources.list.d" "$apt_dir/apt.conf.d" "$apt_dir/mirrors" "$lists"
# Preserve third-party sources (notably nodesource.list) across invocations.
rm -f "$apt_dir/sources.list.d/ubuntu.sources" "$apt_dir/sources.list.d/ubuntu.list"
printf 'Acquire::Retries "0";\nAcquire::http::Timeout "%s";\nAcquire::https::Timeout "%s";\nDpkg::Use-Pty "0";\n' \
    "$http_seconds" "$http_seconds" > "$apt_dir/apt.conf.d/99zz-cscb-apt"

for suite in "$codename" "$codename-updates" "$codename-security"; do
    printf 'deb mirror+file:%s %s main restricted universe multiverse\n' "$mirror_list" "$suite"
done > "$apt_dir/sources.list"

mirror_count=${#mirror_urls[@]}
for ((attempt = 1; attempt <= mirror_count; attempt++)); do
    # Keep all mirrors available for per-file fallback, rotating priority one
    # when a trickle or interrupted install reaches its wall-clock deadline.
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
        printf 'CSCB-APT attempt=%s mirror=%s phase=setup%s\n' "$attempt" "$mirror" "$order_field"
        order_field=
        if timeout -k 5s "$setup_seconds" bash -o pipefail -ec 'trap "" TERM; dpkg --configure -a; curl -fsSL https://deb.nodesource.com/setup_20.x | bash -'; then
            :
        else
            rc=$?
            printf 'CSCB-APT attempt=%s phase=setup result=failed exit=%s\n' "$attempt" "$rc"
            continue
        fi
        # Setup performs its own apt work. Do not reuse its indexes for update.
        rm -rf -- "$lists"/*
    fi

    printf 'CSCB-APT attempt=%s mirror=%s phase=update%s\n' "$attempt" "$mirror" "$order_field"
    if timeout -k 5s "$update_seconds" apt-get --error-on=any update; then
        :
    else
        rc=$?
        printf 'CSCB-APT attempt=%s phase=update result=failed exit=%s\n' "$attempt" "$rc"
        continue
    fi
    printf 'CSCB-APT attempt=%s mirror=%s phase=install\n' "$attempt" "$mirror"
    if timeout -k 5s "$install_seconds" sh -ec 'trap "" TERM; dpkg --configure -a; apt-get install -y "$@"' sh "$@"; then
        printf 'CSCB-APT attempt=%s mirror=%s result=success\n' "$attempt" "$mirror"
        exit 0
    else
        rc=$?
        printf 'CSCB-APT attempt=%s phase=install result=failed exit=%s\n' "$attempt" "$rc"
    fi
done
printf 'CSCB-APT result=exhausted attempts=%s\n' "$mirror_count" >&2
exit 1
