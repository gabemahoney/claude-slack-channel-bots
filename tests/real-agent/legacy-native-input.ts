/** Image-only installed-client consumer. Each send is executed exactly once. */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { strict as assert, AssertionError } from 'node:assert'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: legacy-native-input requires the CI image')
  process.exit(2)
}

type LegacyStep = 'scope' | 'client' | 'binary' | 'row' | 'ready' | 'send' | 'observe' | 'proof' | 'normalize' | 'identity'
let legacyStep: LegacyStep = 'scope'
const oracleErrors = new WeakMap<Error, string>()
function ownAssertion(reason: string, action: (reason: string) => void) {
  try { action(reason) } catch (error) {
    // Bun may append actual/expected values to AssertionError.message.
    // Retain the explicit reason independently of that rendered message.
    if (error instanceof AssertionError) oracleErrors.set(error, reason)
    throw error
  }
}
// The pure proof modules use Error with fixed reasons, rather than a distinct
// assertion class. Promote only their finite vocabulary, only at proof calls.
const proofReasons = new Set([
  'native input target is absent', 'native input has foreign identity/session/cwd', 'native input lacks coverage',
  'native input changed session', 'native input changed known transcript', 'native input agent is not waiting',
  'native input has no post-input transcript', 'legacy input has no admission time',
  'legacy native input missing or duplicated', 'legacy native receipt is stale or not a user input',
  'legacy native acknowledgement missing or duplicated',
  'legacy native readiness has no valid spawn time', 'legacy native readiness has no valid first observation time',
  'legacy native readiness has no valid second observation time', 'legacy native readiness observation is in the future',
  'legacy native readiness first observation precedes spawn window', 'legacy native readiness observation gap is incomplete',
])
function proofCheck<T>(action: () => T): T {
  try { return action() } catch (error) {
    if (error instanceof Error && proofReasons.has(error.message)) oracleErrors.set(error, error.message)
    throw error
  }
}
try {
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  for (const name of ['HOME', 'TMUX_TMPDIR', 'SLACK_STATE_DIR']) {
    ownAssertion(`${name} is outside this scenario`, reason => assert(realpathSync(process.env[name]!).startsWith(root + sep), reason))
  }
  ownAssertion('inherited tmux context', reason => assert(!process.env.TMUX && !process.env.TMUX_PANE, reason))
  const [phase, instance, workingDirectory] = process.argv.slice(2)
  ownAssertion('invalid legacy native phase/instance', reason => assert(['ready', 'send', 'complete'].includes(phase!) && instance, reason))
  const work = realpathSync(workingDirectory!)
  ownAssertion('legacy native work directory escaped scenario', reason => assert(work.startsWith(root + sep), reason))
  legacyStep = 'client'
  const pkg = process.env.CSCB_PKG_DIR ?? '/test-repo/node_modules/claude-slack-channel-bots'
  const { Client } = await import(import.meta.resolve('agent-director', join(pkg, 'src', 'agent-director-client.ts')))
  const singleton = await import(join(pkg, 'src', 'agent-director-client.ts'))
  const configModule = await import(join(pkg, 'src', 'config.ts'))
  const { legacyNativeReady, legacyNativeProof, LEGACY_NATIVE_INPUT } = await import('./legacy-native-proof.ts')
  const { nativeInputObservation } = await import('./native-input-proof.ts')
  const { packedReceiptAdapters, readTranscripts } = await import('../integration/fixtures/transcript-receipts.ts')
  const config = configModule.resolvePersonaConfig(JSON.parse(readFileSync(join(process.env.SLACK_STATE_DIR!, 'config.json'), 'utf8')), root)
  const raw = await Client.create({ storePath: singleton.DEFAULT_STORE_PATH, createIfMissing: false,
    callTimeoutMs: configModule.agentDirectorCallTimeoutMsOf(config), logger: { debug() {}, info() {}, warn() {}, error() {} } })
  try {
    legacyStep = 'binary'
    ownAssertion('legacy native consumer selected the wrong AD binary', reason => assert.equal(raw.binaryVersion, '0.17.0', reason))
    const projectRoot = join(realpathSync(process.env.HOME!), '.claude', 'projects')
    const beforePath = join(root, 'legacy-native-before.json')
    legacyStep = 'row'
    let row = await raw.get({ instance_id: instance })
    if (phase === 'ready') {
      legacyStep = 'ready'
      const at = Date.now(), spawnPath = join(root, 'legacy-native-spawn-returned-at-ms')
      const spawn = existsSync(spawnPath) ? Number(readFileSync(spawnPath, 'utf8').trim()) : NaN
      const firstPath = join(root, 'legacy-native-readiness-first.json')
      if (!existsSync(firstPath)) {
        proofCheck(() => legacyNativeReady(row, instance!, work, undefined,
          { spawn_returned_at_ms: spawn, first_observed_at_ms: at, checked_at_ms: at, first_only: true }))
        writeFileSync(firstPath, JSON.stringify({ row, at }), { mode: 0o600, flag: 'wx' })
      }
      const first = JSON.parse(readFileSync(firstPath, 'utf8'))
      const readiness = { spawn_returned_at_ms: spawn, first_observed_at_ms: first.at,
        ready_observed_at_ms: at, checked_at_ms: at, first_row: first.row }
      proofCheck(() => legacyNativeReady(row, instance!, work, first.row, readiness))
      writeFileSync(beforePath, JSON.stringify({ ...row, fixture_observed_at_ms: at, fixture_readiness: readiness }), { mode: 0o600 })
    } else if (phase === 'send') {
      const before = JSON.parse(readFileSync(beforePath, 'utf8'))
      legacyStep = 'ready'
      const spawnPath = join(root, 'legacy-native-spawn-returned-at-ms')
      const spawn = existsSync(spawnPath) ? Number(readFileSync(spawnPath, 'utf8').trim()) : NaN
      proofCheck(() => legacyNativeReady(row, instance!, work, before, { ...before.fixture_readiness,
        spawn_returned_at_ms: spawn, checked_at_ms: Date.now(), first_only: false }))
      legacyStep = 'send'
      // No guarded retry helper: an uncertain native send ends this leg.
      writeFileSync(join(root, 'legacy-native-send-attempted'), 'once\n', { mode: 0o600, flag: 'wx' })
      writeFileSync(beforePath, JSON.stringify({ ...row, fixture_observed_at_ms: Date.now(), fixture_readiness: before.fixture_readiness }), { mode: 0o600 })
      const result = await raw.sendKeys({ instance_id: instance, text: LEGACY_NATIVE_INPUT })
      writeFileSync(join(root, 'legacy-native-send.json'), JSON.stringify(result), { mode: 0o600 })
    } else {
      const before = JSON.parse(readFileSync(beforePath, 'utf8'))
      legacyStep = 'observe'
      let transcriptReference: 'healed-by-find-missing' | 'recorded' = 'recorded'
      if (row.agent === 'claude' && row.instance_id === instance && typeof row.session_id === 'string' && row.session_id.length > 0
        && (row.jsonl_path == null || row.jsonl_path === '') && row.session_id === before.session_id) {
        // Neither find-missing nor sweep accepts an instance filter. The
        // subsequent own-row read still faces every continuity/path check.
        await raw.findMissing({})
        row = await raw.get({ instance_id: instance })
        transcriptReference = 'healed-by-find-missing'
      }
      proofCheck(() => nativeInputObservation(before, row, { instance: instance!, cwd: work }))
      ownAssertion('legacy native transcript escaped scenario projects', reason => assert(resolve(row.jsonl_path).startsWith(projectRoot + sep)
        && realpathSync(row.jsonl_path).startsWith(projectRoot + sep), reason))
      const adapters = await packedReceiptAdapters(pkg)
      const transcript = readTranscripts([row.jsonl_path], adapters)
      legacyStep = 'proof'
      const proof = proofCheck(() => legacyNativeProof(before, row, transcript, adapters))
      legacyStep = 'normalize'
      const client = singleton.normaliseDisplayedStates(raw)
      const normalized = await client.get({ instance_id: instance })
      const status = await client.status({ instance_id: instance })
      ownAssertion('normalized get state is not waiting', reason => assert.equal(normalized.state, 'waiting', reason))
      ownAssertion('normalized status state is not waiting', reason => assert.equal(status.state, 'waiting', reason))
      legacyStep = 'identity'
      for (const field of ['instance_id', 'session_id', 'agent', 'cwd', 'labels', 'tmux_session_name', 'jsonl_path']) {
        ownAssertion('legacy consumer changed identity field ' + field, reason => assert.deepEqual(normalized[field], row[field], reason))
      }
      const evidence = { ...proof, binary_version: raw.binaryVersion, route: 'installed-module; stop --stop-bots', serving: false,
        transcript_reference: transcriptReference }
      // Only this bounded projection is retained outside the disposable HOME.
      if (process.env.REAL_AGENT_EVIDENCE_DIR) writeFileSync(join(process.env.REAL_AGENT_EVIDENCE_DIR, 'legacy-native-input.json'), JSON.stringify(evidence) + '\n', { mode: 0o600 })
      console.log('recorded: legacy native input ' + JSON.stringify(evidence))
    }
  } finally { raw.close() }
} catch (error) {
  // Do not expose native/client exception bodies or input/config bytes.
  const phase = ['ready', 'send', 'complete'].includes(process.argv[2]!) ? process.argv[2] : 'unknown'
  const name = error instanceof Error ? error.constructor.name : 'UnknownError'
  const reason = error instanceof Error && oracleErrors.has(error) ? oracleErrors.get(error)!
    : /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) ? name : 'UnknownError'
  console.error('FAIL: legacy native input phase lacks its required evidence: ' + phase + ':' + legacyStep + ': ' + reason)
  process.exitCode = 1
}
