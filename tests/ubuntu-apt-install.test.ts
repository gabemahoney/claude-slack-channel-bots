import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'

const helper = resolve(import.meta.dir, '../docker/ubuntu-apt-install.sh')
const mirrors = ['http://first.invalid:8080/ubuntu', 'https://second.invalid/ubuntu', 'http://third.invalid/ubuntu']
const bounds = {
  CSCB_APT_UPDATE_SECONDS: '17', CSCB_APT_INSTALL_SECONDS: '29',
  CSCB_APT_SETUP_SECONDS: '37', CSCB_APT_HTTP_SECONDS: '7',
  CSCB_APT_STALL_SECONDS: '30', CSCB_APT_STALL_BYTES: '262144',
  CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240',
}
interface Activity {
  durationMs: number
  controlled?: boolean
  // Controlled steps only: keep the released command running until the
  // helper has sampled the spent plan once more (b.x2z regression).
  holdForPostReleaseSample?: boolean
  bytes?: number
  burst?: number
  stopWritingMs?: number
  archive?: boolean
  stubbornGrandchild?: boolean
  clockSeconds?: number
  code?: number
}
type Step = number | Activity
interface Plan {
  update?: Step[]
  install?: Step[]
  local?: Step[]
  configure?: Step[]
  curl?: Step[]
  setupExit?: number[]
  interruptNodejs?: boolean
  saveArchives?: boolean
}
interface Call {
  kind: 'timeout' | 'apt-get' | 'curl' | 'dpkg'
  phase: string
  argv: string[]
  sources: Record<string, string>
  mirrorList: string
  config: Record<string, string>
  lists: Record<string, string>
  archives: Record<string, string>
  interrupted: boolean
  at: number
  pid: number
  pgid: number
  livePids: number[]
  stallOverrides: { seconds: string | null; bytes: string | null }
}
interface OwnedProcess { pid: number; hostPid: number; pgid: number; groupHostPid: number; start: string; groupStart?: string }

// Host cost: retry-0 measured p50 0.46 s plain, 2.2–2.5 s under 2-CPU
// load, and 4.1 s max passing instrumented; the old 4 s default TERMed it.
// Backstops allow the effective product total plus its 5 s TERM grace and
// 5 s exit verification, then 2 s more for case output/assertions/teardown.
const TIMED_TOTAL_SECONDS = 20
const TIMED_TERM_GRACE_MS = 5_000
const TIMED_EXIT_VERIFICATION_MS = 5_000
const TIMED_CHILD_BACKSTOP_MS = 30_000
const TIMED_CASE_BACKSTOP_MS = TIMED_CHILD_BACKSTOP_MS + 2_000

// Controlled-clock samples still run real GNU timeout: their 100 s and
// production 540 s totals need the same margins despite subsecond host runs.
const TIMED_WINDOW_CHILD_BACKSTOP_MS = 110_000
const TIMED_WINDOW_CASE_BACKSTOP_MS = TIMED_WINDOW_CHILD_BACKSTOP_MS + 2_000
const TIMED_PRODUCTION_CHILD_BACKSTOP_MS = 550_000
const TIMED_PRODUCTION_CASE_BACKSTOP_MS = TIMED_PRODUCTION_CHILD_BACKSTOP_MS + 2_000

// Escalation cases measured 5.2–7.1 s here, but configure totals up to 60 s
// (withheld-KILL case). Keep the backstop above that total plus both margins.
const GROUP_CHILD_BACKSTOP_MS = 70_000
const GROUP_CASE_BACKSTOP_MS = GROUP_CHILD_BACKSTOP_MS + 2_000

// The reserve case measured 5.65 s; its 8 s product total still needs the
// full 5 s TERM grace plus 5 s exit verification before the child backstop.
const RESERVE_CHILD_BACKSTOP_MS = 18_000
const RESERVE_CASE_BACKSTOP_MS = RESERVE_CHILD_BACKSTOP_MS + 2_000

// Ordinary run() cases measured up to 0.83 s unloaded. Their production
// 540 s total still needs TERM grace and exit verification, then 2 s for
// output/assertions/teardown. Invalid totals retain this production floor.
const CLOCK_CHILD_BACKSTOP_MS = Number(bounds.CSCB_APT_TOTAL_SECONDS) * 1_000 + TIMED_TERM_GRACE_MS + TIMED_EXIT_VERIFICATION_MS
const CLOCK_CASE_BACKSTOP_MS = CLOCK_CHILD_BACKSTOP_MS + 2_000
const CLOCK_TWO_RUN_CASE_BACKSTOP_MS = CLOCK_CHILD_BACKSTOP_MS * 2 + 2_000

function childBackstopMs(total: string | number, floorMs: number, explicitMs?: number) {
  const valid = /^[1-9]\d*$/.test(String(total)) && Number(total) <= 2147483647
  const totalSeconds = valid ? Number(total) : Number(bounds.CSCB_APT_TOTAL_SECONDS)
  const minimumMs = totalSeconds * 1_000 + TIMED_TERM_GRACE_MS + TIMED_EXIT_VERIFICATION_MS
  const backstopMs = explicitMs ?? Math.max(floorMs, minimumMs)
  if (!Number.isFinite(backstopMs) || backstopMs < minimumMs) {
    throw new Error(`backstop must allow the effective ${totalSeconds} s total plus TERM grace and exit verification`)
  }
  return backstopMs
}

test.each([
  ['540', CLOCK_CHILD_BACKSTOP_MS, 550_000],
  ['1', CLOCK_CHILD_BACKSTOP_MS, 550_000],
  ['600', CLOCK_CHILD_BACKSTOP_MS, 610_000],
  ['20', TIMED_CHILD_BACKSTOP_MS, 30_000],
  ['', CLOCK_CHILD_BACKSTOP_MS, 550_000],
  ['nope', CLOCK_CHILD_BACKSTOP_MS, 550_000],
  ['2147483648', CLOCK_CHILD_BACKSTOP_MS, 550_000],
] as const)('child backstop for total %j retains the floor %i', (total, floor, expected) => {
  expect(childBackstopMs(total, floor)).toBe(expected)
  expect(childBackstopMs(total, floor, expected)).toBe(expected)
})

test.each(['540', '', 'nope', '0', '01', '2147483648'])('child backstop rejects an explicit limit below the minimum for %j', total => {
  expect(() => childBackstopMs(total, CLOCK_CHILD_BACKSTOP_MS, 549_999)).toThrow('effective 540 s total')
  expect(childBackstopMs(total, CLOCK_CHILD_BACKSTOP_MS, 550_000)).toBe(550_000)
})

test('child backstop guard follows an overridden effective total', () => {
  expect(() => childBackstopMs('600', CLOCK_CHILD_BACKSTOP_MS, 609_999)).toThrow('effective 600 s total')
  expect(() => childBackstopMs('20', TIMED_CHILD_BACKSTOP_MS, 29_999)).toThrow('effective 20 s total')
  expect(() => childBackstopMs('20', TIMED_CHILD_BACKSTOP_MS, NaN)).toThrow('effective 20 s total')
})

function mirrorEnv(value: string) { return { CSCB_APT_MIRRORS: value } }
function bashEnv(value: string) { return { BASH_ENV: value } }
function stopEnv(reason: string): Record<string, string> {
  if (reason === 'budget') return { CSCB_APT_TOTAL_SECONDS: '1', CSCB_APT_STALL_SECONDS: '10' }
  if (reason === 'cap') return { CSCB_APT_UPDATE_SECONDS: '1', CSCB_APT_STALL_SECONDS: '10' }
  return {}
}
function stallBoundEnv(name: string, value: string): Record<string, string> {
  return name === 'CSCB_APT_STALL_SECONDS' ? { CSCB_APT_STALL_SECONDS: value } : { CSCB_APT_STALL_BYTES: value }
}

function auditCaseTimeouts(text: string) {
  const source = ts.createSourceFile('ubuntu-apt-install.test.ts', text, ts.ScriptTarget.Latest, true)
  const constants = new Map<string, ts.Expression>()
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) constants.set(declaration.name.text, declaration.initializer)
    }
  }
  function number(node: ts.Node | undefined, resolving = new Set<string>()): number {
    if (!node) throw new Error('missing explicit case timeout or budget')
    let value: number
    if (ts.isNumericLiteral(node) || ts.isStringLiteral(node)) value = Number(node.text)
    else if (ts.isIdentifier(node) && !resolving.has(node.text)) {
      value = number(constants.get(node.text), new Set([...resolving, node.text]))
    } else if (ts.isCallExpression(node) && node.expression.getText(source) === 'Number'
      && node.arguments[0]?.getText(source) === 'bounds.CSCB_APT_TOTAL_SECONDS') value = Number(bounds.CSCB_APT_TOTAL_SECONDS)
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) value = number(node.left, resolving) + number(node.right, resolving)
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) value = number(node.left, resolving) * number(node.right, resolving)
    else throw new Error(`unresolved audit number: ${node.getText(source)}`)
    if (!Number.isFinite(value) || value <= 0) throw new Error(`non-finite or non-positive audit budget: ${node.getText(source)}`)
    return value
  }
  function registration(expression: ts.Expression): boolean {
    if (ts.isIdentifier(expression)) return expression.text === 'test'
    return ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
      && ts.isIdentifier(expression.expression.expression) && expression.expression.expression.text === 'test'
      && ['each', 'skipIf'].includes(expression.expression.name.text)
  }
  function propertyKey(name: ts.PropertyName) {
    if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text
    if (ts.isComputedPropertyName(name) && ts.isStringLiteral(name.expression)) return name.expression.text
    return undefined
  }
  const fixtures = new Map<string, ts.FunctionDeclaration>()
  function findFixtures(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name && ['controlledWindow', 'controlledPhases', 'failClockRead', 'mirrorEnv', 'bashEnv', 'stopEnv', 'stallBoundEnv'].includes(node.name.text)) {
      if (fixtures.has(node.name.text)) throw new Error('duplicate env fixture')
      fixtures.set(node.name.text, node)
    }
    ts.forEachChild(node, findFixtures)
  }
  findFixtures(source)
  function literalValues(node: ts.Expression): string[] {
    if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return [node.text]
    if (ts.isConditionalExpression(node)) return [...literalValues(node.whenTrue), ...literalValues(node.whenFalse)]
    throw new Error(`unsupported env value: ${node.getText(source)}`)
  }
  function environment(node: ts.Expression, fixtureReturn = false, capped = false): (string | undefined)[] {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && !fixtureReturn) {
      const fn = fixtures.get(node.expression.text)
      if (!fn?.body) throw new Error('unsupported env factory')
      const returns: ts.Expression[] = []
      function returned(child: ts.Node) {
        if (ts.isFunctionLike(child)) return
        if (ts.isReturnStatement(child) && child.expression) returns.push(child.expression)
        ts.forEachChild(child, returned)
      }
      returned(fn.body)
      if (returns.length) return returns.flatMap(value => environment(value, true))
    }
    if (fixtureReturn && ts.isConditionalExpression(node)) return [...environment(node.whenTrue, true), ...environment(node.whenFalse, true)]
    if (!ts.isObjectLiteralExpression(node)) throw new Error(`unsupported env shape: ${node.getText(source)}`)
    let result: (string | undefined)[] = [undefined]
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property) && !fixtureReturn && ts.isCallExpression(property.expression)) {
        const spread = environment(property.expression)
        result = result.flatMap(previous => spread.map(value => value ?? previous))
        continue
      }
      if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name) || !propertyKey(property.name)) {
        if (!fixtureReturn && ts.isPropertyAssignment(property) && ts.isComputedPropertyName(property.name)) {
          // Unknown keys require the production floor. For unknown values,
          // require an explicit child cap: run() either uses it or throws
          // before spawning, so no binding/generator interpretation is needed.
          if (capped) result.push('540')
          else result.push('540', ...literalValues(property.initializer))
          continue
        }
        throw new Error(`unsupported env property: ${property.getText(source)}`)
      }
      const key = propertyKey(property.name)
      if (key === 'CSCB_APT_TOTAL_SECONDS') result = literalValues(property.initializer)
      else if (!fixtureReturn) literalValues(property.initializer)
    }
    return result
  }
  function childBudget(call: ts.CallExpression) {
    const kind = call.expression.getText(source)
    const floor = kind === 'run' ? CLOCK_CHILD_BACKSTOP_MS : TIMED_CHILD_BACKSTOP_MS
    const candidates: (string | number)[] = []
    const options = call.arguments[1]
    if (options && !ts.isObjectLiteralExpression(options)) throw new Error(`unresolved options: ${options.getText(source)}`)
    let explicit: number | undefined
    if (options && ts.isObjectLiteralExpression(options)) {
      for (const property of options.properties) {
        if (ts.isShorthandPropertyAssignment(property) && ['args', 'defaults', 'stallDefaults', 'stdinMode'].includes(property.name.text)) continue
        if (!ts.isPropertyAssignment(property)) throw new Error(`unresolved option: ${property.getText(source)}`)
        if (!propertyKey(property.name)) throw new Error(`unresolved option key: ${property.getText(source)}`)
        if (propertyKey(property.name) === 'backstopMs') explicit = number(property.initializer)
        if (propertyKey(property.name) === 'env') candidates.push(...environment(property.initializer, false, explicit !== undefined).map(value =>
          value ?? (kind === 'run' ? bounds.CSCB_APT_TOTAL_SECONDS : TIMED_TOTAL_SECONDS)))
      }
    }
    // Use the runtime validation/fallback, including invalid TOTAL -> 540 s.
    // Default only after absence has been proved by env shape resolution.
    if (!candidates.length) candidates.push(kind === 'run' ? bounds.CSCB_APT_TOTAL_SECONDS : TIMED_TOTAL_SECONDS)
    const budgets = candidates.map(total => childBackstopMs(total, floor, explicit))
    const budget = Math.max(...budgets)
    if (!Number.isFinite(budget) || budget <= 0) throw new Error('unresolved child budget')
    return budget
  }
  function repetitions(call: ts.CallExpression, callback: ts.Node) {
    let count = 1
    for (let parent = call.parent; parent !== callback; parent = parent.parent) {
      if (ts.isForOfStatement(parent) || ts.isForInStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) throw new Error('unsupported audit loop')
      if (!ts.isForStatement(parent)) continue
      const init = parent.initializer
      if (!init || !ts.isVariableDeclarationList(init) || init.declarations[0]?.initializer?.getText(source) !== '0'
        || !parent.condition || !ts.isBinaryExpression(parent.condition) || parent.condition.operatorToken.kind !== ts.SyntaxKind.LessThanToken
        || !parent.incrementor || !ts.isPostfixUnaryExpression(parent.incrementor)
        || parent.incrementor.operator !== ts.SyntaxKind.PlusPlusToken) throw new Error('unsupported audit loop')
      const variable = init.declarations[0]!.name.getText(source)
      const limit = number(parent.condition.right)
      if (init.declarations.length !== 1 || parent.condition.left.getText(source) !== variable
        || parent.incrementor.operand.getText(source) !== variable || !Number.isInteger(limit)) throw new Error('unsupported audit loop counter')
      count *= limit
    }
    return count
  }
  // Inventory independently of registrations/callbacks: an unsupported owner
  // cannot disappear just because other cases were successfully audited.
  const calls: ts.CallExpression[] = []
  function inventory(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['run', 'timed'].includes(node.expression.text)) calls.push(node)
    ts.forEachChild(node, inventory)
  }
  inventory(source)
  const failures: string[] = []
  const cases = new Map<ts.CallExpression, ts.CallExpression[]>()
  for (const call of calls) {
    let callback: ts.Node | undefined = call.parent
    while (callback && !ts.isFunctionLike(callback)) callback = callback.parent
    const owner = callback?.parent
    if (!callback || !owner || !ts.isCallExpression(owner) || owner.arguments[1] !== callback
      || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || !registration(owner.expression)) {
      failures.push(`unrecognized case/callback for ${call.getText(source)}`)
      continue
    }
    const group = cases.get(owner) ?? []
    group.push(call)
    cases.set(owner, group)
  }
  const accounted = new Set<ts.CallExpression>()
  for (const [owner, ownedCalls] of cases) {
    try {
      const budget = ownedCalls.reduce((sum, call) => sum + childBudget(call) * repetitions(call, owner.arguments[1]!), 0)
      if (!Number.isFinite(budget) || budget <= 0) throw new Error('unresolved combined budget')
      if (!(number(owner.arguments[2]) > budget)) throw new Error(`case timeout must exceed ${budget} ms`)
      ownedCalls.forEach(call => accounted.add(call))
    } catch (error) { failures.push(`${owner.arguments[0]?.getText(source)}: ${(error as Error).message}`) }
  }
  for (const call of calls) {
    if (!accounted.has(call)) failures.push(`unaudited ${call.getText(source)} at line ${source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1}`)
  }
  if (!calls.length) failures.push('no direct run()/timed() calls found')
  return { failures, calls: calls.length, auditedCalls: accounted.size, cases: cases.size }
}

test('every run()/timed() case timeout exceeds its child backstops', () => {
  const result = auditCaseTimeouts(readFileSync(import.meta.path, 'utf8'))
  expect(result.failures).toEqual([])
  expect(result.auditedCalls).toBe(result.calls)
})

test.each(['missing timeout', 'function callback', 'test.skipIf', 'invalid TOTAL nope', 'conditional TOTAL',
  'unknown registration', 'unresolved TOTAL', 'unresolved backstop', 'non-finite timeout',
  'env identifier', 'env spread', 'computed env key', 'reassigned env binding', 'mutated env binding'])(
  'case-timeout audit rejects %s sensitivity control', mutation => {
    const original = readFileSync(import.meta.path, 'utf8')
    const source = ts.createSourceFile('control.ts', original, ts.ScriptTarget.Latest, true)
    let target: ts.CallExpression | undefined
    function find(node: ts.Node) {
      if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])
        && node.arguments[0].text === 'first mirror success stops immediately and leaves its sources/config in place') target = node
      ts.forEachChild(node, find)
    }
    find(source)
    if (!target) throw new Error('missing audit sensitivity target')
    let changed = target.getText(source)
    if (['missing timeout', 'function callback', 'test.skipIf', 'invalid TOTAL nope'].includes(mutation)) changed = changed.replace(', CLOCK_CASE_BACKSTOP_MS)', ')')
    if (mutation === 'function callback') changed = changed.replace('() => {', 'function () {')
    if (mutation === 'test.skipIf') changed = changed.replace('test(', 'test.skipIf(false)(')
    if (mutation === 'invalid TOTAL nope') changed = changed.replace('run()', "run({}, { env: { CSCB_APT_TOTAL_SECONDS: 'nope' } })")
    if (mutation === 'conditional TOTAL') changed = changed.replace('run()', "run({}, { env: { CSCB_APT_TOTAL_SECONDS: true ? '600' : '540' } })")
    if (mutation === 'unknown registration') changed = changed.replace('test(', 'unknownRegistration(')
    if (mutation === 'unresolved TOTAL') changed = changed.replace('run()', 'run({}, { env: { CSCB_APT_TOTAL_SECONDS: unknownTotal } })')
    if (mutation === 'unresolved backstop') changed = changed.replace('run()', 'run({}, { backstopMs: unknownBackstop })')
    if (mutation === 'non-finite timeout') changed = changed.replace('CLOCK_CASE_BACKSTOP_MS', "'Infinity'")
    if (mutation === 'env identifier' || mutation === 'env spread') changed = changed.replace('const result = run()',
      `const childEnv = { CSCB_APT_TOTAL_SECONDS: '600' }\n    const result = run({}, { env: ${mutation === 'env identifier' ? 'childEnv' : '{ ...childEnv }'} })`)
    if (mutation === 'computed env key') changed = changed.replace('run()', "run({}, { env: { ['CSCB_APT_' + 'TOTAL_SECONDS']: '600' } })")
    if (mutation === 'reassigned env binding') changed = changed.replace('const result = run()',
      "let childEnv = { CSCB_APT_TOTAL_SECONDS: '540' }; childEnv = { CSCB_APT_TOTAL_SECONDS: '600' }; const result = run({}, { env: childEnv })")
    if (mutation === 'mutated env binding') changed = changed.replace('const result = run()',
      "const childEnv = { CSCB_APT_TOTAL_SECONDS: '540' }; childEnv.CSCB_APT_TOTAL_SECONDS = '600'; const result = run({}, { env: childEnv })")
    expect(changed).not.toBe(target.getText(source))
    const result = auditCaseTimeouts(original.slice(0, target.getStart(source)) + changed + original.slice(target.end))
    expect(result.calls).toBe(56)
    expect(result.failures.length).toBeGreaterThan(0)
    expect(result.auditedCalls).toBeLessThan(result.calls)
    if (mutation !== 'unknown registration') expect(result.failures.join('\n')).toContain('first mirror success')
  },
)

// The pinned 1000 Hz rate deliberately differs from centiseconds. Field 2
// contains spaces and ')' so a clock parser must find the closing comm, rather
// than counting whitespace fields from the beginning of a stat record. Only
// forked clock readers are intercepted: the parent's own stat during a group
// liveness scan must retain its real process identity and state.
const controlledClockRead = String.raw`
read_controlled_clock() {
  local stamp=$1
  shift
  local whole fraction ticks
  IFS=. builtin read -r whole fraction <<< "$stamp"
  ticks=$(( (10#$whole * 100 + 10#$fraction) * 10 ))
  builtin read "$@" <<< "$BASHPID (clock ) fixture) S 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 $ticks 0"
}
`

// Only the command boundaries are fake. Bash executes the canonical helper's
// loop, filesystem operations and pipefail pipeline unchanged. No stub fetches
// anything or runs apt. Snapshots precede each command's simulated side effects.
const dispatcher = String.raw`
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostSafeChildEnv } from '${resolve(import.meta.dir, 'test-helpers/host-safe-env.ts')}'
const dir = process.env.APT_TEST_DIR
const root = process.env.CSCB_APT_ROOT
const [kind, ...argv] = process.argv.slice(2)
const rawStat = readFileSync('/proc/self/stat', 'utf8')
const stat = rawStat.split(') ').at(-1).split(' ')
// /proc can be mounted from an ancestor PID namespace. Read identities there,
// but use the innermost NSpgid (like process.pid) when signalling our children.
const status = readFileSync('/proc/self/status', 'utf8')
const localGroup = status.split('\n').find(line => line.startsWith('NSpgid:'))?.trim().split(/\s+/).at(-1)
const owned = { pid: process.pid, hostPid: Number(rawStat.split(' ')[0]),
  pgid: Number(localGroup ?? stat[2]), groupHostPid: Number(stat[2]), start: stat[19] }
try { owned.groupStart = readFileSync('/proc/' + owned.groupHostPid + '/stat', 'utf8').split(') ').at(-1).split(' ')[19] } catch {}
appendFileSync(join(dir, 'pids.jsonl'), JSON.stringify(owned) + '\n')
if (kind === 'heartbeat') {
  process.on('SIGTERM', () => {})
  writeFileSync(join(dir, 'grandchild-ready'), JSON.stringify(owned))
  setInterval(() => appendFileSync(join(dir, 'heartbeat'), Date.now() + '\n'), 50)
  await new Promise(() => {})
}
const plan = JSON.parse(readFileSync(join(dir, 'plan.json'), 'utf8'))
const log = join(dir, 'calls.jsonl')
const previous = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
function files(base, prefix = '') {
  if (!existsSync(base)) return {}
  return Object.fromEntries(readdirSync(base, { withFileTypes: true }).flatMap(entry => {
    const name = prefix + entry.name
    return entry.isDirectory() ? Object.entries(files(join(base, entry.name), name + '/'))
      : [[name, readFileSync(join(base, entry.name), 'utf8')]]
  }))
}
const phase = kind === 'apt-get' ? (argv.includes('setup-prerequisite') ? 'prerequisite' : argv.includes('update') ? 'update' : argv.includes('--no-download') ? 'local' : 'install')
  : kind === 'dpkg' ? 'configure' : kind === 'curl' || argv[3] === 'bash' ? 'setup' : 'timeout'
const sources = files(join(root, 'etc/apt/sources.list.d'))
if (existsSync(join(root, 'etc/apt/sources.list'))) sources['sources.list'] = readFileSync(join(root, 'etc/apt/sources.list'), 'utf8')
const mirrorPath = join(root, 'etc/apt/mirrors/ubuntu.list')
const mirrorList = existsSync(mirrorPath) ? readFileSync(mirrorPath, 'utf8') : ''
const interruptedPath = join(dir, 'dpkg-interrupted')
const interrupted = existsSync(interruptedPath)
const livePids = readFileSync(join(dir, 'pids.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter(entry => {
  try {
    const fields = readFileSync('/proc/' + entry.hostPid + '/stat', 'utf8').split(') ').at(-1).split(' ')
    return fields[19] === entry.start && fields[0] !== 'Z'
  } catch { return false }
}).map(entry => entry.pid)
appendFileSync(log, JSON.stringify({ kind, phase, argv, sources, mirrorList, at: Date.now(), ...owned,
  stallOverrides: { seconds: process.env.CSCB_APT_STALL_SECONDS ?? null, bytes: process.env.CSCB_APT_STALL_BYTES ?? null },
  interrupted, livePids, config: files(join(root, 'etc/apt/apt.conf.d')), lists: files(join(root, 'var/lib/apt/lists')),
  archives: files(join(root, 'var/cache/apt/archives')) }) + '\n')
const index = previous.filter(call => call.kind === kind && call.phase === phase).length
if (kind === 'timeout') process.exit(0)
const step = plan[kind === 'curl' ? 'curl' : phase]?.[index] ?? 0
let simulatedTimeout = false
if (typeof step === 'object') {
  if (step.controlled) {
    rmSync(join(dir, 'window-stopped'), { force: true })
    rmSync(join(dir, 'window-release'), { force: true })
    writeFileSync(join(dir, 'window-ready'), 'ready')
    while (!existsSync(join(dir, 'window-release'))) await Bun.sleep(1)
    if (step.holdForPostReleaseSample) {
      while (!existsSync(join(dir, 'window-post-release-sample'))) await Bun.sleep(1)
    }
  }
  if (step.stubbornGrandchild) {
    process.on('SIGTERM', () => {})
    Bun.spawn([process.execPath, join(dir, 'dispatch.mjs'), 'heartbeat'], {
      cwd: dir, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
      env: hostSafeChildEnv(join(dir, 'grandchild-home'), { tools: [], pathDirs: [join(dir, 'bin')], extras: {
        SLACK_STATE_DIR: join(dir, 'grandchild-home/state'), APT_TEST_DIR: dir, CSCB_APT_ROOT: root,
      } }),
    })
    while (!existsSync(join(dir, 'grandchild-ready'))) await Bun.sleep(10)
  }
  const base = join(root, step.archive ? 'var/cache/apt/archives/partial' : 'var/lib/apt/lists/partial')
  mkdirSync(base, { recursive: true })
  const target = join(base, 'progress-' + process.pid)
  if (step.burst) appendFileSync(target, Buffer.alloc(step.burst, 'b'))
  const start = performance.now()
  while (performance.now() - start < step.durationMs) {
    if (step.bytes && performance.now() - start < (step.stopWritingMs ?? Infinity)) appendFileSync(target, Buffer.alloc(step.bytes, 'x'))
    await Bun.sleep(Math.min(100, Math.max(1, step.durationMs - (performance.now() - start))))
  }
  appendFileSync(join(dir, 'completed-activities.jsonl'), JSON.stringify({ pid: process.pid, phase }) + '\n')
  if (step.clockSeconds !== undefined) {
    const clockPath = join(dir, 'phase-clock')
    const startTicks = Math.round(Number(readFileSync(clockPath, 'utf8')) * 100)
    const supervisor = previous.filter(call => call.kind === 'timeout').at(-1)
    const limitTicks = Math.round(Number(supervisor.argv[2].replace(/s$/, '')) * 100)
    const workTicks = Math.round(step.clockSeconds * 100)
    simulatedTimeout = workTicks > limitTicks
    writeFileSync(clockPath, ((startTicks + Math.min(workTicks, limitTicks)) / 100).toFixed(2) + '\n')
  }
}
const code = simulatedTimeout ? 124 : typeof step === 'number' ? step : step.code ?? 0
if (kind === 'dpkg') {
  if (code === 0) rmSync(interruptedPath, { force: true })
  process.exit(code)
}
if (phase === 'prerequisite') process.exit(interrupted ? 100 : 0)
if (kind === 'curl') {
  if (code) process.exit(code)
  // The inert downloaded script leaves a third-party repository, as NodeSource
  // does. It runs in the real receiving bash, inside the helper's timeout call.
  const prerequisite = plan.interruptNodejs ? 'apt-get install -y setup-prerequisite || exit $?\n' : ''
  process.stdout.write(prerequisite + 'printf "%s\\n" "deb https://deb.nodesource.com/node_20.x nodistro main" > "$CSCB_APT_ROOT/etc/apt/sources.list.d/nodesource.list"\nmkdir -p "$CSCB_APT_ROOT/var/lib/apt/lists/partial"\nprintf setup-index > "$CSCB_APT_ROOT/var/lib/apt/lists/partial/setup-stale"\nexit ' + (plan.setupExit?.[index] ?? 0) + '\n')
} else {
  mkdirSync(join(root, 'var/lib/apt/lists/partial'), { recursive: true })
  writeFileSync(join(root, 'var/lib/apt/lists/partial', 'stale-' + previous.length), 'from this apt attempt')
  if (plan.saveArchives && phase === 'install') {
    mkdirSync(join(root, 'var/cache/apt/archives/partial'), { recursive: true })
    writeFileSync(join(root, 'var/cache/apt/archives/saved.deb'), 'completed download')
    writeFileSync(join(root, 'var/cache/apt/archives/partial/saved.deb'), 'partial download')
  }
  if (plan.interruptNodejs && (phase === 'local' || (phase === 'install' && !argv.includes('--download-only'))) && argv.includes('nodejs') && !existsSync(join(dir, 'interrupted-once'))) {
    writeFileSync(interruptedPath, 'dpkg was interrupted by the first nodejs installation')
    writeFileSync(join(dir, 'interrupted-once'), 'first install returned 137')
    process.exit(137)
  }
  process.exit(code)
}
`

describe('bounded Ubuntu apt helper with inert command boundaries', () => {
  let scratch: string, root: string, bin: string

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), 'ubuntu-apt-test-'))
    root = join(scratch, 'root'); bin = join(scratch, 'bin')
    for (const path of ['etc/apt/sources.list.d', 'etc/apt/apt.conf.d', 'var/lib/apt/lists/partial']) {
      mkdirSync(join(root, path), { recursive: true })
    }
    mkdirSync(bin)
    mkdirSync(join(scratch, 'home'))
    mkdirSync(join(scratch, 'grandchild-home'))
    writeFileSync(join(root, 'etc/os-release'), 'ID=ubuntu\nVERSION_CODENAME=jammy\n')
    writeFileSync(join(root, 'etc/apt/sources.list'), 'deb http://stock.invalid/ubuntu jammy main\n')
    writeFileSync(join(root, 'var/lib/apt/lists/old-index'), 'old mirror metadata')
    writeFileSync(join(root, 'var/lib/apt/lists/partial/old-partial'), 'incomplete metadata')
    writeFileSync(join(scratch, 'dispatch.mjs'), dispatcher)
    // PATH has only these explicit file utilities and our inert network/apt/
    // dpkg commands. Process supervision, clocks and file utilities are real.
    // No real package manager, network or daemon tools are reachable.
    for (const tool of ['bash', 'sh', 'setsid', 'sleep', 'getconf', 'cat', 'mkdir', 'rm', 'find', 'sed', 'grep', 'date', 'awk', 'tr', 'head', 'cut', 'mv', 'cp', 'touch', 'basename', 'dirname']) {
      const executable = Bun.which(tool)
      if (!executable) throw new Error(`missing fixture file utility: ${tool}`)
      symlinkSync(executable, join(bin, tool))
    }
    for (const kind of ['apt-get', 'curl', 'timeout', 'dpkg']) {
      const invoke = `"${process.execPath}" "$APT_TEST_DIR/dispatch.mjs" ${kind} "$@"`
      writeFileSync(join(bin, kind), `#!${join(bin, 'bash')}\n${kind === 'timeout'
        ? `${invoke}\nexec "${Bun.which('timeout')!}" "$@"`
        : `exec ${invoke}`}\n`, { mode: 0o700 })
    }
  })

  afterEach(() => {
    cleanup()
    rmSync(scratch, { recursive: true, force: true })
  })

  function calls(): Call[] {
    const log = join(scratch, 'calls.jsonl')
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  }

  function processState(pid: number) {
    try {
      const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')
      return { state: fields[0], pgid: Number(fields[2]), start: fields[19] }
    } catch { return undefined }
  }

  function ownedProcesses(): OwnedProcess[] {
    const path = join(scratch, 'pids.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  }

  function cleanup() {
    // Guard every signal by the recorded start identity. All groups here were
    // created beneath our outer setsid; never signal the test runner's group.
    for (const entry of ownedProcesses().reverse()) {
      if (entry.groupStart && processState(entry.groupHostPid)?.start === entry.groupStart) {
        try { process.kill(-entry.pgid, 'SIGKILL') } catch {}
      }
      const current = processState(entry.hostPid)
      if (current?.start === entry.start) {
        if (current.pgid === entry.groupHostPid) {
          try { process.kill(-entry.pgid, 'SIGKILL') } catch {}
        }
        try { process.kill(entry.pid, 'SIGKILL') } catch {}
      }
    }
  }

  interface RunOptions { args?: string[]; env?: Record<string, string>; defaults?: boolean; stallDefaults?: boolean; backstopMs?: number; stdinMode?: 'closed' | 'unreadable' | 'null' }

  function run(plan: Plan = {}, options: RunOptions = {}) {
    const backstopMs = childBackstopMs(options.env?.CSCB_APT_TOTAL_SECONDS ?? bounds.CSCB_APT_TOTAL_SECONDS, CLOCK_CHILD_BACKSTOP_MS, options.backstopMs)
    expect(existsSync(helper), `missing bounded apt helper: ${helper}`).toBe(true)
    writeFileSync(join(scratch, 'plan.json'), JSON.stringify(plan))
    // Instant fixtures have no descendants that outlive their command.
    const command = [join(bin, 'bash'), helper, ...(options.args ?? ['install', 'python3'])]
    // Set the actual inherited descriptor, rather than assuming Bun's ignore
    // option closes it (it normally supplies /dev/null). Probe the descriptor
    // in a subshell so even the probe cannot alter the helper's input state.
    const setupStdin = String.raw`
case $1 in
  closed) exec 0<&-; [[ ! -e /proc/self/fd/0 ]] || exit 98 ;;
  unreadable) exec 0< "$APT_TEST_DIR"; [[ /proc/self/fd/0 -ef "$APT_TEST_DIR" ]] || exit 98 ;;
  null) exec 0< /dev/null; [[ /proc/self/fd/0 -ef /dev/null ]] || exit 98 ;;
esac
if (builtin read -r probe) 2> "$APT_TEST_DIR/stdin-probe-error"; then exit 97; fi
builtin printf '%s\n' "$1" > "$APT_TEST_DIR/stdin-mode"
shift
exec "$@"
`
    const child = Bun.spawnSync([join(bin, 'setsid'), ...(options.stdinMode
      ? [join(bin, 'bash'), '-c', setupStdin, 'stdin-fixture', options.stdinMode, ...command] : command)], {
      cwd: scratch, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: backstopMs, killSignal: 'SIGKILL',
      env: hostSafeChildEnv(join(scratch, 'home'), { tools: [], pathDirs: [bin], extras: {
        SLACK_STATE_DIR: join(scratch, 'home/state'), APT_TEST_DIR: scratch, CSCB_APT_ROOT: root,
        ...(options.defaults ? {} : { CSCB_APT_MIRRORS: mirrors.join(' '), ...bounds }),
        ...options.env,
      } }),
    })
    expect(child.signalCode ?? null).toBeNull()
    const stdout = child.stdout.toString(), stderr = child.stderr.toString()
    return { code: child.exitCode, stdout, stderr, output: stdout + stderr }
  }

  async function timed(plan: Plan, options: RunOptions = {}) {
    const backstopMs = childBackstopMs(options.env?.CSCB_APT_TOTAL_SECONDS ?? TIMED_TOTAL_SECONDS, TIMED_CHILD_BACKSTOP_MS, options.backstopMs)
    writeFileSync(join(scratch, 'plan.json'), JSON.stringify(plan))
    const start = performance.now()
    const child = Bun.spawn([join(bin, 'setsid'), join(bin, 'bash'), helper, ...(options.args ?? ['install', 'python3'])], {
      cwd: scratch, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: backstopMs, killSignal: 'SIGKILL',
      env: hostSafeChildEnv(join(scratch, 'home'), { tools: [], pathDirs: [bin], extras: {
        SLACK_STATE_DIR: join(scratch, 'home/state'), APT_TEST_DIR: scratch, CSCB_APT_ROOT: root,
        CSCB_APT_MIRRORS: mirrors.join(' '),
        ...(options.stallDefaults ? {} : { CSCB_APT_STALL_SECONDS: '1', CSCB_APT_STALL_BYTES: '1024' }),
        CSCB_APT_TOTAL_SECONDS: String(TIMED_TOTAL_SECONDS), CSCB_APT_LOCAL_SECONDS: '10', CSCB_APT_HTTP_SECONDS: '7',
        ...options.env,
      } }),
    })
    // Drain concurrently; a buggy helper can exit with a pipe-holding orphan.
    // Finally cleanup closes those writers before waiting for pipe EOF.
    const stdout = new Response(child.stdout).text()
    const stderr = new Response(child.stderr).text()
    try {
      const code = await child.exited
      // Cleanup only after collecting product observations in the caller.
      const elapsedMs = performance.now() - start
      const liveAtExit = ownedProcesses().filter(entry => {
        const current = processState(entry.hostPid)
        return current?.start === entry.start && current.state !== 'Z'
      })
      cleanup()
      const [out, err] = await Promise.all([stdout, stderr])
      expect(child.signalCode ?? null, out + err).toBeNull()
      return { code, stdout: out, stderr: err, output: out + err, elapsedMs, liveAtExit }
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL')
      cleanup()
    }
  }

  function mirrorOrder(call: Call) {
    return call.mirrorList.trimEnd().split('\n').map(line => line.split('\t')[0]!)
  }

  function completedActivities(): number[] {
    const path = join(scratch, 'completed-activities.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).pid) : []
  }

  function timeoutSeconds(call: Call) {
    const command = call.argv.findIndex(arg => ['apt-get', 'dpkg', 'bash', 'sh'].includes(arg))
    return Number(call.argv[command - 1]!.replace(/s$/, ''))
  }

  function pinClockTicks() {
    rmSync(join(bin, 'getconf'))
    writeFileSync(join(bin, 'getconf'), `#!${join(bin, 'bash')}\n[[ $# == 1 && $1 == CLK_TCK ]] || exit 99\nprintf '1000\\n'\n`, { mode: 0o700 })
  }

  function controlledWindow(samples: { time: string; bytes: number; release?: boolean; stopTime?: string; completed?: { path: string; text: string } }[]) {
    pinClockTicks()
    writeFileSync(join(scratch, 'window-clock'), '100.00\n')
    writeFileSync(join(scratch, 'window-cleanup-clock'), `${(Number(samples.at(-1)!.time) + 6).toFixed(2)}\n`)
    writeFileSync(join(scratch, 'window-plan.json'), JSON.stringify(samples))
    const hook = join(scratch, 'window-hook.sh')
    // Freeze the helper's actual clock device until the targeted inert command
    // is ready. Each real find traversal then publishes one scheduled sample.
    // A child-only timer adapter advances ticks without a 30-second wall wait.
    // After TERM, advance beyond cleanup grace and freeze the sampling plan;
    // the separate real-clock group tests cover the actual five-second grace.
    writeFileSync(hook, controlledClockRead + String.raw`
read() {
  if [[ $BASHPID != $$ && /proc/self/fd/0 -ef /proc/self/stat ]]; then
    local stamp
    builtin read -r stamp < "$APT_TEST_DIR/window-clock"
    # GNU timeout uses real time. At a virtual deadline, simulate its TERM
    # and elapsed grace so the real group can be reaped without a wall wait.
    if [[ $(builtin caller 1) == *' stop_phase '* && -e "$APT_TEST_DIR/window-ready" && ! -e "$APT_TEST_DIR/window-stopped" ]] && ((now >= phase_deadline)); then
      builtin kill -TERM -- "-$phase_pid" 2>/dev/null || :
      builtin read -r stamp < "$APT_TEST_DIR/window-cleanup-clock"
      builtin printf '%s\n' "$stamp" > "$APT_TEST_DIR/window-clock"
      builtin printf stopped > "$APT_TEST_DIR/window-stopped"
    fi
    read_controlled_clock "$stamp" "$@"
  else
    builtin read "$@"
  fi
}
kill() {
  if [[ $1 == -TERM && -e "$APT_TEST_DIR/window-ready" && ! -e "$APT_TEST_DIR/window-stopped" ]]; then
    local stamp
    builtin read -r stamp < "$APT_TEST_DIR/window-cleanup-clock"
    builtin printf '%s\n' "$stamp" > "$APT_TEST_DIR/window-clock"
    builtin printf stopped > "$APT_TEST_DIR/window-stopped"
  fi
  builtin kill "$@"
}
`)
    writeFileSync(join(scratch, 'window-sample.mjs'), String.raw`
import { appendFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const dir = process.env.APT_TEST_DIR
if (existsSync(join(dir, 'window-ready')) && !existsSync(join(dir, 'window-stopped'))) {
  const trace = join(dir, 'window-samples.jsonl')
  const count = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').length : 0
  const plan = JSON.parse(readFileSync(join(dir, 'window-plan.json'), 'utf8'))
  const sample = plan[count]
  if (!sample) {
    // A release sample ends the plan, but the released command can still be
    // exiting when the helper's next tick samples again (b.x2z). Publish
    // nothing: the clock and files stay frozen at the release sample. A plan
    // that runs out before release is still a fixture error.
    if (existsSync(join(dir, 'window-release'))) {
      appendFileSync(join(dir, 'window-post-release-sample'), 'sample\n')
      process.exit(0)
    }
    throw new Error('unexpected extra sample')
  }
  const archives = join(process.env.CSCB_APT_ROOT, 'var/cache/apt/archives/partial')
  mkdirSync(archives, { recursive: true })
  writeFileSync(join(archives, 'controlled-growth'), Buffer.alloc(sample.bytes, 'x'))
  if (sample.completed) {
    const target = join(process.env.CSCB_APT_ROOT, sample.completed.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, sample.completed.text)
    // Same-size rewrites get a distinct, deterministic metadata fingerprint.
    utimesSync(target, 100 + count, 100 + count)
  }
  writeFileSync(join(dir, 'window-clock'), sample.time + '\n')
  if (sample.stopTime) writeFileSync(join(dir, 'window-cleanup-clock'), sample.stopTime + '\n')
  appendFileSync(trace, JSON.stringify(sample) + '\n')
  if (sample.release) writeFileSync(join(dir, 'window-release'), 'release')
}
`)
    const find = Bun.which('find')!, sleep = Bun.which('sleep')!
    rmSync(join(bin, 'find'))
    writeFileSync(join(bin, 'find'), `#!${join(bin, 'bash')}\n"${process.execPath}" "$APT_TEST_DIR/window-sample.mjs" || exit $?\nexec "${find}" "$@"\n`, { mode: 0o700 })
    rmSync(join(bin, 'sleep'))
    writeFileSync(join(bin, 'sleep'), `#!${join(bin, 'bash')}\nif [[ $1 == 1 ]]; then\n  until [[ -e "$APT_TEST_DIR/window-ready" ]]; do "${sleep}" 0.005; done\n  exec "${sleep}" 0.01\nfi\nexec "${sleep}" "$@"\n`, { mode: 0o700 })
    return { BASH_ENV: hook }
  }

  function windowSamples() {
    const path = join(scratch, 'window-samples.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  }

  function controlledPhases() {
    pinClockTicks()
    writeFileSync(join(scratch, 'phase-clock'), '100.00\n')
    const hook = join(scratch, 'phase-clock.sh')
    // Inert commands advance the clock by their planned work, bounded by the
    // actual timeout argument. A shorter product limit simulates timeout 124;
    // the real-clock reserve test separately exercises TERM/KILL supervision.
    writeFileSync(hook, controlledClockRead + String.raw`
read() {
  if [[ $BASHPID != $$ && /proc/self/fd/0 -ef /proc/self/stat ]]; then
    local stamp
    builtin read -r stamp < "$APT_TEST_DIR/phase-clock"
    read_controlled_clock "$stamp" "$@"
  else
    builtin read "$@"
  fi
}
`)
    return { BASH_ENV: hook }
  }

  test('b.89g reserve: cleanup leaves a turn for the second mirror with an eight-second total', async () => {
    const result = await timed({ update: [{ durationMs: 20000, bytes: 8192, stubbornGrandchild: true }, 0] }, {
      backstopMs: RESERVE_CHILD_BACKSTOP_MS,
      env: { CSCB_APT_TOTAL_SECONDS: '8', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) },
    })
    expect(aptCalls().filter(call => call.phase === 'update')).toHaveLength(2)
    expect(result.code, result.output).toBe(0)
    expect(result.output).toContain(' reserve=7.50\n')
    expectAttempts(result.output, 2, mirrors.slice(0, 2))
    expect(result.output).toContain(`CSCB-APT switch attempt=1 mirror=${mirrors[0]} next=${mirrors[1]} reason=share\n`)
    expect(result.liveAtExit).toEqual([])
  }, RESERVE_CASE_BACKSTOP_MS)

  test('b.89g reserve: combined network and local phases leave the second mirror a turn at production bounds', async () => {
    const result = await timed({
      update: [{ durationMs: 0, clockSeconds: 200 }, 0],
      configure: [{ durationMs: 0, clockSeconds: 230 }],
      install: [{ durationMs: 0, clockSeconds: 50 }],
      local: [{ durationMs: 0, clockSeconds: 61 }],
    }, { stallDefaults: true, env: { ...controlledPhases(), CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(aptCalls().filter(call => call.phase === 'update').map(call => mirrorOrder(call)[0])).toEqual(mirrors.slice(0, 2))
    expect(result.code, result.output).toBe(0)
    expect(result.output).toContain('phase=install-local result=share-ended')
    expect(result.output).toContain(' reserve=37.00\n')
    expect(result.output).toContain(`CSCB-APT switch attempt=1 mirror=${mirrors[0]} next=${mirrors[1]} reason=share\n`)
    expect(calls().filter(call => call.kind === 'timeout' && call.argv.includes('--no-download')).map(timeoutSeconds)[0]).toBeLessThan(60)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.89g reserve: uniformly slow adequate nodesource phases succeed on the first mirror', async () => {
    const result = await timed({
      curl: [{ durationMs: 0, clockSeconds: 125 }],
      update: [{ durationMs: 0, clockSeconds: 125 }],
      install: [{ durationMs: 0, clockSeconds: 75 }],
    }, { args: ['nodesource-20'], stallDefaults: true, env: { ...controlledPhases(), CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 1, mirrors.slice(0, 2))
    expect(result.output).not.toContain('share-ended')
    expect(result.output).toContain(`CSCB-APT attempt=1 mirror=${mirrors[0]} result=success`)
    expect(readFileSync(join(scratch, 'phase-clock'), 'utf8')).toBe('425.00\n')
    expectPhaseArgv(['nodejs'])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.89g reserve: baseline sampling cannot start a command on time reserved for the next mirror', async () => {
    const hook = controlledPhases().BASH_ENV
    writeFileSync(hook, readFileSync(hook, 'utf8') + String.raw`
find() {
  if [[ $phase == install && ! -e "$APT_TEST_DIR/reserve-baseline-sampled" ]]; then
    builtin printf '603.00\n' > "$APT_TEST_DIR/phase-clock"
    builtin printf sampled > "$APT_TEST_DIR/reserve-baseline-sampled"
  fi
  command find "$@"
}
`)
    const result = await timed({
      update: [{ durationMs: 0, clockSeconds: 200 }, 0],
      configure: [{ durationMs: 0, clockSeconds: 230 }],
    }, { stallDefaults: true, env: { ...bashEnv(hook), CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 2, mirrors.slice(0, 2))
    expect(aptCalls().filter(call => mirrorOrder(call)[0] === mirrors[0]).map(call => call.phase)).toEqual(['update'])
    expect(result.output).toContain('CSCB-APT attempt=1 phase=install result=share-ended share=0.00 elapsed=0.00\n')
    expect(result.output).toContain(`CSCB-APT switch attempt=1 mirror=${mirrors[0]} next=${mirrors[1]} reason=share\n`)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.89g reserve: finishing a phase at the reserve edge defers the next local phase', async () => {
    const result = await timed({
      curl: [{ durationMs: 0, clockSeconds: 125 }],
      update: [{ durationMs: 0, clockSeconds: 125 }],
      configure: [0, { durationMs: 0, clockSeconds: 230 }],
      install: [{ durationMs: 0, clockSeconds: 23 }],
    }, { args: ['nodesource-20'], stallDefaults: true, env: { ...controlledPhases(), CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 2, mirrors.slice(0, 2))
    expect(calls().filter(call => call.kind !== 'timeout' && mirrorOrder(call)[0] === mirrors[0]).map(call => call.phase)).toEqual(['configure', 'setup', 'update', 'configure', 'install'])
    expect(result.output).toContain('CSCB-APT attempt=1 phase=install-local result=share-ended share=0.00 elapsed=0.00\n')
    expect(result.output).toContain(`CSCB-APT switch attempt=1 mirror=${mirrors[0]} next=${mirrors[1]} reason=share\n`)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each(['update', 'install', 'setup'] as const)('b.89g: slow live %s yields its fair share to the next mirror', async phase => {
    const samples = [
      { time: '220.00', bytes: 1048576 },
      { time: '280.01', bytes: 2097152 },
      { time: '281.00', bytes: 3145728, release: true },
    ]
    const result = await timed({ [phase === 'setup' ? 'curl' : phase]: [{ controlled: true, durationMs: 0 }, 0] }, {
      args: phase === 'setup' ? ['nodesource-20'] : undefined, stallDefaults: true,
      env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '540' },
    })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 2)
    expect(result.output).toContain(`CSCB-APT attempt=1 phase=${phase} result=share-ended share=180.00 elapsed=180.01\n`)
    expect(result.output).toContain(`CSCB-APT switch attempt=1 mirror=${mirrors[0]} next=${mirrors[1]} reason=share\n`)
    expect(result.output).not.toContain('result=stalled')
    expect(windowSamples()).toEqual(samples.slice(0, 2))
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each([0, 100])('b.89g: share-ended mirror retries only after every other mirror (retry exit %i)', async retry => {
    const samples = [
      { time: '220.00', bytes: 1048576 },
      { time: '280.01', bytes: 2097152 },
      { time: '281.00', bytes: 3145728, release: true },
    ]
    const result = await timed({ update: [{ controlled: true, durationMs: 0 }, 100, 100, retry] }, {
      stallDefaults: true, env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '540' },
    })
    expect(result.code, result.output).toBe(retry === 0 ? 0 : 1)
    expect(aptCalls().filter(call => call.phase === 'update').map(call => mirrorOrder(call)[0])).toEqual([...mirrors, mirrors[0]!])
    const limits = calls().filter(call => call.kind === 'timeout' && call.argv.includes('update')).map(timeoutSeconds)
    expect(limits[0]).toBe(180)
    expect(limits[3]).toBe(353)
    expect(result.output).toContain(`CSCB-APT switch attempt=3 mirror=${mirrors[2]} next=${mirrors[0]} reason=failed\n`)
    if (retry === 0) expect(result.output).toContain(`CSCB-APT attempt=4 mirror=${mirrors[0]} result=success`)
    else expect(result.stderr).toBe('CSCB-APT result=exhausted attempts=4\n')
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.89g: every slow live mirror gets a turn before total-budget exhaustion', async () => {
    const samples = [
      { time: '220.00', bytes: 1048576 },
      { time: '280.01', bytes: 2097152, stopTime: '280.02' },
      { time: '400.00', bytes: 3145728 },
      { time: '460.02', bytes: 4194304, stopTime: '460.03' },
      { time: '600.00', bytes: 5242880 },
      { time: '640.00', bytes: 6291456, stopTime: '646.00' },
    ]
    const result = await timed({ update: Array.from({ length: 3 }, () => ({ controlled: true, durationMs: 0 })) }, {
      stallDefaults: true, env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '540' },
    })
    expect(result.code, result.output).toBe(1)
    expectAttempts(result.output, 3)
    expect(aptCalls().map(call => mirrorOrder(call)[0])).toEqual(mirrors)
    expect(result.output.match(/result=share-ended/g)).toHaveLength(2)
    expect(result.output.match(/CSCB-APT switch /g)).toHaveLength(2)
    expect(result.output).not.toContain('result=stalled')
    expect(result.stderr).toContain('CSCB-APT result=exhausted reason=budget elapsed=540\n')
    expect(windowSamples()).toEqual(samples)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.89g: positive sample deltas survive a peak and deletion in setup', async () => {
    const samples = [
      { time: '100.50', bytes: 8192 },
      { time: '101.00', bytes: 0 },
      { time: '101.20', bytes: 600 },
      { time: '101.50', bytes: 1200 },
      { time: '102.00', bytes: 1800 },
      { time: '102.20', bytes: 2400, release: true },
    ]
    const result = await timed({ curl: [{ controlled: true, durationMs: 0 }] }, {
      args: ['nodesource-20'], env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '100' },
    })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 1)
    expect(result.output).not.toContain('result=stalled')
    expect(windowSamples()).toEqual(samples)
  }, TIMED_WINDOW_CASE_BACKSTOP_MS)

  test.each(['var/lib/apt/lists/index', 'var/cache/apt/archives/package.deb'])('b.89g: new and same-size changed completed file %s keeps setup active', async path => {
    const samples = [
      { time: '100.50', bytes: 8192 },
      { time: '101.00', bytes: 0, completed: { path, text: 'a' } },
      { time: '102.00', bytes: 10, completed: { path, text: 'b' } },
      { time: '102.50', bytes: 20, release: true },
    ]
    const result = await timed({ curl: [{ controlled: true, durationMs: 0 }] }, {
      args: ['nodesource-20'], env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '100' },
    })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 1)
    expect(result.output).not.toContain('result=stalled')
    expect(windowSamples()).toEqual(samples)
  }, TIMED_WINDOW_CASE_BACKSTOP_MS)

  test('b.x2z: samples taken while a released command exits change nothing', async () => {
    const samples = [
      { time: '100.50', bytes: 8192 },
      { time: '101.00', bytes: 0, completed: { path: 'var/lib/apt/lists/index', text: 'a' } },
      { time: '102.00', bytes: 10, completed: { path: 'var/lib/apt/lists/index', text: 'b' } },
      { time: '102.50', bytes: 20, release: true },
    ]
    // The released command stays alive until the helper has sampled the spent
    // plan, so the post-release sample always happens.
    const result = await timed({ curl: [{ controlled: true, holdForPostReleaseSample: true, durationMs: 0 }] }, {
      args: ['nodesource-20'], env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '100' },
    })
    expect(result.code, result.output).toBe(0)
    expect(existsSync(join(scratch, 'window-post-release-sample'))).toBe(true)
    expectAttempts(result.output, 1)
    expect(result.output).not.toContain('result=stalled')
    expect(result.output).not.toContain('progress-read-failed')
    expect(windowSamples()).toEqual(samples)
  }, TIMED_WINDOW_CASE_BACKSTOP_MS)

  test('b.x2z: a plan that runs out before release still fails the sample', async () => {
    const samples = [
      { time: '100.50', bytes: 8192 },
      { time: '101.00', bytes: 8192 },
    ]
    const result = await timed({ curl: [{ controlled: true, durationMs: 0 }] }, {
      args: ['nodesource-20'], env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '100' },
    })
    expect(result.code, result.output).toBe(2)
    expect(result.output).toContain('unexpected extra sample')
    expect(result.stderr).toContain('CSCB-APT result=invalid reason=progress-read-failed')
    expect(windowSamples()).toEqual(samples)
  }, TIMED_WINDOW_CASE_BACKSTOP_MS)

  test('b.89g: completed-file activity expires and a trickling partial still stalls', async () => {
    const samples = [
      { time: '100.50', bytes: 8192 },
      { time: '101.00', bytes: 0, completed: { path: 'var/lib/apt/lists/index', text: 'a' } },
      { time: '101.50', bytes: 10 },
      { time: '102.00', bytes: 20 },
      { time: '102.50', bytes: 30, release: true },
    ]
    const result = await timed({ curl: [{ controlled: true, durationMs: 0 }, 0] }, {
      args: ['nodesource-20'], env: controlledWindow(samples),
    })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 2)
    expectStall(result.output, 'setup', 1024)
    expect(windowSamples()).toEqual(samples.slice(0, 4))
  }, TIMED_CASE_BACKSTOP_MS)

  function expectSources(call: Call, first: string, codename = 'jammy', configured = mirrors) {
    const start = configured.indexOf(first)
    expect(start).toBeGreaterThanOrEqual(0)
    const ordered = [...configured.slice(start), ...configured.slice(0, start)]
    expect(call.mirrorList).toBe(ordered.map((mirror, index) => `${mirror}\tpriority:${index + 1}\n`).join(''))
    expect(call.sources['sources.list']).toBe(['', '-updates', '-security'].map(suffix =>
      `deb mirror+file:${root}/etc/apt/mirrors/ubuntu.list ${codename}${suffix} main restricted universe multiverse\n`).join(''))
    expect(Object.values(call.sources).join('\n').includes('stock.invalid')).toBe(false)
  }

  // The optional downloaded-setup prerequisite is asserted separately below.
  function aptCalls() { return calls().filter(call => call.kind === 'apt-get' && call.phase !== 'prerequisite') }

  function persistedSources() {
    const sources: Record<string, string> = {}
    for (const name of readdirSync(join(root, 'etc/apt/sources.list.d'))) sources[name] = readFileSync(join(root, 'etc/apt/sources.list.d', name), 'utf8')
    if (existsSync(join(root, 'etc/apt/sources.list'))) sources['sources.list'] = readFileSync(join(root, 'etc/apt/sources.list'), 'utf8')
    return { ...aptCalls().at(-1)!, sources, mirrorList: readFileSync(join(root, 'etc/apt/mirrors/ubuntu.list'), 'utf8') }
  }

  function expectSequence(expected: [number, string][]) {
    const apt = aptCalls()
    expect(apt.filter(call => call.phase !== 'local').map(call => [mirrors.indexOf(mirrorOrder(call)[0]!) + 1, call.phase])).toEqual(expected)
    for (const call of apt) {
      expectSources(call, mirrorOrder(call)[0]!)
      if (call.phase === 'update') {
        expect(call.argv).toEqual(['--error-on=any', 'update'])
        expect(call.lists).toEqual({})
      }
    }
    return apt
  }

  function expectAttempts(output: string, count: number, configured = mirrors) {
    const attempts = output.split('\n').filter(line => line.startsWith('CSCB-APT ') && /\border=/.test(line))
    expect(attempts).toHaveLength(count)
    attempts.forEach((line, index) => {
      expect(line).toMatch(new RegExp(`\\battempt=${index + 1}\\b`))
      expect(line).toContain(`mirror=${configured[index]}`)
      expect(line).toContain(`order=${[...configured.slice(index), ...configured.slice(0, index)].join(',')}`)
    })
  }

  function expectPhaseArgv(packages = ['python3']) {
    const all = calls().filter(call => call.kind !== 'timeout')
    for (const [index, call] of all.entries()) {
      if (call.kind === 'dpkg') expect(call.argv).toEqual(['--configure', '-a'])
      if (call.kind === 'curl') {
        expect(call.argv).toEqual(['-fsSL', 'https://deb.nodesource.com/setup_20.x'])
        expect(all[index - 1]?.kind).toBe('dpkg')
      }
      if (call.kind !== 'apt-get' || call.phase === 'prerequisite') continue
      if (call.phase === 'update') expect(call.argv).toEqual(['--error-on=any', 'update'])
      if (call.phase === 'install') {
        expect(all[index - 1]?.kind).toBe('dpkg')
        expect(call.argv).toEqual(['install', '-y', '--download-only', ...packages])
      }
      if (call.phase === 'local') {
        expect(all[index - 1]?.phase).toBe('install')
        expect(call.argv).toEqual(['install', '-y', '--no-download', ...packages])
      }
    }
  }

  test('404/update 100, wall timeout 124, then third mirror wins exactly once', () => {
    const result = run({ update: [100, 124, 0] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [2, 'update'], [3, 'update'], [3, 'install']])
    expectAttempts(result.output, 3)
    expectPhaseArgv()
    const wins = result.output.split('\n').filter(line => line.startsWith('CSCB-APT ') && /\bresult=success\b/.test(line))
    expect(wins).toHaveLength(1)
    expect(wins[0]).toContain(`mirror=${mirrors[2]}`)
    expectSources(persistedSources(), mirrors[2]!)
  }, CLOCK_CASE_BACKSTOP_MS)

  test('install 100 and 124 refresh sources and clear failed-attempt lists before retry; argv survives', () => {
    const packages = ['--no-install-recommends', 'python3', 'libexample=1.2.3', 'package:amd64']
    const result = run({ install: [100, 124, 0] }, { args: ['install', ...packages] })
    expect(result.code, result.output).toBe(0)
    const apt = expectSequence([[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install'], [3, 'update'], [3, 'install']])
    expectAttempts(result.output, 3)
    expect(calls().filter(call => call.kind === 'dpkg')).toHaveLength(3)
    for (const call of apt.filter(call => call.phase === 'install')) expect(call.argv).toEqual(['install', '-y', '--download-only', ...packages])
    expect(apt.filter(call => call.phase === 'local').map(call => call.argv)).toEqual([['install', '-y', '--no-download', ...packages]])
    expectPhaseArgv(packages)
  }, CLOCK_CASE_BACKSTOP_MS)

  test('first mirror success stops immediately and leaves its sources/config in place', () => {
    const result = run()
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [1, 'install']])
    expectAttempts(result.output, 1)
    expectPhaseArgv()
    const last = aptCalls().at(-1)!
    const config = Object.values(last.config).join('\n')
    expect(config).toMatch(/Acquire::Retries\s+"0"\s*;/)
    expect(config).toMatch(/Acquire::http::Timeout\s+"7"\s*;/)
    expect(config).toMatch(/Acquire::https::Timeout\s+"7"\s*;/)
    expect(config).toMatch(/Dpkg::Use-Pty\s+"0"\s*;/)
    expectSources(persistedSources(), mirrors[0]!)
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each(['update', 'install'] as const)('all three %s attempts fail before exit 1', phase => {
    const result = run({ [phase]: [100, 124, 137] })
    expect(result.code, result.output).toBe(1)
    expectSequence(phase === 'update' ? [[1, 'update'], [2, 'update'], [3, 'update']]
      : [[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install'], [3, 'update'], [3, 'install']])
    expectAttempts(result.output, 3)
    expect(result.output).toMatch(/CSCB-APT result=exhausted attempts=3\b/)
    expectPhaseArgv()
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each(['update', 'install'] as const)('kill-after 137 at %s advances to the next mirror', phase => {
    const result = run({ [phase]: [137, 0] })
    expect(result.code, result.output).toBe(0)
    expectSequence(phase === 'update' ? [[1, 'update'], [2, 'update'], [2, 'install']]
      : [[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install']])
    expectAttempts(result.output, 2)
    expectPhaseArgv()
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each([1, 2, 4])('attempt count follows %i configured mirrors, with full priority rotation', count => {
    const configured = [...mirrors, 'http://fourth.invalid/ubuntu'].slice(0, count)
    const result = run({ update: Array(count).fill(100) }, { env: { ...mirrorEnv(configured.join(' ')) } })
    expect(result.code, result.output).toBe(1)
    expect(aptCalls()).toHaveLength(count)
    aptCalls().forEach((call, index) => {
      expect(call.phase).toBe('update')
      expectSources(call, configured[index]!, 'jammy', configured)
      expect(call.lists).toEqual({})
    })
    expectAttempts(result.output, count, configured)
    expect(result.output).toContain(`result=exhausted attempts=${count}`)
    expectPhaseArgv()
  }, CLOCK_CASE_BACKSTOP_MS)

  test('dpkg recovery failure advances without install; next attempt recovers before installing', () => {
    const result = run({ configure: [100, 0] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [2, 'update'], [2, 'install']])
    expect(calls().filter(call => call.kind === 'dpkg')).toHaveLength(2)
    expectAttempts(result.output, 2)
    expectPhaseArgv()
  }, CLOCK_CASE_BACKSTOP_MS)

  test('noble deb822 stock source is removed; third-party list survives a second call', () => {
    writeFileSync(join(root, 'etc/os-release'), 'ID="ubuntu"\nVERSION_CODENAME=noble\n')
    rmSync(join(root, 'etc/apt/sources.list'))
    writeFileSync(join(root, 'etc/apt/sources.list.d/ubuntu.sources'), 'Types: deb\nURIs: http://stock.invalid/ubuntu\nSuites: noble noble-updates noble-security\nComponents: main\n')
    const nodeSource = 'deb https://deb.nodesource.com/node_20.x nodistro main\n'
    writeFileSync(join(root, 'etc/apt/sources.list.d/nodesource.list'), nodeSource)
    for (let i = 0; i < 2; i++) {
      const result = run()
      expect(result.code, result.output).toBe(0)
    }
    expect(aptCalls()).toHaveLength(6)
    for (const call of aptCalls()) {
      expectSources(call, mirrors[0]!, 'noble')
      expect(call.sources['ubuntu.sources']).toBeUndefined()
      expect(call.sources['nodesource.list']).toBe(nodeSource)
      if (call.phase === 'update') expect(call.lists).toEqual({})
    }
    expect(readFileSync(join(root, 'etc/apt/sources.list.d/nodesource.list'), 'utf8')).toBe(nodeSource)
  }, CLOCK_TWO_RUN_CASE_BACKSTOP_MS)

  test.each([
    ['curl failure', { curl: [22, 0] }],
    ['downloaded setup failure', { setupExit: [100, 0] }],
    ['setup exit 124', { setupExit: [124, 0] }],
    ['setup exit 137', { setupExit: [137, 0] }],
  ] satisfies [string, Plan][])('nodesource-20: %s retries the next mirror under one bounded pipeline', (_name, plan) => {
    const result = run(plan, { args: ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[2, 'update'], [2, 'install']])
    expectAttempts(result.output, 2)
    const setup = calls().filter(call => call.kind === 'curl')
    expect(setup).toHaveLength(2)
    setup.forEach((call, index) => {
      expectSources(call, mirrors[index]!)
      expect(call.lists).toEqual({})
    })
    expect(aptCalls().at(-1)!.argv).toEqual(['install', '-y', '--no-download', 'nodejs'])
    expectPhaseArgv(['nodejs'])
    for (const call of calls().filter(call => call.kind === 'curl')) expect(call.argv).toEqual(['-fsSL', 'https://deb.nodesource.com/setup_20.x'])
  }, CLOCK_CASE_BACKSTOP_MS)

  test('interrupted nodejs install recovers inside the next setup bound before prerequisite apt', () => {
    const result = run({ interruptNodejs: true }, { args: ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expectSequence([[1, 'update'], [1, 'install'], [2, 'update'], [2, 'install']])
    expectAttempts(result.output, 2)
    const all = calls()
    const recoveries = all.filter((call, index) => call.kind === 'dpkg' && all.slice(index + 1).find(entry => entry.kind !== 'timeout')?.kind === 'curl')
    // The second setup starts with interrupted dpkg. Only the bounded recovery
    // removes that state; an unrecovered prerequisite would refuse with 100.
    expect(recoveries.map(call => call.interrupted)).toEqual([false, true])
    const prerequisites = all.filter(call => call.phase === 'prerequisite')
    expect(prerequisites.map(call => call.interrupted)).toEqual([false, false])
    for (const call of prerequisites) expect(call.argv).toEqual(['install', '-y', 'setup-prerequisite'])
    expect(existsSync(join(scratch, 'interrupted-once'))).toBe(true)
    expect(existsSync(join(scratch, 'dpkg-interrupted'))).toBe(false)
    expectPhaseArgv(['nodejs'])
  }, CLOCK_CASE_BACKSTOP_MS)

  test('defaults try MIT, kernel.org, then Ubuntu over http, with bounded phases and HTTP bounds', () => {
    const result = run({ update: [100, 124, 0] }, { defaults: true })
    expect(result.code, result.output).toBe(0)
    const updates = aptCalls().filter(call => call.phase === 'update')
    const defaults = [
      'http://mirrors.mit.edu/ubuntu', 'http://mirrors.edge.kernel.org/ubuntu', 'http://archive.ubuntu.com/ubuntu',
    ]
    expect(updates.map(call => mirrorOrder(call)[0])).toEqual(defaults)
    expectAttempts(result.output, 3, defaults)
    expect(aptCalls()).toHaveLength(5)
    for (const [index, call] of updates.entries()) {
      expectSources(call, defaults[index]!, 'jammy', defaults)
      expect(call.argv).toEqual(['--error-on=any', 'update'])
      expect(call.lists).toEqual({})
    }
    const config = Object.values(updates[0]!.config).join('\n')
    expect(config).toMatch(/Acquire::Retries\s+"0"\s*;/)
    expect(config).toMatch(/Dpkg::Use-Pty\s+"0"\s*;/)
    const http = /Acquire::http::Timeout\s+"([1-9]\d*)"\s*;/.exec(config)
    expect(http).not.toBeNull()
    const https = /Acquire::https::Timeout\s+"([1-9]\d*)"\s*;/.exec(config)
    expect(https?.[1]).toBe(http![1])
    expectPhaseArgv()
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each(['install', 'nodesource-20'])('%s production defaults share the network budget and retain local ceilings, with optional caps absent', mode => {
    const result = run({}, { defaults: true, args: mode === 'install' ? ['install', 'python3'] : ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expect(result.output).toContain(' reserve=74.00\n')
    const all = calls()
    // Observe effective command limits; do not pin timeout flags or shell text.
    // Literal >30/>90 s completion is covered by the scheduled slow-mirror repro.
    const limits = all.filter(call => call.kind === 'timeout').map(timeoutSeconds)
    const expected = mode === 'install' ? ['network', 'local', 'network', 'local']
      : ['local', 'network', 'network', 'local', 'network', 'local']
    expect(limits).toHaveLength(expected.length)
    for (const [index, kind] of expected.entries()) {
      if (kind === 'local') {
        expect(limits[index]).toBeGreaterThan(239)
        expect(limits[index]).toBeLessThanOrEqual(240)
      }
      else {
        expect(limits[index]).toBeGreaterThan(176)
        expect(limits[index]).toBeLessThanOrEqual(180)
      }
    }
    const config = Object.values(aptCalls()[0]!.config).join('\n')
    for (const protocol of ['http', 'https']) expect(config).toContain(`Acquire::${protocol}::Timeout "10";`)
    expectPhaseArgv(mode === 'install' ? ['python3'] : ['nodejs'])
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each([0, 262143, 262144])('production stall defaults apply a full 30-second window and 262144-byte floor: growth=%i', async growth => {
    const samples = [
      { time: '129.00', bytes: 0 },
      { time: '130.00', bytes: growth },
      { time: '131.00', bytes: growth, release: true },
    ]
    const result = await timed({ update: [{ durationMs: 0, controlled: true }] }, {
      stallDefaults: true,
      env: { ...controlledWindow(samples), CSCB_APT_TOTAL_SECONDS: '100', ...mirrorEnv(mirrors[0]!) },
    })
    expect(calls().filter(call => call.kind !== 'timeout').map(call => call.stallOverrides)).not.toHaveLength(0)
    for (const call of calls()) expect(call.stallOverrides).toEqual({ seconds: null, bytes: null })
    expectAttempts(result.output, 1, mirrors.slice(0, 1))
    if (growth < 262144) {
      expect(result.code, result.output).toBe(1)
      expect(windowSamples()).toEqual(samples.slice(0, 2))
      expect(result.output).toContain(`CSCB-APT attempt=1 phase=update result=stalled bytes_window=${growth} seconds=30\n`)
      expect(result.stderr).toBe('CSCB-APT result=exhausted attempts=1\n')
      expect(completedActivities()).toEqual([])
    } else {
      expect(result.code, result.output).toBe(0)
      expect(windowSamples()).toEqual(samples)
      expect(result.output).not.toMatch(/result=(stalled|failed)/)
      expect(completedActivities()).toContain(aptCalls()[0]!.pid)
      expectPhaseArgv()
    }
    expect(result.liveAtExit).toEqual([])
  }, TIMED_WINDOW_CASE_BACKSTOP_MS)

  test('install splits update, recovery, download and local install with identical package argv', () => {
    const packages = ['--no-install-recommends', 'python3', 'libexample=1.2.3', 'package:amd64']
    const result = run({}, { args: ['install', ...packages] })
    expect(result.code, result.output).toBe(0)
    expect(calls().filter(call => call.kind !== 'timeout').map(call => call.phase)).toEqual(['update', 'configure', 'install', 'local'])
    expect(result.output.split('\n').filter(line => /mirror=.* phase=/.test(line)).map(line => /phase=([a-z-]+)/.exec(line)![1])).toEqual(['update', 'configure', 'install', 'install-local'])
    expectPhaseArgv(packages)
    expect(result.output).not.toContain('--ignore-missing')
  }, CLOCK_CASE_BACKSTOP_MS)

  test('nodesource-20 recovers before setup, discards setup lists, then downloads and installs nodejs locally', () => {
    const result = run({ interruptNodejs: false }, { args: ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expect(calls().filter(call => call.kind !== 'timeout').map(call => call.phase)).toEqual(['configure', 'setup', 'update', 'configure', 'install', 'local'])
    expect(result.output.split('\n').filter(line => /mirror=.* phase=/.test(line)).map(line => /phase=([a-z-]+)/.exec(line)![1])).toEqual(['configure', 'setup', 'update', 'configure', 'install', 'install-local'])
    expect(aptCalls()[0]!.lists).toEqual({})
    expectPhaseArgv(['nodejs'])
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each([
    ['install', { update: [100, 0] }, 'update'],
    ['nodesource-20 setup refusal', { curl: [22, 0] }, 'configure'],
    ['nodesource-20 initial configure refusal', { configure: [100, 0] }, 'configure'],
  ] satisfies [string, Plan, string][])('%s logs order exactly once on each attempt\'s first phase', (mode, plan, phase) => {
    const result = run(plan, { args: mode === 'install' ? ['install', 'python3'] : ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 2)
    for (const attempt of [1, 2]) {
      const starts = result.output.split('\n').filter(line => line.startsWith(`CSCB-APT attempt=${attempt} mirror=`) && /\bphase=/.test(line))
      expect(starts[0]).toContain(`phase=${phase} order=`)
      expect(starts.filter(line => /\border=/.test(line))).toEqual([starts[0]!])
    }
    if (mode.endsWith('configure refusal')) {
      expect(calls().filter(call => call.kind !== 'timeout' && mirrorOrder(call)[0] === mirrors[0]).map(call => call.kind)).toEqual(['dpkg'])
    }
  }, CLOCK_CASE_BACKSTOP_MS)

  test('budget expires during baseline sampling before any phase command launches', () => {
    const hook = join(scratch, 'baseline-clock.sh')
    pinClockTicks()
    // Control only reads from the monotonic-clock device. Ordinary read calls
    // (os-release, find output) still use the builtin. Traversal advances the
    // clock beyond TOTAL, so host scheduling and filesystem speed cannot race
    // the initial budget check or change the elapsed result.
    writeFileSync(hook, controlledClockRead + String.raw`
read() {
  if [[ $BASHPID != $$ && /proc/self/fd/0 -ef /proc/self/stat ]]; then
    if [[ -e "$APT_TEST_DIR/baseline-sampled" ]]; then
      read_controlled_clock '102.00' "$@"
    else
      read_controlled_clock '100.00' "$@"
    fi
  else
    builtin read "$@"
  fi
}
`)
    const find = Bun.which('find')!
    rmSync(join(bin, 'find'))
    writeFileSync(join(bin, 'find'), `#!${join(bin, 'bash')}\nprintf sampled > "$APT_TEST_DIR/baseline-sampled"\nexec "${find}" "$@"\n`, { mode: 0o700 })
    const result = run({}, { env: { ...bashEnv(hook), CSCB_APT_TOTAL_SECONDS: '1' } })
    expect(result.code, result.output).toBe(1)
    expect(existsSync(join(scratch, 'baseline-sampled'))).toBe(true)
    expect(calls()).toEqual([])
    expect(result.output).toBe('CSCB-APT result=exhausted reason=budget elapsed=2\n')
  }, CLOCK_CASE_BACKSTOP_MS)

  test('failed downloads clear only lists; completed and partial archives survive rotation', () => {
    const result = run({ install: [100, 0], saveArchives: true })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 2)
    const second = aptCalls().filter(call => call.phase === 'update')[1]!
    expect(second.lists).toEqual({})
    expect(second.archives).toEqual({ 'saved.deb': 'completed download', 'partial/saved.deb': 'partial download' })
    expect(aptCalls().filter(call => call.phase === 'local')).toHaveLength(1)
    expectPhaseArgv()
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each(['update', 'install', 'setup'] as const)('%s with sustained progress lasts beyond S without an optional wall cap', async phase => {
    const activity = { durationMs: 2200, bytes: 8192, archive: phase === 'install' }
    const result = await timed({ [phase === 'setup' ? 'curl' : phase]: [activity] }, { args: phase === 'setup' ? ['nodesource-20'] : undefined })
    expect(result.code, result.output).toBe(0)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(2200)
    expect(result.output).not.toMatch(/result=(stalled|failed)/)
    expectAttempts(result.output, 1)
    expectPhaseArgv(phase === 'setup' ? ['nodejs'] : ['python3'])
    // A short case proves several complete stall windows, not literal 30/90 s.
    // The defaults case observes effective caps; the scheduled repro is long.
  }, TIMED_CASE_BACKSTOP_MS)

  function expectStall(output: string, phase: string, floor: number) {
    const records = output.split('\n').filter(line => line.includes(`phase=${phase} result=stalled`))
    expect(records).toHaveLength(1)
    expect(records[0]).toMatch(new RegExp(`^CSCB-APT attempt=1 phase=${phase} result=stalled bytes_window=\\d+ seconds=1$`))
    expect(output).not.toMatch(new RegExp(`^CSCB-APT attempt=1 phase=${phase} result=failed\\b`, 'm'))
    const bytes = Number(/bytes_window=(\d+)/.exec(records[0]!)![1])
    expect(bytes).toBeLessThan(floor)
    return bytes
  }

  test.each(['update', 'install', 'setup'] as const)('%s with zero growth stalls after the full window and rotates', async phase => {
    const samples = [
      { time: '100.99', bytes: 0 },
      { time: '101.00', bytes: 0 },
      { time: '101.01', bytes: 0, release: true },
    ]
    const result = await timed({ [phase === 'setup' ? 'curl' : phase]: [{ durationMs: 0, controlled: true }, 0] }, {
      args: phase === 'setup' ? ['nodesource-20'] : undefined, env: controlledWindow(samples),
    })
    expect(result.code, result.output).toBe(0)
    expect(expectStall(result.output, phase, 1024)).toBe(0)
    expectAttempts(result.output, 2)
    const commands = calls().filter(call => call.kind === (phase === 'setup' ? 'curl' : 'apt-get') && call.phase === phase)
    expect(commands).toHaveLength(2)
    // A live command survives the 0.99-second sample and is stopped at 1.00.
    // No elapsed assertion depends on when the dispatcher or parent ran.
    expect(windowSamples()).toEqual(samples.slice(0, 2))
    expect(completedActivities()).not.toContain(commands[0]!.pid)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_CASE_BACKSTOP_MS)

  test('a trickle below the byte floor stalls and rotates', async () => {
    const result = await timed({ update: [{ durationMs: 2400, bytes: 32 }, 0] }, { env: { CSCB_APT_STALL_BYTES: '4096' } })
    expect(result.code, result.output).toBe(0)
    expect(expectStall(result.output, 'update', 4096)).toBeGreaterThan(0)
    expectAttempts(result.output, 2)
  }, TIMED_CASE_BACKSTOP_MS)

  test('the rolling window forgets an initial burst and preexisting cache bytes', async () => {
    mkdirSync(join(root, 'var/cache/apt/archives'), { recursive: true })
    writeFileSync(join(root, 'var/cache/apt/archives/cached.deb'), Buffer.alloc(262144))
    const result = await timed({ update: [{ durationMs: 2800, burst: 262144 }, 0] })
    expect(result.code, result.output).toBe(0)
    expect(expectStall(result.output, 'update', 1024)).toBe(0)
    expectAttempts(result.output, 2)
    expect(completedActivities()).not.toContain(aptCalls()[0]!.pid)
  }, TIMED_CASE_BACKSTOP_MS)

  function expectBudget(result: Awaited<ReturnType<typeof timed>>, total: number) {
    expect(result.code, result.output).toBe(1)
    const terminal = result.stderr.trim().split('\n').filter(line => line.startsWith('CSCB-APT result=exhausted'))
    expect(terminal).toHaveLength(1)
    expect(terminal[0]).toMatch(/^CSCB-APT result=exhausted reason=budget elapsed=\d+(?:\.\d+)?$/)
    const elapsed = Number(/elapsed=([\d.]+)/.exec(terminal[0]!)![1])
    expect(elapsed).toBeGreaterThanOrEqual(total)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(total * 1000)
    // GNU timeout enforces the product deadline independently of scheduling
    // of this parent or the helper's later budget-observation log.
    const limits = calls().filter(call => call.kind === 'timeout').map(timeoutSeconds)
    expect(limits.length).toBeGreaterThan(0)
    for (const seconds of limits) {
      expect(seconds).toBeGreaterThan(0)
      expect(seconds).toBeLessThanOrEqual(total)
    }
    const lastActivity = calls().filter(call => call.kind !== 'timeout').at(-1)!
    expect(completedActivities()).not.toContain(lastActivity.pid)
    expect(result.output).not.toContain('attempts=')
    expect(result.output).not.toContain('result=stalled')
    expect(result.liveAtExit).toEqual([])
  }

  test.each(['update', 'install', 'setup'] as const)('last mirror uses the total ceiling for progressing %s', async phase => {
    const result = await timed({ [phase === 'setup' ? 'curl' : phase]: [{ durationMs: 3200, bytes: 8192, archive: phase === 'install' }] }, {
      args: phase === 'setup' ? ['nodesource-20'] : undefined, env: { CSCB_APT_TOTAL_SECONDS: '2', ...mirrorEnv(mirrors[0]!) },
    })
    expectBudget(result, 2)
    expectAttempts(result.output, 1, mirrors.slice(0, 1))
    const writes = calls().find(call => call.phase === phase && call.kind !== 'timeout')!
    const directory = phase === 'install' ? 'var/cache/apt/archives/partial' : 'var/lib/apt/lists/partial'
    expect(readFileSync(join(root, directory, `progress-${writes.pid}`)).length).toBeGreaterThan(1024)
  }, TIMED_CASE_BACKSTOP_MS)

  test('total clock spans attempts instead of resetting on rotation', async () => {
    const result = await timed({ update: [{ durationMs: 1100, bytes: 8192, code: 100 }, { durationMs: 1800, bytes: 8192 }] }, { env: { CSCB_APT_TOTAL_SECONDS: '2', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expectBudget(result, 2)
    expectAttempts(result.output, 2, mirrors.slice(0, 2))
    expect(aptCalls().filter(call => call.phase === 'update')).toHaveLength(2)
    expect(aptCalls().filter(call => call.phase === 'install')).toEqual([])
  }, TIMED_CASE_BACKSTOP_MS)

  test.each(['configure', 'local'] as const)('total clock spans network and %s local work', async phase => {
    const result = await timed({ update: [{ durationMs: 1100, bytes: 8192 }], [phase]: [{ durationMs: 1800 }] }, { env: { CSCB_APT_TOTAL_SECONDS: '2', ...mirrorEnv(mirrors[0]!) } })
    expectBudget(result, 2)
    expectAttempts(result.output, 1, mirrors.slice(0, 1))
    expect(calls().filter(call => call.kind !== 'timeout').map(call => call.phase)).toContain(phase)
  }, TIMED_CASE_BACKSTOP_MS)

  test.each(['configure', 'local'] as const)('%s is local: no writes for longer than S still succeeds', async phase => {
    const result = await timed({ [phase]: [{ durationMs: 1500 }] })
    expect(result.code, result.output).toBe(0)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(1500)
    expect(result.output).not.toMatch(/result=(stalled|failed)/)
    expect(calls().filter(call => call.kind !== 'timeout').map(call => call.phase)).toEqual(['update', 'configure', 'install', 'local'])
    expectPhaseArgv()
  }, TIMED_CASE_BACKSTOP_MS)

  test.each(['configure', 'local'] as const)('%s LOCAL cap times out and rotates even without a progress verdict', async phase => {
    const result = await timed({ [phase]: [{ durationMs: 2400 }, 0] }, { env: { CSCB_APT_LOCAL_SECONDS: '1' } })
    expect(result.code, result.output).toBe(0)
    expect(result.output).toMatch(new RegExp(`attempt=1 phase=${phase === 'local' ? 'install-local' : phase} result=failed exit=(124|137)\\b`))
    expect(result.output).not.toContain('result=stalled')
    expectAttempts(result.output, 2)
    const firstOrder = calls().filter(call => call.kind !== 'timeout' && mirrorOrder(call)[0] === mirrors[0]).map(call => call.phase)
    expect(firstOrder).toEqual(phase === 'configure' ? ['update', 'configure'] : ['update', 'configure', 'install', 'local'])
  }, TIMED_CASE_BACKSTOP_MS)

  test.each(['update', 'install', 'setup'] as const)('explicit %s cap still rotates a progressing phase', async phase => {
    const result = await timed({ [phase === 'setup' ? 'curl' : phase]: [{ durationMs: 2400, bytes: 8192 }, 0] }, {
      args: phase === 'setup' ? ['nodesource-20'] : undefined,
      env: { CSCB_APT_STALL_SECONDS: '10', [`CSCB_APT_${phase.toUpperCase()}_SECONDS`]: '1' },
    })
    expect(result.code, result.output).toBe(0)
    expect(result.output).toMatch(new RegExp(`attempt=1 phase=${phase} result=failed exit=(124|137)\\b`))
    expect(result.output).not.toContain('result=stalled')
    expectAttempts(result.output, 2)
    expect(calls().filter(call => call.kind === 'timeout').map(timeoutSeconds)).toContain(1)
    const first = calls().find(call => call.kind === (phase === 'setup' ? 'curl' : 'apt-get') && call.phase === phase)!
    expect(completedActivities()).not.toContain(first.pid)
    expectPhaseArgv(phase === 'setup' ? ['nodejs'] : ['python3'])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('all mirrors stalled exhausts the attempt count with exit 1', async () => {
    const result = await timed({ update: [{ durationMs: 2300 }, { durationMs: 2300 }] }, { env: { ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(1)
    expectAttempts(result.output, 2, mirrors.slice(0, 2))
    expect(result.output.match(/result=stalled bytes_window=0 seconds=1/g)).toHaveLength(2)
    expect(result.stderr).toMatch(/^CSCB-APT result=exhausted attempts=2\n$/)
  }, TIMED_CASE_BACKSTOP_MS)

  test.each(['stall', 'budget', 'cap'] as const)('%s kills a TERM-ignoring group before any next mirror starts (stop recovers from two failed post-KILL clock reads)', async reason => {
    const result = await timed({ update: [{ durationMs: 20000, stubbornGrandchild: true }, 0] }, {
      backstopMs: GROUP_CHILD_BACKSTOP_MS,
      env: {
        ...failClockRead('stat', { stopCaller: reason === 'budget' ? 'budget' : 'watch_phase', afterKill: true, failures: 2 }),
        ...mirrorEnv(mirrors.slice(0, 2).join(' ')),
        ...stopEnv(reason),
      },
    })
    expect(existsSync(join(scratch, 'grandchild-ready')), result.output).toBe(true)
    const grandchild: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'grandchild-ready'), 'utf8'))
    const updates = aptCalls().filter(call => call.phase === 'update')
    expect(grandchild.pgid).toBe(updates[0]!.pgid)
    const beats = readFileSync(join(scratch, 'heartbeat'), 'utf8').trim().split('\n').map(Number)
    expect(beats.length).toBeGreaterThan(5)
    expect(result.liveAtExit).toEqual([])
    // Check observations retained before harness cleanup, so finally cannot
    // make a broken product cleanup pass. TERM is ignored through the grace.
    expect(beats.at(-1)! - updates[0]!.at).toBeGreaterThanOrEqual(5000)
    if (reason === 'budget') {
      expect(result.code, result.output).toBe(1)
      expect(result.stderr.split('\n').filter(line => line.startsWith('CSCB-APT'))).toEqual([
        expect.stringMatching(/^CSCB-APT result=exhausted reason=budget elapsed=\d+$/),
      ])
      expectAttempts(result.output, 1, mirrors.slice(0, 2))
      expect(aptCalls().map(call => call.phase)).toEqual(['update'])
    } else {
      expect(result.code, result.output).toBe(0)
      expectAttempts(result.output, 2, mirrors.slice(0, 2))
      expect(updates).toHaveLength(2)
      expect(updates[1]!.at).toBeGreaterThan(beats.at(-1)!)
      expect(updates[1]!.livePids).not.toContain(grandchild.pid)
      if (reason === 'stall') expect(expectStall(result.output, 'update', 1024)).toBe(0)
      else expect(result.output).toMatch(/phase=update result=failed exit=(124|137)\b/)
      expectPhaseArgv()
    }
    expect(Number(readFileSync(join(scratch, 'clock-read-attempt'), 'utf8'))).toBeGreaterThan(2)
    expect(result.stderr.match(/read: read error/g)).toHaveLength(2)
    expect(result.output).not.toContain('clock-read-failed')
    expect(result.output).not.toContain('attempts=')
  }, GROUP_CASE_BACKSTOP_MS)

  test('phase-stop-failed refuses the next mirror when group KILL cannot stop a live writer', async () => {
    const hook = join(scratch, 'refuse-kill.sh')
    // Simulate failure of this helper's KILL boundary only. TERM, liveness
    // checks and the real same-group heartbeat remain intact. Keep real GNU
    // timeout, but defer its independent KILL beyond the test's own backstop:
    // otherwise that second signal path can hide the helper KILL failure.
    // Our group backstop and Node cleanup remain independent of both hooks.
    // Measured here: 7.06 s for S + TERM grace + failed-exit verification.
    writeFileSync(hook, String.raw`
kill() {
  if [[ $1 == -KILL ]]; then
    printf '%s\n' "$*" >> "$APT_TEST_DIR/withheld-kill"
    return 0
  fi
  builtin kill "$@"
}
`)
    writeFileSync(join(bin, 'timeout'), [
      `#!${join(bin, 'bash')}`,
      `"${process.execPath}" "$APT_TEST_DIR/dispatch.mjs" timeout "$@"`,
      'args=()',
      'while (($#)); do',
      '  case $1 in',
      `    -k) args+=(-k ${GROUP_CHILD_BACKSTOP_MS / 1_000 + TIMED_TERM_GRACE_MS / 1_000}s); shift 2 ;;`,
      '    *) args+=("$1"); shift ;;',
      '  esac',
      'done',
      `exec "${Bun.which('timeout')!}" ` + '"${args[@]}"',
      '',
    ].join('\n'), { mode: 0o700 })
    const result = await timed({ update: [{ durationMs: 20000, stubbornGrandchild: true }, 0] }, {
      // Leave each mirror's fair share above S + TERM grace + verification;
      // an independent share timeout must not hide the withheld KILL.
      backstopMs: GROUP_CHILD_BACKSTOP_MS, env: { ...bashEnv(hook), CSCB_APT_TOTAL_SECONDS: '60' },
    })
    expect(result.code, result.output).toBe(2)
    expect(result.stderr).toBe('CSCB-APT result=invalid reason=phase-stop-failed\n')
    expectAttempts(result.output, 1)
    expect(aptCalls().map(call => call.phase)).toEqual(['update'])
    const grandchild: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'grandchild-ready'), 'utf8'))
    expect(result.liveAtExit.map(entry => entry.pid)).toContain(grandchild.pid)
    expect(readFileSync(join(scratch, 'withheld-kill'), 'utf8')).toBe(`-KILL -- -${grandchild.pgid}\n`)
    expect(result.output).not.toContain('attempts=')
  }, GROUP_CASE_BACKSTOP_MS)

  test.each([
    ['', 'empty mirror list'], ['  \t ', 'whitespace-only mirror list'],
    ['ftp://mirror.invalid/ubuntu', 'unsupported scheme'], ['http://user:password@mirror.invalid/ubuntu', 'userinfo'],
    ['http://mirror.invalid/ubuntu;false', 'shell metacharacter'], ['http://mirror.invalid/$(false)', 'shell substitution'],
    ['http://mirror.invalid/ubuntu\u0001', 'control character'],
  ])('rejects mirror config %j (%s) before apt or source changes', (value) => {
    const result = run({}, { env: { ...mirrorEnv(value) } })
    expect(result.code, result.output).toBe(2)
    expect(calls()).toEqual([])
    expect(readFileSync(join(root, 'etc/apt/sources.list'), 'utf8')).toBe('deb http://stock.invalid/ubuntu jammy main\n')
  }, CLOCK_CASE_BACKSTOP_MS)

  const invalidBounds = Object.keys(bounds).flatMap(name => ['', '0', '-1', '01', '1.5', '12s', 'nope', '999999999999999999999999999999999999999'].map(value => [name, value]))
  function rootSnapshot(base = root): Record<string, string | null> {
    return Object.fromEntries(readdirSync(base, { withFileTypes: true }).flatMap(entry => {
      const path = join(base, entry.name)
      return entry.isDirectory() ? [[entry.name + '/', null], ...Object.entries(rootSnapshot(path)).map(([name, value]) => [entry.name + '/' + name, value])]
        : [[entry.name, readFileSync(path, 'utf8')]]
    }))
  }

  function failClockRead(source: 'uptime' | 'stat', options: {
    context?: 'cleanup' | 'live-phase'
    stopCaller?: 'budget' | 'watch_phase' | 'run_phase' | 'cleanup'
    afterKill?: boolean
    signalOnLivePhase?: boolean
    failures?: number
  } = {}) {
    const hook = join(scratch, 'fail-clock-read.sh')
    const path = source === 'uptime' ? '/proc/uptime' : '/proc/self/stat'
    // Fail only the selected file when read puts it on fd 0. Ordinary reads
    // (including os-release, pipeline output and parent group scans) stay real.
    // A scratch counter survives the fresh clock subshells; function ancestry
    // places the fault without depending on read counts elsewhere or timing.
    writeFileSync(hook, `
read() {
  if [[ $BASHPID != $$ && /proc/self/fd/0 -ef ${path} ]]; then
    local context=${options.context ?? 'any'} target=${options.stopCaller ?? 'any'} count=0 frame previous= stop_caller= cleaning=0
    # IFS is empty for the product's stat read, so inspect array elements,
    # not FUNCNAME[*] (which would concatenate names without separators).
    for frame in "\${FUNCNAME[@]}"; do
      if [[ $previous == stop_phase && -z $stop_caller ]]; then stop_caller=$frame; fi
      if [[ $frame == cleanup ]]; then cleaning=1; fi
      previous=$frame
    done
    # The existing heartbeat fixture proves a live descendant is ready before
    # this child-only boundary hook asks the helper to take its real TERM trap.
    if ((${options.signalOnLivePhase ? 1 : 0})) && [[ -n \${phase_pid-} && -e "$APT_TEST_DIR/grandchild-ready" && ! -e "$APT_TEST_DIR/signal-requested" ]]; then
      builtin printf requested > "$APT_TEST_DIR/signal-requested"
      builtin kill -TERM "$$"
    fi
    case $context in
      cleanup) ((cleaning)) || { builtin read "$@"; return $?; } ;;
      live-phase) [[ -n \${phase_pid-} ]] || { builtin read "$@"; return $?; } ;;
    esac
    [[ $target == any || $stop_caller == "$target" ]] || { builtin read "$@"; return $?; }
    if ((${options.afterKill ? 1 : 0})) && [[ ! -e "$APT_TEST_DIR/group-killed" ]]; then
      builtin read "$@"; return $?
    fi
    if [[ -e "$APT_TEST_DIR/clock-read-attempt" ]]; then
      builtin read -r count < "$APT_TEST_DIR/clock-read-attempt"
    fi
    count=$((count + 1))
    builtin printf '%s\\n' "$count" > "$APT_TEST_DIR/clock-read-attempt"
    if ((count <= ${options.failures ?? 2147483647})); then
      builtin printf 'read: read error: 0: Input/output error\\n' >&2
      return 1
    fi
  fi
  builtin read "$@"
}
kill() {
  # Observe cleanup's signal attempt before the runner's independent teardown.
  # Forward it unchanged; a recorded KILL is not proof of verified exit.
  if [[ $BASHPID == $$ && $# == 3 && $1 == -KILL && $2 == -- ]]; then
    builtin printf '%s\\n' "$3" > "$APT_TEST_DIR/group-killed"
    local frame
    for frame in "\${FUNCNAME[@]}"; do
      if [[ $frame == cleanup ]]; then
        builtin printf '%s %s %s\\n' "$1" "$2" "$3" >> "$APT_TEST_DIR/cleanup-group-kills"
        break
      fi
    done
  fi
  builtin kill "$@"
}
`)
    return { BASH_ENV: hook, CSCB_APT_MIRRORS: mirrors[0]! }
  }

  function expectPlainInstall(result: { code: number; output: string }) {
    expect(result.code, result.output).toBe(0)
    expect(result.output).not.toContain('result=invalid')
    expectAttempts(result.output, 1, mirrors.slice(0, 1))
    expect(calls().filter(call => call.kind !== 'timeout').map(call => call.phase)).toEqual(['update', 'configure', 'install', 'local'])
    expectPhaseArgv()
    expect(result.output).toContain(`CSCB-APT attempt=1 mirror=${mirrors[0]} result=success\n`)
  }

  test('unreadable /proc/uptime is never read and a plain install succeeds', () => {
    const result = run({}, { env: failClockRead('uptime') })
    expectPlainInstall(result)
    expect(existsSync(join(scratch, 'clock-read-attempt'))).toBe(false)
  }, CLOCK_CASE_BACKSTOP_MS)

  test('failed own /proc/self/stat clock read refuses before any scratch-root mutation', () => {
    const before = rootSnapshot()
    const result = run({}, { env: failClockRead('stat') })
    expect(result.code, result.output).toBe(2)
    expect(existsSync(join(scratch, 'clock-read-attempt'))).toBe(true)
    expect(result.output).toContain('read: read error: 0: Input/output error\n')
    expect(result.output).toContain('CSCB-APT result=invalid reason=clock-read-failed\n')
    expect(calls()).toEqual([])
    expect(rootSnapshot()).toEqual(before)
    expect(readFileSync(join(scratch, 'clock-read-attempt'), 'utf8')).toBe('1\n')
    expect(result.stderr.split('\n').filter(line => line.startsWith('CSCB-APT'))).toEqual([
      'CSCB-APT clock-read-failed step=stat-read status=11 attempts=1',
      'CSCB-APT result=invalid reason=clock-read-failed',
    ])
  }, CLOCK_CASE_BACKSTOP_MS)

  test('residual-descendant stop recovers from two failed post-KILL clock reads', async () => {
    // The existing activity can exit immediately while its stubborn heartbeat
    // remains in the group, driving run_phase's direct residual cleanup.
    const result = await timed({ update: [{ durationMs: 0, stubbornGrandchild: true }] }, {
      backstopMs: GROUP_CHILD_BACKSTOP_MS,
      env: failClockRead('stat', { stopCaller: 'run_phase', afterKill: true, failures: 2 }),
    })
    expectPlainInstall(result)
    expect(completedActivities()).toContain(aptCalls()[0]!.pid)
    expect(Number(readFileSync(join(scratch, 'clock-read-attempt'), 'utf8'))).toBeGreaterThan(2)
    expect(result.stderr.match(/read: read error/g)).toHaveLength(2)
    expect(result.output).not.toMatch(/result=(stalled|failed)/)
    const grandchild: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'grandchild-ready'), 'utf8'))
    const configure = calls().find(call => call.kind === 'dpkg')!
    expect(configure.livePids).not.toContain(grandchild.pid)
    expect(result.liveAtExit).toEqual([])
  }, GROUP_CASE_BACKSTOP_MS)

  test('signal-exit cleanup stop recovers from two failed post-KILL clock reads', async () => {
    const result = await timed({ update: [{ durationMs: 20000, stubbornGrandchild: true }] }, {
      backstopMs: GROUP_CHILD_BACKSTOP_MS,
      env: { ...failClockRead('stat', { stopCaller: 'cleanup', afterKill: true, signalOnLivePhase: true, failures: 2 }), CSCB_APT_STALL_SECONDS: '10' },
    })
    expect(result.code, result.output).toBe(143)
    expect(existsSync(join(scratch, 'signal-requested'))).toBe(true)
    expect(Number(readFileSync(join(scratch, 'clock-read-attempt'), 'utf8'))).toBeGreaterThan(2)
    expect(result.stderr.match(/read: read error/g)).toHaveLength(2)
    expect(result.output).not.toContain('clock-read-failed')
    expect(result.output).not.toMatch(/result=(success|exhausted)/)
    expect(aptCalls().map(call => call.phase)).toEqual(['update'])
    expect(result.liveAtExit).toEqual([])
  }, GROUP_CASE_BACKSTOP_MS)

  test.each(['success', 'exhaustion', 'budget'] as const)('cleanup preserves finished %s when clock reads would fail persistently', async outcome => {
    const result = await timed(outcome === 'success' ? {} : { update: outcome === 'budget' ? [{ durationMs: 3200, bytes: 8192 }] : [100] }, {
      env: { ...failClockRead('stat', { context: 'cleanup' }), ...stopEnv(outcome === 'budget' ? 'budget' : 'stall') },
    })
    expect(result.code, result.output).toBe(outcome === 'success' ? 0 : 1)
    if (outcome === 'success') expectPlainInstall(result)
    else if (outcome === 'exhaustion') expect(result.stderr).toBe('CSCB-APT result=exhausted attempts=1\n')
    else expect(result.stderr).toMatch(/^CSCB-APT result=exhausted reason=budget elapsed=\d+\n$/)
    expect(result.output).not.toContain('result=invalid')
    expect(existsSync(join(scratch, 'clock-read-attempt'))).toBe(false)
    expectAttempts(result.output, 1, mirrors.slice(0, 1))
    expect(result.liveAtExit).toEqual([])
  }, TIMED_CASE_BACKSTOP_MS)

  test('persistent live-phase clock failure refuses once and preserves that status through cleanup', async () => {
    const result = await timed({ update: [{ durationMs: 20000, stubbornGrandchild: true }] }, {
      env: { ...failClockRead('stat', { context: 'live-phase' }), CSCB_APT_STALL_SECONDS: '10' },
    })
    expect(result.code, result.output).toBe(2)
    expect(result.stderr.split('\n').filter(line => line.startsWith('CSCB-APT result='))).toEqual([
      'CSCB-APT result=invalid reason=clock-read-failed',
    ])
    expect(result.stderr).toContain('CSCB-APT clock-read-failed step=stat-read status=11 attempts=4\n')
    expect(Number(readFileSync(join(scratch, 'clock-read-attempt'), 'utf8'))).toBe(8)
    expect(aptCalls().map(call => call.phase)).toEqual(['update'])
    const kills = join(scratch, 'cleanup-group-kills')
    expect(existsSync(kills) ? readFileSync(kills, 'utf8') : '').toBe(`-KILL -- -${aptCalls()[0]!.pgid}\n`)
    expect(result.output).not.toContain('result=exhausted')
    expect(result.output).not.toContain('result=success')
  }, TIMED_CASE_BACKSTOP_MS)

  test.each(['closed', 'unreadable', 'null'] as const)('plain install succeeds with %s stdin', stdinMode => {
    const result = run({}, { stdinMode, env: { ...mirrorEnv(mirrors[0]!) } })
    expect(readFileSync(join(scratch, 'stdin-mode'), 'utf8')).toBe(`${stdinMode}\n`)
    const probeError = readFileSync(join(scratch, 'stdin-probe-error'), 'utf8')
    if (stdinMode === 'null') expect(probeError).toBe('')
    else expect(probeError).toMatch(stdinMode === 'closed' ? /Bad file descriptor/ : /Is a directory/)
    expectPlainInstall(result)
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each(invalidBounds)('rejects %s=%j before apt', (name, value) => {
    const before = rootSnapshot()
    const result = run({}, { backstopMs: CLOCK_CHILD_BACKSTOP_MS, env: { [name!]: value! } })
    expect(result.code, result.output).toBe(2)
    expect(calls()).toEqual([])
    expect(rootSnapshot()).toEqual(before)
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each(['CSCB_APT_STALL_SECONDS', 'CSCB_APT_STALL_BYTES'])('%s accepts the maximum bound 2147483647', name => {
    const result = run({}, { env: stallBoundEnv(name, '2147483647') })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 1)
    expectPhaseArgv()
  }, CLOCK_CASE_BACKSTOP_MS)

  test.each(['CSCB_APT_STALL_SECONDS', 'CSCB_APT_STALL_BYTES'])('%s rejects 2147483648 before any mutation', name => {
    const before = rootSnapshot()
    const result = run({}, { env: stallBoundEnv(name, '2147483648') })
    expect(result.code, result.output).toBe(2)
    expect(result.output).toBe('CSCB-APT result=invalid reason=invalid-bound\n')
    expect(calls()).toEqual([])
    expect(rootSnapshot()).toEqual(before)
  }, CLOCK_CASE_BACKSTOP_MS)

  test('rejects a non-Ubuntu os-release before apt', () => {
    writeFileSync(join(root, 'etc/os-release'), 'ID=debian\nVERSION_CODENAME=bookworm\n')
    const result = run()
    expect(result.code, result.output).toBe(2)
    expect(calls()).toEqual([])
  }, CLOCK_CASE_BACKSTOP_MS)
})
