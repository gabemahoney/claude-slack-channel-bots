#!/usr/bin/python3
"""Inert fixture harness for mi-phase.py (test-only; never an MI route).

Usage: mi-phase-fixture.py DRIVER WORK SCENARIO

Loads the real driver without running its __main__, rebinds only its location constants (WT, MAIN, B,
RECORDS, FETCH, FORMATION, PATCH, the guide User-OK path and the reviewed README/patch digests) to throwaway
Git repos under WORK: a bare ``origin.git``, a ``main`` checkout and a ``wt`` worktree on b.ptr. Real
/usr/bin/git performs every commit, fast-forward, push (to the local bare repo only) and tag; npm and bun are
FAKE children that print a chosen answer and exit with a chosen status. Earlier phases a scenario does not exercise are seeded as passing
records marked FIXTURE. The fixture base pins agent-director in package.json and bun.lock and the b.ptr worktree holds
an ignored installed client manifest at that version; no install or client runs. Prints one JSON document of observed
facts for the calling test to compare.
"""
import contextlib
import hashlib
import io
import json
import os
import subprocess
import sys

DRIVER, WORK, SCENARIO = sys.argv[1:4]
GIT = '/usr/bin/git'
TRAILER = 'Co-authored-by: Codex <noreply@openai.com>'
ORIGIN, MAIN, WT, B = (os.path.join(WORK, n) for n in ('origin.git', 'main', 'wt', 'B'))
README_NEW = b'fixture README reviewed bytes\n'
GUIDE_OLD = b'line one\nline two\nline three\n'
PATCH = b'--- a/docs/testing-guide.md\n+++ b/docs/testing-guide.md\n@@ -1,3 +1,3 @@\n line one\n-line two\n+line two changed\n line three\n'
KIT = {'tests/release-acceptance/a.py': (b'print(1)\n', 0o644), 'tests/release-acceptance/run.sh': (b'#!/bin/sh\n', 0o755),
       'tests/test2-acceptance.test.ts': (b'// a\n', 0o644), 'tests/test2-generate-bindings.test.ts': (b'// g\n', 0o644),
       'tests/test2-bootstrap.test.ts': (b'// b\n', 0o644), 'tests/release-acceptance/test2/README.md': (b'# test2\n', 0o644)}
AD_PIN = '0.9.0'
AD_INSTALLED = 'node_modules/agent-director/package.json'
HELPER = 'scripts/sched-lanes/collab1-part.ts'
HELPER_OLD = b'// helper before\n'
HELPER_NEW = b'// helper with supplied suffix seam\n'
SCHED_TEST = 'tests/sched-lanes.test.ts'
SCHED_TEST_OLD = b'// sched-lanes tests before\n'
SCHED_TEST_NEW = b'// sched-lanes tests with supplied suffix controls\n'
OTHER_TEST = 'tests/other.test.ts'
PRE_BOOT = ['pre-' + v for v in ('render', 'prepare', 'check-prepared', 'submit', 'wait', 'status', 'results', 'retain',
                                  'validate')]


def sh(*argv, ok=True):
    done = subprocess.run(list(argv), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    if ok and done.returncode != 0:
        raise SystemExit('FIXTURE_COMMAND_FAILED %s %s' % (argv[:4], done.stderr.decode('utf-8', 'replace')[:300]))
    return done.stdout.decode('utf-8', 'replace').strip()


def g(repo, *args, ok=True):
    return sh(GIT, '-C', repo, *args, ok=ok)


def package_json(version, ad=AD_PIN):
    deps = '' if ad is None else ',\n  "dependencies": {\n    "agent-director": "%s"\n  }' % ad
    return ('{\n  "name": "fixture",\n  "version": "%s"%s\n}\n' % (version, deps)).encode()


def bun_lock(workspace=AD_PIN, resolved=AD_PIN):
    """A bun.lock in bun's text format (JSON with trailing commas) pinning agent-director."""
    lines = ['{', '  "lockfileVersion": 1,', '  "workspaces": {', '    "": {', '      "name": "fixture",',
             '      "dependencies": {']
    if workspace is not None:
        lines.append('        "agent-director": "%s",' % workspace)
    lines += ['      },', '    },', '  },', '  "packages": {']
    if resolved is not None:
        lines.append('    "agent-director": ["agent-director@%s", "", {}, "sha512-fixture"],' % resolved)
    lines += ['  }', '}', '']
    return '\n'.join(lines).encode()


def installed(version=AD_PIN, name='agent-director'):
    put(WT + '/' + AD_INSTALLED, json.dumps({'name': name, 'version': version}).encode())


def put(path, raw, mode=0o644):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'wb') as handle:
        handle.write(raw)
    os.chmod(path, mode)


def fixture_commit(repo, message):
    g(repo, 'add', '-A')
    g(repo, 'commit', '-q', '-m', message + '\n\n' + TRAILER)
    return g(repo, 'rev-parse', 'HEAD')


def setup():
    os.makedirs(B)
    g(WORK, 'init', '-q', '--bare', '-b', 'main', ORIGIN)
    g(WORK, 'init', '-q', '-b', 'main', MAIN)
    for key, value in (('user.name', 'Fixture'), ('user.email', 'test@example.invalid'), ('commit.gpgsign', 'false'),
                       ('tag.gpgsign', 'false')):
        g(MAIN, 'config', key, value)
    put(MAIN + '/README.md', b'old README\n')
    put(MAIN + '/package.json', package_json('0.20.0'))
    put(MAIN + '/CHANGELOG.md', b'## Unreleased\n\n- note\n')
    put(MAIN + '/bun.lock', bun_lock())
    put(MAIN + '/.gitignore', b'node_modules/\n')
    put(MAIN + '/docs/testing-guide.md', GUIDE_OLD)
    put(MAIN + '/' + HELPER, HELPER_OLD)
    put(MAIN + '/' + SCHED_TEST, SCHED_TEST_OLD)
    put(MAIN + '/' + OTHER_TEST, b'// other tracked test\n')
    base = fixture_commit(MAIN, 'Fixture base')
    g(MAIN, 'remote', 'add', 'origin', ORIGIN)
    g(MAIN, 'push', '-q', 'origin', 'refs/heads/main:refs/heads/main')
    g(MAIN, 'worktree', 'add', '-q', '-b', 'b.ptr', WT, base)
    put(WT + '/README.md', README_NEW)
    put(WT + '/' + HELPER, HELPER_NEW)
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW)
    for path, (raw, mode) in KIT.items():
        put(os.path.join(WT, path), raw, mode)
    installed()
    put(B + '/guide.patch', PATCH)
    put(B + '/user-ok.json', json.dumps({'user_ok': {'patch_sha256': sha(PATCH), 'reference': 'fixture-user-ok-1'}}).encode())
    return base


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


scope = {'__name__': 'mi_phase_fixture', '__file__': DRIVER}
exec(compile(open(DRIVER, 'rb').read(), DRIVER, 'exec'), scope)
BASE = setup()
FAKE_NPM = B + '/fake-npm'
scope.update(WT=WT, MAIN=MAIN, B=B, RA=os.path.dirname(os.path.realpath(DRIVER)), RECORDS=B + '/R-phases',
             FETCH=[GIT, '-C', WT, 'fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main'],
             FORMATION=B + '/R-formation-receipt.json', PATCH=B + '/guide.patch', README_SHA256=sha(README_NEW),
             PATCH_SHA256=sha(PATCH), HELPER_SHA256=sha(HELPER_NEW), SCHED_TEST_SHA256=sha(SCHED_TEST_NEW), DECISIONS=dict(scope['DECISIONS'], user_ok_guide=B + '/user-ok.json'),
             tool=lambda name: B + '/fake-' + name)
scope['MESSAGES'] = scope['RA'] + '/commit-messages/'
AD_LINE = b"SR-2.5 (preflight): host agent-director 0.9.0 at /fixture/agent-director meets the agent-director client's minimum 0.9.0.\n"


def answer(name, raw, code, err=b''):
    """A FAKE child for tool(name): prints the chosen stdout and stderr and exits with the chosen status."""
    put(B + '/' + name + '-answer', raw)
    put(B + '/' + name + '-stderr', err)
    put(B + '/fake-' + name, ('#!/usr/bin/python3 -I\nimport sys\nsys.stdout.buffer.write(open(%r, "rb").read())\n'
                              'sys.stderr.buffer.write(open(%r, "rb").read())\nsys.exit(%d)\n'
                              % (B + '/' + name + '-answer', B + '/' + name + '-stderr', code)).encode(), 0o755)


def npm_answer(raw, code):
    answer('npm', raw, code)


def records(path=None):
    path = path or scope['RECORDS']
    return sorted(os.listdir(path)) if os.path.isdir(path) else []


def use_records(tag):
    scope['RECORDS'] = B + '/R-phases-' + tag


def seed(name, derived=None, terminal=None, ok=True, result=True):
    os.makedirs(scope['RECORDS'], exist_ok=True)
    record = name if terminal is None else name + '.1'
    put(os.path.join(scope['RECORDS'], record + '.intent.json'), json.dumps({'phase': name, 'seeded': 'FIXTURE'}).encode())
    if result:
        doc = {'phase': name, 'record': record, 'ok': ok, 'derived': derived or {}, 'seeded': 'FIXTURE'}
        if terminal is not None:
            doc['terminal'] = terminal
        put(os.path.join(scope['RECORDS'], record + '.result.json'), json.dumps(doc).encode())


def seed_before(target, derived):
    """Seed every phase before target that has no record yet, as passing FIXTURE records."""
    for name in scope['ORDER'][:scope['ORDER'].index(target)]:
        if not any(r.split('.')[0] == name for r in records()):
            seed(name, derived.get(name), True if scope['PHASES'][name]['repeat'] else None)


def phase(name):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        code = scope['main']([name])
    doc = json.loads(out.getvalue().strip().splitlines()[-1])
    return {'exit': code, 'state': doc.get('state'), 'ok': doc.get('ok'), 'code': doc.get('code')}


def result(name):
    with open(os.path.join(scope['RECORDS'], name + '.result.json')) as handle:
        return json.load(handle)


def intent_first(name):
    """The intent exists and was durably written no later than the result."""
    folder = scope['RECORDS']
    intent, done = (os.stat(os.path.join(folder, name + kind)).st_mtime_ns for kind in ('.intent.json', '.result.json'))
    return intent <= done


def head(repo, ref='HEAD'):
    return g(repo, 'rev-parse', '--verify', '--quiet', ref, ok=False)


ORIGIN_SEEN = {}


def drive(until):
    """Run the real happy route from the start up to (not including) phase ``until``."""
    sel = BASE
    steps = ['fetch-main', 'select-main', 'guide-apply', 'guide-commit', 'ff-bptr', 'readme-commit', 'kit-stage', 'kit-commit',
             'candidate-p', 'npm-unpublished'] + PRE_BOOT + ['main-guard', 'local-main', 'push-main', 'main-verify', 'npm-auth',
                                                             'npm-registry', 'bun-whoami', 'host-ad', 'release-version',
                                                             'release-changelog', 'release-stage', 'release-commit', 'release-tag']
    seen = {}
    for name in steps:
        if name == until:
            break
        if name == 'select-main':
            seed(name, {'SEL': sel})
            continue
        if name in PRE_BOOT:
            seed(name, None, True if name == 'pre-wait' else None)
            continue
        if name in ('release-version', 'release-changelog'):
            if name == 'release-version':
                put(WT + '/package.json', package_json('0.20.1'))
                put(WT + '/CHANGELOG.md', b'## Unreleased\n\n---\n\n## 0.20.1 (2030-01-01)\n\n- note\n')
            seed(name)
            continue
        if name == 'npm-unpublished':
            npm_answer(b'["0.19.0","0.20.0"]\n', 0)
        if name == 'npm-auth':
            npm_answer(b'fixture-maintainer\n', 0)
        if name == 'npm-registry':
            npm_answer(b'https://registry.npmjs.org/\n', 0)
        if name == 'bun-whoami':
            answer('bun', b'fixture-maintainer\n', 0)
        if name == 'host-ad':
            answer('bun', AD_LINE, 0, b'SR-2.5 (preflight) NOTE fixture\n')
        seen[name] = phase(name)
        ORIGIN_SEEN[name] = [head(ORIGIN, 'refs/heads/main'), head(MAIN, 'refs/heads/main')]
    return seen


def happy():
    seen = drive(None)
    real = [n for n in seen]
    p = result('candidate-p')['derived']['P']
    guide = result('guide-commit')['derived']['G']
    readme = result('readme-commit')['derived']['readme_commit']
    release = result('release-tag')['derived']['R']
    role = {BASE: 'SEL', guide: 'G', p: 'P'}
    gates = ('main-verify', 'npm-auth', 'npm-registry', 'bun-whoami', 'host-ad')
    gate_pre = [json.load(open(os.path.join(scope['RECORDS'], n + '.intent.json')))['pre'] for n in gates[1:]]
    return {'phases': {n: [seen[n]['exit'], seen[n]['ok']] for n in real},
            'chain': [head(WT, p + '^') == readme, head(WT, readme + '^') == guide, head(WT, guide + '^') == BASE,
                      g(WT, 'rev-list', '--count', '--merges', BASE + '..' + p)],
            'guide_delta': g(WT, 'diff', '--name-status', BASE, guide),
            'refs_after': {n: [role.get(c, 'OTHER') for c in ORIGIN_SEEN[n]] for n in real},
            'gates': [n for n in real if n in gates] == list(gates) and all(pre['P'] == pre['origin_main'] == p for pre in gate_pre),
            'intent_first': all(intent_first(n) for n in real),
            'kit_frozen': len(json.load(open(os.path.join(scope['RECORDS'], 'kit-stage.intent.json')))['pre']['expected_kit']),
            'kit_modes': sorted(e[0] for e in json.load(open(os.path.join(scope['RECORDS'], 'kit-stage.intent.json')))['pre']['expected_kit']),
            'tracked_frozen': [t[4] for t in json.load(open(os.path.join(scope['RECORDS'], 'kit-stage.intent.json')))['pre']['expected_tracked']],
            'helper_in_kit_commit': g(WT, 'diff', '--name-status', p + '^', p, '--', 'scripts'),
            'helper_not_in_readme_commit': g(WT, 'diff', '--name-status', p + '^^', p + '^', '--', 'scripts') == '',
            'sched_test_in_kit_commit': g(WT, 'diff', '--name-status', p + '^', p, '--', SCHED_TEST),
            'sched_test_not_in_readme_commit': g(WT, 'diff', '--name-status', p + '^^', p + '^', '--', SCHED_TEST) == '',
            'guide_frozen': sorted(json.load(open(os.path.join(scope['RECORDS'], 'guide-apply.intent.json')))['pre']['guide']),
            'p_parent_count': g(WT, 'rev-list', '--count', BASE + '..' + p),
            'local_main_is_p': head(MAIN) == p, 'origin_main_is_p': g(ORIGIN, 'rev-parse', 'refs/heads/main') == p,
            'release_parent_is_p': head(WT, release + '^') == p, 'tag_kind': g(WT, 'cat-file', '-t', 'refs/tags/v0.20.1'),
            'tag_commit_is_release': head(WT, 'refs/tags/v0.20.1^{commit}') == release,
            'origin_has_no_tag': g(ORIGIN, 'tag', '--list') == '', 'npm': result('npm-unpublished')['derived'],
            'messages_trailer': all(g(WT, 'log', '-1', '--format=%B', c).endswith(TRAILER)
                                    for c in (p, p + '^', p + '^^', release))}


def npm_pure():
    check = scope['npm_versions_absent']
    cases = {'absent': (0, b'["0.19.0","0.20.0"]\n'), 'present': (0, b'["0.20.0","0.20.1"]\n'), 'singleton': (0, b'"0.1.0"\n'),
             'singleton_present': (0, b'"0.20.1"\n'), 'malformed': (0, b'["0.20.0"'), 'nonstring': (0, b'["0.20.0",20]\n'),
             'not_version': (0, b'["latest"]\n'), 'empty': (0, b'[]\n'), 'object': (0, b'{"error":{"code":"E404"}}\n'),
             'nonzero': (1, b'["0.19.0"]\n'), 'e404': (1, b'{"error":{"code":"E404"}}\n'),
             'oversize': (0, b'["0.19.0"' + b',"0.19.0"' * 120000 + b']\n'), 'not_utf8': (0, b'["0.19.0\xff"]\n')}
    return {name: [r[0], r[1]] for name, r in ((n, check(*c)) for n, c in cases.items())}


def npm_dispatch():
    out = {}
    for tag, raw, code in (('absent', b'["0.19.0","0.20.0"]\n', 0), ('present', b'["0.20.0","0.20.1"]\n', 0),
                           ('nonzero', b'', 7), ('malformed', b'not json\n', 0)):
        use_records(tag)
        seed_before('npm-unpublished', {'candidate-p': {'P': 'a' * 40}, 'select-main': {'SEL': BASE}})
        npm_answer(raw, code)
        seen = phase('npm-unpublished')
        doc = result('npm-unpublished')
        intent = json.load(open(os.path.join(scope['RECORDS'], 'npm-unpublished.intent.json')))
        out[tag] = {'main_exit': seen['exit'], 'ok': doc['ok'], 'exit': doc['exit'], 'code': doc['code'],
                    'argv_tail': intent['argv'][1:], 'intent_first': intent_first('npm-unpublished')}
    return out


def no_replay():
    first = phase('fetch-main')
    before = records()
    again = phase('fetch-main')
    try:
        scope['write_new'](os.path.join(scope['RECORDS'], 'fetch-main.result.json'), b'{}')
        excl = 'OVERWROTE'
    except FileExistsError:
        excl = 'EXISTS_REFUSED'
    use_records('launch')
    scope['FETCH'] = ['/nonexistent/git-fixture', 'fetch']
    launch = phase('fetch-main')
    doc = result('fetch-main')
    return {'first': first, 'again': again, 'unchanged': records(scope['RECORDS'].replace('-launch', '')) == before,
            'o_excl': excl, 'launch': launch, 'launch_state': doc['state'], 'launch_intent_kept': 'fetch-main.intent.json' in records(),
            'then': phase('select-main')}


def prior_states():
    out = {}
    for tag, kind in (('failed', 'failed'), ('uncertain', 'uncertain'), ('missing', 'missing')):
        use_records(tag)
        os.makedirs(scope['RECORDS'])
        if kind == 'failed':
            seed('fetch-main', ok=False)
        if kind == 'uncertain':
            seed('fetch-main', result=False)
        before = records()
        out[tag] = dict(phase('select-main'), unchanged=records() == before)
    use_records('uncertain')
    out['uncertain_same_phase'] = phase('fetch-main')
    return out


def repeats():
    out = {}
    for tag in ('bound', 'complete', 'gap'):
        use_records(tag)
        seed_before('pre-wait', {'candidate-p': {'P': 'a' * 40}})
        folder = scope['RECORDS']
        for name in [r for r in records() if r.startswith('pre-wait.')]:
            os.unlink(os.path.join(folder, name))
        numbers = {'bound': range(1, scope['WAIT_MAX'] + 1), 'complete': [1], 'gap': [1, 3]}[tag]
        for n in numbers:
            for kind in ('intent', 'result'):
                doc = {'phase': 'pre-wait', 'record': 'pre-wait.%d' % n, 'ok': True, 'derived': {},
                       'terminal': tag == 'complete'}
                put(os.path.join(folder, 'pre-wait.%d.%s.json' % (n, kind)), json.dumps(doc).encode())
        before = records()
        out[tag] = dict(phase('pre-wait'), unchanged=records() == before)
    return out


def held_stop():
    drive('guide-apply')
    os.rename(B + '/user-ok.json', B + '/user-ok.moved')
    before = records()
    held = dict(phase('guide-apply'), unchanged=records() == before)
    os.rename(B + '/user-ok.moved', B + '/user-ok.json')
    put(B + '/guide.patch', PATCH + b' extra\n')
    stop = phase('guide-apply')
    doc = result('guide-apply')
    return {'held': held, 'stop': stop, 'stop_record': [doc['state'], doc['ok'], doc['code']],
            'stop_has_intent': 'guide-apply.intent.json' in records(), 'later': phase('guide-commit')}


def main_race():
    drive('main-guard')
    put(MAIN + '/stray.txt', b'stray\n')
    main_dirty = phase('main-guard')
    forget('main-guard')
    os.unlink(MAIN + '/stray.txt')
    other = os.path.join(WORK, 'other')
    g(WORK, 'clone', '-q', ORIGIN, other)
    g(other, 'config', 'user.name', 'Fixture')
    g(other, 'config', 'user.email', 'test@example.invalid')
    put(other + '/race.txt', b'race\n')
    moved = fixture_commit(other, 'Fixture race')
    g(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    guard = phase('main-guard')
    return {'guard_main_dirty': main_dirty, 'guard': guard, 'origin_moved': g(ORIGIN, 'rev-parse', 'refs/heads/main') == moved}


def push_race():
    drive('push-main')
    other = os.path.join(WORK, 'other')
    g(WORK, 'clone', '-q', ORIGIN, other)
    g(other, 'config', 'user.name', 'Fixture')
    g(other, 'config', 'user.email', 'test@example.invalid')
    put(other + '/race.txt', b'race\n')
    moved = fixture_commit(other, 'Fixture race')
    g(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    push = phase('push-main')
    doc = result('push-main')
    return {'push': push, 'record': [doc['exit'], doc['ok'], doc['state']],
            'origin_kept_race': g(ORIGIN, 'rev-parse', 'refs/heads/main') == moved, 'later': phase('main-verify')}


def local_main():
    out = {}
    drive('local-main')
    put(MAIN + '/stray.txt', b'stray\n')
    out['dirty'] = phase('local-main')
    out['dirty_record'] = result('local-main')['state']
    os.unlink(MAIN + '/stray.txt')
    os.unlink(os.path.join(scope['RECORDS'], 'local-main.result.json'))
    put(MAIN + '/extra.txt', b'extra\n')
    fixture_commit(MAIN, 'Fixture local extra')
    out['moved'] = phase('local-main')
    out['main_not_moved_to_p'] = head(MAIN) != result('candidate-p')['derived']['P']
    return out


def forget(name):
    """Fixture only: drop every record of one phase so the next case of the same scenario can run it."""
    for record in records():
        if record.split('.')[0] == name:
            os.unlink(os.path.join(scope['RECORDS'], record))


def origin_ref(commit):
    g(WT, 'update-ref', 'refs/remotes/origin/main', commit)


def guide_route():
    """The guide is applied and committed on the clean main checkout at SEL before b.ptr moves; G is never pushed
    alone, and a changed main, G or origin refuses before each effect."""
    out = {}
    drive('guide-apply')
    other = fixture_commit_detached()
    put(MAIN + '/stray.txt', b'stray\n')
    out['apply_main_dirty'] = phase('guide-apply')
    forget('guide-apply')
    os.unlink(MAIN + '/stray.txt')
    origin_ref(other)
    out['apply_origin_moved'] = phase('guide-apply')
    forget('guide-apply')
    origin_ref(BASE)
    out['apply'] = phase('guide-apply')
    out['apply_wt_untouched'] = [head(WT, 'refs/heads/b.ptr') == BASE,
                                 g(MAIN, 'status', '--porcelain=v1') == 'M  docs/testing-guide.md']
    origin_ref(other)
    out['commit_origin_moved'] = phase('guide-commit')
    forget('guide-commit')
    origin_ref(BASE)
    out['commit'] = phase('guide-commit')
    guide = result('guide-commit')['derived']['G']
    out['g_shape'] = [head(MAIN, guide + '^') == BASE, g(MAIN, 'rev-list', '--count', BASE + '..' + guide),
                      g(MAIN, 'diff', '--name-status', BASE, guide), head(ORIGIN, 'refs/heads/main') == BASE,
                      head(WT, 'refs/heads/b.ptr') == BASE]
    put(MAIN + '/stray.txt', b'stray\n')
    out['ff_main_dirty'] = phase('ff-bptr')
    forget('ff-bptr')
    os.unlink(MAIN + '/stray.txt')
    origin_ref(other)
    out['ff_origin_moved'] = phase('ff-bptr')
    forget('ff-bptr')
    origin_ref(BASE)
    out['ff'] = phase('ff-bptr')
    out['bptr_is_g'] = head(WT, 'refs/heads/b.ptr') == guide
    put(MAIN + '/extra.txt', b'extra\n')
    fixture_commit(MAIN, 'Fixture main moved off G')
    out['readme_main_moved'] = phase('readme-commit')
    return out


def fixture_commit_detached():
    """A commit object that is not on any branch, used only as a moved origin/main value."""
    tree = g(MAIN, 'rev-parse', 'HEAD^{tree}')
    return g(MAIN, 'commit-tree', tree, '-p', BASE, '-m', 'Fixture moved origin\n\n' + TRAILER)


def release_gates():
    """npm-auth and host-ad run in order after main-verify and before release-version, bound to P on b.ptr, local
    main and origin/main; a FAKE failure STOPs with its own exit and blocks release-version."""
    out = {}
    drive('npm-auth')
    p = result('candidate-p')['derived']['P']
    out['host_ad_first'] = phase('host-ad')
    out['version_first'] = phase('release-version')
    origin_ref(BASE)
    out['auth_origin_not_p'] = phase('npm-auth')
    forget('npm-auth')
    origin_ref(p)
    npm_answer(b'', 1)
    out['auth_fail'] = phase('npm-auth')
    out['auth_fail_record'] = [result('npm-auth')[k] for k in ('exit', 'ok', 'code')]
    out['auth_fail_blocks'] = phase('host-ad')
    forget('npm-auth')
    npm_answer(b'one\ntwo\n', 0)
    out['auth_shape'] = phase('npm-auth')
    forget('npm-auth')
    npm_answer(b'fixture-maintainer\n', 0)
    out['auth'] = phase('npm-auth')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'npm-auth.intent.json')))
    out['auth_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p, 'registry': 'https://registry.npmjs.org/'},
                          intent_first('npm-auth')]
    npm_answer(b'https://registry.npmjs.org/\n', 0)
    out['registry'] = phase('npm-registry')
    answer('bun', b'fixture-maintainer\n', 0)
    out['bun'] = phase('bun-whoami')
    answer('bun', b'', 15, b'SR-2.5 (preflight): fixture below the client minimum\n')
    out['ad_fail'] = phase('host-ad')
    out['ad_fail_record'] = [result('host-ad')[k] for k in ('exit', 'ok', 'code')]
    out['ad_fail_blocks'] = phase('release-version')
    forget('host-ad')
    answer('bun', b'agent-director ok\n', 0)
    out['ad_shape'] = phase('host-ad')
    forget('host-ad')
    answer('bun', AD_LINE, 0, b'SR-2.5 (preflight) NOTE fixture\n')
    out['ad'] = phase('host-ad')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'host-ad.intent.json')))
    out['ad_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p, 'agent_director': LOCKED},
                        intent_first('host-ad')]
    return out


LOCKED = {'package_json_pin': AD_PIN, 'bun_lock_pin': AD_PIN, 'installed_version': AD_PIN, 'installed_path': AD_INSTALLED}


def git_in(repo, args, stdin):
    done = subprocess.run([GIT, '-C', repo] + args, input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
    if done.returncode != 0:
        raise SystemExit('FIXTURE_COMMAND_FAILED %s %s' % (args[:2], done.stderr.decode('utf-8', 'replace')[:300]))
    return done.stdout.decode('utf-8', 'replace').strip()


def tree_of(entries):
    """A tree object holding exactly entries {path: (mode, oid)}, built level by level with mktree."""
    here, sub = [], {}
    for path, (mode, oid) in entries.items():
        top, _sep, rest = path.partition('/')
        if rest:
            sub.setdefault(top, {})[rest] = (mode, oid)
        else:
            here.append('%s %s %s\t%s' % (mode, 'commit' if mode == '160000' else 'blob', oid, top))
    here.extend('040000 tree %s\t%s' % (tree_of(inner), name) for name, inner in sub.items())
    return git_in(MAIN, ['mktree'], ('\n'.join(here) + '\n').encode())


def tree_commit(files):
    """A commit on no branch whose tree is exactly files {path: (mode, bytes, or a commit id for a gitlink)}: a
    pure input for the driver's commit readers, never a route commit."""
    entries = {path: (mode, raw if mode == '160000' else git_in(MAIN, ['hash-object', '-w', '--stdin'], raw))
               for path, (mode, raw) in files.items()}
    return git_in(MAIN, ['commit-tree', tree_of(entries), '-p', BASE, '-m', 'Fixture pure input\n\n' + TRAILER], None)


def pure(check, *args):
    try:
        return ['PASS', check(*args)]
    except scope['Stop'] as stop:
        return ['STOP', str(stop)]


def ad_lock():
    """host-ad refuses before the agent-director check unless the installed client is exactly the version P pins in
    both package.json and bun.lock; the pin and the installed version are frozen in its intent."""
    out = {}
    check = scope['installed_ad_locked']

    def pinned(package=package_json('0.20.0'), lock=bun_lock()):
        return tree_commit({'package.json': ('100644', package), 'bun.lock': ('100644', lock)})
    good = pinned()
    out['pinned'] = pure(check, good)
    out['package_range'] = pure(check, pinned(package=package_json('0.20.0', '^' + AD_PIN)))
    out['package_missing'] = pure(check, pinned(package=package_json('0.20.0', None)))
    out['package_malformed'] = pure(check, pinned(package=b'{"dependencies": '))
    out['lock_workspace_other'] = pure(check, pinned(lock=bun_lock(workspace='0.9.1')))
    out['lock_resolved_other'] = pure(check, pinned(lock=bun_lock(resolved='0.9.1')))
    out['lock_missing'] = pure(check, pinned(lock=bun_lock(None, None)))
    out['lock_not_utf8'] = pure(check, pinned(lock=b'\xff\n'))
    os.rename(WT + '/' + AD_INSTALLED, WT + '/' + AD_INSTALLED + '.moved')
    out['installed_missing'] = pure(check, good)
    os.rename(WT + '/' + AD_INSTALLED + '.moved', WT + '/' + AD_INSTALLED)
    put(WT + '/' + AD_INSTALLED, b'{"name": "agent-director", "version": ')
    out['installed_malformed'] = pure(check, good)
    installed(name='other-client')
    out['installed_other_name'] = pure(check, good)
    installed('0.9.0-rc.3')
    out['installed_rc'] = pure(check, good)
    installed()
    drive('host-ad')
    p = result('candidate-p')['derived']['P']
    installed('0.9.0-rc.3')
    answer('bun', AD_LINE, 0)
    out['route_mismatch'] = phase('host-ad')
    out['route_record'] = [result('host-ad')[k] for k in ('state', 'ok', 'code')]
    out['route_no_effect'] = [r for r in records() if r.startswith('host-ad.')] == ['host-ad.result.json']
    out['route_blocks'] = phase('release-version')
    forget('host-ad')
    installed()
    out['route'] = phase('host-ad')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'host-ad.intent.json')))
    out['route_intent'] = intent['pre'] == {'P': p, 'origin_main': p, 'agent_director': LOCKED}
    return out


def identity_gates():
    """npm-registry (SR-2.4a) and bun-whoami (SR-2.4b) run read-only after npm-auth and before host-ad and
    release-version, bound to P; a non-canonical registry, a FAKE nonzero exit or a skipped gate STOPs."""
    out = {}
    drive('npm-registry')
    p = result('candidate-p')['derived']['P']
    out['bun_first'] = phase('bun-whoami')
    out['ad_first'] = phase('host-ad')
    out['version_first'] = phase('release-version')
    origin_ref(BASE)
    out['registry_origin_not_p'] = phase('npm-registry')
    forget('npm-registry')
    origin_ref(p)
    npm_answer(b'https://registry.example.invalid/\n', 0)
    out['registry_other'] = phase('npm-registry')
    forget('npm-registry')
    npm_answer(b'https://registry.npmjs.org.example.invalid/\n', 0)
    out['registry_lookalike'] = phase('npm-registry')
    forget('npm-registry')
    npm_answer(b'', 1)
    out['registry_fail'] = phase('npm-registry')
    out['registry_fail_blocks'] = phase('bun-whoami')
    forget('npm-registry')
    npm_answer(b'https://registry.npmjs.org\n', 0)
    out['registry_no_slash'] = phase('npm-registry')
    forget('npm-registry')
    npm_answer(b'  https://registry.npmjs.org/ \n', 0)
    out['registry'] = phase('npm-registry')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'npm-registry.intent.json')))
    out['registry_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p, 'registry_accepted': [
        'https://registry.npmjs.org/', 'https://registry.npmjs.org']}, intent_first('npm-registry')]
    out['registry_output_kept'] = [r for r in records() if r.startswith('npm-registry.')]
    out['registry_digest'] = result('npm-registry')['stdout'] == {'bytes': 31, 'sha256': sha(b'  https://registry.npmjs.org/ \n')}
    answer('bun', b'', 1)
    out['bun_fail'] = phase('bun-whoami')
    out['bun_fail_blocks'] = phase('host-ad')
    forget('bun-whoami')
    answer('bun', b'fixture-maintainer\n', 0)
    out['bun'] = phase('bun-whoami')
    intent = json.load(open(os.path.join(scope['RECORDS'], 'bun-whoami.intent.json')))
    out['bun_intent'] = [intent['argv'][1:], intent['pre'] == {'P': p, 'origin_main': p}, intent_first('bun-whoami')]
    answer('bun', AD_LINE, 0)
    out['ad'] = phase('host-ad')
    return out


def select_main():
    """The real select-main phase runs the committed shipped-bytes.py select-main over the throwaway repos, writes
    the formation receipt once and derives SEL, which the next real phase consumes."""
    fetched = phase('fetch-main')
    seen = phase('select-main')
    with open(scope['FORMATION'], 'rb') as handle:
        receipt = json.loads(handle.read())
    with open(os.path.join(scope['RA'], 'shipped-bytes.py'), 'rb') as handle:
        producer = sha(handle.read())
    intent = json.load(open(os.path.join(scope['RECORDS'], 'select-main.intent.json')))
    return {'fetch': fetched, 'select': seen, 'derived': result('select-main')['derived'] == {'SEL': BASE},
            'receipt': [receipt['kind'], receipt['selected_main']['ref'], receipt['selected_main']['commit'] == BASE,
                        receipt['selected_main']['tree'] == head(MAIN, BASE + '^{tree}'), receipt['producer']['sha256'] == producer],
            'intent': [intent['argv'] == scope['GUARD'] + ['select-main', '--repo', WT, '--ref', 'refs/remotes/origin/main', '--out',
                                                           scope['FORMATION']], intent['pre'] == {'origin_main': BASE},
                       intent_first('select-main')],
            'again': phase('select-main'), 'guide_apply': phase('guide-apply')}


def select_refusals():
    """select-main refuses before any receipt when the main checkout is dirty, ahead of, behind or diverged from
    the just-fetched origin main."""
    out = {}
    out['fetch'] = phase('fetch-main')
    put(MAIN + '/stray.txt', b'stray\n')
    out['dirty'] = phase('select-main')
    out['dirty_record'] = [result('select-main')[k] for k in ('state', 'ok')]
    forget('select-main')
    os.unlink(MAIN + '/stray.txt')
    put(MAIN + '/ahead.txt', b'ahead\n')
    fixture_commit(MAIN, 'Fixture local main ahead')
    out['ahead'] = phase('select-main')
    forget('select-main')
    g(MAIN, 'reset', '-q', '--hard', BASE)
    other = os.path.join(WORK, 'other')
    g(WORK, 'clone', '-q', ORIGIN, other)
    g(other, 'config', 'user.name', 'Fixture')
    g(other, 'config', 'user.email', 'test@example.invalid')
    put(other + '/moved.txt', b'moved\n')
    fixture_commit(other, 'Fixture origin moved')
    g(other, 'push', '-q', 'origin', 'HEAD:refs/heads/main')
    use_records('behind')
    out['behind_fetch'] = phase('fetch-main')
    out['behind'] = phase('select-main')
    use_records('divergent')
    put(MAIN + '/diverged.txt', b'diverged\n')
    fixture_commit(MAIN, 'Fixture local main diverged')
    out['divergent_fetch'] = phase('fetch-main')
    out['divergent'] = phase('select-main')
    out['later'] = phase('guide-apply')
    out['no_receipt'] = not os.path.lexists(scope['FORMATION'])
    return out


def link_target():
    """candidate-p requires the guide's link target as an ordinary file committed in P."""
    target = scope['GUIDE_LINK_TARGET']
    check = scope['link_target_in']
    out = {name: check(tree_commit(files)) for name, files in (
        ('regular', {target: ('100644', b'# test2\n')}), ('executable', {target: ('100755', b'# test2\n')}),
        ('absent', {'README.md': ('100644', b'x\n')}), ('directory', {target + '/inner.md': ('100644', b'x\n')}),
        ('symlink', {target: ('120000', b'../README.md')}), ('gitlink', {target: ('160000', BASE)}))}
    drive('kit-stage')
    os.unlink(os.path.join(WT, target))
    out['stage'] = phase('kit-stage')
    out['commit'] = phase('kit-commit')
    out['candidate'] = phase('candidate-p')
    out['later'] = phase('npm-unpublished')
    return out


def kit_guide():
    out = {}
    seen = drive('guide-commit')
    out['guide_apply'] = seen['guide-apply']
    put(MAIN + '/docs/testing-guide.md', GUIDE_OLD.replace(b'line two', b'line two other'))
    g(MAIN, 'add', '--', 'docs/testing-guide.md')
    out['guide_blob_changed'] = phase('guide-commit')
    forget('guide-commit')
    put(MAIN + '/docs/testing-guide.md', GUIDE_OLD.replace(b'line two', b'line two changed'))
    g(MAIN, 'add', '--', 'docs/testing-guide.md')
    out['guide_commit'] = phase('guide-commit')
    for name in ('ff-bptr', 'readme-commit'):
        need_pass = phase(name)
        if need_pass['ok'] is not True:
            raise SystemExit('FIXTURE_ROUTE_FAILED ' + name)
    put(WT + '/stray.txt', b'stray\n')
    out['extra_untracked'] = phase('kit-stage')
    os.unlink(WT + '/stray.txt')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-stage.result.json'))
    out['stage'] = phase('kit-stage')
    os.chmod(WT + '/tests/release-acceptance/a.py', 0o755)
    g(WT, 'add', '--', 'tests/release-acceptance/a.py')
    out['mode_changed'] = phase('kit-commit')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-commit.result.json'))
    os.chmod(WT + '/tests/release-acceptance/a.py', 0o644)
    put(WT + '/tests/release-acceptance/a.py', b'print(2)\n')
    g(WT, 'add', '--', 'tests/release-acceptance/a.py')
    out['blob_changed'] = phase('kit-commit')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-commit.result.json'))
    put(WT + '/tests/release-acceptance/a.py', b'print(1)\n')
    put(WT + '/tests/release-acceptance/extra.py', b'extra\n')
    g(WT, 'add', '--', 'tests/release-acceptance')
    out['extra_staged'] = phase('kit-commit')
    os.unlink(os.path.join(scope['RECORDS'], 'kit-commit.result.json'))
    g(WT, 'rm', '-q', '--cached', '--', 'tests/release-acceptance/extra.py')
    os.unlink(WT + '/tests/release-acceptance/extra.py')
    out['commit'] = phase('kit-commit')
    return out


def helper_guard():
    """Exactly the reviewed helper and sched-lanes test modifications may ride the README pre-state and the kit
    commit; another tracked test, script or file refuses."""
    out = {}
    drive('readme-commit')

    def refused(name):
        seen = phase(name)
        os.unlink(os.path.join(scope['RECORDS'], name + '.result.json'))
        return seen
    put(WT + '/' + HELPER, HELPER_OLD)
    out['readme_helper_unmodified'] = refused('readme-commit')
    put(WT + '/' + HELPER, HELPER_NEW + b'// other\n')
    out['readme_helper_other_bytes'] = refused('readme-commit')
    put(WT + '/' + HELPER, HELPER_NEW)
    put(WT + '/package.json', package_json('0.20.9'))
    out['readme_other_tracked'] = refused('readme-commit')
    put(WT + '/package.json', package_json('0.20.0'))
    put(WT + '/' + SCHED_TEST, SCHED_TEST_OLD)
    out['readme_sched_test_unmodified'] = refused('readme-commit')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW + b'// other\n')
    out['readme_sched_test_other_bytes'] = refused('readme-commit')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW)
    put(WT + '/' + OTHER_TEST, b'// other tracked test changed\n')
    out['readme_other_test'] = refused('readme-commit')
    put(WT + '/' + OTHER_TEST, b'// other tracked test\n')
    out['readme'] = phase('readme-commit')
    put(WT + '/CHANGELOG.md', b'## Unreleased\n\n- other\n')
    out['kit_other_tracked'] = refused('kit-stage')
    put(WT + '/CHANGELOG.md', b'## Unreleased\n\n- note\n')
    put(WT + '/' + HELPER, HELPER_NEW + b'// other\n')
    out['kit_helper_other_bytes'] = refused('kit-stage')
    put(WT + '/' + HELPER, HELPER_NEW)
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW + b'// other\n')
    out['kit_sched_test_other_bytes'] = refused('kit-stage')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW, 0o755)
    out['kit_sched_test_mode'] = refused('kit-stage')
    put(WT + '/' + SCHED_TEST, SCHED_TEST_NEW)
    put(WT + '/' + OTHER_TEST, b'// other tracked test changed\n')
    out['kit_other_test'] = refused('kit-stage')
    put(WT + '/' + OTHER_TEST, b'// other tracked test\n')
    out['stage'] = phase('kit-stage')
    out['commit'] = phase('kit-commit')
    out['kit_commit_scripts'] = g(WT, 'diff', '--name-status', 'HEAD^', 'HEAD', '--', 'scripts')
    out['kit_commit_tracked_tests'] = g(WT, 'diff', '--name-status', '--diff-filter=M', 'HEAD^', 'HEAD', '--', 'tests')
    out['clean'] = g(WT, 'status', '--porcelain=v1', '--untracked-files=all') == ''
    return out


SCENARIOS = {'happy': happy, 'npm-pure': npm_pure, 'npm-dispatch': npm_dispatch, 'no-replay': no_replay,
             'prior': prior_states, 'repeats': repeats, 'held-stop': held_stop, 'main-race': main_race,
             'push-race': push_race, 'local-main': local_main, 'kit-guide': kit_guide, 'helper-guard': helper_guard,
             'guide-route': guide_route, 'release-gates': release_gates, 'ad-lock': ad_lock, 'identity-gates': identity_gates,
             'select-main': select_main, 'select-refusals': select_refusals, 'link-target': link_target}
print(json.dumps(SCENARIOS[SCENARIO](), sort_keys=True))
