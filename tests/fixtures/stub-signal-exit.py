"""Real stub, private pty and fake hooks only; no AD, tmux or native agent."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pty
import re
import signal
import subprocess
import sys
import time

root, original = map(Path, sys.argv[1:3])
covered = sys.argv[3] == 'covered'
fatal = getattr(signal, sys.argv[4])
worker = root / 'worker.sh'
# Same host-only refire fence as the round-13 controls. EXIT/read paths stay real.
worker.write_text(re.sub(r'^start_refire\(\) \{\n[\s\S]*?^\}',
                        'start_refire() { :; }', original.read_text(), flags=re.M))
hook = root / 'hook.sh'
hook.write_text('#!/bin/bash\n/bin/cat > "$2/$1.json"\n')
events = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop']
if covered:
    events.append('FileChanged')
settings = json.dumps({'hooks': {e: [{'hooks': [{'type': 'command',
    'command': '/bin/bash', 'args': [str(hook), e, str(root)]}]}] for e in events}})
master, slave = pty.openpty()
child = None
journal = root / 'stub-claude-exits.jsonl'


def wait_for(check):
    until = time.monotonic() + 2
    while not check():
        assert child.poll() is None, 'stub exited before the read barrier'
        assert time.monotonic() < until, 'stub did not reach the read barrier'
        time.sleep(0.002)


try:
    # isatty(0) activates the real terminal->cat->pipe reader. Killing that cat
    # in the EXIT trap closes the read pipe, as it does in a tmux pane. A plain
    # parent-held stdin pipe would conceal the post-longjmp EOF busy loop.
    with (root / 'stderr').open('wb') as error:
        child = subprocess.Popen(['/bin/bash', str(worker), '--settings', settings],
            cwd=root, stdin=slave, stdout=subprocess.DEVNULL, stderr=error,
            start_new_session=True)
    os.close(slave)
    slave = None
    wait_for(lambda: (root / 'SessionStart.json').exists())
    consumed = root / ('stub-claude-input-consumed.' + str(child.pid))
    consumed.touch()
    os.write(master, b'x')
    wait_for(lambda: consumed.read_text() == 'consumed\n')
    # Verify the next real read is sleeping, rather than signalling poll_wakes.
    # Some host sandboxes have a PID namespace over a host-mounted /proc.
    # Follow only this driver's direct children, never scan unrelated processes.
    host_pid = Path('/proc/self/stat').read_text().split()[0]
    children = Path('/proc/self/task') / host_pid / 'children'
    candidates = [Path('/proc') / pid / 'status' for pid in children.read_text().split()]
    status_path, = [p for p in candidates if any(line.split()[-1] == str(child.pid)
        for line in p.read_text().splitlines() if line.startswith('NSpid:'))]
    wchan = status_path.with_name('wchan')
    wait_for(lambda: wchan.read_text().strip() in ('poll_schedule_timeout.constprop.0',
        'do_select', 'pipe_read', 'wait_woken'))
    with journal.open('ab') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        started = time.monotonic()
        os.kill(child.pid, fatal)  # Exactly one signal to one PID.
        # Outlive read -t's 100 ms alarm, within the stub's 200 ms flock bound.
        time.sleep(0.15)
        fcntl.flock(lock, fcntl.LOCK_UN)
    # poll() observes only. No subprocess/spawn timeout can provide the death.
    while child.poll() is None and time.monotonic() - started < 1:
        time.sleep(0.002)
    elapsed = time.monotonic() - started
    state = 'exited'
    if child.poll() is None:
        state = ' '.join(line for line in status_path.read_text().splitlines()
                         if line.startswith(('State:', 'SigBlk:')))
    rows = [json.loads(line) for line in journal.read_text().splitlines()]
    print(f'covered={covered} signal={sys.argv[4]} pid={child.pid} rc={child.returncode} elapsed={elapsed:.6f} {state}', flush=True)
    assert child.returncode == -fatal and elapsed <= 1, state
    session = json.loads((root / 'SessionStart.json').read_text())['session_id']
    expected = [{'cause': 'exit-unattributed', 'pid': child.pid,
        'session_hash': hashlib.sha256(session.encode()).hexdigest(), 'at': rows[0]['at']}] if covered and rows else []
    assert rows == expected and bool(rows) == covered, (state, rows)
    if covered:
        assert float(rows[0]['at']) > 0, rows
    assert (root / 'stderr').read_bytes() == b''
finally:
    if child is not None:
        if child.poll() is None:
            child.kill()  # Cleanup only, after the assertion and survivor status.
        child.wait()
    if slave is not None:
        os.close(slave)
    os.close(master)
