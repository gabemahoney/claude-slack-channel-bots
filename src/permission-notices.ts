/** Shared permission recovery wording for discovery, clicks and reconciliation. */
import { CONFLICT_NOTICE_HUMAN_ONLY_LINE } from './conflict-latch.ts'

export const RELAY_FALLEN_BACK_TEXT =
  '*Permission* — relay fell back; a human must inspect this request and answer or record its answer through agent-director. See “agent-director permission recovery” in skills/debug-slack-channel-bots/SKILL.md. ' + CONFLICT_NOTICE_HUMAN_ONLY_LINE

/** Diagnostic for a click refused after its permission relay fell back. */
export function buildRelayFallenBackClickDiagnostic(instanceId: string, requestToken: string): string {
  return `[slack] permission-click: ErrRelayFallenBack from decide for ${instanceId} ` +
    `(request_token=${requestToken}) — permission relay fell back; a human must inspect the request and answer or record its answer through agent-director; see the Delivery stuck entry in docs/troubleshooting.md`
}
