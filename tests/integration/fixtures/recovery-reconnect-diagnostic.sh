#!/usr/bin/env bash
# Standalone identity-only capture; the caller supplies the 4 s deadline.
# No harness sourcing or native agents; scratch arguments support host controls.
exec python3 - "$@" <<'PYTHON'
"""Best-effort test-29/66 capture. The caller bounds the whole process to 4 s.

Identity-only proc reads; no agent state inference, AD calls/store, terminal,
arguments, environment or descriptor targets. Safe to run alone in scratch.
"""
import json
import os
import re
import stat
import subprocess
import sys
from pathlib import Path

MAX_BYTES = 2 * 1024 * 1024
STATUS_FIELDS = {"State", "PPid", "SigQ", "SigPnd", "ShdPnd", "SigBlk", "SigIgn", "SigCgt"}
# Same deliberately wide token/URL scrubbing as src/slack-log-redaction.ts.
URL = re.compile(r'''(?:https?|wss?)://[^\s"'`<>]*[^\s"'`<>.,;:!?)\]}]''', re.I)
TOKEN = re.compile(r'''(?:xox[a-z]|xapp)-[^\s"'`<>]*''')


def redact(data):
    text = data.decode("utf-8", errors="replace") if isinstance(data, bytes) else data
    return TOKEN.sub("<redacted-token>", URL.sub("<redacted-url>", text))


def read_file(path, limit, tail=False):
    """No symlinks/FIFOs/devices for logs; never block on a replaced log."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                return b"[unavailable: not a regular file]\n"
            offset = max(0, info.st_size - limit) if tail else 0
            if offset:
                os.lseek(fd, offset, os.SEEK_SET)
            data = os.read(fd, limit)
            if offset:
                # Discard a partial first line so a cut cannot retain a secret
                # suffix whose token/URL prefix was before the read window.
                data = b"[truncated from head; partial first line discarded]\n" + data.partition(b"\n")[2]
            elif not tail and info.st_size > limit:
                data += b"\n[truncated from tail]\n"
            return data
        finally:
            os.close(fd)
    except OSError:
        return b"[absent or unreadable]\n"


class Capture:
    def __init__(self, fd):
        self.fd = fd
        self.left = MAX_BYTES

    def write(self, text):
        data = redact(text).encode("utf-8")
        marker = b"\n[capture size cap reached]\n"
        if len(data) > self.left:
            data = data[:max(0, self.left - len(marker))] + marker[:self.left]
        data = data[:self.left]
        while data:
            n = os.write(self.fd, data)
            self.left -= n
            data = data[n:]

    def section(self, name, data):
        self.write("\n--- " + name + " ---\n")
        self.write(data)
        self.write("\n")


def process_identity(path):
    try:
        fields = (path / "stat").read_text(errors="replace").rsplit(") ", 1)[1].split()
        # Keep start time internally to reject PID reuse between scan and dump.
        return fields[:6], fields[19]
    except (OSError, IndexError):
        return None


def scenario_server_record(root):
    # scenario.sh:2365 writes server PID, stat field 22 (clock ticks), socket.
    text = read_file(root / "harness-tmux", 4096).decode(errors="replace")
    record = re.fullmatch(r"([1-9][0-9]*)\t([0-9]+)\t([^\t\r\n]+)\n", text)
    if record is None:
        return None
    pid, start, socket = record.groups()
    socket_root = os.path.abspath(root / "tmux") + "/"
    if not os.path.isabs(socket) or not os.path.abspath(socket).startswith(socket_root):
        return None
    identity = process_identity(Path("/proc") / pid)
    if identity is None or identity[1] != start or identity[0][0] in ("Z", "X"):
        return None
    return pid, start, socket


def ci_default_server(tmux):
    # Shared-mode run_start inherits the shell's tmux environment. These
    # listing commands have no CMD_STARTSERVER flag (tmux 3.2a client.c).
    try:
        result = subprocess.run([tmux, "list-sessions", "-F", "#{pid}"],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=0.3)
        if result.returncode != 0:
            return None, "[ci default socket server query failed]"
        lines = result.stdout.decode(errors="replace").splitlines()
        if not lines or any(not re.fullmatch(r"[1-9][0-9]*", line) for line in lines) or len(set(lines)) != 1:
            return None, "[ci default socket needs one server PID]"
        # Start time is read once by capture_processes' /proc snapshot below.
        return (lines[0], None, None), None
    except (OSError, subprocess.TimeoutExpired):
        return None, "[ci default socket server query failed]"


def capture_processes(out, works, record, panes, refusal=None):
    out.section("agent processes", "")
    if record is None:
        out.write("roots=[]\n" + (refusal or "[no live scenario tmux server record]") + "\n")
        return
    processes, children = {}, {}
    for path in Path("/proc").glob("[0-9]*"):
        identity = process_identity(path)
        if identity is not None:
            processes[path.name] = identity
            children.setdefault(identity[0][1], []).append(path.name)
    server, start, _ = record
    identity = processes.get(server)
    if identity is None or (start is not None and identity[1] != start) or identity[0][0] in ("Z", "X"):
        out.write("roots=[]\n[no live scenario tmux server at snapshot]\n")
        return
    out.write("server_pid=" + server + " start_ticks=" + identity[1] + "\n")
    # Walk only the verified scenario server's subtree. Once a cwd matches,
    # stop root discovery on that branch; its entire subtree is captured below.
    roots, seen, pending = set(), {server}, list(children.get(server, []))
    while pending:
        pid = pending.pop()
        if pid in seen:
            continue
        seen.add(pid)
        try:
            matches = os.readlink(Path("/proc") / pid / "cwd") in works
        except OSError:
            matches = False
        if matches:
            roots.add(pid)
        else:
            pending.extend(children.get(pid, []))
    selected, pending = set(roots), list(roots)
    while pending:
        for pid in children.get(pending.pop(), []):
            if pid not in selected:
                selected.add(pid)
                pending.append(pid)
    out.write("roots=" + json.dumps(sorted(roots, key=int)) + "\n")
    for pid in sorted(selected, key=int):
        path = Path("/proc") / pid
        identity = process_identity(path)
        if identity is None or identity[1] != processes[pid][1]:
            out.write("pid=" + pid + " [exited or replaced]\n")
            continue
        fields, _ = identity
        out.write("pid=" + pid + " comm=" + json.dumps(read_file(path / "comm", 256).decode(errors="replace").strip()) + "\n")
        if pid in roots:
            for name in panes.get(pid, []):
                out.write("pane=" + name + "\n")
        out.write(" ".join(k + "=" + v for k, v in zip(
            ("state", "ppid", "pgrp", "session", "tty_nr", "tpgid"), fields)) + "\n")
        status = read_file(path / "status", 16384).decode(errors="replace")
        out.write("\n".join(line for line in status.splitlines() if line.partition(":")[0] in STATUS_FIELDS) + "\n")
        out.write("wchan=" + json.dumps(read_file(path / "wchan", 4096).decode(errors="replace").strip()) + "\n")


def capture_tmux(out, record, tmux):
    panes = {}
    if record is None or not tmux:
        out.section("tmux session names and pane PIDs", "[no live scenario tmux server record or executable]\n")
        return panes
    for command, title in ((["list-sessions", "-F", "#{session_name}"], "tmux session names"),
                           (["list-panes", "-a", "-F", "#{session_name}\t#{pane_pid}"], "tmux session names and pane PIDs")):
        try:
            socket_args = ["-S", record[2]] if record[2] is not None else []
            result = subprocess.run([tmux, *socket_args, *command],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=0.3)
            out.section(title, result.stdout if result.returncode == 0 else b"[query unavailable]\n")
            if result.returncode == 0 and command[0] == "list-panes":
                for line in result.stdout.decode(errors="replace").splitlines():
                    name, sep, pid = line.rpartition("\t")
                    if sep and re.fullmatch(r"[1-9][0-9]*", pid):
                        panes.setdefault(pid, []).append(name)
        except (OSError, subprocess.TimeoutExpired):
            out.section(title, "[query unavailable or timed out]\n")
    return panes


def capture_controls(out, stub):
    # Only fixture conversation files; never AD state, settings or transcripts.
    # Bound directory entries, sessions and each regular-file read independently.
    names = []
    try:
        with os.scandir(stub) as entries:
            for index, entry in enumerate(entries):
                if index >= 512:
                    out.write("[stub directory entry cap reached]\n")
                    break
                if re.fullmatch(r"stub-claude-hooks\.[a-f0-9-]{36}", entry.name):
                    names.append(entry.name)
    except OSError:
        out.section("stub controls", "[absent or unreadable]")
        return
    out.section("stub controls", "sessions=" + str(len(names)))
    for name in sorted(names)[:32]:
        control = stub / name
        data = read_file(control, 65536)
        complete = not data.startswith(b"[absent or unreadable]") and not data.startswith(b"[unavailable:") and not data.endswith(b"\n[truncated from tail]\n")
        count = str(data.count(b"\n")) if complete else "unavailable-or-truncated"
        cursor = read_file(stub / (name + ".cursor"), 256).decode(errors="replace")
        cursor = cursor.strip() if re.fullmatch(r"(?:0|[1-9][0-9]{0,8})\n", cursor) else "absent-or-invalid"
        out.section(name + " controls=" + count + " cursor=" + cursor, data)
        # Registered PermissionRequest/Stop records retain their original PIDs;
        # the independent live subtree above shows surviving hook/pipe children.
        out.section(name + ".jsonl (registered hooks, tail)", read_file(stub / (name + ".jsonl"), 65536, tail=True))
        for number in ("1", "2"):
            for suffix in ("out", "err"):
                filename = name + "." + number + "." + suffix
                out.section(filename + " (permission hook outcome, tail)", read_file(stub / filename, 4096, tail=True))
    if len(names) > 32:
        out.write("[stub session cap reached]\n")


def main():
    root, state, work_p, work_q, stub, results = map(Path, sys.argv[1:7])
    script, tmux = sys.argv[7:9]
    if script not in ("test-66-shared-channel-recovery-own-post.sh", "test-29-invited-channels.sh"):
        return
    # runner.sh's fixed /test-results mount holds <script>.log beside this file.
    # A caller supplies a scratch results dir only for the host-safe controls.
    for number in range(1, 101):
        path = results / (script + ".diag-" + str(number) + ".txt")
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NONBLOCK, 0o600)
            break
        except FileExistsError:
            continue
    else:
        return
    print("reconnect diagnostic: " + str(path), flush=True)
    out = Capture(fd)
    try:
        failure = "test-29 permission phase" if script == "test-29-invited-channels.sh" else "test-66 phase-12 reconnect wait"
        out.write(failure + " failed; best-effort pre-cleanup capture\n")
        try:
            (root / "harness-tmux").lstat()
            has_record = True
        except FileNotFoundError:
            has_record = False
        except OSError:
            has_record = True  # An unreadable record never permits fallback.
        refusal = None
        if has_record:
            out.write("identity=harness-record\n")
            record = scenario_server_record(root)
        elif len(sys.argv) > 9 and sys.argv[9] == "ci-default-socket":
            out.write("identity=ci-default-socket\n")
            record, refusal = ci_default_server(tmux)
        else:
            out.write("identity=none\n")
            record = None
        panes = capture_tmux(out, record, tmux)
        capture_processes(out, {str(work_p), str(work_q)}, record, panes, refusal)
        out.section("stub-claude-exits.jsonl (optional)", read_file(stub / "stub-claude-exits.jsonl", 65536))
        if script == "test-29-invited-channels.sh":
            capture_controls(out, stub)
        # Both persona workers use STUB_BIN, hence one shared MCP log in this
        # scenario (also with the e16ff82f stub). Retain per-work logs if present.
        for name, directory in (("persona p", work_p), ("persona q", work_q), ("shared stub bin: p and q", stub)):
            data = read_file(directory / "stub-mcp-session.log", 131072, tail=True)
            out.section(name + " stub-mcp-session.log (last 80 lines)", b"\n".join(data.splitlines()[-80:]))
        out.write("\n--- server.log (full unless truncated from head to fit 2 MiB cap) ---\n")
        # Leave room for the truncation notice and UTF-8 replacement expansion.
        data = read_file(state / "server.log", MAX_BYTES, tail=True)
        data = redact(data).encode("utf-8")
        budget = max(0, out.left - 64)
        if len(data) > budget:
            out.write("[server.log truncated from head to fit capture cap]\n")
            data = data[-budget:] if budget else b""
        out.write(data)
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # No exception text/path/payload enters the script log.
        pass

PYTHON
