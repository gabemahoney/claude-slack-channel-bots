"""Image-only source/bundle proof before public provenance or CSCB installation."""
import hashlib, json, os, subprocess
from pathlib import Path

def check(root, expected):
    root=Path(root)
    observed={}
    for path in sorted(root.rglob('*')):
        rel=path.relative_to(root).as_posix()
        if rel=='.git' or rel.startswith('.git/'): continue
        if path.is_symlink(): raise ValueError('source symlink')
        if path.is_dir(): continue
        if not path.is_file() or path.stat().st_nlink != 1: raise ValueError('source file type')
        data=path.read_bytes()
        observed[rel]={'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),
            'mode':'100755' if path.stat().st_mode & 0o111 else '100644'}
    if observed!=expected: raise ValueError('complete source population/bytes/mode mismatch')

def main():
    expected=json.loads(Path('/opt/mi/source-map.json').read_text())
    check('/repo',expected)
    bundle=Path('/tmp/repo.bundle').read_bytes()
    if len(bundle)!=226138532 or hashlib.sha256(bundle).hexdigest()!='93c7b2a09e41619b38d817a96f21bf9aa1aa0236daeea6d3b306b674196e7d02':
        raise ValueError('immutable bundle mismatch')
    identity=json.loads(Path('/opt/expected-source.json').read_text())
    env={'HOME':'/home/unit','PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C.UTF-8'}
    def git(*args):
        return subprocess.run(['git','--no-optional-locks','-C','/repo',*args],env=env,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True).stdout
    for expr,key in [('HEAD','commit'),('HEAD^{tree}','tree')]:
        if git('rev-parse',expr).decode().strip()!=identity[key]: raise ValueError('bundle HEAD/tree mismatch')
    if git('status','--porcelain=v1','--untracked-files=all'): raise ValueError('source is dirty')
    print('M-BOOT SOURCE/BUNDLE/HEAD/TREE/CLEAN PASS',flush=True)

if __name__=='__main__': main()
