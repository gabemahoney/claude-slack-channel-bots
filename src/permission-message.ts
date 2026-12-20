/** Shared, effect-free rendering for permission verdicts and notices. */
import { RELAY_FALLEN_BACK_TEXT } from './permission-notices.ts'

/** Slack's limit on a section block's text, in characters. */
export const SLACK_SECTION_TEXT_MAX = 3000
export const PERMISSION_REQUEST_SECTION_PREFIX = '🤖🛠️ *'

export const NO_OPEN_REQUEST_TEXT =
  '*Permission* — click not applied: agent-director refused it (no open request it will answer); watch this prompt for its verdict or a pane notice'
export const ALREADY_ANSWERED_PROMPT_TEXT = '*Permission* — Already answered; this copy is stale'
export const PERMISSION_REQUEST_SECTION_UNAVAILABLE_LINE =
  '[slack] permission: request section unavailable; rendering verdict or notice only'

const PERMISSION_STATUS_TEXT = {
  allowed: '*Permission* — Allowed',
  denied_by_operator: '*Permission* — Denied by operator',
  timed_out: '⏱ *Permission* — Timed out',
  session_ended: '🪦 *Permission* — Session ended',
  closed: '*Permission* — Denied (closed)',
  relay_fallen_back: RELAY_FALLEN_BACK_TEXT,
  verdict_recorded: '*Permission* — verdict recorded; waiting for agent delivery confirmation',
  click_not_applied: NO_OPEN_REQUEST_TEXT,
  already_answered: ALREADY_ANSWERED_PROMPT_TEXT,
} as const

export type PermissionStatus = keyof typeof PERMISSION_STATUS_TEXT

export interface PermissionRequestSection {
  readonly type: 'section'
  readonly text: { readonly type: 'mrkdwn'; readonly text: string }
}

/** Display-only state retained with one exact Slack message target. */
export interface PermissionRequestSnapshot {
  requestSection?: PermissionRequestSection
  requestSectionUnavailableLogged?: boolean
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Take only CSCB's bounded first request section, never arbitrary message,
 * block or text properties. A legacy notice-only message has no request.
 */
export function permissionRequestSectionFromBlocks(blocks: unknown): PermissionRequestSection | undefined {
  try {
    if (!Array.isArray(blocks)) return undefined
    const block: unknown = blocks[0]
    if (!isObject(block) || block.type !== 'section') return undefined
    // Read each untrusted field once; accessors may throw or change answers.
    const content = block.text
    if (!isObject(content)) return undefined
    const type = content.type
    const text = content.text
    if (type !== 'mrkdwn' || typeof text !== 'string' ||
        !text.startsWith(PERMISSION_REQUEST_SECTION_PREFIX) || text.length > SLACK_SECTION_TEXT_MAX) return undefined
    return { type: 'section', text: { type: 'mrkdwn', text } }
  } catch {
    // Hostile accessors/proxies are unavailable input, never a payload to log.
    return undefined
  }
}

/** Replace actions/any previous status, keeping the request exactly as posted. */
export function buildPermissionStatusMessage(
  request: PermissionRequestSection | undefined,
  status: PermissionStatus,
): { text: string; blocks: PermissionRequestSection[] } {
  const text = PERMISSION_STATUS_TEXT[status]
  const verdict: PermissionRequestSection = { type: 'section', text: { type: 'mrkdwn', text } }
  return {
    text,
    // Missing source is the explicitly supported defensive verdict-only case.
    blocks: request
      ? [{ type: 'section', text: { type: 'mrkdwn', text: request.text.text } }, verdict]
      : [verdict],
  }
}
