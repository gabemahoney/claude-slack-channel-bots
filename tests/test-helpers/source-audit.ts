/**
 * test-helpers/source-audit.ts — Helpers for static audits of source text
 * (tests that cannot import a module, e.g. src/server.ts, whose module-scope
 * startup code must never run in a unit test).
 *
 * Pass every helper comment-stripped code (`stripComments`). The bracket
 * scanners skip string and template literals (templates nested inside
 * `${…}` included), so a bracket or comma inside a string never shifts a
 * match; they do not understand regex literals or type arguments
 * (`<a, b>`), so audit code without them.
 *
 * SPDX-License-Identifier: MIT
 */

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

// ---------------------------------------------------------------------------
// The lexer behind stripComments, maskLiterals and the bracket scanners
// ---------------------------------------------------------------------------

/** One piece of source text: code, a comment, or the text of a string, template or regex literal. */
interface Segment {
  readonly kind: 'code' | 'comment' | 'literal'
  readonly text: string
}

/** Characters after which a `/` starts a regex literal rather than a division. */
const REGEX_AFTER_PUNCTUATOR = new Set('(,=:[!&|?{};+-*%<>~^}'.split(''))

/** Keywords after which a `/` starts a regex literal rather than a division. */
const REGEX_AFTER_KEYWORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'instanceof'])

/** Whether a `/` that follows the code `before` (comments already dropped) starts a regex literal. */
function regexMayStart(before: string): boolean {
  let k = before.length - 1
  while (k >= 0 && /\s/.test(before[k]!)) k--
  if (k < 0) return true
  if (REGEX_AFTER_PUNCTUATOR.has(before[k]!)) return true
  const word = /[\w$]+$/.exec(before.slice(Math.max(0, k - 11), k + 1))?.[0]
  return word !== undefined && REGEX_AFTER_KEYWORD.has(word)
}

/** The offset just past the `'` or `"` string starting at `at`, or undefined when it is not closed on its line. */
function stringEnd(src: string, at: number): number | undefined {
  const quote = src[at]
  for (let i = at + 1; i < src.length; i++) {
    const ch = src[i]
    if (ch === '\\') i++
    else if (ch === quote) return i + 1
    else if (ch === '\n') return undefined
  }
  return undefined
}

/** The offset just past the regex literal (flags included) starting at `at`, or undefined when none closes on its line. */
function regexEnd(src: string, at: number): number | undefined {
  let inClass = false
  for (let i = at + 1; i < src.length; i++) {
    const ch = src[i]
    if (ch === '\\') i++
    else if (ch === '\n') return undefined
    else if (inClass) inClass = ch !== ']'
    else if (ch === '[') inClass = true
    else if (ch === '/') {
      let end = i + 1
      while (end < src.length && /[A-Za-z]/.test(src[end]!)) end++
      return end
    }
  }
  return undefined
}

/** How many characters of the code before a `/` `regexMayStart` needs (the longest keyword, with room for spaces). */
const REGEX_LOOKBEHIND = 32

/**
 * Lexes `src` from `at` as code, appending to `out`, until its end or, when
 * `inSubstitution`, until the `}` that closes a template's `${`. Returns the
 * offset where it stopped (that `}` itself is not consumed).
 */
function lexCode(src: string, at: number, inSubstitution: boolean, out: Segment[]): number {
  let code = ''
  let depth = 0
  let before = '' // the tail of the code and literal text lexed at this level before `code`, to decide a `/`
  const push = (kind: Segment['kind'], text: string): void => {
    if (code !== '') out.push({ kind: 'code', text: code })
    if (kind !== 'comment') before = (before + code + text).slice(-REGEX_LOOKBEHIND)
    else before = (before + code).slice(-REGEX_LOOKBEHIND)
    code = ''
    if (text !== '') out.push({ kind, text })
  }
  let i = at
  while (i < src.length) {
    const ch = src[i]!
    const next = src[i + 1]
    let end: number | undefined
    if (ch === '/' && (next === '/' || next === '*')) {
      const close = next === '/' ? src.indexOf('\n', i) : src.indexOf('*/', i + 2)
      end = close < 0 ? src.length : next === '/' ? close : close + 2
      push('comment', src.slice(i, end))
    } else if ((ch === '\'' || ch === '"') && (end = stringEnd(src, i)) !== undefined) {
      push('literal', src.slice(i, end))
    } else if (ch === '`') {
      push('literal', '')
      end = lexTemplate(src, i, out).end
      before = (before + '`').slice(-REGEX_LOOKBEHIND)
    } else if (ch === '/' && regexMayStart(before + code.slice(-REGEX_LOOKBEHIND)) && (end = regexEnd(src, i)) !== undefined) {
      push('literal', src.slice(i, end))
    } else {
      if (inSubstitution && ch === '{') depth++
      else if (inSubstitution && ch === '}' && depth-- === 0) break
      code += ch
      end = i + 1
    }
    i = end
  }
  push('code', '')
  return i
}

/**
 * Lexes the template literal starting at `at` (a backtick), appending its
 * text as literal segments and each `${…}` as code, nested templates
 * included. Answers the offset just past its closing backtick (the end of
 * `src` when it never closes) and whether it closed.
 */
function lexTemplate(src: string, at: number, out: Segment[]): { end: number; closed: boolean } {
  let text = '`'
  let i = at + 1
  while (i < src.length) {
    const ch = src[i]!
    if (ch === '\\') {
      text += src.slice(i, i + 2)
      i += 2
    } else if (ch === '`') {
      out.push({ kind: 'literal', text: text + '`' })
      return { end: i + 1, closed: true }
    } else if (ch === '$' && src[i + 1] === '{') {
      out.push({ kind: 'literal', text }, { kind: 'code', text: '${' })
      text = ''
      i = lexCode(src, i + 2, true, out)
      if (i < src.length) {
        out.push({ kind: 'code', text: '}' })
        i++
      }
    } else {
      text += ch
      i++
    }
  }
  out.push({ kind: 'literal', text })
  return { end: src.length, closed: false }
}

/** `src` as segments: code, comments, and string, template and regex literal text. */
function lex(src: string): Segment[] {
  const out: Segment[] = []
  lexCode(src, 0, false, out)
  return out
}

/**
 * `source` with every comment removed: block comments (JSDoc included) and
 * line comments, whole-line or trailing. String, template and regex literals
 * are lexed and kept, templates nested inside `${…}` and quotes or backticks
 * inside a regex literal included, so a `//` or `/*` inside a literal is not
 * taken for a comment and a quote inside one never shifts what follows.
 * Prose or commented-out code that names a function (e.g. "BEFORE
 * startupSessionManager", `// await reconcileOrphans(personaConfig)`) can then
 * never satisfy or skew a code-position assertion.
 */
export function stripComments(source: string): string {
  return lex(source)
    .filter((s) => s.kind !== 'comment')
    .map((s) => s.text)
    .join('')
}

/**
 * `code` (comment-stripped, see `stripComments`) with the text of every
 * string, template and regex literal, quotes included, replaced by spaces
 * (newlines kept), so offsets match `code`. Code inside a template's `${…}`
 * stays. Search it for code positions (a call, an identifier) that text in a
 * literal must never satisfy, then read the call from `code` at that offset.
 */
export function maskLiterals(code: string): string {
  return lex(code)
    .map((s) => (s.kind === 'code' ? s.text : s.text.replace(/[^\n]/g, ' ')))
    .join('')
}

/** Start offsets of every match of the global regex `re` in `text`. */
export function indicesOf(re: RegExp, text: string): number[] {
  return [...text.matchAll(re)].map((m) => m.index ?? -1)
}

/**
 * The offset just past the string or template literal starting at `at`
 * (templates nested inside `${…}` included), or `at` when none starts there
 * or it never closes.
 */
function skipLiteral(text: string, at: number): number {
  const ch = text[at]
  if (ch === '\'' || ch === '"') return stringEnd(text, at) ?? at
  if (ch !== '`') return at
  const { end, closed } = lexTemplate(text, at, [])
  return closed ? end : at
}

const OPENERS: Record<string, string> = { '(': ')', '{': '}', '[': ']' }
const CLOSERS = new Set(Object.values(OPENERS))

/**
 * In `text`, from the first `open` at or after `at` to its matching `close`,
 * as [start, end) with both brackets excluded. Throws when there is no `open`
 * or it is never closed.
 */
export function balancedAfter(text: string, at: number, open: string, close: string): [number, number] {
  const start = text.indexOf(open, at)
  if (start < 0) throw new Error(`source-audit: no ${open} after offset ${at}`)
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const past = skipLiteral(text, i)
    if (past !== i) {
      i = past - 1
      continue
    }
    if (text[i] === open) depth++
    else if (text[i] === close && --depth === 0) return [start + 1, i]
  }
  throw new Error(`source-audit: unbalanced ${open}${close} after offset ${at}`)
}

/** The argument text of the call whose name starts at `at`: from its `(` to the matching `)`, both excluded. */
export function callArguments(code: string, at: number): string {
  return code.slice(...balancedAfter(code, at, '(', ')'))
}

/** Offsets of every call of the plain function `name` in `code` (`name(`, never a method call `x.name(`). */
export function callsOf(code: string, name: string): number[] {
  return indicesOf(new RegExp(`(?<![\\w.$])${name}\\s*\\(`, 'g'), code)
}

/** The argument text of the only call of `name` in `code`; throws unless there is exactly one. */
export function onlyCallArguments(code: string, name: string): string {
  const calls = callsOf(code, name)
  if (calls.length !== 1) throw new Error(`source-audit: expected exactly one call of ${name}, found ${calls.length}`)
  return callArguments(code, calls[0]!)
}

/**
 * `list` split at its top-level commas (none inside brackets or literals),
 * each part trimmed with its whitespace collapsed to single spaces (unless
 * `preserveWhitespace` is set for shell-source literals); empty
 * parts (a trailing comma) are dropped. Use it on call arguments or on an
 * object literal's body.
 */
export function splitTopLevel(list: string, preserveWhitespace = false): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < list.length; i++) {
    const past = skipLiteral(list, i)
    if (past !== i) {
      i = past - 1
      continue
    }
    const ch = list[i]!
    if (ch in OPENERS) depth++
    else if (CLOSERS.has(ch)) depth--
    else if (ch === ',' && depth === 0) {
      parts.push(list.slice(from, i))
      from = i + 1
    }
  }
  parts.push(list.slice(from))
  return parts.map((p) => (preserveWhitespace ? p : p.replace(/\s+/g, ' ')).trim()).filter((p) => p !== '')
}

/**
 * The top-level properties of the object literal that starts at the first `{`
 * in `text`: name → value text (whitespace collapsed). A shorthand property
 * `clientFor` maps to `clientFor`. Throws on a duplicate name.
 *
 * A spread of a bare name (`...gate`) is resolved through `spread`, which
 * answers the text of the object literal that name holds (its first `{`
 * starts it); its properties are read the same way (spreads in it included)
 * and merged in, and a name given both by a spread and by the literal itself
 * (an override) is a duplicate, so it throws. Without `spread`, any spread
 * throws, as does a spread of anything other than a bare name.
 */
export function objectProperties(text: string, spread?: (name: string) => string): Map<string, string> {
  const props = new Map<string, string>()
  const add = (name: string, value: string): void => {
    if (props.has(name)) throw new Error(`source-audit: duplicate property ${name}`)
    props.set(name, value)
  }
  for (const part of splitTopLevel(text.slice(...balancedAfter(text, 0, '{', '}')))) {
    const spreadOf = part.match(/^\.\.\.\s*([A-Za-z_$][\w$]*)$/)
    if (spreadOf && spread) {
      for (const [name, value] of objectProperties(spread(spreadOf[1]!), spread)) add(name, value)
      continue
    }
    const m = part.match(/^([A-Za-z_$][\w$]*)\s*(?::\s*([\s\S]*))?$/)
    if (!m) throw new Error(`source-audit: not a plain property: ${part.slice(0, 40)}`)
    add(m[1]!, m[2] ?? m[1]!)
  }
  return props
}

/**
 * [start, end) of the body of `export async function main()` in `code`, both
 * braces excluded. Throws when there is no such declaration.
 */
export function mainBody(code: string): [number, number] {
  const decl = code.search(/\bexport\s+async\s+function\s+main\s*\(\s*\)/)
  if (decl < 0) throw new Error('source-audit: no `export async function main()`')
  return balancedAfter(code, code.indexOf(')', decl), '{', '}')
}

/**
 * [start, end) of the body of `async function shutdown(…)` in `code`, both
 * braces excluded. Throws when there is no such declaration.
 */
export function shutdownBody(code: string): [number, number] {
  const decl = code.search(/\basync\s+function\s+shutdown\s*\(/)
  if (decl < 0) throw new Error('source-audit: no `async function shutdown(`')
  return balancedAfter(code, code.indexOf(')', decl), '{', '}')
}

/** Whether `offset` lies inside main()'s body in `code` (see `mainBody`). */
export function insideMain(code: string, offset: number): boolean {
  const [start, end] = mainBody(code)
  return offset > start && offset < end
}

/**
 * Whether a statement starting at `offset` sits in main()'s own statement
 * list in `code`: inside main(), inside no nested block, call, array or
 * literal, and not the brace-less body of an `if`, `else`, `while` or `for`
 * (so it runs on every pass through main(), not behind a branch).
 */
export function atMainTopLevel(code: string, offset: number): boolean {
  const [start, end] = mainBody(code)
  if (offset <= start || offset >= end) return false
  let depth = 0
  let last = -1 // offset of the last code (non-space, non-literal) character before `offset`
  for (let i = start; i < offset; i++) {
    const past = skipLiteral(code, i)
    if (past !== i) {
      if (past > offset) return false // `offset` lies inside a literal
      last = past - 1
      i = past - 1
      continue
    }
    const ch = code[i]!
    if (ch in OPENERS) depth++
    else if (CLOSERS.has(ch)) depth--
    if (!/\s/.test(ch)) last = i
  }
  if (depth !== 0) return false
  const before = code.slice(start, last + 1)
  if (/\belse$/.test(before)) return false
  if (code[last] !== ')') return true
  // The statement follows a `)`: refuse it when that closes a branch or loop header.
  for (const header of indicesOf(/\b(?:if|while|for)\s*\(/g, code.slice(0, last))) {
    if (header < start) continue
    if (balancedAfter(code, header, '(', ')')[1] === last) return false
  }
  return true
}

/**
 * The module `name` is imported from in `code` (a named import, `name` or
 * `x as name`, type-only imports excluded), or undefined when no import
 * binds it. Throws when more than one import binds it.
 */
export function importSource(code: string, name: string): string | undefined {
  const sources: string[] = []
  for (const m of code.matchAll(/\bimport\s+(type\s+)?\{([^}]*)\}\s*from\s*(['"])([^'"]+)\3/g)) {
    if (m[1]) continue
    for (const spec of splitTopLevel(m[2]!)) {
      if (/^type\s/.test(spec)) continue
      const bound = spec.match(/^(?:[\w$]+\s+as\s+)?([\w$]+)$/)
      if (bound?.[1] === name) sources.push(m[4]!)
    }
  }
  if (sources.length > 1) throw new Error(`source-audit: ${name} is imported ${sources.length} times`)
  return sources[0]
}

/** The only match of the global regex `re` in `code`; throws naming `what` unless there is exactly one. */
function onlyMatch(code: string, re: RegExp, what: string): RegExpMatchArray {
  const matches = [...code.matchAll(re)]
  if (matches.length !== 1) throw new Error(`source-audit: expected exactly one ${what}, found ${matches.length}`)
  return matches[0]!
}

/** How `main()` resolves the start through the reload controller (see `startResolution`). */
export interface StartResolution {
  /** The controller's `const` name. */
  controller: string
  /** The start outcome's `const` name. */
  outcome: string
  /** The variable the applied config is assigned to (the loaded config every start pass reads). */
  loaded: string
  /** Offset of the `createReloadController(` call. */
  createAt: number
  /** Offset of the `resolveStart(` call. */
  resolveAt: number
  /** Offset of the `<loaded> = <outcome>.config` assignment. */
  assignAt: number
  /** Offset of the start bring-up invocation `<controller>.runStartBringUp(`. */
  bringUpAt: number
}

/**
 * How `main()` resolves the start through the reload controller, as read from `code`:
 *
 *     const <controller> = createReloadController({ … })
 *     const <outcome> = <controller>.resolveStart()
 *     <loaded> = <outcome>.config
 *     …
 *     <controller>.runStartBringUp()
 *
 * It only locates these: it throws when one of them is missing or ambiguous
 * (one `createReloadController(` declaration, one `resolveStart(` call on that
 * controller bound to a `const`, one assignment from `<outcome>.config` after
 * it, one `runStartBringUp(` call on that controller). What else assigns
 * `<loaded>` (a later confirmed apply, ) is not its concern; the one
 * test that owns the start's assignment rule is in
 * tests/server-startup-wiring.test.ts.
 */
export function startResolution(code: string): StartResolution {
  const create = onlyMatch(code, /\bconst\s+(\w+)(?:\s*:\s*\w+)?\s*=\s*(createReloadController)\s*\(/g, 'createReloadController declaration')
  const controller = create[1]!
  const createAt = create.index! + create[0].lastIndexOf(create[2]!)
  onlyMatch(code, /\bresolveStart\s*\(/g, 'resolveStart call')
  const resolve = onlyMatch(code, new RegExp(`\\bconst\\s+(\\w+)\\s*=\\s*${controller}\\s*\\.\\s*(resolveStart)\\s*\\(\\s*\\)`, 'g'), `const <outcome> = ${controller}.resolveStart()`)
  const outcome = resolve[1]!
  const resolveAt = resolve.index! + resolve[0].lastIndexOf(resolve[2]!)
  const assign = onlyMatch(code, new RegExp(`(?<![\\w.$])(\\w+)\\s*=\\s*${outcome}\\s*\\.\\s*config\\b`, 'g'), `assignment from ${outcome}.config`)
  const loaded = assign[1]!
  const assignAt = assign.index!
  if (assignAt < resolveAt) throw new Error(`source-audit: ${loaded} is assigned from ${outcome}.config before the start is resolved`)
  onlyMatch(code, /\brunStartBringUp\s*\(/g, 'runStartBringUp call')
  const bringUp = onlyMatch(code, new RegExp(`\\b${controller}\\s*\\.\\s*(runStartBringUp)\\s*\\(`, 'g'), `${controller}.runStartBringUp() call`)
  const bringUpAt = bringUp.index! + bringUp[0].lastIndexOf(bringUp[1]!)
  return { controller, outcome, loaded, createAt, resolveAt, assignAt, bringUpAt }
}

/**
 * The variable `main()` sets to the applied persona config: the one
 * `<name> = <outcome>.config` after `<outcome> = <controller>.resolveStart()`
 * (see `startResolution`).
 */
export function loadedConfigName(code: string): string {
  return startResolution(code).loaded
}

// ---------------------------------------------------------------------------
// Runtime import walk over src/ (what a module loads, directly or transitively)
// ---------------------------------------------------------------------------

/** The repository's `src/` directory. */
const SRC_DIR = join(import.meta.dir, '..', '..', 'src')

/** Every `src/` module's comment-stripped code, by file name. */
export function srcModules(): Map<string, string> {
  const modules = new Map<string, string>()
  for (const name of readdirSync(SRC_DIR).filter((n) => n.endsWith('.ts')).sort()) {
    modules.set(name, stripComments(readFileSync(join(SRC_DIR, name), 'utf-8')))
  }
  return modules
}

/** The module specifiers `code` imports or re-exports, static or dynamic. */
export function importedSpecifiers(code: string): string[] {
  const patterns = [/\bfrom\s*['"]([^'"]+)['"]/g, /\bimport\s*['"]([^'"]+)['"]/g, /\bimport\s*\(\s*['"]([^'"]+)['"]/g, /\brequire\s*\(\s*['"]([^'"]+)['"]/g]
  return patterns.flatMap((re) => [...code.matchAll(re)].map((m) => m[1]!))
}

/** A type-only import or re-export (`import type …`, `export type …`): erased at build, it loads nothing. */
const TYPE_ONLY_FROM = /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*(?:\s+as\s+[\w$]+)?|[\w$]+)\s*from\s*['"]([^'"]+)['"]/g

/**
 * The specifiers `code` loads at run time: every one `importedSpecifiers`
 * finds, less one per type-only import or re-export. An import whose names
 * are each marked `type` (`import { type A } from …`) still counts: only the
 * whole-statement forms are excluded.
 */
export function runtimeSpecifiers(code: string): string[] {
  const specifiers = importedSpecifiers(code)
  for (const m of code.matchAll(TYPE_ONLY_FROM)) {
    const at = specifiers.indexOf(m[1]!)
    if (at < 0) throw new Error(`type-only import of ${m[1]} not among the specifiers`)
    specifiers.splice(at, 1)
  }
  return specifiers
}

/** What a module loads at run time: each module reached with the import chain that reaches it, and each package or builtin imported on the way. */
export interface RuntimeLoads {
  readonly modules: Map<string, string[]>
  readonly packages: { readonly chain: string[]; readonly specifier: string }[]
}

/**
 * Follows `entry`'s runtime imports through `modules` (file name → code),
 * transitively. Throws on a relative specifier that names no module in
 * `modules`, so an import the walk cannot follow fails the audit instead of
 * being skipped.
 */
export function runtimeLoads(modules: Map<string, string>, entry: string): RuntimeLoads {
  const reached = new Map<string, string[]>([[entry, [entry]]])
  const packages: { chain: string[]; specifier: string }[] = []
  const queue = [entry]
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const chain = reached.get(name)!
    for (const specifier of runtimeSpecifiers(modules.get(name)!)) {
      if (!specifier.startsWith('.')) {
        packages.push({ chain, specifier })
        continue
      }
      const target = specifier.replace(/^\.\//, '')
      if (!modules.has(target)) throw new Error(`${name} imports ${specifier}, which is no src/ module`)
      if (reached.has(target)) continue
      reached.set(target, [...chain, target])
      queue.push(target)
    }
  }
  return { modules: reached, packages }
}

/**
 * Server-only `src/` modules: the notifier, outage state, the latch, the
 * episodes, the server, the session manager and restart. A module the CLI
 * reuses (`checked-kill.ts`, `kill-retry.ts`, `kill-failure-alert.ts`) loads
 * none of them.
 */
export const SERVER_ONLY_MODULES = /^(?:outage-state|conflict-latch|persona-episodes|server|session-manager|restart)\.ts$|notifier/

/**
 * What `entry` (a `src/` file name) loads at run time, and each forbidden
 * load among it as its import chain (`a.ts -> b.ts`): a server-only module
 * (`SERVER_ONLY_MODULES`), a Slack module (one whose name has `slack` and
 * that imports anything) or an `@slack/` package. A case asserts `forbidden`
 * is empty and, so the walk is not vacuous, that `loads` reaches a module it
 * names.
 */
export function forbiddenServerLoads(entry: string): { loads: RuntimeLoads; forbidden: string[] } {
  const modules = srcModules()
  const loads = runtimeLoads(modules, entry)
  const forbidden = [
    ...[...loads.modules]
      .filter(([name]) => SERVER_ONLY_MODULES.test(name) || (/slack/i.test(name) && importedSpecifiers(modules.get(name)!).length > 0))
      .map(([, chain]) => chain.join(' -> ')),
    ...loads.packages.filter(({ specifier }) => specifier.startsWith('@slack/')).map(({ chain, specifier }) => `${chain.join(' -> ')} -> ${specifier}`),
  ]
  return { loads, forbidden }
}

// ---------------------------------------------------------------------------
// The word rules of the one source audit (tests/fmk-source-audit.test.ts)
// ---------------------------------------------------------------------------

/** The row-delete helpers and the `src/cli.ts` audit's delete verbs (`directorDelete`, `deleteSpawn`). */
export const DELETE_HELPERS: readonly string[] = ['deleteInstance', 'deleteInstanceRow', 'deletePersonaInstance', 'tryDelete', 'killAndDeleteSweptRow', 'directorDelete', 'deleteSpawn']

/** removed identifiers, 's focused approver-seam names and 's ladder kill clock seam. */
export const REMOVED_IDENTIFIERS: readonly string[] = [
  // The raw runner.
  'defaultRunTmux', '_runTmux', '_setTmuxCommandRunner', '_resetTmuxCommandRunner', 'TmuxCommandRunner', 'TmuxRunResult',
  // The tmux server start.
  'defaultEnsureTmuxServer', '_ensureTmuxServer', '_setTmuxServerEnsurer', '_resetTmuxServerEnsurer',
  // The liveness probe.
  'defaultHasTmuxSession', '_hasTmuxSession', '_setTmuxSessionProber', '_resetTmuxSessionProber', 'hasPersonaTmuxSession', 'tmuxFallbackVerdict',
  // The approver's raw path.
  'defaultTmuxCapturePane', 'defaultTmuxSendEnter', '_setTmuxCapturePane', '_setTmuxSendEnter', '_resetTmuxDialogHelpers', 'tmuxExactPaneTarget',
  // the pane reader and Enter sender types, the dead-state streak and its seams, the poll-interval seams and the state sets.
  'TmuxPaneReader', 'TmuxEnterSender', 'DIALOG_DEAD_GRACE_POLLS', '_setDialogDeadGracePolls', '_resetDialogDeadGracePolls',
  '_setDialogPollIntervalMs', '_resetDialogPollIntervalMs', 'DIALOG_READY_STATES', 'DIALOG_DEAD_STATES',
  // The self-heal.
  'defaultKillTmuxSession', '_setTmuxSessionKiller', '_resetTmuxSessionKiller', 'selfHealTmuxCollisionAndRespawn',
  // the ladder's kill clock seam.
  '_ladderKillClock', '_setLadderKillClock', '_resetLadderKillClock',
]

/** A whole identifier from `names`, as a global RegExp. */
export function wholeWord(names: readonly string[]): RegExp {
  return new RegExp(`(?<![\\w$])(?:${names.join('|')})(?![\\w$])`, 'g')
}

/** The source audit's rules that match a word in code or in a string. */
export type SourceWordRule = 'delete-helper' | 'finished-row-option' | 'ad-label' | 'raw-tmux-subcommand' | 'removed-identifier'

/**
 * The source audit's word rules, each a global RegExp: the row-delete helpers,
 * agent-director's finished-row option in both spellings, its
 * labels, the raw tmux kill, probe and server start and
 * the removed identifiers. tests/fmk-source-audit.test.ts runs them
 * over every `src/` file; tests/shipped-docs.test.ts reads some of them over
 * the architecture doc and the engineering guide.
 */
export const SOURCE_WORD_RULES: ReadonlyArray<readonly [SourceWordRule, RegExp]> = [
  ['delete-helper', wholeWord(DELETE_HELPERS)],
  ['finished-row-option', /include_finished|include-finished/g],
  ['ad-label', /ad_owner|ad_pane/g],
  ['raw-tmux-subcommand', /kill-session|has-session|start-server/g],
  ['removed-identifier', wholeWord(REMOVED_IDENTIFIERS)],
]

/** A string or template literal (a template without a nested backtick). */
const SCRIPT_LITERAL = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g

/** A shell command word naming tmux or agent-director: the bare name or an absolute path ending in it. */
const TMUX_OR_AD_WORD = /^(?:\/\S*\/)?(?:tmux|agent-director)$/

interface ShellToken {
  readonly value: string
  readonly raw: string
  readonly redirection?: boolean
}

/** Decode source escapes once, before shell lexing. Interpolations are opaque words;
 * keep all static spans and their shell quote context, without scanning JS as shell. */
export function sourceShellLiteral(source: string, at = 0): { text: string; leading: string; whole: boolean; end: number } | undefined {
  const end = skipLiteral(source, at)
  if (end === at) return undefined
  const file = ts.createSourceFile('shell.ts', `(${source.slice(at, end)})`, ts.ScriptTarget.Latest, true)
  const statement = file.statements[0]
  if (!statement || !ts.isExpressionStatement(statement) || !ts.isParenthesizedExpression(statement.expression)) return undefined
  const node = statement.expression.expression
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { text: node.text, leading: node.text, whole: true, end }
  }
  if (!ts.isTemplateExpression(node)) return undefined
  const text = node.head.text + node.templateSpans.map(span =>
    (ts.isIdentifier(span.expression) ? '${' + span.expression.text + '}' : '__interpolation__') + span.literal.text).join('')
  return { text, leading: node.head.text, whole: false, end }
}

/** Split env's argument string into argv: punctuation and substitutions are data.
 * Only a resulting shell -c command gives an argument shell-script semantics. */
function envSplitArguments(text: string): ShellToken[] {
  const tokens: ShellToken[] = []
  let raw = ''
  let value = ''
  let quote = ''
  const token = (): void => {
    if (raw) tokens.push({ raw, value })
    raw = ''; value = ''
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '\\' && quote !== "'") {
      raw += ch
      if (text[i + 1] !== undefined) { raw += text[++i]!; value += text[i]! }
    } else if (quote) {
      raw += ch
      if (ch === quote) quote = ''
      else value += ch
    } else if (ch === "'" || ch === '"') {
      quote = ch; raw += ch
    } else if (/\s/.test(ch)) token()
    else { raw += ch; value += ch }
  }
  token()
  return tokens
}

/** Trailing : requires an operand; ? permits an attached operand only. Include
 * flags too, since they make long prefixes ambiguous. Tables checked against
 * util-linux 2.37.2, coreutils 8.32 (env 9.5 adds argv0), findutils 4.8.0,
 * sudo 1.9.9 src/parse_args.c and GNU time's upstream src/time.c. */
const SU_LONG_OPTIONS = 'preserve-environment whitelist-environment: group: supp-group: login command: session-command: fast shell: pty help version'
const WRAPPER_OPTIONS: Readonly<Record<string, readonly [string, string]>> = {
  nohup: ['', 'help version'],
  env: ['uCaS', 'ignore-environment null unset: chdir: argv0: split-string: block-signal? default-signal? ignore-signal? list-signal-handling debug help version'],
  sudo: ['aughpCDTRtrUc', 'background preserve-env? edit set-home login remove-timestamp list preserve-groups shell other-user: validate askpass auth-type: bell close-from: login-class: chdir: group: help host: reset-timestamp non-interactive prompt: chroot: role: stdin command-timeout: type: user: version'],
  command: ['', ''],
  exec: ['a', ''],
  time: ['fo', 'append format: output-file: portability quiet verbose help version'],
  nice: ['n', 'adjustment: help version'],
  timeout: ['sk', 'signal: kill-after: preserve-status foreground verbose help version'],
  setsid: ['', 'ctty fork wait help version'],
  stdbuf: ['ioe', 'input: output: error: help version'],
  xargs: ['adEILnPs', 'null arg-file: delimiter: eof? replace? max-lines? max-args: max-procs: max-chars: process-slot-var: open-tty interactive no-run-if-empty show-limits verbose exit help version'],
  builtin: ['', ''],
  doas: ['auC', ''],
  ionice: ['cnpPu', 'class: classdata: pid: pgid: uid: ignore help version'],
  chrt: ['TPD', 'batch deadline fifo idle other rr reset-on-fork sched-runtime: sched-period: sched-deadline: all-tasks max pid verbose help version'],
  taskset: ['', 'all-tasks pid cpu-list help version'],
  flock: ['wE', 'shared exclusive unlock nonblocking nb timeout: wait: conflict-exit-code: close no-fork verbose help version'],
  runuser: ['uwgGcs', 'user: ' + SU_LONG_OPTIONS],
  su: ['wgGcs', SU_LONG_OPTIONS],
}

/** Exact names win, otherwise getopt requires a unique prefix. */
function wrapperLongOption(wrapper: string, prefix: string): string | undefined {
  const options = WRAPPER_OPTIONS[wrapper]![1].split(' ').filter(Boolean)
  const name = (option: string): string => option.replace(/[:?]$/, '')
  const exact = options.find(option => name(option) === prefix)
  if (exact !== undefined) return exact
  const matches = options.filter(option => name(option).startsWith(prefix))
  return prefix && matches.length === 1 ? matches[0] : undefined
}

interface WrapperResult {
  next: number
  split?: ShellToken[]
  script?: string
}

interface WrapperOption {
  name: string
  argument?: string
}

const WRAPPER_SHORT_FLAGS: Readonly<Record<string, string>> = {
  ionice: 'cnpPtuhV', chrt: 'bdfiorRTPDampvhV', taskset: 'apchV',
  flock: 'sexnoFuwEhV?', su: 'cwgGflmpPshV', runuser: 'ucwgGflmpPshV',
  time: 'afophqvV', setsid: 'cfwhV', nice: 'n',
  doas: 'aCuLns',
}

/** Read one option word, including short clusters and attached operands. */
function readWrapperOption(tokens: readonly ShellToken[], at: number, wrapper: string): { next: number; options: WrapperOption[] } | undefined {
  const word = tokens[at]!.value
  let next = at + 1
  // nice parses these adjustments before getopt, including --N and -+N.
  if (wrapper === 'nice' && /^-[+-]?\d+$/.test(word)) return { next, options: [] }
  if (word.startsWith('--')) {
    const equal = word.indexOf('=')
    const joined = equal >= 0
    const spec = wrapperLongOption(wrapper, word.slice(2, joined ? equal : undefined))
    if (spec === undefined) return undefined
    const name = spec.replace(/[:?]$/, '')
    if (['help', 'version'].includes(name) || (joined && !/[:?]$/.test(spec))) return undefined
    if (wrapper === 'env' && name === 'null') return undefined // Invalid with a command.
    if (wrapper === 'sudo' && ['list', 'validate', 'remove-timestamp', 'edit', 'other-user'].includes(name)) return undefined
    const argument = joined ? word.slice(equal + 1) : spec.endsWith(':') ? tokens[next++]?.value : undefined
    if (spec.endsWith(':') && argument === undefined) return undefined
    return { next, options: [{ name, argument }] }
  }
  const operands = WRAPPER_OPTIONS[wrapper]![0]
  const options: WrapperOption[] = []
  for (let n = 1; n < word.length; n++) {
    const name = word[n]!
    if (wrapper === 'command' && 'vV'.includes(name)) return undefined
    // doas -s launches the configured shell without command arguments; -C/-L
    // check configuration or clear authentication and never run a command.
    if (wrapper === 'doas' && 'CLs'.includes(name)) return undefined
    if (wrapper === 'env' && name === '0') return undefined
    const flags = WRAPPER_SHORT_FLAGS[wrapper]
    if (flags !== undefined && (!flags.includes(name) || 'hV?'.includes(name))) return undefined
    if (wrapper === 'sudo' && 'VlvKeU'.includes(name)) return undefined
    // xargs' legacy optional operands consume an attached suffix only.
    if (wrapper === 'xargs' && 'eil'.includes(name)) break
    const argument = operands.includes(name) ? word.slice(n + 1) || tokens[next++]?.value : undefined
    if (operands.includes(name) && argument === undefined) return undefined
    options.push({ name, argument })
    if (operands.includes(name)) break
  }
  return { next, options }
}

/** su/runuser permute options before --, retain positional argv, then either
 * exec the direct command or build the selected shell's actual invocation. */
function pastSuWrapper(tokens: readonly ShellToken[], start: number, wrapper: string): WrapperResult {
  const end = { next: tokens.length }
  const positional: ShellToken[] = []
  let directUser = false
  let login = false
  let fast = false
  let shell: string | undefined
  let command: string | undefined
  for (let i = start; i < tokens.length;) {
    const word = tokens[i]!.value
    if (word === '--') { positional.push(...tokens.slice(i + 1)); break }
    if (!word.startsWith('-') || word === '-') { positional.push(tokens[i++]!); continue }
    const parsed = readWrapperOption(tokens, i, wrapper)
    if (parsed === undefined) return end
    i = parsed.next
    for (const { name, argument } of parsed.options) {
      if (['u', 'user'].includes(name)) directUser = true
      if (['l', 'login'].includes(name)) login = true
      if (['f', 'fast'].includes(name)) fast = true
      if (['s', 'shell'].includes(name)) shell = argument
      if (['c', 'command', 'session-command'].includes(name)) command = argument
    }
  }
  if (positional[0]?.value === '-') { login = true; positional.shift() }
  if (directUser) return shell !== undefined || command !== undefined || fast || login ? end : { ...end, split: positional }
  positional.shift() // The optional username is not passed to the shell.
  const token = (value: string): ShellToken => ({ value, raw: value })
  return { ...end, split: [
    token(shell ?? '/bin/sh'),
    ...(fast ? [token('-f')] : []),
    ...(command !== undefined ? [token('-c'), { value: command, raw: JSON.stringify(command) }] : []),
    ...positional,
  ] }
}

/** Peel options using each wrapper's operand rules. Query-only options stop the
 * scan. env -S supplies an argument string, followed by any remaining argv. */
function pastWrapper(tokens: readonly ShellToken[], start: number, wrapper: string): WrapperResult {
  const end = { next: tokens.length }
  if (wrapper === 'su' || wrapper === 'runuser') return pastSuWrapper(tokens, start, wrapper)
  if (wrapper === 'builtin') {
    const next = tokens[start]?.value === '--' ? start + 1 : start
    // builtin never searches PATH for an external executable.
    return { next: ['eval', 'exec', 'command', 'builtin'].includes(tokens[next]?.value ?? '') ? next : tokens.length }
  }
  let i = start
  let stdbufMode = false
  let existingProcess = false
  const apply = (name: string, argument?: string): void => {
    if (wrapper === 'stdbuf' && argument !== undefined && argument !== '') stdbufMode = true
    if ((wrapper === 'ionice' && ['p', 'P', 'u', 'pid', 'pgid', 'uid'].includes(name)) ||
        (['chrt', 'taskset'].includes(wrapper) && ['p', 'pid'].includes(name)) ||
        (wrapper === 'chrt' && ['m', 'max'].includes(name))) existingProcess = true
  }
  while (i < tokens.length) {
    const option = tokens[i]!.value
    if (option === '--') { i++; break }
    if (option === '-' && wrapper === 'env') { i++; continue }
    // sudo resumes option parsing after environment assignments, unlike the
    // other non-permuting wrappers; assignment values are never executables.
    if (wrapper === 'sudo' && /^[A-Za-z_]\w*=/.test(option)) { i++; continue }
    if (!option.startsWith('-')) {
      break
    }
    const parsed = readWrapperOption(tokens, i, wrapper)
    if (parsed === undefined) return end
    i = parsed.next
    for (const { name, argument } of parsed.options) {
      if (wrapper === 'env' && ['S', 'split-string'].includes(name)) {
        return { ...end, split: [...envSplitArguments(argument!), ...tokens.slice(i)] }
      }
      apply(name, argument)
    }
  }
  if (existingProcess || (wrapper === 'stdbuf' && !stdbufMode)) return end
  if (wrapper === 'flock') {
    i++ // The lock file is positional; only exact -c/--command is special after it.
    if (['-c', '--command'].includes(tokens[i]?.value ?? '')) {
      return tokens.length === i + 2 ? { ...end, script: tokens[i + 1]!.value } : end
    }
  }
  // chrt needs priority, taskset needs a mask/list; timeout needs duration.
  return { next: ['chrt', 'taskset', 'timeout'].includes(wrapper) ? i + 1 : i }
}

type ShellCommandVisitor = (executable: string, args: string[], rawTail: string[]) => void

/** Collect a tokenized simple command, including nested interpreter scripts. */
function collectShellCommand(allTokens: readonly ShellToken[], visit: ShellCommandVisitor, shellKeywords = true): void {
  const tokens = allTokens.filter(token => !token.redirection)
  let i = 0
  while (i < tokens.length) {
    const value = tokens[i]!.value
    const raw = tokens[i]!.raw
    if (/^[A-Za-z_]\w*=/.test(raw) || (shellKeywords && raw === value && /^(?:if|then|do|else|elif|while|until|!|\{|\})$/.test(value))) { i++; continue }
    const wrapper = value.split('/').pop()!
    if (!Object.hasOwn(WRAPPER_OPTIONS, wrapper)) break
    i++
    const options = pastWrapper(tokens, i, wrapper)
    if (options.split !== undefined) collectShellCommand(options.split, visit, false)
    if (options.script !== undefined) visitShellCommands(options.script, visit)
    i = options.next
  }
  const executable = tokens[i]?.value ?? ''
  if (executable === 'eval') {
    const from = tokens[i + 1]?.value === '--' ? i + 2 : i + 1
    visitShellCommands(tokens.slice(from).map(token => token.value).join(' '), visit)
    return
  }
  // Retain raw redirections for the exact runner inventory, and decoded argv
  // without redirections for callers auditing another executable's arguments.
  const tail = allTokens.slice(allTokens.indexOf(tokens[i]!) + 1)
  if (tokens[i]) visit(executable, tokens.slice(i + 1).map(token => token.value), tail.map(token => token.raw))
  if (!/^(?:.*\/)?(?:sh|bash|dash|zsh|ksh)$/.test(executable)) return
  for (let n = i + 1; n < tokens.length; n++) {
    const flag = tokens[n]!.value
    if (!/^[-+]/.test(flag) || flag === '--') break
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(flag)) {
      if (tokens[n + 1]) visitShellCommands(tokens[n + 1]!.value, visit)
      break
    }
    if (['-o', '-O', '+o', '+O', '--rcfile', '--init-file'].includes(flag)) n++
  }
}

/** One lexer for decoded runtime shell text, groups and substitutions. */
function visitShellCommands(script: string, visit: ShellCommandVisitor): void {
  const scan = (start: number, close = '', arithmetic = false): number => {
    let tokens: ShellToken[] = []
    let raw = ''
    let value = ''
    let quote = ''
    let redirectionOperand = false
    let redirectionPrefix = ''
    const token = (): void => {
      if (raw) {
        tokens.push(redirectionOperand ? { raw: redirectionPrefix + raw, value: '', redirection: true } : { raw, value })
        redirectionOperand = false
        redirectionPrefix = ''
      }
      raw = ''; value = ''
    }
    const command = (): void => {
      token()
      if (!arithmetic) collectShellCommand(tokens, visit)
      tokens = []
      redirectionOperand = false
    }
    let i = start
    for (; i < script.length; i++) {
      const ch = script[i]!
      if (quote === "'") {
        raw += ch
        if (ch === quote) quote = ''
        else value += ch
        continue
      }
      if (ch === '\\') {
        const next = script[i + 1]
        if (next === '\n') { i++; continue }
        raw += ch
        if (next !== undefined && (!quote || /[$`"\\\n]/.test(next))) {
          raw += next
          if (next !== '\n') value += next
          i++
        } else value += ch
        continue
      }
      if (!quote && ch === close) { command(); return i }
      if ((ch === '$' && script[i + 1] === '(') || ch === '`') {
        const isArithmetic = ch === '$' && script[i + 2] === '('
        let end = scan(i + (ch === '$' ? (isArithmetic ? 3 : 2) : 1), ch === '$' ? ')' : '`', isArithmetic)
        if (isArithmetic && script[end + 1] === ')') end++
        raw += script.slice(i, end + 1); value += '__substitution__'; i = end
        continue
      }
      if (quote) {
        raw += ch
        if (ch === quote) quote = ''
        else value += ch
        continue
      }
      if (ch === "'" || ch === '"') { quote = ch; raw += ch; continue }
      if (ch === '#' && !raw) {
        const end = script.indexOf('\n', i)
        i = end < 0 ? script.length : end - 1
        continue
      }
      // Redirections may precede or adjoin the executable. Their operands
      // aren't argv, but still pass through the scanner for substitutions.
      const redirection = /^(?:&>>?|<<<|<<-?|<>|<&|>>|>&|>\||[<>])/.exec(script.slice(i))
      if (redirection !== null) {
        // Only an unquoted, adjacent descriptor belongs to the operator.
        const descriptor = /^(?:\d+|\{[A-Za-z_]\w*\})$/.test(raw) ? raw : ''
        if (descriptor) { raw = ''; value = '' }
        token()
        redirectionOperand = true
        redirectionPrefix = descriptor + redirection[0]
        i += redirection[0].length - 1
        continue
      }
      if (ch === '(') {
        command()
        const isArithmetic = arithmetic || script[i + 1] === '('
        const double = !arithmetic && isArithmetic
        i = scan(i + (double ? 2 : 1), ')', isArithmetic)
        if (double && script[i + 1] === ')') i++
        continue
      }
      if (/[;&|\n)]/.test(ch)) { command(); continue }
      if (/\s/.test(ch)) {
        if (redirectionOperand && !raw) redirectionPrefix += ch
        else token()
        continue
      }
      raw += ch; value += ch
    }
    command()
    return i
  }
  scan(0)
}

/**
 * Literal tmux/agent-director commands in decoded runtime shell text (never raw
 * JS source). Preserve raw arguments and trailing redirections in this exact
 * inventory. This audit does not evaluate expansions or dynamic command names.
 */
export function shellCommands(script: string): string[] {
  const commands: string[] = []
  visitShellCommands(script, (executable, _args, rawTail) => {
    if (TMUX_OR_AD_WORD.test(executable)) commands.push([executable, ...rawTail].join(' '))
  })
  return commands
}

/**
 * Decoded argv (including the executable) for literal commands with `name` as
 * their basename. Uses the same quoting, comments, escapes, continuations,
 * redirections, wrapper and nested-script handling as shellCommands. Redirect
 * operands are excluded; expansions remain literal or substitution markers.
 */
export function shellCommandArgv(script: string, name: string): string[][] {
  const commands: string[][] = []
  visitShellCommands(script, (executable, args) => {
    if (executable.split('/').pop() === name) commands.push([executable, ...args])
  })
  return commands
}

/**
 * The tmux and agent-director commands in the `bash -c` scripts of `text`
 * (comment-stripped), which the argv scan's `['tmux', …]` literal never sees.
 * A `-c` argv element (any quote) is followed by its script: a literal, an
 * array of literals and `...` spreads that is `.join`ed, or a `const` in the
 * same file holding either (spreads resolved the same way). Each command of
 * the script (split at newlines, `;`, `&&`, `||`, `|`, `$(` and a backtick,
 * leading `if`, `then`, `do` and the like dropped) whose first word is tmux or
 * agent-director is collected. A script that is none of these is returned in
 * `unresolved`, so an indirection cannot pass silently.
 */
export function shellScriptCommands(text: string): { commands: string[]; unresolved: string[] } {
  const resolving = new Set<string>()
  const constLiterals = (name: string): string[] | null => {
    const decl = new RegExp(`\\bconst ${name.replace(/\$/g, '\\$')}\\s*(?::[^=]+)?=\\s*`).exec(text)
    if (decl === null || resolving.has(name)) return null
    resolving.add(name)
    const literals = literalsAt(decl.index + decl[0].length, false)
    resolving.delete(name)
    return literals
  }
  const literalsAt = (at: number, mustJoin: boolean): string[] | null => {
    const rest = text.slice(at)
    if (/^['"`]/.test(rest)) {
      const literal = new RegExp(SCRIPT_LITERAL.source, 'y').exec(rest)?.[0]
      return literal !== undefined && /^\s*(?:[,\])\n;]|$)/.test(rest.slice(literal.length)) ? [literal] : null
    }
    if (rest.startsWith('[')) {
      const [from, to] = balancedAfter(text, at, '[', ']')
      if (mustJoin && !text.startsWith('.join(', to + 1)) return null
      const body = text.slice(from, to)
      const spreads = [...body.replace(SCRIPT_LITERAL, '""').matchAll(/\.\.\.([A-Za-z_$][\w$]*)/g)].map((m) => constLiterals(m[1]!))
      if (body.replace(SCRIPT_LITERAL, '').replace(/\.\.\.[A-Za-z_$][\w$]*/g, '').replace(/[\s,]/g, '') !== '') return null
      if (spreads.some((s) => s === null)) return null
      return [...(body.match(SCRIPT_LITERAL) ?? []), ...spreads.flatMap((s) => s ?? [])]
    }
    const name = /^([A-Za-z_$][\w$]*)\s*(?=[,\]\n]|$)/.exec(rest)?.[1]
    return name === undefined ? null : constLiterals(name)
  }
  /** The script element at `at`, as written: a name or member path, with its call's `(…)` or an array's `[…]`. */
  const elementAt = (at: number): string => {
    const head = /^[\w$.]*/.exec(text.slice(at))![0]
    const open = text[at + head.length]
    if (open !== '(' && open !== '[') return head
    const [, to] = balancedAfter(text, at + head.length, open, open === '(' ? ')' : ']')
    return text.slice(at, to + 1)
  }
  const commands: string[] = []
  const unresolved: string[] = []
  for (const m of text.matchAll(/(['"`])-[A-Za-z]*c[A-Za-z]*\1\s*,\s*/g)) {
    const at = m.index! + m[0].length
    const literals = literalsAt(at, true)
    if (literals === null) {
      unresolved.push(elementAt(at))
      continue
    }
    for (const literal of literals) commands.push(...shellCommands(sourceShellLiteral(literal)!.text))
  }
  return { commands, unresolved }
}
