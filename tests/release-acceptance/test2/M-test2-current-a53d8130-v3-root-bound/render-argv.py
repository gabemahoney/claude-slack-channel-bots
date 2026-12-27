"""The packet's one declared argv render step. Never runs mi-qualify.py, a host or Source.

The checked-in argv templates name mi-qualify.py as PLACEHOLDER_MEMBER, never by a machine path. render()
binds that one member to the given physical packet ROOT; every other member stays as written. The rendered
argv is runtime data: callers keep it (with argv_sha256) outside the packet, whose pins bind only the
unrendered template bytes. `render-argv.py TEMPLATE` prints the argv for this file's own physical folder."""
import hashlib
import json
from pathlib import Path
import sys

PLACEHOLDER = '{PACKET_ROOT}'
PLACEHOLDER_MEMBER = PLACEHOLDER + '/mi-qualify.py'
TEMPLATES = ('mi-check.argv.json', 'mi-observe.argv.json')


def template(raw):
    argv = json.loads(raw)
    if type(argv) is not list or not all(type(a) is str for a in argv) or argv.count(PLACEHOLDER_MEMBER) != 1:
        raise ValueError('template')
    # Only the placeholder member may carry a path or brace, so no machine path can hide in a template.
    if any(a != PLACEHOLDER_MEMBER and ('/' in a or '{' in a or '}' in a) for a in argv):
        raise ValueError('template')
    return argv


def render(raw, root):
    root = Path(root)
    if not root.is_absolute() or root.resolve() != root:
        raise ValueError('root')
    return [str(root / 'mi-qualify.py') if a == PLACEHOLDER_MEMBER else a for a in template(raw)]


def argv_sha256(argv):
    return hashlib.sha256(json.dumps(argv, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def main(argv):
    if len(argv) != 1 or argv[0] not in TEMPLATES:
        print(json.dumps({'state': 'REFUSED', 'reason': 'input_refused'}))
        return 64
    root = Path(__file__).resolve().parent
    rendered = render((root / argv[0]).read_bytes(), root)
    print(json.dumps({'template': argv[0], 'root': str(root), 'argv': rendered, 'argv_sha256': argv_sha256(rendered)}))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
