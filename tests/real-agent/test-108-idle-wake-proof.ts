/** Pure recorded-evidence oracle. Never reads a pane or infers AD state. */
import { shimCommand } from '../integration/fixtures/transcript-receipts.ts'
import { idleWakeElapsed } from './test-108-idle-wake-records.ts'

export interface IdleWakeEvidence {
  key: string; timing: string; directory: string; baseline: any
  journal: any[]; calls: { at: number; words: string[] }[]; trail: any[]
  lookup: any; message: any; row: any; server: string; slack: any[]; ts: string
  observedAt: number
}
export function idleWakeVerdicts(e: IdleWakeEvidence) {
  const wake: string[] = [], alert: string[] = []
  const check = (ok: unknown, reason: string) => { if (!ok) wake.push(reason) }
  const instance = 'cscb_' + e.key, initial = e.baseline.row
  const arg = (c: { words: string[] }, flag: string) => {
    const args = shimCommand(c.words).args, at = args.indexOf(flag)
    return at >= 0 ? args[at + 1] : args.find(w => w.startsWith(flag + '='))?.slice(flag.length + 1)
  }
  const accepted = e.journal.filter(r => r.kind === 'accepted' && !r.compact && r.key?.ts === e.ts
    && r.key?.chat_id === 'D0' + e.key.replaceAll('_', '').toUpperCase())
  check(accepted.length === 1, 'missing or duplicate exact DM acceptance')
  const records = e.journal.filter(r => r.seq === accepted[0]?.seq)
  const intents = records.filter(r => r.kind === 'submitted')
  const intent = intents[0]
  check(intents.length === 1 && intent.part === 1 && intent.instance_id === instance
    && intent.session_id === initial.session_id, 'missing exact single submitted intent')
  const fixed = records.filter(r => r.kind === 'fixed')
  check(fixed.length === 1 && fixed[0].parts?.length === 1, 'head is not one fixed part')
  const sends = e.calls.filter(c => shimCommand(c.words).verb === 'send-keys' && arg(c, '--instance-id') === instance
    && arg(c, '--delivery-request-id') === intent?.delivery_request_id)
  check(sends.length === 1 && arg(sends[0]!, '--caller-uuid') === intent?.caller_uuid
    && arg(sends[0]!, '--delivery-request-id') === intent?.delivery_request_id
    && arg(sends[0]!, '--text') === fixed[0]?.parts?.[0]
    && arg(sends[0]!, '--send-mode') === (e.timing === 'after_turn' ? 'wait_turn' : 'steer_turn')
    && sends[0]!.words.some(w => w === '--confirmed-delivery' || w === '--confirmed-delivery=true')
    && !sends[0]!.words.some(w => ['--key', '--no-enter', '--force'].some(f => w === f || w.startsWith(f + '=')))
    && sends[0]!.at >= intent?.at, 'send is duplicated, foreign or changed mode')
  const handover = e.message?.handed_over_at_ms ?? e.observedAt
  check(!e.calls.some(c => c.at >= e.baseline.at && c.at <= handover && ['spawn', 'resume', 'force-delivery', 'send-keys'].includes(shimCommand(c.words).verb!)
    && arg(c, '--instance-id') === instance && !sends.includes(c)), 'intervening launch or input')
  const r = e.lookup?.result, m = e.message
  check(e.lookup?.lookup === 'found' && r?.caller_uuid === intent?.caller_uuid
    && r?.request_id === intent?.delivery_request_id && r?.instance_id === instance,
  'missing own public AD Result')
  check(r?.final === true && r?.reason === 'wait_turn_raced' && r?.class === 'sent_unconfirmed'
    && r?.forced === false, 'AD Result is not a final unforced wake (wait_turn_raced)')
  check(m?.result_final === 1 && m?.result_reason === r?.reason && m?.result_class === r?.class
    && m?.bound_session_id === initial.session_id && m?.bound_session_id === r?.session_id
    && typeof m?.bound_launch_token === 'string' && m.bound_launch_token.length > 0
    && m.bound_launch_token === r?.launch_token, 'durable AD/public Result binding differs')
  // CSCB submitted.at is its durable pre-call send record. AD owns the
  // request-keyed handed_over_at_ms; lookup/poll time is never the end clock.
  const elapsed = idleWakeElapsed(m, intent)
  check(elapsed !== null && elapsed >= 0 && elapsed <= 10_000,
    'wake hand-over exceeded 10000 ms from CSCB submitted.at')
  const delivered = records.filter(r => r.kind === 'delivered')
  check(delivered.length === 1 && delivered[0].receipt?.path === 'agent-director:get-delivery'
    && delivered[0].receipt?.uuid === intent?.delivery_request_id
    && delivered[0].ad?.launch_token === r?.launch_token && delivered[0].ad?.session_id === initial.session_id,
  'CSCB has no single AD-bound delivery')
  check(!records.some(r => ['sent', 'refused', 'submission-blocked', 'abandoned'].includes(r.kind)),
    'head escaped covered delivery')
  check(e.row?.instance_id === instance && e.row.session_id === initial.session_id
    && e.row.started_at === initial.started_at, 'native launch changed')
  const own = e.trail.filter(t => t.instance_id === instance)
  check(own.some(t => t.event === 'ad.hook.fired' && t.event_name === 'SessionStart'
    && t.session_id === initial.session_id && Date.parse(t.ts) <= e.baseline.at), 'missing own launch trail')
  check(e.trail.slice(e.baseline.trailCount).some(t => t.instance_id === instance
    && t.session_id === initial.session_id && t.event === 'ad.hook.fired' && t.event_name === 'FileChanged'
    && Date.parse(t.ts) >= intent?.at && Date.parse(t.ts) <= e.observedAt), 'missing own FileChanged wake trail')
  // FileChanged is the expected arrival-driven wake, not an independent
  // readiness event. Its callback can be logged after the durable hand-over.
  // Every other own-session hook is forbidden through hand-over, including
  // Notification and turn-end hooks that can re-signal this same wake path.
  // Do not let a new hook name silently bypass a hand-maintained denylist.
  check(!e.trail.slice(e.baseline.trailCount).filter(t => t.instance_id === instance).some(t => {
    const at = Date.parse(t.ts)
    if (Number.isFinite(at) && at > handover) return false
    if (t.event === 'ad.hook.fired') {
      if (t.event_name === 'SessionStart') return true // any new launch on this instance
      if (t.session_id && t.session_id !== initial.session_id) return false
      return t.event_name !== 'FileChanged' || t.session_id !== initial.session_id
    }
    return ['ad.spawn.reused', 'ad.spawn.created', 'ad.spawn.state_transition', 'ad.resume.observed'].includes(t.event)
  }), 'independent readiness/wake event or new launch preceded hand-over')

  // The single accepted head binds both surfaces; no later FIFO item exists.
  // Keep the wake verdict failing on 91091c04 even when both alerts pass.
  const logs = e.server.split('\n').filter(l => l.includes('delivery-stuck:'))
  const notices = e.slack.filter(s => s.event === 'api' && s.method === 'chat.postMessage'
    && typeof s.text === 'string' && s.text.includes('*Delivery stuck*'))
  const alertRequired = e.directory === 'setgid' && wake.length > 0
  if (alertRequired) {
    if (!(intents.length === 1 && e.observedAt - intent.at >= 6000 && accepted.length === 1
      && e.journal.filter(r => r.kind === 'accepted' && !r.compact).length === 1
      && delivered.length === 0 && e.row?.state === 'waiting'
      && r?.final === false && r?.class === 'held' && r?.wait?.reason === 'readiness_unknown')) {
      alert.push('missing idle readiness_unknown hold across multiple stuck intervals')
    }
    if (!(logs.length === 1 && logs[0]!.includes('reason=covered-held')
      && logs[0]!.includes('key=' + e.key + ')') && logs[0]!.includes('ts=' + JSON.stringify(e.ts)))) {
      alert.push('expected exactly one covered-held server log for this head')
    }
    // Persona notices use its configured contact DM, not the inbound chat.
    // The stub assigns the opened DM from the API event's sequence number.
    const opens = e.slack.filter(s => s.event === 'api' && s.method === 'conversations.open'
      && s.label === e.key.replaceAll('_', ''))
    const open = opens[0]
    if (!(opens.length === 1 && open.status === 200 && open.answer === 'ok'
      && Number.isSafeInteger(open.seq) && open.seq > 0
      && notices.length === 1 && notices[0].label === e.key.replaceAll('_', '')
      && notices[0].channel === 'D0STUB' + String(open.seq).padStart(4, '0')
      && Number.isSafeInteger(notices[0].seq) && notices[0].seq > open.seq && notices[0].status === 200
      && notices[0].answer === 'ok' && notices[0].text.includes('cscb_' + e.key)
      && notices[0].text.includes('readiness_unknown'))) {
      alert.push('expected exactly one successful fake-Slack notice for this head')
    }
  }
  return { wake: wake.length ? 'FAIL' : 'PASS', wakeFailures: wake,
    alert: alertRequired ? alert.length ? 'FAIL' : 'PASS' : 'not-required', alertFailures: alert,
    sendToHandoverMs: elapsed, stuckLogs: logs.length, stuckNotices: notices.length }
}
