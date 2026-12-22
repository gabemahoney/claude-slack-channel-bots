#!/usr/bin/env bash
# scripts/ci-base-build.sh: the /ci base-image build step.
#
# Based on the /ci skill's base-build commands at 946be79. This standalone
# step builds only the base, using the AD release tag or a checked local kit.
# Check both contexts without opening a login or taking the lease.
# Dockerfile.test.base.dockerignore admits only the four COPY inputs.
#
# The /ci runner (scripts/ci-run.ts) runs it in step 12, only when the base
# was missing at step 4 and is still missing just before the step: in a
# process group of its own, with the worktree root as its working directory,
# the runner's environment, and its output in the runner log.
#
# Exit status: 0 when the base build succeeded; 1 after one of its own
# `non-runnable:` lines on standard error; otherwise the base build command's
# own non-zero status.
# A return probe also detects streams and bash -c 'source "$0"'.
if (return 0 2>/dev/null); then
  builtin printf '%s\n' 'non-runnable: sourcing is unsupported. Run bash scripts/ci-base-build.sh.' >&2
  return 1
fi
BASE_TAG=cscb-ci-base:v21  # bump when docker/Dockerfile.test.base or one of its pins (ARG defaults) changes; package.json is not read
check_base_inputs() {
  if ! [ -f docker/Dockerfile.test.base.dockerignore ] || [ -L docker/Dockerfile.test.base.dockerignore ]; then
    echo "non-runnable: base build input inventory unavailable" >&2
    return 1
  fi
  # Count the complete inventory before streaming the original arguments.
  if (( $# )) && [[ -n ${CSCB_AD_KIT_DIR:-} ]]; then
    set -- 8 "$1" "${AD_KIT_FILES[@]}"
  else
    set -- 3 "${1:-}"
  fi
  check_base_paths "$1" "${CODEX_HOME:-${HOME:+$HOME/.codex}}" "${CSCB_AD_KIT_DIR:-${CSCB_AD_SRC_DIR:-}}" "${@:2}" ||
    { echo "non-runnable: Codex login home must be separate from all build inputs." >&2; return 1; }
}
check_base_paths() {
  (( $# == $1 + 1 )) || return 1
  shift
  # Preserve the original bytes. Bun can replace invalid UTF-8 in argv or
  # the environment with U+FFFD, selecting a different directory.
  printf '%s\0' "$@" | bun --no-env-file -e '
    import { isUtf8 } from "node:buffer"
    import { lstatSync, readFileSync } from "node:fs"
    import { refuseLoginInBuildInputs } from "./scripts/codex-login.ts"
    const bytes = readFileSync(0)
    if (!isUtf8(bytes)) process.exit(1)
    const text = bytes.toString()
    if (!Buffer.from(text).equals(bytes) || !text.endsWith("\0")) process.exit(1)
    const paths = text.slice(0, -1).split("\0")
    if (paths.length !== Number(process.argv[1]) || ![3, 8].includes(paths.length)) process.exit(1)
    const [home, source, context, ...files] = paths
    const roots = [".", "docker", source, context, ...files].filter(Boolean)
    if (home && !refuseLoginInBuildInputs(home, roots).ok) process.exit(1)
    for (const path of files) {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.nlink !== 1) process.exit(1)
    }
  ' -- "$#" 2>/dev/null
}
check_base_inputs || exit 1
# (note) The skill's guard stood here: the runner checks that the base is
# missing before it runs this step, so every line below always runs.
  # The agent-director release the base installs: read from
  # docker/Dockerfile.test.base's AD_VERSION (the one place it is set);
  # install.sh is taken from that release's tag, whose SHA-256 that file pins.
  AD_VERSION="$(bun --no-env-file -e '
    import { realpathSync } from "node:fs"
    import { resolve } from "node:path"
    import { readCodexConfig as readCheckedText } from "./ci-live/lib/codex-auth.ts"
    const recipe = "docker/Dockerfile.test.base"
    if (realpathSync.native(recipe) !== resolve(recipe)) process.exit(1)
    const pins = readCheckedText(recipe, 1024 * 1024).split("\n").filter(line => /^\s*ARG\s+AD_VERSION(?:=|\s|$)/i.test(line))
    if (pins.length !== 1 || !/^ARG AD_VERSION=(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$/.test(pins[0])) process.exit(1)
    process.stdout.write(pins[0].split("=")[1])
  ' 2>/dev/null)" || AD_VERSION=""
  if [ -z "${AD_VERSION}" ]; then
    echo "non-runnable: docker/Dockerfile.test.base sets no ARG AD_VERSION: run /ci from the repo root" >&2
    exit 1
  fi
  AD_TAG="v${AD_VERSION}"
  AD_SOURCE=release
  if [ -n "${CSCB_AD_KIT_DIR:-}" ]; then
    AD_SOURCE=kit
    case "${CSCB_AD_KIT_DIR}" in
      /*) ;;
      *) echo "non-runnable: CSCB_AD_KIT_DIR must be absolute" >&2; exit 1 ;;
    esac
    if [ ! -f "${CSCB_AD_KIT_DIR}/SHA256SUMS" ]; then
      echo "non-runnable: CSCB_AD_KIT_DIR holds no SHA256SUMS" >&2
      exit 1
    fi
    AD_CLIENT_VERSION="$(sed -n 's/^ARG AD_CLIENT_VERSION=//p' docker/Dockerfile.test.base)"
    if ! [[ "$AD_CLIENT_VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc\.(0|[1-9][0-9]*))?$ ]]; then
      echo "non-runnable: invalid local AD kit client version" >&2
      exit 1
    fi
    AD_KIT_ENTRIES=('AD_SHA256 agent-director-linux-amd64' 'AD_ADMIN_SHA256 agent-director-admin-linux-amd64'
      'AD_INSTALL_SH_SHA256 install.sh' "AD_CLIENT_TGZ_SHA256 agent-director-${AD_CLIENT_VERSION}.tgz")
    # Match declarations as parseAdPins does. Require every pin before reading the manifest.
    AD_KIT_PINS=("${AD_KIT_ENTRIES[@]%% *}")
    refuse_kit_pins() {
      echo "non-runnable: local AD kit pins unavailable" >&2
      exit 1
    }
    # Exit codes 65-68 identify a bad declaration without trusting failed stdout.
    AD_KIT_ROWS="$(
      exec 2>/dev/null
      set -o pipefail
      bun --no-env-file -e '
        import { readCodexConfig as readCheckedText } from "./ci-live/lib/codex-auth.ts"
        const lines = readCheckedText("docker/Dockerfile.test.base", 1024 * 1024).split("\n")
        for (const pin of process.argv.slice(1)) {
          const declaration = new RegExp(`^\\s*ARG\\s+${pin}(?:=|\\s|$)`, "i")
          const matches = lines.filter(line => declaration.test(line))
          if (matches.length !== 1 || !new RegExp(`^ARG ${pin}=[0-9a-f]{64}$`).test(matches[0])) {
            process.exit(64 + process.argv.indexOf(pin))
          }
          console.log(pin, matches[0].split("=")[1])
        }
      ' -- "${AD_KIT_PINS[@]}" | {
        # Reject NUL and blank final rows before command substitution strips them.
        IFS= read -r -d "" rows && exit 1
        [[ $rows != *$'\n\n' ]] || exit 1
        printf '%s' "$rows"
      }
    )" || {
      index=$(( $? - 65 ))
      (( index >= 0 && index < ${#AD_KIT_PINS[@]} )) || refuse_kit_pins
      echo "non-runnable: local AD kit manifest differs from ${AD_KIT_PINS[index]}" >&2
      exit 1
    }
    declare -A AD_KIT_DIGESTS=()
    shopt -u nocasematch  # Require exact pin names and lowercase hex even with bash -O nocasematch.
    while IFS= read -r row; do
      [[ $row =~ ^([A-Z0-9_]+)\ ([0-9a-f]{64})$ ]] || refuse_kit_pins
      pin=${BASH_REMATCH[1]}
      [[ " ${AD_KIT_PINS[*]} " == *" $pin "* && -z ${AD_KIT_DIGESTS[$pin]:-} ]] || refuse_kit_pins
      AD_KIT_DIGESTS[$pin]=${BASH_REMATCH[2]}
    done <<< "$AD_KIT_ROWS"
    (( ${#AD_KIT_DIGESTS[@]} == ${#AD_KIT_PINS[@]} )) || refuse_kit_pins
    AD_KIT_FILES=("${CSCB_AD_KIT_DIR}/SHA256SUMS")
    for entry in "${AD_KIT_ENTRIES[@]}"; do
      asset=${entry#* }
      if [ ! -f "${CSCB_AD_KIT_DIR}/${asset}" ]; then
        echo "non-runnable: cannot stage local AD kit asset ${asset}" >&2
        exit 1
      fi
      AD_KIT_FILES+=("${CSCB_AD_KIT_DIR}/${asset}")
    done
  fi
  # Check the whole source inventory and the new context before reading
  # any kit bytes or extracting the installer from the release checkout.
  AD_INSTALL_CTX="$(mktemp -d "${TMPDIR:-/tmp}/cscb-ci-ad-install-XXXXXX")" || exit 1
  trap 'rm -rf "${AD_INSTALL_CTX}"' EXIT
  check_base_inputs "$AD_INSTALL_CTX" || exit 1
  if [ -n "${CSCB_AD_KIT_DIR:-}" ]; then
    for entry in "${AD_KIT_ENTRIES[@]}"; do
      pin=${entry%% *}
      asset=${entry#* }
      digest=${AD_KIT_DIGESTS[$pin]}
      if ! grep -Fxq -- "${digest}  ${asset}" "${CSCB_AD_KIT_DIR}/SHA256SUMS"; then
        echo "non-runnable: local AD kit manifest differs from ${pin}" >&2
        exit 1
      fi
      if ! cp "${CSCB_AD_KIT_DIR}/${asset}" "${AD_INSTALL_CTX}/${asset}"; then
        echo "non-runnable: cannot stage local AD kit asset ${asset}" >&2
        exit 1
      fi
      if ! actual="$(sha256sum < "${AD_INSTALL_CTX}/${asset}")" || [[ ${actual%% *} != "$digest" ]]; then
        echo "non-runnable: local AD kit digest mismatch for ${asset}" >&2
        exit 1
      fi
    done
    cp "${CSCB_AD_KIT_DIR}/SHA256SUMS" "${AD_INSTALL_CTX}/SHA256SUMS" || exit 1
  else
  if [ -z "${CSCB_AD_SRC_DIR:-}" ]; then
    echo "non-runnable: CSCB_AD_SRC_DIR is unset: set it to a checkout of agent-director's source tree holding the tag ${AD_TAG}" >&2
    exit 1
  fi
  if ! git -C "${CSCB_AD_SRC_DIR}" rev-parse --verify --quiet "refs/tags/${AD_TAG}" >/dev/null; then
    echo "non-runnable: CSCB_AD_SRC_DIR (${CSCB_AD_SRC_DIR}) has no tag ${AD_TAG}: set CSCB_AD_SRC_DIR to a checkout of agent-director's source tree holding that tag (this skill fetches nothing into it)" >&2
    exit 1
  fi
  if ! git -C "${CSCB_AD_SRC_DIR}" show "${AD_TAG}:skills/install-agent-director/install.sh" > "${AD_INSTALL_CTX}/install.sh"; then
    rm -rf "${AD_INSTALL_CTX}"
    echo "non-runnable: could not extract skills/install-agent-director/install.sh at ${AD_TAG} from CSCB_AD_SRC_DIR (${CSCB_AD_SRC_DIR}): set CSCB_AD_SRC_DIR to a checkout of agent-director's source tree holding that tag" >&2
    exit 1
  fi
  fi
  # The base layer fetches agent-director 0.10.0's binary through GitHub's
  # API with a token; supply one at build time. Prefer the operator's gh CLI token.
  # The token goes in as the BuildKit secret gh_token, read from GH_TOKEN,
  # which is set only in this one command's environment. Never pass it with
  # --build-arg: a build-arg's value is recorded in the image history of the
  # base and of every image built on it, and the build log prints it.
  # --network=host: the base layer fetches bun, the npm packages and the
  # agent-director binaries; on some hosts the default docker bridge network
  # intermittently fails these fetches with SSL/timeout errors even when the
  # host reaches the same URLs fine. Host networking sidesteps that. It only
  # affects this one-time base build, so the blast radius is minimal.
  if ! check_base_inputs "$AD_INSTALL_CTX"; then
    rm -rf "${AD_INSTALL_CTX}"
    exit 1
  fi
  GH_TOKEN="$(GH_CONFIG_DIR=$HOME/.config/gh-personal gh auth token 2>/dev/null || gh auth token 2>/dev/null || echo "")" \
    docker build --network=host --secret id=gh_token,env=GH_TOKEN --progress=quiet \
    --build-context agent-director-install="${AD_INSTALL_CTX}" \
    --build-arg AD_SOURCE="${AD_SOURCE}" \
    -f docker/Dockerfile.test.base -t "${BASE_TAG}" .
  BASE_BUILD_STATUS=$?
  rm -rf "${AD_INSTALL_CTX}"
  [ "${BASE_BUILD_STATUS}" -eq 0 ] || exit "${BASE_BUILD_STATUS}"
