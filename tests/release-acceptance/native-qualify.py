#!/usr/bin/python3
"""Committed R native qualification producer, called only through ``generate-bindings.py qualify-native``.

It loads the generation's own R wrapper run-native.py (re-derived byte for byte by the generator from the
committed M wrapper) as the consumer, without running its main, and uses that consumer's reader,
tool roles, HERE, SOURCE, COMMIT, TREE and OUTPUT. It binds the five called tools and the generation's
existing source-inputs.json by [dev, ino, uid, nlink, mode] and sha256, plus the Source [dev, ino], then
passes the consumer's own verify_inputs over the result before returning it. It reads only: no tool or
Source execution, no writes, no credential or configuration read. In this file's own code the one
caller-environment read is the PATH value, at one site at the start of qualify(), used only as the search
path for the five tool lookups. With PATH unset it refuses with PATH_UNSET before loading the consumer or
looking up any tool, so no lookup ever runs without the caller's PATH. Through qualify-native an unset PATH is
refused earlier, by the generator's RUN_ARCHIVE_PATH_UNSET while it re-derives the generation, before this file
is loaded. That boundary covers this file's code
only: the consumer's own verify_inputs resolves the called tools on the caller's PATH itself, which stays an
open item to settle before any native admission. No other variable is read here. Nothing scratch is opened
or executed.
"""
from pathlib import Path
import hashlib
import os
import shutil
import stat
from types import ModuleType


class Refused(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise Refused(code)


def consumer(wrapper_path, wrapper_raw):
    guard = ModuleType('native_consumer')
    guard.__file__ = wrapper_path
    exec(compile(wrapper_raw, wrapper_path, 'exec'), guard.__dict__)
    # The wrapper being qualified still has its native pin unresolved; attach-native sets it.
    need(guard.NATIVE_PIN is None and type(guard.AUTH_PIN) is str, 'WRAPPER_NOT_NATIVE_PENDING')
    need(Path(wrapper_path) == guard.HERE / 'run-native.py', 'WRAPPER_NOT_IN_HERE')
    return guard


def source_identity(guard):
    guard.require(guard.SOURCE.resolve() == guard.SOURCE, 'nonphysical source')
    info = guard.SOURCE.lstat()
    guard.require(stat.S_ISDIR(info.st_mode) and info.st_uid == guard.os.getuid()
                  and not info.st_mode & 0o002, 'unsafe source directory')
    return info


def qualify(wrapper_path, wrapper_raw, external_evidence):
    caller_path = os.environ.get('PATH')
    need(caller_path is not None, 'PATH_UNSET')
    guard = consumer(wrapper_path, wrapper_raw)
    before = source_identity(guard)
    bindings = {}
    for role in (*guard.TOOL_ROLES, 'source_map'):
        if role == 'source_map':
            path = guard.HERE / 'source-inputs.json'
        else:
            found = shutil.which(role, path=caller_path)
            guard.require(found is not None, 'required tool missing')
            path = Path(found).resolve(strict=True)
        raw, info = guard.read_file(path, tool=role in guard.TOOL_ROLES)
        bindings[role] = dict(path=str(path), identity=[info.st_dev, info.st_ino, info.st_uid, info.st_nlink,
                                                        stat.S_IMODE(info.st_mode)],
                              sha256=hashlib.sha256(raw).hexdigest())
    after = source_identity(guard)
    guard.require((before.st_dev, before.st_ino, before.st_mode, before.st_uid)
                  == (after.st_dev, after.st_ino, after.st_mode, after.st_uid), 'source directory changed')
    doc = dict(accepted=True, commit=guard.COMMIT, tree=guard.TREE, source=str(guard.SOURCE), output=str(guard.OUTPUT),
               external_evidence=dict(external_evidence), source_identity=[before.st_dev, before.st_ino],
               bindings=bindings)
    # The consumer's full input checks: identities, called-tool route, Source map path and every Source file.
    guard.verify_inputs(doc)
    return doc
