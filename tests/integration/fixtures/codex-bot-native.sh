#!/usr/bin/env bash
# Serving-gate policy selector. Original CSCB spawn/resume argv stays intact.
set -euo pipefail
# The read-only AD goal helper is verified separately and is never a launch.
# Its selector journals guard and grammar refusals as closed facts.
if [[ "${!#}" == app-server ]]; then
    unset NODE_EXTRA_CA_CERTS HTTPS_PROXY NO_PROXY
    native="$(env -u TMUX -u TMUX_PANE bun /tests/integration/fixtures/codex-bot-assertions.ts selector-helper "$@")" || exit 70
    exec "${native}" "$@"
fi
[[ -f /etc/cscb-ci-image ]] || { echo 'codex-bot-native requires the CI image' >&2; exit 70; }
[[ -n "${SCENARIO_ROOT:-}" && "${HOME:-}" == "${SCENARIO_ROOT}"/* ]] || exit 70
if [[ $# != 1 || "$1" != --version ]]; then
    [[ "${CODEX_HOME:-}" == "${HOME}/.codex" ]] || exit 70
fi
# Only the CSCB server trusts the generated file-host CA.
unset NODE_EXTRA_CA_CERTS HTTPS_PROXY NO_PROXY
native="$(env -u TMUX -u TMUX_PANE bun /tests/integration/fixtures/codex-bot-assertions.ts selector "$@")" || exit 70
if [[ $# == 1 && "$1" == --version ]]; then exec "${native}" "$@"; fi
# These documented CLI options prevent native tooltip persistence, preserve
# file-based login and keep explicit shell approvals observable. No prompt.
policy=(-c 'cli_auth_credentials_store="file"' -c 'tui.show_tooltips=false' -a on-request -s workspace-write)
if [[ "${1:-}" == resume ]]; then
    exec "${native}" "$1" "$2" "${policy[@]}" "${@:3}"
fi
exec "${native}" "${policy[@]}" "$@"
