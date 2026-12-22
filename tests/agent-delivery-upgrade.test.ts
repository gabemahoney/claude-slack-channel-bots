import { expectRejectionToThrow, expectResolution } from './test-helpers/promise-assertions.ts'
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { DELIVERY_UPGRADE_FIXTURES, PUBLISHED_BRIDGE_0194_IDENTITY, assertDeliveryUpgradeLaunch, assertDeliveryUpgradeTrace, deliveryUpgradeHash, materializeDeliveryUpgrade, readDeliveryUpgradeManifest, withDeliveryUpgradeAgent } from './test-helpers/agent-delivery-upgrade.ts'
import { HISTORICAL_AGENT_DELIVERY_AD_RELEASE, PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY } from './test-helpers/agent-director-versions.ts'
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
  expect(sharedAppliedConfig(accepted!, path, { home: h.home }).personas.every(p => p.agentStatus === 'refused')).toBe(true)
  const before = structuredClone(accepted!)
  const current = withDeliveryUpgradeAgent(accepted!)
  const checked = parseSharedChannelState(Buffer.from(JSON.stringify(current)), path, { home: h.home })
  expect(checked).toBeDefined()
  const personas = sharedAppliedConfig(checked!, path, { home: h.home }).personas
  expect(personas.map(p => p.agent_delivery)).toEqual(['typed', 'busy_send', undefined])
  expect(personas.map(p => p.agentStatus)).toEqual(['supported', 'supported', 'refused'])
  expect(current.personas).toEqual(accepted!.personas)
  expect(accepted).toEqual(before)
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

describe('loading the delivery upgrade in the image', () => {
  const repo = resolve(import.meta.dir, '..')
  const entry = join(import.meta.dir, 'integration/fixtures/agent-delivery-upgrade-case.ts')
  const generator = join(import.meta.dir, 'test-helpers/agent-delivery-upgrade.ts')

  test('the entire adapter import graph needs neither repository src nor bare packages', () => {
    const visited = new Set<string>(), failures: string[] = []
    function visitFile(path: string): void {
      if (visited.has(path)) return
      visited.add(path)
      const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
      const label = relative(repo, path)
      function follow(specifier: string): void {
        if (/^(node:|bun:)/.test(specifier)) return
        if (!specifier.startsWith('.')) { failures.push(`${label}: bare package ${specifier}`); return }
        const target = resolve(dirname(path), specifier)
        if (target.startsWith(join(repo, 'src') + sep)) { failures.push(`${label}: repository src value import ${specifier}`); return }
        if (!target.startsWith(import.meta.dir + sep)) { failures.push(`${label}: import outside tests ${specifier}`); return }
        visitFile(target)
      }
      // Only these two syntactic scopes are host-only. Static imports are
      // never exempt, even when their bindings are used solely by a generator.
      const hostScopes = path === generator ? file.statements.flatMap<ts.Node>(s => {
        if (ts.isFunctionDeclaration(s) && s.name?.text === 'generateDeliveryUpgrade' && s.body) return [s.body]
        if (ts.isIfStatement(s) && s.expression.getText(file) === 'import.meta.main' && !s.elseStatement) return [s.thenStatement]
        return []
      }) : []
      function inHostScope(node: ts.Node): boolean {
        return hostScopes.some(scope => node.pos >= scope.pos && node.end <= scope.end)
      }
      function visit(node: ts.Node): void {
        if (ts.isImportDeclaration(node)) {
          const clause = node.importClause
          const bindings = clause?.namedBindings
          const typeOnly = clause?.isTypeOnly || (clause && !clause.name && bindings && ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 && bindings.elements.every(e => e.isTypeOnly))
          if (!typeOnly) follow((node.moduleSpecifier as ts.StringLiteral).text)
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
          const typeOnly = node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause) &&
            node.exportClause.elements.length > 0 && node.exportClause.elements.every(e => e.isTypeOnly))
          if (!typeOnly) follow((node.moduleSpecifier as ts.StringLiteral).text)
        } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
          const specifier = node.moduleReference.expression
          if (specifier && ts.isStringLiteral(specifier)) follow(specifier.text)
          else failures.push(`${label}: nonliteral static import`)
        } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && !inHostScope(node)) {
          const specifier = node.arguments[0]
          if (specifier && ts.isStringLiteralLike(specifier)) follow(specifier.text)
          else {
            // These resolve production code from the installed package passed
            // by the scenario, rather than the absent repository /src tree.
            const text = specifier?.getText(file) ?? ''
            if (!/^join\((?:pkg|resolve\(pkg\)), 'src\/[^']+'\)$/.test(text) &&
                !/^pkg \+ '\/src\/[^']+'$/.test(text) &&
                !/^import\.meta\.resolve\('agent-director', join\(pkg, 'src\/agent-director-client\.ts'\)\)$/.test(text)) {
              failures.push(`${label}: unbounded dynamic import ${text}`)
            }
          }
        }
        // No reachable fixture may call or alias the exempt generator. Its
        // declaration and references inside the main-only block are bounded.
        if (ts.isIdentifier(node) && node.text === 'generateDeliveryUpgrade' && !inHostScope(node) &&
            !(path === generator && ts.isFunctionDeclaration(node.parent) && node.parent.name === node)) {
          failures.push(`${label}: generator reference outside host-only scope`)
        }
        ts.forEachChild(node, visit)
      }
      visit(file)
    }
    visitFile(entry)
    expect([...visited].map(p => relative(import.meta.dir, p))).toEqual(expect.arrayContaining([
      'test-helpers/agent-delivery-upgrade.ts', 'test-helpers/host-safe-env.ts',
      'integration/fixtures/agent-delivery-switch.ts', 'integration/fixtures/transcript-receipts.ts',
      'integration/fixtures/stub-submission-audit.ts', 'integration/fixtures/ended-life.ts',
      'fixtures/claude-covered-versions.ts',
    ]))
    expect(failures).toEqual([])
  })

  function imageTree() {
    const h = scratch(), tree = join(h.root, 'image'), marker = join(h.root, 'image-marker')
    // As in shared-channel-upgrade-fixtures.test.ts, preserve /tests layout
    // without copying src or node_modules. Host helpers stay present so an
    // accidental eager credentials import fails on its real missing src edge.
    for (const rel of ['test-helpers', 'fixtures/agent-delivery-upgrade', 'fixtures/claude-covered-versions.ts',
      ...['agent-delivery-upgrade-case.ts', 'agent-delivery-switch.ts', 'transcript-receipts.ts',
        'stub-submission-audit.ts', 'ad-read-retry.ts', 'ended-life.ts', 'fmk-texts.ts'].map(f => `integration/fixtures/${f}`)]) {
      const dest = join(tree, 'tests', rel)
      mkdirSync(dirname(dest), { recursive: true })
      cpSync(join(import.meta.dir, rel), dest, { recursive: true })
    }
    // Reuse transcript-receipts.test.ts's scratch-marker relocation: retain
    // the complete CLI and guard, changing only its marker's literal path.
    for (const name of ['agent-delivery-upgrade-case.ts', 'fmk-texts.ts']) {
      const path = join(tree, 'tests/integration/fixtures', name), source = readFileSync(path, 'utf8')
      const guard = "existsSync('/etc/cscb-ci-image')"
      expect(source.split(guard)).toHaveLength(2)
      writeFileSync(path, source.replace(guard, `existsSync(${JSON.stringify(marker)})`))
    }
    mkdirSync(h.home)
    function run(name: string, args: string[]) {
      expect(existsSync(join(tree, 'src'))).toBe(false)
      expect(existsSync(join(tree, 'node_modules'))).toBe(false)
      expect(existsSync(join(tree, 'tests/node_modules'))).toBe(false)
      const r = runInFakeHome({ home: h.home, scriptPath: join(tree, 'tests/integration/fixtures', name), args, noInstall: true,
        cwd: tree, tools: [], env: { SCENARIO_ROOT: h.root }, timeoutMs: 3_000 })
      expect(r.observedHomedir).toBe(h.home)
      assertNoLeak({ stdout: r.stdout, stderr: r.stderr })
      return { status: r.status, stdout: r.payloadStdout, stderr: r.stderr }
    }
    return { ...h, tree, marker, run }
  }

  test('copied adapter and printer keep their marker refusal before loading anything', () => {
    const h = imageTree()
    for (const [name, command] of [['agent-delivery-upgrade-case.ts', 'bridge-identity'], ['fmk-texts.ts', 'preAgentDeliveryRelease']]) {
      const result = h.run(name!, [command!])
      expect(result.status).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('/etc/cscb-ci-image')
      expect(existsSync(h.stateDir)).toBe(false)
    }
  })

  test('bridge-identity runs with --no-install in a src-less, node_modules-less tests tree', () => {
    const h = imageTree(); writeFileSync(h.marker, '')
    const result = h.run('agent-delivery-upgrade-case.ts', ['bridge-identity'])
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
    expect(JSON.parse(result.stdout)).toEqual({ name: 'claude-slack-channel-bots', version: '0.19.4', ...PUBLISHED_BRIDGE_0194_IDENTITY })
    expect(existsSync(h.stateDir)).toBe(false)
  })

  test('materialize runs with --no-install in a src-less, node_modules-less tests tree', () => {
    const h = imageTree(); writeFileSync(h.marker, '')
    const result = h.run('agent-delivery-upgrade-case.ts', ['materialize', h.stateDir, h.home])
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
    const manifest = readDeliveryUpgradeManifest()
    expect(JSON.parse(result.stdout)).toEqual(manifest)
    for (const [file, pin] of Object.entries(manifest.files)) {
      const evidence = readFileSync(join(h.root, 'historical-evidence', file))
      expect(deliveryUpgradeHash(evidence)).toBe(pin.sha256)
      const target = join(h.stateDir, file.startsWith('state/') ? file.slice(6) : file)
      expect(readFileSync(target, 'utf8')).toBe(evidence.toString('utf8').split(manifest.generationHome).join(h.home))
    }
  })

  test('preAgentDeliveryRelease prints the frozen historical identity without src or node_modules', () => {
    const h = imageTree(); writeFileSync(h.marker, '')
    const result = h.run('fmk-texts.ts', ['preAgentDeliveryRelease'])
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
    expect(JSON.parse(result.stdout)).toEqual(HISTORICAL_AGENT_DELIVERY_AD_RELEASE)
  })

  test('Test 75 obtains historical identity from the guarded text printer, never the adapter', () => {
    const executable = scenarioSource.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
    const historicalPrints = executable.match(/^printed preAgentDeliveryRelease > "\$\{HISTORICAL\}\/release\.json" \|\| fail 'historical AD identity unavailable'$/gm) ?? []
    expect(historicalPrints).toHaveLength(1)
    expect(executable).not.toMatch(/\bentry\s+['"]?historical-ad\b/)
    expect(readFileSync(entry, 'utf8')).not.toMatch(/command\s*===\s*['"]historical-ad['"]/)
  })

  test('preAgentDeliveryClientIntegrity prints the frozen client integrity without src or node_modules', () => {
    const h = imageTree(); writeFileSync(h.marker, '')
    const result = h.run('fmk-texts.ts', ['preAgentDeliveryClientIntegrity'])
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' })
    expect(result.stdout).toBe(PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY)
  })

  test.each(['missing', 'duplicate', 'malformed', 'expression'])('preAgentDeliveryClientIntegrity refuses a %s frozen literal with no output', mode => {
    const h = imageTree(); writeFileSync(h.marker, '')
    const path = join(h.tree, 'tests/test-helpers/agent-director-versions.ts'), original = readFileSync(path, 'utf8')
    const line = original.match(/^export const PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY = .+$/m)![0]
    const literal = line.match(/'([^']+)'/)![1]!
    const changed = mode === 'missing' ? original.replace(line, '')
      : mode === 'duplicate' ? `${original}\n${line}\n`
      : mode === 'malformed' ? original.replace(line, `export const PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY = '${literal.slice(0, -4)}'`)
      : original.replace(line, `export const PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY = String('${literal}')`)
    expect(changed).not.toBe(original)
    writeFileSync(path, changed)
    const result = h.run('fmk-texts.ts', ['preAgentDeliveryClientIntegrity'])
    expect(result.status).not.toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('historical release metadata PRE_AGENT_DELIVERY_AD_CLIENT_INTEGRITY must be one literal export')
  })

  test('Test 75 pins the historical client to the frozen integrity and never requires a registry gitHead', () => {
    const executable = scenarioSource.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
    expect(executable).not.toContain('gitHead')
    expect(executable.match(/^printed preAgentDeliveryClientIntegrity > "\$\{HISTORICAL\}\/client-integrity\.txt" \|\| fail 'historical client integrity unavailable'$/gm) ?? []).toHaveLength(1)
    const pins = executable.match(/^\[\[ "\$\(jq -er \.integrity "\$\{EVIDENCE\}\/bridge-client\.json"\)" == "\$\(< "\$\{HISTORICAL\}\/client-integrity\.txt"\)" \]\] \|\| fail 'historical client integrity differs from the frozen identity'$/gm) ?? []
    expect(pins).toHaveLength(1)
    // The installed client must also equal the registry, so all three agree.
    expect(executable).toContain(`"$(jq -er .integrity "\${EVIDENCE}/bridge-client.json")" == "$(jq -er '."dist.integrity"' "\${EVIDENCE}/bridge-client-registry.json")"`)
    // The frozen pin is checked before any historical artifact is downloaded.
    expect(executable.indexOf(pins[0]!)).toBeLessThan(executable.indexOf('releases/download/v${OLD_VERSION}'))
  })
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
    env: { SCENARIO_ROOT: h.root },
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
  expect(await expectResolution(assertDeliveryUpgradeTrace(t))).toBeUndefined()
  const extraTake = structuredClone(t); extraTake.transcript.push(structuredClone(t.transcript[0]!))
  await expectRejectionToThrow(assertDeliveryUpgradeTrace(extraTake), 'whole native take-in')
  const extraSubmit = structuredClone(t); extraSubmit.hooks.push(structuredClone(t.hooks[0]!))
  await expectRejectionToThrow(assertDeliveryUpgradeTrace(extraSubmit), 'submission audit')
  const foreign = structuredClone(t); foreign.hooks[0]!.session_id = 'foreign'
  await expectRejectionToThrow(assertDeliveryUpgradeTrace(foreign), 'submission count/session')
})

const scenarioSource = readFileSync(join(import.meta.dir, 'integration/test-75-fmk-agent-delivery-upgrade.sh'), 'utf8')
const printerSource = readFileSync(join(import.meta.dir, 'integration/fixtures/fmk-texts.ts'), 'utf8')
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
test('the candidate client check runs as test-13 runs it: own HOME, RC binary first, ERROR line quoted', () => {
  const executable = scenarioSource.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
  expect(executable.match(/ad-client-check\.sh/g)).toHaveLength(1)
  const call = executable.indexOf('/opt/agent-director/check/ad-client-check.sh --package "${PKG}"')
  const env = executable.lastIndexOf('if ! env HOME="${SCENARIO_ROOT}/ad-check-home" PATH="$(dirname -- "${SCENARIO_RELEASE_BIN}"):${PATH}" \\\n', call)
  expect(env).toBeGreaterThan(-1)
  expect(executable.slice(env, call)).not.toContain('\n\n')
  expect(executable.indexOf('mkdir "${SCENARIO_ROOT}/ad-check-home"')).toBeLessThan(env)
  expect(executable.indexOf("install_ad_release 'joint install: RC installer and migrations over historical store'")).toBeLessThan(env)
  const block = executable.slice(call, executable.indexOf('\nfi\n', call))
  expect(block).toContain('> "${EVIDENCE}/candidate-client-check.out" 2>&1; then')
  expect(block).toContain(`fail "candidate runtime/client provenance check failed: $(grep -m1 '^ERROR:' "\${EVIDENCE}/candidate-client-check.out" || echo 'no ERROR line')"`)
  // The global RC binary, never the historical one bound only inside t75_historical_install.
  expect(executable.match(/^\s*local SCENARIO_RELEASE_BIN=/gm)).toHaveLength(1)
  expect(shellFunction(scenarioSource, 't75_historical_install')).toContain('local SCENARIO_RELEASE_BIN=')
})
function keepFailureControl(files: Record<string, string>) {
  const h = scratch()
  const evidence = join(h.root, 'upgrade-evidence')
  mkdirSync(evidence, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(evidence, name), text)
  const script = join(h.root, 'keep-control.sh')
  writeFileSync(script, [
    'set -euo pipefail', 'EVIDENCE="$1/upgrade-evidence"',
    'fail() { printf "%s\\n" "$*" >&2; exit 1; }', shellFunction(harnessSource, 'count_token_like'),
    shellFunction(scenarioSource, 't75_keep_failure'), 't75_keep_failure',
  ].join('\n'))
  const before = treeSnapshot(h.root)
  const result = spawnSync('/bin/bash', [script, h.root], {
    env: hostSafeChildEnv(h.home, { tools: ['bash', 'grep', 'wc', 'tail', 'sed'] }),
    cwd: h.root, encoding: 'utf8', timeout: 5_000,
  })
  expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
  assertNoLeak({ stdout: result.stdout, stderr: result.stderr })
  // It writes no file anywhere: /ci's results-ownership admits only the script's log.
  expect(treeSnapshot(h.root)).toEqual(before)
  return result
}
test('a failed Test 75 quotes its leak-checked step outputs on stderr and writes no results file', () => {
  expect(scenarioSource.indexOf('on_failure t75_keep_failure')).toBeLessThan(scenarioSource.indexOf('mkdir -p "${EVIDENCE}"'))
  expect(shellFunction(scenarioSource, 't75_keep_failure')).not.toContain('/test-results')
  const long = Array.from({ length: 45 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
  const ok = keepFailureControl({
    'candidate-client-check.out': 'ERROR: ad-client check 5 (binary): no agent-director binary on PATH\n',
    'alpha.bridge.fifo-diagnosis.err': long, 'printer.err': '', 'facts.json': '{}', 'bridge.db': 'x',
  })
  expect(ok.status).toBe(0)
  expect(ok.stdout).toBe('')
  expect(ok.stderr).toBe([
    '--- test-75 evidence candidate-client-check.out (last 40 lines) ---',
    '  | ERROR: ad-client check 5 (binary): no agent-director binary on PATH',
    '--- test-75 evidence alpha.bridge.fifo-diagnosis.err (last 40 lines) ---',
    ...Array.from({ length: 40 }, (_, i) => `  | line ${i + 6}`), '',
  ].join('\n'))
  expect(ok.stderr.split('\n').some(line => line.startsWith('FAIL'))).toBe(false)
  const none = keepFailureControl({ 'printer.err': '' })
  expect([none.status, none.stderr]).toEqual([0, ''])
  const leaked = keepFailureControl({ 'start-1.out': fakeToken(BOT_TOKEN_PREFIX, 'intentional-leak-control') })
  expect(leaked.status).toBe(1)
  expect(leaked.stderr).toBe('Test 75 failure evidence failed leak check\n')
})
const FIFO_SID = 'bridge-sid', FIFO_ID = 'cscb-alpha'
function fifoFixture() {
  return {
    originals: [{ seq: 1, kind: 'accepted' }, { seq: 2, kind: 'accepted' }],
    history: [
      { seq: 1, kind: 'accepted' }, { seq: 2, kind: 'accepted' },
      { seq: 1, kind: 'fixed', parts: ['first secret-ish text'] }, { seq: 2, kind: 'fixed', parts: ['second secret-ish text'] },
      { seq: 1, kind: 'sent', session_id: FIFO_SID }, { seq: 1, kind: 'submitted', session_id: FIFO_SID, instance_id: FIFO_ID },
      { seq: 1, kind: 'delivered' },
      { seq: 2, kind: 'sent', session_id: FIFO_SID }, { seq: 2, kind: 'submitted', session_id: FIFO_SID, instance_id: FIFO_ID },
      { seq: 2, kind: 'delivered' },
    ] as Record<string, unknown>[],
    transcript: [
      { type: 'system' },
      { type: 'user', sessionId: FIFO_SID, message: { role: 'user', content: 'first secret-ish text' } },
      { type: 'user', sessionId: FIFO_SID, message: { role: 'user', content: 'second secret-ish text' } },
    ] as Record<string, unknown>[],
  }
}
type FifoCase = ReturnType<typeof fifoFixture>
function fifoControl(mutate: (f: FifoCase) => void, call = 't75_fifo alpha bridge "$1/transcript.jsonl" 0') {
  const h = scratch()
  const evidence = join(h.root, 'upgrade-evidence')
  mkdirSync(evidence, { recursive: true })
  const f = fifoFixture(); mutate(f)
  const lines = (rows: object[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n'
  writeFileSync(join(evidence, 'alpha.bridge.original.jsonl'), lines(f.originals))
  writeFileSync(join(evidence, 'alpha.bridge.history.jsonl'), lines(f.history))
  writeFileSync(join(h.root, 'transcript.jsonl'), lines(f.transcript))
  const script = join(h.root, 'fifo-control.sh')
  writeFileSync(script, [
    'set -euo pipefail', 'EVIDENCE="$1/upgrade-evidence"', `declare -A SID=([alpha]=${FIFO_SID}) ID=([alpha]=${FIFO_ID})`,
    'fail() { printf "%s\\n" "$*" >&2; exit 1; }', '_scenario_scratch_file() { :; }', 'sleep() { :; }',
    'shared_queue_snapshot() { cp -- "$3" "$1"; }',
    shellFunction(scenarioSource, 't75_originals'), shellFunction(scenarioSource, 't75_fifo_summary'),
    shellFunction(scenarioSource, 't75_fifo_failed_clause'), shellFunction(scenarioSource, 't75_fifo'), call,
  ].join('\n'))
  const result = spawnSync('/bin/bash', [script, h.root], {
    env: hostSafeChildEnv(h.home, { tools: ['bash', 'jq', 'cp', 'cat'] }),
    cwd: h.root, encoding: 'utf8', timeout: 5_000,
  })
  expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
  const diagnosis = join(evidence, 'alpha.bridge.fifo-diagnosis.err')
  return { result, diagnosis: existsSync(diagnosis) ? readFileSync(diagnosis, 'utf8') : null }
}
test('a correct take-in passes and still records its clause evidence, without message text', () => {
  const { result, diagnosis } = fifoControl(() => {})
  expect(result.status).toBe(0)
  expect(diagnosis).toBeNull()
  expect(result.stdout).not.toContain('secret-ish')
  const [head, json] = [result.stdout.slice(0, 'take-in alpha bridge: '.length), result.stdout.slice('take-in alpha bridge: '.length)]
  expect(head).toBe('take-in alpha bridge: ')
  expect(JSON.parse(json)).toEqual({
    original_seqs: [1, 2], fixed_seqs: [1, 2], fixed_parts: [1, 1], takes: 2, parts: 2, take_equals_part: [true, true],
    foreign_take_sessions: 0, delivered_seqs: [1, 2], sent_kinds: ['sent', 'submitted', 'sent', 'submitted'],
    foreign_sent_sessions: 0, foreign_submitted_instances: 0,
    clauses: { two_fixed: true, one_part_each: true, takes_equal_parts: true, takes_own_session: true, delivered_equal_fixed: true, sent_submitted_own: true },
  })
})
const drop = (f: FifoCase, pred: (r: Record<string, unknown>) => boolean) => { f.history = f.history.filter(r => !pred(r)) }
// A missing fixed record necessarily also unmatches parts and delivered seqs;
// every other control falsifies its clause alone.
test.each([
  ['two_fixed', (f: FifoCase) => drop(f, r => r.kind === 'fixed' && r.seq === 2), ['two_fixed', 'takes_equal_parts', 'delivered_equal_fixed']],
  ['one_part_each', (f: FifoCase) => {
    drop(f, r => r.kind === 'fixed')
    f.history.push({ seq: 1, kind: 'fixed', parts: ['first secret-ish text', 'second secret-ish text'] }, { seq: 2, kind: 'fixed', parts: [] })
  }, ['one_part_each']],
  ['takes_equal_parts', (f: FifoCase) => { f.transcript = f.transcript.slice(0, 2) }, ['takes_equal_parts']],
  ['takes_own_session', (f: FifoCase) => { f.transcript[2] = { ...f.transcript[2], sessionId: 'foreign' } }, ['takes_own_session']],
  ['delivered_equal_fixed', (f: FifoCase) => drop(f, r => r.kind === 'delivered' && r.seq === 2), ['delivered_equal_fixed']],
  ['sent_submitted_own', (f: FifoCase) => { f.history.push({ seq: 2, kind: 'submitted', session_id: FIFO_SID, instance_id: 'foreign' }) }, ['sent_submitted_own']],
] as const)('a take-in with %s false fails naming it first, with an early and a late diagnosis', (clause, mutate, falseSet) => {
  const { result, diagnosis } = fifoControl(mutate)
  expect(result.status).toBe(1)
  expect(result.stderr).toBe(`bridge: foreign, duplicate, missing or out-of-order take-in (alpha: ${clause} false)\n`)
  expect(diagnosis).not.toBeNull()
  const [early, late, ...rest] = diagnosis!.split('\n')
  expect(rest).toEqual([''])
  const clauses = JSON.parse(early!).clauses as Record<string, boolean>
  expect(Object.entries(clauses).filter(([, v]) => !v).map(([k]) => k)).toEqual([...falseSet])
  expect(late!.startsWith('late (5 s): {')).toBe(true)
  expect(JSON.parse(late!.slice('late (5 s): '.length)).clauses).toEqual(clauses)
  expect(diagnosis).not.toContain('secret-ish')
})
test('the take-in summary keeps the original single-expression verdict', () => {
  const summary = shellFunction(scenarioSource, 't75_fifo_summary')
  for (const clause of ['($fixed|length)==2', 'all($fixed[]; (.parts|length)==1)', '($takes|map(.message.content))==$parts',
    'all($takes[]; .sessionId==$sid)', '($delivered==($fixed|map(.seq)))',
    'all($sent[]; .session_id==$sid and (.kind!="submitted" or .instance_id==$id))']) expect(summary).toContain(clause)
  // Every restore and bridge caller goes through the clause check.
  expect(scenarioSource.match(/^\s*t75_fifo /gm)).toHaveLength(2)
})
// Receipts read the live journal after t75_receipted's snapshot; the wait ends
// only when that judged snapshot holds a delivered record per fixed seq.
function receiptedControl(phase: 'bridge' | 'restore', mutate: (f: FifoCase) => void) {
  const h = scratch()
  const evidence = join(h.root, 'upgrade-evidence')
  mkdirSync(evidence, { recursive: true })
  const f = fifoFixture(); mutate(f)
  const lines = (rows: object[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n'
  // Restore judges the refused-time acceptances (new), not the whole history (original).
  writeFileSync(join(evidence, `alpha.${phase}.original.jsonl`), lines(phase === 'restore' ? [{ seq: 9, kind: 'accepted' }] : f.originals))
  if (phase === 'restore') writeFileSync(join(evidence, 'alpha.restore.new.jsonl'), lines(f.originals))
  writeFileSync(join(h.root, 'live.jsonl'), lines(f.history))
  const complete = JSON.stringify({ accepted: phase === 'restore' ? 4 : 2, complete: true, progress: phase === 'restore' ? 4 : 2, incomplete: 0 })
  const script = join(h.root, 'receipted-control.sh')
  writeFileSync(script, [
    'set -euo pipefail', 'EVIDENCE="$1/upgrade-evidence"', 'LIVE="$1/live.jsonl"',
    'shared_queue_snapshot() { cp -- "${LIVE}" "$1"; }', `shared_queue_receipts() { printf '%s\\n' '${complete}'; }`,
    shellFunction(scenarioSource, 't75_originals'), shellFunction(scenarioSource, 't75_receipted'),
    `t75_receipted alpha ${phase}`,
  ].join('\n'))
  const result = spawnSync('/bin/bash', [script, h.root], {
    env: hostSafeChildEnv(h.home, { tools: ['bash', 'jq', 'cp'] }),
    cwd: h.root, encoding: 'utf8', timeout: 5_000,
  })
  expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
  return result
}
test.each(['bridge', 'restore'] as const)('%s receipts complete on the live journal do not end the wait until the judged snapshot holds every delivered record', phase => {
  expect(receiptedControl(phase, () => {}).status).toBe(0)
  expect(receiptedControl(phase, f => drop(f, r => r.kind === 'delivered' && r.seq === 2)).status).toBe(1)
  expect(receiptedControl(phase, f => drop(f, r => r.kind === 'delivered')).status).toBe(1)
})
test('the stale snapshot the wait now refuses still fails the unchanged delivered_equal_fixed clause', () => {
  const { result } = fifoControl(f => drop(f, r => r.kind === 'delivered' && r.seq === 2))
  expect(result.stderr).toBe('bridge: foreign, duplicate, missing or out-of-order take-in (alpha: delivered_equal_fixed false)\n')
})
test('the wait and the take-in judge the same originals, through t75_originals', () => {
  expect(shellFunction(scenarioSource, 't75_receipted')).toContain('"$(t75_originals "${key}" "${phase}")"')
  expect(shellFunction(scenarioSource, 't75_fifo')).toContain('originals="$(t75_originals "${key}" "${phase}")"')
  for (const name of ['t75_receipted', 't75_fifo']) expect(shellFunction(scenarioSource, name)).not.toContain('new.jsonl')
  expect(shellFunction(scenarioSource, 't75_originals')).toContain('"${EVIDENCE}/$1.restore.new.jsonl"')
})
// fmk-texts.ts writes its value with Bun.write(Bun.stdout); an empty value
// truncates a regular-file stdout, the runner's script log. Test 75 never lets
// an empty-value check printer inherit that log.
test('Test 75 sends its empty-value check printers to /dev/null, never to the script log', () => {
  expect(printerSource).toContain('await Bun.write(Bun.stdout, value)')
  for (const helper of ['configuration_application_preserved', 'configuration_record_matches']) {
    const calls = scenarioSource.split('\n').filter(line => new RegExp(`^\\s*${helper} `).test(line))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(/ > \/dev\/null( |$)/)
  }
})
// Bravo is Test 75's only busy_send Bot: AD 0.18.8 gives it a native row on the
// bridge and the candidate a covered row after the upgrade. The final whole-trace
// proof judges its bridge-era parts under that covered row, so the shared receipt
// view must keep native proof for parts without covered evidence.
test('bravo is the only route-changing Bot, and the receipt view keeps native proof for its bridge parts', () => {
  const choices = (file: string) => {
    const lines = scenarioSource.split('\n').filter(line => line.includes(`"\${EVIDENCE}/${file}"`) && line.startsWith('jq -e'))
    expect(lines).toHaveLength(1)
    return lines[0]
  }
  expect(choices('bridge-loader.json')).toContain('.choices==[{key:"alpha",delivery:"typed"},{key:"bravo",delivery:"busy_send"},{key:"charlie"}]')
  expect(choices('restored-loader.json')).toContain('.choices==[{key:"alpha",delivery:"typed"},{key:"bravo",delivery:"busy_send"},{key:"charlie",delivery:"typed"}]')
  expect(scenarioSource).toContain('choice=typed; [[ "${key}" != bravo ]] || choice=busy_send')
  expect(printerSource).toContain("if (worker.row.busy_send === 'covered' && coveredPart(rows, item.seq, index + 1, matches[0])) {")
  expect(printerSource).not.toMatch(/if \(worker\.row\.busy_send === 'covered'\) \{/)
})
const BRIDGE_MCP = { event: 'connected', session_id: 'bridge-session', reason: 'start', pid: 100 }
const PROBE_MCP = { event: 'connected', session_id: 'probe-session', reason: 'start', pid: 300 }
const CANDIDATE_MCP = { event: 'connected', session_id: 'candidate-session', reason: 'start', pid: 200 }
function mcpControl(call: string, records: object[], opts: { probe?: number, logLines?: readonly string[], wsOpen?: number } = {}) {
  const h = scratch()
  const evidence = join(h.root, 'upgrade-evidence'), state = join(h.root, 'state')
  mkdirSync(evidence, { recursive: true }); mkdirSync(state)
  writeFileSync(join(h.root, 'sessions.jsonl'), records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : ''))
  writeFileSync(join(evidence, 'charlie.bridge-mcp.json'), JSON.stringify(BRIDGE_MCP) + '\n')
  writeFileSync(join(state, 'server.log'), ['bridge: session connected charlie', ...(opts.logLines ?? [])].join('\n') + '\n')
  const script = join(h.root, 'mcp-control.sh')
  writeFileSync(script, [
    'set -euo pipefail', 'EVIDENCE="$1/upgrade-evidence"', 'SLACK_STATE_DIR="$1/state"', 'LOG_FROM=1',
    'declare -A WORK=([charlie]="$1/sessions.jsonl")', ...(opts.probe ? [`PROBE=${opts.probe}`] : []),
    'fail() { printf "%s\\n" "$*" >&2; exit 1; }', 'stub_session_sessions() { cat "$1"; }', 't75_ready() { :; }',
    'session_connected_match() { printf "session connected %s" "$1"; }',
    'count_in() { local n; n="$(grep -cF -- "$2" "$1" || true)"; printf "%s\\n" "${n:-0}"; }',
    `slack_stub_record_count() { echo ${opts.wsOpen ?? 2}; }`,
    shellFunction(scenarioSource, 't75_mcp'), shellFunction(scenarioSource, 't75_candidate_ready'), call,
  ].join('\n'))
  const result = spawnSync('/bin/bash', [script, h.root], {
    env: hostSafeChildEnv(h.home, { tools: ['bash', 'jq', 'cat', 'tail', 'grep'] }),
    cwd: h.root, encoding: 'utf8', timeout: 5_000,
  })
  expect(result.error).toBeUndefined(); expect(result.signal).toBeNull()
  return result
}
test('t75_mcp never reports the deliberate refused probe as a worker connection', () => {
  const unprobed = mcpControl('t75_mcp charlie', [BRIDGE_MCP, PROBE_MCP])
  expect(JSON.parse(unprobed.stdout)).toEqual(PROBE_MCP)
  const probed = mcpControl('t75_mcp charlie', [BRIDGE_MCP, PROBE_MCP], { probe: 300 })
  expect(probed.status).toBe(0)
  expect(JSON.parse(probed.stdout)).toEqual(BRIDGE_MCP)
  // The refusal assertion compares this probe-free record with the bridge's.
  expect(shellFunction(scenarioSource, 't75_refused')).toContain('[[ "$(t75_mcp charlie)" == "$(cat "${EVIDENCE}/charlie.bridge-mcp.json")" ]]')
})
test.each([
  ['only the stopped bridge evidence', [BRIDGE_MCP], {}, 1],
  ['a new server registration but only the bridge connection', [BRIDGE_MCP], { logLines: ['session connected charlie'] }, 1],
  ['a new connection but no registration since the candidate boot', [BRIDGE_MCP, CANDIDATE_MCP], {}, 1],
  ['only the refused probe connected since the bridge', [BRIDGE_MCP, PROBE_MCP], { probe: 300, logLines: ['session connected charlie'] }, 1],
  ['no candidate Slack socket yet', [BRIDGE_MCP, CANDIDATE_MCP], { logLines: ['session connected charlie'], wsOpen: 1 }, 1],
  ['a registration and connection of its own', [BRIDGE_MCP, PROBE_MCP, CANDIDATE_MCP], { probe: 300, logLines: ['session connected charlie'] }, 0],
] as const)('candidate readiness with %s', (_, records, opts, status) => {
  expect(mcpControl('t75_candidate_ready charlie covered', [...records], opts).status).toBe(status)
})
test('every same-session check waits on candidate readiness, not on the bridge-era predicate', () => {
  const same = shellFunction(scenarioSource, 't75_same_session')
  expect(same).toContain('wait_until 150 "${key}: resumed service/coverage/MCP missing" t75_candidate_ready "${key}" "${coverage}"')
  expect(same).not.toMatch(/\bt75_ready\b/)
  expect(scenarioSource.indexOf('LOG_FROM="$(wc -l < "${SLACK_STATE_DIR}/server.log")"')).toBeLessThan(scenarioSource.indexOf('t75_same_session alpha'))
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

/** A lexical inventory, not a proof of initialization: uppercase names Test 75
 * expands without a default (`${N}`, `$N`, `${N[k]}`) that have no global
 * assignment (`N=`, `N[k]=`, `export N=`, `declare -g N=`) or array
 * declaration (`declare -A|-a`) in Test 75 or scenario.sh. Under `set -u`
 * such a name aborts without a FAIL line (921eec51's PACKAGE_TGZ). Limits:
 * it ignores execution order (the PACKAGE_TGZ test checks that separately),
 * cannot tell which array keys are written, and treats any global assignment
 * anywhere in the two files as sufficient. `local` assignments and bare
 * declarations never count. HOME comes from the environment. */
function unassignedTest75Names(script: string, harness: string): string[] {
  const code = (text: string) => text.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
  const body = code(script), sources = `${body}\n${code(harness)}`
  const used = new Set([...body.matchAll(/\$\{([A-Z_][A-Z0-9_]*)(?![A-Za-z0-9_]|\[@\]|:?[-?=+])/g), ...body.matchAll(/\$([A-Z_][A-Z0-9_]*)/g)].map(m => m[1]!))
  const arrays = new Set([...sources.matchAll(/^\s*declare\s+(?:-[A-Za-z]*[Aa][A-Za-z]*\s+)+([A-Za-z_][A-Za-z0-9_ ]*)$/gm)]
    .flatMap(m => m[1]!.trim().split(/\s+/)))
  return [...used].filter(name => name !== 'HOME' && !arrays.has(name)
    && !new RegExp(`(?:^|[\\s;(])(?:export\\s+|declare\\s+-[A-Za-z]*g[A-Za-z]*\\s+)?(?<!local\\s)${name}(?:\\[[^\\]]*\\])?\\+?=`, 'm').test(
      sources.split('\n').filter(line => !/^\s*local\s/.test(line)).join('\n'))).sort()
}

test.each([
  ['an uncalled function local', 'unused() { local REVIEW_MISSING=1; }\necho "${REVIEW_MISSING}"', ['REVIEW_MISSING']],
  ['a bare declaration', 'declare REVIEW_MISSING\necho "${REVIEW_MISSING}"', ['REVIEW_MISSING']],
  ['an unbraced expansion', 'echo "$REVIEW_MISSING"', ['REVIEW_MISSING']],
  ['a defaulted expansion', 'echo "${REVIEW_OPTIONAL:-}" "${REVIEW_OTHER-x}" "${REVIEW_REQ:?}"', []],
  ['a global assignment', 'REVIEW_SET=1\necho "${REVIEW_SET}"', []],
  ['an associative array', 'declare -A REVIEW_MAP\necho "${REVIEW_MAP[k]}"', []],
] as const)('the Test 75 variable inventory handles %s', (_, script, expected) => {
  expect(unassignedTest75Names(script, '')).toEqual([...expected])
})

test('Test 75 assigns every uppercase variable it expands, PACKAGE_TGZ first', () => {
  expect(unassignedTest75Names(scenarioSource, harnessSource)).toEqual([])
  const assignment = scenarioSource.match(/^PACKAGE_TGZ=\/tmp\/package\.tgz$/gm) ?? []
  expect(assignment).toHaveLength(1)
  const guard = "[[ -f \"${PACKAGE_TGZ}\" && ! -L \"${PACKAGE_TGZ}\" ]] || fail 'candidate PACKAGE_TGZ /tmp/package.tgz missing'"
  const executable = scenarioSource.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
  // Assigned before any expansion anywhere in the script; the guard is the first.
  const ordered = (text: string) => {
    const lines = text.split('\n').filter(line => !line.trimStart().startsWith('#'))
    const assigned = lines.findIndex(line => line === 'PACKAGE_TGZ=/tmp/package.tgz')
    const firstRead = lines.findIndex(line => /\$\{?PACKAGE_TGZ\b/.test(line))
    return { assigned, firstRead, guardFirst: lines[firstRead] === guard }
  }
  expect(ordered(scenarioSource)).toMatchObject({ guardFirst: true })
  const { assigned, firstRead } = ordered(scenarioSource)
  expect(assigned).toBeGreaterThanOrEqual(0)
  expect(firstRead).toBe(assigned + 1)
  // The guard precedes the bridge phase.
  expect(executable.indexOf(guard)).toBeGreaterThanOrEqual(0)
  expect(executable.indexOf(guard)).toBeLessThan(executable.indexOf('\nt75_start\n'))
  // Negative controls: 921eec51's script, without the assignment, is caught;
  // a read placed before the assignment breaks the ordering.
  const before = scenarioSource.replace(/^PACKAGE_TGZ=\/tmp\/package\.tgz\n/m, '')
  expect(unassignedTest75Names(before, harnessSource)).toEqual(['PACKAGE_TGZ'])
  const early = ordered(scenarioSource.replace(/^PACKAGE_TGZ=\/tmp\/package\.tgz$/m, ': "${PACKAGE_TGZ}"\nPACKAGE_TGZ=/tmp/package.tgz'))
  expect(early.firstRead).toBeLessThan(early.assigned)
})
