/** Contained agent control with injected AD and clock. Transcript content is
 * never readiness evidence. A refused or uncertain submission is attempted once. */
import { createHash } from 'node:crypto'
import { GUIDED_AD_STATES } from './guided-diagnostics.ts'
import type { GuidedSpec } from './guided-setup.ts'
export interface GuidedRow {
  instance_id: string
  agent: string
  state: string
  cwd?: string
  started_at?: string
  tmux_session_name?: string
  session_id?: string
  jsonl_path?: string
  launch_started_at?: string | null
  liveness_note?: string | null
  state_changed_at?: string
  process_liveness?: string
  last_turn_errored?: boolean | null
  labels?: Record<string, string>
}
export interface GuidedBotLaunch {
  spec: GuidedSpec
  requestedAt: number
  row?: GuidedRow
}
export interface GuidedAgentIO {
  ad(args: string[]): Promise<any>
  now(): number
  sleep(ms: number): Promise<void>
  observe?(row: GuidedRow): void
  bot?: GuidedBotLaunch
}
export class GuidedWaitingDeadline extends Error {
  constructor() { super('Guided Setup agent-director waiting deadline exceeded') }
}
const refusal = () => new Error('Guided Setup agent-director operation refused or unverified')

function rowTime(stamp: string | null | undefined): number {
  if (typeof stamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(stamp)) throw refusal()
  const ms = Date.parse(stamp)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== stamp.slice(0, 19)) throw refusal()
  return ms
}

// A fresh scenario has unique, canonical paths. Match the identity labels
// from buildSpawnParams without loading the server into the live runner.
function verifyBot(launch: GuidedBotLaunch, prior: GuidedRow | undefined, row: GuidedRow, now: number) {
  const { spec, requestedAt } = launch
  const digest = (value: string) => createHash('sha256').update(value).digest('hex')
  const labels = row.labels
  if (row.instance_id !== `cscb_${spec.name}` || row.agent !== 'codex' || row.cwd !== spec.directory
    || (row.tmux_session_name !== undefined && row.tmux_session_name !== `slack_bot_${spec.name}`)
    || row.liveness_note === 'provenance_conflict' || !GUIDED_AD_STATES.some(state => state === row.state)
    || labels?.service !== 'cscb' || labels.persona !== spec.name
    || labels.cscb_server !== digest(spec.state).slice(0, 12) || labels.config_dir !== digest(spec.folder).slice(0, 12)
    || labels.model !== digest(spec.model)) throw refusal()

  // started_at identifies the inserted row, sometimes at whole-second
  // precision. Only launch_started_at identifies a pending launch. Codex
  // can reach waiting with an empty session before its first input.
  const stamp = row.started_at
  const inserted = rowTime(stamp)
  const earliest = stamp?.includes('.') ? requestedAt : Math.floor(requestedAt / 1000) * 1000
  if (inserted < earliest || inserted > now || (prior && prior.started_at !== stamp)
    || typeof row.session_id !== 'string'
    || (prior?.session_id && prior.session_id !== row.session_id)) throw refusal()
  // A first read after pending can disprove ownership even within the
  // insertion second. A recent state change alone cannot prove a launch.
  if (!prior && row.state !== 'pending' && rowTime(row.state_changed_at) < requestedAt) throw refusal()
  if (row.state === 'pending' || row.launch_started_at != null) {
    const start = rowTime(row.launch_started_at)
    if (start < requestedAt || start > now
      || (prior && prior.launch_started_at !== row.launch_started_at)) throw refusal()
  }
}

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
    // A failed later read must revoke the earlier teardown authority.
    const prior = io.bot?.row
    if (io.bot) io.bot.row = undefined
    const r = await io.ad(['get', '--instance-id', id])
    if (r?.instance_id !== id) throw refusal()
    if (io.bot) {
      verifyBot(io.bot, prior, r, io.now())
      io.bot.row = r
    }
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
