#!/usr/bin/python3
"""Fresh R116 Source precheck. No adoption, old phase record or C2-credit dependency.

  precheck.py select --repo REPO --commit FULL40 --lineage NEW_ABSOLUTE_DIR
  precheck.py render|prepare|check-prepared|submit|retain|validate --repo REPO --commit FULL40 --lineage DIR
  precheck.py collect --repo REPO --commit FULL40 --lineage DIR --phase status|wait|results

select only binds clean intended Source. prepare/submit are effects for MI after approval.
Bootstrap's durable once-only intents remain authoritative; collect never submits.
"""
import importlib.util
import os
import secrets
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('exact_bootstrap', os.path.join(HERE, 'bootstrap.py'))
bs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bs)


def source_binding(repo, commit, intended=True):
    with tempfile.TemporaryDirectory(prefix='precheck-git-') as home:
        git, top, source, closure = bs.open_source(repo, commit, home)
        own_path = bs.ROUTE + '/precheck.py'
        bs.need(own_path in source['files'] and source['files'][own_path][1] == bs.read_regular(os.path.abspath(__file__)), 'SELECTOR_NOT_AT_COMMIT')
        if intended:
            bs.need(git.ref('HEAD') == commit and git.ref('refs/heads/' + bs.BRANCH) == commit, 'INTENDED_SOURCE_MOVED')
            bs.need(git.run(['status', '--porcelain=v1', '--untracked-files=normal']) == b'', 'SOURCE_NOT_CLEAN')
        return {'repo': bs.physical(top), 'commit': commit, 'tree': source['tree'],
                'validator_sha256': closure['self_sha256'], 'policy_sha256': closure['policy_sha256'],
                'source_map_sha256': bs.sha(bs.json_bytes(bs.source_manifest(source)))}


def select(repo, commit, lineage):
    binding = source_binding(repo, commit)  # All admission checks precede any output.
    bs.physical(os.path.dirname(lineage))
    bs.need(os.path.isabs(lineage) and not os.path.lexists(lineage), 'LINEAGE_EXISTS')
    bs.need(bs.outside(lineage, binding['repo']), 'LINEAGE_INSIDE_REPOSITORY')
    doc = {'schema': 'explicit-source-precheck-v1', 'lineage': lineage, 'source': binding,
           'nonce': secrets.token_hex(32), 'created_at': bs.now(),
           'attempt': os.path.join(lineage, 'bootstrap'), 'authority': os.path.join(lineage, 'authority.json')}
    raw = bs.json_bytes(doc)
    bs.durable_mkdir(lineage)
    bs.write_new(os.path.join(lineage, 'selection.json'), raw)
    bs.write_new(os.path.join(lineage, 'selection.sha256'), (bs.sha(raw) + '\n').encode())
    return {'state': 'SELECTED_NO_GATE', **doc, 'selection_sha256': bs.sha(raw)}


def selected(repo, commit, lineage, intended=True):
    binding = source_binding(repo, commit, intended)
    bs.physical(lineage)
    raw = bs.read_regular(os.path.join(lineage, 'selection.json'))
    bs.need(bs.read_regular(os.path.join(lineage, 'selection.sha256')) == (bs.sha(raw) + '\n').encode(), 'SELECTION_SEAL')
    doc = bs.parse_json(raw, 'SELECTION_SHAPE')
    bs.need(type(doc) is dict and doc.get('schema') == 'explicit-source-precheck-v1'
            and doc.get('source') == binding and doc.get('lineage') == lineage
            and doc.get('attempt') == os.path.join(lineage, 'bootstrap')
            and doc.get('authority') == os.path.join(lineage, 'authority.json')
            and type(doc.get('nonce')) is str and bs.HEX64.fullmatch(doc['nonce']), 'SELECTION_BINDING')
    return doc


def execute(verb, repo, commit, lineage, phase=None):
    if verb == 'select':
        return select(repo, commit, lineage)
    doc = selected(repo, commit, lineage, verb in ('render', 'prepare', 'check-prepared', 'submit'))
    attempt = doc['attempt']
    if verb == 'render':
        return bs.render_cli(repo, commit)
    if verb == 'prepare':
        return bs.prepare(repo, commit, attempt)
    if verb == 'check-prepared':
        return bs.check_prepared_cli(repo, commit, attempt)
    if verb == 'submit':
        return bs.submit(repo, commit, attempt)
    if verb == 'collect':
        return bs.collect(attempt, phase)
    if verb == 'retain':
        return bs.retain(attempt)
    bs.need(verb == 'validate', 'ARGV')
    return bs.validate_cli(repo, commit, attempt, doc['authority'])


def main(argv):
    verbs = {'select', 'render', 'prepare', 'check-prepared', 'submit', 'collect', 'retain', 'validate'}
    bs.need(bool(argv) and argv[0] in verbs and len(argv[1:]) % 2 == 0, 'ARGV')
    pairs = list(zip(argv[1::2], argv[2::2]))
    opts = dict(pairs)
    bs.need(len(opts) == len(pairs) and set(opts) == {'--repo', '--commit', '--lineage'}
            | ({'--phase'} if argv[0] == 'collect' else set()), 'ARGV')
    bs.need(bs.HEX40.fullmatch(opts['--commit']) is not None, 'MALFORMED:commit')
    out = execute(argv[0], opts['--repo'], opts['--commit'], opts['--lineage'], opts.get('--phase'))
    print(bs.json_bytes(out).decode(), end='')


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except bs.Refused as error:
        print(bs.json_bytes({'status': 'REFUSED', 'code': str(error)}).decode(), end='')
        sys.exit(3)
