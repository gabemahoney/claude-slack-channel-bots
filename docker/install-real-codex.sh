#!/bin/bash
# Install the complete native release, or verify an existing image without
# downloading or executing Codex. Only successful verification prints a proof.
set -euo pipefail
[[ -e /etc/cscb-ci-image ]] || exit 2

version=0.179.0
target=x86_64-unknown-linux-musl
dir="/opt/codex/$version"
asset="codex-package-$target.tar.gz"
# https://api.github.com/repos/openai/codex/releases/tags/rust-v0.179.0
# assets[].digest for codex-package-x86_64-unknown-linux-musl.tar.gz
archive_sha256=415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf
# package_digest on the verified archive, so a cached image cannot replace
# the binaries and regenerate its own checksums.
package_sha256=cb25bceb2f99b367dcc3d5eae0768d24a0eb0873210a4e6a1183126af4ac9e9b

refuse() { echo "ERROR: Codex $1" >&2; exit 1; }

release_proof() {
    printf '{"version":"%s","target":"%s","archiveSha256":"%s","executable":"%s"}\n' \
        "$version" "$target" "$archive_sha256" "$dir/bin/codex"
}

# Include paths, types, permissions and every file's contents. Ignore uid,
# gid and timestamps, which can change when the image is built or copied.
package_digest() (
    cd "$dir" || exit 1
    local members=(bin codex-package.json codex-path codex-resources)
    {
        find "${members[@]}" -printf '%y %m %p\0' || exit 1
        find "${members[@]}" -type f -exec sha256sum --zero -- {} +
    } | LC_ALL=C sort -z | sha256sum
)

verify() {
    local selected=$1 digest
    if [[ ! -f "$dir/release.json" || -L "$dir/release.json" ]] ||
        ! cmp -s "$dir/release.json" <(release_proof); then
        refuse 'release provenance mismatch'
    fi
    [[ -L "$dir/codex" && "$(readlink "$dir/codex")" == bin/codex &&
       "$selected" == /* && -f "$selected" && -x "$selected" &&
       "$selected" -ef "$dir/bin/codex" &&
       "$(readlink -e -- "$selected")" == "$dir/bin/codex" ]] || refuse 'executable selection mismatch'
    digest=$(package_digest 2>/dev/null) || refuse 'package unreadable'
    [[ "${digest%% *}" == "$package_sha256" ]] || refuse 'package contents or permissions mismatch'
    jq -e --arg version "$version" --arg target "$target" \
        '.version == $version and .target == $target and .entrypoint == "bin/codex"' \
        "$dir/codex-package.json" >/dev/null || refuse 'release manifest mismatch'
    release_proof
}

install_release() {
    stage=$(mktemp -d)
    trap 'rm -rf "$stage"' EXIT
    curl -q -fsSL --proto '=https' -o "$stage/$asset" \
        "https://github.com/openai/codex/releases/download/rust-v$version/$asset" || refuse 'download failed'
    printf '%s  %s\n' "$archive_sha256" "$stage/$asset" | sha256sum --check --status ||
        refuse 'release archive checksum mismatch'
    # Keep all siblings in the release's executable-relative layout.
    mkdir -p /opt/codex
    mkdir "$dir"
    tar --no-same-owner --same-permissions -xzf "$stage/$asset" -C "$dir"
    ln -s bin/codex "$dir/codex"
    release_proof > "$dir/release.json"
    verify "$dir/codex"
}

[[ "$(uname -sm)" == 'Linux x86_64' ]] || refuse 'unsupported platform'
case "${1:-}" in
    --install) [[ $# == 1 ]] || exit 64; install_release ;;
    --verify)  [[ $# == 2 ]] || exit 64; verify "$2" ;;
    *) exit 64 ;;
esac
