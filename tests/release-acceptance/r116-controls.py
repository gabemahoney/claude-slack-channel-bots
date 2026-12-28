#!/usr/bin/python3
"""Offline controls of the actual implementations. Scheduler/transport are FAKE.
No output from this program is real C, test2, permission or release evidence.
"""
import copy
import ast
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import sys
import unittest

SOURCE, ROOT = map(pathlib.Path, sys.argv[1:])
sys.argv = sys.argv[:1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


pc = load('controls_precheck', SOURCE / 'precheck.py')
bs = pc.bs
fake = load('controls_fake', SOURCE / 'bootstrap/fake_attempt.py')
pair = load('controls_pair', SOURCE / 'release-pair.py')
ev = pair.ev
repo = ROOT / 'repo'; repo.mkdir()
route = repo / 'tests/release-acceptance'; route.mkdir(parents=True)
for name in ('bootstrap.py', 'precheck.py'):
    shutil.copyfile(SOURCE / name, route / name)
shutil.copytree(SOURCE / 'bootstrap/templates', route / 'bootstrap/templates')
shutil.copyfile(SOURCE / 'bootstrap/policy.json', route / 'bootstrap/policy.json')
(repo / 'docker').mkdir()
for name in bs.BASE_HELPERS: shutil.copyfile(SOURCE.parent.parent / 'docker' / name, repo / 'docker' / name)
(repo / 'package.json').write_text('{"name":"fixture","version":"0.20.0"}\n')


def git(*args):
    return subprocess.check_output(['/usr/bin/git', '-C', str(repo), *args], env={
        'HOME': os.environ['HOME'], 'PATH': os.environ['PATH'], 'GIT_CONFIG_NOSYSTEM': '1',
        'GIT_CONFIG_GLOBAL': '/dev/null', 'LC_ALL': 'C'}, stderr=subprocess.PIPE).decode().strip()


git('init', '-q', '-b', 'b.ptr')
git('config', 'user.email', 'fixture@example.invalid'); git('config', 'user.name', 'Fixture')
git('config', 'commit.gpgsign', 'false')
git('add', '.'); git('commit', '-qm', 'Fixture Source\n\nCo-authored-by: Codex <noreply@openai.com>')
F = git('rev-parse', 'HEAD')


class Controls(unittest.TestCase):
    seq = 0

    def fresh(self, name):
        Controls.seq += 1
        return str(ROOT / (name + '-' + str(Controls.seq)))

    def build(self, mutation='none', target=None):
        attempt = target or self.fresh('attempt')
        fake.attempt({'--bootstrap': str(SOURCE / 'bootstrap.py'), '--repo': str(repo), '--commit': F,
                      '--attempt': attempt, '--results': self.fresh('public'), '--mutation': mutation})
        return attempt

    def validate(self, attempt):
        _git, _top, source, closure = bs.open_source(str(repo), F, os.environ['HOME'])
        results = json.loads(pathlib.Path(attempt, 'results-1.stdout').read_bytes())
        return bs.validate(attempt, source, closure, job_store_root=os.path.dirname(results['results_dir']))[0]

    def test_01_public_positive_and_population(self):
        for mutation in ('image_absent', 'public_absent_key', 'public_null', 'public_image'):
            with self.subTest(mutation=mutation):
                loader = fake.load
                def tracked_load(path, name):
                    scope = loader(path, name); retain = scope['retain']
                    def tracked_retain(attempt, **kw):
                        original = {str(p): p.read_bytes() for p in pathlib.Path(attempt).glob('*.stdout')}
                        result = retain(attempt, **kw)
                        self.assertEqual(original, {str(p): p.read_bytes() for p in pathlib.Path(attempt).glob('*.stdout')})
                        return result
                    scope['retain'] = tracked_retain; return scope
                fake.load = tracked_load
                try: a = self.build(mutation)
                finally: fake.load = loader
                before = {str(p): p.read_bytes() for p in pathlib.Path(a).glob('*stdout*')}
                answer = self.validate(a)
                self.assertTrue(answer['accepted'])
                self.assertEqual(before, {str(p): p.read_bytes() for p in pathlib.Path(a).glob('*stdout*')})
                self.assertFalse(answer.get('raw_inspect_or_environment_opened'))

    def test_02_public_negative(self):
        for mutation in ('public_wrong_job', 'public_wrong_context', 'public_malformed_image', 'public_conflicting_image',
                         'image_malformed', 'image_mismatch', 'context_extra', 'stale_packet', 'nonce_proof'):
            with self.subTest(mutation=mutation), self.assertRaises(Exception):
                self.validate(self.build(mutation))

    def test_03_projection_tamper_refuses(self):
        a = self.build('public_null')
        p = pathlib.Path(a) / 'retained/public-result-projection.json'
        self.assertTrue(p.exists())
        p.write_bytes(p.read_bytes() + b' ')
        with self.assertRaises(Exception): self.validate(a)

    def test_04_explicit_source_and_seal(self):
        for commit in (F[:7], 'Z' * 40, 'f' * 40):
            target = self.fresh('bad-selection')
            with self.subTest(commit=commit), self.assertRaises(Exception): pc.select(str(repo), commit, target)
            self.assertFalse(os.path.exists(target))
        target = self.fresh('selection'); pc.select(str(repo), F, target)
        old = pathlib.Path(target, 'selection.json').read_bytes()
        with self.assertRaises(Exception): pc.select(str(repo), F, target)
        self.assertEqual(pathlib.Path(target, 'selection.json').read_bytes(), old)
        pathlib.Path(target, 'selection.json').write_bytes(old + b' ')
        with self.assertRaises(Exception): pc.selected(str(repo), F, target, False)

    def test_05_fresh_collection_after_release_head_moves(self):
        lineage = self.fresh('concurrent'); pc.select(str(repo), F, lineage)
        original_load = fake.load
        def no_retain(path, name):
            scope = original_load(path, name); scope['retain'] = lambda _attempt, **_kw: None; return scope
        fake.load = no_retain
        try: attempt = self.build(target=lineage + '/bootstrap')
        finally: fake.load = original_load
        old = pathlib.Path(lineage, 'selection.json').read_bytes()
        (repo / 'package.json').write_text('{"name":"fixture","version":"0.20.1"}\n')
        git('add', '.'); git('commit', '-qm', 'Release v0.20.1\n\nCo-authored-by: Codex <noreply@openai.com>')
        try:
            self.assertNotEqual(git('rev-parse', 'HEAD'), F)
            pc.selected(str(repo), F, lineage, False)
            # Real collect entry, injected scheduler only; no submit/replay/import.
            original = pc.bs.collect
            status = pathlib.Path(attempt, 'status-1.stdout').read_bytes()
            pc.bs.collect = lambda a, phase: original(a, phase, runner=lambda *_a, **_kw: fake.Done(status))
            try: pc.execute('collect', str(repo), F, lineage, 'status')
            finally: pc.bs.collect = original
            original_retain = pc.bs.retain
            fake_store = os.path.dirname(json.loads(pathlib.Path(attempt, 'results-1.stdout').read_bytes())['results_dir'])
            pc.bs.retain = lambda a: original_retain(a, job_store_root=fake_store)
            try: pc.execute('retain', str(repo), F, lineage)
            finally: pc.bs.retain = original_retain
            pc.execute('validate', str(repo), F, lineage)
            for verb in ('render', 'prepare', 'check-prepared', 'submit'):
                with self.subTest(verb=verb), self.assertRaises(Exception): pc.execute(verb, str(repo), F, lineage)
            self.assertEqual(pathlib.Path(lineage, 'selection.json').read_bytes(), old)
            with self.assertRaises(Exception): pc.selected(str(repo), git('rev-parse', 'HEAD'), lineage, False)
        finally:
            # Fixture-only branch restoration: keep F immutable and no worktree writes.
            git('checkout', '-q', F); git('branch', '-f', 'b.ptr', F); git('checkout', '-q', 'b.ptr')

    def test_06_missing_key_precedes_intent_and_uncertain_is_once(self):
        directory = self.fresh('start'); os.mkdir(directory, 0o700)
        p = {'directory': directory, 'binding': {'run': 'fake-run-123'}, 'remote': '/fake'}
        prepared, gate, transport = pair.prepared, pair.gate, pair.transport
        old_key = os.environ.pop('CI_ANTHROPIC_API_KEY', None)
        effects = []
        pair.prepared = lambda _p: p; pair.gate = lambda *_a: {'fake': True}
        pair.transport = lambda *_a: effects.append('transport') or 1
        try:
            for value in (None, '', ' ', 'a\nb', '\0'):
                if value is None: os.environ.pop('CI_ANTHROPIC_API_KEY', None)
                else:
                    if value == '\0': continue  # OS rejects NUL before this API.
                    os.environ['CI_ANTHROPIC_API_KEY'] = value
                with self.subTest(value=value), self.assertRaises(Exception): pair.start(directory, '/fake', ['fake'])
                self.assertFalse(os.path.exists(directory + '/start.intent.json'))
            os.environ['CI_ANTHROPIC_API_KEY'] = 'offline-fixture-only'
            with self.assertRaises(Exception): pair.start(directory, '/fake', ['fake'])
            self.assertTrue(os.path.exists(directory + '/start.intent.json'))
            with self.assertRaises(Exception): pair.start(directory, '/fake', ['fake'])
            self.assertEqual(effects, ['transport'])
        finally:
            pair.prepared, pair.gate, pair.transport = prepared, gate, transport
            if old_key is None: os.environ.pop('CI_ANTHROPIC_API_KEY', None)
            else: os.environ['CI_ANTHROPIC_API_KEY'] = old_key

    def test_07_full_unit_requires_raw_population(self):
        rows = {
          'unit.intent.json': {'argv': ['bun', '--no-env-file', 'test', '--reporter=junit', '--reporter-outfile=/fake/unit.xml']},
          'unit.exit.json': {'code': 0},
          'typecheck.intent.json': {'argv': ['bun', '--no-env-file', 'run', 'typecheck']},
          'mock-guard.intent.json': {'argv': ['bun', '--no-env-file', 'run', 'check:mocks']},
          'typecheck.exit.json': {'code': 0}, 'mock-guard.exit.json': {'code': 0}}
        raw = {k: json.dumps(v).encode() for k, v in rows.items()}
        raw['unit.log'] = b'(pass) actual fixture\n'
        raw['unit.xml'] = b'<testsuites name="bun test" tests="1" failures="0" skipped="0"><testsuite file="tests/example.test.ts" tests="1" failures="0" skipped="0"><testcase name="actual fixture"/></testsuite></testsuites>'
        source = {'tests/example.test.ts': {}}
        proof = ev.unit_proof(raw.__getitem__, source, {'skip_titles': []})
        self.assertEqual(proof['tests'], 1)
        for mutate in (
            lambda d: d.pop('unit.xml'),
            lambda d: d.update({'unit.exit.json': b'{"code":1}'}),
            lambda d: d.update({'unit.intent.json': json.dumps({'argv': rows['unit.intent.json']['argv'] + ['tests/one.test.ts']}).encode()}),
            lambda d: d.update({'unit.xml': d['unit.xml'].replace(b'example.test.ts', b'omitted.test.ts')}),
            lambda d: d.update({'unit.xml': d['unit.xml'].replace(b'tests="1"', b'tests="2"', 1)}),
            lambda d: d.update({'unit.xml': d['unit.xml'].replace(b'<testcase name="actual fixture"/>', b'<testcase><failure/></testcase>')})):
            changed = dict(raw); mutate(changed)
            with self.assertRaises(Exception): ev.unit_proof(changed.__getitem__, source, {'skip_titles': []})

    def test_08_acceptance_uses_exact_cases_and_immutable_start(self):
        ev.case_population(list(ev.PAIR_CASES))
        for cases in ([str(n) for n in range(11)], list(ev.PAIR_CASES[:-1]), list(ev.PAIR_CASES) + [ev.PAIR_CASES[0]]):
            with self.subTest(cases=cases), self.assertRaises(Exception): ev.case_population(cases)
        b = {'source': {'commit': 'a' * 40}, 'release': {'commit': 'b' * 40}, 'pack': {'sha256': 'c' * 64}, 'c': {'job': 'submitted'}}
        launch = {'binding': dict(b, admission={'exact': 'fake'}), 'automaticRetry': False, 'argv': ['fixed', 'start']}
        self.assertEqual(ev.start_proof(b, launch), {'exact': 'fake'})
        for field in ('source', 'release', 'pack', 'c'):
            changed = copy.deepcopy(launch); changed['binding'][field] = {'wrong': True}
            with self.subTest(field=field), self.assertRaises(Exception): ev.start_proof(b, changed)
        for field in ('automaticRetry', 'argv', 'binding'):
            changed = copy.deepcopy(launch); changed.pop(field)
            with self.subTest(field=field), self.assertRaises(Exception): ev.start_proof(b, changed)

    def test_09_endpoint_rebind_is_finite_and_bun_guard_precedes_execution(self):
        endpoint = load('controls_endpoint', SOURCE / 'test2/release-endpoint.py')
        relative = 'tests/release-acceptance/test2/M-native-recovery-a53d8130-r66/'
        directory = SOURCE / 'test2/M-native-recovery-a53d8130-r66'
        files = {relative + p.name: p.read_bytes() for p in directory.iterdir() if p.is_file()}
        before = copy.deepcopy(files)
        plan, capsule = endpoint.render(files, 'a' * 40, 'b' * 40, '/fake/run')
        changed = endpoint.scope(capsule, 'fake_bound_capsule')
        self.assertEqual(changed['SOURCE_COMMIT'], 'a' * 40)
        self.assertEqual(changed['LANE_PLAN_SHA256'], endpoint.sha(plan))
        self.assertEqual(files, before)
        # Fake policy OS records the exact calls; it cannot start any process.
        run = pathlib.Path(self.fresh('runtime')); kit = run / 'tree' / relative
        kit.mkdir(parents=True)
        for name in ('manifest.json', 'prologue.assembled.py', 'exec-prologue.py'):
            (kit / name).write_bytes(files[relative + name])
        calls = []
        class FakeOS:
            def policy(self, raw): calls.append('policy')
            def walk(self, path, leaf): calls.append(('walk', path, leaf))
            def hash_path(self, path, stat): calls.append(('hash', path)); return 'c' * 64
        scope, which = endpoint.scope, endpoint.shutil.which
        endpoint.scope = lambda raw, name: {'OS': FakeOS} if name == 'r116_runtime_guard' else scope(raw, name)
        endpoint.shutil.which = lambda _name, path: '/fake/bun'
        try:
            self.assertEqual(endpoint.guard_bun(str(run), {'path': '/fake/bun', 'sha256': 'c' * 64}, '/fake/path'), '/fake/bun')
            self.assertEqual(calls, ['policy', ('walk', '/fake/bun', False), ('hash', '/fake/bun')])
            for record in ({'path': '/other/bun', 'sha256': 'c' * 64}, {'path': '/fake/bun', 'sha256': 'd' * 64}):
                with self.assertRaises(Exception): endpoint.guard_bun(str(run), record, '/fake/path')
        finally: endpoint.scope, endpoint.shutil.which = scope, which

        # The original authority is dev2's Python (prove.py:7,205); test2's
        # interpreter is independent observed runtime data, not that authority.
        (run / 'context-capsule.py').write_bytes(capsule)
        authorities = {k: {'value': {}} for k in pair.KINDS}
        authorities['interpreter']['value'] = {'path': '/operator/python', 'sha256': bs.sha(b'operator')}
        authorities['socket']['value'] = {'path': '/fake/socket'}
        binding = {'release': {'commit': 'a' * 40, 'tree': 'b' * 40},
                   'endpoint': {'capsuleSha256': bs.sha(capsule), 'profileSha256': bs.sha(plan)},
                   'admission': {'authorities': authorities}}
        runtime = {'interpreter': {'path': '/remote/python', 'sha256': bs.sha(b'remote')}}
        class RemoteOS:
            def policy(self, raw): return {}
            def walk(self, path, leaf): pass
            def identity(self, *args): return runtime
        def fake_scope(raw, name):
            if name == 'r116_r66_prologue':
                return {'OS': RemoteOS, 'CLASSES': ('native_base',), 'qualify': lambda *args: {
                    'outcome': 'CONSISTENT_LOCAL_MATCH_UNADMITTED', 'wrapper_code': None,
                    'calls_made': 16, 'cleanup': 'COMPLETE'}}
            return scope(raw, name)
        validate = endpoint.validate_authorities
        endpoint.scope, endpoint.shutil.which = fake_scope, lambda *args, **kwargs: '/usr/bin/docker'
        endpoint.validate_authorities = lambda b: None
        try:
            self.assertEqual(endpoint.qualify(str(run), binding, '/fake/path', '/fake/home')['runtime'], runtime)
        finally:
            endpoint.scope, endpoint.shutil.which, endpoint.validate_authorities = scope, which, validate

    def test_09b_operator_interpreter_pin_is_local_and_refuses_before_transport(self):
        endpoint = load('controls_operator_endpoint', SOURCE / 'test2/release-endpoint.py')
        calls = []
        pin = {'path': '/operator/python', 'sha256': bs.sha(b'operator')}
        authority = {'authorities': {'interpreter': {'value': pin}}}
        binding = {'admission': authority}
        policy = {'mark': lambda *a: calls.append(('mark', a)),
                  'read_public': lambda path, **kw: (calls.append(('read', str(path), kw)) or (b'operator', None))}
        self.assertEqual(endpoint.validate_operator(binding, policy, '/operator/python'), pin)
        self.assertEqual(calls, [('mark', ('tool', 'python')), ('read', '/operator/python', {'tool': True})])
        original = pair.prepared, pair.doc, pair.validate_gate, pair.load, pair.transport
        scope, realpath = endpoint.scope, endpoint.os.path.realpath
        pair.prepared = lambda p: {'binding': binding}
        pair.doc = lambda p: authority
        pair.validate_gate = lambda *a: authority
        pair.load = lambda *a: endpoint
        pair.transport = lambda *a: calls.append('TRANSPORT')
        endpoint.scope = lambda raw, name: policy
        endpoint.os.path.realpath = lambda path: '/operator/python'
        try:
            self.assertEqual(pair.gate({'binding': binding}, '/fake/decision', 'start'), authority)
            pin['sha256'] = bs.sha(b'changed operator pin')
            with self.assertRaisesRegex(pair.bs.Refused, 'PAIR_OPERATOR_INTERPRETER_PIN'):
                pair.start('/fake/prepared', '/fake/decision', [])
            self.assertNotIn('TRANSPORT', calls)
            pin['sha256'] = bs.sha(b'operator')
            pin['path'] = '/other/python'
            with self.assertRaisesRegex(pair.bs.Refused, 'PAIR_OPERATOR_INTERPRETER_PIN'):
                pair.start('/fake/prepared', '/fake/decision', [])
            self.assertNotIn('TRANSPORT', calls)
        finally:
            pair.prepared, pair.doc, pair.validate_gate, pair.load, pair.transport = original
            endpoint.scope, endpoint.os.path.realpath = scope, realpath

    def test_09c_formation_uses_public_ad_only_and_retains_typed_failure(self):
        from unittest.mock import patch
        calls = []
        class Git:
            argv0 = ['/fake/git']; env = {}
            def ref(self, name): return F
        output = self.fresh('formation')
        actual = ['fake-form']
        decision = {'approved': True, 'source': F, 'version': '0.20.1',
                    'reference': 'OFFLINE FIXTURE MI formation approval',
                    'argv_sha256': bs.sha(('\0'.join(actual) + '\0').encode()),
                    'c_and_test2_concurrent': True,
                    'deferred_gates': ['FULL_UNIT_ON_EXACT_R_TEST2', 'FULL_CI_AND_ONCE_HEAVY_ON_EXACT_R_TEST2']}
        def runner(argv, **kwargs):
            calls.append(argv)
            if 'show-ref' in argv: return subprocess.CompletedProcess(argv, 1)
            if 'fetch' in argv: return subprocess.CompletedProcess(argv, 0, b'', b'')
            self.assertEqual(argv, ['/fake/bun', '--no-env-file', 'tests/release-acceptance/ad-public-check.ts'])
            return subprocess.CompletedProcess(argv, 1, b'PRIVATE stdout', b'AD_PUBLIC_CHECK: HTTP_TIMEOUT\n')
        def document(path):
            return {'state': 'CONFIRMED', 'automatic_retry': False} if path.endswith('submit-result.json') else decision
        with patch.object(pair.pc, 'selected', return_value={'attempt': '/fake/attempt'}), \
             patch.object(pair, 'doc', side_effect=document), \
             patch.object(pair.bs, 'open_source', return_value=(Git(), '/fake/source', {'files': {'package.json': ('100644', b'{"version":"0.20.0"}')}}, {})), \
             patch.object(pair.bs, 'check_prepared'), patch.object(pair, 'load', return_value=type('Phase', (), {'tool': staticmethod(lambda tool: '/fake/' + tool)})), \
             patch.object(pair.subprocess, 'run', side_effect=runner):
            with self.assertRaisesRegex(pair.bs.Refused, 'PAIR_FORMATION_STEP:ad-pinned-recheck'):
                pair.form('/fake/source', F, '/fake/lineage', '/fake/decision', output, actual)
        self.assertEqual(len(calls), 3)
        result = json.loads(pathlib.Path(output, 'ad-pinned-recheck.result.json').read_bytes())
        self.assertEqual((result['exit'], result['passed'], result['failure_code'], result['stderr_line']),
                         (1, False, 'HTTP_TIMEOUT', 'AD_PUBLIC_CHECK: HTTP_TIMEOUT'))
        self.assertEqual(sorted(p.name for p in pathlib.Path(output).iterdir()),
                         ['ad-pinned-recheck.intent.json', 'ad-pinned-recheck.result.json', 'decision.json',
                          'fetch-main.intent.json', 'fetch-main.result.json'])

    def test_09d_actual_formation_public_preflight_order_without_login(self):
        from unittest.mock import patch
        calls = []
        class Git:
            argv0 = ['/fake/git']; env = {}
            def ref(self, name): return F
        output = self.fresh('formation-public')
        actual = ['fake-form']
        decision = {'approved': True, 'source': F, 'version': '0.20.1',
                    'reference': 'OFFLINE FIXTURE MI formation approval',
                    'argv_sha256': bs.sha(('\0'.join(actual) + '\0').encode()),
                    'c_and_test2_concurrent': True,
                    'deferred_gates': ['FULL_UNIT_ON_EXACT_R_TEST2', 'FULL_CI_AND_ONCE_HEAVY_ON_EXACT_R_TEST2']}
        def runner(argv, **kwargs):
            calls.append(argv)
            self.assertNotIn('whoami', argv)
            if 'show-ref' in argv: return subprocess.CompletedProcess(argv, 1)
            if argv == ['/fake/npm', 'config', 'get', 'registry']:
                return subprocess.CompletedProcess(argv, 0, b'https://registry.npmjs.org/\n', b'')
            if argv == ['/fake/npm', 'view', 'claude-slack-channel-bots', 'versions', '--json']:
                return subprocess.CompletedProcess(argv, 0, b'["0.20.0"]', b'')
            # Stop at the first later step; no install or metadata mutation occurs.
            return subprocess.CompletedProcess(argv, 1 if 'install' in argv else 0, b'', b'')
        def document(path):
            return {'state': 'CONFIRMED', 'automatic_retry': False} if path.endswith('submit-result.json') else decision
        with patch.object(pair.pc, 'selected', return_value={'attempt': '/fake/attempt'}), \
             patch.object(pair, 'doc', side_effect=document), \
             patch.object(pair.bs, 'open_source', return_value=(Git(), '/fake/source', {'files': {'package.json': ('100644', b'{"version":"0.20.0"}')}}, {})), \
             patch.object(pair.bs, 'check_prepared'), patch.object(pair, 'load', return_value=type('Phase', (), {'tool': staticmethod(lambda tool: '/fake/' + tool)})), \
             patch.object(pair.subprocess, 'run', side_effect=runner):
            with self.assertRaisesRegex(pair.bs.Refused, 'PAIR_FORMATION_STEP:dependencies'):
                pair.form('/fake/source', F, '/fake/lineage', '/fake/decision', output, actual)
        self.assertEqual(calls, [
            ['/fake/git', 'show-ref', '--verify', '--quiet', 'refs/tags/v0.20.1'],
            ['/usr/bin/git', '-C', '/fake/source', 'fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main'],
            ['/fake/bun', '--no-env-file', 'tests/release-acceptance/ad-public-check.ts'],
            ['/fake/npm', 'config', 'get', 'registry'],
            ['/fake/npm', 'view', 'claude-slack-channel-bots', 'versions', '--json'],
            ['/fake/bun', '--no-env-file', 'install', '--frozen-lockfile', '--ignore-scripts']])
        for name in ('fetch-main', 'ad-pinned-recheck', 'npm-registry', 'npm-unpublished'):
            self.assertTrue(json.loads(pathlib.Path(output, name + '.result.json').read_bytes())['passed'])

    def test_10_canonical_public_store_is_checked_before_path_read(self):
        original = bs.physical
        reads = []
        bs.physical = lambda p: reads.append(p)
        root = '/fake/jobs'; job = fake.JOB
        try:
            for path in ('/outside/' + job, root + '/j20300101000000-abcdef', root + '/' + job + '/../' + job):
                with self.subTest(path=path), self.assertRaises(Exception): bs.public_result_path(path, job, root)
                self.assertEqual(reads, [])
            self.assertEqual(bs.public_result_path(root + '/' + job, job, root), root + '/' + job + '/result.json')
            self.assertEqual(reads, [root + '/' + job])
        finally: bs.physical = original
        loader = fake.load
        def deferred(path, name):
            scope = loader(path, name); scope['retain'] = lambda *_a, **_kw: None; return scope
        fake.load = deferred
        try: a = self.build('public_null')
        finally: fake.load = loader
        result_path = pathlib.Path(a, 'results-1.stdout'); result = json.loads(result_path.read_bytes())
        store = os.path.dirname(result['results_dir'])
        for wrong in (self.fresh('outside-store'), store + '/j20300101000000-abcdef'):
            pathlib.Path(wrong).mkdir()
            planted = pathlib.Path(wrong, 'result.json')
            shutil.copyfile(pathlib.Path(result['results_dir'], 'result.json'), planted)
            changed = dict(result, results_dir=wrong, paths={'build_log': wrong + '/build.log', 'run_log': wrong + '/run.log'})
            result_path.write_text(json.dumps(changed))
            read, opened = bs.read_regular, []
            def spy(path, *args, **kw):
                if path == str(planted): opened.append(path); raise AssertionError('planted public file opened')
                return read(path, *args, **kw)
            bs.read_regular = spy
            try:
                with self.assertRaisesRegex(bs.Refused, 'PUBLIC_RESULT_STORE'): bs.retain(a, job_store_root=store)
                self.assertEqual(opened, [])
                self.assertFalse(pathlib.Path(a, 'retained').exists())
            finally: bs.read_regular = read

    def test_11_formation_command_is_read_only_and_bad_decision_has_no_effect(self):
        import contextlib
        import io
        lineage = self.fresh('formation-c'); pc.select(str(repo), F, lineage)
        self.build(target=lineage + '/bootstrap')
        output = self.fresh('formation-output'); decision = self.fresh('formation-decision.json')
        pathlib.Path(decision).write_text('{"approved":false}\n')
        args = ['--repo', str(repo), '--source', F, '--c-lineage', lineage, '--decision', decision, '--out', output]
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout): pair.main(['formation-command'] + args)
        command = json.loads(stdout.getvalue())
        self.assertEqual(command['state'], 'HELD_NO_FORMATION')
        self.assertFalse(command['decision']['approved'])
        self.assertEqual(command['decision']['argv_sha256'], bs.sha(('\0'.join(command['argv']) + '\0').encode()))
        with self.assertRaises(Exception): pair.form(str(repo), F, lineage, decision, output, command['argv'])
        self.assertFalse(os.path.lexists(output))
        self.assertEqual(git('rev-parse', 'HEAD'), F)

    def test_12_same_admitted_collect_argv_preserves_working_working_terminal(self):
        import io
        import tarfile
        p = {'binding': {'run': 'offline-collect'}, 'directory': '/fake/prepared'}
        root = self.fresh('collect-root'); argv = ['fixed', 'collect', '--out', root]
        original = pair.prepared, pair.gate, pair.transport
        calls = []
        pair.prepared = lambda _path: p
        pair.gate = lambda _p, _a, verb, actual: self.assertEqual(actual, argv) or {'fake': True}
        def transport(_p, _a, verb, output):
            calls.append(verb)
            state = 'working' if len(calls) < 3 else 'export-ready'
            output.write((json.dumps({'run': 'offline-collect', 'state': state, 'phase': 'unit' if state == 'working' else 'complete',
                                      'error': None, 'observedAt': bs.now()}) + '\n').encode())
            if state == 'export-ready':
                with tarfile.open(fileobj=output, mode='w') as archive:
                    raw = b'FAKE public evidence; no REAL credit\n'
                    info = tarfile.TarInfo('fake-evidence.txt'); info.size = len(raw)
                    archive.addfile(info, io.BytesIO(raw))
            return 0
        pair.transport = transport
        before = {}
        try:
            for n in range(1, 4):
                result = pair.collect('/fake', '/fake-admission', root, argv)
                self.assertEqual(result['snapshot'], root + '/snapshot-%04d' % n)
                current = {str(p): p.read_bytes() for p in pathlib.Path(root).rglob('*') if p.is_file()}
                self.assertTrue(all(current[k] == v for k, v in before.items()))
                before = current
            self.assertEqual(calls, ['collect', 'collect', 'collect'])
            self.assertEqual(json.loads(pathlib.Path(root, 'snapshot-0003/status.json').read_bytes())['state'], 'export-ready')
        finally: pair.prepared, pair.gate, pair.transport = original

    def test_13_monitor_history_binds_argv_and_covers_start_stop_without_30_minute_gaps(self):
        import datetime
        start = datetime.datetime(2030, 1, 1, tzinfo=datetime.timezone.utc)
        stamp = lambda minutes: (start + datetime.timedelta(minutes=minutes)).isoformat()
        argv = ['fixed', 'collect', '--out', '/fixed-root']; run = {'run': 'offline-monitor'}
        admission = {'windowStart': stamp(-1), 'windowEnd': stamp(120),
                     'argvSha256': {'collect': bs.sha(('\0'.join(argv) + '\0').encode())}}
        history = [{'intent': {'run': run['run'], 'at': stamp(n), 'argv': argv, 'bindingSha256': 'b', 'admissionSha256': 'a', 'automaticLaunchRetry': False},
                    'status': {'run': run['run'], 'state': 'working' if n < 31 else 'export-ready',
                               'observedAt': stamp(n), 'phase': 'unit' if n < 31 else 'complete', 'error': None}} for n in (0, 10, 31)]
        ev.monitoring_proof(history, run, admission, 'b', 'a', stamp(0), stamp(31))
        for mutate in (lambda h: h[1]['intent'].update(argv=argv + ['planted']),
                       lambda h: h[1]['intent'].update(admissionSha256='other'),
                       lambda h: h[1]['status'].pop('phase'),
                       lambda h: h[-1]['status'].update(observedAt=stamp(20))):
            changed = copy.deepcopy(history); mutate(changed)
            with self.assertRaises(Exception): ev.monitoring_proof(changed, run, admission, 'b', 'a', stamp(0), stamp(31))
        def observations(minutes):
            rows = []
            for n in minutes:
                row = copy.deepcopy(history[-1]); row['intent']['at'] = row['status']['observedAt'] = stamp(n)
                row['status']['state'] = 'working'; rows.append(row)
            rows[-1]['status']['state'] = 'export-ready'
            return rows
        # A three-minute successful run, collected at minute four, passes now.
        ev.monitoring_proof(observations([4]), run, admission, 'b', 'a', stamp(0), stamp(3))
        # Full boundaries and interior, with final collection after retirement.
        ev.monitoring_proof(observations([0, 30, 60, 100]), run, admission, 'b', 'a', stamp(0), stamp(90))
        for times, stop in (([31, 40, 100], 60), ([0, 10, 100], 60), ([0, 20, 51, 100], 60)):
            with self.subTest(times=times), self.assertRaises(Exception):
                ev.monitoring_proof(observations(times), run, admission, 'b', 'a', stamp(0), stamp(stop))


    def test_11_unit_artifact_role_bounds_and_traversal(self):
        calls = []
        original = pair.bs.read_regular
        def bounded(path, limit=bs.JSON_MAX):
            calls.append((path, limit))
            return b'bounded fixture'
        pair.bs.read_regular = bounded
        try:
            for name in ('unit.log', 'unit.xml', 'unit.intent.json', 'unit.exit.json', 'typecheck.intent.json'):
                self.assertEqual(pair.read_unit_artifact('/fixture/evidence', name), b'bounded fixture')
                self.assertEqual(calls[-1], ('/fixture/evidence/' + name,
                    bs.LOG_MAX if name in ('unit.log', 'unit.xml') else bs.JSON_MAX))
            before = list(calls)
            for name in ('../unit.log', '/unit.xml', 'sub/../unit.log', 'unit.log/extra', '', 'other.log'):
                with self.subTest(name=name), self.assertRaises(Exception): pair.read_unit_artifact('/fixture/evidence', name)
            self.assertEqual(calls, before)
        finally: pair.bs.read_regular = original

    def test_14_local_unit_fresh_derivation_preserves_canonical_input(self):
        local = load('controls_local_unit', SOURCE / 'test2/release-unit.py')
        attempt = self.fresh('local-unit')
        binding_file = pathlib.Path(self.fresh('local-binding.json'))
        release = {'commit': F, 'tree': git('rev-parse', F + '^{tree}'), 'version': '0.20.1', 'receiptSha256': 'c' * 64}
        binding_file.write_text(json.dumps({'schema': 'r116-release-pair-binding-v1', 'run': 'offline-unit-fixture', 'release': release}))
        prepared = local.prepare(str(repo), str(binding_file), attempt, base_runner=lambda *_a: 'FROM offline-fixture\n')
        self.assertEqual(prepared['classification'], 'LOCAL_TEST2')
        self.assertIs(prepared['schedulerAuthority'], False)
        original = pathlib.Path(attempt, 'canonical-input/context')
        derived = pathlib.Path(prepared['context'])
        original_seal = pathlib.Path(attempt, 'canonical-input/context-seal.json').read_bytes()
        self.assertEqual(bs.json_bytes(bs.inventory(str(original))), original_seal)
        self.assertEqual(bs.sha(original_seal), prepared['canonicalContextSeal'])
        self.assertEqual(bs.json_bytes(bs.inventory(str(derived))), pathlib.Path(attempt, 'local-context-seal.json').read_bytes())
        self.assertNotEqual(prepared['contextSeal'], prepared['canonicalContextSeal'])
        self.assertEqual((derived / 'unit-entry.py').read_bytes(), local.derived_entry(bs, (original / 'unit-entry.py').read_bytes()))
        changed = {name for name in bs.inventory(str(derived)) if bs.inventory(str(derived))[name] != bs.inventory(str(original)).get(name)}
        self.assertEqual(changed, {'unit-entry.py', 'Dockerfile', 'local-unit-binding.json'})
        _g, _t, source, closure = bs.open_source(str(repo), F, os.environ['HOME'])
        bs.check_prepared(str(original.parent), source, closure, {})
        frozen = {str(p): p.read_bytes() for p in pathlib.Path(attempt).rglob('*') if p.is_file()}
        with self.assertRaises(Exception): local.prepare(str(repo), str(binding_file), attempt)
        self.assertEqual(frozen, {str(p): p.read_bytes() for p in pathlib.Path(attempt).rglob('*') if p.is_file()})

    def test_15_local_reporter_keeps_all_command_vectors_and_exports_actual_artifacts(self):
        local = load('controls_local_reporter', SOURCE / 'test2/release-unit.py')
        original = (SOURCE / 'bootstrap/templates/unit-entry.py').read_bytes()
        derived = local.derived_entry(bs, original)
        # Exact inverse proves the unchanged main/guard/role/cleanup, and the
        # command lists are evaluated independently from both actual ASTs.
        self.assertEqual(derived.decode().replace(local.REPORTER, '').replace(
            'codes.append(run_reported(command,env,root))', 'codes.append(subprocess.run(command,env=env).returncode)'), original.decode())
        root = pathlib.Path(self.fresh('entry-scratch')); root.mkdir()
        class Scratch:
            # Virtual /out role paths, backed only by this test's private root.
            def __init__(self, real, virtual): self.real, self.virtual = real, virtual
            def __truediv__(self, child): return Scratch(self.real / child, self.virtual / child)
            def __str__(self): return str(self.virtual)
            def __getattr__(self, name): return getattr(self.real, name)
        scratch = Scratch(root, pathlib.Path('/out/cscb-unit-offline-fixture'))
        output = pathlib.Path(self.fresh('entry-output')); output.mkdir()
        release = {'commit': 'a' * 40, 'tree': 'b' * 40, 'version': '0.20.1'}
        binding = output / 'binding.json'; binding.write_text(json.dumps({'release': release}))
        expected = output / 'expected.json'; expected.write_text(json.dumps({k: release[k] for k in ('commit', 'tree')}))
        scope = {'__name__': 'offline_reporter_fixture'}
        exec(compile(derived, 'derived-unit-entry.py', 'exec'), scope)
        real_path = pathlib.Path
        scope['Path'] = lambda p: {'/out': output, '/opt/local-unit-binding.json': binding,
                                 '/opt/expected-source.json': expected}.get(str(p), real_path(p))
        def commands(raw):
            tree = ast.parse(raw)
            main = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'main')
            loop = next(n for n in ast.walk(main) if isinstance(n, ast.For) and isinstance(n.target, ast.Name) and n.target.id == 'command')
            return eval(compile(ast.Expression(loop.iter), '<command-vectors>', 'eval'), {'root': scratch, 'str': str})
        argv = commands(original)
        self.assertEqual(commands(derived), argv)
        self.assertEqual([row[:4] for row in argv], [['bun', '--no-env-file', 'run', 'typecheck'],
            ['bun', '--no-env-file', 'run', 'check:mocks'], ['bun', '--no-env-file', 'test', '--reporter=junit']])
        calls = []
        from types import SimpleNamespace
        xml = b'<testsuites name="bun test" tests="1" failures="0" skipped="0"><testsuite file="tests/example.test.ts" tests="1" failures="0" skipped="0"><testcase name="fixture"/></testsuite></testsuites>'
        def run(command, **kw):
            calls.append((command, kw['env']))
            kw['stdout'].write(b'(pass) fixture\n')
            if command[2] == 'test': (root / 'junit.xml').write_bytes(xml)
            return SimpleNamespace(returncode=0)
        scope['subprocess'] = SimpleNamespace(run=run, STDOUT=subprocess.STDOUT)
        env = scope['child_environment'](scratch)
        for command in argv: self.assertEqual(scope['run_reported'](command, env, scratch), 0)
        self.assertEqual([c[0] for c in calls], argv)
        self.assertTrue(all(c[1] == env for c in calls))
        self.assertEqual((output / 'unit.xml').read_bytes(), xml)
        proof = ev.unit_proof(lambda name: (output / name).read_bytes(), {'tests/example.test.ts': {}}, {'skip_titles': []})
        self.assertEqual(proof['classification'], 'UNFILTERED_FULL_UNIT')
        self.assertEqual(proof['tests'], 1)
        for name in ('unit', 'typecheck', 'mock-guard'):
            self.assertEqual(json.loads((output / (name + '.exit.json')).read_bytes()), {'code': 0})
            self.assertEqual(json.loads((output / (name + '.intent.json')).read_bytes())['release'], release)
        shutil.rmtree(root)
        self.assertEqual((output / 'unit.xml').read_bytes(), xml)

    def test_16_local_unit_reader_binds_source_recipes_and_owned_custody(self):
        # Real preparation/derivation and reader, with a fake base and invented
        # custody data only. No Docker, scheduler or combined acceptance call.
        local = load('controls_local_reader', SOURCE / 'test2/release-unit.py')
        attempt = self.fresh('local-reader')
        binding_file = pathlib.Path(self.fresh('reader-binding.json'))
        release = {'commit': F, 'tree': git('rev-parse', F + '^{tree}'), 'version': '0.20.1', 'receiptSha256': 'c' * 64}
        binding = {'schema': 'r116-release-pair-binding-v1', 'run': 'offline-unit-fixture', 'release': release}
        binding_file.write_text(json.dumps(binding))
        context = local.prepare(str(repo), str(binding_file), attempt, base_runner=lambda *_a: 'FROM offline-fixture\n')
        canonical_dir = pathlib.Path(attempt, 'canonical-input')
        canonical = json.loads((canonical_dir / 'prepared.json').read_bytes())
        original = json.loads((canonical_dir / 'context-seal.json').read_bytes())
        derived = json.loads(pathlib.Path(attempt, 'local-context-seal.json').read_bytes())
        evidence = pathlib.Path(self.fresh('local-reader-evidence')); evidence.mkdir()
        files = {
            'unit-context.json': bs.json_bytes(context),
            'unit-context-seal.json': bs.json_bytes(derived),
            'unit-canonical-prepared.json': bs.json_bytes(canonical),
            'unit-canonical-context-seal.json': bs.json_bytes(original),
            'unit-canonical-Dockerfile': (canonical_dir / 'context/Dockerfile').read_bytes(),
            'unit-local-Dockerfile': pathlib.Path(context['context'], 'Dockerfile').read_bytes()}
        image, container, name = 'sha256:' + 'd' * 64, 'e' * 64, 'cscb-ci-unit-' + binding['run']
        cleanup = {'name': name, 'id': container, 'state': 'removed'}
        proof = {'classification': 'LOCAL_TEST2', 'schedulerAuthority': False, 'host': pair.HOST,
                 'run': binding['run'], 'release': release, 'complete': True, 'network': 'none',
                 'contextSeal': context['contextSeal'], 'canonicalContextSeal': context['canonicalContextSeal'],
                 'imageId': image, 'containerId': container, 'containerName': name, 'cleanup': cleanup}
        docs = {'unit-provenance.json': proof,
                'unit-image.json': {'run': binding['run'], 'id': image, 'contextSeal': context['contextSeal']},
                'unit-container.json': {'run': binding['run'], 'name': name, 'kind': 'unit', 'id': container,
                                        'image': image, 'contextSeal': context['contextSeal']},
                'unit-cleanup.json': {'run': binding['run'], 'container': cleanup},
                'unit-build-provenance.json': {'kind': 'REAL_BUILD_PUBLIC_CORE_AND_ACTUAL_BYTES',
                    'source': canonical['source'], 'binding': {'packet_seal': canonical['packet_seal']}}}
        files.update({name: bs.json_bytes(value) for name, value in docs.items()})
        for name, raw in files.items(): (evidence / name).write_bytes(raw)
        _g, _t, source, _c = bs.open_source(str(repo), F, os.environ['HOME'])
        source_map = bs.source_manifest(source)
        entry = (SOURCE / 'bootstrap/templates/unit-entry.py').read_bytes()
        check = lambda: pair.local_unit_proof(str(evidence), binding, source_map, entry)
        self.assertEqual(check(), proof)
        self.assertEqual(files['unit-local-Dockerfile'], local.derived_recipe(bs, files['unit-canonical-Dockerfile']))
        # Re-seal all public references so these negatives cannot merely fail a
        # hash check: the reader must reject the forbidden recipe derivation.
        for mutation in ('other-CMD', 'mode', 'prologue'):
            with self.subTest(mutation=mutation):
                for name, raw in files.items(): (evidence / name).write_bytes(raw)
                changed = copy.deepcopy(derived)
                recipe = files['unit-local-Dockerfile']
                if mutation == 'other-CMD': recipe = recipe.replace(b'CMD ["all"]', b'CMD ["one-test"]')
                if mutation == 'prologue': recipe = recipe.replace(b'RUN python3 -I -B /opt/mi/unit-role.py', b'RUN true # bypass role')
                (evidence / 'unit-local-Dockerfile').write_bytes(recipe)
                changed['Dockerfile'].update(bytes=len(recipe), sha256=bs.sha(recipe))
                if mutation == 'mode': changed['Dockerfile']['mode'] = 0o755
                seal = bs.json_bytes(changed); (evidence / 'unit-context-seal.json').write_bytes(seal)
                for name in ('unit-context.json', 'unit-provenance.json', 'unit-image.json', 'unit-container.json'):
                    value = json.loads(files[name]); value['contextSeal'] = bs.sha(seal)
                    (evidence / name).write_bytes(bs.json_bytes(value))
                with self.assertRaisesRegex(Exception, 'PAIR_LOCAL_UNIT_RECIPE'): check()
        for name, raw in files.items(): (evidence / name).write_bytes(raw)
        for name, field, value, refusal in (
            ('unit-provenance.json', 'host', 'dev2', 'PAIR_LOCAL_UNIT_PROVENANCE'),
            ('unit-provenance.json', 'schedulerAuthority', True, 'PAIR_LOCAL_UNIT_PROVENANCE'),
            ('unit-container.json', 'id', 'f' * 64, 'PAIR_LOCAL_UNIT_CUSTODY'),
            ('unit-build-provenance.json', 'kind', 'FAKE_DEPENDENCIES', 'PAIR_LOCAL_UNIT_BUILD')):
            with self.subTest(field=field):
                changed = json.loads(files[name]); changed[field] = value
                (evidence / name).write_bytes(bs.json_bytes(changed))
                with self.assertRaisesRegex(Exception, refusal): check()
                (evidence / name).write_bytes(files[name])

    def test_17_local_base_generation_keeps_the_qualified_tuple(self):
        local = load('controls_local_base', SOURCE / 'test2/release-unit.py')
        from types import SimpleNamespace
        inherited = {'HOME': '/fake/qualified-home', 'PATH': '/fake/qualified-path', 'TMPDIR': '/fake/qualified-temp',
                     'CI_ANTHROPIC_API_KEY': 'offline-secret-never-forwarded'}
        local.os = SimpleNamespace(environ=inherited, path=os.path)
        calls = []
        def run(argv, **kw):
            calls.append((argv, kw)); return SimpleNamespace(returncode=0, stdout=b'FROM offline-fixture\n')
        self.assertEqual(local.qualified_base('/fake/attempt', '/fake/source', runner=run), 'FROM offline-fixture\n')
        self.assertEqual(calls[0][0], ['bun', '--no-env-file', '/fake/attempt/generate-base.ts', '/fake/source'])
        self.assertEqual(calls[0][1]['env'], {k: v for k, v in inherited.items() if k != 'CI_ANTHROPIC_API_KEY'}
                         | {'LANG': 'C.UTF-8', 'LC_ALL': 'C.UTF-8'})

    def test_18_actual_reference_gates_preserve_named_ids_and_reject_digests(self):
        from datetime import datetime, timedelta, timezone
        remote = load('controls_reference_remote', SOURCE / 'test2/release-pair-remote.py')
        moment = datetime.now(timezone.utc)
        vector = ['offline-command']; fingerprint = bs.sha(('\0'.join(vector) + '\0').encode())
        b = {'schema': 'r116-release-pair-binding-v1', 'run': 'offline-ref-fixture', 'source': {'commit': F},
             'release': {'commit': F}, 'c': {'job': 'offline-fixture'}, 'pack': {'sha256': 'b' * 64},
             'endpoint': {'profileSha256': 'c' * 64}}
        a = {'reference': 'OFFLINE FIXTURE MI approval/record-7',
             'windowStart': (moment - timedelta(minutes=1)).isoformat(),
             'windowEnd': (moment + timedelta(minutes=10)).isoformat(), 'recoveryAfterWindowEnd': False,
             'argvSha256': {verb: fingerprint for verb in ('prepare', 'start', 'collect', 'stop')},
             'cost': {'owner': 'pgm', 'monitorReference': 'OFFLINE FIXTURE pgm account/monitor-9',
                      'hourlyStopUsd': 30, 'accountWindowMinutes': 30},
             'context': {'callLimit': 16, 'timeoutMs': 2000, 'outputBytes': 4096, 'automaticRetry': False}}
        endpoint = load('controls_reference_endpoint', SOURCE / 'test2/release-endpoint.py')
        values = {'semantics': dict.fromkeys(endpoint.SEMANTICS, True) | {'profileSha256': 'c' * 64,
                      'sourceCommit': F, 'client_version': 'offline'},
                  'current_facts': {'client_version': 'offline', 'client_sha256': 'd' * 64, 'socket': '/offline/socket',
                                    'run_bound': True, 'run': b['run']},
                  'client': {'path': '/usr/bin/docker', 'package': 'offline', 'version': 'offline', 'sha256': 'd' * 64},
                  'socket': {'path': '/offline/socket'}, 'interpreter': {'path': '/offline/python'},
                  'capsule_trust': {k: {'offline': True} for k in endpoint.TRUST}}
        def reseal(admission):
            records = dict(values)
            records['admission'] = {'profile': 'release-pair', **{k: b[k] for k in ('run', 'source', 'release', 'c', 'pack')},
                **{k: admission[k] for k in ('reference', 'windowStart', 'windowEnd', 'recoveryAfterWindowEnd', 'argvSha256')}}
            admission['authorities'] = {k: {'state': 'SEALED', 'value': v,
                'recordSha256': bs.sha(json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode())}
                for k, v in records.items()}
            return admission
        def check(admission):
            self.assertEqual(pair.validate_gate({'binding': b}, admission, 'start', vector, moment), admission)
            remote.admit(dict(b, admission=admission), 'start')
        reseal(a); check(a)
        future = copy.deepcopy(a)
        future['windowStart'] = (moment + timedelta(minutes=1)).isoformat()
        reseal(future)
        # Exercise the actual data-only dispatch, not a synthetic preparation PASS.
        from unittest.mock import patch
        from contextlib import redirect_stdout
        from io import StringIO
        actual = sys.orig_argv
        for verb in ('prepare', 'start'):
            future['argvSha256'][verb] = bs.sha(('\0'.join(actual) + '\0').encode())
        reseal(future)
        with patch.object(pair, 'prepared', return_value={'binding': b}), \
             patch.object(pair, 'doc', return_value=future), \
             patch.object(pair, 'load', return_value=endpoint), \
             patch.object(endpoint, 'guard_operator'), patch.object(pair, 'transport') as transport_call:
            output = StringIO()
            with redirect_stdout(output):
                pair.main(['prepare', '--prepared', '/fake/prepared', '--admission', '/fake/admission'])
            self.assertEqual(json.loads(output.getvalue()), {'state': 'PREPARED_CHECKED_NO_NATIVE_EFFECT'})
            with self.assertRaisesRegex(pair.bs.Refused, 'PAIR_WINDOW'):
                pair.start('/fake/prepared', '/fake/admission', actual)
            transport_call.assert_not_called()
        # The direct validator controls below use the original explicit vector.
        future['argvSha256'] = dict(a['argvSha256'])
        reseal(future)
        transport = pair.transport
        effects = []
        pair.transport = lambda *args: effects.append(args)
        try:
            self.assertEqual(pair.validate_gate({'binding': b}, future, 'prepare', vector, moment), future)
            with self.assertRaisesRegex(pair.bs.Refused, 'PAIR_WINDOW'):
                pair.validate_gate({'binding': b}, future, 'start', vector, moment)
            self.assertEqual(effects, [])
            expired = copy.deepcopy(a)
            expired['windowStart'] = (moment - timedelta(minutes=2)).isoformat()
            expired['windowEnd'] = moment.isoformat()
            expired['recoveryAfterWindowEnd'] = True
            reseal(expired)
            with self.assertRaisesRegex(pair.bs.Refused, 'PAIR_WINDOW'):
                pair.validate_gate({'binding': b}, expired, 'prepare', vector, moment)
            for verb in ('collect', 'stop'):
                self.assertEqual(pair.validate_gate({'binding': b}, expired, verb, vector, moment), expired)
        finally:
            pair.transport = transport
        self.assertEqual(a['authorities']['admission']['value']['reference'], a['reference'])
        decision = {'approved': True, 'source': F, 'version': '0.20.1', 'reference': a['reference'],
                    'argv_sha256': fingerprint, 'c_and_test2_concurrent': True,
                    'deferred_gates': ['FULL_UNIT_ON_EXACT_R_TEST2', 'FULL_CI_AND_ONCE_HEAVY_ON_EXACT_R_TEST2']}
        self.assertEqual(pair.validate_formation_decision(decision, F, vector), decision)
        for value in (None, '', ' ', ' padded', 'padded ', 'two\nlines', 'two\rlines', 'nul\0record',
                      'a' * 40, 'b' * 64, 'C' * 64, 'x' * 1025, 'é' * 513):
            for field in ('reference', 'monitorReference'):
                with self.subTest(field=field, value=value):
                    changed = copy.deepcopy(a)
                    if field == 'reference': changed['reference'] = value
                    else: changed['cost']['monitorReference'] = value
                    reseal(changed)
                    with self.assertRaises(Exception): pair.validate_gate({'binding': b}, changed, 'start', vector, moment)
                    with self.assertRaises(Exception): remote.admit(dict(b, admission=changed), 'start')
            changed = dict(decision, reference=value)
            with self.assertRaisesRegex(Exception, 'PAIR_FORMATION_DECISION'):
                pair.validate_formation_decision(changed, F, vector)
        for field in ('argvSha256', 'recordSha256'):
            changed = copy.deepcopy(a)
            if field == 'argvSha256': changed[field]['collect'] = 'OFFLINE named record'; reseal(changed)
            else: changed['authorities']['admission'][field] = 'OFFLINE named record'
            with self.assertRaises(Exception): pair.validate_gate({'binding': b}, changed, 'start', vector, moment)
            with self.assertRaises(Exception): remote.admit(dict(b, admission=changed), 'start')
        with self.assertRaisesRegex(Exception, 'PAIR_FORMATION_DECISION'):
            pair.validate_formation_decision(dict(decision, argv_sha256='OFFLINE named record'), F, vector)


    def test_20_terminal_cleanup_must_finish_inside_the_admitted_window(self):
        import datetime
        origin = datetime.datetime(2030, 1, 1, tzinfo=datetime.timezone.utc)
        stamp = lambda minutes: (origin + datetime.timedelta(minutes=minutes)).isoformat()
        argv = ['fixed', 'collect', '--out', '/owned/snapshots']
        admission = {'windowStart': stamp(0), 'windowEnd': stamp(60),
                     'argvSha256': {'collect': bs.sha(('\0'.join(argv) + '\0').encode())}}
        def rows(minutes):
            return [{'intent': {'run': 'offline-window', 'at': stamp(n), 'argv': argv,
                               'bindingSha256': 'b', 'admissionSha256': 'a', 'automaticLaunchRetry': False},
                     'status': {'run': 'offline-window', 'state': 'export-ready' if i == len(minutes) - 1 else 'working',
                                'observedAt': stamp(n), 'phase': 'complete', 'error': None}}
                    for i, n in enumerate(minutes)]
        # Collection may follow expiry; actual work and closing cleanup may not.
        history = rows([1, 30, 61])
        ev.monitoring_proof(history, {'run': 'offline-window'}, admission, 'b', 'a', stamp(1), stamp(59))
        for first, last in ((-1, 30), (1, 60), (1, 61)):
            with self.subTest(first=first, last=last), self.assertRaisesRegex(ValueError, 'PAIR_RUN_OUTSIDE_WINDOW'):
                ev.monitoring_proof(history, {'run': 'offline-window'}, admission, 'b', 'a', stamp(first), stamp(last))


if __name__ == '__main__': unittest.main(verbosity=2)
