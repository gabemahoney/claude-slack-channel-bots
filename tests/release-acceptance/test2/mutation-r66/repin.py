"""Re-pin manifest.json files{} and SHA256SUMS from the kit's actual bytes. frozen{} and version stay
as they are. Writes its own report to OUT (exclusive create)."""
import hashlib
import json
import os
import sys

K, OUT = sys.argv[1], sys.argv[2]


def rb(name):
    with open(os.path.join(K, name), 'rb') as f:
        return f.read()


fd = os.open(OUT, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
before = rb('manifest.json')
m = json.loads(before)
changed = {}
for name in sorted(m['files']):
    new = hashlib.sha256(rb(name)).hexdigest()
    if new != m['files'][name]:
        changed[name] = [m['files'][name], new]
    m['files'][name] = new
body = (json.dumps(m, indent=2, sort_keys=True) + '\n').encode()
with open(os.path.join(K, 'manifest.json'), 'wb') as f:
    f.write(body)
lines = ['%s  %s\n' % (hashlib.sha256(rb(n)).hexdigest(), n) for n in sorted(m['files'])]
lines.append('%s  manifest.json\n' % hashlib.sha256(body).hexdigest())
with open(os.path.join(K, 'SHA256SUMS'), 'w') as f:
    f.write(''.join(lines))
report = json.dumps({'manifest_before_sha256': hashlib.sha256(before).hexdigest(), 'changed': changed,
                     'members': len(m['files']), 'manifest_sha256': hashlib.sha256(body).hexdigest()}, indent=1) + '\n'
with os.fdopen(fd, 'w') as f:
    f.write(report)
sys.stdout.write(report)
