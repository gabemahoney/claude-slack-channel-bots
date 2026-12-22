import { burstIntegrityProblems, type BurstIdentity } from './integrity.ts'
import type { MatrixResult } from '../real-agent-matrix.ts'
import { assertCoverage, assertSelection, planningRefusalReason, requireCollabCodex, selectedJobs, type Job, type Modules, type Plan } from './plan.ts'
import { jobContext, jobName, placementProblem, type PlacementState, type Status } from './scheduler.ts'
import { PARTS } from './settings.ts'
import type { CollabEvidence } from './collab1.ts'
import { readCheckedFile } from './context.ts'
import { join } from 'node:path'

export interface Evidence {
  key: string; id: string; status: Status | null; runLog: string | null
  oomKilled: boolean | null; oomNotes: string[]; redacted: boolean; collectionProblems: string[]
}
export interface CandidateIdentity { runtime: string; commit: string; client: string }
type Outcome = 'PASS' | 'FAIL' | 'not selected'
export interface Verdict {
  outcome: 'PASS' | 'FAIL'; commit: string; reasons: string[]
  parts: Record<string, Outcome>; heavy: Outcome
  results: Record<string, MatrixResult[]>
  candidate?: CandidateIdentity | null
  jobs?: Record<string, Outcome>
}
/** Only actual overlay output, never a Dockerfile command or arbitrary log text. */
function candidateIdentity(output: string, job: Job): CandidateIdentity {
  const path = join(output, 'jobs', job.key, 'build.log')
  const version = '[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?'
  const marker = new RegExp(`^candidate AD overlay: runtime=(${version}) commit=([a-fA-F0-9]{7,64}) client=(${version}) \\(local dist\\)$`)
  let identity: CandidateIdentity | undefined
  for (const raw of readCheckedFile(path).toString().split('\n')) {
    // Classic builds emit the line directly; BuildKit prefixes output with step/time.
    const line = raw.replace(/\r$/, '').replace(/^#[0-9]+ [0-9]+(?:\.[0-9]+)? /, '')
    if (!line.startsWith('candidate AD overlay:')) continue
    const match = line.length <= 512 ? marker.exec(line) : null
    if (!match || match[1]!.startsWith('0.0.0')) throw new Error('candidate overlay identity malformed')
    const found = { runtime: match[1]!, commit: match[2]!, client: match[3]! }
    if (identity && JSON.stringify(found) !== JSON.stringify(identity)) throw new Error('candidate overlay identities differ')
    identity = found
  }
  if (!identity) throw new Error('candidate overlay identity missing')
  return identity
}
export function laneProblems(job: Job, log: string): string[] {
  const lines = log.split('\n').filter(l => l.startsWith('SCHED-LANES') && !l.startsWith('SCHED-LANES-EVIDENCE-MODE '))
  const expected = job.scripts.map(s => `SCHED-LANES-EXPECT ${s}`)
  if (lines.length !== job.scripts.length * 2 + 2) return ['missing, extra or duplicate lane protocol line']
  const problems: string[] = []
  expected.forEach((line, i) => { if (lines[i] !== line) problems.push('missing, duplicate or malformed EXPECT') })
  job.scripts.forEach((script, i) => {
    const words = lines[expected.length + i]!.split(' ')
    if (words.length !== 4 || words[0] !== 'SCHED-LANES-SCRIPT' || words[1] !== script || words[2] !== 'pass' || !/^[0-9]+(?:\.[0-9]+)?$/.test(words[3]!)) problems.push(`script not passed or malformed: ${script}`)
  })
  if (lines.at(-2) !== 'SCHED-LANES-RUNNER done') problems.push('runner unfinished/deadline/exited')
  if (lines.at(-1) !== `SCHED-LANES PASS: ${job.scripts.length}/${job.scripts.length} scripts passed`) problems.push('lane verdict missing or failed')
  return problems
}
export function schedulerProblems(output: string, plan: Plan, job: Job, evidence: Evidence, state?: PlacementState): string[] {
  const s = evidence.status, problems: string[] = [...evidence.collectionProblems]
  if (!s || s.id !== evidence.id || !s.terminal || s.state !== 'succeeded' || s.exit_code !== 0) problems.push(`scheduler state ${s?.state ?? 'missing'} / exit ${s?.exit_code ?? 'missing'}`)
  if (s && (s.memory !== job.memory || s.cpus !== job.cpus || s.cgroups !== job.cgroups || s.network !== job.network)) problems.push('scheduler caps or isolation differ')
  if (s && (s.name !== jobName(plan, job) || s.context_dir !== jobContext(output, job))) problems.push('scheduler job identity differs')
  const placement = s && placementProblem(job, s, state)
  if (placement) problems.push(placement)
  if (evidence.oomKilled !== false || evidence.oomNotes.length || s?.oom_notes?.length || /OOM/i.test(s?.reason ?? '')) problems.push('OOM observed or unknown')
  if (evidence.runLog === null) problems.push('missing run.log')
  if (evidence.runLog?.trimEnd().split('\n').at(-1)?.startsWith('VERDICT: FAIL')) problems.push('scheduler verdict guard: FAIL with exit 0')
  if (evidence.redacted || evidence.runLog?.includes('[REDACTED:')) problems.push('secret redaction marker in retrieved evidence')
  return problems
}
export function mergeVerdict(output: string, plan: Plan, evidence: Evidence[], modules: Modules, collab: CollabEvidence = { problems: ['collab1 part missing'], results: [] }, identity?: BurstIdentity & PlacementState): Verdict {
  const reasons: string[] = [], results: Record<string, MatrixResult[]> = {}
  const chosen = selectedJobs(plan)
  const jobs = plan.selection ? chosen : plan.jobs.filter(job => job.executor === 'scheduler')
  const outcomes: Record<string, Outcome> = Object.fromEntries([...plan.jobs, ...(plan.selectedBurstJob ? [plan.selectedBurstJob] : []), ...(plan.selectedHeavyJobs ?? [])].map(job => [job.key, 'not selected']))
  const parts: Record<string, Outcome> = Object.fromEntries(PARTS.map(p => [p, plan.selection && !chosen.some(job => job.part === p) ? 'not selected' : 'PASS']))
  try { assertCoverage(plan, modules); assertSelection(plan, modules) } catch (error) { reasons.push(planningRefusalReason(error) ?? 'preparation/resume failed'); for (const p of PARTS) parts[p] = 'FAIL' }
  const seenIds = new Set<string>()
  let candidate: CandidateIdentity | undefined
  for (const item of evidence) {
    if (seenIds.has(item.id) || !jobs.some(j => j.key === item.key)) reasons.push('duplicate job ID or extra job evidence')
    seenIds.add(item.id)
  }
  for (const job of jobs) {
    const matches = evidence.filter(e => e.key === job.key)
    const problems: string[] = []
    outcomes[job.key] = 'PASS'
    if (!plan.parts.includes(job.part)) problems.push('part not run')
    if (matches.length !== 1) problems.push(`job exists ${matches.length} times, expected exactly once`)
    const item = matches.length === 1 ? matches[0]! : undefined
    if (item) {
      problems.push(...schedulerProblems(output, plan, job, item, identity))
      if (plan.candidate && plan.parts.includes(job.part) && !item.collectionProblems.length) {
        try {
          const found = candidateIdentity(output, job)
          if (candidate && JSON.stringify(found) !== JSON.stringify(candidate)) throw new Error('candidate overlay identities differ')
          candidate = found
        } catch { problems.push('candidate overlay build identity missing, invalid or inconsistent') }
      }
      if (item.runLog !== null) {
        if (!job.matrix && !job.codex) problems.push(...laneProblems(job, item.runLog))
        else {
          const rows: MatrixResult[] = []
          try {
            for (const line of item.runLog.split('\n')) {
              if (!line.startsWith('real-agent-result')) continue
              const row = modules.matrix.parseResultLine(line)
              if (!row) throw new Error('Malformed result prefix')
              rows.push(row)
            }
            if (job.matrix) modules.matrix.assertJobComplete(job.matrix, rows, plan.model, plan.aiModel)
            else modules.matrix.assertCodexJobComplete(job.codex!, rows, plan.codexModel)
            const markers = item.runLog.split('\n').filter(l => l.startsWith('SCHED-LANES-HEAVY'))
            if (markers.length !== 1 || markers[0] !== 'SCHED-LANES-HEAVY PASS') throw new Error('Heavy entry did not finish and collect evidence')
          } catch { problems.push('heavy invocation/result contract incomplete or failed') }
          results[job.key] = rows
        }
      }
    }
    if (problems.length) { outcomes[job.key] = 'FAIL'; parts[job.part] = 'FAIL'; reasons.push(...problems.map(p => `${job.key}: ${p}`)) }
  }
  // Never reopen a stale destination after collection refused to refresh it.
  const integrity = jobs.some(job => job.part === 'bursts' && !evidence.some(e => e.key === job.key && !e.collectionProblems.length))
    ? ['burst integrity: evidence unavailable'] : burstIntegrityProblems(output, plan, modules, identity)
  if (integrity.length) { parts.bursts = 'FAIL'; reasons.push(...integrity) }
  if (plan.selection) {
    if (collab.results.length || collab.manifest || collab.proof || collab.native || collab.problems.includes('evidence for unselected collab1 part')) reasons.push('extra evidence for unselected collab1 part')
  } else if (!plan.parts.includes('codex') || collab.problems.length) {
    parts.codex = 'FAIL'
    reasons.push(...(!plan.parts.includes('codex') ? ['collab1 Codex part not run'] : collab.problems))
  } else {
    try {
      requireCollabCodex(modules)
      if (collab.manifest?.outcome !== 'PASS' || collab.manifest.heavySite != null ||
          !collab.native || !modules.ci.isCodexImageProof(collab.native.lane) ||
          !modules.ci.isCodexImageProof(collab.native.heavy)) throw new Error('Missing native evidence')
      modules.matrix.assertCodexJobComplete(plan.jobs.find(j => j.codex)!.codex!, collab.results, plan.codexModel, collab.native.heavy.imageId)
    } catch {
      parts.codex = 'FAIL'
      reasons.push('collab1 native Codex evidence missing or inconsistent')
    }
  }
  if (!plan.selection) results['job-codex'] = collab.results
  return { outcome: reasons.length ? 'FAIL' : 'PASS', commit: plan.commit, reasons, parts,
    heavy: plan.selection ? parts.heavy : parts.heavy === 'PASS' && parts.codex === 'PASS' && !reasons.includes('duplicate job ID or extra job evidence') ? 'PASS' : 'FAIL', results,
    ...(plan.selection ? { jobs: outcomes } : {}),
    ...(plan.candidate ? { candidate: candidate ?? null } : {}) }
}
