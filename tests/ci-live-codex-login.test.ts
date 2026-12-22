import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import fs, * as nodeFs from 'node:fs'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { constants, chmodSync, existsSync, fsyncSync, ftruncateSync, linkSync, mkdirSync, readFileSync, mkdtempSync,
  readdirSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync, symlinkSync, fstatSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { acquireCodexLogin, assertLiveCodexMounts, assertNoCodexLoginContainers, CODEX_LOGIN_TARGET,
  CODEX_LOGIN_LOCK_WAIT_MS, LiveCodexLease, needsGuidedSetup, openCodexLock, readCodexLogin, realCodexLoginDeps, CODEX_LOGIN_RECOVERY, type CodexLoginDeps } from '../ci-live/lib/codex-login.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys, scanCodexConfigKeyPaths } from '../ci-live/lib/codex-config-keys.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, writtenFile } from './test-helpers/credentials.ts'
import { liveCodexGrant as grant } from './test-helpers/ci-live-grant.ts'
import { virtualClock } from './test-helpers/ci-live.ts'
import { ContainerStart } from '../ci-live/lib/container-start.ts'
import { CODEX_CONFIG_UNAVAILABLE, readObservedLogin, TMPFS_MAGIC, type LoginIO } from '../ci-live/lib/codex-auth.ts'
import { makeFifo, mkfifoAvailable } from './test-helpers/fifo.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { expectRejection } from './test-helpers/promise-assertions.ts'
import { GuidedClose, guidedLogCopies } from '../ci-live/lib/guided-close.ts'
import { CONTAINER_LOGS_WAIT_MS, CONTAINER_LOGS_URGENT_WAIT_MS } from '../ci-live/lib/container-logs.ts'
import { scanOutputs, nodeScanFs, describeScan } from '../ci-live/lib/secrecy-scan.ts'
import { countKnownSecrets, REDACTED_SECRET, Redactor } from '../ci-live/lib/redact.ts'
import { scanGuidedFiles } from '../ci-live/lib/guided-files.ts'
import { readHostFile, nodeSecureFs, UNSAFE_HOST_FILE } from '../ci-live/lib/secrets.ts'
import { RunLock, nodeLockDeps } from '../ci-live/lib/run-lock.ts'
import { stripComments } from './test-helpers/source-audit.ts'
import { appendGuidedDetails, GuidedFailures } from '../ci-live/lib/guided-diagnostics.ts'

function checkRefusal(error: unknown, message: string, values: readonly string[] = []) {
  assertNoLeak(error)
  expect(error instanceof Error).toBe(true)
  // A minimum-length fixture can be shorter than the leak marker.
  expect(String(error) === 'Error: ' + message).toBe(true)
  if (message === CODEX_LOGIN_RECOVERY) {
    expect(error instanceof Error && error.cause === undefined).toBe(true)
    // Bun adds source locations. Allow only a plain Error's own fields, even for non-enumerable details.
    const fields = Reflect.ownKeys(new Error(message))
    expect(error instanceof Error && Reflect.ownKeys(error).every(key => fields.includes(key))).toBe(true)
    expect(error instanceof Error && !values.some(v => error.stack?.includes(v.trim()))).toBe(true)
  }
}

// Bun exposes separate namespace and default bindings. Calibrate both path
// and descriptor reads on a clean file, then measure only the calls
// under test. No asynchronous work runs while these global spies are active.
function observeReads(clean: string, run: () => void) {
  const readers = [nodeFs, fs].flatMap(api => [spyOn(api, 'readFileSync'), spyOn(api, 'readSync')])
  try {
    for (const api of [nodeFs, fs]) {
      api.readFileSync(clean)
      const fd = api.openSync(clean, 'r')
      try { api.readSync(fd, Buffer.alloc(1), 0, 1, 0) } finally { api.closeSync(fd) }
    }
    for (const reader of readers) {
      expect(reader.mock.calls.length).toBeGreaterThan(0)
      reader.mockClear()
    }
    run()
    return readers.reduce((sum, reader) => sum + reader.mock.calls.length, 0)
  } finally {
    for (const reader of readers) reader.mockRestore()
  }
}

function fixture() {
  const clock = virtualClock(), events: string[] = []
  let held = false
  const original = fakeToken(BOT_TOKEN_PREFIX, 'access-g1z'), refreshed = fakeToken(BOT_TOKEN_PREFIX, 'access-g3z')
  const identity = { dev: 1, ino: 2, uid: 1000, mode: 0o600 }
  const deps: CodexLoginDeps = {
    readConfig() { events.push('config'); return 'model="model-under-test"\n[private]\nsecret="not-projected"' },
    readLogin() {
      events.push('login')
      const json = grant(original)
      return { identity: { ...identity }, json, bytes: Buffer.from(JSON.stringify(json)) }
    },
    resolveLogin: p => p,
    openLock() { events.push('open'); return {
      tryLock() { events.push('lock'); return { kind: held ? 'held' : 'taken' } },
      release() { events.push('release') },
    } },
    now: clock.now, sleep: clock.sleep,
  }
  return { deps, events, clock, identity, original, refreshed, hold() { held = true },
    acquire: () => acquireCodexLogin({ env: { CODEX_HOME: '/fixture/codex' }, uid: 1000, deps }),
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

describe('live Codex login containment', () => {
  test.each(['survivor', 'uid', 'run', 'uncertain-run'] as const)('stop during %s cannot launch a login mount after release', async stage => {
    const f = fixture(), lease = new LiveCodexLease(await f.acquire(), () => {}), start = new ContainerStart()
    const entered = deferred<void>(), resume = deferred<void>()
    const pause = async (at: string) => {
      f.events.push(at)
      if (at === stage || at === 'run' && stage === 'uncertain-run') { entered.resolve(); await resume.promise }
    }
    const launching = start.start([() => pause('survivor'), () => pause('uid')], async () => {
      expect(f.events.includes('release')).toBe(false)
      f.events.push('login-mounted-run')
      await pause('run')
    }).then(() => null, error => error)
    await entered.promise
    const cleanup = (async () => {
      const attempted = await start.stop()
      f.events.push(attempted ? 'remove' : 'none-started')
      return lease.finish({ retire: async () => { f.events.push('retirement-check'); return stage !== 'uncertain-run' }, scan: async () => true })
    })().then(() => null, error => error)
    if (stage === 'survivor' || stage === 'uid') {
      expect(await cleanup).toBeNull()
      expect(f.events).toContain('release')
    } else {
      await f.clock.fake.flush()
      expect(f.events.includes('release')).toBe(false)
      expect(f.events.includes('retirement-check')).toBe(false)
    }
    resume.resolve()
    const errors = [await launching, await cleanup]
    expect(String(errors[0])).toContain('the run is stopping')
    expect(f.events.filter(e => e === 'login-mounted-run')).toHaveLength(stage === 'survivor' || stage === 'uid' ? 0 : 1)
    expect(f.events.includes('release')).toBe(stage !== 'uncertain-run')
    if (stage === 'survivor') expect(f.events.includes('uid')).toBe(false)
    const again = await start.start([], async () => { f.events.push('late-launch') }).then(() => null, error => error)
    expect(String(again)).toContain('the run is stopping')
    expect(f.events.includes('late-launch')).toBe(false)
    assertNoLeak({ errors, again, events: f.events })
  })

  test.each([CONTAINER_LOGS_URGENT_WAIT_MS, CONTAINER_LOGS_WAIT_MS])('pending Guided close shares the %s ms collection budget and retains the lease', async budget => {
    const f = fixture(), lease = new LiveCodexLease(await f.acquire(), () => {}), pending = deferred<boolean>()
    let signal: AbortSignal | undefined, retiredAt: number | undefined
    const close = new GuidedClose({ clock: f.clock.fake, now: f.clock.now,
      close: async s => { signal = s; f.events.push('guided-close'); return pending.promise },
      refresh: () => { f.events.push('refresh'); lease.refreshScanInputs() },
      collect: async () => { f.events.push('diagnostics') }, withhold: () => { f.events.push('withheld') },
    })
    // A watchdog may interrupt a normal collection already awaiting the same
    // closer. Its shorter allowance must still apply without a second closer.
    const earlier = close.collect(CONTAINER_LOGS_WAIT_MS)
    const cleanup = (async () => {
      await close.collect(budget)
      retiredAt = f.clock.now()
      return lease.finish({ retire: async () => { f.events.push('retire'); return true }, scan: async () => close.complete() })
    })().then(() => null, error => error)
    const began = f.clock.now()
    await f.clock.fake.advance(budget - 1)
    expect(retiredAt).toBeUndefined()
    await f.clock.fake.advance(1)
    expect(retiredAt! - began).toBe(budget)
    const error = await cleanup
    expect(signal?.aborted).toBe(true)
    expect(f.events.includes('retire')).toBe(true)
    expect(f.events.includes('release')).toBe(false)
    expect(close.complete()).toBe(false)
    const reads = f.events.filter(e => e === 'login').length
    pending.resolve(true)
    await f.clock.fake.flush()
    await earlier
    expect(f.events.filter(e => e === 'guided-close')).toHaveLength(1)
    expect(f.events.filter(e => e === 'login')).toHaveLength(reads)
    expect(f.events.includes('refresh')).toBe(false)
    expect(f.events.includes('diagnostics')).toBe(false)
    expect(close.complete()).toBe(false)
    checkRefusal(error, CODEX_LOGIN_RECOVERY)
    assertNoLeak({ error, events: f.events })
  })

  test('successful Guided close gives diagnostics only the budget remaining after scans', async () => {
    const f = fixture(), pending = deferred<boolean>(), calls: unknown[] = []
    const close = new GuidedClose({ clock: f.clock.fake, now: f.clock.now, close: () => pending.promise,
      refresh: () => { calls.push('refresh') }, collect: async (clean, ms) => { calls.push([clean, ms]) },
      withhold: () => { calls.push('withheld') },
    })
    const result = close.collect(CONTAINER_LOGS_URGENT_WAIT_MS)
    await f.clock.fake.advance(4000)
    pending.resolve(true)
    await f.clock.fake.flush()
    await result
    expect(calls).toEqual(['refresh', [true, CONTAINER_LOGS_URGENT_WAIT_MS - 4000]])
    expect(close.complete()).toBe(true)
    expect(f.clock.fake.pendingCount()).toBe(0)
    assertNoLeak(calls)
  })

  test('the total urgent budget also fences pending diagnostics after a successful raw scan', async () => {
    const f = fixture(), scan = deferred<boolean>(), diagnostics = deferred<void>(), events: string[] = []
    const close = new GuidedClose({ clock: f.clock.fake, now: f.clock.now, close: () => scan.promise,
      refresh: () => { events.push('refresh') }, collect: async () => { events.push('diagnostics'); await diagnostics.promise },
      withhold: () => { events.push('withheld') },
    })
    let done = false
    const collecting = close.collect(CONTAINER_LOGS_URGENT_WAIT_MS).then(() => { done = true })
    await f.clock.fake.advance(4000)
    scan.resolve(true)
    await f.clock.fake.flush()
    expect(events).toEqual(['refresh', 'diagnostics'])
    await f.clock.fake.advance(CONTAINER_LOGS_URGENT_WAIT_MS - 4000)
    expect(done).toBe(true)
    await collecting
    expect(close.complete()).toBe(false)
    expect(events).toEqual(['refresh', 'diagnostics', 'withheld'])
    diagnostics.resolve()
    await f.clock.fake.flush()
    expect(close.complete()).toBe(false)
    assertNoLeak(events)
  })
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  function root() { const path = mkdtempSync(join(tmpdir(), 'guided-login-')); chmodSync(path, 0o700); roots.push(path); return path }

  test('the real bounded reader rejects symlinks, malformed and oversized fixture logins without leaking bytes', () => {
    const dir = root(), path = join(dir, 'auth.json'), secret = fakeToken(BOT_TOKEN_PREFIX, 'access-readerz')
    writeFileSync(path, JSON.stringify(grant(secret)), { mode: 0o600 })
    const read = readCodexLogin(path)
    expect(read.identity.mode).toBe(0o600)
    expect(read.identity.uid).toBe(process.getuid!())
    symlinkSync(path, join(dir, 'alias'))
    for (const candidate of ['alias', 'malformed', 'oversized']) {
      if (candidate !== 'alias') writeFileSync(join(dir, candidate), candidate === 'malformed' ? secret : ' '.repeat(1024 * 1024 + 1), { mode: 0o600 })
      let error: unknown
      try { readCodexLogin(join(dir, candidate)) } catch (e) { error = e }
      checkRefusal(error, CODEX_LOGIN_RECOVERY)
    }
    assertNoLeak(read.identity)
  })
  test.skipIf(!mkfifoAvailable())('login and model config refuse a FIFO without a writer before locking (requires mkfifo)', () => {
    const dir = root(), path = join(dir, 'auth.json')
    makeFifo(path)
    chmodSync(path, 0o600)
    const modulePath = join(import.meta.dir, '../ci-live/lib/codex-login.ts')
    const child = spawnSync(process.execPath, ['-e', `
      import { renameSync } from 'node:fs'
      import { acquireCodexLogin, realCodexLoginDeps, readCodexLogin, CODEX_LOGIN_RECOVERY } from ${JSON.stringify(modulePath)}
      import { CODEX_CONFIG_UNAVAILABLE } from ${JSON.stringify(join(import.meta.dir, '../ci-live/lib/codex-auth.ts'))}
      import { assertNoLeak } from ${JSON.stringify(join(import.meta.dir, 'test-helpers/credentials.ts'))}
      const home = ${JSON.stringify(dir)}, path = home + '/auth.json'
      let loginError, configError, locks = 0, reads = 0
      try { readCodexLogin(path) } catch (e) { loginError = e }
      renameSync(path, home + '/config.toml')
      const deps = realCodexLoginDeps(() => { locks++; throw new Error() })
      deps.readLogin = () => { reads++; throw new Error() }
      try { await acquireCodexLogin({ env: { HOME: home, CODEX_HOME: home }, uid: process.getuid(), deps }) }
      catch (e) { configError = e }
      assertNoLeak({ loginError, configError })
      if (loginError?.message !== CODEX_LOGIN_RECOVERY || configError?.message !== CODEX_CONFIG_UNAVAILABLE || locks || reads) process.exit(1)
    `], { timeout: 5000, env: hostSafeChildEnv(dir, { tools: [] }) })
    assertNoLeak({ error: child.error, stdout: child.stdout, stderr: child.stderr })
    expect(child.error).toBeUndefined()
    expect(child.signal).toBeNull()
    expect(child.status).toBe(0)
  }, 10_000)

  function checkDistinct(values: string[]) {
    expect(values.every((value, i) => values.every((other, j) => i === j || !other.includes(value)))).toBe(true)
  }

  // Only storage type and flock are synthetic. The lease reopens the real
  // host path and compares it with the mounted descriptor on every handoff.
  function files() {
    const dir = root(), host = join(dir, 'auth.json'), wizard = join(dir, 'wizard'), bot = join(dir, 'bot')
    const events: string[] = [], known = new Set<string>(), failures = new GuidedFailures()
    const original = fakeToken('', 'access-g1z'), refreshed = fakeToken('', 'access-g3z'), interim = fakeToken('', 'access-g2z')
    checkDistinct([original, interim, refreshed].flatMap(t => Object.values(grant(t).tokens)))
    const bytes = (token: string) => Buffer.from(JSON.stringify(grant(token)) + '\n')
    for (const home of [wizard, bot]) mkdirSync(home, { mode: 0o700 })
    writeFileSync(join(dir, 'config.toml'), 'model="model-under-test"', { mode: 0o600 })
    writeFileSync(host, bytes(original), { mode: 0o600 })
    const inode = statSync(host).ino
    const deps = realCodexLoginDeps(() => ({
      tryLock: () => ({ kind: 'taken' }), release() { events.push('release') },
    }))
    const read = deps.readLogin
    deps.readLogin = (path, retainRejected, report) => { events.push('read'); return read(path, retainRejected, report) }
    const retain = (values: readonly string[]) => values.forEach(v => known.add(v))
    const volume = { mount: host, home: (dir: string) => ({ dir, close() {} }), _fsType: () => TMPFS_MAGIC }
    const io: LoginIO = {
      write(fd, data, offset, length, position) {
        if (fstatSync(fd).ino === inode) {
          events.push('write')
          // Exercise completion of a real short write, including the offset.
          if (!offset) length = 5
        }
        return writeSync(fd, data, offset, length, position)
      },
      truncate(fd, length) { events.push('truncate'); ftruncateSync(fd, length) },
      sync(fd) { events.push('sync'); fsyncSync(fd) },
      unlink(path) { events.push('unlink'); unlinkSync(path) },
    }
    const close = {
      async retire() { events.push('retire'); return true },
      async scan() { events.push('scan'); return true },
    }
    const auth = (home: string) => join(home, 'auth.json')
    function replace(path: string, value: Buffer) {
      writeFileSync(path + '.new', value, { mode: 0o600 })
      renameSync(path + '.new', path)
    }
    async function acquire(home = dir) {
      const login = await acquireCodexLogin({ env: { HOME: dir, CODEX_HOME: home }, uid: process.getuid!(), deps, retainSecrets: retain, onFailure: failures.login })
      const lease = new LiveCodexLease(login, retain)
      assertNoLeak({ publicLease: JSON.stringify(lease), projected: JSON.stringify(readCodexLogin(host)) })
      return { lease, login }
    }
    return { dir, host, inode, wizard, bot, auth, deps, acquire, volume, io, close, events, known, replace, bytes, original, refreshed, interim, failures }
  }

  function refused(action: () => void, message = CODEX_LOGIN_RECOVERY, values: readonly string[] = []) {
    let error: unknown
    try { action() } catch (e) { error = e }
    checkRefusal(error, message, values)
  }

  test.each(['mode', 'link-count'] as const)('first-failure admission %s keeps the bounded reader refusal unchanged', site => {
    const f = files()
    if (site === 'mode') chmodSync(f.host, 0o640)
    else linkSync(f.host, f.host + '.other')
    refused(() => readCodexLogin(f.host, process.getuid!(), undefined, f.failures.login))
    const details = f.failures.takeDetails([...f.known])
    expect(details).toEqual([`first-failure: login=${site}`])
    expect(f.events).toEqual([])
    assertNoLeak({ details, events: f.events })
  })

  test.each((['active', 'saved'] as const).flatMap(scope =>
    (['whole field', 'label'] as const).map(shape => [scope, shape] as const)))(
    'rejected %s grant retains its %s collision before emitting admission details', async (scope, shape) => {
      const f = files(), collision = shape === 'whole field' ? 'login=json-or-grant' : 'json-or-grant'
      const rejected = { tokens: shape === 'whole field' ? { refresh_token: collision } : { account_id: collision } }
      const input = scope === 'saved' ? { ...grant(f.original), other_sessions: [rejected] } : rejected
      writeFileSync(f.host, JSON.stringify(input))
      const error = await expectRejection(f.acquire())
      checkRefusal(error, CODEX_LOGIN_RECOVERY)
      expect(f.events).toEqual(['read', 'release'])
      expect(f.known.has(collision)).toBe(true)
      const row = { notes: [] as string[] }, lines: string[] = []
      appendGuidedDetails(f.failures.takeDetails([...f.known]), { detail: line => lines.push(line) }, row)
      const expected = shape === 'whole field' ? [] : ['first-failure: login=unknown']
      expect(row.notes).toEqual(expected)
      expect(lines).toEqual(expected)
      expect(JSON.stringify({ row, lines }).includes(collision)).toBe(false)
      expect(f.failures.takeDetails([...f.known])).toEqual([])
      assertNoLeak({ error, row, lines, events: f.events })
    })

  const positions = [
    ...(['access_token', 'refresh_token', 'id_token'] as const).flatMap(key =>
      [['tokens', key], ['other_sessions', key]] as const),
    ['root', 'OPENAI_API_KEY'], ['nested', 'apiKey'], ['nested', 'sessionToken'],
  ] as const
  const aliases = [
    ['tokens', 'bearer'], ['other_sessions', 'bearer'], ['backup', 'bearer'], ['tokens', 'api__key'],
  ] as const
  const sizes = [
    ...positions.flatMap(([scope, key]) => [15, 16].map(size => ({ scope, key, size, padded: false }))),
    ...aliases.flatMap(([scope, key]) => [3, 15, 16].map(size => ({ scope, key, size, padded: false }))),
    ...(['opaque', 'account_id'] as const).map(key => ({ scope: 'tokens.extra', key, size: 3, padded: false } as const)),
    ...(['tokens', 'other_sessions', 'nested'] as const).map(scope => ({ scope, key: 'refresh_token', size: 0, padded: false } as const)),
    ...[3, 16].map(size => ({ scope: 'metadata.client_secret', key: 'opaque', size, padded: false } as const)),
    { scope: 'tokens', key: 'refresh_token', size: 15, padded: true } as const,
  ].map(row => [`${row.scope}.${row.key} (${row.size}${row.padded ? ', padded' : ''})`,
    { ...row, reject: row.size < 16 }] as const)
  const boundaries = [
    ...sizes,
    ['tokens.token_type (6) and direct metadata', { metadata: 'direct', reject: false }],
    ['metadata below the masking cutoff', { metadata: 'short type', reject: false }],
    ['misplaced oauth_provenance', { metadata: 'misplaced', reject: true }],
    ['bearer reusing an earlier owner', { metadata: 'reuse', reject: true }],
  ] as const

  function sizedGrant(f: ReturnType<typeof files>, row: typeof boundaries[number][1]) {
    const encode = (json: object) => Buffer.from(JSON.stringify(json) + '\n')
    if ('metadata' in row) {
      const initial = grant(f.original), active = grant(f.refreshed)
      const identity = { account_id: fakeToken('', 'A04').slice(-4), login_owner_id: fakeToken('', 'owner-id').slice(-9) }
      const provenance = { issuer: fakeToken('', 'issuer-id').slice(-12), client_id: fakeToken('', 'client-id').slice(-15) }
      const token_type = row.metadata === 'short type' ? fakeToken('', 'T3').slice(-3) : 'Bearer'
      const source = { oauth_provenance: provenance }
      const tokens = { ...active.tokens, ...identity, token_type, ...(row.metadata === 'misplaced' ? { extra: source } : source),
        // Visit the exempt field first. Retaining its value must not exempt a later credential.
        ...(row.metadata === 'reuse' ? { bearer: identity.login_owner_id } : {}) }
      const values = [...Object.values(active.tokens), ...Object.values(identity), token_type, ...Object.values(provenance)]
      checkDistinct([...Object.values(initial.tokens), ...values])
      const before = encode({ ...initial, tokens: { ...initial.tokens, ...identity } })
      return { before, original: [...Object.values(initial.tokens), ...Object.values(identity)], bytes: encode({ ...active, tokens }), values }
    }

    const { scope, key, size, padded } = row
    // Keep the ID structurally valid at both lengths. Only the selected member is short.
    const head = key === 'id_token' ? 'h.' + Buffer.from('{}').toString('base64url') + '.' : ''
    const raw = size === 0 ? '' : size === 3 ? fakeToken('', 'B3').slice(-3)
      : head + fakeToken('', key + (scope === 'other_sessions' ? '-g2z' : '-g3z')).slice(head.length - size)
    const value = padded ? ' ' + raw + '\t' : raw
    expect(value.trim().length).toBe(size)
    if (key === 'OPENAI_API_KEY') {
      const api = (token: string) => encode({ auth_mode: 'apikey', OPENAI_API_KEY: token })
      checkDistinct([f.original, value])
      return { before: api(f.original), original: [f.original], bytes: api(value), values: [value] }
    }
    const active = grant(f.refreshed), extra: string[] = []
    let json: object = active
    if (scope === 'metadata.client_secret') {
      const later = fakeToken('', 'later-g3z')
      json = { ...active, metadata: { client_secret: [{ opaque: value }], sessionToken: later } }
      extra.push(value, later)
    } else if (scope === 'nested') {
      json = { ...active, metadata: [{ [key]: value }] }
      extra.push(value)
    } else if (scope === 'tokens.extra') {
      json = { ...active, tokens: { ...active.tokens, extra: [{ [key]: value }] } }
      extra.push(value)
    } else if (scope === 'backup') {
      json = { ...active, backup: { tokens: { [key]: value } } }
      extra.push(value)
    } else if (scope === 'other_sessions') {
      const saved = grant(f.interim)
      Object.assign(saved.tokens, { [key]: value })
      json = { ...active, other_sessions: [saved] }
      extra.push(...Object.values(saved.tokens))
    } else Object.assign(active.tokens, { [key]: value })
    let before = f.bytes(f.original)
    const original = Object.values(grant(f.original).tokens)
    // Rotate values on both sides of an empty refresh, independently of each other.
    if (size === 0) {
      const initial = fakeToken('', 'client-secret-g1z'), late = fakeToken('', 'client-secret-g3z')
      before = encode({ ...grant(f.original), client_secret: initial })
      original.push(initial)
      json = { ...json, client_secret: late }
      extra.push(late)
    }
    const values = [...Object.values(active.tokens), ...extra].filter(Boolean)
    checkDistinct([...original, ...values])
    return { before, original, bytes: encode(json), values }
  }

  function checkRetained(expected: string[], ...collections: (readonly string[])[]) {
    for (const actual of collections) {
      expect(actual.includes('')).toBe(false)
      expect(expected.every(v => actual.includes(v))).toBe(true)
      expect(actual.length).toBe(new Set(expected).size)
      const redactor = new Redactor()
      for (const secret of actual) redactor.addSecret(secret)
      for (const value of expected) {
        const masked = redactor.redact(value)
        assertNoLeak(masked)
        // The three-character fixtures stay unmasked. Even the four-character account ID must disappear.
        expect(masked === (value.length === 3 ? value : REDACTED_SECRET)).toBe(true)
      }
    }
  }

  test.each(boundaries)('live grant minimum at admission for %s', async (_name, row) => {
    const f = files(), { bytes, values } = sizedGrant(f, row)
    writeFileSync(f.host, bytes)
    if (row.reject) {
      checkRefusal(await expectRejection(f.acquire()), CODEX_LOGIN_RECOVERY, values)
      expect(f.events).toEqual(['read', 'release'])
      checkRetained(values, [...f.known])
    } else {
      const { login, lease } = await f.acquire()
      checkRetained(values, [...f.known], login.secretValues())
      await lease.finish(f.close)
      expect(f.events.slice(-4)).toEqual(['retire', 'read', 'scan', 'release'])
    }
    expect(readFileSync(f.host).equals(bytes)).toBe(true)
    assertNoLeak(f.events)
  })

  test.each(boundaries.flatMap(row => (['observe', 'finish'] as const).map(phase => [phase, ...row] as const)))(
    'live grant minimum at private %s for %s', async (phase, _name, row) => {
      const f = files(), { before, original, bytes, values } = sizedGrant(f, row)
      writeFileSync(f.host, before)
      const { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
      session.activate(f.wizard)
      const path = f.auth(f.wizard)
      f.replace(path, bytes)
      const finish = () => session.finish(f.wizard, () => true)
      const act = phase === 'observe' ? () => session.observe(f.wizard) : finish
      if (row.reject) refused(act, CODEX_LOGIN_RECOVERY, values)
      else act()
      // Check before a retry or close can collect anything missed on the first read.
      checkRetained([...original, ...values], [...f.known], login.secretValues())
      if (row.reject) {
        expect(readFileSync(path).equals(bytes)).toBe(true)
        f.replace(path, before)
        refused(finish, CODEX_LOGIN_RECOVERY, values)
        refused(() => session.activate(f.bot), CODEX_LOGIN_RECOVERY, values)
        checkRefusal(await expectRejection(lease.finish(f.close)), CODEX_LOGIN_RECOVERY, values)
        expect(f.events.filter(e => e !== 'read')).toEqual(['retire'])
        expect(readFileSync(f.host).equals(before)).toBe(true)
      } else {
        if (phase === 'observe') {
          expect(readFileSync(f.host).equals(before)).toBe(true)
          finish()
        }
        expect(existsSync(path)).toBe(false)
        expect(readFileSync(f.host).equals(bytes)).toBe(true)
        session.activate(f.bot)
        expect(readFileSync(f.auth(f.bot)).equals(bytes)).toBe(true)
        session.finish(f.bot, () => true)
        session.seal()
        await lease.finish(f.close)
        expect(f.events.slice(-4)).toEqual(['retire', 'read', 'scan', 'release'])
      }
      expect(statSync(f.host).ino).toBe(f.inode)
      assertNoLeak(f.events)
    })

  test.each(['link', 'hardlink', 'directory', 'mode', 'uid', 'empty', 'array', 'no access', 'bad refresh', 'utf8', 'too large'] as const)(
    'real admission refuses %s before handing out a lease', async fault => {
      const f = files()
      if (fault === 'link') { renameSync(f.host, f.host + '.real'); symlinkSync(f.host + '.real', f.host) }
      if (fault === 'hardlink') linkSync(f.host, f.host + '.other')
      if (fault === 'directory') { unlinkSync(f.host); mkdirSync(f.host) }
      if (fault === 'mode') chmodSync(f.host, 0o640)
      if (fault === 'uid') f.deps.readLogin = path => readCodexLogin(path, process.getuid!() + 1)
      if (fault === 'empty') writeFileSync(f.host, '')
      if (fault === 'array') writeFileSync(f.host, '[]')
      if (fault === 'no access') writeFileSync(f.host, JSON.stringify({ tokens: { refresh_token: f.original } }))
      if (fault === 'bad refresh') writeFileSync(f.host, JSON.stringify({ tokens: { access_token: f.original, refresh_token: ' ' } }))
      if (fault === 'utf8') writeFileSync(f.host, Buffer.concat([Buffer.from('{"access_token":"'), Buffer.of(255), Buffer.from('"}')]))
      if (fault === 'too large') writeFileSync(f.host, Buffer.concat([f.bytes(f.original), Buffer.alloc(1024 * 1024, 32)]))
      const error = await expectRejection(f.acquire())
      assertNoLeak({ error, calls: f.events })
      checkRefusal(error, ['link', 'hardlink', 'directory'].includes(fault)
        ? 'Codex login home must be separate from all build inputs.' : CODEX_LOGIN_RECOVERY)
      expect(f.events).toEqual(['link', 'hardlink', 'directory'].includes(fault) ? [] : fault === 'uid' ? ['release'] : ['read', 'release'])
      const details = f.failures.takeDetails([...f.known])
      if (fault === 'mode' || fault === 'hardlink') {
        expect(details).toEqual([`first-failure: login=${fault === 'mode' ? 'mode' : 'link-count'}`])
      }
      assertNoLeak(details)
    })

  // Review F1: preserve ambiguous bytes until the production reader refuses
  // them; parsing and reserializing here would erase the duplicate itself.
  function invalidGrantContext(token: string) {
    const good = grant(token), text = JSON.stringify(good), value = JSON.stringify(token)
    const json = (patch: object) => JSON.stringify({ ...good, ...patch })
    const id = (payload: string) => json({ tokens: { ...good.tokens,
      id_token: 'h.' + Buffer.from(payload).toString('base64url') + '.' + fakeToken('', 'id-invalidz') } })
    const session = (patch: object) => json({ session: { last_used_at: '2024-02-29T23:59:59+05:30', ...patch } })
    const workspace = (patch: object) => session({ workspaces: [{ account_id: 'workspace', ...patch }] })
    return { token, good, text, value, json, id, session, workspace }
  }
  type InvalidGrantBuilder = (c: ReturnType<typeof invalidGrantContext>) => string
  // Named, lazy builders preserve ambiguous bytes and build only the selected case.
  const invalidGrants: Record<string, InvalidGrantBuilder> = {
    'duplicate token': ({ text, value }) => text.replace('"access_token":', `"access_token":${value},"access_token":`),
    'escaped token': ({ text, value }) => text.replace('"access_token":', `"access_\\u0074oken":${value},"access_token":`),
    'duplicate root': ({ text }) => text.replace('"auth_mode":', '"auth_mode":"apikey","auth_mode":'),
    'escaped root': ({ text }) => text.replace('"auth_mode":', '"auth_\\u006dode":"apikey","auth_mode":'),
    'nested duplicate': ({ text }) => text.replace(/}$/, ',"metadata":{"x":0,"\\u0078":1}}'),
    'mixed grant': ({ json }) => json({ OPENAI_API_KEY: fakeToken('', 'api-invalidz') }),
    'partial grant': ({ json, token }) => json({ tokens: { access_token: token } }),
    'missing refresh': ({ json, good }) => json({ tokens: { ...good.tokens, refresh_token: undefined } }),
    'missing ID': ({ json, good }) => json({ tokens: { ...good.tokens, id_token: undefined } }),
    'empty refresh': ({ json, good }) => json({ tokens: { ...good.tokens, refresh_token: ' ' } }),
    'numeric access': ({ json, good }) => json({ tokens: { ...good.tokens, access_token: 42 } }),
    'array tokens': ({ json, good }) => json({ tokens: [good.tokens] }),
    'numeric mode': ({ json }) => json({ auth_mode: 42 }),
    'foreign mode': ({ json }) => json({ auth_mode: 'external' }),
    'conflicting mode': ({ json }) => json({ auth_mode: 'apikey' }),
    'bare access': ({ json, token }) => json({ access_token: token }),
    'numeric account': ({ json, good }) => json({ tokens: { ...good.tokens, account_id: 42 } }),
    'empty owner': ({ json, good }) => json({ tokens: { ...good.tokens, login_owner_id: '' } }),
    'invalid provenance': ({ json, good }) => json({ tokens: { ...good.tokens, oauth_provenance: {} } }),
    'invalid timestamp': ({ json }) => json({ last_refresh: 'not-a-timestamp' }),
    'invalid session': ({ json }) => json({ session: { last_used_at: 42 } }),
    'invalid workspace': ({ json }) => json({ session: { last_used_at: '2026-12-19T00:00:00Z', workspaces: [{}] } }),
    'invalid saved session': ({ json, good }) => json({ other_sessions: [{ ...good, tokens: {} }] }),
    'nested saved sessions': ({ json, good }) => json({ other_sessions: [{ ...good, other_sessions: [] }] }),
  }
  const invalidReadGrants: Record<string, InvalidGrantBuilder> = {
    'overflow root': ({ text }) => text.replace(/}$/, ',"metadata":1e400}'),
    'overflow array': ({ text }) => text.replace(/}$/, ',"metadata":[{"value":-3.1e+501}]}'),
    'overflow saved session': ({ json, good }) => json({ other_sessions: [good] }).replace('"other_sessions":[{', '"other_sessions":[{"extra":' + '9'.repeat(900) + ','),
    'overflow ID claims': ({ id, token }) => id('{"sub":' + JSON.stringify(token) + ',"extra":1e400}'),
    'single ID segment': ({ json, good, token }) => json({ tokens: { ...good.tokens, id_token: token } }),
    'bad base64url': ({ json, good }) => json({ tokens: { ...good.tokens, id_token: 'h._____.s' } }),
    'padded base64url': ({ json, good }) => json({ tokens: { ...good.tokens, id_token: 'h.e30=.s' } }),
    'noncanonical base64url': ({ json, good }) => json({ tokens: { ...good.tokens, id_token: 'h.e31.s' } }),
    'nonobject claims': ({ id }) => id('[]'),
    'null claims': ({ id }) => id('null'),
    'duplicate claims': ({ id }) => id('{"email":"a","em\\u0061il":"b"}'),
    'numeric email': ({ id }) => id('{"email":42}'),
    'array profile': ({ id }) => id('{"https://api.openai.com/profile":[]}'),
    'numeric profile email': ({ id }) => id('{"https://api.openai.com/profile":{"email":42}}'),
    'string auth': ({ id }) => id('{"https://api.openai.com/auth":"bad"}'),
    ...Object.fromEntries(['chatgpt_plan_type', 'chatgpt_user_id', 'user_id', 'chatgpt_account_id', 'chatgpt_account_is_fedramp'].map(key =>
      ['auth claim ' + key, (({ id }) => id(JSON.stringify({ 'https://api.openai.com/auth': { [key]: key.endsWith('fedramp') ? 'false' : 42 } }))) satisfies InvalidGrantBuilder])),
    'impossible date': ({ json }) => json({ last_refresh: '2026-02-31T00:00:00Z' }),
    'nonleap date': ({ json }) => json({ last_refresh: '2025-02-29T00:00:00Z' }),
    '24:00': ({ json }) => json({ last_refresh: '2026-01-01T24:00:00Z' }),
    'missing session timestamp': ({ json }) => json({ session: { workspaces: [] } }),
    'impossible session date': ({ session }) => session({ last_used_at: '2026-04-31T00:00:00Z' }),
    'invalid workspaces type': ({ session }) => session({ workspaces: {} }),
    ...Object.fromEntries(['account_id', 'name', 'image_url', 'kind', 'is_deactivated', 'is_fedramp_compliant_workspace', 'can_access_with_session'].map(key =>
      ['workspace ' + key, (({ workspace }) => workspace({ [key]: 42 })) satisfies InvalidGrantBuilder])),
    'invalid saved session ID': ({ json, good }) => json({ other_sessions: [{ ...good, tokens: { ...good.tokens, id_token: 'h.e30=.s' } }] }),
    'invalid saved session date': ({ json, good }) => json({ other_sessions: [{ ...good, last_refresh: '2026-02-31T00:00:00Z' }] }),
    'invalid saved workspace': ({ json, good }) => json({ other_sessions: [{ ...good, session: { last_used_at: '2024-02-29T00:00:00Z', workspaces: [{ account_id: 'saved', is_deactivated: 'false' }] } }] }),
    'invalid saved session list': ({ json }) => json({ other_sessions: {} }),
  }

  test.each(Object.keys(invalidReadGrants))('R2 invalid %s fails at admission and replacement before host writes', async name => {
    const admission = files(), invalid = invalidReadGrants[name]!(invalidGrantContext(admission.refreshed))
    writeFileSync(admission.host, invalid)
    const first = await expectRejection(admission.acquire())
    expect(String(first)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    expect(admission.events).toEqual(['read', 'release'])
    expect(readFileSync(admission.host, 'utf8') === invalid).toBe(true)
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
    session.activate(f.wizard)
    f.replace(f.auth(f.wizard), Buffer.from(invalidReadGrants[name]!(invalidGrantContext(f.refreshed))))
    refused(() => session.finish(f.wizard, () => true))
    refused(() => session.activate(f.bot))
    expect(f.events).not.toContain('write')
    expect(f.events).not.toContain('unlink')
    expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
    const error = await expectRejection(lease.finish(f.close)), reads = f.events.filter(e => e === 'read').length
    refused(() => lease.refreshScanInputs())
    expect(f.events.filter(e => e === 'read')).toHaveLength(reads)
    expect(f.events).not.toContain('release')
    expect(f.events).not.toContain('scan')
    assertNoLeak({ first, error, events: f.events })
  })

  test.each(['overflow root', 'overflow array', 'overflow saved session', 'overflow ID claims'])(
    'r5 S1 %s at observation and read-back prevents further use or release', async name => {
      for (const phase of ['observation', 'read-back']) {
        const f = files(), { login, lease } = await f.acquire()
        const invalid = invalidReadGrants[name]!(invalidGrantContext(f.refreshed))
        const session = login.start(f.volume, { ...f.io, sync(fd) {
          f.io.sync(fd)
          if (phase === 'read-back') writeFileSync(f.host, invalid)
        } })
        session.activate(f.wizard)
        f.replace(f.auth(f.wizard), phase === 'observation' ? Buffer.from(invalid) : f.bytes(f.refreshed))
        refused(() => phase === 'observation' ? session.observe(f.wizard) : session.finish(f.wizard, () => true))
        if (phase === 'observation') {
          expect(f.events).not.toContain('write')
          expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
        } else {
          expect(f.events).toContain('write')
          expect(readFileSync(f.host, 'utf8') === invalid).toBe(true)
        }
        const writes = f.events.filter(e => e === 'write').length
        refused(() => session.finish(f.wizard, () => true))
        refused(() => session.activate(f.bot))
        expect(f.events.filter(e => e === 'write')).toHaveLength(writes)
        expect(f.events).not.toContain('unlink')
        expect(statSync(f.host).ino).toBe(f.inode)
        const error = await expectRejection(lease.finish(f.close))
        expect(f.events).not.toContain('scan')
        expect(f.events).not.toContain('release')
        assertNoLeak({ error, events: f.events })
      }
    })
  test.each(['1.7976931348623157e308', '1e-400', '"1e400"', '"\\u0031e400"'])(
    'r5 S1 finite or quoted metadata %s persists exact bytes', async metadata => {
      const f = files(), extra = (token: string) => Buffer.from(JSON.stringify(grant(token)).replace(/}$/, ',"extra":' + metadata + '}'))
      writeFileSync(f.host, extra(f.original))
      const { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
      session.activate(f.wizard)
      expect(readFileSync(f.auth(f.wizard)).equals(extra(f.original))).toBe(true)
      f.replace(f.auth(f.wizard), extra(f.refreshed))
      session.observe(f.wizard)
      session.finish(f.wizard, () => true)
      expect(readFileSync(f.host).equals(extra(f.refreshed))).toBe(true)
      expect(statSync(f.host).ino).toBe(f.inode)
      session.activate(f.bot)
      expect(readFileSync(f.auth(f.bot)).equals(extra(f.refreshed))).toBe(true)
      session.finish(f.bot, () => true)
      session.seal()
      await lease.finish(f.close)
      expect(f.events.at(-1)).toBe('release')
      assertNoLeak(f.events)
    })

  test('R2 a real leap date, typed claims and saved workspace remain usable', async () => {
    const f = files(), good = grant(f.original)
    good.tokens.id_token = 'h.' + Buffer.from(JSON.stringify({ sub: f.original, email: 'synthetic@example.invalid',
      'https://api.openai.com/profile': { email: null }, 'https://api.openai.com/auth': { chatgpt_account_is_fedramp: false } })).toString('base64url') + '.' + fakeToken('', 'id-typed-g1z')
    const session = { last_used_at: '2024-02-29T23:59:59.123+05:30', workspaces: [{ account_id: 'workspace', name: null,
      image_url: 'https://example.invalid/image', kind: 'personal', is_deactivated: false, is_fedramp_compliant_workspace: false, can_access_with_session: null }] }
    const valid = { ...good, last_refresh: '2024-02-29T23:59:59-03:00', session, other_sessions: [{ ...good, session }] }
    writeFileSync(f.host, JSON.stringify(valid))
    const { login, lease } = await f.acquire(), active = login.start(f.volume, f.io)
    active.activate(f.bot)
    active.finish(f.bot, () => true)
    active.seal()
    await lease.finish(f.close)
    expect(f.events).not.toContain('write')
    expect(f.events.at(-1)).toBe('release')
    assertNoLeak(f.events)
  })

  test.each(['mount observation', 'pre-write conflict', 'post-sync read-back', 'post-retirement'] as const)(
    'rejected host grant at %s retains every sibling and blocks scan and release', async phase => {
      const f = files(), { login, lease } = await f.acquire()
      const rejected = grant(f.interim)
      rejected.tokens.refresh_token = fakeToken('', 'H3').slice(-3)
      const bytes = Buffer.from(JSON.stringify(rejected)), values = Object.values(rejected.tokens)
      const readBack = phase === 'post-sync read-back', retired = phase === 'post-retirement'
      const session = login.start(f.volume, { ...f.io, sync(fd) {
        f.io.sync(fd)
        if (readBack) writeFileSync(f.host, bytes)
      } })
      session.activate(f.bot)
      const path = f.auth(f.bot)
      f.replace(path, f.bytes(f.refreshed))
      session.observe(f.bot)
      const expected = [...Object.values(grant(f.original).tokens), ...Object.values(grant(f.refreshed).tokens), ...values]
      checkDistinct(expected)
      const finish = () => session.finish(f.bot, () => true)
      const close = async () => checkRefusal(await expectRejection(lease.finish({ ...f.close, async retire() {
        if (retired) writeFileSync(f.host, bytes)
        return f.close.retire()
      } })), CODEX_LOGIN_RECOVERY, values)
      if (retired) {
        finish()
        session.seal()
        await close()
      } else {
        if (!readBack) writeFileSync(f.host, bytes)
        refused(phase === 'mount observation' ? () => session.observe(CODEX_LOGIN_TARGET) : finish, CODEX_LOGIN_RECOVERY, values)
      }
      // A retry or another read of the same inode could hide a missed rejection callback.
      checkRetained(expected, [...f.known], login.secretValues())
      if (!retired) {
        refused(finish, CODEX_LOGIN_RECOVERY, values)
        await close()
      }
      const writes = readBack || retired ? ['write', 'write', 'truncate', 'sync'] : []
      expect(f.events.filter(e => e !== 'read')).toEqual([...writes, ...(retired ? ['unlink'] : []), 'retire'])
      expect(existsSync(path)).toBe(!retired)
      expect(readFileSync(f.host).equals(bytes)).toBe(true)
      expect(statSync(f.host).ino).toBe(f.inode)
      assertNoLeak(f.events)
    })

  test.each(['malformed', 'claims', 'date', 'workspace', 'permissions', 'replacement'] as const)(
    'R2 post-write read-back %s fault withholds cleanup and release', async fault => {
      const f = files(), { login, lease } = await f.acquire()
      const session = login.start(f.volume, { ...f.io, sync(fd) {
        f.io.sync(fd)
        if (fault === 'permissions') chmodSync(f.host, 0o644)
        else if (fault === 'replacement') f.replace(f.host, f.bytes(f.refreshed))
        else writeFileSync(f.host, fault === 'malformed' ? '{' : Buffer.from(invalidReadGrants[fault === 'claims' ? 'numeric email' : fault === 'date' ? 'impossible date' : 'workspace is_deactivated']!(invalidGrantContext(f.refreshed))))
      } })
      session.activate(f.bot)
      f.replace(f.auth(f.bot), f.bytes(f.refreshed))
      refused(() => session.finish(f.bot, () => true))
      expect(f.events).toContain('write')
      expect(f.events).not.toContain('unlink')
      expect(existsSync(f.auth(f.bot))).toBe(true)
      const error = await expectRejection(lease.finish(f.close))
      expect(f.events).not.toContain('scan')
      expect(f.events).not.toContain('release')
      assertNoLeak({ error, events: f.events })
    })

  const badGrantNames = Object.keys(invalidGrants)
  test.each(badGrantNames)('F1 admission rejects %s without exporting the input', async name => {
    const f = files(), text = invalidGrants[name]!(invalidGrantContext(f.refreshed))
    writeFileSync(f.host, text)
    const error = await expectRejection(f.acquire())
    expect(String(error)).toBe('Error: ' + CODEX_LOGIN_RECOVERY)
    expect(f.events.filter(e => e !== 'read')).toEqual(['release'])
    expect(readFileSync(f.host, 'utf8') === text).toBe(true)
    assertNoLeak({ error, events: f.events })
  })

  test.each(badGrantNames)('F1 replacement rejects %s with zero host writes and sticky failure', async name => {
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
    session.activate(f.wizard)
    f.replace(f.auth(f.wizard), Buffer.from(invalidGrants[name]!(invalidGrantContext(f.refreshed))))
    refused(() => session.finish(f.wizard, () => true))
    refused(() => session.activate(f.bot))
    expect(f.events).not.toContain('write')
    expect(f.events).not.toContain('unlink')
    expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
    expect(existsSync(f.auth(f.wizard))).toBe(true)
    const error = await expectRejection(lease.finish(f.close))
    expect(f.events).not.toContain('release')
    assertNoLeak({ error, events: f.events })
  })

  test.each(['mode', 'account changed', 'account dropped', 'owner changed', 'owner dropped'] as const)(
    'F1 refuses a %s between consumers before writing', async fault => {
      const f = files(), initial = { ...grant(f.original), tokens: { ...grant(f.original).tokens, account_id: 'account-A', login_owner_id: 'owner-A' } }
      writeFileSync(f.host, JSON.stringify(initial))
      const { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
      session.activate(f.wizard)
      session.finish(f.wizard, () => true)
      session.activate(f.bot)
      const next = { ...grant(f.refreshed), tokens: { ...grant(f.refreshed).tokens, account_id: 'account-A' as string | undefined, login_owner_id: 'owner-A' as string | undefined } }
      if (fault.startsWith('account')) next.tokens.account_id = fault.endsWith('dropped') ? undefined : 'account-B'
      if (fault.startsWith('owner')) next.tokens.login_owner_id = fault.endsWith('dropped') ? undefined : 'owner-B'
      f.replace(f.auth(f.bot), Buffer.from(JSON.stringify(fault === 'mode' ? { auth_mode: 'apikey', OPENAI_API_KEY: f.refreshed } : next)))
      refused(() => session.finish(f.bot, () => true))
      expect(f.events).not.toContain('write')
      expect(readFileSync(f.host, 'utf8') === JSON.stringify(initial)).toBe(true)
      const error = await expectRejection(lease.finish(f.close))
      expect(f.events).not.toContain('release')
      assertNoLeak({ error, events: f.events })
    })

  test.each(['managed', 'implicit managed', 'API key'] as const)('F1 accepts the complete %s variant and masks every secret', async mode => {
    const f = files(), full = grant(f.original)
    const json = mode === 'API key' ? { auth_mode: 'apikey', OPENAI_API_KEY: f.original } : mode === 'implicit managed' ? { ...full, auth_mode: undefined } : full
    writeFileSync(f.host, JSON.stringify(json))
    const { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
    session.activate(f.bot)
    session.finish(f.bot, () => true)
    session.seal()
    const expected = mode === 'API key' ? [f.original] : Object.values(full.tokens)
    expect(login.secretValues().length).toBe(expected.length)
    expect(expected.every(v => f.known.has(v) && login.secretValues().includes(v))).toBe(true)
    expect(f.events).not.toContain('write')
    await lease.finish(f.close)
    expect(f.events.at(-1)).toBe('release')
    assertNoLeak(f.events)
  })

  test.each(['observe', 'finish', 'reformatted', 'next access', 'next refresh', 'next ID'] as const)(
    'F2 refuses a superseded generation at %s and cannot cure it later', async at => {
      const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
      session.activate(f.wizard)
      f.replace(f.auth(f.wizard), f.bytes(f.interim))
      session.observe(f.wizard)
      session.observe(f.wizard) // repeating the current generation is legitimate
      let home = f.wizard
      if (at.startsWith('next')) {
        session.finish(home, () => true)
        home = f.bot
        session.activate(home)
        f.events.length = 0
      }
      const next = grant(at === 'reformatted' || !at.startsWith('next') ? f.original : f.refreshed)
      if (at === 'next access') next.tokens.access_token = f.original
      if (at === 'next refresh') next.tokens.refresh_token = grant(f.original).tokens.refresh_token
      if (at === 'next ID') next.tokens.id_token = grant(f.original).tokens.id_token
      f.replace(f.auth(home), Buffer.from(at === 'reformatted' ? JSON.stringify(next, null, 2) + '\n' : JSON.stringify(next)))
      const before = readFileSync(f.host)
      refused(() => at === 'observe' ? session.observe(home) : session.finish(home, () => true))
      f.replace(f.auth(home), f.bytes(f.refreshed))
      refused(() => session.finish(home, () => true))
      expect(readFileSync(f.host).equals(before)).toBe(true)
      expect(f.events).not.toContain('write')
      expect(existsSync(f.auth(home))).toBe(true)
      const error = await expectRejection(lease.finish(f.close))
      expect(f.events).not.toContain('release')
      const details = f.failures.takeDetails([...f.known])
      expect(details).toEqual(['first-failure: login=history'])
      assertNoLeak({ error, events: f.events, details })
    })

  test('F2 allows forward A to B to C and repeated observations without advancing history from the mount', async () => {
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
    session.activate(f.wizard)
    for (const token of [f.interim, f.interim, f.refreshed]) {
      f.replace(f.auth(f.wizard), f.bytes(token))
      session.observe(f.wizard)
      session.observe(CODEX_LOGIN_TARGET)
      lease.refreshScanInputs()
    }
    session.finish(f.wizard, () => true)
    session.activate(f.bot)
    session.observe(f.bot)
    session.finish(f.bot, () => true)
    session.seal()
    expect(readFileSync(f.host).equals(f.bytes(f.refreshed))).toBe(true)
    expect(f.events.filter(e => e === 'write')).toHaveLength(2)
    expect([f.original, f.interim, f.refreshed].flatMap(t => Object.values(grant(t).tokens)).every(t => login.secretValues().includes(t))).toBe(true)
    await lease.finish(f.close)
    assertNoLeak(f.events)
  })

  test.each(['before acknowledgement', 'after acknowledgement'] as const)('F3 a rename %s denies the held observation and all persistence', async when => {
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
    session.activate(f.wizard)
    f.replace(f.auth(f.wizard), f.bytes(f.interim))
    const error = await expectRejection(readObservedLogin(f.auth(f.wizard), async stamp => {
      if (when === 'before acknowledgement') f.replace(f.auth(f.wizard), f.bytes(f.refreshed))
      session.observe(f.wizard, stamp)
      if (when === 'after acknowledgement') f.replace(f.auth(f.wizard), f.bytes(f.refreshed))
    }))
    // The contained reader's owner poisons the lease after any rejected read.
    refused(login.fail)
    if (when === 'after acknowledgement') expect(Object.values(grant(f.interim).tokens).every(t => f.known.has(t))).toBe(true)
    refused(() => session.finish(f.wizard, () => true))
    expect(f.events).not.toContain('write')
    expect(f.events).not.toContain('unlink')
    expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
    assertNoLeak({ error, events: f.events })
    checkRefusal(await expectRejection(lease.finish(f.close)), CODEX_LOGIN_RECOVERY)
    expect(f.events).not.toContain('release')
  })

  test.each(['nested', 'equal', 'parent', 'default HOME', 'alias'] as const)('F8 live admission refuses %s overlap before config, lock or auth access', async shape => {
    const f = fixture(), repo = join(import.meta.dir, '..')
    const local = shape === 'nested' ? join(repo, 'tests', 'private-login') : shape === 'parent' ? join(repo, '..') : repo
    let env: Record<string, string> = { CODEX_HOME: local }
    if (shape === 'default HOME') env = { HOME: repo }
    if (shape === 'alias') {
      const alias = join(root(), 'checkout')
      symlinkSync(repo, alias)
      env = { CODEX_HOME: join(alias, 'tests', 'private-login') }
    }
    const error = await expectRejection(acquireCodexLogin({ env, uid: 1000, deps: f.deps }))
    expect(String(error)).toBe('Error: Codex login home must be separate from all build inputs.')
    expect(f.events).toEqual([])
    assertNoLeak(error)
  })

  // Execute the whole import-safe module. Only its native net imports and
  // volume-pin adapter are injected; no handler/bookkeeping/client is selected
  // or rewritten. Unprovided native fs bindings fail if accidentally reached.
  function inertBridge(pinVolume: () => object) {
    const pairs: { client: InertSocket; server: InertSocket }[] = []
    let accept!: (socket: InertSocket) => void
    const server = Object.assign(new EventEmitter(), {
      listen(_path: string, ready: () => void) { queueMicrotask(ready) },
      close(done: (error?: Error) => void) { queueMicrotask(done) },
    })
    function createConnection(_path: string) {
      const client = new InertSocket(), server = new InertSocket()
      client.peer = server
      server.peer = client
      pairs.push({ client, server })
      accept(server)
      return client
    }
    const source = readFileSync(new URL('../ci-live/lib/codex-login-bridge.ts', import.meta.url), 'utf8')
      .replace(/^import[\s\S]*?from '[^']+'\n/gm, '')
      .replace(/^export /gm, '').replaceAll('import.meta.main', 'false')
    const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(source)
    const injected = { constants, randomUUID, createConnection, join, resolve, CODEX_LOGIN_RECOVERY, CODEX_LOGIN_TARGET,
      readObservedLogin, TMPFS_MAGIC, volumePin: pinVolume,
      createServer(_options: unknown, callback: typeof accept) { accept = callback; return server },
      process: { getuid: () => 1234 },
    }
    const names = Object.keys(injected)
    const api = new Function(...names, js + '\npin = volumePin; return { serveCodexLogin, createLoginRequester, codexLoginPids };')(
      ...Object.values(injected)) as Pick<typeof import('../ci-live/lib/codex-login-bridge.ts'),
        'serveCodexLogin' | 'createLoginRequester' | 'codexLoginPids'>
    return { ...api, pairs, server, connect: createConnection }
  }

  class InertSocket extends EventEmitter {
    peer!: InertSocket
    destroyed = false
    closeHeld = false
    finishHeld = false
    closed = false
    readableEnded = false
    writableFinished = false
    encoded = false
    output: string[] = []
    rewrite?: (text: string) => string
    setEncoding(_encoding: string) { this.encoded = true; return this }
    setTimeout(_ms: number, callback?: () => void) { if (callback) this.on('timeout', callback); return this }
    write(text: string) {
      this.output.push(text)
      const sent = this.rewrite?.(text) ?? text
      queueMicrotask(() => {
        if (!this.destroyed && !this.peer.destroyed) this.peer.emit('data', this.peer.encoded ? sent : Buffer.from(sent))
      })
      return true
    }
    end(text?: string) {
      if (text) this.write(text)
      if (!this.finishHeld) this.writableFinished = true
      queueMicrotask(() => {
        if (this.destroyed || this.peer.destroyed) return
        this.peer.readableEnded = true
        this.peer.emit('end')
        if (this.peer.writableFinished) queueMicrotask(() => this.closePair())
      })
      return this
    }
    destroy() {
      if (this.destroyed) return this
      this.destroyed = this.peer.destroyed = true
      queueMicrotask(() => this.closePair())
      return this
    }
    closePair() {
      if (this.closeHeld || this.peer.closeHeld || this.closed) return
      this.closed = this.peer.closed = true
      this.emit('close')
      this.peer.emit('close')
    }
  }

  async function connectedBridge(fault?: string) {
    const f = files(), { login, lease } = await f.acquire(), clock = virtualClock(), bridgeRoot = '/tmp/inert-login'
    const volume = { ...f.volume, socket: 'inert-socket', dispose() {
        f.events.push('dispose')
        if (fault === 'dispose') throw new Error(f.original)
      },
      home(home: string) {
        if (fault === 'failed activation') throw new Error(f.original)
        return f.volume.home(home)
      },
    }
    const transport = inertBridge(() => volume)
    const control = { ...login, fail() { f.events.push('login.fail'); return login.fail() }, start(v: Parameters<typeof login.start>[0]) {
      return login.start(v, { ...f.io, sync(fd) {
        if (fault === 'failed finish') throw new Error(f.refreshed)
        f.io.sync(fd)
      } })
    } }
    const bridge = await transport.serveCodexLogin(control, bridgeRoot, {
      pids: async () => [41], cancelled: () => false, now: clock.now, sleep: clock.sleep,
      allowActivation: home => fault !== 'forbidden activation' && [f.wizard, f.bot].includes(home),
      onAbort(site) {
        f.events.push(site)
        f.failures.bridge(site)
        if (fault === 'throwing reporter') throw new Error(f.original)
      },
    })
    const request = transport.createLoginRequester()
    const tick = () => clock.fake.flush()
    const traffic = () => transport.pairs.flatMap(p => [p.client.output, p.server.output])
    return { ...f, ...transport, bridgeRoot, login, lease, bridge, request, tick, traffic }
  }

  function expectBridgeAbort(events: string[], site: string) {
    expect(events.filter(event => event.startsWith('bridge-'))).toEqual([site])
    expect(events.indexOf('login.fail')).toBeGreaterThan(events.indexOf(site))
    assertNoLeak(events)
  }

  test.each(['discovery-cancelled', 'discovery-timeout', 'discovery-error', 'start-refused', 'server-error'] as const)(
    'Codex bridge reports %s before rejecting startup', async fault => {
      const f = files(), { login, lease } = await f.acquire(), clock = virtualClock()
      const transport = inertBridge(() => ({ ...f.volume, socket: 'inert', dispose() {} }))
      if (fault === 'server-error') transport.server.listen = () => { transport.server.emit('error', new Error(f.original)) }
      const error = await expectRejection(transport.serveCodexLogin({
        ...login,
        start(volume) {
          if (fault === 'start-refused') throw new Error(f.original)
          return login.start(volume, f.io)
        },
        fail() { f.events.push('login.fail'); return login.fail() },
      }, '/tmp/inert-login', {
        async pids() {
          if (fault === 'discovery-error') throw new Error(f.original)
          return fault === 'discovery-timeout' ? [] : [41]
        },
        cancelled: () => fault === 'discovery-cancelled', now: clock.now, sleep: clock.sleep,
        onAbort: site => f.events.push(site),
      }))
      checkRefusal(error, CODEX_LOGIN_RECOVERY)
      checkRefusal(await expectRejection(lease.finish(f.close)), CODEX_LOGIN_RECOVERY)
      expectBridgeAbort(f.events, 'bridge-' + fault)
    })

  test.each([
    ['invalid request', 'request-invalid'], ['throwing reporter', 'request-invalid'], ['oversize', 'request-oversize'],
    ['late request', 'request-closed'], ['client fail', 'client-fail'], ['missing finish', 'finish-missing'],
    ['seal while active', 'seal-refused'], ['socket error', 'socket-error'], ['timeout', 'socket-timeout'],
    ['server error', 'server-error'], ['close error', 'server-close'], ['repeat close', 'close-repeat'],
    ['dispose', 'volume-dispose'],
  ] as const)('Codex bridge reports %s once despite cascading closes', async (fault, reason) => {
    const f = await connectedBridge(fault)
    if (fault === 'missing finish' || fault === 'seal while active') {
      await f.request(f.bridgeRoot, 'activate', f.wizard)
      if (fault === 'missing finish') f.pairs[0]!.client.end()
      else checkRefusal(await expectRejection(f.request(f.bridgeRoot, 'seal', f.bridgeRoot)), CODEX_LOGIN_RECOVERY)
    } else if (fault === 'server error') f.server.emit('error', new Error(f.original))
    else if (['late request', 'close error', 'repeat close', 'dispose'].includes(fault)) {
      await f.request(f.bridgeRoot, 'seal', f.bridgeRoot)
      if (fault === 'late request') f.connect('inert').end('seal\n' + f.bridgeRoot)
      if (fault === 'close error') f.server.close = done => done(new Error(f.original))
      if (fault === 'repeat close') await f.bridge.close()
    } else {
      const client = f.connect('inert')
      if (fault === 'socket error') client.peer.emit('error', new Error(f.original))
      else if (fault === 'timeout') client.peer.emit('timeout')
      else if (fault === 'client fail') client.end('fail\n' + f.wizard)
      else client.end(fault === 'oversize' ? 'x'.repeat(4097) : 'activate\n' + f.original + '\n')
    }
    await f.tick()
    checkRefusal(await expectRejection(f.bridge.close()), CODEX_LOGIN_RECOVERY)
    await f.tick()
    checkRefusal(await expectRejection(f.lease.finish(f.close)), CODEX_LOGIN_RECOVERY)
    expect(f.events).not.toContain('release')
    expectBridgeAbort(f.events, 'bridge-' + reason)
  })

  test('a completed seal does not remain open traffic while its socket close event is pending', async () => {
    const f = await connectedBridge()
    const seal = f.request(f.bridgeRoot, 'seal', f.bridgeRoot)
    const socket = f.pairs[0]!.server
    socket.closeHeld = true
    await seal
    expect(socket.readableEnded).toBe(true)
    expect(socket.writableFinished).toBe(true)
    expect(socket.closed).toBe(false)
    const error = await f.bridge.close().then(() => null, error => error)
    // Deliver the delayed close before checking lease release or failure.
    socket.closeHeld = false
    socket.closePair()
    expect(socket.destroyed).toBe(true)
    expect(error).toBeNull()
    await f.lease.finish(f.close)
    expect(f.events.filter(event => event === 'dispose' || event === 'release')).toEqual(['dispose', 'release'])
    expect(f.bridge.handoffs!()).toEqual({ active: undefined, finished: [] })
    assertNoLeak({ error, events: f.events, traffic: f.traffic() })
  })

  test.each(['mid-request', 'unfinished activation'] as const)('bridge close still aborts a connection with %s', async kind => {
    const f = await connectedBridge()
    if (kind === 'unfinished activation') await f.request(f.bridgeRoot, 'activate', f.wizard)
    else {
      f.connect('inert-socket').write('observe\n')
      await f.tick()
      // A different connection can seal; the partial request must still fail close.
      await f.request(f.bridgeRoot, 'seal', f.bridgeRoot)
    }
    checkRefusal(await expectRejection(f.bridge.close()), CODEX_LOGIN_RECOVERY)
    await f.tick()
    refused(() => f.bridge.handoffs!())
    checkRefusal(await expectRejection(f.lease.finish(f.close)), CODEX_LOGIN_RECOVERY)
    expect(f.events).not.toContain('release')
    expect(f.pairs.every(pair => pair.server.closed || pair.server.destroyed)).toBe(true)
    expectBridgeAbort(f.events, kind === 'mid-request' ? 'bridge-close-incomplete' : 'bridge-close-unsealed')
    assertNoLeak({ events: f.events, traffic: f.traffic() })
  })

  test('bridge close still aborts before the seal reply finishes', async () => {
    const f = await connectedBridge()
    const seal = f.request(f.bridgeRoot, 'seal', f.bridgeRoot)
    const socket = f.pairs[0]!.server
    socket.closeHeld = socket.finishHeld = true
    await seal
    expect(socket.readableEnded).toBe(true)
    expect(socket.writableFinished).toBe(false)
    checkRefusal(await expectRejection(f.bridge.close()), CODEX_LOGIN_RECOVERY)
    socket.closeHeld = false
    socket.closePair()
    refused(() => f.bridge.handoffs!())
    checkRefusal(await expectRejection(f.lease.finish(f.close)), CODEX_LOGIN_RECOVERY)
    expect(f.events).not.toContain('release')
    assertNoLeak({ events: f.events, traffic: f.traffic() })
  })

  test.each(['claude', 'codex'] as const)('T3 public bridge records the complete %s wizard-to-Bot history', async agent => {
    const f = await connectedBridge()
    expect(f.bridge.handoffs!()).toEqual({ active: undefined, finished: [] })
    expect(existsSync(f.auth(f.wizard)) || existsSync(f.auth(f.bot))).toBe(false)
    if (agent === 'codex') {
      await f.request(f.bridgeRoot, 'activate', f.wizard)
      const snapshot = f.bridge.handoffs!()
      expect(snapshot).toEqual({ active: f.wizard, finished: [] })
      f.replace(f.auth(f.wizard), f.bytes(f.interim))
      await f.request(f.bridgeRoot, 'observe', f.wizard) // requester computes the actual observation stamp
      expect(Object.values(grant(f.interim).tokens).every(t => f.login.secretValues().includes(t))).toBe(true)
      await f.request(f.bridgeRoot, 'finish', f.wizard, () => true)
      expect(f.bridge.handoffs!()).toEqual({ active: undefined, finished: [f.wizard] })
      expect(snapshot).toEqual({ active: f.wizard, finished: [] }) // snapshots are independent
      expect(existsSync(f.auth(f.wizard))).toBe(false)
    }
    await f.request(f.bridgeRoot, 'activate', f.bot)
    expect(f.bridge.handoffs!()).toEqual({ active: f.bot, finished: agent === 'codex' ? [f.wizard] : [] })
    expect(existsSync(f.auth(f.wizard))).toBe(false) // Claude wizard never receives a login
    expect(readFileSync(f.auth(f.bot)).equals(f.bytes(agent === 'codex' ? f.interim : f.original))).toBe(true)
    f.replace(f.auth(f.bot), f.bytes(f.refreshed))
    await f.request(f.bridgeRoot, 'finish', f.bot, () => true)
    const finished = agent === 'codex' ? [f.wizard, f.bot] : [f.bot]
    expect(f.bridge.handoffs!()).toEqual({ active: undefined, finished })
    const snapshot = f.bridge.handoffs!()
    ;(snapshot.finished as string[]).length = 0
    expect(f.bridge.handoffs!()).toEqual({ active: undefined, finished })
    expect(existsSync(f.auth(f.bot))).toBe(false)
    expect(readFileSync(f.host).equals(f.bytes(f.refreshed))).toBe(true)
    expect(statSync(f.host).ino).toBe(f.inode)
    await f.request(f.bridgeRoot, 'seal', f.bridgeRoot)
    await f.tick()
    await f.bridge.close()
    await f.lease.finish(f.close)
    expect(f.events.filter(e => e === 'dispose' || e === 'release')).toEqual(['dispose', 'release'])
    assertNoLeak({ traffic: f.traffic(), events: f.events, handoffs: f.bridge.handoffs!() })
  })

  test.each(['failed activation', 'forbidden activation', 'failed finish', 'dropped connection', 'mismatched stamp',
    'foreign finish', 'replayed finish', 'wrong activation', 'wrong home', 'missing stop', 'unconfirmed stop',
    'unfinished close'] as const)('T3 public bridge refuses %s and grants no later history, admission or unlock', async fault => {
    const f = await connectedBridge(fault), errors: unknown[] = []
    if (fault === 'failed activation' || fault === 'forbidden activation') {
      errors.push(await expectRejection(f.request(f.bridgeRoot, 'activate', f.wizard)))
    } else {
      await f.request(f.bridgeRoot, 'activate', f.wizard)
      const owner = f.pairs[0]!.client, id = f.pairs[0]!.server.output[0]!.trim()
      f.replace(f.auth(f.wizard), f.bytes(f.refreshed))
      if (fault === 'dropped connection') owner.destroy()
      else if (fault === 'unfinished close') errors.push(await expectRejection(f.bridge.close()))
      else if (fault === 'mismatched stamp') {
        errors.push(await expectRejection(f.request(f.bridgeRoot, 'observe', f.wizard, undefined, '0:0:0:0:0')))
      } else if (fault === 'foreign finish') {
        const foreign = f.createLoginRequester()
        errors.push(await expectRejection(foreign(f.bridgeRoot, 'finish', f.wizard, () => true)))
        // The public foreign requester has no owner. A forged wire finish must
        // also poison the bridge, even if it copied the real activation ID.
        f.connect('inert-socket').end(['finish', f.wizard, 'stopped', id].join('\n'))
      } else if (fault === 'replayed finish') {
        // A fresh activation of this same home has a distinct owner ID.
        // Replaying the previous ID cannot finish the new active home.
        f.replace(f.auth(f.wizard), f.bytes(f.original))
        await f.request(f.bridgeRoot, 'finish', f.wizard, () => true)
        await f.request(f.bridgeRoot, 'activate', f.wizard)
        const next = f.pairs.at(-1)!
        const currentId = next.server.output[0]!.trim()
        expect(currentId === id).toBe(false)
        next.client.rewrite = text => text.replace(currentId, id)
        errors.push(await expectRejection(f.request(f.bridgeRoot, 'finish', f.wizard, () => true)))
      } else if (fault === 'wrong activation' || fault === 'missing stop') {
        owner.rewrite = text => fault === 'wrong activation' ? text.replace(id, randomUUID()) : text.replace('stopped', '')
        errors.push(await expectRejection(f.request(f.bridgeRoot, 'finish', f.wizard, () => true)))
      } else {
        errors.push(await expectRejection(f.request(f.bridgeRoot, 'finish', fault === 'wrong home' ? f.bot : f.wizard,
          () => fault !== 'unconfirmed stop')))
      }
      await f.tick()
    }
    refused(() => f.bridge.handoffs!())
    errors.push(await expectRejection(f.request(f.bridgeRoot, 'activate', f.bot)))
    errors.push(await expectRejection(f.bridge.close()))
    errors.push(await expectRejection(f.lease.finish(f.close)))
    expect(existsSync(f.auth(f.bot))).toBe(false)
    expect(f.events).not.toContain('release')
    if (fault !== 'failed finish') {
      expect(f.events).not.toContain('write')
      expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
    }
    expect(errors.every(e => String(e) === 'Error: ' + CODEX_LOGIN_RECOVERY)).toBe(true)
    const reason = {
      'failed activation': 'activate-refused', 'forbidden activation': 'activate-denied', 'failed finish': 'finish-refused',
      'dropped connection': 'unclean-close', 'mismatched stamp': 'observe-refused', 'foreign finish': 'finish-refused',
      'replayed finish': 'finish-refused', 'wrong activation': 'finish-refused', 'wrong home': 'unclean-close',
      'missing stop': 'finish-not-stopped', 'unconfirmed stop': 'unclean-close', 'unfinished close': 'close-unsealed',
    }[fault]
    expectBridgeAbort(f.events, 'bridge-' + reason)
    const details = f.failures.takeDetails([...f.known])
    if (fault === 'forbidden activation') expect(details).toEqual(['first-failure: bridge=bridge-activate-denied'])
    assertNoLeak({ errors, events: f.events, traffic: f.traffic(), details })
  })

  test('T3 the public PID filter accepts only own numeric UID and exact bun command rows', () => {
    const bridge = inertBridge(() => { throw new Error('no volume expected') })
    const rows = ['41 1234 bun', ' 42 1234 bun  ', '43 1235 bun', '44 1234 bun-worker',
      '45 1234 /usr/bin/bun', '46 1234 bun argument', '47 user bun', 'header UID CMD', '48 1234 codex', '49 1234 bun\textra']
    const result = bridge.codexLoginPids(rows.join('\n'))
    expect(result).toEqual([41, 42])
    assertNoLeak(result)
  })

  test('private rename is collected before retirement, persisted in place and handed on after a test failure', async () => {
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
    const path = f.auth(f.wizard)
    session.activate(f.wizard)
    expect(existsSync(f.auth(f.bot))).toBe(false)
    const first = statSync(path)
    expect(first.ino).not.toBe(f.inode)
    expect(first.nlink).toBe(1)
    expect(first.mode & 0o7777).toBe(0o600)
    expect(first.uid).toBe(process.getuid!())
    expect(readFileSync(path).equals(f.bytes(f.original))).toBe(true)
    f.replace(path, f.bytes(f.interim))
    expect(statSync(path).ino).not.toBe(first.ino)
    lease.refreshScanInputs()
    expect(f.known.has(f.interim)).toBe(true)
    expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
    f.replace(path, f.bytes(f.refreshed))
    const scenario = async () => {
      try { throw new Error('scenario failed') }
      finally { session.finish(f.wizard, () => { f.events.push('stopped'); return true }) }
    }
    const error = await expectRejection(scenario())
    assertNoLeak(error)
    expect(String(error)).toContain('scenario failed')
    expect(existsSync(path)).toBe(false)
    expect(statSync(f.host).ino).toBe(f.inode)
    expect(readFileSync(f.host).equals(f.bytes(f.refreshed))).toBe(true)
    session.activate(f.bot)
    expect(readFileSync(f.auth(f.bot)).equals(f.bytes(f.refreshed))).toBe(true)
    session.finish(f.bot, () => true)
    session.seal()
    expect(existsSync(f.auth(f.bot))).toBe(false)
    expect(f.events.filter(e => e !== 'read')).toEqual(['stopped', 'write', 'write', 'truncate', 'sync', 'unlink', 'unlink'])
    await lease.finish(f.close)
    expect(f.events.slice(-4)).toEqual(['retire', 'read', 'scan', 'release'])
    const reads = f.events.length
    for (const token of [f.original, f.interim, f.refreshed]) {
      expect(f.known.has(token) && login.secretValues().includes(token)).toBe(true)
    }
    for (const action of [login.collect, login.postcheck, () => lease.refreshScanInputs(), () => session.activate(f.wizard)]) {
      refused(action, 'Codex login lease has been released')
    }
    expect(f.events).toHaveLength(reads)
    assertNoLeak({ calls: f.events, lease: JSON.stringify(lease) })
  })

  test.each(['edit', 'whitespace', 'inode', 'dev', 'resolve', 'host mode', 'host link', 'host hardlink', 'private mode',
    'private symlink', 'private hardlink', 'invalid', 'no stop', 'stop threw', 'overlap', 'early seal', 'second session'] as const)(
    'a %s conflict cannot write, discard the private login, start another consumer or unlock', async fault => {
      const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io)
      const path = f.auth(f.wizard)
      session.activate(f.wizard)
      f.replace(path, f.bytes(f.refreshed))
      if (fault === 'edit') writeFileSync(f.host, f.bytes(f.interim))
      if (fault === 'whitespace') writeFileSync(f.host, Buffer.concat([f.bytes(f.original), Buffer.of(32)]))
      if (fault === 'inode') f.replace(f.host, f.bytes(f.original))
      if (fault === 'dev') f.deps.readLogin = path => {
        const r = readCodexLogin(path)
        return { ...r, bytes: r.bytes, json: r.json, identity: { ...r.identity, dev: r.identity.dev + 1 } }
      }
      if (fault === 'resolve') f.deps.resolveLogin = () => f.host + '.other'
      if (fault === 'host mode') chmodSync(f.host, 0o644)
      if (fault === 'host link') { renameSync(f.host, f.host + '.old'); symlinkSync(f.host + '.old', f.host) }
      if (fault === 'host hardlink') linkSync(f.host, f.host + '.other')
      if (fault === 'private mode') chmodSync(path, 0o644)
      if (fault === 'private symlink') { unlinkSync(path); symlinkSync(f.host, path) }
      if (fault === 'private hardlink') linkSync(path, path + '.other')
      if (fault === 'invalid') writeFileSync(path, f.refreshed)
      const before = readFileSync(f.host), inode = statSync(f.host).ino
      if (fault === 'overlap') refused(() => session.activate(f.bot))
      else if (fault === 'early seal') refused(session.seal)
      else if (fault === 'second session') refused(() => login.start(f.volume))
      else refused(() => session.finish(f.wizard, () => {
        if (fault === 'stop threw') throw new Error(f.refreshed)
        return fault !== 'no stop'
      }))
      expect(readFileSync(f.host).equals(before)).toBe(true)
      expect(statSync(f.host).ino).toBe(inode)
      expect(existsSync(path)).toBe(true)
      refused(() => session.finish(f.wizard, () => true))
      refused(() => session.activate(f.bot))
      expect(existsSync(f.auth(f.bot))).toBe(false)
      const error = await expectRejection(lease.finish(f.close))
      const details = f.failures.takeDetails([...f.known])
      if (fault === 'inode') expect(details).toEqual(['first-failure: login=host-identity-or-bytes'])
      assertNoLeak({ error, events: f.events, details })
      expect(f.events.filter(e => e !== 'read')).toEqual(['retire'])
    })

  test.each(['stale mount', 'changed host path'] as const)('a %s cannot authorize an in-place write', async fault => {
    const f = files(), { login, lease } = await f.acquire()
    // A file bind can continue to expose the old inode after a host rename.
    const mount = join(f.dir, 'mounted')
    const session = login.start(f.volume, f.io)
    session.activate(f.bot)
    f.replace(f.auth(f.bot), f.bytes(f.refreshed))
    if (fault === 'stale mount') f.replace(mount, f.bytes(f.original))
    else {
      renameSync(f.host, mount)
      f.replace(f.host, f.bytes(f.original))
    }
    f.volume.mount = mount
    refused(() => session.finish(f.bot, () => true))
    expect(f.events).not.toContain('write')
    expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
    expect(readFileSync(mount).equals(f.bytes(f.original))).toBe(true)
    const error = await expectRejection(lease.finish(f.close))
    assertNoLeak({ error, events: f.events })
    expect(f.events).not.toContain('release')
  })

  test.each(['interrupted', 'zero', 'truncate', 'sync', 'read-back', 'unlink', 'still present'] as const)(
    '%s failure is terminal even when later retirement succeeds', async fault => {
      const f = files(), { login, lease } = await f.acquire()
      const fail = () => { throw new Error(f.refreshed, { cause: f.original }) }
      const session = login.start(f.volume, {
        ...f.io,
        write(fd, bytes, offset, length, position) {
          if (fstatSync(fd).ino === f.inode && offset > 0) {
            if (fault === 'interrupted') fail()
            if (fault === 'zero') return 0
          }
          return f.io.write(fd, bytes, offset, length, position)
        },
        truncate(fd, length) { if (fault === 'truncate') fail(); f.io.truncate(fd, length) },
        sync(fd) {
          if (fault === 'sync') fail()
          f.io.sync(fd)
          if (fault === 'read-back') writeFileSync(f.host, f.bytes(f.interim))
        },
        unlink(path) {
          if (fault === 'unlink') fail()
          if (fault !== 'still present') f.io.unlink(path)
        },
      })
      session.activate(f.wizard)
      f.replace(f.auth(f.wizard), f.bytes(f.refreshed))
      refused(() => session.finish(f.wizard, () => true))
      expect(f.events).toContain('write')
      expect(f.known.has(f.refreshed)).toBe(true)
      expect(statSync(f.host).ino).toBe(f.inode)
      expect(existsSync(f.auth(f.wizard))).toBe(true)
      refused(() => session.activate(f.bot))
      const error = await expectRejection(lease.finish(f.close))
      assertNoLeak({ error, events: f.events })
      expect(f.events.at(-1)).toBe('retire')
      expect(f.events).not.toContain('release')
    })

  test.each(['contents', 'replacement', 'permissions', 'link', 'missing', 'path'] as const)(
    'host %s changed during retirement prevents scan and release even after a verified write', async fault => {
      const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume)
      session.activate(f.bot)
      f.replace(f.auth(f.bot), f.bytes(f.refreshed))
      session.finish(f.bot, () => true)
      session.seal()
      const error = await expectRejection(lease.finish({ ...f.close, async retire() {
        if (fault === 'contents') writeFileSync(f.host, f.bytes(f.original))
        if (fault === 'replacement') f.replace(f.host, f.bytes(f.refreshed))
        if (fault === 'permissions') chmodSync(f.host, 0o644)
        if (fault === 'link') linkSync(f.host, f.host + '.other')
        if (fault === 'missing') unlinkSync(f.host)
        if (fault === 'path') f.deps.resolveLogin = () => f.host + '.other'
        return true
      } }))
      assertNoLeak({ error, events: f.events })
      checkRefusal(error, CODEX_LOGIN_RECOVERY)
      expect(f.events).not.toContain('scan')
      expect(f.events).not.toContain('release')
      refused(() => login.start(f.volume))
    })

  test.each(['known file', 'known empty directory', 'token file', 'token empty directory', 'known root', 'extra source',
    'symlink', 'directory symlink', 'root symlink', 'hardlink'] as const)('R5 output scan refuses %s without reading or echoing the path', async fault => {
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io), dir = root()
    session.activate(f.bot)
    session.finish(f.bot, () => true)
    session.seal()
    const token = fault.startsWith('token') ? fakeToken(BOT_TOKEN_PREFIX, 'name') : f.original
    let output = dir
    const path = join(dir, fault.startsWith('known') || fault.startsWith('token') ? token : 'entry')
    if (fault.includes('empty directory')) mkdirSync(path)
    else if (fault.endsWith('file')) writeFileSync(path, 'safe')
    if (fault === 'known root') { output = join(dir, token); mkdirSync(output) }
    if (fault === 'symlink') symlinkSync(f.host, path)
    if (fault === 'directory symlink') symlinkSync(f.dir, path)
    if (fault === 'root symlink') { output = join(dir, 'alias'); symlinkSync(f.dir, output) }
    if (fault === 'hardlink') linkSync(f.host, path)
    let reads = 0
    const scan = scanOutputs([output], fault === 'extra source' ? [{ source: token, text: 'safe' }] : [], login.secretValues(),
      { ...nodeScanFs, readFile(path) { reads++; return nodeScanFs.readFile(path) } })
    expect(reads).toBe(0)
    expect(scan.total).toBeGreaterThan(0)
    expect(scan.refusal).toBe(['symlink', 'directory symlink', 'root symlink', 'hardlink'].includes(fault)
      ? 'Unsafe or unreadable output entry' : 'Credential in output name')
    const error = await expectRejection(lease.finish({ ...f.close, scan: async () => scan.total === 0 }))
    expect(f.events).not.toContain('release')
    expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
    assertNoLeak({ scan, lines: describeScan(scan), error, events: f.events })
  })

  test('R5 a link planted between enumeration and read refuses without reading its target', () => {
    const dir = root(), target = join(root(), 'private'), entry = join(dir, 'safe.log')
    writeFileSync(target, fakeToken('', 'must-stay-private'))
    writeFileSync(entry, 'safe')
    let attempted = 0
    const report = scanOutputs([dir], [], [], { ...nodeScanFs,
      listFiles(path, checkName) {
        const files = nodeScanFs.listFiles(path, checkName)
        unlinkSync(entry)
        symlinkSync(target, entry)
        return files
      },
      readFile(path) { attempted++; return nodeScanFs.readFile(path) },
    })
    expect(attempted).toBe(1)
    expect(report).toEqual({ counts: [], total: 1, refusal: 'Unsafe or unreadable output entry' })
    assertNoLeak({ report, lines: describeScan(report) })
  })

  function rawName(dir: string, name: number[]) {
    return Buffer.concat([Buffer.from(dir + '/'), Buffer.from(name)])
  }
  function rawTwins(dir: string, secret: string) {
    const hidden = rawName(dir, [0x70, 0xff]), visible = rawName(dir, [0x70, 0xef, 0xbf, 0xbd])
    writeFileSync(hidden, secret, { mode: 0o600 })
    writeFileSync(visible, 'clean', { mode: 0o600 })
    const names = readdirSync(dir, { encoding: 'buffer' }).map(n => n.toString('hex'))
    expect(names).toContain('70ff')
    expect(names).toContain('70efbfbd')
  }
  test.each(['before publication', 'after publication', 'after release'] as const)(
    'r5 F3 raw-name twins refuse %s without reading or revealing either name', async phase => {
      const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io), dir = root()
      session.activate(f.bot)
      session.finish(f.bot, () => true)
      session.seal()
      let writes = 0, reads = 0
      const reports: ReturnType<typeof scanOutputs>[] = []
      const clean = () => {
        const report = scanOutputs([dir], [], login.secretValues(), { ...nodeScanFs,
          readFile(path) { reads++; return nodeScanFs.readFile(path) } })
        reports.push(report)
        return report.total === 0
      }
      const copies = guidedLogCopies({ dir, write(name, text) {
        writes++
        writeFileSync(join(dir, name), text)
        if (phase === 'after publication') rawTwins(dir, f.refreshed)
      } }, () => login.secretValues())
      copies.sink.write('safe.log', 'ordinary output')
      if (phase === 'before publication') rawTwins(dir, f.refreshed)
      const result = await lease.finish({ ...f.close, scan: async () => {
        if (!clean()) return false
        copies.publish()
        return clean()
      } }).then(() => null, error => error)
      if (phase === 'after release') {
        expect(result).toBeNull()
        expect(f.events.at(-1)).toBe('release')
        const priorReads = reads, loginReads = f.events.filter(e => e === 'read').length
        rawTwins(dir, f.refreshed)
        expect(clean()).toBe(false)
        expect(reads).toBe(priorReads)
        expect(f.events.filter(e => e === 'read')).toHaveLength(loginReads)
      } else {
        checkRefusal(result, CODEX_LOGIN_RECOVERY)
        expect(f.events).not.toContain('release')
        expect(reads).toBe(0)
      }
      expect(writes).toBe(phase === 'before publication' ? 0 : 1)
      expect(reports.at(-1)).toEqual({ counts: [], total: 1, refusal: 'Unsafe or unreadable output entry' })
      refused(() => scanGuidedFiles(dir, new Set(), login.secretValues()), 'Unsafe or unreadable output entry')
      expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
      assertNoLeak({ result, reports, events: f.events })
    })
  test.each(['malformed only', 'replacement character', 'leading BOM'] as const)(
    'r5 F3 live and Guided scans preserve %s names', kind => {
      const dir = root(), secret = fakeToken('', 'raw-name-g2z')
      const bytes = kind === 'malformed only' ? [0x70, 0xff] : kind === 'leading BOM' ? [0xef, 0xbb, 0xbf, 0x70] : [0x70, 0xef, 0xbf, 0xbd]
      const path = rawName(dir, bytes)
      writeFileSync(path, secret, { mode: 0o600 })
      expect(readdirSync(dir, { encoding: 'buffer' }).map(n => n.toString('hex'))).toEqual([Buffer.from(bytes).toString('hex')])
      const live = scanOutputs([dir], [], [secret])
      if (kind === 'malformed only') {
        expect(live.refusal).toBe('Unsafe or unreadable output entry')
        refused(() => scanGuidedFiles(dir, new Set(), [secret]), 'Unsafe or unreadable output entry')
      } else {
        expect(live.refusal).toBeUndefined()
        expect(live.counts.map(c => c.source)).toEqual([path.toString('utf8')])
        expect(live.total).toBeGreaterThan(0)
        expect(scanGuidedFiles(dir, new Set(), [secret])).toEqual({ complete: true, sources: 1, violations: 1 })
        writeFileSync(path, 'clean')
        expect(scanOutputs([dir], [], [secret]).total).toBe(0)
        expect(scanGuidedFiles(dir, new Set(), [secret])).toEqual({ complete: true, sources: 1, violations: 0 })
      }
      assertNoLeak({ live, lines: describeScan(live) })
    })

  test.each(['symlink', 'hardlink', 'directory', 'wrong owner', 'invalid UTF-8', 'over 1 MiB'] as const)(
    'model config refuses %s before any login read or lock', async kind => {
      const f = files(), config = join(f.dir, 'config.toml'), clean = join(f.dir, 'clean')
      renameSync(config, clean)
      if (kind === 'symlink') symlinkSync(f.host, config)
      if (kind === 'hardlink') linkSync(f.host, config)
      if (kind === 'directory') mkdirSync(config)
      if (kind === 'wrong owner') {
        writeFileSync(config, readFileSync(clean))
        const read = f.deps.readConfig, uid = process.getuid!()
        f.deps.readConfig = path => {
          const owner = spyOn(process, 'getuid').mockReturnValue(uid + 1)
          try { return read(path) } finally { owner.mockRestore() }
        }
      }
      if (kind === 'invalid UTF-8') writeFileSync(config, Buffer.concat([readFileSync(clean), Buffer.of(32, 35, 255)]))
      if (kind === 'over 1 MiB') writeFileSync(config, readFileSync(clean, 'utf8').padEnd(1024 * 1024 + 1))
      f.deps.openLock = () => { f.events.push('lock'); throw new Error() }
      let error: unknown, admission!: ReturnType<typeof f.acquire>
      const reads = observeReads(clean, () => {
        try { f.deps.readConfig(config) } catch (e) { error = e }
        // Admission's build guard would refuse the linked login first.
        // Use a second hard link so the config reader is reached there too.
        if (kind === 'hardlink') { unlinkSync(config); linkSync(clean, config) }
        // The entire pre-lock path runs synchronously before the first await.
        admission = f.acquire()
      })
      checkRefusal(await expectRejection(admission), CODEX_CONFIG_UNAVAILABLE)
      checkRefusal(error, CODEX_CONFIG_UNAVAILABLE)
      // Invalid encoding is detectable only after reading the config itself.
      if (kind === 'invalid UTF-8') expect(reads).toBeGreaterThan(0)
      else expect(reads).toBe(0)
      expect(f.events).toEqual([])
    })

  test.each(['exactly 1 MiB', 'parent alias'])('model config accepts %s through live admission', async kind => {
    const f = files(), config = join(f.dir, 'config.toml')
    let home = f.dir
    if (kind === 'parent alias') { home = join(root(), 'legacy'); symlinkSync(f.dir, home) }
    else writeFileSync(config, readFileSync(config, 'utf8').padEnd(1024 * 1024))
    const admitted = await f.acquire(home).catch((error: unknown) => { assertNoLeak(error); return null })
    expect(admitted).not.toBeNull()
    const { login, lease } = admitted!
    expect(login.model).toBe('model-under-test')
    expect(login.hostConfigKeys).toBe(encodeCodexHostConfigKeys([['model']]))
    await lease.finish(f.close)
    expect(f.events.at(-1)).toBe('release')
    assertNoLeak({ login, events: f.events })
  })

  test.each(['symlink', 'hardlink'] as const)('r5 F4 late host readers refuse a successor login %s', async kind => {
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io), dir = root()
    session.activate(f.bot)
    session.finish(f.bot, () => true)
    session.seal()
    await lease.finish(f.close)
    writeFileSync(f.host, f.bytes(f.refreshed))
    const loginReads = f.events.filter(e => e === 'read').length
    const path = join(dir, 'entry'), errors: unknown[] = [], warnings: string[] = []
    const clean = join(dir, 'clean')
    writeFileSync(clean, 'ordinary host file')
    if (kind === 'symlink') symlinkSync(f.host, path)
    else linkSync(f.host, path)
    const reads = observeReads(clean, () => {
      for (const read of [() => readHostFile(path), () => nodeSecureFs.readFile(path), () => nodeLockDeps.read(path),
        () => RunLock.acquire(path, 'synthetic', nodeLockDeps, line => warnings.push(line)), () => nodeScanFs.readFile(path)]) {
        let error: unknown
        try { read() } catch (e) { error = e }
        errors.push(error)
      }
    })
    errors.forEach((error, i) => checkRefusal(error, i < 4 ? UNSAFE_HOST_FILE : 'Guided Setup evidence file unavailable or invalid'))
    expect(reads).toBe(0)
    expect(warnings).toEqual([])
    expect(readFileSync(f.host).equals(f.bytes(f.refreshed))).toBe(true)
    expect(existsSync(path)).toBe(true)
    expect(f.events.filter(e => e === 'read')).toHaveLength(loginReads)
    expect(f.events.filter(e => e === 'release')).toHaveLength(1)
    assertNoLeak({ warnings, events: f.events })
  })
  test('r5 F4 optional absent and ordinary legacy-directory aliases remain readable', () => {
    const dir = root(), legacy = join(root(), 'legacy'), file = join(dir, 'entry')
    symlinkSync(dir, legacy)
    expect(readHostFile(join(legacy, 'missing'))).toBeNull()
    writeFileSync(file, 'ordinary host config', { mode: 0o600 })
    const result = [readHostFile(join(legacy, 'entry'))!.toString(), nodeSecureFs.readFile(join(legacy, 'entry')), nodeLockDeps.read(join(legacy, 'entry'))]
    expect(result).toEqual(Array(3).fill('ordinary host config'))
    assertNoLeak(result)
  })

  test('T2 R5 late links and every later grant field after release never reread the login', async () => {
    const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume, f.io), dir = root()
    session.activate(f.bot)
    f.replace(f.auth(f.bot), f.bytes(f.interim))
    session.observe(f.bot)
    f.replace(f.auth(f.bot), f.bytes(f.refreshed))
    session.finish(f.bot, () => true)
    session.seal()
    await lease.finish({ ...f.close, scan: async () => scanOutputs([dir], [], login.secretValues()).total === 0 })
    const reads = f.events.filter(e => e === 'read').length
    // Replacing a clean output after release cannot turn it into a login read.
    const path = join(dir, 'late.log')
    symlinkSync(f.host, path)
    let fileReads = 0
    const linked = scanOutputs([dir], [], login.secretValues(), { ...nodeScanFs,
      readFile(path) { fileReads++; return nodeScanFs.readFile(path) } })
    expect(linked.refusal).toBe('Unsafe or unreadable output entry')
    expect(fileReads).toBe(0)
    unlinkSync(path)
    const reports = []
    for (const access of [f.interim, f.refreshed]) {
      for (const [field, value] of Object.entries(grant(access).tokens)) {
        writeFileSync(path, value)
        // A scanner retaining only the initial generation must miss this
        // isolated field; otherwise a passing rejection could be accidental.
        const stale = scanOutputs([dir], [], Object.values(grant(f.original).tokens))
        expect(stale.total).toBe(0)
        const late = scanOutputs([dir], [], login.secretValues())
        expect(late.total).toBeGreaterThan(0)
        if (field === 'id_token') expect(() => assertNoLeak(value)).toThrow()
        reports.push({ stale, late })
      }
    }
    expect(f.events.filter(e => e === 'read')).toHaveLength(reads)
    expect(f.events.filter(e => e === 'release')).toHaveLength(1)
    unlinkSync(path)
    assertNoLeak({ linked, reports, lines: describeScan(linked), events: f.events, output: writtenFile(dir) })
  })

  test.skipIf(!mkfifoAvailable())('R5 output FIFO refuses in a bounded child (requires mkfifo)', () => {
    const dir = root(), path = join(dir, 'entry')
    makeFifo(path)
    const modulePath = join(import.meta.dir, '../ci-live/lib/secrecy-scan.ts')
    const child = spawnSync(process.execPath, ['-e', `
      import { scanOutputs } from ${JSON.stringify(modulePath)}
      const report = scanOutputs([${JSON.stringify(dir)}], [], [])
      process.exit(report.refusal === 'Unsafe or unreadable output entry' && report.total > 0 ? 0 : 1)
    `], { timeout: 5000, env: hostSafeChildEnv(dir, { tools: [] }) })
    expect(child.error).toBeUndefined()
    expect(child.signal).toBeNull()
    expect(child.status).toBe(0)
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr, error: child.error })
  }, 10_000)

  test.each(['arrival name', 'late name', 'late contents', 'late directory', 'token name'] as const)(
    'R5 pending batch with unsafe last %s writes nothing and stays refused', fault => {
      const secret = fakeToken('', 'batch-secret'), dir = root(), secrets: string[] = [], writes: unknown[] = []
      const name = fault === 'token name' ? fakeToken(BOT_TOKEN_PREFIX, 'batch-name') : secret
      const copies = guidedLogCopies({ dir: fault === 'late directory' ? join(dir, secret) : dir,
        write(name, text) { writes.push({ name, text }) } }, () => secrets)
      copies.sink.write('first.log', 'safe')
      if (fault === 'arrival name') secrets.push(secret)
      const last = () => copies.sink.write(fault.includes('name') ? name : 'last.log', fault === 'late contents' ? secret : 'safe')
      if (fault === 'arrival name' || fault === 'token name') refused(last)
      else { last(); secrets.push(secret) }
      refused(copies.publish)
      refused(() => copies.sink.write('retry.log', 'safe'))
      refused(copies.publish)
      assertNoLeak(writes)
      expect(writes).toEqual([])
    })

  test.each(['clean', 'original', 'private', 'stderr', 'docker', 'invalid', 'short rotation', 'short alias', 'clean alias',
    'unsafe', 'incomplete', 'late'] as const)(
    'GuidedClose certifies raw logs before publishing and unlocking (%s)', async fault => {
      const f = files(), { login, lease } = await f.acquire(), session = login.start(f.volume)
      const dir = root(), clock = virtualClock(), pending = deferred<void>()
      const copies = guidedLogCopies({ dir, write(name, text) {
        f.events.push('publish')
        writeFileSync(join(dir, name), text)
      } }, () => [...f.known])
      session.activate(f.bot)
      const path = f.auth(f.bot)
      f.replace(path, f.bytes(f.interim))
      lease.refreshScanInputs()
      const short = fakeToken('', 'A3').slice(-3), next = grant(f.refreshed)
      const tooShort = fault === 'short rotation' || fault === 'short alias'
      const clean = fault === 'clean' || fault === 'clean alias'
      const alias = fault === 'short alias' || fault === 'clean alias'
      if (fault === 'short rotation') next.tokens.access_token = short
      if (alias) Object.assign(next.tokens, { bearer: tooShort ? short : fakeToken('', 'bearer-g3z').slice(-16) })
      checkDistinct([...login.secretValues(), ...Object.values(next.tokens)])
      f.replace(path, Buffer.from(JSON.stringify(next) + '\n'))
      if (fault === 'invalid') writeFileSync(path, f.refreshed)
      if (fault === 'unsafe') chmodSync(path, 0o644)
      const source = copies.source({ async exec() {
        return { code: 0, timedOut: false, stdout: fault === 'original' ? f.original : fault === 'private' ? f.interim
          : tooShort ? short : 'safe',
          stderr: fault === 'stderr' ? f.refreshed : '' }
      } })
      const close = new GuidedClose({
        clock: clock.fake, now: clock.now, withhold: copies.withhold,
        async close() {
          session.finish(f.bot, () => true)
          session.seal()
          return fault !== 'incomplete'
        },
        refresh() { lease.refreshScanInputs() },
        async collect() {
          f.events.push('collect')
          copies.sink.write('earlier.log', 'safe')
          const { stdout } = await source.exec(['inert'])
          copies.check(fault === 'docker' ? f.refreshed : 'clean Docker output')
          if (fault === 'late') await pending.promise
          // Only the alias pair copies stdout. Other cases must catch a missed source scan independently.
          copies.sink.write('later.log', alias ? stdout : 'safe')
        },
      })
      const collecting = close.collect(CONTAINER_LOGS_URGENT_WAIT_MS)
      await clock.fake.flush()
      if (fault === 'late') await clock.fake.advance(CONTAINER_LOGS_URGENT_WAIT_MS)
      await collecting
      expect(f.events).not.toContain('publish')
      const result = await lease.finish({ ...f.close, async scan() {
        f.events.push('scan')
        if (!close.complete()) return false
        copies.publish()
        return true
      } }).then(() => null, e => e)
      const calls = f.events.length
      pending.resolve()
      await clock.fake.flush()
      expect(f.events).toHaveLength(calls)
      expect(close.complete()).toBe(clean)
      if (clean) {
        expect(result).toBeNull()
        expect(f.events.slice(-6)).toEqual(['retire', 'read', 'scan', 'publish', 'publish', 'release'])
        expect(readFileSync(join(dir, 'later.log'), 'utf8') === 'safe').toBe(true)
        refused(() => copies.check(f.interim))
      } else {
        checkRefusal(result, CODEX_LOGIN_RECOVERY, tooShort ? [short] : [])
        expect(f.events).not.toContain('release')
        refused(copies.publish)
        expect(f.events).not.toContain('publish')
      }
      if (tooShort || ['invalid', 'unsafe', 'incomplete'].includes(fault)) expect(f.events).not.toContain('collect')
      if (alias || tooShort) checkRetained([...Object.values(grant(f.original).tokens), ...Object.values(grant(f.interim).tokens),
        ...Object.values(next.tokens)], [...f.known], login.secretValues())
      if (tooShort) {
        expect(readFileSync(f.host).equals(f.bytes(f.original))).toBe(true)
        expect(existsSync(path)).toBe(true)
        expect(f.events.filter(e => e !== 'read')).toEqual(['retire'])
        expect(readdirSync(dir)).toEqual([])
      }
      if (fault === 'short rotation') {
        // Generic masking still skips three characters. Certification must fail independently.
        const four = fakeToken('', 'R04').slice(-4), redactor = new Redactor()
        redactor.addSecret(short)
        redactor.addSecret(four)
        expect(countKnownSecrets(short, login.secretValues())).toBe(0)
        expect(countKnownSecrets(four, [four])).toBe(1)
        const skipped = redactor.redact(short), masked = redactor.redact(four)
        assertNoLeak({ skipped, masked })
        expect(skipped === short && masked === REDACTED_SECRET).toBe(true)
      }
      expect(f.events).toHaveLength(calls)
      assertNoLeak({ result, calls: f.events, files: writtenFile(dir) })
    })

  test('the lock retains its descriptor until release and never calls a helper after release', () => {
    const path = join(root(), 'lease.lock'), observed: number[] = []
    const lock = openCodexLock(path, fd => { observed.push(fd); expect(fstatSync(fd).isFile()).toBe(true); return { status: observed.length === 1 ? 1 : 0 } })
    expect(lock.tryLock().kind).toBe('held')
    expect(lock.tryLock().kind).toBe('taken')
    expect(fstatSync(observed[0]!).isFile()).toBe(true)
    lock.release(); lock.release()
    expect(() => fstatSync(observed[0]!)).toThrow()
    expect(lock.tryLock().kind).toBe('error')
    expect(observed).toHaveLength(2)
    assertNoLeak(observed)
  })
  test('standalone names-only scanner retains the reviewed executable source contract', () => {
    const source = readFileSync(new URL('../src/codex-config-keys.ts', import.meta.url), 'utf8')
    const live = readFileSync(new URL('../ci-live/lib/codex-config-keys.ts', import.meta.url), 'utf8')
    const executable = (text: string) => stripComments(text).split('\n').filter(line => line.trim()).join('\n')
    expect(executable(live)).toBe(executable(source))
  })

  test.each([
    [true, [], false], [true, ['GS-codex'], false], [false, ['S2'], false],
    [false, [], true], [false, ['GS-claude'], true], [false, ['GS-codex'], true],
  ] as const)('selection dry=%s only=%s requires login=%s', (dry, only, required) => {
    expect(needsGuidedSetup(dry, only)).toBe(required)
  })

  test('lease spans retirement, exact postcheck and complete scans, retaining late-output scan inputs', async () => {
    const f = fixture(), saved = new Set<string>()
    const login = await f.acquire()
    expect(login.model).toBe('model-under-test')
    expect(JSON.parse(login.hostConfigKeys)).toEqual({ version: 1, keys: [['model'], ['private', 'secret'], ['private']] })
    const lease = new LiveCodexLease(login, values => values.forEach(v => saved.add(v)))
    const io = { retire: async () => { f.events.push('retire'); return true }, scan: async () => {
      f.events.push('scan'); expect(saved.has(f.original)).toBe(true); return true
    } }
    await lease.finish(io)
    await lease.finish(io)
    expect(f.events).toEqual(['config', 'open', 'lock', 'login', 'retire', 'login', 'scan', 'release'])
    refused(login.postcheck, 'Codex login lease has been released')
    expect(f.events.filter(e => e === 'login')).toHaveLength(2)
    expect(login.secretValues().length).toBe(3)
    expect(Object.values(grant(f.original).tokens).every(v => login.secretValues().includes(v) && saved.has(v))).toBe(true)
    assertNoLeak({ events: f.events, model: login.model, keys: login.hostConfigKeys })
  })

  test.each(['retire', 'postcheck', 'scan'] as const)('%s failure retains the lease', async failure => {
    const f = fixture(), login = await f.acquire(), saved = new Set<string>()
    const lease = new LiveCodexLease(login, values => values.forEach(v => saved.add(v)))
    if (failure === 'postcheck') f.identity.ino++
    const error = await expectRejection(lease.finish({ retire: async () => failure !== 'retire', scan: async () => failure !== 'scan' }))
    checkRefusal(error, CODEX_LOGIN_RECOVERY)
    expect(f.events.includes('release')).toBe(false)
    expect(f.events.filter(e => e === 'login').length).toBe(failure === 'retire' ? 1 : 2)
    expect(saved.has(f.original)).toBe(true)
    expect(saved.has(f.refreshed)).toBe(false)
    assertNoLeak(f.events)
  })

  test.each(['owner', 'mode', 'json', 'config', 'projection', 'lock'] as const)('invalid %s is a safe refusal', async fault => {
    const f = fixture()
    if (fault === 'owner') f.identity.uid++
    if (fault === 'mode') f.identity.mode = 0o644
    if (fault === 'json') f.deps.readLogin = () => { throw new Error(f.original) }
    if (fault === 'config') f.deps.readConfig = () => { throw new Error(f.original) }
    if (fault === 'projection') f.deps.readConfig = () => 'model="x"\nmodel="y"'
    if (fault === 'lock') f.deps.openLock = () => { throw new Error(f.original) }
    const message = fault === 'config' ? CODEX_CONFIG_UNAVAILABLE
      : fault === 'projection' ? 'Codex config key projection missing or invalid in /fixture/codex/config.toml'
      : fault === 'lock' ? 'Could not take the Codex login lock' : CODEX_LOGIN_RECOVERY
    checkRefusal(await expectRejection(f.acquire()), message)
    assertNoLeak(f.events)
  })

  test('lock wait is bounded and never reads the login while held', async () => {
    const f = fixture(), start = f.clock.now()
    f.hold()
    const error = await f.acquire().then(() => null, error => error)
    assertNoLeak({ error, events: f.events })
    expect(String(error)).toContain('lock stayed busy')
    expect(f.clock.now() - start).toBe(CODEX_LOGIN_LOCK_WAIT_MS)
    expect(f.events.includes('login')).toBe(false)
    expect(f.events.at(-1)).toBe('release')
  })
  test.each(['model', 'key'])('a credential in the projected %s never reaches container arguments', async field => {
    const f = fixture()
    f.deps.readConfig = () => field === 'model' ? `model=${JSON.stringify(f.original)}`
      : `model="model-under-test"\n${JSON.stringify(f.original)}="ignored"`
    checkRefusal(await expectRejection(f.acquire()), 'Codex login admission refused. The model, key projection or mount path contains a credential.')
    expect(f.events.at(-1)).toBe('release')
    assertNoLeak(f.events)
  })

  test('login mount coexists with exactly the package and Slack mounts', () => {
    const source = '/fixture/codex/auth.json'
    const baseline = [
      { source: '/fixture/package.tgz', target: '/tmp/package.tgz', readOnly: true },
      { source: '/fixture/credentials', target: '/home/testuser/.config/cscb-credentials', readOnly: true },
    ]
    const login = { source, target: CODEX_LOGIN_TARGET, readOnly: false }
    expect(() => assertLiveCodexMounts([...baseline, login], source)).not.toThrow()
    for (const mounts of [baseline, [...baseline, login, login], [...baseline, { ...login, readOnly: true }],
      [...baseline, { ...login, source: '/fixture/codex' }]]) {
      refused(() => assertLiveCodexMounts(mounts, source), 'Live Codex container must have exactly one read-write login file mount')
    }
    for (const mounts of [[login], [...baseline.slice(0, 1), login], [...baseline, login, { ...login, source: '/other', target: '/extra' }]]) {
      refused(() => assertLiveCodexMounts(mounts, source), 'Live Codex container has an unexpected mount')
    }
  })

  test.each([[1, ''], [0, 'stopped-container'], [0, 'running-container']])('survivor result %s/%s fails closed', (code, out) => {
    refused(() => assertNoCodexLoginContainers(Number(code), String(out)), code
      ? 'Could not verify retirement of Codex login containers; admission refused'
      : 'An earlier Codex login container remains; retire it before starting another run')
  })

  test('only native-written scratch keys are accepted', () => {
    const projection = encodeCodexHostConfigKeys(scanCodexConfigKeyPaths('model="model-under-test"\nprivate="not-copied"'))
    expect(checkCodexScratchConfigKeys(undefined, projection).allowed).toBe(true)
    expect(checkCodexScratchConfigKeys('[tui]\nscreen_reader_detection_done=true', projection).allowed).toBe(true)
    for (const text of ['model="x"', 'approval_policy="on-request"', 'private="x"', 'tui=1', '[tui]\nother=true']) {
      expect(checkCodexScratchConfigKeys(text, projection).allowed).toBe(false)
    }
    refused(() => checkCodexScratchConfigKeys(undefined, undefined), 'Codex config key projection is invalid or exceeds its limits')
  })
})
