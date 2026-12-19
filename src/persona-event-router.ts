/**
 * persona-event-router.ts — The handler each persona's Slack connection
 * forwards its events to.
 *
 * The connection manager (`persona-connections.ts`) calls one injected
 * handler with the key of the persona whose connection received the event,
 * the event name and the library's listener argument unchanged. It never acks
 * on the handler's behalf. `createPersonaEventRouter` builds that handler:
 *
 * - `message` and `app_mention`: one RAW log line carrying the receiving
 *   persona's key, then the event, its `ack` and the envelope flag go to the
 *   persona-routing intake (`persona-routing.ts` `receive`) with the
 * receiving persona as the only receiver. The envelope flag is the `is_ext_shared_channel` field of the listener
 *   argument's `body` (the Events API payload), passed exactly as received:
 *   `true`, `false`, any other value, or undefined when there is no body or
 *   no such field. It is read from the envelope only, never from the event.
 *   Issuing connection provenance accompanies intake; unresolved required
 *   membership or persistence prevents aggregate acknowledgement.
 * - `member_joined_channel` and `channel_left`: authenticated observations
 *   go to the shared membership owner, which permits acknowledgement only
 *   after effects or sufficient recovery evidence are durable.
 * - `interactive`: the payload is unwrapped (`body`, then `payload`, then the
 *   argument itself); the channel, message `ts` and clicking user are taken
 *   from its envelope; `cscb.block_action.received` is emitted for every
 *   action; each action goes to `handlePermissionClick` with the receiving
 *   persona's key, stopping at the first handled one. An action whose
 *   handling throws is logged (through `describeThrownValue`) and the next
 *   action is still handled. The payload is acked exactly once, after
 *   handling, even when an action throws. The click handler refuses a click
 *   whose action names another persona's instance (`cscb_<other key>`).
 * - `reaction_added` and `reaction_removed`: no RAW line; the event, its
 *   `ack`, the receiving persona's key and the envelope flag (read as for
 *   messages) go to the reaction intake (`persona-routing.ts`
 *   `receiveReaction`), which acks and writes the only lines.
 * - Any other event name (defensive: the manager forwards only the seven
 *   above) is acked and ignored.
 *
 * Every event is handled only for the persona whose connection received it:
 * no other persona's key, connection or client is consulted here. A throw
 * while handling one event is caught and logged with the persona key through
 * `describeThrownValue` (the error's message only through
 * `redactSlackLogText`, since it can hold a token or a URL), and never
 * escapes to the manager. Logging is best-effort: a throwing `log` never
 * skips an intake, an action or an ack.
 *
 * Side-effect free: importing this module creates no client,
 * reads no file, environment variable or token and starts no timer. Every
 * dependency is injected through `createPersonaEventRouter`.
 *
 * SPDX-License-Identifier: MIT
 */

import type { PersonaEventHandler, PersonaEventProvenance, PersonaSocketEventPayload } from './persona-connections.ts'
import { describeThrownValue } from './persona-connection-errors.ts'
import type { PersonaRouting } from './persona-routing.ts'
import type { ChannelMembership } from './channel-membership.ts'
import {
  emitBlockActionReceived,
  handlePermissionClick,
  type ClickDeps,
} from './permission-click-handler.ts'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Characters of the raw event JSON the RAW log line shows (as before personas). */
const RAW_EVENT_LOG_LENGTH = 300

/** The envelope field that marks an event from an externally shared channel. */
const ENVELOPE_FLAG_FIELD = 'is_ext_shared_channel'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Dependencies injected into `createPersonaEventRouter`. */
export interface PersonaEventRouterDeps {
  /** The persona-routing intakes: `receive` for `message` and `app_mention`, `receiveReaction` for reactions. */
  routing: Pick<PersonaRouting, 'receive' | 'receiveReaction'>
  membership?: Pick<ChannelMembership, 'observe'>
  /** The persona's Slack client for the click handler (`clientFor`). */
  clientFor: ClickDeps['clientFor']
  /** The applied persona with this key, for the click handler. */
  getPersona: ClickDeps['getPersona']
  /** Writes one log line. */
  log(line: string): void
  /** The click handler; defaults to `handlePermissionClick`. Tests inject a spy. */
  handleClick?: typeof handlePermissionClick
  /**
   * Permission-trail emitter for `cscb.block_action.received` and the click
   * handler's events; defaults to the permission trail. Tests inject a capture.
   */
  emitTrail?: ClickDeps['emitTrail']
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** Build the handler the connection manager forwards every persona's events to. */
export function createPersonaEventRouter(deps: PersonaEventRouterDeps): PersonaEventHandler {
  const handleClick = deps.handleClick ?? handlePermissionClick

  /** A failing logger must not skip an intake, an action or an ack. */
  function log(line: string): void {
    try { deps.log(line) } catch { /* non-critical */ }
  }

  async function routeInbound(key: string, eventName: string, payload: PersonaSocketEventPayload, provenance?: PersonaEventProvenance): Promise<void> {
    const { event, ack } = payload
    log(`[slack] RAW ${eventName} event persona=${key}: ${JSON.stringify(event)?.slice(0, RAW_EVENT_LOG_LENGTH)}`)
    await deps.routing.receive(event, ack, key, envelopeFlagOf(payload), provenance)
  }

  async function routeInteractive(key: string, payload: PersonaSocketEventPayload): Promise<void> {
    const { ack } = payload
    const p = (payload.body ?? payload['payload'] ?? payload) as Record<string, unknown>
    const actions = (Array.isArray(p['actions']) ? p['actions'] : []) as Array<{ action_id: string }>
    // envelope: the inbound channel, message ts and
    // clicking user, shared by every action in this payload.
    const channelId = ((p['channel'] as { id?: string } | undefined)?.id) ?? undefined
    const messageTs = ((p['message'] as { ts?: string } | undefined)?.ts) ?? undefined
    const messageBlocks = (p['message'] as { blocks?: unknown } | undefined)?.blocks
    const userId = ((p['user'] as { id?: string } | undefined)?.id) ?? undefined

    // The payload is acked exactly once, after handling, whatever happens.
    let acked = false
    const ackOnce = async (): Promise<void> => {
      if (acked) return
      acked = true
      await ack()
    }

    try {
      for (const [index, action] of actions.entries()) {
        try {
          const actionId = action.action_id
          // one cscb.block_action.received per action, whether or
          // not the click handler engages; decode failures are diagnostically
          // critical.
          emitBlockActionReceived(actionId, { channel: channelId, messageTs, user: userId }, deps.emitTrail)
          const handled = await handleClick(
            actionId,
            { receivingPersonaKey: key, clientFor: deps.clientFor, getPersona: deps.getPersona, emitTrail: deps.emitTrail },
            { channel: channelId, messageTs, user: userId, ...(messageBlocks === undefined ? {} : { messageBlocks }) },
          )
          if (handled) {
            await ackOnce()
            return
          }
        } catch (err) {
          // One action's failure does not stop the others.
          log(
            `[slack] persona=${key}: interactive action ${index + 1} of ${actions.length} handling failed: ` +
              describeThrownValue(err),
          )
        }
      }
    } finally {
      await ackOnce()
    }
  }

  async function ackAndIgnore(key: string, eventName: string, payload: PersonaSocketEventPayload): Promise<void> {
    log(`[slack] persona=${key}: ignoring unexpected ${eventName} event`)
    await payload.ack()
  }

  return async (key, eventName, payload, provenance) => {
    try {
      switch (eventName) {
        case 'member_joined_channel':
        case 'channel_left':
          // Missing wiring and handler failures withhold acknowledgement.
          // observe performs only synchronous durable work, never Slack I/O.
          if (deps.membership?.observe(key, payload, provenance)) await payload.ack()
          return
        case 'message':
        case 'app_mention':
          await routeInbound(key, eventName, payload, provenance)
          return
        case 'reaction_added':
        case 'reaction_removed':
          await deps.routing.receiveReaction(payload.event, payload.ack, key, envelopeFlagOf(payload))
          return
        case 'interactive':
          await routeInteractive(key, payload)
          return
        default:
          await ackAndIgnore(key, String(eventName), payload)
      }
    } catch (err) {
      log(`[slack] persona=${key}: ${String(eventName)} event handling failed: ${describeThrownValue(err)}`)
    }
  }
}

/**
 * The envelope flag: the `is_ext_shared_channel` field of the
 * listener argument's `body`, the Events API payload, exactly as received
 * (`true`, `false` or any other value). Undefined when there is no body or the
 * body has no such field. Read from the envelope only, never from the event.
 */
function envelopeFlagOf(payload: PersonaSocketEventPayload): unknown {
  const body: unknown = payload.body
  if (typeof body !== 'object' || body === null) return undefined
  return (body as Record<string, unknown>)[ENVELOPE_FLAG_FIELD]
}
