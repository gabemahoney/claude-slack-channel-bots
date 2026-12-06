/** Image-only installed-client consumer. Each send is executed exactly once. */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { strict as assert } from 'node:assert'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: legacy-native-input requires the CI image')
  process.exit(2)
}

try {
  const root = realpathSync(process.env.SCENARIO_ROOT!)
  for (const name of ['HOME', 'TMUX_TMPDIR', 'SLACK_STATE_DIR']) {
    assert(realpathSync(process.env[name]!).startsWith(root + sep), `${name} is outside this scenario`)
  }
  assert(!process.env.TMUX && !process.env.TMUX_PANE, 'inherited tmux context')
  const [phase, instance, workingDirectory] = process.argv.slice(2)
  assert(['ready', 'send', 'complete'].includes(phase!) && instance, 'invalid legacy native phase/instance')
  const work = realpathSync(workingDirectory!)
  assert(work.startsWith(root + sep), 'legacy native work directory escaped scenario')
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
    assert.equal(raw.binaryVersion, '0.17.0', 'legacy native consumer selected the wrong AD binary')
    const projectRoot = join(realpathSync(process.env.HOME!), '.claude', 'projects')
    const beforePath = join(root, 'legacy-native-before.json')
    const row = await raw.get({ instance_id: instance })
    if (phase === 'ready') {
      legacyNativeReady(row, instance!, work)
      writeFileSync(beforePath, JSON.stringify({ ...row, fixture_observed_at_ms: Date.now() }), { mode: 0o600 })
    } else if (phase === 'send') {
      const before = JSON.parse(readFileSync(beforePath, 'utf8'))
      legacyNativeReady(row, instance!, work, before)
      // No guarded retry helper: an uncertain native send ends this leg.
      writeFileSync(join(root, 'legacy-native-send-attempted'), 'once\n', { mode: 0o600, flag: 'wx' })
      writeFileSync(beforePath, JSON.stringify({ ...row, fixture_observed_at_ms: Date.now() }), { mode: 0o600 })
      const result = await raw.sendKeys({ instance_id: instance, text: LEGACY_NATIVE_INPUT })
      writeFileSync(join(root, 'legacy-native-send.json'), JSON.stringify(result), { mode: 0o600 })
    } else {
      const before = JSON.parse(readFileSync(beforePath, 'utf8'))
      nativeInputObservation(before, row, { instance: instance!, cwd: work })
      assert(resolve(row.jsonl_path).startsWith(projectRoot + sep)
        && realpathSync(row.jsonl_path).startsWith(projectRoot + sep), 'legacy native transcript escaped scenario projects')
      const adapters = await packedReceiptAdapters(pkg)
      const proof = legacyNativeProof(before, row, readTranscripts([row.jsonl_path], adapters), adapters)
      const client = singleton.normaliseDisplayedStates(raw)
      const normalized = await client.get({ instance_id: instance })
      const status = await client.status({ instance_id: instance })
      assert.equal(normalized.state, 'waiting')
      assert.equal(status.state, 'waiting')
      for (const field of ['instance_id', 'session_id', 'agent', 'cwd', 'labels', 'tmux_session_name', 'jsonl_path']) {
        assert.deepEqual(normalized[field], row[field], 'legacy consumer changed identity field ' + field)
      }
      const evidence = { ...proof, binary_version: raw.binaryVersion, route: 'installed-module; stop --stop-bots', serving: false }
      // Only this bounded projection is retained outside the disposable HOME.
      if (process.env.REAL_AGENT_EVIDENCE_DIR) writeFileSync(join(process.env.REAL_AGENT_EVIDENCE_DIR, 'legacy-native-input.json'), JSON.stringify(evidence) + '\n', { mode: 0o600 })
      console.log('recorded: legacy native input ' + JSON.stringify(evidence))
    }
  } finally { raw.close() }
} catch {
  // Do not expose native/client exception bodies or input/config bytes.
  console.error('FAIL: legacy native input phase lacks its required evidence')
  process.exitCode = 1
}
