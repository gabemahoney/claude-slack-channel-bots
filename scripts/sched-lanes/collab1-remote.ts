/** Runs only on the operator-selected dedicated VM. No credential is transported. */
import { cpSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, renameSync, readdirSync, lstatSync } from 'node:fs'
import { hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { treeDigest } from './context.ts'
import { CODEX_HOST, CODEX_MODEL, CODEX_CI_ARGS } from './settings.ts'

export function verifyModel(selected: string, expected: string): void {
  if (selected !== expected) throw new Error('Codex model must be gpt-6.1-sol; config is never edited')
}
export function requireKeylessEnvironment(env: NodeJS.ProcessEnv): void {
  if (Object.keys(env).some(name => /^(CI_)?(?:ANTHROPIC_|OPENAI_)/.test(name) || name === 'GH_TOKEN')) {
    throw new Error('collab1 requires all CI_ANTHROPIC_*, ANTHROPIC_*, CI_OPENAI_*, OPENAI_* and GH_TOKEN variables unset')
  }
}
/** Children inherit tools and the local login home, never login-shell tokens. */
export function remoteChildEnvironment(env: NodeJS.ProcessEnv, tmp: string): NodeJS.ProcessEnv {
  return { PATH: env.PATH, HOME: env.HOME, TMPDIR: tmp }
}
export async function buildBase(root: string, tag: string, run: (argv: string[], log: string) => Promise<number>): Promise<void> {
  // Match ci-base-build.sh's uncapped build policy; only the runners cap containers.
  if (await run(['docker', 'build', '--network=host', '--progress=quiet', '-t', tag, join(root, 'kit/base')], 'base-build.log') !== 0) throw new Error('base build failed')
}
export function remoteFailureReason(error: unknown): string {
  // Only our fixed messages, never external output, config or token contents.
  const known = ['collab1 requires all CI_ANTHROPIC_*, ANTHROPIC_*, CI_OPENAI_*, OPENAI_* and GH_TOKEN variables unset', 'collab1 ci-run validation refused', 'Codex model must be gpt-6.1-sol; config is never edited', 'base build failed', 'secret scan refused evidence export']
  return error instanceof Error && known.includes(error.message) ? error.message : 'collab1 setup, runner or evidence failed; inspect locally'
}
/** The same pre-export refusal is callable by scratch-file transfer controls. */
export function assertExportableEvidence(dir: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name), stat = lstatSync(path)
    if (name === 'auth.json' || name === '.codex' || stat.isSymbolicLink()) throw new Error('credential path refused in evidence')
    if (stat.isDirectory()) assertExportableEvidence(path)
    else if (!stat.isFile()) throw new Error('unsafe evidence type')
  }
}
export async function remoteMain(root: string, commit: string, model: string): Promise<void> {
  const startedAt = new Date().toISOString(), tree = join(root, 'tree'), evidence = join(root, 'evidence')
  const manifest = { version: 1, commit, hostname: hostname(), model, startedAt, endedAt: '', laneExit: null as number | null,
    reportExit: null as number | null, heavyExit: null as number | null, outcome: 'FAIL', reason: 'remote setup failed', exportHash: null as string | null }
  // No re-execution, even after a lost SSH response.
  closeSync(openSync(join(root, 'started'), 'wx', 0o600))
  const env = remoteChildEnvironment(process.env, join(root, 'tmp'))
  const logs = join(root, 'logs')
  mkdirSync(env.TMPDIR!, { recursive: true }); mkdirSync(logs, { recursive: true })
  const run = async (argv: string[], log: string): Promise<number> => {
    const fd = openSync(join(logs, log), 'w', 0o600)
    try {
      const child = Bun.spawn(argv, { cwd: tree, env, stdout: fd, stderr: fd })
      return await child.exited
    } finally { closeSync(fd) }
  }
  try {
    // Check the original login-shell environment before installing or running
    // anything; silently stripping an unexpected credential is not admission.
    requireKeylessEnvironment(process.env)
    if (hostname() !== CODEX_HOST || model !== CODEX_MODEL || !/^[a-f0-9]{40}$/.test(commit)) throw new Error('remote identity/model refused')
    // Bun 1.4.5 on the Codex host satisfies engines.bun >=1.0.21.
    if (await run(['bun', 'install', '--frozen-lockfile', '--ignore-scripts'], 'install.log') !== 0) throw new Error('dependency installation failed')
    const load = (name: string) => import(pathToFileURL(join(tree, 'scripts', name)).href)
    const ci: typeof import('../ci-run.ts') = await load('ci-run.ts')
    const codex: typeof import('../codex-login.ts') = await load('codex-login.ts')
    const args = CODEX_CI_ARGS
    if (!ci.validateRun(args, tree, env).ok) throw new Error('collab1 ci-run validation refused')
    const deps = codex.realCodexLoginDeps(path => {
      const opened = ci.openLockFile(path)
      if (!opened.ok) throw new Error('Codex lease unavailable')
      return opened.value
    })
    const checkModel = () => verifyModel(codex.codexModelFromConfig(deps.readConfig(join(env.HOME!, '.codex/config.toml')), 'collab1 config.toml'), model)
    checkModel()
    const tag = ci.baseImageNameOf(readFileSync(join(tree, 'docker/Dockerfile.test'), 'utf8'))
    if (!tag.ok) throw new Error('base image name missing')
    // Public pinned assets eliminate the local builder's AD checkout/gh-token
    // prerequisites. No inspection is needed; the local runner checks the base.
    await buildBase(root, tag.name, run)
    mkdirSync(evidence, { recursive: true, mode: 0o700 })
    const runId = new Date().toISOString().replace(/[-:]/g, '').replace(/\.[0-9]+Z$/, 'z').replace('T', 't') + '-slcodex1'
    checkModel()
    manifest.laneExit = await run(['bun', 'scripts/ci-run.ts', runId, ...args], 'lane.log')
    const laneDir = ci.runDirPath(env, runId)
    // report may delete a passing run directory; retain its own evidence first.
    if (existsSync(laneDir)) cpSync(laneDir, join(evidence, 'lane'), { recursive: true })
    manifest.reportExit = await run(['bun', 'scripts/ci-verdict.ts', 'report', runId, '-', 'none', ...args], 'lane-report.log')
    checkModel()
    manifest.heavyExit = await run(['bun', 'scripts/real-agent-matrix.ts', '--codex-only', '--output', join(evidence, 'heavy')], 'heavy.log')
    cpSync(logs, join(evidence, 'logs'), { recursive: true })
    // Reuse the local scanner with current login tokens without letting any
    // token leave this machine. Each runner already scanned both generations.
    const lease = await codex.acquireCodexLogin({ env, uid: process.getuid!(), deps })
    try {
      lease.postcheck()
      if (ci.secretScan(evidence, lease.secretValues(), null, ci.createRunnerLog(join(logs, 'export-scan.log'))).length) throw new Error('secret scan refused evidence export')
    } finally { lease.release() }
    // No symlink, auth file or home can be exported; only runner-owned files.
    assertExportableEvidence(evidence)
    manifest.exportHash = treeDigest(evidence)
    manifest.outcome = manifest.laneExit === 0 && manifest.reportExit === 3 && manifest.heavyExit === 0 ? 'PASS' : 'FAIL'
    manifest.reason = manifest.outcome === 'PASS' ? 'all Codex runners passed' : 'Codex runner or report failed'
  } catch (error) {
    manifest.reason = remoteFailureReason(error)
  } finally {
    manifest.endedAt = new Date().toISOString()
    writeFileSync(join(root, 'manifest.json.tmp'), JSON.stringify(manifest) + '\n', { mode: 0o600 })
    renameSync(join(root, 'manifest.json.tmp'), join(root, 'manifest.json'))
  }
}
if (import.meta.main) await remoteMain(resolve(process.argv[2]!), process.argv[3]!, process.argv[4]!)
