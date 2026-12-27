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
 * retained M Source map from this repository's own history.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  realpathSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const REPO = join(import.meta.dir, '..')
const ROUTE = join(import.meta.dir, 'release-acceptance')
const GENERATOR = join(ROUTE, 'generate-bindings.py')
const GUARD = join(ROUTE, 'shipped-bytes.py')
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

/** Commit one mutation of `base` on a detached HEAD, then return the work tree to `base`. */
function variant(fx: Fixture, base: string, message: string, mutate: (repo: string) => void): string {
  git(fx, 'checkout', '-q', '--detach', base)
  mutate(fx.repo)
  const commit = commitAll(fx, message)
  git(fx, 'checkout', '-q', '--detach', base)
  return commit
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
    git(fx, 'tag', '-a', '-m', 'fixture tag', 'fixture-tag', base)
    C.tagObject = git(fx, 'rev-parse', 'fixture-tag').trim()
  }, FIXTURE_TIMEOUT_MS)

  afterAll(() => {
    if (fx) rmSync(fx.root, { recursive: true, force: true })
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
      const closure = listFiles(ROUTE).filter(name => !name.includes('__pycache__'))
      expect(Object.keys(generation.closure).sort()).toEqual(closure)
      for (const name of closure) expect(`${name}:${generation.closure[name]}`).toBe(`${name}:${sha256(readFileSync(join(ROUTE, name)))}`)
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
    stop(variant(fx, base, 'nested gitignore', repo => { kit(repo); release(repo); write(repo, 'tests/.gitignore', '*\n') }),
      'IGNORE_POLICY_CHANGED:tests/.gitignore')
  }, 4 * GUARD_TIMEOUT_MS + TEST_MARGIN_MS)

  test('a files grammar the model cannot decide is STOP', () => {
    const globbed = variant(fx, base, 'globbed main', repo => writeFileSync(join(repo, 'package.json'), packageJson({ files: ['src/**'] })))
    const candidate = variant(fx, globbed, 'globbed candidate', repo => {
      write(repo, 'tests/b.test.ts', 'export {}\n')
      release(repo, RELEASED_README, { files: ['src/**'] })
    })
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
describe('read-only and host-safety shape of both programs', () => {
  const sources = { generator: readFileSync(GENERATOR, 'utf8'), guard: readFileSync(GUARD, 'utf8') }

  test('git is called only with read-only subcommands', () => {
    const generatorVerbs = new Set([...sources.generator.matchAll(/(?:self\.run\(|git\.run\(|argv0 \+ )\[\s*'([a-z-]+)'/g)].map(m => m[1]))
    const guardVerbs = new Set([...sources.guard.matchAll(/git\(repo, home, \[\s*'([a-z-]+)'/g)].map(m => m[1]))
    expect([...generatorVerbs].sort()).toEqual(['cat-file', 'ls-tree', 'rev-parse'])
    expect([...guardVerbs].sort()).toEqual(['ls-tree', 'rev-list', 'rev-parse', 'show'])
  })

  test('neither program reads the caller environment or opens a network connection', () => {
    for (const [name, text] of Object.entries(sources)) {
      for (const banned of ['os.environ', 'getenv', 'import socket', 'urllib', 'http.client', 'shell=True']) {
        expect(`${name}:${text.includes(banned)}`).toBe(`${name}:false`)
      }
    }
  })
})
