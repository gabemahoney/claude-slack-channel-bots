
/** The production engine and gate's I/O-free choices.
 * Observations are values: receipt records and saved key readings are never
 * replaced with a newer environment while an owned operation completes. */
export const ENGINE_ACTIONS = ['expireTimers', 'commitAppend', 'observeLaunch', 'readReceipt', 'fixText', 'recordSend', 'recordRecoveryEnter', 'typeText', 'pressEnter', 'recordRefusal', 'releaseAttempt', 'requestGate', 'deferReconnect', 'recordNotice', 'stopAbsent', 'compactQueueRename', 'compactQueueFinish', 'ignoreDuplicate'] as const
export type EngineAction = typeof ENGINE_ACTIONS[number] | 'wait'
export type GateAction = 'grantDelivery' | 'cancelRequest' | 'release' | 'runReconnect' | 'wait'
export type DeliveryPair = readonly [number, number]
export const NO_DELIVERY_PAIR: DeliveryPair = [0, 0]
export type DeliveryTimer = 'receipt' | 'backoff' | 'enterDelay' | 'notNow' | 'reconnect'
export type PolicyTimers = Record<DeliveryTimer, number>
export interface PolicySend { item: number; part: number; offset: number; how?: string; attempt?: number; covered?: boolean }
export interface PolicyRecord { kind: string; text: unknown }
export interface DeliveryReading {
  row: string; relay: boolean; marker: boolean; mcp: boolean
  up: boolean; latched: boolean; held: boolean; readable: boolean; receipts: readonly number[]
  relaunch: boolean; session: string | number
  gate: string; offset: number; records: readonly PolicyRecord[]
}
export interface DeliveryPolicyEngine {
  phase: string; target: DeliveryPair; attempt: number; sessionSeen: string | number
  retypes: Record<number, number>; timers: PolicyTimers
  restartCheck: boolean; appendBlocked: boolean; noticed: readonly number[]; request: string
  keyReading: DeliveryReading
  /** Durable recovery Enter attempt completed in this engine; forgotten on restart. */
  recoveryAttempt?: number
}
export interface DeliveryPolicyKnowledge {
  /** Unresolved holds by queue position: a Memory Hold is passed until
   * released; a Post Hold is the FIFO head, and nothing at or behind it is selected. */
  holds?: readonly { item: number; kind: 'memory' | 'post' }[]
  p: {
    accepted: readonly number[]; fixed: readonly number[]; sent: readonly PolicySend[]; refused: readonly number[]; delivered: readonly DeliveryPair[]
    /** Durably withdrawn, so closed without delivery. Absent means none. */
    withdrawn?: readonly number[]
  }
  e: DeliveryPolicyEngine; r: DeliveryReading
  g: { owner: string; stage: string; deferred: boolean; due: boolean; typed?: boolean; reading?: DeliveryReading }
  writer: { kind: string; how?: string; item?: number }; compact: string; acked?: readonly number[]
  /** Real queues have variable part counts; bounded replay injects MaxParts. */
  parts?: Readonly<Record<number, number>>; MaxParts?: number; MaxRetypes?: number
  textFor?: (pair: DeliveryPair) => unknown
}
export function sameDeliveryText(a: unknown, b: unknown): boolean {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]))
}
export function hasDeliveryPair(pairs: readonly DeliveryPair[], pair: DeliveryPair): boolean { return pairs.some(p => p[0] === pair[0] && p[1] === pair[1]) }
export function selectDeliveryTarget(k: DeliveryPolicyKnowledge): DeliveryPair {
  const withdrawn = k.p.withdrawn ?? []
  // A release can insert earlier work. Finish the item whose durable attempt
  // is already in flight, including across restart and between its parts.
  const open = (item: number) => k.p.accepted.includes(item) && !withdrawn.includes(item) && !k.holds?.some(h => h.item === item && h.kind === 'memory') &&
    Array.from({ length: k.parts?.[item] ?? (item === 1 ? k.MaxParts ?? 1 : 1) }, (_, i) => i + 1).some(part => !hasDeliveryPair(k.p.delivered, [item, part]))
  const pending = k.writer.kind === 'sent' ? k.writer.item : undefined
  const inFlight = k.holds === undefined ? undefined : pending !== undefined && open(pending) ? pending : k.p.sent.find((s, i) => !k.p.refused.includes(i + 1) && open(s.item))?.item
  for (const item of [...k.p.accepted].sort((a, b) => a - b)) {
    if (withdrawn.includes(item)) continue
    if (k.holds?.some(hold => hold.item === item && hold.kind === 'memory') || (inFlight !== undefined && item !== inFlight)) continue
    // An unresolved Post Hold is the head: it and every later item wait.
    if (k.holds?.some(hold => hold.item === item && hold.kind === 'post')) return NO_DELIVERY_PAIR
    const count = k.parts?.[item] ?? (item === 1 ? k.MaxParts ?? 1 : 1)
    for (let part = 1; part <= count; part++) if (!hasDeliveryPair(k.p.delivered, [item, part])) return [item, part]
  }
  return NO_DELIVERY_PAIR
}
const textOf = (k: DeliveryPolicyKnowledge, pair: DeliveryPair): unknown => k.textFor?.(pair) ?? pair
function made(k: DeliveryPolicyKnowledge, pair: DeliveryPair): number[] {
  return k.p.sent.flatMap((s, index) => !s.covered && s.item === pair[0] && s.part === pair[1] && !k.p.refused.includes(index + 1) ? [index] : [])
}
export function policyReceipt(k: DeliveryPolicyKnowledge, pair: DeliveryPair): number | undefined {
  const first = made(k, pair)[0]
  if (first === undefined) return undefined
  return k.r.receipts.find(n => n > k.p.sent[first]!.offset && k.r.records[n - 1]?.kind === 'take-in' && sameDeliveryText(k.r.records[n - 1]?.text, textOf(k, pair)))
}
export function firstSendGate(r: DeliveryReading, e: DeliveryPolicyEngine): boolean {
  return r.up && !r.latched && !r.held && r.marker && r.relay && r.mcp && r.row === 'waiting'
}
/** Enter reconciles an existing draft before MCP can be reconnected. */
export function recoveryEnterGate(r: DeliveryReading, e: DeliveryPolicyEngine): boolean {
  return reconnectGate(r)
}
export function retypeGate(r: DeliveryReading, e: DeliveryPolicyEngine): boolean {
  return firstSendGate(r, e) && r.receipts.length === 0 && e.timers.backoff === 0
}
/** Attempt identity for the latest durable, non-refused send of this part. */
export function latestDeliveryAttempt(k: DeliveryPolicyKnowledge, pair: DeliveryPair): number | undefined {
  const last = made(k, pair).at(-1)
  return last === undefined ? undefined : k.p.sent[last]!.attempt ?? last + 1
}
export function reconnectGate(r: DeliveryReading): boolean {
  return r.up && !r.latched && !r.held && r.relay && r.marker && r.row === 'waiting'
}
export function decideEngine(k: DeliveryPolicyKnowledge): EngineAction {
  const ip = selectDeliveryTarget(k), e = k.e, r = k.r, hasTarget = ip[0] !== 0, retype = hasTarget && made(k, ip).length > 0
  const recoverEnter = retype && e.recoveryAttempt !== latestDeliveryAttempt(k, ip)
  if (k.compact === 'prepared') return 'compactQueueRename'
  if (k.writer.kind === 'accepted' && k.writer.how === 'slack-redelivery') return 'ignoreDuplicate'
  if (k.compact === 'renamed') return 'compactQueueFinish'
  if (k.writer.kind !== 'none') return !e.appendBlocked || e.timers.backoff === 0 ? 'commitAppend' : 'expireTimers'
  if (!r.up) return 'stopAbsent'
  if (r.relaunch || r.session !== e.sessionSeen) return 'observeLaunch'
  if (e.phase === 'text') return r.gate === 'delivery' ? 'typeText' : r.gate === 'free' ? 'requestGate' : 'wait'
  if (e.phase === 'enter' && e.timers.enterDelay === 0) return r.gate === 'delivery' ? 'pressEnter' : r.gate === 'free' ? 'requestGate' : 'wait'
  if (e.phase === 'refused') return 'recordRefusal'
  if (hasTarget && policyReceipt(k, ip) !== undefined) return 'readReceipt'
  if (e.phase === 'recovery-enter') return r.gate === 'delivery' ? 'pressEnter' : r.gate === 'free' ? 'requestGate' : 'wait'
  if (e.phase === 'receipt' && e.timers.receipt === 0) return 'releaseAttempt'
  if (hasTarget && !k.p.fixed.includes(ip[0])) return 'fixText'
  if (hasTarget && e.phase === 'ready' && e.timers.notNow === 0 && (recoverEnter ? recoveryEnterGate(r, e) && r.receipts.length === 0 && e.timers.backoff === 0 : retype ? retypeGate(r, e) : firstSendGate(r, e)) && (!retype || recoverEnter || (e.retypes[ip[0]] ?? 0) < (k.MaxRetypes ?? Infinity))) {
    if (r.gate !== 'delivery') return 'requestGate'
    return recoverEnter ? 'recordRecoveryEnter' : 'recordSend'
  }
  if (k.g.deferred && !r.mcp && k.g.due && r.gate === 'free') return 'deferReconnect'
  if (hasTarget && retype && (e.retypes[ip[0]] ?? 0) >= 1 && !e.noticed.includes(ip[0])) return 'recordNotice'
  if (Object.values(e.timers).some(t => t > 0)) return 'expireTimers'
  return 'wait'
}
export function decideGate(k: DeliveryPolicyKnowledge): GateAction {
  const needed = k.e.request === 'granted' || ['text', 'enter', 'recovery-enter', 'receipt'].includes(k.e.phase) || k.writer.kind === 'sent'
  const blocked = k.e.appendBlocked || !k.r.up || k.r.latched || k.r.held
  if (k.g.owner === 'delivery' && blocked) return 'release'
  if (k.g.owner === 'delivery' && !needed) return 'release'
  if (k.g.owner === 'free' && k.e.request === 'delivery') {
    const operation = decideEngine({ ...k, r: { ...k.r, gate: 'delivery' } })
    return (needed || operation === 'recordSend' || operation === 'recordRecoveryEnter') && !blocked ? 'grantDelivery' : 'cancelRequest'
  }
  if (k.g.owner === 'reconnect' && k.g.stage === 'done') return 'release'
  if (k.g.owner === 'free' && k.g.deferred && k.g.due && !k.r.mcp && reconnectGate(k.r)) return 'runReconnect'
  return 'wait'
}

export function createDeliveryReading(): DeliveryReading { return { row: 'missing', relay: false, marker: false, mcp: false, up: false, latched: false, held: false, readable: true, receipts: [], relaunch: false, session: '', gate: 'free', offset: 0, records: [] } }
export function createDeliveryPolicyState(): DeliveryPolicyEngine { return { phase: 'ready', target: NO_DELIVERY_PAIR, attempt: 0, sessionSeen: '', retypes: {}, timers: { receipt: 0, backoff: 0, enterDelay: 0, notNow: 0, reconnect: 0 }, restartCheck: true, appendBlocked: false, noticed: [], request: 'none', keyReading: createDeliveryReading() } }
