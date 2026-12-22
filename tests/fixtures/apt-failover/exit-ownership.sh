# Only the canonical helper owns these functions/traps. Fresh execs of Bash
# (the inert timeout/apt wrappers) must keep their normal startup semantics.
# Bash 5.1 sets $0 after BASH_ENV. A builtin reads this shell's actual argv;
# /proc/self also works when local PIDs differ from the mounted /proc's PIDs.
tw_exit_helper_invocation() {
  local -a tw_exit_argv=()
  builtin mapfile -d '' -t tw_exit_argv 2>/dev/null < /proc/self/cmdline || return 1
  local tw_exit_script=${tw_exit_argv[1]-}
  [[ ${tw_exit_script##*/} == ubuntu-apt-install.sh ]]
}
if ! tw_exit_helper_invocation; then
  builtin unset -f tw_exit_helper_invocation
  return 0
fi
builtin unset -f tw_exit_helper_invocation

# DEBUG runs at a function's definition line before its first body command.
# Match that line, supplied from the actual helper, to observe each entry once
# without wrapping cleanup or replacing its first `local cleanup_status=$?`.
# Bash preserves the interrupted command's status across a DEBUG action.
tw_exit_trace() {
  case ${FUNCNAME[1]-}:${BASH_LINENO[0]-} in
    cleanup:"$TW_EXIT_CLEANUP_LINE"|cleanup_status_files:"$TW_EXIT_FILES_LINE")
      local tw_exit_exists=no
      [[ -n ${status_dir-} && -d $status_dir ]] && tw_exit_exists=yes
      builtin printf '%s\t%s\t%s\t%s\t%s\t%s\n' "${FUNCNAME[1]}" "$BASHPID" "$$" "$1" \
        "${status_dir:--}" "$tw_exit_exists" >> "$APT_TEST_DIR/exit-ownership-trace"
      ;;
  esac
}
set -T
trap 'tw_exit_trace "$?"' DEBUG

# Use the existing fault observer when present. Otherwise record, and return,
# the real builtin result unchanged. Prefix locals so wait -p can still assign
# the helper's dynamically scoped `completed` variable.
if ! builtin declare -F wait >/dev/null && [[ $TW_EXIT_WAITS == yes ]]; then
  wait() {
    local tw_exit_arg tw_exit_dest= tw_exit_event=0 tw_exit_next=0 tw_exit_rc=0
    local -a tw_exit_pids=()
    for tw_exit_arg in "$@"; do
      if ((tw_exit_next)); then tw_exit_dest=$tw_exit_arg; tw_exit_next=0; continue; fi
      case $tw_exit_arg in
        -p) tw_exit_next=1 ;;
        -n) tw_exit_event=1 ;;
        -*) ;;
        *) tw_exit_pids+=("$tw_exit_arg") ;;
      esac
    done
    if (( ! tw_exit_event )); then
      for tw_exit_arg in "${tw_exit_pids[@]}"; do
        builtin printf 'pid-enter\t%s\t0\n' "$tw_exit_arg" >> "$APT_TEST_DIR/wait-ledger"
      done
    fi
    builtin wait "$@" || tw_exit_rc=$?
    if ((tw_exit_event)); then
      if [[ -n $tw_exit_dest && -n ${!tw_exit_dest-} ]]; then
        builtin printf 'consumed\t%s\t%s\n' "${!tw_exit_dest}" "$tw_exit_rc" >> "$APT_TEST_DIR/wait-ledger"
      fi
    else
      for tw_exit_arg in "${tw_exit_pids[@]}"; do
        builtin printf 'consumed\t%s\t%s\n' "$tw_exit_arg" "$tw_exit_rc" >> "$APT_TEST_DIR/wait-ledger"
      done
    fi
    return "$tw_exit_rc"
  }
fi

[[ -n $TW_EXIT_CHILD ]] || return 0

tw_exit_register() {
  local tw_exit_stat tw_exit_key tw_exit_value tw_exit_group
  local -a tw_exit_fields
  builtin read -r tw_exit_stat < /proc/self/stat
  builtin read -ra tw_exit_fields <<< "${tw_exit_stat##*) }"
  while builtin read -r tw_exit_key tw_exit_value; do
    if [[ $tw_exit_key == NSpgid: ]]; then tw_exit_group=${tw_exit_value##*[[:space:]]}; break; fi
  done < /proc/self/status
  builtin printf '{"pid":%s,"hostPid":%s,"pgid":%s,"groupHostPid":%s,"start":"%s"}\n' \
    "$BASHPID" "${tw_exit_stat%% *}" "$tw_exit_group" "${tw_exit_fields[2]}" "${tw_exit_fields[19]}" >> "$APT_TEST_DIR/pids.jsonl"
  builtin printf '%s\t%s\t%s\t%s\t%s\n' "$BASHPID" "${tw_exit_stat%% *}" "${tw_exit_fields[19]}" \
    "$$" "$status_dir" > "$APT_TEST_DIR/exit-child-ready"
}
tw_exit_dispatch() {
  # This is explicitly shell-level EXIT-action coverage. The separate native
  # fork-gate proof covers TERM before Bash's first child command. Here a real
  # async helper child re-arms the actual inherited action, then really exits.
  tw_exit_register
  builtin trap -p EXIT > "$APT_TEST_DIR/exit-child-action"
  eval "$(builtin trap -p EXIT)"
  exit "$1"
}
kill() {
  if [[ $BASHPID != $$ && ( $1 == -TERM || $1 == -KILL ) && ${*: -1} == -${phase_pid-} ]]; then
    builtin printf '%s\t%s\t%s\n' "$BASHPID" "$1" "${*: -1}" >> "$APT_TEST_DIR/exit-child-group-signals"
  fi
  builtin kill "$@"
}
sleep() {
  if [[ $BASHPID != $$ && $TW_EXIT_CHILD == tick && $1 == 1 && ! -e "$APT_TEST_DIR/exit-child-ready" ]]; then
    local tw_exit_i
    for ((tw_exit_i=0; tw_exit_i<600; tw_exit_i++)); do
      if [[ -e "$APT_TEST_DIR/ownership-phase-ready" ]]; then tw_exit_dispatch 0; fi
      command "$TW_EXIT_SLEEP" 0.005
    done
    builtin printf 'EXIT fixture phase readiness expired\n' >&2
    exit 96
  fi
  if [[ $BASHPID != $$ ]]; then exec "$TW_EXIT_SLEEP" "$@"; fi
  command "$TW_EXIT_SLEEP" "$@"
}
setsid() {
  if [[ $BASHPID != $$ && $TW_EXIT_CHILD == "${phase-}" && ! -e "$APT_TEST_DIR/exit-child-ready" ]]; then
    if [[ /proc/self/fd/3 -ef "$status_dir/acquire" ]]; then
      builtin printf 'status\n' > "$APT_TEST_DIR/exit-child-fd"
    else
      builtin printf 'statusless\n' > "$APT_TEST_DIR/exit-child-fd"
    fi
    # This child's actual failed command outcome rotates to the next mirror;
    # no wait result or diagnostic is injected into the parent.
    tw_exit_dispatch 100
  fi
  exec "$TW_EXIT_SETSID" "$@"
}
