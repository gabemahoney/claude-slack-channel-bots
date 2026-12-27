#!/usr/bin/python3
"""Real-Git regression, run by MIPH-NEG-07 under its fenced fixture environment.

Usage: raw-diff-regression.py DRIVER WORK
Only temporary repositories below WORK are changed. No driver phase or returned
commit plan runs; the actual guide-commit precondition judges staged Git rows.
"""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

DRIVER = Path(sys.argv[1]).resolve()
WORK = Path(sys.argv[2]).resolve()
GUIDE = 'docs/testing-guide.md'
TRAILER = 'Co-authored-by: Codex <noreply@openai.com>'
GIT_TIMEOUT_SECONDS = 60


class RawDiffRegression(unittest.TestCase):
    def git(self, *args):
        done = subprocess.run(['/usr/bin/git', '-C', str(self.repo), *args],
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=GIT_TIMEOUT_SECONDS)
        self.assertEqual(done.returncode, 0, done.stderr.decode('utf-8', 'replace'))
        self.assertEqual(done.stderr, b'')
        return done.stdout.decode().strip()

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='raw-diff-', dir=WORK)
        self.addCleanup(temporary.cleanup)
        self.repo = Path(temporary.name) / 'repo'
        self.repo.mkdir()
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'core.abbrev', '8')
        self.git('config', 'user.name', 'Fixture')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'commit.gpgsign', 'false')
        path = self.repo / GUIDE
        path.parent.mkdir()
        path.write_text('before\n')
        self.git('add', '--', GUIDE)
        self.git('commit', '-q', '-m', 'Fixture base\n\n' + TRAILER)
        self.base = self.git('rev-parse', 'HEAD')
        old = self.git('rev-parse', 'HEAD:' + GUIDE)
        path.write_text('after\n')
        self.git('add', '--', GUIDE)
        new = self.git('rev-parse', ':' + GUIDE)
        self.git('update-ref', 'refs/remotes/origin/main', self.base)
        records = Path(temporary.name) / 'records'
        records.mkdir()
        (records / 'select-main.result.json').write_text(json.dumps({'ok': True, 'derived': {'SEL': self.base}}))
        self.guide = {'path': GUIDE, 'mode': '100644', 'old_blob': old, 'new_blob': new,
                      'new_sha256': hashlib.sha256(path.read_bytes()).hexdigest()}
        self.scope = {'__name__': 'raw_diff_regression_driver', '__file__': str(DRIVER)}
        exec(compile(DRIVER.read_bytes(), str(DRIVER), 'exec'), self.scope)
        self.scope.update(WT=str(self.repo), MAIN=str(self.repo), RECORDS=str(records))
        self.records = records
        self.seed_guide(self.guide)

    def seed_guide(self, guide):
        (self.records / 'guide-apply.intent.json').write_text(json.dumps({'pre': {'guide': guide}}))

    def assert_rejected(self, **change):
        self.seed_guide(dict(self.guide, **change))
        with self.assertRaises(self.scope['Stop']) as caught:
            self.scope['p_guide_commit']()
        self.assertEqual(str(caught.exception), 'GUIDE_STAGE_NOT_EXPECTED')

    @staticmethod
    def different_blob(blob):
        return blob[:-1] + ('0' if blob[-1] != '0' else '1')

    def test_full_ids_despite_abbreviated_raw_default(self):
        # This witnesses the original failure with the same --full-index argv.
        raw = self.git('diff', '--raw', '--no-renames', '--full-index', '--cached')
        self.assertEqual([len(value) for value in raw.split()[:5][2:4]], [8, 8])
        rows = self.scope['raw_diff']('--cached')
        self.assertEqual(len(rows), 1)
        for blob in rows[0][2:4]:
            self.assertRegex(blob, r'^[0-9a-f]{40}$')

    def test_exact_full_row_reaches_real_guide_commit_precondition(self):
        self.assertEqual(self.scope['raw_diff']('--cached'), self.scope['guide_row'](self.guide))
        plan = self.scope['p_guide_commit']()
        self.assertEqual(plan['pre']['SEL'], self.base)
        self.assertEqual(plan['argv'][:5], ['/usr/bin/git', '-C', str(self.repo), 'commit', '-F'])

    def test_wrong_old_blob_is_rejected(self):
        self.assert_rejected(old_blob=self.different_blob(self.guide['old_blob']))

    def test_wrong_new_blob_is_rejected(self):
        self.assert_rejected(new_blob=self.different_blob(self.guide['new_blob']))

    def test_wrong_mode_is_rejected(self):
        self.assert_rejected(mode='100755')

    def test_wrong_path_is_rejected(self):
        self.assert_rejected(path='docs/another-guide.md')

    def test_wrong_staged_status_is_rejected(self):
        self.git('rm', '-q', '--cached', '--', GUIDE)
        self.assertEqual(self.scope['raw_diff']('--cached')[0][4], 'D')
        self.assert_rejected()


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(RawDiffRegression)
    log = io.StringIO()
    result = unittest.TextTestRunner(stream=log, verbosity=2).run(suite)
    print(json.dumps({'tests': result.testsRun, 'failures': len(result.failures), 'errors': len(result.errors),
                      'successful': result.wasSuccessful(), 'log': log.getvalue()}))
    sys.exit(0 if result.wasSuccessful() else 1)
