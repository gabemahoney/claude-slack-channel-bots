/** Operator transport and copied-back Codex evidence; never imported for SSH side effects. */
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { evidenceFlagged } from './collab1-scan.ts'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { readCodexConfig as readBoundedText } from '../../ci-live/lib/codex-auth.ts'
import type { CodexImageProof, Results } from '../ci-run.ts'
import { BASE_SCRIPTS, baseDockerfile, checkBaseInputs, command, copyCheckedFile, inventory, preparationEnv, readBaseRecipe, readCheckedFile,
  requireInputFiles, requireOwnedDirectory, requireSeparateInputs, stageCodexInstaller, stageUbuntuAptHelper, treeDigest } from './context.ts'
import { saveJson } from './scheduler.ts'
import { CODEX_HOST, CODEX_MODEL, CODEX_CI_ARGS, CODEX_GATE_SCRIPTS } from './settings.ts'
import { assertExportableEvidence, checkedManifest, collabFailureReason, readManifest, requireRefreshableCodex, type CollabManifest } from './collab1-remote.ts'
import { COLLAB_FIRST_DELIVERY_REFUSAL, COLLAB_RECOVERY_REFUSALS, fullCommit, planningRefusalReason, type Modules, type Plan } from './plan.ts'

export { CODEX_CI_ARGS } from './settings.ts'
export type { CollabManifest } from './collab1-remote.ts'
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
import { COLLAB_PROOF_PATHS } from './collab-proof.ts'
export { COLLAB_PROOF_PATHS } from './collab-proof.ts'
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
const KIT_SCRIPTS = ['collab1-remote.ts', 'collab1-scan.ts', 'context.ts', 'plan.ts', 'settings.ts', 'collab-proof.ts']
const KIT_LIBS = ['codex-auth.ts', 'strict-names.ts', 'credential-text.ts']
const NAME_EXPORTS = "export { readStrictNames, UNSAFE_ENTRY_REASON } from '../ci-live/lib/strict-names.ts'\n"

/** The operator checks the entire kit and archive before importing the
 * archived runners. A direct staging call gets the same input checks. */
export function collabKitInputs(tree: string, stage: string) {
  const lib = join(import.meta.dir, '../../ci-live/lib')
  requireSeparateInputs(process.env, tree, join(tree, 'docker'), stage, import.meta.dir)
  checkBaseInputs(tree)
  requireInputFiles(process.env, [...KIT_LIBS.map(name => join(lib, name)), ...KIT_SCRIPTS.map(name => join(import.meta.dir, name))])
  return () => {
    const base = readBaseRecipe(tree), recipe = baseDockerfile(base)
    mkdirSync(join(stage, 'base/docker'), { recursive: true })
    stageUbuntuAptHelper(tree, join(stage, 'base'), base)
    writeFileSync(join(stage, 'base/Dockerfile'), recipe)
    stageCodexInstaller(tree, join(stage, 'base'))
    for (const name of BASE_SCRIPTS) copyCheckedFile(join(tree, 'docker', name), join(stage, 'base/docker', name))
    const scripts = join(stage, 'scripts/sched-lanes')
    mkdirSync(scripts, { recursive: true })
    mkdirSync(join(stage, 'ci-live/lib'), { recursive: true })
    for (const name of KIT_LIBS) copyCheckedFile(join(lib, name), join(stage, 'ci-live/lib', name))
    for (const name of KIT_SCRIPTS) copyCheckedFile(join(import.meta.dir, name), join(scripts, name))
    // Only the filename exports are needed by the standalone kit. The
    // login bridge and full admission code belong to the archived runners.
    writeFileSync(join(stage, 'scripts/codex-login.ts'), NAME_EXPORTS, { flag: 'wx' })
  }
}
export function stageCollabKit(tree: string, stage: string): void {
  collabKitInputs(tree, stage)()
}
export async function startCollab(transfer: Transfer, remote: string, archive: Uint8Array, kit: string, commit: string, beforeLaunch: () => void = () => {}): Promise<void> {
  // The directory must be new. Uploads cannot launch the runner.
  // Keep the run private, but preserve checkout modes inside Docker contexts.
  if (remote !== remoteDirectory(fullCommit(commit), remote.slice(-16))) throw new Error('Invalid collab1 run identity')
  const unpack = `umask 077; test "$(pwd -P)" = "$HOME" && ! test -L cscb-sched-lanes && mkdir -p -m 700 cscb-sched-lanes && test -O cscb-sched-lanes && test -d cscb-sched-lanes && chmod 700 cscb-sched-lanes && mkdir -m 700 ${shellWord(remote)} && umask 022 && mkdir ${shellWord(remote + '/tree')} && tar -x -C ${shellWord(remote + '/tree')}`
  if ((await transfer.call(sshArgs(unpack), archive)).code !== 0) throw new Error('collab1 SSH/archive failed; check operator host-key, bastion and reachability (no retry)')
  if ((await transfer.call(['scp', '-r', kit, `${CODEX_HOST}:${remote}/kit`])).code !== 0) throw new Error('collab1 SCP kit failed (no retry)')
  // The in-process CI owner must match the ordinary PID/argv liveness rule.
  const runner = `umask 022; export PATH="$HOME/.local/bin:$PATH"; exec bun "$HOME/${remote}/kit/scripts/sched-lanes/collab1-remote.ts" "$HOME/${remote}" ${commit} ${CODEX_MODEL} scripts/ci-run.ts "$(date -u +%Y%m%dt%H%M%Sz)-slcodex1"`
  // SCP can apply the remote shell's restrictive mask. Repair only the plain
  // kit beneath the private run; a failed chmod must prevent the background start.
  // Keep pre-start diagnostics on collab1, outside the exported evidence.
  const launch = `chmod -R u=rwX,go=rX ${shellWord(remote + '/kit')} && (umask 077; nohup bash -lc ${shellWord(runner)} >${shellWord(remote + '/launch.log')} 2>&1 </dev/null &)`
  // Persist launch intent before dispatch. A lost reply is an uncertain start, never a retry.
  beforeLaunch()
  if ((await transfer.call(sshArgs(launch))).code !== 0) throw new Error('collab1 launch unconfirmed; resume only, never relaunch')
}
/** Bundle the collecting kit in memory. Never execute a retained module,
 * preload, package file or config on the host holding the evidence. */
async function collectionCommand(remote: string): Promise<string> {
  if (!/^cscb-sched-lanes\/[a-f0-9]{40}-[a-f0-9]{16}$/.test(remote)) throw new Error('Invalid collab1 run identity')
  const manifest = shellWord(remote + '/manifest.json')
  const modules = [...KIT_SCRIPTS.map(name => 'scripts/sched-lanes/' + name),
    ...KIT_LIBS.map(name => 'ci-live/lib/' + name)]
  const sources = modules.map(name => join(import.meta.dir, '../..', name))
  requireInputFiles(process.env, sources)
  const files: Record<string, string> = { '/kit/scripts/codex-login.ts': NAME_EXPORTS }
  modules.forEach((name, i) => { files['/kit/' + name] = readCheckedFile(sources[i]!).toString() })
  files['/kit/verify.ts'] = `import { exportManifest } from './scripts/sched-lanes/collab1-remote.ts'
    import { requireInputFiles } from './scripts/sched-lanes/context.ts'
    process.env.HOME = process.env.RUN_HOME
    process.chdir(process.env.HOME)
    requireInputFiles(process.env, ${JSON.stringify([...modules, 'scripts/codex-login.ts'].map(name => remote + '/kit/' + name))})
    process.stdout.write(JSON.stringify(exportManifest("${remote}")))`
  const built = await Bun.build({ entrypoints: ['/kit/verify.ts'], files, target: 'bun', minify: true, define: { 'import.meta.main': 'false' } })
  if (!built.success || built.outputs.length !== 1) throw new Error('collab1 verifier unavailable')
  const check = await built.outputs[0]!.text()
  return `for i in $(seq 1 1920); do
    if test -L ${manifest} || test -e ${manifest}; then
      (cd / && /usr/bin/env -i RUN_HOME="$HOME" HOME=/ PATH="$HOME/.local/bin:$PATH" bun --no-env-file --config=/dev/null -e ${shellWord(check)}) 2>/dev/null
      exit $?
    fi
    sleep 15
    if test "$i" -ge 8 && ! test -f ${shellWord(remote + '/started')} && ! test -e ${manifest} && ! test -L ${manifest}; then exit 125; fi
  done; exit 124`
}

const BOT_GATE = 'test-78-fmk-real-codex-bot.sh'
const BOT_LOG_LIMIT = 32 * 1024 * 1024
const STATUS_LIMIT = 64 * 1024

/** Hashing and scanning read whole files too. Reject oversized PASS inputs
 * before the first content read, including when resuming collection. */
function copiedEvidenceDigest(root: string, manifest: CollabManifest): string {
  assertExportableEvidence(root)
  if (manifest.outcome === 'PASS') {
    for (const { rel, stat } of inventory(root)) {
      if ((rel.startsWith('lane/') && rel.endsWith(`/${BOT_GATE}.log`) && stat.size > BOT_LOG_LIMIT)
        || (rel === 'lane/status.json' && stat.size > STATUS_LIMIT)) throw new Error(COLLAB_FIRST_DELIVERY_REFUSAL)
    }
  }
  return treeDigest(root)
}

export async function collectCollab(transfer: Transfer, remote: string, output: string): Promise<CollabManifest> {
  const response = await transfer.call(sshArgs(await collectionCommand(remote)))
  if (response.code === 125) throw new Error(COLLAB_RECOVERY_REFUSALS.neverStarted)
  if (response.code !== 0) throw new Error('collab1 unreachable or unfinished; verify operator SSH host key/bastion, then resume')
  const manifest = checkedManifest(response.text)
  if (!remote.startsWith(`cscb-sched-lanes/${manifest.commit}-`)) throw new Error('collab1 returned another commit')
  const root = join(output, 'collab1'), path = join(root, 'manifest.json'), destination = join(root, 'evidence')
  requireSeparateInputs(process.env, output)
  requireOwnedDirectory(output, true)
  requireOwnedDirectory(root, true)
  if (lstatSync(path, { throwIfNoEntry: false })) requireInputFiles(process.env, [path])
  // A dangling link must not be treated as a fresh SCP destination.
  const existing = lstatSync(destination, { throwIfNoEntry: false })
  if (existing) {
    requireOwnedDirectory(destination)
    if (copiedEvidenceDigest(destination, manifest) !== manifest.exportHash) throw new Error('Existing collab1 evidence differs; never overlay it')
  }
  saveJson(path, manifest)
  if (manifest.exportHash !== null && !existing) {
    if ((await transfer.call(['scp', '-r', '-p', `${CODEX_HOST}:${remote}/evidence`, destination])).code !== 0) throw new Error('collab1 SCP evidence failed')
    if (copiedEvidenceDigest(destination, manifest) !== manifest.exportHash) throw new Error('Incomplete collab1 evidence transfer')
  }
  return manifest
}

type Scrub = (text: string, env: NodeJS.ProcessEnv) => string

/** Merge checks copied patterns independently. Login generations stay on collab1. */
export function scanCopiedFiles(root: string, scrub: Scrub): boolean {
  return evidenceFlagged(root, text => scrub(text, {}) !== text)
}
function hasImageRecord(log: string, proof: CodexImageProof): boolean {
  const lines = log.split('\n').filter(line => line.startsWith('recorded: codex-image'))
  return lines.length === 1 && lines[0] === `recorded: codex-image ${JSON.stringify(proof)}`
}

function readLaneText(path: string, limit: number): string {
  // The bounded reader protects the open file but allows aliases in its parent.
  requireOwnedDirectory(dirname(path))
  return readBoundedText(path, limit)
}

/** CI serializes measured durations as whole milliseconds divided by 1,000. */
function durationMs(seconds: number | null): number {
  if (seconds === null) throw new Error()
  const ms = Math.round(seconds * 1000)
  if (!Number.isSafeInteger(ms) || ms < 0 || ms / 1000 !== seconds) throw new Error()
  return ms
}

function laneInterval(files: string, ci: Modules['ci'], results: Results, from: number, until: number, scriptSeconds: number | null) {
  const status = ci.parseStatus(readLaneText(join(files, 'lane', ci.STATUS_FILE_NAME), STATUS_LIMIT))
  if (!status.ok || status.value.phase !== 'merge' || status.value.runId !== results.runId || status.value.pid !== results.pid) throw new Error()
  const start = ci.parseUtcTimeMs(status.value.startedAt), issued = ci.runIdTimeMs(results.runId)
  const { totalSeconds, buildSeconds, baseBuildSeconds } = results.timing
  const elapsed = durationMs(totalSeconds), build = durationMs(buildSeconds), script = durationMs(scriptSeconds)
  const remaining = elapsed - build
  if (start === null || issued === null || issued > start || baseBuildSeconds > buildSeconds
    || script === 0 || script > remaining) throw new Error()
  // Status floors the start to a whole second. At least one possible start
  // must fit the entire millisecond duration inside the remote attempt.
  const earliest = Math.max(from, start)
  const latest = Math.min(start + 999, until - elapsed, status.value.deadline.epochSeconds * 1000 + 999 - elapsed)
  if (latest < earliest) throw new Error()
  return { from: earliest, until: latest + elapsed, builtAt: earliest + build, remaining, script }
}

async function checkFirstDeliveries(tree: string, path: string, install: CodexImageProof['install'], interval: ReturnType<typeof laneInterval>) {
  const log = readLaneText(path, BOT_LOG_LIMIT)
  if (log.startsWith('FAIL:') || log.includes('\nFAIL:')) throw new Error()
  const records: typeof import('../../tests/integration/fixtures/codex-bot-records.ts') =
    await import(pathToFileURL(join(tree, 'tests/integration/fixtures/codex-bot-records.ts')).href)
  const { run, checks } = await records.verifyBotFirstDeliveries(log, install, interval.from, interval.until)
  const starts = records.botStarts()
  if (!Array.isArray(checks) || checks.length !== 3 || starts.length !== checks.length
    || !isDeepStrictEqual(run.install.release, install) || typeof run.id !== 'string' || !run.id
    || !Number.isSafeInteger(run.began) || run.began < interval.builtAt || run.began > interval.until) throw new Error()
  // Even the latest possible lane start must leave time for the image build.
  const end = Math.min(interval.until, run.began + interval.remaining)
  for (const [i, start] of starts.entries()) {
    const check = checks[i]
    if (!check || check.kind !== start.kind || check.leg !== start.leg || check.verdict !== 'PASS'
      || check.run !== run.id || check.version !== install.version || check.dispatch !== 1
      || !Number.isSafeInteger(check.firstSeq) || check.receipt.seq !== check.firstSeq
      || !Number.isSafeInteger(check.binding) || check.receipt.binding !== check.binding
      || ![check.receipt.completedAt, check.receipt.deliveredAt].every(t => Number.isSafeInteger(t) && run.began <= t && t <= end)) throw new Error()
    // runner.sh truncates the script's microseconds to whole milliseconds.
    const last = Math.max(check.enterAt, check.receipt.deliveredAt, check.receipt.completedAt)
    if (!Number.isFinite(check.enterAt) || last - run.began >= interval.script + 1) throw new Error()
  }
}

async function checkCollabLane(files: string, plan: Plan, modules: Modules, tree: string,
    from: number, until: number): Promise<CodexImageProof> {
  const lane = modules.ci.parseResults(readCheckedFile(join(files, 'lane/results.json')).toString())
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
  const verdictLine = readCheckedFile(join(files, 'lane/verdict.txt')).toString().split('\n')[0]!
  const judged = reader.judgeFirstLine(CODEX_CI_ARGS, verdictLine)
  if (r.verdict !== verdictLine) throw new Error('collab1 lane verdict failed')
  if (!judged.valid || !judged.pass || !judged.selective || judged.injected) throw new Error('collab1 lane verdict failed')
  if (!modules.ci.isCodexImageProof(r.codexNative) ||
      !hasImageRecord(readCheckedFile(join(files, 'lane', modules.ci.RUNNER_LOG_FILE_NAME)).toString(), r.codexNative)) {
    throw new Error('collab1 gate native identity differs')
  }
  for (const script of CODEX_GATE_SCRIPTS) {
    const gate = r.scripts.find(s => s.script === script)!
    const dir = join(files, 'lane', `${modules.ci.SHARD_DIR_PREFIX}${gate.shard}`)
    if (!modules.ci.hasCodexGateEvidence(dir, script, CODEX_MODEL)) throw new Error('collab1 gate native identity differs')
    if (script === BOT_GATE) {
      try {
        if (gate.failLine !== null || gate.notrunReason !== undefined) throw new Error()
        const interval = laneInterval(files, modules.ci, r, from, until, gate.seconds)
        await checkFirstDeliveries(tree, modules.ci.shardScriptLogPath(dir, gate.script), r.codexNative.install, interval)
      } catch { throw new Error(COLLAB_FIRST_DELIVERY_REFUSAL) }
    }
  }
  return r.codexNative
}

function checkCollabHeavy(files: string, plan: Plan, modules: Modules): { proof: CodexImageProof; results: CollabEvidence['results'] } {
  const heavy = JSON.parse(readCheckedFile(join(files, 'heavy/job-codex.json')).toString())
  if (Object.keys(heavy).sort().join(',') !== 'codexModel,codexNative,packageSha256,results,selection,version' ||
      heavy.selection !== 'codex-only' || heavy.codexModel !== CODEX_MODEL || !/^[a-f0-9]{64}$/.test(heavy.packageSha256)) throw new Error('collab1 heavy metadata differs')
  const final = JSON.parse(readCheckedFile(join(files, 'heavy/codex-final.json')).toString())
  const imageId = readCheckedFile(join(files, 'heavy/codex-image.id')).toString().trim()
  const log = readCheckedFile(join(files, 'heavy/run.log')).toString()
  if (!modules.ci.isCodexImageProof(heavy.codexNative) || heavy.version !== heavy.codexNative.install.version ||
      heavy.codexNative.imageId !== imageId || final.imageId !== imageId || final.running !== false || final.oomKilled !== false ||
      final.codexTmpfs !== modules.ci.CODEX_TMPFS || final.exitCode !== 0 || !hasImageRecord(log, heavy.codexNative)) throw new Error('collab1 heavy native identity differs')
  const results = heavy.results.map((row: unknown) => modules.matrix.parseResultLine(`real-agent-result: ${JSON.stringify(row)}`))
  modules.matrix.assertCodexJobComplete(plan.jobs.find(j => j.codex)!.codex!, results, CODEX_MODEL, imageId)
  for (const source of [log, readCheckedFile(join(files, 'heavy/codex-docker.log')).toString()]) {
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
    requireSeparateInputs(process.env, root)
    const m = readManifest(root)
    evidence.manifest = m
    if (proof && proof.schedulerCommit !== plan.commit) throw new Error('collab1 proof scheduler commit differs')
    if (m.version !== 1 || m.commit !== (proof?.collab1Commit ?? plan.commit) || m.hostname !== CODEX_HOST || m.model !== CODEX_MODEL) throw new Error('collab1 identity/model differs')
    const from = Date.parse(m.startedAt), until = Date.parse(m.endedAt)
    if (!Number.isFinite(from) || !Number.isFinite(until) || until < from) throw new Error('collab1 times invalid')
    if (m.outcome !== 'PASS' || m.laneExit !== 0 || m.reportExit !== 3 || m.heavyExit !== 0) {
      evidence.problems.push(collabFailureReason(m.heavySite, 'merge'))
    }
    if (!m.exportHash) throw new Error('collab1 evidence missing or changed')
    if (copiedEvidenceDigest(files, m) !== m.exportHash) throw new Error('collab1 evidence missing or changed')
    const diagnostics: typeof import('../../tests/real-agent/ai-failure-diagnostics.ts') = await import(pathToFileURL(join(tree, 'tests/real-agent/ai-failure-diagnostics.ts')).href)
    if (scanCopiedFiles(files, diagnostics.scrubDiagnosticText)) {
      evidence.problems.push('collab1 copied evidence failed existing secret scanner')
      return evidence
    }
    requireRefreshableCodex(modules)
    // A certified failed lane retains diagnostics only. No heavy job ran.
    if (m.outcome === 'FAIL') return evidence
    const lane = await checkCollabLane(files, plan, modules, tree, from, until)
    const heavy = checkCollabHeavy(files, plan, modules)
    evidence.results = heavy.results
    if (!evidence.problems.length) evidence.native = { lane, heavy: heavy.proof }
  } catch (error) { evidence.problems.push(`collab1 part missing or invalid: ${planningRefusalReason(error) ?? 'incomplete evidence'}`) }
  return evidence
}
