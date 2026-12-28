import { expectRejection, expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import * as ci from '../scripts/ci-run.ts'
import { RUNNER_DIED_TEXT } from '../scripts/ci-verdict.ts'
import * as matrix from '../scripts/real-agent-matrix.ts'
import * as codex from '../scripts/codex-login.ts'
import { CODEX_LOGIN_FAILURE_SITES } from '../ci-live/lib/codex-auth.ts'
import * as planApi from '../scripts/sched-lanes/plan.ts'
import { assertCoverage, commitModules, fullCommit, jobTimeout, makePlan, selectedParts, type Plan } from '../scripts/sched-lanes/plan.ts'
import { snapshotCandidate, stageTestTree, stageAuthProof, stageCodexLoginHelpers, checkCodexInstaller, archiveCommit, prepareContexts, verifyContexts, treeDigest, baseDockerfile, imageDockerfile, pidBoundEntrypoint, preparationEnv } from '../scripts/sched-lanes/context.ts'
import { jobContext, jobName, newState, placementProblem, recordedIsolation, runJobs, saveJson, submitArgs, type RunState, type Scheduler, type Status } from '../scripts/sched-lanes/scheduler.ts'
import { admitAndRun, collect, execute, hasRedaction, parseArgs, parseMergeArgs, runSchedLanes, strictLatestAd, writeVerdict } from '../scripts/sched-lanes/sched-lanes.ts'
import { mergeVerdict, laneProblems, type Evidence } from '../scripts/sched-lanes/verdict.ts'
import { burstIntegrityProblems } from '../scripts/sched-lanes/integrity.ts'
import { type CollabEvidence, type CollabManifest, CODEX_CI_ARGS, collectCollab, readCollabEvidence, proveCollabCommit, remoteDirectory, scanCopiedFiles, sshArgs, stageCollabKit, startCollab } from '../scripts/sched-lanes/collab1.ts'
import { COLLAB_PROOF_PATHS } from '../scripts/sched-lanes/collab-proof.ts'
import { assertExportableEvidence, buildBase, checkedManifest, readManifest, collabFailureReason, matrixFailureLine, safeMatrixFailure, MATRIX_FAILURE_SITES, MATRIX_TRIAL_LABELS, MATRIX_TRIAL_OUTCOMES, MATRIX_WITHHOLD_PATHS, remoteFailureReason, requireKeylessEnvironment, remoteChildEnvironment, verifyModel } from '../scripts/sched-lanes/collab1-remote.ts'
import { runCollabPart } from '../scripts/sched-lanes/collab1-part.ts'
import { makeFakeCodexHome, fakeAuthLines, fakeCodexGrant, makeResults, makeStatus, writeStatus } from './test-helpers/ci-run.ts'
import { withLoginReadSpies } from './test-helpers/login-read-spies.ts'
import { botStarts, firstRunLine } from './integration/fixtures/codex-bot-records.ts'
import { adJson, makeAdLatestFixture, AD_FIXTURE_OTHER_VERSION } from './test-helpers/ad-latest.ts'
import { AI_FAILURE_PREFIX, scrubDiagnosticText } from './real-agent/ai-failure-diagnostics.ts'
import { BOT, BURST_HOSTS, BURST_HOST_MUTEX, BURST_ISOLATION, BURST_PARALLEL_LIMIT, CODEX_HOST, CODEX_MODEL, PARTS, type BurstIsolation } from '../scripts/sched-lanes/settings.ts'
import { assertNoLeak, BOT_TOKEN_PREFIX, fakeToken, formEncodedJsonToken, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { COVERED_AD_RC_VERSION, COVERED_AD_VERSION, MIN_CLAUDE_CODE_VERSION, LIVE_CLAUDE_CODE_VERSION } from './test-helpers/agent-director-versions.ts'

const repo = resolve(import.meta.dir, '..'), modules = { ci, matrix, codex }, sha = 'a'.repeat(40)
const expectedLoginSites = [
  'separation', 'config', 'lock', 'initial-read', 'host-identity-or-bytes',
  'link-count', 'mode', 'stamp', 'json-or-grant', 'history', 'mount',
  'write-back', 'scratch-home', 'container-verification',
] as const
const trialFailure = { site: 'trials', withhold: 'discard-after-lease-close', trial: 'ac15:2', outcome: 'approve-refused' } as const
const duplicateKeys = ['heavySite', 'outcome', 'site', 'withhold', 'login', 'trial', 'trial-outcome'] as const
const duplicateCases = duplicateKeys.flatMap(key => [false, true].map(escaped => [`${key}-${escaped ? 'escaped' : 'plain'}`, key, escaped] as const))
function duplicatedManifest(base: CollabManifest, name: string): string {
  const [, field, escaped] = duplicateCases.find(([label]) => label === name)!
  const key = field === 'trial-outcome' ? 'outcome' : field
  const spelling = escaped ? `\\u${key.charCodeAt(0).toString(16).padStart(4, '0')}${key.slice(1)}` : key
  if (field === 'heavySite' || field === 'outcome') {
    const pass = { ...base, outcome: 'PASS', laneExit: 0, reportExit: 3, heavyExit: 0,
      exportHash: base.exportHash ?? 'a'.repeat(64), heavySite: null }
    const first = key === 'heavySite' ? '{"site":"build","withhold":"none"}' : '"FAIL"'
    return `{"${spelling}":${first},${JSON.stringify(pass).slice(1)}`
  }
  const fields = { ...trialFailure, login: 'config' }
  const nested = `{"${spelling}":${JSON.stringify(fakeToken(BOT_TOKEN_PREFIX, 'shadowed'))},${JSON.stringify(fields).slice(1)}`
  return JSON.stringify({ ...base, outcome: 'FAIL', laneExit: 0, reportExit: 3, heavyExit: 1,
    exportHash: null, heavySite: null }).replace('"heavySite":null', `"heavySite":${nested}`)
}
const CODEX_INSTALLER = 'docker/install-real-codex.sh'
const CODEX_JOB = 'docker/real-agent-codex-job.sh'
const APT_HELPER = 'docker/ubuntu-apt-install.sh'
const APT_IMAGE_HELPER = '/opt/cscb-ci/ubuntu-apt-install.sh'
// b.4ix owns TLA apt fail-over and the full checker/evidence refresh it requires.
const DEFERRED_APT_DOCKERFILE = 'spec/tla/jobs/lib/Dockerfile'
const roots: string[] = []

const loginHelpers = ['ci-live/lib/codex-auth.ts', 'ci-live/lib/codex-login-bridge.ts', 'ci-live/lib/credential-text.ts'] as const
const releaseHelpers = ['ci-live/lib/release-pair.ts', 'ci-live/lib/retained-pack.ts', 'ci-live/lib/guided-files.ts'] as const
const strictNames = 'ci-live/lib/strict-names.ts'
const kitLibraries = [loginHelpers[0], strictNames, loginHelpers[2]]
const kitModules = [...kitLibraries,
  ...['collab1-remote', 'collab1-scan', 'context', 'plan', 'settings', 'collab-proof'].map(name => `scripts/sched-lanes/${name}.ts`)]
const nameExports = "export { readStrictNames, UNSAFE_ENTRY_REASON } from '../ci-live/lib/strict-names.ts'\n"
const authProof = 'scripts/codex-auth-evidence.ts'
function expectCodexCopy(context: string, tree: string, image: string) {
  const staged = join(context, CODEX_INSTALLER)
  expect(lstatSync(staged).isFile()).toBe(true)
  expect(statSync(staged).mode & 0o777).toBe(0o644)
  expect(fileSha256(staged)).toBe(fileSha256(join(tree, CODEX_INSTALLER)))
  expect(fileSha256(staged)).not.toBe(fileSha256(join(repo, CODEX_INSTALLER)))
  expect(() => checkCodexInstaller(tree, context)).not.toThrow()
  if (image !== 'base') expect(readFileSync(join(context, CODEX_JOB))).toEqual(readFileSync(join(tree, CODEX_JOB)))
  for (const file of image === 'base' ? [] : [...loginHelpers, ...(image === 'heavy' ? [authProof] : [])]) {
    const copy = join(context, file)
    expect(lstatSync(copy).isFile()).toBe(true)
    expect(statSync(copy).mode & 0o777).toBe(0o644)
    expect(fileSha256(copy)).toBe(fileSha256(join(tree, file)))
  }
  expect(readdirSync(context, { recursive: true, encoding: 'utf8' }).filter(path => /(^|\/)(auth\.json|\.codex|\.cscb-(login|consumer))$/.test(path))).toEqual([])
  const recipes = readdirSync(context).filter(file => /^Dockerfile(?:\.|$)/.test(file))
  expect(recipes).toContain('Dockerfile')
  for (const file of recipes) {
    const text = readFileSync(join(context, file), 'utf8')
    expect(text).not.toMatch(/COPY --chmod|--mount=|--build-context/)
    expect(text).toContain('COPY docker/install-real-agents.sh docker/install-real-codex.sh /opt/cscb-ci/')
    expect(text).toContain('bash /opt/cscb-ci/install-real-codex.sh --install')
    if (image !== 'base') {
      expect(text).toContain(`bash /opt/cscb-ci/install-real-codex.sh --verify /opt/codex/${codex.CODEX_VERSION}/codex`)
    }
  }
  expect([...new Bun.Glob('**/auth.json').scanSync({ cwd: context, dot: true })]).toEqual([])
  assertNoLeak({ installer: writtenFile(staged), recipes: recipes.map(file => writtenFile(join(context, file))) })
}

function expectAptCopy(context: string, archivedTree: string) {
  const staged = join(context, APT_HELPER)
  expect(readFileSync(staged)).toEqual(readFileSync(join(archivedTree, APT_HELPER)))
  expect(statSync(staged).mode & 0o777).toBe(0o644)
  for (const file of readdirSync(context).filter(file => /^Dockerfile(?:\.|$)/.test(file))) {
    const text = readFileSync(join(context, file), 'utf8')
    expect(text).toContain(`COPY ${APT_HELPER} ${APT_IMAGE_HELPER}`)
    expect(text).toContain(`bash ${APT_IMAGE_HELPER} install`)
    expect(text).toContain(`bash ${APT_IMAGE_HELPER} nodesource-20`)
    expect(text).not.toContain('Acquire::Retries "5"')
  }
}

// The only recipe delta introduced by b.jjf. Apply to an independent archive
// copy and to the old expected context; never borrow a generated Dockerfile.
function boundedAptRecipe(text: string): string {
  const install = 'RUN apt-get update && apt-get install -y \\\n'
  const node = 'RUN curl -fsSL https://deb.nodesource.com/setup_20.x | bash - \\\n    && apt-get install -y nodejs \\\n'
  expect(text.split(install)).toHaveLength(2)
  expect(text.split(node)).toHaveLength(2)
  return text.replace(install, `COPY ${APT_HELPER} ${APT_IMAGE_HELPER}\nRUN bash ${APT_IMAGE_HELPER} install \\\n`)
    .replace(node, `RUN bash ${APT_IMAGE_HELPER} nodesource-20 \\\n`)
}

const fixtureSeeds = new Map<string, string>()
const fixtureSeedFailures = new Map<string, Error>()
const fixtureSeedBuilds = new Map<string, number>()
const fixtureSeedDigests = new Map<string, string>()
const seedRoots: string[] = []

// The build guards consult CODEX_HOME even for a digest of a shared seed.
// Pin it before the first plan/archive and through the last teardown digest.
let inheritedCodexHome: string | undefined
beforeAll(() => {
  inheritedCodexHome = process.env.CODEX_HOME
  const home = mkdtempSync(join(tmpdir(), 'sched-lanes-login-'))
  seedRoots.push(home)
  process.env.CODEX_HOME = home
})

function fixtureSeed(key: string, build: (root: string) => void): string {
  const failed = fixtureSeedFailures.get(key)
  if (failed) throw failed
  const cached = fixtureSeeds.get(key)
  if (cached) return cached
  const count = (fixtureSeedBuilds.get(key) ?? 0) + 1
  fixtureSeedBuilds.set(key, count)
  expect(count, `fixture seed rebuilt: ${key}`).toBe(1)
  let root: string | undefined
  try {
    root = mkdtempSync(join(tmpdir(), 'sched-lanes-seed-'))
    seedRoots.push(root)
    build(root)
    const digest = treeDigest(root)
    fixtureSeedDigests.set(root, digest)
    fixtureSeeds.set(key, root)
    return root
  } catch (cause) {
    // Bun's hook reporter omits Error.cause. Preserve a bounded diagnostic from
    // this inert, credential-free fixture, checking it before it can be printed.
    const detail = cause instanceof Error ? cause.message : String(cause)
    assertNoLeak({ detail })
    let failure = new Error(`fixture seed failed: ${key}: ${detail.slice(0, 2000)}`, { cause })
    try { if (root) rmSync(root, { recursive: true, force: true }) }
    catch (cleanup) {
      failure = new AggregateError([cause, cleanup], `fixture seed failed: ${key}; partial root cleanup failed`, { cause })
    }
    fixtureSeedFailures.set(key, failure)
    throw failure
  }
}
function copyFixtureSeed(source: string, destination: string) {
  // cpSync copies file contents, including .git; writable copies never share
  // hardlinked files with an immutable seed or another case.
  cpSync(source, destination, { recursive: true })
  const file = ['package.json', '.git/HEAD', 'HEAD', 'repo/package.json'].find(name => existsSync(join(source, name)))
  if (file) {
    const original = statSync(join(source, file)), copy = statSync(join(destination, file))
    expect(copy.ino === original.ino && copy.dev === original.dev).toBe(false)
    expect(copy.nlink).toBe(1)
  }
}
// dev2: 29 seeds / 47,891 files, digest 2.8 s + rm 1.0 s = 3.8–4.0 s unloaded;
// 5.76 s in a loaded 4-CPU unit job. Allow about 15x unloaded / 10x worst
// observed cost, with room for added seeds.
const FIXTURE_SEED_CLEANUP_TIMEOUT_MS = 60_000
afterAll(() => {
  try {
    for (const [key, count] of fixtureSeedBuilds) expect(count, `fixture seed rebuilt: ${key}`).toBe(1)
    for (const [root, digest] of fixtureSeedDigests) expect(treeDigest(root), 'fixture seed mutated').toBe(digest)
  }
  finally {
    if (inheritedCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = inheritedCodexHome
    for (const root of seedRoots.splice(0)) rmSync(root, { recursive: true, force: true })
  }
}, FIXTURE_SEED_CLEANUP_TIMEOUT_MS)
// Synthetic image IDs deliberately differ. No login, agent or native run.
const laneImage = 'sha256:' + 'd'.repeat(64), heavyImage = 'sha256:' + 'e'.repeat(64)
const collabStartedAt = '2026-12-06T00:00:00Z'
const collabLaneSeconds = 12
const loginWithheld = 'Codex evidence withheld. Check the runner and run codex login --device-auth on the host if refresh is uncertain.'
const failedGate = { outcome: 'FAIL', reason: 'Codex lane test failed', laneExit: 0, reportExit: 1, heavyExit: null } as const
const noCollab = { problems: [], results: [] }
function syntheticCollab(p: Plan, install = ci.CODEX_RELEASE) {
  const native = { lane: { imageId: laneImage, install }, heavy: { imageId: heavyImage, install } }
  const results: matrix.MatrixResult[] = p.jobs.find(j => j.codex)!.codex!.invocations.map(i => ({
    agent: 'codex' as const, completed: true, script: i.script, trial: i.trial, version: install.version,
    codexNative: native.heavy, model: CODEX_MODEL, exit: 0, reported: true, duplicates: 0,
    tokens: { input: 1, output: 1, cache_read: 0, cache_creation: 0 },
  }))
  const manifest: CollabManifest = { version: 1, commit: p.commit, hostname: CODEX_HOST, model: CODEX_MODEL,
    startedAt: collabStartedAt, endedAt: '2026-12-06T01:00:00Z', laneExit: 0, reportExit: 3, heavyExit: 0,
    outcome: 'PASS', reason: 'passed', exportHash: 'a'.repeat(64) }
  return { problems: [], results, native, manifest }
}
let goodCollab: CollabEvidence
beforeAll(() => { goodCollab = syntheticCollab(plan()) })
const ISOLATIONS: BurstIsolation[] = ['exclusive-parallel', 'exclusive-serial', 'exclusive-per-host']
const UNPINNED_ISOLATIONS: BurstIsolation[] = ['exclusive-parallel', 'exclusive-serial']
// Four-CPU job: sibling before reducing its inputs was 3.4 s median / 5.0 s max
// idle, 5.7 / 6.2 s with eight busy loops (3/30 timeouts). At the excessive
// 192-loop load, real-checkout git archive alone took 99–118 s. Keep 120 s
// archive/pack/proof child limits plus 15 s for remaining work and error output.
// Small-source recovery cases keep the default timeout after cutting their cost.
const SLOW_DRIVER_CASE_TIMEOUT_MS = 120_000 + 15_000
// Cold HEAD seed: 1.2 s median / 2.5 s max idle; extreme-load archive 99–118 s.
// Exceed command()'s 120 s child guard by 60 s for extraction, hashing and cleanup.
// The compact source hook derives its input from this same immutable archive.
const FIXTURE_ARCHIVE_SEED_TIMEOUT_MS = 120_000 + 60_000
// Bound only a hung completion handshake; allow setup/launch their own guards.
const COLLAB_LAUNCH_HANDSHAKE_TIMEOUT_MS = 10_000
// dev2: the 1,920-poll case took 22-27 ms over 50 idle runs after batching
// its count-file write. A scheduler sibling slowed about 40x under host load;
// allow 30 s for the child (over 10x idle), plus 5 s for termination/output,
// assertions and cleanup so a stuck child fails before the case watchdog.
const COLLAB_WAIT_CHILD_TIMEOUT_MS = 30_000
const COLLAB_WAIT_CASE_TIMEOUT_MS = COLLAB_WAIT_CHILD_TIMEOUT_MS + 5_000
test('fixture seed cleanup has a measured timeout backstop', () => {
  const source = readFileSync(import.meta.path, 'utf8')
  const cleanup = source.match(/^afterAll\(\(\) => \{\n[\s\S]*?^\}\s*(?:,\s*([A-Z_]+))?\s*\)/m)
  expect(cleanup?.[0]).toContain('fixtureSeedDigests')
  expect(cleanup?.[0]).toContain('treeDigest(root)')
  expect(cleanup?.[1]).toBe('FIXTURE_SEED_CLEANUP_TIMEOUT_MS')
  const timeout = source.match(/^const FIXTURE_SEED_CLEANUP_TIMEOUT_MS = ([\d_]+)\s*$/m)
  expect(timeout).not.toBeNull()
  expect(Number(timeout![1]!.replaceAll('_', ''))).toBeGreaterThanOrEqual(40_000)
})
function scratch(): string { const root = mkdtempSync(join(tmpdir(), 'sched-lanes-test-')); roots.push(root); return root }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function plan(): Plan { return makePlan(repo, modules, { commit: sha, latest: '2.1.999', parts: [...PARTS], model: 'fixture/model', aiModel: 'fixture/ai', baseUrl: 'https://example.invalid' }) }
// Reviewed timing inventory, independent of the production classifier/planner.
const BATCH_NUMBERS = [1, 44, 45, 48, ...Array.from({ length: 14 }, (_, i) => 51 + i), 31]
type BatchPlan = Plan & { selectedBurstJob?: Plan['jobs'][number] }
function selectedBurst(p: Plan): Plan['jobs'][number] {
  const job = (p as BatchPlan).selectedBurstJob
  expect(job, 'selected timing work must have one persisted sel-bursts batch').toBeDefined()
  return job!
}
function jobCatalog(p: Plan): Plan['jobs'] {
  return [...p.jobs, ...((p as BatchPlan).selectedBurstJob ? [(p as BatchPlan).selectedBurstJob!] : []), ...(p.selectedHeavyJobs ?? [])]
}
function batchSeconds(tree: string, scripts: string[]): number {
  const entries = readFileSync(join(tree, 'tests/ci-durations.tsv'), 'utf8').trim().split('\n').slice(1)
    .map(line => line.split('\t'))
  const durations = new Map(entries.map(([script, seconds]) => [script!, Number(seconds)]))
  return scripts.reduce((sum, script) => {
    const seconds = durations.get(`test-${ci.fileNameNumber(script)}`)
    expect(seconds).toBeGreaterThan(0)
    return sum + seconds!
  }, 0)
}
// Compose the oracle from constants, independently of matrixPlan/discoverGateScripts.
function expectedHeavy(m: typeof matrix, latest: string): matrix.MatrixJob[] {
  const gates = m.GATE_SLUGS.map((slug, i) => `integration/test-${slug === 'memory' ? 71 : 32 + i}-fmk-real-${slug}.sh`)
  const latency = 'test-103-fmk-real-latency100.sh'
  const common = [...gates, ...m.HEAVY_SCRIPTS.filter(file => file !== latency).map(file => `real-agent/${file}`)]
    .map(script => ({ script, trial: 1, model: 'default' as const }))
  return [...m.MATRIX_VERSIONS, latest].map((version, i) => ({ version, runtimeLatest: i === m.MATRIX_VERSIONS.length,
    invocations: [...common.filter(item => version !== MIN_CLAUDE_CODE_VERSION || item.script !== 'real-agent/test-107-fmk-real-legacy-input.sh'), ...(i < m.MATRIX_VERSIONS.length && version === m.AI_VERSION ? [
      { script: `real-agent/${latency}`, trial: 1, model: 'default' as const },
      ...m.AI_CRITERIA.flatMap(ac => [1, 2, 3].map(trial => ({ script: `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`, trial, model: 'opus' as const }))),
    ] : [])] }))
}
function expectHeavyContents(p: Plan, m: typeof matrix) {
  expect(p.jobs.filter(j => j.matrix).map(j => j.matrix)).toEqual(expectedHeavy(m, p.latest))
  expect(p.jobs.find(j => j.codex)!.codex!.invocations).toEqual(m.CODEX_AI_CRITERIA.flatMap(ac => [1, 2, 3]
    .map(trial => ({ script: `real-agent/test-${100 + ac}-fmk-real-codex-ai-ac${ac}.sh`, trial, model: 'default' }))))
}
test.each([MIN_CLAUDE_CODE_VERSION, LIVE_CLAUDE_CODE_VERSION, '2.1.339'])(
  'scheduler independently qualifies only Test 107 per Claude version, latest %s', latest => {
    const legacy = 'test-107-fmk-real-legacy-input.sh', script = `real-agent/${legacy}`
    const full = makePlan(repo, modules, { ...plan(), latest })
    expectHeavyContents(full, matrix)
    const selection = { claudeVersions: [...new Set([...matrix.MATRIX_VERSIONS, latest])], heavyScripts: [...matrix.HEAVY_SCRIPTS] }
    const selected = makePlan(repo, modules, { ...full, selection })
    for (const job of selectJobs(selected)) {
      const version = job.matrix!.version
      const baseline = matrix.selectedClaudePlan([LIVE_CLAUDE_CODE_VERSION], matrix.discoverGateScripts(readdirSync(join(repo, 'tests/integration'))), readdirSync(join(repo, 'tests/real-agent')), false, undefined, selection.heavyScripts)[0]!
      expect(job.matrix!.invocations).toEqual(baseline.invocations.filter(item => version !== MIN_CLAUDE_CODE_VERSION || item.script !== script))
      expect(job.matrix!.invocations.filter(item => item.script === script).map(item => item.trial))
        .toEqual(version === MIN_CLAUDE_CODE_VERSION ? [] : [1, 2, 3])
    }
    const onlyLegacy = makePlan(repo, modules, { ...full, selection: { ...selection, heavyScripts: [legacy] } })
    expect(selectJobs(onlyLegacy).map(job => job.matrix!.version)).toEqual(selection.claudeVersions.filter(version => version !== MIN_CLAUDE_CODE_VERSION))
    expect(() => makePlan(repo, modules, { ...full, selection: { claudeVersions: [MIN_CLAUDE_CODE_VERSION], heavyScripts: [legacy] } })).toThrow()
    // Same-length substitution must fail the independent inventory and selection checks.
    for (const source of [full, selected]) {
      const changed = structuredClone(source), jobs = source === full ? changed.jobs : changed.selectedHeavyJobs!
      const job = jobs.find(job => job.matrix?.version === MIN_CLAUDE_CODE_VERSION)!
      job.matrix!.invocations[0] = { script, trial: 1, model: 'default' }
      expect(() => source === full ? assertCoverage(changed, modules) : planApi.assertSelection(changed, modules)).toThrow()
    }
  })

test('scheduler preserves AI trials when Test 107 is the only selected heavy script on an unqualified version', () => {
  const legacy = 'test-107-fmk-real-legacy-input.sh', full = plan()
  for (const versions of [[MIN_CLAUDE_CODE_VERSION], [MIN_CLAUDE_CODE_VERSION, LIVE_CLAUDE_CODE_VERSION, '2.1.339']]) {
    const base = { ...full, latest: '2.1.339' }
    const selected = makePlan(repo, modules, { ...base, selection: { claudeVersions: versions, heavyScripts: [legacy], aiCriteria: [12] } })
    expect(selectJobs(selected).map(job => job.matrix)).toEqual(versions.map(version => ({ version, runtimeLatest: false,
      invocations: [
        ...(version === MIN_CLAUDE_CODE_VERSION ? [] : [1, 2, 3].map(trial => ({ script: `real-agent/${legacy}`, trial, model: 'default' as const }))),
        ...[1, 2, 3].map(trial => ({ script: 'real-agent/test-112-fmk-real-ai-ac12.sh', trial, model: 'opus' as const })),
      ],
    })))
    expect(() => planApi.assertSelection(selected, modules)).not.toThrow()
  }
})

test('scheduler removes only the unqualified pairing from historical full and selected planners', () => {
  const legacy = { script: 'real-agent/test-107-fmk-real-legacy-input.sh', trial: 1, model: 'default' as const }
  const historical = (jobs: matrix.MatrixJob[]) => jobs.map(job => job.version === MIN_CLAUDE_CODE_VERSION
    ? { ...job, invocations: [...job.invocations, legacy] } : job)
  const archived = { ...modules, matrix: { ...matrix,
    matrixPlan(...args: Parameters<typeof matrix.matrixPlan>) { return historical(matrix.matrixPlan(...args)) },
    selectedClaudePlan(...args: Parameters<typeof matrix.selectedClaudePlan>) { return historical(matrix.selectedClaudePlan(...args)) },
  } }
  const full = makePlan(repo, archived, plan())
  expect(full).toEqual(plan())
  const selection = { claudeVersions: [...matrix.MATRIX_VERSIONS], heavyScripts: [...matrix.HEAVY_SCRIPTS] }
  expect(makePlan(repo, archived, { ...full, selection })).toEqual(makePlan(repo, modules, { ...full, selection }))
})

function editMatrix(tree: string, before: string, after: string) {
  const path = join(tree, 'scripts/real-agent-matrix.ts'), text = readFileSync(path, 'utf8')
  expect(text.split(before)).toHaveLength(2)
  writeFileSync(path, text.replace(before, after))
}
function growHeavyTree(tree: string) {
  // The reference matrix already lists Tests 105-110; grow it by three
  // more synthetic scripts. Its planner plans HEAVY_SCRIPTS.slice(4), so the
  // additions need no planner edit, as Tests 105-110 needed none.
  // Counts come from the archived gate/heavy/AI inventories below. This
  // preserves the nine-gate historical control while the merged inventory
  // adds memory; Test 107 remains excluded on the first supported pin.
  const additions = [108, 109, 110].map(n => `test-${n}-fmk-real-fixture-${n}.sh`)
  editMatrix(tree, "  'test-107-fmk-real-legacy-input.sh',", "  'test-107-fmk-real-legacy-input.sh',\n" + additions.map(file => `  '${file}',`).join('\n'))
  expect(readFileSync(join(tree, 'scripts/real-agent-matrix.ts'), 'utf8')).toContain('...HEAVY_SCRIPTS.slice(4).map(')
  for (const file of additions) writeFileSync(join(tree, 'tests/real-agent', file), '#!/bin/sh\nexit 0\n')
}
function identity(p: Plan) {
  return { packageSha256: 'c'.repeat(64), canaries: Object.fromEntries(jobCatalog(p).filter(j => j.part === 'bursts').map((j, i) => [j.key, (i + 1).toString(16).padStart(ci.CANARY_LENGTH, '0')])),
    burstIsolation: 'exclusive-per-host' as BurstIsolation, mutex: null as string | null, hosts: [...BURST_HOSTS], jobs: Object.fromEntries(jobCatalog(p).filter(j => j.executor === 'scheduler').map((j, i) => [j.key, { phase: 'submitted' as const, id: `job${i}`, host: BURST_HOSTS[0] as string | null }])) }
}
function state(p = plan()): RunState { return { ...newState(p, 'tree', { lane: 'lane', heavy: 'heavy' }), ...identity(p), latestChecked: true, jobs: {} } }
function retainedBurst(output: string, p: Plan, key: string): string {
  const job = jobCatalog(p).find(j => j.key === key)!, dir = join(output, 'jobs', key, 'out/runner/shard-1')
  mkdirSync(dir, { recursive: true })
  const records = { 'canary.txt': identity(p).canaries[key], 'package.sha256': identity(p).packageSha256, 'dependency-fingerprint.txt': 'd'.repeat(64),
    'result.txt': job.scripts.map(s => `start ${s}\nend ${s} pass 3.000`).join('\n') + '\ndone' }
  for (const [name, content] of Object.entries(records)) writeFileSync(join(dir, name), content + '\n')
  for (const script of job.scripts) writeFileSync(join(dir, script + '.log'), 'script passed\n')
  return dir
}

function laneLog(scripts: string[]): string {
  return [...scripts.map(s => `SCHED-LANES-EXPECT ${s}`), ...scripts.map(s => `SCHED-LANES-SCRIPT ${s} pass 3`), 'SCHED-LANES-RUNNER done', `SCHED-LANES PASS: ${scripts.length}/${scripts.length} scripts passed`, ''].join('\n')
}
function withEvidenceModeLines(log: string): string {
  const diagnostic = 'SCHED-LANES-EVIDENCE-MODE 755 1000:1000 /test-results\n'
  return diagnostic + log.replaceAll('\n', '\n' + diagnostic)
}
function evidence(p: Plan, output: string, jobs = p.jobs.filter(j => j.executor === 'scheduler')): Evidence[] {
  return jobs.map((job, ordinal) => {
    const index = jobCatalog(p).filter(j => j.executor === 'scheduler').findIndex(j => j.key === job.key)
    const id = index < 0 ? `selected${ordinal}` : `job${index}`
    if (job.part === 'bursts') retainedBurst(output, p, job.key)
    const rows = (job.matrix?.invocations ?? job.codex?.invocations ?? []).map(i => ({
      ...(job.codex ? { agent: 'codex', completed: true } : {}), script: i.script, trial: i.trial,
      version: job.matrix?.version ?? codex.CODEX_VERSION, model: job.codex ? p.codexModel : i.model === 'opus' ? p.aiModel : p.model,
      exit: 0, reported: true, duplicates: 0, tokens: { input: 1, output: 1, cache_read: 0, cache_creation: 0 },
    }))
    return { key: job.key, id, status: { id, terminal: true, state: 'succeeded', exit_code: 0, memory: job.memory, cpus: job.cpus, cgroups: job.cgroups, network: job.network,
      exclusive: job.part === 'bursts', name: jobName(p, job), context_dir: jobContext(output, job), requested_host: BURST_HOSTS[0], remote_host: BURST_HOSTS[0] },
      runLog: rows.length ? rows.map(r => `real-agent-result: ${JSON.stringify(r)}\n`).join('') + 'SCHED-LANES-HEAVY PASS\n' : laneLog(job.scripts),
      oomKilled: false, oomNotes: [], redacted: false, collectionProblems: [] }
  })
}

describe('b.4uo exclusive timing batch regressions', () => {
  test('archived full plan has one ordered batch, table-derived deadline, seven jobs and four scheduler admissions', async () => {
    const f = await driverFixture(), p = f.p, batches = p.jobs.filter(j => j.part === 'bursts')
    expect(batches).toHaveLength(1)
    const batch = batches[0]!
    expect(batch.key).toBe('bursts')
    expect(batch.scripts.map(ci.fileNameNumber)).toEqual(BATCH_NUMBERS)
    expect(batch.executor).toBe('scheduler')
    expect(batch.cpus).toBe(5); expect(batch.memory).toBe(2 * 1024 ** 3)
    expect(batch.network).toBe('off'); expect(batch.cgroups).toBe('writable')
    const seconds = batchSeconds(f.tree, batch.scripts), timeout = jobTimeout(seconds, f.archived.ci)
    expect(seconds).toBe(9530) // Cross-check only: the table above is the sizing oracle.
    expect(batch.expectedSeconds).toBe(seconds)
    expect(batch.deadlineSeconds).toBe(timeout.deadlineSeconds)
    expect(batch.timeoutMinutes).toBe(timeout.timeoutMinutes)
    expect(timeout).toEqual({ deadlineSeconds: 19960, timeoutMinutes: 343 })
    expect(p.jobs).toHaveLength(7)
    expect(p.jobs.filter(j => j.executor === 'scheduler')).toHaveLength(4)
    expect(p.otherLanes.exclusive).toEqual([])
    const partition = [...Object.values(p.otherLanes).flat(), ...p.jobs.filter(j => !j.matrix && !j.codex).flatMap(j => j.scripts.slice(1))]
    for (const n of [31, 41, 75, 78]) expect(partition.filter(file => ci.fileNameNumber(file) === n)).toHaveLength(1)
    expect(f.archived.ci.sortCanonical(partition)).toEqual(p.integrationScripts)
    const s = state(p), args = submitArgs(f.root, s, batch, BURST_HOSTS[0])
    expect(jobName(p, batch)).toBe(`sl-${p.commit.slice(0, 20)}-bursts`)
    expect(args).toContain('--exclusive'); expect(args).not.toContain('--secret')
    for (const [key, value] of [['--cpus', '5'], ['--memory', '2g'], ['--disk', '20g'], ['--out-max', '1g'], ['--timeout', '343m']])
      expect(args[args.indexOf(key!) + 1]).toBe(value!)
    expect(args).toContain(`SCHED_DEADLINE_S=${timeout.deadlineSeconds}`)
    expect(args.slice(args.indexOf('--') + 1)).toEqual(batch.scripts)
    expectHeavyContents(p, f.archived.matrix)
    assertNoLeak({ p, args })
  })

  test.each(['delete', 'repeat', 'move-outside', 'duplicate-outside', 'ack-before-burst', 'bootstrap-repeat', 'forged-part'])
    ('coverage refuses %s in the single full batch', damage => {
      const p = plan(), batch = p.jobs.find(j => j.part === 'bursts')!
      expect(batch.scripts.map(ci.fileNameNumber)).toEqual(BATCH_NUMBERS)
      const ack = batch.scripts.at(-1)!
      if (damage === 'delete') batch.scripts.pop()
      if (damage === 'repeat') batch.scripts.push(ack)
      if (damage === 'move-outside') { batch.scripts.pop(); p.otherLanes.exclusive.push(ack) }
      if (damage === 'duplicate-outside') p.otherLanes.lane1.push(ack)
      if (damage === 'ack-before-burst') { batch.scripts.pop(); batch.scripts.splice(1, 0, ack) }
      if (damage === 'bootstrap-repeat') batch.scripts.splice(2, 0, batch.scripts[0]!)
      if (damage === 'forged-part') batch.part = 'heavy'
      expect(() => assertCoverage(p, modules)).toThrow()
    })

  test.each(['shared-per-host', undefined] as const)('submitArgs and runJobs refuse timing policy %s before submitting', async isolation => {
    const s = state(), output = scratch(), calls: string[] = []
    s.burstIsolation = isolation
    expect(() => submitArgs(output, s, s.plan.jobs[0]!, BURST_HOSTS[0])).toThrow()
    await expectRejectionToThrow(runJobs(output, s, forbiddenScheduler(calls), () => {}))
    expect(calls).toEqual([])
    expect(s.jobs).toEqual({})
  })

  test.each([true, false])('driver refuses shared timing policy in dryRun=%s with no timing submission', async dry => {
    const f = await candidateFixture()
    const result = await withRefusalLatest(() => capturedDriver(f.output, () => f.driver.runSchedLanes(
      [f.commit, '--output', f.output, '--parts', 'bursts', ...(dry ? ['--dry-run'] : [])], { scheduler: f.scheduler, burstIsolation: 'shared-per-host' })))
    expect(result.code).toBe(2)
    expect(result.stdout).toContain('FAIL')
    expect(result.stdout).toMatch(/exclusive|timing|isolation/i)
    expect(result.stdout).not.toContain('DRY-RUN')
    expect(f.calls).toEqual([])
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each(['shared-per-host', undefined] as const)('resume refuses saved timing policy %s without resubmission', async isolation => {
    const f = await completeDriverFixture()
    f.s.burstIsolation = isolation
    saveJson(join(f.root, 'jobs.json'), f.s)
    const before = readFileSync(join(f.root, 'jobs.json'))
    // Match the base kit's implicit policy when it is absent, so a generic
    // configured/recorded mismatch cannot make this refusal test pass early.
    const result = await capturedDriver(f.root, () => runSchedLanes([f.commit, '--output', f.root, '--resume'], { ...f.deps, burstIsolation: isolation ?? 'shared-per-host' }))
    expect(result.code).toBe(2)
    expect(f.calls).not.toContain('submit'); expect(f.calls).not.toContain('wait')
    expect(f.calls).not.toContain('collect')
    expect(readFileSync(join(f.root, 'jobs.json'))).toEqual(before)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each([['48', '44'], ['31'], ['31', '44'], ['44', '31'], ['44'], BATCH_NUMBERS.slice(1).reverse().map(String)].map(selectors => ({ selectors })))('selection $selectors creates exactly one canonical exclusive selected batch', ({ selectors }) => {
    const full = plan(), selected = selectedPlan({ scripts: selectors }, full), job = selectedBurst(selected)
    const numbers = [...selectors.map(Number).filter(n => n !== 31).sort((a, b) => a - b), ...(selectors.includes('31') ? [31] : [])]
    expect(job.key).toBe('sel-bursts')
    expect(job.scripts.map(ci.fileNameNumber)).toEqual([1, ...numbers])
    expect(selected.selection!.scripts).toEqual(job.scripts.slice(1))
    expect(selected.jobs).toEqual(full.jobs)
    expect(selectJobs(selected)).toEqual([job])
    expect(selectedPlan({ scripts: [...job.scripts.slice(1)].reverse() }, full)).toEqual(selected)
    const seconds = batchSeconds(repo, job.scripts), timeout = jobTimeout(seconds, ci)
    expect(job.expectedSeconds).toBe(seconds)
    expect(job.deadlineSeconds).toBe(timeout.deadlineSeconds); expect(job.timeoutMinutes).toBe(timeout.timeoutMinutes)
    const s = newState(selected, 'tree', {}), args = submitArgs(scratch(), s, job, BURST_HOSTS[0])
    expect(s.canaries[job.key]).toMatch(/^[a-f0-9]{32}$/)
    expect(job.cpus).toBe(5); expect(args).toContain('--exclusive'); expect(args).not.toContain('--secret')
    expect(args.slice(args.indexOf('--') + 1)).toEqual(job.scripts)
    expect(() => planApi.assertSelection(selected, modules)).not.toThrow()
    assertNoLeak({ selected, args })
  })

  test.each(['missing-ack-protocol', 'failed-ack', 'notrun-ack', 'unfinished-ack', 'failed-ack-file', 'notrun-ack-file', 'unfinished-ack-file', 'missing-ack-log', 'missing-middle', 'extra-result', 'duplicate-result', 'truncated-export', 'exclusive-false', 'exclusive-unknown'])
    ('merge refuses %s despite successful batch summaries', damage => {
      const p = plan(), batch = p.jobs.find(j => j.part === 'bursts')!
      expect(batch.scripts.map(ci.fileNameNumber)).toEqual(BATCH_NUMBERS)
      const output = scratch(), rows = evidence(p, output), row = rows.find(e => e.key === batch.key)!
      const dir = join(output, 'jobs', batch.key, 'out/runner/shard-1'), ack = batch.scripts.at(-1)!, middle = batch.scripts[8]!
      expect(mergeVerdict(output, p, rows, modules, goodCollab, identity(p)).outcome).toBe('PASS')
      if (damage === 'missing-ack-protocol') row.runLog = row.runLog!.replace(`SCHED-LANES-SCRIPT ${ack} pass 3\n`, '')
      if (['failed-ack', 'notrun-ack', 'unfinished-ack'].includes(damage)) {
        const outcome = damage === 'failed-ack' ? 'fail 3' : damage === 'notrun-ack' ? 'notrun - dependency:fixture' : 'unfinished -'
        row.runLog = row.runLog!.replace(`SCHED-LANES-SCRIPT ${ack} pass 3`, `SCHED-LANES-SCRIPT ${ack} ${outcome}`)
      }
      if (damage === 'missing-ack-log') rmSync(join(dir, ack + '.log'))
      if (['failed-ack-file', 'notrun-ack-file', 'unfinished-ack-file'].includes(damage)) {
        const replacement = damage === 'failed-ack-file' ? `end ${ack} fail 3.000\n`
          : damage === 'notrun-ack-file' ? `notrun ${ack} dependency:fixture\n` : ''
        writeFileSync(join(dir, 'result.txt'), readFileSync(join(dir, 'result.txt'), 'utf8').replace(`end ${ack} pass 3.000\n`, replacement))
      }
      if (damage === 'missing-middle') row.runLog = row.runLog!.replace(`SCHED-LANES-SCRIPT ${middle} pass 3\n`, '')
      if (damage === 'extra-result') row.runLog += 'SCHED-LANES-SCRIPT test-999-extra.sh pass 3\n'
      if (damage === 'duplicate-result') row.runLog += `SCHED-LANES-SCRIPT ${middle} pass 3\n`
      if (damage === 'truncated-export') writeFileSync(join(dir, 'result.txt'), readFileSync(join(dir, 'result.txt'), 'utf8').replace(`end ${ack} pass 3.000\n`, ''))
      if (damage === 'exclusive-false') row.status!.exclusive = false
      if (damage === 'exclusive-unknown') delete row.status!.exclusive
      const verdict = mergeVerdict(output, p, rows, modules, goodCollab, identity(p))
      expect(verdict.parts.bursts).toBe('FAIL'); expect(verdict.outcome).toBe('FAIL')
      assertNoLeak(verdict)
    })

  test('selected batch preserves its canary and lost-submit intent without a second submit', async () => {
    const p = selectedPlan({ scripts: ['31', '48', '44'] }), s = newState(p, 'tree', {}), output = scratch()
    s.latestChecked = true
    const batch = selectedBurst(p), canary = s.canaries[batch.key], calls: string[][] = []
    const scheduler: Scheduler = {
      ...forbiddenScheduler([]),
      async list() { return { jobs: [] } },
      async submit(args) { calls.push(args); throw new Error('lost selected batch reply') },
    }
    const save = () => saveJson(join(output, 'jobs.json'), s)
    await expectRejectionToThrow(runJobs(output, s, scheduler, save), 'lost selected batch reply')
    const saved: RunState = JSON.parse(readFileSync(join(output, 'jobs.json'), 'utf8'))
    expect(saved.jobs[batch.key]!.phase).toBe('submitting')
    expect(saved.canaries[batch.key]).toBe(canary)
    await expectRejectionToThrow(runJobs(output, saved, scheduler, () => {}), 'Unconfirmed submission')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain(`SCHED_CANARY=${canary}`)
    assertNoLeak({ saved, calls })
  })
})

describe('b.4uo TR-2 submission boundary matrix', () => {
  const cases: { label: string; script?: number; cpus?: number; disguised?: boolean }[] = [
    { label: 'valid full batch with ordinary heavy first' },
    { label: 'CPU 4 with ordinary heavy first', cpus: 4 },
    { label: 'CPU 6 with ordinary heavy first', cpus: 6 },
    { label: 'valid selected burst', script: 44 },
    { label: 'burst disguised as heavy', script: 44, disguised: true },
    { label: 'valid selected ACK', script: 31 },
    { label: 'ACK disguised as heavy', script: 31, disguised: true },
  ]

  function fixture(input: typeof cases[number]) {
    const p = input.script === undefined ? plan() : selectedPlan({ scripts: [String(input.script)] })
    const ordinary = p.jobs.find(job => job.matrix)!
    // The full-plan cases deliberately put ordinary work before timing work:
    // preflight must validate everything before saving even the first intent.
    p.jobs = [ordinary, ...p.jobs.filter(job => job !== ordinary)]
    expect(() => assertCoverage(p, modules)).not.toThrow()
    expect(() => planApi.assertSelection(p, modules)).not.toThrow()
    const s = state(p), output = scratch()
    s.burstIsolation = 'exclusive-serial'
    const target = input.script === undefined ? p.jobs.find(job => job.part === 'bursts')! : selectedBurst(p)
    expect(s.latestChecked).toBe(true)
    expect(s.canaries[target.key]).toMatch(/^[a-f0-9]{32}$/)
    if (input.cpus !== undefined) target.cpus = input.cpus
    if (input.disguised) {
      target.part = 'heavy'
      // Keep a real complete matrix, so bypassing workload classification
      // reaches valid heavy argv/execution rather than an absent-matrix error.
      target.matrix = structuredClone(ordinary.matrix!)
    }
    const jobs = selectJobs(p), calls: string[] = [], submitted: string[][] = [], statuses = new Map<string, Status>()
    const scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit(args) {
        calls.push('submit'); submitted.push(args)
        const job = jobs.find(job => args.includes(jobName(p, job)))!
        expect(job).toBeDefined()
        const id = `boundary-${submitted.length}`
        statuses.set(id, { id, state: 'queued', terminal: false, exit_code: null,
          name: jobName(p, job), context_dir: jobContext(output, job), memory: job.memory, cpus: job.cpus,
          network: job.network, cgroups: job.cgroups, exclusive: args.includes('--exclusive'),
          requested_host: null, remote_host: s.hosts[0]! })
        return id
      },
      async status(id) { calls.push('status'); return statuses.get(id)! },
      async wait(ids) {
        calls.push('wait')
        for (const id of ids) Object.assign(statuses.get(id)!, { terminal: true, state: 'succeeded', exit_code: 0 })
      },
    }
    const path = join(output, 'jobs.json')
    saveJson(path, s)
    const beforeState = JSON.stringify(s), beforeFile = readFileSync(path), saves: string[] = []
    const save = () => { saves.push(JSON.stringify(s.jobs)); saveJson(path, s) }
    return { s, output, target, jobs, calls, submitted, scheduler, saves, save, path, beforeState, beforeFile }
  }

  for (const entry of ['submitArgs', 'runJobs'] as const) {
    test.each(cases)(entry + ': $label', async input => {
      const f = fixture(input), refused = input.cpus !== undefined || input.disguised === true
      const reason = 'Lane job must run test-1 then one or more scripts'
      if (entry === 'submitArgs') {
        if (refused) expect(() => submitArgs(f.output, f.s, f.target, null)).toThrow(reason)
        else {
          const args = submitArgs(f.output, f.s, f.target, null)
          expect(args).toContain('--exclusive')
          expect(args[args.indexOf('--cpus') + 1]).toBe('5')
          expect(args.slice(args.indexOf('--') + 1)).toEqual(f.target.scripts)
          assertNoLeak(args)
        }
      } else if (refused) await expectRejectionToThrow(runJobs(f.output, f.s, f.scheduler, f.save), reason)
      else {
        await runJobs(f.output, f.s, f.scheduler, f.save)
        expect(f.submitted).toHaveLength(f.jobs.length)
        expect(f.submitted.filter(args => args.includes('--exclusive'))).toHaveLength(1)
        if (input.script === undefined) expect(f.submitted[0]).not.toContain('--exclusive')
        expect(f.s.jobs[f.target.key]!.phase).toBe('submitted')
        expect(f.saves.length).toBeGreaterThan(0)
      }
      if (refused || entry === 'submitArgs') {
        expect(f.calls).toEqual([]); expect(f.submitted).toEqual([]); expect(f.saves).toEqual([])
        expect(f.s.jobs).toEqual({})
        expect(JSON.stringify(f.s)).toBe(f.beforeState)
        expect(readFileSync(f.path).equals(f.beforeFile)).toBe(true)
      }
      assertNoLeak({ state: f.s, saved: writtenFile(f.path), submitted: f.submitted })
    })
  }
})

describe('scheduler plan and options', () => {
  test('burst hosts exclude the dedicated Codex host', () => {
    expect([...BURST_HOSTS]).not.toContain(CODEX_HOST)
  })
  test('new runs persist exclusive-per-host; exclusive aliases keep batch isolation and placement options', () => {
    const p = plan(), fresh = newState(p, 'tree', {})
    expect(BURST_ISOLATION).toBe('exclusive-per-host')
    expect(BURST_PARALLEL_LIMIT).toBe(1)
    expect(BURST_PARALLEL_LIMIT).toBeLessThanOrEqual(BURST_HOSTS.length)
    expect(BURST_HOST_MUTEX).toBeNull()
    expect(fresh.burstIsolation).toBe(BURST_ISOLATION)
    const freshPath = join(scratch(), 'jobs.json'); saveJson(freshPath, fresh)
    expect(JSON.parse(readFileSync(freshPath, 'utf8')).burstIsolation).toBe(BURST_ISOLATION)
    const root = scratch(), s = state(p), burst = p.jobs[0]!, heavy = p.jobs.find(j => j.matrix)!
    const sharedArgs = submitArgs(root, s, burst, BURST_HOSTS[0]), heavyArgs = submitArgs(root, s, heavy, null)
    expect(sharedArgs).toContain('--exclusive'); expect(heavyArgs).not.toContain('--exclusive')
    const withoutPlacement = (args: string[]) => args.filter((arg, i) => arg !== '--exclusive' && arg !== '--host' && args[i - 1] !== '--host')
    for (const isolation of ISOLATIONS) {
      s.burstIsolation = isolation
      const unpinned = isolation === 'exclusive-serial' || isolation === 'exclusive-parallel'
      const args = submitArgs(root, s, burst, unpinned ? null : BURST_HOSTS[0])
      expect(args.includes('--exclusive')).toBe(true)
      expect(args.includes('--host')).toBe(!unpinned)
      expect(args).not.toContain('--host-mutex'); expect(args).not.toContain('--secret')
      expect(withoutPlacement(args)).toEqual(withoutPlacement(sharedArgs))
      expect(submitArgs(root, s, heavy, null)).toEqual(heavyArgs)
      saveJson(join(root, 'jobs.json'), s)
      expect(JSON.parse(readFileSync(join(root, 'jobs.json'), 'utf8')).burstIsolation).toBe(isolation)
      s.mutex = 'burst'
      const withMutex = submitArgs(root, s, burst, null)
      expect(withMutex).toContain('--host-mutex'); expect(withMutex).toContain('burst'); expect(withMutex).not.toContain('--host')
      expect(withMutex.includes('--exclusive')).toBe(true)
      s.mutex = null
    }
    for (const isolation of UNPINNED_ISOLATIONS) {
      s.burstIsolation = isolation
      expect(() => submitArgs(root, s, burst, BURST_HOSTS[0])).toThrow('cannot request a host')
    }
    expect(recordedIsolation({})).toBe('shared-per-host')
    expect(() => recordedIsolation({ burstIsolation: 'invalid' as BurstIsolation })).toThrow('Invalid burst isolation mode')
  })
  test('exact commit inventory, container shapes, partition and measured timeouts', () => {
    const p = plan()
    expect(p.jobs.filter(j => j.part === 'bursts')).toHaveLength(1)
    expect(p.jobs.filter(j => j.part === 'codex' && !j.codex).map(j => [j.key, j.scripts])).toEqual([
      ['test-41', ['test-1-install-startup.sh', 'test-41-fmk-real-codex.sh']],
      ['test-78', ['test-1-install-startup.sh', 'test-78-fmk-real-codex-bot.sh']],
    ])
    expect(p.jobs.filter(j => j.executor === 'scheduler').every(j => !j.scripts.includes('test-78-fmk-real-codex-bot.sh'))).toBe(true)
    expectHeavyContents(p, matrix)
    const upgrade = 'test-75-fmk-agent-delivery-upgrade.sh'
    expect(p.otherLanes.local).toEqual([upgrade])
    expect(p.otherLanes.lane1).not.toContain(upgrade)
    expect(p.otherLanes.lane1.map(ci.fileNameNumber)).toEqual([
      2, 3, 4, 0, 5, 6, 7, 8, 9, 10, 12, 14, 15, 16, 17, 18, 19, 20, 21, 22,
      23, 24, 25, 26, 27, 28, 29, 30, 42, 43, 46, 49, 50, 65, 66, 67, 68, 69, 70, 72, 73, 74, 76, 77,
    ])
    expect(p.otherLanes.lane2a.map(ci.fileNameNumber)).toEqual([13, 32, 33, 34, 35, 36, 37, 38, 39, 40, 47, 71])
    expect(p.otherLanes.exclusive).toEqual([])
    const integration = ci.sortCanonical(readdirSync(join(repo, 'tests/integration'))
      .filter(file => ci.SCRIPT_FILE_NAME_PATTERN.test(file) && ci.fileNameNumber(file) !== 1))
    expect(p.integrationScripts).toEqual(integration)
    const partition = [...Object.values(p.otherLanes).flat(), ...p.jobs.filter(j => !j.matrix && !j.codex).flatMap(j => j.scripts.slice(1))]
    expect(ci.sortCanonical(partition)).toEqual(integration)
    expect(p.jobs).toHaveLength(7)
    expect(p.jobs.some(j => j.scripts.includes(upgrade))).toBe(false)
    expect(() => assertCoverage(p, modules)).not.toThrow()
    for (const job of p.jobs.filter(j => !j.matrix && !j.codex)) expect(job.timeoutMinutes * 60 - job.deadlineSeconds).toBeGreaterThanOrEqual(600)
  })
  test('coverage refuses missing, extra, duplicate, overlap and same-size heavy substitutions', () => {
    const change: ((p: Plan) => void)[] = [
      p => { p.jobs.pop() }, p => { p.jobs.push(p.jobs[0]!) }, p => { p.jobs[0]!.scripts[1] = p.jobs[1]!.scripts[1]! },
      p => { p.jobs[0]!.part = 'codex' },
      p => { p.otherLanes.lane1.push(p.jobs[0]!.scripts[1]!) },
      p => { p.jobs.find(j => j.matrix)!.matrix!.invocations[0]!.trial = 2 },
    ]
    for (const mutate of change) { const p = plan(); mutate(p); expect(() => assertCoverage(p, modules)).toThrow() }
  })
  test.each([
    ['missing Local field', (p: Plan) => { delete (p.otherLanes as Partial<Plan['otherLanes']>).local }, 'Local lane coverage drift'],
    ['missing Local entry', (p: Plan) => { p.otherLanes.local = [] }, 'Local lane coverage drift'],
    ['duplicate Local entry', (p: Plan) => { p.otherLanes.local.push(p.otherLanes.local[0]!) }, 'Local lane coverage drift'],
    ['Test 75 in Lane 1 and Local', (p: Plan) => { p.otherLanes.lane1.push(p.otherLanes.local[0]!) }, 'Lane overlap'],
    ['Test 75 moved back to Lane 1', (p: Plan) => { p.otherLanes.lane1.push(...p.otherLanes.local); p.otherLanes.local = [] }, 'Local lane coverage drift'],
    ['extra Local entry', (p: Plan) => { p.otherLanes.local.push(p.otherLanes.lane1[0]!) }, 'Local lane coverage drift'],
    ['missing Lane 1 entry', (p: Plan) => { p.otherLanes.lane1.pop() }, 'Integration lane coverage drift'],
    ['extra Lane 1 entry', (p: Plan) => { p.otherLanes.lane1.push('test-999-fixture.sh') }, 'Integration lane coverage drift'],
    ['duplicate saved inventory entry', (p: Plan) => { p.integrationScripts.push(p.integrationScripts[0]!) }, 'Integration lane coverage drift'],
    ['missing saved inventory', (p: Plan) => { delete (p as Partial<Plan>).integrationScripts }, 'Integration lane coverage drift'],
  ] as const)('saved coverage refuses %s', (_name, mutate, reason) => {
    // Round-trip the saved Plan so this guard is independent of makePlan's check.
    const p: Plan = JSON.parse(JSON.stringify(plan()))
    expect(() => assertCoverage(p, modules)).not.toThrow()
    mutate(p)
    expectGateRefusal(() => assertCoverage(p, modules), reason)
    assertNoLeak(p)
  })
  test('archived Test 75 is classified by number without changing earlier lanes or jobs', async () => {
    const f = await gateArchive(NINE_GATE_COMMIT), before = makePlan(f.tree, f.archived, f.inputs)
    expect(before.otherLanes.local).toEqual([])
    const upgrade = 'test-75-fixture-upgrade.sh'
    writeFileSync(join(f.tree, 'tests/integration', upgrade), '#!/bin/sh\n# ci-requires: test-1\nexit 0\n')
    const after = makePlan(f.tree, f.archived, f.inputs)
    expect(after.otherLanes).toEqual({ ...before.otherLanes, local: [upgrade] })
    expect(after.integrationScripts).toEqual(f.archived.ci.sortCanonical([...before.integrationScripts, upgrade]))
    expect(after.jobs).toEqual(before.jobs)
    expect(() => assertCoverage(after, f.archived)).not.toThrow()
    assertNoLeak({ before, after })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('strict SHA and part selection; scheduler-only subsets remain incomplete', () => {
    for (const value of ['HEAD', 'abcd', sha + '\n', 'z'.repeat(40)]) expect(() => fullCommit(value)).toThrow()
    expect(parseArgs([sha, '--output', '/tmp/fixture', '--parts', 'bursts,heavy']).parts).toEqual(['bursts', 'heavy'])
    expect(selectedParts()).toEqual([...PARTS])
    for (const value of ['heavy,heavy', '', 'invalid']) expect(() => selectedParts(value)).toThrow()
    expect(jobTimeout(129, ci)).toEqual({ timeoutMinutes: 40, deadlineSeconds: 1800 })
    expect(jobTimeout(1212, ci)).toEqual({ timeoutMinutes: 66, deadlineSeconds: 3324 })
    expect(() => jobTimeout(NaN, ci)).toThrow()
  })
  test.each(ISOLATIONS)('%s: every scheduler job declares its bot, including secrets, and keeps committed caps', isolation => {
    const s = state(), output = '/tmp/output'
    s.burstIsolation = isolation
    const unpinned = isolation === 'exclusive-parallel' || isolation === 'exclusive-serial'
    for (const j of s.plan.jobs.filter(j => j.executor === 'scheduler')) {
      const argv = submitArgs(output, s, j, unpinned ? null : BURST_HOSTS[0])
      const option = (key: string) => argv[argv.indexOf(key) + 1]
      expect(option('--channel')).toBe('C0B1ZJJLJ9M'); expect(option('--notify')).toBe('all'); expect(option('--bot')).toBe('horde_dev_claude_slack_channel_bots')
      expect(argv.filter(arg => arg === '--bot')).toHaveLength(1)
      if (argv.includes('--secret')) {
        expect(argv).toContain('--bot'); expect(option('--bot')).toBe('horde_dev_claude_slack_channel_bots')
      }
      expect(option('--memory')).toBe('2g')
      expect(option('--cpus')).toBe(j.part === 'bursts' ? '5' : '2')
      expect(option('--network')).toBe(j.part === 'bursts' ? 'off' : 'on')
      expect(option('--cgroups')).toBe(j.part === 'bursts' ? 'writable' : 'readonly')
      expect(option('--disk')).toBe('20g')
      expect(argv.some(a => a.startsWith('ANTHROPIC_'))).toBe(false)
      if (j.part === 'bursts') {
        expect(argv).not.toContain('--secret'); expect(argv).not.toContain('--host-mutex')
        if (unpinned) expect(argv).not.toContain('--host')
        else expect(option('--host')).toBe(BURST_HOSTS[0])
        expect(argv.includes('--exclusive')).toBe(true)
        expect(argv).toContain('SCHED_PIDS_LIMIT=2048')
        expect(argv).toContain(`SCHED_DEADLINE_S=${j.deadlineSeconds}`)
        expect(option('--timeout')).toBe(j.timeoutMinutes % 60 === 0 ? `${j.timeoutMinutes / 60}h` : `${j.timeoutMinutes}m`)
      }
      if (j.matrix) { expect(option('--secret')).toBe('env:ANTHROPIC_API_KEY:CI_ANTHROPIC_API_KEY'); expect(option('--timeout')).toBe('3h') }
      if (j.matrix?.runtimeLatest) expect(argv).toContain('SCHED_RUNTIME_LATEST=2.1.999')
    }
    s.mutex = 'burst'
    const argv = submitArgs(output, s, s.plan.jobs[0]!, null)
    expect(argv).toContain('--host-mutex'); expect(argv).toContain('burst'); expect(argv).not.toContain('--host')
  })
})

describe('submit-once host lanes', () => {
  function fake(s: RunState, output: string) {
    const statuses = new Map<string, Status>(), hosts = new Map<string, string>(), submissions: string[][] = []
    let failWait = false, next = 0
    const scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit(args) {
        const id = `j${next++}`, option = (key: string) => args[args.indexOf(key) + 1]!
        const host = args.includes('--host') ? option('--host') : undefined
        if (host) { expect([...hosts.values()]).not.toContain(host); hosts.set(id, host) }
        submissions.push(args)
        statuses.set(id, { id, terminal: false, state: 'queued', exclusive: args.includes('--exclusive'), exit_code: null, memory: 0, cpus: 0, network: '', cgroups: '', name: option('--name'), context_dir: option('--context'), requested_host: host, remote_host: host ? host + '.ov-agent-farm.svc.cluster.local' : undefined })
        return id
      },
      async status(id) { return statuses.get(id)! },
      async wait(ids) {
        if (failWait) { failWait = false; throw new Error('interrupted wait') }
        // End one job only: other hosts must retain their slots.
        const id = ids[0]!, status = statuses.get(id)!
        status.remote_host ??= BURST_HOSTS[Number(id.slice(1)) % BURST_HOSTS.length] + '.ov-agent-farm.svc.cluster.local'
        status.terminal = true; status.state = 'succeeded'; status.exit_code = 0; hosts.delete(id)
      },
    }
    return { scheduler, submissions, statuses, interrupt: () => { failWait = true } }
  }
  test.each(['queued', 'building', 'running', 'future-state', 'bursts-only'])('b.van waits for the bot\'s other exclusive job (%s) while ordinary jobs proceed', async mode => {
    const s = state(), output = scratch(), f = fake(s, output)
    if (mode === 'bursts-only') s.plan.parts = ['bursts']
    const other = { id: 'jOTHER', name: 'another-kit-timing', bot: BOT, exclusive: true, state: (mode === 'bursts-only' ? 'queued' : mode) as string }
    f.scheduler.list = async () => ({ jobs: [other] })
    const submit = f.scheduler.submit, wait = f.scheduler.wait
    const events: string[] = [], waits: string[][] = []
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
      f.scheduler.submit = async args => {
        if (args.includes('--exclusive')) events.push(`exclusive submit after ${other.state}`)
        return submit(args)
      }
      f.scheduler.wait = async ids => {
        waits.push([...ids])
        if (other.state !== 'succeeded') {
          expect(f.submissions.filter(args => !args.includes('--exclusive'))).toHaveLength(mode === 'bursts-only' ? 0 : 3)
          expect(ids).toContain(other.id)
          other.state = 'succeeded'
        } else await wait(ids)
      }
      await runJobs(output, s, f.scheduler, () => {})
      expect(events).toEqual(['exclusive submit after succeeded'])
      expect(waits[0]).toContain(other.id)
      expect(log.mock.calls.flat().join('\n')).toContain(`${other.id} ${other.name}`)
      expect(log.mock.calls.flat().join('\n')).toContain(jobName(s.plan, s.plan.jobs[0]!))
    } finally { log.mockRestore() }
  })
  test.each(['failure', 'not-json', 'missing-jobs', 'bad-row', 'unreadable-records', 'unreadable-null', 'unreadable-object', 'unreadable-string'])('b.van list %s prevents exclusive submission and names --resume', async mode => {
    const s = state(), output = scratch(), f = fake(s, output)
    f.scheduler.list = async () => {
      if (mode === 'failure') throw new Error('list unavailable')
      if (mode.startsWith('unreadable-')) return { jobs: [], unreadable: mode === 'unreadable-records'
        ? [{ id: 'jOTHER', error: 'private-record-error-bvan' }] : mode === 'unreadable-null' ? null : mode === 'unreadable-object' ? {} : 'invalid' }
      return mode === 'not-json' ? 'not json' : mode === 'missing-jobs' ? {} : { jobs: [null] }
    }
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => {}), '--resume')
    expect(f.submissions.some(args => args.includes('--exclusive'))).toBe(false)
    expect(s.jobs[s.plan.jobs[0]!.key]).toBeUndefined()
  })
  test('b.van ignores other bots, ordinary jobs and terminal states; recorded batches resume without a new list or submit', async () => {
    const s = state(), output = scratch(), f = fake(s, output)
    const row = { id: 'jOTHER', name: 'other', bot: BOT, exclusive: true, state: 'running' }
    f.scheduler.list = async () => ({ unreadable: [], jobs: [
      { ...row, bot: 'another_bot' }, { ...row, exclusive: false },
      ...['succeeded', 'failed', 'out-of-memory', 'timed-out', 'disk-exceeded', 'cancelled', 'build-failed', 'rejected', 'infrastructure-error'].map(state => ({ ...row, state })),
    ] })
    f.interrupt()
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => {}), 'interrupted')
    expect(f.submissions.filter(args => args.includes('--exclusive'))).toHaveLength(1)
    f.scheduler.list = async () => { throw new Error('must not list for an already recorded batch') }
    await runJobs(output, s, f.scheduler, () => {})
    expect(f.submissions.filter(args => args.includes('--exclusive'))).toHaveLength(1)
  })
  test('default burst submission pins an exclusive batch to a configured burst host', async () => {
    const p = { ...plan(), parts: ['bursts'] as Plan['parts'] }, s = newState(p, 'tree', {})
    s.latestChecked = true
    const output = scratch(), f = fake(s, output)
    await runJobs(output, s, f.scheduler, () => {})
    expect(f.submissions).toHaveLength(1)
    const args = f.submissions[0]!
    expect(args).toContain('--exclusive')
    expect(args).toContain('--host')
    expect(BURST_HOSTS.some(host => host === args[args.indexOf('--host') + 1])).toBe(true)
    expect(args).not.toContain('--host-mutex')
    assertNoLeak(f.submissions)
  })
  test.each(UNPINNED_ISOLATIONS)('%s bounds queued and running bursts across partial waits and resume while heavy jobs run alongside', async isolation => {
    let s = state()
    const output = scratch(), f = fake(s, output), limit = isolation === 'exclusive-serial' ? 1 : BURST_PARALLEL_LIMIT
    s.burstIsolation = isolation
    const burstNames = new Set(s.plan.jobs.filter(j => j.part === 'bursts').map(j => jobName(s.plan, j)))
    const save = () => saveJson(join(output, 'jobs.json'), s)
    const originalSubmit = f.scheduler.submit, originalWait = f.scheduler.wait
    let peak = 0, heldWaits = 0, refilledWithPeer = false
    const initialIds = new Set<string>()
    f.scheduler.submit = async args => {
      const id = await originalSubmit(args)
      const active = [...f.statuses.values()].filter(row => burstNames.has(row.name) && !row.terminal)
      peak = Math.max(peak, active.length); expect(active.length).toBeLessThanOrEqual(limit)
      if (burstNames.has(f.statuses.get(id)!.name) && !initialIds.has(id) && active.some(row => initialIds.has(row.id))) refilledWithPeer = true
      return id
    }
    f.interrupt()
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, save), 'interrupted')
    expect(f.submissions).toHaveLength(limit + 3) // burst slots and all three non-exclusive heavy jobs
    expect(f.submissions.filter(args => !args.includes('--exclusive'))).toHaveLength(3)
    s = JSON.parse(readFileSync(join(output, 'jobs.json'), 'utf8'))
    const first = s.jobs[s.plan.jobs[0]!.key]!
    for (const row of f.statuses.values()) if (burstNames.has(row.name)) initialIds.add(row.id)
    expect(first.host).toBeNull()
    expect(f.statuses.get(first.id!)!.state).toBe('queued')
    f.scheduler.wait = async ids => {
      if (heldWaits++ < 2) {
        expect(f.submissions).toHaveLength(limit + 3)
        const row = f.statuses.get(first.id!)!
        if (heldWaits === 2) { row.state = 'running'; row.remote_host = BURST_HOSTS[1] + '.example.invalid' }
        return
      }
      await originalWait(ids)
    }
    await runJobs(output, s, f.scheduler, save)
    expect(peak).toBe(limit); expect(f.submissions).toHaveLength(4)
    expect(refilledWithPeer).toBe(false)
    expect(first.host).toBe(BURST_HOSTS[1])
    const saved = readFileSync(join(output, 'jobs.json'), 'utf8'), records: RunState = JSON.parse(saved)
    expect(records.burstIsolation).toBe(isolation)
    for (const job of s.plan.jobs.filter(j => j.part === 'bursts')) {
      const record = records.jobs[job.key]!, status = f.statuses.get(record.id!)!
      expect(record.host).toBe(status.remote_host!.split('.')[0])
      expect(BURST_HOSTS.some(host => host === record.host)).toBe(true)
      expect(status.exclusive).toBe(true); expect(status.requested_host).toBeUndefined()
    }
    await runJobs(output, s, f.scheduler, save)
    expect(f.submissions).toHaveLength(4); expect(readFileSync(join(output, 'jobs.json'), 'utf8')).toBe(saved)
    assertNoLeak({ records: writtenFile(join(output, 'jobs.json')), submissions: f.submissions })
  })
  test.each(UNPINNED_ISOLATIONS)('%s keeps lost intents and unconfirmed stops; terminal build failure releases the slot', async isolation => {
    for (const mode of ['intent', 'unconfirmed-stop', 'build-failed']) {
      const s = state(), output = scratch(), f = fake(s, output)
      s.burstIsolation = isolation
      const limit = isolation === 'exclusive-serial' ? 1 : BURST_PARALLEL_LIMIT
      const save = () => saveJson(join(output, 'jobs.json'), s)
      if (mode === 'intent') {
        const submit = f.scheduler.submit
        f.scheduler.submit = async args => {
          const id = await submit(args)
          if (f.submissions.length === limit) throw new Error('lost reply')
          return id
        }
        await expectRejectionToThrow(runJobs(output, s, f.scheduler, save), 'lost reply')
        const saved: RunState = JSON.parse(readFileSync(join(output, 'jobs.json'), 'utf8'))
        expect(Object.values(saved.jobs).filter(record => record.phase === 'submitting')).toHaveLength(1)
        await expectRejectionToThrow(runJobs(output, saved, f.scheduler, save), 'Unconfirmed submission')
        expect(f.submissions).toHaveLength(limit)
      } else {
        const wait = f.scheduler.wait
        f.scheduler.wait = async ids => {
          await wait(ids)
          const status = f.statuses.get(ids[0]!)!
          status.state = 'build-failed'; status.exit_code = null; status.build_exit_code = 22
          if (mode === 'unconfirmed-stop') status.reason = 'remote stop unconfirmed'
        }
        if (mode === 'unconfirmed-stop') {
          await expectRejectionToThrow(runJobs(output, s, f.scheduler, save), 'host lane remains held')
          const saved: RunState = JSON.parse(readFileSync(join(output, 'jobs.json'), 'utf8'))
          await expectRejectionToThrow(runJobs(output, saved, f.scheduler, save), 'host lane remains held')
          expect(f.submissions).toHaveLength(limit + 3)
        } else {
          await runJobs(output, s, f.scheduler, () => {})
          expect(f.submissions).toHaveLength(4)
        }
      }
    }
  })
  test.each(ISOLATIONS)('b.4uo %s refuses a forged second timing batch before any scheduler submit', async isolation => {
    const s = state(), output = scratch(), f = fake(s, output)
    s.burstIsolation = isolation
    const second = structuredClone(s.plan.jobs[0]!)
    second.key = 'forged-bursts'
    s.plan.jobs.push(second)
    s.canaries[second.key] = 'b'.repeat(32)
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => {}))
    expect(f.submissions).toEqual([])
  })
  test.each(['exclusive-per-host'] as const)('%s: one exclusive batch survives partial waits and resume; no second submits', async isolation => {
    const s = state(), output = scratch(), f = fake(s, output)
    s.burstIsolation = isolation
    let saves = 0
    f.interrupt()
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => { saves++ }), 'interrupted')
    expect(f.submissions).toHaveLength(4)
    expect(Object.values(s.jobs).every(r => r.phase === 'submitted' && r.id)).toBe(true)
    const firstStatus = f.statuses.values().next().value!
    firstStatus.remote_host = firstStatus.requested_host
    await runJobs(output, s, f.scheduler, () => { saves++ })
    expect(f.submissions).toHaveLength(4); expect(saves).toBe(8)
    await runJobs(output, s, f.scheduler, () => { saves++ })
    expect(f.submissions).toHaveLength(4)
  })
  test('lost submit reply keeps intent and refuses automatic retry on resume', async () => {
    const s = state(), output = scratch(), f = fake(s, output)
    f.scheduler.submit = async () => { throw new Error('lost reply') }
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => {}), 'lost reply')
    expect(Object.values(s.jobs)[0]?.phase).toBe('submitting')
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => {}), 'Unconfirmed submission')
  })
  test.each(['wrong-request', 'wrong-remote', 'similar-prefix', 'missing-request'])('host placement refuses %s', async bad => {
    const s = state(), output = scratch(), f = fake(s, output)
    f.interrupt()
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => {}), 'interrupted')
    const status = f.statuses.values().next().value!
    if (bad === 'wrong-request') status.requested_host = 'another-host'
    if (bad === 'missing-request') delete status.requested_host
    if (bad === 'wrong-remote') status.remote_host = 'another-host.example.invalid'
    if (bad === 'similar-prefix') status.remote_host = status.requested_host + '2.example.invalid'
    await expectRejectionToThrow(runJobs(output, s, f.scheduler, () => {}), 'Burst placed on a different host')
    expect(f.submissions).toHaveLength(4)
  })
  test('terminal build failure with no run exit frees its host lane', async () => {
    const s = state(), output = scratch(), f = fake(s, output), wait = f.scheduler.wait
    f.scheduler.wait = async ids => {
      await wait(ids)
      const status = f.statuses.get(ids[0]!)!
      status.state = 'build-failed'; status.exit_code = null; status.build_exit_code = 22
    }
    await runJobs(output, s, f.scheduler, () => {})
    expect(f.submissions).toHaveLength(4)
    expect([...f.statuses.values()].every(status => status.terminal && status.exit_code === null && status.build_exit_code === 22)).toBe(true)
  })
  test('pinned AD failure precedes every submit; success runs once across resume', async () => {
    const s = state(), output = scratch(), f = fake(s, output); s.latestChecked = false
    let checks = 0
    await expectRejectionToThrow(admitAndRun(output, repo, s, f.scheduler, () => {}, async () => { checks++; throw new Error('stale AD') }), 'stale AD')
    expect(f.submissions).toHaveLength(0)
    await admitAndRun(output, repo, s, f.scheduler, () => {}, async () => { checks++ })
    await admitAndRun(output, repo, s, f.scheduler, () => {}, async () => { throw new Error('second lookup') })
    expect(checks).toBe(2)
  })
})

describe('b.gwp pinned AD scheduler admission', () => {
  async function fixture(prerelease = false) {
    const tree = scratch(), f = makeAdLatestFixture({ prerelease })
    mkdirSync(join(tree, 'scripts/lib'), { recursive: true })
    mkdirSync(join(tree, 'docker'))
    writeFileSync(join(tree, 'docker/Dockerfile.test.base'), f.sources.dockerfile)
    writeFileSync(join(tree, 'package.json'), f.sources.packageJson)
    writeFileSync(join(tree, 'bun.lock'), f.sources.lockfile)
    // Retain the caller's dynamic import and the real check. Only its network
    // and clock are replaced, in this scratch tree's adapter module.
    const libPath = join(tree, 'scripts/lib/ad-latest.ts')
    writeFileSync(libPath, `
import { checkLatestAd as check, parseAdPins, formatAdCheckError } from ${JSON.stringify(join(repo, 'scripts/lib/ad-latest.ts'))}
import { makeAdLatestFixture } from ${JSON.stringify(join(repo, 'tests/test-helpers/ad-latest.ts'))}
import { createFakeClock } from ${JSON.stringify(join(repo, 'tests/test-helpers/fake-clock.ts'))}
export { parseAdPins, formatAdCheckError }
export const f = makeAdLatestFixture({ prerelease: ${prerelease} })
export const fetchReleasedAd = f.fetchAd
export const checkLatestAd = pins => check(pins, { fetchAd: f.fetchAd, clock: createFakeClock() })
`)
    const lib: { f: ReturnType<typeof makeAdLatestFixture> } = await import(libPath)
    return { tree, f: lib.f }
  }

  test.each([true, false])('admits pinned prerelease=%s while npm latest is older', async prerelease => {
    const { tree, f } = await fixture(prerelease)
    if (!prerelease) f.routes.set(f.latestUrls.release, { status: 200, body: adJson(f.release) })
    await strictLatestAd(tree)
    expect(f.requests.map(r => r.url)).toEqual([f.urls.release, f.urls.npm, f.urls.ref, f.urls.tag, f.urls.installer, f.urls.tarball])
    assertNoLeak({ requests: f.requests.map(r => r.url) })
  })

  test.each(['release', 'npm', 'pins'] as const)('%s mismatch names pinned AD admission and stops before submission', async key => {
    const { tree, f } = await fixture()
    if (key === 'pins') writeFileSync(join(tree, 'package.json'), f.sources.packageJson.replace(f.pins.clientVersion, AD_FIXTURE_OTHER_VERSION))
    else f.routes.set(f.urls[key], { status: 200, body: adJson(key === 'release'
      ? { ...f.release, tag_name: `v${AD_FIXTURE_OTHER_VERSION}` }
      : { ...f.npm, version: AD_FIXTURE_OTHER_VERSION }) })
    const s = state(), output = scratch(), calls: string[] = []
    s.latestChecked = false
    let caught: unknown
    try { await admitAndRun(output, tree, s, forbiddenScheduler(calls), () => {}) } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('Pinned AD admission: ' + (key === 'pins'
      ? 'PACKAGE_PIN_MISMATCH: pins' : key === 'release' ? 'METADATA_INVALID: github-release: tag_name' : 'METADATA_INVALID: npm-metadata: version'))
    expect(s.latestChecked).toBe(false)
    expect(calls).toEqual([])
    assertNoLeak(caught)
  })
})

describe('fail-closed merge', () => {
  test('final placement requires its persisted job mapping and delegates only in mutex mode', () => {
    const p = plan(), root = scratch(), rows = evidence(p, root), key = rows[0]!.key
    for (const bad of ['missing-record', 'different-id', 'unrecorded-host']) {
      const saved = identity(p)
      if (bad === 'missing-record') delete saved.jobs[key]
      if (bad === 'different-id') saved.jobs[key]!.id = 'different-id'
      if (bad === 'unrecorded-host') saved.jobs[key]!.host = 'unrecorded-host'
      expect(mergeVerdict(root, p, rows, modules, goodCollab, saved).parts.bursts).toBe('FAIL')
    }
    const saved = identity(p); saved.mutex = 'burst'
    for (const row of rows) {
      saved.jobs[row.key]!.host = null; row.status!.requested_host = null
      row.status!.remote_host = 'scheduler-selected.example.invalid'
    }
    const delegated = mergeVerdict(root, p, rows, modules, goodCollab, saved)
    expect(delegated.outcome).toBe('PASS')
    saved.mutex = null
    expect(mergeVerdict(root, p, rows, modules, goodCollab, saved).parts.bursts).toBe('FAIL')
    assertNoLeak(delegated)
  })
  test('full timing batch and unchanged heavy invocation records pass; every subset fails overall', () => {
    const p = plan(), output = scratch(), e = evidence(p, output)
    expect(mergeVerdict(output, p, e, modules, goodCollab, identity(p)).outcome).toBe('PASS')
    for (const parts of [selectedParts('bursts'), selectedParts('bursts,heavy'), selectedParts('heavy')]) {
      const subset = { ...p, parts }
      expect(mergeVerdict(output, subset, e.filter(x => parts.includes(p.jobs.find(j => j.key === x.key)!.part)), modules, goodCollab, identity(p)).outcome).toBe('FAIL')
    }
  })
  test.each(['timed-out', 'cancelled', 'infrastructure-error', 'build-failed', 'rejected', 'failed', 'out-of-memory', 'disk-exceeded', 'queued', 'missing'])('scheduler %s never passes', bad => {
    const p = plan(), output = scratch(), e = evidence(p, output)
    e[0]!.status!.state = bad
    expect(mergeVerdict(output, p, e, modules, goodCollab, identity(p)).outcome).toBe('FAIL')
  })
  test('resource, OOM, missing, duplicate, extra, collection and redaction controls', () => {
    const controls: ((e: Evidence[]) => void)[] = [
      e => { e.pop() }, e => { e.push(e[0]!) }, e => { e.push({ ...e[0]!, key: 'unplanned', id: 'extra' }) },
      e => { e[1]!.id = e[0]!.id }, e => { e[0]!.status = null }, e => { e[0]!.status!.exit_code = 1 },
      e => { e[0]!.status!.memory *= 2 }, e => { e[0]!.status!.cpus = 8 }, e => { e[0]!.status!.cgroups = 'readonly' },
      e => { e[0]!.oomKilled = true }, e => { e[0]!.oomKilled = null }, e => { e[0]!.oomNotes.push('OOM kill observed') },
      e => { e[0]!.runLog = null }, e => { e[0]!.redacted = true }, e => { e[0]!.runLog += '[REDACTED:TEST]\n' },
      e => { e[0]!.runLog += 'VERDICT: FAIL retained guard\n' }, e => { e[0]!.collectionProblems.push('truncated') },
    ]
    for (const mutate of controls) { const p = plan(), output = scratch(), e = evidence(p, output); mutate(e); expect(mergeVerdict(output, p, e, modules, goodCollab, identity(p)).outcome).toBe('FAIL') }
  })
  test('lane protocol rejects every non-pass, duplicate, extra and malformed line', () => {
    const j = plan().jobs[0]!, good = laneLog(j.scripts)
    expect(laneProblems(j, good)).toEqual([])
    for (const log of [good.replace(' pass 3', ' fail 3'), good.replace(' pass 3', ' notrun - dependency:test-1'), good.replace(' pass 3', ' unfinished -'), good.replace('RUNNER done', 'RUNNER deadline'), good.replace('RUNNER done', 'RUNNER exited'), good.replace(' pass 3', ' pass nope'), good + `SCHED-LANES-EXPECT ${j.scripts[0]}\n`, good.replace(j.scripts[1]!, 'test-999-extra.sh'), good.replace('SCHED-LANES PASS:', 'SCHED-LANES BOGUS:')]) {
      const problems = laneProblems(j, log)
      expect(problems.length).toBeGreaterThan(0)
      expect(laneProblems(j, withEvidenceModeLines(log))).toEqual(problems)
    }
  })
  test.each(['before', 'between', 'after', 'all'])('lane protocol accepts evidence-mode diagnostics %s the protocol', position => {
    const j = plan().jobs[0]!, good = laneLog(j.scripts), diagnostic = 'SCHED-LANES-EVIDENCE-MODE 2700 1000:1000 /test-results/nested\n'
    const log = position === 'before' ? diagnostic + good : position === 'after' ? good + diagnostic
      : position === 'between' ? good.replace('\n', '\n' + diagnostic) : withEvidenceModeLines(good)
    expect(laneProblems(j, log)).toEqual([])
  })
  test.each(['SCHED-LANES-EVIDENCE-MODEX 755 1000:1000 /test-results', 'SCHED-LANES-EVIDENCE-MODE', 'SCHED-LANES-EVIDENCE-MODE\t755 1000:1000 /test-results'])('lane protocol rejects diagnostic lookalike %s', lookalike => {
    const j = plan().jobs[0]!, log = withEvidenceModeLines(laneLog(j.scripts)) + lookalike + '\n'
    expect(laneProblems(j, log)).toEqual(['missing, extra or duplicate lane protocol line'])
  })
  test('heavy protocol accepts evidence-mode diagnostics but still rejects a duplicate verdict', () => {
    const p = plan(), output = scratch(), rows = evidence(p, output)
    for (const row of rows.filter(row => p.jobs.find(job => job.key === row.key)!.matrix)) row.runLog = withEvidenceModeLines(row.runLog!)
    expect(mergeVerdict(output, p, rows, modules, goodCollab, identity(p)).outcome).toBe('PASS')
    rows.at(-1)!.runLog += 'SCHED-LANES-HEAVY PASS\n'
    expect(mergeVerdict(output, p, rows, modules, goodCollab, identity(p)).heavy).toBe('FAIL')
  })
  test('heavy malformed, missing, duplicate and wrong model cannot pass', () => {
    const controls: ((e: Evidence[]) => void)[] = [
      e => { e.at(-1)!.runLog = e.at(-1)!.runLog!.replace(/real-agent-result:.*\n/, '') },
      e => { e.at(-1)!.runLog += e.at(-1)!.runLog!.split('\n')[0] + '\n' },
      e => { e.at(-1)!.runLog = e.at(-1)!.runLog!.replace('fixture/model', 'wrong-model') },
      e => { e.at(-1)!.runLog += 'real-agent-result: {bad}\n' },
      e => { e.at(-2)!.runLog = e.at(-2)!.runLog!.replace('"trial":1', '"trial":2') },
    ]
    for (const mutate of controls) { const p = plan(), output = scratch(), e = evidence(p, output); mutate(e); expect(mergeVerdict(output, p, e, modules, goodCollab, identity(p)).heavy).toBe('FAIL') }
  })
})

const DEBUG_LINE_PAIRS = [
  '[debug] Disabled: API-key auth precedence active',
  '[debug] Skipped: no usable OAuth, WIF, or API key',
].map(line => `${line}\n2026-12-22T17:00:00.000Z [debug] continuing\n`)

describe('contained entries and clean image recipe', () => {
  test('scheduler base, lane and heavy recipes preserve the tested Bun install and version assertion', () => {
    const read = (file: string) => readFileSync(join(repo, file), 'utf8')
    const base = read('docker/Dockerfile.test.base'), lane = read('docker/Dockerfile.test')
    for (const recipe of [baseDockerfile(base), imageDockerfile(base, lane, null, sha), imageDockerfile(base, lane, read('docker/Dockerfile.real-agent'), sha)]) {
      const code = recipe.replace(/^\s*#.*$/gm, '').replace(/\\\n/g, ' ')
      expect(code.match(/^ARG BUN_VERSION=.*$/gm)).toEqual(['ARG BUN_VERSION=1.4.4'])
      const install = code.split('\n').filter(line => /^RUN /.test(line) && line.includes('https://bun.sh/install'))
      expect(install).toHaveLength(1)
      expect(install[0]).toContain('bash -s "bun-v${BUN_VERSION}"')
      expect(install[0]).toMatch(/(?:test|\[)\s+"\$\(bun --version\)"\s+=\s+"\$\{BUN_VERSION\}"/)
    }
  })
  test('collab1 base builds uncapped with ci-base-build networking and progress; failure stays a safe reason', async () => {
    const root = scratch(), calls: { argv: string[]; log: string }[] = []
    const run = async (argv: string[], log: string) => { calls.push({ argv, log }); return 0 }
    await buildBase(root, 'fixture-base', run)
    expect(calls).toEqual([{ argv: ['docker', 'build', '--network=host', '--progress=quiet', '-t', 'fixture-base', join(root, 'kit/base')], log: 'base-build.log' }])
    const reference = readFileSync(join(repo, 'scripts/ci-base-build.sh'), 'utf8')
    for (const flag of ['--network=host', '--progress=quiet']) expect(reference).toContain(flag)
    let failure: unknown
    try { await buildBase(root, 'fixture-base', async () => 1) } catch (error) { failure = error }
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe('base build failed')
    expect(remoteFailureReason(failure)).toBe('base build failed')
    const refused = remoteFailureReason(new Error(fakeToken('sk-ant-', 'build-output')))
    expect(refused).toBe('collab1 setup, runner or evidence failed; inspect locally')
    assertNoLeak({ calls, failure, refused })
  })
  test('0.10.0 binary uses its fixed digest without requesting a nonexistent sums asset', () => {
    const source = readFileSync(join(repo, 'docker/Dockerfile.test.base'), 'utf8'), generated = baseDockerfile(source)
    expect(generated).toContain('a64c84133cee4a7f981c6967645fbbdd3bcf7979adc6e8a772bad33362493540')
    expect(generated.split('\nARG AD_VERSION=')[0]).not.toContain('/SHA256SUMS')
    expect(generated).toContain('sha256sum --check --status')
    expect(generated).toContain('"$d/agent-director" version')
    const copy = generated.indexOf('COPY docker/ad-client-check.sh /opt/agent-director/check/ad-client-check.sh')
    const chmod = generated.indexOf('RUN chmod 0755 /opt/agent-director/check/ad-client-check.sh')
    expect(copy).toBeGreaterThan(0)
    expect(chmod).toBeGreaterThan(copy)
    expect(chmod).toBeLessThan(generated.indexOf('    AD_CHECK='))
    for (const replacement of ['ARG AD_PREV_VERSION=0.10.1', 'ARG AD_PREV_VERSION=latest', '']) {
      expect(() => baseDockerfile(source.replace('ARG AD_PREV_VERSION=0.10.0', replacement))).toThrow('AD_PREV_VERSION')
    }
  })
  test('generated Dockerfiles invoke the shared apt helper without injecting five retries', () => {
    const read = (file: string) => readFileSync(join(repo, file), 'utf8')
    const base = read('docker/Dockerfile.test.base'), lane = read('docker/Dockerfile.test')
    for (const generated of [baseDockerfile(base), ...[null, read('docker/Dockerfile.real-agent')]
      .map(heavy => imageDockerfile(base, lane, heavy, sha))]) {
      expect(generated).not.toContain('Acquire::Retries "5"')
      expect(generated).not.toContain('/etc/apt/apt.conf.d/80-retries')
      expect(generated).toContain(`COPY ${APT_HELPER} ${APT_IMAGE_HELPER}`)
      expect(generated).toContain(`bash ${APT_IMAGE_HELPER} install`)
      expect(generated).toContain(`bash ${APT_IMAGE_HELPER} nodesource-20`)
    }
  })
  test('tracked Ubuntu and Temurin apt installers use the helper except TLA deferred to b.4ix', () => {
    // Production build roots; opt-in probe fixtures under tests/ have their
    // own executable acceptance checks and are not production installers.
    // During a merge Git can list one working-tree recipe for several index stages.
    const tracked = fixtureGit(repo, scratch(), 'ls-files', '--deduplicate', '-z', '--', 'docker', 'scripts', 'spec/tla/jobs').split('\0').filter(Boolean)
    const isRecipe = (file: string) => /(?:^|\/)Dockerfile(?:\.|$)/.test(file) && !file.endsWith('.dockerignore')
    const recipes = tracked.filter(isRecipe)
    for (const name of ['test', 'test.base', 'test.candidate', 'real-agent']) {
      const manifest = `docker/Dockerfile.${name}.dockerignore`
      expect(tracked).toContain(manifest)
      expect(recipes).not.toContain(manifest)
    }
    // These are inclusion controls, not an allowlist: new recipes stay audited.
    for (const file of ['docker/Dockerfile.live', 'docker/Dockerfile.real-agent', 'docker/Dockerfile.test',
      'docker/Dockerfile.test.base', 'docker/Dockerfile.test.candidate', 'scripts/ad-gate/template/Dockerfile', DEFERRED_APT_DOCKERFILE]) {
      expect(tracked).toContain(file)
      expect(recipes).toContain(file)
    }
    expect(isRecipe('docker/Dockerfile.unreviewed')).toBe(true)
    const installers = recipes.filter(file => {
      const text = readFileSync(join(repo, file), 'utf8').replace(/^\s*#.*$/gm, '')
      return /^FROM\s+(?:ubuntu:|eclipse-temurin:)/m.test(text) || /apt-get|setup_20\.x|ubuntu-apt-install\.sh/.test(text)
    })
    // Exempt this exact file only. Any other direct apt/setup caller,
    // including an inheriting Dockerfile, becomes an unapproved installer.
    expect(installers.filter(file => file !== DEFERRED_APT_DOCKERFILE).sort()).toEqual(['docker/Dockerfile.test.base', 'scripts/ad-gate/template/Dockerfile'])
  })
  test.each(['docker/Dockerfile.test.base', 'scripts/ad-gate/template/Dockerfile'])('%s routes every apt and NodeSource step through a copied helper', file => {
    const text = readFileSync(join(repo, file), 'utf8').replace(/^\s*#.*$/gm, '').replace(/\\\n/g, ' ')
    expect(text).not.toMatch(/\bapt-get\b|curl[^\n]*setup_20\.x[^\n]*\|\s*bash/)
    const copy = text.search(/^COPY\s+[^\n]*ubuntu-apt-install\.sh\s+\/opt\/cscb-ci\/ubuntu-apt-install\.sh\s*$/m)
    const run = text.indexOf(`bash ${APT_IMAGE_HELPER} install`)
    expect(copy).toBeGreaterThanOrEqual(0)
    expect(run).toBeGreaterThan(copy)
    const calls = [...text.matchAll(/bash \/opt\/cscb-ci\/ubuntu-apt-install\.sh (install|nodesource-20)\b/g)].map(match => match[1])
    expect(calls).toEqual(['install', 'nodesource-20'])
  })
  test('generated layers retain pins, use public assets, tini, warm cache and private PID subtree', () => {
    const root = scratch(), read = (f: string) => readFileSync(join(repo, f), 'utf8')
    const base = read('docker/Dockerfile.test.base'), lane = read('docker/Dockerfile.test')
    for (const heavy of [null, read('docker/Dockerfile.real-agent')]) {
      const text = imageDockerfile(base, lane, heavy, sha)
      expect(text).not.toMatch(/--mount=|--build-context|gh_token|GH_TOKEN|CSCB_AD_SRC_DIR/)
      expect(text.match(/^FROM /gm)).toHaveLength(1)
      expect(text).toContain(`org.opencontainers.image.revision="${sha}"`)
      expect(text).toContain('"/usr/bin/tini", "--"')
      expect(text).toContain('gosu testuser bun install /tmp/package.tgz')
      for (const pin of base.match(/^ARG (?:AD|CSCB)_\w+=.+$/gm)!) expect(text).toContain(pin)
      expect(text).toContain('${AD_INSTALL_SH_SHA256}')
      expect(text).not.toContain('@{')
      const commands = [...text.matchAll(/^RUN (.*(?:\\\n.*)*)/gm)].map(match => match[1]).join('\n')
      const parsed = Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(commands), env: hostSafeChildEnv(root, { tools: ['bash'] }), stdout: 'pipe', stderr: 'pipe' })
      expect(parsed.exitCode).toBe(0)
      assertNoLeak({ stdout: parsed.stdout, stderr: parsed.stderr })
    }
    const helperSyntax = Bun.spawnSync(['bash', '-n'], {
      stdin: readFileSync(join(repo, APT_HELPER)), env: hostSafeChildEnv(root, { tools: ['bash'] }), stdout: 'pipe', stderr: 'pipe',
    })
    expect(helperSyntax.exitCode).toBe(0)
    assertNoLeak({ stdout: helperSyntax.stdout, stderr: helperSyntax.stderr })
    const entry = pidBoundEntrypoint(read('docker/entrypoint.sh'))
    expect(entry.indexOf('shard/pids.max')).toBeLessThan(entry.indexOf('gosu testuser bash /tests/integration/fixtures/burst-driver.sh'))
    expect(entry).toContain('cannot apply test subtree pids.max')
    expect(() => baseDockerfile(base.replace('gosu \\', 'gosu-changed \\'))).toThrow('drift')
    expect(Object.keys(preparationEnv('/tmp/empty'))).not.toContain('ANTHROPIC_API_KEY')
  })
  test('real lane reporter prints complete failure log and the strict summary protocol', () => {
    const root = scratch(), j = plan().jobs[0]!
    writeFileSync(join(root, 'result.txt'), j.scripts.map(s => `end ${s} pass 3`).join('\n') + '\ndone\n')
    const run = () => Bun.spawnSync(['bash', join(repo, 'scripts/sched-lanes/template/lane-report.sh'), root, 'done', ...j.scripts], { env: hostSafeChildEnv(root, { tools: ['bash', 'cat'] }), stdout: 'pipe', stderr: 'pipe' })
    const good = run()
    expect(good.exitCode).toBe(0)
    const expectations = j.scripts.map(s => `SCHED-LANES-EXPECT ${s}\n`).join('')
    expect(laneProblems(j, expectations + good.stdout.toString())).toEqual([])
    const entire = 'FIRST\n' + 'failure detail\n'.repeat(500) + 'LAST\n'
    writeFileSync(join(root, `${j.scripts[1]}.log`), entire)
    writeFileSync(join(root, 'result.txt'), `end ${j.scripts[0]} pass 3\nend ${j.scripts[1]} fail 9\ndone\n`)
    const bad = run(); expect(bad.exitCode).toBe(1); expect(bad.stdout.toString()).toContain(entire)
  })
  test('redaction scan detects marker spanning file blocks and a renamed output', () => {
    const root = scratch(), file = join(root, 'evidence')
    writeFileSync(file, 'x'.repeat(65532) + '[REDACTED:TEST]')
    expect(hasRedaction(file)).toBe(true)
    writeFileSync(file, 'normal output'); expect(hasRedaction(file)).toBe(false)
  })
  test.each([
    ['mid-read', 128], ['last byte of a read', 64 * 1024 - 1], ['first byte of the next read', 64 * 1024],
  ] as const)('redaction scan keeps debug timestamps separate with the newline %s', (_, newline) => {
    const file = join(scratch(), 'evidence')
    for (const pair of DEBUG_LINE_PAIRS) {
      writeFileSync(file, ' '.repeat(newline - pair.indexOf('\n')) + pair)
      expect(hasRedaction(file)).toBe(false)
    }
  })
  test.each([
    ['accepts 64 views', 7, 7, false],
    ['refuses 65 views', 4, 12, true],
    ['refuses 17 decoding steps', 1, 16, true],
  ] as const)('redaction scan %s across lines in one read', (_, percentLayers, unicodeLayers, refuse) => {
    const file = join(scratch(), 'evidence')
    // Independent chains take p + u steps and yield (p + 1) × (u + 1) views.
    const percent = '%' + '25'.repeat(percentLayers - 1) + '61'
    const unicode = '\\' + 'u005c'.repeat(unicodeLayers - 1) + 'u0062'
    writeFileSync(file, percent + '\n' + unicode)
    if (refuse) expectGateRefusal(() => hasRedaction(file), 'Unsafe scheduler evidence')
    else expect(hasRedaction(file)).toBe(false)
  })
  test.each<[string, () => string]>([
    ['a same-line field', () => 'API key: x\n'],
    ['a field split across reads', () => 'API '.padStart(64 * 1024) + 'key: x'],
    ['an encoded newline in a field', () => 'API%0Akey: x'],
    ['a bearer scheme followed by a newline', () => 'Bearer\nordinary'],
    ['a token after a marked line', () => '[REDACTED:TEST]\n' + fakeToken(BOT_TOKEN_PREFIX, 'later')],
    ['an unfinished escape at EOF', () => 'ordinary\n%2'],
  ])('redaction scan refuses %s', (_, input) => {
    const file = join(scratch(), 'evidence')
    writeFileSync(file, input())
    expectGateRefusal(() => hasRedaction(file), 'Unsafe scheduler evidence')
  })
  test('redaction scan remembers a split marker after moving on to the next line', () => {
    const file = join(scratch(), 'evidence')
    writeFileSync(file, '[RED'.padStart(64 * 1024) + 'ACTED:TEST]\nordinary\n')
    expect(hasRedaction(file)).toBe(true)
  })
})

describe('scheduler evidence collection', () => {
  function fixture(collector: 'collect_evidence' | 'collect_lane_evidence') {
    const root = scratch(), source = join(root, collector === 'collect_evidence' ? 'tmp/cscb-real-evidence' : 'test-results')
    const out = join(root, 'out'), copied = join(out, collector === 'collect_evidence' ? 'cscb-real-evidence' : 'runner/shard-1')
    mkdirSync(source, { recursive: true }); mkdirSync(out); chmodSync(out, 0o700)
    const common = readFileSync(join(repo, 'scripts/sched-lanes/template/common.sh'), 'utf8')
    // Execute the production functions only, without the contained entry's image/setup effects.
    const start = common.indexOf('\ncollect_evidence() {')
    expect(start).toBeGreaterThan(0)
    const run = (before = '', action: string = collector) => Bun.spawnSync(['bash', '-u', '-o', 'pipefail', '-c', `${common.slice(start)}\n${before}\n${action}`], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'cp', 'mkdir', 'find', 'stat', 'chmod'], extras: { SCHED_LANES_EVIDENCE_TEST_ROOT: root } }),
      stdout: 'pipe', stderr: 'pipe', timeout: 2000,
    })
    return { root, source, out, copied, run }
  }
  test('lane protocol accepts the real evidence-mode logger output and rejects an extra protocol line', () => {
    const { source, run } = fixture('collect_lane_evidence'), j = plan().jobs[0]!
    mkdirSync(join(source, 'nested dir'))
    const result = run('', 'log_evidence_modes "$SCHED_LANES_EVIDENCE_TEST_ROOT/test-results"')
    expect(result.exitCode).toBe(0)
    expect(result.stderr.toString()).toBe('')
    const diagnostic = result.stdout.toString()
    expect(diagnostic.trimEnd().split('\n')).toHaveLength(2)
    expect(diagnostic.split('\n')[0]).toStartWith('SCHED-LANES-EVIDENCE-MODE ')
    const log = laneLog(j.scripts) + diagnostic
    expect(laneProblems(j, log)).toEqual([])
    expect(laneProblems(j, log + 'SCHED-LANES-UNEXPECTED diagnostic\n')).toEqual(['missing, extra or duplicate lane protocol line'])
  })
  test('contained setup rejects a test root before workload or collection', () => {
    const root = scratch(), alternate = join(root, 'alternate')
    mkdirSync(join(alternate, 'out'), { recursive: true })
    const result = Bun.spawnSync(['bash', '-u', '-c', 'source "$1"; printf "WORKLOAD RAN\\n"; collect_evidence; collect_lane_evidence', 'entry', join(repo, 'scripts/sched-lanes/template/common.sh')], {
      env: hostSafeChildEnv(root, { tools: ['bash'], extras: { SCHED_LANES_EVIDENCE_TEST_ROOT: alternate } }),
      stdout: 'pipe', stderr: 'pipe', timeout: 2000,
    })
    expect(result.exitCode).toBe(2)
    expect(result.stdout.toString()).toBe('SCHED-LANES FAIL: setup: test evidence root is not allowed in contained jobs\n')
    expect(result.stderr.toString()).toBe('')
  })
  for (const collector of ['collect_evidence', 'collect_lane_evidence'] as const) {
    test(`${collector} retains hard-linked sources as independent regular files`, () => {
      const { source, copied, run } = fixture(collector), names = ['first.log', 'second.log']
      writeFileSync(join(source, names[0]!), 'same evidence\n'); chmodSync(join(source, names[0]!), 0o751)
      linkSync(join(source, names[0]!), join(source, names[1]!))
      const result = run()
      expect(result.exitCode).toBe(0)
      expect(result.stderr.toString()).toBe('')
      for (const name of names) {
        expect(statSync(join(source, name)).nlink).toBe(2)
        expect(lstatSync(join(copied, name)).isFile()).toBe(true)
        expect(statSync(join(copied, name)).nlink).toBe(1)
        expect(statSync(join(copied, name)).mode & 0o777).toBe(0o751)
        expect(readFileSync(join(copied, name), 'utf8')).toBe('same evidence\n')
      }
      expect(statSync(join(copied, names[0]!)).ino).not.toBe(statSync(join(copied, names[1]!)).ino)
    })
    test(`${collector} rejects a multiply-linked file left in output`, () => {
      const { root, out, run } = fixture(collector), retained = join(out, 'linked.log')
      writeFileSync(join(root, 'original.log'), 'kept\n'); linkSync(join(root, 'original.log'), retained)
      const result = run()
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain(`SCHED-LANES FAIL: setup: unsafe /out evidence ${retained}\n`)
      expect(statSync(retained).nlink).toBe(2)
    })
    for (const kind of ['file', 'directory']) {
      test.each([64, 65])(`${collector} checks ${kind} depth %i relative to /out`, depth => {
        const { source, copied, run } = fixture(collector), prefix = collector === 'collect_evidence' ? 1 : 2
        const components = [...Array<string>(depth - prefix - 1).fill('d'), 'leaf']
        mkdirSync(join(source, ...components.slice(0, -1)), { recursive: true })
        if (kind === 'file') writeFileSync(join(source, ...components), 'at the boundary\n')
        else mkdirSync(join(source, ...components))
        const result = run(), retained = join(copied, ...components)
        expect(result.exitCode).toBe(depth === 64 ? 0 : 1)
        expect(result.stderr.toString()).toBe('')
        if (depth === 65) expect(result.stdout.toString()).toContain(`SCHED-LANES FAIL: setup: unsafe /out evidence ${retained}\n`)
        expect(existsSync(retained)).toBe(true)
        if (kind === 'file') expect(readFileSync(retained, 'utf8')).toBe('at the boundary\n')
      })
    }
    test(`${collector} logs original modes and normalizes copied directories and files`, () => {
      const { root, source, out, copied, run } = fixture(collector), nested = join(source, 'nested dir'), file = join(nested, 'result.log')
      mkdirSync(nested); writeFileSync(file, 'private evidence contents\n')
      const executable = join(source, 'executable'); writeFileSync(executable, 'exit 0\n'); chmodSync(executable, 0o777)
      chmodSync(source, 0o3700); chmodSync(nested, 0o3777); chmodSync(file, 0o7666); chmodSync(out, 0o2770)
      const logged = [source, nested]
      if (collector === 'collect_evidence') {
        const install = join(root, 'tmp/real-agent-install.log'); writeFileSync(install, 'install output\n'); chmodSync(install, 0o666); logged.push(install)
      }
      const result = run()
      expect(result.exitCode).toBe(0)
      expect(result.stderr.toString()).toBe('')
      const lines = result.stdout.toString().trim().split('\n')
      expect(lines).toHaveLength(logged.length)
      for (const path of logged) {
        const info = statSync(path)
        expect(lines).toContain(`SCHED-LANES-EVIDENCE-MODE ${(info.mode & 0o7777).toString(8)} ${info.uid}:${info.gid} ${path}`)
      }
      expect(statSync(source).mode & 0o7777).toBe(0o3700)
      expect(statSync(nested).mode & 0o7777).toBe(0o3777)
      expect(statSync(file).mode & 0o7777).toBe(0o7666)
      for (const path of [out, copied, join(copied, 'nested dir'), join(copied, 'nested dir/result.log'), join(copied, 'executable')]) {
        expect(statSync(path).mode & 0o7022).toBe(0)
      }
      expect(statSync(join(copied, 'nested dir/result.log')).mode & 0o777).toBe(0o644)
      expect(statSync(join(copied, 'executable')).mode & 0o777).toBe(0o755)
      expect(readFileSync(join(copied, 'nested dir/result.log'), 'utf8')).toBe('private evidence contents\n')
      if (collector === 'collect_evidence') expect(statSync(join(out, 'real-agent-install.log')).mode & 0o777).toBe(0o644)
      expect(result.stdout.toString()).not.toContain('private evidence contents')
    })
    test.skipIf(!mkfifoAvailable())(`${collector} rejects a copied FIFO (requires mkfifo)`, () => {
      const { source, copied, run } = fixture(collector)
      makeFifo(join(source, 'pipe'))
      const result = run()
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain(`SCHED-LANES FAIL: setup: unsafe /out evidence ${join(copied, 'pipe')}\n`)
      expect(lstatSync(join(copied, 'pipe')).isFIFO()).toBe(true)
    })
    test.each([false, true])(`${collector} rejects symlinks without changing their target (dangling=%s)`, dangling => {
      const { root, source, copied, run } = fixture(collector), target = join(root, 'outside')
      if (!dangling) { writeFileSync(target, 'unchanged\n'); chmodSync(target, 0o666) }
      symlinkSync(target, join(source, 'link'))
      const result = run()
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain(`SCHED-LANES FAIL: setup: unsafe /out evidence ${join(copied, 'link')}\n`)
      expect(lstatSync(join(copied, 'link')).isSymbolicLink()).toBe(true)
      if (!dangling) expect(statSync(target).mode & 0o777).toBe(0o666)
    })
    test(`${collector} rejects a mode still unsafe after normalization`, () => {
      const { source, copied, run } = fixture(collector)
      // Keep the parent safe when this case disables the collector's chmod.
      mkdirSync(resolve(copied, '..'), { recursive: true, mode: 0o755 })
      chmodSync(source, 0o3700)
      const result = run('chmod() { return 0; }')
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain(`SCHED-LANES FAIL: setup: unsafe /out evidence ${copied}\n`)
    })
  }
})

describe('clean commit and collab1 operator boundary', () => {
  test('v2 proofs cover flat files, empty directories, their modes and private names', () => {
    const root = scratch(), file = join(root, 'run.log'), empty = join(root, 'empty')
    writeFileSync(file, 'ok', { mode: 0o600 })
    const flat = treeDigest(root)
    const old = createHash('sha256').update(['run.log', 0o600, 2, 'ok', ''].join('\0')).digest('hex')
    expect(flat).not.toBe(old)
    expect(flat).toBe(createHash('sha256').update(['cscb-tree-v2', 'f', 'run.log', 0o600, 2, 'ok', ''].join('\0')).digest('hex'))
    mkdirSync(empty, { mode: 0o700 })
    const withEmpty = treeDigest(root)
    expect(withEmpty).not.toBe(flat)
    chmodSync(empty, 0o755)
    expect(treeDigest(root)).not.toBe(withEmpty)
    chmodSync(empty, 0o700)
    const secret = fakeToken('', 'unscanned-directory')
    renameSync(empty, join(root, secret))
    expect(treeDigest(root)).not.toBe(withEmpty)
    expectGateRefusal(() => assertExportableEvidence(root, new Set([secret])), 'credential path refused in evidence')
  })

  test('context proofs require both own hashes, matching trees and no private entries', async () => {
    const root = scratch()
    for (const name of ['lane', 'heavy']) {
      mkdirSync(join(root, name))
      writeFileSync(join(root, name, 'Dockerfile'), name)
    }
    const selected = join(root, 'heavy/selected-home')
    mkdirSync(selected, { mode: 0o700 })
    const lane = treeDigest(join(root, 'lane')), heavy = treeDigest(join(root, 'heavy'))
    const reject = (hashes: Record<string, string>) =>
      expectGateRefusal(() => verifyContexts(root, hashes), 'Recorded tree/context changed')
    verifyContexts(root, { lane, heavy })
    const old = process.env.CODEX_HOME
    try {
      process.env.CODEX_HOME = selected
      expectGateRefusal(() => verifyContexts(root, { lane, heavy }), 'Codex login home must be separate from all build inputs.')
    } finally {
      if (old === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = old
    }
    reject(JSON.parse('{}').contexts)
    // Bad proof syntax must fail before either missing directory is consulted.
    expectGateRefusal(() => verifyContexts(scratch(), { lane, heavy: 'bad' }), 'Recorded tree/context changed')
    for (const invalid of [
      {}, { heavy }, { lane }, { lane: lane.toUpperCase(), heavy }, { lane, heavy: 'bad' },
      { lane, heavy, '../unexpected': lane }, Object.assign(Object.create({ lane }), { heavy, other: lane }),
      { lane: heavy, heavy }, { lane, heavy: lane },
    ]) reject(invalid)
    mkdirSync(join(root, 'heavy/.codex'))
    const matching = { lane, heavy: treeDigest(join(root, 'heavy')) }
    // A private name in the second inventory must stop reads of both trees.
    await withLoginReadSpies(join(root, 'lane/Dockerfile'), reads => {
      reject(matching)
      expect(reads()).toBe(0)
    })
  })

  test.each(['paired', 'malformed', 'replacement character', 'leading BOM'] as const)(
    'raw evidence names (%s) agree across both CI scans, inventory, export, copy and digest', kind => {
      const dir = scratch(), value = fakeCodexGrant('late').json.tokens.refresh_token
      const valid = kind === 'replacement character' || kind === 'leading BOM'
      const name = kind === 'leading BOM' ? '\uFEFFp' : 'p\uFFFD'
      const path = valid ? join(dir, name) : Buffer.concat([Buffer.from(dir + '/'), Buffer.from([0x70, 0xff])])
      const reason = 'Unsafe or unreadable output entry'
      const digest = () => treeDigest(dir, 'scanned-evidence')
      const copy = () => scanCopiedFiles(dir, text => ci.maskScannedValues(text, [value]))
      if (kind === 'paired') writeFileSync(join(dir, name), 'harmless')
      writeFileSync(path, 'first')
      const names = readdirSync(dir, { encoding: 'buffer' }).map(b => b.toString('hex')).sort()
      expect(names).toEqual(valid ? [Buffer.from(name).toString('hex')] : kind === 'paired' ? ['70efbfbd', '70ff'] : ['70ff'])
      if (valid) {
        const first = digest()
        writeFileSync(path, 'other')
        expect(digest()).not.toBe(first)
        expect(copy()).toBe(false)
      }
      writeFileSync(path, value)
      const listing = ci.readIntegrityEvidence(dir, []).runDir
      const scan = ci.secretScan(dir, [value], null, null)
      const expected = [ci.integrityFailure('secret-scan', valid ? name : reason, null)]
      assertNoLeak({ listing, scan })
      expect(scan).toEqual(expected)
      if (valid) {
        expect(listing).toMatchObject({ kind: 'listed', entries: [{ path: name, type: 'file' }] })
        expect(() => assertExportableEvidence(dir)).not.toThrow()
        expect(copy()).toBe(true)
      } else {
        expect(listing).toEqual({ kind: 'unreadable', error: reason })
        for (const check of [() => assertExportableEvidence(dir), copy, digest]) expectGateRefusal(check, reason)
      }
      expect(readFileSync(path).equals(Buffer.from(value))).toBe(true)
      const protectedScan = ci.secretScan(dir, [value], null, null, true)
      assertNoLeak(protectedScan)
      expect(protectedScan).toEqual(expected)
      expect(readdirSync(dir, { encoding: 'buffer' })).toEqual([])
      expect(lstatSync(dir).mode & 0o777).toBe(0o700)
      assertNoLeak(writtenFile(dir))
    })

  test.each(['symlink', 'hardlink', 'normalized', 'inside'] as const)(
    'scheduler and collab1 refuse %s login aliases before digest, pack, archive, candidate or stage', async kind => {
      const root = scratch(), tree = join(root, 'kit/base'), out = join(root, 'output')
      mkdirSync(join(tree, 'tests'), { recursive: true })
      mkdirSync(out)
      const fixture = makeFakeCodexHome(root)
      let home = fixture.home
      if (kind === 'inside') home = join(tree, 'future')
      if (kind === 'hardlink') linkSync(fixture.auth, join(tree, 'tests/alias'))
      if (kind === 'symlink') { home = join(root, 'link'); symlinkSync(tree, home) }
      if (kind === 'normalized') {
        mkdirSync(join(root, 'other/deep'), { recursive: true })
        symlinkSync(join(root, 'other/deep'), join(root, 'jump'))
        symlinkSync(tree, join(root, 'inputs'))
        home = root + '/jump/../inputs'
      }
      const old = process.env.CODEX_HOME, calls: string[][] = []
      const reason = 'Codex login home must be separate from all build inputs.'
      try {
        process.env.CODEX_HOME = home
        // Supply a distinct, clean checkout for the candidate check. The
        // candidate source itself must stop the hash, before file validation.
        for (const check of [
          () => snapshotCandidate(out, tree), () => treeDigest(tree), () => archiveCommit(tree, sha, out),
          () => stageTestTree(tree, out, 'tests'), () => stageCodexLoginHelpers(tree, out), () => stageAuthProof(tree, out),
          () => prepareContexts(tree, out, plan()), () => stageCollabKit(tree, join(out, 'kit')),
        ]) expectGateRefusal(check, reason)
        const caught = await expectRejection(buildBase(root, 'fixture', async argv => { calls.push(argv); return 0 }))
        assertNoLeak(caught)
        expect(caught).toMatchObject({ message: reason })
        expect(calls).toEqual([])
        expect(readdirSync(out)).toEqual([])
        expect(existsSync(join(fixture.home, 'codex-login.lock'))).toBe(false)
        expect(readFileSync(fixture.auth).equals(fakeCodexGrant().bytes)).toBe(true)
        assertNoLeak({ calls, staged: writtenFile(out) })
      } finally {
        if (old === undefined) delete process.env.CODEX_HOME
        else process.env.CODEX_HOME = old
      }
    })

  const baseInputs = ['docker/Dockerfile.test.base', CODEX_INSTALLER, APT_HELPER, 'docker/ad-client-check.sh', 'docker/install-real-agents.sh']
  test.each([
    ...['common', 'entry-lane', 'lane-report', 'entry-heavy'].map(name => ['template', `scripts/sched-lanes/template/${name}.sh`] as const),
    ...kitModules.map(file => ['kit', file] as const),
    ...baseInputs.map(file => ['base', file] as const),
    ...['docker/Dockerfile.test', 'docker/Dockerfile.real-agent', 'docker/entrypoint.sh', 'docker/real-agent-job.sh',
      CODEX_JOB, ...loginHelpers, authProof].map(file => ['archive', file] as const),
  ])('rejects %s input linked to a separate login before pack or upload: %s', async (source, file) => {
    const root = scratch(), login = makeFakeCodexHome(root), out = scratch(), kit = scratch()
    const tree = archiveFixtureCopy(collabSource.repo, collabSource.commit, scratch())
    cpSync(join(repo, 'docker/real-agent-job.sh'), join(tree, 'docker/real-agent-job.sh'))
    // Load the real tools before substituting a kit input. Never replace a
    // module in the working checkout or import a file through the planted link.
    const tools = join(root, 'tools'), dir = join(tools, 'scripts/sched-lanes')
    cpSync(join(repo, 'scripts/sched-lanes'), dir, { recursive: true })
    for (const path of [...kitLibraries, 'src/atomic-write.ts', 'src/test-stall-attribution.ts']) {
      cpSync(join(repo, path), join(tools, path))
    }
    writeFileSync(join(tools, 'scripts/codex-login.ts'), nameExports)
    writeFileSync(join(tools, 'scripts/ci-run.ts'), `export { checkBuildInputs } from ${JSON.stringify(join(repo, 'scripts/ci-run.ts'))}\n`)
    const context: typeof import('../scripts/sched-lanes/context.ts') = await import(join(dir, 'context.ts'))
    const collab: typeof import('../scripts/sched-lanes/collab1.ts') = await import(join(dir, 'collab1.ts'))
    const operator: typeof import('../scripts/sched-lanes/collab1-part.ts') = await import(join(dir, 'collab1-part.ts'))
    const plant = (base: string) => {
      const path = join(base, file)
      rmSync(path)
      symlinkSync(login.auth, path)
    }
    plant(source === 'kit' || source === 'template' ? tools : tree)
    const old = process.env.CODEX_HOME, calls: string[][] = []
    const overlap = 'Codex login home must be separate from all build inputs.'
    try {
      process.env.CODEX_HOME = login.home
      expect(statSync(login.auth).nlink).toBe(1)
      if (source !== 'kit') {
        const reason = file.endsWith('.ts') ? 'Context/archive contains a symlink' : overlap
        expectGateRefusal(() => context.prepareContexts(tree, out, plan()), reason)
        expect(readdirSync(out)).toEqual([]) // Includes the pack destination.
      }
      if (source === 'base' || source === 'kit') {
        expectGateRefusal(() => collab.stageCollabKit(tree, kit), overlap)
        expect(readdirSync(kit)).toEqual([])
        // Repeat the swap after extraction in the operator's own archive.
        const archive = spyOn(context, 'archiveCommit').mockImplementation((...args) => {
          const extracted = archiveCommit(...args)
          if (source === 'base') plant(extracted)
          return extracted
        })
        try {
          const result = await capturedDriver(out, () => operator.runCollabPart([collabSource.commit, '--output', out], {
            async call(argv) { calls.push(argv); return { code: 1, text: '' } },
          }, collabSource.repo))
          expect(archive).toHaveBeenCalledTimes(1)
          expect(result.code).toBe(1)
          expect(calls).toEqual([])
          expect(existsSync(join(out, 'collab1-upload/kit'))).toBe(false)
          assertNoLeak({ result, calls, failure: writtenFile(join(out, 'collab1-failure.json')) })
        } finally { archive.mockRestore() }
      }
      expect(readFileSync(login.auth).equals(fakeCodexGrant().bytes)).toBe(true)
      assertNoLeak(writtenFile(kit))
    } finally {
      if (old === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = old
    }
  })

  test('staging excludes nested login material and control records without dropping ordinary evidence', () => {
    const tree = scratch(), context = scratch(), login = makeFakeCodexHome(scratch())
    for (const path of ['tests', 'testplans'] as const) {
      const source = join(tree, path, 'nested'), target = join(context, path, 'nested')
      mkdirSync(source, { recursive: true })
      for (const name of ['auth.json', '.codex', '.cscb-login', '.cscb-consumer', 'codex-login.lock']) writeFileSync(join(source, name), login.tokens.refresh)
      writeFileSync(join(source, 'keep'), 'ordinary evidence')
      stageTestTree(tree, context, path, login.env)
      expect(readdirSync(target)).toEqual(['keep'])
      expect(readFileSync(join(target, 'keep'), 'utf8')).toBe('ordinary evidence')
    }
    assertNoLeak(writtenFile(context))
  })

  test('collab1 staged real kit loads in a separate bun process', () => {
    const root = scratch(), kit = join(root, 'kit')
    stageCollabKit(repo, kit)
    for (const file of kitModules) {
      expect(existsSync(join(kit, file)), file).toBe(true)
      expect(fileSha256(join(kit, file))).toBe(fileSha256(join(repo, file)))
    }
    expect(readFileSync(join(kit, 'scripts/codex-login.ts'), 'utf8')).toBe(nameExports)
    expect(existsSync(join(kit, 'ci-live/lib/codex-login-bridge.ts'))).toBe(false)
    assertNoLeak(writtenFile(kit))
    const loaded = runInFakeHome({
      home: root, cwd: root, tools: [], timeoutMs: 3000,
      modulePath: join(kit, 'scripts/sched-lanes/collab1-remote.ts'),
      input: null, call: 'process.stdout.write("loaded\\n")',
    })
    expect(loaded.observedHomedir).toBe(root)
    assertNoLeak(loaded)
    expect(loaded.status).toBe(0)
    expect(loaded.payloadStdout).toBe('loaded\n')
    expect(loaded.stderr).toBe('')
  })
  test('the staged collab1 detector catches a decoded login value in otherwise ordinary output', async () => {
    const kit = scratch(), files = scratch(), log = join(files, 'lane.log')
    stageCollabKit(repo, kit)
    const staged: typeof import('../scripts/sched-lanes/collab1-remote.ts') = await import(join(kit, 'scripts/sched-lanes/collab1-remote.ts'))
    const { known, form } = formEncodedJsonToken()
    const check = () => staged.assertExportableEvidence(files, new Set([known]))
    writeFileSync(log, 'ordinary')
    check()
    writeFileSync(log, form)
    expectGateRefusal(check, loginWithheld)
  })
  test('lane, heavy and collab1 copy committed apt and Codex verifier bytes, excluding local changes and login', async () => {
    const root = scratch(), head = fixtureHead
    const helperBytes = readFileSync(join(repo, APT_HELPER), 'utf8')
    const seed = committedFixtureSeed('bounded apt archive', head, tree => {
      cpSync(join(repo, 'docker/Dockerfile.test.base'), join(tree, 'docker/Dockerfile.test.base'))
      writeFileSync(join(tree, APT_HELPER), helperBytes + '\n# archived apt byte sentinel\n')
      chmodSync(join(tree, APT_HELPER), 0o755)
      writeFileSync(join(tree, CODEX_INSTALLER), readFileSync(join(tree, CODEX_INSTALLER), 'utf8') + '\n# committed verifier fixture\n')
      chmodSync(join(tree, CODEX_INSTALLER), 0o755)
      for (const path of [...loginHelpers, authProof]) writeFileSync(join(tree, path), '\n// committed input sentinel\n', { flag: 'a' })
    }, runnerRepo)
    const checkout = join(root, 'checkout'); copyFixtureSeed(join(seed, 'tree'), checkout)
    const commit = fixtureGit(checkout, root, 'rev-parse', 'HEAD')
    writeFileSync(join(checkout, APT_HELPER), '# uncommitted helper bytes must never ship\n')
    writeFileSync(join(checkout, CODEX_INSTALLER), '# uncommitted verifier\n')
    for (const path of [...loginHelpers, authProof]) writeFileSync(join(checkout, path), '// uncommitted bytes\n')
    const login = makeFakeCodexHome(checkout)
    const output = join(root, 'run'), tree = archiveCommit(checkout, commit, output)
    expect(existsSync(join(tree, 'codex-home'))).toBe(false)
    const archived = await commitModules(tree), p = makePlan(tree, archived, { ...plan(), commit })
    const hashes = prepareContexts(tree, output, p)
    for (const image of ['lane', 'heavy']) {
      expectAptCopy(join(output, image), tree)
      for (const path of [...loginHelpers, ...(image === 'heavy' ? [authProof] : [])]) {
        const staged = fileSha256(join(output, image, path))
        expect(staged).not.toBe(fileSha256(join(repo, path)))
        expect(staged).not.toBe(fileSha256(join(checkout, path)))
      }
      expectCodexCopy(join(output, image), tree, image)
      expect(readFileSync(join(output, image, APT_HELPER))).not.toEqual(readFileSync(join(checkout, APT_HELPER)))
      expect(hashes[image]).toBe(treeDigest(join(output, image)))
    }
    const kit = join(root, 'collab-kit'); stageCollabKit(tree, kit)
    expectAptCopy(join(kit, 'base'), tree)
    expectCodexCopy(join(kit, 'base'), tree, 'base')
    expect(readFileSync(join(kit, 'base', CODEX_INSTALLER))).not.toEqual(readFileSync(join(checkout, CODEX_INSTALLER)))
    expect(existsSync(login.auth)).toBe(true)
    assertNoLeak({ kit: writtenFile(kit), plan: p, hashes })
    expect(readFileSync(join(kit, 'base', APT_HELPER))).not.toEqual(readFileSync(join(checkout, APT_HELPER)))
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each(['missing', 'empty', 'linked'] as const)('both staging paths refuse a %s archived Codex verifier', async kind => {
    const { tree, root, p } = await driverFixture()
    const installer = join(tree, CODEX_INSTALLER)
    rmSync(installer)
    if (kind === 'empty') writeFileSync(installer, '')
    if (kind === 'linked') {
      const target = join(root, 'valid-installer')
      cpSync(join(repo, CODEX_INSTALLER), target)
      symlinkSync(target, installer)
    }
    const reason = kind === 'missing' ? /ENOENT.*install-real-codex\.sh/ : /Invalid Codex installer/
    expect(() => stageCollabKit(tree, join(root, 'kit'))).toThrow(reason)
    expect(() => prepareContexts(tree, root, p)).toThrow(reason)
    for (const ctx of ['kit/base', 'lane', 'heavy']) expect(existsSync(join(root, ctx, CODEX_INSTALLER))).toBe(false)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each(['scheduler', 'collab1'])('%s refuses an archived base requiring an absent apt helper', async kind => {
    const { tree, root, p } = await driverFixture()
    const basePath = join(tree, 'docker/Dockerfile.test.base'), base = readFileSync(basePath, 'utf8')
    writeFileSync(basePath, base.includes(`COPY ${APT_HELPER} `) ? base : boundedAptRecipe(base))
    rmSync(join(tree, APT_HELPER), { force: true })
    expect(() => kind === 'scheduler' ? prepareContexts(tree, root, p) : stageCollabKit(tree, join(root, 'kit'))).toThrow(/ubuntu-apt-install\.sh/)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('an archive without the apt helper COPY stages no future helper in scheduler or collab1 contexts', async () => {
    const root = scratch(), commit = '24163acdbfff0c985f2a76522c5298243df27b15'
    const tree = archiveCommit(repo, commit, root)
    addCodexBotFixture(tree)
    const archived = await commitModules(tree)
    const p = makePlan(tree, archived, { ...plan(), commit })
    // Even a file present in this writable archive copy is not an input unless
    // its base COPY requests it. A live-kit fallback must not leak it in.
    writeFileSync(join(tree, APT_HELPER), '# unused future helper sentinel\n')
    prepareContexts(tree, root, p)
    stageCollabKit(tree, join(root, 'collab-kit'))
    expect(() => planApi.requireCollabCodex(archived)).toThrow(`collab1 requires verified Codex ${codex.CODEX_VERSION}`)
    for (const ctx of ['lane', 'heavy', 'collab-kit/base']) {
      expect(existsSync(join(root, ctx, APT_HELPER))).toBe(false)
      const staged = readFileSync(join(root, ctx, CODEX_INSTALLER))
      expect(staged).toEqual(readFileSync(join(tree, CODEX_INSTALLER)))
      expect(staged).not.toEqual(readFileSync(join(repo, CODEX_INSTALLER)))
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('archive imports and contexts use the commit, excluding uncommitted kit/source', async () => {
    const root = scratch()
    const commit = fixtureGit(runnerRepo, root, 'rev-parse', 'HEAD'), tree = archiveCommit(runnerRepo, commit, root)
    const archived = await commitModules(tree)
    const p = makePlan(tree, archived, { commit, latest: '2.1.999', parts: [...PARTS], model: 'fixture/model', aiModel: 'fixture/ai', baseUrl: 'https://example.invalid' })
    expect(p.jobs.filter(j => j.executor === 'scheduler')).toHaveLength(4)
    for (const job of p.jobs.filter(j => j.part === 'bursts')) {
      expect(job.deadlineSeconds * 1000).toBeGreaterThanOrEqual(archived.ci.shardLimitMs(job.expectedSeconds, null))
      expect(job.timeoutMinutes * 60).toBeGreaterThanOrEqual(job.deadlineSeconds + 600)
    }
    for (const number of [56, 57, 63, 64]) expect(p.jobs.find(j => j.scripts.some(file => ci.fileNameNumber(file) === number))!.deadlineSeconds).toBeGreaterThanOrEqual(1800)
    expect(jobTimeout(1, archived.ci).deadlineSeconds * 1000).toBe(archived.ci.shardLimitMs(1, null))
    for (const job of p.jobs.filter(j => j.matrix || j.codex)) expect(job.timeoutMinutes * 60000).toBeGreaterThanOrEqual(archived.matrix.MATRIX_TIMEOUT_MS)
    const retained = evidence(p, root)
    expect(mergeVerdict(root, p, retained, archived, goodCollab, identity(p)).outcome).toBe('PASS')
    rmSync(join(root, 'jobs', p.jobs[0]!.key, 'out/runner/shard-1/package.sha256'))
    expect(mergeVerdict(root, p, retained, archived, goodCollab, identity(p)).parts.bursts).toBe('FAIL')
    const hashes = prepareContexts(tree, root, p)
    expect(hashes.lane).toBe(treeDigest(join(root, 'lane')))
    expect(hashes.heavy).toBe(treeDigest(join(root, 'heavy')))
    expect(readFileSync(join(root, 'lane/Dockerfile.bursts'), 'utf8')).toContain(commit)
    expect(() => readFileSync(join(root, 'lane/Dockerfile.test-41'))).toThrow()
    const proof = proveCollabCommit(runnerRepo, commit, commit, root)
    expect(proof.objects.map(o => o.path)).toEqual([...COLLAB_PROOF_PATHS])
    expect(proof.objects.every(o => o.scheduler === o.collab1 && /^[a-f0-9]{40}$/.test(o.scheduler))).toBe(true)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each(['wrong commit', 'invalid ID', 'wrong parent'])('collab1 refuses upload before transport for %s', async kind => {
    const remote = remoteDirectory(sha, '1234567890abcdef')
    const invalid = kind === 'invalid ID' ? remote.slice(0, -1) + 'g'
      : kind === 'wrong parent' ? 'elsewhere/' + remote : remote
    const calls: string[][] = []
    const error = await expectRejection(startCollab({ async call(argv) {
      calls.push(argv)
      return { code: 0, text: '' }
    } }, invalid, new Uint8Array(), '/fixture/kit', kind === 'wrong commit' ? 'b'.repeat(40) : sha))
    assertNoLeak({ error, calls })
    expect(error).toMatchObject({ message: 'Invalid collab1 run identity' })
    expect(calls).toEqual([])
  })
  test('transport sends only archived tree/plain kit; no host-key options, no credential', async () => {
    const calls: { argv: string[]; input?: Uint8Array }[] = []
    const transfer = { async call(argv: string[], input?: Uint8Array) { calls.push({ argv, input }); return { code: 0, text: '' } } }
    const remote = remoteDirectory(sha, '1234567890abcdef'), archive = new TextEncoder().encode('synthetic clean archive')
    await startCollab(transfer, remote, archive, '/tmp/kit', sha)
    expect(calls[0]!.argv.slice(0, 2)).toEqual(['ssh', CODEX_HOST])
    expect(calls[0]!.input).toBe(archive)
    assertNoLeak(calls)
    expect(calls[1]!.argv).toEqual(['scp', '-r', '/tmp/kit', `${CODEX_HOST}:${remote}/kit`])
    const text = JSON.stringify(calls)
    expect(text).not.toMatch(/BatchMode|StrictHostKeyChecking|accept-new|known_hosts|ANTHROPIC|GH_TOKEN|OPENAI_API_KEY/)
    expect(text).toContain('gpt-6.1-sol')
    expect(sshArgs('true')).toEqual(['ssh', CODEX_HOST, 'true'])
  })
  test.each(['new', 'existing', 'linked', 'wrong cwd'])('collab1 extraction modes keep a private run and readable archive (%s)', async kind => {
    const root = scratch(), source = join(root, 'source'), remote = remoteDirectory(sha, '1234567890abcdef')
    mkdirSync(join(source, 'nested'), { recursive: true })
    writeFileSync(join(source, 'nested/readable'), 'fixture bytes\n')
    writeFileSync(join(source, 'nested/executable'), '#!/bin/sh\nexit 0\n')
    for (const [path, mode] of [['nested', 0o755], ['nested/readable', 0o644], ['nested/executable', 0o755]] as const) chmodSync(join(source, path), mode)
    const archive = Bun.spawnSync(['tar', '-c', '-f', '-', '-C', source, 'nested'], { env: hostSafeChildEnv(root, { tools: ['tar'] }), stdout: 'pipe', stderr: 'pipe', timeout: 5000 })
    expect(archive.exitCode).toBe(0)
    const calls: { argv: string[]; input?: Uint8Array }[] = []
    await startCollab({ async call(argv, input) { calls.push({ argv, input }); return { code: 0, text: '' } } }, remote, archive.stdout, '/fixture/kit', sha)
    const parent = join(root, 'cscb-sched-lanes'), runDir = join(root, remote), tree = join(runDir, 'tree')
    if (kind === 'existing') { mkdirSync(parent); chmodSync(parent, 0o755) }
    const cwd = kind === 'wrong cwd' ? scratch() : root
    const target = scratch()
    if (kind === 'linked') {
      chmodSync(target, 0o755)
      symlinkSync(target, parent)
    }
    const unpack = calls[0]!.argv[2]!
    const run = () => Bun.spawnSync(['bash', '-c', unpack], { cwd, stdin: calls[0]!.input, env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir', 'chmod', 'tar'] }), stdout: 'pipe', stderr: 'pipe', timeout: 5000 })
    const extracted = run()
    assertNoLeak({ calls, stdout: extracted.stdout, stderr: extracted.stderr })
    expect(extracted.signalCode ?? null).toBeNull()
    const mode = (path: string) => statSync(path).mode & 0o777
    if (kind === 'linked' || kind === 'wrong cwd') {
      expect(extracted.exitCode).not.toBe(0)
      expect(existsSync(runDir)).toBe(false)
      if (kind === 'linked') {
        expect(lstatSync(parent).isSymbolicLink()).toBe(true)
        expect(mode(target)).toBe(0o755)
        expect(readdirSync(target)).toEqual([])
      } else expect(readdirSync(cwd)).toEqual([])
      return
    }
    expect(extracted.exitCode).toBe(0)
    expect(mode(parent)).toBe(0o700); expect(mode(runDir)).toBe(0o700)
    expect(mode(tree)).toBe(0o755); expect(mode(join(tree, 'nested'))).toBe(0o755)
    expect(mode(join(tree, 'nested/readable'))).toBe(0o644)
    expect(mode(join(tree, 'nested/executable'))).toBe(0o755)
    expect(readFileSync(join(tree, 'nested/readable'), 'utf8')).toBe('fixture bytes\n')
    expect(unpack).toBe(`umask 077; test "$(pwd -P)" = "$HOME" && ! test -L cscb-sched-lanes && mkdir -p -m 700 cscb-sched-lanes && test -O cscb-sched-lanes && test -d cscb-sched-lanes && chmod 700 cscb-sched-lanes && mkdir -m 700 '${remote}' && umask 022 && mkdir '${remote}/tree' && tar -x -C '${remote}/tree'`)
    const before = treeDigest(tree), repeated = run()
    expect(repeated.exitCode).not.toBe(0); expect(treeDigest(tree)).toBe(before)
    assertNoLeak({ archive: { stderr: archive.stderr }, extracted: { stdout: extracted.stdout, stderr: extracted.stderr }, repeated: { stdout: repeated.stdout, stderr: repeated.stderr } })
  })
  test('collab1 launch modes repair the copied kit, explicitly set 022 and retain private evidence and manifest', async () => {
    const root = scratch(), remote = remoteDirectory(sha, '1234567890abcdef'), calls: string[][] = []
    await startCollab({ async call(argv) { calls.push(argv); return { code: 0, text: '' } } }, remote, new Uint8Array(), '/fixture/kit', sha)
    const runner = `umask 022; export PATH="$HOME/.local/bin:$PATH"; exec bun "$HOME/${remote}/kit/scripts/sched-lanes/collab1-remote.ts" "$HOME/${remote}" ${sha} ${CODEX_MODEL} scripts/ci-run.ts "$(date -u +%Y%m%dt%H%M%Sz)-slcodex1"`
    const launch = calls[2]![2]!
    expect(launch).toBe(`chmod -R u=rwX,go=rX '${remote}/kit' && (umask 077; nohup bash -lc '${runner}' >'${remote}/launch.log' 2>&1 </dev/null &)`)
    const syntax = Bun.spawnSync(['bash', '-n'], { stdin: Buffer.from(launch), env: hostSafeChildEnv(root, { tools: ['bash'] }), stdout: 'pipe', stderr: 'pipe', timeout: 1000 })
    expect(syntax.exitCode).toBe(0)
    // With no uploaded kit, permission preparation must fail before any launch.
    const missing = Bun.spawnSync(['bash', '-c', launch], { cwd: root, env: hostSafeChildEnv(root, { tools: ['bash', 'chmod'] }), stdout: 'pipe', stderr: 'pipe', timeout: 1000 })
    expect(missing.exitCode).not.toBe(0)
    const kit = join(root, remote, 'kit')
    mkdirSync(join(kit, 'base/docker'), { recursive: true, mode: 0o700 })
    writeFileSync(join(kit, 'base/Dockerfile'), 'fixture', { mode: 0o600 })
    writeFileSync(join(kit, 'base/docker/install.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const fixModes = launch.slice(0, launch.indexOf(' && ('))
    const fixed = Bun.spawnSync(['bash', '-c', fixModes], { cwd: root, env: hostSafeChildEnv(root, { tools: ['bash', 'chmod'] }), stdout: 'pipe', stderr: 'pipe', timeout: 1000 })
    expect(fixed.exitCode).toBe(0)
    const mode = (path: string) => statSync(path).mode & 0o777
    expect(mode(join(root, remote))).toBe(0o700)
    for (const path of ['', 'base', 'base/docker']) expect(mode(join(kit, path))).toBe(0o755)
    expect(mode(join(kit, 'base/Dockerfile'))).toBe(0o644)
    expect(mode(join(kit, 'base/docker/install.sh'))).toBe(0o755)
    // Execute the captured inner wrapper against an inert scratch bun, never
    // the remote helper or either test runner. A restrictive caller mask loses.
    mkdirSync(join(root, '.local/bin'), { recursive: true })
    writeFileSync(join(root, '.local/bin/bun'), '#!/bin/sh\numask > "$HOME/runner-mask"\nprintf "%s\\n" "$@" > "$HOME/runner-args"\nmkdir "$HOME/generated-context"\n: > "$HOME/generated-package"\n', { mode: 0o755 })
    const inner = launch.match(/nohup bash -lc '([^']+)'/)![1]!
    const launched = Bun.spawnSync(['bash', '-c', `umask 077; ${inner}`], { cwd: root, env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir', 'date'] }), stdout: 'pipe', stderr: 'pipe', timeout: 1000 })
    expect(launched.exitCode).toBe(0)
    expect(launched.stdout.toString()).toBe('')
    expect(launched.stderr.toString()).toBe('')
    expect(parseInt(readFileSync(join(root, 'runner-mask'), 'utf8').trim(), 8)).toBe(0o022)
    expect(readFileSync(join(root, 'runner-args'), 'utf8').trim().split('\n')).toEqual([join(kit, 'scripts/sched-lanes/collab1-remote.ts'), join(root, remote), sha, CODEX_MODEL, 'scripts/ci-run.ts', expect.stringMatching(/^\d{8}t\d{6}z-slcodex1$/)])
    expect(mode(join(root, 'generated-context'))).toBe(0o755)
    expect(mode(join(root, 'generated-package'))).toBe(0o644)
    // The remote admission harness below exercises the actual evidence and manifest writes.
    assertNoLeak({ calls, observations: [syntax, missing, fixed, launched].map(r => ({ stdout: r.stdout, stderr: r.stderr })), mask: writtenFile(join(root, 'runner-mask')), args: writtenFile(join(root, 'runner-args')) })
  })
  test.skipIf(!mkfifoAvailable())('collab1 captured launch keeps failing bun output in a private remote launch.log (requires mkfifo)', async () => {
    const root = scratch(), remote = remoteDirectory(sha, '1234567890abcdef'), calls: string[][] = []
    const runDir = join(root, remote), bin = join(root, '.local/bin'), shims = join(root, 'shims')
    mkdirSync(join(runDir, 'kit'), { recursive: true, mode: 0o700 })
    mkdirSync(bin, { recursive: true }); mkdirSync(shims)
    const finished = join(root, 'finished')
    makeFifo(finished)
    const token = fakeToken('', 'pre-start-failure')
    writeFileSync(join(root, 'fake-output'), token, { mode: 0o600 })
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\ncat "$HOME/fake-output"\ncat "$HOME/fake-output" >&2\nprintf "finished\\n" > "$HOME/finished"\nexit 1\n', { mode: 0o755 })
    // Preserve the scratch HOME instead of reading the host's login profiles.
    writeFileSync(join(shims, 'bash'), '#!/bin/sh\n[ "$1" = "-lc" ] || exit 90\nexec /bin/bash -c "$2"\n', { mode: 0o755 })
    await startCollab({ async call(argv) { calls.push(argv); return { code: 0, text: '' } } }, remote, new Uint8Array(), '/fixture/kit', sha)
    const launched = Bun.spawnSync(['/bin/bash', '-c', calls[2]![2]!], {
      cwd: root, env: hostSafeChildEnv(root, { tools: ['chmod', 'nohup', 'cat'], pathDirs: [shims] }), stdout: 'pipe', stderr: 'pipe', timeout: 5000,
    })
    expect(launched.exitCode).toBe(0)
    const completed = Bun.spawnSync(['cat', finished], {
      env: hostSafeChildEnv(root, { tools: ['cat'] }), stdout: 'pipe', stderr: 'pipe', timeout: COLLAB_LAUNCH_HANDSHAKE_TIMEOUT_MS,
    })
    assertNoLeak({ calls, stdout: launched.stdout, stderr: launched.stderr, completion: { stdout: completed.stdout, stderr: completed.stderr } })
    expect(completed.exitCode).toBe(0)
    expect(completed.stdout.toString()).toBe('finished\n')
    expect(completed.stderr.toString()).toBe('')
    const log = join(runDir, 'launch.log')
    expect(existsSync(log)).toBe(true)
    expect(statSync(runDir).mode & 0o777).toBe(0o700)
    expect(statSync(log).mode & 0o777).toBe(0o600)
    expect(readFileSync(log, 'utf8').split(token).length - 1).toBe(2)
    expect(readdirSync(runDir).sort()).toEqual(['kit', 'launch.log'])
  }, COLLAB_LAUNCH_HANDSHAKE_TIMEOUT_MS + 15_000)
  const unreachable = 'collab1 unreachable or unfinished; verify operator SSH host key/bastion, then resume'
  function failedManifest(): CollabManifest {
    return { version: 1, hostname: CODEX_HOST, commit: sha, model: CODEX_MODEL, startedAt: '2026-12-06T00:00:00Z',
      endedAt: '2026-12-06T00:00:01Z', laneExit: null, reportExit: null, heavyExit: null,
      outcome: 'FAIL', reason: 'base build failed', exportHash: null }
  }
  function runSender(root: string, command: string) {
    return Bun.spawnSync(['bash', '-c', command], {
      cwd: root, env: hostSafeChildEnv(root, { tools: ['bash', 'seq', 'cat', 'bun'] }),
      stdout: 'pipe', stderr: 'pipe', timeout: COLLAB_WAIT_CHILD_TIMEOUT_MS,
    })
  }
  test.each([
    ['never started', false, null, 125, 8],
    ['started and unfinished', true, null, 124, 1920],
    ['started then completed', true, 10, 0, 10],
    ['manifest at startup deadline', false, 8, 0, 8],
    ['manifest already present', false, 0, 0, 0],
  ] as const)('collab1 wait executes in bash: %s', async (_name, started, manifestAt, code, polls) => {
    const root = scratch(), remote = remoteDirectory(sha, '1234567890abcdef'), calls: string[][] = []
    const runDir = join(root, remote), manifest = JSON.stringify(failedManifest())
    mkdirSync(runDir, { recursive: true })
    if (manifestAt !== null) stageCollabKit(repo, join(runDir, 'kit'))
    if (started) writeFileSync(join(runDir, 'started'), '')
    if (manifestAt === 0) writeFileSync(join(runDir, 'manifest.json'), manifest)
    const caught = await expectRejection(collectCollab({ async call(argv) { calls.push(argv); return { code: 255, text: '' } } }, remote, root))
    assertNoLeak(caught)
    expect(caught).toMatchObject({ message: unreachable })
    // Only sleep is accelerated; execute the actual captured wait unchanged.
    // Record the final count once, including explicit exits, rather than doing
    // filesystem I/O on every poll. The EXIT trap preserves the wait's status.
    const sleep = `polls=0; trap 'printf "%s" "$polls" > polls' EXIT; sleep() { test "$1" = 15 || exit 99; polls=$((polls + 1)); if test "$polls" = ${manifestAt ?? -1}; then printf '%s' '${manifest}' > '${remote}/manifest.json'; fi; }; `
    const waited = runSender(root, sleep + calls[0]![2]!)
    assertNoLeak({ calls, stdout: waited.stdout, stderr: waited.stderr })
    expect(waited.exitCode).toBe(code)
    expect(waited.stdout.toString()).toBe(code === 0 ? manifest : '')
    expect(waited.stderr.toString()).toBe('')
    expect(readFileSync(join(root, 'polls'), 'utf8')).toBe(String(polls))
    expect(calls).toHaveLength(1)
    expect(calls[0]![2]).not.toContain('launch.log')
  }, COLLAB_WAIT_CASE_TIMEOUT_MS)
  test.each([125, 124, 255, 1])('collab1 collection maps transport exit %s without returning remote text', async code => {
    const root = scratch(), calls: string[][] = [], token = fakeToken('', 'wait-failure')
    let caught: unknown
    try { await collectCollab({ async call(argv) { calls.push(argv); return { code, text: token } } }, remoteDirectory(sha, '1234567890abcdef'), root) }
    catch (error) { caught = error }
    assertNoLeak({ caught, calls, output: writtenFile(root) })
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe(code === 125
      ? 'collab1 runner never started; check launch.log in its run directory on collab1 if present, then use a new empty sibling output directory'
      : unreachable)
    expect(calls).toHaveLength(1)
    expect(readdirSync(root)).toEqual([])
  })
  test.each(['starting', 'started', 'wrong remote'])('collab1-part reports resume refusal for %s without remote output', async scenario => {
    const mismatch = scenario === 'wrong remote', phase = mismatch ? 'started' : scenario
    const output = scratch(), tree = join(output, 'collab1-upload/tree'), calls: string[][] = []
    mkdirSync(tree, { recursive: true })
    const record = { commit: sha, remote: remoteDirectory(mismatch ? 'b'.repeat(40) : sha, '1234567890abcdef'), phase, treeHash: treeDigest(tree) }
    saveJson(join(output, 'collab1-state.json'), record)
    const token = fakeToken('', 'never-started-transport')
    const result = await capturedDriver(output, () => runCollabPart([sha, '--output', output, '--resume'], {
      async call(argv) { calls.push(argv); return { code: 125, text: token } },
    }))
    assertNoLeak({ result, calls, output: writtenFile(output) })
    const reason = mismatch ? 'collab1 resume identity differs'
      : 'collab1 runner never started; check launch.log in its run directory on collab1 if present, then use a new empty sibling output directory'
    expect(result).toEqual({ code: 1, stdout: `SCHED-LANES-COLLAB1 FAIL ${sha} ${reason}\n`, stderr: '' })
    expect(JSON.parse(readFileSync(join(output, 'collab1-failure.json'), 'utf8'))).toEqual({ commit: sha, outcome: 'FAIL', reason })
    expect(JSON.parse(readFileSync(join(output, 'collab1-state.json'), 'utf8'))).toEqual(record)
    expect(calls.map(call => call.slice(0, 2))).toEqual(mismatch ? [] : [['ssh', CODEX_HOST]])
    expect(readdirSync(output).sort()).toEqual(['collab1-failure.json', 'collab1-state.json', 'collab1-upload'])
  })
  async function checkSender(kind: string) {
    const certified = kind.startsWith('certified ')
    const root = scratch(), remote = remoteDirectory(sha, '1234567890abcdef'), output = scratch()
    const run = join(root, remote), path = join(run, 'manifest.json'), files = join(run, 'evidence')
    const log = join(files, 'run.log'), secret = fakeToken('', 'remote-only')
    stageCollabKit(repo, join(run, 'kit'))
    mkdirSync(files)
    writeFileSync(log, 'passed\n', { mode: 0o600 })
    if (kind === 'forbidden export') mkdirSync(join(files, '.codex'))
    // Resume verifies the contents even when the sender saved a matching digest.
    if (kind === 'certified contaminated resume') writeFileSync(log, 'access_token=' + secret)
    const verifier = join(run, 'kit/scripts/sched-lanes/collab1-remote.ts')
    const planted = kind === 'planted startup' || kind === 'invalid with planted startup'
    if (planted) {
      // The verifier, its imports and Bun startup files on the sender are untrusted.
      const preload = join(root, 'preload.ts')
      writeFileSync(preload, 'process.stdout.write("unexpected preload")')
      writeFileSync(join(root, '.bunfig.toml'), 'preload = ["./preload.ts"]\n')
      writeFileSync(join(root, 'bunfig.toml'), 'preload = ["./preload.ts"]\n')
      writeFileSync(join(root, '.env'), 'BUN_OPTIONS=--preload=./preload.ts\n')
      const context = join(run, 'kit/scripts/sched-lanes/context.ts')
      writeFileSync(context, 'process.stdout.write("unexpected module")\n' + readFileSync(context, 'utf8'))
    }
    if (kind === 'stale verifier') {
      writeFileSync(verifier, 'export function exportManifest(remote) { return JSON.parse(require("node:fs").readFileSync(remote + "/manifest.json")) }')
    }
    const expected: CollabManifest = kind === 'FAIL'
      ? { ...failedManifest(), reason: 'collab1 setup, runner or evidence failed; inspect locally' }
      : { ...failedManifest(), laneExit: 0, reportExit: 3, heavyExit: 0, outcome: 'PASS',
          reason: 'all Codex runners passed', exportHash: treeDigest(files) }
    if (kind === 'wrong report exit' || kind === 'invalid with planted startup') expected.reportExit = 0
    if (kind === 'reversed times') expected.endedAt = '2026-12-05T23:59:59Z'
    if (kind === 'old flat proof') expected.exportHash = createHash('sha256').update(['run.log', 0o600, 7, 'passed\n', ''].join('\0')).digest('hex')
    if (certified) Object.assign(expected, failedGate)
    if (kind === 'certified lane exit 1') expected.laneExit = 1
    if (kind === 'certified report exit 3') expected.reportExit = 3
    if (kind === 'certified heavy exit 0') expected.heavyExit = 0
    if (kind.endsWith('heavy site') && kind !== 'null heavy site') {
      Object.assign(expected, { laneExit: 0, reportExit: 3, heavyExit: 1, exportHash: null,
        outcome: 'FAIL', reason: 'collab1 setup, runner or evidence failed; inspect locally',
        heavySite: { site: 'container-create', withhold: 'discard-after-lease-close' } })
    }
    if (kind.includes('login heavy site')) expected.heavySite = { ...expected.heavySite!, login: 'config' }
    if (kind === 'null heavy site') Object.assign(expected, failedManifest(), {
      reason: 'collab1 setup, runner or evidence failed; inspect locally', heavySite: null })
    const badSite = kind === 'malformed heavy site' ? { ...expected.heavySite, error: secret }
      : kind === 'unknown heavy site' ? { site: secret, withhold: 'none' }
      : kind === 'malformed login heavy site' ? { ...expected.heavySite, login: null }
      : kind === 'unknown login heavy site' ? { ...expected.heavySite, login: secret } : undefined
    let raw = JSON.stringify({ ...expected, reason: certified && kind !== 'certified stale reason' ? failedGate.reason : secret,
      ...(badSite ? { heavySite: badSite } : {}), extra: secret, commit: kind === 'wrong commit' ? 'b'.repeat(40) : sha })
    if (kind.startsWith('duplicate ')) raw = duplicatedManifest(expected, kind.slice('duplicate '.length))
    const bytes = Buffer.from(kind === 'oversized' ? raw.padEnd(65537) : raw)
    if (kind === 'invalid encoding') bytes[bytes.indexOf(secret)] = 0xff
    if (kind === 'manifest FIFO') makeFifo(path)
    else writeFileSync(path, bytes)
    function redirect(file: string, link = symlinkSync) {
      const other = join(root, 'external')
      renameSync(file, other)
      link(other, file)
    }
    switch (kind) {
      case 'manifest symlink': redirect(path); break
      case 'manifest hardlink': redirect(path, linkSync); break
      case 'linked parent': redirect(run); break
      case 'linked verifier': redirect(verifier); break
      case 'hardlinked verifier': linkSync(verifier, join(root, 'sibling')); break
      case 'login in run': {
        const home = join(run, 'private')
        mkdirSync(home)
        symlinkSync(home, join(root, '.codex'))
        break
      }
      case 'new private name': mkdirSync(join(files, secret)); break
      case 'certified stale digest':
      case 'changed content': writeFileSync(log, secret); break
      case 'changed mode': chmodSync(log, 0o644); break
      case 'certified symlink':
      case 'linked file': redirect(log); break
      case 'certified hard link': linkSync(log, join(root, 'alias')); break
    }
    const calls: string[][] = []
    const transfer = kind === 'PASS' || kind === 'stale verifier' || kind === 'planted startup' || kind === 'certified FAIL'
    const valid = transfer || kind === 'FAIL' || kind === 'heavy site' || kind === 'null heavy site' || kind === 'login heavy site'
    const collectOnce = () => collectCollab({ async call(argv) {
      calls.push(argv)
      if (argv[0] === 'scp') {
        if (transfer) cpSync(files, argv.at(-1)!, { recursive: true })
        return { code: 0, text: '' }
      }
      const sent = runSender(root, argv[2]!)
      assertNoLeak({ stdout: sent.stdout, stderr: sent.stderr })
      expect(sent.signalCode ?? null).toBeNull()
      expect(sent.stderr.toString()).toBe('')
      expect(sent.stdout.toString()).toBe(valid ? JSON.stringify(expected) : '')
      expect(sent.exitCode).toBe(valid ? 0 : 1)
      return { code: sent.exitCode, text: sent.stdout.toString() }
    } }, remote, output)
    if (valid) {
      const result = await collectOnce()
      assertNoLeak({ result, output: writtenFile(output) })
      expect(result).toEqual(expected)
      expect(JSON.parse(readFileSync(join(output, 'collab1/manifest.json'), 'utf8'))).toEqual(expected)
      if (transfer) {
        expect(calls[1]).toEqual(['scp', '-r', '-p', `${CODEX_HOST}:${remote}/evidence`, join(output, 'collab1/evidence')])
        expect(statSync(join(output, 'collab1/evidence/run.log')).mode & 0o777).toBe(0o600)
        assertNoLeak(calls)
        calls.length = 0
        const reused = await collectOnce()
        assertNoLeak({ reused, output: writtenFile(output) })
        expect(reused).toEqual(expected)
      }
    } else {
      const error = await expectRejection(collectOnce())
      assertNoLeak(error)
      expect(error).toMatchObject({ message: unreachable })
      expect(readdirSync(output)).toEqual([])
    }
    assertNoLeak(calls)
    expect(calls.map(call => call[0])).toEqual(['ssh'])
    expect(calls[0]!.slice(0, 2)).toEqual(['ssh', CODEX_HOST])
    expect(calls[0]![2]).toContain(remote + '/manifest.json')
    expect(calls[0]![2]).not.toContain('nohup')
    expect(existsSync(join(run, 'started'))).toBe(false)
  }
  test.each([
    'PASS', 'FAIL', 'manifest symlink', 'manifest hardlink', 'invalid encoding', 'oversized', 'wrong commit',
    'linked parent', 'linked verifier', 'hardlinked verifier', 'changed content', 'changed mode', 'linked file',
    'wrong report exit', 'reversed times', 'login in run', 'forbidden export', 'new private name', 'old flat proof',
    'stale verifier', 'planted startup', 'invalid with planted startup',
    'certified FAIL', 'certified stale digest', 'certified stale reason', 'certified symlink', 'certified hard link',
    'certified contaminated resume', 'certified lane exit 1', 'certified report exit 3', 'certified heavy exit 0',
    'heavy site', 'null heavy site', 'malformed heavy site', 'unknown heavy site',
    'login heavy site', 'malformed login heavy site', 'unknown login heavy site',
    ...duplicateCases.map(([name]) => 'duplicate ' + name),
  ])('collab1 sender checks the manifest and export before transfer: %s', checkSender, 2 * COLLAB_WAIT_CHILD_TIMEOUT_MS + 5000)
  test.skipIf(!mkfifoAvailable())('collab1 sender refuses manifest FIFO (requires mkfifo)',
    () => checkSender('manifest FIFO'), COLLAB_WAIT_CASE_TIMEOUT_MS)

  test.each([
    ['parent', 'Unsafe or unreadable output entry'],
    ['manifest', 'Context/archive contains a non-regular file'],
    ['dangling manifest', 'Codex login home must be separate from all build inputs.'],
    ['evidence', 'Unsafe or unreadable output entry'],
    ['dangling evidence', 'Unsafe or unreadable output entry'],
    ['different evidence', 'Existing collab1 evidence differs; never overlay it'],
  ])('collab1 refuses %s at the destination before recursive copy', async (kind, reason) => {
    const root = scratch(), external = scratch(), calls: string[][] = [], remote = remoteDirectory(sha, '1234567890abcdef')
    const dest = join(root, 'collab1'), evidence = join(dest, 'evidence')
    const target = join(external, 'private'), bytes = fakeCodexGrant().bytes
    writeFileSync(target, bytes)
    if (kind === 'parent') symlinkSync(external, dest)
    else {
      mkdirSync(dest)
      if (kind === 'different evidence') mkdirSync(evidence)
      else symlinkSync(kind.startsWith('dangling') ? join(external, 'absent') : kind === 'manifest' ? target : external,
        join(dest, kind.endsWith('manifest') ? 'manifest.json' : 'evidence'))
    }
    const error = await expectRejection(collectCollab({ async call(argv) {
      calls.push(argv)
      return { code: 0, text: JSON.stringify(goodCollab.manifest) }
    } }, remote, root))
    assertNoLeak({ error, calls })
    expect(error).toMatchObject({ message: reason })
    expect(calls.map(call => call[0])).toEqual(['ssh'])
    expect(readdirSync(external)).toEqual(['private'])
    expect(readFileSync(target).equals(bytes)).toBe(true)
    expect(readdirSync(dest)).toEqual([kind === 'parent' ? 'private' : kind.endsWith('manifest') ? 'manifest.json' : 'evidence'])
  })
  test.each([
    ['login in output', 'Codex login home must be separate from all build inputs.'],
    ['forbidden reuse', 'credential path refused in evidence'],
    ['forbidden copy', 'credential path refused in evidence'],
    ['added directory', 'Incomplete collab1 evidence transfer'],
    ...['oversized status', 'oversized script log'].flatMap(input =>
      ['copy', 'reuse'].map(branch => [`${input} ${branch}`, 'collab1 test-78 first-delivery evidence invalid'])),
  ])('collab1 checks the received tree and manifest: %s', async (kind, reason) => {
    const root = scratch(), p = plan(), { files, m } = collabFixture(scratch(), p)
    const remote = remoteDirectory(sha, '1234567890abcdef'), calls: string[][] = []
    const dest = join(root, 'collab1'), path = join(dest, 'manifest.json'), received = join(dest, 'evidence')
    if (kind.startsWith('forbidden')) mkdirSync(join(files, '.codex'))
    const manifest = { ...m, reason: 'all Codex runners passed', exportHash: treeDigest(files) }
    // Damage only the received copy. Size refusal must precede the stale digest error.
    const receive = (target: string) => {
      cpSync(files, target, { recursive: true })
      const dir = join(target, 'lane')
      if (kind.startsWith('oversized status')) writeStatus(dir, ci.readStatusFile(dir)!,
        { kind: 'edit', what: kind, edit: text => text.padEnd(64 * 1024 + 1) })
      if (kind.startsWith('oversized script log')) {
        const log = ci.shardScriptLogPath(join(dir, ci.SHARD_DIR_PREFIX + '1'), 'test-78-fmk-real-codex-bot.sh')
        truncateSync(log, 32 * 1024 * 1024 + 1)
      }
    }
    if (kind.endsWith(' reuse')) receive(received)
    const login = makeFakeCodexHome(kind === 'login in output' ? root : scratch()), old = process.env.CODEX_HOME
    try {
      process.env.CODEX_HOME = login.home
      const error = await expectRejection(collectCollab({ async call(argv) {
        calls.push(argv)
        if (argv[0] === 'scp') {
          receive(argv.at(-1)!)
          if (kind === 'added directory') mkdirSync(join(received, 'unexpected'))
        }
        return { code: 0, text: JSON.stringify(manifest) }
      } }, remote, root))
      assertNoLeak({ error, calls })
      expect(error).toMatchObject({ message: reason })
      const copied = kind.endsWith(' copy') || kind === 'added directory'
      expect(calls.map(call => call[0])).toEqual(copied ? ['ssh', 'scp'] : ['ssh'])
      expect(readFileSync(login.auth).equals(fakeCodexGrant().bytes)).toBe(true)
      expect(existsSync(path)).toBe(copied)
      if (kind === 'login in output') expect(existsSync(dest)).toBe(false)
      else assertNoLeak(writtenFile(dest))
      if (copied) expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(manifest)
      if (kind === 'added directory') {
        const merged = await readCollabEvidence(root, p, modules, repo)
        assertNoLeak(merged)
        expect(merged.problems).toEqual(['collab1 part missing or invalid: collab1 evidence missing or changed'])
        expect(merged.native).toBeUndefined()
      }
    } finally {
      if (old === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = old
    }
  })
  test.each([['keep', 'PASS'], ['strip', 'PASS'], ['keep', 'FAIL'], ['strip', 'FAIL']] as const)(
    'collab1 evidence preserves export modes under scp umask 0077 (%s -p, %s)', async (mode, outcome) => {
    const stripPreserve = mode === 'strip'
    const root = scratch(), fixture = join(root, 'source'), output = join(root, 'output')
    const remote = remoteDirectory(sha, '1234567890abcdef'), destination = join(output, 'collab1/evidence')
    const files = [['lane/package/test.tgz', 0o444], ['private.log', 0o600], ['report.txt', 0o644]] as const
    for (const [name, mode] of files) {
      const path = join(fixture, name)
      mkdirSync(resolve(path, '..'), { recursive: true })
      writeFileSync(path, name + '\n'); chmodSync(path, mode)
    }
    const manifest: CollabManifest = { ...failedManifest(), exportHash: treeDigest(fixture), ...(outcome === 'FAIL'
      ? failedGate : { laneExit: 0, reportExit: 3, heavyExit: 0, outcome, reason: 'all Codex runners passed' }) }
    const calls: string[][] = []
    const collection = collectCollab({ async call(argv) {
      calls.push(argv)
      if (argv[0] === 'scp') {
        const effective = stripPreserve ? argv.filter(arg => arg !== '-p') : argv
        cpSync(fixture, effective.at(-1)!, { recursive: true })
        // OpenSSH 9+ SFTP downloads add owner-write and apply the local umask
        // unless -p restores the remote modes. Do not change process.umask().
        for (const [name] of files) {
          const mode = statSync(join(fixture, name)).mode & 0o777
          chmodSync(join(effective.at(-1)!, name), effective.includes('-p') ? mode : (mode | 0o200) & ~0o077)
        }
      }
      return { code: 0, text: JSON.stringify(manifest) }
    } }, remote, output)
    if (stripPreserve) {
      const error = await expectRejection(collection)
      assertNoLeak(error)
      expect(error).toMatchObject({ message: 'Incomplete collab1 evidence transfer' })
      expect(treeDigest(destination)).not.toBe(manifest.exportHash)
    } else {
      expect(await collection).toEqual(manifest)
      expect(manifest.exportHash).toBe(treeDigest(destination))
    }
    for (const [name, mode] of files) {
      expect(statSync(join(destination, name)).mode & 0o777).toBe(stripPreserve ? (mode | 0o200) & ~0o077 : mode)
      expect(readFileSync(join(destination, name))).toEqual(readFileSync(join(fixture, name)))
    }
    assertNoLeak({ calls, output: writtenFile(output) })
  })
  test('failed or unconfirmed SSH never retries; model and copied secrets refuse', async () => {
    let calls = 0, caught: unknown
    const token = fakeToken('sk-ant-', 'ssh-failure')
    try { await startCollab({ async call() { calls++; return { code: 255, text: token } } }, remoteDirectory(sha, '1234567890abcdef'), new Uint8Array(), '/tmp/kit', sha) }
    catch (error) { caught = error }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toContain('SSH/archive failed')
    assertNoLeak(caught)
    expect(calls).toBe(1)
    expect(() => verifyModel('gpt-6-astra', CODEX_MODEL)).toThrow()
    expect(() => verifyModel(CODEX_MODEL, CODEX_MODEL)).not.toThrow()
    const root = scratch(); writeFileSync(join(root, 'evidence.log'), 'normal report')
    expect(scanCopiedFiles(root, scrubDiagnosticText)).toBe(false)
    writeFileSync(join(root, 'evidence.log'), `Bearer ${fakeToken('', 'scanner-input')}`)
    expect(scanCopiedFiles(root, scrubDiagnosticText)).toBe(true)
    const p = plan(), output = scratch()
    expect(mergeVerdict(output, p, evidence(p, output), modules).outcome).toBe('FAIL')
  })
})


function laneFrom(root: string) { return JSON.parse(readFileSync(join(root, 'collab1/evidence/lane/results.json'), 'utf8')) as ci.Results }
const gateFailureLine = 'FAIL: codex-bot switch-queued-input-lost'
const imageRecord = (proof: ci.CodexImageProof) => `recorded: codex-image ${JSON.stringify(proof)}\n`
const botRecordsFile = 'tests/integration/fixtures/codex-bot-records.ts'
const firstCheck = 'recorded: codex-bot first-delivery '

// Synthetic Test 78 summary only. Move the producer fixture's three Starts
// into the remote interval together, leaving ordinals and byte offsets intact.
function syntheticFirstDeliveries(release: ci.CodexImageProof['install'], epoch = Date.parse(collabStartedAt) + 2000, reuseDelayMs = 0) {
  const id = 'a'.repeat(24), install = { selected: `/opt/codex/${release.version}/codex`, release }
  const run = firstRunLine({ id, began: epoch + 100, install })
  const checks = botStarts().flatMap(({ kind, leg }, i) => {
    const seq = i + 1, base = epoch + 3000 * i + (kind === 'reuse' ? reuseDelayMs : 0)
    const check = { kind, leg, verdict: 'PASS', run: id, version: release.version, instance: 'cscb_codex78',
      calledAt: base + 600, selectedAt: base + 650, returnedAt: base + 700, dispatch: 1,
      firstSeq: seq, binding: seq, textAt: base + 1001, enterAt: base + 1002,
      receipt: { seq, binding: seq, offset: 260, at: base + 1030, deliveredAt: base + 1040, completedAt: base + 1070 } }
    return [firstCheck + JSON.stringify(check), `recorded: codex-bot ${leg} PASS`]
  })
  return [run, ...checks, ''].join('\n')
}

function writeCollabLane(files: string, p: Plan, proof: ci.CodexImageProof, failure?: string) {
    mkdirSync(join(files, 'lane'), { recursive: true })
    // ci-run's fr20 lane assigns the longer bot gate to shard 1.
    const laneJobs = ['test-78', 'test-41'].map(key => p.jobs.find(j => j.key === key)!)
    const line = 'SELECTIVE (test-1 test-41 test-78): ' + (failure ?? 'PASS')
    const owner = { runId: '20261206t000000z-slcodex1', pid: 1234 }
    writeStatus(join(files, 'lane'), makeStatus({ ...owner, startMs: Date.parse(collabStartedAt), deadlineMinutes: 60, phase: 'merge' }))
    const root = resolve(files, '..')
    const runs = laneJobs.map((job, i) => ci.shardRunPlan({
      owner, runDir: join(root, 'run'), shard: i + 1, assigned: job.scripts, canary: String(i + 1).repeat(ci.CANARY_LENGTH),
      failFileNames: [], faults: [], pinnedImageId: laneImage, driftImageId: null, tarballPath: join(root, 'run/package/test.tgz'),
      performanceLockSource: join(root, ci.PERFORMANCE_LOCK_FILE), codexLoginSource: join(root, '.codex/auth.json'),
      env: { CODEX_TEST_MODEL: CODEX_MODEL, CODEX_HOST_CONFIG_KEYS: '' },
    }))
    const lane = makeResults({ ...owner, codexModel: CODEX_MODEL, codexNative: proof,
      timing: { buildSeconds: 1, baseBuildSeconds: 0, totalSeconds: collabLaneSeconds },
      images: { pinned: laneImage, drift: null, retag: null, retagMoved: false },
      invocation: { args: CODEX_CI_ARGS, selective: true, faults: [] }, verdict: line,
      failures: failure ? [{ line: failure, shard: 1 }] : [],
      scripts: laneJobs.flatMap((job, i) => job.scripts.map(script => {
        const bot = script.startsWith('test-78-'), failLine = bot ? failure ?? null : null
        return { script, shard: i + 1, result: failLine ? 'fail' as const : 'pass' as const, seconds: bot ? 8 : 1, failLine }
      })),
      shardCount: { requested: 2, effective: 2, admitted: 2, started: 2, reasons: [] },
      shards: laneJobs.map((job, i) => ({ shard: i + 1, assigned: job.scripts, expectedSeconds: job.expectedSeconds, limitMinutes: job.timeoutMinutes,
        endedNormally: true, end: 'normal', seconds: i === 0 ? 10 : 2, anonPeak: { bytes: 1, pageCacheBytes: 0, mark: null }, peakPids: 1,
        final: { oomKilled: false, oomKillCount: 0 }, failedReadings: 0,
        packageSha256: 'b'.repeat(64), dependencyFingerprint: 'c'.repeat(64), imageId: laneImage,
        inspection: { codexTmpfs: ci.CODEX_TMPFS, name: runs[i]!.name, imageId: laneImage, mounts: runs[i]!.mounts, networkMode: 'bridge', pidMode: '', ipcMode: 'private',
          privileged: false, memoryBytes: job.memory, memorySwapBytes: job.memory, pidsLimit: ci.SHARD_PIDS_LIMIT,
          nanoCpus: job.cpus * 1e9, labels: {}, autoRemove: false }, inspectionError: null })) })
    writeFileSync(join(files, 'lane/results.json'), ci.serializeResults(lane))
    writeFileSync(join(files, 'lane/verdict.txt'), line + '\n')
    const release = JSON.stringify(proof.install)
    const docker = runs.map(run => ci.dockerRunLogLine(ci.containerRunArgs(run.runArguments)))
    writeFileSync(join(files, 'lane', ci.RUNNER_LOG_FILE_NAME), imageRecord(proof) + docker.join('\n') + '\n')
    for (const gate of lane.scripts.filter(row => codex.isCodexScript(row.script))) {
      const dir = join(files, 'lane', `${ci.SHARD_DIR_PREFIX}${gate.shard}`)
      mkdirSync(dir)
      writeFileSync(ci.shardScriptLogPath(dir, gate.script), fakeAuthLines(gate.script).join('\n') + '\n' + (gate.script.endsWith('-codex-bot.sh')
        ? `recorded: codex-bot native=${release} model=${CODEX_MODEL}\n` + syntheticFirstDeliveries(proof.install)
        : `recorded: codex-native ${release}\nrecorded: codex-model ${CODEX_MODEL}\n`) + (gate.failLine ? gate.failLine + '\n' : ''))
    }
}
function collabFixture(root: string, p: Plan, install = ci.CODEX_RELEASE) {
    const { results: rows, native, manifest: m } = syntheticCollab(p, install)
    const base = join(root, 'collab1'), files = join(base, 'evidence')
    writeCollabLane(files, p, native.lane)
    const release = JSON.stringify(install)
    const heavy = join(files, 'heavy')
    mkdirSync(heavy)
    writeFileSync(join(heavy, 'codex-image.id'), heavyImage + '\n')
    saveJson(join(heavy, 'codex-final.json'), { imageId: heavyImage, running: false, oomKilled: false, exitCode: 0,
      codexTmpfs: ci.CODEX_TMPFS, memoryCapBytes: ci.SHARD_MEMORY_CAP_BYTES + codex.CODEX_EXTRA_MEMORY_BYTES })
    const job = { selection: 'codex-only', version: install.version, codexNative: native.heavy,
      codexModel: CODEX_MODEL, packageSha256: 'b'.repeat(64), results: rows }
    // Keep all three copies identical unless the test explicitly damages one log.
    const writeHeavy = (data = job) => {
      const log = [`recorded: native Codex ${release}`, ...data.results.flatMap(r => [
        `recorded: codex-native ${release}`, ...fakeAuthLines(r.script, r.trial), `real-agent-result: ${JSON.stringify(r)}`,
      ]), ''].join('\n')
      saveJson(join(heavy, 'job-codex.json'), data)
      writeFileSync(join(heavy, 'codex-docker.log'), log)
      writeFileSync(join(heavy, 'run.log'), imageRecord(native.heavy) + log + 'REAL-AGENT-CODEX-VERDICT PASS real-1-1234\n')
    }
    writeHeavy()
    m.exportHash = treeDigest(files)
    const write = () => writeFileSync(join(base, 'manifest.json'), JSON.stringify(m))
    write()
    return { files, rows, m, write, writeHeavy }
}

// Check the clean export before changing just the proof under test. Every
// refusal must survive a fresh digest and be the sole cause of a failed merge.
async function copiedBotFixture() {
  const root = scratch(), p = plan(), { files, m, write, rows } = collabFixture(root, p)
  const gate = laneFrom(root).scripts.find(row => row.script === 'test-78-fmk-real-codex-bot.sh')!
  const path = ci.shardScriptLogPath(join(files, 'lane', ci.SHARD_DIR_PREFIX + gate.shard), gate.script)
  const log = readFileSync(path, 'utf8'), jobs = evidence(p, root)
  async function accept() {
    m.exportHash = treeDigest(files); write()
    const collab = await readCollabEvidence(root, p, modules, repo)
    const verdict = mergeVerdict(root, p, jobs, modules, collab, identity(p))
    assertNoLeak({ collab, verdict, files: writtenFile(join(root, 'collab1')) })
    expect(collab.manifest).toBeDefined()
    expect(collab.results).toEqual(rows)
    expect(collab.results).toHaveLength(15)
    expect(verdict.outcome).toBe('PASS')
    return collab
  }
  const before = await accept()

  function changeLog(changed: string) {
    expect(changed === log).toBe(false)
    writeFileSync(path, changed)
  }
  async function refuse(reason = 'collab1 test-78 first-delivery evidence invalid', tree = repo) {
    m.exportHash = treeDigest(files); write()
    const messages: unknown[][] = []
    const sinks = (['log', 'warn', 'error'] as const).map(method =>
      spyOn(console, method).mockImplementation((...args) => { messages.push(args) }))
    let collab: CollabEvidence
    try { collab = await readCollabEvidence(root, p, modules, tree) }
    catch (error) { assertNoLeak(error); throw error }
    finally { for (const sink of sinks) sink.mockRestore() }
    const verdict = mergeVerdict(root, p, jobs, modules, collab, identity(p))
    const problem = `collab1 part missing or invalid: ${reason}`
    assertNoLeak({ messages, collab, verdict, manifest: writtenFile(join(root, 'collab1/manifest.json')) })
    expect(messages).toEqual([])
    expect(collab.manifest).toEqual({ ...before.manifest!, exportHash: m.exportHash })
    expect(collab.problems).toEqual([problem])
    expect(collab.native).toBeUndefined()
    expect(collab.results).toEqual([])
    expect(verdict.reasons).toEqual([problem])
    expect([verdict.parts.codex, verdict.heavy, verdict.outcome]).toEqual(['FAIL', 'FAIL', 'FAIL'])
    const stdout = await checkedWriteVerdict(root, tree, p, verdict, jobs, identity(p).packageSha256, collab)
    const report = readFileSync(join(root, 'report.md'), 'utf8'), saved = readFileSync(join(root, 'verdict.json'), 'utf8')
    expect(JSON.parse(saved).collab1.problems).toEqual([problem])
    expect(stdout).toContain(problem)
    expect(report).toContain(problem)
    expect(stdout + report + saved).not.toMatch(/recorded: codex-bot|first-delivery-(run|proof)-invalid/)
  }
  return { log, changeLog, accept, refuse, files, m, path, root }
}

describe('retained evidence adapters', () => {
  test.each([
    ['results.json', 'wrong directory'], ['runner.log', 'wrong directory'],
    ['results.json', 'read-only'], ['results.json', 'encoded field in source'],
    ['runner.log', 'env assignment'], ['runner.log', 'extra argument'],
    ['runner.log', 'malformed array'], ['results.json', 'unrelated mount'], ['results.json', 'duplicate key'],
  ] as const)('copied two-shard %s refuses %s with a fresh digest', async (name, damage) => {
    const root = scratch(), p = plan(), { files, m, write, rows } = collabFixture(root, p)
    const before = await readCollabEvidence(root, p, modules, repo)
    assertNoLeak({ before, files: writtenFile(files) })
    expect(before.problems).toEqual([])
    expect(before.native).toEqual(syntheticCollab(p).native)
    expect(before.results).toEqual(rows)
    expect(before.results).toHaveLength(15)
    expect(m.exportHash).toBe(treeDigest(files))
    const path = join(files, 'lane', name), raw = readFileSync(path, 'utf8')
    expect(raw.split('/run/codex-login/auth.json')).toHaveLength(3)
    if (damage === 'wrong directory') {
      mkdirSync(join(files, 'logs'))
      writeFileSync(join(files, 'logs', name), raw)
    } else {
      const changed = damage === 'malformed array' ? raw.replace('"--detach",', '"--detach",NOT_JSON,')
        : damage === 'unrelated mount' ? raw.replace('"inspection": {', '"unrelated": {')
        : damage === 'duplicate key' ? raw.replace('{\n', '{\n  "shards": [],\n')
        : damage === 'read-only' ? raw.replace(/(\/run\/codex-login\/auth.json",\n +"readOnly": )false/, '$1true')
        : damage === 'encoded field in source' ? raw.replace('/.codex/', '/%2561ccess%255Ftoken%253Dopaque/.codex/')
        : damage === 'env assignment' ? raw.replace('CODEX_HOST_CONFIG_KEYS', 'CODEX_HOST_CONFIG_KEYS=opaque')
        : raw.replace('"--detach",', '"--detach","OPENAI_API_KEY=opaque",')
      expect(changed === raw).toBe(false)
      writeFileSync(path, changed)
    }
    m.exportHash = treeDigest(files); write()
    const after = await readCollabEvidence(root, p, modules, repo)
    assertNoLeak({ after, files: writtenFile(join(root, 'collab1')) })
    expect(after.problems).toEqual(['collab1 copied evidence failed existing secret scanner'])
    expect(after.native).toBeUndefined()
    expect(after.results).toEqual([])
  })

  test.each((['41', '78', 'heavy', 'heavy-run'] as const).flatMap(part =>
    (['missing', 'legacy', 'duplicate', 'stale', 'contradictory'] as const).map(kind => [part, kind] as const)))(
    'copied collab1 %s rejects %s lifecycle proof even after a fresh export digest', async (part, kind) => {
      const root = scratch(), p = plan(), { files, m, write } = collabFixture(root, p)
      const gate = laneFrom(root).scripts.find(entry => entry.script.startsWith('test-' + part + '-'))
      const path = gate ? ci.shardScriptLogPath(join(files, 'lane', `${ci.SHARD_DIR_PREFIX}${gate.shard}`), gate.script)
        : join(files, 'heavy', part === 'heavy' ? 'codex-docker.log' : 'run.log')
      const clean = readFileSync(path, 'utf8'), marker = 'recorded: codex-auth-cleaned true'
      const text = kind === 'missing' ? clean.replace(marker, '')
        : kind === 'legacy' ? clean.replace(/^recorded: codex-auth.*$/gm, 'recorded: codex-auth-symlink true')
        : kind === 'duplicate' ? clean.replace(marker, marker + '\n' + marker)
        : kind === 'stale' ? clean.replace('codex-auth-context ', 'codex-auth-context previous-')
        : clean.replace('"persistenceVerified":true', '"persistenceVerified":false')
      expect(text === clean).toBe(false)
      writeFileSync(path, text)
      m.exportHash = treeDigest(files); write()
      const result = await readCollabEvidence(root, p, modules, repo)
      expect(result.problems.length).toBeGreaterThan(0)
      expect(result.native).toBeUndefined()
      assertNoLeak({ result, files: writtenFile(files) })
    })

  test.each(['old-selection', 'missing', 'duplicate', 'extra', 'deduplicated', 'reordered', 'unknown-shard', 'failed', 'notrun', 'malformed', 'wrong-shard', 'shared-shard', 'missing-bootstrap',
    'unfinished-shard', 'reduced-admission', 'cleanup', 'skipped', 'wrong-commit', 'wrong-model', 'wrong-version', 'old-verdict',
    'bot-version', 'bot-model', 'bot-identity-duplicate', 'bot-log-missing', 'json-verdict'] as const)
    ('keyless test-78 evidence rejects %s and fails the combined verdict', async damage => {
      const root = scratch(), p = plan(), fixture = collabFixture(root, p)
      const lane = laneFrom(root), gate = lane.scripts.find(row => row.script === 'test-78-fmk-real-codex-bot.sh')!
      // Mutations affect only this case's independently constructed evidence.
      const changed: any = structuredClone(lane)
      const newGate = changed.scripts.find((row: ci.ResultsScript) => row.script === gate.script)
      if (damage === 'old-selection') { changed.invocation.args = ['--shards', '1', 'test-41-fmk-real-codex.sh']; changed.scripts.pop() }
      if (damage === 'missing') changed.scripts.pop()
      if (damage === 'duplicate') changed.scripts.push({ ...newGate })
      if (damage === 'extra') changed.scripts.push({ ...newGate, script: 'test-999-fmk-extra.sh' })
      if (damage === 'deduplicated') changed.scripts = ci.sortCanonical([...new Set(lane.scripts.map(row => row.script))])
        .map(script => ({ ...lane.scripts.find(row => row.script === script)! }))
      // Exchange gate rows across shards, leaving the same four rows but
      // putting shard 2's gate before its own bootstrap.
      if (damage === 'reordered') [changed.scripts[1], changed.scripts[3]] = [changed.scripts[3], changed.scripts[1]]
      if (damage === 'unknown-shard') newGate.shard = 3
      if (damage === 'failed') newGate.result = 'fail'
      if (damage === 'notrun') newGate.result = 'notrun'
      if (damage === 'malformed') delete newGate.result
      if (damage === 'wrong-shard') newGate.shard = 2
      if (damage === 'shared-shard') { changed.shards[0].assigned.push(gate.script); changed.shards.pop() }
      if (damage === 'missing-bootstrap') changed.shards[1].assigned.shift()
      if (damage === 'unfinished-shard') changed.shards[1].endedNormally = false
      if (damage === 'reduced-admission') changed.shardCount.admitted = 1
      if (damage === 'cleanup') changed.cleanupFailures.push('fixture retirement failed')
      if (damage === 'skipped') changed.skippedChecks.push('package-hash')
      if (damage === 'wrong-commit') fixture.m.commit = 'e'.repeat(40)
      if (damage === 'wrong-model') changed.codexModel = 'wrong-model'
      if (damage === 'wrong-version') {
        fixture.rows[0]!.version = '0.0.1'
        fixture.writeHeavy()
      }
      if (damage === 'old-verdict') writeFileSync(join(fixture.files, 'lane/verdict.txt'), 'SELECTIVE (test-1 test-41): PASS\n')
      const botLog = ci.shardScriptLogPath(join(fixture.files, 'lane', `${ci.SHARD_DIR_PREFIX}${gate.shard}`), gate.script)
      if (damage === 'bot-version') writeFileSync(botLog, readFileSync(botLog, 'utf8').replace(ci.CODEX_RELEASE.version, '0.0.1'))
      if (damage === 'bot-model') writeFileSync(botLog, readFileSync(botLog, 'utf8').replace(`model=${CODEX_MODEL}`, 'model=wrong'))
      if (damage === 'bot-identity-duplicate') writeFileSync(botLog, readFileSync(botLog, 'utf8') + `recorded: codex-bot native=${JSON.stringify(ci.CODEX_RELEASE)} model=${CODEX_MODEL}\n`)
      if (damage === 'bot-log-missing') rmSync(botLog)
      if (damage === 'json-verdict') changed.verdict = 'SELECTIVE (test-1 test-41): PASS'
      // Keep the serialized mount layout, even for an intentionally malformed row.
      saveJson(join(fixture.files, 'lane/results.json'), changed)
      fixture.m.exportHash = treeDigest(fixture.files); fixture.write()
      const collab = await readCollabEvidence(root, p, modules, repo)
      expect(collab.problems.length).toBeGreaterThan(0)
      if (damage.startsWith('bot-')) expect(collab.problems).toEqual(['collab1 part missing or invalid: collab1 gate native identity differs'])
      expect(collab.native).toBeUndefined()
      const verdict = mergeVerdict(root, p, evidence(p, root), modules, collab, identity(p))
      expect(verdict.parts.codex).toBe('FAIL'); expect(verdict.heavy).toBe('FAIL'); expect(verdict.outcome).toBe('FAIL')
      assertNoLeak({ collab, verdict, files: writtenFile(join(root, 'collab1')) })
    })

  test.each((['spawn', 'resume', 'reuse'] as const).flatMap(kind =>
    (['absent', 'failed', 'duplicate', 'malformed', 'stale Start', 'wrong kind', 'wrong leg', 'failed leg',
      'different run', 'later dispatch', 'missing receipt', 'wrong receipt sequence', 'wrong receipt binding',
      'absent version', 'wrong version'] as const).map(damage => [kind, damage] as const)))(
    'copied Test 78 refuses %s proof (%s) despite script PASS', async (kind, damage) => {
      const { log, changeLog, refuse, m } = await copiedBotFixture()
      const line = log.split('\n').find(s => s.startsWith(firstCheck) && JSON.parse(s.slice(firstCheck.length)).kind === kind)!
      const check = JSON.parse(line.slice(firstCheck.length))
      let changed: string
      switch (damage) {
        case 'absent': changed = log.replace(line + '\n', ''); break
        case 'duplicate': changed = log.replace(line, line + '\n' + line); break
        // Keep the deliberately contaminated input separate from all written verdicts.
        case 'malformed': changed = log.replace(line, line + fakeToken('', 'malformed-proof')); break
        case 'failed leg': changed = log.replace(`${check.leg} PASS`, `${check.leg} FAIL`); break
        default:
          if (damage === 'failed') check.verdict = 'FAIL'
          if (damage === 'stale Start') check.calledAt = Date.parse(m.startedAt)
          if (damage === 'wrong kind') check.kind = kind === 'spawn' ? 'resume' : 'spawn'
          if (damage === 'wrong leg') check.leg = 'restart-server'
          if (damage === 'different run') check.run = 'b'.repeat(24)
          if (damage === 'later dispatch') check.dispatch = 2
          if (damage === 'missing receipt') delete check.receipt
          if (damage === 'wrong receipt sequence') check.receipt.seq++
          if (damage === 'wrong receipt binding') check.receipt.binding++
          if (damage === 'absent version') delete check.version
          if (damage === 'wrong version') check.version = '0.0.1'
          changed = log.replace(line, firstCheck + JSON.stringify(check))
      }
      changeLog(changed)
      await refuse()
    })

  test('copied Test 78 accepts gaps between increasing Start sequences and bindings', async () => {
    const { log, changeLog, accept } = await copiedBotFixture()
    // Other sends and session registrations can occur between the three Starts.
    changeLog(log.split('\n').map(line => {
      if (!line.startsWith(firstCheck)) return line
      const check = JSON.parse(line.slice(firstCheck.length))
      if (check.kind === 'resume') { check.firstSeq = check.receipt.seq = 7; check.binding = check.receipt.binding = 3 }
      if (check.kind === 'reuse') { check.firstSeq = check.receipt.seq = 11; check.binding = check.receipt.binding = 5 }
      return firstCheck + JSON.stringify(check)
    }).join('\n'))
    await accept()
  })

  test.each([
    ['resume', 'sequence'], ['reuse', 'sequence'], ['resume', 'binding'], ['reuse', 'binding'],
  ] as const)('copied Test 78 refuses %s repeating the preceding Start’s %s', async (kind, field) => {
    const { log, changeLog, refuse } = await copiedBotFixture()
    const lines = log.split('\n').filter(line => line.startsWith(firstCheck))
    const checks = lines.map(line => JSON.parse(line.slice(firstCheck.length)))
    const i = checks.findIndex(check => check.kind === kind), check = checks[i], previous = checks[i - 1]
    // Each receipt still agrees with its own row. Only the cross-Start order is wrong.
    if (field === 'sequence') check.firstSeq = check.receipt.seq = previous.firstSeq
    else check.binding = check.receipt.binding = previous.binding
    changeLog(log.replace(lines[i]!, firstCheck + JSON.stringify(check)))
    await refuse()
  })

  test.each(['native only', 'missing run', 'duplicate run', 'stale block', 'proof alone at minute 30', 'late receipt',
    'fractional Enter past lane end', 'receipt past capture limit', 'wrong selector',
    'wrong release digest', 'missing install', 'historical summary', 'historical native', 'absent native', 'unverified image'] as const)(
    'copied Test 78 refuses %s with complete heavy evidence', async damage => {
      const { log, changeLog, accept, refuse, files, m } = await copiedBotFixture()
      const run = log.split('\n').find(s => s.startsWith('recorded: codex-bot first-run '))!
      const summary = log.slice(log.indexOf(run))
      const nativeReason = 'collab1 gate native identity differs'
      if (damage === 'unverified image') {
        const runner = join(files, 'lane', ci.RUNNER_LOG_FILE_NAME), text = readFileSync(runner, 'utf8')
        const changed = text.replace(imageRecord({ imageId: laneImage, install: ci.CODEX_RELEASE }), '')
        expect(changed === text).toBe(false)
        writeFileSync(runner, changed)
        return refuse(nativeReason)
      }
      if (damage === 'absent native') {
        changeLog(log.replace(/^recorded: codex-bot native=.*\n/m, ''))
        return refuse(nativeReason)
      }
      if (damage === 'historical native' || damage === 'historical summary') {
        const old = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/codex-0.166.0/provenance.json'), 'utf8')).native
        const source = damage === 'historical native' ? log : summary
        changeLog(log.replace(source, source.replaceAll(JSON.stringify(ci.CODEX_RELEASE), JSON.stringify(old))
          .replaceAll(ci.CODEX_RELEASE.version, old.version)))
        return refuse(damage === 'historical native' ? nativeReason : undefined)
      }
      if (damage === 'native only') changeLog(log.replace(summary, ''))
      if (damage === 'missing run') changeLog(log.replace(run + '\n', ''))
      if (damage === 'duplicate run') changeLog(log.replace(run, run + '\n' + run))
      if (damage === 'stale block') changeLog(log.replace(summary, syntheticFirstDeliveries(ci.CODEX_RELEASE, Date.parse(m.startedAt) - 60_000)))
      // Only the proof moves. Minute 30 is inside the remote attempt, long after the lane ended.
      if (damage === 'proof alone at minute 30') changeLog(log.replace(summary, syntheticFirstDeliveries(ci.CODEX_RELEASE, Date.parse(m.startedAt) + 30 * 60_000)))
      if (damage === 'late receipt' || damage === 'fractional Enter past lane end' || damage === 'receipt past capture limit') {
        // First prove the very last possible millisecond still fits the script and lane.
        const end = Date.parse(m.startedAt) + collabLaneSeconds * 1000 + 999
        const atLimit = log.replace(summary, syntheticFirstDeliveries(ci.CODEX_RELEASE, end - 7070))
        changeLog(atLimit)
        await accept()
        const last = atLimit.split('\n').filter(s => s.startsWith(firstCheck)).at(-1)!
        const check = JSON.parse(last.slice(firstCheck.length))
        if (damage === 'late receipt') check.receipt.completedAt = end + 1
        if (damage === 'fractional Enter past lane end') {
          check.enterAt = end + 0.25
          check.receipt = { ...check.receipt, at: end, deliveredAt: end, completedAt: end }
        }
        if (damage === 'receipt past capture limit') check.receipt.offset = 32 * 1024 * 1024
        changeLog(atLimit.replace(last, firstCheck + JSON.stringify(check)))
      }
      if (damage === 'wrong selector') changeLog(log.replace(`/opt/codex/${ci.CODEX_RELEASE.version}/codex`, '/other/codex'))
      if (damage === 'wrong release digest') changeLog(log.replace(run, run.replace(ci.CODEX_RELEASE.archiveSha256, '0'.repeat(64))))
      if (damage === 'missing install') changeLog(log.replace(run, run.replace(/,"install":.*$/, '}')))
      await refuse()
    })

  test.each(['missing status', 'malformed status', 'different run ID', 'different PID', 'unfinished lane', 'zero duration',
    'status after proof', 'lane beyond manifest', 'inconsistent build duration', 'submillisecond duration',
    'passing row with failLine', 'passing row with notrunReason', 'leg failure', 'scenario failure', 'unterminated generic failure',
    'oversized status', 'oversized script log'] as const)(
    'copied Test 78 refuses %s despite lane PASS', async damage => {
      const { files, m, log, path, root, changeLog, refuse } = await copiedBotFixture()
      const dir = join(files, 'lane'), statusPath = join(dir, ci.STATUS_FILE_NAME)
      const status = ci.readStatusFile(dir)!, lane = laneFrom(root)
      if (damage === 'missing status') rmSync(statusPath)
      if (damage === 'malformed status') writeStatus(dir, status, { kind: 'unparseable' })
      if (damage === 'different run ID') writeStatus(dir, { ...status, runId: '20261206t000000z-slcodex2' })
      if (damage === 'different PID') writeStatus(dir, status, { kind: 'pid', pid: lane.pid + 1 })
      if (damage === 'unfinished lane') writeStatus(dir, status, { kind: 'set-key', key: 'phase', value: 'shards' })
      if (damage === 'status after proof') writeStatus(dir, makeStatus({ runId: lane.runId, pid: lane.pid, phase: 'merge',
        startMs: Date.parse(m.startedAt) + 30_000, deadlineMinutes: 60 }))
      if (damage === 'zero duration' || damage === 'lane beyond manifest' || damage === 'inconsistent build duration' || damage === 'submillisecond duration') {
        const timing = { ...lane.timing }
        if (damage === 'zero duration') timing.buildSeconds = timing.totalSeconds = 0
        if (damage === 'lane beyond manifest') timing.totalSeconds = (Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 1000 + 1
        if (damage === 'inconsistent build duration') timing.baseBuildSeconds = timing.buildSeconds + 1
        if (damage === 'submillisecond duration') timing.totalSeconds += 0.0001
        writeFileSync(join(dir, 'results.json'), ci.serializeResults({ ...lane, timing }))
      }
      if (damage === 'passing row with failLine' || damage === 'passing row with notrunReason') {
        const patch = damage === 'passing row with failLine' ? { failLine: gateFailureLine } : { notrunReason: 'fail-fast' }
        const scripts = lane.scripts.map(row => row.script.startsWith('test-78-') ? { ...row, ...patch } : row)
        writeFileSync(join(dir, 'results.json'), ci.serializeResults({ ...lane, scripts }))
      }
      if (damage === 'leg failure') changeLog(log + 'FAIL: codex-bot restart-clean first-delivery-receipt-invalid\n')
      if (damage === 'scenario failure') changeLog(log + 'FAIL: codex-bot scenario failed\n')
      if (damage === 'unterminated generic failure') changeLog(log + 'FAIL: cleanup failed')
      if (damage === 'oversized status') writeStatus(dir, status, { kind: 'edit', what: damage, edit: text => text.padEnd(64 * 1024 + 1) })
      if (damage === 'oversized script log') truncateSync(path, 32 * 1024 * 1024 + 1)
      await refuse()
    })

  test.each(['proof during build', '604.9 s proof in a 600 s script', 'unmeasured script', 'build and script exceed lane'] as const)(
    'copied Test 78 refuses %s after a matching positive control', async damage => {
      const { log, changeLog, accept, refuse, m, root, files } = await copiedBotFixture()
      const lane = laneFrom(root), start = Date.parse(m.startedAt)
      const buildSeconds = damage === 'build and script exceed lane' ? 900 : 300
      const writeTiming = (seconds: number | null, totalSeconds = 1200) => {
        const scripts = lane.scripts.map(row => row.script.startsWith('test-78-') ? { ...row, seconds } : row)
        const shards = lane.shards.map(row => row.shard === 1 ? { ...row, seconds: 610 } : row)
        const timing = { ...lane.timing, buildSeconds, totalSeconds }
        writeFileSync(join(files, 'lane/results.json'), ci.serializeResults({ ...lane, timing, scripts, shards }))
      }
      const writeProof = (seconds: number, delay = 0) => changeLog(log.replace(syntheticFirstDeliveries(ci.CODEX_RELEASE),
        syntheticFirstDeliveries(ci.CODEX_RELEASE, start + seconds * 1000, delay)))
      // The first run starts at +100 ms and the last receipt ends at +7070 ms.
      // Delay only reuse so all three individual completion windows stay valid.
      const longProof = damage === '604.9 s proof in a 600 s script'
      writeProof(buildSeconds + 10, longProof ? 604_900 - (7070 - 100) : 0)
      writeTiming(longProof ? 606 : 600, buildSeconds === 900 ? 1600 : 1200)
      await accept()
      if (damage === 'proof during build') writeProof(60)
      else writeTiming(damage === 'unmeasured script' ? null : 600)
      await refuse()
    })

  test.each(['is missing', 'returns no checks', 'returns a mismatched receipt', 'throws hostile text', 'throws another reviewed reason'] as const)(
    'copied Test 78 fails safely when the archived validator %s', async damage => {
      const { refuse, log, m } = await copiedBotFixture()
      const tree = archiveFixtureCopy(collabSource.repo, collabSource.commit, scratch())
      const file = join(tree, botRecordsFile)
      if (damage === 'is missing') {
        rmSync(file)
        return refuse(undefined, tree)
      }
      const records: typeof import('./integration/fixtures/codex-bot-records.ts') = await import(file)
      const validate = records.verifyBotFirstDeliveries
      const verify = spyOn(records, 'verifyBotFirstDeliveries').mockImplementation((...args) => {
        if (damage === 'returns no checks') return { ...validate(...args), checks: [] }
        if (damage === 'returns a mismatched receipt') {
          const summary = validate(...args)
          summary.checks[2]!.receipt.seq++
          return summary
        }
        throw new Error(damage === 'throws hostile text' ? fakeToken('', 'archived-error') : 'collab1 lane verdict failed')
      })
      try {
        await refuse(undefined, tree)
        assertNoLeak({ calls: verify.mock.calls })
        // CI status floors the start to a whole second. The manifest spans an hour.
        const start = Date.parse(m.startedAt)
        expect(verify.mock.calls).toEqual([[log, ci.CODEX_RELEASE, start, start + collabLaneSeconds * 1000 + 999]])
      } finally { verify.mockRestore() }
    })

  test.each(['absent', 'duplicate', 'old', 'foreign', 'unverified', 'inspected', 'lane image', 'repeated image'] as const)(
    'copied Test 41 with %s evidence fails despite a clean manifest and script PASS', async kind => {
      const root = scratch(), p = plan(), { files, m, write } = collabFixture(root, p)
      const result = join(files, 'lane/results.json'), lane = JSON.parse(readFileSync(result, 'utf8'))
      const gate = ci.shardScriptLogPath(join(files, 'lane', `${ci.SHARD_DIR_PREFIX}2`), 'test-41-fmk-real-codex.sh')
      const runner = join(files, 'lane', ci.RUNNER_LOG_FILE_NAME)
      const log = readFileSync(gate, 'utf8'), host = readFileSync(runner, 'utf8')
      if (kind === 'absent') writeFileSync(gate, `codex-cli ${codex.CODEX_VERSION}\nrecorded: codex-model ${CODEX_MODEL}\n`)
      if (kind === 'duplicate') writeFileSync(gate, log + log)
      if (kind === 'old') writeFileSync(gate, log.replace(codex.CODEX_VERSION, '0.0.1'))
      if (kind === 'foreign') writeFileSync(gate, log.replace(CODEX_MODEL, 'another-model'))
      if (kind === 'unverified') delete lane.codexNative
      if (kind === 'inspected') lane.shards[1].inspection.imageId = heavyImage
      if (kind === 'lane image') writeFileSync(runner, host.replace(laneImage, heavyImage))
      if (kind === 'repeated image') writeFileSync(runner, host + host)
      saveJson(result, lane)
      m.exportHash = treeDigest(files); write()
      const collab = await readCollabEvidence(root, p, modules, repo)
      expect(collab.problems).toEqual([`collab1 part missing or invalid: ${kind === 'unverified' || kind === 'inspected'
        ? 'collab1 lane results malformed' : 'collab1 gate native identity differs'}`])
      expect(collab.native).toBeUndefined()
      assertNoLeak({ collab, files: writtenFile(files) })
    })

  test.each(['old', 'no proof', 'wrong image', 'wrong artifact', 'extra field', 'missing trial', 'repeat trial',
    'wrong script', 'wrong model', 'no usage', 'unfinished', 'bad copies', 'extra trial field', 'trial image',
    'image file', 'final image', 'image record', 'repeated image', 'absent job', 'duplicate job', 'old driver',
    'missing driver', 'docker mismatch', 'runner mismatch'] as const)(
    'copied heavy %s cannot pass with exit zero and a fresh export hash', async kind => {
      const root = scratch(), p = plan(), { files, m, write, writeHeavy } = collabFixture(root, p)
      const heavy = join(files, 'heavy'), job = join(heavy, 'job-codex.json')
      const data = JSON.parse(readFileSync(job, 'utf8')), last = data.results.at(-1)
      const docker = join(heavy, 'codex-docker.log'), runner = join(heavy, 'run.log')
      const output = readFileSync(docker, 'utf8'), log = readFileSync(runner, 'utf8')
      const image = log.split('\n')[0]! + '\n', native = output.split('\n')[0]! + '\n'
      const trial = `recorded: codex-native ${JSON.stringify(ci.CODEX_RELEASE)}\n`
      if (kind === 'old') data.version = '0.0.1'
      if (kind === 'no proof') delete data.codexNative
      if (kind === 'wrong image') data.codexNative.imageId = laneImage
      if (kind === 'wrong artifact') data.codexNative.install.archiveSha256 = '0'.repeat(64)
      if (kind === 'extra field') data.banner = `codex-cli ${codex.CODEX_VERSION}`
      if (kind === 'missing trial') data.results.pop()
      if (kind === 'repeat trial') data.results[14] = data.results[0]
      if (kind === 'wrong script') last.script = data.results[0].script
      if (kind === 'wrong model') last.model = 'foreign'
      if (kind === 'no usage') last.tokens.input = last.tokens.output = 0
      if (kind === 'unfinished') last.completed = false
      if (kind === 'bad copies') last.duplicates = -1
      if (kind === 'extra trial field') last.extra = true
      if (kind === 'trial image') last.codexNative.imageId = laneImage
      if (kind !== 'missing trial') expect(data.results).toHaveLength(15)
      writeHeavy(data)
      if (kind === 'image file') writeFileSync(join(heavy, 'codex-image.id'), laneImage)
      if (kind === 'final image') {
        const path = join(heavy, 'codex-final.json')
        saveJson(path, { ...JSON.parse(readFileSync(path, 'utf8')), imageId: laneImage })
      }
      if (kind === 'image record') writeFileSync(runner, log.replace(image, ''))
      if (kind === 'repeated image') writeFileSync(runner, image + log)
      if (kind === 'absent job') writeFileSync(docker, output.replace(native, ''))
      if (kind === 'duplicate job') writeFileSync(runner, native + log)
      if (kind === 'old driver') writeFileSync(docker, output.replace(trial, trial.replace(codex.CODEX_VERSION, '0.0.1')))
      if (kind === 'missing driver') writeFileSync(runner, log.replace(trial, ''))
      if (kind === 'docker mismatch' || kind === 'runner mismatch') {
        const path = kind === 'docker mismatch' ? docker : runner
        writeFileSync(path, readFileSync(path, 'utf8').replace('"duplicates":0', '"duplicates":1'))
      }
      m.exportHash = treeDigest(files); write()
      const collab = await readCollabEvidence(root, p, modules, repo)
      if (kind === 'docker mismatch' || kind === 'runner mismatch') {
        expect(collab.problems).toEqual(['collab1 part missing or invalid: collab1 heavy log/results differ'])
      } else expect(collab.problems).toHaveLength(1)
      expect(collab.native).toBeUndefined()
      const verdict = mergeVerdict(root, p, evidence(p, root), modules, collab, identity(p))
      expect([verdict.outcome, verdict.heavy, verdict.parts.codex]).toEqual(['FAIL', 'FAIL', 'FAIL'])
      assertNoLeak({ collab, verdict, files: writtenFile(files) })
    })

  test('merge independently rejects empty, unverified or mismatched native evidence', () => {
    const p = plan(), root = scratch(), rows = evidence(p, root)
    const valid = syntheticCollab(p)
    for (const invalid of [noCollab, { ...valid, manifest: undefined }, { ...valid, native: undefined },
      { ...valid, native: { ...valid.native, heavy: valid.native.lane } }, { ...valid, results: valid.results.slice(1) }]) {
      const verdict = mergeVerdict(root, p, rows, modules, invalid, identity(p))
      expect(verdict.reasons).toContain('collab1 native Codex evidence missing or inconsistent')
      expect(verdict.outcome).toBe('FAIL')
      assertNoLeak(verdict)
    }
    const selected = selectedPlan({ scripts: ['44'] })
    const extra = mergeVerdict(root, selected, evidence(selected, root, selectJobs(selected)), modules,
      { ...noCollab, native: valid.native }, identity(selected))
    expect(extra.reasons).toContain('extra evidence for unselected collab1 part')
  })

  test('fr20-shaped two-shard evidence passes while heavy retains exactly 15 trials', async () => {
    const root = scratch(), p = plan()
    const fixture = collabFixture(root, p), collab = await readCollabEvidence(root, p, modules, repo)
    expect(laneFrom(root).scripts.map(({ script, shard }) => [script, shard])).toEqual([
      ['test-1-install-startup.sh', 1], ['test-78-fmk-real-codex-bot.sh', 1],
      ['test-1-install-startup.sh', 2], ['test-41-fmk-real-codex.sh', 2],
    ])
    expect(CODEX_CI_ARGS).toEqual(['--shards', '2', 'test-41-fmk-real-codex.sh', 'test-78-fmk-real-codex-bot.sh'])
    expect(collab.problems).toEqual([]); expect(collab.results).toHaveLength(15)
    expect(collab.native).toEqual({ lane: { imageId: laneImage, install: ci.CODEX_RELEASE }, heavy: { imageId: heavyImage, install: ci.CODEX_RELEASE } })
    expect(collab.results).toEqual(fixture.rows)
    expect(mergeVerdict(root, p, evidence(p, root), modules, collab, identity(p)).outcome).toBe('PASS')
    assertNoLeak({ collab, evidence: writtenFile(fixture.files) })
  })
  test.each(['symlink', 'hardlink'])('both scheduler reports replace a stale %s without changing the login', async kind => {
    const login = makeFakeCodexHome(scratch()), p = plan()
    for (const preparation of [false, true]) {
      const root = scratch(), report = join(root, 'report.md'), failures = join(root, 'real-agent-failures.jsonl')
      for (const path of [report, failures]) (kind === 'symlink' ? symlinkSync : linkSync)(login.auth, path)
      if (preparation) {
        saveJson(join(root, 'jobs.json'), { ...state(p), kitHash: 'invalid' })
        const calls: string[] = []
        // Failed preparation produces no JSONL. Never scan the planted private alias as output.
        const result = await captureDriverOutput(() => runSchedLanes(['merge', root], { scheduler: forbiddenScheduler(calls) }))
        expectRefusalArtifacts(root, result, sha, 'Invalid recorded kit hash', false)
        expect(calls).toEqual([])
        expect(statSync(failures).ino).toBe(statSync(login.auth).ino)
      } else {
        const rows = evidence(p, root), verdict = mergeVerdict(root, p, rows, modules, goodCollab, identity(p))
        const heavy = rows.find(row => p.jobs.some(job => job.key === row.key && job.matrix))!
        heavy.runLog += AI_FAILURE_PREFIX + JSON.stringify({ event: 'ad-state' }) + '\n'
        for (let i = 0; i < 2; i++) {
          await checkedWriteVerdict(root, repo, p, verdict, rows, identity(p).packageSha256, goodCollab)
          expect(readFileSync(failures, 'utf8')).toBe(JSON.stringify({ event: 'ad-state', job: heavy.key }) + '\n')
          expect(readFileSync(report, 'utf8')).toContain(`SCHED-LANES PASS ${sha}`)
        }
      }
      expect(readFileSync(login.auth).equals(fakeCodexGrant().bytes)).toBe(true)
      for (const path of preparation ? [report] : [report, failures]) {
        const stat = lstatSync(path)
        expect([stat.isFile(), stat.nlink, stat.mode & 0o777]).toEqual([true, 1, 0o600])
      }
      expect(readdirSync(root).filter(name => name.includes('.tmp'))).toEqual([])
    }
  })
  test('scheduler refuses a redirected report parent before opening a lock or writing reports', async () => {
    const real = scratch(), alias = join(scratch(), 'alias'), p = plan()
    symlinkSync(real, alias)
    saveJson(join(real, 'jobs.json'), { ...state(p), kitHash: 'invalid' })
    const verdict = mergeVerdict(real, p, [], modules, goodCollab, identity(p))
    const caught = await expectRejection(writeVerdict(alias, repo, p, verdict, [], identity(p).packageSha256, goodCollab))
    assertNoLeak(caught)
    expect(caught).toMatchObject({ message: 'Unsafe or unreadable output entry' })
    const calls: string[] = []
    const jobs = readFileSync(join(real, 'jobs.json'))
    const result = await capturedDriver(real, () => runSchedLanes(['merge', alias], { scheduler: forbiddenScheduler(calls) }))
    expect(result).toEqual({ code: 2, stdout: 'SCHED-LANES FAIL invalid merge directory\n', stderr: '' })
    const resume = await capturedDriver(real, () => runSchedLanes([p.commit, '--output', alias, '--resume'], { scheduler: forbiddenScheduler(calls) }))
    expect(resume.code).toBe(2)
    expect(readFileSync(join(real, 'jobs.json'))).toEqual(jobs)
    expect(calls).toEqual([])
    expect(readdirSync(real)).toEqual(['jobs.json'])
  })
  function collectionFixture(part: 'bursts' | 'heavy' = 'bursts') {
    const root = scratch(), home = scratch(), p = plan(), s = state(p), all = evidence(p, root)
    const first = all.find(row => p.jobs.find(job => job.key === row.key)?.part === part)!
    const record = { phase: 'submitted' as const, id: first.id, host: BURST_HOSTS[0] }
    s.jobs = { [first.key]: record }
    const source = join(home, '.job-scheduler/jobs', first.id), dest = join(root, 'jobs', first.key)
    const out = join(source, 'out')
    mkdirSync(source, { recursive: true })
    if (part === 'bursts') renameSync(join(dest, 'out'), out)
    else mkdirSync(out)
    const paths = { run_log: join(source, 'run.log'), build_log: join(source, 'build.log'), result: join(source, 'result.json'),
      container_inspect: join(source, 'raw-inspect') }
    writeFileSync(paths.run_log, first.runLog!)
    writeFileSync(paths.build_log, 'build complete')
    writeFileSync(paths.result, JSON.stringify({ oom_killed: false, oom_notes: [] }))
    writeFileSync(paths.container_inspect, fakeToken('', 'private-inspect'))
    const doc = { id: first.id, results_dir: source, paths, out_dir: out,
      present: { run_log: true, build_log: true, result: true, container_inspect: true },
      artifacts: { truncated: false, skipped_unsafe_count: 0, incomplete_reason: null } }
    const calls: string[][] = [], status = { ...first.status! }
    const scheduler = { ...forbiddenScheduler([]), async status() { return status } }
    const recollect = async (planted?: string) => {
      calls.length = 0
      const rows = await collect(root, s, scheduler, home, async args => {
        calls.push(args)
        return { code: 0, text: JSON.stringify(doc) }
      })
      const verdict = mergeVerdict(root, p, [...rows, ...all.filter(row => row !== first)], modules, goodCollab, identity(p))
      // A deliberately contaminated prior entry is input. Check it separately
      // for replacement and scan every other retained name and file.
      const retained = !existsSync(dest) ? [] : planted === undefined ? writtenFile(dest) : readdirSync(dest, { recursive: true, encoding: 'utf8' })
        .map(name => join(dest, name)).filter(path => path !== planted)
        .map(path => ({ path, file: lstatSync(path).isDirectory() ? undefined : writtenFile(path) }))
      assertNoLeak({ rows, verdict, calls, retained })
      expect(calls).toEqual([['results', '--json', record.id]])
      return { row: rows[0]!, verdict }
    }
    return { root, p, s, record, source, out, dest, first, status, doc, recollect }
  }

  // Scheduler result.json field layout, with entirely synthetic values.
  function heavyResult(status: Status) {
    return {
      schema_version: 1, job_id: status.id, name: status.name, status: status.state,
      exit_code: 0, build_exit_code: 0, build_attempts: 1, reason: null,
      oom_killed: false, timed_out: false, cancelled: false, oom_notes: [],
      submitted_at: '2026-01-01T00:00:00Z', dispatched_at: '2026-01-01T00:00:01Z',
      build_started_at: '2026-01-01T00:00:02Z', build_ended_at: '2026-01-01T00:00:03Z',
      run_started_at: '2026-01-01T00:00:04Z', run_ended_at: '2026-01-01T00:00:05Z', ended_at: '2026-01-01T00:00:06Z',
      queued_s: 1, build_s: 1, run_s: 1, total_s: 6,
      memory: status.memory, cpus: status.cpus, timeout_s: 10800, disk: 20 * 1024 ** 3,
      network: status.network, pids_limit: 256, build_memory: status.memory, build_cpus: status.cpus,
      build_timeout_s: 600, peak_memory: 1024, peak_memory_source: 'cgroup', peak_disk: 1024,
      image_ref: 'fixture:heavy', image_id: 'sha256:' + '1'.repeat(64),
      container_name: 'fixture-heavy', container_id: '2'.repeat(64), remote_host: BURST_HOSTS[0], instance: 'fixture',
      build_log: { total_bytes: 14, kept_bytes: 14, truncated: false },
      run_log: { total_bytes: 20, kept_bytes: 20, truncated: false },
      artifacts: { kept_bytes: 0, kept_files: 0, truncated: false, first_not_kept: null, skipped_unsafe: [],
        source_bytes: 0, max_bytes: 1024 ** 3, max_files: 10000, skipped_unsafe_count: 0, incomplete_reason: null },
      context_sha256: '3'.repeat(64), secret_names: ['ANTHROPIC_API_KEY'],
      env_names: ['CI_ANTHROPIC_MODEL'], command: ['claude', 'fixture-version', '0'], supervisor_outcome: null,
    }
  }

  test.each(['plain', 'escaped'] as const)('collection accepts exact heavy scheduler secret declarations without retaining metadata: %s', async spelling => {
    const { status, doc, dest, first, recollect } = collectionFixture('heavy')
    const text = JSON.stringify(heavyResult(status), null, 2)
    writeFileSync(doc.paths.result, spelling === 'escaped' ? text.replace('ANTHROPIC_API_KEY', 'ANTHROPIC_\\u0041PI_KEY') : text)
    const { row, verdict } = await recollect()
    expect(row.collectionProblems).toEqual([])
    expect(row.runLog).toBe(first.runLog)
    expect(verdict.outcome).toBe('PASS')
    expect(JSON.parse(readFileSync(join(dest, 'result.json'), 'utf8'))).toEqual({
      oom_killed: false, oom_notes: [], run_log: { truncated: false },
    })
  })

  test.each(['added metadata', 'added nested metadata', 'omitted metadata', 'minimal metadata', 'full bursts',
    'failed', 'timeout', 'OOM'])('collection accepts scheduler metadata evolution and terminal evidence: %s', async kind => {
    const { status, doc, dest, first, recollect } = collectionFixture(kind === 'full bursts' ? 'bursts' : 'heavy')
    let result: Record<string, unknown> = heavyResult(status)
    const terminalFailure = ['failed', 'timeout', 'OOM'].includes(kind)
    switch (kind) {
      case 'added metadata':
        result.diagnostic = { phase: 'finished', detail: ['ordinary text', null, 7, true] }
        break
      case 'added nested metadata':
        Object.assign(result.run_log!, { diagnostic: { note: 'ordinary text with "quoted": [] {} punctuation' } })
        Object.assign(result.artifacts!, { source: { layout: 'next' } })
        break
      case 'omitted metadata':
        for (const key of ['schema_version', 'supervisor_outcome', 'build_log', 'artifacts', 'env_names', 'command']) delete result[key]
        break
      case 'minimal metadata':
        result = { job_id: status.id, oom_killed: false, oom_notes: [], secret_names: ['ANTHROPIC_API_KEY'] }
        break
      case 'full bursts': result.secret_names = []; break
      default:
        status.state = kind === 'OOM' ? 'out-of-memory' : kind === 'timeout' ? 'timed-out' : 'failed'
        status.exit_code = kind === 'OOM' ? 137 : kind === 'timeout' ? 124 : 1
        Object.assign(result, { status: status.state, exit_code: status.exit_code,
          timed_out: kind === 'timeout', oom_killed: kind === 'OOM', oom_notes: kind === 'OOM' ? ['Memory limit reached'] : [],
          supervisor_outcome: { phase: 'run', diagnostics: ['terminated'] }, reason: 'Synthetic terminal failure' })
        for (const key of ['image_id', 'container_id', 'run_started_at', 'run_ended_at', 'run_s', 'run_log']) delete result[key]
        break
    }
    writeFileSync(doc.paths.result, JSON.stringify(result))
    const { row, verdict } = await recollect()
    expect(row.collectionProblems).toEqual([])
    expect(row.runLog).toBe(first.runLog)
    expect(row.status?.state).toBe(status.state)
    expect(verdict.outcome).toBe(terminalFailure ? 'FAIL' : 'PASS')
    expect(JSON.parse(readFileSync(join(dest, 'result.json'), 'utf8'))).toEqual({
      oom_killed: kind === 'OOM', oom_notes: kind === 'OOM' ? ['OOM'] : [], run_log: { truncated: false },
    })
  })

  test.each(['unexpected name', 'extra name', 'missing name', 'missing declaration', 'duplicate name', 'wrong type',
    'unsafe unknown key', 'unsafe unknown value', 'unsafe nested key', 'unsafe nested value', 'nested declaration',
    'unknown duplicate', 'wrong nested type', 'wrong identity', 'duplicate field',
    'escaped duplicate', 'nested duplicate', 'shadowed credential', 'metadata value', 'other field', 'command value',
    'environment value', 'note value', 'run log', 'build log', 'artifact', 'declaration in log'])(
    'collection refuses unsafe scheduler secret metadata or evidence: %s', async kind => {
      const { status, doc, out, dest, recollect } = collectionFixture('heavy')
      const result = heavyResult(status)
      const token = fakeToken('sk-', 'scheduler-result')
      let raw: string | undefined
      switch (kind) {
        case 'unexpected name': result.secret_names = ['OPENAI_API_KEY']; break
        case 'extra name': result.secret_names.push('OPENAI_API_KEY'); break
        case 'missing name': result.secret_names = []; break
        case 'missing declaration': Reflect.deleteProperty(result, 'secret_names'); break
        case 'duplicate name': result.secret_names.push(...result.secret_names); break
        case 'wrong type': Object.assign(result, { secret_names: 'ANTHROPIC_API_KEY' }); break
        case 'unsafe unknown key': Object.assign(result, { OPENAI_API_KEY: 'opaque' }); break
        case 'unsafe unknown value': Object.assign(result, { extra: token }); break
        case 'unsafe nested key': Object.assign(result.run_log, { extra: { refresh_token: 'opaque' } }); break
        case 'unsafe nested value': Object.assign(result, { extra: { details: [{ value: token }] } }); break
        case 'nested declaration': Object.assign(result, { extra: { secret_names: result.secret_names } }); break
        case 'unknown duplicate': raw = JSON.stringify(result).replace(/}$/, ',"extra":' + JSON.stringify(token) + ',"extra":"ordinary"}'); break
        case 'wrong nested type': Object.assign(result.run_log, { truncated: 'false' }); break
        case 'wrong identity': result.job_id = 'other'; break
        case 'duplicate field': raw = JSON.stringify(result).replace('"secret_names":', '"secret_names":[],"secret_names":'); break
        case 'escaped duplicate': raw = JSON.stringify(result).replace('"secret_names":', '"\\u0073ecret_names":[],"secret_names":'); break
        case 'nested duplicate': raw = JSON.stringify(result).replace('"total_bytes":20', '"total_bytes":19,"total_bytes":20'); break
        case 'shadowed credential': raw = JSON.stringify(result).replace('"reason":null', '"reason":' + JSON.stringify(token) + ',"reason":null'); break
        case 'metadata value': result.secret_names = [token]; break
        case 'other field': Object.assign(result, { reason: token }); break
        case 'command value': result.command.push(token); break
        case 'environment value': result.env_names.push(token); break
        case 'note value': Object.assign(result, { oom_notes: [token] }); break
        case 'run log': writeFileSync(doc.paths.run_log, token); break
        case 'build log': writeFileSync(doc.paths.build_log, token); break
        case 'artifact': writeFileSync(join(out, 'notes'), token); break
        case 'declaration in log': writeFileSync(doc.paths.run_log, JSON.stringify({ secret_names: result.secret_names })); break
      }
      writeFileSync(doc.paths.result, raw ?? JSON.stringify(result))
      const { row, verdict } = await recollect()
      const reason = ['unexpected name', 'extra name', 'missing name', 'missing declaration', 'duplicate name', 'metadata value'].includes(kind)
        ? 'Unexpected scheduler secret declarations'
        : ['run log', 'build log', 'artifact', 'other field', 'command value', 'environment value', 'note value', 'declaration in log',
          'unsafe unknown key', 'unsafe unknown value', 'unsafe nested key', 'unsafe nested value', 'nested declaration'].includes(kind)
          ? 'Unsafe scheduler evidence' : 'Invalid scheduler result metadata'
      expect(row.collectionProblems).toEqual([reason])
      expect(row.runLog).toBeNull()
      expect(row.status).toBeNull()
      expect(verdict.outcome).toBe('FAIL')
      expect(verdict.reasons).toContain(row.key + ': ' + reason)
      expect(existsSync(dest)).toBe(false)
    })

  test('collection does not exempt heavy declarations on a job with no planned secrets', async () => {
    const { status, doc, recollect } = collectionFixture()
    writeFileSync(doc.paths.result, JSON.stringify(heavyResult(status)))
    const { row, verdict } = await recollect()
    expect(row.collectionProblems).toEqual(['Unexpected scheduler secret declarations'])
    expect(row.runLog).toBeNull()
    expect(verdict.outcome).toBe('FAIL')
  })
  test('partial recollection cannot borrow a missing record from an earlier complete copy', async () => {
    const { out, dest, recollect } = collectionFixture()
    expect((await recollect()).verdict.outcome).toBe('PASS')
    rmSync(join(out, 'runner/shard-1/dependency-fingerprint.txt'))
    const { row, verdict } = await recollect()
    expect(row.collectionProblems).toEqual([])
    expect(existsSync(join(dest, 'out/runner/shard-1/dependency-fingerprint.txt'))).toBe(false)
    expect(verdict.parts.bursts).toBe('FAIL')
    expect(verdict.reasons).toContain('bursts: dependency-set failed')
  })
  test('collect uses fake jobsched, copies out, catches redaction, skips raw inspect', async () => {
    const { out, dest, first, recollect } = collectionFixture()
    writeFileSync(join(out, 'retained'), '[REDACTED:UNIT_TEST]')
    const { row, verdict } = await recollect()
    expect(row.redacted).toBe(true)
    expect(row.collectionProblems).toEqual([])
    expect(readFileSync(join(dest, 'run.log'), 'utf8')).toBe(first.runLog!)
    expect(existsSync(join(dest, 'raw-inspect'))).toBe(false)
    expect(verdict.outcome).toBe('FAIL')
  })
  test('collection projects scheduler status, result and verdict without retaining diagnostics', async () => {
    const { root, p, dest, first, status, doc, recollect } = collectionFixture()
    const privateText = fakeToken('', 'unlisted-status')
    Object.assign(status, { extra: privateText, reason: privateText, remote_host: BURST_HOSTS[0] + '.' + privateText,
      oom_notes: [privateText], build_exit_code: 10 })
    writeFileSync(doc.paths.result, JSON.stringify({ oom_killed: true, oom_notes: [privateText],
      run_log: { truncated: true } }))
    const { row, verdict } = await recollect()
    const projected = { ...first.status!, oom_notes: ['OOM'] }
    expect(row.status).toEqual(projected)
    expect(JSON.parse(readFileSync(join(dest, 'status.json'), 'utf8'))).toEqual(projected)
    expect(JSON.parse(readFileSync(join(dest, 'result.json'), 'utf8'))).toEqual({
      oom_killed: true, oom_notes: ['OOM'], run_log: { truncated: true },
    })
    expect(row.collectionProblems).toEqual(['Truncated run.log'])
    expect(verdict.outcome).toBe('FAIL')
    await checkedWriteVerdict(root, repo, p, verdict, [row], identity(p).packageSha256, goodCollab)
    expect(JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8')).evidence).toEqual([{
      key: first.key, id: first.id, status: { state: 'succeeded', terminal: true, exit_code: 0 },
      oomKilled: true, oomNotes: ['OOM'], redacted: false, collectionProblems: ['Truncated run.log'],
    }])
  })

  test('collection withholds the copied run log when the result JSON is truncated', async () => {
    const { dest, first, doc, recollect } = collectionFixture()
    writeFileSync(doc.paths.result, '{')
    const { row, verdict } = await recollect()
    expect(first.runLog!.length).toBeGreaterThan(0)
    expect(readFileSync(join(dest, 'run.log'), 'utf8')).toBe(first.runLog!)
    expect(row.collectionProblems).toEqual(['Invalid scheduler result metadata'])
    expect(row.runLog).toBeNull()
    expect(verdict.outcome).toBe('FAIL')
    expect(verdict.reasons).toContain(row.key + ': Invalid scheduler result metadata')
  })

  async function expectPreservedCollection({ dest, recollect }: ReturnType<typeof collectionFixture>, planted?: string, unsafeFile?: string, reason = 'Unsafe scheduler evidence') {
    const before = attemptSnapshot(dest, true)
    const { row, verdict } = await recollect(planted)
    expect(row.collectionProblems).toEqual([reason])
    expect(row.runLog).toBeNull()
    expect(verdict.outcome).toBe('FAIL')
    expect(verdict.reasons).toContain(row.key + ': ' + reason)
    expect(verdict.reasons).toContain('burst integrity: evidence unavailable')
    // Avoid printing the credential-bearing name on a mismatch.
    expect(isDeepStrictEqual(attemptSnapshot(dest, true), before)).toBe(true)
    if (unsafeFile) expectGateRefusal(() => hasRedaction(unsafeFile), 'Unsafe scheduler evidence')
  }

  function splitJwt(kind: string, signature: string) {
    // The first read ends well over 256 payload bytes past the first dot,
    // even with the result JSON wrapper or the encoded header and dots.
    const body = kind === 'long split JWT' ? 'a'.repeat(150_000) : 'abc-_7'.repeat(250)
    const jwt = `eyJabc.${body}.${signature}`
    const raw = kind === 'encoded split JWT' ? jwt.replace('e', '%5Cu0065').replaceAll('.', '%5Cu002e') : jwt
    return ' '.repeat(64 * 1024 - 800) + raw
  }

  const routes = ['run_log', 'build_log', 'result', 'nested body', 'nested name', 'previous body', 'previous name'] as const
  test.each([
    ...['padded assignment', 'form query', 'suffixed key'].flatMap(kind => routes.map(route => [kind, route] as const)),
    ['split JWT', 'run_log'], ['encoded split JWT', 'build_log'], ['split JWT', 'result'],
    ['long split JWT', 'nested body'], ['split JWT', 'previous log'], ['split JWT', 'previous body'],
  ] as const)(
    'collection refuses %s in %s before replacing any evidence', async (kind, route) => {
      const fixture = collectionFixture()
      const { dest, out, doc, recollect } = fixture
      expect((await recollect()).verdict.outcome).toBe('PASS')
      const key = fakeCodexGrant('rotated').json.tokens.access_token
      const payload = kind === 'padded assignment' ? `OPENAI_API_KEY="  ${key}  "`
        : kind === 'form query' ? '?' + new URLSearchParams({ login: `{"OPENAI_API_KEY" : "${key}"}` })
        : kind === 'suffixed key' ? JSON.stringify({ OPENAI_API_KEY_BACKUP: key })
        : splitJwt(kind, key)
      writeFileSync(doc.paths.run_log, 'new log')
      let planted: string | undefined, unsafeFile: string | undefined
      switch (route) {
        case 'run_log': case 'build_log': unsafeFile = doc.paths[route]; break
        case 'result': unsafeFile = doc.paths.result; break
        case 'nested body': unsafeFile = join(out, 'runner/new'); break
        case 'nested name': writeFileSync(join(out, 'runner', payload), 'ordinary bytes'); break
        case 'previous log': planted = unsafeFile = join(dest, 'run.log'); break
        case 'previous body': planted = unsafeFile = join(dest, 'out/prior'); break
        case 'previous name':
          planted = join(dest, 'out', payload)
          writeFileSync(planted, 'ordinary bytes')
          break
      }
      if (!unsafeFile) return expectPreservedCollection(fixture, planted)
      const original = existsSync(unsafeFile) ? readFileSync(unsafeFile) : undefined
      writeFileSync(unsafeFile, route === 'result' ? JSON.stringify({ detail: payload }) : payload)
      await expectPreservedCollection(fixture, planted, unsafeFile, route === 'result' ? 'Invalid scheduler result metadata' : 'Unsafe scheduler evidence')

      if (original) writeFileSync(unsafeFile, original)
      else rmSync(unsafeFile)
      writeFileSync(doc.paths.run_log, fixture.first.runLog!)
      writeFileSync(doc.paths.build_log, 'clean retry')
      const { row, verdict } = await recollect()
      expect(row.collectionProblems).toEqual([])
      expect(row.runLog).toBe(fixture.first.runLog!)
      expect(verdict.outcome).toBe('PASS')
      expect(readFileSync(join(dest, 'build.log'), 'utf8')).toBe('clean retry')
    })

  test('collection retains heavy debug logs with timestamps after API key mentions', async () => {
    const { status, doc, out, dest, first, recollect } = collectionFixture('heavy')
    writeFileSync(doc.paths.result, JSON.stringify(heavyResult(status)))
    const trial = 'cscb-real-evidence/example-trial-1', log = join(trial, 'claude-debug-123.log')
    mkdirSync(join(out, trial), { recursive: true })
    const text = DEBUG_LINE_PAIRS.join('')
    writeFileSync(join(out, log), text)

    const { row, verdict } = await recollect()
    expect(row.collectionProblems).toEqual([])
    expect(row.status?.state).toBe('succeeded')
    expect(row.status?.exit_code).toBe(0)
    expect(row.oomKilled).toBe(false)
    expect(row.runLog).toBe(first.runLog)
    expect(readFileSync(join(dest, 'out', log), 'utf8')).toBe(text)
    expect(verdict.reasons).toEqual([])
    expect(verdict.outcome).toBe('PASS')
  })

  test('collection accepts ordinary usage through 16 encoding layers and refuses unresolved input', async () => {
    const fixture = collectionFixture()
    const { doc, recollect } = fixture
    const usage = JSON.stringify({ tokens: 8, model: 'test/model', note: '%' + '25'.repeat(15) + '21' })
    writeFileSync(doc.paths.build_log, usage)
    const { row, verdict } = await recollect()
    expect(row.collectionProblems).toEqual([])
    expect(verdict.outcome).toBe('PASS')
    expect(readFileSync(join(fixture.dest, 'build.log'), 'utf8')).toBe(usage)
    writeFileSync(doc.paths.run_log, 'new log')
    writeFileSync(doc.paths.build_log, usage.replace('%', '%25'))
    await expectPreservedCollection(fixture, undefined, doc.paths.build_log)
  })

  test.each([
    'private directory', 'credential text', 'hard link', 'wrapped run log', 'multiply wrapped build log',
    'double Unicode result', 'split artifact', 'provider key', 'artifact name', 'previous body', 'previous name',
    'split form query', 'split encoded space', 'split UTF-8 space', 'long padded field', 'unlabelled token shape',
  ])('collection preserves previous evidence on refusal: %s', async kind => {
    const fixture = collectionFixture()
    const { dest, out, doc, recollect } = fixture
    expect((await recollect()).verdict.outcome).toBe('PASS')
    const old = join(dest, 'out/runner/previous')
    const { access_token, refresh_token } = fakeCodexGrant('rotated').json.tokens
    const wrap = (message: string) => JSON.stringify({ message })
    const grant = JSON.stringify({ refresh_token: '  ' + refresh_token + '  ' })
    const wrapped = wrap(grant)
    const artifact = join(out, 'runner/new')
    writeFileSync(doc.paths.run_log, 'new log')
    writeFileSync(artifact, 'new evidence')
    let planted: string | undefined, unsafeFile: string | undefined
    switch (kind) {
      case 'private directory': mkdirSync(join(old, '.codex'), { recursive: true }); break
      case 'credential text': writeFileSync(old, '{"access_token":null}'); break
      case 'hard link': linkSync(join(dest, 'run.log'), old); break
      case 'wrapped run log': unsafeFile = doc.paths.run_log; writeFileSync(unsafeFile, wrapped); break
      case 'multiply wrapped build log': unsafeFile = doc.paths.build_log; writeFileSync(unsafeFile, wrap(wrapped)); break
      case 'double Unicode result':
        unsafeFile = doc.paths.result
        writeFileSync(unsafeFile, grant.replace('refresh_token', 'refresh_\\u005cu0074oken'))
        break
      case 'split artifact': {
        // Split the inner Unicode escape mid-key after the logger has escaped its backslash.
        const encoded = wrap(grant.replace('refresh_token', 'refresh_\\u0074oken'))
        const prefix = '[REDACTED:earlier]'.padEnd(64 * 1024 - encoded.indexOf('0074') - 2, ' ')
        unsafeFile = artifact
        writeFileSync(artifact, prefix + encoded)
        break
      }
      case 'provider key':
        unsafeFile = artifact
        writeFileSync(artifact, JSON.stringify({ CI_OPENAI_API_KEY: '  ' + access_token + '  ' }))
        break
      case 'split form query': {
        const query = 'https://example.invalid/?' + new URLSearchParams({ login: grant })
        // Force the percent triplet inside the field name across two 64 KiB reads.
        const encoded = query.replace('refresh_token', 'refresh_%74oken')
        unsafeFile = doc.paths.run_log
        writeFileSync(unsafeFile, '.'.repeat(64 * 1024 - encoded.indexOf('%74') - 1) + encoded)
        break
      }
      case 'split encoded space': case 'split UTF-8 space': case 'long padded field': {
        const prefix = 'backup.aPi'
        const gap = kind === 'long padded field' ? ' '.repeat(600) : kind === 'split encoded space' ? '%E2%80%83' : '\u2003'
        const cut = kind === 'long padded field' ? 500 : kind === 'split encoded space' ? 3 : 1
        unsafeFile = artifact
        writeFileSync(artifact, '.'.repeat(64 * 1024 - prefix.length - cut) + prefix + gap + 'kEy-extra=' + access_token)
        break
      }
      case 'unlabelled token shape':
        unsafeFile = doc.paths.build_log
        writeFileSync(unsafeFile, wrap(fakeToken('sk-', 'scheduler-shape')))
        break
      case 'artifact name': writeFileSync(join(out, 'runner', wrapped), 'ordinary bytes'); break
      case 'previous body':
        planted = unsafeFile = join(dest, 'prior')
        writeFileSync(planted, wrapped)
        break
      case 'previous name':
        planted = join(dest, wrap(wrapped))
        writeFileSync(planted, 'ordinary bytes')
        break
    }
    await expectPreservedCollection(fixture, planted, unsafeFile, kind === 'hard link' ? 'Evidence collection failed'
      : kind === 'double Unicode result' ? 'Invalid scheduler result metadata' : 'Unsafe scheduler evidence')
  })

  test.each(['run_log', 'build_log', 'result', 'nested', 'name'] as const)(
    'collection refuses credential keys across the full source before copying: %s', async kind => {
      const { out, dest, doc, recollect } = collectionFixture()
      const key = '"refresh_\\u0074oken"'
      // Split the escape itself across blocks, after an early redaction marker.
      const prefix = '{"message":"[REDACTED:earlier]",'
      const payload = prefix.padEnd(64 * 1024 - key.indexOf('0074') - 2, ' ') + key
      if (kind === 'name') mkdirSync(join(out, 'runner', '"access_token"'))
      else {
        const file = kind === 'nested' ? join(out, 'runner/later') : doc.paths[kind]
        writeFileSync(file, payload + ':' + JSON.stringify(fakeToken('', 'later-credential')) + '}')
        expectGateRefusal(() => hasRedaction(file), 'Unsafe scheduler evidence')
      }
      const { row, verdict } = await recollect()
      expect(row.collectionProblems).toEqual([kind === 'result' ? 'Invalid scheduler result metadata' : 'Unsafe scheduler evidence'])
      expect(row.runLog).toBeNull()
      expect(row.status).toBeNull()
      expect(verdict.outcome).toBe('FAIL')
      expect(readdirSync(dest)).toEqual([])
    })

  test.each([
    'clean', 'status ID', 'result ID', 'results directory', 'traversal', 'different job', 'direct login',
    'login directory', 'last file linked', 'linked parent', 'nested login', 'nested malformed name',
    'normalized ID', 'malformed key', 'login in output', 'unconfirmed', 'nonterminal state', 'wrong context',
    'wrong name', 'wrong memory', 'wrong cpus', 'wrong cgroups', 'wrong network', 'wrong placement', 'bad exit',
    '.codex', 'auth.json', '.cscb-login', 'codex-login.lock', '.cscb-consumer',
  ])('scheduler inventories the complete job before retaining anything: %s', async kind => {
    const { root, p, s, record, first, source, out, dest, status, doc, recollect } = collectionFixture()
    const nested = join(out, 'runner/package/nested')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, 'p\uFFFD'), 'harmless')
    const login = makeFakeCodexHome(kind === 'nested login' ? nested : kind === 'login in output' ? root : scratch())
    const old = process.env.CODEX_HOME
    try {
      process.env.CODEX_HOME = login.home
      switch (kind) {
        case 'normalized ID': record.id = status.id = doc.id = 'ignored/../' + first.id; break
        case 'malformed key': {
          const job = p.jobs.find(job => job.key === first.key)!
          job.key = 'ignored/../alternate'
          s.jobs = { [job.key]: record }
          status.name = jobName(p, job)
          break
        }
        case 'unconfirmed': status.terminal = false; break
        case 'nonterminal state': status.state = 'running'; break
        case 'wrong context': status.context_dir = join(root, 'heavy'); break
        case 'wrong name': status.name += '-other'; break
        case 'wrong memory': status.memory++; break
        case 'wrong cpus': status.cpus++; break
        case 'wrong cgroups': status.cgroups = 'readonly'; break
        case 'wrong network': status.network = 'on'; break
        case 'wrong placement': status.exclusive = false; break
        case 'bad exit': status.exit_code = 0.5; break
        case '.codex': case 'auth.json': case '.cscb-login': case 'codex-login.lock': case '.cscb-consumer':
          mkdirSync(join(nested, kind))
          break
        case 'status ID': status.id = 'other'; break
        case 'result ID': doc.id = 'other'; break
        case 'results directory': doc.results_dir = scratch(); break
        case 'traversal': doc.paths.run_log = source + '/out/../run.log'; break
        case 'different job':
          doc.paths.result = join(source, '../other/result.json')
          mkdirSync(join(source, '../other'))
          cpSync(join(source, 'result.json'), doc.paths.result)
          break
        case 'direct login': doc.paths.run_log = login.auth; break
        case 'login directory': doc.out_dir = login.home; break
        case 'last file linked': linkSync(doc.paths.result, join(source, 'alias')); break
        case 'linked parent': {
          const real = join(scratch(), 'job')
          renameSync(source, real)
          symlinkSync(real, source)
          break
        }
        case 'nested malformed name':
          writeFileSync(Buffer.concat([Buffer.from(nested + '/'), Buffer.from([0x70, 0xff])]), login.tokens.refresh)
          expect(readdirSync(nested, { encoding: 'buffer' }).map(b => b.toString('hex')).sort()).toEqual(['70efbfbd', '70ff'])
          break
      }
      const { row, verdict } = await recollect()
      expect(readFileSync(login.auth).equals(fakeCodexGrant().bytes)).toBe(true)
      if (kind === 'clean') {
        expect(row.collectionProblems).toEqual([])
        expect(verdict.outcome).toBe('PASS')
        const twin = join(dest, 'out/runner/package/nested/p\uFFFD')
        expect(existsSync(twin)).toBe(true)
        expect(readFileSync(twin, 'utf8')).toBe('harmless')
      } else {
        const reason = ['.codex', 'auth.json', '.cscb-login', 'codex-login.lock', '.cscb-consumer'].includes(kind)
          ? 'Unsafe scheduler evidence' : 'Evidence collection failed'
        expect(row.collectionProblems).toEqual([reason])
        expect(row.runLog).toBeNull()
        expect(verdict.outcome).toBe('FAIL')
        expect(row.status).toBeNull()
        expect(verdict.reasons).toContain(row.key + ': ' + reason)
        expect(existsSync(join(root, 'jobs/alternate'))).toBe(false)
        expect(readdirSync(dest)).toEqual([])
      }
    } finally {
      if (old === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = old
    }
  })
  test('collab1 manifest, selective verdict, exact 15-trial log/JSON and secret scanner are all required', async () => {
    const root = scratch(), p = plan(), { files, rows, m, write, writeHeavy } = collabFixture(root, p)
    expect((await readCollabEvidence(root, p, modules, repo)).problems).toEqual([])
    const failingLane = { ...laneFrom(root), skippedChecks: ['package-hash'] }
    writeFileSync(join(files, 'lane/results.json'), ci.serializeResults(failingLane))
    m.exportHash = treeDigest(files); write()
    expect((await readCollabEvidence(root, p, modules, repo)).problems.length).toBeGreaterThan(0)
    failingLane.skippedChecks = []; writeFileSync(join(files, 'lane/results.json'), ci.serializeResults(failingLane))
    m.exportHash = treeDigest(files)
    m.reportExit = 0; write()
    expect((await readCollabEvidence(root, p, modules, repo)).problems.length).toBeGreaterThan(0)
    m.reportExit = 3; m.commit = 'b'.repeat(40); write()
    expect((await readCollabEvidence(root, p, modules, repo)).problems.length).toBeGreaterThan(0)
    m.commit = sha
    rows[0] = rows[1]!
    expect(rows).toHaveLength(15)
    writeHeavy()
    m.exportHash = treeDigest(files); write()
    const duplicate = await readCollabEvidence(root, p, modules, repo)
    expect(duplicate.problems).toEqual(['collab1 part missing or invalid: incomplete evidence'])
    expect(duplicate.native).toBeUndefined()
    assertNoLeak({ duplicate, files: writtenFile(files) })
  })
})


async function checkedWriteVerdict(...args: Parameters<typeof writeVerdict>) {
  const output: string[] = []
  const write = spyOn(process.stdout, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true })
  try { await writeVerdict(...args) } finally { write.mockRestore() }
  // Include selected-heavy job reports regardless of their non-gate key.
  const files = readdirSync(args[0]).filter(name => /\.(?:json|md|jsonl)$/.test(name) && lstatSync(join(args[0], name)).isFile())
  assertNoLeak({ output, files: files.map(file => writtenFile(join(args[0], file))) })
  return output.join('')
}

function fixtureGit(tree: string, home: string, ...args: string[]): string {
  const result = Bun.spawnSync(['git', '-C', tree, ...args], {
    env: hostSafeChildEnv(home, { tools: ['git'], extras: { GIT_CONFIG_NOSYSTEM: '1' } }),
    stdout: 'pipe', stderr: 'pipe', timeout: 10000,
  })
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  return result.stdout.toString().trim()
}
function configureFixtureGit(tree: string, home: string) {
  fixtureGit(tree, home, 'config', 'user.name', 'Fixture')
  fixtureGit(tree, home, 'config', 'user.email', 'test@example.invalid')
  fixtureGit(tree, home, 'config', 'commit.gpgsign', 'false')
}
function archiveFixtureSeed(sourceRepo: string, commit: string): string {
  return fixtureSeed(`archive:${commit}`, output => { archiveCommit(sourceRepo, commit, output) })
}
function archiveFixtureCopy(sourceRepo: string, commit: string, root: string): string {
  const seed = archiveFixtureSeed(sourceRepo, commit)
  copyFixtureSeed(seed, root)
  return join(root, 'tree')
}
const diagnosticReader = 'tests/real-agent/ai-failure-diagnostics.ts'
const diagnosticImports = [
  'tests/fixtures/claude-covered-versions.ts', 'tests/integration/fixtures/transcript-receipts.ts',
  'tests/real-agent/codex-failure-snapshot.ts', 'tests/real-agent/codex-failure.ts',
  'tests/real-agent/codex-delivery-diagnostics.ts',
  'tests/real-agent/codex-bot-catalogue.ts',
  'tests/real-agent/native-task-notification.ts',
]
// Positive runs need a commit containing the runners under test, including
// before their first commit. Keep all fixed historical archives unmodified.
const RUNNER_INPUTS = ['scripts/ci-run.ts', 'scripts/codex-login.ts', 'scripts/real-agent-matrix.ts',
  botRecordsFile, 'tests/real-agent/codex-evidence.ts', 'tests/real-agent/codex-guards.ts',
  ...loginHelpers, ...releaseHelpers, 'ci-live/lib/redact.ts', strictNames, authProof, diagnosticReader, ...diagnosticImports, 'scripts/codex-trial-frame.ts', 'tests/runner.sh', 'docker/entrypoint.sh',
  ...['context', 'collab-proof', 'settings', 'plan', 'collab1', 'collab1-remote', 'collab1-scan'].map(file => `scripts/sched-lanes/${file}.ts`),
  'docker/Dockerfile.test.candidate', ...['test.base', 'test', 'test.candidate', 'real-agent'].map(name => `docker/Dockerfile.${name}.dockerignore`),
  'docker/Dockerfile.test.base', 'docker/Dockerfile.test', 'docker/Dockerfile.real-agent', CODEX_INSTALLER, CODEX_JOB]
let runnerRepo: string
let fixtureHead: string
beforeAll(function prepareArchiveFixtureSeed() {
  const home = mkdtempSync(join(tmpdir(), 'sched-lanes-head-'))
  try {
    const head = fixtureGit(repo, home, 'rev-parse', 'HEAD')
    const seed = committedFixtureSeed('native runner', head, tree => {
      for (const file of RUNNER_INPUTS) cpSync(join(repo, file), join(tree, file))
    })
    runnerRepo = join(seed, 'tree')
    fixtureHead = fixtureGit(runnerRepo, home, 'rev-parse', 'HEAD')
    archiveFixtureSeed(runnerRepo, fixtureHead)
  } finally { rmSync(home, { recursive: true, force: true }) }
}, FIXTURE_ARCHIVE_SEED_TIMEOUT_MS)

// Real planner/reader imports, their runtime closure and kit inputs. This is a
// planning-only source: fake transfers never run its integration scripts.
const COLLAB_SOURCE_FILES = [
  ...RUNNER_INPUTS, 'scripts/ci-verdict.ts', 'scripts/non-reclaimable-memory.ts',
  'scripts/safe-docker-inspect.ts', 'scripts/lib/ad-latest.ts', 'src/codex-config-keys.ts',
  'tests/real-agent/real-debug-log.ts', 'tests/ci-durations.tsv',
  'docker/Dockerfile.test.base', 'docker/ad-client-check.sh', 'docker/install-real-agents.sh',
  'docker/install-real-codex.sh', APT_HELPER,
]
let collabSource: { repo: string; commit: string }
beforeAll(async function prepareCollabSourceFixture() {
  const seed = fixtureSeed(`collab-source:${fixtureHead}`, root => {
    const source = join(archiveFixtureSeed(runnerRepo, fixtureHead), 'tree'), tree = join(root, 'repo'), home = join(root, 'git-home')
    mkdirSync(tree); mkdirSync(home)
    const scripts = ['tests/integration', 'tests/real-agent'].flatMap(dir =>
      readdirSync(join(source, dir)).filter(file => file.endsWith('.sh')).map(file => `${dir}/${file}`))
    for (const file of [...COLLAB_SOURCE_FILES, ...scripts]) {
      const target = join(tree, file)
      mkdirSync(resolve(target, '..'), { recursive: true })
      cpSync(join(source, file), target)
    }
    fixtureGit(tree, home, 'init', '-q'); configureFixtureGit(tree, home)
    fixtureGit(tree, home, 'add', '.')
    fixtureGit(tree, home, 'commit', '-q', '-m', 'collab1 planning fixture\n\nCo-authored-by: Codex <noreply@openai.com>')
  })
  const tree = join(seed, 'repo'), commit = fixtureGit(tree, join(seed, 'git-home'), 'rev-parse', 'HEAD')
  const archived = await commitModules(tree), expected = plan()
  const actual = makePlan(tree, archived, { ...expected, commit })
  // collabFixture consumes only these two jobs, independent of SHA/latest/parts.
  for (const key of ['test-41', 'job-codex']) {
    expect(actual.jobs.find(job => job.key === key)).toEqual(expected.jobs.find(job => job.key === key))
  }
  collabSource = { repo: tree, commit }
}, FIXTURE_ARCHIVE_SEED_TIMEOUT_MS)

function attemptSnapshot(root: string, hashAllFiles = false) {
  const entries: { path: string; directory: boolean; metadata: bigint[]; digest?: string }[] = []
  const visit = (path: string, relative: string) => {
    const st = lstatSync(path, { bigint: true }), directory = st.isDirectory()
    if (!directory && !st.isFile()) throw new Error('Attempt contains a non-regular entry')
    // Include the root and all directory timestamps to catch transient entries;
    // atime alone is excluded because merely reading an archive can change it.
    const digest = (hashAllFiles && !directory) || relative === 'collab1-state.json' || relative === 'collab1-failure.json'
      ? fileSha256(path) : undefined
    entries.push({ path: relative, directory, metadata: [st.dev, st.ino, st.mode, st.size, st.mtimeNs, st.ctimeNs], digest })
    if (directory) for (const name of readdirSync(path).sort()) visit(join(path, name), relative ? `${relative}/${name}` : name)
  }
  visit(root, '')
  return entries
}
function committedFixtureSeed(kind: string, commit: string, edit: (tree: string) => void, sourceRepo = repo): string {
  return fixtureSeed(`committed:${kind}:${commit}`, root => {
    const tree = archiveFixtureCopy(sourceRepo, commit, root), home = join(root, 'git-home')
    mkdirSync(home)
    edit(tree)
    fixtureGit(tree, home, 'init', '-q'); configureFixtureGit(tree, home)
    fixtureGit(tree, home, 'add', '.')
    fixtureGit(tree, home, 'commit', '-q', '-m', `${kind} fixture\n\nCo-authored-by: Codex <noreply@openai.com>`)
  })
}
function commitFixtureVariant(tree: string, home: string, kind: string): string {
  // Key edited inputs by their staged bytes and modes, not a callback's source:
  // test.each closures can have identical source and different captured values.
  fixtureGit(tree, home, 'add', '-A')
  const identity = fixtureGit(tree, home, 'write-tree')
  if (identity === fixtureGit(tree, home, 'rev-parse', 'HEAD^{tree}')) return fixtureGit(tree, home, 'rev-parse', 'HEAD')
  const seed = fixtureSeed(`variant:${kind}:${identity}`, root => {
    fixtureGit(tree, home, 'commit', '-q', '-m', `${kind} fixture variant\n\nCo-authored-by: Codex <noreply@openai.com>`)
    copyFixtureSeed(join(tree, '.git'), join(root, '.git'))
  })
  // The case already has the exact staged tree. Only its repository metadata
  // needs the cached commit; every new object/index/ref remains case-local.
  rmSync(join(tree, '.git'), { recursive: true })
  copyFixtureSeed(join(seed, '.git'), join(tree, '.git'))
  return fixtureGit(tree, home, 'rev-parse', 'HEAD')
}
type ProofFixture = { commit: string; driver: typeof import('../scripts/sched-lanes/sched-lanes.ts') }
let cachedProofFixture: ProofFixture | undefined
afterEach(() => { cachedProofFixture = undefined })
async function proofCommitFixture(): Promise<ProofFixture> {
  if (cachedProofFixture) return cachedProofFixture
  const seed = fixtureSeed('proof', root => {
    const home = join(root, 'git-home'), tree = join(root, 'repo')
    mkdirSync(home)
    // The shared clone reads source objects through an alternate; all refs,
    // index changes and new commit objects belong to this disposable repository.
    fixtureGit(root, home, 'clone', '--shared', '--no-checkout', '--', runnerRepo, tree)
    fixtureGit(tree, home, 'checkout', '--detach', 'HEAD')
    configureFixtureGit(tree, home)
    fixtureGit(tree, home, 'commit', '--quiet', '--allow-empty', '-m', 'sched-lanes proof fixture\n\nCo-authored-by: Codex <noreply@openai.com>')
    // execute() resolves its proof repository relative to its own kit location.
    const runnerKit = join(repo, 'scripts/sched-lanes'), proofKit = join(tree, 'scripts/sched-lanes')
    cpSync(runnerKit, proofKit, { recursive: true })
    // cpSync keeps existing checkout modes, which depend on the launch umask.
    // Restore the root as well as every file and directory hashed by treeDigest.
    for (const path of ['', ...readdirSync(runnerKit, { recursive: true, encoding: 'utf8' })]) {
      chmodSync(join(proofKit, path), statSync(join(runnerKit, path)).mode & 0o777)
    }
    expect(treeDigest(proofKit), 'proofCommitFixture kit differs from runner kit').toBe(treeDigest(runnerKit))
  })
  const root = scratch(); copyFixtureSeed(seed, root)
  const tree = join(root, 'repo'), home = join(root, 'git-home')
  const commit = fixtureGit(tree, home, 'rev-parse', 'HEAD'), head = fixtureGit(tree, home, 'rev-parse', 'HEAD^')
  expect(commit).toMatch(/^[a-f0-9]{40}$/)
  expect(commit).not.toBe(head)
  fixtureGit(tree, home, 'diff', '--quiet', head, commit, '--', ...COLLAB_PROOF_PATHS)
  const driver: ProofFixture['driver'] = await import(join(tree, 'scripts/sched-lanes/sched-lanes.ts'))
  cachedProofFixture = { commit, driver }
  return cachedProofFixture
}

async function driverFixture(editTree?: (tree: string) => void, recordedPlan?: Plan, sourceRepo = runnerRepo, inputCommit?: string) {
  const root = scratch()
  const commit = inputCommit ?? fixtureGit(sourceRepo, root, 'rev-parse', 'HEAD'), tree = archiveFixtureCopy(sourceRepo, commit, root)
  if (inputCommit === NINE_GATE_COMMIT) addCodexBotFixture(tree)
  editTree?.(tree)
  const archived = await commitModules(tree)
  const p = recordedPlan ? { ...recordedPlan, commit } : makePlan(tree, archived, { commit, latest: '2.1.999', parts: [...PARTS], model: 'fixture/model', aiModel: 'fixture/ai', baseUrl: 'https://example.invalid' })
  const treeHash = treeDigest(tree), kitHash = treeDigest(join(repo, 'scripts/sched-lanes'))
  return { root, commit, p, tree, archived, treeHash, kitHash }
}

async function completeDriverFixture(editTree?: (tree: string) => void, recordedPlan?: Plan) {
  const fixture = await driverFixture(editTree, recordedPlan), { root, p, commit, treeHash, kitHash } = fixture
  const s = { ...state(p), treeHash, kitHash, contexts: prepareContexts(fixture.tree, root, p) }, rows = evidence(p, root)
  s.jobs = Object.fromEntries(rows.map(e => [e.key, { phase: 'submitted' as const, id: e.id, host: BURST_HOSTS[0] }]))
  // Native evidence comes from the archived installer, not this working tree.
  const collab = collabFixture(root, p, fixture.archived.ci.CODEX_RELEASE); collab.m.commit = commit; collab.write()
  const calls: string[] = []
  const scheduler: Scheduler = {
    async list() { return { jobs: [] } },
    async submit() { calls.push('submit'); throw new Error('submit forbidden') },
    async wait() { calls.push('wait'); throw new Error('wait forbidden') },
    async status(id) { calls.push('status'); return rows.find(e => e.id === id)!.status! },
  }
  const deps = { scheduler, burstIsolation: 'exclusive-per-host' as BurstIsolation, collect: async () => { calls.push('collect'); return rows } }
  return { ...fixture, s, rows, collab, calls, deps }
}

async function captureDriverOutput(action: () => Promise<number>) {
  const stdout: string[] = [], write = spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout.push(String(chunk)); return true })
  const stderr: string[] = [], writeError = spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr.push(String(chunk)); return true })
  let code: number
  try { code = await action() } finally { write.mockRestore(); writeError.mockRestore() }
  assertNoLeak({ stdout, stderr })
  return { code, stdout: stdout.join(''), stderr: stderr.join('') }
}
async function capturedDriver(output: string, action: () => Promise<number>) {
  const result = await captureDriverOutput(action)
  assertNoLeak({ result, files: ['verdict.json', 'report.md', 'real-agent-failures.jsonl'].filter(f => existsSync(join(output, f))).map(f => writtenFile(join(output, f))) })
  return result
}

describe('b.4uo Q-B old-plan directory refusal', () => {
  const oldCommit = '4f4af22ebbba82a6d1ce9b77d13c62c7b418df96'

  async function oldRun() {
    const root = scratch(), tree = archiveFixtureCopy(repo, oldCommit, root), archived = await commitModules(tree)
    // Use the actual old kit to plan, build contexts and serialize commands;
    // the current planner must never be this fixture's inventory oracle.
    const oldPlan: typeof planApi = await import(join(tree, 'scripts/sched-lanes/plan.ts'))
    const oldScheduler: typeof import('../scripts/sched-lanes/scheduler.ts') = await import(join(tree, 'scripts/sched-lanes/scheduler.ts'))
    const oldContext: typeof import('../scripts/sched-lanes/context.ts') = await import(join(tree, 'scripts/sched-lanes/context.ts'))
    const p = oldPlan.makePlan(tree, archived, { commit: oldCommit, latest: '2.1.999', parts: [...PARTS],
      model: 'fixture/model', aiModel: 'fixture/ai', baseUrl: 'https://example.invalid' })
    expect(p.jobs.filter(job => job.part === 'bursts')).toHaveLength(17)
    expect(p.jobs).toHaveLength(22)
    expect(p.otherLanes.exclusive).toEqual(['test-31-fmk-ack-burst.sh'])
    expect(() => oldPlan.assertCoverage(p, archived)).not.toThrow()
    const contexts = oldContext.prepareContexts(tree, root, p)
    const s = oldScheduler.newState(p, treeDigest(tree), contexts, 'exclusive-parallel')
    s.kitHash = treeDigest(join(tree, 'scripts/sched-lanes'))
    s.packageSha256 = fileSha256(join(root, 'lane/package.tgz')); s.latestChecked = true
    const scheduled = p.jobs.filter(job => job.executor === 'scheduler')
    s.jobs = Object.fromEntries(scheduled.map((job, i) => [job.key,
      { phase: 'submitted' as const, id: `old-job-${i}`, host: s.hosts[0]! }]))
    saveJson(join(root, 'plan.json'), { ...p, inventoryCounts: oldPlan.inventoryCounts(p) })
    saveJson(join(root, 'commands.json'), scheduled.map(job => oldScheduler.submitArgs(root, s, job, null)))
    saveJson(join(root, 'verdict.json'), { commit: oldCommit, outcome: 'PASS', retainedBy: 'old-kit' })
    writeFileSync(join(root, 'report.md'), 'Retain this old-kit report byte-for-byte.\n')
    writeFileSync(join(root, '.lock'), '')
    const kept = 'jobs/test-44/out/runner/shard-1/result.txt'
    mkdirSync(join(root, 'jobs/test-44/out/runner/shard-1'), { recursive: true })
    writeFileSync(join(root, kept), 'start test-44-fmk-thread-burst.sh\nend test-44-fmk-thread-burst.sh pass 3.000\ndone\n')
    const calls: string[] = [], scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit() { calls.push('submit'); throw new Error('old plan must never submit') },
      async wait() { calls.push('wait'); throw new Error('old plan must never wait') },
      async status(id) {
        calls.push('status')
        const job = scheduled.find(job => s.jobs[job.key]!.id === id)!
        expect(job).toBeDefined()
        return { id, terminal: true, state: 'succeeded', exit_code: 0, exclusive: job.part === 'bursts',
          name: oldScheduler.jobName(p, job), context_dir: oldScheduler.jobContext(root, job),
          memory: job.memory, cpus: job.cpus, network: job.network, cgroups: job.cgroups,
          requested_host: null, remote_host: s.hosts[0]! }
      },
    }
    return { root, s, kept, calls, scheduler }
  }

  for (const action of ['resume', 'merge'] as const) {
    test.each(['original-kit-hash', 'matching-kit-hash'] as const)(action + ' refuses old 17-job plan with %s and preserves every saved file', async hashMode => {
      const f = await oldRun()
      if (hashMode === 'matching-kit-hash') f.s.kitHash = treeDigest(join(repo, 'scripts/sched-lanes'))
      // Matching the current hash is an adversarial control: neither a
      // replayed hash nor explicit merge may bypass independent plan checks.
      saveJson(join(f.root, 'jobs.json'), f.s)
      const files = ['jobs.json', 'plan.json', 'commands.json', 'verdict.json', 'report.md', f.kept, '.lock']
      const before = new Map(files.map(file => [file, readFileSync(join(f.root, file))]))
      const digest = treeDigest(f.root)
      const args = action === 'resume' ? [oldCommit, '--output', f.root, '--resume'] : ['merge', f.root]
      const result = await capturedDriver(f.root, () => runSchedLanes(args, {
        scheduler: f.scheduler, burstIsolation: 'exclusive-parallel',
        collect: async () => { f.calls.push('collect'); throw new Error('old plan must never collect') },
      }))
      expect(f.calls).not.toContain('submit'); expect(f.calls).not.toContain('wait'); expect(f.calls).not.toContain('collect')
      expect(result.code).toBe(2)
      expect(result.stdout).toContain('FAIL')
      expect(result.stdout).toMatch(/old|kit|plan|batch|legacy|coverage|partition/i)
      expect(result.stdout).not.toContain('PASS')
      expect(result.stdout).not.toContain('INCOMPLETE')
      const changedFiles = [...before].filter(([file, bytes]) => !existsSync(join(f.root, file))
        || !readFileSync(join(f.root, file)).equals(bytes)).map(([file]) => file)
      // Includes the entire archived tree, contexts, package and nested
      // evidence, and detects added/deleted files as well as changed bytes.
      expect({ changedFiles, directoryUnchanged: treeDigest(f.root) === digest }, result.stdout.trim())
        .toEqual({ changedFiles: [], directoryUnchanged: true })
      assertNoLeak({ result, files: files.map(file => writtenFile(join(f.root, file))) })
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  }
})

describe('derived heavy inventory regression', () => {
  test('a fresh driver persists the grown commit counts in plan.json without submitting jobs or using the network', async () => {
    const { root, tree, archived } = await driverFixture(growHeavyTree, plan())
    // Run today's kit against the synthetic commit, even before that kit's fix
    // has been committed. The archived matrix remains the synthetic input.
    cpSync(join(repo, 'scripts/sched-lanes'), join(tree, 'scripts/sched-lanes'), { recursive: true })
    const home = join(root, 'git-home'); mkdirSync(home)
    fixtureGit(tree, home, 'init', '-q'); configureFixtureGit(tree, home)
    fixtureGit(tree, home, 'add', '.'); fixtureGit(tree, home, 'commit', '-q', '-m', 'grown heavy fixture')
    const commit = fixtureGit(tree, home, 'rev-parse', 'HEAD'), output = join(root, 'fresh-run')
    const driver: typeof import('../scripts/sched-lanes/sched-lanes.ts') = await import(join(tree, 'scripts/sched-lanes/sched-lanes.ts'))
    const calls: string[] = []
    const scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit() { calls.push('submit'); throw new Error('fixture forbids scheduler') },
      async status() { calls.push('status'); throw new Error('fixture forbids scheduler') },
      async wait() { calls.push('wait'); throw new Error('fixture forbids scheduler') },
    }
    const fetches: string[] = []
    const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      fetches.push(String(url))
      expect(String(url)).toMatch(/^https:\/\/storage\.googleapis\.com\/claude-code-dist-[a-z0-9-]+\/claude-code-releases\/latest$/)
      return new Response('2.1.999\n')
    }) as typeof globalThis.fetch)
    let result: Awaited<ReturnType<typeof capturedDriver>>
    try { result = await capturedDriver(output, () => driver.runSchedLanes([commit, '--output', output, '--parts', 'bursts', '--dry-run'], { scheduler })) }
    finally { fetch.mockRestore() }
    expect(calls).toEqual([]); expect(fetches).toHaveLength(1)
    expect(result.code).toBe(0); expect(result.stdout).toContain('SCHED-LANES DRY-RUN')
    const persisted: Plan = JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8'))
    expect(persisted.commit).toBe(commit)
    expectHeavyContents(persisted, archived.matrix)
    expect(persisted.jobs.filter(j => j.matrix).map(j => j.matrix!.invocations.length)).toEqual(expectedHeavy(archived.matrix, persisted.latest).map(job => job.invocations.length))
    expect(persisted.jobs.find(j => j.codex)!.codex!.invocations).toHaveLength(15)
    assertNoLeak({ plan: writtenFile(join(output, 'plan.json')), commands: writtenFile(join(output, 'commands.json')) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('an archived matrix grown by three scripts plans exact contents and counts and passes the independent merge re-check', async () => {
    const { root, tree, p, archived } = await driverFixture(growHeavyTree)
    expectHeavyContents(p, archived.matrix)
    expect(p.jobs.filter(j => j.matrix).map(j => j.matrix!.invocations.length)).toEqual(expectedHeavy(archived.matrix, p.latest).map(job => job.invocations.length))
    expect(p.jobs.find(j => j.codex)!.codex!.invocations).toHaveLength(15)
    const rows = evidence(p, root), verdict = mergeVerdict(root, p, rows, archived, goodCollab, identity(p))
    expect(verdict.outcome).toBe('PASS'); expect(verdict.heavy).toBe('PASS')
    const stdout = await checkedWriteVerdict(root, tree, p, verdict, rows, identity(p).packageSha256, goodCollab)
    expect(stdout).toMatch(new RegExp(`REAL-AGENT-VERDICT PASS[^\\n]*${expectedHeavy(archived.matrix, p.latest).reduce((sum, job) => sum + job.invocations.length, 0)} Claude[^\\n]*${archived.matrix.CODEX_AI_CRITERIA.length * 3} Codex`))
    expect(readFileSync(join(root, 'report.md'), 'utf8')).toMatch(new RegExp(`REAL-AGENT-VERDICT PASS[^\\n]*${expectedHeavy(archived.matrix, p.latest).reduce((sum, job) => sum + job.invocations.length, 0)} Claude[^\\n]*${archived.matrix.CODEX_AI_CRITERIA.length * 3} Codex`))
    // Merge must independently reject drift even if result rows agree with it.
    p.jobs.find(j => j.matrix)!.matrix!.invocations[0]!.trial = 2
    const changedRows = evidence(p, root)
    const refused = mergeVerdict(root, p, changedRows, archived, goodCollab, identity(p))
    expect(refused.outcome).toBe('FAIL'); expect(refused.heavy).toBe('FAIL')
    expect(refused.reasons.join('\n')).toMatch(/[Hh]eavy.*(?:inventory|coverage|drift)/)
  })
  test('the current tree reports its derived counts on stdout and in report.md', async () => {
    const p = plan(), output = scratch(), rows = evidence(p, output)
    const verdict = mergeVerdict(output, p, rows, modules, goodCollab, identity(p))
    const stdout = await checkedWriteVerdict(output, repo, p, verdict, rows, identity(p).packageSha256, goodCollab)
    const claudeCount = expectedHeavy(matrix, p.latest).reduce((sum, job) => sum + job.invocations.length, 0)
    const codexCount = matrix.CODEX_AI_CRITERIA.length * 3
    const reported = new RegExp(`REAL-AGENT-VERDICT PASS[^\\n]*${claudeCount} Claude[^\\n]*${codexCount} Codex`)
    expect(stdout).toMatch(reported)
    expect(readFileSync(join(output, 'report.md'), 'utf8')).toMatch(reported)
  })
  test.each(['floor removed', 'unlisted disk script', 'planned file missing'])('planning refuses %s with a clear reason', async mode => {
    // Import only after editing, so Bun's module cache cannot hide a change.
    const fixture = await driverFixture(tree => {
      if (mode === 'floor removed') {
        growHeavyTree(tree)
        editMatrix(tree, "  'test-104-fmk-real-idle-compact.sh',", '')
        rmSync(join(tree, 'tests/real-agent/test-104-fmk-real-idle-compact.sh'))
      } else if (mode === 'unlisted disk script') {
        writeFileSync(join(tree, 'tests/real-agent/test-108-fmk-real-unlisted.sh'), '#!/bin/sh\nexit 0\n')
      } else rmSync(join(tree, 'tests/real-agent/test-104-fmk-real-idle-compact.sh'))
    }, plan())
    expect(() => { makePlan(fixture.tree, fixture.archived, fixture.p) }).toThrow(/[Hh]eavy.*(?:floor|reviewed|inventory|coverage|absent|missing|unlisted|disk)/)
  })
  test.each(['trial', 'model', 'version', 'runtime AI'])('planning refuses %s drift independently of matrixPlan', mode => {
    const changed = { ...modules, matrix: { ...matrix, matrixPlan(...args: Parameters<typeof matrix.matrixPlan>) {
      const jobs = matrix.matrixPlan(...args)
      if (mode === 'trial') jobs[0]!.invocations[0]!.trial = 2
      else if (mode === 'model') jobs[0]!.invocations[0]!.model = 'opus'
      else if (mode === 'version') jobs[0]!.version = '9.9.999'
      else {
        const ai = jobs[1]!.invocations.find(i => i.model === 'opus')!
        jobs[2]!.invocations.push({ ...ai })
      }
      return jobs
    } } }
    expect(() => makePlan(repo, changed, plan())).toThrow(/[Hh]eavy.*(?:inventory|coverage|version|drift)/)
  })
  test.each(['resume', 'merge'] as const)('%s accepts a grown archived tree and refuses a changed recorded plan', async action => {
    const { root, commit, p, s, deps, archived } = await completeDriverFixture(growHeavyTree)
    saveJson(join(root, 'jobs.json'), s)
    const run = () => runSchedLanes(action === 'merge' ? ['merge', root] : [commit, '--output', root, '--resume'], deps)
    const result = await capturedDriver(root, run)
    expect(result.code).toBe(0)
    expect(result.stdout).toMatch(new RegExp(`REAL-AGENT-VERDICT PASS[^\\n]*${expectedHeavy(archived.matrix, p.latest).reduce((sum, job) => sum + job.invocations.length, 0)} Claude[^\\n]*${archived.matrix.CODEX_AI_CRITERIA.length * 3} Codex`))
    p.jobs.find(j => j.matrix)!.matrix!.invocations[0]!.trial = 2
    saveJson(join(root, 'jobs.json'), s)
    const refused = await capturedDriver(root, run)
    expect(refused.code).toBe(2)
    expect(refused.stdout).toContain('SCHED-LANES FAIL')
    expect(refused.stdout).not.toContain('SCHED-LANES PASS')
  })
  test.each(['fixed refusal', 'commit exception'])('driver prints only safe kit reasons for a %s and exits 2', async mode => {
    const canary = 'COMMIT-CONTENT-MUST-NOT-BE-PRINTED'
    const { root, commit, tree, archived, p, s, deps } = await completeDriverFixture(tree => {
      if (mode === 'fixed refusal') editMatrix(tree,
        '...gates.map(script => ({ script, trial: 1,',
        `...gates.map(() => ({ script: 'integration/${canary}.sh', trial: 1,`)
      else editMatrix(tree, 'export function matrixPlan(latest: string, gates: string[], heavyNames: readonly string[]): MatrixJob[] {',
        `export function matrixPlan(latest: string, gates: string[], heavyNames: readonly string[]): MatrixJob[] { throw new Error('${canary}')`)
    }, plan())
    let reason = ''
    try { makePlan(tree, archived, p) } catch (error) { reason = (error as Error).message }
    if (mode === 'fixed refusal') expect(reason).toMatch(/[Hh]eavy.*(?:inventory|coverage|drift)/)
    else expect(reason).toBe(canary)
    saveJson(join(root, 'jobs.json'), s)
    const result = await capturedDriver(root, () => runSchedLanes([commit, '--output', root, '--resume'], deps))
    expect(result.code).toBe(2)
    expect(result.stderr).not.toContain(canary)
    const report = readFileSync(join(root, 'report.md'), 'utf8'), verdict = readFileSync(join(root, 'verdict.json'), 'utf8')
    for (const surface of [result.stdout, report, verdict]) {
      expect(surface).not.toContain(canary)
      if (mode === 'fixed refusal') {
        expect(surface).toContain(reason)
        expect(surface).not.toContain('preparation/resume failed')
      }
    }
  })
})

// Exercise the public CLI rather than requiring a new candidate helper/schema.
// Dist bytes are inert: no binary, installer, container or scheduler is run.
const CANDIDATE_IDENTITY = { runtime: COVERED_AD_RC_VERSION, commit: 'b'.repeat(40), client: `${COVERED_AD_VERSION}-rc.2` }
const CANDIDATE_LINE = `candidate AD overlay: runtime=${CANDIDATE_IDENTITY.runtime} commit=${CANDIDATE_IDENTITY.commit} client=${CANDIDATE_IDENTITY.client} (local dist)`
const CANDIDATE_FILES = ['agent-director', 'client.tgz', 'agent-director-admin', 'install.sh'] as const
const CANDIDATE_CLIENT_CALL = 'gosu testuser bash /tests/integration/fixtures/install-candidate-client.sh /test-repo/node_modules/claude-slack-channel-bots'
function fileSha256(path: string): string { return createHash('sha256').update(readFileSync(path)).digest('hex') }
async function candidateFixture(edit?: (tree: string, dist: string) => void, optional = true) {
  const f = await driverFixture(), { root, tree } = f, dist = join(root, 'candidate dist'), output = join(root, 'candidate-run')
  mkdirSync(dist)
  for (const name of CANDIDATE_FILES.filter(name => optional || ['agent-director', 'client.tgz'].includes(name))) {
    writeFileSync(join(dist, name), `inert candidate fixture: ${name}\n`)
  }
  const helperBytes = readFileSync(join(repo, APT_HELPER), 'utf8')
  const seed = committedFixtureSeed('candidate overlay', f.commit, base => {
    cpSync(join(repo, 'docker/Dockerfile.test.base'), join(base, 'docker/Dockerfile.test.base'))
    writeFileSync(join(base, APT_HELPER), helperBytes + '\n# archived candidate apt fixture\n')
    chmodSync(join(base, APT_HELPER), 0o755)
    // Different bytes from the checkout prove the script comes from the commit.
    for (const name of [CODEX_INSTALLER, 'docker/ad-candidate-overlay.sh', 'tests/integration/fixtures/install-candidate-client.sh']) {
      writeFileSync(join(base, name), readFileSync(join(base, name), 'utf8') + '\n# archived candidate fixture\n')
    }
    cpSync(join(repo, 'scripts/sched-lanes'), join(base, 'scripts/sched-lanes'), { recursive: true })
  }, runnerRepo)
  // driverFixture already copied this commit's archive. Overlay only the kit,
  // base/helper, marker files and independent git metadata from the committed seed.
  copyFixtureSeed(join(seed, 'tree', '.git'), join(tree, '.git'))
  for (const name of ['docker/Dockerfile.test.base', APT_HELPER, CODEX_INSTALLER, 'docker/ad-candidate-overlay.sh', 'tests/integration/fixtures/install-candidate-client.sh', 'scripts/sched-lanes']) {
    cpSync(join(seed, 'tree', name), join(tree, name), { recursive: true })
  }
  edit?.(tree, dist)
  const home = join(root, 'git-home'); mkdirSync(home)
  const commit = commitFixtureVariant(tree, home, 'candidate overlay')
  const driver: typeof import('../scripts/sched-lanes/sched-lanes.ts') = await import(join(tree, 'scripts/sched-lanes/sched-lanes.ts'))
  const calls: string[] = [], scheduler: Scheduler = {
    async list() { return { jobs: [] } },
    async submit() { calls.push('submit'); throw new Error('candidate fixture forbids scheduler') },
    async status() { calls.push('status'); throw new Error('candidate fixture forbids scheduler') },
    async wait() { calls.push('wait'); throw new Error('candidate fixture forbids scheduler') },
  }
  const args = [commit, '--output', output, '--parts', 'bursts', '--ad-candidate-dist', dist]
  async function dryRun() {
    // Invalid dist/commit tests must reach validation, not pass merely because
    // the unfixed parser rejects the unknown flag.
    expect(driver.parseArgs(args)).toMatchObject({ adCandidateDist: dist })
    const fetches: string[] = [], fetch = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      fetches.push(String(url))
      if (!/^https:\/\/storage\.googleapis\.com\/claude-code-dist-[a-z0-9-]+\/claude-code-releases\/latest$/.test(String(url))) throw new Error('unexpected fixture fetch')
      return new Response('2.1.999\n')
    }) as typeof globalThis.fetch)
    try {
      const result = await capturedDriver(output, () => driver.runSchedLanes([...args, '--dry-run'], { scheduler }))
      expect(calls).toEqual([])
      expect(fetches.length).toBeLessThanOrEqual(1)
      assertNoLeak({ result, files: ['plan.json', 'jobs.json', 'commands.json'].filter(name => existsSync(join(output, name))).map(name => writtenFile(join(output, name))) })
      return result
    } finally { fetch.mockRestore() }
  }
  return { ...f, commit, dist, output, driver, args, scheduler, calls, dryRun }
}
async function preparedCandidate(optional = true) {
  const f = await candidateFixture(undefined, optional), result = await f.dryRun()
  expect(result.code).toBe(3)
  expect(result.stdout).toContain('SCHED-LANES SELECTIVE DRY-RUN')
  expect(result.stdout).not.toContain('SCHED-LANES SELECTIVE PASS')
  expect(result.stdout).not.toContain('SCHED-LANES PASS')
  const s: RunState = JSON.parse(readFileSync(join(f.output, 'jobs.json'), 'utf8'))
  const p: Plan = JSON.parse(readFileSync(join(f.output, 'plan.json'), 'utf8'))
  return { ...f, s, p }
}
async function candidateMergeFixture() {
  const f = await preparedCandidate(), { output, s } = f
  // Context construction includes every job even for --parts bursts. Complete
  // the synthetic full-run state without reading model environment variables.
  const p = s.plan
  p.parts = [...PARTS]; p.model = 'fixture/model'; p.aiModel = 'fixture/ai'; p.baseUrl = 'https://example.invalid'
  Object.assign(s, identity(p), { latestChecked: true })
  const rows = evidence(p, output)
  for (const row of rows) {
    const dir = join(output, 'jobs', row.key); mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'build.log'), `build start\n${CANDIDATE_LINE}\nbuild complete\n`)
  }
  const collab = collabFixture(output, p, f.archived.ci.CODEX_RELEASE); collab.m.commit = p.commit; collab.write()
  const calls: string[] = [], scheduler: Scheduler = {
    async list() { return { jobs: [] } },
    async submit() { calls.push('submit'); throw new Error('submit forbidden') },
    async wait() { calls.push('wait'); throw new Error('wait forbidden') },
    async status(id) { calls.push('status'); return rows.find(row => row.id === id)!.status! },
  }
  const deps = { scheduler, burstIsolation: s.burstIsolation, collect: async () => rows }
  saveJson(join(output, 'jobs.json'), s)
  const merge = () => capturedDriver(output, () => f.driver.runSchedLanes(['merge', output], deps))
  return { ...f, p, rows, deps, merge, mergeCalls: calls }
}

describe('AD candidate overlay regression', () => {
  test('run accepts an absolute candidate path, including spaces', () => {
    const dist = join(scratch(), 'candidate dist')
    expect(parseArgs([sha, '--output', scratch(), '--ad-candidate-dist', dist])).toMatchObject({ adCandidateDist: dist })
  })
  test('argument rules mirror /ci: refuse relative, control characters, missing/repeated values and merge usage', () => {
    const output = scratch(), valid = join(output, 'dist')
    for (const dist of ['relative/dist', ...['\0', '\x01', '\t', '\n', '\r', '\x1f', '\x7f'].map(c => valid + c)]) {
      expect(() => parseArgs([sha, '--output', output, '--ad-candidate-dist', dist])).toThrow()
    }
    expect(() => parseArgs([sha, '--output', output, '--ad-candidate-dist'])).toThrow()
    expect(() => parseArgs([sha, '--output', output, `--ad-candidate-dist=${valid}`])).toThrow()
    expect(() => parseArgs([sha, '--output', output, '--ad-candidate-dist', valid, '--ad-candidate-dist', valid])).toThrow()
    expect(() => parseMergeArgs(['merge', output, '--ad-candidate-dist', valid])).toThrow()
    assertNoLeak({ output, valid })
  })
  for (const name of ['agent-director', 'client.tgz']) {
    test.each(['missing', 'directory', 'symlink'])(`${name}: refuses %s before submitting`, async kind => {
      const f = await candidateFixture((_tree, dist) => {
        const path = join(dist, name); rmSync(path)
        if (kind === 'directory') mkdirSync(path)
        if (kind === 'symlink') symlinkSync(join(dist, name === 'client.tgz' ? 'agent-director' : 'client.tgz'), path)
      })
      const result = await f.dryRun()
      expect(result.code).toBe(2)
      expect(result.stdout).not.toContain('SCHED-LANES DRY-RUN')
      expect(existsSync(join(f.output, 'jobs.json'))).toBe(false)
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  }
  test.each(['docker/ad-candidate-overlay.sh', 'tests/integration/fixtures/install-candidate-client.sh'])('refuses a commit missing %s', async file => {
    const f = await candidateFixture(tree => rmSync(join(tree, file)))
    expect((await f.dryRun()).code).toBe(2)
    expect(existsSync(join(f.output, 'jobs.json'))).toBe(false)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each([true, false])('both classic contexts bind dist/script bytes and ordered overlay checks (optional files: %s)', async optional => {
    const { output, tree, dist, p, s } = await preparedCandidate(optional)
    const present = CANDIDATE_FILES.filter(file => existsSync(join(dist, file))), serialized = JSON.stringify(p)
    const overlay = 'docker/ad-candidate-overlay.sh', overlayHash = fileSha256(join(tree, overlay))
    expect(serialized).toContain(overlayHash)
    for (const file of present) expect(serialized).toContain(fileSha256(join(dist, file)))
    for (const image of ['lane', 'heavy']) {
      const ctx = join(output, image)
      expectAptCopy(ctx, tree)
      expectCodexCopy(ctx, tree, image)
      expect(readFileSync(join(ctx, APT_HELPER))).not.toEqual(readFileSync(join(repo, APT_HELPER)))
      expect(treeDigest(ctx)).toBe(s.contexts[image]!)
      expect(readFileSync(join(ctx, overlay))).toEqual(readFileSync(join(tree, overlay)))
      expect(readdirSync(join(ctx, 'ad-candidate')).sort()).toEqual([...present].sort())
      for (const file of present) expect(readFileSync(join(ctx, 'ad-candidate', file))).toEqual(readFileSync(join(dist, file)))
      for (const file of readdirSync(ctx).filter(file => /^Dockerfile(?:\.|$)/.test(file))) {
        const text = readFileSync(join(ctx, file), 'utf8'), base = baseDockerfile(readFileSync(join(tree, 'docker/Dockerfile.test.base'), 'utf8'))
        expect(text.startsWith(base)).toBe(true)
        const layerStart = text.indexOf('COPY docker/ad-client-check.sh', base.length)
        expect(layerStart).toBeGreaterThan(base.length)
        const block = text.slice(base.length, layerStart)
        expect(text.match(/^COPY .*ad-candidate-overlay\.sh.*$/gm)).toHaveLength(1)
        expect(text.match(/^COPY .*ad-candidate\/?\s/gm)).toHaveLength(1)
        expect(text.match(/bash\s+\S*ad-candidate-overlay\.sh["']?\s/g)).toHaveLength(1)
        expect(block).toContain('sha256sum --check')
        const verification = block.indexOf('sha256sum --check'), run = block.search(/bash\s+\S*ad-candidate-overlay\.sh["']?\s/)
        expect(run).toBeGreaterThan(verification)
        for (const digest of [overlayHash, ...present.map(file => fileSha256(join(dist, file)))]) {
          expect(block.slice(0, run)).toContain(digest)
        }
        for (const file of present) expect(block.slice(0, run)).toContain(file)
        expect(block.slice(run)).toMatch(/jq\s+-e/)
        expect(block.slice(run)).toMatch(/candidate_overlay\s*==\s*true/)
        expect(block.slice(run)).toContain('client_tarball_sha256')
        expect(block.slice(run)).toContain(fileSha256(join(dist, 'client.tgz')))
        expect(block.slice(run)).toMatch(/rm\s+-[rf]+\s/)
        expect(block.search(/jq\s+-e/)).toBeLessThan(block.search(/rm\s+-[rf]+\s/))
        expect(text).not.toMatch(/--mount\b|--build-context\b/)
      }
    }
    const original = readFileSync(join(tree, 'docker/real-agent-job.sh'), 'utf8')
    expect(readFileSync(join(output, 'lane/docker/real-agent-job.sh'), 'utf8')).toBe(original)
    const heavy = readFileSync(join(output, 'heavy/docker/real-agent-job.sh'), 'utf8')
    expect(heavy.split(CANDIDATE_CLIENT_CALL)).toHaveLength(2)
    expect(heavy).toContain('gosu testuser bun install /tmp/package.tgz > /tmp/real-agent-install.log 2>&1\n' + CANDIDATE_CLIENT_CALL + '\n')
    expect(heavy.replace(CANDIDATE_CLIENT_CALL + '\n', '')).toBe(original)
    assertNoLeak({ plan: p, dockerfiles: ['lane', 'heavy'].map(image => writtenFile(join(output, image, 'Dockerfile'))) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('historical context bytes differ only by explicit apt and batch-entry transitions', async () => {
    const commit = '24163acdbfff0c985f2a76522c5298243df27b15', before = scratch(), after = scratch()
    const tree = archiveCommit(repo, commit, before)
    addCodexBotFixture(tree)
    const archived = await commitModules(tree)
    const p = makePlan(tree, archived, { ...plan(), commit })
    const committed: typeof import('../scripts/sched-lanes/context.ts') = await import(join(tree, 'scripts/sched-lanes/context.ts'))
    const expected = committed.prepareContexts(tree, before, p), actual = prepareContexts(tree, after, p)
    expect(Object.keys(actual)).toEqual(Object.keys(expected))
    for (const image of ['lane', 'heavy']) {
      expect(committed.treeDigest(join(before, image))).toBe(expected[image])
      expect(treeDigest(join(after, image))).toBe(actual[image])
      for (const file of readdirSync(join(before, image)).filter(file => /^Dockerfile(?:\.|$)/.test(file))) {
        const original = readFileSync(join(before, image, file), 'utf8')
        const mirrorRewrite = String.raw`RUN sed -i -E 's#http://(archive|security)\.ubuntu\.com/ubuntu/?#http://mirrors.mit.edu/ubuntu/#g' /etc/apt/sources.list \
    && printf 'Acquire::Retries "5";\n' > /etc/apt/apt.conf.d/80-retries`
        expect(original.split(mirrorRewrite)).toHaveLength(2)
        // Transition 1: retire the mirror pin and the obsolete retries injection.
        const expectedDockerfile = original.replace(mirrorRewrite + '\n', '')
        expect(readFileSync(join(after, image, file), 'utf8')).toBe(expectedDockerfile)
        writeFileSync(join(before, image, file), expectedDockerfile)
      }
      // Transition 2: b.4uo deliberately changes the entry contract. Account for this
      // exact file only; all other context bytes remain independently pinned.
      expect(readFileSync(join(after, image, 'kit/entry-lane.sh'))).toEqual(readFileSync(join(repo, 'scripts/sched-lanes/template/entry-lane.sh')))
      writeFileSync(join(before, image, 'kit/entry-lane.sh'), readFileSync(join(repo, 'scripts/sched-lanes/template/entry-lane.sh')))
      // Account for current staging's 0644 pin instead of the historical archive mode.
      chmodSync(join(before, image, CODEX_INSTALLER), 0o644)
      expect(actual[image]).toBe(treeDigest(join(before, image)))
      expect(existsSync(join(after, image, APT_HELPER))).toBe(false)
    }
    // BEGIN Transition 3: bounded apt. Keep AD pins and packed package bytes
    // from the historical archive; only its apt recipe and helper are new.
    const boundedOutput = scratch(), boundedTree = join(boundedOutput, 'tree')
    cpSync(tree, boundedTree, { recursive: true })
    const oldBase = readFileSync(join(boundedTree, 'docker/Dockerfile.test.base'), 'utf8')
    writeFileSync(join(boundedTree, 'docker/Dockerfile.test.base'), boundedAptRecipe(oldBase))
    const helperBytes = readFileSync(join(repo, APT_HELPER))
    writeFileSync(join(boundedTree, APT_HELPER), helperBytes, { mode: 0o755 })
    const bounded = prepareContexts(boundedTree, boundedOutput, p)
    for (const image of ['lane', 'heavy']) {
      const oracle = join(before, image), ctx = join(boundedOutput, image)
      for (const file of readdirSync(oracle).filter(file => /^Dockerfile(?:\.|$)/.test(file))) {
        writeFileSync(join(oracle, file), boundedAptRecipe(readFileSync(join(oracle, file), 'utf8')))
      }
      writeFileSync(join(oracle, APT_HELPER), helperBytes, { mode: 0o644 })
      // Creation mode is filtered by umask; staging explicitly pins 0644.
      chmodSync(join(oracle, APT_HELPER), 0o644)
      expect(readFileSync(join(ctx, 'package.tgz'))).toEqual(readFileSync(join(after, image, 'package.tgz')))
      expectAptCopy(ctx, boundedTree)
      expect(bounded[image]).toBe(treeDigest(oracle))
    }
    // END Transition 3.
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('resume refuses changed dist bytes before any scheduler operation', async () => {
    const { output, commit, dist, driver, calls, scheduler } = await preparedCandidate()
    writeFileSync(join(dist, 'client.tgz'), 'changed candidate tarball\n')
    const result = await capturedDriver(output, () => driver.runSchedLanes([commit, '--output', output, '--parts', 'bursts', '--ad-candidate-dist', dist, '--resume', '--dry-run'], { scheduler }))
    expect(result.code).toBe(2)
    expect(result.stdout).not.toContain('SCHED-LANES DRY-RUN')
    expect(calls).toEqual([])
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each(['burst', 'heavy'])('merge fails if one %s build.log lacks the overlay identity', async kind => {
    const f = await candidateMergeFixture(), job = f.p.jobs.find(job => kind === 'heavy' ? !!job.matrix : job.part === 'bursts')!
    writeFileSync(join(f.output, 'jobs', job.key, 'build.log'), 'build completed without candidate identity\n')
    const result = await f.merge()
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('SCHED-LANES SELECTIVE FAIL')
    const verdict = JSON.parse(readFileSync(join(f.output, 'verdict.json'), 'utf8'))
    expect(verdict.reasons.join('\n')).toContain(job.key)
    expect(verdict.reasons.join('\n')).toMatch(/candidate|overlay/i)
    expect(f.mergeCalls).not.toContain('submit'); expect(f.mergeCalls).not.toContain('wait')
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('all-pass candidate evidence is SELECTIVE, exits 3 and records identity and collab1 exclusion', async () => {
    expect(CANDIDATE_IDENTITY.client).not.toBe(CANDIDATE_IDENTITY.runtime)
    const f = await candidateMergeFixture(), before = readFileSync(join(f.output, 'jobs.json'))
    const result = await f.merge()
    expect(result.code).toBe(3)
    expect(result.stdout).toContain(`SCHED-LANES SELECTIVE PASS ${f.commit} (AD candidate ${CANDIDATE_IDENTITY.runtime} ${CANDIDATE_IDENTITY.commit}`)
    expect(result.stdout).not.toContain('SCHED-LANES PASS')
    const verdict = readFileSync(join(f.output, 'verdict.json'), 'utf8'), report = readFileSync(join(f.output, 'report.md'), 'utf8')
    for (const surface of [verdict, report]) {
      for (const value of Object.values(CANDIDATE_IDENTITY)) expect(surface).toContain(value)
      expect(surface).toMatch(/(?:collab1|Codex|codex)[^\n]*not on (?:the )?candidate/)
    }
    expect(report).toContain('SCHED-LANES SELECTIVE PASS')
    expect(report).not.toContain('SCHED-LANES PASS')
    expect(readFileSync(join(f.output, 'jobs.json'))).toEqual(before)
    expect(f.mergeCalls).not.toContain('submit'); expect(f.mergeCalls).not.toContain('wait')
    assertNoLeak({ result, verdict, report })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('candidate mode preserves pinned AD admission before submissions', async () => {
    const f = await candidateFixture(tree => {
      const path = join(tree, 'scripts/lib/ad-latest.ts'), source = readFileSync(path, 'utf8')
      const declaration = 'export function parseAdPins('
      expect(source.split(declaration)).toHaveLength(2)
      // ci-run imports this module too; retain all its other exports so the
      // archived commit links and reaches the driver's actual admission path.
      writeFileSync(path, source.replace(declaration, 'function fixtureOriginalParseAdPins(') + `
export let fixtureChecks = 0
export function parseAdPins(sources: AdPinSources): AdCheckResult<AdPins> {
  fixtureChecks++
  return { ok: false, error: { code: 'PINS_UNREADABLE', source: 'pins' } }
}
`)
    })
    expect((await f.dryRun()).code).toBe(3)
    const admission: { fixtureChecks: number } = await import(join(f.output, 'tree/scripts/lib/ad-latest.ts'))
    expect(admission.fixtureChecks).toBe(0)
    const result = await capturedDriver(f.output, () => f.driver.runSchedLanes([...f.args, '--resume'], { scheduler: f.scheduler }))
    expect(result.code).toBe(2)
    expect(admission.fixtureChecks).toBe(1)
    const saved: RunState = JSON.parse(readFileSync(join(f.output, 'jobs.json'), 'utf8'))
    expect(saved.latestChecked).toBe(false); expect(f.calls).toEqual([])
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
})

// Defect 3 contract: keep the full inventory in jobs; selection is optional
// persisted input. selectedJobs is the common scheduler-only projection.
// Structural types let these regressions typecheck before the source fix.
type ScriptSelection = { scripts?: string[]; claudeVersions?: string[]; heavyScripts?: string[]; aiCriteria?: number[] }
type SelectedPlan = Plan & { selection?: ScriptSelection }
type SelectJobs = (p: Plan) => Plan['jobs']
const SELECTED_BURSTS = [44, 45, 48, 51]
const SELECTED_HEAVY = ['test-101-fmk-real-busy.sh', 'test-104-fmk-real-idle-compact.sh']
function burstNames(p: Plan, numbers = SELECTED_BURSTS): string[] {
  return numbers.map(n => p.jobs.filter(j => j.part === 'bursts').flatMap(j => j.scripts.slice(1)).find(file => ci.fileNameNumber(file) === n)!)
}
function selectedPlan(selection: ScriptSelection, p = plan()): SelectedPlan {
  return makePlan(repo, modules, { ...p, selection } as SelectedPlan) as SelectedPlan
}
function selectJobs(p: Plan): Plan['jobs'] {
  const fn = (planApi as unknown as { selectedJobs?: SelectJobs }).selectedJobs
  expect(typeof fn, 'plan.ts must export the shared selectedJobs projection').toBe('function')
  return fn!(p)
}
function enableSelectedHeavy(tree: string) {
  const path = join(tree, 'scripts/real-agent-matrix.ts'), source = readFileSync(path, 'utf8')
  const declaration = 'export function selectedClaudePlan('
  expect(source.split(declaration)).toHaveLength(2)
  // Preserve every real export. Model the archived six-argument API by
  // wrapping the real planner (since b.ozt the checked-out matrix has it too).
  writeFileSync(path, source.replace(declaration, 'function fixtureOriginalSelectedClaudePlan(') + `
export function selectedClaudePlan(versions: string[], gates: string[], heavyNames: readonly string[], aiOnly = false, aiCriteria?: number[], heavyScripts?: string[]): MatrixJob[] {
  if (aiOnly && heavyScripts) throw new Error('AI and heavy-script calls must be separate')
  if (heavyScripts && (!heavyScripts.length || new Set(heavyScripts).size !== heavyScripts.length
    || heavyScripts.some(file => !HEAVY_SCRIPTS.includes(file as typeof HEAVY_SCRIPTS[number]) || !heavyNames.includes(file)))) throw new Error('Invalid heavy script selection')
  return fixtureOriginalSelectedClaudePlan(versions, gates, heavyNames, aiOnly, aiCriteria).map(job => ({ ...job,
    invocations: job.invocations.filter(item => !heavyScripts || heavyScripts.some(file => item.script === 'real-agent/' + file)) }))
}
`)
}
function disableSelectedHeavy(tree: string) {
  const path = join(tree, 'scripts/real-agent-matrix.ts'), source = readFileSync(path, 'utf8')
  const declaration = 'export function selectedClaudePlan('
  expect(source.split(declaration)).toHaveLength(2)
  writeFileSync(path, source.replace(declaration, 'function fixtureHeavySelectedClaudePlan(') + `
export function selectedClaudePlan(versions: string[], gates: string[], heavyNames: readonly string[], aiOnly = false, aiCriteria?: number[]): MatrixJob[] {
  return fixtureHeavySelectedClaudePlan(versions, gates, heavyNames, aiOnly, aiCriteria)
}
`)
}
function baseHeavyEntry(): Buffer<ArrayBuffer> {
  // Preserve exact bytes, including the trailing newline. This oracle must
  // stay independent of HEAD and of the current template's staging logic.
  const result = Bun.spawnSync(['git', '-C', repo, 'show', '864c2aacfbda8209a4cf456245c1688aa2472d46:scripts/sched-lanes/template/entry-heavy.sh'], {
    env: hostSafeChildEnv(scratch(), { tools: ['git'], extras: { GIT_CONFIG_NOSYSTEM: '1' } }),
    stdout: 'pipe', stderr: 'pipe', timeout: 10000,
  })
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  return Buffer.from(result.stdout)
}
async function selectedHeavyFixture(sourceRepo = repo) {
  const f = await driverFixture(enableSelectedHeavy, undefined, sourceRepo)
  const selection: ScriptSelection = { claudeVersions: [...f.archived.matrix.MATRIX_VERSIONS], heavyScripts: [...SELECTED_HEAVY] }
  const p = makePlan(f.tree, f.archived, { ...f.p, selection } as SelectedPlan) as SelectedPlan
  return { ...f, p, selection }
}
function forbiddenScheduler(calls: string[]): Scheduler {
  return {
    async list() { calls.push("list"); throw new Error("scheduler forbidden") },
    async submit() { calls.push('submit'); throw new Error('scheduler forbidden') },
    async status() { calls.push('status'); throw new Error('scheduler forbidden') },
    async wait() { calls.push('wait'); throw new Error('scheduler forbidden') },
  }
}
async function selectionRun(f: Awaited<ReturnType<typeof candidateFixture>>, args: string[], isolation: BurstIsolation) {
  const fetches: string[] = [], fetch = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
    fetches.push(String(url))
    if (!/^https:\/\/storage\.googleapis\.com\/claude-code-dist-[a-z0-9-]+\/claude-code-releases\/latest$/.test(String(url))) throw new Error('unexpected fixture fetch')
    return new Response('2.1.999\n')
  }) as typeof globalThis.fetch)
  try {
    const result = await capturedDriver(f.output, () => f.driver.runSchedLanes(args, { scheduler: f.scheduler, burstIsolation: isolation }))
    expect(f.calls).toEqual([]); expect(fetches.length).toBeLessThanOrEqual(1)
    assertNoLeak({ result, files: ['plan.json', 'jobs.json', 'commands.json'].filter(name => existsSync(join(f.output, name))).map(name => writtenFile(join(f.output, name))) })
    return result
  } finally { fetch.mockRestore() }
}
async function selectedDryCommands(output: string, s: RunState) {
  saveJson(join(output, 'jobs.json'), s)
  const calls: string[] = []
  // Bypass parsing so these projection checks cannot fail on a CLI flag.
  const options = { output, commit: s.plan.commit, parts: s.plan.parts, resume: true, dryRun: true, selection: s.plan.selection }
  const result = await capturedDriver(output, () => execute(options, false, {}, { scheduler: forbiddenScheduler(calls), burstIsolation: s.burstIsolation }))
  expect(result.code).toBe(3)
  expect(result.stdout).toContain(`SCHED-LANES SELECTIVE DRY-RUN ${s.plan.commit}`)
  expect(result.stdout).not.toContain('SCHED-LANES PASS')
  expect(calls).toEqual([])
  const commands: string[][] = JSON.parse(readFileSync(join(output, 'commands.json'), 'utf8'))
  assertNoLeak(writtenFile(join(output, 'commands.json')))
  return { result, commands }
}
async function selectedSubmissions(output: string, s: RunState): Promise<string[][]> {
  // Accept every catalog job in the fake, including excluded ones, so the
  // caller's exact assertions catch excess submissions without a fake error.
  const catalog = jobCatalog(s.plan).filter(j => j.executor === 'scheduler')
  const rows = evidence(s.plan, output, catalog), submitted: string[][] = []
  const isolation = recordedIsolation(s), unpinned = UNPINNED_ISOLATIONS.includes(isolation)
  const scheduler: Scheduler = {
    async list() { return { jobs: [] } },
    async submit(args) { submitted.push(args); return rows.find(row => args.includes(row.status!.name))!.id },
    async status(id) {
      const row = rows.find(row => row.id === id)!, job = catalog.find(j => j.key === row.key)!
      if (job.part === 'bursts') Object.assign(row.status!, { requested_host: unpinned ? null : s.jobs[job.key]!.host,
        remote_host: s.jobs[job.key]!.host ?? s.hosts[0], exclusive: true })
      return row.status!
    },
    async wait() {},
  }
  await runJobs(output, s, scheduler, () => {})
  assertNoLeak(submitted)
  return submitted
}
async function selectiveMergeFixture(heavy = false, candidate = false) {
  const f = candidate ? await candidateFixture(enableSelectedHeavy) : await candidateFixture(heavy ? enableSelectedHeavy : undefined)
  // Prepare contexts using the existing candidate helper, then replace only
  // the recorded plan with a real selected plan of that archived input.
  expect((await f.dryRun()).code).toBe(3)
  const s: RunState = JSON.parse(readFileSync(join(f.output, 'jobs.json'), 'utf8'))
  const archived = await commitModules(join(f.output, 'tree'))
  const selection: ScriptSelection = heavy
    ? { claudeVersions: [...archived.matrix.MATRIX_VERSIONS], heavyScripts: [...SELECTED_HEAVY] }
    : { scripts: burstNames(s.plan, [44, 48]) }
  const input = { ...s.plan, parts: [...PARTS], model: 'fixture/model', aiModel: 'fixture/ai', baseUrl: 'https://example.invalid', selection } as SelectedPlan
  if (!candidate) delete input.candidate
  const p = makePlan(join(f.output, 'tree'), archived, input) as SelectedPlan
  // The selected batch gets its own Dockerfile, including candidate contexts.
  for (const image of ['lane', 'heavy', 'pack']) rmSync(join(f.output, image), { recursive: true })
  s.contexts = prepareContexts(join(f.output, 'tree'), f.output, p)
  s.plan = p; s.latestChecked = true
  Object.assign(s, identity(p)); s.jobs = {}
  // Compute burst expectations independently of selectedJobs. This ensures a
  // missing projection cannot conceal merge/integrity regressions.
  const jobs = heavy ? selectJobs(p) : [selectedBurst(p)]
  for (const job of jobs) expect(existsSync(join(f.output, job.matrix ? 'heavy' : 'lane', `Dockerfile.${job.key}`))).toBe(true)
  const rows = evidence(p, f.output, jobs)
  for (const row of rows) {
    s.jobs[row.key] = { phase: 'submitted', id: row.id, host: BURST_HOSTS[0] }
    if (candidate) {
      const dir = join(f.output, 'jobs', row.key); mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'build.log'), CANDIDATE_LINE + '\n')
    }
  }
  const calls: string[] = [], scheduler: Scheduler = {
    async list() { return { jobs: [] } },
    async submit() { calls.push('submit'); throw new Error('merge submitted') },
    async wait() { calls.push('wait'); throw new Error('merge waited') },
    async status(id) { calls.push('status'); return rows.find(row => row.id === id)!.status! },
  }
  saveJson(join(f.output, 'jobs.json'), s)
  const merge = () => capturedDriver(f.output, () => f.driver.runSchedLanes(['merge', f.output], { scheduler, collect: async () => rows }))
  return { ...f, p, s, rows, selection, calls, merge, archived }
}

describe('per-script selection regression', () => {
  test.each(['scripts', 'claudeVersions', 'heavyScripts', 'aiCriteria'] as const)('CR3-1 preparation failure never retains rejected %s input in any artifact', async list => {
    const output = scratch(), token = fakeToken('', `rejected-${list}`), calls: string[] = [], fetches: string[] = []
    const args = list === 'aiCriteria' ? ['--claude-versions', matrix.AI_VERSION, '--ai-criteria', token]
      : list === 'scripts' ? ['--scripts', token]
      : ['--claude-versions', list === 'claudeVersions' ? token : matrix.MATRIX_VERSIONS[0]!,
        '--heavy-scripts', list === 'heavyScripts' ? token : SELECTED_HEAVY[0]!]
    const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      fetches.push(String(url)); return new Response('unexpected fixture fetch', { status: 503 })
    }) as typeof globalThis.fetch)
    try {
      if (list === 'aiCriteria') {
        // Numeric syntax rejects a token before execution. Also bypass that
        // parser below to exercise the failure-artifact boundary directly.
        const parsed = await capturedDriver(output, () => runSchedLanes([sha, '--output', output, ...args], { scheduler: forbiddenScheduler(calls) }))
        expect(parsed.code).toBe(64)
        expect(readdirSync(output)).toEqual([])
        assertNoLeak(parsed)
      }
      // sha is a syntactically valid fixture SHA with no commit object. An
      // archive failure precedes canonical validation and context creation;
      // this is precisely when raw request selectors must not be retained.
      const rawAI = { claudeVersions: [matrix.AI_VERSION], aiCriteria: [token] } as unknown as ScriptSelection
      const result = await capturedDriver(output, () => list === 'aiCriteria'
        ? execute({ commit: sha, output, parts: ['bursts'], resume: false, dryRun: false, selection: rawAI }, false, {}, { scheduler: forbiddenScheduler(calls) })
        : runSchedLanes([sha, '--output', output, '--parts', 'bursts', ...args], { scheduler: forbiddenScheduler(calls) }))
      expect(result.code).toBe(2)
      expect(calls).toEqual([]); expect(fetches).toEqual([])
      expect(result.stdout).toBe(`SCHED-LANES SELECTIVE FAIL ${sha} preparation/resume failed\n`)
      const verdict = JSON.parse(readFileSync(join(output, 'verdict.json'), 'utf8'))
      expect(Object.hasOwn(verdict, 'selection')).toBe(false)
      expect(verdict.reasons).toEqual(['preparation/resume failed'])
      // Include every output entry, directories included: writtenFile scans
      // their contents recursively. No source archive exists at this stage.
      assertNoLeak({ stdout: result.stdout, stderr: result.stderr, artifacts: readdirSync(output).map(name => writtenFile(join(output, name))) })
    } finally { fetch.mockRestore() }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('run accepts burst numbers/names, heavy versions/files and their combination in separate-argument style', () => {
    const p = plan(), output = scratch(), names = burstNames(p, [44, 48])
    for (const args of [
      ['--scripts', '44,48'], ['--scripts', names.join(',')],
      ['--claude-versions', matrix.MATRIX_VERSIONS.join(','), '--heavy-scripts', SELECTED_HEAVY.join(',')],
      ['--scripts', '44', '--claude-versions', matrix.AI_VERSION, '--heavy-scripts', SELECTED_HEAVY[0]!],
    ]) expect(() => parseArgs([sha, '--output', output, ...args])).not.toThrow()
  })
  test('refuses empty, repeated, equals-style and unpaired options; merge accepts none of them', () => {
    const output = scratch()
    for (const args of [
      ['--scripts', ''], ['--scripts'], ['--scripts=44'], ['--scripts', '44', '--scripts', '48'],
      ['--heavy-scripts', SELECTED_HEAVY[0]!], ['--claude-versions', matrix.AI_VERSION],
      ['--claude-versions', '', '--heavy-scripts', SELECTED_HEAVY[0]!],
      ['--claude-versions', matrix.AI_VERSION, '--heavy-scripts', ''],
      [`--claude-versions=${matrix.AI_VERSION}`, '--heavy-scripts', SELECTED_HEAVY[0]!],
      ['--claude-versions', matrix.AI_VERSION, `--heavy-scripts=${SELECTED_HEAVY[0]}`],
      ['--claude-versions', matrix.AI_VERSION, '--heavy-scripts', SELECTED_HEAVY[0]!, '--heavy-scripts', SELECTED_HEAVY[0]!],
      ['--claude-versions', matrix.AI_VERSION, '--claude-versions', matrix.AI_VERSION, '--heavy-scripts', SELECTED_HEAVY[0]!],
    ]) expect(() => parseArgs([sha, '--output', output, ...args])).toThrow()
    for (const args of [['--scripts', '44'], ['--claude-versions', matrix.AI_VERSION], ['--heavy-scripts', SELECTED_HEAVY[0]!]]) {
      expect(() => parseMergeArgs(['merge', output, ...args])).toThrow()
    }
  })
  test.each([
    ['unknown', ['999']], ['duplicate number', ['44', '44']],
    ['duplicate alias', ['44', 'test-44-fmk-deferred-burst.sh']],
    ['collab1', ['41']], ['Codex', ['test-111-fmk-real-codex-ai-ac11.sh']],
    ['non-lane', ['2']], ['empty', []],
  ])('planning refuses %s burst selections independently of CLI parsing', (_kind, scripts) => {
    const p = plan()
    // Use the real filename for the alias: names may change without changing
    // the numeric identity rule.
    const input = scripts[0] === '44' && scripts.length === 2 && scripts[1] !== '44' ? ['44', burstNames(p, [44])[0]!] : scripts
    expect(() => { selectedPlan({ scripts: input }, p) }).toThrow()
  })
  test('numbers and names resolve canonically while the full coverage inventory is preserved', () => {
    const full = plan(), numbers = selectedPlan({ scripts: ['48', '44'] }), names = selectedPlan({ scripts: burstNames(full, [44, 48]) })
    expect(numbers.selection).toEqual({ scripts: burstNames(full, [44, 48]) })
    expect(names.selection).toEqual(numbers.selection)
    expect(numbers.jobs).toEqual(full.jobs)
    expect(() => assertCoverage(numbers, modules)).not.toThrow()
    expect(selectJobs(numbers).map(j => j.key)).toEqual(['sel-bursts'])
    expect(selectJobs(full)).toEqual(full.jobs.filter(j => j.executor === 'scheduler'))
    assertNoLeak({ numbers, names })
  })
  test('full matrix coverage is checked before projecting a valid burst selection', () => {
    const p = plan(), changed = { ...modules, matrix: { ...matrix, matrixPlan(...args: Parameters<typeof matrix.matrixPlan>) {
      const jobs = matrix.matrixPlan(...args); jobs[0]!.invocations[0]!.trial = 2; return jobs
    } } }
    expect(() => makePlan(repo, changed, { ...p, selection: { scripts: burstNames(p, [44]) } } as SelectedPlan)).toThrow(/Heavy.*(?:inventory|coverage|drift)/)
  })
  test('the archived selectedClaudePlan supplies selected-heavy trials with distinct keys and valid result contracts', async () => {
    const { p, archived, tree, selection } = await selectedHeavyFixture(), jobs = selectJobs(p)
    expect(p.jobs).toHaveLength(plan().jobs.length)
    expect(jobs).toHaveLength(selection.claudeVersions!.length)
    const gates = archived.matrix.discoverGateScripts(readdirSync(join(tree, 'tests/integration')))
    const planner = archived.matrix.selectedClaudePlan as (...args: unknown[]) => matrix.MatrixJob[]
    const expected = planner(selection.claudeVersions, gates, readdirSync(join(tree, 'tests/real-agent')), false, undefined, selection.heavyScripts)
    expect(jobs.map(job => job.matrix)).toEqual(expected)
    expect(new Set([...p.jobs, ...jobs].map(j => j.key)).size).toBe(p.jobs.length + jobs.length)
    for (const job of jobs) {
      expect(job.executor).toBe('scheduler'); expect(job.part).toBe('heavy')
      expect(job.matrix!.runtimeLatest).toBe(false)
      expect(job.matrix!.invocations).toEqual(SELECTED_HEAVY.flatMap(file => [1, 2, 3].map(trial => ({ script: `real-agent/${file}`, trial, model: 'default' }))))
      const rows = job.matrix!.invocations.map(i => ({ ...i, version: job.matrix!.version, model: p.model, exit: 0, reported: true, duplicates: 0, tokens: null }))
      expect(() => archived.matrix.assertJobComplete(job.matrix!, rows, p.model, p.aiModel)).not.toThrow()
    }
    const version = archived.matrix.MATRIX_VERSIONS[0]!
    const singleton = makePlan(tree, archived, { ...p, selection: { ...selection, claudeVersions: [version] } })
    expect(singleton.selection).toEqual({ ...selection, claudeVersions: [version] })
    expect(selectJobs(singleton).map(job => job.matrix!.version)).toEqual([version])
    assertNoLeak(p)
  })
  test('refuses an archived pre-heavyScripts matrix instead of silently running its full selected matrix', async () => {
    // The merged reference matrix supports heavyScripts; model main's earlier
    // five-argument planner, which ignores a heavy-script selection.
    const f = await driverFixture(disableSelectedHeavy), selection = { claudeVersions: [...matrix.MATRIX_VERSIONS], heavyScripts: [...SELECTED_HEAVY] }
    expect(() => { makePlan(f.tree, f.archived, { ...f.p, selection } as SelectedPlan) }).toThrow()
  })
  test('CR3-2 latency selection preserves archived 104-107-before-103 order and rejects missing or duplicate tuples', async () => {
    const f = await driverFixture(tree => { growHeavyTree(tree); enableSelectedHeavy(tree) })
    const latency = 'test-103-fmk-real-latency100.sh', compact = 'test-104-fmk-real-idle-compact.sh'
    const selection = { claudeVersions: [f.archived.matrix.MATRIX_VERSIONS[0]!], heavyScripts: [latency, compact] }
    const full = f.p.jobs.find(j => j.matrix?.version === f.archived.matrix.AI_VERSION)!.matrix!
    const fullScripts = full.invocations.map(i => i.script), latencyIndex = fullScripts.indexOf(`real-agent/${latency}`)
    for (const n of [104, 105, 106, 107]) {
      const file = f.archived.matrix.HEAVY_SCRIPTS.find(file => ci.fileNameNumber(file) === n)!
      expect(fullScripts).toContain(`real-agent/${file}`)
      expect(latencyIndex).toBeGreaterThan(fullScripts.indexOf(`real-agent/${file}`))
    }
    const p = makePlan(f.tree, f.archived, { ...f.p, selection }), jobs = selectJobs(p)
    expect(p.selection).toEqual(selection)
    expect(jobs).toHaveLength(1)
    const expected = [compact, latency].flatMap(file => [1, 2, 3].map(trial => ({ script: `real-agent/${file}`, trial, model: 'default' as const })))
    expect(jobs[0]!.matrix!.invocations).toEqual(expected)
    const rows = evidence(p, f.root, jobs)
    const results = rows[0]!.runLog!.split('\n').filter(line => line.startsWith('real-agent-result: ')).map(line => f.archived.matrix.parseResultLine(line)!)
    expect(() => f.archived.matrix.assertJobComplete(jobs[0]!.matrix!, results, p.model, p.aiModel)).not.toThrow()
    expect(() => planApi.assertSelection(p, f.archived)).not.toThrow()
    const verdict = mergeVerdict(f.root, p, rows, f.archived, noCollab, identity(p))
    expect(verdict.outcome).toBe('PASS'); expect(verdict.reasons).toEqual([])
    expect(verdict.results[jobs[0]!.key]).toEqual(results)
    const planner = f.archived.matrix.selectedClaudePlan as (...args: unknown[]) => matrix.MatrixJob[]
    const damage = (job: matrix.MatrixJob, kind: string) => {
      if (kind === 'missing') job.invocations.pop()
      // Same length: reject the duplicate/missing tuple, not just the count.
      else job.invocations[job.invocations.length - 1] = { ...job.invocations[0]! }
    }
    const refused = []
    for (const kind of ['missing', 'duplicate']) {
      const changed = { ...f.archived, matrix: { ...f.archived.matrix,
        selectedClaudePlan(...args: Parameters<typeof matrix.selectedClaudePlan>) {
          const matrices = planner(...args); damage(matrices[0]!, kind); return matrices
        },
      } }
      expect(() => { makePlan(f.tree, changed, { ...f.p, selection }) }).toThrow(/compatible heavy-script selection/)
      const saved: Plan = JSON.parse(JSON.stringify(p))
      damage(saved.selectedHeavyJobs![0]!.matrix!, kind)
      expect(() => planApi.assertSelection(saved, f.archived)).toThrow('Selected job inventory drift')
      // Matching result evidence cannot make a damaged saved selection valid.
      const badRows = evidence(saved, f.root, saved.selectedHeavyJobs!)
      const badVerdict = mergeVerdict(f.root, saved, badRows, f.archived, noCollab, identity(saved))
      expect(badVerdict.outcome).toBe('FAIL')
      expect(badVerdict.reasons).toContain('Selected job inventory drift')
      refused.push(badVerdict)
    }
    assertNoLeak({ p, rows, verdict, refused })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('heavy CLI singleton version and script subset persist and produce exactly one selective dry-run workload', async () => {
    const f = await candidateFixture(enableSelectedHeavy), version = f.archived.matrix.MATRIX_VERSIONS[0]!
    const heavyScripts = [SELECTED_HEAVY[1]!], selection = { claudeVersions: [version], heavyScripts }
    // Only inert, named model inputs reach modelInputs; restore the caller's
    // values even if the CLI or its assertions fail. No credential is read.
    const inputs = { CI_ANTHROPIC_MODEL: 'fixture/model', CI_ANTHROPIC_AI_MODEL: 'fixture/ai', CI_ANTHROPIC_BASE_URL: 'https://example.invalid' }
    const previous = Object.fromEntries(Object.keys(inputs).map(key => [key, process.env[key]]))
    try {
      for (const [key, value] of Object.entries(inputs)) process.env[key] = value
      const result = await selectionRun(f, [f.commit, '--output', f.output, '--parts', 'heavy',
        '--claude-versions', version, '--heavy-scripts', heavyScripts.join(','), '--dry-run'], 'shared-per-host')
      expect(result.code).toBe(3)
      expect(result.stdout).toContain(`SCHED-LANES SELECTIVE DRY-RUN ${f.commit}`)
      expect(result.stdout).not.toContain('SCHED-LANES PASS')
      const p: Plan = JSON.parse(readFileSync(join(f.output, 'plan.json'), 'utf8'))
      const s: RunState = JSON.parse(readFileSync(join(f.output, 'jobs.json'), 'utf8'))
      expect(p.selection).toEqual(selection); expect(s.plan.selection).toEqual(selection)
      const jobs = selectJobs(p)
      expect(jobs.map(job => job.matrix!.version)).toEqual([version])
      expect(jobs.map(job => job.part)).toEqual(['heavy'])
      const commands: string[][] = JSON.parse(readFileSync(join(f.output, 'commands.json'), 'utf8'))
      expect(commands).toEqual(jobs.map(job => submitArgs(f.output, s, job, null)))
      expect(commands).toHaveLength(1)
      expect(commands[0]!.filter(arg => arg.startsWith('SCHED_DEADLINE_S='))).toEqual([`SCHED_DEADLINE_S=${jobs[0]!.deadlineSeconds - 600}`])
      expect(commands[0]![commands[0]!.indexOf(`SCHED_DEADLINE_S=${jobs[0]!.deadlineSeconds - 600}`) - 1]).toBe('--env')
      expect(commands.map(args => args.slice(args.indexOf('--') + 1))).toEqual([
        ['claude', version, '0', '--keep-going', ...[1, 2, 3].map(trial => `real-agent/${heavyScripts[0]}:${trial}:default`)],
      ])
      assertNoLeak({ result, files: ['plan.json', 'jobs.json', 'commands.json'].map(name => writtenFile(join(f.output, name))) })
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('selected-heavy submitArgs places keep-going after either latest flag and reserves 600 seconds only on sel-N jobs', async () => {
    const f = await selectedHeavyFixture(), p = f.p, s = state(p), selected = selectJobs(p)[0]!
    // The archived selector currently emits runtimeLatest=false. Exercise
    // submitArgs' two flag forms directly without changing that planner API.
    for (const runtimeLatest of [false, true]) {
      const job = { ...selected, matrix: { ...selected.matrix!, runtimeLatest } }
      const args = submitArgs(f.root, s, job, null)
      expect(args.slice(args.indexOf('--') + 1)).toEqual(['claude', job.matrix!.version, job.matrix!.runtimeLatest ? '1' : '0', '--keep-going',
        ...job.matrix!.invocations.map(i => `${i.script}:${i.trial}:${i.model}`)])
      expect(args.filter(arg => arg.startsWith('SCHED_DEADLINE_S='))).toEqual([`SCHED_DEADLINE_S=${job.deadlineSeconds - 600}`])
      expect(args[args.indexOf(`SCHED_DEADLINE_S=${job.deadlineSeconds - 600}`) - 1]).toBe('--env')
      expect(args[args.indexOf('--timeout') + 1]).toBe('3h')
    }
    // Full catalog records remain unchanged even beside a selective Plan.
    for (const job of p.jobs.filter(job => job.matrix)) {
      const args = submitArgs(f.root, s, job, null)
      expect(args).not.toContain('--keep-going')
      expect(args.some(arg => arg.startsWith('SCHED_DEADLINE_S='))).toBe(false)
    }
  })
  test.each(['missing', 'duplicate'] as const)('selected-heavy refuses an archived runner with %s keep-going support before submission', async kind => {
    const line = 'if [[ "${1:-}" == --keep-going ]]; then keep_going=1; shift; fi'
    const f = await candidateFixture(tree => {
      enableSelectedHeavy(tree)
      const path = join(tree, 'docker/real-agent-job.sh'), source = readFileSync(path, 'utf8')
      expect(source.split('\n').filter(value => value === line)).toHaveLength(1)
      writeFileSync(path, source.replace(line, kind === 'missing' ? '# no keep-going support' : `${line}\n${line}`))
    })
    // Import the newly committed fixture at a fresh path: candidateFixture's
    // initial modules were loaded before its edit callback ran.
    const archived = await commitModules(archiveCommit(f.tree, f.commit, scratch()))
    const full = makePlan(f.tree, archived, { ...f.p, commit: f.commit })
    expect(full.jobs).toHaveLength(f.p.jobs.length)
    expect(full.selection).toBeUndefined()
    const selection = { claudeVersions: [full.latest], heavyScripts: [SELECTED_HEAVY[0]!] }
    // Direct planning pins the literal independently of the CLI's safe-error projection.
    expect(() => { makePlan(f.tree, archived, { ...full, selection }) }).toThrow('Commit lacks heavy keep-going support')
    const result = await selectionRun(f, [f.commit, '--output', f.output, '--parts', 'heavy',
      '--claude-versions', full.latest, '--heavy-scripts', SELECTED_HEAVY[0]!], 'shared-per-host')
    expect(result.code).toBe(2)
    expect(result.stdout).toBe(`SCHED-LANES SELECTIVE FAIL ${f.commit} Commit lacks heavy keep-going support\n`)
    expect(f.calls).toEqual([])
    expect(existsSync(join(f.output, 'commands.json'))).toBe(false)
    expect(JSON.parse(readFileSync(join(f.output, 'verdict.json'), 'utf8')).reasons).toEqual(['Commit lacks heavy keep-going support'])
    expect(readFileSync(join(f.output, 'report.md'), 'utf8')).toContain('Commit lacks heavy keep-going support')
    assertNoLeak({ result, files: ['verdict.json', 'report.md'].map(name => writtenFile(join(f.output, name))) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each(['unknown version', 'duplicate version', 'unknown script', 'duplicate script', 'missing versions', 'missing scripts'])('selected-heavy refuses %s at planning time', async kind => {
    const { tree, archived, p, selection } = await selectedHeavyFixture()
    if (kind === 'unknown version') selection.claudeVersions = ['9.9.999']
    if (kind === 'duplicate version') selection.claudeVersions = [matrix.AI_VERSION, matrix.AI_VERSION]
    if (kind === 'unknown script') selection.heavyScripts = ['test-999-fmk-real-unknown.sh']
    if (kind === 'duplicate script') selection.heavyScripts = [SELECTED_HEAVY[0]!, SELECTED_HEAVY[0]!]
    if (kind === 'missing versions') delete selection.claudeVersions
    if (kind === 'missing scripts') delete selection.heavyScripts
    expect(() => { makePlan(tree, archived, { ...p, selection } as SelectedPlan) }).toThrow()
  })
  test.each(ISOLATIONS)('%s submits only selected bursts, with full-run arguments, bounded occupancy and submit-once resume', async isolation => {
    const full = plan(), p = selectedPlan({ scripts: burstNames(full) }), s = state(p), output = scratch()
    s.burstIsolation = isolation
    const expectedJobs = [selectedBurst(p)]
    const submissions: string[][] = [], statuses = new Map<string, Status>()
    const unpinned = UNPINNED_ISOLATIONS.includes(isolation)
    const limit = 1
    let peak = 0, interrupt = true
    const scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit(args) {
        const id = `selected-${submissions.length}`, option = (key: string) => args[args.indexOf(key) + 1]!
        submissions.push(args)
        statuses.set(id, { id, terminal: false, state: 'queued', exit_code: null, memory: 0, cpus: 0, cgroups: '', network: '',
          name: option('--name'), context_dir: option('--context'), requested_host: args.includes('--host') ? option('--host') : null,
          remote_host: null, exclusive: args.includes('--exclusive') })
        peak = Math.max(peak, [...statuses.values()].filter(row => !row.terminal).length)
        return id
      },
      async status(id) { return statuses.get(id)! },
      async wait(ids) {
        if (interrupt) { interrupt = false; throw new Error('selection fixture interrupted wait') }
        const row = statuses.get(ids[0]!)!
        row.terminal = true; row.state = 'succeeded'; row.exit_code = 0
        row.remote_host = row.requested_host ?? s.hosts[Number(row.id.split('-')[1]) % s.hosts.length]!
      },
    }
    const save = () => saveJson(join(output, 'jobs.json'), s)
    await expectRejectionToThrow(runJobs(output, s, scheduler, save), 'selection fixture interrupted wait')
    expect(submissions).toHaveLength(limit)
    await runJobs(output, s, scheduler, save)
    expect(peak).toBeLessThanOrEqual(limit)
    expect(Object.keys(s.jobs).sort()).toEqual(expectedJobs.map(j => j.key).sort())
    expect(submissions).toHaveLength(expectedJobs.length)
    for (const args of submissions) {
      const job = expectedJobs.find(j => args.includes(jobName(full, j)))!
      expect(job).toBeDefined()
      const host = args.includes('--host') ? args[args.indexOf('--host') + 1]! : null
      expect(args).toEqual(submitArgs(output, s, job, host))
    }
    assertNoLeak({ submissions, state: writtenFile(join(output, 'jobs.json')) })
  })
  test.each(ISOLATIONS)('%s selection keeps execution and merge placement refusals', async isolation => {
    const p = selectedPlan({ scripts: burstNames(plan(), [44]) }), output = scratch(), s = state(p)
    s.burstIsolation = isolation
    const job = selectedBurst(p), rows = evidence(p, output, [job]), row = rows[0]!
    s.jobs = { [job.key]: { phase: 'submitted', id: row.id, host: BURST_HOSTS[0] } }
    Object.assign(row.status!, { requested_host: UNPINNED_ISOLATIONS.includes(isolation) ? null : BURST_HOSTS[0], exclusive: true, remote_host: 'outside-host.example.invalid' })
    const scheduler: Scheduler = { ...forbiddenScheduler([]), async status() { return row.status! } }
    await expectRejectionToThrow(runJobs(output, s, scheduler, () => {}), /different host/)
    const verdict = mergeVerdict(output, p, rows, modules, noCollab, s)
    expect(verdict.outcome).toBe('FAIL')
    expect(verdict.reasons).toContain(`${job.key}: Burst placed on a different host`)
    assertNoLeak(verdict)
  })
  test.each(ISOLATIONS)('%s mixed burst/heavy selection drives the same dry-run and submission projection with full-run caps', async isolation => {
    const f = await selectedHeavyFixture(), selection = { ...f.selection, scripts: burstNames(f.p, [44, 48]) }
    const p = makePlan(f.tree, f.archived, { ...f.p, selection } as SelectedPlan), jobs = selectJobs(p)
    const { selection: _selection, ...fullInput } = f.p
    const full = makePlan(f.tree, f.archived, fullInput), s = { ...state(p), treeHash: f.treeHash, kitHash: f.kitHash, contexts: prepareContexts(f.tree, f.root, p) }
    s.burstIsolation = isolation
    expect(readFileSync(join(f.root, 'heavy/kit/entry-heavy.sh'))).toEqual(readFileSync(join(repo, 'scripts/sched-lanes/template/entry-heavy.sh')))
    expect(readFileSync(join(f.root, 'lane/kit/entry-heavy.sh'))).toEqual(baseHeavyEntry())
    expect(jobs.filter(j => j.part === 'bursts').map(j => j.key)).toEqual(['sel-bursts'])
    expect(jobs.filter(j => j.matrix)).toHaveLength(selection.claudeVersions!.length)
    const { result, commands: dryCommands } = await selectedDryCommands(f.root, s)
    const unpinned = UNPINNED_ISOLATIONS.includes(isolation)
    expect(dryCommands).toEqual(jobs.map(j => submitArgs(f.root, s, j, j.part === 'bursts' && !unpinned ? s.hosts[0]! : null)))
    const submitted = await selectedSubmissions(f.root, s)
    expect(submitted).toHaveLength(jobs.length)
    expect(Object.keys(s.jobs).sort()).toEqual(jobs.map(j => j.key).sort())
    for (const job of jobs) {
      const args = submitted.find(args => args.includes(jobName(p, job)))!
      const counterpart = full.jobs.find(j => job.matrix ? j.matrix?.version === job.matrix.version && !j.matrix.runtimeLatest : j.part === 'bursts')!
      expect(counterpart).toBeDefined()
      const host = args.includes('--host') ? args[args.indexOf('--host') + 1]! : null
      const baseline = submitArgs(f.root, { ...s, plan: full }, counterpart, host)
      // Besides names, Dockerfile keys and invocations, selected heavy jobs
      // alone gain a collection reserve. Every other submission arg is exact.
      const contractArgs = (argv: string[]) => {
        const ignored = new Set(['--name', '--dockerfile', ...(job.part === 'bursts' ? ['--timeout'] : [])])
        return argv.slice(0, argv.indexOf('--')).filter((value, i) => !ignored.has(value) && !ignored.has(argv[i - 1]!)
          && (job.part !== 'bursts' || (!value.startsWith('SCHED_DEADLINE_S=') && !(value === '--env' && (argv[i + 1]?.startsWith('SCHED_DEADLINE_S=') || argv[i + 1]?.startsWith('SCHED_CANARY=')))
            && !value.startsWith('SCHED_CANARY='))))
      }
      const deadline = `SCHED_DEADLINE_S=${job.deadlineSeconds - 600}`
      if (job.matrix) {
        expect(args.filter(arg => arg.startsWith('SCHED_DEADLINE_S='))).toEqual([deadline])
        expect(args[args.indexOf(deadline) - 1]).toBe('--env')
        expect(args.slice(args.indexOf('--') + 1)).toEqual(['claude', job.matrix.version, job.matrix.runtimeLatest ? '1' : '0', '--keep-going',
          ...job.matrix.invocations.map(i => `${i.script}:${i.trial}:${i.model}`)])
      }
      const unchanged = args.filter((value, i) => !job.matrix || (value !== deadline && !(value === '--env' && args[i + 1] === deadline)))
      expect(contractArgs(unchanged)).toEqual(contractArgs(baseline))
      const dockerfile = args[args.indexOf('--dockerfile') + 1]!
      expect(dockerfile).toBe(`Dockerfile.${job.key}`)
      expect(existsSync(join(jobContext(f.root, job), dockerfile))).toBe(true)
    }
    assertNoLeak({ result, submitted, commands: writtenFile(join(f.root, 'commands.json')) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('selected-heavy fixture keeps the base lane entry after the updated kit is committed in scratch', async () => {
    // candidateFixture commits the current kit into its own repository.
    // Re-archive that commit just as driverFixture will after the real commit.
    const committed = await candidateFixture(), f = await selectedHeavyFixture(committed.tree)
    const original = baseHeavyEntry(), updated = readFileSync(join(repo, 'scripts/sched-lanes/template/entry-heavy.sh'))
    expect(f.commit).toBe(committed.commit)
    expect(readFileSync(join(f.tree, 'scripts/sched-lanes/template/entry-heavy.sh'))).toEqual(updated)
    expect(updated).not.toEqual(original)
    const s = { ...state(f.p), treeHash: f.treeHash, kitHash: f.kitHash, contexts: prepareContexts(f.tree, f.root, f.p) }
    expect(readFileSync(join(f.root, 'lane/kit/entry-heavy.sh'))).toEqual(original)
    expect(readFileSync(join(f.root, 'heavy/kit/entry-heavy.sh'))).toEqual(updated)
    const { commands } = await selectedDryCommands(f.root, s)
    const submitted = await selectedSubmissions(f.root, s)
    expect(submitted).toEqual(commands)
    expect(submitted).toHaveLength(f.selection.claudeVersions!.length)
    assertNoLeak({ commands, submitted })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('mixed selected plan intersects parts in both dry-run commands and scheduler submissions', async () => {
    const f = await selectedHeavyFixture(), selection = { ...f.selection, scripts: burstNames(f.p, [44, 48]) }
    const mixed = makePlan(f.tree, f.archived, { ...f.p, selection })
    const contexts = prepareContexts(f.tree, f.root, mixed)
    const catalog = jobCatalog(mixed).filter(j => j.executor === 'scheduler')
    const cases: { parts: Plan['parts']; burstKeys: string[]; versions: string[] }[] = [
      { parts: ['bursts'], burstKeys: ['sel-bursts'], versions: [] },
      { parts: ['heavy'], burstKeys: [], versions: [...f.archived.matrix.MATRIX_VERSIONS] },
    ]
    for (const { parts, burstKeys, versions } of cases) {
      const p = { ...mixed, parts }, s = { ...state(p), treeHash: f.treeHash, kitHash: f.kitHash, contexts }
      // Independent expected keys/versions, never selectedJobs as the oracle.
      const expected = [...jobCatalog(mixed).filter(j => burstKeys.includes(j.key)), ...mixed.selectedHeavyJobs!.filter(j => versions.includes(j.matrix!.version))]
      expect(expected.filter(j => j.part === 'bursts').map(j => j.key)).toEqual(burstKeys)
      expect(expected.filter(j => j.matrix).map(j => j.matrix!.version)).toEqual(versions)
      const excludedNames = new Set(catalog.filter(j => !expected.includes(j)).map(j => jobName(p, j)))
      const { commands } = await selectedDryCommands(f.root, s)
      expect(commands).toEqual(expected.map(j => submitArgs(f.root, s, j, j.part === 'bursts' ? s.hosts[0]! : null)))
      expect(commands.filter(args => excludedNames.has(args[args.indexOf('--name') + 1]!))).toEqual([])
      const submitted = await selectedSubmissions(f.root, s)
      expect(Object.keys(s.jobs).sort()).toEqual(expected.map(j => j.key).sort())
      expect(submitted.map(args => args[args.indexOf('--name') + 1]).sort()).toEqual(expected.map(j => jobName(p, j)).sort())
      expect(submitted.filter(args => excludedNames.has(args[args.indexOf('--name') + 1]!))).toEqual([])
      assertNoLeak({ submitted, commands: writtenFile(join(f.root, 'commands.json')), state: writtenFile(join(f.root, 'jobs.json')) })
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('integrity requires only selected retained files and still checks their package, canary and completeness', () => {
    const p = selectedPlan({ scripts: burstNames(plan(), [44, 48]) }), output = scratch()
    const jobs = [selectedBurst(p)], expectedIdentity = identity(p)
    evidence(p, output, jobs)
    // Unselected canaries/files are deliberately absent.
    expectedIdentity.canaries = Object.fromEntries(jobs.map(j => [j.key, expectedIdentity.canaries[j.key]!]))
    expect(burstIntegrityProblems(output, p, modules, expectedIdentity)).toEqual([])
    const dir = join(output, 'jobs', jobs[0]!.key, 'out/runner/shard-1')
    for (const file of ['package.sha256', 'canary.txt', 'result.txt']) {
      const path = join(dir, file), original = readFileSync(path)
      writeFileSync(path, 'invalid selected evidence\n')
      expect(burstIntegrityProblems(output, p, modules, expectedIdentity).length).toBeGreaterThan(0)
      writeFileSync(path, original)
    }
    expect(burstIntegrityProblems(output, p, modules, expectedIdentity)).toEqual([])
  })
  test('verdict passes selected jobs only, reports unselected work as not selected, and rejects extra evidence', async () => {
    const p = selectedPlan({ scripts: burstNames(plan(), [44, 48]) }), output = scratch()
    const jobs = [selectedBurst(p)], rows = evidence(p, output, jobs)
    const verdict = mergeVerdict(output, p, rows, modules, { problems: ['collab1 part missing'], results: [] }, identity(p))
    expect(verdict.outcome).toBe('PASS'); expect(verdict.reasons).toEqual([])
    const stdout = await checkedWriteVerdict(output, repo, p, verdict, rows, identity(p).packageSha256, noCollab)
    expect(stdout).toContain(`SCHED-LANES SELECTIVE PASS ${sha}`)
    expect(stdout).not.toContain('SCHED-LANES PASS')
    const report = readFileSync(join(output, 'report.md'), 'utf8')
    expect(report).toMatch(/not selected/i)
    expect(report).not.toMatch(/missing|exists 0 times/i)
    const extra = evidence(p, scratch(), [p.jobs.find(j => j.part === 'bursts')!])[0]!
    const refused = mergeVerdict(output, p, [...rows, extra], modules, noCollab, identity(p))
    expect(refused.outcome).toBe('FAIL'); expect(refused.reasons.join('\n')).toMatch(/extra|unselected|not selected/i)
    const failedLine = await checkedWriteVerdict(output, repo, p, refused, [...rows, extra], identity(p).packageSha256, noCollab)
    expect(failedLine).toContain(`SCHED-LANES SELECTIVE FAIL ${sha}`)
    expect(failedLine).not.toContain('SCHED-LANES PASS')
    assertNoLeak({ verdict, refused, report })
  })
  test.each(ISOLATIONS)('%s dry run persists selection and emits only the selected full-run commands with exit 3', async isolation => {
    const f = await candidateFixture(), args = [f.commit, '--output', f.output, '--parts', 'bursts', '--scripts', '48,44', '--dry-run']
    const result = await selectionRun(f, args, isolation)
    expect(result.code).toBe(3)
    expect(result.stdout).toContain(`SCHED-LANES SELECTIVE DRY-RUN ${f.commit}`)
    expect(result.stdout).not.toContain('SCHED-LANES PASS')
    const p: SelectedPlan = JSON.parse(readFileSync(join(f.output, 'plan.json'), 'utf8'))
    const s: RunState = JSON.parse(readFileSync(join(f.output, 'jobs.json'), 'utf8'))
    expect(p.selection).toEqual({ scripts: burstNames(p, [44, 48]) })
    expect(s.plan).toMatchObject({ selection: p.selection })
    const commands = JSON.parse(readFileSync(join(f.output, 'commands.json'), 'utf8'))
    const jobs = [selectedBurst(p)]
    expect(commands).toEqual(jobs.map(job => submitArgs(f.output, s, job, UNPINNED_ISOLATIONS.includes(isolation) ? null : s.hosts[0]!)))
    expect(commands).toHaveLength(1)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each([false, true])('merge reads selection from jobs.json and exits 3 for selected-heavy=%s without collab1 evidence', async heavy => {
    const f = await selectiveMergeFixture(heavy), before = readFileSync(join(f.output, 'jobs.json'))
    const result = await f.merge()
    expect(result.code).toBe(3)
    expect(result.stdout).toContain(`SCHED-LANES SELECTIVE PASS ${f.commit}`)
    expect(result.stdout).not.toContain('SCHED-LANES PASS')
    const verdict = JSON.parse(readFileSync(join(f.output, 'verdict.json'), 'utf8')), report = readFileSync(join(f.output, 'report.md'), 'utf8')
    expect(verdict.selective).toBe(true); expect(verdict.selection).toEqual(f.p.selection)
    for (const value of [...(f.selection.scripts ?? []), ...(f.selection.heavyScripts ?? []), ...(f.selection.claudeVersions ?? [])]) expect(report).toContain(value)
    expect(report).toMatch(/not selected/i)
    expect(readFileSync(join(f.output, 'jobs.json'))).toEqual(before)
    expect(f.calls).not.toContain('submit'); expect(f.calls).not.toContain('wait')
    assertNoLeak({ verdict, report })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('candidate plus selection stays SELECTIVE and records both identities in the verdict and report', async () => {
    const f = await selectiveMergeFixture(false, true), result = await f.merge()
    expect(result.code).toBe(3)
    expect(result.stdout).toContain(`SCHED-LANES SELECTIVE PASS ${f.commit}`)
    expect(result.stdout).not.toContain('SCHED-LANES PASS')
    const verdict = JSON.parse(readFileSync(join(f.output, 'verdict.json'), 'utf8')), report = readFileSync(join(f.output, 'report.md'), 'utf8')
    expect(verdict.selective).toBe(true); expect(verdict.selection).toEqual(f.selection)
    expect(verdict.candidate.identity).toEqual(CANDIDATE_IDENTITY)
    for (const value of [...Object.values(CANDIDATE_IDENTITY), ...f.selection.scripts!]) expect(report).toContain(value)
    assertNoLeak({ verdict, report })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('selected-heavy keeps all nine trial rows and reports the failed job when the first trial fails', async () => {
    const f = await selectedHeavyFixture(), output = f.root
    const selection = { claudeVersions: [f.p.latest], heavyScripts: [SELECTED_HEAVY[0]!, 'test-102-fmk-real-replies.sh', SELECTED_HEAVY[1]!] }
    const p = makePlan(f.tree, f.archived, { ...f.p, parts: ['heavy'], selection }), jobs = selectJobs(p)
    expect(jobs).toHaveLength(1)
    const job = jobs[0]!, rows = evidence(p, output, jobs), item = rows[0]!
    const results = item.runLog!.split('\n').filter(line => line.startsWith('real-agent-result: '))
      .map(line => f.archived.matrix.parseResultLine(line)!)
    expect(results).toHaveLength(9)
    results[0]!.exit = 1
    item.runLog = results.map(row => `real-agent-result: ${JSON.stringify(row)}\n`).join('') + 'SCHED-LANES-HEAVY FAIL\n'
    item.status!.state = 'failed'; item.status!.exit_code = 1
    const verdict = mergeVerdict(output, p, rows, f.archived, noCollab, identity(p))
    expect(verdict.outcome).toBe('FAIL'); expect(verdict.heavy).toBe('FAIL')
    expect(verdict.jobs![job.key]).toBe('FAIL')
    expect(verdict.results[job.key]).toEqual(results)
    const line = await checkedWriteVerdict(output, repo, p, verdict, rows, identity(p).packageSha256, noCollab)
    expect(line).toContain(`SCHED-LANES SELECTIVE FAIL ${p.commit}`)
    const retained = JSON.parse(readFileSync(join(output, `${job.key}.json`), 'utf8'))
    expect(retained.results).toEqual(results)
    expect(retained.results.map((row: matrix.MatrixResult) => row.exit)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0])
    const report = readFileSync(join(output, 'report.md'), 'utf8')
    expect(report).toContain(`- ${job.key}: FAIL`)
    expect(report).toContain('REAL-AGENT-VERDICT SELECTIVE FAIL (9 Claude + 0 Codex invocations)')
    assertNoLeak({ verdict, report, retained })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each(['changed burst', 'dropped burst', 'added burst', 'changed heavy', 'dropped heavy', 'added heavy', 'changed version only'])('resume refuses %s selection before any scheduler call', async kind => {
    const f = await driverFixture(enableSelectedHeavy)
    const burst = { scripts: burstNames(f.p, [44]) }
    const heavy = { claudeVersions: [matrix.AI_VERSION], heavyScripts: [SELECTED_HEAVY[0]!] }
    const beforeSelection = kind.startsWith('added') ? undefined : kind.endsWith('heavy') || kind === 'changed version only' ? heavy : burst
    const requested = kind === 'changed version only'
      ? { ...heavy, claudeVersions: [f.archived.matrix.MATRIX_VERSIONS.find(version => version !== heavy.claudeVersions[0])!] }
      : kind.startsWith('dropped') ? undefined : kind.endsWith('heavy') ? { ...heavy, heavyScripts: [SELECTED_HEAVY[1]!] } : { scripts: burstNames(f.p, [48]) }
    const p = makePlan(f.tree, f.archived, { ...f.p, ...(beforeSelection ? { selection: beforeSelection } : {}) } as SelectedPlan)
    const s = { ...state(p), treeHash: f.treeHash, kitHash: f.kitHash, contexts: prepareContexts(f.tree, f.root, p) }
    saveJson(join(f.root, 'jobs.json'), s)
    const calls: string[] = [], scheduler = forbiddenScheduler(calls)
    const options = { commit: f.commit, output: f.root, parts: p.parts, resume: true, dryRun: true, ...(requested ? { selection: requested } : {}) }
    const result = await capturedDriver(f.root, () => execute(options, false, {}, { scheduler, burstIsolation: s.burstIsolation }))
    expect(result.code).toBe(2)
    expect(result.stdout).toBe(`SCHED-LANES SELECTIVE FAIL ${f.commit} Resume script selection differs\n`)
    expect(calls).toEqual([])
    expect(JSON.parse(readFileSync(join(f.root, 'jobs.json'), 'utf8'))).toEqual(s)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('fixed historical plan changes only the explicit batching/schema and Codex Bot transitions; unrelated jobs and heavy command bytes remain exact', async () => {
    const root = scratch(), commit = '770b2ef1c9e90dad7c2d469bd1fdb17839cd94d7'
    const tree = archiveCommit(repo, commit, root), archived = await commitModules(tree)
    const { latest, parts, model, aiModel, baseUrl } = plan()
    const input = { commit, latest, parts, model, aiModel, baseUrl }
    const before = await import(join(tree, 'scripts/sched-lanes/plan.ts')) as typeof planApi
    const previousScheduler = await import(join(tree, 'scripts/sched-lanes/scheduler.ts')) as typeof import('../scripts/sched-lanes/scheduler.ts')
    const baseline = before.makePlan(tree, archived, input)
    const currentTree = join(root, 'current-tree')
    cpSync(tree, currentTree, { recursive: true }); addCodexBotFixture(currentTree)
    const currentModules = await commitModules(currentTree), current = makePlan(currentTree, currentModules, input)
    expect(Object.hasOwn(baseline, 'integrationScripts')).toBe(false)
    expect(Object.hasOwn(baseline.otherLanes, 'local')).toBe(false)
    const integration = archived.ci.sortCanonical(readdirSync(join(currentTree, 'tests/integration'))
      .filter(file => archived.ci.SCRIPT_FILE_NAME_PATTERN.test(file) && archived.ci.fileNameNumber(file) !== 1))
    const oldBursts = baseline.jobs.filter(j => j.part === 'bursts')
    expect(oldBursts).toHaveLength(17)
    const ack = baseline.otherLanes.exclusive[0]!
    expect(ci.fileNameNumber(ack)).toBe(31)
    const scripts = [oldBursts[0]!.scripts[0]!, ...oldBursts.map(j => j.scripts[1]!), ack]
    const seconds = batchSeconds(tree, scripts)
    const batch = { ...oldBursts[0]!, key: 'bursts', scripts, expectedSeconds: seconds, ...jobTimeout(seconds, archived.ci) }
    // Independent transition oracle: one timing batch, ACK inside, and the
    // dedicated Codex Bot job. Every unrelated job/command remains exact.
    const originalCodex = baseline.jobs.find(job => job.key === 'test-41')!
    const nativeSeconds = batchSeconds(tree, [originalCodex.scripts[0]!]) + archived.ci.DEFAULT_ESTIMATE_SECONDS
    const bot = { ...originalCodex, key: 'test-78', scripts: [originalCodex.scripts[0]!, 'test-78-fmk-real-codex-bot.sh'],
      expectedSeconds: nativeSeconds, ...jobTimeout(nativeSeconds, archived.ci) }
    const expected = { ...baseline, integrationScripts: integration,
      jobs: [batch, ...baseline.jobs.filter(j => j.part !== 'bursts').flatMap(job => job.key === 'test-41' ? [job, bot] : [job])],
      otherLanes: { ...baseline.otherLanes, exclusive: [], local: [] } }
    expect(current).toEqual(expected)
    const beforeDir = join(root, 'baseline'), afterDir = join(root, 'current')
    mkdirSync(beforeDir); mkdirSync(afterDir)
    saveJson(join(beforeDir, 'plan.json'), { ...expected, inventoryCounts: before.inventoryCounts(baseline) })
    saveJson(join(afterDir, 'plan.json'), { ...current, inventoryCounts: planApi.inventoryCounts(current) })
    expect(readFileSync(join(afterDir, 'plan.json'))).toEqual(readFileSync(join(beforeDir, 'plan.json')))
    const s = state(current), unchanged = current.jobs.filter(j => j.executor === 'scheduler' && j.part !== 'bursts')
    saveJson(join(beforeDir, 'commands.json'), unchanged.map(j => previousScheduler.submitArgs(root, s, j, BURST_HOSTS[0])))
    saveJson(join(afterDir, 'commands.json'), unchanged.map(j => submitArgs(root, s, j, BURST_HOSTS[0])))
    expect(readFileSync(join(afterDir, 'commands.json'))).toEqual(readFileSync(join(beforeDir, 'commands.json')))
    const args = submitArgs(root, s, current.jobs[0]!, BURST_HOSTS[0])
    expect(args).toContain('--exclusive'); expect(args.slice(args.indexOf('--') + 1)).toEqual(scripts)
    for (const parts of [['bursts'], ['heavy'], ['bursts', 'heavy']] as Plan['parts'][]) {
      const p = { ...current, parts }
      expect(selectJobs(p)).toEqual(current.jobs.filter(j => j.executor === 'scheduler' && parts.includes(j.part)))
      expect(mergeVerdict(root, p, evidence(p, root), currentModules, noCollab, identity(p)).outcome).toBe('FAIL')
    }
    assertNoLeak({ current, args })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
})

// b.feo gap 2: the real archived five-argument planner supplies AI trials;
// the independent oracle below never calls that planner.
function selectedAITrials(criteria = [12, 20]): matrix.MatrixJob['invocations'] {
  return criteria.flatMap(ac => [1, 2, 3].map(trial => ({ script: `real-agent/test-${100 + ac}-fmk-real-ai-ac${ac}.sh`, trial, model: 'opus' as const })))
}
async function withSelectionModels<T>(action: () => Promise<T>, overrides: Record<string, string | undefined> = {}): Promise<T> {
  const inputs: Record<string, string | undefined> = { CI_ANTHROPIC_MODEL: 'fixture/model', CI_ANTHROPIC_AI_MODEL: 'fixture/ai', CI_ANTHROPIC_BASE_URL: 'https://example.invalid', ...overrides }
  const previous = Object.fromEntries(Object.keys(inputs).map(key => [key, process.env[key]]))
  try {
    for (const [key, value] of Object.entries(inputs)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    return await action()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe('AI-criteria selection regression', () => {
  function expectSelectionRefusal(action: () => unknown, message: string) {
    let caught: unknown
    try { action() } catch (error) { caught = error }
    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe(message)
  }
  test('AI-criteria accepts separate values with versions and optional heavy scripts', () => {
    for (const heavy of [[], ['--heavy-scripts', SELECTED_HEAVY[0]!]]) {
      expect(parseArgs([sha, '--output', '/tmp/fixture', '--claude-versions', matrix.AI_VERSION,
        '--ai-criteria', '20,12', ...heavy]).selection as ScriptSelection).toEqual({ claudeVersions: [matrix.AI_VERSION],
        aiCriteria: [20, 12], ...(heavy.length ? { heavyScripts: [SELECTED_HEAVY[0]!] } : {}) })
    }
  })
  test.each([
    ['duplicate', ['--claude-versions', matrix.AI_VERSION, '--ai-criteria', '12,12'], 'Invalid or duplicate AI criteria selection'],
    ['no versions', ['--ai-criteria', '12'], 'AI criteria require Claude versions'],
    ['equals', ['--claude-versions', matrix.AI_VERSION, '--ai-criteria=12'], 'Invalid option'],
    ['empty', ['--claude-versions', matrix.AI_VERSION, '--ai-criteria', ''], 'Invalid option'],
    ['repeated', ['--claude-versions', matrix.AI_VERSION, '--ai-criteria', '12', '--ai-criteria', '20'], 'Duplicate option'],
    ['noninteger', ['--claude-versions', matrix.AI_VERSION, '--ai-criteria', '12.5'], 'Invalid or duplicate AI criteria selection'],
  ])('AI-criteria refuses %s CLI input with its exact reason', (_kind, args, message) => {
    expectSelectionRefusal(() => parseArgs([sha, '--output', '/tmp/fixture', ...args]), message)
  })
  test('AI-criteria merge refuses the run-only selector with its exact reason', () => {
    expectSelectionRefusal(() => parseMergeArgs(['merge', '/tmp/fixture', '--ai-criteria', '12,20']), 'invalid merge option')
  })
  test('AI-criteria validates against the archived exported criteria, canonicalizes order and preserves the full inventory', async () => {
    const f = await driverFixture(), selection: ScriptSelection = { claudeVersions: [matrix.AI_VERSION], aiCriteria: [20, 12] }
    const p = makePlan(f.tree, f.archived, { ...f.p, selection }), jobs = selectJobs(p)
    expect(p.selection as ScriptSelection).toEqual({ claudeVersions: [matrix.AI_VERSION], aiCriteria: [12, 20] })
    expect(p.jobs).toEqual(f.p.jobs)
    expect(jobs.map(job => job.key)).toEqual(['sel-1'])
    expect(jobs[0]!.matrix!.invocations).toEqual(selectedAITrials())
    expect(() => assertCoverage(p, f.archived)).not.toThrow()
    expect(() => planApi.assertSelection(p, f.archived)).not.toThrow()
    expect(planApi.selectionMatches(p, selection)).toBe(true)
    const invalidArrays: [number[], string][] = [
      [[999], 'Unknown AI criterion selection'],
      [[12, 12], 'Invalid or duplicate AI criteria selection'],
      [[], 'Invalid or duplicate AI criteria selection'],
      [[12.5], 'Invalid or duplicate AI criteria selection'],
    ]
    for (const [aiCriteria, message] of invalidArrays) {
      const rejected: ScriptSelection = { ...selection, aiCriteria }
      expectSelectionRefusal(() => makePlan(f.tree, f.archived, { ...f.p, selection: rejected }), message)
    }
    expectSelectionRefusal(() => makePlan(f.tree, f.archived, { ...f.p, selection: { aiCriteria: [12] } }), 'AI criteria require Claude versions')
  })
  test('AI-criteria follows archived criteria order instead of sorting numerically', async () => {
    const f = await driverFixture(tree => editMatrix(tree,
      'export const AI_CRITERIA = [11, 12, 15, 20, 23, 91, 106] as const',
      'export const AI_CRITERIA = [11, 20, 15, 12, 23, 91, 106] as const'))
    const selection: ScriptSelection = { claudeVersions: [matrix.AI_VERSION], aiCriteria: [12, 20] }
    const p = makePlan(f.tree, f.archived, { ...f.p, selection })
    expect(p.selection as ScriptSelection).toEqual({ claudeVersions: [matrix.AI_VERSION], aiCriteria: [20, 12] })
    expect(selectJobs(p)[0]!.matrix!.invocations).toEqual(selectedAITrials([20, 12]))
    expect(planApi.selectionMatches(p, selection)).toBe(true)
    expect(() => planApi.assertSelection(p, f.archived)).not.toThrow()
  })
  test('AI-criteria unknown criterion refuses with a fixed reason and no unvalidated selection or submission', async () => {
    const f = await candidateFixture(), selection: ScriptSelection = { claudeVersions: [matrix.AI_VERSION], aiCriteria: [999] }
    expect(parseArgs([f.commit, '--output', f.output, '--claude-versions', matrix.AI_VERSION, '--ai-criteria', '999']).selection).toEqual(selection)
    expect(() => makePlan(f.tree, f.archived, { ...f.p, selection })).toThrow('Unknown AI criterion selection')
    const result = await withSelectionModels(() => selectionRun(f, [f.commit, '--output', f.output,
      '--claude-versions', matrix.AI_VERSION, '--ai-criteria', '999'], 'shared-per-host'))
    expect(result.code).toBe(2)
    expect(result.stdout).toBe(`SCHED-LANES SELECTIVE FAIL ${f.commit} Unknown AI criterion selection\n`)
    const verdict = JSON.parse(readFileSync(join(f.output, 'verdict.json'), 'utf8'))
    expect(Object.hasOwn(verdict, 'selection')).toBe(false)
    expect(verdict.reasons).toEqual(['Unknown AI criterion selection'])
    expect(existsSync(join(f.output, 'commands.json'))).toBe(false)
    expect(f.calls).toEqual([])
    assertNoLeak({ result, artifacts: readdirSync(f.output).filter(name => name !== 'tree' && name !== 'commit.tar').map(name => writtenFile(join(f.output, name))) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('AI-criteria CLI dry run emits exactly six opus trials in one sel-1 job with keep-going and deadline', async () => {
    const f = await candidateFixture()
    const result = await withSelectionModels(() => selectionRun(f, [f.commit, '--output', f.output,
      '--claude-versions', matrix.AI_VERSION, '--ai-criteria', '20,12', '--dry-run'], 'shared-per-host'))
    expect(result.code).toBe(3)
    expect(result.stdout).toContain(`SCHED-LANES SELECTIVE DRY-RUN ${f.commit}`)
    expect(result.stdout).not.toContain('SCHED-LANES PASS')
    const p: Plan = JSON.parse(readFileSync(join(f.output, 'plan.json'), 'utf8'))
    const s: RunState = JSON.parse(readFileSync(join(f.output, 'jobs.json'), 'utf8'))
    expect(p.selection as ScriptSelection).toEqual({ claudeVersions: [matrix.AI_VERSION], aiCriteria: [12, 20] })
    expect(s.plan.selection).toEqual(p.selection)
    const jobs = selectJobs(p), commands: string[][] = JSON.parse(readFileSync(join(f.output, 'commands.json'), 'utf8'))
    expect(jobs.map(job => job.key)).toEqual(['sel-1'])
    expect(jobs[0]!.matrix!.invocations).toEqual(selectedAITrials())
    expect(commands).toHaveLength(1)
    expect(commands).toEqual(jobs.map(job => submitArgs(f.output, s, job, null)))
    expect(commands[0]!.slice(commands[0]!.indexOf('--') + 1)).toEqual(['claude', matrix.AI_VERSION, '0', '--keep-going',
      ...selectedAITrials().map(i => `${i.script}:${i.trial}:opus`)])
    const deadline = `SCHED_DEADLINE_S=${jobs[0]!.deadlineSeconds - 600}`
    expect(commands[0]!.filter(arg => arg.startsWith('SCHED_DEADLINE_S='))).toEqual([deadline])
    expect(commands[0]![commands[0]!.indexOf(deadline) - 1]).toBe('--env')
    assertNoLeak({ result, files: ['plan.json', 'jobs.json', 'commands.json'].map(name => writtenFile(join(f.output, name))) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('AI-criteria combined with heavy scripts emits nine trials per canonical version through separate archived calls', async () => {
    const f = await driverFixture(enableSelectedHeavy), versions = [...f.archived.matrix.MATRIX_VERSIONS]
    const selection: ScriptSelection = { claudeVersions: [...versions].reverse(), heavyScripts: [SELECTED_HEAVY[0]!], aiCriteria: [20, 12] }
    const calls: unknown[][] = [], planner = f.archived.matrix.selectedClaudePlan as (...args: unknown[]) => matrix.MatrixJob[]
    const archived = { ...f.archived, matrix: { ...f.archived.matrix, selectedClaudePlan(...args: Parameters<typeof matrix.selectedClaudePlan>) {
      calls.push(args); return planner(...args)
    } } }
    const p = makePlan(f.tree, archived, { ...f.p, selection }), jobs = selectJobs(p)
    expect(calls.map(args => args.slice(3))).toEqual([[false, undefined, [SELECTED_HEAVY[0]!]], [true, [12, 20]]])
    expect(jobs.map(job => [job.key, job.matrix!.version])).toEqual(versions.map((version, i) => [`sel-${i + 1}`, version]))
    const expected = [...[1, 2, 3].map(trial => ({ script: `real-agent/${SELECTED_HEAVY[0]}`, trial, model: 'default' as const })), ...selectedAITrials()]
    for (const job of jobs) {
      expect(job.matrix!.invocations).toEqual(expected)
      const counterpart = p.jobs.find(full => full.matrix?.version === job.matrix!.version)!
      const { matrix: _matrix, key: _key, ...caps } = counterpart
      expect(job).toMatchObject(caps)
    }
    const s = { ...state(p), treeHash: f.treeHash, kitHash: f.kitHash, contexts: prepareContexts(f.tree, f.root, p) }
    const { commands } = await selectedDryCommands(f.root, s)
    expect(commands).toHaveLength(2)
    expect(commands.map(args => args.slice(args.indexOf('--') + 1))).toEqual(versions.map(version =>
      ['claude', version, '0', '--keep-going', ...expected.map(i => `${i.script}:${i.trial}:${i.model}`)]))
    expect(await selectedSubmissions(f.root, s)).toEqual(commands)
    assertNoLeak({ p, calls, commands })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each(['absent', 'throws', 'missing', 'wrong model'] as const)('AI-criteria refuses an archived planner with %s AI support before live submission', async kind => {
    const f = await candidateFixture(tree => {
      // Keep every other real export and the full planner unchanged. Only
      // the archived AI selection entry is unsupported or dishonest.
      const path = join(tree, 'scripts/real-agent-matrix.ts'), source = readFileSync(path, 'utf8')
      expect(source.split('export function selectedClaudePlan(')).toHaveLength(2)
      const replacement = kind === 'absent' ? '' : `
export function selectedClaudePlan(...args: Parameters<typeof fixtureOriginalSelectedClaudePlan>): MatrixJob[] {
  ${kind === 'throws' ? "throw new Error('fixture unsupported AI form')" : `const jobs = fixtureOriginalSelectedClaudePlan(...args)
  ${kind === 'missing' ? 'jobs[0]!.invocations.pop()' : "jobs[0]!.invocations[0]!.model = 'default'"}
  return jobs`}
}
`
      writeFileSync(path, source.replace('export function selectedClaudePlan(', 'function fixtureOriginalSelectedClaudePlan(') + replacement)
    })
    const archived = await commitModules(archiveCommit(f.tree, f.commit, scratch()))
    const selection: ScriptSelection = { claudeVersions: [matrix.AI_VERSION], aiCriteria: [12, 20] }
    expect(() => makePlan(f.tree, archived, { ...f.p, commit: f.commit, selection })).toThrow('Commit lacks compatible AI-criteria selection')
    const result = await withSelectionModels(() => selectionRun(f, [f.commit, '--output', f.output,
      '--claude-versions', matrix.AI_VERSION, '--ai-criteria', '12,20'], 'shared-per-host'))
    expect(result.code).toBe(2)
    expect(result.stdout).toBe(`SCHED-LANES SELECTIVE FAIL ${f.commit} Commit lacks compatible AI-criteria selection\n`)
    expect(f.calls).toEqual([])
    expect(existsSync(join(f.output, 'commands.json'))).toBe(false)
    expect(JSON.parse(readFileSync(join(f.output, 'verdict.json'), 'utf8')).reasons).toEqual(['Commit lacks compatible AI-criteria selection'])
    expect(readFileSync(join(f.output, 'report.md'), 'utf8')).toContain('Commit lacks compatible AI-criteria selection')
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test.each(['added', 'dropped'] as const)('AI-criteria resume refuses %s criterion before any scheduler call', async kind => {
    const f = await driverFixture(), selection: ScriptSelection = { claudeVersions: [matrix.AI_VERSION], aiCriteria: [12, 20] }
    const p = makePlan(f.tree, f.archived, { ...f.p, selection })
    const s = { ...state(p), treeHash: f.treeHash, kitHash: f.kitHash, contexts: prepareContexts(f.tree, f.root, p) }
    saveJson(join(f.root, 'jobs.json'), s)
    const before = readFileSync(join(f.root, 'jobs.json')), calls: string[] = []
    const requested = { ...selection, aiCriteria: kind === 'added' ? [12, 20, 23] : [12] }
    expect(planApi.selectionMatches(p, requested)).toBe(false)
    const result = await capturedDriver(f.root, () => execute({ commit: f.commit, output: f.root, parts: p.parts,
      resume: true, dryRun: false, selection: requested }, false, {}, { scheduler: forbiddenScheduler(calls), burstIsolation: s.burstIsolation }))
    expect(result.code).toBe(2)
    expect(result.stdout).toBe(`SCHED-LANES SELECTIVE FAIL ${f.commit} Resume script selection differs\n`)
    expect(calls).toEqual([])
    expect(readFileSync(join(f.root, 'jobs.json'))).toEqual(before)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('AI-criteria verdict passes opus rows against aiModel and fails a wrong-model or missing opus row', async () => {
    const f = await driverFixture(), selection: ScriptSelection = { claudeVersions: [matrix.AI_VERSION], aiCriteria: [12, 20] }
    const p = makePlan(f.tree, f.archived, { ...f.p, selection }), job = selectJobs(p)[0]!, rows = evidence(p, f.root, [job])
    const results = rows[0]!.runLog!.split('\n').map(line => f.archived.matrix.parseResultLine(line)).filter((row): row is matrix.MatrixResult => !!row)
    expect(results).toHaveLength(6)
    expect(results.map(row => row.model)).toEqual(Array(6).fill(p.aiModel))
    expect(p.model).not.toBe(p.aiModel)
    expect(() => f.archived.matrix.assertJobComplete(job.matrix!, results, p.model, p.aiModel)).not.toThrow()
    const verdict = mergeVerdict(f.root, p, rows, f.archived, noCollab, identity(p))
    expect(verdict.outcome).toBe('PASS'); expect(verdict.heavy).toBe('PASS')
    expect(verdict.results[job.key]).toEqual(results)
    for (const kind of ['wrong model', 'missing']) {
      const changed = results.map(row => ({ ...row }))
      if (kind === 'missing') changed.pop()
      else changed[0]!.model = p.model
      expect(() => f.archived.matrix.assertJobComplete(job.matrix!, changed, p.model, p.aiModel)).toThrow()
      const badRows = [{ ...rows[0]!, runLog: changed.map(row => `real-agent-result: ${JSON.stringify(row)}\n`).join('') + 'SCHED-LANES-HEAVY PASS\n' }]
      const failed = mergeVerdict(f.root, p, badRows, f.archived, noCollab, identity(p))
      expect(failed.outcome).toBe('FAIL'); expect(failed.heavy).toBe('FAIL')
      expect(failed.jobs![job.key]).toBe('FAIL')
    }
    assertNoLeak({ p, verdict, rows })
  })
})

// b.feo gap 3b: a ten-gate archive built from a main ancestor. A HEAD-only
// bundle must contain every fixed input; a sibling branch's SHA is not stable.
const NINE_GATE_COMMIT = '864c2aacfbda8209a4cf456245c1688aa2472d46'
const TEN_GATE_FILES = [
  'test-32-fmk-real-order.sh', 'test-33-fmk-real-keys.sh', 'test-34-fmk-real-compact.sh',
  'test-35-fmk-real-restarts.sh', 'test-36-fmk-real-crash.sh', 'test-37-fmk-real-mcp.sh',
  'test-38-fmk-real-cron.sh', 'test-39-fmk-real-fidelity.sh', 'test-40-fmk-real-downgrade.sh',
  'test-71-fmk-real-memory.sh',
]
const GATE_DISK_REFUSAL = 'Heavy inventory disk closure drift: missing, unlisted or unsafe script'
// Historical Claude-growth fixtures acquire only the new Codex lane input and
// classifier; their original Claude inventories and assertions stay unchanged.
function addCodexBotFixture(tree: string) {
  writeFileSync(join(tree, 'tests/integration/test-78-fmk-real-codex-bot.sh'), '#!/bin/bash\nexit 0\n')
  const path = join(tree, 'scripts/real-agent-matrix.ts'), text = readFileSync(path, 'utf8')
  if (text.includes("!n.endsWith('-codex.sh')")) writeFileSync(path,
    "import { isCodexScript } from './codex-login.ts'\n" + text.replace("!n.endsWith('-codex.sh')", '!isCodexScript(n)').replace(/^#!.*\n/, ''))
}
// Stage the current scheduler's guards and diagnostic reader in the historical
// seed, retaining its original planner.
function stageSchedulerGuard(tree: string) {
  const shared = 'ci-live/lib/codex-auth.ts'
  for (const file of [shared, strictNames, diagnosticReader, 'ci-live/lib/credential-text.ts', ...diagnosticImports]) cpSync(join(repo, file), join(tree, file))
  const login = join(tree, 'scripts/codex-login.ts')
  if (!readFileSync(login, 'utf8').includes('readStrictNames')) writeFileSync(login, '\n' + nameExports, { flag: 'a' })
  const runner = join(tree, 'scripts/ci-run.ts')
  if (readFileSync(runner, 'utf8').includes('export function checkBuildInputs(')) return
  const guard = readFileSync(join(repo, 'scripts/ci-run.ts'), 'utf8').match(/^export function checkBuildInputs\([\s\S]*?^}/m)
  if (!guard) throw new Error('Missing build preflight in runner fixture')
  writeFileSync(runner, `\nimport { refuseLoginInBuildInputs } from '../${shared}'\n${guard[0]}\n`, { flag: 'a' })
}
function tenGateFixture() {
  // Keep the committed source until file teardown; each case edits its own
  // fresh archive, so no mutated matrix/module state is shared between tests.
  const root = committedFixtureSeed('ten-gate', NINE_GATE_COMMIT, tree => {
    addCodexBotFixture(tree)
    editMatrix(tree, "'downgrade'] as const", "'downgrade', 'memory'] as const")
    editMatrix(tree, 'Expected exactly nine Claude real gate scripts', 'Expected exactly ten Claude real gate scripts')
    cpSync(join(tree, 'tests/integration', TEN_GATE_FILES[0]!), join(tree, 'tests/integration', TEN_GATE_FILES[9]!))
    cpSync(join(repo, 'scripts/sched-lanes'), join(tree, 'scripts/sched-lanes'), { recursive: true })
    stageSchedulerGuard(tree)
  })
  const tree = join(root, 'tree'), commit = fixtureGit(tree, join(root, 'git-home'), 'rev-parse', 'HEAD')
  return { root, tree, commit }
}
async function gateArchive(inputCommit?: string, edit?: (tree: string) => void) {
  const source = inputCommit ? { tree: repo, commit: inputCommit } : tenGateFixture()
  const { commit } = source, output = scratch(), tree = archiveFixtureCopy(source.tree, commit, output)
  if (inputCommit) addCodexBotFixture(tree)
  edit?.(tree)
  const archived = await commitModules(tree)
  const inputs = { commit, latest: '2.1.999', parts: [...PARTS], model: 'fixture/model', aiModel: 'fixture/ai', baseUrl: 'https://example.invalid' }
  return { output, tree, archived, inputs, commit }
}
function expectGateRefusal(action: () => unknown, message: string) {
  let caught: unknown
  try { action() } catch (error) { caught = error }
  assertNoLeak(caught)
  expect(caught).toBeInstanceOf(Error)
  expect((caught as Error).message).toBe(message)
}
function brokenGatePrefix(kind: 'dropped' | 'reordered') {
  return gateArchive(kind === 'dropped' ? undefined : NINE_GATE_COMMIT, tree => {
    if (kind === 'dropped') editMatrix(tree, "'order', 'keys', 'compact',", "'order', 'keys',")
    else editMatrix(tree, "'order', 'keys', 'compact'", "'keys', 'order', 'compact'")
  })
}
function addNamedGateFixture(tree: string, slug: string, file: string) {
  cpSync(join(tree, 'tests/integration', TEN_GATE_FILES[9]!), join(tree, 'tests/integration', file))
  editMatrix(tree, "'downgrade', 'memory'] as const", "'downgrade', 'memory', '" + slug + "'] as const")
  // The archived suffix-based discovery cannot distinguish these declared
  // extras. This synthetic archive supplies an explicit filename contract;
  // the kit must still resolve names independently before calling discovery.
  const path = join(tree, 'scripts/real-agent-matrix.ts'), text = readFileSync(path, 'utf8')
  const start = text.indexOf('export function discoverGateScripts('), end = text.indexOf('export function matrixPlan(')
  expect(start).toBeGreaterThanOrEqual(0); expect(end).toBeGreaterThan(start)
  const discovery = 'export function discoverGateScripts(names: readonly string[]): string[] {\n'
    + '  const files: string[] = ' + JSON.stringify([...TEN_GATE_FILES, file]) + '\n'
    + "  if (files.some(file => !names.includes(file))) throw new Error('Fixture gate filename missing')\n"
    + "  return files.map(file => 'integration/' + file)\n}\n"
  writeFileSync(path, text.slice(0, start) + discovery + text.slice(end))
}
function tenGateHeavy(m: typeof matrix, latest: string): matrix.MatrixJob[] {
  const common = [...TEN_GATE_FILES.map(file => 'integration/' + file),
    'real-agent/test-101-fmk-real-busy.sh', 'real-agent/test-102-fmk-real-replies.sh', 'real-agent/test-104-fmk-real-idle-compact.sh']
    .map(script => ({ script, trial: 1, model: 'default' as const }))
  // Read input versions, but compose filenames/trials/models independently of
  // the archived planner and the kit's inventory/count implementations.
  return [...m.MATRIX_VERSIONS, latest].map((version, index) => ({ version, runtimeLatest: index === m.MATRIX_VERSIONS.length,
    invocations: [...common, ...(index < m.MATRIX_VERSIONS.length && version === m.AI_VERSION ? [
      { script: 'real-agent/test-103-fmk-real-latency100.sh', trial: 1, model: 'default' as const },
      ...[11, 12, 15, 20, 23, 91, 106].flatMap(ac => [1, 2, 3].map(trial => ({
        script: 'real-agent/test-' + (100 + ac) + '-fmk-real-ai-ac' + ac + '.sh', trial, model: 'opus' as const,
      }))),
    ] : [])] }))
}

describe('extra real gate inventory regression', () => {
  beforeAll(() => { tenGateFixture() }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  test('Codex Bot registration preserves heavy counts and uses the missing-duration fallback only on its native lane', async () => {
    const f = await gateArchive(), p = makePlan(f.tree, f.archived, f.inputs)
    const gate = p.jobs.find(job => job.key === 'test-78')!
    expect(gate.executor).toBe('collab1'); expect(gate.part).toBe('codex')
    expect(gate.scripts).toEqual(['test-1-install-startup.sh', 'test-78-fmk-real-codex-bot.sh'])
    const table = f.archived.ci.parseDurationTable({ kind: 'text', text: readFileSync(join(f.tree, 'tests/ci-durations.tsv'), 'utf8') }, gate.scripts)
    expect(table.entries.has('test-78')).toBe(false)
    expect(gate.expectedSeconds).toBe(table.entries.get('test-1')! + f.archived.ci.DEFAULT_ESTIMATE_SECONDS)
    expect(gate.memory).toBe(f.archived.ci.SHARD_MEMORY_CAP_BYTES + f.archived.codex.CODEX_EXTRA_MEMORY_BYTES)
    expect(p.jobs.filter(job => job.executor === 'scheduler').every(job => !job.scripts.includes(gate.scripts[1]!))).toBe(true)
    expect(p.jobs.find(job => job.codex)!.codex!.invocations).toHaveLength(15)
    for (const mutate of [
      (saved: Plan) => { saved.jobs = saved.jobs.filter(job => job.key !== 'test-78') },
      (saved: Plan) => { saved.jobs.find(job => job.key === 'test-78')!.executor = 'scheduler' },
      (saved: Plan) => { saved.jobs.find(job => job.key === 'test-78')!.scripts[1] = 'test-78-fmk-real-other.sh' },
      (saved: Plan) => { saved.jobs.find(job => job.key === 'test-78')!.scripts[0] = 'test-2-dryrun-spawn-skip.sh' },
      (saved: Plan) => { saved.jobs.find(job => job.key === 'test-41')!.scripts.push(gate.scripts[1]!) },
    ]) {
      const saved = JSON.parse(JSON.stringify(p)) as Plan
      mutate(saved); expect(() => assertCoverage(saved, f.archived)).toThrow()
    }
    assertNoLeak(p)
  })
  // One timing batch; test-41, test-78 and Codex AI give three collab1 jobs,
  // plus three Claude containers = seven jobs (four scheduler).
  // Ten gates + three common heavy scripts = 13; AI adds latency + 7*3 = 35.
  // Five Codex criteria * three trials = 15: 13+35+13+15 = 76.
  // An eleventh gate adds one per Claude container: 14+36+14+15 = 79.
  test.each(['2.1.999', '2.1.296'])('fixture archive plans ten exact gates and derived counts with latest %s', async latest => {
    const f = await gateArchive(), p = makePlan(f.tree, f.archived, { ...f.inputs, latest })
    expect(p.jobs).toHaveLength(7)
    expect(p.jobs.filter(job => job.part === 'bursts')).toHaveLength(1)
    expect(p.jobs.filter(job => job.executor === 'collab1')).toHaveLength(3)
    expect(p.jobs.filter(job => job.matrix).map(job => job.matrix)).toEqual(tenGateHeavy(f.archived.matrix, latest))
    for (const job of p.jobs.filter(job => job.matrix)) {
      expect(job.matrix!.invocations.filter(row => row.script.startsWith('integration/')))
        .toEqual(TEN_GATE_FILES.map(file => ({ script: 'integration/' + file, trial: 1, model: 'default' })))
      expect(job.matrix!.invocations.some(row => row.script === 'integration/test-41-fmk-real-memory.sh')).toBe(false)
    }
    const common = f.archived.matrix.GATE_SLUGS.length + f.archived.matrix.HEAVY_SCRIPTS.filter(file => file !== 'test-103-fmk-real-latency100.sh').length
    expect(p.jobs.filter(job => job.matrix).map(job => job.matrix!.invocations.length))
      .toEqual([common, common + 1 + f.archived.matrix.AI_CRITERIA.length * 3, common])
    expect(planApi.inventoryCounts(p)).toEqual({ claudeByContainer: [13, 35, 13], claude: 61, codex: 15, total: 76 })
    expect(p.otherLanes.lane2a).toContain('test-71-fmk-real-memory.sh')
    expect(() => assertCoverage(p, f.archived)).not.toThrow()
    assertNoLeak(p)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test('ten-gate full dry run exits zero and writes all ten gates in each Claude command', async () => {
    const f = tenGateFixture(), output = join(scratch(), 'run'), calls: string[] = []
    const driver: typeof import('../scripts/sched-lanes/sched-lanes.ts') = await import(join(f.tree, 'scripts/sched-lanes/sched-lanes.ts'))
    const result = await withSelectionModels(() => withRefusalLatest(() => capturedDriver(output,
      () => driver.runSchedLanes([f.commit, '--output', output, '--dry-run'], { scheduler: forbiddenScheduler(calls) }))))
    expect(calls).toEqual([])
    expect(result).toEqual({ code: 0, stdout: 'SCHED-LANES DRY-RUN ' + f.commit + ': contexts and plan ready; no jobs submitted\n', stderr: '' })
    const saved = JSON.parse(readFileSync(join(output, 'plan.json'), 'utf8')) as Plan & { inventoryCounts: ReturnType<typeof planApi.inventoryCounts> }
    expect(saved.inventoryCounts).toEqual({ claudeByContainer: [13, 35, 13], claude: 61, codex: 15, total: 76 })
    expect(saved.jobs).toHaveLength(7); expect(Object.hasOwn(saved, 'selection')).toBe(false)
    const commands = JSON.parse(readFileSync(join(output, 'commands.json'), 'utf8')) as string[][]
    const recorded = JSON.parse(readFileSync(join(output, 'jobs.json'), 'utf8')) as RunState
    const jobs = saved.jobs.filter(job => job.executor === 'scheduler')
    expect(commands).toHaveLength(4)
    expect(commands).toEqual(jobs.map(job => submitArgs(output, recorded, job, job.part === 'bursts' ? recorded.hosts[0]! : null)))
    const archived = await commitModules(join(output, 'tree')), expected = tenGateHeavy(archived.matrix, saved.latest)
    for (const [index, job] of jobs.entries()) {
      const args = commands[index]!
      expect(args).not.toContain('--keep-going')
      expect(args.includes('--host')).toBe(job.part === 'bursts'); expect(args).not.toContain('--host-mutex')
      expect(args.includes('--exclusive')).toBe(job.part === 'bursts')
      if (!job.matrix) continue
      const oracle = expected.find(row => row.version === job.matrix!.version && row.runtimeLatest === job.matrix!.runtimeLatest)!
      expect(args.slice(args.indexOf('--') + 1)).toEqual(['claude', oracle.version, oracle.runtimeLatest ? '1' : '0',
        ...oracle.invocations.map(row => row.script + ':' + row.trial + ':' + row.model)])
      expect(args.some(arg => arg.startsWith('SCHED_DEADLINE_S='))).toBe(false)
    }
    assertNoLeak({ result, state: recorded, commands, plan: saved })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test('saved ten-gate coverage uses the partition independently of the returned matrix rows', async () => {
    const f = await gateArchive(), p = makePlan(f.tree, f.archived, f.inputs)
    expect(() => assertCoverage(JSON.parse(JSON.stringify(p)), f.archived)).not.toThrow()
    for (const kind of ['missing', 'same-size substitution', 'order', 'trial', 'model']) {
      const changed = structuredClone(p), rows = changed.jobs.find(job => job.matrix)!.matrix!.invocations
      if (kind === 'missing') rows.splice(9, 1)
      if (kind === 'same-size substitution') rows[9]!.script = 'integration/test-72-fmk-real-memory.sh'
      if (kind === 'order') [rows[8], rows[9]] = [rows[9]!, rows[8]!]
      if (kind === 'trial') rows[9]!.trial = 2
      if (kind === 'model') rows[9]!.model = 'opus'
      expectGateRefusal(() => assertCoverage(changed, f.archived), 'Heavy per-container invocation inventory drift')
    }
    for (const kind of ['missing', 'duplicate']) {
      const changed = structuredClone(p)
      if (kind === 'missing') changed.otherLanes.lane2a = changed.otherLanes.lane2a.filter(file => file !== TEN_GATE_FILES[9])
      else changed.otherLanes.lane2a.push('test-72-fmk-real-memory.sh')
      expectGateRefusal(() => assertCoverage(changed, f.archived), GATE_DISK_REFUSAL)
    }
    assertNoLeak(p)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  for (const kind of ['missing', 'duplicate'] as const) {
    test(kind + ' extra gate filename refuses before archived discovery with the exact disk literal', async () => {
      const f = await gateArchive(undefined, tree => {
        const path = join(tree, 'tests/integration', TEN_GATE_FILES[9]!)
        if (kind === 'missing') rmSync(path)
        else cpSync(path, join(tree, 'tests/integration/test-72-fmk-real-memory.sh'))
      })
      const discover = spyOn(f.archived.matrix, 'discoverGateScripts')
      try {
        expectGateRefusal(() => makePlan(f.tree, f.archived, f.inputs), GATE_DISK_REFUSAL)
        expect(discover).not.toHaveBeenCalled()
      } finally { discover.mockRestore() }
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)

    test.each([false, true])(kind + ' extra gate filename prints all three surfaces and submits nothing (selective=%s)', async selective => {
      const f = await gateArchive(undefined, tree => {
        const path = join(tree, 'tests/integration', TEN_GATE_FILES[9]!)
        if (kind === 'missing') rmSync(path)
        else cpSync(path, join(tree, 'tests/integration/test-72-fmk-real-memory.sh'))
      })
      // Resume reaches the same makePlan preflight without creating any Git
      // refs/index/objects. This seed supplies identity, never the gate oracle.
      const seed = selective ? selectedPlan({ scripts: ['44'] }) : plan()
      seed.commit = f.commit
      saveJson(join(f.output, 'jobs.json'), { ...newState(seed, treeDigest(f.tree), prepareContexts(f.tree, f.output, seed)), kitHash: treeDigest(join(repo, 'scripts/sched-lanes')) })
      const before = readFileSync(join(f.output, 'jobs.json')), calls: string[] = []
      const result = await capturedDriver(f.output, () => runSchedLanes([f.commit, '--output', f.output, '--resume',
        ...(selective ? ['--scripts', '44'] : [])], { scheduler: forbiddenScheduler(calls) }))
      expect(result.stderr).toBe(''); expect(calls).toEqual([])
      expect(readFileSync(join(f.output, 'jobs.json'))).toEqual(before)
      expectRefusalArtifacts(f.output, result, f.commit, GATE_DISK_REFUSAL, selective)
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  }

  test.each(['dropped', 'reordered'] as const)('%s reviewed prefix refuses with constants drift', async kind => {
    // Keep nine total slugs so the old length-only guard cannot satisfy this
    // test. The dropped case retains memory while removing a reviewed member.
    const f = await brokenGatePrefix(kind)
    expect(f.archived.matrix.GATE_SLUGS).toHaveLength(9)
    expectGateRefusal(() => makePlan(f.tree, f.archived, f.inputs), 'Heavy inventory constants drift')
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  for (const kind of ['dropped', 'reordered'] as const) {
    test.each([false, true])(kind + ' reviewed prefix prints all three surfaces and submits nothing (selective=%s)', async selective => {
      const f = await brokenGatePrefix(kind), seed = selective ? selectedPlan({ scripts: ['44'] }) : plan()
      expect(f.archived.matrix.GATE_SLUGS).toHaveLength(9)
      seed.commit = f.commit
      saveJson(join(f.output, 'jobs.json'), { ...newState(seed, treeDigest(f.tree), prepareContexts(f.tree, f.output, seed)), kitHash: treeDigest(join(repo, 'scripts/sched-lanes')) })
      const before = readFileSync(join(f.output, 'jobs.json')), calls: string[] = []
      const result = await capturedDriver(f.output, () => runSchedLanes([f.commit, '--output', f.output, '--resume',
        ...(selective ? ['--scripts', '44'] : [])], { scheduler: forbiddenScheduler(calls) }))
      expect(result.stderr).toBe(''); expect(calls).toEqual([])
      expect(readFileSync(join(f.output, 'jobs.json'))).toEqual(before)
      expectRefusalArtifacts(f.output, result, f.commit, 'Heavy inventory constants drift', selective)
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)
  }

  test('a repeated fmk-real marker cannot substitute for the missing memory gate', async () => {
    const f = await gateArchive(undefined, tree => {
      const original = join(tree, 'tests/integration', TEN_GATE_FILES[9]!)
      cpSync(original, join(tree, 'tests/integration/test-71-fmk-real-shadow-fmk-real-memory.sh'))
      rmSync(original)
    })
    const discover = spyOn(f.archived.matrix, 'discoverGateScripts')
    try {
      expectGateRefusal(() => makePlan(f.tree, f.archived, f.inputs), GATE_DISK_REFUSAL)
      expect(discover).not.toHaveBeenCalled()
    } finally { discover.mockRestore() }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test('saved coverage rejects a repeated-marker substitute even when partition and matrices agree', async () => {
    const f = await gateArchive(), p = makePlan(f.tree, f.archived, f.inputs)
    const substitute = 'test-71-fmk-real-shadow-fmk-real-memory.sh'
    p.otherLanes.lane2a = p.otherLanes.lane2a.map(file => file === TEN_GATE_FILES[9] ? substitute : file)
    for (const job of p.jobs.filter(job => job.matrix)) {
      job.matrix!.invocations[9]!.script = 'integration/' + substitute
    }
    expectGateRefusal(() => assertCoverage(p, f.archived), GATE_DISK_REFUSAL)
    assertNoLeak(p)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each(['shadow-fmk-real-memory', 'real-memory'])('the safe extra slug %s coexists with memory as a distinct gate', async slug => {
    const file = 'test-72-fmk-real-' + slug + '.sh'
    const f = await gateArchive(undefined, tree => addNamedGateFixture(tree, slug, file))
    expect(f.archived.matrix.GATE_SLUGS).toHaveLength(11)
    const p = makePlan(f.tree, f.archived, f.inputs)
    for (const job of p.jobs.filter(job => job.matrix)) {
      expect(job.matrix!.invocations.filter(row => row.script.startsWith('integration/')))
        .toEqual([...TEN_GATE_FILES, file].map(name => ({ script: 'integration/' + name, trial: 1, model: 'default' })))
    }
    expect(planApi.inventoryCounts(p)).toEqual({ claudeByContainer: [14, 36, 14], claude: 64, codex: 15, total: 79 })
    expect(() => assertCoverage(JSON.parse(JSON.stringify(p)), f.archived)).not.toThrow()
    assertNoLeak(p)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each([false, true])('a .sh.bak file is ignored by gate lookup (real memory file missing=%s)', async missing => {
    const f = await gateArchive(undefined, tree => {
      const original = join(tree, 'tests/integration', TEN_GATE_FILES[9]!)
      cpSync(original, original + '.bak')
      if (missing) rmSync(original)
    })
    if (missing) expectGateRefusal(() => makePlan(f.tree, f.archived, f.inputs), GATE_DISK_REFUSAL)
    else {
      const p = makePlan(f.tree, f.archived, f.inputs)
      expect(p.jobs.filter(job => job.matrix).map(job => job.matrix)).toEqual(tenGateHeavy(f.archived.matrix, f.inputs.latest))
      expect(planApi.inventoryCounts(p)).toEqual({ claudeByContainer: [13, 35, 13], claude: 61, codex: 15, total: 76 })
      assertNoLeak(p)
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test('historical ten-gate runners cannot start a transfer or establish current proof', async () => {
    const f = tenGateFixture(), root = scratch(), calls: string[][] = []
    const transfer = { async call(argv: string[]) { calls.push(argv); return { code: 1, text: '' } } }
    const result = await capturedDriver(root, () => runCollabPart([f.commit, '--output', root], transfer, f.tree))
    expect(result.code).toBe(1)
    expect(result.stdout).toContain(`collab1 requires verified Codex ${codex.CODEX_VERSION}`)
    expect(calls).toEqual([])
    const archived = await commitModules(f.tree)
    const p = makePlan(f.tree, archived, { ...plan(), commit: f.commit })
    expect(archived.codex.CODEX_VERSION).not.toBe(codex.CODEX_VERSION)
    const verdict = mergeVerdict(root, p, evidence(p, root), archived, goodCollab, identity(p))
    expect(verdict.parts.codex).toBe('FAIL')
    assertNoLeak({ result, calls, verdict, refusal: writtenFile(join(root, 'collab1-failure.json')) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test('collab1-part plans the current ten-gate fixture archive through a fake transport', async () => {
    const f = { tree: runnerRepo, commit: fixtureHead }, root = scratch(), output = join(root, 'run'), calls: string[][] = []
    const archived = await commitModules(f.tree)
    expect(archived.matrix.GATE_SLUGS).toHaveLength(TEN_GATE_FILES.length)
    const source = collabFixture(join(root, 'source'), plan(), archived.ci.CODEX_RELEASE)
    source.m.commit = f.commit; source.write()
    const transfer = { async call(argv: string[]) {
      calls.push(argv)
      if (calls.length === 4) return { code: 0, text: JSON.stringify(source.m) }
      if (calls.length === 5) cpSync(source.files, argv.at(-1)!, { recursive: true })
      return { code: 0, text: '' }
    } }
    const result = await capturedDriver(output, () => runCollabPart([f.commit, '--output', output], transfer, f.tree))
    expect(result).toEqual({ code: 0, stdout: 'SCHED-LANES-COLLAB1 PASS ' + f.commit + ' Codex evidence validated\n', stderr: '' })
    expect(calls).toHaveLength(5)
    expect(calls.map(args => args[0])).toEqual(['ssh', 'scp', 'ssh', 'ssh', 'scp'])
    const record = JSON.parse(readFileSync(join(output, 'collab1-state.json'), 'utf8'))
    expect(calls[4]).toEqual(['scp', '-r', '-p', `${CODEX_HOST}:${record.remote}/evidence`, join(output, 'collab1/evidence')])
    expect(existsSync(join(output, 'collab1-failure.json'))).toBe(false)
    expect(JSON.parse(readFileSync(join(output, 'collab1-state.json'), 'utf8')).phase).toBe('collected')
    expect(existsSync(join(output, 'jobs.json'))).toBe(false)
    assertNoLeak({ result, calls, record: writtenFile(join(output, 'collab1-state.json')), evidence: writtenFile(join(output, 'collab1')) })
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
})

// b.feo gap 3a. The input commit is fixed independently of the kit under test.
// Every ref/index/object write is inside this disposable repository.
async function refusalFixture(edit?: (tree: string) => void, currentRunner = false) {
  const seed = committedFixtureSeed('refusal', currentRunner ? fixtureHead : NINE_GATE_COMMIT, tree => {
    if (!currentRunner) addCodexBotFixture(tree)
    cpSync(join(repo, 'scripts/sched-lanes'), join(tree, 'scripts/sched-lanes'), { recursive: true })
    stageSchedulerGuard(tree)
  }, currentRunner ? runnerRepo : repo)
  const root = scratch(); copyFixtureSeed(seed, root)
  const home = join(root, 'git-home'), tree = join(root, 'tree')
  edit?.(tree)
  const commit = commitFixtureVariant(tree, home, 'refusal'), output = join(root, 'run')
  const driver: typeof import('../scripts/sched-lanes/sched-lanes.ts') = await import(join(tree, 'scripts/sched-lanes/sched-lanes.ts'))
  const calls: string[] = [], scheduler = forbiddenScheduler(calls)
  return { root, tree, output, driver, commit, calls, scheduler }
}
function expectRefusalArtifacts(output: string, result: Awaited<ReturnType<typeof capturedDriver>>, commit: string, reason: string, selective: boolean, candidate = false) {
  expect(result.code).toBe(2)
  expect(result.stdout).toBe(`SCHED-LANES ${selective ? 'SELECTIVE ' : ''}FAIL ${commit}${candidate ? ' (AD candidate identity pending build)' : ''} ${reason}\n`)
  const verdict = JSON.parse(readFileSync(join(output, 'verdict.json'), 'utf8'))
  expect(verdict.outcome).toBe('FAIL'); expect(verdict.reasons).toEqual([reason])
  expect(verdict.selective === true).toBe(selective)
  expect(readFileSync(join(output, 'report.md'), 'utf8')).toContain(result.stdout.trim())
  expect(existsSync(join(output, 'commands.json'))).toBe(false)
  assertNoLeak({ result, verdict: writtenFile(join(output, 'verdict.json')), report: writtenFile(join(output, 'report.md')) })
}
async function withRefusalLatest<T>(action: () => Promise<T>, response = new Response('2.1.999\n')): Promise<T> {
  const fetch = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
    expect(String(url)).toMatch(/^https:\/\/storage\.googleapis\.com\/claude-code-dist-[a-z0-9-]+\/claude-code-releases\/latest$/)
    return response
  }) as typeof globalThis.fetch)
  try { return await action() } finally { fetch.mockRestore() }
}

// The suite pins CODEX_HOME to a scratch directory before any guard runs.
async function withAmbientKit<T>(kind: 'overlapping' | 'dangling' | 'unset', action: () => Promise<T>) {
  const previous = process.env.CSCB_AD_KIT_DIR
  try {
    if (kind === 'unset') delete process.env.CSCB_AD_KIT_DIR
    else if (kind === 'overlapping') process.env.CSCB_AD_KIT_DIR = process.env.CODEX_HOME!
    else {
      const root = scratch()
      process.env.CSCB_AD_KIT_DIR = join(root, 'stale-kit')
      symlinkSync(join(root, 'missing'), process.env.CSCB_AD_KIT_DIR)
    }
    return await action()
  } finally {
    if (previous === undefined) delete process.env.CSCB_AD_KIT_DIR
    else process.env.CSCB_AD_KIT_DIR = previous
  }
}

describe('kit refusal literal reporting', () => {
  // Independent reviewed inventory from cw-design3.md, never read from the kit list.
  test.each([
    "COMMIT must be a full 40-hex SHA",
    "Invalid or duplicate --parts",
    "Missing positive duration estimate",
    "Invalid committed shard limit",
    "Timeout exceeds scheduler limit",
    "Commit lacks heavy keep-going support",
    "Invalid or duplicate AI criteria selection",
    "AI criteria require Claude versions",
    "Unknown AI criterion selection",
    "Commit lacks compatible AI-criteria selection",
    "Heavy inventory constants drift",
    "Heavy reviewed inventory floor missing",
    "Heavy inventory disk closure drift: missing, unlisted or unsafe script",
    "Heavy coverage drift: expected three Claude containers and one Codex container",
    "Heavy per-container invocation inventory drift",
    "Heavy native-version/container drift",
    "Duplicate heavy invocation",
    "Invalid or duplicate script selection",
    "Invalid script selection",
    "Heavy scripts and Claude versions must be selected together",
    "Unknown or duplicate burst selection",
    "Unknown heavy script or Claude version selection",
    "Empty script selection",
    "Selected job inventory drift",
    "Unexpected selected-heavy job records",
    "Duplicate selected job key",
    "Commit lacks compatible heavy-script selection",
    "Lane 2b coverage drift: expected exactly 20 scripts (31,41,44,45,48,51–64,78)",
    "Lane 2b executor partition drift",
    "Lane overlap",
    "Lane job must run test-1 then one or more scripts",
    "Duplicate or missing planned job",
    "Heavy executor partition drift",
    "No test-1",
    "Burst/Codex overlap",
    "Lane prerequisites changed",
    "Duplicate option",
    "--ad-candidate-dist needs an absolute directory path",
    "Invalid option",
    "--output required",
    "collab1 directory must be absolute",
    "collab1 directory must differ from the scheduler directory",
    "collab1 directory missing",
    "merge requires DIR",
    "invalid merge option",
    "Runtime-latest endpoint drift",
    "Runtime-latest lookup failed",
    "Runtime-latest is not an exact version",
    "CI_ANTHROPIC_MODEL (and optional CI_ANTHROPIC_AI_MODEL) required",
    "CI_ANTHROPIC_BASE_URL required",
    "Invalid CI_ANTHROPIC_BASE_URL",
    "Merge requires an existing run",
    "Collab1 overrides require explicit merge",
    "Output is not empty; use --resume with identical options",
    "Cannot open run lock",
    "Another driver holds this run",
    "Resume options differ",
    "Burst isolation changed since this run; review before resume",
    "Kit changed since this run; review before resume",
    "Invalid recorded kit hash",
    "Recorded tree/context changed",
    "Resume AD candidate options differ",
    "AD candidate dist changed since this run",
    "Recorded plan differs from the commit",
    "AD candidate input missing, unreadable or not a regular file",
    "Invalid AD candidate manifest",
    "AD candidate dist needs an absolute directory path",
    "AD candidate optional input unreadable",
    "Recorded AD candidate manifest missing",
    "Recorded AD candidate inputs changed",
    "AD candidate dist changed during preparation",
    "AD candidate helper changed during preparation",
    "AD candidate runtime client recipe drift",
    "Invalid AD candidate build key",
    "COMMIT does not identify the requested commit",
    "AD_PREV_VERSION needs a reviewed binary digest pin",
    "Generated Dockerfile still needs host build inputs",
    "Context/archive contains a symlink",
    "Context/archive contains a non-regular file",
    "npm pack produced no single package",
    "Invalid burst isolation mode",
    "Codex jobs belong on collab1, never the scheduler",
    "Unsupported non-GiB committed memory cap",
    "Unpinned burst cannot request a host",
    "Burst has no assigned host",
    "Missing persisted burst canary",
    "invalid arguments",
    "collab1 archived tree changed",
    "collab1 resume identity differs",
    "collab1 already started; use --resume, never rerun",
    "collab1 returned another commit",
    "collab1 proof requires two commits",
    "Invalid collab1 run identity",
    "collab1 SSH/archive failed; check operator host-key, bastion and reachability (no retry)",
    "collab1 SCP kit failed (no retry)",
    "collab1 launch unconfirmed; resume only, never relaunch",
    "collab1 never launched; use a new empty sibling output directory, then merge --collab1-dir",
    "collab1-upload exists without collab1-state.json; use a new empty sibling output directory",
    "collab1 has no recorded run to resume; use a new empty sibling output directory",
    "collab1 runner never started; check launch.log in its run directory on collab1 if present, then use a new empty sibling output directory",
    "collab1 unreachable or unfinished; verify operator SSH host key/bastion, then resume",
    "collab1 manifest missing or malformed",
    "collab1 manifest identity differs",
    "collab1 export hash missing",
    "Existing collab1 evidence differs; never overlay it",
    "collab1 SCP evidence failed",
    "Incomplete collab1 evidence transfer",
    "Unsafe collab1 evidence entry",
    "collab1 proof scheduler commit differs",
    "collab1 identity/model differs",
    "collab1 times invalid",
    "collab1 evidence missing or changed",
    "collab1 lane results malformed",
    "collab1 test-1/test-41/test-78 incomplete",
    `collab1 requires verified Codex ${codex.CODEX_VERSION}`,
    "collab1 gate native identity differs",
    "collab1 test-78 first-delivery evidence invalid",
    "collab1 heavy native identity differs",
    "Invalid Codex installer",
    "Codex installer differs from archive",
    "collab1 lane verdict failed",
    "collab1 heavy metadata differs",
    "collab1 heavy log/results differ",
    "collab1 heavy verdict missing or failed",
    ...COLLAB_PROOF_PATHS.map(path => `collab1 proof tests differ: ${path}`),
  ])('maps only the exact reviewed literal: %s', reason => {
    expect(planApi.planningRefusalReason(new Error(reason))).toBe(reason)
    for (const message of [reason + ': external payload', 'external prefix: ' + reason, reason + '\n']) {
      expect(planApi.planningRefusalReason(new Error(message))).toBeUndefined()
    }
    expect(planApi.planningRefusalReason(reason)).toBeUndefined()
    expect(planApi.planningRefusalReason({ message: reason })).toBeUndefined()
  })

  test('rejects the obsolete unconditional launch.log refusal', () => {
    expect(planApi.planningRefusalReason(new Error('collab1 runner never started; read launch.log in its run directory on collab1'))).toBeUndefined()
  })

  test.each([
    ['burst selection', ['--scripts', '999'], 'Unknown or duplicate burst selection'],
    ['heavy selection', ['--claude-versions', '2.1.296', '--heavy-scripts', 'missing.sh'], 'Unknown heavy script or Claude version selection'],
    ['AI-criteria selection', ['--claude-versions', '2.1.296', '--ai-criteria', '999'], 'Unknown AI criterion selection'],
  ] as const)('%s prints its exact reason on all three surfaces before submission', async (_label, flags, reason) => {
    const f = await refusalFixture()
    const result = await withRefusalLatest(() => capturedDriver(f.output, () => f.driver.runSchedLanes([f.commit, '--output', f.output, ...flags], { scheduler: f.scheduler })))
    expectRefusalArtifacts(f.output, result, f.commit, reason, true)
    expect(f.calls).toEqual([])
    expect(Object.hasOwn(JSON.parse(readFileSync(join(f.output, 'verdict.json'), 'utf8')), 'selection')).toBe(false)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test('keep-going prints its exact reason on all three surfaces before submission', async () => {
    const f = await refusalFixture(tree => {
      enableSelectedHeavy(tree)
      const runner = join(tree, 'docker/real-agent-job.sh')
      writeFileSync(runner, readFileSync(runner, 'utf8').replace('if [[ "${1:-}" == --keep-going ]]; then keep_going=1; shift; fi', ''))
    })
    const result = await withRefusalLatest(() => capturedDriver(f.output, () => f.driver.runSchedLanes([f.commit, '--output', f.output,
      '--claude-versions', '2.1.296', '--heavy-scripts', SELECTED_HEAVY[0]!], { scheduler: f.scheduler })))
    expectRefusalArtifacts(f.output, result, f.commit, 'Commit lacks heavy keep-going support', true)
    expect(f.calls).toEqual([])
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  for (const selective of [false, true]) {
    test.each([
      ['model', { CI_ANTHROPIC_MODEL: undefined, CI_ANTHROPIC_AI_MODEL: undefined }, 'CI_ANTHROPIC_MODEL (and optional CI_ANTHROPIC_AI_MODEL) required'],
      ['base URL missing', { CI_ANTHROPIC_BASE_URL: undefined }, 'CI_ANTHROPIC_BASE_URL required'],
      ['base URL invalid', { CI_ANTHROPIC_BASE_URL: 'http://example.invalid' }, 'Invalid CI_ANTHROPIC_BASE_URL'],
    ] as const)('model inputs: %s prints all surfaces (selective=' + selective + ')', async (_label, overrides, reason) => {
      const f = await refusalFixture()
      const flags = selective ? ['--claude-versions', '2.1.296', '--ai-criteria', '12'] : []
      const result = await withSelectionModels(() => withRefusalLatest(() => capturedDriver(f.output,
        () => f.driver.runSchedLanes([f.commit, '--output', f.output, ...flags], { scheduler: f.scheduler }))), overrides)
      expectRefusalArtifacts(f.output, result, f.commit, reason, selective)
      expect(f.calls).toEqual([])
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)

    test.each([
      ['endpoint', 'Runtime-latest endpoint drift'], ['lookup', 'Runtime-latest lookup failed'], ['version', 'Runtime-latest is not an exact version'],
    ] as const)('runtime-latest: %s prints all surfaces (selective=' + selective + ')', async (kind, reason) => {
      const f = await refusalFixture(kind === 'endpoint' ? tree => {
        const path = join(tree, 'scripts/real-agent-matrix.ts')
        writeFileSync(path, readFileSync(path, 'utf8').replace('storage.googleapis.com/claude-code-dist-', 'example.invalid/claude-code-dist-'))
      } : undefined)
      const response = kind === 'lookup' ? new Response('untrusted response', { status: 503 }) : new Response('not-a-version')
      const result = await withRefusalLatest(() => capturedDriver(f.output, () => f.driver.runSchedLanes([f.commit, '--output', f.output,
        '--parts', 'bursts', ...(selective ? ['--scripts', '44'] : [])], { scheduler: f.scheduler })), response)
      expectRefusalArtifacts(f.output, result, f.commit, reason, selective)
      expect(f.calls).toEqual([])
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)

    test.each([
      ['options', 'Resume options differ'], ['isolation', 'Burst isolation changed since this run; review before resume'],
      ['kit', 'Kit changed since this run; review before resume'], ['tree', 'Recorded tree/context changed'],
      ['missing lane context', 'Recorded tree/context changed'], ['plan', 'Recorded plan differs from the commit'],
    ] as const)('resume: %s prints all surfaces and preserves jobs (selective=' + selective + ')', async (kind, reason) => {
      const f = await driverFixture(undefined, undefined, repo, '864c2aacfbda8209a4cf456245c1688aa2472d46')
      expect(f.commit).toBe('864c2aacfbda8209a4cf456245c1688aa2472d46')
      const p = selective ? makePlan(f.tree, f.archived, { ...f.p, selection: { scripts: ['44'] } }) : f.p
      const s = { ...newState(p, f.treeHash, prepareContexts(f.tree, f.root, p), 'exclusive-parallel'), kitHash: f.kitHash, latestChecked: true }
      if (kind === 'options') s.version = 0 as 1
      if (kind === 'isolation') s.burstIsolation = 'shared-per-host'
      if (kind === 'kit') s.kitHash = '0'.repeat(64)
      if (kind === 'tree') s.treeHash = '0'.repeat(64)
      if (kind === 'missing lane context') delete s.contexts.lane
      if (kind === 'plan') s.plan.jobs[0]!.expectedSeconds++
      saveJson(join(f.root, 'jobs.json'), s)
      const before = readFileSync(join(f.root, 'jobs.json')), calls: string[] = []
      const result = await capturedDriver(f.root, () => runSchedLanes([f.commit, '--output', f.root, '--resume',
        ...(selective ? ['--scripts', '44'] : [])], { scheduler: forbiddenScheduler(calls), burstIsolation: 'exclusive-parallel' }))
      expectRefusalArtifacts(f.root, result, f.commit, reason, selective)
      expect(readFileSync(join(f.root, 'jobs.json'))).toEqual(before); expect(calls).toEqual([])
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)

    test('COMMIT identity prints all surfaces (selective=' + selective + ')', async () => {
      const f = await refusalFixture(), commit = f.commit.toUpperCase()
      expect(commit).not.toBe(f.commit)
      const result = await capturedDriver(f.output, () => f.driver.execute({ commit, output: f.output, parts: ['bursts'], resume: false, dryRun: false,
        ...(selective ? { selection: { scripts: ['44'] } } : {}) }, false, {}, { scheduler: f.scheduler }))
      expectRefusalArtifacts(f.output, result, commit, 'COMMIT does not identify the requested commit', selective)
      expect(f.calls).toEqual([])
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)

    test.each([
      ['safe output', 'Output is not empty; use --resume with identical options'], ['existing run', 'Output is not empty; use --resume with identical options'],
      ['unopenable lock', 'Cannot open run lock'], ['held lock', 'Another driver holds this run'],
    ] as const)('output/lock: %s prints the reason and respects artifact ownership (selective=' + selective + ')', async (kind, reason) => {
      const output = scratch(), calls: string[] = [], marker = join(output, 'operator-evidence')
      writeFileSync(marker, 'preserve this evidence\n')
      if (kind === 'existing run') {
        writeFileSync(join(output, 'verdict.json'), '{"prior":"verdict"}\n')
        writeFileSync(join(output, 'report.md'), 'prior report\n')
        writeFileSync(join(output, '.lock'), '')
      }
      let lock: ReturnType<typeof ci.openLockFile> | undefined
      if (kind === 'unopenable lock') mkdirSync(join(output, '.lock'))
      if (kind === 'held lock') {
        lock = ci.openLockFile(join(output, '.lock')); expect(lock.ok).toBe(true)
        if (lock.ok) expect(lock.value.tryLock().kind).toBe('taken')
      }
      const before = treeDigest(output)
      try {
        const result = await capturedDriver(output, () => runSchedLanes([sha, '--output', output,
          ...(['safe output', 'existing run'].includes(kind) ? [] : ['--resume']), ...(selective ? ['--scripts', '44'] : [])], { scheduler: forbiddenScheduler(calls) }))
        expect(result.code).toBe(2)
        expect(result.stdout).toBe(`SCHED-LANES ${selective ? 'SELECTIVE ' : ''}FAIL ${sha} ${reason}\n`)
        expect(result.stderr).toBe(`sched-lanes: ${reason}\n`)
        expect(calls).toEqual([])
        expect(readFileSync(marker, 'utf8')).toBe('preserve this evidence\n')
        if (kind === 'safe output') expectRefusalArtifacts(output, result, sha, reason, selective)
        else {
          expect(treeDigest(output)).toBe(before)
          expect(existsSync(join(output, 'verdict.json'))).toBe(kind === 'existing run')
          expect(existsSync(join(output, 'report.md'))).toBe(kind === 'existing run')
        }
      } finally { if (lock?.ok) lock.value.release() }
    })

    test.each(['archived exception', 'embedded git error', 'embedded latest-AD error', 'forged collab1 proof'] as const)('hides %s on every surface (selective=' + selective + ')', async kind => {
      const token = fakeToken('', 'commit-refusal'), text = kind === 'embedded git error' ? `git ${token} failed (exit 1)`
        : kind === 'embedded latest-AD error' ? `Pinned AD admission: ${token}`
        : kind === 'forged collab1 proof' ? `collab1 proof ${token}` : `Unknown or duplicate burst selection: ${token}`
      const declaration = 'export function matrixPlan(latest: string, gates: string[], heavyNames: readonly string[]): MatrixJob[] {'
      const f = await refusalFixture(tree => editMatrix(tree, declaration, `${declaration} throw new Error(${JSON.stringify(text)})`))
      const result = await withRefusalLatest(() => capturedDriver(f.output, () => f.driver.runSchedLanes([f.commit, '--output', f.output,
        '--parts', 'bursts', ...(selective ? ['--scripts', '44'] : [])], { scheduler: f.scheduler })))
      expectRefusalArtifacts(f.output, result, f.commit, 'preparation/resume failed', selective)
      expect(result.stderr).toBe(''); expect(f.calls).toEqual([])
    }, SLOW_DRIVER_CASE_TIMEOUT_MS)

    test.each([true, false])('outer filesystem exception hides its input path (selective=' + selective + ', login guard=%s)', async guard => {
      const output = join(scratch(), fakeToken('', 'outer-path')), calls: string[] = []
      writeFileSync(output, 'keep this file\n')
      // ENOTDIR at the login guard or, with an explicit empty environment
      // for this one preflight, at the real output readdir. Keep HOME fenced.
      const check = ci.checkBuildInputs
      const preflight = guard ? undefined : spyOn(ci, 'checkBuildInputs')
        .mockImplementationOnce((_env, ...roots) => check({}, ...roots))
      let result: Awaited<ReturnType<typeof capturedDriver>>
      try {
        result = await capturedDriver(output, () => runSchedLanes([sha, '--output', output,
          ...(selective ? ['--scripts', '44'] : [])], { scheduler: forbiddenScheduler(calls) }))
      } finally { preflight?.mockRestore() }
      const reason = guard ? 'Codex login home must be separate from all build inputs.' : 'preparation/resume failed'
      expect(result.code).toBe(2)
      expect(result.stdout).toBe(`SCHED-LANES ${selective ? 'SELECTIVE ' : ''}FAIL ${sha} ${reason}\n`)
      expect(result.stderr).toBe(`sched-lanes: ${reason}\n`)
      expect(readFileSync(output, 'utf8')).toBe('keep this file\n'); expect(calls).toEqual([])
      assertNoLeak(result)
    })

    test('verdict coverage wrapper hides commit exception text (selective=' + selective + ')', async () => {
      const output = scratch(), p = selective ? selectedPlan({ scripts: ['44'] }) : plan()
      const changed = { ...modules, ci: { ...ci, fileNameNumber() { throw new Error(fakeToken('', 'coverage-reason')) } } }
      const collab = selective ? noCollab : goodCollab
      const rows = evidence(p, output), verdict = mergeVerdict(output, p, rows, changed, collab, identity(p))
      const stdout = await checkedWriteVerdict(output, repo, p, verdict, rows, identity(p).packageSha256, collab)
      expect(verdict.outcome).toBe('FAIL')
      expect(verdict.reasons).toContain('preparation/resume failed')
      expect(stdout).toContain('preparation/resume failed')
      assertNoLeak({ verdict, stdout, report: writtenFile(join(output, 'report.md')), json: writtenFile(join(output, 'verdict.json')) })
    })
  }

  test.each([
    ['overlapping', 'nonempty output'], ['dangling', 'nonempty output'], ['unset', 'candidate overlap'],
  ] as const)('scheduler with %s ambient kit stops at %s before submission', async (kit, stop) => {
    // Nonempty output stops execution immediately after the build-input guard.
    const output = scratch(), calls: string[] = [], candidate = stop === 'candidate overlap'
    mkdirSync(join(output, 'tree'))
    const error = await withAmbientKit(kit, () => expectRejection(execute({
      commit: sha, output, parts: ['bursts'], resume: false, dryRun: true,
      adCandidateDist: candidate ? process.env.CODEX_HOME : undefined,
    }, false, {}, { scheduler: forbiddenScheduler(calls) })))
    assertNoLeak(error)
    expect(error).toMatchObject({ message: candidate ? 'Codex login home must be separate from all build inputs.'
      : 'Output is not empty; use --resume with identical options' })
    expect(calls).toEqual([])
    expect(readdirSync(output)).toEqual(['tree'])
  })

  test.each([false, true])('candidate missing input prints all surfaces (script selection=%s)', async selected => {
    const f = await refusalFixture(), dist = join(f.root, 'missing-dist')
    const result = await capturedDriver(f.output, () => f.driver.runSchedLanes([f.commit, '--output', f.output, '--parts', 'bursts',
      '--ad-candidate-dist', dist, ...(selected ? ['--scripts', '44'] : [])], { scheduler: f.scheduler }))
    expectRefusalArtifacts(f.output, result, f.commit, 'AD candidate input missing, unreadable or not a regular file', true, true)
    expect(f.calls).toEqual([])
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each(['planning literal', 'non-literal exception', 'forged collab1 prefix', 'forged invalid-arguments prefix'] as const)('collab1-part reports a %s using only fake transport', async kind => {
    const token = fakeToken('', 'collab-planning-error')
    const f = await refusalFixture(tree => {
      if (kind === 'planning literal') editMatrix(tree, "'order', 'keys', 'compact'", "'order', 'keys'")
      else {
        const declaration = 'export function matrixPlan(latest: string, gates: string[], heavyNames: readonly string[]): MatrixJob[] {'
        const text = kind === 'forged collab1 prefix' ? `collab1 ${token}` : kind === 'forged invalid-arguments prefix' ? `invalid arguments ${token}` : token
        editMatrix(tree, declaration, `${declaration} throw new Error(${JSON.stringify(text)})`)
      }
    }, true)
    const collab: typeof import('../scripts/sched-lanes/collab1-part.ts') = await import(join(f.tree, 'scripts/sched-lanes/collab1-part.ts'))
    const calls: string[][] = [], manifest: CollabManifest = { version: 1, hostname: CODEX_HOST, commit: f.commit, model: CODEX_MODEL,
      startedAt: '2026-12-06T00:00:00Z', endedAt: '2026-12-06T00:00:01Z', laneExit: null, reportExit: null, heavyExit: null,
      outcome: 'FAIL', reason: 'setup failed', exportHash: null }
    const transfer = { async call(argv: string[]) { calls.push(argv); return { code: 0, text: calls.length === 4 ? JSON.stringify(manifest) : '' } } }
    const result = await capturedDriver(f.output, () => collab.runCollabPart([f.commit, '--output', f.output], transfer))
    const reason = kind === 'planning literal' ? 'Heavy inventory constants drift' : 'collab1 preparation or transfer failed'
    assertNoLeak({ result, failure: writtenFile(join(f.output, 'collab1-failure.json')) })
    expect(result.code).toBe(1); expect(result.stderr).toBe('')
    expect(result.stdout).toBe(`SCHED-LANES-COLLAB1 FAIL ${f.commit} ${reason}\n`)
    expect(JSON.parse(readFileSync(join(f.output, 'collab1-failure.json'), 'utf8')).reason).toBe(reason)
    expect(calls).toHaveLength(4)
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each(['literal', 'forged prefix'] as const)('collab1 evidence wrapper reports only a reviewed %s', async kind => {
    const output = scratch(), p = plan()
    collabFixture(output, p)
    const changed = { ...modules, ci: { ...ci, parseResults() {
      throw new Error(kind === 'literal' ? 'collab1 lane results malformed' : `collab1 ${fakeToken('', 'reader-error')}`)
    } } }
    const result = await readCollabEvidence(output, p, changed, repo)
    assertNoLeak(result)
    expect(result.problems).toEqual([`collab1 part missing or invalid: ${kind === 'literal' ? 'collab1 lane results malformed' : 'incomplete evidence'}`])
  })

  test.each([
    ['parser refusal', true, false, 'invalid merge option'],
    ['ordinary held lock', false, false, 'Another driver holds this run'],
    ['selective held lock', true, true, 'Another driver holds this run'],
    ['unmatched directory', false, false, 'invalid merge directory'],
  ] as const)('merge dispatch reports %s without scheduler calls or artifact changes', async (kind, savedSelection, selective, reason) => {
    const root = scratch(), output = join(root, kind === 'unmatched directory' ? fakeToken('', 'merge-directory') : 'run'), calls: string[] = []
    writeFileSync(join(root, 'operator-evidence'), 'preserve these bytes\n')
    let lock: ReturnType<typeof ci.openLockFile> | undefined
    if (kind !== 'unmatched directory') {
      mkdirSync(output)
      const p = savedSelection ? selectedPlan({ scripts: ['44'] }) : plan()
      saveJson(join(output, 'jobs.json'), newState(p, 'unused tree hash', {}))
      if (kind !== 'parser refusal') {
        lock = ci.openLockFile(join(output, '.lock')); expect(lock.ok).toBe(true)
        if (lock.ok) expect(lock.value.tryLock().kind).toBe('taken')
      }
    }
    const before = treeDigest(root), entries = readdirSync(root)
    try {
      // The parser row deliberately has a selective saved plan: rejection
      // precedes loading jobs.json, so the dispatch prefix stays ordinary.
      const result = await capturedDriver(output, () => runSchedLanes(['merge', output,
        ...(kind === 'parser refusal' ? ['--ai-criteria', '12'] : [])], { scheduler: forbiddenScheduler(calls) }))
      expect(result.code).toBe(2)
      expect(result.stdout).toBe(`SCHED-LANES ${selective ? 'SELECTIVE ' : ''}FAIL ${reason}\n`)
      expect(result.stderr).toBe(''); expect(calls).toEqual([])
      expect(readdirSync(root)).toEqual(entries); expect(treeDigest(root)).toBe(before)
      for (const file of ['verdict.json', 'report.md', 'commands.json']) expect(existsSync(join(output, file))).toBe(false)
      if (kind === 'unmatched directory') expect(existsSync(output)).toBe(false)
      assertNoLeak({ result, existing: writtenFile(root) })
    } finally { if (lock?.ok) lock.value.release() }
  })
})

describe('b.qms collab1 pre-launch recovery', () => {
  function expectFailure(output: string, commit: string, result: Awaited<ReturnType<typeof capturedDriver>>, reason: string) {
    const failure = readFileSync(join(output, 'collab1-failure.json'), 'utf8')
    assertNoLeak({ result, failure })
    expect(result).toEqual({ code: 1, stdout: `SCHED-LANES-COLLAB1 FAIL ${commit} ${reason}\n`, stderr: '' })
    expect(JSON.parse(failure)).toEqual({ commit, outcome: 'FAIL', reason })
  }

  async function failedStart(failedCall: 1 | 2 | 3) {
    const output = scratch(), { commit } = collabSource
    const calls: string[][] = [], phases: string[] = [], token = fakeToken('', 'collab-start-failure')
    const path = join(output, 'collab1-state.json')
    const result = await capturedDriver(output, () => runCollabPart([commit, '--output', output], {
      async call(argv) {
        calls.push(argv)
        phases.push(JSON.parse(readFileSync(path, 'utf8')).phase)
        // Immediate canned replies only: never execute a remote shell or wait.
        return { code: calls.length >= failedCall ? 255 : 0, text: token }
      },
    }, collabSource.repo))
    const reason = failedCall === 1 ? 'collab1 SSH/archive failed; check operator host-key, bastion and reachability (no retry)'
      : failedCall === 2 ? 'collab1 SCP kit failed (no retry)' : 'collab1 launch unconfirmed; resume only, never relaunch'
    expectFailure(output, commit, result, reason)
    expect(calls.map(argv => argv[0])).toEqual(['ssh', 'scp', 'ssh'].slice(0, failedCall))
    expect(calls[0]![2]).toContain('tar -x')
    if (failedCall === 3) expect(calls[2]![2]).toContain('nohup')
    return { output, commit, path, phases }
  }

  test.each([['unpack', 1], ['kit SCP', 2]] as const)('%s failure leaves the runner unlaunched, including during upload', async (_name, failedCall) => {
    const f = await failedStart(failedCall)
    expect(JSON.parse(readFileSync(f.path, 'utf8')).phase).toBe('unlaunched')
    expect(f.phases).toEqual(Array(failedCall).fill('unlaunched'))
  })

  test.each([
    ['unpack plain rerun', 1, false], ['unpack resume', 1, true], ['kit SCP plain rerun', 2, false], ['kit SCP resume', 2, true],
  ] as const)('%s refuses recovery with the sibling route and no transport', async (_name, failedCall, resume) => {
    const f = await failedStart(failedCall), calls: string[][] = []
    const saved = readFileSync(f.path), uploadHash = treeDigest(join(f.output, 'collab1-upload'))
    const result = await capturedDriver(f.output, () => runCollabPart([f.commit, '--output', f.output, ...(resume ? ['--resume'] : [])], {
      async call(argv) { calls.push(argv); return { code: 125, text: fakeToken('', 'forbidden-recovery') } },
    }, collabSource.repo))
    expectFailure(f.output, f.commit, result, 'collab1 never launched; use a new empty sibling output directory, then merge --collab1-dir')
    expect(calls).toEqual([])
    expect(readFileSync(f.path)).toEqual(saved)
    expect(treeDigest(join(f.output, 'collab1-upload'))).toBe(uploadHash)
  })

  test('launch failure retains uncertain starting state and refuses a fresh launch', async () => {
    const f = await failedStart(3), calls: string[][] = [], saved = readFileSync(f.path)
    expect(JSON.parse(saved.toString()).phase).toBe('starting')
    expect(f.phases).toEqual(['unlaunched', 'unlaunched', 'starting'])
    const result = await capturedDriver(f.output, () => runCollabPart([f.commit, '--output', f.output], {
      async call(argv) { calls.push(argv); return { code: 125, text: '' } },
    }, collabSource.repo))
    expectFailure(f.output, f.commit, result, 'collab1 already started; use --resume, never rerun')
    expect(calls).toEqual([])
    expect(readFileSync(f.path)).toEqual(saved)
  })

  test.each([
    ['prepare', 'orphan', 'unset'], ['resume', 'orphan', 'unset'], ['resume', 'absent', 'unset'],
    ['prepare', 'orphan', 'overlapping'], ['resume', 'orphan', 'overlapping'],
    ['prepare', 'orphan', 'dangling'], ['resume', 'orphan', 'dangling'],
    ['prepare', 'linked', 'unset'], ['resume', 'linked', 'unset'],
  ] as const)('collab1 %s with %s upload and %s ambient kit refuses locally without transport', async (action, upload, kit) => {
    const output = scratch(), calls: string[][] = [], stage = join(output, 'collab1-upload')
    if (upload === 'linked') symlinkSync(process.env.CODEX_HOME!, stage)
    if (upload === 'orphan') {
      mkdirSync(stage)
      writeFileSync(join(stage, 'operator-evidence'), 'keep staged evidence\n')
    }
    const before = upload === 'orphan' ? treeDigest(stage) : ''
    const args = [sha, '--output', output, ...(action === 'resume' ? ['--resume'] : [])]
    const result = await withAmbientKit(kit, () => capturedDriver(output, () => runCollabPart(args, {
      async call(argv) { calls.push(argv); return { code: 125, text: fakeToken('', 'orphan-transport') } },
    })))
    const reason = upload === 'linked' ? 'Codex login home must be separate from all build inputs.'
      : action === 'resume' ? 'collab1 has no recorded run to resume; use a new empty sibling output directory'
      : 'collab1-upload exists without collab1-state.json; use a new empty sibling output directory'
    expectFailure(output, sha, result, reason)
    expect(calls).toEqual([])
    expect(existsSync(join(output, 'collab1-state.json'))).toBe(false)
    if (upload === 'orphan') expect(treeDigest(stage)).toBe(before)
    if (upload === 'linked') expect(lstatSync(stage).isSymbolicLink()).toBe(true)
  })

  test('archive failure before the state write leaves an upload that the next plain run names', async () => {
    const output = scratch(), calls: string[][] = [], absentCommit = '0'.repeat(40)
    const transfer = { async call(argv: string[]) { calls.push(argv); return { code: 125, text: '' } } }
    const first = await capturedDriver(output, () => runCollabPart([absentCommit, '--output', output], transfer, collabSource.repo))
    // The missing Git object remains a generic error: arbitrary child text is private.
    expectFailure(output, absentCommit, first, 'collab1 preparation or transfer failed')
    expect(existsSync(join(output, 'collab1-state.json'))).toBe(false)
    expect(existsSync(join(output, 'collab1-upload'))).toBe(true)
    const before = treeDigest(join(output, 'collab1-upload'))
    const rerun = await capturedDriver(output, () => runCollabPart([absentCommit, '--output', output], transfer, collabSource.repo))
    expectFailure(output, absentCommit, rerun, 'collab1-upload exists without collab1-state.json; use a new empty sibling output directory')
    expect(calls).toEqual([])
    expect(existsSync(join(output, 'collab1-state.json'))).toBe(false)
    expect(treeDigest(join(output, 'collab1-upload'))).toBe(before)
  })
})

describe('explicit merge from a sibling collab1 attempt', () => {
  test('directory selection accepts either option order and rejects invalid paths, aliases and duplicates', () => {
    const parent = scratch(), root = join(parent, 'run'), sibling = join(parent, 'attempt-2'), alias = join(parent, 'alias')
    mkdirSync(root); mkdirSync(sibling); symlinkSync(root, alias)
    const file = join(parent, 'file'); writeFileSync(file, 'not a directory')
    expect(parseMergeArgs(['merge', root, '--collab1-dir', sibling])).toEqual({ output: root, collab1Dir: sibling })
    for (const flags of [['--collab1-dir', sibling, '--collab1-commit', sha], ['--collab1-commit', sha, '--collab1-dir', sibling]]) {
      expect(parseMergeArgs(['merge', root, ...flags])).toEqual({ output: root, collab1Dir: sibling, collab1Commit: sha })
    }
    for (const directory of ['relative', join(parent, 'missing'), root, join(root, '../run'), alias, file]) {
      expect(() => parseMergeArgs(['merge', root, '--collab1-dir', directory])).toThrow()
    }
    for (const flags of [['--collab1-dir'], ['--collab1-dir', sibling, '--collab1-dir', sibling], ['--collab1-commit', sha, '--collab1-commit', sha], ['--collab1-dir', sibling, '--resume']]) {
      expect(() => parseMergeArgs(['merge', root, ...flags])).toThrow()
    }
    expect(() => parseArgs([sha, '--output', root, '--collab1-dir', sibling])).toThrow()
  })

  test('standalone collab1 starts in an empty sibling after failed unpack, without jobs.json, and refuses a second fresh start', async () => {
    const root = scratch(), { commit } = collabSource, p = { ...plan(), commit }, parent = scratch(), sibling = join(parent, 'attempt-2')
    mkdirSync(sibling)
    const firstOutput = join(parent, 'attempt-1'), failedCalls: string[][] = []
    const failed = await capturedDriver(firstOutput, () => runCollabPart([commit, '--output', firstOutput], {
      async call(argv) { failedCalls.push(argv); return { code: 255, text: fakeToken('', 'first-attempt') } },
    }, collabSource.repo))
    expect(failed.code).toBe(1)
    expect(failed.stdout).toContain('collab1 SSH/archive failed; check operator host-key, bastion and reachability (no retry)')
    expect(failedCalls).toHaveLength(1)
    const firstSnapshot = attemptSnapshot(firstOutput)
    const source = collabFixture(root, p); source.m.commit = commit; source.write()
    const calls: string[][] = []
    const transfer = { async call(argv: string[]) {
      calls.push(argv)
      if (calls.length === 4 || calls.length === 6) return { code: 0, text: JSON.stringify(source.m) }
      if (calls.length === 5) cpSync(source.files, argv.at(-1)!, { recursive: true })
      return { code: 0, text: '' }
    } }
    const started = await capturedDriver(sibling, () => runCollabPart([commit, '--output', sibling], transfer, collabSource.repo))
    expect(started.code).toBe(0); expect(started.stdout).toContain('SCHED-LANES-COLLAB1 PASS')
    expect(calls).toHaveLength(5)
    expect(existsSync(join(sibling, 'jobs.json'))).toBe(false)
    const saved = readFileSync(join(sibling, 'collab1-state.json'), 'utf8'), hash = treeDigest(join(sibling, 'collab1'))
    expect(JSON.parse(saved).phase).toBe('collected')
    const refused = await capturedDriver(sibling, () => runCollabPart([commit, '--output', sibling], transfer, collabSource.repo))
    expect(refused.code).toBe(1); expect(refused.stdout).toContain('collab1 already started; use --resume, never rerun')
    expect(calls).toHaveLength(5)
    expect(readFileSync(join(sibling, 'collab1-state.json'), 'utf8')).toBe(saved)
    expect(treeDigest(join(sibling, 'collab1'))).toBe(hash)
    expect((await capturedDriver(sibling, () => runCollabPart([commit, '--output', sibling, '--resume'], transfer, collabSource.repo))).code).toBe(0)
    expect(calls).toHaveLength(6)
    expect(calls[5]![2]).not.toContain('nohup')
    expect(attemptSnapshot(firstOutput)).toEqual(firstSnapshot)
    assertNoLeak({ calls, state: writtenFile(join(sibling, 'collab1-state.json')), failure: writtenFile(join(sibling, 'collab1-failure.json')) })
  })

  // Run identity (RUNID-SRC-02..05 in tests/release-acceptance/test2/check-map.json): runCollabPart's optional
  // fourth argument fixes the remote suffix before launch; without it the CLI default stays random.
  const SUPPLIED_SUFFIX = '0123456789abcdef', OTHER_SUFFIX = 'fedcba9876543210'
  const REMOTE_NAME = /cscb-sched-lanes\/[a-f0-9]{40}-[a-f0-9]{16}/g
  async function suffixRun(suffix?: string) {
    const root = scratch(), output = join(scratch(), 'run'), { commit } = collabSource
    const source = collabFixture(root, { ...plan(), commit }); source.m.commit = commit; source.write()
    const calls: string[][] = []
    const transfer = { async call(argv: string[]) {
      calls.push(argv)
      if (calls.length === 4 || calls.length === 6) return { code: 0, text: JSON.stringify(source.m) }
      if (calls.length === 5) cpSync(source.files, argv.at(-1)!, { recursive: true })
      return { code: 0, text: '' }
    } }
    const result = await capturedDriver(output, () => runCollabPart([commit, '--output', output], transfer, collabSource.repo, suffix))
    const path = join(output, 'collab1-state.json')
    return { commit, output, path, calls, transfer, result, record: JSON.parse(readFileSync(path, 'utf8')) }
  }
  function namedRemotes(calls: string[][]): string[][] {
    return calls.map(argv => [...new Set(argv.join('\0').match(REMOTE_NAME) ?? [])])
  }

  test('RUNID-SRC-02 a supplied suffix names the saved remote and every transfer argv', async () => {
    const run = await suffixRun(SUPPLIED_SUFFIX), remote = remoteDirectory(run.commit, SUPPLIED_SUFFIX)
    expect(run.result).toEqual({ code: 0, stdout: `SCHED-LANES-COLLAB1 PASS ${run.commit} Codex evidence validated\n`, stderr: '' })
    expect([run.record.commit, run.record.remote, run.record.phase]).toEqual([run.commit, remote, 'collected'])
    expect(run.calls.map(argv => argv[0])).toEqual(['ssh', 'scp', 'ssh', 'ssh', 'scp'])
    expect(namedRemotes(run.calls)).toEqual(Array(5).fill([remote]))
    assertNoLeak({ calls: run.calls, state: writtenFile(run.path) })
  })

  test('RUNID-SRC-03 without a supplied suffix the remote stays a fresh random suffix used by every transfer argv', async () => {
    const first = await suffixRun(), second = await suffixRun()
    for (const run of [first, second]) {
      expect(run.result.code).toBe(0)
      expect(run.record.remote).toMatch(new RegExp(`^cscb-sched-lanes/${run.commit}-[a-f0-9]{16}$`))
      expect(namedRemotes(run.calls)).toEqual(Array(5).fill([run.record.remote]))
    }
    expect(first.record.remote).not.toBe(second.record.remote)
  })

  test('RUNID-SRC-04 a resume with the same supplied suffix collects from the saved remote', async () => {
    const run = await suffixRun(SUPPLIED_SUFFIX), remote = remoteDirectory(run.commit, SUPPLIED_SUFFIX)
    const resumed = await capturedDriver(run.output, () => runCollabPart([run.commit, '--output', run.output, '--resume'], run.transfer, collabSource.repo, SUPPLIED_SUFFIX))
    expect(resumed).toEqual({ code: 0, stdout: `SCHED-LANES-COLLAB1 PASS ${run.commit} Codex evidence validated\n`, stderr: '' })
    expect(run.calls).toHaveLength(6)
    expect(run.calls[5]![2]).not.toContain('nohup')
    expect(namedRemotes(run.calls.slice(5))).toEqual([[remote]])
    expect(JSON.parse(readFileSync(run.path, 'utf8'))).toEqual({ ...run.record, remote })
  })

  test('RUNID-SRC-05 a resume with another supplied suffix refuses before any transfer and keeps the saved state', async () => {
    const run = await suffixRun(SUPPLIED_SUFFIX), saved = readFileSync(run.path)
    const reason = 'collab1 resume identity differs'
    const refused = await capturedDriver(run.output, () => runCollabPart([run.commit, '--output', run.output, '--resume'], run.transfer, collabSource.repo, OTHER_SUFFIX))
    expect(refused).toEqual({ code: 1, stdout: `SCHED-LANES-COLLAB1 FAIL ${run.commit} ${reason}\n`, stderr: '' })
    expect(run.calls).toHaveLength(5)
    expect(readFileSync(run.path)).toEqual(saved)
    expect(JSON.parse(readFileSync(join(run.output, 'collab1-failure.json'), 'utf8'))).toEqual({ commit: run.commit, outcome: 'FAIL', reason })
  })

  test('merge uses only the selected attempt, preserves attempt one, and keeps all collab1 checks', async () => {
    const { root, commit, p, s, collab, calls, deps, archived, tree } = await completeDriverFixture(), parent = scratch()
    collab.m.outcome = 'FAIL'; collab.m.laneExit = 1; collab.write()
    saveJson(join(root, 'jobs.json'), s)
    const saved = readFileSync(join(root, 'jobs.json'), 'utf8'), firstHash = treeDigest(join(root, 'collab1'))
    const { commit: proofCommit, driver } = await proofCommitFixture()
    for (const mode of ['same', 'proof', 'wrong-commit', 'wrong-proof-commit', 'digest', 'secret', 'lane-skip', 'heavy-coverage']) {
      const sibling = join(parent, mode), chosen = collabFixture(sibling, p, archived.ci.CODEX_RELEASE), proof = mode.includes('proof')
      chosen.m.commit = proof ? proofCommit : commit
      if (mode.startsWith('wrong-')) chosen.m.commit = sha
      if (mode === 'secret') writeFileSync(join(chosen.files, 'extra.log'), fakeToken('sk-ant-', 'copied-evidence'))
      if (mode === 'lane-skip') writeFileSync(join(chosen.files, 'lane/results.json'), ci.serializeResults({ ...laneFrom(sibling), skippedChecks: ['package-hash'] }))
      if (mode === 'heavy-coverage') {
        chosen.rows[14] = chosen.rows[0]!
        expect(chosen.rows).toHaveLength(15)
        chosen.writeHeavy()
      }
      chosen.m.exportHash = treeDigest(chosen.files)
      if (mode === 'digest') writeFileSync(join(chosen.files, 'extra.log'), 'changed after export')
      chosen.write()
      if (mode === 'heavy-coverage') {
        const copied = await readCollabEvidence(sibling, p, archived, tree)
        expect(copied.problems).toEqual(['collab1 part missing or invalid: incomplete evidence'])
        expect(copied.native).toBeUndefined()
        assertNoLeak({ copied, files: writtenFile(chosen.files) })
      }
      const chosenHash = treeDigest(join(sibling, 'collab1'))
      const result = await capturedDriver(root, () => driver.runSchedLanes(['merge', root, '--collab1-dir', sibling, ...(proof ? ['--collab1-commit', proofCommit] : [])], deps))
      const pass = ['same', 'proof'].includes(mode), verdict = JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8'))
      expect(result.code).toBe(pass ? 0 : 1); expect(verdict.outcome).toBe(pass ? 'PASS' : 'FAIL')
      expect(verdict.collab1.directory).toBe(join(sibling, 'collab1'))
      expect(verdict.proofOnly).toBe(proof)
      expect(readFileSync(join(root, 'report.md'), 'utf8')).toContain(`Collab1 directory: ${join(sibling, 'collab1')}`)
      expect(treeDigest(join(root, 'collab1'))).toBe(firstHash)
      expect(treeDigest(join(sibling, 'collab1'))).toBe(chosenHash)
      expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
    }
    // The default still uses attempt one's FAIL; a missing selected attempt
    // cannot borrow even a passing default directory.
    expect((await capturedDriver(root, () => runSchedLanes(['merge', root], deps))).code).toBe(1)
    collab.m.outcome = 'PASS'; collab.m.laneExit = 0; collab.write()
    const passingHash = treeDigest(join(root, 'collab1')), empty = join(parent, 'empty'); mkdirSync(empty)
    expect((await capturedDriver(root, () => runSchedLanes(['merge', root, '--collab1-dir', empty], deps))).code).toBe(1)
    expect(JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8')).collab1.directory).toBe(join(empty, 'collab1'))
    expect(treeDigest(join(root, 'collab1'))).toBe(passingHash)
    expect(calls).not.toContain('submit'); expect(calls).not.toContain('wait')
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
})

describe('merge of a run made by an older kit', () => {
  test('resume rejects a changed kit; only a terminal explicit merge records both hashes without changing jobs.json', async () => {
    const { root, commit, p, s, rows, calls, deps, kitHash } = await completeDriverFixture()
    s.kitHash = '0'.repeat(64)
    expect(s.kitHash).not.toBe(kitHash)
    for (const mode of ['resume', 'complete', 'running', 'intent', 'unavailable']) {
      const savedState = structuredClone(s)
      rows[0]!.status!.terminal = mode !== 'running'
      if (mode === 'intent') savedState.jobs[rows[0]!.key] = { phase: 'submitting', host: BURST_HOSTS[0] }
      saveJson(join(root, 'jobs.json'), savedState)
      const saved = readFileSync(join(root, 'jobs.json'), 'utf8')
      calls.length = 0
      const chosenDeps = mode === 'unavailable' ? { ...deps, scheduler: { ...deps.scheduler, async status() { throw new Error(fakeToken('sk-ant-', 'unknown-status')) } } } : deps
      const args = mode === 'resume' ? [commit, '--output', root, '--resume'] : ['merge', root]
      const result = await capturedDriver(root, () => runSchedLanes(args, chosenDeps))
      expect(calls).not.toContain('submit'); expect(calls).not.toContain('wait')
      if (mode === 'complete') {
        expect(result.code).toBe(0); expect(calls).toContain('collect')
        const verdict = JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8'))
        expect(verdict.outcome).toBe('PASS')
        expect(verdict.kit).toEqual({ runKitHash: s.kitHash, mergingKitHash: kitHash, label: 'merged by a later kit' })
        const report = readFileSync(join(root, 'report.md'), 'utf8')
        expect(report).toContain(`Kit: ${s.kitHash}; merged by a later kit: ${kitHash}`)
      } else {
        expect(result.code).toBe(2); expect(calls).not.toContain('collect')
        if (mode === 'resume') expect(result.stdout).toContain('SCHED-LANES FAIL')
        else {
          expect(result.stdout).toContain('SCHED-LANES INCOMPLETE')
          expect(existsSync(join(root, 'verdict.json'))).toBe(false); expect(existsSync(join(root, 'report.md'))).toBe(false)
        }
      }
      expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
    }
  })

  test('a later merging kit still rejects tree, context, plan, package, canary, placement and collab1 mismatches', async () => {
    const { root, s, rows, deps, collab } = await completeDriverFixture()
    for (const mode of ['tree', 'context', 'plan', 'package', 'canary', 'placement', 'collab1']) {
      const savedState = structuredClone(s); savedState.kitHash = '0'.repeat(64)
      if (mode === 'tree') savedState.treeHash = '1'.repeat(64)
      if (mode === 'context') delete savedState.contexts.lane
      if (mode === 'plan') savedState.plan.jobs[0]!.deadlineSeconds++
      if (mode === 'package') savedState.packageSha256 = '1'.repeat(64)
      if (mode === 'canary') savedState.canaries[rows[0]!.key] = 'f'.repeat(ci.CANARY_LENGTH)
      rows[0]!.status!.requested_host = mode === 'placement' ? BURST_HOSTS[1] : BURST_HOSTS[0]
      collab.m.commit = mode === 'collab1' ? sha : s.plan.commit; collab.write()
      saveJson(join(root, 'jobs.json'), savedState)
      const saved = readFileSync(join(root, 'jobs.json'), 'utf8')
      expect((await capturedDriver(root, () => runSchedLanes(['merge', root], deps))).code).not.toBe(0)
      const verdict = JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8'))
      expect(verdict.outcome).toBe('FAIL'); expect(verdict.kit.label).toBe('merged by a later kit')
      if (mode === 'context') expect(verdict.reasons).toEqual(['Recorded tree/context changed'])
      expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
})

describe('terminal placement verdict', () => {
  test('default dry-run commands pin bursts to configured hosts', async () => {
    const { root, commit, p, tree, treeHash, kitHash } = await driverFixture()
    const s = { ...newState(p, treeHash, prepareContexts(tree, root, p)), kitHash }
    saveJson(join(root, 'jobs.json'), s)
    const scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit() { throw new Error('dry-run submitted') },
      async status() { throw new Error('dry-run queried') },
      async wait() { throw new Error('dry-run waited') },
    }
    const result = await capturedDriver(root, () => runSchedLanes([commit, '--output', root, '--resume', '--dry-run'], { scheduler }))
    expect(result.code).toBe(0); expect(result.stdout).toContain('SCHED-LANES DRY-RUN')
    const commands: string[][] = JSON.parse(readFileSync(join(root, 'commands.json'), 'utf8'))
    const jobs = p.jobs.filter(j => j.executor === 'scheduler')
    expect(commands).toHaveLength(jobs.length)
    for (const [i, args] of commands.entries()) {
      const burst = jobs[i]!.part === 'bursts'
      expect(args).toEqual(submitArgs(root, s, jobs[i]!, burst ? s.hosts[0]! : null))
      expect(args.includes('--host')).toBe(burst)
      if (burst) expect(BURST_HOSTS.some(host => host === args[args.indexOf('--host') + 1])).toBe(true)
      expect(args).not.toContain('--host-mutex')
      expect(args.includes('--exclusive')).toBe(jobs[i]!.part === 'bursts')
    }
    expect(JSON.parse(readFileSync(join(root, 'jobs.json'), 'utf8')).burstIsolation).toBe(BURST_ISOLATION)
    assertNoLeak(writtenFile(join(root, 'commands.json')))
  })
  test.each(ISOLATIONS)('%s placement applies during execution, resume, merge and proof-only merge', async isolation => {
    const { root, commit, p, s, rows, collab, deps } = await completeDriverFixture()
    s.burstIsolation = isolation; deps.burstIsolation = isolation
    const unpinned = isolation === 'exclusive-serial' || isolation === 'exclusive-parallel'
    const first = rows[0]!, firstRecord = s.jobs[first.key]!
    for (const row of rows.filter(e => p.jobs.find(j => j.key === e.key)!.part === 'bursts')) {
      row.status!.requested_host = unpinned ? null : BURST_HOSTS[0]
      row.status!.exclusive = true
    }
    for (const bad of ['short', 'fqdn', 'outside-hosts', 'similar-label', 'requested-host', 'exclusive-false', 'exclusive-missing', 'recorded-host']) {
      first.status!.remote_host = bad === 'short' ? BURST_HOSTS[0] : BURST_HOSTS[0] + '.example.invalid'
      first.status!.requested_host = unpinned ? null : BURST_HOSTS[0]
      first.status!.exclusive = true; firstRecord.host = BURST_HOSTS[0]
      if (bad === 'outside-hosts') first.status!.remote_host = 'another-host.example.invalid'
      if (bad === 'similar-label') first.status!.remote_host = BURST_HOSTS[0] + '20.example.invalid'
      if (bad === 'requested-host') first.status!.requested_host = BURST_HOSTS[1]
      if (bad === 'exclusive-false') first.status!.exclusive = false
      if (bad === 'exclusive-missing') delete first.status!.exclusive
      if (bad === 'recorded-host') firstRecord.host = BURST_HOSTS[1]
      const good = ['short', 'fqdn'].includes(bad)
      const problem = placementProblem(p.jobs[0]!, first.status!, s)
      expect(problem === null).toBe(good)
      if (good) await runJobs(root, s, deps.scheduler, () => { throw new Error('completed hosts already recorded') })
      else await expectRejectionToThrow(runJobs(root, s, deps.scheduler, () => {}), problem!)
      saveJson(join(root, 'jobs.json'), s)
      const saved = readFileSync(join(root, 'jobs.json'), 'utf8')
      for (const action of ['resume', 'merge', 'proof']) {
        const { commit: proofCommit, driver } = await proofCommitFixture()
        collab.m.commit = action === 'proof' ? proofCommit : commit; collab.write()
        const args = action === 'resume' ? [commit, '--output', root, '--resume'] : ['merge', root, ...(action === 'proof' ? ['--collab1-commit', proofCommit] : [])]
        const result = await capturedDriver(root, () => driver.runSchedLanes(args, deps))
        expect(result.code).toBe(good ? 0 : action === 'resume' ? 2 : 1)
        const verdict = JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8'))
        expect(verdict.parts.bursts).toBe(good ? 'PASS' : 'FAIL')
        if (problem) expect(verdict.reasons).toContain(`${first.key}: ${problem}`)
        expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
      }
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each(UNPINNED_ISOLATIONS)('%s placement permits an unassigned queue only, checks the configured first label and keeps mutex exclusivity', isolation => {
    const p = plan(), root = scratch(), s = state(p), row = evidence(p, root)[0]!
    s.burstIsolation = isolation; s.jobs = identity(p).jobs
    s.jobs[row.key]!.host = null
    Object.assign(row.status!, { requested_host: null, remote_host: null, exclusive: true, terminal: false, state: 'queued' })
    expect(placementProblem(p.jobs[0]!, row.status!, s)).toBeNull()
    for (const lifecycle of ['running', 'succeeded']) {
      row.status!.state = lifecycle; row.status!.terminal = lifecycle === 'succeeded'
      expect(placementProblem(p.jobs[0]!, row.status!, s)).toBe('Burst placed on a different host')
    }
    for (const host of BURST_HOSTS) {
      row.status!.remote_host = host + '.example.invalid'
      expect(placementProblem(p.jobs[0]!, row.status!, s)).toBeNull()
    }
    for (const isolation of ISOLATIONS) {
      s.burstIsolation = isolation; s.mutex = 'burst'
      row.status!.exclusive = false
      expect(placementProblem(p.jobs[0]!, row.status!, s)).toBe('Burst exclusive placement not confirmed')
    }
  })

  test('resume requires the recorded exclusive alias; explicit merge uses that alias', async () => {
    const { root, commit, s, rows, calls, deps } = await completeDriverFixture()
    for (const isolation of ISOLATIONS) {
      s.burstIsolation = isolation
      for (const row of rows) {
        row.status!.exclusive = true
        row.status!.requested_host = isolation === 'exclusive-serial' || isolation === 'exclusive-parallel' ? null : BURST_HOSTS[0]
      }
      saveJson(join(root, 'jobs.json'), s)
      const saved = readFileSync(join(root, 'jobs.json'), 'utf8')
      const original = isolation
      for (const configured of ISOLATIONS) {
        calls.length = 0
        const result = await capturedDriver(root, () => runSchedLanes([commit, '--output', root, '--resume'], { ...deps, burstIsolation: configured }))
        expect(result.code).toBe(configured === original ? 0 : 2)
        expect(calls.includes('collect')).toBe(configured === original)
        expect(calls).not.toContain('submit'); expect(calls).not.toContain('wait')
        expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
      }
      expect((await capturedDriver(root, () => runSchedLanes(['merge', root], { ...deps, burstIsolation: BURST_ISOLATION }))).code).toBe(0)
      // Unfinished work stays resumable and never gets a final verdict.
      rows[0]!.status!.terminal = false; rows[0]!.status!.state = 'running'
      const pending = await capturedDriver(root, () => runSchedLanes(['merge', root], deps))
      expect(pending.code).toBe(2); expect(pending.stdout).toContain('SCHED-LANES INCOMPLETE')
      expect(existsSync(join(root, 'verdict.json'))).toBe(false)
      expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
      rows[0]!.status!.terminal = true; rows[0]!.status!.state = 'succeeded'
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)

  test.each(['short-name', 'fqdn', 'wrong-request', 'missing-request', 'wrong-remote', 'similar-prefix'])('%s remains consistent through resume, merge and proof merge', async placement => {
    const { root, commit, p, tree, treeHash, kitHash, archived } = await driverFixture()
    const s = { ...state(p), treeHash, kitHash, contexts: prepareContexts(tree, root, p) }, rows = evidence(p, root)
    s.jobs = Object.fromEntries(rows.map(e => [e.key, { phase: 'submitted' as const, id: e.id, host: BURST_HOSTS[0] }]))
    for (const row of rows) { row.status!.requested_host = BURST_HOSTS[0]; row.status!.remote_host = BURST_HOSTS[0] + '.ov-agent-farm.svc.cluster.local' }
    const status = rows[0]!.status!
    if (placement === 'short-name') status.remote_host = BURST_HOSTS[0]
    if (placement === 'wrong-request') status.requested_host = BURST_HOSTS[1]
    if (placement === 'missing-request') delete status.requested_host
    if (placement === 'wrong-remote') status.remote_host = BURST_HOSTS[1]
    if (placement === 'similar-prefix') status.remote_host = BURST_HOSTS[0] + '2.example.invalid'
    const good = placement === 'short-name' || placement === 'fqdn'
    const collab = collabFixture(root, p, archived.ci.CODEX_RELEASE)
    saveJson(join(root, 'jobs.json'), s)
    const saved = readFileSync(join(root, 'jobs.json'), 'utf8')
    const scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit() { throw new Error('must never resubmit') },
      async wait() { throw new Error('all jobs are terminal') },
      async status(id) { return rows.find(e => e.id === id)!.status! },
    }
    for (const mode of ['resume', 'merge', 'proof']) {
      const proof = mode === 'proof' ? await proofCommitFixture() : undefined
      const proofCommit = proof?.commit
      collab.m.commit = proofCommit ?? commit; collab.write()
      const output: string[] = [], write = spyOn(process.stdout, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true })
      let code: number
      try {
        code = await (proof?.driver.execute ?? execute)({ commit, output: root, parts: p.parts, resume: true, dryRun: false }, mode !== 'resume', { collab1Commit: proofCommit },
          { scheduler, burstIsolation: 'exclusive-per-host', collect: async () => rows })
      } finally { write.mockRestore() }
      const verdict = JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8'))
      expect(verdict.outcome).toBe(good ? 'PASS' : 'FAIL')
      expect(verdict.parts.bursts).toBe(good ? 'PASS' : 'FAIL')
      expect(code).toBe(good ? 0 : mode === 'resume' ? 2 : 1)
      expect(verdict.proofOnly).toBe(mode === 'proof')
      if (!good) expect(verdict.reasons).toContain(`${rows[0]!.key}: Burst placed on a different host`)
      expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
      assertNoLeak({ output, verdict: writtenFile(join(root, 'verdict.json')), report: writtenFile(join(root, 'report.md')) })
    }
  }, SLOW_DRIVER_CASE_TIMEOUT_MS)
})

test.each(['no submissions', 'terminal ordinary jobs', 'unreadable records', 'unreadable null', 'unreadable object', 'unreadable string'])('b.van list failures stay INCOMPLETE with --resume (%s)', async mode => {
  const f = await completeDriverFixture()
  if (mode !== 'terminal ordinary jobs') f.s.jobs = {}
  else delete f.s.jobs[f.p.jobs[0]!.key]
  f.deps.scheduler.list = async () => {
    if (mode.startsWith('unreadable ')) return { jobs: [], unreadable: mode === 'unreadable records'
      ? [{ id: 'jOTHER', error: 'private-record-error-bvan' }] : mode === 'unreadable null' ? null : mode === 'unreadable object' ? {} : 'invalid' }
    throw new Error('list unavailable')
  }
  saveJson(join(f.root, 'jobs.json'), f.s)
  const saved = readFileSync(join(f.root, 'jobs.json'), 'utf8')
  const result = await capturedDriver(f.root, () => execute({ commit: f.commit, output: f.root, parts: f.p.parts, resume: true, dryRun: false }, false, {}, f.deps))
  expect(result.code).toBe(2)
  expect(result.stdout).toContain('SCHED-LANES INCOMPLETE')
  expect(result.stdout).toContain('--resume')
  expect(result.stdout + result.stderr).not.toContain('private-record-error-bvan')
  expect(f.calls).not.toContain('submit'); expect(f.calls).not.toContain('collect')
  expect(readFileSync(join(f.root, 'jobs.json'), 'utf8')).toBe(saved)
  expect(existsSync(join(f.root, 'verdict.json'))).toBe(false)
})

test('driver concludes only terminal submissions; interrupted runs remain resumable without a merged verdict', async () => {
  const { root, commit, p, tree, treeHash, kitHash, archived } = await driverFixture()
  const contexts = prepareContexts(tree, root, p)
  for (const mode of ['running', 'intent', 'status-unavailable', 'merge-running', 'resume-error', 'terminal-error', 'build-failed', 'missing-collab', 'complete']) {
    const s = { ...state(p), treeHash, kitHash, contexts }, rows = evidence(p, root)
    s.jobs = Object.fromEntries(rows.map(e => [e.key, { phase: 'submitted' as const, id: e.id, host: BURST_HOSTS[0] }]))
    for (const row of rows) { row.status!.requested_host = BURST_HOSTS[0]; row.status!.remote_host = BURST_HOSTS[0] + '.ov-agent-farm.svc.cluster.local' }
    const first = rows[0]!
    if (['running', 'merge-running', 'resume-error', 'terminal-error'].includes(mode)) { first.status!.terminal = false; first.status!.state = 'running'; first.status!.exit_code = null }
    if (mode === 'intent') s.jobs[first.key] = { phase: 'submitting', host: BURST_HOSTS[0] }
    if (mode === 'resume-error') s.kitHash = 'different-kit'
    if (mode === 'build-failed') { first.status!.state = 'build-failed'; first.status!.build_exit_code = 22; first.status!.exit_code = null }
    rmSync(join(root, 'collab1'), { recursive: true, force: true })
    const collab = collabFixture(root, p, archived.ci.CODEX_RELEASE); collab.m.commit = commit; collab.write()
    if (mode === 'missing-collab') rmSync(join(root, 'collab1'), { recursive: true })
    saveJson(join(root, 'jobs.json'), s)
    const saved = readFileSync(join(root, 'jobs.json'), 'utf8')
    // An earlier kit's premature FAIL must not survive an INCOMPLETE result.
    writeFileSync(join(root, 'verdict.json'), '{}\n'); writeFileSync(join(root, 'report.md'), 'stale verdict\n')
    const scheduler: Scheduler = {
      async list() { return { jobs: [] } },
      async submit() { throw new Error('must never resubmit') },
      async status(id) { if (mode === 'status-unavailable') throw new Error(fakeToken('sk-ant-', 'status-failure')); return rows.find(e => e.id === id)!.status! },
      async wait() {
        if (mode === 'terminal-error') { first.status!.terminal = true; first.status!.state = 'succeeded'; first.status!.exit_code = 0 }
        throw new Error('Scheduler wait unavailable')
      },
    }
    let collections = 0, code: number
    const output: string[] = [], write = spyOn(process.stdout, 'write').mockImplementation(chunk => { output.push(String(chunk)); return true })
    try {
      code = await execute({ commit, output: root, parts: p.parts, resume: true, dryRun: false }, mode === 'merge-running', undefined,
        { scheduler, burstIsolation: 'exclusive-per-host', collect: async () => { collections++; return rows } })
    } finally { write.mockRestore() }
    const incomplete = ['running', 'intent', 'status-unavailable', 'merge-running', 'resume-error'].includes(mode)
    if (incomplete) {
      expect(code).toBe(2); expect(collections).toBe(0)
      expect(output).toHaveLength(1)
      expect(output[0]).toMatch(new RegExp(`^SCHED-LANES INCOMPLETE ${commit} [^\\n]+; resume with --resume\\n$`))
      expect(existsSync(join(root, 'verdict.json'))).toBe(false); expect(existsSync(join(root, 'report.md'))).toBe(false)
    } else {
      expect(code).toBe(mode === 'complete' ? 0 : mode === 'terminal-error' ? 2 : 1)
      expect(collections).toBe(1)
      expect(JSON.parse(readFileSync(join(root, 'verdict.json'), 'utf8')).outcome).toBe(mode === 'complete' ? 'PASS' : 'FAIL')
    }
    expect(readFileSync(join(root, 'jobs.json'), 'utf8')).toBe(saved)
    assertNoLeak({ output, state: writtenFile(join(root, 'jobs.json')), files: incomplete ? [] : [writtenFile(join(root, 'verdict.json')), writtenFile(join(root, 'report.md'))] })
  }
}, SLOW_DRIVER_CASE_TIMEOUT_MS)

describe('collab1 heavy failure diagnostics', () => {
  const pair = { site: 'container-create', withhold: 'discard-after-lease-close' } as const
  const records = [pair, { ...pair, login: 'config' }, trialFailure, { ...trialFailure, login: 'config' },
    { ...trialFailure, trial: 'none', outcome: 'fail' }] as const
  function failedHeavy(): CollabManifest {
    return { ...goodCollab.manifest!, outcome: 'FAIL', heavyExit: 1, exportHash: null,
      reason: 'untrusted remote error', heavySite: pair }
  }

  test.each([...MATRIX_FAILURE_SITES])('accepts only the fixed failure pair for site %s', site => {
    const manifest = checkedManifest(JSON.stringify({ ...failedHeavy(), heavySite: { site, withhold: 'none' } }))
    expect(manifest.heavySite).toEqual({ site, withhold: 'none' })
    assertNoLeak(manifest)
  })
  test.each([...MATRIX_WITHHOLD_PATHS])('accepts fixed withhold path %s on returned and rejected heavy runs', withhold => {
    for (const heavyExit of [1, null]) expect(checkedManifest(JSON.stringify({ ...failedHeavy(), heavyExit,
      heavySite: { site: pair.site, withhold } })).heavySite).toEqual({ site: pair.site, withhold })
  })

  test('login vocabulary matches the independent fourteen-label pin', () => {
    expect(CODEX_LOGIN_FAILURE_SITES).toEqual(expectedLoginSites)
  })

  test('every planned trial and closed outcome survives projection on a returned or rejected heavy run', () => {
    for (const trial of MATRIX_TRIAL_LABELS) {
      for (const outcome of MATRIX_TRIAL_OUTCOMES) {
        const heavySite = { ...trialFailure, trial, outcome }
        for (const heavyExit of [1, null]) {
          expect(checkedManifest(JSON.stringify({ ...failedHeavy(), heavyExit, heavySite })).heavySite).toEqual(heavySite)
        }
      }
    }
  })

  test.each(['turn-failed', 'bound', 'oracle', 'cscb', 'ad', 'lifecycle', 'cleanup'] as const)(
    'stop outcome %s colliding with a credential is suppressed before publication', outcome => {
      const failure = { ...trialFailure, outcome }
      expect(safeMatrixFailure(failure, [outcome])).toBeNull()
      expect(safeMatrixFailure(failure, [`outcome=${outcome}`])).toBeUndefined()
    })

  test('login suppression preserves safe trial fields and rechecks each part of the label', () => {
    const failure = { ...trialFailure, login: 'config' } as const
    expect(safeMatrixFailure(failure, ['config'])).toEqual(trialFailure)
    expect(matrixFailureLine(failure)).toBe('FAIL: real-agent-matrix: site=trials withhold=discard-after-lease-close login=config trial=ac15:2 outcome=approve-refused')
    for (const mask of ['ac15', '2', 'approve-refused', 'outcome', 'trial']) {
      expect(safeMatrixFailure(failure, [mask])).toBeNull()
    }
    for (const mask of ['ac15:2', 'ac15%3A2', '2 outcome=approve-refused', '"trial":"ac15:2"']) {
      expect(safeMatrixFailure(failure, [mask])).toBeUndefined()
    }
  })

  test.each(['{', '}', '[', ']', '"', ',', ':', ' ', '\n', '=', '(', ')', '/', ';'])(
    'a mask with only separator %j suppresses the diagnostic', separator => {
      const failure = { site: 'container-create', withhold: 'discard-after-lease-close', login: 'json-or-grant' } as const
      const result = safeMatrixFailure(failure, ['json-or-grant' + separator])
      expect(result).toBeUndefined()
      assertNoLeak(result)
    })

  test.each([
    ...expectedLoginSites.map(login => ({ ...pair, login })),
    ...(['turn-failed', 'bound', 'oracle', 'cscb', 'ad', 'lifecycle', 'cleanup'] as const).map(outcome => ({ ...trialFailure, outcome })),
  ])('preserves %j through manifest, collection and failed merge', async heavySite => {
    for (const heavyExit of [1, null]) expect(checkedManifest(JSON.stringify({ ...failedHeavy(), heavySite, heavyExit })).heavySite).toEqual(heavySite)
    const output = scratch(), p = plan(), calls: string[][] = []
    const manifest = await collectCollab({ async call(argv) {
      calls.push(argv); return { code: 0, text: JSON.stringify({ ...failedHeavy(), heavySite }) }
    } }, remoteDirectory(sha, '1234567890abcdef'), output)
    expect(manifest.heavySite).toEqual(heavySite)
    expect(calls.map(argv => argv[0])).toEqual(['ssh'])
    expect(readdirSync(join(output, 'collab1'))).toEqual(['manifest.json'])
    const collab = await readCollabEvidence(output, p, modules, repo)
    const detail = 'trial' in heavySite ? ` trial=ac15:2 outcome=${heavySite.outcome}` : ` login=${heavySite.login}`
    const problem = `collab1 runner/report failed or not run heavySite=${heavySite.site} withhold=${heavySite.withhold}${detail}`
    expect(collab.manifest!.heavySite).toEqual(heavySite)
    expect(collab.problems).toContain(problem)
    const verdict = mergeVerdict(output, p, evidence(p, output), modules, collab, identity(p))
    expect(verdict.outcome).toBe('FAIL')
    expect(verdict.parts.codex).toBe('FAIL')
    expect(verdict.reasons).toContain(problem)
    assertNoLeak({ manifest, collab, verdict, copied: writtenFile(join(output, 'collab1')) })
  })

  test.each(['legacy', 'null'] as const)('preserves %s manifests on PASS and FAIL', kind => {
    for (const input of [goodCollab.manifest!, failedHeavy()]) {
      const m = { ...input }
      if (kind === 'legacy') delete m.heavySite
      else m.heavySite = null
      const projected = checkedManifest(JSON.stringify(m))
      expect(projected.heavySite).toBe(kind === 'legacy' ? undefined : null)
      expect(Object.hasOwn(projected, 'heavySite')).toBe(kind !== 'legacy')
    }
  })

  const malformedPairs = [
    ['unknown site', { ...pair, site: 'unrecognized' }],
    ['unknown withhold', { ...pair, withhold: 'unrecognized' }],
    ['missing site', { withhold: 'none' }], ['missing withhold', { site: 'build' }],
    ['extra error', { ...pair, error: fakeToken(BOT_TOKEN_PREFIX, 'heavy-error') }],
    ['extra path', { ...pair, path: '/private/runner/output' }],
    ['site is an error', { ...pair, site: fakeToken(BOT_TOKEN_PREFIX, 'site') }],
    ['withhold is a value', { ...pair, withhold: fakeToken('', 'withhold') }],
    ['string', 'build'], ['array', [pair]], ['boolean', false], ['number', 0],
    ['nested site', { ...pair, site: { message: 'build' } }],
    ['unknown login', { ...pair, login: 'unrecognized' }],
    ['none login', { ...pair, login: 'none' }],
    ['null login', { ...pair, login: null }],
    ['number login', { ...pair, login: 1 }],
    ['array login', { ...pair, login: ['config'] }],
    ['login is a value', { ...pair, login: fakeToken(BOT_TOKEN_PREFIX, 'login') }],
    ['login is a path', { ...pair, login: '/private/login/config.toml' }],
    ['extra login detail', { ...pair, login: 'config', error: fakeToken(BOT_TOKEN_PREFIX, 'login-detail') }],
    ['trial on another site', { ...trialFailure, site: 'job-results' }],
    ['trial without outcome', { ...trialFailure, outcome: undefined }],
    ['outcome without trial', { ...trialFailure, trial: undefined }],
    ['unplanned criterion', { ...trialFailure, trial: 'ac23:1' }],
    ['unplanned ordinal', { ...trialFailure, trial: 'ac15:4' }],
    ['padded ordinal', { ...trialFailure, trial: 'ac15:02' }],
    ['trial with suffix', { ...trialFailure, trial: 'ac15:2\n' }],
    ['null trial', { ...trialFailure, trial: null }],
    ['array trial', { ...trialFailure, trial: ['ac15:2'] }],
    ['trial is a value', { ...trialFailure, trial: fakeToken('', 'trial') }],
    ['unknown trial outcome', { ...trialFailure, outcome: 'PASS' }],
    ['trial outcome is a value', { ...trialFailure, outcome: fakeToken('', 'outcome') }],
    ['null trial outcome', { ...trialFailure, outcome: null }],
    ['extra trial detail', { ...trialFailure, login: 'config', script: 'private' }],
  ] as const
  async function expectRawManifestRefusal(raw: string) {
    expect(() => checkedManifest(raw)).toThrow('collab1 manifest missing or malformed')
    const output = scratch(), calls: string[][] = []
    const error = await expectRejection(collectCollab({ async call(argv) {
      calls.push(argv); return { code: 0, text: raw }
    } }, remoteDirectory(sha, '1234567890abcdef'), output))
    assertNoLeak(error)
    expect(calls.map(argv => argv[0])).toEqual(['ssh'])
    expect(existsSync(join(output, 'collab1/manifest.json'))).toBe(false)
    mkdirSync(join(output, 'collab1'), { recursive: true })
    writeFileSync(join(output, 'collab1/manifest.json'), raw)
    const collab = await readCollabEvidence(output, plan(), modules, repo)
    assertNoLeak(collab)
    expect(collab.manifest).toBeUndefined()
    expect(collab.results).toEqual([])
    expect(collab.problems).toEqual(['collab1 part missing or invalid: collab1 manifest missing or malformed'])
    const p = plan(), verdict = mergeVerdict(output, p, evidence(p, output), modules, collab, identity(p))
    expect(verdict.parts.codex).toBe('FAIL')
    assertNoLeak(verdict)
  }

  test.each(duplicateCases)('rejects raw duplicate %s before collection or merge can trust its last value', async (name) => {
    const raw = duplicatedManifest(failedHeavy(), name)
    // Keep this control here: a last-value-only parser would otherwise accept it.
    expect(() => checkedManifest(JSON.stringify(JSON.parse(raw)))).not.toThrow()
    await expectRawManifestRefusal(raw)
  })
  test.each(malformedPairs)('refuses %s at parsing, collection and local merge without exposing it', async (_label, heavySite) => {
    await expectRawManifestRefusal(JSON.stringify({ ...failedHeavy(), heavySite }))
  })

  test.each([
    ['success', { outcome: 'PASS', heavyExit: 0, exportHash: 'a'.repeat(64) }],
    ['skipped lane', { laneExit: null }], ['failed lane', { laneExit: 1 }],
    ['uncertified lane', { reportExit: 1 }], ['successful heavy', { heavyExit: 0 }],
    ['other heavy exit', { heavyExit: 2 }], ['certified export', { exportHash: 'a'.repeat(64) }],
  ])('refuses a failure pair with %s', (_label, fields) => {
    for (const heavySite of records) {
      expect(() => checkedManifest(JSON.stringify({ ...failedHeavy(), ...fields, heavySite }))).toThrow('collab1 manifest identity differs')
    }
  })

  test.each([...records])('in-memory PASS with failure %j cannot bypass the manifest parser', heavySite => {
    const output = scratch(), p = plan(), rows = evidence(p, output)
    expect(mergeVerdict(output, p, rows, modules, goodCollab, identity(p)).outcome).toBe('PASS')
    const collab = { ...goodCollab, manifest: { ...goodCollab.manifest!, heavySite } }
    const verdict = mergeVerdict(output, p, rows, modules, collab, identity(p))
    expect(verdict.parts.codex).toBe('FAIL')
    expect(verdict.reasons).toContain('collab1 native Codex evidence missing or inconsistent')
  })

  test.each([...records])('collector retains safe labels without evidence; merge and operator FAIL outputs name them (%j)', async heavySite => {
    const output = scratch(), p = plan(), calls: string[][] = []
    const secret = fakeToken(BOT_TOKEN_PREFIX, 'remote-message')
    const raw = JSON.stringify({ ...failedHeavy(), heavySite, reason: secret, extra: secret })
    const m = await collectCollab({ async call(argv) { calls.push(argv); return { code: 0, text: raw } } },
      remoteDirectory(sha, '1234567890abcdef'), output)
    expect(m.heavySite).toEqual(heavySite)
    expect(calls.map(argv => argv[0])).toEqual(['ssh'])
    expect(readdirSync(join(output, 'collab1'))).toEqual(['manifest.json'])
    expect(readManifest(join(output, 'collab1'))).toEqual(m)
    assertNoLeak({ m, copied: writtenFile(join(output, 'collab1')) })
    const collab = await readCollabEvidence(output, p, modules, repo)
    const detail = `heavySite=${heavySite.site} withhold=${heavySite.withhold}`
      + ('login' in heavySite ? ` login=${heavySite.login}` : '')
      + ('trial' in heavySite ? ` trial=${heavySite.trial} outcome=${heavySite.outcome}` : '')
    expect(collab.problems).toContain('collab1 runner/report failed or not run ' + detail)
    const rows = evidence(p, output), verdict = mergeVerdict(output, p, rows, modules, collab, identity(p))
    expect(verdict.outcome).toBe('FAIL')
    const stdout = await checkedWriteVerdict(output, repo, p, verdict, rows, identity(p).packageSha256, collab)
    expect(stdout).toContain(detail)
    expect(readFileSync(join(output, 'report.md'), 'utf8')).toContain(detail)

    const operatorOutput = scratch(), tree = join(operatorOutput, 'collab1-upload/tree')
    cpSync(collabSource.repo, tree, { recursive: true })
    saveJson(join(operatorOutput, 'collab1-state.json'), { commit: collabSource.commit,
      remote: remoteDirectory(collabSource.commit, '1234567890abcdef'), phase: 'started', treeHash: treeDigest(tree) })
    const operator = await capturedDriver(operatorOutput, () => runCollabPart([collabSource.commit, '--output', operatorOutput, '--resume'], {
      async call(argv) { calls.push(argv); return { code: 0, text: JSON.stringify({ ...m, commit: collabSource.commit }) } },
    }, collabSource.repo))
    expect(operator.code).toBe(1)
    expect(operator.stdout).toContain('SCHED-LANES-COLLAB1 FAIL ')
    expect(operator.stdout).toContain(detail)
    if (!('login' in heavySite)) {
      expect(stdout).not.toContain(' login=')
      expect(operator.stdout).not.toContain(' login=')
    }
    expect(calls.map(argv => argv[0])).toEqual(['ssh', 'ssh'])
    assertNoLeak({ operator, copied: writtenFile(join(operatorOutput, 'collab1')) })
  })
})

describe('keyless collab1 and explicit proof merge', () => {
  test('remote child allowlist omits all GH_TOKEN prefixes without changing admission or its input', () => {
    const env = { HOME: '/fixture/home', PATH: '/fixture/bin', TMPDIR: '/fixture/old-tmp',
      GH_TOKEN_PERSONAL: fakeToken('', 'personal'), GH_TOKEN_WORK: fakeToken('', 'work'), GH_TOKEN_ANYTHING: fakeToken('', 'anything'), GH_TOKENOTHER: fakeToken('', 'prefix') }
    const before = { ...env }
    expect(() => requireKeylessEnvironment(env)).not.toThrow()
    const child = remoteChildEnvironment(env, '/fixture/run-tmp')
    expect(child).toEqual({ HOME: env.HOME, PATH: env.PATH, TMPDIR: '/fixture/run-tmp' })
    expect(Object.keys(env)).toEqual(Object.keys(before))
    expect(Object.keys(env).every(name => env[name as keyof typeof env] === before[name as keyof typeof before])).toBe(true)
    assertNoLeak(child)
  })

  test('Codex transport targets the replacement host', () => {
    expect(CODEX_HOST).toBe('gmahoney-test2')
    expect(sshArgs('true')).toEqual(['ssh', CODEX_HOST, 'true'])
  })

  const foreign = fakeToken('sk-', 'foreign-shape'), opaque = fakeToken('', 'foreign-value')
  const senderSamples: Record<string, [name: string, body: string]> = {
    'foreign token': ['log', foreign],
    'credential field': ['log', 'access_token=' + opaque],
    'encoded field': ['log', '%61ccess%5ftoken%3d' + opaque],
    'bearer': ['log', 'Bearer ' + opaque],
    'token filename': [foreign, 'ordinary'],
    'encoded token': ['log', foreign.replace('sk-', '%73%6b%2d')],
  }
  const remoteFailureMasks: Record<string, {
    value: string; late?: boolean; login?: boolean; silent?: boolean; site?: 'output-claim'; trials?: boolean
    expected: 'null' | 'omit' | 'required' | 'record'
  }> = {
    'matrix-mask-prior': { value: 'container-create', expected: 'null' },
    'matrix-mask-late': { value: 'container-create', late: true, expected: 'null' },
    'matrix-mask-fields': { value: 'container-create withhold=discard-after-lease-close', expected: 'omit' },
    'matrix-mask-json': { value: JSON.stringify({ heavySite: { site: 'container-create', withhold: 'discard-after-lease-close' } }), expected: 'omit' },
    'matrix-mask-pretty': { value: JSON.stringify({ heavySite: { site: 'container-create', withhold: 'discard-after-lease-close' } }, null, 2), expected: 'omit' },
    'matrix-mask-operator': { value: `SCHED-LANES-COLLAB1 FAIL ${sha} runner or setup failed (see collab1 manifest) heavySite=container-create withhold=discard-after-lease-close`, expected: 'omit' },
    'matrix-mask-login': { value: 'json-or-grant', login: true, expected: 'required' },
    'matrix-mask-trial-clear': { value: 'unrelatedControl9', trials: true, expected: 'record' },
    'matrix-mask-trial-late': { value: 'ac15', trials: true, late: true, expected: 'null' },
    'matrix-mask-trial-boundary': { value: 'ac15:2', trials: true, expected: 'omit' },
    'matrix-mask-outcome-late': { value: 'approve-refused', trials: true, late: true, expected: 'null' },
    'matrix-mask-login-field': { value: 'login=json-or-grant', login: true, expected: 'omit' },
    'matrix-mask-comma': { value: ',"heavySite":{"site":"output-claim"', site: 'output-claim', expected: 'omit' },
    'matrix-mask-neighbour': { value: '"exportHash":null,"heavySite":{', expected: 'omit' },
    'matrix-mask-joined': { value: 'login=json-or-grant; collab1 part missing or invalid', login: true, expected: 'omit' },
    'matrix-mask-semicolon': { value: 'json-or-grant;', login: true, expected: 'omit' },
    'matrix-mask-key': { value: 'heavySite', expected: 'omit' },
    'matrix-mask-silent-key': { value: 'heavySite', silent: true, expected: 'omit' },
    'matrix-mask-required-key': { value: 'site', expected: 'null' },
    'matrix-mask-encoded-comma': { value: '%2C%22heavySite%22', expected: 'omit' },
    'matrix-mask-clear': { value: 'boundaryControlNeverPresent7', login: true, expected: 'record' },
  }

  async function expectProjectedBoundary(raw: string, mask: string, expected: CollabManifest['heavySite']) {
    const senderHome = scratch(), remote = remoteDirectory(sha, '1234567890abcdef')
    mkdirSync(join(senderHome, remote), { recursive: true, mode: 0o700 })
    writeFileSync(join(senderHome, remote, 'manifest.json'), raw, { mode: 0o600 })
    const output = scratch(), calls: string[][] = []
    let wire = ''
    const collected = await collectCollab({ async call(argv) {
      calls.push(argv)
      const sender = runInFakeHome({ modulePath: join(repo, 'scripts/sched-lanes/collab1-remote.ts'),
        call: 'process.stdout.write(JSON.stringify(mod.exportManifest(input.remote)))', input: { remote },
        home: senderHome, cwd: senderHome, tools: [], timeoutMs: 3000 })
      expect(sender.observedHomedir).toBe(senderHome)
      assertNoLeak(sender)
      expect(sender.status).toBe(0)
      wire = sender.payloadStdout
      return { code: sender.status!, text: wire }
    } }, remote, output)
    expect(calls.map(argv => argv[0])).toEqual(['ssh'])
    expect(collected.heavySite).toEqual(expected)
    expect(Object.hasOwn(collected, 'heavySite')).toBe(expected !== undefined)
    const saved = readFileSync(join(output, 'collab1/manifest.json'), 'utf8')
    const p = plan(), collab = await readCollabEvidence(output, p, modules, repo)
    const verdict = mergeVerdict(output, p, evidence(p, output), modules, collab, identity(p))
    expect(verdict.outcome).toBe('FAIL')
    const joined = verdict.reasons.join('; ')
    for (const text of [raw, wire, saved, joined, collabFailureReason(collected.heavySite, 'operator')]) {
      expect(text).not.toContain(mask)
    }
    if (expected?.login) {
      expect(wire).toContain(',"heavySite":{')
      expect(saved).toContain('"heavySite": {')
      expect(joined).toContain('login=json-or-grant; collab1 part missing or invalid')
    }
    assertNoLeak({ collected, saved, wire, collab, verdict, output: writtenFile(output), calls })
  }

  test.each([
    ...['PASS', 'FAIL'].flatMap(outcome => Object.keys(senderSamples).map(kind => [outcome + ' ' + kind, CODEX_HOST, false] as const)),
    ['obsolete host', 'gmahoney-collab1', false],
    ['replacement host', 'gmahoney-test2', true],
    ['existing child guarantees', CODEX_HOST, true],
    ['login-shell cwd', CODEX_HOST, true],
    ['preflight cwd overlap', CODEX_HOST, false],
    ['clean two-shard pass', CODEX_HOST, true],
    ['failed gate', CODEX_HOST, false],
    ['rejected verdict', CODEX_HOST, false],
    ['late split path', CODEX_HOST, false],
    ['late encoded split path', CODEX_HOST, false],
    ['late encoded filename', CODEX_HOST, false],
    ['missing signal', CODEX_HOST, false],
    ['wrong report exit', CODEX_HOST, false],
    ['detector failure', CODEX_HOST, false],
    ['replaced verifier', CODEX_HOST, false],
    ['linked verifier', CODEX_HOST, false],
    ['stale runner', CODEX_HOST, false],
    ['lane-original', CODEX_HOST, false],
    ['heavy-original', CODEX_HOST, false],
    ['heavy-rotated', CODEX_HOST, false],
    ['heavy-current', CODEX_HOST, false],
    ['heavy-path', CODEX_HOST, false],
    ['matrix-false', CODEX_HOST, false],
    ['matrix-throws', CODEX_HOST, false],
    ['matrix-legacy', CODEX_HOST, false],
    ['matrix-malformed', CODEX_HOST, false],
    ['matrix-contradiction', CODEX_HOST, false],
    ['matrix-login', CODEX_HOST, false],
    ['matrix-bad-login', CODEX_HOST, false],
    ...Object.keys(remoteFailureMasks).map(scenario => [scenario, CODEX_HOST, false] as const),
    ['existing command log', CODEX_HOST, false],
    ['existing manifest temp', CODEX_HOST, false],
    ['config-symlink', CODEX_HOST, false],
    ['config-hardlink', CODEX_HOST, false],
    ['scan-first-symlink', CODEX_HOST, false],
    ['scan-first-hardlink', CODEX_HOST, false],
    ['scan-after-symlink', CODEX_HOST, false],
    ['scan-after-hardlink', CODEX_HOST, false],
    ['scan-after-regular', CODEX_HOST, false],
  ] as const)('remote admission and child isolation: %s with trap codex first on PATH', async (scenario, host, admitted) => {
    const root = scratch(), tree = join(root, 'tree'), scripts = join(tree, 'scripts'), bin = join(root, 'bin')
    mkdirSync(scripts, { recursive: true }); mkdirSync(bin)
    mkdirSync(join(tree, 'docker'))
    writeFileSync(join(tree, 'docker/Dockerfile.test'), 'FROM fixture-base\n')
    const kit = join(root, 'kit/base')
    mkdirSync(join(kit, 'docker'), { recursive: true })
    cpSync(join(repo, CODEX_INSTALLER), join(tree, CODEX_INSTALLER))
    if (scenario === 'linked verifier') symlinkSync(join(tree, CODEX_INSTALLER), join(kit, CODEX_INSTALLER))
    else if (scenario === 'replaced verifier') writeFileSync(join(kit, CODEX_INSTALLER), '# changed after upload\n')
    else cpSync(join(tree, CODEX_INSTALLER), join(kit, CODEX_INSTALLER))
    // Only runner modules and executable adapters are faked. Exercise the real
    // remote entry, admission, spawn environment and evidence export together.
    const home = scratch(), local = makeFakeCodexHome(scratch(), CODEX_MODEL, 'local')
    const remote = makeFakeCodexHome(home, CODEX_MODEL, 'remote')
    const sample = senderSamples[scenario.replace(/^(PASS|FAIL) /, '')], late = scenario.startsWith('late ')
    const failed = scenario.startsWith('FAIL ') || late || scenario === 'rejected verdict' ||
      scenario === 'failed gate' || scenario === 'missing signal' || scenario === 'wrong report exit'
    const realLane = failed || !!sample || scenario === 'clean two-shard pass'
    if (realLane) {
      writeFileSync(join(scripts, 'ci-verdict.ts'), 'export * from ' + JSON.stringify(join(repo, 'scripts/ci-verdict.ts')))
      const failure = scenario === 'rejected verdict' ? 'FAIL:synthetic-without-space' : gateFailureLine
      writeCollabLane(root, plan(), { imageId: laneImage, install: ci.CODEX_RELEASE }, failed ? failure : undefined)
    }
    let entry = repo
    if (scenario === 'detector failure') {
      entry = scratch()
      stageCollabKit(repo, entry)
      writeFileSync(join(entry, loginHelpers[2]), 'export function containsCredential() { return Promise.reject(new Error("unavailable")) }')
    }
    const privateDir = join(home, '.codex')
    mkdirSync(privateDir, { mode: 0o700 })
    cpSync(remote.auth, join(privateDir, 'auth.json'))
    cpSync(remote.config, join(privateDir, 'config.toml'))
    if (scenario === 'existing command log') {
      mkdirSync(join(root, 'logs'))
      writeFileSync(join(root, 'logs/install.log'), 'previous', { mode: 0o600 })
    }
    const pending = join(root, 'manifest.json.tmp')
    if (scenario === 'existing manifest temp') writeFileSync(pending, 'previous', { mode: 0o600 })
    const rotated = fakeCodexGrant('rotated'), probe = join(root, 'probe')
    if (late) {
      const value = 'records/' + rotated.json.tokens.refresh_token
      rotated.json.tokens.refresh_token = value
      rotated.bytes = Buffer.from(JSON.stringify(rotated.json))
      const name = scenario === 'late encoded filename' ? encodeURIComponent(value)
        : scenario === 'late encoded split path' ? value.replace('records/', '%72ecords/').replace('-refresh-', '%2Drefresh-') : value
      mkdirSync(resolve(probe, name, '..'), { recursive: true })
      writeFileSync(join(probe, name), 'ordinary')
    }
    if (sample) {
      mkdirSync(probe)
      writeFileSync(join(probe, sample[0]), sample[1])
    }
    const sampleHash = sample && treeDigest(probe)
    writeFileSync(join(privateDir, 'rotated'), rotated.bytes, { mode: 0o600 })
    writeFileSync(join(privateDir, 'current'), fakeCodexGrant('current').bytes, { mode: 0o600 })
    // Generate the three observed grants only under the remote user's private
    // home. No value or mask set is part of the copied kit or process argv.
    const operations = `
      import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      import { readCodexLogin } from ${JSON.stringify(join(repo, 'scripts/codex-login.ts'))}
      import { refuseLoginInBuildInputs } from ${JSON.stringify(join(repo, loginHelpers[0]))}
      const dir = join(process.env.HOME, '.codex'), path = join(dir, 'auth.json')
      const current = () => Object.values(readCodexLogin(path).json.tokens)
      const scenario = ${JSON.stringify(scenario)}
      const lane = ${JSON.stringify(join(root, 'lane'))}
      function checkAdmission(owner) {
        if (scenario !== 'login-shell cwd' && scenario !== 'preflight cwd overlap') return
        appendFileSync(${JSON.stringify(join(root, 'admission-cwds.jsonl'))}, JSON.stringify({ owner, cwd: process.cwd() }) + '\\n')
        const checked = refuseLoginInBuildInputs(dir, [process.cwd(), ${JSON.stringify(tree)}])
        if (!checked.ok) throw new Error(checked.reason)
      }
    `
    writeFileSync(join(scripts, 'ci-run.ts'), operations + `
      export * from ${JSON.stringify(join(repo, 'scripts/ci-run.ts'))}
      import { secretScan as scan } from ${JSON.stringify(join(repo, 'scripts/ci-run.ts'))}
      import { symlinkSync, linkSync } from 'node:fs'
      export function secretScan(source, values, skip, log) {
        if (scenario.startsWith('scan-')) {
          // Swap after export eligibility, before the real scan uses the
          // remote writer. A second link on the result forces a diagnostic.
          if (scenario.startsWith('scan-after-')) {
            log('first')
            renameSync(log.path, log.path + '.saved')
          }
          if (scenario.endsWith('symlink')) symlinkSync(path, log.path)
          else if (scenario.endsWith('hardlink')) linkSync(path, log.path)
          else writeFileSync(log.path, 'replacement', { mode: 0o600 })
          linkSync(join(source, 'results.json'), join(dir, 'unreadable'))
        }
        return scan(source, values, skip, log)
      }
      export const validateRun = () => ({ ok: true })
      export const baseImageNameOf = () => ({ ok: true, name: 'fixture-base' })
      export const runDirPath = () => lane
      export const openLockFile = () => { throw new Error('unexpected real lock') }
      export const createRealRunnerDeps = () => ({})
      ${realLane ? '' : 'export const parseResults = JSON.parse'}
      export function main([runId, ...args], deps) {
        checkAdmission('ci.main')
        if (Object.keys(deps.env).sort().join() !== 'HOME,PATH,TMPDIR') throw new Error()
        const first = current()
        deps.retainCodexSecrets(first)
        renameSync(join(dir, 'rotated'), path)
        deps.retainCodexSecrets(current())
        if (${realLane}) {
          if (${failed} && scenario !== 'missing signal') deps.onCodexTestFailure()
          if (${failed && (!!sample || late)}) renameSync(join(lane, '../probe'), join(lane, 'snapshot'))
          return 0
        }
        mkdirSync(lane)
        writeFileSync(join(lane, 'results.json'), JSON.stringify({ ok: true, value: {
          failures: [], cleanupFailures: [], codexModel: ${JSON.stringify(CODEX_MODEL)}, args, runId } }))
        if (scenario === 'lane-original') writeFileSync(join(lane, 'unsafe'), first[0])
        if (scenario.startsWith('config-')) {
          const file = join(dir, 'config.toml')
          renameSync(file, file + '.old')
          const alias = scenario === 'config-symlink' ? symlinkSync : linkSync
          alias(path, file)
        }
        return 0
      }
    `)
    writeFileSync(join(scripts, 'codex-login.ts'), `
      export * from ${JSON.stringify(join(repo, 'scripts/codex-login.ts'))}
      // Distinguish refusal before the read from a later TOML parse failure.
      import { realCodexLoginDeps as real } from ${JSON.stringify(join(repo, 'scripts/codex-login.ts'))}
      import { assertNoLeak } from ${JSON.stringify(join(repo, 'tests/test-helpers/credentials.ts'))}
      import { writeFileSync } from 'node:fs'
      export function realCodexLoginDeps(openLock) {
        const deps = real(openLock)
        return { ...deps, readConfig(path) {
          try { return deps.readConfig(path) } catch (error) {
            assertNoLeak(error)
            writeFileSync(path + '.refusal', error.message)
            throw error
          }
        } }
      }
      export const CODEX_VERSION = ${JSON.stringify(scenario === 'stale runner' ? '0.0.1' : codex.CODEX_VERSION)}
    `)
    writeFileSync(join(scripts, 'real-agent-matrix.ts'), operations + `
      export function assertCodexJobLog() {}
      export function runMatrix(options, io) {
        checkAdmission('matrix.runMatrix')
        if (scenario.startsWith('config-')) writeFileSync(join(dir, 'heavy-started'), '')
        if (!options.codexOnly || options.planOnly || Object.keys(io.env).sort().join() !== 'HOME,PATH,TMPDIR') throw new Error()
        const previous = [...io.priorSecrets]
        const rotated = current()
        if (!rotated.every(token => io.priorSecrets.has(token)) || previous.length < 6) throw new Error()
        renameSync(join(dir, 'current'), path)
        io.retainSecrets(current())
        mkdirSync(options.output)
        if (${!!sample}) renameSync(join(lane, '../probe'), join(options.output, 'snapshot'))
        const leak = { 'heavy-original': previous[0], 'heavy-rotated': rotated[1], 'heavy-current': current()[2] }[scenario]
        writeFileSync(join(options.output, scenario === 'heavy-path' ? current()[0] : 'run.log'), leak ?? 'safe')
        const collision = ${JSON.stringify(remoteFailureMasks[scenario] ?? null)}
        if (collision) {
          if (!collision.late) {
            io.retainSecrets([collision.value])
            if (!io.priorSecrets.has(collision.value)) throw new Error('prior generation was not retained')
          }
          if (collision.trials) io.onFailure(${JSON.stringify(trialFailure)})
          else if (!collision.silent) io.onFailure({ site: collision.site ?? 'container-create', withhold: 'discard-after-lease-close',
            ...(collision.login ? { login: 'json-or-grant' } : {}) })
          if (collision.late) io.retainSecrets([collision.value])
          return false
        }
        if (scenario.startsWith('matrix-')) {
          if (scenario !== 'matrix-legacy') io.onFailure({ site: 'container-create', withhold: 'discard-after-lease-close',
            ...(scenario === 'matrix-malformed' ? { error: current()[0] }
              : scenario === 'matrix-login' ? { login: 'config' }
              : scenario === 'matrix-bad-login' ? { login: current()[0] } : {}) })
          if (scenario === 'matrix-false') io.onFailure({ site: 'lease-close', withhold: 'none' })
          if (scenario === 'matrix-login') io.onFailure({ site: 'lease-close', withhold: 'none', login: 'mode' })
          if (scenario === 'matrix-throws') throw new Error(current()[0])
          return scenario === 'matrix-contradiction'
        }
        return true
      }
    `)
    const callsFile = join(root, 'child-calls.jsonl')
    const adapter = `#!${process.execPath}
      import { appendFileSync } from 'node:fs'
      const args = process.argv.slice(2)
      appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ tool: process.argv[1].split('/').pop(), args, names: Object.keys(process.env) }) + '\\n')
      if (${realLane} && args[0] === 'scripts/ci-verdict.ts') {
        const reader = await import(${JSON.stringify(join(scripts, 'ci-verdict.ts'))})
        const files = reader.readReportFiles(reader.createRealRunFileDeps(), ${JSON.stringify(join(root, 'lane'))}, args.slice(5))
        const report = reader.decideReport({ files, judgement: reader.judgeVerdict(args.slice(5), files.verdict),
          grace: { kind: 'none' }, runnerPid: null, pidArgument: '-' }, reader.secretMask([]))
        console.log(report.lines.join('\\n'))
        process.exit(${scenario === 'wrong report exit'} ? 3 : report.exitCode)
      }
      process.exit(args[0] === 'scripts/ci-verdict.ts' ? 3 : 0)
    `
    for (const tool of ['bun', 'docker', 'codex']) writeFileSync(join(bin, tool), adapter, { mode: 0o755 })
    const bootstrap = join(root, 'remote-bootstrap.ts')
    writeFileSync(bootstrap, `
      import { mock, spyOn } from 'bun:test'
      import * as os from 'node:os'
      const [modulePath, root, host, commit, model] = process.argv.slice(2)
      mock.module('node:os', () => ({ ...os, hostname: () => host }))
      // Leave the actual cwd unsafe to test preflight independently of chdir.
      if (${scenario === 'preflight cwd overlap'}) spyOn(process, 'chdir').mockImplementation(() => {})
      process.argv = [process.execPath, modulePath, root, commit, model, 'scripts/ci-run.ts', '20261206t000000z-slcodex1']
      const { remoteMain } = await import(modulePath)
      try { await remoteMain(root, commit, model) } catch (error) {
        const { assertNoLeak } = await import(${JSON.stringify(join(repo, 'tests/test-helpers/credentials.ts'))})
        assertNoLeak(error)
        if (error.code !== 'EEXIST' || error.path !== root + '/manifest.json.tmp') throw error
        process.exit(73)
      }
    `)
    const child = runInFakeHome({
      scriptPath: bootstrap, args: [join(entry, 'scripts/sched-lanes/collab1-remote.ts'), root, host, sha, CODEX_MODEL],
      home, cwd: scenario === 'login-shell cwd' || scenario === 'preflight cwd overlap' ? home : root,
      tools: [], pathDirs: [bin], timeoutMs: 3000, env: {
        GH_TOKEN_PERSONAL: fakeToken('', 'personal'), GH_TOKEN_WORK: fakeToken('', 'work'), GH_TOKEN_ANYTHING: fakeToken('', 'anything'), GH_TOKENOTHER: fakeToken('', 'prefix'),
      },
    })
    expect(child.observedHomedir).toBe(home)
    assertNoLeak(child)
    const manifestFile = join(root, 'manifest.json'), scanLog = join(root, 'export-scan.log')
    // The scan-* fixtures replace the diagnostic path with a private input or a decoy.
    assertNoLeak({ logs: writtenFile(join(root, 'logs')),
      scan: !scenario.startsWith('scan-') && existsSync(scanLog) ? writtenFile(scanLog) : undefined })
    if (scenario === 'existing manifest temp') {
      expect(child.status).toBe(73)
      expect(readFileSync(pending, 'utf8')).toBe('previous')
      expect(existsSync(manifestFile)).toBe(false)
      assertNoLeak({ calls: writtenFile(callsFile), evidence: writtenFile(join(root, 'evidence')) })
      return
    }
    expect(child.status).toBe(0)
    expect(existsSync(pending)).toBe(false)
    expect(lstatSync(manifestFile).mode & 0o777).toBe(0o600)
    // JSON parsing would discard a leaked value shadowed by a duplicate key.
    assertNoLeak({ manifest: writtenFile(manifestFile), calls: existsSync(callsFile) ? writtenFile(callsFile) : undefined,
      evidence: !sample && existsSync(join(root, 'evidence')) ? writtenFile(join(root, 'evidence')) : undefined })
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
    const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { tool: string; args: string[]; names: string[] }) : []
    assertNoLeak({ manifest, calls })
    expect(manifest.hostname).toBe(host)
    expect(manifest.outcome).toBe(admitted ? 'PASS' : 'FAIL')
    if (scenario === 'login-shell cwd') {
      const admissions = readFileSync(join(root, 'admission-cwds.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      assertNoLeak(admissions)
      expect(admissions).toEqual([{ owner: 'ci.main', cwd: tree }, { owner: 'matrix.runMatrix', cwd: tree }])
    }
    if (scenario === 'preflight cwd overlap') {
      expect(manifest).toMatchObject({ laneExit: null, reportExit: null, heavyExit: null, exportHash: null,
        reason: remoteFailureReason(new Error('Codex login home must be separate from all build inputs.')) })
      expect(calls).toEqual([])
      expect(readdirSync(join(root, 'logs'))).toEqual([])
      expect(existsSync(join(root, 'admission-cwds.jsonl'))).toBe(false)
    }
    expect(readFileSync(local.auth).equals(fakeCodexGrant('local').bytes)).toBe(true)
    if (failed || sample || scenario === 'detector failure') {
      const certified = scenario === 'failed gate', heavy = !!sample && !failed
      const reportExit = scenario === 'wrong report exit' || heavy ? 3
        : certified || scenario === 'rejected verdict' || sample ? 1 : null
      const files = join(root, 'evidence')
      if (scenario === 'rejected verdict') expect(readFileSync(join(root, 'logs/lane-report.log'), 'utf8').split('\n')[0]).toBe(RUNNER_DIED_TEXT)
      expect(manifest).toMatchObject({ laneExit: 0, reportExit, heavyExit: heavy ? 0 : null,
        reason: certified ? failedGate.reason : loginWithheld, exportHash: certified ? treeDigest(files) : null })
      expect(calls.map(c => c.args[0])).toEqual(['install', 'build', ...(reportExit === null ? [] : ['scripts/ci-verdict.ts'])])
      expect(readFileSync(join(privateDir, 'auth.json')).equals(heavy ? fakeCodexGrant('current').bytes : rotated.bytes)).toBe(true)
      expect(existsSync(join(root, 'tmp/heavy'))).toBe(heavy)
      const output = scratch(), transfers: string[][] = []
      const collected = await collectCollab({ async call(argv) {
        transfers.push(argv)
        if (argv[0] === 'scp') cpSync(files, argv.at(-1)!, { recursive: true })
        return { code: 0, text: JSON.stringify(manifest) }
      } }, remoteDirectory(sha, '1234567890abcdef'), output)
      assertNoLeak({ collected, transfers, output: writtenFile(output) })
      expect(collected).toEqual(manifest)
      expect(transfers.map(argv => argv[0])).toEqual(certified ? ['ssh', 'scp'] : ['ssh'])
      expect(readdirSync(join(output, 'collab1')).sort()).toEqual(certified ? ['evidence', 'manifest.json'] : ['manifest.json'])
      if (sample) {
        // Only the exact planted input may carry a sentinel in private staging.
        // Check it separately after collection, then scan every remaining byte.
        const snapshot = join(files, heavy ? 'heavy' : 'lane', 'snapshot')
        expect(treeDigest(snapshot)).toBe(sampleHash)
        renameSync(snapshot, probe)
        assertNoLeak(writtenFile(files))
      }
      if (late) {
        const snapshot = join(root, 'lane/snapshot'), value = rotated.json.tokens.refresh_token
        expectGateRefusal(() => assertExportableEvidence(snapshot, new Set([value])), 'credential path refused in evidence')
        expect(scanCopiedFiles(snapshot, scrubDiagnosticText)).toBe(false)
        expect(scanCopiedFiles(snapshot, text => scrubDiagnosticText(text, { FIXTURE_TOKEN: value }))).toBe(true)
      }
      if (certified) {
        const copy = join(output, 'collab1/evidence')
        expect(readdirSync(copy).sort()).toEqual(['lane', 'logs'])
        expect(readFileSync(join(copy, 'logs/lane-report.log'), 'utf8')).toContain(gateFailureLine)
        expect(laneFrom(output).failures).toEqual([{ shard: 1, line: gateFailureLine }])
        const expectFailedMerge = async (...problems: string[]) => {
          const merged = await readCollabEvidence(output, plan(), modules, repo)
          assertNoLeak({ merged, output: writtenFile(output) })
          expect(merged.problems).toEqual(['collab1 runner/report failed or not run', ...problems])
          expect(merged.native).toBeUndefined()
          expect(merged.results).toEqual([])
        }
        await expectFailedMerge()
        // Keep the Docker argument array valid and change only the first login bind source.
        const log = join(copy, 'lane', ci.RUNNER_LOG_FILE_NAME), raw = readFileSync(log, 'utf8')
        const bind = '/.codex/auth.json,target=/run/codex-login/auth.json'
        expect(raw).toContain(bind)
        writeFileSync(log, raw.replace(bind, '/%2561ccess%255Ftoken%253Dopaque' + bind))
        await expectFailedMerge('collab1 part missing or invalid: collab1 evidence missing or changed')
        saveJson(join(output, 'collab1/manifest.json'), { ...collected, exportHash: treeDigest(copy) })
        await expectFailedMerge('collab1 copied evidence failed existing secret scanner')
      }
    } else if (scenario === 'existing command log') {
      expect(calls).toEqual([])
      expect(readFileSync(join(root, 'logs/install.log'), 'utf8')).toBe('previous')
      expect(manifest.exportHash).toBeNull()
    } else if (scenario.startsWith('config-')) {
      const refusal = join(privateDir, 'config.toml.refusal')
      expect(existsSync(refusal)).toBe(true)
      assertNoLeak(writtenFile(refusal))
      expect(readFileSync(refusal, 'utf8')).toBe('Codex config key projection is unavailable')
      expect(manifest).toMatchObject({ laneExit: 0, reportExit: 3, heavyExit: null, exportHash: null,
        reason: loginWithheld })
      expect(existsSync(join(privateDir, 'heavy-started'))).toBe(false)
      expect(readFileSync(join(privateDir, 'auth.json')).equals(fakeCodexGrant('rotated').bytes)).toBe(true)
    } else if (scenario.startsWith('scan-')) {
      expect(manifest).toMatchObject({ laneExit: 0, reportExit: null, heavyExit: null, exportHash: null })
      expect(manifest.reason).toContain('evidence withheld')
      expect(readdirSync(join(root, 'evidence'))).toEqual([])
      expect(statSync(join(privateDir, 'unreadable')).nlink).toBe(2)
      expect(readFileSync(join(privateDir, 'auth.json')).equals(fakeCodexGrant('rotated').bytes)).toBe(true)
      if (scenario.endsWith('regular')) expect(readFileSync(scanLog, 'utf8')).toBe('replacement')
      if (scenario.startsWith('scan-after-')) {
        assertNoLeak(writtenFile(scanLog + '.saved'))
        expect(readFileSync(scanLog + '.saved', 'utf8')).toBe('first\n')
      }
    } else if (remoteFailureMasks[scenario]) {
      const row = remoteFailureMasks[scenario]!
      const expected: CollabManifest['heavySite'] = row.expected === 'omit' ? undefined : row.expected === 'null' ? null
        : row.trials ? trialFailure : { site: row.site ?? 'container-create', withhold: 'discard-after-lease-close',
          ...(row.expected === 'record' && row.login ? { login: 'json-or-grant' } : {}) }
      expect(manifest).toMatchObject({ outcome: 'FAIL', laneExit: 0, reportExit: 3, heavyExit: 1, exportHash: null })
      expect(manifest.heavySite).toEqual(expected)
      expect(Object.hasOwn(manifest, 'heavySite')).toBe(row.expected !== 'omit')
      expect(existsSync(join(root, 'evidence/heavy'))).toBe(false)
      await expectProjectedBoundary(readFileSync(manifestFile, 'utf8'), row.value, expected)
    } else if (scenario.startsWith('matrix-')) {
      const absent = scenario === 'matrix-legacy' || scenario === 'matrix-malformed' || scenario === 'matrix-bad-login'
      expect(manifest).toMatchObject({ outcome: 'FAIL', laneExit: 0, reportExit: 3, exportHash: null,
        heavyExit: scenario === 'matrix-throws' || scenario === 'matrix-malformed' || scenario === 'matrix-bad-login' ? null : scenario === 'matrix-contradiction' ? 0 : 1,
        heavySite: absent ? null : { site: 'container-create', withhold: 'discard-after-lease-close',
          ...(scenario === 'matrix-login' ? { login: 'config' } : {}) } })
      expect(manifest.reason).toBe(loginWithheld)
      expect(existsSync(join(root, 'evidence/heavy'))).toBe(false)
      if (scenario === 'matrix-contradiction') expect(() => checkedManifest(JSON.stringify(manifest))).toThrow('collab1 manifest identity differs')
      else expect(checkedManifest(JSON.stringify(manifest)).heavySite).toEqual(manifest.heavySite)
    } else if (scenario.startsWith('heavy-') || scenario === 'lane-original') {
      expect(manifest.exportHash).toBeNull()
      expect(manifest.reason).toContain('evidence withheld')
      expect(manifest.laneExit).toBe(0)
      expect(manifest.heavyExit).toBe(scenario === 'lane-original' ? null : 0)
      expect(existsSync(join(root, 'evidence', scenario === 'lane-original' ? 'lane' : 'heavy'))).toBe(false)
      expect(calls.some(call => call.tool === 'codex')).toBe(false)
    } else if (!admitted) {
      expect(calls.map(call => [call.tool, call.args[0]])).toEqual(scenario === 'stale runner' ? [['bun', 'install']] : [])
    } else {
      expect(manifest.heavySite).toBeNull()
      expect(calls.map(call => [call.tool, call.args[0]])).toEqual([
        ['bun', 'install'], ['docker', 'build'], ['bun', 'scripts/ci-verdict.ts'],
      ])
      for (const call of calls) expect(call.names.filter(name => /^(?:GH_TOKEN|(?:CI_)?(?:ANTHROPIC|OPENAI)_)/.test(name))).toEqual([])
      expect(lstatSync(join(root, 'evidence')).mode & 0o777).toBe(0o700)
      expect(readFileSync(join(root, 'evidence/lane/results.json'))).toEqual(readFileSync(join(root, 'lane/results.json')))
      const lane = JSON.parse(readFileSync(join(root, 'evidence/lane/results.json'), 'utf8'))
      expect(realLane ? lane.invocation.args : lane.value.args).toEqual(CODEX_CI_ARGS)
      if (realLane) expect(manifest).toMatchObject({ laneExit: 0, reportExit: 3, heavyExit: 0 })
      expect(readFileSync(join(privateDir, 'auth.json')).equals(fakeCodexGrant('current').bytes)).toBe(true)
      expect(manifest.exportHash).toBe(treeDigest(join(root, 'evidence')))
      expect(calls.find(call => call.args[0] === 'scripts/ci-verdict.ts')!.args.slice(5)).toEqual(CODEX_CI_ARGS)
      expect(calls.some(call => call.tool === 'codex')).toBe(false)
    }
  })

  test('remote guard refuses every forbidden family member, even empty, without exposing values', () => {
    expect(() => requireKeylessEnvironment({ HOME: '/fixture/home', PATH: '/fixture/bin' })).not.toThrow()
    for (const name of ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_MODEL', 'CI_ANTHROPIC_FUTURE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CI_OPENAI_API_KEY', 'OPENAI_FUTURE', 'GH_TOKEN']) {
      for (const value of ['', fakeToken('sk-ant-', 'remote-refusal')]) {
        let caught: unknown
        try { requireKeylessEnvironment({ [name]: value }) } catch (error) { caught = error }
        expect(caught).toBeInstanceOf(Error)
        expect((caught as Error).message).toBe('collab1 requires all CI_ANTHROPIC_*, ANTHROPIC_*, CI_OPENAI_*, OPENAI_* and GH_TOKEN variables unset')
        assertNoLeak(caught)
        if (value) expect(() => assertNoLeak(new Error((caught as Error).message + value))).toThrow()
      }
    }
  })

  const other = 'b'.repeat(40)
  function readObject(changed?: string, missing = false): Parameters<typeof proveCollabCommit>[4] {
    return argv => {
      expect(argv.slice(0, 5)).toEqual(['git', '-C', repo, 'rev-parse', '--verify'])
      const object = argv.at(-1)!
      if (object.endsWith('^{commit}')) return Buffer.from(object.slice(0, 40) + '\n')
      const path = object.slice(41)
      expect(COLLAB_PROOF_PATHS.some(expected => expected === path)).toBe(true)
      if (missing && path === changed) throw new Error('git rev-parse failed')
      return Buffer.from((path === changed && object.startsWith(other) ? 'd' : 'c').repeat(40) + '\n')
    }
  }

  test('only merge accepts the proof option with a full SHA; changed or absent test inputs refuse', () => {
    expect(parseMergeArgs(['merge', '/tmp/evidence'])).toEqual({ output: '/tmp/evidence' })
    expect(parseMergeArgs(['merge', '/tmp/evidence', '--collab1-commit', other])).toEqual({ output: '/tmp/evidence', collab1Commit: other })
    for (const args of [['merge'], ['merge', '/tmp/evidence', '--collab1-commit', 'HEAD'], ['merge', '/tmp/evidence', '--collab1-commit', other, '--resume']]) expect(() => parseMergeArgs(args)).toThrow()
    expect(() => parseArgs([sha, '--output', '/tmp/evidence', '--collab1-commit', other])).toThrow()
    expect(COLLAB_PROOF_PATHS).toContain(CODEX_INSTALLER)
    expect(COLLAB_PROOF_PATHS).toContain(CODEX_JOB)
    for (const required of [...loginHelpers, strictNames, authProof, 'ci-live/lib/redact.ts', 'scripts/codex-login.ts', 'tests/runner.sh', 'docker/entrypoint.sh'] as const) expect(COLLAB_PROOF_PATHS).toContain(required)
    for (const path of COLLAB_PROOF_PATHS) {
      let mismatch: unknown
      try { proveCollabCommit(repo, sha, other, scratch(), readObject(path)) } catch (error) { mismatch = error }
      assertNoLeak(mismatch)
      expect(planApi.planningRefusalReason(mismatch)).toBe(`collab1 proof tests differ: ${path}`)
      expect(() => proveCollabCommit(repo, sha, other, scratch(), readObject(path, true))).toThrow()
    }
  })

  test('normal merge requires one commit; explicit proof admits equal tests and records both commits and hashes', async () => {
    const output = scratch(), p = plan(), { m, write } = collabFixture(output, p), e = evidence(p, output)
    let checked = await readCollabEvidence(output, p, modules, repo)
    expect(mergeVerdict(output, p, e, modules, checked, identity(p)).outcome).toBe('PASS')
    await checkedWriteVerdict(output, repo, p, mergeVerdict(output, p, e, modules, checked, identity(p)), e, 'c'.repeat(64), checked)
    expect(JSON.parse(readFileSync(join(output, 'verdict.json'), 'utf8')).proofOnly).toBe(false)
    m.commit = other; write()
    checked = await readCollabEvidence(output, p, modules, repo)
    expect(checked.problems).toContain('collab1 part missing or invalid: collab1 identity/model differs')
    expect(mergeVerdict(output, p, e, modules, checked, identity(p)).outcome).toBe('FAIL')
    const proof = proveCollabCommit(repo, sha, other, output, readObject())
    checked = await readCollabEvidence(output, p, modules, repo, proof)
    expect(checked.problems).toEqual([])
    const verdict = mergeVerdict(output, p, e, modules, checked, identity(p))
    expect(verdict.outcome).toBe('PASS')
    await checkedWriteVerdict(output, repo, p, verdict, e, 'c'.repeat(64), checked)
    const recorded = JSON.parse(readFileSync(join(output, 'verdict.json'), 'utf8'))
    expect(recorded.proofOnly).toBe(true)
    expect(recorded.collab1.proof).toEqual({ schedulerCommit: sha, collab1Commit: other, objects: COLLAB_PROOF_PATHS.map(path => ({ path, scheduler: 'c'.repeat(40), collab1: 'c'.repeat(40) })) })
    expect(recorded.collab1.manifest.commit).toBe(other)
    expect(recorded.collab1.native).toEqual(checked.native)
    expect(JSON.parse(readFileSync(join(output, 'job-codex.json'), 'utf8'))).toMatchObject({
      commit: other, version: codex.CODEX_VERSION, codexNative: checked.native!.heavy, results: checked.results,
    })
    expect(readFileSync(join(output, 'report.md'), 'utf8')).toContain('This is not a release gate.')
    m.commit = 'e'.repeat(40); write()
    expect((await readCollabEvidence(output, p, modules, repo, proof)).problems.length).toBeGreaterThan(0)
  })
})


describe('burst retained integrity', () => {
  test('low-level retained reader still rejects cross-job fingerprints, canaries and duplicate expected identities', () => {
    // The planner now refuses multiple batches. Keep the reader's independent
    // cross-job defenses exercised with two synthetic evidence assignments.
    const p = plan(), batch = p.jobs[0]!, first = { ...batch, scripts: batch.scripts.slice(0, 2) }
    const second = { ...batch, key: 'evidence-peer', scripts: [batch.scripts[0]!, ...batch.scripts.slice(2)] }
    p.jobs = [first, second, ...p.jobs.slice(1)]
    const output = scratch(), expected = identity(p)
    evidence(p, output)
    expect(burstIntegrityProblems(output, p, modules, expected)).toEqual([])
    const fingerprint = join(output, 'jobs', first.key, 'out/runner/shard-1/dependency-fingerprint.txt')
    const originalFingerprint = readFileSync(fingerprint)
    writeFileSync(fingerprint, 'e'.repeat(64) + '\n')
    expect(burstIntegrityProblems(output, p, modules, expected)).toContain('bursts: dependency-set failed')
    writeFileSync(fingerprint, originalFingerprint)
    expect(burstIntegrityProblems(output, p, modules, expected)).toEqual([])
    const path = join(output, 'jobs', first.key, 'out/runner/shard-1', first.scripts[0]! + '.log')
    writeFileSync(path, expected.canaries[second.key]!)
    expect(burstIntegrityProblems(output, p, modules, expected).length).toBeGreaterThan(0)
    writeFileSync(path, 'script passed\n')
    expected.canaries[second.key] = expected.canaries[first.key]!
    expect(burstIntegrityProblems(output, p, modules, expected)).toEqual(['burst integrity: missing, invalid or duplicate expected package/canary identity'])
  })
  test('one batch admits a well-formed dependency fingerprint without an expected-value or peer oracle', () => {
    const p = plan(), output = scratch(), rows = evidence(p, output), expected = identity(p)
    expect(p.jobs.filter(job => job.part === 'bursts')).toHaveLength(1)
    expect(mergeVerdict(output, p, rows, modules, goodCollab, expected).outcome).toBe('PASS')
    const fingerprint = join(output, 'jobs', p.jobs[0]!.key, 'out/runner/shard-1/dependency-fingerprint.txt')
    writeFileSync(fingerprint, 'e'.repeat(64) + '\n')
    expect(burstIntegrityProblems(output, p, modules, expected)).toEqual([])
    expect(mergeVerdict(output, p, rows, modules, goodCollab, expected).outcome).toBe('PASS')
  })
  test('records are required independently of successful scheduler and lane summaries', () => {
    const mutations: ((dir: string, output: string, p: Plan) => void)[] = []
    for (const name of ['canary.txt', 'package.sha256', 'dependency-fingerprint.txt']) {
      mutations.push(dir => rmSync(join(dir, name)))
      for (const bad of ['invalid\n', 'A'.repeat(name === 'canary.txt' ? 32 : 64) + '\n', 'a'.repeat(name === 'canary.txt' ? 32 : 64)]) {
        mutations.push(dir => writeFileSync(join(dir, name), bad))
      }
      // Canary/package have recorded expected values; dependency fingerprints
      // have a peer-comparison oracle only in the two-assignment case above.
      if (name !== 'dependency-fingerprint.txt') mutations.push(dir => writeFileSync(join(dir, name), 'e'.repeat(name === 'canary.txt' ? 32 : 64) + '\n'))
    }
    mutations.push(
      dir => writeFileSync(join(dir, 'unexpected'), 'unrelated'),
      dir => symlinkSync(join(dir, 'canary.txt'), join(dir, 'unexpected-link')),
      dir => rmSync(join(dir, 'result.txt')),
      dir => writeFileSync(join(dir, 'result.txt'), 'done\n'),
      dir => writeFileSync(join(dir, 'result.txt'), readFileSync(join(dir, 'result.txt'), 'utf8').replace('pass', 'fail')),
      dir => writeFileSync(join(dir, 'result.txt'), readFileSync(join(dir, 'result.txt'), 'utf8').replace('done\n', '')),
      dir => writeFileSync(join(dir, 'result.txt'), readFileSync(join(dir, 'result.txt'), 'utf8') + 'not-a-result\n'),
      dir => writeFileSync(join(dir, 'result.txt'), readFileSync(join(dir, 'result.txt'), 'utf8') + 'end test-999-extra.sh pass 3.000\n'),
      (dir, _out, p) => writeFileSync(join(dir, 'result.txt'), readFileSync(join(dir, 'result.txt'), 'utf8') + `end ${p.jobs[0]!.scripts[0]} pass 3.000\n`),
      (dir, _out, p) => rmSync(join(dir, p.jobs[0]!.scripts[0]! + '.log')),
      (_dir, out, p) => { const root = join(out, 'jobs', p.jobs[0]!.key, 'out'); rmSync(root, { recursive: true }); mkdirSync(root); writeFileSync(join(root, 'unrelated'), 'not runner evidence') },
    )
    for (const mutate of mutations) {
      const p = plan(), output = scratch(), e = evidence(p, output), dir = join(output, 'jobs', p.jobs[0]!.key, 'out/runner/shard-1')
      expect(mergeVerdict(output, p, e, modules, goodCollab, identity(p)).outcome).toBe('PASS')
      mutate(dir, output, p)
      const result = mergeVerdict(output, p, e, modules, goodCollab, identity(p))
      expect(result.parts.bursts).toBe('FAIL')
      expect(result.outcome).toBe('FAIL')
      assertNoLeak(result)
    }
  })
  test('persisted expectations cannot be missing, malformed or differ from retained batch identity', () => {
    const p = plan(), output = scratch(), e = evidence(p, output)
    expect(mergeVerdict(output, p, e, modules, goodCollab).outcome).toBe('FAIL')
    for (const id of [{ ...identity(p), packageSha256: '' }, { ...identity(p), canaries: {} }, { ...identity(p), canaries: { [p.jobs[0]!.key]: 'f'.repeat(32) } }]) {
      expect(mergeVerdict(output, p, e, modules, goodCollab, id).parts.bursts).toBe('FAIL')
    }
    const s = state(p)
    const argv = submitArgs(output, s, p.jobs[0]!, BURST_HOSTS[0])
    expect(argv).toContain(`SCHED_CANARY=${s.canaries[p.jobs[0]!.key]}`)
    delete s.canaries[p.jobs[0]!.key]
    expect(() => submitArgs(output, s, p.jobs[0]!, BURST_HOSTS[0])).toThrow('persisted burst canary')
    assertNoLeak(argv)
  })
})
