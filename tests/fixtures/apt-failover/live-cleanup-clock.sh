# Acquisition owns phase-clock until its sample/ACK traversal returns. Once
# stop_phase owns supervision, its completed sleeps must consume that same
# monotonic clock, even after TERM leaves no producer to publish more samples.
# Keep the real sleeps and signals; account only for the requested teardown
# delay, never for acquisition waits, reads or process-group probes.
sleep() {
    local delay_cs=
    if [[ $(builtin caller 0) == *' stop_phase '* ]]; then
        case ${1-} in
            0.05) delay_cs=5 ;;
            0.01) delay_cs=1 ;;
        esac
    fi
    command sleep "$@" || return $?
    [[ -n $delay_cs ]] || return 0
    local whole fraction before after
    IFS=. builtin read -r whole fraction < "$APT_TEST_DIR/phase-clock"
    before=$((10#$whole * 100 + 10#$fraction))
    after=$((before + delay_cs))
    builtin printf '%s.%02d\n' "$((after / 100))" "$((after % 100))" > "$APT_TEST_DIR/phase-clock"
}
