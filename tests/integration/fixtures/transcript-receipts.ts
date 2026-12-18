/** Executable evidence adapter for real scenarios (b.omv SR-14.1).
 * Legacy take-ins use the installed tarball's parser and exact matcher.
 * Covered take-ins use AD's documented Claude wrapper, only in this audit.
 * Importing this helper performs no I/O; CLI entry points require the CI image.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { CLAUDE_COVERED_FORM_B_VERSION } from '../../fixtures/claude-covered-versions.ts'

export interface TranscriptEntry { path: string; offset: number; at: number; value: any; kind: string; text?: string; uuid?: string }
export interface TokenTotals { input: number; output: number; cache_read: number; cache_creation: number }
export interface ReceiptAdapters {
  receiptTextMatches(record: string, expected: string): boolean
  parseDeliveryTranscriptRecord(agent: 'claude', value: unknown): { kind: string; text?: string; uuid?: string }
}
/** Keep the scenario adapter stable while production owns the native schema. */
export function profileReceiptAdapters(
  transcript: { parseRecord(value: unknown): ReturnType<ReceiptAdapters['parseDeliveryTranscriptRecord']> },
  receiptTextMatches: ReceiptAdapters['receiptTextMatches'],
): ReceiptAdapters {
  return { receiptTextMatches, parseDeliveryTranscriptRecord: (_agent, value) => transcript.parseRecord(value) }
}
/** Both image entry points use exports from the selected package, including
 * earlier downgrade targets that still expose the free parser. No local schema. */
export async function packageReceiptAdapters(importModule: (path: string) => Promise<Record<string, any>>): Promise<ReceiptAdapters> {
  const receipt = await importModule('delivery-receipt.ts')
  if (typeof receipt.receiptTextMatches !== 'function') throw new Error('Package receipt matcher is unavailable')
  if (typeof receipt.parseDeliveryTranscriptRecord === 'function') {
    return { receiptTextMatches: receipt.receiptTextMatches, parseDeliveryTranscriptRecord: receipt.parseDeliveryTranscriptRecord }
  }
  const profiles = await importModule('agent-profiles.ts')
  const transcript = profiles.CLAUDE_PROFILE?.deliveryTranscript
  if (typeof transcript?.parseRecord !== 'function') throw new Error('Package receipt profile parser is unavailable')
  return profileReceiptAdapters(transcript, receipt.receiptTextMatches)
}
export async function packedReceiptAdapters(pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'): Promise<ReceiptAdapters> {
  if (!existsSync('/etc/cscb-ci-image')) throw new Error('transcript-receipts requires the CI image')
  return packageReceiptAdapters(path => {
    if (path === 'delivery-receipt.ts') return import(join(resolve(pkg), 'src/delivery-receipt.ts'))
    if (path === 'agent-profiles.ts') return import(join(resolve(pkg), 'src/agent-profiles.ts'))
    throw new Error('Unsupported package receipt module')
  })
}
/** Switch evidence uses the installed queue's durable schema, behind the
 * same image boundary as the native receipt adapters. */
export async function packedQueueRecordValidator(pkg: string): Promise<(record: unknown) => boolean> {
  if (!existsSync('/etc/cscb-ci-image')) throw new Error('transcript-receipts requires the CI image')
  const { isQueueRecord } = await import(join(resolve(pkg), 'src/delivery-queue.ts'))
  if (typeof isQueueRecord !== 'function') throw new Error('Package queue validator is unavailable')
  return isQueueRecord
}
export function jsonLines(path: string): any[] {
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}
/** Scenario ordinals count original inputs, not the reminders allocated between
 * them. Use the cumulative receipt journal so recovery cannot renumber inputs.
 * This selection never filters the journal used for receipt/FIFO assertions. */
export function workloadItems(journal: readonly any[]): any[] {
  return journal.filter(r => r.kind === 'accepted' && !r.compact && r.reminder_for === undefined)
    .sort((a, b) => a.seq - b.seq)
}
export function workloadItem(journal: readonly any[], ordinal: number): any {
  if (!Number.isSafeInteger(ordinal) || ordinal < 1) throw new Error('Invalid workload ordinal')
  const item = workloadItems(journal)[ordinal - 1]
  if (!item) throw new Error(`Workload item ${ordinal} has not been accepted`)
  return item
}
function queuePath(stateDir: string, key: string): string {
  if (!/^[a-z0-9_]+$/.test(key)) throw new Error('Invalid receipt persona key')
  return join(stateDir, 'queue', `${key}.jsonl`)
}
/** Preserve observations of the real durable journal before recovery replaces
 * it. This private scenario evidence is never read by CSCB or written into its
 * queue. Keep every distinct record: attempts and multipart receipts matter.
 */
export function captureReceiptJournal(stateDir: string, key: string): any[] {
  const current = jsonLines(queuePath(stateDir, key))
  const directory = join(stateDir, 'receipt-history'), path = join(directory, `${key}.jsonl`)
  const prior = existsSync(path) ? jsonLines(path) : []
  const records = new Map(prior.map(record => [JSON.stringify(record), record]))
  for (const record of current) if (!(record.kind === 'accepted' && record.compact)) records.set(JSON.stringify(record), record)
  if (records.size !== prior.length) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const temp = `${path}.${process.pid}.tmp`
    writeFileSync(temp, [...records.keys()].join('\n') + '\n', { mode: 0o600 })
    renameSync(temp, path)
  }
  return current
}
export function captureReceiptJournals(stateDir: string): void {
  const directory = join(stateDir, 'queue')
  if (!existsSync(directory)) return
  for (const name of readdirSync(directory)) if (name.endsWith('.jsonl')) captureReceiptJournal(stateDir, basename(name, '.jsonl'))
}
/** Validate the hold evidence locally: this import-safe fixture cannot load the
 * source queue (real scenarios use the packed product, units use this module).
 * These are the durable Memory/Post Hold fields, not a compact-key inference. */
function observedSlackHold(accepted: any): boolean {
  const object = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v)
  const nonempty = (v: any) => typeof v === 'string' && v.length > 0
  const hold = accepted.hold, key = accepted.key
  if (accepted.source !== 'slack' || accepted.via !== 'thread' || accepted.thread_join !== undefined
    || !Number.isFinite(accepted.received_at) || !object(key) || !nonempty(key.chat_id) || !nonempty(key.ts)
    || (key.edited_ts !== undefined && typeof key.edited_ts !== 'string')
    || !object(hold) || !Number.isFinite(hold.arrived_at) || typeof hold.thread_ts !== 'string' || !/^\d+\.\d{6}$/.test(hold.thread_ts)
    || !object(hold.stamp) || !nonempty(hold.stamp.incarnation) || !nonempty(hold.stamp.threadHybridSince)
    || Object.keys(hold.stamp).some(k => !['incarnation', 'threadHybridSince'].includes(k))) return false
  const common = ['on', 'thread_ts', 'stamp', 'arrived_at']
  if (hold.on === 'memory') return Object.keys(hold).every(k => common.includes(k))
  return hold.on === 'post' && typeof hold.root_unknown === 'boolean' && Array.isArray(hold.operations)
    && hold.operations.length > 0 && hold.operations.every(nonempty) && new Set(hold.operations).size === hold.operations.length
    && Object.keys(hold).every(k => [...common, 'operations', 'root_unknown'].includes(k))
}
/** A current full item always owns its state. Restore historical records only
 * for an item the current journal proves was compacted, with observed durable
 * completion of every part or an observed terminal hold withdrawal. A compact
 * key alone is insufficient, and allocation never invents an item or outcome.
 */
export function receiptJournal(stateDir: string, key: string): any[] {
  const current = captureReceiptJournal(stateDir, key)
  const path = join(stateDir, 'receipt-history', `${key}.jsonl`)
  const history = existsSync(path) ? jsonLines(path) : []
  const full = new Set(current.filter(r => r.kind === 'accepted' && !r.compact).map(r => r.seq))
  const compact = current.filter(r => r.kind === 'accepted' && r.compact === 'key')
  const allocation = Math.max(0, ...current.filter(r => r.kind === 'accepted' && r.compact === 'allocation').map(r => r.seq))
  const highest = Math.max(allocation, 0, ...current.filter(r => r.kind === 'accepted').map(r => r.seq))
  if (!Number.isSafeInteger(highest) || highest < 0) throw new Error('Invalid queue allocation evidence')
  const restored: any[] = []
  for (let seq = 1; seq <= highest; seq++) {
    if (full.has(seq)) continue
    const marker = compact.find(r => r.seq === seq)
    if (!marker && seq > allocation) throw new Error(`Item ${seq} has no compaction evidence`)
    const records = history.filter(r => r.seq === seq)
    const accepts = records.filter(r => r.kind === 'accepted' && !r.compact)
    const accepted = accepts[0], fixed = records.find(r => r.kind === 'fixed')
    const identity = (r: any) => JSON.stringify({ ...r, attempt_high_watermark: undefined })
    if (!accepted || accepts.some(r => identity(r) !== identity(accepted))) throw new Error(`Compacted item ${seq} has no unambiguous observed acceptance`)
    const slackIdentity = (r: any) => JSON.stringify([r?.chat_id, r?.ts, r?.edited_ts ?? null])
    const withdrawals = records.filter(r => r.kind === 'hold-withdrawn'), withdrawn = withdrawals[0]
    if (withdrawn) {
      if (!observedSlackHold(accepted) || accepted.released_at !== undefined
        || accepts.some(r => r.attempt_high_watermark !== undefined && r.attempt_high_watermark !== 0)
        || withdrawals.some(r => r.v !== 1 || !Number.isFinite(r.at) || Object.keys(r).some(k => !['v', 'kind', 'seq', 'at'].includes(k))
          || JSON.stringify(r) !== JSON.stringify(withdrawn))
        || records.some(r => ['released', 'fixed', 'sent', 'submitted', 'submission-blocked', 'refused', 'delivered', 'withdrawn', 'abandoned', 'reply-reminder'].includes(r.kind))) {
        throw new Error(`Compacted item ${seq} has conflicting withdrawal evidence`)
      }
      if (marker && (slackIdentity(marker.key) !== slackIdentity(accepted.key)
        || marker.received_at !== accepted.received_at || marker.delivered_at !== withdrawn.at)) throw new Error(`Compacted key ${seq} disagrees with observed hold withdrawal`)
      // Retain only observed records. In particular, a hold's terminal marker
      // is not a delivered receipt and does not license fixed text or an attempt.
      restored.push(accepted, ...records.filter(r => r.kind !== 'accepted'))
      continue
    }
    if (!fixed?.parts?.length || records.filter(r => r.kind === 'fixed').some(r => JSON.stringify(r) !== JSON.stringify(fixed))) throw new Error(`Compacted item ${seq} has no unambiguous observed fixed parts`)
    const delivered = fixed.parts.map((_: string, i: number) => records.find(r => r.kind === 'delivered' && r.part === i + 1))
    if (delivered.some((r: any) => !r || !Number.isFinite(r.at))) throw new Error(`Compacted item ${seq} has no observed durable completion`)
    if (marker && (accepted.source !== 'slack' || slackIdentity(marker.key) !== slackIdentity(accepted.key)
      || marker.received_at !== accepted.received_at || marker.delivered_at !== Math.max(...records.filter(r => r.kind === 'delivered').map(r => r.at)))) throw new Error(`Compacted key ${seq} disagrees with observed durable completion`)
    // Accept metadata may gain an attempt watermark across recovery. Include
    // one canonical acceptance without duplicating the logical item.
    restored.push(accepted, ...records.filter(r => r.kind !== 'accepted'))
  }
  // Keep first-observed physical record order across validated compaction.
  // Only the records selected above may survive: live items still own state.
  const selected = new Map<string, any[]>()
  for (const r of [...current, ...restored]) {
    const id = JSON.stringify(r)
    selected.set(id, [...(selected.get(id) ?? []), r])
  }
  const ordered: any[] = []
  for (const r of [...history, ...current, ...restored]) {
    const id = JSON.stringify(r), selectedRecord = selected.get(id)?.shift()
    if (selectedRecord) ordered.push(selectedRecord)
  }
  return ordered
}
export function transcriptFiles(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) return []
    const path = join(root, entry.name)
    if (entry.isDirectory()) return transcriptFiles(path)
    return entry.isFile() && entry.name.endsWith('.jsonl') ? [path] : []
  })
}
export function readTranscripts(paths: readonly string[], adapters: ReceiptAdapters, allowIncompleteTail = false): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []
  for (const path of [...new Set(paths)]) {
    if (!statSync(path).isFile()) throw new Error('Transcript is not a regular file')
    let offset = 0
    const contents = readFileSync(path, 'utf8'), lines = contents.split('\n')
    for (const [index, line] of lines.entries()) {
      if (line) {
        let value: any
        try { value = JSON.parse(line) } catch (error) {
          if (allowIncompleteTail && index === lines.length - 1 && !contents.endsWith('\n')) break
          throw error
        }
        // Subagent transcripts contribute usage, but cannot take in a
        // parent persona's item even if a subagent quotes its whole tag.
        const parsed = path.includes('/subagents/') ? { kind: 'other' } : adapters.parseDeliveryTranscriptRecord('claude', value)
        const at = typeof value.timestamp === 'number' ? value.timestamp : Date.parse(value.timestamp ?? '')
        entries.push({ path, offset, at, value, ...parsed })
      }
      offset += Buffer.byteLength(line) + 1
    }
  }
  return entries.sort((a, b) => (Number.isFinite(a.at) ? a.at : 0) - (Number.isFinite(b.at) ? b.at : 0) || a.path.localeCompare(b.path) || a.offset - b.offset)
}
/** Sum unique assistant messages' usage; repeated streaming records update,
 * rather than multiply, the same message ID's final usage. */
export function transcriptTokens(entries: readonly TranscriptEntry[]): TokenTotals {
  const messages = new Map<string, TokenTotals>()
  for (const e of entries) {
    const usage = e.value?.message?.usage
    if (!usage) continue
    const id = e.value.message.id ?? e.uuid ?? `${e.path}:${e.offset}`
    messages.set(id, {
      input: usage.input_tokens ?? 0, output: usage.output_tokens ?? 0,
      cache_read: usage.cache_read_input_tokens ?? 0, cache_creation: usage.cache_creation_input_tokens ?? 0,
    })
  }
  return [...messages.values()].reduce((sum, u) => ({ input: sum.input + u.input, output: sum.output + u.output,
    cache_read: sum.cache_read + u.cache_read, cache_creation: sum.cache_creation + u.cache_creation }),
  { input: 0, output: 0, cache_read: 0, cache_creation: 0 })
}
/** Decode only bash printf %q's word language; no eval, expansions or commands. */
export function shimWords(input: string): string[] {
  const result: string[] = []
  let i = 0
  while (i < input.length) {
    while (input[i] === ' ') i++
    if (i === input.length) break
    let word = ''
    if (input.startsWith("$'", i)) {
      i += 2
      const chunks: Buffer[] = []
      let literal = ''
      const flush = () => { if (literal) { chunks.push(Buffer.from(literal, 'utf8')); literal = '' } }
      while (i < input.length && input[i] !== "'") {
        if (input[i] !== '\\') { literal += input[i++]; continue }
        flush()
        const escape = input[++i]!
        i++
        const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"' }
        if (escape in simple) chunks.push(Buffer.from(simple[escape]!))
        else if (/[0-7]/.test(escape)) { const tail = input.slice(i).match(/^[0-7]{0,2}/)![0]; chunks.push(Buffer.from([parseInt(escape + tail, 8)])); i += tail.length }
        else if (escape === 'x' || escape === 'u' || escape === 'U') {
          const max = escape === 'x' ? 2 : escape === 'u' ? 4 : 8
          const hex = input.slice(i).match(new RegExp(`^[0-9a-fA-F]{1,${max}}`))?.[0]
          if (!hex) throw new Error('Invalid quoted shim escape')
          chunks.push(escape === 'x' ? Buffer.from([parseInt(hex, 16)]) : Buffer.from(String.fromCodePoint(parseInt(hex, 16)))); i += hex.length
        } else throw new Error('Unsupported quoted shim escape')
      }
      flush()
      word = Buffer.concat(chunks).toString('utf8')
      if (input[i++] !== "'") throw new Error('Unclosed shim quote')
    } else if (input.startsWith("''", i)) i += 2
    else {
      while (i < input.length && input[i] !== ' ') {
        if (input[i] === '\\') { i++; if (i === input.length) throw new Error('Trailing shim escape'); word += input[i++] }
        else { if (/[`$'";]/.test(input[i]!)) throw new Error('Unquoted shell syntax in shim log'); word += input[i++] }
      }
    }
    result.push(word)
    if (i < input.length && input[i] !== ' ') throw new Error('Malformed shim word boundary')
  }
  return result
}
export interface ShimSend { at: number; text: string; words: string[]; instanceId?: string }
/** The unterminated tail of a captured append may still be being written. */
export function completeShimLog(log: string): string {
  return log.slice(0, log.lastIndexOf('\n') + 1)
}
export function readShimLog(path: string): string {
  return completeShimLog(readFileSync(path, 'utf8'))
}
function argument(words: readonly string[], flag: string): string | undefined {
  const index = words.indexOf(flag)
  return index >= 0 ? words[index + 1] : words.find(w => w.startsWith(flag + '='))?.slice(flag.length + 1)
}
/** The command in the shim's unchanged argv, after AD's four global options.
 * Matches argv.ts GLOBAL_FLAGS and agent-director-shim.sh's prefix reader;
 * never treats a global option's value as a verb or a verb argument. */
export function shimCommand(words: readonly string[]): { verb: string | undefined; args: string[] } {
  let at = 0
  while (['--store-path', '--home', '--tmux-command', '--create-if-missing'].some(flag => words[at] === flag || words[at]?.startsWith(flag + '='))) {
    at += words[at]!.includes('=') ? 1 : 2
  }
  return { verb: words[at], args: words.slice(at + 1) }
}
export function shimSendExits(sendExits: string) {
  const exits = new Map<string, number>()
  for (const line of completeShimLog(sendExits).split('\n').filter(Boolean)) {
    const match = /^send-v1\t(\d+\.\d{6}\t\d+\t\d+)\t(0|[1-9]\d{0,2})$/.exec(line)
    if (!match || Number(match[2]) > 255 || exits.has(match[1])) throw new Error('Invalid shim send exit')
    exits.set(match[1], Number(match[2]))
  }
  return exits
}
/** Other gates audit attempts (including deliberate fault injection).
 * Test 78 supplies the exit log even when empty. A call without its own
 * completed, successful exit can never serve as delivery evidence. */
export function shimSends(log: string, sendExits?: string, requireComplete = false): ShimSend[] {
  let exits = new Map<string, number>()
  if (sendExits !== undefined) exits = shimSendExits(sendExits)
  return completeShimLog(log).split('\n').filter(Boolean).flatMap(line => {
    const fields = line.split('\t')
    if (fields[0] !== 'call') return []
    if (fields.length !== 6) throw new Error('Malformed shim record')
    const words = shimWords(fields[5]!)
    const command = shimCommand(words), text = argument(command.args, '--text')
    if (command.verb !== 'send-keys') return []
    if (sendExits !== undefined) {
      const status = exits.get(fields.slice(1, 4).join('\t'))
      if (requireComplete && status === undefined) throw new Error('Missing shim send exit')
      if (status !== 0) return []
    }
    if (text === undefined) return []
    return [{ at: Number(fields[1]) * 1000, text, words, instanceId: argument(command.args, '--instance-id') }]
  })
}
// Selection evidence travels with a take-in when receiptTakes splits a batch.
// This entry metadata is created by selection, never copied from native JSON
// (entry.value) or a delivered row. Keep module initialization side-effect free.
const coveredOwnership = 'coveredReceiptOwnership'
type OwnedTranscriptEntry = TranscriptEntry & { [coveredOwnership]?: {
  key: string; observations: { session: string; at: number }[]
} }
/** Session ownership comes from this persona's durable attempts and engine
 * observations, never from a delivered record pointing at an arbitrary file.
 * Session IDs survive resume, and each new launch adds its own identity. */
export function personaTranscripts(key: string, journal: readonly any[], log: readonly string[], entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  const sessions = new Set<string>(), directories = new Set<string>()
  const observations: { session: string; at: number }[] = []
  // Covered attempts have no transcript_path. Their independently recorded
  // conversation ID binds the native file and its embedded session identity;
  // a delivered record alone never establishes transcript ownership.
  const coveredSessions = new Set(journal.filter(r => r.kind === 'submitted' && r.instance_id === `cscb_${key}`
    && typeof r.session_id === 'string' && r.session_id).map(r => r.session_id))
  for (const record of journal) if (record.kind === 'sent' && !record.unknown_outcome) {
    if (record.session_id) sessions.add(record.session_id)
    if (typeof record.transcript_path === 'string' && record.transcript_path && basename(record.transcript_path, '.jsonl') === record.session_id) directories.add(dirname(resolve(record.transcript_path)))
  }
  for (const line of log) {
    const referenceMarker = '[slack] delivery-transcript-reference: '
    const referenceIndex = line.indexOf(referenceMarker)
    if (referenceIndex >= 0) {
      const reference = JSON.parse(line.slice(referenceIndex + referenceMarker.length))
      if (reference.key === key && reference.instance_id === `cscb_${key}` && sessions.has(reference.session_id) &&
        typeof reference.jsonl_path === 'string' && basename(reference.jsonl_path, '.jsonl') === reference.session_id) {
        directories.add(dirname(resolve(reference.jsonl_path)))
      }
    }
    const marker = '[slack] delivery-launch-observed: '
    const index = line.indexOf(marker)
    if (index < 0) continue
    const observation = JSON.parse(line.slice(index + marker.length))
    if (observation.key === key && typeof observation.session_id === 'string' && observation.session_id) {
      sessions.add(observation.session_id)
      if (Number.isFinite(observation.at) && observation.at >= 0) observations.push({ session: observation.session_id, at: observation.at })
    }
  }
  return entries.flatMap(entry => {
    if (entry.path.includes('/subagents/')) return []
    const session = basename(entry.path, '.jsonl')
    // A launch observation owns a replacement even with no later submission.
    // It must precede the native row; a later observation cannot repair it.
    const covered = coveredSessions.has(session) || (coveredSessions.size > 0 && observations.some(o => o.session === session && o.at <= entry.at))
    if (covered && entry.value?.sessionId === session && (entry.value?.session_id === undefined || entry.value.session_id === session)) {
      return [{ ...entry, [coveredOwnership]: { key, observations } }]
    }
    return sessions.has(session) && directories.has(dirname(resolve(entry.path)))
      && (entry.value?.sessionId === undefined || entry.value.sessionId === session)
      ? [entry] : []
  })
}
const jsonString = '"(?:[^"\\\\]|\\\\.)*"'
const diagnostic = new RegExp(`^\\[([^\\]]+)\\] \\[slack\\] (message-received|message-delivered): persona=(.*?) source=(slack|interject|cron) (chat_id|sender)=(${jsonString}) ts=(${jsonString}) sender_id=(${jsonString})(?: |$)`)
function diagnosticTime(log: readonly string[], kind: string, key: string, item: any): number {
  const matches = log.flatMap(line => {
    const match = line.match(diagnostic)
    if (!match || match[2] !== kind || !(match[3]!.endsWith(`(key=${key})`) || match[3] === `key=${key}`)
      || match[4] !== item.source || match[5] !== (item.source === 'slack' ? 'chat_id' : 'sender')
      || JSON.parse(match[6]!) !== (item.source === 'slack' ? item.channel ?? '' : item.sender ?? '')
      || JSON.parse(match[7]!) !== item.ts || JSON.parse(match[8]!) !== (item.user ?? item.bot_id ?? item.sender ?? 'unknown')) return []
    return [Date.parse(match[1]!)]
  })
  if (!matches.length || matches.some(at => !Number.isFinite(at) || at < 0)) throw new Error(`Item ${item.seq} has no valid ${kind} timestamp`)
  return Math.min(...matches)
}
export interface AuditOptions { stateDir: string; key: string; shimLog: string; transcripts: string[]; expectedCount?: number; noRetype?: boolean; exactOneTakeIn?: boolean }
/** Explicit mode overrides the scenario default; existing callers stay permissive. */
export function receiptAuditMode(mode = process.env.CSCB_RECEIPT_AUDIT_MODE ?? ''): Pick<AuditOptions, 'noRetype' | 'exactOneTakeIn'> {
  if (!mode) return {}
  if (mode === 'no-retype') return { noRetype: true }
  if (mode === 'exact-one-take-in') return { exactOneTakeIn: true }
  throw new Error('Invalid receipt audit mode')
}
/** A completion orders by its own successful Pair, never a refused attempt or
 * a timestamp. Unfinished work retains its latest live Pair for the watchdog. */
function receiptParts(journal: readonly any[], accepted: readonly any[]) {
  const parts = accepted.flatMap(item => {
    const fixed = journal.find(r => r.kind === 'fixed' && r.seq === item.seq)
    return (fixed?.parts ?? []).map((text: string, index: number) => {
      const part = index + 1
      const delivered = journal.find(r => r.kind === 'delivered' && r.seq === item.seq && r.part === part)
      const covered = coveredPart(journal, item.seq, part, delivered)
      const intent = journal.filter(r => r.kind === 'submitted' && r.seq === item.seq && r.part === part
        && (!delivered || r.delivery_request_id === delivered.receipt?.uuid)
        && !journal.some(other => other.kind === 'refused' && other.seq === r.seq && other.attempt === r.attempt)).at(-1)
      return { item, text, part, delivered, covered, intent, position: intent ? journal.indexOf(intent) : Infinity }
    })
  })
  const covered = parts.filter(p => p.covered).sort((a, b) => a.position - b.position)
  let next = 0
  return parts.map(p => p.covered ? covered[next++]! : p)
}
// AD 8e95f63a: internal/store/busy_send_capabilities.go:119-126,190-194;
// internal/hook/busy_send_claude.go:35-54. b.cny's static 2.1.280 evidence
// (artifacts/claude-binary-fragments.md) establishes its kind-only origin;
// artifacts/real-wake-rows.md supplies the real test-32 row recipe.
// No trimming, guessed envelopes or decoding ambiguous escapes.
// This is test evidence, never agent state.
export const claudeWakePrefix = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "FileChanged": '
export const claudeWakeSuffix = '\n</system-reminder>'
// AD v0.21.1 ClaudeRewakeMode (internal/store/busy_send_capabilities.go:259-291)
// wraps a SessionStart:startup or SessionStart:resume re-wake as the FileChanged
// wake above, naming that hook (b.ar9 measured both on 2.1.332), and
// claudeStartupRewakeSource (internal/hook/busy_send_claude.go:92-104) never
// re-wakes a subagent. Real resume rows hold only this prefix, the hook's raw
// stderr batch and the suffix, under the same origin and version rule: test-32
// on 2.1.280 (job j20261216231251-12a96b, claude-debug-8383.log:211, offset
// 89779) and 2.1.296 (j20261216231252-18dcae, claude-debug-8348.log:239, offset
// 101966); test-101 on 2.1.350 (j20261216231254-ade870,
// claude-debug-232180.log:245, offset 392396). The debug logs' "error:" and
// "status code 2\nstderr:" text is not in the row (t3.dtm.wm.bi.xf ## Progress).
// No real startup row exists yet: it takes the same rules, and a wrong guess
// fails closed.
export const claudeResumePrefix = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "SessionStart:resume": '
export const claudeStartupPrefix = '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "SessionStart:startup": '
const claudeWakeEnvelopes = [
  ['FileChanged', claudeWakePrefix],
  ['SessionStart:startup', claudeStartupPrefix],
  ['SessionStart:resume', claudeResumePrefix],
] as const
function claudeWakeEnvelope(text: unknown) {
  return typeof text === 'string' && text.endsWith(claudeWakeSuffix)
    ? claudeWakeEnvelopes.find(([, prefix]) => text.startsWith(prefix)) : undefined
}
/** Safe structural metadata only, never receipt identity, content or AD state. */
export function claudeWakeEvent(text: unknown): 'FileChanged' | 'SessionStart:startup' | 'SessionStart:resume' | undefined {
  return claudeWakeEnvelope(text)?.[0]
}
function coveredBatchTexts(body: string): string[] {
  if (['</system-reminder>', '&lt;/system-reminder>', '</task-notification>', '<\\/task-notification>'].some(tag => body.includes(tag))) return []
  const first = body.match(/^\[agent-director: message 1 of ([1-9]\d*)\]\n/)
  if (!first) return []
  const count = Number(first[1])
  // Every separator consumes bytes, bounding malicious counts by the body.
  if (!Number.isSafeInteger(count) || count > body.length) return []
  const texts: string[] = []
  let rest = body.slice(first[0].length)
  for (let n = 2; n <= count; n++) {
    const separator = `\n\n[agent-director: message ${n} of ${count}]\n`
    const at = rest.indexOf(separator)
    if (at < 0 || rest.indexOf(separator, at + 1) >= 0) return []
    texts.push(rest.slice(0, at)); rest = rest.slice(at + separator.length)
  }
  texts.push(rest)
  // An unexpected separator is an ambiguous batch, never a substring match.
  return texts.some(t => !t || /(?:^|\n\n)\[agent-director: message \d+ of \d+\]\n/.test(t)) ? [] : texts
}
function coveredTexts(entry: TranscriptEntry): string[] {
  const v = entry.value
  if (v?.isSidechain === true) return []
  if (v?.type === 'attachment') {
    const a = v.attachment
    if (entry.path.includes('/subagents/') || a?.type !== 'hook_additional_context'
      || a.hookEvent !== 'PostToolBatch' || a.hookName !== 'PostToolBatch'
      || !Array.isArray(a.content) || a.content.length !== 1 || typeof a.content[0] !== 'string') return []
    return coveredBatchTexts(a.content[0])
  }
  if (v?.type !== 'user' || v.isMeta || v.message?.role !== 'user' || typeof v.message.content !== 'string') return []
  const origin = v.origin
  if (origin?.kind !== 'task-notification') return []
  if (v.version === CLAUDE_COVERED_FORM_B_VERSION) {
    if (typeof origin !== 'object' || origin === null || Object.getPrototypeOf(origin) !== Object.prototype ||
      Reflect.ownKeys(origin).length !== 1 || !Object.hasOwn(origin, 'kind')) return []
  } else if (origin.producer !== 'session-task') return []
  const text = v.message.content
  const envelope = claudeWakeEnvelope(text)
  if (!envelope || (envelope[0] !== 'FileChanged' && entry.path.includes('/subagents/'))) return []
  return coveredBatchTexts(text.slice(envelope[1].length, -claudeWakeSuffix.length))
}
export function receiptTakes(entries: readonly TranscriptEntry[]): TranscriptEntry[] {
  return entries.flatMap(e => {
    const covered = coveredTexts(e)
    if (covered.length) return covered.map(text => ({ ...e, kind: 'covered-take-in', text }))
    return e.kind === 'take-in' && e.text !== undefined ? [e] : []
  })
}
/** Structural slot count from the same strict recognizer as the oracle. */
export function coveredBatchSlotCount(entry: TranscriptEntry): number { return coveredTexts(entry).length }

export interface CoveredCallResult {
  version: number; at: number; call_offset: number; pid: string; ppid: string; started_ms: number
  exit_code: number; final: boolean | null; result_class: string; reason: string
}
const resultClasses = ['held', 'queued', 'delivered_confirmed', 'sent_unconfirmed', 'not_started', 'unavailable']
const resultReasons = ['exact_receipt', 'exact_intake', 'wait_turn_raced', 'handed_over_not_proven', 'confirmation_off', 'launch_ended',
  'transport_uncertain', 'admission_unknown', 'awaiting_proof', 'delivered', 'confirmed', 'unavailable',
  'turn_running', 'dialog', 'compaction', 'earlier_message', 'handover_in_progress', 'agent_starting', 'route_unavailable',
  'readiness_unknown', 'input_unresolved', 'record_deleted', 'conversation_replaced', 'delivery_switched']
/** Never project arbitrary result fields, strings or partial sidecar records. */
export function coveredCallResults(log: string): CoveredCallResult[] {
  return completeShimLog(log).split('\n').filter(Boolean).flatMap(line => {
    let r: any
    try { r = JSON.parse(line) } catch { return [] }
    if (r?.version !== 1 || !Number.isFinite(r.at) || !Number.isFinite(r.started_ms) || r.at < r.started_ms
      || !Number.isSafeInteger(r.call_offset) || r.call_offset <= 0 || !/^[1-9][0-9]*$/.test(r.pid)
      || !/^[1-9][0-9]*$/.test(r.ppid) || !Number.isSafeInteger(r.exit_code) || r.exit_code < 0 || r.exit_code > 255
      || (r.final !== null && typeof r.final !== 'boolean') || !resultClasses.includes(r.result_class) || !resultReasons.includes(r.reason)) return []
    return [{ version: 1, at: r.at, call_offset: r.call_offset, pid: r.pid, ppid: r.ppid, started_ms: r.started_ms,
      exit_code: r.exit_code, final: r.final, result_class: r.result_class, reason: r.reason }]
  })
}
export function coveredPart(journal: readonly any[], seq: number, part: number, delivered: any): boolean {
  return delivered?.ad !== undefined || delivered?.receipt?.path === 'agent-director:get-delivery'
    || journal.some(r => r.kind === 'submitted' && r.seq === seq && r.part === part
      && !journal.some(other => other.kind === 'refused' && other.seq === seq && other.attempt === r.attempt))
}
function textMatches(e: TranscriptEntry, text: string, covered: boolean, adapters: ReceiptAdapters): boolean {
  return covered ? e.kind === 'covered-take-in' && e.text === text
    : e.kind === 'take-in' && adapters.receiptTextMatches(e.text!, text)
}
export function durableCoveredReceipt(journal: readonly any[], key: string, delivered: any, take: TranscriptEntry): boolean {
  if (delivered?.receipt?.path !== 'agent-director:get-delivery' || typeof delivered.receipt.uuid !== 'string' || !delivered.receipt.uuid
    || typeof delivered.ad?.session_id !== 'string' || !delivered.ad.session_id
    || delivered.ad?.session_id !== take.value?.sessionId || basename(take.path, '.jsonl') !== delivered.ad.session_id) return false
  return coveredReceiptBindingFailure(journal, key, delivered, take) === undefined
}
/** The latest own take-in, only if its exact legacy or confirmed-AD
 * receipt proves a completed delivery. Shared by timeout attribution so it
 * cannot guess a covered wrapper or confuse tool results with a user turn. */
export function lastDeliveredUserTurn(key: string, journal: readonly any[], own: readonly TranscriptEntry[], adapters: ReceiptAdapters): TranscriptEntry | undefined {
  const turn = receiptTakes(own).at(-1)
  if (!turn || (turn.kind !== 'covered-take-in' && turn.value?.type !== 'user') || !Number.isFinite(turn.at)) return undefined
  return journal.some(delivered => {
    if (delivered.kind !== 'delivered') return false
    const covered = coveredPart(journal, delivered.seq, delivered.part, delivered)
    const text = journal.find(r => r.kind === 'fixed' && r.seq === delivered.seq)?.parts?.[delivered.part - 1]
    if (typeof text !== 'string' || !textMatches(turn, text, covered, adapters)) return false
    return covered ? durableCoveredReceipt(journal, key, delivered, turn) : delivered.receipt?.path === turn.path
      && (delivered.receipt.uuid ? delivered.receipt.uuid === turn.uuid : delivered.receipt.offset === turn.offset)
  }) ? turn : undefined
}
/** Only distinct original-workload parts with a durable, exact, own-session
 * take-in advance the functional watchdog. Retries, reminders and duplicates
 * cannot keep a stuck batch alive. Success still requires auditReceipts. */
export function receiptProgress(options: AuditOptions, entries: readonly TranscriptEntry[], adapters: ReceiptAdapters): number {
  const journal = receiptJournal(options.stateDir, options.key)
  const log = readFileSync(join(options.stateDir, 'server.log'), 'utf8').split('\n')
  const takes = receiptTakes(personaTranscripts(options.key, journal, log, entries))
  const used = new Set<number>()
  let completed = 0
  const boundIntent = (intent: any, delivered: any, take: TranscriptEntry) => !!delivered && durableCoveredReceipt(
    journal.filter(r => r.kind !== 'submitted' || r.seq !== delivered.seq || r.part !== delivered.part || r === intent),
    options.key, delivered, take)
  for (const { item, text, delivered, covered, intent } of receiptParts(journal, workloadItems(journal))) {
    const match = takes.findIndex((e, i) => !used.has(i) && e.at >= item.received_at && textMatches(e, text, covered, adapters)
      && (covered ? intent && boundIntent(intent, delivered, e) : e.path === delivered?.receipt?.path &&
        (delivered?.receipt?.uuid ? e.uuid === delivered.receipt.uuid : e.offset === delivered?.receipt?.offset)))
    if (match >= 0 && (!covered || [...used].every(i => i < match))) { used.add(match); completed++ }
  }
  return completed
}

/** Keep pair, chronology and replacement ownership in one predicate for the
 * audit, watchdog, last-turn attribution and failure diagnostic. */
function coveredReceiptBindingFailure(journal: readonly any[], key: string, delivered: any, take: TranscriptEntry): string | undefined {
  if (!delivered) return 'missing-completion'
  if (delivered.receipt?.path !== 'agent-director:get-delivery') return 'receipt-path'
  if (typeof delivered.receipt.uuid !== 'string' || !delivered.receipt.uuid) return 'receipt-request'
  if (!delivered.ad?.session_id || delivered.ad.session_id !== take.value?.sessionId
    || basename(take.path, '.jsonl') !== delivered.ad.session_id) return 'completion-session'
  const intents = journal.filter(r => r.kind === 'submitted' && r.seq === delivered.seq && r.part === delivered.part
    && r.instance_id === `cscb_${key}` && r.delivery_request_id === delivered.receipt.uuid)
  if (!intents.length) return 'intent-pair'
  const live = intents.filter(r => !journal.some(other => other.kind === 'refused' && other.seq === r.seq && other.attempt === r.attempt))
  if (!live.length) return 'refused-intent'
  const earlier = live.filter(r => Number.isFinite(r.at) && take.at >= r.at)
  if (!earlier.length) return 'intent-chronology'
  const ownership = (take as OwnedTranscriptEntry)[coveredOwnership]
  if (!earlier.some(r => r.session_id === delivered.ad.session_id || (ownership?.key === key
    // Independently corroborate the sampled old session too: an arbitrary
    // foreign submission cannot borrow a later own intent's native receipt.
    && ownership.observations.some(o => o.session === r.session_id && o.at <= take.at)
    && (ownership.observations.some(o => o.session === delivered.ad.session_id && o.at <= take.at)
      || journal.some(other => other.kind === 'submitted' && other.instance_id === `cscb_${key}`
        && other.session_id === delivered.ad.session_id && Number.isFinite(other.at)
        && !journal.some(refused => refused.kind === 'refused' && refused.seq === other.seq && refused.attempt === other.attempt)))))) return 'session-ownership'
  return undefined
}

type CoveredReceiptAuditError = Error & { seq: number; part: number; clause: string }
function coveredAuditError(message: string, seq: number, part: number, clause: string): CoveredReceiptAuditError {
  const error = new Error(message) as CoveredReceiptAuditError
  error.name = 'CoveredReceiptAuditError'
  error.seq = seq; error.part = part; error.clause = clause
  return error
}

/** A bounded identity-only projection. Never emit arbitrary paths, bodies,
 * malformed IDs, error strings or credential-shaped values from damaged data. */
function coveredFailureBinding(error: CoveredReceiptAuditError, key: string, journal: readonly any[], entries: readonly TranscriptEntry[], own: readonly TranscriptEntry[]) {
  // This standalone fixture has an audited zero-dependency import boundary.
  // Match credentials.ts TOKEN_LIKE (case-insensitively, hence stricter),
  // without importing its filesystem/production helpers into that boundary.
  const tokenLike = /(?<![A-Za-z0-9])(?:xox[a-z]|xapp)-[A-Za-z0-9]/i
  const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
  // persona-identity.ts: PERSONA_KEY_RE allows 1..49 lower-case key bytes.
  // covered-delivery.ts: queueItemId is an allocated UUID or legacy SHA-256;
  // only request IDs have slashes, in these fixed structural positions.
  const formats = { session: new RegExp(`^${uuid}$`), basename: new RegExp(`^${uuid}\\.jsonl$`),
    instance: /^cscb_[a-z0-9_]{1,49}$/,
    request: new RegExp(`^cscb/[a-z0-9_]{1,49}/(?:${uuid}|[0-9a-f]{64})/[1-9][0-9]*(?:/retry-[1-9][0-9]*)?$`) }
  const delivered = journal.find(r => r.kind === 'delivered' && r.seq === error.seq && r.part === error.part)
  const text = journal.find(r => r.kind === 'fixed' && r.seq === error.seq)?.parts?.[error.part - 1]
  const candidates = receiptTakes(entries).filter(e => e.text === text || e.value?.sessionId === delivered?.ad?.session_id).slice(0, 8)
  const id = (value: unknown, kind: keyof typeof formats) => {
    if (typeof value === 'string' && !tokenLike.test(value) && value.length <= 256 && formats[kind].test(value)) return value
    // Preserve equality/mismatch evidence without retaining rejected bytes,
    // including two matching rejected sessions or a mismatched request ID.
    return { rejected: true, length: typeof value === 'string' ? value.length : null,
      equals_completion_session: typeof value === 'string' && value === (kind === 'basename' ? `${delivered?.ad?.session_id}.jsonl` : delivered?.ad?.session_id),
      equals_take_session: typeof value === 'string' && candidates.some(e => value === (kind === 'basename' ? `${e.value?.sessionId}.jsonl` : e.value?.sessionId)),
      equals_completion_request: typeof value === 'string' && value === delivered?.receipt?.uuid }
  }
  const selected = receiptTakes(own).find(e => e.text === text)
  let clause = selected && error.clause === 'durable-binding'
    ? coveredReceiptBindingFailure(journal, key, delivered, selected) ?? error.clause : error.clause
  if (clause === 'exact-text-or-ownership') clause = receiptTakes(entries).some(e => e.text === text)
    ? 'session-ownership' : 'exact-text'
  const ordinal = (value: number) => Number.isSafeInteger(value) && value > 0 ? value : null
  return { seq: ordinal(error.seq), part: ordinal(error.part), clause,
    intents: journal.filter(r => r.kind === 'submitted' && r.seq === error.seq && r.part === error.part).slice(-8)
      .map(r => ({ session_id: id(r.session_id, 'session'), instance_id: id(r.instance_id, 'instance'), delivery_request_id: id(r.delivery_request_id, 'request') })),
    completion: delivered ? { session_id: id(delivered.ad?.session_id, 'session'),
      path: delivered.receipt?.path === 'agent-director:get-delivery' ? 'agent-director:get-delivery' : 'other', uuid: id(delivered.receipt?.uuid, 'request') } : null,
    candidates: candidates.map(e => ({ basename: id(basename(e.path), 'basename'), sessionId: id(e.value?.sessionId, 'session'),
      offset: Number.isSafeInteger(e.offset) && e.offset >= 0 ? e.offset : null, batch_slots: coveredBatchSlotCount(e),
      at: Number.isFinite(e.at) && e.at >= 0 ? e.at : null })) }
}
/** The indices of a part's shim text sends AD refused, so nothing was typed
 * (b.88t). A send counts only when it lies inside one refused attempt's
 * window: that attempt's durable `sent` text record (written before the keys)
 * at or before the send, and its `refused` record at or after it. The journal
 * stamps both with whole Date.now milliseconds, the shim with microseconds, so
 * the send is compared at microsecond precision against the intent and at
 * millisecond precision against the refusal. An attempt with more than one
 * `sent` or `refused` record is ambiguous and excuses nothing; each refused
 * attempt excuses at most one send; any other send stays typed. `typed` holds
 * only shim sends of this part's exact text. The Codex recovery gate uses it too. */
export function refusedTextSends(journal: readonly any[], seq: number, part: number, typed: readonly { at: number }[]): Set<number> {
  const used = new Set<number>()
  const attempts = journal.filter(r => r.kind === 'refused' && r.seq === seq).map(r => r.attempt)
  for (const attempt of new Set(attempts)) {
    const intents = journal.filter(r => r.kind === 'sent' && r.seq === seq && r.attempt === attempt)
    const refusals = journal.filter(r => r.kind === 'refused' && r.seq === seq && r.attempt === attempt)
    if (intents.length !== 1 || refusals.length !== 1) continue
    const sent = intents[0]!, refused = refusals[0]!
    if (sent.part !== part || sent.send_kind !== 'text' || !Number.isFinite(sent.at) || !Number.isFinite(refused.at)) continue
    const send = typed.findIndex((s, i) => {
      const micros = Math.round(s.at * 1000)
      return !used.has(i) && micros >= sent.at * 1000 && Math.floor(micros / 1000) <= refused.at
    })
    if (send >= 0) used.add(send)
  }
  return used
}
export function auditReceipts(options: AuditOptions, entries: readonly TranscriptEntry[], adapters: ReceiptAdapters) {
  const journal = receiptJournal(options.stateDir, options.key)
  const accepted = journal.filter(r => r.kind === 'accepted' && !r.compact).sort((a, b) => a.seq - b.seq)
  // Scenario counts describe original Slack/cron/interject inputs; reminders still need full receipt/FIFO proof.
  const inputs = workloadItems(journal), reminders = accepted.filter(r => r.reminder_for !== undefined)
  if (!inputs.length || (options.expectedCount !== undefined && inputs.length !== options.expectedCount)) throw new Error('Accepted item count differs')
  const reminded = new Set<number>()
  for (const item of reminders) {
    const original = inputs.find(r => r.seq === item.reminder_for), fixed = journal.find(r => r.kind === 'fixed' && r.seq === original?.seq)
    if (item.source !== 'interject' || item.sender !== 'reply-reminder' || original?.source !== 'slack' || original.seq >= item.seq
      || reminded.has(original.seq) || !fixed?.parts?.length
      || !fixed.parts.every((_: unknown, i: number) => journal.some(r => r.kind === 'delivered' && r.seq === original.seq && r.part === i + 1 && r.at <= item.received_at))) throw new Error('Invalid reply reminder provenance')
    reminded.add(original.seq)
  }
  const log = readFileSync(join(options.stateDir, 'server.log'), 'utf8').split('\n')
  // One scenario's shim log can span several state dirs (AI fresh/resumed
  // phases). Use this log's first valid ISO stamp, including across restarts.
  const stateStartedAt = log.flatMap(line => {
    const stamp = line.match(/^\[([^\]]+)\]/)?.[1], at = Date.parse(stamp ?? '')
    return Number.isFinite(at) && new Date(at).toISOString() === stamp ? [at] : []
  })[0]
  const ownEntries = personaTranscripts(options.key, journal, log, entries)
  const takes = receiptTakes(ownEntries)
  let sends: ShimSend[] | undefined
  let previousAppearance = -1, previousDelivered = -Infinity, duplicates = 0
  const used = new Set<number>()
  const measurements = new Map<any, { receivedAt: number; loggedAt: number; firstTyped: number }>()
  for (const item of accepted) {
    const receivedAt = item.reminder_for === undefined ? diagnosticTime(log, 'message-received', options.key, item) : item.received_at
    if (!Number.isFinite(receivedAt) || receivedAt < 0) throw new Error('Invalid reminder acceptance timestamp')
    const loggedAt = diagnosticTime(log, 'message-delivered', options.key, item)
    if (!journal.find(r => r.seq === item.seq && r.kind === 'fixed')?.parts?.length) throw new Error(`Item ${item.seq} has no fixed parts`)
    measurements.set(item, { receivedAt, loggedAt, firstTyped: Infinity })
  }
  const parts = receiptParts(journal, accepted)
  for (const { item, text, part, delivered, covered, intent } of parts) {
    const measurement = measurements.get(item)!, { receivedAt } = measurement
    const fail = (message: string, clause: string): never => {
      if (covered) throw coveredAuditError(message, item.seq, part, clause)
      throw new Error(message)
    }
    const matches = takes.flatMap((r, i) => textMatches(r, text, covered, adapters) && r.at >= item.received_at ? [i] : [])
    if (!matches.length) fail(`Item ${item.seq} part ${part} has no exact transcript receipt`, 'exact-text-or-ownership')
    const first = matches.find(i => !used.has(i)) ?? -1
    if (first <= previousAppearance) fail(`Item ${item.seq} first appearance is out of accept order`, 'receipt-order')
    previousAppearance = first
    used.add(first)
    if (!delivered) fail(`Item ${item.seq} part ${part} is still open`, 'missing-completion')
    const receipt = covered ? undefined : takes.find(r => r.kind === 'take-in' && r.path === delivered.receipt?.path &&
      (delivered.receipt.uuid ? r.uuid === delivered.receipt.uuid : r.offset === delivered.receipt?.offset))
    const validReceipt = covered ? durableCoveredReceipt(journal, options.key, delivered, takes[first]!)
      : receipt && adapters.receiptTextMatches(receipt.text!, text)
    if (!validReceipt) fail('Durable receipt does not identify matching take-in', 'durable-binding')
    if (stateStartedAt === undefined) throw new Error('Missing valid state-start timestamp')
    // shimSends converts seconds to fractional milliseconds; Date.parse gives
    // whole milliseconds. Compare directly, without rounding away microseconds.
    // An invalid send time cannot prove prior-state ownership: retain it for
    // the existing finite/negative typing check below.
    sends ??= shimSends(readShimLog(options.shimLog)).filter(s => s.instanceId === `cscb_${options.key}`
      && (!Number.isFinite(s.at) || s.at >= stateStartedAt))
    const typed = sends.filter(s => s.text === text && (!covered || !intent ||
      argument(shimCommand(s.words).args, '--caller-uuid') === intent.caller_uuid &&
      argument(shimCommand(s.words).args, '--delivery-request-id') === intent.delivery_request_id))
      .filter(s => {
        // Native take-in evidence overrides a claimed safe refusal.
        if (covered || takes.some(t => t.at >= item.received_at && textMatches(t, text, true, adapters))) return true
        const args = shimCommand(s.words).args
        const caller = argument(args, '--caller-uuid'), request = argument(args, '--delivery-request-id')
        // Excuse only an unconsumed covered attempt bound to this exact part.
        // Ordinary Typed refusals stay below.
        return !caller || !request || !journal.some(r => r.kind === 'submitted' && r.seq === item.seq && r.part === part
          && r.caller_uuid === caller && r.delivery_request_id === request
          && journal.some(refused => refused.kind === 'refused' && refused.seq === r.seq && refused.attempt === r.attempt))
      })
    if (!typed.length) fail(`Item ${item.seq} part ${part} has no shim send`, 'shim-send')
    if (typed.some(s => !Number.isFinite(s.at) || s.at < receivedAt)) throw new Error('Missing, invalid or negative typing measurement')
    if (!covered && typed.some(s => s.at < previousDelivered)) throw new Error('Successor send preceded prior receipt/delivery log')
    // Validity and order checks above cover every send; timing uses only sends AD did not refuse.
    const refused = refusedTextSends(journal, item.seq, part, typed)
    const keyed = typed.filter((_, i) => !refused.has(i))
    if (!keyed.length) throw new Error(`Item ${item.seq} part ${part} has no unrefused shim send`)
    if (options.noRetype && (keyed.length !== 1 || covered && sends.filter(s => s.text === text).length > parts.filter(p => p.text === text).length)) throw new Error('Text fidelity case retyped')
    if (options.noRetype && journal.some(r => r.kind === 'sent' && r.seq === item.seq && r.part === part && r.send_kind === 'enter')) {
      throw new Error('Text fidelity case needed Enter-only recovery')
    }
    measurement.firstTyped = Math.min(measurement.firstTyped, keyed[0]!.at)
    if (!Number.isFinite(delivered.at)) throw new Error('Invalid durable delivery timestamp')
    // Typed successors still wait for the prior part and whole-item log.
    previousDelivered = Math.max(delivered.at, part === journal.find(r => r.kind === 'fixed' && r.seq === item.seq).parts.length
      ? measurement.loggedAt : -Infinity)
  }
  // Allocate distinct native batch slots first, even for identical parts.
  // Any further matching slot is a duplicate, independently of AD call count.
  duplicates = takes.filter((take, i) => !used.has(i) && parts.some(p => take.at >= p.item.received_at && textMatches(take, p.text, p.covered, adapters))).length
  if ((options.noRetype || options.exactOneTakeIn) && duplicates) throw new Error('Text fidelity case taken in more than once')
  const timings: { seq: number; typing_ms: number; delivery_ms: number }[] = []
  for (const [item, { firstTyped, receivedAt, loggedAt }] of measurements) {
    if (loggedAt < firstTyped || loggedAt < receivedAt) throw new Error('Negative or inconsistent delivery measurement')
    if (item.reminder_for === undefined) timings.push({ seq: item.seq, typing_ms: firstTyped - receivedAt, delivery_ms: loggedAt - receivedAt })
  }
  return { items: inputs.length, reminders: reminders.length, duplicates, tokens: transcriptTokens(ownEntries), timings }
}
/** The `recorded: receipts` line every full receipt audit command prints. */
export function receiptsRecord(result: { items: number; reminders: number; timings: unknown[] }, transcripts: number): string {
  return `recorded: receipts ${JSON.stringify({ items: result.items, reminders: result.reminders, transcripts, timings: result.timings })}`
}
export function percentile(values: number[], quantile: number): number {
  if (!values.length) throw new Error('No latency samples')
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * quantile) - 1]!
}
export const THREAD_N2_MIN_SAMPLES = 20
export const THREAD_N2_TYPING_MS = 2_000
export const THREAD_N2_DELIVERY_MS = 10_000
export interface ThreadLatencyOptions {
  key: string; channel: string; samples: string[]; delayed: string; hung: string
  scenario: string; mode: 'strict' | 'open'
}
/** Project actual shared_queue_snapshot observations onto the explicitly named
 * N2 workload. Completion is the latest durable part receipt, never a poll's
 * return time. concurrent-overlap separately binds these rows to the N2 verdict.
 */
export function threadSampleIntervals(key: string, channel: string, samples: readonly string[], journal: readonly any[]): string {
  if (!/^[a-z0-9_]+$/.test(key) || !samples.length || new Set(samples).size !== samples.length) throw new Error('Invalid thread interval selection')
  return samples.map(ts => {
    const accepted = workloadItems(journal).filter(r => r.source === 'slack' && r.channel === channel && r.ts === ts
      && r.key?.chat_id === channel && r.key?.ts === ts && r.key?.edited_ts === undefined)
    const item = accepted[0], fixed = journal.filter(r => r.kind === 'fixed' && r.seq === item?.seq)
    if (accepted.length !== 1 || item.via !== 'thread' || !Number.isSafeInteger(item.seq) || item.seq < 1
      || !Number.isFinite(item.received_at) || item.received_at < 0 || fixed.length !== 1 || !fixed[0].parts?.length)
      throw new Error('Missing thread interval acceptance/fixation')
    const completed = fixed[0].parts.map((_: unknown, i: number) => {
      const rows = journal.filter(r => r.kind === 'delivered' && r.seq === item.seq && r.part === i + 1)
      if (rows.length !== 1 || !Number.isFinite(rows[0].at) || rows[0].at < item.received_at)
        throw new Error('Missing thread interval part completion')
      return rows[0].at as number
    })
    return [key, item.seq, item.received_at, Math.max(...completed)].join('\t')
  }).join('\n') + '\n'
}
/** Select exact Slack keys, never the last N timings. The caller must first
 * pass auditReceipts over the WHOLE journal, including reminders and roots.
 * Name evidence is the first own AD send of the first fixed part; a later
 * retry or a name cached after the timeout cannot repair that observation.
 * N4's interval belongs to sr8-evidence's same-process measurement records.
 */
export function threadLatency(options: ThreadLatencyOptions, timings: { seq: number; typing_ms: number; delivery_ms: number }[],
  journal: readonly any[], sends: readonly ShimSend[], print: (line: string) => void = console.log): number {
  const { key, channel, samples, delayed, hung, scenario, mode } = options
  if (!/^[a-z0-9_]+$/.test(key) || !/^[CG][A-Z0-9]+$/.test(channel) || !/^[\w-]+$/.test(scenario)
    || !['strict', 'open'].includes(mode) || [...samples, delayed, hung].some(ts => !/^\d+\.\d+$/.test(ts))) throw new Error('Invalid thread latency arguments')
  let missing = samples.length < THREAD_N2_MIN_SAMPLES
  let invalid = new Set(samples).size !== samples.length || delayed === hung || !samples.includes(delayed) || !samples.includes(hung)
  const selected: typeof timings = []
  for (const ts of samples) {
    const items = workloadItems(journal).filter(r => r.source === 'slack' && r.channel === channel && r.ts === ts
      && r.key?.chat_id === channel && r.key?.ts === ts && r.key?.edited_ts === undefined)
    const item = items[0], matches = timings.filter(t => t.seq === item?.seq)
    const fixed = journal.filter(r => r.kind === 'fixed' && r.seq === item?.seq)
    const first = sends.filter(s => s.instanceId === `cscb_${key}` && s.text === fixed[0]?.parts?.[0]).sort((a, b) => a.at - b.at)[0]
    const header = first?.text.match(/^<channel\b[^>]*>/)?.[0]
    const name = header?.match(/\buser="([^"]*)"/)?.[1]
    const lookup = ts === hung ? 'hung' : ts === delayed ? 'delayed' : 'none'
    const named = name ? name === item?.user ? 'fallback' : 'resolved' : 'missing'
    const timing = matches[0]
    const complete = items.length === 1 && matches.length === 1 && fixed.length === 1 && first !== undefined
      && Number.isFinite(first.at) && name !== undefined && name !== ''
      && timing && [timing.typing_ms, timing.delivery_ms].every(n => Number.isFinite(n) && n >= 0)
    if (!complete) missing = true
    else selected.push(timing)
    const valid = item?.via === 'thread' && !!item.thread_ts
      && header?.includes(`chat_id="${channel}"`) && header.includes('via="thread"')
      && header.includes(`user_id="${item.user}"`) && header.includes(`message_id="${ts}"`)
      && (lookup !== 'hung' || named === 'fallback') && (lookup !== 'delayed' || named === 'resolved')
    if (complete && !valid) invalid = true
    print(`recorded: sr8 n2-sample key=${key} seq=${item?.seq ?? 'missing'} typing_ms=${timing?.typing_ms ?? 'missing'} delivery_ms=${timing?.delivery_ms ?? 'missing'} via=${item?.via === 'thread' ? 'thread' : 'other'} lookup=${lookup} name=${named} verdict=${!complete ? 'missing' : valid ? 'pass' : 'fail'}`)
  }
  const typing = selected.length ? percentile(selected.map(t => t.typing_ms), .95) : NaN
  const delivery = selected.length ? percentile(selected.map(t => t.delivery_ms), .95) : NaN
  const verdict = missing ? 'missing' : invalid || typing > THREAD_N2_TYPING_MS || delivery > THREAD_N2_DELIVERY_MS ? 'fail' : 'pass'
  print(`recorded: sr8 n2 scenario=${scenario} mode=${mode} population=100000 key=${key} samples=${selected.length} typing_p95_ms=${Number.isFinite(typing) ? typing : 'missing'} delivery_p95_ms=${Number.isFinite(delivery) ? delivery : 'missing'} typing_limit_ms=${THREAD_N2_TYPING_MS} delivery_limit_ms=${THREAD_N2_DELIVERY_MS} verdict=${verdict}`)
  return verdict === 'pass' ? 0 : 1
}
/** Failure-only projection: bounded identities and timestamps, never message
 * bodies, private paths, raw errors or AD objects. */
export function deliveryFailureEvidence(options: AuditOptions, entries: readonly TranscriptEntry[], adapters: ReceiptAdapters,
  row: any = {}) {
  const numeric = (n: any) => Number.isSafeInteger(n) && n >= 0 ? n : null
  let reason = 'audit-unavailable'
  let bindingError: CoveredReceiptAuditError | undefined
  try { auditReceipts(options, entries, adapters); reason = 'audit-now-ready-after-deadline' } catch (error) {
    if (error instanceof Error && error.name === 'CoveredReceiptAuditError') bindingError = error as CoveredReceiptAuditError
    const message = error instanceof Error ? error.message : ''
    // Only audit-owned, complete fixed strings survive, never arbitrary error
    // messages (JSON/parser and filesystem errors can contain private bytes).
    if (/^Accepted item count differs$/.test(message)) reason = 'accepted-count-differs'
    else if (message === 'Invalid reply reminder provenance') reason = 'invalid-reminder-provenance'
    else if (message === 'Missing valid state-start timestamp') reason = 'missing-state-start'
    else if (message === 'Missing, invalid or negative typing measurement') reason = 'negative-typing'
    else if (message === 'Successor send preceded prior receipt/delivery log') reason = 'successor-send-order'
    else if (/^Item \d+ part \d+ has no unrefused shim send$/.test(message)) reason = 'no-unrefused-send'
    else if (message === 'Invalid durable delivery timestamp') reason = 'invalid-delivery-timestamp'
    else if (message === 'Negative or inconsistent delivery measurement') reason = 'inconsistent-delivery-measurement'
    else if (message === 'Invalid reminder acceptance timestamp') reason = 'invalid-reminder-timestamp'
    else if (/^Item \d+ has no valid message-(received|delivered) timestamp$/.test(message)) reason = message.includes('message-delivered') ? 'missing-delivery-log' : 'missing-receive-log'
    else if (/^Item \d+ has no fixed parts$/.test(message)) reason = 'missing-fixed-parts'
    else if (/^Item \d+ part \d+ has no exact transcript receipt$/.test(message)) reason = 'missing-exact-receipt'
    else if (/^Item \d+ part \d+ is still open$/.test(message)) reason = 'open-part'
    else if (/^Item \d+ first appearance is out of accept order$/.test(message)) reason = 'receipt-order'
    else if (/^Item \d+ part \d+ has no shim send$/.test(message)) reason = 'missing-shim-send'
    else if (message === 'Text fidelity case retyped') reason = 'retyped'
    else if (message === 'Text fidelity case taken in more than once') reason = 'duplicate-take-in'
    else if (message === 'Text fidelity case needed Enter-only recovery') reason = 'enter-only-recovery'
    else if (message === 'Durable receipt does not identify matching take-in') reason = 'durable-receipt-mismatch'
  }
  let journal: any[] = [], journalReadable = true
  try { journal = receiptJournal(options.stateDir, options.key) } catch { journalReadable = false }
  const accepted = journal.filter(r => r.kind === 'accepted' && !r.compact).sort((a, b) => a.seq - b.seq)
  const parts = (item: any): string[] => journal.find(r => r.kind === 'fixed' && r.seq === item.seq)?.parts ?? []
  const delivered = (seq: number, part: number) => journal.some(r => r.kind === 'delivered' && r.seq === seq && r.part === part)
  const open = accepted.filter(item => !parts(item).length || parts(item).some((_, i) => !delivered(item.seq, i + 1)))
  const head = open[0], fixed = head ? parts(head) : [], part = head ? fixed.findIndex((_, i) => !delivered(head.seq, i + 1)) + 1 : 0
  const own = part > 0 ? fixed[part - 1] : undefined
  let ownEntries: TranscriptEntry[] = [], sessionEvidenceReadable = true
  try { ownEntries = personaTranscripts(options.key, journal, readFileSync(join(options.stateDir, 'server.log'), 'utf8').split('\n'), entries) } catch { sessionEvidenceReadable = false }
  const attempts = head ? journal.filter(r => (r.kind === 'sent' || r.kind === 'submitted') && r.seq === head.seq) : []
  let callResults: CoveredCallResult[] = []
  try { callResults = coveredCallResults(readFileSync(options.shimLog + '.results', 'utf8')) } catch { /* Optional evidence only. */ }
  return { reason, journalReadable,
    exactMatches: accepted.flatMap(item => parts(item).map((text, index) => ({ seq: numeric(item.seq), part: index + 1,
      count: receiptTakes(ownEntries).filter(e => e.at >= item.received_at
        && textMatches(e, text, coveredPart(journal, item.seq, index + 1, undefined), adapters)).length }))),
    callResults,
    binding: bindingError ? coveredFailureBinding(bindingError, options.key, journal, entries, ownEntries) : null,
    accepted: accepted.filter(r => r.reminder_for === undefined).length,
    reminders: accepted.filter(r => r.reminder_for !== undefined).length, expected: numeric(options.expectedCount), open: open.length,
    head: head ? { seq: numeric(head.seq), parts: fixed.length, part, attempts: attempts.length,
      recentAttempts: attempts.slice(-8).map(r => ({ attempt: numeric(r.attempt), part: numeric(r.part), at: numeric(r.at),
        kind: r.kind === 'submitted' ? 'covered' : ['text', 'enter', 'retype'].includes(r.send_kind) ? r.send_kind : 'unknown', unknownOutcome: r.unknown_outcome === true,
        refused: journal.some(other => other.kind === 'refused' && other.seq === head.seq && other.attempt === r.attempt) })),
      exactReceipts: own === undefined ? 0 : receiptTakes(ownEntries).filter(e => e.at >= head.received_at &&
        textMatches(e, own, coveredPart(journal, head.seq, part, undefined), adapters)).length } : null,
    sessionEvidenceReadable, sessionEntries: ownEntries.length,
    sessionTakeins: ownEntries.filter(e => e.kind === 'take-in' || coveredTexts(e).length > 0).length,
    rowState: ['pending', 'waiting', 'working', 'ended', 'paused'].includes(row?.state) ? row.state : 'unreadable' }
}
/** Failure-safe accounting does not require a completed receipt audit. */
export function reportUsage(stateDir: string, entries: readonly TranscriptEntry[], adapters: ReceiptAdapters, keys: readonly string[] = []) {
  const logPath = join(stateDir, 'server.log')
  const log = existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n') : []
  let duplicates = 0
  const queue = join(stateDir, 'queue')
  const personaKeys = keys.length ? keys : existsSync(queue) ? readdirSync(queue).filter(name => name.endsWith('.jsonl')).map(name => basename(name, '.jsonl')) : []
  for (const key of new Set(personaKeys)) {
    const path = join(queue, `${key}.jsonl`)
    if (!existsSync(path)) continue
    const journal = receiptJournal(stateDir, key), own = receiptTakes(personaTranscripts(key, journal, log, entries))
    for (const item of journal.filter(r => r.kind === 'accepted' && !r.compact)) {
      const fixed = journal.find(r => r.seq === item.seq && r.kind === 'fixed')
      for (const [i, text] of (fixed?.parts ?? []).entries()) {
        const delivered = journal.find(r => r.kind === 'delivered' && r.seq === item.seq && r.part === i + 1)
        const matches = own.filter(r => r.at >= item.received_at && textMatches(r, text, coveredPart(journal, item.seq, i + 1, delivered), adapters))
        duplicates += Math.max(0, matches.length - 1)
      }
    }
  }
  return { duplicates, tokens: transcriptTokens(entries) }
}
if (import.meta.main) {
  try {
    // thread-intervals <key> <channel> <shared-queue-snapshot> <sample-ts>...
    if (process.argv[2] === 'thread-intervals') {
      if (!existsSync('/etc/cscb-ci-image')) throw new Error('thread intervals require the CI image')
      const [key, channel, snapshot, ...samples] = process.argv.slice(3)
      process.stdout.write(threadSampleIntervals(key, channel, samples, jsonLines(snapshot)))
      process.exit(0)
    }
    if (process.argv[2] === 'capture') {
      if (!existsSync('/etc/cscb-ci-image')) throw new Error('receipt capture requires the CI image')
      const stateDir = process.argv[3]
      if (!stateDir) throw new Error('capture requires state-dir')
      captureReceiptJournals(stateDir)
      process.exit(0)
    }
    if (['report', 'report-states'].includes(process.argv[2] ?? '')) {
      const [stateDir, shimLog, root, ...keys] = process.argv.slice(3)
      if (!stateDir || !shimLog || !root) throw new Error('report requires state-dir shim-log transcript-root [keys...]')
      const adapters = await packedReceiptAdapters(), transcripts = transcriptFiles(root), entries = readTranscripts(transcripts, adapters, true)
      // Emit usage even when duplicate evidence is damaged or incomplete.
      console.log(`tokens: ${JSON.stringify(transcriptTokens(entries))}`)
      const states = process.argv[2] === 'report-states' ? [stateDir, ...keys] : [stateDir]
      const duplicates = states.reduce((sum, state) => sum + reportUsage(state, entries, adapters,
        process.argv[2] === 'report-states' ? [] : keys).duplicates, 0)
      console.log(`duplicates: ${duplicates}`)
      process.exit(0)
    }
    // thread-latency <state> <key> <shim> <transcripts> <scenario> <mode>
    //   <population-channel> <delayed-ts> <hung-ts> <sample-ts>...
    if (process.argv[2] === 'thread-latency') {
      const [stateDir, key, shimLog, root, scenario, mode, channel, delayed, hung, ...samples] = process.argv.slice(3)
      const adapters = await packedReceiptAdapters(), transcripts = transcriptFiles(root)
      const audited = auditReceipts({ stateDir, key, shimLog, transcripts, ...receiptAuditMode() }, readTranscripts(transcripts, adapters), adapters)
      console.log(receiptsRecord(audited, transcripts.length))
      process.exit(threadLatency({ key, channel, samples, delayed, hung, scenario, mode: mode as ThreadLatencyOptions['mode'] },
        audited.timings, receiptJournal(stateDir, key), shimSends(readShimLog(shimLog))))
    }
    const [command, stateDir, key, shimLog, root, count, mode, statusFile] = process.argv.slice(2)
    if (!stateDir || !key || !shimLog || !root || !['audit', 'ready', 'progress', 'latency', 'diagnostic'].includes(command ?? '')) throw new Error('Usage: transcript-receipts <audit|ready|progress|latency|diagnostic> <state-dir> <key> <shim-log> <transcript-root> [count] [no-retype|exact-one-take-in]')
    const adapters = await packedReceiptAdapters()
    if (command === 'diagnostic') {
      const readJSON = (path?: string) => { try { return path ? JSON.parse(readFileSync(path, 'utf8')) : {} } catch { return {} } }
      let entries: TranscriptEntry[] = [], transcripts: string[] = [], transcriptsReadable = true
      try { transcripts = transcriptFiles(root); entries = readTranscripts(transcripts, adapters) } catch { transcriptsReadable = false }
      const evidence = deliveryFailureEvidence({ stateDir, key, shimLog, transcripts, expectedCount: count ? Number(count) : undefined, ...receiptAuditMode(mode || undefined) }, entries, adapters,
        readJSON(statusFile))
      console.log(`recorded: delivery diagnostic ${JSON.stringify({ ...evidence, transcriptsReadable })}`)
      process.exit(0)
    }
    const transcripts = transcriptFiles(root)
    const entries = readTranscripts(transcripts, adapters)
    if (command === 'progress') {
      console.log(receiptProgress({ stateDir, key, shimLog, transcripts, ...receiptAuditMode(mode || undefined) }, entries, adapters))
      process.exit(0)
    }
    const result = auditReceipts({ stateDir, key, shimLog, transcripts, expectedCount: command !== 'latency' && count ? Number(count) : undefined, ...receiptAuditMode(mode || undefined) }, entries, adapters)
    if (command !== 'ready') {
      console.log(receiptsRecord(result, transcripts.length))
      if (command === 'latency') {
        const n = Number(count)
        if (!Number.isSafeInteger(n) || n <= 0 || result.timings.length < n) throw new Error('Insufficient latency samples')
        const samples = result.timings.slice(-n)
        const typing = percentile(samples.map(t => t.typing_ms), .95), delivery = percentile(samples.map(t => t.delivery_ms), .95)
        console.log(`recorded: p95 typing_start_ms=${typing} delivery_ms=${delivery} samples=${samples.length}`)
        if (typing > 2000 || delivery > 10000) throw new Error('AC76 latency exceeded')
      }
    }
  } catch (error) {
    if (process.argv[2] === 'diagnostic') console.error('recorded: delivery receipt diagnostic unavailable')
    else if (!['ready', 'progress'].includes(process.argv[2] ?? '')) console.error(`FAIL: transcript-receipts: ${error instanceof Error ? error.message : 'unknown failure'}`)
    process.exit(1)
  }
}
