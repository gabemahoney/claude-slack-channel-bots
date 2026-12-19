import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

const ROOT = join(import.meta.dir, '..')
const HELPER = 'tests/test-helpers/promise-assertions.ts'
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'node_modules' || entry.name === '.git') return []
    const path = join(dir, entry.name)
    return entry.isDirectory() ? sourcesUnder(path) : entry.isFile() && SCRIPT.test(path) ? [path] : []
  }).sort()
}

// A binding can receive several Bun origins. Keep all of them so one earlier
// namespace/factory assignment cannot mask a later expectation (or vice versa).
type Origin = number
const NAMESPACE = 1, FACTORY = 2, EXPECTATION = 4
const VALUE_ORIGINS = NAMESPACE | FACTORY | EXPECTATION
const PROMISE_SHIFT = 3
type MemberPath = Array<string | undefined>
type Source = { value: ts.Expression; path: MemberPath; settled?: true }
type Binding = { origin?: Origin; value?: ts.Expression; path: MemberPath }
type Scope = { parent?: Scope; bindings: Map<string, Binding> }

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)
    || ts.isTypeAssertionExpression(expression) || ts.isNonNullExpression(expression)
    || ts.isSatisfiesExpression(expression)) expression = expression.expression
  return expression
}

/** Inline promise projections have statically identifiable arguments/returns. */
function thenProjection(call: ts.CallExpression) {
  const callee = unwrap(call.expression)
  const callback = call.arguments[0] && unwrap(call.arguments[0])
  const then = ts.isPropertyAccessExpression(callee) && callee.name.text === 'then'
    || ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) && callee.argumentExpression.text === 'then'
  if (!then || !callback || (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))) return
  return { receiver: (callee as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression, callback }
}

function settledOrigin(origin: Origin): Origin {
  return origin >>> PROMISE_SHIFT
}

/** Resolve lexical aliases, rather than matching spelling or fixture source text. */
function findings(source: string, file = 'control.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const scopes = new Map<ts.Node, Scope>()
  const root: Scope = { bindings: new Map() }
  const writes: ts.BinaryExpression[] = []
  const projections: ts.CallExpression[] = []
  const assigned = new Map<Binding, Source[]>()
  function lookup(node: ts.Node, name: string): Binding | undefined {
    for (let scope = scopes.get(node); scope; scope = scope.parent) {
      if (scope.bindings.has(name)) return scope.bindings.get(name)
    }
  }
  function literal(node: ts.Expression): string | undefined {
    node = unwrap(node)
    return ts.isStringLiteralLike(node) ? node.text : undefined
  }
  function bind(name: ts.BindingName, scope: Scope, value?: ts.Expression, path: Binding['path'] = []) {
    if (ts.isIdentifier(name)) scope.bindings.set(name.text, { value, path })
    else for (const element of name.elements) {
      if (ts.isOmittedExpression(element)) continue
      const key = element.propertyName ?? element.name
      const part = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text
        : ts.isComputedPropertyName(key) ? literal(key.expression) : undefined
      bind(element.name, scope, value, [...path, part])
    }
  }
  function collect(node: ts.Node, scope: Scope) {
    if (ts.isTypeNode(node)) return
    // Declaration names belong to the containing scope; parameters and locals
    // belong to the function, so a shadowed expect is never treated as Bun's.
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) bind(node.name, scope)
    if (ts.isFunctionLike(node) || ts.isBlock(node) || ts.isCatchClause(node)
      || ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      scope = { parent: scope, bindings: new Map() }
    }
    scopes.set(node, scope)
    if (ts.isFunctionExpression(node) && node.name) bind(node.name, scope)
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      if (clause && !clause.isTypeOnly) {
        if (clause.name) bind(clause.name, scope)
        const imports = clause.namedBindings
        const bun = node.moduleSpecifier.text === 'bun:test'
        if (imports && ts.isNamespaceImport(imports)) {
          scope.bindings.set(imports.name.text, { origin: bun ? NAMESPACE : 0, path: [] })
        } else if (imports) for (const spec of imports.elements) {
          scope.bindings.set(spec.name.text, {
            origin: bun && !spec.isTypeOnly && (spec.propertyName ?? spec.name).text === 'expect' ? FACTORY : 0,
            path: [],
          })
        }
      }
    }
    if (ts.isVariableDeclaration(node)) bind(node.name, scope, node.initializer)
    if (ts.isParameter(node)) bind(node.name, scope)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) writes.push(node)
    if (ts.isCallExpression(node) && thenProjection(node)) projections.push(node)
    ts.forEachChild(node, child => collect(child, scope))
  }
  collect(sf, root)
  function addSource(binding: Binding | undefined, source: Source) {
    if (binding) assigned.set(binding, [...assigned.get(binding) ?? [], source])
  }
  function propertyKey(name: ts.PropertyName): string | undefined {
    return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text
      : ts.isComputedPropertyName(name) ? literal(name.expression) : undefined
  }
  function assign(target: ts.Expression, value: ts.Expression, path: MemberPath = []) {
    target = unwrap(target)
    if (ts.isIdentifier(target)) addSource(lookup(target, target.text), { value, path })
    else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      assign(target.left, value, path) // Destructuring's default-value target.
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const property of target.properties) {
        if (ts.isPropertyAssignment(property)) assign(property.initializer, value, [...path, propertyKey(property.name)])
        if (ts.isShorthandPropertyAssignment(property)) assign(property.name, value, [...path, property.name.text])
      }
    }
  }
  for (const write of writes) assign(write.left, write.right)
  function bindProjection(name: ts.BindingName, receiver: ts.Expression) {
    if (ts.isIdentifier(name)) {
      const binding = lookup(name, name.text)
      if (binding) addSource(binding, { value: receiver, path: binding.path, settled: true })
    } else for (const element of name.elements) {
      if (!ts.isOmittedExpression(element)) bindProjection(element.name, receiver)
    }
  }
  for (const call of projections) {
    const { receiver, callback } = thenProjection(call)!
    if (callback.parameters[0]) bindProjection(callback.parameters[0].name, receiver)
  }

  function member(base: Origin, key: string | undefined): Origin {
    if ((base & NAMESPACE) && key === 'expect') return FACTORY
    if ((base & EXPECTATION) && (key === 'not' || key === 'rejects' || key === 'resolves')) return EXPECTATION
    return 0
  }
  function origin(expression: ts.Expression, seen = new Set<Binding>()): Origin {
    expression = unwrap(expression)
    if (ts.isIdentifier(expression)) {
      const binding = lookup(expression, expression.text)
      if (!binding || seen.has(binding)) return 0
      seen.add(binding)
      let origins = binding.origin ?? 0
      const initial: Source[] = binding.value ? [{ value: binding.value, path: binding.path }] : []
      for (const candidate of [...initial, ...assigned.get(binding) ?? []]) {
        let value = origin(candidate.value, new Set(seen))
        if (candidate.settled) value = settledOrigin(value)
        for (const part of candidate.path) value = member(value, part)
        origins |= value
      }
      return origins
    }
    if (ts.isAwaitExpression(expression)) {
      const value = origin(expression.expression, seen)
      return settledOrigin(value) | (value & VALUE_ORIGINS)
    }
    if (ts.isCallExpression(expression)) {
      if (expression.expression.kind === ts.SyntaxKind.ImportKeyword
        && expression.arguments[0] && literal(expression.arguments[0]) === 'bun:test') return NAMESPACE << PROMISE_SHIFT
      const projection = thenProjection(expression)
      if (projection && settledOrigin(origin(projection.receiver, new Set(seen)))) {
        const body = projection.callback.body
        const returns = ts.isBlock(body) ? body.statements.filter(ts.isReturnStatement) : []
        const returned = ts.isBlock(body) ? returns.length === 1 ? returns[0]!.expression : undefined : body
        const value = returned ? origin(returned, new Set(seen)) : 0
        return ((value & VALUE_ORIGINS) << PROMISE_SHIFT) | (value & (VALUE_ORIGINS << PROMISE_SHIFT))
      }
      if (origin(expression.expression, seen) & FACTORY) return EXPECTATION
      if (ts.isIdentifier(expression.expression) && expression.expression.text === 'require'
        && !lookup(expression.expression, 'require') && expression.arguments.length === 1
        && literal(expression.arguments[0]!) === 'bun:test') return NAMESPACE
    }
    if (ts.isPropertyAccessExpression(expression)) return member(origin(expression.expression, seen), expression.name.text)
    if (ts.isElementAccessExpression(expression)) return member(origin(expression.expression, seen), literal(expression.argumentExpression))
    return 0
  }

  const result: string[] = []
  function check(node: ts.Node, base: Origin, key: string | undefined) {
    if (!(base & EXPECTATION) || (key !== undefined && key !== 'rejects' && key !== 'resolves')) return
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
    result.push(`${file}:${line}: ${key ?? '<computed modifier>'}: use ${HELPER}`)
  }
  function visit(node: ts.Node) {
    if (ts.isTypeNode(node)) return
    if (ts.isPropertyAccessExpression(node)) check(node.name, origin(node.expression), node.name.text)
    if (ts.isElementAccessExpression(node)) check(node.argumentExpression, origin(node.expression), literal(node.argumentExpression))
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      function assignment(target: ts.Expression, base: Origin) {
        target = unwrap(target)
        if (!ts.isObjectLiteralExpression(target)) return
        for (const property of target.properties) {
          if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue
          const name = property.name
          const key = ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text
            : ts.isComputedPropertyName(name) ? literal(name.expression) : undefined
          check(name, base, key)
          if (ts.isPropertyAssignment(property)) assignment(property.initializer, member(base, key))
        }
      }
      assignment(node.left, origin(node.right))
    }
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
      // Check each destructuring read, including nested { not: { rejects } }.
      function pattern(binding: ts.ObjectBindingPattern, base: Origin) {
        for (const element of binding.elements) {
          if (element.dotDotDotToken) continue
          const name = element.propertyName ?? element.name
          const key = ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text
            : ts.isComputedPropertyName(name) ? literal(name.expression) : undefined
          check(name, base, key)
          if (ts.isObjectBindingPattern(element.name)) pattern(element.name, member(base, key))
        }
      }
      pattern(node.name, origin(node.initializer))
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return result
}

const imported = "import { expect } from 'bun:test';\n"
const banned = [
  ['awaited rejects', 'await expect(p).rejects.toThrow()'],
  ['awaited resolves', 'await expect(p).resolves.toBe(1)'],
  ['returned', 'function check() { return expect(p).rejects.toThrow() }'],
  ['stored modifier', 'const check = expect(p).resolves'],
  ['bare', 'expect(p).rejects'],
  ['multiline nested call', 'await expect(outer(inner(p)))\n .rejects.toThrow()'],
  ['named import alias', "import { expect as check } from 'bun:test'; check(p).rejects"],
  ['namespace', "import * as bun from 'bun:test'; bun.expect(p).resolves"],
  ['TR1 dynamic namespace', "const bun = await import('bun:test'); await bun.expect(p).rejects.toThrow()"],
  ['TR1 dynamic destructured factory', "const { expect: check } = await import('bun:test'); await check(p).resolves.toBe(1)"],
  ['TR1 assigned namespace factory', "import * as bun from 'bun:test'; let check; ({ expect: check } = bun); await check(p).rejects.toThrow()"],
  ['TR1 assigned expectation not', 'let check; ({ not: check } = expect(p)); await check.rejects.toThrow()'],
  ['inline awaited namespace', "(await import('bun:test')).expect(p).resolves"],
  ['dynamic namespace promise alias', "const loading = import('bun:test'); const bun = await loading; bun.expect(p).rejects"],
  ['assigned dynamic namespace', "let bun; bun = await import('bun:test'); bun.expect(p).resolves"],
  ['assigned dynamic factory', "let check; ({ expect: check } = await import('bun:test')); check(p).rejects"],
  ['assigned literal namespace factory', "import * as bun from 'bun:test'; let check; ({ ['expect']: check } = bun); check(p).rejects"],
  ['assigned shorthand factory', "import * as bun from 'bun:test'; { let expect; ({ expect } = bun); expect(p).resolves }"],
  ['assigned default factory', "import * as bun from 'bun:test'; let check; ({ expect: check = fallback } = bun); check(p).rejects"],
  ['assigned literal not alias', "let check; ({ ['not']: check } = expect(p)); check.resolves"],
  ['assigned nested not alias', 'let check; ({ not: { not: check } } = expect(p)); check.rejects'],
  ['assigned alias replaces declaration path', "import * as bun from 'bun:test'; let { not: check } = other; ({ expect: check } = bun); check(p).rejects"],
  ['assigned factory after expectation alias', "import * as bun from 'bun:test'; let check = expect(p); ({ expect: check } = bun); check(p).rejects"],
  ['assigned expectation after factory alias', 'let check = expect; ({ not: check } = expect(p)); check.rejects'],
  ['assigned promise after namespace alias', "import * as bun from 'bun:test'; let loading = bun; loading = import('bun:test'); const check = await loading; check.expect(p).resolves"],
  ['then factory projection', "const check = await import('bun:test').then(m => m.expect); check(p).rejects"],
  ['then destructured factory projection', "const check = await import('bun:test').then(({ expect: check }) => check); check(p).resolves"],
  ['then namespace projection', "const bun = await import('bun:test').then(m => m); bun.expect(p).rejects"],
  ['then callback expectation', "import('bun:test').then(m => m.expect(p).rejects)"],
  ['then block factory alias', "const check = await import('bun:test').then(function (m) { const check = m.expect; return check }); check(p).resolves"],
  ['then chained projection', "const check = await import('bun:test').then(m => m).then(m => m.expect); check(p).rejects"],
  ['then result projection', "const check = await import('bun:test').then(m => m.expect(p)); check.resolves"],
  ['then literal member', "const check = await import('bun:test')['then'](m => m['expect']); check(p).rejects"],
  ['commonjs namespace', "const bun = require('bun:test'); bun.expect(p).rejects"],
  ['commonjs named alias', "const { expect: check } = require('bun:test'); check(p).resolves"],
  ['namespace factory alias', "import * as bun from 'bun:test'; const check = bun['expect']; check(p).rejects"],
  ['factory alias chain', 'const check = expect; const again = check; again(p).resolves'],
  ['result alias chain', 'const check = expect(p); const again = check; again.rejects'],
  ['assigned factory alias', 'let check; check = expect; check(p).rejects'],
  ['assigned result alias', 'let check; check = expect(p); check.resolves'],
  ['parentheses', '((expect(p))).resolves'],
  ['cast', '(expect(p) as any).rejects'],
  ['angle cast', '(<any>expect(p)).resolves'],
  ['non-null', 'expect(p)!.rejects'],
  ['satisfies', '(expect(p) satisfies any).resolves'],
  ['not', 'expect(p).not.rejects'],
  ['not alias', 'const check = expect(p).not; check.resolves'],
  ['literal element', "expect(p)['rejects']"],
  ['template element', 'expect(p)[`resolves`]'],
  ['computed modifier fails closed', 'expect(p)[modifier]'],
  ['destructured rejects', 'const { rejects } = expect(p)'],
  ['destructured resolves alias', 'const { resolves: check } = expect(p)'],
  ['destructured literal', "const { ['rejects']: check } = expect(p)"],
  ['destructured computed fails closed', 'const { [modifier]: check } = expect(p)'],
  ['nested destructuring', 'const { not: { rejects: check } } = expect(p)'],
  ['destructuring assignment', 'let check; ({ rejects: check } = expect(p))'],
  ['nested destructuring assignment', 'let check; ({ not: { resolves: check } } = expect(p))'],
  ['destructured not alias', 'const { not: check } = expect(p); check.resolves'],
  ['destructured namespace factory', "import * as bun from 'bun:test'; const { expect: check } = bun; check(p).rejects"],
  ['template substitution', 'const text = `result ${expect(p).rejects}`'],
] as const
const harmless = [
  ['comment', '// expect(p).rejects\n/* expect(p).resolves */'],
  ['string', 'const text = "expect(p).rejects"'],
  ['template text', 'const text = `expect(p).resolves`'],
  ['regex', 'const pattern = /expect(p).rejects/'],
  ['unrelated property', 'const other = { rejects: 1 }; other.rejects'],
  ['unrelated destructuring', 'const { rejects: check } = other'],
  ['node assert', "import assert from 'node:assert/strict'; await assert.rejects(p)"],
  ['type-only declaration', 'type Shape = { rejects: typeof expect }; interface Other { resolves: string }'],
  ['type-only import', "import type { expect as check } from 'bun:test'; type T = typeof check.rejects"],
  ['plain await', 'expect(await p).toEqual(1)'],
  ['approved helper', 'expect(await expectRejection(p)).toBe(error)'],
  ['synchronous not', 'expect(value).not.toBe(other)'],
  ['literal ordinary matcher', "expect(value)['toEqual'](other)"],
  ['shadowed parameter', 'function check(expect: any) { expect(p).rejects }'],
  ['shadowed block', '{ const expect = other; expect(p).resolves }'],
  ['unrelated imported factory', "import { expect as check } from 'other'; check(p).rejects"],
  ['dynamic namespace from another module', "const bun = await import('other'); bun.expect(p).rejects"],
  ['dynamic factory from another module', "const { expect: check } = await import('other'); check(p).resolves"],
  ['assigned factory from another object', 'let check; ({ expect: check } = other); check(p).rejects'],
  ['assigned not from another object', 'let check; ({ not: check } = other); check.rejects'],
  ['shadowed dynamic namespace', "const bun = await import('bun:test'); function check(bun: any) { bun.expect(p).rejects }"],
  ['shadowed assigned factory', "import * as bun from 'bun:test'; let check; ({ expect: check } = bun); function use(check: any) { check(p).resolves }"],
  ['shadowed assigned not', 'let check; ({ not: check } = expect(p)); function use(check: any) { check.rejects }'],
  ['then from another module', "const check = await import('other').then(m => m.expect); check(p).rejects"],
  ['then from an unrelated object', 'const check = await other.then(m => m.expect); check(p).resolves'],
  ['shadowed then callback parameter', "import('bun:test').then(m => { function use(m: any) { m.expect(p).rejects } })"],
  ['shadowed require', "function check(require: any) { require('bun:test').expect(p).rejects }"],
] as const

describe('Bun promise matcher audit', () => {
  test.each(banned)('rejects %s', (_name, code) => {
    const hits = findings(imported + code)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatch(/^control\.ts:\d+: (rejects|resolves|<computed modifier>): use tests\/test-helpers\/promise-assertions\.ts$/)
  })
  test.each(harmless)('allows %s', (_name, code) => {
    expect(findings(imported + code)).toEqual([])
  })

  const sources = sourcesUnder(import.meta.dir).map(path => ({
    file: relative(ROOT, path), source: readFileSync(path, 'utf8'),
  }))
  test('executable test sources use plain-await promise assertions', () => {
    expect(sources.length).toBeGreaterThan(0)
    const hits = sources.flatMap(({ file, source }) => findings(source, file))
    expect(hits).toEqual([])
  })
  // Split the second parser pass into source-size batches; load sources once.
  const batches: Array<typeof sources> = []
  const BATCH_CHARACTERS = 2_000_000
  let batchCharacters = 0
  for (const source of sources) {
    if (!batches.length || batchCharacters + source.source.length > BATCH_CHARACTERS) {
      batches.push([])
      batchCharacters = 0
    }
    batches[batches.length - 1]!.push(source)
    batchCharacters += source.source.length
  }
  test.each(batches.map((batch, index) => [index + 1, batch] as const))('finds an appended violation in source batch %i', (_index, batch) => {
    for (const { file, source } of batch) {
      const planted = `${source}\n;\nimport { expect as __hwcAuditExpect } from 'bun:test';\n__hwcAuditExpect(Promise.resolve()).resolves;\n`
      // TypeScript counts lone CR and Unicode line separators too, including
      // those in fixture literals; splitting only on LF reports the wrong line.
      const plantedLine = planted.split(/\r\n?|\n|\u2028|\u2029/).length - 1
      expect(findings(planted, file)).toContain(`${file}:${plantedLine}: resolves: use ${HELPER}`)
    }
  })
})
