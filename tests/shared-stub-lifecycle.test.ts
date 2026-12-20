import { expectRejection, expectRejectionToThrow } from './test-helpers/promise-assertions.ts'
import { expect, test } from 'bun:test'
import { CLAUDE_PROFILE } from '../src/agent-profiles.ts'
import { installLifecycleTrace, lifecycleProjection, reconnectLogProjection, waitForCoveredReconnect, type LifecycleSnapshot } from './integration/fixtures/shared-stub-lifecycle.ts'
import { COVERED_RESUME_RESUMED, createCoveredReconnect } from '../src/covered-delivery.ts'
import { pairReceipt, textHash, coveredScenarioAssertion } from './integration/fixtures/stub-submission-audit.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX } from './test-helpers/credentials.ts'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { createFakeClock } from './test-helpers/fake-clock.ts'
import * as lifecycle from './integration/fixtures/shared-stub-lifecycle.ts'

function separateWakeEvidence() {
  const before = { ...snapshot(), observedAt: 2000 }, current = snapshot()
  const head = { instance_id: before.row.instance_id, session_id: before.row.session_id, pid: 10,
    text_hash: textHash('head'), at: '2.1', covered: true, wake_ended: true, restart_at: 2000 }
  const tail = { command: 'covered-take-in', event: 'FileChanged', pid: 10, at: '2.2',
    instance_id: head.instance_id, session_id: head.session_id, text_hash: textHash('tail') }
  const stop = { ...head, command: 'receipt', event: 'Stop' }
  return { before, head, tail, stop, current: { ...current, hooks: [stop, tail], submittedAt: [1000, 1500] } }
}

test('b.sb5: a pre-crash Held tail taken by the old worker after the head Stop must be released before reconnect', async () => {
  const { before, current, head } = separateWakeEvidence()
  const row = { ...before.row, busy_send: 'covered' }
  const queue = ['head', 'tail'].flatMap((text, i) => [{ kind: 'accepted', seq: i + 1, ts: text },
    { kind: 'fixed', seq: i + 1, parts: [text] }, { kind: 'submitted', seq: i + 1, part: 1, attempt: 1,
      at: 1000 + 500 * i, ...row, caller_uuid: 'caller', delivery_request_id: `request-${i + 1}` }])
  const submittedHead = { ...head, at: '1.1', command: 'submitted', event: 'UserPromptSubmit' }
  // Before restart (2.0), the tail has its own affirmative durable Held Pair
  // and no worker take-in. Reuse the integration oracle to bind that premise.
  expect(coveredScenarioAssertion('held', row, queue, [submittedHead], ['head', 'tail', '2'], [], [{
    caller_uuid: 'caller', delivery_request_id: 'request-2', at: 1600, lookup: 'found',
    result: { caller_uuid: 'caller', request_id: 'request-2', instance_id: row.instance_id,
      class: 'held', final: false, resend_safe: false, launch_token: null },
  }])).toBe(true)
  const clock = createFakeClock(), actions: string[] = []
  const wait = waitForCoveredReconnect(before, { observe: async () => current, trace() {}, now: clock.now,
    sleep: ms => new Promise<void>(resolve => { clock.setTimeout(resolve, ms) }), timeoutMs: 300,
    afterReceipt: head,
  }).then(s => { actions.push(s.life?.pid === 10 ? 'release-old-wake' : 'reconnect'); return s })
  const finished = wait.catch(() => undefined)
  await clock.advance(300)
  await finished
  expect(actions).toEqual(['release-old-wake'])
  const after = { ...snapshot('waiting', true), reconnectedAt: 3000, submittedAt: [1000, 1500, 3100] }
  const replacement = await waitForCoveredReconnect(before, { observe: async () => after, trace() {},
    now: clock.now, sleep: async () => { throw Error('unexpected wait') }, restartAt: 2000 })
  expect(replacement.life?.pid).toBe(20)
  expect(clock.pendingCount()).toBe(0)
  assertNoLeak({ actions, replacement })
})

test('b.sb5: no tail take-in yet waits for the connected replacement before the tail receipt', async () => {
  const before = snapshot(), current = snapshot()
  const receipt = { ...before.row, pid: 10, text_hash: textHash('head'), at: '2.1',
    covered: true, wake_ended: true, restart_at: 2000 }
  const hooks = [{ ...receipt, command: 'receipt', event: 'Stop' }]
  const clock = createFakeClock(), seen: number[] = []
  let reads = 0
  const wait = waitForCoveredReconnect(before, { observe: async () => {
    const s = ++reads === 1 ? current : snapshot('working', true)
    return { ...s, hooks, submittedAt: reads === 1 ? [1000] : [1000, 2400], reconnectedAt: reads === 1 ? undefined : 2300 }
  }, trace: s => { seen.push(s.life!.pid) }, now: clock.now,
    sleep: ms => new Promise<void>(resolve => { clock.setTimeout(resolve, ms) }), afterReceipt: receipt })
  await clock.advance(100)
  expect((await wait).life?.pid).toBe(20)
  expect(seen).toEqual([10, 20])
  expect(clock.pendingCount()).toBe(0)
})

test.each([undefined, 2500])('b.sb5: a new Pair before MCP reconnect fails even if the old worker takes it in (connect=%s)', async reconnectedAt => {
  const f = separateWakeEvidence(), actions: string[] = []
  const current = { ...f.current, submittedAt: [1500, 2200], reconnectedAt }
  await expectRejectionToThrow(waitForCoveredReconnect(f.before, { observe: async () => current, trace() {}, now: () => 0,
    sleep: async () => { throw Error('unexpected wait') }, restartAt: 2000, afterReceipt: f.head })
    .then(() => { actions.push('release-old-wake') }), 'submission-before-mcp-reconnect')
  expect(actions).toEqual([])
})

test('b.sb5: reconnect timeout identifies the old worker wake after the head Stop', async () => {
  const { before, current } = separateWakeEvidence()
  let failure: any
  try { await waitForCoveredReconnect(before, { observe: async () => current, trace() {}, now: () => 0,
    sleep: async () => { throw Error('unexpected wait') }, timeoutMs: 0 }) } catch (error) { failure = error }
  expect(failure.message).toBe('reconnect-timeout')
  expect(failure.facts).toMatchObject({ cause: 'deferred-by-old-worker-wake', pid: 10, connections: 1 })
  assertNoLeak(failure.facts)
})

test.each(['pid', 'instance', 'session', 'earlier-time', 'earlier-record', 'head-stop-hash', 'head-stop-time', 'same-hash', 'released-wake'])(
  'TR2: residual-wake selector refuses %s evidence without releasing the old worker', async fault => {
    const f = separateWakeEvidence(), actions: string[] = []
    if (fault === 'pid') f.tail.pid = 99
    if (fault === 'instance') f.tail.instance_id = 'cscb_other'
    if (fault === 'session') f.tail.session_id = 'other'
    if (fault === 'earlier-time') f.tail.at = '2.0'
    if (fault === 'earlier-record') f.current.hooks.reverse()
    if (fault === 'head-stop-hash') f.stop.text_hash = textHash('other')
    if (fault === 'head-stop-time') f.stop.at = '2.0'
    if (fault === 'same-hash') f.tail.text_hash = f.head.text_hash
    if (fault === 'released-wake') f.current.hooks.push({ ...f.stop, text_hash: f.tail.text_hash, at: '2.3' })
    await expectRejectionToThrow(waitForCoveredReconnect(f.before, { observe: async () => f.current, trace() {}, now: () => 0,
      sleep: async () => { throw Error('unexpected wait') }, timeoutMs: 0, afterReceipt: f.head, restartAt: 2000 })
      .then(() => { actions.push('release-old-wake') }), fault.startsWith('head-stop-') ? 'reconnect-receipt' : 'reconnect-timeout')
    expect(actions).toEqual([])
  })

test.each([
  ['released-old', 'prior-worker-still-live'], ['replacement-no-mcp', 'new-mcp-connection-missing'],
  ['gone', 'worker-not-live'], ['replacement-controls', 'controls-not-consumed'],
] as const)('CR2: historical residual wake cannot mask the current %s blocker', async (shape, cause) => {
  const f = separateWakeEvidence()
  f.current.hooks.push({ ...f.stop, text_hash: f.tail.text_hash, at: '2.3' })
  const current: LifecycleSnapshot = { ...f.current }
  if (shape.startsWith('replacement')) Object.assign(current, snapshot('working', true))
  if (shape === 'replacement-no-mcp') current.connections = []
  if (shape === 'gone') { current.row = { ...current.row, state: 'missing' }; current.life = undefined }
  if (shape === 'replacement-controls') current.controls++
  let failure: any
  try { await waitForCoveredReconnect(f.before, { observe: async () => current, trace() {}, now: () => 0,
    sleep: async () => { throw Error('unexpected wait') }, timeoutMs: 0 }) } catch (error) { failure = error }
  expect(failure.message).toBe('reconnect-timeout')
  expect(failure.facts.cause).toBe(cause)
  assertNoLeak(failure.facts)
})

test.each([
  ['separate', true, 'old-wake', ['reconnect-tail', 'release-old-wake', 'reconnect-wait'], 'true'],
  ['no-tail-yet', true, 'reconnected', ['reconnect-tail', 'reconnect-wait'], 'false'],
  ['one-wake', false, '', [], 'false'],
] as const)('b.sb5: shell receipt ordering for %s', (_shape, wakeEnded, observation, expected, output) => {
  const home = mkdtempSync(join(tmpdir(), 'sb5-shell-'))
  try {
    const source = readFileSync(join(import.meta.dir, 'integration/lib/shared-channel-recovery.sh'), 'utf8')
    const helper = source.slice(source.indexOf('reconnect_after_receipt() {'), source.indexOf('\ndelivered_original()'))
    const receipt = JSON.stringify({ covered: true, wake_ended: wakeEnded })
    const script = `set -euo pipefail
      declare -A MANUAL=([p]=true) WORK=([p]=work) KEY=([p]=p) RECONNECT_MARK=([p]=mark)
      fail() { printf '%s\\n' "$*" >&2; exit 1; }
      shared_stub_permission() { printf '%s\\n' "$1" >> "${home}/events"; if [[ "$1" == reconnect-tail ]]; then printf '%s\\n' '${observation}'; fi; }
      shared_stub_receipt_wake() { printf '%s\\n' release-old-wake >> "${home}/events"; }
      ${helper}
      reconnect_after_receipt p '${receipt}' 2000
    `
    const result = Bun.spawnSync(['bash', '-c', script], { env: hostSafeChildEnv(home, { tools: ['bash', 'jq'] }), timeout: 2000 })
    expect(result.exitCode).toBe(0)
    expect(result.stderr.toString()).toBe('')
    expect(result.stdout.toString().trim()).toBe(output)
    expect(readdirSync(home).includes('events') ? readFileSync(join(home, 'events'), 'utf8').trim().split('\n') : []).toEqual([...expected])
    assertNoLeak([result.stdout.toString(), result.stderr.toString()])
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('R12 reconnect summary joins only the covered predecessor PID/session/time and never implies an absent attempt', () => {
  const summarize = (lifecycle as any).reconnectWindowSummary
  expect(typeof summarize).toBe('function')
  const before = snapshot(), after = snapshot('working', true)
  const sessionHash = textHash(before.row.session_id)
  const exit = { cause: 'exit-unattributed', pid: 10, session_hash: sessionHash, at: '1.5' }
  const options = { covered: true, before, after, from: 1000, to: 2000, exits: [exit], observations: [] }
  expect(summarize(options)).toMatchObject({ class: 'stub-exit-unattributed', cause: 'exit-unattributed', replacement_live: true })
  expect(summarize({ ...options, after: snapshot('missing'), exits: [{ ...exit, cause: 'self-exit:receipt-mismatch' }] }))
    .toMatchObject({ class: 'stub-self-exit:receipt-mismatch', replacement_live: false })
  for (const exits of [[], [{ ...exit, pid: 99 }], [{ ...exit, session_hash: textHash('foreign') }],
    [{ ...exit, at: '0.999' }], [{ ...exit, at: '2.001' }], [{ ...exit, cause: 'private' }],
    ...['signal-TERM', 'signal-INT', 'signal-HUP'].map(cause => [{ ...exit, cause }])]) {
    expect(summarize({ ...options, after: snapshot('missing'), exits }).class).toBe('no durable pause/resume evidence in window')
  }
  expect(summarize({ ...options, exits: [] }).class).toBe('replacement-live')
  expect(summarize({ ...options, exits: [{ ...exit, cause: 'normal' }] }).class).toBe('stub-normal-exit')
  expect(summarize({ ...options, covered: false })).toBeUndefined()
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'exit-window')
  const output = summarize({ ...options, observations: [
    { event: 'ad-call', at: 1500, verb: 'pause', phase: 'result', result_class: 'ok', text: secret },
    { event: 'ad-call', at: 999, verb: 'resume', phase: 'result', result_class: 'ok' },
    { event: 'server-reconnect', at: 1500, result_class: 'ErrCallTimeout', path: '/private', env: secret },
  ], exits: [{ ...exit, text: secret, path: '/private', env: secret }] })
  expect(output.ad_operations).toEqual([{ verb: 'pause', phase: 'result', result: 'ok', at: 1500 }])
  expect(output.server_failures).toEqual([{ result_class: 'ErrCallTimeout', at: 1500 }])
  expect(JSON.stringify(output)).not.toMatch(/private|env|text|never.attempt/)
  assertNoLeak(output)
})

test('shared recovery scripts and libraries never set or export BUN_OPTIONS', () => {
  const root = join(import.meta.dir, 'integration')
  const scripts = readdirSync(root).filter(name => /^test-(46|65|66|67)-.*\.sh$/.test(name))
    .map(name => join(root, name))
  scripts.push(join(root, 'lib/shared-channel-recovery.sh'))
  expect(scripts).toHaveLength(5)
  for (const path of scripts) {
    expect({ path, assignments: readFileSync(path, 'utf8').match(/\bBUN_OPTIONS\s*(?:\+?=|\b)/g) ?? [] })
      .toEqual({ path, assignments: [] })
  }
})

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
  // The reconnect owner receives the full synthetic AD row, including its actual Agent.
  const row = { ...before.row, agent: CLAUDE_PROFILE.agent, busy_send: 'covered' as const }
  expect(await owner({ key: 'p', row: row as any,
    client: { binaryVersion: '0.19.0', getDelivery() {} } as any, ready: () => true, now: clock.now,
    readRow: async () => ({ ...row, state } as any),
    pause: async () => { calls.push('pause'); state = 'missing' },
    resume: async () => { calls.push('resume'); state = 'pending'; return COVERED_RESUME_RESUMED }, log() {}, notify() {} })).toBe('ok')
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
      if (fault === 'controls') s.controls++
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
    error: secret, result_class: secret, state_changed_at: secret, failure_reason: secret, process_liveness: secret })
  expect(output).toEqual({ event: 'Stop', command: 'receipt', at: '1.5', text_hash: textHash('body'),
    session_id: 'invalid', pid: 20, launch: '$2', cursor: 2, controls: 2, connections: 1, result_class: 'invalid',
    state_changed_at: 'invalid', failure_reason: 'other', process_liveness: 'other' })
  assertNoLeak(output)
})
test.each(['no-resume', 'dead', 'old-connection', 'controls', 'session', 'persona', 'cwd', 'cursor'])(
  'covered reconnect fails closed and bounded: %s', async fault => {
    const f = await runBarrier(fault)
    let failure: unknown
    const rejected = f.wait.catch(error => { failure = error })
    const timeout = ['no-resume', 'dead', 'old-connection', 'controls'].includes(fault)
    if (timeout) await f.clock.advance(400)
    await rejected
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe(timeout ? 'reconnect-timeout' : fault === 'cursor' ? 'reconnect-cursor' : 'reconnect-identity')
    const timeoutCauses: Partial<Record<typeof fault, string>> = {
      'no-resume': 'prior-worker-still-live', dead: 'worker-not-live',
      'old-connection': 'new-mcp-connection-missing', controls: 'controls-not-consumed',
    }
    if (timeout) expect((failure as any).facts.cause).toBe(timeoutCauses[fault])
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
  const stamp = new Date(clock.now()).toISOString()
  class InertClient {
    async get() { return { ...params, busy_send: route, state: 'waiting', session_id: 'same-session',
      process_liveness: 'alive', launch_started_at: stamp, prior_sessions: [{ private_path: 'never project' }], failure_reason: 'private body' } }
    async pause(p: unknown) { expect(this).toBe(client); expect(p).toBe(params); if (refused) throw error; return result }
  }
  // Instrument one helper-owned instance, leaving other clients untouched.
  Object.defineProperty(InertClient.prototype, 'resume', { value: InertClient.prototype.pause, writable: true })
  const client: any = new InertClient()
  installLifecycleTrace(client, r => trace.push(r), clock.now)
  const sibling: any = new InertClient()
  route = 'covered'; await sibling.get(params); route = 'not_covered'
  expect(trace).toEqual([])
  await client.get(params)
  expect(await client[verb](params)).toBe(result)
  expect(trace).toEqual([])
  route = 'covered'; await client.get(params)
  expect(trace[0]).toMatchObject({ process_liveness: 'alive', launch_started_at: stamp, prior_sessions: 1, failure_reason: 'present' })
  expect(JSON.stringify(trace)).not.toContain('never project')
  expect(await client[verb](params)).toBe(result)
  refused = true
  expect(await expectRejection(client[verb](params))).toBe(error)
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
  installLifecycleTrace(client, value => trace.push(value), clock.now)
  expect(await client.get(params)).toBe(current)
  expect(trace).toHaveLength(1)
  route = legacy; current = row()
  expect(await client.get(params)).toBe(current)
  for (const verb of ['pause', 'resume']) {
    refused = false; expect(await client[verb](params)).toBe(answer)
    refused = true; expect(await expectRejection(client[verb](params))).toBe(error)
  }
  expect(trace).toHaveLength(1)
  expect(calls).toEqual(['get', 'get', 'pause', 'pause', 'resume', 'resume'])
  assertNoLeak(trace)
  expect(clock.pendingCount()).toBe(0)
})
test('server reconnect projection retains only this persona outcome class and log time', () => {
  const secret = fakeToken(BOT_TOKEN_PREFIX, 'reconnect-log')
  const stamp = '2026-12-03T07:20:06.000Z'
  const prefix = `[${stamp}] [slack] `
  const lines = [
    `${prefix}covered reconnect persona=p: ErrCallTimeout private ${secret}`,
    `${prefix}covered reconnect persona=other: ErrCallTimeout private`,
    `${prefix}reconnect persona=p: covered reconnect unavailable: restart the persona`,
    `${prefix}reconnect persona=p: CSCB bug: malformed covered pause; retry disabled`,
    `${prefix}covered reconnect persona=p: ${secret}`,
    `${prefix}other persona=p: ErrCallTimeout`,
    `${prefix}covered reconnect persona=p: ErrCallTimeoutSuffix${secret}`,
  ]
  expect(lines.flatMap(line => reconnectLogProjection(line, 'p'))).toEqual([
    { event: 'server-reconnect', at: Date.parse(stamp), phase: 'result', result_class: 'ErrCallTimeout' },
    { event: 'server-reconnect', at: Date.parse(stamp), phase: 'result', result_class: 'restart-required' },
    { event: 'server-reconnect', at: Date.parse(stamp), phase: 'result', result_class: 'malformed-pause' },
    { event: 'server-reconnect', at: Date.parse(stamp), phase: 'result', result_class: 'unknown-error' },
    { event: 'server-reconnect', at: Date.parse(stamp), phase: 'result', result_class: 'unknown-error' },
  ])
  assertNoLeak(lines.flatMap(line => reconnectLogProjection(line, 'p')))
})
