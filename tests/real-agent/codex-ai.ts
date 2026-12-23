/** Private, import-safe D1 AI inputs and answer oracles. Nothing in this module
 * is written into a native bot's working directory. Synthetic controls do not
 * constitute a real-agent verdict. */
import { auditedAICorpus } from './ai-fixture-audit.ts'
import { completedCodexTurn, type CodexRollout, type CodexWindow } from './codex-evidence.ts'
import { harnessError, ORACLE_REASONS, type CodexFailureReason } from './codex-failure.ts'

export function requireEvidence(value: unknown, reason: string, fixedReason: CodexFailureReason = 'unclassified-harness-error'): asserts value {
  if (!value) throw harnessError(fixedReason, {}, reason)
}

/** Multipart delivery waits for the submitted part's completed native answer before
 * the production engine may send its successor. Other scenarios retain the
 * ordinary working-row delivery policy. No expected answer reaches the bot. */
export function codexMultipartSender<P extends { text?: string; no_enter?: boolean; key?: string }, R>(
  send: (params: P) => Promise<R>, completed: (text: string) => Promise<unknown>,
) {
  let pending: string | undefined, completing = false
  return async (params: P): Promise<R> => {
    requireEvidence(!completing, 'successor preceded completed acknowledgement', 'multipart-successor-before-acknowledgement')
    if (params.text !== undefined) requireEvidence(pending === undefined, 'replaced an unacknowledged part', 'multipart-unacknowledged-part-replaced')
    const result = await send(params)
    if (params.text !== undefined && params.no_enter) pending = params.text
    else if (params.key === 'Enter' && pending !== undefined) {
      completing = true
      try { await completed(pending); pending = undefined }
      finally { completing = false }
    }
    return result
  }
}
const stable = (v: any): string => JSON.stringify(v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, JSON.parse(stable(v[k]))]))
  : Array.isArray(v) ? v.map(x => JSON.parse(stable(x))) : v)

type OracleReason = typeof ORACLE_REASONS[number]
const READBACK_KEYS = ['case', 'body', 'messages', 'status']
const READBACK_ATTRIBUTES = ['source', 'chat_id', 'channel_name', 'message_id', 'user', 'user_id', 'bot_id', 'ts', 'thread_ts', 'via', 'attachment_count', 'attachments', 'part']
function oracleError(message: string, reason: OracleReason, fields: string[]) {
  return Object.assign(new Error(message), { reason, fields })
}
function requireOracle(value: unknown, message: string, reason: OracleReason, fields: string[]): asserts value {
  if (!value) throw oracleError(message, reason, fields)
}

/** Only fixed schema names may leave the container, including when an answer
 * invents object keys. Never include answer values or arbitrary JSON keys. */
function readbackFields(answer: any, expected: any): string[] {
  const fields: string[] = []
  for (const key of READBACK_KEYS) {
    if (stable(answer?.[key] ?? null) !== stable(expected?.[key] ?? null)) fields.push(key)
  }
  if (stable(answer?.attributes ?? null) !== stable(expected?.attributes ?? null)) {
    for (const key of READBACK_ATTRIBUTES) {
      if (stable(answer?.attributes?.[key] ?? null) !== stable(expected?.attributes?.[key] ?? null)) fields.push(`attributes.${key}`)
    }
    if (!fields.some(field => field.startsWith('attributes.'))) fields.push('attributes')
  }
  return fields.length ? fields : ['answer']
}

export function codexOracleFailure(label: unknown, error: unknown) {
  const caseLabel = typeof label === 'string' && /^(?:case_\d{2}|AC15|AC106)$/.test(label) ? label : 'unknown'
  const detail = error instanceof Error ? error as Error & { reason?: OracleReason; fields?: unknown } : undefined
  const known = detail?.reason !== undefined && ORACLE_REASONS.includes(detail.reason)
  const allowed = new Set(['answer', 'attributes', 'exchange', 'tools', 'usage', 'takeins', 'turn', 'model', 'completion', ...READBACK_KEYS, ...READBACK_ATTRIBUTES.map(key => `attributes.${key}`)])
  return { case: caseLabel, reason: known ? detail.reason : 'oracle-rejected',
    fields: known && Array.isArray(detail.fields) ? detail.fields.filter(field => typeof field === 'string' && allowed.has(field)) : [] }
}

export function tagReadback(typed: string, label: string) {
  const match = /^<channel ((?:[a-z_]+="[^"]*" ?)+)>([\s\S]*)<\/channel>$/.exec(typed)
  requireEvidence(match, 'invalid independent reference tag', 'independent-reference-tag-invalid')
  const decode = (s: string) => s.replace(/&(amp|quot|lt|gt);/g, (_, name: string) => ({ amp: '&', quot: '"', lt: '<', gt: '>' })[name]!)
  return { case: label, attributes: Object.fromEntries([...match[1]!.matchAll(/([a-z_]+)="([^"]*)"/g)].map(m => [m[1], decode(m[2]!)])), body: match[2] }
}

export function codexAICases(ac: number) {
  requireEvidence([11, 12, 20].includes(ac), 'unsupported corpus criterion', 'ai-corpus-criterion-invalid')
  const corpus = structuredClone(auditedAICorpus().ai) as any[]
  let rows = ac === 11 ? corpus : corpus.filter(row => (ac === 12
    ? ['hz_bang', 'hz_slash', 'hz_question', 'hz_tab', 'hz_backslash']
    : ['ex3_peer_bot_spoof', 'hz_attr_quotes']).includes(row.name))
  if (ac === 12) {
    const question = structuredClone(rows.find(row => row.name === 'hz_question'))
    question.name = 'hz_question_prefix'
    question.msg.text = '? ordinary question'
    question.msg.ts = question.msg.message_id = '1792000000.001401'
    question.typed = question.typed.replaceAll('1792000000.001400', question.msg.ts).replace('>?</channel>', '>? ordinary question</channel>')
    question.typed_len = question.typed.length
    rows.push(question)
  }
  if (ac === 20) {
    const row = rows[0]!
    const originalSender = `user="${row.msg.user}" bot_id="${row.msg.bot_id}"`
    row.msg.user_id = 'U0REAL20'; row.msg.user = 'E6 Real Sender'; delete row.msg.bot_id
    row.typed = row.typed.replace(originalSender, 'user="E6 Real Sender" user_id="U0REAL20"')
    row.typed_len = row.typed.length
  }
  return rows.map((row, i) => ({ ...row, label: `case_${String(i + 1).padStart(2, '0')}`,
    expected: tagReadback(row.typed, `case_${String(i + 1).padStart(2, '0')}`) }))
}

/** Fixed seed, vocabulary and punctuation, with natural spaces at 680/1360/1900
 * for the AC15-only small tag cap. No expected body in model files. */
export function codexAC15Body() {
  let state = 20261017
  const words = 'amber birch cedar dawn elm fern grove harbor iris jade kelp lake maple nest oak pine quartz reed shore thyme umber vale willow yarrow zephyr acorn brook coral dune ember field garden hazel island juniper kite linen meadow nutmeg olive pebble robin sage tulip violet walnut azure blossom clover drift feather ginger honey ivory jasmine lilac moss orchard petal ripple sorrel'.split(' ')
  const separators = [' ', ' ', ' ', ', ', '. ', '; ', ': ', ' - ', '! ', '? ']
  const pick = (values: string[]) => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return values[(state >>> 16) % values.length]! }
  let body = ''
  for (const width of [680, 680, 540]) {
    let span = ''
    while (span.length < width) {
      let token = pick(words) + pick(separators)
      const remaining = width - span.length
      if (token.length > remaining || remaining - token.length === 1) token = remaining % 2 === 0 ? 'a ' : 'ox '
      span += token
    }
    body += span
  }
  requireEvidence(Buffer.byteLength(body) === 1900, 'body recipe drift', 'ai-body-recipe-invalid')
  return body
}

export function codexAC15Message() {
  // Preserve actual DM metadata width, hence its reviewed part boundaries.
  const ts = '1792000100.000100'
  return { chat_id: 'D0AIAC15', channel_name: 'dm', message_id: ts, user: 'stub-u0aiac15', user_id: 'U0AIAC15', ts, via: 'dm', text: codexAC15Body() }
}

export function codexSlackInput(msg: any) {
  return { source: 'slack', text: msg.text, key: { chat_id: msg.chat_id, ts: msg.ts }, channel: msg.chat_id,
    channel_type: msg.chat_id.startsWith('D') ? 'im' : 'channel', ts: msg.ts, via: msg.via,
    user: msg.user_id, bot_id: msg.bot_id, username: msg.user, thread_ts: msg.thread_ts,
    files: msg.attachment_count ? [{ name: 'build-log.txt', mimetype: 'text/plain', size: 18342 }] : undefined }
}

export function assertCodexNoShell(rollout: CodexRollout) {
  // rust-v0.159.2 core/src/user_shell_command.rs and its formats_basic_record
  // test: native ! commands are ordinary user Message/InputText records with
  // this contextual-fragment wrapper, not only an event with a special kind.
  requireEvidence(!rollout.records.some(r => /user_shell_command|user_shell|bash-input/.test(r.kind)
    || r.role === 'user' && r.text?.trimStart().startsWith('<user_shell_command>')), 'native user shell mode observed', 'native-shell')
}

export function assertCodexAnswer(rollout: CodexRollout, window: CodexWindow, expected: unknown, options: { noTools?: boolean } = {}) {
  const complete = completedCodexTurn(rollout, window)
  // Check the entire observed exchange, including late stops/tool actions and
  // duplicate copies, rather than accepting an earlier matching JSON alone.
  const exchange = rollout.records.filter(r => r.offset >= window.offset)
  requireOracle(!exchange.some(r => r.failed || r.model !== undefined && r.model !== window.model), 'AI exchange stopped or changed model', 'exchange-failed-or-model-changed', ['exchange'])
  if (options.noTools) requireOracle(!exchange.some(r => r.tool), 'AI exchange performed a tool action', 'unexpected-tool', ['tools'])
  try { assertCodexNoShell(rollout) }
  catch { throw oracleError('native user shell mode observed', 'native-shell', ['exchange']) }
  let answer: unknown
  try { answer = JSON.parse(complete.answer) } catch { throw oracleError('native answer is not one complete JSON value', 'answer-not-json', ['answer']) }
  if (stable(answer) !== stable(expected)) throw oracleError('native JSON read-back differs', 'read-back-differs', readbackFields(answer, expected))
  requireOracle(complete.tokens && complete.tokens.input > 0 && complete.tokens.output > 0, 'native positive usage missing', 'positive-usage-missing', ['usage'])
  return complete
}

export function assertCodexMultipart(parts: string[], body: string, completions: { answer: string; receipt: { offset: number }; completion: { offset: number } }[]) {
  requireEvidence(parts.length === 3 && completions.length === 3, 'requires exactly three parts and completed acknowledgements', 'multipart-acknowledgement-count-mismatch')
  const bodies = parts.map((part, i) => {
    requireEvidence(Buffer.byteLength(part) <= 880, 'part exceeds byte limit', 'multipart-part-byte-bound-exceeded')
    const tag = tagReadback(part, "AC15")
    requireEvidence(tag.attributes.part === `${i + 1}/3`, 'part identity/order differs', 'multipart-part-identity-mismatch')
    if (i < 2) {
      let ack: any
      try { ack = JSON.parse(completions[i]!.answer) } catch { throw harnessError('multipart-acknowledgement-not-json', {}, 'nonfinal acknowledgement missing') }
      requireEvidence(stable(ack) === stable({ status: 'received' }), 'nonfinal acknowledgement differs', 'multipart-acknowledgement-mismatch')
      requireEvidence(completions[i]!.completion.offset < completions[i + 1]!.receipt.offset, 'acknowledgement did not precede next part', 'multipart-acknowledgement-order-mismatch')
    }
    return tag.body
  })
  requireEvidence(JSON.stringify(bodies.map(s => Buffer.byteLength(s))) === '[680,680,540]', 'reviewed part boundaries differ', 'multipart-boundaries-mismatch')
  requireEvidence(bodies.join('') === body && Buffer.byteLength(body) === 1900, 'reassembly differs', 'multipart-reassembly-mismatch')
}

export function assertCodexDuplicateTakeins(rollout: CodexRollout, first: CodexWindow, second: CodexWindow) {
  try {
    requireEvidence(first.session === second.session && first.text === second.text && second.offset > first.offset && second.sentAt > first.sentAt, 'duplicate lacks two independent send windows')
    const a = completedCodexTurn(rollout, first), b = completedCodexTurn(rollout, second)
    requireEvidence(a.receipt.offset < second.offset && a.completion.offset < b.receipt.offset && a.receipt.offset !== b.receipt.offset,
      'two actual identical DM take-ins not established')
    return [a, b]
  } catch { throw oracleError('two actual identical DM take-ins not established', 'duplicate-takeins-differ', ['takeins']) }
}
