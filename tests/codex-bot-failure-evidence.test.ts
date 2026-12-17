/** Synthetic failure diagnostics/transport only; no Docker, AD or native agent. */
import { afterEach, describe, expect, test } from 'bun:test'
import { cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { BOT_EVIDENCE_FAILURE_REASONS, BOT_LEGS, botEvidenceFailureReason } from './integration/fixtures/codex-bot-records.ts'
import { BOT_FAILURE_DIRECTORY, BOT_FAILURE_FILE_BYTES, BOT_FAILURE_TOTAL_BYTES, BOT_FAILURE_MAX_FILES, captureBotFailureEvidence } from './real-agent/bot-failure-evidence.ts'
import { redactSlackLogText } from '../src/slack-log-redaction.ts'
import { collectCollab, remoteDirectory } from '../scripts/sched-lanes/collab1.ts'
import { assertExportableEvidence } from '../scripts/sched-lanes/collab1-remote.ts'
import { treeDigest } from '../scripts/sched-lanes/context.ts'
import { checkResultsOwnership, readIntegrityEvidence, type IntegrityInputs } from '../scripts/ci-run.ts'
import { CODEX_HOST, CODEX_MODEL } from '../scripts/sched-lanes/settings.ts'
import { assertNoLeak, fakeToken, BOT_TOKEN_PREFIX, LEAK_SENTINEL } from './test-helpers/credentials.ts'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import { runInFakeHome } from './test-helpers/fake-home-subprocess.ts'

const roots: string[] = []
const scratch = () => { const path = mkdtempSync(join(tmpdir(), 'cscb-bot-failure-')); roots.push(path); return path }
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const fixtures = join(import.meta.dir, 'integration/fixtures')
const shell = readFileSync(join(import.meta.dir, 'integration/lib/codex-bot-scenario.sh'), 'utf8')
const declaration = (name: string) => shell.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))![0]

describe('closed Test 78 assertion reasons', () => {
  test.each([...BOT_EVIDENCE_FAILURE_REASONS])('%s is emitted as a fixed literal', reason => {
    const error = new Error(reason, { cause: { text: LEAK_SENTINEL } })
    error.stack = `/private/${LEAK_SENTINEL}/transcript`
    const line = `FAIL: codex-bot ${botEvidenceFailureReason(error)}`
    expect(line).toBe(`FAIL: codex-bot ${reason}`)
    assertNoLeak(line)
  })
  test('the reviewed list exactly covers assertion/helper literals', () => {
    const reasons = new Set<string>()
    for (const name of ['codex-bot-records.ts', 'codex-bot-assertions.ts']) {
      const source = ts.createSourceFile(name, readFileSync(join(fixtures, name), 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && /(?:^|\.)requireEvidence$/.test(node.expression.getText(source))) {
          const reason = node.arguments[1]
          expect(reason && ts.isStringLiteral(reason)).toBe(true)
          if (reason && ts.isStringLiteral(reason)) reasons.add(reason.text)
        }
        if (ts.isNewExpression(node) && node.expression.getText(source) === 'Error') {
          const reason = node.arguments?.[0]
          if (reason && ts.isStringLiteral(reason)) reasons.add(reason.text)
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    // These two import-safe file proofs are called by the observer; the file
    // host CLI's setup failures have their own closed transport diagnostic.
    reasons.add('file-transfer-evidence-invalid'); reasons.add('upload-evidence-invalid')
    expect<string[]>([...BOT_EVIDENCE_FAILURE_REASONS]).toEqual([...reasons].sort())
    expect(new Set(BOT_EVIDENCE_FAILURE_REASONS).size).toBe(BOT_EVIDENCE_FAILURE_REASONS.length)
  })
  test('unknown, decorated and hostile errors expose no path, body, token or property', () => {
    const text = `PRIVATE-SLACK-${LEAK_SENTINEL}`, path = `/private/${LEAK_SENTINEL}/native.jsonl`, token = fakeToken(BOT_TOKEN_PREFIX)
    const hostile = new Error()
    Object.defineProperty(hostile, 'message', { get() { throw new Error(text) } })
    const inputs = [new Error(text), new Error(path), new Error(token), new Error('unreviewed-fixed-reason'),
      ...['native-not-idle', 'mcp-recovery-log-invalid'].flatMap(reason => [new Error(reason + '\n' + text), new Error(path + reason), new Error(reason + '-suffix')]),
      { message: 'native-not-idle', text }, 'native-not-idle', null, hostile]
    const output = inputs.map(botEvidenceFailureReason)
    expect(output.every(value => value === 'evidence-unavailable-or-rejected')).toBe(true)
    assertNoLeak(output)
  })
  test('the actual inner and outer CLI failure sinks use only the closed mapper', () => {
    const source = readFileSync(join(fixtures, 'codex-bot-assertions.ts'), 'utf8')
    expect(source).toContain('FAIL: codex-bot ${proof.botEvidenceFailureReason(error)}')
    expect(source).toContain('FAIL: codex-bot ${botEvidenceFailureReason(error)}')
    expect(source).not.toContain('${error.message}')
  })
})

function setup() {
  const root = scratch(), stateDir = join(root, 'state-main'), bot = join(root, 'codex-bot')
  const runDir = join(root, 'lane'), shard = join(runDir, 'shard-1'), output = join(shard, BOT_FAILURE_DIRECTORY)
  for (const dir of [stateDir, bot, output]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const shimLog = join(root, 'agent-director-shim.log')
  writeFileSync(join(stateDir, 'server.log'), 'server waiting\n')
  writeFileSync(shimLog, 'get cscb_codex78\n')
  writeFileSync(join(bot, 'bindings.json'), JSON.stringify([{ instance: 'cscb_codex78', session: 'old', path: '/private/sessions/old.jsonl' }]))
  const calls: string[] = []
  return { root, stateDir, bot, runDir, shard, output, shimLog, calls,
    options: { root, directory: join(output, 'switch-codex'), stateDir, shimLog, redact: redactSlackLogText,
      row: async (id: string) => { calls.push(id); return JSON.stringify({ instance_id: id, state: 'waiting', session_id: 'new', jsonl_path: '/private/sessions/new.jsonl' }) } } }
}
function tree(root: string): Record<string, string> {
  const output: Record<string, string> = {}
  const walk = (dir: string) => {
    expect(lstatSync(dir).mode & 0o777).toBe(0o700)
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), stat = lstatSync(path)
      expect(stat.isSymbolicLink()).toBe(false)
      if (stat.isDirectory()) walk(path)
      else { expect(stat.mode & 0o777).toBe(0o600); output[relative(root, path)] = readFileSync(path, 'utf8') }
    }
  }
  walk(root); return output
}
const ownership = (f: ReturnType<typeof setup>, script = 'test-78-fmk-real-codex-bot.sh') => {
  const input: IntegrityInputs = { runDir: f.runDir, expectedScripts: [script], assignment: [{ shard: 1, assigned: [script], expectedSeconds: 1, limitMinutes: 1 }],
    shards: [], pinnedImageId: null, packageSha256: null, tarballPath: null, faults: [], firingRecords: [],
    runState: { shardsScheduled: true, imageBuildFailed: false, stopTime: null } }
  return checkResultsOwnership(input, readIntegrityEvidence(f.runDir, [1]))
}

describe('private bounded failure snapshots', () => {
  test('retention CLI refuses the host before output, AD or source access', () => {
    const root = scratch(), output = join(root, 'must-not-exist')
    const child = runInFakeHome({ home: root, scriptPath: join(import.meta.dir, 'real-agent/bot-failure-evidence.ts'),
      args: [output, join(root, 'state'), join(root, 'shim')], tools: [], timeoutMs: 5000 })
    expect(child.status).toBe(1)
    expect(child.payloadStdout).toBe('')
    expect(child.stderr).toBe('recorded: codex-bot failure evidence unavailable\n')
    expect(existsSync(output)).toBe(false)
    assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
  })
  test('both AD rows, Bot bindings, logs and credential-masked copies survive', async () => {
    const f = setup(), token = fakeToken(BOT_TOKEN_PREFIX), opaque = fakeToken(''), key = 'PRIVATE-KEY-BYTES'
    writeFileSync(join(f.stateDir, 'server.log'), `before\n${token}\nafter\n`)
    writeFileSync(f.shimLog, `call ${opaque}\nAuthorization: Bearer ${opaque}\n`)
    writeFileSync(join(f.bot, 'codex78.credentials.json'), JSON.stringify({ bot_token: opaque }))
    mkdirSync(join(f.bot, 'files'))
    writeFileSync(join(f.bot, 'files/ca.key'), key)
    writeFileSync(join(f.bot, 'files/server.pem'), key)
    writeFileSync(join(f.bot, 'auth.json'), key)
    const result = await captureBotFailureEvidence({ ...f.options, row: async id => JSON.stringify({
      instance_id: id, state: 'working', session_id: 'own-session', request_token: opaque, text: token,
    }) }, { PRIVATE_SECRET: opaque })
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(false)
    expect(kept['codex-bot/auth.json']).toBeUndefined()
    expect(kept['codex-bot/bindings.json']).toBe(readFileSync(join(f.bot, 'bindings.json'), 'utf8'))
    expect(kept['server.log']).toContain('before\n'); expect(kept['server.log']).toContain('after\n')
    expect(kept['agent-director-shim.log']).toContain('call ')
    for (const id of ['cscb_codex78', 'cscb_peer78']) expect(JSON.parse(kept[`ad-${id}.json`])).toMatchObject({ instance_id: id, state: 'working', session_id: 'own-session' })
    expect(JSON.stringify(kept)).not.toContain(key)
    expect(ownership(f)).toEqual([])
    assertNoLeak({ result, kept })
  })
  test('file and snapshot bounds preserve row/log priority and withhold oversized records', async () => {
    const f = setup()
    for (let n = 0; n < 12; n++) writeFileSync(join(f.bot, `bulk-${n}.txt`), 'x'.repeat(BOT_FAILURE_FILE_BYTES - 16))
    writeFileSync(join(f.bot, 'a-oversize.json'), 'x'.repeat(BOT_FAILURE_FILE_BYTES + 1))
    const result = await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(true)
    expect(Object.values(kept).every(text => Buffer.byteLength(text) <= BOT_FAILURE_FILE_BYTES)).toBe(true)
    expect(Object.values(kept).reduce((n, text) => n + Buffer.byteLength(text), 0)).toBeLessThanOrEqual(BOT_FAILURE_TOTAL_BYTES)
    expect(Object.keys(kept).length).toBeLessThanOrEqual(BOT_FAILURE_MAX_FILES)
    expect(kept['codex-bot/a-oversize.json']).toBe('[evidence unavailable or over limit]\n')
    expect(kept['server.log']).toBe('server waiting\n'); expect(kept['agent-director-shim.log']).toBe('get cscb_codex78\n')
    expect(f.calls).toEqual(['cscb_codex78', 'cscb_peer78'])
    assertNoLeak({ result, kept })
  })
  test('many small entries cannot evade the snapshot file count', async () => {
    const f = setup()
    for (let n = 0; n < BOT_FAILURE_MAX_FILES + 20; n++) writeFileSync(join(f.bot, `small-${n}.txt`), 'small')
    const result = await captureBotFailureEvidence(f.options, {})
    expect(result.incomplete).toBe(true)
    expect(Object.keys(tree(f.options.directory)).length).toBeLessThanOrEqual(BOT_FAILURE_MAX_FILES)
    assertNoLeak(result)
  })
  test('truncated log boundaries never retain a credential fragment or incomplete append', async () => {
    const f = setup(), token = fakeToken(BOT_TOKEN_PREFIX)
    writeFileSync(join(f.stateDir, 'server.log'), token + 'z'.repeat(BOT_FAILURE_FILE_BYTES - 16) + '\nvalid-tail\npartial-secret')
    await captureBotFailureEvidence(f.options, {})
    const kept = tree(f.options.directory)
    expect(kept['server.log']).toBe('valid-tail\n')
    assertNoLeak(kept)
  })
  test('links, hardlinks, credential-shaped names and missing/foreign rows fail closed', async () => {
    const f = setup(), foreign = join(f.root, 'foreign'), token = fakeToken(BOT_TOKEN_PREFIX)
    writeFileSync(foreign, token)
    symlinkSync(foreign, join(f.bot, 'link.json')); linkSync(foreign, join(f.bot, 'hardlink.json'))
    writeFileSync(join(f.bot, token), token)
    const result = await captureBotFailureEvidence({ ...f.options, shimLog: join(f.root, 'missing'), row: async id => {
      if (id === 'cscb_codex78') throw new Error(token)
      return JSON.stringify({ instance_id: 'foreign', text: token })
    } }, {})
    const kept = tree(f.options.directory)
    expect(result.incomplete).toBe(true)
    expect(kept['codex-bot/link.json']).toBeUndefined()
    expect(kept['codex-bot/hardlink.json']).toBe('[evidence unavailable or over limit]\n')
    for (const id of ['cscb_codex78', 'cscb_peer78']) expect(JSON.parse(kept[`ad-${id}.json`])).toEqual({ unavailable: true })
    assertNoLeak({ result, kept })
  })
  test('previous evidence and aliased output parents cannot be overwritten', async () => {
    const f = setup()
    await captureBotFailureEvidence(f.options, {})
    const digest = treeDigest(f.output)
    await expect(captureBotFailureEvidence(f.options, {})).rejects.toThrow()
    expect(treeDigest(f.output)).toBe(digest)
    symlinkSync(f.output, join(f.root, 'alias'))
    await expect(captureBotFailureEvidence({ ...f.options, directory: join(f.root, 'alias/next') }, {})).rejects.toThrow()
    expect(existsSync(join(f.output, 'next'))).toBe(false)
    assertNoLeak(tree(f.options.directory))
  })
  test('runner admits this directory only for Test 78 and rejects nested links', async () => {
    const f = setup()
    await captureBotFailureEvidence(f.options, {})
    expect(ownership(f)).toEqual([])
    expect(ownership(f, 'test-41-fmk-real-codex.sh').length).toBeGreaterThan(0)
    symlinkSync(f.shimLog, join(f.options.directory, 'unsafe'))
    expect(ownership(f).length).toBeGreaterThan(0)
  })
})

test('leg failures retain before recording the failed leg; retention failure cannot mask it', () => {
  const root = scratch()
  const child = spawnSync('bash', ['-c', `set -euo pipefail
${declaration('bot_leg')}
bot_retain_failure() { printf 'snapshot %s\\n' "$1"; return 1; }
bot_assert() { printf '%s %s\\n' "$2" "$3"; }
failed() { return 7; }
passed() { :; }
bot_leg switch-codex failed
bot_leg n3 passed
`], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  expect(child.stdout).toBe('snapshot switch-codex\nswitch-codex 7\nn3 0\n')
  expect(child.stderr).toBe('recorded: codex-bot failure evidence unavailable\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

test('all fixed legs and final failure use the lane mount with no success-exit snapshot', () => {
  const root = scratch(), retain = declaration('bot_retain_failure')
  expect(retain).toContain('output=/test-results/' + BOT_FAILURE_DIRECTORY)
  expect(retain).toContain('"${output}/${name}" "${SLACK_STATE_DIR}" "${SCENARIO_AD_SHIM_LOG}"')
  const pattern = retain.match(/case "\$\{name\}" in\n\s+([^\n]+)\) ;;/)![1].split('|')
  expect(pattern.sort()).toEqual([...BOT_LEGS, 'exit'].sort())
  expect(shell).toContain('on_failure bot_failure_exit')
  const scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const failureHooks = scenario.indexOf('for hook in ${_SCENARIO_FAILURE_HOOKS')
  expect(scenario.slice(failureHooks - 50, failureHooks)).toContain('if [[ "${rc}" -ne 0 ]]')
  expect(failureHooks).toBeLessThan(scenario.indexOf('rm -rf "${SCENARIO_ROOT}"'))
  const child = spawnSync('bash', ['-c', [shell.match(/^bot_failure_exit\(\) .*$/m)![0],
    'bot_retain_failure() { printf "%s\\n" "$1"; }', 'bot_failure_exit 1'].join('\n')], {
    env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000,
  })
  expect(child.status).toBe(0); expect(child.stdout).toBe('exit\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

test('the real retention shell forwards the fixed paths and keeps prior snapshots', () => {
  const root = scratch(), output = join(root, BOT_FAILURE_DIRECTORY)
  const retain = declaration('bot_retain_failure').replace('/test-results/' + BOT_FAILURE_DIRECTORY, output)
  const child = spawnSync('bash', ['-c', [
    'set -euo pipefail', retain,
    'SCENARIO_FIXTURES="$HOME/fixtures" SLACK_STATE_DIR="$HOME/state" SCENARIO_AD_SHIM_LOG="$HOME/shim"',
    'bun() { printf "%s\\n" "$@"; mkdir -m 700 "$2"; }',
    'bot_retain_failure switch-codex', 'bot_retain_failure switch-codex', 'bot_retain_failure exit',
    'if bot_retain_failure unknown; then exit 9; fi',
  ].join('\n')], { env: hostSafeChildEnv(root, { tools: ['bash', 'mkdir'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(0)
  const forwarded = child.stdout.trim().split('\n')
  expect(forwarded).toEqual(['switch-codex', 'exit'].flatMap(leg => [`${root}/fixtures/../../real-agent/bot-failure-evidence.ts`,
    join(output, leg), join(root, 'state'), join(root, 'shim')]))
  expect(lstatSync(output).mode & 0o777).toBe(0o700)
  for (const leg of ['switch-codex', 'exit']) expect(lstatSync(join(output, leg)).mode & 0o777).toBe(0o700)
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

test.each(['pass', 'script-failure', 'exit-hook-failure'])('actual scenario EXIT retains only failures before scratch deletion: %s', mode => {
  const root = scratch(), scenario = readFileSync(join(import.meta.dir, 'integration/lib/scenario.sh'), 'utf8')
  const cleanup = scenario.match(/^_scenario_cleanup\(\) \{[\s\S]*?^\}/m)![0]
  const child = spawnSync('bash', ['-c', [
    'set -euo pipefail', cleanup, shell.match(/^bot_failure_exit\(\) .*$/m)![0],
    'SCENARIO_FMK=0 SCENARIO_ROOT="" TEST_NAME=test-78-fmk-real-codex-bot',
    '_SCENARIO_BEFORE_CLEANUP_HOOKS=() _SCENARIO_STATE_DIRS=() _SCENARIO_SERVER_PIDS=() _SCENARIO_TRACKED_PIDS=()',
    '_SCENARIO_FAILURE_HOOKS=(bot_failure_exit)',
    mode === 'exit-hook-failure' ? '_SCENARIO_EXIT_HOOKS=(late_failure)' : '_SCENARIO_EXIT_HOOKS=()',
    'late_failure() { return 1; }', 'bot_retain_failure() { printf "retained %s\\n" "$1"; }',
    'trap _scenario_cleanup EXIT', mode === 'script-failure' ? 'exit 7' : 'exit 0',
  ].join('\n')], { env: hostSafeChildEnv(root, { tools: ['bash'] }), encoding: 'utf8', timeout: 3000 })
  expect(child.status).toBe(mode === 'pass' ? 0 : mode === 'script-failure' ? 7 : 1)
  expect(child.stdout).toBe(mode === 'pass' ? '' : 'retained exit\n')
  assertNoLeak({ stdout: child.stdout, stderr: child.stderr })
})

function requireExportValidationBeforeHash(text: string) {
  const source = ts.createSourceFile('collab1-remote.ts', text, ts.ScriptTarget.Latest, true)
  const main = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'remoteMain')
  const statements = main?.body?.statements.find(ts.isTryStatement)?.tryBlock.statements ?? []
  const call = (node: ts.Expression, name: string) => ts.isCallExpression(node)
    && ts.isIdentifier(node.expression) && node.expression.text === name
    && node.arguments.length === 1 && ts.isIdentifier(node.arguments[0]!) && node.arguments[0]!.text === 'evidence'
  const validation = statements.findIndex(node => ts.isExpressionStatement(node) && call(node.expression, 'assertExportableEvidence'))
  const hash = statements.findIndex(node => {
    if (!ts.isExpressionStatement(node) || !ts.isBinaryExpression(node.expression)) return false
    const { left, right, operatorToken } = node.expression
    return operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left)
      && ts.isIdentifier(left.expression) && left.expression.text === 'manifest' && left.name.text === 'exportHash'
      && call(right, 'treeDigest')
  })
  expect(validation).toBeGreaterThanOrEqual(0)
  expect(hash).toBeGreaterThanOrEqual(0)
  expect(validation).toBeLessThan(hash)
}

describe('remoteMain export validation wiring', () => {
  const source = readFileSync(join(import.meta.dir, '../scripts/sched-lanes/collab1-remote.ts'), 'utf8')
  const validation = '    assertExportableEvidence(evidence)', hash = '    manifest.exportHash = treeDigest(evidence)'
  test('the current executable validator call precedes the hash assignment', () => {
    requireExportValidationBeforeHash(source)
  })
  test.each([
    ['missing call', source.replace(validation, '')],
    ['comment-only call', source.replace(validation, '    // assertExportableEvidence(evidence)')],
    ['string-only call', source.replace(validation, '    "assertExportableEvidence(evidence)"')],
    ['call after hash', source.replace(validation, '').replace(hash, `${hash}\n${validation}`)],
    ['missing hash', source.replace(hash, '')],
  ])('rejects an in-memory source copy with %s', (_name, changed) => {
    expect(changed).not.toBe(source)
    expect(() => requireExportValidationBeforeHash(changed)).toThrow()
  })
})

test('collab1 failed-run manifest hashes and transfers all retained snapshot files', async () => {
  const f = setup()
  const token = fakeToken(BOT_TOKEN_PREFIX)
  // Exercise the actual remote export boundary on credential-bearing input,
  // including nested forbidden names, before granting any export hash.
  writeFileSync(join(f.bot, 'auth.json'), token)
  mkdirSync(join(f.bot, '.codex')); writeFileSync(join(f.bot, '.codex/auth.json'), token)
  mkdirSync(join(f.bot, 'nested'))
  writeFileSync(join(f.bot, 'nested/auth.json'), token)
  mkdirSync(join(f.bot, 'nested/.codex')); writeFileSync(join(f.bot, 'nested/.codex/auth.json'), token)
  mkdirSync(join(f.bot, 'nested/deeper'))
  mkdirSync(join(f.bot, 'nested/deeper/auth.json'))
  writeFileSync(join(f.bot, 'nested/deeper/auth.json/credential.txt'), token)
  expect(() => assertExportableEvidence(f.bot)).toThrow('credential path refused in evidence')
  await captureBotFailureEvidence(f.options, {})
  const remoteEvidence = join(f.root, 'remote-evidence'), output = join(f.root, 'collected')
  mkdirSync(remoteEvidence)
  cpSync(f.runDir, join(remoteEvidence, 'lane'), { recursive: true })
  assertExportableEvidence(remoteEvidence)
  const remote = remoteDirectory('a'.repeat(40), '1234567890abcdef')
  const manifest = { version: 1, commit: 'a'.repeat(40), hostname: CODEX_HOST, model: CODEX_MODEL,
    startedAt: '2026-12-16T00:00:00Z', endedAt: '2026-12-16T00:01:00Z', laneExit: 0, reportExit: 1,
    heavyExit: 0, outcome: 'FAIL', reason: 'Codex runner or report failed', exportHash: treeDigest(remoteEvidence) }
  const calls: string[][] = []
  const result = await collectCollab({ async call(argv) {
    calls.push(argv)
    if (argv[0] === 'scp') {
      expect(argv.slice(0, 3)).toEqual(['scp', '-r', `${CODEX_HOST}:${remote}/evidence`])
      cpSync(remoteEvidence, argv[3], { recursive: true })
      return { code: 0, text: '' }
    }
    return { code: 0, text: JSON.stringify(manifest) }
  } }, remote, output)
  expect(result.outcome).toBe('FAIL')
  expect(calls.filter(call => call[0] === 'scp')).toHaveLength(1)
  const destination = join(output, 'collab1/evidence')
  expect(treeDigest(destination)).toBe(manifest.exportHash)
  const kept = join(destination, 'lane/shard-1', BOT_FAILURE_DIRECTORY, 'switch-codex')
  const retained = tree(kept)
  expect(retained).toEqual(tree(f.options.directory))
  expect(retained['codex-bot/bindings.json']).toBeDefined()
  expect(retained['server.log']).toBe('server waiting\n')
  expect(retained['agent-director-shim.log']).toBe('get cscb_codex78\n')
  for (const id of ['cscb_codex78', 'cscb_peer78']) expect(JSON.parse(retained[`ad-${id}.json`]).instance_id).toBe(id)
  expect(Object.keys(retained).some(path => path.split('/').some(name => name === 'auth.json' || name === '.codex'))).toBe(false)
  const remoteSource = readFileSync(join(import.meta.dir, '../scripts/sched-lanes/collab1-remote.ts'), 'utf8')
  expect(remoteSource).toContain("cpSync(laneDir, join(evidence, 'lane'), { recursive: true })")
  requireExportValidationBeforeHash(remoteSource)
  assertNoLeak({ result, calls, files: retained })
})
