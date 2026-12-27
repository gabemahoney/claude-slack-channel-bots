#!/usr/bin/python3
"""Own inert controls only: synthetic records/files, fake tool route, no child."""
import ast
import copy
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
guard = ModuleType('native_envelope')
guard.__file__ = str(HERE / 'run-native.py')
exec(compile(Path(guard.__file__).read_bytes(), guard.__file__, 'exec'), guard.__dict__)


class NativeControls(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='synthetic-', dir=HERE)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.authority = self.root / 'synthetic-bootstrap.json'
        self.native = self.root / 'synthetic-qualification.json'
        self.output = self.root / 'new-output'
        patches = patch.multiple(guard, AUTHORITY=self.authority, NATIVE=self.native,
                                 OUTPUT=self.output, AUTH_PIN=None, NATIVE_PIN=None)
        patches.start()
        self.addCleanup(patches.stop)
        self.now = guard.START
        self.facts = copy.deepcopy(guard.EXPECTED)
        self.qualification = dict(accepted=True, commit=guard.COMMIT, tree=guard.TREE,
            source=str(guard.SOURCE), output=str(self.output),
            external_evidence={key: 'synthetic retained evidence: ' + key
                               for key in guard.EXTERNAL_EVIDENCE})
        self.calls = []
        self.verifications = []

    def seal(self):
        for path, value, pin in ((self.authority, self.facts, 'AUTH_PIN'),
                                 (self.native, self.qualification, 'NATIVE_PIN')):
            raw = (json.dumps(value) + '\n').encode()
            path.write_bytes(raw)
            setattr(guard, pin, hashlib.sha256(raw).hexdigest())

    def invoke(self, verify=None, launch=None, now=None):
        def checked(record):
            self.verifications.append(record)
            return '/synthetic/pinned-bun'
        def called(argv):
            self.calls.append(argv)
            return 0
        return guard.run_once(now or (lambda: self.now), verify or checked, launch or called)

    def refused(self, verify=None):
        with self.assertRaises((ValueError, OSError, TypeError, KeyError)):
            self.invoke(verify=verify)
        self.assertEqual(self.calls, [])

    def test_unpinned_false_malformed_changed_authority_never_verify(self):
        for pin in (None, '', '0' * 64, 'g' * 64):
            guard.AUTH_PIN = pin
            self.refused()
        original = copy.deepcopy(self.facts)
        for key in original:
            for wrong in (None, 'pending', 1):
                with self.subTest(key=key, wrong=wrong):
                    self.facts = {**original, key: wrong}
                    self.seal()
                    self.refused()
        self.facts = original
        self.seal()
        self.authority.write_text('{}')
        self.refused()
        self.assertEqual(self.verifications, [])

    def test_v5_exact_bindings_and_old_v4_refusal(self):
        self.assertEqual(guard.AUTHORITY.name, 'synthetic-bootstrap.json')
        self.assertEqual(guard.EXPECTED['job'], 'j20261225174159-26cb83')
        self.facts['job'] = 'j20261225163703-106051'
        self.seal()
        self.refused()

    def test_external_prerequisites_refuse_each_unknown_but_no_future_cli_results(self):
        for key in ('accepted', 'commit', 'tree', 'source', 'output', 'external_evidence'):
            original = self.qualification.pop(key)
            self.seal()
            self.refused()
            self.qualification[key] = original
        for key in guard.EXTERNAL_EVIDENCE:
            for missing in (None, False, ''):
                original = self.qualification['external_evidence'][key]
                self.qualification['external_evidence'][key] = missing
                self.seal()
                self.refused()
                self.qualification['external_evidence'][key] = original
        self.seal()
        # No fixture/login/model/base/resource/lease qualification or universal
        # environment/config inventory exists in this passing synthetic record.
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(len(self.calls), 1)

    def test_N34_1_no_TTL_or_collector_minimum_and_real_window_rechecked(self):
        self.seal()
        for now in (guard.START, guard.START + 301,
                    guard.START + 3 * 3600 + 45 * 60, guard.END - 1):
            self.now = now
            self.assertEqual(self.invoke(), 0)
            self.calls.clear()
        for now in (guard.START - 1, guard.END, guard.END + 1):
            self.now = now
            self.refused()
        times = iter((guard.START, guard.END))
        with self.assertRaises(ValueError):
            self.invoke(now=lambda: next(times))
        self.assertEqual(self.calls, [])

    def test_authority_changed_during_verification(self):
        self.seal()
        def change(_):
            self.authority.write_text('{}')
            return '/synthetic/pinned-bun'
        with self.assertRaises(ValueError):
            self.invoke(verify=change)
        self.assertEqual(self.calls, [])

    def test_pin_reader_links_duplicates_and_unsafe_write_refuse(self):
        self.seal()
        target = self.root / 'target'
        self.authority.rename(target)
        self.authority.symlink_to(target)
        self.refused()
        self.authority.unlink()
        os.link(target, self.authority)
        self.refused()
        self.authority.unlink()
        raw = b'{"accepted":false,"accepted":true}'
        self.authority.write_bytes(raw)
        guard.AUTH_PIN = hashlib.sha256(raw).hexdigest()
        self.refused()
        self.seal()
        self.authority.chmod(0o666)
        self.refused()

    def test_N34_4_FIFO_refused_before_open_and_regular_open_nonblocking(self):
        self.seal()
        self.native.unlink()
        os.mkfifo(self.native, 0o600)
        real_open = guard.os.open
        def no_fifo(path, flags, *args, **kwargs):
            self.assertNotEqual(path, self.native, 'FIFO reached open')
            return real_open(path, flags, *args, **kwargs)
        with patch.object(guard.os, 'open', no_fifo):
            self.refused()
        self.native.unlink()
        self.seal()
        seen = []
        def checked_open(path, flags, *args, **kwargs):
            seen.append(flags)
            self.assertEqual(flags & os.O_NONBLOCK, os.O_NONBLOCK)
            self.assertEqual(flags & os.O_NOFOLLOW, os.O_NOFOLLOW)
            return real_open(path, flags, *args, **kwargs)
        with patch.object(guard.os, 'open', checked_open):
            self.assertEqual(self.invoke(), 0)
        self.assertEqual(len(seen), 4)

    def test_exact_argv_single_call_status_and_both_output_refusals(self):
        self.seal()
        def fail(argv):
            self.calls.append(argv)
            return 23
        self.assertEqual(self.invoke(launch=fail), 23)
        self.assertEqual(self.calls, [['/synthetic/pinned-bun', '--no-env-file',
            '--config=/dev/null', str(guard.SOURCE / 'scripts/sched-lanes/collab1-part.ts'),
            guard.COMMIT, '--output', str(self.output)]])
        self.calls.clear()
        self.output.symlink_to(self.root / 'missing')
        self.refused()
        self.output.unlink()
        self.output.mkdir()
        self.refused()

    def synthetic_closure(self):
        source = self.root / 'source'
        source.mkdir()
        entry = source / 'scripts/sched-lanes/collab1-part.ts'
        entry.parent.mkdir(parents=True)
        entry.write_bytes(b'x')
        required = ('scripts/sched-lanes/collab1-part.ts', 'scripts/ci-run.ts',
                    'scripts/real-agent-matrix.ts', 'src/atomic-write.ts',
                    'package.json', 'tsconfig.json')
        expected = dict(bytes=1, sha256=hashlib.sha256(b'x').hexdigest(), mode='100644')
        files = {name: expected for name in required}
        files.update({f'synthetic-{i}.ts': expected for i in range(1655 - len(files))})
        manifest = self.root / 'source-inputs.json'
        manifest.write_text(json.dumps(dict(commit=guard.COMMIT, tree=guard.TREE, files=files)))
        paths = {'source_map': manifest}
        for role in guard.TOOL_ROLES:
            path = self.root / ('synthetic-' + role)
            path.write_bytes(b'inert, never executed: ' + role.encode())
            path.chmod(0o755)
            paths[role] = path
        def bind(path):
            s = path.stat()
            return dict(path=str(path), identity=[s.st_dev, s.st_ino, s.st_uid,
                s.st_nlink, stat.S_IMODE(s.st_mode)], sha256=hashlib.sha256(path.read_bytes()).hexdigest())
        s = source.stat()
        self.qualification.update(source=str(source), source_identity=[s.st_dev, s.st_ino],
            bindings={role: bind(path) for role, path in paths.items()})
        read = guard.owned_file
        def synthetic_read(path):
            # Only inventory bytes are virtual. Real map/tool/authority descriptor
            # reads and all identity/hash/route validators remain connected.
            if path.is_relative_to(source):
                return entry.read_bytes(), entry.stat()
            return read(path)
        for p in (patch.multiple(guard, SOURCE=source, HERE=self.root),
                  patch.object(guard, 'owned_file', synthetic_read),
                  patch.object(guard.shutil, 'which', lambda role: str(paths[role]))):
            p.start()
            self.addCleanup(p.stop)
        return paths, entry

    def test_N34_2_actual_finite_binding_and_map_validator_then_changed_input_refuse(self):
        paths, entry = self.synthetic_closure()
        self.seal()
        self.assertEqual(self.invoke(verify=guard.verify_inputs), 0)
        self.assertEqual(len(self.calls), 1)
        self.calls.clear()
        entry.write_bytes(b'changed input')
        self.refused(verify=guard.verify_inputs)

    def test_missing_changed_tool_and_wrong_command_route_refuse_before_launch(self):
        paths, _ = self.synthetic_closure()
        original = copy.deepcopy(self.qualification['bindings'])
        for role in original:
            self.qualification['bindings'] = {k: v for k, v in original.items() if k != role}
            self.seal()
            self.refused(verify=guard.verify_inputs)
        self.qualification['bindings'] = original
        self.seal()
        with patch.object(guard.shutil, 'which', return_value='/synthetic/wrong-tool'):
            self.refused(verify=guard.verify_inputs)
        paths['git'].write_bytes(b'wrong bytes')
        self.refused(verify=guard.verify_inputs)

    def fake_metadata(self, path, uid=None, mode=None):
        lstat, fstat = Path.lstat, os.fstat
        target = lstat(path)
        def changed(s):
            if (s.st_dev, s.st_ino) != (target.st_dev, target.st_ino):
                return s
            attrs = {name: getattr(s, name) for name in ('st_dev', 'st_ino', 'st_mode',
                'st_uid', 'st_nlink', 'st_size', 'st_mtime_ns', 'st_ctime_ns')}
            attrs.update(st_uid=s.st_uid if uid is None else uid,
                         st_mode=s.st_mode if mode is None else stat.S_IFREG | mode)
            return SimpleNamespace(**attrs)
        return (patch.object(Path, 'lstat', lambda p: changed(lstat(p))),
                patch.object(guard.os, 'fstat', lambda fd: changed(fstat(fd))))

    def test_N34_3_root_tool_positive_unsafe_owner_write_and_root_authority_negative(self):
        paths, _ = self.synthetic_closure()
        item = self.qualification['bindings']['git']
        item['identity'][2] = 0
        self.seal()
        a, b = self.fake_metadata(paths['git'], uid=0)
        with a, b:
            self.assertEqual(self.invoke(verify=guard.verify_inputs), 0)
        self.calls.clear()
        for uid, mode in ((os.getuid() + 123, 0o755), (0, 0o777), (0, 0o4755)):
            a, b = self.fake_metadata(paths['git'], uid=uid, mode=mode)
            with a, b:
                self.refused(verify=guard.verify_inputs)
        a, b = self.fake_metadata(self.authority, uid=0)
        with a, b, patch.object(guard.os, 'getuid', return_value=1000):
            self.refused(verify=guard.verify_inputs)

    def test_N35_SOURCE_managed_2775_and_directory_boundaries(self):
        _, entry = self.synthetic_closure()
        source = guard.SOURCE
        source.chmod(0o2775)
        self.assertEqual(stat.S_IMODE(source.stat().st_mode), 0o2775)
        self.seal()
        self.assertEqual(self.invoke(verify=guard.verify_inputs), 0)
        self.assertEqual(len(self.calls), 1)
        self.calls.clear()
        source.chmod(0o2777)
        self.refused(verify=guard.verify_inputs)
        source.chmod(0o2775)
        a, b = self.fake_metadata(source, uid=os.getuid() + 123)
        with a, b:
            self.refused(verify=guard.verify_inputs)
        alias = self.root / 'managed-source-alias'
        alias.symlink_to(source)
        self.qualification['source'] = str(alias)
        self.seal()
        with patch.object(guard, 'SOURCE', alias):
            self.refused(verify=guard.verify_inputs)
        self.qualification['source'] = str(source)
        source.rename(self.root / 'retired-source')
        source.mkdir()
        source.chmod(0o2775)
        self.seal()
        self.refused(verify=guard.verify_inputs)

    def test_ast_only_stdlib_no_environment_inventory_and_one_real_process_call(self):
        raw = (HERE / 'run-native.py').read_text()
        tree = ast.parse(raw)
        allowed = {'datetime', 'hashlib', 'json', 'os', 'pathlib', 'stat', 'shutil', 'subprocess', 'sys'}
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                self.assertTrue(all(alias.name in allowed for alias in node.names))
            elif isinstance(node, ast.ImportFrom):
                self.assertIn(node.module, allowed)
        calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
                 and isinstance(n.func, ast.Attribute) and isinstance(n.func.value, ast.Name)
                 and n.func.value.id == 'subprocess']
        self.assertEqual([n.func.attr for n in calls], ['run'])
        for pin in ('AUTH_PIN', 'NATIVE_PIN'):
            self.assertIsNone(ast.literal_eval(next(n.value for n in tree.body
                if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == pin for t in n.targets))))
        for forbidden in ('fixture_and_login_qualified', 'environment_names', 'closure_complete_reviewed',
                          'COLLECTION_SECONDS', 'expires_epoch', 'checked_epoch', 'os.environ'):
            self.assertNotIn(forbidden, raw)
        self.assertIn('M-bootstrap-a53d8130-v5.gate-accepted.json', raw)


if __name__ == '__main__':
    unittest.main(verbosity=2)
