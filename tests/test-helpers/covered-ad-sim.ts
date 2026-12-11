/** Contract simulation for covered delivery. Only the test releases boundaries;
 * neither a get nor a lookup advances the simulated agent's inbox. */
import type { GetResult, SendKeysParams } from 'agent-director'
import type { BusyDeliveryLookup, BusyDeliveryResult } from '../../src/ad-busy-send-types.ts'
import { cannedBusyResult, cannedDeliveryLookup, errCallTimeout, errCantSend, makeStubCallLog, makeStubClient, type StubGetDeliveryParams } from './agent-director-stub.ts'

export const AD_MESSAGE_BYTES = 8000
export const AD_PROMPT_BYTES = 9600
export type CoveredPair = StubGetDeliveryParams
export const coveredPairKey = (pair: CoveredPair) => JSON.stringify([pair.caller_uuid, pair.delivery_request_id])
export interface SimMessage {
  readonly pair: CoveredPair
  readonly body: string
  readonly options: Readonly<SendKeysParams>
  readonly ordinal: number
  result: BusyDeliveryResult
}
export interface SimCall { verb: 'get' | 'send-keys' | 'get-delivery'; at: number; params: unknown }
type SimSendAnswer = BusyDeliveryResult | Error | undefined

export function makeCoveredAdSim(options: { row(): GetResult; now?: () => number }) {
  const now = options.now ?? (() => 0), calls: SimCall[] = [], log = makeStubCallLog()
  const messages = new Map<string, SimMessage>(), admissions: SimMessage[] = [], batches: SimMessage[][] = []
  const lookupAnswers = new Map<string, BusyDeliveryLookup | Error>()
  const lost = new Set<string>()
  const sendFaults: ((params: SendKeysParams) => SimSendAnswer | Promise<SimSendAnswer>)[] = []
  const repeatFaults: ((params: SendKeysParams) => SimSendAnswer | Promise<SimSendAnswer>)[] = []
  const replies: ((message: SimMessage) => SimSendAnswer | Promise<SimSendAnswer>)[] = []
  let nextLost = false
  const clone = <T>(value: T): T => structuredClone(value)
  const pairOf = (p: SendKeysParams): CoveredPair => ({ caller_uuid: p.caller_uuid!, delivery_request_id: p.delivery_request_id! })
  const message = (pair: CoveredPair) => messages.get(coveredPairKey(pair))
  function result(pair: CoveredPair) { const m = message(pair); return m ? clone(m.result) : undefined }
  function setResult(pair: CoveredPair, change: Partial<BusyDeliveryResult>) {
    const m = message(pair)
    if (!m) throw new Error('unknown simulated Pair')
    if (m.result.final) throw new Error('simulated Final is immutable')
    m.result = Object.freeze({ ...m.result, ...clone(change), caller_uuid: pair.caller_uuid, request_id: pair.delivery_request_id })
    return clone(m.result)
  }
  function finish(m: SimMessage) {
    setResult(m.pair, { class: 'delivered_confirmed', final: true, reason: 'exact_intake', wait: null,
      launch_token: `sim-launch-${m.ordinal}`, evidence_kind: 'simulated_intake' })
  }
  // AD introduces every whole body with its message-N-of-M header. Account
  // for those bytes instead of using a smaller body-only prompt bound.
  function promptBytes(group: SimMessage[]) {
    return Buffer.byteLength(group.map((m, n) => `[agent-director: message ${n + 1} of ${group.length}]\n${m.body}`).join('\n\n'))
  }
  function drain(atTurnEnd: boolean) {
    const held = admissions.filter(m => !m.result.final)
    const eligible = atTurnEnd ? held : held.slice(0, held.findIndex(m => m.options.send_mode === 'wait_turn') < 0
      ? held.length : held.findIndex(m => m.options.send_mode === 'wait_turn'))
    const group: SimMessage[] = []
    for (const m of eligible) {
      if (promptBytes([...group, m]) > AD_PROMPT_BYTES) break
      group.push(m)
    }
    if (group.length) { for (const m of group) finish(m); batches.push(group) }
    return group
  }
  async function sendKeysFn(params: SendKeysParams): Promise<BusyDeliveryResult | Error> {
    calls.push({ verb: 'send-keys', at: now(), params: clone(params) })
    if (!params.confirmed_delivery || !params.caller_uuid || !params.delivery_request_id ||
        !['steer_turn', 'wait_turn'].includes(params.send_mode ?? '') || params.no_enter || params.key) {
      return errCantSend({ reason: 'text_kind' })
    }
    const pair = pairOf(params), key = coveredPairKey(pair), known = message(pair)
    if (known) {
      const canonical = (p: Readonly<SendKeysParams>) => JSON.stringify(Object.entries(p).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b)))
      if (canonical(known.options) !== canonical(params)) return errCantSend({ reason: 'id_conflict' })
      const fault = repeatFaults.shift()
      if (fault) { const answer = await fault(params); if (answer !== undefined) return answer }
      return clone(known.result)
    }
    const fault = sendFaults.shift()
    if (fault) { const answer = await fault(params); if (answer !== undefined) return answer }
    if (Buffer.byteLength(params.text ?? '') > AD_MESSAGE_BYTES) return errCantSend({ reason: 'text_bytes' })
    const row = options.row(), ordinal = admissions.length + 1
    const m: SimMessage = { pair: Object.freeze(pair), body: params.text ?? '', options: Object.freeze(clone(params)), ordinal,
      result: Object.freeze(cannedBusyResult({ caller_uuid: pair.caller_uuid, request_id: pair.delivery_request_id,
        instance_id: params.instance_id, session_id: row.session_id, launch_token: null,
        wait: { reason: 'turn_running', since: new Date(now()).toISOString() } })) }
    messages.set(key, m); admissions.push(m)
    if (nextLost || lost.delete(key)) { nextLost = false; return errCallTimeout('send-keys') }
    const reply = replies.shift()
    if (reply) { const answer = await reply(m); if (answer !== undefined) return answer }
    return clone(m.result)
  }
  async function getDeliveryFn(pair: CoveredPair): Promise<BusyDeliveryLookup | Error> {
    calls.push({ verb: 'get-delivery', at: now(), params: clone(pair) })
    const answer = lookupAnswers.get(coveredPairKey(pair))
    if (answer instanceof Error) return answer
    if (answer) return clone(answer)
    const found = result(pair)
    return found ? cannedDeliveryLookup(found) : cannedDeliveryLookup(null, 'unknown')
  }
  const client = makeStubClient({ ...log,
    getFn(params) { calls.push({ verb: 'get', at: now(), params: clone(params) }); return options.row() },
    sendKeysFn, getDeliveryFn,
  })
  return {
    client, calls, log, messages, admissions, batches, result, setResult, message, promptBytes, sendKeysFn, getDeliveryFn,
    held: () => admissions.filter(m => !m.result.final),
    boundary: () => drain(false),
    turnEnd: () => drain(true),
    /** A refusal consumes no admission; undefined lets the normal send proceed. */
    onNextSend: (fault: (params: SendKeysParams) => SimSendAnswer | Promise<SimSendAnswer>) => { sendFaults.push(fault) },
    onNextRepeat: (fault: (params: SendKeysParams) => SimSendAnswer | Promise<SimSendAnswer>) => { repeatFaults.push(fault) },
    /** Deferred transport reply after admission: lookups/boundaries see the Pair meanwhile. */
    onNextReply: (reply: (message: SimMessage) => SimSendAnswer | Promise<SimSendAnswer>) => { replies.push(reply) },
    refuseNext(reason: string, safe = ['held_count', 'held_bytes'].includes(reason)) {
      sendFaults.push(() => errCantSend({ reason, resend_safe: safe, retry_with: safe ? 'new_send' : 'none' }))
    },
    loseNextReply() { nextLost = true },
    loseReply(pair: CoveredPair) { lost.add(coveredPairKey(pair)) },
    lookup(pair: CoveredPair, answer?: BusyDeliveryLookup | Error) {
      if (answer) lookupAnswers.set(coveredPairKey(pair), answer)
      else lookupAnswers.delete(coveredPairKey(pair))
    },
    notStarted(pair: CoveredPair, reason: 'conversation_replaced' | 'delivery_switched' = 'conversation_replaced') {
      return setResult(pair, { class: 'not_started', final: true, reason, resend_safe: true, retry_with: 'new_id', wait: null })
    },
    endConversation(reason: 'conversation_replaced' | 'delivery_switched' = 'conversation_replaced') {
      for (const m of admissions.filter(m => !m.result.final)) setResult(m.pair, {
        class: 'not_started', final: true, reason, resend_safe: true, retry_with: 'new_id', wait: null,
      })
    },
  }
}
export type CoveredAdSim = ReturnType<typeof makeCoveredAdSim>
