import { afterEach, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DELIVERY_UPGRADE_FIXTURES, assertDeliveryUpgradeLaunch, assertDeliveryUpgradeTrace, deliveryUpgradeHash, materializeDeliveryUpgrade, readDeliveryUpgradeManifest } from './test-helpers/agent-delivery-upgrade.ts'
import { parseSharedChannelState, sharedAppliedConfig } from '../src/shared-channels.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'
import { BOT_TOKEN_PREFIX, assertNoLeak, fakeToken, writtenFile } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { treeSnapshot } from './test-helpers/tree-snapshot.ts'
import { textHash } from './integration/fixtures/stub-submission-audit.ts'
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'delivery-upgrade-')); roots.push(root)
  return { root, stateDir: join(root, 'state'), home: join(root, 'home') }
}
test('frozen bridge evidence stays byte-identical; only declared scratch prefix relocates', () => {
  const h = scratch(), m = materializeDeliveryUpgrade(h)
  for (const [file, pin] of Object.entries(m.files)) {
    const evidence = readFileSync(join(h.root, 'historical-evidence', file))
    expect(deliveryUpgradeHash(evidence)).toBe(pin.sha256)
    expect(evidence.equals(readFileSync(join(DELIVERY_UPGRADE_FIXTURES, 'bridge', file)))).toBe(true)
    const target = join(h.stateDir, file.startsWith('state/') ? file.slice(6) : file)
    expect(readFileSync(target, 'utf8')).toBe(evidence.toString('utf8').split(m.generationHome).join(h.home))
  }
  const record = JSON.parse(readFileSync(join(h.stateDir, 'config.json.last-applied'), 'utf8'))
  const path = join(h.stateDir, 'config.json.last-applied')
  const accepted = parseSharedChannelState(readFileSync(path), path, { home: h.home })
  expect(accepted).toBeDefined()
  expect(sharedAppliedConfig(accepted!, path, { home: h.home }).personas.map(p => p.agent_delivery)).toEqual(['typed', 'busy_send', undefined])
  expect(Buffer.from(record.sourceBytesBase64, 'base64').toString()).toBe(readFileSync(join(h.stateDir, 'config.json'), 'utf8'))
  expect(record.source.personas.map((p: { agent_delivery?: string }) => p.agent_delivery)).toEqual(['typed', 'busy_send', undefined])
  for (const b of m.bots) expect(record.personas[b.key].incarnation).toBe(b.incarnation)
  assertNoLeak({ evidence: writtenFile(join(h.root, 'historical-evidence')), record: writtenFile(path) })
})
test('a corrupt historical file fails before writing any evidence or destination', () => {
  const h = scratch(), fixtureDir = join(h.root, 'fixtures')
  cpSync(DELIVERY_UPGRADE_FIXTURES, fixtureDir, { recursive: true })
  writeFileSync(join(fixtureDir, 'bridge/state/queue/charlie.jsonl'), 'corrupted\n')
  expect(() => materializeDeliveryUpgrade({ ...h, fixtureDir })).toThrow('byte pin changed')
  expect(existsSync(h.stateDir)).toBe(false)
  expect(existsSync(join(h.root, 'historical-evidence'))).toBe(false)
})
test('overwrite and traversal refuse without changing original bytes', () => {
  const h = scratch()
  mkdirSync(h.stateDir); writeFileSync(join(h.stateDir, 'config.json'), 'keep')
  expect(() => materializeDeliveryUpgrade(h)).toThrow('overwrite')
  expect(readFileSync(join(h.stateDir, 'config.json'), 'utf8')).toBe('keep')
  expect(() => materializeDeliveryUpgrade({ ...scratch(), stateDir: '/outside' })).toThrow('strictly inside')
  const other = scratch(), fixtureDir = join(other.root, 'fixtures')
  cpSync(DELIVERY_UPGRADE_FIXTURES, fixtureDir, { recursive: true })
  const m = readDeliveryUpgradeManifest(fixtureDir)
  m.files['../../escape'] = m.files['config.json']!
  writeFileSync(join(fixtureDir, 'manifest.json'), JSON.stringify(m))
  expect(() => materializeDeliveryUpgrade({ ...other, fixtureDir })).toThrow('inventory changed')
})
test('existing and dangling symlink destinations cannot redirect materialization', () => {
  const h = scratch(), outside = scratch()
  symlinkSync(outside.root, h.stateDir)
  expect(() => materializeDeliveryUpgrade(h)).toThrow('symlink')
  rmSync(h.stateDir)
  symlinkSync(join(outside.root, 'missing'), h.stateDir)
  expect(() => materializeDeliveryUpgrade(h)).toThrow('symlink')
  expect(existsSync(join(outside.root, 'missing'))).toBe(false)
})
test('non-scratch roots and an evidence/state overlap refuse before writing', () => {
  expect(() => materializeDeliveryUpgrade({ root: '/etc', stateDir: '/etc/state', home: '/etc/home' })).toThrow('scratch root')
  const h = scratch()
  expect(() => materializeDeliveryUpgrade({ ...h, stateDir: join(h.root, 'historical-evidence') })).toThrow('disjoint')
  expect(existsSync(join(h.root, 'historical-evidence'))).toBe(false)
})
test('the image adapter refuses on the host before loading the materializer', () => {
  const h = scratch(); mkdirSync(h.home)
  const result = runInFakeHome({ home: h.home, tools: [], timeoutMs: 10_000,
    scriptPath: join(import.meta.dir, 'integration/fixtures/agent-delivery-upgrade-case.ts') })
  expect(result.observedHomedir).toBe(h.home)
  expect(result.status).toBe(2)
  expect(result.stderr).toContain('/etc/cscb-ci-image absent')
  expect(existsSync(h.stateDir)).toBe(false)
  assertNoLeak(result)
})

test.each([
  ['manifest.json', 'file'], ['manifest.json', 'symlink'], ['manifest.json', 'dangling'],
  ['bridge', 'directory'], ['bridge', 'symlink'], ['bridge', 'dangling'],
  ['producer-home', 'directory'], ['producer-home', 'symlink'], ['producer-home', 'dangling'],
])('generator refuses existing %s (%s) before any output or target change', (leaf, kind) => {
  const h = scratch(), outside = scratch(), output = join(h.root, 'output'), runner = join(h.root, 'runner-home')
  mkdirSync(output); mkdirSync(runner)
  const target = join(outside.root, 'sentinel')
  writeFileSync(target, 'unchanged sentinel\n')
  const destination = join(output, leaf!)
  if (kind === 'file') writeFileSync(destination, 'existing manifest\n')
  else if (kind === 'directory') mkdirSync(destination)
  else symlinkSync(kind === 'dangling' ? join(outside.root, 'absent') : target, destination)
  const before = treeSnapshot(output, { extended: true }), externalBefore = treeSnapshot(outside.root, { extended: true })
  const result = runInFakeHome({ home: runner, tools: [], timeoutMs: 10_000,
    scriptPath: join(import.meta.dir, 'test-helpers/agent-delivery-upgrade.ts'),
    args: ['generate', join(h.root, 'unused-extracted-source'), output] })
  expect(result.observedHomedir).toBe(runner)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toMatch(/overwrite|symlink|existing HOME/)
  expect(treeSnapshot(output, { extended: true })).toEqual(before)
  expect(treeSnapshot(outside.root, { extended: true })).toEqual(externalBefore)
  expect(readFileSync(target, 'utf8')).toBe('unchanged sentinel\n')
  assertNoLeak(result)
})

function launchTrace(): Parameters<typeof assertDeliveryUpgradeLaunch>[0] {
  const id = 'cscb_alpha', sid = 'old-native', work = '/scratch/alpha'
  return { id, sid, work, delivery: 'typed', calls: [
    { pos: 1, at: 1000, parent: 101, instance: id, verb: 'spawn', args: ['--delivery', 'typed'] },
    { pos: 2, at: 1002, parent: 101, instance: id, verb: 'get', args: [] as string[] },
    { pos: 3, at: 1004, parent: 101, instance: id, verb: 'resume', args: ['--delivery', 'typed'] },
  ], outcomes: [
    { at: 1001, parent: 101, verb: 'spawn', outcome: 'ErrInstanceIdCollision' },
    { at: 1005, parent: 101, verb: 'resume', outcome: 'ok' },
  ], native: [
    { instance_id: id, cwd: work, argv: [] as string[] },
    { instance_id: id, cwd: work, argv: ['--resume', sid] },
  ], historical: { instance_id: id, session_id: sid, cwd: work, agent: 'claude', jsonl_path: '/scratch/transcript.jsonl' },
  current: { instance_id: id, session_id: sid, cwd: work, agent: 'claude', jsonl_path: '/scratch/transcript.jsonl' } }
}
test('upgrade Launch permits a proven refused probe and exactly one native resume', () => {
  expect(() => assertDeliveryUpgradeLaunch(launchTrace())).not.toThrow()
})
test.each(['missing refusal', 'successful spawn', 'reuse', 'wrong delivery', 'fresh worker', 'extra worker',
  'wrong resume SID', 'duplicate resume option', 'resumed first worker', 'foreign instance', 'foreign cwd',
  'changed historical SID', 'changed current SID', 'changed transcript', 'foreign row ownership'])(
  'upgrade Launch refuses %s', fault => {
    const t = launchTrace()
    if (fault === 'missing refusal') t.outcomes.shift()
    if (fault === 'successful spawn') t.outcomes[0]!.outcome = 'ok'
    if (fault === 'reuse') t.calls[0]!.args.push('--reuse-finished')
    if (fault === 'wrong delivery') t.calls[2]!.args = ['--delivery', 'busy_send']
    if (fault === 'fresh worker') t.native[1]!.argv = []
    if (fault === 'extra worker') t.native.push(structuredClone(t.native[1]!))
    if (fault === 'wrong resume SID') t.native[1]!.argv = ['--resume', 'foreign-native']
    if (fault === 'duplicate resume option') t.native[1]!.argv = ['--resume', t.sid, '--resume', t.sid]
    if (fault === 'resumed first worker') t.native[0]!.argv = ['--resume', t.sid]
    if (fault === 'foreign instance') t.native[1]!.instance_id = 'cscb_foreign'
    if (fault === 'foreign cwd') t.native[1]!.cwd = '/scratch/foreign'
    if (fault === 'changed historical SID') t.historical.session_id = 'foreign-native'
    if (fault === 'changed current SID') t.current.session_id = 'foreign-native'
    if (fault === 'changed transcript') t.current.jsonl_path = '/scratch/other.jsonl'
    if (fault === 'foreign row ownership') t.current.instance_id = 'cscb_foreign'
    expect(() => assertDeliveryUpgradeLaunch(t)).toThrow('upgrade Launch')
  })

function wholeTrace(key: string, count: number) {
  const id = `cscb_${key}`, sid = `old-${key}`, expectedTexts = Array.from({ length: count }, (_, i) => `${key} item ${i}`)
  const queue = expectedTexts.flatMap((text, i) => [
    { kind: 'accepted', seq: i + 1, text }, { kind: 'fixed', seq: i + 1, parts: [`fixed ${text}`] },
    { kind: 'sent', seq: i + 1, instance_id: id, session_id: sid }, { kind: 'delivered', seq: i + 1 },
  ])
  const hooks = expectedTexts.flatMap(text => ['submitted', 'receipt'].map(command => ({
    command, text_hash: textHash(`fixed ${text}`), instance_id: id, session_id: sid,
  })))
  const transcript = expectedTexts.map(text => ({ type: 'user', sessionId: sid, message: { content: `fixed ${text}` } }))
  return { id, sid, expectedTexts, queue, hooks, transcript }
}
test.each([['alpha', 3], ['bravo', 2], ['charlie', 4]] as const)('final %s audit catches late extra takes and submissions after its correct %i-item trace', async (key, count) => {
  const t = wholeTrace(key, count)
  await expect(assertDeliveryUpgradeTrace(t)).resolves.toBeUndefined()
  const extraTake = structuredClone(t); extraTake.transcript.push(structuredClone(t.transcript[0]!))
  await expect(assertDeliveryUpgradeTrace(extraTake)).rejects.toThrow('whole native take-in')
  const extraSubmit = structuredClone(t); extraSubmit.hooks.push(structuredClone(t.hooks[0]!))
  await expect(assertDeliveryUpgradeTrace(extraSubmit)).rejects.toThrow('submission audit')
  const foreign = structuredClone(t); foreign.hooks[0]!.session_id = 'foreign'
  await expect(assertDeliveryUpgradeTrace(foreign)).rejects.toThrow('submission count/session')
})

const scenarioSource = readFileSync(join(import.meta.dir, 'integration/test-75-fmk-agent-delivery-upgrade.sh'), 'utf8')
const harnessSource = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
function shellFunction(source: string, name: string): string {
  const match = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm').exec(source)
  if (!match) throw new Error('missing controlled shell function')
  return match[0]
}
function leakControl(surface: string | undefined, code: number, metadata: 'safe' | 'missing' | 'unsafe' = 'safe') {
  const h = scratch()
  for (const dir of ['home/.claude/projects', 'upgrade-evidence', 'state', 'bin', 'ad/bin', 'bootstrap']) mkdirSync(join(h.root, dir), { recursive: true })
  if (surface) {
    const path = join(h.root, surface); mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, fakeToken(BOT_TOKEN_PREFIX, 'intentional-leak-control'))
  }
  const slack = join(h.root, 'upgrade-evidence/slack-record.jsonl')
  writeFileSync(slack, JSON.stringify({ event: 'api', ...(metadata === 'missing' ? {} : { args_token_like: metadata === 'unsafe' }) }) + '\n')
  const script = join(h.root, 'leak-control.sh')
  writeFileSync(script, [
    'set -euo pipefail', 'SCENARIO_ROOT="$1"', 'EVIDENCE="$1/upgrade-evidence"', 'SLACK_STATE_DIR="$1/state"',
    'SCENARIO_BIN="$1/bin"', 'SCENARIO_AD_ROOT="$1/ad"', 'BOOTSTRAP_AD_ROOT="$1/bootstrap"',
    'SCENARIO_AD_SHIM_LOG="$1/ad/bin/agent-director-shim.log"', 'SCENARIO_TMUX_SHIM_LOG="$1/tmux-shim.log"',
    'SCENARIO_CSCB_RECORD="$1/cscb-processes"', 'SCENARIO_SHIM_DIAGNOSTICS="$1/upgrade-closing.err"',
    'SCENARIO_SLACK_RECORD="$EVIDENCE/slack-record.jsonl"',
    'fail() { printf "%s\\n" "$*" >&2; exit 1; }', shellFunction(harnessSource, 'count_token_like'),
    shellFunction(scenarioSource, 't75_leaks'), 'trap t75_leaks EXIT', `exit ${code}`,
  ].join('\n'))
  const result = spawnSync('/bin/bash', [script, h.root], {
    env: hostSafeChildEnv(h.home, { tools: ['bash', 'find', 'grep', 'wc', 'jq', 'cat'] }),
    cwd: h.root, encoding: 'utf8', timeout: 5_000,
  })
  expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
  assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
  return result
}
test('exit scanner registers before work and keeps raw tails/shim diagnostics private', () => {
  expect(scenarioSource).toContain('SCENARIO_LOG_TAIL_LINES=0')
  expect(scenarioSource.indexOf('on_exit t75_leaks')).toBeLessThan(scenarioSource.indexOf('mkdir -p "${EVIDENCE}"'))
  expect(scenarioSource.indexOf('on_exit t75_leaks')).toBeLessThan(scenarioSource.indexOf('npm view'))
})
test.each([0, 7])('clean exit scanner preserves scenario status %i and rejects missing/unsafe Slack argument flags', code => {
  const clean = leakControl(undefined, code)
  expect(clean.status).toBe(code)
  expect(clean.stdout).toContain('leak scan passed')
  for (const metadata of ['missing', 'unsafe'] as const) expect(leakControl(undefined, code, metadata).status).toBe(1)
})
test.each([
  'state/server.log', 'state/startup-errors.log', 'upgrade-evidence/adapter.err',
  'start.1.out', 'stop.out', 'install-sh.1.out', 'ad.err', 'bin/stub-claude-hooks.fixture.jsonl',
  'home/.claude/projects/worker.jsonl', 'ad/bin/agent-director-shim.log', 'tmux-shim.log',
  'cscb-processes', 'ad/ad-trail.jsonl', 'upgrade-closing.err',
])('exit scanner rejects leaked %s after success and after an earlier failure', surface => {
  for (const code of [0, 7]) {
    const result = leakControl(surface, code)
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('leak scan passed')
  }
})
