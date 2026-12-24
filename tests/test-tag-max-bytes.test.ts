/** b.w3o: execute startup/driver wiring with inert boundaries. No main(),
 * native process, Slack client, model or credentials are used. These controls
 * prove fixture design and durable splitting, not provider acceptance. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import * as configModule from '../src/config.ts'
import { createDeliveryPreparation, type DeliveryPreparationDeps } from '../src/delivery-intake.ts'
import { createDeliveryQueue, type DeliveryQueue } from '../src/delivery-queue.ts'
import { tagMaxBytesFor, TAG_MAX_BYTES_MACOS } from '../src/tag-wrapper.ts'
import { codexAC15Message, codexSlackInput, tagReadback } from './real-agent/codex-ai.ts'
import { assertNoLeak } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { readQueue } from './test-helpers/delivery-queue.ts'

const server = ts.createSourceFile('server.ts', readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
const main = server.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === 'main')!
const statements = main.body!.statements
const constructions = statements.filter(n => ts.isExpressionStatement(n) && ts.isBinaryExpression(n.expression)
  && n.expression.left.getText(server) === 'deliveryPreparation' && n.expression.right.getText(server).startsWith('createDeliveryPreparation('))
const preparation = constructions[0]!

function evaluate<T>(program: string, deps: Record<string, unknown>): T {
  return new Function('deps', `with (deps) { ${new Bun.Transpiler({ loader: 'ts' }).transformSync(program)} }`)(deps) as T
}

/** Execute the actual construction plus its private startup declarations and
 * warning. Production callbacks stay intact; only the constructor is captured. */
function startup(platform: string, initial: object, queue?: DeliveryQueue) {
  const logs: string[] = []
  const selected = statements.filter(n => n === preparation
    || (ts.isIfStatement(n) || ts.isVariableStatement(n)) && /test_tag_max_bytes|testTagMaxBytes/.test(n.getText(server)))
  const result = evaluate<{ captured: DeliveryPreparationDeps; replaceConfig(next: object): void }>(`
    let personaConfig = initial, deliveryPreparation, captured;
    const createDeliveryPreparation = value => { captured = value; return {}; };
    ${selected.map(n => n.getText(server)).join('\n')}
    return { captured, replaceConfig: next => { personaConfig = next; } };
  `, {
    initial, process: { platform }, console: { error: (line: string) => logs.push(line) },
    tagMaxBytesFor, TAG_MAX_BYTES_MACOS, TEST_TAG_MAX_BYTES_KEY: configModule.TEST_TAG_MAX_BYTES_KEY,
    TEST_TAG_MAX_BYTES_WARNING: Reflect.get(configModule, 'TEST_TAG_MAX_BYTES_WARNING'),
    deliveryQueue: queue, resolvePersonaUserName: async () => 'stub-u0aiac15', clientFor: () => undefined,
    getAppliedPersona: () => undefined, deliveryQueueWake: { wake() {} },
  })
  return { ...result, logs }
}

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'test-tag-max-bytes-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('private tag cap startup capture', () => {
  test.each(['linux', 'darwin'])('%s keeps its platform default and captures the explicit shipped cap once', platform => {
    const ordinary = startup(platform, {})
    expect(ordinary.captured.tagMaxBytes).toBe(tagMaxBytesFor(platform))
    expect(ordinary.logs).toEqual([])
    const enabled = startup(platform, { test_tag_max_bytes: TAG_MAX_BYTES_MACOS })
    expect(enabled.captured.tagMaxBytes).toBe(TAG_MAX_BYTES_MACOS)
    expect(enabled.logs).toHaveLength(1)
    enabled.replaceConfig({})
    ordinary.replaceConfig({ test_tag_max_bytes: TAG_MAX_BYTES_MACOS })
    expect(enabled.captured.tagMaxBytes).toBe(TAG_MAX_BYTES_MACOS)
    expect(ordinary.captured.tagMaxBytes).toBe(tagMaxBytesFor(platform))
    expect(startup(platform, {}).captured.tagMaxBytes).toBe(tagMaxBytesFor(platform))
    assertNoLeak({ ordinary: ordinary.logs, enabled: enabled.logs })
    // Property access keeps a missing export an assertion failure during the
    // tests-first repair, rather than preventing this module from loading.
    const warning: unknown = Reflect.get(configModule, 'TEST_TAG_MAX_BYTES_WARNING')
    expect<unknown[]>(enabled.logs).toEqual([warning])
    expect(typeof warning).toBe('string')
  })

  test('constructs once after startup configuration resolves and before queue replay or service admission', () => {
    const resolveStart = statements.find(n => ts.isVariableStatement(n) && n.declarationList.declarations.some(d => d.initializer?.getText(server) === 'reload.resolveStart()'))!
    const configured = statements.find(n => ts.isExpressionStatement(n) && n.expression.getText(server) === 'personaConfig = start.config')!
    const replay = statements.find(n => ts.isExpressionStatement(n) && n.expression.getText(server) === 'await deliveryQueue.start()')!
    expect(preparation).toBeDefined()
    expect(constructions).toHaveLength(1)
    expect(resolveStart.getStart(server)).toBeLessThan(configured.getStart(server))
    expect(configured.getStart(server)).toBeLessThan(preparation.getStart(server))
    expect(preparation.getStart(server)).toBeLessThan(replay.getStart(server))
    for (const n of statements.filter(n => ts.isExpressionStatement(n)
      && /deliveryPreparation\??\.recover\(|Bun\.serve\(/.test(n.getText(server)))) {
      expect(preparation.getStart(server)).toBeLessThan(n.getStart(server))
    }
  })

  test('one AC15 DM fixes three real parts; a new startup cap cannot repartition durable fixed work', async () => {
    const stateDir = join(root, 'state'), key = 'alpha'
    let queue = createDeliveryQueue({ stateDir })
    await queue.start()
    let prep = createDeliveryPreparation(startup('linux', { test_tag_max_bytes: TAG_MAX_BYTES_MACOS }, queue).captured)
    try {
      const message = codexAC15Message(), accepted = await queue.accept(key, { ...codexSlackInput(message), source: 'slack' })
      expect(accepted.status).not.toBe('failed')
      if (accepted.status === 'failed' || !accepted.item) throw new Error('missing accepted item')
      await prep.prepare(key, accepted.item)
      const parts = queue.item(key, accepted.item.accepted.seq)!.fixed!.parts
      const bodies = parts.map(part => tagReadback(part, 'AC15').body!)
      expect(Buffer.byteLength(message.text)).toBe(1900)
      expect(parts).toHaveLength(3)
      expect(bodies.map(body => Buffer.byteLength(body))).toEqual([680, 680, 540])
      expect(parts.every(part => Buffer.byteLength(part) <= TAG_MAX_BYTES_MACOS)).toBe(true)
      expect(parts.map(part => tagReadback(part, 'AC15').attributes.part)).toEqual(['1/3', '2/3', '3/3'])
      expect(bodies.join('')).toBe(message.text)
      expect(readQueue(stateDir).filter(r => r.kind === 'accepted')).toHaveLength(1)
      expect(readQueue(stateDir).filter(r => r.kind === 'fixed')).toHaveLength(1)
      await prep.stop(); await queue.stop()
      queue = createDeliveryQueue({ stateDir }); await queue.start()
      prep = createDeliveryPreparation(startup('linux', {}, queue).captured)
      await prep.recover([key])
      expect(queue.item(key, accepted.item.accepted.seq)!.fixed!.parts).toEqual(parts)
      expect(readQueue(stateDir).filter(r => r.kind === 'fixed')).toHaveLength(1)
      const second = { ...codexSlackInput({ ...message, ts: '1792000100.000101' }), source: 'slack' as const }
      const ordinary = await queue.accept(key, second)
      if (ordinary.status === 'failed' || !ordinary.item) throw new Error('missing ordinary item')
      await prep.prepare(key, ordinary.item)
      const normal = queue.item(key, ordinary.item.accepted.seq)!.fixed!.parts
      expect(normal).toHaveLength(2)
      expect(normal.map(part => tagReadback(part, 'AC15').body!).join('')).toBe(message.text)
    } finally { await prep.stop(); await queue.stop() }
  })
})

const codex = ts.createSourceFile('codex-delivery.ts', readFileSync(new URL('./real-agent/codex-delivery.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
const buildEngine = codex.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === 'buildEngine')!
const ai = codex.statements.find((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && n.name?.text === 'ai')!
const beginStatement = ai.body!.statements.find(n => ts.isVariableStatement(n) && n.declarationList.declarations.some(d => d.name.getText(codex) === 'begin'))!

describe('AC15 harness cap selection with inert boundaries', () => {
  test('standalone readback setup uses the shipped cap and real 680/680/540 split', async () => {
    const source = ts.createSourceFile('ai-readback-controls.ts',
      readFileSync(new URL('./real-agent/ai-readback-controls.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
    const blocks: ts.Block[] = []
    const visit = (node: ts.Node): void => {
      if (ts.isBlock(node) && node.statements.some(statement => ts.isVariableStatement(statement)
        && statement.declarationList.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === 'bodyStart'))) blocks.push(node)
      ts.forEachChild(node, visit)
    }
    visit(source)
    expect(blocks).toHaveLength(1)
    const siblings = blocks[0]!.statements
    const first = siblings.findIndex(statement => ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some(d => ts.isIdentifier(d.name) && d.name.text === 'bodyStart'))
    const last = siblings.findIndex(statement => ts.isExpressionStatement(statement)
      && ts.isCallExpression(statement.expression) && statement.expression.expression.getText(source) === 'same'
      && statement.expression.arguments[0]?.getText(source) === "bodies.join('')")
    expect(first).toBeGreaterThanOrEqual(0)
    expect(last).toBeGreaterThan(first)
    // Execute the contiguous actual setup, including its own split/reassembly
    // assertions and dynamic production import. The image guard, prior CLI
    // controls and subsequent native evidence construction are outside it.
    const setup = source.text.slice(siblings[first]!.getStart(source), siblings[last]!.end)
    const scenario = readFileSync(new URL('./real-agent/ai-scenario.sh', import.meta.url), 'utf8')
    let generatorRuns = 0
    const result = await evaluate<Promise<{ ac15: { body: string }; parts: string[]; bodies: string[]; selectedCap?: number }>>(`
      return (async () => {
        ${setup}
        return { ac15, parts, bodies, selectedCap: typeof TAG_MAX_BYTES_MACOS === 'undefined' ? undefined : TAG_MAX_BYTES_MACOS };
      })();
    `, {
      scenario, root, readFileSync, join, resolve,
      process: { env: { CSCB_PKG_DIR: fileURLToPath(new URL('../', import.meta.url)) } },
      check: (value: unknown, reason: string) => expect(Boolean(value), reason).toBe(true),
      same: (actual: unknown, expected: unknown, reason: string) => expect(actual, reason).toEqual(expected),
      run: (argv: string[], extra: Record<string, string>) => {
        expect(argv.slice(0, 3)).toEqual(['bash', '-eu', '-c'])
        expect(argv).toHaveLength(4)
        expect(argv[3]).toContain("<<'AC15_BODY'")
        expect(argv[3]).not.toContain('real_dm ')
        expect(extra).toEqual({ EXPECTED: root })
        generatorRuns++
        const child = spawnSync('bash', argv.slice(1), {
          env: hostSafeChildEnv(root, { tools: ['bash', 'python3'], extras: { EXPECTED: root } }),
          encoding: 'utf8', timeout: 5000,
        })
        assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
        expect(child.error).toBeUndefined(); expect(child.signal).toBeNull()
        expect(child.stderr).toBe('')
        return child
      },
      succeeded: (child: ReturnType<typeof spawnSync>, reason: string) => expect(child.status, reason).toBe(0),
    })
    expect(generatorRuns).toBe(1)
    expect(result.selectedCap).toBe(TAG_MAX_BYTES_MACOS)
    expect(Buffer.byteLength(result.ac15.body)).toBe(1900)
    expect(result.parts).toHaveLength(3)
    expect(result.bodies.map(body => Buffer.byteLength(body))).toEqual([680, 680, 540])
    expect(result.parts.every(part => Buffer.byteLength(part) <= TAG_MAX_BYTES_MACOS)).toBe(true)
    expect(result.bodies.join('')).toBe(result.ac15.body)
    expect(result.parts.map(part => tagReadback(part, 'AC15').attributes.part)).toEqual(['1/3', '2/3', '3/3'])
    assertNoLeak(result)
  })

  /** Actual begin and constructor bodies; no startup guards or native I/O run. */
  async function driver(ac?: number) {
    const captures: DeliveryPreparationDeps[] = []
    const run = evaluate<() => Promise<void>>(`
      let queue, lifecycle, preparation, engines;
      ${buildEngine.getText(codex)}
      return async () => {
        if (ac === undefined) { await buildEngine(); return; }
        const sessions = new Set();
        ${beginStatement.getText(codex)}
        await begin('synthetic', 'inert instructions');
      };
    `, {
      ac, TAG_MAX_BYTES_MACOS, stateDir: root, key: 'alpha', instance: 'inert', work: root,
      randomBytes: () => ({ toString: () => 'inert-start' }),
      queueModule: { createDeliveryQueue: () => ({ start: async () => {}, items: () => [] }) },
      engineModule: { createDeliveryLifecycle: () => ({}), createDeliveryEngines: () => ({ wake() {} }) },
      intakeModule: { createDeliveryPreparation: (deps: DeliveryPreparationDeps) => { captures.push(deps); return { recover: async () => {} } } },
      start: async () => ({ session_id: 'inert-session' }), stopEngine: async () => {},
      userNames: new Map(), channelNames: new Map(), receivedItem() {}, engineEvent() {}, crashCheckpoint() {},
    })
    await run()
    expect(captures).toHaveLength(1)
    return captures[0]!
  }

  test.each([15, 11, 12, 20, 106, undefined])('Codex criterion %p forwards only the AC15 override to real preparation', async ac => {
    const deps = await driver(ac)
    expect(deps.tagMaxBytes).toBe(ac === 15 ? TAG_MAX_BYTES_MACOS : undefined)
  })

  test('Codex loads the shipped cap through its guarded packed production boundary', () => {
    const imports: ts.CallExpression[] = []
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const path = n.arguments[0]
        if (path && ts.isCallExpression(path) && path.expression.getText(codex) === 'join'
          && path.arguments[0]?.getText(codex) === 'pkg' && path.arguments[1]
          && ts.isStringLiteral(path.arguments[1]) && path.arguments[1].text === 'src/tag-wrapper.ts') imports.push(n)
      }
      ts.forEachChild(n, visit)
    }
    visit(codex)
    expect(imports).toHaveLength(1)
    const prepare = codex.statements.find(n => n.getText(codex) === 'await prepare().catch(startupFailure)')!
    expect(imports[0]!.getStart(codex)).toBeGreaterThan(prepare.getStart(codex))
  })

  test('non-AI Codex call sites retain the constructor default', () => {
    const calls: ts.CallExpression[] = []
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && n.expression.getText(codex) === 'buildEngine'
        && !(n.pos >= beginStatement.pos && n.end <= beginStatement.end)) calls.push(n)
      ts.forEachChild(n, visit)
    }
    visit(codex)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.map(call => call.arguments.length)).toEqual(calls.map(() => 0))
  })

  test.each([15, 11, 12, 20, 23, 91, 106])('Claude criterion %p enables the private cap only for AC15', ac => {
    const source = readFileSync(new URL('./real-agent/ai-scenario.sh', import.meta.url), 'utf8')
    // Execute the actual complete sibling setup branches, stopping before the
    // shared start_server. real_write_config only records its JSON argument.
    const start = source.indexOf('    if [[ "${AI_CRITERION}" == 15 ]]; then')
    const setup = source.slice(start, source.indexOf('    start_server --live', start))
    expect(start).toBeGreaterThan(0)
    expect(setup).toContain('real_write_config')
    const child = spawnSync('bash', ['-eu', '-c',
      'real_write_config() { printf "%s\\n" "$1"; }\nprintf seed > "$REAL_WORK/CLAUDE.md"\n' + setup], {
      env: hostSafeChildEnv(root, { tools: ['bash', 'rm'], extras: { REAL_WORK: root, AI_CRITERION: String(ac) } }),
      encoding: 'utf8', timeout: 5000,
    })
    expect(child.error).toBeUndefined(); expect(child.signal).toBeNull(); expect(child.status).toBe(0)
    expect(child.stderr).toBe('')
    const configs = child.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    expect(configs).toEqual(ac === 15 ? [{ resume_enabled: false, test_tag_max_bytes: TAG_MAX_BYTES_MACOS }]
      : ac === 91 ? [{ resume_enabled: false }] : [])
    assertNoLeak([child.stdout, child.stderr])
  })
})
