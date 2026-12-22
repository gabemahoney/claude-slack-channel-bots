/** Local Linux Docker only. The runner already owns the admitted bytes.
 * Pin the inspected container's mounts via a same-uid bootstrap process.
 * Only operations, activation identifiers and file change metadata
 * travel on the private tmpfs socket. Nothing uses docker logs for control. */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, statfsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createConnection, createServer, type Socket } from 'node:net'
import { join, resolve } from 'node:path'
import { CODEX_LOGIN_RECOVERY, CODEX_LOGIN_TARGET, readObservedLogin, TMPFS_MAGIC, type LoginControl, type LoginSession } from './codex-auth.ts'

const CONTROL = '.cscb-login'
const SOCKET = 'request.sock'
const TIMEOUT_MS = 30_000
const OPEN_DIR = constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NONBLOCK | 0o2000000
const refusal = () => new Error(CODEX_LOGIN_RECOVERY)
const fdPath = (fd: number) => `/proc/self/fd/${fd}`
const validRoot = (path: string) => /^\/(?:tmp(?:\/[A-Za-z0-9_-]+)*|home\/testuser\/cscb-live\/guided)$/.test(path)
type Operation = 'activate' | 'observe' | 'finish' | 'seal' | 'fail'

export const CODEX_BRIDGE_FAILURE_SITES = [
  'bridge-discovery-cancelled', 'bridge-discovery-timeout', 'bridge-discovery-error', 'bridge-start-refused',
  'bridge-activate-denied', 'bridge-activate-refused', 'bridge-finish-missing', 'bridge-finish-refused',
  'bridge-finish-not-stopped', 'bridge-observe-refused', 'bridge-seal-refused', 'bridge-client-fail',
  'bridge-request-invalid', 'bridge-request-oversize', 'bridge-request-closed', 'bridge-socket-error',
  'bridge-socket-timeout', 'bridge-unclean-close', 'bridge-server-error', 'bridge-server-close',
  'bridge-close-unsealed', 'bridge-close-incomplete', 'bridge-close-repeat', 'bridge-volume-dispose',
] as const
export type CodexBridgeFailureSite = typeof CODEX_BRIDGE_FAILURE_SITES[number]
type ReportAbort = (site: CodexBridgeFailureSite) => void

/** Only the paths the runner already admitted in its mount inspection.
 * Never let an absolute link in another namespace redirect a host open. */
function openBelow(root: number, suffix: string) {
  if (!suffix || suffix.split('/').some(part => !part || part === '.' || part === '..')) throw refusal()
  let dir = root
  try {
    for (const part of suffix.split('/')) {
      const next = openSync(join(fdPath(dir), part), OPEN_DIR | constants.O_NOFOLLOW)
      if (dir !== root) closeSync(dir)
      dir = next
    }
    return dir
  } catch {
    if (dir !== root) closeSync(dir)
    throw refusal()
  }
}

function mounted(pid: number, root: string) {
  const rows = readFileSync(`/proc/${pid}/mountinfo`, 'utf8').trim().split('\n').map(line => line.split(' '))
  const scratch = rows.filter(r => r[4] === root)
  const login = rows.filter(r => r[4] === CODEX_LOGIN_TARGET)
  const rw = (row: string[]) => row[5]?.split(',').includes('rw')
  if (scratch.length !== 1 || !rw(scratch[0]) || scratch[0][3] !== '/'
    || scratch[0][scratch[0].indexOf('-') + 1] !== 'tmpfs'
    || rows.some(r => r[4]?.startsWith(root + '/') && !(r[4] === '/tmp/package.tgz' && r[5]?.split(',').includes('ro')))
    || login.length !== 1 || !rw(login[0])) throw refusal()
}

function pin(pid: number, root: string) {
  if (!validRoot(root) || !Number.isSafeInteger(pid) || pid < 1) throw refusal()
  const base = openSync(`/proc/${pid}/root`, OPEN_DIR)
  const pinned: number[] = []
  const dispose = () => { while (pinned.length) closeSync(pinned.pop()!) }
  try {
    mounted(pid, root)
    const scratch = openBelow(base, root.slice(1))
    pinned.push(scratch)
    const control = openBelow(scratch, CONTROL)
    pinned.push(control)
    const marker = fstatSync(control)
    if (marker.uid !== process.getuid!() || (marker.mode & 0o7777) !== 0o700
      || statfsSync(fdPath(scratch)).type !== TMPFS_MAGIC || marker.dev !== fstatSync(scratch).dev) throw refusal()
    const login = openBelow(base, 'run/codex-login')
    pinned.push(login)
    return {
      dispose,
      socket: join(fdPath(control), SOCKET),
      mount: join(fdPath(login), 'auth.json'),
      home(home: string) {
        if (resolve(home) !== home || !home.startsWith(root + '/') || home.startsWith(join(root, CONTROL))) throw refusal()
        const fd = openBelow(scratch, home.slice(root.length + 1))
        return {
          dir: fdPath(fd),
          close() {
            // The operation must still refer to the named home, even if
            // someone moved a parent while the directory was pinned.
            try {
              const again = openBelow(scratch, home.slice(root.length + 1))
              try {
                const before = fstatSync(fd), after = fstatSync(again)
                if (before.dev !== after.dev || before.ino !== after.ino) throw refusal()
              } finally { closeSync(again) }
            } finally { closeSync(fd) }
          },
        }
      },
    }
  } catch { dispose(); throw refusal() }
  finally { closeSync(base) }
}

/** Parse only the pid, numeric uid and command name, never full arguments. */
export function codexLoginPids(text: string): number[] {
  const result: number[] = []
  for (const line of text.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+bun\s*$/.exec(line)
    if (row && Number(row[2]) === process.getuid!()) result.push(Number(row[1]))
  }
  return result
}

function validHome(home: string) {
  return !!home && home.startsWith('/') && !/[\x00-\x1f\x7f]/.test(home)
}

// Only an activating connection may finish its own home. An observer
// (including a borrowed crash worker) never receives that authority.
function handleClient(socket: Socket, session: LoginSession, root: string, open: () => boolean,
    seal: () => void, abort: ReportAbort, allowActivation?: (home: string) => boolean) {
  let request = '', activation: { home: string; id: string } | undefined
  const reject: ReportAbort = site => { abort(site); socket.destroy() }
  socket.setEncoding('utf8')
  socket.on('error', () => reject('bridge-socket-error'))
  socket.setTimeout(TIMEOUT_MS, () => reject('bridge-socket-timeout'))
  socket.on('data', part => {
    request += part
    if (request.length > 4096) return reject('bridge-request-oversize')
    if (!open()) return reject('bridge-request-closed')
    if (!activation && request.startsWith('activate\n') && request.includes('\n', 'activate\n'.length)) {
      const [, home, tail, ...extra] = request.split('\n')
      if (extra.length || tail || !validHome(home)) return reject('bridge-request-invalid')
      let site: CodexBridgeFailureSite = 'bridge-activate-denied'
      try {
        if (allowActivation && !allowActivation(home)) throw refusal()
        site = 'bridge-activate-refused'
        session.activate(home)
        activation = { home, id: randomUUID() }
        request = ''
        site = 'bridge-socket-error'
        socket.setTimeout(0) // native work has its own deadline, never a stop verdict
        socket.write(activation.id + '\n')
      } catch { reject(site) }
    }
  })
  socket.on('end', () => {
    if (!open()) return reject('bridge-request-closed')
    if (activation && !request) return reject('bridge-finish-missing')
    const [op, home, detail, id, ...extra] = request.split('\n')
    if (extra.length || !validHome(home)) return reject('bridge-request-invalid')
    let site: CodexBridgeFailureSite = 'bridge-request-invalid'
    try {
      if (activation) {
        site = 'bridge-finish-refused'
        if (op !== 'finish' || home !== activation.home || id !== activation.id) throw refusal()
        if (detail !== 'stopped') return reject('bridge-finish-not-stopped')
        session.finish(home, () => detail === 'stopped')
      } else if (op === 'observe' && id === undefined && /^\d+:\d+:\d+:\d+:\d+$/.test(detail)) {
        site = 'bridge-observe-refused'
        session.observe(home, detail)
      } else if (op === 'seal' && home === root && detail === undefined) {
        site = 'bridge-seal-refused'
        session.seal()
        seal()
      } else if (op === 'fail') return reject('bridge-client-fail')
      else return reject(op === 'finish' ? 'bridge-finish-refused' : 'bridge-request-invalid')
      site = 'bridge-socket-error'
      socket.end('ok')
    } catch { reject(site) }
  })
}

export interface LoginBridge {
  /** Guided Setup checks these host observations against each driver phase.
   * Other runners bind their own consumer records at LoginSession instead. */
  handoffs?(): { active?: string; finished: readonly string[] }
  /** Call before retiring the container. Missing seal or partial control
   * traffic fails even if the scenario reported a successful test. */
  close(): Promise<void>
}

export async function serveCodexLogin(login: LoginControl, root: string, io: {
  /** Validated, owned, running container only. Retry the startup race with
   * the testuser bootstrap, never a Docker error or a failed handoff. */
  pids(): Promise<readonly number[]>
  allowActivation?(home: string): boolean
  onAbort?: ReportAbort
  cancelled(): boolean
  now(): number
  sleep(ms: number): Promise<void>
}): Promise<LoginBridge> {
  // A refusal can also destroy the socket and leave the bridge unsealed.
  // Preserve the first cause even when cleanup itself fails.
  let reported = false
  const report: ReportAbort = site => {
    if (reported) return
    reported = true
    try { io.onAbort?.(site) } catch { /* diagnostics cannot prevent login.fail() */ }
  }
  try {
    const until = io.now() + TIMEOUT_MS
    function expired() {
      if (io.cancelled()) report('bridge-discovery-cancelled')
      else if (io.now() < until) return false
      else report('bridge-discovery-timeout')
      return true
    }
    while (!expired()) {
      const pids = await io.pids()
      if (expired()) break
      for (const pid of pids) {
        let volume: ReturnType<typeof pin>
        try { volume = pin(pid, root) } catch { continue }
        try { return await listen(login, volume, root, report, io.allowActivation) }
        catch {
          report('bridge-server-error')
          volume.dispose()
          throw refusal()
        }
      }
      await io.sleep(100)
    }
  } catch { report('bridge-discovery-error') }
  return login.fail()
}

async function listen(login: LoginControl, volume: ReturnType<typeof pin>, root: string, report: ReportAbort,
    allowActivation?: (home: string) => boolean): Promise<LoginBridge> {
  let owner: LoginSession
  try { owner = login.start(volume) } catch { report('bridge-start-refused'); throw refusal() }
  // Authorization alone proves nothing. Record only completed operations,
  // including persistence and checked removal on the activating connection.
  const finished: string[] = []
  let active: string | undefined
  const session: LoginSession = {
    ...owner,
    activate(home) {
      owner.activate(home)
      active = home
    },
    finish(home, stopped) {
      owner.finish(home, stopped)
      finished.push(home)
      active = undefined
    },
  }
  let sealed = false, failed = false, closed = false
  const abort: ReportAbort = site => {
    failed = true
    report(site)
    try { login.fail() } catch { /* the owner observes the failure on close */ }
  }
  const clients = new Set<Socket>()
  const server = createServer({ allowHalfOpen: true }, socket => {
    clients.add(socket)
    handleClient(socket, session, root, () => !closed && !failed && !sealed, () => { sealed = true }, abort, allowActivation)
    socket.on('close', () => {
      if (!socket.readableEnded || !socket.writableFinished) abort('bridge-unclean-close')
      clients.delete(socket)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.on('error', () => { abort('bridge-server-error'); reject(refusal()) })
    server.listen(volume.socket, resolve)
  })
  return {
    handoffs() {
      if (failed) throw refusal()
      return { active, finished: [...finished] }
    },
    async close() {
      if (closed) { report('bridge-close-repeat'); return login.fail() }
      closed = true
      try {
        // A finished reply can precede the socket's close callback.
        if (!sealed) abort('bridge-close-unsealed')
        else if ([...clients].some(socket => !socket.readableEnded || !socket.writableFinished)) abort('bridge-close-incomplete')
        for (const socket of clients) socket.destroy()
        await new Promise<void>((resolve, reject) => server.close(err => err ? reject(refusal()) : resolve()))
      } catch { abort('bridge-server-close') }
      finally { try { volume.dispose() } catch { abort('bridge-volume-dispose') } }
      if (failed) login.fail()
    },
  }
}

// One short, bounded response per operation. Only activation keeps the
// connection open. Loss of its socket cannot be repaired by reconnecting.
function exchange(socket: Socket, message: string, activate = false) {
  return new Promise<string>((resolve, reject) => {
    let response = ''
    const cleanup = () => {
      socket.setTimeout(0)
      socket.off('error', fail).off('timeout', fail).off('close', fail).off('data', data).off('end', end)
    }
    function fail() { cleanup(); socket.destroy(); reject(refusal()) }
    function end() {
      if (activate || response !== 'ok') return fail()
      cleanup()
      resolve(response)
    }
    function data(part: Buffer) {
      response += part.toString('utf8')
      if (response.length > 37) return fail()
      if (activate && response.endsWith('\n')) {
        if (!/^[0-9a-f-]{36}\n$/.test(response)) return fail()
        cleanup()
        resolve(response.trim())
      }
    }
    socket.once('error', fail).once('close', fail).once('timeout', fail).on('data', data).once('end', end)
    socket.setTimeout(TIMEOUT_MS)
    if (activate) socket.write(message + '\n')
    else socket.end(message)
  })
}

export function createLoginRequester() {
  let owner: { root: string; home: string; socket: Socket; id: string } | undefined
  return async function request(root: string, op: Operation, home: string, stopped?: () => boolean, stamp?: string): Promise<void> {
    try {
      if (!validRoot(root) || !validHome(home)) throw refusal()
      if (op === 'observe' && !stamp) {
        await observeCodexLogin(root, home, request)
        return
      }
      if (op === 'finish') {
        const active = owner
        if (!active || active.root !== root || active.home !== home || !active.id
          || active.socket.destroyed || stopped?.() !== true) {
          active?.socket.destroy()
          throw refusal()
        }
        owner = undefined
        await exchange(active.socket, [op, home, 'stopped', active.id].join('\n'))
        return
      }
      if (op === 'activate' && owner) throw refusal()
      const socket = createConnection(join(root, CONTROL, SOCKET))
      socket.on('error', () => socket.destroy())
      if (op === 'activate') {
        const active = { root, home, socket, id: '' }
        owner = active
        active.id = await exchange(socket, op + '\n' + home, true)
      } else {
        await exchange(socket, op + '\n' + home + (op === 'observe' ? '\n' + stamp : ''))
      }
    } catch {
      owner?.socket.destroy()
      throw refusal()
    }
  }
}

export const requestCodexLogin = createLoginRequester()

/** Use for every contained read, including the original mount. Only fixed
 * operation fields and stat metadata cross the socket, never the grant. */
export async function observeCodexLogin(root: string, home: string, request = requestCodexLogin,
    mount = CODEX_LOGIN_TARGET) {
  const path = home === CODEX_LOGIN_TARGET ? mount : join(home, 'auth.json')
  try {
    return await readObservedLogin(path, stamp => request(root, 'observe', home, undefined, stamp))
  } catch {
    try { await request(root, 'fail', home) } catch { /* fail has no acknowledgement */ }
    throw refusal()
  }
}

async function bootstrap(root: string) {
  if (!validRoot(root) || !process.getuid?.() || statfsSync(root).type !== TMPFS_MAGIC) throw refusal()
  const dir = join(root, CONTROL)
  mkdirSync(dir, { mode: 0o700 })
  const until = Date.now() + TIMEOUT_MS
  while (Date.now() < until) {
    if (lstatSync(join(dir, SOCKET), { throwIfNoEntry: false })?.isSocket()) return
    await Bun.sleep(25)
  }
  throw refusal()
}

if (import.meta.main) {
  try {
    const [, , op, root] = process.argv
    if (op === 'wait') await bootstrap(root)
    else if (op === 'seal' || op === 'fail') await requestCodexLogin(root, op, root)
    else throw refusal()
  } catch {
    console.error(CODEX_LOGIN_RECOVERY)
    process.exitCode = 1
  }
}
