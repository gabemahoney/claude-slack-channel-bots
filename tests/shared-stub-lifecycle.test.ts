import { expect, test } from 'bun:test'
import { installLifecycleTrace, lifecycleProjection, waitForCoveredReconnect, type LifecycleSnapshot } from './integration/fixtures/shared-stub-lifecycle.ts'
import { createCoveredReconnect } from '../src/covered-delivery.ts'
import { pairReceipt, textHash } from './integration/fixtures/stub-submission-audit.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX } from './test-helpers/credentials.ts'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'

const snapshot = (state = 'working', resumed = false): LifecycleSnapshot => ({
  row: { instance_id: 'cscb_p', session_id: 'same-session', state, cwd: '/scratch/work', labels: { persona: 'p', service: 'cscb' } },
  life: ['missing', 'ended', 'pending'].includes(state) ? undefined : { pid: resumed ? 20 : 10, launch: resumed ? '$2' : '$1' },
  connections: [{ session_id: resumed ? 'new-mcp' : 'old-mcp', worker: resumed ? 20 : 10 }], controls: 2, cursor: 2,
})
async function runBarrier(fault = 'none') {
  const before = snapshot(), trace: LifecycleSnapshot[] = [], calls: string[] = []
  const clock = createFakeClock()
  let index = 0, state = 'waiting'
  // Exercise the production owner; the observer never calls pause or resume.
  const owner = createCoveredReconnect()
  expect(await owner({ key: 'p', row: { ...before.row, busy_send: 'covered' } as any,
    client: { binaryVersion: '0.19.0', getDelivery() {} } as any, ready: () => true, now: clock.now,
    readRow: async () => ({ ...before.row, state, busy_send: 'covered' } as any),
    pause: async () => { calls.push('pause'); state = 'missing' },
    resume: async () => { calls.push('resume'); state = 'pending' }, log() {}, notify() {} })).toBe('ok')
  const states = ['waiting', 'missing', 'ended', 'pending', 'working']
  const wait = waitForCoveredReconnect(before, { now: clock.now,
    sleep: ms => new Promise<void>(resolve => { clock.setTimeout(resolve, ms) }), timeoutMs: 400,
    trace: s => trace.push(structuredClone(s)), observe: async () => {
      const current = states[Math.min(index++, states.length - 1)]!
      const s = snapshot(fault === 'dead' ? 'missing' : current, current === 'working')
      if (fault === 'no-resume') { s.life = before.life; s.connections = before.connections }
      if (fault === 'session') s.row.session_id = 'other'
      if (fault === 'persona') s.row.labels.persona = 'other'
      if (fault === 'cwd') s.row.cwd = '/other'
      if (fault === 'cursor') s.cursor = 3
      if (fault === 'old-connection') s.connections = before.connections
      return s
    } })
  return { before, wait, trace, calls, clock }
}
test('covered release head -> waiting -> missing/ended -> pending -> new connected live worker -> strict tail receipt', async () => {
  const source = readFileSync(join(import.meta.dir, 'integration/fixtures/shared-stub-permission.ts'), 'utf8')
  const declared = source.match(/    const bind = \(row: typeof first\) => \{[\s\S]*?^    \}/m)![0].replace('(row: typeof first)', '(row)')
  const oldBind = new Function('requireFact', 'realpathSync', 'id', 'session', 'key', 'work',
    `let failureState; const notice=false; ${declared}; return bind`)((v: unknown) => { if (!v) throw Error('strict receipt binding') },
    (path: string) => path, 'cscb_p', 'same-session', 'p', '/scratch/work')
  oldBind({ ...snapshot('waiting').row, agent: 'claude' })
  expect(() => oldBind({ ...snapshot('missing').row, agent: 'claude' })).toThrow('strict receipt binding')
  const f = await runBarrier()
  await f.clock.advance(400)
  const resumed = await f.wait
  expect(f.trace.map(s => s.row.state)).toEqual(['waiting', 'missing', 'ended', 'pending', 'working'])
  expect(resumed.life?.pid).toBe(20)
  expect(f.calls).toEqual(['pause', 'resume'])
  const rows: any[] = [1, 2].flatMap(seq => [{ kind: 'accepted', seq }, { kind: 'fixed', seq, parts: [`part-${seq}`] },
    { kind: 'submitted', seq, part: 1, ...resumed.row }])
  const head = { command: 'submitted', instance_id: 'cscb_p', session_id: 'same-session', text_hash: textHash('part-1') }
  const tail = { ...head, text_hash: textHash('part-2') }
  expect(pairReceipt(rows, [head, { ...head, command: 'receipt' }, tail], undefined,
    { ...resumed.row, busy_send: 'covered' })).toEqual(tail)
  for (const hooks of [[head, { ...head, command: 'receipt' }, { ...tail, text_hash: textHash('wrong') }],
    [head, { ...head, command: 'receipt' }, tail, tail]]) {
    expect(() => pairReceipt(rows, hooks, undefined, { ...resumed.row, busy_send: 'covered' })).toThrow()
  }
  assertNoLeak(f.trace)
  expect(f.clock.now()).toBe(400)
  expect(f.clock.pendingCount()).toBe(0)
})
test('lifecycle trace whitelists hook, AD, worker and cursor facts without text or credentials', () => {
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'lifecycle-projection')
  const output = lifecycleProjection({ event: 'Stop', command: 'receipt', at: '1.5', text_hash: textHash('body'),
    session_id: 'same-session', pid: 20, launch: '$2', cursor: 2, controls: 2, connections: 1, text: secret, env: { token: secret },
    error: secret, result_class: secret })
  expect(output).toEqual({ event: 'Stop', command: 'receipt', at: '1.5', text_hash: textHash('body'),
    session_id: 'invalid', pid: 20, launch: '$2', cursor: 2, controls: 2, connections: 1, result_class: 'invalid' })
  assertNoLeak(output)
})
test.each(['no-resume', 'dead', 'old-connection', 'session', 'persona', 'cwd', 'cursor'])(
  'covered reconnect fails closed and bounded: %s', async fault => {
    const f = await runBarrier(fault)
    let failure: unknown
    const rejected = f.wait.catch(error => { failure = error })
    const timeout = ['no-resume', 'dead', 'old-connection'].includes(fault)
    if (timeout) await f.clock.advance(400)
    await rejected
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe(timeout ? 'reconnect-timeout' : fault === 'cursor' ? 'reconnect-cursor' : 'reconnect-identity')
    expect(f.clock.now()).toBe(timeout ? 400 : 0)
    expect(f.clock.pendingCount()).toBe(0)
    expect(f.calls).toEqual(['pause', 'resume'])
    assertNoLeak(f.trace)
  })
test('a replacement worker may reuse a tmux session number after server turnover', async () => {
  const clock = createFakeClock()
  const before = snapshot(), after = snapshot('working', true)
  after.life!.launch = before.life!.launch
  expect(await waitForCoveredReconnect(before, { observe: async () => after, now: clock.now,
    sleep: async () => { throw Error('unexpected wait') }, trace() {} })).toBe(after)
  expect(clock.pendingCount()).toBe(0)
})

test('R9 observer waits on its shared clock through the exact deadline and leaves no timer', async () => {
  const f = await runBarrier('dead')
  let failure: unknown
  let settled = false
  const finished = f.wait.catch(error => { failure = error }).finally(() => { settled = true })
  await f.clock.flush()
  expect(settled).toBe(false)
  expect(f.clock.pendingCount()).toBe(1)
  await f.clock.advance(399)
  expect(settled).toBe(false)
  expect(f.clock.now()).toBe(399)
  await f.clock.advance(1)
  await finished
  expect((failure as Error).message).toBe('reconnect-timeout')
  expect(f.clock.now()).toBe(400)
  expect(f.clock.pendingCount()).toBe(0)
  assertNoLeak(f.trace)
})

test.each(['pause', 'resume'] as const)('client trace preserves %s arguments, result/error identity and covered-only call/result classes', async verb => {
  const clock = createFakeClock({ start: 1000 })
  const trace: object[] = [], params = { instance_id: 'cscb_p' }, result = {}, error = Object.assign(new Error('private body'), { name: 'ErrNotPausable' })
  let refused = false, route = 'not_covered'
  class InertClient {
    async get() { return { ...params, busy_send: route, state: 'waiting', session_id: 'same-session' } }
    async pause(p: unknown) { expect(this).toBe(client); expect(p).toBe(params); if (refused) throw error; return result }
  }
  // Same inherited prototype shape as the real AD Client, without native AD.
  Object.defineProperty(InertClient.prototype, 'resume', { value: InertClient.prototype.pause, writable: true })
  const client: any = new InertClient()
  installLifecycleTrace(InertClient.prototype, r => trace.push(r), clock.now)
  await client.get(params)
  expect(await client[verb](params)).toBe(result)
  expect(trace).toEqual([])
  route = 'covered'; await client.get(params)
  expect(await client[verb](params)).toBe(result)
  refused = true
  await expect(client[verb](params)).rejects.toBe(error)
  expect(trace.map((r: any) => [r.phase, r.verb, r.result_class])).toEqual([
    ['result', 'get', 'ok'], ['call', verb, undefined], ['result', verb, 'ok'], ['call', verb, undefined], ['result', verb, 'ErrNotPausable'],
  ])
  expect(JSON.stringify(trace)).not.toContain('private body')
  assertNoLeak(trace)
  expect(clock.pendingCount()).toBe(0)
})
test.each(['not_covered', undefined])('R9 trace disarms on a matching current legacy row: %s', async legacy => {
  const clock = createFakeClock()
  const trace: object[] = [], calls: string[] = [], params = { instance_id: 'cscb_p' }, answer = {}
  const error = Object.assign(new Error('private body'), { name: 'ErrNotPausable' })
  let route: string | undefined = 'covered', refused = false
  const row = () => ({ ...params, ...(route === undefined ? {} : { busy_send: route }), state: 'waiting' })
  let current = row()
  class InertClient {
    async get(p: unknown) { expect(p).toBe(params); calls.push('get'); return current }
    async pause(p: unknown) { expect(p).toBe(params); expect(this).toBe(client); calls.push('pause'); if (refused) throw error; return answer }
  }
  Object.defineProperty(InertClient.prototype, 'resume', { value: async function(this: unknown, p: unknown) {
    expect(p).toBe(params); expect(this).toBe(client); calls.push('resume'); if (refused) throw error; return answer
  }, writable: true })
  const client: any = new InertClient()
  installLifecycleTrace(InertClient.prototype, value => trace.push(value), clock.now)
  expect(await client.get(params)).toBe(current)
  expect(trace).toHaveLength(1)
  route = legacy; current = row()
  expect(await client.get(params)).toBe(current)
  for (const verb of ['pause', 'resume']) {
    refused = false; expect(await client[verb](params)).toBe(answer)
    refused = true; await expect(client[verb](params)).rejects.toBe(error)
  }
  expect(trace).toHaveLength(1)
  expect(calls).toEqual(['get', 'get', 'pause', 'pause', 'resume', 'resume'])
  assertNoLeak(trace)
  expect(clock.pendingCount()).toBe(0)
})
test('actual lifecycle preload refuses outside the image before loading a native client', () => {
  const root = mkdtempSync(join(tmpdir(), 'stub-lifecycle-preload-'))
  try {
    const entry = join(root, 'entry.ts')
    writeFileSync(entry, 'throw Error("must not run")\n')
    const answer = runInFakeHome({ home: root, scriptPath: entry, timeoutMs: 2000,
      env: { BUN_OPTIONS: `--preload=${join(import.meta.dir, 'integration/fixtures/shared-stub-lifecycle-trace.ts')}` } })
    expect(answer.status).toBe(2)
    expect(answer.payloadStdout).toBe('')
    if (answer.observedHomedir !== '') expect(answer.observedHomedir).toBe(root)
    expect(answer.stderr).toContain('lifecycle trace requires CI image')
    expect(answer.stderr).not.toContain('must not run')
    assertNoLeak(answer)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
