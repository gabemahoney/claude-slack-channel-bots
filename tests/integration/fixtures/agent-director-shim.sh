#!/bin/bash -p
# CSCB_CI_AGENT_DIRECTOR_SHIM_MARKER
#
# agent-director-shim.sh — the logging agent-director wrapper of the fmk
# scenarios (b.jg5 SRJ-1306). Runs only in a cscb-ci image, where
# tests/integration/lib/scenario.sh installs it; never run it on a dev box.
#
# `install_ad_shim` (scenario.sh) puts this file at the path a scenario
# HOME's agent-director client resolves first, the standard path
# $HOME/.config/agent-director/bin/agent-director, as a regular file (the client
# follows symlinks, so a symlink there would bypass the shim): it copies the
# installed binary's bytes (following a validated version-store link) beside it, as
# $HOME/.config/agent-director/bin/agent-director.real, then renames the shim over
# the standard path, replacing the entry itself. The versioned target,
# current link and layout metadata stay intact. The
# line above is the shim's marker; scenario.sh's `check_ad_shim` checks for
# it after every install, re-shim, swap and restore.
#
# The same file fronts agent-director-admin, the operator tool that holds
# `kill-finished` and `delete` (agent-director 0.11.0 on):
# `install_ad_admin_shim` puts it at $HOME/.config/agent-director/admin/agent-director-admin
# with the binary beside it as agent-director-admin.real, and
# `check_ad_admin_shim` checks it. Run by that name, the shim execs
# agent-director-admin.real and logs to the one log below.
#
# For each invocation the shim appends one `call` line to its log, then
# replaces itself with the real binary beside it (`exec`): the same process
# (PID), argv (argv[0] included), standard input, output and error, and exit
# status. The shim waits for the real child when recording Test 78's
# send-keys exit status or capturing the forced-resume driver's first reply.
# When it cannot append the call it runs nothing, prints one line to
# standard error and exits 70, so no invocation goes unlogged.
#
# It reads no environment variable, since the client's version probe runs it
# with cwd / and a scrubbed environment: it finds the real binary and its log
# from its own path ($0) alone, calls external tools by absolute path,
# and runs under `bash -p`, so bash itself skips BASH_ENV, ENV and exported
# functions. Eligible exec-path calls also fork an asynchronous isolated
# Python exit observer; the caller never waits for its startup or completion.
#
# THE LOG
# -------
# <dir>/agent-director-shim.log, where <dir> is the directory holding the
# shim and the real binary ($HOME/.config/agent-director/bin under the scenario
# HOME); run as agent-director-admin, the shim writes to that same file, in
# the bin directory beside its own admin directory, so one log holds every
# invocation of either binary. Hook commands name .real on older releases
# and versions/<id>/agent-director on 0.19.0 and later. Hooks bypass this shim;
# stub-claude.sh maps the versioned hook path back to this bin log for its
# stop lines, and otherwise uses the hook command's directory. Installs, re-shims, swaps
# and scenario 8's hide and restore move only the shim and the binary: the
# log stays where it is and keeps every line.
#
# LINE FORMAT (the one format of every line of the log)
# -----------
#   <kind> TAB <time> TAB <pid> TAB <ppid> TAB <parent> TAB <words>
#
#   kind    `call`: one agent-director invocation; written only by this shim.
#           `fault`: a counted synthetic fault consumed by this shim.
#           `stop`: stub-claude.sh's line saying it stopped re-firing
#           SessionStart, and why; written only by stub-claude.sh.
#           A reader that counts or checks invocations takes only the lines
#           whose first field is exactly `call`, so a `stop` line is never
#           read as an invocation.
#   time    the writer's clock when it wrote the line: seconds since the
#           epoch with six decimals (bash's EPOCHREALTIME, `.` as the point).
#   pid     the writer's PID. On the normal exec path it is also the
#           agent-director process itself, since the exec keeps the PID.
#   ppid    the writer's parent PID. For `call` it is the process that ran
#           agent-director: the bot server, a CLI command, a driver, the
#           scenario's own shell ($$ of the script) for a harness call, or a
#           process run as a hook.
#   parent  the parent's command line: the elements of /proc/<ppid>/cmdline,
#           each `printf %q`-quoted, joined by single spaces; a lone `?` when
#           it could not be read (the parent had already exited, say).
#   words   `printf %q`-quoted words joined by single spaces. For `call`:
#           argv[1] onwards, the field empty when agent-director ran with no
#           argument. For `fault`: verb, matcher, action, remaining count
#           before consumption, and an optional instance:message-id target.
#           For `stop`: `stub-claude`, then the reason's words.
#
# `printf %q` never writes a TAB or a newline (it spells them $'\t' and
# $'\n'), so no field holds a TAB and every line is one record. A field of
# quoted words gives back each word exactly, spaces kept, through bash:
# `eval "words=(${field})"`.
#
# Every writer appends its line while it holds an exclusive lock on the log
# (`/usr/bin/flock -x` on the open log file), so lines that concurrent
# processes write never interleave.
# Readers ignore an unterminated last line, which may still be being written.
#
# CALL ENDS (separate file; never a new main-log line kind)
# ---------
# <log>.ends holds optional asynchronous process-exit upper bounds:
#   end-v1 TAB <end-upper> TAB <call-end-byte-offset> TAB <pid> TAB <ppid> TAB <call-start>
# The offset is the byte immediately after the original call's newline in
# the append-only main log; pid, ppid and call-start must match that call.
# Times are epoch seconds with six decimals. end-upper is sampled AFTER
# kernel-confirmed death and rounded upward to microseconds, never backdated.
# Observers cover every verb on the final exec path, including input and
# reconnect calls; early synthetic returns can lack ends. Missing,
# partial, unusable or late ends retain candidates. A killed AD process can
# have a true end; a killed observer can leave none. ad_mark_caller and the
# passive reconnect barrier read these bounds; test-23 projects them into its
# failure evidence. Comparisons assume a continuous shared CLOCK_REALTIME.
# Each observer adds one temporary child, execs /usr/bin/python3 -I -S,
# blocks on a pidfd without periodic polling, and appends under the sidecar's
# own exclusive lock. It opens the sidecar before waiting, closes inherited
# caller descriptors, and never reopens/recreates the pathname after waiting.

# The reconnect barrier tracks every call. Eligibility must therefore not
# depend on its verb or argv spelling. This does not promise an end record:
# offset/observer failures and early synthetic returns remain unknown.
call_needs_end() {
    return 0
}

# Lost-response calls keep a separate, bounded metadata record, never native
# output. This is completion evidence, distinct from early fault consumption.
# Bind it to the original call's offset/PID/PPID/start, not a reused PID alone.
record_lost_reply() {
    /usr/bin/python3 -I -S -c '
import fcntl, json, os, selectors, signal, subprocess, sys, time
path, output, offset, pid, ppid, started, mode, *command = sys.argv[1:]
# No inherited duplicate of a caller pipe may outlive the shim. stdout and
# stderr were redirected before this interpreter started; close all extra FDs.
for fd in os.listdir("/proc/self/fd"):
    if int(fd) > 2:
        try:
            os.close(int(fd))
        except OSError:
            pass
classes = {"held", "queued", "delivered_confirmed", "sent_unconfirmed", "not_started"}
reasons = {"exact_receipt", "exact_intake", "wait_turn_raced", "handed_over_not_proven", "confirmation_off", "launch_ended", "transport_uncertain", "admission_unknown", "awaiting_proof", "delivered", "confirmed",
           "turn_running", "dialog", "compaction", "earlier_message", "handover_in_progress", "agent_starting", "route_unavailable", "readiness_unknown", "input_unresolved", "record_deleted", "conversation_replaced", "delivery_switched"}
def record_result(rc):
    if not offset.isdecimal() or int(offset) <= 0:
        return
    result = {}
    try:
        with open(output, "rb") as f:
            raw = f.read(65537)
        if len(raw) <= 65536:
            value = json.loads(raw)
            if isinstance(value, dict):
                result = value
    except (OSError, ValueError):
        pass
    record = dict(version=1, at=time.time_ns() // 1000000, call_offset=int(offset), pid=pid, ppid=ppid,
                  started_ms=float(started) * 1000, exit_code=rc,
                  final=result.get("final") if type(result.get("final")) is bool else None,
                  result_class=result.get("class") if isinstance(result.get("class"), str) and result.get("class") in classes else "unavailable",
                  reason=result.get("reason") if isinstance(result.get("reason"), str) and result.get("reason") in reasons else "unavailable")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    with os.fdopen(fd, "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.write(json.dumps(record, separators=(",", ":")) + "\n")
if mode != "--capture":
    record_result(int(mode))
    sys.exit(0)

class Cancelled(BaseException):
    pass
def cancel(*_):
    raise Cancelled()
for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
    signal.signal(sig, cancel)
child = None
reaped = False
try:
    if os.getppid() != int(pid):
        raise Cancelled()
    parent_fd = os.pidfd_open(int(pid))
    with selectors.DefaultSelector() as events:
        events.register(parent_fd, selectors.EVENT_READ, "parent")
        if events.select(0):
            raise Cancelled()
        os.umask(0o077)
        with open(output, "xb") as prefix:
            child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                     close_fds=True, start_new_session=True)
            child_fd = os.pidfd_open(child.pid)
            events.register(child_fd, selectors.EVENT_READ, "child")
            events.register(child.stdout, selectors.EVENT_READ, "stdout")
            remaining, eof, ended = 65537, False, False
            deadline, terminating = time.monotonic() + 180, False
            while not (eof and ended):
                now = time.monotonic()
                if now >= deadline:
                    try:
                        os.killpg(child.pid, signal.SIGKILL if terminating else signal.SIGTERM)
                    except ProcessLookupError:
                        pass
                    terminating, deadline = True, now + 5
                ready = events.select(max(0, deadline - time.monotonic()))
                if any(key.data == "parent" for key, _ in ready):
                    raise Cancelled()
                for key, _ in ready:
                    if key.data == "child":
                        ended = True
                        events.unregister(child_fd)
                    elif key.data == "stdout":
                        data = os.read(child.stdout.fileno(), 65536)
                        if not data:
                            eof = True
                            events.unregister(child.stdout)
                        else:
                            # Drain through EOF even after the private prefix is full.
                            if remaining:
                                saved = data[:remaining]
                                prefix.write(saved)
                                remaining -= len(saved)
                                if remaining == 0:
                                    prefix.flush()
            if events.select(0) or os.getppid() != int(pid):
                raise Cancelled()
        rc = child.wait()
        reaped = True
        record_result(rc if rc >= 0 else 128 - rc)
except Cancelled:
    pass
finally:
    if child is not None and not reaped:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait(timeout=5)
    try:
        os.unlink(output)
    except FileNotFoundError:
        pass
' "${log}.results" "$1" "${call_offset}" "$$" "${PPID}" "${call_start}" "$2" "${@:3}" > /dev/null 2>&1 &
    # Waiting on a background child lets Bash apply a pending termination trap.
    local monitor_pid=$!
    wait "${monitor_pid}"
}

# Fork only: no registration acknowledgement, interpreter startup or death
# wait in the calling shell. All observer failures leave completion unknown.
observe_call_end() {
    local target="$$" caller="${PPID}"
    (
        umask 077
        exec 3>> "${log}.ends" || exit 0
        # The caller's pipes and locks must not survive into the interpreter.
        # FD 3 is this child's newly opened sidecar, not an inherited caller FD.
        for descriptor in /proc/self/fd/*; do
            descriptor="${descriptor##*/}"
            [[ "${descriptor}" =~ ^[0-9]+$ ]] || continue
            (( descriptor <= 3 )) || exec {descriptor}>&-
        done
        exec /usr/bin/python3 -I -S -c '
import fcntl, os, select, sys, time
try:
    target, parent, offset, started = sys.argv[1:]
    dead = False
    try:
        pidfd = os.pidfd_open(int(target), 0)
    except ProcessLookupError:
        dead = True
    else:
        poller = select.poll()
        poller.register(pidfd, select.POLLIN)
        dead = any(events & (select.POLLIN | select.POLLHUP) for _, events in poller.poll())
        os.close(pidfd)
    if dead:
        upper = time.time_ns() // 1000 + 1
        stamp = f"{upper // 1000000}.{upper % 1000000:06d}"
        record = "\t".join(("end-v1", stamp, offset, target, parent, started)) + "\n"
        fcntl.flock(3, fcntl.LOCK_EX)
        os.write(3, record.encode("ascii"))
except (OSError, ValueError, AttributeError):
    pass
' "${target}" "${caller}" "${call_offset}" "${call_start}"
    ) < /dev/null > /dev/null 2>&1 &
}

# CALL ERRORS (separate opt-in file; never a new main-log line kind)
# -----------
# Only when <log>.errors already exists as a regular file (scenario.sh never
# creates it; a scenario that needs native error names does) and only for
# `get` calls. The real binary keeps this PID, argv, stdin, stdout and exit
# status. Its standard error passes, byte for byte, through one forwarding
# child, which after end of input appends under the file's exclusive lock:
#   err-v1 TAB <err_name, or -> TAB <answered> TAB <pid> TAB <ppid> TAB <call-start>
# The name is the err_name of AD's own stderr error envelope; `-` means
# standard error held no envelope. <answered> (epoch seconds, 6 decimals) is
# when the child saw that end of input, after AD closed its standard error:
# AD's caller gets the answer only after the record is written, since the
# child holds the caller's standard error until then. No description or other
# byte is kept. A missing record means unknown. If the forwarding child dies early, AD's
# later stderr writes fail, so only opt-in scenarios pay that risk.
observe_call_error() {
    local target="$$" caller="${PPID}" forward
    exec {forward}>&2 || return 1
    if ! exec 2> >(
        for descriptor in /proc/self/fd/*; do
            descriptor="${descriptor##*/}"
            [[ "${descriptor}" =~ ^[0-9]+$ ]] || continue
            (( descriptor <= 2 || descriptor == forward )) || exec {descriptor}>&-
        done
        exec /usr/bin/python3 -I -S -c '
import fcntl, os, re, sys, time
try:
    path, target, parent, started = sys.argv[1:]
    seen = bytearray()
    while True:
        chunk = os.read(0, 65536)
        if not chunk:
            break
        view = memoryview(chunk)
        while view:
            view = view[os.write(1, view):]
        if len(seen) < 65536:
            seen += chunk[:65536 - len(seen)]
    ended = time.time_ns() // 1000
    answered = "%d.%06d" % divmod(ended, 1000000)
    found = re.search(rb"\"err_name\"\s*:\s*\"(Err[A-Za-z][A-Za-z0-9]{0,63})\"", bytes(seen))
    name = found.group(1).decode("ascii") if found else "-"
    record = "\t".join(("err-v1", name, answered, target, parent, started)) + "\n"
    errors = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW)
    fcntl.flock(errors, fcntl.LOCK_EX)
    os.write(errors, record.encode("ascii"))
except (OSError, ValueError):
    pass
' "${log}.errors" "${target}" "${caller}" "${call_start}" >&"${forward}" 2> /dev/null {forward}>&-
    ); then
        exec {forward}>&-
        return 1
    fi
    exec {forward}>&-
}

self="$0"
[[ "${self}" == /* ]] || self="$(pwd -P)/${self}"
dir="${self%/*}"
if [[ "${self##*/}" == agent-director-admin ]]; then
    real="${dir}/agent-director-admin.real"
    log="${dir%/*}/bin/agent-director-shim.log"
else
    real="${dir}/agent-director.real"
    log="${dir}/agent-director-shim.log"
fi

words=""
if (( $# > 0 )); then
    printf -v words '%q ' "$@"
    words="${words% }"
fi

parent='?'
parent_argv=()
if mapfile -d '' -t parent_argv 2> /dev/null < "/proc/${PPID}/cmdline" \
    && (( ${#parent_argv[@]} > 0 )); then
    printf -v parent '%q ' "${parent_argv[@]}"
    parent="${parent% }"
fi

call_start="${EPOCHREALTIME/,/.}"
call_offset=''
printf -v line 'call\t%s\t%s\t%s\t%s\t%s' \
    "${call_start}" "$$" "${PPID}" "${parent}" "${words}"

if ! {
    /usr/bin/flock -x 9 && printf '%s\n' "${line}" >&9 && {
        # The append descriptor's kernel position, while its lock is held.
        # Losing optional completion metadata must not change a logged call.
        { while read -r fd_label fd_value _; do
            if [[ "${fd_label}" == pos: && "${fd_value}" =~ ^[1-9][0-9]{0,17}$ ]]; then
                call_offset="${fd_value}"
            fi
        done < "/proc/$$/fdinfo/9"; } 2> /dev/null || true
    }
} 9>> "${log}"; then
    printf 'agent-director-shim: could not append to %s; agent-director was not run\n' "${log}" >&2
    exit 70
fi

# b.omv SR-14.1: adjacent counted faults, with a stable lock inode while
# the data file is replaced atomically. No fault configuration comes from
# the environment, including the client's scrubbed version-probe calls.
faults="${log%.log}.faults"
action=''
argv=("$@")
verb_index=0
# The pinned client prefixes verbs with --store-path and its value. Keep
# those global arguments in the real invocation and in the call log.
while (( verb_index < ${#argv[@]} )); do
    case "${argv[verb_index]}" in
        --store-path|--home|--tmux-command|--create-if-missing) verb_index=$((verb_index + 2)) ;;
        --store-path=*|--home=*|--tmux-command=*|--create-if-missing=*) verb_index=$((verb_index + 1)) ;;
        *) break ;;
    esac
done
call_verb="${argv[verb_index]:-}"
# The main log and .ends still describe attempts. Test 78 creates this
# private sidecar before startup. Join by call start, PID and PPID even
# when calls finish out of order. Never copy text or AD output here.
record_send_exit() {
    local status=$?
    { /usr/bin/flock -x 9 && printf 'send-v1\t%s\t%s\t%s\t%s\n' \
        "${call_start}" "$$" "${PPID}" "${status}" >&9; } 9>> "${log}.send-exits" || :
}
track_send=0
if [[ "${call_verb}" == send-keys && -f "${log}.send-exits" && ! -L "${log}.send-exits" ]]; then
    track_send=1
    trap record_send_exit EXIT
fi
# Explicit synthetic custody boundary, selected only by an adjacent control
# file in a scenario HOME. No native Claude transport or TUI is simulated.
if [[ -f "${dir}/agent-director-busy-send.json" ]]; then
    exec 7> "${dir}/agent-director-busy-send.json.lock" || exit 70
    /usr/bin/flock -x 7 || exit 70
    "${dir}/agent-director-busy-bun" "${dir}/agent-director-busy-send.ts" "${dir}" "${real}" "${verb_index}" "$@"
    busy_rc=$?
    /usr/bin/flock -u 7
    exec 7>&-
    (( busy_rc == 75 )) || exit "${busy_rc}"
fi
# Launch-response loss consumes a rule only after a successful real launch.
# Keep its lock through that call so a collision cannot steal the fault
# intended for the following reuse/resume, or race a concurrent invocation.
consume_fault() {
    rules[i]="${verb} ${match} ${candidate} $((10#${count} - 1))${target:+ ${target}}"
    printf '%s\n' "${rules[@]}" > "${faults}.$$" || exit 70
    /usr/bin/mv -f "${faults}.$$" "${faults}" || exit 70
    printf -v fault_words '%q %q %q %q' "${verb}" "${match}" "${candidate}" "${count}"
    if [[ -n "${target}" ]]; then fault_words+=" ${target}"; fi
    printf -v fault_line 'fault\t%s\t%s\t%s\t%s\t%s' "${EPOCHREALTIME/,/.}" "$$" "${PPID}" "${parent}" "${fault_words}"
    { /usr/bin/flock -x 9 && printf '%s\n' "${fault_line}" >&9; } 9>> "${log}" || exit 70
}
if [[ -f "${faults}" ]]; then
    exec 8> "${faults}.lock" || exit 70
    /usr/bin/flock -x 8 || exit 70
    rules=()
    mapfile -t rules < "${faults}" || exit 70
    # Optional instance:message_id scope binds an Enter to the preceding
    # outbound text for that instance. This reads our arguments, never a TUI.
    # Keep the header under the fault lock, including swallowed text attempts.
    instance=''; text_header=''; has_text=0; previous=''
    for arg in "$@"; do
        case "${previous}" in
            --instance-id) instance="${arg}" ;;
            --text) text_header="${arg%%>*}"; has_text=1 ;;
        esac
        previous="${arg}"
    done
    header_file=''
    if [[ "${call_verb}" == send-keys && "${instance}" =~ ^[a-zA-Z0-9_-]+$ ]]; then
        header_file="${faults}.header.${instance}"
        if (( has_text )); then printf '%s' "${text_header}" > "${header_file}" || exit 70; fi
    fi
    for i in "${!rules[@]}"; do
        [[ -z "${rules[i]}" || "${rules[i]}" == \#* ]] && continue
        read -r verb match candidate count target extra <<< "${rules[i]}"
        if [[ -n "${extra}" || ! "${count}" =~ ^[0-9]+$ || ${#count} -gt 6 ]]; then
            printf 'agent-director-shim: invalid fault rule\n' >&2
            exit 70
        fi
        if [[ -n "${target}" ]]; then
            [[ "${verb}" == send-keys && "${target}" =~ ^[a-zA-Z0-9_-]+:[0-9]+\.[0-9]{6}$ ]] || exit 70
        fi
        case "${candidate}" in
            swallow|unknown-typed|unknown-untyped|launch-reply-timeout|typed-draft-barrier|typed-pause-barrier) ;;
            resume-refuse-adapter|resume-refuse-cleanup)
                [[ "${verb}" == resume && "${match}" =~ ^instance=cscb_[a-z0-9_]{1,59}$ ]] || exit 70 ;;
            delay=*) [[ "${candidate#delay=}" =~ ^[0-9]{1,6}$ ]] || exit 70 ;;
            cant-send=held_count|cant-send=held_bytes) ;;
            *) exit 70 ;;
        esac
        if [[ "${candidate}" == launch-reply-timeout ]]; then
            [[ "${verb}" == spawn || "${verb}" == resume ]] && [[ "${match}" == instance=?* ]] || exit 70
        fi
        [[ "${verb}" == "${call_verb}" && "${count}" -gt 0 ]] || continue
        matches=0
        case "${match}" in
            '*') matches=1 ;;
            no_enter) for arg in "$@"; do [[ "${arg}" == --no-enter ]] && matches=1; done ;;
            key=*) previous=''; for arg in "$@"; do
                [[ "${previous}" == --key && "${arg}" == "${match#key=}" ]] && matches=1
                previous="${arg}"
            done ;;
            send_mode=*) previous=''; for arg in "$@"; do
                if [[ "${previous}" == --send-mode && "${arg}" == "${match#send_mode=}" \
                    || "${arg}" == "--send-mode=${match#send_mode=}" ]]; then matches=1; fi
                previous="${arg}"
            done ;;
            instance=*) previous=''; for arg in "$@"; do
                if [[ "${previous}" == --instance-id && "${arg}" == "${match#instance=}" \
                    || "${arg}" == "--instance-id=${match#instance=}" ]]; then matches=1; fi
                previous="${arg}"
            done ;;
            *) printf 'agent-director-shim: invalid fault matcher\n' >&2; exit 70 ;;
        esac
        (( matches )) || continue
        if [[ "${candidate}" == resume-refuse-* ]]; then
            # Never synthesize a refusal for an ambiguous invocation.
            ids=0 previous='' selected=''
            for arg in "${argv[@]:verb_index+1}"; do
                [[ "${previous}" != --instance-id ]] || selected="${arg}"
                case "${arg}" in
                    --instance-id) ids=$((ids + 1)) ;;
                    --instance-id=*) ids=$((ids + 1)); selected="${arg#*=}" ;;
                esac
                previous="${arg}"
            done
            [[ "${ids}" == 1 && "${selected}" == "${match#instance=}" ]] || exit 70
        fi
        if [[ -n "${target}" ]]; then
            [[ "${instance}" == "${target%%:*}" && -f "${header_file}" ]] || continue
            header="$(/usr/bin/cat "${header_file}")" || exit 70
            [[ "${header}" == '<channel '* && "${header}" == *" message_id=\"${target#*:}\""* ]] || continue
        fi
        action="${candidate}"
        [[ "${action}" == launch-reply-timeout ]] || consume_fault
        break
    done
    if [[ "${action}" != launch-reply-timeout ]]; then
        /usr/bin/flock -u 8
        exec 8>&-
    fi
fi
case "${action}" in
    launch-reply-timeout)
        reply="${faults}.reply.$$"
        rc=0
        "${real}" "$@" 8>&- > "${reply}.out" 2> "${reply}.err" || rc=$?
        if (( rc == 0 )); then consume_fault; fi
        /usr/bin/flock -u 8
        exec 8>&-
        if (( rc == 0 )); then
            # LaunchTimeoutError's envelope (internal/spawn/launch_errors.go),
            # distinct from the send-keys uncertainty used by unknown-typed.
            printf '{"err_name":"ErrTmuxUnresponsive","err_description":"tmux: unresponsive: %s of instance launch-reply-timeout: tmux session creation failed: no answer within 5 s; the session may have been created; the row stays pending; do not retry until get shows the row ended or missing"}\n' "${call_verb}" >&2 || exit 70
            rc=1
        else
            /usr/bin/cat "${reply}.out" || exit 70
            /usr/bin/cat "${reply}.err" >&2 || exit 70
        fi
        /usr/bin/rm -f "${reply}.out" "${reply}.err" || exit 70
        exit "${rc}" ;;
    resume-refuse-adapter|resume-refuse-cleanup)
        # Test 23: refuse before exec. Only the fixed cause should survive
        # decoding. Both private sentinels are URL-shaped for failure masking.
        cause=launch_adapter_unavailable
        [[ "${action}" != resume-refuse-cleanup ]] || cause=goal_helper_cleanup_unverified
        printf '{"err_name":"ErrInternal","err_description":"https://t23-refusal-description.invalid/","err_details":{"cause":"%s","private":"https://t23-refusal-detail.invalid/"}}\n' "${cause}" >&2
        exit 1 ;;
    typed-draft-barrier)
        # Test 76: finish the REAL transport, then hold its successful reply.
        # The harness drives registered worker hooks before releasing this
        # boundary. No queue/row edit or 500 ms text-to-Enter race is involved.
        [[ "${call_verb}" == send-keys && "${match}" == no_enter && -n "${target}" ]] || exit 70
        boundary="${faults}.draft.${instance}"
        [[ ! -e "${boundary}.ready" && ! -L "${boundary}.release" ]] || exit 70
        "${real}" "$@" > "${boundary}.out" 2> "${boundary}.err" || exit "$?"
        printf '%s\n' "${EPOCHREALTIME}" > "${boundary}.ready" || exit 70
        boundary_end=$(( SECONDS + 30 ))
        until [[ -f "${boundary}.release" && ! -L "${boundary}.release" ]]; do
            (( SECONDS < boundary_end )) || exit 70
            /usr/bin/sleep 0.02
        done
        /usr/bin/cat "${boundary}.out" || exit 70
        /usr/bin/cat "${boundary}.err" >&2 || exit 70
        exit 0 ;;
    typed-pause-barrier)
        # Test 76: hold BEFORE the real CLI pause. Only the named instance
        # matches; release changes neither AD's answer nor its stored state.
        [[ "${call_verb}" == pause && "${match}" =~ ^instance=[a-zA-Z0-9_-]+$ ]] || exit 70
        boundary="${faults}.pause.${match#instance=}"
        [[ ! -e "${boundary}.ready" && ! -L "${boundary}.release" ]] || exit 70
        printf '%s\n' "${EPOCHREALTIME}" > "${boundary}.ready" || exit 70
        boundary_end=$(( SECONDS + 30 ))
        until [[ -f "${boundary}.release" && ! -L "${boundary}.release" ]]; do
            (( SECONDS < boundary_end )) || exit 70
            /usr/bin/sleep 0.02
        done
        exec -a "$0" "${real}" "$@" ;;
    swallow) printf '{}\n'; exit 0 ;;
    cant-send=*)
        printf '{"err_name":"ErrCantSend","err_description":"counted capacity refusal","err_details":{"class":"cant_send","reason":"%s","resend_safe":true,"retry_with":"new_send","limit":{"actual":2,"allowed":1}}}\n' "${action#cant-send=}" >&2
        exit 1 ;;
    delay=*) ms="${action#delay=}"; printf -v seconds '%d.%03d' "$((10#${ms}/1000))" "$((10#${ms}%1000))"; /usr/bin/sleep "${seconds}" ;;
    unknown-typed)
        # Every helper redirects both caller streams and closes extra FDs.
        # The supervisor drains stdout, bounds its private prefix, and watches
        # this shim through a pidfd, including when SIGKILL bypasses our traps.
        reply="${faults}.reply.$$"
        trap 'exit 129' HUP
        trap 'exit 130' INT
        trap 'exit 143' TERM
        record_lost_reply "${reply}.out" --capture "${real}" "$@" || true
        trap - HUP INT TERM ;;
esac
if [[ "${action}" == unknown-typed || "${action}" == unknown-untyped ]]; then
    /usr/bin/cat "${log%/*}/agent-director-unresponsive.json" >&2 || exit 70
    exit 1
fi
if call_needs_end "$@" && [[ "${call_offset}" =~ ^[1-9][0-9]{0,17}$ ]]; then
    observe_call_end 2> /dev/null || true
fi
if [[ "${call_verb}" == get && -f "${log}.errors" && ! -L "${log}.errors" ]]; then
    observe_call_error || true
fi
if (( track_send )); then
    ( exec -a "$0" "${real}" "$@" )
    exit "$?"
fi
# The forced-resume driver alone creates this private directory. Claim its
# first resume only. AD can start long-lived descendants, so give it regular
# files and replay them at exit. No descendant can delay the client's EOF.
capture="${log}.forced-resume"
if [[ "${call_verb}" == resume && -d "${capture}" && ! -L "${capture}" ]] \
    && /usr/bin/mkdir -m 700 "${capture}/reply" 2>/dev/null; then
    reply="${capture}/reply"
    # Restrict the capture files without changing AD's own creation mask.
    ( umask 077; : > "${reply}/stdout" && : > "${reply}/stderr" ) || exit 70
    ( exec -a "$0" "${real}" "$@" ) > "${reply}/stdout" 2> "${reply}/stderr"
    rc=$?
    /usr/bin/cat "${reply}/stdout" || exit 70
    /usr/bin/cat "${reply}/stderr" >&2 || exit 70
    exit "${rc}"
fi
exec -a "$0" "${real}" "$@"
