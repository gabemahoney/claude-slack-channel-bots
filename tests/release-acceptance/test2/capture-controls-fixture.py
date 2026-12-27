"""Run retained capture controls against their own copied packet, never dev2.

All old control source and assertions stay byte-identical. Only the fake
loader's HERE input is rebound in memory to this checked-in packet. No real
capture, tool execution, Source or host interface is invoked by this wrapper.
"""
import ast
from pathlib import Path
import runpy
import sys
from unittest.mock import patch

PACKET = Path(__file__).resolve().parent / 'M-native-a53d8130-v2'
CAPTURE = PACKET / 'capture-bindings.py'
READ_BYTES = Path.read_bytes


def fixture_bytes(path):
    raw = READ_BYTES(path)
    if path != CAPTURE:
        return raw
    tree = ast.parse(raw, filename=str(path))
    bindings = [node for node in tree.body if isinstance(node, ast.Assign)
                and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name)
                and node.targets[0].id == 'HERE']
    if len(bindings) != 1 or not isinstance(bindings[0].value, ast.Call):
        raise ValueError('CAPTURE_FIXTURE_HERE_SHAPE')
    call = bindings[0].value
    if not (isinstance(call.func, ast.Name) and call.func.id == 'Path'
            and len(call.args) == 1 and isinstance(call.args[0], ast.Constant)
            and type(call.args[0].value) is str and not call.keywords):
        raise ValueError('CAPTURE_FIXTURE_HERE_SHAPE')
    call.args[0] = ast.Constant(str(PACKET))
    return ast.unparse(ast.fix_missing_locations(tree)).encode()


if __name__ == '__main__':
    if sys.argv[1:]:
        raise SystemExit('CAPTURE_FIXTURE_NO_OPTIONS')
    sys.argv = [str(PACKET / 'check-capture.py')]
    with patch.object(Path, 'read_bytes', fixture_bytes):
        runpy.run_path(sys.argv[0], run_name='__main__')
