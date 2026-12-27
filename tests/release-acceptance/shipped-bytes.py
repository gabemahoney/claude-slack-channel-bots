#!/usr/bin/python3
"""Static two-candidate shipped-byte guard (not a pack, not acceptance).

The two candidates are formed from one selected pre-conversion main commit, recorded once in a formation
receipt by ``select-main`` before R is formed:

- Candidate A is that main tree with R's own release paths (README.md, CHANGELOG.md, package.json) laid
  over it: the README-only release, with the same reviewed README and release metadata bytes as R.
- Candidate B is R itself: candidate A plus the unshipped test work and approved guide changes.

The guard reads both with read-only Git and passes only when every path in which A and B differ is
provably outside the npm package, so B ships exactly A's bytes, paths and modes. A base that already holds
the test kit, a base that R does not descend from, a changed receipt base, or candidates that do not differ
in at least one real test path are STOP, because each makes the comparison one-sided. R's CHANGELOG must
be exactly publish step 1 (scripts/publish-prepare.sh SR-3.1) applied to the selected main's CHANGELOG for
R's version and dated heading, and the receipt's producer sha must equal R's committed shipped-bytes.py. Any inclusion this
static model cannot decide (package policy changes, ignore files, unsupported `files` grammar, `main`,
bundled dependencies, workspaces, root always-included names) is STOP. The actual pack and smoke remain
the final gate.

Usage: shipped-bytes.py select-main --repo REPO --ref REFNAME --out NEW_FILE
       shipped-bytes.py --repo REPO --formation-receipt FILE --candidate HEX40 --expect-readme-sha256 HEX64
                        [--expect-version VERSION]
Exit 0 PASS (or receipt written), 3 STOP, 2 usage, 4 error.
"""
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HEX40 = re.compile(r'[0-9a-f]{40}')
HEX64 = re.compile(r'[0-9a-f]{64}')
REF = re.compile(r'refs/[A-Za-z0-9._/-]+')
GIT_TIMEOUT_S = 120
RECEIPT_MAX = 64 * 1024
RECEIPT_KIND = 'R_FORMATION_RECEIPT_V1'
RELEASE_PATHS = ('README.md', 'CHANGELOG.md', 'package.json')
SELF_PATH = 'tests/release-acceptance/shipped-bytes.py'
# The unshipped conversion work itself; a base holding any of it already contains the kit.
KIT = re.compile(r'tests/release-acceptance/.+|tests/test2-[A-Za-z0-9-]+\.test\.ts')
TEST_PATH = re.compile(r'tests/.+')
# npm always packs these root names whatever `files` says; CHANGELOG/HISTORY/NOTICE are treated as
# possibly included because npm versions differ on them.
ROOT_ALWAYS = re.compile(r'(?i)(package\.json|readme|license|licence|copying|changelog|changes|history|notice)(\..*)?')
IGNORE_FILES = ('.npmignore', '.gitignore')
UNMODELLED_KEYS = ('main', 'browser', 'bundleDependencies', 'bundledDependencies', 'workspaces', 'directories',
                   'man', 'publishConfig', 'exports')
PATTERN = re.compile(r'!?[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*(/|/\*(\.[A-Za-z0-9]+)+)?')


class Stop(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise Stop(code)


def git(repo, home, args):
    found = shutil.which('git', path='/usr/bin:/bin:/usr/local/bin')
    need(found is not None, 'GIT_UNAVAILABLE')
    env = {'PATH': '/usr/bin:/bin', 'HOME': home, 'LC_ALL': 'C', 'GIT_CONFIG_NOSYSTEM': '1',
           'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_TERMINAL_PROMPT': '0', 'GIT_OPTIONAL_LOCKS': '0'}
    done = subprocess.run([found, '-c', 'core.quotepath=off', '-C', repo] + args, capture_output=True, env=env,
                          timeout=GIT_TIMEOUT_S, shell=False)
    need(done.returncode == 0, 'GIT_REFUSED:' + args[0])
    return done.stdout


def exact(repo, home, rev):
    need(type(rev) is str and HEX40.fullmatch(rev) is not None, 'MALFORMED_COMMIT')
    need(git(repo, home, ['rev-parse', '--verify', '--end-of-options', rev + '^{commit}']).decode().strip() == rev,
         'COMMIT_NOT_EXACT')


def tree_of(repo, home, commit):
    return git(repo, home, ['rev-parse', '--verify', '--end-of-options', commit + '^{tree}']).decode().strip()


def entries(repo, home, commit):
    """{path: (mode, oid)} for every entry of the commit's tree."""
    out = {}
    for item in git(repo, home, ['ls-tree', '-r', '-z', '--full-tree', commit]).split(b'\0'):
        if not item:
            continue
        meta, path = item.split(b'\t', 1)
        mode, _kind, oid = meta.decode('ascii').split(' ')
        out[path.decode('utf-8')] = (mode, oid)
    return out


def map_sha256(tree_map):
    return hashlib.sha256(json.dumps(sorted([p, m, o] for p, (m, o) in tree_map.items()),
                                     separators=(',', ':')).encode()).hexdigest()


def unique_object(pairs):
    out = {}
    for key, value in pairs:
        need(key not in out, 'RECEIPT_DUPLICATE_KEY')
        out[key] = value
    return out


def matcher(files):
    need(type(files) is list and files and all(type(p) is str and PATTERN.fullmatch(p) for p in files),
         'UNSUPPORTED_FILES_GRAMMAR')

    def one(pattern, path):
        if pattern.endswith('/'):
            return path.startswith(pattern)
        if '/*.' in pattern:
            directory, ext = pattern.split('/*.', 1)
            rest = path[len(directory) + 1:] if path.startswith(directory + '/') else None
            return rest is not None and '/' not in rest and rest.endswith('.' + ext)
        return path == pattern or path.startswith(pattern + '/')

    def included(path):
        verdict = False
        for pattern in files:  # npm applies `files` in order; a later negation removes earlier matches
            if pattern.startswith('!'):
                if one(pattern[1:], path):
                    verdict = False
            elif one(pattern, path):
                verdict = True
        return verdict
    return included


def classify(package, path):
    """'shipped' when npm packs the path, 'unshipped' when it provably does not; Stop when unknown."""
    name = path.rsplit('/', 1)[-1]
    need(name not in IGNORE_FILES, 'IGNORE_POLICY_CHANGED:' + path)
    if '/' not in path and ROOT_ALWAYS.fullmatch(path):
        return 'shipped'
    bins = package.get('bin') or {}
    bins = [bins] if type(bins) is str else list(bins.values())
    if path in [b[2:] if b.startswith('./') else b for b in bins]:
        return 'shipped'
    return 'shipped' if matcher(package['files'])(path) else 'unshipped'


# scripts/publish-prepare.sh SR-3.1: the first "## Unreleased" heading (bare or with a trailing note) becomes
# the release heading under a fresh empty "## Unreleased" entry. The pattern matches the script's JavaScript
# /^## Unreleased(?:[ \t].*)?$/m, whose "." also stops at a carriage return.
UNRELEASED = re.compile(r'^## Unreleased(?:[ \t][^\r\n\u2028\u2029]*)?$', re.M)


def publish_changelog(selected, version, date):
    """The selected main's CHANGELOG after publish step 1 for this version and date; Stop when it has no entry."""
    need(UNRELEASED.search(selected) is not None, 'CHANGELOG_NO_UNRELEASED')
    return UNRELEASED.sub(lambda _m: '## Unreleased\n\n---\n\n## %s (%s)' % (version, date), selected, count=1)


def pre_conversion(tree_map):
    for path in sorted(tree_map):
        need(KIT.fullmatch(path) is None, 'BASE_CONTAINS_KIT:' + path)


def select_main(repo, ref, out):
    """Record the selected pre-conversion main once, before R is formed. Writes only the new receipt."""
    need(type(ref) is str and REF.fullmatch(ref) is not None and '..' not in ref, 'MALFORMED_REF')
    need(os.path.isabs(out) and not os.path.lexists(out), 'RECEIPT_OUT_EXISTS_OR_RELATIVE')
    with tempfile.TemporaryDirectory(prefix='shipped-bytes-') as home:
        commit = git(repo, home, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).decode().strip()
        exact(repo, home, commit)
        tree_map = entries(repo, home, commit)
        pre_conversion(tree_map)
        with open(os.path.realpath(__file__), 'rb') as handle:
            producer = {'path': SELF_PATH, 'sha256': hashlib.sha256(handle.read()).hexdigest()}
        doc = {'kind': RECEIPT_KIND,
               'selected_main': {'ref': ref, 'commit': commit, 'tree': tree_of(repo, home, commit),
                                 'map_sha256': map_sha256(tree_map)},
               'producer': producer,
               'recorded_utc': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}
    fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, 'wb') as handle:
        handle.write((json.dumps(doc, indent=1, sort_keys=True) + '\n').encode())
    return doc


def read_receipt(path):
    need(type(path) is str and os.path.isabs(path) and os.path.isfile(path) and not os.path.islink(path),
         'RECEIPT_UNREADABLE')
    with open(path, 'rb') as handle:
        raw = handle.read(RECEIPT_MAX + 1)
    need(len(raw) <= RECEIPT_MAX, 'RECEIPT_TOO_LARGE')
    try:
        doc = json.loads(raw, object_pairs_hook=unique_object)
    except ValueError:
        raise Stop('RECEIPT_MALFORMED')
    main = doc.get('selected_main') if type(doc) is dict else None
    producer = doc.get('producer') if type(doc) is dict else None
    need(type(doc) is dict and set(doc) == {'kind', 'selected_main', 'producer', 'recorded_utc'}
         and doc['kind'] == RECEIPT_KIND and type(producer) is dict and set(producer) == {'path', 'sha256'}
         and producer['path'] == SELF_PATH and type(producer['sha256']) is str and HEX64.fullmatch(producer['sha256'])
         and type(main) is dict and set(main) == {'ref', 'commit', 'tree', 'map_sha256'}
         and type(main['ref']) is str and REF.fullmatch(main['ref'])
         and all(type(main[k]) is str for k in ('commit', 'tree', 'map_sha256'))
         and HEX40.fullmatch(main['commit']) and HEX40.fullmatch(main['tree']) and HEX64.fullmatch(main['map_sha256']),
         'RECEIPT_MALFORMED')
    return main, producer


def guard(repo, receipt_path, candidate, readme_sha256, version=None):
    need(type(readme_sha256) is str and HEX64.fullmatch(readme_sha256) is not None, 'MALFORMED_README_SHA256')
    main, producer = read_receipt(receipt_path)
    base = main['commit']
    with tempfile.TemporaryDirectory(prefix='shipped-bytes-') as home:
        exact(repo, home, base)
        exact(repo, home, candidate)
        base_map = entries(repo, home, base)
        need(tree_of(repo, home, base) == main['tree'] and map_sha256(base_map) == main['map_sha256'],
             'RECEIPT_BASE_CHANGED')
        pre_conversion(base_map)
        need(git(repo, home, ['rev-list', '--max-count=1', base, '--not', candidate]).strip() == b'',
             'BASE_NOT_ANCESTOR')
        b_map = entries(repo, home, candidate)
        packages = [json.loads(git(repo, home, ['show', rev + ':package.json'])) for rev in (base, candidate)]
        for package in packages:
            need(type(package) is dict and not (set(UNMODELLED_KEYS) & set(package)), 'UNMODELLED_PACKAGE_POLICY')
        old_pkg, new_pkg = packages
        need({k: v for k, v in old_pkg.items() if k != 'version'} == {k: v for k, v in new_pkg.items() if k != 'version'},
             'PACKAGE_POLICY_CHANGED')
        if version is not None:
            need(new_pkg.get('version') == version, 'VERSION_MISMATCH')
        release = []
        for path in RELEASE_PATHS:
            need(path in base_map and path in b_map and base_map[path][0] == b_map[path][0],
                 'RELEASE_PATH_MODE_OR_STATUS:' + path)
            release.append({'path': path, 'mode': b_map[path][0], 'changed': base_map[path] != b_map[path]})
        readme = git(repo, home, ['show', candidate + ':README.md'])
        need(hashlib.sha256(readme).hexdigest() == readme_sha256, 'README_NOT_REVIEWED_BYTES')
        changelog = git(repo, home, ['show', candidate + ':CHANGELOG.md']).decode('utf-8')
        heading = re.search(r'(?m)^## ' + re.escape(str(new_pkg.get('version'))) + r' \((\d{4}-\d{2}-\d{2})\)$', changelog)
        need(heading is not None, 'CHANGELOG_NOT_RELEASED')
        selected = git(repo, home, ['show', base + ':CHANGELOG.md']).decode('utf-8')
        need(changelog == publish_changelog(selected, str(new_pkg.get('version')), heading.group(1)),
             'CHANGELOG_NOT_MECHANICAL')
        # Candidate A: the selected main with R's own release-path bytes, so both candidates carry the same
        # README, CHANGELOG and version.
        a_map = dict(base_map)
        for path in RELEASE_PATHS:
            a_map[path] = b_map[path]
        unshipped = []
        for path in sorted(set(a_map) | set(b_map)):
            if a_map.get(path) == b_map.get(path):
                continue
            verdicts = {classify(old_pkg, path), classify(new_pkg, path)}
            need(len(verdicts) == 1, 'INCLUSION_DIFFERS:' + path)
            need(verdicts == {'unshipped'}, 'SHIPPED_CHANGE:' + path)
            status = 'A' if path not in a_map else 'D' if path not in b_map else 'M'
            unshipped.append({'path': path, 'status': status})
        need(any(TEST_PATH.fullmatch(c['path']) for c in unshipped), 'NO_TEST_PATH_DIFFERENCE')
        # The selection was recorded by the guard R itself commits, not by a later or local edit of it.
        need(SELF_PATH in b_map and hashlib.sha256(git(repo, home, ['show', candidate + ':' + SELF_PATH])).hexdigest()
             == producer['sha256'], 'SELECTION_PRODUCER_NOT_COMMITTED')
        return {'kind': 'SHIPPED_BYTE_GUARD_STATIC_NOT_PACK', 'state': 'PASS',
                'selected_main': main, 'selection_producer': producer, 'candidate': candidate, 'version': new_pkg.get('version'),
                'candidate_a_map_sha256': map_sha256(a_map), 'candidate_b_map_sha256': map_sha256(b_map),
                'release_changes': release, 'unshipped_changes': unshipped,
                'final_gate': 'actual npm pack and smoke of the candidate remain required'}


def flags(argv, allowed, required):
    if len(argv) % 2 or any(f not in allowed for f in argv[0::2]) or len(set(argv[0::2])) != len(argv[0::2]):
        return None
    opts = dict(zip(argv[0::2], argv[1::2]))
    return opts if required <= set(opts) else None


def main(argv):
    select = argv[:1] == ['select-main']
    if select:
        opts = flags(argv[1:], ('--repo', '--ref', '--out'), {'--repo', '--ref', '--out'})
    else:
        opts = flags(argv, ('--repo', '--formation-receipt', '--candidate', '--expect-readme-sha256', '--expect-version'),
                     {'--repo', '--formation-receipt', '--candidate', '--expect-readme-sha256'})
    if opts is None:
        sys.stdout.write(json.dumps({'state': 'USAGE'}) + '\n')
        return 2
    try:
        if select:
            result = dict(select_main(opts['--repo'], opts['--ref'], opts['--out']), state='RECEIPT_WRITTEN',
                          out=opts['--out'])
        else:
            result = guard(opts['--repo'], opts['--formation-receipt'], opts['--candidate'],
                           opts['--expect-readme-sha256'], opts.get('--expect-version'))
    except Stop as stop:
        sys.stdout.write(json.dumps({'kind': 'SHIPPED_BYTE_GUARD_STATIC_NOT_PACK', 'state': 'STOP',
                                     'reason': str(stop)}) + '\n')
        return 3
    sys.stdout.write(json.dumps(result, indent=1, sort_keys=True) + '\n')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        sys.stdout.write(json.dumps({'state': 'STOP', 'reason': 'ERROR:' + type(error).__name__}) + '\n')
        sys.exit(4)
