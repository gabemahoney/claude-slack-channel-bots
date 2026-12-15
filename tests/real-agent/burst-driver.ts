/** Image-only burst/switch observer. Never imported by host tests. */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: burst-driver requires the CI image')
  process.exit(2)
}
let step = 'guards'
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
  step = 'imports'
  const identity = await import(join(pkg, 'src/persona-identity.ts'))
  const configuration = await import(join(pkg, 'src/config.ts'))
  step = 'config'
  const config = configuration.resolvePersonaConfig(JSON.parse(readFileSync(join(process.env.SLACK_STATE_DIR!, 'config.json'), 'utf8')), root)
  step = 'persona'
  const persona = config.personas.find((p: any) => identity.personaKey(p.name) === key)
  assert(persona, 'missing burst persona')
  const instance = identity.personaInstanceId(key!), work = realpathSync(persona.working_directory)
  assert(work.startsWith(root + sep), 'foreign burst work directory')
  step = 'imports'
  const receipts = await import('../integration/fixtures/transcript-receipts.ts')
  const custody = await import('./covered-custody-proof.ts')
  const proof = await import('./burst-proof.ts')
  const switches = await import('./burst-switch-proof.ts')
  const { gatePaths, releaseGate } = await import('./custody-gate.ts')
  const { nativeInputAdmission } = await import('./native-input-proof.ts')
  const { debugLogRedactor } = await import('./real-debug-log.ts')
  step = 'redactor'
  const redact = debugLogRedactor(process.env)
  const read = (name: string) => {
    step = 'read'
    return JSON.parse(readFileSync(join(directory, name + '.json'), 'utf8'))
  }
  const save = (name: string, value: unknown) => {
    if (phase === 'setup') step = 'setup:save'
    else step = 'save'
    const text = JSON.stringify(value)
    writeFileSync(join(directory, name + '.json'), text, { mode: 0o600 })
    if (process.env.REAL_AGENT_EVIDENCE_DIR) writeFileSync(join(process.env.REAL_AGENT_EVIDENCE_DIR, 'burst-' + name + '.json'),
      redact(text) + '\n', { mode: 0o600 })
  }
  if (phase === 'setup') {
    step = 'phase:setup'
    assert(['burst', 'switch', 'legacy'].includes(arg!) && ['next_step', 'after_turn'].includes(timing!), 'invalid burst setup')
    const nonce = randomUUID(), label = key!.replaceAll('_', ''), now = Date.now()
    const ts = (n: number) => `${Math.floor(now / 1000)}.${String(now % 1000 * 1000 + n).padStart(6, '0')}`
    const seed = arg === 'burst'
      ? `Run these tools sequentially in this one turn: Bash command printf burst-start; ${custody.CUSTODY_TOOL} with gate="seed", nonce="${nonce}"; then ${custody.CUSTODY_TOOL} with gate="head", nonce="${nonce}". Each call exactly once. The first gate's generic end-turn instruction does not replace this sequence. Only after head returns acknowledge OK and end the turn. Never delegate, parallelize or retry.`
      : `Call ${custody.CUSTODY_TOOL} exactly once with gate="seed", nonce="${nonce}". Wait for its result, acknowledge OK and end the turn. Never retry, including after an interrupted call. Do not delegate.`
    save('setup', { instance, key, nonce, mode: arg, timing, channel: 'D0' + label.toUpperCase(), seed,
      messages: [1, 2, 3, 4].map(n => ({ text: `BURST-${nonce}-${n}: Acknowledge OK. Keep any explicitly requested tool sequence running; do not retry interrupted tools.`, ts: ts(n) })),
      pair: { caller_uuid: randomUUID(), delivery_request_id: 'burst-seed-' + nonce } })
    step = 'setup:mcp-json'
    writeFileSync(join(work, '.mcp.json'), JSON.stringify({ mcpServers: { custody_gate: {
      command: process.execPath, args: [join(import.meta.dir, 'custody-gate-mcp.ts')], env: {
        SCENARIO_ROOT: root, CUSTODY_DIR: directory, CSCB_PKG_DIR: pkg,
        HOME: process.env.HOME, TMUX_TMPDIR: process.env.TMUX_TMPDIR, SLACK_STATE_DIR: process.env.SLACK_STATE_DIR,
      },
    } } }), { mode: 0o600, flag: 'wx' })
    step = 'exit'
    process.exit(0)
  }
  step = 'setup:read'
  const setup = read('setup')
  step = 'setup:checks'
  assert(setup.instance === instance && setup.key === key, 'foreign burst setup')
  if (phase === 'server') {
    step = 'phase:server'
    assert(/^[1-9]\d*$/.test(arg!), 'invalid server PID')
    save('server', { pid: arg })
    step = 'exit'
    process.exit(0)
  }
  if (phase === 'release') {
    step = 'phase:release'
    assert(arg === 'seed' || arg === 'head', 'invalid burst gate')
    read(arg === 'seed' ? 'held' : 'head')
    step = 'gate:release'
    releaseGate(directory, arg, setup.nonce)
    step = 'exit'
    process.exit(0)
  }
  const journal = (capture = false) => {
    step = 'journal'
    const queue = join(process.env.SLACK_STATE_DIR!, 'queue', key + '.jsonl')
    const marker = join(directory, 'queue-seen')
    try {
      statSync(queue)
      writeFileSync(marker, '', { flag: 'a', mode: 0o600 })
      return capture ? receipts.captureReceiptJournal(process.env.SLACK_STATE_DIR!, key!)
        : receipts.receiptJournal(process.env.SLACK_STATE_DIR!, key!)
    } catch (error) {
      const fault = error as { code?: unknown; path?: unknown } | null
      if (fault?.code !== 'ENOENT' || fault.path !== queue) throw error
      // Remember even an empty queue across fresh driver processes. Retained
      // receipt records remain an independent witness of earlier queue data.
      let seen: boolean
      try { readFileSync(marker, 'utf8'); seen = true } catch (markerError) {
        const missing = markerError as { code?: unknown; path?: unknown } | null
        if (missing?.code !== 'ENOENT' || missing.path !== marker) throw markerError
        seen = false
      }
      if (seen) throw error
      const history = join(process.env.SLACK_STATE_DIR!, 'receipt-history', key + '.jsonl')
      let size: number
      try { size = statSync(history).size } catch (historyError) {
        const missing = historyError as { code?: unknown; path?: unknown } | null
        if (missing?.code !== 'ENOENT' || missing.path !== history) throw historyError
        size = 0
      }
      if (size > 0) throw error
      return []
    }
  }
  journal(true)
  const seqs = (rows: any[], count = 3) => {
    step = 'seqs'
    return setup.messages.slice(0, count).map((m: any) => {
      const matches = rows.filter(r => r.kind === 'accepted' && !r.compact && r.key?.chat_id === setup.channel
        && r.key?.ts === m.ts && r.text === m.text)
      assert(matches.length === 1, 'missing or duplicate exact Slack acceptance')
      return matches[0].seq as number
    })
  }
  step = 'client:imports'
  const { Client } = await import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-client.ts')))
  const singleton = await import(join(pkg, 'src/agent-director-client.ts'))
  step = 'client:create'
  const client = await Client.create({ storePath: singleton.DEFAULT_STORE_PATH, createIfMissing: false,
    callTimeoutMs: configuration.agentDirectorCallTimeoutMsOf(config), logger: { debug() {}, info() {}, warn() {}, error() {} } })
  let bodyFailed = false
  try {
    step = 'adapters'
    const adapters = await receipts.packedReceiptAdapters(pkg)
    const row = async () => {
      step = 'row:get'
      const r = await client.get({ instance_id: instance })
      step = 'row:cwd'
      assert(r.instance_id === instance && r.agent === 'claude' && realpathSync(r.cwd) === work, 'foreign burst row')
      step = 'row:checks'
      assert(typeof r.session_id === 'string' && r.session_id.length, 'foreign burst transcript')
      const admission = ['ready', 'seed', 'typed-seed', 'legacy-before'].includes(phase!)
      if (!admission || !(r.jsonl_path == null || r.jsonl_path === '')) {
        assert(typeof r.jsonl_path === 'string'
          && resolve(r.jsonl_path).startsWith(join(realpathSync(process.env.HOME!), '.claude/projects') + sep)
          && realpathSync(r.jsonl_path) === resolve(r.jsonl_path), 'foreign burst transcript')
      }
      return { row: r, at: Date.now() }
    }
    const entries = (r: any) => { step = 'entries'; return receipts.readTranscripts([r.jsonl_path], adapters, true) }
    const lookup = async (intent: any) => {
      step = 'lookup'
      return { value: await client.getDelivery({ caller_uuid: intent.caller_uuid,
        delivery_request_id: intent.delivery_request_id }), at: Date.now() }
    }
    const barrier = (before: any, after: any, lookupAt: number, gate: 'seed' | 'head') => {
      step = 'barrier'
      const paths = gatePaths(directory, gate)
      return { before, after, lookupAt, gate, nonce: setup.nonce,
        entered: JSON.parse(readFileSync(paths.entered, 'utf8')), released: existsSync(paths.release),
        ended: existsSync(paths.ended), released_other: { seed: existsSync(gatePaths(directory, 'seed').release) },
        entries: entries(after.row) }
    }
    const audit = (native: any[], expectedCount: number) => {
      step = 'audit'
      return receipts.auditReceipts({ stateDir: process.env.SLACK_STATE_DIR!, key: key!,
        shimLog: process.env.CUSTODY_SHIM!, transcripts: [...new Set(native.map(e => e.path))], expectedCount,
        exactOneTakeIn: true }, native, adapters)
    }
    const calls = () => {
      step = 'calls'
      return receipts.readShimLog(process.env.CUSTODY_SHIM!).split('\n').filter(l => l.startsWith('call\t')).map(line => {
        const f = line.split('\t'); return { at: Number(f[1]) * 1000, ppid: f[3], words: receipts.shimWords(f[5]!) }
      }).filter(c => {
        const server = read('server')
        step = 'calls'
        return c.ppid === server.pid
      })
    }
    const snapshot = async (selected: number[], original = false) => {
      step = 'snapshot'
      const rows = journal(), held = original ? read('held') : undefined
      step = 'snapshot:select'
      const intents = selected.map(seq => (held?.journal ?? rows).find((r: any) => r.kind === 'submitted' && r.seq === seq))
      const lookups = await Promise.all(intents.map(intent => lookup(intent)))
      const after = await row()
      const native = entries(after.row), serverCalls = calls()
      step = 'snapshot:result'
      return { journal: rows, row: after.row, entries: native, calls: serverCalls, lookups }
    }
    if (phase === 'ready') {
      step = 'phase:ready'
      const before = await row()
      step = 'admission'
      nativeInputAdmission(before.row, { instance, cwd: work, covered: true })
      save('ready', before)
    } else if (phase === 'seed') {
      step = 'phase:seed'
      const before = await row()
      const ready = read('ready')
      step = 'admission'
      nativeInputAdmission(before.row, { instance, cwd: work, covered: true }, ready.row)
      save('seed-attempt', before)
      step = 'seed:send'
      save('seed-send', await client.sendKeys({ instance_id: instance, text: setup.seed,
        send_mode: 'wait_turn', confirmed_delivery: true, ...setup.pair }))
    } else if (phase === 'typed-seed') {
      step = 'phase:typed-seed'
      const before = await row()
      const typed = read('typed')
      step = 'admission'
      nativeInputAdmission(before.row, { instance, cwd: work, covered: false }, typed.row)
      save('typed-seed-attempt', before)
      step = 'typed-seed:send'
      save('typed-seed-send', await client.sendKeys({ instance_id: instance,
        text: `Call ${custody.CUSTODY_TOOL} exactly once with gate="head", nonce="${setup.nonce}". Wait for its result, acknowledge OK and end. Do not retry after interruption or resume.` }))
    } else if (phase === 'typed-head') {
      step = 'phase:typed-head'
      const after = await row(), pending = barrier(after, after, after.at, 'head')
      const attemptAt = () => {
        const attempt = read('typed-seed-attempt')
        step = 'proof:typed-head'
        return attempt.at
      }
      step = 'proof:typed-head'
      assert(after.row.state === 'working' && after.row.busy_send === 'not_covered'
        && pending.entered.gate === 'head' && pending.entered.nonce === setup.nonce
        && pending.entered.at >= attemptAt() && !pending.released && !pending.ended,
      'Typed head gate is not pending')
      save('typed-head', { ...after, barrier: pending })
    } else if (phase === 'queued-return') {
      step = 'phase:queued-return'
      const before = read('typed-head'), rows = journal(), selected = seqs(rows, 4), after = await row()
      const pending = barrier(before, after, after.at, 'head')
      const typed = read('typed')
      step = 'proof:typed-queue'
      switches.assertTypedQueue(typed.row, rows, selected[3]!, pending)
      save('queued-return', { journal: rows, row: after.row, barrier: pending, seq: selected[3] })
    } else if (phase === 'before' || phase === 'head') {
      if (phase === 'before') step = 'phase:before'
      else step = 'phase:head'
      const after = await row(), gate = phase === 'before' ? 'seed' : 'head'
      let launch: string | undefined
      if (phase === 'before') {
        const seed = await lookup(setup.pair)
        step = 'proof:seed-binding'
        launch = custody.seedBindingProof(seed.value, setup.pair, after.row)
      }
      const pending = barrier(after, after, after.at, gate)
      step = 'proof:pending-tool'
      custody.pendingToolProof(pending, instance)
      save(phase, { ...after, barrier: pending, launch })
    } else if (phase === 'held') {
      step = 'phase:held'
      const before = read('before'), rows = journal(), selected = seqs(rows)
      step = 'phase:held'
      const intents = selected.map((seq: number) => rows.find(r => r.kind === 'submitted' && r.seq === seq))
      assert(intents.every(Boolean), 'not every burst part has a durable Pair')
      const lookups = []
      for (const intent of intents) lookups.push(await lookup(intent))
      const after = await row()
      step = 'phase:held'
      const pending = barrier(before, after, lookups[0]!.at, 'seed')
      step = 'phase:held'
      const held = { instance, launch: before.launch, seqs: selected, journal: rows, lookups,
        barrier: pending }
      save('latest-held', held)
      step = 'proof:held-burst'
      proof.assertHeldBurst(held)
      save('held', held)
    } else if (phase === 'final' || phase === 'typed') {
      if (phase === 'final') step = 'phase:final'
      else step = 'phase:typed'
      const held = read('held')
      if (phase === 'final') step = 'phase:final'
      else step = 'phase:typed'
      const s = await snapshot(held.seqs, true)
      save('latest-' + phase, s)
      let report
      if (phase === 'final') {
        step = 'proof:burst-final'
        report = proof.assertBurstFinal(held, s, setup.timing, () => {
          const result = audit(s.entries, 3)
          step = 'proof:burst-final'
          return result
        })
      } else {
        step = 'proof:typed-switch'
        report = switches.assertTypedSwitch(held, s, () => {
          const result = audit(s.entries, 3)
          step = 'proof:typed-switch'
          return result
        })
      }
      save(phase, { ...s, report })
      step = 'report'
      console.log('recorded: burst-' + phase + ' ' + JSON.stringify(report))
    } else if (phase === 'return') {
      step = 'phase:return'
      const selected = seqs(journal(), 4)
      step = 'phase:return'
      const s = await snapshot([selected[3]!])
      save('latest-return', s)
      const queued = read('queued-return')
      const typed = read('typed')
      step = 'proof:typed-queue'
      switches.assertTypedQueue(typed.row, queued.journal, selected[3]!, queued.barrier)
      step = 'proof:covered-return'
      switches.assertCoveredReturn(queued.row, s, selected[3]!, () => {
        const result = audit(s.entries, 4)
        step = 'proof:covered-return'
        return result
      })
      const completed = read('typed')
      step = 'proof:no-completed-resend'
      switches.assertNoCompletedResend(completed, s, selected.slice(0, 3))
      save('return', s)
    } else if (phase === 'legacy-before') {
      step = 'phase:legacy-before'
      const rows = journal(), selected = seqs(rows), after = await row()
      step = 'proof:legacy-before'
      assert(after.row.busy_send === 'not_covered', 'legacy case is not Typed')
      const head = rows.filter(r => r.seq === selected[0])
      assert(head.filter(r => r.kind === 'sent').length === 1
        && !head.some(r => ['delivered', 'submitted', 'submission-blocked'].includes(r.kind)), 'legacy head is not in flight')
      assert(!rows.some(r => selected.slice(1).includes(r.seq) && ['sent', 'submitted', 'delivered'].includes(r.kind)), 'legacy successors escaped')
      save('legacy-before', { row: after.row, journal: rows, seqs: selected })
    } else if (phase === 'legacy-final') {
      step = 'phase:legacy-final'
      const before = read('legacy-before')
      step = 'phase:legacy-final'
      const s = await snapshot(before.seqs)
      save('latest-legacy-final', s)
      step = 'proof:legacy-switch'
      switches.assertLegacySwitch(before, s, () => {
        const result = audit(s.entries, 3)
        step = 'proof:legacy-switch'
        return result
      })
      save('legacy-final', s)
    } else throw new Error('invalid burst phase')
  } catch (error) {
    bodyFailed = true
    throw error
  } finally {
    try { client.close() } catch (error) {
      if (!bodyFailed) { step = 'client:close'; throw error }
    }
  }
} catch (error) {
  // Full, masked structured snapshots are retained privately by save(). Never
  // stringify transport errors, native contents or credentials to the log.
  // Only these audited literals from the driver and reachable proof/gate/audit
  // helpers may reach the log. Dynamic, filesystem and client errors stay masked.
  const fixedMessages = new Set([
    'Accepted item count differs',
    'Durable receipt does not identify matching take-in',
    'Held admission was outside the selected tool barrier',
    'Held belongs to a foreign Conversation',
    'Held burst already escaped custody',
    'Invalid durable delivery timestamp',
    'Invalid queue allocation evidence',
    'Invalid quoted shim escape',
    'Invalid receipt persona key',
    'Invalid reminder acceptance timestamp',
    'Invalid reply reminder provenance',
    'Malformed shim record',
    'Malformed shim word boundary',
    'Missing valid state-start timestamp',
    'Missing, invalid or negative typing measurement',
    'Negative or inconsistent delivery measurement',
    'Pair has no completing Final',
    'Successor send preceded prior receipt/delivery log',
    'Text fidelity case needed Enter-only recovery',
    'Text fidelity case retyped',
    'Text fidelity case taken in more than once',
    'Trailing shim escape',
    'Transcript is not a regular file',
    'Typed gate already returned',
    'Typed head gate is not pending',
    'Typed queue lacks a pending native gate',
    'Typed queue lacks actual working Typed coverage',
    'Typed return message was not waiting at the switching Launch',
    'Unclosed shim quote',
    'Unquoted shell syntax in shim log',
    'Unsupported package receipt module',
    'Unsupported quoted shim escape',
    'after_turn was not one turn-end wake',
    'barrier changed native conversation',
    'barrier lacks own authoritative working row',
    'barrier observations do not bracket lookup',
    'burst Pair order changed or duplicated',
    'burst acceptance order changed',
    'burst changed Conversation',
    'burst changed Pair after release',
    'burst exceeds prompt limit or has ambiguous text',
    'burst has invalid fixed text',
    'burst lacks one acceptance, fixed part and Pair per item',
    'burst needs at least three distinct items',
    'burst path escaped scenario',
    'burst split across two hand-overs',
    'burst took an alternative route',
    'completion lacks its own Pair binding',
    'continuing tool did not complete',
    'covered switch completion has foreign binding',
    'covered switch completion order changed',
    'covered switch dispatched more than once',
    'covered switch intake missing, repeated or reordered',
    'covered switch item is not one part',
    'covered switch lacks own completing Final',
    'covered switch missing completion',
    'covered switch repeated submission',
    'durable completions changed Pair order',
    'foreign burst directory',
    'foreign burst row',
    'foreign burst setup',
    'foreign burst transcript',
    'foreign burst work directory',
    'inherited tmux context',
    'invalid burst gate',
    'invalid burst phase',
    'invalid burst setup',
    'invalid native gate',
    'invalid server PID',
    'legacy case is not Typed',
    'legacy head blocked or reordered its successors',
    'legacy head is not in flight',
    'legacy head is not pending Typed input',
    'legacy precondition lacks one sent head',
    'legacy sent does not belong to the previous session',
    'legacy successor was not waiting',
    'legacy successors escaped',
    'legacy switch duplicated intake',
    'legacy work used new typed keys after the switch',
    'linked burst directory',
    'missing Held before release',
    'missing burst persona',
    'missing completing Pair Result',
    'missing exact waiting acceptance',
    'missing fixed covered text',
    'missing independent seed launch binding',
    'missing initial foreground tool step',
    'missing native conversation',
    'missing or duplicate exact Slack acceptance',
    'missing or foreign exact Pair Result',
    'missing sequential native tool steps',
    'missing, foreign or extra take-in',
    'native gate already has a tool result',
    'native gate auto-backgrounded',
    'native gate entry conflicts with a custody tool call',
    'native gate entry has a custody tool result',
    'native gate entry has a foreign custody call',
    'native gate entry has a sidechain conversation',
    'native gate entry has an API-error or synthetic assistant',
    'native gate entry has main-session delegation',
    'native gate entry turn already ended',
    'native gate is absent, foreign or no longer pending',
    'native gate lacks timed tool identity',
    'native gate release lacks its pending call',
    'native gate tool call missing or duplicated',
    'native gate turn already ended',
    'native input agent is not waiting',
    'native input changed known transcript',
    'native input changed session',
    'native input has foreign identity/session/cwd',
    'native input lacks coverage',
    'native input target is absent',
    'next_step missed the selected boundary in the running turn',
    'not every burst part has a durable Pair',
    'old Held Pair lacks its safe switch Final',
    'old Held Pair was also taken in covered',
    'old Pair was dispatched again after switching',
    'seed lacks exact issued launch/session binding',
    'selected native tool boundary is missing',
    'shared audit found extra take-in',
    'shared switch audit found extra take-in',
    'swapped order or foreign batch slot',
    'switch back lacks actual Busy Send coverage',
    'switch back reopened completed queue work',
    'switch back repeated a completed part',
    'switch back resent completed work',
    'switch did not preserve the Conversation',
    'switch has missing, extra or reordered typed receipt',
    'switch lacks actual Typed coverage',
    'switch lacks each durable refusal',
    'switch lacks every old Pair Final',
    'switch lacks exactly one typed completion',
    'switch replaced the original Pair',
    'switch resubmitted an old Pair',
    'switch typed more than once or used recovery Enter',
    'switch typed transaction missing or duplicated',
    'transcript-receipts requires the CI image',
    'typed completion lacks its own native receipt',
    'typed send overtook its refusal or predecessor',
    'typed transaction lacks exactly one Enter',
  ])
  const candidate = error instanceof Error ? error.message : undefined
  const fields = error !== null && (typeof error === 'object' || typeof error === 'function')
    ? error as { name?: unknown; code?: unknown } : undefined
  const classify = (value: unknown) => value === undefined ? 'none'
    : typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) ? value : 'other'
  const message = typeof candidate === 'string' && fixedMessages.has(candidate) ? candidate
    : `burst evidence pending or invalid (see private burst snapshots) [step=${step} name=${classify(fields?.name)} code=${classify(fields?.code)}]`
  console.error('FAIL: burst-driver: ' + message)
  process.exitCode = 1
}
