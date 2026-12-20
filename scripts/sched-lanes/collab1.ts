/** Operator transport and copied-back Codex evidence; never imported for SSH side effects. */
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CodexImageProof } from '../ci-run.ts'
import { baseDockerfile, command, preparationEnv, stageCodexInstaller, stageUbuntuAptHelper, treeDigest } from './context.ts'
import { saveJson } from './scheduler.ts'
import { CODEX_HOST, CODEX_MODEL, CODEX_CI_ARGS, CODEX_GATE_SCRIPTS } from './settings.ts'
import { COLLAB_RECOVERY_REFUSALS, fullCommit, planningRefusalReason, requireCollabCodex, type Modules, type Plan } from './plan.ts'

export { CODEX_CI_ARGS } from './settings.ts'
export interface CollabManifest {
  version: 1; commit: string; hostname: string; model: string; startedAt: string; endedAt: string
  laneExit: number | null; reportExit: number | null; heavyExit: number | null
  outcome: 'PASS' | 'FAIL'; reason: string; exportHash: string | null
}
export interface CollabCommitProof {
  schedulerCommit: string; collab1Commit: string
  objects: { path: string; scheduler: string; collab1: string }[]
}
export interface CollabEvidence {
  directory?: string; problems: string[]; manifest?: CollabManifest; proof?: CollabCommitProof
  native?: { lane: CodexImageProof; heavy: CodexImageProof }
  results: import('../real-agent-matrix.ts').MatrixResult[]
}
export interface Transfer {
  call(argv: string[], input?: Uint8Array): Promise<{ code: number; text: string }>
}
/** Integration includes its lib/ and fixtures/. Unit tests and documentation
 * may change with the runner; the executed tests and shared inputs may not. */
export const COLLAB_PROOF_PATHS = ['tests/integration', 'tests/real-agent', 'tests/fixtures', 'tests/test-helpers', 'tests/runner.sh', 'tests/ci-durations.tsv',
  'docker/install-real-codex.sh', 'docker/real-agent-codex-job.sh'] as const
export function proveCollabCommit(repo: string, schedulerCommit: string, collab1Commit: string, home: string, run = command): CollabCommitProof {
  const commits = [fullCommit(schedulerCommit), fullCommit(collab1Commit)]
  const env = { ...preparationEnv(home), GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1' }
  const rev = (object: string) => run(['git', '-C', repo, 'rev-parse', '--verify', object], repo, env).toString().trim()
  for (const commit of commits) {
    if (rev(`${commit}^{commit}`) !== commit) throw new Error('collab1 proof requires two commits')
  }
  const objects = COLLAB_PROOF_PATHS.map(path => {
    const scheduler = rev(`${schedulerCommit}:${path}`), collab1 = rev(`${collab1Commit}:${path}`)
    if (!/^[a-f0-9]{40}$/.test(scheduler) || scheduler !== collab1) throw new Error(`collab1 proof tests differ: ${path}`)
    return { path, scheduler, collab1 }
  })
  return { schedulerCommit, collab1Commit, objects }
}
function shellWord(text: string): string { return `'${text.replaceAll("'", "'\\''")}'` }
export function remoteDirectory(commit: string, id: string): string {
  if (!/^[a-f0-9]{40}$/.test(commit) || !/^[a-f0-9]{16}$/.test(id)) throw new Error('Invalid collab1 run identity')
  return `cscb-sched-lanes/${commit}-${id}`
}
/** No host-key/BatchMode options: only the operator's pinned SSH configuration. */
export function sshArgs(command: string): string[] { return ['ssh', CODEX_HOST, command] }
export function stageCollabKit(tree: string, stage: string): void {
  mkdirSync(join(stage, 'base/docker'), { recursive: true })
  const base = readFileSync(join(tree, 'docker/Dockerfile.test.base'), 'utf8')
  stageUbuntuAptHelper(tree, join(stage, 'base'), base)
  writeFileSync(join(stage, 'base/Dockerfile'), baseDockerfile(base))
  stageCodexInstaller(tree, join(stage, 'base'))
  for (const name of ['ad-client-check.sh', 'install-real-agents.sh']) copyFileSync(join(tree, 'docker', name), join(stage, 'base/docker', name))
  for (const name of ['collab1-remote.ts', 'context.ts', 'plan.ts', 'settings.ts']) copyFileSync(join(import.meta.dir, name), join(stage, name))
}
export async function startCollab(transfer: Transfer, remote: string, archive: Uint8Array, kit: string, commit: string, beforeLaunch: () => void = () => {}): Promise<void> {
  // The directory must be new. Uploads cannot launch the runner.
  // Keep the run private, but preserve checkout modes inside Docker contexts.
  const unpack = `umask 077; mkdir -p -m 700 cscb-sched-lanes && chmod 700 cscb-sched-lanes && mkdir -m 700 ${shellWord(remote)} && umask 022 && mkdir ${shellWord(remote + '/tree')} && tar -x -C ${shellWord(remote + '/tree')}`
  if ((await transfer.call(sshArgs(unpack), archive)).code !== 0) throw new Error('collab1 SSH/archive failed; check operator host-key, bastion and reachability (no retry)')
  if ((await transfer.call(['scp', '-r', kit, `${CODEX_HOST}:${remote}/kit`])).code !== 0) throw new Error('collab1 SCP kit failed (no retry)')
  const runner = `umask 022; export PATH="$HOME/.local/bin:$PATH"; exec bun "$HOME/${remote}/kit/collab1-remote.ts" "$HOME/${remote}" ${commit} ${CODEX_MODEL}`
  // SCP can apply the remote shell's restrictive mask. Repair only the plain
  // kit beneath the private run; a failed chmod must prevent the background start.
  // Keep pre-start diagnostics on collab1, outside the exported evidence.
  const launch = `chmod -R u=rwX,go=rX ${shellWord(remote + '/kit')} && (umask 077; nohup bash -lc ${shellWord(runner)} >${shellWord(remote + '/launch.log')} 2>&1 </dev/null &)`
  // Persist launch intent before dispatch. A lost reply is an uncertain start, never a retry.
  beforeLaunch()
  if ((await transfer.call(sshArgs(launch))).code !== 0) throw new Error('collab1 launch unconfirmed; resume only, never relaunch')
}
export async function collectCollab(transfer: Transfer, remote: string, output: string): Promise<CollabManifest> {
  // One bounded blocking wait. Resume only reads this existing run.
  const wait = `for i in $(seq 1 1920); do if test -f ${shellWord(remote + '/manifest.json')}; then cat ${shellWord(remote + '/manifest.json')}; exit; fi; sleep 15; if test "$i" -ge 8 && ! test -f ${shellWord(remote + '/started')} && ! test -f ${shellWord(remote + '/manifest.json')}; then exit 125; fi; done; exit 124`
  const response = await transfer.call(sshArgs(wait))
  if (response.code === 125) throw new Error(COLLAB_RECOVERY_REFUSALS.neverStarted)
  if (response.code !== 0) throw new Error('collab1 unreachable or unfinished; verify operator SSH host key/bastion, then resume')
  let manifest: CollabManifest
  try { manifest = JSON.parse(response.text) } catch { throw new Error('collab1 manifest missing or malformed') }
  if (manifest.version !== 1 || manifest.hostname !== CODEX_HOST || !/^[a-f0-9]{40}$/.test(manifest.commit)) throw new Error('collab1 manifest identity differs')
  mkdirSync(join(output, 'collab1'), { recursive: true, mode: 0o700 })
  saveJson(join(output, 'collab1/manifest.json'), manifest)
  if (manifest.exportHash !== null) {
    if (!/^[a-f0-9]{64}$/.test(manifest.exportHash)) throw new Error('collab1 export hash missing')
    const destination = join(output, 'collab1/evidence')
    if (existsSync(destination)) {
      if (treeDigest(destination) !== manifest.exportHash) throw new Error('Existing collab1 evidence differs; never overlay it')
    } else if ((await transfer.call(['scp', '-r', '-p', `${CODEX_HOST}:${remote}/evidence`, destination])).code !== 0) throw new Error('collab1 SCP evidence failed')
    if (treeDigest(destination) !== manifest.exportHash) throw new Error('Incomplete collab1 evidence transfer')
  }
  return manifest
}
/** Reuse the commit's existing pattern scrubber as an additional local leak detector.
 * Actual login generations stay on collab1 and are scanned by the local runners. */
export function scanCopiedFiles(root: string, scrub: (text: string, env: NodeJS.ProcessEnv) => string): boolean {
  let flagged = false
  for (const name of readdirSync(root)) {
    const path = join(root, name), st = lstatSync(path)
    if (scrub(name, {}) !== name || name === 'auth.json' || name === '.codex') flagged = true
    if (st.isDirectory()) flagged = scanCopiedFiles(path, scrub) || flagged
    else if (st.isFile()) {
      const text = readFileSync(path, 'utf8')
      if (scrub(text, {}) !== text) flagged = true
    } else throw new Error('Unsafe collab1 evidence entry')
  }
  return flagged
}
function hasImageRecord(log: string, proof: CodexImageProof): boolean {
  const lines = log.split('\n').filter(line => line.startsWith('recorded: codex-image'))
  return lines.length === 1 && lines[0] === `recorded: codex-image ${JSON.stringify(proof)}`
}

async function checkCollabLane(files: string, plan: Plan, modules: Modules, tree: string): Promise<CodexImageProof> {
  const lane = modules.ci.parseResults(readFileSync(join(files, 'lane/results.json'), 'utf8'))
  const jobs = CODEX_GATE_SCRIPTS.map(script => plan.jobs.find(j => j.executor === 'collab1' && !j.codex && j.scripts[1] === script))
  if (!lane.ok) throw new Error('collab1 lane results malformed')
  const r = lane.value
  const shardIds = new Set(r.shards.map(s => s.shard))
  if (r.codexModel !== CODEX_MODEL || r.failures.length || r.cleanupFailures.length || r.skippedChecks.length || r.invocation.faults.length || !r.invocation.selective
    || JSON.stringify(r.invocation.args) !== JSON.stringify(CODEX_CI_ARGS)
    || jobs.some(j => !j) || r.scripts.some(s => s.result !== 'pass' || !shardIds.has(s.shard))
    || r.shardCount.requested !== 2 || r.shardCount.effective !== 2 || r.shardCount.admitted !== 2 || r.shardCount.started !== 2
    || r.shards.length !== 2 || shardIds.size !== 2
    // Each shard runs its own test-1 before its assigned Codex test.
    || r.scripts.length !== r.shards.reduce((total, shard) => total + shard.assigned.length, 0)
    || r.shards.some(shard => {
      const scripts = r.scripts.filter(row => row.shard === shard.shard).map(row => row.script)
      return JSON.stringify(scripts) !== JSON.stringify(shard.assigned)
    })
    || jobs.some(job => {
      const shards = r.shards.filter(s => JSON.stringify(s.assigned) === JSON.stringify(job!.scripts))
      return shards.length !== 1 || !shards[0]!.endedNormally || r.scripts.find(s => s.script === job!.scripts[1])?.shard !== shards[0]!.shard
    })) throw new Error('collab1 test-1/test-41/test-78 incomplete')
  const reader: typeof import('../ci-verdict.ts') = await import(pathToFileURL(join(tree, 'scripts/ci-verdict.ts')).href)
  const verdictLine = readFileSync(join(files, 'lane/verdict.txt'), 'utf8').split('\n')[0]!
  const judged = reader.judgeFirstLine(CODEX_CI_ARGS, verdictLine)
  if (r.verdict !== verdictLine) throw new Error('collab1 lane verdict failed')
  if (!judged.valid || !judged.pass || !judged.selective || judged.injected) throw new Error('collab1 lane verdict failed')
  if (!modules.ci.isCodexImageProof(r.codexNative) ||
      !hasImageRecord(readFileSync(join(files, 'lane', modules.ci.RUNNER_LOG_FILE_NAME), 'utf8'), r.codexNative)) {
    throw new Error('collab1 gate native identity differs')
  }
  for (const script of CODEX_GATE_SCRIPTS) {
    const gate = r.scripts.find(s => s.script === script)!
    const dir = join(files, 'lane', `${modules.ci.SHARD_DIR_PREFIX}${gate.shard}`)
    if (!modules.ci.hasCodexGateEvidence(dir, script, CODEX_MODEL)) throw new Error('collab1 gate native identity differs')
  }
  return r.codexNative
}

function checkCollabHeavy(files: string, plan: Plan, modules: Modules): { proof: CodexImageProof; results: CollabEvidence['results'] } {
  const heavy = JSON.parse(readFileSync(join(files, 'heavy/job-codex.json'), 'utf8'))
  if (Object.keys(heavy).sort().join(',') !== 'codexModel,codexNative,packageSha256,results,selection,version' ||
      heavy.selection !== 'codex-only' || heavy.codexModel !== CODEX_MODEL || !/^[a-f0-9]{64}$/.test(heavy.packageSha256)) throw new Error('collab1 heavy metadata differs')
  const final = JSON.parse(readFileSync(join(files, 'heavy/codex-final.json'), 'utf8'))
  const imageId = readFileSync(join(files, 'heavy/codex-image.id'), 'utf8').trim()
  const log = readFileSync(join(files, 'heavy/run.log'), 'utf8')
  if (!modules.ci.isCodexImageProof(heavy.codexNative) || heavy.version !== heavy.codexNative.install.version ||
      heavy.codexNative.imageId !== imageId || final.imageId !== imageId || final.running !== false || final.oomKilled !== false ||
      final.exitCode !== 0 || !hasImageRecord(log, heavy.codexNative)) throw new Error('collab1 heavy native identity differs')
  const results = heavy.results.map((row: unknown) => modules.matrix.parseResultLine(`real-agent-result: ${JSON.stringify(row)}`))
  modules.matrix.assertCodexJobComplete(plan.jobs.find(j => j.codex)!.codex!, results, CODEX_MODEL, imageId)
  for (const source of [log, readFileSync(join(files, 'heavy/codex-docker.log'), 'utf8')]) {
    modules.matrix.assertCodexJobLog(source, heavy.codexNative)
    const rows = source.split('\n').filter(l => l.startsWith('real-agent-result')).map(l => modules.matrix.parseResultLine(l))
    if (rows.some(r => r === null) || JSON.stringify(rows) !== JSON.stringify(results)) throw new Error('collab1 heavy log/results differ')
  }
  const verdicts = log.split('\n').filter(l => l.startsWith('REAL-AGENT-CODEX-VERDICT'))
  if (verdicts.length !== 1 || !/^REAL-AGENT-CODEX-VERDICT PASS real-[0-9]+-[0-9]+$/.test(verdicts[0]!)) throw new Error('collab1 heavy verdict missing or failed')
  return { proof: heavy.codexNative, results }
}

export async function readCollabEvidence(output: string, plan: Plan, modules: Modules, tree: string, proof?: CollabCommitProof): Promise<CollabEvidence> {
  const root = join(output, 'collab1'), files = join(root, 'evidence')
  const evidence: CollabEvidence = { directory: root, problems: [], results: [], ...(proof ? { proof } : {}) }
  try {
    const m: CollabManifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8')); evidence.manifest = m
    if (proof && proof.schedulerCommit !== plan.commit) throw new Error('collab1 proof scheduler commit differs')
    if (m.version !== 1 || m.commit !== (proof?.collab1Commit ?? plan.commit) || m.hostname !== CODEX_HOST || m.model !== CODEX_MODEL) throw new Error('collab1 identity/model differs')
    if (!Number.isFinite(Date.parse(m.startedAt)) || !Number.isFinite(Date.parse(m.endedAt)) || Date.parse(m.endedAt) < Date.parse(m.startedAt)) throw new Error('collab1 times invalid')
    if (m.outcome !== 'PASS' || m.laneExit !== 0 || m.reportExit !== 3 || m.heavyExit !== 0) evidence.problems.push('collab1 runner/report failed or not run')
    if (!m.exportHash || treeDigest(files) !== m.exportHash) throw new Error('collab1 evidence missing or changed')
    const diagnostics: typeof import('../../tests/real-agent/ai-failure-diagnostics.ts') = await import(pathToFileURL(join(tree, 'tests/real-agent/ai-failure-diagnostics.ts')).href)
    if (scanCopiedFiles(files, diagnostics.scrubDiagnosticText)) evidence.problems.push('collab1 copied evidence failed existing secret scanner')
    requireCollabCodex(modules)
    const lane = await checkCollabLane(files, plan, modules, tree)
    const heavy = checkCollabHeavy(files, plan, modules)
    evidence.results = heavy.results
    if (!evidence.problems.length) evidence.native = { lane, heavy: heavy.proof }
  } catch (error) { evidence.problems.push(`collab1 part missing or invalid: ${planningRefusalReason(error) ?? 'incomplete evidence'}`) }
  return evidence
}
