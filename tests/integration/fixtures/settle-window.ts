/** b.8mu: real AD spawn/resume, controlled SessionStart, production own-row
 * reader/latch/notices and queued delivery. No model, network or terminal reads.
 * Called by Test 26 in its private HOME, at settle_ms 1500 and 0.
 */
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { captureLiveLife, waitForLifeExit } from './ended-life.ts'

assert(existsSync('/etc/cscb-ci-image'), 'settle-window requires the CI image')
const [root, work, stubDir, settleText, name] = process.argv.slice(2)
assert(root && work && stubDir && name && ['1500', '0'].includes(settleText!))
assert.equal(resolve(root), process.env.SCENARIO_ROOT)
for (const path of [process.env.HOME!, work, stubDir]) assert(resolve(path).startsWith(resolve(root) + '/'))
const settleMs = Number(settleText)
const pkg = process.env.CSCB_PKG_DIR!
const moduleAt = (file: string) => import(join(pkg, 'src', `${file}.ts`))
const sm = await moduleAt('session-manager')
const { runAgentDirectorStartupGate } = await moduleAt('agent-director-startup')
const { installSlackChannelBotTemplate } = await moduleAt('agent-director-template')
const { getClient, closeClient } = await moduleAt('agent-director-client')
const { initOutageState } = await moduleAt('outage-state')
const { installAdSettings, adSettleMsInEffect, adSettleWaitMsInEffect, AD_STATE_SETTLE_MAX_MS } = await moduleAt('ad-settings')
const { cscbServerLabelValue, personaKey, personaInstanceId } = await moduleAt('persona-identity')
const { resolvePersonaConfig, resolveServerStateDir, isSupportedPersona } = await moduleAt('config')
const { createLaunchPromptPreparer } = await moduleAt('bot-system-prompt')
const { TAG_DESCRIPTION } = await moduleAt('tag-description')
const { createConflictLatch, bindConflictNotice } = await moduleAt('conflict-latch')
const { createPersonaEpisodes } = await moduleAt('persona-episodes')
const { createDeliveryQueue } = await moduleAt('delivery-queue')
const { createDeliveryEngines, createDeliveryLifecycle } = await moduleAt('delivery-engine')
const { COVERED_DELIVERY_POLL_MS } = await moduleAt('covered-delivery')

// AD 0.19.0 docs/caller-contract.md, Launch end/resume: startup wake hints
// have a five-second budget. Allow that whole budget plus one production
// Held-result polling interval for CSCB's durable delivered event.
const STARTUP_WAKE_MS = 5000
const CARRIED_HELD_BOUND_MS = STARTUP_WAKE_MS + COVERED_DELIVERY_POLL_MS
// MI Addendum 3: Test 108's pristine AD 0.19.0 RC legs deliver idle sends
// within about ten seconds. Keep that empirical clean-box bound strict.
const IDLE_DELIVERY_BOUND_MS = 10_000

// Poll only observable barriers, under deadlines; never sleep and assume a
// hook ran, a state settled or a message was delivered.
async function until<T>(label: string, check: () => T | Promise<T>, timeoutMs = 30_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs
  do {
    const value = await check()
    if (value) return value as NonNullable<T>
    await Bun.sleep(20)
  } while (Date.now() < deadline)
  throw new Error(`settle-window: ${label}`)
}

async function main() {
  const mcpConfig = join(root!, `settle-no-mcp-${settleMs}.json`)
  writeFileSync(mcpConfig, JSON.stringify({ mcpServers: {} }))
  const config = resolvePersonaConfig({
    personas: [{ name, agent: 'claude', agent_delivery: 'busy_send', credentials_file: join(root!, 'unused-credentials.json'),
      working_directory: work, channels: [{ id: 'C0SETTLE1', delivery: 'all' }], permission_prompts: 'C0SETTLE1' }],
    bind: '127.0.0.1', port: 3100, mcp_config_path: mcpConfig,
  }, work)
  const key = personaKey(name), instance = personaInstanceId(key)
  const persona = config.personas.find((entry: { key: string }) => entry.key === key)
  assert(persona, 'settle-window persona missing')
  assert(isSupportedPersona(persona), 'settle-window persona refused')
  await runAgentDirectorStartupGate()
  const client = getClient()
  initOutageState({ getClient, notify: () => { throw new Error('unexpected AD outage notice') } })
  installAdSettings({ home: () => process.env.HOME, log: () => {} })
  assert.equal(adSettleMsInEffect(), settleMs, 'production settings reader did not read this scenario config')
  assert.equal(adSettleWaitMsInEffect(), settleMs)
  const stateDir = resolveServerStateDir()
  mkdirSync(stateDir, { recursive: true })
  sm.setCscbServerLabelValue(cscbServerLabelValue(realpathSync(stateDir)))
  sm.setDeliveryPersonaLookup((wanted: string) => wanted === key ? persona : undefined, () => config)
  sm.setConfiguredPersonaQuery((wanted: string) => wanted === key)
  sm.setSystemPromptPreparer(createLaunchPromptPreparer({
    appliedConfig: () => config, stateDir,
    removeLegacyReplyHooks: () => {}, log: (line: string) => console.error(line),
  }))
  await installSlackChannelBotTemplate()

  const notices: string[] = [], latchEvents: unknown[] = []
  const log = (line: string) => console.error(line)
  const latch = createConflictLatch({ log })
  const episodes = createPersonaEpisodes({ sink: (_key: string, text: string) => { notices.push(text) }, log })
  const unbind = bindConflictNotice(latch, episodes)
  latch.addSetObserver((event: unknown) => { latchEvents.push(event) })
  sm.setConflictLatch(latch)

  // Transparent observation: call the real installed client's get exactly
  // once per request, return its answer unchanged. No scripted AD response.
  const realGet = client.get.bind(client)
  type Observation = { invoked: number; completed: number; state: string; hasStart: boolean; state_changed_at: string | undefined }
  let observations: Observation[] | undefined
  client.get = async (params: any) => {
    const batch = observations, invoked = Date.now()
    const row = await realGet(params)
    if (batch && params.instance_id === instance) batch.push({ invoked, completed: Date.now(),
      state: row.state, hasStart: row.launch_started_at !== undefined && row.launch_started_at !== null,
      state_changed_at: row.state_changed_at })
    return row
  }
  const row = () => realGet({ instance_id: instance })
  const waiting = () => until('row did not report waiting', async () => { const current = await row(); return current.state === 'waiting' && current })
  const usedPids = new Set<number>()
  let queue: any, engine: any
  let live = false
  let lastReport: { pid: number; hookCompletedAt: number; reportedAt: number } | undefined
  const realSend = client.sendKeys.bind(client), realLookup = client.getDelivery.bind(client)
  const sends: Array<{ phase: string; request: string | undefined }> = []
  const results: Array<{ phase: string; verb: string; at: number; answer: any }> = []
  let resultPhase = 'setup', beforeEngineSend: (() => Promise<void>) | undefined
  const resultFile = join(root!, `settle-held-results-${settleMs}.jsonl`)
  function recordResult(phase: string, verb: string, answer: any) {
    const record = { phase, verb, at: Date.now(), answer }
    results.push(record)
    appendFileSync(resultFile, JSON.stringify(record) + '\n')
    // AD Results contain protocol identity and custody facts, never input
    // text or environment values. Keep the exact reason/wait on red too.
    console.log(`recorded: settle-window settle_ms=${settleMs} phase=${phase} verb=${verb} AD_Result=${JSON.stringify(answer)}`)
  }
  client.sendKeys = async (params: any) => {
    const phase = resultPhase
    if (beforeEngineSend && params.delivery_request_id) {
      const before = beforeEngineSend; beforeEngineSend = undefined
      await before()
    }
    sends.push({ phase, request: params.delivery_request_id })
    const answer = await realSend(params)
    if (params.delivery_request_id) recordResult(phase, 'send-keys', answer)
    return answer
  }
  client.getDelivery = async (params: any) => {
    const phase = resultPhase, answer = await realLookup(params)
    recordResult(phase, 'get-delivery', answer)
    return answer
  }

  async function readWindow(phase: string, beforeReport?: () => Promise<void>, mayBeWorking = false) {
    const barrier: { path: string; pid: number; session_id: string } = await until('report-in barrier not reached', () => {
      for (const file of readdirSync(stubDir!)) {
        if (!/^stub-claude-report-barrier\.[0-9]+\.ready$/.test(file)) continue
        const value = JSON.parse(readFileSync(join(stubDir!, file), 'utf8'))
        if (value.instance_id === instance && Number.isSafeInteger(value.pid) && !usedPids.has(value.pid))
          return { path: join(stubDir!, file.slice(0, -'.ready'.length)), pid: value.pid, session_id: value.session_id }
      }
      return undefined
    })
    usedPids.add(barrier.pid)
    // No AD reads between the completed hook marker and production's read.
    // Release even when the pre-report custody assertion fails, so red
    // cleanup never leaves the real worker stuck behind a harness barrier.
    try { await beforeReport?.() }
    finally { writeFileSync(`${barrier.path}.release`, 'release\n') }
    await until('SessionStart did not complete', () => existsSync(`${barrier.path}.reported`))
    const hookCompletedAt = Date.now()
    const reads: Observation[] = []
    observations = reads
    let answer: any
    try { answer = await sm.readPersonaOwnRow(key, { site: 'settle-window integration', what: phase }) }
    finally { observations = undefined }
    assert(reads.length > 0, `${phase}: production reader made no AD get`)
    const first = reads[0]!
    console.log(`recorded: settle-window settle_ms=${settleMs} phase=${phase} first=${first.state} launch_start=${first.hasStart ? 'present' : 'absent'} reads=${reads.length}`)
    for (const [index, read] of reads.entries()) {
      console.log(`recorded: settle-window settle_ms=${settleMs} phase=${phase} read=${index + 1} invoked=${read.invoked} completed=${read.completed} state=${read.state} launch_start=${read.hasStart ? 'present' : 'absent'} state_changed_at=${read.state_changed_at ?? 'absent'}`)
    }
    // This guard comes FIRST, before the regression assertion. At 1500 a
    // missed window is a test failure, never green evidence for the fix.
    if (settleMs > 0) assert.equal(first.state, 'pending', `${phase}: window missed (first real AD response was not pending)`)
    assert.equal(latch.isLatched(key), false, `${phase}: launch-start-not-recorded latch in healthy settle window`)
    assert.equal(latchEvents.length, 0, `${phase}: transient latch was raised then cleared`)
    assert.equal(notices.length, 0, `${phase}: held notice posted`)
    assert.equal(answer.kind, 'row', `${phase}: production own-row reader did not return a row`)
    assert.equal(answer.latched, false)
    const needsQualification = first.state === 'pending' && !first.hasStart
    assert.equal(reads.length >= 2, needsQualification, `${phase}: wrong own-row initial/confirmation get budget`)
    if (needsQualification) {
      assert(reads[1]!.invoked >= first.completed + settleMs, `${phase}: re-read ran before AD's settle interval`)
      // Every get after confirmation needs the preceding AD answer's own
      // raw-change evidence. Neither elapsed time alone nor extra retries
      // can excuse an unreported row or enlarge a normal row's budget.
      for (let index = 2; index < reads.length; index++) {
        const previous = reads[index - 1]!, current = reads[index]!
        const changedAt = Date.parse(previous.state_changed_at ?? '')
        assert.equal(previous.state, 'pending', `${phase}: extra read after a non-pending row`)
        assert.equal(previous.hasStart, false, `${phase}: extra read after a row with launch start`)
        assert(settleMs > 0, `${phase}: extra read at settle zero`)
        assert(Number.isFinite(changedAt) && changedAt > 0, `${phase}: extra read without a valid raw-change timestamp`)
        assert(previous.invoked - changedAt < settleMs, `${phase}: extra read without recent AD settling evidence`)
        assert(current.invoked >= changedAt + settleMs, `${phase}: extension re-read before AD's raw-change deadline`)
        // A wait may finish past the cap, but cannot start after it. The
        // preceding response's completion is the earliest possible start.
        assert(previous.completed - first.completed <= AD_STATE_SETTLE_MAX_MS, `${phase}: extension wait started past the qualification cap`)
      }
      assert((mayBeWorking ? ['waiting', 'working'] : ['waiting']).includes(reads.at(-1)!.state), `${phase}: delayed real AD row did not report in`)
      assert((mayBeWorking ? ['waiting', 'working'] : ['waiting']).includes(answer.row.state), `${phase}: stale pending answer escaped qualification`)
    } else assert.equal(reads.length, 1, `${phase}: wrong ordinary own-row get budget`)
    const fresh = mayBeWorking ? await until(`${phase}: row never reported in`, async () => {
      const current = await row(); return ['waiting', 'working'].includes(current.state) && current
    }) : await waiting()
    const reportedAt = reads.find(read => ['waiting', 'working'].includes(read.state))?.completed ?? Date.now()
    lastReport = { pid: barrier.pid, hookCompletedAt, reportedAt }
    assert.equal(fresh.session_id, barrier.session_id, `${phase}: fresh read belongs to another conversation`)
    // Use the already-qualified row, outside the timed get sequence. AD
    // retains the original spawn arguments on ordinary and Held resumes.
    const flag = '--append-system-prompt-file'
    const args: string[] = fresh.agent_args
    const path = join(stateDir, `bot-system-prompt.${key}.md`)
    assert.equal(fresh.instance_id, instance, `${phase}: wrong launch row`)
    assert(args.filter(arg => arg.startsWith(flag)).length === 1 && args.includes(flag) &&
      args[args.indexOf(flag) + 1] === path, `${phase}: expected exactly one prompt argument naming ${path}`)
    assert(lstatSync(path).isFile() && readFileSync(path).equals(Buffer.from(TAG_DESCRIPTION)),
      `${phase}: expected tag-only prompt at ${path}`)
    return fresh
  }

  async function openDelivery(phase: string) {
    resultPhase = phase
    const errors: unknown[] = [], events: any[] = []
    queue = createDeliveryQueue({ stateDir: join(root!, `settle-queue-${settleMs}-${phase}`), now: Date.now })
    await queue.start()
    function start() {
      const lifecycle = createDeliveryLifecycle({})
      engine = createDeliveryEngines({ queue, lifecycle,
        clientFor: async () => client, instanceId: () => instance,
        persona: () => ({ cwd: work, agent: 'claude' }), isUp: () => true,
        isLatched: () => latch.isLatched(key), isHeld: () => false, isConnected: () => true,
        onRow: sm.applyDeliveryOwnRowRead, onReadError: sm.handleDeliveryReadError,
        onKeyError: sm.handleDeliveryKeyError,
        prepare: async () => { throw new Error('settle-window fixed record missing') },
        isRestartPendingOrActive: () => false,
        scheduleRestart: () => { throw new Error('unexpected settle-window restart') },
        reconnect: async () => { lifecycle.clearDeferred(key) },
        onError: (_key: string, error: unknown) => errors.push(error),
        onEvent: (event: any) => events.push(event),
      })
    }
    start()
    return { errors, events, start }
  }

  function receipt(session: string, text: string, deliveredRow: any) {
    assert.equal(deliveredRow.session_id, session)
    if (typeof deliveredRow.jsonl_path !== 'string' || !existsSync(deliveredRow.jsonl_path)) return undefined
    const bytes = readFileSync(deliveredRow.jsonl_path, 'utf8')
    const transcript = bytes.slice(0, bytes.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
    const receipts = transcript.filter(record => record.type === 'user' && record.sessionId === session &&
      (record.message?.content === text || (Array.isArray(record.message?.content) &&
        record.message.content.some((part: any) => part.type === 'text' && part.text === text))))
    assert(receipts.length <= 1, 'duplicate exact worker receipt')
    return receipts[0]
  }

  async function enqueue(phase: string) {
    const text = `settle-window ${settleMs} ${phase} exact delivery`, acceptedAt = Date.now()
    const accepted = await queue.accept(key, { source: 'interject', sender: 'interject', text })
    assert.equal(accepted.status, 'accepted')
    await queue.append(key, { v: 1, kind: 'fixed', seq: accepted.seq, parts: [text] })
    return { text, seq: accepted.seq, acceptedAt }
  }

  async function delivered(phase: string, session: string, item: { text: string; seq: number }, run: { events: any[]; errors: unknown[] }, deadline = Date.now() + 30_000) {
    // AD can confirm UPS before the worker writes the transcript; await the
    // actual receipt too, rather than treating queue completion as take-in.
    try {
      await until(`${phase}: prompt delivery deadline missed`, async () => {
        const got = receipt(session, item.text, await row())
        const events = run.events.filter(event => event.type === 'item-delivered')
        if (!got || !queue.item(key, item.seq)?.delivered || !events.length) return false
        assert.equal(events.length, 1, `${phase}: duplicate delivered event`)
        assert.equal(events[0].seq, item.seq)
        assert(events[0].at <= deadline, `${phase}: engine delivered event missed deadline`)
        assert(Number.isFinite(Date.parse(got.timestamp)) && Date.parse(got.timestamp) <= deadline, `${phase}: exact worker receipt missed deadline`)
        return true
      }, Math.max(1, deadline - Date.now()))
    } catch (error) {
      const last = results.filter(result => result.phase === phase).at(-1)
      console.error(`SETTLE_WINDOW_AD_RESULT: phase=${phase} AD_Result=${JSON.stringify(last?.answer ?? null)} wait_reason=${last?.answer?.result?.wait?.reason ?? last?.answer?.wait?.reason ?? 'none'}`)
      throw error
    }
    assert.equal(run.errors.length, 0, `${phase}: production delivery error`)
    assert.equal(latch.isLatched(key), false)
    assert.equal(latchEvents.length, 0)
    assert.equal(notices.length, 0)
  }

  async function closeDelivery() {
    await engine.stop(); engine = undefined
    await queue.stop(); queue = undefined
  }

  async function deliver(phase: string, session: string) {
    const run = await openDelivery(phase), item = await enqueue(phase)
    engine.wake(key)
    await delivered(phase, session, item, run)
    await closeDelivery()
    console.log(`recorded: settle-window settle_ms=${settleMs} phase=${phase} delivered=1 held_notices=0`)
  }

  async function endPersona() {
    const current = await waiting()
    const life = captureLiveLife(current)
    // Harness-owned teardown, outside CSCB's delivery/latch decision path.
    await client.sendKeys({ instance_id: instance, text: '__CSCB_TEST_EXIT__' })
    await until('stub never reported ended', async () => (await row()).state === 'ended')
    await waitForLifeExit(life)
    live = false
  }

  function stubRecords(session: string): any[] {
    const file = join(stubDir!, `stub-claude-hooks.${session}.jsonl`)
    if (!existsSync(file)) return []
    const bytes = readFileSync(file, 'utf8')
    return bytes.slice(0, bytes.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
  }

  async function heldAcrossResume(session: string) {
    const phase = 'held-before-resume', run = await openDelivery(phase), item = await enqueue(phase)
    // Deterministic real lifecycle race: the engine has read a live own row
    // and saved its intent; end that launch at its actual dispatch boundary.
    // Every AD call/answer remains native. No synthetic row, store mutation,
    // hand-written SubmittedRecord, repeat send or wake override is involved.
    beforeEngineSend = endPersona
    await engine.tick(key)
    assert.equal(beforeEngineSend, undefined, `${phase}: engine never reached covered send`)
    const initial = results.filter(result => result.phase === phase && result.verb === 'send-keys')
    assert.equal(initial.length, 1, `${phase}: expected one production send`)
    assert.equal(initial[0]!.answer.class, 'held', `${phase}: AD did not retain custody`)
    assert.equal(initial[0]!.answer.final, false)
    assert.equal(initial[0]!.answer.wait?.reason, 'launch_ended', `${phase}: wrong AD wait reason`)
    assert.equal(queue.item(key, item.seq)?.delivered, false)
    const submitted = queue.item(key, item.seq).records.filter((record: any) => record.kind === 'submitted')
    assert.equal(submitted.length, 1)
    const intent = submitted[0]
    assert.equal(initial[0]!.answer.caller_uuid, intent.caller_uuid)
    assert.equal(initial[0]!.answer.request_id, intent.delivery_request_id)
    const sendsBeforeResume = sends.length
    await engine.stop(); engine = undefined
    const resumed = await sm.spawnForPersona(persona, config, true)
    live = true
    assert.equal(resumed.action, 'resumed', `${phase}: ended-row ladder did not resume`)
    // Before releasing this launch's SessionStart barrier, let the real
    // engine look up its saved pair. AD must carry it as agent_starting.
    const fresh = await readWindow(phase, async () => {
      run.start()
      await engine.tick(key)
      const pending = results.filter(result => result.phase === phase && result.verb === 'get-delivery').at(-1)?.answer
      assert.equal(pending?.lookup, 'found', `${phase}: Held pair lost during resume`)
      assert.equal(pending.result.class, 'held')
      assert.equal(pending.result.final, false)
      assert.equal(pending.result.wait?.reason, 'agent_starting', `${phase}: wrong pending-launch wait`)
      assert.equal(pending.result.caller_uuid, intent.caller_uuid)
      assert.equal(pending.result.request_id, intent.delivery_request_id)
      await engine.stop(); engine = undefined
    }, true)
    assert.equal(fresh.session_id, session, `${phase}: resume changed the Held conversation`)
    const report = lastReport!
    run.start()
    engine.wake(key)
    await delivered(phase, session, item, run, report.reportedAt + CARRIED_HELD_BOUND_MS)
    assert.equal(sends.length, sendsBeforeResume, `${phase}: delivery required another send after resume`)
    const finalIntent = queue.item(key, item.seq).records.filter((record: any) => record.kind === 'submitted')
    assert.deepEqual(finalIntent, submitted, `${phase}: engine replaced the Held request identity`)
    const hash = createHash('sha256').update(item.text).digest('hex')
    const records = stubRecords(session).filter(record => record.instance_id === instance && record.pid === report.pid)
    const takes = records.filter(record => record.command === 'covered-take-in')
    assert.equal(takes.length, 1, `${phase}: expected only the carried Message in the resumed launch`)
    assert.equal(takes[0].text_hash, hash)
    assert.equal(takes[0].event, 'FileChanged')
    const takeAt = records.indexOf(takes[0])
    assert.equal(records.slice(0, takeAt).filter(record => record.event === 'Stop' || record.command === 'working').length, 0,
      `${phase}: a new turn ended before the startup wake delivered the carried item`)
    console.log(`recorded: settle-window settle_ms=${settleMs} phase=${phase} delivered=1 bound_ms=${CARRIED_HELD_BOUND_MS} no_new_send=1 no_new_turn=1 held_notices=0`)
    await closeDelivery()
    return report
  }

  async function idleAfterStartup(session: string, report: { pid: number; hookCompletedAt: number }) {
    // More than AD's whole startup budget after the observed hook exit;
    // this send cannot borrow a lingering startup wake hint.
    await until('resume startup budget did not elapse', () => Date.now() > report.hookCompletedAt + STARTUP_WAKE_MS)
    const idle = await waiting()
    assert.equal(idle.session_id, session)
    const priorTakes = stubRecords(session).filter(record => record.pid === report.pid && record.command === 'covered-take-in').length
    assert.equal(priorTakes, 1, 'idle phase must follow exactly the carried item, without another foreground turn')
    const phase = 'idle-after-startup', run = await openDelivery(phase), before = sends.length
    const item = await enqueue(phase)
    engine.wake(key)
    await delivered(phase, session, item, run, item.acceptedAt + IDLE_DELIVERY_BOUND_MS)
    assert.equal(sends.length, before + 1, `${phase}: idle delivery required an extra send`)
    const ownSend = sends[before]!
    assert.equal(ownSend.phase, phase)
    assert.equal(typeof ownSend.request, 'string', `${phase}: engine fell back to raw input`)
    const records = stubRecords(session).filter(record => record.instance_id === instance && record.pid === report.pid)
    const takes = records.filter(record => record.command === 'covered-take-in')
    assert.equal(takes.length, 2, `${phase}: wrong resumed-launch Message count`)
    assert.equal(takes[1].text_hash, createHash('sha256').update(item.text).digest('hex'))
    assert.equal(takes[1].event, 'FileChanged')
    const previous = records.indexOf(takes[0]), current = records.indexOf(takes[1])
    assert.equal(records.slice(previous + 1, current).filter(record => record.event === 'UserPromptSubmit').length, 0,
      `${phase}: an unrelated turn supplied idle readiness`)
    console.log(`recorded: settle-window settle_ms=${settleMs} phase=${phase} delivered=1 bound_ms=${IDLE_DELIVERY_BOUND_MS} after_startup_ms=${item.acceptedAt - report.hookCompletedAt} held_notices=0`)
    await closeDelivery()
  }

  function reportLastResult() {
    const last = results.at(-1)
    console.error(`SETTLE_WINDOW_AD_RESULT: phase=${resultPhase} AD_Result=${JSON.stringify(last?.answer ?? null)} wait_reason=${last?.answer?.result?.wait?.reason ?? last?.answer?.wait?.reason ?? 'none'}`)
  }

  async function cleanupFailedLaunch() {
    // A broken wake may also retain a sentinel as Held. After a red verdict,
    // stop only this contained launch through AD, then prove its exit. This
    // cannot turn a failed delivery into a pass or unblock its queue.
    const current = await row()
    if (current.state !== 'ended' && current.state !== 'missing') {
      const life = captureLiveLife(current)
      const killed = await client.kill({ instance_id: instance })
      assert.equal(typeof killed.kill_sent, 'boolean', 'failed-launch cleanup has no kill result')
      await waitForLifeExit(life)
    }
    live = false
  }

  try {
    const fresh = await sm.spawnForPersona(persona, config, true)
    live = true
    assert.equal(fresh.action, 'spawned')
    const first = await readWindow('spawn')
    await deliver('spawn', first.session_id)
    await endPersona()
    // Same production ended-row collision/resume ladder as ordinary recovery.
    const resumed = await sm.spawnForPersona(persona, config, true)
    live = true
    assert.equal(resumed.action, 'resumed', 'normal ended-row recovery did not resume')
    const second = await readWindow('resume')
    assert.equal(second.session_id, first.session_id, 'resume changed the saved conversation')
    assert.equal(usedPids.size, 2, 'resume replayed the first launch barrier')
    await deliver('resume', second.session_id)
    const carriedReport = await heldAcrossResume(second.session_id)
    assert.equal(usedPids.size, 3, 'Held resume replayed an earlier launch barrier')
    await idleAfterStartup(second.session_id, carriedReport)
    await endPersona()
    assert.equal(latchEvents.length, 0)
    console.log(`recorded: settle-window settle_ms=${settleMs} PASS`)
  } catch (error) {
    reportLastResult()
    throw error
  } finally {
    observations = undefined
    await engine?.stop()
    await queue?.stop()
    // A failed custody assertion also releases its SessionStart barrier.
    try { if (live) await cleanupFailedLaunch() }
    finally {
      client.get = realGet
      client.sendKeys = realSend
      client.getDelivery = realLookup
      sm.setConflictLatch(undefined)
      unbind()
      episodes.close()
      closeClient()
    }
  }
}

await main().catch(error => {
  console.error(`SETTLE_WINDOW_FAIL: ${error instanceof Error ? error.message : 'fixture failure'}`)
  process.exitCode = 1
})
