/** CI-image-only observer. All post-DM waits read records; none drives AD readiness. */
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { openIdleWakeRecords, idleWakeAdmissionFailure } from './test-108-idle-wake-records.ts'
import { readShimLog, shimWords } from '../integration/fixtures/transcript-receipts.ts'
import { debugLogRedactor } from './real-debug-log.ts'
import { idleWakeVerdicts } from './test-108-idle-wake-proof.ts'

let step = 'CI-image'
let failureRecord: ((value: unknown) => void) | undefined
try {
  if (!existsSync('/etc/cscb-ci-image')) throw new Error('image required')
  step = 'contained-paths'
  const root = realpathSync(process.env.SCENARIO_ROOT!), home = realpathSync(process.env.HOME!)
  const state = realpathSync(process.env.SLACK_STATE_DIR!), ad = realpathSync(process.env.SCENARIO_AD_ROOT!)
  for (const path of [home, state, ad]) if (!path.startsWith(root + sep)) throw new Error('foreign state')
  if (ad !== join(home, '.config/agent-director')) throw new Error('unexpected AD root')
  const [phase, key, timing, directory] = process.argv.slice(2)
  const mode = (path: string) => (statSync(path).mode & 0o7777).toString(8)
  const save = (name: string, value: unknown) => {
    const bytes = debugLogRedactor(process.env)(JSON.stringify(value)) + '\n'
    writeFileSync(join(root, name + '.json'), bytes, { mode: 0o600 })
    if (process.env.REAL_AGENT_EVIDENCE_DIR) writeFileSync(join(process.env.REAL_AGENT_EVIDENCE_DIR, name + '.json'), bytes, { mode: 0o600 })
  }
  failureRecord = value => save('idle-precondition-failure', value)
  if (phase === 'modes') {
    step = 'directory-mode-stat'
    const modes = { home: mode(home), config: mode(join(home, '.config')), launch: mode(join(ad, 'launch')) }
    if (key === 'setgid' ? modes.home !== '2775' || modes.config !== '2755' || modes.launch !== '2700' : modes.launch !== '700') {
      step = 'directory-mode-values'; throw new Error('mode precondition failed')
    }
    save('idle-modes', { directory: key, modes, at: Date.now(), before_launch: true })
    console.log('recorded: idle wake pre-launch modes ' + JSON.stringify(modes))
    process.exit(0)
  }
  const read = (name: string) => JSON.parse(readFileSync(join(root, name + '.json'), 'utf8'))
  // Writers append JSONL concurrently. Only an unterminated final record is
  // pending; a malformed completed record is a hard observation failure.
  const jsonLines = (path: string): any[] => {
    if (!existsSync(path)) return []
    const bytes = readFileSync(path, 'utf8')
    return bytes.slice(0, bytes.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  const trail = () => jsonLines(join(ad, 'ad-trail.jsonl'))
  step = 'observer-phase'
  if (phase !== 'observe') throw new Error('invalid phase')
  step = 'DM-identity-file'
  const ts = readFileSync(join(root, 'idle-ts'), 'utf8').trim()
  const journal = () => jsonLines(join(state, 'queue', key + '.jsonl'))
  const calls = () => readShimLog(process.env.SCENARIO_AD_SHIM_LOG!).split('\n').filter(Boolean).flatMap(line => {
    const f = line.split('\t')
    if (f[0] !== 'call') return []
    if (f.length !== 6) throw new Error('malformed shim')
    return [{ at: Number(f[1]) * 1000, words: shimWords(f[5]!) }]
  })
  // Prepare and execute the same read-only reader before CSCB/native launch;
  // do not introduce a fresh WAL connection in the measured wake window.
  step = 'AD-metadata-reader-and-schema'
  const records = openIdleWakeRecords(join(ad, 'state.db'))
  try {
    step = 'AD-client-package'
    const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
    const { Client } = await import(import.meta.resolve('agent-director', join(pkg, 'src/agent-director-client.ts')))
    step = 'AD-client-create'
    const client = await Client.create({ storePath: join(ad, 'state.db'), createIfMissing: false,
      callTimeoutMs: 3000, logger: { debug() {}, info() {}, warn() {}, error() {} } })
    try {
      step = 'metadata-reader-ready-publication'
      save('idle-reader-ready', { at: Date.now() })
      // The existing harness's launch completion starts a fresh authoritative row
      // check. The marker itself is never accepted as AD readiness evidence.
      step = 'harness-launch-completion'
      const launchEnd = Date.now() + 345_000 // 300 s launch + 30 s startup + 15 s override-line check, all before the DM
      while (!existsSync(join(root, 'idle-launch-ready'))) {
        if (Date.now() >= launchEnd) throw new Error('launch completion deadline')
        await Bun.sleep(100)
      }
      step = 'fresh-AD-idle-row'
      const rowBefore = await client.get({ instance_id: 'cscb_' + key })
      const idleFailure = idleWakeAdmissionFailure(rowBefore, key!)
      if (idleFailure) { step = idleFailure; throw new Error('idle precondition failed') }
      step = 'own-SessionStart-record'
      const trailEnd = Date.now() + 10_000
      let events = trail()
      while (!events.some(t => t.event === 'ad.hook.fired' && t.instance_id === rowBefore.instance_id
        && t.event_name === 'SessionStart' && t.session_id === rowBefore.session_id)) {
        if (Date.now() >= trailEnd) throw new Error('launch trail deadline')
        await Bun.sleep(100); events = trail()
      }
      const baseline = { row: rowBefore, timing, directory, at: Date.now(), trailCount: events.length, modes: read('idle-modes') }
      step = 'AD-idle-baseline-publication'
      save('idle-baseline', baseline)
      save('idle-ready', { at: baseline.at })
      const admissionEnd = Date.now() + 30_000
      let intent: any, message: any, rows: any[] = []
      // This is a completion-bound record wait, not a retry of the scenario/send.
      while (true) {
        step = 'CSCB-queue-records'
        rows = journal()
        const accepted = rows.find(r => r.kind === 'accepted' && r.key?.ts === ts && !r.compact)
        intent = rows.find(r => r.kind === 'submitted' && r.seq === accepted?.seq)
        if (intent) { step = 'AD-request-metadata'; message = records.get(intent.caller_uuid, intent.delivery_request_id) }
        if (intent && (message?.result_final === 1 || Date.now() >= intent.at + 10_000)) break
        if (!intent && Date.now() >= admissionEnd) { step = 'CSCB-submitted-record-deadline'; throw new Error('admission deadline') }
        await Bun.sleep(100)
      }
      // Allow only reporting/journal publication after the fixed wake decision.
      // Failed wakes observe >=10 s (over three 3 s alert intervals), so exactly
      // one means deduplication across repeated engine polls, not the first post.
      step = 'delivery-and-wake-record-publication'
      const publicationEnd = Date.now() + 5000
      while (message?.result_final === 1 && (!rows.some(r => r.kind === 'delivered' && r.seq === intent.seq)
        || !trail().slice(baseline.trailCount).some(t => t.event === 'ad.hook.fired'
          && t.instance_id === 'cscb_' + key && t.session_id === baseline.row.session_id
          && t.event_name === 'FileChanged' && Date.parse(t.ts) >= intent.at))
        && Date.now() < publicationEnd) { await Bun.sleep(100); rows = journal() }
      // get-delivery is a pure durable Result read. Do not call get/status during
      // the wake window: active checks must not become an alternate wake cause.
      step = 'public-AD-Result'
      const lookup = await client.getDelivery({ caller_uuid: intent.caller_uuid, delivery_request_id: intent.delivery_request_id })
      step = 'final-AD-row'
      const row = await client.get({ instance_id: 'cscb_' + key })
      step = 'recorded-evidence-snapshot'
      const evidence = { key: key!, timing: timing!, directory: directory!, baseline, ts,
        journal: journal(), calls: calls(), trail: trail(), lookup, message, row,
        server: readFileSync(join(state, 'server.log'), 'utf8'), slack: jsonLines(process.env.SCENARIO_SLACK_RECORD!), observedAt: Date.now() }
      step = 'wake-and-alert-oracle'
      const verdict = idleWakeVerdicts(evidence)
      step = 'verdict-publication'
      save('idle-evidence', evidence); save('idle-verdict', verdict)
      console.log(`idle-wake ${timing} ${directory}: wake ${verdict.wake}, alert ${verdict.alert}; ` + JSON.stringify(verdict))
      process.exitCode = verdict.wake === 'PASS' && verdict.alert !== 'FAIL' ? 0 : 1
    } finally { await client.close() }
  } finally { records.close() }
} catch (error) {
  // Closed-vocabulary metadata only: never print underlying native/client
  // error bodies, paths, message text or credentials.
  const allowed = ['SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_CANTOPEN', 'SQLITE_READONLY',
    'SQLITE_CORRUPT', 'SQLITE_ERROR', 'ENOENT', 'EACCES', 'EPERM', 'EIO']
  const rawCode = (error as any)?.code
  const code = allowed.includes(rawCode) ? rawCode : 'unclassified'
  try { failureRecord?.({ precondition: step, code, at: Date.now() }) } catch { /* stderr still names the failed step */ }
  console.error(`FAIL: idle wake precondition=${step} code=${code}`)
  process.exitCode = 1
}
