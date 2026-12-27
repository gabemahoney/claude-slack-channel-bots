#!/usr/bin/python3
"""MI-only public binding data. No tool execution or qualification/acceptance."""
import hashlib
import json
from pathlib import Path
import shutil
import stat
import sys
from types import ModuleType

HERE = Path('/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12/M-native-a53d8130-v2')
# Reuse only this reviewed scratch envelope's stdlib reader/constants. Its
# __main__ block does not run; no product/Source module is loaded or invoked.
guard = ModuleType('capture_native_reader')
guard.__file__ = str(HERE / 'run-native.py')
# Compile the reviewed source bytes directly; -B alone permits cached reads.
exec(compile(Path(guard.__file__).read_bytes(), guard.__file__, 'exec'), guard.__dict__)


def source_identity():
    guard.require(guard.SOURCE.resolve() == guard.SOURCE, 'nonphysical source')
    info = guard.SOURCE.lstat()
    guard.require(stat.S_ISDIR(info.st_mode) and info.st_uid == guard.os.getuid()
                  and not info.st_mode & 0o002, 'unsafe source directory')
    return info


def capture():
    before = source_identity()
    bindings = {}
    for role in (*guard.TOOL_ROLES, 'source_map'):
        if role == 'source_map':
            path = HERE / 'source-inputs.json'
        else:
            found = shutil.which(role)
            guard.require(found is not None, 'required tool missing')
            # Existing PATH may name an ordinary system symlink. Bind its
            # physical target, which the native guard will independently read.
            path = Path(found).resolve(strict=True)
        raw, info = guard.read_file(path, tool=role in guard.TOOL_ROLES)
        bindings[role] = dict(path=str(path), identity=[info.st_dev, info.st_ino,
            info.st_uid, info.st_nlink, stat.S_IMODE(info.st_mode)],
            sha256=hashlib.sha256(raw).hexdigest())
    after = source_identity()
    guard.require((before.st_dev, before.st_ino, before.st_mode, before.st_uid) ==
                  (after.st_dev, after.st_ino, after.st_mode, after.st_uid),
                  'source directory changed')
    return dict(kind='DATA_ONLY_NOT_ACCEPTANCE', source=str(guard.SOURCE),
                source_identity=[before.st_dev, before.st_ino], bindings=bindings)


def main(argv):
    guard.require(not argv, 'no options supported')
    # Emit only once, after every read succeeds. No files or admission facts
    # are written, and no environment names/values or config/auth are emitted.
    sys.stdout.write(json.dumps(capture(), indent=2, sort_keys=True) + '\n')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except (ValueError, OSError, KeyError, TypeError):
        sys.stderr.write('REFUSED: binding data capture failed; no acceptance or pins created.\n')
        sys.exit(2)
