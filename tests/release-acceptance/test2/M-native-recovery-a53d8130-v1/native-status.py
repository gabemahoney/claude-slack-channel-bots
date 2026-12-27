"""Explicit operator entry; no effects at import."""
import sys
from pathlib import Path

def main(args,_runtime=None):
    path=Path(__file__).absolute().parent/"recovery.py"
    scope={"__file__":str(path),"__name__":"recovery"}
    exec(compile(path.read_bytes(),str(path),"exec"),scope)
    return scope["entry"]('status',args,_runtime)

if __name__=="__main__":
    raise SystemExit(main(sys.argv[1:]))
