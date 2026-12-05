/**
 * permission-click-handler.ts — Block Kit decision relay.
 *
 * Consumes Socket Mode interactive events whose `action_id` matches
 * `perm_(allow|deny)_<instance_id>_<request_token>`. The handler is
 * a small, single-AD-call function: it parses the action_id, calls AD's
 * `decide` (always carrying `request_token`), and renders a delivered
 * operator-decide verdict against all known
 * copies of that request. A clicked envelope can reveal the timestamp of a
 * copy whose post response was lost; no history lookup is needed.
 *
 * Stale clicks (entry absent from the pending map) still hit AD so that
 * AD remains the source of truth. A complete clicked channel/ts pair can
 * reveal an otherwise untracked copy. `ErrAlreadyDecided` repaints that
 * clicked copy buttonless as stale without changing AD's verdict. A successful
 * decide retains the discovered target for the poller while delivery awaits
 * confirmation or the delivered verdict's rendering remains unsuccessful.
 * Forget/teardown or poller reset during decide invalidates that continuation:
 * it neither recreates entries nor starts further copy rendering afterward.
 *
 * `ErrRelayFallenBack` (AD 0.10.0) is the other end of that race: the
 * request's relay window elapsed, Claude fell back to its own tmux pane, and
 * AD refuses the verdict. The session is healthy, so the handler neither
 * retries nor touches the session — it repaints the prompt message to say the
 * answer must now be given at the pane.
 *
 * `ErrNoOpenPermissionRequest` means agent-director has no open request it
 * will take a verdict for (absent, closed, proven gone or obsolete; on
 * agent-director 0.18.0 to 0.18.7 also a still-listed subagent request after
 * the main agent's turn ended). The click did not land, so the handler logs a
 * named line and repaints the prompt buttonless to say so, without retrying
 * or touching the session, and advises no pane answer, as agent-director's
 * contract says.
 *
 * `ErrInvalidFlags` from `decide` is logged once and not retried, and it
 * starts one immediate agent-director version re-check through the
 * `ErrInvalidFlags` step in `src/ad-error-class.ts`.
 * The re-check is started, not awaited: the Slack interactive ack waits on
 * this handler's return, so awaiting it would delay the ack.
 *
 * Clicks resolve through the receiving persona: the persona
 * whose connection received the click. Its key keys the outage state around
 * `decide`, and the verdict update and the relay-fallen-back repaint go
 * through its client, to every recorded or context-discovered copy. A
 * click whose receiving persona cannot be resolved is logged and bypassed;
 * one whose instance ID is not `cscb_<receiving key>` is logged and neither
 * decided nor updated (fail closed).
 *
 * A prompt posted in a DM is handled the same way: the recorded conversation
 * is its `D…` ID, and the persona comes from the receiving connection, never
 * from a channel lookup. Nothing here reads the persona's current destination
 * or DMs switch, so a DM prompt stays answerable after DMs were turned off
 * (an update is not a post). The click path never posts and
 * never calls `conversations.open`.
 *
 * SPDX-License-Identifier: MIT
 */

import type { WebClient } from '@slack/web-api'

import {
  AD_ERROR_CLASS_ENVIRONMENT,
  classifyAdError,
  classifyWithInvalidFlagsRecheck,
  isAdErrorInstance,
  isInvalidFlagsError,
  type AdVersionRecheckTrigger,
} from './ad-error-class.ts'
import { decideWithToken } from './agent-director-client.ts'
import {
  AgentDirectorError,
  ErrAlreadyDecided,
  ErrNoOpenPermissionRequest,
  ErrRelayFallenBack,
  ErrSystemInstallDisappeared,
} from './agent-director-errors.ts'
import { isSupportedPersona, type Persona } from './config.ts'
import { withOutageDetection } from './outage-state.ts'
import { parsePermissionActionId, type PermissionDecision } from './permission-action-id.ts'
import { describeSlackCallFailure } from './persona-connection-errors.ts'
import { classifySlackError } from './persona-destination.ts'
import { personaInstanceId, renderPersonaRef } from './persona-identity.ts'
import { describeAgentDirectorFailure, getLivePermission, permissionPromptCopies, permissionPromptRegistrationGuard, rememberPermissionPromptCopy } from './permission-poller.ts'
import { emitTrail as defaultEmitTrail } from './permission-trail.ts'
import { redactSlackLogText } from './slack-log-redaction.ts'
import type {
  AdDecideResponseClass,
  ClosureVerdictTag,
  ParseFailureReason,
  TrailEventBase,
} from './permission-trail.ts'

export interface ClickDeps {
  /**
   * Key of the persona whose connection received the click; undefined when
   * it is not known.
   */
  receivingPersonaKey?: string
  /**
   * The persona's chat-capable Slack client, or undefined when it is not
   * available (not validated yet, dry run, unknown key).
   */
  clientFor: (key: string) => Pick<WebClient, 'chat'> | undefined
  /** The applied persona with this key, or undefined. */
  getPersona: (key: string) => Persona | undefined
  log?: (...args: unknown[]) => void
  /**
   * Trail emitter hook. Defaults to `emitTrail` from
   * `permission-trail.ts`. Tests override with a capture stub.
   */
  emitTrail?: (
    partial: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown },
  ) => void
  /**
   * The immediate agent-director version re-check a `decide` answering
   * `ErrInvalidFlags` runs. Defaults to
   * `triggerAdVersionRecheck` (`src/ad-version-gate.ts`). Tests inject a
   * counting stub.
   */
  recheckAdVersion?: AdVersionRecheckTrigger
}

function logDeps(deps: ClickDeps, ...args: unknown[]): void {
  if (deps.log) deps.log(...args)
  else console.error(...args)
}

/**
 * call-side classification of an agent-director `decide` error.
 * Mirrors the existing branches in `handlePermissionClick`'s catch so the
 * trail's `result_class` is identical to the operational discriminator.
 */
function classifyAdDecideError(err: unknown): AdDecideResponseClass {
  if (err instanceof ErrAlreadyDecided) return 'ErrAlreadyDecided'
  if (err instanceof ErrRelayFallenBack) return 'ErrRelayFallenBack'
  if (err instanceof ErrNoOpenPermissionRequest) return 'ErrNoOpenPermissionRequest'
  if (isInvalidFlagsError(err)) return 'ErrInvalidFlags'
  if (err instanceof AgentDirectorError && err.errName === 'ErrAmbiguousRequest') return 'ErrAmbiguousRequest'
  return 'other'
}

// Match the poller's terminal verdict text exactly so the click-handler
// render and the next-tick reconciliation render are byte-identical — no
// visible flicker.
function buildDecisionBlocks(decision: PermissionDecision): unknown[] {
  const text = decision === 'allow'
    ? '*Permission* — Allowed'
    : '*Permission* — Denied by operator'
  return [
    {
      type: 'section',
      text: { type: 'mrkdwn', text },
    },
  ]
}

/**
 * message body for a click AD refused with `ErrRelayFallenBack`. The
 * request's relay window elapsed before the click landed, so Claude already
 * fell back to asking at its own tmux pane and AD will not record a verdict
 * nothing would read. The session is alive and unharmed; only THIS prompt is
 * no longer answerable from Slack, so the rendering strips the now-inert
 * buttons and says where the answer has to be given instead.
 */
const RELAY_FALLEN_BACK_TEXT =
  '*Permission* — relay window elapsed; answer this prompt at the session\'s tmux pane'

function buildRelayFallenBackBlocks(): unknown[] {
  return [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: RELAY_FALLEN_BACK_TEXT },
    },
  ]
}

/**
 * message body for a click AD refused with `ErrNoOpenPermissionRequest`. AD
 * took no verdict, so the rendering says the click was not applied and strips
 * the buttons, which would only be refused again. It claims only what AD said,
 * that it has no open request it will answer, since on agent-director 0.18.0
 * to 0.18.7 AD may still list the request (issue #51). It advises no pane
 * answer: AD's contract gives none for this refusal; the poller's later
 * verdict or pane fallback notice renders over this message.
 */
export const NO_OPEN_REQUEST_TEXT =
  '*Permission* — click not applied: agent-director refused it (no open request it will answer); watch this prompt for its verdict or a pane notice'

export const ALREADY_ANSWERED_PROMPT_TEXT = '*Permission* — Already answered; this copy is stale'

function buildNoOpenRequestBlocks(): unknown[] {
  return [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: NO_OPEN_REQUEST_TEXT },
    },
  ]
}

/**
 * Render a terminal state over a live prompt's Slack message through the
 * receiving persona's client and emit the
 * `cscb.chat_update.attempted` event. Returns true when Slack accepted the
 * update. When the persona's client is unavailable, logs one line and makes
 * no update (decide has already happened; the next poller tick reconciles
 * the rendering) and returns false.
 */
async function renderPromptUpdate(
  deps: ClickDeps,
  emit: (partial: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown }) => void,
  persona: Persona,
  entry: { instanceId: string; requestToken: string; channelId: string; messageTs: string },
  text: string,
  blocks: unknown[],
  verdictTag: ClosureVerdictTag,
): Promise<boolean> {
  const eligible = () => { try { const current = deps.getPersona(persona.key); return !!current && isSupportedPersona(current) } catch { return false } }
  if (!eligible()) return false
  const web = deps.clientFor(persona.key)
  if (!web) {
    logDeps(
      deps,
      `[slack] permission-click: no Slack client for ${renderPersonaRef(persona.name, persona.key)} — ` +
        `update for ${entry.instanceId} (request_token=${entry.requestToken}, verdict=${verdictTag}) ` +
        'skipped; the next poller tick reconciles the rendering',
    )
    return false
  }
  const envelope = {
    event: 'cscb.chat_update.attempted',
    instance_id: entry.instanceId,
    request_token: entry.requestToken,
    channel: entry.channelId,
    message_ts: entry.messageTs,
    text,
    blocks,
    verdict_tag: verdictTag,
    triggered_by: 'click_handler' as const,
  }
  try {
    await web.chat.update({
      channel: entry.channelId,
      ts: entry.messageTs,
      text,
      blocks: blocks as never,
    })
    if (!eligible()) return false
    emit({ ...envelope, ok: true })
    return true
  } catch (err) {
    if (!eligible()) return false
    // failures land in BOTH server.log and the trail JSONL.
    logDeps(
      deps,
      `[slack] permission-click: decision chat.update failed for ${entry.instanceId}${describeSlackCallFailure(err)}`,
    )
    emit({ ...envelope, ok: false, error: classifySlackError(err) })
    return false
  }
}

/**
 * Inbound context captured from the Socket Mode interactive payload. Used by
 * the `cscb.click_handler.invoked` event so investigations can
 * pivot by clicking user or by the Slack message being clicked against.
 * Optional so unit-test call sites can omit it; the trail event records the
 * fields as undefined/missing when not supplied (open envelope ).
 */
export interface ClickInteractionContext {
  /** Inbound Slack channel id from the interactive payload. */
  channel?: string
  /** The clicked-message ts from the interactive payload. */
  messageTs?: string
  /** Clicking user's Slack id from the interactive payload. */
  user?: string
}

/**
 * Handle a permission Block Kit click. Returns true when the action_id was a
 * valid permission decision (the caller has already ack'd); false when the
 * action_id did not match the expected shape (caller should keep looking).
 * Parsing comes first: an action_id that does not parse returns false before
 * the receiving persona is resolved.
 */
export async function handlePermissionClick(
  actionId: string,
  deps: ClickDeps,
  context: ClickInteractionContext = {},
): Promise<boolean> {
  const parsed = parsePermissionActionId(actionId)
  if (parsed === null) return false

  const { decision, instanceId, requestToken } = parsed
  const emit = deps.emitTrail ?? defaultEmitTrail
  // live_pending captures the click-time state. Read the entry
  // here so the trail event records the value at handler entry, before any
  // markHandled / drop later in this function (or in the next tick) mutates
  // the map.
  const earlyEntry = getLivePermission(instanceId, requestToken)
  emit({
    event: 'cscb.click_handler.invoked',
    instance_id: instanceId,
    request_token: requestToken,
    channel: context.channel ?? earlyEntry?.channelId,
    message_ts: context.messageTs ?? earlyEntry?.messageTs,
    user: context.user,
    raw_action_id: actionId,
    decision,
    live_pending: earlyEntry !== undefined,
  })

  const receivingKey = deps.receivingPersonaKey
  const persona = receivingKey === undefined ? undefined : deps.getPersona(receivingKey)
  if (persona && !isSupportedPersona(persona)) return true
  if (!persona) {
    logDeps(
      deps,
      `[slack] permission-click-handler: cannot resolve the receiving persona ` +
        `(receiving key=${receivingKey ?? 'undefined'}, ` +
        `instance_id=${instanceId}, ` +
        `action_id=${actionId}, ` +
        `request_token=${requestToken}) ` +
        `— logging and bypassing this click. This is a CSCB bug — investigate.`,
    )
    return true
  }

  // Fail closed: a button built for another persona's instance is never
  // decided or updated through this persona. The request stays open and
  // times out on agent-director's side.
  const expectedInstanceId = personaInstanceId(persona.key)
  if (instanceId !== expectedInstanceId) {
    logDeps(
      deps,
      `[slack] permission-click-handler: click for ${instanceId} received for ` +
        `${renderPersonaRef(persona.name, persona.key)} (instance ${expectedInstanceId}) — ` +
        `not deciding (request_token=${requestToken})`,
    )
    return true
  }

  // A forwarded click can outlive persona teardown while decide is pending.
  const registrationCurrent = permissionPromptRegistrationGuard(persona.key)
  const isCurrent = () => {
    if (!registrationCurrent()) return false
    try { const current = deps.getPersona(persona.key); return !!current && isSupportedPersona(current) } catch { return false }
  }
  // Treat the envelope as a pair: never combine a clicked channel with the
  // primary's timestamp. Ownership checks above precede discovery.
  const clicked = typeof context.channel === 'string' && context.channel !== '' &&
    typeof context.messageTs === 'string' && context.messageTs !== ''
    ? { channelId: context.channel, messageTs: context.messageTs } : undefined
  if (clicked && getLivePermission(instanceId, requestToken)) {
    rememberPermissionPromptCopy(instanceId, requestToken, persona.key, clicked)
  }
  const renderCopies = async (text: string, blocks: unknown[], tag: ClosureVerdictTag, terminal = false) => {
    const entry = getLivePermission(instanceId, requestToken)
    const copies = entry ? permissionPromptCopies(entry) : clicked ? [{ ...clicked, handled: false }] : []
    for (const copy of copies) {
      if (!isCurrent()) return
      const ok = await renderPromptUpdate(deps, emit, persona, { instanceId, requestToken, ...copy }, text, blocks, tag)
      if (!isCurrent()) return
      if (terminal) copy.handled = ok
    }
    if (terminal && entry) entry.handled = copies.every(copy => copy.handled)
  }

  // AD is the source of truth. Always call decide
  // with the decoded request_token — including for stale clicks whose
  // composite key is no longer in the pending map. This is the click's ONLY
  // AD interaction (retires the pre-decide get).
  const decideEnvelope = {
    event: 'cscb.ad_decide.attempted',
    instance_id: instanceId,
    request_token: requestToken,
    decision,
  }
  try {
    const result = await withOutageDetection(persona.key, undefined, 'decide', (client) =>
      decideWithToken(client, {
        instance_id: instanceId,
        decision,
        request_token: requestToken,
      }),
    )
    if (!isCurrent()) return true
    // Retain a discovered copy for either delivery result before rendering.
    // Failed or unavailable Slack updates then remain for the closing sweep.
    const pending = clicked
      ? rememberPermissionPromptCopy(instanceId, requestToken, persona.key, clicked)
      : getLivePermission(instanceId, requestToken)
    // call-side success emission.
    emit({ ...decideEnvelope, result_class: 'ok' satisfies AdDecideResponseClass, delivery: result.delivery, confirm_by: result.confirm_by })
    if (result.delivery !== 'delivered') {
      if (pending) pending.awaitingDelivery = true
      logDeps(deps, `[slack] permission-click: verdict recorded for ${instanceId} token=${requestToken}, delivery not confirmed; polling until ${result.confirm_by}`)
      return true
    }
  } catch (err) {
    if (!isCurrent()) return true
    // The `AgentDirectorError` check only narrows the type for the trail fields.
    if (
      err instanceof AgentDirectorError &&
      (isAdErrorInstance(err, ErrSystemInstallDisappeared) || classifyAdError(err).errorClass === AD_ERROR_CLASS_ENVIRONMENT)
    ) {
      // ad/tmux carve-out: the wrapper already raised the outage
      // flag (one Slack onset alert via the state machine). Forensic
      // requirement: the trail JSONL must still carry the typed error name
      // and message so post-incident debugging can correlate the click
      // attempt with the AD-down cause — the loud Slack alert tells the
      // operator something is broken; the trail entry tells the engineer
      // what was actually thrown.
      const result_class: AdDecideResponseClass = err.errName as AdDecideResponseClass
      // Redacted (URL-like and token-like text replaced) before it is recorded.
      const raw_error_message = redactSlackLogText(err.message)
      emit({ ...decideEnvelope, result_class, raw_error_message })
      return true
    }
    // call-side failure emission. Classify against the same AD
    // error names the existing branches discriminate on so the trail's
    // result_class stays consistent with src/agent-director-errors.ts. The
    // existing logDeps operational logging is preserved alongside the
    // canonical trail event — the two serve different purposes (live
    // stderr vs after-the-fact debugging).
    const result_class: AdDecideResponseClass = classifyAdDecideError(err)
    const emission: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown } = {
      ...decideEnvelope,
      result_class,
    }
    if (result_class === 'other') {
      // Kept for forensics, but redacted first: the trail is a
      // server-written file, and a thrown message can hold a URL or a token.
      const raw = err instanceof Error ? err.message : String(err)
      emission['raw_error_message'] = redactSlackLogText(raw)
    }
    emit(emission)

    // AD owns the winning verdict. A stale click supplies the exact copy
    // to repaint even after its logical live entry has been dropped.
    if (err instanceof ErrAlreadyDecided) {
      if (clicked) {
        await renderPromptUpdate(deps, emit, persona, { instanceId, requestToken, ...clicked },
          ALREADY_ANSWERED_PROMPT_TEXT,
          [{ type: 'section', text: { type: 'mrkdwn', text: ALREADY_ANSWERED_PROMPT_TEXT } }],
          'click_handler_already_answered')
      }
      return true
    }
    // the relay window for this request elapsed before the click landed.
    // AD refuses the verdict because Claude has already fallen back to asking
    // at its own tmux pane. Nothing is broken and nothing is retryable here —
    // re-deciding would fail identically, and killing or respawning the session
    // would destroy a healthy session over one un-relayed prompt. The only
    // useful action is to tell the operator loudly that their click did NOT
    // land and where the prompt now lives.
    if (err instanceof ErrRelayFallenBack) {
      logDeps(
        deps,
        `[slack] permission-click: ErrRelayFallenBack from decide for ${instanceId} ` +
          `(request_token=${requestToken}) — relay window elapsed; the prompt must be ` +
          `answered at the session's tmux pane`,
      )
      // This refusal is not an applied verdict; later AD reconciliation may
      // still replace the fallback rendering on every known copy.
      await renderCopies(RELAY_FALLEN_BACK_TEXT, buildRelayFallenBackBlocks(), 'click_handler_relay_fallen_back')
      return true
    }
    // AD took no verdict: it has no open request it will answer by this
    // token. Re-deciding would be refused the same way and the session is not
    // at fault, so, as for ErrRelayFallenBack, the only useful action is to
    // tell the operator loudly that the click did NOT land. Unlike that
    // refusal, AD advises no pane answer here, so the repaint names none.
    if (err instanceof ErrNoOpenPermissionRequest) {
      logDeps(
        deps,
        `[slack] permission-click: ErrNoOpenPermissionRequest from decide for ${instanceId} ` +
          `(request_token=${requestToken}) — agent-director refused it (no open request it will answer); ` +
          `the click was not applied: ${describeAgentDirectorFailure(err)}`,
      )
      await renderCopies(NO_OPEN_REQUEST_TEXT, buildNoOpenRequestBlocks(), 'click_handler_no_open_request')
      return true
    }
    if (isInvalidFlagsError(err)) {
      logDeps(deps, `[slack] permission-click: ErrInvalidFlags from decide for ${instanceId} (request_token=${requestToken})`)
      // the ErrInvalidFlags step — one immediate
      // version re-check (a stop it decides ends the process), class
      // UNCLASSIFIED. The line above, the trail event, the no-retry and the
      // return value stay as they are.
      //
      // Started, not awaited: the router acks the Slack interactive payload
      // only after this handler returns, and a slow re-check (up to its time
      // limit) would hold that ack past Slack's window. The step
      // never rejects; the `.catch` only guards against an unhandled rejection.
      void classifyWithInvalidFlagsRecheck(err, deps.recheckAdVersion).catch(() => {})
      return true
    }
    // ErrAmbiguousRequest is a defense-in-depth backstop; under
    // contract it should be unreachable.
    if (err instanceof AgentDirectorError && err.errName === 'ErrAmbiguousRequest') {
      logDeps(deps, `[slack] permission-click: ErrAmbiguousRequest from decide for ${instanceId} (request_token=${requestToken})`)
      return true
    }
    logDeps(deps, `[slack] permission-click: decide failed for ${instanceId}: ${describeAgentDirectorFailure(err)}`)
    return true
  }

  // A delivered verdict repaints retained copies, including one just learned
  // from the envelope. Failed rendering stays eligible for the closing sweep.
  // Sibling requests remain separate.
  const text = decision === 'allow'
    ? '*Permission* — Allowed'
    : '*Permission* — Denied by operator'
  const blocks = buildDecisionBlocks(decision)
  const verdictTag: ClosureVerdictTag = decision === 'allow'
    ? 'click_handler_allow'
    : 'click_handler_deny'
  await renderCopies(text, blocks, verdictTag, true)
  return true
}

// ---------------------------------------------------------------------------
// inbound block_actions emission
// ---------------------------------------------------------------------------

/**
 * Classify a `block_actions` action_id for the trail event without
 * mutating state. Exported so `src/server.ts`'s `socket.on('interactive')`
 * handler stays a thin wiring layer and so this branch can be unit-tested
 * in isolation (server.ts has module-load side effects and is not directly
 * importable from tests).
 *
 * The decision split is intentional: a `perm_(allow|deny)_*` prefix
 * indicates a CSCB permission button whose body failed to parse
 * (`malformed_token`); anything else is foreign (`foreign_action_id`). Note
 * that `stale_prompt` is NOT a parse-failure reason here — a stale click
 * decodes fine and shows up as `cscb.click_handler.invoked{live_pending:false}`.
 */
const PERMISSION_BUTTON_PREFIX_RE = /^perm_(allow|deny)_/

export interface BlockActionTrailContext {
  /** Inbound Slack channel id from the interactive payload. */
  channel?: string
  /** Clicked message ts from the interactive payload. */
  messageTs?: string
  /** Clicking user's Slack id. */
  user?: string
}

/**
 * Emit one `cscb.block_action.received` event for an inbound `block_actions`
 * action_id. Called once per action in the payload's `actions` array,
 * regardless of whether the action_id decodes (— the
 * decode-failure case is the diagnostically critical surface for
 * "I clicked Allow and nothing happened").
 */
export function emitBlockActionReceived(
  actionId: string,
  context: BlockActionTrailContext,
  emit: (
    partial: Omit<TrailEventBase, 'ts'> & { [extra: string]: unknown },
  ) => void = defaultEmitTrail,
): void {
  const parsed = parsePermissionActionId(actionId)
  const base = {
    event: 'cscb.block_action.received',
    channel: context.channel,
    message_ts: context.messageTs,
    user: context.user,
    raw_action_id: actionId,
  }
  if (parsed !== null) {
    emit({
      ...base,
      instance_id: parsed.instanceId,
      request_token: parsed.requestToken,
      decision: parsed.decision,
    })
    return
  }
  const reason: ParseFailureReason = PERMISSION_BUTTON_PREFIX_RE.test(actionId)
    ? 'malformed_token'
    : 'foreign_action_id'
  emit({ ...base, parse_failure_reason: reason })
}
