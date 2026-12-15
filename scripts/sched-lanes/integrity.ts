/** Scheduler adaptation of the archived /ci runner's retained-file checks.
 * Container construction/isolation belongs to jobsched; never read raw inspect.
 */
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { IntegrityInputs, IntegrityEvidence, IntegrityShard, ShardFilesEvidence, Failure } from '../ci-run.ts'
import { selectedJobs, type Modules, type Plan } from './plan.ts'

export interface BurstIdentity { packageSha256: string; canaries: Record<string, string> }

/** Use actual retained files, with job-index shard numbers only for the
 * cross-job canary/dependency comparison. No synthetic pass records. */
export function burstIntegrityProblems(output: string, plan: Plan, { ci }: Modules, identity?: BurstIdentity): string[] {
  const jobs = (plan.selection ? selectedJobs(plan) : plan.jobs).filter(j => j.part === 'bursts'), problems: string[] = []
  if (plan.selection && !jobs.length) return problems
  const canaries = jobs.map(j => identity?.canaries?.[j.key] ?? '')
  if (!identity || !/^[a-f0-9]{64}$/.test(identity.packageSha256)
    || canaries.some(c => !new RegExp(`^[a-f0-9]{${ci.CANARY_LENGTH}}$`).test(c))
    || new Set(canaries).size !== jobs.length) return ['burst integrity: missing, invalid or duplicate expected package/canary identity']
  const shards: IntegrityShard[] = [], files: ShardFilesEvidence[] = []
  const assignment = jobs.map((job, i) => ({ shard: i + 1, assigned: job.scripts, expectedSeconds: job.expectedSeconds, limitMinutes: job.deadlineSeconds / 60 }))
  const inputs: IntegrityInputs = { runDir: output, expectedScripts: [...new Set(jobs.flatMap(j => j.scripts))], assignment, shards,
    pinnedImageId: null, packageSha256: identity.packageSha256, tarballPath: null, faults: [], firingRecords: [],
    runState: { shardsScheduled: true, imageBuildFailed: false, stopTime: null } }
  // The runner's details can quote an unexpected file name. Report only its
  // check and job identity; untrusted paths/content never enter the verdict.
  const failures = (items: readonly Failure[], prefix: string) => {
    for (const failure of items) problems.push(`${prefix}: ${failure.failureClass?.kind === 'integrity' ? failure.failureClass.check : 'integrity'} failed`)
  }
  for (const [i, job] of jobs.entries()) {
    const out = join(output, 'jobs', job.key, 'out'), root = join(out, 'runner'), dir = join(root, 'shard-1')
    try {
      if (!lstatSync(out).isDirectory() || JSON.stringify(readdirSync(out)) !== '["runner"]'
        || !lstatSync(root).isDirectory() || !lstatSync(dir).isDirectory()) throw new Error('incomplete runner export')
      const retained = ci.readIntegrityEvidence(root, [1], canaries)
      const scripts = ci.readShardScripts(dir, job.scripts)
      const endedNormally = ci.shardEndedNormally(scripts)
      if (!endedNormally || scripts.kind !== 'readable' || scripts.inProgress !== null || scripts.scripts.some(s => s.result !== 'pass')) {
        problems.push(`${job.key}: retained runner results incomplete or failed`)
      }
      for (const script of job.scripts) {
        if (!lstatSync(join(dir, `${script}.log`)).isFile()) throw new Error('missing script log')
      }
      const shard: IntegrityShard = { shard: i + 1, endedNormally, canary: canaries[i]!, start: null, inspection: null }
      shards.push(shard)
      files.push({ ...retained.shards[0]!, shard: i + 1 })
      failures(ci.checkResultsOwnership({ ...inputs, runDir: root, assignment: [{ ...assignment[i]!, shard: 1 }], shards: [{ ...shard, shard: 1 }] }, retained), job.key)
    } catch { problems.push(`${job.key}: missing, unsafe or partial retained runner evidence`) }
  }
  const retained: IntegrityEvidence = { runDir: { kind: 'listed', entries: [] }, shards: files }
  failures(ci.checkFaultFired(inputs), 'bursts')
  failures(ci.checkScheduleCoverage(inputs), 'bursts')
  failures(ci.checkResultsCanary(inputs, retained), 'bursts')
  failures(ci.checkResultCoverage(inputs, retained), 'bursts')
  failures(ci.checkPackageHash(inputs, retained), 'bursts')
  failures(ci.checkDependencySet(inputs, retained), 'bursts')
  return problems
}
