import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import ts from 'typescript'
import { hostSafeChildEnv } from './test-helpers/host-safe-env.ts'
import type { LiveSample } from './fixtures/apt-failover/live-progress.ts'

const helper = resolve(import.meta.dir, '../docker/ubuntu-apt-install.sh')
// One shipped helper function, from its `name() {` line through the first
// later line that is exactly `}`, so fixtures use the real definition.
function helperFunction(name: string) {
  const lines = readFileSync(helper, 'utf8').split('\n')
  const start = lines.indexOf(`${name}() {`)
  const end = start < 0 ? -1 : lines.indexOf('}', start + 1)
  if (end < 0) throw new Error(`missing helper function: ${name}`)
  return { line: start + 1, text: lines.slice(start, end + 1).join('\n') }
}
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
  live?: LiveSample[]
  gate?: string
  stdout?: string
  stderr?: string
  ready?: string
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
  rawArgv: string[]
  statusFd: boolean
  statusTarget: string | null
  locale: string | null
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

// The controlled reserve case configures a 12 s product total. Its child
// backstop still covers that total plus 5 s TERM grace and 5 s verification;
// the case leaves another 2 s for output, assertions and teardown.
const RESERVE_CHILD_BACKSTOP_MS = 22_000
const RESERVE_CASE_BACKSTOP_MS = RESERVE_CHILD_BACKSTOP_MS + 2_000

// Ordinary run() cases measured up to 0.83 s unloaded. Their production
// 540 s total still needs TERM grace and exit verification, then 2 s for
// output/assertions/teardown. Invalid totals retain this production floor.
const CLOCK_CHILD_BACKSTOP_MS = Number(bounds.CSCB_APT_TOTAL_SECONDS) * 1_000 + TIMED_TERM_GRACE_MS + TIMED_EXIT_VERIFICATION_MS
const CLOCK_CASE_BACKSTOP_MS = CLOCK_CHILD_BACKSTOP_MS + 2_000
const CLOCK_TWO_RUN_CASE_BACKSTOP_MS = CLOCK_CHILD_BACKSTOP_MS * 2 + 2_000

// Each stale-read row is one bash launch whose scan reads at most five fixture
// entries: about 8 ms on a development host. This limit only ends a hung
// child, well inside Bun's default 5 s case timeout.
const STALE_READ_CHILD_MS = 3_000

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
  type Scope = Map<string, { value: ts.Expression; scope: Scope; owner: ts.FunctionDeclaration; declaration: ts.ParameterDeclaration | ts.VariableDeclaration; immutable: boolean }>
  const scenarioKeys = ['order', 'code', 'residual', 'missing', 'diagnostic', 'boundary', 'signal', 'eventFault', 'poisonClockAfterStop', 'fastCap', 'realExit', 'exitOwnership']
  function bindings(fn: ts.FunctionDeclaration, call: ts.CallExpression, caller: Scope = new Map()): Scope {
    const scope: Scope = new Map()
    fn.parameters.forEach((parameter, index) => {
      if (!ts.isIdentifier(parameter.name)) throw new Error('unsupported fixture parameter')
      const value = call.arguments[index] ?? parameter.initializer
      if (value) scope.set(parameter.name.text, { value, scope: call.arguments[index] ? caller : scope, owner: fn, declaration: parameter, immutable: true })
    })
    for (const statement of fn.body!.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) scope.set(declaration.name.text,
          { value: declaration.initializer, scope, owner: fn, declaration, immutable: !!(statement.declarationList.flags & ts.NodeFlags.Const) })
      }
    }
    return scope
  }
  function bound(name: string, scope: Scope, envBinding = false) {
    const entry = scope.get(name)
    if (!entry?.immutable) throw new Error(`unresolved or mutable fixture binding: ${name}`)
    let mutated = false
    let unsupported = false
    function writes(node: ts.Node) {
      if (ts.isIdentifier(node) && node.text === name) {
        const parent = node.parent
        if ((ts.isPropertyAssignment(parent) || ts.isPropertyAccessExpression(parent)) && parent.name === node) return
        if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)
          || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent))
          && parent.name === node && node !== entry!.declaration.name) throw new Error(`shadowed fixture binding: ${name}`)
        if ((envBinding || name === 'scenario') && node !== entry!.declaration.name) {
          // Only the plain-object reads/composition used by these fixtures
          // are supported. Containers, aliases and closures can hide writes.
          let use: ts.Node = node
          while (ts.isConditionalExpression(use.parent) && (use.parent.whenTrue === use || use.parent.whenFalse === use)) use = use.parent
          const reader = use.parent
          const readParent = reader.parent
          const valueRead = ts.isBinaryExpression(readParent) || ts.isConditionalExpression(readParent) || ts.isTemplateSpan(readParent)
            || ts.isVariableDeclaration(readParent) || ts.isReturnStatement(readParent) || ts.isPropertyAssignment(readParent)
            || ts.isPrefixUnaryExpression(readParent) && readParent.operator === ts.SyntaxKind.ExclamationToken
            || ts.isCallExpression(readParent) && readParent.arguments.includes(reader as ts.Expression)
          if (!(name !== 'scenario' && ts.isReturnStatement(reader) && reader.expression === use
            || name !== 'scenario' && ts.isSpreadAssignment(reader) && reader.expression === node && ts.isObjectLiteralExpression(reader.parent)
            || ts.isPropertyAccessExpression(reader) && reader.expression === node && valueRead
              && (name === 'scenario' ? scenarioKeys : ['BASH_ENV', 'TMPDIR']).includes(reader.name.text)
            || ts.isCallExpression(reader) && reader.arguments[0] === node && ts.isIdentifier(reader.expression)
              && reader.expression.text === (name === 'scenario' ? 'observeWaits' : 'observeExitOwnership'))) unsupported = true
          for (let ancestor: ts.Node = node.parent; ancestor !== entry!.owner.body; ancestor = ancestor.parent) {
            if (ts.isFunctionLike(ancestor) && name !== 'scenario') unsupported = true
          }
        }
      }
      // Do not infer immutability through an alias or an arbitrary mutator.
      if (ts.isIdentifier(node) && node.text === name
        && (ts.isVariableDeclaration(node.parent) && node.parent.initializer === node
          || ts.isCallExpression(node.parent) && node.parent.arguments.includes(node)
            && (!ts.isIdentifier(node.parent.expression) || !fixtures.has(node.parent.expression.text)))) mutated = true
      if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
        && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        || (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node))
          && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) {
        let target: ts.Node = ts.isBinaryExpression(node) ? node.left : node.operand
        while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) target = target.expression
        if (ts.isIdentifier(target) && target.text === name) mutated = true
      }
      ts.forEachChild(node, writes)
    }
    writes(entry.owner.body!)
    if (mutated) throw new Error(`mutated fixture binding: ${name}`)
    if (unsupported) throw new Error(`unsupported fixture reference: ${name}`)
    return entry
  }
  function fastCap(node: ts.Expression, scope: Scope): boolean {
    if (!ts.isPropertyAccessExpression(node) || node.getText(source) !== 'scenario.fastCap') throw new Error('unresolved helper condition')
    const scenario = bound('scenario', scope).value
    if (!ts.isObjectLiteralExpression(scenario)) throw new Error('unresolved observedPhase scenario')
    let value = false
    for (const property of scenario.properties) {
      if (!(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
        || ts.isComputedPropertyName(property.name) || !scenarioKeys.includes(propertyKey(property.name)!)) throw new Error('unresolved observedPhase scenario property')
      if (propertyKey(property.name) !== 'fastCap') continue
      if (!ts.isPropertyAssignment(property) || ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(property.initializer.kind)) throw new Error('unresolved fastCap')
      value = property.initializer.kind === ts.SyntaxKind.TrueKeyword
    }
    return value
  }
  const constants = new Map<string, ts.Expression>()
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) constants.set(declaration.name.text, declaration.initializer)
    }
  }
  function number(node: ts.Node | undefined, resolving = new Set<string>(), scope: Scope = new Map()): number {
    if (!node) throw new Error('missing explicit case timeout or budget')
    let value: number
    if (ts.isNumericLiteral(node) || ts.isStringLiteral(node)) value = Number(node.text)
    else if (ts.isIdentifier(node) && !resolving.has(node.text)) {
      const entry = scope.has(node.text) ? bound(node.text, scope) : undefined
      value = number(entry?.value ?? constants.get(node.text), new Set([...resolving, node.text]), entry?.scope)
    } else if (ts.isCallExpression(node) && node.expression.getText(source) === 'Number'
      && node.arguments[0]?.getText(source) === 'bounds.CSCB_APT_TOTAL_SECONDS') value = Number(bounds.CSCB_APT_TOTAL_SECONDS)
    else if (ts.isConditionalExpression(node)) value = number(fastCap(node.condition, scope) ? node.whenTrue : node.whenFalse, resolving, scope)
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) value = number(node.left, resolving, scope) + number(node.right, resolving, scope)
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) value = number(node.left, resolving, scope) * number(node.right, resolving, scope)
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
  const localNames = new Set<string>()
  let observed: ts.FunctionDeclaration | undefined
  function findFixtures(node: ts.Node) {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) localNames.add(node.name.text)
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'observedPhase') {
      if (observed) throw new Error('duplicate observedPhase helper')
      observed = node
    }
    if (ts.isFunctionDeclaration(node) && node.name && ['controlledWindow', 'controlledPhases', 'failClockRead', 'mirrorEnv', 'bashEnv', 'stopEnv', 'stallBoundEnv',
      'livePhases', 'controlledProgressWindow', 'observeExitOwnership', 'observeWaits'].includes(node.name.text)) {
      if (fixtures.has(node.name.text)) throw new Error('duplicate env fixture')
      fixtures.set(node.name.text, node)
    }
    ts.forEachChild(node, findFixtures)
  }
  findFixtures(source)
  function literalValues(node: ts.Expression, scope: Scope = new Map()): string[] {
    if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return [node.text]
    if (ts.isConditionalExpression(node)) {
      if (node.condition.getText(source) === 'scenario.fastCap') return literalValues(fastCap(node.condition, scope) ? node.whenTrue : node.whenFalse, scope)
      return [...literalValues(node.whenTrue, scope), ...literalValues(node.whenFalse, scope)]
    }
    throw new Error(`unsupported env value: ${node.getText(source)}`)
  }
  function environment(node: ts.Expression, fixtureReturn = false, capped = false, scope: Scope = new Map(), resolving = new Set<ts.Node>()): (string | undefined)[] {
    if (resolving.has(node)) throw new Error('cyclic env fixture')
    resolving = new Set([...resolving, node])
    if (ts.isParenthesizedExpression(node)) return environment(node.expression, fixtureReturn, capped, scope, resolving)
    if (fixtureReturn && ts.isIdentifier(node)) {
      const entry = bound(node.text, scope, true)
      return environment(entry.value, true, capped, entry.scope, resolving)
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = fixtures.get(node.expression.text)
      if (!fn?.body) throw new Error('unsupported env factory')
      if (localNames.has(node.expression.text)) throw new Error('shadowed env fixture binding')
      const returns: ts.Expression[] = []
      function returned(child: ts.Node) {
        if (ts.isFunctionLike(child)) return
        if (ts.isReturnStatement(child)) {
          // Top-level if/else returns (stopEnv) are unioned. Other scopes
          // require lexical/data-flow analysis, which this audit refuses.
          for (let parent = child.parent; parent !== fn!.body; parent = parent.parent) {
            if (!ts.isIfStatement(parent)) throw new Error('nested fixture return')
          }
          if (child.expression) returns.push(child.expression)
        }
        ts.forEachChild(child, returned)
      }
      returned(fn.body)
      const fixtureScope = bindings(fn, node, scope)
      // observeWaits receives the same object whose fastCap selects the
      // caller's budget; its non-env fields must not conceal a mutation.
      if (fixtureScope.has('scenario')) bound('scenario', fixtureScope)
      if (returns.length) return returns.flatMap(value => environment(value, true, capped, fixtureScope, resolving))
    }
    if (ts.isConditionalExpression(node)) return [...environment(node.whenTrue, fixtureReturn, capped, scope, resolving), ...environment(node.whenFalse, fixtureReturn, capped, scope, resolving)]
    if (!ts.isObjectLiteralExpression(node)) throw new Error(`unsupported env shape: ${node.getText(source)}`)
    let result: (string | undefined)[] = [undefined]
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property) && (fixtureReturn || ts.isCallExpression(property.expression) || ts.isParenthesizedExpression(property.expression))) {
        const spread = environment(property.expression, fixtureReturn, capped, scope, resolving)
        result = result.flatMap(previous => spread.map(value => value ?? previous))
        continue
      }
      if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name) || !propertyKey(property.name)) {
        if (!fixtureReturn && ts.isPropertyAssignment(property) && ts.isComputedPropertyName(property.name)) {
          // Unknown keys require the production floor. For unknown values,
          // require an explicit child cap: run() either uses it or throws
          // before spawning, so no binding/generator interpretation is needed.
          if (capped) result.push('540')
          else result.push('540', ...literalValues(property.initializer, scope))
          continue
        }
        throw new Error(`unsupported env property: ${property.getText(source)}`)
      }
      const key = propertyKey(property.name)
      if (key === '__proto__') throw new Error('unsupported env prototype')
      if (key === 'CSCB_APT_TOTAL_SECONDS') result = literalValues(property.initializer, scope)
      else if (!fixtureReturn) literalValues(property.initializer, scope)
    }
    return result
  }
  function childBudget(call: ts.CallExpression, scope: Scope = new Map()) {
    const kind = call.expression.getText(source)
    const floor = kind === 'run' ? CLOCK_CHILD_BACKSTOP_MS : TIMED_CHILD_BACKSTOP_MS
    const candidates: (string | number)[] = []
    const options = call.arguments[1]
    if (options && !ts.isObjectLiteralExpression(options)) throw new Error(`unresolved options: ${options.getText(source)}`)
    let explicit: number | undefined
    if (options && ts.isObjectLiteralExpression(options)) {
      for (const property of options.properties) {
        if (ts.isShorthandPropertyAssignment(property) && property.name.text === 'backstopMs') {
          explicit = number(property.name, new Set(), scope)
          continue
        }
        if (ts.isShorthandPropertyAssignment(property) && ['args', 'defaults', 'stallDefaults', 'stdinMode'].includes(property.name.text)) continue
        if (!ts.isPropertyAssignment(property)) throw new Error(`unresolved option: ${property.getText(source)}`)
        if (!propertyKey(property.name)) throw new Error(`unresolved option key: ${property.getText(source)}`)
        if (propertyKey(property.name) === 'backstopMs') explicit = number(property.initializer, new Set(), scope)
        if (propertyKey(property.name) === 'env') candidates.push(...environment(property.initializer, scope.size > 0, explicit !== undefined, scope).map(value =>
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
  const observedCalls: ts.CallExpression[] = []
  const unsupportedObservedReferences: ts.Node[] = []
  function inventory(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['run', 'timed'].includes(node.expression.text)) calls.push(node)
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'observedPhase') observedCalls.push(node)
    if (ts.isIdentifier(node) && node.text === 'observedPhase' && node !== observed?.name
      && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) unsupportedObservedReferences.push(node)
    ts.forEachChild(node, inventory)
  }
  inventory(source)
  const failures = unsupportedObservedReferences.map(node => `unsupported observedPhase reference at line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`)
  const cases = new Map<ts.CallExpression, { call: ts.CallExpression; invocation: ts.CallExpression; scope: Scope }[]>()
  const shared = calls.filter(call => {
    let parent: ts.Node | undefined = call.parent
    while (parent && !ts.isFunctionLike(parent)) parent = parent.parent
    return parent === observed
  })
  // Expand this one shared runner at every registered caller. Its actual
  // timed() remains in the independent inventory and is accounted only if
  // every invocation's scenario, budget and case trailer can be resolved.
  const sharedAccounted = new Set<ts.CallExpression>()
  let sharedFailed = unsupportedObservedReferences.length > 0
  for (const call of [...calls.filter(call => !shared.includes(call)), ...observedCalls]) {
    let callback: ts.Node | undefined = call.parent
    while (callback && !ts.isFunctionLike(callback)) callback = callback.parent
    const owner = callback?.parent
    if (!callback || !owner || !ts.isCallExpression(owner) || owner.arguments[1] !== callback
      || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || !registration(owner.expression)) {
      failures.push(`unrecognized case/callback for ${call.getText(source)}`)
      if (observedCalls.includes(call)) sharedFailed = true
      continue
    }
    const group = cases.get(owner) ?? []
    if (observedCalls.includes(call)) {
      if (!observed?.body || shared.length !== 1 || shared[0]!.expression.getText(source) !== 'timed') {
        failures.push('unsupported observedPhase runner')
        sharedFailed = true
        continue
      }
      group.push({ call: shared[0]!, invocation: call, scope: bindings(observed, call) })
    } else group.push({ call, invocation: call, scope: new Map() })
    cases.set(owner, group)
  }
  const accounted = new Set<ts.CallExpression>()
  for (const [owner, ownedCalls] of cases) {
    try {
      const budget = ownedCalls.reduce((sum, entry) => sum + childBudget(entry.call, entry.scope)
        * repetitions(entry.invocation, owner.arguments[1]!) * (entry.call === entry.invocation ? 1 : repetitions(entry.call, observed!)), 0)
      if (!Number.isFinite(budget) || budget <= 0) throw new Error('unresolved combined budget')
      if (!(number(owner.arguments[2]) > budget)) throw new Error(`case timeout must exceed ${budget} ms`)
      ownedCalls.forEach(entry => (entry.call === entry.invocation ? accounted : sharedAccounted).add(entry.call))
    } catch (error) {
      if (ownedCalls.some(entry => entry.call !== entry.invocation)) sharedFailed = true
      failures.push(`${owner.arguments[0]?.getText(source)}: ${(error as Error).message}`)
    }
  }
  if (!sharedFailed) sharedAccounted.forEach(call => accounted.add(call))
  for (const call of calls) {
    if (!accounted.has(call)) failures.push(`unaudited ${call.getText(source)} at line ${source.getLineAndCharacterOfPosition(call.getStart(source)).line + 1}`)
  }
  if (!calls.length) failures.push('no direct run()/timed() calls found')
  return { failures, calls: calls.length, auditedCalls: accounted.size, cases: cases.size }
}

test('every run()/timed() case timeout exceeds its child backstops', () => {
  const result = auditCaseTimeouts(readFileSync(import.meta.path, 'utf8'))
  expect(result.failures).toEqual([])
  expect(result.calls).toBe(81)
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
    expect(result.calls).toBe(81)
    expect(result.failures.length).toBeGreaterThan(0)
    expect(result.auditedCalls).toBeLessThan(result.calls)
    if (mutation !== 'unknown registration') expect(result.failures.join('\n')).toContain('first mirror success')
  },
)

test.each([
  'livePhases return', 'controlledProgressWindow return', 'observeWaits conditional return',
  'observeExitOwnership forwarded total', 'unknown forwarded total', 'mutated fixture binding',
  'mutable fixture binding', 'aliased fixture binding', 'escaped fixture binding',
  'block-local fixture return', 'nested fixture declaration', 'array fixture escape', 'object fixture escape', 'prototype fixture return', 'method fixture escape',
  'scenario array escape', 'scenario factory escape', 'scenario closure escape',
  'scenario method escape', 'scenario prototype', 'scenario getter',
  'conditional spread', 'observedPhase missing timeout', 'observedPhase fastCap timeout',
  'observedPhase unknown fastCap', 'observedPhase unresolved backstop', 'observedPhase unknown caller',
  'observedPhase inner loop', 'observedPhase alias', 'shadowed fixture factory',
])('case-timeout audit rejects %s merged sensitivity control', mutation => {
  let changed = readFileSync(import.meta.path, 'utf8')
  const original = changed
  function edit(select: (node: ts.Node) => boolean, change: (text: string) => string) {
    const source = ts.createSourceFile('control.ts', changed, ts.ScriptTarget.Latest, true)
    let target: ts.Node | undefined
    function find(node: ts.Node) {
      if (select(node)) target = node
      ts.forEachChild(node, find)
    }
    find(source)
    if (!target) throw new Error(`missing merged sensitivity target: ${mutation}`)
    const replacement = change(target.getText(source))
    expect(replacement).not.toBe(target.getText(source))
    changed = changed.slice(0, target.getStart(source)) + replacement + changed.slice(target.end)
  }
  const fixture = (name: string, change: (text: string) => string) => edit(
    node => ts.isFunctionDeclaration(node) && node.name?.text === name, change)
  const first = (expression: string) => edit(node => ts.isCallExpression(node) && !!node.arguments[0]
    && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'first mirror success stops immediately and leaves its sources/config in place',
  text => text.replace('run()', `run({}, { env: ${expression} })`))
  let expected = 'case timeout must exceed 610000 ms'
  if (mutation === 'livePhases return' || mutation === 'controlledProgressWindow return') {
    const name = mutation.split(' ')[0]!
    fixture(name, text => text.replace('return env', "return { ...env, CSCB_APT_TOTAL_SECONDS: '600' }"))
    first(name === 'livePhases' ? 'livePhases()' : "controlledProgressWindow([], 'update')")
  }
  if (mutation === 'observeWaits conditional return') {
    fixture('observeWaits', text => text.replace('const env = { BASH_ENV:', "const env = { CSCB_APT_TOTAL_SECONDS: '600', BASH_ENV:"))
    first("observeWaits({ order: 'phase-first' })")
  }
  if (mutation === 'observeExitOwnership forwarded total') first("observeExitOwnership({ CSCB_APT_TOTAL_SECONDS: '600' })")
  if (mutation === 'unknown forwarded total') {
    first('observeExitOwnership({ CSCB_APT_TOTAL_SECONDS: unknownTotal })')
    expected = 'unsupported env value: unknownTotal'
  }
  if (mutation === 'mutated fixture binding') {
    fixture('livePhases', text => text.replace('return env', "env.CSCB_APT_TOTAL_SECONDS = '600'; return env"))
    first('livePhases()')
    expected = 'mutated fixture binding: env'
  }
  if (['mutable fixture binding', 'aliased fixture binding', 'escaped fixture binding'].includes(mutation)) {
    fixture('livePhases', text => mutation === 'mutable fixture binding' ? text.replace('const env =', 'let env =')
      : text.replace('return env', mutation === 'aliased fixture binding' ? 'const alias = env; return env' : 'unknownMutator(env); return env'))
    first('livePhases()')
    expected = mutation === 'mutable fixture binding' ? 'unresolved or mutable fixture binding: env' : 'mutated fixture binding: env'
  }
  if (['block-local fixture return', 'nested fixture declaration', 'array fixture escape', 'object fixture escape', 'prototype fixture return'].includes(mutation)) {
    const replacement = mutation === 'block-local fixture return' ? "{ const env = { CSCB_APT_TOTAL_SECONDS: '600' }; return env }"
      : mutation === 'nested fixture declaration' ? "{ const env = {}; } return env"
        : mutation === 'array fixture escape' ? "const refs = [env]; Object.assign(refs[0], { CSCB_APT_TOTAL_SECONDS: '600' }); return env"
          : mutation === 'object fixture escape' ? "const box = { env }; Object.assign(box.env, { CSCB_APT_TOTAL_SECONDS: '600' }); return env"
            : "return { __proto__: { CSCB_APT_TOTAL_SECONDS: '600' }, ...env }"
    fixture('livePhases', text => text.replace('return env', replacement))
    first('livePhases()')
    expected = mutation === 'block-local fixture return' ? 'nested fixture return'
      : mutation === 'nested fixture declaration' ? 'shadowed fixture binding: env'
        : mutation === 'prototype fixture return' ? 'unsupported env prototype' : 'unsupported fixture reference: env'
  }
  if (mutation === 'method fixture escape') {
    fixture('livePhases', text => text.replace('return env', 'env.BASH_ENV(); return env'))
    first('livePhases()')
    expected = 'unsupported fixture reference: env'
  }
  if (['scenario array escape', 'scenario factory escape', 'scenario method escape', 'scenario closure escape'].includes(mutation)) {
    fixture(mutation === 'scenario array escape' ? 'observedPhase' : 'observeWaits', text => text.replace('{\n',
      mutation === 'scenario method escape' ? "{\n    const refs = [scenario.valueOf()]; Object.assign(refs[0], { fastCap: true });\n"
        : mutation === 'scenario closure escape' ? "{\n    const get = () => { return scenario }; Object.assign(get(), { fastCap: true });\n"
        : "{\n    const refs = [scenario]; Object.assign(refs[0], { fastCap: true });\n"))
    expected = 'unsupported fixture reference: scenario'
  }
  if (mutation === 'scenario prototype' || mutation === 'scenario getter') {
    edit(node => ts.isCallExpression(node) && !!node.arguments[0] && ts.isStringLiteral(node.arguments[0])
      && node.arguments[0].text.startsWith('b.zj9 phase-first completion'), text => text.replace("order: 'phase-first', code, residual: true",
      mutation === 'scenario prototype' ? "order: 'phase-first', code, residual: true, __proto__: { fastCap: true }"
        : "get order() { this.fastCap = true; return 'phase-first' }, code, residual: true"))
    expected = 'unresolved observedPhase scenario property'
  }
  if (mutation === 'conditional spread') first("{ ...(unknownCondition ? { CSCB_APT_TOTAL_SECONDS: '600' } : {}) }")
  if (mutation === 'observedPhase missing timeout') {
    edit(node => ts.isCallExpression(node) && !!node.arguments[0] && ts.isStringLiteral(node.arguments[0])
      && node.arguments[0].text.startsWith('b.zj9 phase-first completion'), text => text.replace(', GROUP_CASE_BACKSTOP_MS)', ')'))
    expected = 'missing explicit case timeout or budget'
  }
  if (mutation === 'observedPhase fastCap timeout' || mutation === 'observedPhase unknown fastCap') {
    edit(node => ts.isCallExpression(node) && !!node.arguments[0] && ts.isStringLiteral(node.arguments[0])
      && node.arguments[0].text === 'b.zj9 a real KILL status at a hard cap is reported as timeout 124 and rotates normally',
    text => mutation === 'observedPhase fastCap timeout'
      ? text.replace('TIMED_PRODUCTION_CASE_BACKSTOP_MS', 'GROUP_CASE_BACKSTOP_MS')
      : text.replace('fastCap: true', 'fastCap: unknownFastCap'))
    expected = mutation === 'observedPhase fastCap timeout' ? 'case timeout must exceed 550000 ms' : 'unresolved fastCap'
  }
  if (mutation === 'observedPhase unresolved backstop') {
    fixture('observedPhase', text => text.replace("scenario.fastCap ? TIMED_PRODUCTION_CHILD_BACKSTOP_MS : GROUP_CHILD_BACKSTOP_MS", 'unknownBackstop'))
    expected = 'missing explicit case timeout or budget'
  }
  if (mutation === 'observedPhase unknown caller') {
    edit(node => ts.isCallExpression(node) && !!node.arguments[0] && ts.isStringLiteral(node.arguments[0])
      && node.arguments[0].text.startsWith('b.zj9 phase-first completion'), text => text.replace('test.each(', 'unknownRegistration.each('))
    expected = 'unrecognized case/callback for observedPhase('
  }
  if (mutation === 'observedPhase inner loop') {
    fixture('observedPhase', text => text.replace('const work = timed(', 'for (let repeat = 0; repeat < 2; repeat++) { const work = timed(')
      .replace('.finally(() => { finished = true })', '.finally(() => { finished = true }) }'))
    expected = 'case timeout must exceed 140000 ms'
  }
  if (mutation === 'observedPhase alias') {
    edit(node => ts.isCallExpression(node) && !!node.arguments[0] && ts.isStringLiteral(node.arguments[0])
      && node.arguments[0].text.startsWith('b.zj9 phase-first completion'),
    text => text.replace('const result = await observedPhase(', 'const runner = observedPhase; const result = await runner('))
    expected = 'unsupported observedPhase reference'
  }
  if (mutation === 'shadowed fixture factory') {
    first('livePhases()')
    edit(node => ts.isCallExpression(node) && !!node.arguments[0] && ts.isStringLiteral(node.arguments[0])
      && node.arguments[0].text === 'first mirror success stops immediately and leaves its sources/config in place',
    text => text.replace('const result = run(', 'const livePhases = unknownFactory; const result = run('))
    expected = 'shadowed env fixture binding'
  }
  expect(changed).not.toBe(original)
  const result = auditCaseTimeouts(changed)
  expect(result.calls).toBe(81)
  expect(result.failures.join('\n')).toContain(expected)
  expect(result.auditedCalls).toBeLessThan(result.calls)
})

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
import { appendFileSync, existsSync, fstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostSafeChildEnv } from '${resolve(import.meta.dir, 'test-helpers/host-safe-env.ts')}'
import { liveActivity } from '${resolve(import.meta.dir, 'fixtures/apt-failover/live-progress.ts')}'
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
  process.on('SIGTERM', () => appendFileSync(join(dir, 'grandchild-terms.jsonl'), JSON.stringify({ pid: process.pid, at: Date.now() }) + '\n'))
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
      : [[name, entry.name === 'live-growth' ? '<' + statSync(join(base, entry.name)).size + ' bytes>' : readFileSync(join(base, entry.name), 'utf8')]]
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
const rawArgv = [...argv]
let statusFd = false
let statusTarget = null
if (argv.includes('APT::Status-Fd=3')) {
  try { statusFd = fstatSync(3).isFile(); statusTarget = readlinkSync('/proc/self/fd/3') } catch {}
}
// Old command-contract assertions still check every non-status argument.
const commandArgv = argv.filter((arg, i) => arg !== 'APT::Status-Fd=3' && !(arg === '-o' && argv[i + 1] === 'APT::Status-Fd=3'))
appendFileSync(log, JSON.stringify({ kind, phase, argv: commandArgv, rawArgv, statusFd, statusTarget,
  locale: process.env.LC_ALL ?? null, sources, mirrorList, at: Date.now(), ...owned,
  stallOverrides: { seconds: process.env.CSCB_APT_STALL_SECONDS ?? null, bytes: process.env.CSCB_APT_STALL_BYTES ?? null },
  interrupted, livePids, config: files(join(root, 'etc/apt/apt.conf.d')), lists: files(join(root, 'var/lib/apt/lists')),
  archives: files(join(root, 'var/cache/apt/archives')) }) + '\n')
const index = previous.filter(call => call.kind === kind && call.phase === phase).length
if (kind === 'timeout') process.exit(0)
const step = plan[kind === 'curl' ? 'curl' : phase]?.[index] ?? 0
let simulatedTimeout = false
if (typeof step === 'object') {
  if (step.stdout) process.stdout.write(step.stdout)
  if (step.stderr) process.stderr.write(step.stderr)
  if (step.gate) {
    writeFileSync(join(dir, step.gate + '-ready'), JSON.stringify(owned))
    while (!existsSync(join(dir, step.gate + '-release'))) await Bun.sleep(1)
  }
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
  if (step.ready) writeFileSync(join(dir, step.ready), JSON.stringify(owned))
  if (step.live) await liveActivity(dir, root, phase, process.pid, step.live, statusFd)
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
    for (const tool of ['bash', 'sh', 'setsid', 'sleep', 'getconf', 'cat', 'mkdir', 'mktemp', 'rm', 'find', 'sed', 'grep', 'date', 'awk', 'tr', 'head', 'tail', 'dd', 'wc', 'cut', 'mv', 'cp', 'touch', 'basename', 'dirname']) {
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

  function controlledWindow(samples: { time: string; bytes: number; release?: boolean; stopTime?: string; completed?: { path: string; text: string } }[], growthPhase?: 'update' | 'install' | 'setup') {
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
    writeFileSync(join(scratch, 'window-sample.mjs'), `const growthPhase = ${JSON.stringify(growthPhase ?? null)}\n` + String.raw`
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
  let growth = join(archives, 'controlled-growth')
  if (growthPhase) {
    const command = readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
      .filter(call => call.kind !== 'timeout' && call.phase === growthPhase).at(-1)
    if (!command) throw new Error('controlled command has not recorded its identity')
    const tree = growthPhase === 'install' ? 'var/cache/apt/archives/partial' : 'var/lib/apt/lists/partial'
    growth = join(process.env.CSCB_APT_ROOT, tree, 'progress-' + command.pid)
  }
  mkdirSync(dirname(growth), { recursive: true })
  writeFileSync(growth, Buffer.alloc(sample.bytes, 'x'))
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

  function controlledProgressWindow(samples: Parameters<typeof controlledWindow>[0], phase: 'update' | 'install' | 'setup') {
    const env = controlledWindow(samples, phase)
    // These schedules own the product deadlines. Keep real GNU timeout and
    // its requested-argv record, with both independent wall timers disabled.
    const timeoutPath = join(bin, 'timeout')
    writeFileSync(timeoutPath, readFileSync(timeoutPath, 'utf8').replace(
      `exec "${Bun.which('timeout')!}" "$@"`,
      `exec "${Bun.which('timeout')!}" -k 0s 0s "\${@:4}"`))
    return env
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
    // the live-clock grace cases separately exercise real TERM/KILL signals.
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

  function livePhases(cleanupClock = true) {
    const env = controlledPhases()
    // Frozen virtual time does not make the real timeout fire. At a hard
    // virtual edge emulate only its TERM; its actual argv remains binding.
    writeFileSync(env.BASH_ENV, readFileSync(env.BASH_ENV, 'utf8') + String.raw`
read() {
  if [[ $BASHPID != $$ && /proc/self/fd/0 -ef /proc/self/stat ]]; then
    local stamp
    builtin read -r stamp < "$APT_TEST_DIR/phase-clock"
    if [[ $(command builtin caller 1) == *' stop_phase '* && ! -e "$APT_TEST_DIR/hard-term-$phase_pid" ]] && ((now >= phase_deadline)); then
      builtin printf sent > "$APT_TEST_DIR/hard-term-$phase_pid"
      builtin kill -TERM -- "-$phase_pid" 2>/dev/null || :
    fi
    read_controlled_clock "$stamp" "$@"
  else
    builtin read "$@"
  fi
}
`)
    if (cleanupClock) {
      writeFileSync(env.BASH_ENV, readFileSync(env.BASH_ENV, 'utf8')
        + readFileSync(resolve(import.meta.dir, 'fixtures/apt-failover/live-cleanup-clock.sh'), 'utf8'))
    }
    const find = Bun.which('find')!, sleep = Bun.which('sleep')!
    rmSync(join(bin, 'find'))
    writeFileSync(join(bin, 'find'), `#!${join(bin, 'bash')}\n"${process.execPath}" "${resolve(import.meta.dir, 'fixtures/apt-failover/live-progress.ts')}" || exit $?\nexec "${find}" "$@"\n`, { mode: 0o700 })
    rmSync(join(bin, 'sleep'))
    writeFileSync(join(bin, 'sleep'), `#!${join(bin, 'bash')}\nif [[ $1 == 1 ]]; then exec "${sleep}" 0.01; fi\nexec "${sleep}" "$@"\n`, { mode: 0o700 })
    return env
  }

  function acquisition(seconds: number, options: { estimate?: number; status?: (elapsed: number, fraction: number) => string; complete?: boolean; bytesPerSecond?: number } = {}): Activity {
    const samples: LiveSample[] = []
    for (let elapsed = 0; ; elapsed = Math.min(seconds, elapsed + 15)) {
      const fraction = Math.min(0.99, elapsed / (options.estimate ?? seconds))
      // APT's one-item percentage is 80% byte progress until completion;
      // the final 20% comes from completed items. No English stdout is needed.
      const status = options.status?.(elapsed, fraction) ?? `dlstatus:1:${(80 * fraction).toFixed(4)}:Retrieving file 1 of 1\n`
      samples.push({ elapsed, bytes: Math.round(elapsed * (options.bytesPerSecond ?? 16384)), status,
        ...(elapsed === seconds && options.complete !== false ? { complete: true } : {}) })
      if (elapsed === seconds) break
    }
    return { durationMs: 0, live: samples }
  }

  function liveTrace(): ({ pid: number; phase: string } & LiveSample)[] {
    const path = join(scratch, 'live-trace.jsonl')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
  }

  function expectExtension(output: string, phase: string) {
    const lines = output.split('\n').filter(line => line.includes(`phase=${phase} result=share-extended`))
    expect(lines, output).toHaveLength(1)
    expect(lines[0]).toMatch(new RegExp(`^CSCB-APT attempt=1 phase=${phase} result=share-extended source=apt-status eta=\\d+\\.\\d{2} remaining=\\d+\\.\\d{2}$`))
    const [, eta, remaining] = /eta=([\d.]+) remaining=([\d.]+)/.exec(lines[0]!)!
    expect(Number(eta)).toBeGreaterThan(0)
    expect(Number(eta)).toBeLessThanOrEqual(Number(remaining))
  }

  interface ExitTrace { kind: string; pid: number; rootPid: number; status: number; dir: string; existed: boolean }

  function exitTrace(): ExitTrace[] {
    const path = join(scratch, 'exit-ownership-trace')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => {
      const [kind, pid, rootPid, status, dir, existed] = line.split('\t')
      return { kind: kind!, pid: Number(pid), rootPid: Number(rootPid), status: Number(status), dir: dir!, existed: existed === 'yes' }
    }) : []
  }

  function observeExitOwnership(env: Record<string, string> = {}, child: '' | 'tick' | 'update' | 'configure' = '') {
    const definitionLine = (name: string) => String(helperFunction(name).line)
    const hook = join(scratch, 'exit-ownership.sh')
    writeFileSync(hook, (env.BASH_ENV ? readFileSync(env.BASH_ENV, 'utf8') : '') + '\n'
      + readFileSync(resolve(import.meta.dir, 'fixtures/apt-failover/exit-ownership.sh'), 'utf8'))
    const statusRoot = env.TMPDIR ?? join(scratch, 'exit-status')
    mkdirSync(statusRoot, { recursive: true })
    return { ...env, BASH_ENV: hook, TMPDIR: statusRoot, TW_EXIT_CHILD: child,
      TW_EXIT_CLEANUP_LINE: definitionLine('cleanup'), TW_EXIT_FILES_LINE: definitionLine('cleanup_status_files'),
      TW_EXIT_WAITS: 'yes', TW_EXIT_SLEEP: Bun.which('sleep')!, TW_EXIT_SETSID: Bun.which('setsid')! }
  }

  function expectOwnedExit(status: number, cleanupCalls = 1) {
    const trace = exitTrace()
    expect(trace.filter(row => row.pid !== row.rootPid), JSON.stringify(trace)).toEqual([])
    const cleanups = trace.filter(row => row.kind === 'cleanup')
    expect(cleanups, JSON.stringify(trace)).toHaveLength(cleanupCalls)
    for (const entry of cleanups) {
      expect(entry.status, JSON.stringify(trace)).toBe(status)
      expect(entry.existed, JSON.stringify(trace)).toBe(true)
    }
    const resources = trace.filter(row => row.kind === 'cleanup_status_files')
    expect(resources, JSON.stringify(trace)).toHaveLength(1)
    expect(resources[0]!.existed, JSON.stringify(trace)).toBe(true)
    expect(resources[0]!.dir).not.toBe('-')
    if (cleanupCalls) expect(resources[0]!.dir).toBe(cleanups[0]!.dir)
    expect(existsSync(resources[0]!.dir)).toBe(false)
    expectNoRewait()
  }

  function expectStdoutTerminal(stdout: string, terminal?: string, message = stdout) {
    const terminals = stdout.split('\n').filter(line => /^CSCB-APT .*result=(?:success|exhausted|invalid)(?: |$)/.test(line))
    expect(terminals, message).toEqual(terminal ? [terminal] : [])
    if (terminal) expect(stdout.endsWith(terminal + '\n'), message).toBe(true)
  }

  test.each(['tick', 'update', 'configure'] as const)(
    'b.zj9 inherited EXIT in a forked %s child leaves cleanup to the parent', async child => {
      let finished = false
      const work = timed(child === 'tick' ? { update: [{ durationMs: 0, gate: 'ownership-phase' }] } : {}, {
        env: { ...observeExitOwnership({}, child), CSCB_APT_TOTAL_SECONDS: '60', CSCB_APT_STALL_SECONDS: '30' },
        backstopMs: GROUP_CHILD_BACKSTOP_MS,
      }).finally(() => { finished = true })
      const release = (async () => {
        if (child !== 'tick') return
        const until = performance.now() + GROUP_CHILD_BACKSTOP_MS - 1_000
        while (!finished && performance.now() < until) {
          const path = join(scratch, 'exit-child-ready')
          if (existsSync(path)) {
            const [, hostPid, start] = readFileSync(path, 'utf8').trim().split('\t')
            const state = processState(Number(hostPid))
            if (!state || state.start !== start || state.state === 'Z') {
              // The child has finished its EXIT action while the real phase
              // is still gated. Only now let the parent's update complete.
              writeFileSync(join(scratch, 'ownership-phase-release'), 'release')
              return
            }
          }
          await Bun.sleep(1)
        }
        if (finished) return // Preserve the actual old-helper ownership failure.
        cleanup()
        throw new Error('EXIT fixture child did not finish before its readiness budget')
      })()
      let result: Awaited<ReturnType<typeof timed>>
      try { result = (await Promise.all([work, release]))[0] }
      finally { await Promise.allSettled([work, release]) }
      expect(existsSync(join(scratch, 'exit-child-ready')), result.output).toBe(true)
      const [pid, , , rootPid, dir] = readFileSync(join(scratch, 'exit-child-ready'), 'utf8').trim().split('\t')
      expect(Number(pid)).not.toBe(Number(rootPid))
      expect(readFileSync(join(scratch, 'exit-child-action'), 'utf8')).toMatch(/^trap -- '.+' EXIT\n$/)
      if (child !== 'tick') expect(readFileSync(join(scratch, 'exit-child-fd'), 'utf8')).toBe(child === 'update' ? 'status\n' : 'statusless\n')
      // The old helper concretely fails here: its real child entered cleanup.
      expect(exitTrace().filter(row => row.pid !== row.rootPid), JSON.stringify({ trace: exitTrace(), code: result.code, stdout: result.stdout, stderr: result.stderr })).toEqual([])
      expect(existsSync(join(scratch, 'exit-child-group-signals')), result.output).toBe(false)
      expectOwnedExit(0)
      expect(exitTrace().find(row => row.kind === 'cleanup')!.dir).toBe(dir!)
      expect(result.code, result.output).toBe(0)
      expect(result.stderr).toBe('')
      expectStdoutTerminal(result.stdout, `CSCB-APT attempt=${child === 'tick' ? 1 : 2} mirror=${mirrors[child === 'tick' ? 0 : 1]} result=success`)
      expect(result.liveAtExit, result.output).toEqual([])
      if (child !== 'tick') expect(result.stdout).toContain(`CSCB-APT attempt=1 phase=${child} result=failed exit=100\n`)
    }, GROUP_CASE_BACKSTOP_MS)

  type WaitOrder = 'phase-first' | 'tick-first' | 'before-registration' | 'sampling' | 'stop'
  interface WaitScenario {
    order: WaitOrder
    code?: number
    missing?: 'event' | 'pid' | 'stop'
    diagnostic?: boolean
    signal?: 'TERM' | 'INT'
    boundary?: 'event-publication' | 'pid-publication' | 'blocked-event' | 'cancel-tick' | 'tick-publication'
    residual?: boolean
    eventFault?: 'unexpected' | 'empty'
    poisonClockAfterStop?: boolean
    fastCap?: boolean
    realExit?: 'kill-refusal' | 'kill-signal' | 'term-signal' | 'tick-signal'
    exitOwnership?: boolean
  }

  interface WaitRecord { kind: string; pid: number; rc: number }

  function waitRecords(): WaitRecord[] {
    const path = join(scratch, 'wait-ledger')
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => {
      const [kind, pid, rc] = line.split('\t')
      return { kind: kind!, pid: Number(pid), rc: Number(rc) }
    }) : []
  }

  // The observer delegates to Bash's real builtin in the helper's shell.
  // Its locals deliberately cannot shadow the variable named by wait -p:
  // Bash assigns it dynamically in the caller, including unsetting it when
  // no event is selected. Only the status/diagnostic fault rows alter a result.
  function observeWaits(scenario: WaitScenario) {
    if (!scenario.realExit) pinClockTicks()
    writeFileSync(join(scratch, 'wait-clock'), '100.00\n')
    const hook = join(scratch, 'wait-observer.sh')
    writeFileSync(hook, controlledClockRead + readFileSync(resolve(import.meta.dir, 'fixtures/apt-failover/wait-observer.sh'), 'utf8'))
    const sleep = Bun.which('sleep')!
    if (!scenario.realExit) {
      rmSync(join(bin, 'sleep'))
      writeFileSync(join(bin, 'sleep'), `#!${join(bin, 'bash')}\n` + String.raw`
if [[ $1 == 1 && ! -e "$APT_TEST_DIR/wait-tick-started" ]]; then
  tw_register
  builtin printf started > "$APT_TEST_DIR/wait-tick-started"
  tw_gate wait-tick-release
  exit 0
fi
` + `exec "${sleep}" "$@"\n`, { mode: 0o700 })
    }
    const env = { BASH_ENV: hook, TW_ORDER: scenario.order, TW_MISSING: scenario.missing ?? '',
      TW_DIAGNOSTIC: scenario.diagnostic ? 'yes' : '', TW_BOUNDARY: scenario.boundary ?? '', TW_SIGNAL: scenario.signal ?? '',
      TW_EVENT_FAULT: scenario.eventFault ?? '', TW_POISON_AFTER_STOP: scenario.poisonClockAfterStop ? 'yes' : '',
      TW_FAST_CAP: scenario.fastCap ? 'yes' : '', TW_REAL_EXIT: scenario.realExit ?? '', TW_REAL_SLEEP: sleep }
    return scenario.exitOwnership ? observeExitOwnership(env) : env
  }

  async function observedPhase(scenario: WaitScenario) {
    const env = observeWaits(scenario)
    let finished = false
    // timed() requires a backstop covering the effective total; the fast-cap
    // row runs at the 540 s production total.
    const backstopMs = scenario.fastCap ? TIMED_PRODUCTION_CHILD_BACKSTOP_MS : GROUP_CHILD_BACKSTOP_MS
    const work = timed({ update: [{ durationMs: 0, gate: 'wait-phase', code: scenario.code ?? 0,
      stdout: 'phase stdout sentinel\n', stderr: 'phase stderr sentinel\n', stubbornGrandchild: scenario.residual }] }, {
      env: { ...env, CSCB_APT_TOTAL_SECONDS: scenario.fastCap ? '540' : '60', CSCB_APT_STALL_SECONDS: '30',
        ...(scenario.order === 'stop' ? { CSCB_APT_UPDATE_SECONDS: scenario.fastCap ? '10' : '1' } : {}) },
      backstopMs,
    }).finally(() => { finished = true })
    const drive = (async () => {
      // Share the child's allowance, leaving 1 s for an abort before its
      // backstop and the existing case margin for output/finally cleanup.
      const until = performance.now() + backstopMs - 1_000
      const ready = scenario.boundary === 'cancel-tick' ? 'wait-cancel-ready' : 'wait-event-ready'
      let eventReleased = false
      let unmet = 'event wait record'
      while (!finished && performance.now() < until) {
        if (!eventReleased) {
          unmet = 'event wait record (wait-event-ready)'
          if (existsSync(join(scratch, 'wait-event-ready'))) {
            unmet = 'command record (wait-phase-ready)'
            if (existsSync(join(scratch, 'wait-phase-ready'))) {
              const [pid, hostPid] = readFileSync(join(scratch, 'wait-event-ready'), 'utf8').trim().split('\t').map(Number)
              let blocked = false
              unmet = 'wchan=do_wait (event wait)'
              try { blocked = readFileSync(`/proc/${hostPid}/wchan`, 'utf8').trim() === 'do_wait' } catch {}
              // Both children are file-gated. do_wait after the observer's marker
              // therefore identifies the real builtin wait, not a timed guess.
              if (blocked) {
                if (scenario.boundary === 'blocked-event') {
                  writeFileSync(join(scratch, 'wait-signal-boundary'), ready)
                  process.kill(pid!, `SIG${scenario.signal}` as NodeJS.Signals)
                  return
                }
                const release = ['tick-first', 'sampling', 'before-registration', 'stop'].includes(scenario.order)
                  ? 'wait-tick-release' : 'wait-phase-release'
                writeFileSync(join(scratch, release), 'release')
                eventReleased = true
              }
            }
          }
        }
        if (eventReleased && scenario.boundary === 'cancel-tick') {
          unmet = `tick cancellation record (${ready})`
          if (existsSync(join(scratch, ready))) {
            const [pid, hostPid] = readFileSync(join(scratch, ready), 'utf8').trim().split('\t').map(Number)
            let blocked = false
            unmet = 'wchan=do_wait (tick cancellation)'
            try { blocked = readFileSync(`/proc/${hostPid}/wchan`, 'utf8').trim() === 'do_wait' } catch {}
            if (blocked) {
              writeFileSync(join(scratch, 'wait-signal-boundary'), ready)
              process.kill(pid!, `SIG${scenario.signal}` as NodeJS.Signals)
              return
            }
          }
        }
        if (eventReleased && scenario.boundary !== 'cancel-tick') return
        await Bun.sleep(1)
      }
      cleanup()
      throw new Error(`wait fixture did not reach ${ready}: unmet ${unmet}; ${finished ? 'helper finished' : 'readiness budget expired'}`)
    })()
    try {
      return (await Promise.all([work, drive]))[0]
    } finally {
      // timed() owns the independent child timeout and process cleanup. Never
      // leave a controller running against a later case's scratch directory.
      await Promise.allSettled([work, drive])
    }
  }

  function expectSingleCollection() {
    const target = Number(readFileSync(join(scratch, 'wait-target'), 'utf8'))
    const ledger = waitRecords()
    const selected = ledger.filter(row => row.kind === 'consumed' && row.pid === target)
    expect(selected, JSON.stringify(ledger)).toHaveLength(1)
    return selected[0]!.rc
  }

  function expectNoRewait() {
    const consumed = new Set<number>()
    const duplicates: number[] = []
    for (const row of waitRecords()) {
      if (row.kind === 'pid-enter' && consumed.has(row.pid)) duplicates.push(row.pid)
      if (row.kind === 'consumed') consumed.add(row.pid)
    }
    expect(duplicates, JSON.stringify(waitRecords())).toEqual([])
  }

  function expectWaitInvalid(result: Awaited<ReturnType<typeof timed>>) {
    expect(result.liveAtExit, result.output).toEqual([])
    expect(result.output).not.toMatch(/CSCB-APT (?:switch |attempt=2 |.*result=(?:success|exhausted)|.*result=failed exit=127)/)
    expect(result.stderr).toBe('phase stderr sentinel\nCSCB-APT result=invalid reason=phase-wait-failed\n')
    expect(result.code, result.output).toBe(2)
    expect(aptCalls().map(call => call.phase)).toEqual(['update'])
    expectStdoutTerminal(result.stdout)
  }

  test.each([0, 100])('b.zj9 phase-first completion %i is authoritative and consumed once', async code => {
    const result = await observedPhase({ order: 'phase-first', code, residual: true })
    expect(result.liveAtExit, result.output).toEqual([])
    expect(result.code, result.output).toBe(0)
    expect(result.output).toContain('phase stdout sentinel\n')
    expect(result.stderr).toBe('phase stderr sentinel\n')
    const updates = aptCalls().filter(call => call.phase === 'update')
    expect(updates.map(call => mirrorOrder(call)[0])).toEqual(code ? mirrors.slice(0, 2) : mirrors.slice(0, 1))
    expect(result.output.includes('phase=update result=failed exit=100')).toBe(code === 100)
    expect(expectSingleCollection()).toBe(code)
    expectNoRewait()
  }, GROUP_CASE_BACKSTOP_MS)

  test.each(['tick-first', 'before-registration', 'sampling'] as const)(
    'b.zj9 %s completion preserves phase status 0 with one collection', async order => {
      const result = await observedPhase({ order })
      expect(result.code, result.output).toBe(0)
      expect(result.liveAtExit, result.output).toEqual([])
      expect(result.stderr).toBe('phase stderr sentinel\n')
      expect(aptCalls().filter(call => call.phase === 'update').map(call => mirrorOrder(call)[0])).toEqual(mirrors.slice(0, 1))
      if (order === 'before-registration') expect(existsSync(join(scratch, 'wait-before-registration'))).toBe(true)
      if (order === 'sampling') expect(existsSync(join(scratch, 'wait-sampled'))).toBe(true)
      expect(existsSync(join(scratch, 'wait-tick-selected'))).toBe(true)
      expect(expectSingleCollection()).toBe(0)
      expectNoRewait()
    }, GROUP_CASE_BACKSTOP_MS)

  test.each(['before-registration', 'sampling'] as const)(
    'b.zj9 %s completion preserves phase status 100 and ordinary mirror rotation', async order => {
      const result = await observedPhase({ order, code: 100 })
      expect(result.code, result.output).toBe(0)
      expect(result.liveAtExit, result.output).toEqual([])
      expect(result.output).toContain('phase=update result=failed exit=100\n')
      expect(aptCalls().filter(call => call.phase === 'update').map(call => mirrorOrder(call)[0])).toEqual(mirrors.slice(0, 2))
      expect(expectSingleCollection()).toBe(100)
      expectNoRewait()
    }, GROUP_CASE_BACKSTOP_MS)

  test.each(['update', 'install', 'configure', 'local', 'setup'] as const)(
    'b.zj9 real %s command exit 127 refuses before any later phase or mirror', async phase => {
      const plan: Plan = phase === 'setup' ? { setupExit: [127] } : { [phase]: [127] }
      const result = await timed(plan, { args: phase === 'setup' ? ['nodesource-20'] : undefined })
      expect(result.liveAtExit, result.output).toEqual([])
      const commandPhases = calls().filter(call => call.kind !== 'timeout').map(call => call.phase)
      const expected = phase === 'setup' ? ['configure', 'setup'] : phase === 'update' ? ['update']
        : phase === 'configure' ? ['update', 'configure'] : phase === 'install' ? ['update', 'configure', 'install']
          : ['update', 'configure', 'install', 'local']
      expect(commandPhases, result.output).toEqual(expected)
      expect(result.output).not.toMatch(/result=(?:success|exhausted)|result=failed exit=127|CSCB-APT switch /)
      expect(result.stderr).toBe('CSCB-APT result=invalid reason=phase-wait-failed\n')
      expect(result.code, result.output).toBe(2)
    }, TIMED_CASE_BACKSTOP_MS)

  test.each([
    ['event', 'phase-first'], ['pid', 'before-registration'], ['stop', 'stop'],
  ] as const)('b.zj9 injected missing phase status on %s collection refuses and stops writers', async (missing, order) => {
    const result = await observedPhase({ order, missing, exitOwnership: true })
    expect(waitRecords().some(row => row.kind === `injected-${missing}`), JSON.stringify(waitRecords())).toBe(true)
    expectWaitInvalid(result)
    expectOwnedExit(2)
  }, GROUP_CASE_BACKSTOP_MS)

  test.each(['before-registration', 'sampling'] as const)(
    'b.zj9 injected supervising wait diagnostic on %s is withheld while phase streams and terminal line survive', async order => {
      const result = await observedPhase({ order, diagnostic: true, code: 100 })
      expect(result.code, result.output).toBe(0)
      expect(result.liveAtExit, result.output).toEqual([])
      expect(result.stdout).toContain('phase stdout sentinel\n')
      expect(result.stdout).toContain('phase=update result=failed exit=100\n')
      expect(result.stdout).toContain(`CSCB-APT attempt=2 mirror=${mirrors[1]} result=success\n`)
      expect(existsSync(join(scratch, order === 'sampling' ? 'wait-sampled' : 'wait-tick-selected'))).toBe(true)
      expect(result.stderr).toBe('phase stderr sentinel\n')
    }, GROUP_CASE_BACKSTOP_MS)

  test('b.zj9 injected wait diagnostic suppression preserves the invalid refusal after a requested stop', async () => {
    const result = await observedPhase({ order: 'stop', missing: 'stop', diagnostic: true })
    expect(result.stdout).toContain('phase stdout sentinel\n')
    expect(existsSync(join(scratch, 'wait-stop-requested'))).toBe(true)
    expectWaitInvalid(result)
  }, GROUP_CASE_BACKSTOP_MS)

  test.each(['unexpected', 'empty'] as const)(
    'b.zj9 injected %s event identity refuses while the phase is still alive', async eventFault => {
      const result = await observedPhase({ order: 'tick-first', eventFault })
      const ledger = waitRecords()
      expect(ledger.filter(row => row.kind === `injected-${eventFault}-event`), JSON.stringify(ledger)).toHaveLength(1)
      expect(ledger.filter(row => row.kind === 'phase-alive-at-injection')).toHaveLength(1)
      expect(result.stdout).toContain('phase stdout sentinel\n')
      expectWaitInvalid(result)
      expectNoRewait()
    }, GROUP_CASE_BACKSTOP_MS)

  test('b.zj9 injected post-stop status refusal does not reopen an already verified group clock', async () => {
    const result = await observedPhase({ order: 'stop', missing: 'stop', poisonClockAfterStop: true })
    expect(existsSync(join(scratch, 'wait-clock-poisoned'))).toBe(true)
    expect(waitRecords().filter(row => row.kind === 'clock-after-verified-stop'), JSON.stringify(waitRecords())).toEqual([])
    expectWaitInvalid(result)
  }, GROUP_CASE_BACKSTOP_MS)

  test('b.zj9 a real KILL status at a hard cap is reported as timeout 124 and rotates normally', async () => {
    // Advance virtual time past a ten-second cap plus its grace while both
    // children are gated. The real timeout's ten-second timer stays armed and
    // is not ordered after that transition: the readiness loop and the
    // production child backstop only bound how long the case waits. A host
    // stall past ten seconds lets the real timer fire first, which fails the
    // single 137 collection below rather than passing it.
    const result = await observedPhase({ order: 'stop', fastCap: true })
    expect(result.liveAtExit, result.output).toEqual([])
    expect(result.code, result.output).toBe(0)
    expect(result.stderr).toBe('phase stderr sentinel\n')
    expect(expectSingleCollection()).toBe(137)
    expect(result.stdout).toContain('CSCB-APT attempt=1 phase=update result=failed exit=124\n')
    expect(result.stdout).not.toContain('result=failed exit=137')
    expect(aptCalls().filter(call => call.phase === 'update').map(call => mirrorOrder(call)[0])).toEqual(mirrors.slice(0, 2))
    expectNoRewait()
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each((['TERM', 'INT'] as const).flatMap(signal =>
    (['event-publication', 'pid-publication', 'blocked-event', 'cancel-tick', 'tick-publication'] as const).map(boundary => [signal, boundary] as const)))(
    'b.zj9 %s at %s preserves signal exit and stops the real group without rewaiting a consumed status', async (signal, boundary) => {
      const result = await observedPhase({ order: boundary === 'pid-publication' ? 'before-registration' : 'phase-first', signal, boundary, residual: true, exitOwnership: true })
      expect(result.liveAtExit, result.output).toEqual([])
      expect(result.code, result.output).toBe(signal === 'TERM' ? 143 : 130)
      expect(result.stderr).toBe('phase stderr sentinel\n')
      expect(result.output).not.toMatch(/result=(?:invalid|failed|success|exhausted)|CSCB-APT switch /)
      expect(aptCalls().map(call => call.phase)).toEqual(['update'])
      if (boundary === 'blocked-event' || boundary === 'cancel-tick') expect(existsSync(join(scratch, 'wait-signal-boundary'))).toBe(true)
      if (boundary === 'blocked-event') {
        const target = Number(readFileSync(join(scratch, 'wait-target'), 'utf8'))
        expect(waitRecords().filter(row => row.kind === 'pid-enter' && row.pid === target), JSON.stringify(waitRecords())).toEqual([])
      }
      if (boundary === 'tick-publication') {
        expect(waitRecords().some(row => row.kind === 'exit-tick-signal'), JSON.stringify(waitRecords())).toBe(true)
      }
      expectNoRewait()
      expectStdoutTerminal(result.stdout)
      expectOwnedExit(signal === 'TERM' ? 143 : 130)
    }, GROUP_CASE_BACKSTOP_MS)

  test.each(['kill-refusal', 'kill-signal', 'term-signal', 'tick-signal'] as const)(
    'b.zj9 B1 real %s EXIT leaves no Bash job notice on stderr', async realExit => {
      const stubborn = realExit.startsWith('kill-')
      let finished = false
      const work = timed({ update: [{ durationMs: 20000, stubbornGrandchild: stubborn, ready: 'exit-command-ready',
        stdout: 'phase stdout sentinel\n', stderr: 'phase stderr sentinel\n' }] }, {
        env: { ...observeWaits({ order: 'phase-first', realExit }), CSCB_APT_TOTAL_SECONDS: '60', CSCB_APT_STALL_SECONDS: '30' },
        backstopMs: GROUP_CHILD_BACKSTOP_MS,
      }).finally(() => { finished = true })
      const signal = (async () => {
        if (realExit !== 'tick-signal') return
        // Keep readiness inside the child's backstop, with 1 s to abort and
        // the existing case margin still available for output/teardown.
        const until = performance.now() + GROUP_CHILD_BACKSTOP_MS - 1_000
        let unmet = 'tick record'
        while (!finished && performance.now() < until) {
          try {
            unmet = 'tick record (exit-tick-ready)'
            const tick: { pid: number; hostPid: number; helperPid: number; phasePid: number } =
              JSON.parse(readFileSync(join(scratch, 'exit-tick-ready'), 'utf8'))
            unmet = 'command record (exit-command-ready)'
            const command: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'exit-command-ready'), 'utf8'))
            unmet = 'process identity'
            const parent = ownedProcesses().find(entry => entry.pid === tick.helperPid)
            const tickOwner = ownedProcesses().find(entry => entry.pid === tick.pid)
            // The tick has exec'd the real sleep, both children remain live,
            // and the real builtin wait is blocked. No wait wrapper/redirect
            // may surround EXIT in these diagnostic-scope cases.
            if (parent && tickOwner && command.pgid === tick.phasePid
              && processState(parent.hostPid)?.start === parent.start
              && processState(tick.hostPid)?.start === tickOwner.start
              && processState(command.hostPid)?.start === command.start) {
              unmet = 'comm=sleep'
              if (readFileSync(`/proc/${tick.hostPid}/comm`, 'utf8').trim() === 'sleep') {
                unmet = 'wchan=do_wait'
                if (readFileSync(`/proc/${parent.hostPid}/wchan`, 'utf8').trim() === 'do_wait') {
                  unmet = 'signal delivery'
                  writeFileSync(join(scratch, 'exit-requested'), String(tick.phasePid))
                  process.kill(parent.pid, 'SIGTERM')
                  return
                }
              }
            }
          } catch { /* Wait for complete readiness records or process state. */ }
          await Bun.sleep(1)
        }
        cleanup()
        throw new Error(`real EXIT fixture did not reach a blocked native wait: unmet ${unmet}; ${finished ? 'helper finished' : 'readiness budget expired'}`)
      })()
      let result: Awaited<ReturnType<typeof timed>>
      try {
        result = (await Promise.all([work, signal]))[0]
      } finally {
        await Promise.allSettled([work, signal])
      }
      expect(existsSync(join(scratch, 'exit-requested')), result.output).toBe(true)
      expect(result.liveAtExit, result.output).toEqual([])
      expect(result.code, result.output).toBe(realExit === 'kill-refusal' ? 2 : 143)
      expect(result.stdout).toContain('phase stdout sentinel\n')
      expect(aptCalls().map(call => call.phase)).toEqual(['update'])
      expect(result.stdout).not.toMatch(/result=(?:failed|success|exhausted)|CSCB-APT switch /)
      const signals = readFileSync(join(scratch, 'exit-group-signals'), 'utf8').trim().split('\n').map(line => {
        const [signal, at, pgid] = line.split('\t')
        return { signal, at: Number(at), pgid: Number(pgid) }
      })
      expect(signals[0]!.signal).toBe('-TERM')
      if (stubborn) {
        const killed = signals.find(entry => entry.signal === '-KILL')!
        expect(killed, JSON.stringify(signals)).toBeDefined()
        const graceStart = Number(readFileSync(join(scratch, 'exit-grace-clock'), 'utf8'))
        expect(killed.at - graceStart).toBeGreaterThanOrEqual(500)
        expect(existsSync(join(scratch, 'grandchild-ready'))).toBe(true)
        expect(readFileSync(join(scratch, 'grandchild-terms.jsonl'), 'utf8').trim().split('\n').length).toBeGreaterThan(0)
        expect(completedActivities()).toEqual([])
      } else {
        // stop_phase still tries KILL on an already-gone group. Its leader
        // must have exited on TERM before that attempt, not died from KILL.
        expect(readFileSync(join(scratch, 'exit-phase-before-kill'), 'utf8')).toBe('gone\n')
      }
      if (realExit === 'tick-signal') expect(existsSync(join(scratch, 'exit-tick-cancelled'))).toBe(true)
      expect(result.stderr).toBe('phase stderr sentinel\n'
        + (realExit === 'kill-refusal' ? 'CSCB-APT result=invalid reason=progress-read-failed\n' : ''))
    }, GROUP_CASE_BACKSTOP_MS)

  test.each([
    ['R1 two slowload mirrors', 2, [138, 220, 80], [78, 77, 50]],
    ['R3 three equal slowload mirrors', 3, [138, 220, 80], [138, 220, 80]],
    ['R4 install on two slow mirrors', 2, [0, 160, 200], [0, 160, 200]],
    ['R2 edge mirror alone', 1, [138, 220, 80], [138, 220, 80]],
    ['R2 archive mirror alone', 1, [78, 77, 50], [78, 77, 50]],
    ['R5 install on one slow mirror', 1, [0, 160, 200], [0, 160, 200]],
  ] as const)('b.ief %s builds with independent live phase durations', async (name, count, first, rest) => {
    const phases = Array.from({ length: count }, (_, index) => index === 0 ? first : rest)
    const result = await timed({
      curl: phases.map(([setup]) => acquisition(setup)),
      update: phases.map(([, update]) => acquisition(update)),
      install: phases.map(([, , install]) => acquisition(install)),
    }, { args: first[0] ? ['nodesource-20'] : undefined, stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240', ...mirrorEnv(mirrors.slice(0, count).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectAttempts(result.output, 1, mirrors.slice(0, count))
    expect(readFileSync(join(scratch, 'phase-clock'), 'utf8')).toBe((100 + first.reduce((a: number, b) => a + b, 0)).toFixed(2) + '\n')
    expect(liveTrace().filter(sample => sample.complete).map(sample => sample.phase))
      .toEqual(first[0] ? ['setup', 'update', 'install'] : ['update', 'install'])
    if (name.startsWith('R1') || name.startsWith('R3')) expectExtension(result.output, 'update')
    if (name.startsWith('R3') || name.startsWith('R4')) expectExtension(result.output, 'install')
    if (count === 1) expect(result.output).not.toContain('result=share-extended')
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each(['update', 'install'] as const)('b.ief progressing %s extends once in the same apt process', async phase => {
    const result = await timed({ [phase]: [acquisition(330)] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectExtension(result.output, phase)
    const commands = aptCalls().filter(call => call.phase === phase)
    expect(commands).toHaveLength(1)
    expect(commands[0]!.statusFd).toBe(true)
    expect(commands[0]!.locale).toBe('C')
    expect(commands[0]!.rawArgv).toContain('APT::Status-Fd=3')
    expect(commands[0]!.statusTarget).not.toBeNull()
    for (const tree of ['var/lib/apt/lists', 'var/cache/apt/archives']) {
      expect(commands[0]!.statusTarget!.startsWith(join(root, tree) + '/')).toBe(false)
    }
    const supervisors = calls().filter(call => call.kind === 'timeout' && call.argv.includes(phase) && !call.argv.includes('--no-download'))
    expect(supervisors).toHaveLength(1)
    expect(timeoutSeconds(supervisors[0]!)).toBe(499)
    expect(new Set(liveTrace().map(sample => sample.pid))).toEqual(new Set([commands[0]!.pid]))
    expect(completedActivities()).toContain(commands[0]!.pid)
    expect(result.output).not.toContain('CSCB-APT switch')
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief a 50 KiB/s mirror with an unfit ETA rotates at its share and retains reusable indexes', async () => {
    writeFileSync(join(root, 'etc/apt/sources.list.d/nodesource.list'), 'deb https://deb.nodesource.com/node_20.x nodistro main\n')
    const result = await timed({ update: [acquisition(330, { estimate: 1100, bytesPerSecond: 51200 }), 0], saveArchives: true }, {
      stallDefaults: true, env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) },
    })
    expect(result.code, result.output).toBe(0)
    expect(result.output).toContain(`next=${mirrors[1]} reason=share`)
    expect(result.output).not.toContain('result=share-extended')
    const updates = aptCalls().filter(call => call.phase === 'update')
    expect(updates).toHaveLength(2)
    expect(updates[0]!.lists).toEqual({})
    expect(updates[1]!.lists).toMatchObject({
      'mirror+file_index': 'retained mirror+file_index',
      'deb.nodesource.com_index': 'retained deb.nodesource.com_index',
      'partial/mirror+file_index': 'retained partial/mirror+file_index',
    })
    expect(updates[1]!.sources).toEqual(updates[0]!.sources)
    expect(updates[1]!.livePids).not.toContain(updates[0]!.pid)
    expect(liveTrace().at(-1)!.elapsed).toBe(270)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief download share retains completed and partial archives and indexes for strict refresh', async () => {
    const result = await timed({ install: [acquisition(330, { estimate: 1100 }), 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expect(result.output).toContain(`next=${mirrors[1]} reason=share`)
    const next = aptCalls().filter(call => call.phase === 'update')[1]!
    expect(next.argv).toEqual(['--error-on=any', 'update'])
    expect(next.lists).toHaveProperty('mirror+file_index', 'retained mirror+file_index')
    expect(next.lists).toHaveProperty('partial/mirror+file_index', 'retained partial/mirror+file_index')
    expect(next.archives).toMatchObject({ 'saved.deb': 'completed download', 'partial/saved.deb': 'partial download' })
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each([
    ['absent', () => ''],
    ['zero/discovery', () => 'dlstatus:1:0.0000:Retrieving file 1 of 1\n'],
    ['100 percent without exit', () => 'dlstatus:1:100.0000:Retrieving file 1 of 1\n'],
    ['repeated low', () => 'dlstatus:1:12.0000:Retrieving file 1 of 1\n'],
    ['cached high', () => 'dlstatus:1:79.9000:Retrieving file 1 of 1\n'],
    ['changing item total', (elapsed: number, fraction: number) => `dlstatus:1:${(80 * fraction).toFixed(4)}:Retrieving file 1 of ${elapsed % 30 ? 1 : 2}\n`],
    ['reset at share', (elapsed: number, fraction: number) => `dlstatus:1:${(elapsed >= 270 ? 1 : 80 * fraction).toFixed(4)}:Retrieving file 1 of 1\n`],
    ['malformed', () => 'dlstatus:bad:NaN:Retrieving file 1 of 1\n'],
    ['oversized', (_elapsed: number, fraction: number) => `dlstatus:1:${(80 * fraction).toFixed(4)}:Retrieving file 1 of 1 (` + 'x'.repeat(1100) + ')\n'],
    ['oversized number', () => 'dlstatus:1:999999999999999999999999999999:Retrieving file 1 of 1\n'],
    ['truncated', () => 'dlstatus:1:70.0000:Retrieving file 1 of 1'],
    ['unsupported item range', () => 'dlstatus:3:70.0000:Retrieving file 3 of 2\n'],
    ['shell text', () => 'dlstatus:1:$(touch "$APT_TEST_DIR/status-evaluated"):Retrieving file 1 of 1\n'],
  ] as const)('b.ief %s acquisition status never earns an extension', async (_name, status) => {
    const result = await timed({ update: [acquisition(330, { status }), 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expect(result.output).not.toContain('result=share-extended')
    expect(result.output).toContain('phase=update result=share-ended share=270.00 elapsed=270.00')
    expect(liveTrace().at(-1)!.elapsed).toBe(270)
    expect(completedActivities()).not.toContain(aptCalls()[0]!.pid)
    expect(result.liveAtExit).toEqual([])
    expect(existsSync(join(scratch, 'status-evaluated'))).toBe(false)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief complete status records split across writes still earn one extension', async () => {
    const status = (elapsed: number, fraction: number) => elapsed % 30 === 0
      ? `dlstatus:1:${(80 * fraction).toFixed(4)}` : ':Retrieving file 1 of 1\n'
    const result = await timed({ update: [acquisition(330, { status })] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectExtension(result.output, 'update')
    expect(aptCalls().filter(call => call.phase === 'update')).toHaveLength(1)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each(['stall', 'slowdown'] as const)('b.ief an extended acquisition later hitting %s remains bounded', async outcome => {
    const initial = acquisition(330).live!.filter(sample => sample.elapsed <= 270)
    const later = (outcome === 'stall' ? [285, 300, 315, 330, 345] : [300, 330, 360, 390, 420, 450, 480, 499, 510])
      .map(elapsed => ({ elapsed, bytes: outcome === 'stall' ? 270 * 16384 : elapsed * 16384,
        status: `dlstatus:1:${(outcome === 'stall' ? 65.4545 : 65.4545 + (elapsed - 270) / 1000).toFixed(4)}:Retrieving file 1 of 1\n` }))
    const result = await timed({ update: [{ durationMs: 0, live: [...initial, ...later] }, 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectExtension(result.output, 'update')
    expect(result.output).toContain(`next=${mirrors[1]} reason=${outcome === 'stall' ? 'stalled' : 'share'}`)
    // At 285 s, the 30 s window starts at 255: only (270 - 255) * 16384
    // = 245760 bytes of growth remain, below the unchanged 262144-byte floor.
    expect(liveTrace().at(-1)!.elapsed).toBe(outcome === 'stall' ? 285 : 499)
    expect(aptCalls().filter(call => call.phase === 'update')).toHaveLength(2)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each(['failed', 'stalled', 'explicit cap'] as const)('b.ief %s attempts clear completed and partial indexes before rotation', async outcome => {
    const live = acquisition(330).live!
    const step: Activity = outcome === 'failed' ? { durationMs: 0, live: live.slice(0, 5).map((sample, i) => ({ ...sample, complete: i === 4 })), code: 100 }
      : outcome === 'stalled' ? { durationMs: 0, live: live.map(sample => ({ ...sample, bytes: 0, complete: false })) }
        : { durationMs: 0, live }
    const result = await timed({ update: [step, 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')),
        ...(outcome === 'explicit cap' ? { CSCB_APT_UPDATE_SECONDS: '60' } : {}) } })
    expect(result.code, result.output).toBe(0)
    expect(aptCalls().filter(call => call.phase === 'update')[1]!.lists).toEqual({})
    expect(result.output).not.toContain('result=share-extended')
    expect(result.output).toContain(`next=${mirrors[1]} reason=${outcome === 'stalled' ? 'stalled' : 'failed'}`)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief failed strict refresh of retained indexes never installs and invalidates retention', async () => {
    const result = await timed({ update: [acquisition(210, { estimate: 1100 }), 100, 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540' } })
    expect(result.code, result.output).toBe(0)
    const updates = aptCalls().filter(call => call.phase === 'update')
    expect(updates.map(call => mirrorOrder(call)[0])).toEqual(mirrors)
    expect(updates[1]!.lists).toHaveProperty('mirror+file_index')
    expect(updates[1]!.lists).toHaveProperty('partial/mirror+file_index')
    expect(updates[1]!.argv).toEqual(['--error-on=any', 'update'])
    expect(updates[2]!.lists).toEqual({})
    expect(calls().filter(call => call.kind !== 'timeout' && mirrorOrder(call)[0] === mirrors[1]).map(call => call.phase)).toEqual(['update'])
    expect(aptCalls().filter(call => call.phase === 'install').map(call => mirrorOrder(call)[0])).toEqual([mirrors[2]!])
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each([['equal', 0], ['0.01 seconds beyond', 0.01]] as const)('b.ief ETA %s the hard edge uses centisecond admission', async (_name, excess) => {
    const result = await timed({ update: [acquisition(330, {
      status: elapsed => `dlstatus:1:${(80 * (1 - (499 + excess - elapsed) / 1000)).toFixed(4)}:Retrieving file 1 of 1\n`,
    }), 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    if (excess === 0) {
      expectExtension(result.output, 'update')
      expect(result.output).toContain('eta=229.00 remaining=229.00')
      expect(aptCalls().filter(call => call.phase === 'update')).toHaveLength(1)
    } else {
      expect(result.output).not.toContain('result=share-extended')
      expect(result.output).toContain(`next=${mirrors[1]} reason=share`)
      expect(liveTrace().at(-1)!.elapsed).toBe(270)
    }
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief setup has no whole-pipeline estimate despite nearly complete nested apt work', async () => {
    const result = await timed({ curl: [acquisition(330, { status: () => 'dlstatus:1:79.9999:Retrieving file 1 of 1\n' }), 0] }, {
      args: ['nodesource-20'], stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) },
    })
    expect(result.code, result.output).toBe(0)
    expect(result.output).not.toContain('result=share-extended')
    expect(result.output).toContain('phase=setup result=share-ended share=270.00 elapsed=270.00')
    expect(calls().filter(call => call.kind === 'curl')).toHaveLength(2)
    const samples = liveTrace().filter(sample => sample.phase === 'setup')
    expect(samples.map(sample => sample.elapsed)).toEqual(Array.from({ length: 19 }, (_, index) => index * 15))
    expect(new Set(samples.map(sample => sample.pid)).size).toBe(1)
    for (let index = 0; index < samples.length; index++) {
      expect(readFileSync(join(scratch, `live-request-${samples[index]!.pid}-${index}.ack`), 'utf8')).toBe('ack')
    }
    expect(completedActivities()).not.toContain(samples[0]!.pid)
    expect(result.liveAtExit, result.output).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief one-package 80/20 weighting admits an 80-second download inside a 90-second hard allowance', async () => {
    const result = await timed({ update: [acquisition(368)], install: [acquisition(80)] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540' } })
    expect(result.code, result.output).toBe(0)
    expectExtension(result.output, 'install')
    expectAttempts(result.output, 1)
    expect(readFileSync(join(scratch, 'phase-clock'), 'utf8')).toBe('548.00\n')
    expect(liveTrace().filter(sample => sample.complete).map(sample => sample.phase)).toEqual(['update', 'install'])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief a recent slowdown rejects an optimistic lifetime rate before extending', async () => {
    const result = await timed({ update: [acquisition(330, {
      status: elapsed => `dlstatus:1:${(80 * (Math.min(elapsed, 225) + Math.max(0, elapsed - 225) / 10) / 330).toFixed(4)}:Retrieving file 1 of 1\n`,
    }), 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expect(result.output).not.toContain('result=share-extended')
    expect(result.output).toContain(`next=${mirrors[1]} reason=share`)
    expect(liveTrace().at(-1)!.elapsed).toBe(270)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief completed-item credit cannot make an unfit two-item download look finishable', async () => {
    const result = await timed({ configure: [{ durationMs: 0, clockSeconds: 239 }], install: [acquisition(230, {
      status: (_elapsed, fraction) => `dlstatus:2:${(10 + 80 * fraction).toFixed(4)}:Retrieving file 2 of 2\n`,
    }), 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240' } })
    expect(result.code, result.output).toBe(0)
    expect(result.output).not.toContain('result=share-extended')
    expect(result.output).toContain('phase=install result=share-ended share=100.33 elapsed=105.00')
    expect(liveTrace().at(-1)!.elapsed).toBe(105)
    expect(aptCalls().filter(call => call.phase === 'install').map(call => mirrorOrder(call)[0])).toEqual(mirrors.slice(0, 2))
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each(['flood', 'item number rollback', 'stale observation'] as const)('b.ief coverage: %s cannot extend mixed or obsolete acquisition history', async fault => {
    const status = (elapsed: number, fraction: number) => {
      if (fault === 'stale observation' && elapsed > 225) return ''
      const item = fault === 'item number rollback' && elapsed < 270 ? 2 : 1
      const count = fault === 'item number rollback' ? 2 : 1
      const credit = item === 2 ? 10 : 0
      const record = `dlstatus:${item}:${(credit + 80 * fraction).toFixed(4)}:Retrieving file ${item} of ${count}\n`
      // At the soft edge, these histories would all predict completion in
      // the hard allowance if the specific flood/reset/freshness guard broke.
      return fault === 'flood' && elapsed === 270 ? record.repeat(65) : record
    }
    const result = await timed({ update: [acquisition(330, { status }), 0] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expect(result.output).not.toContain('result=share-extended')
    expect(result.output).toContain('phase=update result=share-ended share=270.00 elapsed=270.00')
    expect(result.output).toContain(`next=${mirrors[1]} reason=share`)
    expect(liveTrace().at(-1)!.elapsed).toBe(270)
    expect(completedActivities()).not.toContain(aptCalls()[0]!.pid)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief coverage: oversized line split before its newline permits a fresh later estimate', async () => {
    // The overlong record is valid except for its length. If admitted at 15 s,
    // its cached 0.531 byte fraction poisons the lifetime rate (ETA >229 s).
    // Discarding it yields a fresh baseline at 30 s, then ETA exactly 229 s
    // at the 270 s share. No fraction regression can hide the length mutation.
    const status = (elapsed: number) => elapsed === 0
      ? 'dlstatus:1:42.4800:Retrieving file 1 of 1 (' + 'x'.repeat(1100)
      : elapsed === 15 ? ')\n'
        : `dlstatus:1:${(80 * (0.531 + (elapsed - 30) / 1000)).toFixed(4)}:Retrieving file 1 of 1\n`
    const result = await timed({ update: [acquisition(330, { status })] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    expectExtension(result.output, 'update')
    expect(result.output).toContain('eta=229.00 remaining=229.00')
    expect(aptCalls().filter(call => call.phase === 'update')).toHaveLength(1)
    expect(liveTrace().at(-1)!.elapsed).toBe(330)
    expect(completedActivities()).toContain(aptCalls()[0]!.pid)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each(['single', 'last'] as const)('b.ief coverage: %s mirror has no soft extension and obeys the total hard limit', async population => {
    const activity = acquisition(600, { estimate: 330 })
    const configured = mirrors.slice(0, population === 'single' ? 1 : 2)
    const result = await timed({ update: population === 'single' ? [activity] : [100, activity] }, { stallDefaults: true,
      env: { ...livePhases(), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(configured.join(' ')) } })
    expect(result.code, result.output).toBe(1)
    expect(result.output).not.toContain('result=share-extended')
    expect(result.output).not.toContain('result=share-ended')
    expect(result.output).not.toContain('result=stalled')
    expect(result.stderr).toBe('CSCB-APT result=exhausted reason=budget elapsed=540\n')
    expect(liveTrace().at(-1)!.elapsed).toBe(540)
    const finalTimeout = calls().filter(call => call.kind === 'timeout' && call.argv.includes('update')).at(-1)!
    expect(timeoutSeconds(finalTimeout)).toBe(540)
    expect(aptCalls().filter(call => call.phase === 'update').map(call => mirrorOrder(call)[0])).toEqual(configured)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test.each(['success', 'failure', 'signal'] as const)('b.ief coverage: %s exit removes the private status directory', async outcome => {
    const statusRoot = join(scratch, 'status-tmp')
    mkdirSync(statusRoot)
    const env = livePhases()
    if (outcome === 'signal') {
      const readClock = 'builtin read -r stamp < "$APT_TEST_DIR/phase-clock"'
      writeFileSync(env.BASH_ENV, readFileSync(env.BASH_ENV, 'utf8').replaceAll(readClock, () => readClock + String.raw`
    if [[ -e "$APT_TEST_DIR/live-ready.json" && ! -e "$APT_TEST_DIR/temp-signal-requested" ]]; then
      builtin printf signal > "$APT_TEST_DIR/temp-signal-requested"
      builtin kill -TERM "$$"
    fi
`))
    }
    const result = await timed({ update: outcome === 'signal' ? [acquisition(330)] : outcome === 'failure' ? [100] : [0] }, {
      stallDefaults: true, env: { ...observeExitOwnership({ ...bashEnv(env.BASH_ENV), TMPDIR: statusRoot }), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(mirrors[0]!) },
    })
    expect(result.code, result.output).toBe(outcome === 'success' ? 0 : outcome === 'failure' ? 1 : 143)
    const targets = calls().filter(call => call.kind === 'apt-get' && call.statusTarget !== null).map(call => call.statusTarget!)
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) {
      expect(dirname(dirname(target))).toBe(statusRoot)
      expect(existsSync(dirname(target))).toBe(false)
    }
    expect(readdirSync(statusRoot)).toEqual([])
    if (outcome === 'signal') expect(existsSync(join(scratch, 'temp-signal-requested'))).toBe(true)
    expect(result.liveAtExit).toEqual([])
    expect(result.stderr).toBe(outcome === 'failure' ? 'CSCB-APT result=exhausted attempts=1\n' : '')
    expectStdoutTerminal(result.stdout, outcome === 'success' ? `CSCB-APT attempt=1 mirror=${mirrors[0]} result=success` : undefined)
    expectOwnedExit(outcome === 'success' ? 0 : outcome === 'failure' ? 1 : 143)
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.ief coverage: reserve consumed at phase start retains lists and schedules a deferred retry', async () => {
    const result = await timed({ update: [{ durationMs: 0, clockSeconds: 269 }, 100, 0],
      configure: [{ durationMs: 0, clockSeconds: 230 }] }, { stallDefaults: true,
      env: { ...controlledPhases(), CSCB_APT_TOTAL_SECONDS: '540', CSCB_APT_LOCAL_SECONDS: '240', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) } })
    expect(result.code, result.output).toBe(0)
    const updates = aptCalls().filter(call => call.phase === 'update')
    expect(updates.map(call => mirrorOrder(call)[0])).toEqual([mirrors[0]!, mirrors[1]!, mirrors[0]!])
    const recovery = calls().find(call => call.kind === 'dpkg')!
    expect(Object.keys(recovery.lists).length).toBeGreaterThan(0)
    expect(updates[1]!.lists).toEqual(recovery.lists)
    expect(updates[2]!.lists).toEqual({})
    expect(result.output).toContain('attempt=1 phase=install result=share-ended share=0.00 elapsed=0.00')
    expect(result.output).toContain(`CSCB-APT switch attempt=1 mirror=${mirrors[0]} next=${mirrors[1]} reason=share`)
    expect(result.output).toContain(`CSCB-APT switch attempt=2 mirror=${mirrors[1]} next=${mirrors[0]} reason=failed`)
    expect(result.output).toContain(`CSCB-APT attempt=3 mirror=${mirrors[0]} result=success`)
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  function controlledGrace() {
    // This fixture's TERM-acknowledged grace samples below already own the
    // clock. Do not also charge livePhases' completed teardown sleeps.
    const env = livePhases(false)
    // Real process groups/signals, controlled deadlines: neither GNU wall
    // timer may expire while a dispatcher or TERM acknowledgement is delayed.
    const timeoutPath = join(bin, 'timeout')
    writeFileSync(timeoutPath, readFileSync(timeoutPath, 'utf8').replace(
      `exec "${Bun.which('timeout')!}" "$@"`,
      `exec "${Bun.which('timeout')!}" -k 0s 0s "\${@:4}"`))
    // Trace the actual builtin signal used by both stop_phase and the virtual
    // GNU-timeout adapter. command builtin avoids recursing into this wrapper.
    writeFileSync(env.BASH_ENV, readFileSync(env.BASH_ENV, 'utf8') + String.raw`
builtin() {
  if [[ $# == 4 && $1 == kill && $2 == -TERM && $3 == -- && $4 == -$phase_pid ]]; then
    command builtin printf '%s %s\n' "$now" "$4" >> "$APT_TEST_DIR/grace-terms"
    if [[ ! -e "$APT_TEST_DIR/grace-term" ]]; then
      command builtin printf '%s %s\n' "$now" "$4" > "$APT_TEST_DIR/grace-term"
    fi
  fi
  command builtin "$@"
}
kill() {
  if [[ $# == 3 && $1 == -KILL && $2 == -- && -e "$APT_TEST_DIR/grace-term" && ! -e "$APT_TEST_DIR/grace-kill" ]]; then
    local stamp group
    command builtin read -r stamp group < "$APT_TEST_DIR/grace-term"
    if [[ $3 == "$group" ]]; then
      command builtin printf '%s\n' "$now" > "$APT_TEST_DIR/grace-kill"
    fi
  fi
  builtin kill "$@"
}
`)
    writeFileSync(join(scratch, 'grace-sample.mjs'), String.raw`
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.env.APT_TEST_DIR
const path = join(dir, 'phase-clock')
const owner = JSON.parse(readFileSync(join(dir, 'grandchild-ready'), 'utf8'))
function ownerAlive() {
  try {
    const fields = readFileSync('/proc/' + owner.hostPid + '/stat', 'utf8').split(') ').at(-1).split(' ')
    return fields[19] === owner.start && !['Z', 'X'].includes(fields[0])
  } catch { return false }
}
const received = join(dir, 'grace-term-received')
if (!existsSync(received)) {
  // Keep virtual time frozen until this live identity records TERM receipt.
  // The owning child backstop/teardown ends the writer and therefore this
  // wait too; no shorter wall-clock verdict races its JS signal handler.
  const terms = join(dir, 'grandchild-terms.jsonl')
  for (;;) {
    if (!ownerAlive()) throw new Error('grace writer ended before TERM acknowledgement')
    const lines = existsSync(terms) ? readFileSync(terms, 'utf8').split('\n').slice(0, -1) : []
    if (lines.some(line => JSON.parse(line).pid === owner.pid)) break
    await Bun.sleep(1)
  }
  writeFileSync(received, JSON.stringify({ pid: owner.pid, start: owner.start }))
}
const time = Number(readFileSync(path, 'utf8')) + 1
const alive = ownerAlive()
appendFileSync(join(dir, 'grace-samples.jsonl'), JSON.stringify({ time, alive, pid: owner.pid, at: Date.now() }) + '\n')
writeFileSync(path, time.toFixed(2) + '\n')
`)
    // Advance only grace sleeps, by one controlled second each. Real groups,
    // TERM delivery and KILL remain intact; no five-second wall wait is added.
    const sleep = Bun.which('sleep')!
    const graceSleep = `if [[ $1 == 0.05 && -e "$APT_TEST_DIR/grace-term" && ! -e "$APT_TEST_DIR/grace-kill" ]]; then\n  "${process.execPath}" "$APT_TEST_DIR/grace-sample.mjs" || exit $?\n  exec "${sleep}" 0.01\nfi\n`
    const sleepPath = join(bin, 'sleep')
    writeFileSync(sleepPath, readFileSync(sleepPath, 'utf8').replace(`if [[ $1 == 1 ]]`, () => graceSleep + 'if [[ $1 == 1 ]]'), { mode: 0o700 })
    return env
  }

  test.each(['soft', 'hard'] as const)('b.ief supervision: %s edge sends one TERM and preserves its five-second grace', async edge => {
    const env = controlledGrace()
    const configured = mirrors.slice(0, edge === 'soft' ? 2 : 1)
    const activity = edge === 'soft' ? acquisition(330, { estimate: 1100 }) : acquisition(600, { estimate: 330 })
    const result = await timed({ update: [{ ...activity, stubbornGrandchild: true }, 0] }, { stallDefaults: true,
      env: { ...bashEnv(env.BASH_ENV), CSCB_APT_TOTAL_SECONDS: '540', ...mirrorEnv(configured.join(' ')) } })
    const [termAt, group] = readFileSync(join(scratch, 'grace-term'), 'utf8').trim().split(' ')
    const killAt = Number(readFileSync(join(scratch, 'grace-kill'), 'utf8'))
    expect(readFileSync(join(scratch, 'grace-terms'), 'utf8').trim().split('\n').filter(line => line.endsWith(` ${group}`))).toEqual([`${termAt} ${group}`])
    expect(killAt - Number(termAt), result.output).toBe(500)
    const samples: { time: number; alive: boolean; pid: number; at: number }[] = readFileSync(join(scratch, 'grace-samples.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(samples.map(sample => sample.time)).toEqual([1, 2, 3, 4, 5].map(second => Number(termAt) / 100 + second))
    expect(samples.every(sample => sample.alive)).toBe(true)
    const writer: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'grandchild-ready'), 'utf8'))
    expect(readFileSync(join(scratch, 'grandchild-terms.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line).pid)).toContain(writer.pid)
    expect(group).toBe(`-${writer.pgid}`)
    const updates = aptCalls().filter(call => call.phase === 'update')
    const allowance = timeoutSeconds(calls().find(call => call.kind === 'timeout' && call.argv.includes('update'))!)
    expect(allowance).toBe(edge === 'soft' ? 499 : 540)
    if (edge === 'soft') {
      expect(result.code, result.output).toBe(0)
      expect(Number(termAt)).toBe(37000)
      expect(allowance).toBeGreaterThan(Number(termAt) / 100 - 100 + 5)
      expect(updates).toHaveLength(2)
      expect(result.output).toContain(`next=${mirrors[1]} reason=share`)
      expect(updates[1]!.at).toBeGreaterThanOrEqual(samples.at(-1)!.at)
      for (const owner of ownedProcesses().filter(owner => owner.pgid === writer.pgid)) {
        expect(updates[1]!.livePids).not.toContain(owner.pid)
      }
      expect(existsSync(join(scratch, `hard-term-${writer.pgid}`))).toBe(false)
    } else {
      expect(result.code, result.output).toBe(1)
      expect(Number(termAt)).toBe(64000)
      expect(updates).toHaveLength(1)
      expect(result.output).toContain('CSCB-APT result=exhausted reason=budget elapsed=540')
      expect(readFileSync(join(scratch, `hard-term-${writer.pgid}`), 'utf8')).toBe('sent')
    }
    expect(result.liveAtExit).toEqual([])
  }, TIMED_PRODUCTION_CASE_BACKSTOP_MS)

  test('b.89g reserve: cleanup leaves a turn for the second mirror with a twelve-second total', async () => {
    const env = controlledGrace()
    const result = await timed({ update: [{ ...acquisition(0.5, { complete: false }), stubbornGrandchild: true }, 0] }, {
      backstopMs: RESERVE_CHILD_BACKSTOP_MS,
      env: { ...bashEnv(env.BASH_ENV), CSCB_APT_TOTAL_SECONDS: '12', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) },
    })
    const updates = aptCalls().filter(call => call.phase === 'update')
    expect(updates, result.output).toHaveLength(2)
    expect(result.code, result.output).toBe(0)
    expect(result.output, result.output).toContain(' reserve=11.50\n')
    expectAttempts(result.output, 2, mirrors.slice(0, 2))
    expect(result.output, result.output).toContain(`CSCB-APT switch attempt=1 mirror=${mirrors[0]} next=${mirrors[1]} reason=share\n`)
    expect(result.liveAtExit, result.output).toEqual([])
    const [termAt, group] = readFileSync(join(scratch, 'grace-term'), 'utf8').trim().split(' ')
    const killAt = Number(readFileSync(join(scratch, 'grace-kill'), 'utf8'))
    const samples: { time: number; alive: boolean }[] = readFileSync(join(scratch, 'grace-samples.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const writer: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'grandchild-ready'), 'utf8'))
    expect(Number(termAt), result.output).toBe(10050)
    expect(killAt - Number(termAt), result.output).toBe(500)
    expect(group, result.output).toBe(`-${writer.pgid}`)
    expect(samples.map(sample => sample.time), result.output).toEqual([101.5, 102.5, 103.5, 104.5, 105.5])
    expect(samples.every(sample => sample.alive), result.output).toBe(true)
    expect(readFileSync(join(scratch, 'grandchild-terms.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line).pid), result.output).toContain(writer.pid)
    for (const owner of ownedProcesses().filter(owner => owner.pgid === writer.pgid)) {
      expect(updates[1]!.livePids, result.output).not.toContain(owner.pid)
    }
    expect(timeoutSeconds(calls().find(call => call.kind === 'timeout' && call.argv.includes('update'))!), result.output).toBe(0.5)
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
    expect(result.output).toContain(' reserve=41.00\n')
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
    builtin printf '599.00\n' > "$APT_TEST_DIR/phase-clock"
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
      install: [{ durationMs: 0, clockSeconds: 19 }],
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
    expect(limits[0]).toBe(458)
    expect(limits[3]).toBe(353)
    expect(result.output).toContain(`CSCB-APT switch attempt=3 mirror=${mirrors[2]} next=${mirrors[0]} reason=failed\n`)
    if (retry === 0) {
      expect(result.output).toContain(`CSCB-APT attempt=4 mirror=${mirrors[0]} result=success`)
      expect(result.stderr).toBe('')
    }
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
        expect(call.lists).toEqual(calls().some(entry => entry.kind === 'curl') ? { 'partial/setup-stale': 'setup-index' } : {})
      }
    }
    return apt
  }

  function expectAttempts(output: string, count: number, configured = mirrors) {
    const attempts = output.split('\n').filter(line => line.startsWith('CSCB-APT ') && /\border=/.test(line))
    expect(attempts, output).toHaveLength(count)
    attempts.forEach((line, index) => {
      expect(line, output).toMatch(new RegExp(`\\battempt=${index + 1}\\b`))
      expect(line, output).toContain(`mirror=${configured[index]}`)
      expect(line, output).toContain(`order=${[...configured.slice(index), ...configured.slice(0, index)].join(',')}`)
    })
  }

  function expectPhaseArgv(packages = ['python3']) {
    const all = calls().filter(call => call.kind !== 'timeout')
    for (const [index, call] of all.entries()) {
      if (call.kind === 'apt-get' && (call.phase === 'update' || call.phase === 'install')) {
        expect(call.rawArgv).toEqual(['-o', 'APT::Status-Fd=3', ...call.argv])
        expect(call.statusFd).toBe(true)
      } else {
        expect(call.rawArgv).toEqual(call.argv)
        expect(call.statusFd).toBe(false)
      }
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
    expect(result.output).toContain(' reserve=82.00\n')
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
        expect(limits[index]).toBeGreaterThan(454)
        expect(limits[index]).toBeLessThanOrEqual(458)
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

  test('b.ief nodesource-20 keeps successful setup lists for strict update, then installs nodejs locally', () => {
    const result = run({ interruptNodejs: false }, { args: ['nodesource-20'] })
    expect(result.code, result.output).toBe(0)
    expect(calls().filter(call => call.kind !== 'timeout').map(call => call.phase)).toEqual(['configure', 'setup', 'update', 'configure', 'install', 'local'])
    expect(result.output.split('\n').filter(line => /mirror=.* phase=/.test(line)).map(line => /phase=([a-z-]+)/.exec(line)![1])).toEqual(['configure', 'setup', 'update', 'configure', 'install', 'install-local'])
    expect(aptCalls()[0]!.argv).toEqual(['--error-on=any', 'update'])
    expect(aptCalls()[0]!.lists).toEqual({ 'partial/setup-stale': 'setup-index' })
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

  function expectStall(output: string, phase: string, floor: number, message?: string) {
    const records = output.split('\n').filter(line => line.includes(`phase=${phase} result=stalled`))
    expect(records, message).toHaveLength(1)
    expect(records[0], message).toMatch(new RegExp(`^CSCB-APT attempt=1 phase=${phase} result=stalled bytes_window=\\d+ seconds=1$`))
    expect(output, message).not.toMatch(new RegExp(`^CSCB-APT attempt=1 phase=${phase} result=failed\\b`, 'm'))
    const bytes = Number(/bytes_window=(\d+)/.exec(records[0]!)![1])
    expect(bytes, message).toBeLessThan(floor)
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
    const samples = [
      { time: '100.01', bytes: 262144 },
      { time: '100.99', bytes: 262144 },
      { time: '101.00', bytes: 262144 },
      { time: '101.01', bytes: 262144 },
    ]
    const result = await timed({ update: [{ durationMs: 0, controlled: true }, 0] }, {
      env: controlledProgressWindow(samples, 'update'),
    })
    expect(result.code, result.output).toBe(0)
    expect(expectStall(result.output, 'update', 1024, result.output), result.output).toBe(0)
    expectAttempts(result.output, 2)
    expect(completedActivities(), result.output).not.toContain(aptCalls()[0]!.pid)
    // The burst still counts at 1.00 s; only its 1.01 s expiry may stall.
    expect(windowSamples(), result.output).toEqual(samples)
    expect(readFileSync(join(root, 'var/cache/apt/archives/cached.deb')).length, result.output).toBe(262144)
    expectStdoutTerminal(result.stdout, `CSCB-APT attempt=2 mirror=${mirrors[1]} result=success`, result.output)
    expect(result.stderr, result.output).toBe('')
    expect(result.liveAtExit, result.output).toEqual([])
  }, TIMED_CASE_BACKSTOP_MS)

  function expectBudget(result: Awaited<ReturnType<typeof timed>>, total: number, options: { controlledElapsed?: number } = {}) {
    expect(result.code, result.output).toBe(1)
    const terminal = result.stderr.trim().split('\n').filter(line => line.startsWith('CSCB-APT result=exhausted'))
    expect(terminal, result.output).toHaveLength(1)
    expect(terminal[0], result.output).toMatch(/^CSCB-APT result=exhausted reason=budget elapsed=\d+(?:\.\d+)?$/)
    const elapsed = Number(/elapsed=([\d.]+)/.exec(terminal[0]!)![1])
    expect(elapsed, result.output).toBeGreaterThanOrEqual(total)
    if (options.controlledElapsed === undefined) {
      expect(result.elapsedMs, result.output).toBeGreaterThanOrEqual(total * 1000)
    } else {
      expect(elapsed, result.output).toBe(options.controlledElapsed)
    }
    // Requested GNU timeout limits stay bounded even when a controlled
    // deadline adapter supplies the selected cases' actual TERM signal.
    const limits = calls().filter(call => call.kind === 'timeout').map(timeoutSeconds)
    expect(limits.length, result.output).toBeGreaterThan(0)
    for (const seconds of limits) {
      expect(seconds, result.output).toBeGreaterThan(0)
      expect(seconds, result.output).toBeLessThanOrEqual(total)
    }
    const lastActivity = calls().filter(call => call.kind !== 'timeout').at(-1)!
    expect(completedActivities(), result.output).not.toContain(lastActivity.pid)
    expect(result.output, result.output).not.toContain('attempts=')
    expect(result.output, result.output).not.toContain('result=stalled')
    expect(result.liveAtExit, result.output).toEqual([])
  }

  test.each(['update', 'install', 'setup'] as const)('last mirror uses the total ceiling for progressing %s', async phase => {
    const samples = [
      { time: '100.50', bytes: 4096 },
      { time: '100.99', bytes: 8192 },
      { time: '101.00', bytes: 16384 },
      { time: '101.50', bytes: 24576 },
      { time: '101.99', bytes: 32768 },
      { time: '102.00', bytes: 40960 },
    ]
    const result = await timed({ [phase === 'setup' ? 'curl' : phase]: [{ durationMs: 0, controlled: true, archive: phase === 'install' }] }, {
      args: phase === 'setup' ? ['nodesource-20'] : undefined,
      env: { ...controlledProgressWindow(samples, phase), CSCB_APT_TOTAL_SECONDS: '2', ...mirrorEnv(mirrors[0]!) },
    })
    expectBudget(result, 2, { controlledElapsed: 2 })
    expectAttempts(result.output, 1, mirrors.slice(0, 1))
    const writes = calls().find(call => call.phase === phase && call.kind !== 'timeout')!
    const directory = phase === 'install' ? 'var/cache/apt/archives/partial' : 'var/lib/apt/lists/partial'
    expect(readFileSync(join(root, directory, `progress-${writes.pid}`)).length, result.output).toBeGreaterThan(1024)
    expect(windowSamples(), result.output).toEqual(samples)
    expect(result.stderr, result.output).toBe('CSCB-APT result=exhausted reason=budget elapsed=2\n')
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

  function deferTimeoutKill() {
    // The helper's KILL must determine group exit, without GNU timeout's
    // independent escalation hiding a delayed or withheld signal.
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
  }

  test('slow group exit after KILL permits mirror 2 only once every live writer is gone', async () => {
    const hook = join(scratch, 'delay-kill.sh'), requested = join(scratch, 'delayed-kill-request')
    writeFileSync(hook, String.raw`
kill() {
  if [[ $BASHPID == $$ && $# == 3 && $1 == -KILL && $2 == -- && ! -e "$APT_TEST_DIR/delayed-kill-request" ]]; then
    builtin printf '%s\n' "$3" > "$APT_TEST_DIR/delayed-kill-request"
    return 0
  fi
  builtin kill "$@"
}
`)
    deferTimeoutKill()
    let finished = false, releasedAt: number | undefined, releaseDelayMs: number | undefined
    const work = timed({ update: [{ durationMs: 20000, stubbornGrandchild: true }, 0] }, {
      backstopMs: GROUP_CHILD_BACKSTOP_MS,
      env: { ...bashEnv(hook), CSCB_APT_TOTAL_SECONDS: '60', ...mirrorEnv(mirrors.slice(0, 2).join(' ')) },
    }).finally(() => { finished = true })
    // The fixture owns the delayed signal: no background shell can outlive a
    // failing helper and later signal a recycled PGID. Keep real clock/sleep
    // here, as in the other group-exit tests, and cancel on helper completion.
    const release = (async () => {
      while (!finished && !existsSync(requested)) await Bun.sleep(10)
      if (finished) return
      const requestedAt = performance.now()
      while (!finished && performance.now() - requestedAt < 3000) await Bun.sleep(10)
      if (finished) return
      const grandchild: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'grandchild-ready'), 'utf8'))
      const current = processState(grandchild.hostPid)
      if (current?.start !== grandchild.start || current.pgid !== grandchild.groupHostPid) {
        throw new Error('delayed-KILL fixture lost its owned writer identity')
      }
      expect(readFileSync(requested, 'utf8')).toBe(`-${grandchild.pgid}\n`)
      releaseDelayMs = performance.now() - requestedAt
      releasedAt = Date.now()
      process.kill(-grandchild.pgid, 'SIGKILL')
    })()
    let result: Awaited<ReturnType<typeof timed>>
    try {
      result = (await Promise.all([work, release]))[0]
    } finally {
      finished = true
      await Promise.allSettled([work, release])
    }
    expect(result.code, result.output).toBe(0)
    expect(releaseDelayMs).toBeGreaterThanOrEqual(3000)
    expect(result.output).toContain(`CSCB-APT attempt=2 mirror=${mirrors[1]} result=success`)
    expect(result.output).not.toContain('phase-stop-failed')
    expectAttempts(result.output, 2, mirrors.slice(0, 2))
    const updates = aptCalls().filter(call => call.phase === 'update')
    expect(updates).toHaveLength(2)
    expect(updates[1]!.at).toBeGreaterThanOrEqual(releasedAt!)
    for (const entry of ownedProcesses().filter(entry => entry.pgid === updates[0]!.pgid)) {
      expect(updates[1]!.livePids).not.toContain(entry.pid)
    }
    expect(result.liveAtExit).toEqual([])
    expectPhaseArgv()
  }, GROUP_CASE_BACKSTOP_MS)

  test('phase-stop-failed refuses the next mirror when group KILL cannot stop a live writer', async () => {
    const hook = join(scratch, 'refuse-kill.sh')
    const statusRoot = join(scratch, 'status-tmp')
    mkdirSync(statusRoot)
    // Simulate failure of this helper's KILL boundary only. TERM, liveness
    // checks and the real same-group heartbeat remain intact. Keep real GNU
    // timeout, but defer its independent KILL beyond the test's own backstop:
    // otherwise that second signal path can hide the helper KILL failure.
    // Our group backstop and Node cleanup remain independent of both hooks.
    // S + TERM grace + failed-exit verification now needs about 11 s.
    writeFileSync(hook, String.raw`
kill() {
  if [[ $1 == -KILL ]]; then
    printf '%s\n' "$*" >> "$APT_TEST_DIR/withheld-kill"
    return 0
  fi
  builtin kill "$@"
}
`)
    deferTimeoutKill()
    const result = await timed({ update: [{ durationMs: 20000, stubbornGrandchild: true }, 0] }, {
      // Leave each mirror's fair share above S + TERM grace + verification;
      // an independent share timeout must not hide the withheld KILL.
      backstopMs: GROUP_CHILD_BACKSTOP_MS, env: observeExitOwnership({ BASH_ENV: hook, TMPDIR: statusRoot, CSCB_APT_TOTAL_SECONDS: '60' }),
    })
    expect(result.code, result.output).toBe(2)
    expect(result.stderr).toBe('CSCB-APT result=invalid reason=phase-stop-failed\n')
    expectAttempts(result.output, 1)
    expect(aptCalls().map(call => call.phase)).toEqual(['update'])
    const grandchild: OwnedProcess = JSON.parse(readFileSync(join(scratch, 'grandchild-ready'), 'utf8'))
    expect(result.liveAtExit.map(entry => entry.pid)).toContain(grandchild.pid)
    expect(readFileSync(join(scratch, 'withheld-kill'), 'utf8')).toBe(`-KILL -- -${grandchild.pgid}\n`)
    expect(result.output).not.toContain('attempts=')
    const targets = calls().filter(call => call.kind === 'apt-get' && call.statusTarget !== null).map(call => call.statusTarget!)
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) {
      expect(dirname(dirname(target))).toBe(statusRoot)
      expect(existsSync(dirname(target))).toBe(false)
    }
    expectStdoutTerminal(result.stdout)
    // This refusal explicitly disables EXIT before its one resource cleanup.
    // D1 preserves that path; it cannot add a cleanup() call to it.
    expectOwnedExit(2, 0)
  }, GROUP_CASE_BACKSTOP_MS)

  // Bash's read builtin buffers a seekable file and afterwards seeks back over
  // the bytes it did not use. That seek fails on the status file of a process
  // reaped meanwhile, so those bytes stay in Bash's one read buffer, which no
  // descriptor owns, and the next buffered read of any file returns them: the
  // clock's own stat read then sees an NSsid: line and fails.
  //
  // The rows below run the shipped group_running over fixture /proc entries
  // with this hook, which emulates that failure for every read inside it. The
  // first read of a file takes the whole file and returns one line; the failed
  // rewind keeps the rest, and every later read, in a subshell too, takes
  // those lines first. A subshell takes a copy that ends with it, as it does
  // with Bash's buffer. A fixture line `<read error>` marks where reading that
  // file fails: the lines before it arrive, and the next read that finds no
  // bytes left fails. Fixture files are never empty, so only the same file's
  // next read finds no bytes. The log names each file read, by its first line,
  // and each end of file or injected error, so every row proves its path.
  const staleReadHook = `
stale_unread= stale_failing=
read() {
  if [[ -n $stale_unread ]]; then
    local stale_line=\${stale_unread%%$'\\n'*}
    if [[ $stale_line == "$stale_unread" ]]; then stale_unread=; else stale_unread=\${stale_unread#*$'\\n'}; fi
    builtin read "$@" <<< "$stale_line"
    return
  fi
  local stale_frame stale_chunk stale_first
  for stale_frame in "\${FUNCNAME[@]:1}"; do
    [[ $stale_frame != group_running ]] || break
  done
  if [[ $stale_frame != group_running ]]; then
    builtin read "$@"
    return
  fi
  IFS= builtin read -r -d '' stale_chunk || :
  if [[ -z $stale_chunk ]]; then
    if [[ -n $stale_failing ]]; then
      stale_failing=
      builtin printf 'error\\n' >> "$stale_log"
    else
      builtin printf 'eof\\n' >> "$stale_log"
    fi
    builtin read "$@" < /dev/null
    return 1
  fi
  stale_failing=
  if [[ $stale_chunk == *$'\\n<read error>\\n'* ]]; then
    stale_chunk=\${stale_chunk%%$'\\n<read error>\\n'*}$'\\n'
    stale_failing=1
  fi
  stale_first=\${stale_chunk%%$'\\n'*}
  stale_unread=\${stale_chunk#"$stale_first"$'\\n'}
  builtin printf 'read %s\\n' "$stale_first" >> "$stale_log"
  builtin read "$@" <<< "$stale_first"
}
`
  // After the shipped scan for group 300, read one probe line in a subshell,
  // as the clock does, and then in this shell, and print what each returned.
  const staleReadDriver = `
stale_log=$2 phase_pid=300
if group_running; then scan=0; else scan=$?; fi
subshell=$(IFS= read -r line < "$1" || exit 11; builtin printf '%s' "$line") || subshell="exit $?"
IFS= read -r main < "$1" || main="exit $?"
builtin printf '%s=%s\\n' scan "$scan" subshell "$subshell" main "$main"
`
  // One fixture /proc entry: its namespace link, a stat line with its state,
  // and status lines that continue past NSpgid, unless the status file is gone.
  type StaleEntry = { pid: number; pgid: string; ns?: 'other'; state?: 'Z' | 'X'; error?: 'before' | 'after'; gone?: true }
  function writeStaleEntries(root: string, entries: StaleEntry[]) {
    mkdirSync(join(root, 'self/ns'), { recursive: true })
    writeFileSync(join(root, 'self/ns/pid'), 'fixture namespace\n')
    for (const entry of entries) {
      const dir = join(root, String(entry.pid))
      mkdirSync(join(dir, 'ns'), { recursive: true })
      if (entry.ns === 'other') writeFileSync(join(dir, 'ns/pid'), 'other namespace\n')
      else symlinkSync(join(root, 'self/ns/pid'), join(dir, 'ns/pid'))
      writeFileSync(join(dir, 'stat'), `${entry.pid} (fixture ${entry.pid}) ${entry.state ?? 'S'} 1 ${entry.pid} ${entry.pid}\n`)
      if (entry.gone) continue
      const lines = [`Name:\tfixture ${entry.pid}`, 'State:\tS (sleeping)', `NSpgid:\t${entry.pgid}`, `NSsid:\t${entry.pgid}`, 'VmRSS:\t4 kB']
      if (entry.error) lines.splice(entry.error === 'before' ? 2 : 4, 0, '<read error>')
      writeFileSync(join(dir, 'status'), `${lines.join('\n')}\n`)
    }
  }
  // Each row: its fixture entries, the scan's return value and the reads the
  // scan must make. `300\t201` puts the wanted group in an outer field only.
  const staleRows: [string, StaleEntry[], number, string[]][] = [
    ['match on a non-last entry', [
      { pid: 100, pgid: '300', ns: 'other' }, { pid: 101, pgid: '300', state: 'Z' }, { pid: 102, pgid: '300\t201' },
      { pid: 103, pgid: '9300\t300' }, { pid: 104, pgid: '300' },
    ], 0, ['stat 101', 'stat 102', 'status 102', 'eof', 'stat 103', 'status 103', 'eof']],
    ['no match through the last entry', [
      { pid: 101, pgid: '200' }, { pid: 102, pgid: '300', state: 'X' }, { pid: 103, pgid: '9300\t202' },
    ], 1, ['stat 101', 'status 101', 'eof', 'stat 102', 'stat 103', 'status 103', 'eof']],
    ['read error partway through a status file, before and after NSpgid', [
      { pid: 101, pgid: '300', error: 'before' }, { pid: 102, pgid: '300', error: 'after' }, { pid: 103, pgid: '300' },
    ], 0, ['stat 101', 'status 101', 'error', 'stat 102', 'status 102', 'error']],
    ['status file gone after the namespace and stat checks', [
      { pid: 101, pgid: '300', gone: true }, { pid: 102, pgid: '200' }, { pid: 103, pgid: '300' },
    ], 0, ['stat 101', 'stat 102', 'status 102', 'eof', 'stat 103', 'status 103', 'eof']],
  ]

  test.each(staleRows)('group_running leaves no status bytes for a later read: %s', (_name, entries, scan, expected) => {
    const root = join(scratch, 'proc')
    // The rewritten loop globs this path unquoted, so it must be plain.
    expect(root).toMatch(/^[\w./-]+$/)
    const shipped = helperFunction('group_running').text
    // Exactly the scan's two /proc paths move to the fixture, so a helper
    // change that adds or moves a /proc read fails here first.
    expect(shipped.match(/\/proc\/[^\s;]*/g)).toEqual(['/proc/[0-9]*', '/proc/self/ns/pid'])
    writeStaleEntries(root, entries)
    const script = join(scratch, 'stale-read.sh'), probe = join(scratch, 'probe'), log = join(scratch, 'scan-reads')
    writeFileSync(script, [staleReadHook, shipped.replaceAll('/proc/', `${root}/`), staleReadDriver].join('\n'))
    writeFileSync(probe, 'own line\n')
    writeFileSync(log, '')
    const child = Bun.spawnSync([join(bin, 'bash'), script, probe, log], {
      cwd: scratch,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: STALE_READ_CHILD_MS,
      killSignal: 'SIGKILL',
      env: hostSafeChildEnv(join(scratch, 'home'), {
        tools: [],
        pathDirs: [bin],
        extras: { SLACK_STATE_DIR: join(scratch, 'home/state') },
      }),
    })
    const stdout = child.stdout.toString()
    // A gone status file fails to open before the shipped loop's 2>/dev/null
    // applies, so its own diagnostic is the only stderr allowed.
    const gone = entries.filter(entry => entry.gone).map(entry => `${join(root, String(entry.pid), 'status')}: `)
    const stderr = child.stderr.toString().split('\n').filter(line => line && !gone.some(prefix => line.includes(prefix)))
    const reads = Object.fromEntries(stdout.split('\n').filter(Boolean).map(line => {
      const split = line.indexOf('=')
      return [line.slice(0, split), line.slice(split + 1)]
    }))
    const scanReads = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => line
      .replace(/^read (\d+) \(fixture \d+\) .*$/, 'stat $1')
      .replace(/^read Name:\tfixture (\d+)$/, 'status $1'))
    expect({ code: child.exitCode, signal: child.signalCode ?? null, stderr, reads, scanReads }, stdout).toEqual({
      code: 0, signal: null, stderr: [], reads: { scan: String(scan), subshell: 'own line', main: 'own line' }, scanReads: expected,
    })
  })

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
