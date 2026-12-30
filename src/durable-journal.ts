/** Shared byte-level journal operations. Construction performs no I/O. */
import { testSyncWorkStart, testSyncWorkEnd, type TestSyncWorkScope } from './test-stall-attribution.ts'
import * as nodeFs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { types } from 'node:util'
import { durableUnlinkSync } from './atomic-write.ts'
import { THREAD_MEMORY_REWRITE_CHUNK_BYTES, THREAD_MEMORY_REWRITE_FSYNC_BYTES } from './delivery-constants.ts'

export interface AppendRollback { pendingRollback?: number }
export interface JournalLine {
  bytes: Buffer; start: number; line: number; text: string; whole: boolean; torn: boolean
}

/** Keep exact bytes and reject invalid UTF-8. */
export function splitJournalLines(bytes: Buffer): JournalLine[] {
  const lines: JournalLine[] = []
  let offset = 0
  while (offset < bytes.length) {
    const nl = bytes.indexOf(10, offset), end = nl < 0 ? bytes.length : nl + 1
    const chunk = bytes.subarray(offset, end), text = chunk.toString('utf8').replace(/\n$/, '')
    const whole = nl >= 0 && Buffer.from(text).equals(chunk.subarray(0, chunk.length - 1))
    lines.push({ bytes: chunk, start: offset, line: lines.length + 1, text, whole, torn: nl < 0 })
    offset = end
  }
  return lines
}

/** Call only after preserving the fragment in quarantine. Queue replay does not use this. */
export function removeTornTail(rollback: AppendRollback, line: JournalLine): void {
  if (line.torn) rollback.pendingRollback = Math.min(rollback.pendingRollback ?? line.start, line.start)
}

/** Let timers and socket I/O run between slices of CPU-bound journal work;
 * a resolved promise would not, because microtasks run before them. */
export function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve))
}

const NOT_JOURNAL_DATA = Symbol('not journal data')
/** Objects found frozen and plain data all the way down. They can never
 * change, so their properties are read without inspecting them again. */
const frozenData = new WeakSet<object>()
/** Whether `source` is an array, or else whether it is an object with a plain
 * object's prototype; throws for anything else. Runs no code of `source`'s,
 * as a proxy's traps would. */
function plainShape(source: object): boolean {
  if (types.isProxy(source)) throw NOT_JOURNAL_DATA
  const prototype = Object.getPrototypeOf(source)
  if (Array.isArray(source)) {
    // A hole or a named property needs structuredClone's array form.
    if (prototype !== Array.prototype || Object.keys(source).length !== source.length) throw NOT_JOURNAL_DATA
    return true
  }
  if (prototype !== Object.prototype && prototype !== null) throw NOT_JOURNAL_DATA
  return false
}
/** An own enumerable data property's value, read without calling an accessor. */
function dataProperty(source: object, key: string | number): unknown {
  // Assigning `__proto__` would set the prototype, not an own property.
  if (key === '__proto__') throw NOT_JOURNAL_DATA
  const property = Object.getOwnPropertyDescriptor(source, key)
  if (!property?.enumerable || !('value' in property)) throw NOT_JOURNAL_DATA
  return property.value
}
function frozenDataValue(value: unknown): boolean {
  return typeof value !== 'object' || value === null || frozenData.has(value)
}
/** `structuredClone` of journal and state data without its serialisation
 * round trip, which copies every string: plain objects and dense arrays of
 * enumerable data properties, and scalars, shared and cyclic references kept
 * as `structuredClone` keeps them. Any other value goes to `structuredClone`
 * itself, untouched: the copy runs no code of the value's first.
 *
 * Contract: pass only data CSCB built itself (parsed JSON, its own records)
 * or values `structuredClone` already copied. Their plain objects are
 * ordinary, so the copy equals `structuredClone`'s. A caller-supplied value
 * can be anything, such as an object with internal slots behind a plain
 * object's prototype, which this copy would take for plain data: every entry
 * point taking one copies it with `structuredClone` itself. */
export function cloneJournalData<T>(value: T): T {
  const copies = new Map<object, unknown>()
  const copy = (source: unknown): unknown => {
    if (typeof source === 'function' || typeof source === 'symbol') throw NOT_JOURNAL_DATA
    if (typeof source !== 'object' || source === null) return source
    const seen = copies.get(source)
    if (seen !== undefined) return seen
    // Frozen data's properties are known to be plain data.
    const known = frozenData.has(source)
    const array = known ? Array.isArray(source) : plainShape(source)
    let frozen = !known && Object.isFrozen(source)
    if (array) {
      const list = source as unknown[], target: unknown[] = []
      copies.set(source, target)
      for (let i = 0; i < list.length; i++) {
        const member = known ? list[i] : dataProperty(list, i)
        target.push(copy(member))
        frozen &&= frozenDataValue(member)
      }
      if (frozen) frozenData.add(source)
      return target
    }
    const record = source as Record<string, unknown>, target: Record<string, unknown> = {}
    copies.set(source, target)
    for (const key of Object.keys(record)) {
      const member = known ? record[key] : dataProperty(record, key)
      target[key] = copy(member)
      frozen &&= frozenDataValue(member)
    }
    if (frozen) frozenData.add(source)
    return target
  }
  // The copy ran no code of the value's, so `structuredClone` sees it as given.
  try { return copy(value) as T } catch { return structuredClone(value) }
}

export interface DurableJournalOptions {
  dir: string; parentDir: string; directoryMode: number; fileMode: number; fs?: typeof nodeFs
  /** Bound each rewrite piece; appends retain their whole-buffer write. */
  rewriteChunkBytes?: number
  /** Chunked rewrites fsync periodically by default. Queue rewrites disable
   * this to retain their final-file-fsync-only cadence. */
  rewritePeriodicFsync?: boolean
}

// ---------------------------------------------------------------------------
// Test-only append timing
// ---------------------------------------------------------------------------

/** One successful promise `durableAppend`, timed on the timer's clock. `records`
 * counts the newline bytes handed in (one per journal record); the fsync
 * times sum the file's and the directories' syncs it waited for. */
export interface DurableAppendTiming {
  dir: string; path: string; records: number; bytes: number
  appendMs: number; fileFsyncMs: number; dirFsyncMs: number; fsyncs: number; atMonoMs: number
}
export interface DurableAppendTimer {
  now(): number
  /** Called after the append is durable; its throw is ignored. */
  record(timing: DurableAppendTiming): void
}
let appendTimer: DurableAppendTimer | undefined
/** Test-only seam, installed only by the server's `test_measurement_timings` record:
 * every journal's later promise appends are timed. Unset (the default), an
 * append reads no clock and runs exactly as before. */
export function setDurableAppendTimer(timer: DurableAppendTimer | undefined): void { appendTimer = timer }

/** Sequences yield disk waits to the I/O pool (or, for read-time quarantine
 * only, run them blocking). Chunked rewrites also yield event-loop turns
 * between bounded callback writes. */
type DurableStep =
  | { op: 'fsync'; fd: number; target: 'file' | 'dir' }
  | { op: 'rename'; from: string; to: string }
  | { op: 'write'; fd: number; bytes: Uint8Array }
  | { op: 'stat'; path: string }
  | { op: 'mkdir'; path: string; mode: number }
  | { op: 'chmod'; path: string; mode: number }
  | { op: 'fchmod'; fd: number; mode: number }
  | { op: 'open'; path: string; flags: string; mode?: number }
  | { op: 'close'; fd: number }
  | { op: 'unlink'; path: string }
  | { op: 'yield'; afterYield?: () => Promise<void> }
type DurableSteps = Generator<DurableStep, void, unknown>
interface StepTimes { now(): number; fileFsyncMs: number; dirFsyncMs: number; fsyncs: number }
interface FileIdentity { dev: number; ino: number; birthtimeMs: number }
const sameFile = (a: FileIdentity, b: FileIdentity) => a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs
/** `readFileSync`'s steps after a successful open. */
const AFTER_OPEN_SYSCALLS = new Set(['read', 'fstat'])
export function createDurableJournal(options: DurableJournalOptions) {
  if (options.rewriteChunkBytes !== undefined && (!Number.isSafeInteger(options.rewriteChunkBytes) || options.rewriteChunkBytes <= 0)) throw new Error('Invalid journal rewrite chunk size')
  const fs = options.fs ?? nodeFs, dir = options.dir
  let durableDirectory: { dev: number; ino: number } | undefined
  const fileModes = new Map<string, FileIdentity>()
  // Concurrent personas share this directory. Only the latest ensure may
  // publish its identity, so an older one cannot vouch for a recreation.
  let directoryGeneration = 0
  // A file's entry in `dir` is known durable only once a directory fsync that
  // started after the entry was created, replaced by rename or first opened in
  // this run has succeeded. Each of those events, and each fsync's start, takes
  // the next tick; entries opened before `durableBefore` are known durable.
  // Ticks order events on this thread, so concurrent personas' fsyncs, in
  // either run form, can only vouch for what preceded their start.
  let tick = 0, durableBefore = 0
  let seenDirectory: { dev: number; ino: number } | undefined
  const entries = new Map<string, { opened: number; file?: FileIdentity }>()
  /** This run's first opening of `path`, unless the entry is already tracked. */
  function opened(path: string): void { if (!entries.has(path)) entries.set(path, { opened: ++tick }) }
  function knownDurable(path: string): boolean { const entry = entries.get(path); return entry !== undefined && entry.opened < durableBefore }
  /** A file at `path` other than the one last seen there is a new entry. */
  function noteFile(path: string, stat: nodeFs.Stats): void {
    const entry = entries.get(path)!, file = { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs }
    if (entry.file && !sameFile(entry.file, file)) entry.opened = ++tick
    entry.file = file
  }
  function runSync(steps: DurableSteps): void {
    const start = testSyncWorkStart()
    try {
      for (let next = steps.next(); !next.done;) {
        const step = next.value
        try { if (step.op === 'fsync') fs.fsyncSync(step.fd); else if (step.op === 'rename') fs.renameSync(step.from, step.to); else throw new Error('A yielding rewrite cannot run synchronously') } catch (error) { next = steps.throw(error); continue }
        next = steps.next()
      }
    } finally { testSyncWorkEnd(start, 'journal-sync-recovery') }
  }
  function perform(step: DurableStep): Promise<unknown> {
    if (step.op === 'yield') return step.afterYield ? yieldToEventLoop().then(step.afterYield) : yieldToEventLoop()
    if (step.op === 'write') return writeAllAsync(step.fd, step.bytes)
    return new Promise((resolve, reject) => {
      const done = (error: NodeJS.ErrnoException | null, value?: unknown) => { if (error) reject(error); else resolve(value) }
      switch (step.op) {
        case 'fsync': fs.fsync(step.fd, done); break
        case 'rename': fs.rename(step.from, step.to, done); break
        case 'stat': fs.stat(step.path, done); break
        case 'mkdir': fs.mkdir(step.path, { recursive: true, mode: step.mode }, done); break
        case 'chmod': fs.chmod(step.path, step.mode, done); break
        case 'fchmod': fs.fchmod(step.fd, step.mode, done); break
        case 'open':
          if (step.mode === undefined) fs.open(step.path, step.flags, done)
          else fs.open(step.path, step.flags, step.mode, done)
          break
        case 'close': fs.close(step.fd, done); break
        case 'unlink': fs.unlink(step.path, done); break
      }
    })
  }
  function nextStep(steps: DurableSteps, value?: unknown): IteratorResult<DurableStep, void> {
    const start = testSyncWorkStart()
    try { return steps.next(value) } finally { testSyncWorkEnd(start, 'journal-sync-step') }
  }
  function failedStep(steps: DurableSteps, error: unknown): IteratorResult<DurableStep, void> {
    const start = testSyncWorkStart()
    try { return steps.throw(error) } finally { testSyncWorkEnd(start, 'journal-rollback-step') }
  }
  async function run(steps: DurableSteps, times?: StepTimes, scope?: TestSyncWorkScope): Promise<void> {
    for (let next = nextStep(steps); !next.done;) {
      const started = times?.now()
      scope?.pause()
      let value: unknown
      try { value = await perform(next.value) } catch (error) { scope?.resume(); next = failedStep(steps, error); continue }
      scope?.resume()
      if (times && started !== undefined && next.value.op === 'fsync') {
        const ms = times.now() - started
        times.fsyncs++
        if (next.value.target === 'dir') times.dirFsyncMs += ms; else times.fileFsyncMs += ms
      }
      next = nextStep(steps, value)
    }
  }
  async function timedAppend(timer: DurableAppendTimer, path: string, bytes: Uint8Array, rollback?: AppendRollback, scope?: TestSyncWorkScope): Promise<void> {
    const times: StepTimes = { now: () => timer.now(), fileFsyncMs: 0, dirFsyncMs: 0, fsyncs: 0 }
    const started = timer.now()
    await run(appendSteps(path, bytes, rollback), times, scope)
    try {
      const atMonoMs = timer.now()
      let records = 0
      for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) records++
      timer.record({ dir, path, records, bytes: bytes.length, appendMs: atMonoMs - started,
        fileFsyncMs: times.fileFsyncMs, dirFsyncMs: times.dirFsyncMs, fsyncs: times.fsyncs, atMonoMs })
    } catch { /* a measurement cannot change a durable append's outcome */ }
  }
  function* syncDir(path: string, asyncMetadata = false): DurableSteps {
    const fd = asyncMetadata ? (yield { op: 'open', path, flags: 'r' }) as number : fs.openSync(path, 'r')
    try { yield { op: 'fsync', fd, target: 'dir' } }
    finally {
      if (asyncMetadata) yield { op: 'close', fd }
      else fs.closeSync(fd)
    }
  }
  function* syncJournalDir(asyncMetadata = false): DurableSteps {
    const started = ++tick
    yield* syncDir(dir, asyncMetadata)
    durableBefore = Math.max(durableBefore, started)
  }
  function* ensureDirSteps(asyncMetadata = false): DurableSteps {
    const cachedDirectory = durableDirectory, cachedGeneration = directoryGeneration
    if (cachedDirectory) {
      // A directory still known durable, with its identity and mode, exists:
      // mkdir would create nothing, and the walk below would return here.
      // A callback stat may overlap another persona's cache invalidation.
      let stat: nodeFs.Stats | undefined
      try { stat = asyncMetadata ? (yield { op: 'stat', path: dir }) as nodeFs.Stats : fs.statSync(dir) } catch { /* the full ensure below decides */ }
      if (durableDirectory === cachedDirectory && directoryGeneration === cachedGeneration &&
          stat?.isDirectory() && stat.dev === cachedDirectory.dev && stat.ino === cachedDirectory.ino &&
          (stat.mode & 0o7777) === options.directoryMode) return
    }
    // A recreated directory may reuse the cached device/inode identity.
    const created = asyncMetadata ? yield { op: 'mkdir', path: dir, mode: options.directoryMode } : fs.mkdirSync(dir, { recursive: true, mode: options.directoryMode })
    if (created !== undefined) { durableDirectory = undefined; fileModes.clear(); entries.clear(); directoryGeneration++ }
    const stat = asyncMetadata ? (yield { op: 'stat', path: dir }) as nodeFs.Stats : fs.statSync(dir)
    // Every file in a replaced directory is new to this run.
    if (seenDirectory && (seenDirectory.dev !== stat.dev || seenDirectory.ino !== stat.ino)) entries.clear()
    seenDirectory = { dev: stat.dev, ino: stat.ino }
    if (durableDirectory?.dev === stat.dev && durableDirectory.ino === stat.ino && (stat.mode & 0o7777) === options.directoryMode) return
    durableDirectory = undefined
    const generation = ++directoryGeneration
    if (asyncMetadata) yield { op: 'chmod', path: dir, mode: options.directoryMode }
    else fs.chmodSync(dir, options.directoryMode)
    // Persist a new/replaced journal directory before any acceptance.
    // Publish this identity only after success; a failed sync remains retryable.
    yield* syncDir(options.parentDir, asyncMetadata)
    if (generation === directoryGeneration) durableDirectory = { dev: stat.dev, ino: stat.ino }
  }
  function writeAll(fd: number, bytes: Uint8Array): void {
    const start = testSyncWorkStart()
    try {
      let offset = 0
      while (offset < bytes.length) { const n = fs.writeSync(fd, bytes, offset, bytes.length - offset); if (n <= 0) throw new Error('Short queue write'); offset += n }
    } finally { testSyncWorkEnd(start, 'journal-write') }
  }
  async function writeAllAsync(fd: number, bytes: Uint8Array): Promise<void> {
    let offset = 0
    while (offset < bytes.length) {
      const n = await new Promise<number>((resolve, reject) => {
        fs.write(fd, bytes, offset, bytes.length - offset, null, (error, written) => {
          if (error) reject(error); else resolve(written)
        })
      })
      if (n <= 0) throw new Error('Short queue write')
      offset += n
    }
  }
  function ensureFileMode(path: string, fd: number, stat: nodeFs.Stats): void {
    const previous = fileModes.get(path)
    if (previous?.dev === stat.dev && previous.ino === stat.ino && previous.birthtimeMs === stat.birthtimeMs && (stat.mode & 0o7777) === options.fileMode) return
    fileModes.delete(path)
    fs.fchmodSync(fd, options.fileMode)
    fileModes.set(path, { dev: stat.dev, ino: stat.ino, birthtimeMs: stat.birthtimeMs })
  }
  function* appendSteps(path: string, bytes: Uint8Array, rollback?: AppendRollback): DurableSteps {
    yield* ensureDirSteps()
    const fd = fs.openSync(path, 'a+', options.fileMode)
    // This open may have created the file or be this run's first opening of it.
    opened(path)
    let original: number | undefined
    try {
      // A failed reconciliation still owes the original rollback, not the
      // current file length, which may contain an unaccepted append.
      const stat = fs.fstatSync(fd)
      noteFile(path, stat)
      original = rollback?.pendingRollback ?? stat.size
      ensureFileMode(path, fd, stat)
      if (rollback?.pendingRollback !== undefined) {
        fs.ftruncateSync(fd, rollback.pendingRollback); yield { op: 'fsync', fd, target: 'file' }
        original = rollback.pendingRollback; delete rollback.pendingRollback
      }
      if (original > 0) {
        // Metadata can stay unchanged across a same-size external edit. Check
        // the actual tail on every append, using the descriptor already open.
        const last = Buffer.alloc(1)
        fs.readSync(fd, last, 0, 1, original - 1)
        if (last[0] !== 10) writeAll(fd, Buffer.from('\n'))
      }
      writeAll(fd, bytes)
      yield { op: 'fsync', fd, target: 'file' }
      // Only a successful directory fsync that started after the entry was
      // created, replaced or first opened in this run makes it known durable.
      if (!knownDurable(path)) yield* syncJournalDir()
    } catch (error) {
      if (rollback && original !== undefined) {
        rollback.pendingRollback ??= original
        try { fs.ftruncateSync(fd, rollback.pendingRollback); yield { op: 'fsync', fd, target: 'file' }; delete rollback.pendingRollback } catch { /* next append must reconcile before writing */ }
      }
      throw error
    } finally { try { fs.closeSync(fd) } catch { /* fsync is the durability boundary */ } }
  }
  /** Keep pieces contiguous across snapshot chunks, borrowing contained views.
   * The runner completes each write and all its retries before requesting the
   * next piece, so a bounded rewrite can reuse its own assembly backing store. */
  function* rewritePieces(chunks: readonly Uint8Array[]): Generator<Uint8Array, void, void> {
    const size = options.rewriteChunkBytes ?? Infinity
    let parts: Uint8Array[] = [], length = 0
    let assembly: Buffer | undefined
    const piece = (): Uint8Array => {
      if (parts.length === 1) return parts[0]!
      // Preserve the legacy unchunked/custom-large-piece API without giving
      // its assembled images an oversized reusable backing store.
      if (size > THREAD_MEMORY_REWRITE_CHUNK_BYTES) return Buffer.concat(parts, length)
      const bytes = assembly ??= Buffer.allocUnsafeSlow(length)
      let offset = 0
      for (const part of parts) { bytes.set(part, offset); offset += part.length }
      return bytes.subarray(0, length)
    }
    for (const bytes of chunks) {
      for (let offset = 0; offset < bytes.length;) {
        const end = Math.min(bytes.length, offset + size - length)
        parts.push(bytes.subarray(offset, end)); length += end - offset; offset = end
        if (length === size) {
          const bytes = piece()
          parts = []; length = 0
          yield bytes
        }
      }
    }
    if (length) yield piece()
  }
  function* rewriteSteps(path: string, chunks: readonly Uint8Array[], betweenPieces?: () => Promise<void>): DurableSteps {
    const temp = `${path}.${randomUUID()}.tmp`
    yield* ensureDirSteps(true)
    try {
      const fd = (yield { op: 'open', path: temp, flags: 'wx', mode: options.fileMode }) as number
      try {
        // The umask reduces open's mode. Set the exact mode, as appends do,
        // before any byte, so the final fsync makes it durable before rename.
        yield { op: 'fchmod', fd, mode: options.fileMode }
        const length = chunks.reduce((sum, bytes) => sum + bytes.length, 0)
        let written = 0, unsynced = 0
        for (const piece of rewritePieces(chunks)) {
          yield { op: 'write', fd, bytes: piece }
          written += piece.length; unsynced += piece.length
          // Chunking and periodic sync are independent: queue rewrites keep
          // their final fsync only. Leave an ending boundary to the final
          // fsync, and keep every piece's yield.
          if (options.rewriteChunkBytes !== undefined && options.rewritePeriodicFsync !== false && unsynced >= THREAD_MEMORY_REWRITE_FSYNC_BYTES && written < length) {
            yield { op: 'fsync', fd, target: 'file' }
            unsynced = 0
          }
          if (written < length) yield { op: 'yield', afterYield: betweenPieces }
        }
        yield { op: 'fsync', fd, target: 'file' }
      } finally { yield { op: 'close', fd } }
      // A failed rename may have replaced the entry or left no file, so the
      // path is untracked until its next opening, a creating append's included.
      try { yield { op: 'rename', from: temp, to: path } } catch (error) { entries.delete(path); throw error }
      entries.set(path, { opened: ++tick })
      yield* syncJournalDir(true)
    } finally { try { yield { op: 'unlink', path: temp } } catch { /* rename consumed temp */ } }
  }
  function* reconcileSteps(path: string, j: AppendRollback): DurableSteps {
    if (j.pendingRollback !== undefined) {
      const fd = fs.openSync(path, 'r+')
      opened(path)
      try { fs.ftruncateSync(fd, j.pendingRollback); yield { op: 'fsync', fd, target: 'file' }; delete j.pendingRollback } finally { fs.closeSync(fd) }
    }
  }
  return {
    ensureDir: (): Promise<void> => run(ensureDirSteps()),
    /** Resolves once the bytes and the directory entry are durable. The caller's
     * serialized writer must own `path` and `rollback` until it settles. */
    durableAppend: (path: string, bytes: Uint8Array, rollback?: AppendRollback, scope?: TestSyncWorkScope): Promise<void> => {
      const timer = appendTimer
      return timer ? timedAppend(timer, path, bytes, rollback, scope) : run(appendSteps(path, bytes, rollback), undefined, scope)
    },
    /** Blocking form, only for Thread Memory's read-time quarantine inside its
     * synchronous journal read (start, bring-up, read retry). */
    durableAppendSync: (path: string, bytes: Uint8Array, rollback?: AppendRollback): void => runSync(appendSteps(path, bytes, rollback)),
    reconcileRollback: (path: string, j: AppendRollback, scope?: TestSyncWorkScope): Promise<void> => run(reconcileSteps(path, j), undefined, scope),
    rewrite: (path: string, bytes: Uint8Array, scope?: TestSyncWorkScope): Promise<void> => run(rewriteSteps(path, [bytes]), undefined, scope),
    /** Thread Memory's immutable image snapshot. Keep its buffers unchanged until
     * completion; rewriteChunkBytes bounds each write and yields between pieces.
     * An optional pacer runs after each inter-piece yield, outside sync scopes. */
    rewriteChunks: (path: string, chunks: readonly Uint8Array[], scope?: TestSyncWorkScope, betweenPieces?: () => Promise<void>): Promise<void> => run(rewriteSteps(path, chunks, betweenPieces), undefined, scope),
    /** The caller's read of the file at `path`. A successful open is an opening
     * even if the read then fails, so a failure counts only when it names a
     * step after the open. Any other failure, ENOENT or one naming no syscall
     * (a fixture's) included, records nothing: a path must never be tracked
     * before its creation, and an opening recorded later costs at most one
     * directory fsync. */
    read: (path: string): Buffer => {
      try { const bytes = fs.readFileSync(path); opened(path); return bytes } catch (error) {
        const { code, syscall } = error as NodeJS.ErrnoException
        if (code !== 'ENOENT' && syscall !== undefined && AFTER_OPEN_SYSCALLS.has(syscall)) opened(path)
        throw error
      }
    },
    /** Another module opened the existing file at `path`, such as the seal's read of a queue journal. */
    opened,
    /** `durableUnlinkSync` of a file in this directory. A later file at `path`
     * is new whatever the outcome; a `true` return's directory fsync vouches
     * for every entry opened before the call. */
    unlinkSync: (path: string): boolean => {
      const started = ++tick
      try {
        const removed = durableUnlinkSync(path, fs)
        if (removed) durableBefore = Math.max(durableBefore, started)
        return removed
      } finally { entries.delete(path) }
    },
  }
}
