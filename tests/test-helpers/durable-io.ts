/**
 * Durable-step seams over real files for the shared durable journal.
 *
 * Journal writers wait for the disk with callback `fs.write`, `fs.fsync` and `fs.rename`
 * on the I/O pool; only Thread Memory's read-time quarantine uses the blocking
 * `fsyncSync`/`renameSync`. `durableIo` intercepts both forms, so one fault,
 * record or hold covers whichever form the production code uses, and each
 * recorded step names its form. Rewrite metadata (stat/mkdir/chmod/open/close/
 * unlink) is intercepted in both forms through separate metadata hooks, and the
 * rewrite temp's callback `fchmod` through the same hooks; `fchmodSync`, which
 * only appends use, goes to `base`. Append metadata remains blocking. Other
 * calls go to `base` unchanged.
 *
 * A callback step whose `before` hook returns a promise is held until that
 * promise settles; a rejection fails the step without its syscall. Steps in
 * flight (not held) are counted, so `createFakeClock().settleOn(io)` can make
 * `flush()` wait for the real disk work the code under test started.
 *
 * A seam's `fs`, or an object spread from it, carries a mark. A `durableIo`
 * over a marked base passes its callback steps through uncounted, and reports
 * the base's in-flight and held steps as its own, so a step the inner seam holds
 * never counts as in flight. A base that spreads a seam but replaces a tracked
 * callback must not keep the mark; that step would be counted by neither.
 */
import * as fs from 'node:fs'

export type DurableStepForm = 'callback' | 'sync'
export interface DurableStep {
  op: 'fsync' | 'rename'
  form: DurableStepForm
  /** The synced descriptor's path as opened through this seam, or the rename source. */
  path: string
  fd?: number
  to?: string
}
export const JOURNAL_METADATA_OPS = ['stat', 'mkdir', 'chmod', 'open', 'close', 'unlink'] as const
export interface MetadataStep {
  op: typeof JOURNAL_METADATA_OPS[number] | 'fchmod'; form: DurableStepForm; path: string
  fd?: number; flags?: fs.OpenMode; mode?: fs.Mode
}
export interface ByteWrite {
  op: 'write'; form: DurableStepForm; path: string; fd: number
  bytes: Uint8Array; offset: number; length: number; position: number | null | undefined
}
export interface DurableIoOptions {
  /** Filesystem backend for the real calls. Default `node:fs`. */
  base?: typeof fs
  /** Runs before each step's syscall. Throw to fail the step without it. */
  before?: (step: DurableStep) => void | Promise<void>
  /** Byte-write hooks cover callback rewrites and blocking appends separately
   * from the fsync/rename trace, so existing durability traces stay comparable. */
  beforeWrite?: (write: ByteWrite) => void | Promise<void>
  afterWrite?: (write: ByteWrite, written: number) => void
  beforeMetadata?: (step: MetadataStep) => void | Promise<void>
  /** A returned promise holds delivery of a successful native callback after
   * its real filesystem effect. The completed syscall no longer counts busy. */
  afterMetadata?: (step: MetadataStep, result: unknown) => void | Promise<void>
}
/** What a fake clock waits on: whether a step is in flight, and its next completion. */
export interface DurableIoSettle {
  busy(): boolean
  next(): Promise<void>
}

const SEAM = Symbol('durableIo seam')
interface SeamState extends DurableIoSettle { held(): number }

export function durableIo(options: DurableIoOptions = {}) {
  const base = options.base ?? fs
  const inner = (base as unknown as { [SEAM]?: SeamState })[SEAM]
  const paths = new Map<number, string>(), steps: DurableStep[] = [], metadata: MetadataStep[] = []
  let inflight = 0, held = 0, waiters: Array<() => void> = []
  const settled = () => { inflight--; const wake = waiters; waiters = []; for (const w of wake) w() }
  const pathOf = (fd: number) => paths.get(fd) ?? '<unknown-fd>'
  function before(step: DurableStep | ByteWrite | MetadataStep) {
    if (step.op === 'write') return options.beforeWrite?.(step)
    if (step.op === 'fsync' || step.op === 'rename') { steps.push(step); return options.before?.(step) }
    const operation = step as MetadataStep
    metadata.push(operation); return options.beforeMetadata?.(operation)
  }
  function blocking(step: DurableStep | ByteWrite | MetadataStep, perform: () => void): void {
    const hold = before(step)
    if (hold instanceof Promise) throw new Error(`durableIo: a blocking ${step.op} cannot be held`)
    perform()
  }
  function callback(step: DurableStep | ByteWrite | MetadataStep, perform: (done: (error: NodeJS.ErrnoException | null) => void) => void, cb: (error: NodeJS.ErrnoException | null) => void, after?: () => void | Promise<void>): void {
    const complete = (error: NodeJS.ErrnoException | null) => {
      if (error) { cb(error); return }
      let hold: void | Promise<void>
      try { hold = after?.() } catch (failure) { cb(failure as NodeJS.ErrnoException); return }
      if (!(hold instanceof Promise)) { cb(null); return }
      held++
      hold.then(() => { held--; cb(null) }, failure => { held--; cb(failure as NodeJS.ErrnoException) })
    }
    const start = () => {
      if (inner) { perform(complete); return }
      inflight++
      try { perform(error => { settled(); complete(error) }) }
      catch (error) { settled(); throw error }
    }
    // Real callbacks never run synchronously; neither does an injected failure.
    const fail = (error: unknown) => { inflight++; setImmediate(() => { settled(); cb(error as NodeJS.ErrnoException) }) }
    let hold: void | Promise<void>
    try { hold = before(step) } catch (error) { fail(error); return }
    if (!(hold instanceof Promise)) { start(); return }
    held++
    hold.then(() => { held--; start() }, error => { held--; fail(error) })
  }
  const busy = () => inflight > 0 || inner?.busy() === true
  const next = () => {
    const own = new Promise<void>(resolve => { waiters.push(resolve) })
    return inner ? Promise.race([own, inner.next()]) : own
  }
  const state: SeamState = { busy, next, held: () => held + (inner?.held() ?? 0) }
  function metadataStep(op: typeof JOURNAL_METADATA_OPS[number], form: DurableStepForm, args: unknown[]): MetadataStep {
    return { op, form, path: op === 'close' ? pathOf(args[0] as number) : String(args[0]),
      ...(op === 'close' ? { fd: args[0] as number } : {}),
      ...(op === 'open' ? { flags: args[1] as fs.OpenMode, mode: args[2] as fs.Mode | undefined } : {}),
      ...(op === 'mkdir' ? { mode: (args[1] as fs.MakeDirectoryOptions | undefined)?.mode } : {}),
      ...(op === 'chmod' ? { mode: args[1] as fs.Mode } : {}) }
  }
  function completedMetadata(step: MetadataStep, result: unknown) {
    if (step.op === 'open') paths.set(result as number, step.path)
    if (step.op === 'close') paths.delete(step.fd!)
    return options.afterMetadata?.(step, result)
  }
  const metadataMethods = Object.fromEntries(JOURNAL_METADATA_OPS.flatMap(op => [
    [`${op}Sync`, (...args: unknown[]) => {
      const step = metadataStep(op, 'sync', args)
      let result: unknown
      blocking(step, () => {
        result = Reflect.apply(Reflect.get(base, `${op}Sync`), base, args)
        if (completedMetadata(step, result) instanceof Promise) throw new Error(`durableIo: a blocking ${op} completion cannot be held`)
      })
      return result
    }],
    [op, (...given: unknown[]) => {
      const args = given.slice(0, -1), cb = given.at(-1) as (error: NodeJS.ErrnoException | null, value?: unknown) => void
      const step = metadataStep(op, 'callback', args)
      let result: unknown
      callback(step, done => Reflect.apply(Reflect.get(base, op), base, [...args, (error: NodeJS.ErrnoException | null, value: unknown) => {
        result = value
        done(error)
      }]), error => cb(error, result), () => completedMetadata(step, result))
    }],
  ]))
  const seam = {
    ...base,
    [SEAM]: state,
    ...metadataMethods,
    writeSync(fd: number, bytes: Uint8Array, offset: number, length: number, position?: number | null) {
      const step: ByteWrite = { op: 'write', form: 'sync', path: pathOf(fd), fd, bytes, offset, length, position }
      let written = 0
      blocking(step, () => { written = base.writeSync(fd, bytes, offset, length, position); options.afterWrite?.(step, written) })
      return written
    },
    write(fd: number, bytes: Uint8Array, offset: number, length: number, position: number | null,
      cb: (error: NodeJS.ErrnoException | null, written: number, buffer: Uint8Array) => void) {
      const step: ByteWrite = { op: 'write', form: 'callback', path: pathOf(fd), fd, bytes, offset, length, position }
      let written = 0
      callback(step, done => base.write(fd, bytes, offset, length, position, (error, n) => {
        written = n
        if (!error) {
          try { options.afterWrite?.(step, n) } catch (failure) { done(failure as NodeJS.ErrnoException); return }
        }
        done(error)
      }), error => cb(error, written, bytes))
    },
    fchmod(fd: number, mode: fs.Mode, cb: (error: NodeJS.ErrnoException | null) => void) {
      const step: MetadataStep = { op: 'fchmod', form: 'callback', path: pathOf(fd), fd, mode }
      callback(step, done => base.fchmod(fd, mode, done), cb, () => completedMetadata(step, undefined))
    },
    fsyncSync(fd: number) { blocking({ op: 'fsync', form: 'sync', path: pathOf(fd), fd }, () => base.fsyncSync(fd)) },
    renameSync(from: fs.PathLike, to: fs.PathLike) { blocking({ op: 'rename', form: 'sync', path: String(from), to: String(to) }, () => base.renameSync(from, to)) },
    fsync(fd: number, cb: (error: NodeJS.ErrnoException | null) => void) {
      callback({ op: 'fsync', form: 'callback', path: pathOf(fd), fd }, done => base.fsync(fd, done), cb)
    },
    rename(from: fs.PathLike, to: fs.PathLike, cb: (error: NodeJS.ErrnoException | null) => void) {
      callback({ op: 'rename', form: 'callback', path: String(from), to: String(to) }, done => base.rename(from, to, done), cb)
    },
  } as unknown as typeof fs
  return {
    fs: seam,
    /** Every durable step in call order, held and failed ones included. */
    steps,
    /** Metadata operations, including form, original flags/mode and failed/held calls. */
    metadata,
    /** Open descriptors' paths, as opened through this seam. */
    paths,
    busy,
    /** Callback steps waiting on a `before` hold, a marked base's included. */
    held: state.held,
    next,
    /** Resolves once no step is in flight; held steps do not count. */
    async idle(): Promise<void> { while (busy()) await next() },
  }
}
export type DurableIo = ReturnType<typeof durableIo>

/** Real files whose file syncs (never directory syncs) fail, in either form, while `when()` holds. */
export function failFileSyncs(when: () => boolean, message: string, base?: typeof fs): typeof fs {
  return durableIo({ base, before(step) {
    if (step.op === 'fsync' && when() && fs.fstatSync(step.fd!).isFile()) throw new Error(message)
  } }).fs
}

/** A gate a `before` hook can return: the step waits until `release()` or `fail(error)`. */
export function heldStep() {
  let release!: () => void, fail!: (error: unknown) => void
  const promise = new Promise<void>((resolve, reject) => { release = resolve; fail = reject })
  promise.catch(() => {})
  return { promise, release, fail }
}

/** A seam holding the first callback fsync whose path `match` accepts while `state.armed`
 * (armed unless `armed: false`); every other step runs. `reached()` resolves once it is held. */
export function holdFirstSync(match: (path: string) => boolean, options: { armed?: boolean; base?: typeof fs } = {}) {
  const gate = heldStep(), state = { armed: options.armed ?? true, path: '' }, reached = Promise.withResolvers<void>()
  const io = durableIo({ base: options.base, before(step) {
    if (!state.armed || step.op !== 'fsync' || !match(step.path)) return
    state.armed = false; state.path = step.path; reached.resolve()
    return gate.promise
  } })
  return { io, gate, state, reached: () => reached.promise }
}

/** Hold one rewrite byte write independently of kernel speed. Both write forms
 * record their pending lifetime: a blocking write completes before the caller
 * can run other event-loop work; a callback write stays pending until release.
 * No sleep, busy loop, or change to the real fsync/rename behavior is needed. */
export function holdFirstRewriteWrite(match: (path: string) => boolean, options: { armed?: boolean; base?: typeof fs } = {}) {
  const gate = heldStep(), reached = Promise.withResolvers<void>()
  const state = { armed: options.armed ?? true }
  const writes: Array<{ path: string; requested: number; completed: boolean }> = []
  const selected = new WeakMap<ByteWrite, typeof writes[number]>()
  const io = durableIo({ base: options.base, beforeWrite(write) {
    if (!match(write.path)) return
    const entry = { path: write.path, requested: write.length, completed: false }
    writes.push(entry); selected.set(write, entry)
    if (!state.armed) return
    state.armed = false; reached.resolve()
    // A blocking write cannot suspend its caller; record its actual lifetime
    // so the pre-fix implementation fails the same pending-write assertion.
    if (write.form === 'callback') return gate.promise
  }, afterWrite(write) {
    const entry = selected.get(write)
    if (entry) entry.completed = true
  } })
  return { fs: io.fs, io, gate, state, writes, reached: () => reached.promise }
}
