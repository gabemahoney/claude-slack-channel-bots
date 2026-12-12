/** Image-only native custody observer/setup. No host client is imported. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: covered-custody-driver requires the CI image')
  process.exit(2)
}

let oracleError: (new (...args: any[]) => Error) | undefined
type CustodyStep = 'setup' | 'gate-files' | 'lookup' | 'row' | 'transcript' | 'barrier'
class CustodyStepError extends Error {
  constructor(readonly step: CustodyStep) { super('setup, transport or observation incomplete') }
}
function stepFailure(error: unknown, step: CustodyStep): never {
  if (error instanceof CustodyStepError || oracleError && error instanceof oracleError) throw error
  throw new CustodyStepError(step)
}
function atStep<T>(step: CustodyStep, action: () => T): T {
  try { return action() } catch (error) { return stepFailure(error, step) }
}
async function atAsyncStep<T>(step: CustodyStep, action: () => Promise<T>): Promise<T> {
  try { return await action() } catch (error) { return stepFailure(error, step) }
}
try {
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  for (const key of ['HOME', 'TMUX_TMPDIR', 'SLACK_STATE_DIR']) {
    assert(realpathSync(process.env[key]!).startsWith(root + sep), 'custody path escaped scenario')
  }
  assert(!process.env.TMUX && !process.env.TMUX_PANE, 'inherited tmux context')
  const directory = join(root, 'custody')
  assert(process.env.CUSTODY_DIR === directory, 'foreign custody directory')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  assert(realpathSync(directory) === directory, 'linked custody directory')
  const [phase, key, arg, rc] = process.argv.slice(2)
  const read = (name: string) => atStep('gate-files', () => JSON.parse(readFileSync(join(directory, name + '.json'), 'utf8')))
  const save = (name: string, data: unknown, once = false) => atStep('gate-files', () => writeFileSync(join(directory, name + '.json'),
    JSON.stringify(data), { mode: 0o600, flag: once ? 'wx' : 'w' }))
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  const identity = await import(join(pkg, 'src/persona-identity.ts'))
  const configModule = await import(join(pkg, 'src/config.ts'))
  const config = configModule.resolvePersonaConfig(JSON.parse(readFileSync(join(process.env.SLACK_STATE_DIR!, 'config.json'), 'utf8')), root)
  const persona = config.personas.find((p: any) => identity.personaKey(p.name) === key)
  assert(persona, 'missing custody persona')
  const instance = identity.personaInstanceId(key!)
  const work = realpathSync(persona.working_directory)
  assert(work.startsWith(root + sep), 'foreign custody work directory')
  const { gatePaths, releaseGate } = await import('./custody-gate.ts')
  const proof = await import('./covered-custody-proof.ts')
  const { nativeInputAdmission, nativeInputObservation } = await import('./native-input-proof.ts')
  oracleError = proof.CustodyEvidenceError
  const receipts = await import('../integration/fixtures/transcript-receipts.ts')
  const { debugLogRedactor } = await import('./real-debug-log.ts')
  const redact = debugLogRedactor(process.env)
  const evidence = (name: string, data: unknown) => {
    save(name, data)
    if (process.env.REAL_AGENT_EVIDENCE_DIR) {
      // Retain structured proof evidence, credential-masked before leaving scratch.
      writeFileSync(join(process.env.REAL_AGENT_EVIDENCE_DIR, 'custody-' + name + '.json'),
        redact(JSON.stringify(data)) + '\n', { mode: 0o600 })
    }
  }
  if (phase === 'setup') {
    assert(arg === 'current' || arg === 'abandon', 'invalid custody leg')
    const nonce = randomUUID(), label = key!.replaceAll('_', ''), now = Date.now()
    const ts = (n: number) => `${Math.floor(now / 1000)}.${String(now % 1000 * 1000 + n).padStart(6, '0')}`
    const call = (gate: string) => `Call ${proof.CUSTODY_TOOL} exactly once with gate="${gate}" and nonce="${nonce}". Wait for its result, then acknowledge OK and end your turn. Do not delegate or use other tools.`
    save('setup', { nonce, instance, key, name: persona.name, label, channel: 'D0' + label.toUpperCase(),
      sender: 'U0' + label.toUpperCase(), mode: arg, seed: call('seed'), head: {
        text: arg === 'current' ? call('head') : 'COVERED-ABANDONED-HEAD: Acknowledge OK and end your turn. Use no tools.', ts: ts(1) },
      successor: { text: 'COVERED-ABANDON-SUCCESSOR: Acknowledge OK and end your turn. Use no tools.', ts: ts(2) },
      pair: { caller_uuid: randomUUID(), delivery_request_id: 'custody-seed-' + nonce } }, true)
    writeFileSync(join(work, '.mcp.json'), JSON.stringify({ mcpServers: { custody_gate: {
      command: process.execPath, args: [join(import.meta.dir, 'custody-gate-mcp.ts')],
      env: { SCENARIO_ROOT: root, CUSTODY_DIR: directory, CSCB_PKG_DIR: pkg,
        HOME: process.env.HOME, TMUX_TMPDIR: process.env.TMUX_TMPDIR, SLACK_STATE_DIR: process.env.SLACK_STATE_DIR },
    } } }), { mode: 0o600, flag: 'wx' })
    process.exit(0)
  }
  const setup = read('setup')
  assert(setup.instance === instance && setup.key === key, 'foreign custody setup')
  if (phase === 'server') {
    assert(/^[1-9]\d*$/.test(arg!), 'invalid server PID')
    if (setup.mode === 'abandon' && existsSync(join(directory, 'successor.json'))) {
      // The second server checkpoint follows pre-restart quiet. Freeze its
      // full history and reminder before subsequent quiet polls overwrite it.
      save('restart', { successor: read('successor'), quiet: read('quiet') }, true)
    }
    appendFileSync(join(directory, 'servers'), arg + '\n', { mode: 0o600 }); process.exit(0)
  }
  if (phase === 'release') {
    assert(arg === 'seed' || arg === 'head', 'invalid release')
    // A proof file is published only after the exact live barrier oracle passed.
    read(arg === 'seed' ? 'held' : 'final-head')
    if (arg === 'seed' && setup.mode === 'abandon') { read('cli-first'); read('surface-first') }
    releaseGate(directory, arg, setup.nonce); process.exit(0)
  }
  const journalPath = join(process.env.SLACK_STATE_DIR!, 'queue', key + '.jsonl')
  const journal = () => receipts.jsonLines(journalPath)
  const item = (rows: any[], role: 'head' | 'successor') => {
    const matches = rows.filter(r => r.kind === 'accepted' && !r.compact && r.key?.chat_id === setup.channel
      && r.key?.ts === setup[role].ts && r.text === setup[role].text)
    assert(matches.length === 1, 'missing or duplicate exact Slack acceptance')
    return matches[0]
  }
  const surface = async (rows: any[]) => {
    const { buildMessageAbandonedNotice } = await import(join(pkg, 'src/delivery-notices.ts'))
    const slack = realpathSync(process.env.CUSTODY_SLACK!)
    assert(slack.startsWith(root + sep), 'foreign Slack record')
    if (process.env.REAL_AGENT_EVIDENCE_DIR) {
      // Keep the whole record even when this poll's proof fails. Redact each
      // line independently so a withheld credential header loses no other calls.
      writeFileSync(join(process.env.REAL_AGENT_EVIDENCE_DIR, 'custody-slack.jsonl'),
        readFileSync(slack, 'utf8').split('\n').map(redact).join('\n'), { mode: 0o600 })
    }
    const api = receipts.jsonLines(slack), seq = item(rows, 'head').seq
    proof.abandonmentSurfaceProof(rows, api, seq, { channel: setup.channel, ts: setup.head.ts, label: setup.label,
      notice: buildMessageAbandonedNotice(identity.renderPersonaRef(persona.name), setup.sender, true),
      plainNotice: buildMessageAbandonedNotice(identity.renderPersonaRef(persona.name), setup.sender) })
    return { seq, notice_exact: true, queued_retained: true, no_reminder: true }
  }
  if (phase === 'surface') {
    evidence('surface-first', await surface(journal())); process.exit(0)
  }
  if (phase === 'cli') {
    const { abandonMessageReport } = await import(join(pkg, 'src/abandon-message.ts'))
    assert(arg === 'first' || arg === 'again', 'invalid CLI proof')
    const seq = item(journal(), 'head').seq
    const expected = abandonMessageReport(arg === 'first'
      ? { status: 200, body: JSON.stringify({ ok: true, persona: persona.name, seq }) }
      : { status: 409, body: JSON.stringify({ reason: 'already-abandoned' }) })
    assert(Number(rc) === expected.exitCode && readFileSync(join(directory, 'cli.stdout'), 'utf8') === ''
      && readFileSync(join(directory, 'cli.stderr'), 'utf8') === expected.line + '\n', 'abandon CLI differs from exact production result')
    evidence('cli-' + arg, { exit: Number(rc), exact_stdout: true, exact_stderr: true, seq }); process.exit(0)
  }
  const { Client } = await import(import.meta.resolve('agent-director', join(pkg, 'src', 'agent-director-client.ts')))
  const singleton = await import(join(pkg, 'src/agent-director-client.ts'))
  const client = await Client.create({ storePath: singleton.DEFAULT_STORE_PATH, createIfMissing: false,
    callTimeoutMs: configModule.agentDirectorCallTimeoutMsOf(config), logger: { debug() {}, info() {}, warn() {}, error() {} } })
  try {
    const adapters = await receipts.packedReceiptAdapters(pkg)
    const target = { instance, cwd: work, covered: true }
    const projectRoot = join(realpathSync(process.env.HOME!), '.claude', 'projects')
    const row = async (admission = false, prior?: any) => atAsyncStep('row', async () => {
      const result = await client.get({ instance_id: instance })
      if (admission) nativeInputAdmission(result, target, prior)
      else {
        nativeInputObservation(read('seed-attempt').before.row, result, target)
        assert(resolve(result.jsonl_path).startsWith(projectRoot + sep)
          && realpathSync(result.jsonl_path) === resolve(result.jsonl_path), 'foreign native transcript')
      }
      return { row: result, at: Date.now() }
    })
    const entries = (r: any) => atStep('transcript', () => receipts.readTranscripts([r.jsonl_path], adapters, true))
    const calls = () => {
      const servers = new Set(readFileSync(join(directory, 'servers'), 'utf8').trim().split(/\s+/))
      assert(servers.size > 0, 'missing server provenance')
      const shim = realpathSync(process.env.CUSTODY_SHIM!)
      assert(shim.startsWith(root + sep), 'foreign shim')
      return receipts.readShimLog(shim).split('\n').filter(l => l.startsWith('call\t')).map(line => {
        const f = line.split('\t'); return { at: Number(f[1]) * 1000, ppid: f[3], words: receipts.shimWords(f[5]!) }
      }).filter(c => servers.has(c.ppid!))
    }
    const barrier = (before: any, after: any, lookupAt: number, gate: 'seed' | 'head') => atStep('barrier', () => {
      const paths = gatePaths(directory, gate)
      let entered
      try { entered = JSON.parse(readFileSync(paths.entered, 'utf8')) }
      catch { throw new proof.CustodyEvidenceError('native gate entry record unreadable') }
      return { before, after, lookupAt, gate, nonce: setup.nonce,
        entered, released: existsSync(paths.release),
        released_other: { [gate === 'seed' ? 'head' : 'seed']: existsSync(gatePaths(directory, gate === 'seed' ? 'head' : 'seed').release) },
        ended: existsSync(paths.ended), entries: entries(after.row) }
    })
    const lookup = async (intent: any) => atAsyncStep('lookup', async () => {
      const value = await client.getDelivery({ caller_uuid: intent.caller_uuid,
        delivery_request_id: intent.delivery_request_id })
      return { value, at: Date.now() }
    })
    const displayTime = (value: unknown): number => {
      if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return NaN
      const at = Date.parse(value)
      return Number.isFinite(at) && new Date(at).toISOString() === value ? at : NaN
    }
    const displayObservation = (r: any, earliest: number, stage: 'seed' | 'Held') => {
      if (r.idle_screen_availability !== 'available') throw new proof.CustodyEvidenceError(stage + ' row lacks idle_screen availability')
      const confirmation = r.confirmations?.displayed_state, at = displayTime(confirmation?.checked_at)
      if (confirmation?.status !== 'confirmed' || confirmation?.source !== 'pane'
        || !Number.isSafeInteger(earliest) || earliest < 0 || !Number.isFinite(at) || at < earliest)
        throw new proof.CustodyEvidenceError(stage + ' display observation not confirmed from the pane')
      const value = r.displayed_state ?? 'none'
      if (!['none', 'idle_screen', 'needs_intelligence'].includes(value))
        throw new proof.CustodyEvidenceError(stage + ' display observation has invalid value')
      return { value, checked_at: confirmation.checked_at }
    }
    if (phase === 'seed-ready') {
      save('seed-ready', await row(true))
    } else if (phase === 'seed') {
      const before = await row(true, read('seed-ready').row)
      save('seed-attempt', { ...setup.pair, before }, true)
      // Exactly one harness input. An uncertain result fails; no retry/resend.
      const result = await client.sendKeys({ instance_id: instance, text: setup.seed, send_mode: 'wait_turn',
        confirmed_delivery: true, ...setup.pair })
      save('seed-send', result)
    } else if (phase === 'before') {
      const seed = await lookup(setup.pair), after = await row()
      evidence('latest-before', { row: after, lookup: seed, native: entries(after.row) })
      const launch = proof.seedBindingProof(seed.value, setup.pair, after.row)
      const held = barrier(after, after, after.at, 'seed')
      proof.pendingToolProof(held, instance)
      const display = setup.mode === 'current' ? displayObservation(after.row, held.entered.at, 'seed') : undefined
      evidence('before', { ...after, launch, seed: seed.value, barrier: held, ...(display ? { display } : {}) })
    } else if (phase === 'held' || phase === 'final') {
      const role = phase === 'held' ? 'head' : arg
      assert(role === 'head' || role === 'successor', 'invalid custody item')
      const rows = journal(), accepted = item(rows, role)
      const intent = rows.find(r => r.seq === accepted.seq && r.kind === 'submitted')
      assert(intent, 'no durable submitted intent')
      const found = await lookup(intent), after = await row(), before = read('before')
      const native = entries(after.row)
      evidence('latest-' + phase, { row: after, lookup: found, journal: rows, calls: calls(), native })
      const held = phase === 'held' ? barrier(before, after, found.at, 'seed') : undefined
      const head = proof.coveredCustodyProof(rows, calls(), after.row, found.value, instance, accepted.seq,
        phase === 'final', before.launch, held)
      if (phase === 'held') {
        const display = setup.mode === 'current' ? displayObservation(after.row, displayTime(before.display?.checked_at), 'Held') : undefined
        if (display && display.value !== before.display?.value)
          throw new proof.CustodyEvidenceError('Held changed the occupied native display observation')
        if (setup.mode === 'abandon') item(rows, 'successor')
        save('head-history', head.records)
        evidence('held', { seq: accepted.seq, row: after, lookup: found, barrier: held, history: head.records, calls: calls(), ...(display ? { display } : {}) })
      } else {
        let active
        if (role === 'head') {
          proof.noLegacyHeadReceipt(after.row, native, head.text)
          active = barrier(after, after, after.at, 'head')
          proof.pendingToolProof(active, instance)
        } else {
          const takes = proof.nativeCustodyTakes(after.row, native, rows)
          assert(takes.filter(t => t.text_hash === proof.custodyHash(head.text)).length === 1, 'successor intake missing or duplicated')
          save('successor', { seq: accepted.seq, hash: proof.custodyHash(head.text), received_at: accepted.received_at,
            delivered_at: head.records.find(r => r.kind === 'delivered')!.at })
        }
        evidence('final-' + role, { seq: accepted.seq, row: after, lookup: found, history: head.records,
          barrier: active, calls: calls(), native: proof.ownNativeEntries(after.row, native) })
      }
    } else if (phase === 'quiet') {
      const after = await row(), rows = journal()
      const restart = setup.mode === 'abandon' && existsSync(join(directory, 'restart.json')) ? read('restart') : undefined
      const takes = restart ? proof.compactedSuccessorProof(rows, after.row, entries(after.row), restart.successor, restart.quiet,
        { chat_id: setup.channel, ts: setup.successor.ts }) : proof.nativeCustodyTakes(after.row, entries(after.row), rows)
      proof.custodyQuiet(rows, after.row, restart ? restart.successor.seq : item(rows, setup.mode === 'current' ? 'head' : 'successor').seq,
        restart ? restart.quiet.journal : rows)
      if (setup.mode === 'current') {
        const text = rows.find(r => r.seq === item(rows, 'head').seq && r.kind === 'fixed').parts[0]
        assert(takes.filter(t => t.text_hash === proof.custodyHash(text)).length === 1, 'current head native intake missing or duplicated')
      }
      evidence('quiet', { row: after, takes, journal: rows })
    } else if (phase === 'abandoned') {
      assert(['complete', 'reconnected', 'stopped'].includes(arg!), 'invalid abandonment checkpoint')
      const after = await row(), before = read('before'), rows = journal(), successor = read('successor')
      for (const field of ['instance_id', 'session_id', 'jsonl_path', 'cwd']) {
        assert(after.row[field] === before.row[field], 'restart changed the original native conversation')
      }
      const head = item(rows, 'head'), native = entries(after.row)
      const restart = arg === 'complete' ? undefined : read('restart')
      const takes = restart ? proof.compactedSuccessorProof(rows, after.row, native, restart.successor, restart.quiet,
        { chat_id: setup.channel, ts: setup.successor.ts }) : proof.nativeCustodyTakes(after.row, native, rows)
      const abandoned = rows.find(r => r.kind === 'abandoned' && r.seq === head.seq)
      assert(abandoned, 'missing local abandonment')
      const headHash = proof.custodyHash(rows.find(r => r.kind === 'fixed' && r.seq === head.seq).parts[0])
      assert(takes.filter(t => t.text_hash === headHash).every(t => t.at >= abandoned.at), 'head intake preceded local abandonment')
      const result = proof.coveredAbandonmentProof(rows, read('head-history'), calls(), takes,
        instance, head.seq, after.row.session_id, successor.hash)
      const surfaces = await surface(rows)
      evidence('abandoned-' + arg, { result, row: after, takes, journal: rows, calls: calls(),
        surfaces, native: proof.ownNativeEntries(after.row, native) })
    } else throw new Error('unknown custody phase')
    console.log('recorded: native custody ' + phase + (arg ? ' ' + arg : ''))
  } finally { client.close() }
} catch (error) {
  // Deliberately omit native/client error bodies, config and transcript text.
  const reason = oracleError && error instanceof oracleError ? error.message
    : (error instanceof CustodyStepError ? error.step : 'setup') + ': setup, transport or observation incomplete'
  console.error('FAIL: native custody phase lacks its required evidence: ' + reason)
  process.exitCode = 1
}
