/** Shared by both local runners and their contained scratch guards. No
 * credential, path discovery or native command at import time. */
import { constants, closeSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync,
  readFileSync, readSync, realpathSync, statfsSync, statSync, unlinkSync, writeSync, type Stats } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

export const CODEX_LOGIN_TARGET = '/run/codex-login/auth.json'
export const CODEX_LOGIN_RECOVERY = 'Codex login verification failed. A runner-owned regular file with mode 0600 is required. Withhold output and run codex login --device-auth on the host.'
const MAX_LOGIN_BYTES = 1024 * 1024
const MIN_CODEX_TOKEN_LENGTH = 16
const PRIVATE_OPEN = constants.O_NOFOLLOW | constants.O_NONBLOCK | 0o2000000 // Linux O_CLOEXEC
export const TMPFS_MAGIC = 0x01021994

// This helper also ships on its own in the integration runner. Keep its
// part of the diagnostic vocabulary here, with no new runtime dependencies.
export const CODEX_LOGIN_FAILURE_SITES = [
  'separation', 'config', 'lock', 'initial-read', 'host-identity-or-bytes',
  'link-count', 'mode', 'stamp', 'json-or-grant', 'history', 'mount',
  'write-back', 'scratch-home', 'container-verification',
] as const
type LoginSite = typeof CODEX_LOGIN_FAILURE_SITES[number]
type ReportLoginFailure = (site: LoginSite) => void

function firstLoginFailure(sink?: ReportLoginFailure): ReportLoginFailure {
  let reported = false
  return site => {
    if (reported) return
    reported = true
    try { sink?.(site) } catch { /* diagnostics must never replace the refusal */ }
  }
}

function atLoginSite<T>(report: ReportLoginFailure | undefined, site: LoginSite, use: () => T): T {
  try { return use() }
  catch (error) { report?.(site); throw error }
}

// The login and staging directories need not exist yet. Resolve through
// their deepest existing ancestor, refusing dangling links and I/O errors.
function physicalPath(path: string) {
  const tail: string[] = []
  // Preserve any link/.. segments while resolving the physical path.
  let parent = path
  while (!lstatSync(parent, { throwIfNoEntry: false })) {
    requireSafe(parent !== dirname(parent))
    tail.unshift(basename(parent))
    parent = dirname(parent)
  }
  return join(realpathSync.native(parent), ...tail)
}

function pathForms(path: string) {
  requireSafe(path)
  // Admission uses resolve(home, 'auth.json'). A link followed by ".."
  // can leave that normalized home pointing at a different physical tree.
  const lexical = resolve(path)
  return new Set([lexical, physicalPath(path), physicalPath(lexical)])
}

export function refuseLoginInBuildInputs(loginHome: string, inputRoots: readonly string[]):
    { ok: true } | { ok: false; reason: string; site: 'separation' | 'link-count' } {
  const refused = { ok: false, reason: 'Codex login home must be separate from all build inputs.', site: 'separation' } as const
  const contains = (root: string, path: string) => {
    const part = relative(root, path)
    return part !== '..' && !part.startsWith('..' + sep)
  }
  try {
    const homes = [...pathForms(loginHome)]
    // This preflight also runs without a lease. Never open a login here.
    for (const home of homes) {
      const leaf = lstatSync(join(home, 'auth.json'), { throwIfNoEntry: false })
      if (leaf && !leaf.isFile()) return refused
      if (leaf && leaf.nlink !== 1) return { ...refused, site: 'link-count' }
    }
    for (const root of inputRoots) {
      for (const input of pathForms(root)) {
        if (homes.some(home => contains(home, input) || contains(input, home))) return refused
      }
    }
    return { ok: true }
  } catch { return refused }
}

export interface LoginIdentity { readonly dev: number; readonly ino: number; readonly uid: number; readonly mode: number }
export interface LoginRead {
  readonly identity: LoginIdentity
  readonly json: unknown
  /** Private, unmodified input. A parsed object is never a byte baseline. */
  readonly bytes?: Buffer
  readonly stamp?: string
}

function requireSafe(ok: unknown, report?: ReportLoginFailure, site?: LoginSite): asserts ok {
  if (!ok) {
    if (site) report?.(site)
    throw new Error(CODEX_LOGIN_RECOVERY)
  }
}

function sameFile(a: { dev: number; ino: number }, b: { dev: number; ino: number }) {
  return a.dev === b.dev && a.ino === b.ino
}

function checkFile(st: Stats, uid: number, report?: ReportLoginFailure) {
  requireSafe(Number.isSafeInteger(st.dev) && Number.isSafeInteger(st.ino)
    && st.isFile() && !st.isSymbolicLink())
  requireSafe(st.nlink === 1, report, 'link-count')
  requireSafe(st.uid === uid)
  requireSafe((st.mode & 0o7777) === 0o600, report, 'mode')
  requireSafe(st.size <= MAX_LOGIN_BYTES)
}

function checkStable(before: Stats, after: Stats, report?: ReportLoginFailure) {
  checkFile(after, before.uid, report)
  requireSafe(sameFile(before, after))
  requireSafe(before.size === after.size
    && before.ctimeMs === after.ctimeMs && before.mtimeMs === after.mtimeMs, report, 'stamp')
}

// JSON.parse validates syntax but discards earlier members and can decode
// numbers as infinities. Check complete tokens, including unknown metadata.
export function parseCredentialObject(bytes: Buffer) {
  requireSafe(bytes.length > 0 && bytes.length <= MAX_LOGIN_BYTES)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const json = JSON.parse(text)
  requireSafe(record(json))
  const stack: Set<string>[] = []
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}\[\]]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    if (token[0] === '{' || token[0] === '[') {
      requireSafe(stack.length < 127)
      stack.push(new Set())
    } else if (token[0] === '}' || token[0] === ']') stack.pop()
    else {
      const value = JSON.parse(token[1] ? token[0].slice(0, -token[1].length) : token[0])
      if (typeof value === 'number') {
        requireSafe(Number.isFinite(value))
        continue
      }
      requireSafe(!/[\ud800-\udfff]/u.test(value)) // unpaired surrogate escape
      if (!token[1]) continue
      const names = stack.at(-1)!
      requireSafe(!names.has(value))
      names.add(value)
    }
  }
  return json
}

const nonempty = (s: unknown): s is string => typeof s === 'string' && !!s.trim()
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const optionalString = (v: unknown) => v == null || typeof v === 'string'
const defaultBoolean = (v: unknown) => v === undefined || typeof v === 'boolean'

function timestamp(v: unknown) {
  if (!nonempty(v) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v)
    || !Number.isFinite(Date.parse(v))) return false
  // Compare the wall time before offset conversion. Date.parse alone
  // normalizes e.g. February 31 and 24:00 to a different calendar day.
  const wall = v.slice(0, 19)
  return new Date(wall + 'Z').toISOString().slice(0, 19) === wall
}

// Codex deserializes the ID token's typed claims when loading the file.
// This checks structure only. No claim grants authority to use the login.
function checkIdToken(token: string) {
  const parts = token.split('.', 4)
  requireSafe(parts.length === 3 && parts.every(part => /^[A-Za-z0-9_-]+$/.test(part)))
  const payload = Buffer.from(parts[1], 'base64url')
  requireSafe(payload.toString('base64url') === parts[1])
  const claims = parseCredentialObject(payload)
  const profile = claims['https://api.openai.com/profile'], auth = claims['https://api.openai.com/auth']
  requireSafe(optionalString(claims.email) && (profile == null || record(profile) && optionalString(profile.email)))
  if (auth != null) requireSafe(record(auth) && optionalString(auth.chatgpt_plan_type)
    && optionalString(auth.chatgpt_user_id) && optionalString(auth.user_id)
    && optionalString(auth.chatgpt_account_id) && defaultBoolean(auth.chatgpt_account_is_fedramp))
}

function validWorkspace(w: unknown) {
  return record(w) && nonempty(w.account_id) && optionalString(w.name) && optionalString(w.image_url)
    && optionalString(w.kind) && defaultBoolean(w.is_deactivated) && defaultBoolean(w.is_fedramp_compliant_workspace)
    && (w.can_access_with_session == null || typeof w.can_access_with_session === 'boolean')
}

type Generation = { mode: 'chatgpt' | 'apikey'; access: string; refresh?: string; id?: string; account?: string; owner?: string }

/** The two file-backed login variants supported by the runners. Do not
 * interpret an external provider, a partial grant or a mix as a refresh. */
function generation(json: unknown): Generation {
  requireSafe(record(json))
  for (const key of ['access_token', 'refresh_token', 'id_token', 'agent_identity', 'personal_access_token',
    'bedrock_api_key', 'bedrock_access_keys']) requireSafe(!(key in json))
  if (json.last_refresh != null) requireSafe(timestamp(json.last_refresh))
  const { auth_mode: mode, tokens, OPENAI_API_KEY: key } = json
  if (key != null) {
    requireSafe((mode === undefined || mode === 'apikey') && nonempty(key) && tokens == null && json.session == null)
    return { mode: 'apikey', access: key }
  }
  requireSafe((mode === undefined || mode === 'chatgpt') && record(tokens)
    && nonempty(tokens.access_token) && nonempty(tokens.refresh_token) && nonempty(tokens.id_token))
  checkIdToken(tokens.id_token)
  const { account_id: account, login_owner_id: owner, oauth_provenance: provenance } = tokens
  requireSafe((account == null || nonempty(account)) && (owner == null || nonempty(owner)))
  if (provenance != null) requireSafe(record(provenance) && nonempty(provenance.issuer) && nonempty(provenance.client_id))
  if (json.session != null) {
    requireSafe(record(json.session) && timestamp(json.session.last_used_at))
    const workspaces = json.session.workspaces
    if (workspaces !== undefined) requireSafe(Array.isArray(workspaces) && workspaces.every(validWorkspace))
  }
  return { mode: 'chatgpt', access: tokens.access_token, refresh: tokens.refresh_token, id: tokens.id_token,
    account: account ?? undefined, owner: owner ?? undefined }
}

type RetainSecrets = (values: readonly string[]) => void

function loginJson(bytes: Buffer, retainRejected?: RetainSecrets) {
  const json = parseCredentialObject(bytes)
  const values = new Set<string>()
  try {
    requireSafe(collectTokens(json, values))
    const active = generation(json)
    if ('other_sessions' in json) {
      requireSafe(active.mode === 'chatgpt' && Array.isArray(json.other_sessions))
      for (const other of json.other_sessions) requireSafe(generation(other).mode === 'chatgpt' && !('other_sessions' in other))
    }
    return { json, values }
  } catch (error) {
    // Even a rejected active or saved grant can match buffered output.
    retainRejected?.([...values])
    throw error
  }
}

// Compare the actual grants, independently of whitespace, member order,
// timestamps and other metadata. A rotating access token may keep the same
// refresh or ID token. No superseded value may return.
function advance(history: Generation[], read: LoginRead) {
  const next = generation(read.json), current = history.at(-1)
  if (current) {
    requireSafe(current.mode === next.mode && (!current.account || current.account === next.account)
      && (!current.owner || current.owner === next.owner))
    if (current.access === next.access && current.refresh === next.refresh && current.id === next.id) {
      history[history.length - 1] = next
      return
    }
    requireSafe(!history.some(old => (next.access !== current.access && old.access === next.access)
      || (next.refresh !== current.refresh && old.refresh === next.refresh)
      || (next.id !== current.id && old.id === next.id)))
  }
  history.push(next)
}

// Nanosecond times avoid collapsing two same-size writes in one JS clock
// tick. Neither this comparison nor the observation protocol uses a digest.
function stampOf(stat: import('node:fs').BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
}
function stampAt(path: string, fd: number, report?: ReportLoginFailure) {
  const stamp = stampOf(fstatSync(fd, { bigint: true }))
  requireSafe(stamp === stampOf(lstatSync(path, { bigint: true })), report, 'stamp')
  return stamp
}

function readExactBytes(fd: number, expected: number) {
  const data = Buffer.alloc(expected + 1)
  let size = 0
  while (size < data.length) {
    const count = readSync(fd, data, size, data.length - size, size)
    if (!count) break
    size += count
  }
  requireSafe(size === expected)
  return data.subarray(0, size)
}

export const CODEX_CONFIG_UNAVAILABLE = 'Codex config key projection is unavailable'

/** Config precedes the lease. Allow a legacy directory alias, never a
 * linked leaf that could expose the login before the lock is taken. */
export function readCodexConfig(path: string, limit: number): string {
  try {
    const fd = openSync(path, PRIVATE_OPEN | constants.O_RDONLY)
    try {
      const st = fstatSync(fd)
      requireSafe(st.isFile() && st.uid === process.getuid?.() && st.nlink === 1 && st.size <= limit)
      const stamp = stampAt(path, fd)
      const bytes = readExactBytes(fd, st.size)
      requireSafe(stampAt(path, fd) === stamp)
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } finally { closeSync(fd) }
  } catch { throw new Error(CODEX_CONFIG_UNAVAILABLE) }
}

function readOpened(path: string, fd: number, uid: number, retainRejected?: RetainSecrets, report?: ReportLoginFailure) {
  const before = fstatSync(fd)
  checkFile(before, uid, report)
  checkStable(before, lstatSync(path), report)
  const stamp = stampAt(path, fd, report)
  const bytes = readExactBytes(fd, before.size)
  checkStable(before, fstatSync(fd), report)
  checkStable(before, lstatSync(path), report)
  const identity = { dev: before.dev, ino: before.ino, uid, mode: before.mode & 0o7777 }
  requireSafe(stampAt(path, fd, report) === stamp, report, 'stamp')
  const json = atLoginSite(report, 'json-or-grant', () => loginJson(bytes, retainRejected).json)
  return { identity, bytes, json, stamp }
}

function withLogin<T>(path: string, uid: number, access: number, use: (fd: number) => T, report?: ReportLoginFailure) {
  const entry = lstatSync(path)
  checkFile(entry, uid, report)
  const fd = openSync(path, PRIVATE_OPEN | access)
  try {
    checkStable(entry, fstatSync(fd), report)
    return use(fd)
  } finally { closeSync(fd) }
}

/** Only for private verification and scans. Enumerating the result must not
 * copy the credential into a report or the text of a failed assertion. */
export function readCodexLogin(path: string, uid = process.getuid!(), retainRejected?: RetainSecrets, report?: ReportLoginFailure): LoginRead {
  try {
    const read = withLogin(path, uid, constants.O_RDONLY, fd => readOpened(path, fd, uid, retainRejected, report), report)
    return privateRead(read)
  } catch { throw new Error(CODEX_LOGIN_RECOVERY) }
}

function privateRead(read: ReturnType<typeof readOpened>): LoginRead {
  return Object.defineProperties({ identity: read.identity }, {
    json: { value: read.json }, bytes: { value: read.bytes }, stamp: { value: read.stamp },
  }) as LoginRead
}

/** The contained reader pins an inode through the host's observation and
 * only consumes its grant if the descriptor and entry remain unchanged. */
export async function readObservedLogin(path: string, acknowledge: (stamp: string) => Promise<void>): Promise<LoginRead> {
  try {
    const uid = process.getuid!(), entry = lstatSync(path)
    checkFile(entry, uid)
    const fd = openSync(path, PRIVATE_OPEN | constants.O_RDONLY)
    try {
      checkStable(entry, fstatSync(fd))
      const stamp = stampAt(path, fd)
      await acknowledge(stamp)
      requireSafe(stampAt(path, fd) === stamp)
      const read = readOpened(path, fd, uid)
      requireSafe(read.stamp === stamp)
      return privateRead(read)
    } finally { closeSync(fd) }
  } catch { throw new Error(CODEX_LOGIN_RECOVERY) }
}

type TokenScope = 'outside' | 'tokens' | 'provenance' | 'credential'

// A token map can use arbitrary credential names. Mask even its metadata,
// exempting only the specified string fields directly on their owning object.
function collectTokens(value: unknown, into: Set<string>, scope: TokenScope = 'outside'): boolean {
  if (!value || typeof value !== 'object') return true
  let valid = true
  for (const [key, item] of Object.entries(value)) {
    const sensitive = scope !== 'outside' || /token|api.?key|secret/i.test(key)
    if (typeof item === 'string') {
      if (!sensitive) continue
      if (item) into.add(item)
      const metadata = scope === 'tokens' && ['account_id', 'login_owner_id', 'token_type'].includes(key)
        || scope === 'provenance' && (key === 'issuer' || key === 'client_id')
      if (!metadata && Array.from(item.trim()).length < MIN_CODEX_TOKEN_LENGTH) valid = false
      continue
    }
    let child: TokenScope = sensitive ? 'credential' : 'outside'
    if (key === 'tokens' && record(item)) child = 'tokens'
    if (scope === 'tokens' && key === 'oauth_provenance' && record(item)) child = 'provenance'
    // Keep collecting siblings even after an empty or short credential.
    if (!collectTokens(item, into, child)) valid = false
  }
  return valid
}

export interface LoginIO {
  write(fd: number, bytes: Buffer, offset: number, length: number, position: number): number
  truncate(fd: number, length: number): void
  sync(fd: number): void
  unlink(path: string): void
}
const realIO: LoginIO = { write: writeSync, truncate: ftruncateSync, sync: fsyncSync, unlink: unlinkSync }

function writeAll(io: LoginIO, fd: number, bytes: Buffer) {
  let offset = 0
  while (offset < bytes.length) {
    const count = io.write(fd, bytes, offset, bytes.length - offset, offset)
    requireSafe(Number.isSafeInteger(count) && count > 0 && count <= bytes.length - offset)
    offset += count
  }
}

function absent(path: string) {
  try { lstatSync(path) }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
  }
  throw new Error(CODEX_LOGIN_RECOVERY)
}

function privateHome(home: string, uid: number, fsType: (path: string) => number) {
  const dir = lstatSync(home)
  requireSafe(dir.isDirectory() && dir.uid === uid && (dir.mode & 0o7777) === 0o700
    && realpathSync(home) === home && fsType(home) === TMPFS_MAGIC)
  return dir
}

function mountId(path: string) {
  const fd = openSync(path, PRIVATE_OPEN | constants.O_RDONLY)
  try {
    const id = /^mnt_id:\s+(\d+)$/m.exec(readFileSync(`/proc/self/fdinfo/${fd}`, 'utf8'))?.[1]
    requireSafe(id)
    return id
  } finally { closeSync(fd) }
}

/** Compare mount IDs too: even a bind of a file from the same tmpfs is
 * forbidden. A test-directory path alone says nothing about storage. */
export function checkScratchLogin(home: string, phase: 'absent' | 'active',
    _fsType?: (path: string) => number, observed?: LoginRead): void {
  try {
    const fsType = _fsType ?? ((path: string) => statfsSync(path).type)
    const uid = process.getuid!(), before = privateHome(home, uid, fsType)
    const path = join(home, 'auth.json')
    if (phase === 'absent') absent(path)
    else {
      // With a contained observation, check its still-current entry without
      // consuming another, possibly different, generation of credentials.
      // Only standalone synthetic guards can substitute a storage probe.
      requireSafe(observed || _fsType)
      const read = observed ?? readCodexLogin(path, uid)
      withLogin(path, uid, constants.O_RDONLY, fd => {
        requireSafe(read.identity.dev === before.dev && read.stamp === stampAt(path, fd)
          && mountId(home) === mountId(path) && read.stamp === stampAt(path, fd))
      })
    }
    requireSafe(sameFile(before, privateHome(home, uid, fsType)))
  } catch { throw new Error(CODEX_LOGIN_RECOVERY) }
}

/** A directory pinned by the local runner is addressed by its proc fd. */
function checkPinnedHome(dir: string, authExists: boolean, fsType = (path: string) => statfsSync(path).type) {
  const pinned = /^\/proc\/self\/fd\/\d+$/.test(dir)
  const st = pinned ? statSync(dir) : privateHome(dir, process.getuid!(), fsType)
  requireSafe(st.isDirectory() && st.uid === process.getuid!() && (st.mode & 0o7777) === 0o700
    && fsType(dir) === TMPFS_MAGIC)
  if (authExists) requireSafe(mountId(dir + '/.') === mountId(join(dir, 'auth.json')))
  return st
}

/** The mount and home may be pinned with directory descriptors by the local
 * runner. The login itself is always reopened by name, never through a link. */
export interface LoginVolume {
  readonly mount: string
  home(home: string): { dir: string; close(): void }
  /** Synthetic filesystem only. File type, owner, mode, link count, mount
   * identity and contents still use the real checks. */
  _fsType?(path: string): number
}

export interface LoginSession {
  activate(home: string): void
  observe(home: string, stamp?: string): void
  collect(): void
  finish(home: string, stopped: () => boolean): void
  seal(): void
}

export interface LoginControl {
  secretValues(): string[]
  collect(): void
  postcheck(): void
  fail(): never
  start(volume: LoginVolume, io?: Partial<LoginIO>): LoginSession
  close(io: { retire(): Promise<boolean>; scan(): Promise<boolean> }): Promise<void>
  release(): void
}

/** Keep the comparison and the write on a single descriptor, opened without
 * truncation. On an interrupted write the file may need human recovery. */
function persist(mount: string, current: LoginIdentity, baseline: () => Buffer, replacement: Buffer,
    io: LoginIO, retain: RetainSecrets, report: ReportLoginFailure) {
  withLogin(mount, current.uid, constants.O_RDWR, fd => {
    const before = readOpened(mount, fd, current.uid, retain, report)
    const expected = baseline()
    requireSafe(sameFile(current, before.identity) && expected.equals(before.bytes), report, 'mount')
    if (expected.equals(replacement)) return
    writeAll(io, fd, replacement)
    io.truncate(fd, replacement.length)
    io.sync(fd)
    const saved = readOpened(mount, fd, current.uid, retain, report)
    requireSafe(sameFile(current, saved.identity) && replacement.equals(saved.bytes))
  }, report)
}

function restore(path: string, uid: number, expected: Buffer, io: LoginIO, report: ReportLoginFailure) {
  absent(path)
  const fd = openSync(path, PRIVATE_OPEN | constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600)
  try {
    checkFile(fstatSync(fd), uid, report)
    writeAll(io, fd, expected)
    requireSafe(readOpened(path, fd, uid, undefined, report).bytes.equals(expected))
  } finally { closeSync(fd) }
}

type ActiveHome = { name: string; identity: Stats }
function createSession(volume: LoginVolume, io: LoginIO, lease: {
  identity: LoginIdentity
  history: Generation[]
  retain: RetainSecrets
  report: ReportLoginFailure
  baseline(): Buffer
  observe(read: LoginRead): Buffer
  commit(bytes: Buffer): void
  run(session: LoginSession, action: () => void): void
  seal(): void
}): LoginSession {
  let active: ActiveHome | undefined
  const uid = lease.identity.uid
  const { report } = lease
  const checkedHome = (dir: string, present: boolean) => checkPinnedHome(dir, present, volume._fsType)
  function verifyMount(stamp?: string) {
    const read = atLoginSite(report, 'mount', () => readCodexLogin(volume.mount, uid, lease.retain, report))
    requireSafe(stamp === undefined || stamp === read.stamp, report, 'stamp')
    const expected = lease.baseline()
    requireSafe(sameFile(lease.identity, read.identity) && lease.observe(read).equals(expected), report, 'mount')
    return expected
  }
  function inHome(name: string, use: (dir: string, path: string) => void) {
    atLoginSite(report, 'scratch-home', () => {
      const { dir, close } = volume.home(name)
      try { use(dir, join(dir, 'auth.json')) } finally { close() }
    })
  }
  function check(name: string, dir: string, path: string, stamp?: string) {
    requireSafe(active && active.name === name && sameFile(active.identity, checkedHome(dir, true)))
    const read = readCodexLogin(path, uid, lease.retain, report)
    requireSafe(read.identity.dev === active.identity.dev && sameFile(active.identity, checkedHome(dir, true)))
    requireSafe(stamp === undefined || stamp === read.stamp, report, 'stamp')
    const bytes = lease.observe(read)
    atLoginSite(report, 'history', () => advance(lease.history, read))
    return bytes
  }
  const session: LoginSession = {
    activate(name) {
      lease.run(session, () => inHome(name, (dir, path) => {
        requireSafe(!active)
        const identity = checkedHome(dir, false)
        absent(path)
        const expected = verifyMount()
        active = { name, identity }
        restore(path, uid, expected, io, report)
        requireSafe(check(name, dir, path).equals(expected))
      }))
    },
    observe(name, stamp) {
      if (name === CODEX_LOGIN_TARGET) return lease.run(session, () => verifyMount(stamp))
      lease.run(session, () => inHome(name, (dir, path) => {
        check(name, dir, path, stamp)
        verifyMount()
      }))
    },
    collect() {
      if (active) session.observe(active.name)
      else lease.run(session, verifyMount)
    },
    finish(name, stopped) {
      lease.run(session, () => {
        requireSafe(stopped() === true)
        inHome(name, (dir, path) => {
          const replacement = check(name, dir, path)
          atLoginSite(report, 'write-back', () =>
            persist(volume.mount, lease.identity, lease.baseline, replacement, io, lease.retain, report))
          lease.commit(replacement)
          verifyMount()
          requireSafe(check(name, dir, path).equals(replacement))
          io.unlink(path)
          absent(path)
          requireSafe(active && sameFile(active.identity, checkedHome(dir, false)))
          active = undefined
        })
      })
    },
    seal() {
      lease.run(session, () => {
        requireSafe(!active)
        verifyMount()
        lease.seal()
      })
    },
  }
  return session
}

/** One owner in the local runner across every container and driver process.
 * The same check protects a still-mounted inode and its original host path.
 * A failed check permanently denies further use, including from late cleanup. */
export function createLoginControl(options: {
  uid: number; initial: LoginRead; host(retainRejected: RetainSecrets): LoginRead; unlock(): void
  retain?: RetainSecrets
  onFailure?: ReportLoginFailure
}): LoginControl {
  const report = firstLoginFailure(options.onFailure)
  const values = new Set<string>()
  const identity = { ...options.initial.identity }
  const history: Generation[] = []
  let failed = false, released = false, closing = false
  let current: LoginSession | undefined, finishing: Promise<void> | undefined
  function fail(): never {
    failed = true
    throw new Error(CODEX_LOGIN_RECOVERY)
  }
  function retain(tokens: Iterable<string>) {
    const before = values.size
    for (const token of tokens) values.add(token)
    if (before !== values.size) options.retain?.([...values])
  }
  function observe(read: LoginRead) {
    const { bytes } = read
    requireSafe(read.identity.uid === options.uid)
    requireSafe(read.identity.mode === 0o600, report, 'mode')
    requireSafe(Number.isSafeInteger(read.identity.dev) && Number.isSafeInteger(read.identity.ino) && Buffer.isBuffer(bytes))
    retain(atLoginSite(report, 'json-or-grant', () => loginJson(bytes, retain).values))
    return bytes
  }
  let expected: Buffer
  try { expected = Buffer.from(observe(options.initial)) } catch { report('initial-read'); return fail() }
  function checkHost(bytes: Buffer) {
    atLoginSite(report, 'host-identity-or-bytes', () => {
      const read = options.host(retain)
      requireSafe(observe(read).equals(bytes) && sameFile(identity, read.identity))
    })
  }
  function guard<T>(use: () => T): T {
    if (released) throw new Error('Codex login lease has been released')
    if (failed || closing) return fail()
    try { return use() } catch { return fail() }
  }
  async function close(io: Parameters<LoginControl['close']>[0]) {
    // Retirement must still be attempted after a failed or incomplete handoff.
    try {
      requireSafe(await io.retire() === true && !failed && !current)
      checkHost(expected)
      requireSafe(await io.scan() === true && !failed)
      released = true
      atLoginSite(report, 'lock', () => options.unlock())
    } catch { fail() }
  }
  return {
    secretValues: () => [...values],
    collect: () => guard(() => {
      if (current) current.collect()
      else checkHost(expected)
    }),
    postcheck: () => guard(() => {
      requireSafe(!current)
      checkHost(expected)
    }),
    fail,
    start: (volume, io) => guard(() => {
      requireSafe(!current)
      checkHost(expected)
      current = createSession(volume, { ...realIO, ...io }, {
        identity, history, observe, retain, report,
        baseline() { checkHost(expected); return expected },
        commit(bytes) { checkHost(bytes); expected = bytes },
        run: (session, action) => guard(() => { requireSafe(current === session); action() }),
        seal() { current = undefined },
      })
      return current
    }),
    close(io) {
      if (!finishing) {
        closing = true
        finishing = Promise.resolve().then(() => close(io))
      }
      return finishing
    },
    // No direct unlock. Legacy callers must supply the retirement and scan
    // callbacks to close() before this idempotent operation can succeed.
    release() { if (!released) fail() },
  }
}

// --- Host admission shared by the live and integration runners.
export const CODEX_LOGIN_LOCK_WAIT_MS = 30 * 60 * 1000
export const CODEX_EXTRA_MEMORY_BYTES = 2_147_483_648 // 2 GiB
// Survives a runner's death, unlike its process-owned flock. Both runners
// refuse admission while any earlier login-mounted container still exists.
export const CODEX_LOGIN_CONTAINER_LABEL = 'cscb.codex-login=true'
export function codexLoginContainerListArgs(): string[] {
  return ['docker', 'container', 'ls', '--all', '--filter', `label=${CODEX_LOGIN_CONTAINER_LABEL}`, '--quiet']
}
export function assertNoCodexLoginContainers(code: number, output: string): void {
  if (code !== 0) throw new Error('Could not verify retirement of Codex login containers; admission refused')
  if (output.trim()) throw new Error('An earlier Codex login container remains; retire it before starting another run')
}
export const CODEX_LOGIN_SCRIPTS = /-fmk-real-codex(?:-[a-z0-9-]+)?\.sh$/
export function isCodexScript(name: string): boolean { return CODEX_LOGIN_SCRIPTS.test(name) }

export interface CodexLock {
  tryLock(): { kind: 'taken' | 'held' } | { kind: 'error'; error: string }
  release(): void
}
export interface CodexLoginDeps {
  readConfig(path: string): string
  readLogin(path: string, retainRejected?: RetainSecrets, report?: ReportLoginFailure): LoginRead
  resolveLogin(path: string): string
  openLock(path: string): CodexLock
  now(): number
  sleep(ms: number): Promise<void>
}
export interface CodexLoginLease extends LoginControl {
  readonly model: string
  readonly source: string
  /** Names only. No host config setting values are retained or transported. */
  readonly hostConfigKeys: string
}

interface ConfigParser {
  CODEX_CONFIG_MAX_BYTES: number
  readCodexConfigModel(text: string): unknown
  encodeCodexHostConfigKeys(paths: readonly (readonly string[])[]): string
  scanCodexConfigKeyPaths(text: string): (readonly string[])[]
}

async function waitForLoginLock(lock: CodexLock, deps: CodexLoginDeps, cancelled?: () => boolean): Promise<void> {
  const deadline = deps.now() + CODEX_LOGIN_LOCK_WAIT_MS
  while (true) {
    if (cancelled?.()) throw new Error('Codex login admission interrupted')
    let result: ReturnType<CodexLock['tryLock']>
    try { result = lock.tryLock() } catch { throw new Error('Could not take the Codex login lock') }
    if (result.kind === 'taken') return
    if (result.kind === 'error') throw new Error('Could not take the Codex login lock')
    if (deps.now() >= deadline) throw new Error('Another run holds the Codex login; lock stayed busy for 30 minutes')
    await deps.sleep(Math.min(250, deadline - deps.now()))
  }
}

/** Each runner supplies its checkout root and parser so live imports stay isolated.
 * Only the injected lock backend determines how the lease is held. */
export function createCodexAdmission(root: string, parser: ConfigParser, unsafe: (text: string, values: readonly string[]) => boolean) {
  function codexModelFromConfig(text: string, path: string): string {
    let model: unknown
    try { model = parser.readCodexConfigModel(text) } catch { /* Never echo config contents. */ }
    if (typeof model !== 'string' || !/^[A-Za-z0-9._:/-]+$/.test(model)) {
      throw new Error(`Codex model missing or invalid in ${path}; set a top-level model there`)
    }
    return model
  }

  function realCodexLoginDeps(openLock: CodexLoginDeps['openLock']): CodexLoginDeps {
    return { readConfig: path => readCodexConfig(path, parser.CODEX_CONFIG_MAX_BYTES),
      readLogin: (path, retainRejected, report) => readCodexLogin(path, undefined, retainRejected, report),
      resolveLogin: realpathSync, openLock, now: Date.now, sleep: ms => Bun.sleep(ms) }
  }

  function configProjection(home: string, deps: CodexLoginDeps) {
    const config = resolve(home, 'config.toml')
    let text: string
    try { text = deps.readConfig(config) } catch { throw new Error(CODEX_CONFIG_UNAVAILABLE) }
    let hostConfigKeys: string
    try { hostConfigKeys = parser.encodeCodexHostConfigKeys(parser.scanCodexConfigKeyPaths(text)) }
    catch { throw new Error(`Codex config key projection missing or invalid in ${config}`) }
    const model = codexModelFromConfig(text, config)
    return { model, hostConfigKeys }
  }

  async function acquireCodexLogin(options: {
    env: Readonly<Record<string, string | undefined>>; uid: number; deps: CodexLoginDeps; cancelled?: () => boolean
    retainSecrets?: RetainSecrets
    onFailure?: ReportLoginFailure
  }): Promise<CodexLoginLease> {
    const { env, uid, deps } = options
    const report = firstLoginFailure(options.onFailure)
    const home = env.CODEX_HOME || (env.HOME ? join(env.HOME, '.codex') : '')
    if (!home) { report('config'); throw new Error('Codex home missing; set CODEX_HOME or HOME') }
    const separate = refuseLoginInBuildInputs(home, [process.cwd(), root])
    if (!separate.ok) { report(separate.site); throw new Error(separate.reason) }
    const { model, hostConfigKeys } = atLoginSite(report, 'config', () => configProjection(home, deps))
    const path = resolve(home, 'auth.json')
    let lock: CodexLock
    try { lock = deps.openLock(resolve(home, 'codex-login.lock')) }
    catch { report('lock'); throw new Error('Could not take the Codex login lock') }
    let retained = false
    try {
      try { await waitForLoginLock(lock, deps, options.cancelled) }
      catch (error) { report('lock'); throw error }
      let source: string, control: LoginControl
      try {
        source = deps.resolveLogin(path)
        if (/[,"\u0000-\u001f\u007f]/.test(source)) throw new Error()
        control = createLoginControl({
          uid, initial: deps.readLogin(path, options.retainSecrets, report), retain: options.retainSecrets, onFailure: report,
          host(retainRejected) {
            if (deps.resolveLogin(path) !== source) throw new Error()
            return deps.readLogin(path, retainRejected, report)
          },
          unlock: () => lock.release(),
        })
      } catch { report('initial-read'); throw new Error(CODEX_LOGIN_RECOVERY) }
      const projection = model + hostConfigKeys + source
      if (unsafe(projection, control.secretValues())) {
        report('config')
        throw new Error('Codex login admission refused. The model, key projection or mount path contains a credential.')
      }
      retained = true
      return { model, source, hostConfigKeys, ...control }
    } finally {
      if (!retained) {
        try { lock.release() } catch { report('lock'); throw new Error(CODEX_LOGIN_RECOVERY) }
      }
    }
  }
  return { realCodexLoginDeps, acquireCodexLogin, codexModelFromConfig }
}
