/** b.iy3: packed production consumers over real registered AD hooks.
 * Image-only executable: no host client discovery, pane reads or AD JSON stubs.
 * stdout is a bounded evidence stream retained by the runner before cleanup.
 */
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { strict as assert } from 'node:assert'
import { inspect } from 'node:util'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: displayed-states: refused outside the CI image')
  process.exit(2)
}
const { readAdFixture, isStoreBusyEnvelope } = await import('./ad-read-retry.ts')

/** Exact registered-hook microseconds; the harness clock is evidence only. */
function permissionStopStampGap(permissionAt: unknown, stopAt: unknown): number {
  const micros = (value: unknown): bigint => {
    assert(typeof value === 'string' && /^\d+\.\d{6}$/.test(value) && Number.isFinite(Number(value)),
      'invalid permission/Stop hook stamp')
    const [seconds, fraction] = value.split('.')
    return BigInt(seconds!) * 1000000n + BigInt(fraction!)
  }
  const first = micros(permissionAt), last = micros(stopAt)
  assert(last >= first, 'permission/Stop hook stamps reversed')
  const elapsed = last - first, gap = Number(elapsed) / 1000
  assert(elapsed < 1000000n, `permission/Stop hook stamps exceeded one 1000 ms tick: ${gap} ms`)
  return gap
}

setTimeout(() => { console.error('FAIL: displayed-states: 180 s overall bound'); process.exit(1) }, 180000).unref()

// Persist all captured diagnostics even when an assertion fails. The shell
// scans these and redirected stdout/stderr before releasing any driver output.
const errors: unknown[] = []
const trail: any[] = []
const log: unknown[] = []
const results: unknown[] = []
const capture = <T>(value: T): T => { results.push(value); return value }
const { assertPermissionPosts, assertListStates } = await import('./displayed-state-assertions.ts')
const root = realpathSync(process.env.SCENARIO_ROOT!)
for (const name of ['HOME', 'TMUX_TMPDIR', 'SLACK_STATE_DIR', 'DISPLAY_WORK', 'DISPLAY_BIN']) {
  const path = realpathSync(process.env[name]!)
  assert(path.startsWith(root + sep), `${name} is outside this scenario`)
}
assert(!process.env.TMUX && !process.env.TMUX_PANE, 'inherited tmux context')
const captureFile = process.env.DISPLAY_CAPTURE_FILE!
assert.equal(realpathSync(dirname(captureFile)), root, 'capture file is outside this scenario')
assert(!existsSync(captureFile), 'capture file must be fresh')
process.on('exit', () => writeFileSync(captureFile,
  inspect({ errors, trail, log, results }, { depth: null, maxArrayLength: null, maxStringLength: null })))
const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
const mod = (name: string): Promise<any> => import(join(pkg, 'src', name + '.ts'))
const { Client, AgentDirectorError } = await import(import.meta.resolve('agent-director', join(pkg, 'src', 'agent-director-client.ts')))
const { WebClient } = await import(import.meta.resolve('@slack/web-api', join(pkg, 'src', 'server.ts')))
const configModule = await mod('config')
const identity = await mod('persona-identity')
const startup = await mod('agent-director-startup')
const singleton = await mod('agent-director-client')
const poller = await mod('permission-poller')
const outage = await mod('outage-state')
const delivery = await mod('delivery-engine')
const { createPersonaUpPredicate } = await mod('persona-start')
const { createDeliveryQueue } = await mod('delivery-queue')
const name = process.env.DISPLAY_PERSONA!
const channel = process.env.DISPLAY_CHANNEL!
const work = process.env.DISPLAY_WORK!
const config = configModule.resolvePersonaConfig({ personas: [{ name,
  agent_delivery: 'typed',
  credentials_file: join(root, 'unused-credentials.json'), working_directory: work,
  channels: [{ id: channel, delivery: 'all' }], permission_prompts: channel,
}], bind: '127.0.0.1', port: 3100 }, root)
// Use the production transport budget; 5 s can cancel a native input call.
const callTimeoutMs = configModule.agentDirectorCallTimeoutMsOf(config)
const persona = config.personas[0]
const key = persona.key
// Explicit fixture connection/outcome/applied queries, using the same
// production admission predicate for both consumers.
const isPersonaUp = createPersonaUpPredicate({ status: (wanted: string) => wanted === key ? { state: 'up' } : undefined },
  { isUp: (wanted: string) => wanted === key, isApplied: (wanted: string) => wanted === key })
assert.equal(isPersonaUp(key), true)
assert.equal(isPersonaUp(key + '-unknown'), false)
const instance = identity.personaInstanceId(key)
const legacy = process.argv[2] === 'legacy'
assert(['current', 'legacy'].includes(process.argv[2]!), 'unknown scenario contract')
const record = JSON.parse(readFileSync(process.env.DISPLAY_RELEASE_RECORD!, 'utf8'))
const evidence = (kind: string, fields: object) => console.log('recorded: displayed-state ' + JSON.stringify({ kind, at: Date.now(), instance_id: instance, ...fields }))
function fixtureRead<T>(verb: string, read: () => Promise<T>, deadline = Date.now() + callTimeoutMs): Promise<T> {
  return readAdFixture(verb, read, deadline, error => isStoreBusyEnvelope(error, AgentDirectorError),
    { now: () => Date.now(), sleep: ms => Bun.sleep(ms) })
}
const raw = await Client.create({ storePath: singleton.DEFAULT_STORE_PATH, createIfMissing: false, callTimeoutMs,
  logger: { debug() {}, info() {}, warn() {}, error() {} } })
assert.equal(raw.binaryVersion, record.version, 'selected client runtime differs from verified installed binary')
evidence('client-runtime', { version: raw.binaryVersion, path: raw.binaryPath, contract: legacy ? 'legacy' : 'current' })
if (legacy) {
  // The serving gate and delivery factory reject this runtime. The exported
  // normalizer remains used by the CLI stop --stop-bots teardown exemption
  // (cli.ts precheckStopBots -> runStartupGate -> constructClient). Exercise
  // get/status over a real harness worker, then the shell drives that command.
  const client = singleton.normaliseDisplayedStates(await Client.create({ storePath: singleton.DEFAULT_STORE_PATH,
    createIfMissing: false, callTimeoutMs, logger: { debug() {}, info() {}, warn() {}, error() {} } }))
  const first = capture(await fixtureRead('get', () => raw.get({ instance_id: instance })))
  assert.equal(first.state, 'waiting')
  assert(first.session_id && first.jsonl_path)
  const session = first.session_id
  const control = join(process.env.DISPLAY_BIN!, 'stub-claude-hooks.' + session)
  const records = () => existsSync(control + '.jsonl') ? readFileSync(control + '.jsonl', 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const until = async (label: string, predicate: (deadline: number) => Promise<boolean>, ms = 20000) => {
    const end = Date.now() + ms
    do { if (await predicate(end)) return; await Bun.sleep(200) } while (Date.now() < end)
    throw new Error('legacy normalization timeout: ' + label)
  }
  const command = async (value: string) => {
    const count = records().filter(r => r.command === value).length
    appendFileSync(control, value + '\n')
    await until(value, async () => records().filter(r => r.command === value).length === count + 1)
    const hook = records().filter(r => r.command === value).at(-1)
    assert.equal(hook.instance_id, instance); assert.equal(hook.session_id, session)
    evidence('registered-hook', hook)
  }
  const state = async (displayed: string, normalized: string) => {
    await until(displayed, async deadline => (await fixtureRead('get', () => raw.get({ instance_id: instance }), deadline)).state === displayed)
    const before = capture(await fixtureRead('get', () => raw.get({ instance_id: instance })))
    const after = capture(await fixtureRead('get', () => client.get({ instance_id: instance })))
    const status = capture(await fixtureRead('status', () => client.status({ instance_id: instance })))
    assert.equal(before.state, displayed); assert.equal(after.state, normalized); assert.equal(status.state, normalized)
    for (const field of ['instance_id', 'session_id', 'agent', 'cwd', 'labels', 'tmux_session_name', 'jsonl_path',
      'since', 'request_token', 'unchanged_minutes', 'displayed_state', 'permission_requests']) {
      assert.deepEqual(after[field], before[field], 'normalizer changed ' + field)
    }
    assert.equal(after.instance_id, instance); assert.equal(after.session_id, session)
    const rows = capture(await fixtureRead('list', () => raw.list({ label: ['service=cscb', `persona=${key}`] }))).spawns
    assertListStates(rows, { state: displayed })
    evidence('legacy-teardown-normalization', { route: 'installed-module; stop --stop-bots', session_id: session,
      raw_state: before.state, normalized_state: after.state, status_state: status.state,
      permission_tokens: after.permission_requests.map((p: any) => p.request_token) })
  }
  try {
    // Native-input compatibility moved to the real-native heavy leg.
    // This command fires the registered hook and claims state normalization only.
    await command('working')
    await state('idle_screen', 'working')
    await command('stop')
    await until('Stop', async deadline => (await fixtureRead('get', () => raw.get({ instance_id: instance }), deadline)).state === 'waiting')
    await command('permission-1'); await command('fallback-1')
    await until('fallen back', async deadline => {
      const row = await fixtureRead('get', () => raw.get({ instance_id: instance }), deadline)
      return row.permission_requests.length === 1 && row.permission_requests[0].delivery === 'fallen_back'
    })
    await Bun.sleep(31000) // real configured legacy aging threshold, unchanged
    await state('needs_intelligence', 'check_permission')
    // fallback-1 ended/reaped its hook, so complete-1 cannot wait it again.
    // Registered state-only hooks restore waiting for the teardown consumer.
    await command('working'); await command('stop')
    await until('waiting for teardown', async deadline => (await fixtureRead('get', () => raw.get({ instance_id: instance }), deadline)).state === 'waiting')
    evidence('reachability', { route: 'stop --stop-bots', serving: false,
      removed: ['legacy serving startup', 'delivery factory', 'working receipt extension', 'permission poller discovery/HTTP posts'],
      reason: 'Agent Delivery floor rejects all legacy serving consumers before they run' })
  } finally { client.close(); raw.close() }
  process.exit(0)
}
await startup.runAgentDirectorStartupGate({ recordStartupError() {}, exit() { throw new Error('production startup gate refused') } })
const normalized = singleton.getClient()
outage.initOutageState({ getClient: singleton.getClient, notify() { throw new Error('unexpected AD outage') } })
const clients = startup.createDeliveryClientFactory(callTimeoutMs)
const deliveryClient = await clients.clientFor(key)
let session = ''
function bind(row: any) {
  assert.equal(row.instance_id, instance)
  assert.equal(row.session_id, session)
  assert.equal(row.agent, 'claude')
  assert.equal(row.labels.persona, key)
  assert.equal(row.labels.service, 'cscb')
  return row
}
async function read(deadline = Date.now() + callTimeoutMs) { return bind(capture(await fixtureRead('get', () => raw.get({ instance_id: instance }), deadline))) }
async function until(label: string, condition: (deadline: number) => Promise<boolean>, ms = 20000) {
  const deadline = Date.now() + ms
  do { if (await condition(deadline)) return; await Bun.sleep(200) } while (Date.now() < deadline)
  throw new Error(`timed out: ${label}`)
}
const initial = await fixtureRead('get', () => raw.get({ instance_id: instance }))
assert.equal(initial.state, 'waiting')
assert(initial.session_id && initial.jsonl_path, 'real SessionStart did not publish a session/transcript')
session = initial.session_id
bind(initial)
const control = join(process.env.DISPLAY_BIN!, 'stub-claude-hooks.' + session)
const adTrail = () => readFileSync(join(process.env.HOME!, '.config/agent-director/ad-trail.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
const hookRecords = () => existsSync(control + '.jsonl') ? readFileSync(control + '.jsonl', 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
async function command(value: string) {
  const prior = hookRecords().filter(row => row.command === value).length
  appendFileSync(control, value + '\n')
  await until(`registered hook control ${value}`, async () => hookRecords().filter(row => row.command === value).length === prior + 1)
  const observed = hookRecords().filter(row => row.command === value)
  assert.equal(observed.length, prior + 1)
  assert.equal(observed[prior].session_id, session)
  assert.equal(observed[prior].instance_id, instance)
  evidence('registered-hook', observed[prior])
  return observed[prior]
}
async function appliedHook(event: string) {
  let rows: any[] = []
  await until(`AD applied ${event}`, async () => {
    rows = adTrail().filter(row => row.event === 'ad.hook.fired' && row.instance_id === instance && row.session_id === session &&
      row.event_name === event && row.upsert_outcome === 'updated')
    return rows.length > 0
  })
  evidence('ad-hook-applied', { session_id: session, event_name: event, events: rows.map(row => ({ ts: row.ts,
    event_name: row.event_name, instance_id: row.instance_id, session_id: row.session_id, upsert_outcome: row.upsert_outcome })) })
}
await appliedHook('SessionStart')
function projection(row: any) {
  return { instance_id: row.instance_id, session_id: row.session_id, state: row.state, displayed_state: row.displayed_state,
    since: row.since, request_token: row.request_token, unchanged_minutes: row.unchanged_minutes, permission_requests: row.permission_requests?.map((r: any) => ({ request_token: r.request_token,
      request_id: r.request_id, delivery: r.delivery, requested_at: r.requested_at, hook_gone_at: r.hook_gone_at, tool_name: r.tool_name })) }
}
async function observeState(expected: string) {
  const row = await read()
  assert.equal(row.state, legacy ? expected : expected === 'idle_screen' ? 'working' : expected)
  if (!legacy && expected === 'idle_screen') assert.equal((row as any).displayed_state, 'idle_screen')
  const status = capture(await fixtureRead('status', () => raw.status({ instance_id: instance })))
  assert.equal(status.state, row.state)
  bind(await fixtureRead('get', () => raw.get({ instance_id: instance }))) // bind the status read to the unchanged session
  if (!legacy && expected === 'idle_screen') assert.equal((status as any).displayed_state, 'idle_screen')
  evidence('get-status', { session_id: session, get: projection(row), status: projection(status) })
  return row
}
/** agent-director 0.20 (b.qzj): list rows are Light Rows with no cwd or
 * tmux_session_name; read those of the listed rows with get-many on their ids,
 * at most get-many's default Id Cap (20) per call. Every listed id must have a row. */
async function listedDetails(rows: any[]): Promise<Map<string, any>> {
  const out = new Map<string, any>()
  const ids = rows.map(row => row.instance_id)
  for (let i = 0; i < ids.length; i += 20) {
    const many = capture(await fixtureRead('get-many', () => raw.getMany({ instance_ids: ids.slice(i, i + 20) })))
    assert.deepEqual(many.not_found, [], 'a listed row has no get-many record')
    for (const row of many.spawns) out.set(row.instance_id, row)
  }
  return out
}
async function observeList(client: any, state: string, expected: { state: string; displayed_state?: string } | null) {
  await read()
  const rows = capture(await fixtureRead('list', () => client.list({ state: [state], label: ['service=cscb', `persona=${key}`] }))).spawns
  assertListStates(rows, expected)
  const details = await listedDetails(rows)
  for (const row of rows) {
    assert.equal(row.instance_id, instance)
    assert.equal(row.agent, 'claude')
    assert.equal(details.get(row.instance_id)!.cwd, work)
    assert.equal(row.labels.persona, key)
    assert.equal(row.labels.service, 'cscb')
    assert.equal(details.get(row.instance_id)!.tmux_session_name, initial.tmux_session_name)
  }
  await read() // list has no session_id; bracket it with the same live get identity
  evidence('list', { session_id: session, client: client === raw ? 'unnormalized' : 'production-normalized', filter: state,
    rows: rows.map(projection) })
}
const queue = createDeliveryQueue({ stateDir: join(root, 'display-delivery') })
await queue.start()
const engine = delivery.createDeliveryEngines({ queue, lifecycle: delivery.createDeliveryLifecycle({}),
  clientFor: () => Promise.resolve(deliveryClient), instanceId: () => instance,
  persona: () => ({ cwd: work, agent: 'claude' }), isUp: isPersonaUp, isLatched: () => false,
  isHeld: () => false, isConnected: () => true, prepare: async () => {},
  isRestartPendingOrActive: () => false, scheduleRestart: () => { throw new Error('unexpected restart') },
  reconnect: async () => { throw new Error('unexpected reconnect') },
  onRow: (_key: string, row: any) => { bind(row); return false },
  onError: (_key: string, error: unknown) => { errors.push(error) },
  onKeyError: (_key: string, error: unknown) => { errors.push(error) },
})
try {
  const text = `displayed-state-receipt-${session}`
  const accepted = await queue.accept(key, { source: 'interject', sender: 'interject', text })
  assert.equal(accepted.status, 'accepted')
  await queue.append(key, { v: 1, kind: 'fixed', seq: accepted.seq, parts: [text] })
  engine.wake(key)
  await until('actual hook working and AD idle_screen', async deadline => {
    const row = await read(deadline)
    return (legacy ? row.state : (row as any).displayed_state) === 'idle_screen'
  })
  await observeState('idle_screen')
  const submitted = hookRecords().filter(row => row.event === 'UserPromptSubmit')
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].session_id, session)
  assert.equal(submitted[0].instance_id, instance)
  evidence('registered-hook', submitted[0])
  await appliedHook('UserPromptSubmit')
  const rawWorking = legacy ? { state: 'idle_screen' } : { state: 'working', displayed_state: 'idle_screen' }
  await observeList(raw, 'idle_screen', rawWorking)
  await observeList(raw, 'working', legacy ? null : rawWorking)
  await observeList(deliveryClient, 'working', legacy ? { state: 'working' } : rawWorking)
  assert.equal(bind(await fixtureRead('get', () => deliveryClient.get({ instance_id: instance }))).state, 'working')
  assert.equal((await fixtureRead('status', () => deliveryClient.status({ instance_id: instance }))).state, 'working')
  evidence(legacy ? 'expected-negative' : 'current-filters', { session_id: session,
    reason: legacy ? 'unnormalized-working-filter-omits-idle_screen' : 'raw-and-displayed-filters-match', normalized_working: true })
  const workingStart = Date.now()
  while (Date.now() - workingStart <= 2 * delivery.RECEIPT_WAIT_MS) {
    await engine.tick(key)
    assert.deepEqual(errors, [])
    assert.equal(queue.openCount(key), 1)
    assert.equal(engine.status(key).row, 'working')
    assert.equal(engine.status(key).receiptWorking, true)
    await Bun.sleep(1000)
  }
  evidence('working-extension', { session_id: session, elapsed_ms: Date.now() - workingStart,
    receipt_wait_ms: delivery.RECEIPT_WAIT_MS, status: engine.status(key) })
  await command('receipt')
  await appliedHook('Stop')
  await until('exact delayed receipt delivered', async () => queue.openCount(key) === 0)
  await engine.stop()
  const journal = readFileSync(join(root, 'display-delivery', 'queue', key + '.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const sent = journal.filter(row => row.kind === 'sent' && row.send_kind === 'text')
  const delivered = journal.filter(row => row.kind === 'delivered')
  assert.equal(sent.length, 1, 'delivery retyped before the receipt')
  assert.equal(sent[0].session_id, session)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].seq, accepted.seq)
  assert.equal(delivered[0].receipt.path, initial.jsonl_path)
  const receipts = readFileSync(initial.jsonl_path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(receipts.filter(row => row.uuid === delivered[0].receipt.uuid && row.sessionId === session && row.message?.content === text).length, 1)
  evidence('exact-receipt', { session_id: session, delivered: delivered[0], text_sends: sent.length })
  await until('Stop reports waiting', async deadline => (await read(deadline)).state === 'waiting')

  // Real HTTP Slack stub; the only injected boundary is Slack, plus the
  // documented client seam for raw and normalized runtime comparisons.
  const api = process.env.CSCB_SLACK_API_URL!
  assert(/^http:\/\/127\.0\.0\.1:[0-9]+\/api\/$/.test(api), 'non-loopback Slack endpoint')
  const web = new WebClient(process.env.DISPLAY_BOT_TOKEN!, { slackApiUrl: api, retryConfig: { retries: 0 } })
  const slackRows = () => readFileSync(process.env.DISPLAY_SLACK_RECORD!, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const permissionStart = slackRows().length
  const checkpoint = () => ({ http: slackRows().length, trail: trail.length })
  const checkPosts = (mark: ReturnType<typeof checkpoint>, tokens: string[]) =>
    assertPermissionPosts(slackRows().slice(mark.http), trail.slice(mark.trail), tokens, instance, channel)
  let fire: () => void
  let listDone = 0
  function start(client: any, expectedState: string | null = 'check_permission', allowEmpty = false) {
    poller._resetPollerState()
    poller.startPermissionPoller({ serverLabelValue: identity.cscbServerLabelValue(realpathSync(process.env.SLACK_STATE_DIR!)), getClient: () => ({
      async list(params: any) {
        const result = capture(await fixtureRead('list', () => client.list(params)))
        if (!allowEmpty || result.spawns.length > 0) {
          assertListStates(result.spawns, expectedState === null ? null : { state: expectedState })
        }
        const details = await listedDetails(result.spawns)
        for (const row of result.spawns) {
          assert.equal(row.instance_id, instance)
          assert.equal(row.labels.persona, key)
          assert.equal(row.labels.service, 'cscb')
          assert.equal(row.agent, 'claude')
          assert.equal(details.get(row.instance_id)!.cwd, work)
          assert.equal(details.get(row.instance_id)!.tmux_session_name, initial.tmux_session_name)
        }
        await read()
        listDone++
        return result
      },
      // Forward production poller gets once so fixture retries cannot hide its errors.
      get: async (params: any) => capture(await client.get(params)),
      getPermission: async (params: any) => capture(await client.getPermission(params)),
    }), clientFor: (wanted: string) => wanted === key ? web : undefined,
    getPersona: (wanted: string) => wanted === key ? persona : undefined, getPersonaConfig: () => config,
    isPersonaUp, intervalMs: 1000,
    setInterval: (cb: () => void) => { fire = cb; return 1 }, clearInterval() {},
    log: (...args: unknown[]) => { log.push(args) }, emitTrail(event: any) { trail.push(event) },
    })
  }
  async function tick(tokens: string[]) {
    const before = listDone
    const trailBefore = trail.length
    fire!()
    await until('poller completed actual list', async () => listDone === before + 1)
    await until('poller tracked intended requests', async () => tokens.every(token => poller.getLivePermission(instance, token)?.channelId === channel))
    await until('poller processed each request this tick', async () => tokens.every(token => trail.slice(trailBefore).some(event =>
      event.instance_id === instance && event.request_token === token &&
      ((event.event === 'cscb.poller.row_decision' && event.action === 'already_tracked') ||
       (event.event === 'cscb.chat_post.attempted' && event.ok === true)))))
    // Each token reached the post/duplicate branch.
    await Bun.sleep(0)
    assert.deepEqual(log, [], 'poller read/post/setup failure')
  }
  async function requests(count: number) {
    let row: any
    await until(`real open request count ${count}`, async deadline => { row = await read(deadline); return row.permission_requests.length === count })
    assert.deepEqual(row.permission_requests.map((r: any) => JSON.parse(r.tool_input).command).sort(),
      Array.from({ length: count }, (_, index) => `printf fixture-${index + 1}`))
    const tokens = row.permission_requests.map((r: any) => r.request_token)
    assert.equal(new Set(tokens).size, count)
    for (const token of tokens) {
      const request = capture(await raw.getPermission({ request_token: token }))
      assert.equal(request.request_token, token)
      const permission = row.permission_requests.find((p: any) => p.request_token === token)
      assert.equal(request.request_id, permission.request_id)
      assert.equal(request.tool_input, permission.tool_input)
      assert.equal(request.tool_name, 'Bash')
      const marker = JSON.parse(request.tool_input).command
      assert(['printf fixture-1', 'printf fixture-2'].includes(marker), 'foreign request body')
      await until('AD applied real relay request', async () => adTrail().some(event => event.event === 'ad.relay_attempt.completed' &&
        event.instance_id === instance && event.request_token === token && event.outcome === 'db_relay_active' && event.source === 'relay_hook'))
      evidence('ad-relay-active', { session_id: session, request_token: token, request_id: request.request_id, requested_at: request.requested_at })
    }
    return tokens as string[]
  }
  // b.92q: a background request followed by the main Stop within one
  // production tick. No poller runs until AD reports waiting; discovery
  // must use the real unproven projection, never an earlier permission post.
  let subagentPosts: any[] = []
  if (!legacy) {
    await command('subagent')
    const began = Date.now()
    const permissionHook = await command('permission-1')
    const [token] = await requests(1)
    const stopHook = await command('stop')
    const stopped = await read()
    const gap = Date.now() - began
    const stampGap = permissionStopStampGap(permissionHook.at, stopHook.at)
    assert.equal(stopped.state, 'waiting')
    assert.deepEqual(stopped.permission_requests, [])
    assert.equal(stopped.unproven_requests.length, 1)
    assert.equal(stopped.unproven_requests[0].request_token, token)
    assert.equal(stopped.unproven_requests[0].decision, null)
    assert.equal(stopped.unproven_requests[0].unproven_since, null)
    evidence('subagent-stop-before-poll', { session_id: session, request_token: token, state: stopped.state, gap_ms: gap, stamp_gap_ms: stampGap })
    const mark = checkpoint()
    start(normalized, 'waiting', true)
    await tick([token!]); await tick([token!])
    subagentPosts = checkPosts(mark, [token!]).posts
    assert.equal(slackRows().slice(mark.http).filter(row => row.method === 'chat.update').length, 0)
    capture(await raw.decide({ instance_id: instance, request_token: token!, decision: 'deny' }))
    await until('subagent relay verdict delivered', async () =>
      capture(await raw.getPermission({ request_token: token! })).delivery === 'delivered')
    fire!()
    await until('subagent denial closes tracked prompt', async () => !poller.getLivePermission(instance, token!))
    const closed = slackRows().slice(mark.http).filter(row => row.event === 'api' && row.method === 'chat.update')
    assert.equal(closed.length, 1)
    assert.equal(closed[0].channel, channel)
    evidence('subagent-stop-relayed-and-closed', { session_id: session, request_token: token, gap_ms: gap,
      posts: subagentPosts, closure_count: closed.length })
    poller.stopPermissionPoller(); poller._resetPollerState()
    await command('complete-1')
    await command('main-agent')
  }
  await command('permission-1')
  const [first] = await requests(1)
  await observeState('check_permission')
  await observeList(raw, 'check_permission', { state: 'check_permission' })
  // Unaged raw positive: the very same production poller posts this request.
  const unaged = checkpoint()
  start(raw)
  await tick([first!]); await tick([first!])
  const unagedPosts = checkPosts(unaged, [first!])
  const unagedPost = slackRows().find(row => row.response_ts === unagedPosts.posts[0]!.slack_ts)
  assert(unagedPost.blocks.some((block: any) => block.elements?.some((button: any) => button.action_id === `perm_allow_${instance}_${first}`)))
  evidence('unaged-permission-post', { session_id: session, request_token: first, channel, ...unagedPosts })
  // Deliberately contaminate only an in-memory copy of the actual HTTP
  // evidence. The same oracle must reject an extra post to another channel.
  assert.throws(() => assertPermissionPosts([...slackRows().slice(unaged.http),
    { ...unagedPost, channel: channel + 'EXTRA', response_ts: 'extra-post-control' }],
    trail.slice(unaged.trail), [first!], instance, channel), /HTTP post count differs from expected requests/)
  evidence('expected-negative', { reason: 'extra-http-post-rejected', source: 'in-memory-observation-copy' })
  poller.stopPermissionPoller(); poller._resetPollerState()
  await command('fallback-1')
  await until('AD confirms hook fallback', async () => (await raw.getPermission({ request_token: first! })).delivery === 'fallen_back')
  const fallbackObserved = Date.now()
  // Both versions use the legacy default aging interval (30 s), explicitly
  // configured by the guarded shell writer; it has no effect on current AD.
  await Bun.sleep(31000)
  await observeState(legacy ? 'needs_intelligence' : 'check_permission')
  const row = await read()
  assert.equal(row.permission_requests[0].request_token, first)
  if (legacy) assert.equal((row as any).request_token, first)
  else assert.notEqual((row as any).displayed_state, 'needs_intelligence')
  await observeList(raw, 'check_permission', legacy ? null : { state: 'check_permission' })
  let legacyPosts: any[] = []
  if (legacy) {
    await observeList(raw, 'needs_intelligence', { state: 'needs_intelligence' })
    const unnormalized = checkpoint()
    start(raw, 'needs_intelligence')
    await tick([first!]); await tick([first!])
    legacyPosts = checkPosts(unnormalized, [first!]).posts
    assert.equal(poller.getLivePermission(instance, first).channelId, channel)
    await observeState('needs_intelligence')
    evidence('legacy-live-discovery', { session_id: session, request_token: first, completed_ticks: 2, posts: legacyPosts })
    poller.stopPermissionPoller(); poller._resetPollerState()
  }
  await observeList(normalized, 'check_permission', { state: 'check_permission' })
  const positive = checkpoint()
  start(normalized)
  await tick([first!]); await tick([first!])
  checkPosts(positive, [first!])
  await command('permission-2')
  const both = await requests(2)
  const second = both.find(token => token !== first)!
  assert(second)
  await command('fallback-2')
  await until('second confirmed fallback', async () => (await raw.getPermission({ request_token: second })).delivery === 'fallen_back')
  await observeState(legacy ? 'needs_intelligence' : 'check_permission')
  await observeList(raw, legacy ? 'needs_intelligence' : 'check_permission',
    { state: legacy ? 'needs_intelligence' : 'check_permission' })
  await observeList(normalized, 'check_permission', { state: 'check_permission' })
  await tick(both); await tick(both)
  const positivePosts = checkPosts(positive, [first!, second])
  for (const token of both) {
    assert.equal(poller.getLivePermission(instance, token).handled, false)
    assert.equal(poller.getLivePermission(instance, token).personaKey, key)
  }
  evidence('normalized-permission-posts', { session_id: session, request_tokens: [first, second], channel,
    ...positivePosts, fallback_age_ms: Date.now() - fallbackObserved, needs_intelligence_timeout_seconds: 30, idle_screen_timeout_seconds: 2 })
  poller.stopPermissionPoller(); poller._resetPollerState()
  const allPosts = slackRows().slice(permissionStart).filter(row => row.event === 'api' && row.method === 'chat.postMessage')
  assert.deepEqual(allPosts.map(row => ({ slack_ts: row.response_ts, channel: row.channel })),
    [...subagentPosts, ...unagedPosts.posts, ...legacyPosts, ...positivePosts.posts].map(({ slack_ts, channel }) => ({ slack_ts, channel })),
    'HTTP posts outside the checked legs')
  evidence('all-permission-posts', { session_id: session, post_count: allPosts.length })
  assert.deepEqual(errors, [])
} finally {
  poller.stopPermissionPoller()
  await engine.stop(); await queue.stop(); await clients.close()
  singleton.closeClient(); raw.close()
}
