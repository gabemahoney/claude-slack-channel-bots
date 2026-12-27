"""Finite capture of one observer child; no shell, retries or workload signals."""
import os
import selectors
import subprocess
import time


def bounded_run(argv, body, seconds, out_limit, err_limit):
    streams = {'stdout': bytearray(), 'stderr': bytearray()}
    code = None
    failure = None
    try:
        child = subprocess.Popen(argv, stdin=subprocess.PIPE if body else subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError:
        return {'stdout': b'', 'stderr': b'', 'code': None, 'failure': 'utility_unavailable'}
    selector = None
    deadline = time.monotonic() + seconds
    try:
        selector = selectors.DefaultSelector()
        pending = memoryview(body)
        if body:
            os.set_blocking(child.stdin.fileno(), False)
            selector.register(child.stdin, selectors.EVENT_WRITE, 'stdin')
        for name in streams:
            stream = getattr(child, name)
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_READ, name)
        while selector.get_map():
            left = deadline - time.monotonic()
            if left <= 0:
                failure = 'observation_timeout'; break
            for key, _ in selector.select(min(left, .1)):
                if key.data == 'stdin':
                    try:
                        n = os.write(key.fd, pending[:4096]); pending = pending[n:]
                    except BrokenPipeError:
                        pending = pending[:0]
                    if not pending:
                        selector.unregister(key.fileobj); key.fileobj.close()
                    continue
                limit = out_limit if key.data == 'stdout' else err_limit
                raw = os.read(key.fd, min(4096, limit + 1 - len(streams[key.data])))
                if not raw:
                    selector.unregister(key.fileobj)
                else:
                    streams[key.data].extend(raw)
                    if len(streams[key.data]) > limit:
                        failure = 'observation_oversize'; break
            if failure:
                break
        if not failure:
            try:
                code = child.wait(timeout=max(.001, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                failure = 'observation_timeout'
    except OSError:
        failure = 'observation_io_refused'
    finally:
        if selector is not None:
            selector.close()
        if child.poll() is None:
            child.kill()  # only this read-only observer child, never an owner/group
            try:
                child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                failure = 'observation_child_exit_unknown'
        for stream in (child.stdin, child.stdout, child.stderr):
            if stream is not None and not stream.closed:
                stream.close()
    return {**{k: bytes(v) for k, v in streams.items()}, 'code': code, 'failure': failure}
