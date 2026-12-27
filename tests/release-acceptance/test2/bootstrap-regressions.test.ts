/**
 * Regressions for the R86 repairs of the test2 release-acceptance route. They live here, as plain Bun
 * tests with no control() and no check-map.json row, so tests/test2-bootstrap.test.ts keeps exactly its
 * 85 producer controls.
 *
 * - seal.py proof_record: one Python child execs the committed seal.py, the R66 rebind_builder.py and the
 *   R66 kit authority.py, builds every proof from authority's own OPERATOR_VERBS, argv_sha256 and
 *   mi_reference, and calls proof_record directly. Only admission value.argv_sha256 keyed exactly by
 *   OPERATOR_VERBS is a typed position; the same map anywhere else is still refused by name, and the
 *   builder's record scan is unchanged.
 * - generate-bindings.py generate at an untagged commit that is not HEAD, with unchanged pins: a real git
 *   repo and the real generator write both qualification facts files, no kit and no release receipt, and
 *   every gate stays UNESTABLISHED.
 * - stage-assertion.ts: the SEAL-NEG-01 assertion over the retained R84 seal refusal
 *   (bootstrap-regressions.r84-refusal.json), caught bare and through withStageDoc and printed with
 *   Bun.inspect, plus the helper's pass-through, identity, byte bound and non-object cases.
 *
 * Isolation: every child gets its own mkdtempSync HOME through hostSafeChildEnv, and each section removes
 * its own temporary root.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { hostSafeChildEnv } from '../../test-helpers/host-safe-env.ts'
import { assertNoLeak } from '../../test-helpers/credentials.ts'
import { STAGE_DOC_BYTES, STAGE_DOC_LABEL, stageDocContext, withStageDoc } from './stage-assertion.ts'

const ROUTE = join(import.meta.dir, '..')
const SEAL = join(ROUTE, 'seal.py')
const GENERATOR = join(ROUTE, 'generate-bindings.py')
const BUILDER = join(import.meta.dir, 'R-bindings-r66', 'rebind_builder.py')
const AUTHORITY = join(import.meta.dir, 'M-native-recovery-a53d8130-r66', 'authority.py')
const R84_REFUSAL = join(import.meta.dir, 'bootstrap-regressions.r84-refusal.json')
const PYTHON = '/usr/bin/python3'
const PY_FLAGS = ['-I', '-S', '-B']
const PINS = 'tests/release-acceptance/test2/M-qualification-a53d8130-r59/source-pins.json'
const PIN_GROUPS = ['files', 'audited_dependency_files', 'swept_helper_files']
const VERSION = '9.9.9'
const TAG = `v${VERSION}`
// Same count as the generator and bootstrap tests' full route: no kit member holds it as a bare number.
const FILE_COUNT = 1601
const UNESTABLISHED_GATES = 7
const COMMIT_TRAILER = 'Co-authored-by: Codex <noreply@openai.com>'
const GIT_EXTRAS: Readonly<Record<string, string>> = Object.freeze({ GIT_CONFIG_NOSYSTEM: '1' })

// One Python child: exec of seal.py, the builder and authority.py, then about twenty proof_record calls.
const HARNESS_TIMEOUT_MS = 30_000
// One generate run without a bootstrap attempt, bounded as tests/test2-generate-bindings.test.ts bounds it.
const GENERATE_TIMEOUT_MS = 120_000
// One git call in a fixture of under two thousand small files.
const GIT_TIMEOUT_MS = 60_000
// Building the generator fixture: copying the route, padding to FILE_COUNT files and two commits.
const FIXTURE_TIMEOUT_MS = 180_000
// Bun's per-hook budget: the child's own bound plus room for spawning and reading outputs.
const TEST_MARGIN_MS = 30_000
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024

function sha256(raw: Buffer | string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function listFiles(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
    : [`${prefix}${entry.name}`]).sort()
}

// The scan wrapper is the one generate-bindings.py seal hands to seal.plan: the committed builder's
// scan_promotion, its refusal re-raised with the SELF_AUTHORIZED: prefix. SEAL-NEG-03 and SEAL-POS-01 in
// tests/test2-bootstrap.test.ts run the real wrapper end to end; this harness reaches proof_record directly.
const PROOF_HARNESS = `import hashlib, json, sys

def load(path, name):
    scope = {'__name__': name, '__file__': path}
    exec(compile(open(path, 'rb').read(), path, 'exec'), scope)
    return scope

seal = load(sys.argv[1], 'seal_under_test')
builder = load(sys.argv[2], 'builder_under_test')
authority = seal['scope_of'](open(sys.argv[3], 'rb').read(), 'authority.py')

def scan(value, label):
    try:
        builder['scan_promotion'](value, label)
    except builder['Refused'] as refused:
        raise seal['Refused']('SELF_AUTHORIZED:' + str(refused))

def digest(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()

PYTHON = '/usr/bin/python3'
VERBS = list(authority['OPERATOR_VERBS'])

def argv_map(order=VERBS):
    return {verb: authority['argv_sha256']([PYTHON, verb]) for verb in order}

def changed(verb, value):
    out = argv_map()
    out[VERBS[VERBS.index(verb)]] = value
    return out

BOUND = {'commit': hashlib.sha1(b'regression commit').hexdigest(), 'tree': hashlib.sha1(b'regression tree').hexdigest(),
         'generation_sha256': digest('regression generation'), 'admission_sha256': digest('regression admission')}

def admission(argv=None, **first):
    value = dict(first)
    value.update(argv_sha256=argv_map() if argv is None else argv,
                 mi_reference=authority['mi_reference']('regression review thread'), operator_python=PYTHON,
                 recovery_after_window_end=False, window_end_utc='2030-01-03T06:00:00Z',
                 window_start_utc='2030-01-02T08:00:00Z')
    return value

def evidence(**extra):
    return dict({'source': 'regression fixture'}, **extra)

def proof(kind, value, **fields):
    doc = dict(BOUND, schema=seal['PROOF_SCHEMA'], kind=kind, producer='tests/release-acceptance/prove.py',
               value=value, evidence=evidence())
    doc.update(fields)
    return json.dumps({key: doc[key] for key in seal['PROOF_KEYS']}).encode()

INTERPRETER = {'path': PYTHON, 'sha256': digest('regression interpreter')}
CLIENT = {'package': 'docker-ce-cli', 'path': '/usr/bin/docker', 'sha256': digest('regression client'),
          'version': 'regression version'}
typed = proof('admission', admission())
widened = dict({'approved': authority['argv_sha256']([PYTHON, 'approved'])}, **argv_map())
cases = {
    'typed': ('admission', typed),
    'typed-reordered': ('admission', proof('admission', admission(argv_map(VERBS[::-1])))),
    'admission-evidence-map': ('admission', proof('admission', admission(), evidence=evidence(argv_sha256=argv_map()))),
    'client-evidence-map': ('client', proof('client', CLIENT, evidence=evidence(argv_sha256=argv_map()))),
    'interpreter-value-map': ('interpreter', proof('interpreter', dict(INTERPRETER, argv_sha256=argv_map()))),
    'admission-copy-first': ('admission', proof('admission', admission(copy=argv_map()))),
    'widened-enumeration': ('admission', proof('admission', admission(widened), evidence=evidence(enumeration=VERBS + ['approved']))),
    'case-changed-verb': ('admission', proof('admission', admission(
        {('Status' if verb == 'status' else verb): value for verb, value in argv_map().items()}))),
    'status-word-digest': ('admission', proof('admission', admission(changed('prepare', 'SEALED')))),
    'missing-verb': ('admission', proof('admission', admission(
        {verb: value for verb, value in argv_map().items() if verb != 'status'}))),
    'non-string-digest': ('admission', proof('admission', admission(changed('prepare', 7)))),
    'uppercase-digest': ('admission', proof('admission', admission(changed('prepare', argv_map()['prepare'].upper())))),
    'value-list': ('admission', proof('admission', [argv_map()])),
    'kind-spoof': ('client', typed),
    'typed-evidence-status': ('admission', proof('admission', admission(), evidence=evidence(status='collected'))),
    'producer-mi': ('admission', proof('admission', admission(), producer='MI')),
    'producer-root': ('admission', proof('admission', admission(), producer='Root')),
    'producer-blank': ('admission', proof('admission', admission(), producer=' ')),
    'self-schema': ('admission', proof('admission', admission(), schema=seal['PROOF_SCHEMA'] + '-self-described')),
    'stale-commit': ('admission', proof('admission', admission(), commit=hashlib.sha1(b'other commit').hexdigest())),
    'duplicate-key': ('admission', typed.replace(b'"status": ', b'"status": "", "status": ', 1)),
}
out = {}
for name, (kind, raw) in cases.items():
    try:
        doc = seal['proof_record'](raw, kind, BOUND, authority, scan)
        out[name] = 'RETURNED' if doc == json.loads(raw) else 'RETURNED_CHANGED'
    except seal['Refused'] as refused:
        out[name] = str(refused)
try:
    builder['scan_promotion']({'mi': {'argv_sha256': argv_map()}})
    out['record'] = 'PASSED'
except builder['Refused'] as refused:
    out['record'] = str(refused)
print(json.dumps(out, sort_keys=True))
`

const PROMOTION = 'SELF_AUTHORIZED:AUTHORITY_PROMOTION:'

const PROOF_CASES: [title: string, key: string, expected: string][] = [
  ['an admission proof whose value.argv_sha256 is keyed exactly by OPERATOR_VERBS with hex digests is returned', 'typed', 'RETURNED'],
  ['the same typed map with its verbs in another order is returned', 'typed-reordered', 'RETURNED'],
  ['the identical map at admission evidence.argv_sha256, beside a typed value, is refused there',
    'admission-evidence-map', `${PROMOTION}proof.admission.evidence.argv_sha256.status`],
  ['the identical map at client evidence.argv_sha256 is refused there', 'client-evidence-map', `${PROMOTION}proof.client.evidence.argv_sha256.status`],
  ['the identical map as an extra argv_sha256 in the interpreter value is refused before its predicate',
    'interpreter-value-map', `${PROMOTION}proof.interpreter.value.argv_sha256.status`],
  ['the identical map at admission value.copy, written before argv_sha256, is refused at the copy',
    'admission-copy-first', `${PROMOTION}proof.admission.value.copy.status`],
  ['an extra approved verb is refused even when the evidence lists it in its own enumeration',
    'widened-enumeration', `${PROMOTION}proof.admission.value.argv_sha256.approved`],
  ['Status in place of status is refused in any letter case', 'case-changed-verb', `${PROMOTION}proof.admission.value.argv_sha256.Status`],
  ['a status word in place of a digest is refused', 'status-word-digest', `${PROMOTION}proof.admission.value.argv_sha256.prepare`],
  ['a map missing the status verb passes the scan and fails the admission predicate', 'missing-verb', 'PREDICATE:admission'],
  ['a non-string digest leaves the map untyped, so its status key is refused by name',
    'non-string-digest', `${PROMOTION}proof.admission.value.argv_sha256.status`],
  ['an uppercase digest leaves the map untyped, so its status key is refused by name',
    'uppercase-digest', `${PROMOTION}proof.admission.value.argv_sha256.status`],
  ['a list holding the map in place of the admission value is scanned in full and refused', 'value-list', `${PROMOTION}proof.admission.value.status`],
  ['client.proof.json naming kind admission is refused by its file-bound kind', 'kind-spoof', 'MALFORMED:proof.client'],
  ['evidence.status beside a typed value is still refused', 'typed-evidence-status', `${PROMOTION}proof.admission.evidence.status`],
  ['producer MI is refused as self-authorized', 'producer-mi', 'SELF_AUTHORIZED:proof.admission'],
  ['producer Root is refused as self-authorized', 'producer-root', 'SELF_AUTHORIZED:proof.admission'],
  ['a blank producer is refused as self-authorized', 'producer-blank', 'SELF_AUTHORIZED:proof.admission'],
  ['a self-described proof schema is refused', 'self-schema', 'MALFORMED:proof.admission'],
  ['a proof bound to another commit is stale', 'stale-commit', 'STALE_PROOF:admission.commit'],
  ['a duplicate status key is refused before any scan', 'duplicate-key', 'DUPLICATE_JSON_KEY'],
  ['the builder record scan still refuses the identical map at record.mi.argv_sha256', 'record', 'AUTHORITY_PROMOTION:record.mi.argv_sha256.status'],
]

describe('seal.py proof_record: one typed key position, every other position scanned by name', () => {
  let root = ''
  let results: Record<string, string> = {}

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'bootstrap-regressions-proofs-'))
    const home = join(root, 'home')
    mkdirSync(home)
    const child = spawnSync(PYTHON, [...PY_FLAGS, '-c', PROOF_HARNESS, SEAL, BUILDER, AUTHORITY], {
      cwd: root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: HARNESS_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
      env: hostSafeChildEnv(home, { tools: [] }),
    })
    if (child.error) throw child.error
    if (child.status !== 0) throw new Error(`proof harness exit ${child.status} signal ${child.signal}: ${child.stderr.slice(-2000)}`)
    results = JSON.parse(child.stdout)
  }, HARNESS_TIMEOUT_MS + TEST_MARGIN_MS)

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true })
  })

  test('the harness answers exactly the listed cases', () => {
    expect(Object.keys(results).sort()).toEqual(PROOF_CASES.map(([, key]) => key).sort())
  })

  test.each(PROOF_CASES)('%s', (_title, key, expected) => {
    expect(results[key]).toBe(expected)
  })
})

type Fixture = { root: string; home: string; repo: string }
type Run = { code: number | null; signal: string | null; stdout: string; stderr: string; doc: any }

describe('generate at an untagged commit that is not HEAD, with unchanged pins', () => {
  let fx: Fixture | undefined
  const C: Record<string, string> = {}
  let out = ''
  let run: Run

  function fixture(): Fixture {
    if (fx === undefined) throw new Error('generator fixture not built')
    return fx
  }

  function git(...args: string[]): string {
    const { home, repo } = fixture()
    return execFileSync('git', ['-C', repo, ...args], {
      encoding: 'utf-8', stdio: 'pipe', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES,
      env: hostSafeChildEnv(home, { tools: ['git'], extras: GIT_EXTRAS }),
    })
  }

  function write(path: string, raw: string): void {
    const target = join(fixture().repo, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, raw)
  }

  function commitAll(message: string): string {
    git('add', '-A')
    git('commit', '-q', '-m', `${message}\n\n${COMMIT_TRAILER}`)
    return git('rev-parse', 'HEAD').trim()
  }

  const generation = () => readJson(join(out, 'generation.json'))

  beforeAll(() => {
    const root = mkdtempSync(join(tmpdir(), 'bootstrap-regressions-generate-'))
    fx = { root, home: join(root, 'home'), repo: join(root, 'repo') }
    mkdirSync(fx.home)
    mkdirSync(fx.repo)
    git('init', '-q')
    git('config', 'user.name', 'Fixture')
    git('config', 'user.email', 'test@example.invalid')
    git('config', 'commit.gpgsign', 'false')
    cpSync(ROUTE, join(fx.repo, 'tests', 'release-acceptance'), { recursive: true, filter: source => basename(source) !== '__pycache__' })
    write('README.md', 'fixture\n')
    write('package.json', `${JSON.stringify({ name: 'fixture', version: VERSION }, null, 2)}\n`)
    // Every pinned Source path exists with the bytes the fixture's source-pins.json pins, so the lane plan
    // and Source pins carry to the commit unchanged.
    const pins = readJson(join(fx.repo, PINS))
    for (const group of PIN_GROUPS) {
      for (const path of Object.keys(pins[group])) {
        if (path === 'note') continue
        const raw = `fixture pinned ${path}\n`
        write(path, raw)
        pins[group][path] = sha256(raw)
      }
    }
    writeFileSync(join(fx.repo, PINS), `${JSON.stringify(pins, null, 2)}\n`)
    git('add', '-A')
    const tracked = git('ls-files', '-z').split('\0').filter(Boolean).length
    for (let i = tracked; i < FILE_COUNT; i++) write(`fill/${String(i).padStart(4, '0')}.txt`, `filler ${i}\n`)
    const parent = commitAll('fixture parent')
    appendFileSync(join(fx.repo, 'README.md'), 'child change\n')
    const commit = commitAll('fixture child')
    Object.assign(C, { parent, child: commit })
    // HEAD stays on the parent, so the generator resolves no frozen Source and builds no kit derivative.
    git('checkout', '-q', '--detach', parent)
    out = join(realpathSync(fx.root), 'generation')
    const child = spawnSync(PYTHON, [...PY_FLAGS, GENERATOR, 'generate', '--repo', fx.repo, '--commit', commit, '--out', out], {
      cwd: fx.root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: GENERATE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
      env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: GIT_EXTRAS }),
    })
    if (child.error) throw child.error
    const lines = child.stdout.trim().split('\n')
    let doc: any = null
    try {
      doc = JSON.parse(lines[lines.length - 1] ?? '')
    } catch {
      throw new Error(`unparseable generate stdout (exit ${child.status}, signal ${child.signal}): ${child.stdout.slice(0, 400)} ${child.stderr.slice(-2000)}`)
    }
    run = { code: child.status, signal: child.signal, stdout: child.stdout, stderr: child.stderr, doc }
  }, FIXTURE_TIMEOUT_MS + GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

  afterAll(() => {
    if (fx) rmSync(fx.root, { recursive: true, force: true })
  })

  test('fixture: the commit has no tag and is not HEAD, and the run leaves the work tree clean', () => {
    expect(git('rev-parse', 'HEAD').trim()).toBe(C.parent)
    expect(git('tag', '--list')).toHaveLength(0)
    expect(git('status', '--porcelain', '--untracked-files=all')).toHaveLength(0)
    expect(git('log', '-1', '--format=%B', C.child!).trimEnd()).toBe(`fixture child\n\n${COMMIT_TRAILER}`)
  })

  test('exits 0 unadmitted with every gate UNESTABLISHED and no frozen Source', () => {
    withStageDoc(run, () => expect([run.code, run.doc.status, run.doc.gates]).toEqual([0, 'GENERATED_UNADMITTED', ['UNESTABLISHED']]))
    expect(run.doc.native_paths.source).toBeNull()
  })

  test('writes both qualification facts files, bound to the commit', () => {
    const qualification = join(out, 'qualification')
    expect(listFiles(qualification)).toEqual(['lane-plan.json', 'source-pins.json'])
    const pins = readJson(join(qualification, 'source-pins.json'))
    expect([pins.commit, pins.tree]).toEqual([C.child, git('rev-parse', `${C.child}^{tree}`).trim()])
    for (const name of ['lane-plan.json', 'source-pins.json']) {
      expect(generation().outputs[`qualification/${name}`]).toBe(sha256(readFileSync(join(qualification, name))))
    }
  })

  test('writes no kit and records no capsule or kit derivative', () => {
    const summary = generation()
    expect(existsSync(join(out, 'kit'))).toBe(false)
    expect(Object.keys(summary.outputs).filter(name => name.startsWith('kit/'))).toHaveLength(0)
    expect([summary.lane_plan_sha256, summary.capsule_sha256, summary.kit_derivative_manifest_sha256]).toEqual([null, null, null])
    expect(Object.keys(readJson(join(out, 'plan.json')))).not.toContain('r_derivative')
  })

  test('derives no release receipt without the local tag and lists the receipt and identity missing', () => {
    const summary = generation()
    expect(summary.release_receipt).toEqual({ state: 'ABSENT', reason: `local tag ${TAG} absent` })
    expect(existsSync(join(out, 'source', 'release-receipt.json'))).toBe(false)
    expect(readJson(join(out, 'record.json')).source).toBeUndefined()
    expect(summary.missing.map((entry: { field: string }) => entry.field)).toEqual(expect.arrayContaining(['source.identity', 'source.release_receipt']))
  })

  test('stays HELD with all seven gates UNESTABLISHED', () => {
    const summary = generation()
    expect(Object.values(summary.gates)).toEqual(Array(UNESTABLISHED_GATES).fill('UNESTABLISHED'))
    expect(summary.operational).toBe('HELD')
  })
})

type RetainedRun = { code: number; doc: { status: string; code: string } & Record<string, unknown> }

describe('stage-assertion.ts withStageDoc', () => {
  const retained = (): RetainedRun => readJson(R84_REFUSAL).run
  // Bun colours matcher text only on a terminal; compare the plain text.
  const printed = (error: unknown): string => Bun.inspect(error).replace(/\u001b\[[0-9;]*m/g, '')

  function thrown(check: () => unknown): unknown {
    try {
      check()
    } catch (error: unknown) {
      return error
    }
    throw new Error('expected the check to throw')
  }

  function thrownError(check: () => unknown): Error {
    const error = thrown(check)
    if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`)
    return error
  }

  // SEAL-NEG-01's assertion in tests/test2-bootstrap.test.ts, as R84 ran it over this refusal.
  const sealHeld = (run: RetainedRun) => () =>
    expect([run.code, run.doc.status, run.doc['missing'], run.doc['gates']]).toEqual([0, 'SEAL_HELD', ['proof.client'], ['UNESTABLISHED']])

  test('bare, the R84 assertion prints its diff without the refusal code', () => {
    const run = retained()
    const text = printed(thrownError(sealHeld(run)))
    expect(text).toContain('toEqual')
    expect(text).toContain('REFUSED')
    expect(text).not.toContain(run.doc.code)
  })

  test('through withStageDoc, the same assertion prints its unchanged diff, then the bounded refusal code', () => {
    const run = retained()
    const bare = thrownError(sealHeld(run))
    const wrapped = thrownError(() => withStageDoc(run, sealHeld(run)))
    const line = `${STAGE_DOC_LABEL}${JSON.stringify({ status: run.doc.status, code: run.doc.code })}`
    expect(wrapped.message).toBe(`${bare.message}\n${line}`)
    const text = printed(wrapped)
    for (const diffLine of bare.message.split('\n').map(part => part.trim()).filter(Boolean)) expect(text).toContain(diffLine)
    expect(text).toContain(line)
  })

  test('a passing assertion returns its value', () => {
    const run = retained()
    expect(withStageDoc(run, () => {
      expect([run.code, run.doc.status]).toEqual([3, 'REFUSED'])
      return run.doc.code
    })).toBe(run.doc.code)
  })

  test('the same Error object is rethrown, and anything else thrown passes through untouched', () => {
    const original = new Error('boom')
    expect(thrown(() => withStageDoc({ doc: null }, () => { throw original }))).toBe(original)
    expect(original.message).toBe(`boom\n${STAGE_DOC_LABEL}null`)
    expect(thrown(() => withStageDoc({ doc: { status: 'REFUSED' } }, () => { throw 'plain' }))).toBe('plain')
  })

  test('only the diagnostic keys are shown, cut to STAGE_DOC_BYTES UTF-8 bytes without splitting a character', () => {
    const doc = { status: 'REFUSED', code: '\u00e9'.repeat(STAGE_DOC_BYTES), stdout: 'not a diagnostic key' }
    const error = thrownError(() => withStageDoc({ doc }, () => expect(doc.status).toBe('SEAL_HELD')))
    const marker = `\n${STAGE_DOC_LABEL}`
    const appended = error.message.slice(error.message.lastIndexOf(marker) + marker.length)
    expect(Buffer.byteLength(appended, 'utf8')).toBeLessThanOrEqual(STAGE_DOC_BYTES)
    // Each character of the code is two bytes, so a cut that keeps whole characters loses at most one byte.
    expect(Buffer.byteLength(appended, 'utf8')).toBeGreaterThanOrEqual(STAGE_DOC_BYTES - 1)
    expect(JSON.stringify({ status: doc.status, code: doc.code }).startsWith(appended)).toBe(true)
    expect(appended).not.toContain('\ufffd')
  })

  test.each([
    ['null', null],
    ['a string', 'REFUSED'],
    ['a number', 3],
    ['an array', [{ status: 'REFUSED' }]],
  ] as [string, unknown][])('a document that is %s is shown as null', (_label, doc) => {
    expect(stageDocContext(doc)).toBe('null')
  })
})

describe('C1 isolated Unit fixture regressions', () => {
  function ownCase(run: (root: string, home: string) => void) {
    const root = mkdtempSync(join(tmpdir(), 'c1-unit-regression-'))
    const home = join(root, 'home')
    mkdirSync(home, { mode: 0o700 })
    try { run(root, home) } finally { rmSync(root, { recursive: true, force: true }) }
  }

  test('the CI scratch profile satisfies the real ancestor guard; an other-writable ancestor still refuses', () => ownCase((root, home) => {
    const script = `import hashlib, json, os, stat, sys
from pathlib import Path
from types import SimpleNamespace as NS
def load(path):
    ns={'__name__':'fixture_only','__file__':path}
    exec(compile(Path(path).read_bytes(),path,'exec'),ns)
    return ns
route=Path(sys.argv[1]); entry=load(str(route/'bootstrap/templates/unit-entry.py'))
guard=load(str(route/'test2/M-native-recovery-a53d8130-v1/recovery.py'))
policy=json.loads((route/'bootstrap/policy.json').read_bytes())
assert policy['v5_template_sha256']['unit-entry.py']==hashlib.sha256((route/'bootstrap/templates/unit-entry.py').read_bytes()).hexdigest()
base=entry['SCRATCH_BASE']; recipe=load(str(route/'bootstrap.py'))['suffix']('a'*64)
assert str(base) not in ('/tmp','/repo','/home/unit')
create='RUN install -d -o unit -g unit -m 0755 '+str(base)
assert recipe.count(create)==1 and recipe.index(create)<recipe.index('USER unit')
class Files:
    O_RDONLY=0; O_DIRECTORY=65536; O_NOFOLLOW=131072
    def __init__(self,bad=False): self.fds={}; self.next=50; self.bad=bad
    def getuid(self): return 1000
    def open(self,name,flags,dir_fd=None):
        path=Path(name) if dir_fd is None else self.fds[dir_fd]/name
        self.next+=1; self.fds[self.next]=path; return self.next
    def info(self,path):
        other=path==Path('/tmp') or (self.bad and path==base)
        return NS(st_mode=stat.S_IFDIR|(0o777 if other else 0o755 if path==base else 0o700),st_uid=1000,st_dev=1,st_ino=len(path.parts))
    def stat(self,name,dir_fd,follow_symlinks):
        assert follow_symlinks is False
        return self.info(self.fds[dir_fd]/name)
    def fstat(self,fd): return self.info(self.fds[fd])
    def close(self,fd): del self.fds[fd]
def checked(path,bad=False):
    files=Files(bad); guard['os']=files
    try:
        fd=guard['physical_dir'](path,private=True); files.close(fd); answer='PASS'
    except ValueError as error: answer=str(error)
    assert not files.fds
    return answer
answers=[checked(Path('/tmp/cscb-unit-old')),checked(base/'cscb-unit-new'),checked(base/'cscb-unit-bad',True)]
assert answers==['unsafe-ancestor','PASS','unsafe-ancestor']
env=entry['child_environment'](Path(sys.argv[2]))
assert Path(env['TMPDIR'])==Path(sys.argv[2])/'tmp'
print(json.dumps({'ancestry':answers,'private_image_root':True,'guard_unchanged':True}))
`
    const envRoot = join(root, 'environment'); mkdirSync(envRoot)
    const run = spawnSync(PYTHON, [...PY_FLAGS, '-c', script, ROUTE, envRoot], {
      env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect([run.status, run.stderr]).toEqual([0, ''])
    expect(JSON.parse(run.stdout).ancestry).toEqual(['unsafe-ancestor', 'PASS', 'unsafe-ancestor'])
  }))

  test('copied select-main uses its adjacent committed guard and reports a failed guard before reading a receipt', () => ownCase((root, home) => {
    const route = join(root, 'copied-route'); mkdirSync(route)
    for (const file of ['mi-phase.py', 'mi-phase-fixture.py', 'shipped-bytes.py']) cpSync(join(ROUTE, file), join(route, file))
    const work = join(root, 'positive'); mkdirSync(work)
    const run = spawnSync(PYTHON, [...PY_FLAGS, join(route, 'mi-phase-fixture.py'), join(route, 'mi-phase.py'), work, 'select-main'], {
      env: hostSafeChildEnv(home, { tools: ['git'] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect([run.status, run.stderr]).toEqual([0, ''])
    expect(JSON.parse(run.stdout).select).toEqual({ exit: 0, state: 'EXITED', ok: true, code: null })
    const intent = readJson(join(work, 'B', 'R-phases', 'select-main.intent.json'))
    expect(intent.argv[4]).toBe(join(route, 'shipped-bytes.py'))
    writeFileSync(join(route, 'shipped-bytes.py'), 'raise SystemExit(23)\n')
    const bad = join(root, 'negative'); mkdirSync(bad)
    const refused = spawnSync(PYTHON, [...PY_FLAGS, join(route, 'mi-phase-fixture.py'), join(route, 'mi-phase.py'), bad, 'select-main'], {
      env: hostSafeChildEnv(home, { tools: ['git'] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: refused.stdout, stderr: refused.stderr })
    expect(refused.status).not.toBe(0)
    expect(refused.stderr).toContain('FIXTURE_SELECT_MAIN_FAILED:')
    expect(refused.stderr).not.toContain('FileNotFoundError')
    expect(existsSync(join(bad, 'B', 'R-formation-receipt.json'))).toBe(false)
  }))

  test('all eight retained capture controls run using only the copied packet, whose files remain byte-identical', () => ownCase((root, home) => {
    const packet = join(root, 'M-native-a53d8130-v2')
    cpSync(join(import.meta.dir, 'M-native-a53d8130-v2'), packet, { recursive: true })
    const wrapper = join(root, 'capture-controls-fixture.py')
    cpSync(join(import.meta.dir, 'capture-controls-fixture.py'), wrapper)
    const snapshot = () => listFiles(packet).map(path => [path, sha256(readFileSync(join(packet, path)))])
    const before = snapshot()
    const run = spawnSync(PYTHON, [...PY_FLAGS, wrapper], {
      env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect([run.status, run.stdout]).toEqual([0, ''])
    expect(run.stderr).toMatch(/Ran 8 tests in /)
    expect(run.stderr.trimEnd().endsWith('\nOK')).toBe(true)
    expect(snapshot()).toEqual(before)
    // Wrong fixture input shape fails closed, rather than silently substituting
    // a different source or loading the historical host path.
    writeFileSync(join(packet, 'capture-bindings.py'), 'HERE = "wrong shape"\n')
    const bad = spawnSync(PYTHON, [...PY_FLAGS, wrapper], {
      env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: bad.stdout, stderr: bad.stderr })
    expect(bad.status).not.toBe(0)
    expect(bad.stderr).toContain('CAPTURE_FIXTURE_HERE_SHAPE')
  }))

  test('the scheduler archive goes to a regular descriptor, extracts unchanged bytes, and never extracts a failed archive', () => ownCase((root, home) => {
    const bin = join(root, 'bin'); mkdirSync(bin)
    const repo = join(root, 'repo'); mkdirSync(repo)
    const fixture = join(root, 'archive.tar')
    const make = spawnSync(PYTHON, [...PY_FLAGS, '-c', 'import io,sys,tarfile\nwith tarfile.open(sys.argv[1],"w") as t:\n i=tarfile.TarInfo("payload"); i.size=7; t.addfile(i,io.BytesIO(b"content"))', fixture], {
      env: hostSafeChildEnv(home, { tools: [] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    expect([make.status, make.stderr]).toEqual([0, ''])
    const fakeGit = join(bin, 'git')
    writeFileSync(fakeGit, `#!/usr/bin/python3 -I
import json,os,stat,sys
from pathlib import Path
root=Path(__file__).parent.parent
if 'rev-parse' in sys.argv: print('a'*40)
elif 'archive' in sys.argv:
 regular=stat.S_ISREG(os.fstat(1).st_mode)
 (root/'transport.json').write_text(json.dumps({'regular':regular}))
 if not regular: raise SystemExit(24)
 if (root/'fail').exists(): raise SystemExit(23)
 sys.stdout.buffer.write((root/'archive.tar').read_bytes())
else: raise SystemExit(25)
`)
    chmodSync(fakeGit, 0o755)
    const helper = join(root, 'archive-fixture.ts')
    writeFileSync(helper, `import { archiveCommit } from ${JSON.stringify(join(ROUTE, '../../scripts/sched-lanes/context.ts'))};\narchiveCommit(process.argv[2]!, 'a'.repeat(40), process.argv[3]!);\n`)
    const output = join(root, 'output'); mkdirSync(output)
    const run = spawnSync(process.execPath, ['--no-env-file', '--config=/dev/null', helper, repo, output], {
      env: hostSafeChildEnv(home, { pathDirs: [bin], tools: ['tar'] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: run.stdout, stderr: run.stderr })
    expect([run.status, run.stderr]).toEqual([0, ''])
    expect(readJson(join(root, 'transport.json'))).toEqual({ regular: true })
    expect(readFileSync(join(output, 'commit.tar'))).toEqual(readFileSync(fixture))
    expect(readFileSync(join(output, 'tree', 'payload'), 'utf8')).toBe('content')
    writeFileSync(join(root, 'fail'), '')
    const failed = join(root, 'failed'); mkdirSync(failed)
    const bad = spawnSync(process.execPath, ['--no-env-file', '--config=/dev/null', helper, repo, failed], {
      env: hostSafeChildEnv(home, { pathDirs: [bin], tools: ['tar'] }), encoding: 'utf8', timeout: HARNESS_TIMEOUT_MS,
    })
    assertNoLeak({ stdout: bad.stdout, stderr: bad.stderr })
    expect(bad.status).not.toBe(0)
    expect(bad.stderr).toContain('git -C failed (exit 23)')
    expect(existsSync(join(failed, 'tree', 'payload'))).toBe(false)
    expect(existsSync(join(failed, 'commit.tar'))).toBe(true)
  }))
})
