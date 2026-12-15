/** Local SRD t1.kii.kn result shapes pending replacement with client types.
 * The pinned 0.19.1 client natively declares GetResult.busy_send and delivery,
 * SendKeysParams' busy-send options and PauseParams.only_if_waiting, and
 * provides getDelivery. No module augmentation is needed; these local shapes
 * remain until the separate client-type replacement.
 */

export interface BusyDeliveryResult {
  caller_uuid?: string; request_id?: string
  class: 'held' | 'queued' | 'delivered_confirmed' | 'sent_unconfirmed' | 'not_started'
  final: boolean; reason: string; resend_safe: boolean; retry_with: 'new_id' | 'none'
  wait: { reason: string; since: string } | null
  instance_id: string; launch_token: string | null
  session_id?: string; evidence_kind?: string | null
}
export interface BusyDeliveryLookup {
  lookup: 'found' | 'unknown' | 'retention_expired'
  result: BusyDeliveryResult | null
}
export interface CantSendDetails {
  class: 'cant_send'; reason: string; resend_safe: boolean; retry_with: string
  limit?: { actual: number; allowed: number }
  result?: BusyDeliveryResult
}
export type NotPausableCause = 'not_waiting' | 'turn_pending' | 'pause_in_progress' | 'pause_uncertain' | 'exit_uncertain' | 'agent_not_covered'

/** Optional for clients without getDelivery. Never polyfilled. */
export interface BusySendClient {
  getDelivery?(params: { caller_uuid: string; delivery_request_id: string }): Promise<BusyDeliveryLookup>
}
