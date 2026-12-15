/** Thin image adapter; all historical production writes use the bridge package. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

if (!existsSync('/etc/cscb-ci-image')) {
  console.error('FAIL: agent-delivery-upgrade-case: /etc/cscb-ci-image absent; container only')
  process.exit(2)
}
const upgrade = await import('../../test-helpers/agent-delivery-upgrade.ts')
const [command, ...args] = process.argv.slice(2)
const root = process.env.SCENARIO_ROOT
if (!root || resolve(root) !== root) throw new Error('SCENARIO_ROOT required')
const fence = (path: string): string => upgrade.deliveryUpgradeScratchPath(root, path)
const json = (value: unknown): void => { process.stdout.write(JSON.stringify(value) + '\n') }
const manifest = upgrade.readDeliveryUpgradeManifest()
if (command === 'audit-launch') {
  const [key, delivery, callsFile, serverLog, logFrom, sid, work, ref] = args
  if (!key || !delivery || !callsFile || !serverLog || !sid || !work || !ref || !/^\d+$/.test(logFrom ?? '')) throw new Error('audit-launch arguments')
  const { readLaunchOutcomes } = await import('./agent-delivery-switch.ts')
  const { shimWords } = await import('./transcript-receipts.ts')
  const id = `cscb_${key}`
  const calls = readFileSync(fence(callsFile), 'utf8').trim().split('\n').filter(Boolean).map(line => {
    const [pos, at, parent, verb, instance, words, pid] = line.split('\t')
    if (!words || !pid || !/^[1-9]\d*$/.test(pid)) throw new Error('call projection lacks process identity')
    return { pos: Number(pos), at: Number(at) * 1000, parent: Number(parent), verb: verb!, instance: instance!, args: shimWords(words) }
  })
  const log = readFileSync(fence(serverLog), 'utf8').split('\n').slice(Number(logFrom)).join('\n')
  const parents = [...new Set(calls.filter(c => c.verb === 'spawn' || c.verb === 'resume').map(c => c.parent))]
  if (parents.length !== 1) throw new Error('Launch caller changed')
  const outcomes = readLaunchOutcomes(log, ref, id, parents[0]!)
  const native = readFileSync(fence(join(root, 'bin/stub-claude-launches.jsonl')), 'utf8').trim().split('\n').filter(Boolean).map(line => {
    const record = JSON.parse(line) as Record<string, unknown>
    if (typeof record.instance_id !== 'string' || typeof record.cwd !== 'string' || !Array.isArray(record.argv) ||
        !record.argv.every(w => typeof w === 'string')) throw new Error('invalid native launch producer shape')
    return { instance_id: record.instance_id, cwd: record.cwd, argv: record.argv as string[] }
  }).filter(n => n.instance_id === id)
  const evidence = dirname(fence(callsFile))
  const historical = JSON.parse(readFileSync(fence(join(evidence, `${key}.bridge-row.json`)), 'utf8'))
  const current = JSON.parse(readFileSync(fence(join(evidence, `${key}.candidate-row.json`)), 'utf8'))
  upgrade.assertDeliveryUpgradeLaunch({ id, sid, work: fence(work), delivery, calls, outcomes, native, historical, current })
  json({ key, collisionProbes: outcomes.filter(o => o.outcome === 'ErrInstanceIdCollision').length, successfulResumes: 1, nativeLaunches: native.length })
} else if (command === 'audit-trace') {
  const [key, history, transcript, sid, expectedFile] = args
  if (!key || !history || !transcript || !sid || !expectedFile) throw new Error('audit-trace arguments')
  const { readStubHooks } = await import('./stub-submission-audit.ts')
  const rows = (path: string) => readFileSync(fence(path), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l))
  const extra = JSON.parse(readFileSync(fence(expectedFile), 'utf8')) as Record<string, string[]>
  const bot = manifest.bots.find(b => b.key === key)
  if (!bot || !Array.isArray(extra[key])) throw new Error('unknown expected workload')
  const expectedTexts = [...bot.messages, ...extra[key]!]
  const expectedCount = key === 'alpha' ? 3 : key === 'bravo' ? 2 : 4
  if (expectedTexts.length !== expectedCount) throw new Error('wrong expected whole-trace count')
  await upgrade.assertDeliveryUpgradeTrace({ id: `cscb_${key}`, sid, expectedTexts,
    queue: rows(history), transcript: rows(transcript), hooks: await readStubHooks(root, `cscb_${key}`) })
  json({ key, exactTakeIns: expectedCount, ownSession: sid, sharedSubmissionAudit: 'passed' })
} else if (command === 'bridge-identity') {
  const pin = upgrade.PUBLISHED_BRIDGE_0194_IDENTITY
  if (!pin || pin.sourceCommit !== manifest.producerCommit || !/^sha512-[A-Za-z0-9+/]+=*$/.test(pin.integrity) || !/^[0-9a-f]{64}$/.test(pin.sha256)) {
    throw new Error('PUBLISHED_BRIDGE_0194_IDENTITY: published bridge provenance not frozen; setup fails closed')
  }
  json({ name: 'claude-slack-channel-bots', version: upgrade.DELIVERY_BRIDGE_VERSION, ...pin })
} else if (command === 'materialize') {
  const [stateDir, home] = args
  if (!stateDir || !home) throw new Error('materialize STATE HOME')
  json(upgrade.materializeDeliveryUpgrade({ root, stateDir: fence(stateDir), home: fence(home) }))
} else if (command === 'candidate-agent') {
  const [stateDir, evidence] = args
  if (!stateDir || !evidence) throw new Error('candidate-agent STATE EVIDENCE')
  const path = fence(join(stateDir, 'config.json')), record = fence(`${path}.last-applied`)
  const sourceBytes = readFileSync(path), recordBytes = readFileSync(record)
  const original = JSON.parse(recordBytes.toString('utf8'))
  // Retain the exact running bridge evidence. Only contemporary scratch
  // copies gain Agent; Charlie's delivery omission and all authority stay.
  for (const [name, bytes] of [['config.json', sourceBytes], ['config.json.last-applied', recordBytes]] as const) {
    writeFileSync(fence(join(evidence, `bridge-before-agent-${name}`)), bytes, { flag: 'wx', mode: 0o600 })
  }
  const current = upgrade.withDeliveryUpgradeAgent(original)
  const source = JSON.parse(sourceBytes.toString('utf8'))
  source.personas = source.personas.map((p: Record<string, unknown>) => ({ ...p, agent: 'claude' }))
  if (JSON.stringify(current.personas) !== JSON.stringify(original.personas) ||
      JSON.stringify(current.retiredIdentities) !== JSON.stringify(original.retiredIdentities)) throw new Error('Agent adapter changed authority')
  writeFileSync(path, JSON.stringify(source, null, 2) + '\n', { mode: 0o600 })
  writeFileSync(record, JSON.stringify(current, null, 2) + '\n', { mode: 0o600 })
  json({ adapted: 'contemporary-copy-only', personas: source.personas.length })
} else if (command === 'verify-bridge') {
  const [pkg] = args
  if (!pkg) throw new Error('verify-bridge PKG')
  fence(pkg)
  const info = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  if (info.name !== 'claude-slack-channel-bots' || info.version !== upgrade.DELIVERY_BRIDGE_VERSION) throw new Error('wrong published bridge package')
  for (const [path, digest] of Object.entries(manifest.sourceFiles)) {
    if (upgrade.deliveryUpgradeHash(readFileSync(fence(join(pkg, path)))) !== digest) throw new Error(`published source differs from producer: ${path}; regenerate all bridge outputs`)
  }
  json({ version: info.version, sourceCommit: manifest.producerCommit, sourceFilesVerified: Object.keys(manifest.sourceFiles).length })
} else if (command === 'bridge-client') {
  const [pkg, installation] = args
  if (!pkg || !installation) throw new Error('bridge-client PKG INSTALLATION')
  fence(pkg); fence(installation)
  const entry = fence(Bun.resolveSync('agent-director', pkg))
  let client = dirname(entry)
  while (!existsSync(join(client, 'package.json')) || JSON.parse(readFileSync(join(client, 'package.json'), 'utf8')).name !== 'agent-director') client = fence(dirname(client))
  const infoPath = fence(join(client, 'package.json'))
  const info = JSON.parse(readFileSync(infoPath, 'utf8'))
  const owner = JSON.parse(readFileSync(fence(join(pkg, 'package.json')), 'utf8'))
  const lock = JSON.parse(readFileSync(fence(join(installation, 'package-lock.json')), 'utf8'))
  const integrity = lock.packages?.[relative(installation, client)]?.integrity
  if (info.name !== 'agent-director' || info.version !== owner.dependencies?.['agent-director'] || typeof integrity !== 'string') throw new Error('bridge resolved client differs from its exact dependency/lock')
  json({ version: info.version, entry, directory: client, integrity,
    package_sha256: upgrade.deliveryUpgradeHash(readFileSync(infoPath)),
    entry_sha256: upgrade.deliveryUpgradeHash(readFileSync(entry)),
    lock_sha256: upgrade.deliveryUpgradeHash(readFileSync(join(installation, 'package-lock.json'))) })
} else if (command === 'prepare' || command === 'inspect' || command === 'facts') {
  const [pkg, stateDir, home, portText] = args
  if (!pkg || !stateDir || !home) throw new Error('prepare|inspect PKG STATE HOME [PORT]')
  fence(pkg); fence(stateDir); fence(home)
  const config: typeof import('../../../src/config.ts') = await import(join(pkg, 'src/config.ts'))
  const shared: typeof import('../../../src/shared-channels.ts') = await import(join(pkg, 'src/shared-channels.ts'))
  const path = fence(join(stateDir, 'config.json')), record = fence(`${path}.last-applied`)
  const state = shared.parseSharedChannelState(readFileSync(record), record, { home })
  if (!state) throw new Error('package rejected bridge record')
  const facts = (s: typeof state) => ({
    personas: Object.fromEntries(manifest.bots.map(b => {
      const p = s.personas[b.key]
      if (!p) throw new Error('bridge persona disappeared')
      return [b.key, { incarnation: p.incarnation, declaration: p.declaration, assignments: p.assignments }]
    })), retiredIdentities: s.retiredIdentities,
  })
  const before = facts(state)
  // Preview intentionally differs from applied state. Stable-fact observations
  // read only the production-validated record, never activate pending bytes.
  if (command === 'facts') { json(before); process.exit(0) }
  if (command === 'prepare') {
    const port = Number(portText)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid scenario port')
    const bytes = Buffer.from(JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')),
      bind: '127.0.0.1', port, mcp_config_path: fence(join(home, '.claude/slack-mcp.json')),
      health_check_interval: 0, session_restart_delay: 1, exit_timeout: 5, stop_timeout: 15,
    }, null, 2) + '\n')
    const fingerprint: typeof import('../../../src/reload-fingerprint.ts') = await import(join(pkg, 'src/reload-fingerprint.ts'))
    const review: typeof import('../../../src/reload-review.ts') = await import(join(pkg, 'src/reload-review.ts'))
    const authority = shared.createSharedChannelAuthority(record, state, { home })
    const hash = fingerprint.reloadFingerprint(bytes, [])
    const observed = review.createReviewObserver()(authority, hash, true, 0, hash)
    if (!observed.review || review.beginReviewAttempt(authority, observed.review).kind !== 'applied' ||
        authority.commitReview(bytes, authority.revision, observed.review, authority.declaredAssignments(bytes)).kind !== 'applied') throw new Error('bridge runtime configuration confirmation failed')
    writeFileSync(path, bytes)
    const next = shared.parseSharedChannelState(readFileSync(record), record, { home })
    if (!next || JSON.stringify(facts(next)) !== JSON.stringify(before)) throw new Error('runtime settings changed identities/choices')
    writeFileSync(fence(join(root, 'runtime-settings.json')), JSON.stringify({
      producer: 'published bridge createReviewObserver/beginReviewAttempt/commitReview',
      settings: ['bind', 'port', 'mcp_config_path', 'health_check_interval', 'session_restart_delay', 'exit_timeout', 'stop_timeout'],
      beforeFacts: before, afterFacts: facts(next),
    }, null, 2) + '\n')
  }
  const parsed = config.parsePersonaConfigBytes(readFileSync(path), path, stateDir, { home })
  // Parsed declarations AND independently parsed confirmed values must agree.
  const applied = shared.sharedAppliedConfig(shared.parseSharedChannelState(readFileSync(record), record, { home })!, record, { home })
  const choices = (ps: typeof parsed.personas) => ps.map(p => ({ key: p.key, ...(p.agent_delivery === undefined ? {} : { delivery: p.agent_delivery }) }))
  if (JSON.stringify(choices(parsed.personas)) !== JSON.stringify(choices(applied.personas))) throw new Error('declared/applied values differ')
  for (const p of parsed.personas) {
    fence(p.credentials_file); fence(p.working_directory)
    if (p.claude_config_dir) fence(p.claude_config_dir)
    if (command === 'prepare') mkdirSync(p.working_directory, { recursive: true })
  }
  json({ choices: choices(applied.personas), facts: before })
} else throw new Error('unknown upgrade command')
