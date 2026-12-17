/** Transcript I/O and schemas are private to this adapter. */
import * as nodeFs from 'node:fs'
import { locateTranscript } from './session-transcript.ts'
import { parseLaunchStart } from './pending-row.ts'
import { createQueueItemReader, type DeliveryQueue, type QueueItem, type SentRecord, type DeliveredRecord } from './delivery-queue.ts'

export type DeliveryAgent = 'claude' | 'codex'

export interface DeliveryTranscriptRow {
  jsonl_path?: string; session_id?: string; cwd?: string; transcript_status?: string
  launch_started_at?: string | null
  prior_sessions?: readonly { jsonl_path?: string; session_id?: string; cwd?: string; recorded_at?: string }[]
}
export interface ReceiptRecord { path: string; offset: number; end: number; uuid?: string; at?: number; text: string; kind: string }
type ReceiptCandidateOrigin = 'current' | 'sent' | 'prior'
type ReceiptIncompleteReason = 'missing' | 'io' | 'malformed' | 'unfinished'
export interface ReceiptCandidateObservation {
  path: string; origins: readonly ReceiptCandidateOrigin[]; required: boolean
  basis: 'current' | 'recorded-send' | 'history-unknown' | 'history-after-send' | 'history-before-send' | 'history-gone'
  reasons: readonly ReceiptIncompleteReason[]
}
export interface ReceiptObservation {
  path: string; size: number; availability: 'readable' | 'not-yet-written' | 'unreadable'
  /** All required references and candidate files reached valid JSONL EOFs
   * within the full-receipt send window; an unfinished tail stays incomplete.
   * Gone or provably pre-send history cannot veto absence. */
  complete?: boolean
  candidates?: readonly ReceiptCandidateObservation[]
  records: readonly ReceiptRecord[]; receipt?: ReceiptRecord
  partialReceipt?: ReceiptRecord & { receivedBytes: number }
}
const TRANSCRIPT_READ_BYTES = 256 * 1024
const MIN_PARTIAL_BYTES = 128
const MIN_PARTIAL_NONSPACE_CHARACTERS = 96
const MIN_PARTIAL_DISTINCT_FOURS = 48
const object = (v: unknown): Record<string, any> | undefined => typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, any> : undefined
function textBlocks(value: unknown, type: string): string | undefined {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return undefined
  const blocks = value.filter(b => object(b)?.type === type && typeof b.text === 'string')
  return blocks.length ? blocks.map(b => b.text).join('') : undefined
}
/** Exact match, allowing only optional LFs beside each paste block.
 * Matching against the target bounds the search; no greedy whitespace trim. */
export function receiptTextMatches(record: string, expected: string): boolean {
  if (record === expected) return true
  const re = /<pasted_content id="([^"]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">/g
  const matches = [...record.matchAll(re)]
  if (!matches.length) return false
  const memo = new Map<string, boolean>()
  function match(index: number, source: number, target: number): boolean {
    const key = `${index}:${source}:${target}`
    const saved = memo.get(key); if (saved !== undefined) return saved
    if (index === matches.length) return record.slice(source) === expected.slice(target)
    const m = matches[index]!, at = m.index!, end = at + m[0].length
    for (let left = 0; left <= 2; left++) {
      if (left && record.slice(at - left, at) !== '\n'.repeat(left)) continue
      if (at - left < source) continue
      const segment = record.slice(source, at - left) + m[2]!
      if (!expected.startsWith(segment, target)) continue
      for (let right = 0; right <= 2; right++) {
        if (right && record.slice(end, end + right) !== '\n'.repeat(right)) continue
        if (match(index + 1, end + right, target + segment.length)) { memo.set(key, true); return true }
      }
    }
    memo.set(key, false); return false
  }
  return match(0, 0, 0)
}
/** Evidence only: a substantial, varied, exact proper suffix. Whitespace is
 * ignored only for the distinctiveness check, never for receipt matching. */
function distinctiveSuffix(text: string): boolean {
  if (Buffer.byteLength(text) < MIN_PARTIAL_BYTES) return false
  const characters = Array.from(text.replace(/\s/g, ''))
  if (characters.length < MIN_PARTIAL_NONSPACE_CHARACTERS) return false
  const fours = new Set<string>()
  for (let i = 0; i + 4 <= characters.length; i++) {
    fours.add(characters.slice(i, i + 4).join(''))
    if (fours.size >= MIN_PARTIAL_DISTINCT_FOURS) return true
  }
  return false
}
function partialReceiptBytes(record: string, expected: string): number | undefined {
  if (record.length < expected.length && expected.endsWith(record) && distinctiveSuffix(record)) return Buffer.byteLength(record)
  // Bound the possible suffix lengths using only the exact matcher's paste
  // frames and optional adjacent LFs. The matcher still validates every byte;
  // this does not trim whitespace or accept arbitrary embedded quotations.
  const frames = [...record.matchAll(/<pasted_content id="([^"]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">/g)]
  const longest = frames.reduce((length, frame) => length - frame[0].length + frame[2]!.length, record.length)
  const shortest = Math.max(1, longest - 4 * frames.length)
  for (let length = Math.min(longest, expected.length - 1); length >= shortest; length--) {
    const suffix = expected.slice(-length)
    if (distinctiveSuffix(suffix) && receiptTextMatches(record, suffix)) return Buffer.byteLength(suffix)
  }
  return undefined
}
export function parseDeliveryTranscriptRecord(agent: DeliveryAgent, value: unknown): { text?: string; kind: string; uuid?: string } {
  const e = object(value); if (!e) return { kind: 'other' }
  const uuid = typeof e.uuid === 'string' ? e.uuid : undefined
  if (agent === 'codex') {
    const p = object(e.payload)
    if (e.type === 'response_item' && p?.type === 'message' && p.role === 'user') return { kind: 'take-in', text: textBlocks(p.content, 'input_text'), uuid }
    return { kind: 'other' }
  }
  if (e.isSidechain === true || (e.origin !== undefined && e.origin?.kind !== 'human')) return { kind: 'other' }
  if (e.type === 'user' && !e.isMeta) return { kind: 'take-in', text: textBlocks(e.message?.content, 'text'), uuid }
  if (e.type === 'attachment' && e.attachment?.type === 'queued_command' && (e.attachment.origin === undefined || e.attachment.origin?.kind === 'human')) return { kind: 'take-in', text: textBlocks(e.attachment.prompt, 'text'), uuid }
  return { kind: 'other' }
}
export function effectiveSends(item: QueueItem, part: number): SentRecord[] {
  const refused = new Set(item.records.filter(r => r.kind === 'refused').map(r => r.attempt))
  return item.records.filter((r): r is SentRecord => r.kind === 'sent' && !('unknown_outcome' in r) && r.part === part && !refused.has(r.attempt))
}
export function deliveryTranscriptPath(agent: DeliveryAgent, row: DeliveryTranscriptRow): string | undefined {
  return locateTranscript(row)
}
interface CachedFile { dev: number; ino: number; size: number; pending: Buffer; records: ReceiptRecord[]; damagedEnd: number }
interface TranscriptCandidate {
  path: string; origins: ReceiptCandidateOrigin[]; archiveEnds: (number | undefined)[]
}
/** Archive times are observations at their represented precision, not exit
 * proof. Keep same-second ordering ambiguous for AD's whole-second times. */
function archiveEnd(raw: string | undefined): number | undefined {
  const at = parseLaunchStart(raw)
  if (at === undefined) return undefined
  const digits = raw!.match(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/)?.[1]?.length ?? 0
  return at + 10 ** Math.max(0, 3 - digits)
}
function transcriptCandidates(agent: DeliveryAgent, row: DeliveryTranscriptRow, path: string, sends: readonly SentRecord[]): TranscriptCandidate[] {
  const candidates = new Map<string, TranscriptCandidate>()
  function add(path: string, origin: ReceiptCandidateOrigin, recordedAt?: string): void {
    let candidate = candidates.get(path)
    if (!candidate) { candidate = { path, origins: [], archiveEnds: [] }; candidates.set(path, candidate) }
    if (!candidate.origins.includes(origin)) candidate.origins.push(origin)
    if (origin === 'prior') candidate.archiveEnds.push(archiveEnd(recordedAt))
  }
  // Empty required references remain explicit missing candidates; history
  // without a path offers neither a file to search nor an absence proof.
  add(path, 'current')
  for (const send of sends) add(send.transcript_path, 'sent')
  for (const prior of row.prior_sessions ?? []) {
    const historical = deliveryTranscriptPath(agent, prior)
    if (historical) add(historical, 'prior', prior.recorded_at)
  }
  return [...candidates.values()]
}
function candidateBasis(candidate: TranscriptCandidate, gone: boolean, earliestSendAt: number | undefined): ReceiptCandidateObservation['basis'] {
  if (candidate.origins.includes('current')) return 'current'
  if (candidate.origins.includes('sent')) return 'recorded-send'
  if (gone) return 'history-gone'
  if (earliestSendAt === undefined || candidate.archiveEnds.some(at => at === undefined)) return 'history-unknown'
  return candidate.archiveEnds.every(at => at! <= earliestSendAt) ? 'history-before-send' : 'history-after-send'
}
export interface DeliveryReceiptReader {
  /** partialAfterAttempt excludes old-life diagnostics only, never full receipts. */
  read(agent: DeliveryAgent, row: DeliveryTranscriptRow, item: QueueItem, part: number, allItems?: readonly QueueItem[], partialAfterAttempt?: number): ReceiptObservation
  forget(): void
}
function receiptIdentity(receipt: { path: string; uuid?: string; offset?: number }): string {
  return receipt.uuid ? `uuid:${receipt.uuid}` : `${receipt.path}:${receipt.offset}`
}
/** Open NONBLOCK, fstat before reading, and consume only appended bytes. A
 * missing new session and an existing empty file are not read failures. */
export function createDeliveryReceiptReader(options: { fs?: typeof nodeFs } = {}): DeliveryReceiptReader {
  return createReader(options.fs ?? nodeFs)
}
/** Internal engine adapter. Keep its change cursor independent of policy
 * refreshes: a send's window freezes only when a receipt read first sees it. */
export function createQueueDeliveryReceiptReader(queue: DeliveryQueue, key: string): DeliveryReceiptReader {
  let read = createQueueItemReader(queue, key)
  return createReader(nodeFs, { read: () => read(), forget: () => { read = createQueueItemReader(queue, key) } })
}
function createReader(fs: typeof nodeFs, source?: { read(): { reset: boolean; items: QueueItem[] }; forget(): void }): DeliveryReceiptReader {
  const files = new Map<string, CachedFile>()
  // Counts preserve exclusion if two retained items credit the same identity.
  // A rebuild drops credits removed by compaction, but never refreezes sends.
  const credits = new Map<string, number>(), itemCredits = new Map<number, Set<string>>()
  function updateCredits(item: QueueItem): void {
    const seq = item.accepted.seq
    for (const id of itemCredits.get(seq) ?? []) {
      const count = credits.get(id)! - 1
      if (count) credits.set(id, count); else credits.delete(id)
    }
    const ids = new Set(item.records.filter((r): r is DeliveredRecord => r.kind === 'delivered').map(r => receiptIdentity(r.receipt)))
    if (ids.size) itemCredits.set(seq, ids); else itemCredits.delete(seq)
    for (const id of ids) credits.set(id, (credits.get(id) ?? 0) + 1)
  }
  // Freeze each known file's pre-send EOF when the durable attempt first
  // appears. Unknown EOFs permit searching entire files for full receipts;
  // partial evidence needs additional post-send proof. Keep these windows
  // independently of the parsed cache, even when a file cannot be opened.
  const observed = new Map<string, number>(), windows = new Map<string, ReadonlyMap<string, number>>()
  const sendIdentity = (seq: number, send: SentRecord): string => `${seq}:${send.part}:${send.attempt}`
  function readFile(agent: DeliveryAgent, path: string, missingAllowed: boolean, windowStart: number): { size: number; availability: ReceiptObservation['availability']; complete: boolean; gone?: boolean; reasons: ReceiptIncompleteReason[]; records: readonly ReceiptRecord[] } {
    let fd: number | undefined, observedSize: number | undefined
    try {
      // EOF is still meaningful when opening a regular file is refused.
      // The post-open fstat below also closes the stat/open replacement race.
      const before = fs.statSync(path)
      observedSize = before.size
      if (!before.isFile()) throw new Error('Not a regular transcript')
      fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
      const st = fs.fstatSync(fd)
      if (!st.isFile()) throw new Error('Not a regular transcript')
      let c = files.get(path)
      if (!c || c.dev !== st.dev || c.ino !== st.ino || st.size < c.size) { c = { dev: st.dev, ino: st.ino, size: 0, pending: Buffer.alloc(0), records: [], damagedEnd: 0 }; files.set(path, c) }
      while (c.size < st.size) {
        const buffer = Buffer.alloc(Math.min(TRANSCRIPT_READ_BYTES, st.size - c.size))
        const n = fs.readSync(fd, buffer, 0, buffer.length, c.size)
        if (n === 0) throw new Error('Short transcript read')
        const start = c.size - c.pending.length, bytes = Buffer.concat([c.pending, buffer.subarray(0, n)])
        c.size += n
        let offset = 0, newline: number
        while ((newline = bytes.indexOf(10, offset)) >= 0) {
          try {
            const value: unknown = JSON.parse(bytes.subarray(offset, newline).toString('utf8'))
            const parsed = parseDeliveryTranscriptRecord(agent, value)
            const timestamp = object(value)?.timestamp
            const at = typeof timestamp === 'string' ? Date.parse(timestamp) : typeof timestamp === 'number' ? timestamp : undefined
            if (parsed.kind !== 'other') c.records.push({ path, offset: start + offset, end: start + newline + 1, text: parsed.text ?? '', kind: parsed.kind, uuid: parsed.uuid, at: at !== undefined && Number.isFinite(at) ? at : undefined })
          } catch {
            // Ends increase during the append-only scan. Keep file facts, not
            // one send's verdict: a straddling line can still hide its receipt.
            c.damagedEnd = start + newline + 1
          }
          offset = newline + 1
        }
        c.pending = bytes.subarray(offset)
      }
      const reasons: ReceiptIncompleteReason[] = []
      if (c.damagedEnd > windowStart) reasons.push('malformed')
      if (c.pending.length) reasons.push('unfinished')
      return { size: st.size, availability: st.size ? 'readable' : 'not-yet-written', complete: reasons.length === 0, reasons, records: c.records }
    } catch (err) {
      const c = files.get(path), code = (err as NodeJS.ErrnoException).code
      const gone = code === 'ENOENT' || code === 'ENOTDIR'
      return { size: observedSize ?? c?.size ?? 0, availability: missingAllowed && code === 'ENOENT' ? 'not-yet-written' : 'unreadable', complete: false, gone, reasons: [gone ? 'missing' : 'io'], records: c?.records ?? [] }
    } finally { if (fd !== undefined) try { fs.closeSync(fd) } catch {} }
  }
  return {
    forget() { files.clear(); observed.clear(); windows.clear(); credits.clear(); itemCredits.clear(); source?.forget() },
    read(agent, row, item, part, allItems = [item], partialAfterAttempt = 0) {
      const changes = source?.read()
      if (changes?.reset) { credits.clear(); itemCredits.clear() }
      if (changes) for (const queued of changes.items) updateCredits(queued)
      // Register all durable sends before discovering/reading this lap's
      // files. This also preserves the discovery order when the next FIFO
      // head is first observed after another item's receipt was read.
      for (const queued of changes?.items ?? allItems) {
        for (const record of queued.records) {
          if (record.kind !== 'sent' || 'unknown_outcome' in record) continue
          const identity = sendIdentity(queued.accepted.seq, record)
          if (!windows.has(identity)) windows.set(identity, new Map(observed))
        }
      }
      const path = deliveryTranscriptPath(agent, row) ?? ''
      const sends = effectiveSends(item, part), first = sends[0]
      const unknown = item.records.find(r => r.kind === 'sent' && 'unknown_outcome' in r)
      const paths = transcriptCandidates(agent, row, path, sends)
      const earliestSendAt = sends.length ? Math.min(...sends.map(send => send.at)) : undefined
      const candidates: ReceiptCandidateObservation[] = []
      const records: ReceiptRecord[] = []
      const availability = new Map<string, ReceiptObservation['availability']>()
      let size = 0, unreadable = false, complete = true
      const credited = source ? credits : new Set(allItems.flatMap(i => i.records.filter((r): r is DeliveredRecord => r.kind === 'delivered').map(r => receiptIdentity(r.receipt))))
      const windowStart = (path: string, send: SentRecord | undefined): number => send
        ? path === send.transcript_path ? send.transcript_size : windows.get(sendIdentity(item.accepted.seq, send))?.get(path) ?? 0
        : 0 // Without a byte window, no damaged line can be exempted.
      const inWindow = (r: ReceiptRecord, send: SentRecord | undefined): boolean => send
        ? r.offset >= windowStart(r.path, send)
        : !!unknown && r.at !== undefined && r.at >= unknown.at
      const inPartialWindow = (r: ReceiptRecord, send: SentRecord): boolean => {
        if (r.at !== undefined && r.at < send.at) return false
        const start = r.path === send.transcript_path ? send.transcript_size : windows.get(sendIdentity(item.accepted.seq, send))?.get(r.path)
        if (start !== undefined) return r.offset >= start
        // Replay and late discovery cannot recover a prior path's pre-send EOF.
        // Without one, require dated evidence on AD's current path; partialSend
        // below binds that path's session to the send and its launch.
        return r.path === path && !!row.session_id && r.at !== undefined && r.at >= send.at
      }
      for (const candidate of paths) {
        const p = candidate.path
        if (!p) {
          candidates.push({ path: p, origins: candidate.origins, required: true, basis: candidateBasis(candidate, false, earliestSendAt), reasons: ['missing'] })
          complete = false
          continue
        }
        const current = p === path
        const f = readFile(agent, p, current && row.transcript_status !== 'present', windowStart(p, first))
        const basis = candidateBasis(candidate, !!f.gone, earliestSendAt)
        const required = basis !== 'history-gone' && basis !== 'history-before-send'
        candidates.push({ path: p, origins: candidate.origins, required, basis, reasons: f.reasons })
        if (required) complete &&= f.complete
        observed.set(p, f.size)
        // Gone noncurrent files supply no cached evidence or availability.
        // Recorded-send paths still veto absence above. Existing pre-send
        // history remains searched for positives and keeps Typed availability.
        if (!current && f.gone) continue
        availability.set(p, f.availability)
        if (current) size = f.size
        if (f.availability === 'unreadable') unreadable = true
        records.push(...f.records)
      }
      const text = item.fixed?.parts[part - 1] ?? ''
      const receipt = records.find(r => availability.get(r.path) === 'readable' && r.kind === 'take-in' && inWindow(r, first) && receiptTextMatches(r.text, text) && !credited.has(receiptIdentity(r)))
      // Full historical receipts may still finish delivery after a relaunch.
      // Partial diagnostics instead belong to a known send in this AD life.
      // Replay uses durable send time/session plus AD's launch start; observed
      // lifecycle transitions also exclude all attempts preceding that change.
      const launchAt = row.launch_started_at == null ? -Infinity : parseLaunchStart(row.launch_started_at)
      const partialSend = launchAt === undefined ? undefined : sends.find(s => s.attempt > partialAfterAttempt && s.session_id === row.session_id && s.at >= launchAt)
      let partialReceipt: ReceiptObservation['partialReceipt']
      if (!receipt && partialSend) for (const r of records) {
        if (availability.get(r.path) !== 'readable' || r.kind !== 'take-in' || !inPartialWindow(r, partialSend) || credited.has(receiptIdentity(r))) continue
        const receivedBytes = partialReceiptBytes(r.text, text)
        if (receivedBytes !== undefined) { partialReceipt = { ...r, receivedBytes }; break }
      }
      return { path, size, availability: unreadable ? 'unreadable' : size ? 'readable' : 'not-yet-written', complete, candidates, records, receipt, partialReceipt }
    },
  }
}
