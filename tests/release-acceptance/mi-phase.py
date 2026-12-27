#!/usr/bin/python3
"""Fixed MI phase driver: R formation (the User-approved guide commit G on the clean main checkout at SEL,
then b.ptr fast-forwarded to G with the README and kit commits on top, candidate P), the commit-bound
scheduler precheck at P, the kit landing on main, the npm authentication, registry, Bun identity and host
agent-director gates,
R, the exact-R bootstrap, the current observations and the bindings route (checked-in, MI only).

Usage: mi-phase.py PHASE     run one phase of the fixed order below (MI only, after review)
       mi-phase.py list      print the fixed order with each phase's record state (read-only)
       mi-phase.py successor-bindings FULL_COMMIT [--next-attempt]   validate/print bindings
       mi-phase.py successor-freeze-v3 FULL_COMMIT

Formation identities come from the receipt and earlier results. The successor's complete bindings come
from its supplied full commit and owner decision; attempts, outputs and decisions use the fixed paths
below. Each phase:

- refuses unless every earlier phase in the order has a passing result, and refuses every phase once any
  record holds an intent without a result (UNCERTAIN) or a failed result (STOP). R113b permits a new linked
  attempt only after the latest intent-free STOP_BEFORE_EFFECT;
- writes ``R-phases/<phase>.intent.json`` with O_EXCL and fsync before its one effect (argv, cwd, the
  pre-state it checked and the derived inputs), then runs one fixed argv without a shell and writes
  ``<phase>.result.json`` (exit, output digests, post-check, derived values);
- capture phases instead write their receipt directory (argv.json before the run, then stdout, stderr,
  exit) and the driver exits with the child's own status.

The decisions MI, Root and the User make stay theirs: this driver requires each named decision file
(HELD otherwise, nothing recorded), validates its required bindings and never writes one. Exit: the child's own non-zero status;
0 when the phase passed; 3 STOP or HELD; 4 driver error; 2 usage.
"""
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

WT = '/home/horde/projects/claude-slack-channel-bots-project/.worktrees/b.ptr/claude-slack-channel-bots-main'
MAIN = '/home/horde/projects/claude-slack-channel-bots-project/claude-slack-channel-bots-main'
B = '/home/horde/projects/claude-slack-channel-bots-project/.scratch/c9-resume/de-ptr12'
RA = WT + '/tests/release-acceptance'
RECORDS = B + '/R-phases'
PY = '/usr/bin/python3'
GIT = '/usr/bin/git'
BPTR = 'refs/heads/b.ptr'
ORIGIN_MAIN = 'refs/remotes/origin/main'
FETCH = [GIT, '-C', WT, 'fetch', '--no-tags', 'origin', 'refs/heads/main:' + ORIGIN_MAIN]
README_SHA256 = '7f4ddf4d6178463b2e10f2eeb89e406823f08fe3ea540508ce0adcdde52f21ef'
PATCH = B + '/r68-testing-guide.patch'
PATCH_SHA256 = '432ef93214acda1d149dd34c3e39adbcc819a2a204d08a228ee7355c3508caba'
PACKAGE = 'claude-slack-channel-bots'
VERSION = '0.20.1'
TAG = 'v' + VERSION
NPM_REGISTRY = 'https://registry.npmjs.org/'
# CONTRIBUTING "Preflight gates" 6 as scripts/preflight.sh runs it (SR-2.5), with the bump kind release-version uses.
AD_CHECK = ['scripts/ad-version-check.ts', 'patch']
AD_PASS = 'SR-2.5 (preflight): host agent-director '
AD_PACKAGE = 'agent-director'
AD_INSTALLED = 'node_modules/agent-director/package.json'
# scripts/preflight.sh SR-2.4a and SR-2.4b, read-only: the configured npm registry and the Bun identity.
NPM_REGISTRY_READ = ['config', 'get', 'registry']
NPM_CANONICAL = ('https://registry.npmjs.org/', 'https://registry.npmjs.org')
BUN_IDENTITY = ['pm', 'whoami']
# The largest npm view answer npm_versions_absent accepts, counted after run_child has captured it.
NPM_VIEW_MAX = 1 << 20
NPM_VERSION = re.compile(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?')
KIT_PATHS = ('tests/release-acceptance', 'tests/test2-acceptance.test.ts', 'tests/test2-generate-bindings.test.ts',
             'tests/test2-bootstrap.test.ts')
KIT_PATH = re.compile(r'tests/release-acceptance/.+|tests/test2-(acceptance|generate-bindings|bootstrap)\.test\.ts')
# The one tracked, unshipped (package.json files omits scripts/sched-lanes) Source change the kit commit
# carries: runCollabPart's supplied-suffix seam. Exactly these bytes, modified in place; any other change refuses.
HELPER = 'scripts/sched-lanes/collab1-part.ts'
HELPER_SHA256 = '0900ad863c95e6228f3444d5fd1ad4cf4cc9491dcad928a1081283343145e3fa'
# The one tracked test change the kit commit carries with it: tests/sched-lanes.test.ts gains the executable
# supplied-suffix, default and resume controls of that seam (RUNID-SRC-02..05). Exactly these bytes, in place.
SCHED_TEST = 'tests/sched-lanes.test.ts'
SCHED_TEST_SHA256 = 'a5d166b0f85444db9ad5350ff141c7c18ae20b49e30bf9c8b0453dd3581e9680'
MESSAGES = RA + '/commit-messages/'
BOOTSTRAP = [PY, '-I', '-B', RA + '/bootstrap.py']
GENERATOR = [PY, '-I', '-S', '-B', RA + '/generate-bindings.py']
GUARD = [PY, '-I', '-S', '-B', RA + '/shipped-bytes.py']
COLLECTOR = RA + '/test2/M-qualification-a53d8130-r59/collector.py'
TEST2_OBSERVER = RA + '/test2/R-test2-current-r68/observe.py'
TEST2_HOST = 'gmahoney-test2'
# The guide patch's link target; candidate-p requires it as an ordinary file committed in P.
GUIDE_LINK_TARGET = 'tests/release-acceptance/test2/README.md'

FORMATION = B + '/R-formation-receipt.json'
ATTEMPTS = {'pre': (B + '/R-precheck-attempt-01', B + '/R-precheck-authority-01.json'),
            'r': (B + '/R-bootstrap-attempt-01', B + '/R-bootstrap-authority-01.json')}
DEV2 = B + '/R-dev2-receipt-01'
TEST2_CURRENT = B + '/R-test2-current-01'
TEST2_OBSERVATION = B + '/R-test2-observation.json'
GENERATION = B + '/R-generation-01'
NATIVE_QUALIFICATION = B + '/R-native-qualification.json'
ADMISSION = B + '/R-admission-01'
PROOFS = B + '/R-proofs-01'
# Decisions only their owners write; the driver checks presence and never creates them.
DECISIONS = {
    'successor': B + '/R-successor-decision.json',
    'user_ok_guide': B + '/R-user-ok-guide-432ef932.json',
    'window': B + '/R-window-decision.json',
    'native_evidence': B + '/R-native-evidence.json',
    'mi': B + '/R-mi-decision.json',
    'semantic_review': B + '/R-root-semantic-review.json',
    'user_permission': B + '/R-mi-user-permission.json',
    'review_decisions': PROOFS + '/review-decisions.json',
}
# scripts/publish-prepare.sh SR-3.1, copied unchanged.
CHANGELOG_JS = '''
    const fs = require("fs");
    const [version, date] = process.argv.slice(1);
    const text = fs.readFileSync("CHANGELOG.md", "utf8");
    const unreleased = /^## Unreleased(?:[ \\t].*)?$/m;
    if (!unreleased.test(text)) {
      process.exitCode = 64;
    } else {
      fs.writeFileSync("CHANGELOG.md", text.replace(unreleased, () => "## Unreleased\\n\\n---\\n\\n## " + version + " (" + date + ")"));
    }
  '''
HEX40 = re.compile(r'[0-9a-f]{40}')
HEX64 = re.compile(r'[0-9a-f]{64}')
RECORD = re.compile(r'([a-z0-9-]+?)(?:\.([1-9][0-9]*))?\.(intent\.json|result\.json|stdout|stderr)')
WAIT_MAX = 128
ZERO_OID = '0' * 40
HUNK = re.compile(rb'@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@[^\n]*')
RELEASE_UNSTAGED = ' M CHANGELOG.md\n M package.json\n'
RELEASE_STAGED = 'M  CHANGELOG.md\nM  package.json\n'
DECISION_MAX = 1 << 20
SUCCESSOR_PATCH = B + '/R-successor-guide.patch'
HISTORICAL_PHASES = ('fetch-main', 'select-main', 'guide-apply', 'guide-commit', 'ff-bptr', 'readme-commit',
                     'kit-stage', 'kit-commit', 'candidate-p', 'npm-unpublished')
HANDOFFS = ('r68-mi-handoff-v1', 'r68-mi-handoff-v2')


class Stop(Exception):
    def __init__(self, code, held=False):
        super().__init__(code)
        self.held = held


def need(ok, code, held=False):
    if not ok:
        raise Stop(code, held)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def json_bytes(doc):
    return (json.dumps(doc, indent=1, sort_keys=True) + '\n').encode()


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_new(path, raw):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
    fsync_dir(os.path.dirname(path))


def regular(path):
    return os.path.isfile(path) and not os.path.islink(path)


def read_file(path, bound, code):
    need(regular(path), code)
    with open(path, 'rb') as handle:
        raw = handle.read(bound + 1)
    need(len(raw) <= bound, code)
    return raw


def read_json(path, code):
    try:
        return json.loads(read_file(path, DECISION_MAX, code))
    except ValueError:
        raise Stop(code)


def git(repo, *args):
    done = subprocess.run([GIT, '-C', repo] + list(args), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
    return done.returncode, done.stdout.decode('utf-8', 'replace')


def commit_of(repo, ref):
    code, out = git(repo, 'rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}')
    return out.strip() if code == 0 and HEX40.fullmatch(out.strip()) else None


def branch_of(repo):
    code, out = git(repo, 'symbolic-ref', '--quiet', 'HEAD')
    return out.strip() if code == 0 else None


def porcelain(repo):
    code, out = git(repo, 'status', '--porcelain=v1', '--untracked-files=all')
    need(code == 0, 'GIT_STATUS')
    return out


def git_bytes(repo, *args, stdin=None):
    done = subprocess.run([GIT, '-C', repo] + list(args), input=stdin, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=120)
    return done.returncode, done.stdout


def raw_diff(*args, repo=None):
    """Sorted [(old_mode, new_mode, old_blob, new_blob, status, path)] of ``git diff --raw`` in WT (or repo)."""
    code, out = git_bytes(WT if repo is None else repo, 'diff', '--raw', '--no-renames', '--full-index', '--no-abbrev', '-z', *args)
    need(code == 0, 'GIT_DIFF')
    items = out.split(b'\0')
    need(items[-1] == b'' and len(items) % 2 == 1, 'GIT_DIFF')
    rows = []
    try:
        for meta, path in zip(items[0:-1:2], items[1:-1:2]):
            parts = meta.decode('ascii').split(' ')
            need(len(parts) == 5 and parts[0].startswith(':'), 'GIT_DIFF')
            rows.append((parts[0][1:], parts[1], parts[2], parts[3], parts[4], path.decode('utf-8')))
    except UnicodeDecodeError:
        raise Stop('GIT_DIFF')
    return sorted(rows, key=lambda row: row[5])


def name_status(*args):
    code, out = git(WT, 'diff', '--name-status', '--no-renames', *args)
    need(code == 0, 'GIT_DIFF')
    return [tuple(line.split('\t', 1)) for line in out.splitlines()]


def ancestor(repo, older, newer):
    return git(repo, 'merge-base', '--is-ancestor', older, newer)[0] == 0


def tool(name):
    found = shutil.which(name)
    need(found is not None and os.path.isabs(found), 'TOOL_MISSING:' + name)
    return found


def decision(name):
    """A named decision file must exist as a regular file; HELD (nothing recorded) until it does."""
    path = DECISIONS[name]
    need(regular(path), 'DECISION_MISSING:' + name, held=True)
    return {'path': path, 'sha256': sha(read_file(path, DECISION_MAX, 'DECISION_UNREADABLE:' + name))}


def child_json(out, code):
    try:
        doc = json.loads(out)
    except ValueError:
        raise Stop(code)
    need(type(doc) is dict, code)
    return doc


# ------------------------------------------------------------------ records

def records():
    """{record: set(kinds)} for the record folder; any other file there is STOP."""
    if not os.path.lexists(RECORDS):
        return {}
    need(os.path.isdir(RECORDS) and not os.path.islink(RECORDS), 'RECORDS_NOT_A_DIRECTORY')
    found = {}
    for name in os.listdir(RECORDS):
        match = RECORD.fullmatch(name)
        need(match is not None and regular(os.path.join(RECORDS, name)), 'RECORD_POPULATION:' + name)
        record = match.group(1) + ('.' + match.group(2) if match.group(2) else '')
        found.setdefault(record, set()).add(match.group(3))
    return found


def result_of(record):
    doc = read_json(os.path.join(RECORDS, record + '.result.json'), 'RESULT_UNREADABLE:' + record)
    need(type(doc) is dict and type(doc.get('ok')) is bool, 'RESULT_UNREADABLE:' + record)
    return doc


def phase_records(found, phase):
    """Contiguous attempts; ordinary phases retain their historical unnumbered first record."""
    if PHASES[phase]['repeat']:
        need(phase not in found, 'RECORD_GAP:' + phase)
        return runs(found, phase)
    numbered = sorted(int(r.split('.', 1)[1]) for r in found if r.startswith(phase + '.'))
    need(not numbered or (phase in found and numbered == list(range(2, len(numbered) + 2))),
         'RECORD_GAP:' + phase)
    return ([phase] if phase in found else []) + ['%s.%d' % (phase, n) for n in numbered]


def latest_record(found, phase):
    done = phase_records(found, phase)
    return done[-1] if done else phase


def rerunnable(found, phase, record):
    need('result.json' in found[record], 'UNCERTAIN_NEVER_REPLAY:' + record)
    need('intent.json' not in found[record], 'INTENT_NEVER_REPLAY:' + record)
    doc = result_of(record)
    need(doc.get('phase') == phase and doc.get('record') == record, 'RETRY_RECORD_IDENTITY')
    need(doc.get('ok') is False and doc.get('state') == 'STOP_BEFORE_EFFECT',
         'POST_EFFECT_NEVER_REPLAY:' + record)
    return record


def retry_predecessors(found):
    """Only immediate, proven pre-effect predecessors of recorded reruns cease blocking the route."""
    skipped = set()
    for phase in ORDER:
        done = phase_records(found, phase)
        for previous, record in zip(done, done[1:]):
            need('result.json' in found[previous], 'UNCERTAIN_NEVER_REPLAY:' + previous)
            retry = not result_of(previous)['ok']
            if retry:
                rerunnable(found, phase, previous)
                skipped.add(previous)
            else:
                need(PHASES[phase]['repeat'], 'PHASE_ALREADY_RUN_NEVER_REPLAY')
            need(found[record] & {'intent.json', 'result.json'}, 'UNCERTAIN_NEVER_REPLAY:' + record)
            for kind in ('intent.json', 'result.json'):
                if kind in found[record]:
                    doc = read_json(RECORDS + '/' + record + '.' + kind, 'RETRY_LINK')
                    need(doc.get('retry_of') == (previous if retry else None), 'RETRY_LINK')
                    if retry:
                        need(doc.get('phase') == phase and doc.get('record') == record, 'RETRY_LINK')
    return skipped


def stopped(found, pending_retry=None):
    skipped = retry_predecessors(found)
    if pending_retry is not None:
        skipped.add(pending_retry)
    for record, kinds in sorted(found.items()):
        if record in skipped:
            continue
        need('result.json' in kinds, 'UNCERTAIN_NEVER_REPLAY:' + record)
        need(result_of(record)['ok'], 'STOPPED:' + record)


def runs(found, phase):
    """The numbered records of a repeatable phase, in order."""
    numbers = sorted(int(r.split('.', 1)[1]) for r in found if r.startswith(phase + '.'))
    need(numbers == list(range(1, len(numbers) + 1)), 'RECORD_GAP:' + phase)
    return ['%s.%d' % (phase, n) for n in numbers]


def complete(found, phase):
    if PHASES[phase].get('repeat'):
        done = runs(found, phase)
        return bool(done) and result_of(done[-1]).get('terminal') is True
    record = latest_record(found, phase)
    return record in found and result_of(record)['ok']


def derived(phase, key, pattern=HEX40):
    value = (result_of(latest_record(records(), phase)).get('derived') or {}).get(key)
    need(type(value) is str and pattern.fullmatch(value) is not None, 'DERIVED_MISSING:%s.%s' % (phase, key))
    return value


def selected_main():
    doc = read_json(FORMATION, 'FORMATION_RECEIPT')
    commit = (doc.get('selected_main') or {}).get('commit') if type(doc) is dict else None
    need(type(commit) is str and HEX40.fullmatch(commit) is not None, 'FORMATION_RECEIPT')
    return commit


def on_bptr(commit):
    need(branch_of(WT) == BPTR, 'WT_NOT_ON_BPTR')
    need(commit_of(WT, BPTR) == commit and commit_of(WT, 'HEAD') == commit, 'BPTR_NOT_AT:' + commit)


def on_main(commit, code):
    """The main checkout is on main, clean (nothing tracked, staged or untracked) and exactly at commit."""
    need(branch_of(MAIN) == 'refs/heads/main', 'MAIN_CHECKOUT_NOT_ON_MAIN')
    need(porcelain(MAIN) == '', 'MAIN_CHECKOUT_NOT_CLEAN')
    need(commit_of(MAIN, 'HEAD') == commit and commit_of(MAIN, 'refs/heads/main') == commit, code)


def origin_still(sel):
    """The last fetched origin/main is still SEL (no fetch here; main-guard fetches again before landing)."""
    need(commit_of(WT, ORIGIN_MAIN) == sel, 'MAIN_MOVED_SINCE_SELECTION')


def parents(repo, commit):
    return git(repo, 'rev-list', '--parents', '-n', '1', commit)[1].split()


def main_at_guide(sel, guide):
    """The unpublished coordinated interval: local main is still exactly the guide commit G (sole parent SEL),
    clean, and origin/main is still SEL. MI holds main quiet from guide-commit until main-verify or STOP."""
    on_main(guide, 'LOCAL_MAIN_NOT_GUIDE')
    need(parents(MAIN, guide) == [guide, sel], 'GUIDE_PARENT_NOT_SEL')
    origin_still(sel)


# ------------------------------------------------------------------ phases
# Each builder checks its pre-state (raising Stop before any record) and returns the plan: one argv (or a
# derive function), its cwd and timeout, the pre-state recorded in the intent, and a post-check that
# returns (ok, code, derived).

def ok(values=None):
    return True, None, values or {}


def fail(code):
    return False, code, {}


def fetch_main(_out):
    head = commit_of(WT, ORIGIN_MAIN)
    return ok({'origin_main': head}) if head else fail('ORIGIN_MAIN_MISSING')


def p_fetch_main():
    return {'argv': FETCH, 'pre': {'origin_main_before': commit_of(WT, ORIGIN_MAIN)}, 'post': fetch_main}


def p_select_main():
    need(not os.path.lexists(FORMATION), 'FORMATION_EXISTS')
    fetched = derived('fetch-main', 'origin_main')
    on_main(fetched, 'LOCAL_MAIN_NOT_ORIGIN')

    def post(out):
        doc = child_json(out, 'SELECT_OUTPUT')
        receipt = read_json(FORMATION, 'FORMATION_RECEIPT')
        producer = sha(read_file(RA + '/shipped-bytes.py', 1 << 20, 'GUARD_UNREADABLE'))
        if doc.get('state') != 'RECEIPT_WRITTEN' or selected_main() != fetched:
            return fail('SELECTED_NOT_FETCHED_MAIN')
        if receipt.get('producer', {}).get('sha256') != producer:
            return fail('SELECTION_PRODUCER')
        return ok({'SEL': fetched})
    return {'argv': GUARD + ['select-main', '--repo', WT, '--ref', ORIGIN_MAIN, '--out', FORMATION],
            'pre': {'origin_main': fetched}, 'post': post}


def p_ff_bptr():
    """b.ptr moves to the guide commit G from guide-commit's own result, never to a new selection."""
    sel = derived('select-main', 'SEL')
    guide = derived('guide-commit', 'G')
    need(branch_of(WT) == BPTR, 'WT_NOT_ON_BPTR')
    bptr = commit_of(WT, BPTR)
    need(bptr is not None and ancestor(WT, bptr, sel), 'BPTR_NOT_ANCESTOR_OF_SEL')
    main_at_guide(sel, guide)
    return {'argv': [GIT, '-C', WT, 'merge', '--ff-only', guide], 'pre': {'bptr': bptr, 'SEL': sel, 'G': guide},
            'post': lambda _o: ok() if commit_of(WT, BPTR) == guide == commit_of(WT, 'HEAD') else fail('BPTR_NOT_GUIDE')}


def reviewed_tracked():
    """(path, reviewed sha256, refusal prefix) of each tracked file the kit commit modifies in place, in order.
    Read at call time so a fixture scope's reviewed bytes apply."""
    return ((HELPER, HELPER_SHA256, 'HELPER'), (SCHED_TEST, SCHED_TEST_SHA256, 'SCHED_TEST'))


def tracked_lines():
    return [' M ' + path for path, _digest, _code in reviewed_tracked()]


def p_readme_commit():
    sel = derived('select-main', 'SEL')
    guide = derived('guide-commit', 'G')
    on_bptr(guide)
    main_at_guide(sel, guide)
    need(sha(read_file(WT + '/README.md', 1 << 22, 'README_UNREADABLE')) == README_SHA256, 'README_NOT_REVIEWED_BYTES')
    for path, digest, code in reviewed_tracked():
        need(sha(read_file(WT + '/' + path, 1 << 22, code + '_UNREADABLE')) == digest, code + '_NOT_REVIEWED_BYTES')
    lines = porcelain(WT).splitlines()
    allowed = [' M README.md'] + tracked_lines()
    rest = [line for line in lines if line not in allowed]
    need(len(rest) == len(lines) - len(allowed) and all(
        line.startswith('?? ') and KIT_PATH.fullmatch(line[3:]) for line in rest), 'README_PRE_STATE')

    def post(_out):
        head = commit_of(WT, 'HEAD')
        one = head is not None and parents(WT, head) == [head, guide]
        rows = raw_diff(guide, head)
        landed = len(rows) == 1 and rows[0][4:] == ('M', 'README.md') and rows[0][0] == rows[0][1]
        return ok({'readme_commit': head}) if one and landed else fail('README_LANDING_NOT_ONE_COMMIT')
    return {'argv': [GIT, '-C', WT, 'commit', '-F', MESSAGES + 'readme.txt', '--', 'README.md'],
            'pre': {'SEL': sel, 'G': guide, 'readme_sha256': README_SHA256}, 'post': post}


def intent_pre(record, key, code):
    """A value the named phase froze in its latest intent before its effect."""
    if record in PHASES and not PHASES[record]['repeat']:
        record = latest_record(records(), record)
    doc = read_json(os.path.join(RECORDS, record + '.intent.json'), code)
    need(type(doc) is dict and type(doc.get('pre')) is dict and key in doc['pre'], code)
    return doc['pre'][key]


def kit_expected():
    """The complete [mode, blob, path] set ``git add -- KIT_PATHS`` must stage: every untracked, non-ignored kit
    file as the working tree holds it before the effect. A symlink, a non-kit path or any other change refuses."""
    code, out = git_bytes(WT, 'ls-files', '-o', '--exclude-standard', '-z', '--', *KIT_PATHS)
    need(code == 0, 'GIT_LS_FILES')
    try:
        paths = sorted(p.decode('utf-8') for p in out.split(b'\0') if p)
    except UnicodeDecodeError:
        raise Stop('KIT_PATHS')
    need(paths and all(KIT_PATH.fullmatch(p) for p in paths), 'KIT_PATHS')
    need(sorted(porcelain(WT).splitlines()) == sorted(['?? ' + p for p in paths] + tracked_lines()),
         'KIT_PRE_STATE_NOT_KIT_ONLY')
    modes = []
    for path in paths:
        full = os.path.join(WT, path)
        need(regular(full), 'KIT_NOT_REGULAR:' + path)
        modes.append('100755' if os.stat(full).st_mode & 0o100 else '100644')
    code, out = git_bytes(WT, 'hash-object', '--stdin-paths', stdin=('\n'.join(paths) + '\n').encode())
    blobs = out.decode('ascii', 'replace').split()
    need(code == 0 and len(blobs) == len(paths) and all(HEX40.fullmatch(b) for b in blobs), 'KIT_HASH')
    return [[mode, blob, path] for mode, blob, path in zip(modes, blobs, paths)]


def tracked_expected():
    """[old_mode, old_blob, new_mode, new_blob, path] of each reviewed in-place modification, in reviewed_tracked
    order: HEAD's entry and the reviewed bytes."""
    rows = []
    for path, digest, prefix in reviewed_tracked():
        full = os.path.join(WT, path)
        need(regular(full) and sha(read_file(full, 1 << 22, prefix + '_UNREADABLE')) == digest, prefix + '_NOT_REVIEWED_BYTES')
        code, out = git(WT, 'ls-tree', '--full-tree', 'HEAD', '--', path)
        parts = out.split('\t', 1)[0].split(' ') if code == 0 else []
        need(len(parts) == 3 and parts[0] in ('100644', '100755') and parts[1] == 'blob' and HEX40.fullmatch(parts[2])
             and out.rstrip('\n').endswith('\t' + path), prefix + '_NOT_TRACKED')
        code, new = git(WT, 'hash-object', '--', path)
        need(code == 0 and HEX40.fullmatch(new.strip()) and new.strip() != parts[2], 'KIT_HASH')
        mode = '100755' if os.stat(full).st_mode & 0o100 else '100644'
        need(mode == parts[0], prefix + '_MODE_CHANGED')
        rows.append([parts[0], parts[2], mode, new.strip(), path])
    return rows


def kit_rows(expected, tracked):
    """The exact rows the frozen kit set allows: kit additions plus the reviewed in-place modifications, refusing a
    malformed frozen set."""
    need(type(expected) is list and expected and all(
        type(e) is list and len(e) == 3 and e[0] in ('100644', '100755') and type(e[1]) is str
        and HEX40.fullmatch(e[1]) and type(e[2]) is str and KIT_PATH.fullmatch(e[2]) for e in expected), 'KIT_INTENT_SHAPE')
    paths = [path for path, _digest, _code in reviewed_tracked()]
    need(type(tracked) is list and len(tracked) == len(paths) and all(
        type(t) is list and len(t) == 5 and t[0] in ('100644', '100755') and t[2] in ('100644', '100755')
        and all(type(h) is str and HEX40.fullmatch(h) for h in (t[1], t[3])) and t[4] == path
        for t, path in zip(tracked, paths)), 'KIT_INTENT_SHAPE')
    rows = [('000000', mode, ZERO_OID, blob, 'A', path) for mode, blob, path in expected]
    rows.extend((t[0], t[2], t[1], t[3], 'M', t[4]) for t in tracked)
    return sorted(rows, key=lambda row: row[5])


def staged_lines(want):
    return sorted(('M  ' if row[4] == 'M' else 'A  ') + row[5] for row in want)


def p_kit_stage():
    readme = derived('readme-commit', 'readme_commit')
    on_bptr(readme)
    main_at_guide(derived('select-main', 'SEL'), derived('guide-commit', 'G'))
    expected, tracked = kit_expected(), tracked_expected()
    want = kit_rows(expected, tracked)

    def post(_out):
        staged = sorted(porcelain(WT).splitlines()) == staged_lines(want)
        return ok() if raw_diff('--cached') == want and staged else fail('KIT_STAGE_NOT_EXPECTED')
    return {'argv': [GIT, '-C', WT, 'add', '--'] + list(KIT_PATHS) + [path for path, _digest, _code in reviewed_tracked()],
            'pre': {'HEAD': readme, 'expected_kit': expected, 'expected_tracked': tracked}, 'post': post}


def p_kit_commit():
    readme = derived('readme-commit', 'readme_commit')
    on_bptr(readme)
    main_at_guide(derived('select-main', 'SEL'), derived('guide-commit', 'G'))
    want = kit_rows(intent_pre('kit-stage', 'expected_kit', 'KIT_INTENT_SHAPE'),
                    intent_pre('kit-stage', 'expected_tracked', 'KIT_INTENT_SHAPE'))
    need(raw_diff('--cached') == want, 'KIT_STAGE_NOT_EXPECTED')
    need(sorted(porcelain(WT).splitlines()) == staged_lines(want), 'KIT_STAGE_NOT_EXPECTED')

    def post(_out):
        head = commit_of(WT, 'HEAD')
        return ok({'kit_commit': head}) if raw_diff(readme, head) == want and porcelain(WT) == '' \
            and commit_of(WT, 'HEAD^') == readme else fail('KIT_COMMIT_NOT_EXPECTED')
    return {'argv': [GIT, '-C', WT, 'commit', '-F', MESSAGES + 'kit.txt'], 'pre': {'HEAD': readme, 'kit_rows': len(want)},
            'post': post}


def git_blob_oid(raw):
    """Git's blob identity for index metadata, independent of files or the index on disk."""
    return hashlib.sha1(b'blob ' + str(len(raw)).encode('ascii') + b'\0' + raw).hexdigest().encode('ascii')


def apply_unified(old, patch):
    """Strict one-guide consumer shared by preview and adoption: Git full-index or plain unified.

    Only the expected a/b guide paths are allowed. Optional Git index identities bind both images;
    every hunk/context/count and final LF must agree. Other Git metadata and additional files refuse.
    """
    lines = patch.split(b'\n')
    need(lines[-1] == b'', 'GUIDE_PATCH_SHAPE')
    lines = lines[:-1]
    index_after = None
    if lines and lines[0].startswith(b'diff --git '):
        need(lines[0] == b'diff --git a/docs/testing-guide.md b/docs/testing-guide.md', 'GUIDE_PATCH_PATH')
        lines = lines[1:]
        if lines and lines[0].startswith(b'index '):
            match = re.fullmatch(rb'index ([0-9a-f]{40})\.\.([0-9a-f]{40})(?: 100644)?', lines[0])
            need(match is not None and match.group(1) == git_blob_oid(old), 'GUIDE_PATCH_INDEX')
            index_after = match.group(2)
            lines = lines[1:]
    need(len(lines) > 2 and lines[0].startswith(b'--- ') and lines[1].startswith(b'+++ '), 'GUIDE_PATCH_SHAPE')
    need(lines[0] == b'--- a/docs/testing-guide.md' and lines[1] == b'+++ b/docs/testing-guide.md',
         'GUIDE_PATCH_PATH')
    src = old.split(b'\n')
    need(src[-1] == b'', 'GUIDE_PATCH_SHAPE')
    src = src[:-1]
    out, pos, i = [], 0, 2
    while i < len(lines):
        match = HUNK.fullmatch(lines[i])
        need(match is not None, 'GUIDE_PATCH_SHAPE')
        old_count = int(match.group(2) or b'1')
        new_count = int(match.group(4) or b'1')
        start = int(match.group(1)) - 1 if old_count else int(match.group(1))
        need(pos <= start <= len(src), 'GUIDE_PATCH_SHAPE')
        out += src[pos:start]
        pos, i, seen_old, seen_new = start, i + 1, 0, 0
        # Stop at the declared hunk boundary so second-file headers can never be hunk data.
        while i < len(lines) and (seen_old < old_count or seen_new < new_count):
            tag, body = lines[i][:1], lines[i][1:]
            if tag in (b' ', b'-'):
                need(pos < len(src) and src[pos] == body, 'GUIDE_PATCH_CONTEXT')
                pos, seen_old = pos + 1, seen_old + 1
            need(tag in (b' ', b'-', b'+'), 'GUIDE_PATCH_SHAPE')
            if tag in (b' ', b'+'):
                out.append(body)
                seen_new += 1
            need(seen_old <= old_count and seen_new <= new_count, 'GUIDE_PATCH_SHAPE')
            i += 1
        need(seen_old == old_count and seen_new == new_count, 'GUIDE_PATCH_SHAPE')
    result = b'\n'.join(out + src[pos:]) + b'\n'
    need(index_after is None or index_after == git_blob_oid(result), 'GUIDE_PATCH_INDEX')
    return result


def guide_expected(paths, patch):
    """Freeze the one guide path's exact (mode, old blob, new blob, new bytes digest) in the main checkout's
    index before the apply."""
    need(len(paths) == 1, 'GUIDE_PATCH_SHAPE')
    path = paths[0]
    code, out = git(MAIN, 'ls-files', '-s', '--', path)
    fields = out.split()
    need(code == 0 and len(fields) == 4 and fields[0] in ('100644', '100755') and HEX40.fullmatch(fields[1])
         and fields[2] == '0' and fields[3] == path, 'GUIDE_PRE_STATE')
    code, old = git_bytes(MAIN, 'cat-file', 'blob', fields[1])
    need(code == 0, 'GUIDE_PRE_STATE')
    new = apply_unified(old, patch)
    code, blob = git_bytes(MAIN, 'hash-object', '--stdin', '--path=' + path, stdin=new)
    blob = blob.decode('ascii', 'replace').strip()
    need(code == 0 and HEX40.fullmatch(blob) is not None and blob != fields[1], 'GUIDE_PRE_STATE')
    return {'path': path, 'mode': fields[0], 'old_blob': fields[1], 'new_blob': blob, 'new_sha256': sha(new)}


def guide_row(guide):
    need(type(guide) is dict and set(guide) == {'path', 'mode', 'old_blob', 'new_blob', 'new_sha256'}, 'GUIDE_INTENT_SHAPE')
    return [(guide['mode'], guide['mode'], guide['old_blob'], guide['new_blob'], 'M', guide['path'])]


def p_guide_apply():
    """The User-approved patch is applied in the clean main checkout at SEL, before any b.ptr effect."""
    ok_doc = decision('user_ok_guide')
    doc = read_json(DECISIONS['user_ok_guide'], 'DECISION_UNREADABLE:user_ok_guide')
    ref = ((doc or {}).get('user_ok') or {}).get('reference') if type(doc) is dict else None
    need(type(doc) is dict and set(doc) == {'user_ok'} and type(doc['user_ok']) is dict
         and set(doc['user_ok']) == {'patch_sha256', 'reference'} and doc['user_ok']['patch_sha256'] == PATCH_SHA256
         and type(ref) is str and 0 < len(ref.strip()) <= 256 and HEX64.search(ref) is None, 'USER_OK_SHAPE')
    need(sha(read_file(PATCH, 1 << 22, 'GUIDE_PATCH_UNREADABLE')) == PATCH_SHA256, 'GUIDE_PATCH_NOT_REVIEWED_BYTES')
    sel = derived('select-main', 'SEL')
    on_main(sel, 'LOCAL_MAIN_NOT_SEL')
    origin_still(sel)
    code, listed = git(MAIN, 'apply', '--numstat', PATCH)
    paths = sorted(line.split('\t')[2] for line in listed.splitlines())
    need(code == 0 and paths, 'GUIDE_PATCH_UNREADABLE')
    need(git(MAIN, 'apply', '--check', '--index', PATCH)[0] == 0, 'GUIDE_PATCH_DOES_NOT_APPLY')
    guide = guide_expected(paths, read_file(PATCH, 1 << 22, 'GUIDE_PATCH_UNREADABLE'))
    want = guide_row(guide)

    def post(_out):
        written = sha(read_file(os.path.join(MAIN, guide['path']), 1 << 24, 'GUIDE_UNREADABLE'))
        return ok() if raw_diff('--cached', repo=MAIN) == want and porcelain(MAIN) == 'M  %s\n' % guide['path'] \
            and commit_of(MAIN, 'HEAD') == sel and written == guide['new_sha256'] else fail('GUIDE_STAGE_NOT_EXPECTED')
    return {'argv': [GIT, '-C', MAIN, 'apply', '--index', PATCH],
            'pre': {'SEL': sel, 'main_head': sel, 'user_ok': ok_doc, 'paths': paths, 'guide': guide}, 'post': post}


def p_guide_commit():
    """G: one commit on local main whose sole parent is SEL and whose only delta is the frozen guide row. G is
    not pushed here; main is published only once, SEL to P, by push-main."""
    sel = derived('select-main', 'SEL')
    need(branch_of(MAIN) == 'refs/heads/main', 'MAIN_CHECKOUT_NOT_ON_MAIN')
    need(commit_of(MAIN, 'HEAD') == sel == commit_of(MAIN, 'refs/heads/main'), 'LOCAL_MAIN_NOT_SEL')
    origin_still(sel)
    want = guide_row(intent_pre('guide-apply', 'guide', 'GUIDE_INTENT_SHAPE'))
    need(raw_diff('--cached', repo=MAIN) == want and porcelain(MAIN) == 'M  %s\n' % want[0][5],
         'GUIDE_STAGE_NOT_EXPECTED')

    def post(_out):
        head = commit_of(MAIN, 'HEAD')
        one = head is not None and head == commit_of(MAIN, 'refs/heads/main') and parents(MAIN, head) == [head, sel]
        return ok({'G': head}) if one and porcelain(MAIN) == '' and raw_diff(sel, head, repo=MAIN) == want \
            and commit_of(WT, ORIGIN_MAIN) == sel else fail('GUIDE_COMMIT')
    return {'argv': [GIT, '-C', MAIN, 'commit', '-F', MESSAGES + 'guide.txt'], 'pre': {'SEL': sel, 'main_head': sel},
            'post': post}


def link_target_in(commit):
    """The guide patch's link target is an ordinary file committed in commit: one blob entry of mode 100644 or
    100755, never absent, a directory, a symlink or a gitlink."""
    code, out = git(WT, 'ls-tree', '--full-tree', commit, '--', GUIDE_LINK_TARGET)
    parts = out.split('\t', 1) if code == 0 else []
    meta = parts[0].split(' ') if len(parts) == 2 else []
    return len(meta) == 3 and meta[0] in ('100644', '100755') and meta[1] == 'blob' \
        and HEX40.fullmatch(meta[2]) is not None and parts[1] == GUIDE_LINK_TARGET + '\n'


def p_candidate_p():
    """P is the kit commit on the real chain SEL -> G -> README -> kit, with main still quiet at G, and carries the
    guide's link target, so the guide main publishes at P never links to a missing file."""
    sel = derived('select-main', 'SEL')
    guide = derived('guide-commit', 'G')
    readme = derived('readme-commit', 'readme_commit')
    kit = derived('kit-commit', 'kit_commit')

    def derive():
        on_bptr(kit)
        main_at_guide(sel, guide)
        chain = parents(WT, kit) == [kit, readme] and parents(WT, readme) == [readme, guide] \
            and parents(WT, guide) == [guide, sel]
        if porcelain(WT) != '' or not chain or git(WT, 'rev-list', '--count', sel + '..' + kit)[1].strip() != '3':
            return fail('CANDIDATE_P_SHAPE')
        if not link_target_in(kit):
            return fail('GUIDE_LINK_TARGET_NOT_IN_P')
        return ok({'P': kit})
    return {'derive': derive, 'pre': {'SEL': sel, 'G': guide, 'readme_commit': readme, 'HEAD': kit,
                                      'guide_link_target': GUIDE_LINK_TARGET}}


def npm_versions_absent(returncode, raw, version=VERSION):
    """Pure check of one ``npm view PACKAGE versions --json`` answer from the canonical registry. Passes only
    on exit 0 with UTF-8 JSON of at most NPM_VIEW_MAX accepted bytes that is a non-empty list of version
    strings (or npm's single string for a one-version package) not naming ``version``. Any other exit,
    size, encoding or shape STOPs: an error is never read as absence. The bound limits what is accepted after
    run_child has captured the whole answer; it does not limit the capture."""
    if returncode != 0:
        return fail('NPM_VIEW_EXIT')
    if type(raw) is not bytes or len(raw) > NPM_VIEW_MAX:
        return fail('NPM_VIEW_OVERSIZE')
    try:
        doc = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        return fail('NPM_VIEW_MALFORMED')
    versions = [doc] if type(doc) is str else doc
    if type(versions) is not list or not versions or \
            not all(type(v) is str and NPM_VERSION.fullmatch(v) is not None for v in versions):
        return fail('NPM_VIEW_SHAPE')
    if version in versions:
        return fail('VERSION_ALREADY_PUBLISHED')
    return ok({'published_versions': len(versions), 'versions_sha256': sha(raw)})


def p_npm_unpublished():
    return {'argv': [tool('npm'), 'view', PACKAGE, 'versions', '--json', '--registry=' + NPM_REGISTRY], 'cwd': WT,
            'pre': {'P': derived('candidate-p', 'P'), 'registry': NPM_REGISTRY}, 'raw': True, 'timeout': 120,
            'post': lambda raw: npm_versions_absent(0, raw)}


def historical_bindings():
    """The original population stays opaque evidence; never write, repair or replay it."""
    found = records()
    stopped({name: kinds for name, kinds in found.items() if name.split('.')[0] in HISTORICAL_PHASES})
    selected = {latest_record(found, phase) for phase in HISTORICAL_PHASES}
    expected = {latest_record(found, phase) + '.' + kind for phase in HISTORICAL_PHASES
                for kind in (('intent.json', 'result.json') if phase == 'candidate-p'
                             else ('intent.json', 'result.json', 'stdout', 'stderr'))}
    actual = {name + '.' + kind for name, kinds in found.items()
              if name in selected for kind in kinds}
    need(actual == expected and len(actual) == 38, 'SUCCESSOR_HISTORY_POPULATION')
    npm_record = latest_record(found, 'npm-unpublished')
    npm = result_of(npm_record)
    raw = read_file(RECORDS + '/' + npm_record + '.stdout', NPM_VIEW_MAX, 'SUCCESSOR_NPM_EVIDENCE')
    err = read_file(RECORDS + '/' + npm_record + '.stderr', DECISION_MAX, 'SUCCESSOR_NPM_EVIDENCE')
    passed, why, values = npm_versions_absent(npm.get('exit'), raw)
    need(passed and npm.get('state') == 'EXITED' and npm.get('code') is None
         and npm.get('stdout') == digest_text(raw) and npm.get('stderr') == digest_text(err)
         and npm.get('derived') == values, 'SUCCESSOR_NPM_EVIDENCE')
    need(intent_pre('npm-unpublished', 'P', 'SUCCESSOR_NPM_EVIDENCE') == derived('candidate-p', 'P'),
         'SUCCESSOR_NPM_EVIDENCE')
    return {name: sha(read_file(RECORDS + '/' + name, 1 << 24, 'SUCCESSOR_HISTORY_UNREADABLE'))
            for name in sorted(name + '.' + kind for name, kinds in found.items()
                               if name.split('.')[0] in HISTORICAL_PHASES for kind in kinds)}


def handoff_bindings():
    def unreadable(_error):
        raise Stop('SUCCESSOR_HANDOFF')
    bound = {}
    for folder in HANDOFFS:
        base = B + '/' + folder
        need(os.path.isdir(base) and not os.path.islink(base), 'SUCCESSOR_HANDOFF')
        for root, dirs, files in os.walk(base, followlinks=False, onerror=unreadable):
            need(all(not os.path.islink(root + '/' + d) for d in dirs), 'SUCCESSOR_HANDOFF')
            for name in sorted(files):
                path = root + '/' + name
                bound[os.path.relpath(path, B)] = sha(read_file(path, 1 << 24, 'SUCCESSOR_HANDOFF'))
        need(any(p.startswith(folder + '/') for p in bound), 'SUCCESSOR_HANDOFF')
    return dict(sorted(bound.items()))


def commit_bindings(commit):
    """A full commit, its tree and every recursive leaf's mode/type/object ID; no working-tree inference."""
    need(type(commit) is str and HEX40.fullmatch(commit) is not None
         and commit_of(WT, commit) == commit, 'SUCCESSOR_FULL_COMMIT')
    code, tree = git(WT, 'rev-parse', '--verify', commit + '^{tree}')
    tree = tree.strip()
    need(code == 0 and HEX40.fullmatch(tree) is not None, 'SUCCESSOR_TREE')
    code, raw = git_bytes(WT, 'ls-tree', '-r', '-z', '--full-tree', commit)
    need(code == 0 and raw.endswith(b'\0'), 'SUCCESSOR_ENTRIES')
    entries = []
    try:
        for row in raw[:-1].split(b'\0'):
            meta, path = row.decode('utf-8').split('\t', 1)
            mode, kind, oid = meta.split(' ')
            need(mode in ('100644', '100755', '120000', '160000') and kind in ('blob', 'commit')
                 and HEX40.fullmatch(oid) is not None, 'SUCCESSOR_ENTRIES')
            entries.append([mode, kind, oid, path])
    except (UnicodeDecodeError, ValueError):
        raise Stop('SUCCESSOR_ENTRIES')
    return {'commit': commit, 'tree': tree, 'entries': sorted(entries, key=lambda e: e[3])}


def attempt_paths(attempt):
    need(type(attempt) is int and attempt >= 2, 'SUCCESSOR_ATTEMPT_PATHS')
    return {'patch': SUCCESSOR_PATCH,
            'decision': B + '/R-successor-decision.attempt-%d.json' % attempt}


def successor_paths(inputs=None):
    if inputs is None:
        return {'patch': SUCCESSOR_PATCH, 'decision': DECISIONS['successor']}
    match = re.fullmatch(re.escape(B + '/R-successor-decision.attempt-') + r'([1-9][0-9]*)\.json',
                         inputs.get('decision', ''))
    need(match is not None and inputs == attempt_paths(int(match.group(1))), 'SUCCESSOR_ATTEMPT_PATHS')
    return inputs


def guide_bytes(old, candidate, patch):
    code, before = git_bytes(WT, 'cat-file', 'blob', old + ':docs/testing-guide.md')
    need(code == 0, 'SUCCESSOR_GUIDE_PATCH')
    expected = apply_unified(before, patch)
    code, after = git_bytes(WT, 'cat-file', 'blob', candidate + ':docs/testing-guide.md')
    need(code == 0 and expected == after and expected != before, 'SUCCESSOR_GUIDE_PATCH')
    return expected


def folder_digests(folder):
    need(os.path.isdir(folder) and not os.path.islink(folder), 'SUCCESSOR_FREEZE')
    result = {}
    def unreadable(_error):
        raise Stop('SUCCESSOR_FREEZE')
    for root, dirs, files in os.walk(folder, followlinks=False, onerror=unreadable):
        need(all(not os.path.islink(root + '/' + d) for d in dirs), 'SUCCESSOR_FREEZE')
        for name in files:
            path = root + '/' + name
            result[os.path.relpath(path, B)] = sha(read_file(path, 1 << 24, 'SUCCESSOR_FREEZE'))
    need(result, 'SUCCESSOR_FREEZE')
    return dict(sorted(result.items()))


def retained_adoption_inputs():
    paths = [SUCCESSOR_PATCH, DECISIONS['successor'], RECORDS + '/successor-adopt.result.json']
    retained = {os.path.relpath(p, B): sha(read_file(p, 1 << 24, 'SUCCESSOR_RETAINED_INPUT')) for p in paths}
    retained.update(folder_digests(B + '/r68-mi-handoff-v3'))
    return dict(sorted(retained.items()))


def committed_successor(commit):
    bound = commit_bindings(commit)
    old = derived('candidate-p', 'P')
    need(commit != old and ancestor(WT, old, commit), 'SUCCESSOR_NOT_DESCENDANT')
    on_bptr(commit)
    need(porcelain(WT) == '', 'TREE_NOT_CLEAN')
    code, driver = git_bytes(WT, 'cat-file', 'blob', commit + ':tests/release-acceptance/mi-phase.py')
    need(code == 0 and driver == read_file(RA + '/mi-phase.py', 1 << 20, 'DRIVER_UNREADABLE'),
         'SUCCESSOR_DRIVER_NOT_COMMITTED')
    return bound


def freeze_v3_attempt2(commit):
    """Metadata custody from full committed blobs only; never execute/import the frozen Source."""
    found = records()
    previous = latest_record(found, 'successor-adopt')
    need(previous in found, 'RETRY_FAILED_RESULT_MISSING')
    rerunnable(found, 'successor-adopt', previous)
    stopped(found, previous)
    bound = committed_successor(commit)
    history, handoffs, retained = historical_bindings(), handoff_bindings(), retained_adoption_inputs()
    source = []
    for mode, kind, oid, path in bound['entries']:
        if not (KIT_PATH.fullmatch(path) or path in ('README.md', 'docs/testing-guide.md', HELPER, SCHED_TEST)):
            continue
        need(kind == 'blob' and mode in ('100644', '100755'), 'SUCCESSOR_FREEZE_SOURCE')
        code, raw = git_bytes(WT, 'cat-file', 'blob', oid)
        need(code == 0 and raw == read_file(WT + '/' + path, 1 << 24, 'SUCCESSOR_FREEZE_SOURCE'),
             'SUCCESSOR_FREEZE_SOURCE')
        source.append({'path': WT + '/' + path, 'git_mode': mode, 'git_blob': oid, 'sha256': sha(raw)})
    need(source, 'SUCCESSOR_FREEZE_SOURCE')
    provenance = {'kind': 'R113_V3_ATTEMPT_2_METADATA_ONLY', 'successor': bound,
                  'source': source, 'old_records': history, 'handoffs': handoffs,
                  'retained_inputs': retained, 'prior_failed_record': previous,
                  'failed_result_sha256': sha(read_file(RECORDS + '/' + previous + '.result.json',
                                                       DECISION_MAX, 'SUCCESSOR_FREEZE'))}
    folder = B + '/r68-mi-handoff-v3-attempt-2'
    need(not os.path.lexists(folder), 'SUCCESSOR_FREEZE_ALREADY_EXISTS')
    os.mkdir(folder, 0o700)
    fsync_dir(B)
    raw = json_bytes(provenance)
    write_new(folder + '/provenance.json', raw)
    rows = {row['path']: row['sha256'] for row in source}
    rows.update({RECORDS + '/' + p: h for p, h in history.items()})
    rows.update({B + '/' + p: h for p, h in {**handoffs, **retained}.items()})
    rows[folder + '/provenance.json'] = sha(raw)
    manifest = ''.join(h + '  ' + p + '\n' for p, h in sorted(rows.items())).encode()
    write_new(folder + '/frozen-files.sha256', manifest)
    return {'folder': folder, 'manifest_sha256': sha(manifest), 'commit': commit, 'tree': bound['tree']}


def attempt2_freeze(commit):
    folder = B + '/r68-mi-handoff-v3-attempt-2'
    doc = read_json(folder + '/provenance.json', 'SUCCESSOR_FREEZE')
    previous = doc.get('prior_failed_record')
    need(type(previous) is str and previous in phase_records(records(), 'successor-adopt'), 'SUCCESSOR_FREEZE')
    rerunnable(records(), 'successor-adopt', previous)
    need(doc.get('kind') == 'R113_V3_ATTEMPT_2_METADATA_ONLY'
         and doc.get('successor') == commit_bindings(commit)
         and doc.get('old_records') == historical_bindings() and doc.get('handoffs') == handoff_bindings()
         and doc.get('retained_inputs') == retained_adoption_inputs()
         and doc.get('failed_result_sha256') == sha(read_file(RECORDS + '/' + previous + '.result.json',
                                                               DECISION_MAX, 'SUCCESSOR_FREEZE')), 'SUCCESSOR_FREEZE')
    manifest = read_file(folder + '/frozen-files.sha256', 1 << 22, 'SUCCESSOR_FREEZE')
    expected = {row['path']: row['sha256'] for row in doc['source']}
    expected.update({RECORDS + '/' + p: h for p, h in doc['old_records'].items()})
    expected.update({B + '/' + p: h for p, h in {**doc['handoffs'], **doc['retained_inputs']}.items()})
    expected[folder + '/provenance.json'] = sha(read_file(folder + '/provenance.json', DECISION_MAX, 'SUCCESSOR_FREEZE'))
    need(manifest == ''.join(h + '  ' + p + '\n' for p, h in sorted(expected.items())).encode(), 'SUCCESSOR_FREEZE')
    # A later release commit may change WT. Recheck Source against the adopted commit, not a new HEAD.
    selected = [entry for entry in doc['successor']['entries'] if KIT_PATH.fullmatch(entry[3])
                or entry[3] in ('README.md', 'docs/testing-guide.md', HELPER, SCHED_TEST)]
    need([[row['git_mode'], 'blob', row['git_blob'], os.path.relpath(row['path'], WT)]
          for row in doc['source']] == selected, 'SUCCESSOR_FREEZE')
    for row in doc['source']:
        path = os.path.relpath(row['path'], WT)
        need([row['git_mode'], 'blob', row['git_blob'], path] in doc['successor']['entries'], 'SUCCESSOR_FREEZE')
        code, raw = git_bytes(WT, 'cat-file', 'blob', row['git_blob'])
        need(code == 0 and sha(raw) == row['sha256'], 'SUCCESSOR_FREEZE')
    return folder_digests(folder)


def successor_bindings(commit, inputs=None, validate_patch=True):
    """Preview validates exactly the patch adoption will use before emitting any bindings."""
    paths = successor_paths(inputs)
    result = {'original': {'SEL': derived('select-main', 'SEL'), 'G': derived('guide-commit', 'G'),
                           'README': derived('readme-commit', 'readme_commit'), 'P': derived('candidate-p', 'P')},
              'successor': commit_bindings(commit), 'old_records': historical_bindings(),
              'handoffs': handoff_bindings(),
              'guide_patch_sha256': sha(read_file(paths['patch'], 1 << 22, 'SUCCESSOR_GUIDE_PATCH'))}
    if inputs is not None:
        result.update(inputs=paths, retained_inputs=retained_adoption_inputs(), v3_attempt2=attempt2_freeze(commit))
    if validate_patch:
        guide_bytes(result['original']['P'], commit, read_file(paths['patch'], 1 << 22, 'SUCCESSOR_GUIDE_PATCH'))
    return result


def successor_decision(inputs=None):
    paths = successor_paths(inputs)
    def selected_decision():
        need(regular(paths['decision']), 'DECISION_MISSING:successor', held=True)
        return {'path': paths['decision'], 'sha256': sha(read_file(paths['decision'], DECISION_MAX, 'SUCCESSOR_DECISION'))}
    made = selected_decision()
    doc = read_json(paths['decision'], 'SUCCESSOR_DECISION')
    need(type(doc) is dict and set(doc) == {'kind', 'approval_reference', 'guide_approval_reference', 'bindings'}
         and doc['kind'] == 'R_SUCCESSOR_ADOPTION_V1', 'SUCCESSOR_DECISION')
    for key in ('approval_reference', 'guide_approval_reference'):
        ref = doc[key]
        need(type(ref) is str and 0 < len(ref.strip()) <= 256 and HEX64.search(ref) is None, 'SUCCESSOR_DECISION')
    bindings = doc['bindings']
    need(type(bindings) is dict and type(bindings.get('successor')) is dict, 'SUCCESSOR_DECISION')
    actual = successor_bindings(bindings['successor'].get('commit'), inputs, validate_patch=False)
    need(bindings == actual, 'SUCCESSOR_BINDING_MISMATCH')
    # Detect a decision replacement while reading it; no approval or binding is synthesized here.
    need(made == selected_decision(), 'SUCCESSOR_DECISION_CHANGED')
    return made, actual


def p_successor_adopt(inputs=None):
    paths = successor_paths(inputs)
    made, bindings = successor_decision(inputs)
    old, candidate = bindings['original']['P'], bindings['successor']['commit']
    need(candidate != old and ancestor(WT, old, candidate), 'SUCCESSOR_NOT_DESCENDANT')
    on_bptr(candidate)
    need(porcelain(WT) == '', 'TREE_NOT_CLEAN')
    main_at_guide(bindings['original']['SEL'], bindings['original']['G'])
    need(selected_main() == bindings['original']['SEL'], 'FORMATION_RECEIPT')
    rows = raw_diff(old, candidate)
    need(rows and all((KIT_PATH.fullmatch(r[5]) or r[5] == 'docs/testing-guide.md')
                     and r[1] in ('100644', '100755')
                     and ((r[4] == 'M' and r[0] == r[1]) or (r[4] == 'A' and r[0] == '000000'))
                     for r in rows), 'SUCCESSOR_SCOPE_OR_MODE')
    code, old_guide = git_bytes(WT, 'cat-file', 'blob', old + ':docs/testing-guide.md')
    need(code == 0, 'SUCCESSOR_GUIDE_PATCH')
    expected = apply_unified(old_guide, read_file(paths['patch'], 1 << 22, 'SUCCESSOR_GUIDE_PATCH'))
    code, new_guide = git_bytes(WT, 'cat-file', 'blob', candidate + ':docs/testing-guide.md')
    need(code == 0 and expected == new_guide and expected != old_guide, 'SUCCESSOR_GUIDE_PATCH')
    code, driver = git_bytes(WT, 'cat-file', 'blob', candidate + ':tests/release-acceptance/mi-phase.py')
    need(code == 0 and driver == read_file(RA + '/mi-phase.py', 1 << 20, 'DRIVER_UNREADABLE'),
         'SUCCESSOR_DRIVER_NOT_COMMITTED')
    need(link_target_in(candidate), 'GUIDE_LINK_TARGET_NOT_IN_P')

    def derive():
        # The dispatcher records the intent first. Only these new phase records may be written.
        again, actual = successor_decision(inputs)
        need(again == made and actual == bindings, 'SUCCESSOR_DECISION_CHANGED')
        on_bptr(candidate)
        need(porcelain(WT) == '', 'TREE_NOT_CLEAN')
        main_at_guide(bindings['original']['SEL'], bindings['original']['G'])
        return ok({'P': candidate, 'bindings_sha256': sha(json_bytes(bindings)), 'decision': made})
    return {'derive': derive, 'pre': {'decision': made, 'bindings': bindings}}


def current_candidate():
    """The single C/D/release selection: the passing adoption, its unchanged decision and full bindings."""
    record = latest_record(records(), 'successor-adopt')
    doc = result_of(record)
    need(doc.get('ok') is True and doc.get('exit') == 0 and doc.get('state') == 'DERIVED'
         and doc.get('code') is None, 'SUCCESSOR_NOT_ADOPTED')
    inputs = attempt_paths(int(record.split('.')[1])) if '.' in record else None
    made, bindings = successor_decision(inputs)
    p = bindings['successor']['commit']
    need(doc.get('derived') == {'P': p, 'bindings_sha256': sha(json_bytes(bindings)), 'decision': made}
         and intent_pre(record, 'decision', 'SUCCESSOR_INTENT') == made
         and intent_pre(record, 'bindings', 'SUCCESSOR_INTENT') == bindings, 'SUCCESSOR_NOT_ADOPTED')
    return p


def bootstrap(which, verb):
    """One committed bootstrap.py phase for the precheck at P ('pre') or for R ('r')."""
    attempt, authority = ATTEMPTS[which]

    def build():
        commit = current_candidate() if which == 'pre' else derived('release-tag', 'R')
        if verb in ('render', 'prepare', 'check-prepared', 'submit'):
            on_bptr(commit)
        if verb == 'prepare':
            need(not os.path.lexists(attempt), 'ATTEMPT_EXISTS')
        if verb == 'validate':
            need(not os.path.lexists(authority), 'AUTHORITY_EXISTS')
        argv = {'render': ['render', '--repo', WT, '--commit', commit],
                'prepare': ['prepare', '--repo', WT, '--commit', commit, '--attempt', attempt, '--apply'],
                'check-prepared': ['check-prepared', '--repo', WT, '--commit', commit, '--attempt', attempt],
                'submit': ['submit', '--repo', WT, '--commit', commit, '--attempt', attempt, '--apply'],
                'wait': ['collect', '--attempt', attempt, '--phase', 'wait'],
                'status': ['collect', '--attempt', attempt, '--phase', 'status'],
                'results': ['collect', '--attempt', attempt, '--phase', 'results'],
                'retain': ['retain', '--attempt', attempt],
                'validate': ['validate', '--repo', WT, '--commit', commit, '--attempt', attempt, '--out', authority]}[verb]
        expected = {'render': 'RENDER_PREVIEW_NO_BUNDLE', 'prepare': 'PREPARED_ONLY',
                    'check-prepared': 'PREPARED_CHECKED_NOT_SUBMITTED', 'submit': 'CONFIRMED', 'wait': 'RETAINED',
                    'status': 'RETAINED', 'results': 'RETAINED', 'retain': 'RETAINED',
                    'validate': 'VALIDATED_NOT_ADMISSION'}[verb]

        def post(out):
            doc = child_json(out, 'BOOTSTRAP_OUTPUT')
            if doc.get('state') != expected:
                return fail('BOOTSTRAP_STATE:' + str(doc.get('state') or doc.get('code')))
            values = {k: doc[k] for k in ('job', 'packet_seal', 'context_seal') if type(doc.get(k)) is str}
            if verb in ('wait', 'status', 'results'):
                stem = os.path.join(attempt, str(doc.get('record')))
                exit_doc = read_json(stem + '.exit.json', 'PHASE_EXIT_UNREADABLE')
                if exit_doc != {'returncode': 0}:
                    return fail('SCHEDULER_EXIT:' + verb)
                if verb == 'wait':
                    answer = read_json(stem + '.stdout', 'WAIT_UNREADABLE')
                    if type(answer) is not dict or type(answer.get('timed_out')) is not bool:
                        return fail('WAIT_SHAPE')
                    values['terminal'] = not answer['timed_out']
            return ok(values)
        return {'argv': BOOTSTRAP + argv, 'timeout': 7200 if verb == 'prepare' else 900,
                'pre': {'commit': commit, 'attempt': attempt}, 'post': post}
    return build


def p_main_guard():
    sel = derived('select-main', 'SEL')
    guide = derived('guide-commit', 'G')
    p = current_candidate()
    on_bptr(p)
    main_at_guide(sel, guide)

    def post(_o):
        if commit_of(WT, ORIGIN_MAIN) != sel:
            return fail('MAIN_MOVED_SINCE_SELECTION')
        main_at_guide(sel, guide)
        return ok()
    return {'argv': FETCH, 'pre': {'SEL': sel, 'G': guide, 'P': p}, 'post': post}


def p_local_main():
    """Local main moves G -> P (fast-forward only); it was G, never SEL, since guide-commit."""
    sel = derived('select-main', 'SEL')
    guide = derived('guide-commit', 'G')
    p = current_candidate()
    on_bptr(p)
    main_at_guide(sel, guide)
    need(ancestor(MAIN, guide, p), 'LOCAL_MAIN_NOT_ANCESTOR_OF_P')
    return {'argv': [GIT, '-C', MAIN, 'merge', '--ff-only', p], 'pre': {'local_main': guide, 'SEL': sel, 'G': guide, 'P': p},
            'post': lambda _o: ok() if commit_of(MAIN, 'HEAD') == p == commit_of(MAIN, 'refs/heads/main')
            and porcelain(MAIN) == '' else fail('LOCAL_MAIN_NOT_P')}


def p_push_main():
    """The one publication of main: a normal (non-forced) push SEL -> P; G reaches origin only inside P."""
    sel = derived('select-main', 'SEL')
    p = current_candidate()
    on_bptr(p)
    on_main(p, 'LOCAL_MAIN_NOT_P')
    origin_still(sel)
    return {'argv': [GIT, '-C', WT, 'push', 'origin', 'refs/heads/main:refs/heads/main'], 'pre': {'SEL': sel, 'P': p},
            'timeout': 300, 'post': lambda _o: ok()}


def p_main_verify():
    p = current_candidate()
    return {'argv': FETCH, 'pre': {'P': p},
            'post': lambda _o: ok() if commit_of(WT, ORIGIN_MAIN) == p == commit_of(WT, BPTR)
            == commit_of(MAIN, 'refs/heads/main') else fail('MAIN_NOT_P')}


def at_published_p():
    """The release gates run at P only while b.ptr, local main and origin/main (main-verify's fetch) all equal P."""
    p = current_candidate()
    on_bptr(p)
    on_main(p, 'LOCAL_MAIN_NOT_P')
    need(commit_of(WT, ORIGIN_MAIN) == p, 'MAIN_NOT_P')
    need(porcelain(WT) == '', 'TREE_NOT_CLEAN')
    return p


def npm_auth(out):
    """CONTRIBUTING preflight gate 4 (SR-2.4): exit 0 is the gate; the answer must be one non-empty line."""
    lines = out.splitlines()
    return ok() if len(lines) == 1 and lines[0].strip() else fail('NPM_AUTH_SHAPE')


def p_npm_auth():
    p = at_published_p()
    return {'argv': [tool('npm'), 'whoami', '--registry=' + NPM_REGISTRY], 'cwd': WT, 'timeout': 120,
            'pre': {'P': p, 'origin_main': p, 'registry': NPM_REGISTRY}, 'post': npm_auth}


def npm_registry(out):
    """SR-2.4a as scripts/preflight.sh judges it: every whitespace character removed (``tr -d '[:space:]'``),
    then only the canonical registry, with or without its trailing slash, passes."""
    return ok() if re.sub(r'[ \t\n\v\f\r]', '', out) in NPM_CANONICAL else fail('NPM_REGISTRY_NOT_CANONICAL')


def p_npm_registry():
    """The configured registry an unpinned npm command would use. Its answer is judged but never kept: the
    record holds only its digest, so no configuration value is written."""
    p = at_published_p()
    return {'argv': [tool('npm')] + NPM_REGISTRY_READ, 'cwd': WT, 'timeout': 120, 'keep_output': False,
            'pre': {'P': p, 'origin_main': p, 'registry_accepted': list(NPM_CANONICAL)}, 'post': npm_registry}


def p_bun_whoami():
    """SR-2.4b: ``bun pm whoami`` exit 0 is the gate, as scripts/preflight.sh runs it; any other exit STOPs."""
    p = at_published_p()
    return {'argv': [tool('bun')] + BUN_IDENTITY, 'cwd': WT, 'timeout': 120, 'pre': {'P': p, 'origin_main': p},
            'post': lambda _o: ok()}


def host_ad(out):
    """CONTRIBUTING preflight gate 6 (SR-2.5): exit 0 with its one pass line; exit 15 or any other status STOPs."""
    lines = out.splitlines()
    return ok() if len(lines) == 1 and lines[0].startswith(AD_PASS) else fail('HOST_AD_PASS_LINE')


def lock_pin(lock, name):
    """``name``'s exact pin in a bun.lock text (JSON with trailing commas): the root workspace dependency and the
    one resolved package entry must both name the same exact version, else None."""
    quoted = re.escape(json.dumps(name))
    workspace = re.findall(r'(?m)^        ' + quoted + r': "([^"\n]*)",$', lock)
    resolved = re.findall(r'(?m)^    ' + quoted + r': \[' + re.escape(json.dumps(name + '@')[:-1]) + r'([^"\n]*)",', lock)
    if len(workspace) != 1 or workspace != resolved or NPM_VERSION.fullmatch(workspace[0]) is None:
        return None
    return workspace[0]


def installed_ad_locked(p):
    """The agent-director client host-ad's check resolves (WT node_modules, as src/install-check.ts reads its
    floor) must be exactly the version P pins in both package.json and bun.lock. The MI route installs nothing,
    so a stale or absent client STOPs before the check instead of judging P against another client's floor."""
    code, raw = git_bytes(WT, 'cat-file', 'blob', p + ':package.json')
    try:
        manifest = json.loads(raw.decode('utf-8')) if code == 0 else None
    except (UnicodeDecodeError, ValueError):
        manifest = None
    deps = manifest.get('dependencies') if type(manifest) is dict else None
    pin = deps.get(AD_PACKAGE) if type(deps) is dict else None
    need(type(pin) is str and NPM_VERSION.fullmatch(pin) is not None, 'INSTALLED_AD_NOT_LOCKED:package_pin')
    code, raw = git_bytes(WT, 'cat-file', 'blob', p + ':bun.lock')
    try:
        lock = lock_pin(raw.decode('utf-8'), AD_PACKAGE) if code == 0 else None
    except UnicodeDecodeError:
        lock = None
    need(lock == pin, 'INSTALLED_AD_NOT_LOCKED:lock_pin')
    path = WT + '/' + AD_INSTALLED
    need(regular(path), 'INSTALLED_AD_NOT_LOCKED:installed_missing')
    try:
        installed = json.loads(read_file(path, 1 << 20, 'INSTALLED_AD_NOT_LOCKED:installed_malformed').decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        raise Stop('INSTALLED_AD_NOT_LOCKED:installed_malformed')
    need(type(installed) is dict and installed.get('name') == AD_PACKAGE and type(installed.get('version')) is str,
         'INSTALLED_AD_NOT_LOCKED:installed_malformed')
    need(installed['version'] == pin, 'INSTALLED_AD_NOT_LOCKED:installed_version')
    return {'package_json_pin': pin, 'bun_lock_pin': lock, 'installed_version': installed['version'],
            'installed_path': AD_INSTALLED}


def p_host_ad():
    p = at_published_p()
    client = installed_ad_locked(p)
    return {'argv': [tool('bun')] + AD_CHECK, 'cwd': WT, 'timeout': 120,
            'pre': {'P': p, 'origin_main': p, 'agent_director': client}, 'post': host_ad}


def p_release_version():
    p = current_candidate()
    on_bptr(p)
    need(porcelain(WT) == '', 'TREE_NOT_CLEAN')

    def post(_out):
        package = read_json(WT + '/package.json', 'PACKAGE_UNREADABLE')
        return ok() if type(package) is dict and package.get('version') == VERSION else fail('VERSION_NOT_' + VERSION)
    return {'argv': [tool('npm'), 'version', 'patch', '--no-git-tag-version'], 'cwd': WT, 'pre': {'P': p}, 'post': post}


def p_release_changelog():
    p = current_candidate()
    on_bptr(p)
    date = now()[:10]
    return {'argv': [tool('node'), '-e', CHANGELOG_JS, VERSION, date], 'cwd': WT, 'pre': {'P': p, 'release_date': date},
            'post': lambda _o: ok() if porcelain(WT) == RELEASE_UNSTAGED else fail('RELEASE_CHANGE_SET')}


def p_release_stage():
    p = current_candidate()
    on_bptr(p)
    need(porcelain(WT) == RELEASE_UNSTAGED, 'RELEASE_CHANGE_SET')

    def post(_out):
        rows = raw_diff('--cached')
        same_modes = len(rows) == 2 and all(row[0] == row[1] == '100644' and row[4] == 'M' for row in rows)
        return ok() if same_modes and [row[5] for row in rows] == ['CHANGELOG.md', 'package.json'] \
            and porcelain(WT) == RELEASE_STAGED else fail('RELEASE_STAGE')
    return {'argv': [GIT, '-C', WT, 'add', '--', 'package.json', 'bun.lock', 'CHANGELOG.md'], 'pre': {'P': p},
            'post': post}


def p_release_commit():
    p = current_candidate()
    on_bptr(p)
    need(porcelain(WT) == RELEASE_STAGED, 'RELEASE_STAGE')

    def post(_out):
        head = commit_of(WT, 'HEAD')
        return ok({'release_commit': head}) if porcelain(WT) == '' and commit_of(WT, 'HEAD^') == p \
            and commit_of(WT, BPTR) == head else fail('RELEASE_COMMIT')
    return {'argv': [GIT, '-C', WT, 'commit', '-F', MESSAGES + 'release.txt'], 'pre': {'P': p}, 'post': post}


def p_release_tag():
    release = derived('release-commit', 'release_commit')
    on_bptr(release)
    need(parents(WT, release) == [release, current_candidate()], 'RELEASE_PARENT_NOT_CURRENT')
    need(commit_of(WT, 'refs/tags/' + TAG) is None, 'TAG_EXISTS')

    def post(_out):
        kind = git(WT, 'cat-file', '-t', 'refs/tags/' + TAG)[1].strip()
        if kind != 'tag' or commit_of(WT, 'refs/tags/' + TAG) != release or porcelain(WT) != '':
            return fail('RELEASE_TAG')
        return ok({'R': release})
    return {'argv': [GIT, '-C', WT, 'tag', '-a', TAG, '-m', 'Release ' + TAG], 'pre': {'release_commit': release},
            'post': post}


def p_shipped_guard():
    r = derived('release-tag', 'R')
    on_bptr(r)
    need(parents(WT, r) == [r, current_candidate()], 'RELEASE_PARENT_NOT_CURRENT')
    return {'argv': GUARD + ['--repo', WT, '--formation-receipt', FORMATION, '--candidate', r,
                             '--expect-readme-sha256', README_SHA256, '--expect-version', VERSION],
            'pre': {'R': r}, 'post': lambda out: ok() if child_json(out, 'GUARD_OUTPUT').get('state') == 'PASS'
            else fail('SHIPPED_GUARD')}


def capture(receipt, argv):
    def build():
        r = derived('release-tag', 'R')
        on_bptr(r)
        need(porcelain(WT) == '', 'TREE_NOT_CLEAN')
        need(not os.path.lexists(receipt), 'RECEIPT_EXISTS')
        return {'argv': argv, 'cwd': B, 'receipt': receipt, 'timeout': 300, 'pre': {'R': r},
                'post': lambda _o: ok()}
    return build


def p_test2_observation():
    """The generator's test2 observation is the existing observer's own document inside the one R68 call's
    receipt, so no second test2 call is made. Written once; no host contact."""
    need(not os.path.lexists(TEST2_OBSERVATION), 'OBSERVATION_EXISTS')

    def derive():
        if read_file(TEST2_CURRENT + '/exit', 16, 'RECEIPT') != b'0\n' or read_file(TEST2_CURRENT + '/stderr', 4096, 'RECEIPT'):
            return fail('TEST2_CURRENT_NOT_CLEAN')
        doc = child_json(read_file(TEST2_CURRENT + '/stdout', 1 << 20, 'RECEIPT').decode('utf-8'), 'TEST2_CURRENT_SHAPE')
        observation = doc.get('observation')
        if type(observation) is not dict or observation.get('state') != 'OBSERVED_DATA_ONLY':
            return fail('TEST2_CURRENT_SHAPE')
        raw = (json.dumps(observation, sort_keys=True, separators=(',', ':')) + '\n').encode()
        write_new(TEST2_OBSERVATION, raw)
        return ok({'observation_sha256': sha(raw)})
    return {'derive': derive, 'pre': {'receipt': TEST2_CURRENT}}


def generator(verb, flags, decisions, outputs, expected):
    def build():
        r = derived('release-tag', 'R')
        on_bptr(r)
        made = {name: decision(name) for name in decisions}
        for path in outputs:
            need(not os.path.lexists(path), 'OUTPUT_EXISTS:' + os.path.basename(path))
        return {'argv': GENERATOR + [verb, '--repo', WT, '--commit', r] + flags, 'timeout': 3600,
                'pre': {'R': r, 'decisions': made},
                'post': lambda out: ok() if child_json(out, 'GENERATOR_OUTPUT').get('status') == expected
                else fail('GENERATOR_STATUS:' + str(child_json(out, 'GENERATOR_OUTPUT').get('status')))}
    return build


G = GENERATION
PHASES = {}
ORDER = []


def phase(name, build, repeat=False):
    PHASES[name] = {'build': build, 'repeat': repeat}
    ORDER.append(name)


phase('fetch-main', p_fetch_main)
phase('select-main', p_select_main)
phase('guide-apply', p_guide_apply)
phase('guide-commit', p_guide_commit)
phase('ff-bptr', p_ff_bptr)
phase('readme-commit', p_readme_commit)
phase('kit-stage', p_kit_stage)
phase('kit-commit', p_kit_commit)
phase('candidate-p', p_candidate_p)
phase('npm-unpublished', p_npm_unpublished)
phase('successor-adopt', p_successor_adopt)
for _which in ('pre', 'r'):
    if _which == 'r':
        phase('main-guard', p_main_guard)
        phase('local-main', p_local_main)
        phase('push-main', p_push_main)
        phase('main-verify', p_main_verify)
        phase('npm-auth', p_npm_auth)
        phase('npm-registry', p_npm_registry)
        phase('bun-whoami', p_bun_whoami)
        phase('host-ad', p_host_ad)
        phase('release-version', p_release_version)
        phase('release-changelog', p_release_changelog)
        phase('release-stage', p_release_stage)
        phase('release-commit', p_release_commit)
        phase('release-tag', p_release_tag)
        phase('shipped-guard', p_shipped_guard)
    for _verb in ('render', 'prepare', 'check-prepared', 'submit', 'wait', 'status', 'results', 'retain', 'validate'):
        phase('%s-%s' % (_which, _verb), bootstrap(_which, _verb), repeat=_verb == 'wait')
phase('dev2-capture', capture(DEV2, [PY, '-I', '-S', '-B', COLLECTOR, '--capture']))
phase('test2-capture', capture(TEST2_CURRENT, [PY, '-I', '-S', '-B', TEST2_OBSERVER, 'observe', '--mi-observe-once',
                                               TEST2_HOST]))
phase('test2-observation', p_test2_observation)
phase('generate', generator('observe', ['--out', G, '--bootstrap-attempt', ATTEMPTS['r'][0], '--decisions',
                                        DECISIONS['window'], '--dev2-facts', DEV2, '--test2-observation',
                                        TEST2_OBSERVATION], ['window'], [G], 'GENERATED_UNADMITTED'))
phase('qualify-native', generator('qualify-native', ['--generation', G, '--evidence', DECISIONS['native_evidence'],
                                                     '--out', NATIVE_QUALIFICATION], ['native_evidence'],
                                  [NATIVE_QUALIFICATION], 'NATIVE_QUALIFIED_NOT_ADMISSION'))
phase('attach-native', generator('attach-native', ['--generation', G, '--native-acceptance', NATIVE_QUALIFICATION],
                                 [], [], 'NATIVE_ATTACHED_UNADMITTED'))
phase('admit', generator('admit', ['--generation', G, '--decisions', DECISIONS['mi'], '--out', ADMISSION], ['mi'],
                         [ADMISSION], 'ADMISSION_PROPOSED_UNADMITTED'))
phase('prove', generator('prove', ['--generation', G, '--admission', ADMISSION, '--test2-current', TEST2_CURRENT,
                                   '--semantic-review', DECISIONS['semantic_review'], '--user-permission',
                                   DECISIONS['user_permission'], '--out', PROOFS],
                         ['semantic_review', 'user_permission'], [PROOFS], 'PROOFS_PRODUCED_UNREVIEWED'))
phase('seal', generator('seal', ['--generation', G, '--admission', ADMISSION, '--proofs', PROOFS],
                        ['review_decisions'], [G + '.sealed'], 'SEALED_REVIEWED'))


# ------------------------------------------------------------------ run

def digest_text(raw):
    return {'bytes': len(raw), 'sha256': sha(raw)}


def run_child(plan, record):
    receipt = plan.get('receipt')
    if receipt is not None:
        os.mkdir(receipt, 0o700)
        fsync_dir(os.path.dirname(receipt))
        write_new(os.path.join(receipt, 'argv.json'), json.dumps(plan['argv']).encode())
    try:
        done = subprocess.run(plan['argv'], cwd=plan.get('cwd', WT), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              timeout=plan.get('timeout', 600), shell=False)
        code, out, err, state = done.returncode, done.stdout, done.stderr, 'EXITED'
    except subprocess.TimeoutExpired as expired:
        code, out, err, state = None, expired.stdout or b'', expired.stderr or b'', 'TIMEOUT'
    except OSError:
        code, out, err, state = None, b'', b'', 'LAUNCH_FAILED'
    if receipt is not None:
        write_new(os.path.join(receipt, 'stdout'), out)
        write_new(os.path.join(receipt, 'stderr'), err)
        write_new(os.path.join(receipt, 'exit'), ('%s\n' % ('' if code is None else code)).encode())
    elif plan.get('keep_output', True):
        write_new(os.path.join(RECORDS, record + '.stdout'), out)
        write_new(os.path.join(RECORDS, record + '.stderr'), err)
    return code, out, err, state


def run(name):
    need(name in PHASES, 'UNKNOWN_PHASE')
    need(os.path.realpath(__file__) == RA + '/mi-phase.py', 'DRIVER_NOT_IN_FROZEN_SOURCE')
    found = records()
    spec = PHASES[name]
    done = phase_records(found, name)
    previous = done[-1] if done else None
    retry = None
    if previous is not None:
        need('result.json' in found[previous], 'UNCERTAIN_NEVER_REPLAY:' + previous)
        if result_of(previous)['ok'] is False:
            retry = rerunnable(found, name, previous)
    stopped(found, retry)
    for earlier in ORDER[:ORDER.index(name)]:
        need(complete(found, earlier), 'PRIOR_INCOMPLETE:' + earlier)
    if spec['repeat']:
        need(not done or retry is not None or result_of(previous).get('terminal') is False, 'PHASE_COMPLETE')
        # Preserve the effect/poll budget: proven pre-effect failures spend no poll.
        need(sum(result_of(r)['ok'] for r in done) < WAIT_MAX, 'PHASE_RECORD_BOUND')
        record = '%s.%d' % (name, len(done) + 1)
    else:
        need(not done or retry is not None, 'PHASE_ALREADY_RUN_NEVER_REPLAY')
        record = '%s.%d' % (name, len(done) + 1) if done else name
    inputs = attempt_paths(len(done) + 1) if name == 'successor-adopt' and done else None
    if not os.path.lexists(RECORDS):
        os.mkdir(RECORDS, 0o700)
        fsync_dir(B)
    try:
        plan = p_successor_adopt(inputs) if inputs is not None else spec['build']()
    except Stop as stop:
        if not stop.held:
            write_new(os.path.join(RECORDS, record + '.result.json'), json_bytes({
                'phase': name, 'record': record, 'at': now(), 'ok': False, 'state': 'STOP_BEFORE_EFFECT',
                'code': str(stop), **({'retry_of': retry} if retry else {})}))
        raise
    with open(os.path.realpath(__file__), 'rb') as handle:
        driver = sha(handle.read())
    write_new(os.path.join(RECORDS, record + '.intent.json'), json_bytes({
        'phase': name, 'record': record, 'at': now(), 'argv': plan.get('argv'), 'cwd': plan.get('cwd', WT),
        'receipt': plan.get('receipt'), 'timeout_s': plan.get('timeout', 600), 'pre': plan.get('pre'),
        'driver_sha256': driver, **({'retry_of': retry} if retry else {})}))
    result = {'phase': name, 'record': record, **({'retry_of': retry} if retry else {})}
    code = None
    try:
        if 'derive' in plan:
            code, state = 0, 'DERIVED'
            passed, why, values = plan['derive']()
        else:
            code, out, err, state = run_child(plan, record)
            result.update(stdout=digest_text(out), stderr=digest_text(err))
            seen = out if plan.get('raw') else out.decode('utf-8', 'replace')
            passed, why, values = plan['post'](seen) if code == 0 else (False, state, {})
    except (Stop, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        state, passed, why, values = 'POST_CHECK_ERROR', False, str(error) or type(error).__name__, {}
    terminal = values.pop('terminal', None) if spec['repeat'] else None
    result.update(at=now(), exit=code, state=state, ok=passed, code=why, derived=values)
    if spec['repeat']:
        result['terminal'] = terminal if passed else None
    write_new(os.path.join(RECORDS, record + '.result.json'), json_bytes(result))
    return result


def listing():
    found = records()
    rows = []
    for name in ORDER:
        if PHASES[name]['repeat']:
            done = runs(found, name)
            state = 'NOT_RUN' if not done else 'TERMINAL' if result_of(done[-1]).get('terminal') else 'RUNNING'
        else:
            record = latest_record(found, name)
            kinds = found.get(record, set())
            state = 'NOT_RUN' if not kinds else 'UNCERTAIN' if 'result.json' not in kinds else \
                'PASSED' if result_of(record)['ok'] else 'STOPPED'
        rows.append({'phase': name, 'state': state})
    return rows


def main(argv):
    if argv and argv[0] in ('successor-bindings', 'successor-freeze-v3'):
        try:
            need(len(argv) >= 2, 'SUCCESSOR_ARGUMENTS')
            command, commit = argv[:2]
            if command == 'successor-bindings':
                need(len(argv) == 2 or (len(argv) == 3 and argv[2] == '--next-attempt'), 'SUCCESSOR_ARGUMENTS')
                inputs = attempt_paths(len(phase_records(records(), 'successor-adopt')) + 1) if len(argv) == 3 else None
                output = successor_bindings(commit, inputs)
            else:
                need(len(argv) == 2, 'SUCCESSOR_ARGUMENTS')
                output = freeze_v3_attempt2(commit)
            print(json.dumps(output, sort_keys=True))
            return 0
        except (Stop, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
            print(json.dumps({'state': 'STOP', 'code': str(error) or type(error).__name__}))
            return 3
    if argv == ['list']:
        print(json.dumps({'phases': listing()}, sort_keys=True))
        return 0
    if len(argv) != 1 or argv[0] not in PHASES:
        print(json.dumps({'state': 'USAGE', 'phases': ORDER}))
        return 2
    try:
        result = run(argv[0])
    except Stop as stop:
        print(json.dumps({'phase': argv[0], 'state': 'HELD' if stop.held else 'STOP', 'code': str(stop)}))
        return 3
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        # A started phase without its result stays UNCERTAIN and blocks every later phase.
        print(json.dumps({'phase': argv[0], 'state': 'STOP', 'code': 'ERROR:' + type(error).__name__}))
        return 4
    print(json.dumps(result, sort_keys=True))
    if result['exit'] not in (0, None):
        return result['exit'] if 0 < result['exit'] < 256 else 3
    return 0 if result['ok'] else 3


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
