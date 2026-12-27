"""Own generator: K/sealed-authority.generated.ts = assemble.sealed_ts(authority.py scope).
Kit-only pure exec of assemble.py and authority.py. Replaces the existing generated file only when its
current bytes equal the preserved before-image copy (BEFORE), and writes its own report to OUT (exclusive)."""
import hashlib
import json
import os
import sys

K, BEFORE, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
NAME = 'sealed-authority.generated.ts'


def rb(path):
    with open(path, 'rb') as f:
        return f.read()


def scope(name):
    ns = {'__name__': 'gen_' + name.replace('.', '_')}
    path = os.path.join(K, name)
    exec(compile(rb(path), path, 'exec'), ns)
    return ns


old = rb(os.path.join(K, NAME))
assert old == rb(os.path.join(BEFORE, NAME)), 'current generated file differs from before-image'
asm, auth = scope('assemble.py'), scope('authority.py')
data = asm['sealed_ts'](auth).encode('utf-8')
fd = os.open(OUT, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
with open(os.path.join(K, NAME), 'wb') as f:
    f.write(data)
report = json.dumps({'old_sha256': hashlib.sha256(old).hexdigest(), 'old_bytes': len(old),
                     'new_sha256': hashlib.sha256(data).hexdigest(), 'new_bytes': len(data)}, indent=1) + '\n'
with os.fdopen(fd, 'w') as out:
    out.write(report)
sys.stdout.write(report)
