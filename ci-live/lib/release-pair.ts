/** R116's named two-agent profile. Pure policy; FAKE observations never earn REAL credit. */
import { createHash } from 'node:crypto'
import type { GuidedRow } from './guided-agent.ts'

export const PAIR_ROOT = '/home/testuser/cscb-live/guided/release-pair'
export const PAIR_PHASES = ['pair-prepare', 'pair-observe', 'pair-restart', 'pair-resume', 'pair-close'] as const
export const PAIR_CASES = ['RP-01', 'RP-02', 'RP-CX-01', 'RP-CL-01', 'RP-CX-02', 'RP-CL-02',
  'RP-CX-03', 'RP-CL-03', 'RP-CX-04', 'RP-CL-04', 'RP-09'] as const
export const AUTHORITY_KINDS = ['semantics', 'current_facts', 'admission', 'interpreter', 'socket', 'client', 'capsule_trust'] as const
export const hex40 = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{40}$/.test(x)
export const hex64 = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)
export const recordReference = (x: unknown): x is string => typeof x === 'string'
  && Buffer.byteLength(x, 'utf8') > 0 && Buffer.byteLength(x, 'utf8') <= 1024 && x === x.trim()
  && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(x) && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(x)
export const digest = (x: string | Uint8Array) => createHash('sha256').update(x).digest('hex')
export function requirePair(ok: unknown, code: string): asserts ok { if (!ok) throw new Error(code) }

export interface PairBinding {
  schema: 'r116-release-pair-binding-v1'
  run: string
  source: { commit: string; tree: string }
  release: { commit: string; tree: string; version: '0.20.1'; receiptSha256: string }
  c: { lineage: string; selectionSha256: string; job: string; commit: string; submittedAt: string }
  pack: { path: string; sha256: string }
  suite: { path: string; sha256: string }
  endpoint: { profileSha256: string; capsuleSha256: string }
  admission: PairAdmission
  models: { codex: string; claude: string; claudeBaseUrl: string }
}
export interface PairAdmission {
  reference: string
  windowStart: string
  windowEnd: string
  recoveryAfterWindowEnd: boolean
  argvSha256: Record<'prepare' | 'start' | 'collect' | 'stop', string>
  authorities: Record<typeof AUTHORITY_KINDS[number], { state: 'SEALED'; recordSha256: string; value: unknown }>
  cost: { owner: 'pgm'; monitorReference: string; hourlyStopUsd: 30; accountWindowMinutes: 30 }
  context: { callLimit: 16; timeoutMs: 2000; outputBytes: 4096; automaticRetry: false }
}
function canonical(value: any): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}'
  return JSON.stringify(value)
}
export function admitPair(binding: PairBinding, now: number, verb: 'prepare' | 'start' | 'collect' | 'stop' = 'start', argv?: readonly string[]) {
  requirePair(binding?.schema === 'r116-release-pair-binding-v1' && /^[a-z0-9-]{8,80}$/.test(binding.run), 'PAIR_BINDING')
  requirePair(hex40(binding.source?.commit) && hex40(binding.source?.tree)
    && hex40(binding.release?.commit) && hex40(binding.release?.tree) && binding.release.version === '0.20.1'
    && hex64(binding.release.receiptSha256), 'PAIR_RELEASE')
  requirePair(binding.c?.commit === binding.source.commit && /^j[0-9]{14}-[a-f0-9]{6}$/.test(binding.c.job)
    && binding.c.lineage.startsWith('/') && hex64(binding.c.selectionSha256)
    && Number.isFinite(Date.parse(binding.c.submittedAt)), 'PAIR_C_SUBMISSION')
  requirePair(binding.pack?.path.startsWith('/') && hex64(binding.pack.sha256)
    && binding.suite?.path.startsWith('/') && hex64(binding.suite.sha256), 'PAIR_PACK_SUITE')
  requirePair(binding.models?.codex === 'gpt-6.1-sol' && binding.models.claude === 'azure/anthropic/claude-opus-5-5'
    && binding.models.claudeBaseUrl === 'https://inference-api.nvidia.com', 'PAIR_PROVIDER')
  const a = binding.admission
  requirePair(a && recordReference(a.reference) && typeof a.recoveryAfterWindowEnd === 'boolean', 'PAIR_ADMISSION')
  requirePair(Object.keys(a.authorities ?? {}).sort().join() === [...AUTHORITY_KINDS].sort().join(), 'PAIR_AUTHORITIES')
  for (const kind of AUTHORITY_KINDS) {
    const record = a.authorities[kind]
    requirePair(record?.state === 'SEALED' && record.value !== null && record.value !== undefined
      && hex64(record.recordSha256) && digest(canonical(record.value)) === record.recordSha256, 'PAIR_AUTHORITY:' + kind)
  }
  const sem = a.authorities.semantics.value as any, facts = a.authorities.current_facts.value as any
  const client = a.authorities.client.value as any, socket = a.authorities.socket.value as any
  const trust = a.authorities.capsule_trust.value as any
  requirePair(Object.keys(trust).sort().join() === ['current_facts', 'mi_admission', 'run_tuple', 'semantics_review', 'user_permission'].sort().join()
    && Object.values(trust).every(v => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0), 'PAIR_ENDPOINT_TRUST')
  requirePair(hex64(binding.endpoint?.profileSha256) && hex64(binding.endpoint?.capsuleSha256)
    && sem.profileSha256 === binding.endpoint.profileSha256 && sem.sourceCommit === binding.release.commit
    && [...Array.from({ length: 10 }, (_, i) => `S${i + 1}`), 'T2_heavy_tmpdir_irrelevant', 'T3_ci_cwd_equal'].every(k => sem[k] === true)
    && sem.client_version === client.version && facts.client_version === client.version && client.path === '/usr/bin/docker'
    && hex64(client.sha256) && client.sha256 === facts.client_sha256 && facts.socket === socket.path
    && facts.run_bound === true && facts.run === binding.run, 'PAIR_ENDPOINT_PROOF')
  // Admission is sealed over this new profile's concrete vectors and identities. A legacy
  // collab1 grant or an unrelated sealed record cannot authorize the new workload.
  requirePair(canonical(a.authorities.admission.value) === canonical({ profile: 'release-pair', run: binding.run,
    source: binding.source, release: binding.release, c: binding.c, pack: binding.pack, reference: a.reference,
    windowStart: a.windowStart, windowEnd: a.windowEnd, recoveryAfterWindowEnd: a.recoveryAfterWindowEnd,
    argvSha256: a.argvSha256 }), 'PAIR_ADMISSION_BINDING')
  requirePair(a.cost?.owner === 'pgm' && recordReference(a.cost.monitorReference) && a.cost.hourlyStopUsd === 30
    && a.cost.accountWindowMinutes === 30, 'PAIR_COST_MONITOR')
  requirePair(canonical(a.context) === canonical({ callLimit: 16, timeoutMs: 2000, outputBytes: 4096, automaticRetry: false }), 'PAIR_CONTEXT_LIMITS')
  requirePair(Object.keys(a.argvSha256 ?? {}).sort().join() === ['collect', 'prepare', 'start', 'stop'].join()
    && Object.values(a.argvSha256).every(hex64), 'PAIR_ARGV')
  if (argv) requirePair(digest(argv.join('\0') + '\0') === a.argvSha256[verb], 'PAIR_ARGV')
  const start = Date.parse(a.windowStart), end = Date.parse(a.windowEnd)
  requirePair(Number.isFinite(start) && Number.isFinite(end) && start < end && (verb === 'prepare' || now >= start)
    && (now < end || (a.recoveryAfterWindowEnd && (verb === 'collect' || verb === 'stop'))), 'PAIR_WINDOW')
}

export type PairAgent = 'codex' | 'claude'
export interface PairObservation {
  producer: 'INSTALLED_NATIVE_PAIR' | 'FAKE_DEPENDENCIES'
  agent: PairAgent
  row: GuidedRow
  model: string
  provider: 'codex-login' | 'inferencehub-api'
  apiOnly: boolean
  input: { channel: string; ts: string; user: string; received: boolean; durable: boolean; nonce: string }
  reply: { channel: string; ts: string; thread: string; user: string; bot: string; text: string; nativeTool: boolean; count: number }
  usage: number
  transcriptSha256: string
  journalSha256: string
}
export function verifyPairRow(row: GuidedRow, agent: PairAgent, initial?: GuidedRow) {
  const letter = agent === 'codex' ? 'a' : 'b', name = `persona_${letter}`
  requirePair(row?.instance_id === `cscb_${name}` && row.agent === agent
    && row.cwd === `/home/testuser/cscb-live/${letter}` && row.labels?.service === 'cscb'
    && row.labels.persona === name && row.labels.cscb_server === digest('/home/testuser/.config/claude-slack-channel-bots').slice(0, 12)
    && row.labels.config_dir === digest(`${PAIR_ROOT}/${agent}-home`).slice(0, 12)
    && typeof row.started_at === 'string' && Number.isFinite(Date.parse(row.started_at))
    && row.liveness_note !== 'provenance_conflict' && typeof row.session_id === 'string', 'PAIR_OWNERSHIP')
  if (initial) requirePair(row.instance_id === initial.instance_id && row.started_at === initial.started_at
    && (!initial.session_id || row.session_id === initial.session_id), 'PAIR_RETAINED_SESSION')
}
export function verifyPairObservation(binding: PairBinding, o: PairObservation, expected: {
  agent: PairAgent; channel: string; ts: string; user: string; botUser: string; botId: string; nonce: string; initial?: GuidedRow
}) {
  verifyPairRow(o.row, expected.agent, expected.initial)
  requirePair(o.agent === expected.agent && o.model === binding.models[expected.agent]
    && o.row.labels?.model === digest(o.model), 'PAIR_MODEL')
  requirePair(o.provider === (o.agent === 'codex' ? 'codex-login' : 'inferencehub-api') && o.apiOnly, 'PAIR_PROVIDER')
  requirePair(o.input?.channel === expected.channel && o.input.ts === expected.ts && o.input.user === expected.user
    && o.input.received && o.input.durable && o.input.nonce === expected.nonce, 'PAIR_INPUT_RECEIPT')
  requirePair(o.reply?.channel === expected.channel && o.reply.thread === expected.ts && o.reply.user === expected.botUser
    && o.reply.bot === expected.botId && /^\d{9,11}\.\d{6}$/.test(o.reply.ts) && o.reply.ts > expected.ts
    && o.reply.text === expected.nonce && o.reply.nativeTool && o.reply.count === 1, 'PAIR_REPLY_CORRELATION')
  requirePair(o.usage > 0 && hex64(o.transcriptSha256) && hex64(o.journalSha256) && !!o.row.session_id, 'PAIR_NATIVE_EVIDENCE')
  return o.producer === 'INSTALLED_NATIVE_PAIR' ? 'REAL_OBSERVATION' : 'FAKE_NO_CREDIT'
}

/** Full population is compared with checked-in discovery, never a supplied case count. */
export function verifySuitePopulation(expected: readonly string[], actual: readonly { fileName: string; result: string }[]) {
  requirePair(expected.length > 0 && new Set(expected).size === expected.length
    && new Set(actual.map(r => r.fileName)).size === actual.length && actual.length === expected.length
    && actual.every(r => expected.includes(r.fileName) && r.result === 'pass'), 'PAIR_INCOMPLETE_SUITE')
}
export function pairCredit(producer: 'REAL_RUNNER' | 'FAKE_DEPENDENCIES', observations: readonly PairObservation[], cleanup: {
  stopped: boolean; scanned: boolean; retired: boolean; credentialsClosed: boolean; hostUnchanged: boolean
}, cases: readonly string[]) {
  requirePair(cases.length === PAIR_CASES.length && new Set(cases).size === cases.length
    && PAIR_CASES.every(c => cases.includes(c)), 'PAIR_INCOMPLETE_CASES')
  requirePair(Object.values(cleanup).length === 5 && Object.values(cleanup).every(v => v === true), 'PAIR_INCOMPLETE_CLEANUP')
  requirePair(observations.length === 6 && (['codex', 'claude'] as const).every(a => observations.filter(o => o.agent === a).length === 3), 'PAIR_INCOMPLETE_OBSERVATIONS')
  return producer === 'REAL_RUNNER' && observations.every(o => o.producer === 'INSTALLED_NATIVE_PAIR') ? 'TEST2_PASS_PENDING_C' : 'FAKE_NO_CREDIT'
}
