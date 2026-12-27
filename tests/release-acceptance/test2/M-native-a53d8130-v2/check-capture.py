#!/usr/bin/python3
"""Tiny capture controls: own scratch files and fake resolution/metadata only."""
import ast
from contextlib import redirect_stdout
import hashlib
import importlib.util
import io
import json
import marshal
import os
from pathlib import Path
import stat
import struct
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
capture = ModuleType('binding_capture')
capture.__file__ = str(HERE / 'capture-bindings.py')
exec(compile(Path(capture.__file__).read_bytes(), capture.__file__, 'exec'), capture.__dict__)


class CaptureControls(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='capture-synthetic-', dir=HERE)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / 'synthetic-source'
        self.source.mkdir()
        self.paths = {}
        for role in capture.guard.TOOL_ROLES:
            path = self.root / ('inert-' + role)
            path.write_bytes(b'never executable code, only synthetic bytes: ' + role.encode())
            path.chmod(0o755)
            self.paths[role] = path
        self.manifest = self.root / 'source-inputs.json'
        self.manifest.write_bytes(b'{"synthetic_only":true}\n')
        self.resolutions = []
        def resolve(role):
            self.resolutions.append(role)
            return str(self.paths[role])
        for active in (patch.object(capture, 'HERE', self.root),
                       patch.object(capture.guard, 'SOURCE', self.source),
                       patch.object(capture.shutil, 'which', resolve)):
            active.start()
            self.addCleanup(active.stop)

    def test_exact_public_data_stdout_and_no_acceptance_or_writes(self):
        before = sorted(str(p.relative_to(self.root)) for p in self.root.rglob('*'))
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(capture.main([]), 0)
        value = json.loads(out.getvalue())
        self.assertEqual(set(value), {'kind', 'source', 'source_identity', 'bindings'})
        self.assertEqual(value['kind'], 'DATA_ONLY_NOT_ACCEPTANCE')
        info = self.source.stat()
        self.assertEqual(value['source_identity'], [info.st_dev, info.st_ino])
        expected = {**self.paths, 'source_map': self.manifest}
        self.assertEqual(set(value['bindings']), set(expected))
        for role, path in expected.items():
            info = path.stat()
            self.assertEqual(value['bindings'][role], dict(path=str(path),
                identity=[info.st_dev, info.st_ino, info.st_uid, info.st_nlink,
                          stat.S_IMODE(info.st_mode)],
                sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
        self.assertEqual(self.resolutions, list(capture.guard.TOOL_ROLES))
        self.assertEqual(before, sorted(str(p.relative_to(self.root)) for p in self.root.rglob('*')))
        with redirect_stdout(out), self.assertRaises(ValueError):
            capture.main(['--output', 'never-written'])

    def test_missing_tool_unsafe_write_and_directory_refuse_without_partial_stdout(self):
        cases = (patch.object(capture.shutil, 'which', return_value=None),
                 patch.object(capture.shutil, 'which', return_value=str(self.source)))
        for case in cases:
            out = io.StringIO()
            with case, redirect_stdout(out), self.assertRaises(ValueError):
                capture.main([])
            self.assertEqual(out.getvalue(), '')
        self.paths['tar'].chmod(0o777)
        with self.assertRaises(ValueError):
            capture.capture()

    def test_physical_tool_target_but_map_symlink_and_source_alias_refuse(self):
        actual = self.paths['bun']
        link = self.root / 'synthetic-bun-link'
        link.symlink_to(actual)
        self.paths['bun'] = link
        self.assertEqual(capture.capture()['bindings']['bun']['path'], str(actual))
        target = self.root / 'map-target'
        self.manifest.rename(target)
        self.manifest.symlink_to(target)
        with self.assertRaises(ValueError):
            capture.capture()
        alias = self.root / 'source-link'
        alias.symlink_to(self.source)
        with patch.object(capture.guard, 'SOURCE', alias), self.assertRaises(ValueError):
            capture.capture()

    def metadata(self, path, uid=None, mode=None):
        lstat, fstat = Path.lstat, os.fstat
        target = lstat(path)
        def changed(info):
            if (info.st_dev, info.st_ino) != (target.st_dev, target.st_ino):
                return info
            values = {key: getattr(info, key) for key in ('st_dev', 'st_ino', 'st_mode',
                'st_uid', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')}
            if uid is not None:
                values['st_uid'] = uid
            if mode is not None:
                values['st_mode'] = stat.S_IFREG | mode
            return SimpleNamespace(**values)
        return (patch.object(Path, 'lstat', lambda p: changed(lstat(p))),
                patch.object(capture.guard.os, 'fstat', lambda fd: changed(fstat(fd))))

    def test_root_tool_positive_foreign_owner_and_root_map_negative(self):
        item = self.paths['git']
        a, b = self.metadata(item, uid=0)
        with a, b:
            self.assertEqual(capture.capture()['bindings']['git']['identity'][2], 0)
        a, b = self.metadata(item, uid=os.getuid() + 123)
        with a, b, self.assertRaises(ValueError):
            capture.capture()
        a, b = self.metadata(self.manifest, uid=0)
        with a, b, patch.object(capture.guard.os, 'getuid', return_value=1000), self.assertRaises(ValueError):
            capture.capture()

    def test_fifo_nonblocking_stable_reader_and_changed_source_refusal(self):
        self.manifest.unlink()
        os.mkfifo(self.manifest, 0o600)
        original = capture.guard.os.open
        def checked(path, flags, *args, **kwargs):
            self.assertNotEqual(path, self.manifest, 'FIFO reached open')
            self.assertEqual(flags & os.O_NOFOLLOW, os.O_NOFOLLOW)
            self.assertEqual(flags & os.O_NONBLOCK, os.O_NONBLOCK)
            return original(path, flags, *args, **kwargs)
        with patch.object(capture.guard.os, 'open', checked), self.assertRaises(ValueError):
            capture.capture()
        self.manifest.unlink()
        self.manifest.write_bytes(b'synthetic map')
        # Simulate a changed descriptor mtime without touching any real source.
        original_fstat = capture.guard.os.fstat
        count = 0
        def mutated(fd):
            nonlocal count
            info = original_fstat(fd)
            count += 1
            if count != 2:
                return info
            values = {key: getattr(info, key) for key in ('st_dev', 'st_ino', 'st_mode',
                'st_uid', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')}
            values['st_mtime_ns'] += 1
            return SimpleNamespace(**values)
        with patch.object(capture.guard.os, 'fstat', mutated), self.assertRaises(ValueError):
            capture.capture()
        original_identity = capture.source_identity
        def replaced():
            replaced_dir = self.root / 'replacement-source'
            replaced_dir.mkdir()
            return replaced_dir.stat()
        with patch.object(capture, 'source_identity', side_effect=[original_identity(), replaced()]), self.assertRaises(ValueError):
            capture.capture()

    def test_N35_SOURCE_managed_2775_and_directory_boundaries(self):
        self.source.chmod(0o2775)
        self.assertEqual(stat.S_IMODE(self.source.stat().st_mode), 0o2775)
        self.assertEqual(capture.capture()['source_identity'],
                         [self.source.stat().st_dev, self.source.stat().st_ino])
        self.source.chmod(0o2777)
        with self.assertRaises(ValueError):
            capture.capture()
        self.source.chmod(0o2775)
        a, b = self.metadata(self.source, uid=os.getuid() + 123)
        with a, b, self.assertRaises(ValueError):
            capture.capture()
        alias = self.root / 'managed-source-alias'
        alias.symlink_to(self.source)
        with patch.object(capture.guard, 'SOURCE', alias), self.assertRaises(ValueError):
            capture.capture()

    def test_N35_IMPORT_alternate_valid_cache_cannot_replace_guard_source(self):
        # Both source and alternate cache are inert and wholly under this
        # test's new scratch directory. Never inspect any actual packet cache.
        directory = self.root / 'alternate-cache-fixture'
        directory.mkdir()
        source = directory / 'run-native.py'
        reviewed = b"SENTINEL = 'reviewed_source'\nif __name__ == '__main__': raise AssertionError('main ran')\n"
        source.write_bytes(reviewed)
        source_hash = hashlib.sha256(reviewed).hexdigest()
        cache = Path(importlib.util.cache_from_source(str(source)))
        cache.parent.mkdir()
        info = source.stat()
        header = importlib.util.MAGIC_NUMBER + struct.pack('<III', 0,
            int(info.st_mtime) & 0xffffffff, len(reviewed))
        alternate = compile("SENTINEL = 'alternate_cache'\n", str(source), 'exec')
        cache.write_bytes(header + marshal.dumps(alternate))
        self.assertTrue(sys.dont_write_bytecode)
        old_spec = importlib.util.spec_from_file_location('synthetic_old_loader', source)
        old = importlib.util.module_from_spec(old_spec)
        old_spec.loader.exec_module(old)
        self.assertEqual(old.SENTINEL, 'alternate_cache')
        # Run the actual helper source with only its fixed scratch HERE
        # literal substituted to this own fixture; its main is never invoked.
        tree = ast.parse((HERE / 'capture-bindings.py').read_bytes())
        for node in tree.body:
            if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'HERE' for t in node.targets):
                node.value.args[0] = ast.Constant(str(directory))
        namespace = {'__name__': 'synthetic_capture_source', '__file__': str(directory / 'capture-bindings.py')}
        exec(compile(ast.fix_missing_locations(tree), namespace['__file__'], 'exec'), namespace)
        self.assertEqual(namespace['guard'].SENTINEL, 'reviewed_source')
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), source_hash)
        self.assertTrue(cache.exists())

    def test_ast_no_product_process_network_or_environment_inventory(self):
        text = (HERE / 'capture-bindings.py').read_text()
        tree = ast.parse(text)
        allowed = {'hashlib', 'json', 'pathlib', 'shutil', 'stat', 'sys', 'types'}
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                self.assertTrue(all(alias.name in allowed for alias in node.names))
            elif isinstance(node, ast.ImportFrom):
                self.assertIn(node.module, allowed)
        self.assertNotIn('subprocess', text)
        self.assertNotIn('os.environ', text)
        self.assertNotIn('write_text', text)
        self.assertNotIn('write_bytes', text)
        self.assertNotIn('verify_source(', text)
        self.assertNotIn('run_once(', text)
        self.assertNotIn('pinned_json(', text)


if __name__ == '__main__':
    unittest.main(verbosity=2)
