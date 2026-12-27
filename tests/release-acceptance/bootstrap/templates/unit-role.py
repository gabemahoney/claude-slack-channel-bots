"""Retire integration admission in the root-built Unit-only descendant."""
import os, stat, sys
from pathlib import Path

MARKER=Path('/etc/cscb-ci-image')
EXPECTED=b'cscb-ci image (docker/Dockerfile.test.base)\n'

def retire_marker():
    if os.getuid()!=0: raise ValueError('root build required')
    parent=MARKER.parent
    if parent.resolve(strict=True)!=parent or not stat.S_ISDIR(parent.lstat().st_mode):
        raise ValueError('physical marker parent required')
    fd=os.open(MARKER,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd)
        if not (stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and
                stat.S_IMODE(info.st_mode)==0o644 and info.st_size==len(EXPECTED)):
            raise ValueError('ordinary canonical root marker required')
        if os.read(fd,len(EXPECTED)+1)!=EXPECTED: raise ValueError('canonical marker bytes required')
        current=MARKER.lstat()
        identity=lambda s:(s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime,s.st_ctime)
        if identity(current)!=identity(info): raise ValueError('marker changed before retirement')
        MARKER.unlink()
    finally: os.close(fd)
    try: MARKER.lstat()
    except FileNotFoundError: return
    raise ValueError('Unit-only marker absence required')

if __name__=='__main__':
    if sys.argv[1:]: raise SystemExit('no role overrides supported')
    retire_marker()
