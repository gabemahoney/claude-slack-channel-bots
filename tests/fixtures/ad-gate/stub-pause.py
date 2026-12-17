"""Exercise the archived stub's real pause reader in an owned controlling PTY.

The Bun caller supplies hostSafeChildEnv. No AD, tmux, network or native agent.
Only refire is fenced in the scratch copy. Terminal output is discarded;
consumed-key records, hook files and process exit are the observations.
"""
import ctypes
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import subprocess
import sys
import termios
import time

root, original = map(Path, sys.argv[1:3])
sequence = sys.argv[3]
assert sequence in ('cc-csi', 'cu-cr', 'historical-cc')
# Reap any orphaned cat/hook child on a failed assertion as well as bash.
# This private Python process owns no other children.
assert ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0
worker = root / 'worker.sh'
source, count = re.subn(r'^start_refire\(\) \{\n[\s\S]*?^\}',
                        'start_refire() { :; }', original.read_text(), flags=re.M)
assert count == 1, 'refire fence must replace exactly one function'
worker.write_text(source)
(root / 'stub-claude-modes').write_text('exit-on-pause\t' + str(root.resolve()) + '\n')
hook = root / 'hook.sh'
hook.write_text('''#!/bin/bash
printf '%s\n' "$PPID" >> "$2/$1.parents"
cat > "$2/$1.json.tmp"
mv "$2/$1.json.tmp" "$2/$1.json"
''')
settings = json.dumps({'hooks': {event: [{'hooks': [{'type': 'command',
    'command': '/bin/bash', 'args': [str(hook), event, str(root)]}]}]
    for event in ('SessionStart', 'SessionEnd')}})
master, slave = pty.openpty()
os.set_blocking(master, False)
child = None
# All observation polls share one deadline; cleanup gets a separate bound.
deadline = time.monotonic() + 3


def own_terminal():
    os.setsid()
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)
    os.tcsetpgrp(0, os.getpgrp())


def poll_tick():
    assert time.monotonic() < deadline, 'pause observation deadline exceeded'
    if select.select([master], [], [], 0.002)[0]:
        try:
            os.read(master, 65536)  # Discard, never interpret screen contents.
        except OSError as error:
            if error.errno != errno.EIO:
                raise


def wait_for(check, alive=True):
    while not check():
        if alive:
            assert child.poll() is None, 'stub exited before consumed-key/hook barrier'
        poll_tick()


try:
    with (root / 'stderr').open('wb') as error:
        child = subprocess.Popen(['/bin/bash', str(worker), '--settings', settings],
            cwd=root, stdin=slave, stdout=slave, stderr=error, preexec_fn=own_terminal)
    os.close(slave)
    slave = None
    wait_for(lambda: (root / 'SessionStart.json').exists())
    assert os.tcgetpgrp(master) == child.pid, 'stub must own the foreground process group'
    consumed = root / ('stub-claude-input-consumed.' + str(child.pid))
    consumed.touch()
    draft = b'unfinished draft'
    os.write(master, draft)
    wait_for(lambda: consumed.read_text().count('consumed\n') == len(draft))
    observed = {'sequence': sequence, 'pid': child.pid, 'draftConsumed': True}
    os.write(master, b'\x15' if sequence == 'cu-cr' else b'\x03')
    if sequence == 'historical-cc':
        wait_for(lambda: child.poll() is not None, alive=False)
        assert child.returncode == -signal.SIGINT, 'historical failure must be C-c SIGINT'
    else:
        wait_for(lambda: consumed.read_text().count('consumed\n') == len(draft) + 1)
        observed.update(clearConsumed=True, aliveAfterClear=child.poll() is None)
        assert observed['aliveAfterClear']
        assert not (root / 'SessionEnd.parents').exists()
        os.write(master, b'/exit')
        wait_for(lambda: consumed.read_text().count('consumed\n') == len(draft) + 6)
        os.write(master, b'\r' if sequence == 'cu-cr' else b'\x1b[13u')
        wait_for(lambda: child.poll() is not None, alive=False)
        assert child.returncode == 0, 'pause must exit cleanly'
        start = json.loads((root / 'SessionStart.json').read_text())
        end = json.loads((root / 'SessionEnd.json').read_text())
        assert end['hook_event_name'] == 'SessionEnd' and end['reason'] == 'exit'
        assert end['session_id'] == start['session_id']
    parents = root / 'SessionEnd.parents'
    end_parents = [int(pid) for pid in parents.read_text().splitlines()] if parents.exists() else []
    observed.update(exitCode=child.returncode, sessionEnds=len(end_parents), sessionEndParents=end_parents)
    assert end_parents == ([] if sequence == 'historical-cc' else [child.pid])
    assert (root / 'stderr').read_bytes() == b'', 'stub emitted unexpected stderr'
    print(json.dumps(observed))
finally:
    if child is not None:
        try:
            os.killpg(child.pid, signal.SIGKILL)  # Owned group only; cleanup after observation.
        except ProcessLookupError:
            pass
        child.wait(timeout=1)
        reap_deadline = time.monotonic() + 1
        while True:
            try:
                pid, _ = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                break
            if pid == 0:
                assert time.monotonic() < reap_deadline, 'owned descendant did not exit'
                select.select([], [], [], 0.002)
    if slave is not None:
        os.close(slave)
    os.close(master)
