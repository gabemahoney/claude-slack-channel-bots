/** Image-only burst/switch observer. Never imported by host tests. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: burst-driver requires the CI image')
  process.exit(2)
}
try {
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  for (const key of ['HOME', 'TMUX_TMPDIR', 'SLACK_STATE_DIR']) {
    assert(realpathSync(process.env[key]!).startsWith(root + sep), 'burst path escaped scenario')
  }
  assert(!process.env.TMUX && !process.env.TMUX_PANE, 'inherited tmux context')
  const directory = join(root, 'custody')
  assert(process.env.CUSTODY_DIR === directory, 'foreign burst directory')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  assert(realpathSync(directory) === directory, 'linked burst directory')
  const [phase, key, arg, timing] = process.argv.slice(2)
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  const identity = await import(join(pkg, 'src/persona-identity.ts'))
  const configuration = await import(join(pkg, 'src/config.ts'))
  const config = configuration.resolvePersonaConfig(JSON.parse(readFileSync(join(process.env.SLACK_STATE_DIR!, 'config.json'), 'utf8')), root)
  const persona = config.personas.find((p: any) => identity.personaKey(p.name) === key)
  assert(persona, 'missing burst persona')
  const instance = identity.personaInstanceId(key!), work = realpathSync(persona.working_directory)
  assert(work.startsWith(root + sep), 'foreign burst work directory')
  const receipts = await import('../integration/fixtures/transcript-receipts.ts')
  const custody = await import('./covered-custody-proof.ts')
  const proof = await import('./burst-proof.ts')
  const switches = await import('./burst-switch-proof.ts')
  const { gatePaths, releaseGate } = await import('./custody-gate.ts')
  const { nativeInputAdmission } = await import('./native-input-proof.ts')
  const { debugLogRedactor } = await import('./real-debug-log.ts')
  const redact = debugLogRedactor(process.env)
  const read = (name: string) => JSON.parse(readFileSync(join(directory, name + '.json'), 'utf8'))
  const save = (name: string, value: unknown) => {
    const text = JSON.stringify(value)
    writeFileSync(join(directory, name + '.json'), text, { mode: 0o600 })
    if (process.env.REAL_AGENT_EVIDENCE_DIR) writeFileSync(join(process.env.REAL_AGENT_EVIDENCE_DIR, 'burst-' + name + '.json'),
      redact(text) + '\n', { mode: 0o600 })
  }
  if (phase === 'setup') {
    assert(['burst', 'switch', 'legacy'].includes(arg!) && ['next_step', 'after_turn'].includes(timing!), 'invalid burst setup')
    const nonce = randomUUID(), label = key!.replaceAll('_', ''), now = Date.now()
    const ts = (n: number) => `${Math.floor(now / 1000)}.${String(now % 1000 * 1000 + n).padStart(6, '0')}`
    const seed = arg === 'burst'
      ? `Run these tools sequentially in this one turn: Bash command printf burst-start; ${custody.CUSTODY_TOOL} with gate="seed", nonce="${nonce}"; then ${custody.CUSTODY_TOOL} with gate="head", nonce="${nonce}". Each call exactly once. The first gate's generic end-turn instruction does not replace this sequence. Only after head returns acknowledge OK and end the turn. Never delegate, parallelize or retry.`
      : `Call ${custody.CUSTODY_TOOL} exactly once with gate="seed", nonce="${nonce}". Wait for its result, acknowledge OK and end the turn. Never retry, including after an interrupted call. Do not delegate.`
    save('setup', { instance, key, nonce, mode: arg, timing, channel: 'D0' + label.toUpperCase(), seed,
      messages: [1, 2, 3, 4].map(n => ({ text: `BURST-${nonce}-${n}: Acknowledge OK. Keep any explicitly requested tool sequence running; do not retry interrupted tools.`, ts: ts(n) })),
      pair: { caller_uuid: randomUUID(), delivery_request_id: 'burst-seed-' + nonce } })
    writeFileSync(join(work, '.mcp.json'), JSON.stringify({ mcpServers: { custody_gate: {
      command: process.execPath, args: [join(import.meta.dir, 'custody-gate-mcp.ts')], env: {
        SCENARIO_ROOT: root, CUSTODY_DIR: directory, CSCB_PKG_DIR: pkg,
        HOME: process.env.HOME, TMUX_TMPDIR: process.env.TMUX_TMPDIR, SLACK_STATE_DIR: process.env.SLACK_STATE_DIR,
      },
    } } }), { mode: 0o600, flag: 'wx' })
    process.exit(0)
  }
  const setup = read('setup')
  assert(setup.instance === instance && setup.key === key, 'foreign burst setup')
  if (phase === 'server') {
    assert(/^[1-9]\d*$/.test(arg!), 'invalid server PID')
    save('server', { pid: arg }); process.exit(0)
  }
  if (phase === 'release') {
    assert(arg === 'seed' || arg === 'head', 'invalid burst gate')
    read(arg === 'seed' ? 'held' : 'head')
    releaseGate(directory, arg, setup.nonce); process.exit(0)
  }
  receipts.captureReceiptJournal(process.env.SLACK_STATE_DIR!, key!)
  const journal = () => receipts.receiptJournal(process.env.SLACK_STATE_DIR!, key!)
  const seqs = (rows: any[], count = 3) => setup.messages.slice(0, count).map((m: any) => {
    const matches = rows.filter(r => r.kind === 'accepted' && !r.compact && r.key?.chat_id === setup.channel
      && r.key?.ts === m.ts && r.text === m.text)
    assert(matches.length === 1, 'missing or duplicate exact Slack acceptance')
    return matches[0].seq as number
  })
  const { Client } = await import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-client.ts')))
  const singleton = await import(join(pkg, 'src/agent-director-client.ts'))
  const client = await Client.create({ storePath: singleton.DEFAULT_STORE_PATH, createIfMissing: false,
    callTimeoutMs: configuration.agentDirectorCallTimeoutMsOf(config), logger: { debug() {}, info() {}, warn() {}, error() {} } })
  try {
    const adapters = await receipts.packedReceiptAdapters(pkg)
    const row = async () => {
      const r = await client.get({ instance_id: instance })
      assert(r.instance_id === instance && r.agent === 'claude' && realpathSync(r.cwd) === work, 'foreign burst row')
      assert(typeof r.session_id === 'string' && r.session_id.length && typeof r.jsonl_path === 'string'
        && resolve(r.jsonl_path).startsWith(join(realpathSync(process.env.HOME!), '.claude/projects') + sep)
        && realpathSync(r.jsonl_path) === resolve(r.jsonl_path), 'foreign burst transcript')
      return { row: r, at: Date.now() }
    }
    const entries = (r: any) => receipts.readTranscripts([r.jsonl_path], adapters, true)
    const lookup = async (intent: any) => ({ value: await client.getDelivery({ caller_uuid: intent.caller_uuid,
      delivery_request_id: intent.delivery_request_id }), at: Date.now() })
    const barrier = (before: any, after: any, lookupAt: number, gate: 'seed' | 'head') => {
      const paths = gatePaths(directory, gate)
      return { before, after, lookupAt, gate, nonce: setup.nonce,
        entered: JSON.parse(readFileSync(paths.entered, 'utf8')), released: existsSync(paths.release),
        ended: existsSync(paths.ended), released_other: { seed: existsSync(gatePaths(directory, 'seed').release) },
        entries: entries(after.row) }
    }
    const audit = (native: any[], expectedCount: number) => receipts.auditReceipts({ stateDir: process.env.SLACK_STATE_DIR!, key: key!,
      shimLog: process.env.CUSTODY_SHIM!, transcripts: [...new Set(native.map(e => e.path))], expectedCount,
      exactOneTakeIn: true }, native, adapters)
    const calls = () => receipts.readShimLog(process.env.CUSTODY_SHIM!).split('\n').filter(l => l.startsWith('call\t')).map(line => {
      const f = line.split('\t'); return { at: Number(f[1]) * 1000, ppid: f[3], words: receipts.shimWords(f[5]!) }
    }).filter(c => c.ppid === read('server').pid)
    const snapshot = async (selected: number[], original = false) => {
      const rows = journal(), held = original ? read('held') : undefined
      const intents = selected.map(seq => (held?.journal ?? rows).find((r: any) => r.kind === 'submitted' && r.seq === seq))
      const lookups = await Promise.all(intents.map(intent => lookup(intent)))
      const after = await row()
      return { journal: rows, row: after.row, entries: entries(after.row), calls: calls(), lookups }
    }
    if (phase === 'ready') {
      const before = await row()
      nativeInputAdmission(before.row, { instance, cwd: work, covered: true })
      save('ready', before)
    } else if (phase === 'seed') {
      const before = await row()
      nativeInputAdmission(before.row, { instance, cwd: work, covered: true }, read('ready').row)
      save('seed-attempt', before)
      save('seed-send', await client.sendKeys({ instance_id: instance, text: setup.seed,
        send_mode: 'wait_turn', confirmed_delivery: true, ...setup.pair }))
    } else if (phase === 'typed-seed') {
      const before = await row()
      nativeInputAdmission(before.row, { instance, cwd: work, covered: false }, read('typed').row)
      save('typed-seed-attempt', before)
      save('typed-seed-send', await client.sendKeys({ instance_id: instance,
        text: `Call ${custody.CUSTODY_TOOL} exactly once with gate="head", nonce="${setup.nonce}". Wait for its result, acknowledge OK and end. Do not retry after interruption or resume.` }))
    } else if (phase === 'typed-head') {
      const after = await row(), pending = barrier(after, after, after.at, 'head')
      assert(after.row.state === 'working' && after.row.busy_send === 'not_covered'
        && pending.entered.gate === 'head' && pending.entered.nonce === setup.nonce
        && pending.entered.at >= read('typed-seed-attempt').at && !pending.released && !pending.ended,
      'Typed head gate is not pending')
      save('typed-head', { ...after, barrier: pending })
    } else if (phase === 'queued-return') {
      const before = read('typed-head'), rows = journal(), selected = seqs(rows, 4), after = await row()
      const pending = barrier(before, after, after.at, 'head')
      switches.assertTypedQueue(read('typed').row, rows, selected[3]!, pending)
      save('queued-return', { journal: rows, row: after.row, barrier: pending, seq: selected[3] })
    } else if (phase === 'before' || phase === 'head') {
      const after = await row(), gate = phase === 'before' ? 'seed' : 'head'
      const launch = phase === 'before' ? custody.seedBindingProof((await lookup(setup.pair)).value, setup.pair, after.row) : undefined
      const pending = barrier(after, after, after.at, gate)
      custody.pendingToolProof(pending, instance)
      save(phase, { ...after, barrier: pending, launch })
    } else if (phase === 'held') {
      const before = read('before'), rows = journal(), selected = seqs(rows)
      const intents = selected.map((seq: number) => rows.find(r => r.kind === 'submitted' && r.seq === seq))
      assert(intents.every(Boolean), 'not every burst part has a durable Pair')
      const lookups = []
      for (const intent of intents) lookups.push(await lookup(intent))
      const after = await row()
      const held = { instance, launch: before.launch, seqs: selected, journal: rows, lookups,
        barrier: barrier(before, after, lookups[0]!.at, 'seed') }
      save('latest-held', held)
      proof.assertHeldBurst(held)
      save('held', held)
    } else if (phase === 'final' || phase === 'typed') {
      const held = read('held'), s = await snapshot(held.seqs, true)
      save('latest-' + phase, s)
      const report = phase === 'final'
        ? proof.assertBurstFinal(held, s, setup.timing, () => audit(s.entries, 3))
        : switches.assertTypedSwitch(held, s, () => audit(s.entries, 3))
      save(phase, { ...s, report })
      console.log('recorded: burst-' + phase + ' ' + JSON.stringify(report))
    } else if (phase === 'return') {
      const selected = seqs(journal(), 4), s = await snapshot([selected[3]!])
      save('latest-return', s)
      const queued = read('queued-return')
      switches.assertTypedQueue(read('typed').row, queued.journal, selected[3]!, queued.barrier)
      switches.assertCoveredReturn(queued.row, s, selected[3]!, () => audit(s.entries, 4))
      switches.assertNoCompletedResend(read('typed'), s, selected.slice(0, 3))
      save('return', s)
    } else if (phase === 'legacy-before') {
      const rows = journal(), selected = seqs(rows), after = await row()
      assert(after.row.busy_send === 'not_covered', 'legacy case is not Typed')
      const head = rows.filter(r => r.seq === selected[0])
      assert(head.filter(r => r.kind === 'sent').length === 1
        && !head.some(r => ['delivered', 'submitted', 'submission-blocked'].includes(r.kind)), 'legacy head is not in flight')
      assert(!rows.some(r => selected.slice(1).includes(r.seq) && ['sent', 'submitted', 'delivered'].includes(r.kind)), 'legacy successors escaped')
      save('legacy-before', { row: after.row, journal: rows, seqs: selected })
    } else if (phase === 'legacy-final') {
      const before = read('legacy-before'), s = await snapshot(before.seqs)
      save('latest-legacy-final', s)
      switches.assertLegacySwitch(before, s, () => audit(s.entries, 3))
      save('legacy-final', s)
    } else throw new Error('invalid burst phase')
  } finally { client.close() }
} catch {
  // Full, masked structured snapshots are retained privately by save(). Never
  // stringify transport errors, native contents or credentials to the log.
  console.error('burst evidence pending or invalid (see private burst snapshots)')
  process.exitCode = 1
}
