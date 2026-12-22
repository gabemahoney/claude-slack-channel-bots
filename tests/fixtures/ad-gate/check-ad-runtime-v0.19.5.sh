check_ad_runtime() {
    local binary="$1" record="$2" step="${3:-agent-director runtime provenance}"
    require_ci_image "${step}"
    require_scenario_home "${step}"
    local expected version commit digest observed actual observed_version observed_commit
    expected=$(jq -er '[.version, .commit, .binary_sha256]
        | if (all(.[]; type == "string" and length > 0)) then @tsv else error("identity fields missing") end' "${record}") \
        || fail "${step}: runtime record is missing or invalid"
    IFS=$'\t' read -r version commit digest <<< "${expected}"
    local version_re='^[0-9]+\.[0-9]+\.[0-9]+$'
    if jq -e '.candidate_overlay == true' "${record}" > /dev/null; then
        version_re='^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$'
    fi
    [[ "${version}" =~ ${version_re} && "${commit}" =~ ^[0-9a-f]{40}$ && "${digest}" =~ ^[0-9a-f]{64}$ ]] \
        || fail "${step}: runtime record has malformed identity fields"
    [[ -f "${binary}" && -x "${binary}" ]] || fail "${step}: runtime binary is missing or not executable"
    actual=$(sha256sum "${binary}") || fail "${step}: could not hash runtime binary"
    actual="${actual%% *}"
    # Check bytes before executing them. A negative leg must require this
    # specific mismatch; a missing file is never an expected rejection.
    if [[ "${actual}" != "${digest}" ]]; then
        printf 'ad-runtime rejected: binary digest mismatch for %s (expected %s, got %s)\n' "${binary}" "${digest}" "${actual}" >&2
        return 1
    fi
    observed=$("${binary}" version) || fail "${step}: runtime version probe failed"
    observed=$(jq -er '[.version, .commit]
        | if (all(.[]; type == "string" and length > 0)) then @tsv else error("identity fields missing") end' <<< "${observed}") \
        || fail "${step}: runtime version probe returned malformed identity"
    IFS=$'\t' read -r observed_version observed_commit <<< "${observed}"
    if [[ "${observed_version}" != "${version}" || "${observed_commit}" != "${commit}" ]]; then
        printf 'ad-runtime rejected: version/commit mismatch for %s\n' "${binary}" >&2
        return 1
    fi
    jq -nc --arg step "${step}" --arg path "${binary}" --arg version "${version}" \
        --arg commit "${commit}" --arg sha256 "${actual}" \
        '{step: $step, path: $path, version: $version, commit: $commit, sha256: $sha256}' \
        >> "${SCENARIO_ROOT}/ad-runtime.jsonl" || fail "${step}: could not retain runtime provenance"
    printf 'agent-director %s (%s) at %s; sha256 %s\n' "${version}" "${commit}" "${binary}" "${actual}"
}
