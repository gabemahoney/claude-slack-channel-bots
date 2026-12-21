tw_register() {
  local tw_stat tw_host tw_key tw_value tw_group
  local -a tw_fields
  builtin read -r tw_stat < /proc/self/stat
  tw_host=${tw_stat%% *}
  builtin read -ra tw_fields <<< "${tw_stat##*) }"
  while builtin read -r tw_key tw_value; do
    if [[ $tw_key == NSpgid: ]]; then tw_group=${tw_value##*[[:space:]]}; break; fi
  done < /proc/self/status
  builtin printf '{"pid":%s,"hostPid":%s,"pgid":%s,"groupHostPid":%s,"start":"%s"}\n' \
    "$BASHPID" "$tw_host" "$tw_group" "${tw_fields[2]}" "${tw_fields[19]}" >> "$APT_TEST_DIR/pids.jsonl"
}
tw_gate() {
  local tw_i
  for ((tw_i=0; tw_i<600; tw_i++)); do
    [[ -e "$APT_TEST_DIR/$1" ]] && return 0
    command sleep 0.005
  done
  builtin printf 'wait fixture gate timed out: %s\n' "$1" >&2
  exit 96
}
tw_gone() {
  local tw_i
  for ((tw_i=0; tw_i<600; tw_i++)); do
    if ! builtin kill -0 "$1" 2>/dev/null; then return 0; fi
    command sleep 0.005
  done
  builtin printf 'wait fixture phase did not end\n' >&2
  exit 96
}
read() {
  if [[ -n $TW_REAL_EXIT ]]; then
    local tw_read_rc=0
    builtin read "$@" || tw_read_rc=$?
    if [[ $BASHPID != $$ && /proc/self/fd/0 -ef /proc/self/stat && -e "$APT_TEST_DIR/exit-requested" && ! -e "$APT_TEST_DIR/exit-grace-clock" ]]; then
      # Record the real first cleanup clock sample. stop_phase takes another
      # sample before TERM, which can be a centisecond later; its grace edge
      # is still based on this first sample. Do not alter either clock read.
      local tw_raw
      local -a tw_clock_fields
      builtin read -r tw_raw < /proc/self/stat
      builtin read -ra tw_clock_fields <<< "${tw_raw##*) }"
      builtin printf '%s\n' "$((tw_clock_fields[19] * 100 / clk_tck))" > "$APT_TEST_DIR/exit-grace-clock"
    fi
    return "$tw_read_rc"
  fi
  if [[ $BASHPID != $$ && /proc/self/fd/0 -ef /proc/self/stat ]]; then
    if [[ -e "$APT_TEST_DIR/wait-clock-poisoned" ]]; then
      builtin printf 'clock-after-verified-stop\t0\t0\n' >> "$APT_TEST_DIR/wait-ledger"
      return 1
    fi
    local tw_stamp
    builtin read -r tw_stamp < "$APT_TEST_DIR/wait-clock"
    read_controlled_clock "$tw_stamp" "$@"
  else
    builtin read "$@"
  fi
}
kill() {
  if [[ -n $TW_REAL_EXIT ]]; then
    if [[ $BASHPID == $$ && -n ${phase_pid-} ]]; then
      if [[ ( $1 == -TERM || $1 == -KILL ) && ${*: -1} == -$phase_pid ]]; then
        builtin printf '%s\t%s\t%s\n' "$1" "${now-0}" "$phase_pid" >> "$APT_TEST_DIR/exit-group-signals"
        if [[ $1 == -KILL ]]; then
          if builtin kill -0 "$phase_pid" 2>/dev/null; then
            builtin printf 'present\n' > "$APT_TEST_DIR/exit-phase-before-kill"
          else
            builtin printf 'gone\n' > "$APT_TEST_DIR/exit-phase-before-kill"
          fi
        fi
      elif [[ -n ${tick_pid-} && $1 == "$tick_pid" ]]; then
        builtin printf '%s\n' "$tick_pid" >> "$APT_TEST_DIR/exit-tick-cancelled"
      fi
    fi
    builtin kill "$@"
    return $?
  fi
  if [[ $BASHPID == $$ && ${phase_pid-} == ${tw_target-} ]]; then
    if [[ ( $1 == -TERM || $1 == -KILL ) && ${*: -1} == -$tw_target ]]; then
      builtin printf stop > "$APT_TEST_DIR/wait-stop-requested"
      if [[ $1 == -TERM && -n $TW_EVENT_FAULT ]]; then
        # These faults need a live phase at event return, then an ordinary
        # TERM shutdown. Observe that exit before jumping over virtual grace;
        # otherwise the clock adapter can turn it into an immediate KILL.
        builtin kill "$@" || :
        tw_gone "$tw_target"
        builtin printf '108.00\n' > "$APT_TEST_DIR/wait-clock"
        return 0
      fi
      if [[ $TW_FAST_CAP == yes ]]; then
        builtin printf '120.00\n' > "$APT_TEST_DIR/wait-clock"
      else
        builtin printf '108.00\n' > "$APT_TEST_DIR/wait-clock"
      fi
    fi
    if [[ $1 == ${tick_pid-} && -e "$APT_TEST_DIR/wait-publication-signal" ]]; then
      builtin printf 'exit-tick-signal\t%s\t0\n' "$1" >> "$APT_TEST_DIR/wait-ledger"
    fi
    # Hold just this cancellation signal so its real wait is interruptible
    # with a pending child. EXIT's subsequent signal remains real.
    if [[ $TW_BOUNDARY == cancel-tick && $1 == ${tick_pid-} && ! -e "$APT_TEST_DIR/wait-cancel-held" ]]; then
      builtin printf held > "$APT_TEST_DIR/wait-cancel-held"
      return 0
    fi
  fi
  builtin kill "$@"
}
find() {
  if [[ -n $TW_REAL_EXIT && $TW_REAL_EXIT != tick-signal && -n ${phase_pid-} && ! -e "$APT_TEST_DIR/exit-requested" ]]; then
    tw_gate exit-command-ready
    builtin kill -0 "$phase_pid" 2>/dev/null || exit 96
    builtin printf '%s\n' "$phase_pid" > "$APT_TEST_DIR/exit-requested"
    if [[ $TW_REAL_EXIT == kill-refusal ]]; then return 1; fi
    builtin kill -TERM "$$"
  fi
  if [[ $TW_ORDER == sampling && -e "$APT_TEST_DIR/wait-tick-selected" && ! -e "$APT_TEST_DIR/wait-sampled" ]]; then
    builtin printf release > "$APT_TEST_DIR/wait-phase-release"
    local tw_sample_pid
    builtin read -r tw_sample_pid < "$APT_TEST_DIR/wait-target"
    tw_gone "$tw_sample_pid"
    builtin printf sampled > "$APT_TEST_DIR/wait-sampled"
  fi
  command find "$@"
}
wait() {
  local tw_arg tw_dest= tw_event=0 tw_next=0 tw_rc=0 tw_selected=0 tw_stat
  local -a tw_pids=()
  for tw_arg in "$@"; do
    if ((tw_next)); then tw_dest=$tw_arg; tw_next=0; continue; fi
    case $tw_arg in
      -p) tw_next=1 ;;
      -n) tw_event=1 ;;
      -*) ;;
      *) tw_pids+=("$tw_arg") ;;
    esac
  done
  # Other Bash command wrappers have no helper-local phase_pid. Limit the
  # gates/faults to one real phase; subsequent mirrors still run normally.
  if [[ $BASHPID == $$ && -n ${phase_pid-} && ! -e "$APT_TEST_DIR/wait-target" ]]; then
    tw_target=$phase_pid
    builtin printf '%s\n' "$tw_target" > "$APT_TEST_DIR/wait-target"
  fi
  if [[ $BASHPID != $$ || -z ${tw_target-} || ${phase_pid-} != "$tw_target" ]]; then
    builtin wait "$@"
    return $?
  fi
  if ((tw_event)); then
    builtin printf 'event-enter\t%s\t0\n' "$tw_target" >> "$APT_TEST_DIR/wait-ledger"
    # A helper that ignores the injected refusal gets a real completion on
    # its next iteration, rather than a hang that would obscure the defect.
    if [[ -e "$APT_TEST_DIR/wait-event-fault" ]]; then
      builtin printf release > "$APT_TEST_DIR/wait-phase-release"
    fi
    if [[ $TW_ORDER == before-registration ]]; then
      tw_gate wait-phase-ready
      builtin printf release > "$APT_TEST_DIR/wait-phase-release"
      tw_gone "$tw_target"
      # Publish the already-completed job notification, leaving Bash's saved
      # PID status intact but no eligible phase event for wait -n to register.
      builtin jobs > "$APT_TEST_DIR/wait-completed-jobs"
      command sleep 0.005
      builtin printf ended > "$APT_TEST_DIR/wait-before-registration"
    fi
    builtin read -r tw_stat < /proc/self/stat
    builtin printf '%s\t%s\n' "$$" "${tw_stat%% *}" > "$APT_TEST_DIR/wait-event-ready"
  else
    for tw_arg in "${tw_pids[@]}"; do
      builtin printf 'pid-enter\t%s\t0\n' "$tw_arg" >> "$APT_TEST_DIR/wait-ledger"
      if [[ $TW_BOUNDARY == cancel-tick && $tw_arg != "$tw_target" && ! -e "$APT_TEST_DIR/wait-cancel-ready" ]]; then
        builtin read -r tw_stat < /proc/self/stat
        builtin printf '%s\t%s\n' "$$" "${tw_stat%% *}" > "$APT_TEST_DIR/wait-cancel-ready"
      fi
    done
  fi
  builtin wait "$@" || tw_rc=$?
  if ((tw_event)); then
    if [[ -n $tw_dest ]]; then tw_selected=${!tw_dest-0}; fi
    if [[ $tw_selected != 0 && -n $tw_selected ]]; then
      builtin printf 'consumed\t%s\t%s\n' "$tw_selected" "$tw_rc" >> "$APT_TEST_DIR/wait-ledger"
    fi
    if [[ -n $TW_EVENT_FAULT && ! -e "$APT_TEST_DIR/wait-event-fault" ]]; then
      # The real event consumed the gated tick. Corrupt only its returned
      # identity, keeping the still-running phase and all group effects real.
      [[ -n $tw_dest && $tw_selected != "$tw_target" && $tw_selected != 0 ]] || exit 96
      builtin kill -0 "$tw_target" 2>/dev/null || exit 96
      builtin printf 'phase-alive-at-injection\t%s\t0\n' "$tw_target" >> "$APT_TEST_DIR/wait-ledger"
      builtin printf injected > "$APT_TEST_DIR/wait-event-fault"
      if [[ $TW_EVENT_FAULT == unexpected ]]; then
        builtin printf -v "$tw_dest" '%s' "$$"
      else
        builtin unset -v "$tw_dest"
        tw_rc=127
      fi
      builtin printf 'injected-%s-event\t%s\t%s\n' "$TW_EVENT_FAULT" "$tw_target" "$tw_rc" >> "$APT_TEST_DIR/wait-ledger"
      return "$tw_rc"
    fi
    if [[ $tw_selected == "$tw_target" ]]; then
      if [[ $TW_MISSING == event ]]; then
        tw_rc=127
        builtin printf 'injected-event\t%s\t127\n' "$tw_target" >> "$APT_TEST_DIR/wait-ledger"
      fi
      if [[ $TW_BOUNDARY == event-publication ]]; then builtin kill -"$TW_SIGNAL" "$$"; fi
    elif [[ $tw_selected != 0 && -n $tw_selected ]]; then
      builtin printf selected > "$APT_TEST_DIR/wait-tick-selected"
      case $TW_ORDER in
        tick-first|before-registration)
          builtin printf release > "$APT_TEST_DIR/wait-phase-release"
          tw_gone "$tw_target" ;;
        stop)
          if [[ $TW_FAST_CAP == yes ]]; then
            builtin printf '120.00\n' > "$APT_TEST_DIR/wait-clock"
          else
            builtin printf '102.00\n' > "$APT_TEST_DIR/wait-clock"
          fi ;;
      esac
    fi
  else
    for tw_arg in "${tw_pids[@]}"; do
      builtin printf 'consumed\t%s\t%s\n' "$tw_arg" "$tw_rc" >> "$APT_TEST_DIR/wait-ledger"
      if [[ $tw_arg == "$tw_target" ]]; then
        if [[ $TW_DIAGNOSTIC == yes ]]; then builtin printf 'injected supervising wait diagnostic\n' >&2; fi
        if [[ $TW_MISSING == pid || ( $TW_MISSING == stop && -e "$APT_TEST_DIR/wait-stop-requested" ) ]]; then
          tw_rc=127
          builtin printf 'injected-%s\t%s\t127\n' "$TW_MISSING" "$tw_target" >> "$APT_TEST_DIR/wait-ledger"
          if [[ $TW_POISON_AFTER_STOP == yes && -e "$APT_TEST_DIR/wait-stop-requested" ]]; then
            builtin printf poisoned > "$APT_TEST_DIR/wait-clock-poisoned"
          fi
        fi
        if [[ $TW_BOUNDARY == pid-publication && ! -e "$APT_TEST_DIR/wait-publication-signal" ]]; then
          builtin printf sent > "$APT_TEST_DIR/wait-publication-signal"
          builtin kill -"$TW_SIGNAL" "$$"
        fi
      elif [[ $TW_BOUNDARY == tick-publication && ! -e "$APT_TEST_DIR/wait-publication-signal" ]]; then
        builtin printf sent > "$APT_TEST_DIR/wait-publication-signal"
        builtin kill -"$TW_SIGNAL" "$$"
      fi
    done
  fi
  return "$tw_rc"
}
# Bash 5.1 has not assigned the script to $0 while sourcing BASH_ENV.
# Keep registration limited to the helper, using this shell's actual argv.
tw_wait_helper_invocation() {
  local -a tw_wait_argv=()
  builtin mapfile -d '' -t tw_wait_argv 2>/dev/null < /proc/self/cmdline || return 1
  local tw_wait_script=${tw_wait_argv[1]-}
  [[ ${tw_wait_script##*/} == ubuntu-apt-install.sh ]]
}
if tw_wait_helper_invocation; then tw_register; fi
builtin unset -f tw_wait_helper_invocation
if [[ -n $TW_REAL_EXIT ]]; then
  # A wait function's redirection can remain active through EXIT. These real
  # disposal cases must use the helper's unwrapped builtin, so that cannot
  # hide job notifications from cleanup. No clock or signal is accelerated.
  builtin unset -f wait
  sleep() {
    if [[ $BASHPID != $$ && $1 == 1 && -n ${phase_pid-} ]]; then
      tw_register
      local tw_stat
      builtin read -r tw_stat < /proc/self/stat
      builtin printf '{"pid":%s,"hostPid":%s,"helperPid":%s,"phasePid":%s}\n' \
        "$BASHPID" "${tw_stat%% *}" "$$" "$phase_pid" > "$APT_TEST_DIR/exit-tick-ready"
      if [[ $TW_REAL_EXIT == tick-signal ]]; then exec "$TW_REAL_SLEEP" 30; fi
      exec "$TW_REAL_SLEEP" "$@"
    fi
    command "$TW_REAL_SLEEP" "$@"
  }
fi
