/**
 * The commit-derived R binding generator (tests/release-acceptance/generate-bindings.py) and the
 * static two-candidate shipped-byte guard (tests/release-acceptance/shipped-bytes.py), each run as a
 * real child process against throwaway git repos. The guard's candidates are formed from a recorded
 * selected pre-conversion main (candidate A, with R's own release paths) and R itself (candidate B).
 *
 * The generator fixture commits a copy of the checked-in tests/release-acceptance tree, so the
 * generator finds itself and its closure at the commit, as it does in the real repository. Its cases
 * cover the full route (Source map, R wrapper, lane plan, kit derivative), the missing-input paths,
 * every refusal that keeps a stale, aliased, mutated, oversize or typed-in value out, and that no
 * authority is established and nothing is written to the repository. The M control reproduces the
 * retained M Source map from this repository's own history. A binding-aware static audit holds the generator,
 * the guard and native-qualify.py to the caller-environment contract for their own code (one named PATH read in
 * the generator and in native-qualify.py, each opened by its named unset-PATH refusal, none in the guard; exec only at
 * the committed-blob sites, no eval), each rule with a planted-mutation proof and harmless controls on a copy of the
 * source. Run controls cover the same contract: the PATH reaching only the archive children, both unset-PATH refusals
 * before any child or lookup, the generator's also from its real command line for generate and for qualify-native,
 * whose re-derivation of the generation refuses an unset PATH before the producer loads (PATH-CLI-01/02),
 * native-qualify's lookups on the caller PATH over a fake consumer, and a caller TMPDIR staying the generator's own
 * scratch (TMPDIR-01, with planted breaks).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  realpathSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { hostSafeChildEnv, isUnder } from './test-helpers/host-safe-env.ts'

const REPO = join(import.meta.dir, '..')
const ROUTE = join(import.meta.dir, 'release-acceptance')
const GENERATOR = join(ROUTE, 'generate-bindings.py')
const GUARD = join(ROUTE, 'shipped-bytes.py')
const NATIVE_QUALIFY = join(ROUTE, 'native-qualify.py')
const PYTHON = '/usr/bin/python3'
const PY_FLAGS = ['-I', '-S', '-B']
const TEST2 = 'tests/release-acceptance/test2'
const WRAPPER = `${TEST2}/M-native-a53d8130-v2/run-native.py`
const PINS = `${TEST2}/M-qualification-a53d8130-r59/source-pins.json`
const LANE_PLAN = `${TEST2}/M-qualification-a53d8130-r59/lane-plan.json`
const KIT = `${TEST2}/M-native-recovery-a53d8130-r66`
const PIN_GROUPS = ['files', 'audited_dependency_files', 'swept_helper_files']
const M_COMMIT = 'a53d81300e9abe77d594042b0950b1e81d79bd4f'
const M_TREE = '19ec21dd7e68c73040abff79cfe7deb8958d5a51'
const M_SOURCE_MAP_SHA256 = 'b4bd1f92cca3005df664cda5fb78d608afac4db360271313f7d642ebbbe501db'
const M_SOURCE_MAP_FILE_COUNT = 1655
const UNESTABLISHED_GATES = 7

const FIXTURE_USER_NAME = 'Fixture'
const FIXTURE_USER_EMAIL = 'test@example.invalid'
/** `GIT_CONFIG_NOSYSTEM=1` keeps the system git configuration out, as the temp HOME keeps the global one out. */
const FIXTURE_GIT_EXTRAS: Readonly<Record<string, string>> = Object.freeze({ GIT_CONFIG_NOSYSTEM: '1' })

// One generate run reads every fixture object, execs the committed builder and, on the full route,
// rebinds and regenerates the R66 kit twice (plan and output); the old rebind controls ran 49 such
// plans inside their 60 s bound.
const GENERATE_TIMEOUT_MS = 120_000
// One guard run is a handful of git reads.
const GUARD_TIMEOUT_MS = 30_000
// One git call in a fixture of under two thousand small files (the oversize case adds one 64 MiB blob).
const GIT_TIMEOUT_MS = 60_000
// Building the generator fixture: copying the closure, padding files and about a dozen commits.
const FIXTURE_TIMEOUT_MS = 180_000
// Bun's per-test budget: the child's own bound plus room for spawning and reading outputs.
const TEST_MARGIN_MS = 30_000
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
// The generator's per-blob bound (BLOB_MAX); one byte more is refused.
const BLOB_MAX = 64 * 1024 * 1024
// The generator's bound on each explicit input file (INPUT_MAX).
const INPUT_MAX = 65536
// File count of the full-route fixture. The builder's AST round trip maps every bare constant equal to
// the R count back to M's, so the count must not occur as a number in any kit member; 1601 does not.
const FULL_ROUTE_FILE_COUNT = 1601
// The generator's one-line refusal when the caller PATH is unset at its archive step, exactly as it prints it.
const RUN_ARCHIVE_PATH_UNSET_LINE = '{"status": "REFUSED", "code": "RUN_ARCHIVE_PATH_UNSET"}\n'
/**
 * A fixture stand-in for the committed bootstrap validator, committed only in the disposable fixture repository: it
 * accepts any attempt directory, reads nothing from it and returns one well-formed authority for the commit, so a run
 * with a bootstrap attempt (generate's --bootstrap-attempt, or one a generation records for qualify-native) gets past
 * the bootstrap step to the run identity and its archive step. Its authority and credit fields carry no acceptance:
 * every run over it refuses before writing anything.
 */
const FAKE_BOOTSTRAP = [
  'import hashlib',
  'import json',
  '',
  "AUTHORITY_KIND = 'FIXTURE_BOOTSTRAP_AUTHORITY'",
  '',
  '',
  'class Refused(ValueError):',
  '    pass',
  '',
  '',
  'def closure(source, raw):',
  '    return hashlib.sha256(raw).hexdigest()',
  '',
  '',
  'def validate(attempt, source, validator_sha256):',
  "    authority = {'kind': AUTHORITY_KIND, 'commit': source['commit'], 'tree': source['tree'], 'nonce': 'a' * 64,",
  "                 'run_ended_at': '2030-01-01T00:00:00Z', 'image_id': 'fixture-image', 'image_identity_basis': 'fixture',",
  "                 'validator': {'sha256': validator_sha256}, 'job': 'fixture-job', 'packet_seal': 'b' * 64,",
  "                 'context_seal': 'c' * 64}",
  "    return authority, (json.dumps(authority, indent=1, sort_keys=True) + '\\n').encode()",
  '',
  '',
  'def expected_of(authority):',
  "    return {'accepted': True, 'commit': authority['commit'], 'tree': authority['tree'],",
  "            'ordered_M_provenance_credit': True, 'full_unit_credit': True, 'job': authority['job'],",
  "            'packet_seal': authority['packet_seal'], 'context_seal': authority['context_seal']}",
  '',
].join('\n')

type Fixture = { root: string; home: string; repo: string }
type Run = { code: number | null; signal: string | null; stdout: string; stderr: string }

function sha256(raw: Buffer | string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function git(fx: Fixture, ...args: string[]): string {
  return execFileSync('git', ['-C', fx.repo, ...args], {
    encoding: 'utf-8', stdio: 'pipe', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES,
    env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: FIXTURE_GIT_EXTRAS }),
  })
}

/** A git read whose output is raw bytes (a committed blob), never decoded. */
function gitBytes(fx: Fixture, ...args: string[]): Buffer {
  return execFileSync('git', ['-C', fx.repo, ...args], {
    stdio: 'pipe', timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES,
    env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: FIXTURE_GIT_EXTRAS }),
  })
}

function initRepo(prefix: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const fx: Fixture = { root, home: join(root, 'home'), repo: join(root, 'repo') }
  mkdirSync(fx.home)
  mkdirSync(fx.repo)
  git(fx, 'init', '-q')
  git(fx, 'config', 'user.name', FIXTURE_USER_NAME)
  git(fx, 'config', 'user.email', FIXTURE_USER_EMAIL)
  git(fx, 'config', 'commit.gpgsign', 'false')
  return fx
}

// Every commit message, fixtures included, ends with one blank line and this trailer exactly once.
const COMMIT_TRAILER = 'Co-authored-by: Codex <noreply@openai.com>'

function commitAll(fx: Fixture, message: string): string {
  git(fx, 'add', '-A')
  git(fx, 'commit', '-q', '-m', `${message}\n\n${COMMIT_TRAILER}`)
  return git(fx, 'rev-parse', 'HEAD').trim()
}

/**
 * Check out exactly `base` in the disposable fixture: untracked and ignored files an earlier mutation left behind
 * (a checkout keeps them) are removed, so no variant inherits another's leftovers.
 */
function exactBase(fx: Fixture, base: string): void {
  git(fx, 'checkout', '-q', '--detach', base)
  git(fx, 'clean', '-fdxq')
  expect(git(fx, 'status', '--porcelain', '--ignored')).toBe('')
}

/** Commit one mutation of exactly `base` on a detached HEAD, then return the work tree to exactly `base`. */
function variant(fx: Fixture, base: string, message: string, mutate: (repo: string) => void): string {
  exactBase(fx, base)
  mutate(fx.repo)
  const commit = commitAll(fx, message)
  exactBase(fx, base)
  return commit
}

function committedPaths(fx: Fixture, commit: string): string[] {
  return git(fx, 'ls-tree', '-r', '-z', '--name-only', '--full-tree', commit).split('\0').filter(Boolean)
}

function write(repo: string, path: string, raw: string | Buffer): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), raw)
}

function python(fx: Fixture, args: string[], timeoutMs: number): Run {
  const child = spawnSync(PYTHON, [...PY_FLAGS, ...args], {
    cwd: fx.root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'],
    env: hostSafeChildEnv(fx.home, { tools: ['git'], extras: FIXTURE_GIT_EXTRAS }),
  })
  if (child.error) throw child.error
  return { code: child.status, signal: child.signal, stdout: child.stdout, stderr: child.stderr }
}

function lastLine(run: Run): any {
  const lines = run.stdout.trim().split('\n')
  try {
    return JSON.parse(lines[lines.length - 1] ?? '')
  } catch {
    throw new Error(`unparseable stdout (exit ${run.code}, signal ${run.signal}): ${run.stdout.slice(0, 400)} ${run.stderr.slice(0, 400)}`)
  }
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function listFiles(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
    : [`${prefix}${entry.name}`]).sort()
}

describe('generate-bindings.py', () => {
  let fx: Fixture
  const C: Record<string, string> = {}
  let pinnedPaths: string[] = []
  let kitMember = ''
  let outCounter = 0

  function freshOut(): string {
    outCounter += 1
    return join(fx.root, `out-${outCounter}`)
  }

  function generator(args: string[]): Run & { doc: any } {
    const run = python(fx, [GENERATOR, ...args], GENERATE_TIMEOUT_MS)
    return { ...run, doc: lastLine(run) }
  }

  function generate(commit: string, out: string, extra: string[] = [], mode = 'generate') {
    return generator([mode, '--repo', fx.repo, '--commit', commit, '--out', out, ...extra])
  }

  function refused(commit: string, code: string, extra: string[] = [], mode = 'generate', out = freshOut()) {
    const run = generate(commit, out, extra, mode)
    expect(run.doc).toEqual({ status: 'REFUSED', code })
    expect(run.code).toBe(3)
    if (!code.startsWith('OUT_')) expect(existsSync(out)).toBe(false)
  }

  function inputFile(name: string, raw: string): string {
    const path = join(fx.root, name)
    writeFileSync(path, raw)
    return path
  }

  beforeAll(() => {
    fx = initRepo('generate-bindings-')
    cpSync(ROUTE, join(fx.repo, 'tests', 'release-acceptance'), {
      recursive: true, filter: source => basename(source) !== '__pycache__',
    })
    write(fx.repo, 'README.md', 'fixture\n')
    C.plain = commitAll(fx, 'plain')

    // Full route: the pinned Source paths exist and the fixture's source-pins.json pins their bytes,
    // so the lane plan carries to R unchanged (the real pins name this repository's own files).
    const pins = readJson(join(fx.repo, PINS))
    for (const group of PIN_GROUPS) {
      for (const path of Object.keys(pins[group])) {
        if (path === 'note') continue
        const raw = `fixture pinned ${path}\n`
        write(fx.repo, path, raw)
        pins[group][path] = sha256(raw)
        pinnedPaths.push(path)
      }
    }
    writeFileSync(join(fx.repo, PINS), `${JSON.stringify(pins, null, 2)}\n`)
    git(fx, 'add', '-A')
    const tracked = git(fx, 'ls-files', '-z').split('\0').filter(Boolean).length
    for (let i = tracked; i < FULL_ROUTE_FILE_COUNT; i++) write(fx.repo, `fill/${String(i).padStart(4, '0')}.txt`, `filler ${i}\n`)
    C.pinned = commitAll(fx, 'pinned')

    kitMember = Object.keys(readJson(join(fx.repo, KIT, 'manifest.json')).files)[0]!
    const base = C.pinned!
    C.pinChanged = variant(fx, base, 'pin changed', repo => appendFileSync(join(repo, pinnedPaths[0]!), 'changed\n'))
    C.symlink = variant(fx, base, 'symlink', repo => symlinkSync('README.md', join(repo, 'link')))
    C.generatorChanged = variant(fx, base, 'generator changed', repo =>
      appendFileSync(join(repo, 'tests/release-acceptance/generate-bindings.py'), '# changed\n'))
    C.generatorAbsent = variant(fx, base, 'generator absent', repo => rmSync(join(repo, 'tests/release-acceptance/generate-bindings.py')))
    C.wrapperChanged = variant(fx, base, 'wrapper changed', repo => appendFileSync(join(repo, WRAPPER), '\n'))
    C.lanePlanChanged = variant(fx, base, 'lane plan changed', repo => appendFileSync(join(repo, LANE_PLAN), '\n'))
    C.kitMemberChanged = variant(fx, base, 'kit member changed', repo => appendFileSync(join(repo, KIT, kitMember), '\n'))
    C.kitManifestChanged = variant(fx, base, 'kit manifest changed', repo => appendFileSync(join(repo, KIT, 'manifest.json'), '\n'))
    C.oversize = variant(fx, base, 'oversize blob', repo => writeFileSync(join(repo, 'big.bin'), Buffer.alloc(BLOB_MAX + 1)))
    C.fakeBootstrap = variant(fx, base, 'fixture bootstrap validator', repo =>
      write(repo, 'tests/release-acceptance/bootstrap.py', FAKE_BOOTSTRAP))
    git(fx, 'tag', '-a', '-m', 'fixture tag', 'fixture-tag', base)
    C.tagObject = git(fx, 'rev-parse', 'fixture-tag').trim()
  }, FIXTURE_TIMEOUT_MS)

  afterAll(() => {
    if (fx) rmSync(fx.root, { recursive: true, force: true })
  })

  // A case that makes its own scratch registers it here; it is removed after that case.
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  test('fixture commits carry the repo-local fake identity (not rewritten or overridden)', () => {
    expect(git(fx, 'log', '-1', '--format=%an <%ae>', C.pinned!).trim()).toBe(`${FIXTURE_USER_NAME} <${FIXTURE_USER_EMAIL}>`)
    expect(git(fx, 'log', '-1', '--format=%B', C.pinned!).trimEnd()).toBe(`pinned\n\n${COMMIT_TRAILER}`)
  })

  describe('full route', () => {
    let out = ''
    let run: Run & { doc: any }
    let refsBefore = ''

    beforeAll(() => {
      refsBefore = git(fx, 'for-each-ref', '--format=%(refname) %(objectname)') + git(fx, 'rev-parse', 'HEAD')
      out = freshOut()
      run = generate(C.pinned!, out)
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('generates unadmitted outputs with every authority unestablished', () => {
      expect(run.code).toBe(0)
      expect(run.doc.status).toBe('GENERATED_UNADMITTED')
      expect(run.doc.gates).toEqual(['UNESTABLISHED'])
      expect(run.doc.generation_sha256).toBe(sha256(readFileSync(join(out, 'generation.json'))))
      const plan = readJson(join(out, 'plan.json'))
      expect(Object.values(plan.gates)).toEqual(Array(UNESTABLISHED_GATES).fill('UNESTABLISHED'))
      expect(plan.operational).toBe('HELD')
      expect([plan.binding, plan.binding_sha256, plan.vectors, plan.admission_proposed]).toEqual([null, null, null, null])
      const generation = readJson(join(out, 'generation.json'))
      expect(generation.kind).toBe('COMMIT_DERIVED_UNADMITTED_NOT_ACCEPTANCE')
      expect(generation.operational).toBe('HELD')
    })

    test('derives commit, tree and the Source map from the commit alone', () => {
      const generation = readJson(join(out, 'generation.json'))
      const tree = git(fx, 'rev-parse', `${C.pinned}^{tree}`).trim()
      expect([generation.commit, generation.tree, generation.source_map_file_count]).toEqual([C.pinned, tree, FULL_ROUTE_FILE_COUNT])
      const dir = `R-native-${C.pinned!.slice(0, 8)}-generated`
      expect(generation.source_dir).toBe(dir)
      const mapRaw = readFileSync(join(out, 'source', dir, 'source-inputs.json'))
      expect(generation.source_map_sha256).toBe(sha256(mapRaw))
      // Independent of the generator: the checked-out pinned commit's files as the file system holds them.
      const modes = new Map(git(fx, 'ls-files', '-s', '-z').split('\0').filter(Boolean).map(row => {
        const [meta, path] = row.split('\t') as [string, string]
        return [path, meta.split(' ')[0]!]
      }))
      const files: Record<string, { bytes: number; mode: string; sha256: string }> = {}
      for (const [path, mode] of modes) {
        const raw = readFileSync(join(fx.repo, path))
        files[path] = { bytes: raw.length, mode, sha256: sha256(raw) }
      }
      expect(JSON.parse(mapRaw.toString())).toEqual({ commit: C.pinned, files, tree })
      expect(Object.keys(files).length).toBe(FULL_ROUTE_FILE_COUNT)
    })

    test('rebinds the R wrapper only at its catalogued contexts and keeps it provisional', () => {
      const generation = readJson(join(out, 'generation.json'))
      const dir = join(realpathSync(out), 'source', generation.source_dir)
      const raw = readFileSync(join(dir, 'run-native.py'), 'utf8')
      expect(generation.native_wrapper_sha256).toBe(sha256(raw))
      expect(generation.native_wrapper_state).toBe('PROVISIONAL_UNRESOLVED_FIELDS')
      const m = readFileSync(join(ROUTE, 'test2/M-native-a53d8130-v2/run-native.py'), 'utf8')
      const mHere = /^HERE = Path\('([^']+)'\)$/m.exec(m)![1]!
      const mSource = /^SOURCE = Path\('([^']+)'\)$/m.exec(m)![1]!
      // The fixture work tree is checked out at the commit, so SOURCE is the frozen work tree.
      const pairs: [string, string][] = [
        [`HERE = Path('${mHere}')`, `HERE = Path('${dir}')`],
        [`SOURCE = Path('${mSource}')`, `SOURCE = Path('${realpathSync(fx.repo)}')`],
        [`OUTPUT = HERE / 'collab1-full-M-${M_COMMIT.slice(0, 8)}-attempt1'`, `OUTPUT = HERE / 'collab1-full-R-${C.pinned!.slice(0, 8)}-attempt1'`],
        [`COMMIT = '${M_COMMIT}'`, `COMMIT = '${C.pinned}'`],
        [`TREE = '${M_TREE}'`, `TREE = '${generation.tree}'`],
        [`len(files) == ${M_SOURCE_MAP_FILE_COUNT}`, `len(files) == ${FULL_ROUTE_FILE_COUNT}`],
      ]
      let back = raw
      for (const [mText, rText] of pairs) {
        expect(raw.split(rText).length - 1).toBe(1)
        back = back.replace(rText, mText)
      }
      expect(back).toBe(m)
      const missing = generation.missing.map((entry: { field: string }) => entry.field)
      for (const field of ['wrapper.authority', 'wrapper.expected', 'wrapper.window', 'wrapper.native', 'source.release_receipt']) expect(missing).toContain(field)
      expect(missing).not.toContain('wrapper.source')
      expect(generation.native_paths.source).toBe(realpathSync(fx.repo))
    })

    test('carries the lane plan and Source pins to R and regenerates the kit derivative', () => {
      const generation = readJson(join(out, 'generation.json'))
      const lane = readFileSync(join(out, 'qualification', 'lane-plan.json'), 'utf8')
      expect(lane).toContain(`"source": "source-pins.json (commit ${C.pinned!.slice(0, 8)}, tree ${generation.tree.slice(0, 8)}):`)
      expect(generation.lane_plan_sha256).toBe(sha256(lane))
      const pins = readJson(join(out, 'qualification', 'source-pins.json'))
      expect([pins.commit, pins.tree, pins.archive]).toEqual([C.pinned, generation.tree, 'GIT_COMMIT_BLOBS_READ_BY_GENERATE_BINDINGS'])
      const record = readJson(join(out, 'record.json'))
      expect(record.source.identity).toEqual({
        commit: C.pinned, tree: generation.tree, lane_plan_sha256: generation.lane_plan_sha256,
        native_wrapper_sha256: generation.native_wrapper_sha256, source_map_sha256: generation.source_map_sha256,
        source_map_file_count: FULL_ROUTE_FILE_COUNT, source_dir: generation.source_dir,
        source: generation.native_paths.source, native_folder: generation.native_paths.here,
        native_map_from_kit: relative(join(`${dirname(dirname(generation.native_paths.here))}.sealed`, 'kit'), generation.native_paths.here),
      })
      const api = readFileSync(join(out, 'kit', 'native-api.ts'), 'utf8')
      expect(api).toContain(`export const SOURCE = '${generation.native_paths.source}'`)
      expect(api).toContain(`join(ROOT, '${record.source.identity.native_map_from_kit}/source-inputs.json')`)
      expect(readFileSync(join(out, 'kit', 'recovery.py'), 'utf8')).toContain(`OLD = BASE / '${generation.native_paths.here}'`)
      expect(record.kit).toEqual({ m_manifest_sha256: sha256(readFileSync(join(ROUTE, 'test2/M-native-recovery-a53d8130-r66/manifest.json'))) })
      const plan = readJson(join(out, 'plan.json'))
      expect(generation.kit_derivative_manifest_sha256).toBe(sha256(readFileSync(join(out, 'kit', 'manifest.json'))))
      for (const [name, pin] of Object.entries(plan.r_derivative.members as Record<string, string>)) {
        expect(`${name}:${sha256(readFileSync(join(out, 'kit', name)))}`).toBe(`${name}:${pin}`)
      }
      expect(readFileSync(join(out, 'kit', 'native-api.ts'), 'utf8')).toContain(`export const COMMIT = '${C.pinned}'`)
    })

    test('lists every output and closure digest, and the M control as not checked without the M commit', () => {
      const generation = readJson(join(out, 'generation.json'))
      const written = listFiles(out).filter(name => name !== 'generation.json')
      expect(Object.keys(generation.outputs).sort()).toEqual(written)
      for (const name of written) expect(`${name}:${generation.outputs[name]}`).toBe(`${name}:${sha256(readFileSync(join(out, name)))}`)
      // Independent of the generator: the closure members as the pinned commit holds them (its tree and blobs),
      // never the checkout, whose source-pins.json the fixture rewrote before committing.
      const route = 'tests/release-acceptance/'
      const members = new Map(gitBytes(fx, 'ls-tree', '-r', '-z', '--full-tree', C.pinned!, '--', route).toString('utf8')
        .split('\0').filter(Boolean).map(row => {
          const [meta, path] = row.split('\t') as [string, string]
          return [path.slice(route.length), meta.split(' ')] as const
        }))
      const closure = [...members.keys()].sort()
      expect(closure).toEqual(listFiles(ROUTE).filter(name => !name.includes('__pycache__')))
      for (const [name, [mode, kind]] of members) expect(`${name}:${kind}:${['100644', '100755'].includes(mode!)}`).toBe(`${name}:blob:true`)
      expect(Object.keys(generation.closure).sort()).toEqual(closure)
      for (const name of closure) {
        const committed = gitBytes(fx, 'show', `${C.pinned}:${route}${name}`)
        expect(`${name}:${generation.closure[name]}`).toBe(`${name}:${sha256(committed)}`)
      }
      // The discriminator: the commit's source-pins.json is not the checkout's, so a checkout oracle cannot pass.
      const pinsMember = PINS.slice(route.length)
      expect(sha256(gitBytes(fx, 'show', `${C.pinned}:${PINS}`))).not.toBe(sha256(readFileSync(join(REPO, PINS))))
      expect(generation.closure[pinsMember]).not.toBe(sha256(readFileSync(join(ROUTE, pinsMember))))
      expect(generation.generator_sha256).toBe(sha256(readFileSync(GENERATOR)))
      expect(generation.m_control).toEqual({ state: 'M_COMMIT_ABSENT_NOT_CHECKED' })
    })

    test('writes output files outside the repository, writable only by their owner', () => {
      expect(relative(fx.repo, out).startsWith('..')).toBe(true)
      for (const name of listFiles(out)) expect(`${name}:${(statSync(join(out, name)).mode & 0o022).toString(8)}`).toBe(`${name}:0`)
    })

    test('is deterministic for the same commit and output path', () => {
      const first = new Map(listFiles(out).map(name => [name, sha256(readFileSync(join(out, name)))]))
      rmSync(out, { recursive: true })
      const again = generate(C.pinned!, out)
      expect(again.code).toBe(0)
      expect(again.doc.generation_sha256).toBe(run.doc.generation_sha256)
      expect(new Map(listFiles(out).map(name => [name, sha256(readFileSync(join(out, name)))]))).toEqual(first)
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('leaves the repository, its refs and HEAD untouched', () => {
      expect(git(fx, 'status', '--porcelain', '--untracked-files=all')).toBe('')
      expect(git(fx, 'for-each-ref', '--format=%(refname) %(objectname)') + git(fx, 'rev-parse', 'HEAD')).toBe(refsBefore)
    })
  })

  test('TMPDIR-01: a caller TMPDIR stays the generator\'s scratch only: never an output, a child TMPDIR or a path outside its own work', () => {
    const callerTmp = join(fx.root, 'caller-tmp')
    const work = join(callerTmp, 'harness-work')
    const out = freshOut()
    roots.push(callerTmp, out)
    mkdirSync(work, { recursive: true })
    // The real generate run, then the real archive step over the same commit, with every tempfile directory the
    // generator makes and every child it starts recorded (the children still run). The Git reads that feed the
    // archive step run before recording starts, with the fixture HOME.
    const harness = [
      'import json, subprocess, sys, tempfile',
      'generator, repo, commit, out, home, work = sys.argv[1:7]',
      "scope = {'__name__': 'tmpdir_control', '__file__': generator}",
      "exec(compile(open(generator, 'rb').read(), generator, 'exec'), scope)",
      "git = scope['Git'](repo, home)",
      'entries = git.entries(commit)',
      'blobs = git.blobs(oid for _name, _mode, oid in entries)',
      'owned, children, lines = [], [], []',
      'real_mkdtemp = tempfile.mkdtemp',
      'def mkdtemp(*args, **kwargs):',
      '    path = real_mkdtemp(*args, **kwargs)',
      '    owned.append(path)',
      '    return path',
      'class Recorded(subprocess.Popen):',
      '    def __init__(self, argv, *args, **kwargs):',
      "        children.append({'argv0': argv[0], 'env': kwargs.get('env')})",
      '        super().__init__(argv, *args, **kwargs)',
      'tempfile.mkdtemp = mkdtemp',
      'subprocess.Popen = Recorded',
      "code = scope['main'](['generate', '--repo', repo, '--commit', commit, '--out', out], lines.append)",
      "digest = scope['archived_tree_digest'](repo, commit, entries, blobs, work)",
      "print(json.dumps({'code': code, 'lines': lines, 'owned': owned, 'children': children, 'digest': digest}))",
    ].join('\n')
    const child = spawnSync(PYTHON, [...PY_FLAGS, '-c', harness, GENERATOR, fx.repo, C.pinned!, out, fx.home, work], {
      cwd: fx.root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: GENERATE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
      env: hostSafeChildEnv(fx.home, { tools: ['git', 'tar'], extras: { GIT_CONFIG_NOSYSTEM: '1', TMPDIR: callerTmp } }),
    })
    if (child.error) throw child.error
    const run: Run = { code: child.status, signal: child.signal, stdout: child.stdout, stderr: child.stderr }
    expect(run.stderr).toBe('')
    expect(run.code).toBe(0)
    const result = lastLine(run) as { code: number; lines: string[]; owned: string[]; children: ChildRecord[]; digest: string }
    expect(result.code).toBe(0)
    expect(JSON.parse(result.lines.join('')).status).toBe('GENERATED_UNADMITTED')
    expect(result.digest).toMatch(/^[0-9a-f]{64}$/)
    // tempfile took the caller TMPDIR for the generator's own work directory, and the archive scratch is its own too.
    expect(result.owned.some(dir => dirname(dir) === callerTmp && basename(dir).startsWith('generate-bindings-'))).toBe(true)
    expect(result.owned.some(dir => dirname(dir) === work && basename(dir).startsWith('run-archive-'))).toBe(true)
    const gitChild = result.children.find(c => c.env !== null && 'GIT_CONFIG_NOSYSTEM' in c.env)
    const archiveChild = result.children.find(c => c.env !== null && 'TMPDIR' in c.env)
    expect([gitChild?.argv0 !== undefined, archiveChild?.argv0]).toEqual([true, 'git'])
    // Every exported surface: the written outputs, the printed summary and the archive digest.
    const outputs: Record<string, string> = Object.fromEntries(listFiles(out).map(name => [name, readFileSync(join(out, name), 'latin1')]))
    outputs['<summary>'] = result.lines.join('')
    outputs['<digest>'] = result.digest
    expect(Object.keys(outputs).length).toBeGreaterThan(1)
    expect(tmpdirViolations(callerTmp, result.owned, result.children, outputs)).toEqual([])
    // Nothing of the generator's is left under the caller TMPDIR.
    expect([readdirSync(callerTmp), readdirSync(work)]).toEqual([['harness-work'], []])

    // Planted on copies of the real records, each break must be reported.
    const planted = (edit: (children: ChildRecord[], outs: Record<string, string>) => void): string => {
      const children = structuredClone(result.children)
      const outs = { ...outputs }
      edit(children, outs)
      return tmpdirViolations(callerTmp, result.owned, children, outs).join('\n')
    }
    const archiveIndex = result.children.indexOf(archiveChild!)
    const gitIndex = result.children.indexOf(gitChild!)
    expect(planted(children => { children[archiveIndex]!.env!['TMPDIR'] = callerTmp })).toContain('TMPDIR is the caller TMPDIR')
    expect(planted(children => { children[gitIndex]!.env!['TMPDIR'] = children[gitIndex]!.env!['HOME']! })).toContain('env keys')
    expect(planted(children => { children[gitIndex]!.env!['HOME'] = join(callerTmp, 'not-owned') }))
      .toContain(`HOME under the caller TMPDIR outside a generator-owned directory: ${join(callerTmp, 'not-owned')}`)
    expect(planted((_children, outs) => { outs['planted.json'] = `{"scratch": "${work}"}` })).toContain('output planted.json names the caller TMPDIR')
  }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

  describe('the unset-PATH refusal from the real command line, over the fixture bootstrap validator', () => {
    // The real command line with the caller PATH deleted inside the child, from the launcher's own os.environ, then the
    // generator run as __main__; the child env is otherwise the fixture's, and no host PATH is set or replaced.
    const launcher = [
      'import os, runpy, sys',
      "del os.environ['PATH']",
      'sys.argv = sys.argv[1:]',
      "runpy.run_path(sys.argv[0], run_name='__main__')",
    ].join('\n')
    let caseRoot = ''
    let attempt = ''

    beforeEach(() => {
      caseRoot = realpathSync(mkdtempSync(join(fx.root, 'path-cli-')))
      attempt = join(caseRoot, 'attempt')
      mkdirSync(attempt)
    })

    afterEach(() => {
      if (caseRoot) rmSync(caseRoot, { recursive: true, force: true })
      caseRoot = attempt = ''
    })

    function pathUnset(args: string[]): Run {
      return python(fx, ['-c', launcher, GENERATOR, ...args], GENERATE_TIMEOUT_MS)
    }

    test('PATH-CLI-01: generate --bootstrap-attempt refuses RUN_ARCHIVE_PATH_UNSET at its archive step and writes no out', () => {
      const out = join(caseRoot, 'out')
      const run = pathUnset(['generate', '--repo', fx.repo, '--commit', C.fakeBootstrap!, '--out', out, '--bootstrap-attempt', attempt])
      expect([run.code, run.signal, run.stdout, run.stderr]).toEqual([3, null, RUN_ARCHIVE_PATH_UNSET_LINE, ''])
      expect([readdirSync(caseRoot), readdirSync(attempt)]).toEqual([['attempt'], []])
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('PATH-CLI-02: qualify-native refuses RUN_ARCHIVE_PATH_UNSET while re-deriving the generation, before its producer loads', () => {
      // A recorded generation as qualify-native first reads it: its kind, its commit and its recorded bootstrap attempt.
      const generation = join(caseRoot, 'generation')
      mkdirSync(generation)
      const record = `${JSON.stringify({ kind: 'COMMIT_DERIVED_UNADMITTED_NOT_ACCEPTANCE', commit: C.fakeBootstrap,
        inputs: { bootstrap_attempt: { path: attempt } } })}\n`
      writeFileSync(join(generation, 'generation.json'), record)
      const run = pathUnset(['qualify-native', '--repo', fx.repo, '--commit', C.fakeBootstrap!, '--generation', generation,
        '--evidence', join(caseRoot, 'evidence.json'), '--out', join(caseRoot, 'native.json')])
      // The re-derivation's refusal, not the producer's NATIVE_QUALIFY:PATH_UNSET: the evidence (never created) is not
      // read, no out is written and the generation is unchanged.
      expect([run.code, run.signal, run.stdout, run.stderr]).toEqual([3, null, RUN_ARCHIVE_PATH_UNSET_LINE, ''])
      expect(readdirSync(caseRoot).sort()).toEqual(['attempt', 'generation'])
      expect([readdirSync(generation), readFileSync(join(generation, 'generation.json'), 'utf8')]).toEqual([['generation.json'], record])
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
  })

  describe('missing inputs', () => {
    test('a commit without the pinned Source lists the lane plan missing and derives no identity or kit', () => {
      const out = freshOut()
      const run = generate(C.plain!, out)
      expect(run.code).toBe(0)
      const generation = readJson(join(out, 'generation.json'))
      const lane = generation.missing.find((entry: { field: string }) => entry.field === 'source.lane_plan')
      expect(lane.supplied_by).toContain(pinnedPaths[0]!)
      expect(generation.missing.map((entry: { field: string }) => entry.field)).toContain('source.identity')
      expect([generation.lane_plan_sha256, generation.capsule_sha256, generation.kit_derivative_manifest_sha256]).toEqual([null, null, null])
      expect(existsSync(join(out, 'kit'))).toBe(false)
      expect(existsSync(join(out, 'qualification'))).toBe(false)
      expect(readJson(join(out, 'record.json')).source).toBeUndefined()
      expect(Object.values(generation.gates)).toEqual(Array(UNESTABLISHED_GATES).fill('UNESTABLISHED'))
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('one changed pinned Source file names exactly that file', () => {
      const out = freshOut()
      const run = generate(C.pinChanged!, out)
      expect(run.code).toBe(0)
      const lane = readJson(join(out, 'generation.json')).missing.find((entry: { field: string }) => entry.field === 'source.lane_plan')
      expect(lane.supplied_by).toBe(`new reviewed R59 lane plan: pinned Source changed at R: ${pinnedPaths[0]}`)
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
  })

  describe('commit identity refusals', () => {
    test('aliases and malformed commits are refused before any read', () => {
      for (const alias of ['HEAD', 'fixture-tag', C.pinned!.slice(0, 12), C.pinned!.toUpperCase(), `${C.pinned}^{commit}`, ` ${C.pinned}`]) {
        refused(alias, 'MALFORMED:commit')
      }
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('an unknown commit and a tree id are refused by Git', () => {
      refused('f'.repeat(40), 'GIT_REFUSED:rev-parse')
      refused(git(fx, 'rev-parse', `${C.pinned}^{tree}`).trim(), 'GIT_REFUSED:rev-parse')
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('an annotated tag object is not the exact commit', () => {
      refused(C.tagObject!, 'COMMIT_NOT_EXACT')
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('the generator runs only as committed at the commit', () => {
      refused(C.generatorChanged!, 'GENERATOR_NOT_AT_COMMIT')
      refused(C.generatorAbsent!, 'GENERATOR_NOT_AT_COMMIT')
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
  })

  describe('closure mutation, tree shape and size refusals', () => {
    test('a changed M wrapper, lane plan or kit is refused', () => {
      refused(C.wrapperChanged!, 'M_WRAPPER_PIN')
      refused(C.lanePlanChanged!, 'M_LANE_PLAN_PIN')
      refused(C.kitMemberChanged!, `BUILDER:STALE_KIT_MEMBER:${kitMember}`)
      refused(C.kitManifestChanged!, 'BUILDER:STALE_KIT_MANIFEST')
    }, 4 * GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('a symlink in the tree is refused', () => {
      refused(C.symlink!, 'UNSUPPORTED_TREE_ENTRY')
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('a blob over the per-blob bound is refused', () => {
      refused(C.oversize!, 'OVERSIZE_BLOB')
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
  })

  describe('output location refusals', () => {
    test('an existing, relative, parentless or in-repository output is refused', () => {
      const existing = freshOut()
      mkdirSync(existing)
      refused(C.plain!, 'OUT_EXISTS', [], 'generate', existing)
      expect(readdirSync(existing)).toEqual([])
      refused(C.plain!, 'MALFORMED:out', [], 'generate', 'relative-out')
      refused(C.plain!, 'OUT_PARENT_MISSING', [], 'generate', join(fx.root, 'no-such-parent', 'out'))
      refused(C.plain!, 'OUT_INSIDE_REPOSITORY', [], 'generate', join(fx.repo, 'generated'))
      symlinkSync(fx.repo, join(fx.root, 'repo-link'))
      refused(C.plain!, 'OUT_INSIDE_REPOSITORY', [], 'generate', join(fx.root, 'repo-link', 'generated'))
      expect(existsSync(join(fx.repo, 'generated'))).toBe(false)
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
  })

  describe('decisions', () => {
    test('derived or observed values typed into decisions are refused', () => {
      refused(C.plain!, 'TYPED_DERIVED_INPUT', ['--decisions', inputFile('d1.json', '{"binding_values": {}}')])
      refused(C.plain!, 'TYPED_DERIVED_INPUT:source', ['--decisions', inputFile('d2.json', '{"source": {"identity": {}}}')])
      refused(C.plain!, 'TYPED_DERIVED_INPUT:kit', ['--decisions', inputFile('d3.json', `{"kit": {"m_manifest_sha256": "${'0'.repeat(64)}"}}`)])
      refused(C.plain!, 'MALFORMED:decisions.gates', ['--decisions', inputFile('d4.json', '{"gates": {}}')])
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('a relative or oversize decisions file is refused', () => {
      refused(C.plain!, 'MALFORMED:decisions', ['--decisions', 'decisions.json'])
      refused(C.plain!, 'OVERSIZE_INPUT:decisions', ['--decisions', inputFile('big.json', `{"mi": {}}${' '.repeat(INPUT_MAX)}`)])
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('MI decisions are withheld while the wrapper is provisional', () => {
      const out = freshOut()
      const run = generate(C.plain!, out, ['--decisions', inputFile('window.json',
        '{"window": {"start_utc": "2030-01-01T00:00:00Z", "end_utc": "2030-01-01T06:00:00Z"}}')])
      expect(run.code).toBe(0)
      const generation = readJson(join(out, 'generation.json'))
      expect(generation.withheld_until_wrapper_resolved).toEqual(['decisions.window'])
      // HEAD is not this commit, so its SOURCE is unresolved as well as the bootstrap fields.
      expect(generation.missing.map((entry: { field: string }) => entry.field)).toContain('wrapper.source')
      expect(readJson(join(out, 'record.json')).window).toBeUndefined()
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
  })

  describe('modes and observations', () => {
    const DEV2 = {
      kind: 'DATA_ONLY_NOT_ADMISSION', status: 'UNACCEPTED', accepted: null, native_admission: null,
      dev2: { hostname: 'fixture-host', account: 'horde', uid: 1000, boot: '00000000-0000-4000-8000-000000000000' }, tools: {},
    }

    test('argv outside the two modes is a usage refusal', () => {
      const base = ['--repo', fx.repo, '--commit', C.plain!, '--out', freshOut()]
      const cases: [string[], string][] = [
        [['observe', ...base], 'OBSERVE_WITHOUT_OBSERVATION'],
        [['generate', ...base, '--dev2-facts', inputFile('argv-dev2.json', '{}')], 'ARGV'],
        [['plan', ...base], 'ARGV'],
        [['generate', ...base, '--repo', fx.repo], 'ARGV'],
        [['generate', '--repo', fx.repo, '--commit', C.plain!], 'ARGV'],
        [['generate', ...base, '--decisions'], 'ARGV'],
      ]
      for (const [argv, code] of cases) {
        const run = generator(argv)
        expect(run.doc).toEqual({ status: 'REFUSED', code })
        expect(run.code).toBe(2)
      }
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    // The current dev2 route (R59 collector receipt, exact argv, frozen Source, policy binding) is exercised in
    // test2-bootstrap.test.ts DEV2-*. Here the legacy v3 fact documents stay as legacy refusals: they are never
    // current physical qualification.
    test('legacy v3 dev2 fact documents and receipts without a frozen Source are refused', () => {
      refused(C.plain!, 'MALFORMED:dev2-facts', ['--dev2-facts', inputFile('dev2.json', `${JSON.stringify(DEV2)}\n`)], 'observe')
      const receipt = join(realpathSync(fx.root), `dev2-receipt-${basename(freshOut())}`)
      mkdirSync(receipt)
      writeFileSync(join(receipt, 'argv.json'), `${JSON.stringify(['/usr/bin/python3', '-I', '-S', '-B',
        join(fx.repo, TEST2, 'M-qualification-a53d8130-r59/collector.py'), '--capture'])}\n`)
      writeFileSync(join(receipt, 'exit'), '0\n')
      writeFileSync(join(receipt, 'stderr'), '')
      writeFileSync(join(receipt, 'stdout'), `${JSON.stringify(DEV2)}\n`)
      // HEAD is not this commit, so there is no frozen Source whose collector the argv must name.
      refused(C.plain!, 'DEV2_NEEDS_FROZEN_SOURCE', ['--dev2-facts', receipt], 'observe')
    }, 2 * GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)

    test('observer output in the wrong shape is refused', () => {
      refused(C.plain!, 'OBSERVATION_SHAPE:test2', ['--test2-observation', inputFile('test2.json', '{}\n{}\n')], 'observe')
    }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
  })

  test('M control: the Source map algorithm reproduces the retained M map from this repository', () => {
    const harness = [
      'import json, sys, tempfile',
      "scope = {'__name__': 'm_control'}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), scope)",
      'with tempfile.TemporaryDirectory() as home:',
      "    git = scope['Git'](sys.argv[2], home)",
      '    tree = git.commit(sys.argv[3])',
      '    entries = git.entries(sys.argv[3])',
      '    blobs = git.blobs(oid for _n, _m, oid in entries)',
      "    raw = scope['source_map'](sys.argv[3], tree, entries, blobs)",
      "    print(json.dumps({'sha256': scope['sha'](raw), 'count': len(entries), 'tree': tree}))",
    ].join('\n')
    // Needs this repository's history to hold the M commit (a full clone does; a shallow one does not).
    const run = python(fx, ['-c', harness, GENERATOR, REPO, M_COMMIT], GENERATE_TIMEOUT_MS)
    expect(run.stderr).toBe('')
    expect(lastLine(run)).toEqual({ sha256: M_SOURCE_MAP_SHA256, count: M_SOURCE_MAP_FILE_COUNT, tree: M_TREE })
  }, GENERATE_TIMEOUT_MS + TEST_MARGIN_MS)
})

describe('shipped-bytes.py', () => {
  let fx: Fixture
  let base = ''
  let baseReceipt = ''
  let receipts = 0
  const PACKAGE = {
    name: 'fixture', version: '1.0.0', type: 'module', bin: { fixture: 'src/cli.ts' },
    files: ['src/*.ts', '!src/*.test.ts', 'README.md', 'docs/cli.md', 'skills/'],
  }
  const RELEASED_README = 'released readme\n'
  const SELECTED_CHANGELOG = '# Changelog\n\n## Unreleased (next patch)\n\n- fixture note\n'
  /** scripts/publish-prepare.sh step 1 over the selected main's CHANGELOG for 1.0.1 on 2026-01-01. */
  const RELEASED_CHANGELOG = '# Changelog\n\n## Unreleased\n\n---\n\n## 1.0.1 (2026-01-01)\n\n- fixture note\n'

  function packageJson(changes: Record<string, unknown> = {}): string {
    return `${JSON.stringify({ ...PACKAGE, ...changes }, null, 2)}\n`
  }

  /** The release metadata step: reviewed README, version bump and the publish step 1 CHANGELOG. */
  function release(repo: string, readme = RELEASED_README, changes: Record<string, unknown> = {}): void {
    writeFileSync(join(repo, 'README.md'), readme)
    writeFileSync(join(repo, 'CHANGELOG.md'), RELEASED_CHANGELOG)
    writeFileSync(join(repo, 'package.json'), packageJson({ version: '1.0.1', ...changes }))
  }

  const KIT_PATHS = ['tests/release-acceptance/generate-bindings.py', 'tests/release-acceptance/shipped-bytes.py',
    'docs/testing-guide.md', 'src/new.test.ts']

  /** The kit commit: unshipped tests plus the approved guide change. */
  function kit(repo: string): void {
    write(repo, 'tests/release-acceptance/generate-bindings.py', '# test\n')
    write(repo, 'tests/release-acceptance/shipped-bytes.py', readFileSync(GUARD, 'utf8'))
    write(repo, 'docs/testing-guide.md', 'guide v2\n')
    write(repo, 'src/new.test.ts', 'export {}\n')
  }

  function selectRun(commit: string): Run & { doc: any; out: string } {
    const ref = `refs/heads/selected-${++receipts}`
    git(fx, 'update-ref', ref, commit)
    const out = join(fx.root, `formation-${receipts}.json`)
    const run = python(fx, [GUARD, 'select-main', '--repo', fx.repo, '--ref', ref, '--out', out], GUARD_TIMEOUT_MS)
    return { ...run, doc: JSON.parse(run.stdout), out }
  }

  function select(commit: string): string {
    const run = selectRun(commit)
    expect(run.doc.state).toBe('RECEIPT_WRITTEN')
    expect(run.code).toBe(0)
    return run.out
  }

  function guard(receipt: string, candidate: string, readme: string, extra: string[] = []): Run & { doc: any } {
    const run = python(fx, [GUARD, '--repo', fx.repo, '--formation-receipt', receipt, '--candidate', candidate,
      '--expect-readme-sha256', sha256(readme), ...extra], GUARD_TIMEOUT_MS)
    return { ...run, doc: JSON.parse(run.stdout) }
  }

  function stop(candidate: string, reason: string, receipt = baseReceipt, readme = RELEASED_README, extra: string[] = []) {
    const run = guard(receipt, candidate, readme, extra)
    expect(run.doc).toEqual({ kind: 'SHIPPED_BYTE_GUARD_STATIC_NOT_PACK', state: 'STOP', reason })
    expect(run.code).toBe(3)
  }

  beforeAll(() => {
    fx = initRepo('shipped-bytes-')
    write(fx.repo, 'package.json', packageJson())
    for (const [path, raw] of Object.entries({
      'src/cli.ts': 'export {}\n', 'src/cli.test.ts': 'export {}\n', 'README.md': 'readme\n', 'CHANGELOG.md': SELECTED_CHANGELOG,
      'docs/cli.md': 'cli\n', 'docs/testing-guide.md': 'guide\n', 'tests/a.test.ts': 'export {}\n', 'skills/s/SKILL.md': 'skill\n',
    })) write(fx.repo, path, raw)
    base = commitAll(fx, 'selected pre-conversion main')
    baseReceipt = select(base)
  }, FIXTURE_TIMEOUT_MS)

  afterAll(() => {
    if (fx) rmSync(fx.root, { recursive: true, force: true })
  })

  test('select-main records the selected main identity once and never overwrites a receipt', () => {
    const doc = JSON.parse(readFileSync(baseReceipt, 'utf8'))
    expect(Object.keys(doc).sort()).toEqual(['kind', 'producer', 'recorded_utc', 'selected_main'])
    expect(doc.kind).toBe('R_FORMATION_RECEIPT_V1')
    expect(doc.producer).toEqual({ path: 'tests/release-acceptance/shipped-bytes.py', sha256: sha256(readFileSync(GUARD)) })
    expect(doc.selected_main.commit).toBe(base)
    expect(doc.selected_main.tree).toBe(git(fx, 'rev-parse', `${base}^{tree}`).trim())
    expect(doc.selected_main.ref).toBe('refs/heads/selected-1')
    const again = python(fx, [GUARD, 'select-main', '--repo', fx.repo, '--ref', 'refs/heads/selected-1', '--out', baseReceipt],
      GUARD_TIMEOUT_MS)
    expect(JSON.parse(again.stdout).reason).toBe('RECEIPT_OUT_EXISTS_OR_RELATIVE')
    expect(again.code).toBe(3)
  }, 2 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('two candidates from the selected main that differ only by unshipped tests and guide pass', () => {
    const withKit = variant(fx, base, 'kit', kit)
    const candidate = variant(fx, withKit, 'Release v1.0.1', repo => release(repo))
    const run = guard(baseReceipt, candidate, RELEASED_README, ['--expect-version', '1.0.1'])
    expect(run.code).toBe(0)
    expect(run.doc.state).toBe('PASS')
    expect(run.doc.version).toBe('1.0.1')
    expect(run.doc.selected_main.commit).toBe(base)
    expect(run.doc.candidate).toBe(candidate)
    expect(run.doc.release_changes).toEqual([
      { path: 'README.md', mode: '100644', changed: true },
      { path: 'CHANGELOG.md', mode: '100644', changed: true },
      { path: 'package.json', mode: '100644', changed: true },
    ])
    expect(run.doc.unshipped_changes).toEqual([
      { path: 'docs/testing-guide.md', status: 'M' },
      { path: 'src/new.test.ts', status: 'A' },
      { path: 'tests/release-acceptance/generate-bindings.py', status: 'A' },
      { path: 'tests/release-acceptance/shipped-bytes.py', status: 'A' },
    ])
    expect(run.doc.selection_producer).toEqual({ path: 'tests/release-acceptance/shipped-bytes.py', sha256: sha256(readFileSync(GUARD)) })
    expect(run.doc.candidate_a_map_sha256).not.toBe(run.doc.candidate_b_map_sha256)
    expect(run.doc.final_gate).toContain('npm pack')
  }, GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('a wrong base is STOP: one already holding the kit, one R does not descend from, or a changed receipt', () => {
    const withKit = variant(fx, base, 'kit', kit)
    const candidate = variant(fx, withKit, 'Release v1.0.1', repo => release(repo))
    // R^1 holds the kit, so a comparison against it would see no test path at all.
    const refused = selectRun(withKit)
    expect(refused.doc).toEqual({ kind: 'SHIPPED_BYTE_GUARD_STATIC_NOT_PACK', state: 'STOP',
      reason: 'BASE_CONTAINS_KIT:tests/release-acceptance/generate-bindings.py' })
    expect(refused.code).toBe(3)
    expect(existsSync(refused.out)).toBe(false)
    const swapped = join(fx.root, 'swapped-receipt.json')
    const doc = JSON.parse(readFileSync(baseReceipt, 'utf8'))
    writeFileSync(swapped, JSON.stringify({ ...doc, selected_main: { ...doc.selected_main, commit: withKit } }))
    stop(candidate, 'RECEIPT_BASE_CHANGED', swapped)
    const otherMain = variant(fx, base, 'unrelated main', repo => write(repo, 'docs/other.md', 'other\n'))
    stop(candidate, 'BASE_NOT_ANCESTOR', select(otherMain))
    const extra = join(fx.root, 'extra-key-receipt.json')
    writeFileSync(extra, JSON.stringify({ ...doc, note: 'x' }))
    stop(candidate, 'RECEIPT_MALFORMED', extra)
    // A receipt whose recorded selection producer is not the guard R commits.
    const otherProducer = join(fx.root, 'other-producer-receipt.json')
    writeFileSync(otherProducer, JSON.stringify({ ...doc, producer: { ...doc.producer, sha256: sha256('other guard') } }))
    stop(candidate, 'SELECTION_PRODUCER_NOT_COMMITTED', otherProducer)
  }, 6 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('candidates without a real test-path difference are STOP', () => {
    stop(variant(fx, base, 'release only', repo => release(repo)), 'NO_TEST_PATH_DIFFERENCE')
    stop(variant(fx, base, 'guide only', repo => { release(repo); write(repo, 'docs/testing-guide.md', 'guide v2\n') }),
      'NO_TEST_PATH_DIFFERENCE')
  }, 2 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('any change to a shipped path outside the release changes is STOP, hidden ones included', () => {
    const cases: [string, (repo: string) => void][] = [
      ['src/cli.ts', repo => appendFileSync(join(repo, 'src/cli.ts'), '// changed\n')],
      ['docs/cli.md', repo => appendFileSync(join(repo, 'docs/cli.md'), 'changed\n')],
      ['skills/s/SKILL.md', repo => appendFileSync(join(repo, 'skills/s/SKILL.md'), 'changed\n')],
      ['src/extra.ts', repo => write(repo, 'src/extra.ts', 'export {}\n')],
      ['LICENSE', repo => write(repo, 'LICENSE', 'MIT\n')],
      // Test-looking work that the files list ships anyway.
      ['skills/release-acceptance/check.md', repo => write(repo, 'skills/release-acceptance/check.md', 'kit\n')],
      ['src/test2-helper.ts', repo => write(repo, 'src/test2-helper.ts', 'export {}\n')],
    ]
    for (const [path, mutate] of cases) {
      stop(variant(fx, base, `ships ${path}`, repo => { kit(repo); release(repo); mutate(repo) }), `SHIPPED_CHANGE:${path}`)
    }
    // A shipped change that reached main after selection is not hidden by R descending from the selected main.
    const movedMain = variant(fx, base, 'main moved', repo => appendFileSync(join(repo, 'src/cli.ts'), '// later main\n'))
    stop(variant(fx, movedMain, 'Release v1.0.1', repo => { kit(repo); release(repo) }), 'SHIPPED_CHANGE:src/cli.ts')
  }, 8 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('package policy, ignore files and unmodelled keys are STOP', () => {
    stop(variant(fx, base, 'policy', repo => {
      kit(repo)
      release(repo, RELEASED_README, { files: [...PACKAGE.files, 'docs/extra.md'] })
    }), 'PACKAGE_POLICY_CHANGED')
    stop(variant(fx, base, 'main key', repo => { kit(repo); release(repo, RELEASED_README, { main: 'src/cli.ts' }) }),
      'UNMODELLED_PACKAGE_POLICY')
    stop(variant(fx, base, 'npmignore', repo => { kit(repo); release(repo); write(repo, '.npmignore', 'tests/\n') }),
      'IGNORE_POLICY_CHANGED:.npmignore')
    // The ignore file must not ignore itself or the kit, so the candidate actually commits all of them.
    const nested = variant(fx, base, 'nested gitignore', repo => { kit(repo); release(repo); write(repo, 'tests/.gitignore', '*.log\n') })
    expect(committedPaths(fx, nested)).toEqual(expect.arrayContaining(['tests/.gitignore', ...KIT_PATHS]))
    stop(nested, 'IGNORE_POLICY_CHANGED:tests/.gitignore')
  }, 4 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('a files grammar the model cannot decide is STOP', () => {
    const globbed = variant(fx, base, 'globbed main', repo => writeFileSync(join(repo, 'package.json'), packageJson({ files: ['src/**'] })))
    const candidate = variant(fx, globbed, 'globbed candidate', repo => {
      write(repo, 'tests/b.test.ts', 'export {}\n')
      release(repo, RELEASED_README, { files: ['src/**'] })
    })
    expect(committedPaths(fx, candidate)).toContain('tests/b.test.ts')
    stop(candidate, 'UNSUPPORTED_FILES_GRAMMAR', select(globbed))
  }, 2 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('unreviewed README bytes, a wrong version, an unreleased or hand-written CHANGELOG or a README mode change is STOP', () => {
    const candidate = variant(fx, base, 'release', repo => { kit(repo); release(repo) })
    stop(candidate, 'README_NOT_REVIEWED_BYTES', baseReceipt, 'some other readme\n')
    stop(candidate, 'VERSION_MISMATCH', baseReceipt, RELEASED_README, ['--expect-version', '2.0.0'])
    stop(variant(fx, base, 'no changelog heading', repo => {
      kit(repo)
      writeFileSync(join(repo, 'README.md'), RELEASED_README)
      writeFileSync(join(repo, 'package.json'), packageJson({ version: '1.0.1' }))
    }), 'CHANGELOG_NOT_RELEASED')
    // A dated heading over notes that are not the selected main's Unreleased entry is no publish step 1 output.
    stop(variant(fx, base, 'hand-written changelog', repo => {
      kit(repo)
      release(repo)
      writeFileSync(join(repo, 'CHANGELOG.md'), RELEASED_CHANGELOG.replace('- fixture note', '- rewritten note'))
    }), 'CHANGELOG_NOT_MECHANICAL')
    stop(variant(fx, base, 'readme mode', repo => { kit(repo); release(repo); chmodSync(join(repo, 'README.md'), 0o755) }),
      'RELEASE_PATH_MODE_OR_STATUS:README.md')
  }, 5 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('non-exact commits are STOP and incomplete or legacy argv is usage', () => {
    stop('HEAD', 'MALFORMED_COMMIT')
    stop(base.slice(0, 12), 'MALFORMED_COMMIT')
    for (const argv of [['--repo', fx.repo, '--formation-receipt', baseReceipt],
      ['--repo', fx.repo, '--base', base, '--candidate', base, '--expect-readme-sha256', sha256(RELEASED_README)],
      ['select-main', '--repo', fx.repo, '--ref', 'refs/heads/selected-1']]) {
      const run = python(fx, [GUARD, ...argv], GUARD_TIMEOUT_MS)
      expect(JSON.parse(run.stdout)).toEqual({ state: 'USAGE' })
      expect(run.code).toBe(2)
    }
  }, 5 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test("this repository's package.json is within the model and leaves the release-acceptance work unshipped", () => {
    const harness = [
      'import json, sys',
      "scope = {'__name__': 'package_model'}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), scope)",
      "package = json.load(open(sys.argv[2]))",
      "assert not set(scope['UNMODELLED_KEYS']) & set(package)",
      'print(json.dumps({p: scope[\'classify\'](package, p) for p in sys.argv[3:]}))',
    ].join('\n')
    const paths = {
      'src/cli.ts': 'shipped', 'README.md': 'shipped', 'package.json': 'shipped', 'skills/x/SKILL.md': 'shipped',
      'src/cli.test.ts': 'unshipped', 'docs/testing-guide.md': 'unshipped', 'tests/test2-acceptance.test.ts': 'unshipped',
      'tests/test2-generate-bindings.test.ts': 'unshipped', 'tests/test2-bootstrap.test.ts': 'unshipped',
      'tests/release-acceptance/generate-bindings.py': 'unshipped', 'tests/release-acceptance/seal.py': 'unshipped',
      'tests/release-acceptance/native-qualify.py': 'unshipped', 'tests/release-acceptance/bootstrap.py': 'unshipped',
      'tests/release-acceptance/commit-messages/kit.txt': 'unshipped',
      'tests/release-acceptance/shipped-bytes.py': 'unshipped', 'tests/release-acceptance/test2/README.md': 'unshipped',
    }
    const run = python(fx, ['-c', harness, GUARD, join(REPO, 'package.json'), ...Object.keys(paths)], GUARD_TIMEOUT_MS)
    expect(run.stderr).toBe('')
    expect(JSON.parse(run.stdout)).toEqual(paths)
  }, GUARD_TIMEOUT_MS + TEST_MARGIN_MS)
})
type Program = 'generator' | 'guard' | 'native-qualify'

/**
 * The one caller-environment read a program's own code may make: the PATH value, bound to `caller_path` at exactly
 * this site and followed at once by its named unset-PATH refusal, the two opening the named function, so nothing runs
 * there before an unset PATH is refused. The value's only other use is `use`: the generator's goes only into the env of
 * its archive children (Source preparationEnv, context.ts:172-191); native-qualify's is only the search path of its one
 * tool lookup (`lookup`, its only which() call). The guard makes none. This bounds each program's own code only: a
 * standard module may read the environment itself (tempfile picks the generator's scratch from TMPDIR), and the
 * consumer native-qualify loads resolves tools on the caller PATH itself.
 */
type PathSite = { site: string; refusal: string; within: string; use: string; lookup: string | null }
const PATH_SITES: Readonly<Record<Program, PathSite | null>> = {
  generator: {
    site: "    caller_path = os.environ.get('PATH')\n", refusal: "    need(caller_path is not None, 'RUN_ARCHIVE_PATH_UNSET')\n",
    within: 'preparation_env', use: "'PATH': caller_path}", lookup: null,
  },
  guard: null,
  'native-qualify': {
    site: "    caller_path = os.environ.get('PATH')\n", refusal: "    need(caller_path is not None, 'PATH_UNSET')\n",
    within: 'qualify', use: 'shutil.which(role, path=caller_path)', lookup: 'role, path=caller_path',
  },
}
/**
 * Every name each program's imports bind, as `local = imported object`: no network module, no alias or from-import
 * beyond these, and nothing a program does not already import.
 */
const PROGRAM_BINDINGS: Readonly<Record<Program, readonly string[]>> = {
  generator: ['datetime = datetime', 'hashlib = hashlib', 'json = json', 'os = os', 're = re', 'shutil = shutil', 'statmod = stat',
    'subprocess = subprocess', 'sys = sys', 'tempfile = tempfile'],
  guard: ['datetime = datetime', 'hashlib = hashlib', 'json = json', 'os = os', 're = re', 'shutil = shutil',
    'subprocess = subprocess', 'sys = sys', 'tempfile = tempfile'],
  'native-qualify': ['Path = pathlib.Path', 'hashlib = hashlib', 'os = os', 'shutil = shutil', 'stat = stat', 'ModuleType = types.ModuleType'],
}
// Modules whose bare name, passed or rebound, would carry environment, lookup or child access past the attribute rules.
const GUARDED_MODULES = ['os', 'shutil', 'subprocess', 'sys']
const FIXED_GIT_ENV_KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT', 'HOME', 'LC_ALL', 'PATH']
/** Every environment a program builds for a child, by the name it is built under, and its exact keys. */
const CHILD_ENV_KEYS: Readonly<Record<Program, Readonly<Record<string, readonly string[]>>>> = {
  generator: {
    'self.env': FIXED_GIT_ENV_KEYS,
    env: ['HOME', 'PATH', 'TMPDIR', 'npm_config_cache', 'npm_config_globalconfig', 'npm_config_userconfig'],
  },
  guard: { env: FIXED_GIT_ENV_KEYS },
  'native-qualify': {},
}
// Caller-environment access through os, os.path or pathlib: the mapping under any alias, and the helpers that read it.
const ENV_ACCESS = /\b(?:environb?|getenvb?|putenv|unsetenv|get_exec_path|expanduser|expandvars)\b|\.home\(\)/g
const DYNAMIC_IMPORT = /\b(?:__import__|importlib)\b/g
const SECRET_NAME = new RegExp(
  `\\b\\w*(?:${['SLACK', 'ANTHROPIC', 'CLAUDE', 'TOKEN', 'SECRET', 'PASSWORD', 'API_KEY', 'CREDENTIAL'].join('|')})\\w*\\b`, 'g')
const SUBPROCESS_NAMES = ['DEVNULL', 'PIPE', 'Popen', 'SubprocessError', 'TimeoutExpired', 'run']
/**
 * The only exec calls each program's own code makes, as `enclosing top-level def or class: audited line` (strings
 * emptied). Each compiles a committed blob, a closure file or a generated kit part, never text the program assembles.
 * No program calls eval.
 */
const EXEC_SITES: Readonly<Record<Program, readonly string[]>> = {
  generator: [
    "load_builder: exec(compile(raw, path, ''), scope)",
    "observation_values: exec(compile(open(program, '').read(), program, ''), scope)",
    "load_bootstrap: exec(compile(raw, path, ''), scope)",
    "blob_scope: exec(compile(raw, rel, ''), scope)",
    "proof_inputs: exec(compile(kit_files[''].split(b'', 1)[0], '', ''), {}, head)",
    "proof_inputs: exec(compile(head[''], '', ''), capsule)",
  ],
  guard: [],
  'native-qualify': ["consumer: exec(compile(wrapper_raw, wrapper_path, ''), guard.__dict__)"],
}

/** Python source without docstrings (from a line opening with `"""` to the next `"""`), so prose is not audited as code. */
function pythonCode(source: string): string {
  return source.replace(/^[ \t]*"""[\s\S]*?"""/gm, '')
}

/**
 * `code` with comments dropped and every one-line string literal emptied, so names in text are not audited as code.
 * An f-string's replacement fields are code, so each stays, itself tokenized, after its emptied literal.
 */
function pythonTokens(code: string): string {
  return code.replace(/#[^\n]*|(?:(?<!\w)([rRbBuUfF]{1,2}))?('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")/g,
    (_match, prefix: string | undefined, literal: string | undefined) => {
      if (literal === undefined) return ''
      const fields = /f/i.test(prefix ?? '') ? fStringFields(literal.slice(1, -1)) : []
      return `${prefix ?? ''}''${fields.map(field => ` ${pythonTokens(field)}`).join('')}`
    })
}

/** The replacement-field texts of an f-string body, outermost braces only; `{{` and `}}` are literal braces. */
function fStringFields(body: string): string[] {
  const fields: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (depth === 0 && (c === '{' || c === '}') && body[i + 1] === c) i++
    else if (c === '{' && depth++ === 0) start = i + 1
    else if (c === '}' && depth > 0 && --depth === 0) fields.push(body.slice(start, i))
  }
  if (depth > 0) fields.push(body.slice(start))
  return fields
}

/**
 * `code` with each parenthesized from-import list joined onto its statement's line, comments inside it dropped, so an
 * import split across lines is audited whole.
 */
function joinedImports(code: string): string {
  return code.replace(/^([ \t]*from [\w.]+ import[ \t]*)\(((?:[^)#]|#[^\n]*(?=\n))*)\)/gm,
    (_match, head: string, names: string) => head + names.replace(/#[^\n]*/g, '').replace(/\s+/g, ' ').trim())
}

/** Every name an import statement in `code` binds: its line, local name, imported object and top-level module. */
function importBindings(code: string): { line: string; local: string; target: string; module: string }[] {
  return [...code.matchAll(/^[ \t]*(?:from ([\w.]+) import ([^\n#]+)|import ([^\n#]+))/gm)].flatMap(m => {
    const from = m[1]
    return (m[2] ?? m[3] ?? '').replace(/[()]/g, '').split(',').flatMap(spec => {
      const [name = '', alias] = spec.trim().split(/\s+as\s+/)
      if (name === '') return []
      const target = from ? `${from}.${name}` : alias ? name : name.split('.')[0]!
      return [{ line: lineAt(code, m.index ?? 0), local: alias ?? target.split('.').pop()!, target, module: (from ?? name).split('.')[0]! }]
    })
  })
}

function lineAt(source: string, index: number): string {
  const end = source.indexOf('\n', index)
  return source.slice(source.lastIndexOf('\n', index) + 1, end < 0 ? source.length : end).trim()
}

/** Each call matched by `callee` (a global pattern ending at the opening parenthesis): its span and argument text. */
function pyCalls(code: string, callee: RegExp): { start: number; end: number; args: string }[] {
  return [...code.matchAll(callee)].map(m => {
    const open = (m.index ?? 0) + m[0].length
    let depth = 1
    let i = open
    for (; i < code.length && depth > 0; i++) {
      if (code[i] === '(') depth++
      else if (code[i] === ')') depth--
    }
    return { start: m.index ?? 0, end: i, args: code.slice(open, i - 1) }
  })
}

function withoutCalls(code: string, callee: RegExp): string {
  let rest = code
  for (const call of pyCalls(code, callee).reverse()) rest = rest.slice(0, call.start) + rest.slice(call.end)
  return rest
}

/** One top-level function, from its def line to the next line that starts in column 0. */
function topLevelFunction(code: string, name: string): string {
  const start = code.indexOf(`\ndef ${name}(`)
  if (start < 0) return ''
  const body = code.slice(start + 1)
  const end = body.search(/\n(?=\S)/)
  return end < 0 ? body : body.slice(0, end + 1)
}

function canonicalEnvKeys(envs: Readonly<Record<string, readonly string[]>>): string {
  return JSON.stringify(Object.keys(envs).sort().map(name => [name, [...(envs[name] ?? [])].sort()]))
}

/** Every exec or eval in one program's audited `tokens` that is not one of its EXEC_SITES, and every site missing. */
function execViolations(program: Program, tokens: string): string[] {
  const violations: string[] = []
  const unmatched = [...EXEC_SITES[program]]
  for (const m of tokens.matchAll(/(?<![\w.])(?:exec|eval)\b/g)) {
    const at = m.index ?? 0
    const owner = [...tokens.slice(0, at).matchAll(/^(?:def|class) (\w+)/gm)].pop()?.[1] ?? '<module>'
    const site = `${owner}: ${lineAt(tokens, at)}`
    const i = unmatched.indexOf(site)
    if (i < 0) violations.push(`exec or eval outside the committed-blob sites: ${site}`)
    else unmatched.splice(i, 1)
  }
  for (const site of unmatched) violations.push(`committed-blob exec site missing: ${site}`)
  return violations
}

/**
 * Every way one program's source breaks the caller-environment contract; [] when it keeps it. The PATH site must be
 * the program's only caller-environment access, opening its named function together with its named unset-PATH refusal,
 * and its value used only there and at the one named use; the generator's PATH env may only be built in
 * archived_tree_digest and passed to archive_command, whose only use of it is as the child env; every child gets an
 * env the program builds from literal keys (no inherited environment), with shell=False; no credential, Slack,
 * Anthropic or Claude name appears in code; and no module outside the program's import set is loaded. The rules are
 * binding-aware: every import binding must be one the program declares (no alias, from-import, parenthesized
 * from-import list or dynamic import that could rename os.environ, getenv, which or a child launcher), a guarded module
 * is only ever used by attribute, the lookup and launch functions only by call, no dynamic-attribute builtin (getattr,
 * vars, globals and the like) is named in code or in an f-string replacement field, and exec appears only at the
 * program's committed-blob sites (EXEC_SITES), with no eval. These are line and token rules over these three programs'
 * own forms, held by planted mutations and harmless controls; they are not a general proof about arbitrary Python.
 */
function envContractViolations(program: Program, source: string): string[] {
  const violations: string[] = []
  const code = joinedImports(pythonCode(source))
  const contract = PATH_SITES[program]
  let rest = code
  if (contract) {
    const sites = code.split(contract.site).length - 1
    if (sites !== 1) violations.push(`PATH site count ${sites}, want 1`)
    const within = topLevelFunction(code, contract.within)
    if (sites > 0 && !within.includes(contract.site)) violations.push(`PATH site outside ${contract.within}`)
    const opening = within.indexOf(contract.site + contract.refusal)
    if (opening < 0) violations.push(`PATH site without its named refusal ${/'(\w+)'/.exec(contract.refusal)?.[1] ?? ''}`)
    else if (within.slice(within.indexOf('\n') + 1, opening).trim() !== '') violations.push(`PATH site and refusal do not open ${contract.within}`)
    const uses = [...code.matchAll(/\bcaller_path\b/g)].length
    if (uses !== 3) violations.push(`PATH value use count ${uses}, want 3`)
    if (!within.includes(contract.use)) violations.push(`PATH value use missing in ${contract.within}: ${contract.use}`)
    rest = code.split(contract.site).join('')
  }
  for (const m of rest.matchAll(ENV_ACCESS)) violations.push(`caller environment access outside the PATH site: ${lineAt(rest, m.index ?? 0)}`)
  for (const m of code.matchAll(DYNAMIC_IMPORT)) violations.push(`dynamic import: ${lineAt(code, m.index ?? 0)}`)
  for (const call of pyCalls(rest, /\bwhich\(/g)) {
    if (contract?.lookup) {
      if (call.args !== contract.lookup) violations.push(`tool lookup other than on the caller PATH: which(${call.args})`)
    } else if (!/,\s*path='[^'\n]*'\s*$/.test(call.args)) {
      violations.push(`tool lookup outside the PATH site without a literal path=: which(${call.args})`)
    }
  }
  if (contract?.lookup) {
    const lookups = pyCalls(code, /\bwhich\(/g).filter(call => call.args === contract.lookup).length
    if (lookups !== 1) violations.push(`caller-PATH tool lookup count ${lookups}, want 1`)
  }
  const declared = PROGRAM_BINDINGS[program]
  const modules = new Set(declared.map(binding => binding.split(' = ')[1]!.split('.')[0]!))
  const bindings = importBindings(code)
  for (const b of bindings) {
    if (!modules.has(b.module)) violations.push(`import outside the contract: ${b.module}`)
    else if (!declared.includes(`${b.local} = ${b.target}`)) violations.push(`import binding outside the contract: ${b.local} = ${b.target}`)
  }
  const tokens = pythonTokens(code).replace(/^[ \t]*(?:from [\w.]+ )?import [^\n]*$/gm, '')
  for (const local of new Set(bindings.filter(b => GUARDED_MODULES.includes(b.target)).map(b => b.local))) {
    for (const m of tokens.matchAll(new RegExp(`(?<![\\w.])${local}\\b(?!\\s*\\.)`, 'g'))) {
      violations.push(`module ${local} used other than by attribute: ${lineAt(tokens, m.index ?? 0)}`)
    }
  }
  for (const m of tokens.matchAll(/\bwhich\b(?!\()/g)) violations.push(`tool lookup bound other than as a call: ${lineAt(tokens, m.index ?? 0)}`)
  for (const m of tokens.matchAll(/\bsubprocess\.(?:run|Popen)\b(?!\()/g)) {
    violations.push(`child launcher bound other than as a call: ${lineAt(tokens, m.index ?? 0)}`)
  }
  for (const m of tokens.matchAll(/\b(?:getattr|setattr|delattr|vars|globals|locals|__getattribute__|__builtins__)\b|\bsys\.modules\b/g)) {
    violations.push(`dynamic attribute access: ${lineAt(tokens, m.index ?? 0)}`)
  }
  violations.push(...execViolations(program, tokens))

  for (const m of code.matchAll(/\bsubprocess\.(\w+)/g)) {
    if (!SUBPROCESS_NAMES.includes(m[1] ?? '')) violations.push(`subprocess use outside the contract: ${m[0]}`)
  }
  for (const m of code.matchAll(/\bos\.(?:system|popen|exec\w*|spawn\w*|posix_spawn\w*|fork\w*)\b/g)) {
    violations.push(`child started outside subprocess: ${m[0]}`)
  }
  for (const call of pyCalls(code, /\bsubprocess\.(?:run|Popen)\(/g)) {
    const head = call.args.split('\n')[0]?.trim() ?? ''
    if (!/\benv=(?:self\.)?env\b/.test(call.args)) {
      violations.push(`child env not one of the audited built envs (a missing env= inherits the caller environment): ${head}`)
    }
    if (!/\bshell=False\b/.test(call.args)) violations.push(`child without shell=False: ${head}`)
  }
  if (/\bshell\s*=\s*True\b/.test(code)) violations.push('shell=True')

  const built: Record<string, string[]> = {}
  const add = (name: string, key: string): void => { (built[name] ??= []).push(key) }
  for (const m of code.matchAll(/^[ \t]*((?:self\.)?env) = \{([^}]*)\}/gm)) {
    for (const key of (m[2] ?? '').matchAll(/'([^']+)':/g)) add(m[1] ?? '', key[1] ?? '')
  }
  for (const m of code.matchAll(/\b((?:self\.)?env)\[\s*'([^']+)'\s*\]\s*=(?!=)/g)) add(m[1] ?? '', m[2] ?? '')
  for (const m of code.matchAll(/^[ \t]*(?:self\.)?env\s+=(?!=)[ \t]*(?![ \t{])/gm)) {
    const line = lineAt(code, m.index ?? 0)
    if (!(program === 'generator' && line === 'env = preparation_env(home)')) violations.push(`child env built other than from literal keys: ${line}`)
  }
  for (const m of code.matchAll(/\b(?:self\.)?env\s*(?:\.(?:update|setdefault)\(|\|=)/g)) {
    violations.push(`child env built other than from literal keys: ${lineAt(code, m.index ?? 0)}`)
  }
  if (canonicalEnvKeys(built) !== canonicalEnvKeys(CHILD_ENV_KEYS[program])) {
    violations.push(`child env keys ${canonicalEnvKeys(built)}, want ${canonicalEnvKeys(CHILD_ENV_KEYS[program])}`)
  }
  for (const m of code.matchAll(SECRET_NAME)) violations.push(`credential, Slack, Anthropic or Claude name in code: ${m[0]}`)

  if (program === 'generator') {
    const uses = [...code.matchAll(/\bpreparation_env\(/g)].map(m => lineAt(code, m.index ?? 0))
    if (JSON.stringify(uses) !== JSON.stringify(['def preparation_env(home):', 'env = preparation_env(home)'])
      || !topLevelFunction(code, 'archived_tree_digest').includes('        env = preparation_env(home)\n')) {
      violations.push(`PATH env built outside archived_tree_digest: ${uses.join(' | ')}`)
    }
    const digest = withoutCalls(topLevelFunction(code, 'archived_tree_digest'), /\barchive_command\(/g)
    if (/\benv\b/.test(digest.replace('env = preparation_env(home)', ''))) {
      violations.push('PATH env used other than as an archive child env in archived_tree_digest')
    }
    const command = topLevelFunction(code, 'archive_command')
    if (/\benv\b/.test(command.replace('def archive_command(label, argv, cwd, env, stdin=None):', '').replace('env=env', ''))) {
      violations.push('archive_command env used other than as its child env')
    }
  }
  return violations
}

/** One child a recorded run started: its argv[0] and the exact env it was given (null when it inherited the caller's). */
type ChildRecord = { argv0: string; env: Record<string, string> | null }

/**
 * Every way one recorded generator run breaks the TMPDIR boundary; [] when it keeps it. `callerTmp` is the TMPDIR
 * the generator was started with and `owned` every directory the generator itself made through tempfile. Each child
 * env has exactly one of the generator's audited key sets (CHILD_ENV_KEYS); no env value or PATH entry is the caller
 * TMPDIR itself, and one under it lies at or under a generator-owned directory; no exported output names it.
 */
function tmpdirViolations(callerTmp: string, owned: readonly string[], children: readonly ChildRecord[],
  outputs: Readonly<Record<string, string>>): string[] {
  const violations: string[] = []
  const approved = Object.values(CHILD_ENV_KEYS.generator).map(keys => JSON.stringify([...keys].sort()))
  for (const [i, child] of children.entries()) {
    if (child.env === null) {
      violations.push(`child ${i} (${child.argv0}) inherits the caller environment`)
      continue
    }
    const keys = JSON.stringify(Object.keys(child.env).sort())
    if (!approved.includes(keys)) violations.push(`child ${i} (${child.argv0}) env keys ${keys}`)
    for (const [key, value] of Object.entries(child.env)) {
      for (const part of value.split(':')) {
        if (part === callerTmp) violations.push(`child ${i} (${child.argv0}) ${key} is the caller TMPDIR`)
        else if (isUnder(part, callerTmp) && !owned.some(dir => isUnder(part, dir))) {
          violations.push(`child ${i} (${child.argv0}) ${key} under the caller TMPDIR outside a generator-owned directory: ${part}`)
        }
      }
    }
  }
  for (const [name, text] of Object.entries(outputs)) if (text.includes(callerTmp)) violations.push(`output ${name} names the caller TMPDIR`)
  return violations
}

const GEN_SITE = PATH_SITES.generator?.site ?? ''
const GEN_REFUSAL = PATH_SITES.generator?.refusal ?? ''
const GEN_OPEN = GEN_SITE + GEN_REFUSAL
const NQ_SITE = PATH_SITES['native-qualify']?.site ?? ''
const NQ_OPEN = NQ_SITE + (PATH_SITES['native-qualify']?.refusal ?? '')
const NQ_LOOKUP = '            found = shutil.which(role, path=caller_path)\n'
const NQ_CONSUMER = '    guard = consumer(wrapper_path, wrapper_raw)\n'
const NQ_EXEC = "    exec(compile(wrapper_raw, wrapper_path, 'exec'), guard.__dict__)\n"
const GEN_ENV_BUILT = '        env = preparation_env(home)\n'
const GIT_ENV = "self.env = {'PATH': '/usr/bin:/bin', "
const GUARD_ENV = "    env = {'PATH': '/usr/bin:/bin', "
const SLACK_NAME = ['SLACK', 'BOT', 'TOKEN'].join('_')
const ANTHROPIC_NAME = ['ANTHROPIC', 'API', 'KEY'].join('_')
const CLAUDE_NAME = ['CLAUDE', 'CONFIG', 'DIR'].join('_')
const OUTSIDE_SITE = 'caller environment access outside the PATH site: '
const NOT_BUILT_ENV = 'child env not one of the audited built envs'

/** One planted mutation of one program's source: each [anchor, replacement] edit in turn, then the violations it must yield. */
type Mutation = { program: Program; edits: [string, string][]; expected: string[] }
const MUTATIONS: [string, Mutation][] = [
  // (1) a read of any other key
  ['PATH-NEG-01a generator reads another key', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    env['HOME'] = os.environ['HOME']\n`]], expected: [`${OUTSIDE_SITE}env['HOME'] = os.environ['HOME']`] }],
  ['PATH-NEG-01b native-qualify reads another key', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    user = os.environ.get('USER')\n`]], expected: [`${OUTSIDE_SITE}user = os.environ.get('USER')`] }],
  ['PATH-NEG-01c the guard reads a key', { program: 'guard',
    edits: [[GUARD_ENV, `    home = os.environ['HOME']\n${GUARD_ENV}`]], expected: [`${OUTSIDE_SITE}home = os.environ['HOME']`] }],
  // (2) os.environ iteration, copy, dict(os.environ) or os.getenv beyond the PATH site
  ['PATH-NEG-02a generator iterates os.environ', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    for key in os.environ:\n        pass\n`]], expected: [`${OUTSIDE_SITE}for key in os.environ:`] }],
  ['PATH-NEG-02b generator builds dict(os.environ)', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    env = dict(os.environ)\n`]],
    expected: [`${OUTSIDE_SITE}env = dict(os.environ)`, 'child env built other than from literal keys: env = dict(os.environ)'] }],
  ['PATH-NEG-02c generator copies os.environ', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    env.update(os.environ.copy())\n`]],
    expected: [`${OUTSIDE_SITE}env.update(os.environ.copy())`, 'child env built other than from literal keys: env.update(os.environ.copy())'] }],
  ['PATH-NEG-02d native-qualify calls os.getenv', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    shell_name = os.getenv('SHELL')\n`]], expected: [`${OUTSIDE_SITE}shell_name = os.getenv('SHELL')`] }],
  ['PATH-NEG-02e the guard copies os.environ.items()', { program: 'guard',
    edits: [[GUARD_ENV, `    inherited = dict(os.environ.items())\n${GUARD_ENV}`]], expected: [`${OUTSIDE_SITE}inherited = dict(os.environ.items())`] }],
  // (3) a second PATH site, or the PATH read moved or reaching anything but the archive children
  ['PATH-NEG-03a generator repeats the PATH site', { program: 'generator',
    edits: [[GEN_SITE, GEN_SITE + GEN_SITE]], expected: ['PATH site count 2, want 1'] }],
  ['PATH-NEG-03b generator reads PATH for its Git env', { program: 'generator',
    edits: [[GIT_ENV, "self.env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), "]],
    expected: [`${OUTSIDE_SITE}self.env = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'HOME': home,`] }],
  ['PATH-NEG-03c generator moves the PATH site out of preparation_env', { program: 'generator',
    edits: [[GEN_OPEN, ''], ['def archive_command(label, argv, cwd, env, stdin=None):\n', `def archive_command(label, argv, cwd, env, stdin=None):\n${GEN_OPEN}`]],
    expected: ['PATH site outside preparation_env'] }],
  ['PATH-NEG-03d generator gives the PATH env to a Git object read', { program: 'generator',
    edits: [['input=stdin, capture_output=True, env=self.env,', 'input=stdin, capture_output=True, env=preparation_env(home),']],
    expected: ['PATH env built outside archived_tree_digest', NOT_BUILT_ENV] }],
  ['PATH-NEG-03e generator uses the PATH env beyond the archive children', { program: 'generator',
    edits: [[GEN_ENV_BUILT, `${GEN_ENV_BUILT}        os.makedirs(env['PATH'])\n`]],
    expected: ['PATH env used other than as an archive child env in archived_tree_digest'] }],
  ['PATH-NEG-03f native-qualify looks tools up on the implicit PATH', { program: 'native-qualify',
    edits: [[NQ_LOOKUP, '            found = shutil.which(role)\n']],
    expected: ['tool lookup other than on the caller PATH: which(role)', 'caller-PATH tool lookup count 0, want 1'] }],
  ['PATH-NEG-03g native-qualify adds a second PATH site', { program: 'native-qualify',
    edits: [[NQ_LOOKUP, `${NQ_LOOKUP}            again = shutil.which('tar', path=os.environ.get('PATH'))\n`]],
    expected: [`${OUTSIDE_SITE}again = shutil.which('tar', path=os.environ.get('PATH'))`,
      "tool lookup other than on the caller PATH: which('tar', path=os.environ.get('PATH'))"] }],
  // (4) a credential, configuration, Slack, Anthropic or Claude variable reaching a child env
  ['PATH-NEG-04a a Slack variable in the archive env', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    env['${SLACK_NAME}'] = home\n`]],
    expected: [`credential, Slack, Anthropic or Claude name in code: ${SLACK_NAME}`, 'child env keys'] }],
  ['PATH-NEG-04b an Anthropic variable in the Git env', { program: 'generator',
    edits: [[GIT_ENV, `self.env = {'${ANTHROPIC_NAME}': home, 'PATH': '/usr/bin:/bin', `]],
    expected: [`credential, Slack, Anthropic or Claude name in code: ${ANTHROPIC_NAME}`, 'child env keys'] }],
  ['PATH-NEG-04c a Claude variable in the guard Git env', { program: 'guard',
    edits: [[GUARD_ENV, `    env = {'${CLAUDE_NAME}': home, 'PATH': '/usr/bin:/bin', `]],
    expected: [`credential, Slack, Anthropic or Claude name in code: ${CLAUDE_NAME}`, 'child env keys'] }],
  ['PATH-NEG-04d a configuration variable in the archive env', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    env['XDG_CONFIG_HOME'] = home\n`]], expected: ['child env keys'] }],
  ['PATH-NEG-04e an archive child inherits the caller environment', { program: 'generator',
    edits: [['with subprocess.Popen(argv, cwd=cwd, env=env, ', 'with subprocess.Popen(argv, cwd=cwd, ']], expected: [NOT_BUILT_ENV] }],
  ['PATH-NEG-04f a guard Git child inherits the caller environment', { program: 'guard',
    edits: [['capture_output=True, env=env,\n', 'capture_output=True,\n']], expected: [NOT_BUILT_ENV] }],
  // (5) shell=True
  ['PATH-NEG-05a generator archive child with shell=True', { program: 'generator',
    edits: [['stderr=subprocess.DEVNULL, shell=False) as child:', 'stderr=subprocess.DEVNULL, shell=True) as child:']],
    expected: ['shell=True', 'child without shell=False'] }],
  ['PATH-NEG-05b guard Git child with shell=True', { program: 'guard',
    edits: [['timeout=GIT_TIMEOUT_S, shell=False)', 'timeout=GIT_TIMEOUT_S, shell=True)']], expected: ['shell=True', 'child without shell=False'] }],
  ['PATH-NEG-05c native-qualify runs a shell command', { program: 'native-qualify',
    edits: [[NQ_LOOKUP, `${NQ_LOOKUP}            os.system(found)\n`]], expected: ['child started outside subprocess: os.system'] }],
  // (6) network modules
  ['PATH-NEG-06a generator imports socket', { program: 'generator',
    edits: [['import subprocess\n', 'import socket\nimport subprocess\n']], expected: ['import outside the contract: socket'] }],
  ['PATH-NEG-06b generator imports requests', { program: 'generator',
    edits: [['import json\n', 'import json\nimport requests\n']], expected: ['import outside the contract: requests'] }],
  ['PATH-NEG-06c generator imports a module dynamically', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    client = __import__('http.client')\n`]], expected: ["dynamic import: client = __import__('http.client')"] }],
  ['PATH-NEG-06d the guard imports urllib.request', { program: 'guard',
    edits: [['import subprocess\n', 'import subprocess\nimport urllib.request\n']], expected: ['import outside the contract: urllib'] }],
  ['PATH-NEG-06e native-qualify imports http.client', { program: 'native-qualify',
    edits: [['from types import ModuleType\n', 'from types import ModuleType\nfrom http import client\n']],
    expected: ['import outside the contract: http'] }],
  ['PATH-NEG-06f native-qualify imports ssl in a list', { program: 'native-qualify',
    edits: [['import os\n', 'import os, ssl\n']], expected: ['import outside the contract: ssl'] }],
  // (7) the named unset-PATH refusal, opening the function, and no fallback or fixed search path
  ['PATH-NEG-07a generator drops its unset-PATH refusal', { program: 'generator',
    edits: [[GEN_OPEN, GEN_SITE]], expected: ['PATH site without its named refusal RUN_ARCHIVE_PATH_UNSET', 'PATH value use count 2, want 3'] }],
  ['PATH-NEG-07b native-qualify drops its unset-PATH refusal', { program: 'native-qualify',
    edits: [[NQ_OPEN, NQ_SITE]], expected: ['PATH site without its named refusal PATH_UNSET', 'PATH value use count 2, want 3'] }],
  ['PATH-NEG-07c native-qualify loads the consumer before refusing an unset PATH', { program: 'native-qualify',
    edits: [[NQ_CONSUMER, ''], [NQ_OPEN, `${NQ_CONSUMER}${NQ_OPEN}`]], expected: ['PATH site and refusal do not open qualify'] }],
  ['PATH-NEG-07d native-qualify falls back to a default search path', { program: 'native-qualify',
    edits: [[NQ_SITE, "    caller_path = os.environ.get('PATH', os.defpath)\n"]],
    expected: ['PATH site count 0, want 1', `${OUTSIDE_SITE}caller_path = os.environ.get('PATH', os.defpath)`] }],
  ['PATH-NEG-07e native-qualify looks tools up on a fixed PATH', { program: 'native-qualify',
    edits: [[NQ_LOOKUP, "            found = shutil.which(role, path='/usr/bin:/bin')\n"]],
    expected: ["tool lookup other than on the caller PATH: which(role, path='/usr/bin:/bin')", 'PATH value use count 2, want 3'] }],
  ['PATH-NEG-07f generator falls back to a fixed PATH', { program: 'generator',
    edits: [[GEN_SITE, "    caller_path = os.environ.get('PATH') or '/usr/bin:/bin'\n"]],
    expected: ['PATH site count 0, want 1', `${OUTSIDE_SITE}caller_path = os.environ.get('PATH') or '/usr/bin:/bin'`] }],
  ['PATH-NEG-07g generator gives its archive children a fixed PATH', { program: 'generator',
    edits: [["'PATH': caller_path}", "'PATH': '/usr/bin:/bin'}"]],
    expected: ['PATH value use count 2, want 3', "PATH value use missing in preparation_env: 'PATH': caller_path}"] }],
  // (8) binding-aware: aliases, from-imports, dynamic imports and attributes, and local re-exports
  ['PATH-NEG-08a native-qualify looks tools up through from shutil import which as find', { program: 'native-qualify',
    edits: [['import shutil\n', 'import shutil\nfrom shutil import which as find\n'], [NQ_LOOKUP, '            found = find(role)\n']],
    expected: ['import binding outside the contract: find = shutil.which', 'caller-PATH tool lookup count 0, want 1'] }],
  ['PATH-NEG-08b generator reads the environment through import os as host', { program: 'generator',
    edits: [['import os\n', 'import os\nimport os as host\n'], [GEN_OPEN, `${GEN_OPEN}    home_value = host.environ['HOME']\n`]],
    expected: ['import binding outside the contract: host = os', `${OUTSIDE_SITE}home_value = host.environ['HOME']`] }],
  ['PATH-NEG-08c the guard starts a child through import subprocess as sp', { program: 'guard',
    edits: [['import subprocess\n', 'import subprocess as sp\n'], [GUARD_ENV, `    sp.run(['true'])\n${GUARD_ENV}`]],
    expected: ['import binding outside the contract: sp = subprocess'] }],
  ['PATH-NEG-08d native-qualify reads from os import environ', { program: 'native-qualify',
    edits: [['import os\n', 'import os\nfrom os import environ\n'], [NQ_OPEN, `${NQ_OPEN}    user = environ['USER']\n`]],
    expected: ['import binding outside the contract: environ = os.environ', `${OUTSIDE_SITE}user = environ['USER']`] }],
  ['PATH-NEG-08e generator reads from os import getenv under another name', { program: 'generator',
    edits: [['import os\n', 'import os\nfrom os import getenv as read_var\n'], [GEN_OPEN, `${GEN_OPEN}    user = read_var('USER')\n`]],
    expected: ['import binding outside the contract: read_var = os.getenv'] }],
  ['PATH-NEG-08f native-qualify reaches os.environ through getattr', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    read = getattr(os, 'env' + 'iron')\n`]],
    expected: ["dynamic attribute access: read = getattr(os, '' + '')", "module os used other than by attribute: read = getattr(os, '' + '')"] }],
  ['PATH-NEG-08g generator re-exports os.environ locally', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    caller = os.environ\n`]], expected: [`${OUTSIDE_SITE}caller = os.environ`] }],
  ['PATH-NEG-08h native-qualify rebinds the os module', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    host = os\n`]], expected: ['module os used other than by attribute: host = os'] }],
  ['PATH-NEG-08i native-qualify rebinds shutil.which', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    find = shutil.which\n`], [NQ_LOOKUP, '            found = find(role)\n']],
    expected: ['tool lookup bound other than as a call: find = shutil.which', 'caller-PATH tool lookup count 0, want 1'] }],
  ['PATH-NEG-08j generator rebinds subprocess.Popen', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    launch = subprocess.Popen\n`]], expected: ['child launcher bound other than as a call: launch = subprocess.Popen'] }],
  ['PATH-NEG-08k native-qualify imports os through importlib', { program: 'native-qualify',
    edits: [['import os\n', 'import os\nimport importlib\n'], [NQ_OPEN, `${NQ_OPEN}    host = importlib.import_module('os')\n`]],
    expected: ['import outside the contract: importlib', "dynamic import: host = importlib.import_module('os')"] }],
  // (9) split imports, f-string replacement fields, and exec or eval beyond the committed-blob sites
  ['PATH-NEG-09a generator binds a launcher through a parenthesized multiline from-import', { program: 'generator',
    edits: [['import subprocess\n', 'import subprocess\nfrom subprocess import (\n    Popen as P,\n)\n'], [GEN_OPEN, `${GEN_OPEN}    P(['true'])\n`]],
    expected: ['import binding outside the contract: P = subprocess.Popen'] }],
  ['PATH-NEG-09b native-qualify renames which in a multiline from-import with comments', { program: 'native-qualify',
    edits: [['import shutil\n', 'import shutil\nfrom shutil import (  # lookup (renamed)\n    which as find,  # see below\n)\n'],
      [NQ_LOOKUP, '            found = find(role)\n']],
    expected: ['import binding outside the contract: find = shutil.which', 'caller-PATH tool lookup count 0, want 1'] }],
  ['PATH-NEG-09c native-qualify reaches os.environ through getattr in an f-string field', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    read = f"{getattr(os, 'env' + 'iron')}"\n`]],
    expected: ["dynamic attribute access: read = f'' getattr(os, '' + '')",
      "module os used other than by attribute: read = f'' getattr(os, '' + '')"] }],
  ['PATH-NEG-09d generator runs computed text through exec', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    exec('import ' + 'socket')\n`]],
    expected: ["exec or eval outside the committed-blob sites: preparation_env: exec('' + '')"] }],
  ['PATH-NEG-09e native-qualify evaluates computed text', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    value = eval('o' + 's')\n`]],
    expected: ["exec or eval outside the committed-blob sites: qualify: value = eval('' + '')"] }],
  ['PATH-NEG-09f native-qualify execs altered text at its committed-blob site', { program: 'native-qualify',
    edits: [[NQ_EXEC, "    exec(compile(wrapper_raw.replace(b'NATIVE_PIN', b'AUTH_PIN'), wrapper_path, 'exec'), guard.__dict__)\n"]],
    expected: ["exec or eval outside the committed-blob sites: consumer: exec(compile(wrapper_raw.replace(b'', b''), wrapper_path, ''), guard.__dict__)",
      "committed-blob exec site missing: consumer: exec(compile(wrapper_raw, wrapper_path, ''), guard.__dict__)"] }],
]

/** One harmless edit of one program's source, each [anchor, replacement] in turn, that must leave no violation. */
const HARMLESS: [string, Omit<Mutation, 'expected'>][] = [
  ['PATH-CTRL-01a native-qualify splits a declared from-import over lines with a comment', { program: 'native-qualify',
    edits: [['from types import ModuleType\n', 'from types import (\n    ModuleType,  # the consumer module (a type)\n)\n']] }],
  ['PATH-CTRL-01b generator formats an f-string whose text names eval, exec and getattr', { program: 'generator',
    edits: [[GEN_OPEN, `${GEN_OPEN}    label = f"{len(home)} eval exec getattr {{os}}"\n`]] }],
  ['PATH-CTRL-01c native-qualify names exec and eval only in a comment and a string', { program: 'native-qualify',
    edits: [[NQ_OPEN, `${NQ_OPEN}    # exec(compile(text)) and eval(text) appear only in this comment\n    note = 'exec(eval)'\n`]] }],
]

/** `source` with each [anchor, replacement] edit applied in turn, each anchor matching exactly once. */
function withEdits(source: string, edits: readonly [string, string][]): string {
  let edited = source
  for (const [anchor, replacement] of edits) {
    expect(edited.split(anchor).length - 1).toBe(1)
    edited = edited.replace(anchor, () => replacement)
  }
  expect(edited).not.toBe(source)
  return edited
}

describe('read-only, host-safety and caller-environment shape of the three programs', () => {
  const sources: Readonly<Record<Program, string>> = {
    generator: readFileSync(GENERATOR, 'utf8'), guard: readFileSync(GUARD, 'utf8'), 'native-qualify': readFileSync(NATIVE_QUALIFY, 'utf8'),
  }

  // A case that makes its own temp root registers it here; it is removed after that case.
  const roots: string[] = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  test('git is called only with read-only subcommands, the archive step included', () => {
    const generatorVerbs = new Set([...sources.generator.matchAll(/(?:self\.run\(|git\.run\(|Git\([^()]*\)\.run\(|argv0 \+ )\[\s*'([a-z-]+)'/g)].map(m => m[1]))
    const guardVerbs = new Set([...sources.guard.matchAll(/git\(repo, home, \[\s*'([a-z-]+)'/g)].map(m => m[1]))
    expect([...generatorVerbs].sort()).toEqual(['cat-file', 'ls-tree', 'rev-parse'])
    expect([...guardVerbs].sort()).toEqual(['ls-tree', 'rev-list', 'rev-parse', 'show'])
    // treeHash's children (Source archiveCommit): two Git reads, then tar -x into the generator's own scratch tree.
    const archive = [...sources.generator.matchAll(/archive_command\('([a-z-]+)', \[([^\]]*)\]/g)].map(m => [m[1], m[2]])
    expect(archive).toEqual([
      ['rev-parse', "'git', '-C', repo, 'rev-parse', '--verify', commit + '^{commit}'"],
      ['archive', "'git', '-C', repo, 'archive', '--format=tar', commit"],
      ['tar', "'tar', '-x', '-C', tree"],
    ])
    expect([...pythonCode(sources.generator).matchAll(/\barchive_command\(/g)].length).toBe(1 + archive.length)
  })

  test.each(Object.keys(sources) as Program[])('%s keeps the caller-environment contract', (program) => {
    expect(envContractViolations(program, sources[program])).toEqual([])
  })

  test.each(MUTATIONS)('%s: the planted mutation breaks the contract', (_id, mutation) => {
    const violations = envContractViolations(mutation.program, withEdits(sources[mutation.program], mutation.edits)).join('\n')
    for (const expected of mutation.expected) expect(violations).toContain(expected)
  })

  test.each(HARMLESS)('%s: the harmless edit keeps the contract', (_id, control) => {
    expect(envContractViolations(control.program, withEdits(sources[control.program], control.edits))).toEqual([])
  })

  test('PATH-POS-01: the caller PATH reaches the three archive children in the private preparation env, and nothing else does', () => {
    const root = mkdtempSync(join(tmpdir(), 'gen-path-contract-'))
    roots.push(root)
    const fx: Fixture = { root, home: join(root, 'home'), repo: join(root, 'repo') }
    const work = join(root, 'work')
    for (const dir of [fx.home, fx.repo, work]) mkdirSync(dir)
    const commit = 'c'.repeat(40)
    // The real archived_tree_digest with archive_command recording each child instead of starting it.
    const harness = [
      'import json, sys',
      "scope = {'__name__': 'path_contract'}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), scope)",
      'calls = []',
      'def record(label, argv, cwd, env, stdin=None):',
      "    calls.append({'label': label, 'argv': argv, 'cwd': cwd, 'env': env, 'stdin': None if stdin is None else len(stdin)})",
      "    return sys.argv[3].encode() if label == 'rev-parse' else b''",
      "scope['archive_command'] = record",
      "scope['archived_tree_digest'](sys.argv[2], sys.argv[3], [], {}, sys.argv[4])",
      'print(json.dumps(calls))',
    ].join('\n')
    const run = python(fx, ['-c', harness, GENERATOR, fx.repo, commit, work], GUARD_TIMEOUT_MS)
    expect(run.stderr).toBe('')
    expect(run.code).toBe(0)
    const calls = lastLine(run) as { label: string; argv: string[]; cwd: string; env: Record<string, string>; stdin: number | null }[]
    const home = calls[0]?.env['HOME'] ?? ''
    const scratch = dirname(home)
    expect([dirname(scratch), basename(scratch).startsWith('run-archive-'), basename(home)]).toEqual([work, true, 'prepare-home'])
    // The child PATH python() was given, which is the caller PATH preparation_env read.
    const env = {
      HOME: home, TMPDIR: home, npm_config_cache: join(home, 'npm-cache'), npm_config_userconfig: join(home, 'empty-user.npmrc'),
      npm_config_globalconfig: join(home, 'empty-global.npmrc'), PATH: hostSafeChildEnv(fx.home, { tools: ['git'], extras: FIXTURE_GIT_EXTRAS }).PATH,
    }
    expect(calls).toEqual([
      { label: 'rev-parse', argv: ['git', '-C', fx.repo, 'rev-parse', '--verify', `${commit}^{commit}`], cwd: fx.repo, env, stdin: null },
      { label: 'archive', argv: ['git', '-C', fx.repo, 'archive', '--format=tar', commit], cwd: fx.repo, env, stdin: null },
      { label: 'tar', argv: ['tar', '-x', '-C', join(scratch, 'tree')], cwd: fx.repo, env, stdin: 0 },
    ])
    expect(existsSync(scratch)).toBe(false)
  }, GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('PATH-UNSET-01: with the caller PATH unset the generator refuses RUN_ARCHIVE_PATH_UNSET before any archive child', () => {
    const root = mkdtempSync(join(tmpdir(), 'gen-path-unset-'))
    roots.push(root)
    const fx: Fixture = { root, home: join(root, 'home'), repo: join(root, 'repo') }
    const work = join(root, 'work')
    for (const dir of [fx.home, fx.repo, work]) mkdirSync(dir)
    // The real archived_tree_digest with archive_command recording each child instead of starting it.
    const harness = [
      'import json, os, sys',
      "scope = {'__name__': 'path_unset'}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), scope)",
      'calls = []',
      'def record(label, argv, cwd, env, stdin=None):',
      '    calls.append(label)',
      "    return b''",
      "scope['archive_command'] = record",
      "del os.environ['PATH']",
      'try:',
      "    scope['archived_tree_digest'](sys.argv[2], sys.argv[3], [], {}, sys.argv[4])",
      "    print(json.dumps({'refused': None, 'calls': calls}))",
      "except scope['Refused'] as refused:",
      "    print(json.dumps({'refused': str(refused), 'calls': calls}))",
    ].join('\n')
    const run = python(fx, ['-c', harness, GENERATOR, fx.repo, 'c'.repeat(40), work], GUARD_TIMEOUT_MS)
    expect(run.stderr).toBe('')
    expect(run.code).toBe(0)
    expect(lastLine(run)).toEqual({ refused: 'RUN_ARCHIVE_PATH_UNSET', calls: [] })
    // Its own run-archive- scratch is removed on the refusal too.
    expect(readdirSync(work)).toEqual([])
  }, GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  describe('native-qualify tool lookup over a fake consumer', () => {
    const ROLES = ['bun', 'git', 'tar', 'ssh', 'scp']
    // The real qualify() with consumer() and source_identity() replaced by a fake guard that records each call and
    // reads files without running them, so only the producer's own PATH handling is exercised.
    const harness = [
      'import json, os, sys, types',
      'from pathlib import Path',
      "scope = {'__name__': 'nq_path_control'}",
      "exec(compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec'), scope)",
      'here, calls = Path(sys.argv[2]), []',
      'def require(ok, message):',
      '    if not ok:',
      "        raise scope['Refused'](message)",
      'def read_file(path, tool):',
      "    calls.append(['read', str(path), tool])",
      "    with open(path, 'rb') as handle:",
      '        return handle.read(), os.stat(path)',
      'def verify_inputs(doc):',
      "    calls.append(['verify'])",
      `guard = types.SimpleNamespace(TOOL_ROLES=${JSON.stringify(ROLES).replace('[', '(').replace(']', ')')}, HERE=here, SOURCE=here,`,
      "    OUTPUT=here / 'out', COMMIT='c' * 40, TREE='d' * 40, require=require, read_file=read_file, verify_inputs=verify_inputs)",
      'def consumer(wrapper_path, wrapper_raw):',
      "    calls.append(['consumer'])",
      '    return guard',
      "scope['consumer'] = consumer",
      "scope['source_identity'] = lambda _guard: os.lstat(here)",
      "if sys.argv[3] == 'unset':",
      "    del os.environ['PATH']",
      'try:',
      "    doc = scope['qualify'](str(here / 'run-native.py'), b'', {})",
      "    print(json.dumps({'calls': calls, 'bindings': doc['bindings']}))",
      "except scope['Refused'] as refused:",
      "    print(json.dumps({'calls': calls, 'refused': str(refused)}))",
    ].join('\n')
    let root = ''
    let home = ''
    let bin = ''
    let here = ''

    // Each case owns its temp root: made before it and removed after it.
    beforeEach(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), 'nq-path-control-')))
      home = join(root, 'home')
      bin = join(root, 'fake-bin')
      here = join(root, 'here')
      for (const dir of [home, bin, here]) mkdirSync(dir)
      // Fake tools that are only ever looked up and read, never run; real ones of the same names sit on fixed PATHs.
      for (const role of ROLES) {
        writeFileSync(join(bin, role), `fake ${role}\n`)
        chmodSync(join(bin, role), 0o755)
      }
      writeFileSync(join(here, 'source-inputs.json'), '{}\n')
    })

    afterEach(() => {
      if (root) rmSync(root, { recursive: true, force: true })
      root = home = bin = here = ''
    })

    function control(mode: 'set' | 'unset'): Run {
      // The caller PATH is exactly the fake bin; the unset case deletes it inside the child before qualify() runs.
      const child = spawnSync(PYTHON, [...PY_FLAGS, '-c', harness, NATIVE_QUALIFY, here, mode], {
        cwd: root, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES, timeout: GUARD_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'],
        env: hostSafeChildEnv(home, { tools: [], pathDirs: [bin] }),
      })
      if (child.error) throw child.error
      return { code: child.status, signal: child.signal, stdout: child.stdout, stderr: child.stderr }
    }

    test('NQ-PATH-01: with PATH set, the five tools are found on the caller PATH and nowhere else', () => {
      const run = control('set')
      expect(run.stderr).toBe('')
      expect(run.code).toBe(0)
      const result = lastLine(run) as { calls: unknown[]; bindings: Record<string, { path: string; identity: number[]; sha256: string }> }
      expect(result.calls).toEqual([['consumer'], ...ROLES.map(role => ['read', join(bin, role), true]),
        ['read', join(here, 'source-inputs.json'), false], ['verify']])
      for (const role of ROLES) {
        const info = statSync(join(bin, role))
        expect(result.bindings[role]).toEqual({
          path: join(bin, role), identity: [expect.any(Number), info.ino, info.uid, info.nlink, info.mode & 0o7777],
          sha256: sha256(`fake ${role}\n`),
        })
      }
    }, GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

    test('NQ-PATH-02: with PATH unset, qualify refuses PATH_UNSET before loading the consumer or looking up any tool', () => {
      const run = control('unset')
      expect(run.stderr).toBe('')
      expect(run.code).toBe(0)
      expect(lastLine(run)).toEqual({ calls: [], refused: 'PATH_UNSET' })
    }, GUARD_TIMEOUT_MS + TEST_MARGIN_MS)
  })
})
