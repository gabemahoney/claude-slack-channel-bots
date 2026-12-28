#!/usr/bin/env bun
import { parseAdPins, checkLatestAd, compareBaseAdRecord, formatAdCheckError, adCredentialFailureReason, createAdBaseReadError, adBaseReadFailureReason, fetchReleasedAd, SECRET_MIN_LENGTH, AD_BASE_RECORD_MAX_BYTES, AD_BASE_RECORD_PATH, type AdPins, type AdCheckError, type AdFetch, type AdBaseRecordRead } from './lib/ad-latest.ts'
export type { AdBaseRecordRead } from './lib/ad-latest.ts'
export { SECRET_MIN_LENGTH } from './lib/ad-latest.ts'
/**
 * scripts/ci-run.ts — the `/ci` host runner: it runs the integration scripts
 * in up to six capped, isolated shards from one pinned image, admitted under
 * the host's memory, disk and CPU lines, and merges the shards' results into
 * one verdict.
 *
 * Usage:  bun scripts/ci-run.ts <RUN_ID> [the /ci arguments]...
 *
 * Import safety. Importing this file runs nothing: no process,
 * no file read or write, no lock, no signal handler. Its top level holds only
 * imports, declarations and exports; there is no top-level call, `new` or
 * `await` outside the one entry block at the very end of the file, which acts
 * only when the file is run as the main module. Every input and side effect
 * goes through one injected dependency object, `RunnerDeps`, whose real
 * bindings are built only by `createRealRunnerDeps`, which only that entry
 * block calls. Component tests drive every branch in process through fakes;
 * there is no test-only option or environment variable. At run time the file
 * loads only `node:` built-ins, `bun` and `bun:ffi`, so all of the runner's
 * code lives in this one file, and the verdict reader (`scripts/ci-verdict.ts`)
 * imports the shared rules from it.
 *
 * Section map: related helpers stay together in the following regions.
 *
 * 1. entry and dependencies
 * 2. constants
 * 3. data model
 * 4. shared rules
 * 5. file formats
 * 6. docker layer
 * 7. validation
 * 8. scheduling
 * 9. lock, reservations and sweep
 * 10. admission readings and fit
 * 11. memory guard
 * 12. images
 * 13. shard containers
 * 14. outcomes, verdict and results
 * 15. integrity and secret-scan
 * 16. faults
 * 17. run lifecycle
 * 18. main entry
 *
 * Not in `package.json` `files`: never shipped.
 *
 * SPDX-License-Identifier: MIT
 */

import { codexAuthEvidence, codexConsumers, codexFailureSnapshotLine, unsafeCodexEvidencePath } from './codex-auth-evidence.ts'
import type { CodexBridgeFailureSite } from './codex-login.ts'
export { codexAuthEvidence, codexAuthRecords, verifyCodexAuth } from './codex-auth-evidence.ts'
import { readStrictNames, UNSAFE_ENTRY_REASON, refuseLoginInBuildInputs, CODEX_LOGIN_RECOVERY, codexLoginPids, serveCodexLogin, type LoginBridge, CODEX_VERSION, acquireCodexLogin, realCodexLoginDeps, isCodexScript, assertNoCodexLoginContainers, codexLoginContainerListArgs, CODEX_LOGIN_CONTAINER_LABEL, CODEX_LOGIN_LOCK_WAIT_MS, CODEX_LOGIN_TARGET, CODEX_EXTRA_MEMORY_BYTES, CODEX_HOST_CONFIG_KEYS_ENV, decodeCodexHostConfigKeys, type CodexLoginDeps, type CodexLoginLease } from './codex-login.ts'
export { CODEX_LOGIN_SCRIPTS, CODEX_LOGIN_LOCK_WAIT_MS } from './codex-login.ts'
import { isDockerInspectCommand, safeDockerInspect } from './safe-docker-inspect.ts'
import { nonReclaimableMemoryBytes, type NonReclaimableMemoryReading } from './non-reclaimable-memory.ts'
export { nonReclaimableMemoryBytes } from './non-reclaimable-memory.ts'
import { randomBytes as cryptoRandomBytes } from 'node:crypto'
import { readFileSync, readlinkSync, realpathSync, statfsSync, writeSync } from 'node:fs'
import { retainedPack } from '../ci-live/lib/retained-pack.ts'
import { admitPair, requirePair, type PairBinding } from '../ci-live/lib/release-pair.ts'
import { privateText } from '../ci-live/lib/guided-files.ts'
import { fsyncSync as syncReleaseRecord } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
// file writes: whole-file replacement and the runner log.
import { renameSync, rmSync, writeFileSync } from 'node:fs'
// step 1: the run directory, created exclusively, mode 0700.
import { chmodSync, mkdirSync, mkdtempSync } from 'node:fs'
// secret-scan: a walk that never follows a link, and each file read
// in chunks through a descriptor opened without following a link. Aliased so
// another lane's own `node:fs` import of the same names cannot collide.
import {
  closeSync as closeScannedFile,
  constants as scanFsConstants,
  fstatSync as statScannedFile,
  openSync as openScannedFile,
  readSync as readScannedFile,
} from 'node:fs'
// evidence reader: listings and entry types that never follow a
// link. Aliased so another lane's own `node:fs` import cannot collide.
import { lstatSync as lstatEvidenceEntry } from 'node:fs'
// admission lock: the account's home, the lock file's descriptor and its holder record.
import { closeSync, constants as fsConstants, fchmodSync, ftruncateSync, openSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
// reservations: the remover. The reader's listing and type check use
// `lstatSync` and `readdirSync`, imported once by worktree reader (section 7).
import { unlinkSync } from 'node:fs'
// /ci-live lock read: read-only, non-blocking, fstat'd, bounded, always closed.
// Aliased so that no other lane's import of the same names from node:fs collides with these bindings.
import {
  closeSync as closeCiLiveLock,
  constants as ciLiveLockFsConstants,
  fstatSync as fstatCiLiveLock,
  openSync as openCiLiveLock,
  readSync as readCiLiveLock,
} from 'node:fs'
// results-directory listing: entries and sizes by lstat, no link followed.
// Aliased so that no other lane's import of the same names from node:fs collides with these bindings.
import { lstatSync as lstatResultsEntry, readdirSync as listResultsDir } from 'node:fs'
// package: the tarball's SHA-256, and its directory entry read without
// following a link. Aliased so another lane's own imports cannot collide.
import { createHash as createPackageHash } from 'node:crypto'
import { packDirectory, packedTarballName, withPackedTarball } from './codex-login.ts'
export { packedTarballName }
// run-directory modes for `results.json`: entries read without
// following a link. Aliased so another lane's own imports cannot collide.
import { lstatSync as lstatRunDirEntry } from 'node:fs'

// ---------------------------------------------------------------------------
// 1. Entry and dependencies
// ---------------------------------------------------------------------------
//
// The injected-dependency interface and the one factory that
// builds its real bindings. Two inputs lists have no member of their
// own, by design:
//
// - The run directory and the system temp directory are derived from the
//   injected environment (`RunnerDeps.env`) by the run-directory path rule
// (section 4, ): `$TMPDIR` when set and not empty, else `/tmp`. A test
//   injects them by setting `TMPDIR` in the environment it passes.
// - The account's home is derived from the password file's text
// (`RunnerDeps.readPasswordFile`) by rule, never from
//   `$HOME`, `os.homedir()` or `os.userInfo()`.

/** A dependency's answer: its value, or a failure with its error on one line. */
export type DepRead<T> =
  | {
      readonly ok: true
      readonly value: T
    }
  | {
      readonly ok: false
      readonly error: string
      readonly code?: string
    }

/** A `/proc` read for one PID: its value, the PID gone, or another failure on one line. */
export type ProcRead<T> =
  | {
      readonly kind: 'value'
      readonly value: T
    }
  | {
      readonly kind: 'gone'
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }

/** One child process to start. */
export interface SpawnRequest {
  readonly maxOutputBytes?: number
  readonly timeoutMs?: number
  /** The program and its arguments; `argv[0]` is looked up on the environment's `PATH`. */
  readonly argv: readonly string[]
  /** The child's whole environment: nothing else reaches it. */
  readonly env: Readonly<Record<string, string>>
  /** The child's working directory. */
  readonly cwd: string
  /** Start the child in a new process group of its own, apart from the runner's. */
  readonly ownProcessGroup: boolean
  /** Text written to the child's standard input, then closed; none when absent. */
  readonly stdin?: string
  /** Receives each line of standard output and standard error as it arrives, without its line feed (build output). */
  readonly onOutputLine?: (line: string) => void
}

/** How a child ended. */
export interface SpawnResult {
  /** Its exit status; 128 + the signal number when a signal ended it; 127 when it could not be started. */
  readonly exitCode: number
  /** Its standard output as bytes, binary-safe (a `docker cp` archive). */
  readonly stdout: Uint8Array
  /** Its standard error as text; for a child that could not be started, why. */
  readonly stderr: string
}

/** A started child: signal it through `RunnerDeps.sendSignal`, await `result`. */
export interface SpawnedChild {
  /** Its PID; null when it could not be started. */
  readonly pid: number | null
  /** Its process group when it was started in its own (equal to its PID); null otherwise. */
  readonly processGroup: number | null
  /** Settles when the child has ended and its output is read; never rejects. */
  readonly result: Promise<SpawnResult>
}

/** Starts one child process. */
export type SpawnFn = (request: SpawnRequest) => SpawnedChild

/** The clock and timers. A `createFakeClock()` value satisfies it with no cast. */
export interface RunnerClock {
  /** Current time in epoch milliseconds. */
  now(): number
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

/** The volume holding a path. */
export interface VolumeReading {
  /** The mount point of the volume holding the path. */
  readonly mountPoint: string
  /** Its size minus its free bytes. */
  readonly usedBytes: number
  /** The bytes available to the runner. */
  readonly availableBytes: number
}

/** The signals the runner traps. */
export type TrappedSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP'

/** The signals the runner sends: SIGKILL to a build's process group; SIGTERM, then SIGKILL, by the reader's stop verb. */
export type SentSignal = 'SIGTERM' | 'SIGKILL'

/** Where a signal goes: one PID, or every process of one process group. */
export type SignalTarget =
  | {
      readonly kind: 'pid'
      readonly pid: number
    }
  | {
      readonly kind: 'group'
      readonly processGroup: number
    }

/** What sending a signal found: delivered, no such process, or a process the runner may not signal. */
export type SignalOutcome = 'delivered' | 'no-such-process' | 'not-permitted'

/**
 * Every input and side effect of the runner, one member per
 * line. Only `createRealRunnerDeps` binds the real ones.
 */
export interface RunnerDeps {
  /** R116's exact retained pack; absent for every ordinary /ci invocation. */
  readonly retainedPackage?: { path: string; sha256: string }
  readonly fetchAd: AdFetch
  readonly readAdBaseRecord: (imageId: string) => Promise<AdBaseRecordRead>
  readonly codexLogin?: CodexLoginDeps
  readonly serveCodexLogin?: typeof serveCodexLogin
  /** Same-process collab1 export guard. Never include these inputs in evidence. */
  readonly retainCodexSecrets?: (values: readonly string[]) => void
  /** Only a script failed, and the login close and final scans succeeded. */
  readonly onCodexTestFailure?: () => void
  /** Starts a child process (docker, git, npm, gh, the base-build step) with its own environment and process group. */
  readonly spawn: SpawnFn
  /** The runner's own environment; children get it through the child-environment rule. */
  readonly env: Readonly<Record<string, string | undefined>>
  /** The runner's PID. */
  readonly pid: number
  /** The runner's user ID. */
  readonly uid: number
  /** The worktree root: by default, the tree that holds this file. */
  readonly worktreeRoot: string
  /** The admission lock's directory. Tests set it; the real binding leaves it unset and the run lifecycle binds it at step 6 from reservation management's account-home rule. */
  readonly lockDir?: string
  /** The password file's text (`/etc/passwd` in the real binding), or a failure. */
  readonly readPasswordFile: () => DepRead<string>
  /** One file of one cgroup, by its path below the cgroup-namespace root as `/proc/<pid>/cgroup` gives it (`/` for the root itself); one read per file. */
  readonly readCgroupFile: (cgroupPath: string, fileName: string) => DepRead<string>
  /** Raw `/proc/self/cgroup`; optional for constructed namespace-root dependencies. */
  readonly readSelfCgroup?: () => DepRead<string>
  /** Lazy pod directory owned by this runner binding and shared by all its memory readers. */
  readonly readPodCgroupPath?: () => ReadingResult<string>
  /** A PID's command line as its argument list. */
  readonly readProcCmdline: (pid: number) => ProcRead<readonly string[]>
  /** A PID's working-directory link. */
  readonly readProcCwd: (pid: number) => ProcRead<string>
  /** A PID's cgroup membership line (`0::<path>`). */
  readonly readProcCgroup: (pid: number) => ProcRead<string>
  /** The volume holding a path: its mount point, used and available bytes. */
  readonly readVolume: (path: string) => DepRead<VolumeReading>
  /** The clock and timers. */
  readonly clock: RunnerClock
  /** `count` random bytes (each shard's canary). */
  readonly randomBytes: (count: number) => Uint8Array
  /** Sends a signal to a PID or to a whole process group. */
  readonly sendSignal: (target: SignalTarget, signal: SentSignal) => SignalOutcome
  /** Registers a handler for SIGINT, SIGTERM or SIGHUP; answers its remover. Only the run lifecycle's traps call it. */
  readonly onSignal: (signal: TrappedSignal, handler: (signal: TrappedSignal) => void) => () => void
  /** Whether a PID is a live process. */
  readonly isPidAlive: (pid: number) => boolean
  /** Writes text to standard error, so main can be driven in process. */
  readonly writeStderr: (text: string) => void
}

/** The cgroup-namespace root in the real binding. */
const REAL_CGROUP_ROOT = '/sys/fs/cgroup'
/** The password file in the real binding; reservation management's refusal names it. */
export const REAL_PASSWORD_FILE = '/etc/passwd'
/** The `/proc` root in the real binding. */
const REAL_PROC_ROOT = '/proc'
/** The runner's own mount table in the real binding, read for a volume's mount point. */
const REAL_MOUNTINFO_FILE = '/proc/self/mountinfo'
/** The exit status `SpawnResult` gives a child that could not be started (its PID null), as a shell gives one it cannot find; the spawn recorder imitates it. */
export const SPAWN_FAILED_EXIT_STATUS = 127
/** The cgroup v2 membership line's prefix in `/proc/<pid>/cgroup`. */
const CGROUP_V2_LINE_PREFIX = '0::'

/**
 * Builds the real bindings from `node:` built-ins and `bun`. Called only by
 * the main-module entry block (section 18); never at import.
 */
export function createRealRunnerDeps(): RunnerDeps {
  const uid = process.getuid?.()
  if (uid === undefined) throw new Error('ci-run: this platform gives no user ID')
  return createPodCgroupBinding<RunnerDeps>({
    fetchAd: fetchReleasedAd,
    readAdBaseRecord: imageId => readRealAdBaseRecord(imageId),
    spawn: safeRunnerSpawn,
    codexLogin: realCodexLoginDeps(path => {
      const opened = openLockFile(path)
      if (!opened.ok) throw new Error('Codex login lock unavailable')
      return opened.value
    }),
    env: { ...process.env },
    pid: process.pid,
    uid,
    worktreeRoot: resolve(import.meta.dir, '..'),
    readPasswordFile: () => readTextFile(REAL_PASSWORD_FILE),
    readCgroupFile: readRealCgroupFile,
    readSelfCgroup: () => readTextFile(join(REAL_PROC_ROOT, 'self', 'cgroup')),
    readProcCmdline: (pid) => readProc(pid, 'cmdline', cmdlineArguments),
    readProcCwd: (pid) => readProcLink(pid, 'cwd'),
    readProcCgroup: (pid) => readProcCgroupLine(pid),
    readVolume: readRealVolume,
    clock: {
      now: () => Date.now(),
      setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    randomBytes: (count) => cryptoRandomBytes(count),
    sendSignal: sendRealSignal,
    onSignal: (signal, handler) => {
      const listener = (): void => handler(signal)
      process.on(signal, listener)
      return () => {
        process.off(signal, listener)
      }
    },
    isPidAlive: isRealPidAlive,
    writeStderr: (text) => {
      writeSync(2, text)
    },
  })
}

/** Real inspection crosses the sanitizer before selecting runner fields. */
export function safeRunnerSpawn(request: SpawnRequest): SpawnedChild {
  if (!isDockerInspectCommand(request.argv)) return spawnChild(request)
  const index = request.argv.indexOf('--format')
  const format = index < 0 ? undefined : request.argv[index + 1]
  if (![CONTAINER_STATE_FORMAT, CONTAINER_INSPECTION_FORMAT, CODEX_INSPECTION_FORMAT, IMAGE_INSPECT_FORMAT].includes(format ?? '')) {
    return dockerNotStarted('Unsupported safe Docker inspection projection')
  }
  const argv = request.argv.filter((_, n) => n !== index && n !== index + 1)
  return { pid: null, processGroup: null, result: (async () => {
    const result = await safeDockerInspect(argv, { cwd: request.cwd, env: request.env })
    if (result.code !== 0) return { exitCode: result.code, stdout: new Uint8Array(), stderr: result.stderr }
    try {
      const rows = JSON.parse(result.text) as {
        Id: string; Name: string; Image: string; RepoTags: string[] | null;
        Config?: { Labels?: DockerLabels | null };
        State?: { Status: string; Running: boolean; Pid: number; OOMKilled: boolean; ExitCode: number };
        HostConfig?: { Tmpfs?: unknown; Ulimits?: unknown; Memory: number; MemorySwap: number; PidsLimit: number | null; NanoCpus: number;
          NetworkMode: string; PidMode: string; IpcMode: string; Privileged: boolean; AutoRemove: boolean };
        Mounts?: { Source: string; Destination: string; RW: boolean }[];
      }[]
      const selected = rows.map(row => {
        const state = row.State, host = row.HostConfig, config = row.Config ?? {}
        if (format === IMAGE_INSPECT_FORMAT) return { id: row.Id, tags: row.RepoTags, labels: config.Labels ?? null }
        if (format === CONTAINER_STATE_FORMAT) return { id: row.Id, name: row.Name, status: state?.Status, running: state?.Running,
          pid: state?.Pid, oomKilled: state?.OOMKilled, exitCode: state?.ExitCode, memoryBytes: host?.Memory, labels: config.Labels }
        return { name: row.Name, imageId: row.Image, mounts: (row.Mounts ?? []).map((mount) => ({ source: mount.Source, target: mount.Destination, rw: mount.RW })),
          ...(format === CODEX_INSPECTION_FORMAT ? { tmpfs: host?.Tmpfs, ulimits: host?.Ulimits } : {}),
          networkMode: host?.NetworkMode, pidMode: host?.PidMode, ipcMode: host?.IpcMode, privileged: host?.Privileged,
          memoryBytes: host?.Memory, memorySwapBytes: host?.MemorySwap, pidsLimit: host?.PidsLimit, nanoCpus: host?.NanoCpus,
          labels: config.Labels, autoRemove: host?.AutoRemove }
      })
      return { exitCode: 0, stdout: new TextEncoder().encode(selected.map(row => JSON.stringify(row)).join('\n') + '\n'), stderr: '' }
    } catch { return { exitCode: 1, stdout: new Uint8Array(), stderr: 'Safe Docker inspection could not be projected' } }
  })() }
}

export interface AdBaseRecordReaderDeps {
  readonly spawn: SpawnFn
  readonly env: ChildEnvironmentSource
  readonly worktreeRoot: string
}
/** Bounded file read from a previously inspected immutable base. No mounts or container environment overrides. */
export async function readRealAdBaseRecord(imageId: string, deps?: AdBaseRecordReaderDeps): Promise<AdBaseRecordRead> {
  const fail = (cause: unknown, exitCode?: number, operation: 'record-read' | 'record-cleanup' = 'record-read'): AdBaseRecordRead =>
    ({ ok: false, error: createAdBaseReadError({ image: imageId, operation, cause, exitCode }) })
  if (!/^sha256:[0-9a-f]{64}$/.test(imageId)) return { ok: false, error: createAdBaseReadError({ image: '', operation: 'record-read', cause: 'invalid immutable base image ID' }) }
  const spawn = deps?.spawn ?? safeRunnerSpawn
  const name = `cscb-ad-record-${cryptoRandomBytes(12).toString('hex')}`
  const common = { env: childEnvironment(deps?.env ?? process.env), cwd: deps?.worktreeRoot ?? resolve(import.meta.dir, '..'), ownProcessGroup: true, maxOutputBytes: AD_BASE_RECORD_MAX_BYTES, timeoutMs: 20_000 }
  let read: AdBaseRecordRead
  try {
    const result = await spawn({ ...common, argv: ['docker', 'run', '--rm', '--name', name, '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--entrypoint', '/usr/bin/cat', imageId, AD_BASE_RECORD_PATH] }).result
    read = result.stdout.length > AD_BASE_RECORD_MAX_BYTES ? fail(`base record exceeds ${AD_BASE_RECORD_MAX_BYTES}-byte limit`, result.exitCode)
      : result.exitCode !== 0 || result.stderr !== '' ? fail(result.stderr || `docker run exited ${result.exitCode} with no error output`, result.exitCode)
      : { ok: true, bytes: result.stdout }
  } catch (cause) { read = fail(cause) }
  try { await spawn({ ...common, timeoutMs: 5000, argv: ['docker', 'rm', '--force', name] }).result }
  catch (cause) { if (read.ok) return fail(cause, undefined, 'record-cleanup') }
  return read
}

/** A thrown value's message on one line. */
function dependencyErrorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

/** A thrown value's errno code, when it has one. */
function errnoCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

/** A file's whole text, or a failure. */
function readTextFile(path: string): DepRead<string> {
  try {
    return { ok: true, value: readFileSync(path, 'utf-8') }
  } catch (err) {
    return { ok: false, error: dependencyErrorText(err), code: errnoCode(err) }
  }
}

/** A cgroup path below the namespace root that stays below it: absolute, with no `.` or `..` segment. */
function isContainedCgroupPath(cgroupPath: string): boolean {
  return cgroupPath.startsWith('/') && !cgroupPath.split('/').some((segment) => segment === '.' || segment === '..')
}

function readRealCgroupFile(cgroupPath: string, fileName: string): DepRead<string> {
  if (!isContainedCgroupPath(cgroupPath)) return { ok: false, error: `not a cgroup path below the namespace root: ${cgroupPath}` }
  if (fileName === '' || fileName.includes('/') || fileName === '.' || fileName === '..') {
    return { ok: false, error: `not a cgroup file name: ${fileName}` }
  }
  return readTextFile(join(REAL_CGROUP_ROOT, cgroupPath, fileName))
}

/** Whether a value can name a process: a whole number above 0. */
function isProcessId(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0
}

/** A failed `/proc` read: gone when the PID's entry no longer exists. */
function procFailure<T>(err: unknown): ProcRead<T> {
  const code = errnoCode(err)
  if (code === 'ENOENT' || code === 'ESRCH') return { kind: 'gone' }
  return { kind: 'unreadable', error: dependencyErrorText(err) }
}

function readProc<T>(pid: number, entry: string, parse: (raw: string) => T): ProcRead<T> {
  if (!isProcessId(pid)) return { kind: 'unreadable', error: `not a PID: ${pid}` }
  try {
    return { kind: 'value', value: parse(readFileSync(join(REAL_PROC_ROOT, String(pid), entry), 'utf-8')) }
  } catch (err) {
    return procFailure(err)
  }
}

/** `/proc/<pid>/cmdline`'s NUL-terminated arguments as a list; empty for a process with none (a zombie). */
function cmdlineArguments(raw: string): readonly string[] {
  if (raw === '') return []
  const parts = raw.split('\0')
  return raw.endsWith('\0') ? parts.slice(0, -1) : parts
}

function readProcLink(pid: number, entry: string): ProcRead<string> {
  if (!isProcessId(pid)) return { kind: 'unreadable', error: `not a PID: ${pid}` }
  try {
    return { kind: 'value', value: readlinkSync(join(REAL_PROC_ROOT, String(pid), entry)) }
  } catch (err) {
    return procFailure(err)
  }
}

function readProcCgroupLine(pid: number): ProcRead<string> {
  const read = readProc(pid, 'cgroup', (raw) => raw.split('\n').find((line) => line.startsWith(CGROUP_V2_LINE_PREFIX)))
  if (read.kind !== 'value') return read
  if (read.value === undefined) return { kind: 'unreadable', error: `no cgroup v2 line for PID ${pid}` }
  return { kind: 'value', value: read.value }
}

/** A mountinfo field with its octal escapes (`\040` for a space) decoded. */
function unescapeMountField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_match, octal: string) => String.fromCharCode(parseInt(octal, 8)))
}

/** The mount point holding `path` (a resolved absolute path): the longest mountinfo mount point that contains it, the last mounted on a tie. */
function mountPointOf(path: string, mountinfo: string): string {
  let best = '/'
  for (const line of mountinfo.split('\n')) {
    const field = line.split(' ')[4]
    if (field === undefined) continue
    const mountPoint = unescapeMountField(field)
    const contains = mountPoint === '/' || path === mountPoint || path.startsWith(`${mountPoint}/`)
    if (contains && mountPoint.length >= best.length) best = mountPoint
  }
  return best
}

function readRealVolume(path: string): DepRead<VolumeReading> {
  try {
    const target = realpathSync(path)
    const stats = statfsSync(target)
    return {
      ok: true,
      value: {
        mountPoint: mountPointOf(target, readFileSync(REAL_MOUNTINFO_FILE, 'utf-8')),
        usedBytes: (stats.blocks - stats.bfree) * stats.bsize,
        availableBytes: stats.bavail * stats.bsize,
      },
    }
  } catch (err) {
    return { ok: false, error: dependencyErrorText(err) }
  }
}

function sendRealSignal(target: SignalTarget, signal: SentSignal): SignalOutcome {
  const id = target.kind === 'pid' ? target.pid : target.processGroup
  // Never 0 or a negative ID: those reach the runner's own group or every process.
  if (!isProcessId(id)) return 'no-such-process'
  try {
    process.kill(target.kind === 'pid' ? id : -id, signal)
    return 'delivered'
  } catch (err) {
    return errnoCode(err) === 'EPERM' ? 'not-permitted' : 'no-such-process'
  }
}

function isRealPidAlive(pid: number): boolean {
  if (!isProcessId(pid)) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: the process exists, as another user's.
    return errnoCode(err) === 'EPERM'
  }
}

/** A child stream's bytes as read, and why its reading stopped early (null when it was read to its end). */
interface CollectedStream {
  readonly bytes: Uint8Array
  readonly readError: string | null
}

/** Hands one line to the output sink; a sink that throws loses that line only, and the stream keeps draining. */
function deliverLine(onLine: (line: string) => void, line: string): void {
  try {
    onLine(line)
  } catch {
    // The sink's own failure is not the child's: drop the line, keep reading.
  }
}

/**
 * Reads a child's stream to its end as bytes, handing each complete text line
 * to `onLine` as it arrives. Never rejects: a throwing `onLine` costs only its
 * line and the stream keeps draining, so the child never blocks on a full
 * pipe; a read error ends the read, cancels the stream so the pipe closes, and
 * answers the bytes read so far with the error on one line.
 */
async function collectStream(stream: ReadableStream<Uint8Array>, onLine?: (line: string) => void, maxBytes = Infinity, abort?: () => void): Promise<CollectedStream> {
  const chunks: Uint8Array[] = []
  const decoder = new TextDecoder()
  let pending = '', size = 0
  let readError: string | null = null
  const reader = stream.getReader()
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      const room = maxBytes + 1 - size
      chunks.push(next.value.subarray(0, Math.max(0, room)))
      size += next.value.length
      if (size > maxBytes) { readError = 'output bound exceeded'; abort?.(); await reader.cancel().catch(() => undefined); break }
      if (onLine === undefined) continue
      const lines = (pending + decoder.decode(next.value, { stream: true })).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) deliverLine(onLine, line)
    }
  } catch (err) {
    readError = dependencyErrorText(err)
    await reader.cancel().catch(() => undefined)
  }
  if (onLine !== undefined) {
    const rest = pending + decoder.decode()
    if (rest !== '') deliverLine(onLine, rest)
  }
  return { bytes: Buffer.concat(chunks), readError }
}

/** A child's standard error as text, with a note on one line for each of its streams whose reading failed. */
function childStderrText(stdout: CollectedStream, stderr: CollectedStream): string {
  let text = new TextDecoder().decode(stderr.bytes)
  for (const [name, collected] of [
    ['standard output', stdout],
    ['standard error', stderr],
  ] as const) {
    if (collected.readError === null) continue
    if (text !== '' && !text.endsWith('\n')) text += '\n'
    text += `ci-run: reading the child's ${name} failed: ${collected.readError}\n`
  }
  return text
}

/** `Bun.spawn` for one request, its output piped; throws when the child cannot be started. */
function startChild(request: SpawnRequest) {
  return Bun.spawn([...request.argv], {
    cwd: request.cwd,
    env: { ...request.env },
    detached: request.ownProcessGroup,
    stdin: request.stdin === undefined ? 'ignore' : new TextEncoder().encode(request.stdin),
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

function spawnChild(request: SpawnRequest): SpawnedChild {
  let child: ReturnType<typeof startChild>
  try {
    child = startChild(request)
  } catch (err) {
    return {
      pid: null,
      processGroup: null,
      result: Promise.resolve({
        exitCode: SPAWN_FAILED_EXIT_STATUS,
        stdout: new Uint8Array(0),
        stderr: `could not start ${request.argv[0] ?? '(no program)'}: ${dependencyErrorText(err)}`,
      }),
    }
  }
  const started = child
  const timer = request.timeoutMs === undefined ? undefined : setTimeout(() => started.kill('SIGKILL'), request.timeoutMs)
  const result = Promise.all([
    collectStream(started.stdout, request.onOutputLine, request.maxOutputBytes, () => started.kill('SIGKILL')),
    collectStream(started.stderr, request.onOutputLine, request.maxOutputBytes, () => started.kill('SIGKILL')),
    started.exited,
  ]).then(([stdout, stderr, exited]) => ({
    exitCode: started.signalCode === null ? exited : SIGNAL_EXIT_STATUS_BASE + (osConstants.signals[started.signalCode] ?? 0),
    stdout: stdout.bytes,
    stderr: childStderrText(stdout, stderr),
  })).finally(() => { if (timer !== undefined) clearTimeout(timer) })
  return {
    pid: started.pid,
    processGroup: request.ownProcessGroup ? started.pid : null,
    result,
  }
}

// ---------------------------------------------------------------------------
// 2. Constants
// ---------------------------------------------------------------------------
//
// Every numeric bound and fixed name of the runner, each
// under one name; tests import them, and one pin case per constant types its
// value. adds the reader's constants in its own file, the password-file
// pin, the `/ci-live` copies. Every value is a literal, a regex literal or
// arithmetic over literals and other constants.

// --- Memory ---

/** One GiB, 2^30 bytes; every byte figure is built from it (Terms). */
export const GIB_BYTES = 2 ** 30
/** The per-shard memory cap: it starts at 2 GiB and changes only by hand, as a committed change. */
export const SHARD_MEMORY_CAP_BYTES = 2 * GIB_BYTES
/** The cap rule's minimum, 2 GiB. */
export const MIN_SHARD_MEMORY_CAP_BYTES = 2 * GIB_BYTES
/** The cap rule's margin over the highest anon peak, 1 GiB. */
export const CAP_MARGIN_BYTES = GIB_BYTES
/** The cap rule rounds up to a multiple of 0.5 GiB. */
export const CAP_ROUNDING_STEP_BYTES = GIB_BYTES / 2
/** The memory fit's admission margin, 1 GiB. */
export const ADMISSION_MARGIN_BYTES = GIB_BYTES
/** The ceiling C as a percentage of the pod limit L, the sysadmin monitor's warn line. */
export const MEMORY_CEILING_PERCENT = 85
/** `/ci`'s own disk line, as a percentage of the volume. */
export const DISK_LINE_PERCENT = 85
/** The disk check's allowance for the run's own files, 1 GiB. */
export const DISK_CHECK_ALLOWANCE_BYTES = GIB_BYTES
/** The stop line sits this far below the ceiling, 0.5 GiB. */
export const STOP_LINE_OFFSET_BYTES = GIB_BYTES / 2
/** The allowance for a `/ci-live` run's own runner in its 13 GiB commitment, 1 GiB. */
export const CI_LIVE_RUNNER_ALLOWANCE_BYTES = GIB_BYTES

// --- CPUs and ranges ---

/** The CPUs all `/ci` runs share, 12. */
export const CI_CPUS = 12
/** The CPUs each shard takes, its `--cpus`; the server's CPU quota in a burst-driver shard. */
export const CPUS_PER_SHARD = 2
/**
 * The extra CPUs a burst-driver shard takes beside the server's `CPUS_PER_SHARD`:
 * 0.9 for the driver's group, 1 for the harness and 1.1 headroom, so the container's quota
 * does not throttle the server's group (b.9p6, docker/entrypoint.sh).
 */
export const DRIVER_CPUS = 3
/** Thread-burst and every membership-load group: their `sr8-evidence.ts` driver runs outside the server's CPU quota. */
export const BURST_DRIVER_SCRIPTS = /-fmk-(?:thread-burst|membership-load(?:-[a-z0-9]+)*)\.sh$/
/** A burst-driver shard's `--security-opt`: its entrypoint splits the container's CPU quota (docker/entrypoint.sh). */
export const DRIVER_SHARD_SECURITY_OPT = 'writable-cgroups=true'
/** A burst-driver shard's `--cgroupns`: its writable cgroup is its own, never a wider view the daemon's default could give. */
export const DRIVER_SHARD_CGROUPNS = 'private'
/** The lower bound of the `--shards` and `--shard-timeout` ranges. */
export const OPTION_RANGE_MIN = 1
/** The maximum N, `--shards`' upper bound; also the requested N when `--shards` is not given. */
export const MAX_SHARDS = 6
/** `--shard-timeout`'s upper bound, in minutes. */
export const MAX_SHARD_TIMEOUT_MINUTES = 720

// --- Timing ---

/** The memory watchdog's sample interval, 30 s. */
export const SAMPLE_INTERVAL_MS = 30_000
/** A due `timeout:` or `kill:` fault's result-file poll, at least every 1 s. */
export const FAULT_POLL_INTERVAL_MS = 1_000
/** The inspection read's one retry, 1 s after a failed read. */
export const INSPECTION_REREAD_DELAY_MS = 1_000
/** Retries of a prune Docker refuses as already running, so at most 4 tries. */
export const PRUNE_RETRIES = 3
/** The wait before each prune retry, 1 s. */
export const PRUNE_RETRY_INTERVAL_MS = 1_000
/** Docker's refusal of an image prune while another runs. */
export const PRUNE_ALREADY_RUNNING_TEXT = 'a prune operation is already running'
/** The longest wait for the admission lock, 30 s. */
export const LOCK_WAIT_MS = 30_000
/** A script's estimate when the duration table gives none, 2400 s. */
export const DEFAULT_ESTIMATE_SECONDS = 2400
/** A shard limit's factor on its expected total. */
export const LIMIT_FACTOR = 2
/** A shard limit's addend, 15 min. */
export const LIMIT_ADDEND_MINUTES = 15
/** A shard limit's floor, 30 min. */
export const LIMIT_FLOOR_MINUTES = 30
/** A script slower than this many times its estimate gets a `slow:` line. */
export const SLOW_FACTOR = 1.5
/** The run deadline's build allowance B, 30 min. */
export const BUILD_ALLOWANCE_MINUTES = 30
/** The run deadline's addition once the base image is found missing, 60 min. */
export const BASE_BUILD_ALLOWANCE_MINUTES = 60
/** The run deadline's allowance after the largest shard limit, 15 min. */
export const MERGE_ALLOWANCE_MINUTES = 15

// --- Shard figures ---

/** Each shard's `--pids-limit`. */
export const SHARD_PIDS_LIMIT = 2048
/** A shard canary's length in lowercase hexadecimal characters. */
export const CANARY_LENGTH = 32

// --- Run-directory names ---

/** The run directory's name prefix, `cscb-ci-<RUN_ID>`. */
export const RUN_DIR_PREFIX = 'cscb-ci-'
/** The status file. */
export const STATUS_FILE_NAME = 'status.json'
/** The runner log. */
export const RUNNER_LOG_FILE_NAME = 'runner.log'
/** The run-private directory holding the tarball. */
export const PACKAGE_DIR_NAME = 'package'
/** The results file. */
export const RESULTS_FILE_NAME = 'results.json'
/** The human-readable summary. */
export const SUMMARY_FILE_NAME = 'summary.txt'
/** The verdict file. */
export const VERDICT_FILE_NAME = 'verdict.txt'
/** A shard subdirectory's name prefix, `shard-<k>` (Terms). */
export const SHARD_DIR_PREFIX = 'shard-'

// --- In-shard names and words ---

/** The shard's canary file. */
export const CANARY_FILE_NAME = 'canary.txt'
/** The shard's tarball hash file. */
export const PACKAGE_SHA256_FILE_NAME = 'package.sha256'
/** The shard's result file. */
export const RESULT_FILE_NAME = 'result.txt'
/** The shard's dependency fingerprint file. */
export const DEPENDENCY_FINGERPRINT_FILE_NAME = 'dependency-fingerprint.txt'
/** The shard container's saved Docker logs. */
export const DOCKER_LOG_FILE_NAME = 'docker.log'
/** A script log's suffix, `<file name>.log`. */
export const SCRIPT_LOG_SUFFIX = '.log'
/** The result-file word before each script. */
export const RESULT_WORD_START = 'start'
/** The result-file word after each script. */
export const RESULT_WORD_END = 'end'
/** The result-file word for a passed script. */
export const RESULT_WORD_PASS = 'pass'
/** The result-file word for a failed script. */
export const RESULT_WORD_FAIL = 'fail'
/** The result-file word for a script not reached. */
export const RESULT_WORD_NOTRUN = 'notrun'
/** The result file's end marker line. */
export const RESULT_WORD_DONE = 'done'

// --- Fixed texts ---

/** The injected-failure line's fixed text, `FAIL: <file name>: injected failure`. */
export const INJECTED_FAILURE_TEXT = 'injected failure'
/** The in-container runner's image-marker refusal line, verbatim from `tests/runner.sh` at 946be79. */
export const MARKER_REFUSAL_LINE = 'runner.sh: /etc/cscb-ci-image is absent: this runner runs only in a cscb-ci image (/ci); refusing to run'
/** The in-container runner's exit status after its image-marker refusal line, verbatim from `tests/runner.sh` at 946be79; not `REFUSAL_EXIT_STATUS`, the host runner's refused-run status. */
export const MARKER_REFUSAL_EXIT_STATUS = 2
/** A usage line's prefix. */
export const USAGE_PREFIX = 'usage: '
/** A refusal's prefix. */
export const NOT_RUN_PREFIX = 'NOT RUN: '
/** A failure line's prefix. */
export const FAIL_PREFIX = 'FAIL: '
/** What replaces a secret value in a written line. */
export const REDACTION_PLACEHOLDER = '<redacted>'

// --- Labels and tags ---

/** The label every `/ci` container carries, as `cscb-ci=1`. */
export const CI_LABEL = 'cscb-ci'
/** The `cscb-ci` label's value. */
export const CI_LABEL_VALUE = '1'
/** The owner label, `cscb-ci-owner=<RUN_ID>-<PID>` (Terms). */
export const OWNER_LABEL = 'cscb-ci-owner'
/** The label a fault's drift or retag image carries. */
export const FAULT_LABEL = 'cscb-ci-fault'
/** The fault label's values, `cscb-ci-fault=drift` and `cscb-ci-fault=retag`. */
export const FAULT_LABEL_VALUES = ['drift', 'retag'] as const
/** The run-private tag repository, `cscb-ci-run:<RUN_ID>-<PID>-<role>`. */
export const RUN_TAG_REPOSITORY = 'cscb-ci-run'
/** The run-private tag roles. */
export const RUN_TAG_ROLES = ['test', 'drift', 'retag'] as const

// --- Formats and exits ---

/** The status file's format version. */
export const STATUS_FORMAT_VERSION = 1
/** A reservation's format version. */
export const RESERVATION_FORMAT_VERSION = 1
/** The results file's format version. */
export const RESULTS_FORMAT_VERSION = 1
/** The word a reading that could not be read records. */
export const UNREADABLE_READING = 'unreadable'
/** The runner-path suffix a live owner's command line holds, followed by its RUN_ID. */
export const RUNNER_PATH_SUFFIX = 'scripts/ci-run.ts'
/** The exit status of a runner whose first argument is not a RUN_ID. */
export const USAGE_EXIT_STATUS = 64
/** The exit status of a refused run. The contract gives none and nothing reads it: the reader judges a run by its files. */
export const REFUSAL_EXIT_STATUS = 2
/** The exit status of a runner that finds something at its run directory's path, or meets an error before it could write its verdict or record a refusal. */
export const FAILURE_EXIT_STATUS = 1

// --- Name patterns ---

/** A script's file name, `test-<n>-<slug>.sh`; group 1 is n (Terms). */
export const SCRIPT_FILE_NAME_PATTERN = /^test-(0|[1-9][0-9]*)-[a-z0-9-]+\.sh$/
/** A script's number form, `test-<n>`; group 1 is n (Terms). */
export const NUMBER_FORM_PATTERN = /^test-(0|[1-9][0-9]*)$/

// --- Files and owners ---

/** A RUN_ID, `<YYYYMMDD>t<HHMMSS>z-<suffix>`: groups 1–6 are its UTC year, month, day, hour, minute and second, then 8 lowercase letters or digits. */
export const RUN_ID_PATTERN = /^([0-9]{4})([0-9]{2})([0-9]{2})t([0-9]{2})([0-9]{2})([0-9]{2})z-[a-z0-9]{8}$/
/** The system temp directory when `$TMPDIR` is unset or empty. */
export const DEFAULT_TEMP_DIR = '/tmp'
/** A reservation file's suffix, `<RUN_ID>-<PID>.json`. */
export const RESERVATION_FILE_SUFFIX = '.json'
/** A SHA-256's length in lowercase hexadecimal characters: the tarball hash and the dependency fingerprint. */
export const SHA256_HEX_LENGTH = 64
/** A script's seconds in a result file: digits with no leading zero but a lone `0`, a point, exactly three digits. */
export const RESULT_SECONDS_PATTERN = /^(0|[1-9][0-9]*)\.[0-9]{3}$/

// --- Credential lookup ---

/** The base-build token lookup's command, run first with `GH_CONFIG_DIR` set, then plain. */
export const GH_AUTH_TOKEN_ARGV = ['gh', 'auth', 'token'] as const
/** The first token lookup's `GH_CONFIG_DIR`, relative to the environment's `HOME`: `<$HOME>/.config/gh-personal`. */
export const GH_PERSONAL_CONFIG_SUBPATH = '.config/gh-personal'

// --- Docker answers ---

/** The text in Docker's answer to an image inspect naming an image it does not have: the image is missing. */
export const DOCKER_NO_SUCH_IMAGE_TEXT = 'No such image'
/** The text in Docker's answer to a container inspect naming a container it does not have: the container is gone. */
export const DOCKER_NO_SUCH_CONTAINER_TEXT = 'No such container'

// --- Worktree paths and the prerequisite keyword ---

/** The directory holding the scripts, relative to the worktree root (Terms). */
export const INTEGRATION_DIR_PATH = 'tests/integration'
/** The duration table, relative to the worktree root. */
export const DURATION_TABLE_PATH = 'tests/ci-durations.tsv'
/** The test image's Dockerfile, relative to the worktree root; its `FROM` line names the base image. */
export const TEST_DOCKERFILE_PATH = 'docker/Dockerfile.test'
/** The base image's Dockerfile, relative to the worktree root; it sets `ARG AD_VERSION`. */
export const BASE_DOCKERFILE_PATH = 'docker/Dockerfile.test.base'
/** A prerequisite line's keyword, lowercase, after the `#` and its optional spaces or tabs: the bare keyword, not a `# ci-requires:` prefix. */
export const CI_REQUIRES_KEYWORD = 'ci-requires:'

// --- Modes and child exits ---

/** The mode of the run directory and of each shard directory, owner-only. */
export const RUN_DIR_MODE = 0o700
/** The mode of a file the runner writes whole or appends to, when it creates it, owner-only. */
export const WRITTEN_FILE_MODE = 0o600
/** The exit status base for a child a signal ended, as a shell reports it: 128 + the signal number (SIGKILL: 137). */
export const SIGNAL_EXIT_STATUS_BASE = 128

// --- Credentials ---

/** The Anthropic raw key's prefix: while `ANTHROPIC_BASE_URL` is unset, an `ANTHROPIC_API_KEY` not beginning with it is a missing credential. */
export const RAW_KEY_PREFIX = 'sk-ant-'

// ---------------------------------------------------------------------------
// 3. Data model
// ---------------------------------------------------------------------------
//
// Shared data structures exchanged by the runner sections.
// Where names a `results.json` key, the field carries that name.
// Read-only wherever a value is never mutated. This section emits no runtime
// code.

// --- Invocation and run kind ---

/** A `/ci` invocation, parsed. */
export interface Invocation {
  /** Local AD binary/client overlay; absent on ordinary release runs. */
  readonly adCandidateDist?: string
  /** Continue independent scripts only after verified cleanup. Absent on legacy callers means false. */
  readonly keepGoing?: boolean
  /** The `/ci` arguments as given. */
  readonly args: readonly string[]
  /** The SCRIPT arguments, in order. */
  readonly scripts: readonly string[]
  /** `--shards`' value when given. */
  readonly shards: number | null
  /** `--shard-timeout`'s value in minutes when given. */
  readonly shardTimeoutMinutes: number | null
  /** The faults, normalized and de-duplicated, in first-occurrence order. */
  readonly faults: readonly Fault[]
  /** Every parsed `--inject` value as typed, in argument order, before normalization drops a repeat; validation's stage 7 names a wrong script or shard from it as typed. */
  readonly givenFaults: readonly GivenFault[]
}

/** A run's kind, as a reservation records it: a full run selects no script. */
export type RunKind = 'full' | 'selective'

// --- Scripts, units and assignment ---

/** One integration script (Terms). */
export interface Script {
  /** `test-<n>-<slug>.sh`. */
  readonly fileName: string
  /** n. */
  readonly number: number
  /** `test-<n>`. */
  readonly numberForm: string
}

/** A scheduling unit: one connected group of the prerequisite graph, test-1 excluded. */
export interface SchedulingUnit {
  /** Its scripts, in canonical order. */
  readonly scripts: readonly Script[]
}

/** One shard's assignment. */
export interface ShardAssignment {
  /** k, from 1. */
  readonly shard: number
  /** File names in run order, test-1 first. */
  readonly assigned: readonly string[]
  /** The sum of its scripts' estimates. */
  readonly expectedSeconds: number
  /** Its wall-time limit in minutes. */
  readonly limitMinutes: number
}

/** A run's assignment: one entry per shard, in shard order. */
export type Assignment = readonly ShardAssignment[]

// --- Faults ---

/** A fault's kind. */
export type FaultKind = 'fail' | 'timeout' | 'leak' | 'image-drift' | 'kill' | 'retag'

/** `fail:<script>`, its script as a number form. */
export interface FailFault {
  readonly kind: 'fail'
  readonly script: string
}

/** `timeout:<script>`, its script as a number form. */
export interface TimeoutFault {
  readonly kind: 'timeout'
  readonly script: string
}

/** `leak:<k>,<j>`: shard k's subdirectory mounted into shard j. */
export interface LeakFault {
  readonly kind: 'leak'
  /** k. */
  readonly sourceShard: number
  /** j. */
  readonly targetShard: number
}

/** `image-drift:<k>`. */
export interface ImageDriftFault {
  readonly kind: 'image-drift'
  readonly shard: number
}

/** `kill:<k>`. */
export interface KillFault {
  readonly kind: 'kill'
  readonly shard: number
}

/** `retag`. */
export interface RetagFault {
  readonly kind: 'retag'
}

/** One fault, normalized. */
export type Fault = FailFault | TimeoutFault | LeakFault | ImageDriftFault | KillFault | RetagFault

/** One parsed `--inject` value with its place in the `/ci` arguments. */
export interface GivenFault {
  /** The `--inject` option's index in the `/ci` arguments. */
  readonly position: number
  /** The value as typed: a script's file name or a shard's digits as given, never normalized. */
  readonly value: string
  /** The value parsed, its `<script>` normalized to its number form. */
  readonly fault: Fault
}

/** Where a fault stands. */
export type FiringState = 'due' | 'fired' | 'not-fired'

/** One fault's firing record. */
export interface FiringRecord {
  readonly fault: Fault
  /** The shard it acts on, once known; null for `retag`. */
  readonly shard: number | null
  /** A `leak:` fault's source shard k; null for every other fault. */
  readonly leakSourceShard: number | null
  readonly state: FiringState
  /** Why it did not fire; null unless `not-fired`. */
  readonly reason: string | null
}

/** A `timeout:` or `kill:` firing, handed to the one handler that stops its shard. */
export interface FaultDecision {
  readonly shard: number
  readonly fault: TimeoutFault | KillFault
  /** The cause it fixes for the shard before the stop. */
  readonly cause: ShardCause
}

// --- Owners and reservations ---

/** An owner, `<RUN_ID>-<PID>` (Terms). */
export interface Owner {
  readonly runId: string
  readonly pid: number
}

/** A reservation, exactly keys. */
export interface Reservation {
  readonly version: typeof RESERVATION_FORMAT_VERSION
  readonly runId: string
  readonly pid: number
  /** N. */
  readonly shards: number
  /** N × the cap. */
  readonly memoryBytes: number
  /** 2 × N, plus one per shard that can hold a burst-driver script (`runCpus`). */
  readonly cpus: number
  readonly kind: RunKind
}

/** A valid reservation beside the lock, with its owner's liveness. */
export interface ListedReservation {
  readonly fileName: string
  readonly reservation: Reservation
  /** Its owner, read from its file name (). */
  readonly owner: Owner
  readonly ownerAlive: boolean
}

/** A reservation file that cannot be used. */
export interface BadReservationFile {
  readonly fileName: string
  /** Its owner, read from its file name (). */
  readonly owner: Owner
  /** Its owner's liveness, read from its file name. */
  readonly ownerAlive: boolean
  readonly reason: string
}

/** The reservations beside the lock, as reservation management's reader lists them. */
export interface ReservationListingRead {
  readonly kind: 'listed'
  readonly valid: readonly ListedReservation[]
  readonly bad: readonly BadReservationFile[]
}

/** A listing of the reservations that failed. */
export interface ReservationListingFailure {
  readonly kind: 'failed'
  readonly error: string
}

/** What reservation management's reservation reader returns. */
export type ReservationListing = ReservationListingRead | ReservationListingFailure

// --- Status and refusal ---

/** The status file's phases. */
export type StatusPhase = 'build' | 'shards' | 'merge' | 'refused'

/** The status file's deadline object, exactly its keys. */
export interface StatusDeadline {
  /** A UTC time. */
  readonly utc: string
  /** The same moment in whole seconds since the epoch, rounded down. */
  readonly epochSeconds: number
  /** The deadline's minutes from the start, rounded as rounds. */
  readonly minutes: number
}

/** A refusal's kind; null for every refusal but memory, disk and CPU. */
export type RefusalKind = 'memory' | 'disk' | 'cpu' | null

/** A refusal, exactly the status file's `refusal` keys. */
export interface Refusal {
  readonly kind: RefusalKind
  /** The reason after `NOT RUN: `, without its `<kind>: ` when it has a kind. */
  readonly summary: string
  /** The detail lines in print order, none holding a line break. */
  readonly details: readonly string[]
}

/** The keys every status file holds. */
export interface StatusCommon {
  readonly version: typeof STATUS_FORMAT_VERSION
  readonly runId: string
  readonly pid: number
  /** Older statuses are readable but cannot authorize automatic removal. */
  readonly directoryId?: string
  /** The runner's start, a UTC time. */
  readonly startedAt: string
  readonly deadline: StatusDeadline
}

/** A status file in phase `build`, `shards` or `merge`: no `refusal`. */
export interface ActiveStatus extends StatusCommon {
  readonly phase: 'build' | 'shards' | 'merge'
  readonly refusal?: never
}

/** A status file in phase `refused`, with its `refusal`. */
export interface RefusedStatus extends StatusCommon {
  readonly phase: 'refused'
  readonly refusal: Refusal
}

/** The status file, exactly keys. */
export type RunStatus = ActiveStatus | RefusedStatus

// --- Result files ---

/** A script's result in a result file. */
export type ScriptResult = 'pass' | 'fail'

/** `start <file name>`. */
export interface StartEvent {
  readonly kind: 'start'
  readonly fileName: string
}

/** `end <file name> pass|fail <seconds>`. */
export interface EndEvent {
  readonly kind: 'end'
  readonly fileName: string
  readonly result: ScriptResult
  readonly seconds: number
}

/** `notrun <file name>`. */
export interface NotRunEvent {
  readonly kind: 'notrun'
  readonly fileName: string
  readonly reason?: string
}

/** The end marker line, `done`. */
export interface DoneEvent {
  readonly kind: 'done'
}

/** One complete result-file line. */
export type ResultEvent = StartEvent | EndEvent | NotRunEvent | DoneEvent

/** A result file as read. */
export type ResultFileRead =
  | {
      readonly kind: 'events'
      readonly events: readonly ResultEvent[]
    }
  | {
      readonly kind: 'missing'
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }

// --- Shard causes ---

/** How a run-level stop names itself in a shard cause. */
export type StopKind = 'interrupt' | 'memory-watchdog' | 'run-deadline'

/** `wall-time limit of <m> min exceeded`: its limit or a `timeout:` fault. */
export interface WallTimeLimitCause {
  readonly kind: 'wall-time-limit'
  /** The minutes the line names. */
  readonly minutes: number
  readonly fixedByRunner: true
}

/** `container exited <code>`. */
export interface ContainerExitedCause {
  readonly kind: 'container-exited'
  readonly code: number
  readonly fixedByRunner: false
}

/** `killed`: a `kill:` fault. */
export interface KilledCause {
  readonly kind: 'killed'
  readonly fixedByRunner: true
}

/** `stopped by interrupt`, `stopped by memory watchdog` or `stopped by run deadline`. */
export interface StoppedCause {
  readonly kind: 'stopped'
  readonly by: StopKind
  readonly fixedByRunner: true
}

/** `container failed to start: <detail>`. */
export interface FailedToStartCause {
  readonly kind: 'failed-to-start'
  /** One line. */
  readonly detail: string
  readonly fixedByRunner: false
}

/** `image marker missing`. */
export interface ImageMarkerMissingCause {
  readonly kind: 'image-marker-missing'
  readonly fixedByRunner: false
}

/** `no result file`. */
export interface NoResultFileCause {
  readonly kind: 'no-result-file'
  readonly fixedByRunner: false
}

/** `result file unreadable`. */
export interface ResultFileUnreadableCause {
  readonly kind: 'result-file-unreadable'
  readonly fixedByRunner: false
}

/** A shard's end cause as a value; only result rendering renders its text. */
export type ShardCause =
  | WallTimeLimitCause
  | ContainerExitedCause
  | KilledCause
  | StoppedCause
  | FailedToStartCause
  | ImageMarkerMissingCause
  | NoResultFileCause
  | ResultFileUnreadableCause

// --- Shard start and inspection ---

/** One bind mount. */
export interface ShardMount {
  readonly source: string
  readonly target: string
  readonly readOnly: boolean
}

/** What every shard-start outcome records. */
export interface ShardStartCommon {
  readonly shard: number
  /** The image ID it was started from: the pinned ID, or the drift image's. */
  readonly imageId: string
  /** The mounts applied, leak mounts included. */
  readonly mounts: readonly ShardMount[]
  /** Whether its name was in use when it started. */
  readonly nameInUse: boolean
  /** Its canary. */
  readonly canary: string
}

/** A shard whose container started. */
export interface ShardStarted extends ShardStartCommon {
  readonly kind: 'started'
  /** The container's start time, epoch milliseconds. */
  readonly startedAtMs: number
}

/** A shard whose container failed to start. */
export interface ShardStartFailed extends ShardStartCommon {
  readonly kind: 'failed-to-start'
  /** One line. */
  readonly detail: string
}

/** A shard's start outcome. */
export type ShardStart = ShardStarted | ShardStartFailed

/** A shard container's inspection data: fields only, never an environment. */
export const CODEX_TMPFS_OPTIONS = 'rw,exec,nosuid,nodev,mode=1777,size=2147483648'
export const CODEX_TMPFS = `/tmp:${CODEX_TMPFS_OPTIONS}`
/** Docker reports --tmpfs separately from the bind mounts. Verify the
 * exact mount and core limit, then retain only the safe structural proof. */
export function verifiedCodexStorage(tmpfs: unknown, ulimits: unknown): boolean {
  if (!isDockerJsonObject(tmpfs) || Object.keys(tmpfs).length !== 1 || tmpfs['/tmp'] !== CODEX_TMPFS_OPTIONS) return false
  if (!Array.isArray(ulimits)) return false
  const core = ulimits.filter(limit => limit?.Name === 'core')
  return core.length === 1 && core[0].Soft === 0 && core[0].Hard === 0
}

export interface InspectionData {
  readonly codexTmpfs?: string
  readonly name: string
  readonly imageId: string
  readonly mounts: readonly ShardMount[]
  readonly networkMode: string
  readonly pidMode: string
  readonly ipcMode: string
  readonly privileged: boolean
  readonly memoryBytes: number
  readonly memorySwapBytes: number
  readonly pidsLimit: number | null
  /** The CPU limit in billionths of a CPU, as Docker holds `--cpus`. */
  readonly nanoCpus: number
  readonly labels: Readonly<Record<string, string>>
  /** The self-removal setting (`--rm`). */
  readonly autoRemove: boolean
}

// --- Readings, samples and the final reading ---

/** A reading that could not be read. */
export type Unreadable = typeof UNREADABLE_READING

/** One reading's value, or `unreadable`. */
export type Reading<T> = T | Unreadable

/** W with its parts (`workingSet`). */
export interface WorkingSetReading extends NonReclaimableMemoryReading {
  readonly bytes: number
  readonly activeFileBytes: number
}

/** One active `/ci-live` run as admission or a sample saw it. */
export interface CiLiveRunSeen {
  readonly via: 'real-run-lock' | 'dry-run-lock' | 'container'
  /** The lock file's path or the container's name. */
  readonly what: string
  readonly pid: number | null
}

/** One reading that failed during the run. */
export interface FailedReading {
  /** The shard it was for; null for a run-wide reading. */
  readonly shard: number | null
  readonly what: string
  readonly error: string
}

/** One running shard in a sample. */
export interface ShardSample {
  readonly shard: number
  readonly memoryBytes: Reading<number>
  readonly anonBytes: Reading<number>
  readonly pageCacheBytes: Reading<number>
  readonly pidCount: Reading<number>
  /** Docker's `State.OOMKilled`. */
  readonly oomKilled: Reading<boolean>
  /** `oom_kill` from its `memory.events`. */
  readonly oomKillCount: Reading<number>
  readonly resultFile: ResultFileRead
}

/** One sample, every 30 s. */
export interface Sample {
  /** When it was taken, epoch milliseconds. */
  readonly atMs: number
  readonly workingSet: Reading<WorkingSetReading>
  /** The active `/ci-live` runs; empty when none. */
  readonly ciLive: readonly CiLiveRunSeen[]
  /** The ceiling C in force at this sample, with its source; carried from the previous sample when the `/ci-live` re-check fails. */
  readonly ceiling: MemoryCeiling
  readonly shards: readonly ShardSample[]
  readonly failedReadings: readonly FailedReading[]
}

/** A shard's one final reading. */
export interface FinalReading {
  readonly oomKilled: Reading<boolean>
  readonly oomKillCount: Reading<number>
  readonly anonBytes: Reading<number>
  readonly fileBytes: Reading<number>
}

// --- Failures and run-level stops ---

/** The integrity checks, by name. */
export type IntegrityCheck =
  | 'fault-fired'
  | 'schedule-coverage'
  | 'isolation-mounts'
  | 'isolation-config'
  | 'results-canary'
  | 'results-ownership'
  | 'image-drift'
  | 'name-collision'
  | 'result-coverage'
  | 'package-hash'
  | 'dependency-set'
  | 'secret-scan'

/** A failure's class, so result rendering ranks without parsing text. */
export type FailureClass =
  | {
      readonly kind: 'run-level-stop'
    }
  | {
      readonly kind: 'image-build'
    }
  | {
      readonly kind: 'integrity'
      readonly check: IntegrityCheck
    }
  | {
      readonly kind: 'out-of-memory'
    }
  | {
      readonly kind: 'shard'
    }
  | {
      readonly kind: 'script'
      readonly fileName: string
    }

/** One failure (`failures`). */
export interface Failure {
  readonly line: string
  /** Its shard; null for none. */
  readonly shard: number | null
  readonly failureClass: FailureClass
}

/** A run-level stop. */
export type RunLevelStop =
  | {
      readonly kind: 'interrupt'
      readonly signal: TrappedSignal
    }
  | {
      readonly kind: 'memory-watchdog'
      readonly line: string
    }
  | {
      readonly kind: 'run-deadline'
      readonly line: string
    }

/** A run's state; later callers add fields on their own lines. */
export interface RunState {
  /** The first run-level stop; later ones change nothing. */
  firstStop: RunLevelStop | null
  /** Step 4's base-image outcome (): present, or missing with the clock moment it was found missing, which the deadline's 60 min counts from; null until step 4 has found it. */
  baseImage: BaseImageCheck | null
  /** The base-build token step 4 found (), a secret credential; null when step 4 looked none up (the base present) or found none. */
  baseBuildToken: string | null
  /** Pinned agent-director release credential, retained only in memory for output scans; never a build input. */
  latestCheckCredential: string | null
  /** The clock moment packing started (), where the build time starts; null until step 5 starts. */
  packingStartedAtMs: number | null
  /** The tarball's path in `package/` (); null when nothing was packed. */
  tarballPath: string | null
  /** Before each bind, require the very file and directory admitted at pack. */
  checkTarball?: (path: string) => void
  /** The tarball's SHA-256 in 64 lowercase hex (); null when nothing was packed. */
  packageSha256: string | null
  /** The base-build step while it runs (); null otherwise. the run lifecycle's stop path ends it through `end()` (SIGKILL to its process group) after recording the stop. */
  baseBuildStep: BaseBuildStep | null
  /** The base-build step's run on the clock (); null when it did not run, its end null while it runs. */
  baseBuildRun: BaseBuildRun | null
  /** Each cleanup failure's line. */
  readonly cleanupFailures: string[]
  /** The run's image-state record (): replaced whole by image preparation's build and tag-move functions as each step starts and ends. */
  images: ImageState
  /** The test, drift or retag build in progress (); null when none runs. the run lifecycle's stop path ends it through `end()` (SIGKILL to its process group) after recording the stop. */
  imageBuildInProgress: ImageBuild | null
}

// --- Images ---

/** A run-private tag's role. */
export type RunTagRole = (typeof RUN_TAG_ROLES)[number]

/** A fault label's value. */
export type FaultLabelValue = (typeof FAULT_LABEL_VALUES)[number]

/** One role's build outcome. */
export type BuildOutcome =
  | {
      readonly kind: 'built'
      readonly imageId: string
    }
  | {
      readonly kind: 'failed'
      readonly exitCode: number
    }
  | {
      readonly kind: 'stopped'
    }
  | {
      readonly kind: 'not-built'
    }

/** The build outcome of each role. */
export interface RoleBuildOutcomes {
  readonly test: BuildOutcome
  readonly drift: BuildOutcome
  readonly retag: BuildOutcome
}

/** The `-test` tag's move by `retag`. */
export type TagMoveOutcome =
  | {
      readonly kind: 'moved'
    }
  | {
      readonly kind: 'failed'
      readonly exitCode: number
    }
  | {
      readonly kind: 'not-tried'
    }

/** The run's images, as image preparation fills it (`images`). */
export interface ImageState {
  readonly pinnedId: string | null
  readonly driftId: string | null
  readonly retagId: string | null
  readonly builds: RoleBuildOutcomes
  /** True only when the `retag` fault moved the `-test` tag. */
  readonly retagMoved: boolean
  /** The clock moment (epoch ms) the pinned ID became known; null until then (; scheduling and the run lifecycle end the build time here). */
  readonly pinnedAtMs: number | null
  /** Per role, whether its build was spawned (): cleanup lists and prunes the run's untagged images only when one was. */
  readonly buildsStarted: Readonly<Record<RunTagRole, boolean>>
  /** Per role, whether its build made, or may have made, its run-private tag, so cleanup removes that tag by name; false when it failed on its own and made none ('s tag rule, at `imageBuildEnd`). */
  readonly tagsMade: Readonly<Record<RunTagRole, boolean>>
}

// --- results.json ---

/** `images`. */
export interface ResultsImages {
  readonly pinned: string | null
  readonly drift: string | null
  readonly retag: string | null
  readonly retagMoved: boolean
}

/** `invocation`. */
export interface ResultsInvocation {
  /** The `/ci` arguments as given. */
  readonly args: readonly string[]
  readonly selective: boolean
  /** The normalized faults in order, as their text. */
  readonly faults: readonly string[]
}

/** One `scripts` entry. */
export interface ResultsScript {
  /** Its file name. */
  readonly script: string
  readonly shard: number
  readonly result: ScriptResult | 'notrun'
  readonly seconds: number | null
  readonly failLine: string | null
  readonly notrunReason?: string
}

/** A shard's `anonPeak`. */
export interface ResultsAnonPeak {
  readonly bytes: number | null
  readonly pageCacheBytes: number | null
  readonly mark: null | 'partial' | 'unknown'
}

/** A shard's `final`. */
export interface ResultsFinal {
  readonly oomKilled: Reading<boolean>
  readonly oomKillCount: Reading<number>
}

/** One `shards` entry. */
export interface ResultsShard {
  readonly shard: number
  readonly assigned: readonly string[]
  readonly expectedSeconds: number
  readonly limitMinutes: number
  readonly endedNormally: boolean
  /** Its out-of-memory line, else its end line, else `normal`. */
  readonly end: string
  readonly seconds: number | null
  readonly anonPeak: ResultsAnonPeak
  readonly peakPids: number | null
  readonly final: ResultsFinal
  readonly failedReadings: number
  readonly packageSha256: string | null
  readonly dependencyFingerprint: string | null
  readonly imageId: string | null
  readonly inspection: InspectionData | null
  readonly inspectionError: string | null
}

/** `shardCount`. */
export interface ResultsShardCount {
  readonly requested: number
  readonly effective: number
  /** The run's N, the shard-count line's n. */
  readonly admitted: number
  readonly started: number
  readonly reasons: readonly string[]
}

/** `cap`; in a selective run every key but `usedBytes` is null. */
export interface ResultsCap {
  readonly usedBytes: number
  readonly peakBytes: number | null
  readonly peakShard: number | null
  readonly peakPageCacheBytes: number | null
  readonly peakFromKill: boolean | null
  readonly derivedBytes: number | null
  readonly suffix: string | null
}

/** `workingSet`. */
export interface ResultsWorkingSet {
  readonly before: WorkingSetReading | null
  readonly peak: WorkingSetReading | null
  readonly after: WorkingSetReading | null
}

/** `modes`: four-digit octal strings such as `0700`. */
export interface ResultsModes {
  readonly runDir: string
  /** Null when no tarball was packed. */
  readonly tarball: string | null
  /** Each shard subdirectory's name to its mode. */
  readonly shardDirs: Readonly<Record<string, string>>
}

/** One `failures` entry. */
export interface ResultsFailure {
  readonly line: string
  readonly shard: number | null
}

/** `timing`. */
export interface ResultsTiming {
  readonly buildSeconds: number
  readonly baseBuildSeconds: number
  readonly totalSeconds: number
}

/** `results.json`, exactly keys and nesting. */
export interface Results {
  readonly codexNative: CodexImageProof | null
  readonly codexModel: string | null
  readonly version: typeof RESULTS_FORMAT_VERSION
  readonly runId: string
  readonly pid: number
  readonly packageSha256: string | null
  readonly images: ResultsImages
  /** The verdict line, redacted. */
  readonly verdict: string
  readonly invocation: ResultsInvocation
  readonly scripts: readonly ResultsScript[]
  readonly shards: readonly ResultsShard[]
  readonly shardCount: ResultsShardCount
  readonly cap: ResultsCap
  readonly workingSet: ResultsWorkingSet
  readonly failedReadings: number
  readonly modes: ResultsModes
  readonly failures: readonly ResultsFailure[]
  readonly skippedChecks: readonly string[]
  readonly cleanupFailures: readonly string[]
  readonly timing: ResultsTiming
  readonly timingSummary: readonly string[]
}

// --- Shard evidence ---

/** Everything the run knows of one shard: its `results.json` fields, and what they are judged from. */
export interface ShardEvidence extends ResultsShard {
  /** Its start outcome; null when its container was never created. */
  readonly start: ShardStart | null
  readonly canary: string
  readonly resultFile: ResultFileRead
  /** The cause the runner fixed itself before a stop it made. */
  readonly fixedCause: ShardCause | null
  /** Its container's exit code, when it exited. */
  readonly exitCode: number | null
  /** Its out-of-memory line. */
  readonly oomLine: string | null
}

// --- Runner log ---

/** Takes one runner-log line. */
export type RunnerLogSink = (line: string) => void

// ---------------------------------------------------------------------------
// 4. Shared rules
// ---------------------------------------------------------------------------
//
// The rules the runner and the reader share, defined once.

// --- 4/ : arguments and run kinds, name forms, faults, canonical order, secrets and token lookup, child environments ---

// Script-name forms (Terms). These only classify and
// convert names; matching them against the worktree's scripts is .

/** A whole number: decimal digits, with no sign, no point and no leading zero. */
const WHOLE_NUMBER_PATTERN = /^(0|[1-9][0-9]*)$/

/** Whether `text` is a whole number: `0`, `7` and `720` are; `07`, `+7`, `7.0`, `-1` and the empty string are not. */
export function isWholeNumber(text: string): boolean {
  return WHOLE_NUMBER_PATTERN.test(text)
}

/** Whether `text` is a number form, `test-<n>` with n a whole number. */
export function isNumberForm(text: string): boolean {
  return NUMBER_FORM_PATTERN.test(text)
}

/** Whether `text` is a valid script file name, `test-<n>-<slug>.sh`; `test-5.sh`, `test-05-x.sh` and `test-x-y.sh` are not. */
export function isScriptFileName(text: string): boolean {
  return SCRIPT_FILE_NAME_PATTERN.test(text)
}

/** The number form of the script numbered n, `test-<n>`. */
export function numberFormOf(n: number): string {
  return `test-${n}`
}

/**
 * The number form built from a whole number's digits as typed, `test-<digits>`.
 * Every number form a name gives is built this way, never from the digits'
 * `Number`, so a number past 2^53 keeps its exact spelling (a whole number has
 * one spelling, so equal digits are the equal number).
 */
function numberFormOfDigits(digits: string): string {
  return `test-${digits}`
}

/** A valid file name's number as typed, its digits; null for any other text. */
function fileNameDigits(fileName: string): string | null {
  return SCRIPT_FILE_NAME_PATTERN.exec(fileName)?.[1] ?? null
}

/** A valid file name's number, read whole (`test-20-x.sh` gives 20, never 2); null for any other text. */
export function fileNameNumber(fileName: string): number | null {
  const digits = fileNameDigits(fileName)
  return digits === null ? null : Number(digits)
}

/** A valid file name's number form (`test-20-x.sh` gives `test-20`), built from its digits as typed; null for any other text. */
export function fileNameNumberForm(fileName: string): string | null {
  const digits = fileNameDigits(fileName)
  return digits === null ? null : numberFormOfDigits(digits)
}

/** A SCRIPT argument (or a fault's `<script>`) classified: a number form, a file name, or neither. */
export type ScriptNameForm =
  | {
      readonly kind: 'number-form'
      readonly number: number
      readonly numberForm: string
    }
  | {
      readonly kind: 'file-name'
      readonly fileName: string
      readonly number: number
      readonly numberForm: string
    }
  | {
      readonly kind: 'neither'
    }

/** Classifies a name as a number form, a valid file name or neither; its number form is built from its digits as typed. */
export function classifyScriptName(name: string): ScriptNameForm {
  const numberFormDigits = NUMBER_FORM_PATTERN.exec(name)?.[1]
  if (numberFormDigits !== undefined) {
    return { kind: 'number-form', number: Number(numberFormDigits), numberForm: numberFormOfDigits(numberFormDigits) }
  }
  const digits = fileNameDigits(name)
  if (digits !== null) return { kind: 'file-name', fileName: name, number: Number(digits), numberForm: numberFormOfDigits(digits) }
  return { kind: 'neither' }
}

/** A number form's or a file name's number; null for any other text. */
export function scriptNameNumber(name: string): number | null {
  const form = classifyScriptName(name)
  return form.kind === 'neither' ? null : form.number
}

// Bad arguments (stage 1 of). Every reason
// names the argument and the rule it breaks, and comes from an exported
// builder below, so tests import the text rather than type it.

/** One bad argument. */
export interface ArgumentFailure {
  /** The index in the `/ci` arguments of the argument it names (an option's own index when its value is bad); failures are given in this order. */
  readonly position: number
  /** The refusal's reason, its text after `NOT RUN: `, on one line. */
  readonly reason: string
}

/** The `/ci` options. */
const SHARDS_OPTION = '--shards'
const SHARD_TIMEOUT_OPTION = '--shard-timeout'
const INJECT_OPTION = '--inject'
const OPTION_NAMES: readonly string[] = [SHARDS_OPTION, SHARD_TIMEOUT_OPTION, INJECT_OPTION, '--ad-candidate-dist']

/** A control character, which an argument shown in a one-line reason must not carry raw. */
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/

/** An argument as a reason shows it: as given, or JSON-quoted when it is empty or holds a control character, so the reason stays one readable line. */
function shownArgument(arg: string): string {
  return arg === '' || CONTROL_CHARACTER_PATTERN.test(arg) ? JSON.stringify(arg) : arg
}

/** The rule of a numeric option's value: `N must be a whole number from 1 to 6`, `MINUTES must be a whole number from 1 to 720`. */
export function optionValueRule(option: '--shards' | '--shard-timeout'): string {
  return option === SHARDS_OPTION
    ? `N must be a whole number from ${OPTION_RANGE_MIN} to ${MAX_SHARDS}`
    : `MINUTES must be a whole number from ${OPTION_RANGE_MIN} to ${MAX_SHARD_TIMEOUT_MINUTES}`
}

/** `--shards 7 is out of range: N must be a whole number from 1 to 6`. */
export function outOfRangeReason(option: '--shards' | '--shard-timeout', value: string): string {
  return `${option} ${shownArgument(value)} is out of range: ${optionValueRule(option)}`
}

/** `--shards 03 is not a whole number: N must be a whole number from 1 to 6`. */
export function notWholeNumberReason(option: '--shards' | '--shard-timeout', value: string): string {
  return `${option} ${shownArgument(value)} is not a whole number: ${optionValueRule(option)}`
}

/** `--shards 3 is a second --shards: --shards may be given only once`, even with the same value. */
export function repeatedOptionReason(option: '--shards' | '--shard-timeout', value: string): string {
  return `${option} ${shownArgument(value)} is a second ${option}: ${option} may be given only once`
}

/** `--shards is given no value: --shards takes its value as the next argument` (an option given last). */
export function optionWithoutValueReason(option: string): string {
  return `${option} is given no value: ${option} takes its value as the next argument`
}

/** `--shards=3 joins its value with =: --shards takes its value as the next argument`. */
export function optionEqualsFormReason(arg: string, option: string): string {
  return `${shownArgument(arg)} joins its value with =: ${option} takes its value as the next argument`
}

/** `--foo is an unknown option: the options are --shards, --shard-timeout and --inject`. */
export function unknownOptionReason(arg: string): string {
  return `${shownArgument(arg)} is an unknown option: the options are ${SHARDS_OPTION}, ${SHARD_TIMEOUT_OPTION}, ${INJECT_OPTION} and --keep-going`
}

/** `-x is not an option: an argument beginning - must be --shards, --shard-timeout or --inject`. */
export function notAnOptionReason(arg: string): string {
  return `${shownArgument(arg)} is not an option: an argument beginning - must be ${SHARDS_OPTION}, ${SHARD_TIMEOUT_OPTION} or ${INJECT_OPTION}`
}

// Faults: their forms, normalization, de-duplication and the
// faults that are bad arguments. Whether a fault's script exists and its
// shard number is in range is stage 7, never checked here.

/** Every fault's form, as a bad fault name's reason lists them. */
const FAULT_FORMS_TEXT = 'fail:<script>, timeout:<script>, leak:<k>,<j>, image-drift:<k>, kill:<k> or retag'

/** Each fault's written form, as a malformed fault's reason gives it. */
const FAULT_FORM_RULES: Readonly<Record<FaultKind, string>> = {
  fail: 'fail must be written fail:<script>, <script> a number form test-<n> or a file name test-<n>-<slug>.sh',
  timeout: 'timeout must be written timeout:<script>, <script> a number form test-<n> or a file name test-<n>-<slug>.sh',
  leak: 'leak must be written leak:<k>,<j>, k and j whole numbers',
  'image-drift': 'image-drift must be written image-drift:<k>, k a whole number',
  kill: 'kill must be written kill:<k>, k a whole number',
  retag: 'retag must be written retag, with no value',
}

/** `--inject bogus:1 names an unknown fault: FAULT must be one of fail:<script>, …`. */
export function unknownFaultReason(value: string): string {
  return `${INJECT_OPTION} ${shownArgument(value)} names an unknown fault: FAULT must be one of ${FAULT_FORMS_TEXT}`
}

/** `--inject kill:x is malformed: kill must be written kill:<k>, k a whole number`. */
export function malformedFaultReason(value: string, kind: FaultKind): string {
  return `${INJECT_OPTION} ${shownArgument(value)} is malformed: ${FAULT_FORM_RULES[kind]}`
}

/** `--inject leak:2,2 leaks a shard into itself: leak:<k>,<j> must name two different shards`. */
export function sameShardLeakReason(value: string): string {
  return `${INJECT_OPTION} ${shownArgument(value)} leaks a shard into itself: leak:<k>,<j> must name two different shards`
}

/**
 * `--inject fail:test-5 and --inject timeout:test-5 name the same script, test-5: fail and timeout may not name the same script`.
 * `first` and `second` are the two `--inject` values as given, in argument order.
 */
export function failTimeoutConflictReason(first: string, second: string, numberForm: string): string {
  return `${INJECT_OPTION} ${shownArgument(first)} and ${INJECT_OPTION} ${shownArgument(second)} name the same script, ${numberForm}: fail and timeout may not name the same script`
}

/** One `--inject` value parsed: a fault, its `<script>` normalized to its number form, or the reason it is a bad argument. */
export type FaultParse =
  | {
      readonly ok: true
      readonly fault: Fault
    }
  | {
      readonly ok: false
      readonly reason: string
    }

/** Parses one `--inject` value. Bad: an unknown fault name, a malformed fault, `leak:<k>,<k>`. */
export function parseFault(value: string): FaultParse {
  const colon = value.indexOf(':')
  const name = colon === -1 ? value : value.slice(0, colon)
  const rest = colon === -1 ? null : value.slice(colon + 1)
  const malformed = (kind: FaultKind): FaultParse => ({ ok: false, reason: malformedFaultReason(value, kind) })
  switch (name) {
    case 'retag':
      return rest === null ? { ok: true, fault: { kind: 'retag' } } : malformed('retag')
    case 'fail':
    case 'timeout': {
      const form = rest === null ? null : classifyScriptName(rest)
      if (form === null || form.kind === 'neither') return malformed(name)
      return { ok: true, fault: name === 'fail' ? { kind: 'fail', script: form.numberForm } : { kind: 'timeout', script: form.numberForm } }
    }
    case 'leak': {
      const shards = rest === null ? [] : rest.split(',')
      const [source, target] = shards
      if (shards.length !== 2 || source === undefined || target === undefined || !isWholeNumber(source) || !isWholeNumber(target)) {
        return malformed('leak')
      }
      // Compared as typed digits: a whole number has one spelling, and two
      // numbers past 2^53 may share one Number.
      if (source === target) return { ok: false, reason: sameShardLeakReason(value) }
      return { ok: true, fault: { kind: 'leak', sourceShard: Number(source), targetShard: Number(target) } }
    }
    case 'image-drift':
    case 'kill': {
      if (rest === null || !isWholeNumber(rest)) return malformed(name)
      const shard = Number(rest)
      return { ok: true, fault: name === 'kill' ? { kind: 'kill', shard } : { kind: 'image-drift', shard } }
    }
    default:
      return { ok: false, reason: unknownFaultReason(value) }
  }
}

/**
 * A fault's normalized text: `fail:test-3`, `timeout:test-3`, `leak:1,2`,
 * `image-drift:2`, `kill:2` or `retag`. A shard number past 2^53 is no longer
 * its typed digits here; such a fault is out of range and refused at stage 7
 * from `Invocation.givenFaults`, so it never reaches the wrapper.
 */
export function faultText(fault: Fault): string {
  switch (fault.kind) {
    case 'fail':
    case 'timeout':
      return `${fault.kind}:${fault.script}`
    case 'leak':
      return `leak:${fault.sourceShard},${fault.targetShard}`
    case 'image-drift':
    case 'kill':
      return `${fault.kind}:${fault.shard}`
    case 'retag':
      return 'retag'
  }
}

/** Faults normalized and de-duplicated, and the bad arguments that leaves. */
export interface NormalizedFaults {
  /** In first-occurrence order. */
  readonly faults: readonly Fault[]
  /** One per script that both a `fail:` and a `timeout:` name, at the later one's position. */
  readonly failures: readonly ArgumentFailure[]
}

/**
 * A given fault's normalized text from its typed digits, so two shard numbers
 * past 2^53 that share one Number stay apart: a script fault's text (its
 * number form is built from its digits), else the value as typed, which a
 * well-formed `leak:`, `image-drift:`, `kill:` or `retag` already is, a whole
 * number having one spelling.
 */
function givenFaultText(entry: GivenFault): string {
  return entry.fault.kind === 'fail' || entry.fault.kind === 'timeout' ? faultText(entry.fault) : entry.value
}

/**
 * De-duplicates parsed faults, given in argument order: a fault equal in its
 * normalized form to an earlier one is dropped, the first keeping its place
 * Equality is judged on the typed digits. `fail:` and
 * `timeout:` naming the same script, in either form, are a bad argument naming
 * both.
 */
export function normalizeFaults(given: readonly GivenFault[]): NormalizedFaults {
  const seen = new Set<string>()
  const faults: Fault[] = []
  const failures: ArgumentFailure[] = []
  const scriptFaults = new Map<string, GivenFault>()
  for (const entry of given) {
    const text = givenFaultText(entry)
    if (seen.has(text)) continue
    seen.add(text)
    faults.push(entry.fault)
    if (entry.fault.kind !== 'fail' && entry.fault.kind !== 'timeout') continue
    // After de-duplication a script has at most one fail: and one timeout:,
    // so the second of the two to arrive meets the first here, exactly once.
    const earlier = scriptFaults.get(entry.fault.script)
    if (earlier === undefined) {
      scriptFaults.set(entry.fault.script, entry)
    } else {
      failures.push({ position: entry.position, reason: failTimeoutConflictReason(earlier.value, entry.value, entry.fault.script) })
    }
  }
  return { faults, failures }
}

/** The `INJECTED (<faults>)` wrapper's fault text: the normalized faults in order, separated by single spaces. */
export function injectedFaultsText(faults: readonly Fault[]): string {
  return faults.map(faultText).join(' ')
}

/** The injected verdict's prefix, `INJECTED (<faults>): `. */
export function injectedVerdictPrefix(faults: readonly Fault[]): string {
  return `INJECTED (${injectedFaultsText(faults)}): `
}

// The `/ci` arguments and run kinds.
// Only the arguments decide: no environment variable or file sets a run
// option.

/** The `/ci` arguments parsed: an invocation, or every bad argument in argument order. */
export type ArgumentParse =
  | {
      readonly ok: true
      readonly invocation: Invocation
    }
  | {
      readonly ok: false
      readonly failures: readonly ArgumentFailure[]
    }

/** A numeric option's value, or the reason it is bad. */
function optionValue(option: '--shards' | '--shard-timeout', value: string): { readonly ok: true; readonly n: number } | { readonly ok: false; readonly reason: string } {
  if (!isWholeNumber(value)) return { ok: false, reason: notWholeNumberReason(option, value) }
  const n = Number(value)
  const max = option === SHARDS_OPTION ? MAX_SHARDS : MAX_SHARD_TIMEOUT_MINUTES
  if (n < OPTION_RANGE_MIN || n > max) return { ok: false, reason: outOfRangeReason(option, value) }
  return { ok: true, n }
}

/**
 * Parses the `/ci` arguments: options and
 * SCRIPT names in any order, each option taking the next argument as its
 * value, `--inject` repeatable. Gives the invocation, or every bad argument
 * in argument order. SCRIPT arguments are kept as given; whether they name
 * scripts is .
 */
export function parseCiArguments(args: readonly string[]): ArgumentParse {
  const failures: ArgumentFailure[] = []
  const scripts: string[] = []
  const given: GivenFault[] = []
  let shards: number | null = null
  let shardTimeoutMinutes: number | null = null
  let shardsSeen = false
  let shardTimeoutSeen = false
  let keepGoing = false
  let adCandidateDist: string | undefined
  for (let position = 0; position < args.length; position++) {
    const arg = args[position] as string
    if (arg === '--keep-going') {
      if (keepGoing) failures.push({ position, reason: '--keep-going is repeated' })
      keepGoing = true
      continue
    }
    if (!arg.startsWith('-')) {
      scripts.push(arg)
      continue
    }
    if (arg.startsWith('--') && arg.includes('=')) {
      const option = arg.slice(0, arg.indexOf('='))
      const reason = OPTION_NAMES.includes(option) ? optionEqualsFormReason(arg, option) : unknownOptionReason(arg)
      failures.push({ position, reason })
      continue
    }
    if (!OPTION_NAMES.includes(arg)) {
      failures.push({ position, reason: arg.startsWith('--') ? unknownOptionReason(arg) : notAnOptionReason(arg) })
      continue
    }
    if (position + 1 >= args.length) {
      failures.push({ position, reason: optionWithoutValueReason(arg) })
      continue
    }
    const optionPosition = position
    position++
    const value = args[position] as string
    if (arg === '--ad-candidate-dist') {
      if (adCandidateDist !== undefined) failures.push({ position: optionPosition, reason: '--ad-candidate-dist is repeated' })
      else if (!isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) failures.push({ position: optionPosition, reason: '--ad-candidate-dist needs an absolute directory path' })
      else adCandidateDist = value
      continue
    }
    if (arg === INJECT_OPTION) {
      const parsed = parseFault(value)
      if (parsed.ok) given.push({ position: optionPosition, value, fault: parsed.fault })
      else failures.push({ position: optionPosition, reason: parsed.reason })
      continue
    }
    const option = arg === SHARDS_OPTION ? SHARDS_OPTION : SHARD_TIMEOUT_OPTION
    const seen = option === SHARDS_OPTION ? shardsSeen : shardTimeoutSeen
    if (option === SHARDS_OPTION) shardsSeen = true
    else shardTimeoutSeen = true
    if (seen) {
      failures.push({ position: optionPosition, reason: repeatedOptionReason(option, value) })
      continue
    }
    const parsed = optionValue(option, value)
    if (!parsed.ok) {
      failures.push({ position: optionPosition, reason: parsed.reason })
      continue
    }
    if (option === SHARDS_OPTION) shards = parsed.n
    else shardTimeoutMinutes = parsed.n
  }
  const normalized = normalizeFaults(given)
  const allFailures = [...failures, ...normalized.failures].sort((a, b) => a.position - b.position)
  if (allFailures.length > 0) return { ok: false, failures: allFailures }
  return {
    ok: true,
    invocation: {
      keepGoing,
      ...(adCandidateDist === undefined ? {} : { adCandidateDist }),
      args: [...args],
      scripts,
      shards,
      shardTimeoutMinutes,
      faults: normalized.faults,
      givenFaults: given,
    },
  }
}

/** An ordinary full run: no SCRIPT argument and no candidate overlay. */
export function isFullRun(invocation: Invocation): boolean {
  return invocation.scripts.length === 0 && !invocation.adCandidateDist
}

/** A non-gate selection: SCRIPT arguments or an explicit candidate overlay. */
export function isSelectiveRun(invocation: Invocation): boolean {
  return invocation.scripts.length > 0 || !!invocation.adCandidateDist
}

/** An injected run: at least one `--inject` (Terms). */
export function isInjectedRun(invocation: Invocation): boolean {
  return invocation.faults.length > 0
}

/** A default full run: `/ci` with no arguments at all (Terms). */
export function isDefaultFullRun(invocation: Invocation): boolean {
  return invocation.args.length === 0
}

/** Gate-eligible: a full run without `--inject`, with or without `--shards` or `--shard-timeout`. */
export function isGateEligible(invocation: Invocation): boolean {
  return isFullRun(invocation) && !isInjectedRun(invocation)
}

/** Only a default full run can be a cap source. */
export function isCapSourceEligible(invocation: Invocation): boolean {
  return isDefaultFullRun(invocation)
}

/** The run's kind as a reservation records it. */
export function runKindOf(invocation: Invocation): RunKind {
  return isSelectiveRun(invocation) ? 'selective' : 'full'
}

// Canonical order: test-1; then test-2, test-3 and test-4,
// each when present; then every other script by ascending number, so test-0
// follows test-4. Numbers are compared, never text.

/** A script number's place group: 0 for test-1, 1 for test-2 to test-4, 2 for every other. */
function canonicalGroup(n: number): number {
  if (n === 1) return 0
  return n >= 2 && n <= 4 ? 1 : 2
}

/** Compares two script numbers in canonical order. */
export function compareCanonicalNumbers(a: number, b: number): number {
  const group = canonicalGroup(a) - canonicalGroup(b)
  if (group !== 0) return group
  return a < b ? -1 : a > b ? 1 : 0
}

/** Compares two script names, number forms and file names alike, in canonical order by their numbers. A name that is neither sorts after every script name, and two such names compare equal. */
export function compareCanonical(a: string, b: string): number {
  const na = scriptNameNumber(a)
  const nb = scriptNameNumber(b)
  if (na === null || nb === null) return (na === null ? 1 : 0) - (nb === null ? 1 : 0)
  return compareCanonicalNumbers(na, nb)
}

/** A new list of the names in canonical order (a stable sort). */
export function sortCanonical<T extends string>(names: readonly T[]): T[] {
  return [...names].sort(compareCanonical)
}

// Credentials and child environments. No value
// handled here is written to any sink.

/** The environment a child is given, or the runner's own as `RunnerDeps.env` holds it. */
export type ChildEnvironmentSource = Readonly<Record<string, string | undefined>>

/** The variables that are never secret, whatever they hold. */
export const NON_SECRET_VARIABLES: readonly string[] = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL', 'CODEX_TEST_MODEL', CODEX_HOST_CONFIG_KEYS_ENV]

/** A child's environment: the given one, unchanged, its unset entries left out. */
export function childEnvironment(env: ChildEnvironmentSource): Record<string, string> {
  const child: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) child[name] = value
  }
  return child
}

/** A CI family is authoritative even when explicitly empty. */
function usesCiAnthropic(env: ChildEnvironmentSource): boolean {
  return ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL'].some(name => env[name] !== undefined) || env.ANTHROPIC_API_KEY === undefined
}

/** The Docker child may forward CI credentials, but never also transport the
 * operator's unused native family into a CI container. No host env mutation. */
function shardChildEnvironment(env: ChildEnvironmentSource): Record<string, string> {
  const child = childEnvironment(env)
  const ci = usesCiAnthropic(env)
  if (!env[ci ? 'CI_ANTHROPIC_API_KEY' : 'ANTHROPIC_API_KEY']) {
    // A keyless selection must not activate the entrypoint's Claude routing,
    // even when a model/base URL (or an unrelated family variable) is set.
    for (const name of Object.keys(child)) {
      if (/^(CI_)?ANTHROPIC_/.test(name)) delete child[name]
    }
  } else if (ci) {
    for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL']) delete child[name]
  }
  return child
}

/** `<$HOME>/.config/gh-personal`, `<$HOME>` being `HOME` in the given environment, as the base-build step forms it. */
export function ghPersonalConfigDir(env: ChildEnvironmentSource): string {
  return `${env.HOME ?? ''}/${GH_PERSONAL_CONFIG_SUBPATH}`
}

/** The first `gh auth token` lookup's environment: the child environment plus `GH_CONFIG_DIR`, its one exception. */
export function firstTokenLookupEnvironment(env: ChildEnvironmentSource): Record<string, string> {
  return { ...childEnvironment(env), GH_CONFIG_DIR: ghPersonalConfigDir(env) }
}

/** Optional overall budget shared by both credential lookup attempts. */
export interface TokenLookupLimit {
  readonly timeoutMs: number
  readonly clock: RunnerClock
}
interface TokenLookupDeadline { readonly atMs: number; readonly clock: RunnerClock }

/** One `gh auth token` run, ignoring output that arrives after the optional deadline. */
async function runTokenLookup(spawn: SpawnFn, env: Record<string, string>, cwd: string, deadline?: TokenLookupDeadline): Promise<string | null> {
  let timer: unknown
  try {
    const timeoutMs = deadline ? deadline.atMs - deadline.clock.now() : undefined
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) return null
    const work = spawn({ argv: [...GH_AUTH_TOKEN_ARGV], env, cwd, ownProcessGroup: false, ...(timeoutMs === undefined ? {} : { timeoutMs }) }).result
    const result = deadline ? await Promise.race([work, new Promise<null>(resolve => {
      timer = deadline.clock.setTimeout(() => resolve(null), Math.max(0, deadline.atMs - deadline.clock.now()))
    })]) : await work
    if (!result || (deadline && deadline.clock.now() >= deadline.atMs) || result.exitCode !== 0) return null
    const token = new TextDecoder().decode(result.stdout).replace(/\n+$/, '')
    return token === '' ? null : token
  } catch {
    // A spawn that throws is a failing gh: no credential.
    return null
  } finally {
    if (timer !== undefined) deadline!.clock.clearTimeout(timer)
  }
}

/**
 * The base-build token, found as the base-build step finds it: `gh auth token` with `GH_CONFIG_DIR` at `<$HOME>/.config/gh-personal`,
 * then, only when that fails or gives nothing, plain `gh auth token`. Each
 * runs through the given spawn function with the environment derived from
 * `env`, in `cwd`; null when neither gives a credential.
 * With a limit, both attempts share its clock deadline; each process is
 * killed by the spawn's timeout and late output is ignored. Existing callers
 * without a limit retain the unbounded base-build lookup.
 *
 * `cwd` is the worktree root the base-build step runs in, because `gh` may
 * pick its token from the working directory (a `gh` wrapper that routes by
 * the checkout's git origin): a lookup from elsewhere could miss the token
 * the step finds. The runner passes `RunnerDeps.worktreeRoot`; the reader
 * passes its own worktree root and runs it through its own spawn seam.
 */
export async function lookUpBaseBuildToken(spawn: SpawnFn, env: ChildEnvironmentSource, cwd: string, limit?: TokenLookupLimit): Promise<string | null> {
  const deadline = limit ? { atMs: limit.clock.now() + limit.timeoutMs, clock: limit.clock } : undefined
  const first = await runTokenLookup(spawn, firstTokenLookupEnvironment(env), cwd, deadline)
  if (first !== null) return first
  return runTokenLookup(spawn, childEnvironment(env), cwd, deadline)
}

/** What joins the secret set beside the environment's own credentials. */
export interface SecretSetExtras {
  /** The base-build token, when step 4 looked one up; null or absent otherwise. */
  readonly baseBuildToken?: string | null
  /** Pinned agent-director release lookup value, including unusable values, only at the minimum scan length. */
  readonly latestCheckCredential?: string | null
  /** Variables later passed to a shard that hold a key or token, by name; `ANTHROPIC_BASE_URL` and `ANTHROPIC_MODEL` are skipped. */
  readonly shardVariables?: Readonly<Record<string, string | undefined>>
}

/**
 * The secret credentials' values: `ANTHROPIC_API_KEY`;
 * `GH_TOKEN` when set; the base-build token when one was looked up; a pinned agent-director release
 * lookup value at least SECRET_MIN_LENGTH characters long; and the extra shard
 * variables' values. Never an empty string, and never the value
 * of `ANTHROPIC_BASE_URL` or `ANTHROPIC_MODEL` as such.
 */
export function secretCredentialSet(env: ChildEnvironmentSource, extras: SecretSetExtras = {}): ReadonlySet<string> {
  const values = new Set<string>()
  const add = (value: string | null | undefined): void => {
    if (value !== undefined && value !== null && value !== '') values.add(value)
  }
  add(env.ANTHROPIC_API_KEY)
  add(env.CI_ANTHROPIC_API_KEY)
  add(env.GH_TOKEN)
  add(extras.baseBuildToken)
  if (extras.latestCheckCredential != null && !isShortBaseBuildToken(extras.latestCheckCredential)) add(extras.latestCheckCredential)
  for (const [name, value] of Object.entries(extras.shardVariables ?? {})) {
    if (!NON_SECRET_VARIABLES.includes(name)) add(value)
  }
  return values
}

// --- 4/ : RUN_ID and its time, the run-directory path, the status file, owners and liveness ---

const MS_PER_SECOND = 1_000
const MS_PER_MINUTE = 60_000

/** A UTC time, `YYYY-MM-DDTHH:MM:SSZ`; groups 1–6 are its fields (Terms). */
const UTC_TIME_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z$/

/** A line break, which no one-line text may hold. */
const LINE_BREAK_PATTERN = /[\r\n]/

/** A whole number above 0 written in decimal digits, as a PID is written in names and labels. */
const PID_TEXT_PATTERN = /^[1-9][0-9]*$/

/** The epoch milliseconds of a UTC calendar moment, or null when the fields name no real moment (February 30, month 13, hour 24, second 60). */
function calendarMomentMs(fields: readonly string[]): number | null {
  const [year, month, day, hour, minute, second] = fields.map(Number)
  if (year === undefined || month === undefined || day === undefined || hour === undefined || minute === undefined || second === undefined) return null
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, 0)
  const real =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  return real ? date.getTime() : null
}

/**
 * The RUN_ID's time in epoch milliseconds, or null when
 * `value` is no RUN_ID: not of `RUN_ID_PATTERN`'s shape, or naming no real
 * moment of the calendar.
 */
export function runIdTimeMs(value: string): number | null {
  const match = RUN_ID_PATTERN.exec(value)
  return match === null ? null : calendarMomentMs(match.slice(1, 7))
}

/** Whether `value` is a RUN_ID. */
export function isRunId(value: string): boolean {
  return runIdTimeMs(value) !== null
}

/** A moment as a UTC time, `YYYY-MM-DDTHH:MM:SSZ`, in whole seconds rounded down (Terms). Throws for a moment that is no date. */
export function formatUtcTime(epochMs: number): string {
  if (!Number.isFinite(epochMs)) throw new Error(`formatUtcTime: not a moment: ${epochMs}`)
  const wholeSecondsMs = Math.floor(epochMs / MS_PER_SECOND) * MS_PER_SECOND
  return new Date(wholeSecondsMs).toISOString().replace(/\.000Z$/, 'Z')
}

/** A UTC time's epoch milliseconds, or null when `text` is no UTC time (Terms). */
export function parseUtcTimeMs(text: string): number | null {
  const match = UTC_TIME_PATTERN.exec(text)
  return match === null ? null : calendarMomentMs(match.slice(1, 7))
}

/**
 * The system temp directory: `$TMPDIR` when it is set and not empty, else
 * `/tmp`, a trailing slash ignored. rule only; not
 * /ci-live's.
 */
export function systemTempDir(env: Readonly<Record<string, string | undefined>>): string {
  const value = env.TMPDIR
  if (value === undefined || value === '') return DEFAULT_TEMP_DIR
  const trimmed = value.replace(/\/+$/, '')
  return trimmed === '' ? '/' : trimmed
}

/** Resolve the existing parent before joining anything. Normalizing a
 * link followed by ".." first can select another directory. */
function physicalDirectory(path: string): string {
  try {
    const raw = realpathSync.native(path, { encoding: 'buffer' })
    const dir = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
    if (!lstatSync(dir).isDirectory()) throw new Error()
    return dir
  } catch { throw new Error(UNSAFE_ENTRY_REASON) }
}

/** Never resolve a pre-existing run leaf through a link. */
export function runDirPath(env: Readonly<Record<string, string | undefined>>, runId: string): string {
  if (!isRunId(runId)) throw new Error(`runDirPath: not a RUN_ID: ${JSON.stringify(runId)}`)
  return join(physicalDirectory(systemTempDir(env)), RUN_DIR_PREFIX + runId)
}

/** Bind the status to the original private directory and its parent.
 * A copied status or a reused pathname cannot authorize deletion. */
export function runDirectoryId(path: string): string {
  const parent = lstatSync(dirname(path), { bigint: true })
  const root = lstatSync(path, { bigint: true })
  if (!parent.isDirectory() || !root.isDirectory() || Number(root.uid) !== process.getuid?.() ||
      (root.mode & 0o777n) !== BigInt(RUN_DIR_MODE) || realpathSync.native(path) !== path) throw new Error(UNSAFE_ENTRY_REASON)
  return [parent.dev, parent.ino, root.dev, root.ino, root.birthtimeNs].join(':')
}

/** Minutes rounded to the nearest whole minute, halves up: 138.4 gives 138, 84.5 gives 85. */
export function roundMinutesHalfUp(minutes: number): number {
  return Math.floor(minutes + 0.5)
}

// The JSON shapes behind the run's strict parsers and ordered serializers:
// the status file here, the reservation and `results.json` in section 5. One
// shape gives both the exact keys and types a parser accepts and the key order
// a serializer writes, so the two never drift apart.

/** One JSON value's shape. */
type JsonShape =
  | {
      readonly kind: 'string'
      readonly what: string
      readonly test: ((value: string) => boolean) | null
    }
  | {
      readonly kind: 'number'
      readonly what: string
      readonly whole: boolean
      readonly min: number | null
    }
  | {
      readonly kind: 'boolean'
    }
  | {
      readonly kind: 'literal'
      readonly value: string | number | null
    }
  | {
      readonly kind: 'one-of'
      readonly options: readonly JsonShape[]
    }
  | {
      readonly kind: 'array'
      readonly item: JsonShape
    }
  | {
      /** Exactly these keys, written in this order. */
      readonly kind: 'object'
      readonly fields: Readonly<Record<string, JsonShape>>
    }
  | {
      /** Any keys, each holding `value`, written in sorted key order. */
      readonly kind: 'record'
      readonly value: JsonShape
    }

/** A strict parse: the value, or why the text is not one. */
export type ParseResult<T> =
  | {
      readonly ok: true
      readonly value: T
    }
  | {
      readonly ok: false
      readonly error: string
    }

function stringShape(what = 'a string', test: ((value: string) => boolean) | null = null): JsonShape {
  return { kind: 'string', what, test }
}

function lineShape(): JsonShape {
  return stringShape('a string without a line break', (value) => !LINE_BREAK_PATTERN.test(value))
}

function wholeShape(min = 0): JsonShape {
  return { kind: 'number', what: min === 0 ? 'a whole number' : `a whole number of at least ${min}`, whole: true, min }
}

function integerShape(): JsonShape {
  return { kind: 'number', what: 'an integer', whole: true, min: null }
}

function nonNegativeShape(): JsonShape {
  return { kind: 'number', what: 'a number of at least 0', whole: false, min: 0 }
}

function booleanShape(): JsonShape {
  return { kind: 'boolean' }
}

function literalShape(value: string | number | null): JsonShape {
  return { kind: 'literal', value }
}

function oneOfShape(...options: JsonShape[]): JsonShape {
  return { kind: 'one-of', options }
}

function literalsShape(values: readonly (string | number | null)[]): JsonShape {
  return oneOfShape(...values.map(literalShape))
}

function nullableShape(shape: JsonShape): JsonShape {
  return oneOfShape(shape, literalShape(null))
}

function arrayShape(item: JsonShape): JsonShape {
  return { kind: 'array', item }
}

function objectShape(fields: Readonly<Record<string, JsonShape>>): JsonShape {
  return { kind: 'object', fields }
}

function recordShape(value: JsonShape): JsonShape {
  return { kind: 'record', value }
}

function runIdShape(): JsonShape {
  return stringShape('a RUN_ID', isRunId)
}

function utcTimeShape(): JsonShape {
  return stringShape('a UTC time', (value) => parseUtcTimeMs(value) !== null)
}

/** Whether a JSON value is an object: not null, not an array. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** A JSON value's type, as a shape's base type names it. */
function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** The JSON type a shape's values have, or null for a choice of shapes. */
function shapeJsonType(shape: JsonShape): string | null {
  switch (shape.kind) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'array':
      return shape.kind
    case 'literal':
      return jsonTypeOf(shape.value)
    case 'object':
    case 'record':
      return 'object'
    case 'one-of':
      return null
  }
}

function describeShape(shape: JsonShape): string {
  switch (shape.kind) {
    case 'string':
    case 'number':
      return shape.what
    case 'boolean':
      return 'a boolean'
    case 'literal':
      return JSON.stringify(shape.value)
    case 'one-of':
      return shape.options.map(describeShape).join(' or ')
    case 'array':
      return 'an array'
    case 'object':
    case 'record':
      return 'an object'
  }
}

function shapePath(path: string): string {
  return path === '' ? 'the content' : path
}

/** Why `value` departs from `shape`, naming the first place it does; null when it matches. */
function shapeMismatch(value: unknown, shape: JsonShape, path: string): string | null {
  const where = shapePath(path)
  switch (shape.kind) {
    case 'string':
      return typeof value === 'string' && (shape.test === null || shape.test(value)) ? null : `${where} is not ${shape.what}`
    case 'number': {
      const fits =
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (!shape.whole || Number.isSafeInteger(value)) &&
        (shape.min === null || value >= shape.min)
      return fits ? null : `${where} is not ${shape.what}`
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `${where} is not a boolean`
    case 'literal':
      return value === shape.value ? null : `${where} is not ${JSON.stringify(shape.value)}`
    case 'one-of': {
      if (shape.options.some((option) => shapeMismatch(value, option, path) === null)) return null
      // Name the inner mismatch of the one option of the value's own JSON type.
      const sameType = shape.options.filter((option) => shapeJsonType(option) === jsonTypeOf(value))
      const only = sameType.length === 1 ? sameType[0] : undefined
      return only === undefined ? `${where} is not ${describeShape(shape)}` : shapeMismatch(value, only, path)
    }
    case 'array': {
      if (!Array.isArray(value)) return `${where} is not an array`
      for (const [index, item] of value.entries()) {
        const mismatch = shapeMismatch(item, shape.item, `${path}[${index}]`)
        if (mismatch !== null) return mismatch
      }
      return null
    }
    case 'object': {
      if (!isJsonObject(value)) return `${where} is not an object`
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(shape.fields, key)) return `${where} has an unexpected key ${JSON.stringify(key)}`
      }
      for (const [key, field] of Object.entries(shape.fields)) {
        if (!Object.hasOwn(value, key)) return `${where} has no key ${JSON.stringify(key)}`
        const mismatch = shapeMismatch(value[key], field, path === '' ? key : `${path}.${key}`)
        if (mismatch !== null) return mismatch
      }
      return null
    }
    case 'record': {
      if (!isJsonObject(value)) return `${where} is not an object`
      for (const [key, item] of Object.entries(value)) {
        const mismatch = shapeMismatch(item, shape.value, `${path}[${JSON.stringify(key)}]`)
        if (mismatch !== null) return mismatch
      }
      return null
    }
  }
}

/** A matching value rebuilt in its shape's key order, records' keys sorted, so serialized output is deterministic. */
function orderedByShape(value: unknown, shape: JsonShape): unknown {
  switch (shape.kind) {
    case 'one-of': {
      const option = shape.options.find((candidate) => shapeMismatch(value, candidate, '') === null)
      return option === undefined ? value : orderedByShape(value, option)
    }
    case 'array':
      return Array.isArray(value) ? value.map((item) => orderedByShape(item, shape.item)) : value
    case 'object':
      if (!isJsonObject(value)) return value
      return Object.fromEntries(Object.entries(shape.fields).map(([key, field]) => [key, orderedByShape(value[key], field)]))
    case 'record':
      if (!isJsonObject(value)) return value
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, orderedByShape(value[key], shape.value)]),
      )
    default:
      return value
  }
}

/** A value as its file's text: checked against its shape (throwing on a mismatch, so no writer writes a file its parser refuses), in the shape's key order, with a final line feed. */
function serializeShaped(what: string, value: unknown, shape: JsonShape): string {
  const mismatch = shapeMismatch(value, shape, '')
  if (mismatch !== null) throw new Error(`${what}: ${mismatch}`)
  return `${JSON.stringify(orderedByShape(value, shape), null, 2)}\n`
}

/** A file's text as JSON, or why it is not JSON. */
function parseJsonText(text: string): ParseResult<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch (err) {
    return { ok: false, error: `not JSON: ${dependencyErrorText(err)}` }
  }
}

/** A JSON value as `T` when it matches `shape` exactly. */
function checkedShape<T>(value: unknown, shape: JsonShape): ParseResult<T> {
  const mismatch = shapeMismatch(value, shape, '')
  return mismatch === null ? { ok: true, value: value as T } : { ok: false, error: mismatch }
}

// The status file.

/** What every status write of one run shares: who, since when, and the current deadline. */
export interface StatusBasis {
  readonly runId: string
  readonly pid: number
  readonly directoryId?: string
  /** The runner's start, epoch milliseconds. */
  readonly startMs: number
  readonly deadline: StatusDeadline
}

/** The deadline `minutes` after the start: its UTC time and epoch seconds, both rounded down to whole seconds, and its minutes rounded halves up. */
export function statusDeadline(startMs: number, minutes: number): StatusDeadline {
  const atMs = startMs + minutes * MS_PER_MINUTE
  return {
    utc: formatUtcTime(atMs),
    epochSeconds: Math.floor(atMs / MS_PER_SECOND),
    minutes: roundMinutesHalfUp(minutes),
  }
}

/** The status of a run in phase `build`, `shards` or `merge`: no `refusal`. */
export function buildStatus(basis: StatusBasis, phase: ActiveStatus['phase']): ActiveStatus {
  return {
    version: STATUS_FORMAT_VERSION,
    runId: basis.runId,
    pid: basis.pid,
    ...(basis.directoryId === undefined ? {} : { directoryId: basis.directoryId }),
    startedAt: formatUtcTime(basis.startMs),
    phase,
    deadline: basis.deadline,
  }
}

/** The status of a refused run, phase `refused` with its refusal. */
export function buildRefusedStatus(basis: StatusBasis, refusal: Refusal): RefusedStatus {
  return { ...buildStatus(basis, 'build'), phase: 'refused', refusal }
}

/**
 * A refusal. `reason` may be the refusal's whole first
 * line: its `NOT RUN: ` is dropped and, when there is a kind, its `<kind>: `.
 * Throws when the summary or a detail holds a line break: a caller renders an
 * argument on one line before it reaches a refusal.
 */
export function buildRefusal(kind: RefusalKind, reason: string, details: readonly string[] = []): Refusal {
  let summary = reason.startsWith(NOT_RUN_PREFIX) ? reason.slice(NOT_RUN_PREFIX.length) : reason
  const kindPrefix = kind === null ? null : `${kind}: `
  if (kindPrefix !== null && summary.startsWith(kindPrefix)) summary = summary.slice(kindPrefix.length)
  if (LINE_BREAK_PATTERN.test(summary)) throw new Error('buildRefusal: the summary holds a line break')
  for (const [index, detail] of details.entries()) {
    if (LINE_BREAK_PATTERN.test(detail)) throw new Error(`buildRefusal: detail ${index + 1} holds a line break`)
  }
  return { kind, summary, details: [...details] }
}

/** A refusal's first line, `NOT RUN: <reason>`, the reason being `<kind>: <summary>` when it has a kind. */
export function refusalLine(refusal: Refusal): string {
  return `${NOT_RUN_PREFIX}${refusal.kind === null ? '' : `${refusal.kind}: `}${refusal.summary}`
}

/** The status file's shape for one phase group: exactly keys, in its order. */
function statusShape(refused: boolean, identified: boolean): JsonShape {
  const activePhases: readonly ActiveStatus['phase'][] = ['build', 'shards', 'merge']
  const refusalKinds: readonly RefusalKind[] = ['memory', 'disk', 'cpu', null]
  const refusedPhase: RefusedStatus['phase'] = 'refused'
  const deadline = objectShape({
    utc: utcTimeShape(),
    epochSeconds: wholeShape(),
    minutes: wholeShape(),
  })
  const common = {
    version: literalShape(STATUS_FORMAT_VERSION),
    runId: runIdShape(),
    pid: wholeShape(1),
    ...(identified ? { directoryId: stringShape('a run directory identity', text => /^\d+(?::\d+){4}$/.test(text)) } : {}),
    startedAt: utcTimeShape(),
  }
  if (!refused) return objectShape({ ...common, phase: literalsShape(activePhases), deadline })
  return objectShape({
    ...common,
    phase: literalShape(refusedPhase),
    deadline,
    refusal: objectShape({
      kind: literalsShape(refusalKinds),
      summary: lineShape(),
      details: arrayShape(lineShape()),
    }),
  })
}

/** Why a status object departs from the contract, or null when it does not. */
function statusMismatch(value: unknown): string | null {
  const refused = isJsonObject(value) && value.phase === 'refused'
  const mismatch = shapeMismatch(value, statusShape(refused, isJsonObject(value) && Object.hasOwn(value, 'directoryId')), '')
  if (mismatch !== null) return mismatch
  const deadline = (value as RunStatus).deadline
  if (parseUtcTimeMs(deadline.utc) !== deadline.epochSeconds * MS_PER_SECOND) return 'deadline.utc and deadline.epochSeconds name different moments'
  return null
}

/** The status file's text: exactly its keys in the contract order. Throws for a status that departs from that shape. */
export function serializeStatus(status: RunStatus): string {
  const mismatch = statusMismatch(status)
  if (mismatch !== null) throw new Error(`serializeStatus: ${mismatch}`)
  return `${JSON.stringify(orderedByShape(status, statusShape(status.phase === 'refused', status.directoryId !== undefined)), null, 2)}\n`
}

/** A status file's text, parsed strictly: exact keys, `version` 1, the types and the phase values. Anything else counts as no status file. */
export function parseStatus(text: string): ParseResult<RunStatus> {
  const json = parseJsonText(text)
  if (!json.ok) return json
  const mismatch = statusMismatch(json.value)
  return mismatch === null ? { ok: true, value: json.value as RunStatus } : { ok: false, error: mismatch }
}

/** Replaces the run directory's status file whole: a temporary file in the run directory, then a rename. A failed write leaves the previous file as it was. */
export function writeStatusFile(runDir: string, status: RunStatus): WriteResult {
  let text: string
  try {
    text = serializeStatus(status)
  } catch (err) {
    return { ok: false, error: dependencyErrorText(err) }
  }
  return writeWholeFile(runDir, STATUS_FILE_NAME, text)
}

/** The run directory's status file, or null for no status file: missing, unreadable, unparseable or of another shape. */
export function readStatusFile(runDir: string): RunStatus | null {
  const read = readFileText(join(runDir, STATUS_FILE_NAME))
  if (read.kind !== 'text') return null
  const parsed = parseStatus(read.text)
  return parsed.ok ? parsed.value : null
}

// Owners and liveness (Terms).

/** An owner's text, `<RUN_ID>-<PID>`. */
export function formatOwner(owner: Owner): string {
  return `${owner.runId}-${owner.pid}`
}

/** An owner parsed from the right of `<RUN_ID>-<PID>`, so the RUN_ID's own hyphen never confuses the PID; null when malformed. */
export function parseOwner(text: string): Owner | null {
  const at = text.lastIndexOf('-')
  if (at < 0) return null
  const runId = text.slice(0, at)
  const pidText = text.slice(at + 1)
  if (!isRunId(runId) || !PID_TEXT_PATTERN.test(pidText)) return null
  const pid = Number(pidText)
  return Number.isSafeInteger(pid) ? { runId, pid } : null
}

/** The owner label as a `--label` argument and a filter, `cscb-ci-owner=<RUN_ID>-<PID>` (Terms). */
export function ownerLabel(owner: Owner): string {
  return `${OWNER_LABEL}=${formatOwner(owner)}`
}

/** What liveness needs: the PID liveness test and the `/proc` command-line read. `RunnerDeps` satisfies it, and so can the reader's own seam. */
export type OwnerLivenessProbe = Pick<RunnerDeps, 'isPidAlive' | 'readProcCmdline'>

/** Whether a command line holds an argument ending in `scripts/ci-run.ts` followed immediately by `runId`. */
export function isRunnerCommandLine(args: readonly string[], runId: string): boolean {
  return args.some((arg, index) => arg.endsWith(RUNNER_PATH_SUFFIX) && args[index + 1] === runId)
}

/**
 * Whether an owner is alive: only when its PID is a live
 * process whose command line holds an argument ending in `scripts/ci-run.ts`
 * followed immediately by its RUN_ID. Every other owner is dead: a gone PID, a
 * PID reused by another program or by a `/ci` runner with another RUN_ID, and
 * a PID whose command line cannot be read.
 */
export function isOwnerAlive(owner: Owner, probe: OwnerLivenessProbe): boolean {
  if (!probe.isPidAlive(owner.pid)) return false
  const cmdline = probe.readProcCmdline(owner.pid)
  return cmdline.kind === 'value' && isRunnerCommandLine(cmdline.value, owner.runId)
}

/** An owner read from labels: alive, dead (its owner null when the label is missing or malformed), or no run's at all. */
export type LabelledOwner =
  | {
      readonly kind: 'alive'
      readonly owner: Owner
    }
  | {
      readonly kind: 'dead'
      readonly owner: Owner | null
    }
  | {
      readonly kind: 'no-run'
    }

function judgedLabelOwner(value: string | undefined, probe: OwnerLivenessProbe): LabelledOwner {
  const owner = value === undefined ? null : parseOwner(value)
  if (owner === null) return { kind: 'dead', owner: null }
  return isOwnerAlive(owner, probe) ? { kind: 'alive', owner } : { kind: 'dead', owner }
}

function labelValue(labels: Readonly<Record<string, string>> | null, name: string): string | undefined {
  return labels !== null && Object.hasOwn(labels, name) ? labels[name] : undefined
}

/** A container's owner from its labels: a `cscb-ci=1` container whose owner label is missing, empty or malformed has a dead owner; a container without `cscb-ci=1` is no run's. */
export function containerLabelOwner(labels: Readonly<Record<string, string>> | null, probe: OwnerLivenessProbe): LabelledOwner {
  if (labelValue(labels, CI_LABEL) !== CI_LABEL_VALUE) return { kind: 'no-run' }
  return judgedLabelOwner(labelValue(labels, OWNER_LABEL), probe)
}

/** An image's owner from its labels: a malformed owner label is a dead owner; an image without one belongs to no run. */
export function imageLabelOwner(labels: Readonly<Record<string, string>> | null, probe: OwnerLivenessProbe): LabelledOwner {
  const value = labelValue(labels, OWNER_LABEL)
  if (value === undefined) return { kind: 'no-run' }
  return judgedLabelOwner(value, probe)
}

/** A run-private tag's owner and role. */
export interface RunTag {
  readonly owner: Owner
  readonly role: RunTagRole
}

/** A run-private tag, `cscb-ci-run:<RUN_ID>-<PID>-<role>`. */
export function formatRunTag(owner: Owner, role: RunTagRole): string {
  return `${RUN_TAG_REPOSITORY}:${formatOwner(owner)}-${role}`
}

/** A run-private tag's owner and role, or null for a tag of any other shape, such as `cscb-ci:latest`, `cscb-ci-base:v7` or `cscb-ci-l5:m5`. */
export function parseRunTag(tag: string): RunTag | null {
  const prefix = `${RUN_TAG_REPOSITORY}:`
  if (!tag.startsWith(prefix)) return null
  const rest = tag.slice(prefix.length)
  const at = rest.lastIndexOf('-')
  if (at < 0) return null
  const roleText = rest.slice(at + 1)
  const role = RUN_TAG_ROLES.find((candidate) => candidate === roleText)
  if (role === undefined) return null
  const owner = parseOwner(rest.slice(0, at))
  return owner === null ? null : { owner, role }
}

// ---------------------------------------------------------------------------
// 5. File formats
// ---------------------------------------------------------------------------

// --- 5/ : reservation and results formats, verdict write, result-file reading, in-shard records, runner log ---

/** A write's outcome: done, or failed with its error on one line. */
export type WriteResult =
  | {
      readonly ok: true
    }
  | {
      readonly ok: false
      readonly error: string
    }

/** A file's text read read-only: its content, missing, or unreadable with the error on one line. */
export type FileTextRead =
  | {
      readonly kind: 'text'
      readonly text: string
    }
  | {
      readonly kind: 'missing'
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }

/** A path check alone cannot authorize I/O on an already open file. */
function checkedRunnerFile(fd: number, path: string) {
  const file = statScannedFile(fd)
  const entry = lstatSync(path)
  if (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid?.() ||
      !entry.isFile() || entry.nlink !== 1 || entry.uid !== file.uid ||
      entry.dev !== file.dev || entry.ino !== file.ino) throw new Error(UNSAFE_ENTRY_REASON)
  return file
}

/** Reject aliases before opening, then verify the actual descriptor before
 * any I/O. In particular, late results must never read a successor's login.
 * A log may be created only on the first append, then keeps its identity. */
function openRunnerFile(path: string, append?: { dev: number; ino: number } | null): number {
  const parent = dirname(path)
  if (realpathSync.native(parent) !== resolve(parent)) throw new Error(UNSAFE_ENTRY_REASON)
  const entry = lstatEvidenceEntry(path, { throwIfNoEntry: false })
  if (entry && (!entry.isFile() || entry.nlink !== 1 || entry.uid !== process.getuid!())) throw new Error(UNSAFE_ENTRY_REASON)
  const flags = append === undefined ? fsConstants.O_RDONLY :
    fsConstants.O_WRONLY | fsConstants.O_APPEND | (append === null && !entry ? fsConstants.O_CREAT | fsConstants.O_EXCL : 0)
  const fd = openScannedFile(path, flags | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK, WRITTEN_FILE_MODE)
  try {
    const file = checkedRunnerFile(fd, path)
    if ((entry && (file.dev !== entry.dev || file.ino !== entry.ino)) ||
        (append !== undefined && (file.mode & 0o7777) !== WRITTEN_FILE_MODE) ||
        (append && (file.dev !== append.dev || file.ino !== append.ino))) throw new Error(UNSAFE_ENTRY_REASON)
    return fd
  } catch (error) {
    closeScannedFile(fd)
    throw error
  }
}

function readRunnerBytes(path: string): Buffer {
  const fd = openRunnerFile(path)
  try { return readFileSync(fd) } finally { closeScannedFile(fd) }
}

/** A file's text, read-only. Missing only when the path does not exist; any other failure is unreadable. */
export function readFileText(path: string): FileTextRead {
  try {
    return { kind: 'text', text: readRunnerBytes(path).toString('utf8') }
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return { kind: 'missing' }
    return { kind: 'unreadable', error: UNSAFE_ENTRY_REASON }
  }
}

/** The temporary file a whole-file write of `fileName` goes through: a dot name, never a reservation name. */
export function atomicTempFileName(fileName: string): string {
  return `.${fileName}.tmp`
}

/**
 * Replaces `dir/fileName` whole: writes a temporary file in the same
 * directory, then renames it over the target, so a reader sees the old file
 * or the new one and never a partial one. A failed write removes its
 * temporary file where it can and leaves the previous file as it was. The
 * status file, the verdict, the reservation and a rewrite of the results and
 * summary all go through it.
 * A temporary file left by an interrupted write, or a link planted at its
 * name, is removed first (the link itself, never what it points to), and the
 * temporary file is then created exclusively, so the file written is always a
 * new one at `WRITTEN_FILE_MODE` and a link there is never followed.
 * The runner cannot use `src/atomic-write.ts`: forbids it loading `src/`.
 */
export function writeWholeFile(dir: string, fileName: string, content: string): WriteResult {
  const target = join(dir, fileName)
  const temp = join(dir, atomicTempFileName(fileName))
  try {
    rmSync(temp, { force: true })
    writeFileSync(temp, content, { mode: WRITTEN_FILE_MODE, flag: 'wx' })
    renameSync(temp, target)
    return { ok: true }
  } catch (err) {
    try {
      rmSync(temp, { force: true })
    } catch {
      // The write already failed; that failure is the one reported.
    }
    return { ok: false, error: `writing ${target} failed: ${dependencyErrorText(err)}` }
  }
}

/** Writes `verdict.txt` whole, its one line then a line feed: a temporary file in the run directory, then a rename. A line holding a line break is refused. */
export function writeVerdictFile(runDir: string, line: string): WriteResult {
  if (LINE_BREAK_PATTERN.test(line)) return { ok: false, error: 'the verdict line holds a line break' }
  return writeWholeFile(runDir, VERDICT_FILE_NAME, `${line}\n`)
}

// Reservations and results.json.

/** A reservation's file name, `<RUN_ID>-<PID>.json`. */
export function reservationFileName(owner: Owner): string {
  return `${formatOwner(owner)}${RESERVATION_FILE_SUFFIX}`
}

/** The owner a reservation file name names, or null for a name that is no reservation name. */
export function reservationOwnerFromFileName(fileName: string): Owner | null {
  if (!fileName.endsWith(RESERVATION_FILE_SUFFIX)) return null
  return parseOwner(fileName.slice(0, -RESERVATION_FILE_SUFFIX.length))
}

/** Whether a name beside the lock is a reservation name; any other file there is ignored. */
export function isReservationFileName(fileName: string): boolean {
  return reservationOwnerFromFileName(fileName) !== null
}

/** The temporary file a reservation write goes through, whose name is never a reservation name. */
export function reservationTempFileName(owner: Owner): string {
  return atomicTempFileName(reservationFileName(owner))
}

function reservationShape(): JsonShape {
  const kinds: readonly RunKind[] = ['full', 'selective']
  return objectShape({
    version: literalShape(RESERVATION_FORMAT_VERSION),
    runId: runIdShape(),
    pid: wholeShape(1),
    shards: wholeShape(),
    memoryBytes: wholeShape(),
    cpus: wholeShape(),
    kind: literalsShape(kinds),
  })
}

/** A reservation's file text: exactly keys, in its order. Throws for a reservation of another shape. */
export function serializeReservation(reservation: Reservation): string {
  return serializeShaped('serializeReservation', reservation, reservationShape())
}

/** A reservation file's text, parsed strictly: exact keys, `version` 1, whole numbers, `kind` full or selective. */
export function parseReservation(text: string): ParseResult<Reservation> {
  const json = parseJsonText(text)
  return json.ok ? checkedShape<Reservation>(json.value, reservationShape()) : json
}

function hexShape(length: number): JsonShape {
  return stringShape(`${length} lowercase hexadecimal characters`, (value) => isLowerHex(value, length))
}

function inspectionShape(): JsonShape {
  const fields = {
    name: stringShape(),
    imageId: stringShape(),
    mounts: arrayShape(
      objectShape({
        source: stringShape(),
        target: stringShape(),
        readOnly: booleanShape(),
      }),
    ),
    networkMode: stringShape(),
    pidMode: stringShape(),
    ipcMode: stringShape(),
    privileged: booleanShape(),
    memoryBytes: integerShape(),
    memorySwapBytes: integerShape(),
    pidsLimit: nullableShape(integerShape()),
    nanoCpus: integerShape(),
    labels: recordShape(stringShape()),
    autoRemove: booleanShape(),
  }
  return oneOfShape(objectShape(fields), objectShape({ ...fields, codexTmpfs: literalShape(CODEX_TMPFS) }))
}

function workingSetReadingShape(): JsonShape {
  return objectShape({
    bytes: wholeShape(),
    anonBytes: wholeShape(),
    activeFileBytes: wholeShape(),
  })
}

const FULL_CODEX_SCRIPT = 'test-41-fmk-real-codex.sh'
const CODEX_MODEL_PATTERN = /^[A-Za-z0-9._:/-]+$/

// The host checks the artifact identity independently of the selected image.
export const CODEX_RELEASE = {
  version: CODEX_VERSION,
  target: 'x86_64-unknown-linux-musl',
  archiveSha256: '415bdd1152999b6d54c36986fb8f0b6fcf0ed6dfd1fdeab6f3137273cf1eb3cf',
  executable: `/opt/codex/${CODEX_VERSION}/bin/codex`,
} as const

export interface CodexImageProof {
  readonly imageId: string
  readonly install: typeof CODEX_RELEASE
}

function codexNativeShape(): JsonShape {
  return objectShape({
    imageId: stringShape('a pinned image ID', value => IMAGE_ID_PATTERN.test(value)),
    install: objectShape({
      version: literalShape(CODEX_RELEASE.version),
      target: literalShape(CODEX_RELEASE.target),
      archiveSha256: literalShape(CODEX_RELEASE.archiveSha256),
      executable: literalShape(CODEX_RELEASE.executable),
    }),
  })
}

export function isCodexImageProof(value: unknown): value is CodexImageProof {
  return checkedShape<CodexImageProof>(value, codexNativeShape()).ok
}

/** Strict results.json keys and nesting. Counts and bytes are whole numbers. */
function resultsShape(): JsonShape {
  const scriptResults: readonly ResultsScript['result'][] = ['pass', 'fail', 'notrun']
  const scriptFields = {
    script: stringShape(), shard: wholeShape(1), result: literalsShape(scriptResults),
    seconds: nullableShape(nonNegativeShape()), failLine: nullableShape(stringShape()),
  }
  const anonPeakMarks: readonly ResultsAnonPeak['mark'][] = [null, 'partial', 'unknown']
  const mode = stringShape('a four-digit octal mode', (value) => /^[0-7]{4}$/.test(value))
  const sha256 = hexShape(SHA256_HEX_LENGTH)
  return objectShape({
    codexNative: nullableShape(codexNativeShape()),
    codexModel: nullableShape(stringShape('a Codex model', value => CODEX_MODEL_PATTERN.test(value))),
    version: literalShape(RESULTS_FORMAT_VERSION),
    runId: runIdShape(),
    pid: wholeShape(1),
    packageSha256: nullableShape(sha256),
    images: objectShape({
      pinned: nullableShape(stringShape()),
      drift: nullableShape(stringShape()),
      retag: nullableShape(stringShape()),
      retagMoved: booleanShape(),
    }),
    verdict: stringShape(),
    invocation: objectShape({
      args: arrayShape(stringShape()),
      selective: booleanShape(),
      faults: arrayShape(stringShape()),
    }),
    scripts: arrayShape(oneOfShape(objectShape(scriptFields), objectShape({ ...scriptFields, notrunReason: stringShape('a notrun reason', isNotrunReason) }))),
    shards: arrayShape(
      objectShape({
        shard: wholeShape(1),
        assigned: arrayShape(stringShape()),
        expectedSeconds: nonNegativeShape(),
        limitMinutes: nonNegativeShape(),
        endedNormally: booleanShape(),
        end: stringShape(),
        seconds: nullableShape(nonNegativeShape()),
        anonPeak: objectShape({
          bytes: nullableShape(wholeShape()),
          pageCacheBytes: nullableShape(wholeShape()),
          mark: literalsShape(anonPeakMarks),
        }),
        peakPids: nullableShape(wholeShape()),
        final: objectShape({
          oomKilled: oneOfShape(booleanShape(), literalShape(UNREADABLE_READING)),
          oomKillCount: oneOfShape(wholeShape(), literalShape(UNREADABLE_READING)),
        }),
        failedReadings: wholeShape(),
        packageSha256: nullableShape(sha256),
        dependencyFingerprint: nullableShape(sha256),
        imageId: nullableShape(stringShape()),
        inspection: nullableShape(inspectionShape()),
        inspectionError: nullableShape(stringShape()),
      }),
    ),
    shardCount: objectShape({
      requested: wholeShape(),
      effective: wholeShape(),
      admitted: wholeShape(),
      started: wholeShape(),
      reasons: arrayShape(stringShape()),
    }),
    cap: objectShape({
      usedBytes: wholeShape(),
      peakBytes: nullableShape(wholeShape()),
      peakShard: nullableShape(wholeShape(1)),
      peakPageCacheBytes: nullableShape(wholeShape()),
      peakFromKill: nullableShape(booleanShape()),
      derivedBytes: nullableShape(wholeShape()),
      suffix: nullableShape(stringShape()),
    }),
    workingSet: objectShape({
      before: nullableShape(workingSetReadingShape()),
      peak: nullableShape(workingSetReadingShape()),
      after: nullableShape(workingSetReadingShape()),
    }),
    failedReadings: wholeShape(),
    modes: objectShape({
      runDir: mode,
      tarball: nullableShape(mode),
      shardDirs: recordShape(mode),
    }),
    failures: arrayShape(
      objectShape({
        line: stringShape(),
        shard: nullableShape(wholeShape(1)),
      }),
    ),
    skippedChecks: arrayShape(stringShape()),
    cleanupFailures: arrayShape(stringShape()),
    timing: objectShape({
      buildSeconds: nonNegativeShape(),
      baseBuildSeconds: nonNegativeShape(),
      totalSeconds: nonNegativeShape(),
    }),
    timingSummary: arrayShape(stringShape()),
  })
}

/** `results.json`'s text: exactly keys and nesting, in its order, records' keys sorted. Throws for results of another shape. */
export function serializeResults(results: Results): string {
  return serializeShaped('serializeResults', results, resultsShape())
}

type CodexGateEvidence = Pick<Results, 'codexNative' | 'codexModel' | 'scripts' | 'shards'> & {
  readonly images: Pick<ResultsImages, 'pinned'>
}

/** The runner and the results reader must agree before either can certify a full gate.
 * Result coverage checks the driver's model and native records against this same run identity. */
function codexEvidenceError(evidence: CodexGateEvidence, fullPass: boolean): string | null {
  const { codexNative, codexModel, scripts, shards, images } = evidence
  if ((fullPass || codexNative) && (!isCodexImageProof(codexNative) || codexNative.imageId !== images.pinned ||
      !codexModel || !CODEX_MODEL_PATTERN.test(codexModel))) return 'Codex proof differs from run identity'
  for (const row of scripts) {
    if (row.result !== 'pass' || !isCodexScript(row.script)) continue
    const shard = shards.find(s => s.shard === row.shard)
    if (!codexNative || !shard?.assigned.includes(row.script) || shard.imageId !== codexNative.imageId ||
        shard.inspection?.imageId !== codexNative.imageId || shard.inspection.codexTmpfs !== CODEX_TMPFS) return 'Codex pass lacks matching image verification'
  }
  if (!fullPass) return null
  if (scripts.some(row => row.result !== 'pass' || row.failLine !== null || row.notrunReason !== undefined)) {
    return 'Full PASS contradicts the recorded script outcomes'
  }
  const rows = scripts.filter(row => row.script === FULL_CODEX_SCRIPT)
  const assigned = shards.filter(shard => shard.assigned.includes(FULL_CODEX_SCRIPT))
  const shard = assigned[0]
  if (rows.length !== 1 || assigned.length !== 1 || !shard || shard.shard !== rows[0]!.shard ||
      shards.filter(s => s.shard === shard.shard).length !== 1 || !shard.endedNormally || shard.end !== NORMAL_SHARD_END ||
      shard.inspectionError !== null || shard.assigned.length !== 2 || !isTestOneName(shard.assigned[0]!)) {
    return 'Full PASS requires a verified Test 41 on its dedicated shard'
  }
  return null
}

function checkedResults(value: unknown): ParseResult<Results> {
  const parsed = checkedShape<Results>(value, resultsShape())
  if (!parsed.ok) return parsed
  const results = parsed.value
  const fullPass = results.verdict === PASS_VERDICT
  if (fullPass) {
    const args = parseCiArguments(results.invocation.args)
    if (!args.ok || !isGateEligible(args.invocation) || results.invocation.selective || results.invocation.faults.length ||
        results.failures.length || results.skippedChecks.length) {
      return { ok: false, error: 'Full PASS contradicts the invocation or recorded outcomes' }
    }
  }
  const error = codexEvidenceError(results, fullPass)
  return error === null ? parsed : { ok: false, error }
}

/** Parse the complete version-1 contract, including the display lines. */
export function parseResults(text: string): ParseResult<Results> {
  const json = parseJsonText(text)
  return json.ok ? checkedResults(json.value) : json
}

/** Only the report can tolerate unreadable display lines. Never relax the proof or return unchecked timings. */
export function verifiedFullPassIdentity(value: unknown): Pick<Results, 'runId' | 'pid' | 'invocation'> | null {
  if (!isJsonObject(value) || value.verdict !== PASS_VERDICT) return null
  const parsed = checkedResults({ ...value, timingSummary: [] })
  if (!parsed.ok) return null
  const { runId, pid, invocation } = parsed.value
  return { runId, pid, invocation }
}

// Result files and the in-shard records.

/** A script's wall time as a result file writes it: digits, a point and exactly three digits (`21.347`, `0.512`). Throws for a negative or non-finite time. */
export function formatResultSeconds(seconds: number): string {
  const text = Number.isFinite(seconds) && seconds >= 0 ? seconds.toFixed(3) : ''
  if (!RESULT_SECONDS_PATTERN.test(text)) throw new Error(`formatResultSeconds: not a script time: ${seconds}`)
  return text
}

/** Reasons are closed tokens; dependency names use the same script grammar. */
export function isNotrunReason(reason: unknown): reason is string {
  return typeof reason === 'string' && (reason === 'fail-fast' || reason === 'unsafe-cleanup' ||
    (reason.startsWith('dependency:') && SCRIPT_FILE_NAME_PATTERN.test(reason.slice('dependency:'.length))))
}

/** One complete result-file line as its event, or null for a line of no known form. Fields are separated by single spaces. */
export function parseResultLine(line: string): ResultEvent | null {
  const fields = line.split(' ')
  const [word, fileName, result, seconds] = fields
  if (fields.length === 1 && word === RESULT_WORD_DONE) return { kind: RESULT_WORD_DONE }
  if (fileName === undefined || !SCRIPT_FILE_NAME_PATTERN.test(fileName)) return null
  if (fields.length === 2 && word === RESULT_WORD_START) return { kind: RESULT_WORD_START, fileName }
  if (fields.length === 2 && word === RESULT_WORD_NOTRUN) return { kind: RESULT_WORD_NOTRUN, fileName }
  if (fields.length === 3 && word === RESULT_WORD_NOTRUN && isNotrunReason(result)) return { kind: RESULT_WORD_NOTRUN, fileName, reason: result }
  if (fields.length !== 4 || word !== RESULT_WORD_END || seconds === undefined || !RESULT_SECONDS_PATTERN.test(seconds)) return null
  if (result === RESULT_WORD_PASS) return { kind: RESULT_WORD_END, fileName, result: RESULT_WORD_PASS, seconds: Number(seconds) }
  if (result === RESULT_WORD_FAIL) return { kind: RESULT_WORD_END, fileName, result: RESULT_WORD_FAIL, seconds: Number(seconds) }
  return null
}

/** One result-file line, without its line feed. Throws for an event no reader would read back, such as a bad file name. */
export function formatResultLine(event: ResultEvent): string {
  let line: string
  switch (event.kind) {
    case 'start':
      line = `${RESULT_WORD_START} ${event.fileName}`
      break
    case 'end':
      line = `${RESULT_WORD_END} ${event.fileName} ${event.result === 'pass' ? RESULT_WORD_PASS : RESULT_WORD_FAIL} ${formatResultSeconds(event.seconds)}`
      break
    case 'notrun':
      line = `${RESULT_WORD_NOTRUN} ${event.fileName}${event.reason === undefined ? '' : ` ${event.reason}`}`
      break
    case 'done':
      line = RESULT_WORD_DONE
      break
  }
  if (parseResultLine(line) === null) throw new Error(`formatResultLine: not a result-file line: ${JSON.stringify(line)}`)
  return line
}

/** A result file's text: each event's line, each ending in a line feed. */
export function formatResultFile(events: readonly ResultEvent[]): string {
  return events.map((event) => `${formatResultLine(event)}\n`).join('')
}

/** The injected-failure line a `fail:` fault's script log holds, `FAIL: <file name>: injected failure`. */
export function injectedFailureLine(fileName: string): string {
  return `${FAIL_PREFIX}${fileName}: ${INJECTED_FAILURE_TEXT}`
}

/**
 * A result file's text read by lines: a last line without its
 * line feed is still being written and is ignored; a complete line of no
 * known form, a carriage return included, makes the file unreadable.
 */
export function parseResultFileText(text: string): ResultFileRead {
  const lines = text.split('\n')
  // The last piece is the partial last line, or empty after a final line feed.
  lines.pop()
  const events: ResultEvent[] = []
  for (const [index, line] of lines.entries()) {
    const event = parseResultLine(line)
    if (event === null) return { kind: 'unreadable', error: `${RESULT_FILE_NAME} line ${index + 1} is of no result-file form` }
    events.push(event)
  }
  return { kind: 'events', events }
}

/** A shard's result file, `result.txt` in its shard subdirectory: its events, missing, or unreadable. A missing file is never unreadable. */
export function readResultFile(shardDir: string): ResultFileRead {
  const read = readFileText(join(shardDir, RESULT_FILE_NAME))
  if (read.kind === 'missing') return { kind: 'missing' }
  if (read.kind === 'unreadable') return { kind: 'unreadable', error: read.error }
  return parseResultFileText(read.text)
}

/** Whether `text` is exactly `length` lowercase hexadecimal characters. */
function isLowerHex(text: string, length: number): boolean {
  return text.length === length && /^[0-9a-f]*$/.test(text)
}

/** An in-shard hex record as read: its value, missing, or malformed (wrong length, uppercase, no final line feed, unreadable). */
export type HexRecordRead =
  | {
      readonly kind: 'value'
      readonly value: string
    }
  | {
      readonly kind: 'missing'
    }
  | {
      readonly kind: 'malformed'
      readonly error: string
    }

/** A hex record's text: `length` lowercase hexadecimal characters and one line feed (`canary.txt` 32, `package.sha256` and `dependency-fingerprint.txt` 64). Throws for a value of another form. */
export function formatHexRecord(value: string, length: number): string {
  if (!isLowerHex(value, length)) throw new Error(`formatHexRecord: not ${length} lowercase hexadecimal characters`)
  return `${value}\n`
}

/** A hex record's value from its text, or why it is malformed. */
export function parseHexRecord(text: string, length: number): ParseResult<string> {
  const value = text.endsWith('\n') ? text.slice(0, -1) : null
  if (value === null) return { ok: false, error: 'no final line feed' }
  if (!isLowerHex(value, length)) return { ok: false, error: `not ${length} lowercase hexadecimal characters then one line feed` }
  return { ok: true, value }
}

/** An in-shard hex record file (`canary.txt`, `package.sha256`, `dependency-fingerprint.txt`): its value, missing, or malformed. */
export function readHexRecord(path: string, length: number): HexRecordRead {
  const read = readFileText(path)
  if (read.kind === 'missing') return { kind: 'missing' }
  if (read.kind === 'unreadable') return { kind: 'malformed', error: read.error }
  const parsed = parseHexRecord(read.text, length)
  return parsed.ok ? { kind: 'value', value: parsed.value } : { kind: 'malformed', error: parsed.error }
}

// The runner log.

/** A word a shell reads back as itself, unquoted. */
const SHELL_PLAIN_WORD_PATTERN = /^[A-Za-z0-9_@%+=:,./-]+$/
/** A character that holds a control character, which only `$'…'` quoting keeps on one line. */
const SHELL_CONTROL_PATTERN = /[\x00-\x1f\x7f]/
/** The runner log's first line: groups are the RUN_ID, the PID and the argument part (empty, or a space then the words). The `s` flag lets the argument part hold U+2028 and U+2029, which a quoted argument may carry. */
const RUNNER_LOG_FIRST_LINE_PATTERN = /^ci-run: run (\S+) pid ([1-9][0-9]*): \/ci((?: .*)?)$/s

/** The escapes `$'…'` quoting writes for its named control characters, and reads back. */
const ANSI_C_ESCAPES: Readonly<Record<string, string>> = { '\n': 'n', '\r': 'r', '\t': 't', '\\': '\\', "'": "'" }

/** An argument quoted so a shell gives it back exactly: as it is when plain, in single quotes, or in `$'…'` when it holds a control character. */
function shellQuoted(arg: string): string {
  if (SHELL_PLAIN_WORD_PATTERN.test(arg)) return arg
  if (!SHELL_CONTROL_PATTERN.test(arg)) return `'${arg.replaceAll("'", `'\\''`)}'`
  let body = ''
  for (const char of arg) {
    const named = ANSI_C_ESCAPES[char]
    if (named !== undefined) body += `\\${named}`
    else if (SHELL_CONTROL_PATTERN.test(char)) body += `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`
    else body += char
  }
  return `$'${body}'`
}

/** The body of a `$'…'` word from just after its opening quote: the text and the index after its closing quote, or null when malformed. */
function readAnsiCQuoted(text: string, start: number): { readonly value: string; readonly next: number } | null {
  let value = ''
  let index = start
  while (index < text.length) {
    const char = text[index]
    if (char === "'") return { value, next: index + 1 }
    if (char !== '\\') {
      value += char
      index += 1
      continue
    }
    const escape = text[index + 1]
    const named = Object.entries(ANSI_C_ESCAPES).find(([, letter]) => letter === escape)
    if (named !== undefined) {
      value += named[0]
      index += 2
    } else if (escape === 'x' && /^[0-9a-f]{2}$/.test(text.slice(index + 2, index + 4))) {
      value += String.fromCharCode(parseInt(text.slice(index + 2, index + 4), 16))
      index += 4
    } else {
      return null
    }
  }
  return null
}

/** The words of a first line's argument part as `shellQuoted` wrote them, each after one space; null when it is not of that form. */
function parseShellQuotedWords(text: string): string[] | null {
  const words: string[] = []
  let index = 0
  while (index < text.length) {
    if (text[index] !== ' ') return null
    index += 1
    let word = ''
    let started = false
    while (index < text.length && text[index] !== ' ') {
      const char = text[index] as string
      if (char === "'") {
        const end = text.indexOf("'", index + 1)
        if (end < 0) return null
        word += text.slice(index + 1, end)
        index = end + 1
      } else if (char === '$' && text[index + 1] === "'") {
        const quoted = readAnsiCQuoted(text, index + 2)
        if (quoted === null) return null
        word += quoted.value
        index = quoted.next
      } else if (char === '\\' && text[index + 1] === "'") {
        word += "'"
        index += 2
      } else if (SHELL_PLAIN_WORD_PATTERN.test(char)) {
        word += char
        index += 1
      } else {
        return null
      }
      started = true
    }
    if (!started) return null
    words.push(word)
  }
  return words
}

/**
 * The runner log's first line: the RUN_ID, the runner's PID
 * and the `/ci` arguments as given, `ci-run: run <RUN_ID> pid <PID>: /ci
 * <arguments>`. Each argument is quoted as a shell needs, so pasting the part
 * after `/ci` onto a command line gives back exactly the same arguments
 * ("Finishing a run by hand").
 */
export function formatRunnerLogFirstLine(runId: string, pid: number, args: readonly string[]): string {
  return `ci-run: run ${runId} pid ${pid}: /ci${args.map((arg) => ` ${shellQuoted(arg)}`).join('')}`
}

/** The runner log's first line, read back. */
export interface RunnerLogFirstLine {
  readonly runId: string
  readonly pid: number
  /** The `/ci` arguments as given. */
  readonly args: readonly string[]
}

/** The RUN_ID, PID and exact `/ci` arguments from a runner log's first line (the text up to its first line feed); null when it is not of that form. */
export function parseRunnerLogFirstLine(logText: string): RunnerLogFirstLine | null {
  const lineEnd = logText.indexOf('\n')
  const match = RUNNER_LOG_FIRST_LINE_PATTERN.exec(lineEnd < 0 ? logText : logText.slice(0, lineEnd))
  if (match === null) return null
  const [, runId, pidText, argPart] = match
  if (runId === undefined || pidText === undefined || argPart === undefined || !isRunId(runId)) return null
  const pid = Number(pidText)
  const args = parseShellQuotedWords(argPart)
  return Number.isSafeInteger(pid) && args !== null ? { runId, pid, args } : null
}

/** The first line of the run directory's `runner.log`, read back; null when the log is missing, unreadable or does not start with one. */
export function readRunnerLogFirstLine(runDir: string): RunnerLogFirstLine | null {
  const read = readFileText(join(runDir, RUNNER_LOG_FILE_NAME))
  return read.kind === 'text' ? parseRunnerLogFirstLine(read.text) : null
}

/**
 * The runner-log writer. Called as a `RunnerLogSink`, it
 * appends one line (or each line of a text holding line feeds). Every append
 * is synchronous, so a line is in the file when the call returns.
 */
export interface RunnerLogWriter {
  (line: string): void
  /** The log file's path. */
  readonly path: string
  /** Appends a child process's output, split into its lines; a final line feed ends the last line, and empty output writes nothing. */
  childOutput(text: string): void
  /** Appends an error: one `error: ` line with its message (after `context: ` when given), then its stack frames. */
  error(err: unknown, context?: string): void
  /** Switches redaction on, or adds values to it: from now on each value is replaced with `<redacted>` in every line, child output included. Empty values are ignored. */
  redactValues(values: Iterable<string>): void
}

/** How a runner-log writer reports an append that failed. */
export interface RunnerLogOptions {
  /** Told each failed append's error on one line; without it a failed append is dropped. */
  readonly onAppendError?: (error: string) => void
}

/** A text's log lines: split at line feeds, a final line feed ending the last line. */
function runnerLogLines(text: string, emptyWritesLine: boolean): string[] {
  if (text === '') return emptyWritesLine ? [''] : []
  const lines = text.split('\n')
  if (text.endsWith('\n')) lines.pop()
  return lines
}

/** An error's log lines: `error: [<context>: ][<name>: ]<message on one line>`, then each stack frame. */
function runnerLogErrorLines(err: unknown, context: string | undefined): string[] {
  const where = context === undefined ? '' : `${context}: `
  if (!(err instanceof Error)) return [`error: ${where}${dependencyErrorText(err)}`]
  const frames = (err.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line))
  return [`error: ${where}${err.name}: ${dependencyErrorText(err)}`, ...frames]
}

/** A pattern matching any of the values, longest first, so one pass replaces each whole value; null for none. */
function redactionPattern(values: readonly string[]): RegExp | null {
  if (values.length === 0) return null
  const escaped = [...values].sort((a, b) => b.length - a.length).map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(escaped.join('|'), 'g')
}

/**
 * Creates the writer for the runner log at `path`, appending to it (and
 * creating it when missing). Redaction is off until `redactValues` switches
 * it on (from the start of `secret-scan`). Every line the runner writes
 * to its log, child-process output included, goes through this writer.
 */
export function createRunnerLog(path: string, options: RunnerLogOptions = {}): RunnerLogWriter {
  const redacted: string[] = []
  let pattern: RegExp | null = null
  let identity: { dev: number; ino: number } | null = null
  let failed = false
  const append = (lines: readonly string[]): void => {
    if (lines.length === 0) return
    if (failed) return options.onAppendError?.(UNSAFE_ENTRY_REASON)
    const text = lines.map((line) => `${pattern === null ? line : line.replace(pattern, REDACTION_PLACEHOLDER)}\n`).join('')
    try {
      const fd = openRunnerFile(path, identity)
      try {
        identity ??= statScannedFile(fd)
        writeFileSync(fd, text)
      } finally { closeScannedFile(fd) }
    } catch {
      failed = true
      options.onAppendError?.(UNSAFE_ENTRY_REASON)
    }
  }
  const write = (line: string): void => append(runnerLogLines(line, true))
  return Object.assign(write, {
    path,
    childOutput: (text: string): void => append(runnerLogLines(text, false)),
    error: (err: unknown, context?: string): void => append(runnerLogErrorLines(err, context)),
    redactValues: (values: Iterable<string>): void => {
      for (const value of values) {
        if (value !== '' && !redacted.includes(value)) redacted.push(value)
      }
      pattern = redactionPattern(redacted)
    },
  })
}

// ---------------------------------------------------------------------------
// 6. Docker layer
// ---------------------------------------------------------------------------

// --- 6/ : one fixed argument form per docker operation; docker run lists logged ---
//
// One exported argument-list builder per docker operation the runner uses,
// and one function per operation that spawns exactly that list through the
// spawn it is given, with the child environment it is given:
// this layer reads no environment and builds none. Every answer is a value,
// never a throw: a non-zero exit, an answer that cannot be parsed and an
// argument the layer refuses are each a failure carrying the exit status
// (null when the layer refused an argument and spawned nothing) and the error
// on one line. The fake container interface answers exactly these forms.
//
// Fixed here:
// - no inspect form selects `Config.Env` or any other environment field;
// - the only image removals are a tag removal naming one run-private tag and
//   a prune of untagged images filtered on one exact owner label: no image is
// removed by an ID or a digest, and no removal is forced;
// - both builds start in a process group of their own and take
// their image ID from their own output, never from a tag lookup;
// - a `docker run` list is checked, then written to the runner log as one
//   line, then spawned; a refused list is neither logged nor spawned
// .

/** The program every docker operation runs, looked up on the child environment's `PATH`. */
export const DOCKER_PROGRAM = 'docker'
/** A full image ID as Docker gives it, `sha256:<64 lowercase hex>`. */
export const IMAGE_ID_PATTERN = /^sha256:[0-9a-f]{64}$/
/** A full container ID as Docker gives it, 64 lowercase hex. */
export const CONTAINER_ID_PATTERN = /^[0-9a-f]{64}$/
/** A build's own report of its image ID in `--progress=plain` output (BuildKit, the classic image store): `#<n> writing image sha256:<hex> done`; group 1 is the ID. */
export const BUILD_IMAGE_ID_PATTERN = /\bwriting image (sha256:[0-9a-f]{64})\b/
/** Containerd export targets: group 1 marks an index, group 2 is its digest; never a config or attestation. */
const BUILD_EXPORTED_TARGET_PATTERN = /\bexporting manifest( list)? (sha256:[0-9a-f]{64})(?=\s|$)/
/** The progress option of both builds: plain text lines, which reach the runner log and carry the image ID. */
export const BUILD_PROGRESS_OPTION = '--progress=plain'
/** The prefix of the runner-log line that holds a `docker run` argument list, as JSON, ahead of its spawn. */
export const DOCKER_RUN_LOG_PREFIX = 'docker run: '

/** A label key the layer passes: a letter or digit, then letters, digits, `.`, `_`, `/` and `-`. */
const DOCKER_LABEL_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/
/** A control character, line breaks included: never inside a docker argument. */
const DOCKER_CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/
/** The untagged placeholder an old daemon may put in `RepoTags`; never a tag. */
const DOCKER_UNTAGGED_PLACEHOLDER = '<none>:<none>'

/**
 * The container state form's Go template: one JSON object per container,
 * with its ID, name, status, running flag, `State.Pid` (0 when not running),
 * `State.OOMKilled`, `State.ExitCode`, memory cap (`HostConfig.Memory`, 0 when
 * unset) and labels. It selects no environment field.
 */
export const CONTAINER_STATE_FORMAT =
  '{"id":{{json .Id}},"name":{{json .Name}},"status":{{json .State.Status}},"running":{{json .State.Running}},' +
  '"pid":{{json .State.Pid}},"oomKilled":{{json .State.OOMKilled}},"exitCode":{{json .State.ExitCode}},' +
  '"memoryBytes":{{json .HostConfig.Memory}},"labels":{{json .Config.Labels}}}'

/**
 * The inspection form's Go template: fields only (name, image
 * ID, each mount's source, target and read-write flag, network, PID and IPC
 * modes, privileged flag, memory, memory-swap, PID and CPU limits, labels and
 * the self-removal setting), one JSON object. It selects no environment field.
 */
const CONTAINER_INSPECTION_FORMAT_PREFIX =
  `{"name":{{json .Name}},"imageId":{{json .Image}},"mounts":[{{range $i, $m := .Mounts}}{{if $i}},{{end}}{"source":{{json $m.Source}},"target":{{json $m.Destination}},"rw":{{json $m.RW}}}{{end}}],"networkMode":{{json .HostConfig.NetworkMode}},"pidMode":{{json .HostConfig.PidMode}},"ipcMode":{{json .HostConfig.IpcMode}},"privileged":{{json .HostConfig.Privileged}},"memoryBytes":{{json .HostConfig.Memory}},"memorySwapBytes":{{json .HostConfig.MemorySwap}},"pidsLimit":{{json .HostConfig.PidsLimit}},"nanoCpus":{{json .HostConfig.NanoCpus}},"labels":{{json .Config.Labels}},"autoRemove":{{json .HostConfig.AutoRemove}}`

export const CONTAINER_INSPECTION_FORMAT = CONTAINER_INSPECTION_FORMAT_PREFIX + '}'

export const CODEX_INSPECTION_FORMAT = CONTAINER_INSPECTION_FORMAT_PREFIX +
  ',"tmpfs":{{json .HostConfig.Tmpfs}},"ulimits":{{json .HostConfig.Ulimits}}}'

/** The image inspect form's Go template: one JSON object per image, with its ID, its tags and its labels (null when it has no config). */
export const IMAGE_INSPECT_FORMAT =
  '{"id":{{json .Id}},"tags":{{json .RepoTags}},"labels":{{with .Config}}{{json .Labels}}{{else}}null{{end}}}'

/** What every docker operation spawns with. Callers build it from `RunnerDeps.spawn`, the child-environment rule and the worktree root. */
export interface DockerContext {
  /** The spawn dependency (`RunnerDeps.spawn`). */
  readonly spawn: SpawnFn
  /** The child environment, as the child-environment rule gives it; passed on unchanged. */
  readonly env: Readonly<Record<string, string>>
  /** The working directory of every docker command: the worktree root. */
  readonly cwd: string
}

/** A docker operation that failed. */
export interface DockerFailure {
  readonly ok: false
  /** The command's exit status; null when the layer refused an argument and spawned nothing. */
  readonly exitCode: number | null
  /** Its standard error, or why its answer could not be used, on one line. */
  readonly error: string
}

/** A docker operation's answer: its parsed value, or a failure. */
export type DockerAnswer<T> =
  | {
      readonly ok: true
      readonly value: T
    }
  | DockerFailure

/** Labels to set, in the order given, each as `--label <key>=<value>`. */
export type DockerLabels = Readonly<Record<string, string>>

/** Sends a signal: `RunnerDeps.sendSignal`. */
export type DockerSignalSender = RunnerDeps['sendSignal']

/** A container in the state form. */
export interface ContainerState {
  /** Its full ID. */
  readonly id: string
  /** Its name, without Docker's leading `/`. */
  readonly name: string
  /** Docker's `State.Status`: `created`, `running`, `paused`, `restarting`, `removing`, `exited` or `dead`. */
  readonly status: string
  readonly running: boolean
  /** `State.Pid`: 0 when it is not running. */
  readonly pid: number
  /** `State.OOMKilled`. */
  readonly oomKilled: boolean
  /** `State.ExitCode`. */
  readonly exitCode: number
  /** Its memory cap in bytes; null when none is set. */
  readonly memoryCapBytes: number | null
  /** Every label with its value. */
  readonly labels: Readonly<Record<string, string>>
}

/** An image as the image inspect form gives it. */
export interface ImageRecord {
  /** Its image ID, `sha256:<hex>`. */
  readonly id: string
  /** Its tags; none when it is untagged. */
  readonly tags: readonly string[]
  /** Every label with its value. */
  readonly labels: Readonly<Record<string, string>>
}

/** One image of an image list. */
export interface ImageListEntry {
  /** Its image ID, `sha256:<hex>`. */
  readonly id: string
  /** Its tags; none when it is untagged. */
  readonly tags: readonly string[]
  /** Its owner label's value; null when it carries no owner label. */
  readonly ownerLabel: string | null
}

/** One filter of an image list: `dangling=true`, `label=<key>` or `label=<key>=<value>`, or `reference=<pattern>`. */
export type ImageListFilter =
  | {
      readonly kind: 'dangling'
    }
  | {
      readonly kind: 'label'
      readonly key: string
      /** The exact value; null to match any value of the key. */
      readonly value: string | null
    }
  | {
      readonly kind: 'reference'
      readonly pattern: string
    }

/** The caller's check of a `docker run` argument list: pass, or refuse with a reason that holds no secret value. */
export type DockerRunListCheck = (argv: readonly string[]) => DockerRunListVerdict

/** What a `docker run` argument-list check answers. */
export type DockerRunListVerdict =
  | {
      readonly ok: true
    }
  | {
      readonly ok: false
      readonly reason: string
    }

/** A `docker run`'s outcome: started, refused by its check (neither logged nor spawned), or failed. */
export type ContainerRunOutcome =
  | {
      readonly kind: 'started'
      /** The new container's full ID. */
      readonly containerId: string
    }
  | {
      readonly kind: 'refused'
      readonly reason: string
    }
  | {
      readonly kind: 'failed'
      /** The exit status; null when nothing was spawned. */
      readonly exitCode: number | null
      readonly error: string
    }

/** The test-image build: a Dockerfile path, the worktree as context, labels and a run-private tag. */
export interface TestImageBuildSpec {
  readonly adCandidateDist?: string
  readonly dockerfilePath: string
  readonly contextDir: string
  readonly labels: DockerLabels
  readonly tag: string
}

/** A derived-image build (drift or retag): its Dockerfile on standard input starts from `from`, with labels and a run-private tag, and no build context. */
export interface DerivedImageBuildSpec {
  /** The image it starts from: a run-private tag, never an image ID (BuildKit does not accept `FROM sha256:<id>`). */
  readonly from: string
  readonly labels: DockerLabels
  readonly tag: string
}

/** How a build ended. */
export type ImageBuildResult =
  | {
      readonly kind: 'built'
      /** The image ID from the build's own output. */
      readonly imageId: string
    }
  | {
      /** Ended through its handle: no image build failure. */
      readonly kind: 'ended'
      readonly exitCode: number
    }
  | {
      readonly kind: 'failed'
      /** The exit status; null when nothing was spawned. */
      readonly exitCode: number | null
      /** Its last line of error output, or why it has no image ID, on one line. */
      readonly error: string
    }

/** A started build, in a process group of its own. */
export interface ImageBuild {
  /** Its PID; null when it could not be started. */
  readonly pid: number | null
  /** Its process group; null when it could not be started. */
  readonly processGroup: number | null
  /** Ends it: SIGKILL to its whole process group. Once the build has settled it signals nothing and answers `no-such-process`, so a reused group ID is never signalled. */
  end(): SignalOutcome
  /** Settles once it has ended; never rejects. */
  readonly result: Promise<ImageBuildResult>
}

/** An image prune's outcome: done, refused by Docker as already running, or failed. */
export type ImagePruneOutcome =
  | {
      readonly kind: 'done'
    }
  | {
      readonly kind: 'already-running'
      readonly error: string
    }
  | {
      readonly kind: 'failed'
      /** The exit status; null when nothing was spawned. */
      readonly exitCode: number | null
      readonly error: string
    }

/** Stops a builder: an argument that cannot go into a docker argument list. */
function refuseDockerArgument(reason: string): never {
  throw new Error(reason)
}

/** A positional operand: not empty, not read as an option, no control character. */
function dockerOperand(value: string, what: string): string {
  if (value === '') refuseDockerArgument(`${what} is empty`)
  if (value.startsWith('-')) refuseDockerArgument(`${what} begins with "-": ${JSON.stringify(value)}`)
  if (DOCKER_CONTROL_CHARACTER_PATTERN.test(value)) refuseDockerArgument(`${what} holds a control character`)
  return value
}

/** `--label <key>=<value>` for each label, in the order given. */
function dockerLabelArguments(labels: DockerLabels): string[] {
  const args: string[] = []
  for (const [key, value] of Object.entries(labels)) {
    if (!DOCKER_LABEL_KEY_PATTERN.test(key)) refuseDockerArgument(`not a label key: ${JSON.stringify(key)}`)
    if (DOCKER_CONTROL_CHARACTER_PATTERN.test(value)) refuseDockerArgument(`label ${key}'s value holds a control character`)
    args.push('--label', `${key}=${value}`)
  }
  return args
}

/** Whether `tag` is a run-private tag, `cscb-ci-run:<RUN_ID>-<PID>-<role>`, role being `test`, `drift` or `retag`, by the one rule `parseRunTag` holds. An image ID, a digest or any other tag is not. */
export function isRunPrivateTag(tag: string): boolean {
  return parseRunTag(tag) !== null
}

/** A run-private tag, or a refusal. */
function runPrivateTagOperand(tag: string): string {
  if (!isRunPrivateTag(tag)) refuseDockerArgument(`not a run-private tag ${RUN_TAG_REPOSITORY}:<RUN_ID>-<PID>-<role>: ${JSON.stringify(tag)}`)
  return tag
}

/** An image ID, or a refusal. */
function imageIdOperand(imageId: string): string {
  if (!IMAGE_ID_PATTERN.test(imageId)) refuseDockerArgument(`not an image ID: ${JSON.stringify(imageId)}`)
  return imageId
}

/** An argument list from its builder, or the failure its refusal makes (nothing spawned). */
function dockerArguments(build: () => string[]): DockerAnswer<string[]> {
  try {
    return { ok: true, value: build() }
  } catch (err) {
    return { ok: false, exitCode: null, error: dependencyErrorText(err) }
  }
}

/** Text on one line. */
function dockerOneLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
}

/** Bytes as text. */
function dockerText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

/** The operation an argument list names, for an error: the words before its first option, at most three (`docker container inspect`). */
function dockerOperationName(argv: readonly string[]): string {
  const firstOption = argv.findIndex((arg, index) => index > 0 && arg.startsWith('-'))
  return argv.slice(0, Math.min(firstOption === -1 ? argv.length : firstOption, 3)).join(' ')
}

/** The failure of a command that exited non-zero: its standard error on one line. */
function dockerExitFailure(argv: readonly string[], result: SpawnResult): DockerFailure {
  const error = dockerOneLine(result.stderr)
  return {
    ok: false,
    exitCode: result.exitCode,
    error: error !== '' ? error : `${dockerOperationName(argv)} exited ${result.exitCode} with no error output`,
  }
}

/** The failure of a command whose answer cannot be used. */
function dockerAnswerFailure(argv: readonly string[], exitCode: number, why: string): DockerFailure {
  return { ok: false, exitCode, error: `${dockerOperationName(argv)}: ${why}` }
}

/** What a docker command needs beyond its argument list. */
interface DockerSpawnOptions {
  readonly stdin?: string
  readonly onOutputLine?: (line: string) => void
  readonly ownProcessGroup?: boolean
}

/** A child that never started, with why. */
function dockerNotStarted(why: string): SpawnedChild {
  return {
    pid: null,
    processGroup: null,
    result: Promise.resolve({ exitCode: SPAWN_FAILED_EXIT_STATUS, stdout: new Uint8Array(0), stderr: why }),
  }
}

/** Starts one docker command through the given spawn, with the given environment; a spawn that throws is a child that never started. */
function startDocker(docker: DockerContext, argv: readonly string[], options: DockerSpawnOptions = {}): SpawnedChild {
  const request: SpawnRequest = {
    argv,
    env: docker.env,
    cwd: docker.cwd,
    ownProcessGroup: options.ownProcessGroup === true,
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.onOutputLine === undefined ? {} : { onOutputLine: options.onOutputLine }),
  }
  try {
    return docker.spawn(request)
  } catch (err) {
    return dockerNotStarted(`could not start ${DOCKER_PROGRAM}: ${dependencyErrorText(err)}`)
  }
}

/** A child's result that never rejects. */
function settleDocker(result: Promise<SpawnResult>): Promise<SpawnResult> {
  return result.catch((err: unknown) => ({
    exitCode: SPAWN_FAILED_EXIT_STATUS,
    stdout: new Uint8Array(0),
    stderr: `${DOCKER_PROGRAM} command failed: ${dependencyErrorText(err)}`,
  }))
}

/** Runs one docker command to its end. */
function runDocker(docker: DockerContext, argv: readonly string[], options: DockerSpawnOptions = {}): Promise<SpawnResult> {
  return settleDocker(startDocker(docker, argv, options).result)
}

/** A command's standard output as its non-empty lines, trimmed, each once, in order. */
function dockerOutputLines(stdout: Uint8Array): string[] {
  const seen = new Set<string>()
  for (const line of dockerText(stdout).split('\n')) {
    const trimmed = line.trim()
    if (trimmed !== '') seen.add(trimmed)
  }
  return [...seen]
}

/** Whether every line of a failed command's standard error says that what it named does not exist. */
function onlyNotFoundErrors(stderr: string, notFoundText: string): boolean {
  const lines = stderr.split('\n').filter((line) => line.trim() !== '')
  return lines.length > 0 && lines.every((line) => line.includes(notFoundText))
}

/** A JSON object's fields. */
type DockerJsonObject = Readonly<Record<string, unknown>>

function isDockerJsonObject(value: unknown): value is DockerJsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One JSON value per non-empty line of standard output, each parsed; null when a line is not JSON or does not parse. */
function parseDockerJsonLines<T>(stdout: Uint8Array, parse: (value: unknown) => T | null): T[] | null {
  const parsed: T[] = []
  for (const line of dockerText(stdout).split('\n')) {
    if (line.trim() === '') continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      return null
    }
    const item = parse(value)
    if (item === null) return null
    parsed.push(item)
  }
  return parsed
}

/** Labels as Docker gives them: an object of strings, or null for none. */
function parseDockerLabels(value: unknown): Record<string, string> | null {
  if (value === null) return {}
  if (!isDockerJsonObject(value)) return null
  const labels: Record<string, string> = {}
  for (const [key, labelValue] of Object.entries(value)) {
    if (typeof labelValue !== 'string') return null
    labels[key] = labelValue
  }
  return labels
}

function isDockerWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

/** A container name without Docker's leading `/`. */
function dockerContainerName(name: string): string {
  return name.startsWith('/') ? name.slice(1) : name
}

function parseContainerState(value: unknown): ContainerState | null {
  if (!isDockerJsonObject(value)) return null
  const { id, name, status, running, pid, oomKilled, exitCode, memoryBytes } = value
  const labels = parseDockerLabels(value.labels)
  if (typeof id !== 'string' || id === '' || typeof name !== 'string' || typeof status !== 'string') return null
  if (typeof running !== 'boolean' || typeof oomKilled !== 'boolean' || labels === null) return null
  if (!isDockerWholeNumber(pid) || pid < 0 || !isDockerWholeNumber(exitCode) || !isDockerWholeNumber(memoryBytes) || memoryBytes < 0) return null
  return {
    id,
    name: dockerContainerName(name),
    status,
    running,
    pid,
    oomKilled,
    exitCode,
    memoryCapBytes: memoryBytes === 0 ? null : memoryBytes,
    labels,
  }
}

function parseInspectionMount(value: unknown): ShardMount | null {
  if (!isDockerJsonObject(value)) return null
  const { source, target, rw } = value
  if (typeof source !== 'string' || typeof target !== 'string' || typeof rw !== 'boolean') return null
  return { source, target, readOnly: !rw }
}

function parseInspectionData(value: unknown): InspectionData | null {
  if (!isDockerJsonObject(value)) return null
  const { name, imageId, networkMode, pidMode, ipcMode, privileged, memoryBytes, memorySwapBytes, pidsLimit, nanoCpus, autoRemove } = value
  const labels = parseDockerLabels(value.labels)
  if (!Array.isArray(value.mounts)) return null
  const mounts: ShardMount[] = []
  for (const entry of value.mounts) {
    const mount = parseInspectionMount(entry)
    if (mount === null) return null
    mounts.push(mount)
  }
  if (typeof name !== 'string' || typeof imageId !== 'string' || labels === null) return null
  if (typeof networkMode !== 'string' || typeof pidMode !== 'string' || typeof ipcMode !== 'string') return null
  if (typeof privileged !== 'boolean' || typeof autoRemove !== 'boolean') return null
  if (!isDockerWholeNumber(memoryBytes) || !isDockerWholeNumber(memorySwapBytes) || !isDockerWholeNumber(nanoCpus)) return null
  if (pidsLimit !== null && !isDockerWholeNumber(pidsLimit)) return null
  return {
    name: dockerContainerName(name),
    imageId,
    ...(verifiedCodexStorage(value.tmpfs, value.ulimits) ? { codexTmpfs: CODEX_TMPFS } : {}),
    mounts,
    networkMode,
    pidMode,
    ipcMode,
    privileged,
    memoryBytes,
    memorySwapBytes,
    pidsLimit,
    nanoCpus,
    labels,
    autoRemove,
  }
}

function parseImageRecord(value: unknown): ImageRecord | null {
  if (!isDockerJsonObject(value)) return null
  const { id, tags } = value
  const labels = parseDockerLabels(value.labels)
  if (typeof id !== 'string' || id === '' || labels === null) return null
  if (tags !== null && !(Array.isArray(tags) && tags.every((tag) => typeof tag === 'string'))) return null
  return { id, tags: ((tags ?? []) as string[]).filter((tag) => tag !== DOCKER_UNTAGGED_PLACEHOLDER), labels }
}

/** Objects read by one inspect over several names or IDs: those found, and the names or IDs that no longer exist. */
interface DockerInspectRead<T> {
  readonly found: readonly T[]
  readonly missing: readonly string[]
}

/**
 * One inspect over `refs`, its answer parsed. A non-zero exit whose every
 * error line says that what it named does not exist is no failure: those
 * names or IDs are missing (gone since a listing, say), and the rest are found.
 */
async function readDockerInspect<T>(
  docker: DockerContext,
  argv: readonly string[],
  refs: readonly string[],
  notFoundText: string,
  parse: (value: unknown) => T | null,
  matches: (item: T, ref: string) => boolean,
): Promise<DockerAnswer<DockerInspectRead<T>>> {
  const result = await runDocker(docker, argv)
  if (result.exitCode !== 0 && !onlyNotFoundErrors(result.stderr, notFoundText)) return dockerExitFailure(argv, result)
  const found = parseDockerJsonLines(result.stdout, parse)
  if (found === null) return dockerAnswerFailure(argv, result.exitCode, 'its answer could not be parsed')
  const missing = result.exitCode === 0 ? [] : refs.filter((ref) => !found.some((item) => matches(item, ref)))
  return { ok: true, value: { found, missing } }
}

/** One object from an inspect of one name or ID: it, null when it does not exist, or a failure. */
function oneInspected<T>(argv: readonly string[], read: DockerAnswer<DockerInspectRead<T>>): DockerAnswer<T | null> {
  if (!read.ok) return read
  const [first, ...others] = read.value.found
  if (first !== undefined && others.length === 0) return { ok: true, value: first }
  if (first === undefined && read.value.missing.length > 0) return { ok: true, value: null }
  return dockerAnswerFailure(argv, 0, `it answered ${read.value.found.length} objects for one name`)
}

function containerMatches(state: ContainerState, ref: string): boolean {
  return state.id === ref || state.name === ref || state.id.startsWith(ref)
}

function imageMatches(image: ImageRecord, ref: string): boolean {
  return image.id === ref || image.tags.includes(ref)
}

// Containers.

/** `docker version --format {{.Server.Version}}`: whether docker answers. */
export function dockerAnswersArgs(): string[] {
  return [DOCKER_PROGRAM, 'version', '--format', '{{.Server.Version}}']
}

/** Whether docker answers: the daemon's version, or a failure. */
export async function checkDockerAnswers(docker: DockerContext): Promise<DockerAnswer<string>> {
  const argv = dockerAnswersArgs()
  const result = await runDocker(docker, argv)
  if (result.exitCode !== 0) return dockerExitFailure(argv, result)
  const version = dockerOneLine(dockerText(result.stdout))
  if (version === '') return dockerAnswerFailure(argv, result.exitCode, 'the daemon gave no version')
  return { ok: true, value: version }
}

/** `docker container ls --all --no-trunc --quiet`: every container's full ID, stopped ones included. */
export function containerListArgs(): string[] {
  return [DOCKER_PROGRAM, 'container', 'ls', '--all', '--no-trunc', '--quiet']
}

/** `docker container inspect --format <CONTAINER_STATE_FORMAT> <container>...`: the state form. */
export function containerStateInspectArgs(containers: readonly string[]): string[] {
  if (containers.length === 0) refuseDockerArgument('no container to inspect')
  return [DOCKER_PROGRAM, 'container', 'inspect', '--format', CONTAINER_STATE_FORMAT, ...containers.map((c) => dockerOperand(c, 'container'))]
}

/**
 * Every container, stopped ones included, in the state form: its ID, name,
 * status, `State.Pid`, `State.OOMKilled`, exit code, memory cap and every
 * label with its value. The list, then one state-form inspect of every ID it
 * gave; a container removed between the two is left out. No container: empty.
 */
export async function listContainers(docker: DockerContext): Promise<DockerAnswer<readonly ContainerState[]>> {
  const listArgv = containerListArgs()
  const listed = await runDocker(docker, listArgv)
  if (listed.exitCode !== 0) return dockerExitFailure(listArgv, listed)
  const ids = dockerOutputLines(listed.stdout)
  if (ids.length === 0) return { ok: true, value: [] }
  const argv = dockerArguments(() => containerStateInspectArgs(ids))
  if (!argv.ok) return argv
  const read = await readDockerInspect(docker, argv.value, ids, DOCKER_NO_SUCH_CONTAINER_TEXT, parseContainerState, containerMatches)
  if (!read.ok) return read
  return { ok: true, value: read.value.found }
}

/** One container in the state form; null when it does not exist. */
export async function inspectContainerState(docker: DockerContext, container: string): Promise<DockerAnswer<ContainerState | null>> {
  const argv = dockerArguments(() => containerStateInspectArgs([container]))
  if (!argv.ok) return argv
  const read = await readDockerInspect(docker, argv.value, [container], DOCKER_NO_SUCH_CONTAINER_TEXT, parseContainerState, containerMatches)
  return oneInspected(argv.value, read)
}

/** `docker container inspect --format <CONTAINER_INSPECTION_FORMAT> <container>`: the inspection form. */
export function containerInspectionArgs(container: string, codex = false): string[] {
  return [DOCKER_PROGRAM, 'container', 'inspect', '--format', codex ? CODEX_INSPECTION_FORMAT : CONTAINER_INSPECTION_FORMAT, dockerOperand(container, 'container')]
}

/** A shard container's inspection data: fields only, never its environment. A container that does not exist is a failure. */
export async function readContainerInspection(docker: DockerContext, container: string, codex = false): Promise<DockerAnswer<InspectionData>> {
  const argv = dockerArguments(() => containerInspectionArgs(container, codex))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  const parsed = parseDockerJsonLines(result.stdout, parseInspectionData)
  if (parsed === null) return dockerAnswerFailure(argv.value, result.exitCode, 'its answer could not be parsed')
  const [data, ...others] = parsed
  if (data === undefined || others.length > 0) return dockerAnswerFailure(argv.value, result.exitCode, `it answered ${parsed.length} objects for one container`)
  return { ok: true, value: data }
}

/** `docker container create --pull never --name <name> [--label <key>=<value>]... <image>`: a container that is never started. */
export function containerCreateArgs(name: string, labels: DockerLabels, image: string): string[] {
  return [
    DOCKER_PROGRAM,
    'container',
    'create',
    '--pull',
    'never',
    '--name',
    dockerOperand(name, 'container name'),
    ...dockerLabelArguments(labels),
    dockerOperand(image, 'image'),
  ]
}

/** Creates a container from an image, with a name and labels, and never starts it: its full ID, or a failure. */
export async function createContainer(docker: DockerContext, name: string, labels: DockerLabels, image: string): Promise<DockerAnswer<string>> {
  const argv = dockerArguments(() => containerCreateArgs(name, labels, image))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  const id = dockerOutputLines(result.stdout).at(-1)
  if (id === undefined || !CONTAINER_ID_PATTERN.test(id)) return dockerAnswerFailure(argv.value, result.exitCode, 'it gave no container ID')
  return { ok: true, value: id }
}

/** `docker container cp <container>:<path> -`: a path copied out as a tar archive on standard output. */
export function containerCopyOutArgs(container: string, path: string): string[] {
  if (!path.startsWith('/')) refuseDockerArgument(`not an absolute path in the container: ${JSON.stringify(path)}`)
  return [DOCKER_PROGRAM, 'container', 'cp', `${dockerOperand(container, 'container')}:${dockerOperand(path, 'path')}`, '-']
}

/** A path copied out of a container: the tar archive's bytes, written nowhere, or a failure. */
export async function copyOutOfContainer(docker: DockerContext, container: string, path: string): Promise<DockerAnswer<Uint8Array>> {
  const argv = dockerArguments(() => containerCopyOutArgs(container, path))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  if (result.stdout.length === 0) return dockerAnswerFailure(argv.value, result.exitCode, 'it gave no archive')
  return { ok: true, value: result.stdout }
}

/** `docker container kill --signal <signal> <container>`. */
export function containerKillArgs(container: string, signal: SentSignal): string[] {
  if (signal !== 'SIGKILL' && signal !== 'SIGTERM') refuseDockerArgument(`not a signal the runner sends: ${JSON.stringify(signal)}`)
  return [DOCKER_PROGRAM, 'container', 'kill', '--signal', signal, dockerOperand(container, 'container')]
}

/** Sends a signal to a container's main process (SIGKILL at a stop). */
export async function killContainer(docker: DockerContext, container: string, signal: SentSignal): Promise<DockerAnswer<null>> {
  const argv = dockerArguments(() => containerKillArgs(container, signal))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  return { ok: true, value: null }
}

/** `docker container logs <container>`. */
export function containerLogsArgs(container: string): string[] {
  return [DOCKER_PROGRAM, 'container', 'logs', dockerOperand(container, 'container')]
}

/** A container's combined Docker logs: its standard output's log, then its standard error's. */
export async function readContainerLogs(docker: DockerContext, container: string): Promise<DockerAnswer<string>> {
  const argv = dockerArguments(() => containerLogsArgs(container))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  const out = dockerText(result.stdout)
  const separator = out !== '' && !out.endsWith('\n') && result.stderr !== '' ? '\n' : ''
  return { ok: true, value: `${out}${separator}${result.stderr}` }
}

/** `docker container rm <container>`: never forced. */
export function containerRemoveArgs(container: string): string[] {
  return [DOCKER_PROGRAM, 'container', 'rm', dockerOperand(container, 'container')]
}

/** Removes a container that is not running. */
export async function removeContainer(docker: DockerContext, container: string): Promise<DockerAnswer<null>> {
  const argv = dockerArguments(() => containerRemoveArgs(container))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  return { ok: true, value: null }
}

// docker run.

/** `docker run --detach <the caller's arguments>...`: the caller owns its options, image and command. */
export function containerRunArgs(runArguments: readonly string[]): string[] {
  return [DOCKER_PROGRAM, 'run', '--detach', ...runArguments]
}

/** The runner-log line of a `docker run` argument list: the prefix, then the list as JSON, so it reads back as exactly the list spawned. */
export function dockerRunLogLine(argv: readonly string[]): string {
  return `${DOCKER_RUN_LOG_PREFIX}${JSON.stringify(argv)}`
}

/**
 * Starts a detached container: checks the argument list with the caller's
 * check, then writes it to the runner log as one line, then spawns it. A
 * refused list (or a check that throws) is neither logged nor spawned, and the
 * refusal is returned. A list the log cannot take is not spawned: `log` must
 * throw when it cannot append the line. The real writer never throws (a failed
 * append goes to its `onAppendError`), so wires `createRunnerLog`'s
 * `onAppendError` so the sink passed here rethrows. A logged list stays logged
 * when its spawn fails.
 */
export async function runContainer(
  docker: DockerContext,
  runArguments: readonly string[],
  check: DockerRunListCheck,
  log: RunnerLogSink,
): Promise<ContainerRunOutcome> {
  const argv = containerRunArgs(runArguments)
  let verdict: DockerRunListVerdict
  try {
    verdict = check([...argv])
  } catch (err) {
    return { kind: 'refused', reason: `the argument-list check failed: ${dependencyErrorText(err)}` }
  }
  if (!verdict.ok) return { kind: 'refused', reason: verdict.reason }
  try {
    log(dockerRunLogLine(argv))
  } catch (err) {
    return { kind: 'failed', exitCode: null, error: `the docker run argument list could not be written to the runner log: ${dependencyErrorText(err)}` }
  }
  const result = await runDocker(docker, argv)
  if (result.exitCode !== 0) {
    const failure = dockerExitFailure(argv, result)
    return { kind: 'failed', exitCode: failure.exitCode, error: failure.error }
  }
  const id = dockerOutputLines(result.stdout).at(-1)
  if (id === undefined || !CONTAINER_ID_PATTERN.test(id)) return { kind: 'failed', exitCode: result.exitCode, error: `${dockerOperationName(argv)}: it gave no container ID` }
  return { kind: 'started', containerId: id }
}

// Images.

/** `docker image inspect --format <IMAGE_INSPECT_FORMAT> <image>...`: the image inspect form. */
export function imageInspectArgs(images: readonly string[]): string[] {
  if (images.length === 0) refuseDockerArgument('no image to inspect')
  return [DOCKER_PROGRAM, 'image', 'inspect', '--format', IMAGE_INSPECT_FORMAT, ...images.map((image) => dockerOperand(image, 'image'))]
}

/** One image by name or ID: present (its ID, tags and labels), null when missing, or a failure. */
export async function inspectImage(docker: DockerContext, image: string): Promise<DockerAnswer<ImageRecord | null>> {
  const argv = dockerArguments(() => imageInspectArgs([image]))
  if (!argv.ok) return argv
  const read = await readDockerInspect(docker, argv.value, [image], DOCKER_NO_SUCH_IMAGE_TEXT, parseImageRecord, imageMatches)
  return oneInspected(argv.value, read)
}

/** One image-list filter's text. */
function imageListFilterText(filter: ImageListFilter): string {
  switch (filter.kind) {
    case 'dangling':
      return 'dangling=true'
    case 'label': {
      if (!DOCKER_LABEL_KEY_PATTERN.test(filter.key)) refuseDockerArgument(`not a label key: ${JSON.stringify(filter.key)}`)
      if (filter.value === null) return `label=${filter.key}`
      if (filter.value === '' || DOCKER_CONTROL_CHARACTER_PATTERN.test(filter.value)) refuseDockerArgument(`not a label value to filter on: ${JSON.stringify(filter.value)}`)
      return `label=${filter.key}=${filter.value}`
    }
    case 'reference':
      return `reference=${dockerOperand(filter.pattern, 'reference pattern')}`
  }
}

/** `docker image ls --no-trunc --quiet [--filter <filter>]...`: the full IDs of the images that pass every filter. */
export function imageListArgs(filters: readonly ImageListFilter[]): string[] {
  const argv = [DOCKER_PROGRAM, 'image', 'ls', '--no-trunc', '--quiet']
  for (const filter of filters) argv.push('--filter', imageListFilterText(filter))
  return argv
}

/**
 * The images that pass every filter, each with its ID, its tags (none when
 * untagged) and its owner label's value (null when it has none). The list
 * gives only IDs, so one image-inspect-form read of those IDs adds the tags
 * and labels; an image removed between the two is left out. None: empty.
 */
export async function listImages(docker: DockerContext, filters: readonly ImageListFilter[]): Promise<DockerAnswer<readonly ImageListEntry[]>> {
  const listArgv = dockerArguments(() => imageListArgs(filters))
  if (!listArgv.ok) return listArgv
  const listed = await runDocker(docker, listArgv.value)
  if (listed.exitCode !== 0) return dockerExitFailure(listArgv.value, listed)
  const ids = dockerOutputLines(listed.stdout)
  if (ids.length === 0) return { ok: true, value: [] }
  const argv = dockerArguments(() => imageInspectArgs(ids))
  if (!argv.ok) return argv
  const read = await readDockerInspect(docker, argv.value, ids, DOCKER_NO_SUCH_IMAGE_TEXT, parseImageRecord, imageMatches)
  if (!read.ok) return read
  return {
    ok: true,
    value: read.value.found.map((image) => ({ id: image.id, tags: image.tags, ownerLabel: image.labels[OWNER_LABEL] ?? null })),
  }
}

/** `docker image rm <run-private tag>`: one tag removed by its name; never an ID or a digest, never forced. Refuses any other argument. */
export function imageTagRemovalArgs(tag: string): string[] {
  return [DOCKER_PROGRAM, 'image', 'rm', runPrivateTagOperand(tag)]
}

/** Removes one run-private tag by its name; Docker deletes the image with its last tag when no container uses it. Any other argument is refused (exit status null), nothing spawned. */
export async function removeImageTag(docker: DockerContext, tag: string): Promise<DockerAnswer<null>> {
  const argv = dockerArguments(() => imageTagRemovalArgs(tag))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  return { ok: true, value: null }
}

/** `docker image tag <image ID> <run-private tag>`. */
export function imageTagArgs(imageId: string, tag: string): string[] {
  return [DOCKER_PROGRAM, 'image', 'tag', imageIdOperand(imageId), runPrivateTagOperand(tag)]
}

/** Points a run-private tag at an image ID, moving it off any image it named (the `retag` fault). */
export async function tagImage(docker: DockerContext, imageId: string, tag: string): Promise<DockerAnswer<null>> {
  const argv = dockerArguments(() => imageTagArgs(imageId, tag))
  if (!argv.ok) return argv
  const result = await runDocker(docker, argv.value)
  if (result.exitCode !== 0) return dockerExitFailure(argv.value, result)
  return { ok: true, value: null }
}

/** `docker build --progress=plain --file <Dockerfile> [--label <key>=<value>]... --tag <run-private tag> <context>`: the test-image build. */
export function testImageBuildArgs(spec: TestImageBuildSpec): string[] {
  return [
    DOCKER_PROGRAM,
    'build',
    BUILD_PROGRESS_OPTION,
    '--file',
    dockerOperand(spec.dockerfilePath, 'Dockerfile path'),
    ...(spec.adCandidateDist ? ['--build-context', `ad-candidate=${dockerOperand(spec.adCandidateDist, 'AD candidate dist')}`] : []),
    ...dockerLabelArguments(spec.labels),
    '--tag',
    runPrivateTagOperand(spec.tag),
    dockerOperand(spec.contextDir, 'build context'),
  ]
}

/** `docker build --progress=plain [--label <key>=<value>]... --tag <run-private tag> -`: a derived-image build, its Dockerfile on standard input and no build context. */
export function derivedImageBuildArgs(spec: DerivedImageBuildSpec): string[] {
  return [DOCKER_PROGRAM, 'build', BUILD_PROGRESS_OPTION, ...dockerLabelArguments(spec.labels), '--tag', runPrivateTagOperand(spec.tag), '-']
}

/**
 * A derived-image build's Dockerfile, written to its standard input:
 * `FROM <from>`, `from` being a run-private tag. An image ID (or anything
 * else) is refused and nothing is spawned: BuildKit does not accept
 * `FROM sha256:<id>` (moby#39769, buildkit#2204). builds the drift and
 * retag images FROM the run's `-test` tag, and reads that tag with
 * `inspectImage` before and after the build to verify it still names the
 * pinned image ID.
 */
export function derivedImageDockerfile(spec: DerivedImageBuildSpec): string {
  if (!isRunPrivateTag(spec.from)) {
    refuseDockerArgument(`not a run-private tag ${RUN_TAG_REPOSITORY}:<RUN_ID>-<PID>-<role> to build from: ${JSON.stringify(spec.from)}`)
  }
  return `FROM ${spec.from}\n`
}

/** The last image ID a build's output reports. */
function lastReportedImageId(text: string): string | null {
  let imageId: string | null = null
  for (const line of text.split('\n')) {
    const match = BUILD_IMAGE_ID_PATTERN.exec(line)
    if (match?.[1] !== undefined) imageId = match[1]
  }
  return imageId
}

interface BuildExportTargets {
  manifest: string | null
  index: string | null
}

/** Shared by streamed and buffered progress, keeping the index distinct from its platform manifest. */
function recordBuildExportTarget(targets: BuildExportTargets, line: string): void {
  const match = BUILD_EXPORTED_TARGET_PATTERN.exec(line)
  if (match?.[2] === undefined) return
  if (match[1] === undefined) targets.manifest = match[2]
  else targets.index = match[2]
}

/** Only used when no classic writing-image ID was reported. */
function exportedBuildImageId(targets: BuildExportTargets, text: string): string | null {
  for (const line of text.split('\n')) recordBuildExportTarget(targets, line)
  return targets.index ?? targets.manifest
}

/** A build that could not be started. */
function buildNotStarted(error: string): ImageBuild {
  return {
    pid: null,
    processGroup: null,
    end: () => 'no-such-process',
    result: Promise.resolve({ kind: 'failed', exitCode: null, error }),
  }
}

/**
 * Starts a build in a process group of its own. Each output line goes to the
 * log as it arrives (a log that throws loses only that line); the image ID is
 * the last classic writing-image ID, otherwise the exported index or manifest
 * target, from the build's own output. `end()` sends SIGKILL to the
 * whole group; a build that then exits without its image is `ended`. Once the
 * build has settled, `end()` sends nothing and answers `no-such-process`.
 */
function startImageBuild(
  docker: DockerContext,
  sendSignal: DockerSignalSender,
  build: () => { readonly argv: string[]; readonly stdin?: string },
  log: RunnerLogSink,
): ImageBuild {
  let request: { readonly argv: string[]; readonly stdin?: string }
  try {
    request = build()
  } catch (err) {
    return buildNotStarted(dependencyErrorText(err))
  }
  const { argv } = request
  let reportedId: string | null = null
  const exportedTargets: BuildExportTargets = { manifest: null, index: null }
  let ended = false
  const onOutputLine = (line: string): void => {
    const match = BUILD_IMAGE_ID_PATTERN.exec(line)
    if (match?.[1] !== undefined) reportedId = match[1]
    recordBuildExportTarget(exportedTargets, line)
    try {
      log(line)
    } catch {
      // The log's own failure loses this line only; the build goes on.
    }
  }
  const child = startDocker(docker, argv, {
    ownProcessGroup: true,
    onOutputLine,
    ...(request.stdin === undefined ? {} : { stdin: request.stdin }),
  })
  const processGroup = child.processGroup
  // Once the build has ended its group ID may name another process's group,
  // so `end()` signals nothing from then on.
  let settled = false
  const end = (): SignalOutcome => {
    if (settled) return 'no-such-process'
    ended = true
    return processGroup === null ? 'no-such-process' : sendSignal({ kind: 'group', processGroup }, 'SIGKILL')
  }
  const result = settleDocker(child.result).then((done): ImageBuildResult => {
    settled = true
    const output = `${dockerText(done.stdout)}\n${done.stderr}`
    const imageId = reportedId ?? lastReportedImageId(output) ?? exportedBuildImageId(exportedTargets, output)
    if (done.exitCode === 0 && imageId !== null) return { kind: 'built', imageId }
    if (ended) return { kind: 'ended', exitCode: done.exitCode }
    if (done.exitCode === 0) return { kind: 'failed', exitCode: 0, error: `${dockerOperationName(argv)}: its output reported no image ID` }
    const lastLine = done.stderr
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .at(-1)
    return { kind: 'failed', exitCode: done.exitCode, error: lastLine ?? `${dockerOperationName(argv)} exited ${done.exitCode} with no error output` }
  })
  return { pid: child.pid, processGroup, end, result }
}

/** Starts the test-image build from a Dockerfile with the worktree as context, its output lines to the runner log. */
export function startTestImageBuild(docker: DockerContext, sendSignal: DockerSignalSender, spec: TestImageBuildSpec, log: RunnerLogSink): ImageBuild {
  return startImageBuild(docker, sendSignal, () => {
    // Resolve all three operands from the builder's cwd, retaining link/.. for the guard.
    const fromCwd = (path: string) => isAbsolute(path) ? path : `${docker.cwd}/${path}`
    const inputs = checkBuildInputs(docker.env, fromCwd(spec.contextDir), fromCwd(spec.dockerfilePath),
      spec.adCandidateDist && fromCwd(spec.adCandidateDist))
    if (!inputs.ok) throw new Error(inputs.reason)
    return { argv: testImageBuildArgs(spec) }
  }, log)
}

/** Starts a derived-image build (drift or retag): its Dockerfile on standard input, no build context, its output lines to the runner log. */
export function startDerivedImageBuild(docker: DockerContext, sendSignal: DockerSignalSender, spec: DerivedImageBuildSpec, log: RunnerLogSink): ImageBuild {
  return startImageBuild(docker, sendSignal, () => ({ argv: derivedImageBuildArgs(spec), stdin: derivedImageDockerfile(spec) }), log)
}

/** `docker image prune --force --filter label=cscb-ci-owner=<owner>`: untagged images only (no `--all`), filtered on exactly one owner label. `--force` only skips the prompt. */
export function imagePruneArgs(owner: string): string[] {
  if (owner === '' || DOCKER_CONTROL_CHARACTER_PATTERN.test(owner)) refuseDockerArgument(`not an owner label value to prune on: ${JSON.stringify(owner)}`)
  return [DOCKER_PROGRAM, 'image', 'prune', '--force', '--filter', `label=${OWNER_LABEL}=${owner}`]
}

/** One prune of the untagged images that carry exactly this owner label and that no container uses. One try: retries belong to the caller. */
export async function pruneUntaggedImages(docker: DockerContext, owner: string): Promise<ImagePruneOutcome> {
  const argv = dockerArguments(() => imagePruneArgs(owner))
  if (!argv.ok) return { kind: 'failed', exitCode: null, error: argv.error }
  const result = await runDocker(docker, argv.value)
  if (result.exitCode === 0) return { kind: 'done' }
  const failure = dockerExitFailure(argv.value, result)
  if (result.stderr.includes(PRUNE_ALREADY_RUNNING_TEXT)) return { kind: 'already-running', error: failure.error }
  return { kind: 'failed', exitCode: failure.exitCode, error: failure.error }
}

// ---------------------------------------------------------------------------
// 7. Validation
// ---------------------------------------------------------------------------

// --- 7/ : discovery and selection ---
//
// Validation stages 2 to 5 and the run's scripts
// (Terms). One reader, `readIntegrationEntries`, lists the worktree's
// `tests/integration`; every check after it is pure and takes an entry list,
// so can feed the pinned image's listing to the same rules. Each check
// returns its stage's failures already in that stage's detail-line order
// the stage driver makes the first one the refusal's
// reason and each other one a detail line. Every reason comes from an
// exported builder and shows names through `shownArgument`, so none holds a
// line break.

// worktree reader: entry kinds by lstat, never following a link.
import { lstatSync, readdirSync } from 'node:fs'

/** The `test-*.sh` glob's fixed head and tail (Terms). */
const SCRIPT_GLOB_PREFIX = 'test-'
const SCRIPT_GLOB_SUFFIX = '.sh'

/** The glob as reasons show it, `test-*.sh`. */
const SCRIPT_GLOB_TEXT = `${SCRIPT_GLOB_PREFIX}*${SCRIPT_GLOB_SUFFIX}`

/** The naming rule as reasons state it. */
const SCRIPT_NAME_RULE_TEXT =
  'a script is named test-<n>-<slug>.sh, n a whole number (0 included, no leading zero) and slug one or more lowercase letters, digits and hyphens'

/** test-1's number: every shard runs test-1 first. */
const FIRST_SCRIPT_NUMBER = 1

/** Whether an entry name matches the `test-*.sh` glob: `test-`, then any text (none included), then `.sh`. */
export function matchesScriptGlob(name: string): boolean {
  return (
    name.length >= SCRIPT_GLOB_PREFIX.length + SCRIPT_GLOB_SUFFIX.length &&
    name.startsWith(SCRIPT_GLOB_PREFIX) &&
    name.endsWith(SCRIPT_GLOB_SUFFIX)
  )
}

/** Compares two names by their UTF-8 bytes: the order of stage 2's failures and of the reader's entries. */
export function compareBytewise(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

// The reader: the one filesystem read of discovery.

/** A `tests/integration` entry's kind, judged on the entry itself: a symbolic link is a link whatever its target, and is never followed. */
export type IntegrationEntryKind = 'regular' | 'symlink' | 'directory' | 'other'

/** One `tests/integration` entry whose name matches `test-*.sh`. The checks below take lists of these. */
export interface IntegrationEntry {
  /** Its name, decoded as UTF-8. */
  readonly name: string
  readonly kind: IntegrationEntryKind
}

/** The error of a worktree whose `tests/integration` could not be listed, naming the directory. */
export function integrationReadFailedText(dirPath: string, error: string): string {
  return `reading the scripts in ${shownArgument(dirPath)} failed: ${error}`
}

/**
 * Lists the worktree's `tests/integration` afresh: every entry
 * whose name matches `test-*.sh`, with its kind from `lstat`, so a symbolic
 * link shows as a link, dangling or not. Entries come in bytewise name order.
 * Names are read as bytes, so an entry whose name is not valid UTF-8 is still
 * judged by its own `lstat` (and then refused by its name). Nothing is cached:
 * every call reads the directory again. A failure to list the directory or to
 * judge an entry fails the whole read, with `integrationReadFailedText`.
 * Callers pass `RunnerDeps.worktreeRoot`.
 */
export function readIntegrationEntries(worktreeRoot: string): DepRead<readonly IntegrationEntry[]> {
  const dirPath = join(worktreeRoot, INTEGRATION_DIR_PATH)
  const dirPrefix = Buffer.from(`${dirPath}/`, 'utf8')
  try {
    const entries: IntegrationEntry[] = []
    for (const rawName of readdirSync(dirPath, { encoding: 'buffer' })) {
      const name = rawName.toString('utf8')
      if (!matchesScriptGlob(name)) continue
      const stats = lstatSync(Buffer.concat([dirPrefix, rawName]))
      const kind: IntegrationEntryKind = stats.isFile()
        ? 'regular'
        : stats.isSymbolicLink()
          ? 'symlink'
          : stats.isDirectory()
            ? 'directory'
            : 'other'
      entries.push({ name, kind })
    }
    return { ok: true, value: entries.sort((a, b) => compareBytewise(a.name, b.name)) }
  } catch (err) {
    return { ok: false, error: integrationReadFailedText(dirPath, dependencyErrorText(err)) }
  }
}

// Stage failures and their reasons. Tests import
// every reason from these builders and never type it.

/** One failure of a validation stage: its reason, the refusal's text after `NOT RUN: `, on one line. */
export interface StageFailure {
  readonly reason: string
}

/** A stage-2 failure: an entry that is not a regular file, or a regular file that breaks the naming rule. */
export interface NameFailure extends StageFailure {
  /** The entry's name. */
  readonly name: string
}

/** A stage-3 failure: one number that two or more scripts hold. */
export interface DuplicateNumberFailure extends StageFailure {
  /** The number form they share. */
  readonly numberForm: string
  /** Every file with that number, in bytewise order. */
  readonly fileNames: readonly string[]
}

/** A stage-5 failure: a SCRIPT argument that matches no script. */
export interface SelectionFailure extends StageFailure {
  /** The SCRIPT argument as given. */
  readonly argument: string
  /** Its index among the SCRIPT arguments (`Invocation.scripts`); failures come in this, the argument order. */
  readonly scriptIndex: number
}

/** How a reason names each kind of entry that is not a regular file. */
const NOT_REGULAR_KIND_TEXT: Readonly<Record<Exclude<IntegrationEntryKind, 'regular'>, string>> = {
  symlink: 'a symbolic link',
  directory: 'a directory',
  other: 'a special file',
}

/** Names joined for a reason: `a and b`, `a, b and c`. */
function joinedNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** `test-9-x.sh in tests/integration is a symbolic link, not a regular file: ...`: an entry is never skipped silently. */
export function notRegularEntryReason(name: string, kind: Exclude<IntegrationEntryKind, 'regular'>): string {
  return `${shownArgument(name)} in ${INTEGRATION_DIR_PATH} is ${NOT_REGULAR_KIND_TEXT[kind]}, not a regular file: every ${SCRIPT_GLOB_TEXT} entry there must be a regular file, and none is skipped`
}

/** `test-05-x.sh in tests/integration breaks the naming rule: a script is named test-<n>-<slug>.sh, ...`. */
export function badScriptNameReason(name: string): string {
  return `${shownArgument(name)} in ${INTEGRATION_DIR_PATH} breaks the naming rule: ${SCRIPT_NAME_RULE_TEXT}`
}

/** `test-5-a.sh and test-5-b.sh in tests/integration are both test-5: no two scripts may share a number`, naming every file with the number. */
export function duplicateNumberReason(numberForm: string, fileNames: readonly string[]): string {
  const quantifier = fileNames.length === 2 ? 'both' : 'all'
  return `${joinedNames(fileNames.map(shownArgument))} in ${INTEGRATION_DIR_PATH} are ${quantifier} ${numberForm}: no two scripts may share a number`
}

/** `test-1 is missing: tests/integration has no script numbered 1, and every shard runs it first`. */
export function missingTest1Reason(): string {
  return `${numberFormOf(FIRST_SCRIPT_NUMBER)} is missing: ${INTEGRATION_DIR_PATH} has no script numbered ${FIRST_SCRIPT_NUMBER}, and every shard runs it first`
}

/** `test-999 matches no script: a SCRIPT is a script's number form, test-<n>, or its whole file name in tests/integration`. */
export function unmatchedScriptReason(argument: string): string {
  return `${shownArgument(argument)} matches no script: a SCRIPT is a script's number form, test-<n>, or its whole file name in ${INTEGRATION_DIR_PATH}`
}

// Stages 2 to 4 and the script list. Pure: each takes an entry list (only
// `test-*.sh` entries, as `readIntegrationEntries` gives them) in any order.

/** The entries that are scripts (regular files with valid names), in the list's order. */
function namedScripts(entries: readonly IntegrationEntry[]): Script[] {
  const scripts: Script[] = []
  for (const entry of entries) {
    if (entry.kind !== 'regular') continue
    const number = fileNameNumber(entry.name)
    const numberForm = fileNameNumberForm(entry.name)
    if (number === null || numberForm === null) continue
    scripts.push({ fileName: entry.name, number, numberForm })
  }
  return scripts
}

/** A new list of the scripts in canonical order. */
function sortScriptsCanonical(scripts: readonly Script[]): Script[] {
  return [...scripts].sort((a, b) => compareCanonicalNumbers(a.number, b.number))
}

/** A new list of the entries in bytewise name order. */
function sortEntriesBytewise(entries: readonly IntegrationEntry[]): IntegrationEntry[] {
  return [...entries].sort((a, b) => compareBytewise(a.name, b.name))
}

/** Compares two number forms by their numbers, read exactly from their digits (a whole number has no leading zero), so numbers past 2^53 still compare right. */
function compareNumberForms(a: string, b: string): number {
  const da = a.slice(SCRIPT_GLOB_PREFIX.length)
  const db = b.slice(SCRIPT_GLOB_PREFIX.length)
  if (da.length !== db.length) return da.length - db.length
  return da < db ? -1 : da > db ? 1 : 0
}

/**
 * Validation stage 2, the script names: one failure
 * per entry that is not a regular file and per regular file that breaks the
 * naming rule, the two kinds interleaved in bytewise file-name order.
 */
export function checkScriptNames(entries: readonly IntegrationEntry[]): NameFailure[] {
  const failures: NameFailure[] = []
  for (const entry of sortEntriesBytewise(entries)) {
    if (entry.kind !== 'regular') failures.push({ name: entry.name, reason: notRegularEntryReason(entry.name, entry.kind) })
    else if (!isScriptFileName(entry.name)) failures.push({ name: entry.name, reason: badScriptNameReason(entry.name) })
  }
  return failures
}

/**
 * Validation stage 3, duplicate numbers: one failure
 * per number that two or more scripts hold, naming every such file in
 * bytewise order, by ascending number. Numbers are compared by their exact
 * digits. Entries stage 2 refuses are not scripts and are not counted.
 */
export function checkDuplicateNumbers(entries: readonly IntegrationEntry[]): DuplicateNumberFailure[] {
  const fileNamesByForm = new Map<string, string[]>()
  for (const script of namedScripts(sortEntriesBytewise(entries))) {
    const fileNames = fileNamesByForm.get(script.numberForm)
    if (fileNames === undefined) fileNamesByForm.set(script.numberForm, [script.fileName])
    else fileNames.push(script.fileName)
  }
  return [...fileNamesByForm]
    .filter(([, fileNames]) => fileNames.length > 1)
    .sort(([a], [b]) => compareNumberForms(a, b))
    .map(([numberForm, fileNames]) => ({ numberForm, fileNames, reason: duplicateNumberReason(numberForm, fileNames) }))
}

/** Validation stage 4, a missing test-1: one failure when no script is numbered 1, else none. */
export function checkMissingTest1(entries: readonly IntegrationEntry[]): StageFailure[] {
  const test1 = numberFormOf(FIRST_SCRIPT_NUMBER)
  return namedScripts(entries).some((script) => script.numberForm === test1) ? [] : [{ reason: missingTest1Reason() }]
}

/**
 * The scripts of an entry list that passes stages 2 to 4 (Terms): file
 * name, number and number form, in canonical order, so test-0
 * follows test-4. Entries that are not scripts are left out.
 */
export function scriptListOf(entries: readonly IntegrationEntry[]): Script[] {
  return sortScriptsCanonical(namedScripts(sortEntriesBytewise(entries)))
}

// Stage 5, the selection, and the run's scripts (Terms).

/** A run's selection: none for a full run, else the selected scripts, each once, in canonical order. */
export type ScriptSelection =
  | {
      readonly kind: 'full'
    }
  | {
      readonly kind: 'selective'
      readonly selected: readonly Script[]
    }

/** Validation stage 5's outcome: the selection, or the SCRIPT arguments that match no script, in argument order. */
export type SelectionStage =
  | {
      readonly ok: true
      readonly selection: ScriptSelection
    }
  | {
      readonly ok: false
      readonly failures: readonly SelectionFailure[]
    }

/**
 * The script a SCRIPT argument names, or null: a number form
 * matches only the script with exactly that number (`test-2` never matches
 * test-20), a file name only that whole file name, and anything else nothing.
 */
export function matchScript(argument: string, scripts: readonly Script[]): Script | null {
  const form = classifyScriptName(argument)
  if (form.kind === 'number-form') return scripts.find((script) => script.numberForm === form.numberForm) ?? null
  if (form.kind === 'file-name') return scripts.find((script) => script.fileName === argument) ?? null
  return null
}

/**
 * Validation stage 5, the selection, over the SCRIPT
 * arguments in argument order (`Invocation.scripts`) and the script list. No
 * SCRIPT argument is a full run. Each SCRIPT argument that matches no script
 * is one failure naming it as given, in argument order. A script named more
 * than once, in either form or both, is selected once.
 */
export function selectScripts(scriptArguments: readonly string[], scripts: readonly Script[]): SelectionStage {
  if (scriptArguments.length === 0) return { ok: true, selection: { kind: 'full' } }
  const selected = new Map<string, Script>()
  const failures: SelectionFailure[] = []
  for (const [scriptIndex, argument] of scriptArguments.entries()) {
    const script = matchScript(argument, scripts)
    if (script === null) failures.push({ argument, scriptIndex, reason: unmatchedScriptReason(argument) })
    else selected.set(script.fileName, script)
  }
  if (failures.length > 0) return { ok: false, failures }
  return { ok: true, selection: { kind: 'selective', selected: sortScriptsCanonical([...selected.values()]) } }
}

/**
 * Each script's declared prerequisites, keyed by the
 * declaring script's file name; each value is its direct prerequisites' file
 * names. Stage 6 (7/) builds it with one entry per script, test-1 excluded
 * from the values, in canonical order. Readers also accept a script that is
 * absent (no prerequisites) and a test-1 value (which changes nothing).
 */
export type PrerequisiteMap = ReadonlyMap<string, readonly string[]>

/** These gates run through the operator's explicit selection, not the local
 * implicit full population. Keep discovery/image inventory and prerequisite
 * validation complete; this is a selection boundary, not a resource exception. */
const OPERATOR_ONLY_SCRIPTS: readonly string[] = ['test-78-fmk-real-codex-bot.sh']

/**
 * The run's scripts (Terms), in canonical order: for a
 * full run, the local population; for a selective run, the selected scripts.
 * Both include their prerequisites followed transitively through `prerequisites`
 * and test-1. Throws when a prerequisite names no script of the list, which
 * stage 6 refuses before this is asked.
 */
export function runScriptsOf(selection: ScriptSelection, scripts: readonly Script[], prerequisites: PrerequisiteMap): Script[] {
  const byFileName = new Map(scripts.map((script) => [script.fileName, script] as const))
  const included = new Map<string, Script>()
  const pending: Script[] = selection.kind === 'full'
    ? scripts.filter(script => !OPERATOR_ONLY_SCRIPTS.includes(script.fileName)) : [...selection.selected]
  for (let script = pending.pop(); script !== undefined; script = pending.pop()) {
    if (included.has(script.fileName)) continue
    included.set(script.fileName, script)
    for (const name of prerequisites.get(script.fileName) ?? []) {
      const prerequisite = byFileName.get(name)
      if (prerequisite === undefined) {
        throw new Error(`runScriptsOf: ${shownArgument(script.fileName)} needs ${shownArgument(name)}, which is not one of the scripts`)
      }
      pending.push(prerequisite)
    }
  }
  const test1 = scripts.find((script) => script.numberForm === numberFormOf(FIRST_SCRIPT_NUMBER))
  if (test1 !== undefined) included.set(test1.fileName, test1)
  return sortScriptsCanonical([...included.values()])
}

// --- 7/ : prerequisite headers and units ---

// The `# ci-requires:` line. The parser is pure: it takes a
// script's file name and text and reads nothing, so read-back runs the
// same parser over the image's script texts.

/** A prerequisite line as a reason names it, `# ci-requires:`. */
const PREREQUISITE_LINE_TEXT = `# ${CI_REQUIRES_KEYWORD}`
/** The first character of every line in a script's header comment block. */
const COMMENT_MARK = '#'
/** Optional spaces or tabs at the start of a text. */
const LEADING_BLANKS_PATTERN = /^[ \t]*/
/** One or more spaces or tabs, which separate a prerequisite line's words. */
const PREREQUISITE_WORD_SEPARATOR = /[ \t]+/

/** One prerequisite line found in a script's text. */
export interface PrerequisiteLine {
  /** Its line number in the script, from 1. */
  readonly lineNumber: number
  /** Its words after the colon, in order; none when it names no script. */
  readonly words: readonly string[]
}

/** One script's prerequisite lines, parsed. */
export interface PrerequisiteParse {
  /** The script's file name. */
  readonly fileName: string
  /** The counted line: the first prerequisite line inside the header comment block (so its `#` is the line's first character); null when there is none. Only it supplies names. */
  readonly counted: PrerequisiteLine | null
  /** Every further prerequisite line inside the header comment block, in line order. */
  readonly secondLines: readonly PrerequisiteLine[]
  /** Every prerequisite line outside the header comment block, in line order: below it, with a first character other than `#`, or on the first line. */
  readonly outsideLines: readonly PrerequisiteLine[]
}

/**
 * The words after the keyword when `line` is a prerequisite line: optional
 * leading spaces or tabs, `#`, optional spaces or tabs, then `ci-requires:` in
 * lowercase. Words are split on runs of spaces or tabs, so trailing spaces and
 * tabs give no word. Null for any other line.
 */
function prerequisiteLineWords(line: string): string[] | null {
  const unindented = line.replace(LEADING_BLANKS_PATTERN, '')
  if (!unindented.startsWith(COMMENT_MARK)) return null
  const afterMark = unindented.slice(COMMENT_MARK.length).replace(LEADING_BLANKS_PATTERN, '')
  if (!afterMark.startsWith(CI_REQUIRES_KEYWORD)) return null
  return afterMark
    .slice(CI_REQUIRES_KEYWORD.length)
    .split(PREREQUISITE_WORD_SEPARATOR)
    .filter((word) => word !== '')
}

/**
 * The index one past the header comment block: the block is the consecutive
 * lines whose first character is `#` after the first line (the shebang), up to
 * the first line whose first character is not `#`.
 */
function headerBlockEnd(lines: readonly string[]): number {
  let end = 1
  while (end < lines.length && lines[end].startsWith(COMMENT_MARK)) end += 1
  return end
}

/**
 * Parses one script's prerequisite lines from its text. Pure:
 * it takes the text, never a path, and reads nothing. A prerequisite line on
 * the first line is outside the header block, which follows the first line.
 */
export function parsePrerequisiteLines(fileName: string, text: string): PrerequisiteParse {
  const lines = text.split('\n')
  const headerEnd = headerBlockEnd(lines)
  let counted: PrerequisiteLine | null = null
  const secondLines: PrerequisiteLine[] = []
  const outsideLines: PrerequisiteLine[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const words = prerequisiteLineWords(lines[index])
    if (words === null) continue
    const found: PrerequisiteLine = { lineNumber: index + 1, words }
    if (index === 0 || index >= headerEnd) outsideLines.push(found)
    else if (counted === null) counted = found
    else secondLines.push(found)
  }
  return { fileName, counted, secondLines, outsideLines }
}

// Header refusals (stage 6 of). Every script's
// header is checked in every run, full or selective. Every reason comes from
// an exported builder below, so tests import the text rather than type it.
// The map stage 6 returns is `PrerequisiteMap`, with one entry per
// script: its direct prerequisites' file names, test-1 excluded, in canonical
// order (empty for a script with none).

/** A header refusal's kind, listed in the order one script's failures come in. */
export type HeaderFailureKind = 'unknown-name' | 'no-script-named' | 'cycle' | 'ordering' | 'extra-line'

/** A stage-6 failure: one header refusal. */
export interface HeaderFailure extends StageFailure {
  /** Its kind. */
  readonly kind: HeaderFailureKind
  /** The declaring script's file name; for a cycle, its first script in canonical order. */
  readonly script: string
}

/** Stage 6's outcome: the prerequisite map when every header is valid, else every failure in the contract header order. */
export type HeaderCheck =
  | {
      readonly ok: true
      readonly prerequisites: PrerequisiteMap
    }
  | {
      readonly ok: false
      readonly failures: readonly HeaderFailure[]
    }

/** Which extra prerequisite lines one script holds besides its counted line. */
export type ExtraPrerequisiteLines = 'second' | 'outside' | 'both'

/** The rule a cycle breaks. */
const CYCLE_RULE_TEXT = 'a script may not require itself, directly or through other scripts'

/** `test-3-x.sh requires test-99, which is no script: …`. */
export function unknownPrerequisiteReason(script: string, name: string): string {
  return `${shownArgument(script)} requires ${shownArgument(name)}, which is no script: each word of a ${PREREQUISITE_LINE_TEXT} line must be a script's number form or whole file name`
}

/** `test-3-x.sh has a # ci-requires: line that names no script: …`. */
export function emptyPrerequisiteLineReason(script: string): string {
  return `${shownArgument(script)} has a ${PREREQUISITE_LINE_TEXT} line that names no script: a ${PREREQUISITE_LINE_TEXT} line must name at least one script`
}

/** A cycle, its scripts in canonical order: `test-5-x.sh requires itself: …` for one, `test-2-a.sh and test-3-b.sh form a prerequisite cycle: …` for more. */
export function prerequisiteCycleReason(scripts: readonly string[]): string {
  const names = joinedNames(scripts.map(shownArgument))
  const subject = scripts.length === 1 ? `${names} requires itself` : `${names} form a prerequisite cycle`
  return `${subject}: ${CYCLE_RULE_TEXT}`
}

/** `test-2-a.sh requires test-7-b.sh, which sorts after it: …`. */
export function prerequisiteOrderReason(dependent: string, prerequisite: string): string {
  return `${shownArgument(dependent)} requires ${shownArgument(prerequisite)}, which sorts after it: a prerequisite must come before its dependent in canonical order`
}

/** `test-3-x.sh has a second # ci-requires: line: a script may hold one prerequisite line, inside its header comment block`. */
export function extraPrerequisiteLineReason(script: string, extra: ExtraPrerequisiteLines): string {
  const what =
    extra === 'second'
      ? `a second ${PREREQUISITE_LINE_TEXT} line`
      : extra === 'outside'
        ? `a ${PREREQUISITE_LINE_TEXT} line outside its header comment block`
        : `a second ${PREREQUISITE_LINE_TEXT} line and one outside its header comment block`
  return `${shownArgument(script)} has ${what}: a script may hold one prerequisite line, inside its header comment block`
}

/** Whether a script is test-1. */
function isTest1(script: Script): boolean {
  return script.numberForm === numberFormOf(FIRST_SCRIPT_NUMBER)
}

/** One script's counted line resolved: its unknown names and its links, each in word order and once. */
interface ResolvedHeader {
  /** The words naming no script. */
  readonly unknownNames: readonly string[]
  /** The file names of the scripts it names, test-1 excluded. */
  readonly links: readonly string[]
  /** Whether it has a counted line with no words. */
  readonly namesNoScript: boolean
  /** Its extra lines, if any. */
  readonly extra: ExtraPrerequisiteLines | null
}

/** Resolves one script's parse against the script list. Extra lines supply no links. */
function resolveHeader(parse: PrerequisiteParse | undefined, scripts: readonly Script[]): ResolvedHeader {
  const unknownNames: string[] = []
  const links: string[] = []
  for (const word of parse?.counted?.words ?? []) {
    const named = matchScript(word, scripts)
    if (named === null) {
      if (!unknownNames.includes(word)) unknownNames.push(word)
    } else if (!isTest1(named) && !links.includes(named.fileName)) {
      links.push(named.fileName)
    }
  }
  const second = (parse?.secondLines.length ?? 0) > 0
  const outside = (parse?.outsideLines.length ?? 0) > 0
  return {
    unknownNames,
    links,
    namesNoScript: parse?.counted?.words.length === 0,
    extra: second && outside ? 'both' : second ? 'second' : outside ? 'outside' : null,
  }
}

/** Every name reachable from `start` along `edges` in one or more steps; `start` itself only when a path leads back to it. */
function reachableFrom(start: string, edges: ReadonlyMap<string, readonly string[]>): Set<string> {
  const reached = new Set<string>()
  const pending = [...(edges.get(start) ?? [])]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (reached.has(next)) continue
    reached.add(next)
    pending.push(...(edges.get(next) ?? []))
  }
  return reached
}

/**
 * The cycles of the link graph, each its file names in
 * canonical order, listed by their first script in canonical order: a group of
 * two or more scripts each reachable from every other, or a script naming
 * itself. test-1 is in none, since links to it are ignored.
 */
function prerequisiteCycles(ordered: readonly Script[], links: ReadonlyMap<string, readonly string[]>): string[][] {
  const reach = new Map(ordered.map((script) => [script.fileName, reachableFrom(script.fileName, links)]))
  const reaches = (from: string, to: string): boolean => reach.get(from)?.has(to) ?? false
  const placed = new Set<string>()
  const cycles: string[][] = []
  for (const { fileName } of ordered) {
    if (placed.has(fileName) || !reaches(fileName, fileName)) continue
    const members = ordered
      .map((script) => script.fileName)
      .filter((other) => other === fileName || (reaches(fileName, other) && reaches(other, fileName)))
    for (const member of members) placed.add(member)
    cycles.push(members)
  }
  return cycles
}

/** One script's failures in the contract order: unknown names, a line naming no script, the cycle it declares first, ordering, extra lines. */
function scriptHeaderFailures(
  script: Script,
  header: ResolvedHeader,
  declaredCycle: readonly string[] | undefined,
  cycleOf: ReadonlyMap<string, readonly string[]>,
): HeaderFailure[] {
  const fileName = script.fileName
  const failures: HeaderFailure[] = header.unknownNames.map((name) => ({
    kind: 'unknown-name',
    script: fileName,
    reason: unknownPrerequisiteReason(fileName, name),
  }))
  if (header.namesNoScript) failures.push({ kind: 'no-script-named', script: fileName, reason: emptyPrerequisiteLineReason(fileName) })
  if (declaredCycle !== undefined) failures.push({ kind: 'cycle', script: fileName, reason: prerequisiteCycleReason(declaredCycle) })
  const ownCycle = cycleOf.get(fileName) ?? []
  for (const prerequisite of header.links) {
    if (ownCycle.includes(prerequisite)) continue
    if (compareCanonical(prerequisite, fileName) <= 0) continue
    failures.push({ kind: 'ordering', script: fileName, reason: prerequisiteOrderReason(fileName, prerequisite) })
  }
  if (header.extra !== null) failures.push({ kind: 'extra-line', script: fileName, reason: extraPrerequisiteLineReason(fileName, header.extra) })
  return failures
}

/**
 * Stage 6 of checks every script's prerequisite lines. Takes the script list and each script's parse (a script
 * without one has no prerequisite line), and gives either every failure, by
 * the declaring script's canonical order and then order (several of
 * one kind in the line's word order), or the prerequisite map. Pure.
 */
export function checkPrerequisiteHeaders(scripts: readonly Script[], parses: readonly PrerequisiteParse[]): HeaderCheck {
  const ordered = sortScriptsCanonical(scripts)
  const parseOf = new Map(parses.map((parse) => [parse.fileName, parse]))
  const resolved = ordered.map((script) => ({ script, header: resolveHeader(parseOf.get(script.fileName), ordered) }))
  const links = new Map(resolved.map(({ script, header }) => [script.fileName, header.links]))
  const cycles = prerequisiteCycles(ordered, links)
  const cycleOf = new Map(cycles.flatMap((cycle) => cycle.map((member) => [member, cycle] as const)))
  const declaredCycles = new Map(cycles.map((cycle) => [cycle[0], cycle] as const))
  const failures = resolved.flatMap(({ script, header }) =>
    scriptHeaderFailures(script, header, declaredCycles.get(script.fileName), cycleOf),
  )
  if (failures.length > 0) return { ok: false, failures }
  const prerequisites = new Map(resolved.map(({ script, header }) => [script.fileName, sortCanonical(header.links)]))
  return { ok: true, prerequisites }
}

// Scheduling units and the effective N, found in the worktree
// before admission. assignment takes the units in their order, and stage
// 7 checks fault shard numbers against the effective N.

/**
 * The scheduling units of the run's scripts: the connected
 * groups of the graph whose nodes are the run's scripts other than test-1 and
 * whose edges are the prerequisite links among them; a script with no link is
 * a unit of its own. Units come in the canonical order of their first scripts,
 * and each unit's scripts in canonical order. test-1 alone gives no unit. Pure.
 */
export function schedulingUnits(runScripts: readonly Script[], prerequisites: PrerequisiteMap): SchedulingUnit[] {
  const members = sortScriptsCanonical(runScripts.filter((script) => !isTest1(script)))
  const neighbours = new Map(members.map((script) => [script.fileName, [] as string[]]))
  for (const { fileName } of members) {
    for (const prerequisite of prerequisites.get(fileName) ?? []) {
      const theirs = neighbours.get(prerequisite)
      if (theirs === undefined || prerequisite === fileName) continue
      neighbours.get(fileName)?.push(prerequisite)
      theirs.push(fileName)
    }
  }
  const placed = new Set<string>()
  const units: SchedulingUnit[] = []
  for (const { fileName } of members) {
    if (placed.has(fileName)) continue
    const group = reachableFrom(fileName, neighbours)
    group.add(fileName)
    for (const member of group) placed.add(member)
    units.push({ scripts: members.filter((script) => group.has(script.fileName)) })
  }
  return units
}

/**
 * The effective N: the smaller of the requested N (`--shards`'
 * value, else `MAX_SHARDS`) and the number of units, but at least the lowest
 * N, 1, so a run of test-1 alone runs one shard.
 */
export function effectiveShardCount(requested: number | null, unitCount: number): number {
  return Math.max(OPTION_RANGE_MIN, Math.min(requested ?? MAX_SHARDS, unitCount))
}

// --- 7/ : stages and credentials ---
//
// Validation stage 7, the faults' scripts and shard numbers;
// stage 8, the credentials; and the stage driver, which takes
// all eight stages in the contract order and gives either the refusal or the
// validated run that and build on. Stages 7 and 8 are pure and
// return their failures in their stage's order; the driver alone reads the
// worktree, through reader and one read of each script's text. Every
// reason comes from an exported builder and shows typed values through
// `shownArgument`, so none holds a line break, and none holds a credential's
// value.

// Stage 7 (stage 7 of). It judges
// `Invocation.givenFaults`, every `--inject` value as typed and in argument
// order, never the normalized faults: a wrong file name normalizes to a real
// script's number form, de-duplication drops a repeat, and a shard number past
// 2^53 loses its digits in a `Number`. Each failing occurrence is one failure,
// a repeat included.

/** A stage-7 failure's kind. */
export type FaultFailureKind = 'no-such-script' | 'not-in-run' | 'shard-out-of-range'

/** A stage-7 failure: a fault whose script, or one of whose shard numbers, the run cannot act on. */
export interface FaultFailure extends StageFailure {
  readonly kind: FaultFailureKind
  /** The `--inject` option's index in the `/ci` arguments; failures come in this, the argument order. */
  readonly position: number
  /** The `--inject` value as typed. */
  readonly fault: string
  /** The script or the shard number it names, as typed. */
  readonly named: string
}

/** `--inject fail:test-999 names test-999, which is no script: …`, the fault and its script as typed. */
export function faultScriptMissingReason(fault: string, script: string): string {
  return `${INJECT_OPTION} ${shownArgument(fault)} names ${shownArgument(script)}, which is no script: a fault's <script> must be a script's number form, test-<n>, or its whole file name in ${INTEGRATION_DIR_PATH}`
}

/** `--inject fail:test-5 names test-5, which is not one of the run's scripts: …`, the fault and its script as typed. */
export function faultScriptNotInRunReason(fault: string, script: string): string {
  return `${INJECT_OPTION} ${shownArgument(fault)} names ${shownArgument(script)}, which is not one of the run's scripts: a fault's <script> must be a script the run runs, one selected, a prerequisite of one, or test-1`
}

/** `--inject kill:3 names shard 3, which is out of range: …`, the fault and the shard number as typed. */
export function faultShardOutOfRangeReason(fault: string, shard: string, effectiveShards: number): string {
  return `${INJECT_OPTION} ${shownArgument(fault)} names shard ${shownArgument(shard)}, which is out of range: a fault's shard must be a whole number from ${OPTION_RANGE_MIN} to the effective N, here ${effectiveShards}`
}

/** A fault value's operand as typed: the text after its first colon. */
function faultOperand(value: string): string {
  return value.slice(value.indexOf(':') + 1)
}

/**
 * Whether a shard number, as typed, lies from 1 to `effectiveShards`. A whole
 * number has no leading zero, so digits longer than the effective N's are
 * larger than it; only then is `Number` read, so digits past 2^53 never are.
 */
function shardDigitsInRange(digits: string, effectiveShards: number): boolean {
  if (!isWholeNumber(digits) || digits.length > String(effectiveShards).length) return false
  const shard = Number(digits)
  return shard >= OPTION_RANGE_MIN && shard <= effectiveShards
}

/**
 * Validation stage 7, the faults' scripts and shard numbers, over every given fault in argument order. A `fail:` or `timeout:`
 * whose typed `<script>` names no script of the list (a number form matching
 * no script's number, a file name no script's whole file name) is one failure;
 * one naming a script outside the run's scripts is another. A `leak`,
 * `image-drift` or `kill` shard number outside 1 to the effective N is one
 * failure per bad number, `leak`'s k before its j. `retag` has no check. Pure.
 */
export function checkFaults(
  given: readonly GivenFault[],
  scripts: readonly Script[],
  runScripts: readonly Script[],
  effectiveShards: number,
): FaultFailure[] {
  const inRun = new Set(runScripts.map((script) => script.fileName))
  const failures: FaultFailure[] = []
  for (const { position, value, fault } of given) {
    const operand = faultOperand(value)
    const fail = (kind: FaultFailureKind, named: string, reason: string): void => {
      failures.push({ kind, position, fault: value, named, reason })
    }
    switch (fault.kind) {
      case 'fail':
      case 'timeout': {
        const script = matchScript(operand, scripts)
        if (script === null) fail('no-such-script', operand, faultScriptMissingReason(value, operand))
        else if (!inRun.has(script.fileName)) fail('not-in-run', operand, faultScriptNotInRunReason(value, operand))
        break
      }
      case 'leak':
      case 'image-drift':
      case 'kill':
        for (const shard of fault.kind === 'leak' ? operand.split(',') : [operand]) {
          if (!shardDigitsInRange(shard, effectiveShards)) fail('shard-out-of-range', shard, faultShardOutOfRangeReason(value, shard, effectiveShards))
        }
        break
      case 'retag':
        break
    }
  }
  return failures
}

// Stage 8, the credentials (stage 8 of): `ANTHROPIC_API_KEY`
// and `GH_TOKEN`, read from the runner's environment. The base-build token is
// looked up and checked only in step 4 . Nothing here looks a credential
// up or spawns, and no reason holds a credential's value.

/** A credential step 2 checks. */
export type CheckedCredential = 'CI_ANTHROPIC_API_KEY' | 'ANTHROPIC_API_KEY' | 'GH_TOKEN'

/** The variables stage 8 reads. */
const API_KEY_VARIABLE = 'ANTHROPIC_API_KEY'
const GH_TOKEN_VARIABLE = 'GH_TOKEN'
const BASE_URL_VARIABLE = 'ANTHROPIC_BASE_URL'

/** A stage-8 failure's kind: a missing credential, or a bad one. */
export type CredentialFailureKind = 'missing' | 'bad'

/** Why `ANTHROPIC_API_KEY` is a missing credential. */
export type MissingApiKeyCause = 'unset' | 'empty' | 'not-raw-key'

/** A stage-8 failure: one credential, at most one failure each, `ANTHROPIC_API_KEY` first. */
export interface CredentialFailure extends StageFailure {
  readonly kind: CredentialFailureKind
  readonly variable: CheckedCredential
}

/** How a missing-credential reason states each cause. */
const MISSING_API_KEY_CAUSE_TEXT: Readonly<Record<MissingApiKeyCause, string>> = {
  unset: 'it is unset',
  empty: 'it is empty',
  'not-raw-key': `it does not begin ${RAW_KEY_PREFIX} and ${BASE_URL_VARIABLE} is unset`,
}

/** `ANTHROPIC_API_KEY is a missing credential (it is unset): …`, naming the variable, the cause and the rule, never the value. */
export function missingApiKeyReason(cause: MissingApiKeyCause, variable: Exclude<CheckedCredential, 'GH_TOKEN'> = API_KEY_VARIABLE): string {
  const reason = `${API_KEY_VARIABLE} is a missing credential (${MISSING_API_KEY_CAUSE_TEXT[cause]}): it must be set and not empty, and begin ${RAW_KEY_PREFIX} unless ${BASE_URL_VARIABLE} is set`
  return variable === 'CI_ANTHROPIC_API_KEY' ? reason.replaceAll('ANTHROPIC_', 'CI_ANTHROPIC_') : reason
}

/** `GH_TOKEN is a bad credential (it is shorter than 8 characters): …`, naming the variable and the rule, never the value. */
export function badCredentialReason(variable: CheckedCredential): string {
  return `${variable} is a bad credential (it is shorter than ${SECRET_MIN_LENGTH} characters): a secret credential that is set and not empty must be at least ${SECRET_MIN_LENGTH} characters long`
}

/** Whether a set, non-empty secret is shorter than the minimum, counted in characters (code points). */
function isShortSecret(value: string): boolean {
  return Array.from(value).length < SECRET_MIN_LENGTH
}

/** Why `ANTHROPIC_API_KEY` is missing, or null when it is not. An empty `ANTHROPIC_BASE_URL` counts as unset. */
function missingApiKeyCause(key: string | undefined, baseUrl: string | undefined): MissingApiKeyCause | null {
  if (key === undefined) return 'unset'
  if (key === '') return 'empty'
  const baseUrlSet = baseUrl !== undefined && baseUrl !== ''
  return !baseUrlSet && !key.startsWith(RAW_KEY_PREFIX) ? 'not-raw-key' : null
}

/**
 * Validation stage 8, the credentials, over the
 * runner's environment: `ANTHROPIC_API_KEY` missing (unset, empty, or not
 * beginning `sk-ant-` while `ANTHROPIC_BASE_URL` is unset), else bad (shorter
 * than the minimum); then `GH_TOKEN` bad when set, not empty and shorter than
 * the minimum. With requireApiKey=false, check only supplied keys (both
 * families), still rejecting empty/bad values and a short GH_TOKEN. At most
 * one failure per variable, missing before bad. Pure.
 */
export function checkCredentials(env: ChildEnvironmentSource, requireApiKey = true): CredentialFailure[] {
  const failures: CredentialFailure[] = []
  // Select one coherent credential family. An explicitly empty CI key must
  // refuse, never fall back to the operator's personal credential.
  const variables: Exclude<CheckedCredential, 'GH_TOKEN'>[] = requireApiKey
    ? [usesCiAnthropic(env) ? 'CI_ANTHROPIC_API_KEY' : API_KEY_VARIABLE]
    : ['CI_ANTHROPIC_API_KEY', API_KEY_VARIABLE]
  for (const variable of variables) {
    const key = env[variable]
    // No-model/Codex selections need no key, but supplied keys still undergo
    // the same validation, including empty values and either family.
    if (!requireApiKey && key === undefined) continue
    const cause = missingApiKeyCause(key, env[variable === 'CI_ANTHROPIC_API_KEY' ? 'CI_ANTHROPIC_BASE_URL' : BASE_URL_VARIABLE])
    if (cause !== null) failures.push({ kind: 'missing', variable, reason: missingApiKeyReason(cause, variable) })
    else if (key !== undefined && isShortSecret(key)) failures.push({ kind: 'bad', variable, reason: badCredentialReason(variable) })
  }
  const ghToken = env[GH_TOKEN_VARIABLE]
  if (ghToken !== undefined && ghToken !== '' && isShortSecret(ghToken)) {
    failures.push({ kind: 'bad', variable: GH_TOKEN_VARIABLE, reason: badCredentialReason(GH_TOKEN_VARIABLE) })
  }
  return failures
}

// The stage driver (step 2 of). Validation stops at the
// first stage that finds a failure: its first failure is the refusal's
// summary and each other failure of that stage one detail line, in the
// stage's order. A worktree read that fails is a refusal too, its one-line
// read error the summary; a missing `tests/integration` is an empty listing,
// so stage 4 refuses the missing test-1.

/** A run that passed every validation stage: what step 2 hands to the rest of the run sequence (scheduling, image preparation, fault injection, the run lifecycle). */
export interface ValidatedRun {
  /** The parsed `/ci` arguments. */
  readonly invocation: Invocation
  /** The run's kind. */
  readonly kind: RunKind
  /** The selection: none for a full run, else the selected scripts in canonical order. */
  readonly selection: ScriptSelection
  /** The script list: every script in `tests/integration`, in canonical order. */
  readonly scripts: readonly Script[]
  /** Each script's direct prerequisites, one entry per script (stage 6). */
  readonly prerequisites: PrerequisiteMap
  /** The run's scripts, in canonical order (Terms). */
  readonly runScripts: readonly Script[]
  /** The run's scheduling units, in order. */
  readonly units: readonly SchedulingUnit[]
  /** The requested N: `--shards`' value, else `MAX_SHARDS`. */
  readonly requestedShards: number
  /** The effective N. */
  readonly effectiveShards: number
}

/** The driver's outcome: the validated run, or the refusal step 2 records. */
export type RunValidation =
  | {
      readonly ok: true
      readonly validated: ValidatedRun
    }
  | {
      readonly ok: false
      readonly refusal: Refusal
    }

/** A failing stage's refusal: no kind, the first failure's reason as the summary, each other one a detail line in order. */
export function stageRefusal(failures: readonly StageFailure[]): Refusal {
  const [first, ...rest] = failures
  if (first === undefined) throw new Error('stageRefusal: a stage refused with no failure')
  return buildRefusal(
    null,
    first.reason,
    rest.map((failure) => failure.reason),
  )
}

/** The error of a script whose text could not be read, naming its path. */
export function scriptReadFailedText(path: string, error: string): string {
  return `reading the script ${shownArgument(path)} failed: ${error}`
}

/** `tests/integration` listed by T1's reader, a missing directory (or worktree) giving an empty listing; any other failure stays one. */
function readDiscoveryEntries(worktreeRoot: string): DepRead<readonly IntegrationEntry[]> {
  const read = readIntegrationEntries(worktreeRoot)
  if (read.ok) return read
  try {
    lstatSync(join(worktreeRoot, INTEGRATION_DIR_PATH))
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return { ok: true, value: [] }
  }
  return read
}

/** Every script's text read once and parsed for stage 6, in the list's order; the first read that fails ends it. */
function readPrerequisiteParses(worktreeRoot: string, scripts: readonly Script[]): DepRead<readonly PrerequisiteParse[]> {
  const dirPath = join(worktreeRoot, INTEGRATION_DIR_PATH)
  const parses: PrerequisiteParse[] = []
  for (const script of scripts) {
    const path = join(dirPath, script.fileName)
    const text = readTextFile(path)
    if (!text.ok) return { ok: false, error: scriptReadFailedText(path, text.error) }
    parses.push(parsePrerequisiteLines(script.fileName, text.value))
  }
  return { ok: true, value: parses }
}

/** The real-model filename convention used by ad-gate's selection and
 * tests/README.md, excluding the existing Codex-login classification. */
export function isClaudeScript(fileName: string): boolean {
  return fileName.includes('-fmk-real-') && !isCodexScript(fileName)
}

/**
 * Validation, step 2 of the run sequence: stage 1, the
 * arguments (`argumentStage`); the worktree's `tests/integration` read afresh
 * under `worktreeRoot`; stages 2 to 5 over its entries; stage 6 over every
 * script's header, in a full or a selective run alike; then the
 * run's scripts, the units and the effective N; stage 7 against them; stage 8
 * over `env`. No stage after the first failing one is evaluated. Spawns
 * nothing and writes nothing.
 */
export function validateRun(args: readonly string[], worktreeRoot: string, env: ChildEnvironmentSource): RunValidation {
  const refused = (refusal: Refusal): RunValidation => ({ ok: false, refusal })
  const argumentsChecked = argumentStage(args)
  if (!argumentsChecked.ok) return refused(argumentsChecked.refusal)
  const invocation = argumentsChecked.invocation
  if (invocation.adCandidateDist) {
    for (const name of ['agent-director', 'client.tgz']) {
      try {
        if (!lstatSync(join(invocation.adCandidateDist, name)).isFile()) throw new Error('not a regular file')
      } catch {
        return refused(buildRefusal(null, `AD candidate dist requires a readable regular ${name}`))
      }
    }
  }

  const entries = readDiscoveryEntries(worktreeRoot)
  if (!entries.ok) return refused(buildRefusal(null, entries.error))
  for (const check of [checkScriptNames, checkDuplicateNumbers, checkMissingTest1]) {
    const failures = check(entries.value)
    if (failures.length > 0) return refused(stageRefusal(failures))
  }
  const scripts = scriptListOf(entries.value)

  const selected = selectScripts(invocation.scripts, scripts)
  if (!selected.ok) return refused(stageRefusal(selected.failures))

  const parses = readPrerequisiteParses(worktreeRoot, scripts)
  if (!parses.ok) return refused(buildRefusal(null, parses.error))
  const headers = checkPrerequisiteHeaders(scripts, parses.value)
  if (!headers.ok) return refused(stageRefusal(headers.failures))

  const runScripts = runScriptsOf(selected.selection, scripts, headers.prerequisites)
  if (isGateEligible(invocation) && !runScripts.some(script => script.fileName === FULL_CODEX_SCRIPT)) {
    return refused(stageRefusal([{ reason: `A full gate requires ${FULL_CODEX_SCRIPT}` }]))
  }
  const units = schedulingUnits(runScripts, headers.prerequisites)
  const codexUnits = units.filter(unit => unit.scripts.some(script => isCodexScript(script.fileName)))
  if (codexUnits.some(unit => unit.scripts.length !== 1)) return refused(buildRefusal(null, 'Codex login scripts must have no prerequisites beyond test-1'))
  const minimumShards = codexUnits.length + (units.length > codexUnits.length ? 1 : 0)
  const requestedShards = invocation.shards ?? MAX_SHARDS
  if (requestedShards < minimumShards) return refused(buildRefusal(null, `Codex login isolation requires at least ${minimumShards} shards; requested --shards ${requestedShards}`))
  const effectiveShards = effectiveShardCount(requestedShards, units.length)

  const faultFailures = checkFaults(invocation.givenFaults, scripts, runScripts, effectiveShards)
  if (faultFailures.length > 0) return refused(stageRefusal(faultFailures))

  const credentialFailures = checkCredentials(env, runScripts.some(script => isClaudeScript(script.fileName)))
  if (credentialFailures.length > 0) return refused(stageRefusal(credentialFailures))

  return {
    ok: true,
    validated: {
      invocation,
      kind: runKindOf(invocation),
      selection: selected.selection,
      scripts,
      prerequisites: headers.prerequisites,
      runScripts,
      units,
      requestedShards,
      effectiveShards,
    },
  }
}

// ---------------------------------------------------------------------------
// 8. Scheduling
// ---------------------------------------------------------------------------

// --- 8/ : the duration table, its notes and the assignment ---
//
// The duration table's text, handed over unparsed by the image read-back
// gives one estimate per script of the pinned image's list
//. Nothing in it ever drops a script: a bad line is ignored and
// noted, a script with no entry gets the default, and an unreadable table
// gives every script the default with one note. The run's units are then
// placed longest first in the shard with the smallest expected total
//. Every function here is pure. The table's line order counts:
// of two entries for one script the first is used, and a used line out of
// canonical order is noted. The order of the pinned list and of the units
// changes nothing.

/** The duration table's header line, `script<TAB>seconds`. */
export const DURATION_TABLE_HEADER = 'script\tseconds'

/**
 * The duration table as the image read-back hands it to scheduling
 * the file's text, missing, or unreadable with its
 * error. It is `readFileText`'s answer, so a read of the table copied out of
 * the pinned image hands over as is. A missing table is no read-back failure.
 */
export type DurationTableSource = FileTextRead

/** Why a table line other than the header is ignored. */
export type DurationLineProblem =
  | {
      /** The line holds a carriage return, so it matches no form. */
      readonly kind: 'carriage-return'
    }
  | {
      readonly kind: 'empty'
    }
  | {
      /** No tab separates the script from its seconds. */
      readonly kind: 'no-tab'
    }
  | {
      /** The text before the first tab is no number form `test-<n>`. */
      readonly kind: 'bad-script'
      readonly script: string
    }
  | {
      /** The text after the first tab is no whole number above 0, or one above `Number.MAX_SAFE_INTEGER`. */
      readonly kind: 'bad-seconds'
      readonly seconds: string
    }
  | {
      /** The script is already listed on an earlier line of the table's form. */
      readonly kind: 'repeated'
      readonly numberForm: string
      readonly firstLine: number
    }
  | {
      /** The script is not in the pinned image's list. */
      readonly kind: 'not-listed'
      readonly numberForm: string
    }

/** Every table note's opening words. */
const DURATION_TABLE_NOTE_PREFIX = `duration table ${DURATION_TABLE_PATH}`

/** The tail of each unreadable-table note: what every script gets instead. */
const DEFAULT_ESTIMATE_TEXT = `every script gets the default estimate, ${DEFAULT_ESTIMATE_SECONDS} s`

/** The note for a missing table. */
export function durationTableMissingNote(): string {
  return `${DURATION_TABLE_NOTE_PREFIX} is missing: ${DEFAULT_ESTIMATE_TEXT}`
}

/** The note for a table that cannot be read, its error on one line. */
export function durationTableReadFailedNote(error: string): string {
  return `${DURATION_TABLE_NOTE_PREFIX} cannot be read (${dependencyErrorText(error)}): ${DEFAULT_ESTIMATE_TEXT}`
}

/** The note for a table whose first line is not the header: an empty file and a header holding a carriage return included. */
export function durationTableWrongHeaderNote(): string {
  return `${DURATION_TABLE_NOTE_PREFIX} is unreadable: line 1 is not the header ${JSON.stringify(DURATION_TABLE_HEADER)}: ${DEFAULT_ESTIMATE_TEXT}`
}

/** A line's field as a note shows it: JSON-quoted when it has leading or trailing spaces, so they stay visible; else as an argument is shown. */
function shownTableField(field: string): string {
  return field === field.trim() ? shownArgument(field) : JSON.stringify(field)
}

/** Why a line is ignored, as its note states it. */
function durationLineProblemText(problem: DurationLineProblem): string {
  switch (problem.kind) {
    case 'carriage-return':
      return 'it holds a carriage return'
    case 'empty':
      return 'it is empty'
    case 'no-tab':
      return 'no tab separates the script from its seconds'
    case 'bad-script':
      return `${shownTableField(problem.script)} is not a number form test-<n>, n a whole number`
    case 'bad-seconds':
      // The bound is named only for a whole number past it.
      return isWholeNumber(problem.seconds) && !Number.isSafeInteger(Number(problem.seconds))
        ? `seconds ${shownTableField(problem.seconds)} is not a whole number above 0 and at most ${Number.MAX_SAFE_INTEGER}`
        : `seconds ${shownTableField(problem.seconds)} is not a whole number above 0`
    case 'repeated':
      return `${problem.numberForm} is already listed on line ${problem.firstLine}`
    case 'not-listed':
      return `${problem.numberForm} is not in the test image's script list`
  }
}

/** The note for an ignored line, with its 1-based line number and why. */
export function durationLineIgnoredNote(line: number, problem: DurationLineProblem): string {
  return `${DURATION_TABLE_NOTE_PREFIX} line ${line} ignored: ${durationLineProblemText(problem)}`
}

/** The note for a used line out of canonical order: it sorts before the script of an earlier used line, named with that line. */
export function durationLineOutOfOrderNote(line: number, numberForm: string, after: string, afterLine: number): string {
  return `${DURATION_TABLE_NOTE_PREFIX} line ${line} is out of canonical order: ${numberForm} follows ${after} on line ${afterLine}; its entry is used`
}

/** The duration table parsed against the pinned list. */
export interface DurationTable {
  /** Whether the table was read and its first line is the header. */
  readonly readable: boolean
  /** One estimate in seconds per script of the pinned list, keyed by file name, in canonical order. */
  readonly estimates: ReadonlyMap<string, number>
  /** The table's used entries, seconds keyed by number form, in canonical order: only pinned scripts' entries (T2's block takes them). */
  readonly entries: ReadonlyMap<string, number>
  /** The notes: one when the table is unreadable; else one per noted line, in line order. */
  readonly notes: readonly string[]
}

/** Splits a table's text into lines at each line feed; a final line feed ends the last line and may be absent. */
function durationTableLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/**
 * A seconds field's value: its digits as a Number when they are a whole number
 * above 0 that a Number holds exactly (at most `Number.MAX_SAFE_INTEGER`);
 * else null, so a longer digit string is malformed rather than rounded.
 */
function durationSeconds(text: string): number | null {
  if (!isWholeNumber(text)) return null
  const seconds = Number(text)
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null
}

/** A table line's form: its number form and seconds, or the problem that makes it of no form. */
function durationLineForm(
  line: string,
): { readonly ok: true; readonly numberForm: string; readonly seconds: number } | { readonly ok: false; readonly problem: DurationLineProblem } {
  if (line.includes('\r')) return { ok: false, problem: { kind: 'carriage-return' } }
  if (line === '') return { ok: false, problem: { kind: 'empty' } }
  const tab = line.indexOf('\t')
  if (tab < 0) return { ok: false, problem: { kind: 'no-tab' } }
  const script = line.slice(0, tab)
  const seconds = line.slice(tab + 1)
  // A number form is built from its digits as typed, so the script text is its own number form.
  if (!NUMBER_FORM_PATTERN.test(script)) return { ok: false, problem: { kind: 'bad-script', script } }
  const value = durationSeconds(seconds)
  if (value === null) return { ok: false, problem: { kind: 'bad-seconds', seconds } }
  return { ok: true, numberForm: script, seconds: value }
}

/** The pinned file names in canonical order, each keyed by its number form; throws for a name that is no script file name. */
function pinnedByNumberForm(pinned: readonly string[]): Map<string, string> {
  const byNumberForm = new Map<string, string>()
  for (const fileName of sortCanonical(pinned)) {
    const numberForm = fileNameNumberForm(fileName)
    if (numberForm === null) throw new Error(`duration table: pinned name is no script file name: ${JSON.stringify(fileName)}`)
    byNumberForm.set(numberForm, fileName)
  }
  return byNumberForm
}

/**
 * Parses the duration table against the pinned image's script list, given as
 * file names. A missing or unreadable source, or a first line
 * that is not exactly the header, gives every script the default and one
 * note. Otherwise each other line is used when it is `test-<n><TAB><seconds>`
 * (seconds a whole number above 0, at most `Number.MAX_SAFE_INTEGER`), names a script no earlier line of that
 * form names, and names a pinned script; else it is ignored and noted. A used
 * line that sorts before an earlier used line is noted too. A pinned script
 * with no entry gets the default, without a note.
 */
export function parseDurationTable(source: DurationTableSource, pinned: readonly string[]): DurationTable {
  const byNumberForm = pinnedByNumberForm(pinned)
  const defaults = (note: string): DurationTable => ({
    readable: false,
    estimates: new Map([...byNumberForm.values()].map((fileName) => [fileName, DEFAULT_ESTIMATE_SECONDS])),
    entries: new Map(),
    notes: [note],
  })
  if (source.kind === 'missing') return defaults(durationTableMissingNote())
  if (source.kind === 'unreadable') return defaults(durationTableReadFailedNote(source.error))
  const lines = durationTableLines(source.text)
  if (lines[0] !== DURATION_TABLE_HEADER) return defaults(durationTableWrongHeaderNote())

  const notes: string[] = []
  /** Each number form listed on a line of the table's form, with that line's number. */
  const listedOn = new Map<string, number>()
  const used = new Map<string, number>()
  /** The used line whose script sorts last so far, for the order note. */
  let latest: { readonly numberForm: string; readonly line: number } | null = null
  for (const [index, text] of lines.entries()) {
    if (index === 0) continue
    const line = index + 1
    const form = durationLineForm(text)
    if (!form.ok) {
      notes.push(durationLineIgnoredNote(line, form.problem))
      continue
    }
    const firstLine = listedOn.get(form.numberForm)
    if (firstLine !== undefined) {
      notes.push(durationLineIgnoredNote(line, { kind: 'repeated', numberForm: form.numberForm, firstLine }))
      continue
    }
    listedOn.set(form.numberForm, line)
    if (!byNumberForm.has(form.numberForm)) {
      notes.push(durationLineIgnoredNote(line, { kind: 'not-listed', numberForm: form.numberForm }))
      continue
    }
    used.set(form.numberForm, form.seconds)
    if (latest !== null && compareCanonical(form.numberForm, latest.numberForm) < 0) {
      notes.push(durationLineOutOfOrderNote(line, form.numberForm, latest.numberForm, latest.line))
    } else {
      latest = { numberForm: form.numberForm, line }
    }
  }

  const estimates = new Map<string, number>()
  const entries = new Map<string, number>()
  for (const [numberForm, fileName] of byNumberForm) {
    const seconds = used.get(numberForm)
    estimates.set(fileName, seconds ?? DEFAULT_ESTIMATE_SECONDS)
    if (seconds !== undefined) entries.set(numberForm, seconds)
  }
  return { readable: true, estimates, entries, notes }
}

/** The scheduling entry point's inputs; the run lifecycle passes them once, after the read-back. */
export interface SchedulingInput {
  /** The pinned image's script list, as file names, test-1 among them. */
  readonly pinned: readonly string[]
  /** The pinned image's duration table, unparsed. */
  readonly table: DurationTableSource
  /** The run's scheduling units. */
  readonly units: readonly SchedulingUnit[]
  /** The invocation: `--shard-timeout` sets every shard's limit. */
  readonly invocation: Invocation
  /** The admitted N: at least 1, at most the effective N. */
  readonly shards: number
}

/** The scheduling result: the parsed table, the assignment and the limits. */
export interface Schedule {
  /** Whether the table was read and its first line is the header. */
  readonly readable: boolean
  /** One estimate in seconds per pinned script, keyed by file name, in canonical order: its keys are the pinned list. */
  readonly estimates: ReadonlyMap<string, number>
  /** The table's used entries, seconds keyed by number form, in canonical order. */
  readonly entries: ReadonlyMap<string, number>
  /** The table notes, in their fixed order. */
  readonly notes: readonly string[]
  /** One entry per shard, from shard 1; each holds its limit in exact minutes. */
  readonly assignment: Assignment
  /** Each shard's limit as a duration on the clock, in whole milliseconds, keyed by shard number, from shard 1: what its limit timer is armed with. */
  readonly limitsMs: ReadonlyMap<number, number>
  /** T, the run's largest shard limit, in exact minutes. */
  readonly largestLimitMinutes: number
  /** T in whole milliseconds. */
  readonly largestLimitMs: number
}

/**
 * Assigns the units to shards by expected duration. Every
 * shard starts with test-1's estimate; units are taken longest first, ties in
 * the canonical order of each unit's first script, and each goes to the shard
 * with the smallest total, the lowest shard number on a tie. Each shard's list
 * is test-1, then its scripts in canonical order. With no units there is one
 * shard holding test-1 alone. Throws when N is above the number of units
 * holding a script, or 1 when there is none: the admitted N never is.
 */
export function assignShards(
  test1FileName: string,
  estimates: ReadonlyMap<string, number>,
  units: readonly SchedulingUnit[],
  shards: number,
  shardTimeoutMinutes: number | null,
): Assignment {
  if (!Number.isSafeInteger(shards) || shards < OPTION_RANGE_MIN) throw new Error(`assignShards: N is no whole number of at least ${OPTION_RANGE_MIN}: ${shards}`)
  const estimateOf = (script: Script): number => estimates.get(script.fileName) ?? DEFAULT_ESTIMATE_SECONDS
  const placed = units
    .map((unit) => {
      const scripts = [...unit.scripts].sort((a, b) => compareCanonicalNumbers(a.number, b.number))
      return { scripts, seconds: scripts.reduce((sum, script) => sum + estimateOf(script), 0) }
    })
    .filter((unit) => unit.scripts.length > 0)
    .sort((a, b) => b.seconds - a.seconds || compareCanonicalNumbers(a.scripts[0].number, b.scripts[0].number))

  const most = Math.max(OPTION_RANGE_MIN, placed.length)
  if (shards > most) throw new Error(`assignShards: N ${shards} is above ${most}, the most shards ${placed.length} units fill`)
  const dedicated = placed.filter(unit => unit.scripts.some(script => isCodexScript(script.fileName)))
  if (dedicated.some(unit => unit.scripts.length !== 1)) throw new Error('Codex shard may contain only test-1 and one Codex script')
  const ordinary = placed.filter(unit => !dedicated.includes(unit))
  if (shards < dedicated.length + (ordinary.length ? 1 : 0)) throw new Error('Insufficient shards for Codex login isolation')
  const ordinaryShards = shards - dedicated.length
  const test1Seconds = estimates.get(test1FileName) ?? DEFAULT_ESTIMATE_SECONDS
  const totals: number[] = Array.from({ length: shards }, () => test1Seconds)
  const members: Script[][] = Array.from({ length: shards }, () => [])
  for (const unit of ordinary) {
    let target = 0
    for (let k = 1; k < ordinaryShards; k++) if (totals[k] < totals[target]) target = k
    totals[target] += unit.seconds
    members[target].push(...unit.scripts)
  }
  dedicated.forEach((unit, index) => {
    const target = ordinaryShards + index
    members[target].push(...unit.scripts)
    totals[target] += unit.seconds
  })
  return members.map((scripts, index) => ({
    shard: index + 1,
    assigned: [test1FileName, ...scripts.sort((a, b) => compareCanonicalNumbers(a.number, b.number)).map((script) => script.fileName)],
    expectedSeconds: totals[index],
    limitMinutes: shardLimitMinutes(totals[index], shardTimeoutMinutes),
  }))
}

/**
 * The scheduling entry point: parses the
 * pinned image's duration table against its script list, assigns the run's
 * units to N shards, and gives each shard's limit and T, the largest. Throws
 * when the pinned list holds no test-1, which the read-back's checks have
 * already refused.
 */
export function scheduleRun(input: SchedulingInput): Schedule {
  const table = parseDurationTable(input.table, input.pinned)
  const test1 = numberFormOf(FIRST_SCRIPT_NUMBER)
  const test1FileName = input.pinned.find((fileName) => fileNameNumberForm(fileName) === test1)
  if (test1FileName === undefined) throw new Error(`scheduleRun: the pinned script list holds no ${test1}`)
  const timeout = input.invocation.shardTimeoutMinutes
  const assignment = assignShards(test1FileName, table.estimates, input.units, input.shards, timeout)
  const limitsMs = new Map(assignment.map((entry) => [entry.shard, shardLimitMs(entry.expectedSeconds, timeout)]))
  const largestLimitMs = Math.max(...limitsMs.values())
  return {
    readable: table.readable,
    estimates: table.estimates,
    entries: table.entries,
    notes: table.notes,
    assignment,
    limitsMs,
    largestLimitMinutes: largestLimitMs / MS_PER_MINUTE,
    largestLimitMs,
  }
}

// --- 8/ : shard limits, the limit timer, timing, the slow: lines and the duration-table block ---
//
// Each shard's wall-time limit and its own timer, and every
// run's timing values and report lines: arms the timers and
// fills the timing record; places the values and the ready lines in
// `results.json`, `summary.txt` and the timing summary. Every duration is computed in whole milliseconds; only messages
// round, minutes halves up through `roundMinutesHalfUp`, seconds up.

/**
 * A shard's wall-time limit in whole milliseconds, a duration on the clock
 * 2 × its expected total + 15 min, at least 30 min;
 * `--shard-timeout`'s minutes, with no floor, when given.
 */
export function shardLimitMs(expectedSeconds: number, shardTimeoutMinutes: number | null): number {
  if (shardTimeoutMinutes !== null) return shardTimeoutMinutes * MS_PER_MINUTE
  return Math.max(LIMIT_FLOOR_MINUTES * MS_PER_MINUTE, LIMIT_FACTOR * expectedSeconds * MS_PER_SECOND + LIMIT_ADDEND_MINUTES * MS_PER_MINUTE)
}

/**
 * A shard's wall-time limit in exact minutes, `shardLimitMs`
 * in minutes: one division of whole milliseconds, so a half minute is exact.
 * Only messages round it.
 */
export function shardLimitMinutes(expectedSeconds: number, shardTimeoutMinutes: number | null): number {
  return shardLimitMs(expectedSeconds, shardTimeoutMinutes) / MS_PER_MINUTE
}

/**
 * The cause the runner fixes for a shard over its limit: its minutes are the limit's, rounded halves up (93.4 gives 93,
 * 84.5 gives 85). renders its text, `wall-time limit of <m> min exceeded`.
 */
export function wallTimeLimitCause(limitMinutes: number): WallTimeLimitCause {
  return { kind: 'wall-time-limit', minutes: roundMinutesHalfUp(limitMinutes), fixedByRunner: true }
}

/** `shard-<k>`: a shard's subdirectory name, and its name in a timing line (Terms). */
function scheduleShardName(shard: number): string {
  return `${SHARD_DIR_PREFIX}${shard}`
}

/** A limit timer's outcome when it fires. */
export type LimitTimerOutcome =
  | {
      /** The result file's end marker line is complete: the shard is not over its limit, and its final reading is due now. */
      readonly kind: 'ended'
      readonly shard: number
    }
  | {
      /** Anything else (no file, an unreadable file, a partial last line, no marker): the shard is over its limit. */
      readonly kind: 'over-limit'
      readonly shard: number
    }

/** What one shard's limit timer is armed with. */
export interface LimitTimerOptions {
  /** The clock and timers (`RunnerDeps.clock`): the timer is scheduled only through them. */
  readonly clock: RunnerClock
  /** The run directory: the shard's result file is read from its `shard-<k>` subdirectory by shared runner helpers's rule (`readResultFile`). */
  readonly runDir: string
  readonly shard: number
  /** The shard container's start, epoch milliseconds (`ShardStarted.startedAtMs`). */
  readonly startedAtMs: number
  /** The shard's limit in whole milliseconds (`Schedule.limitsMs`). */
  readonly limitMs: number
  /** Called once, when the timer fires, with its outcome; never after `cancel`. */
  readonly onFire: (outcome: LimitTimerOutcome) => void
}

/** An armed limit timer. */
export interface LimitTimer {
  /** Cancels it: it never fires after this. Idempotent, and harmless after it fired. */
  cancel(): void
}

/**
 * The runtime's largest timer delay: 2^31 − 1 ms, about 24.8 days, a signed
 * 32-bit count. Bun and Node run a timer asked for more after 1 ms, so a limit
 * timer never asks for more: a longer wait is taken in steps of at most this,
 * and the limit still fires at its own moment.
 */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1

/** A limit timer option's value as its error names it: a number as is, a string JSON-quoted, anything else as `String` gives it. */
function shownTimerValue(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value)
}

/**
 * Arms one shard's limit timer: it fires at the container's
 * start + the limit, on its own timer, never waiting for a sample; armed after
 * that moment, it fires on the next timer tick, at least 1 ms later. When it
 * fires it reads the shard's result file and reports `ended` when the end
 * marker line is complete, else `over-limit`. It stops no container, fixes no
 * cause and writes nothing: acts on the outcome. Throws when `startedAtMs`
 * or `limitMs` is no finite number, `limitMs` is negative, or `shard` is no
 * whole number of at least 1: a wiring mistake, never an over-limit shard.
 */
export function armShardLimitTimer(options: LimitTimerOptions): LimitTimer {
  const { clock, runDir, shard, onFire, startedAtMs, limitMs } = options
  if (!Number.isFinite(startedAtMs)) throw new Error(`armShardLimitTimer: startedAtMs ${shownTimerValue(startedAtMs)} is not a finite number`)
  if (!Number.isFinite(limitMs)) throw new Error(`armShardLimitTimer: limitMs ${shownTimerValue(limitMs)} is not a finite number`)
  if (limitMs < 0) throw new Error(`armShardLimitTimer: limitMs ${limitMs} is negative`)
  if (!Number.isInteger(shard) || shard < 1) throw new Error(`armShardLimitTimer: shard ${shownTimerValue(shard)} is not a whole number of at least 1`)
  const dueAtMs = startedAtMs + limitMs
  let handle: unknown = null
  let done = false

  function arm(): void {
    const remainingMs = Math.max(0, dueAtMs - clock.now())
    handle = clock.setTimeout(fire, Math.min(remainingMs, MAX_TIMER_DELAY_MS))
  }

  function fire(): void {
    handle = null
    if (done) return
    if (clock.now() < dueAtMs) {
      arm()
      return
    }
    done = true
    const read = readResultFile(join(runDir, scheduleShardName(shard)))
    const ended = read.kind === 'events' && read.events.some((event) => event.kind === 'done')
    onFire(ended ? { kind: 'ended', shard } : { kind: 'over-limit', shard })
  }

  arm()
  return {
    cancel(): void {
      done = true
      if (handle !== null) clock.clearTimeout(handle)
      handle = null
    },
  }
}

/** One shard's moments and result file, as the run lifecycle records them. */
export interface ShardTimingRecord {
  readonly shard: number
  /** Its container's start, epoch milliseconds; null when it never started. */
  readonly startedAtMs: number | null
  /** Its final reading's moment, epoch milliseconds; null when it had none. */
  readonly finalReadingAtMs: number | null
  /** Its result file as read at its final reading by shared runner helpers's rule (`readResultFile`): its script outcomes and seconds. */
  readonly resultFile: ResultFileRead
}

/**
 * The timing record fills: every moment in epoch
 * milliseconds from the injected clock. A step that never started is null; a
 * step that started and never ended runs to the verdict.
 */
export interface TimingRecord {
  /** The runner's start. */
  readonly runnerStartAtMs: number
  /** The start of packing; null when packing never started. */
  readonly packingStartAtMs: number | null
  /** The base-build step's own run: null when the step did not run; its end null when it never ended. */
  readonly baseBuild: {
    readonly startedAtMs: number
    readonly endedAtMs: number | null
  } | null
  /** The moment the pinned image ID is known; null when it never was. */
  readonly pinnedKnownAtMs: number | null
  /** One per shard of the assignment, in shard order; none when the run was never scheduled. */
  readonly shards: readonly ShardTimingRecord[]
  /** The verdict's moment. */
  readonly verdictAtMs: number
}

/** One shard's wall time. */
export interface ShardSeconds {
  readonly shard: number
  /** From its container's start to its final reading; null when either moment is missing. */
  readonly seconds: number | null
}

/** One script's wall time in one shard, to the millisecond. */
export interface ScriptTime {
  readonly shard: number
  /** Its file name. */
  readonly script: string
  readonly result: ScriptResult
  /** Its time in whole milliseconds. */
  readonly ms: number
  /** Its time in seconds, three decimals at most: `ms` / 1000. */
  readonly seconds: number
}

/** The timing values. */
export interface TimingValues {
  /** `timing`: every value a number. */
  readonly timing: ResultsTiming
  /** `shards[].seconds`, one per shard of the record, in shard order. */
  readonly shards: readonly ShardSeconds[]
  /** `scripts[].seconds`: each script with an `end` line, in shard order, then result-file order; test-1 once per shard. */
  readonly scripts: readonly ScriptTime[]
}

/** Whole milliseconds from one moment to a later one; never below 0. */
function elapsedMs(fromMs: number, toMs: number): number {
  return Math.max(0, Math.round(toMs - fromMs))
}

/** Whole milliseconds in seconds. */
function msToSeconds(ms: number): number {
  return ms / MS_PER_SECOND
}

/** Whole milliseconds rounded up to whole seconds, in integer arithmetic: 35000 gives 35, 35001 gives 36, 0 gives 0. */
function ceilSeconds(ms: number): number {
  return Math.floor((ms + MS_PER_SECOND - 1) / MS_PER_SECOND)
}

/** A shard's script times from its result file's `end` lines, in file order, the first `end` line per script. */
function shardScriptTimes(record: ShardTimingRecord): ScriptTime[] {
  if (record.resultFile.kind !== 'events') return []
  const seen = new Set<string>()
  const times: ScriptTime[] = []
  for (const event of record.resultFile.events) {
    if (event.kind !== 'end' || seen.has(event.fileName)) continue
    seen.add(event.fileName)
    const ms = Math.round(event.seconds * MS_PER_SECOND)
    times.push({ shard: record.shard, script: event.fileName, result: event.result, ms, seconds: msToSeconds(ms) })
  }
  return times
}

/**
 * The timing values from the record. The build runs from the
 * start of packing to the moment the pinned ID is known, the base build
 * included; the base build is its step's own run, 0 when it did not run; the
 * total runs from the runner's start to the verdict. One rule makes every
 * value a number in every run: a step that never started counts 0, and a step
 * that started and never ended (a build whose pinned ID was never known, a
 * base build cut short) runs to the verdict. A shard's seconds are null when
 * its container start or its final reading is missing.
 */
export function timingValues(record: TimingRecord): TimingValues {
  const { packingStartAtMs, baseBuild, verdictAtMs } = record
  const buildMs = packingStartAtMs === null ? 0 : elapsedMs(packingStartAtMs, record.pinnedKnownAtMs ?? verdictAtMs)
  const baseBuildMs = baseBuild === null ? 0 : elapsedMs(baseBuild.startedAtMs, baseBuild.endedAtMs ?? verdictAtMs)
  const shards = [...record.shards].sort((a, b) => a.shard - b.shard)
  return {
    timing: {
      buildSeconds: msToSeconds(buildMs),
      baseBuildSeconds: msToSeconds(baseBuildMs),
      totalSeconds: msToSeconds(elapsedMs(record.runnerStartAtMs, verdictAtMs)),
    },
    shards: shards.map((shard) => ({
      shard: shard.shard,
      seconds: shard.startedAtMs === null || shard.finalReadingAtMs === null ? null : msToSeconds(elapsedMs(shard.startedAtMs, shard.finalReadingAtMs)),
    })),
    scripts: shards.flatMap(shardScriptTimes),
  }
}

/** `build: <s> s (base build <b> s)`: the build time with its base-build part. */
export function buildTimeLine(buildSeconds: number, baseBuildSeconds: number): string {
  return `build: ${formatResultSeconds(buildSeconds)} s (base build ${formatResultSeconds(baseBuildSeconds)} s)`
}

/** `shard-<k>: <s> s`, or `shard-<k>: not timed` when its seconds are null. */
export function shardTimeLine(shard: number, seconds: number | null): string {
  return `${scheduleShardName(shard)}: ${seconds === null ? 'not timed' : `${formatResultSeconds(seconds)} s`}`
}

/** `total: <s> s`: the runner's start to the verdict. */
export function totalTimeLine(totalSeconds: number): string {
  return `total: ${formatResultSeconds(totalSeconds)} s`
}

/** `shard-<k> <file name>: <s> s (pass|fail)`: one script's time in one shard. */
export function scriptTimeLine(time: ScriptTime): string {
  return `${scheduleShardName(time.shard)} ${time.script}: ${formatResultSeconds(time.seconds)} s (${time.result})`
}

/** The timing lines, in this order: the build time with its base-build part, each shard's time in shard order, the total. */
export function timingLines(values: TimingValues): string[] {
  return [
    buildTimeLine(values.timing.buildSeconds, values.timing.baseBuildSeconds),
    ...values.shards.map((shard) => shardTimeLine(shard.shard, shard.seconds)),
    totalTimeLine(values.timing.totalSeconds),
  ]
}

/** Each script's time line, in the values' order: shard order, then result-file order. */
export function scriptTimeLines(values: TimingValues): string[] {
  return values.scripts.map(scriptTimeLine)
}

/** Each script's highest time over the shards, in whole milliseconds, keyed by file name. */
function highestScriptMs(times: readonly ScriptTime[]): Map<string, number> {
  const highest = new Map<string, number>()
  for (const time of times) highest.set(time.script, Math.max(highest.get(time.script) ?? 0, time.ms))
  return highest
}

/** `slow: <file name> took <s> s, estimate <e> s`, s whole seconds rounded up. */
export function slowLine(fileName: string, tookSeconds: number, estimateSeconds: number): string {
  return `slow: ${fileName} took ${tookSeconds} s, estimate ${estimateSeconds} s`
}

/**
 * The `slow:` lines, in canonical order: one for each script
 * whose time is strictly more than 1.5 × its estimate (the default for a
 * script with none). A script in several shards, test-1, is judged and shown
 * once, with its highest time. A script with no recorded time has no line.
 */
export function slowLines(estimates: ReadonlyMap<string, number>, times: readonly ScriptTime[]): string[] {
  const lines: string[] = []
  const highest = highestScriptMs(times)
  for (const script of sortCanonical([...highest.keys()])) {
    const ms = highest.get(script) ?? 0
    const estimate = estimates.get(script) ?? DEFAULT_ESTIMATE_SECONDS
    if (ms > SLOW_FACTOR * estimate * MS_PER_SECOND) lines.push(slowLine(script, ceilSeconds(ms), estimate))
  }
  return lines
}

/** The line introducing the duration-table block, naming how many lines follow it. */
export function durationTableBlockIntro(blockLineCount: number): string {
  return `duration table block, the next ${blockLineCount} lines: paste them as ${DURATION_TABLE_PATH} to refresh the table`
}

/**
 * The duration-table block: the header, then one
 * `test-<n><TAB><seconds>` line per pinned script (the estimates' keys), in
 * canonical order: this run's time, rounded up to whole seconds and never
 * below 1, for a script that passed in every shard of the assignment holding
 * it (test-1: every shard), with its highest time; else the table's used
 * entry; else no line. Exactly `tests/ci-durations.tsv`'s lines; each ends in
 * a line feed when written. The introducing line is not part of it.
 */
export function durationTableBlock(schedule: Pick<Schedule, 'estimates' | 'entries' | 'assignment'>, times: readonly ScriptTime[]): string[] {
  const passedIn = new Map<string, Map<number, number>>()
  for (const time of times) {
    if (time.result !== 'pass') continue
    const shards = passedIn.get(time.script) ?? new Map<number, number>()
    shards.set(time.shard, Math.max(shards.get(time.shard) ?? 0, time.ms))
    passedIn.set(time.script, shards)
  }
  const lines = [DURATION_TABLE_HEADER]
  for (const fileName of sortCanonical([...schedule.estimates.keys()])) {
    const numberForm = fileNameNumberForm(fileName)
    if (numberForm === null) throw new Error(`durationTableBlock: pinned name is no script file name: ${JSON.stringify(fileName)}`)
    const holders = schedule.assignment.filter((entry) => entry.assigned.includes(fileName)).map((entry) => entry.shard)
    const passed = passedIn.get(fileName)
    const measuredMs =
      holders.length > 0 && passed !== undefined && holders.every((shard) => passed.has(shard)) ? Math.max(...holders.map((shard) => passed.get(shard) ?? 0)) : null
    const seconds = measuredMs !== null ? Math.max(1, ceilSeconds(measuredMs)) : schedule.entries.get(numberForm)
    if (seconds !== undefined) lines.push(`${numberForm}\t${seconds}`)
  }
  return lines
}

/** The timing report's values and ready lines; result rendering places them in the contract order. */
export interface TimingReport {
  readonly values: TimingValues
  /** The build time with its base-build part, each shard's time, the total. */
  readonly timingLines: readonly string[]
  /** Each script's time. */
  readonly scriptLines: readonly string[]
  /** The introducing line, then the block; none for a run that was never scheduled. */
  readonly blockLines: readonly string[]
  readonly slowLines: readonly string[]
  /** The table notes; none for a run that was never scheduled. */
  readonly notes: readonly string[]
}

/**
 * The timing report from the record and the scheduling result.
 * A run that never got a pinned list, so was never scheduled (a build failure,
 * a stop before the read-back), passes null: it has no block, no `slow:`
 * lines and no table notes, and its timing values are numbers all the same.
 */
export function timingReport(record: TimingRecord, schedule: Schedule | null): TimingReport {
  const values = timingValues(record)
  const block = schedule === null ? [] : durationTableBlock(schedule, values.scripts)
  return {
    values,
    timingLines: timingLines(values),
    scriptLines: scriptTimeLines(values),
    blockLines: schedule === null ? [] : [durationTableBlockIntro(block.length), ...block],
    slowLines: schedule === null ? [] : slowLines(schedule.estimates, values.scripts),
    notes: schedule === null ? [] : schedule.notes,
  }
}

// ---------------------------------------------------------------------------
// 9. Lock, reservations and sweep
// ---------------------------------------------------------------------------

// --- 9/ : the account's home and the admission lock ---
//
// Admission happens one run at a time across every worktree, lane and session
// of the account. The lock is an exclusive `flock(2)` that the
// runner process itself holds on `admission.lock` in `.config/cscb-ci/` under
// the account's home, so the kernel frees it when the runner dies, and every
// worktree finds it at the same path.
//
// - The account's home comes from the first password-file line for the
//   runner's user ID (`accountHomeFrom`, the same rule as the test helper's
//   `passwdHomeFrom`), read through `RunnerDeps.readPasswordFile`; never from
//   `$HOME`, `os.homedir()` or `os.userInfo()`. Nothing here reads at import.
// - The flock is libc's, reached through `bun:ffi`, which is loaded, with
//   libc, on the first lock attempt. The lock file's descriptor is opened
//   close-on-exec, so no child holds it.
// - Take waits at most `LOCK_WAIT_MS` on the injected clock, retrying every
//   `LOCK_POLL_MS` with the last try at the wait's end exactly, then refuses
//   naming the holder recorded in the file. Once the flock is taken, the
//   runner's own `<RUN_ID>-<PID>` is written into the file in place, for
//   messages only: the flock alone decides who holds the lock.
// - The lock file is never renamed, replaced or removed: a new inode would let
//   two runs each hold "the" lock.
//
// binds the real lock directory (`admissionLockDir` of the resolved home)
// at step 6, takes the lock there, and releases it at step 11 and on every
// refusal and stop that holds it. takes the account's home from
// composition for `/ci-live`'s real-run lock.

/** The admission lock's file name in the lock directory; never a reservation name. */
export const LOCK_FILE_NAME = 'admission.lock'
/** The lock directory below the account's home. */
export const LOCK_DIR_SUBPATH = '.config/cscb-ci'
/** How often take retries a busy lock on the injected clock, well under `LOCK_WAIT_MS`; the last try falls at the wait's end exactly. */
export const LOCK_POLL_MS = 250

/** A password-file entry's fields: at least seven, the user ID third and the home sixth (passwd(5)). */
const PASSWORD_ENTRY_FIELDS = 7
const PASSWORD_UID_FIELD = 2
const PASSWORD_HOME_FIELD = 5

/** The first password-file line whose user-ID field is exactly `uid` in decimal, split into its fields; undefined when there is none. */
function firstPasswordEntry(passwordText: string, uid: number): readonly string[] | undefined {
  if (typeof passwordText !== 'string' || !Number.isSafeInteger(uid) || uid < 0) return undefined
  const wanted = String(uid)
  for (const line of passwordText.split('\n')) {
    const fields = line.split(':')
    if (fields[PASSWORD_UID_FIELD] === wanted) return fields
  }
  return undefined
}

/** The home one password-file entry gives: its sixth field, when the entry has at least seven fields and that field is an absolute path. */
function passwordEntryHome(fields: readonly string[]): string | undefined {
  const home = fields[PASSWORD_HOME_FIELD]
  return fields.length >= PASSWORD_ENTRY_FIELDS && home !== undefined && isAbsolute(home) ? home : undefined
}

/**
 * The account's home by the password-file rule: the
 * first line whose user-ID field equals `uid` written in decimal decides (a
 * leading zero or a space does not match); it gives its sixth field when it
 * has at least seven fields and that field is absolute, else undefined. A
 * later line for the same user ID is never used. Pure; the same rule as
 * `passwdHomeFrom` in `tests/test-helpers/host-safe-env.ts`.
 */
export function accountHomeFrom(passwordText: string, uid: number): string | undefined {
  const fields = firstPasswordEntry(passwordText, uid)
  return fields === undefined ? undefined : passwordEntryHome(fields)
}

/** Why the account's home could not be found: the password file unreadable, no line for the user ID, or a first such line that gives no home. */
export type AccountHomeFailure =
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }
  | {
      readonly kind: 'no-entry'
    }
  | {
      readonly kind: 'no-home'
    }

/** The not-runnable refusal for an account's home that could not be found (kind null), naming the user ID and `/etc/passwd`. */
export function accountHomeRefusal(uid: number, failure: AccountHomeFailure): Refusal {
  const cause =
    failure.kind === 'unreadable'
      ? `${REAL_PASSWORD_FILE} could not be read: ${dependencyErrorText(failure.error)}`
      : failure.kind === 'no-entry'
        ? `${REAL_PASSWORD_FILE} has no line for user ID ${uid}`
        : `the first line of ${REAL_PASSWORD_FILE} for user ID ${uid} gives no absolute home in its sixth of at least seven fields`
  return buildRefusal(null, `the account's home for user ID ${uid} could not be found in ${REAL_PASSWORD_FILE}`, [cause])
}

/** The account's home, or the refusal that it could not be found. */
export type AccountHomeResolution =
  | {
      readonly ok: true
      readonly home: string
    }
  | {
      readonly ok: false
      readonly refusal: Refusal
    }

/** The account's home: the password file read through the injected dependency, by `accountHomeFrom` for the injected user ID. */
export function resolveAccountHome(deps: Pick<RunnerDeps, 'uid' | 'readPasswordFile'>): AccountHomeResolution {
  const text = deps.readPasswordFile()
  if (!text.ok) return { ok: false, refusal: accountHomeRefusal(deps.uid, { kind: 'unreadable', error: text.error }) }
  const fields = firstPasswordEntry(text.value, deps.uid)
  if (fields === undefined) return { ok: false, refusal: accountHomeRefusal(deps.uid, { kind: 'no-entry' }) }
  const home = passwordEntryHome(fields)
  if (home === undefined) return { ok: false, refusal: accountHomeRefusal(deps.uid, { kind: 'no-home' }) }
  return { ok: true, home }
}

/** The lock directory under an account's home, `<home>/.config/cscb-ci`. */
export function admissionLockDir(accountHome: string): string {
  return join(accountHome, LOCK_DIR_SUBPATH)
}

/** The lock file in a lock directory, `<lockDir>/admission.lock`. */
export function admissionLockPath(lockDir: string): string {
  return join(lockDir, LOCK_FILE_NAME)
}

/** The lock file's holder record: the holder's `<RUN_ID>-<PID>` and a line feed. */
export function formatLockHolder(holder: Owner): string {
  return `${formatOwner(holder)}\n`
}

/** The holder a lock file's text records: one `<RUN_ID>-<PID>` line, its line feed optional; null for any other text. */
export function parseLockHolder(text: string): Owner | null {
  const line = text.endsWith('\n') ? text.slice(0, -1) : text
  if (LINE_BREAK_PATTERN.test(line)) return null
  return parseOwner(line)
}

/** The busy-lock refusal, kind null, naming the PID and RUN_ID recorded in the lock file; an unknown holder when none could be read. */
export function busyLockRefusal(holder: Owner | null): Refusal {
  const named = holder === null ? 'an unknown run holds it' : `run ${holder.runId} (PID ${holder.pid}) holds it`
  return buildRefusal(null, `the admission lock stayed busy for ${LOCK_WAIT_MS / 1000} s: ${named}`, [
    'another /ci run is being admitted; try again once its admission is done',
  ])
}

/** libc's `flock` operations (`<sys/file.h>`). */
const LIBC_LOCK_EXCLUSIVE = 2
const LIBC_LOCK_SHARED = 1
const LIBC_LOCK_NON_BLOCKING = 4
const LIBC_LOCK_UNLOCK = 8
/** The C library `flock` is loaded from. */
const LIBC_FILE_NAME = 'libc.so.6'
/** Linux's `O_CLOEXEC`, which `node:fs` constants do not export: no child inherits the descriptor. */
const OPEN_CLOSE_ON_EXEC = 0o2000000
/** How many times one lock try repeats a `flock` a signal interrupted. */
const FLOCK_INTERRUPTED_TRIES = 3
/** The most of a lock file's text read for its holder record. */
const LOCK_RECORD_MAX_BYTES = 4096

/** libc's `flock` and the calling thread's `errno`. */
interface LibcFlock {
  flock(fd: number, operation: number): number
  errno(): number
}

let libcFlockBinding: LibcFlock | null = null

/** libc's `flock`, with `bun:ffi` and libc loaded on first use, never at import. Throws when libc cannot be loaded. */
function libcFlock(): LibcFlock {
  if (libcFlockBinding === null) {
    const ffi = require('bun:ffi') as typeof import('bun:ffi')
    const libc = ffi.dlopen(LIBC_FILE_NAME, {
      flock: { args: [ffi.FFIType.i32, ffi.FFIType.i32], returns: ffi.FFIType.i32 },
      __errno_location: { args: [], returns: ffi.FFIType.ptr },
    })
    libcFlockBinding = {
      flock: (fd, operation) => libc.symbols.flock(fd, operation),
      errno: () => {
        const at = libc.symbols.__errno_location()
        return at === null ? 0 : ffi.read.i32(at, 0)
      },
    }
  }
  return libcFlockBinding
}

/** An errno's name, such as `ENOLCK`, or its number. */
function errnoName(errno: number): string {
  const entry = Object.entries(osConstants.errno).find(([, value]) => value === errno)
  return entry === undefined ? `errno ${errno}` : entry[0]
}

/** One exclusive, non-blocking flock try: taken; held by another descriptor; or failed for another reason, never reported as held. */
export type FlockAttempt =
  | {
      readonly kind: 'taken'
    }
  | {
      readonly kind: 'held'
    }
  | {
      readonly kind: 'error'
      readonly error: string
    }

/** An open lock file: one close-on-exec, read-write descriptor that flocks and records the holder in place. */
export interface LockFile {
  readonly path: string
  /** Whether opening it created the file. */
  readonly created: boolean
  /** Tries an exclusive, non-blocking flock on the descriptor. */
  tryLock(): FlockAttempt
  /** The file's text (at most 4 KiB of it), read through the descriptor. */
  readText(): DepRead<string>
  /** Replaces the file's text in place through the descriptor: same inode, never a rename. */
  writeText(text: string): DepRead<null>
  /** Unlocks and closes the descriptor; later calls do nothing, and later tries and reads fail. */
  release(): void
}

/** Opens a lock file read-write and close-on-exec, creating it 0600 when missing; throws on failure. */
function openLockDescriptor(path: string): { fd: number; created: boolean } {
  const flags = fsConstants.O_RDWR | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK | OPEN_CLOSE_ON_EXEC
  let fd: number
  let created = true
  try {
    fd = openSync(path, flags | fsConstants.O_CREAT | fsConstants.O_EXCL, WRITTEN_FILE_MODE)
  } catch (err) {
    if (errnoCode(err) !== 'EEXIST') throw err
    if (!lstatSync(path).isFile()) throw new Error(UNSAFE_ENTRY_REASON)
    fd = openSync(path, flags)
    created = false
  }
  try {
    checkedRunnerFile(fd, path)
    if (created) fchmodSync(fd, WRITTEN_FILE_MODE)
    return { fd, created }
  } catch (err) {
    closeSync(fd)
    throw err
  }
}

/**
 * The flock primitive: opens `path` on a descriptor no child
 * inherits, creating the file 0600 when it is missing (an existing file is
 * used as it is), or answers why it could not. Locking loads libc on first
 * use. Two descriptors on one file contend, in one process as in two.
 */
export function openLockFile(path: string, mode: 'shared' | 'exclusive' = 'exclusive'): DepRead<LockFile> {
  let opened: { fd: number; created: boolean }
  try {
    opened = openLockDescriptor(path)
  } catch (err) {
    return { ok: false, error: `the lock file could not be opened: ${dependencyErrorText(err)}` }
  }
  let fd: number | null = opened.fd
  const releasedError = `the lock file is released: ${path}`
  return {
    ok: true,
    value: {
      path,
      created: opened.created,
      tryLock() {
        if (fd === null) return { kind: 'error', error: releasedError }
        let libc: LibcFlock
        try { checkedRunnerFile(fd, path) }
        catch { return { kind: 'error', error: UNSAFE_ENTRY_REASON } }
        try {
          libc = libcFlock()
        } catch (err) {
          return { kind: 'error', error: `flock could not be loaded: ${dependencyErrorText(err)}` }
        }
        let errno = 0
        for (let attempt = 0; attempt < FLOCK_INTERRUPTED_TRIES; attempt++) {
          if (libc.flock(fd, (mode === 'shared' ? LIBC_LOCK_SHARED : LIBC_LOCK_EXCLUSIVE) | LIBC_LOCK_NON_BLOCKING) === 0) return { kind: 'taken' }
          errno = libc.errno()
          if (errno === osConstants.errno.EWOULDBLOCK) return { kind: 'held' }
          if (errno !== osConstants.errno.EINTR) break
        }
        return { kind: 'error', error: `flock failed on ${path}: ${errnoName(errno)}` }
      },
      readText() {
        if (fd === null) return { ok: false, error: releasedError }
        try {
          checkedRunnerFile(fd, path)
          const bytes = new Uint8Array(LOCK_RECORD_MAX_BYTES)
          const count = readSync(fd, bytes, 0, bytes.length, 0)
          return { ok: true, value: new TextDecoder().decode(bytes.subarray(0, count)) }
        } catch (err) {
          return { ok: false, error: `the lock file could not be read: ${dependencyErrorText(err)}` }
        }
      },
      writeText(text) {
        if (fd === null) return { ok: false, error: releasedError }
        try {
          const bytes = new TextEncoder().encode(text)
          let written = 0
          while (written < bytes.length) {
            checkedRunnerFile(fd, path)
            const count = writeSync(fd, bytes, written, bytes.length - written, written)
            if (count <= 0) throw new Error(`no bytes written to ${path}`)
            written += count
          }
          checkedRunnerFile(fd, path)
          ftruncateSync(fd, bytes.length)
          return { ok: true, value: null }
        } catch (err) {
          return { ok: false, error: `the lock file could not be written: ${dependencyErrorText(err)}` }
        }
      },
      release() {
        if (fd === null) return
        const held = fd
        fd = null
        // libc is loaded only once a try was made; before that no flock can be held.
        libcFlockBinding?.flock(held, LIBC_LOCK_UNLOCK)
        try {
          closeSync(held)
        } catch {
          // Closing frees the flock in any case; there is nothing to report on a release path.
        }
      },
    },
  }
}

/** Creates the lock directory 0700 when missing (its missing parents too); an existing one is used as it is. */
function ensureLockDir(lockDir: string): DepRead<null> {
  try {
    const created = mkdirSync(lockDir, { recursive: true, mode: RUN_DIR_MODE })
    if (created !== undefined) chmodSync(lockDir, RUN_DIR_MODE)
    return { ok: true, value: null }
  } catch (err) {
    return { ok: false, error: `the lock directory could not be created: ${dependencyErrorText(err)}` }
  }
}

/** A held admission lock. */
export interface AdmissionLock {
  /** The lock file's path. */
  readonly path: string
  /** Unlocks and closes; the file stays where it is. A second call does nothing, so refusal and stop paths may call it freely. */
  release(): void
}

/**
 * What take found: the lock taken; busy past the wait, with the recorded
 * holder (null when unreadable) and the busy-lock refusal; or an error
 * creating, opening, locking or recording, which is not busy and was never
 * retried as busy.
 */
export type LockTake =
  | {
      readonly kind: 'taken'
      readonly lock: AdmissionLock
    }
  | {
      readonly kind: 'busy'
      readonly holder: Owner | null
      readonly refusal: Refusal
    }
  | {
      readonly kind: 'error'
      readonly error: string
    }

/** Waits `delayMs` on the injected clock. */
function clockDelay(clock: RunnerClock, delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    clock.setTimeout(resolve, delayMs)
  })
}

/**
 * Takes the admission lock in `lockDir` for `holder`: creates
 * the directory (0700) and the file (0600) when missing, tries the flock at
 * once and then every `LOCK_POLL_MS` on `clock` until `LOCK_WAIT_MS` has
 * passed, the last try at that mark exactly, and once taken records the
 * holder in the file in place. A free lock is taken with no wait, whatever the
 * file records. Never resolves rejected.
 */
export async function takeAdmissionLock(lockDir: string, holder: Owner, clock: RunnerClock): Promise<LockTake> {
  const dir = ensureLockDir(lockDir)
  if (!dir.ok) return { kind: 'error', error: dir.error }
  const opened = openLockFile(admissionLockPath(lockDir))
  if (!opened.ok) return { kind: 'error', error: opened.error }
  const file = opened.value
  const deadline = clock.now() + LOCK_WAIT_MS
  for (;;) {
    const attempt = file.tryLock()
    if (attempt.kind === 'taken') {
      const recorded = file.writeText(formatLockHolder(holder))
      if (!recorded.ok) {
        file.release()
        return { kind: 'error', error: recorded.error }
      }
      return { kind: 'taken', lock: { path: file.path, release: () => file.release() } }
    }
    if (attempt.kind === 'error') {
      file.release()
      return { kind: 'error', error: attempt.error }
    }
    const left = deadline - clock.now()
    if (left <= 0) {
      const text = file.readText()
      const recordedHolder = text.ok ? parseLockHolder(text.value) : null
      file.release()
      return { kind: 'busy', holder: recordedHolder, refusal: busyLockRefusal(recordedHolder) }
    }
    await clockDelay(clock, Math.min(LOCK_POLL_MS, left))
  }
}

// --- 9/ : reservations: write, remove and read ---
//
// A reservation is `<RUN_ID>-<PID>.json` in the lock directory.
// Its names, shape, serializer and parser are (section 5, ); this
// sub-banner writes, removes and reads the files. Holding the lock while
// writing is the caller's duty (step 10). None of these touches any file
// in the lock directory whose name is not the reservation name in question.

/** What a reservation records for one run: its owner, N, the per-shard cap and the run kind. */
export interface ReservationRequest {
  readonly owner: Owner
  /** N. */
  readonly shards: number
  /** The per-shard memory cap in bytes. */
  readonly memoryCapBytes: number
  readonly extraMemoryBytes?: number
  /** The run's burst-driver scripts. */
  readonly driverScripts?: number
  readonly kind: RunKind
}

/** The reservation a spec gives: memory N × the cap, CPUs `runCpus`. */
export function buildReservation(spec: ReservationRequest): Reservation {
  return {
    version: RESERVATION_FORMAT_VERSION,
    runId: spec.owner.runId,
    pid: spec.owner.pid,
    shards: spec.shards,
    memoryBytes: spec.shards * spec.memoryCapBytes + (spec.extraMemoryBytes ?? 0),
    cpus: runCpus(spec.shards, spec.driverScripts ?? 0),
    kind: spec.kind,
  }
}

/**
 * Writes the owner's reservation into `lockDir` whole:
 * `writeWholeFile` writes `reservationTempFileName(owner)`, which is never a
 * reservation name, then renames it to `reservationFileName(owner)`, so the
 * reservation-named file appears only by the rename. A failure is returned,
 * never thrown: a spec the serializer refuses writes nothing, and a failed
 * write leaves no reservation-named file of its own and removes its temporary
 * file where it can. The caller holds the lock and decides how the run ends.
 */
export function writeReservation(lockDir: string, spec: ReservationRequest): WriteResult {
  const fileName = reservationFileName(spec.owner)
  let text: string
  try {
    text = serializeReservation(buildReservation(spec))
  } catch (err) {
    return { ok: false, error: `writing ${join(lockDir, fileName)} failed: ${dependencyErrorText(err)}` }
  }
  return writeWholeFile(lockDir, fileName, text)
}

/** A reservation removal's outcome: removed, already gone (no failure), or failed with its cleanup-failure line. */
export type ReservationRemoval =
  | {
      readonly kind: 'removed'
    }
  | {
      readonly kind: 'absent'
    }
  | {
      readonly kind: 'failed'
      /** The cleanup-failure line, already written to the runner log; the caller lists it (`RunState.cleanupFailures`). */
      readonly line: string
    }

/**
 * Removes one owner's reservation from `lockDir`: own in
 * cleanup and refusals, sweep for dead owners. A file already gone is no
 * failure. Any other failure is written to the runner log and returned as a
 * cleanup failure, never thrown.
 */
export function removeReservation(lockDir: string, owner: Owner, log: RunnerLogSink): ReservationRemoval {
  const path = join(lockDir, reservationFileName(owner))
  try {
    unlinkSync(path)
    return { kind: 'removed' }
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return { kind: 'absent' }
    const line = `removing reservation ${path} failed: ${dependencyErrorText(err)}`
    log(line)
    return { kind: 'failed', line }
  }
}

/** One reservation-named entry as read: valid, bad with its reason, or gone since the listing. */
type ReservationEntryRead =
  | {
      readonly kind: 'valid'
      readonly reservation: Reservation
    }
  | {
      readonly kind: 'bad'
      readonly reason: string
    }
  | {
      readonly kind: 'gone'
    }

/** Reads and parses one reservation-named entry. Only a regular file is read, never through a link; a parsed file whose `runId` and `pid` are not its file name's owner is bad. */
function readReservationEntry(path: string, owner: Owner): ReservationEntryRead {
  try {
    const stats = lstatSync(path, { throwIfNoEntry: false })
    if (stats === undefined) return { kind: 'gone' }
    if (!stats.isFile()) return { kind: 'bad', reason: 'not a regular file' }
  } catch (err) {
    return { kind: 'bad', reason: dependencyErrorText(err) }
  }
  const read = readFileText(path)
  if (read.kind === 'missing') return { kind: 'gone' }
  if (read.kind === 'unreadable') return { kind: 'bad', reason: read.error }
  const parsed = parseReservation(read.text)
  if (!parsed.ok) return { kind: 'bad', reason: parsed.error }
  const named = { runId: parsed.value.runId, pid: parsed.value.pid }
  if (named.runId !== owner.runId || named.pid !== owner.pid) {
    return { kind: 'bad', reason: `it names the owner ${formatOwner(named)}, not its file name's ${formatOwner(owner)}` }
  }
  return { kind: 'valid', reservation: parsed.value }
}

/**
 * Reads every reservation in `lockDir`, for sweep and
 * admission readings; it removes nothing and formats no refusal.
 * - Only reservation names are read (`reservationOwnerFromFileName`); every
 *   other entry, `admission.lock` and temporary write names among them, is
 *   ignored.
 * - Each entry carries its owner, read from its file name, and that owner's
 * liveness ( `isOwnerAlive`).
 * - Valid: parsed by `parseReservation`, naming its file name's owner.
 *   Bad: not a regular file, unreadable, unparseable, of another version or
 *   shape, or naming another owner, with its reason on one line.
 * - An entry gone by the time it is read is absent, with no error.
 * - A directory that cannot be listed is `{ kind: 'failed', error }`, the
 * error on one line; turns it into a failed reading, into a cleanup
 *   failure.
 * Both lists are in file-name order.
 */
export function readReservations(lockDir: string, probe: OwnerLivenessProbe): ReservationListing {
  let names: string[]
  try {
    names = readdirSync(lockDir)
  } catch (err) {
    return { kind: 'failed', error: dependencyErrorText(err) }
  }
  const valid: ListedReservation[] = []
  const bad: BadReservationFile[] = []
  for (const fileName of names.sort()) {
    const owner = reservationOwnerFromFileName(fileName)
    if (owner === null) continue
    const entry = readReservationEntry(join(lockDir, fileName), owner)
    if (entry.kind === 'gone') continue
    const ownerAlive = isOwnerAlive(owner, probe)
    if (entry.kind === 'valid') valid.push({ fileName, reservation: entry.reservation, owner, ownerAlive })
    else bad.push({ fileName, owner, ownerAlive, reason: entry.reason })
  }
  return { kind: 'listed', valid, bad }
}

// --- 9/ : the sweep and the image-removal primitives ---
//
// The image-removal primitives, which cleanup reuses, and
// the sweep of dead runs' leftovers, which calls at step 7
// under the lock.
//
// Only two kinds of image removal exist, both held here:
// - `removeRunPrivateTag`: one run-private tag removed by its name, the tag
//   built from an owner and a role, so it can never be an ID, a digest or a
//   tag of any other shape;
// - `removeOwnerUntaggedImages`: a listing of untagged images carrying exactly
//   one owner label, then, only when it found one, a prune of untagged images
//   filtered on that label, retried `PRUNE_RETRIES` times `PRUNE_RETRY_INTERVAL_MS`
//   apart on the injected clock while Docker answers it is already running.
// Neither forces. Each writes its failure to the runner log and returns the
// cleanup-failure line (`RunState.cleanupFailures`); none throws, and a runner
// log sink that throws loses only its line.
//
// The sweep lists (`listSweepLeftovers`), selects (`selectSweepLeftovers`,
// pure) and removes (`sweepLeftovers`) in the fixed order: containers,
// reservations, tags, untagged images. It never refuses the run, and touches
// no file but dead owners' reservations in the lock directory: never the
// system temp directory nor any run directory.

/** Writes a cleanup-failure line to the runner log; a sink that throws loses only this line, so no failure is thrown past the caller. */
function logCleanupFailure(log: RunnerLogSink, line: string): string {
  try {
    log(line)
  } catch {
    // The line is still returned and listed; the log's own failure is not the sweep's.
  }
  return line
}

/** A run-private tag removal's outcome: removed, already gone (no failure), or failed with its cleanup-failure line, already logged. */
export type RunPrivateTagRemoval =
  | {
      readonly kind: 'removed'
    }
  | {
      readonly kind: 'absent'
    }
  | {
      readonly kind: 'failed'
      /** The cleanup-failure line, already written to the runner log; the caller lists it (`RunState.cleanupFailures`). */
      readonly line: string
    }

/**
 * Removes one run-private tag by its name: the tag
 * `cscb-ci-run:<RUN_ID>-<PID>-<role>` built from `tag`'s owner and role,
 * through tag-removal form, never forced. Docker deletes the image with
 * its last tag when no container uses it. A tag Docker does
 * not know is absent, not a failure. Any other failure is written to the
 * runner log as `removing image tag <tag> failed: <error>` and returned.
 */
export async function removeRunPrivateTag(docker: DockerContext, tag: RunTag, log: RunnerLogSink): Promise<RunPrivateTagRemoval> {
  const name = formatRunTag(tag.owner, tag.role)
  const removed = await removeImageTag(docker, name)
  if (removed.ok) return { kind: 'removed' }
  if (removed.exitCode !== null && removed.error.includes(DOCKER_NO_SUCH_IMAGE_TEXT)) return { kind: 'absent' }
  return { kind: 'failed', line: logCleanupFailure(log, `removing image tag ${name} failed: ${removed.error}`) }
}

/** The filters of the listing a prune needs: untagged images carrying exactly this owner label value. */
export function ownerUntaggedImageFilters(ownerLabelValue: string): ImageListFilter[] {
  return [{ kind: 'dangling' }, { kind: 'label', key: OWNER_LABEL, value: ownerLabelValue }]
}

/** An owner's untagged-image removal: none found (no prune made), pruned (after `tries` tries), or failed with its cleanup-failure line, already logged. */
export type OwnerUntaggedImageRemoval =
  | {
      readonly kind: 'none-found'
    }
  | {
      readonly kind: 'pruned'
      /** The prune tries made, 1 to `PRUNE_RETRIES` + 1. */
      readonly tries: number
    }
  | {
      readonly kind: 'failed'
      /** The cleanup-failure line, already written to the runner log; the caller lists it (`RunState.cleanupFailures`). */
      readonly line: string
    }

/**
 * Removes the untagged images carrying exactly the owner label
 * `cscb-ci-owner=<ownerLabelValue>`; passes its own
 * owner's `formatOwner` text, the sweep a dead owner's label value as found.
 * - It lists the untagged images with exactly that label first. When the
 *   listing finds none, nothing more is done; when it fails, no prune is
 *   made, and the failure is `listing untagged images labelled
 *   cscb-ci-owner=<value> failed: <error>`.
 * - Only after a listing that found one does it prune untagged images
 *   filtered on that one label (no `--all`; its `--force` only skips the
 *   prompt). A prune that leaves an image a container uses has not failed.
 * - A prune Docker refuses as already running is tried again
 *   `PRUNE_RETRY_INTERVAL_MS` after the refused try, at most `PRUNE_RETRIES`
 *   times, on `clock`. Only when every try is refused is it a failure:
 *   `pruning untagged images labelled cscb-ci-owner=<value> failed: refused
 *   as already running on all <tries> tries: <error>`. Any other prune failure
 *   is `pruning untagged images labelled cscb-ci-owner=<value> failed: <error>`,
 *   with no retry.
 * Every failure is written to the runner log and returned; none is thrown.
 */
export async function removeOwnerUntaggedImages(
  docker: DockerContext,
  ownerLabelValue: string,
  clock: RunnerClock,
  log: RunnerLogSink,
): Promise<OwnerUntaggedImageRemoval> {
  const labelText = `${OWNER_LABEL}=${ownerLabelValue}`
  const listed = await listImages(docker, ownerUntaggedImageFilters(ownerLabelValue))
  if (!listed.ok) return { kind: 'failed', line: logCleanupFailure(log, `listing untagged images labelled ${labelText} failed: ${listed.error}`) }
  const found = listed.value.some((image) => image.tags.length === 0 && image.ownerLabel === ownerLabelValue)
  if (!found) return { kind: 'none-found' }
  const pruneLine = `pruning untagged images labelled ${labelText} failed`
  for (let tries = 1; ; tries++) {
    const outcome = await pruneUntaggedImages(docker, ownerLabelValue)
    if (outcome.kind === 'done') return { kind: 'pruned', tries }
    if (outcome.kind === 'failed') return { kind: 'failed', line: logCleanupFailure(log, `${pruneLine}: ${outcome.error}`) }
    if (tries > PRUNE_RETRIES) {
      return { kind: 'failed', line: logCleanupFailure(log, `${pruneLine}: refused as already running on all ${tries} tries: ${outcome.error}`) }
    }
    await clockDelay(clock, PRUNE_RETRY_INTERVAL_MS)
  }
}

/** What the sweep's listings found: every container (stopped ones included) with its labels, the reservations beside the lock, every image carrying a `cscb-ci-run` tag, and every untagged image carrying the owner label. */
export interface SweepListings {
  readonly containers: DockerAnswer<readonly ContainerState[]>
  readonly reservations: ReservationListing
  readonly runTaggedImages: DockerAnswer<readonly ImageListEntry[]>
  readonly ownerLabelledUntaggedImages: DockerAnswer<readonly ImageListEntry[]>
}

/** The filters of the sweep's tag listing: images with a tag in the `cscb-ci-run` repository. */
export function runTaggedImageFilters(): ImageListFilter[] {
  return [{ kind: 'reference', pattern: RUN_TAG_REPOSITORY }]
}

/** The filters of the sweep's untagged-image listing: untagged images carrying the owner label, whatever its value. */
export function ownerLabelledUntaggedImageFilters(): ImageListFilter[] {
  return [{ kind: 'dangling' }, { kind: 'label', key: OWNER_LABEL, value: null }]
}

/**
 * The sweep's listings, through docker forms and
 * reservation reader: every container with its labels (`--all`), the
 * reservations in `lockDir`, every image carrying a `cscb-ci-run` tag, and
 * every untagged image carrying the owner label. It removes nothing; a failed
 * listing is answered, not thrown.
 */
export async function listSweepLeftovers(docker: DockerContext, lockDir: string, probe: OwnerLivenessProbe): Promise<SweepListings> {
  const containers = await listContainers(docker)
  const reservations = readReservations(lockDir, probe)
  const runTaggedImages = await listImages(docker, runTaggedImageFilters())
  const ownerLabelledUntaggedImages = await listImages(docker, ownerLabelledUntaggedImageFilters())
  return { containers, reservations, runTaggedImages, ownerLabelledUntaggedImages }
}

/** A container the sweep removes: a `cscb-ci=1` container whose owner is dead, or whose owner label is missing or malformed (owner null). */
export interface SweptContainer {
  readonly id: string
  readonly name: string
  /** Whether it was running when listed: a running one is killed with SIGKILL before its removal. */
  readonly running: boolean
  readonly owner: Owner | null
}

/** A reservation file the sweep removes: valid or bad, its owner (read from its file name) dead. */
export interface SweptReservation {
  readonly fileName: string
  readonly owner: Owner
}

/** The cleanup-failure line of each failed sweep listing (not yet logged); null for a listing that succeeded. */
export interface SweepListingFailures {
  readonly containers: string | null
  readonly reservations: string | null
  readonly tags: string | null
  readonly untaggedImages: string | null
}

/** What the sweep removes, in its order, and the cleanup-failure lines of its failed listings (not yet logged). A failed listing selects nothing of its kind. */
export interface SweepPlan {
  readonly containers: readonly SweptContainer[]
  readonly reservations: readonly SweptReservation[]
  /** Dead owners' run-private tags, each once, in tag order. */
  readonly tags: readonly RunTag[]
  /** The owner-label values of untagged images whose owner is dead or malformed, each once, in value order. */
  readonly ownerLabelValues: readonly string[]
  readonly listingFailures: SweepListingFailures
}

/**
 * The sweep's selection: pure but for liveness, read
 * through `probe`. It selects:
 * - `cscb-ci=1` containers whose owner is dead, running or not, a missing or
 *   malformed owner label counting as dead; never a `cscb-live=1` container
 *   nor one without `cscb-ci=1`;
 * - reservations, valid or bad, whose owner is dead, as reader judged it;
 *   files that are not reservations never appear;
 * - tags of exactly the run-private shape whose owner is dead; never a tag of
 *   another shape (`cscb-ci:latest`, `cscb-ci-base:v7`, `cscb-ci-live:v1`,
 *   `cscb-ci-l5:m5`, a `cscb-ci-run:` tag that does not parse);
 * - the owner-label values of untagged images whose owner is dead or whose
 *   label is malformed; never a tagged image nor one without the label.
 * Nothing of a live owner is ever selected.
 */
export function selectSweepLeftovers(listings: SweepListings, probe: OwnerLivenessProbe): SweepPlan {
  const containers: SweptContainer[] = []
  if (listings.containers.ok) {
    for (const container of listings.containers.value) {
      if (labelValue(container.labels, CI_LIVE_CONTAINER_LABEL) === CI_LIVE_CONTAINER_LABEL_VALUE) continue
      const judged = containerLabelOwner(container.labels, probe)
      if (judged.kind !== 'dead') continue
      containers.push({ id: container.id, name: container.name, running: container.running, owner: judged.owner })
    }
  }

  const reservations: SweptReservation[] = []
  if (listings.reservations.kind === 'listed') {
    const dead = [...listings.reservations.valid, ...listings.reservations.bad].filter((entry) => !entry.ownerAlive)
    for (const entry of dead.sort((a, b) => compareText(a.fileName, b.fileName))) reservations.push({ fileName: entry.fileName, owner: entry.owner })
  }

  const tags = new Map<string, RunTag>()
  if (listings.runTaggedImages.ok) {
    for (const image of listings.runTaggedImages.value) {
      for (const tag of image.tags) {
        if (tags.has(tag)) continue
        const parsed = parseRunTag(tag)
        if (parsed !== null && !isOwnerAlive(parsed.owner, probe)) tags.set(tag, parsed)
      }
    }
  }

  const ownerLabelValues = new Set<string>()
  if (listings.ownerLabelledUntaggedImages.ok) {
    for (const image of listings.ownerLabelledUntaggedImages.value) {
      if (image.tags.length > 0 || image.ownerLabel === null || ownerLabelValues.has(image.ownerLabel)) continue
      if (imageLabelOwner({ [OWNER_LABEL]: image.ownerLabel }, probe).kind === 'dead') ownerLabelValues.add(image.ownerLabel)
    }
  }

  return {
    containers,
    reservations,
    tags: [...tags.keys()].sort(compareText).map((tag) => tags.get(tag)!),
    ownerLabelValues: [...ownerLabelValues].sort(compareText),
    listingFailures: {
      containers: listings.containers.ok ? null : `listing ${CI_LABEL}=${CI_LABEL_VALUE} containers for the sweep failed: ${listings.containers.error}`,
      reservations: listings.reservations.kind === 'listed' ? null : `listing reservations for the sweep failed: ${listings.reservations.error}`,
      tags: listings.runTaggedImages.ok ? null : `listing ${RUN_TAG_REPOSITORY} image tags for the sweep failed: ${listings.runTaggedImages.error}`,
      untaggedImages: listings.ownerLabelledUntaggedImages.ok
        ? null
        : `listing untagged images labelled ${OWNER_LABEL} for the sweep failed: ${listings.ownerLabelledUntaggedImages.error}`,
    },
  }
}

/** Code-unit order of two texts. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** A swept container's removal: removed, already gone (no failure), or failed with its cleanup-failure line, already logged. */
export type SweptContainerRemoval =
  | {
      readonly kind: 'removed'
    }
  | {
      readonly kind: 'absent'
    }
  | {
      readonly kind: 'failed'
      readonly line: string
    }

/**
 * Removes one swept container: a running one is killed with
 * SIGKILL first, since removal never forces; the removal is made even
 * when the kill failed (the container may have stopped meanwhile). A container
 * Docker no longer knows is absent. A failed removal is written to the runner
 * log as `removing container <name> (<id>) failed: <error>`, with
 * ` (its kill failed first: <error>)` added when the kill failed too.
 */
export async function removeSweptContainer(docker: DockerContext, container: SweptContainer, log: RunnerLogSink): Promise<SweptContainerRemoval> {
  let killError: string | null = null
  if (container.running) {
    const killed = await killContainer(docker, container.id, 'SIGKILL')
    if (!killed.ok) {
      if (killed.exitCode !== null && killed.error.includes(DOCKER_NO_SUCH_CONTAINER_TEXT)) return { kind: 'absent' }
      killError = killed.error
    }
  }
  const removed = await removeContainer(docker, container.id)
  if (removed.ok) return { kind: 'removed' }
  if (removed.exitCode !== null && removed.error.includes(DOCKER_NO_SUCH_CONTAINER_TEXT)) return { kind: 'absent' }
  const killNote = killError === null ? '' : ` (its kill failed first: ${killError})`
  return { kind: 'failed', line: logCleanupFailure(log, `removing container ${container.name} (${container.id}) failed: ${removed.error}${killNote}`) }
}

/** What the sweep needs: the docker context, the lock directory, the liveness probe, the injected clock (for the prune retry) and the runner log. */
export interface SweepContext {
  readonly docker: DockerContext
  readonly lockDir: string
  readonly probe: OwnerLivenessProbe
  readonly clock: RunnerClock
  readonly log: RunnerLogSink
}

/**
 * The sweep of dead runs' leftovers, which runs at step 7,
 * under the lock and before the readings. It lists and selects
 * (`listSweepLeftovers`, `selectSweepLeftovers`), then removes in this order:
 * 1. the selected containers (`removeSweptContainer`);
 * 2. the selected reservation files ( `removeReservation`);
 * 3. the selected tags (`removeRunPrivateTag`);
 * 4. for each selected owner-label value, its untagged images
 *    (`removeOwnerUntaggedImages`, with its listing and prune retry).
 * A failed listing is written to the runner log at its step's place and skips
 * that step only; a failed removal is written to the log and the sweep goes
 * on. It answers every cleanup-failure line, in order (`RunState.cleanupFailures`),
 * and never refuses the run nor throws.
 */
export async function sweepLeftovers(context: SweepContext): Promise<readonly string[]> {
  const { docker, lockDir, probe, clock } = context
  // remover logs without a guard; this sink makes every log write safe.
  const log: RunnerLogSink = (line) => {
    logCleanupFailure(context.log, line)
  }
  const failures: string[] = []
  const listingFailed = (line: string | null): void => {
    if (line === null) return
    log(line)
    failures.push(line)
  }
  const listings = await listSweepLeftovers(docker, lockDir, probe)
  const plan = selectSweepLeftovers(listings, probe)

  listingFailed(plan.listingFailures.containers)
  for (const container of plan.containers) {
    const removal = await removeSweptContainer(docker, container, log)
    if (removal.kind === 'failed') failures.push(removal.line)
  }

  listingFailed(plan.listingFailures.reservations)
  for (const reservation of plan.reservations) {
    const removal = removeReservation(lockDir, reservation.owner, log)
    if (removal.kind === 'failed') failures.push(removal.line)
  }

  listingFailed(plan.listingFailures.tags)
  for (const tag of plan.tags) {
    const removal = await removeRunPrivateTag(docker, tag, log)
    if (removal.kind === 'failed') failures.push(removal.line)
  }

  listingFailed(plan.listingFailures.untaggedImages)
  for (const value of plan.ownerLabelValues) {
    const removal = await removeOwnerUntaggedImages(docker, value, clock, log)
    if (removal.kind === 'failed') failures.push(removal.line)
  }

  return failures
}

// ---------------------------------------------------------------------------
// 10. Admission readings and fit
// ---------------------------------------------------------------------------

// --- 10/ : pod memory, the ceiling, container figures ---

/** The runner's copy of `/ci-live`'s working-set stop line, `HOST_WORKING_SET_LIMIT_BYTES` in `ci-live/lib/memory-watchdog.ts`, 40 GiB; never imported. */
export const CI_LIVE_WORKING_SET_LIMIT_BYTES = 40 * GIB_BYTES

/** The cgroup path of the cgroup-namespace root, as `RunnerDeps.readCgroupFile` takes it. */
const CGROUP_NAMESPACE_ROOT_PATH = '/'
/** A cgroup's memory limit; `max` when none is set. */
const CGROUP_MEMORY_MAX_FILE = 'memory.max'
/** A cgroup's charged memory, page cache included. */
const CGROUP_MEMORY_CURRENT_FILE = 'memory.current'
/** A cgroup's memory breakdown, one `<key> <value>` line each. */
const CGROUP_MEMORY_STAT_FILE = 'memory.stat'
/** A cgroup's memory events, one `<key> <value>` line each. */
const CGROUP_MEMORY_EVENTS_FILE = 'memory.events'
/** A cgroup's process count. */
const CGROUP_PIDS_CURRENT_FILE = 'pids.current'
/** `memory.max`'s word for no limit. */
const CGROUP_NO_LIMIT_WORD = 'max'
/** `memory.stat`'s inactive page cache, taken off `memory.current` for the working set. */
const STAT_INACTIVE_FILE_KEY = 'inactive_file'
/** `memory.stat`'s anonymous memory. */
const STAT_ANON_KEY = 'anon'
/** `memory.stat`'s active page cache. */
const STAT_ACTIVE_FILE_KEY = 'active_file'
/** `memory.stat`'s whole page cache. */
const STAT_FILE_KEY = 'file'
const STAT_SHMEM_KEY = 'shmem'
const STAT_ACTIVE_ANON_KEY = 'active_anon'
const STAT_INACTIVE_ANON_KEY = 'inactive_anon'
const STAT_UNEVICTABLE_KEY = 'unevictable'
/** `memory.events`' count of out-of-memory kills. */
const EVENTS_OOM_KILL_KEY = 'oom_kill'
/** A cgroup file's whole number: decimal digits only. */
const CGROUP_WHOLE_NUMBER_PATTERN = /^[0-9]+$/
/** How much of a garbled file's text a failure quotes. */
const GARBLED_TEXT_QUOTE_LENGTH = 40

/**
 * One reading: its value, or a failure naming
 * what could not be read and why, each on one line.
 */
export type ReadingResult<T> =
  | {
      readonly ok: true
      readonly value: T
    }
  | {
      readonly ok: false
      /** What could not be read, such as `the pod's memory.max`. */
      readonly what: string
      /** Why, on one line. */
      readonly error: string
    }

/** The pod's memory: L and W with its parts. */
export interface PodMemory {
  /** L: the selected pod cgroup's `memory.max`, in bytes. */
  readonly limitBytes: number
  /** W with anon and active page cache; the rest is `workingSetRestBytes`. */
  readonly workingSet: WorkingSetReading
}

/** Where the ceiling C comes from: the pod limit L, or `/ci-live`'s 40 GiB line while the runs it carries are active. */
export type CeilingSource =
  | {
      readonly kind: 'pod-limit'
      /** L, in bytes. */
      readonly limitBytes: number
    }
  | {
      readonly kind: 'ci-live'
      /** The active `/ci-live` runs that lowered C; never empty. */
      readonly runs: readonly CiLiveRunSeen[]
    }

/** The ceiling C in whole bytes, with its source. */
export interface MemoryCeiling {
  readonly bytes: number
  readonly source: CeilingSource
}

/** A container's figures from its own cgroup, each its own reading. */
export interface ContainerFigures {
  /** `memory.current` minus `inactive_file`, never below 0. */
  readonly memoryBytes: ReadingResult<number>
  /** `anon` from `memory.stat`. */
  readonly anonBytes: ReadingResult<number>
  /** `file` from `memory.stat`: its page cache. */
  readonly fileBytes: ReadingResult<number>
  /** `pids.current`. */
  readonly pidCount: ReadingResult<number>
  /** `oom_kill` from `memory.events`. */
  readonly oomKillCount: ReadingResult<number>
}

/** A listed container as admission sees it: its state (name, labels, cap or none) and its current memory. */
export interface ListedContainer extends ContainerState {
  /** Its memory, `memory.current` minus `inactive_file`. */
  readonly currentMemory: ReadingResult<number>
}

/** The container a figures read is for: its name, for the failure texts, and its main PID (`State.Pid`, 0 when it is not running). */
export type FiguresTarget = Pick<ContainerState, 'name' | 'pid'>

/** A failed reading, its texts on one line. */
function readingFailure<T>(what: string, error: string): ReadingResult<T> {
  return { ok: false, what: dependencyErrorText(what), error: dependencyErrorText(error) }
}

/** A whole number of bytes from one cgroup file's text, or why it is none. */
function parseCgroupWholeNumber(text: string): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: false, error: 'the file is empty' }
  const value = Number(trimmed)
  if (!CGROUP_WHOLE_NUMBER_PATTERN.test(trimmed) || !Number.isSafeInteger(value)) {
    return { ok: false, error: `not a whole number: ${JSON.stringify(trimmed.slice(0, GARBLED_TEXT_QUOTE_LENGTH))}` }
  }
  return { ok: true, value }
}

/** One cgroup file's whole text. */
function readCgroupText(deps: Pick<RunnerDeps, 'readCgroupFile'>, cgroupPath: string, fileName: string, what: string): ReadingResult<string> {
  const read = deps.readCgroupFile(cgroupPath, fileName)
  return read.ok ? { ok: true, value: read.value } : readingFailure(what, read.error)
}

/** One cgroup file holding a whole number. */
function readCgroupNumber(deps: Pick<RunnerDeps, 'readCgroupFile'>, cgroupPath: string, fileName: string, what: string): ReadingResult<number> {
  const text = readCgroupText(deps, cgroupPath, fileName, what)
  if (!text.ok) return text
  const parsed = parseCgroupWholeNumber(text.value)
  return parsed.ok ? { ok: true, value: parsed.value } : readingFailure(what, parsed.error)
}

/** One key's whole number from a flat-keyed cgroup file (`memory.stat`, `memory.events`), already read; `fileWhat` names the file. */
function keyedCgroupNumber(file: ReadingResult<string>, key: string, fileWhat: string): ReadingResult<number> {
  if (!file.ok) return file
  const what = `${key} in ${fileWhat}`
  for (const line of file.value.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.length !== 2 || fields[0] !== key) continue
    const parsed = parseCgroupWholeNumber(fields[1] ?? '')
    return parsed.ok ? { ok: true, value: parsed.value } : readingFailure(what, parsed.error)
  }
  return readingFailure(what, `${fileWhat} has no ${key} line`)
}

  /** `memory.current` minus `inactive_file`, never below 0. */
function workingSetBytes(current: ReadingResult<number>, stat: ReadingResult<string>, statWhat: string): ReadingResult<number> {
  if (!current.ok) return current
  const inactive = keyedCgroupNumber(stat, STAT_INACTIVE_FILE_KEY, statWhat)
  if (!inactive.ok) return inactive
  return { ok: true, value: Math.max(0, current.value - inactive.value) }
}

/** What a failure names for one of the pod's cgroup files. */
function podFileWhat(fileName: string): string {
  return `the pod's ${fileName}`
}

type PodCgroupDeps = Pick<RunnerDeps, 'readCgroupFile' | 'readPodCgroupPath'>

/** Owns one lazy selection; callers carry this returned binding through every memory read. */
export function createPodCgroupBinding<T extends Pick<RunnerDeps, 'readCgroupFile' | 'readSelfCgroup'>>(deps: T): T & { readonly readPodCgroupPath: () => ReadingResult<string> } {
  let selected: ReadingResult<string> | undefined
  return {
    ...deps,
    readPodCgroupPath: () => selected ??= resolvePodCgroupPath(deps),
  }
}

function podCgroupPath(deps: PodCgroupDeps): ReadingResult<string> {
  return deps.readPodCgroupPath?.() ?? { ok: true, value: CGROUP_NAMESPACE_ROOT_PATH }
}

function resolvePodCgroupPath(deps: Pick<RunnerDeps, 'readCgroupFile' | 'readSelfCgroup'>): ReadingResult<string> {
  // Constructed dependencies without a self-membership reader retain their namespace-root layout.
  if (!deps.readSelfCgroup) return { ok: true, value: CGROUP_NAMESPACE_ROOT_PATH }
  const rootLimit = deps.readCgroupFile(CGROUP_NAMESPACE_ROOT_PATH, CGROUP_MEMORY_MAX_FILE)
  let result: ReadingResult<string> = { ok: true, value: CGROUP_NAMESPACE_ROOT_PATH }
  if (!rootLimit.ok) {
    const rootFile = join(REAL_CGROUP_ROOT, CGROUP_MEMORY_MAX_FILE)
    if (rootLimit.code !== 'ENOENT') result = readingFailure(podFileWhat(CGROUP_MEMORY_MAX_FILE), `${rootFile}: ${rootLimit.error}`)
    else {
      const selfFile = join(REAL_PROC_ROOT, 'self', 'cgroup')
      const self = deps.readSelfCgroup()
      const line = self.ok ? self.value.replace(/\n$/, '') : ''
      const path = line.startsWith(CGROUP_V2_LINE_PREFIX) ? line.slice(CGROUP_V2_LINE_PREFIX.length) : ''
      result = !self.ok ? readingFailure(podFileWhat(CGROUP_MEMORY_MAX_FILE), `${rootFile} absent; ${selfFile}: ${self.error}`)
        : !isContainedCgroupPath(path) || /[\r\n\0]/.test(path)
          ? readingFailure(podFileWhat(CGROUP_MEMORY_MAX_FILE), `${rootFile} absent; ${selfFile}: expected one 0:: line with a path contained in ${REAL_CGROUP_ROOT}`)
          : { ok: true, value: path }
    }
  }
  return result
}

/**
 * L: the selected pod cgroup's `memory.max` in bytes. The namespace root
 * takes priority; only its absent limit enables the own-cgroup fallback.
 * `max`, empty or malformed limits refuse; ancestors are never walked.
 */
export function readPodLimit(deps: PodCgroupDeps): ReadingResult<number> {
  const cgroup = podCgroupPath(deps)
  if (!cgroup.ok) return cgroup
  const what = podFileWhat(CGROUP_MEMORY_MAX_FILE)
  const path = join(REAL_CGROUP_ROOT, cgroup.value, CGROUP_MEMORY_MAX_FILE)
  const text = readCgroupText(deps, cgroup.value, CGROUP_MEMORY_MAX_FILE, what)
  if (!text.ok) return readingFailure(what, `${path}: ${text.error}`)
  if (text.value.trim() === CGROUP_NO_LIMIT_WORD) return readingFailure(what, `${path}: no limit is set (${CGROUP_NO_LIMIT_WORD})`)
  const parsed = parseCgroupWholeNumber(text.value)
  return parsed.ok ? { ok: true, value: parsed.value } : readingFailure(what, `${path}: ${parsed.error}`)
}

/**
 * W with its parts, from the same selected pod directory as L: W is
 * `memory.current` minus `inactive_file`, never below 0; its parts are `anon`
 * and `active_file`. The gate also reads shmem and the anon/unevictable LRU
 * counters. Each missing or garbled file or `memory.stat` key is a
 * failed reading naming it.
 */
export function readPodWorkingSet(deps: PodCgroupDeps): ReadingResult<WorkingSetReading> {
  const cgroup = podCgroupPath(deps)
  if (!cgroup.ok) return cgroup
  const statWhat = podFileWhat(CGROUP_MEMORY_STAT_FILE)
  const current = readCgroupNumber(deps, cgroup.value, CGROUP_MEMORY_CURRENT_FILE, podFileWhat(CGROUP_MEMORY_CURRENT_FILE))
  if (!current.ok) return current
  const stat = readCgroupText(deps, cgroup.value, CGROUP_MEMORY_STAT_FILE, statWhat)
  const bytes = workingSetBytes(current, stat, statWhat)
  if (!bytes.ok) return bytes
  const anon = keyedCgroupNumber(stat, STAT_ANON_KEY, statWhat)
  if (!anon.ok) return anon
  const activeFile = keyedCgroupNumber(stat, STAT_ACTIVE_FILE_KEY, statWhat)
  if (!activeFile.ok) return activeFile
  const shmem = keyedCgroupNumber(stat, STAT_SHMEM_KEY, statWhat)
  if (!shmem.ok) return shmem
  const activeAnon = keyedCgroupNumber(stat, STAT_ACTIVE_ANON_KEY, statWhat)
  if (!activeAnon.ok) return activeAnon
  const inactiveAnon = keyedCgroupNumber(stat, STAT_INACTIVE_ANON_KEY, statWhat)
  if (!inactiveAnon.ok) return inactiveAnon
  const unevictable = keyedCgroupNumber(stat, STAT_UNEVICTABLE_KEY, statWhat)
  if (!unevictable.ok) return unevictable
  return {
    ok: true,
    value: {
      bytes: bytes.value,
      anonBytes: anon.value,
      activeFileBytes: activeFile.value,
      shmemBytes: shmem.value,
      activeAnonBytes: activeAnon.value,
      inactiveAnonBytes: inactiveAnon.value,
      unevictableBytes: unevictable.value,
    },
  }
}

/** L and W with its parts; the first failed reading, L's first, when any fails. */
export function readPodMemory(deps: PodCgroupDeps): ReadingResult<PodMemory> {
  const limit = readPodLimit(deps)
  if (!limit.ok) return limit
  const workingSet = readPodWorkingSet(deps)
  if (!workingSet.ok) return workingSet
  return { ok: true, value: { limitBytes: limit.value, workingSet: workingSet.value } }
}

/** W's rest: W minus anon and active page cache, never below 0. */
export function workingSetRestBytes(reading: WorkingSetReading): number {
  return Math.max(0, reading.bytes - reading.anonBytes - reading.activeFileBytes)
}

/** Throws unless `bytes` is a whole number of bytes, 0 or more. */
function assertWholeBytes(where: string, bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`${where}: not a whole byte count: ${bytes}`)
}

/**
 * The ceiling C in whole bytes, with its source: 85% of L
 * rounded down; while any `/ci-live` run is active, the lower of that and
 * `/ci-live`'s 40 GiB line. On a tie the source is the pod limit. Throws for
 * an L that is not a whole byte count.
 */
export function memoryCeiling(limitBytes: number, ciLiveRuns: readonly CiLiveRunSeen[]): MemoryCeiling {
  assertWholeBytes('memoryCeiling', limitBytes)
  const podCeiling = Number((BigInt(limitBytes) * BigInt(MEMORY_CEILING_PERCENT)) / BigInt(100))
  if (ciLiveRuns.length > 0 && CI_LIVE_WORKING_SET_LIMIT_BYTES < podCeiling) {
    return { bytes: CI_LIVE_WORKING_SET_LIMIT_BYTES, source: { kind: 'ci-live', runs: [...ciLiveRuns] } }
  }
  return { bytes: podCeiling, source: { kind: 'pod-limit', limitBytes } }
}

/**
 * A whole-byte count in GiB to one decimal place, rounded to the nearest
 * tenth with a tie rounding up, computed exactly: `54.4`, with
 * no unit. Throws for a value that is not a whole byte count.
 */
export function formatGib(bytes: number): string {
  assertWholeBytes('formatGib', bytes)
  const gib = BigInt(GIB_BYTES)
  const scaled = BigInt(bytes) * BigInt(10)
  const tenths = scaled / gib + (BigInt(2) * (scaled % gib) >= gib ? BigInt(1) : BigInt(0))
  return `${tenths / BigInt(10)}.${tenths % BigInt(10)}`
}

/**
 * A container's cgroup path below the namespace root, found through its main
 * process's cgroup v2 membership line, never built from its ID
 * or the cgroup driver's naming. A main PID of 0, a PID that is gone or a
 * missing membership line is a failed reading.
 */
function locateContainerCgroup(deps: Pick<RunnerDeps, 'readProcCgroup'>, container: FiguresTarget): ReadingResult<string> {
  const what = `${container.name}'s cgroup`
  if (container.pid <= 0) return readingFailure(what, `the container is not running (its main PID is ${container.pid})`)
  const read = deps.readProcCgroup(container.pid)
  if (read.kind === 'gone') return readingFailure(what, `its main process ${container.pid} is gone`)
  if (read.kind === 'unreadable') return readingFailure(what, `its main process ${container.pid}'s cgroup: ${read.error}`)
  const line = read.value.trim()
  const path = line.startsWith(CGROUP_V2_LINE_PREFIX) ? line.slice(CGROUP_V2_LINE_PREFIX.length) : ''
  if (!path.startsWith('/')) return readingFailure(what, `its main process ${container.pid} has no cgroup v2 membership line`)
  return { ok: true, value: path }
}

/** What a failure names for one of a container's cgroup files. */
function containerFileWhat(container: FiguresTarget, fileName: string): string {
  return `${container.name}'s ${fileName}`
}

/** A container's memory from its located cgroup: `memory.current` minus `inactive_file`, never below 0. */
function containerMemoryAt(deps: Pick<RunnerDeps, 'readCgroupFile'>, container: FiguresTarget, cgroupPath: string, stat: ReadingResult<string>): ReadingResult<number> {
  const current = readCgroupNumber(deps, cgroupPath, CGROUP_MEMORY_CURRENT_FILE, containerFileWhat(container, CGROUP_MEMORY_CURRENT_FILE))
  return workingSetBytes(current, stat, containerFileWhat(container, CGROUP_MEMORY_STAT_FILE))
}

/**
 * One container's figures from its own cgroup, found through
 * its main PID; each figure is its own reading and fails on its own. Never
 * throws: an exited container or a gone process fails every figure.
 */
export function readContainerFigures(deps: Pick<RunnerDeps, 'readCgroupFile' | 'readProcCgroup'>, container: FiguresTarget): ContainerFigures {
  const cgroup = locateContainerCgroup(deps, container)
  if (!cgroup.ok) {
    return { memoryBytes: cgroup, anonBytes: cgroup, fileBytes: cgroup, pidCount: cgroup, oomKillCount: cgroup }
  }
  const statWhat = containerFileWhat(container, CGROUP_MEMORY_STAT_FILE)
  const eventsWhat = containerFileWhat(container, CGROUP_MEMORY_EVENTS_FILE)
  const stat = readCgroupText(deps, cgroup.value, CGROUP_MEMORY_STAT_FILE, statWhat)
  const events = readCgroupText(deps, cgroup.value, CGROUP_MEMORY_EVENTS_FILE, eventsWhat)
  return {
    memoryBytes: containerMemoryAt(deps, container, cgroup.value, stat),
    anonBytes: keyedCgroupNumber(stat, STAT_ANON_KEY, statWhat),
    fileBytes: keyedCgroupNumber(stat, STAT_FILE_KEY, statWhat),
    pidCount: readCgroupNumber(deps, cgroup.value, CGROUP_PIDS_CURRENT_FILE, containerFileWhat(container, CGROUP_PIDS_CURRENT_FILE)),
    oomKillCount: keyedCgroupNumber(events, EVENTS_OOM_KILL_KEY, eventsWhat),
  }
}

/** One container's current memory alone: `memory.current` minus `inactive_file` from its own cgroup, never below 0. */
export function readContainerMemory(deps: Pick<RunnerDeps, 'readCgroupFile' | 'readProcCgroup'>, container: FiguresTarget): ReadingResult<number> {
  const cgroup = locateContainerCgroup(deps, container)
  if (!cgroup.ok) return cgroup
  const stat = readCgroupText(deps, cgroup.value, CGROUP_MEMORY_STAT_FILE, containerFileWhat(container, CGROUP_MEMORY_STAT_FILE))
  return containerMemoryAt(deps, container, cgroup.value, stat)
}

// --- 10/ : the admission readings ---

/** The name prefix of every `/ci` container admission reads, `cscb-ci*`. `/ci-live`'s containers are named `cscb-live-*`, so they are not among them. */
export const CI_CONTAINER_NAME_PREFIX = 'cscb-ci'

/** A failed admission reading's refusal kind: `disk` for the run directory's volume, `memory` for every other reading. */
export type AdmissionReadingKind = 'disk' | 'memory'

/** An admission reading that failed: its refusal kind, what could not be read and why, each text on one line. */
export interface AdmissionReadingFailure {
  readonly ok: false
  readonly kind: AdmissionReadingKind
  /** What could not be read, such as `the volume holding /tmp/cscb-ci-<RUN_ID>`. */
  readonly what: string
  /** Why, on one line. */
  readonly error: string
}

/** One admission reading: its value, or a failure that refuses the run. */
export type AdmissionReading<T> =
  | {
      readonly ok: true
      readonly value: T
    }
  | AdmissionReadingFailure

/**
 * The reservation reader the readings step takes from its caller: it lists, parses and classifies the reservations in the
 * lock directory it is given. binds reader; tests pass a constructed
 * listing. itself lists, reads and removes no file there.
 */
export type ReservationReader = (lockDir: string) => ReservationListing

/**
 * The admission readings, every one taken. The `/ci-live`
 * activity is added beside them when composes the step.
 */
export interface AdmissionReadings {
  /** L: the selected pod cgroup's `memory.max`, in bytes. */
  readonly podLimitBytes: number
  /** W split into anon and active page cache (the rest is `workingSetRestBytes`): the run's "before" reading, which the memory guard records and the results show. */
  readonly beforeWorkingSet: WorkingSetReading
  /** The volume holding the run directory: mount point, used and available bytes. */
  readonly volume: VolumeReading
  /** Every running `cscb-ci*` or `cscb-ci=1` container, with labels, cap (null for none) and current memory, in listing order. */
  readonly containers: readonly ListedContainer[]
  /** Every valid reservation, live and dead owners alike, each with its owner's liveness, in the reader's order. */
  readonly reservations: readonly ListedReservation[]
}

/** What the readings step reads through. */
export interface AdmissionReadingsInput {
  /** The cgroup reads (pod memory, container memory) and the volume read. */
  readonly deps: Pick<RunnerDeps, 'readCgroupFile' | 'readPodCgroupPath' | 'readProcCgroup' | 'readVolume'>
  /** The docker context the container list spawns with. */
  readonly docker: DockerContext
  /** The run directory, which step 1 made. */
  readonly runDir: string
  /** The admission lock's directory, handed to `readReservations` and named by its failures. */
  readonly lockDir: string
  /** The caller's reservation reader. */
  readonly readReservations: ReservationReader
}

/** A failed admission reading of a kind, its texts on one line. */
function admissionReadingFailure(kind: AdmissionReadingKind, what: string, error: string): AdmissionReadingFailure {
  return { ok: false, kind, what: dependencyErrorText(what), error: dependencyErrorText(error) }
}

/** A reading as an admission reading of a kind: T1's pod and container readings, and T3's `/ci-live` readings, as `memory`. */
export function admissionReading<T>(kind: AdmissionReadingKind, reading: ReadingResult<T>): AdmissionReading<T> {
  return reading.ok ? { ok: true, value: reading.value } : admissionReadingFailure(kind, reading.what, reading.error)
}

/** Whether a figure is a whole number of bytes, 0 or more. */
function isWholeByteCount(bytes: number): boolean {
  return Number.isSafeInteger(bytes) && bytes >= 0
}

/**
 * The volume holding the run directory, through the injected
 * volume read: its mount point, used bytes (size minus free) and available
 * bytes. A failing read, the mount-point lookup included, or figures that are
 * not whole byte counts, is a failed reading of kind `disk`.
 */
export function readRunVolume(deps: Pick<RunnerDeps, 'readVolume'>, runDir: string): AdmissionReading<VolumeReading> {
  const what = `the volume holding ${runDir}`
  const read = deps.readVolume(runDir)
  if (!read.ok) return admissionReadingFailure('disk', what, read.error)
  const { mountPoint, usedBytes, availableBytes } = read.value
  if (mountPoint === '') return admissionReadingFailure('disk', what, 'no mount point was found')
  if (!isWholeByteCount(usedBytes)) return admissionReadingFailure('disk', what, `used bytes are not a whole byte count: ${usedBytes}`)
  if (!isWholeByteCount(availableBytes)) return admissionReadingFailure('disk', what, `available bytes are not a whole byte count: ${availableBytes}`)
  return { ok: true, value: { mountPoint, usedBytes, availableBytes } }
}

/** Whether admission reads a container: running, and named `cscb-ci*` or labelled `cscb-ci=1`. */
export function isAdmissionContainer(state: ContainerState): boolean {
  if (!state.running) return false
  return state.name.startsWith(CI_CONTAINER_NAME_PREFIX) || state.labels[CI_LABEL] === CI_LABEL_VALUE
}

/**
 * Every running `cscb-ci*` or `cscb-ci=1` container of an
 * already-listed set ( container list, any state), in its order, each with
 * its labels, its cap (a cap of 0 or none set is null) and its current memory
 * from reader. A container whose memory cannot be read is a failed reading
 * naming the container, the first in list order. Kind `memory`. Lists nothing.
 */
export function admissionContainersFrom(
  deps: Pick<RunnerDeps, 'readCgroupFile' | 'readProcCgroup'>,
  states: readonly ContainerState[],
): AdmissionReading<readonly ListedContainer[]> {
  const containers: ListedContainer[] = []
  for (const state of states) {
    if (!isAdmissionContainer(state)) continue
    const currentMemory = readContainerMemory(deps, state)
    if (!currentMemory.ok) return admissionReading('memory', currentMemory)
    const memoryCapBytes = state.memoryCapBytes === 0 ? null : state.memoryCapBytes
    containers.push({ ...state, memoryCapBytes, currentMemory })
  }
  return { ok: true, value: containers }
}

/** shared runner helpers's container list as an admission reading: a failing list is a failed reading, `the container list`, of kind `memory`. */
async function listAdmissionContainerStates(docker: DockerContext): Promise<AdmissionReading<readonly ContainerState[]>> {
  const listed = await listContainers(docker)
  if (!listed.ok) return admissionReadingFailure('memory', 'the container list', listed.error)
  return { ok: true, value: listed.value }
}

/**
 * The admission containers, listing them itself through container list
 * (one listing): a failing list is a failed reading naming it; otherwise as
 * `admissionContainersFrom`. The readings step lists through
 * `takeAdmissionReadings` instead, which keeps the listing .
 */
export async function readAdmissionContainers(
  deps: Pick<RunnerDeps, 'readCgroupFile' | 'readProcCgroup'>,
  docker: DockerContext,
): Promise<AdmissionReading<readonly ListedContainer[]>> {
  const listed = await listAdmissionContainerStates(docker)
  if (!listed.ok) return listed
  return admissionContainersFrom(deps, listed.value)
}

/**
 * The reservations as admission takes them, from the
 * caller's reader: every valid one, live and dead owners alike, with its
 * owner's liveness. A bad file whose owner is alive is a failed reading naming
 * the file and the reason, the first in the reader's order; one whose owner is
 * dead is skipped (the sweep's case). A listing failure, or a reader that
 * throws, is a failed reading naming the lock directory. Kind `memory`. No
 * file is listed, read or removed here.
 */
export function readAdmissionReservations(readReservations: ReservationReader, lockDir: string): AdmissionReading<readonly ListedReservation[]> {
  const what = `the lock directory ${lockDir}`
  let listing: ReservationListing
  try {
    listing = readReservations(lockDir)
  } catch (err) {
    return admissionReadingFailure('memory', what, dependencyErrorText(err))
  }
  if (listing.kind === 'failed') return admissionReadingFailure('memory', what, listing.error)
  const liveBad = listing.bad.find((file) => file.ownerAlive)
  if (liveBad !== undefined) return admissionReadingFailure('memory', `the reservation ${join(lockDir, liveBad.fileName)}`, liveBad.reason)
  return { ok: true, value: [...listing.valid] }
}

/**
 * A failed reading's refusal: its kind, the summary
 * `could not read <what>: <error>` on one line and no details, so its first
 * line is `NOT RUN: disk: could not read …` for the volume and
 * `NOT RUN: memory: could not read …` for every other reading.
 */
export function failedReadingRefusal(failure: AdmissionReadingFailure): Refusal {
  return buildRefusal(failure.kind, `could not read ${dependencyErrorText(failure.what)}: ${dependencyErrorText(failure.error)}`)
}

/**
 * What the readings step answers: the readings, and the one
 * container listing they were taken from. The listing is not a reading of its
 * own; hands it to `detectCiLiveActivity`, so admission lists the
 * containers once and both judge the same snapshot.
 */
export interface TakenAdmissionReadings {
  readonly readings: AdmissionReadings
  /** shared runner helpers's container list as the readings took it: every container, in any state, in listing order. */
  readonly containerListing: readonly ContainerState[]
}

/**
 * The admission readings, taken under the lock after the sweep,
 * in the contract order: W with its parts and L, the run directory's volume, the
 * containers ( container list, listed exactly once), the reservations.
 * The first reading that fails stops the step and is its answer;
 * `failedReadingRefusal` turns it into the run's refusal. On success the
 * listing comes back beside the readings for `/ci-live` detection.
 */
export async function takeAdmissionReadings(input: AdmissionReadingsInput): Promise<AdmissionReading<TakenAdmissionReadings>> {
  const pod = admissionReading('memory', readPodMemory(input.deps))
  if (!pod.ok) return pod
  const volume = readRunVolume(input.deps, input.runDir)
  if (!volume.ok) return volume
  const listing = await listAdmissionContainerStates(input.docker)
  if (!listing.ok) return listing
  const containers = admissionContainersFrom(input.deps, listing.value)
  if (!containers.ok) return containers
  const reservations = readAdmissionReservations(input.readReservations, input.lockDir)
  if (!reservations.ok) return reservations
  return {
    ok: true,
    value: {
      readings: {
        podLimitBytes: pod.value.limitBytes,
        beforeWorkingSet: pod.value.workingSet,
        volume: volume.value,
        containers: containers.value,
        reservations: reservations.value,
      },
      containerListing: listing.value,
    },
  }
}

// --- 10/ : /ci-live detection, the runner's copies, the commitments ---

// The runner's own copies of `/ci-live`'s rules and figures, read from `ci-live/lib/*.ts` and never imported.
// The tests pin each copy against `/ci-live`'s exports.

/** `/ci-live`'s directory name in the worktree: a bare `run.ts` is its runner only when started there (`isLiveRunnerPid` in `ci-live/lib/run-lock.ts`). */
export const CI_LIVE_DIR_NAME = 'ci-live'
/** `/ci-live`'s entry file name (`ci-live/run.ts`). */
export const CI_LIVE_ENTRY_FILE_NAME = 'run.ts'
/** `/ci-live`'s default config directory below the account's home (`defaultConfigDir` in `ci-live/lib/paths.ts`); `CSCB_LIVE_CONFIG_DIR` is never consulted. */
export const CI_LIVE_CONFIG_DIR_SUBPATH = '.config/cscb-test'
/** The real-run lock's file name in that directory (`realRunLockFile`). */
export const CI_LIVE_REAL_RUN_LOCK_FILE_NAME = 'run.lock'
/** The dry-run lock's name before the user ID (`dryRunLockFile`): `cscb-ci-live-dry-run-<uid>.lock`. */
export const CI_LIVE_DRY_RUN_LOCK_PREFIX = 'cscb-ci-live-dry-run-'
/** The dry-run lock's name after the user ID. */
export const CI_LIVE_DRY_RUN_LOCK_SUFFIX = '.lock'
/** The variables Bun's `os.tmpdir()` reads for `/ci-live`'s temp directory, in order: the first set and not empty wins, else `/tmp`. */
export const CI_LIVE_TEMP_DIR_VARIABLES = ['TMPDIR', 'TMP', 'TEMP'] as const
/** The label every `/ci-live` container carries, `cscb-live=1` (`CONTAINER_LABEL_KEY` in `ci-live/lib/docker.ts`). */
export const CI_LIVE_CONTAINER_LABEL = 'cscb-live'
/** That label's value. */
export const CI_LIVE_CONTAINER_LABEL_VALUE = '1'
/** A `/ci-live` container's name prefix (`CONTAINER_PREFIX`): `cscb-live-<run id>-<owner PID>` (`containerName`). */
export const CI_LIVE_CONTAINER_PREFIX = 'cscb-live-'
/** `/ci-live`'s container cap, 8 GiB, as bytes (`CONTAINER_MEMORY`, `8g`, in `ci-live/lib/docker.ts`). */
export const CI_LIVE_CONTAINER_MEMORY_BYTES = 8 * GIB_BYTES
/** `/ci-live`'s Chrome limit, 4 GiB, as bytes (`CHROME_PSS_LIMIT_BYTES` in `ci-live/lib/memory-watchdog.ts`). */
export const CI_LIVE_CHROME_LIMIT_BYTES = 4 * GIB_BYTES
/** What one active `/ci-live` run counts: its container cap, its Chrome limit and the 1 GiB runner allowance, 13 GiB. */
export const CI_LIVE_RUN_COMMITMENT_BYTES = CI_LIVE_CONTAINER_MEMORY_BYTES + CI_LIVE_CHROME_LIMIT_BYTES + CI_LIVE_RUNNER_ALLOWANCE_BYTES
/** The most a `/ci-live` lock read takes, in bytes: a lock holds a PID of at most ten digits and a newline, so a regular file larger than this is a failed reading. The runner's own bound, not a `/ci-live` figure. */
export const CI_LIVE_LOCK_READ_MAX_BYTES = 64

/** A lock file's text as `lockPid` reads it: one to ten digits, then only optional whitespace. */
const CI_LIVE_LOCK_PID_PATTERN = /^(\d{1,10})\s*$/
/** What follows the prefix in a `/ci-live` container's name: `<run id>-<owner PID>`, or an older runner's bare `<run id>` (`LIVE_NAME_SUFFIX_RE`). */
const CI_LIVE_CONTAINER_NAME_SUFFIX_PATTERN = /^[0-9a-z]{1,32}(-[1-9][0-9]{0,9})?$/

/** `/ci-live`'s default config directory under the account's home (`defaultConfigDir`). The home comes from the caller (the run lifecycle binds reservation management's account-home lookup). */
export function ciLiveConfigDir(home: string): string {
  return join(home, CI_LIVE_CONFIG_DIR_SUBPATH)
}

/** The real-run lock, `run.lock` in `.config/cscb-test` under the account's home, whatever `CSCB_LIVE_CONFIG_DIR` holds. */
export function ciLiveRealRunLockPath(home: string): string {
  return join(ciLiveConfigDir(home), CI_LIVE_REAL_RUN_LOCK_FILE_NAME)
}

/**
 * `/ci-live`'s temp directory as Bun's `os.tmpdir()` finds it, from the
 * runner's injected environment: the first of `TMPDIR`, `TMP`
 * and `TEMP` that is set and not empty, else `/tmp`, with one trailing slash
 * dropped from any value but `/`. Not the run directory's rule (`systemTempDir`).
 */
export function ciLiveTempDir(env: Readonly<Record<string, string | undefined>>): string {
  let dir: string = DEFAULT_TEMP_DIR
  for (const variable of CI_LIVE_TEMP_DIR_VARIABLES) {
    const value = env[variable]
    if (value !== undefined && value !== '') {
      dir = value
      break
    }
  }
  return dir.length > 1 && dir.endsWith('/') ? dir.slice(0, -1) : dir
}

/** The dry-run lock's name, `cscb-ci-live-dry-run-<uid>.lock`, uid being the runner's user ID. */
export function ciLiveDryRunLockName(uid: number): string {
  return `${CI_LIVE_DRY_RUN_LOCK_PREFIX}${uid}${CI_LIVE_DRY_RUN_LOCK_SUFFIX}`
}

/** The dry-run lock: `/ci-live`'s temp directory and the lock's name joined as `dryRunLockFile` joins them, so repeated slashes collapse. */
export function ciLiveDryRunLockPath(env: Readonly<Record<string, string | undefined>>, uid: number): string {
  return join(ciLiveTempDir(env), ciLiveDryRunLockName(uid))
}

/** The PID a lock file's text names, as `lockPid` reads it: one to ten digits followed only by optional whitespace; anything else, or no text, is null. */
export function ciLiveLockPid(text: string | null): number | null {
  const match = CI_LIVE_LOCK_PID_PATTERN.exec(text ?? '')
  return match ? Number(match[1]) : null
}

/** The patterns that find a `/ci-live` runner, built from `CI_LIVE_DIR_NAME` and `CI_LIVE_ENTRY_FILE_NAME` as `isLiveRunnerPid`'s literals read. */
interface CiLiveRunnerPatterns {
  /** A runner's command line by its path: `ci-live/run.ts`, with either slash, then whitespace or the end. */
  readonly runnerCmdline: RegExp
  /** A bare `run.ts` as its own word, a runner only when its working directory is a `ci-live` directory. */
  readonly bareRunnerCmdline: RegExp
  /** A working directory that ends in `/ci-live` (either slash). */
  readonly ciLiveCwd: RegExp
}

/** Built at first use, never at import. */
let ciLiveRunnerPatternsBuilt: CiLiveRunnerPatterns | null = null

/** A text as a regular-expression source that matches it literally. */
function literalPatternSource(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The `/ci-live` runner patterns, built once at first use. */
function ciLiveRunnerPatterns(): CiLiveRunnerPatterns {
  if (ciLiveRunnerPatternsBuilt === null) {
    const dir = literalPatternSource(CI_LIVE_DIR_NAME)
    const entry = literalPatternSource(CI_LIVE_ENTRY_FILE_NAME)
    ciLiveRunnerPatternsBuilt = {
      runnerCmdline: new RegExp(`${dir}[/\\\\]${entry}(\\s|$)`),
      bareRunnerCmdline: new RegExp(`(^|[\\s/\\\\])${entry}(\\s|$)`),
      ciLiveCwd: new RegExp(`[/\\\\]${dir}$`),
    }
  }
  return ciLiveRunnerPatternsBuilt
}

/**
 * Whether a PID is a live `/ci-live` runner, as `isLiveRunnerPid` judges it
 * from a command line (NULs read as spaces) and a working directory, each
 * null when it cannot be read. A PID that is not a positive whole number, or
 * whose command line cannot be read, is none; a command line holding
 * `ci-live/run.ts` (either slash) followed by whitespace or the end is one; so
 * is a bare `run.ts` as its own word when the working directory ends in
 * `/ci-live`.
 */
export function isCiLiveRunnerPid(pid: number, readCmdline: (pid: number) => string | null, readCwd: (pid: number) => string | null): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  const cmdline = readCmdline(pid)
  if (cmdline === null) return false
  const patterns = ciLiveRunnerPatterns()
  if (patterns.runnerCmdline.test(cmdline)) return true
  return patterns.bareRunnerCmdline.test(cmdline) && patterns.ciLiveCwd.test(readCwd(pid) ?? '')
}

/** The `/proc` reads the `/ci-live` runner test takes. */
export type CiLiveProcProbe = Pick<RunnerDeps, 'readProcCmdline' | 'readProcCwd'>

/** A command line as `/proc/<pid>/cmdline` holds it, each argument NUL-terminated, with the NULs read as spaces. */
function ciLiveCommandLineText(args: readonly string[]): string {
  return args.map((arg) => `${arg} `).join('')
}

/** Whether a PID is a live `/ci-live` runner, through the injected `/proc` reads; a read that fails is no command line or no working directory. */
export function isCiLiveRunner(probe: CiLiveProcProbe, pid: number): boolean {
  return isCiLiveRunnerPid(
    pid,
    (p) => {
      const read = probe.readProcCmdline(p)
      return read.kind === 'value' ? ciLiveCommandLineText(read.value) : null
    },
    (p) => {
      const read = probe.readProcCwd(p)
      return read.kind === 'value' ? read.value : null
    },
  )
}

/** The owner PID a `/ci-live` container's name carries (`cscb-live-<run id>-<PID>`, as `containerName` forms it); null for an older runner's bare `cscb-live-<run id>` or a name of another form. */
export function ciLiveContainerPid(name: string): number | null {
  if (!name.startsWith(CI_LIVE_CONTAINER_PREFIX)) return null
  const match = CI_LIVE_CONTAINER_NAME_SUFFIX_PATTERN.exec(name.slice(CI_LIVE_CONTAINER_PREFIX.length))
  if (match === null || match[1] === undefined) return null
  return Number(match[1].slice(1))
}

/** Whether a container is a running `/ci-live` container, labelled `cscb-live=1`. */
export function isRunningCiLiveContainer(state: ContainerState): boolean {
  return state.running && labelValue(state.labels, CI_LIVE_CONTAINER_LABEL) === CI_LIVE_CONTAINER_LABEL_VALUE
}

/** A held `/ci-live` lock: its file names a PID that is a live `/ci-live` runner. */
export interface CiLiveHeldLock {
  readonly via: 'real-run-lock' | 'dry-run-lock'
  /** The lock file's path. */
  readonly path: string
  /** The runner PID it names. */
  readonly pid: number
  /** Its own containers: each running `cscb-live=1` container whose name carries its PID; usually one or none. */
  readonly ownContainers: readonly ContainerState[]
}

/** A running `cscb-live=1` container that matches no held lock: an active run of its own. */
export interface CiLiveLoneContainer {
  readonly container: ContainerState
  /** The PID its name carries; null when it carries none. */
  readonly pid: number | null
}

/** The `/ci-live` activity. */
export interface CiLiveActivity {
  /** Every active run, as `memoryCeiling` and the memory guard take them: the held real-run lock, the held dry-run lock, then each lone container in listing order. */
  readonly runs: readonly CiLiveRunSeen[]
  /** Each held lock with its own containers. */
  readonly heldLocks: readonly CiLiveHeldLock[]
  /** Each running `cscb-live=1` container that matches no held lock. */
  readonly loneContainers: readonly CiLiveLoneContainer[]
}

/** What the `/ci-live` detector reads through: the environment and user ID for the dry-run lock, and the `/proc` reads for the runner test. */
export type CiLiveDetectionDeps = Pick<RunnerDeps, 'env' | 'uid' | 'readProcCmdline' | 'readProcCwd'>

/** Closes a descriptor, a failing close ignored: the read's answer stands either way. */
function closeQuietly(fd: number): void {
  try {
    closeCiLiveLock(fd)
  } catch {
    // Nothing to undo: the descriptor was only read.
  }
}

/**
 * A `/ci-live` lock file's text, read so that it cannot hang:
 * opened read-only and non-blocking (`O_RDONLY | O_NONBLOCK`, never `O_CREAT`
 * or a write mode), `fstat`ed, and read for at most
 * `CI_LIVE_LOCK_READ_MAX_BYTES` bytes; the descriptor is always closed. A
 * path that does not exist is missing. Anything that is not a regular file (a
 * FIFO, a device, a directory), a regular file larger than the bound, or any
 * other failure is unreadable. Nothing is written, renamed, removed, created,
 * locked or touched: the file's content, mode and times stay as they were.
 */
export function readCiLiveLockFile(path: string): FileTextRead {
  let fd: number
  try {
    fd = openCiLiveLock(path, ciLiveLockFsConstants.O_RDONLY | ciLiveLockFsConstants.O_NONBLOCK)
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') return { kind: 'missing' }
    return { kind: 'unreadable', error: dependencyErrorText(err) }
  }
  try {
    const stat = fstatCiLiveLock(fd)
    if (!stat.isFile()) return { kind: 'unreadable', error: 'not a regular file' }
    if (stat.size > CI_LIVE_LOCK_READ_MAX_BYTES) return { kind: 'unreadable', error: `larger than ${CI_LIVE_LOCK_READ_MAX_BYTES} bytes: ${stat.size} bytes` }
    const buffer = Buffer.alloc(CI_LIVE_LOCK_READ_MAX_BYTES)
    let length = 0
    while (length < buffer.length) {
      const read = readCiLiveLock(fd, buffer, length, buffer.length - length, null)
      if (read === 0) break
      length += read
    }
    return { kind: 'text', text: buffer.toString('utf-8', 0, length) }
  } catch (err) {
    return { kind: 'unreadable', error: dependencyErrorText(err) }
  } finally {
    closeQuietly(fd)
  }
}

/**
 * One lock's holder, read-only: the PID its text names when
 * that is a live `/ci-live` runner, else null. A missing file is not held; a
 * file that exists but cannot be read, or is not a regular file within
 * `CI_LIVE_LOCK_READ_MAX_BYTES`, is a failed reading. The file is only read,
 * through `readCiLiveLockFile`: never created, written, renamed, removed,
 * opened for writing or locked, and the read cannot block.
 */
function readCiLiveLockHolder(probe: CiLiveProcProbe, path: string, what: string): ReadingResult<number | null> {
  const read = readCiLiveLockFile(path)
  if (read.kind === 'missing') return { ok: true, value: null }
  if (read.kind === 'unreadable') return readingFailure(what, read.error)
  const pid = ciLiveLockPid(read.text)
  return { ok: true, value: pid !== null && isCiLiveRunner(probe, pid) ? pid : null }
}

/**
 * The active `/ci-live` runs over an already-listed set of
 * containers (any state; only running `cscb-live=1` ones count). Each lock is
 * held when its file names a PID that is a live `/ci-live` runner; each held
 * lock gets its own containers (the `cscb-live=1` containers whose names carry
 * its PID), which are not runs of their own; each other running `cscb-live=1`
 * container is a run of its own. `home` is the account's home, from the
 * caller. A lock file that exists but cannot be read (or is not a regular
 * file within `CI_LIVE_LOCK_READ_MAX_BYTES`) is a failed reading. The lock
 * files are only read, non-blocking (`readCiLiveLockFile`); nothing else
 * touches them.
 */
export function detectCiLiveActivity(deps: CiLiveDetectionDeps, home: string, containers: readonly ContainerState[]): ReadingResult<CiLiveActivity> {
  const liveContainers = containers.filter(isRunningCiLiveContainer)
  const locks: readonly { readonly via: CiLiveHeldLock['via']; readonly path: string; readonly what: string }[] = [
    { via: 'real-run-lock', path: ciLiveRealRunLockPath(home), what: `the /ci-live real-run lock ${ciLiveRealRunLockPath(home)}` },
    { via: 'dry-run-lock', path: ciLiveDryRunLockPath(deps.env, deps.uid), what: `the /ci-live dry-run lock ${ciLiveDryRunLockPath(deps.env, deps.uid)}` },
  ]
  const heldLocks: CiLiveHeldLock[] = []
  for (const lock of locks) {
    const holder = readCiLiveLockHolder(deps, lock.path, lock.what)
    if (!holder.ok) return holder
    if (holder.value === null) continue
    const pid = holder.value
    heldLocks.push({ via: lock.via, path: lock.path, pid, ownContainers: liveContainers.filter((state) => ciLiveContainerPid(state.name) === pid) })
  }
  const heldPids = new Set(heldLocks.map((lock) => lock.pid))
  const loneContainers: CiLiveLoneContainer[] = []
  for (const container of liveContainers) {
    const pid = ciLiveContainerPid(container.name)
    if (pid !== null && heldPids.has(pid)) continue
    loneContainers.push({ container, pid })
  }
  const runs: CiLiveRunSeen[] = [
    ...heldLocks.map((lock): CiLiveRunSeen => ({ via: lock.via, what: lock.path, pid: lock.pid })),
    ...loneContainers.map((lone): CiLiveRunSeen => ({ via: 'container', what: lone.container.name, pid: lone.pid })),
  ]
  return { ok: true, value: { runs, heldLocks, loneContainers } }
}

/**
 * The active `/ci-live` runs, listing the containers itself
 * through container list: what calls at every sample. A failing list
 * is a failed reading, `the container list`; otherwise as `detectCiLiveActivity`.
 */
export async function readCiLiveActivity(deps: CiLiveDetectionDeps, home: string, docker: DockerContext): Promise<ReadingResult<CiLiveActivity>> {
  const listed = await listContainers(docker)
  if (!listed.ok) return readingFailure('the container list', listed.error)
  return detectCiLiveActivity(deps, home, listed.value)
}

/** Another live `/ci` run's reservation as counted: its memory minus its running shard containers' current memory, never below 0. */
export interface ReservationCommitment {
  readonly kind: 'reservation'
  /** Its file name beside the lock. */
  readonly fileName: string
  /** The reservation: RUN_ID, runner PID, shards, memory, CPUs, full or selective. */
  readonly reservation: Reservation
  /** Its owner's running shard containers, matched by the owner label, in listing order. */
  readonly shardContainers: readonly string[]
  /** The current memory of those containers that was read; a container whose memory could not be read adds 0. */
  readonly shardMemoryBytes: number
  readonly countedBytes: number
}

/** An active `/ci-live` run as counted: 13 GiB, once per held lock (its own containers included) or per lone container. */
export interface CiLiveCommitment {
  readonly kind: 'ci-live'
  /** The lock or container that showed it, and its PID. */
  readonly run: CiLiveRunSeen
  /** A held lock's own containers' names; none for a lone container. */
  readonly ownContainers: readonly string[]
  readonly countedBytes: number
}

/** A running container counted at its cap: labelled `cscb-ci=1` with no live reservation, or an unlabelled `cscb-ci*` one. */
export interface ContainerCommitment {
  readonly kind: 'labelled-container' | 'unlabelled-container'
  readonly name: string
  /** A labelled container's owner from its owner label; null when that is missing or malformed, and for an unlabelled one. */
  readonly owner: Owner | null
  /** Its cap. */
  readonly countedBytes: number
}

/** One counted commitment. */
export type MemoryCommitment = ReservationCommitment | CiLiveCommitment | ContainerCommitment

/** A running container with no memory cap that blocks every run; admission removes none, and `/ci` never removes an unlabelled one (a labelled one goes in a later run's sweep once its owner is dead). */
export interface BlockingContainer {
  readonly name: string
  /** Whether it carries `cscb-ci=1` (a labelled one with no live reservation), or is an unlabelled `cscb-ci*` one. */
  readonly labelled: boolean
  /** A labelled container's owner from its owner label; null when that is missing or malformed, and for an unlabelled one. */
  readonly owner: Owner | null
}

/** What admission counts. */
export interface MemoryCommitments {
  /** The sum of every item's counted bytes. */
  readonly totalBytes: number
  /** Each counted item in order: the live reservations, the `/ci-live` runs, then the containers counted at their caps, in listing order. */
  readonly items: readonly MemoryCommitment[]
  /** The uncapped containers that block every run, named. */
  readonly blocking: readonly BlockingContainer[]
  /** h: the CPUs of the live reservations; `/ci-live` adds none. */
  readonly reservedCpus: number
}

/** Whether a container's owner label names this reservation's owner. */
function isReservationShard(state: ContainerState, reservation: Reservation): boolean {
  const owner = parseOwner(labelValue(state.labels, OWNER_LABEL) ?? '')
  return owner !== null && owner.runId === reservation.runId && owner.pid === reservation.pid
}

/**
 * The memory commitments, the blocking containers and h, from
 * the listed containers ( shape; only running ones count), the valid
 * reservations with their owners' liveness, and the `/ci-live` activity:
 *
 * - each live reservation: its memory minus the current memory of its owner's
 *   running `cscb-ci=1` containers (matched by the owner label), never below 0;
 *   a reservation whose owner is dead counts nothing;
 * - each active `/ci-live` run: 13 GiB, once per held lock with its own
 *   containers included, and once per lone `cscb-live=1` container;
 * - each running `cscb-ci=1` container whose owner has no live reservation:
 *   its cap;
 * - each running `cscb-ci*` container without `cscb-ci=1`: its cap.
 *
 * A container counted at its cap that has none (null or 0) blocks every run
 * instead: the unlabelled ones as states, and, as the safe reading, a
 * labelled one with no live reservation too. h sums the live reservations' CPUs.
 *
 * Precondition: call it before this run's own reservation exists (before
 * steps 8–9 write it), so every live reservation it sees is another run's;
 * called later, it would count this run against itself.
 */
export function memoryCommitments(
  containers: readonly ListedContainer[],
  reservations: readonly ListedReservation[],
  activity: CiLiveActivity,
): MemoryCommitments {
  const running = containers.filter((state) => state.running)
  const live = reservations.filter((listed) => listed.ownerAlive)
  const items: MemoryCommitment[] = []
  const blocking: BlockingContainer[] = []
  for (const listed of live) {
    const shards = running.filter((state) => labelValue(state.labels, CI_LABEL) === CI_LABEL_VALUE && isReservationShard(state, listed.reservation))
    const shardMemoryBytes = shards.reduce((sum, state) => sum + (state.currentMemory.ok ? state.currentMemory.value : 0), 0)
    items.push({
      kind: 'reservation',
      fileName: listed.fileName,
      reservation: listed.reservation,
      shardContainers: shards.map((state) => state.name),
      shardMemoryBytes,
      countedBytes: Math.max(0, listed.reservation.memoryBytes - shardMemoryBytes),
    })
  }
  for (const lock of activity.heldLocks) {
    items.push({
      kind: 'ci-live',
      run: { via: lock.via, what: lock.path, pid: lock.pid },
      ownContainers: lock.ownContainers.map((state) => state.name),
      countedBytes: CI_LIVE_RUN_COMMITMENT_BYTES,
    })
  }
  for (const lone of activity.loneContainers) {
    items.push({ kind: 'ci-live', run: { via: 'container', what: lone.container.name, pid: lone.pid }, ownContainers: [], countedBytes: CI_LIVE_RUN_COMMITMENT_BYTES })
  }
  for (const state of running) {
    const labelled = labelValue(state.labels, CI_LABEL) === CI_LABEL_VALUE
    if (labelled && live.some((listed) => isReservationShard(state, listed.reservation))) continue
    if (!labelled && !state.name.startsWith(CI_CONTAINER_NAME_PREFIX)) continue
    const owner = labelled ? parseOwner(labelValue(state.labels, OWNER_LABEL) ?? '') : null
    if (state.memoryCapBytes === null || state.memoryCapBytes === 0) {
      blocking.push({ name: state.name, labelled, owner })
      continue
    }
    items.push({ kind: labelled ? 'labelled-container' : 'unlabelled-container', name: state.name, owner, countedBytes: state.memoryCapBytes })
  }
  return {
    totalBytes: items.reduce((sum, item) => sum + item.countedBytes, 0),
    items,
    blocking,
    reservedCpus: live.reduce((sum, listed) => sum + listed.reservation.cpus, 0),
  }
}

// --- 10/ : the readings step, the fits, choosing N, the shard-count line ---

/** A percentage's whole: the disk fit compares `× 100` against the disk line's percent, in integers. */
const PERCENT_WHOLE = 100
/** The shard-count line's opening word: `shards: <n> of <r>`. */
const SHARD_COUNT_LINE_PREFIX = 'shards: '
/** Separates the shard-count line's reasons. */
const SHARD_COUNT_REASON_SEPARATOR = ', '
/** The shard-count line's reason for a run that ended before admission chose its N; also its `results.json` `shardCount.reasons` entry. */
export const ENDED_BEFORE_ADMISSION_REASON = 'ended before admission'

/** The admission readings with the `/ci-live` activity added: every item, W being the run's "before" reading. */
export interface FullAdmissionReadings extends AdmissionReadings {
  /** The active `/ci-live` runs, with the held locks and the lone containers. */
  readonly ciLive: CiLiveActivity
}

/** What the readings step answers (step 8): every reading, C with its source, and what admission counts. */
export interface AdmissionFigures {
  readonly readings: FullAdmissionReadings
  /** C, 85% of L or `/ci-live`'s 40 GiB line, with its source. */
  readonly ceiling: MemoryCeiling
  /** The memory commitments, the blocking containers and h. */
  readonly commitments: MemoryCommitments
}

/**
 * What the readings step reads through: input, plus the `/ci-live`
 * detector's reads (environment, user ID, `/proc`) and the account's home for
 * the real-run lock, which the caller gives ( binds account-home lookup).
 */
export interface AdmissionStepInput extends AdmissionReadingsInput {
  readonly deps: AdmissionReadingsInput['deps'] & CiLiveDetectionDeps
  /** The account's home, holding `/ci-live`'s real-run lock. */
  readonly home: string
}

/**
 * The admission readings step (step 8), taken under the
 * lock after the sweep, in the contract order: W with its parts and L, the run
 * directory's volume, the containers (listed once), the reservations through
 * the caller's reader, then the `/ci-live` activity, judged over that same
 * container listing. The first reading that fails stops the step and is its
 * answer, `disk` for the volume and `memory` for every other
 * (`failedReadingRefusal` makes it the refusal). Otherwise it answers every
 * reading, C with its source, and the commitments, blocking containers and h.
 * Call it before this run's own reservation exists (see `memoryCommitments`).
 */
export async function takeFullAdmissionReadings(input: AdmissionStepInput): Promise<AdmissionReading<AdmissionFigures>> {
  const taken = await takeAdmissionReadings(input)
  if (!taken.ok) return taken
  const { readings, containerListing } = taken.value
  const ciLive = admissionReading('memory', detectCiLiveActivity(input.deps, input.home, containerListing))
  if (!ciLive.ok) return ciLive
  return {
    ok: true,
    value: {
      readings: { ...readings, ciLive: ciLive.value },
      ceiling: memoryCeiling(readings.podLimitBytes, ciLive.value.runs),
      commitments: memoryCommitments(readings.containers, readings.reservations, ciLive.value),
    },
  }
}

/** A limit admission judges, named as its refusal kind. */
export type AdmissionLimit = Exclude<RefusalKind, null>

/** A limit that depends on N: the memory and CPU fits. */
export type ShardFitLimit = Extract<AdmissionLimit, 'memory' | 'cpu'>

/** The limits in the order a refusal gives them: memory, disk, CPU. */
const ADMISSION_LIMIT_ORDER: readonly AdmissionLimit[] = ['memory', 'disk', 'cpu']

/** What the run asks of admission, from validation's validation (`ValidatedRun`) and shared runner helpers's arguments. */
export interface AdmissionRequest {
  readonly minimumShards?: number
  readonly extraMemoryBytes?: number
  /** The run's burst-driver scripts (`isBurstDriverScript`); each one's shard takes `DRIVER_CPUS` more. */
  readonly driverScripts?: number
  /** r: the `--shards` value, or `MAX_SHARDS` when it is not given (validation's `ValidatedRun.requestedShards`). */
  readonly requestedShards: number
  /** u: the count of the run's scheduling units (validation, `ValidatedRun.units.length`). */
  readonly units: number
  /** The effective N (validation): the smaller of r and u, at least 1. */
  readonly effectiveShards: number
  /** Neither `--shards` nor `--inject` was given (`canChooseShards`): the run takes the largest N that fits. */
  readonly canChooseShards: boolean
  /** The per-shard memory cap, shared runner helpers's `SHARD_MEMORY_CAP_BYTES`, passed in. */
  readonly capBytes: number
}

/** Whether admission may choose the run's N: neither `--shards` nor `--inject` was given. Choosing changes neither its run kind nor its gate eligibility. */
export function canChooseShards(invocation: Invocation): boolean {
  return invocation.shards === null && !isInjectedRun(invocation)
}

/**
 * f (corrected by): C − non-reclaimable memory − the memory commitments − the 1 GiB admission
 * margin, never below 0, the memory left for shards. Blocking containers count
 * nothing here; they fail the memory fit on their own.
 */
export function freeShardMemoryBytes(figures: AdmissionFigures): number {
  const free = BigInt(figures.ceiling.bytes) - BigInt(nonReclaimableMemoryBytes(figures.readings.beforeWorkingSet)) - BigInt(figures.commitments.totalBytes) - BigInt(ADMISSION_MARGIN_BYTES)
  return free > BigInt(0) ? Number(free) : 0
}

/**
 * The memory fit at N shards (corrected by): non-reclaimable memory + the commitments + N × the cap
 * + the 1 GiB admission margin ≤ C, compared in whole bytes. Any blocking
 * container fails it whatever the readings.
 */
export function memoryFits(figures: AdmissionFigures, shards: number, capBytes: number, extraMemoryBytes = 0): boolean {
  if (figures.commitments.blocking.length > 0) return false
  const need = BigInt(nonReclaimableMemoryBytes(figures.readings.beforeWorkingSet)) + BigInt(figures.commitments.totalBytes) + BigInt(shards) * BigInt(capBytes) + BigInt(extraMemoryBytes) + BigInt(ADMISSION_MARGIN_BYTES)
  return need <= BigInt(figures.ceiling.bytes)
}

/**
 * The disk fit: (used + the 1 GiB allowance) ÷ (used +
 * available) < the 85% disk line, compared in integers as (used + allowance)
 * × 100 < 85 × (used + available). A volume with no bytes fails it.
 */
export function diskFits(volume: VolumeReading): boolean {
  const used = BigInt(volume.usedBytes)
  const whole = used + BigInt(volume.availableBytes)
  return (used + BigInt(DISK_CHECK_ALLOWANCE_BYTES)) * BigInt(PERCENT_WHOLE) < BigInt(DISK_LINE_PERCENT) * whole
}

/**
 * The CPUs N shards take: 2 each, plus `DRIVER_CPUS` for each shard that can
 * hold one of the run's burst-driver scripts, at most one per script, since
 * admission comes before scheduling places them.
 */
export function runCpus(shards: number, driverScripts: number): number {
  return CPUS_PER_SHARD * shards + DRIVER_CPUS * Math.min(shards, driverScripts)
}

/** The CPU fit at N shards: h + `runCpus` ≤ the 12 CI CPUs. */
export function cpuFits(reservedCpus: number, shards: number, driverScripts = 0): boolean {
  return reservedCpus + runCpus(shards, driverScripts) <= CI_CPUS
}

/** The N-dependent limits that fail at N shards, memory then CPU. */
function shardFitFailures(figures: AdmissionFigures, shards: number, capBytes: number, extraMemoryBytes = 0, driverScripts = 0): ShardFitLimit[] {
  const failed: ShardFitLimit[] = []
  if (!memoryFits(figures, shards, capBytes, extraMemoryBytes)) failed.push('memory')
  if (!cpuFits(figures.commitments.reservedCpus, shards, driverScripts)) failed.push('cpu')
  return failed
}

/** The largest N, from `fromShards` down to 1, that passes both the memory and the CPU fit; null when none does. */
function largestFittingShards(figures: AdmissionFigures, fromShards: number, capBytes: number, minimumShards = OPTION_RANGE_MIN, extraMemoryBytes = 0, driverScripts = 0): number | null {
  for (let shards = fromShards; shards >= minimumShards; shards--) {
    if (shardFitFailures(figures, shards, capBytes, extraMemoryBytes, driverScripts).length === 0) return shards
  }
  return null
}

/**
 * Throws unless the request holds whole numbers: an effective N of at least 1,
 * at most r and at most the larger of 1 and u, and a positive cap.
 */
function assertAdmissionRequest(request: AdmissionRequest): void {
  for (const [name, value] of [['requestedShards', request.requestedShards], ['units', request.units], ['effectiveShards', request.effectiveShards], ['capBytes', request.capBytes]] as const) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`decideAdmission: ${name} is not a whole number: ${value}`)
  }
  if (request.effectiveShards < OPTION_RANGE_MIN) throw new Error(`decideAdmission: effectiveShards is below ${OPTION_RANGE_MIN}: ${request.effectiveShards}`)
  if (request.effectiveShards > request.requestedShards) throw new Error(`decideAdmission: effectiveShards ${request.effectiveShards} is above requestedShards ${request.requestedShards}`)
  const unitBound = Math.max(OPTION_RANGE_MIN, request.units)
  if (request.effectiveShards > unitBound) throw new Error(`decideAdmission: effectiveShards ${request.effectiveShards} is above max(${OPTION_RANGE_MIN}, units) ${unitBound}`)
  if (!Number.isSafeInteger(request.extraMemoryBytes ?? 0) || (request.extraMemoryBytes ?? 0) < 0) throw new Error('decideAdmission: invalid extra memory')
  if (!Number.isSafeInteger(request.driverScripts ?? 0) || (request.driverScripts ?? 0) < 0) throw new Error('decideAdmission: invalid driver scripts')
  if (!Number.isSafeInteger(request.minimumShards ?? 1) || (request.minimumShards ?? 1) < 1 || (request.minimumShards ?? 1) > request.effectiveShards) throw new Error('decideAdmission: invalid minimum shards')
  if (request.capBytes === 0) throw new Error('decideAdmission: capBytes is 0')
}

/** The figures every decision carries, admitted or refused. */
export interface AdmissionDecisionFigures {
  readonly request: AdmissionRequest
  /** The readings, C with its source, and the commitments. */
  readonly admission: AdmissionFigures
  /** f: C − non-reclaimable memory − commitments − margin, never below 0. */
  readonly freeBytes: number
  /** h: the CPUs of the other live `/ci` reservations. */
  readonly reservedCpus: number
  /** The largest `--shards` value, at most the effective N, that passes both the memory and the CPU fit now; null when none does. */
  readonly largestFittingShards: number | null
  /** Whether the disk fit passed. */
  readonly diskFits: boolean
}

/** One reason the shard-count line may give: the scheduling units, memory, CPU. */
export type ShardCountReason = 'units' | ShardFitLimit

/** What the shard-count line is built from: n, r, u, the reasons that applied, f, C and h. */
export interface ShardCountLineInput {
  /** n: the shards admission chose. */
  readonly shards: number
  /** r: the requested N. */
  readonly requestedShards: number
  /** u: the scheduling units. */
  readonly units: number
  /** The reasons that applied, in any order; the line gives them as units, memory, CPU. */
  readonly reasons: readonly ShardCountReason[]
  /** f, in bytes. */
  readonly freeBytes: number
  /** C, in bytes. */
  readonly ceilingBytes: number
  /** h. */
  readonly reservedCpus: number
}

/** An admitted run: its N and the shard-count line's data. */
export interface AdmittedDecision {
  readonly kind: 'admitted'
  /** N: the shards admission chose. */
  readonly shards: number
  /** The N-dependent limits that fail at N + 1, when N + 1 is at most the effective N; none otherwise. */
  readonly limitsAtNext: readonly ShardFitLimit[]
  /** The shard-count line's data: the units reason when the effective N is below r, then `limitsAtNext`. */
  readonly line: ShardCountLineInput
  readonly figures: AdmissionDecisionFigures
}

/** A refused run: the limits that failed, at the N it was judged at. */
export interface RefusedDecision {
  readonly kind: 'refused'
  /** The N the memory and CPU fits were judged at: 1 for a run that can choose its N, else the effective N. */
  readonly judgedShards: number
  /** Each limit that failed, in the order memory, disk, CPU: disk when its fit failed, memory and CPU when they fail at the judged N. Never empty. */
  readonly failedLimits: readonly AdmissionLimit[]
  readonly figures: AdmissionDecisionFigures
  /** The refusal record (T5): `failedLimits`' first gives the kind and summary, each other follows in the details. the run lifecycle records it last. */
  readonly refusal: Refusal
}

/** Admission's decision (step 9). */
export type AdmissionDecision = AdmittedDecision | RefusedDecision

/**
 * The disk check, then the memory and CPU fits, choosing N (
 * step 9). A run that can choose takes the largest N, from the
 * effective N down to 1, that passes both fits; any other takes exactly the
 * effective N. The run is refused when the disk fit fails or when no N it may
 * take passes both fits; the refusal names each failed limit (memory and CPU
 * judged at 1 for a run that can choose, else at the effective N). Every
 * decision carries f, h, the largest `--shards` value that fits now, and the
 * readings. A refused decision also carries its refusal record ( * `admissionRefusal`); `listResultsDirs` is called only when the disk fit
 * failed, for the disk message's listing ( passes
 * `() => listResultsDirectories(deps.env)`). Pure apart from that call;
 * throws only for a malformed request.
 */
export function decideAdmission(admission: AdmissionFigures, request: AdmissionRequest, listResultsDirs: ResultsDirectoryLister): AdmissionDecision {
  assertAdmissionRequest(request)
  const largest = largestFittingShards(admission, request.effectiveShards, request.capBytes, request.minimumShards, request.extraMemoryBytes, request.driverScripts)
  const figures: AdmissionDecisionFigures = {
    request,
    admission,
    freeBytes: freeShardMemoryBytes(admission),
    reservedCpus: admission.commitments.reservedCpus,
    largestFittingShards: largest,
    diskFits: diskFits(admission.readings.volume),
  }
  // The search starts at the effective N, so a run that cannot choose fits exactly when the largest is the effective N.
  const chosen = request.canChooseShards || largest === request.effectiveShards ? largest : null
  if (!figures.diskFits || chosen === null) {
    const judgedShards = request.canChooseShards ? (request.minimumShards ?? OPTION_RANGE_MIN) : request.effectiveShards
    const failed = new Set<AdmissionLimit>(shardFitFailures(admission, judgedShards, request.capBytes, request.extraMemoryBytes, request.driverScripts))
    if (!figures.diskFits) failed.add('disk')
    const failedLimits = ADMISSION_LIMIT_ORDER.filter((limit) => failed.has(limit))
    return { kind: 'refused', judgedShards, failedLimits, figures, refusal: admissionRefusal(failedLimits, judgedShards, figures, listResultsDirs) }
  }
  const limitsAtNext = chosen < request.effectiveShards ? shardFitFailures(admission, chosen + 1, request.capBytes, request.extraMemoryBytes, request.driverScripts) : []
  const unitReason: ShardCountReason[] = request.effectiveShards < request.requestedShards ? ['units'] : []
  return {
    kind: 'admitted',
    shards: chosen,
    limitsAtNext,
    line: {
      shards: chosen,
      requestedShards: request.requestedShards,
      units: request.units,
      reasons: [...unitReason, ...limitsAtNext],
      freeBytes: figures.freeBytes,
      ceilingBytes: admission.ceiling.bytes,
      reservedCpus: figures.reservedCpus,
    },
    figures,
  }
}

/**
 * The shard-count line's reason texts, in their fixed order:
 * `<u> scheduling unit(s)`, `memory: <f> GiB free under the <C> GiB ceiling`,
 * `cpu: <h> of 12 CI CPUs in use`, each given when it applied; none when n is
 * not below r. GiB figures to one decimal place (`formatGib`). What
 * `results.json`'s `shardCount.reasons` holds.
 */
export function shardCountReasonTexts(input: ShardCountLineInput): string[] {
  if (input.shards >= input.requestedShards) return []
  const applied = new Set(input.reasons)
  const texts: string[] = []
  if (applied.has('units')) texts.push(`${input.units} scheduling unit(s)`)
  if (applied.has('memory')) texts.push(`memory: ${formatGib(input.freeBytes)} GiB free under the ${formatGib(input.ceilingBytes)} GiB ceiling`)
  if (applied.has('cpu')) texts.push(`cpu: ${input.reservedCpus} of ${CI_CPUS} CI CPUs in use`)
  return texts
}

/**
 * The shard-count line: `shards: <n> of <r>`, followed by
 * ` (<reasons>)` when n is below r, the reasons separated by a comma and a
 * space in the order units, memory, CPU. and place it.
 */
export function formatShardCountLine(input: ShardCountLineInput): string {
  const head = `${SHARD_COUNT_LINE_PREFIX}${input.shards} of ${input.requestedShards}`
  const reasons = shardCountReasonTexts(input)
  return reasons.length === 0 ? head : `${head} (${reasons.join(SHARD_COUNT_REASON_SEPARATOR)})`
}

/** The shard-count line of a run that ended before admission chose its N, whatever its arguments: `shards: 0 of <r> (ended before admission)`. */
export function endedBeforeAdmissionShardCountLine(requestedShards: number): string {
  return `${SHARD_COUNT_LINE_PREFIX}0 of ${requestedShards} (${ENDED_BEFORE_ADMISSION_REASON})`
}

// --- 10/ : refusal messages ---

/** The memory refusal's advice, its last detail line (corrected by). */
export const MEMORY_REFUSAL_ADVICE = 'what to do: finish or kill idle agent-director workers and confirm their tmux sessions are gone; stop the other CI runs or builds listed; then re-run /ci. A re-run is worthwhile once the printed pod non-reclaimable memory used by gate leaves room under the ceiling for the listed commitments, shard caps and admission margin. Reclaimable page cache is excluded from this gate.'
/** The disk refusal's advice. */
export const DISK_REFUSAL_ADVICE = 'what to do: remove results directories and other large files that are not needed on that volume, then re-run.'
/** The disk refusal's last detail line: Docker's storage, which the disk check does not count. */
export const DOCKER_STORAGE_NOTE = "Docker's images live on /var/lib/docker, which this check does not count."
/** The CPU refusal's advice, its last detail line. */
export const CPU_REFUSAL_ADVICE = 'what to do: wait for or cancel a listed run (signal its runner PID), or re-run with a --shards value that fits.'
/** The pod-limit ceiling's source, after `85% of the <L> GiB pod limit, `. */
export const POD_LIMIT_CEILING_SOURCE_TEXT = "the sysadmin monitor's warn line"
/** The `/ci-live` ceiling's source, after `40.0 GiB, `. */
export const CI_LIVE_CEILING_SOURCE_TEXT = "/ci-live's working-set stop line"
/** The memory and CPU refusals' detail line when some `--shards` value fits now; the value follows. */
export const LARGEST_FITTING_SHARDS_PREFIX = 'largest --shards value that fits now: '
/** The memory and CPU refusals' detail line when no `--shards` value fits now. */
export const NO_FITTING_SHARDS_TEXT = 'no --shards value fits now, not even 1'
/** A legacy results directory's name, `cscb-ci-<digits>-<six letters or digits>`, as the skill of 946be79 made it with `mktemp -d -t cscb-ci-${RUN_ID}-XXXXXX`. */
export const LEGACY_RESULTS_DIR_PATTERN = /^cscb-ci-[0-9]+-[A-Za-z0-9]{6}$/

/** `cscb-ci*`, the container names admission reads, as the messages write them. */
const CI_CONTAINER_NAME_GLOB = `${CI_CONTAINER_NAME_PREFIX}*`
/** `cscb-ci=1`, as the messages write it. */
const CI_LABEL_TEXT = `${CI_LABEL}=${CI_LABEL_VALUE}`

/** A blocking container's detail line opens with this, then `: container <name>, `. */
export const BLOCKING_EVERY_RUN_TEXT = 'blocking every run'
/** What an unlabelled blocking container is, in its detail line: `an uncapped cscb-ci* container`. */
export const UNCAPPED_CI_CONTAINER_TEXT = `an uncapped ${CI_CONTAINER_NAME_GLOB} container`
/** A labelled container with no live reservation, after `labelled cscb-ci=1 ` in the blocking and counted-container lines. */
export const NO_LIVE_RESERVATION_TEXT = 'with no live reservation'
/** What a labelled blocking container is, in its detail line, before ` (owner <RUN_ID>-<PID>)`: `an uncapped container labelled cscb-ci=1 with no live reservation`, with no `cscb-ci*` glob. */
export const UNCAPPED_LABELLED_CONTAINER_TEXT = `an uncapped container labelled ${CI_LABEL_TEXT} ${NO_LIVE_RESERVATION_TEXT}`
/** A labelled container's owner text, inside the parentheses, when its owner label is missing or malformed. */
export const NO_VALID_OWNER_LABEL_TEXT = 'no valid owner label'
/** An unlabelled blocking container's detail line ends with this, after `; `: `/ci` never removes it. */
export const CI_NEVER_REMOVES_TEXT = '/ci never removes it'
/** A labelled blocking container's detail line ends with this, after `; `: the sweep removes a labelled container once its owner is dead. */
export const CI_SWEEP_REMOVES_TEXT = "a later /ci run's sweep removes it once its owner is dead"
/** The memory refusal's commitments line when nothing is counted, after `counted commitments: 0.0 GiB, `. */
export const NOTHING_ELSE_COUNTED_TEXT = 'nothing else is counted'
/** The CPU refusal's detail line when no other live `/ci` run holds CPUs. */
export const NO_OTHER_CI_RUN_HOLDS_CPUS_TEXT = 'no other /ci run holds CPUs'
/** The disk refusal's detail line when the temp directory holds no results directory; the temp directory follows after a space. */
export const NO_RESULTS_DIRECTORIES_TEXT = 'no /ci results directories in'
/** The disk refusal's detail line when the temp directory could not be listed: `the /ci results directories in <dir> could not be listed: <error>`. */
export const RESULTS_LISTING_FAILED_TEXT = 'could not be listed'
/** A results directory sized only in part: `at least <x> GiB (part of it could not be read: <path>: <code>)`. */
export const PART_UNREADABLE_TEXT = 'part of it could not be read'
/** The temp directory of a listing whose lister threw, so the directory it read is not known. */
export const UNKNOWN_TEMP_DIR_TEXT = '(unknown)'

/** A results directory's name shape: `new` is `cscb-ci-<RUN_ID>`, `legacy` the 946be79 skill's. */
export type ResultsDirectoryStyle = 'new' | 'legacy'

/** One `/ci` results directory in the system temp directory, a real directory and not a link. */
export interface ResultsDirectory {
  readonly name: string
  /** The temp directory and its name joined with one `/`, never normalized. */
  readonly path: string
  readonly style: ResultsDirectoryStyle
  /** The apparent sizes (`st.size`) of the regular files under it, at any depth, no link followed; directories and links add nothing. */
  readonly sizeBytes: number
  /** Why part of it could not be sized, or why the entry itself could not be `lstat`ed (the first such failure, on one line: `<path>: <errno code>`); null when all of it was sized. `sizeBytes` is then a lower bound. */
  readonly unreadable: string | null
}

/** The results directories of the system temp directory, largest first, or why they could not be listed. */
export type ResultsDirectoryListing =
  | {
      readonly ok: true
      readonly tempDir: string
      readonly directories: readonly ResultsDirectory[]
    }
  | {
      readonly ok: false
      readonly tempDir: string
      /** On one line. */
      readonly error: string
    }

/** What the decision calls, only when the disk fit failed, for the disk message's listing. */
export type ResultsDirectoryLister = () => ResultsDirectoryListing

/** One failed limit's part of an admission refusal: its kind, its summary (after `<kind>: `) and its detail lines. */
export interface AdmissionRefusalPart {
  readonly kind: AdmissionLimit
  readonly summary: string
  readonly details: readonly string[]
}

/** A name's results-directory shape: `new` for `cscb-ci-<RUN_ID>`, `legacy` for `cscb-ci-<digits>-<six letters or digits>`, null for any other name. */
export function resultsDirectoryStyle(name: string): ResultsDirectoryStyle | null {
  if (!name.startsWith(RUN_DIR_PREFIX)) return null
  if (isRunId(name.slice(RUN_DIR_PREFIX.length))) return 'new'
  return LEGACY_RESULTS_DIR_PATTERN.test(name) ? 'legacy' : null
}

/** Why an entry could not be read, on one line: its path as shown, then the errno code, or the error's text when it has none, so the path is not repeated raw. */
function unreadableEntryText(path: string, err: unknown): string {
  return `${shownArgument(path)}: ${errnoCode(err) ?? dependencyErrorText(err)}`
}

/**
 * A directory tree's size: the apparent sizes (`st.size`, never blocks) of the
 * regular files under it, at any depth, by `lstat`, so no link is followed
 * and directories and links add nothing. An entry that vanishes meanwhile adds
 * nothing; any other failure is kept (the first) and sizing goes on. Paths
 * are bytes, so no file name is lost to its encoding, and each is joined with
 * one `/`, never normalized, as `root` was.
 */
function sizeDirectoryTree(root: string): { readonly bytes: number; readonly unreadable: string | null } {
  const separator = Buffer.from('/')
  const pending: Buffer[] = [Buffer.from(root)]
  let bytes = 0
  let unreadable: string | null = null
  const note = (path: Buffer, err: unknown): void => {
    if (unreadable === null && errnoCode(err) !== 'ENOENT') unreadable = unreadableEntryText(path.toString(), err)
  }
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    let names: Buffer[]
    try {
      names = listResultsDir(dir, { encoding: 'buffer' })
    } catch (err) {
      note(dir, err)
      continue
    }
    for (const name of names) {
      const path = Buffer.concat([dir, separator, name])
      try {
        const stat = lstatResultsEntry(path)
        if (stat.isFile()) bytes += stat.size
        else if (stat.isDirectory()) pending.push(path)
      } catch (err) {
        note(path, err)
      }
    }
  }
  return { bytes, unreadable }
}

/** Largest first; a tie by name, in code-unit order, so the order is stable. */
function compareResultsDirectories(a: ResultsDirectory, b: ResultsDirectory): number {
  if (a.sizeBytes !== b.sizeBytes) return b.sizeBytes - a.sizeBytes
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

/**
 * The `/ci` results directories kept in the system temp directory
 * (`systemTempDir(env)`), largest first: every entry
 * named `cscb-ci-<RUN_ID>` or `cscb-ci-<digits>-<six letters or digits>` that
 * `lstat` finds to be a directory, so a link or a file of such a name is left
 * out, each with its size (`sizeDirectoryTree`). Each entry's path is the temp
 * directory and its name joined with one `/`, preserving the spelling
 * for this read-only space listing. An entry
 * that vanishes before its `lstat` is left out; one whose `lstat` fails
 * otherwise is kept, 0 bytes with `unreadable` set, so the listing never says
 * there are none when there may be. A temp directory that cannot be read is a
 * failed listing, never a throw. Only reads.
 */
export function listResultsDirectories(env: Readonly<Record<string, string | undefined>>): ResultsDirectoryListing {
  const tempDir = systemTempDir(env)
  let names: string[]
  try {
    names = listResultsDir(tempDir)
  } catch (err) {
    return { ok: false, tempDir, error: dependencyErrorText(err) }
  }
  const parent = tempDir === '/' ? '' : tempDir
  const directories: ResultsDirectory[] = []
  for (const name of names) {
    const style = resultsDirectoryStyle(name)
    if (style === null) continue
    const path = `${parent}/${name}`
    try {
      if (!lstatResultsEntry(path).isDirectory()) continue
    } catch (err) {
      if (errnoCode(err) !== 'ENOENT') directories.push({ name, path, style, sizeBytes: 0, unreadable: unreadableEntryText(path, err) })
      continue
    }
    const size = sizeDirectoryTree(path)
    directories.push({ name, path, style, sizeBytes: size.bytes, unreadable: size.unreadable })
  }
  return { ok: true, tempDir, directories: directories.sort(compareResultsDirectories) }
}

/**
 * A share as a percentage to one decimal place, rounded to the nearest tenth
 * with a tie rounding up, computed exactly: `84.9`, with no
 * `%`. A whole of 0 bytes reads `100.0`: a volume with no room is full.
 */
export function formatPercent(partBytes: number, wholeBytes: number): string {
  assertWholeBytes('formatPercent', partBytes)
  assertWholeBytes('formatPercent', wholeBytes)
  if (wholeBytes === 0) return `${PERCENT_WHOLE}.0`
  const whole = BigInt(wholeBytes)
  const scaled = BigInt(partBytes) * BigInt(PERCENT_WHOLE * 10)
  const tenths = scaled / whole + (BigInt(2) * (scaled % whole) >= whole ? BigInt(1) : BigInt(0))
  return `${tenths / BigInt(10)}.${tenths % BigInt(10)}`
}

/** The memory and CPU refusals' largest-value line: `largest --shards value that fits now: 5`, or that none does. */
export function largestFittingShardsText(largest: number | null): string {
  return largest === null ? NO_FITTING_SHARDS_TEXT : `${LARGEST_FITTING_SHARDS_PREFIX}${largest}`
}

/** An active `/ci-live` run named by what showed it and its PID: `the real-run lock <path>, PID 4242`. */
export function ciLiveRunText(run: CiLiveRunSeen): string {
  const what = shownArgument(run.what)
  const shown = run.via === 'real-run-lock' ? `the real-run lock ${what}` : run.via === 'dry-run-lock' ? `the dry-run lock ${what}` : `the container ${what}`
  return run.pid === null ? `${shown}, with no PID in its name` : `${shown}, PID ${run.pid}`
}

/**
 * The ceiling and its source: `ceiling: 54.4 GiB, 85% of the
 * 64.0 GiB pod limit, the sysadmin monitor's warn line`, or `ceiling: 40.0
 * GiB, /ci-live's working-set stop line, while a /ci-live run is active: `
 * and each active run (`ciLiveRunText`), separated by `; `.
 */
export function ceilingSourceText(ceiling: MemoryCeiling): string {
  const head = `ceiling: ${formatGib(ceiling.bytes)} GiB, `
  if (ceiling.source.kind === 'pod-limit') {
    return `${head}${MEMORY_CEILING_PERCENT}% of the ${formatGib(ceiling.source.limitBytes)} GiB pod limit, ${POD_LIMIT_CEILING_SOURCE_TEXT}`
  }
  const runs = ceiling.source.runs
  const which = runs.length === 1 ? 'a /ci-live run is' : '/ci-live runs are'
  return `${head}${CI_LIVE_CEILING_SOURCE_TEXT}, while ${which} active: ${runs.map(ciLiveRunText).join('; ')}`
}

/** A labelled container's owner, as its counted and blocking lines write it inside parentheses: `owner <RUN_ID>-<PID>`, or `no valid owner label`. */
function labelledOwnerText(owner: Owner | null): string {
  return owner === null ? NO_VALID_OWNER_LABEL_TEXT : `owner ${formatOwner(owner)}`
}

/** One counted commitment's detail line, with its counted GiB. */
function commitmentText(item: MemoryCommitment): string {
  const counted = `${formatGib(item.countedBytes)} GiB`
  switch (item.kind) {
    case 'reservation': {
      const { runId, pid, shards, memoryBytes } = item.reservation
      return `counted: /ci run ${runId} (runner PID ${pid}, ${shards} shard(s)): ${counted}, its ${formatGib(memoryBytes)} GiB reservation less ${formatGib(item.shardMemoryBytes)} GiB in its running shard containers`
    }
    case 'ci-live': {
      const own = item.ownContainers.length === 0 ? '' : `, its own container(s) ${item.ownContainers.map(shownArgument).join(', ')} included`
      return `counted: /ci-live run shown by ${ciLiveRunText(item.run)}: ${counted}${own}`
    }
    case 'labelled-container':
      return `counted: container ${shownArgument(item.name)}, labelled ${CI_LABEL_TEXT} ${NO_LIVE_RESERVATION_TEXT} (${labelledOwnerText(item.owner)}): ${counted}, its cap`
    case 'unlabelled-container':
      return `counted: container ${shownArgument(item.name)}, an unlabelled ${CI_CONTAINER_NAME_GLOB} container: ${counted}, its cap`
  }
}

/**
 * A blocking container's detail line, blocking every
 * run: an unlabelled one as an uncapped `cscb-ci*` container `/ci` never
 * removes; a labelled one as an uncapped `cscb-ci=1` container with no live
 * reservation, its owner from its owner label, that a later run's sweep
 * removes once that owner is dead.
 */
function blockingText(container: BlockingContainer): string {
  const head = `${BLOCKING_EVERY_RUN_TEXT}: container ${shownArgument(container.name)}`
  if (!container.labelled) return `${head}, ${UNCAPPED_CI_CONTAINER_TEXT}; ${CI_NEVER_REMOVES_TEXT}`
  return `${head}, ${UNCAPPED_LABELLED_CONTAINER_TEXT} (${labelledOwnerText(container.owner)}); ${CI_SWEEP_REMOVES_TEXT}`
}

/**
 * The memory refusal: `<n> shard(s) need <x> GiB; <f> GiB fits
 * under the <C> GiB ceiling`, n being the judged N and x n × the cap; then the
 * ceiling and its source, the non-reclaimable memory used by the gate, and
 * diagnostic W split into anon, active page cache and the rest,
 * the counted commitments with each item's counted GiB, each blocking
 * container, the admission margin and the cap, the largest `--shards` value
 * that fits now (or that none does), and the advice.
 */
export function memoryRefusalPart(judgedShards: number, figures: AdmissionDecisionFigures): AdmissionRefusalPart {
  const { admission, request } = figures
  const w = admission.readings.beforeWorkingSet
  const { commitments } = admission
  const counted =
    commitments.items.length === 0
      ? [`counted commitments: ${formatGib(0)} GiB, ${NOTHING_ELSE_COUNTED_TEXT}`]
      : [`counted commitments: ${formatGib(commitments.totalBytes)} GiB`, ...commitments.items.map(commitmentText)]
  return {
    kind: 'memory',
    summary: `${judgedShards} shard(s) need ${formatGib(judgedShards * request.capBytes + (request.extraMemoryBytes ?? 0))} GiB; ${formatGib(figures.freeBytes)} GiB fits under the ${formatGib(admission.ceiling.bytes)} GiB ceiling`,
    details: [
      ceilingSourceText(admission.ceiling),
      `pod non-reclaimable memory used by gate: ${formatGib(nonReclaimableMemoryBytes(w))} GiB (anon ${formatGib(w.anonBytes)} GiB, shmem ${formatGib(w.shmemBytes ?? 0)} GiB; anon LRU plus unevictable accounted without double-counting); reclaimable page cache is excluded`,
      `pod working set W: ${formatGib(w.bytes)} GiB (anon ${formatGib(w.anonBytes)} GiB, active page cache ${formatGib(w.activeFileBytes)} GiB, the rest ${formatGib(workingSetRestBytes(w))} GiB)`,
      ...counted,
      ...commitments.blocking.map(blockingText),
      `admission margin: ${formatGib(ADMISSION_MARGIN_BYTES)} GiB; per-shard cap: ${formatGib(request.capBytes)} GiB`,
      largestFittingShardsText(figures.largestFittingShards),
      MEMORY_REFUSAL_ADVICE,
    ],
  }
}

/** A results directory's detail line: its path and size, or a lower bound when part of it could not be read. */
function resultsDirectoryText(dir: ResultsDirectory): string {
  const size = `${formatGib(dir.sizeBytes)} GiB`
  const shown = dir.unreadable === null ? size : `at least ${size} (${PART_UNREADABLE_TEXT}: ${dir.unreadable})`
  return `results directory ${shownArgument(dir.path)}: ${shown}`
}

/** The listing's detail lines: each results directory, largest first; that there are none; or that the listing could not be read. */
function resultsListingTexts(listing: ResultsDirectoryListing): string[] {
  const tempDir = shownArgument(listing.tempDir)
  if (!listing.ok) return [`the /ci results directories in ${tempDir} ${RESULTS_LISTING_FAILED_TEXT}: ${dependencyErrorText(listing.error)}`]
  if (listing.directories.length === 0) return [`${NO_RESULTS_DIRECTORIES_TEXT} ${tempDir}`]
  return listing.directories.map(resultsDirectoryText)
}

/**
 * The disk refusal: `<volume> is <p>% used; this run's 1 GiB
 * would take it to <q>%, at or over /ci's 85% disk line`, p being used ÷
 * (used + available) and q (used + 1 GiB) ÷ (used + available); then the
 * volume's used and total GiB, the results directories, largest first, the
 * advice and the note on Docker's storage.
 */
export function diskRefusalPart(volume: VolumeReading, listing: ResultsDirectoryListing): AdmissionRefusalPart {
  const totalBytes = volume.usedBytes + volume.availableBytes
  const p = formatPercent(volume.usedBytes, totalBytes)
  const q = formatPercent(volume.usedBytes + DISK_CHECK_ALLOWANCE_BYTES, totalBytes)
  const mount = shownArgument(volume.mountPoint)
  return {
    kind: 'disk',
    summary: `${mount} is ${p}% used; this run's ${DISK_CHECK_ALLOWANCE_BYTES / GIB_BYTES} GiB would take it to ${q}%, at or over /ci's ${DISK_LINE_PERCENT}% disk line`,
    details: [
      `volume ${mount}: ${formatGib(volume.usedBytes)} GiB used of ${formatGib(totalBytes)} GiB`,
      ...resultsListingTexts(listing),
      DISK_REFUSAL_ADVICE,
      DOCKER_STORAGE_NOTE,
    ],
  }
}

/**
 * The CPU refusal: `<n> shard(s) need <c> CPUs; active /ci
 * runs hold <h> of the 12 CI CPUs`, c being `runCpus` at n; then each active run
 * (RUN_ID, runner PID, shards, CPUs, full or selective), the largest
 * `--shards` value that fits now (or that none does), and the advice.
 */
export function cpuRefusalPart(judgedShards: number, figures: AdmissionDecisionFigures): AdmissionRefusalPart {
  const runs = figures.admission.commitments.items.flatMap((item) => (item.kind === 'reservation' ? [item.reservation] : []))
  const runTexts =
    runs.length === 0
      ? [NO_OTHER_CI_RUN_HOLDS_CPUS_TEXT]
      : runs.map((run) => `active /ci run ${run.runId}: runner PID ${run.pid}, ${run.shards} shard(s), ${run.cpus} CPUs, ${run.kind}`)
  return {
    kind: 'cpu',
    summary: `${judgedShards} shard(s) need ${runCpus(judgedShards, figures.request.driverScripts ?? 0)} CPUs; active /ci runs hold ${figures.reservedCpus} of the ${CI_CPUS} CI CPUs`,
    details: [...runTexts, largestFittingShardsText(figures.largestFittingShards), CPU_REFUSAL_ADVICE],
  }
}

/** The results-directory listing for the disk message; a lister that throws is a failed listing, so the refusal is still built. */
function listResultsDirectoriesSafely(listResultsDirs: ResultsDirectoryLister): ResultsDirectoryListing {
  try {
    return listResultsDirs()
  } catch (err) {
    return { ok: false, tempDir: UNKNOWN_TEMP_DIR_TEXT, error: dependencyErrorText(err) }
  }
}

/**
 * The admission refusal record from the failed limits,
 * in the order memory, disk, CPU: the first gives the kind and summary and its
 * details; each other follows in the details as `<kind>: <summary>`, then its
 * own details. memory and CPU are judged at `judgedShards`. `listResultsDirs`
 * is called only when disk failed. Throws for an empty list of failed limits.
 */
export function admissionRefusal(
  failedLimits: readonly AdmissionLimit[],
  judgedShards: number,
  figures: AdmissionDecisionFigures,
  listResultsDirs: ResultsDirectoryLister,
): Refusal {
  const parts = ADMISSION_LIMIT_ORDER.filter((limit) => failedLimits.includes(limit)).map((limit): AdmissionRefusalPart => {
    if (limit === 'memory') return memoryRefusalPart(judgedShards, figures)
    if (limit === 'disk') return diskRefusalPart(figures.admission.readings.volume, listResultsDirectoriesSafely(listResultsDirs))
    return cpuRefusalPart(judgedShards, figures)
  })
  const [first, ...others] = parts
  if (first === undefined) throw new Error('admissionRefusal: no limit failed')
  const details = [...first.details, ...others.flatMap((part) => [`${part.kind}: ${part.summary}`, ...part.details])]
  return buildRefusal(first.kind, first.summary, details)
}

// ---------------------------------------------------------------------------
// 11. Memory guard
// ---------------------------------------------------------------------------

// --- 11/ : the 30 s sampler, failed readings and the stop line ---
//
// The memory watchdog. creates it at run step 10
// with admission's "before" W, L and the ceiling with its source, and calls
// `start`. Every `SAMPLE_INTERVAL_MS` it asks `runningShards` which shards
// run (none during the build), takes one `Sample` and hands it to `onSample`;
// the first sample whose non-reclaimable memory reaches the stop line decides
// the run-level stop, handed once to `onStop` with its exact line. performs that stop
// and calls `stop` at end-of-run step 4, which takes the after-cleanup W
// reading and answers W before, at its peak and after cleanup with the
// failed-reading counts. Every read goes through the injected dependencies
// and docker layer, and nothing is read before `start` or after `stop`.
//
// Failed readings, by the rule fixed for : each value lists
// that a sample cannot read is one failed reading. The run-level values are W
// (with its parts) and the `/ci-live` re-check; each running shard's are its
// memory, anon, page cache, PID count, `State.OOMKilled`, kill count and
// result file. A value computed from an unreadable file fails with it, so an
// unreadable container `memory.stat` is three. A result file not yet created
// is no failure. A shard's count is its own failed sample readings; the run's
// is every failed sample reading plus a failed after-cleanup W reading. A
// failed `/ci-live` re-check carries C and its source from the previous
// sample (at the first, from admission).

/** What each value a sample reads is called in its failed-reading record (`FailedReading.what`). */
export const SAMPLE_READING_NAMES = {
  workingSet: 'working set',
  workingSetAfterCleanup: 'working set after cleanup',
  ciLive: '/ci-live activity',
  memory: 'memory',
  anon: 'anon',
  pageCache: 'page cache',
  pidCount: 'PID count',
  oomKilled: 'State.OOMKilled',
  oomKillCount: 'kill count',
  resultFile: 'result file',
} as const

/** The per-shard detail of a watchdog line when no shard runs, as during the build. */
export const NO_SHARDS_RUNNING_TEXT = 'no shards running'

/** The memory watchdog's run-level stop, as the run lifecycle records it. */
export type MemoryWatchdogStop = Extract<RunLevelStop, { readonly kind: 'memory-watchdog' }>

/** One running shard as the run lifecycle reports it at a sample: its number and its container's name or ID. */
export interface WatchdogShard {
  readonly shard: number
  /** Its container's name or ID, as shared runner helpers's docker layer takes it. */
  readonly container: string
}

/** Answers the shards running now; empty during the build. Called once per sample. */
export type RunningShardsProvider = () => readonly WatchdogShard[]

/** What the watchdog reads through: the clock and timers, the cgroup and `/proc` reads, and the `/ci-live` detector's inputs. */
export type MemoryWatchdogDeps = Pick<RunnerDeps, 'clock' | 'readCgroupFile' | 'readPodCgroupPath' | 'readProcCgroup' | 'env' | 'uid' | 'readProcCmdline' | 'readProcCwd'>

/** What a memory watchdog is built from. */
export interface MemoryWatchdogOptions {
  readonly deps: MemoryWatchdogDeps
  /** shared runner helpers's docker context: each shard's state inspect and the `/ci-live` container list. */
  readonly docker: DockerContext
  /** The account's home, for `/ci-live`'s real-run lock. */
  readonly home: string
  /** The run directory: shard k's result file is read from `shard-<k>` by shared runner helpers's rule (`readResultFile`). */
  readonly runDir: string
  /** Admission's "before" W reading with its parts; never read again. */
  readonly before: WorkingSetReading
  /** L, admission's pod limit in bytes. */
  readonly limitBytes: number
  /** Admission's ceiling C with its source: in force until the first sample's `/ci-live` re-check succeeds. */
  readonly ceiling: MemoryCeiling
  readonly runningShards: RunningShardsProvider
  /** Receives each completed sample, in order (the run lifecycle's follow loop). A throw or a rejection is logged and changes nothing. */
  readonly onSample?: (sample: Sample) => void
  /** Receives the run-level stop, at most once per run, with the sample that decided it; called before that sample's `onSample`. */
  readonly onStop: (stop: MemoryWatchdogStop, sample: Sample) => void
  /** The runner log, for a callback's failure or a sample that could not be taken. */
  readonly log?: RunnerLogSink
}

/** What stopping the watchdog answers (step 4). */
export interface MemoryWatchdogReport {
  /** W before admission, at its peak over the samples and after cleanup; null where not read. */
  readonly workingSet: ResultsWorkingSet
  /** The run's failed-reading count: every failed sample reading, plus a failed after-cleanup W reading. */
  readonly failedReadings: number
  /** Each sampled shard's own failed sample readings, 0 for none; a shard never sampled has no entry. */
  readonly shardFailedReadings: ReadonlyMap<number, number>
  /** Every failed reading in the order met, the after-cleanup reading's last. */
  readonly failures: readonly FailedReading[]
  /** Every sample taken, in order. */
  readonly samples: readonly Sample[]
  /** The stop decided, or null. */
  readonly stop: MemoryWatchdogStop | null
}

/** The memory watchdog the run lifecycle drives. */
export interface MemoryWatchdog {
  /** Starts sampling: the first sample one interval from now, then one every interval. A second call, or a call after `stop`, does nothing. */
  start(): void
  /**
   * Stops sampling: cancels the timer, lets a sample already being taken
   * finish (and be handed on), then reads W once more as the after-cleanup
   * reading, also when never started. Every call answers the same report.
   */
  stop(): Promise<MemoryWatchdogReport>
  /** Every sample taken so far, in order. */
  samples(): readonly Sample[]
  /** The stop decided so far, or null. */
  stopDecision(): MemoryWatchdogStop | null
}

/** A result file's state at a sample: a script in progress, the end marker present, no file yet, unreadable, or none of those (between scripts). */
export type ShardResultFileState =
  | {
      readonly kind: 'in-progress'
      /** The script with a `start` and no `end` or `notrun`, the last one started if several. */
      readonly fileName: string
    }
  | {
      readonly kind: 'ended'
    }
  | {
      readonly kind: 'no-file'
    }
  | {
      readonly kind: 'unreadable'
    }
  | {
      readonly kind: 'idle'
    }

/**
 * Section 11's one "script in progress" rule, the same as
 * `shardScriptsOf().inProgress`: a script with a `start` line and no `end` or
 * `notrun` line anywhere in the file, the last one started if several. With
 * `assigned`, only those scripts count; null for all. The end marker is the
 * caller's to judge.
 */
function unfinishedScriptOf(events: readonly ResultEvent[], assigned: readonly string[] | null): string | null {
  const recorded = new Set(events.flatMap((event) => (event.kind === 'end' || event.kind === 'notrun' ? [event.fileName] : [])))
  const unfinished = events.filter(
    (event): event is StartEvent => event.kind === 'start' && !recorded.has(event.fileName) && (assigned === null || assigned.includes(event.fileName)),
  )
  return unfinished.at(-1)?.fileName ?? null
}

/** A result file's state: the end marker wins over any unfinished `start`; a script in progress by `unfinishedScriptOf`'s rule. */
export function shardResultFileState(read: ResultFileRead): ShardResultFileState {
  if (read.kind === 'missing') return { kind: 'no-file' }
  if (read.kind === 'unreadable') return { kind: 'unreadable' }
  if (read.events.some((event) => event.kind === 'done')) return { kind: 'ended' }
  const inProgress = unfinishedScriptOf(read.events, null)
  return inProgress === null ? { kind: 'idle' } : { kind: 'in-progress', fileName: inProgress }
}

/** The stop line in whole bytes: C − 0.5 GiB, never below 0. */
export function memoryStopLineBytes(ceiling: MemoryCeiling): number {
  return Math.max(0, ceiling.bytes - STOP_LINE_OFFSET_BYTES)
}

/**
 * The one `/ci-live` run a watchdog line names when several are active, chosen
 * by `via`, never by position alone: the real-run lock's when held, else the
 * dry-run lock's, else the first lone `cscb-live=1` container with a PID in
 * listing order (the order of `runs`, `CiLiveActivity.runs`). Only when no
 * run has a PID is it the first container, whose name then stands in for the
 * PID; null for no runs.
 */
export function watchdogCiLiveRun(runs: readonly CiLiveRunSeen[]): CiLiveRunSeen | null {
  const withPid = (via: CiLiveRunSeen['via']): CiLiveRunSeen | undefined => runs.find((run) => run.via === via && run.pid !== null)
  return withPid('real-run-lock') ?? withPid('dry-run-lock') ?? withPid('container') ?? runs.find((run) => run.via === 'container') ?? runs[0] ?? null
}

/**
 * A watchdog line's ceiling source: `85% of the <L> GiB pod
 * limit`, L to one decimal place, or `/ci-live's 40 GiB line, /ci-live run
 * <PID> active`, the 40 being copy of `/ci-live`'s line in whole GiB. In
 * the one case where no active run has a PID, the container's name stands in
 * its place.
 */
export function watchdogCeilingSourceText(ceiling: MemoryCeiling): string {
  if (ceiling.source.kind === 'pod-limit') return `${MEMORY_CEILING_PERCENT}% of the ${formatGib(ceiling.source.limitBytes)} GiB pod limit`
  const run = watchdogCiLiveRun(ceiling.source.runs)
  const named = run === null ? '' : run.pid === null ? run.what : String(run.pid)
  return `/ci-live's ${Math.round(CI_LIVE_WORKING_SET_LIMIT_BYTES / GIB_BYTES)} GiB line, /ci-live run ${named} active`
}

/**
 * A watchdog line's per-shard detail: each running shard in
 * shard order, `shard-<k> <m> GiB` (m to one decimal place) or `shard-<k>
 * unreadable`, separated by a comma and a space; `no shards running` for none.
 */
export function watchdogShardDetail(shards: readonly Pick<ShardSample, 'shard' | 'memoryBytes'>[]): string {
  if (shards.length === 0) return NO_SHARDS_RUNNING_TEXT
  return [...shards]
    .sort((a, b) => a.shard - b.shard)
    .map((entry) => `${SHARD_DIR_PREFIX}${entry.shard} ${entry.memoryBytes === UNREADABLE_READING ? UNREADABLE_READING : `${formatGib(entry.memoryBytes)} GiB`}`)
    .join(', ')
}

/**
 * The memory watchdog's exact line: `FAIL: memory watchdog:
 * pod non-reclaimable memory <x> GiB reached the <y> GiB stop line (<ceiling source>;
 * <per-shard detail>; reclaimable page cache excluded)`, x being the gate's
 * memory figure and y the stop line, each to one decimal
 * place, rounded to the nearest tenth.
 */
export function memoryWatchdogLine(nonReclaimableBytes: number, ceiling: MemoryCeiling, shards: readonly Pick<ShardSample, 'shard' | 'memoryBytes'>[]): string {
  return (
    `${FAIL_PREFIX}memory watchdog: pod non-reclaimable memory ${formatGib(nonReclaimableBytes)} GiB reached the ${formatGib(memoryStopLineBytes(ceiling))} GiB stop line ` +
    `(${watchdogCeilingSourceText(ceiling)}; ${watchdogShardDetail(shards)}; reclaimable page cache excluded)`
  )
}

/** The stop a sample decides (corrected by): non-reclaimable memory at or above its ceiling's stop line; null below it or unreadable. */
export function decideMemoryStop(sample: Pick<Sample, 'workingSet' | 'ceiling' | 'shards'>): MemoryWatchdogStop | null {
  if (sample.workingSet === UNREADABLE_READING) return null
  const usedBytes = nonReclaimableMemoryBytes(sample.workingSet)
  if (usedBytes < memoryStopLineBytes(sample.ceiling)) return null
  return { kind: 'memory-watchdog', line: memoryWatchdogLine(usedBytes, sample.ceiling, sample.shards) }
}

/** A reading's value, or `unreadable` with one failed reading recorded under the value's name. */
function sampledValue<T>(reading: ReadingResult<T>, shard: number | null, what: string, failures: FailedReading[]): Reading<T> {
  if (reading.ok) return reading.value
  failures.push({ shard, what, error: `${reading.what}: ${reading.error}` })
  return UNREADABLE_READING
}

/** Runs a reading that should never throw, a throw turned into a failed reading. */
async function guardedReading<T>(what: string, read: () => ReadingResult<T> | Promise<ReadingResult<T>>): Promise<ReadingResult<T>> {
  try {
    return await read()
  } catch (err) {
    return readingFailure(what, dependencyErrorText(err))
  }
}

/** What one shard's sample read, and its own failed readings. */
interface WatchdogShardRead {
  readonly sample: ShardSample
  readonly failures: readonly FailedReading[]
  /** The container's main PID as its state inspect gave it; null when not read. */
  readonly pid: number | null
}

/**
 * One running shard's seven values: `State.OOMKilled`
 * and the main PID from state inspect, the cgroup figures from the
 * container's own cgroup found through that PID (or the last PID read for the
 * shard when this inspect fails), and the result file by rule.
 */
async function readWatchdogShard(options: MemoryWatchdogOptions, target: WatchdogShard, lastPid: number | null): Promise<WatchdogShardRead> {
  const failures: FailedReading[] = []
  const names = SAMPLE_READING_NAMES
  const stateWhat = `${target.container}'s state`
  const state = await guardedReading<ContainerState>(stateWhat, async () => {
    const answer = await inspectContainerState(options.docker, target.container)
    if (!answer.ok) return readingFailure(stateWhat, answer.error)
    if (answer.value === null) return readingFailure(stateWhat, DOCKER_NO_SUCH_CONTAINER_TEXT)
    return { ok: true, value: answer.value }
  })
  const pid = state.ok ? state.value.pid : lastPid
  const oomKilled: ReadingResult<boolean> = state.ok ? { ok: true, value: state.value.oomKilled } : state
  const figures: ContainerFigures =
    pid === null && !state.ok
      ? { memoryBytes: state, anonBytes: state, fileBytes: state, pidCount: state, oomKillCount: state }
      : (() => {
          try {
            return readContainerFigures(options.deps, { name: target.container, pid: pid ?? 0 })
          } catch (err) {
            const failed = readingFailure<number>(`${target.container}'s cgroup`, dependencyErrorText(err))
            return { memoryBytes: failed, anonBytes: failed, fileBytes: failed, pidCount: failed, oomKillCount: failed }
          }
        })()
  let resultFile: ResultFileRead
  try {
    resultFile = readResultFile(join(options.runDir, `${SHARD_DIR_PREFIX}${target.shard}`))
  } catch (err) {
    resultFile = { kind: 'unreadable', error: dependencyErrorText(err) }
  }
  // Each failed reading is recorded in the contract order of the values.
  const sample: ShardSample = {
    shard: target.shard,
    memoryBytes: sampledValue(figures.memoryBytes, target.shard, names.memory, failures),
    anonBytes: sampledValue(figures.anonBytes, target.shard, names.anon, failures),
    pageCacheBytes: sampledValue(figures.fileBytes, target.shard, names.pageCache, failures),
    pidCount: sampledValue(figures.pidCount, target.shard, names.pidCount, failures),
    oomKilled: sampledValue(oomKilled, target.shard, names.oomKilled, failures),
    oomKillCount: sampledValue(figures.oomKillCount, target.shard, names.oomKillCount, failures),
    resultFile,
  }
  if (resultFile.kind === 'unreadable') failures.push({ shard: target.shard, what: names.resultFile, error: `${RESULT_FILE_NAME}: ${resultFile.error}` })
  return { sample, failures, pid: state.ok ? state.value.pid : null }
}

/**
 * One sample: W, the `/ci-live` re-check (C and its source from
 * it, or carried from `previous` when it fails) and each running shard's
 * values, in shard order. A value that cannot be read is `unreadable` and one
 * failed reading; nothing aborts the sample. `lastPids` holds each shard's
 * last main PID read, and is updated.
 */
async function takeWatchdogSample(
  options: MemoryWatchdogOptions,
  previous: Pick<Sample, 'ciLive' | 'ceiling'>,
  lastPids: Map<number, number>,
): Promise<Sample> {
  const atMs = options.deps.clock.now()
  const names = SAMPLE_READING_NAMES
  const runFailures: FailedReading[] = []
  const workingSet = sampledValue(
    await guardedReading("the pod's working set", () => readPodWorkingSet(options.deps)),
    null,
    names.workingSet,
    runFailures,
  )
  const running = [...options.runningShards()].sort((a, b) => a.shard - b.shard)
  const [activity, ...shardReads] = await Promise.all([
    guardedReading('the /ci-live activity', () => readCiLiveActivity(options.deps, options.home, options.docker)),
    ...running.map((target) => readWatchdogShard(options, target, lastPids.get(target.shard) ?? null)),
  ])
  let ciLive = previous.ciLive
  let ceiling = previous.ceiling
  if (activity.ok) {
    ciLive = activity.value.runs
    ceiling = memoryCeiling(options.limitBytes, activity.value.runs)
  } else {
    sampledValue(activity, null, names.ciLive, runFailures)
  }
  for (const read of shardReads) if (read.pid !== null) lastPids.set(read.sample.shard, read.pid)
  return {
    atMs,
    workingSet,
    ciLive,
    ceiling,
    shards: shardReads.map((read) => read.sample),
    failedReadings: [...runFailures, ...shardReads.flatMap((read) => read.failures)],
  }
}

/** Logs one watchdog failure line; a log that cannot take it loses it, and the watchdog carries on. */
function logWatchdogFailure(log: RunnerLogSink | undefined, name: string, err: unknown): void {
  try {
    log?.(`ci-run: memory watchdog: ${name} failed: ${dependencyErrorText(err)}`)
  } catch {
    // Nothing to undo: the line is lost.
  }
}

/** Calls one of the run lifecycle's callbacks; a throw or a rejected promise is logged and changes nothing. */
function callWatchdogCallback(log: RunnerLogSink | undefined, name: string, call: () => unknown): void {
  const report = (err: unknown): void => logWatchdogFailure(log, name, err)
  try {
    const answer = call()
    if (answer instanceof Promise) answer.catch(report)
  } catch (err) {
    report(err)
  }
}

/**
 * Builds the memory watchdog; nothing is read and no
 * timer is set until `start`. Throws for an L that is not a whole byte count.
 */
export function createMemoryWatchdog(options: MemoryWatchdogOptions): MemoryWatchdog {
  assertWholeBytes('createMemoryWatchdog', options.limitBytes)
  const clock = options.deps.clock
  const samples: Sample[] = []
  const failures: FailedReading[] = []
  const lastPids = new Map<number, number>()
  let state: 'idle' | 'running' | 'stopped' = 'idle'
  let timer: unknown = null
  let sampling: Promise<void> = Promise.resolve()
  let waiting = false
  let peak: WorkingSetReading | null = null
  let decided: MemoryWatchdogStop | null = null
  let report: Promise<MemoryWatchdogReport> | null = null

  /** Records one sample: kept, its failed readings counted, the peak and the stop decided, then handed on; a throw in the decision is logged and the sample still handed on. */
  function record(sample: Sample): void {
    samples.push(sample)
    failures.push(...sample.failedReadings)
    if (sample.workingSet !== UNREADABLE_READING && (peak === null || sample.workingSet.bytes > peak.bytes)) peak = sample.workingSet
    if (decided === null) {
      let stop: MemoryWatchdogStop | null = null
      try {
        stop = decideMemoryStop(sample)
      } catch (err) {
        logWatchdogFailure(options.log, 'the stop decision', err)
      }
      if (stop !== null) {
        decided = stop
        callWatchdogCallback(options.log, 'the stop callback', () => options.onStop(stop, sample))
      }
    }
    const onSample = options.onSample
    if (onSample !== undefined) callWatchdogCallback(options.log, 'the sample hook', () => onSample(sample))
  }

  /** Takes and records one sample; never rejects: a throw in taking or in recording it is logged, and later samples go on. */
  async function sampleOnce(): Promise<void> {
    // A tick queued behind a slow sample is dropped once stopped; one already being taken finishes.
    if (state !== 'running') return
    let sample: Sample
    try {
      const previous = samples.at(-1) ?? { ciLive: options.ceiling.source.kind === 'ci-live' ? options.ceiling.source.runs : [], ceiling: options.ceiling }
      sample = await takeWatchdogSample(options, previous, lastPids)
    } catch (err) {
      logWatchdogFailure(options.log, 'a sample', err)
      return
    }
    try {
      record(sample)
    } catch (err) {
      logWatchdogFailure(options.log, 'recording a sample', err)
    }
  }

  function tick(): void {
    timer = null
    if (state !== 'running') return
    timer = clock.setTimeout(tick, SAMPLE_INTERVAL_MS)
    // Samples never overlap: each starts after the one before has finished,
    // and at most one waits behind a sample still being taken. The next runs
    // whether the one before resolved or not, so one failure never ends the chain.
    if (waiting) return
    waiting = true
    const next = (): Promise<void> => {
      waiting = false
      return sampleOnce()
    }
    sampling = sampling.then(next, next)
  }

  async function finish(): Promise<MemoryWatchdogReport> {
    // A failed sample never keeps the after-cleanup reading or the counts from being answered.
    await sampling.catch((err: unknown) => logWatchdogFailure(options.log, 'a sample', err))
    const afterFailures: FailedReading[] = []
    const afterRead = await guardedReading("the pod's working set", () => readPodWorkingSet(options.deps))
    const after = sampledValue(afterRead, null, SAMPLE_READING_NAMES.workingSetAfterCleanup, afterFailures)
    const all = [...failures, ...afterFailures]
    const shardFailedReadings = new Map<number, number>()
    for (const sample of samples) for (const shard of sample.shards) if (!shardFailedReadings.has(shard.shard)) shardFailedReadings.set(shard.shard, 0)
    for (const failure of failures) {
      if (failure.shard !== null) shardFailedReadings.set(failure.shard, (shardFailedReadings.get(failure.shard) ?? 0) + 1)
    }
    return {
      workingSet: { before: options.before, peak, after: after === UNREADABLE_READING ? null : after },
      failedReadings: all.length,
      shardFailedReadings,
      failures: all,
      samples: [...samples],
      stop: decided,
    }
  }

  return {
    start() {
      if (state !== 'idle') return
      state = 'running'
      timer = clock.setTimeout(tick, SAMPLE_INTERVAL_MS)
    },
    stop() {
      if (report !== null) return report
      state = 'stopped'
      if (timer !== null) clock.clearTimeout(timer)
      timer = null
      report = finish()
      return report
    },
    samples: () => [...samples],
    stopDecision: () => decided,
  }
}

// --- 11/ : anon peaks, peak PIDs, the cap rule and the cap line ---
//
// Each shard's anon peak with its mark and its peak PIDs, the
// cap rule over a run's shards and the cap line, its suffix and
// the `results.json` `cap` record. All pure, in whole
// bytes. Samples and final readings are read only through types; a
// shard's kill status is an input ( classification), never computed here.
// The cap is one constant, `SHARD_MEMORY_CAP_BYTES`: the
// rule and the line take the cap the run used as an input and never read,
// assign or persist the constant, so nothing here depends on its value. Their
// result is informational; only a person changes the cap, by hand.

/** A shard's anon peak and peak PIDs, the shard-evidence fields result rendering writes to `results.json`. */
export type ShardPeaks = Pick<ShardEvidence, 'anonPeak' | 'peakPids'>

/** A reading's whole-byte or whole-count value, or null when it was not read. Throws for a read value that is not whole. */
function peakReadingValue(where: string, reading: Reading<number>): number | null {
  if (reading === UNREADABLE_READING) return null
  assertWholeBytes(where, reading)
  return reading
}

/**
 * One shard's anon peak and peak PIDs, from its samples in the
 * order taken and its final reading, or null when it has none.
 *
 * - The peak is the highest `anon` over the samples and the final reading,
 *   with the page cache (`file`) of the reading that gave it (null when that
 *   reading's page cache was unreadable). On equal values the earliest
 *   reading gives the page cache; the final reading is the latest.
 * - No reading read `anon`: `unknown`, both byte fields null. That includes a
 *   shard that never started (no samples, no final reading).
 * - Otherwise, a final reading whose `memory.stat` was unreadable (its `anon`
 * unreadable), or no final reading at all (component decision: treated the same),
 *   marks the peak `partial`; it is then the highest sample.
 * - Peak PIDs is the highest readable sample PID count, or null when none was
 *   read; the final reading never supplies it.
 *
 * Page cache never affects which reading is the peak, so a shard whose page
 * cache fills its cap gets no failure here. Throws when the
 * samples are of more than one shard, or a read value is not whole.
 */
export function shardPeaks(samples: readonly ShardSample[], final: FinalReading | null): ShardPeaks {
  const first = samples[0]
  if (first !== undefined && samples.some((sample) => sample.shard !== first.shard)) {
    throw new Error(`shardPeaks: samples of more than one shard: ${[...new Set(samples.map((sample) => sample.shard))].join(', ')}`)
  }
  const readings: readonly (readonly [Reading<number>, Reading<number>])[] = [
    ...samples.map((sample) => [sample.anonBytes, sample.pageCacheBytes] as const),
    ...(final === null ? [] : [[final.anonBytes, final.fileBytes] as const]),
  ]
  let peakBytes: number | null = null
  let peakPageCacheBytes: number | null = null
  for (const [anon, pageCache] of readings) {
    const anonBytes = peakReadingValue('shardPeaks: anon', anon)
    const pageCacheBytes = peakReadingValue('shardPeaks: page cache', pageCache)
    if (anonBytes === null || (peakBytes !== null && anonBytes <= peakBytes)) continue
    peakBytes = anonBytes
    peakPageCacheBytes = pageCacheBytes
  }
  let peakPids: number | null = null
  for (const sample of samples) {
    const pids = peakReadingValue('shardPeaks: PID count', sample.pidCount)
    if (pids !== null && (peakPids === null || pids > peakPids)) peakPids = pids
  }
  if (peakBytes === null) return { anonPeak: { bytes: null, pageCacheBytes: null, mark: 'unknown' }, peakPids }
  const finalStatRead = final !== null && final.anonBytes !== UNREADABLE_READING
  return { anonPeak: { bytes: peakBytes, pageCacheBytes: peakPageCacheBytes, mark: finalStatRead ? null : 'partial' }, peakPids }
}

/** One shard as the cap rule and the cap line take it: its anon peak and whether it was killed for out of memory (T3's classification). */
export interface CapShard {
  readonly shard: number
  /** Actual shard limit; omitted by older callers using a uniform cap. */
  readonly capBytes?: number
  readonly anonPeak: ResultsAnonPeak
  /** True only for an out-of-memory kill; an unreadable out-of-memory status is not a kill. */
  readonly killed: boolean
}

/** The shard the derived cap came from. */
export interface CapSource {
  /** Its counted value: its anon peak, or for a killed shard the higher of the cap used and its recorded peak. */
  readonly peakBytes: number
  /** Its number, the lowest on a tie. */
  readonly shard: number
  /** The page cache of the reading that gave its peak; null when the source is a kill, or that page cache was unreadable. */
  readonly pageCacheBytes: number | null
  readonly fromKill: boolean
}

/** The cap rule's result: null for both when no peak is counted and no shard was killed. */
export interface CapRuleResult {
  readonly derivedBytes: number | null
  readonly source: CapSource | null
}

/**
 * The cap a counted peak gives, in whole bytes: the peak plus
 * the 1 GiB margin, rounded up to a multiple of the 0.5 GiB step (a sum
 * already on one stays), and at least the 2 GiB minimum, each constant.
 */
export function derivedCapBytes(peakBytes: number): number {
  assertWholeBytes('derivedCapBytes', peakBytes)
  const sum = peakBytes + CAP_MARGIN_BYTES
  const remainder = sum % CAP_ROUNDING_STEP_BYTES
  const rounded = remainder === 0 ? sum : sum - remainder + CAP_ROUNDING_STEP_BYTES
  return Math.max(MIN_SHARD_MEMORY_CAP_BYTES, rounded)
}

/** Throws unless `peak` is a well-formed anon peak: `unknown` with null bytes and page cache, else whole bytes. */
function assertAnonPeak(where: string, shard: number, peak: ResultsAnonPeak): void {
  if (peak.mark === 'unknown') {
    if (peak.bytes !== null || peak.pageCacheBytes !== null) throw new Error(`${where}: shard-${shard}'s unknown anon peak holds bytes`)
    return
  }
  if (peak.bytes === null) throw new Error(`${where}: shard-${shard}'s ${peak.mark ?? 'complete'} anon peak has no bytes`)
  assertWholeBytes(where, peak.bytes)
  if (peak.pageCacheBytes !== null) assertWholeBytes(where, peak.pageCacheBytes)
}

/** Throws unless the cap used is a whole byte count above 0 and the shards are well formed, each number once. */
function assertCapInputs(where: string, capUsedBytes: number, shards: readonly CapShard[]): void {
  assertWholeBytes(where, capUsedBytes)
  if (capUsedBytes === 0) throw new Error(`${where}: the cap used is 0`)
  const seen = new Set<number>()
  for (const shard of shards) {
    if (!Number.isSafeInteger(shard.shard) || shard.shard < 1) throw new Error(`${where}: not a shard number: ${shard.shard}`)
    if (seen.has(shard.shard)) throw new Error(`${where}: shard-${shard.shard} given twice`)
    seen.add(shard.shard)
    if (shard.capBytes !== undefined) {
      assertWholeBytes(where, shard.capBytes)
      if (shard.capBytes === 0) throw new Error(`${where}: shard cap is 0`)
    }
    assertAnonPeak(where, shard.shard, shard.anonPeak)
  }
}

/**
 * The cap rule over a run's shards, in whole bytes. Each shard
 * counts at its anon peak (`partial` counted, `unknown` not); a killed shard
 * counts at the higher of its `capBytes` (or uniform `capUsedBytes`) and its recorded peak (the cap used
 * when its peak is `unknown`). The highest counted value, the lowest shard
 * number on a tie, gives `derivedCapBytes`. Page cache never enters it.
 * The actual caps are supplied by the caller; the rule never
 * reads the cap constant. Throws for malformed input.
 */
export function capRule(capUsedBytes: number, shards: readonly CapShard[]): CapRuleResult {
  assertCapInputs('capRule', capUsedBytes, shards)
  let source: CapSource | null = null
  for (const shard of [...shards].sort((a, b) => a.shard - b.shard)) {
    const recorded = shard.anonPeak.mark === 'unknown' ? null : shard.anonPeak.bytes
    let candidate: CapSource
    if (shard.killed) {
      candidate = { peakBytes: Math.max(shard.capBytes ?? capUsedBytes, recorded ?? 0), shard: shard.shard, pageCacheBytes: null, fromKill: true }
    } else if (recorded !== null) {
      candidate = { peakBytes: recorded, shard: shard.shard, pageCacheBytes: shard.anonPeak.pageCacheBytes, fromKill: false }
    } else {
      continue
    }
    if (source === null || candidate.peakBytes > source.peakBytes) source = candidate
  }
  return source === null ? { derivedBytes: null, source: null } : { derivedBytes: derivedCapBytes(source.peakBytes), source }
}

/** The cap line's opening. */
export const CAP_LINE_PREFIX = 'cap from measured anon peak: '
/** The kill form's parenthesis, in place of the page cache. */
export const CAP_LINE_KILL_TEXT = '(killed for out of memory at the cap)'
/** The unknown form's text after the prefix. */
export const CAP_LINE_UNKNOWN_TEXT = "unknown, no shard's anon memory was read"
/** The full form's page cache when the peak's reading could not read it gives no text, so this is the runner's. */
export const CAP_LINE_PAGE_CACHE_UNREAD_TEXT = '(page cache unknown)'
/** A default full run with any kill: the suffix before its killed shards. */
export const CAP_SUFFIX_KILL_PREFIX = '; source after out-of-memory kill in '
/** Every other run that is no source: the suffix before its reasons. */
export const CAP_SUFFIX_INVALID_PREFIX = '; not a valid cap source: '
/** The first reason. */
export const CAP_REASON_NOT_DEFAULT = 'not a default run'
/** The second reason. */
export const CAP_REASON_NOT_PASSED = 'run did not pass'
/** The third reason, before its shards in parentheses. */
export const CAP_REASON_PARTIAL = 'partial anon peak'
/** The fourth reason, before its shards in parentheses. */
export const CAP_REASON_UNKNOWN = 'unknown anon peak'
/** Between listed reasons, and between listed shards. */
export const CAP_LIST_SEPARATOR = ', '

/**
 * A whole-byte count in GiB rounded up to two decimal places, computed
 * exactly: 1.50 GiB exactly gives `1.50`, one byte more `1.51`.
 */
function gibHundredthsUpText(bytes: number): string {
  assertWholeBytes('gibHundredthsUpText', bytes)
  const gib = BigInt(GIB_BYTES)
  const hundredths = (BigInt(bytes) * BigInt(100) + gib - BigInt(1)) / gib
  return `${hundredths / BigInt(100)}.${(hundredths % BigInt(100)).toString().padStart(2, '0')}`
}

/** The margin in GiB as the cap line names it, from shared runner helpers's constant: `1`. */
function capMarginGibText(): string {
  return `${CAP_MARGIN_BYTES / GIB_BYTES}`
}

/** `shard-<j>, shard-<k>`: shard names in shard order. */
function capShardList(shards: readonly number[]): string {
  return [...shards].sort((a, b) => a - b).map((shard) => `${SHARD_DIR_PREFIX}${shard}`).join(CAP_LIST_SEPARATOR)
}

/** Everything the cap line and the `cap` record are built from. */
export interface CapReportInputs {
  /** The run's invocation: its kind (`runKindOf`) and whether it is a default full run (`isCapSourceEligible`), shared runner helpers's. */
  readonly invocation: Invocation
  /** Whether the run passed, result rendering's pass condition. */
  readonly passed: boolean
  /** The actual cap of the source shard, or the largest cap when no source exists. */
  readonly capUsedBytes: number
  /** `capRule(capUsedBytes, shards)`. */
  readonly rule: CapRuleResult
  /** Every shard of the run, each with its anon peak and kill status. */
  readonly shards: readonly CapShard[]
}

/** The cap line with its suffix, the suffix on its own, and the `cap` record. */
export interface CapReport {
  /** The line followed by its suffix; null for a selective run, which has no cap line. */
  readonly line: string | null
  /** The suffix: an empty string for none; null for a selective run. */
  readonly suffix: string | null
  readonly record: ResultsCap
}

/**
 * The suffix: a default full run with any kill gets only the
 * kill suffix, naming every killed shard; a passing default full run with
 * every anon peak complete gets none; any other gets `; not a valid cap
 * source:` with each reason that applies, in the fixed order.
 */
function capSuffix(defaultRun: boolean, passed: boolean, shards: readonly CapShard[]): string {
  const killed = shards.filter((shard) => shard.killed).map((shard) => shard.shard)
  if (defaultRun && killed.length > 0) return `${CAP_SUFFIX_KILL_PREFIX}${capShardList(killed)}`
  const partial = shards.filter((shard) => shard.anonPeak.mark === 'partial').map((shard) => shard.shard)
  const unknown = shards.filter((shard) => shard.anonPeak.mark === 'unknown').map((shard) => shard.shard)
  const reasons = [
    ...(defaultRun ? [] : [CAP_REASON_NOT_DEFAULT]),
    ...(passed ? [] : [CAP_REASON_NOT_PASSED]),
    ...(partial.length > 0 ? [`${CAP_REASON_PARTIAL} (${capShardList(partial)})`] : []),
    ...(unknown.length > 0 ? [`${CAP_REASON_UNKNOWN} (${capShardList(unknown)})`] : []),
  ]
  return reasons.length === 0 ? '' : `${CAP_SUFFIX_INVALID_PREFIX}${reasons.join(CAP_LIST_SEPARATOR)}`
}

/**
 * The cap line, its suffix and the `results.json` `cap` record. A selective run gets no line and a record whose every key but
 * `usedBytes` is null. A full run gets:
 * - the full form, `cap from measured anon peak: <peak> GiB in shard-<k>
 *   (page cache <f> GiB) + 1 GiB margin → <cap> GiB; current cap <c> GiB`,
 * peak and f rounded up to two decimals, both caps to one (
 *   `formatGib`);
 * - the kill form when the source is a kill, `(killed for out of memory at
 *   the cap)` in place of the page cache, and `peakPageCacheBytes` null;
 * - the unknown form when the rule counted nothing, `cap from measured anon
 *   peak: unknown, no shard's anon memory was read; current cap <c> GiB`,
 *   with `peakBytes`, `peakShard`, `peakPageCacheBytes` and `derivedBytes`
 *   null and `peakFromKill` false;
 * each followed by its suffix. `usedBytes` is the cap used. Throws for
 * malformed input, or a rule result with a cap but no source or the reverse.
 */
export function buildCapReport(inputs: CapReportInputs): CapReport {
  const { invocation, passed, capUsedBytes, rule, shards } = inputs
  assertCapInputs('buildCapReport', capUsedBytes, shards)
  if ((rule.derivedBytes === null) !== (rule.source === null)) throw new Error('buildCapReport: the rule result has a cap without a source, or a source without a cap')
  if (runKindOf(invocation) === 'selective') {
    return {
      line: null,
      suffix: null,
      record: { usedBytes: capUsedBytes, peakBytes: null, peakShard: null, peakPageCacheBytes: null, peakFromKill: null, derivedBytes: null, suffix: null },
    }
  }
  const suffix = capSuffix(isCapSourceEligible(invocation), passed, shards)
  const current = `current cap ${formatGib(capUsedBytes)} GiB`
  const { source, derivedBytes } = rule
  if (source === null || derivedBytes === null) {
    return {
      line: `${CAP_LINE_PREFIX}${CAP_LINE_UNKNOWN_TEXT}; ${current}${suffix}`,
      suffix,
      record: { usedBytes: capUsedBytes, peakBytes: null, peakShard: null, peakPageCacheBytes: null, peakFromKill: false, derivedBytes: null, suffix },
    }
  }
  const pageCacheBytes = source.fromKill ? null : source.pageCacheBytes
  const parenthesis = source.fromKill
    ? CAP_LINE_KILL_TEXT
    : pageCacheBytes === null
      ? CAP_LINE_PAGE_CACHE_UNREAD_TEXT
      : `(page cache ${gibHundredthsUpText(pageCacheBytes)} GiB)`
  const peak = `${gibHundredthsUpText(source.peakBytes)} GiB in ${SHARD_DIR_PREFIX}${source.shard}`
  return {
    line: `${CAP_LINE_PREFIX}${peak} ${parenthesis} + ${capMarginGibText()} GiB margin → ${formatGib(derivedBytes)} GiB; ${current}${suffix}`,
    suffix,
    record: { usedBytes: capUsedBytes, peakBytes: source.peakBytes, peakShard: source.shard, peakPageCacheBytes: pageCacheBytes, peakFromKill: source.fromKill, derivedBytes, suffix },
  }
}

// --- 11/ : out-of-memory detection and its failure lines ---
//
// over data model only: a shard's samples (`Sample`, each
// `ShardSample` with its result file) and its final reading (`FinalReading`,
// with the result file reads at that moment) give one `OomStatus`; that
// status gives at most one out-of-memory line, which stores as the
// shard's `ShardEvidence.oomLine`. turns that line into the shard's `end()`
// and its one out-of-memory-class failure (`shardEndFailure`); `oomFailureOf`
// builds the same failure for any other consumer. Nothing here takes a run
// kind, so the result is the same in every kind of run.

/** The text of a kill's line, after the file name or the shard. */
export const OOM_KILLED_TEXT = 'killed for out of memory'

/** The text of an unreadable status's line, after the shard. */
export const OOM_UNREADABLE_TEXT = 'out-of-memory status unreadable'

/** A shard's out-of-memory status. */
export type OomStatus =
  | {
      readonly kind: 'no-kill'
    }
  | {
      readonly kind: 'killed'
      /** The assigned script in progress at the first reading that showed the kill; null for none. */
      readonly inProgress: string | null
    }
  | {
      readonly kind: 'unreadable'
    }

/** A shard's final reading with its result file as read at that moment (shard management takes the reading, the run lifecycle the result file). */
export interface OomFinalReading {
  readonly reading: FinalReading
  readonly resultFile: ResultFileRead
}

/** Whether one reading shows a kill: `State.OOMKilled` true or a kill count above 0; an unreadable source shows none. */
function oomReadingShowsKill(oomKilled: Reading<boolean>, oomKillCount: Reading<number>): boolean {
  return oomKilled === true || (typeof oomKillCount === 'number' && oomKillCount > 0)
}

/**
 * The assigned script in progress in a result file as read: an assigned
 * script with a `start` line but no `end` or `notrun` line, the last one
 * started if several, named exactly as assigned (`unfinishedScriptOf`'s rule,
 * shared with `shardResultFileState`). A result file that is missing or
 * unreadable, or that holds the end marker, has none.
 */
export function oomInProgressScript(resultFile: ResultFileRead, assigned: readonly string[]): string | null {
  if (resultFile.kind !== 'events') return null
  if (resultFile.events.some((event) => event.kind === 'done')) return null
  return unfinishedScriptOf(resultFile.events, assigned)
}

/**
 * Classifies a shard's out-of-memory status. Its
 * samples are read in the order given, which is the order taken; entries for
 * other shards are ignored. The first reading that shows a kill, a sample's
 * or the final one, decides `killed`, with the script in progress in that
 * reading's result file; no later reading clears it. With no kill in the
 * samples, a final reading with either source readable and showing no kill
 * gives `no-kill`, and one with neither source readable gives `unreadable`. A
 * shard with no final reading (its container never created, or not yet
 * created at a run-level stop) is classified from its samples alone and is
 * never `unreadable`.
 */
export function classifyOom(shard: Pick<ShardEvidence, 'shard' | 'assigned'>, samples: readonly Sample[], final: OomFinalReading | null): OomStatus {
  for (const sample of samples) {
    for (const shardSample of sample.shards) {
      if (shardSample.shard !== shard.shard) continue
      if (oomReadingShowsKill(shardSample.oomKilled, shardSample.oomKillCount)) {
        return { kind: 'killed', inProgress: oomInProgressScript(shardSample.resultFile, shard.assigned) }
      }
    }
  }
  if (final === null) return { kind: 'no-kill' }
  const { oomKilled, oomKillCount } = final.reading
  if (oomReadingShowsKill(oomKilled, oomKillCount)) return { kind: 'killed', inProgress: oomInProgressScript(final.resultFile, shard.assigned) }
  if (oomKilled === UNREADABLE_READING && oomKillCount === UNREADABLE_READING) return { kind: 'unreadable' }
  return { kind: 'no-kill' }
}

/** `FAIL: <file name>: killed for out of memory in shard-<k>`: a kill with a script in progress at the first reading that showed it. */
export function oomKilledScriptLine(fileName: string, shard: number): string {
  return `${FAIL_PREFIX}${fileName}: ${OOM_KILLED_TEXT} in ${SHARD_DIR_PREFIX}${shard}`
}

/** `FAIL: shard-<k>: killed for out of memory`: a kill with no script in progress at that reading. */
export function oomKilledShardLine(shard: number): string {
  return `${FAIL_PREFIX}${SHARD_DIR_PREFIX}${shard}: ${OOM_KILLED_TEXT}`
}

/** `FAIL: shard-<k>: out-of-memory status unreadable`. */
export function oomStatusUnreadableLine(shard: number): string {
  return `${FAIL_PREFIX}${SHARD_DIR_PREFIX}${shard}: ${OOM_UNREADABLE_TEXT}`
}

/** A shard's one out-of-memory line for `ShardEvidence.oomLine`; null for `no-kill`. */
export function oomLineOf(shard: number, status: OomStatus): string | null {
  switch (status.kind) {
    case 'no-kill':
      return null
    case 'killed':
      return status.inProgress === null ? oomKilledShardLine(shard) : oomKilledScriptLine(status.inProgress, shard)
    case 'unreadable':
      return oomStatusUnreadableLine(shard)
  }
}

/** A shard's one out-of-memory failure, classed `out-of-memory` with its shard number in all three forms, as result rendering's `shardEndFailure` builds it; null for `no-kill`. */
export function oomFailureOf(shard: number, status: OomStatus): Failure | null {
  const line = oomLineOf(shard, status)
  return line === null ? null : { line, shard, failureClass: { kind: 'out-of-memory' } }
}

// ---------------------------------------------------------------------------
// 12. Images
// ---------------------------------------------------------------------------

// --- 12/ : the package, the base image's checks and the base-build step ---
//
// Step 4. The base image is the image that
// `docker/Dockerfile.test`'s one FROM instruction names: the runner types no
// base tag. Its existence is one image inspect of that one name through
// docker layer, never an image listing. Only when it is missing are the base
// build's prerequisites checked, in the contract order, each read-only, the first
// failure refusing the run (no kind) with a reason that names the check and
// holds no secret value: `ARG AD_VERSION`, read as the base-build step reads it;
// `CSCB_AD_SRC_DIR`; the release tag in that checkout; `install.sh` at that tag
// (read into memory only, nothing written, nothing fetched); and the
// base-build token, looked up only here, through lookup, as the step
// finds it. The outcome and the token go into the run state.
//
// Step 5. `npm pack` runs in the worktree, writing only
// into the run-private `package/` (0700) of the run directory; the tarball it
// names in its own output is made 0444 and hashed. Its lifecycle scripts are
// skipped (`--ignore-scripts`), so packing writes nothing into the worktree.
//
// Step 12. The base-build step,
// `scripts/ci-base-build.sh`, runs only when step 4 found the base missing and
// a re-check just before still finds it missing; in a process group of its
// own, in the worktree, with the runner's environment, its output lines in the
// runner log through writer (so redaction applies). Its handle is
// `RunState.baseBuildStep` while it runs. A non-zero exit gives
// `FAIL: image build: base image build failed (exit <code>)`, unless its handle
// ended it or the run's stop record (`RunState.firstStop`) is set when it ends.
//
// Every child (docker, git, gh, npm and the step) gets the runner's environment
// unchanged through the child-environment rule, the token
// lookup's own `GH_CONFIG_DIR` aside.

/** The base-build step, relative to the worktree root: the `/ci` skill's base-build commands at 946be79, moved unchanged. */
export const BASE_BUILD_STEP_PATH = 'scripts/ci-base-build.sh'
/** The shell the base-build step runs under, as its `#!/usr/bin/env bash` line names it, looked up on the child environment's `PATH`. */
export const BASE_BUILD_STEP_SHELL = 'bash'
/** The base Dockerfile's line prefix the base-build step reads `AD_VERSION` from, as its `sed -n 's/^ARG AD_VERSION=//p'` does. */
export const AD_VERSION_ARG_PREFIX = 'ARG AD_VERSION='
/** The variable that names the agent-director source checkout the base build extracts `install.sh` from. */
export const AD_SOURCE_DIR_VARIABLE = 'CSCB_AD_SRC_DIR'
/** The agent-director release tag's prefix: the tag is `v<AD_VERSION>`. */
export const AD_TAG_PREFIX = 'v'
/** The install script, relative to the agent-director checkout, read at the release tag. */
export const AD_INSTALL_SCRIPT_PATH = 'skills/install-agent-director/install.sh'
/** The program step 4's read-only checks of the agent-director checkout run. */
export const GIT_PROGRAM = 'git'
/** The program step 5 packs with. */
export const NPM_PROGRAM = 'npm'
/** The mode of `package/`, owner-only like the run directory. */
export const PACKAGE_DIR_MODE = RUN_DIR_MODE
/** The tarball's mode once packed: read-only for all. */
export const PACKAGE_TARBALL_MODE = 0o444
/** The suffix of the tarball's file name in `npm pack`'s output. */
export const PACKAGE_TARBALL_SUFFIX = '.tgz'

/** A FROM instruction, its keyword in any case. */
const DOCKERFILE_FROM_INSTRUCTION = /^FROM(\s|$)/i
/** A line that continues on the next: it ends with the default escape, `\`. */
const DOCKERFILE_CONTINUATION = /\\[ \t]*$/

/** A text's last non-empty line, on one line; null when it has none. */
function lastTextLine(text: string): string | null {
  const lines = text
    .split('\n')
    .map((line) => dockerOneLine(line))
    .filter((line) => line !== '')
  return lines.at(-1) ?? null
}

// Step 4: the base image's name, its existence and the base build's prerequisites.

/** The reason of a `docker/Dockerfile.test` that could not be read. */
export function testDockerfileUnreadableReason(error: string): string {
  return `${TEST_DOCKERFILE_PATH} could not be read (${error}): the base image is the one its FROM instruction names`
}

/** The reason of a `docker/Dockerfile.test` with no FROM instruction or several. */
export function testDockerfileFromCountReason(count: number): string {
  const found = count === 0 ? 'no FROM instruction' : `${count} FROM instructions`
  return `${TEST_DOCKERFILE_PATH} has ${found}: the base image is the one its one FROM instruction names`
}

/** The reason of a `docker/Dockerfile.test` whose one FROM instruction names no image by a fixed name. */
export function testDockerfileFromNameReason(instruction: string): string {
  return `${TEST_DOCKERFILE_PATH}'s FROM instruction names no base image by a fixed name: ${shownArgument(instruction)}`
}

/** The reason of an existence query that failed. */
export function baseImageCheckFailedReason(image: string, error: string): string {
  return `checking whether the base image ${shownArgument(image)} exists failed: ${error}`
}

/** The reason of a missing base whose base Dockerfile sets no `ARG AD_VERSION`, or could not be read for it. */
export function adVersionMissingReason(image: string, readError: string | null): string {
  const missing = `the base image ${shownArgument(image)} is missing and`
  if (readError !== null) return `${missing} ${BASE_DOCKERFILE_PATH} could not be read for its ARG AD_VERSION (${readError}): the base build reads its agent-director release there`
  return `${missing} ${BASE_DOCKERFILE_PATH} sets no ARG AD_VERSION: the base build reads its agent-director release there`
}

/** The reason of a missing base with `CSCB_AD_SRC_DIR` unset or empty. */
export function adSourceDirUnsetReason(image: string, adTag: string): string {
  return `the base image ${shownArgument(image)} is missing and ${AD_SOURCE_DIR_VARIABLE} is unset or empty: set it to a checkout of agent-director's source tree holding the tag ${shownArgument(adTag)}`
}

/** The reason of a missing base whose `CSCB_AD_SRC_DIR` checkout has no release tag; `gitError` is git's last error line, when it gave one. */
export function adTagMissingReason(image: string, sourceDir: string, adTag: string, gitError: string | null): string {
  const why = gitError === null ? '' : ` (git: ${gitError})`
  return `the base image ${shownArgument(image)} is missing and ${AD_SOURCE_DIR_VARIABLE} (${shownArgument(sourceDir)}) has no tag ${shownArgument(adTag)}${why}: set ${AD_SOURCE_DIR_VARIABLE} to a checkout of agent-director's source tree holding that tag (/ci fetches nothing into it)`
}

/** The reason of a missing base whose install script cannot be read at the release tag; `gitError` is git's last error line, when it gave one. */
export function adInstallScriptUnreadableReason(image: string, sourceDir: string, adTag: string, gitError: string | null): string {
  const why = gitError === null ? '' : ` (git: ${gitError})`
  return `the base image ${shownArgument(image)} is missing and ${AD_INSTALL_SCRIPT_PATH} could not be read at ${shownArgument(adTag)} from ${AD_SOURCE_DIR_VARIABLE} (${shownArgument(sourceDir)})${why}: set ${AD_SOURCE_DIR_VARIABLE} to a checkout of agent-director's source tree holding that tag`
}

/** The reason of a missing base whose base-build token is too short, a bad credential; it never holds the value. */
export function baseBuildTokenBadReason(image: string): string {
  return `the base image ${shownArgument(image)} is missing and the base-build token (gh auth token) is a bad credential (it is shorter than ${SECRET_MIN_LENGTH} characters): a secret credential that is set and not empty must be at least ${SECRET_MIN_LENGTH} characters long`
}

/** A Dockerfile's instructions: lines continued by a final `\` joined, comment lines (also inside a continuation) and blank lines left out. */
function dockerfileInstructions(text: string): string[] {
  const instructions: string[] = []
  let pending: string | null = null
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const trimmed = line.trim()
    if (trimmed.startsWith('#')) continue
    if (pending === null && trimmed === '') continue
    const continues = DOCKERFILE_CONTINUATION.test(line)
    const body = continues ? line.replace(DOCKERFILE_CONTINUATION, '') : line
    pending = pending === null ? body : `${pending} ${body}`
    if (!continues) {
      instructions.push(pending.trim())
      pending = null
    }
  }
  if (pending !== null && pending.trim() !== '') instructions.push(pending.trim())
  return instructions
}

/** A base image's name, or why there is none. */
export type BaseImageNameRead =
  | {
      readonly ok: true
      readonly name: string
    }
  | {
      readonly ok: false
      /** The refusal's reason, naming `docker/Dockerfile.test`. */
      readonly reason: string
    }

/**
 * The base image's name from `docker/Dockerfile.test`'s text:
 * the image its one FROM instruction names, after any `--<flag>` and before an
 * optional `AS <stage>`. No FROM instruction, several, or one naming no image
 * by a fixed name (none, a `$` variable, or other words) gives a reason
 * naming the file. Pure.
 */
export function baseImageNameOf(text: string): BaseImageNameRead {
  const froms = dockerfileInstructions(text).filter((instruction) => DOCKERFILE_FROM_INSTRUCTION.test(instruction))
  const [from, ...others] = froms
  if (from === undefined || others.length > 0) return { ok: false, reason: testDockerfileFromCountReason(froms.length) }
  const words = from.split(/\s+/).slice(1)
  while (words[0]?.startsWith('--') === true) words.shift()
  const [name, ...rest] = words
  const restIsStage = rest.length === 0 || (rest.length === 2 && rest[0]?.toLowerCase() === 'as')
  if (name === undefined || name.includes('$') || !restIsStage) return { ok: false, reason: testDockerfileFromNameReason(from) }
  return { ok: true, name }
}

/** The worktree's base image name, read from `docker/Dockerfile.test` under `worktreeRoot`. */
export function readBaseImageName(worktreeRoot: string): BaseImageNameRead {
  const read = readFileText(join(worktreeRoot, TEST_DOCKERFILE_PATH))
  if (read.kind === 'missing') return { ok: false, reason: testDockerfileUnreadableReason('it does not exist') }
  if (read.kind === 'unreadable') return { ok: false, reason: testDockerfileUnreadableReason(read.error) }
  return baseImageNameOf(read.text)
}

/**
 * `AD_VERSION` as the base-build step reads it from the base Dockerfile's
 * text: the remainder of every line beginning exactly
 * `ARG AD_VERSION=`, joined by line feeds, trailing line feeds dropped, as
 * `"$(sed -n 's/^ARG AD_VERSION=//p' …)"` gives it. Empty when no such line
 * holds a value. Pure.
 */
export function adVersionAsStepReads(text: string): string {
  return text
    .split('\n')
    .filter((line) => line.startsWith(AD_VERSION_ARG_PREFIX))
    .map((line) => line.slice(AD_VERSION_ARG_PREFIX.length))
    .join('\n')
    .replace(/\n+$/, '')
}

/** `git -C <checkout> rev-parse --verify --quiet refs/tags/<tag>`: the base-build step's own tag check, read-only. */
export function adTagCheckArgs(sourceDir: string, adTag: string): string[] {
  return [GIT_PROGRAM, '-C', sourceDir, 'rev-parse', '--verify', '--quiet', `refs/tags/${adTag}`]
}

/** `git -C <checkout> show <tag>:skills/install-agent-director/install.sh`: the base-build step's own extraction, its output read into memory only. */
export function adInstallScriptReadArgs(sourceDir: string, adTag: string): string[] {
  return [GIT_PROGRAM, '-C', sourceDir, 'show', `${adTag}:${AD_INSTALL_SCRIPT_PATH}`]
}

/** Step 4's base-image outcome. */
export type BaseImageCheck =
  | {
      readonly kind: 'present'
      /** The base image's name, from `docker/Dockerfile.test`'s FROM instruction. */
      readonly image: string
    }
  | {
      readonly kind: 'missing'
      readonly image: string
      /** The clock moment its existence query answered "missing": the deadline's 60 min count from here. */
      readonly missingAtMs: number
    }

/** Step 4's outcome: the base checked (and, when missing, its prerequisites), or the refusal it gives. */
export type BaseImageStage =
  | {
      readonly ok: true
      readonly check: BaseImageCheck
      /** The base-build token found; null when the base is present (no lookup) or none was found. */
      readonly baseBuildToken: string | null
      /** The run's secret credentials so far, including both lookups (`secretCredentialSet`). */
      readonly secrets: ReadonlySet<string>
    }
  | {
      readonly ok: false
      /** No kind; one reason naming the failed check. */
      readonly refusal: Refusal
      /** A strict AD admission failure also ends the composed run with FAIL. */
      readonly adFailure?: AdCheckError
    }

/** What step 4 acts through. */
export type BaseImageDeps = Pick<RunnerDeps, 'spawn' | 'env' | 'worktreeRoot' | 'clock' | 'fetchAd' | 'readAdBaseRecord'>

/** The run-state fields step 4 records. */
export type BaseImageRunState = Pick<RunState, 'baseImage' | 'baseBuildToken' | 'latestCheckCredential'>

/** The docker context of steps 4 and 12: the spawn dependency, the runner's environment as children get it, the worktree root. */
function baseImageDockerContext(deps: Pick<RunnerDeps, 'spawn' | 'env' | 'worktreeRoot'>): DockerContext {
  return { spawn: deps.spawn, env: childEnvironment(deps.env), cwd: deps.worktreeRoot }
}

/** Runs one read-only git command in the worktree with the runner's environment; a spawn that throws is a git that could not start. */
async function runReadOnlyGit(deps: Pick<RunnerDeps, 'spawn' | 'env' | 'worktreeRoot'>, argv: readonly string[]): Promise<SpawnResult> {
  const failed = (why: string): SpawnResult => ({ exitCode: SPAWN_FAILED_EXIT_STATUS, stdout: new Uint8Array(0), stderr: why })
  try {
    return await deps.spawn({ argv, env: childEnvironment(deps.env), cwd: deps.worktreeRoot, ownProcessGroup: false }).result.catch((err: unknown) =>
      failed(`${GIT_PROGRAM} failed: ${dependencyErrorText(err)}`),
    )
  } catch (err) {
    return failed(`could not start ${GIT_PROGRAM}: ${dependencyErrorText(err)}`)
  }
}

/** Whether a found secret is shorter than the minimum, counted in characters (code points), as validation's check counts. */
function isShortBaseBuildToken(token: string): boolean {
  return Array.from(token).length < SECRET_MIN_LENGTH
}

/**
 * The base build's prerequisites, for a missing base, in
 * order, the first failure ending the checks: `ARG AD_VERSION`; then
 * `CSCB_AD_SRC_DIR`; its tag `v<AD_VERSION>`; `install.sh` at that tag; then
 * the base-build token, whose found value is recorded in the run state even
 * when it is too short. Writes nothing and fetches nothing.
 */
async function checkBaseBuildPrerequisites(deps: BaseImageDeps, state: BaseImageRunState, image: string): Promise<{ readonly ok: true; readonly token: string | null } | { readonly ok: false; readonly reason: string }> {
  const baseText = readFileText(join(deps.worktreeRoot, BASE_DOCKERFILE_PATH))
  const adVersion = baseText.kind === 'text' ? adVersionAsStepReads(baseText.text) : ''
  if (adVersion === '') return { ok: false, reason: adVersionMissingReason(image, baseText.kind === 'unreadable' ? baseText.error : null) }
  const adTag = `${AD_TAG_PREFIX}${adVersion}`

  const sourceDir = deps.env[AD_SOURCE_DIR_VARIABLE]
  if (sourceDir === undefined || sourceDir === '') return { ok: false, reason: adSourceDirUnsetReason(image, adTag) }

  // Step 4 reads the release checkout even when step 12 will stage a kit.
  const inputs = checkBuildInputs(deps.env, deps.worktreeRoot, sourceDir)
  if (!inputs.ok) return inputs
  const tag = await runReadOnlyGit(deps, adTagCheckArgs(sourceDir, adTag))
  if (tag.exitCode !== 0) return { ok: false, reason: adTagMissingReason(image, sourceDir, adTag, lastTextLine(tag.stderr)) }

  const script = await runReadOnlyGit(deps, adInstallScriptReadArgs(sourceDir, adTag))
  if (script.exitCode !== 0) return { ok: false, reason: adInstallScriptUnreadableReason(image, sourceDir, adTag, lastTextLine(script.stderr)) }

  const token = await lookUpBaseBuildToken(deps.spawn, deps.env, deps.worktreeRoot)
  state.baseBuildToken = token
  if (token !== null && isShortBaseBuildToken(token)) return { ok: false, reason: baseBuildTokenBadReason(image) }
  return { ok: true, token }
}

export function adLatestRefusalReason(error: AdCheckError): string {
  const recovery = adBaseReadFailureReason(error) ?? adCredentialFailureReason(error.code) ?? 'update and commit pins or restore lookup access, rebuild the base and rerun /ci/prepare'
  return `pinned agent-director release: ${formatAdCheckError(error)}; ${recovery}`
}
function readAdPins(root: string) {
  try { return parseAdPins({ dockerfile: readRunnerBytes(join(root, 'docker/Dockerfile.test.base')).toString(), packageJson: readRunnerBytes(join(root, 'package.json')).toString(), lockfile: readRunnerBytes(join(root, 'bun.lock')).toString() }) }
  catch { return { ok: false as const, error: { code: 'PINS_UNREADABLE' as const, source: 'pins' as const } } }
}
async function validateAdBase(deps: BaseImageDeps, imageId: string, pins: AdPins, image: string): Promise<AdCheckError | undefined> {
  try {
    const read = await deps.readAdBaseRecord(imageId)
    if (!read.ok) return read.error.code === 'BASE_RECORD_READ_FAILED' && read.error.source === 'base' && read.error.access !== 'signed-in'
      ? createAdBaseReadError({ operation: 'record-read', cause: 'base record reader returned no failure detail', ...read.error.baseRead, image }) : read.error
    const compared = compareBaseAdRecord(pins, read.bytes)
    return compared.ok ? undefined : compared.error
  } catch (cause) { return createAdBaseReadError({ image, operation: 'record-read', cause }) }
}
/**
 * Step 4 first confirms the pinned agent-director release, looking up a credential only on refused
 * anonymous GitHub access. It then inspects and validates the base, recording
 * its state and the clock moment when missing. A missing base checks its
 * prerequisites separately and retains its own base-build token.
 */
export async function checkBaseImage(deps: BaseImageDeps, state: BaseImageRunState): Promise<BaseImageStage> {
  const refused = (reason: string): BaseImageStage => ({ ok: false, refusal: buildRefusal(null, reason) })
  const adFailed = (error: AdCheckError): BaseImageStage => ({ ok: false, refusal: buildRefusal(null, adLatestRefusalReason(error)), adFailure: error })
  const pins = readAdPins(deps.worktreeRoot)
  if (!pins.ok) return adFailed(pins.error)
  const latest = await checkLatestAd(pins.value, { fetchAd: deps.fetchAd, clock: deps.clock,
    getGitHubCredential: async remainingMs => {
      const credential = await lookUpBaseBuildToken(deps.spawn, deps.env, deps.worktreeRoot, { timeoutMs: remainingMs, clock: deps.clock })
      state.latestCheckCredential = credential !== null && !isShortBaseBuildToken(credential) ? credential : null
      return credential
    },
  })
  if (!latest.ok) return adFailed(latest.error)
  const name = readBaseImageName(deps.worktreeRoot)
  if (!name.ok) return refused(name.reason)
  const image = name.name

  const found = await inspectImage(baseImageDockerContext(deps), image)
  if (!found.ok) return refused(baseImageCheckFailedReason(image, found.error))
  if (found.value !== null) {
    const error = await validateAdBase(deps, found.value.id, pins.value, image)
    if (error) return adFailed(error)
    const check: BaseImageCheck = { kind: 'present', image }
    state.baseImage = check
    return { ok: true, check, baseBuildToken: null, secrets: secretCredentialSet(deps.env, { latestCheckCredential: state.latestCheckCredential }) }
  }
  const check: BaseImageCheck = { kind: 'missing', image, missingAtMs: deps.clock.now() }
  state.baseImage = check

  const prerequisites = await checkBaseBuildPrerequisites(deps, state, image)
  if (!prerequisites.ok) return refused(prerequisites.reason)
  return { ok: true, check, baseBuildToken: prerequisites.token, secrets: secretCredentialSet(deps.env, { baseBuildToken: prerequisites.token, latestCheckCredential: state.latestCheckCredential }) }
}

// Step 5: the package.

/** `npm pack --ignore-scripts --pack-destination <dir>`: the package packed into `dir`, its lifecycle scripts skipped. */
export function npmPackArgs(destination: string): string[] {
  return [NPM_PROGRAM, 'pack', '--ignore-scripts', '--pack-destination', destination]
}

/** The run's `package/` directory. */
export function packageDirPath(runDir: string): string {
  return join(runDir, PACKAGE_DIR_NAME)
}

/** The reason of a `package/` that could not be made. */
export function packageDirFailedReason(path: string, error: string): string {
  return `packing failed: creating ${shownArgument(path)} failed: ${error}`
}

/** The reason of an `npm pack` that exited non-zero; `error` is its last error line, when it gave one. */
export function npmPackFailedReason(exitCode: number, error: string | null): string {
  return `npm pack failed (exit ${exitCode}): ${error ?? 'no error output'}: run npm install in the worktree, then run /ci again`
}

/** The reason of an `npm pack` whose output named no tarball it wrote into `package/`. */
export function npmPackNoTarballReason(packageDir: string): string {
  return `npm pack failed: its output named no tarball that it wrote into ${shownArgument(packageDir)}`
}

/** The reason of a tarball that could not be made read-only or hashed. */
export function packageTarballFailedReason(path: string, error: string): string {
  return `packing failed: making ${shownArgument(path)} read-only and hashing it failed: ${error}`
}

/** A packed tarball. */
export interface PackedPackage {
  /** Its path, in `package/` of the run directory. */
  readonly tarballPath: string
  /** The SHA-256 of its bytes, 64 lowercase hex. */
  readonly packageSha256: string
}

/** Step 5's outcome: the packed tarball, or the refusal it gives. */
export type PackageStage =
  | {
      readonly ok: true
      readonly packed: PackedPackage
    }
  | {
      readonly ok: false
      /** No kind; one reason naming the failure. */
      readonly refusal: Refusal
    }

/** What step 5 acts through. */
export type PackageDeps = Pick<RunnerDeps, 'spawn' | 'env' | 'worktreeRoot' | 'clock' | 'retainedPackage'>

/** The run-state fields step 5 records. */
export type PackageRunState = Pick<RunState, 'packingStartedAtMs' | 'tarballPath' | 'packageSha256' | 'checkTarball'>

/**
 * Step 5 of the run sequence: records the clock moment
 * packing starts (`state.packingStartedAtMs`, the build time's start), makes
 * `package/` in `runDir` (0700, exclusively), runs `npm pack` through the
 * spawn dependency in the worktree with the runner's environment, writing
 * into `package/`, takes the tarball's name from its own output, makes the
 * tarball 0444 and records its path and SHA-256 (`state.tarballPath`,
 * `state.packageSha256`). Any failure is a refusal with no kind, naming it,
 * and leaves no `packageSha256`. Writes nothing into the worktree. Never throws.
 */
export async function packPackage(deps: PackageDeps, runDir: string, state: PackageRunState): Promise<PackageStage> {
  const refused = (reason: string): PackageStage => ({ ok: false, refusal: buildRefusal(null, reason) })
  const packageDir = packageDirPath(runDir)
  const inputs = checkBuildInputs(deps.env, deps.worktreeRoot, runDir, packageDir)
  if (!inputs.ok) return refused(inputs.reason)
  state.packingStartedAtMs = deps.clock.now()
  let parent
  try {
    mkdirSync(packageDir, { mode: PACKAGE_DIR_MODE })
    parent = packDirectory(packageDir)
  } catch (err) {
    return refused(packageDirFailedReason(packageDir, dependencyErrorText(err)))
  }

  let packed: SpawnResult
  try {
    if (deps.retainedPackage) {
      const retained = retainedPack(deps.retainedPackage.path, deps.retainedPackage.sha256)
      const name = basename(retained.path)
      retained.check()
      writeFileSync(join(packageDir, name), readFileSync(retained.path), { flag: 'wx', mode: PACKAGE_TARBALL_MODE })
      retained.check()
      const copied = retainedPack(join(packageDir, name), retained.sha256)
      copied.check()
      packed = { exitCode: 0, stdout: new TextEncoder().encode(name + '\n'), stderr: '' }
    } else packed = await deps.spawn({ argv: npmPackArgs(packageDir), env: childEnvironment(deps.env), cwd: deps.worktreeRoot, ownProcessGroup: false }).result
  } catch (err) {
    packed = { exitCode: SPAWN_FAILED_EXIT_STATUS, stdout: new Uint8Array(0), stderr: `could not start ${NPM_PROGRAM}: ${dependencyErrorText(err)}` }
  }
  if (packed.exitCode !== 0) return refused(npmPackFailedReason(packed.exitCode, lastTextLine(packed.stderr)))
  const name = packedTarballName(new TextDecoder('utf-8', { ignoreBOM: true }).decode(packed.stdout))
  if (name === null) return refused(npmPackNoTarballReason(packageDir))
  const tarballPath = join(packageDir, name)
  let packageSha256: string
  const packedInputs = checkBuildInputs(deps.env, deps.worktreeRoot, tarballPath)
  if (!packedInputs.ok) return refused(packedInputs.reason)
  try {
    const original = withPackedTarball(packageDir, parent, name, fd => {
      fchmodSync(fd, PACKAGE_TARBALL_MODE)
      return { digest: createPackageHash('sha256').update(readFileSync(fd)).digest('hex'), stat: statScannedFile(fd) }
    })
    packageSha256 = original.digest
    state.checkTarball = path => withPackedTarball(packageDir, parent, name, (_, st) => {
      if (path !== tarballPath || st.dev !== original.stat.dev || st.ino !== original.stat.ino ||
          st.ctimeMs !== original.stat.ctimeMs || st.size !== original.stat.size) throw new Error(UNSAFE_ENTRY_REASON)
    })
  } catch { return refused(npmPackNoTarballReason(packageDir)) }
  state.tarballPath = tarballPath
  state.packageSha256 = packageSha256
  return { ok: true, packed: { tarballPath, packageSha256 } }
}

// Step 12: the re-check and the base-build step.

/** `bash <worktree root>/scripts/ci-base-build.sh`: the base-build step's argument list. */
export function baseBuildStepArgs(worktreeRoot: string): string[] {
  return [BASE_BUILD_STEP_SHELL, join(worktreeRoot, BASE_BUILD_STEP_PATH)]
}

/** `FAIL: image build: base image build failed (exit <code>)`; result rendering's `imageBuildFailure` classes it `image-build`. */
export function baseImageBuildFailedLine(exitCode: number): string {
  return `${FAIL_PREFIX}image build: base image build failed (exit ${exitCode})`
}

/** The runner-log line of a base-build step that could not be started; its exit status is then `SPAWN_FAILED_EXIT_STATUS`. */
export function baseBuildStepNotStartedLine(why: string): string {
  return `base-build step: ${BASE_BUILD_STEP_PATH} could not be started: ${dockerOneLine(why)}`
}

/** The runner-log line of a base the re-check found present: another run built it meanwhile, and it is used as it is. */
export function baseBuiltMeanwhileLine(image: string): string {
  return `base-build step: the base image ${shownArgument(image)} is present now, built meanwhile: the step does not run`
}

/** The runner-log line of a re-check that failed: the step runs, and its own build answers for the base. */
export function baseRecheckFailedLine(image: string, error: string): string {
  return `base-build step: checking again whether the base image ${shownArgument(image)} exists failed: ${error}: the step runs`
}

/** How the base-build step ended. */
export interface BaseBuildStepExit {
  /** Its exit status: 128 + the signal's number when a signal ended it; `SPAWN_FAILED_EXIT_STATUS` when it could not be started. */
  readonly exitCode: number
  /** Whether `end()` was called before it settled. */
  readonly endedByHandle: boolean
}

/** The base-build step, started in a process group of its own. */
export interface BaseBuildStep {
  /** Its PID; null when it could not be started. */
  readonly pid: number | null
  /** Its process group; null when it could not be started. */
  readonly processGroup: number | null
  /** Ends it: SIGKILL to its whole process group, so its `docker build` ends with it. Once it has settled it signals nothing and answers `no-such-process`, so a reused group ID is never signalled. */
  end(): SignalOutcome
  /** Settles once it has ended; never rejects. */
  readonly result: Promise<BaseBuildStepExit>
}

/** The base-build step's run on the clock. */
export interface BaseBuildRun {
  /** The clock moment before its spawn. */
  readonly startedAtMs: number
  /** The clock moment it settled; null while it runs. */
  readonly endedAtMs: number | null
}

/** Why step 12 did not run the base-build step. */
export type BaseBuildSkip = 'present-at-step-4' | 'present-at-recheck' | 'stop-recorded'

/** Step 12's base-build outcome. */
export type BaseBuildStage =
  | {
      /** The step did not run: no base-build run, its time 0. */
      readonly kind: 'not-run'
      readonly why: BaseBuildSkip
    }
  | {
      readonly kind: 'built'
      readonly run: BaseBuildRun
    }
  | {
      /** A non-zero exit no stop caused. */
      readonly kind: 'failed'
      readonly run: BaseBuildRun
      readonly exitCode: number
      /** `imageBuildFailure(baseImageBuildFailedLine(exitCode))`. */
      readonly failure: Failure
    }
  | {
      /** A non-zero exit after its handle ended it, or while the stop record was set: no image build failure. */
      readonly kind: 'stopped'
      readonly run: BaseBuildRun
      readonly exitCode: number
    }

/** What step 12's base build acts through. */
export type BaseBuildDeps = BaseImageDeps & Pick<RunnerDeps, 'sendSignal'>

/** The run-state fields step 12's base build reads and records. */
export type BaseBuildRunState = Pick<RunState, 'firstStop' | 'baseImage' | 'baseBuildStep' | 'baseBuildRun'>

/** Writes one line to the runner log; a log that throws loses that line only. */
function logBaseBuildLine(log: RunnerLogSink, line: string): void {
  try {
    log(line)
  } catch {
    // The log's own failure loses this line only; the step goes on.
  }
}

/**
 * Starts the base-build step: `bash
 * scripts/ci-base-build.sh` in a process group of its own, in the worktree,
 * with the runner's environment; each line of its standard output and error
 * goes to `log` as it arrives (a log that throws loses that line only). A step
 * that cannot be started settles at once with `SPAWN_FAILED_EXIT_STATUS`, why
 * written to `log`.
 */
export function startBaseBuildStep(deps: BaseBuildDeps, log: RunnerLogSink): BaseBuildStep {
  const notStarted = (why: string): BaseBuildStep => {
    logBaseBuildLine(log, baseBuildStepNotStartedLine(why))
    return { pid: null, processGroup: null, end: () => 'no-such-process', result: Promise.resolve({ exitCode: SPAWN_FAILED_EXIT_STATUS, endedByHandle: false }) }
  }
  const inputs = checkBuildInputs(deps.env, deps.worktreeRoot)
  if (!inputs.ok) return notStarted(inputs.reason)
  let child: SpawnedChild
  try {
    child = deps.spawn({
      argv: baseBuildStepArgs(deps.worktreeRoot),
      env: childEnvironment(deps.env),
      cwd: deps.worktreeRoot,
      ownProcessGroup: true,
      onOutputLine: (line) => logBaseBuildLine(log, line),
    })
  } catch (err) {
    return notStarted(dependencyErrorText(err))
  }
  if (child.pid === null) {
    const result = child.result.then(
      (done): BaseBuildStepExit => {
        logBaseBuildLine(log, baseBuildStepNotStartedLine(done.stderr))
        return { exitCode: done.exitCode, endedByHandle: false }
      },
      (err: unknown): BaseBuildStepExit => {
        logBaseBuildLine(log, baseBuildStepNotStartedLine(dependencyErrorText(err)))
        return { exitCode: SPAWN_FAILED_EXIT_STATUS, endedByHandle: false }
      },
    )
    return { pid: null, processGroup: null, end: () => 'no-such-process', result }
  }
  const processGroup = child.processGroup
  let settled = false
  let endedByHandle = false
  const end = (): SignalOutcome => {
    if (settled) return 'no-such-process'
    endedByHandle = true
    return processGroup === null ? 'no-such-process' : deps.sendSignal({ kind: 'group', processGroup }, 'SIGKILL')
  }
  const result = child.result.then(
    (done): BaseBuildStepExit => {
      settled = true
      return { exitCode: done.exitCode, endedByHandle }
    },
    (): BaseBuildStepExit => {
      settled = true
      return { exitCode: SPAWN_FAILED_EXIT_STATUS, endedByHandle }
    },
  )
  return { pid: child.pid, processGroup, end, result }
}

/**
 * Step 12's base build. When step 4 found the
 * base present it checks nothing and runs nothing. When step 4 found it
 * missing it queries its existence once more: present now (another run built
 * it), the step does not run and the base is used as it is; still missing, or
 * a re-check that failed (logged), it starts the step, unless the run's stop
 * record is set by then. While the step runs its handle is
 * `state.baseBuildStep`, for stop path, and `state.baseBuildRun` holds
 * its start; once it ends the handle is cleared and its end recorded. Exit 0
 * is `built`; another exit is `stopped` when the handle ended it or the stop
 * record is set as it ends, else `failed` with
 * `FAIL: image build: base image build failed (exit <code>)` as an
 * `image-build` failure. Throws only when step 4 recorded no outcome.
 */
export async function runBaseBuild(deps: BaseBuildDeps, state: BaseBuildRunState, log: RunnerLogSink): Promise<BaseBuildStage> {
  const base = state.baseImage
  if (base === null) throw new Error('runBaseBuild: step 4 recorded no base-image outcome')
  if (base.kind === 'present') return { kind: 'not-run', why: 'present-at-step-4' }

  const validationFailure = (error: AdCheckError): BaseBuildStage => ({ kind: 'failed', run: { startedAtMs: deps.clock.now(), endedAtMs: deps.clock.now() }, exitCode: 1, failure: imageBuildFailure(`${FAIL_PREFIX}${adLatestRefusalReason(error)}`) })
  const pins = readAdPins(deps.worktreeRoot)
  if (!pins.ok) return validationFailure(pins.error)
  const again = await inspectImage(baseImageDockerContext(deps), base.image)
  if (again.ok && again.value !== null) {
    const error = await validateAdBase(deps, again.value.id, pins.value, base.image)
    if (error) return validationFailure(error)
    logBaseBuildLine(log, baseBuiltMeanwhileLine(base.image))
    return { kind: 'not-run', why: 'present-at-recheck' }
  }
  if (!again.ok) logBaseBuildLine(log, baseRecheckFailedLine(base.image, again.error))
  if (state.firstStop !== null) return { kind: 'not-run', why: 'stop-recorded' }

  const startedAtMs = deps.clock.now()
  state.baseBuildRun = { startedAtMs, endedAtMs: null }
  const step = startBaseBuildStep(deps, log)
  state.baseBuildStep = step
  const exit = await step.result
  if (state.baseBuildStep === step) state.baseBuildStep = null
  const run: BaseBuildRun = { startedAtMs, endedAtMs: deps.clock.now() }
  state.baseBuildRun = run

  if (exit.exitCode === 0) {
    const built = await inspectImage(baseImageDockerContext(deps), base.image)
    if (!built.ok) return validationFailure(createAdBaseReadError({ image: base.image, operation: 'image-inspect', cause: built.error, exitCode: built.exitCode ?? undefined }))
    if (!built.value) return validationFailure(createAdBaseReadError({ image: base.image, operation: 'image-inspect', reason: 'image-absent', cause: 'docker image inspect returned no image' }))
    const error = await validateAdBase(deps, built.value.id, pins.value, base.image)
    if (error) return validationFailure(error)
    return { kind: 'built', run }
  }
  if (exit.endedByHandle || state.firstStop !== null) return { kind: 'stopped', run, exitCode: exit.exitCode }
  return { kind: 'failed', run, exitCode: exit.exitCode, failure: imageBuildFailure(baseImageBuildFailedLine(exit.exitCode)) }
}

// --- 12/ : the test image's build and pin, the drift and retag images, the tag move ---
//
// The run's own images. Every build goes through
// docker layer (section 6): in a process group of its own, its
// output lines to the runner log, its image ID taken from its own output and
// never from a tag lookup or an image listing. Nothing is written into the run
// directory or the worktree. Each step replaces the run's
// image-state record (`RunState.images`) whole as it starts and as it ends, and
// a running build is `RunState.imageBuildInProgress`, which stop path
// ends (`end()`, SIGKILL to its group) after it records the stop. A step never
// starts a build once the stop record (`RunState.firstStop`) is set.
//
// The tag rule, for cleanup (`ImageState.tagsMade`). A role's tag counts
// as made, and cleanup removes it by its name, when its build:
// - was built (exit 0, with the ID its output reported);
// - exited 0 with no readable ID: Docker tagged it, though the role's outcome
//   is a failed build (exit 0);
// - was ended by a stop, or ended while the stop record was set: it may have
//   tagged before the SIGKILL;
// - is a drift or retag build whose after-check failed: built and tagged, its
//   ID not used.
// A build that failed on its own (a non-zero exit, no stop recorded), one
// whose spawn failed, and one never started (its before-check failed, or a
// stop came first) made no tag. `ImageState.buildsStarted` is true for each
// role whose build was spawned: a run that spawned none lists and prunes
// nothing.
//
// Hand-offs. The test build's failure comes back as an `image-build` failure
// ( `imageBuildFailure`). A drift or retag build's outcome is a
// `BuildOutcome`, recorded in `ImageState.builds` and returned: passes it to
// `noteDriftBuild` / `noteRetagBuild`, which write the reason. The tag
// move returns a `TagMoveOutcome` for `noteTagMove`. This section writes
// no reason text of its own.

/** A role's outcome while its build has not been started. */
const NOT_BUILT: BuildOutcome = { kind: 'not-built' }

/** The fault each fault image serves. */
const FAULT_IMAGE_FAULT_KINDS: Readonly<Record<FaultLabelValue, FaultKind>> = { drift: 'image-drift', retag: 'retag' }

/** What image preparation's image steps act through. */
export interface RunImagesContext {
  readonly adCandidateDist?: string
  /** The docker context; its `cwd` is the worktree root, the test build's context, against which `TEST_DOCKERFILE_PATH` is read. */
  readonly docker: DockerContext
  /** `RunnerDeps.sendSignal`: each build's `end()` signals its group through it. */
  readonly sendSignal: DockerSignalSender
  /** The run's owner, `<RUN_ID>-<PID>`: its owner label and its run-private tags. */
  readonly owner: Owner
  /** The clock: the moment the pinned ID becomes known. */
  readonly clock: RunnerClock
  /** The runner log: build output, a tag check's mismatch, a tag move's failure. */
  readonly log: RunnerLogSink
}

/** The run's image-state record before anything is built. the run lifecycle puts it in `RunState.images` when it makes the run state. */
export function initialImageState(): ImageState {
  return {
    pinnedId: null,
    driftId: null,
    retagId: null,
    builds: { test: NOT_BUILT, drift: NOT_BUILT, retag: NOT_BUILT },
    retagMoved: false,
    pinnedAtMs: null,
    buildsStarted: { test: false, drift: false, retag: false },
    tagsMade: { test: false, drift: false, retag: false },
  }
}

/** The test image build's failure line; result rendering's `imageBuildFailure` classes it `image-build`. */
export function testImageBuildFailedLine(exitCode: number): string {
  return `${FAIL_PREFIX}image build: test image build failed (exit ${exitCode})`
}

/** What a build's end means for its role: its outcome, and whether it made its tag (the tag rule above). */
export interface RoleBuildEnd {
  readonly outcome: BuildOutcome
  readonly tagMade: boolean
}

/**
 * A build's result as its role's outcome.
 * `spawned`: its process was started (`ImageBuild.pid` not null). `stopped`:
 * the stop record is set as it ends.
 * - built: `built`, with its ID; tag made.
 * - ended through its handle, or failed while `stopped`: `stopped` (no image
 *   build failure, no reason); tag made when spawned.
 * - exit 0 with no readable ID: `failed` with exit 0; tag made.
 * - nothing spawned (exit status null): `failed` with `SPAWN_FAILED_EXIT_STATUS`; no tag.
 * - any other exit: `failed` with it; no tag.
 */
export function imageBuildEnd(result: ImageBuildResult, spawned: boolean, stopped: boolean): RoleBuildEnd {
  if (result.kind === 'built') return { outcome: { kind: 'built', imageId: result.imageId }, tagMade: true }
  if (result.kind === 'ended' || stopped) return { outcome: { kind: 'stopped' }, tagMade: spawned }
  if (result.exitCode === null) return { outcome: { kind: 'failed', exitCode: SPAWN_FAILED_EXIT_STATUS }, tagMade: false }
  return { outcome: { kind: 'failed', exitCode: result.exitCode }, tagMade: result.exitCode === 0 }
}

/** Writes one line to the runner log; a log that throws loses that line only. */
function logImageLine(log: RunnerLogSink, line: string): void {
  try {
    log(line)
  } catch {
    // The log's own failure loses this line only; the step goes on.
  }
}

/** The record with one role's build outcome and tag flag replaced; a drift or retag role's ID is its built ID, else null. */
function withRoleBuildEnd(images: ImageState, role: RunTagRole, end: RoleBuildEnd): ImageState {
  const imageId = end.outcome.kind === 'built' ? end.outcome.imageId : null
  return {
    ...images,
    ...(role === 'drift' ? { driftId: imageId } : role === 'retag' ? { retagId: imageId } : {}),
    builds: { ...images.builds, [role]: end.outcome },
    tagsMade: { ...images.tagsMade, [role]: end.tagMade },
  }
}

/** Runs one started build to its end: the role marked started when it was spawned, the build exposed as in progress meanwhile, its result mapped by `imageBuildEnd` against the stop record as it ends. */
async function awaitRoleBuild(state: RunState, role: RunTagRole, build: ImageBuild): Promise<RoleBuildEnd> {
  const spawned = build.pid !== null
  if (spawned) state.images = { ...state.images, buildsStarted: { ...state.images.buildsStarted, [role]: true } }
  state.imageBuildInProgress = build
  const result = await build.result
  if (state.imageBuildInProgress === build) state.imageBuildInProgress = null
  return imageBuildEnd(result, spawned, state.firstStop !== null)
}

/** The test build's report: its outcome, and its failure for the verdict. */
export interface TestImageBuildReport {
  readonly outcome: BuildOutcome
  /** `imageBuildFailure(testImageBuildFailedLine(code))` for a `failed` outcome; null when built, stopped or not started. */
  readonly failure: Failure | null
}

/**
 * Builds the test image once: from `docker/Dockerfile.test`
 * with the worktree as context, labelled exactly `cscb-ci-owner=<RUN_ID>-<PID>`,
 * tagged only `cscb-ci-run:<RUN_ID>-<PID>-test`. On success the pinned ID is
 * the ID the build reported, recorded with the clock's moment. A failure the
 * stop record does not cover is `FAIL: image build: test image build failed
 * (exit <code>)`; exit 0 with no readable ID is one too, with exit 0. Once a
 * stop is recorded it starts nothing and answers `not-built`.
 */
export async function buildTestImage(context: RunImagesContext, state: RunState): Promise<TestImageBuildReport> {
  if (state.firstStop !== null) return { outcome: NOT_BUILT, failure: null }
  const { docker, sendSignal, owner, clock, log } = context
  const inputs = checkBuildInputs(docker.env, docker.cwd, context.adCandidateDist)
  if (!inputs.ok) return { outcome: NOT_BUILT, failure: imageBuildFailure(`FAIL: image build: ${inputs.reason}`) }
  const build = startTestImageBuild(
    docker,
    sendSignal,
    { dockerfilePath: context.adCandidateDist ? 'docker/Dockerfile.test.candidate' : TEST_DOCKERFILE_PATH,
      adCandidateDist: context.adCandidateDist, contextDir: docker.cwd,
      labels: { [OWNER_LABEL]: formatOwner(owner) }, tag: formatRunTag(owner, 'test') },
    log,
  )
  const end = await awaitRoleBuild(state, 'test', build)
  const pinned = end.outcome.kind === 'built' ? { pinnedId: end.outcome.imageId, pinnedAtMs: clock.now() } : {}
  state.images = { ...withRoleBuildEnd(state.images, 'test', end), ...pinned }
  const failure = end.outcome.kind === 'failed' ? imageBuildFailure(testImageBuildFailedLine(end.outcome.exitCode)) : null
  return { outcome: end.outcome, failure }
}

/** When a derived build's check of the `-test` tag is made. */
export type TestTagCheckMoment = 'before' | 'after'

/** What the run's `-test` tag was found to name at a check. */
export type TestTagReading =
  | {
      readonly kind: 'image'
      readonly imageId: string
    }
  | {
      readonly kind: 'missing'
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }

/**
 * The runner-log line of a drift or retag build's failed check of the run's
 * `-test` tag: the tag, what it named (or why it could not be read), the
 * pinned ID it should name, and what follows: before the build, the build is
 * not started; after it, its image is not used. The role's outcome is a failed
 * build with `FAILURE_EXIT_STATUS`, a check having no exit status of its own.
 */
export function testTagCheckFailedLine(role: FaultLabelValue, moment: TestTagCheckMoment, tag: string, pinnedId: string, reading: TestTagReading): string {
  const consequence = moment === 'before' ? 'the build is not started' : 'its image is not used'
  const found =
    reading.kind === 'image'
      ? `${tag} named ${reading.imageId} ${moment} the build`
      : reading.kind === 'missing'
        ? `${tag} named no image ${moment} the build`
        : `${tag} could not be read ${moment} the build (${reading.error})`
  return `${role} image build: ${found}, not the pinned image ${pinnedId}: ${consequence}`
}

/** Reads the run's `-test` tag: true when it names the pinned ID; otherwise writes the check's line and answers false. */
async function testTagNamesPinnedId(context: RunImagesContext, role: FaultLabelValue, moment: TestTagCheckMoment, pinnedId: string): Promise<boolean> {
  const tag = formatRunTag(context.owner, 'test')
  const read = await inspectImage(context.docker, tag)
  if (read.ok && read.value?.id === pinnedId) return true
  const reading: TestTagReading = !read.ok
    ? { kind: 'unreadable', error: read.error }
    : read.value === null
      ? { kind: 'missing' }
      : { kind: 'image', imageId: read.value.id }
  logImageLine(context.log, testTagCheckFailedLine(role, moment, tag, pinnedId, reading))
  return false
}

/** Records a fault image's end and answers its outcome. */
function recordFaultImage(state: RunState, role: FaultLabelValue, end: RoleBuildEnd): BuildOutcome {
  state.images = withRoleBuildEnd(state.images, role, end)
  return end.outcome
}

/**
 * Builds one fault image: the drift image (`cscb-ci-fault=drift`,
 * tagged `-drift`) or the retag image (`cscb-ci-fault=retag`, tagged `-retag`),
 * each keeping the owner label. BuildKit does not accept `FROM sha256:<id>`,
 * so it builds FROM the run's `-test` tag, and reads that tag before and after
 * the build (`inspectImage`): it must name the pinned ID both times.
 * - Before: a failed read, a missing tag or another ID starts no build; the
 *   outcome is `failed` with `FAILURE_EXIT_STATUS` and no tag made.
 * - After: a failed read or another ID makes the outcome `failed` with
 *   `FAILURE_EXIT_STATUS`; the built ID is not recorded (shard k then starts
 *   from the pinned ID), and the tag counts as made.
 * Each failed check writes one runner-log line (`testTagCheckFailedLine`). A
 * failure while the stop record is set is `stopped`. Without a pinned ID, or
 * once a stop is recorded, it starts nothing and answers `not-built`. The
 * outcome is recorded in `ImageState.builds` and, when built, `driftId` or
 * `retagId`; hands it to controller.
 */
export async function buildFaultImage(context: RunImagesContext, state: RunState, role: FaultLabelValue): Promise<BuildOutcome> {
  const pinnedId = state.images.pinnedId
  if (pinnedId === null || state.firstStop !== null) return NOT_BUILT
  const checkFailed: RoleBuildEnd = { outcome: { kind: 'failed', exitCode: FAILURE_EXIT_STATUS }, tagMade: false }
  const before = await testTagNamesPinnedId(context, role, 'before', pinnedId)
  if (state.firstStop !== null) return NOT_BUILT
  if (!before) return recordFaultImage(state, role, checkFailed)
  const { docker, sendSignal, owner, log } = context
  const build = startDerivedImageBuild(
    docker,
    sendSignal,
    { from: formatRunTag(owner, 'test'), labels: { [OWNER_LABEL]: formatOwner(owner), [FAULT_LABEL]: role }, tag: formatRunTag(owner, role) },
    log,
  )
  const end = await awaitRoleBuild(state, role, build)
  if (end.outcome.kind !== 'built') return recordFaultImage(state, role, end)
  const after = await testTagNamesPinnedId(context, role, 'after', pinnedId)
  if (after) return recordFaultImage(state, role, end)
  const outcome: BuildOutcome = state.firstStop !== null ? { kind: 'stopped' } : checkFailed.outcome
  return recordFaultImage(state, role, { outcome, tagMade: true })
}

/** The fault images the normalized faults need: `drift` for any `image-drift:<k>`, `retag` for `retag`, each at most once, drift first. */
export function faultImageRoles(faults: readonly Fault[]): FaultLabelValue[] {
  return FAULT_LABEL_VALUES.filter((role) => faults.some((fault) => fault.kind === FAULT_IMAGE_FAULT_KINDS[role]))
}

/**
 * Builds the fault images the normalized faults need, one after the other,
 * drift first (`faultImageRoles`, `buildFaultImage`); a role not needed is
 * `not-built` and spawns nothing. calls it in step 12 after the read-back
 * and hands `drift` to `noteDriftBuild`, `retag` to `noteRetagBuild`.
 */
export async function buildFaultImages(context: RunImagesContext, state: RunState, faults: readonly Fault[]): Promise<Readonly<Record<FaultLabelValue, BuildOutcome>>> {
  const outcomes: Record<FaultLabelValue, BuildOutcome> = { drift: NOT_BUILT, retag: NOT_BUILT }
  for (const role of faultImageRoles(faults)) outcomes[role] = await buildFaultImage(context, state, role)
  return outcomes
}

/** The image a shard starts from: for the `image-drift` shard, the drift image's ID when its build gave one, else the pinned ID; null before the pin. */
export function shardStartImageId(images: Pick<ImageState, 'pinnedId' | 'driftId'>, driftShard: boolean): string | null {
  return driftShard && images.driftId !== null ? images.driftId : images.pinnedId
}

/** The runner-log line of a failed tag move: the tag, the retag image's ID, the exit status and the error. */
export function tagMoveFailedLogLine(tag: string, retagId: string, exitCode: number, error: string): string {
  return `retag: moving ${tag} to ${retagId} failed (exit ${exitCode}): ${error}`
}

/**
 * Moves the run's `-test` tag to the retag image, which
 * calls once every shard's start has been attempted: one `docker image tag
 * <retag ID> cscb-ci-run:<RUN_ID>-<PID>-test`, and no other tag changes.
 * - No retag image, or a stop recorded: nothing spawned, `not-tried`.
 * - Moved: `ImageState.retagMoved` set, `moved`.
 * - Failed: one runner-log line, `retagMoved` left false, `failed` with its
 *   exit status (`SPAWN_FAILED_EXIT_STATUS` when nothing was spawned).
 * hands the outcome to `noteTagMove`, which records the firing or
 * `tag move failed (exit <code>)`.
 */
export async function moveTestTagToRetagImage(context: RunImagesContext, state: RunState): Promise<TagMoveOutcome> {
  const retagId = state.images.retagId
  if (retagId === null || state.firstStop !== null) return { kind: 'not-tried' }
  const tag = formatRunTag(context.owner, 'test')
  const moved = await tagImage(context.docker, retagId, tag)
  if (moved.ok) {
    state.images = { ...state.images, retagMoved: true }
    return { kind: 'moved' }
  }
  const exitCode = moved.exitCode ?? SPAWN_FAILED_EXIT_STATUS
  logImageLine(context.log, tagMoveFailedLogLine(tag, retagId, exitCode, moved.error))
  return { kind: 'failed', exitCode }
}

// --- 12/ : reading the pinned image back ---
//
// After the test build, the runner reads the script list, every script's
// prerequisite line and the duration table back from the pinned image, and
// schedules from them. Reading starts no container:
// - `readPinnedImage` creates one container, `cscb-ci-<RUN_ID>-<PID>-read`,
//   from the pinned ID with exactly `cscb-ci=1` and the owner label, and
//   never starts it. It copies `/tests` out once, as a tar archive on the
//   child's standard output, and removes the container by name right after.
//   Only then does it read the archive, in memory. `/tests` holds both
//   `integration/` and `ci-durations.tsv`, so a missing table is judged from
//   the archive's entry list, never from docker's error text, and a failed
//   copy is never taken for a missing table. Nothing is written into the run
//   directory or the worktree.
// - `readTarArchive` is the in-memory archive reader (keeps it in
//   this file): POSIX ustar, GNU (long names and links, base-256 numbers) and
//   PAX (`path`, `linkpath`, `size`) headers; regular files, hard links
//   (judged as the regular file they name, as `lstat` judges one),
//   directories, symbolic links (never followed) and every other type.
// - `compareImageWithWorktree` compares the image with validated run,
// through parser (`parsePrerequisiteLines`), its word resolution and
//   its checker (`checkPrerequisiteHeaders`), so the image is read exactly as
//   the worktree was. Its differences come in one stated order, and the first
//   is the refusal's reason.
// - `readBackPinnedImage` is both, the one call makes after the build. On
//   success it hands on `ImageReadBack`: the image's script list (the run's
//   scripts in a full run from here on), and its duration table's text,
// `missing` or `unreadable` ( `DurationTableSource`), which passes
// to scheduling as is.
// - `removeReadContainerIfPresent` is removal at end-of-run step 1 and
// in a refusal's cleanup.
// No function here throws, and none records a refusal: records it and
// performs its cleanup.

/** The image directory `docker/Dockerfile.test` copies the worktree's `tests` to. One copy-out of it holds the scripts and the duration table. */
export const IMAGE_TESTS_DIR = '/tests'
/** The read container's name suffix: `cscb-ci-<RUN_ID>-<PID>-read`. */
export const READ_CONTAINER_NAME_SUFFIX = '-read'
/** The read container's name prefix, before its owner. */
export const READ_CONTAINER_NAME_PREFIX = `${CI_CONTAINER_NAME_PREFIX}-`
/** A tar archive's block size: each header is one block, and each entry's data is padded to whole blocks. */
export const TAR_BLOCK_BYTES = 512

/** The image's scripts directory as reasons name it. `docker/Dockerfile.test` copies `tests` to `/tests`, so it is the worktree path made absolute. */
const IMAGE_INTEGRATION_DIR_TEXT = `/${INTEGRATION_DIR_PATH}`
/** The image's duration table as reasons name it. */
const IMAGE_DURATION_TABLE_TEXT = `/${DURATION_TABLE_PATH}`

/** One header field's place in a tar header block (POSIX ustar; GNU tar shares these places). */
interface TarField {
  readonly offset: number
  readonly length: number
}

const TAR_NAME_FIELD: TarField = { offset: 0, length: 100 }
const TAR_SIZE_FIELD: TarField = { offset: 124, length: 12 }
const TAR_CHECKSUM_FIELD: TarField = { offset: 148, length: 8 }
const TAR_TYPEFLAG_OFFSET = 156
const TAR_LINKNAME_FIELD: TarField = { offset: 157, length: 100 }
const TAR_MAGIC_FIELD: TarField = { offset: 257, length: 6 }
const TAR_PREFIX_FIELD: TarField = { offset: 345, length: 155 }
/** POSIX ustar's magic, `ustar` and a NUL. Only it carries a name prefix: GNU's `ustar ` uses that place for other fields. */
const TAR_USTAR_MAGIC = 'ustar\0'
/** A numeric field whose first byte has this bit set is GNU's base-256 form. */
const TAR_BASE256_FLAG = 0x80
/** In the base-256 form, this bit of the first byte marks a negative number. */
const TAR_BASE256_NEGATIVE = 0x40
/** The first byte's value bits in the base-256 form. */
const TAR_BASE256_FIRST_BYTE_MASK = 0x3f
/** Each further byte of the base-256 form. */
const TAR_BASE256_RADIX = 256
/** The byte the checksum field counts as while the checksum is summed: a space. */
const TAR_CHECKSUM_FILL_BYTE = 0x20
/** A byte above this is negative when the checksum is summed as signed bytes, as old archivers did. */
const TAR_SIGNED_BYTE_MAX = 0x7f

/** Type flags: a regular file (`0`, NUL in old archives, `7` contiguous). */
const TAR_REGULAR_TYPES: readonly string[] = ['0', '\0', '7']
/** Type flags: a directory (`5`, GNU's dump directory `D`). */
const TAR_DIRECTORY_TYPES: readonly string[] = ['5', 'D']
const TAR_HARD_LINK_TYPE = '1'
const TAR_SYMLINK_TYPE = '2'
/** A PAX header for the next entry. */
const TAR_PAX_TYPE = 'x'
/** A PAX global header: it names no entry, and its records are not used. */
const TAR_PAX_GLOBAL_TYPE = 'g'
/** GNU's long name for the next entry. */
const TAR_GNU_LONG_NAME_TYPE = 'L'
/** GNU's long link name for the next entry. */
const TAR_GNU_LONG_LINK_TYPE = 'K'
/** Header types that describe the next entry, or nothing, rather than an entry of their own. */
const TAR_META_TYPES: readonly string[] = [TAR_PAX_TYPE, TAR_PAX_GLOBAL_TYPE, TAR_GNU_LONG_NAME_TYPE, TAR_GNU_LONG_LINK_TYPE]
/** The byte after a PAX record's length: a space. */
const PAX_LENGTH_END_BYTE = 0x20
/** The byte that ends a PAX record: a line feed. */
const PAX_RECORD_END_BYTE = 0x0a
/** A PAX record's length: decimal digits with no leading zero. */
const PAX_LENGTH_PATTERN = /^[1-9][0-9]*$/
/** A PAX `size` value: decimal digits. */
const PAX_SIZE_PATTERN = /^[0-9]+$/
/** An octal numeric field's digits, once its padding is dropped. */
const TAR_OCTAL_PATTERN = /^[0-7]+$/
/** An octal numeric field's padding: spaces and NULs at either end. */
const TAR_OCTAL_PADDING_PATTERN = /^[ \0]+|[ \0]+$/g

/** One entry of a tar archive, read in memory. */
export interface TarEntry {
  /** Its path in the archive, without a leading `/` or `./`, a trailing `/` or empty and `.` segments. */
  readonly name: string
  /** Its kind, judged on the entry itself: a symbolic link is never followed; a hard link is the regular file it names. */
  readonly kind: IntegrationEntryKind
  /** A regular file's content (a hard link's: the file it names); empty for every other kind. */
  readonly content: Uint8Array
}

/** A header block, read. */
interface TarHeader {
  readonly type: string
  readonly name: string
  readonly linkName: string
  readonly size: number
}

/** What the PAX and GNU headers before an entry set for it. */
interface TarOverrides {
  readonly path: string | null
  readonly linkPath: string | null
  readonly size: number | null
}

const NO_TAR_OVERRIDES: TarOverrides = { path: null, linkPath: null, size: null }

/** Bytes decoded as UTF-8, as `readFileSync(path, 'utf-8')` decodes a file: a byte-order mark is kept, an invalid sequence replaced. */
function utf8Text(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
}

/** Bytes up to their first NUL, decoded as UTF-8. */
function nulTerminatedText(bytes: Uint8Array): string {
  const end = bytes.indexOf(0)
  return utf8Text(end < 0 ? bytes : bytes.subarray(0, end))
}

function tarFieldBytes(header: Uint8Array, field: TarField): Uint8Array {
  return header.subarray(field.offset, field.offset + field.length)
}

/**
 * A numeric field: octal digits padded with spaces or NULs (all padding: 0),
 * or GNU's base-256 form for a large value. Null when it is malformed,
 * negative or past 2^53.
 */
function tarFieldNumber(header: Uint8Array, field: TarField): number | null {
  const bytes = tarFieldBytes(header, field)
  if ((bytes[0] & TAR_BASE256_FLAG) !== 0) {
    if ((bytes[0] & TAR_BASE256_NEGATIVE) !== 0) return null
    let value = 0
    for (const [index, byte] of bytes.entries()) value = value * TAR_BASE256_RADIX + (index === 0 ? byte & TAR_BASE256_FIRST_BYTE_MASK : byte)
    return Number.isSafeInteger(value) ? value : null
  }
  const digits = String.fromCharCode(...bytes).replace(TAR_OCTAL_PADDING_PATTERN, '')
  if (digits === '') return 0
  if (!TAR_OCTAL_PATTERN.test(digits)) return null
  const value = parseInt(digits, 8)
  return Number.isSafeInteger(value) ? value : null
}

/** Whether a header's stored checksum matches its bytes, summed as unsigned or as signed bytes, the checksum field counted as spaces. */
function tarChecksumMatches(header: Uint8Array): boolean {
  const stored = tarFieldNumber(header, TAR_CHECKSUM_FIELD)
  if (stored === null) return false
  const fieldEnd = TAR_CHECKSUM_FIELD.offset + TAR_CHECKSUM_FIELD.length
  let unsigned = 0
  let signed = 0
  for (const [index, byte] of header.entries()) {
    const counted = index >= TAR_CHECKSUM_FIELD.offset && index < fieldEnd ? TAR_CHECKSUM_FILL_BYTE : byte
    unsigned += counted
    signed += counted > TAR_SIGNED_BYTE_MAX ? counted - TAR_BASE256_RADIX : counted
  }
  return stored === unsigned || stored === signed
}

/** Reads one header block, which starts at byte `offset` of the archive. */
function readTarHeader(header: Uint8Array, offset: number): DepRead<TarHeader> {
  if (!tarChecksumMatches(header)) return { ok: false, error: `the header at byte ${offset} fails its checksum` }
  const size = tarFieldNumber(header, TAR_SIZE_FIELD)
  if (size === null) return { ok: false, error: `the header at byte ${offset} holds no valid size` }
  const name = nulTerminatedText(tarFieldBytes(header, TAR_NAME_FIELD))
  const magic = String.fromCharCode(...tarFieldBytes(header, TAR_MAGIC_FIELD))
  const prefix = magic === TAR_USTAR_MAGIC ? nulTerminatedText(tarFieldBytes(header, TAR_PREFIX_FIELD)) : ''
  return {
    ok: true,
    value: {
      type: String.fromCharCode(header[TAR_TYPEFLAG_OFFSET]),
      name: prefix === '' ? name : `${prefix}/${name}`,
      linkName: nulTerminatedText(tarFieldBytes(header, TAR_LINKNAME_FIELD)),
      size,
    },
  }
}

/** A PAX header's records, `<length> <key>=<value>\n` each, the length counting the whole record in bytes. */
function parsePaxRecords(data: Uint8Array): DepRead<ReadonlyMap<string, string>> {
  const records = new Map<string, string>()
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(PAX_LENGTH_END_BYTE, at)
    const lengthText = space < 0 ? '' : utf8Text(data.subarray(at, space))
    const end = at + Number(lengthText)
    if (!PAX_LENGTH_PATTERN.test(lengthText) || end <= space || end > data.length || data[end - 1] !== PAX_RECORD_END_BYTE) {
      return { ok: false, error: `a PAX header holds a malformed record at byte ${at} of its data` }
    }
    const record = utf8Text(data.subarray(space + 1, end - 1))
    const equals = record.indexOf('=')
    if (equals <= 0) return { ok: false, error: `a PAX header holds a record with no key at byte ${at} of its data` }
    records.set(record.slice(0, equals), record.slice(equals + 1))
    at = end
  }
  return { ok: true, value: records }
}

/** The overrides a PAX header sets for the next entry: its `path`, `linkpath` and `size`. Other records change nothing here. */
function paxOverrides(data: Uint8Array, current: TarOverrides): DepRead<TarOverrides> {
  const records = parsePaxRecords(data)
  if (!records.ok) return records
  const sizeText = records.value.get('size')
  const size = sizeText === undefined ? current.size : Number(sizeText)
  if (sizeText !== undefined && (!PAX_SIZE_PATTERN.test(sizeText) || !Number.isSafeInteger(size))) {
    return { ok: false, error: `a PAX header holds a size that is not a whole number: ${shownArgument(sizeText)}` }
  }
  return {
    ok: true,
    value: { path: records.value.get('path') ?? current.path, linkPath: records.value.get('linkpath') ?? current.linkPath, size },
  }
}

/** An archive path as an entry name: no empty or `.` segment, so `./tests/x`, `/tests/x` and `tests/x/` are all `tests/x`. */
function tarEntryPath(raw: string): string {
  return raw
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
}

/** One entry from its header, its data, and the regular files read so far (a hard link names one of them). */
function tarEntryOf(header: TarHeader, overrides: TarOverrides, data: Uint8Array, regularContent: ReadonlyMap<string, Uint8Array>): DepRead<TarEntry> {
  const rawName = overrides.path ?? header.name
  const name = tarEntryPath(rawName)
  const none = data.subarray(0, 0)
  const regular = TAR_REGULAR_TYPES.includes(header.type)
  if (TAR_DIRECTORY_TYPES.includes(header.type) || (regular && rawName.endsWith('/'))) return { ok: true, value: { name, kind: 'directory', content: none } }
  if (regular) return { ok: true, value: { name, kind: 'regular', content: data } }
  if (header.type === TAR_SYMLINK_TYPE) return { ok: true, value: { name, kind: 'symlink', content: none } }
  if (header.type !== TAR_HARD_LINK_TYPE) return { ok: true, value: { name, kind: 'other', content: none } }
  const linkName = overrides.linkPath ?? header.linkName
  const target = regularContent.get(tarEntryPath(linkName))
  if (target === undefined) {
    return { ok: false, error: `the hard link ${shownArgument(name)} names ${shownArgument(linkName)}, which is no regular file before it in the archive` }
  }
  return { ok: true, value: { name, kind: 'regular', content: target } }
}

/** What one header and its data give: the overrides for the next entry, and the entry it is, if any. */
interface TarStep {
  readonly overrides: TarOverrides
  readonly entry: TarEntry | null
}

/** Takes one header and its data: a PAX or GNU header sets overrides for the next entry; any other header is an entry, and clears them. */
function takeTarHeader(header: TarHeader, data: Uint8Array, overrides: TarOverrides, regularContent: Map<string, Uint8Array>): DepRead<TarStep> {
  if (header.type === TAR_PAX_TYPE) {
    const next = paxOverrides(data, overrides)
    return next.ok ? { ok: true, value: { overrides: next.value, entry: null } } : next
  }
  if (header.type === TAR_PAX_GLOBAL_TYPE) return { ok: true, value: { overrides, entry: null } }
  if (header.type === TAR_GNU_LONG_NAME_TYPE) return { ok: true, value: { overrides: { ...overrides, path: nulTerminatedText(data) }, entry: null } }
  if (header.type === TAR_GNU_LONG_LINK_TYPE) return { ok: true, value: { overrides: { ...overrides, linkPath: nulTerminatedText(data) }, entry: null } }
  const entry = tarEntryOf(header, overrides, data, regularContent)
  if (!entry.ok) return entry
  if (entry.value.kind === 'regular') regularContent.set(entry.value.name, entry.value.content)
  else regularContent.delete(entry.value.name)
  return { ok: true, value: { overrides: NO_TAR_OVERRIDES, entry: entry.value } }
}

/**
 * Reads a tar archive in memory, as `docker container cp <container>:<path> -`
 * writes one (Go's archive/tar: ustar, PAX or GNU headers), and answers its
 * entries in archive order, or why it cannot be read, on one line. Every
 * header's checksum is checked. The archive ends at its first all-zero block,
 * or exactly at its last entry's padded data; a header or data that runs past
 * the end, a bad number, a malformed PAX record and a hard link naming no
 * regular file before it are failures. Entry contents are views into
 * `archive`, never copied, and nothing is written anywhere.
 */
export function readTarArchive(archive: Uint8Array): DepRead<readonly TarEntry[]> {
  const entries: TarEntry[] = []
  const regularContent = new Map<string, Uint8Array>()
  let overrides = NO_TAR_OVERRIDES
  for (let offset = 0; offset < archive.length; ) {
    if (offset + TAR_BLOCK_BYTES > archive.length) return { ok: false, error: `it ends inside the header block at byte ${offset}` }
    const block = archive.subarray(offset, offset + TAR_BLOCK_BYTES)
    if (block.every((byte) => byte === 0)) return { ok: true, value: entries }
    const header = readTarHeader(block, offset)
    if (!header.ok) return header
    const size = TAR_META_TYPES.includes(header.value.type) ? header.value.size : (overrides.size ?? header.value.size)
    const dataStart = offset + TAR_BLOCK_BYTES
    if (dataStart + size > archive.length) return { ok: false, error: `the data of the entry at byte ${offset} runs past the archive's end` }
    const step = takeTarHeader(header.value, archive.subarray(dataStart, dataStart + size), overrides, regularContent)
    if (!step.ok) return step
    overrides = step.value.overrides
    if (step.value.entry !== null) entries.push(step.value.entry)
    offset = dataStart + Math.ceil(size / TAR_BLOCK_BYTES) * TAR_BLOCK_BYTES
  }
  return { ok: true, value: entries }
}

// The image's contents, from the archive of `/tests`.

/** What the read-back found in the pinned image. */
export interface ImageContents {
  /** Every `test-*.sh` entry directly in the image's `/tests/integration`, with its kind, in bytewise name order: the shape validation's checks take. */
  readonly entries: readonly IntegrationEntry[]
  /** The text of each regular `test-*.sh` entry, by its name, for validation's prerequisite-line parser. */
  readonly scriptTexts: ReadonlyMap<string, string>
  /** The image's duration table as scheduling's scheduling input takes it: its UTF-8 text, missing, or unreadable with why. A missing table is no read-back failure. */
  readonly durationTable: DurationTableSource
}

/** How a reason names an entry's kind. */
const TAR_KIND_TEXT: Readonly<Record<IntegrationEntryKind, string>> = {
  regular: 'a regular file',
  symlink: 'a symbolic link',
  directory: 'a directory',
  other: 'a special file',
}

/** `the archive of /tests could not be read: <error>` */
export function readBackArchiveUnreadableText(error: string): string {
  return `the archive of ${IMAGE_TESTS_DIR} could not be read: ${error}`
}

/** `/tests/integration could not be listed from the archive of /tests: <why>` */
export function readBackIntegrationUnlistableText(why: string): string {
  return `${IMAGE_INTEGRATION_DIR_TEXT} could not be listed from the archive of ${IMAGE_TESTS_DIR}: ${why}`
}

/** `the test image's /tests/ci-durations.tsv is a symbolic link, not a regular file`: the table is unreadable. */
export function imageDurationTableNotRegularText(kind: Exclude<IntegrationEntryKind, 'regular'>): string {
  return `the test image's ${IMAGE_DURATION_TABLE_TEXT} is ${TAR_KIND_TEXT[kind]}, not a regular file`
}

/** Each entry by its name, the last of a repeated name winning, as extracting the archive would leave it. */
function latestTarEntries(entries: readonly TarEntry[]): Map<string, TarEntry> {
  return new Map(entries.map((entry) => [entry.name, entry] as const))
}

/** The names directly in `dir` with their kinds; a name only implied by a deeper entry is a directory. A failure when `dir` cannot be listed: no such directory, or not a directory. */
function tarDirectoryChildren(latest: ReadonlyMap<string, TarEntry>, dir: string): DepRead<Map<string, IntegrationEntryKind>> {
  const own = latest.get(dir)
  if (own !== undefined && own.kind !== 'directory') return { ok: false, error: `it is ${TAR_KIND_TEXT[own.kind]}, not a directory` }
  const prefix = `${dir}/`
  const children = new Map<string, IntegrationEntryKind>()
  for (const [name, entry] of latest) {
    if (!name.startsWith(prefix)) continue
    const rest = name.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash < 0) children.set(rest, entry.kind)
    else if (!children.has(rest.slice(0, slash))) children.set(rest.slice(0, slash), 'directory')
  }
  if (own === undefined && children.size === 0) return { ok: false, error: `the archive holds no ${INTEGRATION_DIR_PATH} directory` }
  return { ok: true, value: children }
}

/** The duration table's entry judged: its text, missing, or unreadable (not a regular file). */
function imageDurationTableOf(latest: ReadonlyMap<string, TarEntry>): DurationTableSource {
  const table = latest.get(DURATION_TABLE_PATH)
  if (table === undefined) return { kind: 'missing' }
  if (table.kind !== 'regular') return { kind: 'unreadable', error: imageDurationTableNotRegularText(table.kind) }
  return { kind: 'text', text: utf8Text(table.content) }
}

/**
 * The image's contents from the archive of `/tests` (whose entries are named
 * `tests/...`): every `test-*.sh` entry of `tests/integration` with its kind,
 * each regular one's text, and the duration table. Fails, on one line, when
 * the archive cannot be read or `tests/integration` cannot be listed from it.
 */
export function imageContentsOf(archive: Uint8Array): DepRead<ImageContents> {
  const read = readTarArchive(archive)
  if (!read.ok) return { ok: false, error: readBackArchiveUnreadableText(read.error) }
  const latest = latestTarEntries(read.value)
  const children = tarDirectoryChildren(latest, INTEGRATION_DIR_PATH)
  if (!children.ok) return { ok: false, error: readBackIntegrationUnlistableText(children.error) }
  const entries: IntegrationEntry[] = []
  const scriptTexts = new Map<string, string>()
  for (const [name, kind] of children.value) {
    if (!matchesScriptGlob(name)) continue
    entries.push({ name, kind })
    const content = latest.get(`${INTEGRATION_DIR_PATH}/${name}`)?.content
    if (kind === 'regular' && content !== undefined) scriptTexts.set(name, utf8Text(content))
  }
  entries.sort((a, b) => compareBytewise(a.name, b.name))
  return { ok: true, value: { entries, scriptTexts, durationTable: imageDurationTableOf(latest) } }
}

// The read container, the copy-out and the removal.

/** The read container's name, `cscb-ci-<RUN_ID>-<PID>-read`. */
export function readContainerName(owner: Owner): string {
  return `${READ_CONTAINER_NAME_PREFIX}${formatOwner(owner)}${READ_CONTAINER_NAME_SUFFIX}`
}

/** The read container's labels, exactly `cscb-ci=1` and the owner label. */
export function readContainerLabels(owner: Owner): DockerLabels {
  return { [CI_LABEL]: CI_LABEL_VALUE, [OWNER_LABEL]: formatOwner(owner) }
}

/** `test image read-back failed: <error>`: the reason of an outright read-back failure, after `NOT RUN: `. */
export function readBackFailedReason(error: string): string {
  return `test image read-back failed: ${error}`
}

/** `creating the read container <name> from <image> failed: <error>` (the image being gone included). */
export function readContainerCreateFailedText(name: string, image: string, error: string): string {
  return `creating the read container ${name} from ${shownArgument(image)} failed: ${error}`
}

/** `copying /tests out of <name> failed: <error>` */
export function readContainerCopyFailedText(name: string, error: string): string {
  return `copying ${IMAGE_TESTS_DIR} out of ${name} failed: ${error}`
}

/** `removing the read container <name> failed: <error>`: a cleanup failure. */
export function readContainerRemovalFailedText(name: string, error: string): string {
  return `removing the read container ${name} failed: ${error}`
}

/** The read container's removal: removed, already gone (no failure), or failed with its cleanup-failure line, already logged. */
export type ReadContainerRemoval = SweptContainerRemoval

/**
 * Removes the run's read container, `cscb-ci-<RUN_ID>-<PID>-read`, by its
 * name when it is present, never forced (it is never started). Docker not
 * knowing it is `absent`, no failure. Any other failure is written to the
 * runner log as `removing the read container <name> failed: <error>` and
 * returned for `RunState.cleanupFailures`. calls it at end-of-run step 1
 * and in a refusal's cleanup; `readPinnedImage` calls
 * it right after its copy-out.
 */
export async function removeReadContainerIfPresent(docker: DockerContext, owner: Owner, log: RunnerLogSink): Promise<ReadContainerRemoval> {
  const name = readContainerName(owner)
  const removed = await removeContainer(docker, name)
  if (removed.ok) return { kind: 'removed' }
  if (removed.exitCode !== null && removed.error.includes(DOCKER_NO_SUCH_CONTAINER_TEXT)) return { kind: 'absent' }
  return { kind: 'failed', line: logCleanupFailure(log, readContainerRemovalFailedText(name, removed.error)) }
}

/** What the read-back needs: the docker context, the run's owner, the pinned image ID its own build printed, and the runner log. */
export interface ReadBackContext {
  readonly docker: DockerContext
  readonly owner: Owner
  /** The pinned ID, `sha256:<64 hex>`. */
  readonly pinnedId: string
  readonly log: RunnerLogSink
}

/** The read's outcome: the image's contents, or the outright failure's refusal; either way the read container's removal failure line, if its removal failed (already logged). */
export type PinnedImageRead =
  | {
      readonly ok: true
      readonly contents: ImageContents
      readonly cleanupFailure: string | null
    }
  | {
      readonly ok: false
      readonly refusal: Refusal
      readonly cleanupFailure: string | null
    }

/** The refusal of an outright failure, `NOT RUN: test image read-back failed: <error>`, the error on one line. */
function readBackFailure(error: string, cleanupFailure: string | null): PinnedImageRead {
  return { ok: false, refusal: buildRefusal(null, readBackFailedReason(dockerOneLine(error))), cleanupFailure }
}

/**
 * Reads the pinned image back without starting a container:
 * 1. creates `cscb-ci-<RUN_ID>-<PID>-read` from the pinned ID, labelled
 *    exactly `cscb-ci=1` and the owner label; it is never started;
 * 2. copies `/tests` out of it, by name, as an archive on standard output,
 *    held in memory only;
 * 3. removes it by name, whatever the copy gave;
 * 4. reads the archive (`imageContentsOf`).
 * Outright failures refuse with `NOT RUN: test image read-back failed:
 * <error>`: a pinned ID that is not an image ID (nothing spawned), the create
 * failing (the image being gone included), the copy failing, the archive
 * unreadable, and `tests/integration` unlistable from it. A create that
 * exited 0 without a container ID may have left the container, so it is
 * removed if present. A missing duration table is no failure. Writes
 * nothing; a removal failure is logged and returned, never a refusal.
 */
export async function readPinnedImage(context: ReadBackContext): Promise<PinnedImageRead> {
  const { docker, owner, pinnedId, log } = context
  const name = readContainerName(owner)
  if (!IMAGE_ID_PATTERN.test(pinnedId)) return readBackFailure(readContainerCreateFailedText(name, pinnedId, 'it is not an image ID'), null)
  const created = await createContainer(docker, name, readContainerLabels(owner), pinnedId)
  if (!created.ok) {
    const removal = created.exitCode === 0 ? await removeReadContainerIfPresent(docker, owner, log) : null
    return readBackFailure(readContainerCreateFailedText(name, pinnedId, created.error), removal?.kind === 'failed' ? removal.line : null)
  }
  const copied = await copyOutOfContainer(docker, name, IMAGE_TESTS_DIR)
  const removal = await removeReadContainerIfPresent(docker, owner, log)
  const cleanupFailure = removal.kind === 'failed' ? removal.line : null
  if (!copied.ok) return readBackFailure(readContainerCopyFailedText(name, copied.error), cleanupFailure)
  const contents = imageContentsOf(copied.value)
  if (!contents.ok) return readBackFailure(contents.error, cleanupFailure)
  return { ok: true, contents: contents.value, cleanupFailure }
}

// The comparison with the worktree's validated lists, and the hand-off to
// scheduling. Pure.

/** `the test image's /tests/integration lacks <file>, which the worktree's tests/integration holds` */
export function imageMissingScriptReason(fileName: string): string {
  return `the test image's ${IMAGE_INTEGRATION_DIR_TEXT} lacks ${shownArgument(fileName)}, which the worktree's ${INTEGRATION_DIR_PATH} holds`
}

/** `the test image's /tests/integration holds <name>, which the worktree's tests/integration does not` */
export function imageAddedScriptReason(name: string): string {
  return `the test image's ${IMAGE_INTEGRATION_DIR_TEXT} holds ${shownArgument(name)}, which the worktree's ${INTEGRATION_DIR_PATH} does not`
}

/** `<name> in the test image's /tests/integration is a symbolic link, not a regular file` */
export function imageNotRegularEntryReason(name: string, kind: Exclude<IntegrationEntryKind, 'regular'>): string {
  return `${shownArgument(name)} in the test image's ${IMAGE_INTEGRATION_DIR_TEXT} is ${TAR_KIND_TEXT[kind]}, not a regular file`
}

/** What a script requires, as a difference names it: `requires a and b`, or `requires no script`. */
function requiresText(names: readonly string[]): string {
  return names.length === 0 ? 'requires no script' : `requires ${joinedNames(names.map(shownArgument))}`
}

/** The image's prerequisite line as a difference names it, from validation's resolution of it. */
function imageRequiresText(header: ResolvedHeader): string {
  const unknown = header.unknownNames.map(shownArgument)
  let text = header.namesNoScript
    ? `has a ${PREREQUISITE_LINE_TEXT} line that names no script`
    : requiresText([...sortCanonical(header.links), ...header.unknownNames])
  if (unknown.length > 0) text += ` (${joinedNames(unknown)} ${unknown.length === 1 ? 'is no script' : 'are no scripts'})`
  if (header.extra === 'second' || header.extra === 'both') text += `, and has a second ${PREREQUISITE_LINE_TEXT} line`
  if (header.extra === 'outside' || header.extra === 'both') text += `, and has a ${PREREQUISITE_LINE_TEXT} line outside its header comment block`
  return text
}

/**
 * One script's prerequisite difference, or null when the image's line gives
 * exactly the worktree's validated prerequisites: `<file>'s prerequisite line
 * differs in the test image: in the worktree it requires <names>; in the image
 * it <what its line gives>`. The image's text is parsed by parser and its
 * words resolved by rule against the worktree's script list. A line that
 * names an unknown name or no script, a second line or one outside the header
 * block, and a changed set of prerequisites each differ (test-1 is ignored, as
 * in the worktree).
 */
export function imagePrerequisiteDifferenceReason(
  fileName: string,
  worktreePrerequisites: readonly string[],
  parse: PrerequisiteParse,
  scripts: readonly Script[],
): string | null {
  const header = resolveHeader(parse, scripts)
  const links = sortCanonical(header.links)
  const worktree = sortCanonical(worktreePrerequisites)
  const sameLinks = links.length === worktree.length && links.every((link, index) => link === worktree[index])
  if (sameLinks && header.unknownNames.length === 0 && !header.namesNoScript && header.extra === null) return null
  return `${shownArgument(fileName)}'s prerequisite line differs in the test image: in the worktree it ${requiresText(worktree)}; in the image it ${imageRequiresText(header)}`
}

/**
 * Every difference between the pinned image and the worktree's validated
 * lists, one reason each, in this order:
 * 1. each validated script the image's `/tests/integration` lacks (no entry
 *    of that name), in canonical order;
 * 2. each regular `test-*.sh` file the image holds that is not a validated
 *    script, in bytewise name order;
 * 3. each `test-*.sh` entry of the image that is not a regular file, in
 *    bytewise name order;
 * 4. each script held by both whose prerequisite line differs
 *    (`imagePrerequisiteDifferenceReason`), in canonical order.
 * An image identical to the worktree has none. Pure.
 */
export function imageDifferences(validated: ValidatedRun, contents: ImageContents, parses: ReadonlyMap<string, PrerequisiteParse>): string[] {
  const byName = new Map(contents.entries.map((entry) => [entry.name, entry] as const))
  const validatedNames = new Set(validated.scripts.map((script) => script.fileName))
  const entries = [...contents.entries].sort((a, b) => compareBytewise(a.name, b.name))
  const differences = validated.scripts.filter((script) => !byName.has(script.fileName)).map((script) => imageMissingScriptReason(script.fileName))
  for (const entry of entries) if (entry.kind === 'regular' && !validatedNames.has(entry.name)) differences.push(imageAddedScriptReason(entry.name))
  for (const entry of entries) if (entry.kind !== 'regular') differences.push(imageNotRegularEntryReason(entry.name, entry.kind))
  for (const script of validated.scripts) {
    const parse = parses.get(script.fileName)
    if (byName.get(script.fileName)?.kind !== 'regular' || parse === undefined) continue
    const difference = imagePrerequisiteDifferenceReason(script.fileName, validated.prerequisites.get(script.fileName) ?? [], parse, validated.scripts)
    if (difference !== null) differences.push(difference)
  }
  return differences
}

/** What scheduling and the shards work from once the image matches the worktree. */
export interface ImageReadBack {
  /** The pinned image's script list, in canonical order (Terms). */
  readonly scripts: readonly Script[]
  /** The image's prerequisites, from validation's checker over the image's lines: the worktree's, since they match. */
  readonly prerequisites: PrerequisiteMap
  /** The run's scripts from here on: the image's list in a full run; the selected scripts with their prerequisites and test-1 in a selective run. */
  readonly runScripts: readonly Script[]
  /** The duration table for scheduling's scheduling input: its text unchanged, missing, or unreadable. */
  readonly durationTable: DurationTableSource
}

/** The comparison's outcome: the hand-off to scheduling, or the refusal naming every difference. */
export type ImageComparison =
  | {
      readonly ok: true
      readonly readBack: ImageReadBack
    }
  | {
      readonly ok: false
      readonly refusal: Refusal
    }

/**
 * Compares the image's contents with the worktree's validated run. Every regular `test-*.sh` text is parsed once by parser. Any
 * difference refuses with no kind: the first difference (in
 * `imageDifferences`' order) is the reason, and each other one follows as one
 * detail line. With none, the image's script list (`scriptListOf`) and
 * checker over the image's lines (`checkPrerequisiteHeaders`) give the
 * hand-off, with the run's scripts by `runScriptsOf`. Pure.
 */
export function compareImageWithWorktree(validated: ValidatedRun, contents: ImageContents): ImageComparison {
  const parses = new Map<string, PrerequisiteParse>()
  for (const [name, text] of contents.scriptTexts) parses.set(name, parsePrerequisiteLines(name, text))
  const differences = imageDifferences(validated, contents, parses)
  if (differences.length > 0) return { ok: false, refusal: buildRefusal(null, differences[0], differences.slice(1)) }
  const scripts = scriptListOf(contents.entries)
  const headers = checkPrerequisiteHeaders(
    scripts,
    scripts.flatMap((script) => parses.get(script.fileName) ?? []),
  )
  // With no difference the image's lines resolve exactly as the worktree's did, so this holds; it gives the image's own map.
  if (!headers.ok) return { ok: false, refusal: stageRefusal(headers.failures) }
  return {
    ok: true,
    readBack: {
      scripts,
      prerequisites: headers.prerequisites,
      runScripts: runScriptsOf(validated.selection, scripts, headers.prerequisites),
      durationTable: contents.durationTable,
    },
  }
}

/** The read-back's outcome for the run lifecycle: the hand-off, or the refusal (an outright failure or the differences); either way the read container's removal failure line, if any (already logged), for `RunState.cleanupFailures`. */
export type ReadBackOutcome =
  | {
      readonly ok: true
      readonly readBack: ImageReadBack
      readonly cleanupFailure: string | null
    }
  | {
      readonly ok: false
      readonly refusal: Refusal
      readonly cleanupFailure: string | null
    }

/**
 * The read-back runs after the test build and before any shard starts
 * (step 12): `readPinnedImage`, then
 * `compareImageWithWorktree` against step 2's validated run. The read
 * container is gone (or its removal failure returned) before it answers.
 * records a refusal and performs its cleanup; on success it makes
 * `readBack.runScripts` the run's scripts and passes `readBack.durationTable`
 * to scheduling.
 */
export async function readBackPinnedImage(context: ReadBackContext, validated: ValidatedRun): Promise<ReadBackOutcome> {
  const read = await readPinnedImage(context)
  if (!read.ok) return read
  const compared = compareImageWithWorktree(validated, read.contents)
  if (!compared.ok) return { ok: false, refusal: compared.refusal, cleanupFailure: read.cleanupFailure }
  return { ok: true, readBack: compared.readBack, cleanupFailure: read.cleanupFailure }
}

// --- 12/ : the run's image cleanup ---
//
// The run's image cleanup, which calls once, after
// the run's containers are gone: at end-of-run step 3 and on a
// refusal. It is composed only of two image-removal
// primitives (9/), so this section has no image-removal form of its own:
// - `removeRunPrivateTag`, once per tag the run made, in the order `-drift`,
//   `-retag`, `-test`, each by its name;
// - then `removeOwnerUntaggedImages` on the run's own exact owner label, which
//   lists the run's untagged images and prunes only when the listing found
//   one, retrying a prune refused as already running.
// What it removes follows image-state record (`RunState.images`), read once
// as cleanup starts: a role's tag is removed when `ImageState.tagsMade` says
// the build made, or may have made, it ( tag rule), or, for `-test`, when
// the `retag` fault moved it. A run that spawned no test, drift or retag build
// (`ImageState.buildsStarted`; the base build does not count) spawns no tag
// removal, no listing and no prune.
//
// Every failure reports is already written to the runner log; cleanup
// appends its line to `RunState.cleanupFailures` and goes on. Cleanup never
// throws, never refuses, writes no verdict line and never reads the stop record
// (`RunState.firstStop`): a stop recorded while it runs changes none of its
// commands.

/** The order cleanup removes the run's tags in: `-drift`, `-retag`, `-test`. */
export const CLEANUP_TAG_ORDER: readonly RunTagRole[] = ['drift', 'retag', 'test']

/** What cleanup acts through: T2's context without its signal sender, since cleanup ends no build. */
export type RunImageCleanupContext = Pick<RunImagesContext, 'docker' | 'owner' | 'clock' | 'log'>

/** Cleanup's plan, read from the image-state record: the roles whose tags it removes, in order, and whether it lists (and, on a find, prunes) the run's untagged images. */
export interface RunImageCleanupPlan {
  readonly tagRoles: readonly RunTagRole[]
  readonly listUntagged: boolean
}

/**
 * Cleanup's plan from image-state record; pure.
 * - No test, drift or retag build spawned: no tag, no listing.
 * - Otherwise: the roles in `CLEANUP_TAG_ORDER` whose tag the run made
 *   (`tagsMade`), `-test` also when the `retag` fault moved it; and a listing.
 */
export function runImageCleanupPlan(images: Pick<ImageState, 'buildsStarted' | 'tagsMade' | 'retagMoved'>): RunImageCleanupPlan {
  if (!RUN_TAG_ROLES.some((role) => images.buildsStarted[role])) return { tagRoles: [], listUntagged: false }
  const tagRoles = CLEANUP_TAG_ORDER.filter((role) => images.tagsMade[role] || (role === 'test' && images.retagMoved))
  return { tagRoles, listUntagged: true }
}

/** One tag removal cleanup made: its role and reservation management's outcome. */
export interface CleanupTagRemoval {
  readonly role: RunTagRole
  readonly removal: RunPrivateTagRemoval
}

/** What cleanup did: each tag removal in order, the untagged-image removal (null when the plan made no listing), and every cleanup-failure line in order. */
export interface RunImageCleanupReport {
  readonly tags: readonly CleanupTagRemoval[]
  readonly untagged: OwnerUntaggedImageRemoval | null
  /** The lines appended to `RunState.cleanupFailures`, already in the runner log. */
  readonly failures: readonly string[]
}

/**
 * Removes the run's own images, after its containers
 * are gone, by `runImageCleanupPlan(state.images)`:
 * 1. each planned tag by its name (`removeRunPrivateTag`), `-drift`, `-retag`,
 *    `-test`; an absent tag is no failure;
 * 2. when planned, the untagged images carrying exactly the run's owner label
 *    (`removeOwnerUntaggedImages` on `formatOwner(owner)`): listed first,
 *    pruned only when the listing found one, a prune refused as already
 * running retried ; a failed listing makes no prune.
 * Every failure line (already logged by ) is appended to
 * `state.cleanupFailures` as it arises, and cleanup goes on. Nothing is removed
 * by an ID or a digest, nothing is forced. It reads no stop record and changes
 * neither the verdict nor a refusal.
 */
export async function cleanupRunImages(context: RunImageCleanupContext, state: RunState): Promise<RunImageCleanupReport> {
  const { docker, owner, clock, log } = context
  const plan = runImageCleanupPlan(state.images)
  const failures: string[] = []
  const listFailure = (line: string): void => {
    failures.push(line)
    state.cleanupFailures.push(line)
  }

  const tags: CleanupTagRemoval[] = []
  for (const role of plan.tagRoles) {
    const removal = await removeRunPrivateTag(docker, { owner, role }, log)
    if (removal.kind === 'failed') listFailure(removal.line)
    tags.push({ role, removal })
  }

  let untagged: OwnerUntaggedImageRemoval | null = null
  if (plan.listUntagged) {
    untagged = await removeOwnerUntaggedImages(docker, formatOwner(owner), clock, log)
    if (untagged.kind === 'failed') listFailure(untagged.line)
  }

  return { tags, untagged, failures }
}

// ---------------------------------------------------------------------------
// 13. Shard containers
// ---------------------------------------------------------------------------

// --- 13/ : shard names, labels, subdirectories and canaries; the docker run argument list, its secret check and the start ---
//
// Everything needed to start one shard container (to,
// and parts of the contract and). The list is built by a pure
// builder from the run's facts ( passes assignment, pinned and
// drift image IDs and the tarball path, `--fail` names and the
// normalized faults); itself decides only which shard gets a leak mount and
// which starts from the drift image. Each list is checked for secrets through
// `runContainer`'s check slot, which runs before the list is logged, so a
// refused list is never logged verbatim or spawned. Randomness comes only from
// `RunnerDeps.randomBytes`.
//
// Fixed here:
// - the image is always given by its ID, never a tag, with `--pull never`, so
//   Docker never pulls (as `containerCreateArgs` does);
// - mounts are `--mount type=bind,...`, never `-v`: Docker never creates a
//   missing source, so every source is a directory or file the runner made;
// - the image's entrypoint is not overridden: the in-container runner's
//   arguments follow the image ID as the container's command;
// - a name in use is read from Docker's own conflict refusal of the
//   `docker run`, so no listing races the start; a shard so refused has no
//   container of this run.

/** The mark between the owner and k in a shard container's name, `cscb-ci-<RUN_ID>-<PID>-s<k>`. */
export const SHARD_CONTAINER_NAME_SHARD_MARK = '-s'
/** Allowlisted variables a shard's `docker run` names by bare name when defined in its child environment. */
export const SHARD_ENV_NAMES = ['CI_ANTHROPIC_API_KEY', 'CI_ANTHROPIC_BASE_URL', 'CI_ANTHROPIC_MODEL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'CODEX_TEST_MODEL', CODEX_HOST_CONFIG_KEYS_ENV, 'CSCB_TEST_DIAGNOSTICS'] as const
/** The secret credentials by name: never passed to a shard as `NAME=value`. The base-build token has no variable of its own here; its value is checked like every secret value. */
export const SECRET_CREDENTIAL_NAMES = ['CI_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', 'GH_TOKEN'] as const
/** The in-container runner's option that names a script to fail, as `--fail <file name>` pairs. */
export const RUNNER_FAIL_OPTION = '--fail'
/** Shell runner uses the same regex at both performance-lock transitions. */
export const PERFORMANCE_EXCLUSIVE_PATTERN = /^test-(31|32)-/
/** ACK-only storage deadline: an isolated scheduler workload, without a burst driver. */
export function isAckBurstScript(file: string): boolean { return /^test-31-/.test(file) }

export const PERFORMANCE_LOCK_TARGET = '/run/cscb-ci-performance.lock'
export const PERFORMANCE_LOCK_FILE = 'performance.lock'
/** The random bytes drawn for one canary: two hex characters each. */
export const CANARY_BYTES = CANARY_LENGTH / 2
/** The most draws for one shard's canary before its start fails: a draw that repeats another shard's canary, or that the random source cannot give, is drawn again. */
export const CANARY_MAX_DRAWS = 16
/** The text of Docker's refusal of a container name another container holds: `Conflict. The container name "/<name>" is already in use by container "<id>"` (check 8). */
export const DOCKER_NAME_IN_USE_TEXT = 'is already in use'
/** A canary: exactly `CANARY_LENGTH` lowercase hexadecimal characters. */
const SHARD_CANARY_PATTERN = /^[0-9a-f]+$/
/** A character that cannot stand inside one field of a `--mount` value (its fields are comma-separated, CSV-quoted). */
const MOUNT_FIELD_UNSAFE_PATTERN = /[,"\u0000-\u001f\u007f]/

/** Shard k's container name, `cscb-ci-<RUN_ID>-<PID>-s<k>`: two owners never give one name. */
export function shardContainerName(owner: Owner, shard: number): string {
  return `${CI_CONTAINER_NAME_PREFIX}-${formatOwner(owner)}${SHARD_CONTAINER_NAME_SHARD_MARK}${shard}`
}

/** A shard container's two labels, `cscb-ci=1` and `cscb-ci-owner=<RUN_ID>-<PID>`, in that order. */
export function shardContainerLabels(owner: Owner): DockerLabels {
  return {
    [CI_LABEL]: CI_LABEL_VALUE,
    [OWNER_LABEL]: formatOwner(owner),
  }
}

/** Shard k's subdirectory of the run directory, `<run directory>/shard-<k>`. */
export function shardSubdirectoryPath(runDir: string, shard: number): string {
  return join(runDir, `${SHARD_DIR_PREFIX}${shard}`)
}

/**
 * Creates shard k's subdirectory in the run directory, mode exactly 0700
 * whatever the umask: one `mkdir`, never recursive.
 * A directory already there (not a link) is kept and set to 0700, so a leak
 * source can be prepared ahead of its own shard's start; anything else at the
 * path, or any other failure, is a failure on one line. Its path, or the failure.
 */
export function prepareShardSubdirectory(runDir: string, shard: number): DepRead<string> {
  const path = shardSubdirectoryPath(runDir, shard)
  try {
    try {
      mkdirSync(path, { mode: RUN_DIR_MODE })
    } catch (err) {
      if (errnoCode(err) !== 'EEXIST') throw err
      const stats = lstatSync(path)
      if (!stats.isDirectory() || stats.isSymbolicLink()) return { ok: false, error: `${shownArgument(path)} exists and is not a directory` }
    }
    chmodSync(path, RUN_DIR_MODE)
    return { ok: true, value: path }
  } catch (err) {
    return { ok: false, error: dependencyErrorText(err) }
  }
}

/** Whether a text is a canary: `CANARY_LENGTH` lowercase hexadecimal characters. */
function isShardCanary(text: string): boolean {
  return text.length === CANARY_LENGTH && SHARD_CANARY_PATTERN.test(text)
}

/** Bytes as lowercase hexadecimal. */
function lowercaseHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * One shard's canary: `CANARY_BYTES` random bytes from the
 * injected source as `CANARY_LENGTH` lowercase hex characters, different from
 * every canary in `taken`. A draw that repeats one, that gives the wrong
 * number of bytes or that throws is drawn again, at most `CANARY_MAX_DRAWS`
 * times in all; then a failure on one line.
 */
export function drawShardCanary(randomBytes: RunnerDeps['randomBytes'], taken: Iterable<string>): DepRead<string> {
  const used = new Set(taken)
  let lastError = 'every draw repeated another shard canary'
  for (let draw = 0; draw < CANARY_MAX_DRAWS; draw++) {
    let bytes: Uint8Array
    try {
      bytes = randomBytes(CANARY_BYTES)
    } catch (err) {
      lastError = `the random source failed: ${dependencyErrorText(err)}`
      continue
    }
    const canary = lowercaseHex(bytes)
    if (!isShardCanary(canary)) {
      lastError = `the random source gave ${bytes.length} bytes, not ${CANARY_BYTES}`
      continue
    }
    if (!used.has(canary)) return { ok: true, value: canary }
  }
  return { ok: false, error: `no canary could be drawn in ${CANARY_MAX_DRAWS} draws: ${lastError}` }
}

/** A run's canary source: each draw differs from every canary it gave before, so the shards of one run never share one, whatever order their starts run in. */
export interface ShardCanaryDrawer {
  /** A new canary, different from every one drawn before, or a failure on one line. */
  draw(): DepRead<string>
  /** Every canary drawn so far, in order. */
  drawn(): readonly string[]
}

/** Builds a run's canary source over the injected random source (`RunnerDeps.randomBytes`); the run lifecycle builds one per run. */
export function createShardCanaryDrawer(randomBytes: RunnerDeps['randomBytes']): ShardCanaryDrawer {
  const drawn: string[] = []
  return {
    draw() {
      const canary = drawShardCanary(randomBytes, drawn)
      if (canary.ok) drawn.push(canary.value)
      return canary
    },
    drawn: () => [...drawn],
  }
}

/**
 * The image shard k starts from: the drift image's
 * ID for the shard `image-drift:<k>` names when its build succeeded
 * (`driftImageId` not null); the pinned ID for every other shard, and for that
 * one when the drift build failed or did not run: `shardStartImageId`
 * rule, the drift shard found from the faults. The fault's not-fired reason
 * is .
 */
export function shardImageId(faults: readonly Fault[], shard: number, pinnedImageId: string, driftImageId: string | null): string {
  const drifts = faults.some((fault) => fault.kind === 'image-drift' && fault.shard === shard)
  // Never null: the pinned ID is given.
  return shardStartImageId({ pinnedId: pinnedImageId, driftId: driftImageId }, drifts) ?? pinnedImageId
}

/** Shard j's leak mounts: for each `leak:<k>,<j>`, shard k's subdirectory, read-only, at `/leak-shard-<k>`, in fault order. None for any other shard. */
export function shardLeakMounts(faults: readonly Fault[], runDir: string, shard: number): ShardMount[] {
  const mounts: ShardMount[] = []
  for (const fault of faults) {
    if (fault.kind !== 'leak' || fault.targetShard !== shard) continue
    mounts.push({ source: shardSubdirectoryPath(runDir, fault.sourceShard), target: leakMountTarget(fault.sourceShard), readOnly: true })
  }
  return mounts
}

/** Shard k's mounts: the run's tarball, read-only, at `/tmp/package.tgz`; its own subdirectory at `/test-results`; then its leak mounts. */
export function shardMounts(faults: readonly Fault[], runDir: string, shard: number, tarballPath: string): ShardMount[] {
  return [
    { source: tarballPath, target: INTEGRITY_TARBALL_MOUNT_TARGET, readOnly: true },
    { source: shardSubdirectoryPath(runDir, shard), target: INTEGRITY_RESULTS_MOUNT_TARGET, readOnly: false },
    ...shardLeakMounts(faults, runDir, shard),
  ]
}

/** Stops the builder: shard k's inputs cannot make a valid list. */
function refuseShardInput(reason: string): never {
  throw new Error(reason)
}

/** A shard number: a whole number of at least 1. */
function shardNumberOperand(shard: number): string {
  if (!Number.isSafeInteger(shard) || shard < 1) refuseShardInput(`not a shard number: ${String(shard)}`)
  return String(shard)
}

/**
 * The in-container runner's arguments, in the contract order: the shard
 * number, the canary, one `--fail <file name>` pair per given name in the
 * given order, then the assigned scripts' file names in run order (test-1
 * first, as assignment holds them). Refuses (throws) arguments the
 * in-container runner would find malformed: a bad shard number or canary, an
 * assigned name not of the script form or given twice, or a `--fail` name not
 * among the assigned scripts or given twice.
 */
export function shardRunnerArguments(shard: number, canary: string, failFileNames: readonly string[], assigned: readonly string[], keepGoing = false): string[] {
  const shardText = shardNumberOperand(shard)
  if (!isShardCanary(canary)) refuseShardInput(`shard-${shardText}'s canary is not ${CANARY_LENGTH} lowercase hexadecimal characters`)
  if (assigned.length === 0) refuseShardInput(`shard-${shardText} has no assigned script`)
  for (const [index, fileName] of assigned.entries()) {
    if (!SCRIPT_FILE_NAME_PATTERN.test(fileName)) refuseShardInput(`shard-${shardText}'s assigned ${shownArgument(fileName)} is not a script file name`)
    if (assigned.indexOf(fileName) !== index) refuseShardInput(`shard-${shardText} is assigned ${fileName} twice`)
  }
  const fails: string[] = []
  for (const [index, fileName] of failFileNames.entries()) {
    if (!assigned.includes(fileName)) refuseShardInput(`shard-${shardText}'s ${RUNNER_FAIL_OPTION} ${shownArgument(fileName)} is not among its assigned scripts`)
    if (failFileNames.indexOf(fileName) !== index) refuseShardInput(`shard-${shardText}'s ${RUNNER_FAIL_OPTION} names ${fileName} twice`)
    fails.push(RUNNER_FAIL_OPTION, fileName)
  }
  return [shardText, canary, ...(keepGoing ? ['--keep-going'] : []), ...fails, ...assigned]
}

/** One bind mount as a `--mount` value: `type=bind,source=<path>,target=<path>`, with `,readonly` when read-only. Refuses a relative path or one a `--mount` field cannot hold. */
function bindMountValue(mount: ShardMount): string {
  for (const path of [mount.source, mount.target]) {
    if (!isAbsolute(path)) refuseShardInput(`a mount path is not absolute: ${shownArgument(path)}`)
    if (MOUNT_FIELD_UNSAFE_PATTERN.test(path)) refuseShardInput(`a mount path holds a comma, a quote or a control character: ${JSON.stringify(path)}`)
  }
  return `type=bind,source=${mount.source},target=${mount.target}${mount.readOnly ? ',readonly' : ''}`
}

/** What shard k's list is built from: the run's facts as the run lifecycle passes them, and its canary. */
export interface ShardRunPlanInput {
  /** The final Docker child environment; omitted means no variables are forwarded. */
  readonly env?: ChildEnvironmentSource
  readonly keepGoing?: boolean
  readonly performanceLockSource?: string
  readonly codexLoginSource?: string
  readonly owner: Owner
  /** The run directory, which holds each `shard-<k>` subdirectory. */
  readonly runDir: string
  /** k, from 1. */
  readonly shard: number
  /** Its assigned scripts' file names in run order, test-1 first (`ShardAssignment.assigned`). */
  readonly assigned: readonly string[]
  readonly canary: string
  /** Its `--fail` file names in order (fault injection's `shardFailFileNames`, or the fault controller's `failFileNames(k)`). */
  readonly failFileNames: readonly string[]
  /** The run's normalized faults (`Invocation.faults`): shard management reads only `leak:` and `image-drift:` from them. */
  readonly faults: readonly Fault[]
  /** The pinned image ID. */
  readonly pinnedImageId: string
  /** The drift image's ID when its build succeeded; null when it failed or was not built. */
  readonly driftImageId: string | null
  /** The run's tarball, an absolute path in `package/`. */
  readonly tarballPath: string
}

/** Shard k's list and what it was built from. */
export interface ShardRunPlan {
  /** Its container name. */
  readonly name: string
  /** The image ID it starts from: the pinned ID, or the drift image's. */
  readonly imageId: string
  /** Its mounts, in list order: the tarball, its subdirectory, then its leak mounts. */
  readonly mounts: readonly ShardMount[]
  /** The in-container runner's arguments. */
  readonly runnerArguments: readonly string[]
  /** The arguments after `docker run --detach`, as `runContainer` takes them. */
  readonly runArguments: readonly string[]
}

/** Whether a script drives an SR-8 burst (`BURST_DRIVER_SCRIPTS`), so its shard takes `DRIVER_CPUS` more. */
export function isBurstDriverScript(fileName: string): boolean {
  return BURST_DRIVER_SCRIPTS.test(fileName)
}

/** A shard's `--cpus`: `CPUS_PER_SHARD`, plus `DRIVER_CPUS` when it holds a burst-driver script. */
export function shardCpus(assigned: readonly string[]): number {
  return CPUS_PER_SHARD + (assigned.some(isBurstDriverScript) ? DRIVER_CPUS : 0)
}

/**
 * Shard k's `docker run` arguments after `docker run --detach`, a pure
 * builder, in this order:
 * `--pull never`; `--name` and the two labels; `--memory` and
 * `--memory-swap` both at the cap in bytes, `--pids-limit`, `--cpus`
 * (`shardCpus`); a burst-driver shard's `--init`, `--cgroupns private` and
 * `--security-opt writable-cgroups=true`, so its entrypoint can keep the
 * server's `CPUS_PER_SHARD` quota apart from the driver's CPU in the
 * container's own cgroup, under its own PID 1; the `--mount`s; bare `--env` names from
 * `SHARD_ENV_NAMES` defined in `env`; the image ID; the in-container runner's
 * arguments. Nothing sets a network (the default only), `--privileged`, a
 * PID, IPC or network namespace, `--rm`, an entrypoint, an env file or any
 * other variable. Throws on inputs that cannot make a valid list (an image
 * that is not an ID, a bad path, name or runner argument).
 */
export function shardRunPlan(input: ShardRunPlanInput): ShardRunPlan {
  const name = dockerOperand(shardContainerName(input.owner, input.shard), 'container name')
  const imageId = imageIdOperand(shardImageId(input.faults, input.shard, input.pinnedImageId, input.driftImageId))
  const codex = input.assigned.some(isCodexScript)
  const driver = input.assigned.some(isBurstDriverScript)
  const env = shardChildEnvironment(input.env ?? {})
  if (codex && (!input.codexLoginSource || input.assigned.length !== 2 || !isTestOneName(input.assigned[0]!))) throw new Error('Codex shard requires validated login and dedicated assignment')
  if (!codex && input.codexLoginSource) throw new Error('Ordinary shard cannot mount Codex login')
  const mounts = [...shardMounts(input.faults, input.runDir, input.shard, input.tarballPath),
    ...(input.performanceLockSource ? [{ source: input.performanceLockSource, target: PERFORMANCE_LOCK_TARGET, readOnly: true }] : []),
    ...(codex ? [{ source: input.codexLoginSource!, target: CODEX_LOGIN_TARGET, readOnly: false }] : [])]
  const cap = SHARD_MEMORY_CAP_BYTES + (codex ? CODEX_EXTRA_MEMORY_BYTES : 0)
  const runnerArguments = shardRunnerArguments(input.shard, input.canary, input.failFileNames, input.assigned, input.keepGoing)
  const runArguments = [
    '--pull',
    'never',
    '--name',
    name,
    ...dockerLabelArguments(shardContainerLabels(input.owner)),
    ...(codex ? ['--label', CODEX_LOGIN_CONTAINER_LABEL] : []),
    '--memory',
    String(cap),
    '--memory-swap',
    String(cap),
    '--pids-limit',
    String(SHARD_PIDS_LIMIT),
    '--cpus',
    String(shardCpus(input.assigned)),
    ...(driver ? ['--init', '--cgroupns', DRIVER_SHARD_CGROUPNS, '--security-opt', DRIVER_SHARD_SECURITY_OPT] : []),
    ...(codex ? ['--ulimit', 'core=0', '--tmpfs', CODEX_TMPFS] : []),
    ...mounts.flatMap((mount) => ['--mount', bindMountValue(mount)]),
    ...SHARD_ENV_NAMES.filter((envName) => env[envName] !== undefined).flatMap((envName) => ['--env', envName]),
    imageId,
    ...runnerArguments,
  ]
  return { name, imageId, mounts, runnerArguments, runArguments }
}

/** Whether an argument passes `name` with a value attached: `name=` anywhere in it (`NAME=…`, `--env=NAME=…`, `-eNAME=…`), erring on the side of refusal. */
function passesNameWithValue(arg: string, name: string): boolean {
  return arg.includes(`${name}=`)
}

/**
 * The `docker run` argument-list check: refuses a
 * list in which any argument passes a secret credential's name
 * (`SECRET_CREDENTIAL_NAMES`) with a value attached, or holds any secret
 * value (the run's secret set, `secretCredentialSet`) as a substring. The
 * reason names the argument's place and the credential's name, never a value.
 * Empty values are ignored.
 */
export function checkShardRunList(argv: readonly string[], secretValues: Iterable<string>): DockerRunListVerdict {
  const values = [...secretValues].filter((value) => value !== '')
  for (const [index, arg] of argv.entries()) {
    const name = SECRET_CREDENTIAL_NAMES.find((credential) => passesNameWithValue(arg, credential))
    if (name !== undefined) return { ok: false, reason: `the docker run argument list passes ${name} with a value in argument ${index + 1}` }
    if (values.some((value) => arg.includes(value))) {
      return { ok: false, reason: `the docker run argument list holds a secret credential's value in argument ${index + 1}` }
    }
  }
  return { ok: true }
}

/** The check `runContainer` runs on each shard's list before it logs or spawns it: `checkShardRunList` over the run's secret values. */
export function shardRunListCheck(secretValues: Iterable<string>): DockerRunListCheck {
  const values = [...secretValues]
  return (argv) => checkShardRunList(argv, values)
}

/** Whether a failed `docker run`'s error is Docker's refusal of the container name `name` as already in use. */
export function isNameInUseError(error: string, name: string): boolean {
  return error.includes(DOCKER_NAME_IN_USE_TEXT) && error.includes(`"/${name}"`)
}

/** What the start entry point uses: spawn, the runner's environment (passed unchanged under the child-environment rule), the worktree root as docker's working directory, and the clock. */
export type ShardStartDeps = Pick<RunnerDeps, 'spawn' | 'env' | 'worktreeRoot' | 'clock'>

/** What one shard's start takes, beyond its dependencies. */
export interface ShardStartInput {
  readonly keepGoing?: boolean
  readonly performanceLockSource?: string
  readonly performanceLockFd?: number
  readonly codexLoginSource?: string
  readonly codexModel?: string
  readonly codexNative?: CodexImageProof | null
  readonly codexHostConfigKeys?: string
  readonly owner: Owner
  readonly runDir: string
  /** Its assignment entry: k and its assigned scripts in run order. */
  readonly assignment: Pick<ShardAssignment, 'shard' | 'assigned'>
  /** Its `--fail` file names in order (fault injection). */
  readonly failFileNames: readonly string[]
  /** The run's normalized faults. */
  readonly faults: readonly Fault[]
  readonly pinnedImageId: string
  /** The drift image's ID when its build succeeded; null otherwise. */
  readonly driftImageId: string | null
  /** The run's tarball, an absolute path in `package/`. */
  readonly tarballPath: string
  /** The run's secret credential values, including both lookups, for the list check. */
  readonly secretValues: Iterable<string>
  /** The run's one canary source (`createShardCanaryDrawer(deps.randomBytes)`). */
  readonly canaries: ShardCanaryDrawer
  /** The runner log; `runContainer` writes the checked list to it before the spawn, and must throw when it cannot. */
  readonly log: RunnerLogSink
}

/** One shard's start: its facts for `ShardEvidence.start` (and `ShardEvidence.canary` from `start.canary`), and its container. */
export interface ShardStartResult {
  /** Started or failed to start, with the image used, the mounts its list carried (leak mounts included), the name-in-use flag and the canary. */
  readonly start: ShardStart
  /** Whether this run created a container for the shard: always for a started one; for a failed start, one Docker left created counts. Never for a name in use. */
  readonly containerCreated: boolean
  /** The container's name, `cscb-ci-<RUN_ID>-<PID>-s<k>`. */
  readonly containerName: string
  /** The started container's full ID; null when it did not start. */
  readonly containerId: string | null
  /** Its inspection data, for `ShardEvidence.inspection`: null when it never started, or when both reads failed (13/T2). */
  readonly inspection: InspectionData | null
  /** For `ShardEvidence.inspectionError`: null with data; `container never started` when it never started; else the last failed read's error on one line (13/T2). */
  readonly inspectionError: string | null
  /** For `ShardEvidence.imageId`: the image ID its inspection data holds; null without data. `start.imageId` is the ID it was started from (13/T2). */
  readonly imageId: string | null
}

/**
 * Whether a failed `docker run` left a container of this run under `name`:
 * one inspect by name; a container there carrying this run's owner label
 * counts. When the inspect itself fails, the name was free at the run (no
 * conflict), so any container under it is this run's: it counts as created,
 * and retirement finds out.
 */
async function failedRunLeftContainer(docker: DockerContext, name: string, owner: Owner): Promise<boolean> {
  const state = await inspectContainerState(docker, name)
  if (!state.ok) return true
  return state.value !== null && state.value.labels[OWNER_LABEL] === formatOwner(owner)
}

/**
 * Starts shard k, one call per shard in step
 * 12: draws its canary; creates its subdirectory (and each leak source's) at
 * 0700 before any docker command; builds its list; and starts it through
 * `runContainer`, whose check slot refuses a list carrying a secret before it
 * is logged or spawned. The final Docker child environment selects the
 * credential family and Codex overrides; only defined allowlisted names
 * are forwarded, including explicitly empty values. Never throws.
 *
 * A failure at any step is a `failed-to-start` with a one-line detail free of
 * any secret value, and stops there: no docker command follows a failed
 * preparation or a refused list. A `docker run` that Docker refuses because
 * the name is in use sets `nameInUse` and creates no container; any other
 * failed `docker run` is followed by one inspect by name, to record whether
 * it left a container of this run created.
 * A started shard's inspection data is captured before it returns (13/).
 */
export async function startShard(deps: ShardStartDeps, input: ShardStartInput): Promise<ShardStartResult> {
  const shard = input.assignment.shard
  const containerName = shardContainerName(input.owner, shard)
  const imageId = shardImageId(input.faults, shard, input.pinnedImageId, input.driftImageId)
  const plannedMounts = shardMounts(input.faults, input.runDir, shard, input.tarballPath)
  const failed = (canary: string, mounts: readonly ShardMount[], detail: string, created = false, nameInUse = false): ShardStartResult => ({
    start: { kind: 'failed-to-start', shard, imageId, mounts, nameInUse, canary, detail },
    containerCreated: created,
    containerName,
    containerId: null,
    ...shardInspectionNeverStarted(),
  })

  const canary = input.canaries.draw()
  if (!canary.ok) return failed('', plannedMounts, `no canary for shard-${shard}: ${canary.error}`)
  const leakSources = input.faults.flatMap((fault) => (fault.kind === 'leak' && fault.targetShard === shard ? [fault.sourceShard] : []))
  for (const toPrepare of [shard, ...leakSources]) {
    const prepared = prepareShardSubdirectory(input.runDir, toPrepare)
    if (!prepared.ok) return failed(canary.value, plannedMounts, `the subdirectory ${SHARD_DIR_PREFIX}${toPrepare} could not be created: ${prepared.error}`)
  }

  const codex = input.assignment.assigned.some(isCodexScript)
  const docker: DockerContext = { spawn: deps.spawn, env: { ...shardChildEnvironment(deps.env), CODEX_TEST_MODEL: input.codexModel ?? '',
    [CODEX_HOST_CONFIG_KEYS_ENV]: codex ? input.codexHostConfigKeys! : '' }, cwd: deps.worktreeRoot }
  let plan: ShardRunPlan
  try {
    plan = shardRunPlan({
      env: docker.env,
      keepGoing: input.keepGoing,
      performanceLockSource: input.performanceLockSource,
      owner: input.owner,
      runDir: input.runDir,
      shard,
      assigned: input.assignment.assigned,
      canary: canary.value,
      failFileNames: input.failFileNames,
      faults: input.faults,
      pinnedImageId: input.pinnedImageId,
      driftImageId: input.driftImageId,
      tarballPath: input.tarballPath,
      codexLoginSource: input.codexLoginSource,
    })
  } catch (err) {
    return failed(canary.value, plannedMounts, `the docker run argument list could not be built: ${dependencyErrorText(err)}`)
  }

  if (codex) {
    try { decodeCodexHostConfigKeys(input.codexHostConfigKeys) }
    catch { return failed(canary.value, plannedMounts, 'Codex host config key projection is missing or invalid') }
    if (!isCodexImageProof(input.codexNative) || input.codexNative.imageId !== plan.imageId || plan.imageId !== input.pinnedImageId) {
      return failed(canary.value, plannedMounts, 'Codex shard image has no matching install verification')
    }
  }
  // The shared build flock has already been released. A replacement at
  // the same name would bypass the measurement guard, even if regular.
  if (input.performanceLockSource) {
    try {
      const parent = dirname(input.performanceLockSource)
      if (input.performanceLockFd === undefined || physicalDirectory(parent) !== parent) throw new Error()
      checkedRunnerFile(input.performanceLockFd, input.performanceLockSource)
    } catch { return failed(canary.value, plan.mounts, UNSAFE_ENTRY_REASON) }
  }
  const outcome = await runContainer(docker, plan.runArguments, shardRunListCheck(input.secretValues), input.log)
  if (outcome.kind === 'started') {
    return {
      start: { kind: 'started', shard, imageId: plan.imageId, mounts: plan.mounts, nameInUse: false, canary: canary.value, startedAtMs: deps.clock.now() },
      containerCreated: true,
      containerName,
      containerId: outcome.containerId,
      ...(await captureShardInspection(deps.clock, docker, outcome.containerId, input.assignment.assigned.some(isCodexScript))),
    }
  }
  if (outcome.kind === 'refused') return failed(canary.value, plan.mounts, outcome.reason)
  if (outcome.exitCode === null) return failed(canary.value, plan.mounts, outcome.error)
  if (isNameInUseError(outcome.error, containerName)) return failed(canary.value, plan.mounts, outcome.error, false, true)
  return failed(canary.value, plan.mounts, outcome.error, await failedRunLeftContainer(docker, containerName, input.owner))
}

// --- 13/ : inspection capture and the 1 s re-read ---
//
// Each started shard's inspection data, read right after its start, inside
// `startShard`, so no retirement can remove the container first. The read is `readContainerInspection`, whose format selects
// only fields: no path here asks Docker for, holds or stores a
// container's environment. A failed read is read once more,
// `INSPECTION_REREAD_DELAY_MS` later on the injected clock (never a real
// sleep); when that fails too, the shard has no data and keeps the last error
// on one line. A shard whose container never started, one created but not
// started included, is never inspected and records `container never started`.

/** How many inspection reads a started shard gets at most: one right after its start, and one re-read `INSPECTION_REREAD_DELAY_MS` later when that fails. */
export const INSPECTION_READ_ATTEMPTS = 2

/** A shard's inspection facts for its evidence (`ShardEvidence.inspection`, `inspectionError`, `imageId`), as `startShard` returns them. */
export type ShardInspectionCapture = Pick<ShardStartResult, 'inspection' | 'inspectionError' | 'imageId'>

/**
 * Reads a shard container's selected inspection fields
 * through `readContainerInspection`, by its ID or name: the parsed data, or
 * the failure on one line. Never throws, and never reads the environment.
 */
export async function readShardInspection(docker: DockerContext, container: string, codex = false): Promise<DepRead<InspectionData>> {
  try {
    const answer = await readContainerInspection(docker, container, codex)
    if (answer.ok) return { ok: true, value: answer.value }
    const error = dependencyErrorText(answer.error)
    return { ok: false, error: error !== '' ? error : `the inspection read of ${shownArgument(container)} failed with no error text` }
  } catch (err) {
    return { ok: false, error: `the inspection read of ${shownArgument(container)} failed: ${dependencyErrorText(err)}` }
  }
}

/** The inspection facts of a shard whose container never started (never created, created but not started, or refused): no data, no image ID, and `container never started`. */
export function shardInspectionNeverStarted(): ShardInspectionCapture {
  return { inspection: null, inspectionError: CONTAINER_NEVER_STARTED_TEXT, imageId: null }
}

/**
 * Captures a started shard's inspection data: reads at once;
 * when that read fails, waits `INSPECTION_REREAD_DELAY_MS` on the injected
 * clock and reads once more, `INSPECTION_READ_ATTEMPTS` reads in all. The
 * data with `inspectionError` null and `imageId` from the data; or, when every
 * read failed, null data, a null `imageId` and the last read's error on one
 * line. A wait the clock cannot schedule ends the capture with the first
 * error and why. Never throws.
 */
export async function captureShardInspection(clock: RunnerClock, docker: DockerContext, container: string, codex = false): Promise<ShardInspectionCapture> {
  let lastError = ''
  for (let attempt = 1; attempt <= INSPECTION_READ_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      try {
        await clockDelay(clock, INSPECTION_REREAD_DELAY_MS)
      } catch (err) {
        return { inspection: null, inspectionError: `${lastError}; the re-read could not wait: ${dependencyErrorText(err)}`, imageId: null }
      }
    }
    const read = await readShardInspection(docker, container, codex)
    if (read.ok) return { inspection: read.value, inspectionError: null, imageId: read.value.imageId }
    lastError = read.error
  }
  return { inspection: null, inspectionError: lastError, imageId: null }
}

// --- 13/ : the final reading and shard retirement ---
//
// How a shard is retired, never when: decides when (end markers,
// limit timer, `kill:`, run-level stops, end-of-run step 1) and calls
// one run-wide retirer (`createShardRetirer`) per shard (
// step 1). Every way a shard ends follows one order, each step after
// the one before it:
// 1. the final reading, taken at most once per shard: Docker's state form
//    (`State.OOMKilled`, whether it runs, its status and exit code) through
// `inspectContainerState`, then container figures (`oom_kill`, `anon`,
//    `file`) from its own cgroup, found through its main PID
//    (`readContainerFigures`). Each part is recorded on its own, or as
// `unreadable`; nothing is interpreted ( judges the reading);
// 2. SIGKILL while that reading shows it running, or when whether it runs is
//    unreadable and it did not exit on its own (a missed kill would leave a
//    container holding its memory); never SIGTERM, since the in-container
//    runner is PID 1 and ignores it. A container that exited on its own, or
//    that the reading shows not running, gets no SIGKILL;
// 3. its Docker logs saved whole as `docker.log` in its subdirectory;
// 4. its removal, never forced.
// A failed step is written to the runner log, and the next steps still run.
// A failed removal is also a cleanup failure; a container
// Docker no longer knows counts as absent, as in sweep, for both the log
// save and the removal. A shard with no created container (never created, or
// refused because its name was in use) has no final reading and no
// retirement: no docker operation is made. A shard whose start failed and
// whose container Docker does not know at its state read was never created
// either: it has no final reading, so its `container failed to start` line
// stands, and its retirement is `no-container` after that one read. A
// started shard whose container vanished keeps an all-`unreadable` reading. A limit
// retirement re-checks the result file by end-marker rule first, so a
// shard holding its end marker is never retired as over its limit.

/** Docker's `State.Status` values of a container that has exited, whose `State.ExitCode` is its exit code; a `created` container never ran and has none. */
export const EXITED_CONTAINER_STATUSES = ['exited', 'dead'] as const

/** What the final reading and retirement use: spawn, the runner's environment (passed unchanged under the child-environment rule), the worktree root as docker's working directory, the clock (the reading's moment), and the cgroup reads of admission's container figures. */
export type ShardRetirementDeps = Pick<RunnerDeps, 'spawn' | 'env' | 'worktreeRoot' | 'clock' | 'readCgroupFile' | 'readProcCgroup'>

/** The shard a final reading or retirement is for: its start result as `startShard` returns it. */
export type RetiredShard = Pick<ShardStartResult, 'start' | 'containerCreated' | 'containerName' | 'containerId'>

/** Why a shard is retired: its end marker, its wall-time limit, a `kill:` fault, a run-level stop (naming which), or its container exited on its own. */
export type RetirementReason =
  | {
      readonly kind: 'end-marker'
    }
  | {
      readonly kind: 'limit'
    }
  | {
      readonly kind: 'kill'
    }
  | {
      readonly kind: 'run-level-stop'
      readonly by: StopKind
    }
  | {
      readonly kind: 'exited'
    }

/** A shard's one final reading: shared runner helpers's four parts, and the container's state at that moment. */
export interface ShardFinalReading {
  readonly shard: number
  /** When it was taken, epoch milliseconds (`ShardTimingRecord.finalReadingAtMs`). */
  readonly atMs: number
  /** `State.OOMKilled`, `oom_kill`, `anon` and `file`, each read on its own or `unreadable`. */
  readonly final: FinalReading
  /** Docker's `State.Status`; `unreadable` when the state could not be read or Docker knows no such container. */
  readonly status: Reading<string>
  /** Whether it was running at its reading: false when Docker knows no such container; `unreadable` when the state could not be read. */
  readonly running: Reading<boolean>
  /** `State.ExitCode` when it had exited (`EXITED_CONTAINER_STATUSES`); null while running, when created but never started, or when the state could not be read. */
  readonly exitCode: number | null
  /** Each part that could not be read, once, with why; each was written to the runner log. */
  readonly failedReadings: readonly FailedReading[]
}

/** The SIGKILL step: sent, not sent (the reading showed it not running, or whether it runs is unreadable and it exited on its own), or failed (logged; never a cleanup failure). */
export type RetirementKill =
  | {
      readonly kind: 'sent'
    }
  | {
      readonly kind: 'not-running'
    }
  | {
      readonly kind: 'failed'
      readonly error: string
    }

/** The `docker.log` step: saved at its path, not saved because Docker knows no such container (logged; no file), or failed reading the logs or writing the file (logged). */
export type RetirementLogSave =
  | {
      readonly kind: 'saved'
      readonly path: string
    }
  | {
      readonly kind: 'absent'
    }
  | {
      readonly kind: 'failed'
      readonly error: string
    }

/** The removal step: removed, already gone (no failure), or failed with its cleanup-failure line (logged and listed). */
export type RetirementRemoval =
  | {
      readonly kind: 'removed'
    }
  | {
      readonly kind: 'absent'
    }
  | {
      readonly kind: 'failed'
      readonly line: string
    }

/** A shard's retirement: `no-container` for a shard with no created container (no docker operation), or whose start failed and whose container Docker does not know (its state read only); else its reading and each step's outcome. `reason` is the effective reason, settled before any SIGKILL. */
export type ShardRetirement =
  | {
      readonly kind: 'no-container'
      readonly shard: number
      readonly requested: RetirementReason
      readonly reason: RetirementReason
    }
  | {
      readonly kind: 'retired'
      readonly shard: number
      readonly requested: RetirementReason
      readonly reason: RetirementReason
      readonly reading: ShardFinalReading
      readonly kill: RetirementKill
      readonly logSave: RetirementLogSave
      readonly removal: RetirementRemoval
    }

/** What a run's retirer works with. */
export interface ShardRetirementContext {
  readonly deps: ShardRetirementDeps
  /** The run directory: each shard's result file and `docker.log` are in its `shard-<k>` subdirectory. */
  readonly runDir: string
  /** The runner log; a sink that throws loses only its line. */
  readonly log: RunnerLogSink
  /** The run's state: a failed removal's line is pushed to its `cleanupFailures`. */
  readonly state: Pick<RunState, 'cleanupFailures'>
  readonly allowLogs?: (shard: number, text: string) => boolean
}

/** A run's one retirer, keyed by shard number: the run lifecycle builds one per run. */
export interface ShardRetirer {
  /** The shard's final reading: taken on the first request; every later one, while or after it is taken, gets the same answer with no new read. Null, with no docker operation, for a shard with no created container; null after its state read for a shard whose start failed and whose container Docker does not know. Never rejects. */
  finalReading(shard: RetiredShard): Promise<ShardFinalReading | null>
  /** Retires the shard for `reason`, in the fixed order; every later request, whatever its reason, gets the first one's retirement with no operation. Never rejects. */
  retire(shard: RetiredShard, reason: RetirementReason): Promise<ShardRetirement>
  /** The shard's final reading once taken; null before, and always null for a shard that has none. */
  recordedReading(shard: number): ShardFinalReading | null
  /** The shard's retirement once done; null before. */
  recordedRetirement(shard: number): ShardRetirement | null
}

/** Whether a result file as read holds its end marker: a complete `done` line, scheduling's limit-timer rule over shared runner helpers's reading rule. */
export function resultFileHoldsEndMarker(read: ResultFileRead): boolean {
  return read.kind === 'events' && read.events.some((event) => event.kind === 'done')
}

/**
 * The effective retirement reason: a limit retirement
 * of a shard whose result file (`readResultFile` in its subdirectory) holds
 * its end marker is an end-marker retirement; every other reason stands. Only
 * a limit retirement reads the file. Never taken from an exit code.
 */
export function settleRetirementReason(runDir: string, shard: number, requested: RetirementReason): RetirementReason {
  if (requested.kind !== 'limit') return requested
  return resultFileHoldsEndMarker(readResultFile(shardSubdirectoryPath(runDir, shard))) ? { kind: 'end-marker' } : requested
}

/** Writes one retirement line to the runner log; a sink that throws loses only this line. */
function writeRetirementLog(log: RunnerLogSink, line: string): void {
  try {
    log(line)
  } catch {
    // The step's outcome is still recorded; the log's own failure is not the retirement's.
  }
}

/** Whether a failed docker operation is Docker's answer that it knows no such container. */
function isNoSuchContainer(failure: DockerFailure): boolean {
  return failure.exitCode !== null && failure.error.includes(DOCKER_NO_SUCH_CONTAINER_TEXT)
}

/** One docker operation whose throw, if any, becomes a failure on one line. */
async function settledDockerAnswer<T>(operation: () => Promise<DockerAnswer<T>>): Promise<DockerAnswer<T>> {
  try {
    return await operation()
  } catch (err) {
    return { ok: false, exitCode: null, error: dependencyErrorText(err) }
  }
}

/** admission's container figures, with a throw from a reading dependency failing every figure. */
function readFinalFigures(deps: ShardRetirementDeps, target: FiguresTarget): Pick<ContainerFigures, 'anonBytes' | 'fileBytes' | 'oomKillCount'> {
  try {
    return readContainerFigures(deps, target)
  } catch (err) {
    const failed: ReadingResult<number> = { ok: false, what: `${target.name}'s cgroup`, error: dependencyErrorText(err) }
    return { anonBytes: failed, fileBytes: failed, oomKillCount: failed }
  }
}

/** The container a shard's docker operations name: its full ID when it started, else its name. */
function retiredShardContainer(shard: RetiredShard): string {
  return shard.containerId ?? shard.containerName
}

/**
 * Takes a shard's final reading: one state-form read, then,
 * only when the state was read, figures from its cgroup (none for a
 * container with no main process: it exited on its own, or never started).
 * Null for a shard whose start failed and whose container Docker does not
 * know: it was never created, so it has no final reading. A failed state read,
 * or Docker knowing no such container for a started shard, leaves every part
 * `unreadable`. Never reads the environment; never throws.
 */
async function takeFinalReading(deps: ShardRetirementDeps, docker: DockerContext, target: RetiredShard): Promise<ShardFinalReading | null> {
  const shard = target.start.shard
  const name = target.containerName
  const atMs = deps.clock.now()
  const failedReadings: FailedReading[] = []
  const unreadable = (what: string, error: string): Unreadable => {
    if (!failedReadings.some((failed) => failed.what === what && failed.error === error)) failedReadings.push({ shard, what, error })
    return UNREADABLE_READING
  }
  const state = await settledDockerAnswer(() => inspectContainerState(docker, retiredShardContainer(target)))
  if (state.ok && state.value === null && target.start.kind !== 'started') return null
  if (!state.ok || state.value === null) {
    unreadable(`${name}'s state`, state.ok ? `Docker knows no container ${name}` : dependencyErrorText(state.error))
    const cgroup = unreadable(`${name}'s cgroup`, state.ok ? 'the container does not exist' : 'its state could not be read, so its cgroup cannot be found')
    return {
      shard,
      atMs,
      final: { oomKilled: UNREADABLE_READING, oomKillCount: cgroup, anonBytes: cgroup, fileBytes: cgroup },
      status: UNREADABLE_READING,
      running: state.ok ? false : UNREADABLE_READING,
      exitCode: null,
      failedReadings,
    }
  }
  const container = state.value
  const figures = readFinalFigures(deps, { name, pid: container.pid })
  const part = (reading: ReadingResult<number>): Reading<number> => (reading.ok ? reading.value : unreadable(reading.what, reading.error))
  const exited = !container.running && (EXITED_CONTAINER_STATUSES as readonly string[]).includes(container.status)
  return {
    shard,
    atMs,
    final: { oomKilled: container.oomKilled, oomKillCount: part(figures.oomKillCount), anonBytes: part(figures.anonBytes), fileBytes: part(figures.fileBytes) },
    status: container.status,
    running: container.running,
    exitCode: exited ? container.exitCode : null,
    failedReadings,
  }
}

/** Whether the SIGKILL step sends: the reading shows the container running, or whether it runs is unreadable and the effective reason is not that it exited on its own. */
export function retirementSendsKill(running: Reading<boolean>, reason: RetirementReason): boolean {
  return running === true || (running === UNREADABLE_READING && reason.kind !== 'exited')
}

/** The SIGKILL step (`retirementSendsKill`); a failed kill is logged, never a cleanup failure. */
async function retirementKill(docker: DockerContext, log: RunnerLogSink, target: RetiredShard, reading: ShardFinalReading, reason: RetirementReason): Promise<RetirementKill> {
  if (!retirementSendsKill(reading.running, reason)) return { kind: 'not-running' }
  const killed = await settledDockerAnswer(() => killContainer(docker, retiredShardContainer(target), 'SIGKILL'))
  if (killed.ok) return { kind: 'sent' }
  writeRetirementLog(log, `${SHARD_DIR_PREFIX}${target.start.shard}: SIGKILL to container ${target.containerName} failed: ${killed.error}`)
  return { kind: 'failed', error: killed.error }
}

/** The `docker.log` step: the container's Docker logs written whole into its subdirectory; Docker knowing no such container is absent (logged, no file). */
async function retirementLogSave(docker: DockerContext, context: ShardRetirementContext, target: RetiredShard): Promise<RetirementLogSave> {
  const { log, runDir } = context
  const shard = target.start.shard
  const logs = await settledDockerAnswer(() => readContainerLogs(docker, retiredShardContainer(target)))
  // Never put uncertified stdout, stderr or a failed docker-logs diagnostic
  // on disk. A refusal still lets the caller remove the container.
  if (context.allowLogs && !context.allowLogs(shard, logs.ok ? logs.value : logs.error)) {
    return { kind: 'failed', error: CODEX_LOGIN_RECOVERY }
  }
  if (!logs.ok && isNoSuchContainer(logs)) {
    writeRetirementLog(log, `${SHARD_DIR_PREFIX}${shard}: no ${DOCKER_LOG_FILE_NAME} saved: Docker knows no container ${target.containerName}`)
    return { kind: 'absent' }
  }
  let failure: string
  if (logs.ok) {
    const dir = shardSubdirectoryPath(runDir, shard)
    const written = writeWholeFile(dir, DOCKER_LOG_FILE_NAME, logs.value)
    if (written.ok) return { kind: 'saved', path: join(dir, DOCKER_LOG_FILE_NAME) }
    failure = written.error
  } else {
    failure = `reading the Docker logs of container ${target.containerName} failed: ${logs.error}`
  }
  writeRetirementLog(log, `${SHARD_DIR_PREFIX}${shard}: saving ${DOCKER_LOG_FILE_NAME} failed: ${failure}`)
  return { kind: 'failed', error: failure }
}

/** The removal step: never forced; already gone is absent; a failure is logged and listed as a cleanup failure. */
async function retirementRemoval(docker: DockerContext, context: ShardRetirementContext, target: RetiredShard): Promise<RetirementRemoval> {
  const removed = await settledDockerAnswer(() => removeContainer(docker, retiredShardContainer(target)))
  if (removed.ok) return { kind: 'removed' }
  if (isNoSuchContainer(removed)) return { kind: 'absent' }
  const id = target.containerId === null ? '' : ` (${target.containerId})`
  const line = `removing container ${target.containerName}${id} failed: ${removed.error}`
  writeRetirementLog(context.log, line)
  context.state.cleanupFailures.push(line)
  return { kind: 'failed', line }
}

/**
 * Builds a run's retirer: one final reading and one
 * retirement per shard, both kept by shard number, so concurrent and repeated
 * requests (a limit timer and a run-level stop together) share the first.
 *
 * `retire` settles the effective reason first (`settleRetirementReason`),
 * then: the final reading if not yet taken; SIGKILL while that reading shows
 * the container running, or when whether it runs is unreadable and the
 * effective reason is not `exited` (`retirementSendsKill`); `docker.log`
 * saved; removal. Each step follows the one before; removal follows a failed
 * SIGKILL or log save. Each failed step and each unreadable part of the
 * reading is written to the runner log. A shard with no created container
 * gets no read, no operation and no log line: its retirement is
 * `no-container`, its reason as requested. A shard whose start failed and
 * whose container Docker does not know gets its state read only, one log
 * line, and no final reading: its retirement is `no-container`, its reason
 * as settled.
 */
export function createShardRetirer(context: ShardRetirementContext): ShardRetirer {
  const docker: DockerContext = { spawn: context.deps.spawn, env: childEnvironment(context.deps.env), cwd: context.deps.worktreeRoot }
  const readings = new Map<number, Promise<ShardFinalReading | null>>()
  const takenReadings = new Map<number, ShardFinalReading>()
  const retirements = new Map<number, Promise<ShardRetirement>>()
  const doneRetirements = new Map<number, ShardRetirement>()

  function readingOf(target: RetiredShard): Promise<ShardFinalReading | null> {
    const shard = target.start.shard
    const pending = readings.get(shard)
    if (pending !== undefined) return pending
    const taking = takeFinalReading(context.deps, docker, target).then((reading) => {
      if (reading === null) {
        writeRetirementLog(context.log, `${SHARD_DIR_PREFIX}${shard}: its container failed to start and Docker knows no container ${target.containerName}: no final reading and nothing to retire`)
        return null
      }
      takenReadings.set(shard, reading)
      for (const failed of reading.failedReadings) {
        writeRetirementLog(context.log, `${SHARD_DIR_PREFIX}${shard}: final reading: ${failed.what} ${UNREADABLE_READING}: ${failed.error}`)
      }
      return reading
    })
    readings.set(shard, taking)
    return taking
  }

  async function performRetirement(target: RetiredShard, requested: RetirementReason): Promise<ShardRetirement> {
    const shard = target.start.shard
    if (!target.containerCreated) return { kind: 'no-container', shard, requested, reason: requested }
    const reason = settleRetirementReason(context.runDir, shard, requested)
    if (reason.kind !== requested.kind) {
      writeRetirementLog(context.log, `${SHARD_DIR_PREFIX}${shard}: its ${RESULT_FILE_NAME} holds its end marker, so it is retired at its end marker, not over its limit`)
    }
    const reading = await readingOf(target)
    if (reading === null) return { kind: 'no-container', shard, requested, reason }
    const kill = await retirementKill(docker, context.log, target, reading, reason)
    const logSave = await retirementLogSave(docker, context, target)
    const removal = await retirementRemoval(docker, context, target)
    return { kind: 'retired', shard, requested, reason, reading, kill, logSave, removal }
  }

  return {
    finalReading(target) {
      return target.containerCreated ? readingOf(target) : Promise.resolve(null)
    },
    retire(target, reason) {
      const shard = target.start.shard
      const pending = retirements.get(shard)
      if (pending !== undefined) return pending
      const retiring = performRetirement(target, reason).then((retirement) => {
        doneRetirements.set(shard, retirement)
        return retirement
      })
      retirements.set(shard, retiring)
      return retiring
    },
    recordedReading: (shard) => takenReadings.get(shard) ?? null,
    recordedRetirement: (shard) => doneRetirements.get(shard) ?? null,
  }
}

// ---------------------------------------------------------------------------
// 14. Outcomes, verdict and results
// ---------------------------------------------------------------------------

// --- 14/ : shard subdirectories into script results, shard outcomes, cause texts and end lines, the pass condition ---
//
// first layer, which (the verdict) and (`results.json` and the
// summary) build on: each shard's subdirectory becomes per-script results
// (with script-line rule), each shard gets exactly one
// outcome with its cause and end line, and the run's
// pass condition is decided. Every decision is a pure function
// over data model; the `read*` functions only gather a shard
// subdirectory's `result.txt`, script logs and `docker.log` through
// readers (`readResultFile`, `readFileText`) and hand them to the decisions.

// Script results from a shard subdirectory.

/** The fallback failure line's fixed text, verbatim from `tests/runner.sh` at 946be79. */
export const NO_FAIL_LINE_TEXT = 'exited non-zero without explicit FAIL line'

/** A failing script's line when its log holds no line beginning `FAIL:` or cannot be read: `FAIL: <file name>: exited non-zero without explicit FAIL line`. */
export function noFailLineFallback(fileName: string): string {
  return `${FAIL_PREFIX}${fileName}: ${NO_FAIL_LINE_TEXT}`
}

/**
 * The first line of a script log that begins `FAIL:`, verbatim and without its
 * line feed; null when no line does. The log is split at line
 * feeds and a last line without one counts, as `tests/runner.sh` at 946be79
 * selects with `grep -m1 '^FAIL:'`. A line with any text before `FAIL:` is
 * never taken, and nothing is re-prefixed.
 */
export function firstFailLine(logText: string): string | null {
  const lineStart = FAIL_PREFIX.trimEnd()
  return logText.split('\n').find((line) => line.startsWith(lineStart)) ?? null
}

/** A failing script's line from its log as read: its first FAIL line, else the fallback; a missing or unreadable log gives the fallback. */
export function scriptFailLineOf(fileName: string, log: FileTextRead): string {
  const line = log.kind === 'text' ? firstFailLine(log.text) : null
  return line ?? noFailLineFallback(fileName)
}

/** A script's log in its shard subdirectory, `<file name>.log`. */
export function shardScriptLogPath(shardDir: string, fileName: string): string {
  return join(shardDir, `${fileName}${SCRIPT_LOG_SUFFIX}`)
}

/** One assigned script as its shard's result file records it. */
export interface RecordedScript {
  readonly fileName: string
  /** Its first recorded result (`end` or `notrun`); null when the file records none for it. */
  readonly result: ScriptResult | 'notrun' | null
  /** Its wall time from its `end` line; null without one. */
  readonly seconds: number | null
  /** For a `fail`: its log's first FAIL line, or the fallback; null otherwise. */
  readonly failLine: string | null
  readonly notrunReason?: string
}

/** A shard's result file turned into its assigned scripts' records: missing, unreadable (shared runner helpers's reading rule), or readable. */
export type ShardScriptsRead =
  | {
      readonly kind: 'missing'
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }
  | {
      readonly kind: 'readable'
      /** Whether the file holds the end marker line. */
      readonly endMarker: boolean
      /** One per assigned script, in run order. */
      readonly scripts: readonly RecordedScript[]
      /** The assigned script with `start` but no `end` (nor `notrun`), the last one started if several; null for none. */
      readonly inProgress: string | null
    }

/**
 * A shard's assigned scripts from its result file as read it. `scriptLog` gives a script's log as read; it is asked only for
 * scripts recorded `fail`. Events naming a script not assigned to the shard
 * are left out (`result-coverage` is ); a script's first
 * `end` or `notrun` is its record.
 */
export function shardScriptsOf(resultFile: ResultFileRead, assigned: readonly string[], scriptLog: (fileName: string) => FileTextRead): ShardScriptsRead {
  if (resultFile.kind === 'missing') return { kind: 'missing' }
  if (resultFile.kind === 'unreadable') return { kind: 'unreadable', error: resultFile.error }
  const records = new Map<string, EndEvent | NotRunEvent>()
  const startOrder: string[] = []
  let endMarker = false
  for (const event of resultFile.events) {
    if (event.kind === 'done') endMarker = true
    else if (event.kind === 'start') startOrder.push(event.fileName)
    else if (!records.has(event.fileName)) records.set(event.fileName, event)
  }
  const unfinished = startOrder.filter((fileName) => assigned.includes(fileName) && !records.has(fileName))
  const scripts = assigned.map((fileName): RecordedScript => {
    const record = records.get(fileName)
    if (record === undefined) return { fileName, result: null, seconds: null, failLine: null }
    if (record.kind === 'notrun') return { fileName, result: 'notrun', seconds: null, failLine: null, ...(record.reason ? { notrunReason: record.reason } : {}) }
    const failLine = record.result === 'fail' ? scriptFailLineOf(fileName, scriptLog(fileName)) : null
    return { fileName, result: record.result, seconds: record.seconds, failLine }
  })
  return { kind: 'readable', endMarker, scripts, inProgress: unfinished.at(-1) ?? null }
}

/** Reads a shard subdirectory's `result.txt` and the logs of its failing scripts into its assigned scripts' records. */
export function readShardScripts(shardDir: string, assigned: readonly string[]): ShardScriptsRead {
  return shardScriptsOf(readResultFile(shardDir), assigned, (fileName) => readFileText(shardScriptLogPath(shardDir, fileName)))
}

// Cause texts and end lines. and record causes as
// `ShardCause` values; these builders are the only writers of their texts.

/** `wall-time limit of <m> min exceeded`, m whole minutes the caller has already rounded. Throws for any other m. */
export function wallTimeLimitCauseText(minutes: number): string {
  if (!Number.isSafeInteger(minutes) || minutes < 0) throw new Error(`wallTimeLimitCauseText: not whole minutes: ${minutes}`)
  return `wall-time limit of ${minutes} min exceeded`
}

/** `killed`: a `kill:` fault. */
export function killedCauseText(): string {
  return 'killed'
}

/** The words each run-level stop names itself with in `stopped by <stop>`. */
const STOPPED_BY_WORDS: Readonly<Record<StopKind, string>> = {
  interrupt: 'interrupt',
  'memory-watchdog': 'memory watchdog',
  'run-deadline': 'run deadline',
}

/** `stopped by interrupt`, `stopped by memory watchdog` or `stopped by run deadline`. */
export function stoppedCauseText(by: StopKind): string {
  return `stopped by ${STOPPED_BY_WORDS[by]}`
}

/** `container exited <code>`. Throws for a code that is no integer. */
export function containerExitedCauseText(code: number): string {
  if (!Number.isSafeInteger(code)) throw new Error(`containerExitedCauseText: not an exit code: ${code}`)
  return `container exited ${code}`
}

/** `container failed to start: <detail>`, the detail on one line. */
export function containerFailedToStartCauseText(detail: string): string {
  return `container failed to start: ${dependencyErrorText(detail)}`
}

/** `image marker missing`. */
export function imageMarkerMissingCauseText(): string {
  return 'image marker missing'
}

/** `result file unreadable`. */
export function resultFileUnreadableCauseText(): string {
  return 'result file unreadable'
}

/** `no result file`. */
export function noResultFileCauseText(): string {
  return 'no result file'
}

/** A shard cause's text, through its builder. */
export function shardCauseText(cause: ShardCause): string {
  switch (cause.kind) {
    case 'wall-time-limit':
      return wallTimeLimitCauseText(cause.minutes)
    case 'container-exited':
      return containerExitedCauseText(cause.code)
    case 'killed':
      return killedCauseText()
    case 'stopped':
      return stoppedCauseText(cause.by)
    case 'failed-to-start':
      return containerFailedToStartCauseText(cause.detail)
    case 'image-marker-missing':
      return imageMarkerMissingCauseText()
    case 'no-result-file':
      return noResultFileCauseText()
    case 'result-file-unreadable':
      return resultFileUnreadableCauseText()
  }
}

/**
 * Whether a cause may take the script form of the end line:
 * only `wall-time limit of <m> min exceeded`, `container exited <code>`,
 * `killed` and `stopped by <stop>` do. Every other cause (`container failed to
 * start`, `image marker missing`, `result file unreadable`, `no result file`)
 * always takes the shard form, even with a script in progress.
 */
export function causeTakesScriptEndLine(cause: ShardCause): boolean {
  switch (cause.kind) {
    case 'wall-time-limit':
    case 'container-exited':
    case 'killed':
    case 'stopped':
      return true
    case 'failed-to-start':
    case 'image-marker-missing':
    case 'no-result-file':
    case 'result-file-unreadable':
      return false
  }
}

/** A shard's end line when a script was in progress and the cause takes the script form (`causeTakesScriptEndLine`), `FAIL: <file name>: <cause> in shard-<k>`, ranked as that script's failure. */
export function scriptEndLine(fileName: string, shard: number, cause: ShardCause): string {
  return `${FAIL_PREFIX}${fileName}: ${shardCauseText(cause)} in ${SHARD_DIR_PREFIX}${shard}`
}

/** A shard's end line otherwise, `FAIL: shard-<k>: <cause>`. */
export function shardEndLine(shard: number, cause: ShardCause): string {
  return `${FAIL_PREFIX}${SHARD_DIR_PREFIX}${shard}: ${shardCauseText(cause)}`
}

/** `results.json`'s `end()` for a shard that ended normally with no out-of-memory line. */
export const NORMAL_SHARD_END = 'normal'

// Shard outcomes (replacement rule).

/** The shard evidence an outcome is decided from: the fields scheduling, the memory guard, shard management, fault injection and the run lifecycle fill. */
export type ShardOutcomeEvidence = Pick<ShardEvidence, 'shard' | 'assigned' | 'start' | 'fixedCause' | 'exitCode' | 'oomLine'>

/** One shard's outcome: its `results.json` `endedNormally`, `end()` and `scripts` entries, and its failures. */
export interface ShardOutcome {
  readonly shard: number
  /** Its result file is readable and holds the end marker, whatever exit or recorded stop followed. */
  readonly endedNormally: boolean
  /** The cause precedence chose; null for a shard that ended normally. */
  readonly cause: ShardCause | null
  /** Its out-of-memory line, else its end line, else `normal`. */
  readonly end: string
  /** The failure its `end` line is, classed `out-of-memory`, `script` (a script in progress, with a cause that takes the script form) or `shard`; null when `end` is `normal`. */
  readonly endFailure: Failure | null
  /** One per assigned script, in run order. */
  readonly scripts: readonly ResultsScript[]
  /** Every failure of the shard: `endFailure` when present, then each script recorded `fail` with its failLine, in run order. A `notrun` is never one. */
  readonly failures: readonly Failure[]
}

/** Whether a Docker log's text holds the marker refusal line as a whole line. */
export function holdsMarkerRefusalLine(dockerLogText: string): boolean {
  return dockerLogText.split('\n').includes(MARKER_REFUSAL_LINE)
}

/** Whether a shard subdirectory's saved Docker logs hold the marker refusal line; a missing or unreadable `docker.log` does not. */
export function dockerLogHoldsMarkerRefusal(shardDir: string): boolean {
  const read = readFileText(join(shardDir, DOCKER_LOG_FILE_NAME))
  return read.kind === 'text' && holdsMarkerRefusalLine(read.text)
}

/** A shard ended normally: its result file is readable and holds the end marker. */
export function shardEndedNormally(scripts: ShardScriptsRead): boolean {
  return scripts.kind === 'readable' && scripts.endMarker
}

/**
 * The cause of a shard that did not end normally, the first that applies
 * (1) the cause the runner fixed itself, `fixedCause` (for a
 * shard never created, records the run-level stop's cause there
 *); (2) `container failed to start`;
 * (3) `image marker missing`, only for an exit of 2 with the marker refusal
 * line in its saved Docker logs; (4) `container exited <code>`; (5) `result
 * file unreadable`; (6) `no result file`, which is also the cause when none of
 * the others applies. A runner-made stop's cause is always its recorded one,
 * never the exit code that stop produced.
 */
export function shardCauseOf(evidence: ShardOutcomeEvidence, scripts: ShardScriptsRead, markerRefused: boolean): ShardCause {
  if (evidence.fixedCause !== null) return evidence.fixedCause
  if (evidence.start?.kind === 'failed-to-start') return { kind: 'failed-to-start', detail: evidence.start.detail, fixedByRunner: false }
  if (evidence.exitCode === MARKER_REFUSAL_EXIT_STATUS && markerRefused) return { kind: 'image-marker-missing', fixedByRunner: false }
  if (evidence.exitCode !== null) return { kind: 'container-exited', code: evidence.exitCode, fixedByRunner: false }
  if (scripts.kind === 'unreadable') return { kind: 'result-file-unreadable', fixedByRunner: false }
  return { kind: 'no-result-file', fixedByRunner: false }
}

/**
 * A shard's end failure: its out-of-memory line when it has one, else its end
 * line when it did not end normally, else none. The
 * end line takes the script form, classed `script`, only with a script in
 * progress and a cause that `causeTakesScriptEndLine` allows; otherwise it
 * takes the shard form, classed `shard`.
 */
function shardEndFailure(evidence: ShardOutcomeEvidence, cause: ShardCause | null, inProgress: string | null): Failure | null {
  const shard = evidence.shard
  if (evidence.oomLine !== null) return { line: evidence.oomLine, shard, failureClass: { kind: 'out-of-memory' } }
  if (cause === null) return null
  if (inProgress !== null && causeTakesScriptEndLine(cause)) return { line: scriptEndLine(inProgress, shard, cause), shard, failureClass: { kind: 'script', fileName: inProgress } }
  return { line: shardEndLine(shard, cause), shard, failureClass: { kind: 'shard' } }
}

/**
 * Decides one shard's outcome. A shard that ended
 * normally has no cause, and its end is its out-of-memory line or `normal`.
 * Any other shard gets the cause `shardCauseOf` chooses, and its end line is
 * `FAIL: <file name>: <cause> in shard-<k>` when its readable result file has
 * a script in progress and the cause takes the script form
 * (`causeTakesScriptEndLine`), else `FAIL: shard-<k>: <cause>`; an
 * out-of-memory line takes the place of either. Each assigned script without
 * a result is `notrun`; the script in progress at an abnormal end is `fail`
 * with no seconds, its failLine the shard's end, whichever form it takes (its
 * failure is the end failure, never a second one); every other result stays
 * as recorded.
 */
export function decideShardOutcome(evidence: ShardOutcomeEvidence, scripts: ShardScriptsRead, markerRefused: boolean): ShardOutcome {
  const endedNormally = shardEndedNormally(scripts)
  const cause = endedNormally ? null : shardCauseOf(evidence, scripts, markerRefused)
  const records = scripts.kind === 'readable' ? scripts.scripts : []
  const inProgress = !endedNormally && scripts.kind === 'readable' ? scripts.inProgress : null
  const endFailure = shardEndFailure(evidence, cause, inProgress)
  const shard = evidence.shard
  const results = evidence.assigned.map((fileName): ResultsScript => {
    if (fileName === inProgress) return { script: fileName, shard, result: 'fail', seconds: null, failLine: endFailure?.line ?? null }
    const record = records.find((recorded) => recorded.fileName === fileName)
    if (record === undefined || record.result === null || record.result === 'notrun') return { script: fileName, shard, result: 'notrun', seconds: null, failLine: null, ...(record?.notrunReason ? { notrunReason: record.notrunReason } : {}) }
    return { script: fileName, shard, result: record.result, seconds: record.seconds, failLine: record.failLine }
  })
  const scriptFailures = results.flatMap((result): Failure[] =>
    result.result === 'fail' && result.script !== inProgress && result.failLine !== null
      ? [{ line: result.failLine, shard, failureClass: { kind: 'script', fileName: result.script } }]
      : [],
  )
  return {
    shard,
    endedNormally,
    cause,
    end: endFailure?.line ?? NORMAL_SHARD_END,
    endFailure,
    scripts: results,
    failures: endFailure === null ? scriptFailures : [endFailure, ...scriptFailures],
  }
}

/**
 * Reads a shard's subdirectory and decides its outcome: `result.txt` and the
 * failing scripts' logs through `readShardScripts`, and `docker.log` only when
 * the container exited 2. A shard never created takes its cause only from
 * `fixedCause`, where records the run-level stop's cause.
 */
export function readShardOutcome(evidence: ShardOutcomeEvidence, shardDir: string): ShardOutcome {
  const scripts = readShardScripts(shardDir, evidence.assigned)
  const markerRefused = evidence.exitCode === MARKER_REFUSAL_EXIT_STATUS && dockerLogHoldsMarkerRefusal(shardDir)
  return decideShardOutcome(evidence, scripts, markerRefused)
}

// The pass condition.

/** test-1's number: the script every shard runs first. */
const EVERY_SHARD_SCRIPT_NUMBER = 1

/** What the pass condition is decided over. Cleanup failures are never an input. */
export interface PassInputs {
  /** The run's expected scripts, file names, test-1 included. */
  readonly expectedScripts: readonly string[]
  /** The shards used, by number. */
  readonly shardsUsed: readonly number[]
  /** The shard outcomes. */
  readonly outcomes: readonly ShardOutcome[]
  /** Every other failure: the first run-level line, an image build line, the integrity failures. */
  readonly otherFailures: readonly Failure[]
}

/**
 * Whether the run passes: no failure line exists (no other
 * failure, and no shard has a script line, an end line or an out-of-memory
 * line); no script entry is `notrun`; test-1 passed in every shard used; and
 * every other expected script passed. Expected scripts without test-1 never
 * pass. A dependent recorded `notrun` after its prerequisite failed adds no
 * failure line of its own: the prerequisite's is the only one,
 * and the `notrun` alone already fails the run.
 */
export function runPasses(inputs: PassInputs): boolean {
  if (inputs.otherFailures.length > 0) return false
  if (inputs.outcomes.some((outcome) => outcome.failures.length > 0)) return false
  const entries = inputs.outcomes.flatMap((outcome) => outcome.scripts)
  if (entries.some((entry) => entry.result === 'notrun')) return false
  const passedIn = (fileName: string, shard: number | null): boolean =>
    entries.some((entry) => entry.script === fileName && entry.result === 'pass' && (shard === null || entry.shard === shard))
  const testOne = inputs.expectedScripts.find((fileName) => fileNameNumber(fileName) === EVERY_SHARD_SCRIPT_NUMBER)
  if (testOne === undefined) return false
  if (!inputs.shardsUsed.every((shard) => passedIn(testOne, shard))) return false
  return inputs.expectedScripts.every((fileName) => passedIn(fileName, null))
}

// --- 14/ : the failure ranking, the verdict line, its SELECTIVE prefix and the double guard ---
//
// Every failure of the run ranked into one list by the contract precedence,
// and the one verdict line built from it in the shape the invocation calls for
//. Pure functions over data model and
// outcomes. Which run-level stop came first, and writing `verdict.txt`, are
// .

// The failure ranking.

/** Each failure class's tier in the contract precedence, highest first; within a tier the order is `compareFailures`'. */
const FAILURE_TIERS: Readonly<Record<FailureClass['kind'], number>> = {
  'run-level-stop': 0,
  'image-build': 1,
  integrity: 2,
  'out-of-memory': 3,
  shard: 4,
  script: 5,
}

/** The failure classes a shard outcome's failures take (T1's `ShardOutcome.failures`); each carries its shard. */
const SHARD_OUTCOME_FAILURE_KINDS: readonly FailureClass['kind'][] = ['out-of-memory', 'shard', 'script']

/** A failure's tier in the contract precedence, 0 highest: run-level stop, image build, integrity, out-of-memory, other `shard-<k>`, script. */
export function failureTier(failure: Failure): number {
  return FAILURE_TIERS[failure.failureClass.kind]
}

/**
 * Compares two failures in the contract precedence: by tier
 * first; out-of-memory and other `shard-<k>` lines by shard number; script
 * failures, a `… in shard-<k>` end line among them, in canonical order
 * of their scripts, then by shard number, so test-1's lowest shard comes
 * first. Run-level, image-build and integrity failures compare equal within
 * their tier, whatever shard an integrity failure carries, so a stable sort
 * keeps their given order (for the integrity failures).
 */
export function compareFailures(a: Failure, b: Failure): number {
  const tier = failureTier(a) - failureTier(b)
  if (tier !== 0) return tier
  if (!SHARD_OUTCOME_FAILURE_KINDS.includes(a.failureClass.kind)) return 0
  if (a.failureClass.kind === 'script' && b.failureClass.kind === 'script') {
    const order = compareCanonical(a.failureClass.fileName, b.failureClass.fileName)
    if (order !== 0) return order
  }
  return (a.shard ?? 0) - (b.shard ?? 0)
}

/** The first run-level stop's line as a failure, classed `run-level-stop`, with no shard. */
export function runLevelFailure(line: string): Failure {
  return { line, shard: null, failureClass: { kind: 'run-level-stop' } }
}

/** The image build failure's line as a failure, classed `image-build`, with no shard. */
export function imageBuildFailure(line: string): Failure {
  return { line, shard: null, failureClass: { kind: 'image-build' } }
}

/** Every failure source of a run, each from the component that owns it. */
export interface FailureSources {
  /** The first run-level stop's line (the run lifecycle); null for none. */
  readonly runLevelLine: string | null
  /** The image build failure's line (image preparation); null for none. */
  readonly imageBuildLine: string | null
  /** The integrity failures in the contract order (integrity checks), each classed `integrity`, each with its shard number or null; ranking keeps this order exactly. */
  readonly integrityFailures: readonly Failure[]
  /** The shard outcomes (T1). */
  readonly outcomes: readonly ShardOutcome[]
}

/** The failures outside the shard outcomes, in tier order: the run-level line, the image build line, then the integrity failures as given. These are `PassInputs.otherFailures`. */
export function otherFailuresOf(sources: FailureSources): Failure[] {
  const runLevel = sources.runLevelLine === null ? [] : [runLevelFailure(sources.runLevelLine)]
  const imageBuild = sources.imageBuildLine === null ? [] : [imageBuildFailure(sources.imageBuildLine)]
  return [...runLevel, ...imageBuild, ...sources.integrityFailures]
}

/**
 * Throws unless a failure is of one of the classes its source gives, and
 * unless an out-of-memory, shard or script failure carries a shard. An
 * integrity failure carries a shard number or null ; run-level and
 * image-build entries never reach this check, as `runLevelFailure` and
 * `imageBuildFailure` build them shardless.
 */
function checkFailureSource(failure: Failure, kinds: readonly FailureClass['kind'][], source: string): void {
  const kind = failure.failureClass.kind
  if (!kinds.includes(kind)) throw new Error(`rankFailures: ${source} holds a failure classed ${kind}: ${failure.line}`)
  if (SHARD_OUTCOME_FAILURE_KINDS.includes(kind) && failure.shard === null) throw new Error(`rankFailures: a failure classed ${kind} with shard ${failure.shard}: ${failure.line}`)
}

/**
 * Every failure of the run, ranked by the contract precedence (
 * `failures`): the first run-level stop; the image build failure; the
 * integrity failures in exactly their given order , never
 * reordered by shard; out-of-memory lines by shard number (`out-of-memory
 * status unreadable` with the kill lines); other `shard-<k>` lines by shard
 * number; script failures in canonical order, test-1's by ascending shard.
 * Every failure is kept, each once: a shard's end line is already its only
 * entry for the script in progress, and `notrun` is never one .
 * Run-level and image-build entries are built shardless by `runLevelFailure`
 * and `imageBuildFailure`; an integrity entry carries its shard number or
 * null, as gives it; every other entry carries its shard. Throws for an
 * input failure of the wrong class, and for an out-of-memory, shard or script
 * failure without a shard.
 */
export function rankFailures(sources: FailureSources): Failure[] {
  for (const failure of sources.integrityFailures) checkFailureSource(failure, ['integrity'], 'the integrity failures')
  const shardFailures = sources.outcomes.flatMap((outcome) => outcome.failures)
  for (const failure of shardFailures) checkFailureSource(failure, SHARD_OUTCOME_FAILURE_KINDS, 'a shard outcome')
  return [...otherFailuresOf(sources), ...shardFailures].sort(compareFailures)
}

// The verdict line.

/** The verdict of a passing full run without `--inject`, and the word a passing selective or injected run's verdict ends with. */
export const PASS_VERDICT = 'PASS'

/**
 * The `SELECTIVE (<scripts>)` list: the run's
 * scripts, file names or number forms, as number forms in canonical order,
 * separated by single spaces. Throws for a name that is neither form, for two
 * names of one number, and for a list without test-1.
 */
export function selectiveScriptsText(scripts: readonly string[]): string {
  const numberForms = scripts.map((name) => {
    const form = classifyScriptName(name)
    if (form.kind === 'neither') throw new Error(`selectiveScriptsText: not a script name: ${name}`)
    return form.numberForm
  })
  const duplicate = numberForms.find((numberForm, index) => numberForms.indexOf(numberForm) !== index)
  if (duplicate !== undefined) throw new Error(`selectiveScriptsText: ${duplicate} given twice`)
  const testOne = numberFormOf(EVERY_SHARD_SCRIPT_NUMBER)
  if (!numberForms.includes(testOne)) throw new Error(`selectiveScriptsText: the scripts do not hold ${testOne}`)
  return sortCanonical(numberForms).join(' ')
}

/** The selective verdict's prefix, `SELECTIVE (<scripts>): `; throws as `selectiveScriptsText` does. */
export function selectiveVerdictPrefix(scripts: readonly string[]): string {
  return `SELECTIVE (${selectiveScriptsText(scripts)}): `
}

/**
 * Throws unless every script the invocation selects is in the run's scripts,
 * compared by number form, so the `SELECTIVE` list always holds every
 * selected script. Throws for a selected name that is neither
 * form; a name in `scripts` that is neither form is `selectiveScriptsText`'s
 * to reject.
 */
function checkSelectedScriptsListed(selected: readonly string[], scripts: readonly string[]): void {
  const listed = new Set(scripts.flatMap((name) => {
    const form = classifyScriptName(name)
    return form.kind === 'neither' ? [] : [form.numberForm]
  }))
  for (const name of selected) {
    const form = classifyScriptName(name)
    if (form.kind === 'neither') throw new Error(`buildVerdictLine: the invocation selects a name that is not a script: ${name}`)
    if (!listed.has(form.numberForm)) throw new Error(`buildVerdictLine: the scripts do not hold the selected ${form.numberForm}`)
  }
}

/** What the verdict line is built from. */
export interface VerdictInputs {
  /** The invocation: its run kind, gate eligibility and normalized faults decide the shape (shared runner helpers's rules). */
  readonly invocation: Invocation
  /**
   * The run's resolved, de-duplicated expected scripts, file names or number
   * forms for a selective run. A full gate must include the canonical Test 41 file.
   */
  readonly scripts: readonly string[]
  /** Required only for a bare PASS. */
  readonly gateEvidence?: CodexGateEvidence
  /** The pass condition, `runPasses`. */
  readonly passed: boolean
  /** Every failure, ranked, `rankFailures`. */
  readonly ranked: readonly Failure[]
}

/**
 * The run's verdict line, one line without a line feed: `PASS` when the run passes, else the top-ranked failure's line
 * verbatim (a CRLF script line keeps its `\r`); then, for a selective run, the
 * `SELECTIVE (<scripts>): ` prefix; then, for an injected run, the
 * `INJECTED (<faults>): ` wrapper outside it. A full run without `--inject`
 * keeps today's shape: `PASS`, the failing script's first `FAIL:` line, or the
 * fallback line.
 *
 * The double guard: every input that does not make sense is an internal error
 * that throws, never a verdict. A passing run with a failure line, a failing
 * run with no failure line, a top line that does not begin `FAIL:` or holds a
 * line feed, a selective run whose scripts lack test-1 or a selected script,
 * and a bare `PASS` without a gate-eligible invocation and verified Test 41 all throw.
 */
export function buildVerdictLine(inputs: VerdictInputs): string {
  const { invocation, ranked } = inputs
  let line: string
  if (inputs.passed) {
    if (ranked.length > 0) throw new Error(`buildVerdictLine: a passing run with ${ranked.length} failure line(s)`)
    line = PASS_VERDICT
  } else {
    const top = ranked[0]
    if (top === undefined) throw new Error('buildVerdictLine: a failing run with no failure line')
    if (!top.line.startsWith(FAIL_PREFIX.trimEnd())) throw new Error(`buildVerdictLine: the top failure line does not begin FAIL: ${top.line}`)
    if (top.line.includes('\n')) throw new Error('buildVerdictLine: the top failure line holds a line feed')
    line = top.line
  }
  if (isSelectiveRun(invocation)) {
    const prefix = selectiveVerdictPrefix(inputs.scripts)
    checkSelectedScriptsListed(invocation.scripts, inputs.scripts)
    line = `${prefix}${line}`
  }
  if (isInjectedRun(invocation)) line = `${injectedVerdictPrefix(invocation.faults)}${line}`
  if (line === PASS_VERDICT) {
    if (!isGateEligible(invocation)) throw new Error('buildVerdictLine: exactly PASS for a run that may not gate')
    if (!inputs.scripts.includes(FULL_CODEX_SCRIPT) || !inputs.gateEvidence) throw new Error('buildVerdictLine: missing Test 41 gate evidence')
    const error = codexEvidenceError(inputs.gateEvidence, true)
    if (error) throw new Error(`buildVerdictLine: ${error}`)
  }
  return line
}

// --- 14/ : the timing summary, the results.json value, summary.txt and their one redacted writer ---
//
// The run's record: the timing summary placed in its
// fixed order from the lines other sections produce, the `results.json` value
// with every key filled by its rule, the human-readable `summary.txt` rendered
// from that value, and the one writer of both files, which applies the
// injected redactor to all their content and replaces each whole
// through a temporary file in the run directory and a rename (
// step 5). calls the writer at end-of-run step 5 and again
// on a stop during the end-of-run sequence. The assembler takes the verdict
// line and the ranked failures as given.

// The timing summary.

/** Each line break a given timing line may hold: CRLF, LF or CR. */
const GIVEN_LINE_BREAK_PATTERN = /\r\n|\r|\n/

/** The timing summary's line groups, each as its owning section gives it; T3 only places them. */
export interface TimingSummaryGroups {
  /** The shard-count line (admission); every run has one. */
  readonly shardCountLine: string
  /** The build time with its base-build part, each shard's time and the total (scheduling). */
  readonly runTimes: readonly string[]
  /** Each script's time (scheduling). */
  readonly scriptTimes: readonly string[]
  /** The duration-table block under its introducing line, its real tab characters kept (scheduling). */
  readonly durationTableBlock: readonly string[]
  /** The `slow:` lines (scheduling). */
  readonly slowLines: readonly string[]
  /** The table notes (scheduling). */
  readonly tableNotes: readonly string[]
  /**
   * The cap line with its suffix , placed only in a full
   * run. A full run always passes one (`unknown` form covers a run
   * with no readings); null only for a selective run, which gets no cap line.
   */
  readonly capLine: string | null
}

/** A given text's lines: split at every line break, an empty line dropped, so a trailing line break or an empty text adds no blank line. Tabs and every other character stay. */
function givenLines(text: string): string[] {
  return text.split(GIVEN_LINE_BREAK_PATTERN).filter((line) => line !== '')
}

/**
 * The timing summary in print order: the shard-count line;
 * the build time with its base-build part, each shard's time and the total;
 * each script's time; the duration-table block, the `slow:` lines and the
 * table notes; and, for a full run (injected or not), the cap line, which a
 * selective run never gets. An empty group, or a null cap
 * line, adds no line. Every element is one line: a given text holding line breaks is split
 * into its lines, and no element is empty or holds a line break.
 */
export function assembleTimingSummary(groups: TimingSummaryGroups, runKind: RunKind): string[] {
  const ordered: readonly (string | null)[] = [
    groups.shardCountLine,
    ...groups.runTimes,
    ...groups.scriptTimes,
    ...groups.durationTableBlock,
    ...groups.slowLines,
    ...groups.tableNotes,
    runKind === 'full' ? groups.capLine : null,
  ]
  return ordered.flatMap((text) => (text === null ? [] : givenLines(text)))
}

// The results.json value.

/** `inspectionError` for a shard whose container never started: never created, or failed to start. */
export const CONTAINER_NEVER_STARTED_TEXT = 'container never started'

/** `inspectionError` for a started shard with no inspection data and no failed read recorded, such as one whose read a stop prevented. */
export const INSPECTION_NOT_READ_TEXT = 'inspection data not read'

/**
 * The shard evidence a `shards` entry takes as it is:
 * assignment figures, readings, start, image and inspection (its
 * `inspectionError` being the last failed read's error as recorded, any
 * form), and in-shard records. A `ShardEvidence` is one.
 */
export type ResultsShardEvidence = Pick<
  ShardEvidence,
  | 'shard'
  | 'assigned'
  | 'expectedSeconds'
  | 'limitMinutes'
  | 'seconds'
  | 'anonPeak'
  | 'peakPids'
  | 'final'
  | 'failedReadings'
  | 'packageSha256'
  | 'dependencyFingerprint'
  | 'imageId'
  | 'inspection'
  | 'inspectionError'
  | 'start'
>

/** One shard: its evidence and its outcome (T1), both of the same shard. */
export interface ResultsShardInput {
  readonly evidence: ResultsShardEvidence
  readonly outcome: ShardOutcome
}

/** The modes `modes` records, as read: permission bits (a full `st_mode` is accepted; only its low twelve bits count). */
export interface RunModes {
  /** The run directory's. */
  readonly runDir: number
  /** The tarball's; null when no tarball was packed. */
  readonly tarball: number | null
  /** Each shard subdirectory's name to its mode. */
  readonly shardDirs: Readonly<Record<string, number>>
}

/** Everything `results.json` is assembled from, each value from the component that owns it. */
export interface ResultsInputs {
  readonly codexNative?: CodexImageProof | null
  readonly codexModel?: string | null
  readonly runId: string
  /** The runner's PID. */
  readonly pid: number
  /** The invocation: `args`, the run kind and the normalized faults (shared runner helpers). */
  readonly invocation: Invocation
  /** The run's tarball hash (image preparation); null when no tarball was packed. */
  readonly packageSha256: string | null
  /** The run's images (image preparation). */
  readonly images: Pick<ImageState, 'pinnedId' | 'driftId' | 'retagId' | 'retagMoved'>
  /** The verdict line (T2), as given; the writer redacts it. */
  readonly verdict: string
  /** One per shard, in any order; written in shard order. */
  readonly shards: readonly ResultsShardInput[]
  /** admission's figures. */
  readonly shardCount: ResultsShardCount
  /** the memory guard's figures; in a selective run every key but `usedBytes` is written null. */
  readonly cap: ResultsCap
  /** the memory guard's working-set readings. */
  readonly workingSet: ResultsWorkingSet
  /** The run's failed-reading count (the memory guard). */
  readonly failedReadings: number
  /** The modes as read (the run lifecycle). */
  readonly modes: RunModes
  /** Every failure, ranked (T2's `rankFailures`); cleanup failures are never among them. */
  readonly failures: readonly Failure[]
  /** The skipped checks (integrity checks). */
  readonly skippedChecks: readonly IntegrityCheck[]
  /** Each cleanup failure's line (image preparation). */
  readonly cleanupFailures: readonly string[]
  /** The build, base-build and total times (the run lifecycle). */
  readonly timing: ResultsTiming
  /** The timing summary's groups, placed by `assembleTimingSummary`. */
  readonly timingGroups: TimingSummaryGroups
}

/** A mode as `modes` writes it: its permission bits as a four-digit octal string, 0700 as `"0700"`. Throws for a value that is no mode. */
export function octalModeText(mode: number): string {
  if (!Number.isSafeInteger(mode) || mode < 0) throw new Error(`octalModeText: not a mode: ${mode}`)
  return (mode & 0o7777).toString(8).padStart(4, '0')
}

/**
 * A shard's `inspectionError`: null when it has
 * inspection data; `container never started` for a shard never created or
 * that failed to start; otherwise the last failed read's error on one line,
 * or `INSPECTION_NOT_READ_TEXT` when no failed read was recorded.
 */
export function inspectionErrorOf(evidence: Pick<ShardEvidence, 'start' | 'inspection' | 'inspectionError'>): string | null {
  if (evidence.inspection !== null) return null
  if (evidence.start?.kind !== 'started') return CONTAINER_NEVER_STARTED_TEXT
  const error = evidence.inspectionError === null ? '' : dependencyErrorText(evidence.inspectionError)
  return error === '' ? INSPECTION_NOT_READ_TEXT : error
}

/** Inspection data with exactly fields. */
function resultsInspectionOf(inspection: InspectionData): InspectionData {
  return {
    name: inspection.name,
    imageId: inspection.imageId,
    ...(inspection.codexTmpfs ? { codexTmpfs: inspection.codexTmpfs } : {}),
    mounts: inspection.mounts.map((mount) => ({ source: mount.source, target: mount.target, readOnly: mount.readOnly })),
    networkMode: inspection.networkMode,
    pidMode: inspection.pidMode,
    ipcMode: inspection.ipcMode,
    privileged: inspection.privileged,
    memoryBytes: inspection.memoryBytes,
    memorySwapBytes: inspection.memorySwapBytes,
    pidsLimit: inspection.pidsLimit,
    nanoCpus: inspection.nanoCpus,
    labels: { ...inspection.labels },
    autoRemove: inspection.autoRemove,
  }
}

/** One `shards` entry, exactly its keys: the evidence's figures, the outcome's `endedNormally` and `end()`, and `inspectionError` by its rule. Throws when the evidence and the outcome are of different shards. */
function resultsShardOf(input: ResultsShardInput): ResultsShard {
  const { evidence, outcome } = input
  if (outcome.shard !== evidence.shard) throw new Error(`assembleResults: shard-${evidence.shard}'s evidence paired with shard-${outcome.shard}'s outcome`)
  return {
    shard: evidence.shard,
    assigned: [...evidence.assigned],
    expectedSeconds: evidence.expectedSeconds,
    limitMinutes: evidence.limitMinutes,
    endedNormally: outcome.endedNormally,
    end: outcome.end,
    seconds: evidence.seconds,
    anonPeak: { bytes: evidence.anonPeak.bytes, pageCacheBytes: evidence.anonPeak.pageCacheBytes, mark: evidence.anonPeak.mark },
    peakPids: evidence.peakPids,
    final: { oomKilled: evidence.final.oomKilled, oomKillCount: evidence.final.oomKillCount },
    failedReadings: evidence.failedReadings,
    packageSha256: evidence.packageSha256,
    dependencyFingerprint: evidence.dependencyFingerprint,
    imageId: evidence.imageId,
    inspection: evidence.inspection === null ? null : resultsInspectionOf(evidence.inspection),
    inspectionError: inspectionErrorOf(evidence),
  }
}

/** `cap`, exactly its keys; in a selective run every key but `usedBytes` is null. */
function resultsCapOf(cap: ResultsCap, runKind: RunKind): ResultsCap {
  const full = runKind === 'full'
  return {
    usedBytes: cap.usedBytes,
    peakBytes: full ? cap.peakBytes : null,
    peakShard: full ? cap.peakShard : null,
    peakPageCacheBytes: full ? cap.peakPageCacheBytes : null,
    peakFromKill: full ? cap.peakFromKill : null,
    derivedBytes: full ? cap.derivedBytes : null,
    suffix: full ? cap.suffix : null,
  }
}

/** A working-set reading, exactly its keys, or null when not read. */
function resultsWorkingSetReadingOf(reading: WorkingSetReading | null): WorkingSetReading | null {
  return reading === null ? null : { bytes: reading.bytes, anonBytes: reading.anonBytes, activeFileBytes: reading.activeFileBytes }
}

/** `modes`: each mode as a four-digit octal string. */
function resultsModesOf(modes: RunModes): ResultsModes {
  return {
    runDir: octalModeText(modes.runDir),
    tarball: modes.tarball === null ? null : octalModeText(modes.tarball),
    shardDirs: Object.fromEntries(Object.entries(modes.shardDirs).map(([name, mode]) => [name, octalModeText(mode)])),
  }
}

/**
 * The `results.json` value, every key of the contract filled by its rule and
 * nothing more: `version` 1; the images' IDs; the verdict line as given;
 * `invocation` with `args` as given, `selective` and the normalized faults'
 * texts; `scripts`, one per assigned script per shard (test-1 once per shard),
 * in shard order then run order, from outcomes; `shards` in shard order,
 * with `endedNormally` and `end()` and `inspectionError` by its rule; `cap`
 * nulled but `usedBytes` in a selective run; `modes` as four-digit octal
 * strings; `failures` the ranked list as given, each its `line` and `shard`;
 * and `timingSummary` from `assembleTimingSummary`. Redaction is the writer's.
 * Serialize it with `serializeResults`, which throws for a value off its
 * shape (a count that is no whole number, say). Throws when a shard's evidence
 * and outcome are of different shards, or a mode is no mode.
 */
export function assembleResults(inputs: ResultsInputs): Results {
  const runKind = runKindOf(inputs.invocation)
  const shards = [...inputs.shards].sort((a, b) => a.evidence.shard - b.evidence.shard)
  return {
    version: RESULTS_FORMAT_VERSION,
    runId: inputs.runId,
    pid: inputs.pid,
    packageSha256: inputs.packageSha256,
    codexNative: inputs.codexNative ?? null,
    codexModel: inputs.codexModel ?? null,
    images: { pinned: inputs.images.pinnedId, drift: inputs.images.driftId, retag: inputs.images.retagId, retagMoved: inputs.images.retagMoved },
    verdict: inputs.verdict,
    invocation: { args: [...inputs.invocation.args], selective: runKind === 'selective', faults: inputs.invocation.faults.map(faultText) },
    scripts: shards.flatMap(({ outcome }) =>
      outcome.scripts.map((entry) => ({ script: entry.script, shard: entry.shard, result: entry.result, seconds: entry.seconds, failLine: entry.failLine, ...(entry.notrunReason ? { notrunReason: entry.notrunReason } : {}) })),
    ),
    shards: shards.map(resultsShardOf),
    shardCount: {
      requested: inputs.shardCount.requested,
      effective: inputs.shardCount.effective,
      admitted: inputs.shardCount.admitted,
      started: inputs.shardCount.started,
      reasons: [...inputs.shardCount.reasons],
    },
    cap: resultsCapOf(inputs.cap, runKind),
    workingSet: {
      before: resultsWorkingSetReadingOf(inputs.workingSet.before),
      peak: resultsWorkingSetReadingOf(inputs.workingSet.peak),
      after: resultsWorkingSetReadingOf(inputs.workingSet.after),
    },
    failedReadings: inputs.failedReadings,
    modes: resultsModesOf(inputs.modes),
    failures: inputs.failures.map((failure) => ({ line: failure.line, shard: failure.shard })),
    skippedChecks: [...inputs.skippedChecks],
    cleanupFailures: [...inputs.cleanupFailures],
    timing: { buildSeconds: inputs.timing.buildSeconds, baseBuildSeconds: inputs.timing.baseBuildSeconds, totalSeconds: inputs.timing.totalSeconds },
    timingSummary: assembleTimingSummary(inputs.timingGroups, runKind),
  }
}

// summary.txt.

/** How the summary shows an absent value. */
const SUMMARY_NONE = 'none'

/** The line that introduces the timing-summary lines, which follow it verbatim. */
export const SUMMARY_TIMING_HEADING = 'timing summary:'

/** The indent of a listed item in the summary. */
const SUMMARY_INDENT = '  '

/** A value, or `none` for null. */
function shownOrNone(value: string | number | null): string {
  return value === null ? SUMMARY_NONE : String(value)
}

/** A list joined by a comma and a space, or `none` when empty. */
function listOrNone(items: readonly string[]): string {
  return items.length === 0 ? SUMMARY_NONE : items.join(', ')
}

/** `yes` or `no`. */
function yesNo(value: boolean): string {
  return value ? 'yes' : 'no'
}

/** A byte count as whole bytes, with its GiB to two decimal places. */
function bytesText(bytes: number): string {
  return `${bytes} bytes (${(bytes / GIB_BYTES).toFixed(2)} GiB)`
}

/** A byte count, or `none` for null. */
function bytesOrNone(bytes: number | null): string {
  return bytes === null ? SUMMARY_NONE : bytesText(bytes)
}

/** Seconds, or `none` for null. */
function secondsOrNone(seconds: number | null): string {
  return seconds === null ? SUMMARY_NONE : `${seconds} s`
}

/** A working-set reading with its parts, or `not read`. */
function workingSetText(reading: WorkingSetReading | null): string {
  if (reading === null) return 'not read'
  return `${bytesText(reading.bytes)}, anon ${bytesText(reading.anonBytes)}, active page cache ${bytesText(reading.activeFileBytes)}`
}

/** Shard subdirectory names in shard order: `shard-2` before `shard-10`. */
function compareShardDirNames(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true })
}

/** The summary's opening lines: the run, the verdict, the invocation, the package and the images. */
function summaryHeadLines(results: Results): string[] {
  const { images, invocation } = results
  return [
    `/ci run ${results.runId}, runner pid ${results.pid}, results format version ${results.version}`,
    `verdict: ${results.verdict}`,
    `invocation: /ci${invocation.args.map((arg) => ` ${shellQuoted(arg)}`).join('')}`,
    `run kind: ${invocation.selective ? 'selective' : 'full'}`,
    `faults: ${listOrNone(invocation.faults)}`,
    `package sha256: ${shownOrNone(results.packageSha256)}`,
    `images: pinned ${shownOrNone(images.pinned)}, drift ${shownOrNone(images.drift)}, retag ${shownOrNone(images.retag)}; retag moved the -test tag: ${yesNo(images.retagMoved)}`,
  ]
}

/** Every failure with its shard, the skipped checks and the cleanup failures. */
function summaryProblemLines(results: Results): string[] {
  return [
    `failures: ${results.failures.length}`,
    ...results.failures.map((failure) => `${SUMMARY_INDENT}${failure.shard === null ? 'run' : `${SHARD_DIR_PREFIX}${failure.shard}`}: ${failure.line}`),
    `skipped checks: ${listOrNone(results.skippedChecks)}`,
    `cleanup failures: ${results.cleanupFailures.length}`,
    ...results.cleanupFailures.map((line) => `${SUMMARY_INDENT}${line}`),
  ]
}

/** One shard's lines: every `shards` value but `inspection` and `failedReadings` (which the failed-readings line gives). */
function summaryShardLines(shard: ResultsShard): string[] {
  const item = `${SUMMARY_INDENT}${SUMMARY_INDENT}`
  const peak = shard.anonPeak
  const mark = peak.mark === null ? '' : `, ${peak.mark}`
  return [
    `${SUMMARY_INDENT}${SHARD_DIR_PREFIX}${shard.shard}:`,
    `${item}assigned: ${listOrNone(shard.assigned)}`,
    `${item}expected time: ${shard.expectedSeconds} s; wall-time limit: ${shard.limitMinutes} min`,
    `${item}ended normally: ${yesNo(shard.endedNormally)}`,
    `${item}end: ${shard.end}`,
    `${item}wall time: ${secondsOrNone(shard.seconds)}`,
    `${item}anon peak: ${bytesOrNone(peak.bytes)}, page cache ${bytesOrNone(peak.pageCacheBytes)}${mark}`,
    `${item}peak PIDs: ${shownOrNone(shard.peakPids)}`,
    `${item}final reading: OOM killed ${String(shard.final.oomKilled)}, kill count ${String(shard.final.oomKillCount)}`,
    `${item}package sha256: ${shownOrNone(shard.packageSha256)}`,
    `${item}dependency fingerprint: ${shownOrNone(shard.dependencyFingerprint)}`,
    `${item}image: ${shownOrNone(shard.imageId)}`,
    `${item}inspection error: ${shownOrNone(shard.inspectionError)}`,
  ]
}

/** One line per `scripts` entry, in its order. */
function summaryScriptLines(results: Results): string[] {
  return [
    `scripts: ${results.scripts.length}`,
    ...results.scripts.map((entry) => {
      const failLine = entry.failLine === null ? '' : `; ${entry.failLine}`
      return `${SUMMARY_INDENT}${SHARD_DIR_PREFIX}${entry.shard} ${entry.script}: ${entry.result}, ${entry.seconds === null ? 'no time' : `${entry.seconds} s`}${failLine}${entry.notrunReason ? `; ${entry.notrunReason}` : ''}`
    }),
  ]
}

/** The run-wide figures: shard count, cap, working set, failed readings (run and per shard), modes and timing. */
function summaryRunFigureLines(results: Results): string[] {
  const { shardCount, cap, workingSet, modes, timing } = results
  const peakFromKill = cap.peakFromKill === null ? SUMMARY_NONE : yesNo(cap.peakFromKill)
  const suffix = cap.suffix === null || cap.suffix === '' ? SUMMARY_NONE : JSON.stringify(cap.suffix)
  const shardReadings = results.shards.map((shard) => `${SHARD_DIR_PREFIX}${shard.shard} ${shard.failedReadings}`)
  const shardModes = Object.keys(modes.shardDirs)
    .sort(compareShardDirNames)
    .map((name) => `${name} ${modes.shardDirs[name]}`)
  return [
    `shard count: requested ${shardCount.requested}, effective ${shardCount.effective}, admitted ${shardCount.admitted}, started ${shardCount.started}; reasons: ${listOrNone(shardCount.reasons)}`,
    `cap: used ${bytesText(cap.usedBytes)}; peak ${bytesOrNone(cap.peakBytes)} in ${cap.peakShard === null ? SUMMARY_NONE : `${SHARD_DIR_PREFIX}${cap.peakShard}`}; peak page cache ${bytesOrNone(cap.peakPageCacheBytes)}; peak from a kill: ${peakFromKill}; derived ${bytesOrNone(cap.derivedBytes)}; suffix: ${suffix}`,
    `working set: before ${workingSetText(workingSet.before)}; peak ${workingSetText(workingSet.peak)}; after ${workingSetText(workingSet.after)}`,
    `failed readings: run ${results.failedReadings}; ${listOrNone(shardReadings)}`,
    `modes: run directory ${modes.runDir}; tarball ${shownOrNone(modes.tarball)}; shard subdirectories ${listOrNone(shardModes)}`,
    `timing: build ${timing.buildSeconds} s (base build ${timing.baseBuildSeconds} s); total ${timing.totalSeconds} s`,
  ]
}

/**
 * `summary.txt`'s text: every value of the results file but
 * the shards' `inspection` data, one item per line, in a fixed layout, so the
 * same results always give the same text. It lists each failure with its
 * shard (`run` for none), each skipped check, each cleanup failure and the
 * failed-reading counts for the run and each shard, and ends with
 * `SUMMARY_TIMING_HEADING` followed by the timing-summary lines verbatim and
 * unindented (the shard-count line, the duration-table block with its tabs
 * and, in a full run, the cap line). Redaction is the writer's.
 */
export function renderSummary(results: Results): string {
  const lines = [
    ...summaryHeadLines(results),
    ...(results.codexNative ? [`recorded: codex-image ${JSON.stringify(results.codexNative)}`] : []),
    ...(results.codexModel ? [`recorded: codex-model ${results.codexModel}`] : []),
    ...summaryProblemLines(results),
    `shard records: ${results.shards.length}`,
    ...results.shards.flatMap(summaryShardLines),
    ...summaryScriptLines(results),
    ...summaryRunFigureLines(results),
    SUMMARY_TIMING_HEADING,
    ...results.timingSummary,
  ]
  return `${lines.join('\n')}\n`
}

// The one writer of results.json and summary.txt.

/**
 * The redactor the writer applies (passed in by ):
 * `results` returns the results with every scanned value replaced by
 * `<redacted>` and their shape kept; `text` does the same in a text.
 */
export interface ResultsRedactor {
  readonly results: (results: Results) => Results
  readonly text: (text: string) => string
}

/** Each file's write outcome. */
export interface ResultsFilesWrite {
  /** `results.json`'s. */
  readonly results: WriteResult
  /** `summary.txt`'s. */
  readonly summary: WriteResult
}

/** Builds a file's content and replaces the file whole with it; a content builder that throws writes nothing and fails with its error on one line. */
function writeBuiltFile(runDir: string, fileName: string, build: () => string): WriteResult {
  let content: string
  try {
    content = build()
  } catch (err) {
    return { ok: false, error: `building ${fileName} failed: ${dependencyErrorText(err)}` }
  }
  return writeWholeFile(runDir, fileName, content)
}

/**
 * Writes `results.json` and then `summary.txt` in the run directory, each
 * whole through `writeWholeFile` (a temporary `.<name>.tmp` in the run
 * directory, then a rename), so a second call replaces both whole (
 * step 5). The redactor is applied first to the results value,
 * the verdict included; `results.json` is that value through
 * `serializeResults`, and `summary.txt` is `renderSummary` of it with the text
 * redactor applied on top. Nothing unredacted is ever
 * written: a redactor that throws fails both files and writes neither. A
 * results value off shape fails `results.json` only, and the summary is
 * still written. Never throws; each outcome is reported.
 */
export function writeResultsFiles(runDir: string, results: Results, redactor: ResultsRedactor): ResultsFilesWrite {
  let redacted: Results
  try {
    redacted = redactor.results(results)
  } catch (err) {
    const failed: WriteResult = { ok: false, error: `redacting the results failed: ${dependencyErrorText(err)}` }
    return { results: failed, summary: failed }
  }
  return {
    results: writeBuiltFile(runDir, RESULTS_FILE_NAME, () => serializeResults(redacted)),
    summary: writeBuiltFile(runDir, SUMMARY_FILE_NAME, () => redactor.text(renderSummary(redacted))),
  }
}

// ---------------------------------------------------------------------------
// 15. Integrity and secret-scan
// ---------------------------------------------------------------------------

// --- 15/ : integrity checks 1–11, the evidence reader, the evidence rule and the skip rules ---
//
// Checks 1–11 of the contract. They judge plain inputs in types
// (`IntegrityInputs`, filled by at step 2 of the end of run
//) and the run directory as it stands then, read by
// `readIntegrityEvidence` with readers and never through a link. Nothing
// here spawns a process or reads a container: isolation is judged only from
// the inspection data captured at each shard's start and from the shard
// subdirectories. `runIntegrityChecks1To11` runs
// them in order; entry adds check 12, `secret-scan`.
//
// Each failure reads `FAIL: integrity: <check>: <detail>` (`integrityFailure`)
// and is one problem found. A problem about one shard carries that shard's
// number; a problem about the run directory, a fault, or several shards at
// once carries null, and its detail names every shard involved. A file in
// shard j's subdirectory holding shard k's canary, and a mount of shard k's
// subdirectory in shard j, are problems found in shard j and carry j. A
// detail names shards, scripts, entries, mount targets or faults; it never
// holds a credential, a canary, a hash or file content. A name can still
// spell one: every run canary in a line is masked here, and entry masks
// every scanned value in every line it returns.
//
// Order of the failures: by check, in the contract order
// (`INTEGRITY_CHECK_ORDER`). Inside a check, the failures carrying a shard
// number come first, by shard number, then the null-shard failures; each
// group keeps the order the check finds them in: faults in their normalized
// order; a shard's mounts in inspection order, then the mounts it lacks; a
// shard's entries by path; a shard's assigned scripts in run order, then the
// scripts it was not assigned in canonical order; null-shard scripts in
// canonical order.
//
// The evidence rule, for checks 5, 10 and 11: a shard's own
// canary, tarball hash or fingerprint that is missing or malformed fails only
// when the shard ended normally ( `endedNormally`, never recomputed
// here) and its test-1 passed. Evidence a shard did record that is wrong
// fails in any shard: another shard's canary, a well-formed hash that differs
// from the run's, well-formed fingerprints that differ.
//
// The skip rules: see `integritySkippedChecks`. A
// stopped run is checked from whatever evidence exists, as a finished one is.

/** twelve checks, in order: result rendering ranks integrity failures in it. */
export const INTEGRITY_CHECK_ORDER: readonly IntegrityCheck[] = [
  'fault-fired',
  'schedule-coverage',
  'isolation-mounts',
  'isolation-config',
  'results-canary',
  'results-ownership',
  'image-drift',
  'name-collision',
  'result-coverage',
  'package-hash',
  'dependency-set',
  'secret-scan',
]

/** The read-only tarball mount's target in a shard, the path test-1 installs from. */
export const INTEGRITY_TARBALL_MOUNT_TARGET = '/tmp/package.tgz'
/** The target of a shard's own subdirectory's mount. */
export const INTEGRITY_RESULTS_MOUNT_TARGET = '/test-results'
/** `fault-fired`'s reason for a fault that has no firing record: it counts as not fired. */
export const NO_FIRING_RECORD_REASON = 'no firing record exists'
/** `fault-fired`'s reason for a fault whose firing record was still due when the checks ran. */
export const STILL_DUE_FIRING_REASON = 'it was still due when the run ended'

/** A Docker namespace mode shared with the host (check 4). */
const INTEGRITY_HOST_MODE = 'host'
/** A Docker namespace mode's prefix when it joins another container's namespace, `container:<id>` (check 4). */
const INTEGRITY_CONTAINER_MODE_PREFIX = 'container:'
/** A shard subdirectory's name, `shard-<k>`, k from 1; group 1 is k. */
const INTEGRITY_SHARD_DIR_PATTERN = /^shard-([1-9][0-9]*)$/
/** A canary as the runner draws it: 32 lowercase hexadecimal characters. */
const INTEGRITY_CANARY_PATTERN = /^[0-9a-f]{32}$/

// The inputs. fills them at step 2 of the end of
// run from what and recorded; nothing here calls their code.

/** When the run's first run-level stop came, as the skip rules read it. */
export type IntegrityStopTime = 'before-end-of-run' | 'during-end-of-run'

/** The run state the skip rules read. */
export interface IntegrityRunState {
  /** Whether the shards were scheduled (the status phase reached `shards`). */
  readonly shardsScheduled: boolean
  /** Whether the test or base image build failed: an image build failure, never a build a stop ended. */
  readonly imageBuildFailed: boolean
  /** When the first run-level stop came: before the end-of-run sequence started (before or after scheduling, as `shardsScheduled` tells), during it, or null for none. */
  readonly stopTime: IntegrityStopTime | null
}

/** What checks 1–11 read of one shard: shared runner helpers's `ShardEvidence` fields, so the run lifecycle passes its evidence as it is. Its container started when `start.kind` is `started`. */
export type IntegrityShard = Pick<ShardEvidence, 'shard' | 'endedNormally' | 'start' | 'canary' | 'inspection'>

/** Everything checks 1–11 judge besides the run directory's files. */
export interface IntegrityInputs {
  readonly codexNative?: CodexImageProof | null
  readonly codexModel?: string
  readonly performanceLockSource?: string | null
  readonly codexLoginSource?: string | null
  /** The run directory: the only place the evidence reader reads. */
  readonly runDir: string
  /** The run's expected scripts, as file names. */
  readonly expectedScripts: readonly string[]
  /** The assignment; null when the shards were never scheduled. */
  readonly assignment: Assignment | null
  /** One entry per shard admission chose, started or not. */
  readonly shards: readonly IntegrityShard[]
  /** The pinned image ID (image preparation, `ImageState.pinnedId`). */
  readonly pinnedImageId: string | null
  /** The run's tarball hash, 64 lowercase hexadecimal characters (image preparation); null when none was packed. */
  readonly packageSha256: string | null
  /** The tarball's path on the host, in the run directory's `package/` (image preparation); null when none was packed. */
  readonly tarballPath: string | null
  /** The normalized faults, in order. */
  readonly faults: readonly Fault[]
  /** fault injection's firing records, one per normalized fault. */
  readonly firingRecords: readonly FiringRecord[]
  readonly runState: IntegrityRunState
}

/** An integrity failure, `FAIL: integrity: <check>: <detail>`, with its shard or null. The detail must be one line. */
export function integrityFailure(check: IntegrityCheck, detail: string, shard: number | null): Failure {
  return {
    line: `${FAIL_PREFIX}integrity: ${check}: ${detail}`,
    shard,
    failureClass: { kind: 'integrity', check },
  }
}

/** Failures in the order inside a check: by shard number, then the null-shard ones, each group in its given order. */
export function inIntegrityShardOrder(failures: readonly Failure[]): Failure[] {
  return [...failures].sort((a, b) => (a.shard ?? Number.POSITIVE_INFINITY) - (b.shard ?? Number.POSITIVE_INFINITY))
}

/** `shard-<k>`: a shard's name in a detail, and its subdirectory's name. */
function integrityShardName(shard: number): string {
  return `${SHARD_DIR_PREFIX}${shard}`
}

/** A shard's assigned scripts in run order; none when the assignment does not hold it. */
function integrityAssigned(inputs: IntegrityInputs, shard: number): readonly string[] {
  return inputs.assignment?.find((entry) => entry.shard === shard)?.assigned ?? []
}

/** The run's shard numbers, in order: every shard admission chose and every shard the assignment holds. */
export function integrityShardNumbers(inputs: IntegrityInputs): number[] {
  const numbers = new Set<number>([...inputs.shards.map((s) => s.shard), ...(inputs.assignment ?? []).map((entry) => entry.shard)])
  return [...numbers].sort((a, b) => a - b)
}

/** Whether a script name is test-1's. */
function isTestOneName(name: string): boolean {
  return scriptNameNumber(name) === 1
}

// The chunked byte search, shared by `results-canary`'s search (the evidence
// reader) and `secret-scan`: a file's bytes are read a chunk at a time,
// each read keeping the previous window's last bytes, so a needle across two
// reads is found and no file is ever held whole, however large its
// `docker.log` or script log.

/** How much of a searched file is read at a time. Each read keeps the previous window's last bytes, so a needle across two reads is found. */
const FILE_SEARCH_CHUNK_BYTES = 1024 * 1024

/** A file's bytes searched: the indices of the needles found in it, or why it could not be read. */
type FileSearchOutcome =
  | {
      readonly kind: 'searched'
      readonly found: ReadonlySet<number>
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }

/**
 * Searches a file's bytes for the needles, in chunks, so a large file is
 * searched whole without being held whole. The file is opened without
 * following a link and without blocking, and anything but a regular file is
 * unreadable. With `firstOnly` it stops at the first read that finds any
 * needle; otherwise it reads on until every needle is found or the file ends.
 * Never throws.
 */
function searchFileBytes(path: string, needles: readonly Buffer[], firstOnly: boolean): FileSearchOutcome {
  let fd: number
  try {
    fd = openRunnerFile(path)
  } catch {
    return { kind: 'unreadable', error: UNSAFE_ENTRY_REASON }
  }
  try {
    const overlap = Math.max(0, ...needles.map((needle) => needle.length - 1))
    const window = Buffer.alloc(overlap + FILE_SEARCH_CHUNK_BYTES)
    const found = new Set<number>()
    let kept = 0
    for (;;) {
      const read = readScannedFile(fd, window, kept, FILE_SEARCH_CHUNK_BYTES, null)
      if (read === 0) return { kind: 'searched', found }
      const filled = window.subarray(0, kept + read)
      needles.forEach((needle, index) => {
        if (!found.has(index) && filled.includes(needle)) found.add(index)
      })
      if (found.size > 0 && (firstOnly || found.size === needles.length)) return { kind: 'searched', found }
      kept = Math.min(overlap, filled.length)
      window.copy(window, 0, filled.length - kept, filled.length)
    }
  } catch {
    return { kind: 'unreadable', error: UNSAFE_ENTRY_REASON }
  } finally {
    try {
      closeScannedFile(fd)
    } catch {
      // The outcome is already decided; a failed close changes nothing.
    }
  }
}

// The evidence reader. It reads only under
// the run directory it is given: listings and entry types by `lstat`, so a
// link is never followed. In a shard subdirectory it searches every regular
// file's bytes for the run's canaries. Large artifacts use the chunked
// search. It keeps text only for the four small in-shard records at the
// subdirectory's top (`canary.txt`, `package.sha256`,
// `dependency-fingerprint.txt`, `result.txt`), read with `readFileText`
// and parsed by rules (`parseHexRecord`, `parseResultFileText`). In the
// run directory's own listing it reads entry types only. Nothing it meets is
// an error that stops the checks: a missing, unreadable or malformed thing
// comes out as what it is.

/** An entry's type, read without following a link. */
export type EvidenceEntryType = 'file' | 'directory' | 'symlink' | 'other'

/** One entry under a directory the reader lists. */
export interface EvidenceEntry {
  /** Its path relative to the listed directory, `/`-separated. */
  readonly path: string
  readonly type: EvidenceEntryType
  /** A record's text, for the four in-shard records at a shard subdirectory's top only; null for every other entry and for a record that could not be read. */
  readonly text: string | null
  /** A shard subdirectory's regular file searched whole: the canaries it holds, of those the reader was given; null for every other entry and for a file that could not be searched. */
  readonly heldCanaries: readonly string[] | null
  /** Why a regular file could not be searched or its record text read, a directory listed or the entry's type read, on one line; null otherwise. */
  readonly error: string | null
}

/** A directory as the reader found it. */
export type EvidenceListing =
  | {
      readonly kind: 'listed'
      /** Its entries by path: the run directory's top level only; a shard subdirectory's whole tree. */
      readonly entries: readonly EvidenceEntry[]
    }
  | {
      readonly kind: 'missing'
    }
  | {
      /** Something else is at its path: a link, a file. */
      readonly kind: 'not-a-directory'
      readonly type: EvidenceEntryType
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }

/** One shard's files as read. */
export interface ShardFilesEvidence {
  readonly shard: number
  /** Its subdirectory, `shard-<k>`, with every entry under it. */
  readonly dir: EvidenceListing
  /** `canary.txt`. */
  readonly canary: HexRecordRead
  /** `package.sha256`. */
  readonly packageSha256: HexRecordRead
  /** `dependency-fingerprint.txt`. */
  readonly dependencyFingerprint: HexRecordRead
  /** `result.txt`, under shared runner helpers's reading rule. */
  readonly resultFile: ResultFileRead
  /** Each script's count of `end … pass`, `end … fail` and `notrun` lines in the result file; empty when it could not be read. */
  readonly resultCounts: ReadonlyMap<string, number>
  /** Whether the result file holds `end <test-1> pass`. */
  readonly testOnePassed: boolean
  /** Successful Codex scripts with matching native and model evidence. */
  readonly codexGates?: ReadonlySet<string>
}

/** The run directory as checks 5, 6 and 9–11 judge it. */
export interface IntegrityEvidence {
  /** The run directory's own entries. */
  readonly runDir: EvidenceListing
  /** Each of the run's shards, in shard order. */
  readonly shards: readonly ShardFilesEvidence[]
}

/** An entry's type by `lstat`, never following a link; or why it could not be read, and whether because nothing is there. */
function evidenceEntryType(path: string): { readonly type: EvidenceEntryType; readonly error: string | null; readonly missing: boolean } {
  try {
    const stats = lstatEvidenceEntry(path)
    if (stats.isSymbolicLink()) return { type: 'symlink', error: null, missing: false }
    if (stats.isDirectory()) return { type: 'directory', error: null, missing: false }
    if (stats.isFile()) return { type: 'file', error: null, missing: false }
    return { type: 'other', error: null, missing: false }
  } catch (err) {
    return { type: 'other', error: dependencyErrorText(err), missing: errnoCode(err) === 'ENOENT' }
  }
}

/** A directory's entry names, sorted; or why it could not be listed. */
function evidenceDirNames(path: string): { readonly ok: true; readonly names: string[] } | { readonly ok: false; readonly error: string } {
  const listed = readStrictNames(path)
  return listed.ok ? { ok: true, names: listed.names.sort() } : { ok: false, error: listed.reason }
}

/** The canaries a shard subdirectory's files are searched for, with their bytes, index for index. */
interface EvidenceSearch {
  readonly canaries: readonly string[]
  readonly needles: readonly Buffer[]
}

/** The in-shard records whose text the reader keeps: each small, and only at a shard subdirectory's top. */
const EVIDENCE_RECORD_FILE_NAMES: readonly string[] = [CANARY_FILE_NAME, PACKAGE_SHA256_FILE_NAME, DEPENDENCY_FINGERPRINT_FILE_NAME, RESULT_FILE_NAME]

/** Read each small record once for both parsing and canaries. All other
 * files use the bounded chunk search and never become record text. */
function readEvidenceFile(path: string, relative: string, search: EvidenceSearch): EvidenceEntry {
  if (EVIDENCE_RECORD_FILE_NAMES.includes(relative)) {
    const read = readFileText(path)
    if (read.kind !== 'text') return { path: relative, type: 'file', text: null, heldCanaries: null, error: UNSAFE_ENTRY_REASON }
    return { path: relative, type: 'file', text: read.text, heldCanaries: search.canaries.filter(value => read.text.includes(value)), error: null }
  }
  const searched = searchFileBytes(path, search.needles, false)
  const heldCanaries = searched.kind === 'searched' ? search.canaries.filter((_, index) => searched.found.has(index)) : null
  return { path: relative, type: 'file', text: null, heldCanaries, error: searched.kind === 'unreadable' ? searched.error : null }
}

/** One entry read: with `search`, a regular file searched (`readEvidenceFile`) and a directory with its tree; without, its type only. */
function readEvidenceEntry(dir: string, relative: string, search: EvidenceSearch | null, out: EvidenceEntry[]): void {
  const path = join(dir, relative)
  const { type, error } = evidenceEntryType(path)
  if (error !== null) {
    out.push({ path: relative, type, text: null, heldCanaries: null, error })
    return
  }
  if (search !== null && type === 'file') {
    out.push(readEvidenceFile(path, relative, search))
    return
  }
  if (search === null || type !== 'directory') {
    out.push({ path: relative, type, text: null, heldCanaries: null, error: null })
    return
  }
  const listed = evidenceDirNames(path)
  out.push({ path: relative, type, text: null, heldCanaries: null, error: listed.ok ? null : listed.error })
  if (!listed.ok) return
  for (const name of listed.names) readEvidenceEntry(dir, `${relative}/${name}`, search, out)
}

/** A directory listed: with `search`, its whole tree with every regular file searched; without, its top-level entries' types only. */
function readEvidenceListing(path: string, search: EvidenceSearch | null): EvidenceListing {
  const { type, error, missing } = evidenceEntryType(path)
  if (missing) return { kind: 'missing' }
  if (error !== null) return { kind: 'unreadable', error }
  if (type !== 'directory') return { kind: 'not-a-directory', type }
  const listed = evidenceDirNames(path)
  if (!listed.ok) return { kind: 'unreadable', error: listed.error }
  const entries: EvidenceEntry[] = []
  for (const name of listed.names) readEvidenceEntry(path, name, search, entries)
  return { kind: 'listed', entries }
}

/** A shard file's top-level entry, when its subdirectory was listed and holds one. */
function topLevelEntry(dir: EvidenceListing, name: string): EvidenceEntry | 'no-entry' | 'no-listing' {
  if (dir.kind !== 'listed') return dir.kind === 'unreadable' ? 'no-listing' : 'no-entry'
  return dir.entries.find((entry) => entry.path === name) ?? 'no-entry'
}

/** An in-shard hex record from its subdirectory's listing, by shared runner helpers's rule: a value, missing, or malformed (a link or a directory at its name included). */
function evidenceHexRecord(dir: EvidenceListing, name: string, length: number): HexRecordRead {
  const entry = topLevelEntry(dir, name)
  if (entry === 'no-entry') return { kind: 'missing' }
  if (entry === 'no-listing') return { kind: 'malformed', error: 'its subdirectory could not be listed' }
  if (entry.type !== 'file') return { kind: 'malformed', error: 'not a regular file' }
  if (entry.text === null) return { kind: 'malformed', error: entry.error ?? 'it could not be read' }
  const parsed = parseHexRecord(entry.text, length)
  return parsed.ok ? { kind: 'value', value: parsed.value } : { kind: 'malformed', error: parsed.error }
}

/** The result file from its subdirectory's listing, by shared runner helpers's reading rule: events, missing, or unreadable (a link or a directory at its name included). */
function evidenceResultFile(dir: EvidenceListing): ResultFileRead {
  const entry = topLevelEntry(dir, RESULT_FILE_NAME)
  if (entry === 'no-entry') return { kind: 'missing' }
  if (entry === 'no-listing') return { kind: 'unreadable', error: 'its subdirectory could not be listed' }
  if (entry.type !== 'file') return { kind: 'unreadable', error: 'not a regular file' }
  if (entry.text === null) return { kind: 'unreadable', error: entry.error ?? 'it could not be read' }
  return parseResultFileText(entry.text)
}



/** Bounded read of protected records. An overlong or partial matching
 * line is uncertain. Ignore unrelated output, including long lines. */
function checkShardLog(dir: string, script: string, record: RegExp, accept: (line: string) => boolean): boolean {
  const limit = 64 * 1024
  let fd: number | undefined
  try {
    if (!lstatEvidenceEntry(dir).isDirectory()) return false
    fd = openRunnerFile(shardScriptLogPath(dir, script))
    const chunk = Buffer.alloc(FILE_SEARCH_CHUNK_BYTES)
    let line = ''
    for (;;) {
      const count = readScannedFile(fd, chunk, 0, chunk.length, null)
      if (!count) return !record.test(line)
      const pieces = chunk.toString('latin1', 0, count).split('\n')
      for (const [index, piece] of pieces.entries()) {
        line = (line + piece).slice(0, limit)
        if (index === pieces.length - 1) break
        if (record.test(line) && (line.length === limit || !accept(line))) return false
        line = ''
      }
    }
  } catch {
    return false
  } finally {
    if (fd !== undefined) {
      try { closeScannedFile(fd) } catch { /* the read outcome is already decided */ }
    }
  }
}

/** Preserve the install/model checks independently of the login proof. */
export function hasCodexGateEvidence(dir: string, script: string, model: string, finishes?: number): boolean {
  if (!isScriptFileName(script) || !isCodexScript(script) || !CODEX_MODEL_PATTERN.test(model)) return false
  const install = JSON.stringify(CODEX_RELEASE)
  const expected = new Set(script.endsWith('-codex-bot.sh')
    ? [`recorded: codex-bot native=${install} model=${model}`]
    : [`recorded: codex-native ${install}`, `recorded: codex-model ${model}`])
  const auth = codexAuthEvidence(script, 0)
  const records = /^recorded: (?:codex-bot native|codex-native|codex-model|codex-auth)/
  return checkShardLog(dir, script, records, line => expected.delete(line) || auth.accept(line)) &&
    expected.size === 0 && auth.complete() && (finishes === undefined || finishes === auth.count())
}

/** Check all packaging and build roots before staging or invoking Docker.
 * No lease or credential read. Check individual source trees too, since a
 * redirected subtree may resolve outside the checkout. */
export function checkBuildInputs(env: ChildEnvironmentSource, repo: string, ...inputs: (string | undefined)[]) {
  const home = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'))
  if (!home) return { ok: true as const }
  const roots = ['tests', 'testplans', 'docker', 'ci-live/lib', 'scripts', 'src', 'docs', 'skills'].map(dir => join(repo, dir))
  const baseSource = env.CSCB_AD_KIT_DIR || env.CSCB_AD_SRC_DIR
  return refuseLoginInBuildInputs(home, [repo, ...roots, ...inputs, baseSource].filter((root): root is string => !!root))
}

/** Cleanup safety is independent of the first FAIL line shown to the user.
 * A retry cannot erase an earlier failure, including on the last script.
 * Retain only assigned names, closed statuses and validated skip reasons. */
export function protectedShardStatus(dir: string, assigned: readonly string[], result = readResultFile(dir)) {
  const parsed = shardScriptsOf(result, assigned, () => ({ kind: 'missing' }))
  let safe = parsed.kind === 'readable' && parsed.endMarker && !parsed.inProgress
  // The presentation projection takes the first result per script. No
  // duplicate or foreign result may conceal an unsafe skip behind it.
  if (result.kind === 'events') {
    const pending = new Set(assigned)
    for (const event of result.events) {
      if ((event.kind === 'end' || event.kind === 'notrun') && !pending.delete(event.fileName)) safe = false
    }
  }
  const scripts = parsed.kind !== 'readable' ? [] : parsed.scripts.map(row => {
    const { fileName, result, notrunReason: reason } = row
    const skipped = reason === 'fail-fast' || reason === 'unsafe-cleanup' ||
      assigned.some(name => reason === 'dependency:' + name)
    let unsafe = reason === 'unsafe-cleanup'
    if (result === 'fail' || result === 'pass') {
      const readable = checkShardLog(dir, fileName, /^FAIL:/, line => {
        unsafe ||= line === `FAIL: ${fileName}: unsafe-cleanup` || line === 'FAIL: runner.sh: unsafe-cleanup'
        return true
      })
      if (!readable) safe = false
    }
    if (!result || unsafe || (reason && !skipped)) safe = false
    return { fileName, result, seconds: null, failLine: unsafe && result === 'fail' ? `FAIL: ${fileName}: unsafe-cleanup` : null,
      ...(skipped ? { notrunReason: reason } : {}) }
  })
  return { safe, scripts }
}

/** One shard's files read. */
function readShardFilesEvidence(runDir: string, shard: number, search: EvidenceSearch, codexModel?: string): ShardFilesEvidence {
  const path = join(runDir, integrityShardName(shard))
  const dir = readEvidenceListing(path, search)
  const codexGates = new Set<string>()
  const resultFile = evidenceResultFile(dir)
  const resultCounts = new Map<string, number>()
  let testOnePassed = false
  if (resultFile.kind === 'events') {
    for (const event of resultFile.events) {
      if (event.kind !== 'end' && event.kind !== 'notrun') continue
      resultCounts.set(event.fileName, (resultCounts.get(event.fileName) ?? 0) + 1)
      if (event.kind !== 'end' || event.result !== 'pass') continue
      if (isTestOneName(event.fileName)) testOnePassed = true
      if (codexModel && isCodexScript(event.fileName) && hasCodexGateEvidence(path, event.fileName, codexModel)) codexGates.add(event.fileName)
    }
  }
  return {
    shard,
    dir,
    canary: evidenceHexRecord(dir, CANARY_FILE_NAME, CANARY_LENGTH),
    packageSha256: evidenceHexRecord(dir, PACKAGE_SHA256_FILE_NAME, SHA256_HEX_LENGTH),
    dependencyFingerprint: evidenceHexRecord(dir, DEPENDENCY_FINGERPRINT_FILE_NAME, SHA256_HEX_LENGTH),
    resultFile,
    resultCounts,
    codexGates,
    testOnePassed,
  }
}

/**
 * The evidence checks 5, 6 and 9–11 judge, read from the run directory only,
 * never through a link: the run directory's entries
 * with their types; each given shard's subdirectory, every entry under it
 * with its type, and every regular file's bytes searched in chunks for the
 * given canaries (no file held whole); and its `canary.txt`,
 * `package.sha256`, `dependency-fingerprint.txt` and `result.txt` read by
 * rules, the only texts kept. Empty canaries are ignored; with none,
 * every file is still read through, so an unreadable one shows. Never throws.
 */
export function readIntegrityEvidence(runDir: string, shardNumbers: readonly number[], canaries: readonly string[] = [], codexModel?: string): IntegrityEvidence {
  const distinct = [...new Set(canaries)].filter((canary) => canary !== '')
  const search: EvidenceSearch = { canaries: distinct, needles: distinct.map((canary) => Buffer.from(canary, 'utf8')) }
  return {
    runDir: readEvidenceListing(runDir, null),
    shards: shardNumbers.map((shard) => readShardFilesEvidence(runDir, shard, search, codexModel)),
  }
}

/** Whether a shard owes its own canary, tarball hash and fingerprint: it ended normally and its test-1 passed. */
function owesOwnEvidence(shard: IntegrityShard | undefined, files: ShardFilesEvidence): boolean {
  return shard !== undefined && shard.endedNormally && files.testOnePassed
}

// Checks 1–2: fault-fired and schedule-coverage.

/**
 * Check 1, `fault-fired`: one failure per normalized
 * fault that did not fire, `<fault> did not fire (<why>)`, in the faults'
 * order, shard null. `<why>` is reason exactly as written; a fault with
 * no firing record counts as not fired. A run with no faults gives none.
 */
export function checkFaultFired(inputs: IntegrityInputs): Failure[] {
  const failures: Failure[] = []
  for (const fault of inputs.faults) {
    const text = faultText(fault)
    const records = inputs.firingRecords.filter((record) => faultText(record.fault) === text)
    if (records.some((record) => record.state === 'fired')) continue
    const notFired = records.find((record) => record.state === 'not-fired')
    let why: string
    if (notFired !== undefined) why = notFired.reason ?? NO_FIRING_RECORD_REASON
    else why = records.length > 0 ? STILL_DUE_FIRING_REASON : NO_FIRING_RECORD_REASON
    failures.push(integrityFailure('fault-fired', `${text} did not fire (${why})`, null))
  }
  return failures
}

/** Each script's shards in the assignment, one entry per time it is assigned. */
function assignedShardsByScript(assignment: Assignment): Map<string, number[]> {
  const byScript = new Map<string, number[]>()
  for (const entry of assignment) {
    for (const name of entry.assigned) byScript.set(name, [...(byScript.get(name) ?? []), entry.shard])
  }
  return byScript
}

/**
 * Check 2, `schedule-coverage`: test-1 exactly once in every
 * shard used, every other expected script in exactly one shard, and no
 * script that is not expected. A problem in one shard carries its number; a
 * script in no shard or in several carries null and names the shards.
 */
export function checkScheduleCoverage(inputs: IntegrityInputs): Failure[] {
  const assignment = inputs.assignment ?? []
  const expected = new Set(inputs.expectedScripts)
  const failures: Failure[] = []
  const testOne = inputs.expectedScripts.find(isTestOneName) ?? numberFormOf(1)
  for (const entry of [...assignment].sort((a, b) => a.shard - b.shard)) {
    const count = entry.assigned.filter((name) => name === testOne).length
    if (count === 0) failures.push(integrityFailure('schedule-coverage', `${shownArgument(testOne)} is not assigned to ${integrityShardName(entry.shard)}`, entry.shard))
    if (count > 1) failures.push(integrityFailure('schedule-coverage', `${shownArgument(testOne)} is assigned ${count} times to ${integrityShardName(entry.shard)}`, entry.shard))
  }
  const byScript = assignedShardsByScript(assignment)
  for (const name of sortCanonical([...byScript.keys()].filter((n) => !expected.has(n)))) {
    const shards = byScript.get(name) ?? []
    const distinct = [...new Set(shards)].sort((a, b) => a - b)
    const only = distinct.length === 1 ? (distinct[0] ?? null) : null
    failures.push(integrityFailure('schedule-coverage', `${shownArgument(name)} is not an expected script but is assigned to ${distinct.map(integrityShardName).join(', ')}`, only))
  }
  for (const name of sortCanonical(inputs.expectedScripts.filter((n) => n !== testOne))) {
    const shards = [...(byScript.get(name) ?? [])].sort((a, b) => a - b)
    if (shards.length === 0) failures.push(integrityFailure('schedule-coverage', `${shownArgument(name)} is assigned to no shard`, null))
    if (shards.length > 1) failures.push(integrityFailure('schedule-coverage', `${shownArgument(name)} is assigned more than once: ${shards.map(integrityShardName).join(', ')}`, null))
  }
  return inIntegrityShardOrder(failures)
}

// Checks 3, 4, 7, 8: isolation-mounts, isolation-config, image-drift,
// name-collision. Judged from records
// only; a shard whose container never started is outside checks 3, 4 and 7.

/** The started shards, in shard order, with their inspection data or null. */
function startedShards(inputs: IntegrityInputs): { readonly shard: number; readonly inspection: InspectionData | null }[] {
  return inputs.shards
    .filter((s) => s.start?.kind === 'started')
    .map((s) => ({ shard: s.shard, inspection: s.inspection }))
    .sort((a, b) => a.shard - b.shard)
}

/** `shard-<k> could not be inspected`: checks 3, 4 and 7 for a started shard without inspection data. */
function notInspectedFailure(check: 'isolation-mounts' | 'isolation-config' | 'image-drift', shard: number): Failure {
  return integrityFailure(check, `${integrityShardName(shard)} could not be inspected`, shard)
}

/** The shard whose subdirectory of this run a mount source is or lies in; null for any other source. */
function mountedShardDir(source: string, runDir: string): number | null {
  const base = resolve(runDir)
  const path = resolve(source)
  if (!path.startsWith(`${base}/`)) return null
  const first = path.slice(base.length + 1).split('/')[0] ?? ''
  const match = INTEGRITY_SHARD_DIR_PATTERN.exec(first)
  return match?.[1] === undefined ? null : Number(match[1])
}

/** One shard's `isolation-mounts` failures from its inspected mounts, in mount order, then the mounts it lacks. */
function shardMountFailures(inputs: IntegrityInputs, shard: number, mounts: readonly ShardMount[]): Failure[] {
  const name = integrityShardName(shard)
  const ownDir = resolve(inputs.runDir, name)
  const tarball = inputs.tarballPath === null ? null : resolve(inputs.tarballPath)
  const failures: Failure[] = []
  const fail = (detail: string): void => {
    failures.push(integrityFailure('isolation-mounts', detail, shard))
  }
  let tarballSeen = false
  let resultsSeen = false
  let loginSeen = false
  let performanceSeen = false
  const assigned = inputs.assignment?.find(entry => entry.shard === shard)?.assigned ?? []
  const codex = assigned.some(isCodexScript)
  if (codex && (assigned.length !== 2 || !isTestOneName(assigned[0]!))) fail(`${name} is not a dedicated Codex shard`)
  for (const mount of mounts) {
    const source = resolve(mount.source)
    if (mount.target === PERFORMANCE_LOCK_TARGET && !performanceSeen && inputs.performanceLockSource) {
      performanceSeen = true
      if (source !== inputs.performanceLockSource || !mount.readOnly) fail(`${name} has an invalid performance guard mount`)
      continue
    }
    const other = mountedShardDir(source, inputs.runDir)
    if (other !== null && other !== shard) {
      fail(`${name} mounts ${integrityShardName(other)}'s results subdirectory`)
      continue
    }
    if (mount.target === CODEX_LOGIN_TARGET && codex && !loginSeen) {
      loginSeen = true
      if (!inputs.codexLoginSource || source !== inputs.codexLoginSource || mount.readOnly) fail(`${name} has an invalid Codex login mount`)
      continue
    }
    if (mount.target === INTEGRITY_RESULTS_MOUNT_TARGET && !resultsSeen) {
      resultsSeen = true
      if (source !== ownDir) fail(`${name} mounts something other than its results subdirectory at ${INTEGRITY_RESULTS_MOUNT_TARGET}`)
      continue
    }
    if (mount.target === INTEGRITY_TARBALL_MOUNT_TARGET && !tarballSeen) {
      tarballSeen = true
      if (source !== tarball) fail(`${name}'s mount at ${INTEGRITY_TARBALL_MOUNT_TARGET} is not the run's tarball`)
      if (!mount.readOnly) fail(`${name}'s tarball mount at ${INTEGRITY_TARBALL_MOUNT_TARGET} is not read-only`)
      continue
    }
    fail(`${name} has an extra mount at ${shownArgument(mount.target)}`)
  }
  if (codex && !loginSeen) fail(`${name} has no Codex login mount`)
  if (inputs.performanceLockSource && !performanceSeen) fail(`${name} has no performance guard mount`)
  if (!tarballSeen) fail(`${name} has no tarball mount at ${INTEGRITY_TARBALL_MOUNT_TARGET}`)
  if (!resultsSeen) fail(`${name} has no mount of its results subdirectory at ${INTEGRITY_RESULTS_MOUNT_TARGET}`)
  return failures
}

/**
 * Check 3, `isolation-mounts`: each started shard
 * has exactly the run's tarball, read-only, at `/tmp/package.tgz` and its own
 * subdirectory at `/test-results`. A mount of another shard's subdirectory
 * gives exactly `shard-<j> mounts shard-<k>'s results subdirectory`, once,
 * and is not also an extra mount.
 */
export function checkIsolationMounts(inputs: IntegrityInputs): Failure[] {
  const failures: Failure[] = []
  for (const { shard, inspection } of startedShards(inputs)) {
    if (inspection === null) failures.push(notInspectedFailure('isolation-mounts', shard))
    else {
      if (integrityAssigned(inputs, shard).some(isCodexScript) && inspection.codexTmpfs !== CODEX_TMPFS) {
        failures.push(integrityFailure('isolation-mounts', `${integrityShardName(shard)} lacks verified private Codex storage`, shard))
      }
      failures.push(...shardMountFailures(inputs, shard, inspection.mounts))
    }
  }
  return failures
}

/** A namespace mode's sharing: with the host, with another container, or none. */
function sharedNamespace(mode: string): 'the host' | 'another container' | null {
  if (mode === INTEGRITY_HOST_MODE) return 'the host'
  if (mode.startsWith(INTEGRITY_CONTAINER_MODE_PREFIX)) return 'another container'
  return null
}

/**
 * Check 4, `isolation-config`: no started shard uses host
 * network or privileged mode, or shares a PID, IPC or network namespace with
 * the host or another container; one failure per forbidden mode.
 */
export function checkIsolationConfig(inputs: IntegrityInputs): Failure[] {
  const failures: Failure[] = []
  for (const { shard, inspection } of startedShards(inputs)) {
    if (inspection === null) {
      failures.push(notInspectedFailure('isolation-config', shard))
      continue
    }
    const name = integrityShardName(shard)
    const network = sharedNamespace(inspection.networkMode)
    if (network === 'the host') failures.push(integrityFailure('isolation-config', `${name} uses host network mode`, shard))
    else if (network !== null) failures.push(integrityFailure('isolation-config', `${name} shares its network namespace with ${network}`, shard))
    if (inspection.privileged) failures.push(integrityFailure('isolation-config', `${name} runs in privileged mode`, shard))
    const pid = sharedNamespace(inspection.pidMode)
    if (pid !== null) failures.push(integrityFailure('isolation-config', `${name} shares its PID namespace with ${pid}`, shard))
    const ipc = sharedNamespace(inspection.ipcMode)
    if (ipc !== null) failures.push(integrityFailure('isolation-config', `${name} shares its IPC namespace with ${ipc}`, shard))
  }
  return failures
}

/** Check 7, `image-drift`: every started shard's inspected image ID equals the pinned ID. The detail names no ID. */
export function checkImageDrift(inputs: IntegrityInputs): Failure[] {
  const failures: Failure[] = []
  for (const { shard, inspection } of startedShards(inputs)) {
    if (inspection === null) failures.push(notInspectedFailure('image-drift', shard))
    else if (inputs.pinnedImageId === null || inspection.imageId !== inputs.pinnedImageId) {
      failures.push(integrityFailure('image-drift', `${integrityShardName(shard)}'s image is not the pinned image`, shard))
    }
  }
  return failures
}

/** Check 8, `name-collision`: no shard's name was in use when it started, per shard management's start record. */
export function checkNameCollision(inputs: IntegrityInputs): Failure[] {
  return inputs.shards
    .filter((s) => s.start?.nameInUse === true)
    .sort((a, b) => a.shard - b.shard)
    .map((s) => integrityFailure('name-collision', `${integrityShardName(s.shard)}'s container name was already in use when it started`, s.shard))
}

// Checks 5–6: results-canary and results-ownership.
// They read the run directory as it stands at step 2 of the end of run: every
// `docker.log` saved, no `results.json`, `summary.txt` or `verdict.txt` yet.

/** An entry's type as a detail names it. */
function evidenceTypeWords(type: EvidenceEntryType): { readonly the: string; readonly a: string } {
  switch (type) {
    case 'file':
      return { the: 'the file', a: 'a regular file' }
    case 'directory':
      return { the: 'the directory', a: 'a directory' }
    case 'symlink':
      return { the: 'the symbolic link', a: 'a symbolic link' }
    case 'other':
      return { the: 'the special file', a: 'a special file' }
  }
}

/**
 * Check 5, `results-canary`: no file anywhere in a
 * shard subdirectory holds another shard's canary (naming both shards, and
 * carrying the shard whose subdirectory holds it), and a shard that ended
 * normally with test-1 passed has a `canary.txt` holding exactly its canary
 * and one line feed. Another shard's own canary file is not judged. The
 * search is the evidence reader's (`readIntegrityEvidence`, given the run's
 * canaries), each file's bytes in chunks. An entry that could not be read (a
 * file not searched whole, a directory not listed, an entry whose type could
 * not be read) cannot be cleared, and fails naming the shard and the entry.
 * Only shard subdirectories are searched, never the runner log.
 */
export function checkResultsCanary(inputs: IntegrityInputs, evidence: IntegrityEvidence): Failure[] {
  const canaries = inputs.shards.filter((s) => INTEGRITY_CANARY_PATTERN.test(s.canary))
  const failures: Failure[] = []
  for (const files of evidence.shards) {
    const name = integrityShardName(files.shard)
    const own = inputs.shards.find((s) => s.shard === files.shard)
    const fail = (detail: string): void => {
      failures.push(integrityFailure('results-canary', detail, files.shard))
    }
    if (files.dir.kind === 'unreadable') fail(`${name}'s results subdirectory could not be read`)
    if (files.dir.kind === 'listed') {
      for (const entry of files.dir.entries) {
        const unread = entry.type === 'file' ? entry.heldCanaries === null : entry.error !== null
        if (unread) {
          fail(`${name}'s ${shownArgument(entry.path)} could not be read`)
          continue
        }
        if (entry.heldCanaries === null) continue
        for (const other of canaries) {
          if (other.shard === files.shard || other.canary === own?.canary) continue
          if (entry.heldCanaries.includes(other.canary)) fail(`${name}'s ${shownArgument(entry.path)} holds ${integrityShardName(other.shard)}'s canary`)
        }
      }
    }
    if (!owesOwnEvidence(own, files)) continue
    if (files.canary.kind === 'missing') fail(`${name} has no ${CANARY_FILE_NAME}`)
    else if (files.canary.kind !== 'value' || files.canary.value !== own?.canary) fail(`${name}'s ${CANARY_FILE_NAME} does not hold its canary`)
  }
  return inIntegrityShardOrder(failures)
}

/** The regular files a shard subdirectory may hold: its records, `docker.log` and its assigned scripts' logs (check 6). */
function ownedShardFileNames(assigned: readonly string[]): Set<string> {
  return new Set([
    CANARY_FILE_NAME,
    RESULT_FILE_NAME,
    PACKAGE_SHA256_FILE_NAME,
    DEPENDENCY_FINGERPRINT_FILE_NAME,
    DOCKER_LOG_FILE_NAME,
    ...assigned.map((fileName) => `${fileName}${SCRIPT_LOG_SUFFIX}`),
    // Failure-only SR-8 recorder copies, bounded by the retention fixture.
    ...assigned.filter(isBurstDriverScript).flatMap(fileName =>
      Array.from({ length: 64 }, (_, index) => ['measurements', 'failure'].map(kind => `${fileName}.sr8-${kind}-${index + 1}.jsonl`)).flat()),
  ])
}

/** Inventory every entry before the first unlink. A refusal may have
 * packed a package. Only a pass can have flat output for assigned shards.
 * An unknown name or tree (including failure evidence) keeps the run. */
export function disposableRunEntries(env: ChildEnvironmentSource, path: string, status: RunStatus, results: Results | null) {
  if (!env.HOME || path !== runDirPath(env, status.runId)) throw new Error(UNSAFE_ENTRY_REASON)
  for (const home of [`${env.HOME}/.codex`, env.CODEX_HOME]) {
    if (home && !refuseLoginInBuildInputs(home, [path]).ok) throw new Error(UNSAFE_ENTRY_REASON)
  }

  const root = packDirectory(path)
  const files: string[] = []
  const directories = [path]
  const top = new Set([STATUS_FILE_NAME, RUNNER_LOG_FILE_NAME])
  if (results) for (const name of [RESULTS_FILE_NAME, SUMMARY_FILE_NAME, VERDICT_FILE_NAME]) top.add(name)
  const shards = new Map(results?.shards.map(shard => [integrityShardName(shard.shard), ownedShardFileNames(shard.assigned)]))
  for (const dir of directories) {
    const listed = readStrictNames(dir)
    if (!listed.ok) throw new Error(UNSAFE_ENTRY_REASON)
    const pack = dir === packageDirPath(path)
    const allowed = dir === path ? top : shards.get(basename(dir))
    for (const name of listed.names) {
      const child = join(dir, name)
      const entry = lstatSync(child)
      if (entry.uid !== root.uid || entry.dev !== root.dev) throw new Error(UNSAFE_ENTRY_REASON)
      if (dir === path && entry.isDirectory() && (name === PACKAGE_DIR_NAME || shards.has(name))) {
        packDirectory(child)
        directories.push(child)
      } else {
        const known = pack ? listed.names.length === 1 && packedTarballName(name) === name : allowed?.has(name)
        if (!known || !entry.isFile() || entry.nlink !== 1) throw new Error(UNSAFE_ENTRY_REASON)
        files.push(child)
      }
    }
  }
  if (runDirectoryId(path) !== status.directoryId) throw new Error(UNSAFE_ENTRY_REASON)
  return { files, directories: directories.reverse() }
}

/** The run directory's `results-ownership` failures, each shard null. */
function runDirOwnershipFailures(inputs: IntegrityInputs, runDir: EvidenceListing): Failure[] {
  if (runDir.kind !== 'listed') return [integrityFailure('results-ownership', 'the run directory could not be listed', null)]
  const shardDirs = new Set(integrityShardNumbers(inputs).map(integrityShardName))
  const failures: Failure[] = []
  for (const entry of runDir.entries) {
    let expected: EvidenceEntryType | null = null
    if (entry.path === STATUS_FILE_NAME || entry.path === RUNNER_LOG_FILE_NAME) expected = 'file'
    if (entry.path === PACKAGE_DIR_NAME || shardDirs.has(entry.path)) expected = 'directory'
    const shown = shownArgument(entry.path)
    if (expected === null) {
      failures.push(integrityFailure('results-ownership', `the run directory holds ${evidenceTypeWords(entry.type).the} ${shown}, which is not one of its entries`, null))
    } else if (entry.type !== expected) {
      failures.push(integrityFailure('results-ownership', `the run directory's ${shown} is ${evidenceTypeWords(entry.type).a}, not ${evidenceTypeWords(expected).a}`, null))
    }
  }
  return failures
}

/**
 * Check 6, `results-ownership`: a shard subdirectory
 * holds only its `canary.txt`, `result.txt`, `package.sha256`,
 * `dependency-fingerprint.txt`, `docker.log` and the logs of its assigned
 * scripts, plus at most 64 named SR-8 measurement files and 64 named failure
 * queue copies per assigned burst script, each a regular file. An assigned
 * Test 78 may also leave its private failure-evidence tree (files/directories
 * only). Every other top-level entry fails naming the shard. The run directory holds only
 * `status.json`, `runner.log`, the directory `package/` (whose contents are
 * not judged) and the run's shard subdirectories; every other entry fails
 * naming the run directory.
 */
export function checkResultsOwnership(inputs: IntegrityInputs, evidence: IntegrityEvidence): Failure[] {
  const failures: Failure[] = []
  for (const files of evidence.shards) {
    const name = integrityShardName(files.shard)
    if (files.dir.kind === 'unreadable') failures.push(integrityFailure('results-ownership', `${name}'s results subdirectory could not be listed`, files.shard))
    if (files.dir.kind !== 'listed') continue
    const owned = ownedShardFileNames(integrityAssigned(inputs, files.shard))
    const botEvidence = 'test-78-fmk-real-codex-bot.sh.evidence'
    const hasBot = integrityAssigned(inputs, files.shard).includes('test-78-fmk-real-codex-bot.sh')
    for (const entry of files.dir.entries) {
      // Test 78's bounded, scrubbed failure snapshots. Nested links/devices
      // remain ownership failures; this does not admit arbitrary shard trees.
      if (hasBot && (entry.path === botEvidence || entry.path.startsWith(`${botEvidence}/`))) {
        const expected = entry.path === botEvidence ? ['directory'] : ['file', 'directory']
        if (!expected.includes(entry.type) || entry.error !== null) {
          failures.push(integrityFailure('results-ownership', `${name} holds unsafe Test 78 failure evidence`, files.shard))
        }
        continue
      }
      if (entry.path.includes('/')) continue
      const shown = shownArgument(entry.path)
      if (!owned.has(entry.path)) {
        failures.push(integrityFailure('results-ownership', `${name} holds ${evidenceTypeWords(entry.type).the} ${shown}, which is not one of its files`, files.shard))
      } else if (entry.type !== 'file') {
        failures.push(integrityFailure('results-ownership', `${name}'s ${shown} is ${evidenceTypeWords(entry.type).a}, not a regular file`, files.shard))
      }
    }
  }
  return inIntegrityShardOrder([...failures, ...runDirOwnershipFailures(inputs, evidence.runDir)])
}

// Checks 9–11: result-coverage, package-hash, dependency-set.

/**
 * Check 9, `result-coverage`: in every shard that ended
 * normally, each assigned script, test-1 included, has exactly one `pass`,
 * `fail` or `notrun`, and no script has a result there unless assigned there.
 * Shards that did not end normally are not judged.
 */
export function checkResultCoverage(inputs: IntegrityInputs, evidence: IntegrityEvidence): Failure[] {
  const failures: Failure[] = []
  for (const shard of [...inputs.shards].filter((s) => s.endedNormally).sort((a, b) => a.shard - b.shard)) {
    const name = integrityShardName(shard.shard)
    const fail = (detail: string): void => {
      failures.push(integrityFailure('result-coverage', detail, shard.shard))
    }
    const files = evidence.shards.find((f) => f.shard === shard.shard)
    if (files === undefined || files.resultFile.kind === 'missing') {
      fail(`${name} has no ${RESULT_FILE_NAME}`)
      continue
    }
    if (files.resultFile.kind === 'unreadable') {
      fail(`${name}'s ${RESULT_FILE_NAME} could not be read`)
      continue
    }
    const assigned = [...new Set(integrityAssigned(inputs, shard.shard))]
    for (const event of files.resultFile.events) {
      if (event.kind !== 'end' || event.result !== 'pass' || !isCodexScript(event.fileName)) continue
      if (!isCodexImageProof(inputs.codexNative) || inputs.codexNative.imageId !== inputs.pinnedImageId ||
          shard.inspection?.imageId !== inputs.codexNative.imageId || !files.codexGates?.has(event.fileName)) {
        fail(`${name} lacks matching Codex install and model evidence for ${shownArgument(event.fileName)}`)
      }
    }
    for (const script of assigned) {
      const count = files.resultCounts.get(script) ?? 0
      if (count === 0) fail(`${shownArgument(script)} has no result in ${name}`)
      if (count > 1) fail(`${shownArgument(script)} has ${count} results in ${name}`)
    }
    for (const script of sortCanonical([...files.resultCounts.keys()].filter((s) => !assigned.includes(s)))) {
      fail(`${shownArgument(script)} has a result in ${name}, which it is not assigned to`)
    }
  }
  return failures
}

/** A record's failures under the evidence rule: a missing or malformed one only when the shard owes it. */
function ownRecordFailure(record: HexRecordRead, owes: boolean, name: string, fileName: string): string | null {
  if (!owes || record.kind === 'value') return null
  return record.kind === 'missing' ? `${name} has no ${fileName}` : `${name}'s ${fileName} is malformed`
}

/**
 * Check 10, `package-hash`: a well-formed recorded
 * tarball hash that differs from the run's fails in any shard; a missing or
 * malformed one fails only for a shard that ended normally with test-1
 * passed. The detail names no hash.
 */
export function checkPackageHash(inputs: IntegrityInputs, evidence: IntegrityEvidence): Failure[] {
  const failures: Failure[] = []
  for (const files of evidence.shards) {
    const name = integrityShardName(files.shard)
    const record = files.packageSha256
    if (record.kind === 'value' && record.value !== inputs.packageSha256) {
      failures.push(integrityFailure('package-hash', `${name}'s ${PACKAGE_SHA256_FILE_NAME} differs from the run's tarball hash`, files.shard))
    }
    const own = ownRecordFailure(record, owesOwnEvidence(inputs.shards.find((s) => s.shard === files.shard), files), name, PACKAGE_SHA256_FILE_NAME)
    if (own !== null) failures.push(integrityFailure('package-hash', own, files.shard))
  }
  return failures
}

/**
 * Check 11, `dependency-set`: well-formed recorded
 * fingerprints that are not all the same give one null-shard failure naming
 * the shards in groups of equal fingerprints, ordered by their lowest shard;
 * a missing or malformed fingerprint fails only for a shard that ended
 * normally with test-1 passed (a test-1 that failed in its install wrote
 * none). The detail names no fingerprint.
 */
export function checkDependencySet(inputs: IntegrityInputs, evidence: IntegrityEvidence): Failure[] {
  const failures: Failure[] = []
  const groups = new Map<string, number[]>()
  for (const files of evidence.shards) {
    const record = files.dependencyFingerprint
    if (record.kind === 'value') groups.set(record.value, [...(groups.get(record.value) ?? []), files.shard])
    const name = integrityShardName(files.shard)
    const own = ownRecordFailure(record, owesOwnEvidence(inputs.shards.find((s) => s.shard === files.shard), files), name, DEPENDENCY_FINGERPRINT_FILE_NAME)
    if (own !== null) failures.push(integrityFailure('dependency-set', own, files.shard))
  }
  if (groups.size > 1) {
    const shown = [...groups.values()]
      .map((shards) => [...shards].sort((a, b) => a - b))
      .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0))
      .map((shards) => `(${shards.map(integrityShardName).join(', ')})`)
    failures.push(integrityFailure('dependency-set', `the dependency fingerprints differ between ${shown.join(', ')}`, null))
  }
  return inIntegrityShardOrder(failures)
}

// The ordered run of checks 1–11, with the skip rules. entry adds check 12 after them.

/**
 * The checks a run skips, in the contract order:
 * - `schedule-coverage` when the image build failed, or a run-level stop
 *   came, before the shards were scheduled;
 * - `fault-fired` on an image build failure, and on a run-level stop that
 *   came before the end-of-run sequence started, injected run or not.
 * A stop during the sequence skips nothing. A skipped check runs nothing,
 * gives no failure, and is named here; a run with no faults that skips
 * nothing gets no `fault-fired` failure and no name.
 */
export function integritySkippedChecks(state: IntegrityRunState): IntegrityCheck[] {
  const stoppedBeforeSequence = state.stopTime === 'before-end-of-run'
  const skipped = new Set<IntegrityCheck>()
  if (state.imageBuildFailed || (stoppedBeforeSequence && !state.shardsScheduled)) skipped.add('schedule-coverage')
  if (state.imageBuildFailed || stoppedBeforeSequence) skipped.add('fault-fired')
  return INTEGRITY_CHECK_ORDER.filter((check) => skipped.has(check))
}

/** Checks 1–11's outcome: the failures in order, and the checks skipped. */
export interface IntegrityChecksResult {
  /** By check in the contract order; inside a check by shard number, then the null-shard ones. */
  readonly failures: readonly Failure[]
  /** The skipped checks' names, in the contract order. */
  readonly skippedChecks: readonly IntegrityCheck[]
}

/** One of checks 1–11 run; `secret-scan` is T2's and gives nothing here. */
function runOneIntegrityCheck(check: IntegrityCheck, inputs: IntegrityInputs, evidence: IntegrityEvidence): Failure[] {
  switch (check) {
    case 'fault-fired':
      return checkFaultFired(inputs)
    case 'schedule-coverage':
      return checkScheduleCoverage(inputs)
    case 'isolation-mounts':
      return checkIsolationMounts(inputs)
    case 'isolation-config':
      return checkIsolationConfig(inputs)
    case 'results-canary':
      return checkResultsCanary(inputs, evidence)
    case 'results-ownership':
      return checkResultsOwnership(inputs, evidence)
    case 'image-drift':
      return checkImageDrift(inputs)
    case 'name-collision':
      return checkNameCollision(inputs)
    case 'result-coverage':
      return checkResultCoverage(inputs, evidence)
    case 'package-hash':
      return checkPackageHash(inputs, evidence)
    case 'dependency-set':
      return checkDependencySet(inputs, evidence)
    case 'secret-scan':
      return []
  }
}

/** A failure line with every run canary in it masked, so no detail (an entry name, a mount target) ever shows one. */
function withoutCanaries(failure: Failure, canaries: readonly string[]): Failure {
  let line = failure.line
  for (const canary of canaries) line = line.split(canary).join(REDACTION_PLACEHOLDER)
  return line === failure.line ? failure : { ...failure, line }
}

/**
 * Integrity checks 1–11: reads the evidence from
 * the run directory, applies the skip rules, and runs each check not skipped
 * in the contract order. Returns the failures by check, inside a check by shard
 * number then the null-shard ones, and the skipped checks' names. A stopped
 * run is checked from whatever evidence exists. Spawns nothing, writes
 * nothing, and never throws on what it reads.
 */
export function runIntegrityChecks1To11(inputs: IntegrityInputs): IntegrityChecksResult {
  const skippedChecks = integritySkippedChecks(inputs.runState)
  const canaries = inputs.shards.map((s) => s.canary).filter((canary) => INTEGRITY_CANARY_PATTERN.test(canary))
  const evidence = readIntegrityEvidence(inputs.runDir, integrityShardNumbers(inputs), canaries, inputs.codexModel)
  const failures: Failure[] = []
  for (const check of INTEGRITY_CHECK_ORDER) {
    if (skippedChecks.includes(check)) continue
    for (const failure of inIntegrityShardOrder(runOneIntegrityCheck(check, inputs, evidence))) failures.push(withoutCanaries(failure, canaries))
  }
  return { failures, skippedChecks }
}

// --- 15/ : the scanned values and their masking, the runner log's masking switch-on, secret-scan, the masked end files, the integrity entry ---
//
// One masking rule serves three things: `secret-scan`'s
// match, the runner log's lines from the scan's start, and the end files. It
// is runner-log pattern (`redactionPattern`), so all three mask alike.
// The scanned values are secret-credential set, held in
// memory only: nothing here logs or writes one.
//
// From the scan's start nothing writes `status.json` or a shard file, and
// writes the three end files only through this sub-banner's exports
// // - `results.json` and `summary.txt` through writer, given
//   `createEndFileRedactor(values)`, at end-of-run step 5 and again on the
// rewrite after a stop during the sequence;
// - `verdict.txt` through `writeRedactedVerdictFile`, at step 6.
//
// `runIntegrity` is the one integrity entry calls, at end-of-run step 2,
// after every `docker.log` is saved. It takes
// `IntegrityEntryInputs`: `IntegrityInputs` (the run directory, the
// tarball's path and the rest checks 1–11 judge), the scanned values and the
// runner-log writer. It runs checks 1–11, then `secret-scan`; the runner
// log's masking is on from the scan's start, so after checks 1–11 have run.
// It returns failures in their order, then `secret-scan`'s, every line
// with every scanned value masked, and skipped names; `secret-scan` is
// never skipped.

/**
 * The run's scanned values: secret-credential
 * set, so `ANTHROPIC_API_KEY`, `GH_TOKEN` when set and the base-build token
 * when step 4 looked one up. Never an empty string, and never the value of
 * `ANTHROPIC_BASE_URL` or `ANTHROPIC_MODEL` as such.
 */
export function scannedSecretValues(env: ChildEnvironmentSource, extras: SecretSetExtras = {}): readonly string[] {
  return [...secretCredentialSet(env, extras)].filter((value) => value !== '')
}

/** The distinct non-empty values among `values`. */
function distinctScannedValues(values: Iterable<string>): string[] {
  return [...new Set(values)].filter((value) => value !== '')
}

/** A function masking the values in a text, built once for many texts. */
function scannedValueMasker(values: Iterable<string>): (text: string) => string {
  const pattern = redactionPattern(distinctScannedValues(values))
  if (pattern === null) return (text) => text
  return (text) => text.replace(pattern, REDACTION_PLACEHOLDER)
}

/**
 * `text` with every occurrence of every value replaced by `<redacted>`
 * in one pass, longer values first, so a value holding
 * another is masked whole. Empty values are ignored, and a text holding no
 * value comes back unchanged.
 */
export function maskScannedValues(text: string, values: Iterable<string>): string {
  return scannedValueMasker(values)(text)
}

/**
 * Switches on the runner log's masking at `secret-scan`'s start (
 * contributes to): from then on every line the writer
 * appends, child-process output and error lines included, holds `<redacted>`
 * in place of every value, for the rest of the run. Calling it again only
 * adds values. writer masks each whole line as it appends it, and a
 * child's output reaches it only as whole lines (the spawn binding joins a
 * stream's chunks before handing on a line; `childOutput` splits a text at
 * its line feeds), so a value that arrives in two parts is masked whole.
 */
export function switchOnRunnerLogRedaction(log: RunnerLogWriter, values: Iterable<string>): void {
  log.redactValues(distinctScannedValues(values))
}

/** One scanned entry's outcome. */
type ScannedEntryOutcome =
  | {
      readonly kind: 'clean' | 'match'
    }
  | {
      readonly kind: 'unreadable'
      readonly error: string
    }

/** What the walk found: paths relative to the run directory. */
interface SecretScanFindings {
  readonly protectedOutput: boolean
  readonly unsafePath: (name: string, path: string) => boolean
  incomplete: boolean
  readonly unsafeNames: string[]
  readonly matches: string[]
  readonly unreadable: string[]
}

/**
 * Searches a file's bytes for any value with chunked search
 * (`searchFileBytes`), stopping at the first read that finds one, so a large
 * `docker.log` is searched whole without being held whole. The file is opened
 * without following a link and without blocking, and anything but a regular
 * file is unreadable.
 */
function scanFileForValues(path: string, needles: readonly Buffer[]): ScannedEntryOutcome {
  const searched = searchFileBytes(path, needles, true)
  if (searched.kind === 'unreadable') return searched
  return searched.found.size > 0 ? { kind: 'match' } : { kind: 'clean' }
}

/** Searches a symbolic link's own target text for any value; the link is never followed. */
function scanLinkForValues(path: string, needles: readonly Buffer[]): ScannedEntryOutcome {
  try {
    const target = readlinkSync(path, { encoding: 'buffer' })
    return needles.some((needle) => target.includes(needle)) ? { kind: 'match' } : { kind: 'clean' }
  } catch (err) {
    return { kind: 'unreadable', error: dependencyErrorText(err) }
  }
}

/** Walks `dir` (`relDir` relative to the run directory, `''` for the run directory) depth first, never following a link, skipping only the file at `skip`. */
function walkScannedDir(
  dir: string,
  relDir: string,
  skip: string | null,
  needles: readonly Buffer[],
  findings: SecretScanFindings,
  noteUnreadable: (relPath: string, error: string) => void,
): void {
  try {
    if (!lstatEvidenceEntry(dir).isDirectory()) throw new Error()
  } catch {
    noteUnreadable(relDir || '.', UNSAFE_ENTRY_REASON)
    return
  }
  const listed = readStrictNames(dir)
  if (!listed.ok) {
    findings.incomplete = true
    return
  }
  for (const name of listed.names) {
    const path = join(dir, name)
    // A retained value may span several path components. Check it before
    // any diagnostic or descent, including on a failed removal.
    const relPath = relDir === '' ? name : `${relDir}/${name}`
    if (findings.unsafePath(name, relPath)) {
      findings.unsafeNames.push(path)
      continue
    }
    let entry
    try { entry = lstatEvidenceEntry(path) }
    catch { noteUnreadable(relPath, UNSAFE_ENTRY_REASON); continue }
    if (entry.isDirectory()) {
      walkScannedDir(path, relPath, skip, needles, findings, noteUnreadable)
      continue
    }
    if (entry.isSymbolicLink() && findings.protectedOutput) {
      noteUnreadable(relPath, UNSAFE_ENTRY_REASON)
      continue
    }
    if (path === skip && entry.isFile() && entry.nlink === 1 && entry.uid === process.getuid!()) continue
    const outcome = entry.isSymbolicLink() ? scanLinkForValues(path, needles) : scanFileForValues(path, needles)
    if (outcome.kind === 'match') findings.matches.push(relPath)
    if (outcome.kind === 'unreadable') noteUnreadable(relPath, outcome.error)
  }
}

/** Orders texts by their UTF-8 bytes. */
function compareUtf8Bytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
}

/** Paths in bytewise order, each shown on one line, joined with `, `. */
function shownScanPaths(paths: readonly string[]): string {
  return [...paths].sort(compareUtf8Bytes).map(shownArgument).join(', ')
}

/** Only for a private batch owned by this run, after its writers stop.
 * Move it outside the retained run before attempting recursive deletion.
 * An unreadable subtree can then survive only in a private quarantine. */
export function withholdBatch(dir: string, runDir = dir): void {
  try {
    const root = resolve(dir), outside = dirname(resolve(runDir))
    if (realpathSync.native(dir) !== root || realpathSync.native(outside) !== outside ||
        lstatSync(root).uid !== process.getuid!() || !lstatSync(root).isDirectory()) throw new Error()
    const privateDir = mkdtempSync(join(outside, '.cscb-withheld-'))
    renameSync(root, join(privateDir, 'rejected'))
    mkdirSync(root, { mode: RUN_DIR_MODE })
    try { rmSync(privateDir, { recursive: true, force: true }) } catch { /* Already isolated. */ }
  } catch { throw new Error(UNSAFE_ENTRY_REASON) }
}

/**
 * `secret-scan`, integrity check 12.
 *
 * It first switches on the runner log's masking (`switchOnRunnerLogRedaction`).
 * It then reads every file under `runDir` but the tarball at `tarballPath`
 * (absolute, or relative to `runDir`; null when none was packed), each as it
 * stands when read, and searches each whole file's bytes for each value. It
 * never follows a symbolic link. Protected login scans refuse links outright.
 * Other scans search only the link's own target text.
 *
 * A matching entry name yields only a fixed failure. For file contents
 * and unreadable paths it returns at most two failures, each with shard null (a path is shown as
 * it is; `runIntegrity` masks every value in every line it returns): first
 * `FAIL: integrity: secret-scan: <file(s)>`, naming every file
 * holding a value; then `FAIL: integrity: secret-scan: <path(s)> not
 * readable`, naming every file or directory it could not read, so nothing is
 * passed as clean unread. Paths are relative to `runDir`, in bytewise order,
 * joined with `, `. A log that throws loses only its unreadable-path line.
 * Only the owner of a retired, private run may discard a matching entry.
 * Keep the scan failure even after successfully removing it.
 */
export function secretScan(runDir: string, values: Iterable<string>, tarballPath: string | null, log: RunnerLogWriter | null, discardMatches = false, batchRoot = runDir): Failure[] {
  return scanBatch(runDir, values, tarballPath, log, discardMatches, batchRoot) ??
    [integrityFailure('secret-scan', UNSAFE_ENTRY_REASON, null)]
}

/** Null means no part of this batch can be used to derive public records. */
function scanBatch(runDir: string, values: Iterable<string>, tarballPath: string | null, log: RunnerLogWriter | null, discardMatches: boolean, batchRoot = runDir): Failure[] | null {
  const distinct = distinctScannedValues(values)
  if (log) switchOnRunnerLogRedaction(log, distinct)
  const root = resolve(runDir)
  const skip = tarballPath === null ? null : resolve(root, tarballPath)
  const needles = distinct.map((value) => Buffer.from(value, 'utf8'))
  const prefix = relative(batchRoot, root)
  const findings: SecretScanFindings = {
    protectedOutput: discardMatches, incomplete: false, matches: [], unreadable: [], unsafeNames: [],
    unsafePath(name, path) {
      const full = prefix ? `${prefix}/${path}` : path
      const bytes = Buffer.from(full)
      return needles.some(needle => bytes.includes(needle)) ||
        (discardMatches && unsafeCodexEvidencePath(name, full, distinct))
    },
  }
  walkScannedDir(root, '', skip, needles, findings, (relPath, error) => {
    if (findings.protectedOutput) findings.incomplete = true
    else findings.unreadable.push(relPath)
    try {
      log?.(findings.protectedOutput ? UNSAFE_ENTRY_REASON : `secret-scan: could not read ${shownArgument(relPath)}: ${error}`)
    } catch {
      // The log's own failure loses this line only; the failure still names the path.
    }
  })
  const failures: Failure[] = []
  if (discardMatches && !findings.incomplete) {
    try {
      for (const path of findings.unsafeNames) rmSync(path, { recursive: true, force: true })
      for (const path of findings.matches) unlinkSync(join(root, path))
    } catch { findings.incomplete = true }
  }
  if (findings.incomplete) {
    if (discardMatches) {
      if (log && resolve(dirname(log.path)) === root) sealRunnerLog(log)
      withholdBatch(runDir, batchRoot)
    }
    return null
  }
  if (findings.unsafeNames.length) {
    failures.push(integrityFailure('secret-scan', 'credential in evidence name', null))
  }
  if (findings.matches.length > 0) failures.push(integrityFailure('secret-scan', shownScanPaths(findings.matches), null))
  if (findings.unreadable.length > 0) failures.push(integrityFailure('secret-scan', `${shownScanPaths(findings.unreadable)} not readable`, null))
  return failures
}

/** What the integrity entry takes: checks 1–11's inputs, plus the scanned values and the runner-log writer `secret-scan` switches to masking. */
export interface IntegrityEntryInputs extends IntegrityInputs {
  /** The run's scanned values (`scannedSecretValues`). */
  readonly values: readonly string[]
  /** The runner-log writer; it masks every value from the scan's start. */
  readonly log: RunnerLogWriter
}

/**
 * The integrity entry calls at end-of-run step 2: checks 1–11 (`runIntegrityChecks1To11`), then `secret-scan` over
 * `inputs.runDir` without `inputs.tarballPath`, which first switches on the
 * runner log's masking. Returns checks 1–11's failures in their order, then
 * any `secret-scan` failures, and checks 1–11's skipped names. `secret-scan`
 * is never skipped and never among them, on any outcome. Every returned
 * line, checks 1–12 alike, has every scanned value masked
 * (`maskScannedValues`), so an entry named after a value never shows it
 * each failure's shard and class are kept as they are.
 */
export function runIntegrity(inputs: IntegrityEntryInputs): IntegrityChecksResult {
  const checks = runIntegrityChecks1To11(inputs)
  const scanFailures = secretScan(inputs.runDir, inputs.values, inputs.tarballPath, inputs.log)
  const mask = scannedValueMasker(inputs.values)
  const masked = (failure: Failure): Failure => {
    const line = mask(failure.line)
    return line === failure.line ? failure : { ...failure, line }
  }
  return {
    failures: [...checks.failures, ...scanFailures].map(masked),
    skippedChecks: checks.skippedChecks.filter((check) => check !== 'secret-scan'),
  }
}

/** Masks the values in the end files' content; the run lifecycle hands it to result rendering's `results.json` and `summary.txt` writer. */
export interface EndFileRedactor {
  /** The results object with every string in it masked, `verdict` and object keys included; numbers, booleans and nulls are unchanged. */
  results(results: Results): Results
  /** The summary text, masked. */
  summary(text: string): string
}

/** `value` with every string in it, object keys included, passed through `mask`. */
function maskEveryString(value: unknown, mask: (text: string) => string): unknown {
  if (typeof value === 'string') return mask(value)
  if (Array.isArray(value)) return value.map((item) => maskEveryString(item, mask))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [mask(key), maskEveryString(item, mask)]))
  }
  return value
}

/**
 * The redactor for `results.json` and `summary.txt`:
 * every occurrence of every value becomes `<redacted>`. The masked results
 * object keeps its shape, so it still serializes and parses through
 * `serializeResults` and `parseResults`.
 */
export function createEndFileRedactor(values: Iterable<string>): EndFileRedactor {
  const mask = scannedValueMasker(values)
  return {
    results: (results: Results): Results => maskEveryString(results, mask) as Results,
    summary: mask,
  }
}

/** Writes `verdict.txt`: the line masked, then shared runner helpers's atomic whole-file verdict write, which refuses a line break. */
export function writeRedactedVerdictFile(runDir: string, line: string, values: Iterable<string>): WriteResult {
  return writeVerdictFile(runDir, maskScannedValues(line, values))
}

// ---------------------------------------------------------------------------
// 16. Faults
// ---------------------------------------------------------------------------

// --- 16/ : fault targets, the --fail lists, the reason builders and the fault controller ---
//
// Faults come only from the parsed `--inject` faults, `Invocation.faults`,
// normalized and in order: nothing here reads an
// environment variable or a file to decide which faults exist, and a
// controller built from no faults is inert. The controller decides and never
// acts: it stops nothing, sends no signal, calls no docker and takes no final
// reading. Each `timeout:` or `kill:` firing is one `FaultDecision`, and each
// end marker a fault poll finds is one notice, handed to the one handler the
// driver supplies; carries them out through retirement. Causes
// are `ShardCause` values that renders; no cause text is written here.
// The nine reasons a fault did not fire are written only by the builders
// below; renders the `fault-fired` line from the records.

/** A `leak:<k>,<j>` fault's mount target in shard j, `/leak-shard-<k>`, where shard k's subdirectory is mounted read-only. */
export function leakMountTarget(sourceShard: number): string {
  return `/leak-shard-${sourceShard}`
}

/** A shard's name in a reason, `shard-<k>` (Terms). */
function faultShardName(shard: number): string {
  return `${SHARD_DIR_PREFIX}${shard}`
}

/** Shard k's subdirectory of the run directory, which holds its result file. */
function faultShardDir(runDir: string, shard: number): string {
  return join(runDir, faultShardName(shard))
}

/** Where the assignment places a script, by its number form: the lowest-numbered shard holding it, so test-1, in every shard, gives shard 1. */
function faultScriptPlace(numberForm: string, assignment: Assignment): { readonly shard: number; readonly fileName: string } | null {
  let place: { readonly shard: number; readonly fileName: string } | null = null
  for (const entry of assignment) {
    const fileName = entry.assigned.find((name) => fileNameNumberForm(name) === numberForm)
    if (fileName !== undefined && (place === null || entry.shard < place.shard)) place = { shard: entry.shard, fileName }
  }
  return place
}

/**
 * The shard a fault acts on: for `fail:` and `timeout:`, the
 * shard the assignment gives the script (shard 1 for test-1); for
 * `leak:<k>,<j>`, j; for `image-drift:<k>` and `kill:<k>`, k. Null for
 * `retag`, and for a script the assignment does not place.
 */
export function faultTargetShard(fault: Fault, assignment: Assignment): number | null {
  switch (fault.kind) {
    case 'fail':
    case 'timeout':
      return faultScriptPlace(fault.script, assignment)?.shard ?? null
    case 'leak':
      return fault.targetShard
    case 'image-drift':
    case 'kill':
      return fault.shard
    case 'retag':
      return null
  }
}

/**
 * Shard k's `--fail` list: the file names of the
 * `fail:` faults that act on it, in normalized fault order. No other fault,
 * and no `fail:` aimed at another shard, adds to it.
 */
export function shardFailFileNames(faults: readonly Fault[], assignment: Assignment, shard: number): string[] {
  const fileNames: string[] = []
  for (const fault of faults) {
    if (fault.kind !== 'fail') continue
    const place = faultScriptPlace(fault.script, assignment)
    if (place !== null && place.shard === shard) fileNames.push(place.fileName)
  }
  return fileNames
}

// The nine reasons a fault did not fire, the only place these
// texts are written. k is the shard the fault acts on (j for `leak:<k>,<j>`).

/** `image-drift:<k>`'s reason when the drift image's build failed. */
export function driftBuildFailedReason(exitCode: number): string {
  return `drift image build failed (exit ${exitCode})`
}

/** `retag`'s reason when the retag image's build failed. */
export function retagBuildFailedReason(exitCode: number): string {
  return `retag image build failed (exit ${exitCode})`
}

/** `retag`'s reason when the `-test` tag's move failed. */
export function tagMoveFailedReason(exitCode: number): string {
  return `tag move failed (exit ${exitCode})`
}

/** The reason when the fault's shard's start was attempted and its container did not start. */
export function shardNeverStartedReason(shard: number): string {
  return `${faultShardName(shard)} never started`
}

/** A `leak` or `image-drift` fault's reason when its shard started without the mount or the drift image, no build having failed. */
export function shardStartedWithoutItReason(shard: number): string {
  return `${faultShardName(shard)} started without it`
}

/** The reason when the fault's shard ended before the fault's moment came. */
export function shardEndedFirstReason(shard: number): string {
  return `${faultShardName(shard)} ended first`
}

/** The reason when the fault's shard reached its wall-time limit first. */
export function shardLimitReachedFirstReason(shard: number): string {
  return `${faultShardName(shard)} reached its wall-time limit first`
}

/** The reason when a run-level stop came first, or the run stopped before the fault's shard start or the tag move was attempted. */
export function runStoppedFirstReason(): string {
  return 'the run was stopped first'
}

/** The reason when another fault stopped the shard first, naming it in its normalized form. */
export function faultStoppedShardFirstReason(fault: Fault, shard: number): string {
  return `${faultText(fault)} stopped ${faultShardName(shard)} first`
}

/**
 * A `timeout:` firing's m: the shard's elapsed time since its
 * container start, rounded up to whole minutes (3 s gives 1, exactly 60 s
 * gives 1, 60.001 s gives 2), and at least 1. Not halves-up rounding,
 * which is for limits.
 */
export function faultTimeoutMinutes(elapsedMs: number): number {
  return Math.max(1, Math.ceil(elapsedMs / MS_PER_MINUTE))
}

/** What the controller hands its one handler: a `timeout:` or `kill:` firing to carry out, or a fault poll's find of shard k's end marker, so its final reading can be taken now. */
export type FaultNotice =
  | {
      readonly kind: 'decision'
      readonly decision: FaultDecision
    }
  | {
      readonly kind: 'end-marker'
      readonly shard: number
    }

/** The driver's one handler for the controller's notices. */
export type FaultNoticeHandler = (notice: FaultNotice) => void

/** What a fault controller is built from, and nothing else. */
export interface FaultControllerOptions {
  /** The normalized faults in order, `Invocation.faults`: the only source of activation. */
  readonly faults: readonly Fault[]
  readonly assignment: Assignment
  /** The clock and timers (`RunnerDeps.clock`): every fault poll is scheduled through them. */
  readonly clock: RunnerClock
  /** The run directory: shard k's result file is read from its `shard-<k>` subdirectory by shared runner helpers's rule (`readResultFile`). */
  readonly runDir: string
  /** Receives every decision and end-marker notice. */
  readonly handler: FaultNoticeHandler
}

/**
 * The fault controller. builds it
 * unconditionally once the shards are scheduled, reports what happens through
 * the `note*` entry points, and calls `finalize` after every shard's final
 * reading and retirement, before checks.
 */
export interface FaultController {
  /** Every fault's firing record so far, in normalized fault order. */
  records(): readonly FiringRecord[]
  /** Shard k's `--fail` file names (see `shardFailFileNames`). */
  failFileNames(shard: number): readonly string[]
  /** A shard's start outcome (shard management); a later outcome for the same shard changes nothing. A started shard with a due `timeout:` or `kill:` is polled. */
  noteShardStart(start: ShardStart): void
  /** The drift image's build outcome (image preparation). */
  noteDriftBuild(outcome: BuildOutcome): void
  /** The retag image's build outcome (image preparation). */
  noteRetagBuild(outcome: BuildOutcome): void
  /** The `-test` tag's move (image preparation). */
  noteTagMove(outcome: TagMoveOutcome): void
  /** Shard k ended: its end marker found at a sample or a limit check, or its container ended on its own. */
  noteShardEnded(shard: number): void
  /** Shard k reached its wall-time limit. */
  noteShardLimit(shard: number): void
  /** A run-level stop: every started shard without an end state takes it, and every pending poll is cancelled. */
  noteRunStop(): void
  /** Ends the controller: fires each `fail:` whose script its shard reached, gives every still-due fault its reason, and answers every record, in normalized fault order. Idempotent. */
  finalize(): readonly FiringRecord[]
}

/** A fault's record while the controller holds it: due until it fires or gets its reason, then never changed. */
interface FaultSlot {
  readonly fault: Fault
  readonly shard: number | null
  readonly leakSourceShard: number | null
  state: FiringState
  reason: string | null
}

/** How a shard ended, as far as the faults are concerned. */
type FaultShardEnd =
  | {
      readonly kind: 'ended'
    }
  | {
      readonly kind: 'limit'
    }
  | {
      readonly kind: 'run-stopped'
    }
  | {
      readonly kind: 'never-started'
    }
  | {
      readonly kind: 'stopped-by-fault'
      readonly fault: TimeoutFault | KillFault
    }

/** A shard whose start was reported: its container start (null when it did not start) and its end state, the first event's (null while it runs). */
interface FaultShardState {
  readonly startedAtMs: number | null
  end: FaultShardEnd | null
}

/** The number forms of the scripts a result file shows in progress: a complete `start` line, no `end()` line and no end marker. A missing or unreadable file shows none. */
function faultScriptsInProgress(read: ResultFileRead): string[] {
  if (read.kind !== 'events' || read.events.some((event) => event.kind === 'done')) return []
  const started = read.events.flatMap((event) => (event.kind === 'start' ? [event.fileName] : []))
  const ended = new Set(read.events.flatMap((event) => (event.kind === 'end' ? [event.fileName] : [])))
  return started.filter((fileName) => !ended.has(fileName)).flatMap((fileName) => fileNameNumberForm(fileName) ?? [])
}

/** The number forms of the scripts a result file holds the given complete line for, `start` or `end`, in file order. */
function faultScriptsWith(read: ResultFileRead, kind: 'start' | 'end'): string[] {
  if (read.kind !== 'events') return []
  return read.events.flatMap((event) => (event.kind === kind ? (fileNameNumberForm(event.fileName) ?? []) : []))
}

/** Whether a started shard has the `leak:<k>,<j>` mount: shard k's subdirectory, read-only, at `/leak-shard-<k>`. */
function hasFaultLeakMount(start: ShardStarted, runDir: string, sourceShard: number): boolean {
  const source = resolve(faultShardDir(runDir, sourceShard))
  return start.mounts.some((mount) => mount.readOnly && mount.target === leakMountTarget(sourceShard) && resolve(mount.source) === source)
}

/** Builds the fault controller: one record per fault, each due. With no faults it has no records, schedules no timer, reads no file and never calls its handler. */
export function createFaultController(options: FaultControllerOptions): FaultController {
  const { faults, assignment, clock, runDir, handler } = options
  const slots: FaultSlot[] = faults.map((fault) => ({
    fault,
    shard: faultTargetShard(fault, assignment),
    leakSourceShard: fault.kind === 'leak' ? fault.sourceShard : null,
    state: 'due',
    reason: null,
  }))
  const shards = new Map<number, FaultShardState>()
  const polls = new Map<number, unknown>()
  let driftImageId: string | null = null
  let runStopped = false
  let finalized = false

  function markFired(slot: FaultSlot): void {
    if (slot.state !== 'due') return
    slot.state = 'fired'
  }

  function markNotFired(slot: FaultSlot, reason: string): void {
    if (slot.state !== 'due') return
    slot.state = 'not-fired'
    slot.reason = reason
  }

  function dueSlots(kind: FaultKind, shard: number | null): FaultSlot[] {
    return slots.filter((slot) => slot.state === 'due' && slot.fault.kind === kind && (shard === null || slot.shard === shard))
  }

  function readShardResult(shard: number): ResultFileRead {
    return readResultFile(faultShardDir(runDir, shard))
  }

  function setEnd(shard: number, end: FaultShardEnd): void {
    const state = shards.get(shard)
    if (state === undefined || state.end !== null) return
    state.end = end
    cancelPoll(shard)
  }

  function cancelPoll(shard: number): void {
    if (!polls.has(shard)) return
    clock.clearTimeout(polls.get(shard))
    polls.delete(shard)
  }

  function cancelAllPolls(): void {
    for (const shard of [...polls.keys()]) cancelPoll(shard)
  }

  /** Polls shard k every fault-poll interval while it runs with a `timeout:` or `kill:` aimed at it still due. */
  function schedulePoll(shard: number): void {
    if (finalized || runStopped || polls.has(shard)) return
    const state = shards.get(shard)
    if (state === undefined || state.startedAtMs === null || state.end !== null) return
    if (dueSlots('timeout', shard).length === 0 && dueSlots('kill', shard).length === 0) return
    polls.set(
      shard,
      clock.setTimeout(() => poll(shard), FAULT_POLL_INTERVAL_MS),
    )
  }

  function poll(shard: number): void {
    polls.delete(shard)
    const state = shards.get(shard)
    if (finalized || state === undefined || state.end !== null) return
    decide(shard, state, readShardResult(shard))
    schedulePoll(shard)
  }

  /**
   * The decision step for one shard's reading. An end marker
   * ends the shard and is handed on. Otherwise, with a script in progress, a
   * due `kill:` fires before any `timeout:`, whatever the argument order
   * since its moment is never later; else a due `timeout:`
   * whose script is in progress fires. A firing stops the shard for good.
   */
  function decide(shard: number, state: FaultShardState, read: ResultFileRead): void {
    if (read.kind === 'events' && read.events.some((event) => event.kind === 'done')) {
      setEnd(shard, { kind: 'ended' })
      handler({ kind: 'end-marker', shard })
      return
    }
    const inProgress = faultScriptsInProgress(read)
    if (inProgress.length === 0 || state.startedAtMs === null) return
    const kill = dueSlots('kill', shard)[0]
    if (kill !== undefined && kill.fault.kind === 'kill') {
      fire(shard, kill, kill.fault, { kind: 'killed', fixedByRunner: true })
      return
    }
    for (const slot of dueSlots('timeout', shard)) {
      if (slot.fault.kind !== 'timeout' || !inProgress.includes(slot.fault.script)) continue
      fire(shard, slot, slot.fault, { kind: 'wall-time-limit', minutes: faultTimeoutMinutes(clock.now() - state.startedAtMs), fixedByRunner: true })
      return
    }
  }

  function fire(shard: number, slot: FaultSlot, fault: TimeoutFault | KillFault, cause: ShardCause): void {
    markFired(slot)
    setEnd(shard, { kind: 'stopped-by-fault', fault })
    handler({ kind: 'decision', decision: { shard, fault, cause } })
  }

  function noteShardStart(start: ShardStart): void {
    if (finalized || shards.has(start.shard)) return
    const started = start.kind === 'started' ? start : null
    shards.set(start.shard, { startedAtMs: started?.startedAtMs ?? null, end: started === null ? { kind: 'never-started' } : null })
    for (const slot of [...dueSlots('leak', start.shard), ...dueSlots('image-drift', start.shard)]) {
      if (started === null) {
        markNotFired(slot, shardNeverStartedReason(start.shard))
        continue
      }
      const withIt =
        slot.leakSourceShard !== null ? hasFaultLeakMount(started, runDir, slot.leakSourceShard) : driftImageId !== null && started.imageId === driftImageId
      if (withIt) markFired(slot)
      else markNotFired(slot, shardStartedWithoutItReason(start.shard))
    }
    if (started !== null && runStopped) setEnd(start.shard, { kind: 'run-stopped' })
    schedulePoll(start.shard)
  }

  function noteDriftBuild(outcome: BuildOutcome): void {
    if (outcome.kind === 'built' && driftImageId === null) driftImageId = outcome.imageId
    if (outcome.kind !== 'failed') return
    for (const slot of dueSlots('image-drift', null)) markNotFired(slot, driftBuildFailedReason(outcome.exitCode))
  }

  function noteRetagBuild(outcome: BuildOutcome): void {
    if (outcome.kind !== 'failed') return
    for (const slot of dueSlots('retag', null)) markNotFired(slot, retagBuildFailedReason(outcome.exitCode))
  }

  function noteTagMove(outcome: TagMoveOutcome): void {
    for (const slot of dueSlots('retag', null)) {
      if (outcome.kind === 'moved') markFired(slot)
      else if (outcome.kind === 'failed') markNotFired(slot, tagMoveFailedReason(outcome.exitCode))
    }
  }

  function noteRunStop(): void {
    runStopped = true
    for (const [shard, state] of shards) if (state.startedAtMs !== null) setEnd(shard, { kind: 'run-stopped' })
    cancelAllPolls()
  }

  /** Shard k's result file as finalization reads it: once per shard, and only when needed. */
  const finalReads = new Map<number, ResultFileRead>()
  function finalRead(shard: number): ResultFileRead {
    let read = finalReads.get(shard)
    if (read === undefined) {
      read = readShardResult(shard)
      finalReads.set(shard, read)
    }
    return read
  }

  /**
   * The fired `fail:` in a shard that ended which stopped it before this
   * fault's moment could have come, or null: for a `fail:` whose script was not
   * reached; for a `timeout:` whose script has no `end` line; for a `kill:`
   * whose shard's first started script is the `fail:` script.
   */
  function failStopper(slot: FaultSlot, shard: number): Fault | null {
    const stopper = slots.find((other) => other.fault.kind === 'fail' && other.state === 'fired' && other.shard === shard)?.fault
    if (stopper === undefined || stopper.kind !== 'fail') return null
    switch (slot.fault.kind) {
      case 'fail':
        return stopper
      case 'timeout':
        return faultScriptsWith(finalRead(shard), 'end').includes(slot.fault.script) ? null : stopper
      case 'kill':
        return faultScriptsWith(finalRead(shard), 'start')[0] === stopper.script ? stopper : null
      default:
        return null
    }
  }

  /** A still-due fault's reason, from its shard's end state; a started shard with none counts as ended. */
  function reasonFor(slot: FaultSlot): string {
    const shard = slot.shard
    const state = shard === null ? undefined : shards.get(shard)
    if (shard === null || state === undefined) return runStoppedFirstReason()
    const end = state.end ?? { kind: 'ended' }
    switch (end.kind) {
      case 'never-started':
        return shardNeverStartedReason(shard)
      case 'stopped-by-fault':
        return faultStoppedShardFirstReason(end.fault, shard)
      case 'limit':
        return shardLimitReachedFirstReason(shard)
      case 'run-stopped':
        return runStoppedFirstReason()
      case 'ended': {
        const stopper = failStopper(slot, shard)
        return stopper === null ? shardEndedFirstReason(shard) : faultStoppedShardFirstReason(stopper, shard)
      }
    }
  }

  function records(): readonly FiringRecord[] {
    return slots.map((slot) => ({
      fault: slot.fault,
      shard: slot.shard,
      leakSourceShard: slot.leakSourceShard,
      state: slot.state,
      reason: slot.reason,
    }))
  }

  function finalize(): readonly FiringRecord[] {
    if (finalized) return records()
    finalized = true
    cancelAllPolls()
    // `fail:` fires on its script's complete `start` line in its shard.
    for (const slot of dueSlots('fail', null)) {
      const state = slot.shard === null ? undefined : shards.get(slot.shard)
      if (slot.shard === null || state === undefined || state.startedAtMs === null || slot.fault.kind !== 'fail') continue
      if (faultScriptsWith(finalRead(slot.shard), 'start').includes(slot.fault.script)) markFired(slot)
    }
    // A reason rests only on end states and fired `fail:` faults, so the order of these does not matter.
    for (const slot of slots) if (slot.state === 'due') markNotFired(slot, reasonFor(slot))
    return records()
  }

  return {
    records,
    failFileNames: (shard) => shardFailFileNames(faults, assignment, shard),
    noteShardStart,
    noteDriftBuild,
    noteRetagBuild,
    noteTagMove,
    noteShardEnded: (shard) => setEnd(shard, { kind: 'ended' }),
    noteShardLimit: (shard) => setEnd(shard, { kind: 'limit' }),
    noteRunStop,
    finalize,
  }
}

// ---------------------------------------------------------------------------
// 17. Run lifecycle ( steps 1–2, the rest)
// ---------------------------------------------------------------------------

// --- 17/ : run-sequence steps 1–2: the run directory, the status file, the log's first line, the argument stage ---

/** A run from the end of step 1 on: the run directory exists and holds the status file and the runner log's first line. */
export interface RunContext {
  readonly runId: string
  /** The run directory, as `runDirPath` derives it from the injected environment. */
  readonly runDir: string
  /** The `/ci` arguments as given. */
  readonly args: readonly string[]
  /** The runner log: everything the run reports goes through it. */
  readonly log: RunnerLogWriter
  /** What every status write of the run shares; the run lifecycle replaces it when the deadline moves. */
  basis: StatusBasis
}

/** The `usage: ` line of a runner whose first argument is missing or is not a RUN_ID, naming the argument. */
export function usageLine(firstArgument: string | undefined): string {
  const why = firstArgument === undefined ? 'the RUN_ID is missing' : `${shownArgument(firstArgument)} is not a RUN_ID`
  return `${USAGE_PREFIX}bun ${RUNNER_PATH_SUFFIX} <RUN_ID> [/ci arguments]: ${why}: a RUN_ID is <YYYYMMDD>t<HHMMSS>z-<suffix>, a real UTC moment, then 8 lowercase letters or digits`
}

/** The line of a runner that finds something already at its run directory's path, naming the path. */
export function existingPathLine(path: string): string {
  return `ci-run: ${shownArgument(path)} already exists: a run directory is never reused; launch the run again with a new RUN_ID`
}

/** The line of a runner whose run directory could not be created for any other reason, naming the path. */
export function runDirectoryFailedLine(path: string, error: string): string {
  return `ci-run: creating the run directory ${shownArgument(path)} failed: ${error}`
}

/** What creating the run directory found: created, something already at the path, or another failure on one line. */
export type RunDirectoryCreation =
  | {
      readonly kind: 'created'
    }
  | {
      readonly kind: 'exists'
    }
  | {
      readonly kind: 'failed'
      readonly error: string
    }

/**
 * Creates the run directory exclusively: one `mkdir`, never
 * recursive, which fails when anything is at the path (a file, a directory or
 * a symlink, dangling or not) and never follows or replaces it, so nothing is
 * written there.
 */
export function createRunDirectory(path: string): RunDirectoryCreation {
  try {
    mkdirSync(path, { mode: RUN_DIR_MODE })
    return { kind: 'created' }
  } catch (err) {
    return errnoCode(err) === 'EEXIST' ? { kind: 'exists' } : { kind: 'failed', error: dependencyErrorText(err) }
  }
}

/**
 * The rest of run-sequence step 1 once `createRunDirectory` has created the
 * run directory: sets its mode to exactly 0700,
 * whatever the umask took from `mkdir`'s; takes the run's start from the
 * clock; writes the status file in phase `build` with the deadline at start + B
 * then writes the runner log's first line. Throws on a
 * failure, before the first line is written; main then writes the first line
 * and the error to the log.
 */
export function beginRun(deps: RunnerDeps, runId: string, runDir: string, args: readonly string[], log: RunnerLogWriter): RunContext {
  chmodSync(runDir, RUN_DIR_MODE)
  const startMs = deps.clock.now()
  const basis: StatusBasis = {
    runId,
    pid: deps.pid,
    directoryId: runDirectoryId(runDir),
    startMs,
    deadline: statusDeadline(startMs, BUILD_ALLOWANCE_MINUTES),
  }
  const written = writeStatusFile(runDir, buildStatus(basis, 'build'))
  if (!written.ok) throw new Error(written.error)
  log(formatRunnerLogFirstLine(runId, deps.pid, args))
  return { runId, runDir, args, log, basis }
}

/** Validation stage 1's outcome: the invocation, or the refusal its bad arguments give. */
export type ArgumentStage =
  | {
      readonly ok: true
      readonly invocation: Invocation
    }
  | {
      readonly ok: false
      readonly refusal: Refusal
    }

/**
 * Validation stage 1, the arguments: the first
 * bad argument's reason is the refusal's summary, and each other bad
 * argument's reason follows as one detail line, in argument order. The
 * refusal has no kind.
 */
export function argumentStage(args: readonly string[]): ArgumentStage {
  const parsed = parseCiArguments(args)
  if (parsed.ok) return { ok: true, invocation: parsed.invocation }
  const [first, ...rest] = parsed.failures
  if (first === undefined) throw new Error('argumentStage: the arguments were refused with no bad argument')
  return {
    ok: false,
    refusal: buildRefusal(
      null,
      first.reason,
      rest.map((failure) => failure.reason),
    ),
  }
}

/**
 * The run sequence from step 2 on, once step 1 is done.
 * Answers main's exit status. A refusal is recorded by `recordRefusal` as the
 * run's last act. Step 2 is `validateRun`, over the worktree at
 * `deps.worktreeRoot` and the runner's environment; a valid run goes on to
 * steps 3–13, `runAfterValidation`, with the validated run and the
 * hooks given ( stops, deadline and traps).
 */
export async function runSequence(deps: RunnerDeps, run: RunContext, hooks: RunSequenceHooks = {}): Promise<number> {
  // Step 2: validation stages 1–8, the run's scripts, the units and the
  // effective N. It spawns nothing and touches no
  // docker, lock, cgroup or reservation.
  const validation = validateRun(run.args, deps.worktreeRoot, deps.env)
  if (!validation.ok) return recordRefusal(run, validation.refusal)
  // Steps 3–13 .
  return runAfterValidation(deps, run, validation.validated, hooks)
}

// --- 17/: the rest of the run sequence, stops and the end of run ---

// --- 17/. : steps 3–13, the one refusal path, the follow loop, the end of run and the run directory's contents ---
//
// The run sequence after validation, composed from :
// - steps 3–11 (`admitRun`): the docker check, the base-image check, packing,
//   then under the admission lock the sweep, the readings, the fits choosing
//   N, the reservation and the watchdog's start, and the lock's release;
// - step 12 (`buildAndStartShards`): the base build when still missing, the
//   test build and pin, the read-back, scheduling (the phase turns `shards`),
//   the drift and retag builds, every shard's start, then the tag move;
// - step 13 (`followShards`): the wiring between the three timer sources that
// own their own timers ( 30 s samples, limit timers, 1 s
// polls), ending each shard through final reading and retirement, until
//   every started shard has ended;
// - the end of run (`endOfRun`), in its six named steps, with
// writer for `results.json` and `summary.txt` and verdict
//   writer for `verdict.txt`, last;
// - the one refusal path (`recordRunRefusal`).
//
// One record holds the run's state (`RunSequence`): `RunState` (with
// fields and the first run-level stop), and own: the step and the
// end-of-run step in progress, the lock and reservation held, admission's N
// and figures, the schedule, each shard's record, the watchdog, the fault
// controller, the image-build failure, when the first stop came, and the
// three end flags (results written, refusal being recorded, verdict renamed).
// builds the stops, the deadline and the traps on it: it records a
// run-level stop only through `recordRunLevelStop`, which every step checks
// for (`enterStep`), and it hooks in through `RunSequenceHooks`.
//
// The run directory's contents: this sub-banner writes nothing
// into the run directory itself but through its components: the status file,
// `results.json`, `summary.txt` and `verdict.txt` each through
// `writeWholeFile` (a `.<name>.tmp` renamed into place), `package/` with its
// 0444 tarball , and the 0700 shard subdirectories . takes the
// build's image ID from its output and reads the pinned image back in memory,
// so no image-ID or read-back file is ever written there.

/** The exit status of a run whose `verdict.txt` was renamed into place, whatever its verdict. Nothing reads it: the reader judges a run by its files. */
export const VERDICT_WRITTEN_EXIT_STATUS = 0

/** The run sequence's step in progress after validation (steps 3–13), or the refusal being recorded. */
export type RunSequenceStep =
  | 'docker-check'
  | 'base-image-check'
  | 'packing'
  | 'lock'
  | 'sweep'
  | 'readings'
  | 'admission'
  | 'reservation'
  | 'lock-release'
  | 'base-build'
  | 'test-build'
  | 'read-back'
  | 'scheduling'
  | 'fault-builds'
  | 'shard-starts'
  | 'tag-move'
  | 'follow'
  | 'end-of-run'
  | 'refusal'

/** The end-of-run step in progress, each named after what it does. */
export type EndOfRunStep = 'final-readings' | 'integrity' | 'cleanup' | 'watchdog-stop' | 'results' | 'verdict'

/** When the first run-level stop came: before the shards were scheduled, after that but before the end-of-run sequence, or during it. */
export type RunStopTiming = 'before-scheduling' | 'after-scheduling' | 'during-end-of-run'

/** One scheduled shard as the run follows it. */
export interface ShardRun {
  /** Its assignment entry (scheduling): k, its scripts, its expected total and its limit in exact minutes. */
  readonly assignment: ShardAssignment
  /** Await a racing bootstrap even when a stop wins the first sample. */
  bridge?: Promise<LoginBridge>
  consumers?: ReturnType<typeof trackCodexConsumers>
  withheld?: ShardScriptsRead
  /** Its limit in whole milliseconds, what its limit timer is armed with (scheduling's `Schedule.limitsMs`). */
  readonly limitMs: number
  /** Its start result (shard management), a failed start included; null while its start has not been attempted. */
  start: ShardStartResult | null
  /** Its limit timer while armed (scheduling). */
  limitTimer: LimitTimer | null
  /** Its end in progress or done: final reading, result file, cause, retirement; null until it ends. */
  ending: Promise<void> | null
  /** Whether its end is done. */
  ended: boolean
  /** Its final reading (shard management); null when it has none. */
  finalReading: ShardFinalReading | null
  /** Whether the final reading was taken (asked for); a shard that never started has none to take. */
  finalReadingTaken: boolean
  /** Its result file as read right after its final reading (scheduling's and the memory guard's records). */
  resultFileAtFinalReading: ResultFileRead | null
  /** The cause the runner fixed before a stop it made; never set for a failed start. */
  fixedCause: ShardCause | null
  /** The run-level stop that fixed its cause, when one did. */
  fixedByStop: StopKind | null
  /** Its retirement (shard management) once done. */
  retirement: ShardRetirement | null
}

/**
 * The hooks (stops, the deadline, the traps) fills; each is called
 * guarded, so a throw is logged and changes nothing.
 */
export interface RunSequenceHooks {
  /** Once, before step 3: arm the deadline including login contention allowance and record a pending signal. */
  readonly onSequenceStart?: (seq: RunSequence) => void
  /** As each step of steps 3–13 begins, before its stop check (`seq.state.baseImage` holds step 4's outcome from `packing` on). */
  readonly onStep?: (seq: RunSequence, step: RunSequenceStep) => void
  /** The scheduling event: the shards are scheduled and T known, right before the status write that turns the phase `shards`; `run.basis` may be replaced here. */
  readonly onShardsScheduled?: (seq: RunSequence, schedule: Schedule) => void
  /** As each end-of-run step begins. */
  readonly onEndOfRunStep?: (seq: RunSequence, step: EndOfRunStep) => void
  /** Once, after the run's last act (the verdict's rename or the refusal's record), with the exit status: remove the traps, cancel the deadline. It must write nothing. */
  readonly onSequenceEnd?: (seq: RunSequence, exitStatus: number) => void
}

/** The run's state after validation, the one record every step and 's stops read. */
export interface RunSequence {
  codexLogin: CodexLoginLease | null
  codexNative: CodexImageProof | null
  codexLoginReleased: boolean
  codexClosing?: boolean
  codexFailed?: boolean
  readonly codexSecrets: Set<string>
  codexRetired: boolean
  codexLoginWaitMs: number
  performanceLock: { path: string; fd: number } | null
  performanceBuildLock: LockFile | null
  readonly deps: RunnerDeps
  readonly run: RunContext
  /** Step 2's validated run (validation). */
  readonly validated: ValidatedRun
  /** `<RUN_ID>-<PID>`. */
  readonly owner: Owner
  /** Every docker command's context: the spawn, the runner's environment as children get it, the worktree root. */
  readonly docker: DockerContext
  /** shared runner helpers's run state: the first run-level stop, and image preparation's base-image, package, build and image records with the cleanup failures. */
  readonly state: RunState
  readonly hooks: RunSequenceHooks
  /** The runner log for the run's own lines: a line that cannot be appended is dropped, never thrown. */
  readonly say: RunnerLogSink
  /** The run's one canary source (shard management). */
  readonly canaries: ShardCanaryDrawer
  /** The run's one retirer (shard management). */
  readonly retirer: ShardRetirer
  /** The step in progress. */
  step: RunSequenceStep
  /** The end-of-run step in progress; null before the sequence starts. */
  endOfRunStep: EndOfRunStep | null
  /** Whether the end-of-run sequence has started. */
  endOfRunStarted: boolean
  /** The account's home, once step 6 found it (reservation management). */
  home: string | null
  /** The lock directory, once step 6 bound it (reservation management). */
  lockDir: string | null
  /** The admission lock while held (reservation management). */
  lock: AdmissionLock | null
  /** Whether the run's reservation is written and not yet removed (reservation management). */
  reservationHeld: boolean
  /** Step 8's readings (admission); null before. */
  figures: AdmissionFigures | null
  /** Step 9's decision (admission): N, the shard-count data; null before. */
  admission: AdmittedDecision | null
  /** The memory watchdog once started at step 10 (the memory guard). */
  watchdog: MemoryWatchdog | null
  /** Whether the read-back was started, so a read container may exist (image preparation). */
  readBackStarted: boolean
  /** The run's scripts: the worktree's until the read-back, then the pinned image's (Terms). */
  runScripts: readonly Script[]
  /** The schedule once the shards are scheduled (scheduling); null before. */
  schedule: Schedule | null
  /** One record per scheduled shard, in shard order; none before scheduling. */
  shards: ShardRun[]
  /** The fault controller once the shards are scheduled (fault injection). */
  controller: FaultController | null
  /** The test or base image build's failure, not one a stop ended (image preparation). */
  imageBuildFailure: Failure | null
  adAdmissionFailed: boolean
  /** An internal error's failure line, when one ended steps 3–13 (`internalErrorFailureLine`). */
  internalErrorLine: string | null
  /** When the first run-level stop came; null for none. */
  firstStopTiming: RunStopTiming | null
  /** Whether `results.json` and `summary.txt` have been written (rewrite rule). */
  resultsWritten: boolean
  /** Whether a refusal is being recorded: from then on a stop changes nothing. */
  refusalBeingRecorded: boolean
  /** Whether `verdict.txt` has been renamed into place: from then on nothing changes or is written. */
  verdictRenamed: boolean
  /** Who waits for the follow loop's next change. */
  readonly waiters: (() => void)[]
}

/** The docker-down refusal (step 3): `NOT RUN: docker does not answer: <error>`, kind null, the failing docker command's message on one line. The one formatter of this text: the skill quotes it and the tests import it. */
export function dockerDownRefusal(error: string): Refusal {
  return buildRefusal(null, `docker does not answer: ${dependencyErrorText(error)}`)
}

/** The refusal of an admission lock that could not be taken for a reason other than its being busy: kind null, naming the lock file and the error on one line. */
export function lockTakeFailedRefusal(lockDir: string, error: string): Refusal {
  return buildRefusal(null, `the admission lock ${shownArgument(admissionLockPath(lockDir))} could not be taken: ${dependencyErrorText(error)}`)
}

/** The refusal of a reservation that could not be written at step 10, before it exists: kind null, the error on one line. */
export function reservationWriteFailedRefusal(error: string): Refusal {
  return buildRefusal(null, `the run's reservation could not be written: ${dependencyErrorText(error)}`)
}

/** A run-level stop's line, the run's verdict line: `FAIL: interrupted: <signal>` for an interrupt; the watchdog's and the deadline's lines as they carry them. */
export function runLevelStopLine(stop: RunLevelStop): string {
  return stop.kind === 'interrupt' ? `${FAIL_PREFIX}interrupted: ${stop.signal}` : stop.line
}

/** The cause a run-level stop fixes for a shard it stops: `stopped by <stop>`. */
export function stoppedCauseOf(stop: RunLevelStop): StoppedCause {
  return { kind: 'stopped', by: stop.kind, fixedByRunner: true }
}

/** The failure line of an internal error that ended steps 3–13 or the end files' assembly; it fails the run and is never `PASS`. */
export function internalErrorFailureLine(error: string): string {
  return `${FAIL_PREFIX}ci-run: internal error: ${dependencyErrorText(error)}`
}

/**
 * The verdict line written when verdict line or ranking threw: the
 * internal error's failure line, in the shape the invocation calls for
 * (`SELECTIVE (<scripts>): ` when it can be built, `INJECTED (<faults>): `),
 * never `PASS`.
 */
export function internalErrorVerdictLine(invocation: Invocation, scripts: readonly string[], error: string): string {
  return shapedFallbackVerdictLine(invocation, scripts, internalErrorFailureLine(error))
}

/**
 * A fallback verdict's failure line in the shape the invocation calls for
 * `SELECTIVE (<scripts>): ` prefix when it can be
 * built, then `INJECTED (<faults>): ` wrapper outside it. Never throws
 * for the selective list: a list that cannot be built leaves the line as it is.
 */
function shapedFallbackVerdictLine(invocation: Invocation, scripts: readonly string[], failureLine: string): string {
  let line = failureLine
  if (isSelectiveRun(invocation)) {
    try {
      line = `${selectiveVerdictPrefix(scripts)}${line}`
    } catch {
      // The list cannot be built; the reader then reports the line as it is.
    }
  }
  if (isInjectedRun(invocation)) line = `${injectedVerdictPrefix(invocation.faults)}${line}`
  return line
}

/**
 * The verdict line written when step 5's composition threw: with a run-level stop recorded, that stop's line
 * (`runLevelStopLine`), which is the run's verdict whatever else failed; else
 * the internal error's (`internalErrorVerdictLine`). Either in the shape the
 * invocation calls for. Never `PASS`.
 */
function fallbackVerdictLine(seq: Pick<RunSequence, 'validated' | 'runScripts' | 'state'>, err: unknown): string {
  const invocation = seq.validated.invocation
  const scripts = seq.runScripts.map((script) => script.fileName)
  const stop = seq.state.firstStop
  if (stop !== null) return shapedFallbackVerdictLine(invocation, scripts, runLevelStopLine(stop))
  return internalErrorVerdictLine(invocation, scripts, dependencyErrorText(err))
}

/** shared runner helpers's run state as the run starts: no stop, nothing checked, packed or built (image preparation's `initialImageState`). */
export function createInitialRunState(): RunState {
  return {
    firstStop: null,
    baseImage: null,
    baseBuildToken: null,
    latestCheckCredential: null,
    packingStartedAtMs: null,
    tarballPath: null,
    packageSha256: null,
    baseBuildStep: null,
    baseBuildRun: null,
    cleanupFailures: [],
    images: initialImageState(),
    imageBuildInProgress: null,
  }
}

/** A runner log that can be sealed: once sealed every write is dropped, so nothing is written after the run's last act. */
export interface SealableRunnerLog extends RunnerLogWriter {
  /** Drops every later write. */
  seal(): void
  /** Whether it is sealed. */
  isSealed(): boolean
}

/** Wraps a runner-log writer so it can be sealed; main builds the run's log with it. */
export function createSealableRunnerLog(inner: RunnerLogWriter): SealableRunnerLog {
  let sealed = false
  const write = (line: string): void => {
    if (!sealed) inner(line)
  }
  return Object.assign(write, {
    path: inner.path,
    childOutput: (text: string): void => {
      if (!sealed) inner.childOutput(text)
    },
    error: (err: unknown, context?: string): void => {
      if (!sealed) inner.error(err, context)
    },
    redactValues: (values: Iterable<string>): void => inner.redactValues(values),
    seal: (): void => {
      sealed = true
    },
    isSealed: (): boolean => sealed,
  })
}

/** Seals a runner log built by `createSealableRunnerLog`; any other writer is left as it is. */
export function sealRunnerLog(log: RunnerLogWriter): void {
  const sealable = log as Partial<SealableRunnerLog>
  if (typeof sealable.seal === 'function') sealable.seal()
}

/** Writes an error to the runner log; an append that fails is dropped (it already went to standard error). */
function sayError(seq: Pick<RunSequence, 'run'>, err: unknown, context: string): void {
  try {
    seq.run.log.error(err, context)
  } catch {
    // The failed append already went to standard error.
  }
}

/** Calls one of 's hooks; a throw is logged and changes nothing. */
function callRunHook(seq: RunSequence, name: string, call: () => void): void {
  try {
    call()
  } catch (err) {
    sayError(seq, err, `the ${name} hook`)
  }
}

/** Builds the run's state record after validation. */
function createRunSequence(deps: RunnerDeps, run: RunContext, validated: ValidatedRun, hooks: RunSequenceHooks): RunSequence {
  const say: RunnerLogSink = (line) => {
    try {
      run.log(line)
    } catch {
      // The failed append already went to standard error.
    }
  }
  const state = createInitialRunState()
  const seq: RunSequence = {
    deps,
    run,
    validated,
    owner: { runId: run.runId, pid: deps.pid },
    docker: { spawn: deps.spawn, env: childEnvironment(deps.env), cwd: deps.worktreeRoot },
    state,
    hooks,
    say,
    canaries: createShardCanaryDrawer(deps.randomBytes),
    retirer: createShardRetirer({ deps, runDir: run.runDir, log: say, state,
      allowLogs: (shard, text) => certifyDockerLogs(seq, shard, text) }),
    codexLogin: null,
    codexNative: null,
    codexLoginReleased: false,
    codexSecrets: new Set(),
    codexRetired: true,
    performanceLock: null,
    performanceBuildLock: null,
    codexLoginWaitMs: validated.runScripts.some(script => isCodexScript(script.fileName)) ? CODEX_LOGIN_LOCK_WAIT_MS : 0,
    step: 'docker-check',
    endOfRunStep: null,
    endOfRunStarted: false,
    home: null,
    lockDir: null,
    lock: null,
    reservationHeld: false,
    figures: null,
    admission: null,
    watchdog: null,
    readBackStarted: false,
    runScripts: validated.runScripts,
    schedule: null,
    shards: [],
    controller: null,
    imageBuildFailure: null,
    adAdmissionFailed: false,
    internalErrorLine: null,
    firstStopTiming: null,
    resultsWritten: false,
    refusalBeingRecorded: false,
    verdictRenamed: false,
    waiters: [],
  }
  return seq
}

/** Wakes whoever waits on the follow loop (a shard's end, a stop). */
function wakeRunSequence(seq: RunSequence): void {
  for (const waiter of seq.waiters.splice(0)) waiter()
}

/** Whether a run-level stop has been recorded: the check between steps. */
export function runStopRecorded(seq: Pick<RunSequence, 'state'>): boolean {
  return seq.state.firstStop !== null
}

/** Begins a step: records it, tells 's hook, and answers whether a run-level stop has been recorded, so the step must not start. */
function enterStep(seq: RunSequence, step: RunSequenceStep): boolean {
  seq.step = step
  const onStep = seq.hooks.onStep
  if (onStep !== undefined) callRunHook(seq, 'step', () => onStep(seq, step))
  return runStopRecorded(seq)
}

/** Begins an end-of-run step: records it and tells 's hook. */
function enterEndOfRunStep(seq: RunSequence, step: EndOfRunStep): void {
  seq.endOfRunStep = step
  const onEndOfRunStep = seq.hooks.onEndOfRunStep
  if (onEndOfRunStep !== undefined) callRunHook(seq, 'end-of-run step', () => onEndOfRunStep(seq, step))
}

/** Releases the admission lock when the run holds it. */
function releaseAdmissionLock(seq: RunSequence): void {
  const lock = seq.lock
  seq.lock = null
  lock?.release()
}

/** Cancels every follow-loop timer the run armed: the limit timers (scheduling). fault injection's polls end with each shard's end, the stop, or `finalize`. */
function cancelFollowTimers(seq: RunSequence): void {
  for (const shard of seq.shards) {
    shard.limitTimer?.cancel()
    shard.limitTimer = null
  }
}

/**
 * Records a run-level stop: the first one decides the run's
 * line; a later one, one after the verdict's rename, or one while a refusal is
 * being recorded changes nothing (answers false). Recorded before the
 * end-of-run sequence, it ends any build in progress (SIGKILL to its process
 * group, after the stop is recorded, so reads the build as stopped), tells
 * the fault controller, cancels the limit timers and wakes the follow loop;
 * every step's check then turns the run to the end-of-run sequence, which takes
 * the final readings and fixes the causes. During the sequence it changes only
 * the run-level line, which step 5 or 6 writes. traps, deadline and
 * watchdog record stops only through this.
 */
export function recordRunLevelStop(seq: RunSequence, stop: RunLevelStop): boolean {
  if (seq.refusalBeingRecorded || seq.verdictRenamed || seq.state.firstStop !== null) return false
  seq.state.firstStop = stop
  seq.firstStopTiming = seq.endOfRunStarted ? 'during-end-of-run' : seq.schedule !== null ? 'after-scheduling' : 'before-scheduling'
  seq.say(`ci-run: run-level stop: ${runLevelStopLine(stop)}`)
  if (!seq.endOfRunStarted) {
    seq.state.baseBuildStep?.end()
    seq.state.imageBuildInProgress?.end()
    seq.controller?.noteRunStop()
    cancelFollowTimers(seq)
  }
  wakeRunSequence(seq)
  return true
}

/** Writes the status file in phase `shards` or `merge` from the run's current basis; a failed write is logged. */
function writeRunPhase(seq: RunSequence, phase: 'shards' | 'merge'): void {
  const written = writeStatusFile(seq.run.runDir, buildStatus(seq.run.basis, phase))
  if (!written.ok) seq.say(`ci-run: writing ${STATUS_FILE_NAME} in phase ${phase} failed: ${written.error}`)
}

/**
 * The one refusal path: marks the refusal as being recorded
 * (so a stop from now on changes nothing), releases the lock if held, removes
 * the reservation if written, removes the read container when the read-back
 * started , runs image cleanup (which lists and prunes nothing when
 * no test, drift or retag build started), stops the watchdog when it runs,
 * then records the refusal through recorder as the run's last act, which
 * seals the runner log. Every cleanup failure is already in the runner log
 * and never changes the refusal; a cleanup step that throws is logged and the
 * next one still runs, so the refusal is always recorded. Answers refusal
 * exit status.
 */
export async function recordRunRefusal(seq: RunSequence, refusal: Refusal): Promise<number> {
  seq.refusalBeingRecorded = true
  seq.step = 'refusal'
  const latestValues = scannedSecretValues({}, { latestCheckCredential: seq.state.latestCheckCredential })
  if (latestValues.length) switchOnRunnerLogRedaction(seq.run.log, latestValues)
  await guardedStep(seq, 'cancelling the limit timers', () => cancelFollowTimers(seq))
  await guardedStep(seq, 'releasing the admission lock', () => releaseAdmissionLock(seq))
  releasePerformanceBuildLock(seq)
  await guardedStep(seq, "removing the run's reservation", () => removeRunReservation(seq))
  if (seq.readBackStarted) {
    await guardedStep(seq, 'removing the read container', async () => {
      const removal = await removeReadContainerIfPresent(seq.docker, seq.owner, seq.say)
      if (removal.kind === 'failed') seq.state.cleanupFailures.push(removal.line)
    })
  }
  await guardedStep(seq, "cleaning up the run's images", async () => {
    await cleanupRunImages({ docker: seq.docker, owner: seq.owner, clock: seq.deps.clock, log: seq.say }, seq.state)
  })
  const watchdog = seq.watchdog
  if (watchdog !== null) {
    await guardedStep(seq, 'stopping the memory watchdog', async () => {
      await watchdog.stop()
    })
  }
  postcheckCodex(seq)
  let finalRefusal = refusal
  if (seq.codexLogin) {
    const leaks = secretScan(seq.run.runDir, seq.codexSecrets, seq.state.tarballPath, seq.run.log, true)
    if (seq.internalErrorLine || leaks.length) finalRefusal = buildRefusal(null, seq.internalErrorLine ?? 'Codex login secret scan failed')
  }
  return recordRefusal(seq.run, scanLatestCheckRefusal(seq, finalRefusal, latestValues))
}

/** Refusals never reach endOfRun: scan existing artifacts and mask their final records here. */
function scanLatestCheckRefusal(seq: RunSequence, refusal: Refusal, values: readonly string[]): Refusal {
  if (!values.length) return refusal
  const mask = scannedValueMasker(values)
  let failures: readonly Failure[]
  try {
    failures = secretScan(seq.run.runDir, values, seq.state.tarballPath, seq.run.log)
  } catch (err) {
    failures = [integrityFailure('secret-scan', `the integrity checks could not run: ${dependencyErrorText(err)}`, null)]
  }
  return {
    ...refusal,
    summary: mask(refusal.summary),
    details: [...refusal.details, ...failures.map(failure => failure.line)].map(mask),
  }
}

/** One guarded step of the refusal path, `finishRun` or the end of run: a throw is logged and changes nothing, so the next step and the refusal or the verdict still come. */
async function guardedStep(seq: RunSequence, context: string, step: () => void | Promise<void>): Promise<void> {
  try {
    await step()
  } catch (err) {
    sayError(seq, err, context)
  }
}

/** Removes the run's reservation when written (reservation management); a failure is already logged and is listed as a cleanup failure. */
function removeRunReservation(seq: RunSequence): void {
  if (!seq.reservationHeld || seq.lockDir === null) return
  seq.reservationHeld = false
  const removal = removeReservation(seq.lockDir, seq.owner, seq.say)
  if (removal.kind === 'failed') seq.state.cleanupFailures.push(removal.line)
}

/** What a part of the sequence ended with: go on, go to the end of run, or a recorded refusal with its exit status. */
type SequencePartOutcome =
  | {
      readonly kind: 'go-on'
    }
  | {
      readonly kind: 'end-of-run'
    }
  | {
      readonly kind: 'refused'
      readonly exitStatus: number
    }

const GO_ON: SequencePartOutcome = { kind: 'go-on' }
const TO_END_OF_RUN: SequencePartOutcome = { kind: 'end-of-run' }

/** A refusal, unless a run-level stop came first: then the stop decides, and the run goes to its end of run. */
async function refuseUnlessStopped(seq: RunSequence, refusal: Refusal): Promise<SequencePartOutcome> {
  if (runStopRecorded(seq)) return TO_END_OF_RUN
  return { kind: 'refused', exitStatus: await recordRunRefusal(seq, refusal) }
}

export type CodexFailureSite =
  | CodexBridgeFailureSite
  | 'seal-collect' | 'log-collect' | 'log-certify' | 'postcheck' | 'retirement' | 'track-close' | 'track' | 'shard-start'
  | 'bridge-connect' | 'seal-precondition' | 'seal-exec' | 'seal-unfinished-consumers' | 'bridge-close'
  | 'handoff-summary' | 'handoff-evidence' | 'end-shard' | 'final-evidence' | 'final-scan'

export const CODEX_FAILURE_SITE_PREFIX = 'codex-failure-site: '

export function codexFailureSiteLine(site: CodexFailureSite): string {
  return `${CODEX_FAILURE_SITE_PREFIX}${site}`
}

function failCodex(seq: RunSequence, site: CodexFailureSite): void {
  if (seq.codexFailed) return
  seq.codexFailed = true
  if (!seq.codexLoginReleased) {
    try { seq.codexLogin?.fail() } catch { /* terminal, including for later bridge requests */ }
  }
  seq.internalErrorLine = internalErrorFailureLine(CODEX_LOGIN_RECOVERY)
  seq.say(codexFailureSiteLine(site))
  seq.say(seq.internalErrorLine)
}

function certifyDockerLogs(seq: RunSequence, shard: number, text: string): boolean {
  if (!seq.codexLogin) return true
  const dedicated = shardRunOf(seq, shard)?.assignment.assigned.some(isCodexScript)
  if (seq.codexFailed && dedicated) return false
  try {
    if (!seq.codexClosing && !seq.codexLoginReleased && !seq.codexFailed) seq.codexLogin.collect()
  } catch {
    failCodex(seq, 'log-collect')
    return false
  }
  try {
    for (const token of seq.codexSecrets) if (text.includes(token)) throw new Error()
    return true
  } catch {
    failCodex(seq, 'log-certify')
    return false
  }
}

function postcheckCodex(seq: RunSequence): void {
  if (!seq.codexLogin || seq.codexLoginReleased || seq.codexFailed) return
  try { seq.codexLogin.postcheck() } catch { failCodex(seq, 'postcheck') }
}

/** A login postcheck is not evidence of container removal. Verify separately,
 * under the login lease, and retry failed cleanup even after a postcheck. */
async function verifyCodexRetirement(seq: RunSequence): Promise<void> {
  if (!seq.codexLogin || seq.codexRetired || seq.codexLoginReleased) return
  try {
    for (const shard of seq.shards.filter(shard => shard.start?.containerCreated && shard.assignment.assigned.some(isCodexScript))) {
      const name = shardContainerName(seq.owner, shard.assignment.shard)
      const state = await inspectContainerState(seq.docker, name)
      if (!state.ok) throw new Error('Codex container retirement could not be verified')
      if (state.value !== null) {
        if (state.value.labels[OWNER_LABEL] !== formatOwner(seq.owner)) throw new Error('Codex container ownership conflict')
        const removed = await runDocker(seq.docker, ['docker', 'container', 'rm', '--force', name])
        if (removed.exitCode !== 0) throw new Error('Codex container retirement unresolved')
        const after = await inspectContainerState(seq.docker, name)
        if (!after.ok || after.value !== null) throw new Error('Codex container retirement unresolved')
      }
    }
    const survivors = await runDocker(seq.docker, codexLoginContainerListArgs())
    assertNoCodexLoginContainers(survivors.exitCode, dockerText(survivors.stdout))
    seq.codexRetired = true
  } catch {
    seq.say('Codex container retirement unresolved; login lease held until runner exit; subsequent admission refuses surviving login containers')
    failCodex(seq, 'retirement')
  }
}

/** What admission asks for, from the validated run and shared runner helpers's cap. */
function admissionRequestOf(validated: ValidatedRun): AdmissionRequest {
  return {
    requestedShards: validated.requestedShards,
    units: validated.units.length,
    effectiveShards: validated.effectiveShards,
    canChooseShards: canChooseShards(validated.invocation),
    capBytes: SHARD_MEMORY_CAP_BYTES,
    extraMemoryBytes: validated.runScripts.filter(script => isCodexScript(script.fileName)).length * CODEX_EXTRA_MEMORY_BYTES,
    driverScripts: validated.runScripts.filter(script => isBurstDriverScript(script.fileName)).length,
    minimumShards: Math.max(1, validated.units.filter(unit => unit.scripts.some(script => isCodexScript(script.fileName))).length + (validated.units.some(unit => !unit.scripts.some(script => isCodexScript(script.fileName))) ? 1 : 0)),
  }
}

/**
 * Steps 3–11, in order, each refusal through the one refusal
 * path: the docker check; the base-image check ; packing ; the
 * account's home, the lock directory and the lock (a failed home lookup
 * refuses here, and nothing reads the password file earlier); the sweep under
 * the lock , its cleanup failures kept for the results; the readings
 * (with reservation reader); the disk, memory and CPU fits choosing N
 * ; the reservation , then the watchdog's start ; the lock's
 * release. A stop recorded meanwhile sends the run to its end of run.
 */
async function admitRun(seq: RunSequence): Promise<SequencePartOutcome> {
  const { deps, run, validated } = seq
  const checked = checkBuildInputs(deps.env, deps.worktreeRoot, run.runDir, validated.invocation.adCandidateDist)
  if (!checked.ok) return refuseUnlessStopped(seq, buildRefusal(null, checked.reason))
  // Step 3: docker answers.
  if (enterStep(seq, 'docker-check')) return TO_END_OF_RUN
  const answer = await checkDockerAnswers(seq.docker)
  if (!answer.ok) return refuseUnlessStopped(seq, dockerDownRefusal(answer.error))
  // Step 4: the base image, and its build's prerequisites when it is missing.
  if (enterStep(seq, 'base-image-check')) return TO_END_OF_RUN
  const base = await checkBaseImage(deps, seq.state).finally(() => {
    // Protect all later diagnostics, including a thrown base check and cleanup
    // before an ordinary refusal. Other credential sources keep their policy.
    const values = scannedSecretValues({}, { latestCheckCredential: seq.state.latestCheckCredential })
    if (values.length) switchOnRunnerLogRedaction(run.log, values)
  })
  if (!base.ok) {
    if (base.adFailure) {
      seq.adAdmissionFailed = true
      if (!runStopRecorded(seq)) {
        seq.imageBuildFailure = imageBuildFailure(`${FAIL_PREFIX}${adLatestRefusalReason(base.adFailure)}`)
        seq.say(seq.imageBuildFailure.line)
      }
      return TO_END_OF_RUN
    }
    return refuseUnlessStopped(seq, base.refusal)
  }
  // Step 5: packing.
  if (enterStep(seq, 'packing')) return TO_END_OF_RUN
  await takePerformanceBuildLock(seq)
  if (runStopRecorded(seq)) return TO_END_OF_RUN
  const packed = await packPackage(deps, run.runDir, seq.state)
  if (!packed.ok) return refuseUnlessStopped(seq, packed.refusal)
  // Step 6: the account's home, the lock directory, the lock.
  if (enterStep(seq, 'lock')) return TO_END_OF_RUN
  const home = resolveAccountHome(deps)
  if (!home.ok) return refuseUnlessStopped(seq, home.refusal)
  seq.home = home.home
  const lockDir = deps.lockDir ?? admissionLockDir(home.home)
  seq.lockDir = lockDir
  const take = await takeAdmissionLock(lockDir, seq.owner, deps.clock)
  if (take.kind === 'busy') return refuseUnlessStopped(seq, take.refusal)
  if (take.kind === 'error') return refuseUnlessStopped(seq, lockTakeFailedRefusal(lockDir, take.error))
  seq.lock = take.lock
  // Step 7: the sweep, under the lock.
  if (enterStep(seq, 'sweep')) return TO_END_OF_RUN
  seq.state.cleanupFailures.push(...(await sweepLeftovers({ docker: seq.docker, lockDir, probe: deps, clock: deps.clock, log: seq.say })))
  // Step 8: the readings, under the lock.
  if (enterStep(seq, 'readings')) return TO_END_OF_RUN
  const readings = await takeFullAdmissionReadings({
    deps,
    docker: seq.docker,
    runDir: run.runDir,
    lockDir,
    readReservations: (dir) => readReservations(dir, deps),
    home: home.home,
  })
  if (!readings.ok) return refuseUnlessStopped(seq, failedReadingRefusal(readings))
  const figures = readings.value
  seq.figures = figures
  // Step 9: the disk check, then the memory and CPU fits, choosing N.
  if (enterStep(seq, 'admission')) return TO_END_OF_RUN
  const request = admissionRequestOf(validated)
  const decision = decideAdmission(figures, request, () => listResultsDirectories(deps.env))
  if (decision.kind === 'refused') return refuseUnlessStopped(seq, decision.refusal)
  seq.admission = decision
  // Step 10: the reservation, then the watchdog.
  if (enterStep(seq, 'reservation')) return TO_END_OF_RUN
  const reserved = writeReservation(lockDir, { owner: seq.owner, shards: decision.shards, memoryCapBytes: SHARD_MEMORY_CAP_BYTES, extraMemoryBytes: request.extraMemoryBytes, driverScripts: request.driverScripts, kind: validated.kind })
  if (!reserved.ok) return refuseUnlessStopped(seq, reservationWriteFailedRefusal(reserved.error))
  seq.reservationHeld = true
  const watchdog = createMemoryWatchdog({
    deps,
    docker: seq.docker,
    home: home.home,
    runDir: run.runDir,
    before: figures.readings.beforeWorkingSet,
    limitBytes: figures.readings.podLimitBytes,
    ceiling: figures.ceiling,
    runningShards: () => runningShardsOf(seq),
    onSample: (sample) => followSample(seq, sample),
    onStop: (stop) => {
      recordRunLevelStop(seq, stop)
    },
    log: seq.say,
  })
  seq.watchdog = watchdog
  watchdog.start()
  // Step 11: the lock's release.
  enterStep(seq, 'lock-release')
  releaseAdmissionLock(seq)
  return GO_ON
}

/** Packing/builds share the same guard as container workloads. Only the
 * native script takes it exclusively; waiting for login takes no guard.
 * A run deadline/signal bounds this wait through the normal stop hooks. */
async function takePerformanceBuildLock(seq: RunSequence): Promise<void> {
  const home = seq.deps.lockDir ? null : resolveAccountHome(seq.deps)
  if (home && !home.ok) throw new Error(home.refusal.summary)
  const dir = seq.deps.lockDir ?? admissionLockDir(home && home.ok ? home.home : '')
  const prepared = ensureLockDir(dir)
  if (!prepared.ok) throw new Error(prepared.error)
  const path = join(physicalDirectory(dir), PERFORMANCE_LOCK_FILE)
  const opened = openLockFile(path, 'shared')
  if (!opened.ok) throw new Error(opened.error)
  seq.performanceBuildLock = opened.value
  // Pin the inode across build-lock release and every mount. This separate
  // read-only open file description never takes or prolongs a flock.
  seq.performanceLock = { path, fd: openRunnerFile(path) }
  for (;;) {
    if (runStopRecorded(seq)) return
    const attempt = opened.value.tryLock()
    if (attempt.kind === 'taken') return
    if (attempt.kind === 'error') throw new Error(attempt.error)
    await new Promise<void>(resolve => seq.deps.clock.setTimeout(resolve, 250))
  }
}

function releasePerformanceBuildLock(seq: RunSequence): void {
  seq.performanceBuildLock?.release()
  seq.performanceBuildLock = null
}

/** Check each handoff and repeat the complete protected scan at close.
 * Ordinary evidence can still be changing, so its final scan uses memory. */
function cleanCodexEvidence(seq: RunSequence): boolean {
  for (const shard of seq.shards) {
    if (!shard.start) continue
    const { assigned, shard: k } = shard.assignment
    const dir = shardSubdirectoryPath(seq.run.runDir, k)
    const retired = shard.retirement
    if (!assigned.some(isCodexScript)) {
      if (retired?.kind === 'retired' && retired.removal.kind === 'removed' &&
          secretScan(dir, seq.codexSecrets, null, seq.run.log, true, seq.run.runDir).length) {
        shard.resultFileAtFinalReading = { kind: 'missing' }
        shard.withheld = { kind: 'readable', endMarker: false, inProgress: null, scripts: [] }
        return false
      }
      continue
    }
    if (retired?.kind !== 'retired' || retired.removal.kind !== 'removed' ||
        retired.logSave.kind !== 'saved' || retired.kill.kind === 'failed' ||
        secretScan(dir, seq.codexSecrets, null, seq.run.log, true, seq.run.runDir).length) return false
    const result = protectedShardStatus(dir, assigned)
    if (!result.safe || result.scripts.some(row =>
      isCodexScript(row.fileName) && row.result === 'pass' &&
      !hasCodexGateEvidence(dir, row.fileName, seq.codexLogin!.model, shard.consumers?.completed()))) return false
  }
  return scanFileForValues(seq.run.log.path, [...seq.codexSecrets].map(value => Buffer.from(value))).kind === 'clean'
}

async function finishCodexTrack(seq: RunSequence): Promise<void> {
  const login = seq.codexLogin
  if (!login || seq.codexLoginReleased) return
  // close() forbids further storage operations. Finish every active bridge first.
  for (const shard of seq.shards) {
    if (shard.start && shard.assignment.assigned.some(isCodexScript)) {
      await endShard(seq, shard, { kind: 'kill' }, seq.state.firstStop ? stoppedCauseOf(seq.state.firstStop) : null)
    }
  }
  try {
    seq.codexClosing = true
    await login.close({
      async retire() {
        await verifyCodexRetirement(seq)
        return seq.codexRetired && !seq.codexFailed
      },
      async scan() { return cleanCodexEvidence(seq) },
    })
    seq.codexLoginReleased = true
  } catch { failCodex(seq, 'track-close') }
}

/** Verify this checkout's checker before running it, with no network or login.
 * The probe and the later credentialed run must name the same immutable image. */
export function codexProbeArgs(root: string, imageId: string, env: ChildEnvironmentSource = process.env): string[] {
  const inputs = checkBuildInputs(env, root)
  if (!inputs.ok) throw new Error(inputs.reason)
  const source = join(root, 'docker/install-real-codex.sh')
  if (!lstatEvidenceEntry(source).isFile()) throw new Error('Codex installer is not a regular file')
  const digest = createPackageHash('sha256').update(readRunnerBytes(source)).digest('hex')
  return ['--network=none', '--pull=never', '--read-only', '--user', 'testuser', '--entrypoint', '/bin/bash',
    imageIdOperand(imageId), '-euc', [
      'checker=/opt/cscb-ci/install-real-codex.sh',
      '[[ -f "$checker" && ! -L "$checker" ]]',
      'printf "%s  %s\\n" "$1" "$checker" | sha256sum --check --status',
      'id -u',
      'exec /bin/bash "$checker" --verify "$2"',
    ].join('\n'), 'codex-probe', digest, `/opt/codex/${CODEX_VERSION}/codex`]
}

export function parseCodexProbe(imageId: string, uid: number, exitCode: number | null, stdout: string): CodexImageProof {
  if (exitCode !== 0 || !IMAGE_ID_PATTERN.test(imageId) || stdout !== `${uid}\n${JSON.stringify(CODEX_RELEASE)}\n`) {
    throw new Error('Codex image testuser UID or native install verification failed')
  }
  return { imageId, install: JSON.parse(stdout.slice(stdout.indexOf('\n') + 1)) }
}

async function runCodexTrack(seq: RunSequence, pinnedId: string, tarballPath: string, secrets: ReadonlySet<string>): Promise<void> {
  const shards = seq.shards.filter(shard => shard.assignment.assigned.some(isCodexScript))
  if (!shards.length || runStopRecorded(seq)) return
  const { deps } = seq
  const waitingAt = deps.clock.now()
  try {
    if (!deps.codexLogin) throw new Error('Codex login dependencies unavailable')
    seq.codexLogin = await acquireCodexLogin({
      env: deps.env, uid: deps.uid, deps: deps.codexLogin, cancelled: () => runStopRecorded(seq),
      retainSecrets(values) {
        for (const value of values) {
          seq.codexSecrets.add(value)
          seq.codexSecrets.add(JSON.stringify(value).slice(1, -1))
        }
        switchOnRunnerLogRedaction(seq.run.log, seq.codexSecrets)
        deps.retainCodexSecrets?.([...seq.codexSecrets])
      },
    })
    seq.say(`recorded: codex-model ${seq.codexLogin.model}`)
    seq.codexRetired = false
    const survivors = await runDocker(seq.docker, codexLoginContainerListArgs())
    assertNoCodexLoginContainers(survivors.exitCode, dockerText(survivors.stdout))
    seq.codexRetired = true
    if (runStopRecorded(seq)) return
    const probe = `${shardContainerName(seq.owner, 1)}-uid`
    const probeArgs = codexProbeArgs(deps.worktreeRoot, pinnedId, deps.env)
    try {
      const uid = await runDocker(seq.docker, ['docker', 'run', '--name', probe, ...dockerLabelArguments(shardContainerLabels(seq.owner)), '--memory', String(SHARD_MEMORY_CAP_BYTES), '--memory-swap', String(SHARD_MEMORY_CAP_BYTES), '--cpus', String(CPUS_PER_SHARD), '--pids-limit', String(SHARD_PIDS_LIMIT), ...probeArgs])
      seq.codexNative = parseCodexProbe(pinnedId, deps.uid, uid.exitCode, dockerText(uid.stdout))
      seq.say(`recorded: codex-image ${JSON.stringify(seq.codexNative)}`)
    } finally {
      const removed = await removeContainer(seq.docker, probe)
      if (!removed.ok) throw new Error('Codex UID probe cleanup failed')
    }
    seq.codexLoginWaitMs = Math.max(0, deps.clock.now() - waitingAt)
    for (const shard of shards) {
      if (runStopRecorded(seq)) break
      await startOneShard(seq, shard, pinnedId, tarballPath, secrets)
      if (shard.start?.start.kind !== 'started') { failCodex(seq, 'shard-start'); break }
      while (!shard.ended && !runStopRecorded(seq)) await new Promise<void>(resolve => seq.waiters.push(resolve))
      if (seq.codexFailed) break
    }
  } catch (error) {
    if (seq.codexLogin && !seq.codexRetired) failCodex(seq, 'track')
    else if (!runStopRecorded(seq)) {
      seq.internalErrorLine = internalErrorFailureLine(dependencyErrorText(error))
      seq.say(seq.internalErrorLine)
    }
  } finally {
    await finishCodexTrack(seq)
  }
}

/** image preparation's image steps' context. */
function runImagesContextOf(seq: RunSequence): RunImagesContext {
  return { docker: seq.docker, sendSignal: seq.deps.sendSignal, owner: seq.owner, clock: seq.deps.clock, log: seq.say,
    adCandidateDist: seq.validated.invocation.adCandidateDist }
}

/**
 * Step 12, in order: the base build only when step 4
 * found the base missing and the re-check still does; the test build and pin
 * ; the read-back , whose refusal goes through the refusal path, and
 * the read container's removal; scheduling once, with the pinned image's
 * list, its duration table, the units, the invocation and the admitted N, which
 * turns the phase `shards` ( hook first) and builds the fault
 * controller ; the drift and retag builds the faults need , told to
 * the controller before any start; each shard's start , told to the
 * controller, its limit timer armed; once every start was attempted, the tag
 * move , told to the controller whatever it gave. An image-build failure
 * no stop caused skips the rest and goes to the end of run, the phase staying
 * `build`.
 */
async function buildAndStartShards(seq: RunSequence): Promise<SequencePartOutcome> {
  const { deps, run, validated } = seq
  const invocation = validated.invocation
  const images = runImagesContextOf(seq)
  // The base build, when still missing.
  if (enterStep(seq, 'base-build')) return TO_END_OF_RUN
  const baseBuild = await runBaseBuild(deps, seq.state, seq.say)
  if (baseBuild.kind === 'failed') {
    seq.imageBuildFailure = baseBuild.failure
    return TO_END_OF_RUN
  }
  // The test build and its pin.
  if (enterStep(seq, 'test-build')) return TO_END_OF_RUN
  const testBuild = await buildTestImage(images, seq.state)
  if (testBuild.failure !== null) {
    seq.imageBuildFailure = testBuild.failure
    return TO_END_OF_RUN
  }
  const pinnedId = seq.state.images.pinnedId
  if (pinnedId === null) {
    if (!runStopRecorded(seq)) seq.internalErrorLine = internalErrorFailureLine(`the test build ended ${testBuild.outcome.kind} with no pinned image and no stop`)
    return TO_END_OF_RUN
  }
  // The read-back, then the read container's removal.
  if (enterStep(seq, 'read-back')) return TO_END_OF_RUN
  seq.readBackStarted = true
  const read = await readBackPinnedImage({ docker: seq.docker, owner: seq.owner, pinnedId, log: seq.say }, validated)
  if (read.cleanupFailure !== null) seq.state.cleanupFailures.push(read.cleanupFailure)
  if (!read.ok) return refuseUnlessStopped(seq, read.refusal)
  const readRemoval = await removeReadContainerIfPresent(seq.docker, seq.owner, seq.say)
  if (readRemoval.kind === 'failed') seq.state.cleanupFailures.push(readRemoval.line)
  seq.runScripts = read.readBack.runScripts
  // Scheduling: the phase turns `shards`.
  if (enterStep(seq, 'scheduling')) return TO_END_OF_RUN
  const admission = seq.admission
  if (admission === null) throw new Error('step 12 reached with no admission decision')
  const schedule = scheduleRun({
    pinned: read.readBack.scripts.map((script) => script.fileName),
    table: read.readBack.durationTable,
    units: validated.units,
    invocation,
    shards: admission.shards,
  })
  seq.schedule = schedule
  seq.shards = schedule.assignment.map((assignment) => ({
    assignment,
    limitMs: schedule.limitsMs.get(assignment.shard) ?? shardLimitMs(assignment.expectedSeconds, invocation.shardTimeoutMinutes),
    start: null,
    limitTimer: null,
    ending: null,
    ended: false,
    finalReading: null,
    finalReadingTaken: false,
    resultFileAtFinalReading: null,
    fixedCause: null,
    fixedByStop: null,
    retirement: null,
  }))
  const onShardsScheduled = seq.hooks.onShardsScheduled
  if (onShardsScheduled !== undefined) callRunHook(seq, 'shards-scheduled', () => onShardsScheduled(seq, schedule))
  writeRunPhase(seq, 'shards')
  const controller = createFaultController({
    faults: invocation.faults,
    assignment: schedule.assignment,
    clock: deps.clock,
    runDir: run.runDir,
    handler: (notice) => onFaultNotice(seq, notice),
  })
  seq.controller = controller
  // The drift and retag builds, told to the controller before any start.
  if (enterStep(seq, 'fault-builds')) return TO_END_OF_RUN
  const faultBuilds = await buildFaultImages(images, seq.state, invocation.faults)
  controller.noteDriftBuild(faultBuilds.drift)
  controller.noteRetagBuild(faultBuilds.retag)
  // The shard starts.
  if (enterStep(seq, 'shard-starts')) return TO_END_OF_RUN
  const tarballPath = seq.state.tarballPath
  if (tarballPath === null) throw new Error('step 12 reached with no tarball')
  releasePerformanceBuildLock(seq)
  const secretValues = secretCredentialSet(deps.env, { baseBuildToken: seq.state.baseBuildToken, latestCheckCredential: seq.state.latestCheckCredential })
  const ordinary = async (): Promise<void> => {
    for (const shard of seq.shards.filter(shard => !shard.assignment.assigned.some(isCodexScript))) {
      if (runStopRecorded(seq)) break
      await startOneShard(seq, shard, pinnedId, tarballPath, secretValues)
    }
  }
  // The login waiter never owns the ordinary path, admission lock or build
  // guard. The watchdog retires ordinary shards even while this await waits.
  const tracks = await Promise.allSettled([ordinary(), runCodexTrack(seq, pinnedId, tarballPath, secretValues)])
  for (const track of tracks) if (track.status === 'rejected') throw track.reason
  // The tag move, once every start was attempted; `not-tried` when no retag image or a stop.
  enterStep(seq, 'tag-move')
  controller.noteTagMove(await moveTestTagToRetagImage(images, seq.state))
  return runStopRecorded(seq) ? TO_END_OF_RUN : GO_ON
}

/** Bind a real activation to the driver identity before it receives a login.
 * The driver creates this one nonsecret label in its private home and keeps
 * it through finish. Reusing the same directory never reuses the grant. */
function hasConsumerLabel(dir: string, expected: string): boolean {
  const fd = openScannedFile(join(dir, '.cscb-consumer'), scanFsConstants.O_RDONLY | scanFsConstants.O_NOFOLLOW | scanFsConstants.O_NONBLOCK)
  try {
    const st = statScannedFile(fd)
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid!() || (st.mode & 0o777) !== 0o600 || st.size !== expected.length) return false
    const bytes = Buffer.alloc(expected.length + 1)
    return readScannedFile(fd, bytes, 0, bytes.length, null) === expected.length &&
      bytes.subarray(0, expected.length).equals(Buffer.from(expected))
  } finally { closeScannedFile(fd) }
}

export function trackCodexConsumers(login: CodexLoginLease, script: string, trial = 0) {
  let active: string | undefined, expected = codexConsumers(script, trial)
  const acknowledged: string[] = []
  const control: CodexLoginLease = {
    ...login,
    start(volume, io) {
      const session = login.start(volume, io)
      function requireLabel(home: string) {
        const instance = expected[acknowledged.length]
        if (!instance) return login.fail()
        try {
          const pin = volume.home(home)
          try {
            if (hasConsumerLabel(pin.dir, `${script}:${trial}:${instance}`)) return instance
          } finally { pin.close() }
        } catch { /* only the fixed refusal crosses the boundary */ }
        return login.fail()
      }
      return {
        ...session,
        activate(home) {
          if (active) return login.fail()
          requireLabel(home)
          session.activate(home)
          active = home
        },
        finish(home, stopped) {
          if (active !== home) return login.fail()
          const instance = requireLabel(home)
          session.finish(home, stopped)
          active = undefined
          acknowledged.push(instance)
        },
      }
    },
  }
  return {
    control,
    complete: () => !active && expected.length > 0 && expected.length === acknowledged.length,
    completed: () => active ? -1 : acknowledged.length,
    next(nextScript?: string, nextTrial = 0) {
      if (active || !expected.length || expected.length !== acknowledged.length) return login.fail()
      script = nextScript ?? ''
      trial = nextTrial
      expected = codexConsumers(script, trial)
      acknowledged.length = 0
    },
  }
}

async function codexControl(seq: RunSequence, argv: string[]): Promise<string> {
  const result = await seq.deps.spawn({
    argv, env: seq.docker.env, cwd: seq.deps.worktreeRoot, ownProcessGroup: true,
    maxOutputBytes: 256 * 1024, timeoutMs: 5000,
  }).result
  if (result.exitCode !== 0 || result.stderr) throw new Error(CODEX_LOGIN_RECOVERY)
  return dockerText(result.stdout)
}

async function connectCodexShard(seq: RunSequence, shard: ShardRun, target: ShardStartResult): Promise<LoginBridge> {
  const { inspection: inspected, start, containerId: id } = target
  const cap = SHARD_MEMORY_CAP_BYTES + CODEX_EXTRA_MEMORY_BYTES
  const login = seq.codexLogin!
  const expected = start.mounts
  if (!id || !inspected || inspected.name !== target.containerName || inspected.imageId !== seq.codexNative?.imageId ||
      inspected.labels[OWNER_LABEL] !== formatOwner(seq.owner) || inspected.labels['cscb.codex-login'] !== 'true' ||
      inspected.codexTmpfs !== CODEX_TMPFS || inspected.autoRemove || inspected.privileged ||
      sharedNamespace(inspected.networkMode) || sharedNamespace(inspected.pidMode) || sharedNamespace(inspected.ipcMode) ||
      inspected.memoryBytes !== cap || inspected.memorySwapBytes !== cap || inspected.pidsLimit !== SHARD_PIDS_LIMIT ||
      inspected.nanoCpus !== CPUS_PER_SHARD * 1e9 || expected.length !== 4 || inspected.mounts.length !== 4 ||
      expected.some(m => !inspected.mounts.some(actual => m.target === actual.target && m.source === actual.source && m.readOnly === actual.readOnly))) {
    return login.fail()
  }
  const state = await inspectContainerState(seq.docker, id)
  if (!state.ok || !state.value?.running || state.value.id !== id || state.value.labels[OWNER_LABEL] !== formatOwner(seq.owner)) return login.fail()
  const scripts = shard.assignment.assigned.filter(isCodexScript)
  if (scripts.length !== 1) return login.fail()
  shard.consumers = trackCodexConsumers(login, scripts[0]!)
  return (seq.deps.serveCodexLogin ?? serveCodexLogin)(shard.consumers.control, '/tmp', {
    // Record the bridge cause synchronously. The runner still fails at its
    // original boundary, with its own site and the fixed recovery line.
    onAbort: site => seq.say(codexFailureSiteLine(site)),
    pids: async () => codexLoginPids(await codexControl(seq, ['docker', 'top', id, '-eo', 'pid,uid,comm'])),
    cancelled: () => runStopRecorded(seq) || shard.ending !== null,
    now: () => seq.deps.clock.now(), sleep: ms => clockDelay(seq.deps.clock, ms),
  })
}

/** The normal end marker is written only after the runner's final process
 * cleanup. Ask the still-live container to seal before SIGKILL. Never assert
 * a stopped writer on the strength of a timeout, signal or absent process. */
async function sealCodexShard(seq: RunSequence, shard: ShardRun, target: ShardStartResult): Promise<void> {
  let bridge: LoginBridge | undefined
  try {
    try { bridge = await shard.bridge } catch { return failCodex(seq, 'bridge-connect') }
    if (!bridge || !target.containerId) return failCodex(seq, 'seal-precondition')
    try { seq.codexLogin!.collect() } catch { return failCodex(seq, 'seal-collect') }
    const result = shard.resultFileAtFinalReading
    if (!result || !resultFileHoldsEndMarker(result) || shard.finalReading?.running !== true) return failCodex(seq, 'seal-precondition')
    try {
      await codexControl(seq, ['docker', 'exec', '--user', 'testuser', target.containerId,
        'bun', '/ci-live/lib/codex-login-bridge.ts', 'seal', '/tmp'])
    } catch { return failCodex(seq, 'seal-exec') }
    if (result.kind === 'events' && result.events.some(row => row.kind === 'end' && row.result === 'pass' &&
        isCodexScript(row.fileName)) && !shard.consumers!.complete()) failCodex(seq, 'seal-unfinished-consumers')
  } catch { failCodex(seq, 'seal-precondition') }
  finally {
    try { await bridge?.close() } catch { failCodex(seq, 'bridge-close') }
  }
}

async function checkCodexHandoff(seq: RunSequence, shard: ShardRun): Promise<void> {
  await verifyCodexRetirement(seq)
  postcheckCodex(seq)
  const dir = shardSubdirectoryPath(seq.run.runDir, shard.assignment.shard)
  // Keep only the closed projection before even a matching log can be
  // discarded by the private scan. No untrusted failure line is retained.
  const summary = protectedShardStatus(dir, shard.assignment.assigned, shard.resultFileAtFinalReading ?? { kind: 'missing' })
  // The protected scan can remove the log. Project only after verified
  // retirement and keep the lines private unless this handoff fails.
  const snapshots = seq.codexRetired ? summary.scripts
    .filter(row => row.result === 'fail' && isCodexScript(row.fileName))
    .map(row => codexFailureSnapshotLine(row.fileName, seq.codexSecrets,
      (pattern, accept) => checkShardLog(dir, row.fileName, pattern, accept))) : []
  try {
    if (!summary.safe || !seq.codexRetired || seq.codexFailed) failCodex(seq, 'handoff-summary')
    else if (!cleanCodexEvidence(seq)) failCodex(seq, 'handoff-evidence')
  } catch { failCodex(seq, 'handoff-evidence') }
  if (seq.codexFailed) {
    shard.withheld = { kind: 'readable', endMarker: false, inProgress: null, scripts: summary.scripts }
    shard.resultFileAtFinalReading = { kind: 'missing' }
    withholdBatch(dir, seq.run.runDir)
    for (const line of snapshots) seq.say(line)
  }
}

/** Starts one shard (shard management), tells the controller (fault injection), and arms its limit timer (scheduling) at its container's start. */
async function startOneShard(seq: RunSequence, shard: ShardRun, pinnedId: string, tarballPath: string, secretValues: ReadonlySet<string>): Promise<void> {
  if (!seq.state.checkTarball) throw new Error(UNSAFE_ENTRY_REASON)
  seq.state.checkTarball(tarballPath)
  const k = shard.assignment.shard
  const controller = seq.controller
  if (shard.assignment.assigned.some(isCodexScript)) {
    seq.codexLogin?.postcheck()
    switchOnRunnerLogRedaction(seq.run.log, [...secretValues, ...seq.codexSecrets, ...(seq.codexLoginReleased ? [] : seq.codexLogin?.secretValues() ?? [])])
    seq.codexRetired = false
  }
  const result = await startShard(seq.deps, {
    keepGoing: seq.validated.invocation.keepGoing,
    performanceLockSource: seq.performanceLock?.path,
    performanceLockFd: seq.performanceLock?.fd,
    owner: seq.owner,
    runDir: seq.run.runDir,
    assignment: shard.assignment,
    failFileNames: controller?.failFileNames(k) ?? [],
    faults: seq.validated.invocation.faults,
    pinnedImageId: pinnedId,
    driftImageId: seq.state.images.driftId,
    tarballPath,
    secretValues: [...secretValues, ...seq.codexSecrets, ...(seq.codexLoginReleased ? [] : seq.codexLogin?.secretValues() ?? [])],
    canaries: seq.canaries,
    codexLoginSource: shard.assignment.assigned.some(isCodexScript) ? seq.codexLogin?.source : undefined,
    codexNative: seq.codexNative,
    codexModel: shard.assignment.assigned.some(isCodexScript) ? seq.codexLogin?.model : undefined,
    codexHostConfigKeys: shard.assignment.assigned.some(isCodexScript) ? seq.codexLogin?.hostConfigKeys : undefined,
    // The run log itself, whose sink throws when it cannot append, so no unlogged list is spawned.
    log: seq.run.log,
  })
  shard.start = result
  if (shard.assignment.assigned.some(isCodexScript) && result.start.kind === 'started') {
    shard.bridge = connectCodexShard(seq, shard, result)
  }
  controller?.noteShardStart(result.start)
  if (result.start.kind === 'started' && !runStopRecorded(seq) && !seq.endOfRunStarted) {
    shard.limitTimer = armShardLimitTimer({
      clock: seq.deps.clock,
      runDir: seq.run.runDir,
      shard: k,
      startedAtMs: result.start.startedAtMs,
      limitMs: shard.limitMs,
      onFire: (outcome) => onShardLimit(seq, shard, outcome),
    })
  }
  wakeRunSequence(seq)
  if (shard.bridge) {
    try { await shard.bridge } catch (error) {
      failCodex(seq, 'bridge-connect')
      throw error
    }
  }
}

/** The shard record of shard k; undefined for none. */
function shardRunOf(seq: RunSequence, k: number): ShardRun | undefined {
  return seq.shards.find((shard) => shard.assignment.shard === k)
}

/** Whether a shard started and has not begun to end: the shards the follow loop follows and the watchdog samples. */
function isFollowedShard(shard: ShardRun): shard is ShardRun & { start: ShardStartResult } {
  return shard.start !== null && shard.start.start.kind === 'started' && shard.ending === null
}

/** The running shards the watchdog samples (the memory guard): started, not yet ending; none once the end-of-run sequence starts. */
function runningShardsOf(seq: RunSequence): WatchdogShard[] {
  if (seq.endOfRunStarted) return []
  return seq.shards.filter(isFollowedShard).map((shard) => ({ shard: shard.assignment.shard, container: shard.start.containerId ?? shard.start.containerName }))
}

/**
 * Ends one shard, once, in order: its limit timer
 * cancelled; its final reading; its result file read; its cause fixed; its
 * retirement (SIGKILL while running, `docker.log`, removal) for the reason
 * given. A cause is fixed only for a started shard with none yet, and not when
 * the result file read after the final reading holds the end marker (it ended
 * normally) or the reading shows its container exited on its own (no stop is
 * made; it is then retired as exited). Never rejects; wakes the follow loop
 * when done.
 */
function endShard(seq: RunSequence, shard: ShardRun, requested: RetirementReason, cause: ShardCause | null, by: StopKind | null = null): Promise<void> {
  if (shard.ending !== null) return shard.ending
  const target = shard.start
  if (target === null) return Promise.resolve()
  shard.limitTimer?.cancel()
  shard.limitTimer = null
  const k = shard.assignment.shard
  shard.ending = (async () => {
    shard.finalReadingTaken = true
    const reading = await seq.retirer.finalReading(target)
    shard.finalReading = reading
    shard.resultFileAtFinalReading = readResultFile(shardSubdirectoryPath(seq.run.runDir, k))
    let reason = requested
    if (cause !== null && target.start.kind === 'started' && shard.fixedCause === null) {
      const endedNormally = resultFileHoldsEndMarker(shard.resultFileAtFinalReading)
      const exitedOnItsOwn = reading !== null && reading.running === false && reading.exitCode !== null
      if (exitedOnItsOwn && !endedNormally) reason = { kind: 'exited' }
      else if (!endedNormally) {
        shard.fixedCause = cause
        shard.fixedByStop = by
      }
    }
    const codex = shard.assignment.assigned.some(isCodexScript)
    if (codex) await sealCodexShard(seq, shard, target)
    shard.retirement = await seq.retirer.retire(target, reason)
    if (codex) await checkCodexHandoff(seq, shard)
    seq.say(`${SHARD_DIR_PREFIX}${k}: retired (${shard.retirement.reason.kind})`)
  })()
    .catch((err: unknown) => {
      if (shard.assignment.assigned.some(isCodexScript)) failCodex(seq, 'end-shard')
      else sayError(seq, err, `ending ${SHARD_DIR_PREFIX}${k}`)
    })
    .finally(() => {
      shard.ended = true
      wakeRunSequence(seq)
    })
  return shard.ending
}

/** scheduling's limit timer fired: its end marker found, a final reading now; else over its limit, its cause fixed (`wall-time limit of <m> min exceeded`) before the stop. Never throws. */
function onShardLimit(seq: RunSequence, shard: ShardRun, outcome: LimitTimerOutcome): void {
  try {
    shard.limitTimer = null
    if (seq.endOfRunStarted || shard.ending !== null) return
    if (outcome.kind === 'ended') {
      seq.controller?.noteShardEnded(outcome.shard)
      void endShard(seq, shard, { kind: 'end-marker' }, null)
      return
    }
    seq.controller?.noteShardLimit(outcome.shard)
    void endShard(seq, shard, { kind: 'limit' }, wallTimeLimitCause(shard.assignment.limitMinutes))
  } catch (err) {
    sayError(seq, err, `${SHARD_DIR_PREFIX}${shard.assignment.shard}'s limit timer`)
  }
}

/** fault injection's one notice handler: a `timeout:` stops its shard as at its limit, a `kill:` with SIGKILL, each with the decided cause fixed first; a poll's end marker takes the final reading now. Runs inside a timer callback, so it never throws. */
function onFaultNotice(seq: RunSequence, notice: FaultNotice): void {
  try {
    if (seq.endOfRunStarted) return
    const k = notice.kind === 'end-marker' ? notice.shard : notice.decision.shard
    const shard = shardRunOf(seq, k)
    if (shard === undefined || !isFollowedShard(shard)) return
    if (notice.kind === 'end-marker') {
      void endShard(seq, shard, { kind: 'end-marker' }, null)
      return
    }
    const reason: RetirementReason = notice.decision.fault.kind === 'kill' ? { kind: 'kill' } : { kind: 'limit' }
    void endShard(seq, shard, reason, notice.decision.cause)
  } catch (err) {
    sayError(seq, err, 'the fault notice handler')
  }
}

/** the memory guard's per-sample hook: a running shard whose result file holds its end marker gets its final reading now; one whose cgroup could not be read is checked for having exited on its own. */
function followSample(seq: RunSequence, sample: Sample): void {
  if (seq.endOfRunStarted) return
  for (const shardSample of sample.shards) {
    const shard = shardRunOf(seq, shardSample.shard)
    if (shard === undefined || !isFollowedShard(shard)) continue
    if (resultFileHoldsEndMarker(shardSample.resultFile)) {
      seq.controller?.noteShardEnded(shardSample.shard)
      void endShard(seq, shard, { kind: 'end-marker' }, null)
    } else if (shardSample.memoryBytes === UNREADABLE_READING) {
      void endShardIfExited(seq, shard)
    }
  }
}

/** Ends a shard whose container exited on its own, or is gone, as found by one state inspect; its cause is then read from its exit, never fixed. Never rejects. */
async function endShardIfExited(seq: RunSequence, shard: ShardRun & { start: ShardStartResult }): Promise<void> {
  try {
    const state = await inspectContainerState(seq.docker, shard.start.containerId ?? shard.start.containerName)
    if (!state.ok || (state.value !== null && state.value.running)) return
    if (seq.endOfRunStarted || shard.ending !== null) return
    seq.controller?.noteShardEnded(shard.assignment.shard)
    await endShard(seq, shard, { kind: 'exited' }, null)
  } catch (err) {
    sayError(seq, err, `checking whether ${SHARD_DIR_PREFIX}${shard.assignment.shard} exited`)
  }
}

/**
 * Step 13, the follow loop: waits, on no timer of its
 * own, until every started shard has ended or a run-level stop is recorded.
 * The three timer sources end the shards: samples (an end marker, or a
 * container that exited), limit timers, and 1 s polls while a
 * `timeout:` or `kill:` is due.
 */
async function followShards(seq: RunSequence): Promise<void> {
  enterStep(seq, 'follow')
  for (;;) {
    if (runStopRecorded(seq)) return
    if (!seq.shards.some((shard) => shard.start !== null && shard.start.start.kind === 'started' && !shard.ended)) return
    await new Promise<void>((resolve) => {
      seq.waiters.push(resolve)
    })
  }
}

/**
 * A run-level stop before the end-of-run sequence: every
 * running shard gets its final reading and is retired with its cause fixed as
 * `stopped by <stop>`; a shard not yet created takes that cause too; a shard
 * that failed to start keeps its own (end-of-run step 1 retires it).
 */
async function stopShards(seq: RunSequence, stop: RunLevelStop): Promise<void> {
  const cause = stoppedCauseOf(stop)
  const ends: Promise<void>[] = []
  for (const shard of seq.shards) {
    if (shard.ending !== null) {
      ends.push(shard.ending)
    } else if (shard.start === null) {
      shard.fixedCause = cause
      shard.fixedByStop = stop.kind
    } else if (shard.start.start.kind === 'started') {
      ends.push(endShard(seq, shard, { kind: 'run-level-stop', by: stop.kind }, cause, stop.kind))
    }
  }
  await Promise.all(ends)
}

/** After steps 3–13: cancels the limit timers and releases the lock if still held, ends what a stop or an internal error left running, then runs the end of run. Each part's throw is logged and the next part still runs, so the run still reaches its end of run. */
async function finishRun(seq: RunSequence): Promise<number> {
  await guardedStep(seq, 'cancelling the limit timers', () => cancelFollowTimers(seq))
  await guardedStep(seq, 'releasing the admission lock', () => releaseAdmissionLock(seq))
  releasePerformanceBuildLock(seq)
  const stop = seq.state.firstStop
  if (stop !== null) {
    await guardedStep(seq, 'stopping the shards', () => stopShards(seq, stop))
  } else if (seq.internalErrorLine !== null) {
    await guardedStep(seq, 'ending the shards after an internal error', async () => {
      seq.controller?.noteRunStop()
      await Promise.all(seq.shards.filter(isFollowedShard).map((shard) => endShard(seq, shard, { kind: 'kill' }, null)))
    })
  }
  return endOfRun(seq)
}

/**
 * The run sequence after validation: steps 3–11, step 12,
 * step 13, then the end of run; or a refusal. Answers main's exit status:
 * `VERDICT_WRITTEN_EXIT_STATUS` once `verdict.txt` is renamed into place,
 * refusal status after a recorded refusal. An internal error in steps
 * 3–13 is logged and the run still ends through the end of run, which
 * retires its shards and cleans up, its verdict that error's failure line.
 * The lock is released on every way out.
 */
export async function runAfterValidation(deps: RunnerDeps, run: RunContext, validated: ValidatedRun, hooks: RunSequenceHooks = {}): Promise<number> {
  const seq = createRunSequence(deps, run, validated, hooks)
  const onSequenceStart = hooks.onSequenceStart
  if (onSequenceStart !== undefined) callRunHook(seq, 'sequence-start', () => onSequenceStart(seq))
  let exitStatus: number
  try {
    exitStatus = await runSteps(seq)
  } finally {
    releaseAdmissionLock(seq)
    releasePerformanceBuildLock(seq)
    if (seq.performanceLock) {
      try { closeScannedFile(seq.performanceLock.fd) } catch { /* read-only, never locked */ }
      seq.performanceLock = null
    }
    // Preserve the last-resort retirement even when an end-file dependency
    // throws. Ordinary work may now exist before the login lease is acquired.
    for (const shard of seq.shards) {
      if (shard.start !== null && shard.ending === null) void endShard(seq, shard, { kind: 'kill' }, null)
    }
    await Promise.allSettled(seq.shards.flatMap(shard => shard.ending ? [shard.ending] : []))
    await finishCodexTrack(seq)
  }
  const onSequenceEnd = hooks.onSequenceEnd
  if (onSequenceEnd !== undefined) callRunHook(seq, 'sequence-end', () => onSequenceEnd(seq, exitStatus))
  return exitStatus
}

/**
 * Steps 3–13 and the end of run, or a refusal. An internal error in steps
 * 3–13 is logged, sets the run's internal-error line and goes through
 * `finishRun`, as a stop does; one thrown while a refusal is being recorded
 * (only by recorder, the refusal path guarding its cleanup) is thrown on.
 */
async function runSteps(seq: RunSequence): Promise<number> {
  try {
    const admitted = await admitRun(seq)
    if (admitted.kind === 'refused') return admitted.exitStatus
    if (admitted.kind === 'go-on') {
      const started = await buildAndStartShards(seq)
      if (started.kind === 'refused') return started.exitStatus
      if (started.kind === 'go-on') await followShards(seq)
    }
  } catch (err) {
    sayError(seq, err, `step ${seq.step}`)
    if (seq.refusalBeingRecorded) throw err
    seq.internalErrorLine = internalErrorFailureLine(dependencyErrorText(err))
  }
  const exit = await finishRun(seq)
  return seq.adAdmissionFailed ? FAILURE_EXIT_STATUS : exit
}

// The end of run.

/** One shard's evidence before its outcome: everything but `endedNormally` and `end`. */
type ShardEvidenceBase = Omit<ShardEvidence, 'endedNormally' | 'end'>

/** One shard's evidence, outcome and out-of-memory status as step 5 builds them. */
interface ShardEnd {
  readonly evidence: ShardEvidence
  readonly outcome: ShardOutcome
  readonly oom: OomStatus
}

/** A hex record's value, or null when missing or malformed. */
function hexRecordValue(read: HexRecordRead): string | null {
  return read.kind === 'value' ? read.value : null
}

/** A shard's anon peak and peak PIDs (the memory guard); a throw is logged and gives an unknown peak. */
function shardPeaksOf(seq: RunSequence, k: number, samples: readonly ShardSample[], final: FinalReading | null): ShardPeaks {
  try {
    return shardPeaks(samples, final)
  } catch (err) {
    sayError(seq, err, `${SHARD_DIR_PREFIX}${k}'s anon peak`)
    return { anonPeak: { bytes: null, pageCacheBytes: null, mark: 'unknown' }, peakPids: null }
  }
}

/**
 * One shard's evidence ( start and reading, peaks and out-of-memory
 * line, seconds, in-shard records, the fixed cause) and its
 * outcome , read from its subdirectory, which is final after end-of-run
 * step 1. Its failed readings are its samples' (0 when never sampled) plus its
 * final reading's.
 */
function shardEndOf(seq: RunSequence, shard: ShardRun, samples: readonly Sample[], report: MemoryWatchdogReport | null, timing: TimingValues): ShardEnd {
  const k = shard.assignment.shard
  const dir = shardSubdirectoryPath(seq.run.runDir, k)
  const reading = shard.finalReading
  const resultFile = shard.resultFileAtFinalReading ?? readResultFile(dir)
  const oom = classifyOom({ shard: k, assigned: shard.assignment.assigned }, samples, reading === null ? null : { reading: reading.final, resultFile })
  const peaks = shardPeaksOf(
    seq,
    k,
    samples.flatMap((sample) => sample.shards.filter((shardSample) => shardSample.shard === k)),
    reading?.final ?? null,
  )
  const start = shard.start
  const base: ShardEvidenceBase = {
    shard: k,
    assigned: shard.assignment.assigned,
    expectedSeconds: shard.assignment.expectedSeconds,
    limitMinutes: shard.assignment.limitMinutes,
    seconds: timing.shards.find((entry) => entry.shard === k)?.seconds ?? null,
    anonPeak: peaks.anonPeak,
    peakPids: peaks.peakPids,
    final: { oomKilled: reading?.final.oomKilled ?? UNREADABLE_READING, oomKillCount: reading?.final.oomKillCount ?? UNREADABLE_READING },
    failedReadings: (report?.shardFailedReadings.get(k) ?? 0) + (reading?.failedReadings.length ?? 0),
    packageSha256: hexRecordValue(readHexRecord(join(dir, PACKAGE_SHA256_FILE_NAME), SHA256_HEX_LENGTH)),
    dependencyFingerprint: hexRecordValue(readHexRecord(join(dir, DEPENDENCY_FINGERPRINT_FILE_NAME), SHA256_HEX_LENGTH)),
    imageId: start?.imageId ?? null,
    inspection: start?.inspection ?? null,
    inspectionError: start?.inspectionError ?? null,
    start: start?.start ?? null,
    canary: start?.start.canary ?? '',
    resultFile,
    fixedCause: shard.fixedCause,
    exitCode: reading?.exitCode ?? null,
    oomLine: oomLineOf(k, oom),
  }
  const outcome = shard.withheld ? decideShardOutcome(base, shard.withheld, false) : readShardOutcome(base, dir)
  return { evidence: { ...base, endedNormally: outcome.endedNormally, end: outcome.end }, outcome, oom }
}

/** The modes `results.json` records: the run directory's, the tarball's, and each `shard-<k>` directory's, read without following a link. */
function readRunModes(runDir: string, tarballPath: string | null): RunModes {
  const runDirMode = lstatRunDirEntry(runDir).mode
  let tarball: number | null = null
  if (tarballPath !== null) {
    try {
      tarball = lstatRunDirEntry(tarballPath).mode
    } catch {
      tarball = null
    }
  }
  const shardDirs: Record<string, number> = {}
  const listed = readStrictNames(runDir)
  if (!listed.ok) throw new Error(listed.reason)
  const names = listed.names
    .filter((name) => INTEGRITY_SHARD_DIR_PATTERN.test(name))
    .sort((a, b) => Number(a.slice(SHARD_DIR_PREFIX.length)) - Number(b.slice(SHARD_DIR_PREFIX.length)))
  for (const name of names) {
    try {
      const entry = lstatRunDirEntry(join(runDir, name))
      if (entry.isDirectory()) shardDirs[name] = entry.mode
    } catch {
      // A directory gone or unreadable is not recorded.
    }
  }
  return { runDir: runDirMode, tarball, shardDirs }
}

/** The cap line and record (the memory guard); a throw is logged, and the unknown form is tried before giving up (null). */
function capReportOf(seq: RunSequence, passed: boolean, shards: readonly CapShard[]): CapReport | null {
  const invocation = seq.validated.invocation
  const actualShards = shards.map(shard => ({ ...shard, capBytes: SHARD_MEMORY_CAP_BYTES +
    (seq.shards.find(run => run.assignment.shard === shard.shard)?.assignment.assigned.some(isCodexScript) ? CODEX_EXTRA_MEMORY_BYTES : 0) }))
  let capUsedBytes = Math.max(SHARD_MEMORY_CAP_BYTES, ...actualShards.map(shard => shard.capBytes))
  try {
    const rule = capRule(SHARD_MEMORY_CAP_BYTES, actualShards)
    capUsedBytes = actualShards.find(shard => shard.shard === rule.source?.shard)?.capBytes ?? capUsedBytes
    return buildCapReport({ invocation, passed, capUsedBytes, rule, shards: actualShards })
  } catch (err) {
    sayError(seq, err, 'the cap rule')
  }
  try {
    const unknown = shards.map((shard): CapShard => ({ shard: shard.shard, anonPeak: { bytes: null, pageCacheBytes: null, mark: 'unknown' }, killed: shard.killed }))
    return buildCapReport({ invocation, passed, capUsedBytes, rule: { derivedBytes: null, source: null }, shards: unknown })
  } catch (err) {
    sayError(seq, err, 'the cap line')
    return null
  }
}

/** What step 5 composes: the verdict line and the results value (null when it could not be assembled). */
interface EndFiles {
  readonly verdict: string
  readonly results: Results | null
  readonly scriptFailureOnly?: boolean
}

/**
 * Composes the verdict line and `results.json`'s value (step 5),
 * in and order: each shard's evidence and out-of-memory status;
 * the outcomes; the pass condition over the same failures the ranking sees;
 * the anon peaks, the cap rule and the cap line; the ranking and the verdict
 * line; the timing (the total taken now); the shard count; the modes; the
 * value. A throw in the ranking, the verdict line or the assembly is logged
 * and gives `fallbackVerdictLine` (the recorded stop's line, else the
 * internal error's); a throw in the cap pieces is logged
 * and gives the unknown cap form.
 */
function composeEndFiles(seq: RunSequence, integrity: IntegrityChecksResult, report: MemoryWatchdogReport | null): EndFiles {
  const { deps, run, validated, state } = seq
  const invocation = validated.invocation
  const expectedScripts = seq.runScripts.map((script) => script.fileName)
  const samples = report?.samples ?? seq.watchdog?.samples() ?? []
  const record: TimingRecord = {
    runnerStartAtMs: run.basis.startMs,
    packingStartAtMs: state.packingStartedAtMs,
    baseBuild: state.baseBuildRun,
    pinnedKnownAtMs: state.images.pinnedAtMs,
    shards: seq.shards.map((shard) => ({
      shard: shard.assignment.shard,
      startedAtMs: shard.start?.start.kind === 'started' ? shard.start.start.startedAtMs : null,
      finalReadingAtMs: shard.finalReading?.atMs ?? null,
      resultFile: shard.resultFileAtFinalReading ?? readResultFile(shardSubdirectoryPath(run.runDir, shard.assignment.shard)),
    })),
    verdictAtMs: deps.clock.now(),
  }
  const timing = timingReport(record, seq.schedule)
  const ends = seq.shards.map((shard) => shardEndOf(seq, shard, samples, report, timing.values))
  const outcomes = ends.map((end) => end.outcome)
  const firstStop = state.firstStop
  const sources: FailureSources = {
    runLevelLine: firstStop !== null ? runLevelStopLine(firstStop) : seq.internalErrorLine,
    imageBuildLine: seq.imageBuildFailure?.line ?? null,
    integrityFailures: integrity.failures,
    outcomes,
  }
  const passed = runPasses({
    expectedScripts,
    shardsUsed: seq.shards.map((shard) => shard.assignment.shard),
    outcomes,
    otherFailures: otherFailuresOf(sources),
  })
  const cap = capReportOf(
    seq,
    passed,
    ends.map((end) => ({ shard: end.evidence.shard, anonPeak: end.evidence.anonPeak, killed: end.oom.kind === 'killed' })),
  )

  let ranked: readonly Failure[]
  let verdict: string
  let scriptFailureOnly = false
  try {
    ranked = rankFailures(sources)
    verdict = buildVerdictLine({
      invocation, scripts: expectedScripts, passed, ranked,
      gateEvidence: {
        codexNative: seq.codexNative,
        codexModel: seq.codexLogin?.model ?? null,
        images: { pinned: state.images.pinnedId },
        scripts: outcomes.flatMap(outcome => outcome.scripts),
        shards: ends.map(end => end.evidence),
      },
    })
    // The public results omit failure classes. Never infer safety from a FAIL line.
    scriptFailureOnly = ranked.length > 0 && ranked.every(f => f.failureClass.kind === 'script') &&
      outcomes.every(outcome => outcome.endedNormally)
  } catch (err) {
    sayError(seq, err, 'the verdict line')
    ranked = [...otherFailuresOf(sources), ...outcomes.flatMap((outcome) => outcome.failures)]
    verdict = fallbackVerdictLine(seq, err)
  }

  const admission = seq.admission
  const shardCountLine = admission !== null ? formatShardCountLine(admission.line) : endedBeforeAdmissionShardCountLine(validated.requestedShards)
  const finalFailedReadings = seq.shards.reduce((sum, shard) => sum + (shard.finalReading?.failedReadings.length ?? 0), 0)
  const assemble = (line: string): Results =>
    assembleResults({
      runId: run.runId,
      pid: deps.pid,
      invocation,
      packageSha256: state.packageSha256,
      codexNative: seq.codexNative,
      codexModel: seq.codexLogin?.model ?? null,
      images: state.images,
      verdict: line,
      shards: ends.map((end) => ({ evidence: end.evidence, outcome: end.outcome })),
      shardCount: {
        requested: validated.requestedShards,
        effective: validated.effectiveShards,
        admitted: admission?.shards ?? 0,
        started: seq.shards.filter((shard) => shard.start?.start.kind === 'started').length,
        reasons: admission !== null ? shardCountReasonTexts(admission.line) : [ENDED_BEFORE_ADMISSION_REASON],
      },
      cap: cap?.record ?? { usedBytes: SHARD_MEMORY_CAP_BYTES, peakBytes: null, peakShard: null, peakPageCacheBytes: null, peakFromKill: null, derivedBytes: null, suffix: null },
      workingSet: report?.workingSet ?? { before: seq.figures?.readings.beforeWorkingSet ?? null, peak: null, after: null },
      failedReadings: (report?.failedReadings ?? 0) + finalFailedReadings,
      modes: readRunModes(run.runDir, state.tarballPath),
      failures: ranked,
      skippedChecks: integrity.skippedChecks,
      cleanupFailures: state.cleanupFailures,
      timing: timing.values.timing,
      timingGroups: {
        shardCountLine,
        runTimes: timing.timingLines,
        scriptTimes: timing.scriptLines,
        durationTableBlock: timing.blockLines,
        slowLines: timing.slowLines,
        tableNotes: timing.notes,
        capLine: cap?.line ?? null,
      },
    })
  try {
    return { verdict, results: assemble(verdict), scriptFailureOnly }
  } catch (err) {
    sayError(seq, err, `assembling ${RESULTS_FILE_NAME}`)
    const fallback = fallbackVerdictLine(seq, err)
    try {
      return { verdict: fallback, results: assemble(fallback) }
    } catch {
      return { verdict: fallback, results: null }
    }
  }
}

/** Writes `results.json` and `summary.txt` through result rendering's one writer with integrity checks's redactor (step 5), each outcome's failure logged. */
function writeEndFiles(seq: RunSequence, files: EndFiles, values: readonly string[]): void {
  if (files.results === null) {
    seq.say(`ci-run: ${RESULTS_FILE_NAME} and ${SUMMARY_FILE_NAME} were not written: their value could not be assembled`)
    return
  }
  const redactor = createEndFileRedactor(values)
  const written = writeResultsFiles(seq.run.runDir, files.results, { results: (results) => redactor.results(results), text: (text) => redactor.summary(text) })
  if (!written.results.ok) seq.say(`ci-run: writing ${RESULTS_FILE_NAME} failed: ${written.results.error}`)
  if (!written.summary.ok) seq.say(`ci-run: writing ${SUMMARY_FILE_NAME} failed: ${written.summary.error}`)
  seq.resultsWritten = true
}

/** `composeEndFiles`, whose throw is logged and gives `fallbackVerdictLine` (the recorded stop's line, else the internal error's) with no results value, so the verdict is still written. */
function composeEndFilesGuarded(seq: RunSequence, integrity: IntegrityChecksResult, report: MemoryWatchdogReport | null): EndFiles {
  try {
    return composeEndFiles(seq, integrity, report)
  } catch (err) {
    sayError(seq, err, `composing ${RESULTS_FILE_NAME}, ${SUMMARY_FILE_NAME} and ${VERDICT_FILE_NAME}`)
    return { verdict: fallbackVerdictLine(seq, err), results: null }
  }
}

/** `writeEndFiles`, synchronously, whose throw is logged, so the verdict still follows. */
function writeEndFilesGuarded(seq: RunSequence, files: EndFiles, values: readonly string[]): void {
  try {
    writeEndFiles(seq, files, values)
  } catch (err) {
    sayError(seq, err, `writing ${RESULTS_FILE_NAME} and ${SUMMARY_FILE_NAME}`)
  }
}

/**
 * The end-of-run sequence, its six steps in order:
 * 1. the phase turns `merge`, the run's last status write; every shard still
 * present is retired through (final reading if not yet taken, SIGKILL
 *    while running, `docker.log`, removal); the read container is removed
 * ; the fault controller is finalized ;
 * 2. integrity entry, checks 1–11 then `secret-scan`, which switches the
 *    runner log's masking on;
 * 3. the reservation released , then the run's images removed ;
 * 4. the watchdog stopped, W read after cleanup ;
 * 5. `results.json` and `summary.txt`, through writer with
 *    redactor;
 * 6. `verdict.txt`, through verdict writer, last; when a run-level stop
 *    came after step 5's composition, both files are first written again,
 * whole.
 * After the rename the runner log is sealed and the exit status is
 * `VERDICT_WRITTEN_EXIT_STATUS`, whatever the verdict. The run directory is
 * never removed. A throw in the read container's removal, the controller's
 * finalize, the reservation's removal, the image cleanup, the watchdog's stop
 * or the end files' composition or write is logged and the sequence carries
 * on, so the verdict is still written.
 */
async function endOfRun(seq: RunSequence): Promise<number> {
  const { deps, run, state } = seq
  seq.endOfRunStarted = true
  seq.step = 'end-of-run'
  cancelFollowTimers(seq)

  // Step 1: the phase, the remaining shards, the read container, the faults' records.
  enterEndOfRunStep(seq, 'final-readings')
  writeRunPhase(seq, 'merge')
  const stop = state.firstStop
  const remainingReason: RetirementReason = stop !== null ? { kind: 'run-level-stop', by: stop.kind } : { kind: 'exited' }
  for (const shard of seq.shards) if (shard.start !== null && shard.ending === null) void endShard(seq, shard, remainingReason, null)
  await Promise.all(seq.shards.flatMap((shard) => (shard.ending === null ? [] : [shard.ending])))
  if (seq.readBackStarted) {
    await guardedStep(seq, 'removing the read container', async () => {
      const removal = await removeReadContainerIfPresent(seq.docker, seq.owner, seq.say)
      if (removal.kind === 'failed') state.cleanupFailures.push(removal.line)
    })
  }
  let firingRecords: readonly FiringRecord[] = []
  try {
    firingRecords = seq.controller?.finalize() ?? []
  } catch (err) {
    sayError(seq, err, 'finalizing the fault controller')
  }

  // Step 2: the integrity checks, `secret-scan` last.
  enterEndOfRunStep(seq, 'integrity')
  await verifyCodexRetirement(seq)
  postcheckCodex(seq)
  if (seq.codexFailed) seq.internalErrorLine = internalErrorFailureLine(CODEX_LOGIN_RECOVERY)
  const values = [...scannedSecretValues(deps.env, { baseBuildToken: state.baseBuildToken, latestCheckCredential: state.latestCheckCredential }), ...seq.codexSecrets, ...(seq.codexLoginReleased ? [] : seq.codexLogin?.secretValues() ?? [])]
  // Late ordinary output can outlive Track B. Remove any raw login value
  // before reading failure lines or composing the public report.
  // No failure line, cached result or path from a rejected batch may be
  // promoted by the ordinary integrity or results readers.
  let protectedFailures: Failure[] | null = []
  if (seq.codexSecrets.size) {
    try { protectedFailures = scanBatch(run.runDir, seq.codexSecrets, state.tarballPath, run.log, true) }
    catch { protectedFailures = null }
    if (!protectedFailures || protectedFailures.length) failCodex(seq, 'final-evidence')
  }
  const withheld = protectedFailures === null
  const checked = withheld ? { failures: [], skippedChecks: [] } : runEndOfRunIntegrity(seq, firingRecords, values)
  const integrity = protectedFailures?.length
    ? { ...checked, failures: [...checked.failures, integrityFailure('secret-scan', CODEX_LOGIN_RECOVERY, null)] } : checked

  // Step 3: the reservation, then the run's images.
  enterEndOfRunStep(seq, 'cleanup')
  await guardedStep(seq, "removing the run's reservation", () => removeRunReservation(seq))
  await guardedStep(seq, "cleaning up the run's images", async () => {
    await cleanupRunImages({ docker: seq.docker, owner: seq.owner, clock: deps.clock, log: seq.say }, state)
  })

  // Step 4: the watchdog, and W after cleanup.
  enterEndOfRunStep(seq, 'watchdog-stop')
  let report: MemoryWatchdogReport | null = null
  try {
    report = seq.watchdog === null ? null : await seq.watchdog.stop()
  } catch (err) {
    sayError(seq, err, 'stopping the memory watchdog')
  }

  // Step 5: results.json and summary.txt. No wait from here to the verdict's
  // rename, so a stop can arrive only before step 5 or through a hook.
  enterEndOfRunStep(seq, 'results')
  const refusal = () => internalErrorVerdictLine(seq.validated.invocation, seq.runScripts.map(s => s.fileName), CODEX_LOGIN_RECOVERY)
  let files = withheld ? { verdict: refusal(), results: null } : composeEndFilesGuarded(seq, integrity, report)
  if (!withheld) writeEndFilesGuarded(seq, files, values)
  const stopWritten = state.firstStop

  // Step 6: verdict.txt, last; the two files again first when a stop came since step 5.
  enterEndOfRunStep(seq, 'verdict')
  if (!withheld && state.firstStop !== stopWritten) {
    files = composeEndFilesGuarded(seq, integrity, report)
    writeEndFilesGuarded(seq, files, values)
  }
  const lateLeaks = scanBatch(run.runDir, values, state.tarballPath, run.log, seq.codexSecrets.size > 0)
  if (withheld || (!lateLeaks && seq.codexSecrets.size)) {
    failCodex(seq, 'final-scan')
    files = { verdict: refusal(), results: null }
  } else if (!lateLeaks || lateLeaks.length) {
    const failures = lateLeaks ?? [integrityFailure('secret-scan', UNSAFE_ENTRY_REASON, null)]
    files = composeEndFilesGuarded(seq, { ...integrity, failures: [...integrity.failures, ...failures] }, report)
    writeEndFilesGuarded(seq, files, values)
  }
  const written = writeRedactedVerdictFile(run.runDir, files.verdict, values)
  if (!written.ok) {
    sayError(seq, written.error, `writing ${VERDICT_FILE_NAME}`)
    return FAILURE_EXIT_STATUS
  }
  seq.verdictRenamed = true
  sealRunnerLog(run.log)
  if (files.scriptFailureOnly && seq.codexLoginReleased && !seq.codexFailed &&
      !state.cleanupFailures.length && !integrity.skippedChecks.length && lateLeaks?.length === 0) {
    deps.onCodexTestFailure?.()
  }
  return VERDICT_WRITTEN_EXIT_STATUS
}

/**
 * End-of-run step 2: one entry, with the shards'
 * evidence (`endedNormally` from reading of each shard's subdirectory,
 * final after step 1), firing records and the run state its skip rules
 * read. A throw is logged, the log's masking still switched on, and the run
 * fails with one `secret-scan` failure saying the checks could not run.
 */
function runEndOfRunIntegrity(seq: RunSequence, firingRecords: readonly FiringRecord[], values: readonly string[]): IntegrityChecksResult {
  const { run, state } = seq
  const shards: IntegrityShard[] = seq.shards.map((shard) => {
    const k = shard.assignment.shard
    return {
      shard: k,
      endedNormally: shardEndedNormally(readShardScripts(shardSubdirectoryPath(run.runDir, k), shard.assignment.assigned)),
      start: shard.start?.start ?? null,
      canary: shard.start?.start.canary ?? '',
      inspection: shard.start?.inspection ?? null,
    }
  })
  const stopTime: IntegrityStopTime | null =
    seq.firstStopTiming === null ? null : seq.firstStopTiming === 'during-end-of-run' ? 'during-end-of-run' : 'before-end-of-run'
  try {
    return runIntegrity({
      runDir: run.runDir,
      expectedScripts: seq.runScripts.map((script) => script.fileName),
      assignment: seq.schedule?.assignment ?? null,
      codexLoginSource: seq.codexLogin?.source,
      codexNative: seq.codexNative,
      codexModel: seq.codexLogin?.model,
      performanceLockSource: seq.performanceLock?.path,
      shards,
      pinnedImageId: state.images.pinnedId,
      packageSha256: state.packageSha256,
      tarballPath: state.tarballPath,
      faults: seq.validated.invocation.faults,
      firingRecords,
      runState: { shardsScheduled: seq.schedule !== null, imageBuildFailed: seq.imageBuildFailure !== null, stopTime },
      values,
      log: run.log,
    })
  } catch (err) {
    try {
      switchOnRunnerLogRedaction(run.log, values)
    } catch {
      // Masking is the log's own; nothing more to do.
    }
    sayError(seq, err, 'the integrity checks')
    return {
      failures: [integrityFailure('secret-scan', maskScannedValues(`the integrity checks could not run: ${dependencyErrorText(err)}`, values), null)],
      skippedChecks: [],
    }
  }
}

// --- 17/. : the run deadline and its timer, the signal traps, the hooks main passes ---
//
// The stops themselves are .: `recordRunLevelStop` is the one entry
// (the first stop wins; before the end-of-run sequence it ends any build after
// recording the stop, tells the fault controller, cancels the limit timers and
// wakes the follow loop; during it, it changes only the run-level line; after
// the verdict's rename or while a refusal is being recorded, nothing), and
// `finishRun`, `stopShards` and `endOfRun` carry a stop to its verdict. This
// sub-banner adds the two run-level stops that are not :
// - the run deadline: B = 30 min, plus 60 min once step 4
//   found the base image missing; start + B until the shards are scheduled,
//   then start + B + T + 15 min. The status file holds the current deadline at
// every write before the switch to `merge` ( wait verb reads it); the
//   deadline then stops changing. It fires on its own timer, armed through the
// injected clock in waits of at most 2^31 − 1 ms ( `MAX_TIMER_DELAY_MS`);
// - the traps: SIGINT, SIGTERM and SIGHUP, each an interrupt
//   with `FAIL: interrupted: <signal>`, registered through `deps.onSignal` only
//   by the hooks main builds, once the run directory exists (right after step
//   1), and removed after the run's last act. A signal during validation is
//   held and recorded once the sequence starts; a validation refusal drops it.
//   A fresh import registers nothing.
// Nothing here writes after the verdict or the refusal: a stop then changes
// nothing, and the end hook only cancels and removes.

/** The signals the runner traps, in the order it registers them. */
export const TRAPPED_SIGNALS: readonly TrappedSignal[] = ['SIGINT', 'SIGTERM', 'SIGHUP']

/** The run deadline's run-level line: `FAIL: run deadline: <phase> still running at the <m> min deadline`, m the deadline's minutes from the start rounded halves up by shared runner helpers's one rounding. */
export function runDeadlineLine(phase: ActiveStatus['phase'], minutes: number): string {
  return `${FAIL_PREFIX}run deadline: ${phase} still running at the ${roundMinutesHalfUp(minutes)} min deadline`
}

/** The run deadline's run-level stop, for `recordRunLevelStop`. */
export function runDeadlineStop(phase: ActiveStatus['phase'], minutes: number): RunLevelStop {
  return { kind: 'run-deadline', line: runDeadlineLine(phase, minutes) }
}

/** What the run deadline is computed from. */
export interface RunDeadlineInput {
  /** Login contention has its own bounded allowance, separate from builds. */
  readonly codexLoginWaitMs?: number
  /** Whether step 4 found the base image missing (image preparation's `missing` form, `missingAtMs` its moment). */
  readonly baseMissing: boolean
  /** T, the run's largest shard limit in whole milliseconds (scheduling's `Schedule.largestLimitMs`); null before the shards are scheduled. */
  readonly largestLimitMs: number | null
}

/** The run deadline as an offset from the runner's start: its exact minutes (the status file's and the line's, before rounding) and its whole milliseconds (the timer's). */
export interface RunDeadlineOffset {
  readonly minutes: number
  readonly ms: number
}

/**
 * The run deadline's offset from the start: B is
 * `BUILD_ALLOWANCE_MINUTES`, plus `BASE_BUILD_ALLOWANCE_MINUTES` once the base
 * was found missing; until the shards are scheduled the deadline is start + B,
 * then start + B + T + `MERGE_ALLOWANCE_MINUTES`. The milliseconds are summed
 * from whole parts, so the timer's moment is exact.
 */
export function runDeadlineOffset(input: RunDeadlineInput): RunDeadlineOffset {
  const waitMs = input.codexLoginWaitMs ?? 0
  const allowanceMinutes = BUILD_ALLOWANCE_MINUTES + (input.baseMissing ? BASE_BUILD_ALLOWANCE_MINUTES : 0)
  if (input.largestLimitMs === null) return { minutes: allowanceMinutes + waitMs / MS_PER_MINUTE, ms: allowanceMinutes * MS_PER_MINUTE + waitMs }
  const fixedMinutes = allowanceMinutes + MERGE_ALLOWANCE_MINUTES
  return { minutes: fixedMinutes + (input.largestLimitMs + waitMs) / MS_PER_MINUTE, ms: fixedMinutes * MS_PER_MINUTE + input.largestLimitMs + waitMs }
}

/** The run deadline's input as the run stands. */
function runDeadlineInputOf(seq: Pick<RunSequence, 'state' | 'schedule' | 'codexLoginWaitMs'>): RunDeadlineInput {
  return { codexLoginWaitMs: seq.codexLoginWaitMs, baseMissing: seq.state.baseImage?.kind === 'missing', largestLimitMs: seq.schedule?.largestLimitMs ?? null }
}

/** The status phase as the run stands: `merge` from the start of the end-of-run sequence, else `shards` once scheduled, else `build`. */
function runStatusPhaseOf(seq: Pick<RunSequence, 'endOfRunStarted' | 'schedule'>): ActiveStatus['phase'] {
  if (seq.endOfRunStarted) return 'merge'
  return seq.schedule !== null ? 'shards' : 'build'
}

/** A one-shot timer armed through the injected clock. */
interface ClockTimer {
  /** It never fires after this; idempotent. */
  cancel(): void
}

/**
 * Arms a one-shot timer due at a clock moment: it fires at that moment, on
 * its own, in waits of at most `MAX_TIMER_DELAY_MS` ( limit-timer
 * technique), so a far moment never fires early; armed after the moment, it
 * fires on the next timer tick.
 */
function armClockTimerAt(clock: RunnerClock, dueAtMs: number, onDue: () => void): ClockTimer {
  let handle: unknown = null
  let done = false
  const arm = (): void => {
    handle = clock.setTimeout(fire, Math.min(Math.max(0, dueAtMs - clock.now()), MAX_TIMER_DELAY_MS))
  }
  function fire(): void {
    handle = null
    if (done) return
    if (clock.now() < dueAtMs) {
      arm()
      return
    }
    done = true
    onDue()
  }
  arm()
  return {
    cancel(): void {
      done = true
      if (handle !== null) clock.clearTimeout(handle)
      handle = null
    },
  }
}

/** The run-level stop hooks main passes to the run sequence, with their own start and end. */
export interface RunStopHooks extends RunSequenceHooks {
  /**
   * Registers SIGINT, SIGTERM and SIGHUP through `deps.onSignal`; main calls it once step 1 has made the run directory
   * (`beginRun` returned). Idempotent; registers nothing once disposed. A
   * registration that throws is written to `log` when given, and the other
   * signals are still registered.
   */
  trap(deps: RunnerDeps, log?: RunnerLogWriter): void
  /** Cancels the deadline timer and removes every trap; idempotent, writes nothing. Main calls it on every way out, so nothing keeps the process alive. */
  dispose(): void
}

/**
 * The hooks that add the run deadline and the signal traps to a run, built by main, one set per run:
 * - `trap`, once the run directory exists (main calls it right after
 *   `beginRun`): registers SIGINT, SIGTERM and SIGHUP through
 *   `deps.onSignal`. A signal once the sequence has started records
 *   `{kind: 'interrupt', signal}`; one before (during validation) is held
 *   as pending, the first only, and the sequence's start records it. A
 *   validation refusal never starts the sequence, so it drops a pending
 *   signal: the refusal is already being recorded, and a stop then changes
 * nothing;
 * - at the sequence's start (validation passed): arms the deadline timer at
 *   start + `BUILD_ALLOWANCE_MINUTES`, the deadline step 1 wrote, registers
 *   the traps if `trap` was not called, then records the pending signal;
 * - at the first step after step 4 found the base missing: moves the
 *   deadline to start + B with the base allowance, writes it in phase `build`
 *   and re-arms the timer;
 * - at the scheduling event: moves the deadline to start + B + T + 15 min
 * before `shards` write, which carries it, and re-arms the timer;
 * - at the sequence's end: `dispose`.
 * When the timer fires it records a run-deadline stop naming the status phase
 * at that moment; a stop then changes nothing once the verdict is renamed or a
 * refusal is being recorded (`recordRunLevelStop`). A handler or the timer
 * never throws: a throw is logged.
 */
export function createRunStopHooks(): RunStopHooks {
  let timer: ClockTimer | null = null
  const removers: (() => void)[] = []
  let baseAllowanceApplied = false
  let codexWaitApplied = 0
  let disposed = false
  let trapped = false
  /** The run sequence once it has started; null before (validation) and for a refused run. */
  let current: RunSequence | null = null
  /** The first signal received before the sequence started; recorded at its start. */
  let pending: TrappedSignal | null = null

  const onTrapped = (received: TrappedSignal): void => {
    const seq = current
    if (seq === null) {
      if (pending === null) pending = received
      return
    }
    try {
      recordRunLevelStop(seq, { kind: 'interrupt', signal: received })
    } catch (err) {
      sayError(seq, err, `the ${received} trap`)
    }
  }

  const trap = (deps: RunnerDeps, log?: RunnerLogWriter): void => {
    if (trapped || disposed) return
    trapped = true
    for (const signal of TRAPPED_SIGNALS) {
      try {
        removers.push(deps.onSignal(signal, onTrapped))
      } catch (err) {
        try {
          log?.error(err, `trapping ${signal}`)
        } catch {
          // The failed append already went to standard error.
        }
      }
    }
  }

  const armDeadline = (seq: RunSequence, offset: RunDeadlineOffset): void => {
    timer?.cancel()
    timer = null
    if (disposed) return
    timer = armClockTimerAt(seq.deps.clock, seq.run.basis.startMs + offset.ms, () => {
      timer = null
      try {
        recordRunLevelStop(seq, runDeadlineStop(runStatusPhaseOf(seq), offset.minutes))
      } catch (err) {
        sayError(seq, err, 'the run deadline')
      }
    })
  }

  /** Replaces the run's basis with the deadline the run now has, then re-arms the timer; `phase` given, writes it there too. */
  const moveDeadline = (seq: RunSequence, phase: ActiveStatus['phase'] | null): void => {
    const offset = runDeadlineOffset(runDeadlineInputOf(seq))
    seq.run.basis = { ...seq.run.basis, deadline: statusDeadline(seq.run.basis.startMs, offset.minutes) }
    if (phase !== null) {
      const written = writeStatusFile(seq.run.runDir, buildStatus(seq.run.basis, phase))
      if (!written.ok) seq.say(`ci-run: writing ${STATUS_FILE_NAME} in phase ${phase} failed: ${written.error}`)
    }
    armDeadline(seq, offset)
  }

  const dispose = (): void => {
    disposed = true
    pending = null
    timer?.cancel()
    timer = null
    for (const remove of removers.splice(0)) {
      try {
        remove()
      } catch {
        // A remover that throws leaves nothing more to do; the process exits next.
      }
    }
  }

  return {
    trap,
    onSequenceStart: (seq) => {
      current = seq
      codexWaitApplied = seq.codexLoginWaitMs
      if (seq.codexLoginWaitMs > 0) moveDeadline(seq, 'build')
      else armDeadline(seq, runDeadlineOffset(runDeadlineInputOf(seq)))
      trap(seq.deps, seq.run.log)
      const received = pending
      pending = null
      if (received !== null) onTrapped(received)
    },
    onStep: (seq) => {
      if (codexWaitApplied !== seq.codexLoginWaitMs) {
        codexWaitApplied = seq.codexLoginWaitMs
        moveDeadline(seq, runStatusPhaseOf(seq))
      }
      if (baseAllowanceApplied || seq.state.baseImage?.kind !== 'missing') return
      baseAllowanceApplied = true
      moveDeadline(seq, 'build')
    },
    onShardsScheduled: (seq) => {
      moveDeadline(seq, null)
    },
    onSequenceEnd: () => {
      dispose()
    },
    dispose,
  }
}

// ---------------------------------------------------------------------------
// 18. Main entry
// ---------------------------------------------------------------------------

// --- 18/ : main, the refusal recorder and error capture ---

/**
 * Records a refusal as the run's last act: writes its
 * `NOT RUN: <reason>` line and each detail line to the runner log, then
 * replaces the status file with phase `refused` and the refusal. Nothing is
 * written after it. Answers the exit status main returns: `REFUSAL_EXIT_STATUS`,
 * or `FAILURE_EXIT_STATUS` when the status write failed, its error then in the
 * log. A caller first releases the lock and its reservation and removes the
 * containers, tags and images the run made . Validation stage 1
 * calls it here, stages 2–8 and refusals likewise. A log line
 * that cannot be appended (the runner log's sink throws, ) never keeps the
 * refused status from being written, and once the status write is done the
 * log is sealed (`sealRunnerLog`), so nothing, an uncaught error included, is
 * written after it.
 */
export function recordRefusal(run: RunContext, refusal: Refusal): number {
  const logLine = (write: () => void): void => {
    try {
      write()
    } catch {
      // The failed append already went to standard error; the refusal is still recorded.
    }
  }
  logLine(() => run.log(refusalLine(refusal)))
  for (const detail of refusal.details) logLine(() => run.log(detail))
  const written = writeStatusFile(run.runDir, buildRefusedStatus(run.basis, refusal))
  if (written.ok) {
    sealRunnerLog(run.log)
    return REFUSAL_EXIT_STATUS
  }
  logLine(() => run.log.error(written.error, 'recording the refusal'))
  sealRunnerLog(run.log)
  return FAILURE_EXIT_STATUS
}

/** What main tells its caller as it runs. */
export interface MainOptions {
  /** Told the runner log once step 1 has written its first line, so the entry block writes an uncaught error there. */
  readonly onRunLog?: (log: RunnerLogWriter) => void
}

/** Internal fixed R116 entry. Keep RUN_ID immediately after ci-run.ts so the existing
 * liveness/reservation/verdict reader sees the ordinary runner identity. */
export function releasePairCiInput(argv: readonly string[], deps: RunnerDeps): { argv: readonly string[]; deps: RunnerDeps } {
  if (argv[1] !== '--release-pair-retained') return { argv, deps }
  const path = argv[2]
  requirePair(typeof path === 'string' && isAbsolute(path), 'PAIR_CI_BINDING')
  const b = JSON.parse(privateText(dirname(path), path)) as PairBinding
  admitPair(b, deps.clock.now())
  retainedPack(b.pack.path, b.pack.sha256).check()
  requirePair(argv.length === 4 && (argv[3] === 'full' || argv[3] === 'codex-bot'), 'PAIR_CI_PROFILE')
  const selected = argv[3] === 'full' ? [] : ['test-78-fmk-real-codex-bot.sh']
  const population = readdirSync(join(deps.worktreeRoot, 'tests/integration')).filter(isScriptFileName)
  requirePair(population.includes('test-78-fmk-real-codex-bot.sh') && isRunId(argv[0] ?? ''), 'PAIR_CI_COMPLETE_POPULATION')
  const evidence = dirname(b.suite.path), recorded = new Set<string>()
  function record(name: string, value: unknown) {
    const fd = openSync(join(evidence, name), 'wx', 0o600)
    try { writeFileSync(fd, JSON.stringify(value) + '\n'); syncReleaseRecord(fd) } finally { closeSync(fd) }
    const parent = openSync(evidence, 'r')
    try { syncReleaseRecord(parent) } finally { closeSync(parent) }
  }
  const spawn: SpawnFn = request => {
    const args = request.argv
    const nameAt = args.indexOf('--name'), labelAt = args.indexOf(ownerLabel({ runId: argv[0]!, pid: deps.pid }))
    if (args[0] === 'docker' && args.includes('run') && nameAt >= 0 && labelAt >= 0) {
      const name = args[nameAt + 1]!
      requirePair(/^cscb-ci-[a-z0-9-]+$/.test(name), 'PAIR_CI_CONTAINER_NAME')
      if (!recorded.has(name)) {
        record(`recovery-container-${name}.json`, { run: b.run, kind: 'ci', name, ownerPid: deps.pid,
          label: ownerLabel({ runId: argv[0]!, pid: deps.pid }), runId: argv[0], at: new Date().toISOString() })
        recorded.add(name)
      }
    }
    return deps.spawn(request)
  }
  record(`recovery-ci-${argv[3]}.json`, { run: b.run, runId: argv[0], pid: deps.pid, runDir: runDirPath(deps.env, argv[0]!),
    root: deps.worktreeRoot, at: new Date().toISOString(),
    wait: ['bun', join(deps.worktreeRoot, 'scripts/ci-verdict.ts'), 'wait', argv[0], String(deps.pid)],
    stop: ['bun', join(deps.worktreeRoot, 'scripts/ci-verdict.ts'), 'stop', argv[0], String(deps.pid)] })
  return { argv: [argv[0]!, ...selected], deps: { ...deps, spawn, retainedPackage: b.pack } }
}

/**
 * The runner, driven in process through its
 * dependencies. `argv` is the RUN_ID, then the `/ci` arguments as given.
 * Resolves with the exit status and never rejects; only the entry block
 * exits the process.
 *
 * - A first argument that is missing or not a RUN_ID: one `usage: ` line on
 *   standard error, nothing created, `USAGE_EXIT_STATUS` (64).
 * - Anything already at the run directory's path: one line on standard error
 *   naming the path, nothing written there, `FAILURE_EXIT_STATUS` (1); so too
 *   when the run directory cannot be created at all.
 * - Otherwise step 1, then `runSequence` with hooks
 *   (`createRunStopHooks`: the SIGINT, SIGTERM and SIGHUP traps, registered
 *   right after step 1, and the run deadline, armed once validation has
 *   passed; both removed on every way out, so nothing keeps the process
 *   alive): a refusal gives
 *   `REFUSAL_EXIT_STATUS` (2); a run whose `verdict.txt` was renamed into
 *   place gives `VERDICT_WRITTEN_EXIT_STATUS` (0), whatever the verdict.
 * Nothing reads either: the reader judges a run by its files.
 * - Any error met once the run directory exists is written to the runner log
 *   (after its first line) before main resolves with 1.
 *
 * The runner log is sealable (`createSealableRunnerLog`): the refusal
 * recorder and the verdict write seal it, so nothing is written after the
 * run's last act. A failed append is reported on standard error and then
 * thrown by the log's sink, so `runContainer` never spawns a `docker run` list
 * it could not log; the run's own lines go through guarded
 * writers that drop such a throw.
 */
export async function main(argv: readonly string[], deps: RunnerDeps, options: MainOptions = {}): Promise<number> {
  const stderrLine = (line: string): void => {
    try {
      deps.writeStderr(`${line}\n`)
    } catch {
      // Standard error is the last place left to report to.
    }
  }
  const [runId, ...args] = argv
  if (runId === undefined || !isRunId(runId)) {
    stderrLine(usageLine(runId))
    return USAGE_EXIT_STATUS
  }
  let runDir: string
  let created: RunDirectoryCreation
  try {
    runDir = runDirPath(deps.env, runId)
    created = createRunDirectory(runDir)
  } catch (err) {
    stderrLine(`ci-run: ${dependencyErrorText(err)}`)
    return FAILURE_EXIT_STATUS
  }
  if (created.kind === 'exists') {
    stderrLine(existingPathLine(runDir))
    return FAILURE_EXIT_STATUS
  }
  if (created.kind === 'failed') {
    stderrLine(runDirectoryFailedLine(runDir, created.error))
    return FAILURE_EXIT_STATUS
  }
  const logPath = join(runDir, RUNNER_LOG_FILE_NAME)
  const log = createSealableRunnerLog(
    createRunnerLog(logPath, {
      // Reported, then rethrown: a sink that cannot append throws.
      onAppendError: (error) => {
        const line = `ci-run: appending to ${shownArgument(logPath)} failed: ${error}`
        stderrLine(line)
        throw new Error(line)
      },
    }),
  )
  let run: RunContext | null = null
  // The signal traps : registered once the run directory exists; the run deadline once validation has passed; both removed on every way out.
  const stopHooks = createRunStopHooks()
  try {
    run = beginRun(deps, runId, runDir, args, log)
    stopHooks.trap(deps, log)
    options.onRunLog?.(log)
    return await runSequence(deps, run, stopHooks)
  } catch (err) {
    try {
      if (run === null) log(formatRunnerLogFirstLine(runId, deps.pid, args))
      log.error(err)
    } catch {
      // The failed append already went to standard error.
    }
    return FAILURE_EXIT_STATUS
  } finally {
    stopHooks.dispose()
  }
}

// The one main-module entry block: the only top-level statement that is not
// a declaration, import or export, and the last thing in the file, so every
// declaration it reaches is already initialised. It binds the real
// dependencies, writes an uncaught exception or rejection to the runner log
// once the run directory exists (to standard error before that), runs main
// with the process arguments and exits with its status. Nothing here runs on
// import; the signal traps are , registered by the hooks main builds,
// through the `onSignal` this block binds. Once the refused
// status or `verdict.txt` is written the runner log is sealed, so an uncaught
// error after it writes nothing.
if (import.meta.main) {
  let runLog: RunnerLogWriter | null = null
  const fail: (err: unknown, origin: string) => never = (err, origin) => {
    try {
      if (runLog !== null) runLog.error(err, origin)
      else writeSync(2, `ci-run: ${origin}: ${dependencyErrorText(err)}\n`)
    } catch {
      // Nowhere left to report to; the exit still follows.
    }
    process.exit(FAILURE_EXIT_STATUS)
  }
  process.on('uncaughtException', (err) => fail(err, 'uncaught exception'))
  process.on('unhandledRejection', (reason) => fail(reason, 'unhandled rejection'))
  let deps: RunnerDeps
  try {
    deps = createRealRunnerDeps()
  } catch (err) {
    fail(err, 'binding the dependencies')
  }
  let input: ReturnType<typeof releasePairCiInput>
  try { input = releasePairCiInput(process.argv.slice(2), deps) }
  catch (err) { fail(err, 'release pair admission') }
  main(input.argv, input.deps, {
    onRunLog: (log) => {
      runLog = log
    },
  }).then(
    (status) => process.exit(status),
    (err: unknown) => fail(err, 'main'),
  )
}
