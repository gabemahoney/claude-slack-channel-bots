/** Contained agent control with injected AD and clock. Transcript content is
 * never readiness evidence. A refused or uncertain submission is attempted once. */
import type { GuidedSpec } from './guided-setup.ts'
export interface GuidedRow {
  instance_id: string
  agent: string
  state: string
  session_id?: string
  jsonl_path?: string
  launch_started_at?: string
  state_changed_at?: string
  process_liveness?: string
  last_turn_errored?: boolean | null
  labels?: Record<string, string>
}
export interface GuidedAgentIO {
  ad(args: string[]): Promise<any>
  now(): number
  sleep(ms: number): Promise<void>
  observe?(row: GuidedRow): void
}
export class GuidedWaitingDeadline extends Error {
  constructor() { super('Guided Setup agent-director waiting deadline exceeded') }
}
const refusal = () => new Error('Guided Setup agent-director operation refused or unverified')

/** The native driver uses this same launch contract. No initial input is
 * passed in argv; both agents receive it through structured AD submission. */
export async function spawnGuidedWizard(io: Pick<GuidedAgentIO, 'ad'>, s: GuidedSpec): Promise<GuidedRow> {
  const id = `guided_${s.agent}_${s.nonce}`
  const args = s.agent === 'codex' ? ['-a', 'never', '-s', 'workspace-write', '--model', s.model]
    : ['--permission-mode', 'bypassPermissions']
  const created = await io.ad(['spawn', '--agent', s.agent, '--instance-id', id, '--cwd', s.home,
    ...(s.agent === 'claude' ? ['--delivery', 'typed'] : []), '--', ...args])
  if (created?.instance_id !== id) throw refusal()
  return { instance_id: id, agent: s.agent, state: 'pending' }
}

export function guidedAgent(io: GuidedAgentIO) {
  async function get(id: string): Promise<GuidedRow> {
    const r = await io.ad(['get', '--instance-id', id])
    if (r?.instance_id !== id) throw refusal()
    io.observe?.(r)
    return r
  }
  async function waiting(id: string, deadline: number, previous?: GuidedRow): Promise<GuidedRow> {
    while (io.now() < deadline) {
      const r = await get(id)
      if (!['pending', 'working', 'waiting'].includes(r.state) || r.last_turn_errored === true) throw refusal()
      if (previous?.session_id && r.session_id !== previous.session_id) throw refusal()
      if (r.state === 'waiting' && (!previous || (r.state_changed_at !== previous.state_changed_at
        && Number.isFinite(Date.parse(r.state_changed_at ?? '')) && Date.parse(r.state_changed_at!) > Date.parse(previous.state_changed_at ?? '')))) return r
      await io.sleep(Math.min(500, deadline - io.now()))
    }
    throw new GuidedWaitingDeadline()
  }
  return {
    get, waiting,
    async submit(id: string, text: string, deadline: number): Promise<GuidedRow> {
      const before = await waiting(id, deadline)
      if (!Number.isFinite(Date.parse(before.state_changed_at ?? ''))) throw refusal()
      const sent = await io.ad(['send-keys', '--instance-id', id, '--text', text])
      // Uncovered typed sends return {} or native proof. A held/uncertain
      // Result never authorizes a retry or a next wizard turn.
      if (!sent || typeof sent !== 'object' || Array.isArray(sent)
        || (sent.class !== undefined && sent.class !== 'delivered_confirmed')
        || (sent.outcome !== undefined && sent.outcome !== 'submitted')) throw refusal()
      return waiting(id, deadline, before)
    },
    async retire(id: string): Promise<void> {
      const before = await get(id)
      if (['ended', 'missing'].includes(before.state)) {
        if (before.process_liveness !== 'exited') throw refusal()
        return
      }
      await io.ad(['kill', '--instance-id', id])
      if (before.state === 'pending') {
        const launch = Date.parse(before.launch_started_at ?? '')
        if (!Number.isFinite(launch)) throw refusal()
        // Bounded chunks let cancellation run while AD's grace elapses.
        while (io.now() < launch + 60_000) await io.sleep(Math.min(5_000, launch + 60_000 - io.now()))
      }
      for (let n = 0; n < 4; n++) {
        if (n === 3) await io.ad(['kill', '--instance-id', id])
        await io.sleep(5_000)
        await io.ad(['sweep'])
        const after = await get(id)
        if (['ended', 'missing'].includes(after.state) && after.process_liveness === 'exited') return
      }
      throw refusal()
    },
  }
}
