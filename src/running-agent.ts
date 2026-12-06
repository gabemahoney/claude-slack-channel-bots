import { agentProfileForRow, supportedRowAgentOf, type AgentProfile, type SupportedAgent } from './agent-profiles.ts'
import { personaInstanceId } from './persona-identity.ts'

/** Identity evidence only: no readiness, ownership or liveness authority. */
export type RunningAgent = SupportedAgent | undefined

/** Existing AD provenance only; an absent field supplies no launch evidence. */
export interface RunningAgentRowObservation {
  readonly instance_id: string
  readonly agent: RunningAgent
  readonly session_id?: string
  readonly started_at?: string
  readonly launch_started_at?: string | null
}

const runningAgents = new Map<string, { agent: RunningAgent; row?: RunningAgentRowObservation }>()
// Only outstanding AD reads are tracked; no persistent observation sequence.
const pendingReads = new Map<string, Set<{ current: boolean }>>()
const rowObservers = new Map<string, Set<(row: RunningAgentRowObservation) => void>>()

/** A read begun before a launch or teardown cannot republish the old row. */
export function beginRunningAgentRead(key: string) {
  const read = { current: true }
  let reads = pendingReads.get(key)
  if (!reads) { reads = new Set(); pendingReads.set(key, reads) }
  reads.add(read)
  return {
    current: () => read.current,
    finish: () => {
      reads.delete(read)
      if (pendingReads.get(key) === reads && reads.size === 0) pendingReads.delete(key)
    },
  }
}

export function invalidateRunningAgentReads(key: string): void {
  for (const read of pendingReads.get(key) ?? []) read.current = false
  pendingReads.delete(key)
}

/** A launch compares observations with the row it replaced, not notification timing. */
export function watchRunningAgentRows(key: string, observed: (row: RunningAgentRowObservation, predecessor: RunningAgentRowObservation | undefined) => void): () => void {
  const predecessor = runningAgents.get(key)?.row
  const observer = (row: RunningAgentRowObservation) => observed(row, predecessor)
  let observers = rowObservers.get(key)
  if (!observers) { observers = new Set(); rowObservers.set(key, observers) }
  observers.add(observer)
  return () => {
    observers.delete(observer)
    if (rowObservers.get(key) === observers && observers.size === 0) rowObservers.delete(key)
  }
}

export function runningAgentOf(key: string): RunningAgent {
  return runningAgents.get(key)?.agent
}

export function runningAgentProfileOf(key: string): AgentProfile | undefined {
  return agentProfileForRow(runningAgentOf(key))
}

/** Callers pass complete get/list rows, after their lifetime/launch guards. */
export function observeRunningAgentRow(key: string, row: Omit<RunningAgentRowObservation, 'agent'> & { agent: unknown }): void {
  if (row?.instance_id !== personaInstanceId(key)) return
  const observed: RunningAgentRowObservation = {
    instance_id: row.instance_id, agent: supportedRowAgentOf(row.agent),
    session_id: row.session_id, started_at: row.started_at, launch_started_at: row.launch_started_at,
  }
  runningAgents.set(key, { agent: observed.agent, row: observed })
  for (const observer of rowObservers.get(key) ?? []) observer(observed)
}

/** The Agent of the actual launch payload or deciding resume row, never live config. */
export function recordRunningAgentLaunch(key: string, agent: RunningAgent): void {
  invalidateRunningAgentReads(key)
  setRunningAgent(key, agent)
}

function setRunningAgent(key: string, agent: RunningAgent): void {
  const supported = supportedRowAgentOf(agent)
  if (supported === undefined) runningAgents.delete(key)
  else runningAgents.set(key, { agent: supported })
}

export function forgetRunningAgent(key: string): void {
  invalidateRunningAgentReads(key)
  runningAgents.delete(key)
}

export function _resetRunningAgents(): void {
  for (const key of pendingReads.keys()) invalidateRunningAgentReads(key)
  rowObservers.clear()
  runningAgents.clear()
}
