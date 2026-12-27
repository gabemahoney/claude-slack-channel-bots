#!/usr/bin/python3
"""Compile Python inputs in memory only: no import, execution or pycache of those inputs."""
from pathlib import Path
import sys


def main(paths):
    if not paths:
        raise SystemExit('usage: python-static.py FILE.py ...')
    for name in paths:
        path = Path(name)
        if path.suffix != '.py' or not path.is_file():
            raise SystemExit('Python source file required')
        compile(path.read_bytes(), str(path), 'exec', dont_inherit=True)
    print('Python compile-only PASS: %d files' % len(paths))


if __name__ == '__main__':
    main(sys.argv[1:])
