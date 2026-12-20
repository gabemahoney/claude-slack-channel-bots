import { randomBytes } from 'node:crypto'
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { durableWriteFileSync } from '../../src/atomic-write.ts'
import { dirname, join } from 'node:path'
import { requireOwnedDirectory } from './context.ts'
import { assertTimingBatch, isTimingJob, selectedJobs, TIMING_POLICY_REFUSAL, type Job, type Plan } from './plan.ts'
import { BOT, BURST_HOSTS, BURST_HOST_MUTEX, BURST_ISOLATION, BURST_PARALLEL_LIMIT, CHANNEL, CLAUDE_SECRET, CODEX_HOST, type BurstIsolation } from './settings.ts'

const HEAVY_EVIDENCE_RESERVE_SECONDS = 600

export interface RecordJob { phase: 'submitting' | 'submitted'; id?: string; host: string | null }
export interface RunState {
  version: 1; canaries: Record<string, string>; plan: Plan; treeHash: string; kitHash: string; packageSha256: string; contexts: Record<string, string>
  mutex: string | null; hosts: string[]; claudeSecret: string; codexHost: string
  latestChecked: boolean; jobs: Record<string, RecordJob>
  burstIsolation?: BurstIsolation // Older kits recorded shared-per-host implicitly.
}
export interface Status {
  id: string; state: string; terminal: boolean; exit_code: number | null
  memory: number; cpus: number; cgroups: string; network: string
  name: string; context_dir: string; requested_host?: string | null; remote_host?: string | null
  build_exit_code?: number | null; reason?: string | null; oom_notes?: string[]
  exclusive?: boolean
}
export interface Scheduler {
  list(): Promise<unknown>
  submit(argv: string[]): Promise<string>
  status(id: string): Promise<Status>
  wait(ids: string[]): Promise<void>
}
export type PlacementState = Pick<RunState, 'jobs' | 'hosts' | 'mutex' | 'burstIsolation'>

// jobsched list rows have no terminal flag. New states must retain the slot.
const TERMINAL_STATES = new Set(['succeeded', 'failed', 'out-of-memory', 'timed-out', 'disk-exceeded', 'cancelled', 'build-failed', 'rejected', 'infrastructure-error'])
interface ExclusiveJob { id: string; name: string; state: string }
export const EXCLUSIVE_LIST_UNAVAILABLE = 'Scheduler list unavailable or invalid; exclusive job not submitted'
export class SchedulerListError extends Error {
  constructor() { super(`${EXCLUSIVE_LIST_UNAVAILABLE}; resume with --resume`) }
}

async function otherExclusiveJobs(scheduler: Scheduler, ownIds: ReadonlySet<string>): Promise<ExclusiveJob[]> {
  try {
    const doc = await scheduler.list()
    if (typeof doc !== 'object' || doc === null || !('jobs' in doc) || !Array.isArray(doc.jobs)) throw new Error('Invalid list')
    if ('unreadable' in doc && (!Array.isArray(doc.unreadable) || doc.unreadable.length !== 0)) throw new Error('Incomplete list')
    const blockers: ExclusiveJob[] = []
    for (const row of doc.jobs) {
      if (typeof row !== 'object' || row === null || typeof row.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(row.id)
        || typeof row.name !== 'string' || typeof row.state !== 'string' || !row.state
        || (row.bot !== null && typeof row.bot !== 'string') || typeof row.exclusive !== 'boolean') throw new Error('Invalid list row')
      if (row.bot === BOT && row.exclusive && !ownIds.has(row.id) && !TERMINAL_STATES.has(row.state)) blockers.push(row)
    }
    return blockers
  } catch {
    throw new SchedulerListError()
  }
}

export function recordedIsolation(state: Pick<RunState, 'burstIsolation'>): BurstIsolation {
  const mode = state.burstIsolation === undefined ? 'shared-per-host' : state.burstIsolation
  if (mode !== 'exclusive-parallel' && mode !== 'exclusive-serial' && mode !== 'exclusive-per-host' && mode !== 'shared-per-host') throw new Error('Invalid burst isolation mode')
  return mode
}
export function unpinnedBursts(isolation: BurstIsolation): boolean {
  return isolation === 'exclusive-parallel' || isolation === 'exclusive-serial'
}
/** Validate every timing intent before any scheduler call or persisted submit. */
export function assertTimingSubmission(state: Pick<RunState, 'plan' | 'burstIsolation'>): void {
  const jobs = selectedJobs(state.plan), timing = jobs.filter(isTimingJob)
  if (timing.length > 1) throw new Error('Lane 2b executor partition drift')
  if (timing.length && recordedIsolation(state) === 'shared-per-host') throw new Error(TIMING_POLICY_REFUSAL)
  for (const job of timing) assertTimingBatch(job)
}
function configuredHost(remote: string | null | undefined, hosts: string[]): string | undefined {
  return typeof remote === 'string' && Array.isArray(hosts) ? hosts.find(host => remote === host || remote.startsWith(host + '.')) : undefined
}

/** Persist only facts used by the verdict. Scheduler diagnostics, arbitrary
 * fields and host suffixes have no place in a retained job record. */
export function evidenceStatus(output: string, state: RunState, key: string, status: Status): Status {
  const job = selectedJobs(state.plan).find(j => j.key === key)
  const { id, terminal, exit_code, memory, cpus, cgroups, network, name, context_dir } = status
  if (!job || id !== state.jobs[key]?.id || terminal !== true || !TERMINAL_STATES.has(status.state) ||
      !(exit_code === null || Number.isSafeInteger(exit_code)) || memory !== job.memory || cpus !== job.cpus ||
      cgroups !== job.cgroups || network !== job.network || name !== jobName(state.plan, job) || context_dir !== jobContext(output, job)) {
    throw new Error('Invalid scheduler status')
  }
  const placement = placementProblem(job, status, state)
  if (placement) throw new Error(placement)
  return { id, state: status.state, terminal, exit_code, memory, cpus, cgroups, network, name, context_dir,
    exclusive: status.exclusive === true,
    requested_host: state.hosts.includes(status.requested_host ?? '') ? status.requested_host : null,
    remote_host: configuredHost(status.remote_host, state.hosts) ?? null,
    oom_notes: status.oom_notes?.length || /OOM/i.test(status.reason ?? '') ? ['OOM'] : [] }
}

/** Execution and final merge enforce the same persisted placement contract. */
export function placementProblem(job: Job, status: Status, state?: PlacementState): string | null {
  if (!isTimingJob(job)) return null
  try { assertTimingBatch(job) } catch { return 'Lane 2b executor partition drift' }
  const record = state?.jobs?.[job.key]
  if (!state || !record || record.phase !== 'submitted' || !record.id || record.id !== status.id) return 'Burst placement has no matching persisted job'
  let isolation: BurstIsolation
  try { isolation = recordedIsolation(state) } catch { return 'Invalid burst isolation mode' }
  if (state.mutex !== null && (typeof state.mutex !== 'string' || state.mutex.length === 0)) return 'Burst placement mode missing'
  if (isolation === 'shared-per-host' || status.exclusive !== true) return 'Burst exclusive placement not confirmed'
  if (unpinnedBursts(isolation)) {
    if (status.requested_host != null) return 'Unpinned burst has a requested host'
    // A queued job has not been placed yet; it still occupies a burst slot.
    if (status.remote_host == null && status.state === 'queued' && !status.terminal && record.host === null) return null
    const host = configuredHost(status.remote_host, state.hosts)
    if (!host || (record.host !== null && record.host !== host)) return 'Burst placed on a different host'
    return null
  }
  if (state.mutex !== null) return null
  if (!record.host || !Array.isArray(state.hosts) || !state.hosts.includes(record.host) || status.requested_host !== record.host
    || (status.remote_host != null && (typeof status.remote_host !== 'string'
      || (status.remote_host !== record.host && !status.remote_host.startsWith(record.host + '.'))))) return 'Burst placed on a different host'
  return null
}
export function saveJson(path: string, value: unknown): void {
  saveText(path, JSON.stringify(value, null, 2) + '\n')
}
export function saveText(path: string, text: string): void {
  requireOwnedDirectory(dirname(path))
  durableWriteFileSync(path, Buffer.from(text), {
    openSync: (file, flags) => openSync(file, flags, 0o600), writeSync, fsyncSync, closeSync, renameSync, unlinkSync,
  })
}
export function jobName(plan: Plan, job: Job): string { return `sl-${plan.commit.slice(0, 20)}-${job.key}` }
export function jobContext(output: string, job: Job): string { return join(output, job.matrix || job.codex ? 'heavy' : 'lane') }
export function submitArgs(output: string, state: RunState, job: Job, host: string | null): string[] {
  if (job.executor !== 'scheduler') throw new Error('Codex jobs belong on collab1, never the scheduler')
  assertTimingSubmission(state)
  if (isTimingJob(job)) {
    if (recordedIsolation(state) === 'shared-per-host') throw new Error(TIMING_POLICY_REFUSAL)
    assertTimingBatch(job)
  }
  if (job.memory % 1024 ** 3 !== 0) throw new Error('Unsupported non-GiB committed memory cap')
  const selectedHeavy = state.plan.selection !== undefined && job.part === 'heavy' && job.matrix !== undefined && /^sel-[1-9][0-9]*$/.test(job.key)
  const args = ['submit', '--context', jobContext(output, job), '--dockerfile', `Dockerfile.${job.key}`, '--name', jobName(state.plan, job),
    '--channel', CHANNEL, '--notify', 'all', '--bot', BOT, '--network', job.network, '--cgroups', job.cgroups,
    '--cpus', String(job.cpus), '--memory', `${job.memory / 1024 ** 3}g`, '--disk', '20g', '--out-max', '1g',
    '--timeout', job.timeoutMinutes % 60 === 0 ? `${job.timeoutMinutes / 60}h` : `${job.timeoutMinutes}m`]
  if (job.part === 'bursts') {
    const isolation = recordedIsolation(state)
    args.push('--exclusive')
    if (unpinnedBursts(isolation) && host !== null) throw new Error('Unpinned burst cannot request a host')
    if (state.mutex !== null) args.push('--host-mutex', state.mutex)
    else if (!unpinnedBursts(isolation)) {
      if (host && state.hosts.includes(host)) args.push('--host', host)
      else throw new Error('Burst has no assigned host')
    }
    const canary = state.canaries[job.key]
    if (!canary || !new RegExp(`^[a-f0-9]{${state.plan.canaryBytes * 2}}$`).test(canary)) throw new Error('Missing persisted burst canary')
    args.push('--env', `SCHED_PIDS_LIMIT=${state.plan.pids}`, '--env', `SCHED_CANARY=${canary}`)
  }
  if (job.part === 'heavy') {
    args.push('--secret', state.claudeSecret)
    for (const [key, value] of Object.entries({ CI_ANTHROPIC_BASE_URL: state.plan.baseUrl, CI_ANTHROPIC_MODEL: state.plan.model, CI_ANTHROPIC_AI_MODEL: state.plan.aiModel })) args.push('--env', `${key}=${value}`)
    if (job.matrix!.runtimeLatest) args.push('--env', `SCHED_RUNTIME_LATEST=${state.plan.latest}`)
  }
  if (selectedHeavy) {
    const deadlineSeconds = job.deadlineSeconds - HEAVY_EVIDENCE_RESERVE_SECONDS
    if (!Number.isSafeInteger(deadlineSeconds) || deadlineSeconds <= 0) throw new Error('Invalid committed shard limit')
    args.push('--env', `SCHED_DEADLINE_S=${deadlineSeconds}`)
  }
  if (job.matrix) args.push('--', 'claude', job.matrix.version, job.matrix.runtimeLatest ? '1' : '0', ...(selectedHeavy ? ['--keep-going'] : []), ...job.matrix.invocations.map(i => `${i.script}:${i.trial}:${i.model}`))
  else args.push('--env', `SCHED_DEADLINE_S=${job.deadlineSeconds}`, '--', ...job.scripts)
  return args
}
export function newState(plan: Plan, treeHash: string, contexts: Record<string, string>, burstIsolation = BURST_ISOLATION): RunState {
  return { version: 1, canaries: Object.fromEntries([...plan.jobs, ...(plan.selectedBurstJob ? [plan.selectedBurstJob] : [])].filter(j => j.part === 'bursts').map(j => [j.key, randomBytes(plan.canaryBytes).toString('hex')])), plan, treeHash, kitHash: '', packageSha256: '', contexts, burstIsolation, mutex: BURST_HOST_MUTEX, hosts: [...BURST_HOSTS], claudeSecret: CLAUDE_SECRET, codexHost: CODEX_HOST, latestChecked: false, jobs: {} }
}

/** Each persisted intent is consumed once, even if submit's reply is lost. */
export async function runJobs(output: string, state: RunState, scheduler: Scheduler, save: () => void): Promise<void> {
  assertTimingSubmission(state)
  if (!state.latestChecked) throw new Error('Pinned AD admission has not passed')
  const isolation = recordedIsolation(state)
  const unpinned = unpinnedBursts(isolation)
  const burstLimit = isolation === 'exclusive-serial' ? 1 : BURST_PARALLEL_LIMIT
  const selected = selectedJobs(state.plan)
  const ids = new Set<string>()
  for (const [key, record] of Object.entries(state.jobs)) {
    const job = selected.find(j => j.key === key)
    if (!job || record.phase !== 'submitted' || !record.id) throw new Error('Unconfirmed submission: inspect jobs.json and scheduler records; never retry submit')
    if (ids.has(record.id)) throw new Error('Duplicate recorded job ID')
    ids.add(record.id)
  }
  const ended = new Set<string>()
  while (ended.size < selected.length) {
    const blockers = new Map<string, ExclusiveJob>()
    const held = new Set<string>()
    const occupied = new Set<string>()
    const active: string[] = []
    let activeBursts = 0
    for (const job of selected) {
      const record = state.jobs[job.key]
      if (!record?.id || ended.has(job.key)) continue
      const status = await scheduler.status(record.id)
      if (status.id !== record.id || status.name !== jobName(state.plan, job) || status.context_dir !== jobContext(output, job)) throw new Error('Scheduler job identity mismatch')
      const placement = placementProblem(job, status, state)
      if (placement) throw new Error(placement)
      if (status.terminal) {
        // An end state with an unconfirmed remote stop cannot release a disk lane.
        if (job.part === 'bursts' && /unconfirmed|unreachable/i.test(status.reason ?? '')) throw new Error('Burst remote stop is unconfirmed; host lane remains held')
        if (job.part === 'bursts' && unpinned && record.host === null) {
          record.host = configuredHost(status.remote_host, state.hosts)!; save()
        }
        ended.add(job.key)
      } else {
        active.push(record.id)
        if (job.part === 'bursts') {
          activeBursts++
          if (isolation === 'exclusive-serial' && activeBursts > 1) throw new Error('Two recorded bursts occupy the serial lane')
          if (isolation === 'exclusive-parallel') {
            if (activeBursts > burstLimit) throw new Error('Recorded bursts exceed the parallel limit')
            const host = configuredHost(status.remote_host, state.hosts)
            if (host && occupied.has(host)) throw new Error('Two exclusive bursts occupy one host')
            if (host) occupied.add(host)
          } else if (!unpinned && state.mutex === null) {
            if (occupied.has(record.host!)) throw new Error('Two recorded bursts occupy one host')
            occupied.add(record.host!)
          }
        }
      }
    }
    for (const job of selected) {
      if (state.jobs[job.key]) continue
      let host: string | null = null
      if (job.part === 'bursts') {
        const others = await otherExclusiveJobs(scheduler, ids)
        if (others.length) {
          for (const other of others) blockers.set(other.id, other)
          held.add(jobName(state.plan, job))
          continue
        }
        if (unpinned) {
          if (activeBursts >= burstLimit) continue
          activeBursts++
        } else if (state.mutex === null) {
          host = state.hosts.find(h => !occupied.has(h)) ?? null
          if (!host) continue
          occupied.add(host)
        }
      }
      const record: RecordJob = { phase: 'submitting', host }
      state.jobs[job.key] = record; save()
      const id = await scheduler.submit(submitArgs(output, state, job, host))
      if (!/^[A-Za-z0-9_-]+$/.test(id) || ids.has(id)) throw new Error('Invalid or duplicate scheduler job ID; intent retained')
      record.id = id; record.phase = 'submitted'; ids.add(id); save()
      active.push(id)
    }
    if (blockers.size) console.log(`sched-lanes: holding ${[...held].join(', ')} for bot's live exclusive jobs: ${[...blockers.values()].map(job => `${job.id} ${job.name} ${job.state}`).join(', ')}`)
    const waiting = [...new Set([...active, ...blockers.keys()])]
    if (waiting.length) await scheduler.wait(waiting)
    else if (ended.size !== selected.length) throw new Error('No eligible host lane')
  }
}

/** Unknown status is unfinished, as is a persisted submit intent without its
 * confirmed job ID. Never conclude a run while remote work might remain. */
export async function hasUnfinishedJobs(state: RunState, scheduler: Scheduler): Promise<boolean> {
  if (!state.jobs) return true
  for (const record of Object.values(state.jobs)) {
    if (record.phase !== 'submitted' || !record.id) return true
    try {
      const status = await scheduler.status(record.id)
      if (status.id !== record.id || status.terminal !== true) return true
    } catch { return true }
  }
  return false
}
