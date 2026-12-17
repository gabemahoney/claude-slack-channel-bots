#!/bin/bash
# npm's platform package holds the native ELF, unlike its JS CLI launcher.
set -euo pipefail
[[ -e /etc/cscb-ci-image ]] || exit 2
version=0.166.0
dir="/opt/codex/$version"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
npm pack --ignore-scripts --pack-destination "$stage" "@openai/codex@$version-linux-x64" > /dev/null
tar -xzf "$stage/openai-codex-$version-linux-x64.tgz" -C "$stage"
vendor="$stage/package/vendor/x86_64-unknown-linux-musl"
for native in "$vendor/bin/codex" "$vendor/bin/codex-code-mode-host"; do
    [[ -f "$native" && ! -L "$native" && -x "$native" ]] || { echo "ERROR: missing or non-executable ${native##*/}" >&2; exit 1; }
    file -b "$native" | grep -q '^ELF ' || { echo "ERROR: invalid ELF ${native##*/}" >&2; exit 1; }
done
# Keep the package's sibling binaries and resources together. The stable
# entry point resolves into bin/ for native executable-relative lookup.
mkdir -p "$dir"
cp -a "$vendor/." "$dir/"
ln -s bin/codex "$dir/codex"
actual=$("$dir/codex" --version)
[[ "$actual" == "codex-cli $version" ]] || { echo 'ERROR: Codex native version mismatch' >&2; exit 1; }
printf 'Codex native %s\n' "$actual"
