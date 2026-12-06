# Shared immutable historical AD acquisition; sourced after scenario.sh.
historical_ad_asset_failure() {
    printf 'historical-assets: stage=%s asset=%s\n' "$1" "${2:-metadata}" >&2
}

# Both acquisition routes use the immutable record printed from the repo pins.
historical_ad_assets() {
    require_ci_image historical_ad_assets
    require_scenario_home historical_ad_assets
    local record="$1" target="$2" kit_root="${3:-/opt/cscb-kit/historical-ad}" version asset field expected actual url
    [[ "${target}" == "${SCENARIO_ROOT}/"* && -d "${target}" ]] || { historical_ad_asset_failure target-directory; return 1; }
    version="$(jq -er '.version|select(test("^[0-9]+[.][0-9]+[.][0-9]+$"))' "${record}")" || { historical_ad_asset_failure release-version "${asset:-metadata}"; return 1; }
    local kit="${kit_root}/v${version}"
    for asset in agent-director-linux-amd64 agent-director-admin-linux-amd64 install.sh; do
        case "${asset}" in
            agent-director-linux-amd64) field=binary_sha256 ;;
            agent-director-admin-linux-amd64) field=admin_sha256 ;;
            install.sh) field=installer_sha256 ;;
        esac
        expected="$(jq -er --arg field "${field}" '.[$field]|select(test("^[0-9a-f]{64}$"))' "${record}")" || { historical_ad_asset_failure expected-hash "${asset:-metadata}"; return 1; }
        if [[ -d "${kit}" ]]; then
            [[ -f "${kit}/${asset}" && ! -L "${kit}/${asset}" ]] || { historical_ad_asset_failure local-file "${asset:-metadata}"; return 1; }
            cp -- "${kit}/${asset}" "${target}/${asset}" || { historical_ad_asset_failure local-copy "${asset:-metadata}"; return 1; }
        else
            url="https://github.com/gabemahoney/agent-director/releases/download/v${version}/${asset}"
            if [[ "${asset}" == install.sh ]]; then
                url="https://raw.githubusercontent.com/gabemahoney/agent-director/v${version}/skills/install-agent-director/install.sh"
            fi
            curl -fLsS --retry 3 --max-time 120 "${url}" -o "${target}/${asset}" || { historical_ad_asset_failure download "${asset:-metadata}"; return 1; }
        fi
        actual="$(sha256sum "${target}/${asset}")" || { historical_ad_asset_failure actual-hash "${asset:-metadata}"; return 1; }
        [[ "${actual%% *}" == "${expected}" ]] || { historical_ad_asset_failure hash-equality "${asset:-metadata}"; return 1; }
    done
    chmod 755 "${target}/agent-director-linux-amd64" "${target}/agent-director-admin-linux-amd64" "${target}/install.sh" || { historical_ad_asset_failure chmod; return 1; }
}

