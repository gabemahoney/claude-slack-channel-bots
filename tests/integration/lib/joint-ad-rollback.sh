# Joint CSCB/AD rollback fixture. Source after scenario.sh and historical-ad.sh.
# Keep HOME fixed for CSCB/native history; exchange complete stopped AD
# directories, never put a historical binary over a candidate's store.
joint_ad_paths() {
    require_ci_image joint_ad_rollback
    require_scenario_home joint_ad_rollback
    [[ "${SCENARIO_AD_ROOT}" == "${HOME}/.config/agent-director" && ! -L "${SCENARIO_AD_ROOT}" ]] \
        || fail 'joint rollback requires the scenario standard AD directory'
    JOINT_CURRENT_DIR="${SCENARIO_ROOT}/candidate-ad-before-downgrade"
    JOINT_OLD_DIR="${SCENARIO_ROOT}/historical-ad-after-downgrade"
    JOINT_ASSETS="${SCENARIO_ROOT}/joint-rollback-assets"
}

joint_ad_stopped() {
    joint_ad_paths
    [[ -z "$(server_pid)" ]] || fail 'joint rollback requires a stopped CSCB server'
    # stop --stop-bots precedes this call. Also close any finished session's
    # remaining owned processes before moving the shared directory away.
    _scenario_stop_tmux || fail 'joint rollback: owned tmux callers remain'
    ad_capture_retry list
    [[ "${AD_RC}" == 0 ]] && jq -e '.spawns | type == "array" and all(.[]; .state == "ended" or .state == "missing")' "${AD_OUT}" > /dev/null \
        || fail 'joint rollback: AD still has a live or unverified caller'
}

# Preserve one append-only audit prefix across both installations. The old
# installer receives only logs, not the candidate store/config/version files.
# End records retain their physical main-log offsets because the prefix is
# copied byte for byte, before any historical shim call can append to it.
joint_ad_copy_trace() {
    local from="$1" to="$2" name
    mkdir -p "${to}/bin"
    for name in agent-director-shim.log agent-director-shim.log.ends; do
        if [[ -f "${from}/bin/${name}" ]]; then
            cp -p -- "${from}/bin/${name}" "${to}/bin/${name}" \
                && cmp -s -- "${from}/bin/${name}" "${to}/bin/${name}" \
                || fail 'joint rollback: shim trace copy differs'
        fi
    done
}

joint_ad_rollback() {
    joint_ad_stopped
    local kit_root="${1:-/opt/cscb-kit/historical-ad}"
    [[ ! -e "${JOINT_CURRENT_DIR}" && ! -L "${JOINT_CURRENT_DIR}" \
        && ! -e "${JOINT_OLD_DIR}" && ! -L "${JOINT_OLD_DIR}" \
        && ! -e "${JOINT_ASSETS}" && ! -L "${JOINT_ASSETS}" ]] \
        || fail 'joint rollback directories already exist'
    mkdir "${JOINT_ASSETS}"
    bun "${PRINTER}" preAgentDeliveryRelease > "${JOINT_ASSETS}/release.json"
    [[ "$(jq -er .version "${JOINT_ASSETS}/release.json")" == 0.18.8 ]] \
        || fail 'joint rollback requires the pinned historical AD 0.18.8'
    # Verify every asset before changing either installed stack.
    historical_ad_assets "${JOINT_ASSETS}/release.json" "${JOINT_ASSETS}" "${kit_root}" \
        || fail 'joint rollback: historical asset missing or immutable hash mismatch'
    JOINT_CURRENT_RECORD="${SCENARIO_INSTALLED_AD_RECORD}"
    JOINT_CURRENT_DELIVERY_ARGS=("${SCENARIO_CLAUDE_DELIVERY_ARGS[@]}")
    check_ad_runtime "${SCENARIO_AD_BIN}.real" "${JOINT_CURRENT_RECORD}" 'joint rollback: retain candidate' \
        || fail 'joint rollback: candidate identity mismatch'
    mv -- "${SCENARIO_AD_ROOT}" "${JOINT_CURRENT_DIR}"
    joint_ad_copy_trace "${JOINT_CURRENT_DIR}" "${SCENARIO_AD_ROOT}"
    [[ ! -e "${SCENARIO_AD_ROOT}/state.db" ]] || fail 'joint rollback must install a fresh historical store'
    local SCENARIO_RELEASE_BIN="${JOINT_ASSETS}/agent-director-linux-amd64"
    local SCENARIO_RELEASE_ADMIN="${JOINT_ASSETS}/agent-director-admin-linux-amd64"
    local SCENARIO_RELEASE_INSTALL_SH="${JOINT_ASSETS}/install.sh"
    local SCENARIO_RELEASE_RECORD="${JOINT_ASSETS}/release.json"
    install_ad_release 'joint rollback: historical AD in its own fresh store'
    # The old native pin is part of the historical stack. Do not copy the
    # candidate's configuration (which may contain new settings) into it.
    python3 -c 'import json,sys; print("[launch]\nclaude_path = " + json.dumps(sys.argv[1]))' \
        "${REAL_CLAUDE}" > "${SCENARIO_AD_ROOT}/config.toml"
    JOINT_ROLLBACK_ACTIVE=1
    joint_ad_require_historical
    echo 'recorded: joint rollback installed verified AD 0.18.8 with a separate store; candidate directory retained'
}

joint_ad_require_historical() {
    joint_ad_paths
    [[ "${JOINT_ROLLBACK_ACTIVE:-0}" == 1 && -d "${JOINT_CURRENT_DIR}" \
        && "${SCENARIO_INSTALLED_AD_RECORD}" == "${JOINT_ASSETS}/release.json" ]] \
        || fail 'joint rollback: refusing historical CSCB without its historical AD/store'
    check_ad_runtime "${SCENARIO_AD_BIN}.real" "${JOINT_ASSETS}/release.json" 'joint rollback: before historical CSCB start' \
        || fail 'joint rollback: refusing historical CSCB while another AD binary is installed'
}

joint_ad_start_historical() {
    joint_ad_require_historical
    start_server --live
}

joint_ad_restore() {
    joint_ad_require_historical
    joint_ad_stopped
    [[ ! -e "${JOINT_OLD_DIR}" && ! -L "${JOINT_OLD_DIR}" ]] \
        || fail 'joint rollback: historical archive already exists'
    mv -- "${SCENARIO_AD_ROOT}" "${JOINT_OLD_DIR}"
    mv -- "${JOINT_CURRENT_DIR}" "${SCENARIO_AD_ROOT}"
    joint_ad_copy_trace "${JOINT_OLD_DIR}" "${SCENARIO_AD_ROOT}"
    SCENARIO_INSTALLED_AD_RECORD="${JOINT_CURRENT_RECORD}"
    SCENARIO_CLAUDE_DELIVERY_ARGS=("${JOINT_CURRENT_DELIVERY_ARGS[@]}")
    check_ad_runtime "${SCENARIO_AD_BIN}.real" "${SCENARIO_INSTALLED_AD_RECORD}" 'joint rollback: restored candidate and its store' \
        || fail 'joint rollback: restored candidate identity mismatch'
    JOINT_ROLLBACK_ACTIVE=0
    echo 'recorded: candidate AD restored with its retained store before current CSCB startup'
}
