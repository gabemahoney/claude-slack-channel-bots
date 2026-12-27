"""Regenerate K/prologue.assembled.py = assemble.assemble(exec-prologue.py, frozen capsule, policy,
authority.sealed_prologue_constants(SEALED)). The capsule bytes come from the PARENT kit's assembled
header (pin re-checked by assemble). Asserts the regenerated header is byte-identical to the parent
header, so only the exec-prologue.py body changes. Writes its own report to OUT (exclusive create)."""
import hashlib
import json
import os
import sys

K, PARENT, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
SPLIT = b'\n"""Test2 exec prologue'


def rb(root, name):
    with open(os.path.join(root, name), 'rb') as f:
        return f.read()


def scope(root, name):
    ns = {'__name__': 'gen_' + name.replace('.', '_').replace('-', '_')}
    exec(compile(rb(root, name), os.path.join(root, name), 'exec'), ns)
    return ns


parent = rb(PARENT, 'prologue.assembled.py')
need_body = rb(PARENT, 'exec-prologue.py')
assert parent.endswith(need_body), 'parent assembled body'
parent_header = parent[:-len(need_body)]
head = {}
exec(compile(parent.split(SPLIT, 1)[0], 'header', 'exec'), {}, head)
asm, auth = scope(K, 'assemble.py'), scope(K, 'authority.py')
assert rb(K, 'trusted_admin_policy.py') == head['POLICY'] == rb(PARENT, 'trusted_admin_policy.py'), 'policy changed'
body = rb(K, 'exec-prologue.py')
new = asm['assemble'](body, head['CAPSULE'], rb(K, 'trusted_admin_policy.py'), auth['sealed_prologue_constants'](auth['SEALED'])).encode('utf-8')
assert new.endswith(body) and new[:-len(body)] == parent_header, 'header changed'
assert rb(K, 'prologue.assembled.py') == parent, 'current assembled differs from parent'
fd = os.open(OUT, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
with open(os.path.join(K, 'prologue.assembled.py'), 'wb') as f:
    f.write(new)
report = json.dumps({'parent_sha256': hashlib.sha256(parent).hexdigest(), 'parent_bytes': len(parent),
                     'new_sha256': hashlib.sha256(new).hexdigest(), 'new_bytes': len(new),
                     'header_sha256': hashlib.sha256(parent_header).hexdigest(), 'header_identical': True,
                     'capsule_sha256': hashlib.sha256(head['CAPSULE']).hexdigest(),
                     'body_sha256': hashlib.sha256(body).hexdigest()}, indent=1) + '\n'
with os.fdopen(fd, 'w') as out:
    out.write(report)
sys.stdout.write(report)
