import { afterEach, describe, expect, test } from 'bun:test'
import { readFileSync, mkdtempSync, writeFileSync, symlinkSync, fstatSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireCodexLogin, assertLiveCodexMounts, assertNoCodexLoginContainers, CODEX_LOGIN_TARGET,
  CODEX_LOGIN_LOCK_WAIT_MS, LiveCodexLease, needsGuidedSetup, openCodexLock, readCodexLogin, type CodexLoginDeps } from '../ci-live/lib/codex-login.ts'
import { checkCodexScratchConfigKeys, encodeCodexHostConfigKeys, scanCodexConfigKeyPaths } from '../ci-live/lib/codex-config-keys.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX } from './test-helpers/credentials.ts'
import { virtualClock } from './test-helpers/ci-live.ts'
import { ContainerStart } from '../ci-live/lib/container-start.ts'
import { GuidedClose } from '../ci-live/lib/guided-close.ts'
import { CONTAINER_LOGS_WAIT_MS, CONTAINER_LOGS_URGENT_WAIT_MS } from '../ci-live/lib/container-logs.ts'
import { stripComments } from './test-helpers/source-audit.ts'

function fixture() {
  const clock = virtualClock(), events: string[] = []
  let held = false, reads = 0
  const original = fakeToken(BOT_TOKEN_PREFIX, 'original'), refreshed = fakeToken(BOT_TOKEN_PREFIX, 'refreshed')
  const identity = { dev: 1, ino: 2, uid: 1000, mode: 0o600 }
  const deps: CodexLoginDeps = {
    readConfig() { events.push('config'); return 'model="model-under-test"\n[private]\nsecret="not-projected"' },
    readLogin() { events.push('login'); return { identity: { ...identity }, json: { tokens: { access_token: reads++ ? refreshed : original } } } },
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
    expect(String(error)).toContain('scan')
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
  function root() { const path = mkdtempSync(join(tmpdir(), 'guided-login-')); roots.push(path); return path }

  test('the real bounded reader rejects symlinks, malformed and oversized fixture logins without leaking bytes', () => {
    const dir = root(), path = join(dir, 'auth.json'), secret = fakeToken(BOT_TOKEN_PREFIX, 'login')
    writeFileSync(path, JSON.stringify({ access_token: secret }), { mode: 0o600 })
    const read = readCodexLogin(path)
    expect(read.identity.mode).toBe(0o600)
    expect(read.identity.uid).toBe(process.getuid!())
    symlinkSync(path, join(dir, 'alias'))
    const errors: string[] = []
    for (const candidate of ['alias', 'malformed', 'oversized']) {
      if (candidate !== 'alias') writeFileSync(join(dir, candidate), candidate === 'malformed' ? secret : ' '.repeat(1024 * 1024 + 1), { mode: 0o600 })
      try { readCodexLogin(join(dir, candidate)) } catch (e) { errors.push(String(e)) }
    }
    expect(errors).toHaveLength(3)
    assertNoLeak({ identity: read.identity, errors })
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

  test('lease spans retirement, refreshed-token postcheck and complete scans, retaining late-output scan inputs', async () => {
    const f = fixture(), saved = new Set<string>()
    const login = await f.acquire()
    expect(login.model).toBe('model-under-test')
    expect(JSON.parse(login.hostConfigKeys)).toEqual({ version: 1, keys: [['model'], ['private', 'secret'], ['private']] })
    const lease = new LiveCodexLease(login, values => values.forEach(v => saved.add(v)))
    const io = { retire: async () => { f.events.push('retire'); return true }, scan: async () => {
      f.events.push('scan'); expect(saved.has(f.original) && saved.has(f.refreshed)).toBe(true); return true
    } }
    await lease.finish(io)
    await lease.finish(io)
    expect(f.events).toEqual(['config', 'open', 'lock', 'login', 'retire', 'login', 'scan', 'release'])
    expect(() => login.postcheck()).toThrow('lease has been released')
    expect(f.events.filter(e => e === 'login')).toHaveLength(2)
    expect(login.secretValues().length).toBe(2)
    assertNoLeak({ events: f.events, model: login.model, keys: login.hostConfigKeys })
  })

  test.each(['retire', 'postcheck', 'scan'] as const)('%s failure retains the lease', async failure => {
    const f = fixture(), login = await f.acquire(), saved = new Set<string>()
    const lease = new LiveCodexLease(login, values => values.forEach(v => saved.add(v)))
    if (failure === 'postcheck') f.identity.ino++
    let result = ''
    try { await lease.finish({ retire: async () => failure !== 'retire', scan: async () => failure !== 'scan' }) }
    catch (e) { result = String(e) }
    expect(result.length).toBeGreaterThan(0)
    expect(f.events.includes('release')).toBe(false)
    expect(f.events.filter(e => e === 'login').length).toBe(failure === 'retire' ? 1 : 2)
    expect(saved.has(f.refreshed)).toBe(failure !== 'retire')
    assertNoLeak({ events: f.events, result })
  })

  test.each(['owner', 'mode', 'json', 'config', 'projection', 'lock'] as const)('invalid %s is a safe refusal', async fault => {
    const f = fixture()
    if (fault === 'owner') f.identity.uid++
    if (fault === 'mode') f.identity.mode = 0o644
    if (fault === 'json') f.deps.readLogin = () => { throw new Error(f.original) }
    if (fault === 'config') f.deps.readConfig = () => { throw new Error(f.original) }
    if (fault === 'projection') f.deps.readConfig = () => 'model="x"\nmodel="y"'
    if (fault === 'lock') f.deps.openLock = () => { throw new Error(f.original) }
    let result = ''
    try { await f.acquire() } catch (e) { result = String(e) }
    expect(result.length).toBeGreaterThan(0)
    assertNoLeak({ result, events: f.events })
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
    assertNoLeak(f.events)
  })
  test.each(['model', 'key'])('a credential in the projected %s never reaches container arguments', async field => {
    const f = fixture()
    f.deps.readConfig = () => field === 'model' ? `model=${JSON.stringify(f.original)}`
      : `model="model-under-test"\n${JSON.stringify(f.original)}="ignored"`
    let error = ''
    try { await f.acquire() } catch (e) { error = String(e) }
    expect(error).toContain('admission refused')
    expect(f.events.at(-1)).toBe('release')
    assertNoLeak({ error, events: f.events })
  })

  test('login mount coexists with exactly the package and Slack mounts', () => {
    const source = '/fixture/codex/auth.json'
    const baseline = [
      { source: '/fixture/package.tgz', target: '/tmp/package.tgz', readOnly: true },
      { source: '/fixture/credentials', target: '/home/testuser/.config/cscb-credentials', readOnly: true },
    ]
    const login = { source, target: CODEX_LOGIN_TARGET, readOnly: false }
    expect(() => assertLiveCodexMounts([...baseline, login], source)).not.toThrow()
    for (const mounts of [baseline, [login], [...baseline.slice(0, 1), login], [...baseline, login, login], [...baseline, { ...login, readOnly: true }],
      [...baseline, { ...login, source: '/fixture/codex' }], [...baseline, login, { ...login, source: '/other', target: '/extra' }]]) {
      expect(() => assertLiveCodexMounts(mounts, source)).toThrow()
    }
  })

  test.each([[1, ''], [0, 'stopped-container'], [0, 'running-container']])('survivor result %s/%s fails closed', (code, out) => {
    expect(() => assertNoCodexLoginContainers(Number(code), String(out))).toThrow()
  })

  test('only native-written scratch keys are accepted', () => {
    const projection = encodeCodexHostConfigKeys(scanCodexConfigKeyPaths('model="model-under-test"\nprivate="not-copied"'))
    expect(checkCodexScratchConfigKeys(undefined, projection).allowed).toBe(true)
    expect(checkCodexScratchConfigKeys('[tui]\nscreen_reader_detection_done=true', projection).allowed).toBe(true)
    for (const text of ['model="x"', 'approval_policy="on-request"', 'private="x"', 'tui=1', '[tui]\nother=true']) {
      expect(checkCodexScratchConfigKeys(text, projection).allowed).toBe(false)
    }
    expect(() => checkCodexScratchConfigKeys(undefined, undefined)).toThrow()
  })
})
