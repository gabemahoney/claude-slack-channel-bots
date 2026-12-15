/** Contained metadata reader, prepared before CSCB/native launch, never retried. */
import { Database } from 'bun:sqlite'

export function openIdleWakeRecords(path: string) {
  const db = new Database(path, { readonly: true, strict: true })
  try {
    const query = db.query(`SELECT m.instance_id, m.result_class, m.result_final, m.result_reason,
      m.bound_launch_token, m.bound_session_id, m.handed_over_at_ms, m.final_at_ms
      FROM busy_send_results r JOIN busy_send_messages m ON m.message_id = r.message_id
      WHERE r.caller_uuid = ? AND r.delivery_request_id = ?`)
    // Execute, not just prepare: establish the read-only WAL reader while the
    // installed store is quiescent, before launch hooks/send processes open it.
    query.get('00000000-0000-0000-0000-000000000000', 'idle-wake-preflight')
    return { get: (caller: string, request: string): any => query.get(caller, request), close: () => db.close() }
  } catch (error) { db.close(); throw error }
}

/** A fresh launch may legitimately be waiting with no transcript yet. */
export function idleWakeAdmissionFailure(row: any, key: string): string | null {
  if (row?.instance_id !== 'cscb_' + key || row.agent !== 'claude') return 'own-claude-row'
  if (row.state !== 'waiting') return 'AD-waiting'
  if (row.confirmations?.state?.status !== 'confirmed'
    || row.confirmations.state.source !== 'agent_event' || row.confirmations.state.reason !== null) return 'confirmed-idle-state'
  if (row.busy_send !== 'covered') return 'covered-launch'
  if (typeof row.session_id !== 'string' || !row.session_id) return 'native-session'
  if (row.delivery?.held_count !== 0) return 'empty-held-queue'
  if (row.delivery.handover_count !== 0) return 'no-handover'
  if (row.delivery.awaiting_turn_start !== 0) return 'no-awaiting-turn'
  if (row.delivery.startup_wait !== null) return 'no-startup-wait'
  return null
}

/** Missing/null clocks are not epoch zero. A real negative clock still fails. */
export function idleWakeElapsed(message: any, intent: any): number | null {
  const end = message?.handed_over_at_ms, start = intent?.at
  return typeof end === 'number' && Number.isSafeInteger(end)
    && typeof start === 'number' && Number.isSafeInteger(start) ? end - start : null
}
