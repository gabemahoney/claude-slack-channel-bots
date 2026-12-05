/** Temporary SRD t1.kii.kn result surface until the client pin moves.
 * The 0.19.0 client natively declares GetResult.busy_send and delivery,
 * SendKeysParams' busy-send options and PauseParams.only_if_waiting;
 * none need module augmentation. Covered delivery requires the matching
 * client's getDelivery method; package.json deliberately stays pinned.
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

/** Optional until the matching runtime client is installed. Never polyfilled. */
export interface BusySendClient {
  getDelivery?(params: { caller_uuid: string; delivery_request_id: string }): Promise<BusyDeliveryLookup>
}
