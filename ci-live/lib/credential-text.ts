/**
 * Inspect literal and decoded views for credential fields, known values and
 * token shapes. An unknown opaque value without a field or shape is undetectable.
 * Never open a login to expand the set of known values.
 */
const MAX_LAYERS = 16
const MAX_VIEWS = 64 // Including the literal input. A 64 KiB block gives at most 4,194,304 characters.
const MAX_RUN = 1024 * 1024
const PERCENT_BYTES = /(?:%[\da-f]{2})+/gi
const UNICODE = /\\u([\da-f]{4})/gi
const JSON_ESCAPE = /\\(?:u([\da-fA-F]{4})|(["\\/bfnrt]))/g
const JSON_CHARS: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
// A percent-encoded UTF-8 sequence can be partial even after a full triplet.
const PARTIAL_ESCAPE = /\\(?:u[\da-f]{0,3})?$|%[\da-f]?$/i
const PARTIAL_UTF8 = /%(?:c[2-9a-f]|d[\da-f]|e[\da-f](?:%[89ab][\da-f])?|f[0-4](?:%[89ab][\da-f]){0,2})$/i

function unfinishedEscape(text: string): boolean {
  return PARTIAL_ESCAPE.test(text) || PARTIAL_UTF8.test(text)
}

function percentBytes(part: string): string {
  // Decode valid bytes even next to a malformed UTF-8 sequence.
  return Buffer.from(part.replaceAll('%', ''), 'hex').toString()
}

function unescapeJson(_escape: string, hex: string, quoted: string): string {
  return hex ? String.fromCharCode(parseInt(hex, 16)) : JSON_CHARS[quoted] ?? quoted
}

function* nextViews(text: string) {
  if (text.includes('\\')) {
    yield text.replace(JSON_ESCAPE, unescapeJson)
    // Decode either kind independently too. The other may be literal data.
    if (/\\u[\da-f]{4}/i.test(text)) {
      yield text.replace(UNICODE, unescapeJson)
      yield text.replace(/\\(["\\/bfnrt])/g, (_, quoted) => JSON_CHARS[quoted] ?? quoted)
    }
  }
  if (text.includes('%')) yield text.replace(PERCENT_BYTES, percentBytes)
  // Form decoding converts '+' before percent escapes. %2B yields a plus.
  if (text.includes('+')) yield text.replaceAll('+', ' ').replace(PERCENT_BYTES, percentBytes)
}

type Inspect = (view: string, layer: number) => boolean

/** Breadth first so each distinct view is expanded at its shallowest depth.
 * Inspect before decoding again. An exhausted budget is itself a refusal. */
function hasUnsafeView(inputs: string[], inspect: Inspect): boolean {
  const seen = new Set(inputs)
  if (seen.size > MAX_VIEWS) return true
  let level = inputs
  for (let depth = 0; level.length; depth++) {
    const next: string[] = []
    for (const view of level) {
      if (inspect(view, depth)) return true
      for (const decoded of nextViews(view)) {
        if (seen.has(decoded)) continue
        if (depth === MAX_LAYERS || seen.size >= MAX_VIEWS) return true
        seen.add(decoded)
        next.push(decoded)
      }
    }
    level = next
  }
  return false
}

/** Return a decoded diagnostic for readers that need text. A split escape
 * waits for more input. Only the inspection over all views certifies text. */
export function decodeDiagnosticEscapes(text: string, pending?: string[], inspect?: Inspect, form = false): string | null {
  const input = (pending?.[0] ?? '') + text
  let result = input, unfinished = false
  if (hasUnsafeView([input], (view, depth) => {
    if (unfinishedEscape(view)) unfinished = true
    if (view.length < result.length) result = view
    return !!inspect?.(view, depth)
  })) return null
  if (unfinished && (!pending || !text || input.length > MAX_RUN)) return null
  if (pending) pending[0] = unfinished ? input : ''
  if (unfinished) return ''
  return form ? result.replaceAll('+', ' ') : result
}

export function codexCredentialName(name: string): boolean {
  return /(?:access|refresh)[_. -]*token/i.test(name)
    || (/openai|codex/i.test(name) && /key|token|secret|auth|credential/i.test(name))
}

const FIELD = /apikey|(?:access|refresh|id|bot|app)token|agentidentity|bedrockaccesskeys|authmode|lastrefresh|loginownerid|oauthprovenance|accountid|authjson|bearer/i
const PROVIDER = /openai|codex/i
const KEY = /key|token/i
function credentialName(name: string): boolean {
  return FIELD.test(name) || (PROVIDER.test(name) && KEY.test(name))
}

// A bare "tokens" is also the matrix usage counter. Check credential fields
// inside it. A password source must also reject a pasted token container.
function credentialField(text: string, password = false): boolean {
  if (/bearer\s+/i.test(text)) return true
  if (password && /["'][\w.-]*(?:tokens?|secret|password)["']\s*:/i.test(text)) return true
  if (password ? /password\s*=/i.test(text) : /password\s*[:='"]/i.test(text)) return true
  const compact = text.replace(/[\s_.-]+/g, '')
  for (const match of compact.matchAll(/[a-z0-9]+/gi)) {
    const delimiter = compact[match.index + match[0].length]
    if (delimiter && /[:='"]/.test(delimiter) && credentialName(match[0])) return true
  }
  return false
}

// In one base64url run all eligible JWT starts share the same dots. Try
// only the first, so repeated "eyJ-" cannot rescan a long header per start.
export const TOKEN_SHAPE = /\b(?:sk-[\w-]+|(?:xox[a-z]|xapp)-[\w%.-]+|xoxe\.[\w%.-]+|eyJ(?<!\beyJ[\w-]*?eyJ)[\w-]+\.[\w-]+\.[\w-]+)\b/g

interface Inspection {
  known?: Iterable<string>
  mode?: 'password' | 'key' | 'values' | 'fields'
  matchesSecret?: (text: string) => boolean
}

/** Compare trimmed values and folded whitespace, including the reverse
 * direction for a CI key that is a substring of a longer known credential. */
export function containsCredential(text: string, options: Inspection = {}): boolean {
  // A percent escape can itself be part of a JSON-quoted credential.
  const known = Array.from(options.known ?? []).flatMap(value =>
    value.includes('%') ? [value, value.replace(PERCENT_BYTES, percentBytes)] : [value]
  ).map(value => value.trim().replace(/\s+/g, ' ')).filter(Boolean)
  const inspect = (view: string) => {
    if (options.mode === 'fields') return credentialField(view)
    const folded = view.replace(/\s+/g, ' ')
    if (known.some(secret => folded.includes(secret) || (options.mode === 'key' && folded.trim() && secret.includes(folded.trim())))) return true
    if (options.matchesSecret?.(folded)) return true
    if (options.mode === 'values') return false
    if (credentialField(view, options.mode === 'password')) return true
    // The Claude key is the one input that may itself be a native Anthropic key.
    return !(options.mode === 'key' && /^sk-ant-[A-Za-z0-9_-]+$/.test(view)) && !!view.match(TOKEN_SHAPE)
  }
  return hasUnsafeView([text], view => inspect(view) || unfinishedEscape(view))
}

// A literal space survives every decoder and can only join pieces of a field
// name. Keep its compact prefix, including provider/key matches far apart.
function evidencePrefix(text: string): string {
  let i = text.length
  while (i && /[\w\s.-]/.test(text[i - 1]!)) i--
  const word = text.slice(i).replace(/[\s_.-]+/g, '')
  const prefix = credentialName(word) ? 'apikey' : PROVIDER.test(word) ? 'codex' : KEY.test(word) ? 'key' : ''
  return prefix + word.slice(-32) + ' '
}

// Keep every raw character that can participate in a token, an escape or
// the redaction marker. No decoder can join a token across any other literal
// character. Replaying the raw run also preserves different decoder orders.
function pendingRun(text: string): string {
  let start = text.length
  for (const run of text.matchAll(/[\w.%+\\[-]+/g)) {
    if (run[0].length > MAX_RUN) throw new Error('Unsafe scheduler evidence')
    if (run.index + run[0].length === text.length) start = run.index
  }
  return text.slice(start)
}

export function evidenceReader() {
  let pending = '', prefixes = new Set(['']), redacted = false
  return (chunk: string) => {
    const raw = pending + chunk
    if (!raw) return redacted
    const inputs = Array.from(prefixes, prefix => prefix + raw)
    pending = chunk ? pendingRun(raw) : ''
    const end = raw.length - pending.length
    const unsafe = hasUnsafeView(inputs, view => {
      if (view.includes('[REDACTED:')) redacted = true
      return !!view.match(TOKEN_SHAPE) || credentialField(view) || (!chunk && unfinishedEscape(view))
    })
    if (unsafe) throw new Error('Unsafe scheduler evidence')
    // A run can begin in an otherwise plain block, then finish as encoded
    // text. Keep all field contexts up to the last stable separator only.
    if (end && /\s/.test(raw[end - 1]!)) {
      const next = new Set<string>()
      const completed = inputs.map(input => input.slice(0, input.length - pending.length))
      if (hasUnsafeView(completed, view => {
        next.add(evidencePrefix(view))
        return false
      })) throw new Error('Unsafe scheduler evidence')
      prefixes = next
    } else if (end) prefixes = new Set([''])
    return redacted
  }
}
