/** Frozen bridge/0.19.1 bytes consumed by current production startup, reload and delivery. */
import { afterEach, expect, test } from 'bun:test'
import * as nodeFs from 'node:fs'
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { PersonaConfigInput } from '../src/config.ts'
import { readAppliedPersonaConfig } from '../src/reload.ts'
import { DEFAULT_CREDENTIALS_FS } from '../src/persona-credentials.ts'
import { parseSharedChannelState } from '../src/shared-channels.ts'
import { restoredAgentLine } from '../src/reload-plan.ts'
import { RETYPE_BACKOFF_MS } from '../src/delivery-constants.ts'
import { assertNoLeak, writtenFile } from './test-helpers/credentials.ts'
import { makeQueue, readQueue, queuePath, slackInput } from './test-helpers/delivery-queue.ts'
import { durableIo, heldStep } from './test-helpers/durable-io.ts'
import { makeDeferredWebApiCall } from './test-helpers/slack-stub.ts'
import { endedTurn, promptEntry, replyEntry, writeTranscript } from './test-helpers/working-row-panes.ts'
import { readThreads, threadPath } from './test-helpers/thread-memory.ts'
import { makeReloadHarness, NO_RUN_ACTIVITY, type ReloadHarness, type ReloadRun, type ReloadRunOptions } from './test-helpers/reload-harness.ts'
import { AGENT_UPGRADE_FIXTURES, AGENT_UPGRADE_REVISIONS, materializeAgentUpgrade, readAgentUpgradeManifest, sha256, withAgentUpgradeDelivery,
  type HistoricalBot, type UpgradeRelease } from './test-helpers/agent-selection-upgrade.ts'

const manifest = readAgentUpgradeManifest()
const harnesses: ReloadHarness[] = []
const runs: ReloadRun[] = []
afterEach(async () => {
  try { for (const run of runs) { expect(run.slackPosts()).toEqual([]); assertNoLeak(run.captured()) } }
  finally { for (const h of harnesses.splice(0)) await h.cleanup(); runs.length = 0 }
})

function arrange(release: UpgradeRelease) {
  const h = makeReloadHarness(); harnesses.push(h)
  const fixture = materializeAgentUpgrade(h, release)
  for (const [file, pin] of Object.entries(fixture.metadata.files)) {
    expect(sha256(readFileSync(join(fixture.evidence, file)))).toBe(pin.sha256)
    if (file.startsWith('state/')) expect(readFileSync(join(h.stateDir, file.slice(6))))
      .toEqual(readFileSync(join(fixture.evidence, file)))
  }
  const historical = readFileSync(join(fixture.evidence, 'config.json.last-applied'), 'utf8')
  expect(h.readRecord()!.toString()).toBe(historical.split(fixture.metadata.generationHome).join(h.home))
  expect(h.readConfig()).toEqual(readFileSync(join(fixture.evidence, 'config.json')))
  // The raw generation and the relocated copy above stay measured evidence.
  // Contemporary behavior tests declare Typed in a separate scratch copy;
  // neither bridge's Agent choice nor 0.19.1's absent Agent is changed.
  const input = withAgentUpgradeDelivery(fixture.input)
  const record = JSON.parse(h.readRecord()!.toString())
  const authority = structuredClone(record.personas)
  record.source = withAgentUpgradeDelivery(record.source)
  record.applied = withAgentUpgradeDelivery(record.applied)
  record.sourceBytesBase64 = Buffer.from(JSON.stringify(withAgentUpgradeDelivery(
    JSON.parse(Buffer.from(record.sourceBytesBase64, 'base64').toString()),
  ))).toString('base64')
  h.writeConfig(input); h.writeRecordBytes(JSON.stringify(record))
  expect(record.personas).toEqual(authority)
  expect(fixture.input.personas.every(p => !Object.hasOwn(p, 'agent_delivery'))).toBe(true)
  expect(historical).toBe(readFileSync(join(fixture.evidence, 'config.json.last-applied'), 'utf8'))
  return { h, ...fixture, input }
}

async function start(h: ReloadHarness, options: Pick<ReloadRunOptions, 'threadMemory' | 'slack' | 'lookupTimeoutMs'> = {}) {
  const reads: string[] = []
  const run = await h.startDetecting({ realLifecycle: true, realLaunch: true, delivery: true, threadMemory: {}, ...options,
    onReconnectEnter: (_key, register) => { register() },
    bringUpFs: { openFile(path) { reads.push(path); return DEFAULT_CREDENTIALS_FS.openFile(path) } } })
  runs.push(run)
  expect(run.outcome.kind).toBe('applied')
  await run.prepareQueued()
  return { run, reads }
}

function expectIdentity(h: ReloadHarness, run: ReloadRun, bot: HistoricalBot) {
  const authority = run.controller.sharedChannels()!
  expect(authority.incarnation(bot.key)).toBe(bot.incarnation)
  expect(authority.choice(bot.key, bot.channel)).toBe('thread_hybrid')
  expect(authority.channelStamp(bot.key, bot.channel)).toEqual({ kind: 'decided',
    incarnation: bot.incarnation, threadHybridSince: bot.threadHybridSince })
  expect(authority.snapshot().retiredIdentities).toEqual({})
  expect(h.rowOf(bot.key)?.sessionId).toBe(bot.sessionId)
  expect(run.retiredKeys.isRecorded(bot.key)).toBe(false)
  expect(run.oldLifeHolds.snapshot()).toEqual([])
  expect(run.composition!.agentDirectorCalls.filter(call => ['kill', 'delete', 'pause'].includes(call.verb))).toEqual([])
  expect(run.composition!.agentDirectorCalls.filter(call => call.verb === 'spawn' &&
    (call.reuse || call.result !== 'ErrInstanceIdCollision'))).toEqual([])
}

function expectRefused(h: ReloadHarness, run: ReloadRun, bot: HistoricalBot, reads: string[]) {
  expectIdentity(h, run, bot)
  expect(run.controller.applied()!.config.personas.find(p => p.key === bot.key)?.agentStatus).toBe('refused')
  expect(run.isUp(bot.key)).toBe(false)
  expect(run.composition!.agentDirectorCalls.filter(call => call.id === bot.instanceId)).toEqual([])
  expect(run.socketActivity(bot.key)).toEqual([])
  expect(run.delivery!.texts(bot.key)).toEqual([])
  expect(reads).not.toContain(join(h.home, 'personas', bot.key, 'credentials.json'))
  expect(run.tickCredentialsReads).not.toContain(join(h.home, 'personas', bot.key, 'credentials.json'))
  expect(readFileSync(queuePath(h.stateDir, bot.key))).toEqual(readFileSync(join(h.root, 'historical-evidence/state/queue', `${bot.key}.jsonl`)))
  expect(readFileSync(threadPath(h.stateDir, bot.key))).toEqual(readFileSync(join(h.root, 'historical-evidence/state/threads', `${bot.key}.jsonl`)))
}

function expectServed(h: ReloadHarness, run: ReloadRun, bot: HistoricalBot, resumed: boolean) {
  expectIdentity(h, run, bot)
  expect(run.isUp(bot.key)).toBe(true)
  expect(run.socketActivity(bot.key)).toEqual(['built credentials-1', 'started credentials-1', 'connected credentials-1'])
  expect(run.composition!.instanceCallsOf(bot.key).map(call => [call.verb, call.result])).toEqual([
    ['spawn', 'ErrInstanceIdCollision'], ...(resumed ? [['resume', 'ok']] : []),
  ])
  expect(run.composition!.agentDirector.resumeCalls.filter(call => call.instance_id === bot.instanceId).map(call => call.instance_id)).toEqual(resumed ? [bot.instanceId] : [])
  expect(run.threadMemory!.view(bot.key, bot.channel, bot.root)).toBe('joined')
  expect(run.threadMemory!.store(bot.key)?.storeId).toBe(bot.storeId)
  expect(readThreads(h.stateDir, bot.key).filter(record => record.kind === 'join')).toEqual([
    expect.objectContaining({ channel: bot.channel, root: bot.root,
      stamp: { incarnation: bot.incarnation, threadHybridSince: bot.threadHybridSince } }),
  ])
}

async function deliverRetained(h: ReloadHarness, run: ReloadRun, bots: HistoricalBot[]) {
  for (const bot of bots) run.registerSession(bot.key)
  await run.delivery!.until(() => bots.every(bot => run.delivery!.events.filter(event =>
    event.type === 'item-delivered' && event.key === bot.key).length === bot.messages.length), 30_000)
  for (const bot of bots) {
    const records = readQueue(h.stateDir, bot.key)
    expect(run.queue.openCount(bot.key)).toBe(0)
    const accepted = records.filter(record => record.kind === 'accepted' && !('compact' in record))
    expect(accepted.map(record => 'text' in record && record.text)).toEqual(bot.messages)
    const fixed = records.filter(record => record.kind === 'fixed')
    expect(fixed.map(record => record.seq)).toEqual([1, 2])
    expect(fixed.map(record => record.parts.join(''))).toEqual(bot.messages.map(text => expect.stringContaining(text)))
    expect(run.delivery!.texts(bot.key)).toEqual(fixed.flatMap(record => record.parts))
    expect(records.filter(record => record.kind === 'delivered').map(record => record.seq)).toEqual([1, 2])
    expect(records.filter(record => record.kind === 'sent').map(record => 'session_id' in record && record.session_id))
      .toEqual(expect.arrayContaining([bot.sessionId]))
    expect(records.filter(record => record.kind === 'sent').every(record => 'session_id' in record && record.session_id === bot.sessionId)).toBe(true)
    expect(run.delivery!.transcripts(bot.key)).toEqual([h.rowOf(bot.key)!.transcriptPath!])
    expect(readFileSync(h.rowOf(bot.key)!.transcriptPath!, 'utf8')).toContain(`Earlier conversation with ${bot.key}`)
    expectIdentity(h, run, bot)
  }
  expect(run.delivery!.errors).toEqual([])
  assertNoLeak(run.captured())
}

function peerActivity(run: ReloadRun, key: string) {
  return { sockets: run.socketActivity(key), builds: run.slack.buildsOf(key).length, calls: run.slackCalls()[key] ?? [] }
}

async function confirmAgent(h: ReloadHarness, run: ReloadRun, input: PersonaConfigInput, key: string, supported = true) {
  const candidate: PersonaConfigInput = { ...input, personas: input.personas.map(p => {
    if (p.name !== key) return p
    if (p.agent === 'codex') throw new Error('historical upgrade fixture must not contain Codex')
    const changed = { ...p, agent: 'claude' as const }
    if (!supported) Reflect.deleteProperty(changed, 'agent')
    return changed
  }) }
  const cp = run.checkpoint(), adBefore = [...run.composition!.agentDirectorCalls]
  const previews = run.previewEmissionCount(), wasUp = run.isUp(key)
  h.writeConfig(candidate)
  await run.ticks.tick()
  const activity = run.since(cp)
  expect(activity).toEqual({ ...NO_RUN_ACTIVITY, logs: activity.logs, writes: activity.writes })
  expect(activity.writes.filter(write => write.path === h.paths.pending)).toEqual([{ path: h.paths.pending, ok: true }])
  expect(activity.writes.every(write => write.path === h.paths.pending || write.path === h.paths.lastApplied)).toBe(true)
  expect(h.pendingLines()).toEqual(run.lastPreviewText())
  expect(run.previewEmissionCount()).toBe(previews + 1)
  if (supported) expect(h.pendingLines()).toContain(restoredAgentLine({ key, name: key, index: input.personas.findIndex(p => p.name === key) }, 'claude'))
  expect(run.composition!.agentDirectorCalls).toEqual(adBefore)
  expect(run.isUp(key)).toBe(wasUp)
  expect(run.slackPosts()).toEqual([])
  assertNoLeak(run.captured({ pending: writtenFile(h.paths.pending) }))
  const peers = input.personas.filter(p => p.name !== key).map(p => [p.name, peerActivity(run, p.name)] as const)
  const applying = run.checkpoint(), sockets = run.socketActivity(key).length
  const action = h.rowOf(key)?.state === 'ended' ? 'resumed' : 'reconnected'
  h.confirm(); await run.ticks.tick()
  expect(run.since(applying).lifecycle).toEqual([
    { op: 'update-in-place', key, via: 'apply', settings: ['agent'] },
    ...(supported ? [{ op: 'launch', key, via: 'apply', action } as const] : []),
  ])
  for (const [peer, before] of peers) expect(peerActivity(run, peer)).toEqual(before)
  expect(run.socketActivity(key).slice(sockets)).toEqual(supported
    ? ['built', 'started', 'connected'].map(event => `${event} ${h.credentialsLabel(key)}`)
    : ['discarded', 'disconnected'].map(event => `${event} ${h.credentialsLabel(key)}`))
  expect(run.isUp(key)).toBe(supported)
  expect(run.slackPosts()).toEqual([])
  expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(candidate)
  return candidate
}

test.each(['bridge', '0.19.1'] as const)('%s frozen files have pinned historical provenance and nonempty per-Bot evidence', release => {
  const entry = manifest.cases[release]
  expect(entry.commit).toBe(AGENT_UPGRADE_REVISIONS[release])
  expect(entry.bots.map(bot => [bot.key, bot.sessionId])).toEqual([
    ['alpha', '88be7ac0-526f-4810-89c5-00a11a000001'], ['bravo', '39ff7ac0-526f-4810-89c5-00b22b000002'],
  ])
  const dir = join(AGENT_UPGRADE_FIXTURES, release)
  const allFiles = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  expect(allFiles).toHaveLength(7)
  expect(Object.keys(entry.files).sort()).toEqual(['config.json', 'config.json.last-applied',
    'state/queue/alpha.jsonl', 'state/queue/bravo.jsonl', 'state/thread-memory-seal.json', 'state/threads/alpha.jsonl', 'state/threads/bravo.jsonl'])
  for (const [file, pin] of Object.entries(entry.files)) {
    expect(sha256(readFileSync(join(dir, file)))).toBe(pin.sha256)
    expect(pin.producer).toContain(file.startsWith('state/queue/') ? 'createDeliveryQueue/accept'
      : file.startsWith('state/threads/') ? 'createThreadMemory/activate/saveJoins'
        : file.endsWith('thread-memory-seal.json') ? 'createThreadMemorySeal/loadAtStart/writeShutdown'
        : file.endsWith('last-applied') ? 'initialSharedChannelState/serializeSharedChannelState' : 'parsePersonaConfigBytes')
  }
  const bytes = readFileSync(join(dir, 'config.json.last-applied'))
  const state = parseSharedChannelState(bytes, join(dir, 'config.json.last-applied'), { home: entry.generationHome })!
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
  expect(state.source).toEqual(config); expect(state.applied).toEqual(config)
  expect(Buffer.from(state.sourceBytesBase64, 'base64')).toEqual(readFileSync(join(dir, 'config.json')))
  for (const declaration of [config, state.source, state.applied]) for (const bot of declaration.personas) {
    expect(Object.hasOwn(bot, 'agent')).toBe(release === 'bridge')
    if (release === 'bridge') expect(bot.agent).toBe('claude')
    expect(bot.credentials_file).toStartWith('~/'); expect(bot.working_directory).toStartWith('~/')
  }
  for (const bot of entry.bots) {
    expect(state.personas[bot.key]!.incarnation).toBe(bot.incarnation)
    expect(readQueue(join(dir, 'state'), bot.key).filter(r => r.kind === 'accepted')).toHaveLength(2)
    expect(readThreads(join(dir, 'state'), bot.key).filter(r => r.kind === 'join')).toHaveLength(1)
  }
  if (release === 'bridge') expect(entry.files['config.json.last-applied']!.producer).toContain('commitReview')
  assertNoLeak({ manifest: entry, files: writtenFile(dir) })
})

test('bridge confirmation retains each Conversation, queue and Thread Memory through start and CSCB-only restart', async () => {
  const { h, metadata, sealFs } = arrange('bridge')
  const first = await start(h, { threadMemory: { sealFs } })
  for (const bot of metadata.bots) expectServed(h, first.run, bot, bot.state === 'ended')
  const sessions = metadata.bots.map(bot => h.rowOf(bot.key))
  const applied = readAppliedPersonaConfig(h.paths.config, h.home)
  expect(applied.personas.map(p => [p.key, p.agentStatus])).toEqual([['alpha', 'supported'], ['bravo', 'supported']])
  await deliverRetained(h, first.run, metadata.bots)
  const transcripts = metadata.bots.map(bot => readFileSync(h.rowOf(bot.key)!.transcriptPath!))
  await first.run.stop()
  const second = await start(h, { threadMemory: { sealFs } })
  for (const [index, bot] of metadata.bots.entries()) {
    expectServed(h, second.run, bot, false)
    expect(h.rowOf(bot.key)).toEqual(sessions[index])
    second.run.registerSession(bot.key)
    // A current message exercises the same retained session after the process restart;
    // the historical FIFO was consumed, never copied or accepted again.
    expect((await second.run.accept(bot.key, { source: 'interject', text: `${bot.key} after restart`, sender: 'operator' })).status).toBe('accepted')
  }
  await second.run.delivery!.until(() => metadata.bots.every(bot => second.run.queue.openCount(bot.key) === 0), 30_000)
  for (const [index, bot] of metadata.bots.entries()) {
    const transcript = readFileSync(h.rowOf(bot.key)!.transcriptPath!)
    expect(transcript.subarray(0, transcripts[index]!.length)).toEqual(transcripts[index]!)
    expect(second.run.delivery!.texts(bot.key)).toHaveLength(1)
    expect(second.run.delivery!.texts(bot.key)[0]).toContain(`${bot.key} after restart`)
    expect(readQueue(h.stateDir, bot.key).filter(r => r.kind === 'sent').every(r => 'session_id' in r && r.session_id === bot.sessionId)).toBe(true)
    expectIdentity(h, second.run, bot)
  }
  expect(second.run.delivery!.errors).toEqual([])
})

test('0.19.1 Agent omissions are isolated with contemporary Typed declarations, then selective confirmation and mixed restart restore the original Conversations', async () => {
  const { h, metadata, input, sealFs } = arrange('0.19.1')
  const [alpha, bravo] = metadata.bots as [HistoricalBot, HistoricalBot]
  const initialRecord = h.readRecord()
  const originalRows = metadata.bots.map(bot => h.rowOf(bot.key))
  const first = await start(h, { threadMemory: { sealFs } })
  expect(h.readRecord()).toEqual(initialRecord)
  for (const bot of metadata.bots) expectRefused(h, first.run, bot, first.reads)
  expect(first.reads).toEqual([])
  expect(metadata.bots.map(bot => h.rowOf(bot.key))).toEqual(originalRows)
  let working = await confirmAgent(h, first.run, input, alpha.key)
  expectServed(h, first.run, alpha, false)
  expectRefused(h, first.run, bravo, first.reads)
  // No MCP session yet: retain alpha's queue for the mixed-start proof.
  expect(first.run.delivery!.texts(alpha.key)).toEqual([])
  await first.run.stop()
  const mixed = await start(h, { threadMemory: { sealFs } })
  expectServed(h, mixed.run, alpha, false)
  expectRefused(h, mixed.run, bravo, mixed.reads)
  expect(readAppliedPersonaConfig(h.paths.config, h.home).personas.map(p => p.agentStatus)).toEqual(['supported', 'refused'])
  await deliverRetained(h, mixed.run, [alpha])
  expectRefused(h, mixed.run, bravo, mixed.reads)
  const alphaTexts = [...mixed.run.delivery!.texts(alpha.key)]
  const alphaSlack = peerActivity(mixed.run, alpha.key)
  const alphaCalls = mixed.run.composition!.agentDirectorCalls.filter(call => call.id === alpha.instanceId)
  working = await confirmAgent(h, mixed.run, working, bravo.key)
  expectServed(h, mixed.run, bravo, true)
  expect(mixed.run.composition!.agentDirectorCalls.filter(call => call.id === alpha.instanceId)).toEqual(alphaCalls)
  // A refused-at-start journal must become delivery work on restoration,
  // without a new acceptance, manual queue load, or another CSCB restart.
  expect(mixed.run.queued(bravo.key).map(item => item.accepted.text)).toEqual(bravo.messages)
  await deliverRetained(h, mixed.run, [bravo])
  expect(mixed.run.delivery!.texts(alpha.key)).toEqual(alphaTexts)
  expect(peerActivity(mixed.run, alpha.key)).toEqual(alphaSlack)
  expect(metadata.bots.map(bot => h.rowOf(bot.key)?.sessionId)).toEqual(metadata.bots.map(bot => bot.sessionId))
  expect(JSON.parse(h.readRecord()!.toString()).source).toEqual(working)
  for (const bot of metadata.bots) expectIdentity(h, mixed.run, bot)
})

// Fault cases use current production-written journals, separate from the frozen
// historical evidence above. They exercise real confirmation, not a lifetime reset.
const RETAINED_SLACK = ['retained Slack first', 'retained Slack second']
async function recoveryFixture() {
  const h = makeReloadHarness(); harnesses.push(h)
  const personas = ['alpha', 'bravo'].map((key, index) => h.persona(key, {
    agent_delivery: 'typed',
    claude_config_dir: join(h.home, key, 'config'),
    channels: [{ id: `CRECOVER${index + 1}`, delivery: 'all' }], permission_prompts: `CRECOVER${index + 1}`,
  }))
  h.materialize(...personas)
  for (const [index, persona] of personas.entries()) {
    mkdirSync(persona.claude_config_dir!, { recursive: true })
    const transcript = join(h.home, persona.name, 'conversation.jsonl')
    writeTranscript(transcript, [...endedTurn(), promptEntry(`Earlier conversation with ${persona.name}`), replyEntry()])
    h.seedRow(persona, { state: 'waiting', sessionId: manifest.cases['0.19.1'].bots[index]!.sessionId, transcriptPath: transcript })
  }
  const refused = { ...personas[1]! }; Reflect.deleteProperty(refused, 'agent')
  const input: PersonaConfigInput = { channel_mode: 'strict', resume_enabled: true, personas: [personas[0]!, refused] }
  h.writeConfig(input); h.writeRecord(input)
  const queue = await makeQueue(h.stateDir)
  try {
    for (const [index, text] of RETAINED_SLACK.entries()) {
      const ts = `1700000500.00000${index + 1}`
      expect(await queue.accept('bravo', slackInput({ text, channel: 'CRECOVER2', user: `URETAINED${index + 1}`,
        ts, key: { chat_id: 'CRECOVER2', ts } }))).toMatchObject({ status: 'accepted', seq: index + 1 })
    }
  } finally { await queue.stop() }
  return { h, input }
}

async function settledWhen(predicate: () => boolean) {
  for (let i = 0; i < 1_000 && !predicate(); i++) await new Promise<void>(resolve => setImmediate(resolve))
  expect(predicate()).toBe(true)
}

function retainedLife(h: ReloadHarness, run: ReloadRun) {
  return { row: h.rowOf('bravo'), authority: run.controller.sharedChannels()!.snapshot().personas.bravo }
}

async function peerProgress(run: ReloadRun) {
  expect((await run.accept('alpha', { source: 'interject', sender: 'operator', text: 'supported peer progresses' })).status).toBe('accepted')
  await run.delivery!.until(() => run.delivery!.events.some(e => e.type === 'item-delivered' && e.key === 'alpha'), 30_000)
  expect(run.delivery!.texts('alpha')).toEqual([expect.stringContaining('supported peer progresses')])
}

async function expectRecoveredSlack(h: ReloadHarness, run: ReloadRun) {
  await run.delivery!.until(() => run.delivery!.events.filter(e => e.type === 'item-delivered' && e.key === 'bravo').length === 2, 30_000)
  const records = readQueue(h.stateDir, 'bravo')
  expect(records.filter(r => r.kind === 'accepted' && !('compact' in r)).map(r => [r.seq, 'text' in r && r.text]))
    .toEqual(RETAINED_SLACK.map((text, index) => [index + 1, text]))
  const parts = RETAINED_SLACK.flatMap((text, index) => {
    const fixed = records.filter(r => r.kind === 'fixed').filter(r => r.seq === index + 1)
    expect(fixed).toHaveLength(1)
    expect(fixed[0]!.parts.join('')).toContain(text)
    return fixed[0]!.parts
  })
  expect(run.delivery!.texts('bravo')).toEqual(parts)
  expect(records.filter(r => r.kind === 'delivered').map(r => r.seq)).toEqual([1, 2])
  const sent = records.filter(r => r.kind === 'sent')
  expect(sent.length).toBeGreaterThan(0)
  expect(sent.every(r => 'session_id' in r && r.session_id === manifest.cases['0.19.1'].bots[1]!.sessionId)).toBe(true)
  expect(readFileSync(h.rowOf('bravo')!.transcriptPath!, 'utf8')).toContain('Earlier conversation with bravo')
  expect(run.queue.openCount('bravo')).toBe(0)
  expect(run.delivery!.errors).toEqual([])
  expect(run.retiredKeys.isRecorded('bravo')).toBe(false)
  expect(run.oldLifeHolds.snapshot()).toEqual([])
  expect(run.composition!.agentDirectorCalls.filter(call => ['kill', 'delete', 'pause'].includes(call.verb) ||
    call.verb === 'spawn' && (call.reuse || call.result !== 'ErrInstanceIdCollision'))).toEqual([])
}

test.each(['lookup', 'queued-write'] as const)('confirmed re-refusal during recovered %s preserves the journal until same-identity restoration', async boundary => {
  const { h, input } = await recoveryFixture()
  const lookup = makeDeferredWebApiCall(), writing = heldStep(), reached = heldStep()
  let armed = false
  const io = durableIo({ before(step) {
    if (armed && boundary === 'queued-write' && step.op === 'fsync' && step.path === queuePath(h.stateDir, 'bravo')) {
      armed = false; reached.release(); return writing.promise
    }
  } })
  const { run } = await start(h, { threadMemory: { queueFs: io.fs }, lookupTimeoutMs: 60_000 })
  const before = retainedLife(h, run)
  run.registerSession('alpha')
  if (boundary === 'lookup') run.stub('bravo').script.info.push(lookup.outcome)
  try {
    armed = true
    let working = await confirmAgent(h, run, input, 'bravo')
    if (boundary === 'lookup') {
      await run.clock.flush()
      await settledWhen(() => run.stub('bravo').calls.conversationsInfo.length === 1)
    }
    else { await reached.promise; await run.clock.flush() }
    expect(run.stub('bravo').calls.usersInfo).toHaveLength(2)
    expect(run.delivery!.owns('bravo', 1)).toBe(true)
    expect(run.delivery!.owns('bravo', 2)).toBe(true)
    working = await confirmAgent(h, run, working, 'bravo', false)
    expect(retainedLife(h, run)).toEqual(before)
    const journal = readFileSync(queuePath(h.stateDir, 'bravo'))
    const named = run.composition!.agentDirectorCalls.filter(call => call.id === 'cscb_bravo')
    const texts = [...run.delivery!.texts('bravo')]
    if (boundary === 'queued-write') expect(readQueue(h.stateDir, 'bravo').filter(r => r.kind === 'fixed').map(r => r.seq)).toEqual([1])
    else expect(readQueue(h.stateDir, 'bravo').filter(r => r.kind === 'fixed')).toEqual([])
    lookup.settle({ kind: 'ok', result: { channel: { id: 'CRECOVER2', name: 'retained-channel' } } })
    writing.release()
    await settledWhen(() => !run.delivery!.owns('bravo', 1) && !run.delivery!.owns('bravo', 2))
    await run.clock.advance(RETYPE_BACKOFF_MS.at(-1)! * 2)
    await peerProgress(run)
    expect(readFileSync(queuePath(h.stateDir, 'bravo'))).toEqual(journal)
    expect(run.queue.item('bravo', 2)?.fixed).toBeUndefined()
    expect(run.delivery!.texts('bravo')).toEqual(texts)
    expect(texts).toEqual([])
    expect(run.composition!.agentDirectorCalls.filter(call => call.id === 'cscb_bravo')).toEqual(named)
    expect(retainedLife(h, run)).toEqual(before)
    await confirmAgent(h, run, working, 'bravo')
    run.registerSession('bravo')
    await expectRecoveredSlack(h, run)
    expect(retainedLife(h, run)).toEqual(before)
    expect(run.delivery!.texts('alpha')).toEqual([expect.stringContaining('supported peer progresses')])
  } finally { if (!lookup.settled) lookup.settle(); writing.release() }
})

test('confirmed restoration retries a first-read failure before replay, then delivers retained work without another operator action', async () => {
  const { h, input } = await recoveryFixture()
  const path = queuePath(h.stateDir, 'bravo'), original = readFileSync(path)
  let failing = true, reads = 0
  const queueFs = { ...nodeFs, readFileSync(...args: Parameters<typeof nodeFs.readFileSync>) {
    if (String(args[0]) === path) {
      reads++
      if (failing) throw Object.assign(new Error('injected first journal read failure'), { code: 'EIO' })
    }
    return nodeFs.readFileSync(...args)
  } } as typeof nodeFs
  const { run } = await start(h, { threadMemory: { queueFs } })
  const before = retainedLife(h, run)
  expect(reads).toBe(0)
  run.registerSession('alpha')
  await confirmAgent(h, run, input, 'bravo')
  await settledWhen(() => reads > 0)
  expect(run.queue.items('bravo')).toEqual([])
  expect(run.delivery!.owns('bravo', 1)).toBe(false)
  expect(readFileSync(path)).toEqual(original)
  run.registerSession('bravo')
  const named = run.composition!.agentDirectorCalls.filter(call => call.id === 'cscb_bravo')
  await peerProgress(run)
  expect(readFileSync(path)).toEqual(original)
  expect(run.delivery!.texts('bravo')).toEqual([])
  expect(run.composition!.agentDirectorCalls.filter(call => call.id === 'cscb_bravo')).toEqual(named)
  const failedReads = reads, applies = run.appliedConfigs.length
  failing = false
  // Only the real engine/clock is driven: no confirm, restart, load, accept or prepare for bravo.
  await expectRecoveredSlack(h, run)
  expect(reads).toBeGreaterThan(failedReads)
  expect(run.appliedConfigs).toHaveLength(applies)
  expect(retainedLife(h, run)).toEqual(before)
  expect(run.delivery!.texts('alpha')).toEqual([expect.stringContaining('supported peer progresses')])
})
